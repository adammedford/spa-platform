using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Platform.Abstractions;

namespace Platform.Hosting;

/// <summary>
/// The instance start line (contracts/telemetry.md, "Instance start line"; ADR-0047 decision 2): the one
/// line that binds an instance's id to its build version. One hook writes it, over the
/// <see cref="GatewayInstance"/> the host resolves, so every way of finding an id has the line and none
/// writes it twice (#1585 Q3; #1774). The lines <see cref="GatewayInstance"/> writes about its lookup are
/// its own and say why an id was generated.
/// </summary>
internal sealed partial class InstanceStartLine(GatewayInstance instance, GatewayBuild build, ILoggerFactory loggers) : IHostedService
{
    /// <summary>The category of every line about the instance, this one and the lookup's.</summary>
    public const string Category = "Platform.Hosting.Instance";

    private readonly ILogger logger = loggers.CreateLogger(Category);
    private Task written = Task.CompletedTask;

    /// <summary>
    /// Returns without waiting for an id still being read: the metadata read never holds up the start
    /// (change request P2-5, decision 2). An id already known is logged before this returns.
    /// </summary>
    public Task StartAsync(CancellationToken cancellationToken)
    {
        written = WriteAsync();
        return Task.CompletedTask;
    }

    /// <summary>
    /// Waits for the line, so a host stopped at once has still named itself. The id never faults and
    /// takes at most <see cref="GatewayInstance.MetadataTimeout"/>.
    /// </summary>
    public Task StopAsync(CancellationToken cancellationToken) => written;

    private async Task WriteAsync() => LogStarted(logger, await instance.IdAsync, build.Version);

    // The event name is stated, so a rename of the method cannot move it: #1697 Q11 has every contracted
    // row but the request line and the audit event log under a named id.
    [LoggerMessage(EventName = "instance_started", Level = LogLevel.Information,
        Message = "Instance {Instance} started on build {Version}.")]
    private static partial void LogStarted(ILogger logger, string instance, string version);
}
