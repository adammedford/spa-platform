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

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    // ---- O5 ----

    private static JsonObject Definition() =>
        (JsonObject)JsonNode.Parse(File.ReadAllText(Path.Combine(Gateway.TestHarness.FixtureFiles.RepositoryRoot, "fixtures", "fragments", "shell.json")))!;

    private static readonly string[] FixtureIds = [.. Definition()["fragments"]!.AsArray().Select(fragment => fragment!["fragmentId"]!.GetValue<string>())];

    private const string StartRelease = "fixture-0123456789ab";

    private const string LiveHash = "'sha256-sQ92vDRNjCMPx8t5f/pkfFgrSEw5bmQXF4fOCmWL9wg='";

    /// <summary>The live registry: the shell at its seeded release with the fixture's first two fragments.</summary>
    private static string Registry() => new JsonObject
    {
        ["revision"] = 41,
        ["apps"] = new JsonArray(new JsonObject
        {
            ["appId"] = "shell",
            ["release"] = StartRelease,
            ["csp"] = new JsonObject { ["script-src"] = new JsonArray(LiveHash) },
            ["fragments"] = new JsonArray([.. FixtureIds.Take(2).Select(id => new JsonObject { ["fragmentId"] = id, ["release"] = id + "-r1" })]),
        }),
    }.ToJsonString();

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

    /// <summary>An engine on the cell as spactl last left it: a page of the live release loads, and its specifier imports only where CSP admits its map.</summary>
    private sealed class MapEngine(string name, Spactl spactl) : IEngine, IEnginePage
    {
        private byte[]? page;

        public string Name => name;

        public string Version => "1.0";

        public List<object?> Probed { get; } = [];

        public Task<IEnginePage> OpenAsync(CancellationToken ct) => Task.FromResult<IEnginePage>(this);

        public Task<Navigation> NavigateAsync(Uri url, bool fill, string landed, CancellationToken ct)
        {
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

    private static RecordedRunner RegistryRunner() => new(arguments => arguments is ["s3", "cp", _, "-", "--region", _]
        ? Registry()
        : throw new InvalidOperationException($"unexpected aws {string.Join(' ', arguments)}"));

    private static O5Lever Lever(Spactl spactl, RecordedRunner runner) =>
        new(spactl.RunAsync, new InMemoryObjectStore(), new FragmentsReaders(Cell, runner), "shell", Definition(),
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

    // ---- O13's refusals ----

    private static readonly DateTimeOffset Start = new(2026, 11, 29, 12, 0, 0, TimeSpan.Zero);

    /// <summary>What the scripted cell knows: each profile's session_ref by the traces its pages sent, each session's version, and the order of things.</summary>
    private sealed class RefusalCell
    {
        public Dictionary<string, string> RefByTrace { get; } = new(StringComparer.Ordinal);

        public Dictionary<string, long> Versions { get; } = new(StringComparer.Ordinal);

        public List<string> Events { get; } = [];

        public List<HeldStep> Held { get; } = [];

        /// <summary>Whether a refused step changes the version of the session it was sent with, as a broken refusal would.</summary>
        public bool StepWrites { get; init; }

        public int Profiles { get; set; }

        public RecordedRunner Runner(Step control) => RecordedRunner.WithExits(command =>
        {
            switch (command)
            {
                case { Program: "git", Arguments: [.., "check-ignore", "-q", "--", _] }:
                    return new CommandResult(0, "");
                case { Program: "aws", Arguments: ["logs", "filter-log-events", ..] }:
                    JsonArray events = [FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, control.At, FragmentsObserverTests.RequestLine(control, "health"))];
                    foreach ((string trace, string sessionRef) in RefByTrace)
                    {
                        events.Add(FragmentsObserverTests.Line(FragmentsObserverTests.TaskA, Start,
                            FragmentsObserverTests.RequestLine(new Step("session", trace, Start, 200), "bff", sessionRef)));
                    }

                    return new CommandResult(0, new JsonObject { ["events"] = events }.ToJsonString());
                case { Program: "aws", Arguments: ["dynamodb", "scan", .., "--expression-attribute-values", string values, _, _, _, _, _, _, _, _] }:
                    string asked = JsonNode.Parse(values)![":ref"]!["S"]!.GetValue<string>();
                    Events.Add($"read {asked}");
                    return new CommandResult(0, new JsonObject
                    {
                        ["Items"] = Versions.TryGetValue(asked, out long version) ? new JsonArray(new JsonObject { ["version"] = new JsonObject { ["N"] = version.ToString(System.Globalization.CultureInfo.InvariantCulture) } }) : new JsonArray(),
                    }.ToJsonString());
                default:
                    throw new InvalidOperationException($"unexpected {command.Program} {string.Join(' ', command.Arguments)}");
            }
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
                HeldStep held = new(new Uri(url, $"/bff/chain?c={Canary}"));
                engine.Cell.Held.Add(held);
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

    private static SessionVersions Reader(RecordedRunner runner) => new(Cell, "spa-platform-poc-sessions", runner) { PollEvery = TimeSpan.Zero };

    [Fact]
    public async Task O13_sends_the_kept_step_again_in_its_own_profile_in_the_other_and_past_ChainLifetime_with_the_version_read_around_each()
    {
        // Mutation: sending the foreign step in the profile that kept it (`own` for `other` in ChainRefusalsAsync) reads and
        // steps the first session three times and fails the event assertion; dropping the wait for ChainLifetime sends
        // the expired step inside ChainLifetime and fails the verdict; scanning on contains(pk, :ref) in place of
        // begins_with (SessionVersions.VersionOfAsync) fails the argv assertion.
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
        Assert.All(record.Cases.Where(each => each.Case == "expired"), each => Assert.True(each.SinceMint >= FragmentsBounds.ChainLifetime + FragmentsBrowserRows.ExpiryMargin, $"{each.UserAgent}: {each.SinceMint}"));
        Assert.All(record.Cases.Where(each => each.Case != "expired"), each => Assert.Null(each.SinceMint));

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
        Assert.Contains(runner.Calls, call => call.Arguments is ["logs", "filter-log-events", "--log-group-name", _, ..]);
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
        Assert.DoesNotContain(Canary, evidence, StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, result.Message, StringComparison.Ordinal);
        Assert.All(result.Observations, line => Assert.DoesNotContain(Canary, line, StringComparison.Ordinal));
        Assert.All(runner.Calls, call => Assert.DoesNotContain(call.Arguments, argument => argument.Contains(Canary, StringComparison.Ordinal)));
    }

    [Fact]
    public async Task The_version_read_refuses_a_reference_that_is_not_one_and_answers_null_for_no_item()
    {
        // Mutation: dropping the reference check from SessionVersions.VersionOfAsync sends the scan below and fails the
        // first assertion.
        RecordedRunner runner = new(_ => """{"Items":[]}""");

        await Assert.ThrowsAsync<ArgumentException>(() => Reader(runner).VersionOfAsync("abc' OR pk <> '", Ct));
        Assert.Empty(runner.Calls);
        Assert.Null(await Reader(runner).VersionOfAsync("0123456789ab", Ct));
    }
}
