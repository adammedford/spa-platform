using System.Net;
using System.Text.Json;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// What a cell's mock API says to the calls O2 and O3 send (#1937). The rehearsals run where the harness admits every
/// client of the shell; this asks a mock API configured as the platform root configures it
/// (<see cref="GatewayHarnessOptions.ConfiguredMockApiAdmission"/>), through the gateway, so the client is the one the
/// gateway uses for the path. O2's first sitting met the refusal on the cell for all 120 of its calls (#1011).
/// </summary>
public sealed class FragmentsAdmissionTests
{
    private const string Shell = "shell";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task The_cells_mock_api_admits_every_call_O2_and_O3_send()
    {
        // Mutations that turn it red: any one of the two drives' paths put back to /whoami (FragmentsWorkloads.ShellCallPath
        // or FragmentCallPath, or the path in SuccessorRace.RunAsync); the shell's own client left out of
        // GatewayHarness.MockApiConfiguration's MockApi:FragmentClients, which refuses /api/orders/pad alone.
        await using GatewayHarness harness = await StartAsync();
        (string[] contention, string[] successor) = await SentAsync(harness);

        Assert.Empty(await RefusedAsync(harness, contention.Union(successor)));
    }

    [Fact]
    public async Task A_call_the_cells_mock_api_refuses_is_named()
    {
        // Mutations that turn it red: RefusedAsync returning an empty list; dropping ConfiguredMockApiAdmission from the
        // harness's options, which admits the shell's client on every route.
        await using GatewayHarness harness = await StartAsync();

        Assert.Equal([ContinuityDriver.ApiPath], await RefusedAsync(harness, [ContinuityDriver.ApiPath]));
    }

    [Fact]
    public async Task The_paths_asked_are_the_ones_the_two_drives_send()
    {
        // Mutation: SentAsync leaving out either drive.
        await using GatewayHarness harness = await StartAsync();

        (string[] contention, string[] successor) = await SentAsync(harness);

        Assert.Equal(FragmentsObserver.DueSets, contention.Length);
        Assert.Contains("/api/orders/pad?bytes=1", contention);
        Assert.Single(successor);
    }

    private static Task<GatewayHarness> StartAsync() =>
        GatewayHarness.StartAsync(GatewayHarnessOptions.Shell(FragmentsObserver.DueSets - 1) with { ConfiguredMockApiAdmission = true }, Ct);

    /// <summary>The <paramref name="paths"/> the mock API refused the gateway's client for; any answer but its 200 or its <c>client_not_admitted</c> fails the test.</summary>
    private static async Task<IReadOnlyCollection<string>> RefusedAsync(GatewayHarness harness, IEnumerable<string> paths)
    {
        using TestBrowser browser = harness.CreateBrowser();
        await FragmentRequests.LoginAsync(browser, harness.App(Shell), "/", Ct);
        List<string> refused = [];
        foreach (string path in paths)
        {
            BrowserResponse answer = await browser.GetAsync(harness.App(Shell).Url(path).ToString(), ct: Ct);
            if (answer.StatusCode == HttpStatusCode.OK)
            {
                continue;
            }

            Assert.True(answer.StatusCode == HttpStatusCode.Forbidden, $"{path} answered {answer}"); // Not an Errors row: the mock API's own answer, passed back.
            using JsonDocument body = JsonDocument.Parse(answer.Body);
            Assert.Equal("client_not_admitted", body.RootElement.GetProperty("error").GetString());
            refused.Add(path);
        }

        return refused;
    }

    /// <summary>The API paths O2's and O3's own drives send for the harness's live entry, each once: the drives run whole, over sessions that record and answer.</summary>
    private static async Task<(string[] Contention, string[] Successor)> SentAsync(GatewayHarness harness)
    {
        Cell cell = Cell.Parse(StandInCell.OutputsOf(harness).ToJsonString());
        RecordedRunner runner = new CellAnswers { Registry = () => harness.RegistryDocument, Service = () => CellService.Steady(2) }
            .Runner(command => throw new InvalidOperationException($"no recorded answer for {command.Program}"));
        IReadOnlyList<LiveFragment> live = await new FragmentsReaders(cell, runner).LiveFragmentsAsync(Shell, Ct);

        RecordingSessions contention = new();
        await new FragmentsWorkloads(cell, runner, contention) { Delay = (_, _) => Task.CompletedTask }.ContentionAsync(live, Ct);
        RecordingSessions successor = new();
        await new SuccessorRace(successor) { Delay = (_, _) => Task.CompletedTask }.RunAsync(live.First(fragment => fragment.Apis.Count > 0), 1, Ct);
        return (contention.Paths, successor.Paths);
    }

    private sealed class RecordingSessions : ISuccessorSessions, IOverlappedSession
    {
        private readonly HashSet<string> paths = new(StringComparer.Ordinal);

        public string[] Paths => [.. paths];

        public int ChainCallbacks => 0;

        public Task<(Step Step, SessionCookies? Cookies)> SignInAsync(string name, CancellationToken ct) =>
            Task.FromResult<(Step, SessionCookies?)>((Answered(name, 302), new SessionCookies("")));

        public Task<Step> SendAsync(string name, string path, SessionCookies cookies, CancellationToken ct)
        {
            paths.Add(path);
            return Task.FromResult(Answered(name, 200));
        }

        public Task<Step> LogoutAsync(string name, SessionCookies cookies, CancellationToken ct) => Task.FromResult(Answered(name, 302));

        public Task<(IReadOnlyList<Step> Steps, IOverlappedSession Session)> OverlapAsync(string name, string fallbackFragment, CancellationToken ct) =>
            Task.FromResult<(IReadOnlyList<Step>, IOverlappedSession)>(([], this));

        public Task<Step> FallbackAsync(string name, string fragmentId, CancellationToken ct) => Task.FromResult(Answered(name, 302));

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;

        private static Step Answered(string name, int status) => new(name, ClientTrace.Fresh().TraceId, DateTimeOffset.UtcNow, status);
    }
}
