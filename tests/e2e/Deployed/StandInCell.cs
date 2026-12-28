using System.Globalization;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Text.Json.Nodes;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// A deployed stack over the hermetic cell, with no AWS (#211): the harness, a loopback TLS listener standing in
/// for the ALB at the tunnel's local port, a recorded runner that answers the AWS CLI from the harness (its
/// captured lines, its registry document, a service desiring two tasks), and the <see cref="DeployedStack"/> built
/// on them. It has one host, whose lines stand on one stream, whatever count the service gives. Its disposal ends
/// the listener and the harness; whoever holds <see cref="Stack"/>, a row or a driver, disposes that first.
/// </summary>
internal sealed class StandInCell : IAsyncDisposable
{
    /// <summary>The one gateway task the stand-in's lines name.</summary>
    public const string TaskId = "local";

    /// <summary>The contract's example outputs document, whose names, clients apart, are the stand-in's cell's.</summary>
    public static readonly string ExampleOutputs = Path.Combine(FixtureFiles.RepositoryRoot, "contracts", "infra-outputs.example.json");

    private StandInCell(GatewayHarness harness, TlsLoadBalancer tunnel, RecordedRunner runner, IReadOnlyList<LogQuery> logReads, DeployedStack stack)
    {
        Harness = harness;
        Tunnel = tunnel;
        Runner = runner;
        LogReads = logReads;
        Stack = stack;
    }

    public GatewayHarness Harness { get; }

    public TlsLoadBalancer Tunnel { get; }

    public RecordedRunner Runner { get; }

    public IReadOnlyList<LogQuery> LogReads { get; }

    public DeployedStack Stack { get; }

    /// <summary>
    /// The stand-in over a harness started with <paramref name="options"/>. A line reaches the recorded CloudWatch
    /// when <paramref name="shipped"/> says so, every line when it is null. With <paramref name="environment"/> the
    /// stack reads its variables from it and the runner answers spactl, as <c>SPACTL</c> or the <c>dotnet run</c>
    /// fallback names it, with no output; without it, the process's variables, and spactl has no recorded answer.
    /// </summary>
    public static async Task<StandInCell> StartAsync(
        GatewayHarnessOptions? options = null, Func<JsonElement, bool>? shipped = null, Dictionary<string, string>? environment = null)
    {
        CancellationToken ct = TestContext.Current.CancellationToken;
        GatewayHarness harness = await GatewayHarness.StartAsync(options, ct);
        TlsLoadBalancer? tunnel = null;
        try
        {
            tunnel = await TlsLoadBalancer.StartAsync(harness.GatewayAddress, LocalStack.Domain, ct);
            Cell cell = Cell.Parse(OutputsOf(harness).ToJsonString());
            string? spactl = environment?.GetValueOrDefault("SPACTL", "dotnet");
            List<LogQuery> reads = [];
            CellAnswers answers = new()
            {
                Lines = query => { reads.Add(query); return CloudWatch(harness, cell, query, shipped ?? (_ => true)); },
                Service = () => CellService.Steady(2),
                Registry = () => harness.RegistryDocument,
            };
            RecordedRunner runner = answers.Runner(command => command switch
            {
                _ when command.Program == spactl => new CommandResult(0, ""),
                // A driver's evidence directory is the test's own, outside the repository: ignored, as a sitting's is.
                { Program: "git", Arguments: [.., "check-ignore", "-q", "--", _] } => new CommandResult(0, ""),
                _ => throw new InvalidOperationException($"no recorded answer for {command.Program} {string.Join(' ', command.Arguments)}"),
            });
            string spki = tunnel.Spki;
            DeployedStack stack = await DeployedStack.StartAsync(new DeployedStackSetup(cell, ExampleOutputs, runner,
                int.Parse(tunnel.Endpoint.Split(':')[1], CultureInfo.InvariantCulture))
            {
                Environment = environment is null ? System.Environment.GetEnvironmentVariable : name => environment.GetValueOrDefault(name),
                // The workstation trusts the ALB through certs.sh's authority; the stand-in by its key.
                TrustedKeys = [spki],
                RawValidation = (_, certificate, _, _) => certificate is X509Certificate2 presented && ForeignSites.SpkiOf(presented) == spki,
                // Each stand-in's recorded log is its own, so no line of an earlier stack can reach it.
                Quiet = TimeSpan.Zero,
                // The captured log holds a line within milliseconds of its request, as CloudWatch does not.
                RuleArrival = TimeSpan.FromSeconds(10),
            });
            return new StandInCell(harness, tunnel, runner, reads, stack);
        }
        catch
        {
            if (tunnel is not null)
            {
                await tunnel.DisposeAsync();
            }

            await harness.DisposeAsync();
            throw;
        }
    }

    /// <summary>
    /// The outputs document with the client of each app the harness registered: the contract's example, whose
    /// provider is a Cognito domain the browser never reaches, since the test provider approves at once.
    /// </summary>
    public static JsonObject OutputsOf(GatewayHarness harness)
    {
        JsonObject document = JsonNode.Parse(File.ReadAllText(ExampleOutputs))!.AsObject();
        JsonNode example = document["clients"]!["app1"]!;
        document["clients"] = new JsonObject(harness.Apps.Values.Select(app =>
        {
            // The rest is what spactl's schema requires: where a secret stands, never one.
            JsonObject client = example.DeepClone().AsObject();
            client["clientId"] = app.ClientId;
            client.Remove("fragments"); // app1's own, which no other app has.
            return KeyValuePair.Create<string, JsonNode?>(app.AppId, client);
        }));
        return document;
    }

    /// <summary>
    /// The lines a log read gets for the cell's log group and the gateway's stream prefix from its start
    /// time: the gateway's lines, stamped with their own <c>ts</c>.
    /// </summary>
    private static IEnumerable<CellLine> CloudWatch(GatewayHarness harness, Cell cell, LogQuery query, Func<JsonElement, bool> shipped)
    {
        Assert.Equal(cell.LogGroup, query.LogGroup);
        Assert.Equal(CellAws.GatewayStreamPrefix, query.StreamPrefix);

        return [.. harness.Log.Json
            .Select(line => (At: DateTimeOffset.FromUnixTimeMilliseconds(DateTimeOffset.Parse(line.GetProperty("ts").GetString()!, CultureInfo.InvariantCulture).ToUnixTimeMilliseconds()), Line: line))
            .Where(entry => entry.At >= query.StartTime && shipped(entry.Line))
            .Select(entry => CellLine.OnTask(TaskId, entry.At, entry.Line))];
    }

    public async ValueTask DisposeAsync()
    {
        await Tunnel.DisposeAsync();
        await Harness.DisposeAsync();
    }
}
