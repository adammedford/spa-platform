using System.Text.Json.Nodes;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;
using Platform.Abstractions;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// The fragments observer's rules (#1005), one at a time: each row's recording that satisfies it
/// passes, and one recording per rule reports failed or not proved, never passed. The rows that read
/// the AWS CLI read it from a <see cref="RecordedRunner"/>, so no test here needs AWS credentials.
/// Each test names in its body the mutation of the observer that turns it red.
/// </summary>
public sealed class FragmentsObserverTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    internal static Cell Cell => Cell.Parse(File.ReadAllText(Path.Combine(FixtureFiles.RepositoryRoot, "contracts", "infra-outputs.example.json")));

    internal const string TaskA = "1a2b3c4d5e6f40718293a4b5c6d7e8f9";
    internal const string TaskB = "9f8e7d6c5b4a43210fedcba987654321";

    internal static readonly IReadOnlyList<string> Agents = ["chromium 131", "firefox 133", "webkit 26.0"];

    private static void AssertNotPassed(RowResult result, string reason)
    {
        Assert.NotEqual(Verdict.Passed, result.Verdict);
        Assert.Contains(reason, result.Reason, StringComparison.Ordinal);
        Assert.StartsWith(result.Verdict == Verdict.Failed ? "failed: " : "not proved: ", result.Message, StringComparison.Ordinal);
    }

    // ---- O1, redirects and the cap (record) ----

    private static IReadOnlyList<Redirect> Redirects(int count) => [.. Enumerable.Range(0, count).Select(i => new Redirect(302, $"/hop/{i}"))];

    /// <summary>The Fetch standard's limit, 20 redirects followed (https://fetch.spec.whatwg.org/#http-redirect-fetch): what a scripted engine keeps to. The observer judges by each engine's probe instead (#1933).</summary>
    internal const int FetchRedirectLimit = 20;

    /// <summary>
    /// A run per N as TestIdp's 4 + 3N would give it, split at no page; at N = 6 (22) the browser follows
    /// 20 and stops short of returnUrl.
    /// </summary>
    internal static RedirectRecord GoodRedirects() => new([.. FragmentsObserver.Engines.Select(engine => new EngineRedirects(engine, "131.0", [.. Enumerable.Range(0, FragmentsObserver.MaxN + 1).Select(n => new RedirectRun(
        n,
        [Redirects(Math.Min(4 + (3 * n), FetchRedirectLimit))],
        [Redirects(2), Redirects(2 + (3 * n))],
        [.. Enumerable.Range(0, n).Select(_ => (IReadOnlyList<IReadOnlyList<Redirect>>)[Redirects(3)])],
        4 + (3 * n) <= FetchRedirectLimit))], new BoundaryProbe(20, 21)))]);

    private static RedirectRecord WithRun(RedirectRecord record, string engine, int n, Func<RedirectRun, RedirectRun> change) =>
        new([.. record.Engines.Select(each => each.Engine != engine ? each : each with { Runs = [.. each.Runs.Select(run => run.N == n ? change(run) : run)] })]);

    [Fact]
    public void O1_a_complete_record_passes_with_the_cap_the_engines_share()
    {
        // Mutation: making FragmentsObserver.Redirects take the smallest completing N (completing.Min()) fails this test.
        RowResult result = FragmentsObserver.Redirects(GoodRedirects());

        Assert.Equal(Verdict.Passed, result.Verdict);
        Assert.Contains("cap: N=5", string.Join('\n', result.Observations), StringComparison.Ordinal);
        Assert.Contains("margin 0, a policy choice", string.Join('\n', result.Observations), StringComparison.Ordinal);
    }

    private static RedirectRecord WithProbe(RedirectRecord record, string engine, BoundaryProbe? probe) =>
        new([.. record.Engines.Select(each => each.Engine == engine ? each with { Probe = probe } : each)]);

    /// <summary>The good record with one engine's uninterrupted run at N = 6, and the probe it is judged against.</summary>
    private static RedirectRecord AtSix(string engine, int length, bool reached, BoundaryProbe? probe) =>
        WithProbe(WithRun(GoodRedirects(), engine, 6, run => run with { Uninterrupted = [Redirects(length)], ReachedReturnUrl = reached }), engine, probe);

    [Fact]
    public void O1_a_run_as_long_as_the_engines_probe_stopped_at_passes_when_its_navigation_did_not_finish()
    {
        // Firefox at N = 6 on the cell: 21 redirects received, the 21st not followed (#1011 row 1).
        // Mutation: judging a run against the Fetch standard's 20, as before #1933, or against the probe's Followed fails
        // this test.
        RowResult result = FragmentsObserver.Redirects(AtSix("firefox", 21, reached: false, new BoundaryProbe(20, 21)));

        Assert.True(result.Verdict == Verdict.Passed, result.Message);
        Assert.Contains("the cap is 5", result.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("firefox", 22, 20, 21, false)]
    [InlineData("firefox", 22, 20, 21, true)]
    [InlineData("chromium", 21, 19, 20, false)]
    public void O1_a_run_longer_than_the_engines_probe_stopped_at_fails(string engine, int length, int followed, int stoppedAt, bool reached)
    {
        // Mutation: deleting the StoppedAt check in FragmentsObserver.Redirects passes the two runs that did not reach
        // returnUrl; judging every engine by the longest probe passes Chromium's 21.
        RowResult result = FragmentsObserver.Redirects(AtSix(engine, length, reached, new BoundaryProbe(followed, stoppedAt)));

        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, $"{engine} at N=6 recorded a redirect run of {length}, longer than the {stoppedAt} at which its own probe stopped");
    }

    [Fact]
    public void O1_an_interactive_run_or_a_hop_longer_than_the_probe_stopped_at_fails()
    {
        // Mutation: taking the longest of the uninterrupted runs alone in FragmentsObserver.Redirects passes both.
        AssertNotPassed(FragmentsObserver.Redirects(WithRun(GoodRedirects(), "firefox", 6, run => run with { Interactive = [Redirects(22)] })), "redirect run of 22");
        AssertNotPassed(FragmentsObserver.Redirects(WithRun(GoodRedirects(), "firefox", 1, run => run with { Hops = [[Redirects(22)]] })), "redirect run of 22");
    }

    [Fact]
    public void O1_an_uninterrupted_run_as_long_as_the_probe_stopped_at_that_reached_returnUrl_fails()
    {
        // Mutation: deleting the reached check in FragmentsObserver.Redirects passes this record, and caps O1 at 6.
        RowResult result = FragmentsObserver.Redirects(AtSix("firefox", 21, reached: true, new BoundaryProbe(20, 21)));

        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, "firefox at N=6 reached returnUrl over a redirect run of 21, the length at which its own probe stopped");
    }

    [Theory]
    [InlineData(19, 5, false, true)]
    [InlineData(19, 4, false, false)]
    [InlineData(19, 0, false, false)]
    [InlineData(18, 5, false, false)]
    [InlineData(19, 5, true, false)]
    [InlineData(19, 7, false, false)]
    public void O1_a_navigation_stopped_at_the_engines_limit_may_record_one_hop_fewer_than_N_and_no_other_may(int length, int hops, bool reached, bool passes)
    {
        // Chromium at N = 6 on the cell: 19 redirects followed, the last the sixth step, so five hops (#1011 row 1, E1-rerun).
        // Mutation: requiring N hops of every run in FragmentsObserver.Redirects, as before #1933, fails the first case;
        // letting any number of hops be missing passes the second and third, a sign-in that looped to the limit among them;
        // dropping the length, the reached or the "fewer" condition passes the fourth, fifth or sixth.
        IReadOnlyList<IReadOnlyList<Redirect>>[] recorded = [.. Enumerable.Range(0, hops).Select(_ => (IReadOnlyList<IReadOnlyList<Redirect>>)[Redirects(3)])];
        RowResult result = FragmentsObserver.Redirects(WithRun(AtSix("chromium", length, reached, new BoundaryProbe(19, 20)), "chromium", 6, run => run with { Hops = recorded }));

        Assert.True(result.Verdict == (passes ? Verdict.Passed : Verdict.NotProved), result.Message);
        if (!passes)
        {
            AssertNotPassed(result, $"chromium at N=6 records {hops} hop counts of 6");
        }
    }

    [Theory]
    [InlineData(20)]
    [InlineData(21)]
    [InlineData(30)]
    public void O1_an_engine_with_no_probe_is_not_proved_whatever_the_length_of_its_runs(int length)
    {
        // Mutation: judging an engine that has no probe against 20 fails the two longer records.
        RowResult result = FragmentsObserver.Redirects(AtSix("firefox", length, reached: false, probe: null));

        Assert.Equal(Verdict.NotProved, result.Verdict);
        AssertNotPassed(result, "firefox has no boundary probe");
    }

    [Fact]
    public void O1_with_no_N_completing_in_every_engine_sets_no_cap()
    {
        // Mutation: removing the `completing.Length == 0` return from FragmentsObserver.Redirects throws on Max of nothing.
        RedirectRecord none = new([.. GoodRedirects().Engines.Select(e => e.Engine != "webkit" ? e : e with { Runs = [.. e.Runs.Select(run => run with { ReachedReturnUrl = false })] })]);

        AssertNotPassed(FragmentsObserver.Redirects(none), "no N from 0 to 6 completed in every engine");
    }

    [Theory]
    [InlineData("firefox has no run at N=3")]
    [InlineData("records 1 hop counts of 2")]
    [InlineData("webkit has no version")]
    [InlineData("chromium has no boundary probe")]
    [InlineData("has no interactive run")]
    [InlineData("has no terminal navigation")]
    public void O1_a_missing_N_hop_count_version_probe_or_run_is_not_proved(string reason)
    {
        // Mutation: returning Passed past the missing list (dropping its `missing.Count > 0` return) fails every case.
        RedirectRecord good = GoodRedirects();
        RedirectRecord broken = reason switch
        {
            "firefox has no run at N=3" => new([.. good.Engines.Select(e => e.Engine == "firefox" ? e with { Runs = [.. e.Runs.Where(run => run.N != 3)] } : e)]),
            "records 1 hop counts of 2" => WithRun(good, "chromium", 2, run => run with { Hops = [run.Hops![0]] }),
            "webkit has no version" => new([.. good.Engines.Select(e => e.Engine == "webkit" ? e with { Version = "" } : e)]),
            "chromium has no boundary probe" => new([.. good.Engines.Select(e => e.Engine == "chromium" ? e with { Probe = null } : e)]),
            "has no interactive run" => WithRun(good, "webkit", 1, run => run with { Interactive = null }),
            _ => WithRun(good, "webkit", 4, run => run with { ReachedReturnUrl = null }),
        };

        AssertNotPassed(FragmentsObserver.Redirects(broken), reason);
        Assert.Equal(Verdict.NotProved, FragmentsObserver.Redirects(broken).Verdict);
    }

    [Fact]
    public void O1_a_redirect_recorded_with_its_query_fails()
    {
        // Mutation: dropping '?' from the IndexOfAny set in FragmentsObserver.Redirects passes this row.
        RowResult result = FragmentsObserver.Redirects(WithRun(GoodRedirects(), "chromium", 0, run => run with { Uninterrupted = [[new Redirect(302, "/oauth2/authorize?client_id=x")]] }));

        AssertNotPassed(result, "with its query or fragment");
    }

    // ---- O2, refresh latency and write contention (record) ----

    /// <summary>A callback record that holds every write its workload started, two at least: its first write is the chain's, and each other one a fallback's.</summary>
    private static CallbackOverlap Overlap(IReadOnlyList<string> tasks, IReadOnlyList<int> attempts, int outerGets, double restSeconds)
    {
        int fallbacks = attempts.Count - 1;
        return new CallbackOverlap(tasks, attempts, outerGets, restSeconds) { FallbacksStarted = fallbacks, FallbackWrites = fallbacks, ChainCallbacks = 1, ChainWrites = 1 };
    }

    internal static RefreshContention GoodContention() => new(
        [
            new LatencySample(1, 6, 10, 3, [.. Enumerable.Range(1, 30).Select(i => (double)(i * 100))], [new WriteCount(1, 0, false), new WriteCount(2, 1, false)]),
            new LatencySample(2, 6, 10, 3, [.. Enumerable.Range(1, 30).Select(i => (double)(i * 120))], [new WriteCount(2, 1, false), new WriteCount(3, 2, false)]),
        ],
        Overlap([TaskA, TaskB], [1, 2, 2], 1, 3));

    [Fact]
    public void O2_a_complete_record_passes_confirming_the_gates_and_setting_MergeBudget()
    {
        // Mutation: changing MergeBudget's `attempts.Max() + 1` to `attempts.Max()` reads 3 and fails this test.
        RowResult result = FragmentsObserver.Contention([], GoodContention() with { Callbacks = Overlap([TaskA, TaskB], [1, 3, 2], 0, 1) });

        Assert.Equal(Verdict.Passed, result.Verdict);
        Assert.Contains("the gates and leases are confirmed; MergeBudget 4", result.Reason, StringComparison.Ordinal);
        Assert.Contains("p95 2900 ms over 30", string.Join('\n', result.Observations), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("no 2-task topology")]
    [InlineData("has no per-write counts")]
    [InlineData("latency sample holds 29 of the 30")]
    [InlineData("wrote on 1 task(s), not two")]
    [InlineData("no overlapping callbacks")]
    public void O2_a_missing_topology_counts_sample_or_cross_task_write_is_not_proved(string reason)
    {
        // Mutation: weakening the `wrote.Distinct(...).Count() < 2` return passes the "wrote on 1 task(s)" case, and
        // weakening the topology, per-write or sample return passes its case (M6, M51 to M53 of the Task commit).
        RefreshContention good = GoodContention();
        RefreshContention broken = reason switch
        {
            "no 2-task topology" => good with { Topologies = [good.Topologies[0]] },
            "has no per-write counts" => good with { Topologies = [good.Topologies[0] with { Writes = [] }, good.Topologies[1]] },
            "latency sample holds 29 of the 30" => good with { Topologies = [good.Topologies[0], good.Topologies[1] with { LatenciesMs = [.. good.Topologies[1].LatenciesMs!.Skip(1)] }] },
            "wrote on 1 task(s), not two" => good with { Callbacks = good.Callbacks! with { TasksWrote = [TaskA, TaskA] } },
            _ => good with { Callbacks = null },
        };

        RowResult result = FragmentsObserver.Contention([], broken);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        AssertNotPassed(result, reason);
    }

    [Fact]
    public void O2_a_callback_bound_past_the_limit_requires_revision_but_confirms_the_refresh_gates()
    {
        // Mutation: deciding confirmation from all flags lets the callback bound veto the refreshes.
        RowResult result = FragmentsObserver.Contention([], GoodContention() with { Callbacks = Overlap([TaskA, TaskB], [1, 4], 1, 3) });

        Assert.Contains("1 flag(s); the gates and leases are confirmed; MergeBudget 5", result.Reason, StringComparison.Ordinal);
        Assert.Contains("flag: the callback bound of 33 s cannot hold MergeBudget 5: a revision to #961 is required", result.Observations);
    }

    [Theory]
    [InlineData(1, true)]
    [InlineData(2, true)]
    [InlineData(1, false)]
    [InlineData(2, false)]
    public void O2_a_deadline_miss_or_exhausted_refresh_budget_on_either_topology_withholds_confirmation(int tasks, bool missedDeadline)
    {
        // Mutation: always confirming the gates hides either refresh failure on either topology.
        RefreshContention good = GoodContention();
        LatencySample[] samples = [.. good.Topologies];
        LatencySample sample = samples[tasks - 1];
        samples[tasks - 1] = missedDeadline
            ? sample with { LatenciesMs = [.. sample.LatenciesMs!.Take(29), 20_001] }
            : sample with { Writes = [new WriteCount(3, 3, true)] };

        RowResult result = FragmentsObserver.Contention([], good with { Topologies = samples });

        Assert.Contains("1 flag(s); the gates and leases are not confirmed; MergeBudget 3", result.Reason, StringComparison.Ordinal);
        string counts = missedDeadline ? "1 refresh(es) past the write deadline, 0 budget(s) exhausted" : "0 refresh(es) past the write deadline, 1 budget(s) exhausted";
        Assert.Contains($"flag: {tasks} task(s): {counts}", result.Observations);
    }

    [Fact]
    public void O2_a_complete_record_whose_callback_writes_all_took_one_attempt_is_not_proved()
    {
        // Mutation: removing the `attempts.Max() <= 1` return from FragmentsObserver.Contention passes this record with
        // MergeBudget 3, the placeholder, as both runs of #1011 row 12 would have.
        RowResult result = FragmentsObserver.Contention([], GoodContention() with { Callbacks = Overlap([TaskA, TaskB, TaskA], [1, 1, 1], 1, 3) });

        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.StartsWith("not proved: the overlapping callbacks met no conflict", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("MergeBudget", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void O2_one_callback_write_that_took_two_attempts_is_a_conflict_and_passes()
    {
        // Mutation: `attempts.Max() <= 2` in FragmentsObserver.Contention's conflict check fails this record.
        RowResult result = FragmentsObserver.Contention([], GoodContention() with { Callbacks = Overlap([TaskA, TaskB, TaskA], [1, 2, 1], 1, 3) });

        Assert.True(result.Verdict == Verdict.Passed, result.Message);
        Assert.Contains("MergeBudget 3", result.Reason, StringComparison.Ordinal);
        Assert.DoesNotContain("callback write(s) ended exhausted", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void O2_a_callback_write_that_ran_out_of_attempts_makes_MergeBudget_a_lower_bound()
    {
        // Mutation: deciding confirmation from all flags lets the exhausted callback veto the refreshes.
        // Removing the `flags.Add` of the exhausted callback writes from FragmentsObserver.Contention leaves
        // MergeBudget 4 standing as if measured. The second record, whose third attempt was written, carries no such flag:
        // flagging on the attempt count instead of the outcome fails it.
        RefreshContention exhausted = GoodContention() with { Callbacks = Overlap([TaskA, TaskB, TaskA], [1, 3, 3], 0, 1) with { ExhaustedWrites = 2 } };

        RowResult result = FragmentsObserver.Contention([], exhausted);

        Assert.Contains("1 flag(s); the gates and leases are confirmed; MergeBudget 4", result.Reason, StringComparison.Ordinal);
        string flag = Assert.Single(result.Observations, line => line.StartsWith("flag: ", StringComparison.Ordinal));
        Assert.Contains("2 callback write(s) ended exhausted", flag, StringComparison.Ordinal);
        Assert.Contains("MergeBudget 4 is a lower bound", flag, StringComparison.Ordinal);

        RowResult written = FragmentsObserver.Contention([], exhausted with { Callbacks = exhausted.Callbacks! with { ExhaustedWrites = 0 } });
        Assert.Contains("MergeBudget 4", written.Reason, StringComparison.Ordinal);
        Assert.DoesNotContain(written.Observations, line => line.StartsWith("flag: ", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(3, 2)]
    [InlineData(3, 4)]
    [InlineData(0, 0)]
    public void O2_a_record_whose_fallback_writes_are_not_one_for_each_fallback_started_is_not_proved(int started, int read)
    {
        // Mutation: `FallbackWrites < FallbacksStarted` in FragmentsObserver.Contention passes the surplus, `>` passes the
        // missing write, and leaving out `FallbacksStarted < 1` passes the record that counts none.
        RefreshContention good = GoodContention();

        RowResult result = FragmentsObserver.Contention([], good with { Callbacks = good.Callbacks! with { FallbacksStarted = started, FallbackWrites = read } });

        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains($"O2 started {started} fallback(s) and read {read} fallback write(s)", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("MergeBudget", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(result.Observations, line => line.Contains("MergeBudget", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData(5, 4)]
    [InlineData(5, 6)]
    [InlineData(0, 0)]
    public void O2_a_record_whose_chain_writes_are_not_one_for_each_chain_callback_sent_is_not_proved(int sent, int read)
    {
        // Mutation: `ChainWrites < ChainCallbacks` in FragmentsObserver.Contention passes the surplus, `>` passes the
        // missing write, and leaving out `ChainCallbacks < 1` passes the record that counts none.
        RefreshContention good = GoodContention();

        RowResult result = FragmentsObserver.Contention([], good with { Callbacks = good.Callbacks! with { ChainCallbacks = sent, ChainWrites = read } });

        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains($"sent {sent} chain callback(s) and read {read} chain write(s)", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("MergeBudget", result.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(result.Observations, line => line.Contains("MergeBudget", StringComparison.Ordinal));
    }

    // ---- O4, DynamoDB size and capacity (record), read through the AWS CLI ----

    private const string Table = "spa-poc-o4-sessions";

    /// <summary>
    /// A scan answer: a lease item and a session item whose sizes are, by DynamoDB's rules, pk 2 + 15,
    /// appId 5 + 4, version 7 + 2, ticket 6 + 300, format 6 + 2, flag 4 + 1, tags 4 + 3 + 2 * (1 + 3), 369 in all.
    /// </summary>
    private static SessionItem[] Scan() =>
    [
        new("lease#not-a-key") { Attributes = new Dictionary<string, object> { ["token"] = "t" } },
        new("session#abcdefg")
        {
            Attributes = new Dictionary<string, object>
            {
                ["appId"] = "app1",
                ["version"] = 12L,
                ["ticket"] = new byte[300],
                ["format"] = 2L,
                ["flag"] = true,
                ["tags"] = new object[] { "abc", "def" },
            },
        },
    ];

    private static readonly DateTimeOffset Start = new(2026, 11, 18, 2, 10, 20, TimeSpan.Zero);
    private static readonly DateTimeOffset Stop = new(2026, 11, 18, 2, 12, 40, TimeSpan.Zero);

    private static CapacityPeriod[] Datapoints(params (int Minute, double Sum)[] points) =>
        [.. points.Select(point => new CapacityPeriod(new DateTimeOffset(2026, 11, 18, 2, point.Minute, 0, TimeSpan.Zero), point.Sum))];

    private static RecordedRunner Aws(SessionItem[] scan, CapacityPeriod[] datapoints) =>
        new CellAnswers().WithSessionItems(scan).WithWriteCapacity(datapoints).Runner();

    private static async Task<RecordSize> RecordedSizeAsync(RecordedRunner runner, IReadOnlyList<string>? others = null)
    {
        FragmentsReaders readers = new(Cell, runner);
        SessionItemSize item = Assert.Single(await readers.ItemSizesAsync(Table, "ticket", Ct));
        IReadOnlyList<CapacityPeriod> periods = await readers.WriteCapacityAsync(Table, Start.AddMinutes(-2), Stop.AddMinutes(2), Ct);
        return new RecordSize(new ItemSize(item.StoredItemBytes, item.PayloadBytes), new CapacitySample("sign-ins", Start, Stop, 6, periods, others ?? [], []));
    }

    [Fact]
    public async Task O4_a_recorded_scan_and_capacity_sample_pass_with_stored_and_payload_bytes_apart()
    {
        // Mutation: counting a binary value by its base64 length in FragmentsReaders.ValueBytes (400 for 300 bytes) reads
        // 469 and 400, and fails this test.
        RecordSize record = await RecordedSizeAsync(Aws(Scan(), Datapoints((9, 0), (10, 2), (11, 3), (12, 2), (13, 0))));

        Assert.Equal(new ItemSize(369, 300), record.Size);
        RowResult result = FragmentsObserver.Size(record);
        Assert.Equal(Verdict.Passed, result.Verdict);
        Assert.Contains("stored item 369 bytes, serialized payload 300 bytes", result.Observations);
    }

    [Theory]
    [InlineData("no ConsumedWriteCapacityUnits period at 2026-11-18 02:11:00Z")]
    [InlineData("control period at 2026-11-18 02:13:00Z consumed 1 WCU")]
    [InlineData("fewer than one each")]
    [InlineData("no ConsumedWriteCapacityUnits period at 2026-11-18 02:13:00Z, a control period")]
    public async Task O4_missing_period_data_a_busy_control_or_an_undercount_withholds_the_verdict(string reason)
    {
        // Mutation: skipping the per-minute lookup (or the control check, or the WCU sum check) in FragmentsObserver.Size
        // passes the matching case; reading a control with no datapoint as quiet (dropping its `is not { } quiet`
        // return, the review's reversal of the implementer's decision 5) passes the last.
        CapacityPeriod[] points = reason switch
        {
            "no ConsumedWriteCapacityUnits period at 2026-11-18 02:11:00Z" => Datapoints((9, 0), (10, 2), (12, 4), (13, 0)),
            "control period at 2026-11-18 02:13:00Z consumed 1 WCU" => Datapoints((9, 0), (10, 2), (11, 3), (12, 2), (13, 1)),
            "fewer than one each" => Datapoints((9, 0), (10, 1), (11, 1), (12, 1), (13, 0)),
            _ => Datapoints((9, 0), (10, 2), (11, 3), (12, 2)),
        };

        RowResult result = FragmentsObserver.Size(await RecordedSizeAsync(Aws(Scan(), points)));
        Assert.Equal(Verdict.NotProved, result.Verdict);
        AssertNotPassed(result, reason);
    }

    [Fact]
    public async Task O4_a_contaminated_or_unchecked_sample_and_a_missing_size_withhold_the_verdict()
    {
        // Mutation: removing the OtherWriters/OverlappingWorkloads checks from FragmentsObserver.Size passes the first two.
        RecordSize good = await RecordedSizeAsync(Aws(Scan(), Datapoints((10, 2), (11, 3), (12, 2))));

        AssertNotPassed(FragmentsObserver.Size(good with { Capacity = good.Capacity! with { OtherWriters = ["spactl"] } }), "contaminated");
        AssertNotPassed(FragmentsObserver.Size(good with { Capacity = good.Capacity! with { OverlappingWorkloads = null } }), "isolation was not checked");
        AssertNotPassed(FragmentsObserver.Size(good with { Capacity = null }), "no capacity sample");
        Assert.Empty(await new FragmentsReaders(Cell, new CellAnswers().WithSessionItems().Runner()).ItemSizesAsync(Table, "ticket", Ct));
        AssertNotPassed(FragmentsObserver.Size(new RecordSize(null, good.Capacity)), "no stored-item or serialized-payload size");
    }

    /// <summary>The size rows' scan and capacity read, their whole argv pinned before #1700 moves them (Q12): the isolated table by name, in the cell's Region.</summary>
    [Fact]
    public async Task O4_reads_the_isolated_table_with_this_whole_scan_and_capacity_argv()
    {
        // Mutation: adding "--consistent-read" to FragmentsReaders.ItemSizesAsync's scan, or naming another table in its
        // capacity read's dimension, fails this test.
        RecordedRunner runner = Aws(Scan(), Datapoints((10, 2)));

        await RecordedSizeAsync(runner);

        Assert.All(runner.Calls, call => Assert.Equal("aws", call.Program));
        Assert.Equal(["dynamodb", "scan", "--table-name", Table, "--output", "json", "--region", "us-east-1"], runner.Calls[0].Arguments);
        Assert.Equal(
            ["cloudwatch", "get-metric-statistics", "--namespace", "AWS/DynamoDB", "--metric-name", "ConsumedWriteCapacityUnits",
             "--dimensions", $"Name=TableName,Value={Table}", "--start-time", "2026-11-18T02:08:20.0000000Z", "--end-time", "2026-11-18T02:14:40.0000000Z",
             "--period", "60", "--statistics", "Sum", "--output", "json", "--region", "us-east-1"],
            runner.Calls[1].Arguments);
    }

    [Fact]
    public void O4_a_stored_item_smaller_than_its_payload_fails()
    {
        // Mutation: removing the `stored < payload` clause from FragmentsObserver.Size passes this row.
        RowResult result = FragmentsObserver.Size(new RecordSize(new ItemSize(200, 300), null));

        Assert.Equal(Verdict.Failed, result.Verdict);
    }

    [Fact]
    public void O4_numbers_maps_and_sets_are_sized_by_dynamodbs_rules()
    {
        // Mutation: dropping the per-element byte from the "M" arm of FragmentsReaders.ValueBytes reads 6 for the map (3 + name 1 + number 2) and fails this test.
        Assert.Equal(3, FragmentsReaders.ValueBytes(System.Text.Json.JsonDocument.Parse("""{"N":"0012300"}""").RootElement));
        Assert.Equal(7, FragmentsReaders.ValueBytes(System.Text.Json.JsonDocument.Parse("""{"M":{"a":{"N":"7"}}}""").RootElement));
        Assert.Equal(6, FragmentsReaders.ValueBytes(System.Text.Json.JsonDocument.Parse("""{"SS":["abc","def"]}""").RootElement));
    }

    // ---- N, read from the live registry ----

    [Fact]
    public async Task N_is_the_count_of_fragments_the_shells_live_entry_names_and_an_absent_shell_is_refused()
    {
        // Mutation: reading `?.Count + 1 ?? 0` in FragmentsReaders.FragmentsOfAsync reads 3 and 1 and fails this test.
        JsonObject registry = new()
        {
            ["schemaVersion"] = 2,
            ["revision"] = 42,
            ["apps"] = new JsonArray(
                new JsonObject { ["appId"] = "app1", ["fragments"] = new JsonArray(new JsonObject { ["fragmentId"] = "orders" }, new JsonObject { ["fragmentId"] = "billing" }) },
                new JsonObject { ["appId"] = "app2" }),
        };
        FragmentsReaders readers = new(Cell, new CellAnswers().WithRegistry(registry).Runner());

        Assert.Equal(2, await readers.FragmentsOfAsync("app1", Ct));
        Assert.Equal(0, await readers.FragmentsOfAsync("app2", Ct));
        InvalidOperationException absent = await Assert.ThrowsAsync<InvalidOperationException>(() => readers.FragmentsOfAsync("app3", Ct));
        Assert.Contains("no entry for app3", absent.Message, StringComparison.Ordinal);
    }

    // ---- O5, import-map conformance (F-39) ----

    internal static ImportMapRecord GoodMaps() =>
        new([.. Agents.SelectMany(agent => FragmentsObserver.MapCases.Select(each => new MapCase(agent, each.Key, each.Value)))]);

    [Fact]
    public void O5_every_case_in_every_user_agent_passes_and_a_missing_or_wrong_case_does_not()
    {
        // Mutation: comparing `loaded != loads` as `loaded == loads` in FragmentsObserver.ImportMap fails the passing case;
        // returning on a missing case's continue instead of NotProved passes the missing one.
        Assert.Equal(Verdict.Passed, FragmentsObserver.ImportMap(GoodMaps(), Agents).Verdict);

        ImportMapRecord missing = new([.. GoodMaps().Cases.Where(each => !(each.UserAgent == "firefox 133" && each.Case == "sha384-admits"))]);
        AssertNotPassed(FragmentsObserver.ImportMap(missing, Agents), "the map case sha384-admits is missing for firefox 133");

        ImportMapRecord loadedWrong = new([.. GoodMaps().Cases.Select(each => each.Case == "wrong-hash-blocked" && each.UserAgent == "chromium 131" ? each with { Loaded = true } : each)]);
        RowResult wrong = FragmentsObserver.ImportMap(loadedWrong, Agents);
        Assert.Equal(Verdict.Failed, wrong.Verdict);
        AssertNotPassed(wrong, "wrong-hash-blocked loaded");
        AssertNotPassed(FragmentsObserver.ImportMap(GoodMaps(), []), "names no user agent");
    }

    // ---- O8, the fallback on one host (F-40) ----

    internal static readonly DateTimeOffset SignedIn = new(2026, 11, 10, 3, 0, 0, TimeSpan.Zero);

    internal static FallbackRecord GoodFallback() =>
        new(SignedIn, new FallbackHalf(SignedIn.AddMinutes(5), false, false), new FallbackHalf(SignedIn.AddMinutes(62), true, true));

    [Fact]
    public void O8_a_page_less_first_half_and_a_prompting_second_half_pass()
    {
        // Mutation: removing the `after.At - signedIn < ManagedLoginHour` return from FragmentsObserver.Fallback passes the early-second-half case.
        Assert.Equal(Verdict.Passed, FragmentsObserver.Fallback(GoodFallback()).Verdict);
        AssertNotPassed(FragmentsObserver.Fallback(GoodFallback() with { After = new FallbackHalf(SignedIn.AddMinutes(30), true, true) }), "inside the hour");
    }

    [Fact]
    public void O8_a_fallback_that_shows_a_page_inside_the_hour_fails()
    {
        // Mutation: removing the `if (showed)` return from FragmentsObserver.Fallback passes this row.
        RowResult result = FragmentsObserver.Fallback(GoodFallback() with { Inside = new FallbackHalf(SignedIn.AddMinutes(5), true, false) });

        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, "showed a page inside the managed-login hour");
    }

    [Fact]
    public void O8_a_missing_half_or_one_with_no_prompt_after_the_hour_does_not_pass()
    {
        // Mutation: removing the `!prompted` return from FragmentsObserver.Fallback passes the last case.
        AssertNotPassed(FragmentsObserver.Fallback(GoodFallback() with { After = null }), "second half");
        AssertNotPassed(FragmentsObserver.Fallback(GoodFallback() with { Inside = new FallbackHalf(SignedIn.AddMinutes(61), false, false) }), "not inside the hour");
        AssertNotPassed(FragmentsObserver.Fallback(GoodFallback() with { After = new FallbackHalf(SignedIn.AddMinutes(62), false, false) }), "did not prompt");
    }

    [Fact]
    public void O8_a_fragment_that_left_the_live_entry_is_not_proved_unless_the_first_half_showed_a_page()
    {
        // Mutation: removing the LeftLiveEntry return from FragmentsObserver.Fallback gives the missing second half's
        // reason; moving it above the `if (showed)` return makes the second record not proved. Each fails this test.
        FallbackRecord gone = GoodFallback() with { After = null, LeftLiveEntry = "alerts" };

        RowResult result = FragmentsObserver.Fallback(gone);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.StartsWith("not proved: alerts left the live entry during the hour", result.Message, StringComparison.Ordinal);

        Assert.Equal(Verdict.Failed, FragmentsObserver.Fallback(gone with { Inside = new FallbackHalf(SignedIn.AddMinutes(5), true, false) }).Verdict);
    }

    // ---- O9, header limits (record) ----

    internal static HeaderLimitRecord GoodHeaders() =>
        new(5, 3100, 16_000, "SomeTests.A_cited_test", 32_000, [.. Agents.Select(agent => new BrowserHeaderLimit(agent, 250_000))]);

    [Fact]
    public void O9_a_complete_header_record_passes_and_an_incomplete_one_is_not_proved()
    {
        // Mutation: dropping the per-agent limit from FragmentsObserver.HeaderLimits's missing list passes the first broken case.
        Assert.Equal(Verdict.Passed, FragmentsObserver.HeaderLimits(GoodHeaders(), Agents).Verdict);

        AssertNotPassed(FragmentsObserver.HeaderLimits(GoodHeaders() with { Browsers = [GoodHeaders().Browsers[0]] }, Agents), "missing firefox 133's limit");
        AssertNotPassed(FragmentsObserver.HeaderLimits(GoodHeaders() with { MergedCspBytes = null }, Agents), "missing the merged CSP's size");

        // Mutation: removing the ALB's check from the missing list passes this case.
        AssertNotPassed(FragmentsObserver.HeaderLimits(GoodHeaders() with { AlbLargestAcceptedBytes = null }, Agents), "missing the ALB's limit");
    }

    [Fact]
    public void O9_a_record_without_the_cited_test_or_its_size_is_not_proved_and_names_what_is_missing()
    {
        // Mutations: removing either check from FragmentsObserver.HeaderLimits's missing list passes its case.
        RowResult noTest = FragmentsObserver.HeaderLimits(GoodHeaders() with { CitedTest = null }, Agents);
        Assert.Equal(Verdict.NotProved, noTest.Verdict);
        Assert.Equal("O9's header record is incomplete, missing the cited local test", noTest.Reason);

        RowResult noSize = FragmentsObserver.HeaderLimits(GoodHeaders() with { CitedTestBytes = null }, Agents);
        Assert.Equal(Verdict.NotProved, noSize.Verdict);
        Assert.Equal("O9's header record is incomplete, missing the size the cited local test sends", noSize.Reason);
    }

    [Fact]
    public void O9_an_alb_limit_past_the_cited_test_s_size_is_not_proved_and_one_at_it_passes()
    {
        // Mutations: removing the comparison from FragmentsObserver.HeaderLimits passes the first record; refusing an
        // equal size fails the second.
        RowResult past = FragmentsObserver.HeaderLimits(GoodHeaders() with { AlbLargestAcceptedBytes = 32_001, CitedTestBytes = 32_000 }, Agents);
        Assert.Equal(Verdict.NotProved, past.Verdict);
        Assert.Contains("32001", past.Message, StringComparison.Ordinal);
        Assert.Contains("32000", past.Message, StringComparison.Ordinal);

        Assert.Equal(Verdict.Passed, FragmentsObserver.HeaderLimits(GoodHeaders() with { AlbLargestAcceptedBytes = 32_000, CitedTestBytes = 32_000 }, Agents).Verdict);
    }

    // ---- O12, entry import (F-41) ----

    internal static EntryImportRecord GoodImports() => new(
    [
        new EntryImport("orders", "entry.js", true, "/fragments/orders/assets/chunk-1a2b.js"),
        new EntryImport("billing", "main.js", true, "/fragments/billing/assets/chunk-3c4d.js"),
    ]);

    [Fact]
    public void O12_both_entries_loading_with_their_chunks_under_assets_pass()
    {
        // Mutation: dropping the "another entry name" clause from FragmentsObserver.EntryImports passes the last case.
        Assert.Equal(Verdict.Passed, FragmentsObserver.EntryImports(GoodImports()).Verdict);
        AssertNotPassed(FragmentsObserver.EntryImports(new EntryImportRecord([GoodImports().Cases[0]])), "another entry name");
    }

    [Fact]
    public void O12_an_entry_that_does_not_load_fails()
    {
        // Mutation: removing the `!import.Loaded.Value` return from FragmentsObserver.EntryImports passes this row.
        RowResult result = FragmentsObserver.EntryImports(new([GoodImports().Cases[0] with { Loaded = false }, GoodImports().Cases[1]]));

        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, "import('/fragments/orders/entry.js') did not load");
    }

    [Theory]
    [InlineData("/fragments/orders/chunk-1a2b.js")]
    [InlineData("/fragments/billing/assets/chunk.js")]
    [InlineData("/fragments/orders/assets/../entry.js")]
    public void O12_a_chunk_resolved_outside_the_fragments_assets_fails(string chunk)
    {
        // Mutation: testing the chunk against "/fragments/" alone in FragmentsObserver.EntryImports passes the first two cases.
        EntryImportRecord broken = new([GoodImports().Cases[0] with { ChunkPath = chunk }, GoodImports().Cases[1]]);

        RowResult result = FragmentsObserver.EntryImports(broken);
        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, "outside /fragments/orders/assets/");
    }

    // ---- O13, the chain (F-42) and its refusals (N-46) ----

    internal static FragmentsContext AtTwo => new(2, Agents, [TaskA]);

    internal static ChainRecord GoodChain() => new([.. Agents.Select(agent => new ChainRun(agent,
        [new ChainStep("cross-site", "navigate", "document"), new ChainStep("same-site", "navigate", "document")], true))]);

    [Fact]
    public void O13_a_completed_chain_with_every_steps_fetch_metadata_passes()
    {
        // Mutation: removing the `context.N != 2` return from FragmentsObserver.Chain passes the N = 3 case.
        Assert.Equal(Verdict.Passed, FragmentsObserver.Chain(GoodChain(), AtTwo).Verdict);
        AssertNotPassed(FragmentsObserver.Chain(GoodChain(), AtTwo with { N = 3 }), "runs at N = 2");
        AssertNotPassed(FragmentsObserver.Chain(GoodChain(), AtTwo with { N = null }), "names no fragments");
    }

    [Fact]
    public void O13_a_chain_step_with_no_fetch_metadata_recorded_is_not_proved()
    {
        // Mutation: dropping the Mode test from the Fetch Metadata check in FragmentsObserver.Chain passes this row.
        ChainRecord broken = new([GoodChain().Runs[0], GoodChain().Runs[1] with { Steps = [new ChainStep("cross-site", null, "document"), GoodChain().Runs[1].Steps[1]] }, GoodChain().Runs[2]]);

        RowResult result = FragmentsObserver.Chain(broken, AtTwo);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        AssertNotPassed(result, "has no Fetch Metadata recorded");
        Assert.Equal(Verdict.Failed, FragmentsObserver.Chain(new([GoodChain().Runs[0] with { Completed = false }, GoodChain().Runs[1], GoodChain().Runs[2]]), AtTwo).Verdict);
    }

    [Fact]
    public void O13_an_agent_with_no_chain_or_a_short_one_is_not_proved()
    {
        // Mutation: removing the `run.Steps.Count != context.N` return from FragmentsObserver.Chain passes the short chain.
        AssertNotPassed(FragmentsObserver.Chain(new([GoodChain().Runs[0], GoodChain().Runs[2]]), AtTwo), "firefox has no run");
        AssertNotPassed(FragmentsObserver.Chain(GoodChain(), AtTwo with { UserAgents = [.. Agents, "firefox 134"] }), "no chain was observed in firefox 134");
        AssertNotPassed(FragmentsObserver.Chain(new([GoodChain().Runs[0], GoodChain().Runs[1] with { Steps = [GoodChain().Runs[1].Steps[0]] }, GoodChain().Runs[2]]), AtTwo), "recorded 1 /bff/chain steps of 2");
    }

    internal static ChainRefusalRecord GoodRefusals() =>
        new([.. Agents.SelectMany(agent => FragmentsObserver.RefusalCases.Select(name => new ChainRefusal(agent, name, "/", 7, 7)
        {
            SinceMint = name == FragmentsObserver.Expired ? FragmentsBounds.ChainLifetime + TimeSpan.FromSeconds(30) : TimeSpan.FromMinutes(1),
            Line = new ChainStepLine(FragmentsObserver.RuleOf(name)),
        }))]);

    [Theory]
    [InlineData(FragmentsObserver.Replayed, "auth.chain", "the replayed step in firefox 133 carried rule auth.chain on its request line, not none")]
    [InlineData(FragmentsObserver.Foreign, null, "the foreign step in firefox 133 carried rule none on its request line, not auth.chain")]
    [InlineData(FragmentsObserver.Expired, null, "the expired step in firefox 133 carried rule none on its request line, not auth.chain")]
    [InlineData(FragmentsObserver.Foreign, "auth.session", "the foreign step in firefox 133 carried rule auth.session on its request line, not auth.chain")]
    public void O13_a_step_answered_under_another_rule_than_its_case_fails(string name, string? rule, string message)
    {
        // Mutation: removing the rule comparison from FragmentsObserver.ChainRefusals passes every case.
        ChainRefusalRecord wrong = new([.. GoodRefusals().Cases.Select(each => each.Case == name && each.UserAgent == "firefox 133" ? each with { Line = new ChainStepLine(rule) } : each)]);

        RowResult result = FragmentsObserver.ChainRefusals(wrong, Agents);
        Assert.Equal(Verdict.Failed, result.Verdict);
        Assert.Equal(message, result.Reason);
    }

    [Theory]
    [InlineData(FragmentsObserver.Replayed)]
    [InlineData(FragmentsObserver.Foreign)]
    public void O13_a_step_whose_line_was_not_read_or_one_sent_past_ChainLifetime_does_not_pass(string name)
    {
        // Mutation: reading a missing line as one with no rule in FragmentsObserver.ChainRefusals passes the unread
        // replayed step; removing the inside-ChainLifetime return there fails the late replayed step on its rule and
        // passes the late foreign one.
        ChainRefusalRecord unread = new([.. GoodRefusals().Cases.Select(each => each.Case == name && each.UserAgent == "firefox 133" ? each with { Line = null } : each)]);
        Assert.Equal(Verdict.NotProved, FragmentsObserver.ChainRefusals(unread, Agents).Verdict);
        AssertNotPassed(FragmentsObserver.ChainRefusals(unread, Agents), $"the {name} step in firefox 133 was not observed with the record's version before and after and its request line");

        foreach (TimeSpan? age in new TimeSpan?[] { FragmentsBounds.ChainLifetime, null })
        {
            ChainRefusalRecord late = new([.. GoodRefusals().Cases.Select(each => each.Case == name && each.UserAgent == "firefox 133"
                ? each with { SinceMint = age, Line = new ChainStepLine(RuleIds.AuthChain) }
                : each)]);
            RowResult result = FragmentsObserver.ChainRefusals(late, Agents);
            Assert.Equal(Verdict.NotProved, result.Verdict);
            Assert.Contains($"the {name} step in firefox 133 was not sent inside ChainLifetime", result.Message, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void O13_a_replayed_step_that_changes_the_record_fails()
    {
        // Mutation: removing the `after != before` return from FragmentsObserver.ChainRefusals passes this row.
        Assert.Equal(Verdict.Passed, FragmentsObserver.ChainRefusals(GoodRefusals(), Agents).Verdict);
        ChainRefusalRecord changed = new([.. GoodRefusals().Cases.Select(each => each.Case == FragmentsObserver.Replayed && each.UserAgent == "firefox 133" ? each with { VersionAfter = 8 } : each)]);

        RowResult result = FragmentsObserver.ChainRefusals(changed, Agents);
        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, "the replayed step in firefox 133 changed the session record's version from 7 to 8");
    }

    [Fact]
    public void O13_a_step_landing_elsewhere_or_unobserved_does_not_pass()
    {
        // Mutation: removing the `landed != "/"` return from FragmentsObserver.ChainRefusals passes the first case.
        AssertNotPassed(FragmentsObserver.ChainRefusals(new([.. GoodRefusals().Cases.Select(each => each.Case == "foreign" ? each with { LandedOn = "/app" } : each)]), Agents), "landed on /app");
        AssertNotPassed(FragmentsObserver.ChainRefusals(new([.. GoodRefusals().Cases.Where(each => each.Case != "expired")]), Agents), "the expired step");
    }

    [Theory]
    [InlineData(4)]
    [InlineData(null)]
    public void O13_an_expired_step_sent_inside_ChainLifetime_or_at_no_recorded_age_does_not_pass(int? minutes)
    {
        // Mutation: removing the `name == "expired"` ChainLifetime return from FragmentsObserver.ChainRefusals passes both cases.
        ChainRefusalRecord early = new([.. GoodRefusals().Cases.Select(each => each.Case == "expired" && each.UserAgent == "firefox 133"
            ? each with { SinceMint = minutes is { } m ? TimeSpan.FromMinutes(m) : null }
            : each)]);

        AssertNotPassed(FragmentsObserver.ChainRefusals(early, Agents), "the expired step in firefox 133 was not sent past ChainLifetime");
    }

    // ---- F-T5, the asset invariant on the cell's bucket (F-37) ----

    private const string Winner = "aaaa";
    private const string Other = "bbbb";

    internal static PublishRaceRecord GoodRaces() => new(
    [
        new PublishRace("different", [new PublishRun(true, null, Winner), new PublishRun(false, 412, Other)], Winner, Winner),
        new PublishRace("same", [new PublishRun(true, null, Winner), new PublishRun(true, null, Winner)], Winner, Winner),
    ]);

    [Fact]
    public void FT5_one_completion_with_s3s_refusal_and_the_winners_bytes_passes()
    {
        // Mutation: accepting any RefusedWith in FragmentsObserver.PublishRaces passes the 500 case.
        Assert.Equal(Verdict.Passed, FragmentsObserver.PublishRaces(GoodRaces()).Verdict);
        PublishRace different = GoodRaces().Variants[0];
        AssertNotPassed(FragmentsObserver.PublishRaces(new([different with { Runs = [different.Runs[0], different.Runs[1] with { RefusedWith = 500 }] }, GoodRaces().Variants[1]])), "not S3's 412 or 409");
    }

    [Fact]
    public void FT5_two_racing_publishes_that_both_complete_with_different_bytes_fail()
    {
        // Mutation: removing the `completed.Length == 2` return from FragmentsObserver.PublishRaces lets this reach the
        // refusal check, which reports not proved, and the Failed assertion fails.
        PublishRace different = GoodRaces().Variants[0];
        RowResult result = FragmentsObserver.PublishRaces(new([different with { Runs = [different.Runs[0], new PublishRun(true, null, Other)] }, GoodRaces().Variants[1]]));

        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, "both completed with different bytes");
    }

    [Fact]
    public void FT5_the_losers_bytes_stored_or_served_and_a_same_bytes_run_refused_fail()
    {
        // Mutation: removing the stored-bytes comparison from FragmentsObserver.PublishRaces passes the first case.
        PublishRace different = GoodRaces().Variants[0];
        PublishRace same = GoodRaces().Variants[1];
        AssertNotPassed(FragmentsObserver.PublishRaces(new([different with { StoredSha256 = Other }, same])), "bytes other than the winner's");
        AssertNotPassed(FragmentsObserver.PublishRaces(new([different with { ServedSha256 = Other }, same])), "the URL served bytes other than the winner's");
        AssertNotPassed(FragmentsObserver.PublishRaces(new([different, same with { Runs = [same.Runs[0], new PublishRun(false, 412, Winner)] }])), "same-bytes publish did not complete");
        AssertNotPassed(FragmentsObserver.PublishRaces(new([different])), "both the different-bytes and the same-bytes variant");
        AssertNotPassed(FragmentsObserver.PublishRaces(new([different with { Runs = [different.Runs[0] with { Completed = false, RefusedWith = 409 }, different.Runs[1]] }, same])), "neither racing publish completed");
    }

    [Fact]
    public void FT5_a_part_that_was_not_read_is_not_proved_naming_the_part()
    {
        // Mutation: one message for every missing part in FragmentsObserver.PublishRaces, as before #1938, fails each case.
        PublishRace different = GoodRaces().Variants[0];
        PublishRace unserved = different with { ServedSha256 = null };
        (PublishRace Race, string Reason)[] cases =
        [
            (different with { StoredSha256 = null }, "the stored object was not read"),
            (unserved with { LastStatus = 401 }, "the winner's URL last answered 401"),
            (unserved with { ActivationFailed = new FailedActivation(1) }, "the winner's activation exited 1; spactl's error is in spactl-errors.txt"),
            (unserved with { ActivationFailed = new FailedActivation(null) }, "the winner's activation stopped by an exception; spactl's error is in spactl-errors.txt"),
            (unserved with { StoredSha256 = null, LastStatus = 404 }, "the stored object was not read; the winner's URL last answered 404"),

            // A record written before the row kept either.
            (unserved, "the winner's URL was not read"),
        ];

        foreach ((PublishRace race, string reason) in cases)
        {
            RowResult result = FragmentsObserver.PublishRaces(new([race, GoodRaces().Variants[1]]));

            Assert.Equal((Verdict.NotProved, reason), (result.Verdict, result.Reason));
        }
    }

    // ---- the gateway's lines, as CloudWatch answers them (F-31 and N-38) ----

    /// <summary>A gateway line on the task's stream, ingested three seconds after it was written, as the cell's recorded answers give it.</summary>
    internal static CellLine Line(string task, DateTimeOffset at, JsonObject message) => CellLine.OnTask(task, at, message);

    internal static JsonObject RequestLine(Step step, string route = "bff", string? sessionRef = null) =>
        new() { ["msg"] = "request", ["trace_id"] = step.TraceId, ["route"] = route, ["session_ref"] = sessionRef, ["ts"] = step.At.ToString("O") };

    /// <summary>The capture the observer reads; the cell answers nothing but the log, so an observer that asked for more fails as unscripted.</summary>
    internal static async Task<GatewayCapture> CaptureAsync(params CellLine[] lines) =>
        await new ContinuityLog(Cell, new CellAnswers().WithLines(lines).Runner()).ReadAsync(SignedIn.AddHours(-1), SignedIn.AddHours(2), Ct);

    // ---- Row 10, the pre-fragments refusal (F-31) ----

    private const string PreDigest = "sha256:1111111111111111111111111111111111111111111111111111111111111111";
    private const string PostDigest = "sha256:2222222222222222222222222222222222222222222222222222222222222222";
    private const string Commit = "0123456789abcdef0123456789abcdef01234567";

    internal static async Task<RollingRefusalRecord> GoodRollingAsync()
    {
        RecordedRunner ecs = new CellAnswers().WithTasks(new CellTask(TaskA) { Digest = PreDigest }, new CellTask(TaskB) { Digest = PostDigest }).Runner();
        return new RollingRefusalRecord(new ImageProvenance(Commit, PreDigest), new ImageProvenance(null, PostDigest), 42, await new FragmentsReaders(Cell, ecs).TaskImagesAsync(Ct));
    }

    internal static CellLine[] RollingLines(bool preApplied = false) =>
    [
        Line(TaskA, SignedIn, new JsonObject { ["msg"] = "Registry document \"etag-2\" has an error: /schemaVersion: Expected \"1\" [schema]" }),
        Line(TaskA, SignedIn, new JsonObject { ["msg"] = "Registry document \"etag-2\" is rejected with 1 error(s). Revision 41 stays live." }),
        Line(TaskB, SignedIn, new JsonObject { ["msg"] = "Registry revision 42 (\"etag-2\") is live with 2 app(s)." }),
        .. preApplied ? [Line(TaskA, SignedIn.AddSeconds(30), new JsonObject { ["msg"] = "Registry revision 42 (\"etag-2\") is live with 2 app(s)." })] : Array.Empty<CellLine>(),
    ];

    [Fact]
    public async Task Row10_a_refusal_by_version_on_the_pre_fragments_task_and_an_apply_on_the_fragments_task_pass()
    {
        // Mutation: matching the refusal by "has an error" alone, without "schemaVersion", in FragmentsObserver.RollingRefusal
        // passes the second case.
        RollingRefusalRecord record = await GoodRollingAsync();
        Assert.Equal([new TaskImage(TaskA, PreDigest), new TaskImage(TaskB, PostDigest)], record.Tasks);
        Assert.Equal(Verdict.Passed, FragmentsObserver.RollingRefusal(record, await CaptureAsync(RollingLines())).Verdict);

        CellLine[] otherError = [Line(TaskA, SignedIn, new JsonObject { ["msg"] = "Registry document \"etag-2\" has an error: /apps/0/host: bad" }), .. RollingLines()[1..]];
        AssertNotPassed(FragmentsObserver.RollingRefusal(record, await CaptureAsync(otherError)), "no refusal by schemaVersion");
    }

    [Fact]
    public async Task Row10_a_pre_fragments_task_that_applies_version_2_fails()
    {
        // Mutation: removing the pre-fragments task's "applied" return from FragmentsObserver.RollingRefusal passes this row.
        RowResult result = FragmentsObserver.RollingRefusal(await GoodRollingAsync(), await CaptureAsync(RollingLines(preApplied: true)));

        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, $"the pre-fragments task {TaskA} applied the schemaVersion 2 document");
    }

    [Fact]
    public async Task Row10_the_registrys_wording_the_matcher_reads_is_the_registrys_own()
    {
        // Mutation: changing FragmentsObserver.StaysLive to "stays alive." fails this test, as a change to RegistrySource.cs's line would.
        string source = await File.ReadAllTextAsync(Path.Combine(FixtureFiles.RepositoryRoot, "src", "Platform.Registry", "RegistrySource.cs"), Ct);
        string issue = await File.ReadAllTextAsync(Path.Combine(FixtureFiles.RepositoryRoot, "src", "Platform.Registry", "RegistryIssue.cs"), Ct);

        Assert.Contains("\"Registry document {ETag} " + FragmentsObserver.HasAnError + "{Issue}\"", source, StringComparison.Ordinal);
        Assert.Contains("is rejected with {Count} error(s). Revision {Revision} " + FragmentsObserver.StaysLive + "\"", source, StringComparison.Ordinal);
        Assert.StartsWith(FragmentsObserver.IsRejected, "is rejected with {Count}", StringComparison.Ordinal);
        Assert.Contains("\"Registry revision {Revision} ({ETag}) is live with {Count} app(s).\"", source, StringComparison.Ordinal);
        Assert.Equal("Registry revision 42 (", FragmentsObserver.LivePrefix(42));
        Assert.Contains("ToString() => $\"{(Path.Length == 0 ? \"/\" : Path)}: {Message} [{Rule}]\"", issue, StringComparison.Ordinal);
        Assert.EndsWith(": ", FragmentsObserver.SchemaVersionIssue, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("revision")]
    [InlineData("one image")]
    [InlineData("stays")]
    [InlineData("fragments task")]
    public async Task Row10_a_missing_revision_a_one_image_deploy_a_refusal_with_no_live_snapshot_or_an_unapplied_fragments_task_does_not_pass(string broken)
    {
        // Mutation: removing the `!byVersion || !stays` clause's `!stays`, or the fragments task's apply check, from
        // FragmentsObserver.RollingRefusal passes the "stays" or the "fragments task" case.
        RollingRefusalRecord good = await GoodRollingAsync();
        CellLine[] lines = RollingLines();
        (RollingRefusalRecord record, CellLine[] read, string reason) = broken switch
        {
            "revision" => (good with { Revision = null }, lines, "revision is missing"),
            "one image" => (good with { Tasks = [good.Tasks[1]] }, lines, "0 pre-fragments and 1 fragments task(s)"),
            "stays" => (good, [lines[0], lines[2]], "no refusal by schemaVersion with its snapshot staying live"),
            _ => (good, lines[..2], $"the fragments task {TaskB} did not apply revision 42"),
        };

        AssertNotPassed(FragmentsObserver.RollingRefusal(record, await CaptureAsync(read)), reason);
    }

    [Theory]
    [InlineData("commit")]
    [InlineData("digest")]
    [InlineData("fragments")]
    public async Task Row10_missing_image_provenance_or_digest_is_not_proved(string missing)
    {
        // Mutation: removing the Commit() pattern test from FragmentsObserver.RollingRefusal passes the "commit" case.
        RollingRefusalRecord good = await GoodRollingAsync();
        RollingRefusalRecord broken = missing switch
        {
            "commit" => good with { PreFragments = new ImageProvenance("main", PreDigest) },
            "digest" => good with { PreFragments = new ImageProvenance(Commit, null) },
            _ => good with { Fragments = new ImageProvenance(null, "latest") },
        };

        RowResult result = FragmentsObserver.RollingRefusal(broken, await CaptureAsync(RollingLines()));
        Assert.Equal(Verdict.NotProved, result.Verdict);
        AssertNotPassed(result, "is missing");
    }

    // ---- O3, successor revocation across tasks (N-38) ----

    private const string SessionRef = "5e5510a0f00d";

    private static Step At(string name, int seconds) => new(name, ClientTrace.Fresh().TraceId, SignedIn.AddSeconds(seconds), 200);

    /// <summary>
    /// A gateway line on <paramref name="task"/> at <paramref name="at"/> whose <c>msg</c> is
    /// <paramref name="template"/> filled as the logger fills it, with each placeholder also a field in
    /// the formatter's snake case, as the gateway's JSON lines carry them.
    /// </summary>
    private static CellLine Logged(string task, DateTimeOffset at, string template, string? outcome = null, int attempts = 1)
    {
        (string Placeholder, string Field, string? Value)[] values =
        [
            ("AppId", "app_id", "app1"),
            ("FragmentId", "fragment_id", "orders"),
            ("SessionRef", "session_ref", SessionRef),
            ("Outcome", "outcome", outcome),
            ("StoreAttempts", "store_attempts", attempts.ToString(System.Globalization.CultureInfo.InvariantCulture)),
        ];
        JsonObject line = new() { ["ts"] = at.ToString("O") };
        string msg = template;
        foreach ((string placeholder, string field, string? value) in values)
        {
            if (value is null || !template.Contains("{" + placeholder + "}", StringComparison.Ordinal))
            {
                continue;
            }

            msg = msg.Replace("{" + placeholder + "}", value, StringComparison.Ordinal);
            line[field] = value;
        }

        line["msg"] = msg;
        return Line(task, at, line);
    }

    /// <summary>The identity library's templates (src/Platform.Identity), pinned to their source by <see cref="O3_reads_each_line_in_the_wording_the_identity_project_writes"/>.</summary>
    private const string RefreshedTemplate = GatewayEvent.RefreshedPrefix + " for app {AppId}, fragment {FragmentId}, session {SessionRef}.";

    private const string RevocationTemplate = FragmentsObserver.LogoutRevocationPrefix + "{AppId} is removing session {SessionRef}; revoking the refresh token of fragment {FragmentId}: {Outcome}.";

    private const string ShellRevocationTemplate = FragmentsObserver.LogoutRevocationPrefix + "{AppId} is removing session {SessionRef}; revoking its refresh token: {Outcome}.";

    private const string WriteTemplate = FragmentsLines.RefreshWritePrefix + "{AppId}, fragment {FragmentId}, session {SessionRef}: ended {Outcome} after {StoreAttempts} versioned replaces.";

    /// <summary>FragmentEvents' sign-in write line (src/Platform.Identity/FragmentEvents.cs), its writer filled as <c>chain</c>.</summary>
    private const string SignInWriteTemplate = FragmentsLines.FragmentWritePrefix + "{AppId}, fragment {FragmentId}, session {SessionRef}: the chain write ended {Outcome} after {StoreAttempts} versioned replaces.";

    private const string OrphanTemplate = FragmentsObserver.OrphanPrefix + "{AppId}, fragment {FragmentId}, session {SessionRef}" + FragmentsObserver.OrphanMarker + "{Outcome}.";

    /// <summary>
    /// N-38's hit as the gateway writes it: the logout on A revokes the shell's set and orders' and removes the
    /// record; on B the refresh obtained orders' successor while the logout ran, its write found the record gone
    /// (<c>missing</c>), and it revoked the successor it orphaned, after the removal.
    /// </summary>
    internal static (IReadOnlyList<Step> Steps, SuccessorRecord Record, CellLine[] Lines) GoodSuccessor(
        string logoutOutcome = "revoked", string write = "missing", string orphan = "revoked")
    {
        Step logout = At("logout", 0) with { Route = "bff" };
        Step refresh = At("refresh", 0);
        CellLine[] lines =
        [
            Line(TaskA, logout.At, RequestLine(logout, sessionRef: SessionRef)),
            Line(TaskB, refresh.At, RequestLine(refresh, "asset", SessionRef)),
            Logged(TaskB, refresh.At.AddSeconds(1), RefreshedTemplate),
            Logged(TaskA, logout.At.AddSeconds(2), ShellRevocationTemplate, "revoked"),
            Logged(TaskA, logout.At.AddSeconds(2), RevocationTemplate, logoutOutcome),
            Logged(TaskB, refresh.At.AddSeconds(3), WriteTemplate, write),
            Logged(TaskB, refresh.At.AddSeconds(4), OrphanTemplate, orphan),
        ];
        return ([logout, refresh], new SuccessorRecord(SessionRef, "orders"), lines);
    }

    [Fact]
    public async Task O3_a_write_that_ends_missing_and_an_orphaned_successor_revoked_after_the_removal_passes()
    {
        // Mutation: reading the orphan line by field presence alone (dropping its message head) takes the write line,
        // outcome missing, as the orphan line, and this fails.
        (IReadOnlyList<Step> steps, SuccessorRecord record, CellLine[] lines) = GoodSuccessor();

        RowResult result = FragmentsObserver.Successor(steps, record, await CaptureAsync(lines));

        Assert.True(result.Verdict == Verdict.Passed, result.Message);
        Assert.Contains($"orphaned successor on {TaskB}: revoked", result.Observations);
    }

    [Fact]
    public async Task O3_a_fragment_sign_in_line_on_the_logouts_task_is_no_logout_revocation_line()
    {
        // Mutation: dropping the logout line's message head from FragmentsObserver.Successor takes the earlier
        // sign-in write line, which carries the same session, fragment and outcome fields, as orders' revocation,
        // outcome written, and the row fails in place of passing.
        (IReadOnlyList<Step> steps, SuccessorRecord record, CellLine[] lines) = GoodSuccessor();
        CellLine signIn = Logged(TaskA, steps[0].At.AddSeconds(-20), SignInWriteTemplate, "written");

        RowResult result = FragmentsObserver.Successor(steps, record, await CaptureAsync([signIn, .. lines]));

        Assert.True(result.Verdict == Verdict.Passed, result.Message);
    }

    [Theory]
    [InlineData("http_400")]
    [InlineData("unreachable")]
    [InlineData("deadline_exceeded")]
    [InlineData("no_revocation_endpoint")]
    public async Task O3_an_orphaned_successor_line_with_any_other_outcome_fails_naming_both_tasks(string outcome)
    {
        // Mutation: dropping the orphan outcome's Failed return from FragmentsObserver.Successor passes these.
        (IReadOnlyList<Step> steps, SuccessorRecord record, CellLine[] lines) = GoodSuccessor(orphan: outcome);

        RowResult result = FragmentsObserver.Successor(steps, record, await CaptureAsync(lines));

        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, $"outcome {outcome}");
        Assert.Contains(TaskA, result.Reason, StringComparison.Ordinal);
        Assert.Contains(TaskB, result.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task O3_a_successor_that_refreshes_after_the_logout_fails_naming_both_tasks()
    {
        // Mutation: removing the late-refresh return from FragmentsObserver.Successor reaches the orphan line, which
        // passes, and the Failed assertion fails.
        (IReadOnlyList<Step> steps, SuccessorRecord record, CellLine[] lines) = GoodSuccessor();
        CellLine late = Logged(TaskB, steps[0].At.AddSeconds(10), RefreshedTemplate);

        RowResult result = FragmentsObserver.Successor(steps, record, await CaptureAsync([.. lines, late]));

        Assert.Equal(Verdict.Failed, result.Verdict);
        AssertNotPassed(result, $"the successor refreshed on {TaskB} after the logout on {TaskA}");
    }

    [Theory]
    [InlineData("written")]
    [InlineData("superseded")]
    [InlineData("exhausted")]
    public async Task O3_a_refresh_write_that_did_not_end_missing_is_the_missed_race_not_proved(string write)
    {
        // Mutation: dropping the `missing` check from FragmentsObserver.Successor goes on to the orphan line's search, which
        // finds none in these lines, so the row is still not proved but for that reason, and the reason assertion fails.
        (IReadOnlyList<Step> steps, SuccessorRecord record, CellLine[] lines) = GoodSuccessor(write: write);

        RowResult result = FragmentsObserver.Successor(steps, record, await CaptureAsync(lines[..6]));

        Assert.Equal(Verdict.NotProved, result.Verdict);
        AssertNotPassed(result, $"the race was missed: the refresh's write on {TaskB} ended {write}, not missing");
    }

    [Fact]
    public async Task O3_no_refresh_write_line_is_the_missed_race_and_an_orphan_line_before_the_removal_is_not_proved()
    {
        // Mutation: dropping `> removedAt` from the orphan line's search in FragmentsObserver.Successor passes the early case.
        (IReadOnlyList<Step> steps, SuccessorRecord record, CellLine[] lines) = GoodSuccessor();
        AssertNotPassed(FragmentsObserver.Successor(steps, record, await CaptureAsync([.. lines[..5], lines[6]])), $"the race was missed: no refresh write line for fragment orders on {TaskB}");
        AssertNotPassed(FragmentsObserver.Successor(steps, record, await CaptureAsync(lines[..6])), $"no orphaned successor line for fragment orders on {TaskB} after the logout's removal");

        CellLine early = Logged(TaskB, steps[0].At.AddSeconds(1), OrphanTemplate, "revoked");
        AssertNotPassed(FragmentsObserver.Successor(steps, record, await CaptureAsync([.. lines[..6], early])), "after the logout's removal");
    }

    [Fact]
    public async Task O3_a_successor_obtained_before_the_logout_is_not_one_obtained_during_it()
    {
        // Mutation: taking the first Refreshed line whatever its time (dropping `>= logout.At`) in FragmentsObserver.Successor passes this row.
        (IReadOnlyList<Step> steps, SuccessorRecord record, CellLine[] lines) = GoodSuccessor();
        CellLine early = Logged(TaskB, steps[0].At.AddSeconds(-30), RefreshedTemplate);

        AssertNotPassed(FragmentsObserver.Successor(steps, record, await CaptureAsync([lines[0], lines[1], early, .. lines[3..]])), $"no successor was obtained on {TaskB} while the logout ran");
    }

    [Fact]
    public async Task O3_one_task_no_revocation_or_no_session_is_not_proved_and_an_unrevoked_set_fails()
    {
        // Mutation: removing the `on.TaskId == other.TaskId` clause from FragmentsObserver.Successor passes the one-task case.
        (IReadOnlyList<Step> steps, SuccessorRecord record, CellLine[] lines) = GoodSuccessor();
        CellLine[] oneTask = [.. lines.Select(line => line with { Stream = line.Stream.Replace(TaskB, TaskA, StringComparison.Ordinal), Message = line.Message.Replace(TaskB, TaskA, StringComparison.Ordinal) })];
        AssertNotPassed(FragmentsObserver.Successor(steps, record, await CaptureAsync(oneTask)), "two different tasks");
        AssertNotPassed(FragmentsObserver.Successor(steps, record, await CaptureAsync([.. lines[..4], .. lines[5..]])), "no logout revocation line");
        AssertNotPassed(FragmentsObserver.Successor(steps, record with { SessionRef = "" }, await CaptureAsync(lines)), "no session reference");

        (IReadOnlyList<Step> unrevokedSteps, _, CellLine[] unrevoked) = GoodSuccessor("gate_timeout");
        RowResult left = FragmentsObserver.Successor(unrevokedSteps, record, await CaptureAsync(unrevoked));
        Assert.Equal(Verdict.Failed, left.Verdict);
        AssertNotPassed(left, "outcome gate_timeout");
    }

    [Fact]
    public async Task O3_a_refresh_line_is_the_fragments_by_its_request_lines_fragment_id_and_another_sets_is_no_successor()
    {
        // Mutation: reading a Refreshed line with no fragment_id as the fragment's (FragmentsObserver.FragmentOf's
        // `is not { } id ||` form, before the review) passes the shell's refresh as the successor.
        (IReadOnlyList<Step> steps, SuccessorRecord record, CellLine[] lines) = GoodSuccessor();
        Step refresh = steps[1];
        DateTimeOffset refreshedAt = refresh.At.AddSeconds(1);
        // As contracts/telemetry.md (#986) writes them: fragment_id on the request line only, trace_id on both.
        CellLine refreshed = Line(TaskB, refreshedAt, new JsonObject { ["msg"] = "Refreshed the access token", ["session_ref"] = SessionRef, ["trace_id"] = refresh.TraceId, ["ts"] = refreshedAt.ToString("O") });
        JsonObject fragmentRequest = RequestLine(refresh, "asset", SessionRef);
        fragmentRequest["fragment_id"] = "orders";

        RowResult fragments = FragmentsObserver.Successor(steps, record, await CaptureAsync([lines[0], Line(TaskB, refresh.At, fragmentRequest), refreshed, .. lines[3..]]));
        Assert.True(fragments.Verdict == Verdict.Passed, fragments.Message);

        RowResult shell = FragmentsObserver.Successor(steps, record, await CaptureAsync([lines[0], lines[1], refreshed, .. lines[3..]]));
        AssertNotPassed(shell, $"no successor was obtained on {TaskB} while the logout ran");
    }

    [Fact]
    public async Task O3_reads_each_line_in_the_wording_the_identity_project_writes()
    {
        // Mutation: changing FragmentsObserver.OrphanMarker to "found the record gone" fails this test, as a change to
        // AccessTokenSource.cs's line would; so does a change to the logout's or the write's wording.
        string tokens = await File.ReadAllTextAsync(Path.Combine(FixtureFiles.RepositoryRoot, "src", "Platform.Identity", "AccessTokenSource.cs"), Ct);
        string end = await File.ReadAllTextAsync(Path.Combine(FixtureFiles.RepositoryRoot, "src", "Platform.Identity", "SessionEnd.cs"), Ct);
        Assert.Contains("\"" + RefreshedTemplate + "\"", tokens, StringComparison.Ordinal);
        Assert.Contains("\"" + WriteTemplate + "\"", tokens, StringComparison.Ordinal);
        Assert.Contains("\"" + OrphanTemplate + "\"", tokens, StringComparison.Ordinal);
        Assert.Contains($"LogWrite(refresh, \"{FragmentsObserver.Missing}\", attempts)", tokens, StringComparison.Ordinal);
        Assert.Contains("\"" + RevocationTemplate + "\"", end, StringComparison.Ordinal);
        Assert.Contains("\"" + ShellRevocationTemplate + "\"", end, StringComparison.Ordinal);
    }
}
