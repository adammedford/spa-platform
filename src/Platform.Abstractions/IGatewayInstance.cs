namespace Platform.Abstractions;

/// <summary>
/// The id of the gateway instance this process is, the one <c>/readyz</c> reports
/// (contracts/pipeline.md -> Health endpoints; GLOSSARY.md, Instance), for a reader in a project that
/// may reference no other workstream's: the audit-event writer in <c>Platform.Telemetry</c> puts it
/// on every line as <c>instance</c> (contracts/telemetry.md -> "Audit events").
///
/// <para><c>Platform.Hosting</c>'s <c>GatewayInstance</c> is to implement it, under a workstream
/// ticket the P2-7 spec writes (ADR-0045, Consequences); until then only <c>Platform.Testing</c>'s
/// double does. The id is read once at start-up and may not be known yet, so it is a task: complete
/// once the read has answered, failed or fallen back, and never faulted, so a reader awaits it at
/// most once.</para>
///
/// <para>Source: change request #1275, decided 2026-11-20 (ADR-0045). Freezes on landing, with no
/// marker, as <see cref="IRequestTelemetryFeature"/> did. <c>Platform.Testing</c> holds a fixed-id
/// double.</para>
/// </summary>
public interface IGatewayInstance
{
    /// <summary>The instance's id, once it is known.</summary>
    Task<string> IdAsync { get; }
}
