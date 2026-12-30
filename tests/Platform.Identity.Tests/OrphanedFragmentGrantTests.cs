using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Platform.Abstractions;
using Platform.Testing;
using TestIdp;

namespace Platform.Identity.Tests;

/// <summary>
/// A fragment callback whose merge finds the session gone revokes the refresh token it obtained (#1763,
/// F-50's behaviour; contracts/http-contract.md -> Fragments -> "Sign-in", contracts/telemetry.md ->
/// Orphaned fragment grant line), at the browser's seam against <c>fixtures/TestIdp</c>. The session is
/// removed while the hop is at the provider, so the merge's first read finds nothing, or just before its
/// versioned replace, so the re-read after the lost replace does: as a logout on another task removes it.
/// </summary>
public sealed class OrphanedFragmentGrantTests
{
    private const string Start = "/bff/login?returnUrl=%2Fhome";
    private const string Fallback = "/bff/login?fragment=orders&returnUrl=%2Fback";

    private static readonly FragmentDefinition Orders = FragmentChainTests.Orders;
    private static readonly FragmentDefinition Billing = FragmentChainTests.Billing;
    private static readonly AppDefinition Shell = FragmentChainTests.Shell(Orders, Billing);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public static TheoryData<string, bool, ClientCredentialStyle, ClientAuth> Races()
    {
        TheoryData<string, bool, ClientCredentialStyle, ClientAuth> rows = [];
        foreach (string hop in (string[])["chain", "fallback"])
        {
            foreach (bool afterConflict in (bool[])[false, true])
            {
                rows.Add(hop, afterConflict, ClientCredentialStyle.PostBody, ClientAuth.Post);
                rows.Add(hop, afterConflict, ClientCredentialStyle.AuthorizationHeader, ClientAuth.Basic);
            }
        }

        return rows;
    }

    [Theory]
    [MemberData(nameof(Races))]
    public async Task A_callback_whose_merge_finds_the_session_gone_revokes_the_grant_it_obtained_by_the_fragments_client(
        string hop, bool afterConflict, ClientCredentialStyle style, ClientAuth expected)
    {
        // F-50 at the hermetic tier. Mutation: drop the revocation, and every row fails; revoke through the
        // shell's scheme, and every row fails on the client; mint no Subject in ApplyShell, and the chain
        // rows fail, or in FallbackAsync, and the fallback rows do; drop EventName, and every row fails.
        await using Race race = await Race.StartAsync(style);
        string start = await race.ReadyAsync(hop);
        race.LoseTheSession(afterConflict);

        IdentityGateway.Answer end = await race.Browser.NavigateAsync(start);

        Assert.Equal((302, hop == "chain" ? "/home" : "/back"), (end.Status, end.Location));
        Assert.Null(end.Rule);
        string key = race.Key;
        Assert.Null(await race.Store.Inner.GetAsync(key, Ct));
        TokenGrant grant = race.OrdersGrant;
        Revocation revocation = Assert.Single(race.Idp.Revocations);
        Assert.Equal((Orders.OAuth.ClientId, expected, grant.RefreshTokenIssued), (revocation.ClientId, revocation.Auth, revocation.Token));
        Assert.False(race.Idp.IsRedeemable(grant.RefreshTokenIssued));

        CapturedLine line = Assert.Single(race.OrphanLines);
        Assert.Equal(LogLevel.Information, line.Level);
        Assert.Equal(
            $"Fragment sign-in for app shell, fragment orders, session {SessionRef.Of(key)} found the session gone at its write; "
                + "revoking the refresh token it obtained: revoked.",
            line.Text);
        Assert.Equal(
            "Fragment sign-in for app {AppId}, fragment {FragmentId}, session {SessionRef} found the session gone at its write; "
                + "revoking the refresh token it obtained: {Outcome}.",
            line.Field("{OriginalFormat}"));
        Assert.Equal(("shell", "orders", SessionRef.Of(key), "revoked"),
            (line.Field("AppId"), line.Field("FragmentId"), line.Field("SessionRef"), line.Field("Outcome")));
        Assert.Equal((hop, "missing", afterConflict ? 1 : 0), race.LastWrite);
        race.AssertNoSecretLogged(key);
    }

    [Theory]
    [InlineData("chain")]
    [InlineData("fallback")]
    public async Task The_revocation_starts_only_once_the_fragments_session_gate_is_released(string hop)
    {
        // Logout waits on this gate within LogoutGateBudget, so no provider call may hold it. Mutation:
        // revoke inside WriteAsync's turn; the gate is not entered while the revocation is held.
        await using Race race = await Race.StartAsync();
        string start = await race.ReadyAsync(hop);
        BackchannelPaths.Held revocation = race.InstallBackchannel().Hold("/revoke");
        race.LoseTheSession(afterConflict: true);

        Task<IdentityGateway.Answer> callback = Task.Run(() => race.Browser.NavigateAsync(start), Ct);
        try
        {
            await revocation.Entered.WaitAsync(TimeSpan.FromSeconds(10), Ct);
            AppSessions sessions = race.Gateway.Services.GetRequiredService<AppSessions>();
            using AppSessions.Hold? gate = await sessions.TryHoldAsync(race.Key, Orders.FragmentId, TimeSpan.Zero, TimeProvider.System);
            Assert.NotNull(gate);
            Assert.False(callback.IsCompleted, "the callback answered before its revocation ended");
        }
        finally
        {
            revocation.Release();
        }

        Assert.Equal(302, (await callback).Status);
        Assert.Equal("revoked", Assert.Single(race.OrphanLines).Field("Outcome"));
    }

    [Theory]
    [InlineData("refused", "http_400")]
    [InlineData("deadline", "deadline_exceeded")]
    [InlineData("unreachable", "unreachable")]
    public async Task A_revocation_that_fails_logs_its_outcome_and_the_callback_still_redirects_to_returnUrl(string fault, string outcome)
    {
        // Mutation: write the line only for a revocation that succeeded; no line is found.
        await using Race race = await Race.StartAsync();
        BackchannelPaths paths = race.InstallBackchannel();
        BackchannelPaths.Held? held = null;
        race.LoseTheSession(afterConflict: true);
        switch (fault)
        {
            case "refused":
                race.Idp.Faults.RevokeFailureStatus = 400;
                break;
            case "deadline":
                held = paths.Hold("/revoke");
                race.Gateway.Services.GetRequiredService<AccessTokenSourceOptions>().ProviderDeadline = TimeSpan.FromMilliseconds(200);
                break;
            default:
                paths.Fail("/revoke");
                break;
        }

        IdentityGateway.Answer end;
        try
        {
            end = await race.Browser.NavigateAsync(Start);
        }
        finally
        {
            held?.Release();
        }

        Assert.Equal((302, "/home"), (end.Status, end.Location));
        Assert.True(race.Idp.IsRedeemable(race.OrdersGrant.RefreshTokenIssued));
        Assert.Equal(outcome, Assert.Single(race.OrphanLines).Field("Outcome"));
        race.AssertNoSecretLogged(race.Key);
    }

    [Fact]
    public async Task A_browser_that_leaves_during_the_revocation_does_not_cancel_it()
    {
        // Mutation: link the revocation's deadline to RequestAborted; the line reads deadline_exceeded.
        await using Race race = await Race.StartAsync();
        BackchannelPaths.Held revocation = race.InstallBackchannel().Hold("/revoke");
        race.LoseTheSession(afterConflict: true);
        using CancellationTokenSource leaving = new();
        race.Browser.Leaving = leaving;

        Task<IdentityGateway.Answer> callback = Task.Run(() => race.Browser.NavigateAsync(Start), Ct);
        try
        {
            await revocation.Entered.WaitAsync(TimeSpan.FromSeconds(10), Ct);
            await leaving.CancelAsync();
        }
        finally
        {
            revocation.Release();
        }

        IdentityGateway.Answer end = await callback;
        Assert.Equal((302, "/home"), (end.Status, end.Location));
        Assert.Equal("revoked", Assert.Single(race.OrphanLines).Field("Outcome"));
        Assert.False(race.Idp.IsRedeemable(race.OrdersGrant.RefreshTokenIssued));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public async Task A_token_response_with_no_refresh_token_makes_no_revocation_call_and_no_line(string? refreshToken)
    {
        // Mutation: drop the Length > 0 check, and the empty row revokes an empty token.
        await using Race race = await Race.StartAsync();
        bool stripping = true;
        race.Gateway.Profile.OnConfigure = (options, app, _) =>
        {
            if (app.OAuth.ClientId == Orders.OAuth.ClientId)
            {
                options.Events.OnTicketReceived = context =>
                {
                    if (stripping)
                    {
                        context.Properties!.StoreTokens(
                        [
                            .. context.Properties!.GetTokens().Where(t => t.Name != "refresh_token"),
                            .. refreshToken is null ? (AuthenticationToken[])[] : [new() { Name = "refresh_token", Value = refreshToken }],
                        ]);
                    }

                    return Task.CompletedTask;
                };
            }
        };
        race.LoseTheSession(afterConflict: false);

        IdentityGateway.Answer end = await race.Browser.NavigateAsync(Start);

        Assert.Equal((302, "/home"), (end.Status, end.Location));
        Assert.Equal(("chain", "missing", 0), race.LastWrite);
        Assert.Empty(race.Idp.Revocations);
        Assert.Empty(race.OrphanLines);
        stripping = false;
        await race.AnotherSessionsOrphanIsFoundAsync();
    }

    [Theory]
    [InlineData("chain")]
    [InlineData("fallback")]
    public async Task A_set_issued_for_another_sub_than_the_continuations_is_foreign_when_the_session_is_gone(string hop)
    {
        // The first read finds no record, so the change never compares its subject. Mutation: drop the
        // continuation's comparison; mallory's grant is revoked and no auth.callback is noted.
        await using Race race = await Race.StartAsync();
        string start = await race.ReadyAsync(hop);
        race.LoseTheSession(afterConflict: false, subject: "mallory");

        IdentityGateway.Answer end = await race.Browser.NavigateAsync(start);

        Assert.Equal((302, hop == "chain" ? "/home" : "/back"), (end.Status, end.Location));
        Assert.Equal(RuleIds.AuthCallback, end.Rule);
        Assert.Equal(("mark", "missing", 0), race.LastWrite);
        Assert.True(race.Idp.IsRedeemable(race.OrdersGrant.RefreshTokenIssued));
        Assert.Empty(race.Idp.Revocations);
        Assert.Empty(race.OrphanLines);
        await race.AnotherSessionsOrphanIsFoundAsync();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_continuation_with_no_subject_revokes_nothing_when_the_session_is_gone(bool afterConflict)
    {
        // A step minted by an earlier build, whose payload has no Subject member. Mutation: drop the
        // expected-is-not-null check before the revocation; the grant is revoked.
        await using Race race = await Race.StartAsync();
        race.Browser.StopAtChain = true;
        await race.Browser.NavigateAsync(Start);
        race.Browser.StopAtChain = false;
        race.LoseTheSession(afterConflict);

        IdentityGateway.Answer end = await race.Browser.NavigateAsync(
            "/bff/chain?c=" + EarlierBuilds(race.Gateway, race.Key), FragmentBrowser.CrossSiteNavigation);

        Assert.Equal((302, "/home"), (end.Status, end.Location));
        Assert.Null(end.Rule);
        Assert.Equal(("chain", "missing", afterConflict ? 1 : 0), race.LastWrite);
        Assert.True(race.Idp.IsRedeemable(race.OrdersGrant.RefreshTokenIssued));
        Assert.Empty(race.Idp.Revocations);
        Assert.Empty(race.OrphanLines);
        await race.AnotherSessionsOrphanIsFoundAsync();
    }

    [Theory]
    [InlineData("chain", "exhausted")]
    [InlineData("fallback", "exhausted")]
    [InlineData("chain", "foreign")]
    [InlineData("fallback", "foreign")]
    [InlineData("chain", "unconfirmed")]
    [InlineData("fallback", "unconfirmed")]
    public async Task A_merge_that_does_not_find_the_session_gone_revokes_nothing(string hop, string ending)
    {
        // The live record may share the provider's grant, or, unconfirmed, hold the set itself. Mutation:
        // revoke on an exhausted merge, on a foreign set, or in the MergeFailedException catch; each fails
        // its own two rows.
        await using Race race = await Race.StartAsync();
        string start = await race.ReadyAsync(hop);
        switch (ending)
        {
            case "exhausted":
                race.Store.BeforeReplace = (key, _) => race.Store.BumpAsync(key);
                break;
            case "foreign":
                race.Browser.BeforeAuthorize = uri =>
                {
                    race.Idp.DefaultSubject = FragmentSchemeTests.Query(uri)["client_id"] == Orders.OAuth.ClientId ? "mallory" : "alice";
                    return Task.CompletedTask;
                };
                break;
            default:
                race.Store.BeforeReplace = (_, _) => throw ScriptedSessionStore.Unavailable("replace (PutItem)");
                break;
        }

        IdentityGateway.Answer end = await race.Browser.NavigateAsync(start);

        Assert.Equal(ending == "unconfirmed" ? 503 : 302, end.Status);
        Assert.NotNull(await race.Store.Inner.GetAsync(race.Key, Ct));
        CapturedLine[] writes = [.. race.Log.Named(typeof(FragmentEvents), "FragmentWrite").Where(l => (string?)l.Field("FragmentId") == "orders")];
        Assert.Equal((ending == "foreign" ? "mark" : hop, ending switch
        {
            "foreign" when hop == "fallback" => "unchanged",
            "foreign" => "written",
            _ => ending,
        }), (writes[^1].Field("Writer"), writes[^1].Field("Outcome")));
        Assert.Equal(ending == "exhausted", race.Log.Lines.Any(l => l.Category == typeof(FragmentEvents).FullName && l.Level == LogLevel.Warning));
        Assert.True(race.Idp.IsRedeemable(race.OrdersGrant.RefreshTokenIssued));
        Assert.Empty(race.Idp.Revocations);
        Assert.Empty(race.OrphanLines);
        await race.AnotherSessionsOrphanIsFoundAsync();
    }

    [Fact]
    public async Task A_continuation_keeps_its_subject_and_one_minted_without_it_still_reads()
    {
        // Mutation: drop Subject from Protect's payload, or from Read's result; the round trip loses it.
        await using Race race = await Race.StartAsync();
        IDataProtectionProvider protection = race.Gateway.Services.GetRequiredService<IDataProtectionProvider>();
        ChainContinuation minted = new("key-1", ["orders"], 0, "/home", DateTimeOffset.UnixEpoch.AddDays(1), "alice");

        ChainContinuation read = Assert.IsType<ChainContinuation>(
            ChainContinuation.Read(protection, Shell.AppId, minted.Renewed(1, DateTimeOffset.UnixEpoch).Protect(protection, Shell.AppId)));
        Assert.Equal(("alice", 1), (read.Subject, read.Position));

        ChainContinuation earlier = Assert.IsType<ChainContinuation>(
            ChainContinuation.Read(protection, Shell.AppId, EarlierBuilds(race.Gateway, "key-1")));
        Assert.Null(earlier.Subject);
        Assert.Equal(("key-1", "/home"), (earlier.SessionKey, earlier.ReturnUrl));

        // The shell's callback mints the session's subject; the fallback's rows above revoke only with it.
        race.Browser.StopAtChain = true;
        string step = (await race.Browser.NavigateAsync(Start)).Location;
        ChainContinuation first = Assert.IsType<ChainContinuation>(
            ChainContinuation.Read(protection, Shell.AppId, step["/bff/chain?c=".Length..]));
        Assert.Equal("alice", first.Subject);
    }

    /// <summary>
    /// A continuation as the build before #1763 minted it: its payload's five members and no
    /// <c>Subject</c>, under the same purpose, written out here so the reader is held to the old shape.
    /// </summary>
    private static string EarlierBuilds(IdentityGateway gateway, string key)
    {
        byte[] payload = JsonSerializer.SerializeToUtf8Bytes(new
        {
            SessionKey = key,
            Fragments = new[] { "orders", "billing" },
            Position = 0,
            ReturnUrl = "/home",
            ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeMilliseconds(),
        });
        return WebEncoders.Base64UrlEncode(gateway.Services.GetRequiredService<IDataProtectionProvider>()
            .CreateProtector("Platform.Identity.Chain", Shell.AppId).Protect(payload));
    }

    /// <summary>One gateway, its scripted store, its log and a browser, and the race a test arranges on them.</summary>
    private sealed class Race(IdentityGateway gateway, ScriptedSessionStore store, CapturedLog log) : IAsyncDisposable
    {
        public IdentityGateway Gateway { get; } = gateway;

        public ScriptedSessionStore Store { get; } = store;

        public CapturedLog Log { get; } = log;

        public FragmentBrowser Browser { get; } = new(gateway, Shell);

        public TestIdentityProvider Idp => Gateway.Idp;

        /// <summary>The newest session: the one a race removes.</summary>
        public string Key => Gateway.Sessions.Created[^1];

        /// <summary>The orders client's newest code grant.</summary>
        public TokenGrant OrdersGrant => Idp.Grants.Last(g => g.ClientId == Orders.OAuth.ClientId && g.Ok);

        /// <summary>The orphaned fragment grant lines, selected by the contracted event name as a literal.</summary>
        public CapturedLine[] OrphanLines => Log.Named(typeof(FragmentEvents), "orphaned_fragment_grant");

        /// <summary>The newest fragment write's writer, outcome and store_attempts.</summary>
        public (object? Writer, object? Outcome, object? Attempts) LastWrite
        {
            get
            {
                CapturedLine write = Log.Named(typeof(FragmentEvents), "FragmentWrite")[^1];
                return (write.Field("Writer"), write.Field("Outcome"), write.Field("StoreAttempts"));
            }
        }

        public static async Task<Race> StartAsync(ClientCredentialStyle style = ClientCredentialStyle.PostBody)
        {
            ScriptedSessionStore store = new(new InMemorySessionStore());
            CapturedLog log = new();
            IdentityGateway gateway = await IdentityGateway.StartAsync(
                [Shell], s => s.AddSingleton(log.Provider), sessions: new RecordingSessionStore(store));
            gateway.Profile.ClientCredentialStyle = style;
            return new Race(gateway, store, log);
        }

        /// <summary>The URL that starts <paramref name="hop"/>'s login; for the fallback, once a whole chain has signed in.</summary>
        public async Task<string> ReadyAsync(string hop)
        {
            if (hop == "chain")
            {
                return Start;
            }

            Assert.Equal("/home", (await Browser.NavigateAsync(Start)).Location);
            return Fallback;
        }

        /// <summary>The orders client's backchannel, its code exchange's and its revocation's, under the test's hand.</summary>
        public BackchannelPaths InstallBackchannel() =>
            BackchannelPaths.Install(Gateway, SchemeNames.Oidc(Shell.AppId, Orders.FragmentId));

        /// <summary>
        /// Arms the next orders hop to lose its session: at the provider, so the merge's first read finds
        /// nothing, or, <paramref name="afterConflict"/>, just before its replace, so the re-read does.
        /// The provider issues orders' set for <paramref name="subject"/>.
        /// </summary>
        public void LoseTheSession(bool afterConflict, string subject = "alice")
        {
            if (afterConflict)
            {
                Store.BeforeReplace = (key, _) => Store.Inner.RemoveAsync(key, Ct);
                return;
            }

            Browser.BeforeAuthorize = async uri =>
            {
                if (FragmentSchemeTests.Query(uri)["client_id"] == Orders.OAuth.ClientId)
                {
                    Idp.DefaultSubject = subject;
                    await Store.Inner.RemoveAsync(Key, Ct);
                }
            };
        }

        /// <summary>
        /// The presence check beside an absence of orphaned fragment grant lines (#1697 user story 11):
        /// another session, whose chain loses it in the same way every positive row does, is revoked and
        /// logged, and the same selectors find both. A renamed event fails here, where the absence alone
        /// would pass.
        /// </summary>
        public async Task AnotherSessionsOrphanIsFoundAsync()
        {
            Store.BeforeReplace = null;
            Idp.DefaultSubject = "alice";
            LoseTheSession(afterConflict: false);

            Assert.Equal("/home", (await Browser.NavigateAsync(Start)).Location);

            Assert.Equal(OrdersGrant.RefreshTokenIssued, Assert.Single(Idp.Revocations).Token);
            CapturedLine line = Assert.Single(OrphanLines);
            Assert.Equal(("revoked", SessionRef.Of(Key)), (line.Field("Outcome"), line.Field("SessionRef")));
        }

        /// <summary>
        /// No line carries a token, the session key, or a code or state of any fragment callback (N-16).
        /// The framework's handler writes the callback URL, code and state included, at Trace
        /// (<see cref="IdentityGatewayLogTests"/>), which Platform.Telemetry's
        /// Microsoft.AspNetCore.Authentication floor never writes, so for those two that category is read
        /// from Information up; its Trace line is the control that the search finds what is there.
        /// </summary>
        public void AssertNoSecretLogged(string key)
        {
            string all = string.Join("\n", Log.Lines.Select(l => l.Text));
            Assert.DoesNotContain(key, all, StringComparison.Ordinal);
            TokenSearch.AssertNoTokens(Idp, all);

            string written = string.Join("\n", Log.Lines
                .Where(l => l.Level >= LogLevel.Information || l.Category != typeof(OpenIdConnectHandler).FullName)
                .Select(l => l.Text));
            Dictionary<string, string>[] callbacks =
            [
                .. Browser.Redirects
                    .Where(r => r.Contains("/signin-oidc/orders?", StringComparison.Ordinal))
                    .Select(r => FragmentSchemeTests.Query(new Uri(r))),
            ];
            Assert.NotEmpty(callbacks);
            foreach (string canary in callbacks.SelectMany(c => (string[])[c["code"], c["state"]]))
            {
                Assert.True(all.Contains(canary, StringComparison.Ordinal), "the handler's Trace line no longer carries the canary");
                Assert.False(written.Contains(canary, StringComparison.Ordinal), "a log line carries an authorization code or a state");
            }
        }

        public ValueTask DisposeAsync()
        {
            Browser.Dispose();
            return Gateway.DisposeAsync();
        }
    }
}
