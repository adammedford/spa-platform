using System.Diagnostics;
using System.Diagnostics.Metrics;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Http;
using Platform.Abstractions;
using Yarp.ReverseProxy.Forwarder;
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
        try
        {
            await next(context);
        }
        finally
        {
            if (context.Features.Get<HandedOn>() is { } handedOn && !ClientResetUnanswered(context))
            {
                RecordOnceAnswered(context, Stopwatch.GetElapsedTime(handedOn.At));
            }
        }
    });

    /// <summary>
    /// Records the point when the server has finished with the request, if a response was started. A
    /// client that left first had none, whatever status YARP set for it: Kestrel starts no response on a
    /// connection it knows is gone
    /// (https://github.com/dotnet/aspnetcore/blob/v10.0.0/src/Servers/Kestrel/Core/src/Internal/Http/HttpProtocol.cs,
    /// ProcessRequests). RequestAborted cannot decide it here: Kestrel cancels it on another thread, and for
    /// an upload cut short YARP can return first. By then an exception that escaped has become the
    /// server's 500, too.
    /// </summary>
    private void RecordOnceAnswered(HttpContext context, TimeSpan elapsed)
    {
        TagList tags = new()
        {
            { "app_id", context.Features.Get<IAppFeature>()?.App.AppId },
            { "api", context.GetReverseProxyFeature().Route.Config.Metadata?.GetValueOrDefault(RegistryProxyConfig.ApiNameKey) },
        };
        if (context.Features.Get<IFragmentFeature>() is { } resolved)
        {
            tags.Add("fragment_id", resolved.Fragment.FragmentId);
        }

        context.Response.OnCompleted(() =>
        {
            if (context.Response.HasStarted)
            {
                tags.Add("status", context.Response.StatusCode);
                duration.Record(elapsed.TotalMilliseconds, tags);
            }

            return Task.CompletedTask;
        });
    }

    /// <summary>
    /// Whether the client reset its connection part-way through its upload, before any status was sent.
    /// Kestrel can still write YARP's 400 to that connection, so a started response does not rule this
    /// one out. The exception does: a malformed body, whose sender is still there to read its 400, fails
    /// with another, under the same <see cref="ForwarderError.RequestBodyClient"/>.
    /// </summary>
    private static bool ClientResetUnanswered(HttpContext context) =>
        !context.Response.HasStarted
        && context.GetForwarderErrorFeature()?.Exception is { } error
        && (error is ConnectionResetException
            || (error is AggregateException several
                && several.Flatten().InnerExceptions.Any(inner => inner is ConnectionResetException)));
}

/// <summary>
/// The mark <see cref="AccessTokenStep"/> leaves on a request it hands to the forwarder, as a request
/// feature: when it did so, as a <see cref="Stopwatch"/> timestamp.
/// </summary>
internal sealed record HandedOn(long At);
