using System.Collections.Specialized;
using System.Diagnostics;
using System.Net;
using System.Text.Json;
using System.Web;
using Gateway.TestHarness;
using Platform.Testing;

namespace Gateway.IntegrationTests.Functional;

/// <summary>
/// The propagators are process-wide, so these tests run beside no other class: a gateway starting in
/// parallel would set them between this class's reset and its own gateway.
/// </summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class PropagatorsDefinition
{
    public const string Name = "propagators";
}

/// <summary>
/// Where a client's baggage goes on the composed gateway: never onto the calls the gateway makes to the
/// identity provider, which carry the W3C trace context alone (contracts/telemetry.md), and on an API
/// call to that app's own upstream, as the front end sent it. .NET reads
/// baggage from either header name, <c>baggage</c> or the older <c>Correlation-Context</c>, and sends it
/// on as <c>baggage</c>.
///
/// <para>The provider is an echo listener, because the test identity provider records no request
/// headers. It answers discovery and refuses the code, which is as far as the token request needs.</para>
/// </summary>
[Collection(PropagatorsDefinition.Name)]
public sealed class BaggageTests
{
    private const string TraceId = "0af7651916cd43dd8448eb211c80319c";
    private const string Traceparent = $"00-{TraceId}-b7ad6b7169203331-01";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // Mutations, for this test and the next: no Sdk.SetDefaultTextMapPropagator call, and the baggage row
    // goes red; no DistributedContextPropagator registration, and both rows do.
    [Theory]
    [InlineData("baggage")]
    [InlineData("Correlation-Context")]
    public async Task A_login_start_sends_no_client_baggage_to_the_provider(string header)
    {
        ResetPropagator();
        EchoUpstream provider = new();
        await using EchoUpstreamListener listener = await ListenAsProviderAsync(provider);
        await using GatewayHarness harness = await StartAsync(listener);
        using TestBrowser browser = harness.CreateBrowser();

        await browser.NavigateAsync(harness.App("app1").Url("/bff/login"), Sending(header), Ct);

        AssertTraceContextOnly(Assert.Single(provider.Requests, request => request.Path == "/.well-known/openid-configuration"));
    }

    [Theory]
    [InlineData("baggage")]
    [InlineData("Correlation-Context")]
    public async Task A_callback_sends_no_client_baggage_with_the_token_request(string header)
    {
        ResetPropagator();
        EchoUpstream provider = new();
        await using EchoUpstreamListener listener = await ListenAsProviderAsync(provider);
        await using GatewayHarness harness = await StartAsync(listener);
        using TestBrowser browser = harness.CreateBrowser();
        BrowserResponse login = await browser.NavigateAsync(
            harness.App("app1").Url("/bff/login"), new RequestOptions { Redirect = RedirectMode.Manual }, Ct);
        NameValueCollection authorize = HttpUtility.ParseQueryString(new Uri(login.Header("Location")!).Query);

        await browser.NavigateAsync(
            new Uri($"{authorize["redirect_uri"]}?code=any&state={Uri.EscapeDataString(authorize["state"]!)}"), Sending(header), Ct);

        AssertTraceContextOnly(Assert.Single(provider.Requests, request => request.Path == "/token"));
    }

    // The app's own API is where its front end meant the header to go, and it is not one of the headers the
    // gateway never sends upstream (contracts/upstream-contract.md). YARP strips the headers the process's
    // propagator owns, which by default include both of these.
    // Mutations: no DistributedContextPropagator.Current assignment, and both rows go red; baggage added to
    // TraceContextOnlyPropagator.Fields, and the baggage row does.
    [Theory]
    [InlineData("baggage")]
    [InlineData("Correlation-Context")]
    public async Task An_api_call_carries_the_front_ends_baggage_to_its_own_upstream_as_sent(string header)
    {
        ResetPropagator();
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);

        await browser.GetAsync(harness.App("app1").Url("/api/echo/items").ToString(), Sending(header), Ct);

        EchoedRequest received = Assert.Single(harness.Echo.Requests);
        Assert.Equal(TraceId, Assert.Single(received.Headers["traceparent"]).Split('-')[1]);
        Assert.Equal("userId=alice", Assert.Single(received.Headers[header]));
        Assert.Single(received.Headers.Keys, name => name.ToUpperInvariant() is "BAGGAGE" or "CORRELATION-CONTEXT");
    }

    /// <summary>
    /// The web host registers whatever Current is when it is built, so an earlier test's gateway would
    /// otherwise hide a missing registration from this one.
    /// </summary>
    private static void ResetPropagator() =>
        DistributedContextPropagator.Current = DistributedContextPropagator.CreateDefaultPropagator();

    private static async Task<EchoUpstreamListener> ListenAsProviderAsync(EchoUpstream provider)
    {
        EchoUpstreamListener listener = await provider.ListenAsync(Ct);
        string issuer = Origin(listener);
        string discovery = JsonSerializer.Serialize(new Dictionary<string, object>
        {
            ["issuer"] = issuer,
            ["authorization_endpoint"] = issuer + "/authorize",
            ["token_endpoint"] = issuer + "/token",
            ["jwks_uri"] = issuer + "/jwks",
            ["response_types_supported"] = new[] { "code" },
            ["subject_types_supported"] = new[] { "public" },
            ["id_token_signing_alg_values_supported"] = new[] { "RS256" },
            ["code_challenge_methods_supported"] = new[] { "S256" },
        });
        provider.Respond = request => request.Path switch
        {
            "/.well-known/openid-configuration" => new EchoResponse(HttpStatusCode.OK, discovery, "application/json"),
            "/jwks" => new EchoResponse(HttpStatusCode.OK, """{"keys":[]}""", "application/json"),
            _ => new EchoResponse(HttpStatusCode.BadRequest, """{"error":"invalid_grant"}""", "application/json"),
        };
        return listener;
    }

    private static Task<GatewayHarness> StartAsync(EchoUpstreamListener provider) => GatewayHarness.StartAsync(
        new GatewayHarnessOptions
        {
            Configuration = new Dictionary<string, string?>
            {
                ["Issuers:test-idp:Authority"] = Origin(provider),
                ["Issuers:test-idp:BrowserOrigin"] = Origin(provider),
            },
        }, Ct);

    private static string Origin(EchoUpstreamListener listener) => listener.BaseAddress.GetLeftPart(UriPartial.Authority);

    private static RequestOptions Sending(string header) =>
        RequestOptions.With((header, "userId=alice"), ("traceparent", Traceparent)) with { Redirect = RedirectMode.Manual };

    private static void AssertTraceContextOnly(EchoedRequest received)
    {
        Assert.Equal(TraceId, Assert.Single(received.Headers["traceparent"]).Split('-')[1]);
        Assert.DoesNotContain("baggage", received.Headers);
        Assert.DoesNotContain("Correlation-Context", received.Headers);
    }
}
