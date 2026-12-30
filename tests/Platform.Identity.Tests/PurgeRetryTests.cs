using System.Collections.Concurrent;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Identity.Tests;

/// <summary>
/// #1978: a purge the session store failed is tried again until it succeeds, unless the app returns to
/// the registry or the gateway stops. The seams are a registry swap, the session store's interface, the
/// container's clock, the host's stop and the lines the options invalidator writes.
/// </summary>
public sealed class PurgeRetryTests
{
    private const int Purged = 3602;
    private const int PurgeFailed = 3603;
    private const int NotCompleted = 3604;

    private static readonly AppDefinition App1 = TestApps.Entry("app1", issuer: IdentityGateway.IssuerName);
    private static readonly AppDefinition App2 = TestApps.Entry("app2", issuer: IdentityGateway.IssuerName);
    private static readonly AppDefinition App3 = TestApps.Entry("app3", issuer: IdentityGateway.IssuerName);

    private readonly CapturedLog log = new();
    private readonly RetryClock clock = new();
    private readonly PurgeStore store = new();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_failed_purge_of_a_removed_app_is_retried_until_its_sessions_are_gone_with_no_further_registry_change()
    {
        await using IdentityGateway gateway = await StartAsync(App1, App2);
        string removed = await store.CreateAsync(SessionOf(App1), Ct);
        string kept = await store.CreateAsync(SessionOf(App2), Ct);
        store.OnPurge = Unavailable;

        await gateway.SwapAsync(App2);
        await NextRetryAsync(1);
        await NextRetryAsync(2);
        Assert.NotNull(await store.GetAsync(removed, Ct));
        Assert.Equal(3, Lines(PurgeFailed).Count);
        Assert.Empty(Lines(Purged));

        store.OnPurge = null;
        await NextRetryAsync(3);

        await Until(() => Lines(Purged).Count > 0);
        Assert.Null(await store.GetAsync(removed, Ct));
        Assert.NotNull(await store.GetAsync(kept, Ct));
        Assert.Equal(3, Lines(PurgeFailed).Count);
        // The runbook reads a task's purge by "app $APP (removed)" (docs/runbooks/end-app-sessions.md).
        Assert.All([.. Lines(PurgeFailed), .. Lines(Purged)], line => Assert.Contains("app app1 (removed)", line, StringComparison.Ordinal));
        Assert.Empty(Lines(NotCompleted));
    }

    [Fact]
    public async Task The_wait_between_attempts_doubles_from_5_seconds_to_a_minute_and_stays_there()
    {
        await using IdentityGateway gateway = await StartAsync(App1, App2);
        store.OnPurge = Unavailable;

        await gateway.SwapAsync(App2);
        for (int retry = 1; retry <= 6; retry++)
        {
            await NextRetryAsync(retry);
        }

        Assert.Equal([5, 10, 20, 40, 60, 60, 60], clock.Waits.Select(wait => wait.TotalSeconds));
        Assert.Equal(7, store.Attempts.Count);
    }

    [Fact]
    public async Task A_pending_purge_stops_when_the_app_returns_and_a_line_says_it_was_not_completed()
    {
        await using IdentityGateway gateway = await StartAsync(App1, App2);
        string old = await store.CreateAsync(SessionOf(App1), Ct);
        store.OnPurge = Unavailable;
        await gateway.SwapAsync(App2);
        store.OnPurge = null;

        await gateway.SwapAsync(App1, App2);

        // The clock has not moved: the return itself ends the wait.
        await Until(() => Lines(NotCompleted).Count > 0);
        string fresh = await store.CreateAsync(SessionOf(App1), Ct);
        clock.Advance(TimeSpan.FromHours(1));
        await gateway.StopAsync();
        Assert.Contains("app app1 (removed)", Assert.Single(Lines(NotCompleted)), StringComparison.Ordinal);
        Assert.Contains("the app is in the registry", Assert.Single(Lines(NotCompleted)), StringComparison.Ordinal);
        Assert.Equal(["app1"], store.Attempts);
        Assert.NotNull(await store.GetAsync(old, Ct));
        Assert.NotNull(await store.GetAsync(fresh, Ct));
        Assert.Empty(Lines(Purged));
    }

    [Fact]
    public async Task An_attempt_in_flight_when_the_app_returns_is_cancelled_and_never_repeated_though_the_app_goes_again()
    {
        // The store is slow to notice, so the app has gone once more by the time the first purge ends. That
        // removal has a purge of its own; the first must not go round again on its cancelled token.
        await using IdentityGateway gateway = await StartAsync(App1, App2);
        TaskCompletionSource answer = new(TaskCreationOptions.RunContinuationsAsynchronously);
        store.OnPurge = async (_, ct) =>
        {
            await answer.Task;
            ct.ThrowIfCancellationRequested();
        };
        await gateway.SwapAsync(App2);
        await gateway.SwapAsync(App1, App2);
        store.OnPurge = null;
        await gateway.SwapAsync(App2);

        answer.SetResult();

        await Until(() => Lines(NotCompleted).Count > 0);
        await gateway.StopAsync();
        Assert.Contains("at registry revision 2", Assert.Single(Lines(NotCompleted)), StringComparison.Ordinal);
        Assert.Contains("at registry revision 4", Assert.Single(Lines(Purged)), StringComparison.Ordinal);
        Assert.Equal(["app1", "app1"], store.Attempts);
        Assert.Empty(Lines(PurgeFailed));
    }

    [Fact]
    public async Task A_retry_due_while_the_swap_that_returns_the_app_is_still_being_told_makes_no_attempt()
    {
        // The registry replaces the snapshot, then tells its subscribers one by one. This one is told
        // before the invalidator and ends the wait there, when only the live snapshot shows the return.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync(
            [App1, App2],
            services => services.AddSingleton(log.Provider).AddSingleton<TimeProvider>(clock),
            sessions: new RecordingSessionStore(store));
        using IDisposable first = gateway.Registry.OnSwapped((_, next) =>
        {
            if (next.ByAppId.ContainsKey("app1"))
            {
                clock.Advance(TimeSpan.FromSeconds(5));
                Assert.True(SpinWait.SpinUntil(() => store.Attempts.Count > 1 || Lines(NotCompleted).Count > 0, TimeSpan.FromSeconds(10)));
            }
        });
        await gateway.StartHostAsync();
        store.OnPurge = Unavailable;
        await gateway.SwapAsync(App2);

        await gateway.SwapAsync(App1, App2);

        Assert.Equal(["app1"], store.Attempts);
        Assert.Single(Lines(NotCompleted));
    }

    [Theory]
    [InlineData("new client")]
    [InlineData("new issuer")]
    public async Task A_failed_purge_of_an_app_still_in_the_registry_is_not_retried(string reason)
    {
        // A purge names an app and no client, so a retry would end the sessions of users who have since
        // signed in under the new entry. The old issuer's surviving sessions are #1952's.
        await using IdentityGateway gateway = await StartAsync(App1, App2);
        store.OnPurge = Unavailable;
        AppDefinition replaced = App1 with
        {
            OAuth = reason == "new client"
                ? App1.OAuth with { ClientId = "client-app1-b" }
                : App1.OAuth with { Issuer = IdentityGateway.SecondIssuerName },
            Fingerprint = "sha256:app1-replaced",
        };

        await gateway.SwapAsync(replaced, App2);

        // Said at the failure: there is no wait to end.
        Assert.Single(Lines(NotCompleted));
        store.OnPurge = null;
        string fresh = await store.CreateAsync(SessionOf(replaced), Ct);
        clock.Advance(TimeSpan.FromHours(1));
        await gateway.StopAsync();
        Assert.Equal(["app1"], store.Attempts);
        Assert.NotNull(await store.GetAsync(fresh, Ct));
        Assert.Contains($"app app1 ({reason})", Assert.Single(Lines(PurgeFailed)), StringComparison.Ordinal);
        Assert.Contains("the app is in the registry", Assert.Single(Lines(NotCompleted)), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_replaced_apps_purge_in_flight_goes_on_through_a_later_swap()
    {
        // Only a return ends a purge early. This app never left, and its old issuer's sessions have no
        // other guard (#1861).
        await using IdentityGateway gateway = await StartAsync(App1, App2);
        string old = await store.CreateAsync(SessionOf(App1), Ct);
        TaskCompletionSource answer = new(TaskCreationOptions.RunContinuationsAsynchronously);
        store.OnPurge = async (_, ct) =>
        {
            await answer.Task;
            ct.ThrowIfCancellationRequested();
        };
        AppDefinition moved = App1 with
        {
            OAuth = App1.OAuth with { Issuer = IdentityGateway.SecondIssuerName },
            Fingerprint = "sha256:app1-moved",
        };
        await gateway.SwapAsync(moved, App2);

        await gateway.SwapAsync(moved, App2 with { Fingerprint = "sha256:app2-released" });
        answer.SetResult();

        await Until(() => Lines(Purged).Count > 0 || Lines(NotCompleted).Count > 0);
        Assert.Null(await store.GetAsync(old, Ct));
        Assert.Single(Lines(Purged));
    }

    [Fact]
    public async Task A_purge_the_store_never_answers_delays_neither_another_apps_purge_nor_the_next_swap()
    {
        // The registry poller waits for each swap to be told, so a swap that returns is a poll that goes on.
        // app1 is told first and its first attempt hangs, as a store does until its deadline.
        await using IdentityGateway gateway = await StartAsync(App1, App2, App3);
        string second = await store.CreateAsync(SessionOf(App2), Ct);
        string third = await store.CreateAsync(SessionOf(App3), Ct);
        TaskCompletionSource never = new(TaskCreationOptions.RunContinuationsAsynchronously);
        store.OnPurge = (appId, _) => appId == "app1" ? never.Task : Task.CompletedTask;

        try
        {
            await Task.Run(() => gateway.SwapAsync(App2, App3), Ct).WaitAsync(TimeSpan.FromSeconds(10), Ct);
            await Task.Run(() => gateway.SwapAsync(App3), Ct).WaitAsync(TimeSpan.FromSeconds(10), Ct);
            await Task.Run(() => gateway.SwapAsync(), Ct).WaitAsync(TimeSpan.FromSeconds(10), Ct);

            Assert.Null(await store.GetAsync(second, Ct));
            Assert.Null(await store.GetAsync(third, Ct));
            Assert.Equal(["app1", "app2", "app3"], store.Attempts);
        }
        finally
        {
            never.SetResult();
        }
    }

    [Fact]
    public async Task Stopping_the_gateway_stops_the_retries_and_a_line_says_the_purge_was_not_completed()
    {
        await using IdentityGateway gateway = await StartAsync(App1, App2);
        store.OnPurge = Unavailable;
        await gateway.SwapAsync(App2);

        await gateway.StopAsync();

        // The clock has not moved: the stop itself ends the wait.
        Assert.Contains("the gateway is stopping", Assert.Single(Lines(NotCompleted)), StringComparison.Ordinal);
        clock.Advance(TimeSpan.FromHours(1));
        Assert.Equal(["app1"], store.Attempts);
    }

    [Fact]
    public async Task Disposing_a_host_that_was_never_stopped_stops_the_retries()
    {
        IdentityGateway gateway = await StartAsync(App1, App2);
        await using (gateway)
        {
            store.OnPurge = Unavailable;
            await gateway.SwapAsync(App2);
        }

        await Until(() => Lines(NotCompleted).Count > 0);
        Assert.Equal(["app1"], store.Attempts);
    }

    [Fact]
    public async Task An_attempt_in_flight_when_the_gateway_stops_is_waited_for()
    {
        // An instance that starts later has never held the app, so nothing else would end its sessions.
        await using IdentityGateway gateway = await StartAsync(App1, App2);
        string removed = await store.CreateAsync(SessionOf(App1), Ct);
        TaskCompletionSource answer = new(TaskCreationOptions.RunContinuationsAsynchronously);
        store.OnPurge = async (_, ct) =>
        {
            await answer.Task;
            ct.ThrowIfCancellationRequested();
        };
        await gateway.SwapAsync(App2);

        Task stop = gateway.StopAsync();
        await Until(() => gateway.Lifetime.ApplicationStopping.IsCancellationRequested);
        await Task.Delay(TimeSpan.FromMilliseconds(100), Ct);
        Assert.False(stop.IsCompleted, "The host stopped with a purge in flight.");
        answer.SetResult();
        await stop;

        Assert.Null(await store.GetAsync(removed, Ct));
        Assert.Single(Lines(Purged));
    }

    [Fact]
    public async Task A_purge_the_store_never_answers_does_not_hold_the_stop_past_the_hosts_own_limit()
    {
        await using IdentityGateway gateway = await StartAsync(App1, App2);
        TaskCompletionSource never = new(TaskCreationOptions.RunContinuationsAsynchronously);
        store.OnPurge = (_, _) => never.Task;
        await gateway.SwapAsync(App2);

        await gateway.StopWithinAsync(TimeSpan.FromMilliseconds(200)).WaitAsync(TimeSpan.FromSeconds(10), Ct);

        Assert.Empty(Lines(Purged));
        never.SetResult();
    }

    private static Task Unavailable(string appId, CancellationToken ct) => throw new IOException("The session store is unavailable.");

    /// <summary>A gateway whose host has started, so the invalidator hears swaps with no request sent (#1977).</summary>
    private async Task<IdentityGateway> StartAsync(params AppDefinition[] apps)
    {
        IdentityGateway gateway = await IdentityGateway.StartAsync(
            apps,
            services => services.AddSingleton(log.Provider).AddSingleton<TimeProvider>(clock),
            sessions: new RecordingSessionStore(store),
            secondIssuer: true);
        await gateway.StartHostAsync();
        return gateway;
    }

    /// <summary>Ends the <paramref name="nth"/> wait between attempts, once it has begun, and waits for the attempt after it.</summary>
    private async Task NextRetryAsync(int nth)
    {
        await Until(() => clock.Waits.Count >= nth);
        int before = store.Attempts.Count;
        clock.Advance(clock.Waits[nth - 1]);
        await Until(() => store.Attempts.Count > before);
        await Until(() => clock.Waits.Count > nth || Lines(Purged).Count > 0);
    }

    private IReadOnlyList<string> Lines(int eventId) => [.. log.Lines.Where(l => l.EventId.Id == eventId).Select(l => l.Message)];

    private static async Task Until(Func<bool> done)
    {
        using CancellationTokenSource deadline = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(10));
        while (!done())
        {
            await Task.Delay(TimeSpan.FromMilliseconds(2), deadline.Token);
        }
    }

    /// <summary>A live session of <paramref name="app"/>, as a login on another instance would have stored it.</summary>
    private static SessionRecord SessionOf(AppDefinition app) => new(
        app.AppId,
        app.OAuth.ClientId,
        Subject: "alice",
        CreatedAt: TestClock.Instant,
        ExpiresAt: TestClock.Instant.AddHours(8),
        Version: 1,
        Ticket: new byte[] { 1, 2, 3 });
}

/// <summary>A session store whose purge a test can fail or hold, and which records every purge it was asked for.</summary>
internal sealed class PurgeStore : ISessionStore
{
    private readonly InMemorySessionStore inner = new();
    private readonly ConcurrentQueue<string> attempts = new();

    /// <summary>Runs before a purge reaches the records, when set: it throws to fail the purge, or waits to hold it.</summary>
    public Func<string, CancellationToken, Task>? OnPurge { get; set; }

    /// <summary>The app of every purge asked for, oldest first.</summary>
    public IReadOnlyList<string> Attempts => [.. attempts];

    public Task<string> CreateAsync(SessionRecord record, CancellationToken ct) => inner.CreateAsync(record, ct);

    public Task<SessionRecord?> GetAsync(string key, CancellationToken ct) => inner.GetAsync(key, ct);

    public Task<bool> ReplaceAsync(string key, SessionRecord record, long expectedVersion, CancellationToken ct) =>
        inner.ReplaceAsync(key, record, expectedVersion, ct);

    public Task RemoveAsync(string key, CancellationToken ct) => inner.RemoveAsync(key, ct);

    public async Task RemoveAppAsync(string appId, CancellationToken ct)
    {
        attempts.Enqueue(appId);
        if (OnPurge is { } script)
        {
            await script(appId, ct);
        }

        await inner.RemoveAppAsync(appId, ct);
    }
}

/// <summary>
/// The container's clock, moved by hand, which records the wait of every timer set on it, so a test
/// advances it only once the wait it means to end has begun.
/// </summary>
internal sealed class RetryClock() : FakeTimeProvider(TestClock.Instant)
{
    private readonly ConcurrentQueue<TimeSpan> waits = new();

    public IReadOnlyList<TimeSpan> Waits => [.. waits];

    public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
    {
        ITimer timer = base.CreateTimer(callback, state, dueTime, period);
        if (dueTime != Timeout.InfiniteTimeSpan)
        {
            waits.Enqueue(dueTime);
        }

        return timer;
    }
}
