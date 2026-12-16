using Platform.Abstractions;

namespace Platform.Registry.Tests;

/// <summary>
/// An <see cref="IObjectStore"/> whose every read is answered by the test: a stall, a throw, or a body
/// stream of the test's own. The Platform.Testing double answers at once, and a dead endpoint does not
/// (#1759, bounded reads).
/// </summary>
internal sealed class ScriptedObjectStore(Func<CancellationToken, Task<StoredObject?>> answer) : IObjectStore
{
    /// <summary>A store whose read never answers until its token is cancelled.</summary>
    public static ScriptedObjectStore Stalling(Stall stall) => new(stall.WaitAsync<StoredObject?>);

    /// <summary>A store whose read answers 200 with <paramref name="body"/>.</summary>
    public static ScriptedObjectStore WithBody(Stream body) =>
        new(_ => Task.FromResult<StoredObject?>(new StoredObject(body, "\"stalled-body\"", Length: null, NotModified: false)));

    /// <summary>A store whose read throws <paramref name="failure"/>.</summary>
    public static ScriptedObjectStore Throwing(Exception failure) => new(_ => Task.FromException<StoredObject?>(failure));

    public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct) => answer(ct);

    public Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct) =>
        throw new NotSupportedException("The registry source never writes.");
}

/// <summary>
/// A call that never answers. It signals when it is entered, so a test advances the clock only once the
/// deadline's timer exists, and records whether its token was cancelled.
/// </summary>
internal sealed class Stall
{
    private readonly TaskCompletionSource entered = new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>Completes once the stalled call has been entered.</summary>
    public Task Entered => entered.Task;

    /// <summary>True once the stalled call's token was cancelled.</summary>
    public bool Cancelled { get; private set; }

    public async Task<T> WaitAsync<T>(CancellationToken ct)
    {
        entered.TrySetResult();
        try
        {
            await Task.Delay(Timeout.InfiniteTimeSpan, ct);
        }
        catch (OperationCanceledException)
        {
            Cancelled = true;
            throw;
        }

        throw new InvalidOperationException("unreachable: an infinite delay ended without cancellation");
    }
}

/// <summary>A body stream whose reads stall, or throw what the test gives it.</summary>
internal sealed class ScriptedStream(Stall? stall, Exception? failure = null) : Stream
{
    public override bool CanRead => true;

    public override bool CanSeek => false;

    public override bool CanWrite => false;

    public override long Length => throw new NotSupportedException();

    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }

    public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        if (failure is not null)
        {
            throw failure;
        }

        return await stall!.WaitAsync<int>(cancellationToken);
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    public override int Read(byte[] buffer, int offset, int count) =>
        throw new NotSupportedException("The registry source reads its body asynchronously.");

    public override void Flush()
    {
    }

    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

    public override void SetLength(long value) => throw new NotSupportedException();

    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
}

/// <summary>An <see cref="IClientSecretSource"/> whose preload stalls or throws: the source itself failing.</summary>
internal sealed class ScriptedSecretSource(Stall? stall, Exception? failure = null) : IClientSecretSource
{
    public async Task PreloadAsync(IEnumerable<string> secretRefs, CancellationToken ct)
    {
        if (failure is not null)
        {
            throw failure;
        }

        await stall!.WaitAsync<int>(ct);
    }

    public string Get(string secretRef) => throw new InvalidOperationException($"'{secretRef}' was not preloaded.");
}

/// <summary>
/// An <see cref="IObjectStore"/> over the Platform.Testing double whose next reads the test can take
/// over: a live snapshot is built through the inner store, then the endpoint goes dead.
/// </summary>
internal sealed class SwitchableObjectStore(IObjectStore inner) : IObjectStore
{
    public IObjectStore Inner { get; } = inner;

    /// <summary>When set, answers every read in place of the inner store.</summary>
    public Func<CancellationToken, Task<StoredObject?>>? Answer { get; set; }

    public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct) =>
        Answer is { } answer ? answer(ct) : Inner.GetAsync(key, ifNoneMatch, ct);

    public Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct) =>
        Inner.PutAsync(key, body, ifMatch, ct);
}

/// <summary>An <see cref="IClientSecretSource"/> over another whose preload the test can make stall.</summary>
internal sealed class SwitchableSecretSource(IClientSecretSource inner) : IClientSecretSource
{
    /// <summary>When set, every preload stalls on it.</summary>
    public Stall? Stall { get; set; }

    public async Task PreloadAsync(IEnumerable<string> secretRefs, CancellationToken ct)
    {
        if (Stall is { } stall)
        {
            await stall.WaitAsync<int>(ct);
        }

        await inner.PreloadAsync(secretRefs, ct);
    }

    public string Get(string secretRef) => inner.Get(secretRef);
}
