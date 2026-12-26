using System.Diagnostics;

namespace Platform.Telemetry;

/// <summary>
/// The runtime's W3C propagator without baggage: <c>traceparent</c> and <c>tracestate</c> are read from a
/// request and written on a call, and a client's <c>baggage</c> or <c>Correlation-Context</c> is never
/// read, so none of the gateway's own calls carries it on (#1998). The runtime's own reads either name
/// and writes <c>baggage</c>:
/// https://github.com/dotnet/runtime/blob/v10.0.0/src/libraries/System.Diagnostics.DiagnosticSource/src/System/Diagnostics/W3CPropagator.cs.
/// </summary>
internal sealed class TraceContextOnlyPropagator : DistributedContextPropagator
{
    private static readonly DistributedContextPropagator W3C = CreateW3CPropagator();

    public static TraceContextOnlyPropagator Instance { get; } = new();

    /// <summary>
    /// The headers this propagator owns. YARP removes each of them from a proxied request before it
    /// writes its own, so a header not named here passes through as the browser sent it:
    /// https://github.com/dotnet/yarp/blob/v2.3.0/src/ReverseProxy/Forwarder/ReverseProxyPropagator.cs.
    /// </summary>
    public override IReadOnlyCollection<string> Fields { get; } = ["traceparent", "tracestate"];

    public override void Inject(Activity? activity, object? carrier, PropagatorSetterCallback? setter) =>
        W3C.Inject(activity, carrier, setter);

    public override void ExtractTraceIdAndState(object? carrier, PropagatorGetterCallback? getter, out string? traceId, out string? traceState) =>
        W3C.ExtractTraceIdAndState(carrier, getter, out traceId, out traceState);

    public override IEnumerable<KeyValuePair<string, string?>>? ExtractBaggage(object? carrier, PropagatorGetterCallback? getter) => null;
}
