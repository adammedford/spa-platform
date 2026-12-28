using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.Encodings.Web;
using System.Text.Json;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;
using Platform.Abstractions;
using Platform.Registry;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// The drives of O2, O3 and F-T5 rehearsed over the in-process gateway before a cell is paid for (#1937): the real
/// <see cref="FragmentsDriver"/>, its browser sign-in, raw client and reads, on a <see cref="StandInCell"/> whose
/// shell has five fragments, and the lines the gateway wrote. Three rows of #1011 stopped on an answer that a real
/// gateway or mock API gives and a drive's double did not.
///
/// <para>A rehearsal is not the row's verdict. The stand-in has one host, so it shows neither O2's figures on two
/// tasks, nor O3's race across tasks, nor a callback collision. Its bucket is in memory and stands in for S3's 412, so
/// F-T5's says nothing about S3. The harness admits every client of the shell, which the cell's mock API does not
/// (<see cref="FragmentsAdmissionTests"/>).</para>
/// </summary>
public sealed class FragmentsRehearsalTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private const string Shell = "shell";

    /// <summary>The gateway refreshes a token this long before it expires (AccessTokenSource.RefreshBeforeExpiry).</summary>
    private static readonly TimeSpan RefreshMargin = TimeSpan.FromMinutes(1);

    /// <summary>The longest any drive's wait may take here (#1937).</summary>
    private static readonly TimeSpan LongestWait = TimeSpan.FromMinutes(1);

    [Fact]
    public async Task O2s_drive_is_answered_200_by_every_api_call_and_each_of_its_steps_is_found_in_the_gateways_lines()
    {
        // Mutation: marking the raw call "api" in FragmentsDriver.RawCallAsync leaves the fragments' calls with no line;
        // asking for an API the entry does not name in FragmentsWorkloads.ContentionAsync fails the statuses; a wait that
        // returns at once in Rehearsal.WaitAsync leaves no set due, so no refresh write is found.
        await using Rehearsal rehearsal = await Rehearsal.StartAsync(fresh: TimeSpan.FromSeconds(2));
        rehearsal.SetSeams();
        await using FragmentsDriver driver = await FragmentsDriver.StartAsync();
        Step control = await driver.ControlAsync(Ct);

        Driven<RefreshContention> driven = await driver.ContentionAsync(Ct);

        Step[] calls = [.. driven.Steps.Where(step => step.Name.Contains("-set", StringComparison.Ordinal))];
        const int declared = FragmentsObserver.DueSets * FragmentsWorkloads.Repetitions;
        Assert.Equal(2 * declared, calls.Length);
        Assert.All(calls, call => Assert.True(call.Status == 200, $"{call.Name} answered {call.Status}"));
        Assert.Equal([1, 2], driven.Record.Topologies.Select(sample => sample.Tasks));
        Assert.All(driven.Record.Topologies, sample => Assert.Equal(declared, sample.LatenciesMs!.Count));

        GatewayCapture capture = await rehearsal.CaptureAsync(control, driven.Steps);
        AssertOnTheOneTask(capture, [control, .. driven.Steps]);
        RefreshContention read = FragmentsWorkloads.WithWrites(driven.Record, driven.Steps, capture);
        Assert.All(read.Topologies, sample => Assert.True(sample.Writes?.Count >= declared, $"{sample.Writes?.Count ?? 0} refresh writes were read for the {declared} calls of the {sample.Tasks}-task sample"));

        // The overlap's chain and fallback, and each round's fallbacks, write one set each.
        Assert.True(read.Callbacks?.AttemptsPerWrite?.Count >= FragmentsWorkloads.OverlapRounds * Rehearsal.Fragments, $"{read.Callbacks?.AttemptsPerWrite?.Count ?? 0} fragment writes were read");
        Assert.Equal(read.Callbacks!.ChainCallbacks, read.Callbacks.ChainWrites);
        rehearsal.AssertNoLongWait();
    }

    [Fact]
    public async Task O3s_drive_gives_its_sessions_reference_and_its_refresh_and_logout_are_found_in_the_gateways_lines()
    {
        // Mutation: marking the raw call "api" in FragmentsDriver.RawCallAsync, as before #1931, finds no line for the call
        // before the race or for the refresh, so the reference is empty and this fails.
        await using Rehearsal rehearsal = await Rehearsal.StartAsync(fresh: TimeSpan.FromSeconds(10));
        rehearsal.SetSeams();
        await using FragmentsDriver driver = await FragmentsDriver.StartAsync();
        Step control = await driver.ControlAsync(Ct);

        Driven<SuccessorRecord> driven = await driver.SuccessorAsync(attempt: 3, Ct);

        Assert.Equal(["o3-sign-in", SuccessorRace.BeforeStep, "refresh", "logout"], driven.Steps.Select(step => step.Name));
        Assert.Equal(200, driven.Steps[1].Status);
        Assert.Equal(302, driven.Steps[3].Status);
        GatewayCapture capture = await rehearsal.CaptureAsync(control, driven.Steps);
        Assert.NotEqual("", SuccessorRace.WithSession(driven.Record, driven.Steps, capture).SessionRef);
        AssertOnTheOneTask(capture, driven.Steps);
        rehearsal.AssertNoLongWait();
    }

    [Fact]
    public async Task F_T5s_drive_reads_the_winners_bytes_through_the_gateway_and_leaves_the_earlier_release_live()
    {
        // Mutation: dropping the Cookie header in FragmentsDriver.ReadAsync, as before #1937, gets 401 for the winner's URL
        // until the polls run out; activating the winner again in the restore of PublishRaceDrive.ServeWinnerAsync leaves
        // it live and fails the comparison with the release before; naming the sign-in's step in PublishRaceDrive.RunAsync
        // with cookies.Reveal(), or writing that to the evidence directory in FragmentsDriver.ReadAsync, leaves a cookie behind;
        // marking the sign-in "api" in CellSessions.SignInAsync finds no line for its step.
        await using Rehearsal rehearsal = await Rehearsal.StartAsync(fresh: TimeSpan.FromMinutes(4));
        rehearsal.SetSeams();
        await using FragmentsDriver driver = await FragmentsDriver.StartAsync();
        string before = rehearsal.LiveRelease();
        Step control = await driver.ControlAsync(Ct);

        Driven<PublishRaceRecord> driven = await driver.PublishRaceAsync(Ct);
        await rehearsal.AssertNoCookieKeptAsync(driven, Ct);

        PublishRace different = driven.Record.Variants.Single(each => each.Variant == "different");
        PublishRun winner = Assert.Single(different.Runs, run => run.Completed == true);
        Assert.Equal(winner.BytesSha256, different.ServedSha256);
        RowResult judged = FragmentsObserver.PublishRaces(driven.Record);
        Assert.True(judged.Verdict == Verdict.Passed, judged.Message);
        Assert.Equal(PublishRaceDrive.SignInStep, Assert.Single(driven.Steps).Name);
        AssertOnTheOneTask(await rehearsal.CaptureAsync(control, driven.Steps), [control, .. driven.Steps]);

        // The gateway served the winner, so it was live between the two.
        string[] activated = [.. rehearsal.SpactlRuns.Where(run => run is ["fragment", "activate", ..]).Select(run => run[4])];
        Assert.Equal(2, activated.Length);
        Assert.NotEqual(before, activated[0]);
        await rehearsal.Harness.ReloadRegistryDocumentAsync(Ct);
        Assert.Equal(before, rehearsal.LiveRelease());
        rehearsal.AssertNoLongWait();
    }

    [Fact]
    public async Task F_T5s_drive_whose_sign_in_fails_publishes_nothing_and_names_the_sign_in()
    {
        // Mutation: dropping the null check on the cookies in PublishRaceDrive.RunAsync publishes four releases first.
        await using Rehearsal rehearsal = await Rehearsal.StartAsync(fresh: TimeSpan.FromMinutes(4));
        rehearsal.SetSeams();
        await using FragmentsDriver driver = await FragmentsDriver.StartAsync();
        await rehearsal.CloseTunnelAsync();

        InvalidOperationException stopped = await Assert.ThrowsAsync<InvalidOperationException>(() => driver.PublishRaceAsync(Ct));

        Assert.Contains("F-T5's sign-in to shell (f-t5-sign-in) did not end signed in", stopped.Message, StringComparison.Ordinal);
        Assert.Empty(rehearsal.SpactlRuns);
    }

    [Fact]
    public async Task With_no_seam_set_the_driver_waits_by_Task_Delay_and_runs_spactl_in_process_over_S3()
    {
        // Mutation: any other default for FragmentsStack.Delay or FragmentsStack.Bucket in FragmentsDriver.StartAsync, or a
        // wait of its own given to FragmentsWorkloads, SuccessorRace or PublishRaceSetup in FragmentsDriver.
        await using Rehearsal rehearsal = await Rehearsal.StartAsync(fresh: TimeSpan.FromMinutes(4));
        rehearsal.SetSeams();
        FragmentsStack.Delay.Value = null;
        FragmentsStack.Bucket.Value = null;
        await using FragmentsDriver driver = await FragmentsDriver.StartAsync();

        Func<TimeSpan, CancellationToken, Task> real = Task.Delay;
        PublishRaceBucket live = PublishRaceSetup.Live;
        Assert.Equal(real, driver.Workloads.Delay);
        Assert.Equal(real, driver.Race.Delay);
        Assert.Equal(live, driver.Bucket);
        PublishRaceSetup setup = driver.RaceSetup();
        Assert.Equal(real, setup.Delay);
        Assert.IsType<S3ObjectStore>(setup.Store);
    }

    private static void AssertOnTheOneTask(GatewayCapture capture, IEnumerable<Step> steps) =>
        Assert.All(steps, step => Assert.True(capture.Locate(step) == new Placement(PlacementKind.OnTask, StandInCell.TaskId), $"{step.Name} (status {step.Status}): {capture.Locate(step)}"));

    /// <summary>One rehearsal's stand-in, its evidence directory, and the seams that put a driver on them.</summary>
    private sealed class Rehearsal : IAsyncDisposable
    {
        /// <summary>The shell's fragments: O2's "1 + 5" due sets (#1005).</summary>
        public const int Fragments = FragmentsObserver.DueSets - 1;

        /// <summary>The most polls of the winner's URL: the first one refreshes the registry, so a later read finds it.</summary>
        private const int MostPolls = 5;

        private static readonly JsonSerializerOptions Unescaped = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

        private readonly StandInCell cell;
        private readonly TimeSpan fresh;
        private readonly string directory = Directory.CreateTempSubdirectory("spa-e2e-rehearsal-").FullName;
        private readonly string platformConfig;
        private readonly string outputs;
        private readonly ConcurrentQueue<TimeSpan> waited = new();
        private int polls;

        private Rehearsal(StandInCell cell, TimeSpan fresh)
        {
            this.cell = cell;
            this.fresh = fresh;
            platformConfig = Path.Combine(directory, "platform-config.json");
            File.WriteAllText(platformConfig, cell.Harness.PlatformConfiguration().ToJsonString());
            outputs = Path.Combine(directory, "outputs.json");
            File.WriteAllText(outputs, StandInCell.OutputsOf(cell.Harness).ToJsonString());
        }

        public GatewayHarness Harness => cell.Harness;

        /// <summary>Every command F-T5 gave spactl, in the order it was started.</summary>
        public ConcurrentQueue<string[]> SpactlRuns { get; } = new();

        /// <summary>
        /// A stand-in whose provider issues access tokens the gateway keeps for <paramref name="fresh"/> and then
        /// refreshes: they live that much longer than its one-minute margin, so the mock API accepts them throughout.
        /// </summary>
        public static async Task<Rehearsal> StartAsync(TimeSpan fresh)
        {
            StandInCell cell = await StandInCell.StartAsync(GatewayHarnessOptions.Shell(Fragments));
            cell.Harness.Idp.Faults.AccessTokenLifetime = RefreshMargin + fresh;
            return new Rehearsal(cell, fresh);
        }

        /// <summary>Not async: a value set in an async method does not reach its caller's context.</summary>
        public void SetSeams()
        {
            FragmentsStack.Environment.Value = name => name switch
            {
                StackSwitch.Variable => "deployed",
                FragmentsDriver.ShellVariable => Shell,
                FragmentsEvidence.Variable => directory,
                DeployedStack.OutputsVariable => outputs,
                DeployedStack.PlatformConfigVariable => platformConfig,
                _ => null,
            };
            FragmentsStack.Deployed.Value = new DeployedPath(() => Task.FromResult(cell.Stack), cell.Runner);
            FragmentsStack.Delay.Value = WaitAsync;
            FragmentsStack.Bucket.Value = (_, statuses, errors) =>
            {
                Stack.SpactlRun spactl = PublishRaceSetup.InProcess(errors);
                return ((arguments, store, ct) =>
                {
                    SpactlRuns.Enqueue([.. arguments]);
                    return spactl(arguments, store, ct);
                }, new Refusing(Harness.Store, statuses));
            };
        }

        /// <summary>
        /// A drive's wait. Past <see cref="FragmentsWorkloads.DueAfter"/> every set must be due, which here takes
        /// <see cref="fresh"/> and a margin; a poll of the winner's URL waits for the gateway's next registry poll, which
        /// the harness runs once an hour, so it is run now; a logout's lag is waited as asked. No other wait is known.
        /// </summary>
        private async Task WaitAsync(TimeSpan asked, CancellationToken ct)
        {
            Stopwatch took = Stopwatch.StartNew();
            if (asked == FragmentsWorkloads.DueAfter)
            {
                await Task.Delay(fresh + TimeSpan.FromSeconds(2), ct);
            }
            else if (asked == PublishRaceDrive.ServedPoll)
            {
                Assert.True(Interlocked.Increment(ref polls) <= MostPolls, $"the winner's URL did not answer 200 in {MostPolls} polls of the live registry");
                // spactl wrote the registry object, so the document the CLI's answers give is read back with the poll.
                await Harness.ReloadRegistryDocumentAsync(ct);
            }
            else if (SuccessorRace.LogoutLags.Contains(asked))
            {
                await Task.Delay(asked, ct);
            }
            else
            {
                Assert.Fail($"a drive waits {asked}, which no rehearsal knows how to shorten");
            }

            waited.Enqueue(took.Elapsed);
        }

        public void AssertNoLongWait()
        {
            Assert.NotEmpty(waited);
            Assert.All(waited, took => Assert.True(took < LongestWait, $"a drive's wait took {took}"));
        }

        /// <summary>
        /// None of the values of the cookies sent for a fragment's asset is in what the drive recorded or in any file of
        /// its evidence directory (N-16). The canaries are the session's own, read off the request the stand-in carried.
        /// </summary>
        public async Task AssertNoCookieKeptAsync<T>(Driven<T> driven, CancellationToken ct)
        {
            string[] values = [.. cell.Tunnel.Exchanges
                .Where(exchange => exchange.Status == 200 && exchange.Url.AbsolutePath.Contains("/assets/race-", StringComparison.Ordinal))
                .SelectMany(exchange => exchange.RequestHeaders["Cookie"].Split("; "))
                .Select(cookie => cookie[(cookie.IndexOf('=', StringComparison.Ordinal) + 1)..])
                .Distinct(StringComparer.Ordinal)];
            Assert.NotEmpty(values);
            Assert.All(values, value => Assert.True(value.Length > 8, "a cookie sent has no value to search for"));

            string[] files = Directory.GetFiles(directory, "*", SearchOption.AllDirectories);
            Assert.Contains(files, file => Path.GetFileName(file) == SpactlErrors.FileName); // The loser's refusal, so the directory was written to.
            List<(string Where, string Text)> kept = [("the drive's record and steps", JsonSerializer.Serialize(driven, Unescaped))];
            foreach (string file in files)
            {
                kept.Add((Path.GetFileName(file), await File.ReadAllTextAsync(file, ct)));
            }

            // The place alone is named: a failure message is output too.
            Assert.All(kept, each => Assert.False(values.Any(value => each.Text.Contains(value, StringComparison.Ordinal)), $"{each.Where} holds a cookie of the session"));
        }

        /// <summary>The release the gateway's live registry gives the shell's first fragment.</summary>
        public string LiveRelease() => Harness.Registry.Current.ByAppId[Shell].Fragments[0].Release;

        /// <summary>The gateway's lines as the driver's log read gives them, read again until every step's has been written: a request's line follows its response.</summary>
        public async Task<GatewayCapture> CaptureAsync(Step control, IReadOnlyList<Step> steps)
        {
            ContinuityLog log = new(cell.Stack.Cell, cell.Runner);
            Stopwatch reading = Stopwatch.StartNew();
            while (true)
            {
                GatewayCapture capture = await log.ReadAsync(control.At - TimeSpan.FromSeconds(5), DateTimeOffset.UtcNow + TimeSpan.FromMinutes(1), Ct);
                if (steps.All(step => capture.Locate(step).Kind == PlacementKind.OnTask) || reading.Elapsed > TimeSpan.FromSeconds(10))
                {
                    return capture;
                }

                await Task.Delay(TimeSpan.FromMilliseconds(100), Ct);
            }
        }

        /// <summary>The tunnel gone, as when a sitting's session ends: the browser's next navigation is refused at once.</summary>
        public ValueTask CloseTunnelAsync() => cell.Tunnel.DisposeAsync();

        public async ValueTask DisposeAsync()
        {
            await cell.DisposeAsync();
            Directory.Delete(directory, recursive: true);
        }
    }

    /// <summary>The harness's bucket answering a refused write as S3 does, 412 on the wire, which the drive's statuses see.</summary>
    private sealed class Refusing(IObjectStore inner, S3Statuses statuses) : IObjectStore
    {
        public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct) => inner.GetAsync(key, ifNoneMatch, ct);

        public async Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct)
        {
            bool written = await inner.PutAsync(key, body, ifMatch, ct);
            statuses.Saw(key, written ? 200 : 412);
            return written;
        }
    }
}
