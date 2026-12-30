using Gateway.E2ETests.Stack;
using Gateway.TestHarness;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// The browser rows' real engines (<see cref="PlaywrightEngines"/>), held against what a stand-in load balancer
/// received (#1933). Chromium alone: the hermetic suites install no other engine (docs/dependencies.md).
/// </summary>
public sealed class PlaywrightEnginesTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly string[] FetchMetadata = ["Sec-Fetch-Site", "Sec-Fetch-Mode", "Sec-Fetch-Dest"];

    /// <summary>The local stack as the engines' target: the test provider approves at once, so there is no login to complete.</summary>
    private static EngineTarget TargetOf(LocalStack stack) =>
        new(LocalStack.Domain, new Uri("https://" + stack.LoadBalancer.Endpoint).Port, stack.ProviderHost, (_, _, _) => Task.CompletedTask) { TrustedKeys = [stack.LoadBalancer.Spki] };

    [Fact]
    public async Task Chromium_through_the_routing_proxy_records_each_chain_step_with_the_fetch_metadata_the_listener_received()
    {
        // Mutation: reading Request.Headers in HopRecorder, as before #1933, leaves every step's three values empty and
        // fails the comparison: the gap #1011 row 9 found in Chromium on the cell.
        await using LocalStack stack = await LocalStack.StartAsync(GatewayHarnessOptions.Shell(2));
        HarnessApp shell = stack.App("shell");
        await using PlaywrightEngines engines = new(TargetOf(stack), shell);
        (IReadOnlyList<IEngine> launched, IReadOnlyList<string> refused) = await engines.LaunchAsync(["chromium"], Ct);
        Assert.Empty(refused);
        await using IEnginePage page = await Assert.Single(launched).OpenAsync(Ct);

        Navigation navigation = await page.NavigateAsync(shell.Url("/bff/login?returnUrl=%2F"), fill: true, "/", Ct);

        Assert.Equal("/", navigation.Landed);
        // Three steps at N = 2: one per fragment, and the last, which goes to returnUrl.
        Hop[] steps = [.. navigation.Hops.Where(hop => !hop.OnProvider && hop.Path == "/bff/chain")];
        Exchange[] received = [.. stack.LoadBalancer.Exchanges.Where(exchange => exchange.Url.AbsolutePath == "/bff/chain")];
        Assert.Equal(3, received.Length);
        Assert.All(received, exchange => Assert.All(FetchMetadata, name => Assert.False(string.IsNullOrEmpty(exchange.Sent(name)), $"the listener received no {name}")));
        Assert.Equal(
            received.Select(exchange => (exchange.Sent("Sec-Fetch-Site"), exchange.Sent("Sec-Fetch-Mode"), exchange.Sent("Sec-Fetch-Dest"))),
            steps.Select(step => (step.Site, step.Mode, step.Dest)));
        Assert.Equal(2, FragmentsNavigations.ChainHops(navigation).Count);
    }

    [Fact]
    public async Task The_drivers_engines_do_not_ignore_certificate_errors()
    {
        // Mutation: IgnoreHTTPSErrors = true in PlaywrightEngines' context lands the driver's page and fails the first
        // assertion.
        await using LocalStack local = await LocalStack.StartAsync();
        int port = new Uri("https://" + local.LoadBalancer.Endpoint).Port;
        RecordedRunner runner = new((_, _) => "{}");
        DeployedStack? stack = null;
        FragmentsStack.Environment.Value = name => name switch
        {
            StackSwitch.Variable => "deployed",
            FragmentsEvidence.Variable => Path.GetTempPath(), // Named, as the driver requires, and never written: no row runs.
            _ => null,
        };
        FragmentsStack.Deployed.Value = new DeployedPath(
            async () => stack = await DeployedStack.StartAsync(new DeployedStackSetup(
                Cell.Parse(await File.ReadAllTextAsync(Path.Combine(FixtureFiles.RepositoryRoot, "contracts", "infra-outputs.example.json"), Ct)), "outputs.json", runner, port) { Quiet = TimeSpan.Zero }),
            runner);
        await using FragmentsDriver driver = await FragmentsDriver.StartAsync();
        HarnessApp app = stack!.App(driver.Shell);

        Navigation refused = await HealthAsync(driver.Engines, app);

        Assert.Null(refused.Landed);
        Assert.Empty(refused.Hops);
        Assert.DoesNotContain(local.LoadBalancer.Exchanges, exchange => exchange.Url.AbsolutePath == "/healthz");

        // The same values with the stand-in's key trusted do land, so it was the certificate that stopped the driver's.
        await using PlaywrightEngines trusting = new(EngineTarget.Of(stack, app) with { TrustedKeys = [local.LoadBalancer.Spki] }, app);
        Navigation landed = await HealthAsync(trusting, app);
        Assert.Equal("/healthz", landed.Landed);
        Assert.Equal(200, Assert.Single(landed.Hops).Status);
    }

    private static async Task<Navigation> HealthAsync(PlaywrightEngines engines, HarnessApp app)
    {
        (IReadOnlyList<IEngine> launched, IReadOnlyList<string> refused) = await engines.LaunchAsync(["chromium"], Ct);
        Assert.Empty(refused);
        await using IEnginePage page = await Assert.Single(launched).OpenAsync(Ct);
        return await page.NavigateAsync(app.Url("/healthz"), fill: false, "/healthz", Ct);
    }
}
