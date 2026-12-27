using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using Gateway.IntegrationTests.Fragments;
using Gateway.TestHarness;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Platform.Registry;
using Platform.Testing;

namespace Gateway.IntegrationTests.Functional;

/// <summary>
/// N-16 for a request's query string, on the composed gateway (#1824; contracts/telemetry.md, "Never
/// logged"). Under the configuration the gateway ships, no line of the journey below renders a URL with
/// its query: the loggers that would write one are held quiet, so <c>Redaction.WithoutQueryStrings</c> is
/// given none to cut. The first test pins that. The second opens the filters, to show that those loggers do
/// write this journey's query and that the mark the first test looks for is the one the formatter leaves.
///
/// <para>Four loggers write this journey's query, and two places hold them:</para>
/// <list type="bullet">
/// <item><c>Microsoft.AspNetCore.Hosting.Diagnostics</c>, "Request starting" and "Request finished", at
/// Information: <c>LogFloors</c>.</item>
/// <item><c>Yarp.ReverseProxy.Forwarder.HttpForwarder</c>, "Proxying to", at Information:
/// <c>LogFloors</c>.</item>
/// <item><c>Microsoft.AspNetCore.Authentication.OpenIdConnect.OpenIdConnectHandler</c>, "MessageReceived",
/// at Trace: <c>LogFloors</c>.</item>
/// <item><c>Microsoft.AspNetCore.Server.Kestrel.BadRequests</c>, "bad request data", at Debug: the log
/// levels in <c>src/Gateway/appsettings.json</c> alone. A cell that sets
/// <c>Microsoft.AspNetCore.Server.Kestrel</c> to Debug writes the refused request line, and then only the
/// redaction stands between its query and the log.</item>
/// </list>
///
/// <para>Both verdicts read <see cref="LogReading.Rendered"/>, the bytes stdout would carry.
/// <see cref="LogReading.RenderedAndText"/> would not do: it also reads each record's text from before the
/// formatter, which holds the query whether or not the formatter then drops the line or cuts it.</para>
/// </summary>
public sealed class QueryStringLogTests
{
    private const string Hosting = "Microsoft.AspNetCore.Hosting.Diagnostics";
    private const string Forwarder = "Yarp.ReverseProxy.Forwarder.HttpForwarder";
    private const string OpenIdConnect = "Microsoft.AspNetCore.Authentication.OpenIdConnect.OpenIdConnectHandler";
    private const string BadRequests = "Microsoft.AspNetCore.Server.Kestrel.BadRequests";

    // What the formatter leaves where it took a value out. Without a "?" before it: "Request starting" and
    // "Request finished" hold the query in a property the formatter redacts by its name, QueryString, which
    // takes the "?" too. The second test holds this text to the formatter's.
    private const string Mark = "[redacted]";

    private const string QueryCanary = "a value in a request's query string";

    /// <summary>An upstream that refuses the connection: loopback's port 1, which nothing listens on.</summary>
    private const string Refusing = "http://127.0.0.1:1";

    /// <summary>The two-app cell. It lists three allowed upstreams, at indices 0 to 2, so this adds a fourth.</summary>
    private static GatewayHarnessOptions Options => new()
    {
        Configuration = new Dictionary<string, string?> { ["Policy:AllowedUpstreams:3"] = Refusing },
    };

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// The shipped log levels and <c>LogFloors</c> keep every line that carries a request's query out of the
    /// log: no rendered line holds the canary, and none holds the mark of a value taken out. The mark is the
    /// floors' assertion. A line a lowered floor lets through is still redacted, so the canary alone
    /// would not show it.
    /// </summary>
    [Fact]
    public async Task N16_no_line_that_carries_a_requests_query_passes_the_configured_log_floors()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(Options, Ct);
        string value = NewValue();
        await DriveAsync(harness, value);

        // The forwarder is not silent: it logs the failed call at Warning, above its floor, with no URL.
        Assert.True(
            harness.Log.Lines.Any(line => line.Category == Forwarder && line.Level == LogLevel.Warning),
            "the forwarder logged no failed call, so the journey did not reach it.");

        string[] passed = MarkedCategories(harness);
        Assert.True(passed.Length == 0, "a line the formatter had to redact passed the floors, from " + string.Join(", ", passed));
        SweepVerdict verdict = harness.Sweep(LogReading.Rendered, new Canary(QueryCanary, value));
        Assert.True(verdict.Failures.Count == 0, verdict.ToString());
    }

    /// <summary>
    /// The control. With every filter open the same journey makes all four loggers write the canary, so the
    /// first test's silence is the floors' and not the journey's. The formatter still drops the three that
    /// <c>LogFloors</c> names, and cuts the query from the fourth, Kestrel's: that rendered line is the one
    /// that carries the canary when <c>Redaction.WithoutQueryStrings</c> is bypassed.
    /// </summary>
    [Fact]
    public async Task N16_with_every_filter_open_the_formatter_drops_or_cuts_each_line_that_carries_a_requests_query()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(Options with
        {
            ConfigureServices = services => services.PostConfigure<LoggerFilterOptions>(filters =>
            {
                filters.Rules.Clear();
                filters.MinLevel = LogLevel.Trace;
            }),
        }, Ct);
        string value = NewValue();
        await DriveAsync(harness, value);

        // By category and never by line: a failure must not print the record, which holds the canary.
        string[] wrote = [.. harness.Log.Lines
            .Where(line => line.Text.Contains(value, StringComparison.Ordinal))
            .Select(line => line.Category).Distinct().Order(StringComparer.Ordinal)];
        Assert.Equal([OpenIdConnect, Hosting, BadRequests, Forwarder], wrote);

        SweepVerdict verdict = harness.Sweep(LogReading.Rendered, new Canary(QueryCanary, value));
        Assert.True(verdict.Failures.Count == 0, verdict.ToString());

        // Of those four only: at Trace, other loggers' lines have values redacted that are no query's.
        Assert.Equal([BadRequests], MarkedCategories(harness).Intersect(wrote));
    }

    /// <summary>
    /// One request to each path whose logger would write its URL's query, each query carrying
    /// <paramref name="value"/>: a proxied call, the same call to an upstream that refuses the connection, a
    /// callback, and a request line Kestrel cannot parse. Every line relied on is written before its response.
    /// </summary>
    private static async Task DriveAsync(GatewayHarness harness, string value)
    {
        HarnessApp app = harness.App("app1");
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, app, Ct);
        string call = app.Url("/api/echo/items/1?probe=" + value).ToString();

        Assert.Equal(HttpStatusCode.OK, await SendAsync(call));
        Assert.Equal(RefreshOutcome.Swapped, await harness.UpdateRegistryAsync(PointEchoAtTheRefusingUpstream, Ct));
        Assert.Equal(HttpStatusCode.BadGateway, await SendAsync(call));
        await SendAsync(app.Url($"/signin-oidc?code={value}&state={value}").ToString());

        // A space in the target makes the request line malformed, and Kestrel quotes the line it refused.
        RawResponse malformed = await RawHttp.SendAsync(harness.GatewayAddress, "GET", "/a b?probe=" + value, app.Host, ct: Ct);
        Assert.Equal(400, malformed.StatusCode);

        async Task<HttpStatusCode> SendAsync(string url)
        {
            (string traceId, RequestOptions options) = TracedLine.Options();
            BrowserResponse response = await browser.GetAsync(url, options, Ct);
            await TracedLine.OfAsync(harness, traceId, Ct);
            return response.StatusCode;
        }
    }

    private static void PointEchoAtTheRefusingUpstream(JsonObject document)
    {
        foreach (JsonNode? api in document["apps"]!.AsArray().SelectMany(app => app!["apis"]!.AsArray()))
        {
            if ((string?)api!["name"] == "echo")
            {
                api["upstream"] = Refusing;
            }
        }
    }

    private static string NewValue() => "query-canary-" + Guid.NewGuid().ToString("N");

    /// <summary>The categories of the rendered lines the formatter took a value out of.</summary>
    private static string[] MarkedCategories(GatewayHarness harness) =>
        [.. harness.Log.Json
            .Where(line => line.EnumerateObject().Any(field =>
                field.Value.ValueKind == JsonValueKind.String && field.Value.GetString()!.Contains(Mark, StringComparison.Ordinal)))
            .Select(line => line.GetProperty("category").GetString()!)
            .Distinct().Order(StringComparer.Ordinal)];
}
