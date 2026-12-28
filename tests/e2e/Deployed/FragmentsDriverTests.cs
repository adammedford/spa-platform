using Gateway.E2ETests.Stack;
using Gateway.TestHarness;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// F-31's ready signal (#1902): the line E10 of wiz sitting E waits for before the first fragment write
/// (#1903), written once, the first time a read of the service's tasks finds every one on the
/// pre-fragments digest. Proved on <see cref="FragmentsDriver.PollRollingAsync"/>, the drive's polling,
/// with the reads scripted or answered by a <see cref="RecordedRunner"/>. And the raw call of O2 and O3
/// (<see cref="FragmentsDriver.RawCallAsync"/>, #1931), found in the gateway's lines over a stand-in sender.
/// </summary>
public sealed class FragmentsDriverTests
{
    private const string Pre = "sha256:0000000000000000000000000000000000000000000000000000000000000001";

    private const string Post = "sha256:0000000000000000000000000000000000000000000000000000000000000002";

    private static readonly DateTimeOffset Epoch = new(2026, 12, 21, 12, 0, 0, TimeSpan.Zero);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Cell Cell => Cell.Parse(File.ReadAllText(Path.Combine(FixtureFiles.RepositoryRoot, "contracts", "infra-outputs.example.json")));

    private static string[] ReadyLines(StringWriter output) =>
        [.. output.ToString().Split('\n', StringSplitOptions.RemoveEmptyEntries).Where(line => line.StartsWith(FragmentsDriver.ReadyLine, StringComparison.Ordinal))];

    /// <summary>Polls <paramref name="reads"/> in turn, the last repeated, for <paramref name="polls"/> reads' worth of the deadline.</summary>
    private static async Task<(StringWriter Output, int Reads)> PollAsync(string? pre, int polls, params TaskImage[][] reads)
    {
        ManualClock clock = new(Epoch);
        StringWriter output = new();
        int read = 0;
        await FragmentsDriver.PollRollingAsync(
            _ => Task.FromResult<IReadOnlyList<TaskImage>>(reads[Math.Min(read++, reads.Length - 1)]),
            pre,
            FragmentsDriver.TaskPoll * polls,
            clock,
            (delay, _) =>
            {
                clock.Advance(delay);
                return Task.CompletedTask;
            },
            output,
            Ct);
        return (output, read);
    }

    /// <summary>The raw client with its sender stood in for: every request answered 200 and kept nowhere.</summary>
    internal static TracedClient Answering200 { get; } = new((_, _) => Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)));

    [Fact]
    public async Task A_raw_call_to_a_fragments_api_is_found_by_its_trace_id_on_the_line_the_gateway_labels_asset()
    {
        // Mutation: marking the call "api" in FragmentsDriver.RawCallAsync, as before #1931, finds no line and fails this
        // test: RequestTelemetry.RouteOf labels a path under /fragments "asset" (RequestLineTests pins it).
        Step call = await FragmentsDriver.RawCallAsync(Answering200, "refresh", new Uri("https://app1.example.test/fragments/orders/api/orders/whoami"), new SessionCookies("a=b"), Ct);

        GatewayCapture capture = await FragmentsObserverTests.CaptureAsync(
            FragmentsObserverTests.Line(FragmentsObserverTests.TaskB, FragmentsObserverTests.SignedIn, FragmentsObserverTests.RequestLine(call, "asset")));

        Assert.Equal(200, call.Status);
        Assert.Equal(new Placement(PlacementKind.OnTask, FragmentsObserverTests.TaskB), capture.Locate(call));
    }

    [Fact]
    public async Task The_first_read_finding_every_task_on_the_pre_fragments_image_writes_the_line_once_before_the_second_read()
    {
        // Mutation: moving the ready write in FragmentsDriver.PollRollingAsync after the pause stamps the line
        // with the time after the first pause, not the first read's, and the time check fails; removing the
        // write fails the count read before the second read.
        RecordedRunner runner = new CellAnswers().WithTasks(new CellTask("task-a") { Digest = Pre }, new CellTask("task-b") { Digest = Pre }).Runner();
        FragmentsReaders readers = new(Cell, runner);
        ManualClock clock = new(Epoch);
        StringWriter output = new();
        int reads = 0;
        int linesBeforeSecondRead = -1;

        await FragmentsDriver.PollRollingAsync(
            async ct =>
            {
                if (++reads == 2)
                {
                    linesBeforeSecondRead = ReadyLines(output).Length;
                }

                return await readers.TaskImagesAsync(ct);
            },
            Pre,
            FragmentsDriver.TaskPoll * 3,
            clock,
            (delay, _) =>
            {
                clock.Advance(delay);
                return Task.CompletedTask;
            },
            output,
            Ct);

        Assert.True(reads >= 2, $"the drive read the tasks {reads} time(s)");
        Assert.Equal(1, linesBeforeSecondRead);
        string line = Assert.Single(ReadyLines(output));
        Assert.Contains("2 tasks on the pre-fragments image", line, StringComparison.Ordinal);
        Assert.Contains($"task-a {Pre}", line, StringComparison.Ordinal);
        Assert.Contains($"task-b {Pre}", line, StringComparison.Ordinal);
        Assert.Contains(Epoch.ToString("O", System.Globalization.CultureInfo.InvariantCulture), line, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_read_with_a_task_on_another_image_writes_nothing_and_the_first_read_of_only_pre_fragments_tasks_writes_it()
    {
        // Mutation: dropping the every-task check in FragmentsDriver.PollRollingAsync writes the line on the
        // first, mixed read, and the second case writes it at all.
        TaskImage[] mixed = [new("task-a", Pre), new("task-b", Post)];
        TaskImage[] pre = [new("task-a", Pre), new("task-c", Pre)];

        (StringWriter late, _) = await PollAsync(Pre, 4, mixed, mixed, pre);
        string line = Assert.Single(ReadyLines(late));
        Assert.Contains($"task-c {Pre}", line, StringComparison.Ordinal);
        Assert.DoesNotContain("task-b", line, StringComparison.Ordinal);

        (StringWriter never, int reads) = await PollAsync(Pre, 4, mixed);
        Assert.True(reads > 1, $"the drive read the tasks {reads} time(s)");
        Assert.Empty(ReadyLines(never));
    }

    [Fact]
    public async Task With_no_pre_fragments_digest_or_no_task_listed_the_drive_writes_no_line()
    {
        // Mutation: removing the null check on the pre-fragments digest in FragmentsDriver.PollRollingAsync
        // writes a line for tasks with no digest, and the first case fails.
        TaskImage[] undigested = [new("task-a", null), new("task-b", null)];
        (StringWriter unset, _) = await PollAsync(null, 3, undigested);
        Assert.Empty(ReadyLines(unset));

        TaskImage[] none = [];
        (StringWriter empty, _) = await PollAsync(Pre, 3, none);
        Assert.Empty(ReadyLines(empty));
    }

    [Fact]
    public async Task The_polling_stops_once_every_pre_fragments_task_it_saw_is_gone_and_returns_every_task_seen()
    {
        // The drive's end condition, unchanged by the ready line: it stops at the read with no task on the
        // pre-fragments image after one that had one, before its deadline.
        // Mutation: removing the break in FragmentsDriver.PollRollingAsync reads past the third read, and the
        // fourth, the last scripted, is followed by a read the script does not hold.
        TaskImage[] before = [new("task-a", Pre), new("task-b", Pre)];
        TaskImage[] during = [new("task-a", Pre), new("task-b", Pre), new("task-c", Post)];
        TaskImage[] after = [new("task-c", Post), new("task-d", Post)];
        ManualClock clock = new(Epoch);
        StringWriter output = new();
        int read = 0;
        TaskImage[][] reads = [before, during, after, after];

        IReadOnlyDictionary<string, TaskImage> seen = await FragmentsDriver.PollRollingAsync(
            _ => Task.FromResult<IReadOnlyList<TaskImage>>(reads[read++]),
            Pre,
            FragmentsDriver.TaskPoll * 10,
            clock,
            (delay, _) =>
            {
                clock.Advance(delay);
                return Task.CompletedTask;
            },
            output,
            Ct);

        Assert.Equal(3, read);
        Assert.Equal(["task-a", "task-b", "task-c", "task-d"], [.. seen.Keys.Order(StringComparer.Ordinal)]);
        Assert.Single(ReadyLines(output));
    }
}
