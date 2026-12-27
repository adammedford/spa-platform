using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Platform.Abstractions;
using Platform.Testing;
using TestIdp;

namespace Platform.Identity.Tests;

/// <summary>
/// #1974: a due refresh on an instance that holds no discovery document and cannot read one. The session
/// was signed in on another gateway of the cell, so the one under test starts cold: it shares the first's
/// key ring, session store and provider, and its issuer's authority is an <see cref="UnreachableIssuer"/>.
/// Measured before the change, in each of the three ways: the token library threw an
/// <c>InvalidOperationException</c> out of the token source, which the gateway answers <c>500</c>.
/// </summary>
public sealed class RefreshDiscoveryFailureTests
{
    private static readonly AppDefinition App1 = RefreshLeaseTests.App1;

    /// <summary>The provider deadline and the backchannel's timeout here, so a silent provider is given up on quickly.</summary>
    private static readonly TimeSpan Deadline = TimeSpan.FromSeconds(1);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(DiscoveryOutage.Refused)]
    [InlineData(DiscoveryOutage.Silent)]
    [InlineData(DiscoveryOutage.Failing)]
    public async Task A_due_refresh_whose_discovery_cannot_be_read_answers_503_keeps_the_session_and_logs_one_fixed_category(DiscoveryOutage way)
    {
        // One category whichever way the read failed, and nothing of the exception, whose message holds the
        // discovery URL (N-16). Mutations: catch the library's exception around its whole call and log its
        // message instead of reading first (3 of 3 fail); drop either catch around the read (the failed
        // read's, 2 fail; the deadline's, the silent provider fails).
        await using IdentityGateway first = await IdentityGateway.StartAsync([App1]);
        Dictionary<string, string> jar = await RefreshLeaseTests.LoginDueAsync(first);
        (string key, SessionRecord atLogin) = await first.Sessions.SingleAsync();
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(way);
        CapturedLog logs = new();
        await using IdentityGateway cold = await StartColdAsync(first, issuer, logs);

        IdentityGateway.Answer answer = await cold.SendAsync(App1, IdentityGateway.TokenPath, jar);

        Assert.Equal((503, "idp_unavailable"), (answer.Status, answer.Body));
        Assert.Empty(answer.Cookies);
        Assert.Equal(atLogin, await cold.Sessions.GetAsync(key, Ct));
        Assert.Empty(first.Idp.RefreshGrants);

        CapturedLine warning = Assert.Single(logs.Lines, l => l.Level >= LogLevel.Warning);
        Assert.Same(warning, Assert.Single(logs.Named<AccessTokenSource>("RefreshFailed")));
        Assert.Equal("discovery_unreadable", warning.Field("Error"));
        Assert.Null(warning.Exception);
        string authority = issuer.Authority.AbsoluteUri.TrimEnd('/');
        foreach (CapturedLine line in logs.Lines)
        {
            Assert.DoesNotContain(authority, line.Text, StringComparison.Ordinal);
            Assert.DoesNotContain("IDX", line.Text, StringComparison.Ordinal);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Calls_queued_behind_an_unreadable_discovery_document_share_its_failure_instead_of_asking_again(bool leased)
    {
        // T-D6 for the read before the refresh, with a refresh lease and without. The provider holds the
        // first call's read, unanswered, until the deadline, while the others queue on the session's gate.
        // Mutation: do not finish the turn as unavailable, and each call reads again in turn (2 of 2 fail).
        await using IdentityGateway first = await IdentityGateway.StartAsync([App1]);
        Dictionary<string, string> jar = await RefreshLeaseTests.LoginDueAsync(first);
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(DiscoveryOutage.Silent);
        CapturedLog logs = new();
        ScriptedLeases? leases = leased ? new(new InMemoryRefreshLeases(TimeProvider.System)) : null;
        await using IdentityGateway cold = await StartColdAsync(first, issuer, logs, TimeSpan.FromSeconds(3), leases);

        IdentityGateway.Answer[] answers = await Task.WhenAll(Enumerable.Range(0, 20)
            .Select(_ => Task.Run(() => cold.SendAsync(App1, IdentityGateway.TokenPath, jar), Ct)));

        Assert.All(answers, a => Assert.Equal((503, "idp_unavailable"), (a.Status, a.Body)));
        Assert.Equal(1, issuer.Requests);
        Assert.Single(logs.Named<AccessTokenSource>("RefreshFailed"));
        Assert.NotNull((await cold.Sessions.SingleAsync()).Record);
    }

    [Fact]
    public async Task The_same_call_answers_a_token_once_discovery_can_be_read()
    {
        // No failed read is remembered. Mutation: remember one, and the second call is 503 too (fails).
        await using IdentityGateway first = await IdentityGateway.StartAsync([App1]);
        Dictionary<string, string> jar = await RefreshLeaseTests.LoginDueAsync(first);
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(DiscoveryOutage.Failing);
        await using IdentityGateway cold = await StartColdAsync(first, issuer, new CapturedLog(), TimeSpan.FromSeconds(10));
        Assert.Equal(503, (await cold.SendAsync(App1, IdentityGateway.TokenPath, jar)).Status);

        await issuer.RecoverAsync(new Uri(first.Idp.DiscoveryUri), Ct);
        IdentityGateway.Answer answer = await cold.SendAsync(App1, IdentityGateway.TokenPath, jar);

        TokenGrant grant = Assert.Single(first.Idp.RefreshGrants);
        Assert.True(grant.Ok);
        Assert.Equal((200, grant.AccessToken), (answer.Status, answer.Body));
    }

    [Fact]
    public async Task The_discovery_read_is_given_up_on_at_the_refreshs_own_deadline()
    {
        // The lease holds one provider deadline for the provider (#332 D2), and the metadata manager bounds
        // its fetch by the backchannel's timeout alone, 10 s here. Only the refresh's deadline is 1 s, set
        // once the backchannel is built, so a read that waits for the backchannel takes 10 s. Mutation: drop WaitAsync (fails).
        await using IdentityGateway first = await IdentityGateway.StartAsync([App1]);
        Dictionary<string, string> jar = await RefreshLeaseTests.LoginDueAsync(first);
        await using UnreachableIssuer issuer = UnreachableIssuer.Start(DiscoveryOutage.Silent);
        CapturedLog logs = new();
        await using IdentityGateway cold = await StartColdAsync(first, issuer, logs, TimeSpan.FromSeconds(10));
        Assert.Equal(TimeSpan.FromSeconds(10), OidcOptions(cold).Backchannel.Timeout);
        cold.Services.GetRequiredService<AccessTokenSourceOptions>().ProviderDeadline = Deadline;

        long started = TimeProvider.System.GetTimestamp();
        IdentityGateway.Answer answer = await cold.SendAsync(App1, IdentityGateway.TokenPath, jar);
        TimeSpan took = TimeProvider.System.GetElapsedTime(started);

        Assert.Equal((503, "idp_unavailable"), (answer.Status, answer.Body));
        Assert.True(took < TimeSpan.FromSeconds(5), $"the call gave up after {took}");
        Assert.Equal("discovery_unreadable", Assert.Single(logs.Named<AccessTokenSource>("RefreshFailed")).Field("Error"));
    }

    [Fact]
    public async Task An_error_that_is_not_a_failed_discovery_read_is_not_reported_as_an_outage()
    {
        // The library throws the same exception type when a scheme has nothing to read discovery with, which
        // is a fault in the gateway and not at the provider: it leaves the source as it did.
        // Mutation: answer a scheme with no metadata manager as an unreadable document (fails).
        CapturedLog logs = new();
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1], s => s.AddSingleton(logs.Provider));
        Dictionary<string, string> jar = await RefreshLeaseTests.LoginDueAsync(gateway);
        OidcOptions(gateway).ConfigurationManager = null;

        await Assert.ThrowsAsync<InvalidOperationException>(() => gateway.SendAsync(App1, IdentityGateway.TokenPath, jar));

        Assert.Empty(logs.Named<AccessTokenSource>("RefreshFailed"));
    }

    private static OpenIdConnectOptions OidcOptions(IdentityGateway gateway) =>
        gateway.Services.GetRequiredService<IOptionsMonitor<OpenIdConnectOptions>>().Get(SchemeNames.Oidc(App1.AppId));

    private static Task<IdentityGateway> StartColdAsync(IdentityGateway first, UnreachableIssuer issuer, CapturedLog logs, TimeSpan? deadline = null, ScriptedLeases? leases = null) =>
        IdentityGateway.StartAsync([App1],
            services: s =>
            {
                s.AddSingleton(logs.Provider);
                s.AddSingleton(new AccessTokenSourceOptions { ProviderDeadline = deadline ?? Deadline });
            },
            keys: first.Keys, beside: first, leases: leases, authority: issuer.Authority);
}
