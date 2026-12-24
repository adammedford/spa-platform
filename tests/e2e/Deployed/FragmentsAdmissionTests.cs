using System.Net;
using System.Text.Json;
using Gateway.E2ETests.Stack;
using Gateway.TestHarness;

namespace Gateway.E2ETests.Deployed;

/// <summary>
/// What a cell's mock API says to the calls O2 and O3 send (#1937). The rehearsals run where the harness admits every
/// client of the shell; this asks a mock API configured as the platform root configures it
/// (<see cref="GatewayHarnessOptions.ConfiguredMockApiAdmission"/>), through the gateway, so the client is the one the
/// gateway uses for the path. O2's first sitting met these answers on the cell (#1011).
/// </summary>
public sealed class FragmentsAdmissionTests
{
    private const string Shell = "shell";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// The calls the cell's mock API refuses today, which is every one the two drives send. #1932 decided it: the drives
    /// move to <c>/pad</c>, where a fragment's client is admitted, and the shell's client is admitted there too. The
    /// change that moves them (#1943) takes the entries out.
    /// </summary>
    private static readonly string[] KnownRefusals =
    [
        "/api/orders/whoami",
        "/fragments/alerts/api/orders/whoami",
        "/fragments/order-history/api/orders/whoami",
        "/fragments/orders/api/orders/whoami",
        "/fragments/report-archive/api/reports/whoami",
        "/fragments/reports/api/reports/whoami",
    ];

    [Fact]
    public async Task The_cells_mock_api_refuses_exactly_the_calls_of_O2_and_O3_the_table_lists()
    {
        // Mutation: removing one entry from KnownRefusals, or dropping ConfiguredMockApiAdmission from the harness's options,
        // which admits every listed call.
        await using GatewayHarness harness = await StartAsync();

        string[] disagreements = Disagreements(await RefusedAsync(harness), KnownRefusals);

        Assert.True(disagreements.Length == 0, string.Join("; ", disagreements));
    }

    [Fact]
    public async Task A_refused_call_the_table_misses_and_a_listed_call_the_mock_api_admits_are_each_named()
    {
        // Mutation: dropping either half of Disagreements.
        await using GatewayHarness harness = await StartAsync();
        Assert.Equal(["/api/orders/whoami is refused and not in the table"], Disagreements(await RefusedAsync(harness), KnownRefusals[1..]));

        harness.MockApi.AdmissionOf("orders").Admit(harness.App(Shell).ClientId, "/whoami");

        Assert.Equal(["/api/orders/whoami is in the table and admitted"], Disagreements(await RefusedAsync(harness), KnownRefusals));
    }

    [Fact]
    public async Task The_paths_asked_are_the_ones_the_two_drives_send()
    {
        // Mutation: SentAsync leaving out either drive.
        await using GatewayHarness harness = await StartAsync();

        (string[] contention, string[] successor) = await SentAsync(harness);

        Assert.Equal(FragmentsObserver.DueSets, contention.Length);
        Assert.Contains(ContinuityDriver.ApiPath, contention);
        Assert.Single(successor);
    }

    private static Task<GatewayHarness> StartAsync() =>
        GatewayHarness.StartAsync(GatewayHarnessOptions.Shell(FragmentsObserver.DueSets - 1) with { ConfiguredMockApiAdmission = true }, Ct);

    private static string[] Disagreements(IReadOnlyCollection<string> refused, IReadOnlyCollection<string> known) =>
    [
        .. refused.Except(known).Select(path => $"{path} is refused and not in the table"),
        .. known.Except(refused).Select(path => $"{path} is in the table and admitted"),
    ];

    /// <summary>The drives' paths the mock API refused the gateway's client for; any answer but its 200 or its <c>client_not_admitted</c> fails the test.</summary>
    private static async Task<IReadOnlyCollection<string>> RefusedAsync(GatewayHarness harness)
    {
        (string[] contention, string[] successor) = await SentAsync(harness);
        using TestBrowser browser = harness.CreateBrowser();
        await FragmentRequests.LoginAsync(browser, harness.App(Shell), "/", Ct);
        List<string> refused = [];
        foreach (string path in contention.Union(successor))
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
