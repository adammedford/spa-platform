using System.Collections.Concurrent;
using System.Net;
using System.Text;
using Amazon.Runtime;
using Amazon.S3;
using Gateway.E2ETests.Stack;
using Platform.Abstractions;
using Platform.Registry;
using Platform.Testing;
using Spactl;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// F-T5's drive (<see cref="PublishRaceDrive"/>) with no AWS: spactl's own <c>fragment publish</c>, run in
/// this process over an in-memory bucket that answers a refused create as S3 does (412, seen by
/// <see cref="S3Statuses"/>), the activation and restore recorded, and the winner's URL served from
/// whichever release was last activated. Each test names in its body the mutation that turns it red.
/// </summary>
public sealed class PublishRaceTests : IDisposable
{
    private readonly KeptErrors kept = new();

    public void Dispose() => kept.Dispose();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private const string AppId = "shell";

    private static readonly LiveFragment Orders = new("orders", "f1", "entry.js", ["orders"]);

    private static readonly HarnessAppUrl Shell = new(new Uri("https://shell.example.test:8443/"));

    /// <summary>The bucket as S3 answers it: a refused create is a 412 on the wire, which the statuses see.</summary>
    private sealed class Bucket(S3Statuses statuses) : IObjectStore
    {
        public InMemoryObjectStore Inner { get; } = new();

        /// <summary>When each claim's create reached the bucket, oldest first.</summary>
        public ConcurrentQueue<DateTimeOffset> Claims { get; } = new();

        public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct) => Inner.GetAsync(key, ifNoneMatch, ct);

        public async Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct)
        {
            if (key.Contains("/claims/", StringComparison.Ordinal))
            {
                Claims.Enqueue(DateTimeOffset.UtcNow);
            }

            bool created = await Inner.PutAsync(key, body, ifMatch, ct);
            statuses.Saw(key, created ? 200 : 412);
            return created;
        }
    }

    /// <summary>spactl's publish run for real over the bucket, the second <paramref name="lag"/> late; every other command recorded and answered 0.</summary>
    private sealed class Spactl(TimeSpan lag)
    {
        private int publishes;

        public ConcurrentQueue<string[]> Commands { get; } = new();

        public ConcurrentQueue<DateTimeOffset> Starts { get; } = new();

        public string? Active { get; private set; } = Orders.Release;

        public Func<string[], int?>? Answer { get; init; }

        public async Task<int?> RunAsync(IReadOnlyList<string> arguments, IObjectStore store, CancellationToken ct)
        {
            string[] args = [.. arguments];
            Commands.Enqueue(args);
            if (Answer?.Invoke(args) is { } answered)
            {
                return answered;
            }

            if (args is ["fragment", "activate", _, _, string release, ..])
            {
                Active = release;
                return 0;
            }

            if (Interlocked.Increment(ref publishes) % 2 == 0)
            {
                await Task.Delay(lag, ct);
            }

            Starts.Enqueue(DateTimeOffset.UtcNow);
            int outputs = Array.IndexOf(args, "--outputs");
            string[] local = [.. args[..outputs], "--bucket", "cell-bucket"];
            return await SpactlApp.RunAsync(local, new SpactlEnvironment
            {
                Store = _ => store,
                History = _ => new NoHistory(),
                Http = new SocketsHttpHandler(),
                Out = TextWriter.Null,
                Error = TextWriter.Null,
            }, ct);
        }
    }

    /// <summary>A bucket where every different-bytes release holds an object for the racing key: the loser's, which must not exist.</summary>
    private sealed class StrayLoser(IObjectStore inner) : IObjectStore
    {
        public async Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct) =>
            await inner.GetAsync(key, ifNoneMatch, ct)
            ?? (key.Contains("/releases/race-20261124120000-different-", StringComparison.Ordinal) && key.EndsWith("/assets/race-20261124120000-different.js", StringComparison.Ordinal)
                ? new StoredObject(new MemoryStream("export const stray = 1;\n"u8.ToArray()), "\"stray\"", 24, false)
                : null);

        public Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct) => inner.PutAsync(key, body, ifMatch, ct);
    }

    private sealed class NoHistory : IRegistryHistory
    {
        public Task<IReadOnlyList<string>> ListVersionsAsync(string key, CancellationToken ct) => throw new InvalidOperationException("no history here");

        public Task<Stream> OpenVersionAsync(string key, string versionId, CancellationToken ct) => throw new InvalidOperationException("no history here");
    }

    private static (PublishRaceSetup Setup, Bucket Bucket, Spactl Spactl) World(TimeSpan lag, Func<string[], int?>? answer = null, bool seeStatuses = true)
    {
        S3Statuses statuses = new();
        Bucket bucket = new(seeStatuses ? statuses : new S3Statuses());
        Spactl spactl = new(lag) { Answer = answer };
        PublishRaceSetup setup = new(spactl.RunAsync, bucket, statuses, Shell,
            (name, _) => Task.FromResult<(Step, SessionCookies?)>((new Step(name, ClientTrace.Fresh().TraceId, DateTimeOffset.UtcNow, 302), new SessionCookies("a=b"))),
            async (url, _, ct) =>
            {
                string file = url.AbsolutePath[$"/fragments/{Orders.FragmentId}/".Length..];
                StoredObject? stored = await bucket.Inner.GetAsync($"{PublishRaceDrive.Namespace(AppId, Orders.FragmentId)}releases/{spactl.Active}/{file}", null, ct);
                if (stored?.Body is not { } body)
                {
                    return (404, []);
                }

                using MemoryStream copy = new();
                await body.CopyToAsync(copy, ct);
                return (200, copy.ToArray());
            },
            "outputs.json", "platform.json", TimeSpan.FromSeconds(1))
        { Delay = (_, _) => Task.CompletedTask };
        return (setup, bucket, spactl);
    }

    [Fact]
    public async Task Two_publishes_held_at_the_claim_race_once_with_different_bytes_and_both_complete_with_the_same()
    {
        // Mutation: handing spactl setup.Store in place of the ClaimHold in PublishRaceDrive.PublishAsync lets the first
        // run claim before the second has started (it starts 300 ms late here), and fails the first assertion.
        (PublishRaceSetup setup, Bucket bucket, Spactl spactl) = World(TimeSpan.FromMilliseconds(300));

        (PublishRaceRecord record, _) = await new PublishRaceDrive(setup).RunAsync(AppId, Orders, "20261124120000", Ct);

        Assert.True(bucket.Claims.Min() >= spactl.Starts.Take(2).Max(), "a claim reached the bucket before both publishes had started");
        RowResult result = FragmentsObserver.PublishRaces(record);
        Assert.True(result.Verdict == Verdict.Passed, result.Message);
        PublishRace different = record.Variants.Single(each => each.Variant == "different");
        Assert.Contains(different.Runs, run => run is { Completed: false, RefusedWith: 412 });
        Assert.All(record.Variants.Single(each => each.Variant == "same").Runs, run => Assert.True(run.Completed));
    }

    [Fact]
    public async Task The_winner_is_activated_for_its_url_and_the_earlier_release_is_activated_again_last()
    {
        // Mutation: dropping the restore from PublishRaceDrive.ServeWinnerAsync leaves the winner live and fails the last assertion.
        (PublishRaceSetup setup, _, Spactl spactl) = World(TimeSpan.Zero);

        await new PublishRaceDrive(setup).RunAsync(AppId, Orders, "20261124120000", Ct);

        string[][] commands = [.. spactl.Commands];
        Assert.Equal(4, commands.Count(command => command is ["fragment", "publish", AppId, "orders", _, _, "--entry", "entry.js", "--outputs", "outputs.json"]));
        string[][] activations = [.. commands.Where(command => command is ["fragment", "activate", ..])];
        Assert.Equal(2, activations.Length);
        Assert.StartsWith("race-20261124120000-different-", activations[0][4], StringComparison.Ordinal);
        Assert.Equal(["fragment", "activate", AppId, "orders", Orders.Release, "--config", "platform.json", "--outputs", "outputs.json"], activations[1]);
        Assert.Equal(Orders.Release, spactl.Active);
    }

    [Fact]
    public async Task A_read_that_throws_still_activates_the_earlier_release_and_the_failure_reaches_the_row()
    {
        // Mutation: running the restore only after a work that answered (Restoring.RunAsync's catch dropped) leaves the
        // winner live here and fails the last assertion.
        (PublishRaceSetup setup, _, Spactl spactl) = World(TimeSpan.Zero);
        PublishRaceSetup failing = setup with { Read = (_, _, _) => throw new HttpRequestException("the tunnel closed") };

        await Assert.ThrowsAsync<HttpRequestException>(() => new PublishRaceDrive(failing).RunAsync(AppId, Orders, "20261124120000", Ct));

        Assert.Equal(Orders.Release, spactl.Active);
    }

    [Fact]
    public async Task A_url_that_always_answers_401_is_read_until_the_registrys_bound_and_the_row_says_what_it_last_answered()
    {
        // Mutation: leaving LastStatus out of the race PublishRaceDrive.RunAsync records says the URL was not read; keeping
        // the first status in place of the last says 404.
        (PublishRaceSetup setup, _, Spactl spactl) = World(TimeSpan.Zero);
        ManualClock clock = new(DateTimeOffset.UnixEpoch);
        int reads = 0;
        setup = setup with
        {
            Read = (_, _, _) => Task.FromResult<(int, byte[])>((++reads == 1 ? 404 : 401, [])),
            Clock = clock,
            Delay = (by, _) =>
            {
                clock.Advance(by);
                return Task.CompletedTask;
            },
        };

        (PublishRaceRecord record, _) = await new PublishRaceDrive(setup).RunAsync(AppId, Orders, "20261124120000", Ct);

        Assert.Equal("not proved: the winner's URL last answered 401", FragmentsObserver.PublishRaces(record).Message);

        // 1 s of propagation and 30 s more, a read every 5 s from the start.
        Assert.Equal(8, reads);
        Assert.Equal(Orders.Release, spactl.Active);
    }

    [Theory]
    [InlineData(3, "the winner's activation exited 3")]
    [InlineData(null, "the winner's activation stopped by an exception")]
    public async Task A_winner_that_was_not_activated_is_named_with_its_exit_and_its_url_is_not_read(int? exit, string reason)
    {
        // Mutation: recording no failed activation in PublishRaceDrive.ServeWinnerAsync says the URL was not read.
        (PublishRaceSetup setup, _, _) = World(TimeSpan.Zero);
        SpactlRun spactl = setup.Spactl;
        setup = setup with
        {
            Spactl = (arguments, store, ct) => arguments is ["fragment", "activate", _, _, string release, ..] && release != Orders.Release
                ? Task.FromResult(exit)
                : spactl(arguments, store, ct),
            Read = (_, _, _) => throw new InvalidOperationException("the URL of a release that is not live was read"),
        };

        (PublishRaceRecord record, _) = await new PublishRaceDrive(setup).RunAsync(AppId, Orders, "20261124120000", Ct);

        RowResult result = FragmentsObserver.PublishRaces(record);
        Assert.Equal((Verdict.NotProved, $"{reason}; {SpactlErrors.Where}"), (result.Verdict, result.Reason));
    }

    [Fact]
    public async Task A_restore_that_fails_is_the_rows_failure_naming_the_release_to_activate_by_hand()
    {
        // Mutation: ignoring the restore's exit in PublishRaceDrive.ServeWinnerAsync answers a record here and fails this test.
        (PublishRaceSetup setup, _, _) = World(TimeSpan.Zero,
            args => args is ["fragment", "activate", _, _, string release, ..] && release == Orders.Release ? 1 : null);

        InvalidOperationException refused = await Assert.ThrowsAsync<InvalidOperationException>(() => new PublishRaceDrive(setup).RunAsync(AppId, Orders, "20261124120000", Ct));

        Assert.Contains("to release f1 exited 1", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_loser_with_an_object_for_the_key_fails_the_row()
    {
        // Mutation: dropping the loser's read from PublishRaceDrive.RunAsync records the winner's digest here and passes.
        (PublishRaceSetup setup, Bucket bucket, _) = World(TimeSpan.Zero);
        setup = setup with { Store = new StrayLoser(bucket) };
        (PublishRaceRecord record, _) = await new PublishRaceDrive(setup).RunAsync(AppId, Orders, "20261124120000", Ct);

        Assert.Equal(Verdict.Failed, FragmentsObserver.PublishRaces(record).Verdict);
    }

    [Fact]
    public async Task A_losers_refusal_is_the_status_s3_answered_never_spactls_exit()
    {
        // Mutation: setting RefusedWith to 412 whenever a run exits non-zero (PublishRaceDrive.PublishAsync) passes the
        // record here, where S3's answer was never seen, and fails this test.
        (PublishRaceSetup setup, _, _) = World(TimeSpan.Zero, seeStatuses: false);

        (PublishRaceRecord record, _) = await new PublishRaceDrive(setup).RunAsync(AppId, Orders, "20261124120000", Ct);

        Assert.Contains(record.Variants.Single(each => each.Variant == "different").Runs, run => run is { Completed: false, RefusedWith: null });
        Assert.Equal(Verdict.NotProved, FragmentsObserver.PublishRaces(record).Verdict);
    }

    [Fact]
    public async Task A_run_whose_rival_never_reaches_the_barrier_stops_and_is_recorded_as_not_completed()
    {
        // Mutation: recording a run's Completed as `exit is null or 0` in PublishRaceDrive.PublishAsync records the stopped
        // run as completed and fails the first assertion.
        const string rival = "race-20261124120000-different-b";
        (PublishRaceSetup setup, _, _) = World(TimeSpan.Zero,
            args => args is ["fragment", "publish", _, _, _, string release, ..] && release == rival ? 1 : null);
        setup = setup with { Spactl = PublishRaceSetup.Stopping(setup.Spactl, kept.Errors), Barrier = TimeSpan.FromMilliseconds(100) };

        (PublishRaceRecord record, _) = await new PublishRaceDrive(setup).RunAsync(AppId, Orders, "20261124120000", Ct);

        PublishRace different = record.Variants.Single(each => each.Variant == "different");
        Assert.Null(different.Runs[0].Completed);
        Assert.False(different.Runs[1].Completed);
        Assert.Null(different.StoredSha256);
        RowResult result = FragmentsObserver.PublishRaces(record);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("a publish run's outcome was not recorded", result.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_claim_whose_rival_never_arrives_stops_inside_the_barriers_bound_and_other_writes_pass()
    {
        // Mutation: widening ClaimHold's bound (WaitAsync(wait * 1000, ct)) leaves the put waiting
        // past ten seconds and fails the first assertion.
        InMemoryObjectStore store = new();
        ClaimHold hold = new(store, "apps/shell/fragments/orders/claims/assets/x.js", 2, TimeSpan.FromMilliseconds(100));

        Task<bool> put = hold.PutAsync(hold.ClaimKey, new MemoryStream([1]), null, Ct);
        Assert.Same(put, await Task.WhenAny(put, Task.Delay(TimeSpan.FromSeconds(10), Ct)));
        await Assert.ThrowsAsync<TimeoutException>(() => put);

        Assert.True(await hold.PutAsync("apps/shell/fragments/orders/releases/a/entry.js", new MemoryStream([1]), null, Ct));
        Assert.Equal(1, hold.Arrived);
    }

    [Fact]
    public async Task The_sdks_put_goes_through_the_statuses_and_a_412_is_read_against_the_run_that_sent_it()
    {
        // Mutation: dropping `HttpClientFactory = statuses` from PublishRaceSetup.Config sends the PUT past the tap, so
        // RefusalOf answers null and this test fails.
        int sent = 0;
        S3Statuses statuses = new(() => new Answering(request =>
        {
            Interlocked.Increment(ref sent);
            return new HttpResponseMessage(HttpStatusCode.PreconditionFailed)
            {
                Content = new StringContent("<Error><Code>PreconditionFailed</Code><Message>At least one of the pre-conditions you specified did not hold</Message></Error>", Encoding.UTF8, "application/xml"),
            };
        }));
        AmazonS3Config config = PublishRaceSetup.Config("eu-west-2", statuses);
        config.ServiceURL = "http://127.0.0.1:9";
        config.ForcePathStyle = true;
        config.MaxErrorRetry = 0;
        config.AuthenticationRegion = "eu-west-2";
        using AmazonS3Client client = new(new BasicAWSCredentials("AKIDEXAMPLE", "example"), config);
        S3ObjectStore store = new(client, "cell-bucket");
        const string claim = "apps/shell/fragments/orders/claims/assets/x.js";

        bool created = await statuses.WithinAsync("race-b", () => store.PutAsync(claim, new MemoryStream([1, 2, 3]), null, Ct));

        Assert.False(created);
        Assert.True(sent > 0);
        Assert.Equal(412, statuses.RefusalOf(claim, "race-b"));
        Assert.Null(statuses.RefusalOf(claim, "race-a"));
    }

    // ---- spactl's own error, kept (#1935) ----

    /// <summary>A store whose every read throws what spactl does not handle.</summary>
    private sealed class ThrowingStore(Exception thrown) : IObjectStore
    {
        public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct) => throw thrown;

        public Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct) => throw thrown;
    }

    private sealed class StoreBrokeException(string message) : Exception(message);

    [Fact]
    public async Task A_command_spactl_refuses_leaves_spactls_own_message_its_first_two_words_and_its_exit_in_the_file()
    {
        // Mutation: giving spactl TextWriter.Null for its error writer in PublishRaceSetup.SpactlAsync loses its message.
        int? exit = await PublishRaceSetup.InProcess(kept.Errors)(["app", "show", "shell", "--bucket", "cell-bucket"], new InMemoryObjectStore(), Ct);

        Assert.Equal(1, exit);
        Assert.Matches(@"\A\d{4}-\d\d-\d\dT\S+\+00:00 spactl app show exited 1\nThere is no live registry at registry/registry\.json: nothing to read back\. Write the first one with registry apply or app add\.\n\n\z", kept.Text);
        Assert.DoesNotContain("cell-bucket", kept.Text, StringComparison.Ordinal);
        Assert.Equal("", kept.Output.ToString());
    }

    [Fact]
    public async Task A_command_spactl_completes_leaves_no_entry()
    {
        // Mutation: dropping `and not 0` from PublishRaceSetup.Keeping writes an entry for a run that exited 0.
        SpactlRun run = PublishRaceSetup.Keeping((_, _, _, _) => Task.FromResult<int?>(0), kept.Errors);

        Assert.Equal(0, await run(["app", "add"], new InMemoryObjectStore(), Ct));

        Assert.False(File.Exists(kept.Path));
    }

    [Fact]
    public async Task A_run_that_throws_leaves_its_type_and_screened_message_in_the_file_and_its_type_alone_on_the_output()
    {
        // Mutation: printing stopped.Message after the type in SpactlErrors.StoppedAsync fails the output's assertion.
        const string message = "the read of https://bucket.example.test/registry.json?state=canary-state stopped";

        int? exit = await PublishRaceSetup.InProcess(kept.Errors)(["app", "show", "shell", "--bucket", "cell-bucket"], new ThrowingStore(new StoreBrokeException(message)), Ct);

        Assert.Null(exit);
        Assert.EndsWith(" spactl app show stopped with StoreBrokeException\nthe read of https://bucket.example.test/registry.json stopped\n\n", kept.Text, StringComparison.Ordinal);
        Assert.Equal("spactl app show stopped with StoreBrokeException" + Environment.NewLine, kept.Output.ToString());
    }

    [Theory]
    [InlineData("eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.Y2FuYXJ5", "eyJhbGciOiJSUzI1NiJ9", "[redacted]")]
    [InlineData("CfDJ8canary-continuation", "canary", "withheld: the text held a data-protection payload")]
    [InlineData("__Host-spa-session=canary", "canary", "withheld: the text held a __Host- cookie")]
    [InlineData("https://shell.example.test/signin-oidc?code=canary-code&state=canary-state", "canary", "https://shell.example.test/signin-oidc")]
    [InlineData("/signin-oidc?code=canary-code&state=canary-state", "canary", "withheld: the text held a query parameter")]
    [InlineData("AKIA" + "CANARY234567", "CANARY234567", "withheld: the text held an AWS access key id")]
    [InlineData("ASIA" + "CANARY234567CANARY", "CANARY234567", "withheld: the text held an AWS access key id")]
    public async Task No_canary_in_spactls_error_reaches_the_file_the_output_or_the_levers_failure(string leaked, string canary, string left)
    {
        // Mutation: writing the text without FragmentsEvidence.Screened in SpactlErrors.KeepAsync puts every canary in the file.
        SpactlRun run = PublishRaceSetup.Keeping(async (_, _, error, _) =>
        {
            await error.WriteLineAsync($"refused over {leaked} here");
            return 1;
        }, kept.Errors);
        O1Lever lever = new(run, new InMemoryObjectStore(), [], new Dictionary<string, string>(StringComparer.Ordinal), 0, "platform.json", "outputs.json", TimeSpan.Zero);

        InvalidOperationException failed = await Assert.ThrowsAsync<InvalidOperationException>(() => lever.WriteAsync(0, Ct));

        Assert.Contains(" spactl app add exited 1\n", kept.Text, StringComparison.Ordinal);
        Assert.Contains(left, kept.Text, StringComparison.Ordinal);
        Assert.DoesNotContain(canary, kept.Text, StringComparison.Ordinal);
        Assert.DoesNotContain(canary, kept.Output.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(canary, failed.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Two_runs_that_fail_at_the_same_time_leave_two_whole_entries()
    {
        // Mutation: dropping the lock from FragmentsEvidence.Append loses or mixes an entry in some of the rounds.
        const int rounds = 100;
        using Barrier together = new(2);
        SpactlErrors errors = new(new FragmentsEvidence(kept.Directory, new Meeting(together)), kept.Output);
        string[] texts = [new('a', 1900), new('b', 1900)];
        async Task FailAsync(string text)
        {
            SpactlRun run = PublishRaceSetup.Keeping(async (_, _, error, _) =>
            {
                await error.WriteAsync(text);
                return 1;
            }, errors);
            for (int round = 0; round < rounds; round++)
            {
                Assert.Equal(1, await run(["fragment", "publish"], new InMemoryObjectStore(), Ct));
            }
        }

        await Task.WhenAll(texts.Select(text => Task.Factory.StartNew(() => FailAsync(text), Ct, TaskCreationOptions.LongRunning, TaskScheduler.Default).Unwrap()));

        Assert.Equal("", kept.Output.ToString());
        string[] entries = kept.Text.Split("\n\n", StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal(2 * rounds, entries.Length);
        Assert.All(entries, entry => Assert.Matches(@"\A\S+ spactl fragment publish exited 1\n(a{1900}|b{1900})\z", entry));
        Assert.All(texts, text => Assert.Equal(rounds, entries.Count(entry => entry.EndsWith(text, StringComparison.Ordinal))));
    }

    /// <summary><c>git check-ignore</c> answering ignored to both runs at the same moment, so their appends start together.</summary>
    private sealed class Meeting(Barrier together) : ICommandRunner
    {
        public Task<CommandResult> RunAsync(Command command, CancellationToken ct)
        {
            together.SignalAndWait(TimeSpan.FromSeconds(30), ct);
            return Task.FromResult(new CommandResult(0, ""));
        }
    }

    [Fact]
    public async Task A_directory_git_does_not_ignore_gets_no_file_and_the_failed_append_leaves_the_exit_and_prints_its_type()
    {
        // Mutation: dropping RefuseUnlessIgnoredAsync from FragmentsEvidence.AppendAsync writes the file here; dropping the
        // catch from SpactlErrors.KeepAsync throws in place of the exit.
        using KeptErrors unignored = new(ignored: false);

        int? exit = await PublishRaceSetup.InProcess(unignored.Errors)(["app", "show", "shell", "--bucket", "cell-bucket"], new InMemoryObjectStore(), Ct);

        Assert.Equal(1, exit);
        Assert.Empty(Directory.GetFileSystemEntries(unignored.Directory));
        Assert.Equal("spactl's error was not kept in spactl-errors.txt: InvalidOperationException" + Environment.NewLine, unignored.Output.ToString());

        // A run that throws keeps its own answer too.
        Assert.Null(await PublishRaceSetup.InProcess(unignored.Errors)(["app", "show", "shell", "--bucket", "cell-bucket"], new ThrowingStore(new StoreBrokeException("gone")), Ct));
    }

    [Fact]
    public async Task The_restores_failure_names_the_file_and_never_the_arn_spactls_error_holds()
    {
        // Mutation: PublishRaceSetup.Keeping throwing spactl's text in place of answering its exit puts the ARN in the failure;
        // dropping SpactlErrors.Where from the restore's failure leaves the file unnamed. Each fails this test.
        (PublishRaceSetup setup, _, Spactl spactl) = World(TimeSpan.Zero);
        setup = setup with
        {
            Spactl = PublishRaceSetup.Keeping(async (arguments, store, error, ct) =>
            {
                if (arguments is ["fragment", "activate", _, _, string release, ..] && release == Orders.Release)
                {
                    await error.WriteLineAsync(KeptErrors.ArnError);
                    return 1;
                }

                return await spactl.RunAsync(arguments, store, ct);
            }, kept.Errors),
        };

        InvalidOperationException failed = await Assert.ThrowsAsync<InvalidOperationException>(() => new PublishRaceDrive(setup).RunAsync(AppId, Orders, "20261124120000", Ct));

        Assert.Contains("spactl fragment activate to release f1 exited 1", failed.Message, StringComparison.Ordinal);
        kept.AssertKeptTheArnAndNamedTheFile(failed);
    }

    private sealed class Answering(Func<HttpRequestMessage, HttpResponseMessage> answer) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(answer(request));
    }
}

/// <summary>A recorder of spactl's errors over a directory of the test's own, which git answers as ignored or not (#1935).</summary>
internal sealed class KeptErrors : IDisposable
{
    /// <summary>An AWS refusal of the kind spactl prints: it names an ARN, which the screen leaves in.</summary>
    public const string ArnError = "S3 refused the request: AccessDenied User: arn:aws:sts::123456789012:assumed-role/sitting/adopter is not authorized";

    public KeptErrors(bool ignored = true) =>
        Errors = new SpactlErrors(new FragmentsEvidence(Directory, RecordedRunner.WithExits(_ => new CommandResult(ignored ? 0 : 1, ""))), Output);

    public string Directory { get; } = System.IO.Directory.CreateTempSubdirectory("spa-e2e-spactl-errors-").FullName;

    public string Path => System.IO.Path.Combine(Directory, "spactl-errors.txt");

    public StringWriter Output { get; } = new();

    public SpactlErrors Errors { get; }

    public string Text => File.ReadAllText(Path);

    public void AssertKeptTheArnAndNamedTheFile(Exception failed)
    {
        Assert.Contains(ArnError, Text, StringComparison.Ordinal);
        Assert.DoesNotContain("arn:", failed.ToString(), StringComparison.Ordinal);
        Assert.Contains("spactl's error is in spactl-errors.txt", failed.Message, StringComparison.Ordinal);
        Assert.Equal("", Output.ToString());
    }

    public void Dispose()
    {
        Output.Dispose();
        System.IO.Directory.Delete(Directory, recursive: true);
    }
}
