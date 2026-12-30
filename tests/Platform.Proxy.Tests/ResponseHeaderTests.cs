using System.Net;
using Platform.Testing;

namespace Platform.Proxy.Tests;

/// <summary>
/// N-12 and T-C7: what the browser receives from an upstream that sends <c>Set-Cookie</c>, CORS
/// headers and its own policy. No cookie and no <c>Access-Control-*</c>, whatever the upstream's
/// status (<c>contracts/upstream-contract.md</c> -> Returned to the browser).
///
/// T-C7 (with T-C20) is why the status matters: YARP's header removal acts on successful responses
/// only by default, so an upstream's 500 delivered its <c>Set-Cookie</c>.
///
/// The same row keeps back <c>Clear-Site-Data</c>, <c>Service-Worker-Allowed</c>, <c>NEL</c> and
/// <c>Report-To</c> (#1680, #1681): an API answers under the app's origin, so its copy of any of them
/// would set a policy for the whole app.
/// </summary>
public sealed class ResponseHeaderTests
{
    private const string Host = "app1.spa-poc.test";

    private const string ShellPath = "/api/orders/items";
    private const string FragmentPath = "/fragments/frag1/api/orders/items";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Each header the contract names, as it spells it and in another case.</summary>
    public static MatrixTheoryData<string, string, int> BrowserControlHeaders { get; } = new(
        [
            "Clear-Site-Data", "cLEAR-sITE-dATA",
            "Service-Worker-Allowed", "sERVICE-wORKER-aLLOWED",
            "NEL", "nEl",
            "Report-To", "rEPORT-tO",
        ],
        [ShellPath, FragmentPath],
        [200, 302, 500]);

    [Theory]
    [InlineData(200)]
    [InlineData(500)]
    [InlineData(401)]
    public async Task No_cookie_and_no_cors_header_from_the_upstream_reach_the_browser(int status)
    {
        await using PlantingUpstream upstream = await PlantingUpstream.StartAsync(Ct);
        upstream.Status = status;
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, Listing(upstream));

        using HttpResponseMessage response = await Send(gateway);

        // The upstream's own answer, so the absences below are of headers it really sent.
        Assert.Equal(status, (int)response.StatusCode);
        Assert.Equal(PlantingUpstream.Body, await response.Content.ReadAsStringAsync(Ct));
        Assert.Equal(["control"], response.Headers.GetValues("X-Upstream-Marker"));

        Assert.False(response.Headers.Contains("Set-Cookie"));
        Assert.DoesNotContain(
            response.Headers.Concat(response.Content.Headers),
            header => header.Key.StartsWith("Access-Control-", StringComparison.OrdinalIgnoreCase));
    }

    [Theory]
    [InlineData(200)]
    [InlineData(500)]
    public async Task The_browser_receives_the_gateways_policy_and_not_the_upstreams(int status)
    {
        // N-12's third clause. The policy is UsePlatformSecurityHeaders' (task 4.5), which runs ahead of
        // the proxy in the pipeline contract and overwrites what the proxy copied; this host puts it
        // there so the whole row is proven against one response.
        await using PlantingUpstream upstream = await PlantingUpstream.StartAsync(Ct);
        upstream.Status = status;
        await using ProxyHost gateway = await ProxyHost.StartAsync(
            Ct, new ProxyHostOptions { SecurityHeaders = true }, Listing(upstream));

        using HttpResponseMessage response = await Send(gateway);

        Assert.Equal(status, (int)response.StatusCode);
        string policy = Assert.Single(response.Headers.GetValues("Content-Security-Policy"));
        Assert.DoesNotContain(PlantingUpstream.PlantedPolicy, policy, StringComparison.Ordinal);
        Assert.StartsWith("default-src 'self';", policy, StringComparison.Ordinal);
        Assert.Contains("form-action 'self' " + ProxyHostOptions.BrowserOrigin, policy, StringComparison.Ordinal);
        Assert.False(response.Headers.Contains("Set-Cookie"));
        Assert.False(response.Headers.Contains("Access-Control-Allow-Origin"));
    }

    [Theory]
    [MemberData(nameof(BrowserControlHeaders))]
    public async Task No_browser_control_header_from_the_upstream_reaches_the_browser(string name, string path, int status)
    {
        await using PlantingUpstream upstream = await PlantingUpstream.StartAsync(Ct);
        upstream.Status = status;
        upstream.ExtraHeaders[name] = new(["first", "second"]);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, ListingWithFragment(upstream));
        gateway.Tokens.ForFragment("app1", "frag1", "token-of-frag1");

        // The upstream asked directly: it sends the header twice, under this spelling, so the absence
        // below is the gateway's doing.
        using HttpRequestMessage direct = new(HttpMethod.Get, upstream.BaseAddress);
        using HttpResponseMessage sent = await Send(direct);
        Assert.Equal(["first", "second"], Assert.Single(sent.Headers, h => string.Equals(h.Key, name, StringComparison.Ordinal)).Value);

        using HttpResponseMessage response = await Send(gateway, path);

        Assert.Equal(status, (int)response.StatusCode);
        Assert.Equal(["control"], response.Headers.GetValues("X-Upstream-Marker"));
        Assert.DoesNotContain(
            response.Headers.Concat(response.Content.Headers),
            header => string.Equals(header.Key, name, StringComparison.OrdinalIgnoreCase));
    }

    [Theory]
    [InlineData(ShellPath, 200)]
    [InlineData(ShellPath, 302)]
    [InlineData(ShellPath, 500)]
    [InlineData(FragmentPath, 200)]
    [InlineData(FragmentPath, 302)]
    [InlineData(FragmentPath, 500)]
    public async Task The_rest_of_the_upstreams_answer_reaches_the_browser_unchanged(string path, int status)
    {
        // What #1680 left to the upstream: Link, Refresh and Reporting-Endpoints act on one document or
        // response, and a redirect is the browser's to follow. The target is the upstream itself, so a
        // proxy that followed it would arrive there a second time.
        await using PlantingUpstream upstream = await PlantingUpstream.StartAsync(Ct);
        string location = new Uri(upstream.BaseAddress, "/moved").AbsoluteUri;
        upstream.Status = status;
        upstream.ExtraHeaders["Link"] = "</style.css>; rel=preload; as=style";
        upstream.ExtraHeaders["Refresh"] = "30";
        upstream.ExtraHeaders["Reporting-Endpoints"] = "main=\"https://reports.test/main\"";
        if (status == 302)
        {
            upstream.ExtraHeaders["Location"] = location;
        }

        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, ListingWithFragment(upstream));
        gateway.Tokens.ForFragment("app1", "frag1", "token-of-frag1");

        using HttpResponseMessage response = await Send(gateway, path);

        Assert.Equal(status, (int)response.StatusCode);
        Assert.Equal(PlantingUpstream.Body, await response.Content.ReadAsStringAsync(Ct));
        Assert.Equal(["control"], response.Headers.GetValues("X-Upstream-Marker"));
        Assert.Equal(["</style.css>; rel=preload; as=style"], response.Headers.GetValues("Link"));
        Assert.Equal(["30"], response.Headers.GetValues("Refresh"));
        Assert.Equal(["main=\"https://reports.test/main\""], response.Headers.GetValues("Reporting-Endpoints"));
        Assert.Equal(status == 302 ? location : null, response.Headers.Location?.OriginalString);
        Assert.Equal(1, upstream.RequestCount);
    }

    private static Platform.Abstractions.AppDefinition Listing(PlantingUpstream upstream) =>
        TestApps.Entry("app1", apis: [TestApps.Api("orders", upstream.BaseAddress.AbsoluteUri)]);

    private static Platform.Abstractions.AppDefinition ListingWithFragment(PlantingUpstream upstream) =>
        TestApps.Entry(
            "app1",
            apis: [TestApps.Api("orders", upstream.BaseAddress.AbsoluteUri)],
            fragments: [TestApps.Fragment("frag1", apis: [TestApps.Api("orders", upstream.BaseAddress.AbsoluteUri)])]);

    private static Task<HttpResponseMessage> Send(ProxyHost gateway, string path = ShellPath) =>
        Send(gateway.Request(HttpMethod.Get, Host, path));

    private static async Task<HttpResponseMessage> Send(HttpRequestMessage request)
    {
        // A redirect stays unfollowed here, so one that was followed is the proxy's doing.
        using HttpClient client = new(new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            CheckCertificateRevocationList = true,
        });
        return await client.SendAsync(request, Ct);
    }
}
