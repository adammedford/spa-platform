using System.Buffers;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Primitives;
using Microsoft.Net.Http.Headers;
using Platform.Abstractions;

namespace Platform.Hosting;

/// <summary>
/// The asset endpoint, <c>MapPlatformAssets</c> (plan row 2.4; contracts/s3-layout.md;
/// contracts/http-contract.md): every <c>GET</c> or <c>HEAD</c> that is not <c>/bff/*</c> or
/// <c>/api/*</c>, read from the app's live release prefix and streamed back.
///
/// The key is built from two registry values and a path this class has validated itself, never from
/// a segment it has not checked (s3-layout.md). The request gate (<c>UsePlatformRequestGate</c>,
/// task 4.3) refuses the same paths first in the composed gateway; this endpoint does not rely on
/// it, because the key is its own and N-13 is about what it reads, whichever stage refused.
///
/// <para>Both reads of the store are bounded on the request's <see cref="TimeProvider"/>, never on the
/// store's own timeouts alone, which do not reach a body read after the headers arrived (#1586, Q2, Q5,
/// Q6; #1598, Q2): <see cref="ObjectHeaderDeadline"/> per <c>GetAsync</c> and
/// <see cref="AssetChunkReadDeadline"/> per read of the body. A failure before the response has started
/// answers 503 <c>store_unavailable</c>; after it, the connection is aborted (#1760).</para>
/// </summary>
/// <param name="logger">The <c>Platform.Hosting.Assets</c> category.</param>
/// <param name="chunks">
/// Where the copy's buffer is rented: <see cref="ArrayPool{T}.Shared"/> in the gateway; a test hands
/// its own to see the buffer returned on every path.
/// </param>
internal sealed partial class Assets(ILogger logger, ArrayPool<byte>? chunks = null)
{
    /// <summary>
    /// How long one <c>GetAsync</c> may take to answer with the object's headers, linked with the
    /// request's abort token (#1586, Q5): under the ALB's 60 s idle timeout with room for the release
    /// walk #1604 composes over this, and above the S3 client's own three attempts of 3 s.
    /// </summary>
    internal static readonly TimeSpan ObjectHeaderDeadline = TimeSpan.FromSeconds(10);

    /// <summary>
    /// How long one read of the stored body may take (#1586, Q5). The write to the client is not
    /// under it: a slow client is Kestrel's response-rate limit's to judge, not a store failure.
    /// </summary>
    internal static readonly TimeSpan AssetChunkReadDeadline = TimeSpan.FromSeconds(5);

    /// <summary>The copy's chunk, 80 KiB, the size <see cref="Stream.CopyToAsync(Stream)"/> uses (#1586, Q5).</summary>
    internal const int ChunkSize = 81920;

    // The ExceptionType a gateway deadline logs in place of whatever the store threw when it fired.
    private const string DeadlineExceeded = "deadline_exceeded";

    private readonly ArrayPool<byte> chunks = chunks ?? ArrayPool<byte>.Shared;

    private const string IndexHtml = "index.html";

    /// <summary>Under this prefix of a release, files are immutable and cached for a year (ADR-0009).</summary>
    private const string ImmutablePrefix = "assets/";

    private const string ImmutableCacheControl = "private, max-age=31536000, immutable";

    // no-cache with an ETag: the browser keeps the copy and revalidates on every use, which is what
    // makes a release switch visible at the next navigation (ADR-0009). private on both, because every
    // asset needs a session (ADR-0008), so no shared cache may keep one.
    private const string RevalidateCacheControl = "private, no-cache";

    // Every 404 this endpoint answers, its shell_unavailable 500 and its store_unavailable 503
    // (contracts/http-contract.md, the asset row and Errors; change request
    // contracts/changes/issue-381-object-read-refusal.md, item 4; #907). RFC 9110
    // section 15.5.5 lets a cache keep a 404 heuristically, and under the deployed role every missing
    // asset is a refused read, so a 404 a passing permission fault caused must not outlive the fault.
    private const string NoStoreCacheControl = "private, no-store";

    // The values of IRequestTelemetryFeature.ReadRefused: which kind of key was refused, never which key.
    private const string RefusedShell = "shell";
    private const string RefusedAsset = "asset";

    // The framework's own extension table, so the type an object was stored with is never read
    // (s3-layout.md: content type comes from the file extension).
    private static readonly FileExtensionContentTypeProvider ContentTypes = new();
    private static readonly MediaTypeHeaderValue HtmlType = new("text/html");

    public async Task InvokeAsync(HttpContext context)
    {
        // UsePlatformHostResolution pins the app. Without it there is no release to read from, and
        // guessing one would be serving another app's files, so a misordered pipeline throws rather
        // than answers.
        AppDefinition app = (context.Features.Get<IAppFeature>()
            ?? throw new InvalidOperationException(
                "The asset endpoint, MapPlatformAssets, runs after UsePlatformHostResolution, which sets IAppFeature.")).App;

        HttpRequest request = context.Request;
        bool head = HttpMethods.IsHead(request.Method);
        if (!head && !HttpMethods.IsGet(request.Method))
        {
            // The request gate refuses this first, under the same rule. The endpoint takes every method
            // so that, without the gate, the answer is still the contract's 405 problem, and it ends
            // under gate.method, the id the rule-id table gives the case, so that it reaches the
            // request line and the count as every other rejection does (#142, Q14). No Warning line of
            // this endpoint's own: the gate logs the method refusals it makes, and the pinned line
            // below names this endpoint's path checks only.
            await Rejection.EndMethodAsync(context, HttpMethods.Get, HttpMethods.Head);
            return;
        }

        // The paths reserved outright, served from no release (contracts/http-contract.md, Endpoints):
        // PlatformPaths' list, /fragments/{seg}/api among them, matched without regard to case, as
        // endpoint routing and the request gate match them. /BFF/x is the platform's path in another
        // case, not a file the SPA may ship.
        if (PlatformPaths.IsReservedOutright(request.Path))
        {
            await RejectReservedAsync(context);
            return;
        }

        // /fragments/ is reserved from the shell's release on every host (#992): nothing under it is
        // read from the shell's prefix. A host whose shell has no fragments refuses it as reserved; on
        // one with fragments it is a fragment's namespace, served from the fragment host resolution
        // pinned, and a segment that names none of the entry's fragments is an unknown fragmentId.
        FragmentDefinition? fragment = null;
        if (PlatformPaths.IsReservedFromShell(request.Path))
        {
            if (app.Fragments.IsEmpty)
            {
                await RejectReservedAsync(context);
                return;
            }

            fragment = context.Features.Get<IFragmentFeature>()?.Fragment;
            if (fragment is null)
            {
                await NotFoundAsync(context);
                return;
            }
        }

        // RawTarget is empty only when no server set it (a TestServer), and then there is nothing
        // undecoded to judge; the decoded path is judged either way.
        string? raw = context.Features.Get<IHttpRequestFeature>()?.RawTarget;
        string? relative = string.IsNullOrEmpty(raw) || AssetPath.RawIsNormal(raw)
            ? AssetPath.Validate(request.Path.Value)
            : null;
        if (relative is null)
        {
            await RejectAsync(context, RuleIds.PathInvalid);
            return;
        }

        string key;
        string release;
        if (fragment is not null)
        {
            // /fragments/{fragmentId}/{rest} maps to the fragment's live release plus {rest}, with no
            // index.html fallback (contracts/s3-layout.md). The prefix comes from the pinned fragment,
            // never from the URL's segment; {rest} is the tail of the path validated above. An empty
            // {rest} names the release root, which is no key.
            relative = PlatformPaths.FragmentOf(request.Path) is { } under ? AssetPath.Validate(under.Remainder.Value) : null;
            if (string.IsNullOrEmpty(relative))
            {
                await NotFoundAsync(context);
                return;
            }

            release = fragment.Release;
            key = $"apps/{app.AppId}/fragments/{fragment.FragmentId}/releases/{release}/{relative}";
        }
        else
        {
            if (relative.Length == 0 || (!AssetPath.HasExtension(relative) && AcceptsHtml(request)))
            {
                relative = IndexHtml;
            }

            // AppId and Release are constrained by registry.schema.json to characters that cannot leave
            // their segment, and the registry validator (task 2.1) rejects a document that breaks them,
            // so the prefix is fixed before the request path is appended.
            release = app.Release;
            key = $"apps/{app.AppId}/releases/{release}/{relative}";
        }

        string? ifNoneMatch = StringValues.IsNullOrEmpty(request.Headers.IfNoneMatch)
            ? null
            : request.Headers.IfNoneMatch.ToString();

        // The shell is the resolved key whose release-relative path is exactly index.html, compared
        // ordinally: /, /index.html and every extensionless fallback, one under /assets/ included, but
        // not /Index.html or /assets/index.html (change request issue-381-object-read-refusal, item 3).
        // No key under a fragment is the app's document: an absent one is an absent asset, 404.
        bool shell = fragment is null && string.Equals(relative, IndexHtml, StringComparison.Ordinal);

        IObjectStore store = context.RequestServices.GetRequiredService<IObjectStore>();

        // The request's clock, so a test host's TestClock drives the deadlines; the system's when the
        // request's services hold none, as the minimal unit contexts do (#1760).
        TimeProvider clock = context.RequestServices.GetService<TimeProvider>() ?? TimeProvider.System;

        StoredObject? stored;
        bool refused = false;

        // Disposed once GetAsync has answered, in the finally below, so the header deadline's timer does
        // not run on through the copy.
        CancellationTokenSource headerDeadline = new(ObjectHeaderDeadline, clock);
        CancellationTokenSource headerRead = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, headerDeadline.Token);
        try
        {
            stored = await store.GetAsync(key, ifNoneMatch, headerRead.Token);
        }
        catch (ObjectReadRefusedException)
        {
            // A refusal is ambiguous: a missing key under a role without s3:ListBucket, or a key the
            // role may not read (IObjectStore.GetAsync). The task role holds no s3:ListBucket, so under
            // it every missing key arrives as this refusal, and it answers as an absent key does, so
            // that one missing key does not answer differently with the role's permissions: 404
            // not_found for an asset, 500 shell_unavailable for the shell
            // (contracts/http-contract.md -> "When a dependency is unavailable"; change request
            // issue-381-object-read-refusal, item 3). The request line carries which kind of key it
            // was (contracts/telemetry.md, read_refused), never the key, which holds the client's
            // path; for the same reason the exception, which names the key, is not logged.
            if (context.Features.Get<IRequestTelemetryFeature>() is { } telemetry)
            {
                telemetry.ReadRefused = shell ? RefusedShell : RefusedAsset;
            }

            stored = null;
            refused = true;
        }
        catch (Exception failure) when (!context.RequestAborted.IsCancellationRequested)
        {
            // Any other failure of the read: another 403 code, NoSuchBucket, a 5xx, a transport failure
            // or an SDK timeout, which the S3 store lets propagate. It answers 503 store_unavailable,
            // never cached, for an asset and for the shell alike, with no rule id: it is an answer, not
            // a rejection, and the live snapshot is unaffected (contracts/http-contract.md -> Errors,
            // #543, #907). Not when the request's abort token is what ended the read: the client went
            // away, nobody is left to read a body, and the failure propagates as it did before.
            await StoreUnavailableAsync(context, app.AppId, release, shell, FailureType(failure, headerDeadline));
            return;
        }
        finally
        {
            headerRead.Dispose();
            headerDeadline.Dispose();
        }

        if (stored is null)
        {
            await (shell ? ShellUnavailableAsync(context, app, refused) : NotFoundAsync(context));
            return;
        }

        await using Stream? body = stored.Body;

        HttpResponse response = context.Response;

        // The policy follows the key served, not the path asked for: an extensionless path under
        // /assets/ that falls back to index.html is the shell, and must not be cached for a year.
        response.Headers.CacheControl = relative.StartsWith(ImmutablePrefix, StringComparison.Ordinal)
            ? ImmutableCacheControl
            : RevalidateCacheControl;
        response.Headers.ETag = stored.ETag;

        // Also sent by UsePlatformSecurityHeaders on every response; set here too because a type
        // chosen by extension is only safe if the browser is told not to second-guess it
        // (s3-layout.md).
        response.Headers.XContentTypeOptions = "nosniff";

        if (stored.NotModified)
        {
            // A 304 carries the ETag and Cache-Control a 200 would have (RFC 9110, section 15.4.5).
            response.StatusCode = StatusCodes.Status304NotModified;
            return;
        }

        response.StatusCode = StatusCodes.Status200OK;
        response.ContentType = ContentTypes.TryGetContentType(relative, out string? type) ? type : "application/octet-stream";
        response.ContentLength = stored.Length;

        if (head || body is null)
        {
            // HEAD answers with the headers GET would send, Content-Length included, and no body
            // (RFC 9110, section 9.3.2).
            return;
        }

        await CopyAsync(context, body, clock, app.AppId, release, shell);
    }

    /// <summary>
    /// Copies the stored body to the response one chunk at a time, each read under its own
    /// <see cref="AssetChunkReadDeadline"/> linked with the request's abort token, each write under the
    /// abort token alone (#1586, Q5). A read that fails or runs out its deadline while the request
    /// stands is answered by where the response is: not yet started, as it always is at the first
    /// read, it is cleared and answered 503 <c>store_unavailable</c>; started, the connection is
    /// aborted, so the client sees a body shorter than its <c>Content-Length</c> and caches nothing,
    /// and nothing is rethrown, so the request line keeps the 200 it sent (#1586, Q2; #1760). A read
    /// the request's abort ended propagates, as before: nobody is left to answer.
    /// </summary>
    private async Task CopyAsync(HttpContext context, Stream body, TimeProvider clock, string appId, string release, bool shell)
    {
        HttpResponse response = context.Response;
        byte[] buffer = chunks.Rent(ChunkSize);
        try
        {
            while (true)
            {
                int read;

                // A source per read, disposed before the write, so the time a slow client takes to
                // accept a chunk never counts against the next read.
                using (CancellationTokenSource chunkDeadline = new(AssetChunkReadDeadline, clock))
                using (CancellationTokenSource chunkRead = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, chunkDeadline.Token))
                {
                    try
                    {
                        read = await body.ReadAsync(buffer.AsMemory(0, ChunkSize), chunkRead.Token);
                    }
                    catch (Exception failure) when (!context.RequestAborted.IsCancellationRequested)
                    {
                        string failureType = FailureType(failure, chunkDeadline);
                        if (!response.HasStarted)
                        {
                            // The 200, its Content-Length, its ETag and its year-long Cache-Control were
                            // set but not sent: clear them, so the 503 carries none of them.
                            response.Clear();
                            await StoreUnavailableAsync(context, appId, release, shell, failureType);
                            return;
                        }

                        LogStreamFailed(logger, shell ? RefusedShell : RefusedAsset, appId, release, failureType);
                        context.Abort();
                        return;
                    }
                }

                if (read == 0)
                {
                    return;
                }

                await response.Body.WriteAsync(buffer.AsMemory(0, read), context.RequestAborted);
            }
        }
        finally
        {
            chunks.Return(buffer);
        }
    }

    /// <summary>
    /// What the Warning names as the failure: <c>deadline_exceeded</c> when this endpoint's own
    /// deadline fired, whatever the store threw for it, and otherwise the thrown type's full name, a
    /// store's own <see cref="OperationCanceledException"/> included (#1586, Q6).
    /// </summary>
    private static string FailureType(Exception failure, CancellationTokenSource deadline) =>
        deadline.IsCancellationRequested
            ? DeadlineExceeded
            : failure.GetType().FullName ?? failure.GetType().Name;

    /// <summary>
    /// 404 <c>not_found</c>, never cached. An answer, not a rejection: no rule id, only the code
    /// (#142).
    /// </summary>
    private static Task NotFoundAsync(HttpContext context)
    {
        context.Response.Headers.CacheControl = NoStoreCacheControl;
        return Problems.WriteAsync(context, Problems.NotFound);
    }

    /// <summary>
    /// 500 <c>shell_unavailable</c>, never cached, whether the store answered null or refused (change
    /// request issue-381-object-read-refusal, items 3 and 4). An unreadable shell is a page that does
    /// not load, whatever the cause, and a 404 would pass for an ordinary missing file; answering both
    /// the same keeps one absent shell from answering 404 or 500 depending on the role's permissions.
    /// The Error line says which it was, for the operator the status cannot tell.
    /// </summary>
    private Task ShellUnavailableAsync(HttpContext context, AppDefinition app, bool refused)
    {
        LogShellUnavailable(logger, app.AppId, app.Release, refused ? "refused" : "null");
        context.Response.Headers.CacheControl = NoStoreCacheControl;
        return Problems.WriteAsync(context, Problems.ShellUnavailable);
    }

    /// <summary>
    /// 503 <c>store_unavailable</c>, never cached: the store failed for a reason other than a refusal.
    /// One Warning naming the app and the exception's type. Never the exception itself, whose message
    /// names the key, and never the key, which holds the client's path.
    /// </summary>
    private Task StoreUnavailableAsync(HttpContext context, string appId, string release, bool shell, string failureType)
    {
        LogStoreUnavailable(logger, appId, release, shell ? RefusedShell : RefusedAsset, failureType);
        context.Response.Headers.CacheControl = NoStoreCacheControl;
        return Problems.WriteAsync(context, Problems.StoreUnavailable);
    }

    /// <summary>404 under <c>path.reserved</c>, never cached, read before any key is.</summary>
    private Task RejectReservedAsync(HttpContext context)
    {
        context.Response.Headers.CacheControl = NoStoreCacheControl;
        return RejectAsync(context, RuleIds.PathReserved);
    }

    /// <summary>
    /// "A path with no extension that accepts HTML" (contracts/http-contract.md). A request accepts
    /// HTML when it sends no <c>Accept</c> at all, or a range that matches <c>text/html</c> with a
    /// non-zero quality: <c>text/html</c>, <c>text/*</c> or <c>*/*</c> (RFC 9110, section 12.5.1).
    /// </summary>
    private static bool AcceptsHtml(HttpRequest request)
    {
        if (StringValues.IsNullOrEmpty(request.Headers.Accept))
        {
            return true;
        }

        if (!MediaTypeHeaderValue.TryParseList(request.Headers.Accept, out IList<MediaTypeHeaderValue>? ranges))
        {
            return false;
        }

        // RFC 9110 section 12.5.1: the most specific matching range supplies the quality. A
        // text/html;q=0 exclusion therefore beats a positive text/* or */* (F-06).
        // IsSubsetOf matches type and parameters, ignoring the quality parameter:
        // https://learn.microsoft.com/dotnet/api/microsoft.net.http.headers.mediatypeheadervalue.issubsetof
        int specificity = -1;
        double quality = 0;
        foreach (MediaTypeHeaderValue range in ranges)
        {
            if (!HtmlType.IsSubsetOf(range))
            {
                continue;
            }

            int candidate = range.MatchesAllTypes ? 0 : range.MatchesAllSubTypes ? 1 : 2;
            if (candidate > specificity)
            {
                specificity = candidate;
                quality = range.Quality ?? 1;
            }
            else if (candidate == specificity)
            {
                quality = Math.Max(quality, range.Quality ?? 1);
            }
        }

        return quality > 0;
    }

    /// <summary>
    /// Rejects a path under its rule id: this endpoint's Warning line, then
    /// <see cref="Rejection.EndAsync"/>, which notes the rule on <see cref="IRequestTelemetryFeature"/>
    /// for the request line and <c>security.rejections</c> and writes the id's problem body.
    ///
    /// <para>The Warning line is this endpoint's, and it keeps it: the module never logs (#142, Q9).
    /// The line says which of this endpoint's checks refused the request, at the moment it did, which
    /// the request line cannot: that line carries one rule id for the whole request and is written by
    /// another project. Keeping it is this owner's choice, not a contract matter
    /// (contracts/changes/6.4-request-telemetry-feature.md), and <c>AssetTests</c> asserts on its text
    /// and category.</para>
    ///
    /// <para>Named by the glossary's word, as the request gate's helpers are (GLOSSARY.md ->
    /// Rejection); the log message keeps "refused", which the glossary gives the code's log
    /// messages.</para>
    /// </summary>
    private Task RejectAsync(HttpContext context, string rule)
    {
        LogRejected(logger, rule);
        return Rejection.EndAsync(context, rule);
    }

    // The rule id only (contracts/request-gate.md, Rule ids). The path is not logged: it is the
    // client's text, and the telemetry contract's request line already carries the route.
    [LoggerMessage(EventId = 1001, Level = LogLevel.Warning, Message = "Asset request refused under {Rule}")]
    private static partial void LogRejected(ILogger logger, string rule);

    // The app, its release and the store's answer, null or refused. Not the key, which the release
    // fixes, and not the path, which is the client's text and may be any extensionless fallback.
    [LoggerMessage(EventId = 1002, Level = LogLevel.Error, Message = "The shell of app {AppId} release {Release} is unavailable: the store answered {Answer}")]
    private static partial void LogShellUnavailable(ILogger logger, string appId, string release, string answer);

    // The app, its release, which kind of key, and the failure's type (#907). Not the key or the path,
    // as above, and not the exception's message, which the store's exceptions write the key into.
    [LoggerMessage(EventId = 1003, Level = LogLevel.Warning, Message = "The object store could not be read for the {Kind} of app {AppId} release {Release}: {ExceptionType}")]
    private static partial void LogStoreUnavailable(ILogger logger, string appId, string release, string kind, string exceptionType);

    // The same four fields once the response has started and can no longer say so (#1586, Q2; #1760):
    // never the key, the path or the exception's message, for the reasons above.
    [LoggerMessage(EventId = 1004, Level = LogLevel.Warning, Message = "The object store stream failed mid-response for the {Kind} of app {AppId} release {Release}: {ExceptionType}; aborting the connection.")]
    private static partial void LogStreamFailed(ILogger logger, string kind, string appId, string release, string exceptionType);
}
