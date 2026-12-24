using Gateway.TestHarness;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// The driver of the deployed fragments rows (#1005, T14 of #961; the drives #1411): it sends the requests,
/// drives the engines, reads the AWS CLI, runs spactl and records, on the deployed cell and nowhere else.
/// Each row's drive returns a <see cref="Driven{T}"/>, and every row of the class has one (#1411), so no row
/// reports <see cref="Driven{T}.Missing"/>; the run keeps that branch for a drive that one day cannot
/// record a part (#1005, decision 2). Each drive is a class with its own seams, proved without AWS:
/// <see cref="PublishRaceDrive"/>, <see cref="FragmentsWorkloads"/> and <see cref="FragmentsBrowserRows"/>.
/// The observer (<see cref="FragmentsObserver"/>) judges what it records.
/// </summary>
public sealed class FragmentsDriver : IAsyncDisposable
{
    /// <summary>The shell whose live entry names the row's fragments; the sitting sets N by the entry it activates.</summary>
    public const string ShellVariable = "SPA_G9_SHELL";

    /// <summary>F-31: the pre-fragments image's trunk commit and digest, and the fragments image's digest, as the sitting deployed them in #961's recorded order.</summary>
    public const string PreImageCommitVariable = "SPA_G9_PRE_IMAGE_COMMIT";

    public const string PreImageDigestVariable = "SPA_G9_PRE_IMAGE_DIGEST";

    public const string FragmentsImageDigestVariable = "SPA_G9_FRAGMENTS_IMAGE_DIGEST";

    /// <summary>O4's isolated table (#1005 O4: "an isolated test cell and table").</summary>
    public const string TableVariable = "SPA_G9_O4_TABLE";

    /// <summary>How often F-31 reads the service's tasks while the rolling deploy runs.</summary>
    public static readonly TimeSpan TaskPoll = TimeSpan.FromSeconds(15);

    /// <summary>
    /// The start of F-31's ready signal (#1902): one line on standard output, written once, the first time a
    /// read of the service's tasks finds every one on the pre-fragments digest. E10 of wiz sitting E waits for
    /// it before the first fragment write (#1903), and launches the row through the suite's console runner,
    /// because <c>dotnet test</c> keeps a row's output from the terminal and from any file (#1216).
    /// </summary>
    public const string ReadyLine = "F-31: observer polling";

    private readonly DeployedStack stack;
    private readonly TracedClient raw;
    private readonly Func<string, string?> environment;
    private readonly SpactlErrors errors;

    private FragmentsDriver(DeployedStack stack, ICommandRunner runner, Func<string, string?> environment, Func<TimeSpan, CancellationToken, Task> delay, PublishRaceBucket bucket)
    {
        this.stack = stack;
        this.environment = environment;
        Delay = delay;
        Bucket = bucket;
        raw = ContinuityDriver.RawOf(stack);
        Readers = new FragmentsReaders(stack.Cell, runner);
        string directory = environment(FragmentsEvidence.Variable) is { Length: > 0 } named
            ? named
            : throw new InvalidOperationException($"{FragmentsEvidence.Variable} names no directory: a fragments row writes its evidence there, under .scratch/sitting/log/<UTC date>/.");
        FragmentsEvidence evidence = new(directory, runner);
        errors = new SpactlErrors(evidence, Console.Out);
        Run = new FragmentsRun(evidence, new ContinuityLog(stack.Cell, runner));
    }

    /// <summary>What O2, O3, O4 and F-T5 wait through: <see cref="Task.Delay(TimeSpan, CancellationToken)"/> unless <see cref="FragmentsStack.Delay"/> is set.</summary>
    internal Func<TimeSpan, CancellationToken, Task> Delay { get; }

    /// <summary>F-T5's spactl run and bucket: <see cref="PublishRaceSetup.Live"/>, spactl in this process over S3, unless <see cref="FragmentsStack.Bucket"/> is set.</summary>
    internal PublishRaceBucket Bucket { get; }

    public FragmentsRun Run { get; }

    public FragmentsReaders Readers { get; }

    public string Shell => environment(ShellVariable) is { Length: > 0 } shell ? shell : "app1";

    /// <summary>Skipped, naming the switch, unless <c>SPA_E2E_STACK</c> is <c>deployed</c>; then the stack and the runner by <see cref="FragmentsStack.Deployed"/>'s path.</summary>
    public static async Task<FragmentsDriver> StartAsync()
    {
        FragmentsStack.SkipUnlessDeployed();
        DeployedPath path = FragmentsStack.Deployed.Value ?? new DeployedPath(DeployedStack.StartAsync, new ProcessCommandRunner());
        Func<string, string?> environment = FragmentsStack.Environment.Value ?? Environment.GetEnvironmentVariable;
        return new FragmentsDriver(await path.Start(), path.Runner, environment, FragmentsStack.Delay.Value ?? Task.Delay, FragmentsStack.Bucket.Value ?? PublishRaceSetup.Live);
    }

    /// <summary>The control (#358 Q143): one raw request to the shell's <c>/healthz</c>, which must be found in exactly one gateway stream.</summary>
    public Task<Step> ControlAsync(CancellationToken ct) =>
        raw.SendAsync("control", HttpMethod.Get, stack.App(Shell).Url("/healthz"), null, 200, ct, "health");

    /// <summary>The row's context: N read from the live registry, the user agents it ran in, and the tasks it read.</summary>
    public async Task<FragmentsContext> ContextAsync(IReadOnlyList<string> userAgents, IReadOnlyList<string> tasks, CancellationToken ct) =>
        new(await Readers.FragmentsOfAsync(Shell, ct), userAgents, tasks);

    /// <summary>
    /// F-31's drive: the images' provenance as the sitting names it, the document's revision from the
    /// live registry, and every gateway task seen with its digest while the rolling deploy runs, read
    /// every <see cref="TaskPoll"/> until no task runs the pre-fragments image or the deadline passes.
    /// </summary>
    public async Task<Driven<RollingRefusalRecord>> RollingRefusalAsync(TimeSpan deadline, CancellationToken ct)
    {
        string? pre = environment(PreImageDigestVariable);
        IReadOnlyDictionary<string, TaskImage> seen = await PollRollingAsync(
            Readers.TaskImagesAsync, pre, deadline, TimeProvider.System, (delay, token) => Task.Delay(delay, token), Console.Out, ct);

        long revision = (await new CellAws(stack.Cell, Readers.Runner).LiveRegistryAsync(ct)).Revision;
        RollingRefusalRecord record = new(
            new ImageProvenance(environment(PreImageCommitVariable), pre),
            new ImageProvenance(null, environment(FragmentsImageDigestVariable)),
            revision,
            [.. seen.Values.OrderBy(task => task.TaskId, StringComparer.Ordinal)]);
        // The refusal and apply lines are written while the deploy runs, long after the control, so the read
        // runs to the end of the polling rather than to the control's delivery.
        return new Driven<RollingRefusalRecord>(await ContextAsync([], [.. seen.Keys], ct), [], record) { Until = DateTimeOffset.UtcNow };
    }

    /// <summary>
    /// F-31's polling: reads the service's tasks every <see cref="TaskPoll"/>, keeping every task seen, until a
    /// read finds no task on the pre-fragments digest after one did, or the deadline passes. The first read
    /// that finds every listed task on that digest writes <see cref="ReadyLine"/> to
    /// <paramref name="output"/>, once, naming each task and its digest; with no digest given, or no task
    /// listed, it writes none.
    /// </summary>
    public static async Task<IReadOnlyDictionary<string, TaskImage>> PollRollingAsync(
        Func<CancellationToken, Task<IReadOnlyList<TaskImage>>> read,
        string? pre,
        TimeSpan deadline,
        TimeProvider time,
        Func<TimeSpan, CancellationToken, Task> pause,
        TextWriter output,
        CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(read);
        ArgumentNullException.ThrowIfNull(time);
        ArgumentNullException.ThrowIfNull(pause);
        ArgumentNullException.ThrowIfNull(output);
        Dictionary<string, TaskImage> seen = new(StringComparer.Ordinal);
        bool ready = false;
        DateTimeOffset until = time.GetUtcNow() + deadline;
        do
        {
            IReadOnlyList<TaskImage> now = await read(ct);
            foreach (TaskImage task in now)
            {
                seen[task.TaskId] = task;
            }

            if (!ready && pre is not null && now.Count > 0 && now.All(task => task.Digest == pre))
            {
                ready = true;
                await output.WriteLineAsync(
                    $"{ReadyLine} ({time.GetUtcNow():O}): {now.Count} tasks on the pre-fragments image ({string.Join(", ", now.Select(task => $"{task.TaskId} {task.Digest}"))})");
                await output.FlushAsync(ct);
            }

            if (seen.Values.Any(task => task.Digest == pre) && now.All(task => task.Digest != pre))
            {
                break;
            }

            await pause(TaskPoll, ct);
        }
        while (time.GetUtcNow() < until);

        return seen;
    }

    /// <summary>
    /// O4 on the isolated table: the named sign-in workload's capacity sample
    /// (<see cref="FragmentsWorkloads.CapacityAsync"/>), then each session item's stored and payload bytes from
    /// a scan. The read of the lines runs to the quiet minute after the workload, where isolation is judged and
    /// the workload's own item chosen (<see cref="FragmentsWorkloads.Measured"/>).
    /// </summary>
    public async Task<Driven<RecordSize>> RecordSizeAsync(CancellationToken ct)
    {
        string table = environment(TableVariable) is { Length: > 0 } named
            ? named
            : throw new InvalidOperationException($"{TableVariable} names no table: O4 runs on an isolated test cell and table.");
        (CapacitySample sample, IReadOnlyList<Step> steps, DateTimeOffset until) = await Workloads.CapacityAsync(Readers, table, ct);
        IReadOnlyList<SessionItemSize> scanned = await Readers.ItemSizesAsync(table, "ticket", ct);
        return new Driven<RecordSize>(await ContextAsync([], [], ct), steps, new RecordSize(null, sample) { Scanned = scanned }) { Until = until };
    }

    /// <summary>O2 on the shell's live fragments (<see cref="FragmentsWorkloads.ContentionAsync"/>), the service's task count put back after it.</summary>
    public async Task<Driven<RefreshContention>> ContentionAsync(CancellationToken ct)
    {
        (RefreshContention record, IReadOnlyList<Step> steps) = await Workloads.ContentionAsync(await Readers.LiveFragmentsAsync(Shell, ct), ct);
        return new Driven<RefreshContention>(await ContextAsync([], [], ct), steps, record);
    }

    /// <summary>
    /// O3 (<see cref="SuccessorRace"/>) on the shell's first live fragment with an API, attempt by attempt. The
    /// race needs the logout and the refresh on two tasks, so a service whose desired count is under two is
    /// refused, naming it, before anything is sent: the sitting sets the count, as row 4's does (#1382).
    /// </summary>
    public async Task<Driven<SuccessorRecord>> SuccessorAsync(int attempt, CancellationToken ct)
    {
        int desired = await Workloads.DesiredCountAsync(ct);
        if (desired < 2)
        {
            throw new RowRefusedException($"O3 races the logout and a refresh on two gateway tasks, and the service's desired count is {desired}: set it to two or more before the row.");
        }

        LiveFragment fragment = (await Readers.LiveFragmentsAsync(Shell, ct)).FirstOrDefault(each => each.Apis.Count > 0)
            ?? throw new InvalidOperationException($"O3 refreshes a fragment's set through its API, and {Shell}'s live entry names no fragment with one.");
        (SuccessorRecord record, IReadOnlyList<Step> steps) = await Race.RunAsync(fragment, attempt, ct);
        return new Driven<SuccessorRecord>(await ContextAsync([], [], ct), steps, record);
    }

    /// <summary>O2's and O4's workloads over the cell's browser and tunnel.</summary>
    public FragmentsWorkloads Workloads => new(stack.Cell, Readers.Runner, new CellSessions(this)) { Delay = Delay };

    /// <summary>O3's race over the same.</summary>
    internal SuccessorRace Race => new(new CellSessions(this)) { Delay = Delay };

    /// <summary>
    /// One raw GET of O2 or O3 with the session's cookies. The step names no route: it is one request with a
    /// trace id of its own, which finds its line alone, and the gateway labels a fragment's API path
    /// <c>asset</c>, not <c>api</c> (RequestTelemetry.RouteOf; #1931).
    /// </summary>
    public static Task<Step> RawCallAsync(TracedClient raw, string name, Uri url, SessionCookies cookies, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(raw);
        return raw.SendAsync(name, HttpMethod.Get, url, cookies, null, ct);
    }

    /// <summary>The cell's sessions: each sign-in a fresh Chromium profile, closed once its cookies are read.</summary>
    private sealed class CellSessions(FragmentsDriver driver) : ISuccessorSessions
    {
        private HarnessApp App => driver.stack.App(driver.Shell);

        public async Task<(Step Step, SessionCookies? Cookies)> SignInAsync(string name, CancellationToken ct)
        {
            await using Profile profile = await driver.stack.OpenCancellableAsync(ct);
            DateTimeOffset at = DateTimeOffset.UtcNow;
            try
            {
                Step step = await ContinuityDriver.BrowserStepAsync(profile, App, name, "/bff/login", "bff", 302, () => profile.SignInAsync(App));
                return (step, await ContinuityDriver.CookiesAsync(profile, App));
            }
            catch (Exception failed) when (failed is Microsoft.Playwright.PlaywrightException or TimeoutException)
            {
                // Redacted.PlaywrightAsync has already taken every URL's query out of the message; the step keeps its type alone.
                return (Step.Failed(name, ClientTrace.Fresh(), at, failed), null);
            }
        }

        public Task<Step> SendAsync(string name, string path, SessionCookies cookies, CancellationToken ct) =>
            RawCallAsync(driver.raw, name, App.Url(path), cookies, ct);

        /// <summary>
        /// The shell's logout form as a raw request: <c>POST</c> with an empty form body, the fetch metadata of a
        /// same-origin form navigation and the app's <c>Origin</c>, which the request gate asks of
        /// <c>/bff/logout</c> (contracts/request-gate.md).
        /// </summary>
        public async Task<Step> LogoutAsync(string name, SessionCookies cookies, CancellationToken ct)
        {
            ClientTrace trace = ClientTrace.Fresh();
            DateTimeOffset at = DateTimeOffset.UtcNow;
            using HttpRequestMessage request = new(HttpMethod.Post, App.Url("/bff/logout"));
            request.Headers.TryAddWithoutValidation(ClientTrace.Header, trace.Traceparent);
            foreach ((string header, string value) in LogoutHeaders)
            {
                request.Headers.TryAddWithoutValidation(header, value);
            }

            request.Headers.TryAddWithoutValidation("Origin", FetchMetadata.Origin(App.Origin));
            request.Headers.TryAddWithoutValidation("Cookie", cookies.Reveal());
            request.Content = new FormUrlEncodedContent([]);
            try
            {
                using HttpResponseMessage response = await driver.stack.SendRawCancellableAsync(request, ct);
                return new Step(name, trace.TraceId, at, (int)response.StatusCode) { Expect = 302, Route = "bff" };
            }
            catch (Exception failed) when (failed is HttpRequestException or IOException or System.Net.Sockets.SocketException
                                           || (failed is TaskCanceledException && !ct.IsCancellationRequested))
            {
                return Step.Failed(name, trace, at, failed) with { Expect = 302, Route = "bff" };
            }
        }

        private static readonly (string Name, string Value)[] LogoutHeaders =
            [("Sec-Fetch-Site", "same-origin"), ("Sec-Fetch-Mode", "navigate"), ("Sec-Fetch-Dest", "document")];

        public Task<(IReadOnlyList<Step> Steps, IOverlappedSession Session)> OverlapAsync(string name, string fallbackFragment, CancellationToken ct) =>
            BrowserOverlap.StartAsync(driver.stack, App, name, fallbackFragment, ct);
    }

    /// <summary>
    /// F-T5's drive (<see cref="PublishRaceDrive"/>) on the shell's first live fragment: a sign-in to the
    /// shell, spactl in this process, over the cell's bucket through an S3 client whose statuses it reads, and
    /// the winner's URL through the tunnel with that session's cookies.
    /// </summary>
    public async Task<Driven<PublishRaceRecord>> PublishRaceAsync(CancellationToken ct)
    {
        IReadOnlyList<LiveFragment> fragments = await Readers.LiveFragmentsAsync(Shell, ct);
        LiveFragment fragment = fragments.Count > 0
            ? fragments[0]
            : throw new InvalidOperationException($"F-T5 races one fragment's assets/ key, and {Shell}'s live entry names no fragment.");
        (PublishRaceRecord record, IReadOnlyList<Step> steps) = await new PublishRaceDrive(RaceSetup()).RunAsync(Shell, fragment, Stamp(), ct);
        return new Driven<PublishRaceRecord>(await ContextAsync([], [], ct), steps, record);
    }

    /// <summary>What F-T5 drives through, over this driver's sessions, raw client, <see cref="Bucket"/> and <see cref="Delay"/>.</summary>
    internal PublishRaceSetup RaceSetup()
    {
        S3Statuses statuses = new();
        (SpactlRun spactl, Platform.Abstractions.IObjectStore store) = Bucket(stack.Cell, statuses, errors);
        return new(spactl, store, statuses, new HarnessAppUrl(stack.App(Shell).Origin), new CellSessions(this).SignInAsync, ReadAsync,
            OutputsPath, PlatformConfig("F-T5 activates the winning release with spactl fragment activate"), stack.RegistryPropagation)
        { Delay = Delay };
    }

    /// <summary>A name no earlier attempt used: the UTC second, as spactl's release names allow.</summary>
    public static string Stamp() => DateTimeOffset.UtcNow.ToString("yyyyMMddHHmmss", System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>The outputs document spactl reads the bucket from, as <see cref="DeployedStack"/> finds it.</summary>
    private string OutputsPath => environment(DeployedStack.OutputsVariable) is { Length: > 0 } named
        ? named
        : Path.Combine(Gateway.TestHarness.FixtureFiles.RepositoryRoot, "infra", "envs", "poc", "outputs.json");

    private string PlatformConfig(string why) => environment(DeployedStack.PlatformConfigVariable) is { Length: > 0 } named
        ? named
        : throw new InvalidOperationException($"{why}, which needs {DeployedStack.PlatformConfigVariable}: the platform configuration the gateway runs with.");

    /// <summary>
    /// One GET through the tunnel with a fresh <c>traceparent</c> and the session's cookies, answering its status and
    /// body: an asset, which no gate asks fetch metadata of, and which the gateway serves to a session alone (ADR-0008).
    /// </summary>
    private async Task<(int Status, byte[] Body)> ReadAsync(Uri url, SessionCookies cookies, CancellationToken ct)
    {
        using HttpRequestMessage request = new(HttpMethod.Get, url);
        request.Headers.TryAddWithoutValidation(ClientTrace.Header, ClientTrace.Fresh().Traceparent);
        request.Headers.TryAddWithoutValidation("Cookie", cookies.Reveal());
        using HttpResponseMessage response = await stack.SendRawCancellableAsync(request, ct);
        return ((int)response.StatusCode, await response.Content.ReadAsByteArrayAsync(ct));
    }

    private PlaywrightEngines? engines;

    /// <summary>The engines every browser row runs in: on the cell, trusting what the workstation trusts (<see cref="EngineTarget.Of"/>).</summary>
    internal PlaywrightEngines Engines => engines ??= new PlaywrightEngines(EngineTarget.Of(stack, stack.App(Shell)), stack.App(Shell));

    /// <summary>The browser rows over Chromium, Firefox and WebKit on the cell, launched on a row's first use.</summary>
    public FragmentsBrowserRows Browsers => new(Engines, new HarnessAppUrl(stack.App(Shell).Origin));

    /// <summary>O13's chain (F-42) in each engine that launches; an engine that does not is named on standard output at its launch, has no run in the record, and makes the row not proved (<see cref="FragmentsObserver.Chain"/>).</summary>
    public async Task<Driven<ChainRecord>> ChainAsync(CancellationToken ct)
    {
        (ChainRecord record, IReadOnlyList<string> agents, _) = await Browsers.ChainAsync(ct);
        return new Driven<ChainRecord>(await ContextAsync(agents, [], ct), [], record);
    }

    /// <summary>O12 (F-41) on the shell's live fragments, in Chromium.</summary>
    public async Task<Driven<EntryImportRecord>> EntryImportsAsync(CancellationToken ct)
    {
        (EntryImportRecord record, IReadOnlyList<string> agents) = await Browsers.EntryImportsAsync(await Readers.LiveFragmentsAsync(Shell, ct), ct);
        return new Driven<EntryImportRecord>(await ContextAsync(agents, [], ct), [], record);
    }

    /// <summary>O8 (F-40) on the shell's last live fragment, in Chromium, across the managed-login hour.</summary>
    public async Task<Driven<FallbackRecord>> FallbackAsync(CancellationToken ct)
    {
        IReadOnlyList<LiveFragment> fragments = await Readers.LiveFragmentsAsync(Shell, ct);
        if (fragments.Count == 0)
        {
            throw new InvalidOperationException($"O8 opens a fragment's fallback, and {Shell}'s live entry names no fragment.");
        }

        (FallbackRecord record, IReadOnlyList<string> agents) = await Browsers.FallbackAsync(fragments[^1], read => Readers.LiveFragmentsAsync(Shell, read), ct);
        return new Driven<FallbackRecord>(await ContextAsync(agents, [], ct), [], record);
    }

    /// <summary>
    /// O9 (<see cref="HeaderLimitDrive"/>): the cap from the platform configuration, the live entry and the shell's
    /// CSP read, and the padding searches through a fragment's API route by the driver's raw client and each
    /// engine's <c>fetch</c>. It writes nothing to the registry (#1411).
    /// </summary>
    public async Task<Driven<HeaderLimitRecord>> HeaderLimitsAsync(CancellationToken ct)
    {
        int cap = HeaderLimitDrive.CapOf(await File.ReadAllTextAsync(PlatformConfig("O9 records the cap, Policy:FragmentsPerShell"), ct));
        HarnessAppUrl shell = new(stack.App(Shell).Origin);
        CellSessions sessions = new(this);
        CellHeaderLimits cell = new(Readers, Shell, shell, stack.SendRawCancellableAsync, sessions.SignInAsync, cap);
        (HeaderLimitRecord record, IReadOnlyList<Step> steps, IReadOnlyList<string> agents) =
            await new HeaderLimitDrive(cell, Engines, shell).RunAsync(ct);
        return new Driven<HeaderLimitRecord>(await ContextAsync(agents, [], ct), steps, record);
    }

    /// <summary>
    /// O1 (<see cref="FragmentsBrowserRows.RedirectsAsync"/>): the shell's entry written at each N by spactl in this
    /// process over the cell's bucket, from the fixture definition the seed's fragment step writes, and put back
    /// at the N the live registry gave it. An engine that does not launch refuses the row before the first write.
    /// </summary>
    public async Task<Driven<RedirectRecord>> RedirectsAsync(CancellationToken ct)
    {
        string path = Path.Combine(FixtureFiles.RepositoryRoot, "fixtures", "fragments", Shell + ".json");
        System.Text.Json.Nodes.JsonObject definition = System.Text.Json.Nodes.JsonNode.Parse(await File.ReadAllTextAsync(path, ct)) as System.Text.Json.Nodes.JsonObject
            ?? throw new InvalidOperationException($"{path} is not an app definition.");
        (SpactlRun spactl, Platform.Abstractions.IObjectStore store) = PublishRaceSetup.Live(stack.Cell, new S3Statuses(), errors);
        IReadOnlyList<LiveFragment> live = await Readers.LiveFragmentsAsync(Shell, ct);
        O1Lever lever = new(spactl, store, definition, live.ToDictionary(fragment => fragment.FragmentId, fragment => fragment.Release, StringComparer.Ordinal), live.Count,
            PlatformConfig("O1 writes the shell's entry at each N with spactl app add"), OutputsPath, stack.RegistryPropagation);
        RedirectRecord record = await Browsers.RedirectsAsync(lever, ct);
        return new Driven<RedirectRecord>(await ContextAsync([.. record.Engines.Select(engine => $"{engine.Engine} {engine.Version}")], [], ct), [], record);
    }

    /// <summary>
    /// O5 (<see cref="FragmentsBrowserRows.ImportMapAsync"/>): a shell release of the seed's site with the four case
    /// pages, published and written into the entry by spactl in this process over the cell's bucket, each case loaded
    /// in each engine, and the entry written back at the release and <c>csp</c> the live registry gave it.
    /// </summary>
    public async Task<Driven<ImportMapRecord>> ImportMapAsync(CancellationToken ct)
    {
        string path = Path.Combine(FixtureFiles.RepositoryRoot, "fixtures", "fragments", Shell + ".json");
        System.Text.Json.Nodes.JsonObject definition = System.Text.Json.Nodes.JsonNode.Parse(await File.ReadAllTextAsync(path, ct)) as System.Text.Json.Nodes.JsonObject
            ?? throw new InvalidOperationException($"{path} is not an app definition.");
        (SpactlRun spactl, Platform.Abstractions.IObjectStore store) = PublishRaceSetup.Live(stack.Cell, new S3Statuses(), errors);
        O5Lever lever = new(spactl, store, Readers, Shell, definition, Path.Combine(FixtureFiles.RepositoryRoot, "fixtures", "spa", Shell), $"o5-{Stamp()}",
            PlatformConfig("O5 writes the shell's entry with spactl app add"), OutputsPath, stack.RegistryPropagation);
        (ImportMapRecord record, IReadOnlyList<string> agents) = await Browsers.ImportMapAsync(lever, ct);
        return new Driven<ImportMapRecord>(await ContextAsync(agents, [], ct), [], record);
    }

    /// <summary>
    /// O13's refusals (<see cref="FragmentsBrowserRows.ChainRefusalsAsync"/>) in each engine, the session record's
    /// version read from the table the platform configuration's <c>Session:TableName</c> names.
    /// </summary>
    public async Task<Driven<ChainRefusalRecord>> ChainRefusalsAsync(CancellationToken ct)
    {
        string config = await File.ReadAllTextAsync(PlatformConfig("O13 reads the session record's version from Session:TableName"), ct);
        string table = System.Text.Json.Nodes.JsonNode.Parse(config)?["Session"]?["TableName"]?.GetValue<string>() is { Length: > 0 } named
            ? named
            : throw new InvalidOperationException("the platform configuration names no Session:TableName: O13 reads the session record's version, which a cell keeps in DynamoDB.");
        (ChainRefusalRecord record, IReadOnlyList<string> agents) = await Browsers.ChainRefusalsAsync(new SessionVersions(stack.Cell, table, Readers.Runner), ct);
        return new Driven<ChainRefusalRecord>(await ContextAsync(agents, [], ct), [], record);
    }

    public async ValueTask DisposeAsync()
    {
        if (engines is not null)
        {
            await engines.DisposeAsync();
        }

        await stack.DisposeAsync();
    }
}

/// <summary>
/// The fragments class's switch (#1005 "The local stack"): every row is skipped through
/// <c>Assert.Skip</c>, naming <c>SPA_E2E_STACK</c>, unless it names the deployed cell, before the stack
/// starts or any command runs.
/// </summary>
public static class FragmentsStack
{
    /// <summary>A test's own environment, in place of the process's (the class's skip test).</summary>
    internal static readonly AsyncLocal<Func<string, string?>?> Environment = new();

    /// <summary>A test's own way to AWS, which the skip test watches; unset everywhere else.</summary>
    internal static readonly AsyncLocal<DeployedPath?> Deployed = new();

    /// <summary>
    /// A rehearsal's own waits (#1937), in place of <see cref="Task.Delay(TimeSpan, CancellationToken)"/> in the
    /// drives' workloads, races and polls; unset everywhere else, so a row on the cell waits as it asks to.
    /// </summary>
    internal static readonly AsyncLocal<Func<TimeSpan, CancellationToken, Task>?> Delay = new();

    /// <summary>A rehearsal's own spactl run and bucket for F-T5 (#1937), in place of S3; unset everywhere else.</summary>
    internal static readonly AsyncLocal<PublishRaceBucket?> Bucket = new();

    public static string SkipReason =>
        $"{StackSwitch.Variable} is unset or 'local': the fragments rows drive the deployed cell only, with {StackSwitch.Variable}=deployed";

    public static void SkipUnlessDeployed()
    {
        if (StackSwitch.Choose(Environment.Value ?? System.Environment.GetEnvironmentVariable) != StackKind.Deployed)
        {
            Assert.Skip(SkipReason);
        }
    }
}
