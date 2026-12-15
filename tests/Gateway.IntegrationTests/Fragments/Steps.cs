using Gateway.TestHarness;

namespace Gateway.IntegrationTests.Fragments;

/// <summary>
/// What a row does after the harness's sign-in driver has stopped a login
/// (<see cref="GatewayHarness.SignInUpToAsync"/>): one hop at a time, so a test can act between two hops.
/// </summary>
internal static class Steps
{
    public static readonly RequestOptions Manual = new() { Redirect = RedirectMode.Manual };

    /// <summary>Where <paramref name="response"/> redirects, resolved against its URL, or null.</summary>
    public static Uri? Next(BrowserResponse response) =>
        response.Header("Location") is { } location ? new Uri(response.Url, location) : null;

    /// <summary>One navigation to <paramref name="url"/>, not followed.</summary>
    public static Task<BrowserResponse> ToAsync(TestBrowser browser, Uri url, CancellationToken ct) =>
        browser.NavigateAsync(url, Manual, ct);

    /// <summary>The <c>client_id</c> an authorization request names.</summary>
    public static string? ClientOf(Uri authorize) =>
        authorize.Query.TrimStart('?').Split('&')
            .Select(pair => pair.Split('=', 2))
            .Where(pair => pair[0] == "client_id")
            .Select(pair => Uri.UnescapeDataString(pair[1]))
            .FirstOrDefault();
}
