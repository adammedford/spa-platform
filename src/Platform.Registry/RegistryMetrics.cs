using System.Diagnostics.Metrics;
using Microsoft.Extensions.Hosting;
using Platform.Abstractions;

namespace Platform.Registry;

/// <summary>
/// The registry's three metrics, as contracts/telemetry.md -> Metrics gives them (#1775). They describe
/// the instance, so none carries <c>app_id</c>.
///
/// <b>Kept apart from <see cref="RegistrySource"/></b>, which decides what they say, because the poller
/// builds the source late and, when an AWS client cannot be built, never: that is an instance whose
/// <c>registry.revision</c> of 0 an operator most needs to see. It is a hosted service only so that the
/// host builds it at start-up, with or without the poller; starting it does nothing.
/// </summary>
public sealed class RegistryMetrics : IHostedService
{
    private const long NeverConfirmed = -1;

    private readonly TimeProvider time;
    private readonly Counter<long> rejected;

    // UTC ticks, in one word: a poll writes it while a collection reads it.
    private long confirmedAt = NeverConfirmed;

    public RegistryMetrics(IMeterFactory meters, LiveRegistry registry, TimeProvider time)
    {
        ArgumentNullException.ThrowIfNull(meters);
        ArgumentNullException.ThrowIfNull(registry);
        ArgumentNullException.ThrowIfNull(time);
        this.time = time;

        Meter meter = meters.Create("Platform.Registry");
        meter.CreateObservableGauge(
            "registry.revision",
            () => registry.Current.Revision,
            unit: "{revision}",
            description: "The live registry revision; 0 before a snapshot is live.");
        meter.CreateObservableGauge(
            "registry.age_seconds",
            ObserveAge,
            unit: "s",
            description: "Seconds since the document in the store was last confirmed as the one served in full.");
        rejected = meter.CreateCounter<long>(
            "registry.rejected",
            unit: "{candidate}",
            description: "Registry documents refused, by reason.");
    }

    /// <summary>The document in the store is the one the instance serves in full, as of now.</summary>
    internal void Confirmed() => Interlocked.Exchange(ref confirmedAt, time.GetUtcNow().UtcTicks);

    /// <summary>
    /// Counts a poll that refused a document, under the reason the contract names. The other outcomes
    /// refuse nothing: a read that failed, a missing object, and a cold start that went live without
    /// some of its apps.
    /// </summary>
    internal void PollEnded(RefreshOutcome outcome)
    {
        string? reason = outcome switch
        {
            RefreshOutcome.Rejected => "invalid",
            RefreshOutcome.SecretsUnreadable => "secrets_unreadable",
            _ => null,
        };
        if (reason is not null)
        {
            rejected.Add(1, new KeyValuePair<string, object?>("reason", reason));
        }
    }

    Task IHostedService.StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    Task IHostedService.StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    /// <summary>No measurement until the first confirmation; then never negative, though a wall clock can be set back.</summary>
    private IEnumerable<Measurement<double>> ObserveAge()
    {
        long at = Interlocked.Read(ref confirmedAt);
        return at == NeverConfirmed
            ? []
            : [new Measurement<double>(Math.Max(0, TimeSpan.FromTicks(time.GetUtcNow().UtcTicks - at).TotalSeconds))];
    }
}
