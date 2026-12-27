using Amazon.Runtime;
using Platform.Abstractions;

namespace Spactl;

/// <summary>
/// spactl's commands (plan row 2.6; docs/plan/05-infrastructure-and-cost.md, "Deployment and rollback"):
/// <c>registry validate</c>, <c>registry apply</c>, <c>registry rollback</c>, <c>release publish</c>,
/// <c>release activate</c>, <c>fragment publish</c>, <c>fragment activate</c>, <c>app validate</c>,
/// <c>app add</c>, <c>app remove</c>, <c>app list</c>, <c>app show</c> and <c>wait</c>; and
/// <c>--version</c>, alone, which prints the build version this spactl carries (ADR-0047 decision 2).
///
/// Exit codes: 0 done, 1 refused (the reason is on standard error, and nothing was written that the
/// reason names), 2 a command line spactl cannot run. The one exit 1 after a write is a registry write's
/// <c>--wait</c> timing out (<c>Commands.WaitForAsync</c>, #1629): its reason says the revision was written.
/// </summary>
public static class SpactlApp
{
    public const string Usage = """
        Usage:
          spactl registry validate <registry.json> --config <platform-config.json> [--offline]
          spactl registry apply    <registry.json> --config <platform-config.json> [--dry-run]
                                   [--wait --url <gateway origin> [--instances <id,id,...>] [--timeout <seconds>]]
          spactl registry rollback [--to-revision <N>] --config <platform-config.json> [--dry-run]
                                   [--wait --url <gateway origin> [--instances <id,id,...>] [--timeout <seconds>]]
          spactl release publish   <appId> <directory> <release>
          spactl release activate  <appId> <release> --config <platform-config.json> [--dry-run]
                                   [--wait --url <gateway origin> [--instances <id,id,...>] [--timeout <seconds>]]
          spactl fragment publish  <appId> <fragmentId> <directory> <release> [--entry <file>]
          spactl fragment activate <appId> <fragmentId> <release> --config <platform-config.json>
                                   [--dry-run] [--wait --url <gateway origin> [--instances <id,id,...>] [--timeout <seconds>]]
          spactl app validate      <definition.json> --config <platform-config.json>
          spactl app add           <definition.json> [--release <release>]
                                   [--fragment-release <fragmentId=release,...>] --config <platform-config.json>
                                   [--dry-run] [--wait --url <gateway origin> [--instances <id,id,...>] [--timeout <seconds>]]
          spactl app remove        <appId> --config <platform-config.json> [--dry-run]
                                   [--wait --url <gateway origin> [--instances <id,id,...>] [--timeout <seconds>]]
          spactl app list
          spactl app show          <appId>
          spactl wait              --url <gateway origin> --revision <N> [--instances <id,id,...>]
                                   [--timeout <seconds>]
          spactl --version

        The bucket and Region come from --outputs <outputs.json>, a cell's infrastructure outputs
        document, or from --bucket and --region; there is no default. app add always needs --outputs,
        for the app's client. --config is a platform configuration file in the shape of
        contracts/platform-config.schema.json; its Policy and Issuers sections bound the registry.
        --dry-run reads the live registry, builds the next one and makes every check the write makes,
        then prints the next revision and each entry it would add, remove or change, and writes nothing.
        --wait, after a write that applied a revision, waits for that revision as spactl wait does, with
        its --url, --instances and --timeout, and exits with the wait's result; a refused write and
        "Nothing to change" never wait, and --wait with --dry-run is refused: a dry run writes nothing.
        app list and app show read the live registry back and write nothing: list prints each app's host
        and release, and each fragment's, show one entry as the registry holds it; each ends with the
        live revision it read.
        --version, which takes nothing else, prints the build version of this spactl. wait names the build
        version of the gateway that answered, or of each instance, where /readyz reports one.
        """;

    /// <summary>The one option that is a whole command line: no command, no value, no configuration.</summary>
    private const string Version = "--version";

    /// <summary>The bucket options every command that reaches the store accepts.</summary>
    private static readonly string[] Bucket = ["--outputs", "--bucket", "--region"];

    /// <summary>The flag every registry write accepts: check and print the change, write nothing (#1627).</summary>
    private const string DryRun = "--dry-run";

    /// <summary>
    /// The options every registry write accepts to wait for the revision it applied (#1629): --wait,
    /// and <c>spactl wait</c>'s own options but --revision, which the write supplies.
    /// </summary>
    private static readonly string[] Wait = [Commands.WaitFlag, .. Commands.WaitOptions];

    /// <summary>The options each command reads, as <see cref="Usage"/> lists them; any other is refused.</summary>
    private static readonly Dictionary<string, HashSet<string>> Options = new(StringComparer.Ordinal)
    {
        ["registry validate"] = [.. Bucket, "--config", "--offline"],
        ["registry apply"] = [.. Bucket, "--config", DryRun, .. Wait],
        ["registry rollback"] = [.. Bucket, "--config", "--to-revision", DryRun, .. Wait],
        ["release publish"] = [.. Bucket],
        ["release activate"] = [.. Bucket, "--config", DryRun, .. Wait],
        ["fragment publish"] = [.. Bucket, "--entry"],
        ["fragment activate"] = [.. Bucket, "--config", DryRun, .. Wait],
        ["app validate"] = ["--config"],
        ["app add"] = [.. Bucket, "--config", "--release", "--fragment-release", DryRun, .. Wait],
        ["app remove"] = [.. Bucket, "--config", DryRun, .. Wait],

        // Read-only (#1628): they validate nothing, so they take no --config.
        ["app list"] = [.. Bucket],
        ["app show"] = [.. Bucket],
        ["wait"] = ["--url", "--revision", "--instances", "--timeout"],
    };

    public static async Task<int> RunAsync(IReadOnlyList<string> args, SpactlEnvironment environment, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(args);
        ArgumentNullException.ThrowIfNull(environment);

        try
        {
            // Before the parser, which would read it as an option that needs a value (#1774).
            if (args.Contains(Version, StringComparer.Ordinal))
            {
                if (args.Count != 1)
                {
                    throw new UsageException($"{Version} takes no other argument.");
                }

                await environment.Out.WriteLineAsync(GatewayBuild.Current.Version);
                return 0;
            }

            Arguments arguments = Arguments.Parse(args);
            Commands commands = new(arguments, environment);
            string command = string.Join(' ', arguments.Positional.Take(arguments.Positional.FirstOrDefault() == "wait" ? 1 : 2));
            arguments.AcceptOnly(Options.TryGetValue(command, out HashSet<string>? accepted) ? accepted : throw new UsageException(Usage));
            return command switch
            {
                "registry validate" => await commands.RegistryValidateAsync(ct),
                "registry apply" => await commands.WriteAsync(commands.RegistryApplyAsync, ct),
                "registry rollback" => await commands.WriteAsync(commands.RegistryRollbackAsync, ct),
                "release publish" => await commands.ReleasePublishAsync(ct),
                "release activate" => await commands.WriteAsync(commands.ReleaseActivateAsync, ct),
                "fragment publish" => await commands.FragmentPublishAsync(ct),
                "fragment activate" => await commands.WriteAsync(commands.FragmentActivateAsync, ct),
                "app validate" => await commands.AppValidateAsync(),
                "app add" => await commands.WriteAsync(commands.AppAddAsync, ct),
                "app remove" => await commands.WriteAsync(commands.AppRemoveAsync, ct),
                "app list" => await commands.AppListAsync(ct),
                "app show" => await commands.AppShowAsync(ct),
                "wait" => await commands.WaitAsync(ct),
                _ => throw new UsageException(Usage),
            };
        }
        catch (UsageException usage)
        {
            await environment.Error.WriteLineAsync(usage.Message);
            return 2;
        }
        catch (RefusedException refused)
        {
            await environment.Error.WriteLineAsync(refused.Message);
            return 1;
        }
        catch (ObjectReadRefusedException refused)
        {
            // S3's 403 AccessDenied on a read, which the store raises as this neutral exception and so
            // neither AWS handler below catches. It means the key is missing or these credentials may
            // not read it, and spactl cannot tell which, so it stops: the registry read, the release
            // prefix check and a resumed publish's byte comparison each propagate it rather than read it
            // as "missing" or "different bytes", and nothing after the refused read is written (change
            // request contracts/changes/issue-381-object-read-refusal.md, item 1). The key is a bucket
            // path, never a credential.
            await environment.Error.WriteLineAsync(
                $"The read of {refused.Key} was refused: the object is missing or not readable with these " +
                "credentials, and spactl cannot tell which. Nothing after that read was written.");
            return 1;
        }
        catch (AmazonServiceException aws)
        {
            // S3's own refusal (access denied, no such bucket). The SDK's message names the error, never
            // a credential.
            await environment.Error.WriteLineAsync($"S3 refused the request: {aws.ErrorCode} {aws.Message}");
            return 1;
        }
        catch (AmazonClientException aws)
        {
            // Nothing was sent: no credentials or no region to send them to.
            await environment.Error.WriteLineAsync($"The AWS request could not be made: {aws.Message}");
            return 1;
        }
    }
}
