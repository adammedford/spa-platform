using System.Collections.Concurrent;
using Platform.Abstractions;

namespace Platform.Testing;

/// <summary>
/// An <see cref="IAuditEvents"/> that keeps every call, standing in for <c>Platform.Telemetry</c>'s
/// writer in a component test project, which runs without the telemetry stage, as
/// <see cref="SettableRequestTelemetryFeature"/> stands in for the request feature. The behaviour to
/// prove is "this project raised this event with these values", in the order it raised them.
/// </summary>
public sealed class CapturingAuditEvents : IAuditEvents
{
    private readonly ConcurrentQueue<CapturedAuditEvent> events = new();

    /// <summary>Every event written, in the order the calls were made.</summary>
    public IReadOnlyList<CapturedAuditEvent> Events => [.. events];

    public void Write(string eventName, string outcome, string? reason, string? appId, string? sessionRef, string? subject) =>
        events.Enqueue(new CapturedAuditEvent(eventName, outcome, reason, appId, sessionRef, subject));
}

/// <summary>One call to <see cref="CapturingAuditEvents"/>, its arguments as given.</summary>
public sealed record CapturedAuditEvent(
    string Event,
    string Outcome,
    string? Reason,
    string? AppId,
    string? SessionRef,
    string? Subject);
