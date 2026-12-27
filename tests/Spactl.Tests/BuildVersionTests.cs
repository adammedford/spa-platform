using Platform.Abstractions;

namespace Spactl.Tests;

/// <summary>
/// Where spactl reports a build version (contracts/telemetry.md -> "The build version"; ADR-0047 decision
/// 2; #1774): its own under <c>--version</c>, and each instance's in what <c>spactl wait</c> prints, with an
/// instance whose build predates the field named as it was before it.
/// </summary>
public sealed class BuildVersionTests : IDisposable
{
    private const string Gateway = "https://app1.spa-poc.test:8443";

    private readonly Harness spactl = new();

    public void Dispose() => spactl.Dispose();

    private Task<int> Wait(params string[] more) => spactl.RunRaw(["wait", "--url", Gateway, "--revision", "2", .. more]);

    [Fact]
    public async Task Version_prints_the_stamped_build_and_needs_nothing_else()
    {
        Assert.Equal(0, await spactl.RunRaw("--version"));

        Assert.Equal(GatewayBuild.Current.Version + Environment.NewLine, spactl.Out.ToString());
        Assert.Equal("", spactl.Error.ToString());
        Assert.Empty(spactl.Buckets);
    }

    [Theory]
    [InlineData("--version", "app", "list")]
    [InlineData("app", "list", "--version")]
    [InlineData("--version", "--version")]
    [InlineData("--version", "--config", "platform-config.json")]
    public async Task Version_with_anything_else_is_a_usage_error(params string[] args)
    {
        Assert.Equal(2, await spactl.RunRaw(args));

        Assert.Equal("", spactl.Out.ToString());
        Assert.Contains("--version", spactl.Error.ToString(), StringComparison.Ordinal);
        Assert.Empty(spactl.Buckets);
    }

    [Theory]
    [InlineData("\"1.4.0+a1b2c3d4e5f6\"", " (version 1.4.0+a1b2c3d4e5f6)")]
    [InlineData(null, "")]
    [InlineData("null", "")]
    [InlineData("\"\"", "")]
    [InlineData("\" \"", "")]
    public async Task Wait_names_the_build_that_answered_when_it_gives_one(string? version, string named)
    {
        spactl.Readyz.Script.Add(new ReadyzAnswer("aaaa", 2, version));

        Assert.Equal(0, await Wait());

        Assert.Equal($"Ready: {Gateway}/readyz reports revision 2{named}.{Environment.NewLine}", spactl.Out.ToString());
    }

    /// <summary>
    /// A version that is not a string makes the answer malformed, as a body that is not JSON is: it
    /// reports nothing, though it names a revision and an instance.
    /// </summary>
    [Theory]
    [InlineData("7")]
    [InlineData("true")]
    [InlineData("{}")]
    [InlineData("[\"new\"]")]
    public async Task Wait_reads_an_answer_whose_version_is_not_a_string_as_malformed(string version)
    {
        spactl.Readyz.Script.Add(ReadyzAnswer.Built("aaaa", 2, version));

        Assert.Equal(1, await Wait("--timeout", "0"));
        Assert.Contains("200 with no readable revision", spactl.Error.ToString(), StringComparison.Ordinal);

        Assert.Equal(1, await Wait("--timeout", "0", "--instances", "aaaa"));
        Assert.Contains("instance aaaa never answered", spactl.Error.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Wait_with_instances_names_each_ones_build_in_its_summary()
    {
        spactl.Readyz.Script.AddRange([ReadyzAnswer.Built("aaaa", 2, "\"new\""), ReadyzAnswer.At("bbbb", 2)]);

        Assert.Equal(0, await Wait("--instances", "aaaa,bbbb"));

        Assert.Equal(
            $"Ready: {Gateway}/readyz reports revision 2 or later from instance aaaa (version new) at revision 2, instance bbbb at revision 2.{Environment.NewLine}",
            spactl.Out.ToString());
    }

    [Fact]
    public async Task Wait_with_instances_names_the_build_of_each_one_still_behind()
    {
        spactl.Readyz.Script.AddRange([ReadyzAnswer.Built("aaaa", 1, "\"old\""), ReadyzAnswer.At("bbbb", 1)]);
        spactl.Readyz.Clock = spactl.Clock;

        Assert.Equal(1, await Wait("--instances", "aaaa,bbbb,cccc", "--timeout", "5"));

        Assert.Contains(
            ": instance aaaa (version old) last answered revision 1; instance bbbb last answered revision 1; instance cccc never answered.",
            spactl.Error.ToString(), StringComparison.Ordinal);
    }

    /// <summary>The latest answer's build is the one named, also once the instance is counted.</summary>
    [Fact]
    public async Task Wait_with_instances_keeps_each_ones_latest_build()
    {
        spactl.Readyz.Script.AddRange([
            ReadyzAnswer.Built("aaaa", 2, "\"first\""), ReadyzAnswer.Built("aaaa", 1, "\"second\""), ReadyzAnswer.At("bbbb", 2),
        ]);

        Assert.Equal(0, await Wait("--instances", "aaaa,bbbb"));

        Assert.Contains("instance aaaa (version second) at revision 2,", spactl.Out.ToString(), StringComparison.Ordinal);
    }
}
