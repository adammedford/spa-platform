using System.Net;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;
using Xunit.Sdk;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// What the continuity class does around the observer (#358), with no AWS: the evidence file and its
/// rerun budget (Q142, Q148), the run loop's bounds and control (Q143, Q144), row 4's lever and its
/// refusal (Q145), the local stack's skip (Q139), and that no cookie or ticket reaches an output or an
/// evidence file (N-16's canaries).
/// </summary>
public sealed class ContinuityRunTests : IDisposable
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static Cell Cell => Cell.Parse(File.ReadAllText(Path.Combine(FixtureFiles.RepositoryRoot, "contracts", "infra-outputs.example.json")));

    /// <summary>N-16's kind of canary: a value that must appear in nothing the class prints or writes.</summary>
    private const string Canary = "CfDJ8canary-session-ticket-0123456789";

    private readonly string directory = Directory.CreateTempSubdirectory("spa-e2e-continuity-").FullName;

    public void Dispose() => Directory.Delete(directory, recursive: true);

    private const string TaskA = "1a2b3c4d5e6f40718293a4b5c6d7e8f9";
    private const string TaskB = "9f8e7d6c5b4a43210fedcba987654321";

    /// <summary>
    /// A runner standing in for git and the AWS CLI: <c>git check-ignore</c> answers <paramref name="ignored"/>,
    /// and the cell's recorded answers give the gateway's lines <paramref name="lines"/> gives, read when asked.
    /// </summary>
    private static RecordedRunner Runner(bool ignored, Func<IEnumerable<CellLine>> lines) => new CellAnswers { Lines = _ => lines() }.Runner(command => command switch
    {
        { Program: "git", Arguments: [.., "check-ignore", "-q", "--", _] } => new CommandResult(ignored ? 0 : 1, ""),
        _ => throw new InvalidOperationException($"unexpected {command.Program} {string.Join(' ', command.Arguments)}"),
    });

    private static CellLine Line(string task, Step step) =>
        CellLine.OnTask(task, step.At, new JsonObject { ["msg"] = "request", ["trace_id"] = step.TraceId, ["route"] = step.Route ?? "bff", ["session_ref"] = "5e5510a0f00d" });

    /// <summary>The step's request line, its CloudWatch timestamp <paramref name="stamped"/> after the step was sent.</summary>
    private static CellLine Line(string task, Step step, TimeSpan stamped) =>
        Line(task, step) with { At = step.At.Add(stamped), Ingested = step.At + CellLine.Delivery };

    /// <summary>A control sent on a whole millisecond, so a CloudWatch timestamp loses nothing of it and a skew is exact.</summary>
    private static Step WholeMillisecondControl() =>
        Sent("control", route: "health") with { At = DateTimeOffset.FromUnixTimeMilliseconds(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) };

    private static Step Sent(string name, int? status = 200, string? route = null) =>
        new(name, ClientTrace.Fresh().TraceId, DateTimeOffset.UtcNow, status) { Expect = 200, Route = route };

    private ContinuityRun Run(RecordedRunner runner) =>
        new(new ContinuityEvidence(directory, runner), new ContinuityLog(Cell, runner)) { Delivery = TimeSpan.Zero };

    [Fact]
    public async Task A_rerun_reads_the_earlier_evidence_and_spends_only_the_attempts_left()
    {
        // The recorded earlier file: seven attempts spent, all on one task.
        // Mutation: looping to ContinuityBounds.MaxAttempts in place of the budget's attempts (ContinuityRun.TwoTaskRowAsync) makes ten and fails this test.
        RowEvidence earlier = new("row3", 7, 300, Verdict.NotProved, "no attempt of 7 placed session-1 and session-2 on two different tasks", [], []);
        await File.WriteAllTextAsync(Path.Combine(directory, "row3.json"), JsonSerializer.Serialize(earlier), Ct);

        List<CellLine> lines = [];
        Step control = Sent("control", route: "health");
        lines.Add(Line(TaskA, control));
        RecordedRunner runner = Runner(ignored: true, () => [.. lines]);
        int made = 0;

        RowResult result = await Run(runner).TwoTaskRowAsync("row3", control, null,
            (n, _) =>
            {
                made++;
                Attempt attempt = new(n, [Sent("session-1"), Sent("session-2")]);
                lines.Add(Line(TaskA, attempt.Steps[0]));
                lines.Add(Line(TaskA, attempt.Steps[1]));
                return Task.FromResult(attempt);
            },
            (attempts, capture) => ContinuityObserver.Crossing(attempts, capture, [("session-1", "session-2")]),
            Ct);

        Assert.Equal(3, made);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        RowEvidence written = JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row3.json"), Ct))!;
        Assert.Equal(ContinuityBounds.MaxAttempts, written.Attempts);
        Assert.True(written.WallSeconds >= 300);
        Assert.Equal(3, written.Steps.Count);
    }

    [Fact]
    public async Task Each_read_records_the_controls_clock_as_logged_less_sent_signed_from_its_earliest_line()
    {
        // Mutation: dropping `clocks.Add(capture.Clock(control))` from ContinuityRun.TwoTaskRowAsync writes no clock and fails
        // here; taking the skew's absolute value, or sent less logged, turns -1500 into 1500; Max in place of Min in
        // GatewayCapture.Clock takes the later line, 400.
        Step control = WholeMillisecondControl();
        List<CellLine> lines = [Line(TaskA, control, TimeSpan.FromMilliseconds(-1500)), Line(TaskA, control, TimeSpan.FromMilliseconds(400))];

        RowResult result = await Run(Runner(true, () => [.. lines])).TwoTaskRowAsync("row3", control, null,
            (n, _) =>
            {
                Attempt attempt = new(n, [Sent("session-1"), Sent("session-2")]);
                lines.Add(Line(TaskA, attempt.Steps[0]));
                lines.Add(Line(TaskB, attempt.Steps[1]));
                return Task.FromResult(attempt);
            },
            (attempts, capture) => ContinuityObserver.Crossing(attempts, capture, [("session-1", "session-2")]),
            Ct);

        Assert.Equal(Verdict.Passed, result.Verdict);
        string text = await File.ReadAllTextAsync(Path.Combine(directory, "row3.json"), Ct);
        ControlClock clock = Assert.Single(JsonSerializer.Deserialize<RowEvidence>(text)!.Clocks!);
        Assert.Equal(control.TraceId, clock.TraceId);
        Assert.Equal(control.At, clock.Sent);
        Assert.Equal(control.At.AddMilliseconds(-1500), clock.Logged);
        Assert.Equal(-1500, clock.SkewMilliseconds);
        Assert.Contains("\"SkewMilliseconds\": -1500", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_control_on_no_stream_records_its_clock_with_no_line_and_no_skew()
    {
        // Mutation: recording a clock only when the control is placed (`if (placed) clock = …` in ContinuityRun.OnceAsync)
        // writes none and fails here.
        Step control = WholeMillisecondControl();

        RowResult result = await Run(Runner(true, () => [])).OnceAsync("row6", control,
            _ => Task.FromResult(0), _ => [], (_, _) => RowResult.Passed("", []), Ct);

        Assert.Equal(Verdict.NotProved, result.Verdict);
        ControlClock clock = Assert.Single(JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row6.json"), Ct))!.Clocks!);
        Assert.Equal(control.TraceId, clock.TraceId);
        Assert.Null(clock.Logged);
        Assert.Null(clock.SkewMilliseconds);
    }

    [Fact]
    public async Task A_control_on_several_streams_records_no_line_and_no_skew()
    {
        // Mutation: dropping the OnTask guard from GatewayCapture.Clock reads the earlier of the two streams' lines and
        // records a Logged and a skew for a control no read placed.
        Step control = WholeMillisecondControl();
        List<CellLine> lines = [Line(TaskA, control), Line(TaskB, control)];

        RowResult result = await Run(Runner(true, () => [.. lines])).OnceAsync("row6", control,
            _ => Task.FromResult(0), _ => [], (_, _) => RowResult.Passed("", []), Ct);

        Assert.Equal(Verdict.NotProved, result.Verdict);
        ControlClock clock = Assert.Single(JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row6.json"), Ct))!.Clocks!);
        Assert.Null(clock.Logged);
        Assert.Null(clock.SkewMilliseconds);
    }

    [Fact]
    public async Task A_file_written_before_the_clocks_still_budgets_a_rerun_and_each_rerun_adds_its_reads_clocks()
    {
        // Mutation: writing only this run's clocks in ContinuityEvidence.WriteAsync (dropping `earlier?.Clocks`) leaves one
        // clock after the second run and fails here. The earlier file is a sitting's shape before #1708, with no Clocks.
        const string before = """
            { "Row": "row3", "Attempts": 1, "WallSeconds": 91.3, "Verdict": "NotProved", "Reason": "earlier", "Observations": [], "Steps": [], "Page": null }
            """;
        await File.WriteAllTextAsync(Path.Combine(directory, "row3.json"), before, Ct);
        Assert.Equal(ContinuityBounds.MaxAttempts - 1, ContinuityEvidence.Left(JsonSerializer.Deserialize<RowEvidence>(before)).Attempts);

        for (int run = 1; run <= 2; run++)
        {
            Step control = WholeMillisecondControl();
            List<CellLine> lines = [Line(TaskA, control)];
            await Run(Runner(true, () => [.. lines])).TwoTaskRowAsync("row3", control, null,
                (n, _) =>
                {
                    Attempt attempt = new(n, [Sent("session-1"), Sent("session-2")]);
                    lines.Add(Line(TaskA, attempt.Steps[0]));
                    lines.Add(Line(TaskB, attempt.Steps[1]));
                    return Task.FromResult(attempt);
                },
                (attempts, capture) => ContinuityObserver.Crossing(attempts, capture, [("session-1", "session-2")]),
                Ct);
        }

        RowEvidence written = JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row3.json"), Ct))!;
        Assert.Equal(3, written.Attempts);
        Assert.Equal(2, written.Clocks!.Count);
        Assert.All(written.Clocks, clock => Assert.Equal(0, clock.SkewMilliseconds));
    }

    [Fact]
    public async Task A_rerun_with_its_wall_time_spent_reports_not_proved_without_pulling_the_lever()
    {
        RowEvidence earlier = new("row4", 2, ContinuityBounds.MaxWall.TotalSeconds, Verdict.NotProved, "earlier", [], []);
        await File.WriteAllTextAsync(Path.Combine(directory, "row4.json"), JsonSerializer.Serialize(earlier), Ct);
        bool pulled = false;

        RowResult result = await Run(Runner(true, () => [])).TwoTaskRowAsync("row4", Sent("control"),
            _ => { pulled = true; return Task.CompletedTask; },
            (n, _) => Task.FromResult(new Attempt(n, [])),
            (_, _) => throw new InvalidOperationException("nothing to judge"),
            Ct);

        Assert.False(pulled);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("fresh " + ContinuityEvidence.Variable, result.Message, StringComparison.Ordinal);
        Assert.True(ContinuityEvidence.Left(earlier).Spent);
        Assert.Equal(8, ContinuityEvidence.Left(earlier).Attempts);
    }

    [Fact]
    public async Task A_rerun_stops_attempting_once_the_wall_time_left_is_spent()
    {
        // The earlier file leaves 8 attempts and 0.2 s: one attempt of 0.3 s spends the wall time, so the
        // loop stops there rather than at the attempts (Q144, Q148). Mutation: dropping the wall-time bound from
        // ContinuityRun.TwoTaskRowAsync's loop spends every attempt left and fails this test.
        RowEvidence earlier = new("row3", 2, ContinuityBounds.MaxWall.TotalSeconds - 0.2, Verdict.NotProved, "earlier", [], []);
        await File.WriteAllTextAsync(Path.Combine(directory, "row3.json"), JsonSerializer.Serialize(earlier), Ct);

        List<CellLine> lines = [];
        Step control = Sent("control", route: "health");
        lines.Add(Line(TaskA, control));
        int made = 0;

        RowResult result = await Run(Runner(true, () => [.. lines])).TwoTaskRowAsync("row3", control, null,
            async (n, ct) =>
            {
                made++;
                await Task.Delay(TimeSpan.FromMilliseconds(300), ct);
                Attempt attempt = new(n, [Sent("session-1"), Sent("session-2")]);
                lines.Add(Line(TaskA, attempt.Steps[0]));
                lines.Add(Line(TaskA, attempt.Steps[1]));
                return attempt;
            },
            (attempts, capture) => ContinuityObserver.Crossing(attempts, capture, [("session-1", "session-2")]),
            Ct);

        Assert.Equal(1, made);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.True(ContinuityEvidence.Left(JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row3.json"), Ct))).Spent);
    }

    [Fact]
    public async Task A_fresh_directory_is_a_full_budget_and_a_passing_attempt_ends_the_row()
    {
        // Mutation: ending the loop only on a failure (Verdict.Failed in ContinuityRun.TwoTaskRowAsync) goes on past the pass and fails this test.
        List<CellLine> lines = [];
        Step control = Sent("control", route: "health");
        lines.Add(Line(TaskA, control));
        RecordedRunner runner = Runner(true, () => [.. lines]);
        Assert.Equal(RowBudget.Full, await new ContinuityEvidence(directory, runner).BudgetAsync("row3", Ct));

        RowResult result = await Run(runner).TwoTaskRowAsync("row3", control, null,
            (n, _) =>
            {
                Attempt attempt = new(n, [Sent("session-1"), Sent("session-2")]);
                lines.Add(Line(TaskA, attempt.Steps[0]));
                lines.Add(Line(n == 2 ? TaskB : TaskA, attempt.Steps[1]));
                return Task.FromResult(attempt);
            },
            (attempts, capture) => ContinuityObserver.Crossing(attempts, capture, [("session-1", "session-2")]),
            Ct);

        Assert.Equal(Verdict.Passed, result.Verdict);
        Assert.Equal(2, JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row3.json"), Ct))!.Attempts);
    }

    [Fact]
    public async Task A_control_found_on_no_stream_stops_the_row_as_not_proved()
    {
        int made = 0;
        RowResult result = await Run(Runner(true, () => [])).TwoTaskRowAsync("row3", Sent("control", route: "health"), null,
            (n, _) => { made++; return Task.FromResult(new Attempt(n, [Sent("session-1"), Sent("session-2")])); },
            (_, _) => RowResult.Passed("would pass", []),
            Ct);

        Assert.Equal(1, made);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("control", result.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task An_evidence_path_git_does_not_ignore_is_refused_before_anything_is_written()
    {
        RecordedRunner runner = Runner(ignored: false, () => []);

        InvalidOperationException refused = await Assert.ThrowsAsync<InvalidOperationException>(
            () => Run(runner).TwoTaskRowAsync("row3", Sent("control"), null, (n, _) => Task.FromResult(new Attempt(n, [])), (_, _) => RowResult.Passed("", []), Ct));

        Assert.Contains("not ignored by git", refused.Message, StringComparison.Ordinal);
        Assert.Empty(Directory.GetFiles(directory));
        Command check = Assert.Single(runner.Commands);
        Assert.Equal(["-C", directory, "check-ignore", "-q", "--", Path.Combine(directory, "row3.json")], check.Arguments);
    }

    // ---- a stopped driver and its evidence (#870; CODING_STANDARDS.md, #212's clean-up, f234abc) ----

    /// <summary>
    /// A runner whose <c>git check-ignore</c> answers ignored for the first <paramref name="ignoredReads"/>
    /// reads and not ignored after, so the evidence write's own read is refused.
    /// </summary>
    private static RecordedRunner RefusedAfter(int ignoredReads)
    {
        int reads = 0;
        return RecordedRunner.WithExits(command => command switch
        {
            { Program: "git", Arguments: [.., "check-ignore", "-q", "--", _] } => new CommandResult(reads++ < ignoredReads ? 0 : 1, ""),
            _ => throw new InvalidOperationException($"unexpected {command.Program} {string.Join(' ', command.Arguments)}"),
        });
    }

    private sealed class DriverBroke() : Exception("the driver broke");

    [Fact]
    public async Task A_two_task_rows_failed_evidence_write_is_reported_beside_the_drivers_failure()
    {
        // The budget's read is answered ignored; the write's read is refused.
        AggregateException both = await Assert.ThrowsAsync<AggregateException>(() => Run(RefusedAfter(1)).TwoTaskRowAsync("row3", Sent("control"), null,
            (_, _) => throw new DriverBroke(), (_, _) => RowResult.Passed("", []), Ct));

        Assert.Collection(both.InnerExceptions,
            first => Assert.IsType<DriverBroke>(first),
            second => Assert.Contains("not ignored by git", Assert.IsType<InvalidOperationException>(second).Message, StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_once_rows_failed_evidence_write_is_reported_beside_the_drivers_failure()
    {
        AggregateException both = await Assert.ThrowsAsync<AggregateException>(() => Run(RefusedAfter(0)).OnceAsync<int>("row6", Sent("control"),
            _ => throw new DriverBroke(), _ => [], (_, _) => RowResult.Passed("", []), Ct));

        Assert.Collection(both.InnerExceptions,
            first => Assert.IsType<DriverBroke>(first),
            second => Assert.Contains("not ignored by git", Assert.IsType<InvalidOperationException>(second).Message, StringComparison.Ordinal));
    }

    /// <summary>
    /// A row whose driver stops fails with the verdict line its evidence file holds (#1194): the
    /// message starts <c>not proved:</c> (Q138), names the exception's type and carries its message,
    /// and is <see cref="RowResult.Assert"/>'s failure, which the runner prints with no type before it.
    /// Before #1194 the row rethrew the exception, and the output read
    /// <c>Gateway.E2ETests.Stack.HoldTimeoutException : no request to …</c> while the file read
    /// <c>NotProved</c> (#348, D5).
    /// </summary>
    [Fact]
    public async Task A_row_whose_driver_stops_fails_not_proved_with_the_exception_and_its_message_as_its_evidence_file_does()
    {
        HoldTimeoutException held = new("no request to https://app1.spa-poc.test:8443/signin-oidc came within 00:01:00; the page is at the provider's /login.",
            new PageShown("https://spa-poc.auth.us-east-1.amazoncognito.com/login", "Sign in"));
        const string HeldReason = "the driver stopped with HoldTimeoutException: no request to https://app1.spa-poc.test:8443/signin-oidc came within 00:01:00; the page is at the provider's /login.";
        const string BrokeReason = "the driver stopped with DriverBroke: the driver broke";

        (string Row, Func<Task> Stop, string Reason)[] stops =
        [
            ("row5", () => Run(Runner(true, () => [])).TwoTaskRowAsync("row5", Sent("control"), null, (_, _) => throw held, (_, _) => RowResult.Passed("", []), Ct), HeldReason),
            ("row3", () => Run(Runner(true, () => [])).TwoTaskRowAsync("row3", Sent("control"), null, (_, _) => throw new DriverBroke(), (_, _) => RowResult.Passed("", []), Ct), BrokeReason),
            ("row6", () => Run(Runner(true, () => [])).OnceAsync<int>("row6", Sent("control"), _ => throw held, _ => [], (_, _) => RowResult.Passed("", []), Ct), HeldReason),
            ("row8", () => Run(Runner(true, () => [])).OnceAsync<int>("row8", Sent("control"), _ => throw new DriverBroke(), _ => [], (_, _) => RowResult.Passed("", []), Ct), BrokeReason),
        ];

        foreach ((string row, Func<Task> stop, string reason) in stops)
        {
            FailException failed = await Assert.ThrowsAsync<FailException>(stop);
            RowEvidence written = JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, row + ".json"), Ct))!;

            Assert.Equal("not proved: " + reason, failed.Message);
            Assert.Equal(Verdict.NotProved, written.Verdict);
            Assert.Equal(reason, written.Reason);
        }
    }

    /// <summary>
    /// The stopped row's message goes through <see cref="Redacted.Text"/> before it reaches the output or
    /// the evidence file, which held only the exception's type before #1194, and the failure carries no
    /// inner exception, whose message xUnit would print as it came (N-16). The canary sits where
    /// <see cref="Redacted.Text"/> looks, in an absolute URL's query: a value the message carries
    /// anywhere else, such as a cookie header written out as text, passes through as it came, as it
    /// reached the output before #1194 (the review of #1194 ran that case).
    /// </summary>
    [Fact]
    public async Task A_stopped_rows_message_carries_no_code_or_state_from_a_urls_query_into_the_output_or_the_evidence_file()
    {
        HttpRequestException leaky = new($"GET https://app1.spa-poc.test:8443/signin-oidc?code={Canary}&state={Canary} failed: connection reset");

        FailException failed = await Assert.ThrowsAsync<FailException>(() => Run(Runner(true, () => [])).TwoTaskRowAsync("row5", Sent("control"), null,
            (_, _) => throw leaky, (_, _) => RowResult.Passed("", []), Ct));

        string evidence = await File.ReadAllTextAsync(Path.Combine(directory, "row5.json"), Ct);
        Assert.Equal("not proved: the driver stopped with HttpRequestException: GET https://app1.spa-poc.test:8443/signin-oidc failed: connection reset", failed.Message);
        foreach (string printed in new[] { failed.ToString(), evidence })
        {
            Assert.DoesNotContain(Canary, printed, StringComparison.Ordinal);
        }
    }

    /// <summary>
    /// Row 4's lever refusal spends no attempt and keeps the message it had before #1194 (wiz's D4 posts
    /// "the refusal's line from the test's output"), while its evidence file still records not proved.
    /// </summary>
    [Fact]
    public async Task A_lever_refusal_that_spends_no_attempt_keeps_its_own_message_and_the_evidence_file_says_not_proved()
    {
        // Mutation: refusing only above two running tasks (running.Length > 2 in ContinuityEcs.StopOneAsync) lets one task through
        // to the stop and fails this test.
        CellAnswers ecs = Ecs((TaskA, "RUNNING"), (TaskB, "PENDING"));
        int made = 0;

        RowRefusedException refused = await Assert.ThrowsAsync<RowRefusedException>(() => Run(Runner(true, () => [])).TwoTaskRowAsync("row4", Sent("control"),
            async ct => await new ContinuityEcs(Cell, ecs.Runner()).StopOneAsync(ct),
            (n, _) => { made++; return Task.FromResult(new Attempt(n, [])); },
            (_, _) => RowResult.Passed("", []), Ct));

        RowEvidence written = JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row4.json"), Ct))!;
        Assert.Equal($"row 4 stops nothing: it needs exactly two RUNNING tasks of the gateway's service, one to stop and one to survive, and 1 runs ({TaskA}).", refused.Message);
        Assert.Equal(0, made);
        Assert.Equal(0, written.Attempts);
        Assert.Equal(Verdict.NotProved, written.Verdict);

        // The run starts as not proved ("no attempt was made"), so the verdict alone cannot tell
        // whether the refusal's reason was written: the reason can.
        Assert.Equal($"the driver stopped with {nameof(RowRefusedException)}: {refused.Message}", written.Reason);
        Assert.Empty(ecs.Stopped);
    }

    [Fact]
    public async Task A_driver_stopped_at_a_timed_out_hold_writes_what_the_page_showed_and_any_other_stop_writes_no_page()
    {
        PageShown page = new("https://spa-poc.auth.us-east-1.amazoncognito.com/login", "Sign in with your username and password");
        HoldTimeoutException held = new("no request to https://app1.spa-poc.test:8443/signin-oidc came within 00:01:00", page);

        await Assert.ThrowsAsync<FailException>(() => Run(Runner(true, () => [])).TwoTaskRowAsync("row5", Sent("control"), null,
            (_, _) => throw held, (_, _) => RowResult.Passed("", []), Ct));
        await Assert.ThrowsAsync<FailException>(() => Run(Runner(true, () => [])).OnceAsync<int>("row6", Sent("control"),
            _ => throw held, _ => [], (_, _) => RowResult.Passed("", []), Ct));
        await Assert.ThrowsAsync<FailException>(() => Run(Runner(true, () => [])).TwoTaskRowAsync("row7", Sent("control"), null,
            (_, _) => throw new DriverBroke(), (_, _) => RowResult.Passed("", []), Ct));

        foreach (string row in new[] { "row5", "row6" })
        {
            RowEvidence written = JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, row + ".json"), Ct))!;
            Assert.Equal(page, written.Page);
        }

        Assert.Null(JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row7.json"), Ct))!.Page);
    }

    [Fact]
    public async Task A_rerun_that_does_not_stop_at_a_hold_writes_no_page_over_the_earlier_runs()
    {
        RowEvidence earlier = new("row5", 1, 60, Verdict.NotProved, "the driver stopped with HoldTimeoutException", [], [],
            new PageShown("https://spa-poc.auth.us-east-1.amazoncognito.com/login", "Sign in"));
        await File.WriteAllTextAsync(Path.Combine(directory, "row5.json"), JsonSerializer.Serialize(earlier), Ct);

        await Assert.ThrowsAsync<FailException>(() => Run(Runner(true, () => [])).TwoTaskRowAsync("row5", Sent("control"), null,
            (_, _) => throw new DriverBroke(), (_, _) => RowResult.Passed("", []), Ct));

        RowEvidence written = JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row5.json"), Ct))!;
        Assert.Null(written.Page);
        Assert.Equal(1, written.Attempts);
    }

    [Fact]
    public async Task A_cancelled_row_still_writes_its_evidence_without_calling_it_a_stopped_driver()
    {
        await Assert.ThrowsAsync<OperationCanceledException>(() => Run(Runner(true, () => [])).TwoTaskRowAsync("row3", Sent("control"), null,
            (_, _) => throw new OperationCanceledException(), (_, _) => RowResult.Passed("", []), Ct));
        await Assert.ThrowsAsync<OperationCanceledException>(() => Run(Runner(true, () => [])).OnceAsync<int>("row6", Sent("control"),
            _ => throw new OperationCanceledException(), _ => [], (_, _) => RowResult.Passed("", []), Ct));

        Assert.Equal("no attempt was made", JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row3.json"), Ct))!.Reason);
        Assert.Equal("the row did not finish", JsonSerializer.Deserialize<RowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, "row6.json"), Ct))!.Reason);
    }

    [Fact]
    public async Task No_cookie_or_ticket_reaches_a_step_a_verdict_or_an_evidence_file()
    {
        // The session's cookies, and a response that echoes them back in a Set-Cookie and in its body.
        // Mutation: SessionCookies.ToString returning Reveal() prints the canary and fails this test.
        SessionCookies cookies = new($"__Host-spa-session={Canary}; __Host-spa-csrf={Canary}");
        HttpRequestMessage? seen = null;
        TracedClient client = new((request, _) =>
        {
            seen = request;
            HttpResponseMessage response = new(HttpStatusCode.OK) { Content = new StringContent(Canary) };
            response.Headers.Add("Set-Cookie", $"__Host-spa-session={Canary}; Path=/; Secure; HttpOnly");
            return Task.FromResult(response);
        });
        TracedClient failing = new((_, _) => throw new HttpRequestException($"connection to a host with {Canary} reset"));

        Step sent = await client.SendAsync("session-1", HttpMethod.Get, new Uri("https://app1.spa-poc.test:8443/bff/session"), cookies, 200, Ct);
        Step broken = await failing.SendAsync("session-2", HttpMethod.Get, new Uri("https://app1.spa-poc.test:8443/bff/session"), cookies, 200, Ct);

        // The cookie went on the request, and its trace context with it.
        Assert.Equal(cookies.Reveal(), Assert.Single(seen!.Headers.GetValues("Cookie")));
        Assert.Equal($"00-{sent.TraceId}-", Assert.Single(seen.Headers.GetValues(ClientTrace.Header))[..36]);

        List<CellLine> lines = [Line(TaskA, sent)];
        RowResult result = ContinuityObserver.Crossing([new Attempt(1, [sent, broken])],
            await new ContinuityLog(Cell, Runner(true, () => lines)).ReadAsync(sent.At.AddMinutes(-1), sent.At.AddMinutes(5), Ct), [("session-1", "session-2")]);
        await new ContinuityEvidence(directory, Runner(true, () => [])).WriteAsync("row3", result, [new Attempt(1, [sent, broken])], TimeSpan.FromSeconds(1), Ct);

        string evidence = await File.ReadAllTextAsync(Path.Combine(directory, "row3.json"), Ct);
        Assert.Contains(sent.TraceId, evidence, StringComparison.Ordinal);
        foreach (string printed in new[] { evidence, result.Message, sent.ToString(), broken.ToString(), cookies.ToString(), $"{cookies}", JsonSerializer.Serialize(cookies) })
        {
            Assert.DoesNotContain(Canary, printed, StringComparison.Ordinal);
        }
    }

    // ---- the code of a refused call (#1938) ----

    /// <summary>An answer of <paramref name="status"/> whose body is <paramref name="content"/>, sent through the traced client.</summary>
    private static async Task<Step> AnsweredAsync(int status, HttpContent content) =>
        await new TracedClient((_, _) => Task.FromResult(new HttpResponseMessage((HttpStatusCode)status) { Content = content }))
            .SendAsync("call", HttpMethod.Get, new Uri("https://app1.spa-poc.test:8443/api/orders/whoami"), null, null, Ct);

    private static StringContent Json(string body, string type = "application/json") => new(body, System.Text.Encoding.UTF8, type);

    /// <summary>A JSON body whose bytes come from <paramref name="body"/>, counting how often a reader asks for it.</summary>
    private sealed class Watched(Func<Stream> body) : HttpContent
    {
        public int Reads { get; private set; }

        public static Watched Of(Func<Stream> body)
        {
            Watched content = new(body);
            content.Headers.ContentType = new("application/json");
            return content;
        }

        protected override Task<Stream> CreateContentReadStreamAsync()
        {
            Reads++;
            return Task.FromResult(body());
        }

        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context)
        {
            Reads++;
            return body().CopyToAsync(stream);
        }

        protected override bool TryComputeLength(out long length)
        {
            length = 0;
            return false;
        }
    }

    /// <summary>A body that breaks when it is read.</summary>
    private sealed class BrokenBody(Exception broken) : MemoryStream
    {
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) => throw broken;
    }

    [Theory]
    [InlineData(403, "application/json", """{"api":"orders","error":"client_not_admitted"}""", "client_not_admitted")]
    [InlineData(401, "application/problem+json", """{"status":401,"code":"unauthenticated"}""", "unauthenticated")]
    [InlineData(400, "application/json", """{"api":"orders","error":"invalid_padding"}""", "invalid_padding")]
    [InlineData(403, "Application/JSON", """{"error":"client_not_admitted"}""", "client_not_admitted")]
    [InlineData(403, "application/json", """{"code":"the_gateways_name"}""", null)]
    [InlineData(403, "application/problem+json", """{"error":"the_mock_apis_name"}""", null)]
    [InlineData(403, "text/plain", """{"error":"client_not_admitted"}""", null)]
    [InlineData(403, "application/json", """{"detail":{"error":"client_not_admitted"}}""", null)]
    public async Task A_refused_calls_step_records_the_code_its_body_names(int status, string type, string body, string? code)
    {
        // Mutation: reading `error` whatever the media type in TracedClient.RefusalAsync, `code` for both, or
        // matching the type's case, fails a case.
        Step step = await AnsweredAsync(status, Json(body, type));

        Assert.Equal((status, code, null), (step.Status!.Value, step.Refusal, step.ConnectionError));
    }

    [Theory]
    [InlineData("Client_not_admitted")]
    [InlineData("client_not_admitted2")]
    [InlineData("client_not_admitted\\n")]
    [InlineData("client not admitted")]
    [InlineData("")]
    public async Task A_value_that_is_not_all_small_letters_and_underscores_is_no_code(string value)
    {
        // Mutation: `Any` in place of `All`, or no lower bound on the length, in TracedClient.RefusalAsync keeps one of these.
        Step step = await AnsweredAsync(403, Json($"{{\"error\":\"{value}\"}}"));

        Assert.Equal((403, null, null), (step.Status!.Value, step.Refusal, step.ConnectionError));
    }

    [Fact]
    public async Task A_code_has_at_most_64_characters_and_its_body_at_most_4_KiB()
    {
        // Mutation: a limit of 65 characters, or of 4097 bytes, in TracedClient keeps one over; one less loses the one at it.
        string longest = new('a', 64);
        Assert.Equal(longest, (await AnsweredAsync(403, Json($$"""{"error":"{{longest}}"}"""))).Refusal);
        Assert.Null((await AnsweredAsync(403, Json($$"""{"error":"{{longest}}a"}"""))).Refusal);

        // The bodies give no length, as a chunked answer gives none.
        static byte[] Padded(int size) => System.Text.Encoding.UTF8.GetBytes("""{"error":"client_not_admitted"}""".PadRight(size));
        Assert.Equal("client_not_admitted", (await AnsweredAsync(403, Watched.Of(() => new MemoryStream(Padded(4096))))).Refusal);
        Step over = await AnsweredAsync(403, Watched.Of(() => new MemoryStream(Padded(4097))));
        Assert.Equal((403, null, null), (over.Status!.Value, over.Refusal, over.ConnectionError));
    }

    [Fact]
    public async Task A_body_that_is_not_json_or_whose_read_fails_leaves_the_step_its_status()
    {
        // Mutation: dropping the catch around the body in TracedClient.RefusalAsync turns the failed read into a connection
        // error and throws for the text that is not JSON.
        HttpContent[] bodies =
        [
            Json("client_not_admitted"),
            Json("""["client_not_admitted"]"""),
            Json("""{"error":403}"""),
            Watched.Of(() => new BrokenBody(new IOException($"the connection closed on {Canary}"))),
            Watched.Of(() => new BrokenBody(new TaskCanceledException())),
        ];

        foreach (HttpContent body in bodies)
        {
            Step step = await AnsweredAsync(403, body);
            Assert.Equal((403, null, null), (step.Status!.Value, step.Refusal, step.ConnectionError));
        }
    }

    [Fact]
    public async Task An_answer_under_400_is_never_read()
    {
        // Mutation: `>= 200` in place of `>= 400` in TracedClient.RefusalAsync reads the 200 and the 302, whose bodies may hold claims.
        foreach ((int status, int reads, string? code) in new[] { (200, 0, null), (302, 0, null), (399, 0, null), (400, 1, "client_not_admitted") })
        {
            Watched body = Watched.Of(() => new MemoryStream("""{"error":"client_not_admitted"}"""u8.ToArray()));

            Step step = await AnsweredAsync(status, body);

            Assert.Equal((status, reads, code), (step.Status!.Value, body.Reads, step.Refusal));
        }
    }

    [Fact]
    public async Task A_row_cancelled_while_a_refusals_body_is_read_is_cancelled()
    {
        // Mutation: catching every exception in TracedClient.RefusalAsync, a cancelled row's among them, answers a step here.
        using CancellationTokenSource row = new();
        TracedClient client = new((_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.Forbidden)
        {
            Content = Watched.Of(() =>
            {
                row.Cancel();
                return new BrokenBody(new OperationCanceledException(row.Token));
            }),
        }));

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => client.SendAsync("call", HttpMethod.Get, new Uri("https://app1.spa-poc.test:8443/"), null, null, row.Token));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("local")]
    public async Task Each_row_test_reports_skipped_naming_the_switch_on_the_local_stack_before_any_aws_call(string? stack)
    {
        ContinuityStack.Environment.Value = name => name == StackSwitch.Variable ? stack : null;

        // The two ways the driver reaches AWS, watched: a stack start that is counted and succeeds, and a
        // runner that records and answers anything, so a start or a call made ahead of the skip is caught
        // by the counts below and not by whatever a real start would throw on this machine (#868).
        int started = 0;
        RecordedRunner runner = new((_, _) => "{}");
        ContinuityStack.Deployed.Value = new DeployedPath(
            () =>
            {
                started++;
                // Never dereferenced under the skip: the row's driver is built only after it.
                return Task.FromResult<DeployedStack>(null!);
            },
            runner);

        MethodInfo[] rows = [.. typeof(ContinuityTests).GetMethods().Where(method => method.GetCustomAttribute<FactAttribute>() is not null)];
        Assert.Equal(["Row10", "Row3", "Row4", "Row5", "Row6", "Row7", "Row8", "Row9"], rows.Select(row => row.Name[..row.Name.IndexOf('_', StringComparison.Ordinal)]).Order(StringComparer.Ordinal));

        foreach (MethodInfo row in rows)
        {
            // Caught by hand: Assert.Throws would hand a skip on to the runner, and this test would report skipped.
            Exception? skipped = null;
            try
            {
                await (Task)row.Invoke(new ContinuityTests(), null)!;
            }
            catch (Exception thrown)
            {
                skipped = thrown;
            }

            Assert.Equal("SkipException", skipped?.GetType().Name);
            Assert.Contains(StackSwitch.Variable, skipped!.Message, StringComparison.Ordinal);
            Assert.True(started == 0, $"{row.Name} started the deployed stack before its skip");
            Assert.True(runner.Calls.Count == 0, $"{row.Name} ran {string.Join(", ", runner.Calls.Select(call => call.Program))} before its skip");
        }
    }

    // ---- row 4's lever (Q145, as #1382 changes it) ----

    private static readonly DateTimeOffset Started = new(2026, 10, 28, 2, 0, 0, 123, TimeSpan.Zero);

    private static CellTask Listed(string id, string status) => new(id, status) { StartedAt = Started, Digest = "sha256:aaaa" };

    /// <summary>The gateway service's tasks as the cell's recorded answers give them, each with its status, a start and the gateway's digest.</summary>
    private static CellAnswers Ecs(params (string Id, string Status)[] tasks) => new CellAnswers().WithTasks(tasks.Select(task => Listed(task.Id, task.Status)));

    /// <summary>
    /// The tunnel's hop is the bastion's task (#1168), never a gateway task, so the lever takes no hop
    /// id and chooses itself (#1382): the first RUNNING task by ordinal id, whatever order ECS lists
    /// them in, so wiz's D4 can name the task to be stopped from a <c>list-tasks</c> read.
    /// </summary>
    [Theory]
    [InlineData(TaskA, TaskB)]
    [InlineData(TaskB, TaskA)]
    public async Task Row4s_lever_stops_the_first_running_task_by_id_and_names_the_other_the_survivor(string listedFirst, string listedSecond)
    {
        // Mutation: stopping running[1] in place of running[0] in ContinuityEcs.StopOneAsync fails this test.
        CellAnswers answers = Ecs((listedFirst, "RUNNING"), (listedSecond, "RUNNING"));

        (string survivor, string stopped) = await new ContinuityEcs(Cell, answers.Runner()).StopOneAsync(Ct);

        Assert.Equal(TaskA, stopped);
        Assert.Equal(TaskB, survivor);
        Assert.Equal([(TaskA, "continuity row 4 (#348)")], answers.Stopped);
    }

    /// <summary>The stop's whole argv, pinned before #1700 moves it (Q12): the task by id, row 4's reason, and the cell's cluster and Region.</summary>
    [Fact]
    public async Task Row4s_lever_sends_stop_task_with_this_whole_argv()
    {
        // Mutation: dropping "--reason" and its value from ContinuityEcs.StopOneAsync's stop-task, or "--output", "json", fails this test.
        RecordedRunner runner = Ecs((TaskA, "RUNNING"), (TaskB, "RUNNING")).Runner();

        await new ContinuityEcs(Cell, runner).StopOneAsync(Ct);

        Assert.Equal(
            ["ecs", "stop-task", "--cluster", "spa-poc", "--task", TaskA, "--reason", "continuity row 4 (#348)", "--output", "json", "--region", "us-east-1"],
            runner.Calls[^1].Arguments);
        Assert.Equal("aws", runner.Calls[^1].Program);
    }

    [Theory]
    [InlineData("RUNNING", "PENDING", "PENDING", "1 runs")]
    [InlineData("RUNNING", "RUNNING", "RUNNING", "3 run")]
    public async Task Row4s_lever_refuses_unless_exactly_two_tasks_run(string a, string b, string c, string count)
    {
        // Mutation: refusing only above two running tasks (running.Length > 2 in ContinuityEcs.StopOneAsync) fails the one-task case.
        const string TaskC = "c0ffee00c0ffee00c0ffee00c0ffee00";
        CellAnswers answers = Ecs((TaskA, a), (TaskB, b), (TaskC, c));

        RowRefusedException refused = await Assert.ThrowsAsync<RowRefusedException>(() => new ContinuityEcs(Cell, answers.Runner()).StopOneAsync(Ct));

        Assert.Contains($", and {count} (", refused.Message, StringComparison.Ordinal);
        Assert.Empty(answers.Stopped);
    }

    [Fact]
    public async Task Row6s_tasks_carry_their_timestamps_and_the_gateway_containers_digest()
    {
        // Mutation: ContinuityEcs.GatewayContainer as "gw" reads no digest and fails this test.
        EcsTaskState task = Assert.Single(await new ContinuityEcs(Cell, Ecs((TaskA, "RUNNING")).Runner()).ListedAsync(Ct));

        Assert.Equal(new EcsTask(TaskA, new DateTimeOffset(2026, 10, 28, 2, 0, 0, 123, TimeSpan.Zero), null, "sha256:aaaa"), task.Task);
    }

    [Fact]
    public async Task Row4s_lever_stops_nothing_when_a_third_listed_task_goes_unanswered()
    {
        // Mutation: dropping #1142's refusal from ContinuityEcs.DescribeAsync (answering whatever was answered) stops a task and fails this test.
        // Two answered RUNNING would otherwise pass for exactly two running.
        const string Third = "feedface00feedface00feedface00fe";
        CellAnswers answers = new CellAnswers().WithTasks(Listed(TaskA, "RUNNING"), Listed(TaskB, "RUNNING"), Listed(Third, "RUNNING") with { Unanswered = true });

        InvalidOperationException refused = await Assert.ThrowsAsync<InvalidOperationException>(() => new ContinuityEcs(Cell, answers.Runner()).StopOneAsync(Ct));

        Assert.Contains(Third, refused.Message, StringComparison.Ordinal);
        Assert.Empty(answers.Stopped);
    }

    [Fact]
    public async Task Row6s_read_of_the_old_tasks_refuses_one_ecs_no_longer_answers_for()
    {
        // RollingDeployAsync asks by id with no list before it, and its "every old task stopped" is true of a shorter list.
        // Stopped tasks stay describable for at least an hour (https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_DescribeTasks.html) and row 6's bound is 40 minutes.
        // Mutation: dropping #1142's refusal from ContinuityEcs.DescribeAsync answers for TaskA alone and fails this test.
        RecordedRunner runner = Ecs((TaskA, "RUNNING")).Runner();

        InvalidOperationException refused = await Assert.ThrowsAsync<InvalidOperationException>(() => new ContinuityEcs(Cell, runner).DescribeAsync([TaskA, TaskB], Ct));

        Assert.Contains(TaskB, refused.Message, StringComparison.Ordinal);
    }
}
