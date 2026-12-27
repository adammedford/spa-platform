using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Http;
using Platform.Abstractions;
using Platform.Testing;
using Yarp.ReverseProxy.Forwarder;

namespace Platform.Proxy.Tests;

/// <summary>
/// #1772: <c>proxy.upstream.duration</c>, as contracts/telemetry.md -> Metrics states its row. One
/// point for each API request the token step handed to the forwarder, tagged with the status the
/// gateway answered, and none for a request the gateway answered itself or the client abandoned.
///
/// Each test of a request that records nothing sends a forwarded one after it and asserts that its
/// point is the only one, so an instrument that was never published, or a listener that heard nothing,
/// fails there rather than passing as silence.
/// </summary>
public sealed class UpstreamDurationTests
{
    private const string Host = "app1.spa-poc.test";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_forwarded_shell_request_records_one_point_tagged_app_api_and_status()
    {
        await using EchoUpstreamListener listener = await new EchoUpstream().ListenAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(listener.BaseAddress));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        Assert.Equal(HttpStatusCode.OK, await StatusOfAsync(gateway, "/api/orders/items"));

        await gateway.DisposeAsync();
        DurationPoint point = Assert.Single(durations.Points);
        Assert.Equal("Platform.Proxy", point.Meter);
        Assert.Equal("ms", point.Unit);
        AssertTags(point, ("api", "orders"), ("app_id", "app1"), ("status", 200));
    }

    [Fact]
    public async Task A_forwarded_fragment_request_records_one_point_that_names_the_fragment_too()
    {
        await using EchoUpstreamListener listener = await new EchoUpstream().ListenAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(listener.BaseAddress));
        gateway.Tokens.ForFragment("app1", "frag1", "token-of-frag1");
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        Assert.Equal(HttpStatusCode.OK, await StatusOfAsync(gateway, "/fragments/frag1/api/stock/items"));

        await gateway.DisposeAsync();
        AssertTags(
            Assert.Single(durations.Points),
            ("api", "stock"), ("app_id", "app1"), ("fragment_id", "frag1"), ("status", 200));
    }

    [Fact]
    public async Task An_upstream_that_answers_500_records_500()
    {
        EchoUpstream orders = new() { Respond = _ => new EchoResponse(HttpStatusCode.InternalServerError, "broken") };
        await using EchoUpstreamListener listener = await orders.ListenAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(listener.BaseAddress));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        Assert.Equal(HttpStatusCode.InternalServerError, await StatusOfAsync(gateway, "/api/orders/items"));

        await gateway.DisposeAsync();
        AssertOnly(durations, "orders", 500);
    }

    [Fact]
    public async Task An_upstream_that_refuses_the_connection_records_the_502_the_gateway_answered()
    {
        // Port 1 on loopback: nothing listens, so the connection is refused at once.
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(new Uri("http://127.0.0.1:1")));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        Assert.Equal(HttpStatusCode.BadGateway, await StatusOfAsync(gateway, "/api/orders/items"));

        await gateway.DisposeAsync();
        AssertOnly(durations, "orders", 502);
    }

    [Fact]
    public async Task An_upstream_that_times_out_records_the_504_the_gateway_answered()
    {
        await using SilentUpstream silent = await SilentUpstream.StartAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(silent.BaseAddress, timeoutSeconds: 1));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        Assert.Equal(HttpStatusCode.GatewayTimeout, await StatusOfAsync(gateway, "/api/orders/items"));

        await gateway.DisposeAsync();
        AssertOnly(durations, "orders", 504);
    }

    [Theory]
    [InlineData(nameof(AccessTokenResult.Unauthenticated), HttpStatusCode.Unauthorized)]
    [InlineData(nameof(AccessTokenResult.SessionEnded), HttpStatusCode.Unauthorized)]
    [InlineData(nameof(AccessTokenResult.FragmentLoginRequired), HttpStatusCode.Unauthorized)]
    [InlineData(nameof(AccessTokenResult.ProviderUnavailable), HttpStatusCode.ServiceUnavailable)]
    [InlineData(nameof(AccessTokenResult.StoreUnavailable), HttpStatusCode.ServiceUnavailable)]
    public async Task A_request_the_token_step_answers_records_no_point(string outcome, HttpStatusCode status)
    {
        await using EchoUpstreamListener listener = await new EchoUpstream().ListenAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(listener.BaseAddress));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);
        gateway.Tokens.Result = outcome switch
        {
            nameof(AccessTokenResult.Unauthenticated) => new AccessTokenResult.Unauthenticated(),
            nameof(AccessTokenResult.SessionEnded) => new AccessTokenResult.SessionEnded(),
            nameof(AccessTokenResult.FragmentLoginRequired) => new AccessTokenResult.FragmentLoginRequired(),
            nameof(AccessTokenResult.ProviderUnavailable) => new AccessTokenResult.ProviderUnavailable(),
            nameof(AccessTokenResult.StoreUnavailable) => new AccessTokenResult.StoreUnavailable(),
            _ => throw new ArgumentOutOfRangeException(nameof(outcome), outcome, "not an outcome this test arranges"),
        };

        Assert.Equal(status, await StatusOfAsync(gateway, "/api/orders/items"));

        gateway.Tokens.Result = new AccessTokenResult.Token(ProxyHost.DefaultToken);
        await AssertOnlyTheNextRequestRecordsAsync(gateway, durations);
    }

    [Fact]
    public async Task A_request_for_an_api_the_entry_does_not_list_records_no_point()
    {
        await using EchoUpstreamListener listener = await new EchoUpstream().ListenAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(listener.BaseAddress));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        Assert.Equal(HttpStatusCode.NotFound, await StatusOfAsync(gateway, "/api/unlisted/items"));

        await AssertOnlyTheNextRequestRecordsAsync(gateway, durations);
    }

    [Fact]
    public async Task A_request_whose_pin_does_not_match_its_route_records_no_point()
    {
        // The swap race contracts/pipeline.md names: a fragment's route matched, no fragment pinned.
        await using EchoUpstreamListener listener = await new EchoUpstream().ListenAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(
            Ct, new ProxyHostOptions { FragmentPin = (_, _) => null }, App(listener.BaseAddress));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        Assert.Equal(HttpStatusCode.NotFound, await StatusOfAsync(gateway, "/fragments/frag1/api/stock/items"));

        await AssertOnlyTheNextRequestRecordsAsync(gateway, durations);
    }

    [Theory]
    [InlineData(Silence.BeforeHeaders)]
    [InlineData(Silence.AfterHeaders)]
    public async Task A_request_the_client_aborts_before_any_status_records_no_point(Silence silence)
    {
        // YARP sets 400 when the client leaves before the upstream's headers and 502 when it leaves
        // between them and the first body byte. Neither is a status anyone was answered.
        await using SilentUpstream silent = await SilentUpstream.StartAsync(silence, Ct);
        await using EchoUpstreamListener listener = await new EchoUpstream().ListenAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(
            Ct,
            TestApps.Entry("app1", apis: [
                TestApps.Api("orders", listener.BaseAddress.AbsoluteUri),
                TestApps.Api("silent", silent.BaseAddress.AbsoluteUri),
            ]));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);
        using HttpClient client = new();
        using CancellationTokenSource leave = CancellationTokenSource.CreateLinkedTokenSource(Ct);

        using HttpRequestMessage request = gateway.Request(HttpMethod.Get, Host, "/api/silent/items");
        Task<HttpResponseMessage> call = client.SendAsync(request, leave.Token);
        await silent.FellSilent.WaitAsync(TimeSpan.FromSeconds(10), Ct);

        // Time for the gateway to read the headers the upstream has flushed, which nothing outside it
        // shows. Too short only sends the second row down the first row's path; it fails neither.
        await Task.Delay(TimeSpan.FromMilliseconds(250), Ct);
        await leave.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => call);

        await AssertOnlyTheNextRequestRecordsAsync(gateway, durations);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task An_upload_the_client_abandons_records_no_point(bool reset)
    {
        // Closed or reset part-way through its body. Which of YARP and the server's abort signal comes
        // first is a race that varies from run to run, so one upload would prove little (#1772).
        await using SilentUpstream silent = await SilentUpstream.StartAsync(Ct);
        await using EchoUpstreamListener listener = await new EchoUpstream().ListenAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(
            Ct,
            TestApps.Entry("app1", apis: [
                TestApps.Api("orders", listener.BaseAddress.AbsoluteUri),
                TestApps.Api("silent", silent.BaseAddress.AbsoluteUri),
            ]));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        for (int upload = 0; upload < 100; upload++)
        {
            using TcpClient client = await UploadAsync(gateway, "/api/silent/items", "Content-Length: 100\r\n\r\n0123456789");
            await Task.Delay(TimeSpan.FromMilliseconds(20), Ct);
            if (reset)
            {
                client.LingerState = new LingerOption(enable: true, seconds: 0);
            }
        }

        await silent.FellSilent.WaitAsync(TimeSpan.FromSeconds(10), Ct);
        await AssertOnlyTheNextRequestRecordsAsync(gateway, durations);
    }

    [Fact]
    public async Task A_malformed_upload_records_the_400_its_client_was_answered()
    {
        // The same YARP error as an abandoned upload, from a client that is still there.
        await using SilentUpstream silent = await SilentUpstream.StartAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(silent.BaseAddress));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        using (TcpClient client = await UploadAsync(gateway, "/api/orders/items", "Transfer-Encoding: chunked\r\n\r\nZZZ\r\n"))
        using (StreamReader answer = new(client.GetStream()))
        {
            Assert.Equal("HTTP/1.1 400 Bad Request", await answer.ReadLineAsync(Ct));
        }

        await gateway.DisposeAsync();
        AssertOnly(durations, "orders", 400);
    }

    [Fact]
    public async Task A_request_the_client_aborts_after_its_status_was_sent_records_that_status()
    {
        await using SilentUpstream silent = await SilentUpstream.StartAsync(Silence.AfterFirstByte, Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(silent.BaseAddress));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);
        using HttpClient client = new();
        using HttpRequestMessage request = gateway.Request(HttpMethod.Get, Host, "/api/orders/items");

        // Disposing an unfinished response closes its connection.
        using (HttpResponseMessage response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, Ct))
        {
            Assert.Equal(SilentUpstream.Status, (int)response.StatusCode);
        }

        await gateway.DisposeAsync();
        AssertOnly(durations, "orders", SilentUpstream.Status);
    }

    [Fact]
    public async Task An_upload_reset_after_its_status_was_sent_records_that_status()
    {
        // A stand-in for the forwarder, since YARP reaches this only where an upstream answers before it
        // has read the upload, which HttpClient does not do over HTTP/1.1.
        await using ProxyHost gateway = await ProxyHost.StartAsync(
            Ct, new ProxyHostOptions { Forwarder = new AnsweredThenResetForwarder() }, App(new Uri("http://127.0.0.1:1")));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        Assert.Equal(HttpStatusCode.Accepted, await StatusOfAsync(gateway, "/api/orders/items"));

        await gateway.DisposeAsync();
        AssertOnly(durations, "orders", 202);
    }

    [Fact]
    public async Task An_exception_that_escapes_before_the_response_starts_records_500()
    {
        await using ProxyHost gateway = await ProxyHost.StartAsync(
            Ct, new ProxyHostOptions { Forwarder = new ThrowingForwarder() }, App(new Uri("http://127.0.0.1:1")));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);

        // The exception reaches the server, which is what answers 500.
        Assert.Equal(HttpStatusCode.InternalServerError, await StatusOfAsync(gateway, "/api/orders/items"));

        await gateway.DisposeAsync();
        AssertOnly(durations, "orders", 500);
    }

    [Fact]
    public async Task The_duration_covers_the_upstreams_delay()
    {
        // Held until the upstream's own clock reads the delay, since a timer may fire a little early.
        TimeSpan delay = TimeSpan.FromMilliseconds(300);
        EchoUpstream orders = new()
        {
            Respond = _ =>
            {
                long arrived = Stopwatch.GetTimestamp();
                SpinWait.SpinUntil(() => Stopwatch.GetElapsedTime(arrived) >= delay);
                return new EchoResponse(HttpStatusCode.OK, "late");
            },
        };
        await using EchoUpstreamListener listener = await orders.ListenAsync(Ct);
        await using ProxyHost gateway = await ProxyHost.StartAsync(Ct, App(listener.BaseAddress));
        using UpstreamDurations durations = UpstreamDurations.Watch(gateway);
        long sent = Stopwatch.GetTimestamp();

        Assert.Equal(HttpStatusCode.OK, await StatusOfAsync(gateway, "/api/orders/items"));

        await gateway.DisposeAsync();
        double elapsed = Stopwatch.GetElapsedTime(sent).TotalMilliseconds;

        // The upper bound is what this test itself waited: it fails a value in a smaller unit than ms.
        Assert.InRange(Assert.Single(durations.Points).Value, delay.TotalMilliseconds, elapsed);
    }

    private static AppDefinition App(Uri upstream, int timeoutSeconds = 30) =>
        TestApps.Entry(
            "app1",
            apis: [TestApps.Api("orders", upstream.AbsoluteUri, timeoutSeconds)],
            fragments: [TestApps.Fragment("frag1", apis: [TestApps.Api("stock", upstream.AbsoluteUri, timeoutSeconds)])]);

    /// <summary>Sends a POST whose framing header and body are <paramref name="rest"/>, over a raw socket.</summary>
    private static async Task<TcpClient> UploadAsync(ProxyHost gateway, string path, string rest)
    {
        using HttpRequestMessage target = gateway.Request(HttpMethod.Post, Host, path);
        TcpClient client = new();
        await client.ConnectAsync(target.RequestUri!.Host, target.RequestUri.Port, Ct);
        await client.GetStream().WriteAsync(
            Encoding.ASCII.GetBytes($"POST {path} HTTP/1.1\r\nHost: {Host}\r\n{rest}"), Ct);
        return client;
    }

    private static async Task<HttpStatusCode> StatusOfAsync(ProxyHost gateway, string path)
    {
        using HttpClient client = new();
        using HttpRequestMessage request = gateway.Request(HttpMethod.Get, Host, path);
        using HttpResponseMessage response = await client.SendAsync(request, Ct);
        return response.StatusCode;
    }

    /// <summary>
    /// Sends a request that is forwarded, stops the gateway, and asserts that its point is the only one
    /// the gateway recorded.
    /// </summary>
    private static async Task AssertOnlyTheNextRequestRecordsAsync(ProxyHost gateway, UpstreamDurations durations)
    {
        Assert.Equal(HttpStatusCode.OK, await StatusOfAsync(gateway, "/api/orders/items"));

        await gateway.DisposeAsync();
        AssertOnly(durations, "orders", 200);
    }

    private static void AssertOnly(UpstreamDurations durations, string api, int status) =>
        AssertTags(Assert.Single(durations.Points), ("api", api), ("app_id", "app1"), ("status", status));

    /// <summary>Exactly these tags, given in the order of their names, each value of the type given.</summary>
    private static void AssertTags(DurationPoint point, params (string Name, object? Value)[] expected) =>
        Assert.Equal(
            expected,
            point.Tags.OrderBy(tag => tag.Key, StringComparer.Ordinal).Select(tag => (tag.Key, tag.Value)));

    /// <summary>A forwarder with a fault of its own, where YARP's answers a failure with a status.</summary>
    private sealed class ThrowingForwarder : IHttpForwarder
    {
        public ValueTask<ForwarderError> SendAsync(
            HttpContext context,
            string destinationPrefix,
            HttpMessageInvoker httpClient,
            ForwarderRequestConfig requestConfig,
            HttpTransformer transformer) =>
            throw new InvalidOperationException("the forwarder failed.");
    }

    /// <summary>A forwarder that sends a status, then reports that the client reset its upload.</summary>
    private sealed class AnsweredThenResetForwarder : IHttpForwarder
    {
        public async ValueTask<ForwarderError> SendAsync(
            HttpContext context,
            string destinationPrefix,
            HttpMessageInvoker httpClient,
            ForwarderRequestConfig requestConfig,
            HttpTransformer transformer)
        {
            context.Response.StatusCode = StatusCodes.Status202Accepted;
            await context.Response.StartAsync(context.RequestAborted);
            context.Features.Set<IForwarderErrorFeature>(new ClientReset());
            return ForwarderError.RequestBodyClient;
        }

        private sealed class ClientReset : IForwarderErrorFeature
        {
            public ForwarderError Error => ForwarderError.RequestBodyClient;

            public Exception? Exception { get; } = new ConnectionResetException("the client reset its connection.");
        }
    }
}
