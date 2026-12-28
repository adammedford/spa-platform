using System.Diagnostics;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Platform.Abstractions;
using Yarp.ReverseProxy.Model;

namespace Platform.Proxy;

/// <summary>
/// Task 4.2: the session's access token, acquired ahead of the forwarder. A call with no token is
/// answered with a problem body, 401 or 503 by the outcome, and nothing is forwarded; a call with one
/// carries it on as an <see cref="AcquiredToken"/> for <see cref="UpstreamHeaders"/> to attach. Before
/// it asks, the request's pins are cross-checked against the route's owner, so a fragment's route
/// never carries the shell's token nor a shell's route a fragment's (#996).
///
/// A step in YARP's proxy pipeline rather than a request transform: both meet the contract (G0 item 5,
/// finding T-C21), and the step makes the 401 an ordinary response, which is the plan's reason for it
/// (docs/plan/03-workstreams-and-tasks.md -> workstream 4).
/// </summary>
internal static class AccessTokenStep
{
    internal static void Use(IApplicationBuilder proxy)
    {
        proxy.Use(async (context, next) =>
        {
            // Before any token is asked for, so a disagreement reaches no source and no upstream: a
            // fragment's route forwards only that fragment's set, a shell's route only the shell's
            // (contracts/pipeline.md -> Which token set a request uses; #996).
            if (!PinMatchesRoute(context))
            {
                await Problems.WriteAsync(context, Problems.NotFound);
                return;
            }

            // Resolved per request, so a scoped registration is honoured rather than captured. A host
            // that registers no source fails closed: with nothing to ask, no call has a token, so each
            // is answered as a call with no session is rather than forwarded bare (plan row 4.2,
            // "answer 401 when there is none").
            IAccessTokenSource? source = context.RequestServices.GetService<IAccessTokenSource>();

            // Never the request's cancellation token: a browser that disconnects mid-refresh would
            // strand the rotated refresh token (findings T-B15, T-B16). Task 3.8 holds the same rule
            // inside the source; passing None here means the proxy cannot break it from outside.
            AccessTokenResult result = source is null
                ? new AccessTokenResult.Unauthenticated()
                : await source.GetAsync(context, CancellationToken.None);

            switch (result)
            {
                case AccessTokenResult.Token token:
                    context.Features.Set(new AcquiredToken(token.Value));

                    // Last, so proxy.upstream.duration counts no time spent acquiring the token (#1772).
                    context.Features.Set(new HandedOn(Stopwatch.GetTimestamp()));
                    await next(context);
                    break;

                // Each body below names its code alone and Problems.WriteAsync takes the status from
                // contracts/http-contract.md -> Errors (#142, Q7). None writes a rule id.
                //
                // An answer, not a rejection: the 401 for a live session that yields no token
                // (contracts/telemetry.md -> "How `rule` and `session_ref` reach the request line").
                case AccessTokenResult.SessionEnded:
                    await Problems.WriteAsync(context, Problems.SessionEnded);
                    break;

                // An answer for no cookie, a rejection for a dead one; one body for both, as
                // Problems' summary says of the writers that send a rejection's body directly.
                // auth.session turns on whether a cookie was presented (contracts/request-gate.md),
                // which Unauthenticated does not say, so the rule is not this step's to write: the
                // source noted it before it returned (Identity's AppSessions.KeyOf, through
                // Rejection.Note), and only the body is left here.
                case AccessTokenResult.Unauthenticated:
                    await Problems.WriteAsync(context, Problems.Unauthenticated);
                    break;

                // The provider could not be reached and the session is kept, so not a 401, which the
                // browser reads as "log in again" (assumption A3). Not a rejection either, so no rule id
                // (change request 4.2 -> Decision).
                case AccessTokenResult.ProviderUnavailable:
                    await Problems.WriteAsync(context, Problems.IdpUnavailable);
                    break;

                // A session store operation failed or ran out its deadline, or a refresh ended at the
                // store's bound, and the session is kept. auth.store is the source's to note before it
                // returns, as auth.session is above, so only the body is left here
                // (contracts/request-gate.md -> Rule ids, change request #729).
                case AccessTokenResult.StoreUnavailable:
                    await Problems.WriteAsync(context, Problems.SessionStoreUnavailable);
                    break;

                // The session holds no usable set for this fragment, and is kept. An answer like
                // SessionEnded's 401, not a rejection, so no rule id; the body names no fragment
                // (contracts/http-contract.md -> Errors; #961, T5 decides when the source returns it).
                case AccessTokenResult.FragmentLoginRequired:
                    await Problems.WriteAsync(context, Problems.FragmentLoginRequired);
                    break;

                // An outcome the contract does not name. Never forwarded: with no token to attach the
                // call would go on bare, and that is a decision, not a default. A 500.
                default:
                    throw new InvalidOperationException(
                        $"IAccessTokenSource returned {result.GetType().Name}, which the proxy does not answer.");
            }
        });
    }

    /// <summary>
    /// Whether the request's pins name the route's owner: the same app, and the same fragment or, on a
    /// shell's route, none. The route's side is its metadata, which <see cref="RegistryProxyConfig"/>
    /// writes from the snapshot; the request's is <see cref="IAppFeature"/> and
    /// <see cref="IFragmentFeature"/>, which host resolution pins. A route with no metadata is no route
    /// this proxy built, and fails too.
    /// </summary>
    private static bool PinMatchesRoute(HttpContext context)
    {
        IReadOnlyDictionary<string, string>? metadata = context.GetReverseProxyFeature().Route.Config.Metadata;
        if (metadata is null || !metadata.TryGetValue(RegistryProxyConfig.AppIdKey, out string? routeApp))
        {
            return false;
        }

        metadata.TryGetValue(RegistryProxyConfig.FragmentIdKey, out string? routeFragment);
        string? pinnedApp = context.Features.Get<IAppFeature>()?.App.AppId;
        string? pinnedFragment = context.Features.Get<IFragmentFeature>()?.Fragment.FragmentId;

        return string.Equals(pinnedApp, routeApp, StringComparison.Ordinal)
            && string.Equals(pinnedFragment, routeFragment, StringComparison.Ordinal);
    }
}

/// <summary>
/// The token <see cref="AccessTokenStep"/> acquired for this request, as a request feature. Internal
/// and never logged: <c>contracts/telemetry.md</c> -> Never logged.
/// </summary>
internal sealed record AcquiredToken(string Value)
{
    /// <summary>Kept out of any string a log or an exception could carry.</summary>
    public override string ToString() => nameof(AcquiredToken);
}
