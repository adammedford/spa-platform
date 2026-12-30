using System.Collections.Concurrent;
using Platform.Abstractions;

namespace Gateway.TestHarness;

/// <summary>
/// The cell's bucket as the gateway's role reads it: the harness's <see cref="GatewayHarness.Store"/>,
/// with a switch that refuses reads of a key the bucket holds, as a role denied that key is refused
/// (#429). That is the second of the two cases <see cref="ObjectReadRefusedException"/> stands for, "an
/// existing key the role may not read" (<see cref="IObjectStore.GetAsync"/>); the first, a missing key
/// under a role without listing, is the store's own refusal mode
/// (<see cref="GatewayHarnessOptions.MissingKeys"/>).
///
/// Beside the refusal, an outage: a read of one key throws an exception that is no refusal
/// (<see cref="Fail"/>), never answers (<see cref="StallHeaders"/>), or answers with a body whose reads
/// stop after a chosen one (<see cref="StallBody"/>). Each is off until a test arms it, for one key, and
/// <see cref="Clear"/> ends it (#1764).
///
/// The refusal carries no inner exception, as <c>Platform.Testing</c>'s in-memory refusal does: there is
/// no SDK exception here, and an invented one would read as a cause.
/// </summary>
public sealed class SwitchableObjectStore(IObjectStore inner) : IObjectStore
{
    private readonly ConcurrentDictionary<string, bool> refused = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, Func<Func<Task<StoredObject?>>, CancellationToken, Task<StoredObject?>>> faults = new(StringComparer.Ordinal);
    private int refusals;

    /// <summary>From now on, every read of <paramref name="key"/> is refused, whether the bucket holds it or not.</summary>
    public void Refuse(string key)
    {
        ArgumentException.ThrowIfNullOrEmpty(key);
        refused[key] = true;
    }

    /// <summary>How many reads this switch refused, so a test can tell its refusal reached the reader.</summary>
    public int Refusals => Volatile.Read(ref refusals);

    /// <summary>From now on, every read of <paramref name="key"/> throws <paramref name="failure"/>: the store failing, not refusing.</summary>
    public void Fail(string key, Exception failure)
    {
        ArgumentException.ThrowIfNullOrEmpty(key);
        ArgumentNullException.ThrowIfNull(failure);
        faults[key] = (_, _) => Task.FromException<StoredObject?>(failure);
    }

    /// <summary>From now on, a read of <paramref name="key"/> does not answer, not even with the object's headers.</summary>
    public ReadStall StallHeaders(string key)
    {
        ArgumentException.ThrowIfNullOrEmpty(key);
        ReadStall stall = new();
        faults[key] = async (read, ct) =>
        {
            await stall.HoldAsync(ct);
            return await read();
        };
        return stall;
    }

    /// <summary>
    /// From now on, a read of <paramref name="key"/> answers with the object's own headers and length, and
    /// a body that gives <paramref name="chunks"/> reads of the object and then stalls: 0 stalls the first.
    /// The object must be longer than those reads, or the reader already has all of it.
    /// </summary>
    public ReadStall StallBody(string key, int chunks)
    {
        ArgumentException.ThrowIfNullOrEmpty(key);
        ArgumentOutOfRangeException.ThrowIfNegative(chunks);
        ReadStall stall = new();
        faults[key] = async (read, _) =>
        {
            StoredObject? stored = await read();
            return stored?.Body is { } body ? stored with { Body = new StallingStream(body, chunks, stall) } : stored;
        };
        return stall;
    }

    /// <summary>Ends whatever <see cref="Fail"/>, <see cref="StallHeaders"/> or <see cref="StallBody"/> armed for <paramref name="key"/>, for reads from now on.</summary>
    public void Clear(string key) => faults.TryRemove(key, out _);

    public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct)
    {
        // Cancellation first, as the in-memory store orders it: a cancelled read is never a refusal.
        ct.ThrowIfCancellationRequested();
        if (refused.ContainsKey(key))
        {
            Interlocked.Increment(ref refusals);
            return Task.FromException<StoredObject?>(new ObjectReadRefusedException(key, innerException: null));
        }

        return faults.TryGetValue(key, out Func<Func<Task<StoredObject?>>, CancellationToken, Task<StoredObject?>>? fault)
            ? fault(() => inner.GetAsync(key, ifNoneMatch, ct), ct)
            : inner.GetAsync(key, ifNoneMatch, ct);
    }

    public Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct) =>
        inner.PutAsync(key, body, ifMatch, ct);

    /// <summary>The object's own body for some reads, then a stall.</summary>
    private sealed class StallingStream(Stream inner, int chunks, ReadStall stall) : Stream
    {
        private int reads;

        public override bool CanRead => true;

        public override bool CanSeek => false;

        public override bool CanWrite => false;

        public override long Length => throw new NotSupportedException();

        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            if (reads++ >= chunks)
            {
                await stall.HoldAsync(cancellationToken);
            }

            return await inner.ReadAsync(buffer, cancellationToken);
        }

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

        public override int Read(byte[] buffer, int offset, int count) =>
            throw new NotSupportedException("the gateway reads a stored body asynchronously.");

        public override void Flush() => throw new NotSupportedException();

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                inner.Dispose();
            }

            base.Dispose(disposing);
        }
    }
}
