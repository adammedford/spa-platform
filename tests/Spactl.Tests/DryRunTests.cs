using System.Text.Json.Nodes;
using Platform.Abstractions;
using Spactl;

namespace Spactl.Tests;

/// <summary>
/// <c>--dry-run</c> on the six commands that write the registry (#1627): every check the write makes,
/// then the change printed and nothing written. The seam is the command line, observed through its
/// exit code, its two streams and the store, as every other spactl test observes it.
/// </summary>
public sealed class DryRunTests : IDisposable
{
    private readonly FragmentWorld world = new();

    private Harness Spactl => world.Spactl;

    public void Dispose() => world.Dispose();

    /// <summary>The six registry writes, as their first two words.</summary>
    public static TheoryData<string> Writes => ["registry apply", "registry rollback", "release activate", "fragment activate", "app add", "app remove"];

    private string[] OutLines => Spactl.Out.ToString().Split(Environment.NewLine, StringSplitOptions.RemoveEmptyEntries);

    /// <summary>The printed property lines: the indented ones under an entry's added, removed or changed line.</summary>
    private string[] PropertyLines => [.. OutLines.Where(line => line.StartsWith("  ", StringComparison.Ordinal))];

    /// <summary>
    /// Publishes r1 and r2 of app1 and adds it at r1 with its fragment at f1, so each of the six
    /// commands has a valid change to make: two registry versions exist only once a test makes one more.
    /// </summary>
    private async Task Onboard()
    {
        await world.Onboard("r1", "f1");
        Assert.Equal(0, await world.PublishShell("r2"));
        Assert.Equal(0, await world.PublishFragment("f2"));
    }

    private string[] DryRunOf(string write) => write switch
    {
        "registry apply" => ["registry", "apply", Spactl.WriteFile("next.json", NextDocument()), "--dry-run"],
        "registry rollback" => ["registry", "rollback", "--dry-run"],
        "release activate" => ["release", "activate", FragmentWorld.AppId, "r2", "--dry-run"],
        "fragment activate" => ["fragment", "activate", FragmentWorld.AppId, FragmentWorld.FragmentId, "f2", "--dry-run"],
        "app add" => ["app", "add", world.Definition(), "--release", "r2", "--dry-run"],
        "app remove" => ["app", "remove", FragmentWorld.AppId, "--dry-run"],
        _ => throw new ArgumentOutOfRangeException(nameof(write)),
    };

    /// <summary>The live document with app1 at r2 and the next revision: a valid file for registry apply.</summary>
    private string NextDocument()
    {
        JsonObject live = JsonNode.Parse(Spactl.Store.TextAsync(Harness.RegistryKey).GetAwaiter().GetResult()!)!.AsObject();
        live["revision"] = live["revision"]!.GetValue<long>() + 1;
        live["apps"]![0]!["release"] = "r2";
        return live.ToJsonString();
    }

    [Theory]
    [MemberData(nameof(Writes))]
    public void Usage_lists_dry_run_on_each_registry_write(string write)
    {
        // The command's own lines of the usage text: its line and any continuation before the next command.
        List<string> lines = [.. SpactlApp.Usage.Split('\n')];
        int first = lines.FindIndex(line => line.TrimStart().StartsWith("spactl " + write + " ", StringComparison.Ordinal));
        Assert.True(first >= 0, $"Usage has no line for {write}.");
        IEnumerable<string> own = lines.Skip(first).TakeWhile((line, index) => index == 0 || !line.TrimStart().StartsWith("spactl ", StringComparison.Ordinal));

        Assert.Contains(own, line => line.Contains("[--dry-run]", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("registry", "validate")]
    [InlineData("release", "publish")]
    [InlineData("fragment", "publish")]
    [InlineData("app", "validate")]
    public async Task A_command_that_writes_no_registry_refuses_dry_run_as_a_usage_error(string group, string command)
    {
        Assert.Equal(2, await Spactl.RunRaw(group, command, "--dry-run"));
        Assert.Contains("--dry-run is not an option of this command", Spactl.Error.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [MemberData(nameof(Writes))]
    public async Task Under_dry_run_no_registry_write_calls_the_store_put(string write)
    {
        await Onboard();
        if (write == "registry rollback")
        {
            // A rollback needs a version before the live one.
            Assert.Equal(0, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2"));
        }

        string[] dryRun = DryRunOf(write);
        string? before = await Spactl.Store.TextAsync(Harness.RegistryKey);
        int versions = Spactl.Store.VersionCount(Harness.RegistryKey);
        Spactl.StoreOverride = new PutThrowingStore(Spactl.Store);

        Assert.Equal(0, await Spactl.Run(dryRun));

        Assert.Equal("", Spactl.Error.ToString());
        Assert.Contains("Dry run: nothing was written.", OutLines);
        Assert.Equal(versions, Spactl.Store.VersionCount(Harness.RegistryKey));
        Assert.Equal(before, await Spactl.Store.TextAsync(Harness.RegistryKey));
    }

    [Fact]
    public async Task App_add_dry_run_of_a_new_app_prints_the_next_revision_and_the_whole_entry_as_added()
    {
        Assert.Equal(0, await world.PublishShell("r1"));
        Assert.Equal(0, await world.PublishFragment("f1"));
        string definition = world.Definition();
        string[] args = ["app", "add", definition, "--release", "r1", "--fragment-release", $"{FragmentWorld.FragmentId}=f1"];

        Assert.Equal(0, await Spactl.Run([.. args, "--dry-run"]));
        string[] printed = OutLines;
        string[] properties = PropertyLines;

        Assert.Contains("Next revision: 1", printed);
        Assert.Contains("Live revision: none", printed);
        Assert.Contains("added app1", printed);
        Assert.All(properties, line => Assert.StartsWith("  + ", line, StringComparison.Ordinal));

        // Known values, from the contract examples the definition and the outputs are: the client comes
        // as a reference, never as a secret (the registry holds only clientSecretRef).
        Assert.Contains("  + appId: \"app1\"", properties);
        Assert.Contains("  + release: \"r1\"", properties);
        Assert.Contains("  + oauth.clientId: \"1example23456789\"", properties);
        Assert.Contains("  + oauth.clientSecretRef: \"ssm:/spa-platform/poc/apps/app1/client-secret:1\"", properties);
        Assert.Contains("  + fragments[reports].release: \"f1\"", properties);
        Assert.Contains("  + fragments[reports].oauth.clientSecretRef: \"ssm:/spa-platform/poc/apps/app1/fragments/reports/client-secret:1\"", properties);

        // The whole entry: every scalar the write then stores is on some printed line.
        Assert.Equal(0, await Spactl.Run(args));
        foreach (string scalar in Scalars((await Spactl.LiveRegistry())["apps"]![0]!))
        {
            Assert.Contains(properties, line => line.Contains(scalar, StringComparison.Ordinal));
        }
    }

    [Fact]
    public async Task Release_activate_dry_run_prints_one_changed_property_release_with_its_old_and_new_values()
    {
        await Onboard();

        Assert.Equal(0, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2", "--dry-run"));

        Assert.Contains("changed app1", OutLines);
        Assert.Equal(["  ~ release: \"r1\" -> \"r2\""], PropertyLines);
        Assert.Equal("r1", (await Spactl.LiveRegistry())["apps"]![0]!["release"]!.GetValue<string>());
    }

    [Fact]
    public async Task Fragment_activate_dry_run_prints_the_fragment_release_keyed_by_its_id()
    {
        await Onboard();

        Assert.Equal(0, await Spactl.Run("fragment", "activate", FragmentWorld.AppId, FragmentWorld.FragmentId, "f2", "--dry-run"));

        Assert.Equal(["  ~ fragments[reports].release: \"f1\" -> \"f2\""], PropertyLines);
    }

    [Fact]
    public async Task App_remove_dry_run_prints_the_entry_as_removed()
    {
        await Onboard();
        long live = (await Spactl.LiveRegistry())["revision"]!.GetValue<long>();

        Assert.Equal(0, await Spactl.Run("app", "remove", FragmentWorld.AppId, "--dry-run"));

        Assert.Contains("removed app1", OutLines);
        Assert.Contains($"Live revision: {live}", OutLines);
        Assert.Contains($"Next revision: {live + 1}", OutLines);
        Assert.Contains("  - release: \"r1\"", PropertyLines);
        Assert.All(PropertyLines, line => Assert.StartsWith("  - ", line, StringComparison.Ordinal));
        Assert.DoesNotContain(OutLines, line => line.StartsWith("Removed", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_csp_source_prints_with_its_quotes_as_the_document_holds_it()
    {
        await Onboard();

        Assert.Equal(0, await Spactl.Run("app", "add", world.Definition(definition => FragmentWorld.ScriptSrc(definition, "'self'")), "--dry-run"));

        Assert.Equal(["  + csp.script-src: [\"'self'\"]"], PropertyLines);
    }

    [Fact]
    public async Task An_added_empty_object_prints_as_one_value()
    {
        // An empty csp is a valid one; printed leaf by leaf it would print nothing, and the change be lost.
        await Onboard();
        JsonObject live = await Spactl.LiveRegistry();
        live["apps"]![0]!.AsObject().Remove("csp");
        await world.OverwriteRegistry(live);
        JsonObject next = live.DeepClone().AsObject();
        next["revision"] = next["revision"]!.GetValue<long>() + 1;
        next["apps"]![0]!["csp"] = new JsonObject();

        int exit = await Spactl.Run("registry", "apply", Spactl.WriteFile("empty.json", next.ToJsonString()), "--dry-run");

        Assert.True(exit == 0, Spactl.Error.ToString());
        Assert.Equal(["  + csp: {}"], PropertyLines);
    }

    [Fact]
    public async Task Entries_the_change_leaves_alone_are_not_printed()
    {
        await Onboard();
        JsonObject document = await Spactl.LiveRegistry();
        JsonObject other = document["apps"]![0]!.DeepClone().AsObject();
        other["appId"] = "app2";
        other["host"] = "app2.spa-poc.test:8443";
        other["oauth"]!["clientId"] = "3example45678901";
        other["oauth"]!["clientSecretRef"] = "ssm:/spa-platform/poc/apps/app2/client-secret:1";
        other.Remove("fragments");
        document["apps"]!.AsArray().Add(other);
        await world.OverwriteRegistry(document);
        await Spactl.Store.SeedAsync("apps/app2/releases/r1/index.html", "<!doctype html>");

        int exit = await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2", "--dry-run");

        Assert.True(exit == 0, Spactl.Error.ToString());
        Assert.DoesNotContain(OutLines, line => line.Contains("app2", StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_change_the_write_would_refuse_is_refused_under_dry_run_with_the_same_text()
    {
        await Onboard();

        // A release prefix with no index.html.
        Assert.Equal(1, await Spactl.Run("release", "activate", FragmentWorld.AppId, "never-published"));
        string refusal = Spactl.Error.ToString();
        Assert.Equal(1, await Spactl.Run("release", "activate", FragmentWorld.AppId, "never-published", "--dry-run"));

        Assert.Contains("never-published", refusal, StringComparison.Ordinal);
        Assert.Equal(refusal, Spactl.Error.ToString());
        Assert.Equal("", Spactl.Out.ToString());
    }

    [Fact]
    public async Task Nothing_to_change_prints_as_it_does_without_dry_run()
    {
        await Onboard();

        Assert.Equal(0, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r1", "--dry-run"));

        Assert.Equal(["Nothing to change: the live registry already says so."], OutLines);
    }

    [Theory]
    [MemberData(nameof(Writes))]
    public async Task A_dry_run_then_the_write_against_an_unchanged_live_document_applies_the_revision_printed(string write)
    {
        await Onboard();
        if (write == "registry rollback")
        {
            Assert.Equal(0, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2"));
        }

        string[] dryRun = DryRunOf(write);
        Assert.Equal(0, await Spactl.Run(dryRun));
        string next = Assert.Single(OutLines, line => line.StartsWith("Next revision: ", StringComparison.Ordinal))["Next revision: ".Length..];

        Assert.Equal(0, await Spactl.Run([.. dryRun.Where(arg => arg != "--dry-run")]));

        Assert.Equal(next, (await Spactl.LiveRegistry())["revision"]!.GetValue<long>().ToString(System.Globalization.CultureInfo.InvariantCulture));
        Assert.Contains($"Applied revision {next}", Spactl.Out.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_change_of_fragment_order_alone_prints_the_old_and_new_order()
    {
        // registry.schema.json, $defs/fragments: the order is the one the gateway lists the fragments'
        // schemes and merges their content security policy additions in, so a reorder is a change.
        await Onboard();
        JsonObject live = await Spactl.LiveRegistry();
        JsonObject first = live["apps"]![0]!["fragments"]![0]!.AsObject();
        JsonObject second = first.DeepClone().AsObject();
        second["fragmentId"] = "orders";
        second["oauth"]!["clientId"] = "5example67890123";
        second["oauth"]!["clientSecretRef"] = "ssm:/spa-platform/poc/apps/app1/fragments/orders/client-secret:1";
        string entry = second["entry"]?.GetValue<string>() ?? PlatformPaths.DefaultEntry;
        await Spactl.Store.SeedAsync($"apps/{FragmentWorld.AppId}/fragments/orders/releases/{second["release"]!.GetValue<string>()}/{entry}", "export const entry = true;\n");
        live["apps"]![0]!["fragments"]!.AsArray().Add(second);
        await world.OverwriteRegistry(live);
        JsonObject next = live.DeepClone().AsObject();
        next["revision"] = next["revision"]!.GetValue<long>() + 1;
        JsonArray fragments = next["apps"]![0]!["fragments"]!.AsArray();
        JsonNode moved = fragments[1]!;
        fragments.RemoveAt(1);
        fragments.Insert(0, moved);

        int exit = await Spactl.Run("registry", "apply", Spactl.WriteFile("reordered.json", next.ToJsonString()), "--dry-run");

        Assert.True(exit == 0, Spactl.Error.ToString());
        Assert.Contains("changed app1", OutLines);
        Assert.Equal([$"  ~ fragments order: [\"{FragmentWorld.FragmentId}\",\"orders\"] -> [\"orders\",\"{FragmentWorld.FragmentId}\"]"], PropertyLines);
    }

    [Fact]
    public async Task App_add_dry_run_of_outputs_carrying_a_secret_value_refuses_without_printing_it()
    {
        // A canary in the outputs' clients, the one input of app add a secret could ride in on: the
        // outputs schema admits only the secret's parameter name and version, and the refusal names the
        // offending path, never its value (AGENTS.md, N-16).
        const string Canary = "canary-secret-1627-do-not-print";
        Assert.Equal(0, await world.PublishShell("r1"));
        Assert.Equal(0, await world.PublishFragment("f1"));
        JsonObject outputs = Harness.ExampleJson("infra-outputs.example.json");
        outputs["clients"]![FragmentWorld.AppId]!["clientSecret"] = Canary;
        outputs["clients"]![FragmentWorld.AppId]!["fragments"]![FragmentWorld.FragmentId]!["clientSecret"] = Canary;
        Spactl.OutputsPath = Spactl.WriteFile("outputs-canary.json", outputs.ToJsonString());

        int exit = await Spactl.Run("app", "add", world.Definition(), "--release", "r1", "--fragment-release", $"{FragmentWorld.FragmentId}=f1", "--dry-run");

        Assert.Equal(1, exit);
        Assert.Contains("/clients/app1/clientSecret", Spactl.Error.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, Spactl.Out.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, Spactl.Error.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Registry_apply_dry_run_of_an_entry_carrying_a_secret_value_refuses_without_printing_it()
    {
        // The proposed side of the diff is printed only once the validator has passed it, and the
        // registry schema admits a secret only as clientSecretRef; the refusal names the path, never the value.
        const string Canary = "canary-secret-1627-do-not-print";
        await Onboard();
        JsonObject next = await Spactl.LiveRegistry();
        next["revision"] = next["revision"]!.GetValue<long>() + 1;
        next["apps"]![0]!["oauth"]!["clientSecret"] = Canary;

        int exit = await Spactl.Run("registry", "apply", Spactl.WriteFile("secret.json", next.ToJsonString()), "--dry-run");

        Assert.Equal(1, exit);
        Assert.Contains("clientSecret", Spactl.Error.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, Spactl.Out.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(Canary, Spactl.Error.ToString(), StringComparison.Ordinal);
    }

    /// <summary>Every string and number leaf of a JSON tree, as it prints in JSON.</summary>
    private static IEnumerable<string> Scalars(JsonNode node) => node switch
    {
        JsonObject obj => obj.SelectMany(member => member.Value is null ? [] : Scalars(member.Value)),
        JsonArray array => array.SelectMany(item => item is null ? [] : Scalars(item)),
        _ => [node.ToJsonString()],
    };

    /// <summary>A store whose every put fails the test: a dry run must never reach one.</summary>
    private sealed class PutThrowingStore(VersionedStore inner) : IObjectStore
    {
        public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct) =>
            inner.GetAsync(key, ifNoneMatch, ct);

        public Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct) =>
            throw new InvalidOperationException($"A dry run called the store's put for {key}.");
    }
}
