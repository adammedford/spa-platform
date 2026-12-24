using System.Text.Json;
using System.Text.Json.Nodes;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// The recorded-answers builder (#1734): each envelope it writes parses back to the state it was given,
/// through the class that reads that shape today (<see cref="CellAws"/>, <see cref="ContinuityEcs"/>,
/// <see cref="ContinuityLog"/>, <see cref="FragmentsReaders"/>, <see cref="FragmentsWorkloads"/> and
/// <see cref="SessionVersions"/>); a command is answered by its named flags wherever they stand; an
/// unscripted one is the recording runner's failure; and its answers share one call log with a test's
/// own. Each test names in its body the mutation of the builder that turns it red.
/// </summary>
public sealed class CellAnswersTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Cell Cell => Cell.Parse(File.ReadAllText(Path.Combine(FixtureFiles.RepositoryRoot, "contracts", "infra-outputs.example.json")));

    private const string TaskA = "1a2b3c4d5e6f40718293a4b5c6d7e8f9";
    private const string TaskB = "9f8e7d6c5b4a43210fedcba987654321";

    private static readonly DateTimeOffset T0 = new(2026, 12, 15, 2, 0, 0, 123, TimeSpan.Zero);

    // ---- the gateway's lines ----

    [Fact]
    public async Task Lines_parse_back_through_the_continuity_line_reader_with_stream_task_times_and_message()
    {
        // Mutation: writing the event's ingestionTime from its timestamp (line.At in place of IngestedAt in CellAnswers.LogEvents)
        // reads Ingested as T0 and fails this test.
        CellAnswers answers = new CellAnswers().WithLines(
            CellLine.OnTask(TaskA, T0, new JsonObject { ["msg"] = "request", ["trace_id"] = "t1" }) with { Ingested = T0.AddSeconds(7) },
            CellLine.OnTask(TaskB, T0.AddSeconds(1), new JsonObject { ["msg"] = "request", ["trace_id"] = "t2" }));

        GatewayCapture capture = await new ContinuityLog(Cell, answers.Runner()).ReadAsync(T0.AddMinutes(-1), T0.AddMinutes(1), Ct);

        Assert.Equal(
            [("gateway/gateway/" + TaskA, TaskA, T0, T0.AddSeconds(7), "t1"), ("gateway/gateway/" + TaskB, TaskB, T0.AddSeconds(1), T0.AddSeconds(4), "t2")],
            capture.Events.Select(line => (line.Stream, line.TaskId, line.Timestamp, line.Ingested, line.Line.GetProperty("trace_id").GetString())));
    }

    [Fact]
    public async Task A_line_ingested_after_the_deadline_another_stream_and_a_non_json_message_are_left_out_as_the_readers_leave_them()
    {
        // Mutation: writing every line on the gateway's stream (ignoring CellLine.Stream) keeps the mock API's line and fails this test.
        CellAnswers answers = new CellAnswers().WithLines(
            CellLine.OnTask(TaskA, T0, new JsonObject { ["msg"] = "kept" }),
            CellLine.OnTask(TaskA, T0, new JsonObject { ["msg"] = "late" }) with { Ingested = T0.AddMinutes(2) },
            new CellLine("mock-api/mock-api/" + TaskA, T0, new JsonObject { ["msg"] = "mock" }.ToJsonString()),
            new CellLine("gateway/gateway/" + TaskA, T0, "Now listening on: http://[::]:8080"));

        GatewayCapture capture = await new ContinuityLog(Cell, answers.Runner()).ReadAsync(T0.AddMinutes(-1), T0.AddMinutes(1), Ct);
        IReadOnlyList<JsonElement> lines = await new CellAws(Cell, answers.Runner()).GatewayLinesAsync(T0.AddMinutes(-1), Ct);

        Assert.Equal(["kept"], capture.Events.Select(line => line.Line.GetProperty("msg").GetString()));
        Assert.Equal(["kept", "late"], lines.Select(line => line.GetProperty("msg").GetString()));
    }

    [Fact]
    public async Task A_line_read_is_handed_what_it_asked_for_by_name()
    {
        // Mutation: handing the query --log-stream-name-prefix's value as its log group (in CellAnswers.Query) fails this test.
        LogQuery? asked = null;
        CellAnswers answers = new() { Lines = query => { asked = query; return []; } };

        await new CellAws(Cell, answers.Runner()).GatewayLinesAsync(T0, Ct);

        Assert.Equal(new LogQuery("/spa-platform/poc/gateway", "gateway/", DateTimeOffset.FromUnixTimeMilliseconds(T0.ToUnixTimeMilliseconds())), asked);
    }

    // ---- the service's tasks ----

    private static readonly CellTask Described = new(TaskA, "RUNNING", "RUNNING")
    {
        StartedAt = T0,
        StoppedAt = T0.AddMinutes(5),
        Digest = "sha256:aaaa",
        Revision = "spa-platform-poc:4",
    };

    [Fact]
    public async Task Tasks_parse_back_through_the_continuity_task_reader_with_their_states_times_digest_and_revision()
    {
        // Mutation: writing startedAt with seconds alone ("yyyy-MM-ddTHH:mm:sszzz") drops T0's milliseconds and fails this test;
        // writing no taskDefinitionArn reads a null revision and fails it too.
        CellAnswers answers = new CellAnswers().WithTasks(Described, new CellTask(TaskB, "PENDING"));

        IReadOnlyList<EcsTaskState> listed = await new ContinuityEcs(Cell, answers.Runner()).ListedAsync(Ct);

        Assert.Equal(
            [new EcsTaskState(TaskA, "RUNNING", "RUNNING", T0, T0.AddMinutes(5), "sha256:aaaa", "spa-platform-poc:4"), new EcsTaskState(TaskB, "PENDING", "RUNNING", null, null, null, null)],
            listed);
    }

    [Fact]
    public async Task Running_tasks_parse_back_through_the_cells_running_set_and_the_fragments_task_images()
    {
        // Mutation: listing a task whose Listed is false (dropping the Where in ListTasks) adds TaskB to both reads and fails this test.
        RunningTask running = new(TaskA, "spa-platform-poc:4", T0);
        CellAnswers answers = new CellAnswers().WithTasks(CellTask.Running(running) with { Digest = "sha256:aaaa" }, new CellTask(TaskB) { Listed = false });

        Assert.Equal([running], await new CellAws(Cell, answers.Runner()).RunningTasksAsync(Ct));
        Assert.Equal([new TaskImage(TaskA, "sha256:aaaa")], await new FragmentsReaders(Cell, answers.Runner()).TaskImagesAsync(Ct));
    }

    [Fact]
    public async Task A_task_answered_under_failures_or_nowhere_refuses_the_read_as_ecs_answering_so_does()
    {
        // Mutation: answering a task with a Failure under tasks as well (dropping the Failure filter on tasks) answers it and fails the first case.
        CellAnswers failed = new CellAnswers().WithTasks(new CellTask(TaskA), new CellTask(TaskB) { Failure = "MISSING" });
        CellAnswers nowhere = new CellAnswers().WithTasks(new CellTask(TaskA), new CellTask(TaskB) { Unanswered = true });

        InvalidOperationException underFailures = await Assert.ThrowsAsync<InvalidOperationException>(() => new ContinuityEcs(Cell, failed.Runner()).ListedAsync(Ct));
        InvalidOperationException unanswered = await Assert.ThrowsAsync<InvalidOperationException>(() => new ContinuityEcs(Cell, nowhere.Runner()).ListedAsync(Ct));
        InvalidOperationException notInTheSet = await Assert.ThrowsAsync<InvalidOperationException>(
            () => new ContinuityEcs(Cell, new CellAnswers().WithTasks(new CellTask(TaskA)).Runner()).DescribeAsync([TaskA, TaskB], Ct));

        Assert.Contains($"{TaskB}: MISSING", underFailures.Message, StringComparison.Ordinal);
        Assert.Contains($"{TaskB}: no failure reported", unanswered.Message, StringComparison.Ordinal);
        Assert.Contains($"{TaskB}: no failure reported", notInTheSet.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Each_describe_answers_the_next_set_and_the_last_answers_every_later_read()
    {
        // Mutation: never moving TasksDescribed on answers the first set every time and fails this test.
        CellAnswers answers = new() { TaskSets = [[new CellTask(TaskA)], [new CellTask(TaskB)]] };
        ContinuityEcs ecs = new(Cell, answers.Runner());

        Assert.Equal([TaskA], (await ecs.ListedAsync(Ct)).Select(task => task.Id));
        Assert.Equal([TaskB], (await ecs.ListedAsync(Ct)).Select(task => task.Id));
        Assert.Equal([TaskB], (await ecs.ListedAsync(Ct)).Select(task => task.Id));
        Assert.Equal(3, answers.TasksDescribed);
    }

    [Fact]
    public async Task A_stop_is_recorded_by_task_and_reason()
    {
        // Mutation: recording the --cluster value as the stopped task records spa-poc and fails this test.
        CellAnswers answers = new CellAnswers().WithTasks(new CellTask(TaskA), new CellTask(TaskB));

        (string survivor, string stopped) = await new ContinuityEcs(Cell, answers.Runner()).StopOneAsync(Ct);

        Assert.Equal((TaskB, TaskA), (survivor, stopped));
        Assert.Equal([(TaskA, "continuity row 4 (#348)")], answers.Stopped);
    }

    // ---- the service ----

    [Fact]
    public async Task A_service_parses_back_through_the_cells_rollout_read_and_the_workloads_desired_count()
    {
        // Mutation: writing the service's desiredCount from its PRIMARY's (in place of DesiredCount) reads 2 for the workloads and fails this test.
        CellAnswers answers = new CellAnswers().WithService(new CellService(3, [new CellDeployment("ACTIVE", "COMPLETED", 1, 1), new CellDeployment("PRIMARY", null, 1, 2)]));

        ServiceRollout rollout = await new CellAws(Cell, answers.Runner()).ServiceRolloutAsync(Ct);
        int desired = await new FragmentsWorkloads(Cell, answers.Runner(), new NoSessions()).DesiredCountAsync(Ct);

        Assert.Equal(new ServiceRollout(2, null, 1, 2), rollout);
        Assert.Equal(3, desired);
    }

    [Fact]
    public async Task A_service_ecs_does_not_find_reads_as_no_deployments()
    {
        // Mutation: writing a missing service under services with no deployments (Found taken as true in DescribeServices) still
        // reads 0 deployments, and fails the envelope's assertions, which show ECS's answer for a service it does not find.
        CellAnswers answers = new CellAnswers().WithService(CellService.Missing);

        Assert.Equal(new ServiceRollout(0, null, 0, 0), await new CellAws(Cell, answers.Runner()).ServiceRolloutAsync(Ct));
        string envelope = answers.Answer(new Command("aws", ["ecs", "describe-services", "--cluster", "spa-poc", "--services", "gateway"])).Output;
        Assert.Equal(0, JsonDocument.Parse(envelope).RootElement.GetProperty("services").GetArrayLength());
        Assert.Equal("MISSING", JsonDocument.Parse(envelope).RootElement.GetProperty("failures")[0].GetProperty("reason").GetString());
    }

    [Fact]
    public async Task A_scale_and_its_stable_wait_are_recorded()
    {
        // Mutation: recording a scale from --cluster's place throws on "spa-poc" and fails this test.
        CellAnswers answers = new CellAnswers().WithService(CellService.Steady(2));

        await new FragmentsWorkloads(Cell, answers.Runner(), new NoSessions()).ScaleAsync(1, Ct);

        Assert.Equal([1], answers.ScaledTo);
        Assert.Equal(1, answers.StableWaits);
    }

    // ---- the live registry ----

    [Fact]
    public async Task A_registry_parses_back_through_the_cells_registry_read_and_the_fragments_entry_read()
    {
        // Mutation: matching the s3 cp by its source alone ([string source] in CellAnswers.Answer) answers the read, whose "-" follows, as unscripted and fails this test.
        JsonObject registry = new()
        {
            ["schemaVersion"] = 2,
            ["revision"] = 9,
            ["apps"] = new JsonArray(
                new JsonObject { ["appId"] = "app2", ["release"] = "r2" },
                new JsonObject { ["appId"] = "shell", ["release"] = "r1", ["fragments"] = new JsonArray(new JsonObject { ["fragmentId"] = "orders", ["release"] = "f1", ["apis"] = new JsonArray(new JsonObject { ["name"] = "orders" }) }) }),
        };
        CellAnswers answers = new CellAnswers().WithRegistry(registry);

        LiveRegistry live = await new CellAws(Cell, answers.Runner()).LiveRegistryAsync(Ct);
        IReadOnlyList<LiveFragment> fragments = await new FragmentsReaders(Cell, answers.Runner()).LiveFragmentsAsync("shell", Ct);

        Assert.Equal((9L, (int?)2, true), (live.Revision, live.SchemaVersion, live.CarriesFragments));
        Assert.Equal(["app2", "shell"], live.AppIds);
        LiveFragment fragment = Assert.Single(fragments);
        Assert.Equal(("orders", "f1", Platform.Abstractions.PlatformPaths.DefaultEntry), (fragment.FragmentId, fragment.Release, fragment.Entry));
        Assert.Equal(["orders"], fragment.Apis);
        Assert.Equal("r2", await new CellAws(Cell, answers.Runner()).ReleaseOfAsync("app2", Ct));
    }

    // ---- unscripted ----

    [Fact]
    public async Task An_unscripted_command_comes_back_as_the_recording_runners_failure_and_is_in_the_call_log()
    {
        // Mutation: answering an unscripted command with exit 0 and "" lets each read go on, and fails this test.
        CellAnswers answers = new CellAnswers().WithRegistry(new JsonObject { ["revision"] = 1, ["apps"] = new JsonArray() });
        RecordedRunner runner = answers.Runner();

        await Assert.ThrowsAsync<CommandFailedException>(() => new CellAws(Cell, runner).GatewayLinesAsync(T0, Ct));
        await Assert.ThrowsAsync<CommandFailedException>(() => runner.RunAsync("aws", ["s3", "cp", $"s3://{Cell.Bucket}/other.json", "-", "--region", "us-east-1"], Ct));
        await Assert.ThrowsAsync<CommandFailedException>(() => runner.RunAsync("aws", ["sts", "get-caller-identity"], Ct));
        await Assert.ThrowsAsync<CommandFailedException>(() => runner.RunAsync(new Command("aws", ["ssm", "get-parameter"]) { AcceptedExits = [0, 255] }, Ct));

        Assert.Equal(["logs", "s3", "sts", "ssm"], runner.Calls.Select(call => call.Arguments[0]));
    }

    // ---- named flags ----

    [Fact]
    public async Task A_command_whose_named_flags_are_reordered_gets_the_same_answer()
    {
        // Mutation: matching describe-tasks by position (command.Arguments is [_, _, "--cluster", _, "--tasks", ..] in
        // CellAnswers.Answer) answers the reordered one as unscripted and fails this test.
        CellAnswers answers = new CellAnswers()
            .WithTasks(Described)
            .WithSessionItems(new SessionItem("5e5510a0f00d#x") { Attributes = new Dictionary<string, object> { ["version"] = 4L } });
        string values = new JsonObject { [":ref"] = new JsonObject { ["S"] = "5e5510a0f00d" } }.ToJsonString();
        string names = new JsonObject { ["#v"] = "version" }.ToJsonString();

        string[][] pairs =
        [
            ["ecs", "describe-tasks", "--cluster", "spa-poc", "--tasks", TaskA, "--output", "json", "--region", "us-east-1"],
            ["ecs", "describe-tasks", "--region", "us-east-1", "--tasks", TaskA, "--output", "json", "--cluster", "spa-poc"],
            ["dynamodb", "scan", "--table-name", "t", "--consistent-read", "--filter-expression", "begins_with(pk, :ref)", "--expression-attribute-values", values, "--projection-expression", "#v", "--expression-attribute-names", names],
            ["dynamodb", "scan", "--expression-attribute-names", names, "--projection-expression", "#v", "--expression-attribute-values", values, "--filter-expression", "begins_with(pk, :ref)", "--consistent-read", "--table-name", "t"],
        ];
        string[] outputs = [.. await Task.WhenAll(pairs.Select(async argv => await answers.Runner().RunAsync("aws", argv, Ct)))];

        Assert.Equal(outputs[0], outputs[1]);
        Assert.Contains(TaskA, outputs[1], StringComparison.Ordinal);
        Assert.Equal(outputs[2], outputs[3]);
        Assert.Contains("\"N\":\"4\"", outputs[3], StringComparison.Ordinal);
    }

    // ---- session items and metric periods ----

    [Fact]
    public async Task Session_items_parse_back_through_the_size_read_and_the_session_version_read()
    {
        // Mutation: writing a byte[] as a string of its base64 (S in place of B) sizes the ticket at 400 and fails this test;
        // dropping the begins_with filter answers two items to the version read, which reads null, and fails it too.
        SessionItem lease = new("lease#not-a-key") { Attributes = new Dictionary<string, object> { ["token"] = "t" } };
        SessionItem session = new("5e5510a0f00d0123")
        {
            Attributes = new Dictionary<string, object>
            {
                ["version"] = 12L,
                ["ticket"] = new byte[300],
                ["flag"] = true,
                ["tags"] = new object[] { "abc", "def" },
            },
        };
        CellAnswers answers = new CellAnswers().WithSessionItems(lease, session);

        IReadOnlyList<SessionItemSize> sizes = await new FragmentsReaders(Cell, answers.Runner()).ItemSizesAsync("spa-poc-o4-sessions", "ticket", Ct);
        long? version = await new SessionVersions(Cell, "spa-poc-sessions", answers.Runner()).VersionOfAsync("5e5510a0f00d", Ct);
        long? none = await new SessionVersions(Cell, "spa-poc-sessions", answers.Runner()).VersionOfAsync("0123456789ab", Ct);

        // pk 2 + 16, version 7 + 2, ticket 6 + 300, flag 4 + 1, tags 4 + 3 + 2 * (1 + 3): 353.
        Assert.Equal([new SessionItemSize("5e5510a0f00d", 353, 300)], sizes);
        Assert.Equal(12L, version);
        Assert.Null(none);
    }

    [Fact]
    public async Task Metric_periods_parse_back_through_the_write_capacity_read_in_time_order()
    {
        // Mutation: writing each period's Sum as 0 in CellAnswers.Datapoints fails this test.
        CapacityPeriod first = new(new DateTimeOffset(2026, 11, 18, 2, 10, 0, TimeSpan.Zero), 2);
        CapacityPeriod second = new(new DateTimeOffset(2026, 11, 18, 2, 11, 0, TimeSpan.Zero), 3.5);
        CellAnswers answers = new CellAnswers().WithWriteCapacity(second, first);

        IReadOnlyList<CapacityPeriod> periods = await new FragmentsReaders(Cell, answers.Runner()).WriteCapacityAsync("t", first.Start, second.Start.AddMinutes(1), Ct);

        Assert.Equal([first, second], periods);
    }

    // ---- one call log ----

    [Fact]
    public async Task Composed_with_terraform_spactl_and_git_answers_every_call_stays_in_one_ordered_call_log()
    {
        // Mutation: handing aws to the test's other answers in CellAnswers.Runner (dropping its aws branch) answers the rollout read as unscripted and fails this test.
        CellAnswers answers = new CellAnswers().WithService(CellService.Steady(1)).WithRegistry(new JsonObject { ["revision"] = 1, ["apps"] = new JsonArray() });
        RecordedRunner runner = answers.Runner(command => command.Program switch
        {
            "terraform" => new CommandResult(0, "{}"),
            "spactl" => new CommandResult(0, ""),
            "git" => new CommandResult(0, ""),
            _ => CellAnswers.Unscripted(command),
        });
        CellAws aws = new(Cell, runner);

        await runner.RunAsync("terraform", ["-chdir=apps", "plan"], Ct);
        await aws.ServiceRolloutAsync(Ct);
        await runner.RunAsync("spactl", ["app", "add"], Ct);
        await aws.LiveRegistryAsync(Ct);
        await runner.RunAsync("git", ["check-ignore", "-q", "--", "x"], Ct);
        await Assert.ThrowsAsync<CommandFailedException>(() => runner.RunAsync("bash", ["-c", "true"], Ct));

        Assert.Equal(["terraform", "aws", "spactl", "aws", "git", "bash"], runner.Calls.Select(call => call.Program));
    }

    /// <summary>The workloads' sessions, never reached by a read or a scale.</summary>
    private sealed class NoSessions : IFragmentsSessions
    {
        public Task<(Step Step, SessionCookies? Cookies)> SignInAsync(string name, CancellationToken ct) => throw new InvalidOperationException("no sign-in here");

        public Task<Step> SendAsync(string name, string path, SessionCookies cookies, CancellationToken ct) => throw new InvalidOperationException("no call here");

        public Task<(IReadOnlyList<Step> Steps, IOverlappedSession Session)> OverlapAsync(string name, string fallbackFragment, CancellationToken ct) => throw new InvalidOperationException("no overlap here");
    }
}
