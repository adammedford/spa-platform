using System.Buffers;
using System.Threading.Channels;
using Platform.Abstractions;

namespace Platform.Hosting.Tests;

/// <summary>
/// A store whose one answer the test writes: a <c>GetAsync</c> that never answers until the token it
/// was handed ends it, or an object whose body is a <see cref="ScriptedStream"/>. Every read is
/// announced on <see cref="Entered"/> with the token it was handed, after the endpoint has armed its
/// deadline, so a test advances its <c>TestClock</c> only once the read is waiting on it (#1760).
/// </summary>
internal sealed class ScriptedObjectStore(Func<CancellationToken, Task<StoredObject?>> answer) : IObjectStore
{
    private readonly Channel<CancellationToken> entered = Channel.CreateUnbounded<CancellationToken>();
    private readonly List<string> keys = [];

    /// <summary>The token each <c>GetAsync</c> was handed, in order.</summary>
    public ChannelReader<CancellationToken> Entered => entered.Reader;

    public IReadOnlyList<string> KeysRead
    {
        get
        {
            lock (keys)
            {
                return [.. keys];
            }
        }
    }

    /// <summary>A store whose <c>GetAsync</c> answers only when the token it was handed is cancelled.</summary>
    public static ScriptedObjectStore NeverAnswering() => new(async ct =>
    {
        await Task.Delay(Timeout.InfiniteTimeSpan, ct);
        return null;
    });

    /// <summary>A store that answers every key with <paramref name="body"/>, <paramref name="length"/> bytes long.</summary>
    public static ScriptedObjectStore Serving(ScriptedStream body, long length) =>
        new(_ => Task.FromResult<StoredObject?>(new StoredObject(body, "\"etag-1\"", length, NotModified: false)));

    public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct)
    {
        lock (keys)
        {
            keys.Add(key);
        }

        entered.Writer.TryWrite(ct);
        return answer(ct);
    }

    public Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct) =>
        throw new InvalidOperationException("The gateway cannot write (contracts/s3-layout.md, P-03).");
}

/// <summary>
/// A stored body whose reads follow a script, one step per read, and then end. Each read is announced
/// on <see cref="Entered"/> with its index and the token it was handed.
/// </summary>
internal sealed class ScriptedStream(params ScriptedStream.Step[] steps) : Stream
{
    private readonly Channel<(int Index, CancellationToken Token)> entered = Channel.CreateUnbounded<(int, CancellationToken)>();
    private int next;

    public delegate ValueTask<int> Step(Memory<byte> buffer, CancellationToken ct);

    public ChannelReader<(int Index, CancellationToken Token)> Entered => entered.Reader;

    public override bool CanRead => true;

    public override bool CanSeek => false;

    public override bool CanWrite => false;

    public override long Length => throw new NotSupportedException();

    public override long Position
    {
        get => throw new NotSupportedException();
        set => throw new NotSupportedException();
    }

    /// <summary>
    /// Fills the buffer it is handed, up to <paramref name="count"/> bytes, with 'a', unless the token
    /// it was handed has ended, as a network stream's read does.
    /// </summary>
    public static Step Data(int count) => (buffer, ct) =>
    {
        if (ct.IsCancellationRequested)
        {
            return ValueTask.FromCanceled<int>(ct);
        }

        int n = Math.Min(count, buffer.Length);
        buffer.Span[..n].Fill((byte)'a');
        return ValueTask.FromResult(n);
    };

    /// <summary>Never answers until the token it was handed is cancelled, after <paramref name="first"/> when given.</summary>
    public static Step Stall(Task? first = null) => async (_, ct) =>
    {
        if (first is not null)
        {
            await first.WaitAsync(ct);
        }

        await Task.Delay(Timeout.InfiniteTimeSpan, ct);
        return 0;
    };

    /// <summary>Throws <paramref name="failure"/>, after <paramref name="first"/> when given.</summary>
    public static Step Throw(Exception failure, Task? first = null) => async (_, ct) =>
    {
        if (first is not null)
        {
            await first.WaitAsync(ct);
        }

        throw failure;
    };

    public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        int index = next++;
        entered.Writer.TryWrite((index, cancellationToken));
        return index < steps.Length ? steps[index](buffer, cancellationToken) : ValueTask.FromResult(0);
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
        ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

    public override int Read(byte[] buffer, int offset, int count) =>
        throw new NotSupportedException("The asset endpoint reads the store asynchronously.");

    public override void Flush() => throw new NotSupportedException();

    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

    public override void SetLength(long value) => throw new NotSupportedException();

    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
}

/// <summary>
/// A pool that counts what was rented and returned, so a test can see the endpoint's chunk buffer
/// come back on every path, which <see cref="ArrayPool{T}.Shared"/>, shared by everything in the
/// process, cannot show.
/// </summary>
internal sealed class CountingPool : ArrayPool<byte>
{
    private int rented;
    private int returned;
    private int minimumLength;

    public int Rented => Volatile.Read(ref rented);

    public int Returned => Volatile.Read(ref returned);

    /// <summary>The length the last rent asked for.</summary>
    public int MinimumLength => Volatile.Read(ref minimumLength);

    public override byte[] Rent(int minimumLength)
    {
        Interlocked.Increment(ref rented);
        Volatile.Write(ref this.minimumLength, minimumLength);
        return new byte[minimumLength];
    }

    public override void Return(byte[] array, bool clearArray = false) => Interlocked.Increment(ref returned);
}
