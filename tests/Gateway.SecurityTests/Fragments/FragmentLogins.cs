using System.Text.Json;
using Gateway.SecurityTests.Negative;
using Gateway.TestHarness;
using Platform.Abstractions;
using Platform.Testing;

namespace Gateway.SecurityTests.Fragments;

/// <summary>
/// What the composed fragment rows of this suite share: a login to a shell, the session record's
/// version and the token an upstream saw. A login stopped at its first chain step is the harness's
/// sign-in driver's (<see cref="GatewayHarness.SignInUpToAsync"/> with <see cref="SignInStop.FirstChainStep"/>). The requests the integration suite
/// makes the same way are the harness's (<see cref="FragmentRequests"/>); these wrap them with this
/// suite's cancellation.
/// </summary>
internal static class FragmentLogins
{
    /// <summary>A navigation to the shell's <c>/bff/login</c> with <paramref name="returnUrl"/>, followed to its end.</summary>
    public static Task<BrowserResponse> LoginAsync(TestBrowser browser, HarnessApp shell, string returnUrl = "/") =>
        FragmentRequests.LoginAsync(browser, shell, returnUrl, Suite.Ct);

    /// <summary>The session record <paramref name="browser"/>'s session cookie names on the shell.</summary>
    public static async Task<SessionRecord> RecordAsync(GatewayHarness harness, TestBrowser browser, HarnessApp shell)
    {
        string key = SignedIn.KeyOf(harness, shell.AppId, SignedIn.SessionCookie(browser, shell));
        return Assert.IsType<SessionRecord>(await SignedIn.Store(harness).GetAsync(key, Suite.Ct));
    }

    /// <summary>
    /// Calls the echo API through the shell's route (<paramref name="fragmentId"/> null) or a
    /// fragment's, and returns the bearer token the echo upstream received.
    /// </summary>
    public static Task<string> TokenAtEchoAsync(GatewayHarness harness, TestBrowser browser, HarnessApp shell, string? fragmentId) =>
        FragmentRequests.BearerAtEchoAsync(harness, browser, shell, fragmentId, Suite.Ct);

    /// <summary>A string property of a JSON response body, or null when it has none.</summary>
    public static string? Property(BrowserResponse response, string name)
    {
        using JsonDocument document = JsonDocument.Parse(response.Body);
        return document.RootElement.TryGetProperty(name, out JsonElement value) ? value.GetString() : null;
    }
}
