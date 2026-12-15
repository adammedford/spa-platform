namespace Platform.Registry;

/// <summary>
/// A deadline on a <see cref="TimeProvider"/>, linked over the caller's token (#1759, decided on #1586
/// Q1). <see cref="Token"/> is cancelled when the deadline passes or when the caller's token is, so a
/// stop still ends the read at once; <see cref="RegistryFailure.Describe"/> tells the two apart by which
/// token fired. The clock is the container's, so <c>TestClock</c> drives it in a test, which
/// <see cref="CancellationTokenSource.CancelAfter(TimeSpan)"/> on the system clock would not.
/// </summary>
internal sealed class ReadDeadline : IDisposable
{
    private readonly CancellationTokenSource timeout;
    private readonly CancellationTokenSource linked;

    public ReadDeadline(TimeSpan after, TimeProvider time, CancellationToken ct)
    {
        timeout = new CancellationTokenSource(after, time);
        linked = CancellationTokenSource.CreateLinkedTokenSource(ct, timeout.Token);
    }

    /// <summary>Cancelled at the deadline or by the caller's token, whichever is first.</summary>
    public CancellationToken Token => linked.Token;

    public void Dispose()
    {
        linked.Dispose();
        timeout.Dispose();
    }
}
