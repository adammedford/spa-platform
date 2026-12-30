namespace Gateway.TestHarness;

/// <summary>
/// A read one of the harness's stores is holding (#1764): <see cref="SwitchableObjectStore.StallHeaders"/>,
/// <see cref="SwitchableObjectStore.StallBody"/> or <see cref="ParameterStoreStub.Stall"/> armed it. The
/// read ends when the token it was given is cancelled, which is how the gateway's own deadline ends it,
/// or when a test fails it with <see cref="Fail"/>; it never succeeds.
/// </summary>
public sealed class ReadStall
{
    private readonly TaskCompletionSource<CancellationToken> entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource ended = new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>
    /// Completes when the first read arrives, with the token it was given. A test waits for it before it
    /// advances the clock, so the deadline's timer is already armed, and reads the token to see on which
    /// side of the deadline the read was cut off.
    /// </summary>
    public Task<CancellationToken> Entered => entered.Task;

    /// <summary>Ends the held read, and any later one, with <paramref name="failure"/>.</summary>
    public void Fail(Exception failure) => ended.TrySetException(failure);

    internal Task HoldAsync(CancellationToken ct)
    {
        entered.TrySetResult(ct);
        return ended.Task.WaitAsync(ct);
    }
}
