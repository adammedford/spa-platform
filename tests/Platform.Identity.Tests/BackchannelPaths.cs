using System.Collections.Concurrent;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace Platform.Identity.Tests;

/// <summary>
/// A backchannel that passes every request to the provider, except one to a path a test holds, which
/// waits for its release (or its caller's cancellation), and one to a path a test fails, which throws
/// as an unreachable provider does.
/// </summary>
internal sealed class BackchannelPaths() : DelegatingHandler(new HttpClientHandler())
{
    private readonly ConcurrentDictionary<string, Held> held = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, bool> failing = new(StringComparer.Ordinal);

    /// <summary>Replaces <paramref name="scheme"/>'s backchannel, its token calls and its revocations, with a new one.</summary>
    public static BackchannelPaths Install(IdentityGateway gateway, string scheme)
    {
        BackchannelPaths paths = new();
        gateway.Services.GetRequiredService<IOptionsMonitor<OpenIdConnectOptions>>().Get(scheme).Backchannel = new HttpClient(paths);
        return paths;
    }

    public Held Hold(string path) => held[path] = new Held();

    public void Fail(string path) => failing[path] = true;

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        string path = request.RequestUri!.AbsolutePath;
        if (failing.ContainsKey(path))
        {
            throw new HttpRequestException("The test made the provider unreachable.");
        }

        if (held.TryGetValue(path, out Held? hold))
        {
            hold.Enter();
            await hold.Released.WaitAsync(TimeSpan.FromSeconds(30), cancellationToken);
        }

        return await base.SendAsync(request, cancellationToken);
    }

    internal sealed class Held
    {
        private readonly TaskCompletionSource entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource released = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task Entered => entered.Task;

        public Task Released => released.Task;

        public void Enter() => entered.TrySetResult();

        public void Release() => released.TrySetResult();
    }
}
