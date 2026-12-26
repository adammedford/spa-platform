using System.Diagnostics;
using Platform.Testing;

namespace Platform.Telemetry.Tests;

/// <summary>
/// The propagators are process-wide, so these tests run beside no other class: a host starting in
/// parallel would set them between this class's reset and its own host.
/// </summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class PropagatorsDefinition
{
    public const string Name = "propagators";
}

/// <summary>
/// What a call the gateway makes itself carries from the request it is made for: the W3C trace context
/// (contracts/telemetry.md) and no baggage. .NET reads baggage from either header name,
/// <c>baggage</c> or the older <c>Correlation-Context</c>, and sends it on as <c>baggage</c>.
/// </summary>
[Collection(PropagatorsDefinition.Name)]
public sealed class BaggageTests
{
    private const string TraceId = "0af7651916cd43dd8448eb211c80319c";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // Mutations: no Sdk.SetDefaultTextMapPropagator call, and the baggage row goes red; no
    // DistributedContextPropagator registration, and both rows do.
    [Theory]
    [InlineData("baggage")]
    [InlineData("Correlation-Context")]
    public async Task A_clients_baggage_is_not_put_on_the_gateways_own_calls(string header)
    {
        // The web host registers whatever Current is when it is built, so an earlier test's host would
        // otherwise hide a missing registration from this one.
        DistributedContextPropagator.Current = DistributedContextPropagator.CreateDefaultPropagator();
        await using TelemetryHost host = await TelemetryHost.StartAsync(Ct);
        using SocketsHttpHandler handler = new() { ActivityHeadersPropagator = null };
        using HttpClient client = new(handler);
        using HttpRequestMessage request = new(HttpMethod.Get, new Uri(host.BaseAddress, "/api/orders/items"));
        request.Headers.TryAddWithoutValidation(header, "userId=alice");
        request.Headers.TryAddWithoutValidation("traceparent", $"00-{TraceId}-b7ad6b7169203331-01");

        using HttpResponseMessage response = await client.SendAsync(request, Ct);

        EchoedRequest received = Assert.Single(host.Upstream.Requests);
        Assert.Equal(TraceId, Assert.Single(received.Headers["traceparent"]).Split('-')[1]);
        Assert.DoesNotContain("baggage", received.Headers);
        Assert.DoesNotContain("Correlation-Context", received.Headers);
    }
}
