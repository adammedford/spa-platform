using System.Net;
using System.Text.Json;
using Gateway.IntegrationTests.Functional;
using Gateway.TestHarness;
using Microsoft.AspNetCore.WebUtilities;
using OpenTelemetry.Metrics;
using Platform.Abstractions;

namespace Gateway.IntegrationTests.Fragments;

/// <summary>
/// <c>fragment_id</c> in the request telemetry, and N-16 over a fragment journey, on the composed gateway
/// (#1007, part of #961; contracts/telemetry.md). <c>tests/Platform.Telemetry.Tests/FragmentIdTests.cs</c>
/// proves the stage against a stand-in for host resolution; here the real host resolution pins the
/// <see cref="IFragmentFeature"/> the field is read from.
/// </summary>
public sealed class FragmentTelemetryTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// <c>fragment_id</c> is on the request line, <c>gateway.requests</c> and <c>security.rejections</c> for
    /// a request under a resolved fragment, and absent for a shell request, an unknown fragment id and a
    /// fragment-less host.
    /// </summary>
    [Fact]
    public async Task Fragment_id_is_on_the_line_and_both_counts_only_for_a_request_under_a_resolved_fragment()
    {
        // Mutation that turns it red: taking fragment_id from the path's first segment under /fragments/
        // rather than the pinned feature puts "nope" and "x" on lines 4 and 5 and on their points; leaving
        // it off security.rejections fails the rejection point.
        CapturedTelemetry telemetry = new();
        await using GatewayHarness harness = await GatewayHarness.StartAsync(
            telemetry.Options(GatewayHarnessOptions.Shell(1) with { Apps = ["shell", "app1"] }), Ct);
        HarnessApp shell = harness.App("shell");
        HarnessApp app1 = harness.App("app1");
        using TestBrowser browser = harness.CreateBrowser();
        await Fragments.LoginAsync(browser, shell, "/", Ct);
        await harness.SignInAsync(browser, "app1", Ct);
        await browser.NavigateAsync(shell.Url("/"), ct: Ct);

        JsonElement entry = await LineOfAsync(harness, options => browser.GetAsync(shell.Url("/fragments/orders/entry.js").ToString(), options, Ct));
        JsonElement api = await LineOfAsync(harness, options => browser.GetAsync(shell.Url("/fragments/orders/api/echo/items/1").ToString(), options, Ct));
        JsonElement document = await LineOfAsync(harness, options => browser.GetAsync(shell.Url("/").ToString(), options, Ct));
        JsonElement unknown = await LineOfAsync(harness, options => browser.GetAsync(shell.Url("/fragments/nope/a.js").ToString(), options, Ct));
        JsonElement reserved = await LineOfAsync(harness, options => browser.GetAsync(app1.Url("/fragments/x/a.js").ToString(), options, Ct));

        // A rejection under the resolved fragment: an unsafe call with no antiforgery token.
        JsonElement rejected = await LineOfAsync(harness, options => browser.FetchAsync(
            HttpMethod.Post, shell.Url("/fragments/orders/api/echo/items/2").ToString(), new StringContent("{}"), options, Ct));

        Assert.Equal("orders", entry.GetProperty("fragment_id").GetString());
        Assert.Equal("orders", api.GetProperty("fragment_id").GetString());
        Assert.Equal("orders", rejected.GetProperty("fragment_id").GetString());
        string rule = rejected.GetProperty("rule").GetString() ?? throw new InvalidOperationException($"the unsafe call was not rejected: {rejected}");
        foreach (JsonElement line in (JsonElement[])[document, unknown, reserved])
        {
            Assert.False(line.TryGetProperty("fragment_id", out _), line.GetRawText());
        }

        Assert.Equal("path.reserved", reserved.GetProperty("rule").GetString());

        // The counts. The meter listener is process-wide, so other harnesses' points are here too: each
        // check reads this test's points by its app ids and the values only this test's requests make.
        telemetry.Flush(harness);
        List<Dictionary<string, object?>> requests = Points(telemetry, "gateway.requests");
        List<Dictionary<string, object?>> rejections = Points(telemetry, "security.rejections");
        Assert.Contains(requests, tags => Equals(tags["app_id"], "shell") && Equals(tags.GetValueOrDefault("fragment_id"), "orders"));
        Assert.Contains(requests, tags => Equals(tags["app_id"], "shell") && !tags.ContainsKey("fragment_id"));
        Assert.Contains(rejections, tags => Equals(tags["rule"], rule) && Equals(tags["app_id"], "shell") && Equals(tags.GetValueOrDefault("fragment_id"), "orders"));
        Assert.Contains(rejections, tags => Equals(tags["rule"], "path.reserved") && Equals(tags["app_id"], "app1") && !tags.ContainsKey("fragment_id"));
        Assert.All(requests.Concat(rejections).Where(tags => tags.ContainsKey("fragment_id")),
            tags => Assert.Contains((string?)tags["fragment_id"], GatewayHarnessOptions.ShellFragmentIds));
    }

    /// <summary>
    /// N-16 over a fragment journey: a chain login at N = 2, fragment API calls that refresh both
    /// fragments' sets, and a logout that revokes all three. No fragment's or shell's client secret, no
    /// access, refresh or ID token, no authorization code, state or continuation, and no session key
    /// appears in any line the gateway logged, rendered or as the record's text: the harness's own search
    /// in its stricter reading (#1696; #1725).
    /// </summary>
    [Fact]
    public async Task N16_no_credential_of_a_fragment_journey_reaches_any_log_line()
    {
        // Mutations that turn it red (#1725): the chain step logging its continuation (BffFragments'
        // ChainAsync) fails the verdict; the transport recorder skipping a location's c fails the
        // continuation count, and the session store recorder skipping the key on create the session key's.
        await using GatewayHarness harness = await GatewayHarness.StartAsync(
            GatewayHarnessOptions.Shell(2) with { KeyRing = KeyRingSharing.OneParameterStore }, Ct);
        HarnessApp shell = harness.App("shell");
        using TestBrowser browser = harness.CreateBrowser();
        harness.Idp.Faults.AccessTokenLifetime = TimeSpan.FromMinutes(-10);
        BrowserResponse landed = await Fragments.LoginAsync(browser, shell, "/", Ct);
        harness.Idp.Faults.AccessTokenLifetime = TimeSpan.FromMinutes(5);
        Assert.Equal(HttpStatusCode.OK, landed.StatusCode);
        // Never Assert.Single over the keys: its failure would print every session key the store made, and
        // a test's output is a log too (N-16; #1725).
        int sessions = harness.SessionStore!.Created.Count;
        Assert.True(sessions == 1, $"the login made {sessions} sessions, not one.");

        foreach (HarnessFragment fragment in shell.Fragments)
        {
            Assert.Equal(fragment.ClientId, await Fragments.ClientIdAtEchoAsync(harness, browser, shell, fragment.FragmentId, Ct));
        }

        int refreshed = harness.Idp.RefreshGrants.Count(g => g.Ok);
        Assert.Equal(2, refreshed);
        BrowserResponse logout = await browser.SubmitFormAsync("/bff/logout", options: Steps.Manual, ct: Ct);
        Assert.Equal(HttpStatusCode.Redirect, logout.StatusCode);
        Assert.Equal(3, harness.Idp.Revocations.Count);

        // The journey's shape in the browser's URLs: one code per set, and a chain step's continuation.
        int legs = landed.RedirectedFrom.Count(url => QueryHelpers.ParseQuery(url.Query).ContainsKey("code"));
        int continuations = landed.RedirectedFrom.Count(url => QueryHelpers.ParseQuery(url.Query).ContainsKey("c"));
        Assert.Equal(1 + shell.Fragments.Length, legs);
        Assert.True(continuations >= 1, "the login made no chain step.");

        SweepVerdict verdict = harness.Sweep(LogReading.RenderedAndText);
        Assert.True(verdict.Failures.Count == 0, verdict.ToString());

        // What the search relied on, by kind, each at least what this journey made: it fails when the
        // harness stops recording a kind (#1696 Q4). Each set is issued once and each refresh issues one
        // more of each token; a logout's state is beyond the minimum.
        (string Kind, int Least)[] relied =
        [
            (CanaryKinds.AppClientSecret, harness.Apps.Count),
            (CanaryKinds.FragmentClientSecret, shell.Fragments.Length),
            (CanaryKinds.AccessToken, legs + refreshed),
            (CanaryKinds.RefreshToken, legs + refreshed),
            (CanaryKinds.IdToken, 1),
            (CanaryKinds.SessionKey, 1),
            (CanaryKinds.AuthorizationCode, legs),
            (CanaryKinds.State, legs),
            (CanaryKinds.Continuation, continuations),
        ];
        Assert.All(relied, kind => Assert.True(
            verdict.SearchedByKind.GetValueOrDefault(kind.Kind) >= kind.Least,
            $"{kind.Kind}: {verdict.SearchedByKind.GetValueOrDefault(kind.Kind)} searched, fewer than the journey's {kind.Least}."));
    }

    /// <summary>
    /// Sends one request under its own trace id and returns the one request line it produced. Counting
    /// lines before and after cannot say which is this request's: the line is written after the response
    /// can reach the browser, so the previous request's line can land after the count (CI run
    /// 45934858031 saw 11 lines where 10 were expected).
    /// </summary>
    private static async Task<JsonElement> LineOfAsync(GatewayHarness harness, Func<RequestOptions, Task<BrowserResponse>> send)
    {
        (string traceId, RequestOptions options) = TracedLine.Options();
        await send(options);
        return await TracedLine.OfAsync(harness, traceId, Ct);
    }

    private static List<Dictionary<string, object?>> Points(CapturedTelemetry telemetry, string name)
    {
        List<Dictionary<string, object?>> points = [];
        foreach (Metric metric in telemetry.Metrics.Where(m => m.Name == name && m.MeterName == "Platform.Telemetry"))
        {
            foreach (ref readonly MetricPoint point in metric.GetMetricPoints())
            {
                Dictionary<string, object?> tags = new(StringComparer.Ordinal);
                foreach (KeyValuePair<string, object?> tag in point.Tags)
                {
                    tags[tag.Key] = tag.Value;
                }

                points.Add(tags);
            }
        }

        return points;
    }
}
