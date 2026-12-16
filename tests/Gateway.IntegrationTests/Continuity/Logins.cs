using System.Net;
using System.Text.Json;
using Gateway.TestHarness;
using Spactl;

namespace Gateway.IntegrationTests.Continuity;

/// <summary>
/// What the continuity rows share: the shell a login lands on, and <c>spactl wait</c> in process. A row
/// stops a login at its callback with the harness's sign-in driver (<see cref="GatewayHarness.SignInUpToAsync"/>).
/// </summary>
internal static class Logins
{
    public static readonly RequestOptions Manual = new() { Redirect = RedirectMode.Manual };

    public static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>The navigation ended on the app's own shell, with a 200.</summary>
    public static void AssertOnShell(HarnessApp app, BrowserResponse landed)
    {
        Assert.Equal(HttpStatusCode.OK, landed.StatusCode);
        Assert.True(FetchMetadata.IsSameOrigin(app.Origin, landed.Url), $"the navigation ended at {landed}");
        Assert.Equal(FixtureFiles.Spa(app.AppId)["index.html"], landed.Bytes);
    }

    /// <summary>A problem body's <c>code</c>.</summary>
    public static string? Code(BrowserResponse response)
    {
        using JsonDocument body = JsonDocument.Parse(response.Body);
        return body.RootElement.TryGetProperty("code", out JsonElement code) ? code.GetString() : null;
    }

    /// <summary>
    /// <c>spactl wait</c>, run in process through <paramref name="http"/>, which is the harness's stand-in
    /// load balancer: every read goes to whichever host it picks, as through the ALB (change request P2-5).
    /// </summary>
    public static Task<int> WaitAsync(HttpMessageHandler http, StringWriter output, StringWriter error, CancellationToken ct, params string[] arguments) =>
        SpactlApp.RunAsync(
            ["wait", "--url", "https://cell.spa-poc.test:8443/", .. arguments],
            new SpactlEnvironment
            {
                Store = _ => throw new InvalidOperationException("spactl wait reads no bucket."),
                History = _ => throw new InvalidOperationException("spactl wait reads no history."),
                Http = http,
                Out = output,
                Error = error,
                PollInterval = TimeSpan.FromMilliseconds(20),
            },
            ct);
}

/// <summary>Counts the requests that went through it.</summary>
internal sealed class CountingHandler(HttpMessageHandler inner) : DelegatingHandler(inner)
{
    private int sent;

    public int Sent => Volatile.Read(ref sent);

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        Interlocked.Increment(ref sent);
        return base.SendAsync(request, cancellationToken);
    }
}
