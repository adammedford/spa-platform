using System.Text.Json.Nodes;
using Platform.Abstractions;
using Spactl;

namespace Spactl.Tests;

/// <summary>
/// <c>app list</c> and <c>app show</c> (#1628): the live registry read back with the tool that wrote it.
/// The seam is the command line, observed through its exit code, its two streams and the store, as every
/// other spactl test observes it. The live registry is seeded straight into the store, as an earlier
/// apply would have left it: neither command validates, so nothing else need be published.
/// </summary>
public sealed class ReadBackTests : IDisposable
{
    private readonly Harness spactl = new();

    public void Dispose() => spactl.Dispose();

    /// <summary>The two read-back commands, as their first two words.</summary>
    public static TheoryData<string> ReadBacks => ["app list", "app show"];

    private string[] OutLines => spactl.Out.ToString().Split(Environment.NewLine, StringSplitOptions.RemoveEmptyEntries);

    /// <summary>
    /// contracts/registry.example.json, its revision 42 and its one shell app1 with the fragment
    /// reports, and a second app, app2, with no fragments, as the live registry. app1's csp lists
    /// <c>'self'</c>, a source whose quotes a default JSON encoder would print escaped.
    /// </summary>
    private async Task<JsonObject> SeedLive(Action<JsonObject>? change = null)
    {
        JsonObject document = Harness.ExampleJson("registry.example.json");
        document["apps"]![0]!["csp"]!["script-src"] = new JsonArray("'self'");
        JsonObject second = document["apps"]![0]!.DeepClone().AsObject();
        second["appId"] = "app2";
        second["host"] = "app2.spa-poc.test:8443";
        second["release"] = "2026-11-01.3";
        second.Remove("fragments");
        document["apps"]!.AsArray().Add(second);
        change?.Invoke(document);
        Assert.True(await spactl.Store.SeedAsync(Harness.RegistryKey, document.ToJsonString()));
        return document;
    }

    private static string[] Args(string readBack) => readBack == "app show" ? ["app", "show", "app1"] : ["app", "list"];

    [Fact]
    public async Task App_list_prints_one_line_per_live_app_with_its_host_and_release_then_the_revision()
    {
        await SeedLive();

        Assert.Equal(0, await spactl.Run("app", "list"));

        Assert.Equal("", spactl.Error.ToString());
        Assert.Equal(
            [
                "app1  host app1.spa-poc.test:8443  release 2026-10-10.1  fragments reports@2026-10-12.1",
                "app2  host app2.spa-poc.test:8443  release 2026-11-01.3",
                "Live revision: 42",
            ],
            OutLines);
    }

    [Fact]
    public async Task App_show_prints_the_live_entry_as_JSON_equal_to_the_stored_one_then_the_revision()
    {
        JsonObject live = await SeedLive();

        Assert.Equal(0, await spactl.Run("app", "show", "app1"));

        Assert.Equal("", spactl.Error.ToString());
        string[] lines = spactl.Out.ToString().Split(Environment.NewLine);
        int last = Array.FindLastIndex(lines, line => line.Length > 0);
        Assert.Equal("Live revision: 42", lines[last]);
        JsonNode printed = JsonNode.Parse(string.Join(Environment.NewLine, lines[..last]))!;
        Assert.True(JsonNode.DeepEquals(live["apps"]![0], printed), $"The printed entry differs from the stored one:{Environment.NewLine}{printed}");
        Assert.True(lines.Length > 3 && lines[1].StartsWith("  \"", StringComparison.Ordinal), "The entry is not printed as indented JSON.");
        Assert.Contains(lines, line => line.Contains("\"'self'\"", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("app", "show", "App_1")]
    [InlineData("app", "show")]
    [InlineData("app", "show", "app1", "app2")]
    [InlineData("app", "list", "app1")]
    public async Task A_read_back_with_operands_it_cannot_take_is_a_usage_error(params string[] args)
    {
        await SeedLive();

        Assert.Equal(2, await spactl.Run(args));

        Assert.Equal("", spactl.Out.ToString());
        Assert.Empty(spactl.Store.Read);
    }

    [Fact]
    public async Task App_list_names_a_member_an_entry_lacks_as_none()
    {
        await SeedLive(document => document["apps"]![1]!.AsObject().Remove("release"));

        Assert.Equal(0, await spactl.Run("app", "list"));

        Assert.Contains("app2  host app2.spa-poc.test:8443  release (none)", OutLines);
    }

    [Theory]
    [MemberData(nameof(ReadBacks))]
    public async Task A_live_registry_with_no_apps_array_is_refused(string readBack)
    {
        Assert.True(await spactl.Store.SeedAsync(Harness.RegistryKey, "{\"schemaVersion\":1,\"revision\":7}"));

        Assert.Equal(1, await spactl.Run(Args(readBack)));

        Assert.Equal("", spactl.Out.ToString());
        Assert.Contains("has no apps array", spactl.Error.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(ReadBacks))]
    public async Task A_live_registry_with_no_readable_revision_is_refused(string readBack)
    {
        Assert.True(await spactl.Store.SeedAsync(Harness.RegistryKey, "{\"apps\":[]}"));

        Assert.Equal(1, await spactl.Run(Args(readBack)));

        Assert.Equal("", spactl.Out.ToString());
        Assert.Contains("has no readable revision", spactl.Error.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task App_show_of_an_appId_the_live_registry_does_not_hold_exits_1_naming_it()
    {
        await SeedLive();

        Assert.Equal(1, await spactl.Run("app", "show", "app9"));

        Assert.Equal("", spactl.Out.ToString());
        Assert.Contains("'app9'", spactl.Error.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(ReadBacks))]
    public async Task With_no_live_registry_each_read_back_exits_1_saying_so(string readBack)
    {
        Assert.Equal(1, await spactl.Run(Args(readBack)));

        Assert.Equal("", spactl.Out.ToString());
        Assert.Contains("There is no live registry at registry/registry.json", spactl.Error.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(ReadBacks))]
    public async Task Neither_read_back_calls_the_store_put(string readBack)
    {
        await SeedLive();
        spactl.StoreOverride = new PutThrowingStore(spactl.Store);

        Assert.Equal(0, await spactl.Run(Args(readBack)));

        Assert.Equal("", spactl.Error.ToString());
        Assert.Equal([Harness.RegistryKey], spactl.Store.Read);
    }

    [Theory]
    [MemberData(nameof(ReadBacks))]
    public void Usage_lists_each_read_back(string readBack)
    {
        Assert.Contains(SpactlApp.Usage.Split('\n'), line => line.TrimStart().StartsWith("spactl " + readBack, StringComparison.Ordinal));
    }

    [Theory]
    [MemberData(nameof(ReadBacks))]
    public async Task Each_read_back_refuses_config_as_an_option_it_does_not_accept(string readBack)
    {
        await SeedLive();

        Assert.Equal(2, await spactl.RunRaw([.. Args(readBack), "--config", spactl.ConfigPath, "--outputs", spactl.OutputsPath]));

        Assert.Equal("", spactl.Out.ToString());
        Assert.Contains("--config is not an option of this command", spactl.Error.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(ReadBacks))]
    public async Task Each_read_back_finds_the_bucket_from_bucket_and_region(string readBack)
    {
        await SeedLive();

        Assert.Equal(0, await spactl.RunRaw([.. Args(readBack), "--bucket", "named-bucket", "--region", "us-east-1"]));

        Assert.Equal(["named-bucket"], spactl.Buckets);
        Assert.Equal("Live revision: 42", OutLines[^1]);
    }

    /// <summary>The store with every put refused by a throw: a read-back that wrote would fail, not pass.</summary>
    private sealed class PutThrowingStore(VersionedStore inner) : IObjectStore
    {
        public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct) =>
            inner.GetAsync(key, ifNoneMatch, ct);

        public Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct) =>
            throw new InvalidOperationException($"A read-back called the store's put for {key}.");
    }
}
