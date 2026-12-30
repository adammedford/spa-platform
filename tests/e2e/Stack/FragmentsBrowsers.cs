using System.Collections;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Gateway.TestHarness;
using Microsoft.Playwright;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// One response to a main-frame navigation request, as the browser received it: its status, its path
/// with every query value and fragment removed (#1005 O1), whether it came from the provider, and the
/// Fetch Metadata the request carried (#961 O13). Nothing else of the request or response is kept.
/// </summary>
public sealed record Hop(int Status, string Path, bool OnProvider, string? Site, string? Mode, string? Dest)
{
    /// <summary>
    /// Whether the response sent the browser on: the Fetch standard's redirect statuses, 301, 302, 303, 307 and 308
    /// (https://fetch.spec.whatwg.org/#redirect-status). A 304 answers a revalidation and is none (#1933).
    /// </summary>
    public bool IsRedirect => Status is 301 or 302 or 303 or 307 or 308;
}

/// <summary>One navigation: its hops in order, the path it came to rest on (null when it stopped with an error), and whether the provider showed its form.</summary>
public sealed record Navigation(IReadOnlyList<Hop> Hops, string? Landed, bool Prompted)
{
    /// <summary>The navigation's runs of redirects, split wherever a page interrupted them (#1005 O1).</summary>
    public IReadOnlyList<IReadOnlyList<Redirect>> Runs => FragmentsNavigations.Runs(Hops);
}

/// <summary>A page in one engine's fresh profile, on the cell through the routing proxy.</summary>
public interface IEnginePage : IAsyncDisposable
{
    /// <summary>
    /// Navigates to <paramref name="url"/> and records each hop until the page is on <paramref name="landed"/>
    /// or the provider shows its form; with <paramref name="fill"/> the form is filled as the deployed stack
    /// fills it and the navigation goes on to <paramref name="landed"/>.
    /// </summary>
    Task<Navigation> NavigateAsync(Uri url, bool fill, string landed, CancellationToken ct);

    /// <summary>A script run on the page, as the page's own code would run it, answering JSON.</summary>
    Task<JsonElement> EvaluateAsync(string script, object? argument, CancellationToken ct);

    /// <summary>Drops the cookies the gateway set on the shell's host and keeps the provider's, so the next sign-in meets a live managed-login session.</summary>
    Task ForgetGatewayAsync(CancellationToken ct);

    /// <summary>
    /// <see cref="NavigateAsync"/>, keeping the first <c>/bff/chain</c> step the navigation sent as a
    /// <see cref="HeldStep"/>, which any page can navigate to again later (N-46's replayed, foreign and expired
    /// steps); null when the navigation sent none.
    /// </summary>
    Task<(Navigation Navigation, HeldStep? Held)> NavigateHoldingAsync(Uri url, bool fill, string landed, CancellationToken ct);
}

/// <summary>
/// A <c>/bff/chain</c> step's URL, kept to be sent again. Its query is the continuation, which N-16 keeps out of
/// every output, so it prints as its path alone and only a page reads the URL.
/// </summary>
public sealed class HeldStep
{
    internal HeldStep(Uri url) => Url = url;

    /// <summary>The step's whole URL, continuation included: for a page's navigation, never for a record or a message.</summary>
    internal Uri Url { get; }

    public override string ToString() => Url.AbsolutePath + " (held)";
}

/// <summary>One launched engine: its name as <see cref="FragmentsObserver.Engines"/> spells it, its version, and fresh profiles.</summary>
public interface IEngine
{
    string Name { get; }

    string Version { get; }

    Task<IEnginePage> OpenAsync(CancellationToken ct);
}

/// <summary>
/// The engines a row runs in. <see cref="LaunchAsync"/> answers the ones that launched and the reason
/// each other did not: an engine that does not launch is missing from the record, which the observer
/// reports, never a pass on the others. O1 alone is refused instead (<see cref="FragmentsBrowserRows.RedirectsAsync"/>).
/// </summary>
public interface IEngines : IAsyncDisposable
{
    Task<(IReadOnlyList<IEngine> Launched, IReadOnlyList<string> Refused)> LaunchAsync(IReadOnlyList<string> names, CancellationToken ct);

    /// <summary>
    /// <see cref="LaunchAsync"/> with Firefox's network log on, for O13's chain alone: the Fetch Metadata of each
    /// <c>/bff/chain</c> step comes from it (<see cref="FirefoxNetworkLog"/>, #2071). It holds every credential the browser
    /// sends, so no other row asks for it.
    /// </summary>
    Task<(IReadOnlyList<IEngine> Launched, IReadOnlyList<string> Refused)> LaunchWithFirefoxLogAsync(IReadOnlyList<string> names, CancellationToken ct);
}

/// <summary>What the browser rows read from navigations, with no browser: runs, chain hops, Fetch Metadata.</summary>
public static class FragmentsNavigations
{
    /// <summary>Consecutive redirects, split at every hop that is not one (a page); an empty run is dropped.</summary>
    public static IReadOnlyList<IReadOnlyList<Redirect>> Runs(IEnumerable<Hop> hops)
    {
        List<IReadOnlyList<Redirect>> runs = [];
        List<Redirect> run = [];
        foreach (Hop hop in hops)
        {
            if (hop.IsRedirect)
            {
                run.Add(new Redirect(hop.Status, hop.Path));
                continue;
            }

            if (run.Count > 0)
            {
                runs.Add(run);
                run = [];
            }
        }

        if (run.Count > 0)
        {
            runs.Add(run);
        }

        return runs;
    }

    /// <summary>
    /// The navigation's chain hops (#1005 O1 "per hop"): from each <c>/bff/chain</c> step that sends the browser
    /// to the provider, for a fragment's sign-in, up to the next step, each as its runs. A chain at N
    /// fragments has N + 1 steps (src/Platform.Identity/BffFragments.cs): the last finds no fragment left and
    /// redirects to <c>returnUrl</c>, so it is the chain's end, not a hop.
    /// </summary>
    public static IReadOnlyList<IReadOnlyList<IReadOnlyList<Redirect>>> ChainHops(Navigation navigation)
    {
        int[] starts = [.. HopStarts(navigation)];
        return [.. starts.Select(start =>
        {
            int end = Enumerable.Range(start + 1, navigation.Hops.Count - start - 1).FirstOrDefault(i => IsStep(navigation.Hops[i]), navigation.Hops.Count);
            return Runs(navigation.Hops.Skip(start).Take(end - start));
        })];
    }

    /// <summary>
    /// The Fetch Metadata each <c>/bff/chain</c> step that starts a hop carried, in order (#961 O13), as the browser
    /// sent it: #1005 O13 says "from its request line", but the gateway's request line carries no
    /// <c>Sec-Fetch-*</c> field (contracts/telemetry.md, "Log fields"), so the request the engine sent is the record:
    /// as Playwright reports it for Chromium and WebKit, and from Firefox's own network log for Firefox
    /// (<see cref="HopRecorder"/>, #2071).
    /// </summary>
    public static IReadOnlyList<ChainStep> ChainSteps(Navigation navigation) =>
        [.. HopStarts(navigation).Select(i => navigation.Hops[i]).Select(hop => new ChainStep(hop.Site, hop.Mode, hop.Dest))];

    private static IEnumerable<int> HopStarts(Navigation navigation) =>
        Enumerable.Range(0, navigation.Hops.Count).Where(i => IsStep(navigation.Hops[i]) && i + 1 < navigation.Hops.Count && navigation.Hops[i + 1].OnProvider);

    private static bool IsStep(Hop hop) => !hop.OnProvider && hop.Path == FragmentsWorkloads.ChainPath;
}

/// <summary>
/// The hops of one navigation (#1933): each response kept as it arrives, and its request's Fetch Metadata read by
/// <see cref="HopsAsync"/> once the navigation has ended and before its page closes.
///
/// <para>The values come from <c>Request.AllHeadersAsync</c>, the complete set
/// (https://playwright.dev/dotnet/docs/api/class-request#request-all-headers). <c>Request.Headers</c> "does not return
/// security-related headers, including cookie-related ones" (#request-headers), and Chromium leaves <c>Sec-Fetch-*</c> out
/// of it (#1011 row 9; PlaywrightEnginesTests). The complete set holds the session cookie, so the three values are taken
/// from it and nothing else is kept, printed or recorded (N-16).</para>
///
/// <para>Firefox is the exception (#2071): Playwright 1.63.0 leaves <c>Sec-Fetch-*</c> out of the complete set too for a
/// request a redirect made, which every <c>/bff/chain</c> step is. Given the launch's <paramref name="log"/>, those steps
/// on the shell's host take their values from it alone, matched in order, and all stay empty unless it holds exactly one
/// request for each such response.</para>
/// </summary>
public sealed class HopRecorder(string providerHost, TimeSpan? bound = null, FirefoxNetworkLog? log = null)
{
    /// <summary>
    /// How long <see cref="HopsAsync"/> waits for every request's headers together. A request whose headers cannot be read
    /// by then leaves its three values empty, which <see cref="FragmentsObserver.Chain"/> reports as not proved, and loses
    /// no hop, since O1 records navigations that stop with an error.
    /// </summary>
    public static readonly TimeSpan HeadersBound = TimeSpan.FromSeconds(5);

    private readonly List<IResponse> responses = [];

    public void Keep(IResponse response)
    {
        lock (responses)
        {
            responses.Add(response);
        }
    }

    public async Task<IReadOnlyList<Hop>> HopsAsync(CancellationToken ct)
    {
        IResponse[] kept;
        lock (responses)
        {
            kept = [.. responses];
        }

        Task<(string? Site, string? Mode, string? Dest)>[] reads = [.. kept.Select(response => FetchMetadataAsync(response.Request))];
        // WhenAny never throws, so a failed read's exception, whose text is Playwright's, goes nowhere.
        await Task.WhenAny(Task.WhenAll(reads), Task.Delay(bound ?? HeadersBound, ct));
        ct.ThrowIfCancellationRequested();

        IReadOnlyList<ChainStep>? logged = log is null ? null : await log.ChainRequestsAsync(ct);
        if (log is not null && logged?.Count != kept.Count(response => log.IsStep(new Uri(response.Url))))
        {
            logged = null;
        }

        int step = 0;
        List<Hop> hops = [];
        foreach ((IResponse response, Task<(string? Site, string? Mode, string? Dest)> read) in kept.Zip(reads))
        {
            Uri at = new(response.Url);
            (string? site, string? mode, string? dest) = read.IsCompletedSuccessfully ? await read : default;
            if (log?.IsStep(at) == true)
            {
                (site, mode, dest) = logged?[step++] ?? new ChainStep(null, null, null);
            }

            hops.Add(new Hop(response.Status, at.AbsolutePath, at.Host == providerHost, site, mode, dest));
        }

        return hops;
    }

    private static async Task<(string? Site, string? Mode, string? Dest)> FetchMetadataAsync(IRequest request)
    {
        // Lower-cased names, as Playwright documents them.
        Dictionary<string, string> complete = await request.AllHeadersAsync();
        return (complete.GetValueOrDefault("sec-fetch-site"), complete.GetValueOrDefault("sec-fetch-mode"), complete.GetValueOrDefault("sec-fetch-dest"));
    }
}

/// <summary>
/// What <see cref="PlaywrightEngines"/> needs of the stack it drives: the domain every app host sits under, the local
/// port that answers for them, the provider's host, and how a login the page has at the provider is completed.
/// </summary>
public sealed record EngineTarget(string Domain, int LocalPort, string ProviderHost, Func<IBrowserContext, IPage, CancellationToken, Task> CompleteLoginAsync)
{
    /// <summary>
    /// The certificate keys Chromium trusts beyond the workstation's store, by its switch (<see cref="ForeignSites.TrustSwitch"/>):
    /// a stand-in load balancer's, which no store trusts. Firefox and WebKit take no such switch and refuse it. None on
    /// the cell, whose certificate must chain to the authority certs.sh installed.
    /// </summary>
    public IReadOnlyList<string> TrustedKeys { get; init; } = [];

    /// <summary>The cell through its tunnel, its login filled as the deployed stack fills it, trusting what the workstation trusts and nothing else.</summary>
    public static EngineTarget Of(DeployedStack stack, HarnessApp shell) =>
        new(stack.Cell.Domain, stack.TunnelLocalPort, stack.ProviderHost, (context, page, ct) => stack.CompleteLoginCancellableAsync(new Profile(stack, context, page), shell, ct));
}

/// <summary>
/// Chromium, Firefox and WebKit from Microsoft.Playwright, each on the target's stack through <see cref="RoutingProxy"/>:
/// the app hosts to the local port, every other host direct, since Firefox and WebKit take no host-resolver
/// switch. Each trusts what the workstation trusts (Firefox through its enterprise-roots preference) and
/// <see cref="EngineTarget.TrustedKeys"/>, and none ignores a certificate error. Installed and launched only
/// by its two launch methods, which a deployed row calls after its skip and FetchMetadataTests when asked for by name (#2108).
/// </summary>
public sealed partial class PlaywrightEngines(EngineTarget target, HarnessApp shell) : IEngines
{
    private readonly List<(IBrowser Browser, FirefoxNetworkLog? Log)> browsers = [];
    private IPlaywright? playwright;
    private RoutingProxy? proxy;

    /// <summary>Launches an engine by its name; a test gives a stand-in, and then nothing is installed and no Playwright driver starts.</summary>
    internal Func<string, BrowserTypeLaunchOptions, Task<IBrowser>>? Launcher { get; init; }

    /// <summary>This process's environment, which a logged Firefox keeps whole.</summary>
    internal Func<IReadOnlyDictionary<string, string>> ProcessEnvironment { get; init; } = () =>
        Environment.GetEnvironmentVariables().Cast<DictionaryEntry>().ToDictionary(each => (string)each.Key, each => (string?)each.Value ?? "", StringComparer.Ordinal);

    public Task<(IReadOnlyList<IEngine> Launched, IReadOnlyList<string> Refused)> LaunchAsync(IReadOnlyList<string> names, CancellationToken ct) => LaunchAsync(names, logged: false, ct);

    public Task<(IReadOnlyList<IEngine> Launched, IReadOnlyList<string> Refused)> LaunchWithFirefoxLogAsync(IReadOnlyList<string> names, CancellationToken ct) => LaunchAsync(names, logged: true, ct);

    private async Task<(IReadOnlyList<IEngine> Launched, IReadOnlyList<string> Refused)> LaunchAsync(IReadOnlyList<string> names, bool logged, CancellationToken ct)
    {
        if (Launcher is null)
        {
            int installed = Microsoft.Playwright.Program.Main(["install", .. names]);
            if (installed != 0)
            {
                return ([], [.. names.Select(name => $"{name}: Playwright's installer exited {installed}")]);
            }

            playwright ??= await Playwright.CreateAsync();
        }

        proxy ??= RoutingProxy.Start(target.Domain, target.LocalPort);
        List<IEngine> launched = [];
        List<string> refused = [];
        foreach (string name in names)
        {
            ct.ThrowIfCancellationRequested();
            FirefoxNetworkLog? log = null;
            bool kept = false;
            try
            {
                IReadOnlyDictionary<string, string>? environment = null;
                if (logged && name == "firefox")
                {
                    IReadOnlyDictionary<string, string> process = ProcessEnvironment();
                    log = FirefoxNetworkLog.Create(process, shell.Origin.Host);
                    environment = log?.Environment(process);
                    if (log is null)
                    {
                        Console.WriteLine($"firefox starts without its network log, so its chain is not proved: there is no private directory for it outside {FragmentsEvidence.Variable}");
                    }
                }

                IBrowser browser = await StartAsync(name, new()
                {
                    Headless = true,
                    Args = name == "chromium" && target.TrustedKeys.Count > 0 ? [ForeignSites.TrustSwitch([.. target.TrustedKeys])] : null,
                    Proxy = new() { Server = $"http://127.0.0.1:{proxy.Port}" },
                    FirefoxUserPrefs = name == "firefox" ? new Dictionary<string, object> { ["security.enterprise_roots.enabled"] = true } : null,
                    Env = environment,
                });
                browsers.Add((browser, log));
                kept = true;
                launched.Add(new Engine(name, browser, log, target, shell));
            }
            catch (PlaywrightException failed)
            {
                string reason = ReasonOf(name, failed.Message);
                refused.Add(reason);
                Console.WriteLine($"not launched: {reason}");
            }
            finally
            {
                if (!kept)
                {
                    log?.Delete();
                }
            }
        }

        return (launched, refused);
    }

    private Task<IBrowser> StartAsync(string name, BrowserTypeLaunchOptions options) => Launcher is not null ? Launcher(name, options) : (name switch
    {
        "chromium" => playwright!.Chromium,
        "firefox" => playwright!.Firefox,
        "webkit" => playwright!.Webkit,
        _ => throw new ArgumentException($"{name} is no engine Playwright ships", nameof(name)),
    }).LaunchAsync(options);

    /// <summary>
    /// Why an engine did not launch, from Playwright's message (#1935): its first line and, where the browser wrote to
    /// its standard error, those lines after the code or signal it exited with. Playwright lists the browser's log under
    /// the first line, then repeats it under <c>Call log:</c>; the rest of it, the <c>&lt;launching&gt;</c> command line
    /// among it, is left out. A row's output prints the reason and a refusal's message carries it, so the home directory
    /// is printed as <c>~</c> and the whole passes <see cref="FragmentsEvidence.Screened"/>.
    /// </summary>
    public static string ReasonOf(string name, string message)
    {
        ArgumentNullException.ThrowIfNull(message);
        string[] lines = [.. message.Split('\n').Select(line => line.TrimEnd('\r'))];
        string reason = lines[0];
        string[] errors = [.. lines.Select(line => BrowserError().Match(line)).Where(match => match.Success).Select(match => match.Groups["text"].Value)];
        if (errors.Length > 0)
        {
            Match exit = lines.Select(line => BrowserExit().Match(line)).FirstOrDefault(match => match.Success) ?? Match.Empty;
            string ended = !exit.Success ? "" : exit.Groups["code"].Value == "null" ? $" (signal {exit.Groups["signal"].Value})" : $" (exit code {exit.Groups["code"].Value})";
            reason += ended + string.Concat(errors.Select(error => " [err] " + error));
        }

        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        return $"{name}: {FragmentsEvidence.Screened(home.Length > 1 ? reason.Replace(home, "~", StringComparison.Ordinal) : reason)}";
    }

    // The log lines as Playwright 1.63.0's processLauncher writes them: [pid=N][err] text, and
    // [pid=N] <process did exit: exitCode=N, signal=S>, either value null.
    // Anchored, since the repeat under "Call log:" is the same lines, each after "  - ".
    [GeneratedRegex(@"^\[pid=[^\]]*\]\[err\] (?<text>.*)$", RegexOptions.ExplicitCapture, RegexTimeout.Milliseconds)]
    private static partial Regex BrowserError();

    [GeneratedRegex(@"^\[pid=[^\]]*\] <process did exit: exitCode=(?<code>[^,]*), signal=(?<signal>[^>]*)>$", RegexOptions.ExplicitCapture, RegexTimeout.Milliseconds)]
    private static partial Regex BrowserExit();

    /// <summary>
    /// Closes every browser, each Firefox's log deleted once it has: one that fails to close, or a log that is not
    /// removed, keeps no other browser open and no other log on the disk, and the failures are thrown at the end.
    /// </summary>
    public async ValueTask DisposeAsync()
    {
        List<Exception> failures = [];
        foreach ((IBrowser browser, FirefoxNetworkLog? log) in browsers)
        {
            try
            {
                await browser.DisposeAsync();
            }
            catch (Exception failed)
            {
                failures.Add(failed);
            }

            try
            {
                log?.Delete();
            }
            catch (Exception failed) when (failed is IOException or UnauthorizedAccessException)
            {
                failures.Add(failed);
            }
        }

        browsers.Clear();
        playwright?.Dispose();
        proxy?.Dispose();
        if (failures.Count > 0)
        {
            throw new AggregateException(failures);
        }
    }

    private sealed class Engine(string name, IBrowser browser, FirefoxNetworkLog? log, EngineTarget target, HarnessApp shell) : IEngine
    {
        public string Name => name;

        public string Version => browser.Version;

        public async Task<IEnginePage> OpenAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            IBrowserContext context = await browser.NewContextAsync(new() { IgnoreHTTPSErrors = false });
            return new EnginePage(context, await context.NewPageAsync(), log, target, shell);
        }
    }

    private sealed class EnginePage(IBrowserContext context, IPage page, FirefoxNetworkLog? log, EngineTarget target, HarnessApp shell) : IEnginePage
    {
        public async Task<Navigation> NavigateAsync(Uri url, bool fill, string landed, CancellationToken ct)
        {
            HopRecorder recorder = new(target.ProviderHost, log: log);
            void Seen(object? sender, IResponse response)
            {
                if (response.Request.IsNavigationRequest && response.Frame == page.MainFrame)
                {
                    recorder.Keep(response);
                }
            }

            page.Response += Seen;
            string? at = null;
            bool prompted = false;
            try
            {
                string end = new Uri(url, landed).ToString();
                await Redacted.PlaywrightAsync(() => page.GotoAsync(url.ToString()));
                await Redacted.PlaywrightAsync(() => page.WaitForURLAsync(reached => reached == end || new Uri(reached).Host == target.ProviderHost));
                bool stopped = false;
                if (new Uri(page.Url).Host == target.ProviderHost)
                {
                    prompted = await page.Locator("input[name='username']:visible").First.IsVisibleAsync()
                        || await Redacted.PlaywrightAsync(async () =>
                        {
                            await page.Locator("input[name='username']:visible").First.WaitForAsync(new() { Timeout = 10_000 });
                            return true;
                        });
                    stopped = !fill;
                    if (fill)
                    {
                        await target.CompleteLoginAsync(context, page, ct);
                        await Redacted.PlaywrightAsync(() => page.WaitForURLAsync(end));
                    }
                }

                at = stopped ? null : new Uri(page.Url).AbsolutePath;
            }
            catch (PlaywrightException)
            {
                // It stopped with an error: the hops up to it are the record (#1005 O1).
            }
            finally
            {
                page.Response -= Seen;
            }

            return new Navigation(await recorder.HopsAsync(ct), at, prompted);
        }

        public async Task<(Navigation Navigation, HeldStep? Held)> NavigateHoldingAsync(Uri url, bool fill, string landed, CancellationToken ct)
        {
            HeldStep? held = null;
            void Sent(object? sender, IRequest request)
            {
                // The Request event fires for each request of a redirect chain (https://playwright.dev/dotnet/docs/api/class-request#request-redirected-from),
                // where a route handler sees only the first; the step is kept, never stopped.
                if (request.IsNavigationRequest && request.Frame == page.MainFrame && Uri.TryCreate(request.Url, UriKind.Absolute, out Uri? at)
                    && at.Host == shell.Origin.Host && at.AbsolutePath == FragmentsWorkloads.ChainPath)
                {
                    Interlocked.CompareExchange(ref held, new HeldStep(at), null);
                }
            }

            page.Request += Sent;
            try
            {
                return (await NavigateAsync(url, fill, landed, ct), Volatile.Read(ref held));
            }
            finally
            {
                page.Request -= Sent;
            }
        }

        public async Task<JsonElement> EvaluateAsync(string script, object? argument, CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            return await Redacted.PlaywrightAsync(() => page.EvaluateAsync<JsonElement>(script, argument));
        }

        public async Task ForgetGatewayAsync(CancellationToken ct)
        {
            ct.ThrowIfCancellationRequested();
            await context.ClearCookiesAsync(new() { Domain = shell.Origin.Host });
        }

        public ValueTask DisposeAsync() => context.DisposeAsync();
    }
}

/// <summary>
/// An HTTP CONNECT proxy on loopback: a tunnel to a host under the cell's domain goes to the cell's tunnel
/// port on loopback, and every other to the host itself. It sees only the CONNECT line; TLS runs end to
/// end inside it, so it reads no request, cookie or token. A plain-HTTP request to loopback, which
/// O1's boundary probe and FetchMetadataTests (#2108) send, is forwarded to its port as it stands.
/// </summary>
public sealed class RoutingProxy : IDisposable
{
    private readonly TcpListener listener;
    private readonly CancellationTokenSource stop = new();

    private RoutingProxy(TcpListener listener) => this.listener = listener;

    public int Port => ((IPEndPoint)listener.LocalEndpoint).Port;

    /// <summary>Where a CONNECT to <paramref name="host"/> goes: the tunnel for the cell's hosts, the host itself for any other.</summary>
    public static (string Host, int Port) Route(string host, int port, string domain, int tunnelPort) =>
        host == domain || host.EndsWith("." + domain, StringComparison.OrdinalIgnoreCase) ? ("127.0.0.1", tunnelPort) : (host, port);

    public static RoutingProxy Start(string domain, int tunnelPort)
    {
        TcpListener listener = new(IPAddress.Loopback, 0);
        listener.Start();
        RoutingProxy proxy = new(listener);
        _ = Task.Run(() => proxy.AcceptAsync(domain, tunnelPort));
        return proxy;
    }

    private async Task AcceptAsync(string domain, int tunnelPort)
    {
        while (!stop.IsCancellationRequested)
        {
            TcpClient client;
            try
            {
                client = await listener.AcceptTcpClientAsync(stop.Token);
            }
            catch (Exception ended) when (ended is OperationCanceledException or ObjectDisposedException or SocketException)
            {
                return;
            }

            _ = Task.Run(() => TunnelAsync(client, domain, tunnelPort));
        }
    }

    private async Task TunnelAsync(TcpClient client, string domain, int tunnelPort)
    {
        using (client)
        {
            try
            {
                NetworkStream down = client.GetStream();
                string head = await HeadAsync(down, stop.Token);
                string[] line = head.Split(' ', 3);
                if (line is [_, string absolute, _] && Uri.TryCreate(absolute, UriKind.Absolute, out Uri? plain) && plain.Scheme == "http" && plain.IsLoopback)
                {
                    await ForwardAsync(down, head, absolute, plain);
                    return;
                }

                string authority = line is ["CONNECT", string named, _] ? named : "";
                int colon = authority.LastIndexOf(':');
                if (colon < 1 || !int.TryParse(authority[(colon + 1)..], System.Globalization.CultureInfo.InvariantCulture, out int port))
                {
                    await down.WriteAsync("HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\n\r\n"u8.ToArray(), stop.Token);
                    return;
                }

                (string host, int to) = Route(authority[..colon], port, domain, tunnelPort);
                using TcpClient upstream = new();
                await upstream.ConnectAsync(host, to, stop.Token);
                await down.WriteAsync("HTTP/1.1 200 Connection Established\r\n\r\n"u8.ToArray(), stop.Token);
                NetworkStream up = upstream.GetStream();
                await Task.WhenAny(down.CopyToAsync(up, stop.Token), up.CopyToAsync(down, stop.Token));
            }
            catch (Exception closed) when (closed is IOException or SocketException or OperationCanceledException)
            {
                // A tunnel ends when either side closes; nothing of it is printed.
            }
        }
    }

    /// <summary>
    /// A plain-HTTP request to loopback, as an engine that proxies loopback sends it (O1's boundary probe):
    /// the head sent on in origin form, then the two directions piped.
    /// </summary>
    private async Task ForwardAsync(NetworkStream down, string head, string absolute, Uri target)
    {
        using TcpClient upstream = new();
        await upstream.ConnectAsync(IPAddress.Loopback, target.Port, stop.Token);
        NetworkStream up = upstream.GetStream();
        int first = head.IndexOf(absolute, StringComparison.Ordinal);
        await up.WriteAsync(Encoding.ASCII.GetBytes(head[..first] + target.PathAndQuery + head[(first + absolute.Length)..]), stop.Token);
        await Task.WhenAny(down.CopyToAsync(up, stop.Token), up.CopyToAsync(down, stop.Token));
    }

    /// <summary>The request head, read a byte at a time up to its blank line, at most 8 KiB.</summary>
    private static async Task<string> HeadAsync(NetworkStream stream, CancellationToken ct)
    {
        StringBuilder head = new();
        byte[] one = new byte[1];
        while (head.Length < 8192 && await stream.ReadAsync(one, ct) == 1)
        {
            head.Append((char)one[0]);
            if (head.Length >= 4 && head.ToString(head.Length - 4, 4) == "\r\n\r\n")
            {
                break;
            }
        }

        return head.ToString();
    }

    public void Dispose()
    {
        stop.Cancel();
        listener.Stop();
        stop.Dispose();
    }
}
