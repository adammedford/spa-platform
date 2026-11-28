using Platform.Abstractions;

namespace Platform.Testing;

/// <summary>
/// An <see cref="IGatewayInstance"/> whose id is known from the start, for a test project that runs
/// without hosting.
/// </summary>
public sealed class FixedGatewayInstance : IGatewayInstance
{
    public FixedGatewayInstance(string id)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(id);
        IdAsync = Task.FromResult(id);
    }

    public Task<string> IdAsync { get; }
}
