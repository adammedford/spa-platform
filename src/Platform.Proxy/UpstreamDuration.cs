using System.Diagnostics;
using System.Diagnostics.Metrics;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Platform.Abstractions;
using Yarp.ReverseProxy.Model;

namespace Platform.Proxy;

/// <summary>
/// <c>proxy.upstream.duration</c>, the row <c>contracts/telemetry.md</c> -> Metrics gives it: one point
/// for each API request the gateway forwarded, from the token step's hand-over to the final status,
/// tagged with the status the gateway answered (#1772).
///
/// It is the outermost step of the proxy's pipeline, so <see cref="UpstreamFailure"/> has settled a
/// 502 or 504 by the time it reads the status. That puts it outside <see cref="AccessTokenStep"/> too,
/// so it records only a request that step marked with a <see cref="HandedOn"/>: one the step answered
/// itself never counts as upstream time.
/// </summary>
internal sealed class UpstreamDuration
{
    private readonly Histogram<double> duration;

    public UpstreamDuration(IMeterFactory meters) =>
        duration = meters.Create("Platform.Proxy").CreateHistogram<double>(
            "proxy.upstream.duration",
            unit: "ms",
            description: "How long a forwarded API request took, by app, API, status and fragment.");

    internal void Use(IApplicationBuilder proxy) => proxy.Use(async (context, next) =>
    {
        bool failed = false;
        try
        {
            await next(context);
        }
        catch
        {
            failed = true;
            throw;
        }
        finally
        {
            Record(context, failed);
        }
    });

    /// <summary>
    /// Whether the client left before any status was sent to it. YARP still sets one, 400 or 502 by how
    /// far the forward had got, but nobody was answered it, so it is not a status the gateway chose
    /// (https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/HttpForwarder.cs,
    /// HandleRequestFailureAsync and HandleResponseBodyErrorAsync), and <see cref="UpstreamFailure"/>'s body
    /// for that 502 throws on the aborted request rather than starting the response. A response that has started keeps
    /// the status it was sent with, whoever ended it.
    /// </summary>
    private static bool ClientLeftUnanswered(HttpContext context) =>
        !context.Response.HasStarted && context.RequestAborted.IsCancellationRequested;

    private void Record(HttpContext context, bool failed)
    {
        if (context.Features.Get<HandedOn>() is not { } handedOn || ClientLeftUnanswered(context))
        {
            return;
        }

        // An exception the response had not started for becomes a 500 at the server, after this, as
        // UsePlatformTelemetry reads it for gateway.requests.
        int status = failed && !context.Response.HasStarted
            ? StatusCodes.Status500InternalServerError
            : context.Response.StatusCode;

        TagList tags = new()
        {
            { "app_id", context.Features.Get<IAppFeature>()?.App.AppId },
            { "api", context.GetReverseProxyFeature().Route.Config.Metadata?.GetValueOrDefault(RegistryProxyConfig.ApiNameKey) },
            { "status", status },
        };
        if (context.Features.Get<IFragmentFeature>() is { } resolved)
        {
            tags.Add("fragment_id", resolved.Fragment.FragmentId);
        }

        duration.Record(Stopwatch.GetElapsedTime(handedOn.At).TotalMilliseconds, tags);
    }
}

/// <summary>
/// The mark <see cref="AccessTokenStep"/> leaves on a request it hands to the forwarder, as a request
/// feature: when it did so, as a <see cref="Stopwatch"/> timestamp.
/// </summary>
internal sealed record HandedOn(long At);
