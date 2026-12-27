using System.Net;
using System.Text.Json;
using Gateway.IntegrationTests.Fragments;
using Gateway.TestHarness;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Platform.Registry;
using Platform.Testing;

namespace Gateway.IntegrationTests.Functional;

/// <summary>
/// F-51: an object store outage while the composed gateway serves an asset and the app's document
/// (#1764, part of #1605; contracts/http-contract.md → "When a dependency is unavailable"). Before the
/// response starts it is 503 <c>store_unavailable</c>, never stored; after it, the connection is aborted
/// short of its <c>Content-Length</c>, so no browser caches a truncated file as whole.
///
/// The clock is a <c>FakeTimeProvider</c> started at the real time: advancing it fires the gateway's
/// deadlines, and a session signed in on it is still good. Every deadline is written here as a literal,
/// so a changed one fails.
/// </summary>
public sealed class ObjectStoreOutageTests
{
    private const string AssetName = "outage-canary-9c41d7";
    private const string AssetPath = "/assets/" + AssetName + ".js";
    private const string MessageCanary = "store-message-canary-5d1b0e";
    private const string AssetKind = "the asset's name";
    private const string KeyKind = "the object's key";
    private const string MessageKind = "the store exception's message";

    /// <summary>The size the asset endpoint reads a body in (#1586, Q5); the asset is three of them.</summary>
    private const int Chunk = 81920;

    private static readonly TimeSpan HeaderDeadline = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan ChunkDeadline = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan Tick = TimeSpan.FromTicks(1);

    /// <summary>Real time: how long a step may take before the test calls it hung.</summary>
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// F-51, first half: a non-refusal throw, the 10 s header deadline and the first chunk's 5 s read
    /// deadline each answer 503 <c>store_unavailable</c>, for an asset and for <c>/</c> alike, while
    /// <c>/healthz</c> and <c>/readyz</c> stay 200, and the file is served again once the fault clears.
    /// </summary>
    [Theory]
    [InlineData(AssetPath, "throw")]
    [InlineData(AssetPath, "header deadline")]
    [InlineData(AssetPath, "first chunk deadline")]
    [InlineData("/", "throw")]
    [InlineData("/", "header deadline")]
    [InlineData("/", "first chunk deadline")]
    public async Task An_object_store_failure_or_deadline_before_the_response_starts_is_503_store_unavailable_for_an_asset_and_the_document(
        string path, string fault)
    {
        FakeTimeProvider clock = TestClock.At(DateTimeOffset.UtcNow);
        await using GatewayHarness harness = await StartAsync(clock);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);
        Uri url = harness.App("app1").Url(path);
        string key = KeyOf(harness, path);
        BrowserResponse healthy = await browser.NavigateAsync(url, ct: Ct);
        Assert.Equal(HttpStatusCode.OK, healthy.StatusCode);
        (string trace, RequestOptions traced) = TracedLine.Options();

        ReadStall? stall = null;
        TimeSpan deadline = TimeSpan.Zero;
        switch (fault)
        {
            case "throw":
                harness.GatewayStore.Fail(key, new IOException(MessageCanary));
                break;
            case "header deadline":
                (stall, deadline) = (harness.GatewayStore.StallHeaders(key), HeaderDeadline);
                break;
            default:
                (stall, deadline) = (harness.GatewayStore.StallBody(key, chunks: 0), ChunkDeadline);
                break;
        }

        Task<BrowserResponse> asked = browser.NavigateAsync(url, traced, Ct);
        if (stall is not null)
        {
            await RunOutAsync(clock, stall, deadline);
        }

        BrowserResponse unavailable = await asked.WaitAsync(Patience, Ct);

        // The answer the browser contract names, with nothing left of the 200 the first chunk's case had set.
        Contract.ErrorRow row = Contract.Error("store_unavailable");
        Assert.Equal((HttpStatusCode)row.Status, unavailable.StatusCode);
        using (JsonDocument problem = JsonDocument.Parse(unavailable.Body))
        {
            Assert.Equal(row.Code, problem.RootElement.GetProperty("code").GetString());
        }

        // As a set: HttpClient writes the directives back in its own order.
        Assert.Equal<string>(
            ["no-store", "private"],
            [.. unavailable.Header("Cache-Control")!.Split(',', StringSplitOptions.TrimEntries).Order(StringComparer.Ordinal)]);
        Assert.Null(unavailable.Header("ETag"));

        // An answer, not a rejection and not a refused read: the request line says neither.
        JsonElement line = await TracedLine.OfAsync(harness, trace, Ct);
        Assert.Equal(row.Status, line.GetProperty("status").GetInt32());
        Assert.Equal(JsonValueKind.Null, line.GetProperty("rule").ValueKind);
        Assert.False(line.TryGetProperty("read_refused", out _), "a store outage's line carries read_refused.");
        CapturedLine warning = AssetWarning(harness);
        Assert.Equal(1003, warning.EventId.Id);
        Assert.Contains(new("Kind", path == "/" ? "shell" : "asset"), warning.State);
        Assert.Contains(new("ExceptionType", stall is null ? typeof(IOException).FullName : "deadline_exceeded"), warning.State);

        // With the fault still there, and the registry object's read failing as well: the task stays live
        // and ready at its revision, so the balancer keeps it.
        harness.GatewayStore.Fail(GatewayHarness.RegistryKey, new IOException(MessageCanary));
        Assert.Equal(RefreshOutcome.Failed, await harness.RefreshRegistryAsync(Ct));
        await AssertHealthyAndReadyAsync(harness);

        // The fault over, the live snapshot serves the same file.
        harness.GatewayStore.Clear(key);
        harness.GatewayStore.Clear(GatewayHarness.RegistryKey);
        BrowserResponse served = await browser.NavigateAsync(url, ct: Ct).WaitAsync(Patience, Ct);
        Assert.Equal(HttpStatusCode.OK, served.StatusCode);
        Assert.Equal(healthy.Bytes, served.Bytes);

        AssertNoCanary(harness);
    }

    /// <summary>
    /// F-51, second half: once the first chunk has reached the client, a failed read or the 5 s read
    /// deadline logs the one 1004 Warning and aborts the connection, so the client has fewer bytes than
    /// the <c>Content-Length</c> it was promised. The fault comes only after the client has read a body
    /// byte, so the abort cannot overtake the bytes before it.
    /// </summary>
    [Theory]
    [InlineData("failure")]
    [InlineData("deadline")]
    public async Task An_object_store_failure_or_deadline_after_the_first_chunk_aborts_the_connection_short_of_its_length(string fault)
    {
        FakeTimeProvider clock = TestClock.At(DateTimeOffset.UtcNow);
        await using GatewayHarness harness = await StartAsync(clock);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);
        Uri url = harness.App("app1").Url(AssetPath);
        string key = KeyOf(harness, AssetPath);
        (string trace, RequestOptions traced) = TracedLine.Options();
        ReadStall stall = harness.GatewayStore.StallBody(key, chunks: 1);

        // The browser reads a body whole and cannot show a short one, so this is its request by hand.
        using HttpMessageInvoker network = new(harness.CreateLoadBalancer());
        using HttpRequestMessage request = new(HttpMethod.Get, url);
        request.Headers.Add("Cookie", browser.Cookies.GetCookieHeader(url));
        request.Headers.Add("Sec-Fetch-Site", "same-origin");
        request.Headers.Add("Sec-Fetch-Mode", "no-cors");
        request.Headers.Add("Sec-Fetch-Dest", "script");
        request.Headers.Add("traceparent", traced.Headers["traceparent"]);
        using HttpResponseMessage response = await network.SendAsync(request, Ct).WaitAsync(Patience, Ct);
        await using Stream body = await response.Content.ReadAsStreamAsync(Ct);
        byte[] buffer = new byte[16384];
        long received = await body.ReadAsync(buffer, Ct).AsTask().WaitAsync(Patience, Ct);
        Assert.True(received > 0, "the client never had a byte of the first chunk.");

        if (fault == "deadline")
        {
            await RunOutAsync(clock, stall, ChunkDeadline);
        }
        else
        {
            await stall.Entered.WaitAsync(Patience, Ct);
            stall.Fail(new IOException(MessageCanary));
        }

        // Kestrel's abort reaches the client as a broken read, never as the end of the body.
        await Assert.ThrowsAnyAsync<IOException>(async () =>
        {
            int read;
            while ((read = await body.ReadAsync(buffer, Ct).AsTask().WaitAsync(Patience, Ct)) > 0)
            {
                received += read;
            }
        });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(3 * Chunk, response.Content.Headers.ContentLength);
        Assert.InRange(received, 1, Chunk);

        // The request line keeps the 200 that went out, and the Warning is what says it was cut short.
        Assert.Equal((int)HttpStatusCode.OK, (await TracedLine.OfAsync(harness, trace, Ct)).GetProperty("status").GetInt32());
        CapturedLine warning = AssetWarning(harness);
        Assert.Equal(1004, warning.EventId.Id);
        Assert.Contains(new("Kind", "asset"), warning.State);
        Assert.Contains(new("ExceptionType", fault == "deadline" ? "deadline_exceeded" : typeof(IOException).FullName), warning.State);
        await AssertHealthyAndReadyAsync(harness);

        harness.GatewayStore.Clear(key);
        BrowserResponse served = await browser.NavigateAsync(url, ct: Ct).WaitAsync(Patience, Ct);
        Assert.Equal(HttpStatusCode.OK, served.StatusCode);
        Assert.Equal(LargeAsset, served.Bytes);

        AssertNoCanary(harness);
    }

    /// <summary>A harness on <paramref name="clock"/> whose live release of app 1 also holds the asset, three chunks long.</summary>
    private static async Task<GatewayHarness> StartAsync(FakeTimeProvider clock)
    {
        GatewayHarness harness = await GatewayHarness.StartAsync(new GatewayHarnessOptions { Clock = clock }, Ct);
        await harness.PublishReleaseAsync(
            "app1", harness.Options.Release, new Dictionary<string, byte[]> { [AssetPath.TrimStart('/')] = LargeAsset }, Ct);
        return harness;
    }

    private static byte[] LargeAsset { get; } = [.. Enumerable.Range(0, 3 * Chunk).Select(i => (byte)('a' + (i % 26)))];

    private static string KeyOf(GatewayHarness harness, string path) =>
        Prefix(harness) + (path == "/" ? "index.html" : path.TrimStart('/'));

    private static string Prefix(GatewayHarness harness) => $"apps/app1/releases/{harness.Options.Release}/";

    /// <summary>Waits for the held read, then shows it is cut off at <paramref name="deadline"/> on the clock and not a tick before.</summary>
    private static async Task RunOutAsync(FakeTimeProvider clock, ReadStall stall, TimeSpan deadline)
    {
        CancellationToken read = await stall.Entered.WaitAsync(Patience, Ct);
        clock.Advance(deadline - Tick);
        Assert.False(read.IsCancellationRequested, $"the read was cut off before {deadline}.");
        clock.Advance(Tick);
        Assert.True(read.IsCancellationRequested, $"the read was not cut off at {deadline}.");
    }

    private static async Task AssertHealthyAndReadyAsync(GatewayHarness harness)
    {
        RawResponse healthz = await RawHttp.SendAsync(harness.GatewayAddress, "GET", "/healthz", "health.invalid", ct: Ct);
        Assert.Equal(200, healthz.StatusCode);
        (HttpStatusCode status, long? revision, _) = await harness.Hosts[0].ReadyzAsync(Ct);
        Assert.Equal((HttpStatusCode.OK, 1L), (status, revision));
    }

    private static CapturedLine AssetWarning(GatewayHarness harness) =>
        Assert.Single(harness.Log.Lines, line => line.Category == "Platform.Hosting.Assets" && line.Level >= LogLevel.Warning);

    /// <summary>No line holds the asset's name, any key of the release or the store exception's message (N-16).</summary>
    private static void AssertNoCanary(GatewayHarness harness)
    {
        SweepVerdict verdict = harness.Sweep(
            LogReading.RenderedAndText,
            new Canary(AssetKind, AssetName), new Canary(KeyKind, Prefix(harness)), new Canary(MessageKind, MessageCanary));
        Assert.True(verdict.Failures.Count == 0, verdict.ToString());
        Assert.All([AssetKind, KeyKind, MessageKind], kind => Assert.Equal(1, verdict.SearchedByKind.GetValueOrDefault(kind)));
    }
}
