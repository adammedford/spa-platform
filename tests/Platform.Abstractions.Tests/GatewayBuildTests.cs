using System.Reflection;

namespace Platform.Abstractions.Tests;

/// <summary>
/// The build version a gateway or <c>spactl</c> reports (ADR-0047 decision 2). What a build stamps is
/// proved by <c>tools/build_version_stamp_tests.py</c>; this is that the stamp is what is read.
/// </summary>
public sealed class GatewayBuildTests
{
    [Fact]
    public void The_current_build_is_the_one_stamped_into_Platform_Abstractions()
    {
        string? stamped = InformationalVersionOf(typeof(AppDefinition).Assembly);

        Assert.False(string.IsNullOrWhiteSpace(stamped), "the build stamped no informational version to read.");
        // This project's file stamps it apart, so a Current that read the entry assembly would show below.
        Assert.NotEqual(stamped, InformationalVersionOf(Assembly.GetEntryAssembly()!));
        Assert.Equal(stamped, GatewayBuild.Current.Version);
    }

    [Fact]
    public void A_build_carries_the_version_it_was_given() =>
        Assert.Equal("1.4.0+a1b2c3d4e5f6.dirty", new GatewayBuild("1.4.0+a1b2c3d4e5f6.dirty").Version);

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData(" ")]
    public void A_build_with_no_version_is_refused(string? version) =>
        Assert.ThrowsAny<ArgumentException>(() => new GatewayBuild(version!));

    private static string? InformationalVersionOf(Assembly assembly) =>
        assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
}
