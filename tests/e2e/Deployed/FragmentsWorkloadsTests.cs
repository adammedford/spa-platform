using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;
using Platform.Abstractions;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// O2's and O4's drives (<see cref="FragmentsWorkloads"/>) with no AWS and no browser: the AWS CLI's
/// answers recorded, the sessions answered by a double that hands each step a fresh trace, the clock
/// moved by the drive's own waits, and the lines a recorded capture. Each test names in its body the
/// mutation that turns it red.
/// </summary>
public sealed partial class FragmentsWorkloadsTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly DateTimeOffset Start = FragmentsObserverTests.SignedIn.AddSeconds(30);

    private static readonly IReadOnlyList<LiveFragment> Fragments =
        [.. new[] { "orders", "profile", "alerts", "reports", "history", "archive" }.Select(id => new LiveFragment(id, "f1", "entry.js", [id]))];

    /// <summary>How long a sign-in through the chain takes here.</summary>
    private static readonly TimeSpan SignInTakes = TimeSpan.FromSeconds(20);

    /// <summary>The sessions: each sign-in a step at the clock's time with a session of its own, each call answered 200.</summary>
    private sealed class Sessions(ManualClock clock) : IFragmentsSessions
    {
        public List<(Step Step, string Session)> SignIns { get; } = [];

        public List<(Step Step, string Path, string Session)> Calls { get; } = [];

        /// <summary>O2's rounds as this session answered them: each fallback's step, and every start and end in order.</summary>
        public List<Step> Rounds { get; } = [];

        public List<string> RoundEvents { get; } = [];

        public bool OverlapClosed { get; private set; }

        public Func<string, Exception?> Fail { get; init; } = _ => null;

        /// <summary>What answers each raw call: 200 unless a test says otherwise.</summary>
        public TracedClient Raw { get; init; } = FragmentsDriverTests.Answering200;

        public Task<(Step Step, SessionCookies? Cookies)> SignInAsync(string name, CancellationToken ct)
        {
            if (Fail(name) is { } failure)
            {
                throw failure;
            }

            Step step = new(name, ClientTrace.Fresh().TraceId, clock.GetUtcNow(), 302) { Route = "bff" };
            clock.Advance(SignInTakes);
            string session = $"s{SignIns.Count + 1:D2}";
            SignIns.Add((step, session));
            return Task.FromResult<(Step, SessionCookies?)>((step, new SessionCookies(session)));
        }

        public async Task<Step> SendAsync(string name, string path, SessionCookies cookies, CancellationToken ct)
        {
            Step sent = await FragmentsDriver.RawCallAsync(Raw, name, new Uri("https://app1.example.test" + path), cookies, ct);
            Step step = sent with { At = clock.GetUtcNow() };
            lock (Calls)
            {
                Calls.Add((step, path, cookies.Reveal()));
            }

            return step;
        }

        public Task<(IReadOnlyList<Step> Steps, IOverlappedSession Session)> OverlapAsync(string name, string fallbackFragment, CancellationToken ct)
        {
            Step signIn = new(name + "-sign-in", ClientTrace.Fresh().TraceId, clock.GetUtcNow(), 302) { Route = "bff" };
            Step fallback = new(name + "-fallback", ClientTrace.Fresh().TraceId, clock.GetUtcNow(), 302) { Route = "bff" };
            SignIns.Add((signIn, "overlap"));
            SignIns.Add((fallback, "overlap"));
            return Task.FromResult<(IReadOnlyList<Step>, IOverlappedSession)>(([signIn, fallback], new Overlapped(this, clock)));
        }

        /// <summary>The overlap's session: a round's fallbacks end only once every live fragment's has started, or not at all.</summary>
        private sealed class Overlapped(Sessions sessions, ManualClock clock) : IOverlappedSession
        {
            private readonly Dictionary<string, (int Started, TaskCompletionSource All)> rounds = new(StringComparer.Ordinal);

            /// <summary>One: <see cref="ContentionLines"/> writes one chain write for the overlap.</summary>
            public int ChainCallbacks => 1;

            public async Task<Step> FallbackAsync(string name, string fragmentId, CancellationToken ct)
            {
                string round = name[..name.LastIndexOf('-')];
                Step step = new(name, ClientTrace.Fresh().TraceId, clock.GetUtcNow(), 200) { Route = "bff" };
                TaskCompletionSource all;
                lock (sessions.RoundEvents)
                {
                    (int started, all) = rounds.TryGetValue(round, out var open) ? open : (0, new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously));
                    rounds[round] = (started + 1, all);
                    sessions.Rounds.Add(step);
                    sessions.RoundEvents.Add($"start {fragmentId}");
                    if (started + 1 == Fragments.Count)
                    {
                        all.SetResult();
                    }
                }

                await all.Task.WaitAsync(TimeSpan.FromSeconds(10), ct);
                lock (sessions.RoundEvents)
                {
                    sessions.RoundEvents.Add("end");
                }

                return step;
            }

            public ValueTask DisposeAsync()
            {
                sessions.OverlapClosed = true;
                return ValueTask.CompletedTask;
            }
        }
    }

    /// <summary>The ECS and CloudWatch reads a drive sends, answered from the cell's recorded state; the service desires three tasks, a count no topology the drive scales to.</summary>
    private static CellAnswers Aws(List<CapacityPeriod>? periods = null) =>
        new CellAnswers().WithService(new CellService(3, [])).WithWriteCapacity(periods ?? []);

    /// <summary>The scale to <paramref name="tasks"/>, its whole argv pinned before #1700 moves it (Q12).</summary>
    private static string[] ScaleTo(int tasks) =>
        ["ecs", "update-service", "--cluster", "spa-poc", "--service", "gateway", "--desired-count", tasks.ToString(CultureInfo.InvariantCulture), "--output", "json", "--region", "us-east-1"];

    /// <summary>The stable waiter, its whole argv pinned before #1700 moves it (Q12).</summary>
    private static readonly string[] StableWait = ["ecs", "wait", "services-stable", "--cluster", "spa-poc", "--services", "gateway", "--region", "us-east-1"];

    private static async Task<(RefreshContention Record, IReadOnlyList<Step> Steps, Sessions Sessions, CellAnswers Cell, RecordedRunner Aws)> ContentionAsync(Func<string, Exception?>? fail = null, TracedClient? raw = null)
    {
        ManualClock clock = new(Start);
        Sessions sessions = new(clock) { Fail = fail ?? (_ => null), Raw = raw ?? FragmentsDriverTests.Answering200 };
        CellAnswers cell = Aws();
        RecordedRunner aws = cell.Runner();
        FragmentsWorkloads workloads = new(FragmentsObserverTests.Cell, aws, sessions) { Clock = clock, Delay = Moves(clock) };
        (RefreshContention record, IReadOnlyList<Step> steps) = await workloads.ContentionAsync(Fragments, Ct);
        return (record, steps, sessions, cell, aws);
    }

    /// <summary>The lines the cell writes for the drive: a request line per step on its session, the overlap's steps with lines on two tasks, a refresh write per call, and the overlap's two fragment writes.</summary>
    private static CellLine[] ContentionLines(Sessions sessions, int attempts = 1, string outcome = "written", int chainAttempts = 1)
    {
        List<CellLine> lines = [];
        foreach ((Step step, string session) in sessions.SignIns)
        {
            lines.Add(FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, step.At, FragmentsObserverTests.RequestLine(step, sessionRef: session)));
            if (session == "overlap")
            {
                lines.Add(FragmentsObserverTests.Line(FragmentsObserverTests.TaskB, step.At, FragmentsObserverTests.RequestLine(step, sessionRef: session)));
            }
        }

        int i = 0;
        foreach ((Step step, string path, string session) in sessions.Calls)
        {
            string task = i++ % 2 == 0 ? FragmentsObserverTests.TaskA : FragmentsObserverTests.TaskB;
            lines.Add(FragmentsObserverTests.Line(task, step.At, FragmentsObserverTests.RequestLine(step, path.StartsWith("/api/", StringComparison.Ordinal) ? "api" : "asset", session)));
            lines.Add(FragmentsObserverTests.Line(task, step.At, new JsonObject
            {
                ["msg"] = $"Refresh write for app shell, fragment orders, session {session}: ended {outcome} after {attempts} versioned replaces.",
                ["session_ref"] = session,
            }));
        }

        DateTimeOffset at = sessions.SignIns[^1].Step.At;
        lines.Add(FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, at, new JsonObject { ["msg"] = $"Fragment sign-in for app shell, fragment orders, session overlap: the chain write ended written after {chainAttempts} versioned replaces.", ["session_ref"] = "overlap" }));
        lines.Add(FragmentsObserverTests.Line(FragmentsObserverTests.TaskB, at, new JsonObject { ["msg"] = "Fragment sign-in for app shell, fragment archive, session overlap: the fallback write ended written after 2 versioned replaces.", ["session_ref"] = "overlap" }));
        return [.. lines];
    }

    /// <summary>The rounds' lines: each fallback's request line on the overlap's session and its callback's write, of the attempts and outcome <paramref name="write"/> gives the i-th.</summary>
    private static CellLine[] RoundLines(Sessions sessions, Func<int, (int Attempts, string Outcome)> write) =>
        [.. sessions.Rounds.SelectMany((step, i) =>
        {
            string task = i % 2 == 0 ? FragmentsObserverTests.TaskA : FragmentsObserverTests.TaskB;
            string start = $"Fragment sign-in for app shell, fragment {step.Name[(step.Name.LastIndexOf('-') + 1)..]}, session overlap";
            (int attempts, string outcome) = write(i);
            List<string> messages = [$"{start}: the fallback write ended {outcome} after {attempts} versioned replaces."];
            if (outcome == "exhausted")
            {
                // FragmentEvents' second line of an exhausted write, which is no second write.
                messages.Add($"{start} lost every one of its {attempts} versioned replaces: the other writer's record stands, and this hop's tokens are dropped unrevoked.");
            }

            return messages.Select(message => FragmentsObserverTests.Line(task, step.At, new JsonObject { ["msg"] = message, ["session_ref"] = "overlap" }))
                .Prepend(FragmentsObserverTests.Line(task, step.At, FragmentsObserverTests.RequestLine(step, sessionRef: "overlap")));
        })];

    [Fact]
    public async Task O2s_rounds_each_start_every_live_fragments_fallback_before_one_ends_and_WithWrites_returns_every_rounds_writes()
    {
        // Mutation: awaiting each fallback before the next in FallbackRounds.RunAsync leaves the first waiting on the
        // others, and this fails; one round fewer there, or leaving the last fragment out of the rounds in
        // FragmentsWorkloads.ContentionAsync, fails the counts; keeping the rounds' steps out of the drive's fails the
        // third assertion; reading the first round's writes alone in WithWrites fails the last two.
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync();

        string[][] rounds = [.. sessions.RoundEvents.Chunk(2 * Fragments.Count)];
        Assert.Equal(FragmentsWorkloads.OverlapRounds, rounds.Length);
        Assert.All(rounds, round => Assert.Equal(
            [.. Fragments.Select(fragment => $"start {fragment.FragmentId}"), .. Fragments.Select(_ => "end")], round));
        Assert.Equal(sessions.Rounds.Select(step => step.TraceId), steps.TakeLast(sessions.Rounds.Count).Select(step => step.TraceId));
        Assert.True(sessions.OverlapClosed, "the overlap's session was left open");

        GatewayCapture capture = await FragmentsObserverTests.CaptureAsync([.. ContentionLines(sessions), .. RoundLines(sessions, i => (i == sessions.Rounds.Count - 1 ? 3 : 1, "written"))]);
        CallbackOverlap callbacks = FragmentsWorkloads.WithWrites(record, steps, capture).Callbacks!;

        // The overlap's own two writes, then one per fallback of every round, the last of three attempts.
        Assert.Equal(2 + (FragmentsWorkloads.OverlapRounds * Fragments.Count), callbacks.AttemptsPerWrite!.Count);
        Assert.Equal(3, callbacks.AttemptsPerWrite.Max());
        Assert.Equal(0, callbacks.ExhaustedWrites);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(1)]
    public async Task O2_sets_MergeBudget_only_when_it_read_one_write_for_each_fallback_it_started(int change)
    {
        // The last round's last fallback took three attempts. Missing, its request line is still read, and the
        // overlap's fallback still shows a conflict on two tasks; the overlap's chain write is there in every case.
        // Mutation: counting every write, the chain's too, as a fallback's in FragmentsWorkloads.WithWrites fails the
        // complete case and passes the missing one with MergeBudget 3, as before #1964; leaving the overlap's own
        // fallback out of the count in FragmentsWorkloads.ContentionAsync does the same.
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync();
        CellLine[] lines = [.. ContentionLines(sessions), .. RoundLines(sessions, i => (i == sessions.Rounds.Count - 1 ? 3 : 1, "written"))];
        lines = change switch { < 0 => lines[..^1], > 0 => [.. lines, lines[^1]], _ => lines };

        RowResult result = FragmentsObserver.Contention(steps, FragmentsWorkloads.WithWrites(record, steps, await FragmentsObserverTests.CaptureAsync(lines)));

        if (change == 0)
        {
            Assert.True(result.Verdict == Verdict.Passed, result.Message);
            Assert.Contains("MergeBudget 4", result.Message, StringComparison.Ordinal);
            return;
        }

        Assert.Equal(Verdict.NotProved, result.Verdict);
        int started = 1 + (FragmentsWorkloads.OverlapRounds * Fragments.Count);
        Assert.Contains($"O2 started {started} fallback(s) and read {started + change} fallback write(s)", result.Reason, StringComparison.Ordinal);
        Assert.DoesNotContain("MergeBudget", result.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    [InlineData(1)]
    public async Task O2_sets_MergeBudget_only_when_it_read_one_write_for_each_callback_the_overlaps_chain_sent(int change)
    {
        // The chain's write took three attempts, the overlap's fallback two, on another task, and every fallback's
        // write is there in every case, so only the chain's count can say that its line is missing.
        // Mutation: dropping the chain's comparison from FragmentsObserver.Contention passes the missing line with
        // MergeBudget 3, as before #2033; leaving ChainCallbacks out of FragmentsWorkloads.ContentionAsync, or
        // ChainWrites out of WithWrites, fails the complete case.
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync();
        CellLine[] lines = [.. ContentionLines(sessions, chainAttempts: 3), .. RoundLines(sessions, _ => (1, "written"))];
        CellLine chain = Assert.Single(lines, line => line.Message.Contains("the chain write ended", StringComparison.Ordinal));
        lines = change switch { < 0 => [.. lines.Where(line => line != chain)], > 0 => [.. lines, chain], _ => lines };

        RowResult result = FragmentsObserver.Contention(steps, FragmentsWorkloads.WithWrites(record, steps, await FragmentsObserverTests.CaptureAsync(lines)));

        if (change == 0)
        {
            Assert.True(result.Verdict == Verdict.Passed, result.Message);
            Assert.Contains("MergeBudget 4", result.Message, StringComparison.Ordinal);
            return;
        }

        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains($"sent 1 chain callback(s) and read {1 + change} chain write(s)", result.Reason, StringComparison.Ordinal);
        Assert.DoesNotContain("MergeBudget", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task O2s_record_counts_the_callback_writes_that_ended_exhausted_and_the_row_calls_MergeBudget_a_lower_bound()
    {
        // Mutation: deciding confirmation from all flags lets the drive's callback warnings veto the refreshes.
        // Counting writes of three attempts, whatever their outcome, in FragmentsWorkloads.WithWrites gives 3 here;
        // leaving ExhaustedWrites out of it gives 0. Each fails the count.
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync();
        GatewayCapture capture = await FragmentsObserverTests.CaptureAsync(
            [.. ContentionLines(sessions), .. RoundLines(sessions, i => i switch { 0 or 7 => (3, "exhausted"), 3 => (3, "written"), _ => (1, "written") })]);

        RefreshContention written = FragmentsWorkloads.WithWrites(record, steps, capture);

        RowResult result = FragmentsObserver.Contention(steps, written);

        Assert.Equal(2, written.Callbacks!.ExhaustedWrites);
        Assert.Contains("2 flag(s); the gates and leases are confirmed; MergeBudget 4", result.Reason, StringComparison.Ordinal);
        Assert.Contains("flag: the callback bound of 35 s cannot hold MergeBudget 4: a revision to #961 is required", result.Observations);
        Assert.Contains("flag: 2 callback write(s) ended exhausted: MergeBudget 4 is a lower bound", result.Observations);
    }

    [Fact]
    public async Task O2_scales_to_one_task_then_two_samples_each_and_puts_the_service_back()
    {
        // Mutation: dropping the restore from FragmentsWorkloads.ContentionAsync (ScaleAsync(desired, restore)) leaves the
        // service at the drive's last count, and restoring to a fixed 2 (ScaleAsync(2, restore)) in place of the count
        // read puts it at the wrong one; each fails the second assertion. Dropping "--output", "json" from
        // FragmentsWorkloads.ScaleAsync's update-service, or "--region" from its waiter, fails the whole-argv pins.
        (_, _, _, CellAnswers cell, RecordedRunner aws) = await ContentionAsync();

        Assert.Equal(["ecs", "describe-services", "--cluster", FragmentsObserverTests.Cell.Cluster, "--services", FragmentsObserverTests.Cell.Service, "--output", "json", "--region", FragmentsObserverTests.Cell.Region], aws.Calls[0].Arguments);
        Assert.Equal([1, 2, 3], cell.ScaledTo);
        Assert.Equal(3, cell.StableWaits);
        Assert.Equal(ScaleTo(3), aws.Calls[^2].Arguments);
        Assert.Equal(StableWait, aws.Calls[^1].Arguments);
    }

    [Fact]
    public async Task O2s_sample_calls_each_sessions_six_sets_at_once_after_they_are_due_and_passes_with_its_writes()
    {
        // Mutation: dropping the wait for DueAfter from FragmentsWorkloads.SampleAsync sends the calls at the sign-ins'
        // time and fails the second assertion; reading writes from the wrong topology's steps fails the verdict. Reading
        // a step's session only when its lines are on one task (GatewayCapture.SessionRefOf in FragmentsLines.SessionsOf,
        // as before #1931) finds no overlap session, so the record has no attempts and the last two assertions fail.
        // Either form of O2's path put back to /whoami, FragmentsWorkloads.ShellCallPath or FragmentCallPath, fails the
        // six paths: the cell's mock API admits these clients on /pad alone (#1932).
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync();

        Assert.Equal(2 * FragmentsWorkloads.Repetitions * FragmentsObserver.DueSets, sessions.Calls.Count);
        DateTimeOffset lastSignIn = sessions.SignIns.Where(each => each.Step.Name.StartsWith("o2-t1-", StringComparison.Ordinal)).Max(each => each.Step.At);
        Assert.All(sessions.Calls.Where(call => call.Step.Name.StartsWith("o2-t1-", StringComparison.Ordinal)), call => Assert.True(call.Step.At >= lastSignIn + FragmentsWorkloads.DueAfter));
        Assert.Equal(
            new[] { "/api/orders/pad?bytes=1", "/fragments/orders/api/orders/pad?bytes=1", "/fragments/profile/api/profile/pad?bytes=1", "/fragments/alerts/api/alerts/pad?bytes=1", "/fragments/reports/api/reports/pad?bytes=1", "/fragments/history/api/history/pad?bytes=1" }.Order(StringComparer.Ordinal),
            sessions.Calls.Where(call => call.Step.Name.StartsWith("o2-t1-r1-", StringComparison.Ordinal)).Select(call => call.Path).Order(StringComparer.Ordinal));
        Assert.All(sessions.Calls.GroupBy(call => call.Step.Name[..call.Step.Name.LastIndexOf('-')]), round => Assert.Single(round.Select(call => call.Session).Distinct()));

        GatewayCapture capture = await FragmentsObserverTests.CaptureAsync([.. ContentionLines(sessions), .. RoundLines(sessions, _ => (1, "written"))]);
        RefreshContention written = FragmentsWorkloads.WithWrites(record, steps, capture);
        RowResult result = FragmentsObserver.Contention(steps, written);
        Assert.True(result.Verdict == Verdict.Passed, result.Message);
        Assert.All(written.Topologies, sample => Assert.Equal(FragmentsWorkloads.Repetitions * FragmentsObserver.DueSets, sample.Writes!.Count));
        Assert.Equal([FragmentsObserverTests.TaskA, FragmentsObserverTests.TaskB], written.Callbacks!.TasksWrote!.Take(2));
        Assert.Equal([1, 2], written.Callbacks.AttemptsPerWrite!.Take(2));
    }

    [Fact]
    public async Task O2s_writes_count_each_lost_replace_as_a_conflict_and_an_exhausted_budget()
    {
        // Mutation: counting conflicts as attempts - 1 whatever the outcome (FragmentsLines.Count) gives 2 here and fails this test.
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync();

        RefreshContention written = FragmentsWorkloads.WithWrites(record, steps, await FragmentsObserverTests.CaptureAsync([.. ContentionLines(sessions, 3, "exhausted"), .. RoundLines(sessions, _ => (1, "written"))]));

        Assert.All(written.Topologies.SelectMany(sample => sample.Writes!), write => Assert.Equal(new WriteCount(3, 3, true), write));
        Assert.Contains("budget(s) exhausted", FragmentsObserver.Contention(steps, written).Message, StringComparison.Ordinal);
    }

    /// <summary>The mock API's refusal of a client its API does not admit (fixtures/MockApi/Routes.cs), as every call of #1011's O2 met it.</summary>
    private static HttpResponseMessage NotAdmitted() =>
        new(System.Net.HttpStatusCode.Forbidden) { Content = new StringContent("""{"api":"orders","error":"client_not_admitted"}""", Encoding.UTF8, "application/json") };

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task O2_with_every_call_refused_is_not_proved_and_says_how_many_calls_met_which_status_and_code(bool written)
    {
        // Mutation: counting every step named for the topology in FragmentsObserver.Contention, its sign-ins among them,
        // says 30 of 35; leaving Step.Refusal out of the count drops the code; judging the writes before the sample says
        // nothing of the calls when no refresh wrote.
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync(raw: new TracedClient((_, _) => Task.FromResult(NotAdmitted())));
        CellLine[] lines = [.. ContentionLines(sessions).Where(line => written || !line.Message.Contains("versioned replaces", StringComparison.Ordinal))];

        RowResult result = FragmentsObserver.Contention(steps, FragmentsWorkloads.WithWrites(record, steps, await FragmentsObserverTests.CaptureAsync(lines)));

        Assert.Equal("not proved: O2's 1-task latency sample holds 0 of the 30 declared (6 x 5): 30 of 30 answered 403 client_not_admitted", result.Message);
    }

    [Fact]
    public async Task O2s_short_sample_counts_each_kind_of_answer_the_topologys_calls_met()
    {
        // Mutation: counting both topologies' calls together in FragmentsObserver.Contention, or grouping by the status
        // alone, fails this test. The 1-task calls all answer 200 here; the 2-task ones do not.
        int sent = 0;
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync(raw: new TracedClient((_, _) => Interlocked.Increment(ref sent) switch
        {
            <= 30 => Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)),
            <= 50 => Task.FromResult(NotAdmitted()),
            <= 55 => Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.Forbidden)),
            <= 57 => throw new HttpRequestException("the tunnel closed"),
            _ => Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)),
        }));

        RowResult result = FragmentsObserver.Contention(steps, FragmentsWorkloads.WithWrites(record, steps, await FragmentsObserverTests.CaptureAsync(ContentionLines(sessions))));

        Assert.Equal(
            "O2's 2-task latency sample holds 3 of the 30 declared (6 x 5): 20 of 30 answered 403 client_not_admitted, 5 of 30 answered 403, 3 of 30 answered 200, 2 of 30 met HttpRequestException",
            result.Reason);
    }

    [Fact]
    public async Task O2_with_no_write_lines_is_not_proved()
    {
        // Mutation: making WithWrites answer one WriteCount per timed call when the lines hold none passes the observer
        // here, where the cell recorded no write, and fails this test.
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync();
        CellLine[] requests = [.. ContentionLines(sessions).Where(line => !line.Message.Contains("versioned replaces", StringComparison.Ordinal))];

        RowResult result = FragmentsObserver.Contention(steps, FragmentsWorkloads.WithWrites(record, steps, await FragmentsObserverTests.CaptureAsync(requests)));

        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("per-write counts", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task O2_puts_the_service_back_when_a_sign_in_throws()
    {
        // Mutation: Restoring.RunAsync rethrowing before its restore leaves the last command a scale to 1 and fails this test.
        TimeoutException failure = new("the provider's page did not load");
        ManualClock clock = new(Start);
        Sessions sessions = new(clock) { Fail = name => name == "o2-t1-session-2" ? failure : null };
        CellAnswers cell = Aws();
        RecordedRunner aws = cell.Runner();
        FragmentsWorkloads workloads = new(FragmentsObserverTests.Cell, aws, sessions) { Clock = clock, Delay = Moves(clock) };

        await Assert.ThrowsAsync<TimeoutException>(() => workloads.ContentionAsync(Fragments, Ct));

        Assert.Equal([1, 3], cell.ScaledTo);
        Assert.Equal(ScaleTo(3), aws.Calls[^2].Arguments);
    }

    private static async Task<(CapacitySample Sample, IReadOnlyList<Step> Steps, DateTimeOffset Until, RecordedRunner Aws)> CapacityAsync(DateTimeOffset start)
    {
        ManualClock clock = new(start);
        Sessions sessions = new(clock);
        DateTimeOffset first = FragmentsWorkloads.Minute(start).AddMinutes(2);
        List<CapacityPeriod> periods = [new(first.AddMinutes(-1), 0), new(first, 9), new(first.AddMinutes(1), 6), new(first.AddMinutes(2), 0)];
        RecordedRunner aws = Aws(periods).Runner();
        FragmentsWorkloads workloads = new(FragmentsObserverTests.Cell, aws, sessions) { Clock = clock, Delay = Moves(clock) };
        (CapacitySample sample, IReadOnlyList<Step> steps, DateTimeOffset until) =
            await workloads.CapacityAsync(new FragmentsReaders(FragmentsObserverTests.Cell, aws), "isolated-table", Ct);
        return (sample, steps, until, aws);
    }

    /// <summary>Each sign-in's lines as a two-task cell writes them: its first request on no session yet, then the session's on both tasks.</summary>
    private static CellLine[] CapacityLines(IReadOnlyList<Step> steps, Func<int, string>? sessionRef = null) =>
        [.. steps.SelectMany((step, i) => new[]
        {
            FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, step.At, FragmentsObserverTests.RequestLine(step)),
            FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, step.At, FragmentsObserverTests.RequestLine(step, sessionRef: (sessionRef ?? Named)(i))),
            FragmentsObserverTests.Line(FragmentsObserverTests.TaskB, step.At, FragmentsObserverTests.RequestLine(step, sessionRef: (sessionRef ?? Named)(i))),
        })];

    private static string Named(int signIn) => $"s{signIn + 1:D2}";

    [Fact]
    public async Task A_steps_session_is_the_one_all_its_lines_agree_on_and_none_when_two_differ()
    {
        // Mutation: taking the first reference of a step's lines in FragmentsLines.SessionsOf, whatever the others carry,
        // names a session for both disagreeing steps and fails the first two assertions.
        Step step = new("sign-in", ClientTrace.Fresh().TraceId, Start, 302) { Route = "bff" };
        CellLine On(string task, string? session) => FragmentsObserverTests.Line(task, step.At, FragmentsObserverTests.RequestLine(step, sessionRef: session));

        Assert.Empty(FragmentsLines.SessionsOf([step], await FragmentsObserverTests.CaptureAsync(On(FragmentsObserverTests.TaskA, "one"), On(FragmentsObserverTests.TaskB, "two"))));
        Assert.Empty(FragmentsLines.SessionsOf([step], await FragmentsObserverTests.CaptureAsync(On(FragmentsObserverTests.TaskA, "one"), On(FragmentsObserverTests.TaskA, "two"))));
        Assert.Equal(["one"], FragmentsLines.SessionsOf([step], await FragmentsObserverTests.CaptureAsync(
            On(FragmentsObserverTests.TaskA, null), On(FragmentsObserverTests.TaskA, "one"), On(FragmentsObserverTests.TaskB, "one"))));
    }

    [Fact]
    public async Task O4_starts_on_a_minute_after_a_whole_quiet_one_and_reads_the_periods_from_control_to_control()
    {
        // Mutation: starting the workload at the next minute (AddMinutes(1) in FragmentsWorkloads.CapacityAsync) puts the
        // control minute before the drive began and fails the first assertion.
        (CapacitySample sample, IReadOnlyList<Step> steps, DateTimeOffset until, RecordedRunner aws) = await CapacityAsync(Start);

        Assert.True(FragmentsWorkloads.Minute(sample.Start).AddMinutes(-1) >= Start, "the control minute began before the drive");
        Assert.Equal(FragmentsWorkloads.SignIns, sample.Operations);
        Assert.Equal(FragmentsWorkloads.Minute(sample.Stop).AddMinutes(2), until);
        string[] read = Assert.Single(aws.Calls, call => call.Arguments is ["cloudwatch", ..]).Arguments;
        Assert.Equal(["cloudwatch", "get-metric-statistics", "--namespace", "AWS/DynamoDB", "--metric-name", "ConsumedWriteCapacityUnits",
            "--dimensions", "Name=TableName,Value=isolated-table",
            "--start-time", FragmentsWorkloads.Minute(sample.Start).AddMinutes(-1).UtcDateTime.ToString("o", CultureInfo.InvariantCulture),
            "--end-time", until.UtcDateTime.ToString("o", CultureInfo.InvariantCulture), "--period", "60", "--statistics", "Sum",
            "--output", "json", "--region", FragmentsObserverTests.Cell.Region], read);

        CapacitySample isolated = FragmentsWorkloads.Isolated(sample, steps, await FragmentsObserverTests.CaptureAsync(CapacityLines(steps)));
        RowResult result = FragmentsObserver.Size(new RecordSize(new ItemSize(369, 300), isolated));
        Assert.True(result.Verdict == Verdict.Passed, result.Message);
        Assert.Empty(isolated.OtherWriters!);
        Assert.Empty(isolated.OverlappingWorkloads!);
    }

    [Fact]
    public async Task O4s_isolation_names_a_request_and_a_session_the_workload_did_not_make()
    {
        // Mutation: dropping the window's lower bound from FragmentsLines.Foreign counts the line two minutes before the
        // workload and fails the last OverlappingWorkloads assertion; dropping OtherSessions' own-session filter, or reading
        // a sign-in's session only when its lines are on one task, fails the OtherWriters assertions; dropping Foreign's
        // health filter names the load balancer's checks and fails both OverlappingWorkloads assertions (#1931).
        (CapacitySample sample, IReadOnlyList<Step> steps, _, _) = await CapacityAsync(Start);
        Step stray = new("someone", ClientTrace.Fresh().TraceId, sample.Start.AddSeconds(5), 200);
        Step before = new("control", ClientTrace.Fresh().TraceId, FragmentsWorkloads.Minute(sample.Start).AddMinutes(-2), 200);
        Step[] checks = [.. new[] { 1, 6, 11 }.Select(second => new Step("health", ClientTrace.Fresh().TraceId, sample.Start.AddSeconds(second), 200))];
        CellLine[] own =
        [
            .. CapacityLines(steps),
            .. checks.Select((check, i) => FragmentsObserverTests.Line(i % 2 == 0 ? FragmentsObserverTests.TaskA : FragmentsObserverTests.TaskB, check.At, FragmentsObserverTests.RequestLine(check, "health"))),
        ];
        CapacitySample alone = FragmentsWorkloads.Isolated(sample, steps, await FragmentsObserverTests.CaptureAsync(own));
        Assert.Empty(alone.OtherWriters!);
        Assert.Empty(alone.OverlappingWorkloads!);

        CellLine[] lines =
        [
            .. own,
            FragmentsObserverTests.Line(FragmentsObserverTests.TaskB, stray.At, FragmentsObserverTests.RequestLine(stray, "api", "other")),
            FragmentsObserverTests.Line(FragmentsObserverTests.TaskB, before.At, FragmentsObserverTests.RequestLine(before, "asset")),
        ];

        CapacitySample isolated = FragmentsWorkloads.Isolated(sample, steps, await FragmentsObserverTests.CaptureAsync(lines));

        Assert.Equal(["session other"], isolated.OtherWriters);
        Assert.Equal([$"trace {stray.TraceId} route api on {FragmentsObserverTests.TaskB}"], isolated.OverlappingWorkloads);
        Assert.Equal(Verdict.NotProved, FragmentsObserver.Size(new RecordSize(new ItemSize(369, 300), isolated)).Verdict);
    }

    /// <summary>
    /// <paramref name="driven"/> through the run over <paramref name="lines"/>, its record filled in by
    /// <paramref name="fill"/>: the record its judge was given, and the one the row's file holds.
    /// </summary>
    private static async Task<(T Judged, T Written)> RunAsync<T>(string row, Driven<T> driven, Func<Driven<T>, GatewayCapture, T> fill, CellLine[] lines)
        where T : class
    {
        string directory = Directory.CreateTempSubdirectory("spa-e2e-workloads-").FullName;
        try
        {
            Step control = new("control", ClientTrace.Fresh().TraceId, Start, 200) { Expect = 200, Route = "health" };
            CellLine placed = FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, control.At, FragmentsObserverTests.RequestLine(control, "health"));
            RecordedRunner runner = new CellAnswers().WithLines([placed, .. lines]).Runner(_ => new CommandResult(0, ""));
            T? judged = null;
            await new FragmentsRun(new FragmentsEvidence(directory, runner), new ContinuityLog(FragmentsObserverTests.Cell, runner)) { Delivery = TimeSpan.Zero }
                .RowAsync(row, control, (_, _) => Task.FromResult(driven),
                    (d, _) =>
                    {
                        judged = d.Record;
                        return RowResult.Passed("", []);
                    },
                    Ct, fill);
            FragmentsRowEvidence evidence = JsonSerializer.Deserialize<FragmentsRowEvidence>(await File.ReadAllTextAsync(Path.Combine(directory, row + ".json"), Ct))!;
            return (judged!, Assert.Single(evidence.Runs).Record.Deserialize<T>()!);
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public async Task O2s_file_holds_the_writes_and_the_callbacks_tasks_its_judge_saw()
    {
        // Mutation: recording the attempt before the fill-in step in FragmentsRun.RowAsync, as before #1938, writes null for each.
        (RefreshContention record, IReadOnlyList<Step> steps, Sessions sessions, _, _) = await ContentionAsync();

        (RefreshContention judged, RefreshContention written) = await RunAsync(FragmentsBounds.O2,
            new Driven<RefreshContention>(new FragmentsContext(6, [], []), steps, record),
            (d, c) => FragmentsWorkloads.WithWrites(d.Record, d.Steps, c),
            ContentionLines(sessions));

        foreach (RefreshContention seen in new[] { judged, written })
        {
            Assert.All(seen.Topologies, sample => Assert.Equal(FragmentsWorkloads.Repetitions * FragmentsObserver.DueSets, sample.Writes!.Count));
            Assert.Equal([FragmentsObserverTests.TaskA, FragmentsObserverTests.TaskB], seen.Callbacks!.TasksWrote);
            Assert.Equal([1, 2], seen.Callbacks.AttemptsPerWrite);
        }
    }

    [Fact]
    public async Task O4s_file_holds_the_isolation_its_judge_saw()
    {
        // Mutation: recording the attempt before the fill-in step in FragmentsRun.RowAsync, as before #1938, writes null for both.
        (CapacitySample sample, IReadOnlyList<Step> steps, _, _) = await CapacityAsync(Start);
        Step stray = new("someone", ClientTrace.Fresh().TraceId, sample.Start.AddSeconds(5), 200);

        (RecordSize judged, RecordSize written) = await RunAsync(FragmentsBounds.O4,
            new Driven<RecordSize>(new FragmentsContext(6, [], []), steps, new RecordSize(null, sample)),
            (d, c) => FragmentsWorkloads.Measured(d.Record, d.Steps, c),
            [.. CapacityLines(steps), FragmentsObserverTests.Line(FragmentsObserverTests.TaskB, stray.At, FragmentsObserverTests.RequestLine(stray, "api", "other"))]);

        foreach (RecordSize seen in new[] { judged, written })
        {
            Assert.Equal(["session other"], seen.Capacity!.OtherWriters);
            Assert.Equal([$"trace {stray.TraceId} route api on {FragmentsObserverTests.TaskB}"], seen.Capacity.OverlappingWorkloads);
        }
    }

    private const string SizeTable = "isolated-table";

    /// <summary>The session key of the workload's sign-in <paramref name="signIn"/>, whose <c>session_ref</c> its lines carry.</summary>
    private static string OwnKey(int signIn) => $"o4-own-{signIn}";

    /// <summary>A session item as the store writes one, keyed by the session key's SHA-256 in lowercase hex (DynamoDbSessionTable.HashOf), with a ticket of <paramref name="ticket"/> bytes.</summary>
    private static SessionItem Stored(string sessionKey, int ticket) =>
        new(Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(sessionKey)))) { Attributes = new Dictionary<string, object> { ["ticket"] = new byte[ticket] } };

    /// <summary>O4 as the drive records it over a table of <paramref name="items"/>, measured from its sign-ins' lines.</summary>
    private static async Task<RecordSize> MeasuredAsync(params SessionItem[] items)
    {
        (CapacitySample sample, IReadOnlyList<Step> steps, _, _) = await CapacityAsync(Start);
        FragmentsReaders readers = new(FragmentsObserverTests.Cell, new CellAnswers().WithSessionItems(items).Runner());
        RecordSize driven = new(null, sample) { Scanned = await readers.ItemSizesAsync(SizeTable, "ticket", Ct) };
        return FragmentsWorkloads.Measured(driven, steps, await FragmentsObserverTests.CaptureAsync(CapacityLines(steps, i => SessionRef.Of(OwnKey(i)))));
    }

    [Fact]
    public async Task O4_measures_the_largest_of_its_own_sessions_and_not_a_larger_one_of_another_workload()
    {
        // Mutation: choosing from every scanned item in FragmentsWorkloads.Measured, as before #1931, records the other
        // workload's 4,000-byte ticket; choosing the smallest of its own records 300. Each fails this test.
        RecordSize record = await MeasuredAsync(Stored("an-earlier-row", 4000), Stored(OwnKey(0), 300), Stored(OwnKey(1), 320), Stored(OwnKey(2), 310));

        // pk 2 + 64, ticket 6 + 320: 392.
        Assert.Equal(new ItemSize(392, 320), record.Size);
        RowResult result = FragmentsObserver.Size(record);
        Assert.True(result.Verdict == Verdict.Passed, result.Message);
    }

    [Fact]
    public async Task O4_with_no_item_of_its_own_sessions_is_not_proved_and_names_the_missing_size()
    {
        // Mutation: falling back to the table's largest item in FragmentsWorkloads.Measured passes the row.
        RecordSize record = await MeasuredAsync(Stored("an-earlier-row", 4000));

        Assert.Null(record.Size);
        RowResult result = FragmentsObserver.Size(record);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("no stored-item or serialized-payload size", result.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task O4s_record_holds_a_keys_reference_and_no_more_of_it()
    {
        // Mutation: keeping one character more of the key, or the whole of it, in FragmentsReaders.RefOf fails the
        // DoesNotContain; dropping RefOf's length check records the 12-character key whole and fails the last assertion.
        SessionItem item = Stored(OwnKey(0), 300);

        string recorded = FragmentsObserver.Recorded(await MeasuredAsync(item)).GetRawText();

        Assert.Contains(item.Pk[..12], recorded, StringComparison.Ordinal);
        Assert.DoesNotContain(item.Pk[..13], recorded, StringComparison.Ordinal);
        InvalidOperationException refused = await Assert.ThrowsAsync<InvalidOperationException>(() => MeasuredAsync(new SessionItem("0123456789ab") { Attributes = item.Attributes }));
        Assert.DoesNotContain("0123456789ab", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void The_write_lines_are_read_in_the_wording_the_identity_project_writes()
    {
        // Mutation: changing FragmentsLines' patterns to "after {N} replaces" fails the parses below; a change to any of
        // the three LoggerMessages' wording fails the source checks, as does another writer name in either
        // FragmentsLines.Fallback or FragmentsLines.Chain.
        string source = Joined(File.ReadAllText(Path.Combine(FixtureFiles.RepositoryRoot, "src", "Platform.Identity", "AccessTokenSource.cs")));
        string events = Joined(File.ReadAllText(Path.Combine(FixtureFiles.RepositoryRoot, "src", "Platform.Identity", "FragmentEvents.cs")));
        string fragmentRefresh = FragmentsLines.RefreshWritePrefix + "{AppId}, fragment {FragmentId}, session {SessionRef}: ended {Outcome} after {StoreAttempts} versioned replaces.";
        string refresh = FragmentsLines.RefreshWritePrefix + "{AppId}, session {SessionRef}: ended {Outcome} after {StoreAttempts} versioned replaces.";
        string fragmentWrite = FragmentsLines.FragmentWritePrefix + "{AppId}, fragment {FragmentId}, session {SessionRef}: the {Writer} write ended {Outcome} after {StoreAttempts} versioned replaces.";
        Assert.Contains("\"" + fragmentRefresh + "\"", source, StringComparison.Ordinal);
        Assert.Contains("\"" + refresh + "\"", source, StringComparison.Ordinal);
        Assert.Contains("\"" + fragmentWrite + "\"", events, StringComparison.Ordinal);
        Assert.Contains($"const string Fallback = \"{FragmentsLines.Fallback}\";", events, StringComparison.Ordinal);
        Assert.Contains($"const string Chain = \"{FragmentsLines.Chain}\";", events, StringComparison.Ordinal);
        Assert.Contains($"LogWrite(refresh, \"{FragmentsLines.Exhausted}\", attempts)", source, StringComparison.Ordinal);
        Assert.Contains($"MergeOutcome.Exhausted => \"{FragmentsLines.Exhausted}\"", events, StringComparison.Ordinal);
        Assert.Contains($"LogWrite(refresh, \"{FragmentsLines.Written}\", attempts)", source, StringComparison.Ordinal);

        // Each template rendered as the gateway writes it, then read back by FragmentsLines.
        Assert.Equal(new WriteCount(3, 3, true), FragmentsLines.RefreshWrite(Rendered(fragmentRefresh, FragmentsLines.Exhausted)));
        Assert.Equal(new WriteCount(2, 1, false), FragmentsLines.RefreshWrite(Rendered(refresh, FragmentsLines.Written, attempts: 2)));
        Assert.Equal(("fallback", "exhausted", 3), FragmentsLines.FragmentWrite(Rendered(fragmentWrite, FragmentsLines.Exhausted)));
        Assert.Equal(("fallback", "written", 2), FragmentsLines.FragmentWrite(Rendered(fragmentWrite, FragmentsLines.Written, attempts: 2)));
    }

    /// <summary>A gateway line whose <c>msg</c> is <paramref name="template"/> with its placeholders filled, as the logger fills them.</summary>
    private static GatewayEvent Rendered(string template, string outcome, int attempts = 3)
    {
        Dictionary<string, string> values = new(StringComparer.Ordinal)
        {
            ["AppId"] = "shell",
            ["FragmentId"] = "orders",
            ["SessionRef"] = "s01",
            ["Writer"] = "fallback",
            ["Outcome"] = outcome,
            ["StoreAttempts"] = attempts.ToString(CultureInfo.InvariantCulture),
        };
        string msg = Placeholder().Replace(template, match => values[match.Groups["name"].Value]);
        using JsonDocument line = JsonDocument.Parse(new JsonObject { ["msg"] = msg, ["session_ref"] = "s01" }.ToJsonString());
        return new GatewayEvent("gateway/gateway/" + FragmentsObserverTests.TaskA, FragmentsObserverTests.TaskA, Start, Start, line.RootElement.Clone());
    }

    [GeneratedRegex(@"\{(?<name>[A-Za-z]+)\}", RegexOptions.None, RegexTimeout.Milliseconds)]
    private static partial Regex Placeholder();

    /// <summary>The drive's delay as the clock's move: nothing waits, and the clock says the wait passed.</summary>
    private static Func<TimeSpan, CancellationToken, Task> Moves(ManualClock clock) => (by, _) =>
    {
        if (by > TimeSpan.Zero)
        {
            clock.Advance(by);
        }

        return Task.CompletedTask;
    };

    /// <summary>A C# source with each <c>"…" + "…"</c> joined, as the compiler joins it.</summary>
    private static string Joined(string source) => Concatenation().Replace(source, "");

    [GeneratedRegex("\"\\s*\\+\\s*\"", RegexOptions.None, RegexTimeout.Milliseconds)]
    private static partial Regex Concatenation();
}
