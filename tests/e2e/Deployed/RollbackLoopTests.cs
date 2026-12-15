using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// The rollback row (#1689, #1678's decision) with no cell: its drive's precondition and its turns
/// against a double for ECS and the sessions (<see cref="RollbackCell"/>) whose registry read is
/// <see cref="CellAws"/>'s own over a recorded CLI answer, and its judge over recorded CloudWatch
/// answers, one rule at a time.
/// </summary>
public sealed partial class RollbackLoopTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Cell Cell => Cell.Parse(File.ReadAllText(Path.Combine(FixtureFiles.RepositoryRoot, "contracts", "infra-outputs.example.json")));

    private static readonly DateTimeOffset Epoch = new(2026, 12, 15, 2, 0, 0, TimeSpan.Zero);

    private const string V1 = """{"schemaVersion":1,"revision":9,"apps":[{"appId":"app1","release":"r-1"}]}""";
    private const string V2 = """{"schemaVersion":2,"revision":9,"apps":[{"appId":"shell","release":"r-1","fragments":[]}]}""";

    private const string Fragments = "sha256:f0f0f0f0";
    private const string PreCr1 = "sha256:6d0856cc";

    private static TimeSpan S(int seconds) => TimeSpan.FromSeconds(seconds);

    /// <summary>
    /// ECS's tasks, each a function of the time since the row started, on a clock that moves only when
    /// the loop pauses; the live registry as the CLI answers <c>s3 cp</c>; and each session call
    /// answered 200 at the time it is made.
    /// </summary>
    private sealed class RollbackCell(string registry) : IRollbackCell
    {
        public ManualClock Clock { get; } = new(Epoch);

        private TimeSpan Now => Clock.GetUtcNow() - Epoch;

        public RecordedRunner Aws { get; } = new(arguments => arguments is ["s3", "cp", ..] ? registry : throw new InvalidOperationException("only the registry is read"));

        public Func<TimeSpan, EcsTaskState[]> Tasks { get; init; } = _ => [Task("old-1", "RUNNING", Fragments), Task("old-2", "RUNNING", Fragments)];

        public int SignIns { get; private set; }

        public int EcsReads { get; private set; }

        public List<string> Called { get; } = [];

        public static EcsTaskState Task(string id, string status, string digest, TimeSpan? stopped = null) =>
            new(id, status, status == "STOPPED" ? "STOPPED" : "RUNNING", Epoch, stopped is { } at ? Epoch + at : null, digest, "spa-platform-poc:7");

        public Task<LiveRegistry> RegistryAsync(CancellationToken ct) => new CellAws(Cell, Aws).LiveRegistryAsync(ct);

        public Task<IReadOnlyList<EcsTaskState>> ListedAsync(CancellationToken ct)
        {
            EcsReads++;
            return System.Threading.Tasks.Task.FromResult<IReadOnlyList<EcsTaskState>>([.. Tasks(Now).Where(task => task.DesiredStatus == "RUNNING")]);
        }

        public Task<IReadOnlyList<EcsTaskState>> DescribeAsync(IReadOnlyList<string> ids, CancellationToken ct)
        {
            EcsReads++;
            EcsTaskState[] known = Tasks(Now);
            return System.Threading.Tasks.Task.FromResult<IReadOnlyList<EcsTaskState>>([.. ids.Select(id => known.Single(task => task.Id == id))]);
        }

        public Task<SessionCookies> SignInAsync(CancellationToken ct)
        {
            SignIns++;
            return System.Threading.Tasks.Task.FromResult(new SessionCookies("[double]"));
        }

        public Task<Step> CallAsync(string name, SessionCookies cookies, CancellationToken ct)
        {
            Called.Add(name);
            return System.Threading.Tasks.Task.FromResult(new Step(name, ClientTrace.Fresh().TraceId, Clock.GetUtcNow(), 200) { Expect = 200 });
        }

        public Task PauseAsync(TimeSpan delay, CancellationToken ct)
        {
            Clock.Advance(delay);
            return System.Threading.Tasks.Task.CompletedTask;
        }
    }

    /// <summary>The rollback as the operator's <c>rollback.sh</c> makes it: two pre-CR1 tasks from 40 s, the two old ones stopped at 60 s.</summary>
    private static EcsTaskState[] RolledBackAt(TimeSpan at) => at < S(40)
        ? [RollbackCell.Task("old-1", "RUNNING", Fragments), RollbackCell.Task("old-2", "RUNNING", Fragments)]
        : at < S(60)
            ? [RollbackCell.Task("old-1", "RUNNING", Fragments), RollbackCell.Task("old-2", "RUNNING", Fragments), RollbackCell.Task("new-1", "RUNNING", PreCr1), RollbackCell.Task("new-2", "RUNNING", PreCr1)]
            : [RollbackCell.Task("old-1", "STOPPED", Fragments, S(60)), RollbackCell.Task("old-2", "STOPPED", Fragments, S(60)), RollbackCell.Task("new-1", "RUNNING", PreCr1), RollbackCell.Task("new-2", "RUNNING", PreCr1)];

    // ---- the drive ----

    [Fact]
    public async Task The_drive_refuses_a_schemaVersion_2_registry_before_it_signs_in_reads_ecs_or_says_to_roll_back()
    {
        RollbackCell cell = new(V2);
        using StringWriter output = new();

        RowRefusedException refused = await Assert.ThrowsAsync<RowRefusedException>(() => new RollbackLoop(cell, cell.Clock, output).RunAsync(S(600), Ct));

        Assert.Contains("schemaVersion 2", refused.Message, StringComparison.Ordinal);
        Assert.Equal(0, cell.SignIns);
        Assert.Equal(0, cell.EcsReads);
        Assert.Empty(output.ToString());
        Assert.Single(cell.Aws.Calls);
    }

    [Theory]
    [InlineData(1, 0)]
    [InlineData(3, 0)]
    [InlineData(1, 1)]
    public async Task The_drive_refuses_unless_exactly_two_gateway_tasks_run_before_it_signs_in(int running, int pending)
    {
        // A listed task still starting is not running yet, as row 4's lever counts it (#1382).
        RollbackCell cell = new(V1)
        {
            Tasks = _ => [.. Enumerable.Range(1, running).Select(n => RollbackCell.Task($"old-{n}", "RUNNING", Fragments)),
                          .. Enumerable.Range(1, pending).Select(n => RollbackCell.Task($"starting-{n}", "PENDING", Fragments))],
        };
        using StringWriter output = new();

        RowRefusedException refused = await Assert.ThrowsAsync<RowRefusedException>(() => new RollbackLoop(cell, cell.Clock, output).RunAsync(S(600), Ct));

        Assert.Contains($"{running} RUNNING", refused.Message, StringComparison.Ordinal);
        Assert.Equal(0, cell.SignIns);
        Assert.Empty(output.ToString());
    }

    [Fact]
    public async Task The_drive_signs_in_says_to_roll_back_calls_through_the_rollout_and_once_more_after_it()
    {
        RollbackCell cell = new(V1) { Tasks = RolledBackAt };
        using StringWriter output = new();

        ContinuityRollback rollback = await new RollbackLoop(cell, cell.Clock, output).RunAsync(S(600), Ct);

        Assert.Equal(RollbackLoop.Sessions, cell.SignIns);
        Assert.StartsWith(RollbackLoop.LaunchLine, output.ToString(), StringComparison.Ordinal);
        Assert.Equal(["old-1", "old-2"], rollback.OldTasks.Select(task => task.Id));
        Assert.All(rollback.OldTasks, task => Assert.NotNull(task.StoppedAt));
        Assert.Equal(["new-1", "new-2"], rollback.NewTasks.Select(task => task.Id));
        Assert.Equal(RollbackLoop.Sessions, rollback.Sessions.Count);
        Assert.All(rollback.Sessions, calls => Assert.True(calls.Count >= 2, "a session made fewer than two calls across the rollout"));
        Assert.Equal(["session-1-after", "session-2-after"], rollback.After.Select(step => step.Name));
        Assert.Equal(["session-1-after", "session-2-after"], cell.Called.TakeLast(2));
    }

    [Fact]
    public async Task The_drive_makes_no_after_call_while_an_old_task_has_not_stopped()
    {
        // ECS has asked the old tasks to stop and they still drain when the bound runs out.
        RollbackCell cell = new(V1)
        {
            Tasks = at => at < S(40)
                ? [RollbackCell.Task("old-1", "RUNNING", Fragments), RollbackCell.Task("old-2", "RUNNING", Fragments)]
                : [RollbackCell.Task("old-1", "DEACTIVATING", Fragments) with { DesiredStatus = "STOPPED" }, RollbackCell.Task("old-2", "DEACTIVATING", Fragments) with { DesiredStatus = "STOPPED" },
                   RollbackCell.Task("new-1", "RUNNING", PreCr1), RollbackCell.Task("new-2", "RUNNING", PreCr1)],
        };
        using StringWriter output = new();

        ContinuityRollback rollback = await new RollbackLoop(cell, cell.Clock, output).RunAsync(S(120), Ct);

        Assert.Empty(rollback.After);
        Assert.DoesNotContain(cell.Called, name => name.EndsWith("-after", StringComparison.Ordinal));
    }

    [Fact]
    public async Task The_drive_makes_no_after_call_while_a_replacement_is_still_starting()
    {
        // The old tasks have stopped and one replacement is still PENDING when the bound runs out.
        RollbackCell cell = new(V1)
        {
            Tasks = at => at < S(40)
                ? [RollbackCell.Task("old-1", "RUNNING", Fragments), RollbackCell.Task("old-2", "RUNNING", Fragments)]
                : [RollbackCell.Task("old-1", "STOPPED", Fragments, S(40)), RollbackCell.Task("old-2", "STOPPED", Fragments, S(40)),
                   RollbackCell.Task("new-1", "RUNNING", PreCr1), RollbackCell.Task("new-2", "PENDING", PreCr1)],
        };
        using StringWriter output = new();

        ContinuityRollback rollback = await new RollbackLoop(cell, cell.Clock, output).RunAsync(S(120), Ct);

        Assert.Empty(rollback.After);
    }

    [Fact]
    public async Task The_drive_makes_no_after_call_while_no_replacement_is_listed()
    {
        // The old tasks have stopped and ECS lists nothing in their place.
        RollbackCell cell = new(V1)
        {
            Tasks = at => at < S(40)
                ? [RollbackCell.Task("old-1", "RUNNING", Fragments), RollbackCell.Task("old-2", "RUNNING", Fragments)]
                : [RollbackCell.Task("old-1", "STOPPED", Fragments, S(40)), RollbackCell.Task("old-2", "STOPPED", Fragments, S(40))],
        };
        using StringWriter output = new();

        ContinuityRollback rollback = await new RollbackLoop(cell, cell.Clock, output).RunAsync(S(120), Ct);

        Assert.Empty(rollback.After);
    }

    // ---- the judge ----

    private const string NewA = "1a2b3c4d5e6f40718293a4b5c6d7e8f9";
    private const string NewB = "9f8e7d6c5b4a43210fedcba987654321";
    private const string OldA = "c0ffee00c0ffee00c0ffee00c0ffee00";

    private static readonly EcsTask[] OldTasks = [new(OldA, Epoch, Epoch.AddSeconds(60), Fragments)];
    private static readonly EcsTask[] NewTasks = [new(NewA, Epoch.AddSeconds(40), null, PreCr1), new(NewB, Epoch.AddSeconds(40), null, PreCr1)];

    private static Step Call(string name, int seconds, int? status = 200) =>
        new(name, ClientTrace.Fresh().TraceId, Epoch.AddSeconds(seconds), status) { Expect = 200 };

    /// <summary>A recorded CloudWatch answer of gateway lines, read as the row reads it.</summary>
    private sealed class Log
    {
        private readonly JsonArray events = [];

        public Log Request(string task, Step step) => Line(task, step.At, new JsonObject
        {
            ["ts"] = step.At.ToString("O"),
            ["level"] = "information",
            ["msg"] = "request",
            ["trace_id"] = step.TraceId,
            ["route"] = "bff",
            ["session_ref"] = "5e5510a0f00d",
            ["status"] = step.Status ?? 0,
        });

        public Log FormatUnknown(string task, DateTimeOffset at) => Line(task, at, new JsonObject
        {
            ["ts"] = at.ToString("O"),
            ["level"] = "warning",
            ["msg"] = SessionFormatUnknownTemplate.Replace("{Format}", "2", StringComparison.Ordinal),
            ["category"] = "Platform.Identity.DynamoDbSessionStore",
        });

        private Log Line(string task, DateTimeOffset at, JsonObject line)
        {
            events.Add(new JsonObject
            {
                ["logStreamName"] = "gateway/gateway/" + task,
                ["timestamp"] = at.ToUnixTimeMilliseconds(),
                ["ingestionTime"] = at.AddSeconds(5).ToUnixTimeMilliseconds(),
                ["message"] = line.ToJsonString(),
            });
            return this;
        }

        public Task<GatewayCapture> CaptureAsync() =>
            new ContinuityLog(Cell, new RecordedRunner(arguments => arguments is ["logs", "filter-log-events", ..]
                ? new JsonObject { ["events"] = events.DeepClone() }.ToJsonString()
                : throw new InvalidOperationException("the judge asked for more than the log"))).ReadAsync(Epoch, Epoch.AddHours(1), Ct);
    }

    /// <summary>A rollback whose every call answered 200 and whose after calls each landed on a pre-CR1 task: the input no other judge test's defect is in.</summary>
    private static (ContinuityRollback Rollback, Log Log) Clean()
    {
        Step during1 = Call("session-1-call-1", 30), during2 = Call("session-2-call-1", 30);
        Step after1 = Call("session-1-after", 70), after2 = Call("session-2-after", 70);
        Log log = new Log().Request(OldA, during1).Request(OldA, during2).Request(NewA, after1).Request(NewB, after2);
        return (new ContinuityRollback(OldTasks, NewTasks, [[during1], [during2]], [after1, after2]), log);
    }

    [Fact]
    public async Task A_rollback_whose_sessions_answer_200_on_the_older_build_passes_naming_both_digests()
    {
        (ContinuityRollback rollback, Log log) = Clean();

        RowResult result = RollbackObserver.Judge(rollback, await log.CaptureAsync());

        Assert.Equal(Verdict.Passed, result.Verdict);
        Assert.Contains(result.Observations, line => line.Contains(Fragments, StringComparison.Ordinal) && line.Contains(PreCr1, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(401)]
    [InlineData(502)]
    public async Task A_call_answered_401_or_5xx_during_the_rollout_fails_the_row(int status)
    {
        (ContinuityRollback rollback, Log log) = Clean();
        Step refused = Call("session-2-call-2", 50, status);
        rollback = rollback with { Sessions = [rollback.Sessions[0], [.. rollback.Sessions[1], refused]] };

        RowResult result = RollbackObserver.Judge(rollback, await log.Request(NewA, refused).CaptureAsync());

        Assert.Equal(Verdict.Failed, result.Verdict);
        Assert.Contains("session-2-call-2", result.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_SessionFormatUnknown_line_on_any_task_fails_the_row()
    {
        (ContinuityRollback rollback, Log log) = Clean();

        RowResult result = RollbackObserver.Judge(rollback, await log.FormatUnknown(NewB, Epoch.AddSeconds(65)).CaptureAsync());

        Assert.Equal(Verdict.Failed, result.Verdict);
        Assert.Contains("SessionFormatUnknown", result.Reason, StringComparison.Ordinal);
        Assert.Contains(NewB, result.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_after_call_answered_other_than_200_on_the_older_build_fails_the_row()
    {
        (ContinuityRollback rollback, _) = Clean();
        Step after1 = Call("session-1-after", 70), after2 = Call("session-2-after", 70, 302);
        Log log = new Log().Request(NewA, after1).Request(NewB, after2);

        RowResult result = RollbackObserver.Judge(rollback with { After = [after1, after2] }, await log.CaptureAsync());

        Assert.Equal(Verdict.Failed, result.Verdict);
        Assert.Contains("session-2-after answered 302", result.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_after_call_not_placed_on_a_pre_cr1_task_leaves_the_row_not_proved()
    {
        (ContinuityRollback rollback, _) = Clean();
        Step after1 = Call("session-1-after", 70), after2 = Call("session-2-after", 70);
        Log log = new Log().Request(NewA, after1).Request(OldA, after2);

        RowResult result = RollbackObserver.Judge(rollback with { After = [after1, after2] }, await log.CaptureAsync());

        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("session-2-after", result.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_rollback_that_did_not_finish_inside_the_bound_is_not_proved()
    {
        (ContinuityRollback rollback, Log log) = Clean();

        RowResult result = RollbackObserver.Judge(rollback with { After = [] }, await log.CaptureAsync());

        Assert.Equal(Verdict.NotProved, result.Verdict);
    }

    [Fact]
    public async Task A_rollback_onto_the_image_it_left_proves_nothing_about_two_builds()
    {
        (ContinuityRollback rollback, Log log) = Clean();

        RowResult result = RollbackObserver.Judge(rollback with { NewTasks = [.. NewTasks.Select(task => task with { Digest = Fragments })] }, await log.CaptureAsync());

        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("digest", result.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_replacement_with_no_digest_leaves_the_row_not_proved()
    {
        (ContinuityRollback rollback, Log log) = Clean();

        RowResult result = RollbackObserver.Judge(rollback with { NewTasks = [NewTasks[0], NewTasks[1] with { Digest = null }] }, await log.CaptureAsync());

        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("digest", result.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_after_call_that_met_a_connection_error_is_missing_coverage_not_a_failure()
    {
        (ContinuityRollback rollback, _) = Clean();
        Step after1 = Call("session-1-after", 70), after2 = Step.Failed("session-2-after", ClientTrace.Fresh(), Epoch.AddSeconds(70), new HttpRequestException("reset")) with { Expect = 200 };
        Log log = new Log().Request(NewA, after1);

        RowResult result = RollbackObserver.Judge(rollback with { After = [after1, after2] }, await log.CaptureAsync());

        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("session-2-after", result.Reason, StringComparison.Ordinal);
    }

    // ---- the SessionFormatUnknown line's source (#872's shape) ----

    /// <summary>
    /// The message of the session store's SessionFormatUnknown warning, read from
    /// src/Platform.Identity/DynamoDbSessionStore.cs, so neither the judge's prefix nor the recorded line
    /// above holds a copy that can drift from its source.
    /// </summary>
    private static string SessionFormatUnknownTemplate =>
        Assert.Single(SessionFormatUnknownMessage().Matches(File.ReadAllText(Path.Combine(FixtureFiles.RepositoryRoot, "src", "Platform.Identity", "DynamoDbSessionStore.cs"))))
            .Groups["message"].Value;

    [GeneratedRegex("""new EventId\(\d+, "SessionFormatUnknown"\),\s*"(?<message>[^"]*)""", RegexOptions.CultureInvariant, RegexTimeout.Milliseconds)]
    private static partial Regex SessionFormatUnknownMessage();

    [Fact]
    public void The_judges_prefix_is_the_head_of_the_session_stores_SessionFormatUnknown_message()
    {
        Assert.StartsWith(RollbackObserver.SessionFormatUnknownPrefix, SessionFormatUnknownTemplate, StringComparison.Ordinal);
        Assert.DoesNotContain('{', RollbackObserver.SessionFormatUnknownPrefix);
    }
}
