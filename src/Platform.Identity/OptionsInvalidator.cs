using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Platform.Abstractions;

namespace Platform.Identity;

/// <summary>
/// The options invalidator (plan row 3.6, GLOSSARY.md): after a registry swap it evicts an app's
/// cached cookie and OpenID Connect options when the entry's <see cref="AppDefinition.Fingerprint"/>
/// changed or the entry went, and purges the app's sessions when the entry went, or names a new client
/// or a new issuer.
///
/// The order is the registry's: <see cref="IRegistry.OnSwapped"/> is raised after the swap, so
/// <see cref="IRegistry.Current"/> is already the new snapshot when this runs, and an options build
/// that follows an eviction reads the new entry (swap, then evict). The mechanism is the one the G0
/// spike proved against the real handler (R-C1 to R-C5, ADR-0017), under the frozen types.
///
/// What it leaves alone is as deliberate as what it removes.
/// <list type="bullet">
/// <item>An entry with the same fingerprint keeps its instances, even though the snapshot holds a new
/// record for it (S-D2). Record equality could not decide this: its immutable collections compare by
/// reference (<c>docs/plan/02-contracts.md</c>).</item>
/// <item>A change that keeps the client and the issuer, a rotated secret included, keeps the sessions (S-D3, R-C2).
/// The cookie's data-protection purpose and the login state's both derive from the scheme name, which
/// does not change, so an existing cookie and a login in flight both survive the rebuild (S-D4, R-C3).</item>
/// <item>A new client purges, and the purge is not the only guard: the ticket store refuses a record
/// bound to another client whether or not the purge has run (<see cref="AppBoundTicketStore"/>, N-22).</item>
/// <item>A new issuer under the same client id string purges too, because the sessions hold the old
/// issuer's tokens (#1861). Here the purge is the only guard: a session record names no issuer.</item>
/// </list>
///
/// It subscribes when it is built, and <see cref="OptionsInvalidatorStartup"/> builds it as the host
/// starts, before the registry's first swap: an instance that has served no app request has no options
/// to evict, but a durable store can hold sessions other instances created (#1977). The options setups
/// take it as a dependency too, so no options are ever built before it exists. It resolves the session
/// store only for a purge, so building it at start-up builds no store.
///
/// A purge the store failed is tried again while the registry has no entry for the app (#1978): the
/// sessions left would work again if the same entry were put back. No swap waits for a purge.
/// </summary>
public sealed partial class OptionsInvalidator : IDisposable
{
    /// <summary>
    /// The wait before the first retry of a failed purge, doubled after each failure up to
    /// <see cref="LongestRetryWait"/> and never given up on (#1978). The longest is what an operator
    /// following docs/runbooks/end-app-sessions.md may wait after the store recovers.
    /// </summary>
    private static readonly TimeSpan FirstRetryWait = TimeSpan.FromSeconds(5);

    private static readonly TimeSpan LongestRetryWait = TimeSpan.FromMinutes(1);

    private readonly IRegistry registry;
    private readonly IServiceProvider services;
    private readonly IOptionsMonitorCache<CookieAuthenticationOptions> cookies;
    private readonly IOptionsMonitorCache<OpenIdConnectOptions> oidc;
    private readonly TimeProvider clock;
    private readonly ILogger<OptionsInvalidator> logger;
    private readonly IDisposable subscription;

    /// <summary>Cancelled when the host begins to stop, and when a host that never stopped is disposed.</summary>
    private readonly CancellationTokenSource stopping;
    private readonly CancellationToken stoppingToken;

    private readonly Lock pendingGate = new();
    private readonly List<PendingPurge> pending = [];

    public OptionsInvalidator(
        IRegistry registry,
        IServiceProvider services,
        IOptionsMonitorCache<CookieAuthenticationOptions> cookies,
        IOptionsMonitorCache<OpenIdConnectOptions> oidc,
        TimeProvider clock,
        IHostApplicationLifetime lifetime,
        ILogger<OptionsInvalidator> logger)
    {
        ArgumentNullException.ThrowIfNull(registry);
        ArgumentNullException.ThrowIfNull(lifetime);
        this.registry = registry;
        this.services = services;
        this.cookies = cookies;
        this.oidc = oidc;
        this.clock = clock;
        this.logger = logger;
        stopping = CancellationTokenSource.CreateLinkedTokenSource(lifetime.ApplicationStopping);
        stoppingToken = stopping.Token;
        subscription = registry.OnSwapped(Swapped);
    }

    public void Dispose()
    {
        subscription.Dispose();
        stopping.Cancel();
        stopping.Dispose();
    }

    /// <summary>
    /// Waits, for no longer than <paramref name="ct"/> allows, for the purge attempts in flight once the
    /// host is stopping, when no other attempt starts. An instance that starts later purges nothing for
    /// an app already gone, so an attempt cut short here would leave its sessions in the durable store.
    /// </summary>
    internal async Task DrainAsync(CancellationToken ct)
    {
        Task[] running;
        lock (pendingGate)
        {
            running = [.. pending.Select(purge => purge.Running)];
        }

        try
        {
            await Task.WhenAll(running).WaitAsync(ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            // The host's shutdown timeout: the purge has no completed line, which the runbook reads as failed.
        }
    }

    private void Swapped(RegistrySnapshot old, RegistrySnapshot next)
    {
        // First of all, before any session of the returned entry is likely to exist.
        StopPurgesOfReturnedApps(old, next);

        // Every eviction, then the purges: no app's eviction should wait behind another app's purge.
        List<(string AppId, string Reason)> purges = [];
        foreach (string appId in old.ByAppId.Keys.Union(next.ByAppId.Keys, StringComparer.Ordinal))
        {
            old.ByAppId.TryGetValue(appId, out AppDefinition? before);
            next.ByAppId.TryGetValue(appId, out AppDefinition? after);
            if (string.Equals(before?.Fingerprint, after?.Fingerprint, StringComparison.Ordinal))
            {
                continue;
            }

            cookies.TryRemove(SchemeNames.Cookie(appId));
            oidc.TryRemove(SchemeNames.Oidc(appId));

            // Every fragment scheme of the entry before and after: the whole-entry fingerprint decides,
            // and per-scheme eviction is not adopted (#994). A fragment whose client changed is rebuilt
            // as the new client; its set in a session reads as absent, so no session is purged for it.
            foreach (string fragmentId in (before?.Fragments ?? []).Concat(after?.Fragments ?? [])
                .Select(f => f.FragmentId).Distinct(StringComparer.Ordinal))
            {
                oidc.TryRemove(SchemeNames.Oidc(appId, fragmentId));
            }

            string? reason = before is null ? null
                : after is null ? "removed"
                : !string.Equals(before.OAuth.ClientId, after.OAuth.ClientId, StringComparison.Ordinal) ? "new client"
                : !string.Equals(before.OAuth.Issuer, after.OAuth.Issuer, StringComparison.Ordinal) ? "new issuer"
                : null;
            if (reason is null)
            {
                Log.Evicted(logger, appId, next.Revision);
                continue;
            }

            purges.Add((appId, reason));
        }

        foreach ((string appId, string reason) in purges)
        {
            StartPurge(appId, reason, next.Revision);
        }
    }

    private void StopPurgesOfReturnedApps(RegistrySnapshot old, RegistrySnapshot next)
    {
        PendingPurge[] returned;
        lock (pendingGate)
        {
            pending.RemoveAll(purge => purge.Running.IsCompleted);
            returned = [.. pending.Where(purge => !old.ByAppId.ContainsKey(purge.AppId) && next.ByAppId.ContainsKey(purge.AppId))];
        }

        foreach (PendingPurge purge in returned)
        {
            purge.Returned.Cancel();
        }
    }

    /// <summary>
    /// Starts the app's purge and does not wait for it: the thread is the registry poller's, and a store
    /// that is failing takes its whole deadline to say so, which would hold up the next app's purge and
    /// the next poll (#1978). A purge the store completes synchronously is done when this returns.
    /// </summary>
    private void StartPurge(string appId, string reason, long revision)
    {
        CancellationTokenSource returned = new();
        Task running = PurgeAsync(appId, reason, revision, returned.Token);
        lock (pendingGate)
        {
            pending.Add(new PendingPurge(appId, returned, running));
        }
    }

    /// <summary>
    /// Removes every session of the app, trying again after each failure for as long as the registry has
    /// no entry for it. <see cref="ISessionStore.RemoveAppAsync"/> names an app and no client, so an
    /// attempt made while an entry is live would end the sessions that entry accepts. So the purge of a
    /// replaced client or issuer has its one attempt, at the swap: after a failure the ticket store's
    /// client binding still refuses the sessions of a replaced client, but not those of a replaced issuer
    /// under the same client id, which stay usable (#1952).
    /// </summary>
    /// <param name="returned">
    /// Cancelled when the app comes back, which also stops an attempt in flight before its next delete.
    /// A stopping host cancels only the wait between attempts.
    /// </param>
    private async Task PurgeAsync(string appId, string reason, long revision, CancellationToken returned)
    {
        for (TimeSpan wait = FirstRetryWait; ; wait = wait * 2 < LongestRetryWait ? wait * 2 : LongestRetryWait)
        {
            try
            {
                await services.GetRequiredService<ISessionStore>().RemoveAppAsync(appId, returned);
                Log.Purged(logger, appId, reason, revision);
                return;
            }
            catch (OperationCanceledException) when (returned.IsCancellationRequested)
            {
                // The app came back, which is reported below: the store did not fail.
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                Log.PurgeFailed(logger, e, appId, reason, revision);
            }

            if (!InRegistry())
            {
                using CancellationTokenSource either = CancellationTokenSource.CreateLinkedTokenSource(returned, stoppingToken);
                await Task.Delay(wait, clock, either.Token).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            }

            // The live snapshot as well as the token: the registry replaces it before it tells anyone.
            if (returned.IsCancellationRequested || InRegistry())
            {
                Log.NotCompleted(logger, appId, reason, revision, "the app is in the registry, and another attempt could end sessions its entry accepts");
                return;
            }

            if (stoppingToken.IsCancellationRequested)
            {
                Log.NotCompleted(logger, appId, reason, revision, "the gateway is stopping");
                return;
            }
        }

        bool InRegistry() => registry.Current.ByAppId.ContainsKey(appId);
    }

    /// <summary>A purge that was started: what stops it when its app comes back, and its end.</summary>
    private sealed record PendingPurge(string AppId, CancellationTokenSource Returned, Task Running);

    // App ids and revisions only: nothing here is a credential (contracts/telemetry.md, N-16).
    private static partial class Log
    {
        [LoggerMessage(EventId = 3601, Level = LogLevel.Information,
            Message = "Evicted the cached options of app {AppId} at registry revision {Revision}.")]
        public static partial void Evicted(ILogger logger, string appId, long revision);

        [LoggerMessage(EventId = 3602, Level = LogLevel.Information,
            Message = "Evicted the cached options and purged the sessions of app {AppId} ({Reason}) at registry revision {Revision}.")]
        public static partial void Purged(ILogger logger, string appId, string reason, long revision);

        [LoggerMessage(EventId = 3603, Level = LogLevel.Error,
            Message = "Evicted the cached options of app {AppId} ({Reason}) at registry revision {Revision}, but its sessions could not be purged.")]
        public static partial void PurgeFailed(ILogger logger, Exception exception, string appId, string reason, long revision);

        [LoggerMessage(EventId = 3604, Level = LogLevel.Error,
            Message = "The purge of the sessions of app {AppId} ({Reason}) at registry revision {Revision} was not completed and is not tried again: {Cause}.")]
        public static partial void NotCompleted(ILogger logger, string appId, string reason, long revision, string cause);
    }
}
