using Platform.Abstractions;

namespace Spactl.Tests;

/// <summary>
/// A store where another writer wins the race: just before spactl's first write to
/// <paramref name="key"/>, <paramref name="competingText"/> is written there through the same store.
/// spactl's own write then meets the conditional-write rule with a stale ETag. With
/// <paramref name="afterFirstRead"/> the other write lands as soon as spactl has read the key, so a
/// version listing made after that read already holds it.
/// </summary>
internal sealed class RacingStore(VersionedStore inner, string key, string competingText, bool afterFirstRead = false) : IObjectStore
{
    private bool raced;

    public async Task<StoredObject?> GetAsync(string getKey, string? ifNoneMatch, CancellationToken ct)
    {
        StoredObject? read = await inner.GetAsync(getKey, ifNoneMatch, ct);
        if (afterFirstRead && getKey == key)
        {
            await RaceAsync(ct);
        }

        return read;
    }

    public async Task<bool> PutAsync(string putKey, Stream body, string? ifMatch, CancellationToken ct)
    {
        if (putKey == key)
        {
            await RaceAsync(ct);
        }

        return await inner.PutAsync(putKey, body, ifMatch, ct);
    }

    private async Task RaceAsync(CancellationToken ct)
    {
        if (raced)
        {
            return;
        }

        raced = true;
        StoredObject? current = await inner.GetAsync(key, null, ct);
        current?.Body?.Dispose();
        await inner.PutAsync(key, new MemoryStream(System.Text.Encoding.UTF8.GetBytes(competingText)), current?.ETag, ct);
    }
}
