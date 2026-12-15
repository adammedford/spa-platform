using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using Gateway.TestHarness;
using Microsoft.AspNetCore.WebUtilities;

namespace Gateway.IntegrationTests.Harness;

/// <summary>
/// The harness records what the gateway reads, stores and sends (#1696, ticket 1b #1723): every client
/// secret the gateway reads, the session keys and the tokens of each ticket its session store is given,
/// and the cookies, codes, states, continuations and ID token hints on the responses that cross the
/// harness's load-balancer transport. Each case asks by kind or by count, or plants a line holding a
/// value and reads the verdict's failure, which names the kind; none quotes a value. A planted line goes
/// to a fresh <see cref="RunSweep"/>, so the run's own verdict is untouched.
/// </summary>
public sealed class HarnessRecorderTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly RequestOptions Manual = new() { Redirect = RedirectMode.Manual };

    /// <summary>A fresh sweep over the harness and one planted line holding <paramref name="value"/>.</summary>
    private static SweepVerdict FoundIn(GatewayHarness harness, string value)
    {
        RunSweep sweep = new();
        sweep.Enrol(harness);
        sweep.Enrol(new PlantedSource("a planted line", ["leaked " + value], ["leaked " + value], []));
        return sweep.Verdict();
    }

    private static bool Names(SweepVerdict verdict, string kind) =>
        verdict.Failures.Any(failure => failure.Contains(kind + " appears", StringComparison.Ordinal));

    private static bool NamesAny(SweepVerdict verdict) =>
        verdict.Failures.Any(failure => failure.Contains(" appears in the ", StringComparison.Ordinal));

    /// <summary>
    /// How many values the harness recorded under <paramref name="kind"/>, before the search folds a value
    /// recorded under two kinds into its first: an ID token hint is the ID token the session store already
    /// recorded, so only this count shows the transport saw it.
    /// </summary>
    private static int Recorded(GatewayHarness harness, string kind) =>
        harness.SweepSource.Values.Count(canary => canary.Kind == kind);

    /// <summary>
    /// Replaces app 1's client by hand, as the registry-change tests' fifth rotation does: a client at the
    /// provider, its secret put where the gateway reads it without the harness's secret step, and a
    /// registry revision naming both. Then signs a browser in under it, so the gateway has read the secret.
    /// </summary>
    private static async Task<string> ReplaceClientByHandAsync(GatewayHarness harness, bool throughParameterStore)
    {
        HarnessApp app = harness.App("app1");
        string clientId = GatewayHarness.ClientIdFor("app1") + "-by-hand";
        string secret = "test-set-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        string name = "/spa-platform/harness/apps/app1/by-hand";
        string secretRef;
        if (throughParameterStore)
        {
            long version = harness.SecretParameters!.Put(name, secret);
            secretRef = "ssm:" + name + ":" + version.ToString(CultureInfo.InvariantCulture);
        }
        else
        {
            secretRef = "ssm:" + name + ":1";
            harness.Secrets[secretRef] = secret;
        }

        harness.Idp.AddClient(clientId, secret, app.Url("/signin-oidc").ToString(), [app.Url("/signout-callback-oidc").ToString(), app.Url("/").ToString()]);
        Assert.Equal(Platform.Registry.RefreshOutcome.Swapped, await harness.UpdateRegistryAsync(next =>
        {
            System.Text.Json.Nodes.JsonObject entry = next["apps"]!.AsArray().OfType<System.Text.Json.Nodes.JsonObject>()
                .Single(e => e["appId"]?.GetValue<string>() == "app1");
            entry["oauth"]!["clientId"] = clientId;
            entry["oauth"]!["clientSecretRef"] = secretRef;
        }, Ct));

        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, app, Ct);
        return secret;
    }

    [Fact]
    public async Task A_secret_a_test_set_through_the_secret_table_is_on_the_list_under_its_own_kind()
    {
        // Mutation that turns it red: a secret-source recorder that records nothing.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);

        string secret = await ReplaceClientByHandAsync(harness, throughParameterStore: false);

        Assert.True(Names(FoundIn(harness, secret), CanaryKinds.TestSetClientSecret), "the secret a test set is searched for under its kind");
        Assert.Equal(1, harness.Sweep(LogReading.Rendered).SearchedByKind[CanaryKinds.TestSetClientSecret]);
    }

    [Fact]
    public async Task A_secret_a_test_put_in_the_parameter_store_is_on_the_list_under_its_own_kind()
    {
        // Mutation that turns it red: a parameter-store double that records nothing at a put.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(new GatewayHarnessOptions { SecretsThroughParameterStore = true }, Ct);

        string secret = await ReplaceClientByHandAsync(harness, throughParameterStore: true);

        Assert.True(Names(FoundIn(harness, secret), CanaryKinds.TestSetClientSecret), "the secret a test put is searched for under its kind");
        Assert.Equal(1, harness.Sweep(LogReading.Rendered).SearchedByKind[CanaryKinds.TestSetClientSecret]);
    }

    [Fact]
    public async Task A_secret_the_harness_minted_keeps_its_own_kind_when_the_gateway_reads_it()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);

        Assert.True(Names(FoundIn(harness, harness.App("app1").ClientSecret), CanaryKinds.AppClientSecret), "a minted secret is named by its minted kind");
        Assert.Equal(0, Recorded(harness, CanaryKinds.TestSetClientSecret));
    }

    [Fact]
    public async Task A_session_key_and_an_ID_token_are_on_the_list_after_a_sign_in_on_the_frameworks_default_key_ring()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        Assert.Null(harness.SessionStore);
        using TestBrowser browser = harness.CreateBrowser();

        await harness.SignInAsync(browser, "app1", Ct);

        SweepVerdict verdict = harness.Sweep(LogReading.Rendered);
        Assert.Equal(1, verdict.SearchedByKind.GetValueOrDefault(CanaryKinds.SessionKey));
        Assert.Equal(1, verdict.SearchedByKind.GetValueOrDefault(CanaryKinds.IdToken));
    }

    [Fact]
    public async Task A_session_key_and_an_ID_token_are_on_the_list_after_a_sign_in_on_a_key_ring()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(
            new GatewayHarnessOptions { KeyRing = KeyRingSharing.OneParameterStore }, Ct);
        using TestBrowser browser = harness.CreateBrowser();

        await harness.SignInAsync(browser, "app1", Ct);

        string key = Assert.Single(harness.SessionStore!.Created);
        SessionRecordTokens tokens = await SessionRecordTokens.ReadAsync(harness, key);
        Assert.True(Names(FoundIn(harness, key), CanaryKinds.SessionKey), "the session key is searched for under its kind");
        Assert.True(Names(FoundIn(harness, tokens.IdToken), CanaryKinds.IdToken), "the ID token is searched for under its kind");
        Assert.Equal(1, harness.Sweep(LogReading.Rendered).SearchedByKind.GetValueOrDefault(CanaryKinds.IdToken));
    }

    [Fact]
    public async Task An_ID_token_is_still_on_the_list_after_the_logout_that_removed_its_record()
    {
        // Mutation that turns it red: a session-store recorder that skips the id_token item.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(
            new GatewayHarnessOptions { KeyRing = KeyRingSharing.OneParameterStore }, Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);
        string key = Assert.Single(harness.SessionStore!.Created);
        string idToken = (await SessionRecordTokens.ReadAsync(harness, key)).IdToken;

        BrowserResponse logout = await browser.SubmitFormAsync("/bff/logout", options: Manual, ct: Ct);

        Assert.Equal(HttpStatusCode.Redirect, logout.StatusCode);
        Assert.Null(await harness.SessionStore.GetAsync(key, Ct));
        Assert.True(Names(FoundIn(harness, idToken), CanaryKinds.IdToken), "the ID token of a removed record is searched for under its kind");
    }

    [Fact]
    public async Task A_code_and_a_state_the_browser_was_redirected_with_and_the_cookies_it_was_set_are_on_the_list()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        HarnessApp app = harness.App("app1");
        using TestBrowser browser = harness.CreateBrowser();

        BrowserResponse landed = await harness.SignInAsync(browser, "app1", Ct);
        await browser.GetAsync("/bff/session", ct: Ct);

        Uri callback = Assert.Single(landed.RedirectedFrom, url => url.AbsolutePath == "/signin-oidc");
        Dictionary<string, Microsoft.Extensions.Primitives.StringValues> query = QueryHelpers.ParseQuery(callback.Query);
        Assert.True(Names(FoundIn(harness, query["code"].ToString()), CanaryKinds.AuthorizationCode), "the code is searched for under its kind");
        Assert.True(Names(FoundIn(harness, query["state"].ToString()), CanaryKinds.State), "the state is searched for under its kind");

        System.Net.CookieCollection jar = browser.Cookies.GetCookies(app.Origin);
        Assert.True(Names(FoundIn(harness, jar[Contract.PlatformCookie("-session")]!.Value), CanaryKinds.SessionCookie), "the session cookie is searched for under its kind");
        Assert.True(Names(FoundIn(harness, jar[Contract.PlatformCookie("-csrf")]!.Value), CanaryKinds.AntiforgeryCookie), "the antiforgery cookie is searched for under its kind");

        // The correlation and nonce cookies' identifiers are in their names, as the login's response set them.
        string[] setNames = [.. browser.Exchanges.SelectMany(exchange => exchange.SetCookies)
            .Select(line => line.Split('=', 2)[0])
            .Distinct(StringComparer.Ordinal)];
        string Suffix(string contractName)
        {
            string prefix = Contract.PlatformCookie(contractName).TrimEnd('*');
            return setNames.Single(name => name.StartsWith(prefix, StringComparison.Ordinal))[prefix.Length..];
        }

        Assert.True(Names(FoundIn(harness, Suffix("corr.*")), CanaryKinds.CorrelationCookieSuffix), "the correlation cookie's name suffix is searched for under its kind");
        Assert.True(Names(FoundIn(harness, Suffix("nonce.*")), CanaryKinds.NonceCookieSuffix), "the nonce cookie's name suffix is searched for under its kind");
    }

    [Fact]
    public async Task A_continuation_a_fragment_chain_redirected_the_browser_with_is_on_the_list()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(GatewayHarnessOptions.Shell(2), Ct);
        using TestBrowser browser = harness.CreateBrowser();

        BrowserResponse landed = await FragmentRequests.LoginAsync(browser, harness.App("shell"), "/", Ct);

        string[] continuations = [.. landed.RedirectedFrom
            .Select(url => QueryHelpers.ParseQuery(url.Query))
            .Where(query => query.ContainsKey("c"))
            .Select(query => query["c"].ToString())];
        Assert.NotEmpty(continuations);
        Assert.All(continuations, c => Assert.True(Names(FoundIn(harness, c), CanaryKinds.Continuation), "each continuation is searched for under its kind"));
    }

    [Fact]
    public async Task A_logout_redirects_ID_token_hint_is_recorded_under_its_kind()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);
        Assert.Equal(0, Recorded(harness, CanaryKinds.IdTokenHint));

        BrowserResponse logout = await browser.SubmitFormAsync("/bff/logout", options: Manual, ct: Ct);

        Assert.True(QueryHelpers.ParseQuery(new Uri(logout.Header("Location")!).Query).ContainsKey("id_token_hint"), "the logout redirect carries a hint");
        Assert.Equal(1, Recorded(harness, CanaryKinds.IdTokenHint));
    }

    [Fact]
    public async Task A_value_a_test_sent_in_a_request_is_not_on_the_list_even_when_the_gateway_hands_it_back()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        HarnessApp app = harness.App("app1");
        using TestBrowser browser = harness.CreateBrowser();
        static string Sent(string what) => "sent-" + what + "-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        string code = Sent("code"), state = Sent("state"), c = Sent("c"), cookie = Sent("cookie");

        // A navigation to a page whose query names a code, a state and a continuation, with a cookie: the
        // gateway sends the browser to sign in and then back to the page the test asked for.
        browser.Cookies.Add(app.Origin, new System.Net.Cookie("chosen-by-test", cookie));
        BrowserResponse landed = await browser.NavigateAsync(app.Url($"/page?code={code}&state={state}&c={c}"), ct: Ct);

        Assert.Equal(HttpStatusCode.OK, landed.StatusCode);
        Assert.Contains(landed.RedirectedFrom, url => url.AbsolutePath == "/signin-oidc");
        Assert.Equal(code, QueryHelpers.ParseQuery(landed.Url.Query)["code"].ToString());
        Assert.All([code, state, c, cookie], value => Assert.False(NamesAny(FoundIn(harness, value)), "a value the test sent is not searched for"));
    }

    [Fact]
    public async Task A_transport_built_through_a_public_constructor_records_nothing()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        using TestBrowser browser = new(new LoadBalancerTransport(harness.GatewayAddress));

        BrowserResponse landed = await harness.SignInAsync(browser, "app1", Ct);
        await browser.GetAsync("/bff/session", ct: Ct);

        Assert.Contains(landed.RedirectedFrom, url => QueryHelpers.ParseQuery(url.Query).ContainsKey("code"));
        string[] transportKinds =
        [
            CanaryKinds.SessionCookie, CanaryKinds.AntiforgeryCookie, CanaryKinds.OtherCookie, CanaryKinds.CorrelationCookieSuffix,
            CanaryKinds.NonceCookieSuffix, CanaryKinds.AuthorizationCode, CanaryKinds.State, CanaryKinds.Continuation, CanaryKinds.IdTokenHint,
        ];
        Assert.All(transportKinds, kind => Assert.Equal(0, Recorded(harness, kind)));
    }

    /// <summary>The shell's tokens in a session record, read by the key the store handed out; never printed.</summary>
    private sealed record SessionRecordTokens(string IdToken)
    {
        public static async Task<SessionRecordTokens> ReadAsync(GatewayHarness harness, string key)
        {
            Platform.Abstractions.SessionRecord record = (await harness.SessionStore!.GetAsync(key, Ct))!;
            string? idToken = Fragments.Records.ShellToken(record, "id_token");
            Assert.False(string.IsNullOrEmpty(idToken), "the record holds an ID token");
            return new(idToken!);
        }

        public override string ToString() => "the session record's tokens";
    }
}
