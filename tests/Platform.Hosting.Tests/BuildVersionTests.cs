using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Hosting.Tests;

/// <summary>
/// Where <c>Platform.Hosting</c> reports the build version (contracts/telemetry.md -> "The build
/// version"; ADR-0047 decision 2; #1774): <c>/readyz</c>'s <c>version</c> and the instance start line,
/// one per start whichever way the instance's id was found.
/// </summary>
public sealed class BuildVersionTests
{
    private const string Category = "Platform.Hosting.Instance";
    private const string StartEvent = "instance_started";
    private const string TaskId = "158d1c8083dd49d6b527399fd6414f5c";
    private const string TaskAnswer = $$"""{"TaskARN": "arn:aws:ecs:us-west-2:111122223333:task/default/{{TaskId}}"}""";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Readyz_names_the_build_that_answered_beside_the_revision_and_the_instance()
    {
        await using HostingHost gateway = await HostingHost.StartAsync(
            Snapshots.With(4, TestApps.Entry("app1")), Ct,
            instance: new GatewayInstance("instance-a"), build: new GatewayBuild("test-1"));

        RawResponse ready = await gateway.GetAsync("nope.example", "/readyz", Ct);

        // Whole, so a member added to an unauthenticated answer is seen here (contracts/runtime-contract.md).
        Assert.Equal(200, ready.StatusCode);
        Assert.Equal("application/json", ready.Header("content-type"));
        Assert.Equal("""{"revision":4,"instance":"instance-a","version":"test-1"}""", ready.BodyText);
    }

    [Fact]
    public async Task A_host_given_no_build_reports_the_one_it_was_built_as()
    {
        await using HostingHost gateway = await HostingHost.StartAsync(Snapshots.With(1, TestApps.Entry("app1")), Ct);

        RawResponse ready = await gateway.GetAsync("nope.example", "/readyz", Ct);

        Assert.Equal(GatewayBuild.Current.Version, JsonDocument.Parse(ready.BodyText).RootElement.GetProperty("version").GetString());
    }

    [Fact]
    public async Task A_fixed_instance_writes_one_start_line()
    {
        await using HostingHost gateway = await HostingHost.StartAsync(
            Snapshots.None, Ct, instance: new GatewayInstance("instance-a"), build: new GatewayBuild("test-1"));

        await AssertOneStartLine(gateway, "instance-a");
    }

    [Fact]
    public async Task With_no_metadata_endpoint_the_generated_instance_writes_one_start_line()
    {
        await using HostingHost gateway = await HostingHost.StartAsync(
            Snapshots.With(1, TestApps.Entry("app1")), Ct, build: new GatewayBuild("test-1"));

        await AssertOneStartLine(gateway, await InstanceOf(gateway));
    }

    [Fact]
    public async Task A_task_id_from_the_metadata_endpoint_writes_one_start_line()
    {
        await using WebApplication metadata = await MetadataAsync(context => context.Response.WriteAsync(TaskAnswer, Ct));
        CapturedLog lookup = new();
        await using HostingHost gateway = await HostingHost.StartAsync(
            Snapshots.None, Ct, instance: Started(metadata, lookup), build: new GatewayBuild("test-1"));

        await AssertOneStartLine(gateway, TaskId);
        Assert.Empty(lookup.Lines);
    }

    [Fact]
    public async Task A_failed_metadata_lookup_writes_one_start_line_beside_its_own()
    {
        await using WebApplication metadata = await MetadataAsync(context =>
        {
            context.Response.StatusCode = (int)HttpStatusCode.InternalServerError;
            return Task.CompletedTask;
        });
        CapturedLog lookup = new();
        await using HostingHost gateway = await HostingHost.StartAsync(
            Snapshots.With(1, TestApps.Entry("app1")), Ct, instance: Started(metadata, lookup), build: new GatewayBuild("test-1"));

        string id = await InstanceOf(gateway);

        await AssertOneStartLine(gateway, id);
        CapturedLine failure = Assert.Single(lookup.Lines);
        Assert.Contains("HTTP 500", failure.Message, StringComparison.Ordinal);
        Assert.Contains(id, failure.Message, StringComparison.Ordinal);
    }

    /// <summary>
    /// The metadata read never holds up the start (change request P2-5, decision 2), so neither does the
    /// line that waits for it: the host is up while the endpoint has not answered, and the line follows
    /// the answer. A hook that awaited the id in its start would leave this host starting for ever, since
    /// the read it waits for has no limit (<see cref="HeldLookup"/>), and fail at <see cref="StartBudget"/>.
    /// </summary>
    [Fact]
    public async Task The_start_does_not_wait_for_the_instance_and_the_line_follows_it()
    {
        TaskCompletionSource answer = new(TaskCreationOptions.RunContinuationsAsynchronously);
        await using WebApplication metadata = await MetadataAsync(async context =>
        {
            await answer.Task.WaitAsync(context.RequestAborted);
            await context.Response.WriteAsync(TaskAnswer, Ct);
        });
        CapturedLog lookup = new();
        await using HostingHost gateway = await StartWithinAsync(
            () => HostingHost.StartAsync(
                Snapshots.None, Ct, instance: Started(metadata, lookup, HeldLookup), build: new GatewayBuild("test-1")),
            StartBudget, TimeProvider.System);

        // Read before the answer and judged after it, so a failure's clean-up does not wait on the read.
        IReadOnlyList<CapturedLine> early = StartLines(gateway);
        answer.SetResult();

        Assert.Empty(lookup.Lines);
        Assert.Empty(early);
        await AssertOneStartLine(gateway, TaskId);
    }

    /// <summary>
    /// A host stopped while its id is still being read waits for the line, so it has still named itself.
    /// The hook alone, since a host's own stop takes long enough for the line to arrive unawaited.
    /// </summary>
    [Fact]
    public async Task The_stop_waits_for_a_line_still_on_its_way()
    {
        TaskCompletionSource answer = new(TaskCreationOptions.RunContinuationsAsynchronously);
        await using WebApplication metadata = await MetadataAsync(async context =>
        {
            await answer.Task.WaitAsync(context.RequestAborted);
            await context.Response.WriteAsync(TaskAnswer, Ct);
        });
        CapturedLog log = new();
        using LoggerFactory loggers = new([log.Provider]);
        InstanceStartLine hook = new(Started(metadata, new CapturedLog(), HeldLookup), new GatewayBuild("test-1"), loggers);
        await Task.Run(() => hook.StartAsync(Ct), Ct).WaitAsync(StartBudget, Ct);

        Task stopping = hook.StopAsync(Ct);
        Assert.False(stopping.IsCompleted);
        answer.SetResult();
        await stopping;

        Assert.Equal(TaskId, Assert.Single(log.Lines).State.Single(pair => pair.Key == "Instance").Value);
    }

    /// <summary>
    /// The bound on a start in this class, against one that blocks its thread and never looks at a token:
    /// it fails by name, and a host that finishes starting after that is disposed (#2041).
    /// </summary>
    [Fact]
    public async Task A_start_that_hangs_fails_by_name_and_is_disposed_if_it_ever_finishes()
    {
        FakeTimeProvider clock = TestClock.New();
        using ManualResetEventSlim hang = new();
        LateHost late = new();
        try
        {
            Task starting = StartWithinAsync(
                () =>
                {
                    clock.Advance(StartBudget);
                    hang.Wait(CancellationToken.None);
                    return Task.FromResult(late);
                },
                StartBudget, clock);

            // Bounded here, so a start bound that is gone is a failure of this test and not a hang of it.
            Exception? failure = await Record.ExceptionAsync(() => starting.WaitAsync(LookupTimeout, Ct));

            Assert.Contains("The host did not start", Assert.IsType<Xunit.Sdk.FailException>(failure).Message, StringComparison.Ordinal);
        }
        finally
        {
            hang.Set();
        }

        await late.Disposed.WaitAsync(LookupTimeout, Ct);
    }

    /// <summary>
    /// For an endpoint that answers at once. Longer than <see cref="GatewayInstance.MetadataTimeout"/>:
    /// under that one, a machine that took two seconds to answer the read gave a generated id, and these
    /// tests failed for it. The host's start takes nothing from it, since the read ends beside the start.
    /// </summary>
    private static readonly TimeSpan LookupTimeout = TimeSpan.FromSeconds(30);

    /// <summary>
    /// For an endpoint whose answer the test holds until the start is done: no limit, because the start
    /// would be counted against any there was, and one of over 30 seconds gave a generated id (#2041).
    /// </summary>
    private static readonly TimeSpan HeldLookup = Timeout.InfiniteTimeSpan;

    /// <summary>
    /// How long a start may take while the test holds the id it must not wait for. It tells a hang from a
    /// slow start and measures nothing, so it is long: only a failing run waits it out (#2041).
    /// </summary>
    private static readonly TimeSpan StartBudget = TimeSpan.FromMinutes(10);

    private static GatewayInstance Started(WebApplication metadata, CapturedLog lookup, TimeSpan? timeout = null) =>
        GatewayInstance.Start(metadata.Urls.Single(), lookup.CreateLogger<BuildVersionTests>(), timeout ?? LookupTimeout);

    /// <summary>
    /// What <paramref name="start"/> gives, or a failure once <paramref name="budget"/> is up. The start
    /// runs on its own task and is waited for, not only cancelled: a hook that waits for the id takes no
    /// notice of a token.
    /// </summary>
    private static async Task<T> StartWithinAsync<T>(Func<Task<T>> start, TimeSpan budget, TimeProvider clock)
        where T : IAsyncDisposable
    {
        using CancellationTokenSource expired = new(budget, clock);
        using CancellationTokenSource ended = CancellationTokenSource.CreateLinkedTokenSource(Ct, expired.Token);
        Task<T> starting = Task.Run(start, CancellationToken.None);
        try
        {
            return await starting.WaitAsync(ended.Token);
        }
        catch (OperationCanceledException) when (ended.IsCancellationRequested)
        {
            _ = DisposeIfItFinishesAsync(starting);
            Ct.ThrowIfCancellationRequested();
            Assert.Fail($"The host did not start within {budget.TotalSeconds} s, with the instance's id still being read.");
            throw;
        }
    }

    /// <summary>Disposes the host an abandoned start produced, if it ever does; its own failure is not the one reported.</summary>
    private static async Task DisposeIfItFinishesAsync<T>(Task<T> abandoned)
        where T : IAsyncDisposable
    {
        _ = await Task.WhenAny(abandoned);
        if (abandoned.IsCompletedSuccessfully)
        {
            await (await abandoned).DisposeAsync();
        }
    }

    /// <summary>Stands in for a host, and says when it was disposed.</summary>
    private sealed class LateHost : IAsyncDisposable
    {
        private readonly TaskCompletionSource disposed = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task Disposed => disposed.Task;

        public ValueTask DisposeAsync()
        {
            disposed.TrySetResult();
            return ValueTask.CompletedTask;
        }
    }

    /// <summary>The task metadata endpoint v4 on a loopback port, answering <c>/task</c>.</summary>
    private static async Task<WebApplication> MetadataAsync(RequestDelegate answer)
    {
        WebApplicationBuilder builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        WebApplication app = builder.Build();
        app.Urls.Add("http://127.0.0.1:0");
        app.MapGet("/task", answer);
        await app.StartAsync(Ct);
        return app;
    }

    private static IReadOnlyList<CapturedLine> StartLines(HostingHost host) =>
        [.. host.Log.Lines.Where(line => line.EventId.Name == StartEvent)];

    private static async Task AssertOneStartLine(HostingHost host, string instance)
    {
        DateTime until = DateTime.UtcNow.AddSeconds(10);
        while (StartLines(host).Count == 0 && DateTime.UtcNow < until)
        {
            await Task.Delay(TimeSpan.FromMilliseconds(10), Ct);
        }

        // Stopped first, so a second line still on its way has been written.
        await host.DisposeAsync();
        CapturedLine line = Assert.Single(StartLines(host));
        Assert.Equal(Category, line.Category);
        Assert.Equal(LogLevel.Information, line.Level);
        Assert.Equal(instance, line.State.Single(pair => pair.Key == "Instance").Value);
        Assert.Equal("test-1", line.State.Single(pair => pair.Key == "Version").Value);
    }

    private static async Task<string> InstanceOf(HostingHost host)
    {
        RawResponse ready = await host.GetAsync("nope.example", "/readyz", Ct);
        return JsonDocument.Parse(ready.BodyText).RootElement.GetProperty("instance").GetString()!;
    }
}
