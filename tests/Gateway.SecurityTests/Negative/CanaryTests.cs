using Gateway.TestHarness;
using Platform.Testing;

namespace Gateway.SecurityTests.Negative;

/// <summary>
/// N-16, whole: "Run the full suite with canary values for tokens, secrets, cookies, codes and
/// state, then search every log line -> No canary appears." (docs/plan/04-tests.md.)
///
/// <para><b>Why this row is a suite property and not a test.</b> Its subject is "every log line", so
/// the only honest reading covers lines this class never produced. Two things carry it: every
/// <see cref="GatewayHarness"/> enrols itself in <see cref="RunSweep.Default"/> when its start
/// succeeds, and <see cref="SuiteSweep"/>, an assembly fixture disposed after the last test class,
/// asserts that sweep's verdict over the whole run's log. The tests below are the part that can be
/// named: they send the five kinds of credential the suite plants, and assert, by asking the harness
/// and the run-wide sweep by kind and by count, that what the row names is searched for (#1696 Q4).
/// None quotes a value: a <see cref="Canary"/> prints its kind, and every check is a count.</para>
///
/// <para><b>Why the request line is the hazard.</b> <c>contracts/telemetry.md</c> -> Why query
/// strings are dropped: the callback carries the authorization code and state in the query string,
/// ADR-0007 accepts that for Phase 1, and the framework's own request log would include it — so the
/// platform replaces that log, holds the authentication loggers at Information, and keeps
/// <c>Authorization</c>, <c>Cookie</c>, <c>Set-Cookie</c>, query strings, tokens, codes, state,
/// client secrets and session keys off every line. This row is the check on all of it at once.</para>
///
/// <para>The sweep covers every enrolled harness in this test assembly, including lines produced
/// outside this class. It does not establish that unexercised login, refresh or logout paths
/// redact credentials: those operations need their own acceptance requests.</para>
/// </summary>
public sealed class CanaryTests(CanaryTests.Cell cell) : IClassFixture<CanaryTests.Cell>
{
    /// <summary>One harness for this class, and one session on it.</summary>
    public sealed class Cell : IAsyncLifetime
    {
        public GatewayHarness Harness { get; private set; } = null!;

        /// <summary>
        /// The <c>Cookie</c> header of a browser signed in to app 1, which the requests that must be
        /// served carry. The login runs here, before any test takes its count, so its own lines are never
        /// among those a test reads as its requests'
        /// (<see cref="CanaryTests.The_request_lines_of_those_requests_exist_and_carry_none_of_it"/>).
        /// </summary>
        public string Session { get; private set; } = null!;

        public async ValueTask InitializeAsync()
        {
            CancellationToken ct = TestContext.Current.CancellationToken;
            Harness = await GatewayHarness.StartAsync(ct: ct);

            using TestBrowser browser = Harness.CreateBrowser();
            await Harness.SignInAsync(browser, "app1", ct);
            Session = SignedIn.CookieHeader(browser, Harness.App("app1"));
        }

        public async ValueTask DisposeAsync() => await Harness.DisposeAsync();
    }

    private GatewayHarness Harness => cell.Harness;

    [Fact]
    public async Task Each_planted_kind_is_held_by_the_run_wide_sweep_and_none_appears_in_any_line_produced()
    {
        // Every kind the suite plants, each on the request shape where it would do real damage.
        await SendCredentialsAsync();

        // Lines are written after the pipeline returns, so wait for the last of them before asking:
        // a verdict taken first would report an absence it was too early to see.
        await Observed.SettledCountAsync(Harness, Suite.Ct);

        // Held: each of the five, once, under its own kind (#1696 Q4). Searched by count, so a kind
        // dropped from the planting fails here and not only as a quieter end-of-run verdict.
        SweepVerdict verdict = RunSweep.Default.Verdict();
        foreach (string kind in Canaries.Kinds.All)
        {
            Assert.True(
                verdict.SearchedByKind.TryGetValue(kind, out int held) && held == 1,
                $"the run-wide sweep searches for {kind} {held} times, not once");
        }

        // And found in no line any harness has rendered so far, this class's requests included.
        Assert.True(verdict.Failures.Count == 0, $"after this class sent every planted kind: {verdict}");
    }

    [Fact]
    public async Task The_request_lines_of_those_requests_exist_and_carry_none_of_it()
    {
        int before = await Observed.SettledCountAsync(Harness, Suite.Ct);

        await SendCredentialsAsync();
        await Observed.UntilAsync(
            () => Observed.RequestLines(Harness).Count > before, "the request lines of this class", Suite.Ct);
        await Observed.SettledCountAsync(Harness, Suite.Ct);

        // A search would also pass if the gateway logged nothing at all, so this names what the lines
        // must contain as well as what they must not: the requests were logged, with a status and a
        // route (CODING_STANDARDS.md -> "An assertion must be able to fail").
        IReadOnlyList<System.Text.Json.JsonElement> produced = [.. Observed.RequestLines(Harness).Skip(before)];
        Assert.NotEmpty(produced);
        foreach (System.Text.Json.JsonElement line in produced)
        {
            Assert.NotNull(Observed.Field(line, "route"));
            Assert.NotNull(Observed.Number(line, "status"));
        }

        // And the credentials are not in them: this harness's own search, with the planted five sent.
        SweepVerdict verdict = Harness.Sweep(LogReading.Rendered, [.. Canaries.Planted]);
        Assert.True(verdict.Failures.Count == 0, $"after this class's requests: {verdict}");
    }

    [Fact]
    public void Every_apps_client_secret_is_held_by_its_harnesss_search()
    {
        // The secrets are a kind this suite does not type: the harness mints one per app per run and
        // records it as it mints it. Asked of the harness rather than restated, so an app added later
        // is searched for without this file changing.
        SweepVerdict verdict = Harness.Sweep(LogReading.Rendered);

        Assert.NotEmpty(Harness.Apps);
        Assert.Equal(Harness.Apps.Count, verdict.SearchedByKind.GetValueOrDefault(CanaryKinds.AppClientSecret));
        Assert.True(verdict.Failures.Count == 0, verdict.ToString());
    }

    [Fact]
    public async Task Every_token_a_signed_in_visit_was_issued_is_held_by_its_harnesss_search()
    {
        // The real credentials of the session rows: a login and an API call through the real token
        // source, then the harness's search, which reads the provider's own record of what it issued.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Suite.Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Suite.Ct);
        Assert.Equal(System.Net.HttpStatusCode.OK, (await browser.GetAsync("/api/orders/whoami", ct: Suite.Ct)).StatusCode);
        await Observed.SettledCountAsync(harness, Suite.Ct);

        SweepVerdict verdict = harness.Sweep(LogReading.Rendered);

        Assert.NotEmpty(harness.Idp.IssuedAccessTokens);
        Assert.NotEmpty(harness.Idp.IssuedRefreshTokens);
        Assert.Equal(harness.Idp.IssuedAccessTokens.Distinct(StringComparer.Ordinal).Count(), verdict.SearchedByKind.GetValueOrDefault(CanaryKinds.AccessToken));
        Assert.Equal(harness.Idp.IssuedRefreshTokens.Distinct(StringComparer.Ordinal).Count(), verdict.SearchedByKind.GetValueOrDefault(CanaryKinds.RefreshToken));
        Assert.Equal(harness.Apps.Count, verdict.SearchedByKind.GetValueOrDefault(CanaryKinds.AppClientSecret));
        Assert.True(verdict.Failures.Count == 0, $"after a signed-in visit: {verdict}");
    }

    /// <summary>
    /// One request per kind of credential the suite plants, each sent where it would matter: the
    /// session cookie's value, a bearer token, the antiforgery header, and a code and state in a
    /// query string on the callback path and on an asset path. Some are refused and two are not, so
    /// both the refusal lines and the ordinary request lines are searched. The two that are not carry the
    /// class's session (<see cref="Cell.Session"/>), because an asset is served and an API call
    /// forwarded only in one (ADR-0008), and every answer is asserted, so the stages each comment names
    /// are the ones the credential went through.
    /// </summary>
    private async Task SendCredentialsAsync()
    {
        HarnessApp app = Harness.App("app1");
        (string, string) session = ("Cookie", cell.Session);

        (string Target, (string, string)[] Headers, int Status)[] requests =
        [
            // The session cookie, under the platform's own name, on an asset request. It names no
            // session, so the cookie handler reads it and the shell gate refuses it under auth.session.
            ("/index.html", [("Cookie", $"{SignedIn.SessionCookieName}={Canaries.Cookie}")], Contract.Error("unauthenticated").Status),

            // A bearer token and the antiforgery header on an API call that is refused, so the
            // refusal's own Warning line is searched as well as the request line.
            ("/api/echo/thing",
            [
                ("Sec-Fetch-Site", FetchMetadata.CrossSite),
                ("Authorization", $"Bearer {Canaries.Token}"),
                ("X-CSRF-TOKEN", Canaries.Csrf),
            ], Contract.Error("origin_rejected").Status),

            // The same two on an API call that is not refused, which reaches an upstream.
            ("/api/echo/thing",
            [
                ("Sec-Fetch-Site", FetchMetadata.SameOrigin),
                ("Authorization", $"Bearer {Canaries.Token}"),
                ("X-CSRF-TOKEN", Canaries.Csrf),
                session,
            ], 200),

            // A code and a state in a query string, on the callback path the contract names. No login
            // is in flight, so the callback is refused with the failure page.
            ($"/signin-oidc?code={Canaries.Code}&state={Canaries.State}", [], 400), // Not an Errors row: the callback's failure page (Errors prose), not a problem body.

            // And on an asset path, where the framework's own request log would have carried them.
            ($"/index.html?code={Canaries.Code}&state={Canaries.State}", [session], 200),

            // And on the app's root with no session, which the shell gate refuses.
            ($"/?code={Canaries.Code}&state={Canaries.State}", [], Contract.Error("unauthenticated").Status),
        ];

        foreach ((string target, (string, string)[] headers, int status) in requests)
        {
            RawResponse response = await RawHttp.SendAsync(Harness.GatewayAddress, "GET", target, app.Host, headers, Suite.Ct);
            Assert.Equal(status, response.StatusCode);
        }

        // The last one again on an unknown host, so a line with no app_id is searched too.
        RawResponse unknown = await RawHttp.SendAsync(
            Harness.GatewayAddress, "GET", $"/?code={Canaries.Code}&state={Canaries.State}",
            "nobody.spa-poc.test:8443", ct: Suite.Ct);
        Assert.Equal(Contract.Error("not_found").Status, unknown.StatusCode);
    }
}
