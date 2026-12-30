using System.Net;
using System.Net.Sockets;
using System.Text;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;
using Microsoft.Playwright;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// The Fetch Metadata the browser rows record for each <c>/bff/chain</c> step (O13, F-42), against what a loopback
/// listener received for the same request, in Chromium, Firefox and WebKit (#2108). Two sittings paid for a cell to find
/// a value missing from the recording and not from the browser (#1011), and a Playwright update can open such a gap again.
/// </summary>
public sealed class FetchMetadataTests(ITestOutputHelper output)
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly string[] Headers = ["Sec-Fetch-Site", "Sec-Fetch-Mode", "Sec-Fetch-Dest"];

    /// <summary>A chain of two fragments: a step for each, and the last, which goes to returnUrl.</summary>
    private const int Steps = 3;

    private static readonly ChainStep Sent = new("cross-site", "navigate", "document");

    private static HarnessApp ShellAt(Uri origin) => new("shell", origin.Host, origin, "client", "", "");

    // Explicit, because it installs and starts Firefox and WebKit, and the suites that run without a cell install Chromium
    // alone (docs/dependencies.md). Run it after a Playwright update and before a sitting pays for O13's chain:
    //
    //   dotnet build
    //   CFFIXED_USER_HOME="$(mktemp -d)" dotnet test --no-build --project tests/e2e --explicit only --filter-method Gateway.E2ETests.Deployed.FetchMetadataTests.Each_engine_records_the_fetch_metadata_the_listener_received
    //
    // On the sittings' Mac, Firefox starts only with CFFIXED_USER_HOME naming an empty directory (#1939). Plain HTTP,
    // because Firefox and WebKit trust no key of a stand-in's certificate; loopback is trustworthy without one, so all
    // three send the headers (https://w3c.github.io/webappsec-secure-contexts/#is-origin-trustworthy).
    [Fact(Explicit = true)]
    public async Task Each_engine_records_the_fetch_metadata_the_listener_received()
    {
        // Mutation: giving HopRecorder no log in PlaywrightEngines, as before #2071, fails this test and names Firefox alone.
        using LoopbackChain chain = LoopbackChain.Start();
        HarnessApp shell = ShellAt(chain.Shell);
        await using PlaywrightEngines engines = new(new EngineTarget("example.test", chain.Shell.Port, LoopbackChain.ProviderHost, (_, _, _) => Task.CompletedTask), shell);

        IReadOnlyList<string> differences = await DifferencesAsync(engines, shell, chain.TakeReceived, output.WriteLine);

        Assert.True(differences.Count == 0, string.Join('\n', differences));
    }

    /// <summary>
    /// One chain in each engine, launched as O13's chain row launches it, and every way its record differs from what
    /// <paramref name="takeReceived"/> answers for it. An engine that cannot be compared is a difference too, and the others still run.
    /// </summary>
    private static async Task<IReadOnlyList<string>> DifferencesAsync(IEngines engines, HarnessApp shell, Func<IReadOnlyList<ChainStep>> takeReceived, Action<string> report)
    {
        (IReadOnlyList<IEngine> launched, IReadOnlyList<string> refused) = await engines.LaunchWithFirefoxLogAsync(FragmentsObserver.Engines, Ct);
        List<string> differences = [.. FragmentsObserver.Engines.Where(name => launched.All(engine => engine.Name != name))
            .Select(name => $"{name} did not launch: {refused.FirstOrDefault(reason => reason.StartsWith(name + ":", StringComparison.Ordinal)) ?? "no reason given"}")];
        foreach (IEngine engine in launched)
        {
            _ = takeReceived();
            Navigation navigation;
            try
            {
                await using IEnginePage page = await engine.OpenAsync(Ct);
                navigation = await page.NavigateAsync(shell.Url("/bff/login?returnUrl=%2F"), fill: false, FragmentsBrowserRows.ReturnUrl, Ct);
            }
            catch (PlaywrightException failed)
            {
                differences.Add($"{engine.Name} opened no page: {failed.Message}");
                continue;
            }

            ChainStep[] recorded = [.. navigation.Hops.Where(hop => !hop.OnProvider && hop.Path == FragmentsWorkloads.ChainPath).Select(hop => new ChainStep(hop.Site, hop.Mode, hop.Dest))];
            IReadOnlyList<ChainStep> received = takeReceived();
            report($"{engine.Name} {engine.Version}: landed on {navigation.Landed ?? "nothing"}; received {Listed(received)}; recorded {Listed(recorded)}");
            if (navigation.Landed != FragmentsBrowserRows.ReturnUrl || received.Count != Steps || recorded.Length != Steps)
            {
                differences.Add($"{engine.Name} landed on {navigation.Landed ?? "nothing"} with {received.Count} steps received and {recorded.Length} recorded, of {Steps}");
            }

            foreach ((int step, (ChainStep got, ChainStep kept)) in received.Zip(recorded).Index())
            {
                foreach ((string header, string? sent, string? held) in Headers.Zip(ValuesOf(got), ValuesOf(kept)))
                {
                    if (string.IsNullOrEmpty(sent))
                    {
                        differences.Add($"{engine.Name} step {step + 1} {header}: the listener received no value");
                    }
                    else if (sent != held)
                    {
                        differences.Add($"{engine.Name} step {step + 1} {header}: received {sent}, recorded {(string.IsNullOrEmpty(held) ? "no value" : held)}");
                    }
                }
            }
        }

        return differences;
    }

    private static string Listed(IEnumerable<ChainStep> steps) => string.Join(", ", steps.Select(step => string.Join('/', ValuesOf(step))));

    private static string?[] ValuesOf(ChainStep step) => [step.Site, step.Mode, step.Dest];

    /// <summary>Engines whose navigation records each of the given steps as one hop.</summary>
    private sealed class Scripted(IReadOnlyDictionary<string, ChainStep[]> recorded, params string[] refused) : IEngines
    {
        public Task<(IReadOnlyList<IEngine> Launched, IReadOnlyList<string> Refused)> LaunchAsync(IReadOnlyList<string> names, CancellationToken ct) =>
            throw new NotSupportedException("the comparison launches each engine as O13's chain row does, Firefox's log on.");

        public Task<(IReadOnlyList<IEngine> Launched, IReadOnlyList<string> Refused)> LaunchWithFirefoxLogAsync(IReadOnlyList<string> names, CancellationToken ct) =>
            Task.FromResult<(IReadOnlyList<IEngine>, IReadOnlyList<string>)>(([.. names.Where(recorded.ContainsKey).Select(name => new Engine(name, recorded[name]))], refused));

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;

        private sealed class Engine(string name, ChainStep[] steps) : IEngine, IEnginePage
        {
            public string Name => name;

            public string Version => "1.0";

            public Task<IEnginePage> OpenAsync(CancellationToken ct) => Task.FromResult<IEnginePage>(this);

            public Task<Navigation> NavigateAsync(Uri url, bool fill, string landed, CancellationToken ct) =>
                Task.FromResult(new Navigation([.. steps.Select(step => new Hop(302, FragmentsWorkloads.ChainPath, false, step.Site, step.Mode, step.Dest))], landed, false));

            public Task<System.Text.Json.JsonElement> EvaluateAsync(string script, object? argument, CancellationToken ct) => throw new NotSupportedException();

            public Task ForgetGatewayAsync(CancellationToken ct) => throw new NotSupportedException();

            public Task<(Navigation Navigation, HeldStep? Held)> NavigateHoldingAsync(Uri url, bool fill, string landed, CancellationToken ct) => throw new NotSupportedException();

            public ValueTask DisposeAsync() => ValueTask.CompletedTask;
        }
    }

    private static Task<IReadOnlyList<string>> CompareAsync(Scripted engines, params ChainStep[] received) =>
        DifferencesAsync(engines, ShellAt(new Uri("http://127.0.0.1:1/")), () => received, _ => { });

    [Fact]
    public async Task Every_engine_step_and_header_that_differs_is_named()
    {
        // Mutation: returning at the first difference in DifferencesAsync leaves one line of the four and fails this test.
        IReadOnlyList<string> differences = await CompareAsync(
            new(new Dictionary<string, ChainStep[]>(StringComparer.Ordinal)
            {
                ["chromium"] = [Sent, Sent, Sent with { Site = "same-site" }],
                ["firefox"] = [Sent, new(null, "navigate", ""), Sent],
                ["webkit"] = [Sent, Sent],
            }),
            Sent, Sent, Sent);

        Assert.Equal(
            [
                "chromium step 3 Sec-Fetch-Site: received cross-site, recorded same-site",
                "firefox step 2 Sec-Fetch-Site: received cross-site, recorded no value",
                "firefox step 2 Sec-Fetch-Dest: received document, recorded no value",
                "webkit landed on / with 3 steps received and 2 recorded, of 3",
            ],
            differences);
    }

    [Fact]
    public async Task An_engine_that_does_not_launch_is_named_and_the_others_are_still_compared()
    {
        // Mutation: dropping the engines that did not launch from DifferencesAsync leaves WebKit's line alone, and
        // returning on them leaves Firefox's alone.
        IReadOnlyList<string> differences = await CompareAsync(
            new(new Dictionary<string, ChainStep[]>(StringComparer.Ordinal) { ["chromium"] = [Sent, Sent, Sent], ["webkit"] = [Sent with { Mode = null }, Sent, Sent] }, "firefox: exited 1"),
            Sent, Sent, Sent);

        Assert.Equal(["firefox did not launch: firefox: exited 1", "webkit step 1 Sec-Fetch-Mode: received navigate, recorded no value"], differences);
    }

    [Fact]
    public async Task A_value_the_listener_did_not_receive_is_a_difference_though_none_was_recorded()
    {
        // Mutation: comparing the two values without asking for the listener's passes two empty ones and fails this test.
        ChainStep unsent = Sent with { Dest = null };
        Dictionary<string, ChainStep[]> recorded = FragmentsObserver.Engines.ToDictionary(name => name, _ => new[] { Sent, unsent, Sent }, StringComparer.Ordinal);

        IReadOnlyList<string> differences = await CompareAsync(new(recorded), Sent, unsent, Sent);

        Assert.Equal(FragmentsObserver.Engines.Select(name => $"{name} step 2 Sec-Fetch-Dest: the listener received no value"), differences);
    }

    /// <summary>
    /// A shell and a provider on one loopback port, told apart as <c>127.0.0.1</c> and <c>localhost</c>, which are two sites:
    /// <c>/bff/login</c>, then <c>/bff/chain</c> and the provider for each of two fragments, <c>/bff/chain</c> again, and <c>/</c>.
    /// </summary>
    private sealed class LoopbackChain : IDisposable
    {
        public const string ProviderHost = "localhost";

        private readonly TcpListener listener = new(IPAddress.Loopback, 0);
        private readonly CancellationTokenSource stop = new();
        private readonly List<ChainStep> received = [];

        public Uri Shell => new($"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}/");

        public static LoopbackChain Start()
        {
            LoopbackChain chain = new();
            chain.listener.Start();
            _ = Task.Run(chain.AcceptAsync);
            return chain;
        }

        /// <summary>The three headers of each <c>/bff/chain</c> request since the last call, in order.</summary>
        public IReadOnlyList<ChainStep> TakeReceived()
        {
            lock (received)
            {
                ChainStep[] taken = [.. received];
                received.Clear();
                return taken;
            }
        }

        private async Task AcceptAsync()
        {
            try
            {
                while (true)
                {
                    TcpClient client = await listener.AcceptTcpClientAsync(stop.Token);
                    // Each its own task: a browser may open a connection it sends nothing on.
                    _ = Task.Run(() => AnswerAsync(client));
                }
            }
            catch (Exception ended) when (ended is OperationCanceledException or ObjectDisposedException or SocketException)
            {
                // The test has ended.
            }
        }

        private async Task AnswerAsync(TcpClient client)
        {
            using (client)
            {
                try
                {
                    NetworkStream stream = client.GetStream();
                    using StreamReader reader = new(stream, Encoding.ASCII, leaveOpen: true);
                    string[] request = (await reader.ReadLineAsync(stop.Token) ?? "").Split(' ');
                    Dictionary<string, string> headers = new(StringComparer.OrdinalIgnoreCase);
                    while (await reader.ReadLineAsync(stop.Token) is { Length: > 0 } line)
                    {
                        int colon = line.IndexOf(':', StringComparison.Ordinal);
                        headers[line[..colon]] = line[(colon + 1)..].Trim();
                    }

                    if (request.Length != 3 || !Uri.TryCreate(Shell, request[1], out Uri? target))
                    {
                        return;
                    }

                    bool onProvider = headers.GetValueOrDefault("Host")?.StartsWith(ProviderHost, StringComparison.OrdinalIgnoreCase) == true;
                    if (!onProvider && target.AbsolutePath == FragmentsWorkloads.ChainPath)
                    {
                        lock (received)
                        {
                            received.Add(new ChainStep(headers.GetValueOrDefault(Headers[0]), headers.GetValueOrDefault(Headers[1]), headers.GetValueOrDefault(Headers[2])));
                        }
                    }

                    // One request a connection: the routing proxy routes a connection by its first.
                    string answer = Next(onProvider, target.AbsolutePath, target.Query) is { } location
                        ? $"HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        : "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 21\r\nConnection: close\r\n\r\n<!doctype html><p>end";
                    await stream.WriteAsync(Encoding.ASCII.GetBytes(answer), stop.Token);
                }
                catch (Exception ended) when (ended is IOException or SocketException or OperationCanceledException or ObjectDisposedException)
                {
                    // The browser closed the connection, or the test has ended.
                }
            }
        }

        /// <summary>Where a request goes next, its query counting the fragments signed in; null for the page.</summary>
        private string? Next(bool onProvider, string path, string query) => (onProvider, path, query) switch
        {
            (false, "/bff/login", _) => $"{FragmentsWorkloads.ChainPath}?done=0",
            (false, FragmentsWorkloads.ChainPath, "?done=2") => "/",
            (false, FragmentsWorkloads.ChainPath, _) => $"http://{ProviderHost}:{Shell.Port}/oauth2/authorize{query}",
            (true, "/oauth2/authorize", "?done=0") => $"{Shell}{FragmentsWorkloads.ChainPath[1..]}?done=1",
            (true, "/oauth2/authorize", "?done=1") => $"{Shell}{FragmentsWorkloads.ChainPath[1..]}?done=2",
            _ => null,
        };

        public void Dispose()
        {
            stop.Cancel();
            listener.Stop();
            stop.Dispose();
        }
    }
}
