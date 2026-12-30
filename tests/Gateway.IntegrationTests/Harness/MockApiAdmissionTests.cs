using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Gateway.TestHarness;

namespace Gateway.IntegrationTests.Harness;

/// <summary>
/// Which clients the harness's mock API admits (#1930): with
/// <see cref="GatewayHarnessOptions.ConfiguredMockApiAdmission"/>, the ones a deployed task's
/// configuration names (#1662), and without it every client of a shell with fragments (#998). Each call
/// goes through the gateway, and the answer read is the mock API's own, passed back.
/// </summary>
public sealed partial class MockApiAdmissionTests
{
    private const string Whoami = "whoami";
    private const string Pad = "pad?bytes=8";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>App 1 beside a shell with two fragments, one calling each of the mock API's listeners.</summary>
    private static GatewayHarnessOptions AppAndShell(bool configured) =>
        GatewayHarnessOptions.Shell(2) with { Apps = ["app1", "shell"], ConfiguredMockApiAdmission = configured };

    [Fact]
    public async Task With_the_configured_admission_a_fragment_is_admitted_on_pad_and_refused_on_whoami()
    {
        // Mutations that turn it red: Register still admitting every client under the option (/whoami
        // answers 200); MockApi:FragmentClients left out of the harness's configuration (/pad answers 403).
        await using GatewayHarness harness = await GatewayHarness.StartAsync(AppAndShell(configured: true), Ct);
        HarnessApp shell = harness.App("shell");
        using TestBrowser browser = await SignedInToShellAsync(harness);

        Assert.Equal(2, shell.Fragments.Length);
        foreach (HarnessFragment fragment in shell.Fragments)
        {
            BrowserResponse pad = await browser.GetAsync(FragmentUrl(shell, fragment, Pad), ct: Ct);
            Assert.True(pad.StatusCode == HttpStatusCode.OK, $"{fragment} on /pad answered {pad}: {pad.Body}");
            AssertNotAdmitted(await browser.GetAsync(FragmentUrl(shell, fragment, Whoami), ct: Ct));
        }
    }

    [Fact]
    public async Task With_the_configured_admission_the_shells_own_client_is_admitted_on_pad_alone_and_app_1s_on_whoami()
    {
        // Mutations that turn it red: Register still admitting every client under the option (the shell's
        // /whoami answers 200); the fragments' ids alone in MockApi:FragmentClients (the shell's /pad
        // answers 403, #1932); another client in MockApi:App1Client (app 1's /whoami answers 403).
        await using GatewayHarness harness = await GatewayHarness.StartAsync(AppAndShell(configured: true), Ct);
        HarnessApp shell = harness.App("shell");
        using TestBrowser browser = await SignedInToShellAsync(harness);

        AssertNotAdmitted(await browser.GetAsync(ShellUrl(shell, Whoami), ct: Ct));
        BrowserResponse pad = await browser.GetAsync(ShellUrl(shell, Pad), ct: Ct);
        Assert.True(pad.StatusCode == HttpStatusCode.OK, $"the shell's own call to /pad answered {pad}: {pad.Body}");

        using TestBrowser app1Browser = harness.CreateBrowser();
        await harness.SignInAsync(app1Browser, "app1", Ct);
        BrowserResponse app1 = await app1Browser.GetAsync("/api/orders/whoami", ct: Ct);
        AssertAdmittedAs(harness.App("app1").ClientId, app1);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task With_the_configured_admission_an_app_with_no_fragments_adds_no_client_to_pad(bool givenAnEmptyList)
    {
        // Mutations that turn it red: every app's client in MockApi:FragmentClients, and not only those of
        // the apps with fragments (#1932); an app whose list of fragments is empty counted among those
        // (the second case alone). Asked on reports, because orders admits app 1's client whatever the
        // list holds.
        GatewayHarnessOptions options = AppAndShell(configured: true);
        if (givenAnEmptyList)
        {
            options = options with { Fragments = new Dictionary<string, IReadOnlyList<string>>(options.Fragments) { ["app1"] = [] } };
        }

        await using GatewayHarness harness = await GatewayHarness.StartAsync(options, Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);

        AssertNotAdmitted(await browser.GetAsync("/api/reports/" + Pad, ct: Ct));
    }

    [Fact]
    public async Task By_default_the_shells_client_and_each_fragments_are_admitted_on_whoami()
    {
        // Mutations that turn it red: ConfiguredMockApiAdmission defaulting to true; Register admitting no
        // client whatever the option says.
        GatewayHarnessOptions options = GatewayHarnessOptions.Shell(2);
        await using GatewayHarness harness = await GatewayHarness.StartAsync(options, Ct);
        HarnessApp shell = harness.App("shell");
        using TestBrowser browser = await SignedInToShellAsync(harness);

        AssertAdmittedAs(shell.ClientId, await browser.GetAsync(ShellUrl(shell, Whoami), ct: Ct));
        Assert.Equal(2, shell.Fragments.Length);
        foreach (HarnessFragment fragment in shell.Fragments)
        {
            AssertAdmittedAs(fragment.ClientId, await browser.GetAsync(FragmentUrl(shell, fragment, Whoami), ct: Ct));
        }
    }

    /// <summary>
    /// The harness's configuration has the platform root's keys, so the option starts the mock API from
    /// what the cell does. It compares key names and not values, so it cannot show that the two list
    /// different clients. The root's <c>MockApi__FragmentClients</c> is held by the run
    /// <c>the_mock_api_admits_the_client_of_each_app_with_fragments_and_every_fragment_client_on_pad</c> of
    /// <c>infra/envs/poc/platform/tests/root.tftest.hcl</c>, and the harness's by the tests above. A change
    /// to <c>infra/</c> alone skips the .NET tests (<c>.github/touches.sh</c>), so a drift made there shows
    /// at the next change that runs them.
    /// </summary>
    [Fact]
    public void The_configured_admission_sets_the_keys_the_platform_root_sets()
    {
        // Mutations that turn it red: MockApi:FragmentClients left out of the harness's configuration; a
        // key the root does not set added to it; a key added to, or every key removed from, the root's map.
        string platform = File.ReadAllText(
            Path.Combine(FixtureFiles.RepositoryRoot, "infra", "envs", "poc", "platform", "main.tf"));

        string[] root = RootKeys(platform);
        string[] harness = [.. GatewayHarness.MockApiConfiguration("https://issuer.example", AppAndShell(configured: true)).Keys];

        Assert.Equal(root, harness.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void The_root_key_reader_counts_only_keys_set_in_the_map_and_fails_on_none()
    {
        // Mutations that turn it red: reading the whole file rather than the map; counting a commented
        // key; returning an empty list when the map holds no key.
        const string Planted = """
            locals {
              "MockApi__Before" = 1
              mock_api_configuration = {
                "MockApi__Issuer"  = local.issuer
                # "MockApi__Commented" = 1
                "MockApi__New" = "x"
              }
              "MockApi__After" = 1
            }
            """;
        Assert.Equal(["MockApi:Issuer", "MockApi:New"], RootKeys(Planted));

        Assert.ThrowsAny<Xunit.Sdk.XunitException>(() => RootKeys("mock_api_configuration = {\n  # \"MockApi__Issuer\" = 1\n}\n"));
        Assert.ThrowsAny<Xunit.Sdk.XunitException>(() => RootKeys("\"MockApi__Issuer\" = 1\n"));
    }

    /// <summary>The <c>MockApi__</c> keys set in the root's <c>mock_api_configuration</c>, sorted, with <c>__</c> read as <c>:</c>.</summary>
    private static string[] RootKeys(string terraform)
    {
        // A map that is not found reads as an empty one, which the assertion below refuses.
        string map = MockApiConfigurationMap().Match(terraform).Groups[1].Value;
        string[] keys =
        [
            .. MockApiKey().Matches(map)
                .Select(key => key.Groups[1].Value.Replace("__", ":", StringComparison.Ordinal))
                .Order(StringComparer.Ordinal),
        ];
        Assert.True(keys.Length > 0, "this test finds no MockApi__ key in the map mock_api_configuration of infra/envs/poc/platform/main.tf.");
        return keys;
    }

    // To the first line that is a closing brace alone, which is the map's own.
    [GeneratedRegex(@"^[ \t]*mock_api_configuration[ \t]*=[ \t]*\{(.*?)^[ \t]*\}[ \t]*$", RegexOptions.Singleline | RegexOptions.Multiline, RegexTimeout.Milliseconds)]
    private static partial Regex MockApiConfigurationMap();

    [GeneratedRegex(@"^[ \t]*""?(MockApi__\w+)""?[ \t]*=", RegexOptions.Multiline, RegexTimeout.Milliseconds)]
    private static partial Regex MockApiKey();

    private static async Task<TestBrowser> SignedInToShellAsync(GatewayHarness harness)
    {
        TestBrowser browser = harness.CreateBrowser();
        await FragmentRequests.LoginAsync(browser, harness.App("shell"), "/", Ct);
        return browser;
    }

    // Every shell in these tests calls orders; a fragment's one API is the first its definition lists.
    private static string ShellUrl(HarnessApp shell, string route) => shell.Url("/api/orders/" + route).ToString();

    private static string FragmentUrl(HarnessApp shell, HarnessFragment fragment, string route)
    {
        string api = FixtureFiles.AppDefinition(shell.AppId)["fragments"]!.AsArray()
            .Single(definition => definition!["fragmentId"]!.GetValue<string>() == fragment.FragmentId)!["apis"]![0]!["name"]!.GetValue<string>();
        return shell.Url($"/fragments/{fragment.FragmentId}/api/{api}/{route}").ToString();
    }

    private static void AssertAdmittedAs(string clientId, BrowserResponse response)
    {
        Assert.True(response.StatusCode == HttpStatusCode.OK, $"{clientId} answered {response}: {response.Body}");
        using JsonDocument body = JsonDocument.Parse(response.Body);
        Assert.Equal(clientId, body.RootElement.GetProperty("clientId").GetString());
    }

    private static void AssertNotAdmitted(BrowserResponse response)
    {
        Assert.True(response.StatusCode == HttpStatusCode.Forbidden, $"answered {response}: {response.Body}"); // Not an Errors row: the mock API's own answer, passed back.
        using JsonDocument body = JsonDocument.Parse(response.Body);
        Assert.Equal("client_not_admitted", body.RootElement.GetProperty("error").GetString());
    }
}
