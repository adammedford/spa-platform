using System.Net;
using Gateway.E2ETests.Stack;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace Gateway.E2ETests.Deployed;

/// <summary>What the stand-in for the ALB passes back to a client.</summary>
public sealed class TlsLoadBalancerTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_304_reaches_an_http_2_client_with_its_headers_and_no_reset()
    {
        // Mutation: dropping the empty-body check in TlsLoadBalancer.ForwardAsync resets the stream with INTERNAL_ERROR.
        // Chromium had mostly read the headers by then, and a few runs of O2's rehearsal failed on
        // ERR_HTTP2_PROTOCOL_ERROR (#1937).
        WebApplicationBuilder builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        await using WebApplication origin = builder.Build();
        origin.Run(context =>
        {
            context.Response.StatusCode = StatusCodes.Status304NotModified;
            context.Response.Headers.ETag = "\"unchanged\"";
            return Task.CompletedTask;
        });
        await origin.StartAsync(Ct);
        await using TlsLoadBalancer balancer = await TlsLoadBalancer.StartAsync(new Uri(origin.Urls.Single()), LocalStack.Domain, Ct);

        using HttpRequestMessage request = new(HttpMethod.Get, $"https://shell.{LocalStack.Domain}/")
        {
            Version = HttpVersion.Version20,
            VersionPolicy = HttpVersionPolicy.RequestVersionExact,
        };
        using HttpResponseMessage answer = await balancer.SendRawAsync(request);

        Assert.Equal(HttpStatusCode.NotModified, answer.StatusCode);
        Assert.Equal("\"unchanged\"", answer.Headers.ETag?.Tag);
    }
}
