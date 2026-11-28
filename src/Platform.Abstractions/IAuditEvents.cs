namespace Platform.Abstractions;

/// <summary>
/// The one writer of audit events (contracts/telemetry.md -> "Audit events"; GLOSSARY.md, Audit
/// event). The project that raises an event calls it, and <c>Platform.Telemetry</c>'s writer, under a
/// workstream ticket the P2-7 spec writes (ADR-0045, Consequences), is to implement it, owning the
/// line's shape, the instance's sequence and the <c>auth.logins</c> and <c>auth.refreshes</c>
/// counters, so no other project formats an audit event. Until then only <c>Platform.Testing</c>'s
/// double implements it.
///
/// <para>The caller passes what only it knows: the event, its outcome, and, where the contract's
/// table gives them, the reason, app id, session reference and subject. The writer supplies
/// <c>instance</c>, <c>seq</c> and the fields every line shares. Each value is one the table names,
/// written as it spells it; a value the table gives none for is null.</para>
///
/// <para>Writing never decides a request: an implementation fails no caller and delays none, so a
/// call returns without waiting for the line to be written or delivered.</para>
///
/// <para>Source: change request #1275, decided 2026-11-20 (ADR-0045). Freezes on landing, with no
/// marker, as <see cref="IRequestTelemetryFeature"/> did: a new type that changes no existing stage,
/// owner or signature (contracts/README.md -> "What may land between gates").
/// <c>Platform.Testing</c> holds the capturing double.</para>
/// </summary>
public interface IAuditEvents
{
    /// <summary>
    /// Writes one audit event.
    /// </summary>
    /// <param name="eventName">The <c>event</c> field: <c>login</c>, <c>refresh</c>,
    /// <c>logout</c>, <c>backchannel_logout</c>, <c>registry_swap</c> or <c>sessions_purged</c>.</param>
    /// <param name="outcome">The <c>outcome</c> field, one the table gives for the event.</param>
    /// <param name="reason">The <c>reason</c> field, or null where the table gives none.</param>
    /// <param name="appId">The <c>app_id</c> field, or null on a <c>registry_swap</c>.</param>
    /// <param name="sessionRef">The <c>session_ref</c> field, computed with
    /// <see cref="Abstractions.SessionRef.Of"/>, or null where no session exists.</param>
    /// <param name="subject">The <c>sub</c> field, the provider's subject identifier and never
    /// another claim, or null where the table gives none.</param>
    void Write(string eventName, string outcome, string? reason, string? appId, string? sessionRef, string? subject);
}
