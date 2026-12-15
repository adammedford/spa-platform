using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.WebUtilities;
using Platform.Abstractions;

namespace Gateway.TestHarness;

/// <summary>
/// The client-secret source the harness registers for the gateway, recording every secret the gateway
/// reads (#1696 Q1). Tests put secrets in the harness's public secret table themselves (a rotation done by
/// hand, a fragment added, a client replaced, an app onboarded by hand), so a secret the gateway read is
/// one it could log, whichever path put it there. A secret the harness minted is already on the list
/// under the kind its secret step gave it, and keeps it.
/// </summary>
internal sealed class RecordingClientSecretSource(IClientSecretSource inner, HarnessSource source) : IClientSecretSource
{
    public Task PreloadAsync(IEnumerable<string> secretRefs, CancellationToken ct) => inner.PreloadAsync(secretRefs, ct);

    public string Get(string secretRef)
    {
        string value = inner.Get(secretRef);
        source.RecordUnlessKnown(CanaryKinds.TestSetClientSecret, value);
        return value;
    }
}

/// <summary>
/// The gateway's session store, recording what the gateway writes to it (#1696 Q2): each session key on
/// create, and the <c>id_token</c>, <c>access_token</c> and <c>refresh_token</c> items of every ticket
/// written, the shell's and each fragment's (<c>.Token.{name}:{fragmentId}</c>, <c>FragmentSets</c>).
/// Recorded at the write, because a logout removes the record and a read at the end of the run would find
/// nothing. <c>token_type</c> and <c>expires_at</c> are left out: they are no credentials, and would match
/// lines by coincidence. Every call goes through unchanged; a ticket the recorder cannot read is passed on
/// unrecorded rather than failing the gateway's write.
/// </summary>
internal sealed class RecordingSessionStore(ISessionStore inner, HarnessSource source, bool ownsInner) : ISessionStore, IDisposable
{
    private const string TokenPrefix = ".Token.";

    /// <summary>The store the recorder passes every call to.</summary>
    public ISessionStore Inner => inner;

    public async Task<string> CreateAsync(SessionRecord record, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(record);
        RecordTokens(record);
        string key = await inner.CreateAsync(record, ct);
        source.RecordOnce(CanaryKinds.SessionKey, key);
        return key;
    }

    public Task<SessionRecord?> GetAsync(string key, CancellationToken ct) => inner.GetAsync(key, ct);

    public Task<bool> ReplaceAsync(string key, SessionRecord record, long expectedVersion, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(record);
        RecordTokens(record);
        return inner.ReplaceAsync(key, record, expectedVersion, ct);
    }

    public Task RemoveAsync(string key, CancellationToken ct) => inner.RemoveAsync(key, ct);

    public Task RemoveAppAsync(string appId, CancellationToken ct) => inner.RemoveAppAsync(appId, ct);

    /// <summary>
    /// The container disposes only what it built, and it built this wrapper, not the store inside: so the
    /// wrapper passes disposal on when it took the store from a factory or a type (the memory store's
    /// sweep timer), and not when the registration was an instance the container would never have disposed.
    /// </summary>
    public void Dispose()
    {
        if (ownsInner && inner is IDisposable disposable)
        {
            disposable.Dispose();
        }
    }

    private void RecordTokens(SessionRecord record)
    {
        AuthenticationTicket? ticket;
        try
        {
            ticket = TicketSerializer.Default.Deserialize(record.Ticket.ToArray());
        }
        catch (Exception e) when (e is FormatException or InvalidOperationException or ArgumentException or EndOfStreamException)
        {
            return;
        }

        if (ticket is null)
        {
            return;
        }

        foreach ((string item, string? value) in ticket.Properties.Items)
        {
            if (value is null || !item.StartsWith(TokenPrefix, StringComparison.Ordinal))
            {
                continue;
            }

            // A fragment's token carries its fragment id after a colon (FragmentSets.TokenItem).
            string name = item[TokenPrefix.Length..];
            int colon = name.IndexOf(':', StringComparison.Ordinal);
            string? kind = (colon < 0 ? name : name[..colon]) switch
            {
                "id_token" => CanaryKinds.IdToken,
                "access_token" => CanaryKinds.AccessToken,
                "refresh_token" => CanaryKinds.RefreshToken,
                _ => null,
            };
            if (kind is not null)
            {
                source.RecordOnce(kind, value);
            }
        }
    }
}

/// <summary>
/// What the harness's load-balancer transport records from each response crossing it (#1696 Q15): every
/// non-empty <c>Set-Cookie</c> value under its cookie's kind, the name's suffix in place of the value for
/// the correlation and nonce cookies, and a redirect location's <c>code</c>, <c>state</c>, <c>c</c> and
/// <c>id_token_hint</c>.
///
/// <para>It records nothing a test sent. A value the provider or the gateway issued reaches the browser in
/// a response before the browser sends it anywhere; a value a test sent was in a request first, and the
/// gateway can hand it back, as a callback's redirect to a return URL the test chose does. So a value that
/// appears in a request this transport carried before any response carried it is the test's, and is never
/// recorded.</para>
/// </summary>
internal sealed class TransportRecorder(HarnessSource source)
{
    // The gateway's cookie names, read from contracts/http-contract.md -> Cookies rather than copied, so a
    // renamed cookie changes what is recorded with the contract (CODING_STANDARDS.md, "A guard reads the
    // thing it guards"). The session cookie's name is a prefix too, for the framework's chunks of a large
    // cookie; the login-state cookies' names end in a star where the framework puts its identifier.
    private static readonly string SessionCookie = Contract.PlatformCookie("-session");
    private static readonly string AntiforgeryCookie = Contract.PlatformCookie("-csrf");
    private static readonly string CorrelationPrefix = Contract.PlatformCookie("corr.*").TrimEnd('*');
    private static readonly string NoncePrefix = Contract.PlatformCookie("nonce.*").TrimEnd('*');

    private readonly Lock gate = new();
    private readonly List<string> sent = [];
    private readonly HashSet<string> received = new(StringComparer.Ordinal);

    /// <summary>Keeps what a request carries, its URL and its cookies, before it leaves.</summary>
    public void Sent(HttpRequestMessage request)
    {
        List<string> texts = [Uri.UnescapeDataString(request.RequestUri!.AbsoluteUri)];
        if (request.Headers.TryGetValues("Cookie", out IEnumerable<string>? cookies))
        {
            texts.AddRange(cookies);
        }

        lock (gate)
        {
            sent.AddRange(texts);
        }
    }

    /// <summary>Records what a response to <paramref name="url"/>, the URL the browser asked for, carries.</summary>
    public void Received(HttpResponseMessage response, Uri url)
    {
        if (response.Headers.TryGetValues("Set-Cookie", out IEnumerable<string>? lines))
        {
            foreach (string line in lines)
            {
                Cookie(line);
            }
        }

        if (response.Headers.Location is { } location)
        {
            Uri absolute = location.IsAbsoluteUri ? location : new Uri(url, location);
            foreach ((string key, Microsoft.Extensions.Primitives.StringValues values) in QueryHelpers.ParseQuery(absolute.Query))
            {
                string? kind = key switch
                {
                    "code" => CanaryKinds.AuthorizationCode,
                    "state" => CanaryKinds.State,
                    "c" => CanaryKinds.Continuation,
                    "id_token_hint" => CanaryKinds.IdTokenHint,
                    _ => null,
                };
                if (kind is null)
                {
                    continue;
                }

                foreach (string? value in values)
                {
                    Record(kind, value);
                }
            }
        }
    }

    private void Cookie(string line)
    {
        string pair = line.Split(';', 2)[0];
        int equals = pair.IndexOf('=', StringComparison.Ordinal);
        if (equals < 0)
        {
            return;
        }

        string name = pair[..equals].Trim();
        string value = pair[(equals + 1)..].Trim();
        if (value.Length == 0)
        {
            // A deletion: nothing to search for (#1696 Q5).
            return;
        }

        if (name.StartsWith(CorrelationPrefix, StringComparison.Ordinal))
        {
            // The value is a one-character marker the floor would refuse on every sign-in; the
            // identifier is the name's suffix (#1696, "What the browsers carry").
            Record(CanaryKinds.CorrelationCookieSuffix, name[CorrelationPrefix.Length..]);
        }
        else if (name.StartsWith(NoncePrefix, StringComparison.Ordinal))
        {
            Record(CanaryKinds.NonceCookieSuffix, name[NoncePrefix.Length..]);
        }
        else
        {
            Record(
                name.StartsWith(SessionCookie, StringComparison.Ordinal) ? CanaryKinds.SessionCookie
                : name == AntiforgeryCookie ? CanaryKinds.AntiforgeryCookie
                : CanaryKinds.OtherCookie,
                value);
        }
    }

    private void Record(string kind, string? value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return;
        }

        lock (gate)
        {
            if (!received.Contains(value))
            {
                if (sent.Exists(text => text.Contains(value, StringComparison.Ordinal)))
                {
                    return;
                }

                received.Add(value);
            }
        }

        source.RecordOnce(kind, value);
    }
}
