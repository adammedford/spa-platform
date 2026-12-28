using System.Collections.Concurrent;
using System.Diagnostics.Metrics;

namespace Platform.Proxy.Tests;

/// <summary>One recorded point, with its tag values as the types they were recorded with.</summary>
public sealed record DurationPoint(string Meter, string? Unit, double Value, IReadOnlyDictionary<string, object?> Tags);

/// <summary>
/// Every <c>proxy.upstream.duration</c> point one gateway records. It listens by the gateway's own
/// <see cref="IMeterFactory"/>, which is each meter's <see cref="Meter.Scope"/>, because a subscription
/// by name is process-wide and would read the points of every other host running beside this one.
///
/// The gateway records after the client has its answer, so a test disposes the gateway, which waits for
/// the requests in flight, before it reads <see cref="Points"/>.
/// </summary>
public sealed class UpstreamDurations : IDisposable
{
    private readonly MeterListener listener = new();
    private readonly ConcurrentQueue<DurationPoint> points = new();

    private UpstreamDurations(IMeterFactory scope)
    {
        listener.InstrumentPublished = (instrument, subscriber) =>
        {
            if (ReferenceEquals(instrument.Meter.Scope, scope) && instrument.Name == "proxy.upstream.duration")
            {
                subscriber.EnableMeasurementEvents(instrument);
            }
        };
        listener.SetMeasurementEventCallback<double>((instrument, value, tags, _) => points.Enqueue(
            new DurationPoint(
                instrument.Meter.Name,
                instrument.Unit,
                value,
                tags.ToArray().ToDictionary(tag => tag.Key, tag => tag.Value, StringComparer.Ordinal))));
        listener.Start();
    }

    public IReadOnlyList<DurationPoint> Points => [.. points];

    public static UpstreamDurations Watch(ProxyHost gateway)
    {
        ArgumentNullException.ThrowIfNull(gateway);
        return new UpstreamDurations(gateway.Meters);
    }

    public void Dispose() => listener.Dispose();
}
