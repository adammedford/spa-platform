using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Gateway.E2ETests.Stack;
using Platform.Abstractions;
using Platform.Testing;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// The two drives #1411 wrote last, O5's import-map cases and O13's refusals (<see cref="FragmentsBrowserRows"/>),
/// against scripted engines, a recording of spactl over an in-memory store, and <see cref="RecordedRunner"/> for the
/// AWS CLI. The O5 engines admit a page's map by the hashes of the entry spactl last wrote, as CSP does; the O13 ones
/// give each profile its own session. No browser, no AWS. Each test names in its body the mutation that turns it red.
/// </summary>
public sealed class ImportMapAndRefusalsTests : IDisposable
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly HarnessAppUrl Shell = new(new Uri("https://shell.spa-poc.test:8443/"));

    private static readonly Cell Cell = FragmentsObserverTests.Cell;

    /// <summary>N-16's kind of canary: a data-protection payload, as a continuation is.</summary>
    private const string Canary = "CfDJ8canary-continuation-0123456789";

    private readonly string directory = Directory.CreateTempSubdirectory("spa-e2e-refusals-").FullName;

    public void Dispose() => Directory.Delete(directory, recursive: true);

    private sealed class Engines(IReadOnlyList<IEngine> launched) : IEngines
    {
        public Task<(IReadOnlyList<IEngine> Launched, IReadOnlyList<string> Refused)> LaunchAsync(IReadOnlyList<string> names, CancellationToken ct) =>
            Task.FromResult<(IReadOnlyList<IEngine>, IReadOnlyList<string>)>(([.. launched.Where(engine => names.Contains(engine.Name))],
                [.. names.Where(name => launched.All(engine => engine.Name != name)).Select(name => $"{name}: did not launch in the test")]));

        public Task<(IReadOnlyList<IEngine> Launched, IReadOnlyList<string> Refused)> LaunchWithFirefoxLogAsync(IReadOnlyList<string> names, CancellationToken ct) =>
            throw new NotSupportedException("O13's chain row alone turns Firefox's network log on (#2071).");

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    // ---- O5 ----

    private static JsonObject Definition() =>
        (JsonObject)JsonNode.Parse(File.ReadAllText(Path.Combine(Gateway.TestHarness.FixtureFiles.RepositoryRoot, "fixtures", "fragments", "shell.json")))!;

    private static readonly string[] FixtureIds = [.. Definition()["fragments"]!.AsArray().Select(fragment => fragment!["fragmentId"]!.GetValue<string>())];

    private const string StartRelease = "fixture-0123456789ab";

    private const string LiveHash = "'sha256-sQ92vDRNjCMPx8t5f/pkfFgrSEw5bmQXF4fOCmWL9wg='";

    /// <summary>The live registry: the shell at its seeded release with the fixture's first two fragments.</summary>
    private static JsonObject Registry() => new()
    {
        ["revision"] = 41,
        ["apps"] = new JsonArray(new JsonObject
        {
            ["appId"] = "shell",
            ["release"] = StartRelease,
            ["csp"] = new JsonObject { ["script-src"] = new JsonArray(LiveHash) },
            ["fragments"] = new JsonArray([.. FixtureIds.Take(2).Select(id => new JsonObject { ["fragmentId"] = id, ["release"] = id + "-r1" })]),
        }),
    };

    /// <summary>spactl as O5 runs it: a publish keeps the release's files, an app add the entry's release and script-src.</summary>
    private sealed class Spactl
    {
        public List<string[]> Commands { get; } = [];

        public Dictionary<string, Dictionary<string, byte[]>> Published { get; } = new(StringComparer.Ordinal);

        public string Release { get; private set; } = StartRelease;

        public IReadOnlyList<string> ScriptSrc { get; private set; } = [LiveHash];

        /// <summary>The commands spactl refuses, with exit 1, as its write check refuses a document.</summary>
        public Func<IReadOnlyList<string>, bool> Refuses { get; init; } = _ => false;

        public async Task<int?> RunAsync(IReadOnlyList<string> arguments, IObjectStore store, CancellationToken ct)
        {
            Commands.Add([.. arguments]);
            if (Refuses(arguments))
            {
                return 1;
            }

            if (arguments is ["release", "publish", _, string root, string release, ..])
            {
                Published[release] = Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories)
                    .ToDictionary(file => Path.GetRelativePath(root, file).Replace('\\', '/'), File.ReadAllBytes, StringComparer.Ordinal);
                return 0;
            }

            JsonObject definition = (JsonObject)JsonNode.Parse(await File.ReadAllTextAsync(arguments[2], ct))!;
            Release = arguments[4];
            ScriptSrc = [.. ((definition["csp"]?["script-src"] as JsonArray) ?? []).Select(source => source!.GetValue<string>())];
            return 0;
        }
    }

    /// <summary>A page's map, as the HTML parser reads it: between the one importmap tag and its end, CR LF made LF.</summary>
    private static string? MapOf(byte[] page)
    {
        string html = Encoding.UTF8.GetString(page).Replace("\r\n", "\n", StringComparison.Ordinal);
        int open = html.IndexOf("<script type=\"importmap\">", StringComparison.Ordinal);
        return open < 0 ? null : html[(open + "<script type=\"importmap\">".Length)..html.IndexOf("</script>", open, StringComparison.Ordinal)];
    }

    private static bool Admits(IEnumerable<string> sources, string map)
    {
        byte[] text = Encoding.UTF8.GetBytes(map);
        string[] hashes = [$"'sha256-{Convert.ToBase64String(SHA256.HashData(text))}'", $"'sha384-{Convert.ToBase64String(SHA384.HashData(text))}'"];
        return sources.Any(hashes.Contains);
    }

    /// <summary>
    /// An engine on the cell as spactl last left it, behind the shell gate: a profile opens signed out, a sign-in
    /// that fills the provider's form makes the profile's session and lands on <c>returnUrl</c> unless
    /// <see cref="Lands"/> is false, when it makes the session and lands nowhere, as the real engine's sign-in does when
    /// the provider's redirect back sets the cookie and the wait for <c>returnUrl</c> then fails; a page without a
    /// session is challenged to the provider, and a page of the live release loads in a signed-in
    /// profile, its specifier importing only where CSP admits its map.
    /// </summary>
    private sealed class MapEngine(string name, Spactl spactl) : IEngine, IEnginePage
    {
        private byte[]? page;

        private bool session;

        public string Name => name;

        public string Version => "1.0";

        public bool Lands { get; init; } = true;

        public List<object?> Probed { get; } = [];

        public Task<IEnginePage> OpenAsync(CancellationToken ct)
        {
            session = false;
            page = null;
            return Task.FromResult<IEnginePage>(this);
        }

        public Task<Navigation> NavigateAsync(Uri url, bool fill, string landed, CancellationToken ct)
        {
            Hop provider = new(200, "/authorize", true, "cross-site", "navigate", "document");
            if (url.AbsolutePath == "/bff/login")
            {
                session = fill;
                return Task.FromResult(session && Lands
                    ? new Navigation([new(302, url.AbsolutePath, false, "none", "navigate", "document"), new(200, landed, false, "same-origin", "navigate", "document")], landed, true)
                    : new Navigation([new(302, url.AbsolutePath, false, "none", "navigate", "document"), provider], null, true));
            }

            if (!session)
            {
                page = null;
                return Task.FromResult(new Navigation([new(302, url.AbsolutePath, false, "none", "navigate", "document"), provider], null, false));
            }

            page = spactl.Published.TryGetValue(spactl.Release, out Dictionary<string, byte[]>? files) && files.TryGetValue(url.AbsolutePath.TrimStart('/'), out byte[]? found) ? found : null;
            return Task.FromResult(page is null ? new Navigation([new(404, url.AbsolutePath, false, "none", "navigate", "document")], null, false) : new Navigation([new(200, url.AbsolutePath, false, "none", "navigate", "document")], url.AbsolutePath, false));
        }

        public Task<JsonElement> EvaluateAsync(string script, object? argument, CancellationToken ct)
        {
            Assert.Equal(ImportMapCases.ProbeScript, script);
            Probed.Add(argument);
            bool loaded = MapOf(page!) is { } map && Admits(spactl.ScriptSrc, map) && map.Contains($"\"{argument}\"", StringComparison.Ordinal);
            return Task.FromResult(JsonSerializer.SerializeToElement(new { loaded }));
        }

        public Task ForgetGatewayAsync(CancellationToken ct) => Task.CompletedTask;

        public Task<(Navigation Navigation, HeldStep? Held)> NavigateHoldingAsync(Uri url, bool fill, string landed, CancellationToken ct) =>
            throw new NotSupportedException("O5 holds no chain step.");

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    /// <summary>The cell's answers hold only the live registry, so any other read fails as unscripted.</summary>
    private static RecordedRunner RegistryRunner() => new CellAnswers().WithRegistry(Registry()).Runner();

    private static O5Lever Lever(Spactl spactl, RecordedRunner runner) => Lever(spactl.RunAsync, runner);

    private static O5Lever Lever(SpactlRun spactl, RecordedRunner runner) =>
        new(spactl, new InMemoryObjectStore(), new FragmentsReaders(Cell, runner), "shell", Definition(),
            Path.Combine(Gateway.TestHarness.FixtureFiles.RepositoryRoot, "fixtures", "spa", "shell"), "o5-20261129120000", "platform.json", "outputs.json", TimeSpan.Zero);

    [Fact]
    public async Task O5_publishes_the_four_pages_writes_their_hashes_loads_each_in_each_engine_and_puts_the_entry_back()
    {
        // Mutation: hashing the CR LF map as authored, without making CR LF into LF (ImportMapCases.Page), leaves the
        // crlf-with-lf-hash-loads page blocked in every engine and fails the verdict.
        Spactl spactl = new();
        RecordedRunner runner = RegistryRunner();
        O5Lever lever = Lever(spactl, runner);
        MapEngine[] engines = [new("chromium", spactl), new("firefox", spactl), new("webkit", spactl)];
        TimeSpan? waited = null;
        FragmentsBrowserRows rows = new(new Engines(engines), Shell) { Delay = (by, _) => { waited = by; return Task.CompletedTask; } };

        (ImportMapRecord record, IReadOnlyList<string> agents) = await rows.ImportMapAsync(lever, Ct);

        RowResult result = FragmentsObserver.ImportMap(record, agents);
        Assert.True(result.Verdict == Verdict.Passed, result.Message);
        Assert.Equal(["chromium 1.0", "firefox 1.0", "webkit 1.0"], agents);
        Assert.Equal(12, record.Cases.Count);
        Assert.Equal(lever.Propagation, waited);
        (string program, string[] read) = Assert.Single(runner.Calls);
        Assert.Equal("aws", program);
        Assert.Equal(["s3", "cp", $"s3://{Cell.Bucket}/registry/registry.json", "-", "--region", Cell.Region], read);

        // The publish: the seed's site with the four pages and their module beside its index.html, the CR LF page alone CR LF.
        Assert.Equal(["release", "publish", "shell", spactl.Commands[0][3], "o5-20261129120000", "--outputs", "outputs.json"], spactl.Commands[0]);
        Dictionary<string, byte[]> files = spactl.Published["o5-20261129120000"];
        Assert.Contains("index.html", files.Keys);
        Assert.Contains("bff-client.js", files.Keys);
        Assert.All(FragmentsObserver.MapCases.Keys, name => Assert.Contains(name + ".html", files.Keys));
        Assert.Equal(ImportMapCases.ModuleText, Encoding.UTF8.GetString(files[ImportMapCases.Module]));
        Assert.All(FragmentsObserver.MapCases.Keys, name =>
            Assert.Equal(name == "crlf-with-lf-hash-loads", Encoding.UTF8.GetString(files[name + ".html"]).Contains("\r\n", StringComparison.Ordinal)));

        // The write: the live script-src with the strict, LF and sha384 sources, and none admitting the wrong page.
        Assert.Equal(["app", "add", spactl.Commands[1][2], "--release", "o5-20261129120000", "--config", "platform.json", "--outputs", "outputs.json"], spactl.Commands[1]);
        string[] written = [.. JsonNode.Parse(lever.Written[0])!["csp"]!["script-src"]!.AsArray().Select(source => source!.GetValue<string>())];
        Assert.Equal(4, written.Length);
        Assert.Contains(LiveHash, written);
        Assert.Contains(written, source => source.StartsWith("'sha384-", StringComparison.Ordinal));
        Assert.All(["strict-sha256-loads", "crlf-with-lf-hash-loads", "sha384-admits"], name => Assert.True(Admits(written, MapOf(files[name + ".html"])!), name));
        Assert.False(Admits(written, MapOf(files["wrong-hash-blocked.html"])!));

        // The restore: the entry as the row found it, at its release, with its csp and its two live fragments.
        Assert.Equal(["app", "add", spactl.Commands[2][2], "--release", StartRelease, "--config", "platform.json", "--outputs", "outputs.json"], spactl.Commands[2]);
        Assert.Equal(3, spactl.Commands.Count);
        JsonNode restored = JsonNode.Parse(lever.Written[1])!;
        Assert.Equal([LiveHash], restored["csp"]!["script-src"]!.AsArray().Select(source => source!.GetValue<string>()));
        Assert.Equal(FixtureIds.Take(2), restored["fragments"]!.AsArray().Select(fragment => fragment!["fragmentId"]!.GetValue<string>()));
        Assert.Equal(StartRelease, spactl.Release);
        Assert.Equal([LiveHash], spactl.ScriptSrc);
        Assert.Equal(FragmentsObserver.MapCases.Keys.Select(name => (object?)$"o5/{name}"), engines[0].Probed);
    }

    [Fact]
    public async Task O5_puts_the_entry_back_when_its_write_is_refused_and_names_an_engine_that_did_not_launch()
    {
        // Mutation: naming only the launched engines in FragmentsBrowserRows.AgentsOf passes the record below without
        // Firefox and fails the verdict assertion; dropping the restore from ImportMapAsync fails the last.
        Spactl spactl = new();
        O5Lever lever = Lever(spactl, RegistryRunner());
        FragmentsBrowserRows rows = new(new Engines([new MapEngine("chromium", spactl), new MapEngine("webkit", spactl)]), Shell) { Delay = (_, _) => Task.CompletedTask };

        (ImportMapRecord record, IReadOnlyList<string> agents) = await rows.ImportMapAsync(lever, Ct);

        Assert.Equal(["chromium 1.0", "webkit 1.0", "firefox (not launched)"], agents);
        RowResult result = FragmentsObserver.ImportMap(record, agents);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("missing for firefox (not launched)", result.Message, StringComparison.Ordinal);

        Spactl refusing = new() { Refuses = arguments => arguments is ["app", "add", _, "--release", "o5-20261129120000", ..] };
        InvalidOperationException failed = await Assert.ThrowsAsync<InvalidOperationException>(() => rows.ImportMapAsync(Lever(refusing, RegistryRunner()), Ct));
        Assert.Contains("exited 1", failed.Message, StringComparison.Ordinal);
        Assert.Equal(["app", "add", refusing.Commands[^1][2], "--release", StartRelease, "--config", "platform.json", "--outputs", "outputs.json"], refusing.Commands[^1]);
    }

    [Fact]
    public async Task O5s_failure_names_the_command_its_exit_and_the_file_and_never_the_arn_spactls_error_holds()
    {
        // Mutation: PublishRaceSetup.Keeping throwing spactl's text in place of answering its exit puts the ARN in the failure;
        // dropping SpactlErrors.Where from O5Lever.RunAsync's failure leaves the file unnamed. Each fails this test.
        using KeptErrors kept = new();
        SpactlRun refusing = PublishRaceSetup.Keeping(async (_, _, error, _) =>
        {
            await error.WriteLineAsync(KeptErrors.ArnError);
            return 1;
        }, kept.Errors);
        O5Lever lever = Lever(refusing, RegistryRunner());
        await lever.StartAsync(Ct);

        InvalidOperationException failed = await Assert.ThrowsAsync<InvalidOperationException>(() => lever.RestoreAsync(Ct));

        Assert.StartsWith($"spactl app add of shell at release {StartRelease} exited 1; ", failed.Message, StringComparison.Ordinal);
        kept.AssertKeptTheArnAndNamedTheFile(failed);
    }

    [Fact]
    public async Task O5_loads_no_page_in_an_engine_whose_sign_in_does_not_land_and_reports_its_cases_not_proved()
    {
        // Mutation: loading the case pages whether or not the sign-in landed (ImportMapAsync without its gate on
        // Landed) loads them in firefox, whose sign-in made a session but landed nowhere, probes each one there, and
        // the row passes on a sign-in that never landed: the verdict assertion fails, Passed for NotProved.
        Spactl spactl = new();
        O5Lever lever = Lever(spactl, RegistryRunner());
        MapEngine[] engines = [new("chromium", spactl), new("firefox", spactl) { Lands = false }, new("webkit", spactl)];
        FragmentsBrowserRows rows = new(new Engines(engines), Shell) { Delay = (_, _) => Task.CompletedTask };

        (ImportMapRecord record, IReadOnlyList<string> agents) = await rows.ImportMapAsync(lever, Ct);

        RowResult result = FragmentsObserver.ImportMap(record, agents);
        Assert.Equal(Verdict.NotProved, result.Verdict);
        Assert.Contains("missing for firefox 1.0", result.Message, StringComparison.Ordinal);
        Assert.Equal(12, record.Cases.Count);
        Assert.All(record.Cases.Where(each => each.UserAgent == "firefox 1.0"), each => Assert.Null(each.Loaded));
        Assert.All(record.Cases.Where(each => each.UserAgent != "firefox 1.0"), each => Assert.NotNull(each.Loaded));
        Assert.Empty(engines[1].Probed);
        Assert.Equal(StartRelease, spactl.Release);
    }

    // ---- O13's refusals ----

    private static readonly DateTimeOffset Start = new(2026, 11, 29, 12, 0, 0, TimeSpan.Zero);

    /// <summary>What the scripted cell knows: each profile's session_ref by the traces its pages sent, each session's version, and the order of things.</summary>
    private sealed class RefusalCell
    {
        public Dictionary<string, string> RefByTrace { get; } = new(StringComparer.Ordinal);

        public Dictionary<string, long> Versions { get; } = new(StringComparer.Ordinal);

        public List<string> Events { get; } = [];

        public List<HeldStep> Held { get; } = [];

        /// <summary>Each held step's minting: the session it was minted for and when, by its URL.</summary>
        public Dictionary<Uri, (string SessionRef, DateTimeOffset At)> Minted { get; } = [];

        /// <summary>The request lines of the steps sent: the session each went on, when, and its rule.</summary>
        public List<(string SessionRef, DateTimeOffset At, string? Rule)> StepLines { get; } = [];

        /// <summary>Whether a refused step changes the version of the session it was sent with, as a broken refusal would.</summary>
        public bool StepWrites { get; init; }

        /// <summary>A broken session-key check: another session's step is accepted with nothing left to do, under no rule.</summary>
        public bool AcceptsForeign { get; init; }

        /// <summary>A broken expiry check: a step past ChainLifetime is accepted with nothing left to do, under no rule.</summary>
        public bool AcceptsExpired { get; init; }

        /// <summary>The steps' request lines never reach the log.</summary>
        public bool DropsLines { get; init; }

        public int Profiles { get; set; }

        /// <summary>The gateway's answer to a held step as BffFragments.ChainAsync gives it: auth.chain for another session's or an expired continuation, none for a replay.</summary>
        public string? RuleOf(Uri step, string sessionRef, DateTimeOffset now)
        {
            (string minted, DateTimeOffset at) = Minted[step];
            return minted != sessionRef ? (AcceptsForeign ? null : RuleIds.AuthChain)
                : now >= at + FragmentsBounds.ChainLifetime ? (AcceptsExpired ? null : RuleIds.AuthChain)
                : null;
        }

        /// <summary>Each read of the gateway's lines, as it asked for them.</summary>
        public List<LogQuery> LogReads { get; } = [];

        /// <summary>
        /// The cell's answers: the control's line, a request line per session and per step sent, and each
        /// session's item at its version, keyed by its reference; git check-ignore answers ignored.
        /// </summary>
        public RecordedRunner Runner(Step control) => new CellAnswers
        {
            Lines = query =>
            {
                LogReads.Add(query);
                List<CellLine> lines = [FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, control.At, FragmentsObserverTests.RequestLine(control, "health"))];
                foreach ((string trace, string sessionRef) in RefByTrace)
                {
                    lines.Add(FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, Start,
                        FragmentsObserverTests.RequestLine(new Step("session", trace, Start, 200), "bff", sessionRef)));
                }

                foreach ((string sessionRef, DateTimeOffset at, string? rule) in StepLines)
                {
                    JsonObject line = FragmentsObserverTests.RequestLine(new Step("step", ClientTrace.Fresh().TraceId, at, 302), "bff", sessionRef);
                    line["status"] = 302;
                    line["rule"] = rule;
                    lines.Add(FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, at, line));
                }

                return lines;
            },
            SessionItems = scan =>
            {
                Events.Add($"read {scan.KeyPrefix}");
                return [.. Versions.Select(each => new SessionItem(each.Key) { Attributes = new Dictionary<string, object> { ["version"] = each.Value } })];
            },
        }.Runner(command => command switch
        {
            { Program: "git", Arguments: [.., "check-ignore", "-q", "--", _] } => new CommandResult(0, ""),
            _ => throw new InvalidOperationException($"unexpected {command.Program} {string.Join(' ', command.Arguments)}"),
        });
    }

    /// <summary>An engine whose every profile is a session of its own: its sign-in keeps a chain step whose query is the canary, and a step sent again lands on /.</summary>
    private sealed class RefusalEngine(string name, RefusalCell cell, ManualClock clock) : IEngine
    {
        public string Name => name;

        public string Version => "1.0";

        private RefusalCell Cell => cell;

        private ManualClock Clock => clock;

        public Task<IEnginePage> OpenAsync(CancellationToken ct)
        {
            string sessionRef = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{name}-{cell.Profiles++}")))[..12];
            cell.Versions[sessionRef] = 3;
            return Task.FromResult<IEnginePage>(new Page(this, sessionRef));
        }

        private sealed class Page(RefusalEngine engine, string sessionRef) : IEnginePage
        {
            private static readonly Hop[] SignedIn =
                [new(302, "/bff/login", false, "none", "navigate", "document"), new(302, "/oauth2/authorize", true, "cross-site", "navigate", "document"),
                 new(302, "/signin-oidc", false, "cross-site", "navigate", "document"), new(302, "/bff/chain", false, "cross-site", "navigate", "document"),
                 new(200, "/", false, "cross-site", "navigate", "document")];

            public Task<Navigation> NavigateAsync(Uri url, bool fill, string landed, CancellationToken ct)
            {
                if (url.AbsolutePath == FragmentsWorkloads.ChainPath)
                {
                    engine.Cell.Events.Add($"step {engine.Name} {sessionRef}");
                    if (!engine.Cell.DropsLines)
                    {
                        engine.Cell.StepLines.Add((sessionRef, engine.Clock.GetUtcNow(), engine.Cell.RuleOf(url, sessionRef, engine.Clock.GetUtcNow())));
                    }

                    if (engine.Cell.StepWrites)
                    {
                        engine.Cell.Versions[sessionRef]++;
                    }

                    engine.Clock.Advance(TimeSpan.FromSeconds(1));
                    return Task.FromResult(new Navigation([new(302, url.AbsolutePath, false, "none", "navigate", "document"), new(200, "/", false, "none", "navigate", "document")], "/", false));
                }

                engine.Clock.Advance(TimeSpan.FromSeconds(10));
                return Task.FromResult(new Navigation(SignedIn, "/", true));
            }

            public async Task<(Navigation Navigation, HeldStep? Held)> NavigateHoldingAsync(Uri url, bool fill, string landed, CancellationToken ct)
            {
                HeldStep held = new(new Uri(url, $"/bff/chain?c={Canary}-{engine.Cell.Held.Count}"));
                engine.Cell.Held.Add(held);
                engine.Cell.Minted[held.Url] = (sessionRef, engine.Clock.GetUtcNow());
                return (await NavigateAsync(url, fill, landed, ct), held);
            }

            public Task<JsonElement> EvaluateAsync(string script, object? argument, CancellationToken ct)
            {
                Assert.Equal(FragmentsBrowserRows.SessionScript, script);
                engine.Cell.RefByTrace[((string)argument!).Split('-')[1]] = sessionRef;
                return Task.FromResult(JsonSerializer.SerializeToElement(200));
            }

            public Task ForgetGatewayAsync(CancellationToken ct) => Task.CompletedTask;

            public ValueTask DisposeAsync() => ValueTask.CompletedTask;
        }
    }

    private static Step Control() => new("control", ClientTrace.Fresh().TraceId, Start, 200) { Expect = 200, Route = "health" };

    private (FragmentsBrowserRows Rows, List<TimeSpan> Delays) Rows(RefusalCell cell, ManualClock clock, params string[] names)
    {
        List<TimeSpan> delays = [];
        FragmentsBrowserRows rows = new(new Engines([.. names.Select(name => new RefusalEngine(name, cell, clock))]), Shell)
        {
            Clock = clock,
            Delay = (by, _) =>
            {
                delays.Add(by);
                clock.Advance(by);
                return Task.CompletedTask;
            },
        };
        return (rows, delays);
    }

    private static SessionVersions Reader(RecordedRunner runner) => new(Cell, "spa-platform-poc-sessions", runner) { PollEvery = TimeSpan.Zero, LineWait = TimeSpan.Zero };

    [Fact]
    public async Task O13_sends_the_kept_step_again_in_its_own_profile_in_the_other_and_past_ChainLifetime_with_the_version_read_around_each()
    {
        // Mutation: sending the foreign step in the profile that kept it (`own` for `other` in ChainRefusalsAsync) sends it
        // as a replay under no rule and fails the verdict, and reads and steps the first session three times; dropping the wait for ChainLifetime sends
        // the expired step inside ChainLifetime and fails the verdict; scanning on contains(pk, :ref) in place of
        // begins_with (SessionVersions.VersionOfAsync) fails the argv assertion; dropping the session_ref match from
        // SessionVersions.StepLineAsync reads the replayed step's line for the foreign step and fails the verdict.
        ManualClock clock = new(Start);
        RefusalCell cell = new();
        Step control = Control();
        RecordedRunner runner = cell.Runner(control);
        (FragmentsBrowserRows rows, List<TimeSpan> delays) = Rows(cell, clock, "chromium", "firefox", "webkit");

        (ChainRefusalRecord record, IReadOnlyList<string> agents) = await rows.ChainRefusalsAsync(Reader(runner), Ct);

        RowResult result = FragmentsObserver.ChainRefusals(record, agents);
        Assert.True(result.Verdict == Verdict.Passed, result.Message);
        Assert.Equal(9, record.Cases.Count);
        Assert.All(record.Cases, each => Assert.Equal(("/", 3L, 3L), (each.LandedOn, each.VersionBefore, each.VersionAfter)));
        TimeSpan wait = Assert.Single(delays);
        Assert.True(wait >= FragmentsBounds.ChainLifetime, $"waited {wait}");
        Assert.All(record.Cases.Where(each => each.Case == FragmentsObserver.Expired), each => Assert.True(each.SinceMint >= FragmentsBounds.ChainLifetime + FragmentsBrowserRows.ExpiryMargin, $"{each.UserAgent}: {each.SinceMint}"));
        Assert.All(record.Cases.Where(each => each.Case != FragmentsObserver.Expired), each => Assert.True(each.SinceMint < FragmentsBounds.ChainLifetime, $"{each.UserAgent}: {each.SinceMint}"));
        Assert.All(record.Cases, each => Assert.Equal(new ChainStepLine(FragmentsObserver.RuleOf(each.Case)), each.Line));
        Assert.Equal(9, cell.StepLines.Count);

        string[] refs = [.. cell.Versions.Keys];
        string own = refs[0];
        string other = refs[1];
        Assert.Equal(
            [$"read {own}", $"step chromium {own}", $"read {own}", $"read {other}", $"step chromium {other}", $"read {other}"],
            cell.Events.Take(6));
        Assert.Equal([$"read {own}", $"step chromium {own}", $"read {own}"], cell.Events.Skip(18).Take(3));
        Assert.Equal(27, cell.Events.Count);

        // The reads: each through the cell's session table, by a consistent scan on the reference's prefix, projected to version.
        (string program, string[] scan) = runner.Calls.First(call => call.Arguments[0] == "dynamodb");
        Assert.Equal("aws", program);
        Assert.Equal(
            ["dynamodb", "scan", "--table-name", "spa-platform-poc-sessions", "--consistent-read", "--filter-expression", "begins_with(pk, :ref)",
             "--expression-attribute-values", new JsonObject { [":ref"] = new JsonObject { ["S"] = own } }.ToJsonString(), "--projection-expression", "#v", "--expression-attribute-names", """{"#v":"version"}""",
             "--output", "json", "--region", Cell.Region],
            scan);
        Assert.Contains(cell.LogReads, query => query.LogGroup == Cell.LogGroup);
    }

    [Fact]
    public async Task O13s_refusal_row_fails_a_step_that_moves_the_version_and_its_evidence_holds_no_continuation()
    {
        // Mutation: HeldStep.ToString answering its whole URL puts the continuation in the held step's text and fails the
        // first assertion; recording the step's URL as LandedOn (RefusalAsync) puts it in the record and the evidence.
        ManualClock clock = new(Start);
        RefusalCell cell = new() { StepWrites = true };
        Step control = Control();
        RecordedRunner runner = cell.Runner(control);
        (FragmentsBrowserRows rows, _) = Rows(cell, clock, "chromium", "firefox", "webkit");
        FragmentsRun run = new(new FragmentsEvidence(directory, runner), new ContinuityLog(Cell, runner)) { Delivery = TimeSpan.Zero };

        RowResult result = await run.RowAsync(FragmentsBounds.O13Refusal, control,
            async (_, ct) =>
            {
                (ChainRefusalRecord record, IReadOnlyList<string> agents) = await rows.ChainRefusalsAsync(Reader(runner), ct);
                return new Driven<ChainRefusalRecord>(new FragmentsContext(1, agents, []), [], record);
            },
            (driven, _) => FragmentsObserver.ChainRefusals(driven.Record, driven.Context.UserAgents),
            Ct);

        Assert.DoesNotContain(Canary, $"{cell.Held[0]}", StringComparison.Ordinal);
        Assert.Equal(Verdict.Failed, result.Verdict);
        Assert.Contains("the replayed step in chromium 1.0 changed the session record's version from 3 to 4", result.Message, StringComparison.Ordinal);
        string evidence = await File.ReadAllTextAsync(Path.Combine(directory, FragmentsBounds.O13Refusal + ".json"), Ct);
        Assert.Contains("\"replayed\"", evidence, StringComparison.Ordinal);
        Assert.Contains("\"auth.chain\"", evidence, StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, evidence, StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, result.Message, StringComparison.Ordinal);
        Assert.All(result.Observations, line => Assert.DoesNotContain(Canary, line, StringComparison.Ordinal));
        Assert.All(runner.Calls, call => Assert.DoesNotContain(call.Arguments, argument => argument.Contains(Canary, StringComparison.Ordinal)));
    }

    [Theory]
    [InlineData(nameof(RefusalCell.AcceptsForeign), Verdict.Failed, "the foreign step in chromium 1.0 carried rule none on its request line, not auth.chain")]
    [InlineData(nameof(RefusalCell.AcceptsExpired), Verdict.Failed, "the expired step in chromium 1.0 carried rule none on its request line, not auth.chain")]
    [InlineData(nameof(RefusalCell.DropsLines), Verdict.NotProved, "the replayed step in chromium 1.0 was not observed with the record's version before and after and its request line")]
    public async Task O13s_refusal_row_fails_a_step_accepted_where_it_must_be_refused_and_does_not_pass_on_a_line_never_read(string broken, Verdict verdict, string message)
    {
        // Mutation: removing the rule comparison from FragmentsObserver.ChainRefusals passes the accepted foreign and
        // expired steps; reading a missing line as one with no rule there fails the third case as failed, not not proved.
        ManualClock clock = new(Start);
        RefusalCell cell = new()
        {
            AcceptsForeign = broken == nameof(RefusalCell.AcceptsForeign),
            AcceptsExpired = broken == nameof(RefusalCell.AcceptsExpired),
            DropsLines = broken == nameof(RefusalCell.DropsLines),
        };
        RecordedRunner runner = cell.Runner(Control());
        (FragmentsBrowserRows rows, _) = Rows(cell, clock, "chromium", "firefox", "webkit");

        (ChainRefusalRecord record, IReadOnlyList<string> agents) = await rows.ChainRefusalsAsync(Reader(runner), Ct);

        Assert.All(record.Cases, each => Assert.Equal(("/", 3L, 3L), (each.LandedOn, each.VersionBefore, each.VersionAfter)));
        RowResult result = FragmentsObserver.ChainRefusals(record, agents);
        Assert.Equal(verdict, result.Verdict);
        Assert.Equal(message, result.Reason);
    }

    /// <summary>An engine whose sign-in fails and whose pages fail to close.</summary>
    private sealed class FailingEngine : IEngine, IEnginePage
    {
        public string Name => "chromium";

        public string Version => "1.0";

        public int Closed { get; private set; }

        public Task<IEnginePage> OpenAsync(CancellationToken ct) => Task.FromResult<IEnginePage>(this);

        public Task<Navigation> NavigateAsync(Uri url, bool fill, string landed, CancellationToken ct) => throw new NotSupportedException("O13 holds its step.");

        public Task<(Navigation Navigation, HeldStep? Held)> NavigateHoldingAsync(Uri url, bool fill, string landed, CancellationToken ct) =>
            throw new InvalidOperationException("the sign-in failed");

        public Task<JsonElement> EvaluateAsync(string script, object? argument, CancellationToken ct) => throw new NotSupportedException("O13 reads no session here.");

        public Task ForgetGatewayAsync(CancellationToken ct) => Task.CompletedTask;

        public ValueTask DisposeAsync()
        {
            Closed++;
            throw new InvalidOperationException("the page did not close");
        }
    }

    [Fact]
    public async Task O13s_refusal_drive_reports_a_failed_close_beside_its_own_failure_and_closes_every_page()
    {
        // Mutation: closing the pages in a `finally` (ChainRefusalsAsync) throws the first close's failure over the
        // sign-in's and fails the first assertion.
        FailingEngine engine = new();
        FragmentsBrowserRows rows = new(new Engines([engine]), Shell) { Delay = (_, _) => Task.CompletedTask };

        AggregateException failed = await Assert.ThrowsAsync<AggregateException>(() => rows.ChainRefusalsAsync(Reader(new CellAnswers().Runner()), Ct));

        Exception[] each = [.. failed.Flatten().InnerExceptions];
        Assert.Equal(["the sign-in failed", "the page did not close", "the page did not close"], each.Select(inner => inner.Message));
        Assert.Equal(2, engine.Closed);
    }

    [Fact]
    public async Task The_version_read_refuses_a_reference_that_is_not_one_and_answers_null_for_no_item()
    {
        // Mutation: dropping the reference check from SessionVersions.VersionOfAsync sends the scan below and fails the
        // first assertion.
        RecordedRunner runner = new CellAnswers().WithSessionItems().Runner();

        await Assert.ThrowsAsync<ArgumentException>(() => Reader(runner).VersionOfAsync("abc' OR pk <> '", Ct));
        Assert.Empty(runner.Calls);
        Assert.Null(await Reader(runner).VersionOfAsync("0123456789ab", Ct));
    }
}
