using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Platform.Abstractions;

namespace Platform.Registry;

/// <summary>
/// The registry start line (contracts/telemetry.md, "Registry start line"; ADR-0047 decision 2): which
/// build this instance is and which <c>schemaVersion</c> values it applies, so an operator sees during a
/// rollout which instances would refuse a document before writing it.
/// </summary>
internal sealed partial class RegistryStartLine(GatewayBuild build, RegistrySchemaCeiling ceiling, ILoggerFactory loggers) : IHostedService
{
    private readonly ILogger logger = loggers.CreateLogger("Platform.Registry");

    public Task StartAsync(CancellationToken cancellationToken)
    {
        // An array, not a lazy sequence: the console formatter writes a read-only list of integers as a
        // JSON array and anything else as its text.
        int[] versions = [.. RegistrySchemas.SchemaVersions.Where(version => !(version > ceiling.MaxSchemaVersion))];
        LogStarted(logger, build.Version, versions);
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    // The event name is stated, so a rename of the method cannot move it: #1697 Q11 has every contracted
    // row but the request line and the audit event log under a named id.
    [LoggerMessage(EventName = "registry_started", Level = LogLevel.Information,
        Message = "Build {Version} applies registry documents at schemaVersion {SchemaVersions}.")]
    private static partial void LogStarted(ILogger logger, string version, IReadOnlyList<int> schemaVersions);
}
