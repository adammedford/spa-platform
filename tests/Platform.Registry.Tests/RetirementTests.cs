using System.Diagnostics.Metrics;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Registry.Tests;

/// <summary>
/// #1759, retired secret versions (decided on #1583 Q1 to Q5, #1605 C6 and the session decision of
/// 2026-12-14): the Parameter Store source keeps the references the live registry needs in
/// <c>values</c>, moves one that left the active set to <c>retiring</c> at the end of a poll, and drops
/// it once two minutes have passed. Driven through <see cref="RegistrySource.RefreshAsync"/> over the
/// real source, <see cref="StubParameterStore"/> counting its reads, on <see cref="TestClock"/>.
/// </summary>
public sealed class RetirementTests
{
    private const string Key = "registry/registry.json";
    private const string App1Name = "/spa-platform/poc/apps/app1/client-secret";
    private const string App1ReportsName = "/spa-platform/poc/apps/app1/fragments/reports/client-secret";
    private const string App2Name = "/spa-platform/poc/apps/app2/client-secret";
    private const string App2ReportsName = "/spa-platform/poc/apps/app2/fragments/reports/client-secret";
    private const string App1Ref = "ssm:" + App1Name + ":1";
    private const string App1V2Ref = "ssm:" + App1Name + ":2";
    private const string App2Ref = "ssm:" + App2Name + ":1";
    private const string App2ReportsRef = "ssm:" + App2ReportsName + ":1";

    private const string App1Secret = "canary-app1-v1";
    private const string App2Secret = "canary-app2-v1";

    private static readonly TimeSpan Grace = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan Tick = TimeSpan.FromMilliseconds(1);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private readonly FakeTimeProvider clock = TestClock.New();
    private readonly CapturedLog logs = new();
    private readonly StubParameterStore ssm = new();
    private readonly SwitchableObjectStore store = new(new InMemoryObjectStore());
    private readonly ParameterStoreClientSecretSource secrets;
    private readonly LiveRegistry registry;
    private readonly RegistrySource source;

    public RetirementTests()
    {
        ssm.Put(App1Name, 1, App1Secret);
        ssm.Put(App1Name, 2, "canary-app1-v2");
        ssm.Put(App1ReportsName, 1, "canary-app1-reports-v1");
        ssm.Put(App2Name, 1, App2Secret);
        ssm.Put(App2ReportsName, 1, "canary-app2-reports-v1");
        secrets = new ParameterStoreClientSecretSource(ssm, logs.CreateLogger<ParameterStoreClientSecretSource>(), clock);
        registry = new LiveRegistry(logs.CreateLogger<LiveRegistry>());
        source = new RegistrySource(store, secrets, Examples.Policy(), registry, Key, logs.CreateLogger<RegistrySource>(), clock);
    }

    public static TheoryData<string> Departures => ["rotation", "removal"];

    /// <summary>
    /// A reference the swap left behind answers for two minutes, then the next poll, a 304, evicts it.
    /// Mutations: RetirementGrace at 3 minutes, and the reference is still held after the last poll
    /// (failed 2 of 2); drop the prune from PollEnded, the same; skip EndPoll on a 304, the same;
    /// RetirementGrace at 1 minute, and Get throws a millisecond early.
    /// </summary>
    [Theory]
    [MemberData(nameof(Departures))]
    public async Task An_outgoing_reference_answers_for_two_minutes_and_a_304_poll_after_that_evicts_it(string departure)
    {
        string outgoing;
        string secret;
        if (departure == "rotation")
        {
            await GoLive(Examples.Registry());
            await Replace(WithApp1Ref(App1V2Ref).WithRevision(43));
            (outgoing, secret) = (App1Ref, App1Secret);
        }
        else
        {
            await GoLive(Examples.RegistryWithSecondEntry());
            await Replace(Examples.Registry().WithRevision(43));
            (outgoing, secret) = (App2Ref, App2Secret);
        }

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        Assert.Equal(SecretTier.Retiring, secrets.TierOf(outgoing));
        Assert.Equal(secret, secrets.Get(outgoing));

        clock.Advance(Grace - Tick);
        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
        Assert.Equal(secret, secrets.Get(outgoing));

        clock.Advance(Tick);
        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));

        // The poll evicted it, before any read asked.
        Assert.Equal(SecretTier.None, secrets.TierOf(outgoing));
        InvalidOperationException ex = Assert.Throws<InvalidOperationException>(() => secrets.Get(outgoing));
        Assert.Contains("was not preloaded", ex.Message, StringComparison.Ordinal);
    }

    /// <summary>
    /// A rollback inside the grace to a version deleted since reads Parameter Store again, fails the
    /// candidate as a new instance would, and leaves the retired copy for requests on the outgoing
    /// snapshot until the grace ends. Mutations: skip retiring as well as values in PreloadAsync, and
    /// the read count stays 1 and the rollback swaps (failed); check retiring before failures in Get,
    /// and the candidate's partition passes from the retired copy (failed).
    /// </summary>
    [Fact]
    public async Task A_rollback_to_a_deleted_version_inside_the_grace_reads_again_and_fails_the_candidate()
    {
        await GoLive(Examples.Registry());
        await Replace(WithApp1Ref(App1V2Ref).WithRevision(43));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        ssm.Delete(App1Name, 1);
        await Replace(Examples.Registry().WithRevision(44));

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));

        Assert.Equal(2, ssm.ReadsOf(App1Name + ":1"));
        Assert.Equal(43, registry.Current.Revision);
        // The poll pruned the failure, so the outgoing snapshot's requests keep their grace.
        Assert.Equal(SecretTier.Retiring, secrets.TierOf(App1Ref));
        Assert.Equal(App1Secret, secrets.Get(App1Ref));

        clock.Advance(Grace);
        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));

        Assert.Equal(SecretTier.None, secrets.TierOf(App1Ref));
        Assert.Throws<InvalidOperationException>(() => secrets.Get(App1Ref));
    }

    /// <summary>A rollback to a version still readable reads it again and returns it to values.</summary>
    [Fact]
    public async Task A_rollback_to_a_readable_version_inside_the_grace_reads_it_again_into_values()
    {
        await GoLive(Examples.Registry());
        await Replace(WithApp1Ref(App1V2Ref).WithRevision(43));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        await Replace(Examples.Registry().WithRevision(44));

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal(2, ssm.ReadsOf(App1Name + ":1"));
        Assert.Equal(SecretTier.Values, secrets.TierOf(App1Ref));
        Assert.Equal(SecretTier.Retiring, secrets.TierOf(App1V2Ref));

        // Back in values, it outlives the grace.
        clock.Advance(Grace);
        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
        Assert.Equal(App1Secret, secrets.Get(App1Ref));
    }

    /// <summary>
    /// F-46's control: a reference the live registry names is read once, even across a new document
    /// that names it again for the same client and with its parameter deleted since (a replaced client:
    /// <see cref="ReplacedClientTests"/>). Mutation: leave the live snapshot's
    /// references out of the active set, and the next document reads it again (failed).
    /// </summary>
    [Fact]
    public async Task A_reference_the_live_registry_names_is_never_read_again()
    {
        await GoLive(Examples.Registry());
        ssm.Delete(App1Name, 1);
        await Replace(Examples.Registry().WithRevision(43));

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        clock.Advance(Grace);
        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
        await Replace(Examples.Registry().WithRevision(44));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Equal(1, ssm.ReadsOf(App1Name + ":1"));
        Assert.Equal(App1Secret, secrets.Get(App1Ref));
    }

    /// <summary>
    /// The readable references of an app a cold start left out are kept, and its failures are kept so
    /// it stays reported: only the unreadable one is read again on each poll. Mutation: leave
    /// partial.LeftOut's references out of the active set, and app2's shell is read on every poll.
    /// </summary>
    [Fact]
    public async Task A_left_out_apps_readable_references_are_not_read_again_on_each_poll()
    {
        ssm.Delete(App2ReportsName, 1);
        await GoLive(Examples.RegistryWithSecondEntry());
        Assert.Equal(["app2"], source.LeftOut);

        for (int poll = 0; poll < 3; poll++)
        {
            clock.Advance(Grace);
            Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
        }

        Assert.Equal(1, ssm.ReadsOf(App2Name + ":1"));
        Assert.Equal(4, ssm.ReadsOf(App2ReportsName + ":1"));
        Assert.Equal(SecretTier.Failures, secrets.TierOf(App2ReportsRef));
        Assert.Contains("could not be read", Assert.Throws<InvalidOperationException>(() => secrets.Get(App2ReportsRef)).Message, StringComparison.Ordinal);
    }

    public static TheoryData<string> LaterPolls => ["swaps", "rejects", "fails", "finds the document missing"];

    /// <summary>
    /// A candidate refused for its secrets keeps its readable references while it is refused, so they
    /// are not read again on each poll, and its failures are pruned at the end of each poll; once a
    /// later poll swaps, rejects, fails or finds the document missing, its references leave the
    /// active set. Mutations: add the candidate's references to the active set whatever the outcome,
    /// and each row fails on the tier; leave them out always, and the shell is read twice.
    /// </summary>
    [Theory]
    [MemberData(nameof(LaterPolls))]
    public async Task An_unapplied_candidates_references_stay_active_only_while_it_is_refused(string later)
    {
        await GoLive(Examples.Registry());
        ssm.Delete(App2ReportsName, 1);
        await Replace(Examples.RegistryWithSecondEntry().WithRevision(43));

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));
        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));

        Assert.Equal(1, ssm.ReadsOf(App2Name + ":1"));
        Assert.Equal(SecretTier.Values, secrets.TierOf(App2Ref));
        Assert.Equal(SecretTier.None, secrets.TierOf(App2ReportsRef));

        RefreshOutcome expected;
        switch (later)
        {
            case "swaps":
                await Replace(Examples.Registry().WithRevision(44));
                expected = RefreshOutcome.Swapped;
                break;
            case "rejects":
                await Replace("not json");
                expected = RefreshOutcome.Rejected;
                break;
            case "fails":
                store.Answer = _ => throw new IOException("the network went away");
                expected = RefreshOutcome.Failed;
                break;
            default:
                store.Answer = _ => Task.FromResult<StoredObject?>(null);
                expected = RefreshOutcome.Missing;
                break;
        }

        Assert.Equal(expected, await source.RefreshAsync(Ct));

        Assert.Equal(SecretTier.Retiring, secrets.TierOf(App2Ref));
    }

    /// <summary>
    /// <c>failures</c> keeps only the left-out apps' references at the end of a poll. Mutation: keep
    /// every failure, and app2's reference is still a failure after the refused candidate's poll.
    /// </summary>
    [Fact]
    public async Task A_refused_candidates_failure_is_pruned_at_the_end_of_its_poll()
    {
        await GoLive(Examples.Registry());
        ssm.Delete(App2Name, 1);
        await Replace(Examples.RegistryWithSecondEntry().WithRevision(43));

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));

        Assert.Equal(SecretTier.None, secrets.TierOf(App2Ref));
        Assert.Contains("was not preloaded", Assert.Throws<InvalidOperationException>(() => secrets.Get(App2Ref)).Message, StringComparison.Ordinal);
    }

    /// <summary>
    /// Eviction is silent: the poll that evicts writes no line, and nothing in the platform's meters
    /// records a measurement. Mutation: log a line in PollEnded's prune, and the line count rises.
    /// A listener is process-wide, and a test running beside this one may count a refusal (#1775), so a
    /// measurement counts only when it is recorded on this test's own flow. Mutation: count one on any
    /// <c>Platform.*</c> meter in PollEnded, and it is measured.
    /// </summary>
    [Fact]
    public async Task Eviction_writes_no_log_line_and_records_no_metric()
    {
        await GoLive(Examples.Registry());
        await Replace(WithApp1Ref(App1V2Ref).WithRevision(43));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        clock.Advance(Grace);
        int before = logs.Lines.Count;
        List<string> measured = [];
        AsyncLocal<bool> thisTest = new() { Value = true };
        void Measured(Instrument instrument)
        {
            if (thisTest.Value)
            {
                lock (measured)
                {
                    measured.Add(instrument.Name);
                }
            }
        }

        using MeterListener listener = new();
        listener.InstrumentPublished = (instrument, meters) =>
        {
            if (instrument.Meter.Name.StartsWith("Platform", StringComparison.Ordinal))
            {
                meters.EnableMeasurementEvents(instrument);
            }
        };
        listener.SetMeasurementEventCallback<long>((instrument, _, _, _) => Measured(instrument));
        listener.SetMeasurementEventCallback<double>((instrument, _, _, _) => Measured(instrument));
        listener.Start();

        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));

        Assert.Equal(SecretTier.None, secrets.TierOf(App1Ref));
        Assert.Equal(before, logs.Lines.Count);
        Assert.Empty(measured);
    }

    /// <summary>
    /// The two-argument construction the test harness uses still compiles, and its clock is the
    /// system's: a reference retired now answers, as it would not on a clock two minutes out.
    /// </summary>
    [Fact]
    public async Task Constructed_with_its_client_and_logger_alone_the_source_ages_on_the_system_clock()
    {
        ParameterStoreClientSecretSource twoArguments = new(ssm, NullLogger<ParameterStoreClientSecretSource>.Instance);
        await twoArguments.PreloadAsync([App1Ref], Ct);

        ((ISecretRetirement)twoArguments).PollEnded(new HashSet<string>(), new HashSet<string>());

        Assert.Equal(SecretTier.Retiring, twoArguments.TierOf(App1Ref));
        Assert.Equal(App1Secret, twoArguments.Get(App1Ref));
    }

    private static JsonObject WithApp1Ref(string secretRef) =>
        Examples.Registry(document => Examples.Entry(document, 0)["oauth"]!["clientSecretRef"] = secretRef);

    private async Task GoLive(JsonObject document)
    {
        await Replace(document);
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
    }

    private Task Replace(JsonObject document) => Replace(document.ToJsonString());

    private async Task Replace(string text)
    {
        StoredObject? current = await store.Inner.GetAsync(Key, null, Ct);
        current?.Body?.Dispose();
        using MemoryStream body = new(Encoding.UTF8.GetBytes(text));
        Assert.True(await store.Inner.PutAsync(Key, body, current?.ETag, Ct));
    }
}
