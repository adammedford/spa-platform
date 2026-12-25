using System.Reflection;

namespace Platform.Abstractions;

/// <summary>
/// Which build of the unit of adoption is running: GLOSSARY.md's Build version, the string
/// <c>Directory.Build.props</c> stamps at compile time (ADR-0047 decisions 1 and 2). It is read from
/// the binary and never from the environment, so no setting can make a build report another's name.
/// contracts/telemetry.md -> "The build version" says where the gateway reports it.
///
/// A type and not a string, so that a host can be given one: two hosts in one test process carry the
/// same stamp, and the mixed-build proof (F-54) needs them to report different builds.
/// </summary>
public sealed class GatewayBuild
{
    /// <summary>What a build given neither a release version nor a commit is called (ADR-0047).</summary>
    private const string Unset = "unset";

    /// <exception cref="ArgumentException">The version is null, empty or white space.</exception>
    public GatewayBuild(string version)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(version);
        Version = version;
    }

    /// <summary>
    /// The build this process runs, from the informational version of this type's own assembly. Not the
    /// entry assembly's: under a test host that is the test project, which is not the gateway.
    /// </summary>
    public static GatewayBuild Current { get; } = new(Stamped());

    /// <summary>The build version, such as <c>1.4.0+a1b2c3d4e5f6</c>.</summary>
    public string Version { get; }

    private static string Stamped()
    {
        string? stamped = typeof(GatewayBuild).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
        return string.IsNullOrWhiteSpace(stamped) ? Unset : stamped;
    }
}
