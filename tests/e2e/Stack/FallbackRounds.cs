using System.Collections.Concurrent;
using Gateway.TestHarness;
using Microsoft.Playwright;
using Platform.Abstractions;

namespace Gateway.E2ETests.Stack;

/// <summary>The session O2's overlap signed in, still open in its browser profile, so more fallbacks can be started on it.</summary>
public interface IOverlappedSession : IAsyncDisposable
{
    /// <summary>
    /// How many fragment callbacks the overlapped sign-in's page sent: the chain's, and none of a fallback's. The
    /// browser counts them because the chain skips a fragment whose fallback was written first
    /// (<c>BffFragments.ChainAsync</c>), so the live fragments do not say how many there were (#2033).
    /// </summary>
    int ChainCallbacks { get; }

    /// <summary>One <c>/bff/login?fragment=</c> for <paramref name="fragmentId"/> on the session, in a page of the fragment's own, once it is back on the shell.</summary>
    Task<Step> FallbackAsync(string name, string fragmentId, CancellationToken ct);
}

/// <summary>
/// O2's rounds (#1936): in each, every live fragment's fallback is started at once on one session. Each
/// fragment's callback writes under its own gate and all of them replace one record, so their writes can
/// conflict. A write reads the record just before it replaces it (<c>AppSessions.Turn.MergeAsync</c>), so the time
/// in which two can meet is short, and a round may well have no conflict.
/// </summary>
public static class FallbackRounds
{
    public static async Task<IReadOnlyList<Step>> RunAsync(IOverlappedSession session, string name, IReadOnlyList<string> fragmentIds, int rounds, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(session);
        List<Step> steps = [];
        for (int r = 1; r <= rounds; r++)
        {
            steps.AddRange(await Task.WhenAll(fragmentIds.Select(fragmentId => session.FallbackAsync($"{name}-round-{r}-{fragmentId}", fragmentId, ct))));
        }

        return steps;
    }
}

/// <summary>
/// O2's overlap in a browser, on either stack: a sign-in whose chain is still running when a second page of the
/// same profile starts a fragment's fallback; and then the profile's session, for <see cref="FallbackRounds"/>.
/// </summary>
public sealed class BrowserOverlap : IOverlappedSession
{
    private readonly Profile profile;
    private readonly HarnessApp app;

    /// <summary>One page per fragment, kept from round to round, so a round after the first starts with every page open.</summary>
    private readonly ConcurrentDictionary<string, IPage> pages = new(StringComparer.Ordinal);

    /// <summary>What every fragment's callback path starts with; the shell's own callback, <c>/signin-oidc</c>, does not.</summary>
    private static readonly string FragmentCallbacks = PlatformPaths.FragmentCallback("").Value!;

    private int chainCallbacks;

    public int ChainCallbacks => Volatile.Read(ref chainCallbacks);

    private BrowserOverlap(Profile profile, HarnessApp app)
    {
        this.profile = profile;
        this.app = app;
    }

    public static async Task<(IReadOnlyList<Step> Steps, IOverlappedSession Session)> StartAsync(
        IBrowserStack stack, HarnessApp app, string name, string fallbackFragment, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(stack);
        BrowserOverlap overlap = new(await stack.OpenCancellableAsync(ct), app);
        try
        {
            return (await overlap.SignInOverlappedAsync(name, fallbackFragment, ct), overlap);
        }
        catch
        {
            await overlap.DisposeAsync();
            throw;
        }
    }

    private async Task<IReadOnlyList<Step>> SignInOverlappedAsync(string name, string fallbackFragment, CancellationToken ct)
    {
        await PageOfAsync(fallbackFragment);
        TaskCompletionSource chained = new(TaskCreationOptions.RunContinuationsAsynchronously);
        profile.Page.Request += (_, request) =>
        {
            string path = new Uri(request.Url).AbsolutePath;
            if (path == FragmentsWorkloads.ChainPath)
            {
                chained.TrySetResult();
            }
            else if (path.StartsWith(FragmentCallbacks, StringComparison.Ordinal))
            {
                Interlocked.Increment(ref chainCallbacks);
            }
        };
        Task<Step> signIn = ContinuityDriver.BrowserStepAsync(profile, app, name + "-sign-in", "/bff/login", "bff", 302, () => profile.SignInAsync(app));
        await chained.Task.WaitAsync(TimeSpan.FromMinutes(2), ct);
        Step fallback = await FallbackAsync(name + "-fallback", fallbackFragment, ct);
        return [await signIn, fallback];
    }

    /// <summary>
    /// The navigation, and then the page left blank. A page still on the shell may be fetching when the next round
    /// starts: the navigation cancels a request <see cref="OriginHeader"/> has paused, which it then cannot continue,
    /// and the step fails (1 local run in 25 before this, #1936).
    /// </summary>
    public async Task<Step> FallbackAsync(string name, string fragmentId, CancellationToken ct)
    {
        ct.ThrowIfCancellationRequested();
        IPage page = await PageOfAsync(fragmentId);
        Step step = await NavigateAsync(page, name, fragmentId);
        await Redacted.PlaywrightAsync(() => page.GotoAsync("about:blank"));
        return step;
    }

    /// <summary>The navigation, traced as <see cref="ContinuityDriver.BrowserStepAsync"/> traces the first page's, ending back on the shell.</summary>
    private async Task<Step> NavigateAsync(IPage page, string name, string fragmentId)
    {
        ClientTrace trace = ClientTrace.Fresh();
        DateTimeOffset at = DateTimeOffset.UtcNow;
        await using OriginHeader header = await OriginHeader.SendAsync(page, app.Origin, ClientTrace.Header, trace.Traceparent);
        IResponse? response = await Redacted.PlaywrightAsync(() => page.GotoAsync(app.Url($"/bff/login?fragment={Uri.EscapeDataString(fragmentId)}&returnUrl=%2F").ToString()));
        await Redacted.PlaywrightAsync(() => page.WaitForURLAsync(app.Url("/").ToString()));
        header.ThrowIfFailed();
        return new Step(name, trace.TraceId, at, response?.Status) { Route = "bff" };
    }

    private async Task<IPage> PageOfAsync(string fragmentId) =>
        pages.TryGetValue(fragmentId, out IPage? open) ? open : pages[fragmentId] = await profile.Context.NewPageAsync();

    public ValueTask DisposeAsync() => profile.DisposeAsync();
}
