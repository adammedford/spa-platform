using System.Net;

namespace Gateway.TestHarness;

/// <summary>
/// Where a stopped sign-in (<see cref="GatewayHarness.SignInUpToAsync"/>) stops: one of four named hops of a
/// login, each checked for what its name claims before its URL is returned unrequested (#1702, Q2 and Q6).
/// </summary>
public sealed record SignInStop
{
    private SignInStop(StopKind kind, string? fragmentId)
    {
        Kind = kind;
        FragmentId = fragmentId;
    }

    /// <summary>The app's <c>/signin-oidc</c>, carrying the provider's code and state.</summary>
    public static SignInStop Callback { get; } = new(StopKind.Callback, null);

    /// <summary>The shell's first <c>/bff/chain</c> step, carrying its continuation.</summary>
    public static SignInStop FirstChainStep { get; } = new(StopKind.FirstChainStep, null);

    /// <summary>The provider's authorization request for the client of the fragment <paramref name="fragmentId"/>.</summary>
    public static SignInStop FragmentAuthorize(string fragmentId) =>
        new(StopKind.FragmentAuthorize, fragmentId ?? throw new ArgumentNullException(nameof(fragmentId)));

    /// <summary>The fragment's callback, <c>/signin-oidc/{fragmentId}</c>.</summary>
    public static SignInStop FragmentCallback(string fragmentId) =>
        new(StopKind.FragmentCallback, fragmentId ?? throw new ArgumentNullException(nameof(fragmentId)));

    internal StopKind Kind { get; }

    internal string? FragmentId { get; }

    /// <summary>Names the stop, and its fragment when it has one.</summary>
    public override string ToString() => FragmentId is null ? Kind.ToString() : $"{Kind}({FragmentId})";

    internal enum StopKind
    {
        Callback,
        FirstChainStep,
        FragmentAuthorize,
        FragmentCallback,
    }
}

/// <summary>
/// The sign-in driver (#1702, ticket 1): a login stopped at a named hop, and a login whose access tokens
/// are issued already expired. Both composed suites reach it through <see cref="GatewayHarness"/>, so a
/// stop and the provider's restore are written, and proved, once.
/// </summary>
internal static class SignInDriver
{
    private static readonly RequestOptions Manual = new() { Redirect = RedirectMode.Manual };

    /// <summary>
    /// How far past expiry the expired sign-in's access tokens are issued. A margin past two thresholds, not
    /// a measured figure: the mock upstream allows no clock skew, so an expired token is refused there and a
    /// call can succeed only with a refreshed one; the gateway refreshes a token within a minute of its
    /// expiry, so the login's token is due at the first call; and ten minutes also clears the five-minute
    /// skew a validator left at the library's default allows, so the claim does not rest on the mock
    /// upstream's setting alone. Expiry is made at the provider, not with a clock, because the token
    /// library and the mock upstream read the system clock (evidence T-B10).
    /// </summary>
    private static readonly TimeSpan ExpiredLifetime = TimeSpan.FromMinutes(-10);

    /// <summary>
    /// From the app's <c>/bff/login</c>, sends each hop as a typed navigation that does not follow
    /// redirects, and returns the URL of the hop <paramref name="stop"/> names, unrequested, once it passes
    /// that stop's check. The browser's page is the last hop requested.
    /// </summary>
    public static async Task<Uri> SignInUpToAsync(
        GatewayHarness harness, TestBrowser browser, HarnessApp app, SignInStop stop, string? returnUrl, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(harness);
        ArgumentNullException.ThrowIfNull(browser);
        ArgumentNullException.ThrowIfNull(app);
        ArgumentNullException.ThrowIfNull(stop);

        // A fragment is resolved through the harness's lookup, so an id the app does not carry fails here.
        string clientId = stop.FragmentId is { } fragmentId ? app.Fragment(fragmentId).ClientId : app.ClientId;
        Uri authorize = new(harness.Idp.AuthorizeEndpoint);
        Uri url = app.Url(returnUrl is null ? "/bff/login" : "/bff/login?returnUrl=" + Uri.EscapeDataString(returnUrl));

        List<BrowserResponse> hops = [];
        for (int hop = 0; hop < TestBrowser.MaxRedirects; hop++)
        {
            BrowserResponse response = await browser.NavigateAsync(url, Manual, ct);
            hops.Add(response);
            if (!IsRedirect(response, out Uri? next))
            {
                throw Failure(app, stop, hops, $"the login ended at {Describe(response)}, a response that is not a redirect");
            }

            if (!Recognises(stop, next, clientId))
            {
                url = next;
                continue;
            }

            if (Check(stop, app, clientId, authorize, response.Url, next) is { } failed)
            {
                throw Failure(app, stop, hops, $"{failed}; the login ended before {Describe(next)}");
            }

            return next;
        }

        throw Failure(app, stop, hops, $"the login did not reach it within {TestBrowser.MaxRedirects} hops");
    }

    /// <summary>
    /// The followed sign-in with every access token the provider issues meanwhile already expired by
    /// <see cref="ExpiredLifetime"/>. The provider's lifetime is read on entry and put back exactly, in a
    /// <c>finally</c>, whether or not the sign-in lands; no other lifetime or fault is touched (#1702, Q5).
    /// </summary>
    public static async Task<BrowserResponse> SignInWithExpiredAccessTokenAsync(
        GatewayHarness harness, TestBrowser browser, HarnessApp app, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(harness);
        TimeSpan before = harness.Idp.Faults.AccessTokenLifetime;
        harness.Idp.Faults.AccessTokenLifetime = ExpiredLifetime;
        try
        {
            return await harness.SignInAsync(browser, app, ct);
        }
        finally
        {
            harness.Idp.Faults.AccessTokenLifetime = before;
        }
    }

    /// <summary>The weakest sign of the stop's hop: its path, or for an authorization request its client.</summary>
    private static bool Recognises(SignInStop stop, Uri next, string clientId) => stop.Kind switch
    {
        SignInStop.StopKind.Callback => next.AbsolutePath == "/signin-oidc",
        SignInStop.StopKind.FragmentCallback => next.AbsolutePath == "/signin-oidc/" + stop.FragmentId,
        SignInStop.StopKind.FirstChainStep => next.AbsolutePath == "/bff/chain",
        SignInStop.StopKind.FragmentAuthorize => ClientOf(next) == clientId,
        _ => throw new ArgumentOutOfRangeException(nameof(stop), stop, null),
    };

    /// <summary>What the stop's name claims of its hop, and of the hop before for a callback; null when it holds.</summary>
    private static string? Check(SignInStop stop, HarnessApp app, string clientId, Uri authorize, Uri previous, Uri next)
    {
        switch (stop.Kind)
        {
            case SignInStop.StopKind.FragmentAuthorize:
                return IsAuthorizationRequestFor(next, authorize, clientId) ? null : $"it is not the provider's authorize endpoint for {clientId}";

            case SignInStop.StopKind.FirstChainStep:
                return FetchMetadata.IsSameOrigin(app.Origin, next) ? null : "it is not on the app's origin";

            default:
                if (!FetchMetadata.IsSameOrigin(app.Origin, next))
                {
                    return "it is not on the app's origin";
                }

                return IsAuthorizationRequestFor(previous, authorize, clientId)
                    ? null
                    : $"the hop before it, {Describe(previous)}, was not the provider's authorize endpoint for {clientId}";
        }
    }

    private static bool IsAuthorizationRequestFor(Uri url, Uri authorize, string clientId) =>
        FetchMetadata.IsSameOrigin(authorize, url) && url.AbsolutePath == authorize.AbsolutePath && ClientOf(url) == clientId;

    private static bool IsRedirect(BrowserResponse response, [System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out Uri? next)
    {
        next = null;
        return response.StatusCode is HttpStatusCode.MovedPermanently or HttpStatusCode.Found or HttpStatusCode.SeeOther
                or HttpStatusCode.TemporaryRedirect or HttpStatusCode.PermanentRedirect
            && response.Header("Location") is { } location
            && Uri.TryCreate(response.Url, location, out next);
    }

    /// <summary>The <c>client_id</c> a URL's query names, or null.</summary>
    private static string? ClientOf(Uri url) =>
        url.Query.TrimStart('?').Split('&')
            .Select(pair => pair.Split('=', 2))
            .Where(pair => pair.Length == 2 && pair[0] == "client_id")
            .Select(pair => Uri.UnescapeDataString(pair[1]))
            .FirstOrDefault();

    /// <summary>A URL by its path, and the client it names: never its query, which holds code, state or continuation.</summary>
    private static string Describe(Uri url) =>
        url.GetLeftPart(UriPartial.Path) + (ClientOf(url) is { } client ? $" (client {client})" : "");

    private static string Describe(BrowserResponse response) =>
        $"{response.Method} {Describe(response.Url)} -> {(int)response.StatusCode}";

    private static InvalidOperationException Failure(HarnessApp app, SignInStop stop, List<BrowserResponse> hops, string reason) =>
        new($"signing in to {app} up to {stop} failed: {reason}. Hops requested: "
            + string.Join(", ", hops.Select(Describe)) + ".");
}
