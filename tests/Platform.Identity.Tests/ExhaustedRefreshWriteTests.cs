using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Platform.Abstractions;
using Platform.Testing;
using TestIdp;

namespace Platform.Identity.Tests;

/// <summary>
/// What a user gets on the next refresh after a refresh's write ran out of attempts (#1941, raised by
/// #1011's E2 row 2), for the shell's token set and for a fragment's. The exhausted call answers its own
/// new access token and stores nothing (#995 -> "Writes after a lost versioned replace"), so the record
/// keeps the refresh token the provider has just rotated out, and the provider's grace decides the next
/// call. At <see cref="IAccessTokenSource"/>'s seam, the token probe of <see cref="IdentityGateway"/>,
/// against <c>fixtures/TestIdp</c> with rotation on.
/// </summary>
public sealed class ExhaustedRefreshWriteTests
{
    private static readonly FragmentDefinition Orders = FragmentRefreshTests.Orders;
    private static readonly FragmentDefinition Billing = FragmentRefreshTests.Billing;
    private static readonly AppDefinition Shell = FragmentRefreshTests.Shell;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Inside_the_grace_the_next_call_is_granted_as_a_replay_and_recovers_the_set(bool ofFragment)
    {
        // The second call comes 50 s after the rotation, inside a 60 s grace. The provider grants the
        // rotated-out token as a replay, and the write, with no other writer now, lands: the set recovers.
        // Mutation: every refresh's write reports exhausted unwritten (AccessTokenSource.WriteAsync compares
        // attempts >= 0); the replay's tokens are not stored either, and this fails (both rows red).
        FragmentDefinition? set = ofFragment ? Orders : null;
        await using Exhausted after = await Exhausted.StartAsync(set, grace: TimeSpan.FromSeconds(60));
        after.Clock.Advance(TimeSpan.FromSeconds(50));

        IdentityGateway.Answer second = await FragmentRefreshTests.TokenAsync(after.Gateway, after.Jar, set);

        Assert.Equal(2, after.Gateway.Idp.RefreshGrants.Count);
        TokenGrant replay = after.Gateway.Idp.RefreshGrants[1];
        Assert.True(replay is { Ok: true, ReplayedInsideGrace: true });
        Assert.Equal(after.First.RefreshTokenUsed, replay.RefreshTokenUsed);
        Assert.Equal((200, replay.AccessToken), (second.Status, second.Body));
        AuthenticationProperties held = await FragmentRefreshTests.PropertiesAsync(after.Gateway.Sessions, after.Key);
        Assert.Equal(replay.AccessToken, Token(held, set, "access_token"));
        Assert.Equal(replay.RefreshTokenIssued, Token(held, set, "refresh_token"));
    }

    [Theory]
    [InlineData(60, 61)]
    [InlineData(0, 0)]
    public async Task Past_the_grace_the_shells_next_call_is_refused_and_ends_the_session(int graceSeconds, int laterSeconds)
    {
        // A second call after a 60 s grace, and one at once at a provider with no grace: the provider
        // refuses the rotated-out token, and the shell's refusal ends the record. Mutation: keep the record
        // on the shell's refusal (AccessTokenSource.RefreshAsync's last EndAsync dropped); the record is
        // still there, and this fails (both rows red).
        await using Exhausted after = await Exhausted.StartAsync(null, TimeSpan.FromSeconds(graceSeconds));
        after.Clock.Advance(TimeSpan.FromSeconds(laterSeconds));

        IdentityGateway.Answer second = await FragmentRefreshTests.TokenAsync(after.Gateway, after.Jar);

        AssertRefused(after);
        Assert.Equal((401, "session_ended"), (second.Status, second.Body));
        Assert.Null(await after.Gateway.Sessions.GetAsync(after.Key, Ct));
    }

    [Theory]
    [InlineData(60, 61)]
    [InlineData(0, 0)]
    public async Task Past_the_grace_a_fragments_next_call_is_refused_and_ends_that_set_alone(int graceSeconds, int laterSeconds)
    {
        // The same two moments for a fragment's set: the refusal removes that set, the record and the other
        // sets stay, and the shell's next call is served. Mutation: the shell's rule for a fragment's refusal
        // (AccessTokenSource.RefreshAsync's EndFragmentSetAsync branch skipped); the answer is session_ended
        // and the record is gone, and this fails (both rows red).
        await using Exhausted after = await Exhausted.StartAsync(Orders, TimeSpan.FromSeconds(graceSeconds));
        AuthenticationProperties before = await FragmentRefreshTests.PropertiesAsync(after.Gateway.Sessions, after.Key);
        after.Clock.Advance(TimeSpan.FromSeconds(laterSeconds));

        IdentityGateway.Answer second = await FragmentRefreshTests.TokenAsync(after.Gateway, after.Jar, Orders);

        AssertRefused(after);
        Assert.Equal((401, "fragment_login_required"), (second.Status, second.Body));
        AuthenticationProperties held = await FragmentRefreshTests.PropertiesAsync(after.Gateway.Sessions, after.Key);
        Assert.Empty(FragmentRefreshTests.FragmentItems(held, Orders.FragmentId));
        Assert.Equal(FragmentRefreshTests.FragmentItems(before, Billing.FragmentId), FragmentRefreshTests.FragmentItems(held, Billing.FragmentId));
        Assert.Equal(before.GetTokenValue("refresh_token"), held.GetTokenValue("refresh_token"));
        IdentityGateway.Answer shell = await FragmentRefreshTests.TokenAsync(after.Gateway, after.Jar);
        Assert.Equal((200, before.GetTokenValue("access_token")), (shell.Status, shell.Body));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task With_every_other_set_landing_one_write_a_refresh_of_six_due_sets_lands_on_attempt_six(bool ofFragment)
    {
        // Two gateways over one store, and a shell with five fragments whose six sets are all due. Before
        // each replace of the set under test on A, a different one of the other five refreshes on B and lands.
        // Mutation: keep the three-attempt cap from #995. Both rows exhaust before the sixth replace (#1967).
        FragmentDefinition[] fragments = [.. Enumerable.Range(1, 5).Select(i => TestApps.Fragment("frag" + i, "shell"))];
        AppDefinition shell = FragmentChainTests.Shell(fragments);
        FragmentDefinition? set = ofFragment ? fragments[0] : null;
        FragmentDefinition?[] others = [.. new FragmentDefinition?[] { null }.Concat(fragments).Where(f => f != set)];
        CapturedLog logs = new();
        InMemorySessionStore store = new();
        ScriptedSessionStore storeA = new(store);
        InMemoryRefreshLeases leases = new(TimeProvider.System);
        await using IdentityGateway a = await IdentityGateway.StartAsync(
            [shell], s => s.AddSingleton(logs.Provider), sessions: new RecordingSessionStore(storeA), leases: leases);
        await using IdentityGateway b = await IdentityGateway.StartAsync(
            [shell], keys: a.Keys, beside: a, sessions: new RecordingSessionStore(store), leases: leases);
        (Dictionary<string, string> jar, string key) = await FragmentRefreshTests.SignInAsync(a, shell, FragmentRefreshTests.AllDue);
        SessionRecord signedIn = Assert.IsType<SessionRecord>(await store.GetAsync(key, Ct));
        AuthenticationProperties before = Held.Properties(signedIn);
        List<IdentityGateway.Answer> landed = [];
        storeA.BeforeReplace = async (_, _) =>
        {
            if (landed.Count < others.Length)
            {
                landed.Add(await FragmentRefreshTests.TokenAsync(b, jar, others[landed.Count], shell));
            }
        };

        IdentityGateway.Answer answer = await FragmentRefreshTests.TokenAsync(a, jar, set, shell);

        CapturedLine write = Assert.Single(logs.Named<AccessTokenSource>(ofFragment ? "FragmentRefreshWrite" : "RefreshWrite"));
        Assert.Equal(("written", 6), (write.Field("Outcome"), write.Field("StoreAttempts")));
        string client = set?.OAuth.ClientId ?? shell.OAuth.ClientId;
        TokenGrant grant = Assert.Single(a.Idp.RefreshGrants, g => g.ClientId == client);
        Assert.Equal((200, grant.AccessToken), (answer.Status, answer.Body));
        SessionRecord record = Assert.IsType<SessionRecord>(await store.GetAsync(key, Ct));
        AuthenticationProperties held = Held.Properties(record);
        Assert.Equal(grant.RefreshTokenUsed, Token(before, set, "refresh_token"));
        Assert.NotEqual(grant.RefreshTokenUsed, grant.RefreshTokenIssued);
        Assert.Equal(grant.RefreshTokenIssued, Token(held, set, "refresh_token"));

        Assert.Equal(signedIn.Version + 6, record.Version);
        Assert.Equal(5, landed.Count);
        for (int i = 0; i < others.Length; i++)
        {
            Assert.Equal(landed[i].Body, Token(held, others[i], "access_token"));
        }

        Assert.All(landed, l => Assert.Equal(200, l.Status));
    }

    [Theory]
    [InlineData(0, 3)]
    [InlineData(5, 6)]
    public async Task A_shell_that_loses_every_replace_warns_and_answers_its_own_token(int fragmentCount, int attempts)
    {
        // #1967: a competing writer leaves the presented token in place throughout. Mutation: allow
        // one extra replace beyond the refresh limit. Both rows count one too many.
        AppDefinition shell = FragmentChainTests.Shell(
            [.. Enumerable.Range(1, fragmentCount).Select(i => TestApps.Fragment("frag" + i, "shell"))]);
        CapturedLog logs = new();
        ScriptedSessionStore store = new(new InMemorySessionStore());
        await using IdentityGateway gateway = await IdentityGateway.StartAsync(
            [shell], s => s.AddSingleton(logs.Provider), sessions: new RecordingSessionStore(store));
        (Dictionary<string, string> jar, string key) = await FragmentRefreshTests.SignInAsync(gateway, shell, FragmentRefreshTests.AllDue);
        int signIn = store.Replaces;
        store.BeforeReplace = (k, _) => store.BumpAsync(k);

        IdentityGateway.Answer answer = await FragmentRefreshTests.TokenAsync(gateway, jar, shell: shell);

        TokenGrant grant = Assert.Single(gateway.Idp.RefreshGrants);
        Assert.Equal((200, grant.AccessToken), (answer.Status, answer.Body));
        Assert.Equal(signIn + attempts, store.Replaces);
        AssertExhausted(logs, null, attempts);
        CapturedLine warning = Assert.Single(logs.Named<AccessTokenSource>("WriteExhausted"));
        Assert.Equal((LogLevel.Warning, attempts), (warning.Level, warning.Field("StoreAttempts")));
        Assert.Equal(grant.RefreshTokenUsed, (await FragmentRefreshTests.PropertiesAsync(store, key)).GetTokenValue("refresh_token"));
    }

    [Theory]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(5)]
    public async Task A_five_fragment_shells_fourth_to_sixth_replace_stops_at_the_write_deadline(int lost)
    {
        // #1973: five fragments allow six attempts (#1967), and a writer that leaves the presented token in
        // place wins every one. During replace number `lost` the clock moves 11 s, so a re-apply, which needs
        // two store deadlines (10 s), no longer fits before the write deadline at 20 s. Mutation: the deadline
        // condition in AccessTokenSource.WriteAsync applies only when attempts < WriteAttempts; the refresh
        // goes on to its sixth replace, and this fails (all three rows red).
        AppDefinition shell = FragmentChainTests.Shell(
            [.. Enumerable.Range(1, 5).Select(i => TestApps.Fragment("frag" + i, "shell"))]);
        SteppedClock clock = new();
        CapturedLog logs = new();
        ScriptedSessionStore store = new(new InMemorySessionStore());
        await using IdentityGateway gateway = await IdentityGateway.StartAsync(
            [shell], s => s.AddSingleton<TimeProvider>(clock).AddSingleton(logs.Provider),
            sessions: new RecordingSessionStore(store), leases: new InMemoryRefreshLeases(clock));
        (Dictionary<string, string> jar, string key) = await FragmentRefreshTests.SignInAsync(gateway, shell, FragmentRefreshTests.AllDue);
        int signIn = store.Replaces;
        store.BeforeReplace = async (k, attempt) =>
        {
            await store.BumpAsync(k);
            if (attempt == signIn + lost)
            {
                clock.Advance(TimeSpan.FromSeconds(11));
            }
        };

        IdentityGateway.Answer answer = await FragmentRefreshTests.TokenAsync(gateway, jar, shell: shell);

        Assert.Equal(signIn + lost, store.Replaces);
        AssertExhausted(logs, null, lost);
        CapturedLine warning = Assert.Single(logs.Named<AccessTokenSource>("WriteExhausted"));
        Assert.Equal((LogLevel.Warning, lost), (warning.Level, warning.Field("StoreAttempts")));
        TokenGrant grant = Assert.Single(gateway.Idp.RefreshGrants);
        Assert.Equal((200, grant.AccessToken), (answer.Status, answer.Body));
        Assert.NotEqual(grant.RefreshTokenIssued, grant.RefreshTokenUsed);
        Assert.Equal(grant.RefreshTokenUsed, (await FragmentRefreshTests.PropertiesAsync(store, key)).GetTokenValue("refresh_token"));
    }

    private static string? Token(AuthenticationProperties properties, FragmentDefinition? set, string name) =>
        set is null ? properties.GetTokenValue(name) : FragmentSets.Token(properties, set, name);

    /// <summary>The second call presented the token the exhausted write left behind, and was refused.</summary>
    private static void AssertRefused(Exhausted after)
    {
        Assert.Equal(2, after.Gateway.Idp.RefreshGrants.Count);
        TokenGrant refused = after.Gateway.Idp.RefreshGrants[1];
        Assert.Equal("invalid_grant", refused.Outcome);
        Assert.Equal(after.First.RefreshTokenUsed, refused.RefreshTokenUsed);
    }

    /// <summary>The set's one refresh write so far ended exhausted, after <paramref name="attempts"/> replaces when given.</summary>
    private static void AssertExhausted(CapturedLog logs, FragmentDefinition? set, int? attempts = null)
    {
        CapturedLine write = Assert.Single(logs.Named<AccessTokenSource>(set is null ? "RefreshWrite" : "FragmentRefreshWrite"));
        Assert.Equal("exhausted", write.Field("Outcome"));
        if (attempts is not null)
        {
            Assert.Equal(attempts, write.Field("StoreAttempts"));
        }
    }

    /// <summary>
    /// A session on one gateway, just after a refresh of one set whose every replace lost to a writer that
    /// left the set as it was. That writer has stopped, so the next call's writes meet no conflict. The
    /// gateway, its lease table and the provider share <see cref="Clock"/>, which a test puts past the grace.
    /// </summary>
    private sealed class Exhausted : IAsyncDisposable
    {
        private Exhausted(IdentityGateway gateway, SteppedClock clock, Dictionary<string, string> jar, string key, TokenGrant first)
        {
            (Gateway, Clock, Jar, Key, First) = (gateway, clock, jar, key, first);
        }

        public IdentityGateway Gateway { get; }

        public SteppedClock Clock { get; }

        public Dictionary<string, string> Jar { get; }

        public string Key { get; }

        /// <summary>The grant whose tokens were never stored.</summary>
        public TokenGrant First { get; }

        public static async Task<Exhausted> StartAsync(FragmentDefinition? set, TimeSpan grace)
        {
            SteppedClock clock = new();
            CapturedLog logs = new();
            ScriptedSessionStore store = new(new InMemorySessionStore());
            IdentityGateway gateway = await IdentityGateway.StartAsync(
                [Shell], s => s.AddSingleton<TimeProvider>(clock).AddSingleton(logs.Provider), idpClock: clock,
                sessions: new RecordingSessionStore(store), leases: new InMemoryRefreshLeases(clock));
            try
            {
                string client = set?.OAuth.ClientId ?? Shell.OAuth.ClientId;
                (Dictionary<string, string> jar, string key) = await FragmentRefreshTests.SignInAsync(
                    gateway, lifetimeOf: c => c == client ? FragmentRefreshTests.Due : FragmentRefreshTests.Fresh);
                gateway.Idp.Faults.RefreshRotationGrace = grace;
                store.BeforeReplace = (k, _) => store.BumpAsync(k);
                IdentityGateway.Answer answer = await FragmentRefreshTests.TokenAsync(gateway, jar, set);
                store.BeforeReplace = null;

                // The premise of every test here: the call was served, its write ran out of attempts, and
                // the record holds the refresh token the provider rotated out.
                TokenGrant first = Assert.Single(gateway.Idp.RefreshGrants);
                Assert.Equal((200, first.AccessToken), (answer.Status, answer.Body));
                AssertExhausted(logs, set);
                AuthenticationProperties held = await FragmentRefreshTests.PropertiesAsync(gateway.Sessions, key);
                Assert.Equal(first.RefreshTokenUsed, Token(held, set, "refresh_token"));
                Assert.NotEqual(first.RefreshTokenIssued, first.RefreshTokenUsed);
                return new Exhausted(gateway, clock, jar, key, first);
            }
            catch
            {
                await gateway.DisposeAsync();
                throw;
            }
        }

        public ValueTask DisposeAsync() => Gateway.DisposeAsync();
    }
}
