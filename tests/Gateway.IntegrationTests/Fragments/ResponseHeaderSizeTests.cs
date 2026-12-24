using System.Globalization;
using System.Text.Json.Nodes;
using Gateway.TestHarness;
using Platform.Registry;
using Platform.Testing;

namespace Gateway.IntegrationTests.Fragments;

/// <summary>
/// The local test O9's row cites for Kestrel (#1946, part of #961 O9): on the cell every request to the
/// gateway crosses the ALB, so no run there reaches the host's own listener. Adam decided on this test in
/// its place: https://github.com/adammedford/spa-platform/issues/1934#issuecomment-8019062464.
/// </summary>
public sealed class ResponseHeaderSizeTests
{
    /// <summary>
    /// The largest single header value the ALB accepted, in bytes, in row 7's run on the cell:
    /// https://github.com/adammedford/spa-platform/issues/1011#issuecomment-8009954113.
    /// </summary>
    private const int LargestThroughTheAlb = 32_057;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// The gateway's real host sends, on one response, the policy merged from a shell and five fragments
    /// (the default <c>Policy:FragmentsPerShell</c>) and one header value of
    /// <see cref="ResponseHeaderProof.ValueBytes"/>. It shows a size the gateway sends, not Kestrel's
    /// limit: a search for that on this path would first meet the outbound client's 64 KiB default
    /// (https://learn.microsoft.com/dotnet/api/system.net.http.socketshttphandler.maxresponseheaderslength).
    /// </summary>
    [Fact]
    public async Task G9_the_gateway_sends_the_merged_csp_and_a_header_as_large_as_the_alb_accepts()
    {
        // Mutations that turn it red, each seen: the proxy's outbound client given a
        // MaxResponseHeadersLength of 16 (KiB) in src/Platform.Proxy; the merged policy built without the
        // last fragment; ValueBytes set to 32,056; Test naming another method.
        Assert.Equal(
            nameof(ResponseHeaderSizeTests) + "." + nameof(G9_the_gateway_sends_the_merged_csp_and_a_header_as_large_as_the_alb_accepts),
            ResponseHeaderProof.Test);
        Assert.InRange(ResponseHeaderProof.ValueBytes, LargestThroughTheAlb, int.MaxValue);

        await using GatewayHarness harness = await GatewayHarness.StartAsync(GatewayHarnessOptions.Shell(5), Ct);
        HarnessApp shell = harness.App("shell");
        Assert.Equal(5, shell.Fragments.Length);

        // A connect-src source of each fragment's own, so a policy that lacks one fragment shows.
        Assert.Equal(RefreshOutcome.Swapped, await harness.UpdateRegistryAsync(next =>
        {
            foreach (JsonNode? fragment in Entry(next)["fragments"]!.AsArray())
            {
                fragment!["csp"] = new JsonObject { ["connect-src"] = new JsonArray(ConnectSource(fragment["fragmentId"]!.GetValue<string>())) };
            }
        }, Ct));

        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, shell, Ct);

        // The mock API the fragment's entry names, not the echo API the harness adds: only it has /pad.
        JsonObject entry = Entry(harness.RegistryDocument);
        JsonNode caller = entry["fragments"]![0]!;
        string api = caller["apis"]!.AsArray()
            .Select(listed => listed!["name"]!.GetValue<string>())
            .First(name => name != harness.Options.EchoApi);
        string target = string.Create(
            CultureInfo.InvariantCulture,
            $"/fragments/{caller["fragmentId"]!.GetValue<string>()}/api/{api}/pad?bytes={ResponseHeaderProof.ValueBytes}");

        // Read off the gateway's own socket, so no HTTP client's header limit is in the way.
        RawResponse response = await RawHttp.SendAsync(
            harness.GatewayAddress,
            "GET",
            target,
            shell.Host,
            [("Cookie", browser.Cookies.GetCookieHeader(shell.Origin)), ("Sec-Fetch-Site", FetchMetadata.SameOrigin)],
            Ct);

        Assert.True(response.StatusCode == 200, $"GET {target} answered {response}: {response.BodyText}");
        Assert.Equal(ResponseHeaderProof.ValueBytes, Assert.Single(response.Values("X-Pad-1")).Length);

        Dictionary<string, string[]> policy = CspMergeTests.Policy(Assert.Single(response.Values("Content-Security-Policy")));
        string shellScript = Assert.Single(entry["csp"]!["script-src"]!.AsArray())!.GetValue<string>();
        Assert.Contains(shellScript, policy["script-src"]);
        Assert.Equal(["'self'", .. shell.Fragments.Select(fragment => ConnectSource(fragment.FragmentId))], policy["connect-src"]);
    }

    private static JsonObject Entry(JsonObject document) =>
        document["apps"]!.AsArray().OfType<JsonObject>().Single(entry => entry["appId"]?.GetValue<string>() == "shell");

    private static string ConnectSource(string fragmentId) => $"https://{fragmentId}.example";
}
