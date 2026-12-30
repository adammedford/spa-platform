using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Registry.Tests;

/// <summary>
/// Which registry <c>schemaVersion</c> values a host applies and how it says so (contracts/telemetry.md,
/// "Registry start line"; ADR-0047 decision 2; #1602 Q1; #1774): the line the start-up service writes, and
/// the ceiling that lets a test host play an older build.
/// </summary>
public sealed class SchemaVersionTests
{
    private const string Key = "registry/registry.json";
    private const string StartEvent = "registry_started";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>What <c>contracts/registry.schema.json</c> accepts, read from the contract's own file.</summary>
    private static int[] Accepted() =>
        [.. Examples.Json("registry.schema.json")["properties"]!["schemaVersion"]!["enum"]!.AsArray().Select(value => value!.GetValue<int>()).Order()];

    [Fact]
    public async Task The_start_writes_one_line_with_the_build_and_every_schemaVersion_the_schema_accepts()
    {
        CapturedLine line = Assert.Single(await StartLinesOf(builder => builder.AddPlatformRegistry()));

        Assert.Equal("Platform.Registry", line.Category);
        Assert.Equal(StartEvent, line.EventId.Name);
        Assert.Equal(LogLevel.Information, line.Level);
        Assert.Equal("test-1", line.State.Single(pair => pair.Key == "Version").Value);
        Assert.Equal(Accepted(), SchemaVersionsOf(line));
    }

    /// <summary>As the composed harness runs a cell's host: it removes the poller (#1607, F21).</summary>
    [Fact]
    public async Task A_host_with_no_poller_writes_the_line()
    {
        CapturedLine line = Assert.Single(await StartLinesOf(builder =>
        {
            builder.AddPlatformRegistry();
            builder.Services.Remove(builder.Services.Single(service => service.ImplementationType == typeof(RegistryPoller)));
        }));

        Assert.Equal(Accepted(), SchemaVersionsOf(line));
    }

    [Fact]
    public async Task Under_a_ceiling_the_line_lists_only_the_values_at_or_below_it()
    {
        CapturedLine line = Assert.Single(await StartLinesOf(builder => builder.AddPlatformRegistry(maxSchemaVersion: 1)));

        Assert.Equal([1], SchemaVersionsOf(line));
    }

    [Fact]
    public void A_host_given_no_build_reports_the_one_it_was_built_as()
    {
        HostApplicationBuilder builder = Builder(new CapturedLog());
        builder.AddPlatformRegistry();
        using IHost host = builder.Build();

        Assert.Same(GatewayBuild.Current, host.Services.GetRequiredService<GatewayBuild>());
    }

    /// <summary>The schema may name its values as an enum, in any order, or as one const.</summary>
    [Theory]
    [InlineData("""{"properties":{"schemaVersion":{"enum":[3,1,2]}},"then":{"properties":{"schemaVersion":{"const":9}}}}""", new[] { 1, 2, 3 })]
    [InlineData("""{"properties":{"schemaVersion":{"const":1}}}""", new[] { 1 })]
    public void The_accepted_values_are_read_from_the_schema_ascending(string schema, int[] expected) =>
        Assert.Equal(expected, RegistrySchemas.ReadSchemaVersions(schema));

    [Theory]
    [InlineData("""{"properties":{"schemaVersion":{"type":"integer"}}}""")]
    [InlineData("""{"properties":{"schemaVersion":{"enum":[]}}}""")]
    public void A_schema_that_names_no_schemaVersion_is_refused(string schema) =>
        Assert.Throws<InvalidOperationException>(() => RegistrySchemas.ReadSchemaVersions(schema));

    /// <summary>
    /// The composed ceiling, through the entry point: a host held to 1 refuses the document at 2 under the
    /// schema rule and keeps serving the one it had, where a host with no ceiling applies it.
    /// </summary>
    [Fact]
    public async Task A_host_held_to_schemaVersion_1_refuses_a_document_at_2_and_keeps_its_snapshot()
    {
        CapturedLog logs = new();
        (RegistrySource source, IRegistry registry, InMemoryObjectStore store) = Source(logs, maxSchemaVersion: 1);
        await PutAsync(store, Document(1, revision: 42));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        RegistrySnapshot live = registry.Current;

        await PutAsync(store, Document(2, revision: 43));
        Assert.Equal(RefreshOutcome.Rejected, await source.RefreshAsync(Ct));

        Assert.Same(live, registry.Current);
        RegistryIssue issue = Assert.IsType<RegistryIssue>(Assert.Single(logs.Lines
            .SelectMany(line => line.State), pair => pair.Key == "Issue").Value);
        Assert.Equal(RegistryRules.Schema, issue.Rule);
        Assert.Equal("/schemaVersion", issue.Path);
    }

    [Fact]
    public async Task With_no_ceiling_the_same_document_is_applied()
    {
        (RegistrySource source, IRegistry registry, InMemoryObjectStore store) = Source(new CapturedLog(), maxSchemaVersion: null);
        await PutAsync(store, Document(1, revision: 42));
        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));

        await PutAsync(store, Document(2, revision: 43));

        Assert.Equal(RefreshOutcome.Swapped, await source.RefreshAsync(Ct));
        Assert.Equal(43, registry.Current.Revision);
    }

    /// <summary>
    /// The ceiling reads the version as the schema does: 2.0 is the integer 2
    /// (https://json-schema.org/draft/2020-12/json-schema-core#section-6.3).
    /// </summary>
    [Fact]
    public void The_ceiling_holds_for_another_spelling_of_the_same_integer()
    {
        string respelled = Document(2, revision: 43).Replace("\"schemaVersion\":2", "\"schemaVersion\":2.0", StringComparison.Ordinal);
        Assert.Contains("2.0", respelled, StringComparison.Ordinal);

        Assert.True(RegistryValidator.Validate(respelled, Examples.Policy(), null).IsValid);
        RegistryIssue issue = Assert.Single(RegistryValidator.Validate(respelled, Examples.Policy(), null, maxSchemaVersion: 1).Errors);

        Assert.Equal("/schemaVersion", issue.Path);
    }

    /// <summary>
    /// A test host plays an older build by registering its own ceiling after the entry points ran, which
    /// is the only door the composed harness has into <c>Program.cs</c> (#1602 Q1).
    /// </summary>
    [Fact]
    public async Task A_ceiling_registered_over_the_entry_points_bounds_the_line_and_the_source()
    {
        static void Hold(HostApplicationBuilder builder)
        {
            builder.AddPlatformRegistry();
            builder.Services.AddSingleton(new RegistrySchemaCeiling(1));
        }

        Assert.Equal([1], SchemaVersionsOf(Assert.Single(await StartLinesOf(Hold))));

        InMemoryObjectStore store = new();
        HostApplicationBuilder builder = Builder(new CapturedLog(), store);
        Hold(builder);
        using IHost host = builder.Build();
        await PutAsync(store, Document(2, revision: 43));
        Assert.Equal(RefreshOutcome.Rejected, await host.Services.GetRequiredService<RegistrySource>().RefreshAsync(Ct));
    }

    /// <summary>Nothing in production sets the ceiling (#1602 Q1): the platform configuration has no key for it.</summary>
    [Fact]
    public void Configuration_cannot_set_the_ceiling()
    {
        HostApplicationBuilder builder = Builder(new CapturedLog());
        builder.Configuration["Registry:MaxSchemaVersion"] = "1";

        Assert.Throws<InvalidOperationException>(() => builder.AddPlatformRegistry());
    }

    private static (RegistrySource Source, IRegistry Registry, InMemoryObjectStore Store) Source(CapturedLog logs, int? maxSchemaVersion)
    {
        InMemoryObjectStore store = new();
        HostApplicationBuilder builder = Builder(logs, store);
        builder.AddPlatformRegistry(maxSchemaVersion);
        IHost host = builder.Build();
        return (host.Services.GetRequiredService<RegistrySource>(), host.Services.GetRequiredService<IRegistry>(), store);
    }

    /// <summary>
    /// The start lines of a host over the example configuration, started then stopped: by name or by
    /// category, so a second one written under either is counted.
    /// </summary>
    private static async Task<IReadOnlyList<CapturedLine>> StartLinesOf(Action<HostApplicationBuilder> register)
    {
        CapturedLog logs = new();
        HostApplicationBuilder builder = Builder(logs);
        builder.Services.AddSingleton(new GatewayBuild("test-1"));
        register(builder);
        using IHost host = builder.Build();
        await host.StartAsync(Ct);
        await host.StopAsync(Ct);
        return [.. logs.Lines.Where(line => line.EventId.Name == StartEvent || line.Category == "Platform.Registry")];
    }

    /// <summary>The list as the console formatter must find it to write a JSON array: an <c>IReadOnlyList</c> of integers.</summary>
    private static IReadOnlyList<int> SchemaVersionsOf(CapturedLine line) =>
        Assert.IsAssignableFrom<IReadOnlyList<int>>(line.State.Single(pair => pair.Key == "SchemaVersions").Value);

    private static HostApplicationBuilder Builder(CapturedLog logs, InMemoryObjectStore? store = null)
    {
        HostApplicationBuilder builder = Host.CreateEmptyApplicationBuilder(new HostApplicationBuilderSettings());
        builder.Services.AddLogging(logging => logging.AddProvider(logs.Provider));
        builder.Configuration.AddJsonWithoutFileProvider(Examples.PathOf("platform-config.example.json"));
        builder.Services.AddSingleton<TimeProvider>(TestClock.New());
        builder.Services.AddSingleton<IObjectStore>(store ?? new InMemoryObjectStore());
        builder.Services.AddSingleton<IClientSecretSource>(new FakeClientSecretSource
        {
            ["ssm:/spa-platform/poc/apps/app1/client-secret:1"] = "s3cret",
            ["ssm:/spa-platform/poc/apps/app1/fragments/reports/client-secret:1"] = "s3cret-reports",
        });
        return builder;
    }

    /// <summary>The canonical document at <paramref name="schemaVersion"/> (contracts/registry-corpus/), at a revision.</summary>
    private static string Document(int schemaVersion, long revision)
    {
        JsonObject document = Examples.Json($"registry-corpus/schema-version-{schemaVersion}.example.json");
        document["revision"] = revision;
        return document.ToJsonString();
    }

    private static async Task PutAsync(InMemoryObjectStore store, string document)
    {
        string? etag = (await store.GetAsync(Key, null, Ct))?.ETag;
        using MemoryStream body = new(Encoding.UTF8.GetBytes(document));
        Assert.True(await store.PutAsync(Key, body, etag, Ct));
    }
}
