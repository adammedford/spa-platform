using System.Collections.Concurrent;
using System.Net;
using System.Reflection;
using Gateway.IntegrationTests.Fragments;
using Gateway.TestHarness;
using Platform.Abstractions;

namespace Gateway.IntegrationTests.Harness;

/// <summary>
/// The gateway test harness's sign-in driver (#1702, ticket 1): a sign-in stopped at one of four named
/// stops, and an expired sign-in that restores the provider's lifetime. Each test crosses only
/// <see cref="GatewayHarness.SignInUpToAsync"/> or <see cref="GatewayHarness.SignInWithExpiredAccessTokenAsync"/>
/// and reads what a row would read afterwards: the browser, the session store or <c>/bff/session</c>, and
/// the provider's records. These hold what makes a row moved onto the driver differ from its copy (Q3).
/// </summary>
public sealed class SignInDriverTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private const string ReturnUrl = "/orders/42";

    [Fact]
    public void The_stop_is_a_closed_set_of_four_and_the_harness_gains_exactly_two_members()
    {
        // Mutation that turns it red: a public constructor on SignInStop, or a fifth public static member
        // (an app-id string form, Q7), or a public driver class.
        Type stop = typeof(SignInStop);
        Assert.True(stop.IsSealed && stop.IsPublic);
        Assert.NotNull(stop.GetMethod("<Clone>$"));
        Assert.Empty(stop.GetConstructors(BindingFlags.Public | BindingFlags.Instance));

        // A record's compiler-written == and != are special-name operators, not members a caller names.
        Assert.Equal(
            ["Callback", "FirstChainStep", "FragmentAuthorize", "FragmentCallback"],
            stop.GetMembers(BindingFlags.Public | BindingFlags.Static | BindingFlags.DeclaredOnly)
                .Where(member => member is PropertyInfo || (member is MethodInfo method && !method.IsSpecialName))
                .Select(member => member.Name)
                .Order(StringComparer.Ordinal));
        Type driver = stop.Assembly.GetType("Gateway.TestHarness.SignInDriver")!;
        Assert.False(driver.IsPublic);

        Type harness = typeof(GatewayHarness);
        Assert.Equal(
            [typeof(TestBrowser), typeof(HarnessApp), typeof(SignInStop), typeof(string), typeof(CancellationToken)],
            harness.GetMethod(nameof(GatewayHarness.SignInUpToAsync))!.GetParameters().Select(p => p.ParameterType));
        Assert.Equal(typeof(Task<Uri>), harness.GetMethod(nameof(GatewayHarness.SignInUpToAsync))!.ReturnType);
        Assert.Equal(
            [typeof(TestBrowser), typeof(HarnessApp), typeof(CancellationToken)],
            harness.GetMethod(nameof(GatewayHarness.SignInWithExpiredAccessTokenAsync))!.GetParameters().Select(p => p.ParameterType));
        Assert.Equal(typeof(Task<BrowserResponse>), harness.GetMethod(nameof(GatewayHarness.SignInWithExpiredAccessTokenAsync))!.ReturnType);
        Assert.Single(harness.GetMethods(), m => m.Name == nameof(GatewayHarness.SignInUpToAsync));
        Assert.Single(harness.GetMethods(), m => m.Name == nameof(GatewayHarness.SignInWithExpiredAccessTokenAsync));
        Assert.Equal(
            ["TestBrowser HarnessApp CancellationToken", "TestBrowser String CancellationToken"],
            harness.GetMethods().Where(m => m.Name == nameof(GatewayHarness.SignInAsync))
                .Select(m => string.Join(' ', m.GetParameters().Select(p => p.ParameterType.Name)))
                .Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task Stopped_at_the_callback_the_code_is_unspent_and_the_page_is_the_provider_s_authorize_endpoint()
    {
        // Mutation that turns it red: a driver that requests the stop's hop before returning it (one
        // more NavigateAsync) spends the code, so the provider records a code exchange, the browser holds
        // a session cookie and its page is /signin-oidc.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        HarnessApp app = harness.App("app1");
        using TestBrowser browser = harness.CreateBrowser();

        Uri callback = await harness.SignInUpToAsync(browser, app, SignInStop.Callback, ct: Ct);

        Assert.Equal(app.Url("/signin-oidc").ToString(), callback.GetLeftPart(UriPartial.Path));
        Dictionary<string, string> query = Query(callback);
        Assert.False(string.IsNullOrEmpty(query.GetValueOrDefault("code")));
        Assert.False(string.IsNullOrEmpty(query.GetValueOrDefault("state")));

        string[] held = [.. browser.Cookies.GetCookies(app.Origin).Where(c => !c.Expired).Select(c => c.Name)];
        Assert.Contains(held, name => name.StartsWith("__Host-spa-corr.", StringComparison.Ordinal));
        Assert.Contains(held, name => name.StartsWith("__Host-spa-nonce.", StringComparison.Ordinal));
        Assert.DoesNotContain(held, name => name.StartsWith("__Host-spa-session", StringComparison.Ordinal));

        TestIdp.Authorization authorization = Assert.Single(harness.Idp.Authorizations);
        Assert.Equal((app.ClientId, true), (authorization.ClientId, authorization.Ok));
        Assert.DoesNotContain(harness.Idp.Grants, grant => grant.GrantType == "authorization_code");

        Uri page = browser.Page!;
        Assert.Equal(harness.Idp.AuthorizeEndpoint, page.GetLeftPart(UriPartial.Path));
        Assert.Equal(app.ClientId, Query(page)["client_id"]);
    }

    [Fact]
    public async Task Stopped_at_the_first_chain_step_the_shell_s_session_exists_with_no_fragment_signed_in()
    {
        // Mutation that turns it red: a driver that recognises the step one hop late (requests /bff/chain
        // and stops at the hop it redirects to) puts the step among the exchanges, and returns orders'
        // authorization request rather than /bff/chain. And a driver that drops the return path starts
        // at a bare /bff/login.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(
            GatewayHarnessOptions.Shell(2) with { KeyRing = KeyRingSharing.OneParameterStore }, Ct);
        HarnessApp shell = harness.App("shell");
        using TestBrowser browser = harness.CreateBrowser();

        Uri step = await harness.SignInUpToAsync(browser, shell, SignInStop.FirstChainStep, ReturnUrl, Ct);

        Uri login = browser.Exchanges[0].Url;
        Assert.Equal(shell.Url("/bff/login").ToString(), login.GetLeftPart(UriPartial.Path));
        Assert.Equal(ReturnUrl, Query(login).GetValueOrDefault("returnUrl"));

        Assert.Equal(shell.Url("/bff/chain").ToString(), step.GetLeftPart(UriPartial.Path));
        Assert.False(string.IsNullOrEmpty(Query(step).GetValueOrDefault("c")));
        Assert.DoesNotContain(browser.Exchanges, exchange => exchange.Url.AbsolutePath == "/bff/chain");

        string key = Assert.Single(harness.SessionStore!.Created);
        SessionRecord record = (await harness.SessionStore.GetAsync(key, Ct))!;
        Assert.Equal(shell.ClientId, record.ClientId);
        Assert.All(shell.Fragments, fragment => Assert.Null(Records.FragmentToken(record, fragment.FragmentId, "access_token")));
    }

    [Fact]
    public async Task Stopped_at_a_fragment_s_authorization_request_the_url_names_its_client_and_the_shell_s_session_exists()
    {
        // Mutation that turns it red: recognising the stop by the /authorize path alone stops at the
        // shell's own authorization request, which names the shell's client, before any session exists.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(
            GatewayHarnessOptions.Shell(2) with { KeyRing = KeyRingSharing.OneParameterStore }, Ct);
        HarnessApp shell = harness.App("shell");
        HarnessFragment reports = shell.Fragment("reports");
        using TestBrowser browser = harness.CreateBrowser();

        Uri authorize = await harness.SignInUpToAsync(browser, shell, SignInStop.FragmentAuthorize("reports"), ReturnUrl, Ct);

        Assert.Equal(harness.Idp.AuthorizeEndpoint, authorize.GetLeftPart(UriPartial.Path));
        Assert.Equal(reports.ClientId, Query(authorize)["client_id"]);
        Assert.Single(harness.SessionStore!.Created);
        Assert.DoesNotContain(harness.Idp.Authorizations, a => a.ClientId == reports.ClientId);
    }

    [Fact]
    public async Task Stopped_at_a_fragment_s_callback_the_url_is_its_callback_path_and_the_shell_s_session_exists()
    {
        // Mutation that turns it red: recognising the stop by the /signin-oidc prefix stops at the shell's
        // callback, before any session exists; one for another fragment's path stops at orders'.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(
            GatewayHarnessOptions.Shell(2) with { KeyRing = KeyRingSharing.OneParameterStore }, Ct);
        HarnessApp shell = harness.App("shell");
        using TestBrowser browser = harness.CreateBrowser();

        Uri callback = await harness.SignInUpToAsync(browser, shell, SignInStop.FragmentCallback("reports"), ReturnUrl, Ct);

        Assert.Equal(shell.Url("/signin-oidc/reports").ToString(), callback.GetLeftPart(UriPartial.Path));
        Assert.Single(harness.SessionStore!.Created);
        Assert.Equal(shell.Fragment("reports").ClientId, Query(browser.Page!)["client_id"]);
    }

    [Fact]
    public async Task Every_hop_of_a_stopped_sign_in_to_the_gateway_is_a_typed_navigation()
    {
        // Mutation that turns it red: a driver that sends each hop after the first as a click from the
        // current page (ClickAsync) sends same-origin and cross-site, not none.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(GatewayHarnessOptions.Shell(2), Ct);
        HarnessApp shell = harness.App("shell");
        using TestBrowser browser = harness.CreateBrowser();

        await harness.SignInUpToAsync(browser, shell, SignInStop.FragmentCallback("reports"), ReturnUrl, Ct);

        // /bff/login, the shell's callback, two /bff/chain steps and orders' callback.
        BrowserResponse[] gateway = [.. browser.Exchanges.Where(exchange => FetchMetadata.IsSameOrigin(shell.Origin, exchange.Url))];
        Assert.Equal(5, gateway.Length);
        Assert.All(gateway, exchange => Assert.Equal(FetchMetadata.None, exchange.Sent("Sec-Fetch-Site")));
        Assert.All(browser.Exchanges, exchange => Assert.True((int)exchange.StatusCode is 302 or 303, exchange.ToString()));
    }

    /// <summary>
    /// Each stop's own check (#1702, Q6), against a scripted network that takes the login where the real
    /// gateway never does: the stop is recognised by its path, or for an authorization request by its client,
    /// and its check refuses it.
    /// </summary>
    [Theory]
    // Mutation that turns it red: dropping the callbacks' origin check returns evil.test's /signin-oidc.
    [InlineData("callback, off the app's origin", "Callback")]
    // Mutation: dropping the callbacks' previous-hop check returns a callback the shell's client was not authorized for.
    [InlineData("callback, after another client's authorization", "Callback")]
    // Mutation: an authorize-hop check that reads the client and path but not the provider's origin.
    [InlineData("callback, after an authorization off the provider", "Callback")]
    // Mutation: a fragment callback checked against the shell's client, not the fragment's.
    [InlineData("fragment callback, after the shell's authorization", "FragmentCallback(orders)")]
    // Mutation: dropping the first chain step's origin check returns evil.test's /bff/chain.
    [InlineData("first chain step, off the app's origin", "FirstChainStep")]
    // Mutation: dropping the origin from the fragment authorization check returns evil.test's /authorize.
    [InlineData("fragment authorization, off the provider", "FragmentAuthorize(orders)")]
    // Mutation: dropping the path from the fragment authorization check returns the provider's /other.
    [InlineData("fragment authorization, at another path", "FragmentAuthorize(orders)")]
    public async Task A_stop_that_does_not_match_its_name_throws_naming_it(string scenario, string stopName)
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(GatewayHarnessOptions.Shell(1), Ct);
        HarnessApp shell = harness.App("shell");
        HarnessFragment orders = shell.Fragment("orders");
        Uri idp = new(harness.Idp.BaseUrl);
        Uri evil = new("https://evil.test/");
        const string Secret = "code=c0de-canary&state=st4te-canary";

        (Uri To, SignInStop Stop) = scenario switch
        {
            "callback, off the app's origin" => (new Uri(evil, "/signin-oidc?" + Secret), SignInStop.Callback),
            "callback, after another client's authorization" => (shell.Url("/signin-oidc?" + Secret), SignInStop.Callback),
            "callback, after an authorization off the provider" => (shell.Url("/signin-oidc?" + Secret), SignInStop.Callback),
            "fragment callback, after the shell's authorization" => (shell.Url("/signin-oidc/orders?" + Secret), SignInStop.FragmentCallback("orders")),
            "first chain step, off the app's origin" => (new Uri(evil, "/bff/chain?c=continu4tion-canary"), SignInStop.FirstChainStep),
            "fragment authorization, off the provider" => (new Uri(evil, "/authorize?client_id=" + orders.ClientId + "&state=st4te-canary"), SignInStop.FragmentAuthorize("orders")),
            "fragment authorization, at another path" => (new Uri(idp, "/other?client_id=" + orders.ClientId + "&state=st4te-canary"), SignInStop.FragmentAuthorize("orders")),
            _ => throw new ArgumentOutOfRangeException(nameof(scenario)),
        };
        string authorizedClient = scenario switch
        {
            "callback, after another client's authorization" => orders.ClientId,
            _ => shell.ClientId,
        };
        Uri authorizeAt = scenario == "callback, after an authorization off the provider" ? evil : idp;

        // /bff/login goes to an authorization request, which goes to the hop under test.
        Network network = new();
        Uri authorize = new(authorizeAt, "/authorize?client_id=" + authorizedClient + "&state=st4te-canary");
        network.On(shell.Url("/bff/login"), authorize);
        network.On(authorize, To);
        using TestBrowser browser = new(network);

        InvalidOperationException thrown = await Assert.ThrowsAsync<InvalidOperationException>(
            () => harness.SignInUpToAsync(browser, shell, Stop, ct: Ct));

        Assert.Equal(stopName, Stop.ToString());
        Assert.Contains($"up to {stopName} failed", thrown.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("canary", thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_first_chain_step_on_an_app_with_no_fragments_throws_naming_the_stop_and_the_shell_and_no_secret()
    {
        // Mutation that turns it red: a failure message that names each hop by its whole URL carries the
        // callback's code and state. And a failure message that leaves out the hops requested names
        // where the login ended but not how it got there.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        HarnessApp app = harness.App("app1");
        using TestBrowser browser = harness.CreateBrowser();

        InvalidOperationException thrown = await Assert.ThrowsAsync<InvalidOperationException>(
            () => harness.SignInUpToAsync(browser, app, SignInStop.FirstChainStep, ct: Ct));

        Assert.Contains("FirstChainStep", thrown.Message, StringComparison.Ordinal);
        Assert.Contains($"GET {app.Url("/")} -> 200", thrown.Message, StringComparison.Ordinal);
        Assert.Contains($"Hops requested: GET {app.Url("/bff/login")} -> ", thrown.Message, StringComparison.Ordinal);

        Dictionary<string, string> callback = Query(Assert.Single(browser.Exchanges, e => e.Url.AbsolutePath == "/signin-oidc").Url);
        string[] secrets = [callback["code"], callback["state"], .. browser.AllCookies.Select(cookie => cookie.Value).Where(v => v.Length >= 16)];

        // The code, the state and at least the session cookie: a short value such as the correlation
        // cookie's marker would match by chance.
        Assert.True(secrets.Length >= 3);
        Assert.All(secrets, secret => Assert.DoesNotContain(secret, thrown.Message, StringComparison.Ordinal));
    }

    [Fact]
    public async Task The_expired_sign_in_lands_refreshes_once_at_the_first_upstream_call_and_restores_the_lifetime()
    {
        // Mutation that turns it red: a driver that leaves the lifetime as it is makes no refresh grant; one
        // that restores the provider's default five minutes leaves the lifetime at five, not seven.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        HarnessApp app = harness.App("app1");
        TimeSpan before = TimeSpan.FromMinutes(7);
        harness.Idp.Faults.AccessTokenLifetime = before;
        using TestBrowser browser = harness.CreateBrowser();

        BrowserResponse landed = await harness.SignInWithExpiredAccessTokenAsync(browser, app, Ct);

        Assert.Equal(HttpStatusCode.OK, landed.StatusCode);
        Assert.Equal(app.Url("/"), landed.Url);
        Assert.Equal(before, harness.Idp.Faults.AccessTokenLifetime);
        Assert.Empty(harness.Idp.RefreshGrants);

        string bearer = await FragmentRequests.BearerAtEchoAsync(harness, browser, app, fragmentId: null, Ct);

        TestIdp.TokenGrant refresh = Assert.Single(harness.Idp.RefreshGrants);
        Assert.Equal((app.ClientId, true), (refresh.ClientId, refresh.Ok));
        Assert.Equal(refresh.AccessToken, bearer);
    }

    [Fact]
    public async Task An_expired_sign_in_that_fails_still_restores_the_lifetime()
    {
        // Mutation that turns it red: a driver that restores the lifetime only on success (the restore
        // after the await, not in a finally) leaves it at minus ten minutes after the sign-in throws.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        HarnessApp app = harness.App("app1");
        TimeSpan before = TimeSpan.FromMinutes(7);
        harness.Idp.Faults.AccessTokenLifetime = before;

        // The provider signs the shell's ID token with a key it never published, so the callback's token
        // validation fails and the login does not land on the shell.
        harness.Idp.Faults.SignWithUnpublishedKey = true;
        using TestBrowser browser = harness.CreateBrowser();

        await Assert.ThrowsAsync<InvalidOperationException>(() => harness.SignInWithExpiredAccessTokenAsync(browser, app, Ct));

        Assert.Equal(before, harness.Idp.Faults.AccessTokenLifetime);
        Assert.True(harness.Idp.Faults.SignWithUnpublishedKey);
    }

    private static Dictionary<string, string> Query(Uri url) =>
        url.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Select(pair => pair.Split('=', 2))
            .ToDictionary(pair => pair[0], pair => pair.Length == 2 ? Uri.UnescapeDataString(pair[1]) : "", StringComparer.Ordinal);

    /// <summary>A network that answers each scripted URL with a 302 to its next, and anything else with 200.</summary>
    private sealed class Network : HttpMessageHandler
    {
        private readonly ConcurrentDictionary<string, Uri> redirects = new(StringComparer.Ordinal);

        public void On(Uri from, Uri to) => redirects[from.GetLeftPart(UriPartial.Path)] = to;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            HttpResponseMessage response = redirects.TryGetValue(request.RequestUri!.GetLeftPart(UriPartial.Path), out Uri? to)
                ? new HttpResponseMessage(HttpStatusCode.Found) { Headers = { Location = to } }
                : new HttpResponseMessage(HttpStatusCode.OK);
            response.Content ??= new StringContent("");
            return Task.FromResult(response);
        }
    }
}
