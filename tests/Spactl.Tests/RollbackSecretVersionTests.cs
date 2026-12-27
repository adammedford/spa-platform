using System.Text.Json.Nodes;

namespace Spactl.Tests;

/// <summary>
/// The warning <c>spactl registry rollback</c> gives when it restores a client secret reference at a
/// lower version of the parameter the live entry names (#1983). The older version stays readable in
/// Parameter Store, so the write, the gateway and <c>spactl wait</c> all accept it, while the provider
/// may have dropped that secret at the rotation's last step (docs/runbooks/secret-rotation.md).
/// </summary>
public sealed class RollbackSecretVersionTests : IDisposable
{
    /// <summary>What every such warning says and nothing else spactl prints does.</summary>
    private const string Marker = "the provider may no longer hold the older secret";

    private readonly FragmentWorld world = new();

    public void Dispose() => world.Dispose();

    private Harness Spactl => world.Spactl;

    private static string ShellParameter => Client(Harness.ExampleJson("infra-outputs.example.json"))["secretParameter"]!.GetValue<string>();

    private static string FragmentParameter =>
        FragmentClient(Harness.ExampleJson("infra-outputs.example.json"))["secretParameter"]!.GetValue<string>();

    private List<string> Warnings =>
        [.. Spactl.Error.ToString().Split(Environment.NewLine).Where(line => line.Contains(Marker, StringComparison.Ordinal))];

    private static JsonObject Client(JsonObject outputs) => outputs["clients"]![FragmentWorld.AppId]!.AsObject();

    private static JsonObject FragmentClient(JsonObject outputs) => Client(outputs)["fragments"]![FragmentWorld.FragmentId]!.AsObject();

    /// <summary>Points spactl at outputs naming these versions, as a rotation's outputs document does.</summary>
    private void Outputs(int shell, int fragment, string? shellParameter = null)
    {
        JsonObject outputs = Harness.ExampleJson("infra-outputs.example.json");
        Client(outputs)["secretVersion"] = shell;
        Client(outputs)["secretParameter"] = shellParameter ?? ShellParameter;
        FragmentClient(outputs)["secretVersion"] = fragment;
        Spactl.OutputsPath = Spactl.WriteFile("outputs.json", outputs.ToJsonString());
    }

    /// <summary>The rotation runbook's step 5: the same definition added again, from the new outputs.</summary>
    private async Task Rotate(int shell, int fragment, string? shellParameter = null)
    {
        Outputs(shell, fragment, shellParameter);
        Assert.Equal(0, await Spactl.Run("app", "add", world.Definition()));
    }

    private async Task<string> LiveReference() =>
        (await Spactl.LiveRegistry())["apps"]![0]!["oauth"]!["clientSecretRef"]!.GetValue<string>();

    /// <summary>Versions 9 and 10, so a comparison of the digits as text would call the restored one higher.</summary>
    [Fact]
    public async Task Rollback_across_a_rotated_secret_warns_with_the_app_both_versions_and_the_recovery()
    {
        Outputs(shell: 9, fragment: 1);
        await world.Onboard();
        await Rotate(shell: 10, fragment: 1);

        Assert.Equal(0, await Spactl.Run("registry", "rollback"));

        string warning = Assert.Single(Warnings);
        Assert.StartsWith($"warning: the rollback restores the client secret of {FragmentWorld.AppId} at version 9 of {ShellParameter}, ", warning, StringComparison.Ordinal);
        Assert.Contains("below the live version 10", warning, StringComparison.Ordinal);
        Assert.Contains($"run spactl app add with the definition of {FragmentWorld.AppId} and the current outputs document", warning, StringComparison.Ordinal);
        Assert.Equal(3, (await Spactl.LiveRegistry())["revision"]!.GetValue<int>());
        Assert.Equal($"ssm:{ShellParameter}:9", await LiveReference());
    }

    [Fact]
    public async Task Rollback_across_a_fragments_rotated_secret_warns_with_the_fragment_and_its_app()
    {
        await world.Onboard();
        await Rotate(shell: 1, fragment: 4);

        Assert.Equal(0, await Spactl.Run("registry", "rollback"));

        string warning = Assert.Single(Warnings);
        Assert.StartsWith(
            $"warning: the rollback restores the client secret of fragment {FragmentWorld.FragmentId} of {FragmentWorld.AppId} at version 1 of {FragmentParameter}, ",
            warning,
            StringComparison.Ordinal);
        Assert.Contains("below the live version 4", warning, StringComparison.Ordinal);
        Assert.Contains($"run spactl app add with the definition of {FragmentWorld.AppId} and", warning, StringComparison.Ordinal);
        Assert.Equal(3, (await Spactl.LiveRegistry())["revision"]!.GetValue<int>());
    }

    [Fact]
    public async Task Rollback_to_a_named_revision_warns_for_every_reference_it_lowers()
    {
        await world.Onboard();
        await Rotate(shell: 2, fragment: 2);
        await Rotate(shell: 3, fragment: 3);

        Assert.Equal(0, await Spactl.Run("registry", "rollback", "--to-revision", "1"));

        Assert.Equal(2, Warnings.Count);
        Assert.All(Warnings, warning => Assert.Contains("at version 1 of", warning, StringComparison.Ordinal));
        Assert.All(Warnings, warning => Assert.Contains("below the live version 3", warning, StringComparison.Ordinal));
    }

    [Fact]
    public async Task Rollback_that_lowers_no_version_prints_no_such_warning()
    {
        await world.Onboard();
        Assert.Equal(0, await world.PublishShell("r2"));
        Assert.Equal(0, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2"));

        Assert.Equal(0, await Spactl.Run("registry", "rollback"));

        Assert.Empty(Warnings);
    }

    /// <summary>A second rollback goes forward again, to the version the rotation wrote.</summary>
    [Fact]
    public async Task Rollback_that_raises_a_version_prints_no_such_warning()
    {
        await world.Onboard();
        await Rotate(shell: 2, fragment: 2);
        Assert.Equal(0, await Spactl.Run("registry", "rollback"));

        Assert.Equal(0, await Spactl.Run("registry", "rollback"));

        Assert.Empty(Warnings);
        Assert.Equal($"ssm:{ShellParameter}:2", await LiveReference());
    }

    /// <summary>Versions of two parameters are not in one sequence, so neither is the older.</summary>
    [Fact]
    public async Task Rollback_to_another_parameter_prints_no_such_warning()
    {
        await world.Onboard();
        await Rotate(shell: 5, fragment: 1, shellParameter: ShellParameter + "-moved");

        Assert.Equal(0, await Spactl.Run("registry", "rollback"));

        Assert.Empty(Warnings);
        Assert.Equal($"ssm:{ShellParameter}:1", await LiveReference());
    }

    [Fact]
    public async Task Rollback_dry_run_across_a_rotated_secret_warns_and_writes_nothing()
    {
        await world.Onboard();
        await Rotate(shell: 2, fragment: 1);

        Assert.Equal(0, await Spactl.Run("registry", "rollback", "--dry-run"));

        Assert.StartsWith("warning: the rollback would restore the client secret of", Assert.Single(Warnings), StringComparison.Ordinal);
        Assert.Equal(2, Spactl.Store.VersionCount(Harness.RegistryKey));
    }

    [Fact]
    public async Task Rollback_refused_across_a_rotated_secret_does_not_say_it_restored_one()
    {
        await world.Onboard();
        await Rotate(shell: 2, fragment: 1);
        JsonObject competing = await Spactl.LiveRegistry();
        competing["revision"] = 3;
        Spactl.StoreOverride = new RacingStore(Spactl.Store, Harness.RegistryKey, competing.ToJsonString());

        Assert.Equal(1, await Spactl.Run("registry", "rollback"));

        Assert.Contains("nothing was written", Spactl.Error.ToString(), StringComparison.Ordinal);
        Assert.Empty(Warnings);
    }

    /// <summary>
    /// A live entry written past spactl, holding a secret where a reference's version goes. The rollback
    /// that repairs it goes through, prints none of it (N-16), and reads only the registry and releases.
    /// </summary>
    [Fact]
    public async Task Rollback_over_a_live_entry_carrying_a_secret_value_writes_and_does_not_print_it()
    {
        const string Canary = "canary-secret-1983-do-not-print";
        await world.Onboard();
        JsonObject live = await Spactl.LiveRegistry();
        live["revision"] = 2;
        live["apps"]![0]!["oauth"]!["clientSecretRef"] = $"ssm:{ShellParameter}:{Canary}";
        live["apps"]![0]!["fragments"]![0]!["oauth"] = Canary;
        await world.OverwriteRegistry(live);
        Spactl.Store.Read.Clear();

        Assert.Equal(0, await Spactl.Run("registry", "rollback"));

        Assert.Empty(Warnings);
        Assert.DoesNotContain(Canary, Spactl.Error.ToString() + Spactl.Out, StringComparison.Ordinal);
        Assert.All(Spactl.Store.Read, key => Assert.True(
            key == Harness.RegistryKey || key.StartsWith($"apps/{FragmentWorld.AppId}/", StringComparison.Ordinal), key));
        Assert.Equal($"ssm:{ShellParameter}:1", await LiveReference());
    }
}
