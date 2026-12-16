using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Registry.Tests;

/// <summary>
/// #1759, bounded reads (decided on #1586 Q1): the registry source and the Parameter Store secret
/// source end a stalled read on their own <see cref="TimeProvider"/> deadlines, 10 s for the registry
/// object's response, 10 s for its body, 10 s per parameter and 30 s for the whole preload, and the
/// poll's stopping token ends any of them at once. On <see cref="TestClock"/>, each deadline is shown
/// not to fire a millisecond before its time and to fire at it, so a changed constant fails its test.
/// </summary>
public sealed class DeadlineTests
{
    private const string Key = "registry/registry.json";
    private const string App1Ref = "ssm:/spa-platform/poc/apps/app1/client-secret:1";
    private const string App1ReportsRef = "ssm:/spa-platform/poc/apps/app1/fragments/reports/client-secret:1";
    private const string App1Name = "/spa-platform/poc/apps/app1/client-secret";
    private const string App2Name = "/spa-platform/poc/apps/app2/client-secret";

    private static readonly TimeSpan Tick = TimeSpan.FromMilliseconds(1);

    /// <summary>How long a test waits, in real time, for what the fake clock has already decided.</summary>
    private static readonly TimeSpan Settle = TimeSpan.FromSeconds(10);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly FakeTimeProvider clock = TestClock.New();
    private readonly CapturedLog logs = new();
    private readonly SwitchableObjectStore store = new(new InMemoryObjectStore());
    private readonly SwitchableSecretSource secrets = new(new FakeClientSecretSource { [App1Ref] = "s3cret", [App1ReportsRef] = "s3cret-reports" });
    private readonly LiveRegistry registry;
    private readonly RegistrySource source;

    public DeadlineTests()
    {
        registry = new LiveRegistry(logs.CreateLogger<LiveRegistry>());
        source = new RegistrySource(store, secrets, Examples.Policy(), registry, Key, logs.CreateLogger<RegistrySource>(), clock);
    }

    /// <summary>Mutation: change ObjectHeaderDeadline to 11 s, and the poll is still running at 10 s.</summary>
    [Fact]
    public async Task A_registry_read_that_never_answers_ends_the_poll_at_ten_seconds()
    {
        RegistrySnapshot live = await GoLive();
        Stall stall = new();
        store.Answer = stall.WaitAsync<StoredObject?>;

        RefreshOutcome outcome = await PollEndingAt(stall, TimeSpan.FromSeconds(10));

        Assert.Equal(RefreshOutcome.Failed, outcome);
        Assert.Same(live, registry.Current);
        Assert.Equal(RegistryFailure.DeadlineExceeded, LoggedFailure());
    }

    /// <summary>Mutation: read the body with the poll's token alone, and the poll never ends.</summary>
    [Fact]
    public async Task A_body_read_that_stalls_ends_the_poll_at_ten_seconds()
    {
        RegistrySnapshot live = await GoLive();
        Stall stall = new();
        store.Answer = _ => Task.FromResult<StoredObject?>(
            new StoredObject(new ScriptedStream(stall), "\"stalled\"", Length: null, NotModified: false));

        RefreshOutcome outcome = await PollEndingAt(stall, TimeSpan.FromSeconds(10));

        Assert.Equal(RefreshOutcome.Failed, outcome);
        Assert.Same(live, registry.Current);
        Assert.Equal(RegistryFailure.DeadlineExceeded, LoggedFailure());
    }

    /// <summary>Mutation: change SecretBatchDeadline to 31 s, and the poll is still running at 30 s.</summary>
    [Fact]
    public async Task A_preload_that_stalls_ends_the_poll_at_thirty_seconds_as_failed()
    {
        RegistrySnapshot live = await GoLive();
        await Replace(Examples.Registry().WithRevision(43).ToJsonString());
        Stall stall = new();
        secrets.Stall = stall;

        RefreshOutcome outcome = await PollEndingAt(stall, TimeSpan.FromSeconds(30));

        Assert.Equal(RefreshOutcome.Failed, outcome);
        Assert.Same(live, registry.Current);
        Assert.Equal(RegistryFailure.DeadlineExceeded, LoggedFailure());
    }

    /// <summary>
    /// One stalled parameter costs that parameter, at 10 s, and not its siblings or the batch.
    /// Mutation: change SecretLoadDeadline to 11 s, and the preload is still running at 10 s; let the
    /// deadline's cancellation propagate, and the preload throws.
    /// </summary>
    [Fact]
    public async Task One_parameter_that_stalls_is_deadline_exceeded_at_ten_seconds_while_its_siblings_load()
    {
        StubParameterStore ssm = new();
        ssm.Put(App1Name, 1, "s3cret");
        Stall stall = new();
        ssm.StallOn(App2Name + ":1", stall);
        ParameterStoreClientSecretSource parameters = new(ssm, NullLogger<ParameterStoreClientSecretSource>.Instance, clock);

        Task preload = parameters.PreloadAsync(["ssm:" + App2Name + ":1", "ssm:" + App1Name + ":1"], Ct);
        await stall.Entered.WaitAsync(Settle, Ct);
        clock.Advance(TimeSpan.FromSeconds(10) - Tick);
        await Task.Delay(TimeSpan.FromMilliseconds(50), Ct);
        Assert.False(preload.IsCompleted, "the parameter's deadline fired before 10 s");
        clock.Advance(Tick);
        await preload.WaitAsync(Settle, Ct);

        Assert.Equal("s3cret", parameters.Get("ssm:" + App1Name + ":1"));
        InvalidOperationException ex = Assert.Throws<InvalidOperationException>(() => parameters.Get("ssm:" + App2Name + ":1"));
        Assert.Contains("could not be read (deadline_exceeded)", ex.Message, StringComparison.Ordinal);
    }

    public static TheoryData<string> InFlight => ["registry read", "body read", "per-parameter read", "preload"];

    /// <summary>
    /// A stop ends whatever is in flight at once, with no clock advance: every deadline's token source
    /// links the poll's token. Mutation: build any one deadline's token source without the poll's
    /// token, and its row waits for a deadline the clock never reaches.
    /// </summary>
    [Theory]
    [MemberData(nameof(InFlight))]
    public async Task Cancelling_the_poll_cancels_an_in_flight_read_at_once(string what)
    {
        RegistrySnapshot live = await GoLive();
        Stall stall = new();
        RegistrySource polled = source;
        switch (what)
        {
            case "registry read":
                store.Answer = stall.WaitAsync<StoredObject?>;
                break;
            case "body read":
                store.Answer = _ => Task.FromResult<StoredObject?>(
                    new StoredObject(new ScriptedStream(stall), "\"stalled\"", Length: null, NotModified: false));
                break;
            case "preload":
                await Replace(Examples.Registry().WithRevision(43).ToJsonString());
                secrets.Stall = stall;
                break;
            case "per-parameter read":
                StubParameterStore ssm = new();
                ssm.StallOn(App1Name + ":1", stall);
                polled = new RegistrySource(
                    store, new ParameterStoreClientSecretSource(ssm, NullLogger<ParameterStoreClientSecretSource>.Instance, clock),
                    Examples.Policy(), new LiveRegistry(logs.CreateLogger<LiveRegistry>()), Key, logs.CreateLogger<RegistrySource>(), clock);
                break;
            default:
                throw new ArgumentOutOfRangeException(nameof(what), what, "no such read");
        }

        using CancellationTokenSource stop = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        Task<RefreshOutcome> poll = polled.RefreshAsync(stop.Token);
        await stall.Entered.WaitAsync(Settle, Ct);
        await stop.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => poll.WaitAsync(Settle, Ct));
        Assert.True(stall.Cancelled);
        Assert.Equal(TestClock.Instant, clock.GetUtcNow());
        Assert.Same(live, registry.Current);
    }

    /// <summary>
    /// The deadlines are constants of the source, not fractions of the poll interval: with a poll
    /// every second or every five minutes, a stalled registry read is cancelled at 10 s and not before.
    /// </summary>
    [Theory]
    [InlineData("1")]
    [InlineData("300")]
    public async Task The_deadline_is_the_same_whatever_the_poll_interval(string pollSeconds)
    {
        Stall stall = new();
        HostApplicationBuilder builder = Host.CreateEmptyApplicationBuilder(new HostApplicationBuilderSettings());
        builder.Services.AddLogging(logging => logging.AddProvider(logs.Provider));
        builder.Configuration.AddJsonWithoutFileProvider(Examples.PathOf("platform-config.example.json"));
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["Registry:PollSeconds"] = pollSeconds });
        builder.Services.AddSingleton<TimeProvider>(clock);
        builder.Services.AddSingleton<IObjectStore>(ScriptedObjectStore.Stalling(stall));
        builder.Services.AddSingleton<IClientSecretSource>(new FakeClientSecretSource());
        builder.AddPlatformRegistry();

        using IHost host = builder.Build();
        await host.StartAsync(Ct);
        await stall.Entered.WaitAsync(Settle, Ct);
        clock.Advance(TimeSpan.FromSeconds(10) - Tick);
        await Task.Delay(TimeSpan.FromMilliseconds(50), Ct);
        Assert.False(stall.Cancelled, "the read was cancelled before 10 s");
        clock.Advance(Tick);

        // Promptly, in real time: a source on the system clock would also cancel the read, ten real
        // seconds after it began, so a wait as long as that could not tell the two apart.
        DateTime until = DateTime.UtcNow.AddSeconds(3);
        while (!stall.Cancelled)
        {
            Assert.True(DateTime.UtcNow < until, "the read was not cancelled at 10 s on the container's clock");
            await Task.Delay(TimeSpan.FromMilliseconds(10), Ct);
        }

        await host.StopAsync(Ct);
    }

    /// <summary>Starts a poll, waits for its stall, and shows it runs until <paramref name="deadline"/> and ends there.</summary>
    private async Task<RefreshOutcome> PollEndingAt(Stall stall, TimeSpan deadline)
    {
        Task<RefreshOutcome> poll = source.RefreshAsync(Ct);
        await stall.Entered.WaitAsync(Settle, Ct);
        clock.Advance(deadline - Tick);
        await Task.Delay(TimeSpan.FromMilliseconds(50), Ct);
        Assert.False(poll.IsCompleted, $"the poll ended before {deadline}");
        clock.Advance(Tick);
        return await poll.WaitAsync(Settle, Ct);
    }

    private async Task<RegistrySnapshot> GoLive()
    {
        await Replace(Examples.Text("registry.example.json"));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        return registry.Current;
    }

    private string? LoggedFailure()
    {
        CapturedLine line = Assert.Single(logs.Lines, line => line.State.Any(pair => pair.Key == "Failure"));
        Assert.True(line.Level >= LogLevel.Warning);
        return line.State.Single(pair => pair.Key == "Failure").Value?.ToString();
    }

    private async Task Replace(string text)
    {
        StoredObject? current = await store.Inner.GetAsync(Key, null, Ct);
        current?.Body?.Dispose();
        using MemoryStream body = new(Encoding.UTF8.GetBytes(text));
        Assert.True(await store.Inner.PutAsync(Key, body, current?.ETag, Ct));
    }
}
