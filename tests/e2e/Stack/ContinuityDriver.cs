using System.Diagnostics;
using System.Net.Sockets;
using System.Text.Json;
using Gateway.TestHarness;
using Microsoft.Playwright;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// The driver of the deployed continuity rows (#358 Q136): it sends the requests and pulls the levers,
/// on the two-task cell and nowhere else. Every request carries a fresh sampled <c>traceparent</c>
/// (Q137): the raw client's per request (<see cref="TracedClient"/>), Chromium's per step, on its
/// requests to the app's origin (<see cref="OriginHeader"/>, #1193). The raw client's requests carry the fetch metadata a same-origin
/// <c>fetch</c> from the app's page sends (<see cref="TracedClient.FetchMetadata"/>), so they pass the
/// request gate (#1001). What it records is <see cref="Step"/>s, which the observer
/// (<see cref="ContinuityObserver"/>) places and judges; it holds the session's cookies only in
/// <see cref="SessionCookies"/>, which prints as nothing.
/// </summary>
public sealed class ContinuityDriver : IAsyncDisposable
{
    private readonly DeployedStack stack;
    private readonly TracedClient raw;
    private readonly CellAws aws;

    private ContinuityDriver(DeployedStack stack, ICommandRunner runner)
    {
        this.stack = stack;
        Ecs = new ContinuityEcs(stack.Cell, runner);
        aws = new CellAws(stack.Cell, runner);
        raw = RawOf(stack);
        string directory = Environment.GetEnvironmentVariable(ContinuityEvidence.Variable) is { Length: > 0 } named
            ? named
            : throw new InvalidOperationException($"{ContinuityEvidence.Variable} names no directory: a continuity row writes its evidence there, under .scratch/sitting/log/<UTC date>/.");
        Run = new ContinuityRun(new ContinuityEvidence(directory, runner), new ContinuityLog(stack.Cell, runner));
    }

    /// <summary>The session read the raw client sends in rows 3, 4 and 9.</summary>
    public const string SessionPath = "/bff/session";

    /// <summary>The orders API call the raw client sends in rows 6 and 8.</summary>
    public const string ApiPath = "/api/orders/whoami";

    /// <summary>
    /// The raw client the rows send through, over a stack's load balancer: the cell's tunnel here, and
    /// the local stand-in in <c>ContinuityGateTests</c>, which proves its calls pass the request gate (#1001).
    /// </summary>
    public static TracedClient RawOf(IBrowserStack stack) => new((request, _) => stack.SendRawAsync(request));

    public ContinuityEcs Ecs { get; }

    public ContinuityRun Run { get; }

    public HarnessApp App1 => stack.App("app1");

    /// <summary>
    /// The two-task stack (Q139): skipped, naming the switch, unless <c>SPA_E2E_STACK</c> is <c>deployed</c>.
    /// The stack and the runner come by <see cref="ContinuityStack.Deployed"/>'s path, so the class's skip
    /// test sees whether either was reached ahead of the skip.
    /// </summary>
    public static async Task<ContinuityDriver> StartAsync()
    {
        ContinuityStack.SkipUnlessDeployed();
        DeployedPath path = ContinuityStack.Deployed.Value ?? new DeployedPath(DeployedStack.StartAsync, new ProcessCommandRunner());
        return new ContinuityDriver(await path.Start(), path.Runner);
    }

    /// <summary>The control (Q143): one raw request to <c>/healthz</c>, which answers on any app host and needs no session.</summary>
    public Task<Step> ControlAsync(CancellationToken ct) =>
        raw.SendAsync("control", HttpMethod.Get, App1.Url("/healthz"), null, 200, ct, "health");

    /// <summary>A raw request with the session's cookies.</summary>
    public Task<Step> SendAsync(string name, HttpMethod method, string path, SessionCookies? cookies, int? expect, CancellationToken ct, HarnessApp? app = null) =>
        raw.SendAsync(name, method, (app ?? App1).Url(path), cookies, expect, ct);

    /// <summary>A fresh browser profile signed in to the app, and its cookies for the raw client.</summary>
    public async Task<(Profile Profile, SessionCookies Cookies)> SignInAsync(HarnessApp app)
    {
        Profile profile = await stack.OpenAsync();
        await profile.SignInAsync(app);
        return (profile, await CookiesAsync(profile, app));
    }

    /// <summary>Row 8's start: a session whose access token has expired (<see cref="DeployedStack.SignInWithExpiredAccessTokenAsync"/>).</summary>
    public async Task<(Profile Profile, SessionCookies Cookies)> SignInWithDueTokenAsync(HarnessApp app)
    {
        Profile profile = await stack.OpenAsync();
        await stack.SignInWithExpiredAccessTokenAsync(profile, app);
        return (profile, await CookiesAsync(profile, app));
    }

    public static async Task<SessionCookies> CookiesAsync(Profile profile, HarnessApp app) =>
        new(string.Join("; ", (await profile.CookiesOfAsync(app)).Select(cookie => $"{cookie.Name}={cookie.Value}")));

    /// <summary>
    /// One browser step: the page's requests carry a fresh <c>traceparent</c> while
    /// <paramref name="action"/> runs, and the step's status is the first response the page received
    /// for <paramref name="path"/> on the app's host. The header goes to every request of the step to
    /// the app's origin and to no other (<see cref="OriginHeader"/>), so <paramref name="route"/> names
    /// the request line that is the step's own.
    /// </summary>
    public static async Task<Step> BrowserStepAsync(Profile profile, HarnessApp app, string name, string path, string route, int? expect, Func<Task> action)
    {
        ClientTrace trace = ClientTrace.Fresh();
        DateTimeOffset at = DateTimeOffset.UtcNow;
        TaskCompletionSource<int> status = new(TaskCreationOptions.RunContinuationsAsynchronously);
        void Seen(object? sender, IResponse response)
        {
            Uri url = new(response.Url);
            if (url.Host == app.Origin.Host && url.AbsolutePath == path)
            {
                status.TrySetResult(response.Status);
            }
        }

        await using OriginHeader header = await OriginHeader.SendAsync(profile.Page, app.Origin, ClientTrace.Header, trace.Traceparent);
        profile.Page.Response += Seen;
        try
        {
            await action();
            header.ThrowIfFailed();
        }
        finally
        {
            profile.Page.Response -= Seen;
        }

        return new Step(name, trace.TraceId, at, status.Task.IsCompleted ? status.Task.Result : null) { Expect = expect, Route = route };
    }

    /// <summary>
    /// A login in two steps (rows 5 and 7): the start, a navigation to <c>/bff/login</c> held at the
    /// callback once the provider's form is filled, and the callback, which redirects to the shell.
    /// </summary>
    public async Task<(Profile Profile, Step Start, Step Callback)> LoginAsync(HarnessApp app)
    {
        Profile profile = await stack.OpenAsync();
        (Step start, Step finish) = await LoginAsync(profile, app, () => profile.StopAtCallbackAsync(app));
        return (profile, start, finish);
    }

    /// <summary>
    /// The same two steps in a given profile, with the stop at the callback given: the local proof that
    /// the step and the hold work together when the provider's page sends its own requests (#1193).
    /// </summary>
    public static async Task<(Step Start, Step Callback)> LoginAsync(Profile profile, HarnessApp app, Func<Task<Uri>> stopAtCallback)
    {
        Uri? callback = null;
        Step start = await BrowserStepAsync(profile, app, "login-start", "/bff/login", "bff", 302,
            async () => callback = await stopAtCallback());
        Step finish = await BrowserStepAsync(profile, app, "callback", "/signin-oidc", "callback", 302, async () =>
        {
            await profile.GotoAsync(callback!.ToString());
            await profile.WaitSignedInAsync(app);
        });
        return (start, finish);
    }

    /// <summary>Row 5's antiforgery pair: <c>GET /bff/session</c> for the token, then a POST to the orders API carrying it.</summary>
    public static async Task<(Step Session, Step Post)> AntiforgeryAsync(Profile profile, HarnessApp app)
    {
        string? token = null;
        Step session = await BrowserStepAsync(profile, app, "session", "/bff/session", "bff", 200, async () =>
        {
            FetchResult answer = await profile.FetchAsync("/bff/session");
            token = answer.Status == 200 ? JsonDocument.Parse(answer.Body).RootElement.GetProperty("csrfToken").GetString() : null;
        });
        Step post = await BrowserStepAsync(profile, app, "post", "/api/orders/echo", "api", 200, () =>
            profile.FetchAsync("/api/orders/echo", "POST", new Dictionary<string, string> { ["X-CSRF-TOKEN"] = token ?? "", ["Content-Type"] = "application/json" }, "{}"));
        return (session, post);
    }

    /// <summary>Row 9's logout through the shell's own form, stopped at the provider's login.</summary>
    public Task<Step> LogoutAsync(Profile profile, HarnessApp app) => LogoutAsync(stack, profile, app);

    /// <summary>The same logout on any stack, for the local proof that row 9's replay passes the gate (#1001).</summary>
    public static Task<Step> LogoutAsync(IBrowserStack stack, Profile profile, HarnessApp app) =>
        BrowserStepAsync(profile, app, "logout", "/bff/logout", "bff", 302,
            () => stack.StopAtProviderLoginAsync(profile, () => profile.Page.ClickAsync("form[action='/bff/logout'] button")));

    /// <summary>Row 7: #212's F-07 onboarding of app 3 (Q31), and its offboarding.</summary>
    public Task<HarnessApp> OnboardAsync(string appId) => stack.OnboardAsync(appId);

    public Task OffboardAsync(string appId) => stack.OffboardAsync(appId);

    /// <summary>
    /// Row 6 (Q145, Q146, Q149, Q150). The operator runs <c>deploy.sh</c> on the same commit and restarts
    /// <c>tunnel.sh</c> once the new tasks run, while this drives: a new session signed in every
    /// <see cref="ContinuityBounds.Row6SignInEvery"/> from the start until the interval ends, each
    /// calling the orders API once a second for <see cref="ContinuityBounds.Row6SessionCalls"/>; and a
    /// login started when ECS first lists a new task and none is RUNNING, held at the provider's form,
    /// and submitted once every old task has stopped and the tunnel answers again. A task ECS has
    /// asked to stop still answers while it drains, and the tunnel still answers through a draining
    /// hop, so a callback submitted on the desired status alone can meet an old task; and a sign-in
    /// that fails when the tunnel did not answer at some moment while it ran is the restart's gap,
    /// tried again on the next turn, though the tunnel answers again by the failure, where one that
    /// fails while it answered throughout ends the row (#348, the sitting of 2026-11-14; #1211). The
    /// tunnel is probed every <see cref="TunnelWatch.Every"/> while a sign-in runs (<see cref="TunnelWatch"/>).
    /// <para>
    /// The row passes only when a session refreshes inside the interval from the first new task's
    /// start to the last old task's stop, so it says on standard output when to launch
    /// <c>deploy.sh</c>: one line starting <see cref="RollingDeployLoop.LaunchLine"/>, written
    /// <see cref="ContinuityBounds.Row6LaunchAfterFirstSignIn"/> after the first sign-in completed. A
    /// session refreshes <see cref="DeployedStack.AccessTokenLifetime"/> less
    /// <see cref="ContinuityBounds.Row6RefreshBeforeExpiry"/> after its sign-in and a new one signs in
    /// every <see cref="ContinuityBounds.Row6SignInEvery"/>, so from the first refresh on there is one
    /// every period, and an interval at least a period long that starts no sooner than a period
    /// before the first refresh holds one, however long the deployment takes to reach its interval
    /// (<see cref="ContinuityBounds.Row6Launch"/>). Launched sooner, the interval can end before any
    /// session refreshes: launched 40 s in on 2026-11-14, the first refresh came 17 s after it ended
    /// (#1203). The loop is <see cref="RollingDeployLoop"/>, whose decisions a test proves against
    /// doubles for ECS and the tunnel.
    /// </para>
    /// </summary>
    public Task<ContinuityObserver.RollingDeploy> RollingDeployAsync(TimeSpan bound, CancellationToken ct) =>
        new RollingDeployLoop(new CellLevers(this), TimeProvider.System, Console.Out).RunAsync(bound, ct);

    /// <summary>Row 6's levers on the cell: ECS through the AWS CLI, the tunnel, and Chromium.</summary>
    private sealed class CellLevers(ContinuityDriver driver) : IRollingDeployCell
    {
        private readonly TunnelWatch watch = new(driver.TunnelAnswersAsync, Task.Delay, TimeProvider.System);

        private Profile? straddling;

        public Task<IReadOnlyList<EcsTaskState>> ListedAsync(CancellationToken ct) => driver.Ecs.ListedAsync(ct);

        public Task<IReadOnlyList<EcsTaskState>> DescribeAsync(IReadOnlyList<string> ids, CancellationToken ct) => driver.Ecs.DescribeAsync(ids, ct);

        public Task<bool> TunnelAnswersAsync(CancellationToken ct) => driver.TunnelAnswersAsync(ct);

        public Task<bool> TunnelAnsweredSinceAsync(DateTimeOffset since, CancellationToken ct) => Task.FromResult(watch.AnsweredSince(since));

        public Task<SessionCookies> SignInAsync(CancellationToken ct) =>
            watch.WhileAsync(async () => (await driver.SignInAsync(driver.App1)).Cookies, ct);

        public Task<IReadOnlyList<Step>> CallEverySecondAsync(int session, SessionCookies cookies, CancellationToken ct) =>
            driver.CallEverySecondAsync(session, cookies, ct);

        public async Task<Step> StartLoginAsync(CancellationToken ct)
        {
            Profile held = straddling = await driver.stack.OpenAsync();
            return await BrowserStepAsync(held, driver.App1, "login-start", "/bff/login", "bff", 302,
                () => driver.stack.StopAtProviderLoginAsync(held, () => held.GotoAsync(driver.App1.Url("/bff/login").ToString())));
        }

        public Task<Step> CompleteLoginAsync(CancellationToken ct)
        {
            Profile held = straddling ?? throw new InvalidOperationException("the straddling login was not started");
            return BrowserStepAsync(held, driver.App1, "callback", "/signin-oidc", "callback", 302, async () =>
            {
                await driver.stack.CompleteLoginAsync(held, driver.App1);
                await held.WaitSignedInAsync(driver.App1);
            });
        }

        public Task PauseAsync(TimeSpan delay, CancellationToken ct) => Task.Delay(delay, ct);
    }

    /// <summary>
    /// The rollback row (#1689): the operator runs <c>rollback.sh</c> once the line starting
    /// <see cref="RollbackLoop.LaunchLine"/> is written, while this drives. The loop's precondition and
    /// turns are <see cref="RollbackLoop"/>'s, proved against a double in <c>RollbackLoopTests</c>; only
    /// the levers here are the cell's.
    /// </summary>
    public Task<ContinuityRollback> RollbackAsync(TimeSpan bound, CancellationToken ct) =>
        new RollbackLoop(new RollbackLevers(this), TimeProvider.System, Console.Out).RunAsync(bound, ct);

    /// <summary>The rollback row's levers on the cell: the registry and ECS through the AWS CLI, Chromium, and the raw client.</summary>
    private sealed class RollbackLevers(ContinuityDriver driver) : IRollbackCell
    {
        public Task<LiveRegistry> RegistryAsync(CancellationToken ct) => driver.aws.LiveRegistryAsync(ct);

        public Task<IReadOnlyList<EcsTaskState>> ListedAsync(CancellationToken ct) => driver.Ecs.ListedAsync(ct);

        public Task<IReadOnlyList<EcsTaskState>> DescribeAsync(IReadOnlyList<string> ids, CancellationToken ct) => driver.Ecs.DescribeAsync(ids, ct);

        public async Task<SessionCookies> SignInAsync(CancellationToken ct)
        {
            // The cookies are all the row keeps of a session: its profile closes once they are read.
            (Profile profile, SessionCookies cookies) = await driver.SignInAsync(driver.App1);
            await profile.DisposeAsync();
            return cookies;
        }

        public Task<Step> CallAsync(string name, SessionCookies cookies, CancellationToken ct) =>
            driver.SendAsync(name, HttpMethod.Get, SessionPath, cookies, 200, ct);

        public Task PauseAsync(TimeSpan delay, CancellationToken ct) => Task.Delay(delay, ct);
    }

    private async Task<IReadOnlyList<Step>> CallEverySecondAsync(int session, SessionCookies cookies, CancellationToken ct)
    {
        List<Step> calls = [];
        Stopwatch running = Stopwatch.StartNew();
        while (running.Elapsed < ContinuityBounds.Row6SessionCalls)
        {
            calls.Add(await SendAsync($"session-{session}-call-{calls.Count + 1}", HttpMethod.Get, ApiPath, cookies, null, ct));
            await Task.Delay(TimeSpan.FromSeconds(1), ct);
        }

        return calls;
    }

    private async Task<bool> TunnelAnswersAsync(CancellationToken ct) =>
        (await raw.SendAsync("tunnel-probe", HttpMethod.Get, App1.Url("/healthz"), null, null, ct)).Status == 200;

    public ValueTask DisposeAsync() => stack.DisposeAsync();
}

/// <summary>Which stack the continuity rows have (Q139): only the deployed cell drives them.</summary>
public static class ContinuityStack
{
    /// <summary>A test's own environment, in place of the process's (the class's skip test).</summary>
    internal static readonly AsyncLocal<Func<string, string?>?> Environment = new();

    /// <summary>
    /// A test's own way to AWS, in place of the deployed stack's start and the process runner: the class's
    /// skip test watches it, so a row that reaches either ahead of its skip is seen (#868). Unset
    /// everywhere else, so a row run on the cell starts the real stack.
    /// </summary>
    internal static readonly AsyncLocal<DeployedPath?> Deployed = new();

    /// <summary>The reason a row is skipped on the local stack, naming the switch.</summary>
    public static string SkipReason =>
        $"{StackSwitch.Variable} is unset or 'local': the continuity rows drive the two-task cell only, with {StackSwitch.Variable}=deployed";

    /// <summary>Skips the calling row test (Assert.Skip) unless the switch names the deployed cell, before anything reaches AWS.</summary>
    public static void SkipUnlessDeployed()
    {
        if (StackSwitch.Choose(Environment.Value ?? System.Environment.GetEnvironmentVariable) != StackKind.Deployed)
        {
            Assert.Skip(SkipReason);
        }
    }
}

/// <summary>The two ways a continuity row reaches AWS: the deployed stack's start, and the runner its driver calls the AWS CLI through.</summary>
internal sealed record DeployedPath(Func<Task<DeployedStack>> Start, ICommandRunner Runner);
