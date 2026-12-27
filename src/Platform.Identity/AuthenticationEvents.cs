using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Http;
using Microsoft.Net.Http.Headers;
using Platform.Abstractions;

namespace Platform.Identity;

/// <summary>
/// The OpenID Connect handler's events for every app (plan row 3.5). Applied after the provider's
/// profile has configured the options, so the gateway's rules wrap whatever the profile set rather
/// than being replaced by it (ADR-0011: the profile refines the provider's part, not these).
/// </summary>
internal static class AuthenticationEvents
{
    /// <summary>
    /// The claims a session keeps: the three <c>GET /bff/session</c> returns
    /// (contracts/http-contract.md -> Endpoints). Everything else the ID token carried is dropped at
    /// sign-in, so the ticket in the session store holds no more of the user than the browser may see.
    /// </summary>
    internal static readonly IReadOnlySet<string> KeptClaims = new HashSet<string>(StringComparer.Ordinal) { "sub", "name", "email" };

    /// <summary>
    /// The one page every refused login callback ends on. A constant, so it cannot carry anything
    /// from the request: not the provider's <c>error_description</c>, not the state or code, not the
    /// handler's reason. Which refusal it was is in the request line under <c>auth.callback</c>. The
    /// link starts a fresh login through the shell gate, since <c>/</c> needs a session (ADR-0008).
    /// No style or script, so the baseline content security policy needs nothing added for it.
    /// </summary>
    internal const string FailurePage =
        "<!doctype html>\n"
        + "<html lang=\"en\">\n"
        + "<head><meta charset=\"utf-8\"><title>Sign-in failed</title></head>\n"
        + "<body>\n"
        + "<h1>Sign-in could not be completed</h1>\n"
        + "<p><a href=\"/\">Return to the application</a> to sign in again.</p>\n"
        + "</body>\n"
        + "</html>\n";

    /// <summary>
    /// How many logins one browser keeps in flight on a host, the one being started among them (#1997).
    /// Ten logins are 20 cookies and about 4 KB, well under the 100 headers and 32 KB of them a request may
    /// carry (<c>PlatformSecurityLimits</c>), past which every request on the host is refused.
    /// </summary>
    internal const int LoginsInFlight = 10;

    public static void Apply(OpenIdConnectOptions options)
    {
        OpenIdConnectEvents events = options.Events;
        Func<RedirectContext, Task> profileRedirect = events.OnRedirectToIdentityProvider;
        events.OnRedirectToIdentityProvider = async context =>
        {
            if (!IsNavigation(context.Request))
            {
                // ADR-0008: an unauthenticated fetch gets 401, never a redirect. A redirect to the
                // provider is useless to a fetch: it cannot follow it cross-origin, and an SPA reads
                // 401 as "navigate to /bff/login" (assumption A3). In the composed gateway two cases
                // reach this writer, both the shell gate's challenge: UsePlatformRequestGate refuses a
                // /bff/login that is not a navigation under gate.navigation, read as IsNavigation reads
                // one, so /bff/login's own challenge never raises this event for a fetch. A fetch that
                // presented no cookie is an answer, not a rejection, and carries no rule id. A fetch
                // whose cookie resolved to no session is a rejection under auth.session, which
                // AppSessions.KeyOf noted when the shell gate asked it, before the challenge that
                // raised this event (contracts/changes/issue-160-rejection-table.md). Without that
                // gate, as on this project's own test host, a fetch to /bff/login reaches here too,
                // after any session it carried was discarded. Every way, this writes the body and no
                // rule id.
                context.HandleResponse();
                WithdrawLoginState(context);
                await Problems.WriteAsync(context.HttpContext, Problems.Unauthenticated);
                return;
            }

            ExpireSurplusLoginState(context);
            await profileRedirect(context);
        };

        // Every failure the handler reports ends here: unreadable or tampered state, failed
        // correlation, a refused code exchange, a nonce or token that does not validate, and the
        // provider's own error, access_denied included, which falls through to this event when no
        // AccessDeniedPath is set (RemoteAuthenticationHandler.HandleAccessDeniedErrorAsync, same
        // source as below). Not chained to a profile's handler: the page is the gateway's alone.
        events.OnRemoteFailure = async context =>
        {
            context.HandleResponse();
            await FailAsync(context.HttpContext);
        };

        Func<TicketReceivedContext, Task> profileTicket = events.OnTicketReceived;
        events.OnTicketReceived = async context =>
        {
            await profileTicket(context);
            if (context.Principal is { } principal)
            {
                context.Principal = Trimmed(principal);
            }
        };
    }

    /// <summary>
    /// Ends a refused callback on <see cref="FailurePage"/> with 400 under <c>auth.callback</c>. The page
    /// ends the response, so the rule is only noted (#142, Q11). A fragment callback whose state carries
    /// no hop ends here too (#994).
    /// </summary>
    internal static async Task FailAsync(HttpContext context)
    {
        Rejection.Note(context, RuleIds.AuthCallback);
        HttpResponse response = context.Response;
        response.StatusCode = StatusCodes.Status400BadRequest;
        response.ContentType = "text/html; charset=utf-8";
        response.Headers.CacheControl = "no-store";
        await response.WriteAsync(FailurePage, context.RequestAborted);
    }

    /// <summary>
    /// One identity with the kept claims, under the original's authentication type and name and role
    /// claim types, so it is still authenticated and still reads its name the same way. The handler
    /// signs in with whatever principal this event leaves on the context
    /// (https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Security/Authentication/Core/src/RemoteAuthenticationHandler.cs,
    /// HandleRequestAsync).
    /// </summary>
    private static ClaimsPrincipal Trimmed(ClaimsPrincipal principal)
    {
        ClaimsIdentity source = principal.Identities.First();
        ClaimsIdentity kept = new(
            principal.Claims.Where(c => KeptClaims.Contains(c.Type)).Select(c => new Claim(c.Type, c.Value, c.ValueType, c.Issuer)),
            source.AuthenticationType,
            source.NameClaimType,
            source.RoleClaimType);
        return new ClaimsPrincipal(kept);
    }

    /// <summary>
    /// The handler writes the nonce and correlation cookies before it raises this event
    /// (https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Security/Authentication/OpenIdConnect/src/OpenIdConnectHandler.cs,
    /// HandleChallengeAsyncInternal). No login starts on a 401, so they are taken back off the
    /// response rather than left in the browser for a login that never comes.
    /// </summary>
    private static void WithdrawLoginState(RedirectContext context)
    {
        string?[] prefixes = [context.Options.CorrelationCookie.Name, context.Options.NonceCookie.Name];
        IHeaderDictionary headers = context.Response.Headers;
        headers.SetCookie = new([.. headers.SetCookie.Where(cookie => !prefixes.Any(prefix =>
            !string.IsNullOrEmpty(prefix) && cookie is not null && cookie.StartsWith(prefix, StringComparison.Ordinal)))]);
    }

    /// <summary>
    /// Keeps the browser at <see cref="LoginsInFlight"/> logins by expiring the login-state cookies of
    /// earlier ones as another starts (#1997): only a login's own callback deletes them otherwise, so those
    /// of a login nobody finishes would stay until they expire. The login being started is always kept,
    /// since its cookies are on this response and not in the request. An earlier one that is expired ends
    /// as any login without its cookies does: on <see cref="FailurePage"/>, or, for a fragment's hop, with
    /// the chain going on and that fragment reading <c>loginRequired</c>.
    ///
    /// Which earlier ones go follows the order the browser sent its cookies in, the only sign of age a
    /// request carries for both kinds: a correlation cookie's name is random. RFC 6265 asks a browser to
    /// send older cookies first, and tells a server not to rely on it
    /// (https://www.rfc-editor.org/rfc/rfc6265#section-5.4 and #section-4.2.2). The bound does not: in any
    /// other order as many are expired, though not the oldest, and a login may lose one cookie of its two.
    ///
    /// The two kinds are counted apart, because a callback refused after its correlation cookie was read
    /// leaves its nonce cookie behind. The bound is applied only here, to what this request carried, so
    /// logins started at nearly the same moment can briefly exceed it, until the next one starts.
    /// </summary>
    private static void ExpireSurplusLoginState(RedirectContext context)
    {
        HttpContext http = context.HttpContext;
        // Parsed from the header, because Request.Cookies promises no order. The parser skips a pair that
        // is no cookie, whose name could not be written back.
        if (!CookieHeaderValue.TryParseList([.. http.Request.Headers.Cookie.OfType<string>()], out IList<CookieHeaderValue>? sent))
        {
            return;
        }

        foreach (CookieBuilder cookie in new[] { context.Options.CorrelationCookie, context.Options.NonceCookie })
        {
            string[] held = [.. sent.Select(c => c.Name.ToString()).Where(name => name.StartsWith(cookie.Name!, StringComparison.Ordinal))];
            foreach (string name in held.SkipLast(LoginsInFlight - 1))
            {
                // With the attributes the cookie was set with, whatever the profile made them: a browser
                // ignores a __Host- cookie without Secure and Path=/, a deletion included.
                http.Response.Cookies.Delete(name, cookie.Build(http));
            }
        }
    }

    /// <summary>
    /// A navigation is what the browser says it is, read the way contracts/request-gate.md reads one
    /// for <c>/bff/login</c> (<c>gate.navigation</c>): <c>Sec-Fetch-Mode: navigate</c> and
    /// <c>Sec-Fetch-Dest: document</c>, each sent once
    /// (https://www.w3.org/TR/fetch-metadata/#sec-fetch-mode-header). A frame or object loading the
    /// shell is not one, so it is not sent to a provider that would only be framed. A request without
    /// fetch metadata is not one either: the gateway never redirects a request it cannot show is a
    /// navigation, the same reading the request gate gives a missing header (ADR-0007).
    /// </summary>
    internal static bool IsNavigation(HttpRequest request) =>
        Single(request, "Sec-Fetch-Mode", "navigate") && Single(request, "Sec-Fetch-Dest", "document");

    private static bool Single(HttpRequest request, string header, string value) =>
        request.Headers[header] is { Count: 1 } values
        && string.Equals(values[0], value, StringComparison.Ordinal);
}
