using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

namespace Platform.Identity;

/// <summary>
/// Builds the <see cref="OptionsInvalidator"/>, which subscribes as it is built, before the registry's
/// first swap (#1977). Left to the first request that builds an app's options, an instance that had
/// answered only health checks heard no swap, and a removed app's sessions stayed in the durable store.
///
/// In <c>StartingAsync</c>, which runs before every hosted service's <c>StartAsync</c>
/// (https://learn.microsoft.com/dotnet/api/microsoft.extensions.hosting.ihostedlifecycleservice.startingasync):
/// the registry poller is a hosted service registered ahead of this one, and a <c>StartAsync</c> here
/// would race its first poll.
///
/// It resolves nothing else. The invalidator resolves the session store only for a purge, so start-up
/// here builds no store and makes no call to the session table.
///
/// In <c>StoppedAsync</c>, which runs after every hosted service's <c>StopAsync</c>
/// (https://learn.microsoft.com/dotnet/api/microsoft.extensions.hosting.ihostedlifecycleservice.stoppedasync),
/// so after the registry poller's last swap, it waits for the purge attempts still in flight (#1978).
/// </summary>
internal sealed class OptionsInvalidatorStartup(IServiceProvider services) : IHostedLifecycleService
{
    /// <summary>Kept from the start, because a host can be disposed while it is still stopping.</summary>
    private OptionsInvalidator? invalidator;

    public Task StartingAsync(CancellationToken cancellationToken)
    {
        invalidator = services.GetRequiredService<OptionsInvalidator>();
        return Task.CompletedTask;
    }

    public Task StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StartedAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StoppingAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public Task StoppedAsync(CancellationToken cancellationToken) =>
        invalidator?.DrainAsync(cancellationToken) ?? Task.CompletedTask;
}
