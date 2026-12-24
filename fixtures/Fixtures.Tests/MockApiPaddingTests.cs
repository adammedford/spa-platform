using System.Collections.Immutable;
using System.Net;
using Microsoft.Extensions.Configuration;
using MockApi;

namespace Fixtures.Tests;

/// <summary>
/// The mock API's <c>/pad</c> route (#1545): padding response headers of a size the caller chooses,
/// so G9's O9 can find the largest single response header and the largest whole response header
/// the ALB and each browser accept (#1530, #961 O9). Called directly, with no gateway, as the rest
/// of the mock API's tests are; the gateway reaches it under a fragment's API route, which removes
/// its prefix (contracts/upstream-contract.md -> "Fragment routes").
/// </summary>
public sealed class MockApiPaddingTests
{
    [Theory]
    [InlineData(1)]
    [InlineData(8_192)]
    [InlineData(65_536)]
    [InlineData(1_048_576)]
    public async Task One_padding_header_is_exactly_the_requested_size(int bytes)
    {
        // 1 MiB is the route's upper bound, so the bound is inclusive.
        await using MockApiHarness harness = await MockApiHarness.StartAsync();

        HttpResponseMessage response = await harness.CallOwnAppAsync("orders", $"/pad?bytes={bytes}");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(["X-Pad-1"], PaddingNames(response));
        Assert.Equal(new string('x', bytes), Assert.Single(response.Headers.GetValues("X-Pad-1")));
    }

    [Theory]
    [InlineData(1_024, 16)]
    [InlineData(1_024, 1_024)]
    public async Task Count_answers_that_many_padding_headers_with_distinct_names(int bytes, int count)
    {
        // O9 needs many smaller headers as well as one large one: the ALB limits a single header
        // apart from the whole response header. 1,024 x 1,024 is both bounds at once.
        await using MockApiHarness harness = await MockApiHarness.StartAsync();

        HttpResponseMessage response = await harness.CallOwnAppAsync("reports", $"/pad?bytes={bytes}&count={count}");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        string[] names = PaddingNames(response);
        Assert.Equal(count, names.Length);
        Assert.Equal(count, names.Distinct(StringComparer.OrdinalIgnoreCase).Count());
        Assert.All(names, name => Assert.Equal(bytes, Assert.Single(response.Headers.GetValues(name)).Length));
        Assert.All(names, name => Assert.Equal(new string('x', bytes), response.Headers.GetValues(name).Single()));
    }

    [Theory]
    [InlineData("/pad")]
    [InlineData("/pad?count=2")]
    [InlineData("/pad?bytes=")]
    [InlineData("/pad?bytes=abc")]
    [InlineData("/pad?bytes=1.5")]
    [InlineData("/pad?bytes=-1")]
    [InlineData("/pad?bytes=%2B1")]
    [InlineData("/pad?bytes=%201")]
    [InlineData("/pad?bytes=0")]
    [InlineData("/pad?bytes=1048577")]
    [InlineData("/pad?bytes=99999999999")]
    [InlineData("/pad?bytes=1&bytes=2")]
    [InlineData("/pad?bytes=1&count=")]
    [InlineData("/pad?bytes=1&count=abc")]
    [InlineData("/pad?bytes=1&count=0")]
    [InlineData("/pad?bytes=1&count=1025")]
    [InlineData("/pad?bytes=1&count=1&count=2")]
    [InlineData("/pad?bytes=1025&count=1024")]
    [InlineData("/pad?bytes=1048576&count=2")]
    [InlineData("/pad?bytes=2097152&count=1024")]
    public async Task A_missing_malformed_or_out_of_range_size_or_count_answers_400(string path)
    {
        // N is 1 to 1 MiB, M is 1 to 1,024 and N x M is at most 1 MiB. %2B1 sends a literal plus
        // sign, since a bare + in a query decodes to a space. The last three rows break only the
        // total; the last is 2^31, which an int product would wrap to a negative total.
        await using MockApiHarness harness = await MockApiHarness.StartAsync();

        HttpResponseMessage response = await harness.CallOwnAppAsync("orders", path);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Empty(PaddingNames(response));
    }

    [Fact]
    public async Task An_unauthenticated_call_answers_401_before_its_query_is_read()
    {
        // As on /whoami: an unauthenticated caller learns nothing, not even that its query is bad.
        await using MockApiHarness harness = await MockApiHarness.StartAsync();

        HttpResponseMessage good = await harness.CallAsync("orders", "/pad?bytes=8", token: null);
        HttpResponseMessage bad = await harness.CallAsync("orders", "/pad?bytes=abc", token: null);

        Assert.Equal(HttpStatusCode.Unauthorized, good.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, bad.StatusCode);
        Assert.Empty(PaddingNames(good));
    }

    [Fact]
    public async Task An_unadmitted_clients_call_answers_403()
    {
        // As on /whoami (N-17's half one): app 1's token at the reports API.
        await using MockApiHarness harness = await MockApiHarness.StartAsync();

        HttpResponseMessage response = await harness.CallAsync("reports", "/pad?bytes=8", await harness.App1TokenAsync());

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal("client_not_admitted", (await MockApiHarness.BodyOf(response)).GetProperty("error").GetString());
        Assert.Empty(PaddingNames(response));
    }

    [Fact]
    public async Task A_call_without_the_read_scope_answers_403()
    {
        await using MockApiHarness harness = await MockApiHarness.StartAsync();

        HttpResponseMessage response = await harness.CallAsync(
            "orders", "/pad?bytes=8", await harness.App1TokenAsync(scope: "openid profile"));

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal("insufficient_scope", (await MockApiHarness.BodyOf(response)).GetProperty("error").GetString());
    }

    [Fact]
    public async Task Admission_is_judged_on_the_pad_route()
    {
        // Admission by route (#998): a listener admitting client 1 on /pad alone serves it there and
        // refuses it on /whoami, so a fragment's client can be admitted on /pad and nowhere else.
        await using MockApiHarness harness = await MockApiHarness.StartAsync(
        [
            new ApiListenerOptions("orders", Port: 0, ScopeIdentifier: MockApiHarness.Orders,
                Audience: MockApiHarness.Orders, AdmittedClients: [])
            {
                RouteAdmissions = ImmutableDictionary<string, ImmutableArray<string>>.Empty
                    .Add("/pad", [IdpHarness.Client1]),
            },
        ]);
        string token = await harness.App1TokenAsync();

        HttpResponseMessage pad = await harness.CallAsync("orders", "/pad?bytes=8", token);
        HttpResponseMessage whoami = await harness.CallAsync("orders", "/whoami", token);

        Assert.Equal(HttpStatusCode.OK, pad.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, whoami.StatusCode);
    }

    [Theory]
    [InlineData("orders")]
    [InlineData("reports")]
    public async Task A_configured_fragment_client_is_served_on_pad_and_refused_on_every_other_route(string listener)
    {
        // #1662, #1932: O2's, O3's and O9's drives reach /pad through a fragment's API route, so the
        // gateway sends the fragment's own client's token. MockApi:FragmentClients admits it on /pad
        // of each listener, and nowhere else: the value cannot say which listener a client calls. The
        // client of an app that has fragments is listed too, and is admitted alike. Mutations:
        // reading the key as MockApi:FragmentClient fails both rows; admitting on /whoami in place
        // of /pad, or on every route, fails both; admitting on the first listener alone fails reports.
        await using MockApiHarness harness = await StartFromConfigurationAsync($"{OtherFragmentClient},{FragmentClient}");
        string token = await FragmentTokenAsync(harness, listener);

        HttpResponseMessage pad = await harness.CallAsync(listener, "/pad?bytes=8", token);

        Assert.Equal(HttpStatusCode.OK, pad.StatusCode);
        Assert.Equal(["X-Pad-1"], PaddingNames(pad));
        foreach (string route in (string[])["/whoami", "/echo", "/admin"])
        {
            await AssertNotAdmitted(await harness.CallAsync(listener, route, token));
        }
    }

    [Theory]
    [InlineData("orders")]
    [InlineData("reports")]
    public async Task The_listeners_own_app_keeps_pad_when_fragment_clients_are_set(string listener)
    {
        // A route admission replaces the listener's clients on that route (ClientAdmission), so the
        // fragment clients are added to the listener's own app on /pad, not put in its place: the
        // listener's own app's /pad calls go on being served. The other app is still refused there.
        // Mutation: a /pad admission of the fragment clients alone fails both rows.
        await using MockApiHarness harness = await StartFromConfigurationAsync(FragmentClient);
        string other = await OtherAppTokenAsync(harness, listener);

        HttpResponseMessage own = await harness.CallOwnAppAsync(listener, "/pad?bytes=8");
        HttpResponseMessage notOwn = await harness.CallAsync(listener, "/pad?bytes=8", other);

        Assert.Equal(HttpStatusCode.OK, own.StatusCode);
        await AssertNotAdmitted(notOwn);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData(" , ")]
    public async Task Without_fragment_clients_each_listener_admits_what_it_admitted_before(string? fragmentClients)
    {
        // The value is optional: an ordinary apps-root apply creates no fragment client. Absent,
        // empty or only separators, each listener admits its own app on every route and neither the
        // other app nor a fragment's client on any. /admin serves its own app 403 insufficient_scope,
        // as it always has: no app asks for the admin scope (F-08). Mutation: setting a /pad
        // admission of the listener's own app alone when the value is empty keeps this green, as
        // it should (same clients); setting one of no clients fails all three rows.
        await using MockApiHarness harness = await StartFromConfigurationAsync(fragmentClients);
        harness.Idp.Idp.AddClient(FragmentClient, FragmentSecret, FragmentRedirect, FragmentPostLogout);

        foreach (string listener in (string[])["orders", "reports"])
        {
            string own = listener == "orders" ? await harness.App1TokenAsync() : await harness.App2TokenAsync();
            string other = await OtherAppTokenAsync(harness, listener);
            string fragment = await LoginFragmentAsync(harness, listener);
            foreach (string route in (string[])["/whoami", "/echo", "/admin", "/pad?bytes=8"])
            {
                HttpResponseMessage served = await harness.CallAsync(listener, route, own);
                if (route == "/admin")
                {
                    Assert.Equal(HttpStatusCode.Forbidden, served.StatusCode);
                    Assert.Equal("insufficient_scope", await ErrorOf(served));
                }
                else
                {
                    Assert.Equal(HttpStatusCode.OK, served.StatusCode);
                }

                await AssertNotAdmitted(await harness.CallAsync(listener, route, other));
                await AssertNotAdmitted(await harness.CallAsync(listener, route, fragment));
            }
        }
    }

    [Fact]
    public void Fragment_clients_are_a_comma_separated_list_admitted_on_pad_of_each_listener()
    {
        // The format Program.cs's comment names: ids separated by commas, blanks around an id and
        // empty entries ignored. Each listener's /pad admits its own app and every listed id.
        // Mutation: splitting without TrimEntries fails it.
        MockApiOptions options = FromConfiguration(" frag-a ,frag-b,, ");

        Assert.Equal(["/pad"], options.Listeners[0].RouteAdmissions.Keys);
        Assert.Equal(["/pad"], options.Listeners[1].RouteAdmissions.Keys);
        Assert.Equal(
            ["client-1", "frag-a", "frag-b"],
            options.Listeners[0].RouteAdmissions["/pad"].Order(StringComparer.Ordinal));
        Assert.Equal(
            ["client-2", "frag-a", "frag-b"],
            options.Listeners[1].RouteAdmissions["/pad"].Order(StringComparer.Ordinal));
        Assert.Equal(["client-1"], options.Listeners[0].AdmittedClients);
        Assert.Equal(["client-2"], options.Listeners[1].AdmittedClients);
    }

    /// <summary>A fragment's own client, as the apps root creates one per (appId, fragmentId).</summary>
    private const string FragmentClient = "client-shell-orders";

    /// <summary>A second fragment client in the value, so the test is not of a one-item list.</summary>
    private const string OtherFragmentClient = "client-shell-reports";

    private const string FragmentSecret = "secret-shell-orders";

    private const string FragmentRedirect = "https://shell.spa-poc.test:8443/signin-oidc/orders";

    private const string FragmentPostLogout = "https://shell.spa-poc.test:8443/";

    /// <summary>
    /// The options <see cref="MockApiOptions.FromConfiguration"/> builds, which is what Program.cs
    /// calls, from the keys the task environment sets: a key read under another name fails here.
    /// </summary>
    private static MockApiOptions FromConfiguration(string? fragmentClients)
    {
        Dictionary<string, string?> values = new(StringComparer.Ordinal)
        {
            ["MockApi:Issuer"] = "https://issuer.example",
            ["MockApi:App1Client"] = IdpHarness.Client1,
            ["MockApi:App2Client"] = IdpHarness.Client2,
        };
        if (fragmentClients is not null)
        {
            values["MockApi:FragmentClients"] = fragmentClients;
        }

        return MockApiOptions.FromConfiguration(new ConfigurationBuilder().AddInMemoryCollection(values).Build());
    }

    /// <summary>
    /// A mock API whose listeners are those configuration builds, on operating-system ports; the
    /// harness puts its own provider's issuer in place of the configured one.
    /// </summary>
    private static Task<MockApiHarness> StartFromConfigurationAsync(string? fragmentClients) =>
        MockApiHarness.StartAsync([.. FromConfiguration(fragmentClients).Listeners.Select(listener => listener with { Port = 0 })]);

    /// <summary>Registers the fragment's client with the provider and logs it in for one listener.</summary>
    private static async Task<string> FragmentTokenAsync(MockApiHarness harness, string listener)
    {
        harness.Idp.Idp.AddClient(FragmentClient, FragmentSecret, FragmentRedirect, FragmentPostLogout);
        return await LoginFragmentAsync(harness, listener);
    }

    private static Task<string> LoginFragmentAsync(MockApiHarness harness, string listener) =>
        LoginForAsync(harness, FragmentClient, FragmentSecret, FragmentRedirect, listener);

    /// <summary>
    /// The other app's token, carrying the listener's audience and read scope as the listener's own
    /// app's does: app 2 at orders, app 1 at reports.
    /// </summary>
    private static Task<string> OtherAppTokenAsync(MockApiHarness harness, string listener) =>
        listener == "orders"
            ? LoginForAsync(harness, IdpHarness.Client2, IdpHarness.Secret2, IdpHarness.Redirect2, listener)
            : LoginForAsync(harness, IdpHarness.Client1, IdpHarness.Secret1, IdpHarness.Redirect1, listener);

    /// <summary>
    /// One client's token carrying a listener's audience (orders binds one, reports checks none) and
    /// read scope, so only admission can refuse it there.
    /// </summary>
    private static async Task<string> LoginForAsync(
        MockApiHarness harness, string client, string secret, string redirect, string listener) =>
        (await harness.Idp.LoginAsync(
            client,
            secret,
            redirect,
            resource: listener == "orders" ? MockApiHarness.Orders : null,
            scope: "openid profile " + (listener == "orders" ? MockApiHarness.OrdersRead : MockApiHarness.ReportsRead))).AccessToken;

    private static async Task<string?> ErrorOf(HttpResponseMessage response) =>
        (await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)) is { Length: > 0 } body
            && System.Text.Json.JsonDocument.Parse(body).RootElement is { ValueKind: System.Text.Json.JsonValueKind.Object } root
            && root.TryGetProperty("error", out System.Text.Json.JsonElement error)
                ? error.GetString()
                : null;

    private static async Task AssertNotAdmitted(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal("client_not_admitted", await ErrorOf(response));
    }

    /// <summary>The padding headers' names, in the order they arrived.</summary>
    private static string[] PaddingNames(HttpResponseMessage response) =>
        [.. response.Headers
            .Select(header => header.Key)
            .Where(name => name.StartsWith("X-Pad-", StringComparison.OrdinalIgnoreCase))];
}
