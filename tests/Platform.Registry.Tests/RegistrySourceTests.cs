using System.Collections.Frozen;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Amazon.SimpleSystemsManagement;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Registry.Tests;

/// <summary>
/// Plan row 2.2: conditional GET, secret preload, validate, swap, then notify. Any failure keeps the
/// last good snapshot; at a cold start an app whose secret cannot be read is left out and reported;
/// nothing is ready until the first valid snapshot. Driven one poll at a time through
/// <see cref="RegistrySource.RefreshAsync"/>, against the Platform.Testing doubles.
/// </summary>
public sealed class RegistrySourceTests
{
    private const string Key = "registry/registry.json";
    private const string App1Ref = "ssm:/spa-platform/poc/apps/app1/client-secret:1";
    private const string App2Ref = "ssm:/spa-platform/poc/apps/app2/client-secret:1";
    private const string App1ReportsRef = "ssm:/spa-platform/poc/apps/app1/fragments/reports/client-secret:1";
    private const string App2ReportsRef = "ssm:/spa-platform/poc/apps/app2/fragments/reports/client-secret:1";

    // Canaries: a secret value must never reach a log line (N-16).
    private const string App1Secret = "canary-app1-secret-value";
    private const string App2Secret = "canary-app2-secret-value";
    private const string App1ReportsSecret = "canary-app1-reports-secret-value";
    private const string App2ReportsSecret = "canary-app2-reports-secret-value";

    private readonly RecordingObjectStore store = new(new InMemoryObjectStore());
    private readonly FakeClientSecretSource secrets = new() { [App1Ref] = App1Secret, [App1ReportsRef] = App1ReportsSecret };
    private readonly CapturedLog logs = new();
    private readonly LiveRegistry registry;
    private readonly RegistrySource source;

    public RegistrySourceTests()
    {
        registry = new LiveRegistry(logs.CreateLogger<LiveRegistry>());
        source = new RegistrySource(store, secrets, Examples.Policy(), registry, Key, logs.CreateLogger<RegistrySource>());
    }

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void Before_any_document_is_read_nothing_is_live()
    {
        // contracts/pipeline.md, Health endpoints: /readyz is 503 before a snapshot. Revision 0 is that
        // state: a document's revision is at least 1 (registry.schema.json).
        Assert.Equal(0, registry.Current.Revision);
        Assert.Empty(registry.Current.ByHost);
        Assert.Empty(registry.Current.ByAppId);
        Assert.Same(LiveRegistry.NoSnapshot, registry.Current);
    }

    [Fact]
    public async Task A_valid_document_at_cold_start_goes_live_and_notifies_after_the_swap()
    {
        await Publish(Examples.Registry());
        List<(RegistrySnapshot Old, RegistrySnapshot New, RegistrySnapshot CurrentDuringCallback)> seen = [];
        using IDisposable _ = registry.OnSwapped((old, next) => seen.Add((old, next, registry.Current)));

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal(42, registry.Current.Revision);
        Assert.Equal(store.LastETag, registry.Current.ETag);
        Assert.Equal("app1", registry.Current.ByHost["app1.spa-poc.test:8443"].AppId);
        var (old, next, during) = Assert.Single(seen);
        Assert.Same(LiveRegistry.NoSnapshot, old);
        Assert.Same(registry.Current, next);
        // IRegistry.OnSwapped: raised after the swap, never before.
        Assert.Same(next, during);
    }

    [Fact]
    public async Task Secrets_are_preloaded_before_the_swap_with_each_fragment_beside_its_shell()
    {
        // A fragment's code exchange on /signin-oidc/{fragmentId} reads its secret with Get, which does
        // no I/O (#1538). Mutation: preload only app.OAuth.ClientSecretRef in TryPreloadAsync, as before
        // #1538, and no fragment's reference is preloaded, so both entries are left out and the poll
        // is not a swap.
        await Publish(Examples.RegistryWithSecondEntry());
        secrets[App2Ref] = App2Secret;
        secrets[App2ReportsRef] = App2ReportsSecret;

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal([App1Ref, App1ReportsRef, App2Ref, App2ReportsRef], secrets.Preloaded.Order(StringComparer.Ordinal));
        Assert.Equal(App1ReportsSecret, secrets.Get(Assert.Single(registry.Current.ByAppId["app1"].Fragments).OAuth.ClientSecretRef));
        Assert.Equal(App2ReportsSecret, secrets.Get(Assert.Single(registry.Current.ByAppId["app2"].Fragments).OAuth.ClientSecretRef));
        Assert.DoesNotContain(logs.Lines, line =>
            line.Text.Contains(App1ReportsSecret, StringComparison.Ordinal) || line.Text.Contains(App2ReportsSecret, StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_missing_registry_object_leaves_the_gateway_not_ready()
    {
        Assert.Equal(RefreshOutcome.Missing, await source.RefreshAsync(Ct));

        Assert.Same(LiveRegistry.NoSnapshot, registry.Current);
        Assert.Contains(logs.Lines, line => line.Text.Contains(Key, StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_bad_first_document_leaves_the_gateway_not_ready()
    {
        await Publish(Examples.RegistryEntry(entry => entry["host"] = "app1.elsewhere.test"));

        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));

        Assert.Same(LiveRegistry.NoSnapshot, registry.Current);
    }

    [Fact]
    public async Task A_document_that_is_not_json_changes_nothing()
    {
        RegistrySnapshot live = await GoLive(Examples.Registry());
        CountSwaps();
        await Replace("{\"schemaVersion\": 1, \"revision\": 43, \"apps\": [");

        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));

        Assert.Same(live, registry.Current);
        Assert.Equal(0, swaps);
        Assert.Contains(logs.Lines, line => line.Text.Contains(RegistryRules.NotJson, StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_document_that_breaks_a_rule_changes_nothing()
    {
        RegistrySnapshot live = await GoLive(Examples.Registry());
        CountSwaps();
        await Replace(Examples.RegistryWithSecondEntry(second => second["host"] = "app1.spa-poc.test:8443")
            .WithRevision(43));

        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));

        Assert.Same(live, registry.Current);
        Assert.Equal(0, swaps);
        Assert.Contains(logs.Lines, line => line.Text.Contains(RegistryRules.DuplicateHost, StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_document_with_a_punycode_host_changes_nothing()
    {
        RegistrySnapshot live = await GoLive(Examples.Registry());
        CountSwaps();

        // The only thing wrong with the document: app1's secrets are readable, and its revision rises.
        await Replace(Examples.RegistryEntry(e => e["host"] = "xn--bcher-kva.spa-poc.test:8443").WithRevision(43));

        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));

        Assert.Same(live, registry.Current);
        Assert.Equal(0, swaps);
        Assert.Contains(logs.Lines, line => line.Text.Contains(RegistryRules.PunycodeHost, StringComparison.Ordinal)
            && line.Text.Contains("/apps/0/host", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_document_whose_revision_does_not_rise_changes_nothing()
    {
        RegistrySnapshot live = await GoLive(Examples.Registry());
        CountSwaps();
        await Replace(Examples.RegistryWithSecondEntry());   // still revision 42

        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));

        Assert.Same(live, registry.Current);
        Assert.Equal(0, swaps);
    }

    [Fact]
    public async Task A_newer_valid_document_replaces_the_live_one()
    {
        RegistrySnapshot live = await GoLive(Examples.Registry());
        secrets[App2Ref] = App2Secret;
        secrets[App2ReportsRef] = App2ReportsSecret;
        await Replace(Examples.RegistryWithSecondEntry().WithRevision(43));
        List<(long Old, long New)> seen = [];
        using IDisposable _ = registry.OnSwapped((old, next) => seen.Add((old.Revision, next.Revision)));

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal(43, registry.Current.Revision);
        Assert.Equal(2, registry.Current.ByAppId.Count);
        Assert.Equal([(42L, 43L)], seen);
        Assert.NotSame(live, registry.Current);
    }

    [Fact]
    public async Task An_unchanged_document_costs_no_body_no_validation_and_no_preload()
    {
        await GoLive(Examples.Registry());
        int preloads = secrets.Preloaded.Count;

        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));

        Assert.Equal(registry.Current.ETag, store.Reads[^1].IfNoneMatch);
        Assert.True(store.Reads[^1].NotModified);
        Assert.Equal(preloads, secrets.Preloaded.Count);
    }

    [Fact]
    public async Task A_rejected_document_is_not_read_again_until_it_changes()
    {
        await GoLive(Examples.Registry());
        await Replace("not json");
        await source.RefreshAsync(Ct);
        string rejected = store.LastETag;

        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));

        Assert.Equal(rejected, store.Reads[^1].IfNoneMatch);
        Assert.Equal(42, registry.Current.Revision);
    }

    [Fact]
    public async Task A_store_failure_keeps_the_last_good_snapshot()
    {
        RegistrySnapshot live = await GoLive(Examples.Registry());
        store.FailNextRead = new IOException("the network went away");

        Assert.Equal(RefreshOutcome.Failed, await source.RefreshAsync(Ct));

        Assert.Same(live, registry.Current);
    }

    /// <summary>
    /// A refused read is never "no registry" (change request
    /// contracts/changes/issue-381-object-read-refusal.md, item 1): before the first snapshot it is a
    /// failure, and the gateway stays not ready. The store is the deployed shape, a GetObject-only role
    /// over a bucket with no registry object, which the in-memory double's refusal mode models.
    ///
    /// Mutation: in <c>RefreshOnceAsync</c>, catch <see cref="ObjectReadRefusedException"/> and return
    /// <see cref="RefreshOutcome.Missing"/>, and this fails on the outcome (as does the test below).
    /// </summary>
    [Fact]
    public async Task A_refused_read_before_the_first_snapshot_is_a_failure_and_nothing_goes_live()
    {
        RegistrySource refusing = new(
            new InMemoryObjectStore(MissingKeyAnswer.AmbiguousRefusal), secrets, Examples.Policy(), registry, Key,
            logs.CreateLogger<RegistrySource>());
        CountSwaps();

        Assert.Equal(RefreshOutcome.Failed, await refusing.RefreshAsync(Ct));

        Assert.Same(LiveRegistry.NoSnapshot, registry.Current);
        Assert.Equal(0, swaps);
        Assert.Contains(logs.Lines, line => line.Text.Contains(nameof(ObjectReadRefusedException), StringComparison.Ordinal));
    }

    /// <summary>
    /// After a working snapshot, a refused read keeps it: the revision that was live stays live, as for
    /// any other store failure. Mutation: as above, and this fails on the outcome.
    /// </summary>
    [Fact]
    public async Task A_refused_read_after_a_working_snapshot_is_a_failure_and_the_live_revision_stays()
    {
        RegistrySnapshot live = await GoLive(Examples.Registry());
        CountSwaps();
        store.FailNextRead = new ObjectReadRefusedException(Key, innerException: null);

        Assert.Equal(RefreshOutcome.Failed, await source.RefreshAsync(Ct));

        Assert.Same(live, registry.Current);
        Assert.Equal(42, registry.Current.Revision);
        Assert.Equal(0, swaps);
    }

    [Fact]
    public async Task One_unreadable_secret_at_cold_start_costs_one_app_not_all()
    {
        // app2's secret is never set, so it cannot be read.
        await Publish(Examples.RegistryWithSecondEntry());

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal(42, registry.Current.Revision);
        Assert.Equal(["app1"], registry.Current.ByAppId.Keys);
        Assert.Equal(["app1.spa-poc.test:8443"], registry.Current.ByHost.Keys);
        Assert.Equal(["app2"], source.LeftOut);
        // Reported by app and by reference, never by value.
        Assert.Contains(logs.Lines, line => line.Text.Contains("app2", StringComparison.Ordinal) && line.Text.Contains(App2Ref, StringComparison.Ordinal));
        Assert.DoesNotContain(logs.Lines, line => line.Text.Contains(App1Secret, StringComparison.Ordinal));
    }

    [Fact]
    public async Task An_app_left_out_at_cold_start_joins_once_its_secret_can_be_read()
    {
        await Publish(Examples.RegistryWithSecondEntry());
        await source.RefreshAsync(Ct);
        RegistrySnapshot partial = registry.Current;
        secrets[App2Ref] = App2Secret;
        secrets[App2ReportsRef] = App2ReportsSecret;
        List<(RegistrySnapshot Old, RegistrySnapshot New)> seen = [];
        using IDisposable _ = registry.OnSwapped((old, next) => seen.Add((old, next)));

        // The document has not changed, so the read is a 304; the retry is of the secret alone.
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.True(store.Reads[^1].NotModified);
        Assert.Equal(["app1", "app2"], registry.Current.ByAppId.Keys.Order(StringComparer.Ordinal));
        Assert.Equal(42, registry.Current.Revision);
        Assert.Empty(source.LeftOut);
        Assert.Same(partial, Assert.Single(seen).Old);
        // The only test where app2's secret has a value: it must not reach a log line either (N-16).
        Assert.DoesNotContain(logs.Lines, line => line.Text.Contains(App2Secret, StringComparison.Ordinal));

        // Complete now, so the next unchanged poll is a plain 304 again.
        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
    }

    [Fact]
    public async Task An_unreadable_fragment_secret_at_cold_start_leaves_its_entry_out_until_it_reads()
    {
        // #961's Composition names no rule for a fragment's secret, so the shell's holds (#1538): an
        // entry that cannot read a secret it needs is left out and reported by reference, and joins
        // on a retry once it reads. Mutation: in Partition, read only app.OAuth.ClientSecretRef, and
        // app2 goes live at the first poll with a fragment that cannot sign in. Mutation: preload
        // only the shells' references on the retry (RetryLeftOutAsync), and the retry's preload
        // assertion fails (the swap and the retry share TryPreloadAsync, so make it at the retry's
        // call: pass cold.LeftOut.Select(app => app with { Fragments = [] })).
        await Publish(Examples.RegistryWithSecondEntry());
        secrets[App2Ref] = App2Secret;

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal(["app1"], registry.Current.ByAppId.Keys);
        Assert.Equal(["app2"], source.LeftOut);
        // On the line's state, not its text: the reference already spells "app2" and "reports", so
        // only the structured FragmentId can fail when the template drops the fragment's id.
        Assert.Contains(logs.Lines, line =>
            line.State.Contains(new KeyValuePair<string, object?>("AppId", "app2"))
            && line.State.Contains(new KeyValuePair<string, object?>("FragmentId", "reports"))
            && line.State.Contains(new KeyValuePair<string, object?>("Reference", App2ReportsRef)));

        int before = secrets.Preloaded.Count;
        secrets[App2ReportsRef] = App2ReportsSecret;

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.True(store.Reads[^1].NotModified);
        Assert.Equal([App2Ref, App2ReportsRef], secrets.Preloaded.Skip(before).Order(StringComparer.Ordinal));
        Assert.Equal(["app1", "app2"], registry.Current.ByAppId.Keys.Order(StringComparer.Ordinal));
        Assert.Equal(App2ReportsSecret, secrets.Get(Assert.Single(registry.Current.ByAppId["app2"].Fragments).OAuth.ClientSecretRef));
        Assert.Empty(source.LeftOut);
        Assert.DoesNotContain(logs.Lines, line =>
            line.Text.Contains(App2Secret, StringComparison.Ordinal) || line.Text.Contains(App2ReportsSecret, StringComparison.Ordinal));
    }

    /// <summary>
    /// contracts/http-contract.md, the Parameter Store rows: one Warning per app or fragment that names
    /// an unreadable secret, naming the app, the fragment and the reference, never the value, on the line
    /// stdout carries (#2029). The whole message is asserted, since its reason quotes the reference too
    /// and a search for the reference alone passes while the message's own is redacted. Mutation: name
    /// either message's hole <c>SecretRef</c> again, and both rows read <c>[redacted]</c> there.
    /// </summary>
    [Theory]
    [InlineData("failure", "InternalServerError")]
    [InlineData("deadline", "deadline_exceeded")]
    public async Task The_rendered_app_and_fragment_warnings_name_the_reference_when_a_read_fails_or_times_out(string fault, string reason)
    {
        using RenderedLog rendered = new();
        FakeTimeProvider clock = TestClock.New();
        StubParameterStore ssm = new();
        ssm.Put(Parameter(App1Ref), 1, App1Secret);
        ssm.Put(Parameter(App1ReportsRef), 1, App1ReportsSecret);
        List<Stall> stalls = [];
        foreach (string unreadable in new[] { App2Ref, App2ReportsRef })
        {
            string selector = Parameter(unreadable) + ":1";
            if (fault == "failure")
            {
                ssm.FailWith(selector, () => new AmazonSimpleSystemsManagementException($"value {App2Secret} rejected") { ErrorCode = reason });
            }
            else
            {
                Stall stall = new();
                stalls.Add(stall);
                ssm.StallOn(selector, stall);
            }
        }

        ParameterStoreClientSecretSource parameters = new(ssm, rendered.CreateLogger<ParameterStoreClientSecretSource>(), clock);
        RegistrySource polled = new(store, parameters, Examples.Policy(), registry, Key, rendered.CreateLogger<RegistrySource>(), clock);
        await Publish(Examples.RegistryWithSecondEntry());

        Task<RefreshOutcome> poll = polled.RefreshAsync(Ct);
        foreach (Stall stall in stalls)
        {
            await stall.Entered.WaitAsync(TimeSpan.FromSeconds(10), Ct);
        }

        clock.Advance(ParameterStoreClientSecretSource.SecretLoadDeadline);

        Assert.Equal(RefreshOutcome.Swapped, await poll.WaitAsync(TimeSpan.FromSeconds(10), Ct));
        Assert.Equal(["app2"], polled.LeftOut);
        foreach (string value in new[] { App1Secret, App1ReportsSecret, App2Secret })
        {
            Assert.All(rendered.Lines, line => Assert.DoesNotContain(value, line, StringComparison.Ordinal));
        }

        string Why(string secretRef) =>
            $"Client secret '{secretRef}' could not be read ({reason}). The app it belongs to is left out of the snapshot.";
        IReadOnlyList<JsonElement> warnings = rendered.WarningsOf<RegistrySource>();
        Assert.Equal(
            [
                $"App app2 in registry revision 42: client secret {App2Ref} could not be read. {Why(App2Ref)}",
                $"App app2 in registry revision 42: fragment reports's client secret {App2ReportsRef} could not be read. {Why(App2ReportsRef)}",
            ],
            warnings.Select(line => line.GetProperty("msg").GetString()));
        Assert.Equal([App2Ref, App2ReportsRef], warnings.Select(line => line.GetProperty("reference").GetString()));
        Assert.Equal("reports", warnings[1].GetProperty("fragment_id").GetString());

        static string Parameter(string secretRef) => secretRef["ssm:".Length..^":1".Length];
    }

    [Fact]
    public async Task An_unreadable_fragment_secret_in_a_new_document_keeps_the_live_snapshot_whole()
    {
        // D3, for a fragment's secret as for a shell's (#1538). Mutation: in Partition, read only
        // app.OAuth.ClientSecretRef, and revision 43 replaces the live snapshot.
        RegistrySnapshot live = await GoLive(Examples.Registry());
        CountSwaps();
        secrets[App2Ref] = App2Secret;
        await Replace(Examples.RegistryWithSecondEntry().WithRevision(43));

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));

        Assert.Same(live, registry.Current);
        Assert.Equal(0, swaps);
        Assert.Contains(logs.Lines, line => line.Text.Contains(App2ReportsRef, StringComparison.Ordinal));
    }

    [Fact]
    public async Task An_app_still_unreadable_on_retry_stays_out_without_a_swap()
    {
        await Publish(Examples.RegistryWithSecondEntry());
        await source.RefreshAsync(Ct);
        RegistrySnapshot partial = registry.Current;
        CountSwaps();

        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));

        Assert.Same(partial, registry.Current);
        Assert.Equal(0, swaps);
        Assert.Equal(["app2"], source.LeftOut);
    }

    [Fact]
    public async Task Every_secret_unreadable_at_cold_start_leaves_the_gateway_not_ready()
    {
        // Decided by implementer: a document that names apps, none of which can go live, is not a
        // snapshot worth serving. Staying not ready keeps the ALB on the tasks that still work.
        FakeClientSecretSource none = new();
        RegistrySource coldSource = new(store, none, Examples.Policy(), registry, Key, logs.CreateLogger<RegistrySource>());
        await Publish(Examples.RegistryWithSecondEntry());

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await coldSource.RefreshAsync(Ct));

        Assert.Same(LiveRegistry.NoSnapshot, registry.Current);
    }

    [Fact]
    public async Task A_document_with_no_apps_is_a_valid_snapshot()
    {
        // contracts/README.md: an empty apps array is a valid document. Refusing to deploy against
        // one is task 1.7's rule, not the gateway's.
        await Publish(Examples.Registry(document => document["apps"] = new JsonArray()));

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal(42, registry.Current.Revision);
        Assert.Empty(registry.Current.ByAppId);
    }

    [Fact]
    public async Task An_unreadable_secret_in_a_new_document_keeps_the_live_snapshot_whole()
    {
        // contracts/README.md, clientSecretRef: a snapshot that cannot read one is rejected and the
        // live snapshot stays (D3: a snapshot with a missing secret never replaces a working one).
        RegistrySnapshot live = await GoLive(Examples.Registry());
        CountSwaps();
        await Replace(Examples.RegistryWithSecondEntry().WithRevision(43));

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));

        Assert.Same(live, registry.Current);
        Assert.Equal(0, swaps);
        Assert.Contains(logs.Lines, line => line.Text.Contains(App2Ref, StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_document_rejected_for_its_secrets_is_tried_again_on_the_next_poll()
    {
        await GoLive(Examples.Registry());
        await Replace(Examples.RegistryWithSecondEntry().WithRevision(43));
        await source.RefreshAsync(Ct);
        secrets[App2Ref] = App2Secret;
        secrets[App2ReportsRef] = App2ReportsSecret;

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal(43, registry.Current.Revision);
        Assert.Equal(2, registry.Current.ByAppId.Count);
    }

    [Fact]
    public async Task A_subscriber_that_throws_stops_neither_the_swap_nor_the_others()
    {
        await Publish(Examples.Registry());
        bool second = false;
        using IDisposable a = registry.OnSwapped((_, _) => throw new InvalidOperationException("evictor failed"));
        using IDisposable b = registry.OnSwapped((_, _) => second = true);

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.True(second);
        Assert.Equal(42, registry.Current.Revision);
        Assert.Contains(logs.Lines, line => line.Text.Contains("evictor failed", StringComparison.Ordinal));
    }

    [Fact]
    public async Task An_unsubscribed_callback_is_not_called()
    {
        await Publish(Examples.Registry());
        bool called = false;
        registry.OnSwapped((_, _) => called = true).Dispose();

        await source.RefreshAsync(Ct);

        Assert.False(called);
    }

    [Fact]
    public async Task Concurrent_readers_never_see_a_partial_snapshot()
    {
        // Revision r names r apps, app1 to app{r}, each under its own host. A reader that ever saw a
        // snapshot whose two indexes disagree with each other or with its revision saw a partial one.
        const int Revisions = 40;
        for (int r = 1; r <= Revisions; r++)
        {
            secrets[$"ssm:/spa-platform/poc/apps/app{r}/client-secret:1"] = $"value-{r}";
        }

        using CancellationTokenSource stop = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        List<string> faults = [];
        int reads = 0;
        Task[] readers = [.. Enumerable.Range(0, 4).Select(_ => Task.Run(() =>
        {
            while (!stop.IsCancellationRequested)
            {
                RegistrySnapshot snapshot = registry.Current;
                Interlocked.Increment(ref reads);
                string? fault = Inconsistency(snapshot);
                if (fault is not null)
                {
                    lock (faults)
                    {
                        faults.Add(fault);
                    }
                }
            }
        }))];

        for (int r = 1; r <= Revisions; r++)
        {
            await Replace(Numbered(r));
            Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        }

        await stop.CancelAsync();
        await Task.WhenAll(readers);

        Assert.Empty(faults);
        Assert.True(reads > Revisions, $"the readers ran only {reads} times");
        Assert.Equal(Revisions, registry.Current.Revision);
    }

    [Fact]
    public void The_consistency_check_above_can_fail()
    {
        // An assertion must be able to fail (CODING_STANDARDS.md): a torn snapshot, whose indexes
        // disagree, is reported by the same check the concurrency test applies.
        AppDefinition app1 = TestApps.Entry("app1");
        AppDefinition app2 = TestApps.Entry("app2");
        RegistrySnapshot torn = new(2, "\"x\"",
            new Dictionary<string, AppDefinition> { [app1.Host] = app1 }.ToFrozenDictionary(),
            new Dictionary<string, AppDefinition> { [app1.AppId] = app1, [app2.AppId] = app2 }.ToFrozenDictionary());
        RegistrySnapshot whole = new(2, "\"x\"",
            new Dictionary<string, AppDefinition> { [app1.Host] = app1, [app2.Host] = app2 }.ToFrozenDictionary(),
            new Dictionary<string, AppDefinition> { [app1.AppId] = app1, [app2.AppId] = app2 }.ToFrozenDictionary());

        Assert.NotNull(Inconsistency(torn));
        Assert.Null(Inconsistency(whole));
    }

    private static string? Inconsistency(RegistrySnapshot snapshot)
    {
        long apps = snapshot.Revision;
        if (snapshot.ByAppId.Count != apps || snapshot.ByHost.Count != apps)
        {
            return $"revision {snapshot.Revision} with {snapshot.ByAppId.Count} appIds and {snapshot.ByHost.Count} hosts";
        }

        foreach (AppDefinition app in snapshot.ByAppId.Values)
        {
            if (!snapshot.ByHost.TryGetValue(app.Host, out AppDefinition? byHost) || !ReferenceEquals(byHost, app))
            {
                return $"revision {snapshot.Revision}: {app.AppId} is not under its own host";
            }
        }

        return null;
    }

    private int swaps;

    private void CountSwaps()
    {
        swaps = 0;
        registry.OnSwapped((_, _) => swaps++);
    }

    private static JsonObject Numbered(int revision) => Examples.Registry(document =>
    {
        JsonObject template = Examples.Entry(document, 0);
        JsonArray apps = [];
        for (int i = 1; i <= revision; i++)
        {
            JsonObject entry = template.DeepClone().AsObject();
            entry["appId"] = $"app{i}";
            entry["host"] = $"app{i}.spa-poc.test:8443";
            entry["oauth"]!["clientId"] = $"{i}example23456789";
            entry["oauth"]!["clientSecretRef"] = $"ssm:/spa-platform/poc/apps/app{i}/client-secret:1";

            // A fragment's client id is unique across every shell and every fragment, too.
            entry["fragments"]![0]!["oauth"]!["clientId"] = $"{i}example-reports";
            apps.Add(entry);
        }

        document["apps"] = apps;
        document["revision"] = revision;
    });

    private async Task<RegistrySnapshot> GoLive(JsonObject document)
    {
        await Publish(document);
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        return registry.Current;
    }

    private Task Publish(JsonObject document) => Replace(document.ToJsonString());

    private Task Replace(JsonObject document) => Replace(document.ToJsonString());

    private async Task Replace(string text)
    {
        StoredObject? current = await store.Inner.GetAsync(Key, null, Ct);
        current?.Body?.Dispose();
        using MemoryStream body = new(Encoding.UTF8.GetBytes(text));
        Assert.True(await store.Inner.PutAsync(Key, body, current?.ETag, Ct));
    }
}

internal static class RegistryDocumentExtensions
{
    public static JsonObject WithRevision(this JsonObject document, long revision)
    {
        document["revision"] = revision;
        return document;
    }
}
