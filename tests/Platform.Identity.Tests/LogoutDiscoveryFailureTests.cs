using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;
using Platform.Abstractions;
using Platform.Testing;
using TestIdp;

namespace Platform.Identity.Tests;

/// <summary>
/// #1976: <c>POST /bff/logout</c> on an instance that holds no discovery document and cannot read one
/// (contracts/http-contract.md -> Fragments -> "Logout"). The session was signed in on another gateway of
/// the cell, so the one under test starts cold: it shares the first's key ring, session store and provider,
/// and its issuer's authority is an <see cref="UnreachableIssuer"/>. Measured before the change: the
/// identity model's <c>InvalidOperationException</c> left the logout, which the gateway answers <c>500</c>,
/// with the session removed, both cookies kept and no revocation line.
/// </summary>
public sealed class LogoutDiscoveryFailureTests
{
    private static readonly AppDefinition App1 = TestApps.Entry("app1", issuer: IdentityGateway.IssuerName);

    /// <summary>The provider deadline and the backchannel's timeout here, so a silent provider is given up on quickly.</summary>
    private static readonly TimeSpan Deadline = TimeSpan.FromSeconds(1);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(DiscoveryOutage.Refused, "standard")]
    [InlineData(DiscoveryOutage.Silent, "standard")]
    [InlineData(DiscoveryOutage.Failing, "standard")]
    [InlineData(DiscoveryOutage.Failing, "cognito")]
    public async Task A_logout_whose_discovery_cannot_be_read_ends_the_session_clears_both_cookies_and_answers_the_503_page(
        DiscoveryOutage way, string profile)
    {
        // The contract makes no exception for a profile, and the framework's handler reads the document
        // before it asks one where to go, so Cognito's logout, which needs no endpoint from it, ends here too.
        await using IdentityGateway first = await IdentityGateway.StartAsync([App1], issuerProfile: profile, stubProfile: false);
        IdentityGateway.Login login = await first.LoginAsync(App1);
        (string key, _) = await first.Sessions.SingleAsync();
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(way);
        CapturedLog logs = new();
        await using IdentityGateway cold = await StartColdAsync(first, issuer, logs, [App1], profile: profile);

        IdentityGateway.Answer logout = await cold.SendAsync(App1, IdentityGateway.LogoutPath, login.Jar, "POST");

        AssertAnsweredForTheOutage(logout, login.Callback.SessionCookie.Name.Value!);
        Assert.Null(await cold.Sessions.GetAsync(key, Ct));
        Assert.Empty(first.Idp.Revocations);
        CapturedLine line = Assert.Single(logs.Named<SessionEnd>("Revocation"));
        Assert.Equal(SessionRef.Of(key), line.Field("SessionRef"));
        // The backchannel's timeout and the provider's deadline are the same here, so a silent provider
        // may run out either first.
        Assert.Contains(line.Field("Outcome"), way == DiscoveryOutage.Silent ? ["unreachable", "deadline_exceeded"] : new object[] { "unreachable" });
        AssertOneWarningAndNothingSecret(first, issuer, logs, key, login.Jar.Values);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_logout_with_no_live_session_answers_the_same_page_and_clears_both_cookies(bool deadCookie)
    {
        // There is no set to revoke, so the provider's logout is all that needs the document.
        await using IdentityGateway first = await IdentityGateway.StartAsync([App1]);
        IdentityGateway.Login login = await first.LoginAsync(App1);
        (string key, _) = await first.Sessions.SingleAsync();
        await first.Sessions.RemoveAsync(key, Ct);
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(DiscoveryOutage.Failing);
        CapturedLog logs = new();
        await using IdentityGateway cold = await StartColdAsync(first, issuer, logs, [App1]);

        IdentityGateway.Answer logout = await cold.SendAsync(App1, IdentityGateway.LogoutPath, deadCookie ? login.Jar : null, "POST");

        AssertAnsweredForTheOutage(logout, login.Callback.SessionCookie.Name.Value!);
        Assert.Empty(logs.From<SessionEnd>());
        AssertOneWarningAndNothingSecret(first, issuer, logs, key, login.Jar.Values);
    }

    [Fact]
    public async Task A_logout_whose_session_another_one_ended_first_answers_the_same_page()
    {
        // The cookie handler's read finds the session and the read under its gate does not: there is a key
        // and no set, so the document has not been read when the session's end is over.
        await using IdentityGateway first = await IdentityGateway.StartAsync([App1]);
        IdentityGateway.Login login = await first.LoginAsync(App1);
        (string key, _) = await first.Sessions.SingleAsync();
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(DiscoveryOutage.Failing);
        CapturedLog logs = new();
        ScriptedReadStore reads = new(first.Sessions);
        await using IdentityGateway cold = await StartColdAsync(first, issuer, logs, [App1], sessions: new RecordingSessionStore(reads));
        reads.OnNextGet = () =>
        {
            reads.OnNextGet = () => first.Sessions.RemoveAsync(key, Ct);
            return Task.CompletedTask;
        };

        IdentityGateway.Answer logout = await cold.SendAsync(App1, IdentityGateway.LogoutPath, login.Jar, "POST");

        Assert.Null(reads.OnNextGet);
        AssertAnsweredForTheOutage(logout, login.Callback.SessionCookie.Name.Value!);
        Assert.Empty(logs.From<SessionEnd>());
        AssertOneWarningAndNothingSecret(first, issuer, logs, key, login.Jar.Values);
    }

    [Fact]
    public async Task Every_token_set_gets_its_line_and_the_outage_is_reported_only_for_a_set_that_would_have_asked_the_provider()
    {
        // Billing has left the entry, so its set has no scheme to be revoked through whatever the provider
        // does. One read serves the sets and the provider's logout alike.
        AppDefinition shell = FragmentRefreshTests.Shell;
        await using IdentityGateway first = await IdentityGateway.StartAsync([shell]);
        (Dictionary<string, string> jar, string key) = await FragmentRefreshTests.SignInAsync(first);
        AppDefinition without = FragmentChainTests.Shell(FragmentRefreshTests.Orders);
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(DiscoveryOutage.Failing);
        CapturedLog logs = new();
        await using IdentityGateway cold = await StartColdAsync(first, issuer, logs, [without]);

        IdentityGateway.Answer logout = await cold.SendAsync(without, IdentityGateway.LogoutPath, jar, "POST");

        AssertAnsweredForTheOutage(logout, CookieOptionsSetup.CookieName);
        Assert.Null(await cold.Sessions.GetAsync(key, Ct));
        Assert.Equal("unreachable", Assert.Single(logs.Named<SessionEnd>("Revocation")).Field("Outcome"));
        Assert.Equal([("orders", "unreachable"), ("billing", "no_scheme")],
            logs.Named<SessionEnd>("FragmentRevocation").Select(l => (l.Field("FragmentId"), l.Field("Outcome")))
                .OrderByDescending(l => l.Item1));
        AssertOneWarningAndNothingSecret(first, issuer, logs, key, jar.Values);

        // As many requests as a logout with no set makes, whose one read is the provider's logout's. The
        // count is compared and not stated, because the identity model asks again within one read on a 503.
        int requests = issuer.Requests;
        Assert.NotEqual(0, requests);
        await cold.SendAsync(without, IdentityGateway.LogoutPath, method: "POST");
        Assert.Equal(requests, issuer.Requests - requests);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_logout_waits_one_provider_deadline_for_discovery_and_no_more(bool liveSession)
    {
        // The contract's bound holds one ProviderDeadline for the provider. The metadata manager bounds its
        // fetch by the backchannel's timeout alone, 10 s here; only the logout's own deadline is 3 s, set once
        // the backchannel is built, so a read that waits for the backchannel takes 10 s, and a second read
        // after the revocations' takes 6 s.
        TimeSpan deadline = TimeSpan.FromSeconds(3);
        await using IdentityGateway first = await IdentityGateway.StartAsync([App1]);
        IdentityGateway.Login login = await first.LoginAsync(App1);
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(DiscoveryOutage.Silent);
        CapturedLog logs = new();
        await using IdentityGateway cold = await StartColdAsync(first, issuer, logs, [App1], TimeSpan.FromSeconds(10));
        Assert.Equal(TimeSpan.FromSeconds(10), OidcOptions(cold).Backchannel.Timeout);
        cold.Services.GetRequiredService<AccessTokenSourceOptions>().ProviderDeadline = deadline;

        long started = TimeProvider.System.GetTimestamp();
        IdentityGateway.Answer logout = await cold.SendAsync(App1, IdentityGateway.LogoutPath, liveSession ? login.Jar : null, "POST");
        TimeSpan took = TimeProvider.System.GetElapsedTime(started);

        AssertAnsweredForTheOutage(logout, login.Callback.SessionCookie.Name.Value!);
        Assert.True(took < deadline + deadline, $"the logout gave up after {took}");
        Assert.Equal(liveSession ? ["deadline_exceeded"] : [], logs.Named<SessionEnd>("Revocation").Select(l => l.Field("Outcome")));
    }

    [Fact]
    public async Task A_logout_revokes_and_leaves_through_the_provider_once_discovery_can_be_read()
    {
        // A cold instance whose document is readable is no outage, and a failed read is not remembered.
        await using IdentityGateway first = await IdentityGateway.StartAsync([App1]);
        IdentityGateway.Login login = await first.LoginAsync(App1);
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(DiscoveryOutage.Failing);
        CapturedLog logs = new();
        await using IdentityGateway cold = await StartColdAsync(first, issuer, logs, [App1], TimeSpan.FromSeconds(10));
        Assert.Equal(503, (await cold.SendAsync(App1, IdentityGateway.LogoutPath, method: "POST")).Status);

        await issuer.RecoverAsync(new Uri(first.Idp.DiscoveryUri), Ct);
        IdentityGateway.Answer logout = await cold.SendAsync(App1, IdentityGateway.LogoutPath, login.Jar, "POST");

        Assert.Equal(302, logout.Status);
        Assert.Equal(first.Idp.EndSessionEndpoint, new Uri(logout.Location).GetLeftPart(UriPartial.Path));
        Assert.Equal("revoked", Assert.Single(logs.Named<SessionEnd>("Revocation")).Field("Outcome"));
        Assert.Single(first.Idp.Revocations);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_document_with_no_end_session_endpoint_is_not_usable_for_logout_and_gets_the_same_page(bool liveSession)
    {
        // The document is read, so the set is revoked; only the provider's logout has nowhere to go. Under
        // cognito the same document is enough (LogoutTests' cognito logout, whose provider names none).
        // Mutation: drop the sign-out event's check; the handler throws and both cases fail.
        CapturedLog logs = new();
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1], s => s.AddSingleton(logs.Provider), stubProfile: false);
        gateway.Idp.EndSessionStyle = EndSessionStyle.Cognito;
        IdentityGateway.Login login = await gateway.LoginAsync(App1);
        (string key, _) = await gateway.Sessions.SingleAsync();

        IdentityGateway.Answer logout = await gateway.SendAsync(App1, IdentityGateway.LogoutPath, liveSession ? login.Jar : null, "POST");

        AssertAnsweredForTheOutage(logout, login.Callback.SessionCookie.Name.Value!);
        Assert.Equal(liveSession, await gateway.Sessions.GetAsync(key, Ct) is null);
        Assert.Equal(liveSession ? ["revoked"] : [], logs.Named<SessionEnd>("Revocation").Select(l => l.Field("Outcome")));
        CapturedLine warning = Assert.Single(logs.Named(typeof(ProviderDiscovery), "LogoutEndpointMissing"));
        Assert.Equal(IdentityGateway.IssuerName, warning.Field("Issuer"));
        Assert.DoesNotContain(gateway.Idp.BaseUrl, warning.Text, StringComparison.Ordinal);
        Assert.Empty(logs.Named(typeof(ProviderDiscovery), "LogoutUnreadable"));
    }

    [Fact]
    public async Task An_error_that_is_not_a_failed_discovery_read_is_not_reported_as_an_outage()
    {
        // The framework throws the same exception type when a scheme has nothing to read discovery with,
        // which is a fault in the gateway and not at the provider (#1974): it leaves the logout as it did.
        CapturedLog logs = new();
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1], s => s.AddSingleton(logs.Provider));
        OidcOptions(gateway).ConfigurationManager = null;

        await Assert.ThrowsAsync<InvalidOperationException>(() => gateway.SendAsync(App1, IdentityGateway.LogoutPath, method: "POST"));

        Assert.Empty(logs.Named(typeof(ProviderDiscovery), "LogoutUnreadable"));
    }

    /// <summary>The contract's answer: 503, the static failure page, <c>no-store</c>, no redirect, no rule id, both cookies expired.</summary>
    private static void AssertAnsweredForTheOutage(IdentityGateway.Answer logout, string sessionCookie)
    {
        Assert.Equal((503, "text/html; charset=utf-8", AuthenticationEvents.FailurePage), (logout.Status, logout.ContentType, logout.Body));
        Assert.Equal("no-store", logout.CacheControl);
        Assert.Equal("", logout.Location);
        Assert.Null(logout.Rule);
        Assert.True(Expired(logout.Cookies, sessionCookie));
        Assert.True(Expired(logout.Cookies, FakeCsrfTokens.CookieName));
    }

    /// <summary>One Warning names the issuer, and no line holds the discovery URL, a token, a cookie or the session key (N-16).</summary>
    private static void AssertOneWarningAndNothingSecret(
        IdentityGateway first, UnreachableIssuer issuer, CapturedLog logs, string key, IEnumerable<string> cookies)
    {
        CapturedLine warning = Assert.Single(logs.Lines, l => l.Level >= LogLevel.Warning);
        Assert.Same(warning, Assert.Single(logs.Named(typeof(ProviderDiscovery), "LogoutUnreadable")));
        Assert.Equal(IdentityGateway.IssuerName, warning.Field("Issuer"));
        Assert.Null(warning.Exception);

        string all = string.Join("\n", logs.Lines.Select(l => l.Text));
        string authority = issuer.Authority.AbsoluteUri.TrimEnd('/');
        foreach (string secret in new[] { authority, "IDX", UnreachableIssuer.Body, key }.Concat(cookies))
        {
            Assert.DoesNotContain(secret, all, StringComparison.Ordinal);
        }

        TokenSearch.AssertNoTokens(first.Idp, all);
    }

    private static bool Expired(IReadOnlyList<SetCookieHeaderValue> cookies, string name) =>
        cookies.Any(c => c.Name == name && c.Expires is { } expires && expires < DateTimeOffset.UtcNow);

    private static OpenIdConnectOptions OidcOptions(IdentityGateway gateway) =>
        gateway.Services.GetRequiredService<IOptionsMonitor<OpenIdConnectOptions>>().Get(SchemeNames.Oidc(App1.AppId));

    private static Task<IdentityGateway> StartColdAsync(
        IdentityGateway first, UnreachableIssuer issuer, CapturedLog logs, AppDefinition[] apps, TimeSpan? deadline = null, string? profile = null,
        RecordingSessionStore? sessions = null) =>
        IdentityGateway.StartAsync(apps,
            services: s =>
            {
                s.AddSingleton(logs.Provider);
                s.AddSingleton(new AccessTokenSourceOptions { ProviderDeadline = deadline ?? Deadline });
            },
            issuerProfile: profile ?? "standard", stubProfile: profile is null,
            keys: first.Keys, beside: first, sessions: sessions, authority: issuer.Authority);
}
