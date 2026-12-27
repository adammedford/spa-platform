using System.Globalization;
using System.Net;
using Gateway.TestHarness;
using Microsoft.Extensions.Logging;
using Platform.Abstractions;
using Platform.Testing;
using TestIdp;

namespace Gateway.IntegrationTests.Fragments;

/// <summary>
/// F-50 (#1605; the behaviour #1763 built, contracts/http-contract.md -> Fragments -> "Sign-in",
/// contracts/telemetry.md -> Orphaned fragment grant line), composed: a fragment callback whose merge finds
/// the session gone revokes the refresh token it obtained. Two gateway hosts over one store
/// (<see cref="TwoHostShell"/>): B handles orders' callback, and in the hook before B's versioned replace,
/// after the provider redeemed the code, A's logout removes the record, so B's merge ends <c>missing</c>.
/// Workstream 3 proved the same at its seam (tests/Platform.Identity.Tests/OrphanedFragmentGrantTests.cs).
/// </summary>
public sealed class OrphanedFragmentGrantTests
{
    /// <summary>The contracted row's event name (#1697 Q10); its line is selected by this and never by wording.</summary>
    private const string OrphanEvent = "orphaned_fragment_grant";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// For a chain hop and for a fragment login: the grant is revoked once at TestIdp, by orders' own client
    /// in the profile's credential style, and is refused when redeemed afterwards; one orphaned fragment
    /// grant line reads <c>revoked</c>; and the callback answers 302 to its <c>returnUrl</c>.
    /// </summary>
    [Theory]
    [InlineData("chain", "standard", ClientAuth.Post)]
    [InlineData("chain", "cognito", ClientAuth.Basic)]
    [InlineData("fallback", "standard", ClientAuth.Post)]
    [InlineData("fallback", "cognito", ClientAuth.Basic)]
    public async Task A_fragment_callback_whose_merge_finds_the_session_gone_revokes_the_grant_it_obtained(string hop, string profile, ClientAuth style)
    {
        // Mutations in FragmentEvents that turn all four rows red: dropping the RevokeOrphanAsync call;
        // revoking through the shell's scheme; the orphan line naming the session key or the refresh token.
        await using TwoHostShell cell = await TwoHostShell.StartAsync(Ct, profile: profile);
        using Callback callback = await Callback.ReadyAsync(cell, hop);
        BrowserResponse? logout = null;
        int before = cell.B.SessionStore!.Replaces;
        cell.B.SessionStore.BeforeReplace = async attempt =>
        {
            if (attempt == before + 1)
            {
                logout = await callback.OnA.SubmitFormAsync("/bff/logout", options: Steps.Manual, ct: Ct);
            }
        };

        (BrowserResponse answer, TokenGrant grant) = await callback.SendAsync();

        Assert.Equal(HttpStatusCode.Redirect, logout?.StatusCode);
        Assert.True(await cell.Harness.SessionStore!.GetAsync(callback.Key, Ct) is null, "the session's record is still there.");
        // The path alone: a chain step's query is its continuation, which a failure would print (N-16).
        Assert.Equal((HttpStatusCode.Redirect, callback.ReturnUrl), (answer.StatusCode, Steps.Next(answer)?.AbsolutePath));

        // One revocation of the grant. The fallback's logout also revokes the orders set it found, by the same client.
        Revocation revoked = Assert.Single(cell.Harness.Idp.Revocations, r => r.Token == grant.RefreshTokenIssued);
        Assert.Equal((cell.Orders.ClientId, style), (revoked.ClientId, revoked.Auth));
        Assert.True(revoked is { Known: true, Revoked: > 0 }, revoked.ToString());
        Assert.Equal(hop == "chain" ? 1 : 2, cell.Harness.Idp.Revocations.Count(r => r.ClientId == cell.Orders.ClientId));
        Assert.Equal("invalid_grant", await RedeemAsync(cell, grant));

        // The search runs before any assertion reads a line, so a line a later assertion prints has passed it.
        NoKeyOrRefreshTokenIsLogged(cell, hop);
        CapturedLine line = Assert.Single(OrphanLines(cell));
        Assert.Equal(
            ("shell", "orders", SessionRef.Of(callback.Key), "revoked"),
            (Field(line, "AppId"), Field(line, "FragmentId"), Field(line, "SessionRef"), Field(line, "Outcome")));
        Assert.Equal((hop, "missing", "1"), LastWrite(cell));
    }

    /// <summary>
    /// The control: every one of the merge's replaces loses to another writer while the session lives, so the
    /// merge ends <c>exhausted</c>. Nothing is revoked, the dropped grant is still redeemable, no orphaned
    /// fragment grant line is written, and the hop continues: the chain to its next step, the fragment login
    /// to <c>returnUrl</c>.
    /// </summary>
    [Theory]
    [InlineData("chain")]
    [InlineData("fallback")]
    public async Task A_fragment_callback_whose_merge_is_exhausted_revokes_nothing(string hop)
    {
        // Mutation that turns both rows red: FragmentEvents.WriteAsync revoking on Exhausted as on Missing.
        // The absent line is selected as the test above selects the line it finds.
        await using TwoHostShell cell = await TwoHostShell.StartAsync(Ct);
        using Callback callback = await Callback.ReadyAsync(cell, hop);
        cell.B.SessionStore!.BeforeReplace = _ => Records.BumpAsync(cell.Harness.SessionStore!, callback.Key, Ct);

        (BrowserResponse answer, TokenGrant grant) = await callback.SendAsync();

        Assert.Equal(
            (HttpStatusCode.Redirect, hop == "chain" ? "/bff/chain" : callback.ReturnUrl),
            (answer.StatusCode, Steps.Next(answer)?.AbsolutePath));
        Assert.True(await cell.Harness.SessionStore!.GetAsync(callback.Key, Ct) is not null, "the session's record is gone.");
        Assert.Empty(cell.Harness.Idp.Revocations);
        Assert.Equal("ok", await RedeemAsync(cell, grant));

        NoKeyOrRefreshTokenIsLogged(cell, hop);
        Assert.Empty(OrphanLines(cell));
        Assert.Equal((hop, "exhausted", "3"), LastWrite(cell));
    }

    /// <summary>
    /// Presents the callback's refresh token at TestIdp's token endpoint as orders' client, and returns the
    /// provider's outcome: <c>ok</c>, or the error it refused with.
    /// </summary>
    private static async Task<string> RedeemAsync(TwoHostShell cell, TokenGrant grant)
    {
        using HttpClient client = new(new SocketsHttpHandler { UseProxy = false });
        using FormUrlEncodedContent form = new(new Dictionary<string, string>
        {
            ["grant_type"] = "refresh_token",
            ["refresh_token"] = grant.RefreshTokenIssued!,
            ["client_id"] = cell.Orders.ClientId,
            ["client_secret"] = cell.Orders.ClientSecret,
        });
        using HttpResponseMessage response = await client.PostAsync(cell.Harness.Idp.TokenEndpoint, form, Ct);
        return Assert.Single(cell.Harness.Idp.RefreshGrants, g => g.RefreshTokenUsed == grant.RefreshTokenIssued).Outcome;
    }

    /// <summary>
    /// Neither host's log, one capture for both, holds a session key or a refresh token the provider issued,
    /// rendered or as the record's text: the harness's own search, whose failure names a kind and an offset
    /// and never the value (#1696 user story 15). It asserts the kinds and counts it relied on, so it fails
    /// when the harness stops recording one (#1696 Q4).
    /// </summary>
    private static void NoKeyOrRefreshTokenIsLogged(TwoHostShell cell, string hop)
    {
        SweepVerdict verdict = cell.Harness.Sweep(LogReading.RenderedAndText);
        Assert.True(verdict.Failures.Count == 0, verdict.ToString());

        // The chain's row signs in a second time. Each sign-in issues the shell's token and orders', and the
        // fallback's issues orders' again.
        (int sessions, int tokens) = hop == "chain" ? (2, 4) : (1, 3);
        int sessionKeys = verdict.SearchedByKind.GetValueOrDefault(CanaryKinds.SessionKey);
        int refreshTokens = verdict.SearchedByKind.GetValueOrDefault(CanaryKinds.RefreshToken);
        Assert.True(sessionKeys >= sessions, $"{sessionKeys} session keys searched, fewer than {sessions}.");
        Assert.True(refreshTokens >= tokens, $"{refreshTokens} refresh tokens searched, fewer than {tokens}.");
    }

    private static CapturedLine[] OrphanLines(TwoHostShell cell) =>
        [.. cell.Harness.Log.Lines.Where(line => line.EventId.Name == OrphanEvent)];

    /// <summary>The newest fragment sign-in write's writer, outcome and count of versioned replaces.</summary>
    private static (string? Writer, string? Outcome, string? Attempts) LastWrite(TwoHostShell cell)
    {
        CapturedLine write = cell.Harness.Log.Lines.Last(line => line.EventId.Name == "FragmentWrite");
        return (Field(write, "Writer"), Field(write, "Outcome"), Field(write, "StoreAttempts"));
    }

    private static string? Field(CapturedLine line, string name) =>
        Convert.ToString(line.State.Single(pair => pair.Key == name).Value, CultureInfo.InvariantCulture);

    /// <summary>
    /// Orders' callback on host B, ready to send: the provider has issued its code and nothing has redeemed
    /// it. <see cref="OnA"/> is the same browser session's page on host A, for the logout.
    /// </summary>
    private sealed class Callback : IDisposable
    {
        private readonly TwoHostShell cell;
        private readonly TestBrowser onB;
        private readonly Uri url;
        private readonly bool owned;

        private Callback(TwoHostShell cell, TestBrowser onA, TestBrowser onB, string key, string returnUrl, Uri url, bool owned)
        {
            this.cell = cell;
            this.onB = onB;
            this.url = url;
            this.owned = owned;
            OnA = onA;
            Key = key;
            ReturnUrl = returnUrl;
        }

        public TestBrowser OnA { get; }

        /// <summary>The key of the session the callback merges into. A bearer credential (N-16): never print it.</summary>
        public string Key { get; }

        public string ReturnUrl { get; }

        /// <summary>
        /// The fallback signs in to orders again on the cell's own session. The chain runs only on a login, and
        /// skips a fragment already signed in, so its hop is a second login's, in browsers of its own.
        /// </summary>
        public static Task<Callback> ReadyAsync(TwoHostShell cell, string hop) => hop switch
        {
            "chain" => ChainAsync(cell),
            "fallback" => FallbackAsync(cell),
            _ => throw new ArgumentOutOfRangeException(nameof(hop), hop, null),
        };

        /// <summary>Sends the callback and stops at its answer, with the code grant it obtained.</summary>
        public async Task<(BrowserResponse Answer, TokenGrant Grant)> SendAsync()
        {
            int before = cell.Harness.Idp.Grants.Count;
            BrowserResponse answer = await Steps.ToAsync(onB, url, Ct);
            TokenGrant grant = Assert.Single(cell.Harness.Idp.Grants.Skip(before), g => g.GrantType == "authorization_code");
            Assert.True(grant.Ok && grant.ClientId == cell.Orders.ClientId && grant.RefreshTokenIssued is not null, grant.ToString());
            return (answer, grant);
        }

        public void Dispose()
        {
            if (owned)
            {
                OnA.Dispose();
                onB.Dispose();
            }
        }

        private static async Task<Callback> ChainAsync(TwoHostShell cell)
        {
            const string returnUrl = "/home";
            TestBrowser onB = cell.Harness.CreateBrowser(() => cell.B);
            TestBrowser onA = cell.Harness.CreateBrowser(() => cell.A);
            Uri url = await cell.Harness.SignInUpToAsync(onB, cell.Shell, SignInStop.FragmentCallback("orders"), returnUrl, Ct);

            // The same browser's other tab, open on A: its logout names the session the chain is signing in.
            onA.Cookies.Add(onB.Cookies.GetAllCookies());
            BrowserResponse page = await onA.NavigateAsync(cell.Shell.Url("/"), ct: Ct);
            Assert.Equal(HttpStatusCode.OK, page.StatusCode);
            return new Callback(cell, onA, onB, cell.Harness.SessionStore!.Created[^1], returnUrl, url, owned: true);
        }

        private static async Task<Callback> FallbackAsync(TwoHostShell cell)
        {
            const string returnUrl = "/back";
            BrowserResponse login = await Steps.ToAsync(
                cell.OnB, cell.Shell.Url("/bff/login?fragment=orders&returnUrl=" + Uri.EscapeDataString(returnUrl)), Ct);
            BrowserResponse authorized = await Steps.ToAsync(cell.OnB, Steps.Next(login)!, Ct);
            Uri url = Steps.Next(authorized)!;
            Assert.Equal("/signin-oidc/orders", url.AbsolutePath);
            return new Callback(cell, cell.OnA, cell.OnB, cell.Key, returnUrl, url, owned: false);
        }
    }
}
