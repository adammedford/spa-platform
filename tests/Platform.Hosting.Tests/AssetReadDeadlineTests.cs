using System.Globalization;
using System.Net.Sockets;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Platform.Abstractions;
using Platform.Testing;

namespace Platform.Hosting.Tests;

/// <summary>
/// The asset endpoint's bounds on its two reads of the object store, and what it does when one fails
/// on either side of the response's start (#1760; #1586, Q2, Q5, Q6; #1598, Q2): 10 s per
/// <c>GetAsync</c>, 5 s per read of the body, a 503 <c>store_unavailable</c> while the response can
/// still say so, and an aborted connection once it cannot.
///
/// <para>Two seams. Over the socket, through <see cref="HostingHost"/> on a <see cref="TestClock"/>,
/// for what a client sees: the status, the headers, and a body shorter than its
/// <c>Content-Length</c>. On the endpoint itself, over a <see cref="DefaultHttpContext"/> whose
/// response starts at its first write, for what the socket cannot show: the chunk buffer returned to
/// its pool, the abort called or not, a write slower than the read deadline. Every duration is a
/// literal, never the endpoint's constant, so a changed deadline fails here.</para>
///
/// <para>Each mutation below was run against this class and <see cref="AssetReadRefusalTests"/>,
/// 73 tests, and its count is of those.</para>
/// </summary>
public sealed class AssetReadDeadlineTests
{
    private const string Release = "2026-10-12-abc1234";

    private const int Chunk = 81920;

    private const string NoStore = "private, no-store";

    private const string Navigation = "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8\r\n";

    private const string StreamFailedTemplate =
        "The object store stream failed mid-response for the {Kind} of app {AppId} release {Release}: {ExceptionType}; aborting the connection.";

    private static readonly AppDefinition App1 = TestApps.Entry("app1", release: Release);

    private static readonly string Prefix = $"apps/{App1.AppId}/releases/{App1.Release}/";

    private static readonly TimeSpan Tick = TimeSpan.FromTicks(1);

    // Real time, not the test clock: how long a step may take before the test calls it hung. A
    // deadline that never fires would otherwise leave the test waiting forever, which the run's own
    // --timeout cannot end, since an endpoint stalled on a read never sees the run's token.
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>
    /// A <c>GetAsync</c> that never answers is cut off at 10 s on the host's clock, not a tick before,
    /// and answers 503 <c>store_unavailable</c>, never cached, with no rule id and no refusal marked,
    /// for an asset and for the app's document alike. The Warning is the 1003 line, naming the
    /// deadline, not the cancellation the store threw for it.
    ///
    /// <para>Mutations: hand the store the request's token alone, and the read never ends (3); a
    /// 20 s deadline (3); log the thrown type in place of <c>deadline_exceeded</c>, and these three
    /// rows fail with the stall rows of the next two tests (5); register no clock in
    /// <see cref="HostingHost"/>, so the endpoint runs on the system's, and the same five fail, since
    /// the read's token is still live once the test clock has passed the deadline (5).</para>
    /// </summary>
    [Theory]
    [InlineData("/assets/app-3f2a.js", "assets/app-3f2a.js", "asset")]
    [InlineData("/", "index.html", "shell")]
    [InlineData("/index.html", "index.html", "shell")]
    public async Task A_GetAsync_that_never_answers_is_503_store_unavailable_at_ten_seconds(string path, string key, string kind)
    {
        FakeTimeProvider clock = TestClock.New();
        ScriptedObjectStore store = ScriptedObjectStore.NeverAnswering();
        await using HostingHost gateway = await HostingHost.StartAsync(Snapshots.With(1, App1), Ct, store, telemetry: true, clock: clock);

        Task<RawResponse> sent = gateway.SendAsync("GET", App1.Host, path, Ct, Navigation);
        CancellationToken read = await store.Entered.ReadAsync(Ct).AsTask().WaitAsync(Patience, Ct);
        clock.Advance(TimeSpan.FromSeconds(10) - Tick);
        Assert.False(read.IsCancellationRequested, "the header read was cut off before 10 s");
        clock.Advance(Tick);
        Assert.True(read.IsCancellationRequested, "the header read was not cut off at 10 s on the host's clock");
        RawResponse response = await sent.WaitAsync(Patience, Ct);

        AssertStoreUnavailable(response, gateway);
        Assert.Equal([Prefix + key], store.KeysRead);
        CapturedLine warning = SingleWarning(gateway.Log);
        Assert.Equal(1003, warning.EventId.Id);
        Assert.Contains(new KeyValuePair<string, object?>("Kind", kind), warning.State);
        Assert.Contains(new KeyValuePair<string, object?>("ExceptionType", "deadline_exceeded"), warning.State);
    }

    /// <summary>
    /// The first read of the body comes before the first write, so a first read that stalls for 5 s
    /// or throws is answered while the response has not started: the 200, its
    /// <c>Content-Length</c>, its <c>ETag</c> and its year-long <c>immutable</c> caching are cleared,
    /// and the answer is the same 503 as a failed <c>GetAsync</c>, with the 1003 Warning.
    ///
    /// <para>Mutations: read with the request's token alone, or a 10 s chunk deadline, and the stall
    /// row fails, with the stall rows of the next test and of the buffer test (4 each); skip the
    /// clear, and both rows fail on the <c>immutable</c> header and the <c>ETag</c> (2).</para>
    /// </summary>
    [Theory]
    [InlineData("stall")]
    [InlineData("throw")]
    public async Task A_first_chunk_read_that_stalls_or_throws_is_503_with_the_200_headers_cleared(string failure)
    {
        FakeTimeProvider clock = TestClock.New();
        ScriptedStream body = new(failure == "stall" ? ScriptedStream.Stall() : ScriptedStream.Throw(new IOException("The connection was reset.")));
        ScriptedObjectStore store = ScriptedObjectStore.Serving(body, length: 100);
        await using HostingHost gateway = await HostingHost.StartAsync(Snapshots.With(1, App1), Ct, store, telemetry: true, clock: clock);

        Task<RawResponse> sent = gateway.SendAsync("GET", App1.Host, "/assets/app-3f2a.js", Ct, "Accept: */*\r\n");
        if (failure == "stall")
        {
            (_, CancellationToken read) = await body.Entered.ReadAsync(Ct).AsTask().WaitAsync(Patience, Ct);
            clock.Advance(TimeSpan.FromSeconds(5) - Tick);
            Assert.False(read.IsCancellationRequested, "the chunk read was cut off before 5 s");
            clock.Advance(Tick);
            Assert.True(read.IsCancellationRequested, "the chunk read was not cut off at 5 s on the host's clock");
        }

        RawResponse response = await sent.WaitAsync(Patience, Ct);

        AssertStoreUnavailable(response, gateway);
        Assert.DoesNotContain("immutable", response.Header("cache-control") ?? "", StringComparison.Ordinal);
        Assert.Null(response.Header("etag"));
        CapturedLine warning = SingleWarning(gateway.Log);
        Assert.Equal(1003, warning.EventId.Id);
        Assert.Contains(new KeyValuePair<string, object?>("Kind", "asset"), warning.State);
        Assert.Contains(
            new KeyValuePair<string, object?>("ExceptionType", failure == "stall" ? "deadline_exceeded" : typeof(IOException).FullName),
            warning.State);
        Assert.Equal(new HostingHost.RequestOutcome(503, null), await gateway.Outcomes.ReadAsync(Ct).AsTask().WaitAsync(Patience, Ct));
    }

    /// <summary>
    /// Once a chunk has gone out, the response can no longer say anything: a read that then stalls
    /// for 5 s or throws logs one 1004 Warning, with exactly the decided template and its four fields,
    /// and aborts the connection, so the client receives fewer bytes than the <c>Content-Length</c> it
    /// was promised and caches nothing. Nothing is rethrown, and the request ends with the 200 it sent.
    /// The second read waits until the client has the first chunk, so the abort cannot race the
    /// bytes it follows.
    ///
    /// <para>Mutations: rethrow after the Warning, and both rows fail on the outcome, with the
    /// after-start rows of the buffer test and the 1004 canary row (5); log the 1003 line here, and
    /// both rows fail on the event id, with the 1004 canary row (3). Returning without the abort passes
    /// here, because Kestrel aborts a response shorter than its <c>Content-Length</c> on its own; the
    /// abort is proved on the endpoint, in
    /// <see cref="The_chunk_buffer_is_returned_and_the_connection_aborted_as_the_path_requires"/>.</para>
    /// </summary>
    [Theory]
    [InlineData("stall")]
    [InlineData("throw")]
    public async Task A_read_that_fails_after_the_first_chunk_aborts_the_connection_with_one_1004_warning(string failure)
    {
        FakeTimeProvider clock = TestClock.New();
        TaskCompletionSource clientHasFirstChunk = new(TaskCreationOptions.RunContinuationsAsynchronously);
        ScriptedStream body = new(
            ScriptedStream.Data(Chunk),
            failure == "stall"
                ? ScriptedStream.Stall(first: clientHasFirstChunk.Task)
                : ScriptedStream.Throw(new IOException("The connection was reset."), first: clientHasFirstChunk.Task));
        ScriptedObjectStore store = ScriptedObjectStore.Serving(body, length: 3 * Chunk);
        await using HostingHost gateway = await HostingHost.StartAsync(Snapshots.With(1, App1), Ct, store, telemetry: true, clock: clock);

        Task<PartialResponse> sent = PartialResponse.ReadAsync(gateway.BaseAddress, App1.Host, "/assets/app-3f2a.js", clientHasFirstChunk, Ct);
        if (failure == "stall")
        {
            await clientHasFirstChunk.Task.WaitAsync(Patience, Ct);
            (int index, CancellationToken read) = await body.Entered.ReadAsync(Ct).AsTask().WaitAsync(Patience, Ct);
            Assert.Equal(0, index);
            (index, read) = await body.Entered.ReadAsync(Ct).AsTask().WaitAsync(Patience, Ct);
            Assert.Equal(1, index);
            clock.Advance(TimeSpan.FromSeconds(5) - Tick);
            Assert.False(read.IsCancellationRequested, "the chunk read was cut off before 5 s");
            clock.Advance(Tick);
            Assert.True(read.IsCancellationRequested, "the chunk read was not cut off at 5 s on the host's clock");
        }

        PartialResponse response = await sent.WaitAsync(Patience, Ct);

        Assert.Equal(200, response.StatusCode);
        Assert.Equal(3 * Chunk, response.ContentLength);
        Assert.InRange(response.BodyBytes, 1, (3 * Chunk) - 1);
        Assert.Equal(new HostingHost.RequestOutcome(200, null), await gateway.Outcomes.ReadAsync(Ct).AsTask().WaitAsync(Patience, Ct));
        Assert.Null(gateway.LastTelemetry?.Rule);
        Assert.Null(gateway.LastTelemetry?.ReadRefused);

        string exceptionType = failure == "stall" ? "deadline_exceeded" : typeof(IOException).FullName!;
        CapturedLine warning = SingleWarning(gateway.Log);
        Assert.Equal(1004, warning.EventId.Id);
        Assert.Equal(
            $"The object store stream failed mid-response for the asset of app {App1.AppId} release {Release}: {exceptionType}; aborting the connection.",
            warning.Message);
        Assert.Equal(
            [
                new("Kind", "asset"),
                new("AppId", App1.AppId),
                new("Release", Release),
                new("ExceptionType", exceptionType),
                new("{OriginalFormat}", StreamFailedTemplate),
            ],
            warning.State);
    }

    /// <summary>
    /// The read deadline is the store's, not the client's: a healthy store whose every chunk takes the
    /// client 6 s to accept, longer than a read may take, completes the asset in full, with no Warning
    /// and no abort. Three chunks, so a deadline left armed across a write reaches the next read.
    ///
    /// <para>Mutations: one chunk deadline for the whole copy, created before the loop, and the second
    /// read is cut off (1); write under a 5 s deadline of its own as well, and the first write throws
    /// on it (1).</para>
    /// </summary>
    [Fact]
    public async Task A_write_slower_than_the_read_deadline_completes_the_asset_in_full()
    {
        ScriptedStream body = new(ScriptedStream.Data(Chunk), ScriptedStream.Data(Chunk), ScriptedStream.Data(Chunk));
        await using AssetContext context = new(ScriptedObjectStore.Serving(body, length: 3 * Chunk), "/assets/app-3f2a.js");
        context.Body.OnWrite = () => context.Clock.Advance(TimeSpan.FromSeconds(6));

        await context.InvokeAsync().WaitAsync(Patience, Ct);

        Assert.Equal(200, context.Http.Response.StatusCode);
        Assert.Equal(3 * Chunk, context.Body.Written);
        Assert.False(context.Aborted);
        Assert.Empty(context.Log.Lines);
        Assert.Equal((1, 1), (context.Pool.Rented, context.Pool.Returned));
    }

    /// <summary>
    /// A chunk read the request's abort ended, before the first write or after it, is not answered:
    /// the client went away, so no Warning is logged, no problem body is written, nothing is aborted
    /// by the endpoint, what the store threw propagates, and the buffer still goes back. The
    /// <c>GetAsync</c> case is <see cref="AssetReadRefusalTests.A_read_the_request_abort_ended_is_not_answered"/>.
    ///
    /// <para>Mutation: drop the filter on the abort token from the chunk read's catch, and every row
    /// fails (4).</para>
    /// </summary>
    [Theory]
    [InlineData(0, "cancelled")]
    [InlineData(0, "transport")]
    [InlineData(1, "cancelled")]
    [InlineData(1, "transport")]
    public async Task A_chunk_read_the_request_abort_ended_is_not_answered(int failingRead, string failure)
    {
        Exception? thrown = null;
        AssetContext? context = null;
        async ValueTask<int> Aborting(Memory<byte> buffer, CancellationToken ct)
        {
            await context!.Abort.CancelAsync();
            try
            {
                ct.ThrowIfCancellationRequested();
            }
            catch (OperationCanceledException cancelled)
            {
                thrown = failure == "transport" ? new IOException("The connection was reset.") : cancelled;
                throw thrown;
            }

            throw new InvalidOperationException("The read was not handed the request's abort token.");
        }

        ScriptedStream body = new(failingRead == 0 ? [Aborting] : [ScriptedStream.Data(Chunk), Aborting]);
        await using AssetContext created = new(ScriptedObjectStore.Serving(body, length: 3 * Chunk), "/assets/app-3f2a.js");
        context = created;

        Exception propagated = await Assert.ThrowsAnyAsync<Exception>(() => context.InvokeAsync().WaitAsync(Patience, Ct));

        Assert.Same(thrown, propagated);
        Assert.Equal(200, context.Http.Response.StatusCode);
        Assert.Equal(failingRead * Chunk, context.Body.Written);
        Assert.False(context.Aborted);
        Assert.Empty(context.Log.Lines);
        Assert.Equal((1, 1), (context.Pool.Rented, context.Pool.Returned));
    }

    /// <summary>
    /// The chunk buffer, 80 KiB from the endpoint's pool, goes back on success and on every failure
    /// path; the connection is aborted only once the response has started, and the status stays the
    /// 200 sent. The client-abort path is the test above.
    ///
    /// <para>Mutations: return the buffer only after a complete copy, not in a <c>finally</c>, and the
    /// four failure rows fail, with the four rows of the client-abort test (8); drop
    /// <c>context.Abort()</c>, and the two after-start rows fail (2); a 4 KiB chunk, and every row
    /// fails, with the two client-abort rows past the first chunk and the slow write (8).</para>
    /// </summary>
    [Theory]
    [InlineData("success", 200, 3 * Chunk, false)]
    [InlineData("first-stall", 503, -1, false)]
    [InlineData("first-throw", 503, -1, false)]
    [InlineData("later-stall", 200, Chunk, true)]
    [InlineData("later-throw", 200, Chunk, true)]
    public async Task The_chunk_buffer_is_returned_and_the_connection_aborted_as_the_path_requires(string path, int status, int written, bool aborted)
    {
        ScriptedStream.Step failing = path.EndsWith("stall", StringComparison.Ordinal)
            ? ScriptedStream.Stall()
            : ScriptedStream.Throw(new IOException("The connection was reset."));
        ScriptedStream body = path switch
        {
            "success" => new(ScriptedStream.Data(Chunk), ScriptedStream.Data(Chunk), ScriptedStream.Data(Chunk)),
            "first-stall" or "first-throw" => new(failing),
            _ => new(ScriptedStream.Data(Chunk), failing),
        };
        await using AssetContext context = new(ScriptedObjectStore.Serving(body, length: 3 * Chunk), "/assets/app-3f2a.js");

        Task invoked = context.InvokeAsync();
        if (path.EndsWith("stall", StringComparison.Ordinal))
        {
            int stalled = path.StartsWith("first", StringComparison.Ordinal) ? 0 : 1;
            (int Index, CancellationToken Token) entered;
            do
            {
                entered = await body.Entered.ReadAsync(Ct).AsTask().WaitAsync(Patience, Ct);
            }
            while (entered.Index != stalled);

            context.Clock.Advance(TimeSpan.FromSeconds(5));
            Assert.True(entered.Token.IsCancellationRequested, "the chunk read was not cut off at 5 s on the context's clock");
        }

        await invoked.WaitAsync(Patience, Ct);

        Assert.Equal(status, context.Http.Response.StatusCode);
        Assert.Equal(aborted, context.Aborted);
        if (written >= 0)
        {
            Assert.Equal(written, context.Body.Written);
        }
        else
        {
            Assert.Equal("{\"status\":503,\"code\":\"store_unavailable\"}", context.Body.Text);
        }

        Assert.Equal((1, 1), (context.Pool.Rented, context.Pool.Returned));
        Assert.Equal(Chunk, context.Pool.MinimumLength);
    }

    /// <summary>
    /// Neither Warning carries the key, which holds the client's path, the path itself, or the thrown
    /// exception's message, in its rendered text or its state: a canary in each is looked for in both.
    ///
    /// <para>Mutation: log the exception's message in its type's place, and both rows fail, with the
    /// throw rows of the first-chunk and mid-response tests and all eighteen rows of
    /// <see cref="AssetReadRefusalTests.Any_other_store_failure_is_503_store_unavailable_with_no_store"/>
    /// (22). Logging <c>deadline_exceeded</c> for every failure fails those eighteen rows and the two
    /// throw rows (20).</para>
    /// </summary>
    [Theory]
    [InlineData(0, 1003)]
    [InlineData(1, 1004)]
    public async Task Neither_warning_carries_the_key_the_path_or_the_message(int failingRead, int eventId)
    {
        ScriptedStream.Step failing = ScriptedStream.Throw(new IOException("The read of the object failed: message-canary-5d1b."));
        ScriptedStream body = new(failingRead == 0 ? [failing] : [ScriptedStream.Data(Chunk), failing]);
        await using AssetContext context = new(ScriptedObjectStore.Serving(body, length: 3 * Chunk), "/assets/canary-7f3e.js");

        await context.InvokeAsync().WaitAsync(Patience, Ct);

        CapturedLine warning = SingleWarning(context.Log);
        Assert.Equal(eventId, warning.EventId.Id);
        Assert.DoesNotContain(context.Log.Lines, line =>
            line.Text.Contains("canary", StringComparison.OrdinalIgnoreCase)
            || line.Text.Contains(Prefix, StringComparison.Ordinal)
            || line.State.Any(pair => pair.Value?.ToString() is { } value
                && (value.Contains("canary", StringComparison.OrdinalIgnoreCase) || value.Contains(Prefix, StringComparison.Ordinal))));
    }

    private static void AssertStoreUnavailable(RawResponse response, HostingHost gateway)
    {
        Assert.Equal(503, response.StatusCode);
        Assert.Equal(NoStore, response.Header("cache-control"));
        Assert.Equal("application/problem+json", response.Header("content-type"));
        Assert.Equal("{\"status\":503,\"code\":\"store_unavailable\"}", response.BodyText);
        Assert.Null(gateway.LastTelemetry?.ReadRefused);
        Assert.Null(gateway.LastTelemetry?.Rule);
    }

    private static CapturedLine SingleWarning(CapturedLog log)
    {
        CapturedLine warning = Assert.Single(log.Lines, line =>
            line.Category.StartsWith("Platform.", StringComparison.Ordinal) && line.Level >= LogLevel.Warning);
        Assert.Equal("Platform.Hosting.Assets", warning.Category);
        Assert.Equal(LogLevel.Warning, warning.Level);
        return warning;
    }

    /// <summary>
    /// A response read off a socket that may be cut short: the status, the promised
    /// <c>Content-Length</c> and how many body bytes arrived before the server closed or reset the
    /// connection. <see cref="RawHttp"/> reads to the close in one call; this one also says when the
    /// first body byte has arrived, so the test can hold the store until then.
    /// </summary>
    private sealed record PartialResponse(int StatusCode, long? ContentLength, int BodyBytes)
    {
        public static async Task<PartialResponse> ReadAsync(Uri address, string host, string path, TaskCompletionSource firstBodyByte, CancellationToken ct)
        {
            using TcpClient client = new();
            await client.ConnectAsync(address.Host, address.Port, ct);
            await using NetworkStream stream = client.GetStream();
            await stream.WriteAsync(Encoding.ASCII.GetBytes($"GET {path} HTTP/1.1\r\nHost: {host}\r\nAccept: */*\r\nConnection: close\r\n\r\n"), ct);

            using MemoryStream received = new();
            byte[] buffer = new byte[16384];
            int headerEnd = -1;
            try
            {
                int n;
                while ((n = await stream.ReadAsync(buffer, ct)) > 0)
                {
                    received.Write(buffer, 0, n);
                    if (headerEnd < 0)
                    {
                        headerEnd = received.GetBuffer().AsSpan(0, (int)received.Length).IndexOf("\r\n\r\n"u8);
                    }

                    if (headerEnd >= 0 && received.Length > headerEnd + 4)
                    {
                        firstBodyByte.TrySetResult();
                    }
                }
            }
            catch (IOException) when (received.Length > 0)
            {
                // The abort resets the connection, which this side reads as an IOException.
            }

            Assert.True(headerEnd >= 0, "the response has no end of headers");
            string[] lines = Encoding.ASCII.GetString(received.GetBuffer(), 0, headerEnd).Split("\r\n");
            int status = int.Parse(lines[0].Split(' ')[1], CultureInfo.InvariantCulture);
            string? length = lines.Skip(1)
                .Where(line => line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                .Select(line => line["Content-Length:".Length..].Trim())
                .SingleOrDefault();
            return new PartialResponse(
                status,
                length is null ? null : long.Parse(length, CultureInfo.InvariantCulture),
                (int)received.Length - headerEnd - 4);
        }
    }

    /// <summary>
    /// The endpoint over a <see cref="DefaultHttpContext"/> whose response starts at its first write,
    /// as Kestrel's does, with a <see cref="TestClock"/> in its services, a counting pool, a log
    /// capture and an abort the test can both trigger and observe.
    /// </summary>
    private sealed class AssetContext : IAsyncDisposable
    {
        private readonly ServiceProvider services;
        private readonly ILoggerFactory factory;
        private readonly Assets assets;
        private readonly Lifetime lifetime;

        public AssetContext(IObjectStore store, string path)
        {
            services = new ServiceCollection().AddSingleton(store).AddSingleton<TimeProvider>(Clock).BuildServiceProvider();
            factory = LoggerFactory.Create(logging => logging.SetMinimumLevel(LogLevel.Trace).AddProvider(Log.Provider));
            assets = new Assets(factory.CreateLogger("Platform.Hosting.Assets"), Pool);
            lifetime = new Lifetime(Abort.Token);

            StartingResponse response = new();
            Body = new ResponseBody(response);
            FeatureCollection features = new();
            features.Set<IHttpRequestFeature>(new HttpRequestFeature());
            features.Set<IHttpResponseFeature>(response);
            features.Set<IHttpResponseBodyFeature>(new StreamResponseBodyFeature(Body));
            features.Set<IHttpRequestLifetimeFeature>(lifetime);
            Http = new DefaultHttpContext(features) { RequestServices = services };
            Http.Features.Set<IAppFeature>(SettableAppFeature.For(App1));
            Http.Request.Method = "GET";
            Http.Request.Path = path;
            Http.Request.Headers.Accept = "*/*";
        }

        public FakeTimeProvider Clock { get; } = TestClock.New();

        public CountingPool Pool { get; } = new();

        public CapturedLog Log { get; } = new();

        public CancellationTokenSource Abort { get; } = new();

        public DefaultHttpContext Http { get; }

        public ResponseBody Body { get; }

        /// <summary>Whether the endpoint called <see cref="HttpContext.Abort"/>.</summary>
        public bool Aborted => lifetime.Aborted;

        public Task InvokeAsync() => assets.InvokeAsync(Http);

        public async ValueTask DisposeAsync()
        {
            await services.DisposeAsync();
            factory.Dispose();
            Abort.Dispose();
        }
    }

    private sealed class Lifetime(CancellationToken aborted) : IHttpRequestLifetimeFeature
    {
        public bool Aborted { get; private set; }

        public CancellationToken RequestAborted { get; set; } = aborted;

        public void Abort() => Aborted = true;
    }

    /// <summary>A response feature that has started once a byte of its body has been written.</summary>
    private sealed class StartingResponse : HttpResponseFeature
    {
        public bool Started { get; set; }

        public override bool HasStarted => Started;
    }

    /// <summary>The response body: counts what was written, and starts the response at the first write.</summary>
    private sealed class ResponseBody(StartingResponse response) : Stream
    {
        private readonly MemoryStream written = new();

        /// <summary>Runs at each write, before the token is checked: a slow client goes here.</summary>
        public Action? OnWrite { get; set; }

        public long Written => written.Length;

        public string Text => Encoding.UTF8.GetString(written.ToArray());

        public override bool CanRead => false;

        public override bool CanSeek => false;

        public override bool CanWrite => true;

        public override long Length => throw new NotSupportedException();

        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
        {
            response.Started = true;
            OnWrite?.Invoke();
            cancellationToken.ThrowIfCancellationRequested();
            written.Write(buffer.Span);
            return ValueTask.CompletedTask;
        }

        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            WriteAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

        public override Task FlushAsync(CancellationToken cancellationToken) => Task.CompletedTask;

        public override void Flush()
        {
        }

        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                written.Dispose();
            }

            base.Dispose(disposing);
        }
    }
}
