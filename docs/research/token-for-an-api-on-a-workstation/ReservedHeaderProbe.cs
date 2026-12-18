// A throwaway probe for the finding beside this directory, kept as text. It is in no project and
// no build reads it here. To run it, copy it into tests/Gateway.SecurityTests/Negative/ and run
//
//     dotnet test --project tests/Gateway.SecurityTests --filter-class "*ReservedHeaderProbe"
//
// then delete the copy. It is not a test of the repository: it passes on the behaviour origin/main
// has on the day of the finding, and its four "arrives" assertions are the ones the strip of the
// reserved headers (the ticket "Strip upstream browser-control headers on every proxy response")
// turns round.
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;
using Gateway.TestHarness;
using Platform.Registry;
using Platform.Testing;

namespace Gateway.SecurityTests.Negative;

/// <summary>
/// What a browser receives, through the composed gateway of the hermetic cell, of each response
/// header <c>contracts/upstream-contract.md</c> -> "Returned to the browser" says is removed, when an
/// upstream sends all of them on a 200 and on a 500.
/// </summary>
public sealed class ReservedHeaderProbe
{
    private const string ApiName = "probe";

    [Theory]
    [InlineData(200)]
    [InlineData(500)]
    public async Task What_reaches_the_browser_of_each_header_the_contract_removes(int status)
    {
        await using ProbeUpstream upstream = ProbeUpstream.Start(status);
        await using GatewayHarness harness = await StartWith(upstream);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Suite.Ct);

        // The upstream read with no gateway in the way: it does send every header below.
        RawResponse direct = await RawHttp.SendAsync(upstream.Address, "GET", "/thing", "127.0.0.1", ct: Suite.Ct);
        Assert.Equal(status, direct.StatusCode);
        Assert.Single(direct.Values("Set-Cookie"));
        Assert.Single(direct.Values("Access-Control-Allow-Origin"));
        foreach ((string name, string value) in ProbeUpstream.Reserved)
        {
            Assert.Equal(value, Assert.Single(direct.Values(name)));
        }

        BrowserResponse proxied = await browser.GetAsync($"/api/{ApiName}/thing", ct: Suite.Ct);

        // The upstream's own answer came back, so what follows is about a response it wrote.
        Assert.Equal(status, (int)proxied.StatusCode);
        Assert.Equal(ProbeUpstream.Body, proxied.Body);
        Assert.Equal("control", proxied.Header("X-Upstream-Marker"));

        // Removed today: Set-Cookie and Access-Control-*.
        Assert.Empty(proxied.SetCookies);
        Assert.DoesNotContain(
            proxied.Headers.Keys,
            name => name.StartsWith("Access-Control-", StringComparison.OrdinalIgnoreCase));

        // Not removed today: the four the contract reserves besides. Each arrives as the upstream wrote it.
        foreach ((string name, string value) in ProbeUpstream.Reserved)
        {
            Assert.Equal(value, proxied.Header(name));
        }

        // The observation, as header names, for the finding's table.
        if (Environment.GetEnvironmentVariable("R1885_PROBE_OUT") is { Length: > 0 } path)
        {
            string[] sent = ["Set-Cookie", "Access-Control-Allow-Origin", "Access-Control-Allow-Credentials",
                .. ProbeUpstream.Reserved.Select(header => header.Name), "X-Upstream-Marker"];
            await File.AppendAllLinesAsync(
                path,
                sent.Select(name => string.Create(
                    CultureInfo.InvariantCulture,
                    $"status {status}: {name}: {(proxied.Headers.ContainsKey(name) ? "reached the browser" : "removed")}")),
                Suite.Ct);
        }
    }

    private static async Task<GatewayHarness> StartWith(ProbeUpstream upstream)
    {
        // As UpstreamResponseTests.StartWith: the allowed upstream by configuration at start-up, then
        // the registry entry published the way an operator's would be.
        GatewayHarnessOptions options = new()
        {
            EchoApi = null,
            Configuration = new Dictionary<string, string?>
            {
                ["Policy:AllowedUpstreams:2"] = upstream.Address.GetLeftPart(UriPartial.Authority),
            },
        };

        GatewayHarness harness = await GatewayHarness.StartAsync(options, Suite.Ct);
        try
        {
            RefreshOutcome outcome = await harness.UpdateRegistryAsync(
                document => document["apps"]!.AsArray()
                    .Single(app => app!["appId"]!.GetValue<string>() == "app1")!
                    .AsObject()["apis"]!.AsArray()
                    .Add(new JsonObject
                    {
                        ["name"] = ApiName,
                        ["upstream"] = upstream.Address.GetLeftPart(UriPartial.Authority),
                        ["timeoutSeconds"] = 30,
                    }),
                Suite.Ct);

            Assert.Equal(RefreshOutcome.Swapped, outcome);
            return harness;
        }
        catch
        {
            await harness.DisposeAsync();
            throw;
        }
    }

    /// <summary>
    /// An upstream on a bare socket, after <c>HostileUpstream</c>, that answers every request with the
    /// two header kinds the proxy removes and the four the contract reserves besides.
    /// </summary>
    private sealed class ProbeUpstream : IAsyncDisposable
    {
        public const string Body = "the probe upstream answered";

        public static readonly (string Name, string Value)[] Reserved =
        [
            ("Clear-Site-Data", "\"cookies\""),
            ("Service-Worker-Allowed", "/"),
            ("NEL", "{\"report_to\":\"probe\",\"max_age\":60}"),
            ("Report-To", "{\"group\":\"probe\",\"max_age\":60,\"endpoints\":[{\"url\":\"https://reports.invalid/\"}]}"),
        ];

        private readonly TcpListener listener;
        private readonly int status;
        private readonly CancellationTokenSource stopping = new();
        private readonly Task serving;

        private ProbeUpstream(TcpListener listener, int status)
        {
            this.listener = listener;
            this.status = status;
            Address = new Uri($"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}/");
            serving = ServeAsync();
        }

        public Uri Address { get; }

        public static ProbeUpstream Start(int status)
        {
            TcpListener listener = new(IPAddress.Loopback, 0);
            listener.Start();
            return new ProbeUpstream(listener, status);
        }

        public async ValueTask DisposeAsync()
        {
            await stopping.CancelAsync();
            listener.Stop();

            try
            {
                await serving;
            }
            catch (OperationCanceledException)
            {
            }

            stopping.Dispose();
        }

        private async Task ServeAsync()
        {
            while (!stopping.IsCancellationRequested)
            {
                TcpClient client;
                try
                {
                    client = await listener.AcceptTcpClientAsync(stopping.Token);
                }
                catch (Exception exception) when (exception is OperationCanceledException or SocketException or ObjectDisposedException)
                {
                    return;
                }

                using (client)
                {
                    try
                    {
                        await AnswerAsync(client, stopping.Token);
                    }
                    catch (IOException)
                    {
                    }
                }
            }
        }

        private async Task AnswerAsync(TcpClient client, CancellationToken ct)
        {
            NetworkStream stream = client.GetStream();

            byte[] buffer = new byte[8192];
            int read = 0;
            while (read < buffer.Length)
            {
                int got = await stream.ReadAsync(buffer.AsMemory(read), ct);
                if (got == 0 || buffer.AsSpan(0, read += got).IndexOf("\r\n\r\n"u8) >= 0)
                {
                    break;
                }
            }

            byte[] body = Encoding.UTF8.GetBytes(Body);
            StringBuilder head = new();
            head.Append(CultureInfo.InvariantCulture, $"HTTP/1.1 {status} Upstream\r\n");
            head.Append(CultureInfo.InvariantCulture, $"Content-Length: {body.Length}\r\n");
            head.Append("Content-Type: text/plain\r\n");
            head.Append("Set-Cookie: probe-planted=planted; Path=/\r\n");
            head.Append("Access-Control-Allow-Origin: https://evil.test\r\n");
            head.Append("Access-Control-Allow-Credentials: true\r\n");
            foreach ((string name, string value) in Reserved)
            {
                head.Append(CultureInfo.InvariantCulture, $"{name}: {value}\r\n");
            }

            head.Append("X-Upstream-Marker: control\r\n");
            head.Append("Connection: close\r\n\r\n");

            await stream.WriteAsync(Encoding.ASCII.GetBytes(head.ToString()), ct);
            await stream.WriteAsync(body, ct);
            await stream.FlushAsync(ct);
        }
    }
}
