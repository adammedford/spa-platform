using System.Runtime.CompilerServices;
using Platform.Abstractions;
using Platform.Testing;
using Yarp.ReverseProxy.Model;

namespace Platform.Proxy.Tests;

/// <summary>
/// The lifetime of a connection to an upstream, read off the client YARP built for each cluster of a
/// running gateway (#1979). What the setting does once it is on the handler, retire a connection without
/// cutting the request on it, is the runtime's (<see cref="ProxyLimits.ConnectionLifetime"/>); waiting five
/// minutes to see it would test the runtime and not the proxy.
/// </summary>
public sealed class ConnectionLifetimeTests
{
    [Fact]
    public async Task The_client_built_for_every_cluster_retires_a_connection_after_five_minutes_and_keeps_the_connection_bound()
    {
        // A shell's API and a fragment's, the two ways a cluster is made.
        AppDefinition app = TestApps.Entry(
            "app1",
            apis: [TestApps.Api("orders")],
            fragments: [TestApps.Fragment("frag1", apis: [TestApps.Api("orders")])]);
        await using ProxyHost gateway = await ProxyHost.StartAsync(TestContext.Current.CancellationToken, app);

        ClusterState[] clusters = [.. gateway.ProxyState.GetClusters()];

        Assert.Equal(2, clusters.Length);
        Assert.All(clusters, cluster =>
        {
            SocketsHttpHandler handler = HandlerOf(cluster.Model.HttpClient);

            // The ticket's number, not the constant's, so an edit to the constant is seen here.
            Assert.Equal(TimeSpan.FromMinutes(5), handler.PooledConnectionLifetime);

            // On the same handler, because the lifetime is set by a callback that runs after YARP has
            // copied the cluster's settings and could undo them. What the bound does is ConnectionBoundTests'.
            Assert.Equal(ProxyLimits.MaxHttp11ConnectionsPerApi, handler.MaxConnectionsPerServer);
        });
    }

    /// <summary>
    /// The handler that owns the client's connections. No public member of the invoker or of YARP gives it,
    /// so it is read from the invoker's field; a runtime that renames the field fails the test with a
    /// <see cref="MissingFieldException"/>, and a handler of another type fails it by name.
    /// </summary>
    private static SocketsHttpHandler HandlerOf(HttpMessageInvoker client)
    {
        HttpMessageHandler? handler = Handler(client);
        while (handler is DelegatingHandler wrapper)
        {
            handler = wrapper.InnerHandler;
        }

        return Assert.IsType<SocketsHttpHandler>(handler);
    }

    [UnsafeAccessor(UnsafeAccessorKind.Field, Name = "_handler")]
    private static extern ref HttpMessageHandler Handler(HttpMessageInvoker client);
}
