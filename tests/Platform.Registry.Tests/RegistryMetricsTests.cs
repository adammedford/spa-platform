using System.Diagnostics.Metrics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Registry.Tests;

/// <summary>
/// The registry's three metrics (contracts/telemetry.md, Metrics; #1775): the live revision, the age of
/// the last confirmed adoption, and the documents refused. Driven one poll at a time through the source
/// <c>AddPlatformRegistry</c> registers, and read as an exporter reads them, through a listener on that
/// host's own <see cref="IMeterFactory"/>.
/// </summary>
public sealed class RegistryMetricsTests : IDisposable
{
    private const string Key = "registry/registry.json";
    private const string App1Ref = "ssm:/spa-platform/poc/apps/app1/client-secret:1";
    private const string App1ReportsRef = "ssm:/spa-platform/poc/apps/app1/fragments/reports/client-secret:1";
    private const string App2Ref = "ssm:/spa-platform/poc/apps/app2/client-secret:1";
    private const string App2ReportsRef = "ssm:/spa-platform/poc/apps/app2/fragments/reports/client-secret:1";
    private const string Revision = "registry.revision";
    private const string Age = "registry.age_seconds";
    private const string Rejected = "registry.rejected";

    private readonly RecordingObjectStore store = new(new InMemoryObjectStore());
    private readonly FlakySecrets secrets = new() { Values = { [App1Ref] = "s3cret", [App1ReportsRef] = "s3cret-reports" } };
    private readonly FakeTimeProvider clock = TestClock.New();
    private readonly List<Point> counted = [];
    private readonly List<Point> observed = [];
    private readonly List<Instrument> instruments = [];
    private readonly MeterListener listener = new();
    private IHost host;
    private IMeterFactory meters;
    private RegistrySource source;

    public RegistryMetricsTests()
    {
        host = Build();
        meters = host.Services.GetRequiredService<IMeterFactory>();
        listener.InstrumentPublished = (instrument, subscriber) =>
        {
            // By this host's factory: a subscription by name would read every other host's points too. The
            // factory is a field because this runs for other tests' instruments as well, on their threads,
            // and may do so once this host is disposed.
            if (ReferenceEquals(instrument.Meter.Scope, meters))
            {
                instruments.Add(instrument);
                subscriber.EnableMeasurementEvents(instrument);
            }
        };
        listener.SetMeasurementEventCallback<long>((instrument, value, tags, _) => Record(instrument, value, tags));
        listener.SetMeasurementEventCallback<double>((instrument, value, tags, _) => Record(instrument, value, tags));
        listener.Start();
        source = host.Services.GetRequiredService<RegistrySource>();
    }

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        listener.Dispose();
        host.Dispose();
    }

    [Fact]
    public async Task The_revision_is_0_before_a_snapshot_is_live_and_the_live_one_after()
    {
        Assert.Equal(0, Assert.Single(Observe(Revision)).Value);

        await Replace(Examples.Registry().WithRevision(3));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Point point = Assert.Single(Observe(Revision));
        Assert.Equal(3, point.Value);
        Assert.Empty(point.Tags);
    }

    /// <summary>
    /// The gauges do not wait for the source, which the poller builds late and, when an AWS client cannot
    /// be built, never. Mutation: drop the metrics' hosted service, and nothing is published.
    /// </summary>
    [Fact]
    public async Task A_started_host_whose_source_was_never_built_reports_revision_0_and_no_age()
    {
        using IHost started = Build(configure: builder =>
        {
            builder.Services.Remove(builder.Services.Single(service => service.ImplementationType == typeof(RegistryPoller)));
            builder.Services.AddSingleton<IObjectStore>(_ => throw new InvalidOperationException("No region is configured."));
        });
        IMeterFactory meters = started.Services.GetRequiredService<IMeterFactory>();
        List<(string Name, double Value)> points = [];
        using MeterListener reader = new();
        reader.InstrumentPublished = (instrument, subscriber) =>
        {
            if (ReferenceEquals(instrument.Meter.Scope, meters))
            {
                subscriber.EnableMeasurementEvents(instrument);
            }
        };
        reader.SetMeasurementEventCallback<long>((instrument, value, _, _) => points.Add((instrument.Name, value)));
        reader.SetMeasurementEventCallback<double>((instrument, value, _, _) => points.Add((instrument.Name, value)));
        reader.Start();

        await started.StartAsync(Ct);
        reader.RecordObservableInstruments();
        await started.StopAsync(Ct);

        Assert.Equal([(Revision, 0d)], points);
    }

    [Fact]
    public async Task The_age_is_unobserved_before_the_first_full_adoption_and_0_just_after()
    {
        Assert.Empty(Observe(Age));
        Assert.Equal(RefreshOutcome.Missing, await source.RefreshAsync(Ct));
        Assert.Empty(Observe(Age));

        await Adopt(42);

        Point point = Assert.Single(Observe(Age));
        Assert.Equal(0, point.Value);
        Assert.Empty(point.Tags);
    }

    /// <summary>
    /// A partial snapshot is live, so <c>registry.revision</c> reports it, but nothing is adopted in full
    /// until the app left out joins.
    /// </summary>
    [Fact]
    public async Task The_age_is_unobserved_after_a_cold_start_that_left_an_app_out_until_the_app_joins()
    {
        await Replace(Examples.RegistryWithSecondEntry());
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        Assert.Equal(["app2"], source.LeftOut);
        Assert.Equal(42, Assert.Single(Observe(Revision)).Value);
        Assert.Empty(Observe(Age));

        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
        Assert.Empty(Observe(Age));

        // The document is live without the app, so it was applied, not refused.
        Assert.Empty(counted);

        ReadApp2();
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        Assert.Equal(0, Assert.Single(Observe(Age)).Value);
    }

    [Fact]
    public async Task A_poll_that_finds_the_live_document_unchanged_resets_the_age()
    {
        await Adopt(42);
        clock.Advance(TimeSpan.FromSeconds(15));
        Assert.Equal(15, Assert.Single(Observe(Age)).Value);

        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
        Assert.Equal(0, Assert.Single(Observe(Age)).Value);

        clock.Advance(TimeSpan.FromSeconds(7.5));
        Assert.Equal(7.5, Assert.Single(Observe(Age)).Value);
    }

    [Fact]
    public async Task A_refused_document_leaves_the_age_climbing_until_a_document_is_applied()
    {
        await Adopt(42);
        clock.Advance(TimeSpan.FromSeconds(10));
        await Replace("not json");
        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));
        Assert.Equal(10, Assert.Single(Observe(Age)).Value);

        foreach (int age in new[] { 20, 30 })
        {
            clock.Advance(TimeSpan.FromSeconds(10));
            Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
            Assert.Equal(age, Assert.Single(Observe(Age)).Value);
        }

        await Adopt(43);
        Assert.Equal(0, Assert.Single(Observe(Age)).Value);
    }

    /// <summary>
    /// The settled ETag is still the live snapshot's after a poll that failed, found nothing or could not
    /// read a secret, so only the poll's outcome tells these from a confirmation.
    /// </summary>
    [Fact]
    public async Task A_poll_that_confirms_nothing_leaves_the_age_climbing()
    {
        await Adopt(42);

        clock.Advance(TimeSpan.FromSeconds(10));
        store.FailNextRead = new IOException("the network went away");
        Assert.Equal(RefreshOutcome.Failed, await source.RefreshAsync(Ct));
        Assert.Equal(10, Assert.Single(Observe(Age)).Value);

        clock.Advance(TimeSpan.FromSeconds(10));
        await Replace(Examples.RegistryWithSecondEntry().WithRevision(43));
        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));
        Assert.Equal(20, Assert.Single(Observe(Age)).Value);
    }

    /// <summary>
    /// The contract's age is of the document in the store. An app that joins the cold start's document
    /// after a newer one was refused completes the live snapshot, but the store holds the refused one, so
    /// nothing is confirmed (decided by implementer, #1775).
    /// </summary>
    [Fact]
    public async Task An_app_that_joins_behind_a_refused_document_confirms_nothing()
    {
        await Replace(Examples.RegistryWithSecondEntry());
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        await Replace("not json");
        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));
        ReadApp2();

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        Assert.Empty(source.LeftOut);
        Assert.Equal(42, Assert.Single(Observe(Revision)).Value);
        Assert.Empty(Observe(Age));
    }

    /// <summary>
    /// S3's ETag can be a digest of the bytes, so putting the cold start's document back over a refused one
    /// can settle on the live snapshot's own ETag while an app is still out: the ETag alone does not say the snapshot
    /// is full (https://docs.aws.amazon.com/AmazonS3/latest/API/API_Object.html, ETag).
    /// </summary>
    [Fact]
    public async Task The_live_documents_own_etag_confirms_nothing_while_an_app_is_out()
    {
        byte[] cold = Encoding.UTF8.GetBytes(Examples.RegistryWithSecondEntry().ToJsonString());
        ContentTaggedStore tagged = new() { Body = cold };
        UseHost(Build(configure: builder => builder.Services.AddSingleton<IObjectStore>(tagged)));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        tagged.Body = Encoding.UTF8.GetBytes("not json");
        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));
        tagged.Body = cold;
        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));   // its revision does not rise

        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
        Assert.Equal(["app2"], source.LeftOut);
        Assert.Empty(Observe(Age));

        ReadApp2();
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        Assert.Equal(0, Assert.Single(Observe(Age)).Value);
    }

    /// <summary>A wall clock can be set back, and an age is never negative.</summary>
    [Fact]
    public async Task A_clock_set_back_reads_as_age_0()
    {
        await Adopt(42);

        clock.AdjustTime(clock.GetUtcNow() - TimeSpan.FromSeconds(30));

        Assert.Equal(0, Assert.Single(Observe(Age)).Value);
    }

    public static TheoryData<string> Refusals =>
        ["malformed", "schema", "validator", "revision that does not rise"];

    [Theory]
    [MemberData(nameof(Refusals))]
    public async Task A_refused_document_counts_one_invalid(string refusal)
    {
        await Adopt(42);
        await Replace(refusal switch
        {
            "malformed" => "{\"schemaVersion\": 1, \"revision\": 43, \"apps\": [",
            "schema" => Without("apps"),
            "validator" => Examples.RegistryWithSecondEntry(second => second["host"] = "app1.spa-poc.test:8443").WithRevision(43).ToJsonString(),
            _ => Examples.Registry().WithRevision(42).ToJsonString() + " ",
        });

        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));
        AssertCounted("invalid");

        // Not read again until it changes, so it is not refused again.
        Assert.Equal(RefreshOutcome.NotModified, await source.RefreshAsync(Ct));
        AssertCounted("invalid");
    }

    /// <summary>A host held to schemaVersion 1 plays the older build of a rollout (F-54).</summary>
    [Fact]
    public async Task A_document_above_the_schemaVersion_ceiling_counts_one_invalid()
    {
        UseHost(Build(maxSchemaVersion: 1));
        await Replace(AtSchemaVersion(1, revision: 42));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        await Replace(AtSchemaVersion(2, revision: 43));

        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));

        AssertCounted("invalid");
        Assert.Equal(42, Assert.Single(Observe(Revision)).Value);
    }

    [Fact]
    public async Task A_refused_first_document_counts_one_invalid()
    {
        await Replace("not json");

        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));

        AssertCounted("invalid");
        Assert.Empty(Observe(Age));
    }

    [Fact]
    public async Task A_document_whose_secret_cannot_be_read_counts_one_secrets_unreadable_at_each_poll()
    {
        await Adopt(42);
        await Replace(Examples.RegistryWithSecondEntry().WithRevision(43));

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));
        AssertCounted("secrets_unreadable");

        Assert.Equal(RefreshOutcome.SecretsUnreadable, await source.RefreshAsync(Ct));
        AssertCounted("secrets_unreadable", "secrets_unreadable");
    }

    [Fact]
    public async Task A_read_that_fails_counts_nothing()
    {
        await Replace(Examples.Registry());

        store.FailNextRead = new IOException("the network went away");
        Assert.Equal(RefreshOutcome.Failed, await source.RefreshAsync(Ct));
        secrets.FailNextPreload = true;
        Assert.Equal(RefreshOutcome.Failed, await source.RefreshAsync(Ct));

        Assert.Empty(counted);

        // The listener hears this host's counter, so the empty list above is not a deaf one.
        await Replace("not json");
        await source.RefreshAsync(Ct);
        AssertCounted("invalid");
    }

    [Fact]
    public void The_meter_carries_the_three_instruments_of_the_contract()
    {
        Assert.Equal(
            [
                (Age, "Platform.Registry", "s", typeof(ObservableGauge<double>)),
                (Rejected, "Platform.Registry", "{candidate}", typeof(Counter<long>)),
                (Revision, "Platform.Registry", "{revision}", typeof(ObservableGauge<long>)),
            ],
            instruments.Select(i => (i.Name, i.Meter.Name, i.Unit, i.GetType())).OrderBy(i => i.Item1, StringComparer.Ordinal));
    }

    private IHost Build(int? maxSchemaVersion = null, Action<HostApplicationBuilder>? configure = null)
    {
        HostApplicationBuilder builder = Host.CreateEmptyApplicationBuilder(new HostApplicationBuilderSettings());
        builder.Services.AddLogging();
        builder.Configuration.AddJsonWithoutFileProvider(Examples.PathOf("platform-config.example.json"));
        builder.Services.AddSingleton<TimeProvider>(clock);
        builder.Services.AddSingleton<IObjectStore>(store);
        builder.Services.AddSingleton<IClientSecretSource>(secrets);
        builder.AddPlatformRegistry(maxSchemaVersion);
        configure?.Invoke(builder);
        return builder.Build();
    }

    /// <summary>Runs the rest of the test on another host, read through the same listener.</summary>
    private void UseHost(IHost next)
    {
        host.Dispose();
        host = next;
        meters = next.Services.GetRequiredService<IMeterFactory>();
        source = next.Services.GetRequiredService<RegistrySource>();
    }

    private void Record(Instrument instrument, double value, ReadOnlySpan<KeyValuePair<string, object?>> tags) =>
        (instrument.IsObservable ? observed : counted).Add(new Point(instrument.Name, value, tags.ToArray()));

    /// <summary>One collection, as an exporter's.</summary>
    private Point[] Observe(string instrument)
    {
        observed.Clear();
        listener.RecordObservableInstruments();

        // The revision is observed at every collection, so an absent age is one the gauge withheld.
        Assert.Contains(observed, point => point.Instrument == Revision);
        return [.. observed.Where(point => point.Instrument == instrument)];
    }

    /// <summary>Every refusal so far, each one on the counter, of 1, with its reason as its only tag.</summary>
    private void AssertCounted(params string[] reasons)
    {
        Assert.All(counted, point =>
        {
            Assert.Equal(Rejected, point.Instrument);
            Assert.Equal(1, point.Value);
        });
        Assert.Equal(reasons.Select(reason => KeyValuePair.Create("reason", (object?)reason)), counted.Select(point => Assert.Single(point.Tags)));
    }

    private void ReadApp2()
    {
        secrets.Values[App2Ref] = "s3cret-2";
        secrets.Values[App2ReportsRef] = "s3cret-2-reports";
    }

    private async Task Adopt(long revision)
    {
        await Replace(Examples.Registry().WithRevision(revision));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
    }

    private static string Without(string property)
    {
        JsonObject document = Examples.Registry().WithRevision(43);
        Assert.True(document.Remove(property));
        return document.ToJsonString();
    }

    private static JsonObject AtSchemaVersion(int schemaVersion, long revision) =>
        Examples.Json($"registry-corpus/schema-version-{schemaVersion}.example.json").WithRevision(revision);

    private Task Replace(JsonObject document) => Replace(document.ToJsonString());

    private async Task Replace(string text)
    {
        StoredObject? current = await store.Inner.GetAsync(Key, null, Ct);
        current?.Body?.Dispose();
        using MemoryStream body = new(Encoding.UTF8.GetBytes(text));
        Assert.True(await store.Inner.PutAsync(Key, body, current?.ETag, Ct));
    }

    private sealed record Point(string Instrument, double Value, KeyValuePair<string, object?>[] Tags);

    /// <summary>One object whose ETag is a digest of its bytes, where the Platform.Testing double's is new at each write.</summary>
    private sealed class ContentTaggedStore : IObjectStore
    {
        public required byte[] Body { get; set; }

        public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct)
        {
            string etag = $"\"{Convert.ToHexStringLower(SHA256.HashData(Body))}\"";
            return Task.FromResult<StoredObject?>(etag == ifNoneMatch
                ? new StoredObject(Body: null, etag, Length: null, NotModified: true)
                : new StoredObject(new MemoryStream(Body, writable: false), etag, Body.Length, NotModified: false));
        }

        public Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct) =>
            throw new NotSupportedException("The test sets Body.");
    }

    /// <summary>The Platform.Testing double, able to fail a whole preload once, as the source itself failing would.</summary>
    private sealed class FlakySecrets : IClientSecretSource
    {
        public FakeClientSecretSource Values { get; } = new();

        public bool FailNextPreload { get; set; }

        public Task PreloadAsync(IEnumerable<string> secretRefs, CancellationToken ct)
        {
            if (FailNextPreload)
            {
                FailNextPreload = false;
                throw new IOException("the network went away");
            }

            return Values.PreloadAsync(secretRefs, ct);
        }

        public string Get(string secretRef) => Values.Get(secretRef);
    }
}
