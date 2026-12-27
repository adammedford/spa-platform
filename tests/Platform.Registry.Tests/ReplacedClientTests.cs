using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Registry.Tests;

/// <summary>
/// #1981: an OAuth client replaced under an unchanged <c>ssm:{name}:{version}</c> reference, as the
/// reference application root replaces one by deleting and re-creating its parameter, gets its own
/// secret without a restart. Driven through <see cref="RegistrySource.RefreshAsync"/> over the real
/// Parameter Store source, <see cref="StubParameterStore"/> counting its reads, on <see cref="TestClock"/>.
/// </summary>
public sealed class ReplacedClientTests
{
    private const string Key = "registry/registry.json";
    private const string ShellName = "/spa-platform/poc/apps/app1/client-secret";
    private const string FragmentName = "/spa-platform/poc/apps/app1/fragments/reports/client-secret";
    private const string App2Name = "/spa-platform/poc/apps/app2/client-secret";
    private const string App2FragmentName = "/spa-platform/poc/apps/app2/fragments/reports/client-secret";
    private const string ShellRef = "ssm:" + ShellName + ":1";
    private const string FragmentRef = "ssm:" + FragmentName + ":1";
    private const string App2Ref = "ssm:" + App2Name + ":1";

    private const string OldSecret = "canary-old";
    private const string NewSecret = "canary-new";
    private const string SiblingSecret = "canary-sibling";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly FakeTimeProvider clock = TestClock.New();
    private readonly CapturedLog logs = new();
    private readonly StubParameterStore ssm = new();
    private readonly InMemoryObjectStore store = new();
    private readonly ParameterStoreClientSecretSource secrets;
    private readonly LiveRegistry registry;
    private readonly RegistrySource source;

    public ReplacedClientTests()
    {
        foreach (string name in new[] { ShellName, FragmentName, App2Name, App2FragmentName })
        {
            ssm.Put(name, 1, SiblingSecret);
        }

        PlatformPolicy policy = Examples.Policy(p => p with { Issuers = p.Issuers.Add("second", p.Issuers.Values.First()) });
        secrets = new ParameterStoreClientSecretSource(ssm, logs.CreateLogger<ParameterStoreClientSecretSource>(), clock);
        registry = new LiveRegistry(logs.CreateLogger<LiveRegistry>());
        source = new RegistrySource(store, secrets, policy, registry, Key, logs.CreateLogger<RegistrySource>(), clock);
    }

    /// <summary>The new value is in use as the swap notifies, which is when the options are evicted.</summary>
    [Fact]
    public async Task A_shell_with_a_new_client_id_under_the_same_reference_gets_the_new_value()
    {
        ssm.Put(ShellName, 1, OldSecret);
        await GoLive(Examples.Registry());
        ssm.Put(ShellName, 1, NewSecret);
        string? atSwap = null;
        using IDisposable subscription = registry.OnSwapped((_, _) => atSwap = secrets.Get(ShellRef));

        Assert.Equal(RefreshOutcome.Swapped, await Poll(ShellClient(43, "replaced-1")));

        Assert.Equal(NewSecret, atSwap);
        Assert.Equal(NewSecret, secrets.Get(ShellRef));
        Assert.Equal(1, ssm.ReadsOf(FragmentName + ":1"));

        // Read once for the new client too.
        Assert.Equal(RefreshOutcome.Swapped, await Poll(ShellClient(44, "replaced-1")));
        Assert.Equal(2, ssm.ReadsOf(ShellName + ":1"));
        AssertNoSecretLogged();
    }

    [Fact]
    public async Task A_fragment_with_a_new_client_id_under_the_same_reference_gets_the_new_value()
    {
        ssm.Put(FragmentName, 1, OldSecret);
        await GoLive(Examples.Registry());
        ssm.Put(FragmentName, 1, NewSecret);

        Assert.Equal(RefreshOutcome.Swapped, await Poll(Examples.RegistryEntry(FragmentClient).WithRevision(43)));

        Assert.Equal(NewSecret, secrets.Get(FragmentRef));
        Assert.Equal(1, ssm.ReadsOf(ShellName + ":1"));
        AssertNoSecretLogged();
    }

    /// <summary>The same client id at another issuer is another client. A fragment's issuer is its shell's.</summary>
    [Fact]
    public async Task A_client_at_a_new_issuer_under_the_same_reference_gets_the_new_value()
    {
        ssm.Put(ShellName, 1, OldSecret);
        ssm.Put(FragmentName, 1, OldSecret);
        await GoLive(Examples.Registry());
        ssm.Put(ShellName, 1, NewSecret);
        ssm.Put(FragmentName, 1, NewSecret);

        Assert.Equal(RefreshOutcome.Swapped, await Poll(Examples.RegistryEntry(entry =>
        {
            entry["oauth"]!["issuer"] = "second";
            entry["fragments"]![0]!["oauth"]!["issuer"] = "second";
        }).WithRevision(43)));

        Assert.Equal(NewSecret, secrets.Get(ShellRef));
        Assert.Equal(NewSecret, secrets.Get(FragmentRef));
    }

    /// <summary>The client decides, not the entry: another release and other scopes read nothing (F-46's control).</summary>
    [Fact]
    public async Task An_entry_that_changes_around_an_unchanged_client_reads_its_references_once()
    {
        ssm.Put(ShellName, 1, OldSecret);
        await GoLive(Examples.Registry());
        ssm.Put(ShellName, 1, NewSecret);

        Assert.Equal(RefreshOutcome.Swapped, await Poll(Examples.RegistryEntry(entry =>
        {
            entry["release"] = "2026-10-11.1";
            entry["oauth"]!["scopes"] = new JsonArray("openid");
        }).WithRevision(43)));

        Assert.Equal(1, ssm.ReadsOf(ShellName + ":1"));
        Assert.Equal(1, ssm.ReadsOf(FragmentName + ":1"));
        Assert.Equal(OldSecret, secrets.Get(ShellRef));
    }

    /// <summary>The live client keeps its secret past the retirement grace, and the next poll reads again.</summary>
    [Fact]
    public async Task A_failed_read_for_a_replaced_client_keeps_the_live_snapshot_and_its_secret()
    {
        ssm.Put(ShellName, 1, OldSecret);
        await GoLive(Examples.Registry());
        ssm.FailWith(ShellName + ":1", () => new InvalidOperationException("canary-in-the-message"));

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await Poll(ShellClient(43, "replaced-1")));
        clock.Advance(ParameterStoreClientSecretSource.RetirementGrace);
        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));

        Assert.Equal(42, registry.Current.Revision);
        Assert.Equal(OldSecret, secrets.Get(ShellRef));
        Assert.Equal(SecretTier.Values, secrets.TierOf(ShellRef));
        Assert.Equal(3, ssm.ReadsOf(ShellName + ":1"));
        AssertNoSecretLogged();
    }

    /// <summary>
    /// A candidate refused for another app's secret leaves the live client its own, and what it read
    /// again is not read again on each poll (#1605): it goes live with the candidate.
    /// </summary>
    [Fact]
    public async Task A_replaced_clients_value_waits_for_its_candidate_to_be_applied()
    {
        await RefuseWithShellReplaced();

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));
        Assert.Equal(OldSecret, secrets.Get(ShellRef));

        ssm.Put(App2FragmentName, 1, SiblingSecret);
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal(NewSecret, secrets.Get(ShellRef));
        Assert.Equal(2, ssm.ReadsOf(ShellName + ":1"));
    }

    /// <summary>A value a refused candidate read is its client's: the next candidate's other client reads again.</summary>
    [Fact]
    public async Task A_client_replaced_again_while_its_candidate_is_refused_gets_the_newest_value()
    {
        await RefuseWithShellReplaced();
        ssm.Put(ShellName, 1, "canary-newest");
        ssm.Put(App2Name, 1, "canary-newest");
        ssm.Put(App2FragmentName, 1, SiblingSecret);

        JsonObject document = Examples.RegistryWithSecondEntry(app2 => app2["oauth"]!["clientId"] = "replaced-app2");
        Examples.Entry(document, 0)["oauth"]!["clientId"] = "replaced-2";
        Assert.Equal(RefreshOutcome.Swapped, await Poll(document.WithRevision(44)));

        Assert.Equal("canary-newest", secrets.Get(ShellRef));
        Assert.Equal("canary-newest", secrets.Get(App2Ref));
    }

    /// <summary>
    /// A shell and its fragment may name one reference. Replacing either client reads it again, though the
    /// other is unchanged. Mutation: <c>Overlaps</c> for <c>IsSubsetOf</c>, on the held value or on the
    /// replacement.
    /// </summary>
    [Fact]
    public async Task A_reference_two_clients_name_is_read_again_when_one_of_them_is_replaced()
    {
        ssm.Put(ShellName, 1, OldSecret);
        await GoLive(Examples.RegistryEntry(entry => ShareTheShellsReference(entry, "reports-client")).WithRevision(42));
        ssm.Put(ShellName, 1, NewSecret);
        ssm.Delete(App2FragmentName, 1);
        Assert.Equal(RefreshOutcome.SecretsUnreadable, await Poll(Candidate("replaced-1", 43)));
        Assert.Equal(OldSecret, secrets.Get(ShellRef));

        ssm.Put(ShellName, 1, "canary-newest");
        ssm.Put(App2FragmentName, 1, SiblingSecret);
        Assert.Equal(RefreshOutcome.Swapped, await Poll(Candidate("replaced-2", 44)));

        Assert.Equal("canary-newest", secrets.Get(ShellRef));
        Assert.Equal(3, ssm.ReadsOf(ShellName + ":1"));

        static JsonObject Candidate(string fragmentClient, int revision)
        {
            JsonObject document = Examples.RegistryWithSecondEntry();
            ShareTheShellsReference(Examples.Entry(document, 0), fragmentClient);
            return document.WithRevision(revision);
        }
    }

    public static TheoryData<string> Withdrawals => ["names the live client again", "drops the app"];

    /// <summary>
    /// A document that no longer names the refused candidate's client never puts its value in use: not
    /// for the live client, nor for requests on the outgoing snapshot in the retirement grace.
    /// </summary>
    [Theory]
    [MemberData(nameof(Withdrawals))]
    public async Task A_withdrawn_replacement_never_reaches_the_live_clients_requests(string next)
    {
        await RefuseWithShellReplaced();
        ssm.Put(App2FragmentName, 1, SiblingSecret);

        JsonObject document = Examples.RegistryWithSecondEntry();
        if (next == "drops the app")
        {
            document["apps"]!.AsArray().RemoveAt(0);
        }

        Assert.Equal(RefreshOutcome.Swapped, await Poll(document.WithRevision(44)));

        Assert.Equal(OldSecret, secrets.Get(ShellRef));
        Assert.Equal(2, ssm.ReadsOf(ShellName + ":1"));
    }

    /// <summary>As #1605 has it for every reference a candidate read: kept only while the candidate is refused.</summary>
    [Fact]
    public async Task A_replacement_is_forgotten_once_a_poll_ends_other_than_refused_for_its_secrets()
    {
        JsonObject candidate = await RefuseWithShellReplaced();
        Assert.Equal(RefreshOutcome.Rejected, await Poll(new JsonObject()));

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await Poll(candidate));

        Assert.Equal(3, ssm.ReadsOf(ShellName + ":1"));
    }

    /// <summary>
    /// A failed read for a replaced client is not held against the client it would have replaced: an app
    /// a cold start left out still joins once a document names its first client again.
    /// </summary>
    [Fact]
    public async Task A_failed_read_for_a_replaced_client_does_not_keep_a_left_out_app_out()
    {
        ssm.Delete(App2FragmentName, 1);
        await GoLive(Examples.RegistryWithSecondEntry());
        Assert.Equal(["app2"], source.LeftOut);
        ssm.Delete(App2Name, 1);
        Assert.Equal(RefreshOutcome.SecretsUnreadable, await Poll(
            Examples.RegistryWithSecondEntry(app2 => app2["oauth"]!["clientId"] = "replaced-app2").WithRevision(43)));

        ssm.Put(App2FragmentName, 1, SiblingSecret);
        Assert.Equal(RefreshOutcome.Swapped, await Poll(Examples.RegistryWithSecondEntry().WithRevision(44)));

        Assert.Empty(source.LeftOut);
        Assert.Equal(SiblingSecret, secrets.Get(App2Ref));
    }

    /// <summary>
    /// app1 is live and its shell's client is replaced in a candidate refused because app2's fragment
    /// has no secret. Returns the candidate.
    /// </summary>
    private async Task<JsonObject> RefuseWithShellReplaced()
    {
        ssm.Put(ShellName, 1, OldSecret);
        await GoLive(Examples.Registry());
        ssm.Put(ShellName, 1, NewSecret);
        ssm.Delete(App2FragmentName, 1);
        JsonObject candidate = Examples.RegistryWithSecondEntry();
        Examples.Entry(candidate, 0)["oauth"]!["clientId"] = "replaced-1";
        Assert.Equal(RefreshOutcome.SecretsUnreadable, await Poll(candidate.WithRevision(43)));
        Assert.Equal(OldSecret, secrets.Get(ShellRef));
        return candidate;
    }

    private static void FragmentClient(JsonObject entry) =>
        entry["fragments"]![0]!["oauth"]!["clientId"] = "replaced-reports";

    private static void ShareTheShellsReference(JsonObject entry, string fragmentClient)
    {
        JsonNode oauth = entry["fragments"]![0]!["oauth"]!;
        oauth["clientId"] = fragmentClient;
        oauth["clientSecretRef"] = ShellRef;
    }

    private static JsonObject ShellClient(int revision, string clientId) =>
        Examples.RegistryEntry(entry => entry["oauth"]!["clientId"] = clientId).WithRevision(revision);

    private async Task GoLive(JsonObject document) => Assert.Equal(RefreshOutcome.Swapped, await Poll(document));

    /// <summary>Puts the document in the store and runs one poll.</summary>
    private async Task<RefreshOutcome> Poll(JsonObject document)
    {
        StoredObject? current = await store.GetAsync(Key, null, Ct);
        current?.Body?.Dispose();
        using MemoryStream body = new(Encoding.UTF8.GetBytes(document.ToJsonString()));
        Assert.True(await store.PutAsync(Key, body, current?.ETag, Ct));
        return await source.RefreshAsync(Ct);
    }

    private void AssertNoSecretLogged()
    {
        Assert.NotEmpty(logs.Lines);
        Assert.DoesNotContain(logs.Lines, line => line.Text.Contains("canary-", StringComparison.Ordinal));
    }
}
