using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Platform.Abstractions;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// The browser rows' drives (#1005 O1, O5, O8, O12 and both O13 rows), over <see cref="IEngines"/>, so a test runs
/// each against scripted engines and the driver against Chromium, Firefox and WebKit on the cell. O1 and O5
/// pull the levers they need, the shell's entry at each N and a release carrying O5's pages, through spactl
/// and put the entry back (#1411's decision of 2026-11-24).
/// </summary>
public sealed class FragmentsBrowserRows(IEngines engines, HarnessAppUrl shell)
{
    /// <summary>The path every sign-in returns to: the shell's root, which <c>returnUrl</c> names.</summary>
    public const string ReturnUrl = "/";

    /// <summary>The range O1's boundary probe walks: the Fetch standard's 20 inside it.</summary>
    public static readonly IReadOnlyList<int> ProbeRange = [.. Enumerable.Range(16, 9)];

    public TimeProvider Clock { get; init; } = TimeProvider.System;

    public Func<TimeSpan, CancellationToken, Task> Delay { get; init; } = Task.Delay;

    /// <summary>Each engine that launched, by the name and version a record names its user agent with.</summary>
    public static string AgentOf(IEngine engine) => $"{engine.Name} {engine.Version}";

    private Uri Login(string? fragment = null) =>
        shell.Url(fragment is null ? "/bff/login?returnUrl=%2F" : $"/bff/login?fragment={Uri.EscapeDataString(fragment)}&returnUrl=%2F");

    /// <summary>O13's chain (F-42): in each engine, one interactive sign-in, each hop's step with its Fetch Metadata, and whether it reached <c>returnUrl</c>.</summary>
    public async Task<(ChainRecord Record, IReadOnlyList<string> Agents, IReadOnlyList<string> Refused)> ChainAsync(CancellationToken ct)
    {
        (IReadOnlyList<IEngine> launched, IReadOnlyList<string> refused) = await engines.LaunchWithFirefoxLogAsync(FragmentsObserver.Engines, ct);
        List<ChainRun> runs = [];
        foreach (IEngine engine in launched)
        {
            await using IEnginePage page = await engine.OpenAsync(ct);
            Navigation navigation = await page.NavigateAsync(Login(), fill: true, ReturnUrl, ct);
            runs.Add(new ChainRun(AgentOf(engine), FragmentsNavigations.ChainSteps(navigation), navigation.Landed == ReturnUrl));
        }

        return (new ChainRecord(runs), [.. launched.Select(AgentOf)], refused);
    }

    /// <summary>
    /// O12 (F-41) in the first engine that launched: signed in on the shell, then <c>import()</c> of a fragment's
    /// entry at <c>entry.js</c> and of one at another name, each with the path of the chunk it fetched under
    /// its fragment.
    /// </summary>
    public async Task<(EntryImportRecord Record, IReadOnlyList<string> Agents)> EntryImportsAsync(IReadOnlyList<LiveFragment> fragments, CancellationToken ct)
    {
        (IReadOnlyList<IEngine> launched, _) = await engines.LaunchAsync(["chromium"], ct);
        if (launched.Count == 0)
        {
            return (new EntryImportRecord([]), []);
        }

        LiveFragment[] cases = [.. new[]
        {
            fragments.FirstOrDefault(fragment => fragment.Entry == PlatformPaths.DefaultEntry),
            fragments.FirstOrDefault(fragment => fragment.Entry != PlatformPaths.DefaultEntry),
        }.OfType<LiveFragment>()];
        await using IEnginePage page = await launched[0].OpenAsync(ct);
        Navigation signedIn = await page.NavigateAsync(Login(), fill: true, ReturnUrl, ct);
        List<EntryImport> imports = [];
        foreach (LiveFragment fragment in cases)
        {
            if (signedIn.Landed != ReturnUrl)
            {
                imports.Add(new EntryImport(fragment.FragmentId, fragment.Entry, null, null));
                continue;
            }

            JsonElement answer = await page.EvaluateAsync(ImportScript, new[] { fragment.FragmentId, fragment.Entry }, ct);
            imports.Add(new EntryImport(fragment.FragmentId, fragment.Entry,
                answer.GetProperty("loaded").GetBoolean(),
                answer.GetProperty("chunk").ValueKind == JsonValueKind.String ? answer.GetProperty("chunk").GetString() : null));
        }

        return (new EntryImportRecord(imports), [AgentOf(launched[0])]);
    }

    /// <summary>
    /// The page's own <c>import()</c> of the entry, then the first resource the browser fetched under the
    /// fragment's path that is not the entry: the relative chunk, by its path alone
    /// (https://www.w3.org/TR/resource-timing/).
    /// </summary>
    public const string ImportScript = """
        async ([id, entry]) => {
          const root = `/fragments/${id}/`;
          try { await import(root + entry); } catch { return { loaded: false, chunk: null }; }
          const chunk = performance.getEntriesByType("resource").map(each => new URL(each.name).pathname)
            .find(path => path.startsWith(root) && path !== root + entry);
          return { loaded: true, chunk: chunk ?? null };
        }
        """;

    /// <summary>
    /// O8 (F-40) in the first engine that launched: an interactive sign-in, then the fragment's
    /// <c>/bff/login?fragment=</c> inside the managed-login hour, with no form filled, and again once the
    /// hour and two minutes have passed since the sign-in. The shell's live fragments (<paramref name="live"/>)
    /// are read again after that wait, since another row may write the entry inside the hour: a fragment that is
    /// gone gets no second fallback, and the record names it (#1936).
    /// </summary>
    public async Task<(FallbackRecord Record, IReadOnlyList<string> Agents)> FallbackAsync(
        LiveFragment fragment, Func<CancellationToken, Task<IReadOnlyList<LiveFragment>>> live, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(live);
        (IReadOnlyList<IEngine> launched, _) = await engines.LaunchAsync(["chromium"], ct);
        if (launched.Count == 0)
        {
            return (new FallbackRecord(null, null, null), []);
        }

        await using IEnginePage page = await launched[0].OpenAsync(ct);
        Navigation signIn = await page.NavigateAsync(Login(), fill: true, ReturnUrl, ct);
        if (signIn.Landed != ReturnUrl || !signIn.Prompted)
        {
            return (new FallbackRecord(null, null, null), [AgentOf(launched[0])]);
        }

        DateTimeOffset signedIn = Clock.GetUtcNow();
        FallbackHalf inside = await HalfAsync(page, fragment, ct);
        await Delay(signedIn + FragmentsBounds.ManagedLoginHour + TimeSpan.FromMinutes(2) - Clock.GetUtcNow(), ct);
        if ((await live(ct)).All(each => each.FragmentId != fragment.FragmentId))
        {
            return (new FallbackRecord(signedIn, inside, null) { LeftLiveEntry = fragment.FragmentId }, [AgentOf(launched[0])]);
        }

        FallbackHalf after = await HalfAsync(page, fragment, ct);
        return (new FallbackRecord(signedIn, inside, after), [AgentOf(launched[0])]);
    }

    private async Task<FallbackHalf> HalfAsync(IEnginePage page, LiveFragment fragment, CancellationToken ct)
    {
        DateTimeOffset at = Clock.GetUtcNow();
        Navigation fallback = await page.NavigateAsync(Login(fragment.FragmentId), fill: false, ReturnUrl, ct);
        // A page is anything the fallback stopped on short of returnUrl; a prompt is the provider's form among them.
        bool ended = fallback.Landed == ReturnUrl || fallback.Prompted;
        return new FallbackHalf(at, ended ? fallback.Landed != ReturnUrl : null, ended ? fallback.Prompted : null);
    }

    /// <summary>
    /// The agents a row of every engine names: each launched engine by <see cref="AgentOf"/>, and each that did not
    /// launch by its name alone, so the observer reports its cases missing and the row never passes without it.
    /// </summary>
    private static IReadOnlyList<string> AgentsOf(IReadOnlyList<IEngine> launched) =>
        [.. launched.Select(AgentOf), .. FragmentsObserver.Engines.Where(name => launched.All(engine => engine.Name != name)).Select(name => $"{name} (not launched)")];

    /// <summary>
    /// O5 (F-39): the shell release carrying <see cref="ImportMapCases.Pages"/> published, the entry written at it with
    /// the cases' sources in its <c>script-src</c>, a wait for the cell to apply it, then in each engine one profile
    /// signed in, since the shell gate challenges a page without a session, and in it each page loaded and its
    /// specifier imported (<see cref="ImportMapCases.ProbeScript"/>). An engine whose sign-in did not reach
    /// <c>returnUrl</c> loads no page, and its cases stay unproved. The entry is then restored to the fixture's
    /// definition with the live release, fragments and csp carried over (<see cref="O5Lever"/>), whatever happened.
    /// </summary>
    public async Task<(ImportMapRecord Record, IReadOnlyList<string> Agents)> ImportMapAsync(O5Lever lever, CancellationToken ct)
    {
        (IReadOnlyList<IEngine> launched, _) = await engines.LaunchAsync(FragmentsObserver.Engines, ct);
        await lever.StartAsync(ct);
        return await Restoring.RunAsync(async () =>
        {
            await lever.PublishAsync(ct);
            await lever.WriteAsync(ct);
            await Delay(lever.Propagation, ct);
            List<MapCase> cases = [];
            foreach (IEngine engine in launched)
            {
                await using IEnginePage opened = await engine.OpenAsync(ct);
                Navigation signedIn = await opened.NavigateAsync(Login(), fill: true, ReturnUrl, ct);
                foreach (MapCasePage page in ImportMapCases.Pages)
                {
                    bool? imported = null;
                    if (signedIn.Landed == ReturnUrl)
                    {
                        string path = "/" + page.File;
                        Navigation loaded = await opened.NavigateAsync(shell.Url(path), fill: false, path, ct);
                        if (loaded.Landed == path)
                        {
                            JsonElement answer = await opened.EvaluateAsync(ImportMapCases.ProbeScript, page.Specifier, ct);
                            imported = answer.TryGetProperty("loaded", out JsonElement value) && value.ValueKind is JsonValueKind.True or JsonValueKind.False ? value.GetBoolean() : null;
                        }
                    }

                    cases.Add(new MapCase(AgentOf(engine), page.Case, imported));
                }
            }

            return (new ImportMapRecord(cases), AgentsOf(launched));
        }, lever.RestoreAsync, lever.Restore);
    }

    /// <summary>How long past <see cref="FragmentsBounds.ChainLifetime"/> the expired step is sent, so a clock's skew cannot make it a replay.</summary>
    public static readonly TimeSpan ExpiryMargin = TimeSpan.FromMinutes(1);

    /// <summary>How far a step's request line may stand outside the drive's own reading of when it sent the step: the skew between this machine's clock and the gateway's <c>ts</c>.</summary>
    public static readonly TimeSpan LineSlack = TimeSpan.FromSeconds(2);

    /// <summary>The bound on closing a refusal row's pages once it ends.</summary>
    public static readonly TimeSpan CloseBound = TimeSpan.FromMinutes(1);

    /// <summary>A page's read of its own session, with the trace the drive chose: its status only, since the body carries the request token.</summary>
    public const string SessionScript = """
        async (traceparent) => (await fetch("/bff/session", { headers: { traceparent } })).status
        """;

    /// <summary>
    /// O13's refusals (N-46) in each engine: one profile signs in, keeping its chain's first <c>/bff/chain</c> step,
    /// and a second signs in on its own. The kept step is sent again in the first (replayed) and in the second
    /// (foreign), and, once <see cref="FragmentsBounds.ChainLifetime"/> and <see cref="ExpiryMargin"/> have passed
    /// since it was kept, in the first again (expired). Each step is bracketed by reads of the version of the
    /// session it was sent with (<see cref="SessionVersions"/>), and its request line is read for the rule it was
    /// answered under, the replayed and foreign steps' inside the one wait that serves every engine. The pages are
    /// closed whatever happened, and a failed close is reported beside the drive's own failure, never over it.
    ///
    /// <para>The expired step is the step the chain already used: a step accepted past its expiry would find nothing
    /// left to do and land on <c>/</c> with the record unchanged, as the refusal does, so what tells the two apart is
    /// <c>auth.chain</c> on its line. A continuation never used would also show a broken expiry as a changed version,
    /// but keeping a redirect hop unsent needs the protocol's Fetch domain, which only Chromium has
    /// (<see cref="NavigationHold"/>), and a Playwright route never sees a redirect hop.</para>
    /// </summary>
    public async Task<(ChainRefusalRecord Record, IReadOnlyList<string> Agents)> ChainRefusalsAsync(SessionVersions reader, CancellationToken ct)
    {
        (IReadOnlyList<IEngine> launched, _) = await engines.LaunchAsync(FragmentsObserver.Engines, ct);
        List<IEnginePage> opened = [];
        List<ChainRefusal> cases = await Restoring.RunAsync(async () =>
        {
            List<SentStep> sent = [];
            List<(IEngine Engine, IEnginePage Own, HeldStep? Held, DateTimeOffset Kept)> expiring = [];
            foreach (IEngine engine in launched)
            {
                IEnginePage own = await engine.OpenAsync(ct);
                opened.Add(own);
                IEnginePage other = await engine.OpenAsync(ct);
                opened.Add(other);
                DateTimeOffset begun = Clock.GetUtcNow();
                (Navigation signIn, HeldStep? held) = await own.NavigateHoldingAsync(Login(), fill: true, ReturnUrl, ct);
                DateTimeOffset kept = Clock.GetUtcNow();
                Navigation otherSignIn = await other.NavigateAsync(Login(), fill: true, ReturnUrl, ct);
                held = signIn.Landed == ReturnUrl ? held : null;

                // The continuation was minted after the sign-in began, so an age counted from there is never understated.
                sent.Add(await RefusalAsync(engine, FragmentsObserver.Replayed, own, held, reader, begun, ct));
                sent.Add(await RefusalAsync(engine, FragmentsObserver.Foreign, otherSignIn.Landed == ReturnUrl ? other : null, held, reader, begun, ct));
                expiring.Add((engine, own, held, kept));
            }

            List<ChainRefusal> recorded = [.. await LinesAsync(sent, reader, ct)];
            if (expiring.Count > 0)
            {
                DateTimeOffset due = expiring.Max(each => each.Kept) + FragmentsBounds.ChainLifetime + ExpiryMargin;
                TimeSpan left = due - Clock.GetUtcNow();
                await Delay(left > TimeSpan.Zero ? left : TimeSpan.Zero, ct);
            }

            List<SentStep> expired = [];
            foreach ((IEngine engine, IEnginePage own, HeldStep? held, DateTimeOffset kept) in expiring)
            {
                // The step was kept once its sign-in returned, after the continuation's minting, so the age is never overstated.
                expired.Add(await RefusalAsync(engine, FragmentsObserver.Expired, own, held, reader, kept, ct));
            }

            recorded.AddRange(await LinesAsync(expired, reader, ct));
            return recorded;
        }, limit => CloseAsync(opened).WaitAsync(limit), CloseBound);

        return (new ChainRefusalRecord(cases), AgentsOf(launched));
    }

    /// <summary>A case as its step was sent, with what finds its request line: the session it went on and the drive's window around it.</summary>
    private sealed record SentStep(ChainRefusal Case, string? SessionRef, DateTimeOffset From, DateTimeOffset Until);

    /// <summary>One case: the session's version read, the held step sent in <paramref name="page"/>, the version read again; nulls where a part could not run.</summary>
    private async Task<SentStep> RefusalAsync(IEngine engine, string name, IEnginePage? page, HeldStep? held, SessionVersions reader, DateTimeOffset minted, CancellationToken ct)
    {
        ChainRefusal unseen = new(AgentOf(engine), name, null, null, null);
        DateTimeOffset now = Clock.GetUtcNow();
        if (page is null || held is null || await SessionRefAsync(page, reader, ct) is not { } sessionRef)
        {
            return new SentStep(unseen, null, now, now);
        }

        long? before = await reader.VersionOfAsync(sessionRef, ct);
        DateTimeOffset at = Clock.GetUtcNow();
        Navigation sent = await page.NavigateAsync(held.Url, fill: false, ReturnUrl, ct);
        DateTimeOffset done = Clock.GetUtcNow();
        long? after = await reader.VersionOfAsync(sessionRef, ct);
        return new SentStep(unseen with { LandedOn = sent.Landed, VersionBefore = before, VersionAfter = after, SinceMint = at - minted }, sessionRef, at - LineSlack, done + LineSlack);
    }

    /// <summary>Each sent case with its step's request line, or with none where the step was not sent or its line never came.</summary>
    private static async Task<IReadOnlyList<ChainRefusal>> LinesAsync(IReadOnlyList<SentStep> sent, SessionVersions reader, CancellationToken ct)
    {
        List<ChainRefusal> cases = [];
        foreach (SentStep step in sent)
        {
            cases.Add(step.SessionRef is { } sessionRef ? step.Case with { Line = await reader.StepLineAsync(sessionRef, step.From, step.Until, ct) } : step.Case);
        }

        return cases;
    }

    /// <summary>Closes every page, each whether or not one before it failed to, and throws every failure together.</summary>
    private static async Task CloseAsync(IReadOnlyList<IEnginePage> pages)
    {
        List<Exception> failed = [];
        foreach (IEnginePage page in pages)
        {
            try
            {
                await page.DisposeAsync();
            }
            catch (Exception unclosed)
            {
                failed.Add(unclosed);
            }
        }

        if (failed.Count > 0)
        {
            throw new AggregateException(failed);
        }
    }

    /// <summary>The page's session reference: a read of <c>/bff/session</c> under a fresh trace, then that trace's request line.</summary>
    private async Task<string?> SessionRefAsync(IEnginePage page, SessionVersions reader, CancellationToken ct)
    {
        ClientTrace trace = ClientTrace.Fresh();
        DateTimeOffset since = Clock.GetUtcNow() - TimeSpan.FromSeconds(5);
        JsonElement status = await page.EvaluateAsync(SessionScript, trace.Traceparent, ct);
        return status.ValueKind == JsonValueKind.Number && status.GetInt32() == 200 ? await reader.RefOfAsync(trace.TraceId, since, ct) : null;
    }

    /// <summary>
    /// O1: for each N from 0 to 6, the shell's definition with its first N fragments written by
    /// <c>spactl app add</c>, a wait for the cell to apply it, then in each engine an interactive sign-in and,
    /// with the managed-login session live and the gateway's cookies dropped, an uninterrupted one, whose
    /// chain hops are recorded and whose end must be <c>returnUrl</c>. Each engine's boundary probe follows
    /// a loopback redirect chain across <see cref="ProbeRange"/>. The shell's entry is written back at the N it
    /// had, whatever happened. O1 needs all three engines, so one that did not launch refuses the row before the
    /// first write, outside the restore, which would write the entry too (#1935).
    /// </summary>
    public async Task<RedirectRecord> RedirectsAsync(O1Lever lever, CancellationToken ct)
    {
        (IReadOnlyList<IEngine> launched, IReadOnlyList<string> refused) = await engines.LaunchAsync(FragmentsObserver.Engines, ct);
        string[] missing = [.. FragmentsObserver.Engines.Where(name => launched.All(engine => engine.Name != name))];
        if (missing.Length > 0)
        {
            IEnumerable<string> reasons = missing.Select(name => refused.FirstOrDefault(reason => reason.StartsWith(name + ":", StringComparison.Ordinal)) ?? $"{name}: did not launch, with no reason given");
            throw new RowRefusedException($"O1 runs in each of {string.Join(", ", FragmentsObserver.Engines)}, and wrote nothing because not every one launched: {string.Join("; ", reasons)}");
        }

        Dictionary<string, List<RedirectRun>> runs = launched.ToDictionary(engine => engine.Name, _ => new List<RedirectRun>(), StringComparer.Ordinal);
        return await Restoring.RunAsync(async () =>
        {
            for (int n = 0; n <= FragmentsObserver.MaxN; n++)
            {
                await lever.WriteAsync(n, ct);
                await Delay(lever.Propagation, ct);
                foreach (IEngine engine in launched)
                {
                    runs[engine.Name].Add(await RunAsync(engine, n, ct));
                }
            }

            List<EngineRedirects> engineRecords = [];
            foreach (IEngine engine in launched)
            {
                engineRecords.Add(new EngineRedirects(engine.Name, engine.Version, runs[engine.Name], await ProbeAsync(engine, ct)));
            }

            return new RedirectRecord(engineRecords);
        }, bound => lever.WriteAsync(lever.StartN, bound), lever.Restore);
    }

    private async Task<RedirectRun> RunAsync(IEngine engine, int n, CancellationToken ct)
    {
        await using IEnginePage page = await engine.OpenAsync(ct);
        // The interactive sign-in leaves the managed-login session live once its form is submitted, even when its
        // chain then stops at the redirect limit, so the uninterrupted run follows it whatever it landed on.
        Navigation interactive = await page.NavigateAsync(Login(), fill: true, ReturnUrl, ct);
        await page.ForgetGatewayAsync(ct);
        Navigation uninterrupted = await page.NavigateAsync(Login(), fill: false, ReturnUrl, ct);
        return new RedirectRun(n, uninterrupted.Runs, interactive.Runs, FragmentsNavigations.ChainHops(uninterrupted), uninterrupted.Landed == ReturnUrl);
    }

    /// <summary>The most redirects the engine followed and the fewest at which it stopped, over a loopback chain of each length in <see cref="ProbeRange"/>.</summary>
    private static async Task<BoundaryProbe?> ProbeAsync(IEngine engine, CancellationToken ct)
    {
        using RedirectChain chain = RedirectChain.Start();
        await using IEnginePage page = await engine.OpenAsync(ct);
        int? followed = null;
        int? stopped = null;
        foreach (int length in ProbeRange)
        {
            Navigation walked = await page.NavigateAsync(chain.Url(length), fill: false, RedirectChain.End, ct);
            if (walked.Landed == RedirectChain.End)
            {
                followed = length;
            }
            else
            {
                stopped ??= length;
            }
        }

        return followed is { } most && stopped is { } least ? new BoundaryProbe(most, least) : null;
    }
}

/// <summary>
/// O1's lever: the shell's definition (fixtures/fragments/&lt;shell&gt;.json, the one the seed's fragment step
/// writes) with its first N fragments, written by <c>spactl app add</c>, each fragment at the release the
/// live entry gave it when the row began, named with <c>--fragment-release</c>: spactl refuses a fragment new
/// to the entry without one, which every fragment is again after N = 0. Writing the starting N with those
/// releases puts the entry back as it was.
/// </summary>
public sealed class O1Lever(SpactlRun spactl, IObjectStore store, JsonObject definition, IReadOnlyDictionary<string, string> releases, int startN, string config, string outputs, TimeSpan propagation)
{
    public int StartN => startN;

    public TimeSpan Propagation => propagation + TimeSpan.FromSeconds(30);

    public TimeSpan Restore => TimeSpan.FromMinutes(5);

    /// <summary>The commands' definitions, for a test that reads what each N wrote.</summary>
    public List<string> Written { get; } = [];

    public async Task WriteAsync(int n, CancellationToken ct)
    {
        JsonObject truncated = (JsonObject)definition.DeepClone();
        if (truncated["fragments"] is JsonArray fragments)
        {
            while (fragments.Count > n)
            {
                fragments.RemoveAt(fragments.Count - 1);
            }

            if (n == 0)
            {
                truncated.Remove("fragments");
            }
        }

        string directory = Directory.CreateTempSubdirectory("spa-e2e-o1-").FullName;
        try
        {
            string path = Path.Combine(directory, "definition.json");
            string text = truncated.ToJsonString();
            await File.WriteAllTextAsync(path, text, ct);
            Written.Add(text);
            string[] ids = [.. ((truncated["fragments"] as JsonArray) ?? []).Select(fragment => fragment!["fragmentId"]!.GetValue<string>())];
            if (ids.FirstOrDefault(id => !releases.ContainsKey(id)) is { } unknown)
            {
                throw new InvalidOperationException(
                    $"O1 starts from the shell's entry naming every fragment's release, and fragment {unknown} has none: activate the six-fragment entry the seed writes first (#1011 row 1).");
            }

            string[] named = ids.Length == 0 ? [] : ["--fragment-release", string.Join(',', ids.Select(id => $"{id}={releases[id]}"))];
            int? exit = await spactl(["app", "add", path, .. named, "--config", config, "--outputs", outputs], store, ct);
            if (exit != 0)
            {
                throw new InvalidOperationException(
                    $"spactl app add of the shell at N = {n.ToString(CultureInfo.InvariantCulture)} exited {exit?.ToString(CultureInfo.InvariantCulture) ?? "by an exception"}; {SpactlErrors.Where}. One thing to check is Policy:FragmentsPerShell.");
            }
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }
}

/// <summary>
/// A redirect chain on loopback for O1's boundary probe: <c>/r/{k}</c> answers 302 to <c>/r/{k - 1}</c>, and
/// <c>/r/0</c> a page. The routing proxy forwards a plain-HTTP request to loopback as it stands.
/// </summary>
public sealed class RedirectChain : IDisposable
{
    public const string End = "/r/0";

    private readonly TcpListener listener;
    private readonly CancellationTokenSource stop = new();

    private RedirectChain(TcpListener listener) => this.listener = listener;

    public Uri Url(int length) => new($"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}/r/{length.ToString(CultureInfo.InvariantCulture)}");

    public static RedirectChain Start()
    {
        TcpListener listener = new(IPAddress.Loopback, 0);
        listener.Start();
        RedirectChain chain = new(listener);
        _ = Task.Run(chain.ServeAsync);
        return chain;
    }

    /// <summary>The answer to one request line's target: a redirect one shorter, or the end's page.</summary>
    public static string Answer(string target) =>
        target.StartsWith("/r/", StringComparison.Ordinal) && int.TryParse(target[3..], NumberStyles.None, CultureInfo.InvariantCulture, out int k) && k > 0
            ? $"HTTP/1.1 302 Found\r\nLocation: /r/{(k - 1).ToString(CultureInfo.InvariantCulture)}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            : "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 21\r\nConnection: close\r\n\r\n<!doctype html><p>end";

    private async Task ServeAsync()
    {
        while (!stop.IsCancellationRequested)
        {
            try
            {
                using TcpClient client = await listener.AcceptTcpClientAsync(stop.Token);
                NetworkStream stream = client.GetStream();
                byte[] buffer = new byte[4096];
                int read = await stream.ReadAsync(buffer, stop.Token);
                string[] line = Encoding.ASCII.GetString(buffer, 0, read).Split(' ', 3);
                string target = line.Length > 1 ? (Uri.TryCreate(line[1], UriKind.Absolute, out Uri? absolute) ? absolute.AbsolutePath : line[1]) : "/";
                await stream.WriteAsync(Encoding.ASCII.GetBytes(Answer(target)), stop.Token);
            }
            catch (Exception ended) when (ended is OperationCanceledException or ObjectDisposedException or SocketException or IOException)
            {
                if (stop.IsCancellationRequested)
                {
                    return;
                }
            }
        }
    }

    public void Dispose()
    {
        stop.Cancel();
        listener.Stop();
        stop.Dispose();
    }
}
