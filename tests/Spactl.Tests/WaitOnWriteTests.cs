using System.Text.Json.Nodes;
using Spactl;

namespace Spactl.Tests;

/// <summary>
/// <c>--wait</c> on the six commands that write a registry revision (#1629): after a write that applied,
/// the command waits as <c>spactl wait</c> does for the revision it wrote, and exits with the wait's
/// result. A registry change is done when every instance serves it, not when S3 holds it (change request
/// P2-5). The seam is the command line, observed through its exit code, its two streams, the store and
/// the <c>/readyz</c> stub's requests, as every other spactl test observes it.
/// </summary>
public sealed class WaitOnWriteTests : IDisposable
{
    private const string Gateway = "https://app1.spa-poc.test:8443";

    private readonly FragmentWorld world = new();

    private Harness Spactl => world.Spactl;

    public void Dispose() => world.Dispose();

    /// <summary>The six registry writes, as their first two words.</summary>
    public static TheoryData<string> Writes => ["registry apply", "registry rollback", "release activate", "fragment activate", "app add", "app remove"];

    private string[] OutLines => Spactl.Out.ToString().Split(Environment.NewLine, StringSplitOptions.RemoveEmptyEntries);

    /// <summary>
    /// Publishes r1 and r2 of app1 and adds it at r1 with its fragment at f1, so each of the six
    /// commands has a valid change to make.
    /// </summary>
    private async Task Onboard()
    {
        await world.Onboard("r1", "f1");
        Assert.Equal(0, await world.PublishShell("r2"));
        Assert.Equal(0, await world.PublishFragment("f2"));
    }

    /// <summary>Each write's command line, making a change the live registry does not hold yet.</summary>
    private string[] WriteOf(string write) => write switch
    {
        "registry apply" => ["registry", "apply", Spactl.WriteFile("next.json", NextDocument())],
        "registry rollback" => ["registry", "rollback"],
        "release activate" => ["release", "activate", FragmentWorld.AppId, "r2"],
        "fragment activate" => ["fragment", "activate", FragmentWorld.AppId, FragmentWorld.FragmentId, "f2"],
        "app add" => ["app", "add", world.Definition(), "--release", "r2"],
        "app remove" => ["app", "remove", FragmentWorld.AppId],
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

    /// <summary>Onboards, and for a rollback makes the version before the live one it needs.</summary>
    private async Task Ready(string write)
    {
        await Onboard();
        if (write == "registry rollback")
        {
            Assert.Equal(0, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2"));
        }
    }

    private async Task<long> LiveRevision() => (await Spactl.LiveRegistry())["revision"]!.GetValue<long>();

    [Theory]
    [MemberData(nameof(Writes))]
    public void Usage_lists_wait_and_its_options_on_each_registry_write(string write)
    {
        List<string> lines = [.. SpactlApp.Usage.Split('\n')];
        int first = lines.FindIndex(line => line.TrimStart().StartsWith("spactl " + write + " ", StringComparison.Ordinal));
        Assert.True(first >= 0, $"Usage has no line for {write}.");
        string own = string.Join('\n', lines.Skip(first).TakeWhile((line, index) => index == 0 || !line.TrimStart().StartsWith("spactl ", StringComparison.Ordinal)));

        Assert.Contains("[--wait --url <gateway origin> [--instances <id,id,...>] [--timeout <seconds>]]", own, StringComparison.Ordinal);
    }

    /// <summary>
    /// Every write, with --wait and each of the wait's options, writes its revision, prints it first,
    /// then reads /readyz until the stub reports it: the stub reports the live object's revision and
    /// names its instance "stub", so --instances stub is satisfied once the write has landed.
    /// </summary>
    [Theory]
    [MemberData(nameof(Writes))]
    public async Task Each_write_with_wait_prints_the_applied_revision_then_waits_for_it(string write)
    {
        await Ready(write);
        string[] args = [.. WriteOf(write), "--wait", "--url", Gateway, "--instances", ReadyzStub.Instance, "--timeout", "5"];
        Spactl.Readyz.Lag = 2;

        Assert.Equal(0, await Spactl.Run(args));

        Assert.Equal("", Spactl.Error.ToString());
        long revision = await LiveRevision();
        string[] printed = OutLines;
        int applied = Array.FindIndex(printed, line => line.StartsWith($"Applied revision {revision}:", StringComparison.Ordinal));
        int ready = Array.FindIndex(printed, line => line.StartsWith("Ready:", StringComparison.Ordinal));
        Assert.True(applied >= 0, $"No 'Applied revision {revision}' line in: {Spactl.Out}");
        Assert.True(ready > applied, $"The wait's line does not follow the write's in: {Spactl.Out}");
        Assert.Equal(3, Spactl.Readyz.Requests.Count);
        Assert.All(Spactl.Readyz.Requests, uri => Assert.Equal(new Uri(Gateway + "/readyz"), uri));
    }

    [Fact]
    public async Task App_add_with_wait_exits_0_after_printing_applied_revision_n()
    {
        Assert.Equal(0, await world.PublishShell("r1"));
        Assert.Equal(0, await world.PublishFragment("f1"));

        Assert.Equal(0, await Spactl.Run(
            "app", "add", world.Definition(), "--release", "r1", "--fragment-release", $"{FragmentWorld.FragmentId}=f1",
            "--wait", "--url", Gateway));

        Assert.Equal("Applied revision 1: 1 app(s).", OutLines[0]);
        Assert.Equal($"Ready: {Gateway}/readyz reports revision 1.", OutLines[^1]);
    }

    [Theory]
    [MemberData(nameof(Writes))]
    public async Task Wait_without_url_is_a_usage_error_and_writes_nothing(string write)
    {
        await Ready(write);
        int versions = Spactl.Store.VersionCount(Harness.RegistryKey);

        Assert.Equal(2, await Spactl.Run([.. WriteOf(write), "--wait"]));

        Assert.Contains("--url", Spactl.Error.ToString(), StringComparison.Ordinal);
        Assert.Equal("", Spactl.Out.ToString());
        Assert.Equal(versions, Spactl.Store.VersionCount(Harness.RegistryKey));
        Assert.Empty(Spactl.Readyz.Requests);
    }

    [Theory]
    [MemberData(nameof(Writes))]
    public async Task Wait_with_dry_run_is_a_usage_error(string write)
    {
        await Ready(write);

        Assert.Equal(2, await Spactl.Run([.. WriteOf(write), "--dry-run", "--wait", "--url", Gateway]));

        Assert.Contains("--dry-run", Spactl.Error.ToString(), StringComparison.Ordinal);
        Assert.Equal("", Spactl.Out.ToString());
        Assert.Empty(Spactl.Readyz.Requests);
    }

    [Theory]
    [InlineData("--url", Gateway)]
    [InlineData("--instances", "aaaa")]
    [InlineData("--timeout", "5")]
    public async Task A_wait_option_without_wait_is_a_usage_error(string option, string value)
    {
        await Onboard();
        int versions = Spactl.Store.VersionCount(Harness.RegistryKey);

        Assert.Equal(2, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2", option, value));

        Assert.Contains($"{option} is read only with --wait", Spactl.Error.ToString(), StringComparison.Ordinal);
        Assert.Equal(versions, Spactl.Store.VersionCount(Harness.RegistryKey));
    }

    [Fact]
    public async Task Wait_with_a_bad_url_is_a_usage_error_before_the_write()
    {
        await Onboard();
        int versions = Spactl.Store.VersionCount(Harness.RegistryKey);

        Assert.Equal(2, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2", "--wait", "--url", "ftp://gateway"));

        Assert.Equal(versions, Spactl.Store.VersionCount(Harness.RegistryKey));
    }

    /// <summary>
    /// The stub never reaches the written revision: the write's line stays on the screen, and the
    /// command exits with spactl wait's timeout code (1) and says the revision was written.
    /// </summary>
    [Fact]
    public async Task A_wait_that_times_out_prints_the_revision_and_says_it_was_written()
    {
        await Onboard();
        Spactl.Readyz.Script.Add(ReadyzAnswer.At(ReadyzStub.Instance, 1));
        Spactl.Readyz.Clock = Spactl.Clock;

        Assert.Equal(1, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2", "--wait", "--url", Gateway, "--timeout", "3"));

        long revision = await LiveRevision();
        Assert.Equal(2, revision);
        Assert.Contains("Applied revision 2: 1 app(s).", OutLines);
        string error = Spactl.Error.ToString();
        Assert.Contains("Revision 2 was written", error, StringComparison.Ordinal);
        Assert.Contains("not yet reported", error, StringComparison.Ordinal);
        Assert.Contains("the last answer was revision 1", error, StringComparison.Ordinal);

        // The line to wait again is one spactl wait accepts: it requires --url (review of #1629).
        Assert.Contains($"Run spactl wait --url {Gateway} --revision 2 to wait for it again.", error, StringComparison.Ordinal);
        Assert.True(Spactl.Readyz.Requests.Count > 1);
    }

    /// <summary>With --instances, the line to wait again says to list the same instances (review of #1629).</summary>
    [Fact]
    public async Task A_wait_with_instances_that_times_out_says_to_wait_again_with_the_same_instances()
    {
        await Onboard();
        Spactl.Readyz.Script.Add(ReadyzAnswer.At("aaaa", 1));
        Spactl.Readyz.Clock = Spactl.Clock;

        Assert.Equal(1, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2", "--wait", "--url", Gateway, "--instances", "aaaa", "--timeout", "3"));

        Assert.Contains(
            $"Run spactl wait --url {Gateway} --revision 2 with the same --instances to wait for it again.",
            Spactl.Error.ToString(),
            StringComparison.Ordinal);
    }

    /// <summary>
    /// With two instances listed, the wait ends on the fourth read, the first at which both have
    /// answered at 2 or later, as spactl wait --instances does.
    /// </summary>
    [Fact]
    public async Task With_instances_the_wait_ends_only_once_every_listed_instance_reports_the_revision()
    {
        await Onboard();
        Spactl.Readyz.Script.AddRange([
            ReadyzAnswer.At("aaaa", 2), ReadyzAnswer.At("bbbb", 1),
            ReadyzAnswer.At("aaaa", 1), ReadyzAnswer.At("bbbb", 3),
            ReadyzAnswer.At("aaaa", 2), ReadyzAnswer.At("bbbb", 2),
        ]);

        Assert.Equal(0, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r2", "--wait", "--url", Gateway, "--instances", "aaaa,bbbb"));

        Assert.Equal(2, await LiveRevision());
        Assert.Equal(4, Spactl.Readyz.Requests.Count);
        Assert.StartsWith("Ready:", OutLines[^1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_refused_write_makes_no_readyz_request()
    {
        await Onboard();

        Assert.Equal(1, await Spactl.Run("app", "remove", "nosuchapp", "--wait", "--url", Gateway));

        Assert.Contains("no app 'nosuchapp'", Spactl.Error.ToString(), StringComparison.Ordinal);
        Assert.Empty(Spactl.Readyz.Requests);
    }

    [Fact]
    public async Task Nothing_to_change_makes_no_readyz_request()
    {
        await Onboard();

        Assert.Equal(0, await Spactl.Run("release", "activate", FragmentWorld.AppId, "r1", "--wait", "--url", Gateway));

        Assert.Contains("Nothing to change: the live registry already says so.", OutLines);
        Assert.Empty(Spactl.Readyz.Requests);
    }
}
