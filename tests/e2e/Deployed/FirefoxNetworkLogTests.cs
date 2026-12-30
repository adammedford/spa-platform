using System.Reflection;
using System.Text.Json;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;
using Microsoft.Playwright;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// O13's chain row reading Firefox's <c>/bff/chain</c> steps from Firefox's own network log (<see cref="FirefoxNetworkLog"/>,
/// #2071), over a log in the form Firefox 155.0 writes and stand-ins for Playwright's browser. No browser starts,
/// since the hermetic suites install Chromium alone (docs/dependencies.md).
/// </summary>
public sealed class FirefoxNetworkLogTests : IDisposable
{
    private const string ShellHost = "shell.spa-poc.test";
    private const string ProviderHost = "provider.example.test";
    private const string Main = "Parent 92836: Main Thread";
    private const string Socket = "Parent 92836: Socket Thread";

    private const string CookieCanary = "canary-cookie-41f7";
    private const string CodeCanary = "canary-code-9b02";
    private const string StateCanary = "canary-state-c3d8";
    private const string ContinuationCanary = "canary-continuation-77ae";

    private static readonly string[] Canaries = [CookieCanary, CodeCanary, StateCanary, ContinuationCanary];

    private static readonly HarnessApp Shell = new("shell", ShellHost, new Uri($"https://{ShellHost}:8443/"), "client", "", "");

    /// <summary>Each step's values differ from the others', so one read for another shows.</summary>
    private static readonly ChainStep[] Sent = [new("cross-site", "navigate", "document"), new("same-site", "navigate", "document"), new("none", "navigate", "document")];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly string root = Directory.CreateTempSubdirectory("spa-e2e-firefox-log-").FullName;

    private string Home => Path.Combine(root, "home");

    private string Evidence => Path.Combine(root, "evidence");

    public FirefoxNetworkLogTests()
    {
        Directory.CreateDirectory(Home);
        Directory.CreateDirectory(Evidence);
    }

    public void Dispose() => Directory.Delete(root, recursive: true);

    private Dictionary<string, string> Variables => new(StringComparer.Ordinal)
    {
        ["PATH"] = "/usr/bin",
        ["MOZ_LOG"] = "the caller's own",
        [FirefoxNetworkLog.HomeVariable] = Home,
        [FragmentsEvidence.Variable] = Evidence,
    };

    // ---- the log's form ----

    private static IEnumerable<string> On(string thread, params string[] lines) => lines.Select(line => $"[{thread}]: E/nsHttp {line}");

    /// <summary>One request's block, each header line in Firefox's order and the empty line that ends the head.</summary>
    private static string[] Request(string target, string host, ChainStep step, string method = "GET") =>
    [
        "http request [",
        $"  {method} {target} HTTP/1.1",
        $"  Host: {host}",
        "  Accept-Encoding: gzip, deflate, br, zstd",
        $"  Cookie: __Host-session={CookieCanary}",
        "  Connection: keep-alive",
        .. step.Dest is null ? Array.Empty<string>() : [$"  Sec-Fetch-Dest: {step.Dest}"],
        .. step.Mode is null ? Array.Empty<string>() : [$"  Sec-Fetch-Mode: {step.Mode}"],
        .. step.Site is null ? Array.Empty<string>() : [$"  Sec-Fetch-Site: {step.Site}"],
        "  ",
        "]",
    ];

    private static IEnumerable<string> Chain(ChainStep step, string origin = "", string host = ShellHost + ":8443") =>
        On(Main, Request($"{origin}/bff/chain?c={ContinuationCanary}", host, step));

    /// <summary>A sign-in's log at N = 2: a chain request on another host and other paths on the shell's, and the second step's block cut in two by a response the socket thread logs.</summary>
    private static List<string> Log(IReadOnlyList<ChainStep> steps, string origin = "")
    {
        ChainStep other = new("other", "other", "other");
        List<string> log =
        [
            .. On(Main, Request($"{origin}/bff/login?returnUrl=%2F", ShellHost + ":8443", other)),
            .. On(Main, Request($"/bff/chain?c={ContinuationCanary}", "app2.spa-poc.test:8443", other)),
            .. On(Main, Request($"{origin}/signin-oidc?code={CodeCanary}&state={StateCanary}", ShellHost + ":8443", other)),
            "a line with no prefix",
            .. On(Socket, "nsHttpTransaction::OnTransportStatus [this=1745e4d00 status=4b0007 progress=0]"),
        ];
        foreach ((int i, ChainStep step) in steps.Index())
        {
            string[] block = [.. Chain(step, origin)];
            log.AddRange(i == 1
                ? [.. block[..4], .. On(Socket, "http response [", "  HTTP/2 302", $"  set-cookie: __Host-session={CookieCanary}", "]"), .. block[4..]]
                : block);
        }

        // The page's own request, still being written when the log is read.
        return [.. log, .. On(Main, "http request [", "  GET /assets/app.js HT")];
    }

    // ---- the recorder over a log ----

    private static Dictionary<string, string> Headers(ChainStep? step)
    {
        Dictionary<string, string> headers = new(StringComparer.Ordinal) { ["cookie"] = $"__Host-session={CookieCanary}" };
        if (step is not null)
        {
            headers["sec-fetch-site"] = step.Site!;
            headers["sec-fetch-mode"] = step.Mode!;
            headers["sec-fetch-dest"] = step.Dest!;
        }

        return headers;
    }

    /// <summary>The navigation's responses at N = 2. Playwright gives a redirected request's Fetch Metadata when <paramref name="reported"/> has it, as in Chromium, and not in Firefox.</summary>
    private static IResponse[] Responses(IReadOnlyList<ChainStep>? reported)
    {
        IResponse Chained(int step) => Response(302, $"https://{ShellHost}:8443/bff/chain?c={ContinuationCanary}", Headers(reported?[step]));
        IResponse Provider() => Response(302, $"https://{ProviderHost}/oauth2/authorize?state={StateCanary}", Headers(null));
        IResponse Callback() => Response(302, $"https://{ShellHost}:8443/signin-oidc/orders?code={CodeCanary}&state={StateCanary}", Headers(null));
        return
        [
            Response(302, $"https://{ShellHost}:8443/bff/login?returnUrl=%2F", Headers(Sent[0])),
            Chained(0), Provider(), Callback(), Chained(1), Provider(), Callback(), Chained(2),
            Response(200, $"https://{ShellHost}:8443/", Headers(null)),
        ];
    }

    private static IResponse Response(int status, string url, Dictionary<string, string> headers)
    {
        IRequest request = StandIn.Of<IRequest>((member, _) => member switch
        {
            nameof(IRequest.AllHeadersAsync) => Task.FromResult(headers),
            "get_" + nameof(IRequest.IsNavigationRequest) => true,
            _ => throw new NotSupportedException(member),
        });
        return StandIn.Of<IResponse>((member, _) => member switch
        {
            "get_" + nameof(IResponse.Status) => status,
            "get_" + nameof(IResponse.Url) => url,
            "get_" + nameof(IResponse.Request) => request,
            "get_" + nameof(IResponse.Frame) => null,
            _ => throw new NotSupportedException(member),
        });
    }

    private static string FileOf(IReadOnlyDictionary<string, string> environment) => environment["MOZ_LOG_FILE"] + ".moz_log";

    private async Task<Navigation> RecordAsync(IEnumerable<string>? lines)
    {
        FirefoxNetworkLog log = Assert.IsType<FirefoxNetworkLog>(FirefoxNetworkLog.Create(Variables, ShellHost));
        if (lines is not null)
        {
            await File.WriteAllLinesAsync(FileOf(log.Environment(Variables)), lines, Ct);
        }

        HopRecorder recorder = new(ProviderHost, log: log);
        foreach (IResponse response in Responses(reported: null))
        {
            recorder.Keep(response);
        }

        return new Navigation(await recorder.HopsAsync(Ct), "/", true);
    }

    private static Hop[] StepsOf(Navigation navigation) => [.. navigation.Hops.Where(hop => !hop.OnProvider && hop.Path == "/bff/chain")];

    /// <summary>The row judged with Firefox's navigation and two engines whose chain is good.</summary>
    private static RowResult Judged(Navigation firefox) => FragmentsObserver.Chain(
        new ChainRecord([.. FragmentsObserver.Engines.Select(name => new ChainRun($"{name} 1.0", name == "firefox" ? FragmentsNavigations.ChainSteps(firefox) : Sent[..2], true))]),
        new FragmentsContext(2, [.. FragmentsObserver.Engines.Select(name => $"{name} 1.0")], []));

    [Theory]
    [InlineData("")]
    [InlineData("http://" + ShellHost + ":8443")]
    public async Task Each_step_holds_the_values_of_its_own_request_in_firefoxs_log(string origin)
    {
        // Mutations: reading every hop from AllHeadersAsync alone in HopRecorder leaves the three steps empty; one block
        // for all threads in FirefoxNetworkLog ends the second step's at the response's `]`; taking a chain request
        // whatever its host counts four; and reading the origin form alone finds none in the second case. Each fails this test.
        Navigation navigation = await RecordAsync(Log(Sent, origin));

        Assert.Equal(Sent, StepsOf(navigation).Select(hop => new ChainStep(hop.Site, hop.Mode, hop.Dest)));
        Assert.Equal(Sent[..2], FragmentsNavigations.ChainSteps(navigation));
        RowResult result = Judged(navigation);
        Assert.True(result.Verdict == Verdict.Passed, result.Message);
    }

    public static TheoryData<string> Unusable => ["one too few", "one too many", "no site", "no mode", "no dest", "a header twice", "a request with no request line", "a step still being written", "no log", "a log that cannot be read"];

    [Theory]
    [MemberData(nameof(Unusable))]
    public async Task A_log_that_does_not_hold_the_chain_leaves_the_row_not_proved_and_loses_no_hop(string fault)
    {
        // Mutations: dropping the count's comparison in HopRecorder fills the first steps of "one too few" and "one too
        // many"; adding a step whatever headers it has in FirefoxNetworkLog.Take fills the others' of "no site"; and
        // letting the read's failure through throws on "no log". Each fails its case.
        ChainStep[] damaged = fault switch
        {
            "one too few" => Sent[..2],
            "one too many" => [.. Sent, Sent[0]],
            "no site" => [Sent[0], Sent[1] with { Site = null }, Sent[2]],
            "no mode" => [Sent[0], Sent[1] with { Mode = null }, Sent[2]],
            "no dest" => [Sent[0], Sent[1] with { Dest = null }, Sent[2]],
            _ => Sent,
        };
        List<string> lines = Log(damaged);
        switch (fault)
        {
            case "a header twice":
                lines.Insert(lines.FindLastIndex(line => line.Contains("Sec-Fetch-Site: none", StringComparison.Ordinal)), $"[{Main}]: E/nsHttp   Sec-Fetch-Site: same-origin");
                break;
            case "a request with no request line":
                lines.InsertRange(0, On(Main, "http request [", "  not a request line", "]"));
                break;
            case "a step still being written":
                lines.RemoveRange(lines.Count - 2, 2);
                lines.AddRange(Chain(Sent[0]).SkipLast(3));
                break;
        }

        Navigation navigation;
        if (fault == "a log that cannot be read")
        {
            FirefoxNetworkLog log = FirefoxNetworkLog.Create(Variables, ShellHost)!;
            Directory.CreateDirectory(FileOf(log.Environment(Variables)));
            HopRecorder recorder = new(ProviderHost, log: log);
            Array.ForEach(Responses(reported: null), recorder.Keep);
            navigation = new Navigation(await recorder.HopsAsync(Ct), "/", true);
        }
        else
        {
            navigation = await RecordAsync(fault == "no log" ? null : lines);
        }

        Assert.Equal(Responses(null).Length, navigation.Hops.Count);
        Assert.Equal(3, StepsOf(navigation).Length);
        Assert.All(StepsOf(navigation), hop => Assert.Equal((null, null, null), (hop.Site, hop.Mode, hop.Dest)));
        Assert.Equal("cross-site", navigation.Hops[0].Site); // Read from Playwright, as before.
        RowResult result = Judged(navigation);
        Assert.True(result.Verdict == Verdict.NotProved, result.Message);
    }

    [Fact]
    public async Task No_credential_in_the_log_reaches_a_hop_a_record_or_a_message()
    {
        // Mutation: taking a step's Site from its Cookie line in FirefoxNetworkLog.Take puts the cookie in the hop and
        // fails the first assertion; a line of the log in an exception's message fails the last.
        List<string> lines = Log(Sent);
        Assert.All(Canaries, canary => Assert.Contains(lines, line => line.Contains(canary, StringComparison.Ordinal)));
        foreach (List<string> each in new[] { lines, [.. lines, .. Chain(Sent[0])], [.. On(Main, "http request [", $"  {ContinuationCanary}", "]"), .. lines] })
        {
            Exception? thrown = null;
            string printed = "";
            try
            {
                Navigation navigation = await RecordAsync(each);
                RowResult result = Judged(navigation);
                printed = JsonSerializer.Serialize(navigation) + string.Join('\n', navigation.Hops)
                    + JsonSerializer.Serialize(new ChainRecord([new ChainRun("firefox 1.0", FragmentsNavigations.ChainSteps(navigation), true)]))
                    + result.Message + string.Join('\n', result.Observations);
            }
            catch (Exception failed)
            {
                thrown = failed;
            }

            Assert.All(Canaries, canary => Assert.DoesNotContain(canary, printed + thrown, StringComparison.Ordinal));
            Assert.Null(thrown);
        }
    }

    // ---- the launches ----

    /// <summary>Stand-ins for the browsers the engines launch: a Firefox writes <see cref="Logged"/>'s next steps where its environment names the log, then answers the navigation.</summary>
    private sealed class Browsers
    {
        public List<(string Name, BrowserTypeLaunchOptions Options)> Launches { get; } = [];

        public Queue<ChainStep[]> Logged { get; init; } = new();

        public bool FirefoxLaunches { get; init; } = true;

        public bool Navigates { get; init; } = true;

        public string? FailsToClose { get; init; }

        /// <summary>For each Firefox closed, whether its log's directory was still there: it is removed after the close and not before.</summary>
        public List<bool> LogAtClose { get; } = [];

        public string[] LogDirectories => [.. Launches.Where(launch => launch.Name == "firefox" && launch.Options.Env is not null).Select(launch => DirectoryOf(launch.Options))];

        public UnixFileMode? Mode { get; private set; }

        private static string DirectoryOf(BrowserTypeLaunchOptions options) => Path.GetDirectoryName(options.Env!.Single(each => each.Key == "MOZ_LOG_FILE").Value)!;

        public Task<IBrowser> LaunchAsync(string name, BrowserTypeLaunchOptions options)
        {
            Launches.Add((name, options));
            bool logs = name == "firefox" && options.Env is not null;
            if (logs && !OperatingSystem.IsWindows())
            {
                Mode = File.GetUnixFileMode(DirectoryOf(options));
            }

            if (name == "firefox" && !FirefoxLaunches)
            {
                throw new PlaywrightException("Failed to launch the browser process.");
            }

            return Task.FromResult(StandIn.Of<IBrowser>((member, _) => member switch
            {
                "get_" + nameof(IBrowser.Version) => "1.0",
                nameof(IBrowser.NewContextAsync) => Task.FromResult(Context(name, options)),
                nameof(IBrowser.DisposeAsync) => Close(),
                _ => throw new NotSupportedException(member),
            }));

            object Close()
            {
                if (logs)
                {
                    LogAtClose.Add(Directory.Exists(DirectoryOf(options)));
                }

                return FailsToClose == name ? throw new PlaywrightException($"{name} did not close") : default(ValueTask);
            }
        }

        private IBrowserContext Context(string name, BrowserTypeLaunchOptions options) => StandIn.Of<IBrowserContext>((member, _) => member switch
        {
            nameof(IBrowserContext.NewPageAsync) => Task.FromResult(Page(name, options)),
            nameof(IBrowserContext.DisposeAsync) => default(ValueTask),
            _ => throw new NotSupportedException(member),
        });

        private IPage Page(string name, BrowserTypeLaunchOptions options)
        {
            EventHandler<IResponse>? seen = null;
            return StandIn.Of<IPage>((member, arguments) =>
            {
                switch (member)
                {
                    case "add_" + nameof(IPage.Response):
                        seen += (EventHandler<IResponse>)arguments[0]!;
                        return null;
                    case "remove_" + nameof(IPage.Response):
                        seen -= (EventHandler<IResponse>)arguments[0]!;
                        return null;
                    case "get_" + nameof(IPage.MainFrame):
                        return null;
                    case "get_" + nameof(IPage.Url):
                        return Shell.Origin.ToString();
                    case nameof(IPage.WaitForURLAsync):
                        return Task.CompletedTask;
                    case nameof(IPage.GotoAsync):
                        if (name == "firefox" && options.Env is { } environment)
                        {
                            File.WriteAllLines(FileOf(environment.ToDictionary(StringComparer.Ordinal)), Log(Logged.TryDequeue(out ChainStep[]? steps) ? steps : Sent));
                        }

                        if (!Navigates)
                        {
                            throw new PlaywrightException("net::ERR_CONNECTION_REFUSED");
                        }

                        Array.ForEach(Responses(name == "firefox" ? null : Sent), response => seen?.Invoke(null, response));
                        return Task.FromResult<IResponse?>(null);
                    default:
                        throw new NotSupportedException(member);
                }
            });
        }
    }

    private static readonly EngineTarget Target = new("spa-poc.test", 1, ProviderHost, (_, _, _) => Task.CompletedTask);

    private PlaywrightEngines EnginesOver(Browsers browsers, Dictionary<string, string>? variables = null) =>
        new(Target, Shell) { Launcher = browsers.LaunchAsync, ProcessEnvironment = () => variables ?? Variables };

    private static FragmentsBrowserRows Rows(PlaywrightEngines engines) => new(engines, new HarnessAppUrl(Shell.Origin));

    [Theory]
    [InlineData("the navigation failed")]
    [InlineData("firefox did not launch")]
    [InlineData("another engine did not close")]
    [InlineData("firefox did not close")]
    public async Task The_logs_directory_is_private_outside_the_evidence_and_gone_after_disposal(string fault)
    {
        // Mutations: creating the directory with no mode in FirefoxNetworkLog.Create gives 755; dropping the launch's
        // `finally` keeps it when Firefox did not launch; and letting the first browser that fails to close end
        // PlaywrightEngines.DisposeAsync keeps it when Chromium, closed first, throws. Each fails its case.
        Browsers browsers = new()
        {
            Navigates = fault != "the navigation failed",
            FirefoxLaunches = fault != "firefox did not launch",
            FailsToClose = fault switch { "another engine did not close" => "chromium", "firefox did not close" => "firefox", _ => null },
        };
        PlaywrightEngines engines = EnginesOver(browsers);

        (ChainRecord record, _, IReadOnlyList<string> refused) = await Rows(engines).ChainAsync(Ct);

        string directory = Assert.Single(browsers.LogDirectories);
        Assert.Equal(Home, Path.GetDirectoryName(directory));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, browsers.Mode);
        Assert.Equal(browsers.FirefoxLaunches, Directory.Exists(directory));
        Assert.Equal(browsers.FirefoxLaunches ? [] : ["firefox: Failed to launch the browser process."], refused);
        Assert.Equal(browsers.Navigates, record.Runs.All(run => run.Completed == true));

        Exception? closing = await Record.ExceptionAsync(async () => await engines.DisposeAsync());

        Assert.False(Directory.Exists(directory), "the log is still on the disk");
        Assert.Empty(Directory.EnumerateFileSystemEntries(Home));
        Assert.Empty(Directory.EnumerateFileSystemEntries(Evidence));
        Assert.Equal(browsers.FirefoxLaunches ? [true] : [], browsers.LogAtClose);
        Assert.Equal(browsers.FailsToClose is { } name ? $"{name} did not close" : null, (closing as AggregateException)?.InnerExceptions.Single().Message);
        Assert.Equal(browsers.FailsToClose is null, closing is null);
    }

    [Fact]
    public async Task Each_launch_has_its_own_log_and_a_second_navigations_values_come_from_the_second_alone()
    {
        // Mutation: one directory for every launch in FirefoxNetworkLog.Create fails the first assertion.
        ChainStep[] second = [Sent[2], Sent[0], Sent[1]];
        Browsers browsers = new() { Logged = new([Sent, second]) };
        await using PlaywrightEngines engines = EnginesOver(browsers);

        (ChainRecord first, _, _) = await Rows(engines).ChainAsync(Ct);
        (ChainRecord again, _, _) = await Rows(engines).ChainAsync(Ct);

        Assert.Equal(2, browsers.LogDirectories.Distinct(StringComparer.Ordinal).Count());
        Assert.All(browsers.LogDirectories, directory => Assert.True(Directory.Exists(directory)));
        Assert.Equal(Sent[..2], first.Runs.Single(run => run.UserAgent == "firefox 1.0").Steps);
        Assert.Equal(second[..2], again.Runs.Single(run => run.UserAgent == "firefox 1.0").Steps);
    }

    [Fact]
    public async Task Only_a_logged_firefox_has_an_environment_of_its_own_and_it_keeps_every_variable_the_process_had()
    {
        // Mutation: giving Firefox the two log variables alone in FirefoxNetworkLog.Environment loses PATH and
        // CFFIXED_USER_HOME and fails the last assertions; a log for every launch fails the first. That the other rows
        // ask for none is held in their own tests, whose engines refuse it (FragmentsBrowserRowsTests).
        Browsers browsers = new();
        await using PlaywrightEngines engines = new(Target, Shell) { Launcher = browsers.LaunchAsync };

        await engines.LaunchAsync(FragmentsObserver.Engines, Ct);
        Assert.Equal(FragmentsObserver.Engines, browsers.Launches.Select(launch => launch.Name));
        Assert.All(browsers.Launches, launch => Assert.Null(launch.Options.Env));

        browsers.Launches.Clear();
        await engines.LaunchWithFirefoxLogAsync(FragmentsObserver.Engines, Ct);
        Assert.All(browsers.Launches.Where(launch => launch.Name != "firefox"), launch => Assert.Null(launch.Options.Env));
        Dictionary<string, string> given = browsers.Launches.Single(launch => launch.Name == "firefox").Options.Env!.ToDictionary(StringComparer.Ordinal);
        Assert.Equal("sync,nsHttp:3", given["MOZ_LOG"]);
        Assert.NotEmpty(Environment.GetEnvironmentVariables());
        foreach (System.Collections.DictionaryEntry variable in Environment.GetEnvironmentVariables())
        {
            // By name alone: a failure must not print a value of this process's environment.
            Assert.True((string)variable.Key is "MOZ_LOG" or "MOZ_LOG_FILE" || (given.TryGetValue((string)variable.Key, out string? value) && value == (string?)variable.Value), $"{variable.Key} is not as the process had it");
        }

        Dictionary<string, string> kept = new(FirefoxNetworkLog.Create(Variables, ShellHost)!.Environment(Variables), StringComparer.Ordinal);
        Assert.Equal(Home, kept[FirefoxNetworkLog.HomeVariable]);
        Assert.Equal("/usr/bin", kept["PATH"]);
    }

    [Fact]
    public async Task A_log_that_would_be_inside_the_evidence_directory_is_not_written_and_the_row_is_not_proved()
    {
        // Mutation: dropping IsInside from FirefoxNetworkLog.Create makes the directory under the evidence and fails this test.
        Dictionary<string, string> inside = Variables;
        inside[FirefoxNetworkLog.HomeVariable] = Path.Combine(Evidence, "home");
        Browsers browsers = new();
        await using PlaywrightEngines engines = EnginesOver(browsers, inside);

        (ChainRecord record, IReadOnlyList<string> agents, _) = await Rows(engines).ChainAsync(Ct);

        Assert.Empty(browsers.LogDirectories);
        Assert.Empty(Directory.EnumerateFileSystemEntries(Evidence));
        RowResult result = FragmentsObserver.Chain(record, new FragmentsContext(2, agents, []));
        Assert.True(result.Verdict == Verdict.NotProved, result.Message);
    }

    /// <summary>A stand-in for one of Playwright's interfaces: each member answered by name, its arguments beside it.</summary>
    public class StandIn : DispatchProxy
    {
        private Func<string, object?[], object?> answer = (member, _) => throw new NotSupportedException(member);

        public static T Of<T>(Func<string, object?[], object?> answer)
            where T : class
        {
            T proxy = Create<T, StandIn>();
            ((StandIn)(object)proxy).answer = answer;
            return proxy;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) => answer(targetMethod!.Name, args ?? []);
    }
}
