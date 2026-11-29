using System.Net;
using Microsoft.AspNetCore.Authentication;
using Platform.Abstractions;
using Platform.Testing;
using TestIdp;

namespace Platform.Identity.Tests;

/// <summary>
/// Task 3.7's profiles at logout, through the services <c>AddPlatformIdentity</c> registers and the test
/// identity provider, through <c>POST /bff/logout</c> (task 3.9); what is under test is where each
/// profile then sends the browser.
/// </summary>
public sealed class LogoutTests
{
    private static readonly AppDefinition App1 = TestApps.Entry("app1", issuer: IdentityGateway.IssuerName);

    [Fact]
    public async Task Standard_logout_removes_the_session_and_returns_through_the_end_session_endpoint_to_the_root()
    {
        // R-C6: the provider's end-session endpoint from discovery, with id_token_hint and state, then
        // back through the signed-out callback to /.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1], stubProfile: false);
        IdentityGateway.Login login = await gateway.LoginAsync(App1);
        (string key, _) = await gateway.Sessions.SingleAsync();

        IdentityGateway.Answer logout = await gateway.SendAsync(App1, IdentityGateway.LogoutPath, login.Jar, "POST");

        Assert.Equal(302, logout.Status);
        Assert.Null(await gateway.Sessions.GetAsync(key, TestContext.Current.CancellationToken));
        Assert.Equal(gateway.Idp.EndSessionEndpoint, new Uri(logout.Location).GetLeftPart(UriPartial.Path));
        IReadOnlyDictionary<string, string> sent = logout.RedirectQuery;
        Assert.False(string.IsNullOrEmpty(sent.GetValueOrDefault("id_token_hint")));
        Assert.False(string.IsNullOrEmpty(sent.GetValueOrDefault("state")));
        Assert.Equal($"https://{App1.Host}/signout-callback-oidc", sent.GetValueOrDefault("post_logout_redirect_uri"));

        Uri back = await FollowAsync(logout.Location);
        Logout recorded = Assert.Single(gateway.Idp.Logouts);
        Assert.Equal(EndSessionStyle.Standard, recorded.Style);
        Assert.Equal(App1.OAuth.ClientId, recorded.ClientId);
        Assert.True(recorded.Ok);

        IdentityGateway.Answer landed = await gateway.SendAsync(App1, back.PathAndQuery);
        Assert.Equal(302, landed.Status);
        Assert.Equal("/", landed.Location);
    }

    [Fact]
    public async Task Standard_logout_after_a_refresh_with_no_id_token_sends_the_logins_id_token_as_the_hint()
    {
        // T-B13's regression (#1488 Q4): a refresh answer that carries no ID token leaves the stored one,
        // so logout still sends the login's ID token as id_token_hint, and with a hint the request stays
        // as R-C6 builds it, with no client_id. TestIdp records no issued ID tokens, so the expected hint
        // is read from the session record before the refresh. Mutation: let ShellSet.Apply write the
        // answer's absent ID token as an empty one; the hint goes missing and this fails.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1], stubProfile: false);
        gateway.Idp.Faults.AccessTokenLifetime = TimeSpan.FromSeconds(30);
        gateway.Idp.Faults.IdTokenOnRefresh = false;
        IdentityGateway.Login login = await gateway.LoginAsync(App1);
        (string key, _) = await gateway.Sessions.SingleAsync();
        string loginIdToken = IdTokenOf((await gateway.Sessions.GetAsync(key, TestContext.Current.CancellationToken))!);

        IdentityGateway.Answer token = await gateway.SendAsync(App1, IdentityGateway.TokenPath, login.Jar, headers: IdentityGateway.Fetch);
        Assert.Equal(200, token.Status);
        Assert.True(Assert.Single(gateway.Idp.RefreshGrants).Ok);

        IdentityGateway.Answer logout = await gateway.SendAsync(App1, IdentityGateway.LogoutPath, login.Jar, "POST");

        Assert.Equal(302, logout.Status);
        IReadOnlyDictionary<string, string> sent = logout.RedirectQuery;
        Assert.Equal(loginIdToken, sent.GetValueOrDefault("id_token_hint"));
        Assert.False(sent.ContainsKey("client_id"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Standard_logout_with_no_session_or_one_already_ended_sends_client_id_and_no_hint(bool endedSessionCookie)
    {
        // contracts/identity-provider-contract.md -> "Logout under standard" (#1519): with no gateway
        // session, or one that has already ended, there is no ID token to send, so the request names the
        // client by client_id beside post_logout_redirect_uri (RP-Initiated Logout 1.0 section 2). TestIdp
        // accepts a hint-less, client-less request by matching the URI against every client, so only the
        // query and the recorded client id tell the two apart. The first logout of the ended case is not
        // followed to the provider, so the provider records only the one under test. Mutation: drop the
        // standard profile's client_id line; client_id is missing, the recorded client id is null, and both
        // cases fail.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1], stubProfile: false);
        Dictionary<string, string>? jar = null;
        if (endedSessionCookie)
        {
            IdentityGateway.Login login = await gateway.LoginAsync(App1);
            jar = login.Jar;
            await gateway.SendAsync(App1, IdentityGateway.LogoutPath, jar, "POST");
        }

        IdentityGateway.Answer logout = await gateway.SendAsync(App1, IdentityGateway.LogoutPath, jar, "POST");

        Assert.Equal(302, logout.Status);
        Assert.Equal(gateway.Idp.EndSessionEndpoint, new Uri(logout.Location).GetLeftPart(UriPartial.Path));
        IReadOnlyDictionary<string, string> sent = logout.RedirectQuery;
        Assert.False(sent.ContainsKey("id_token_hint"));
        Assert.Equal(App1.OAuth.ClientId, sent.GetValueOrDefault("client_id"));
        Assert.Equal($"https://{App1.Host}/signout-callback-oidc", sent.GetValueOrDefault("post_logout_redirect_uri"));

        await FollowAsync(logout.Location);
        Logout recorded = Assert.Single(gateway.Idp.Logouts);
        Assert.Equal(App1.OAuth.ClientId, recorded.ClientId);
        Assert.True(recorded.Ok);
    }

    [Fact]
    public async Task Cognito_logout_removes_the_session_and_lands_on_the_root_by_client_id_and_logout_uri()
    {
        // The cognito profile: the logout endpoint on the issuer's browser origin, with client_id and
        // logout_uri, landing on / rather than on the signed-out callback (R-C7). The provider here
        // advertises no end_session_endpoint, so nothing of this comes from discovery.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1], issuerProfile: "cognito", stubProfile: false);
        gateway.Idp.EndSessionStyle = EndSessionStyle.Cognito;
        IdentityGateway.Login login = await gateway.LoginAsync(App1);
        (string key, _) = await gateway.Sessions.SingleAsync();

        IdentityGateway.Answer logout = await gateway.SendAsync(App1, IdentityGateway.LogoutPath, login.Jar, "POST");

        Assert.Equal(302, logout.Status);
        Assert.Null(await gateway.Sessions.GetAsync(key, TestContext.Current.CancellationToken));
        Assert.Equal(gateway.Idp.CognitoLogoutEndpoint, new Uri(logout.Location).GetLeftPart(UriPartial.Path));
        Assert.Equal(
            new Dictionary<string, string>
            {
                ["client_id"] = App1.OAuth.ClientId,
                ["logout_uri"] = $"https://{App1.Host}/",
            },
            logout.RedirectQuery);

        Uri back = await FollowAsync(logout.Location);
        Assert.Equal($"https://{App1.Host}/", back.ToString());
        Logout recorded = Assert.Single(gateway.Idp.Logouts);
        Assert.Equal(EndSessionStyle.Cognito, recorded.Style);
        Assert.Equal(App1.OAuth.ClientId, recorded.ClientId);
        Assert.True(recorded.Ok);
    }

    [Fact]
    public async Task The_signed_out_callback_without_state_answers_200_with_an_empty_body()
    {
        // R-C7: what Cognito's logout would land on if it returned to the callback, since it sends no
        // state back. The handler answers an empty page, which is why the cognito profile lands on /.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1], issuerProfile: "cognito", stubProfile: false);

        IdentityGateway.Answer landed = await gateway.SendAsync(App1, "/signout-callback-oidc");

        Assert.Equal(200, landed.Status);
        Assert.Equal("", landed.Location);
        Assert.Equal("", landed.Body);
    }

    [Fact]
    public async Task The_issuers_profile_sends_the_browser_to_logout_for_the_app_and_the_issuer()
    {
        // ADR-0011: the profile, chosen by the issuer, owns the redirect to the provider's logout.
        await using IdentityGateway gateway = await IdentityGateway.StartAsync([App1]);
        gateway.Profile.OnSignOutRedirect = context =>
        {
            context.Response.Redirect("https://logout.example.test/bye");
            context.HandleResponse();
            return Task.CompletedTask;
        };
        IdentityGateway.Login login = await gateway.LoginAsync(App1);

        IdentityGateway.Answer logout = await gateway.SendAsync(App1, IdentityGateway.LogoutPath, login.Jar, "POST");

        Assert.Equal("https://logout.example.test/bye", logout.Location);
        (AppDefinition app, IssuerDefinition issuer) = Assert.Single(gateway.Profile.SignOutRedirects);
        Assert.Equal("app1", app.AppId);
        Assert.Equal(new IssuerDefinition(gateway.Idp.BaseUrl, "standard", new Uri(gateway.Idp.BaseUrl)), issuer);
    }

    /// <summary>The ID token the session record's ticket holds.</summary>
    private static string IdTokenOf(SessionRecord record)
    {
        string? idToken = TicketSerializer.Default.Deserialize(record.Ticket.ToArray())?.Properties.GetTokenValue("id_token");
        Assert.False(string.IsNullOrEmpty(idToken));
        return idToken;
    }

    /// <summary>The provider's answer to the browser: where it redirected.</summary>
    private static async Task<Uri> FollowAsync(string location)
    {
        using HttpClient browser = new(new HttpClientHandler { AllowAutoRedirect = false, CheckCertificateRevocationList = true });
        using HttpResponseMessage answer = await browser.GetAsync(new Uri(location), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Redirect, answer.StatusCode);
        return answer.Headers.Location!;
    }
}
