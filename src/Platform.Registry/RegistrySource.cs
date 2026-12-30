using System.Collections.Immutable;
using System.Text;
using Microsoft.Extensions.Logging;
using Platform.Abstractions;

namespace Platform.Registry;

/// <summary>
/// The registry source of plan row 2.2: a conditional GET of the registry object, then secret preload,
/// validate, swap, then notify. The document is validated before its secrets are preloaded, because
/// the references come from it; the preload is the I/O half of validation (contracts/README.md,
/// <c>clientSecretRef</c>), and both finish before the swap. <see cref="RegistryPoller"/> calls
/// <see cref="RefreshAsync"/> on a jittered interval; a test calls it directly, one poll at a time.
///
/// <b>Any failure keeps the last good snapshot</b> (GLOSSARY.md, Last known good; threat T16). A
/// document is accepted or rejected whole (ADR-0002), and so is a snapshot whose secrets cannot all be
/// read (contracts/README.md, <c>clientSecretRef</c>; decision D3).
///
/// <b>At a cold start</b> there is nothing to keep, so an app with a secret that cannot be read, its
/// shell's or a fragment's, is left out and reported, and the rest go live (docs/plan/02-contracts.md,
/// Registry document). The source keeps the document it came from and reads the left-out secrets
/// again on each poll while the object is unchanged; an app joins the live snapshot, under the same
/// revision, once its secrets read.
///
/// <b>Nothing is ready until the first valid snapshot</b>: until then <see cref="IRegistry.Current"/>
/// is <see cref="LiveRegistry.NoSnapshot"/>, revision 0.
///
/// <b>Every read is bounded</b> (#1759, decided on #1586 Q1): the object's response, its body and the
/// whole preload each end on a deadline of this source's <see cref="TimeProvider"/>, as a failure that
/// keeps the live snapshot. The deadlines are constants, the same whatever <c>Registry:PollSeconds</c>
/// is, and each one's token source links the poll's token, so a stop ends a poll in flight at once.
/// </summary>
public sealed partial class RegistrySource
{
    /// <summary>
    /// The registry object's response. Above the default S3 client's worst case for two failed
    /// attempts and their backoff, about 9 s (<c>AddPlatformRegistry</c>), so a healthy third attempt
    /// still starts inside it.
    /// </summary>
    internal static readonly TimeSpan ObjectHeaderDeadline = TimeSpan.FromSeconds(10);

    /// <summary>
    /// The registry object's body, once its response has arrived. The SDK's attempt timeout ends with
    /// the response's headers, so the body needs a deadline of its own (#1581).
    /// </summary>
    internal static readonly TimeSpan RegistryBodyDeadline = TimeSpan.FromSeconds(10);

    /// <summary>
    /// The whole preload of a poll. Each parameter has its own 10 s deadline in the Parameter Store
    /// source, four at a time, so a registry with many apps could otherwise hold the poll for minutes.
    /// </summary>
    internal static readonly TimeSpan SecretBatchDeadline = TimeSpan.FromSeconds(30);

    private readonly IObjectStore store;
    private readonly IClientSecretSource secrets;
    private readonly PlatformPolicy policy;
    private readonly LiveRegistry registry;
    private readonly string key;
    private readonly ILogger<RegistrySource> logger;
    private readonly TimeProvider time;
    private readonly int? maxSchemaVersion;
    private readonly RegistryMetrics? metrics;

    // One poll at a time: the state below belongs to the poll in progress.
    private readonly SemaphoreSlim polling = new(1, 1);

    /// <summary>
    /// The ETag of the last document dealt with for good: live in full, or rejected by validation.
    /// Sent as If-None-Match, so an unchanged object costs no body. A document refused only for its
    /// secrets is not settled, so the next poll reads it again.
    /// </summary>
    private string? settledETag;

    /// <summary>The cold-start document that went live without some of its apps, while any are still out.</summary>
    private volatile Partial? partial;

    /// <summary>The apps of a candidate this poll did not apply for its secrets, until the poll ends.</summary>
    private ImmutableArray<AppDefinition> unapplied = [];

    /// <param name="maxSchemaVersion">
    /// The highest <c>schemaVersion</c> this source applies; null, as in production, for every one the
    /// embedded schema accepts (<see cref="RegistrySchemaCeiling"/>).
    /// </param>
    /// <param name="metrics">Where each poll's result is reported; null reports none, as in a test that builds a source directly.</param>
    public RegistrySource(
        IObjectStore store,
        IClientSecretSource secrets,
        PlatformPolicy policy,
        LiveRegistry registry,
        string key,
        ILogger<RegistrySource> logger,
        TimeProvider? time = null,
        int? maxSchemaVersion = null,
        RegistryMetrics? metrics = null)
    {
        ArgumentNullException.ThrowIfNull(store);
        ArgumentNullException.ThrowIfNull(secrets);
        ArgumentNullException.ThrowIfNull(policy);
        ArgumentNullException.ThrowIfNull(registry);
        ArgumentException.ThrowIfNullOrEmpty(key);
        ArgumentNullException.ThrowIfNull(logger);
        this.store = store;
        this.secrets = secrets;
        this.policy = policy;
        this.registry = registry;
        this.key = key;
        this.logger = logger;
        this.time = time ?? TimeProvider.System;
        this.maxSchemaVersion = maxSchemaVersion;
        this.metrics = metrics;
    }

    /// <summary>The appIds left out of the live snapshot at a cold start because their secrets could not be read.</summary>
    public IReadOnlyList<string> LeftOut => partial is { } p ? [.. p.LeftOut.Select(app => app.AppId)] : [];

    /// <summary>One poll. Never throws, except to propagate <paramref name="ct"/>.</summary>
    public async Task<RefreshOutcome> RefreshAsync(CancellationToken ct)
    {
        await polling.WaitAsync(ct);
        try
        {
            RefreshOutcome outcome = await RefreshOnceAsync(ct);
            Report(outcome);
            EndPoll(outcome);
            return outcome;
        }
        finally
        {
            polling.Release();
        }
    }

    /// <summary>
    /// Reports the poll to the registry's metrics (contracts/telemetry.md, Metrics; #1775). A poll
    /// confirms the live snapshot when it applied or matched the document in the store, no app is left
    /// out, and that document is the live one. The last is the settled ETag's to say: after a refusal it
    /// is the refused document's, so the store's not-modified answers are about that document, and an app
    /// a cold start left out can still join the older one that is live.
    /// </summary>
    private void Report(RefreshOutcome outcome)
    {
        if (outcome is RefreshOutcome.Swapped or RefreshOutcome.NotModified
            && partial is null
            && string.Equals(settledETag, registry.Current.ETag, StringComparison.Ordinal))
        {
            metrics?.Confirmed();
        }

        metrics?.PollEnded(outcome);
    }

    private async Task<RefreshOutcome> RefreshOnceAsync(CancellationToken ct)
    {
        RegistrySnapshot live = registry.Current;
        Partial? cold = partial;

        StoredObject? stored;
        using (ReadDeadline deadline = new(ObjectHeaderDeadline, time, ct))
        {
            try
            {
                stored = await store.GetAsync(key, settledETag ?? cold?.ETag, deadline.Token);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                logger.LogWarning(
                    "The registry object {Key} could not be read ({Failure}). Revision {Revision} stays live.",
                    key, RegistryFailure.Describe(ex, ct, deadline.Token), live.Revision);
                return RefreshOutcome.Failed;
            }
        }

        if (stored is null)
        {
            logger.LogWarning("The registry object {Key} does not exist. Revision {Revision} stays live.", key, live.Revision);
            return RefreshOutcome.Missing;
        }

        if (stored.NotModified)
        {
            return cold is null ? RefreshOutcome.NotModified : await RetryLeftOutAsync(cold, ct);
        }

        string document;
        using (ReadDeadline deadline = new(RegistryBodyDeadline, time, ct))
        {
            try
            {
                using Stream body = stored.Body ?? throw new InvalidDataException("The store returned no body.");
                document = await ReadDocumentAsync(body, deadline.Token);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                logger.LogWarning(
                    "The registry object {Key} ({ETag}) could not be read to the end ({Failure}). Revision {Revision} stays live.",
                    key, stored.ETag, RegistryFailure.Describe(ex, ct, deadline.Token), live.Revision);
                return RefreshOutcome.Failed;
            }
        }

        RegistryValidation validation = RegistryValidator.Validate(
            document, policy, ReferenceEquals(live, LiveRegistry.NoSnapshot) ? null : live.Revision, maxSchemaVersion);
        if (!validation.IsValid)
        {
            foreach (RegistryIssue error in validation.Errors)
            {
                logger.LogError("Registry document {ETag} has an error: {Issue}", stored.ETag, error);
            }

            logger.LogError(
                "Registry document {ETag} is rejected with {Count} error(s). Revision {Revision} stays live.",
                stored.ETag, validation.Errors.Length, live.Revision);
            settledETag = stored.ETag;
            return RefreshOutcome.Rejected;
        }

        foreach (RegistryIssue warning in validation.Warnings)
        {
            logger.LogWarning("Registry revision {Revision} has a warning: {Issue}", validation.Revision, warning);
        }

        if (!await TryPreloadAsync(validation.Apps, validation.Revision, ct))
        {
            return RefreshOutcome.Failed;
        }

        (ImmutableArray<AppDefinition> kept, ImmutableArray<AppDefinition> leftOut) = Partition(validation.Apps, validation.Revision);
        bool coldStart = ReferenceEquals(live, LiveRegistry.NoSnapshot);
        if (!leftOut.IsEmpty && (!coldStart || kept.IsEmpty))
        {
            // With a live snapshot the document is rejected whole: one that cannot read a secret never
            // replaces one that works (D3). At a cold start with no app readable there is nothing worth
            // serving, and staying not ready keeps the load balancer on the tasks that still work
            // (decided by implementer). Not settled either way, so the next poll reads it again.
            logger.LogError(
                "Registry revision {Candidate} is not applied: {Count} app(s) have a client secret that could not be read. Revision {Revision} stays live.",
                validation.Revision, leftOut.Length, live.Revision);
            unapplied = validation.Apps;
            return RefreshOutcome.SecretsUnreadable;
        }

        Swap(validation, kept, stored.ETag);
        if (leftOut.IsEmpty)
        {
            partial = null;
            settledETag = stored.ETag;
        }
        else
        {
            partial = new Partial(validation, stored.ETag, leftOut);
            settledETag = null;
            logger.LogError(
                "Registry revision {Revision} went live without {Count} app(s) whose client secrets could not be read: {AppIds}.",
                validation.Revision, leftOut.Length, string.Join(", ", leftOut.Select(app => app.AppId)));
        }

        return RefreshOutcome.Swapped;
    }

    /// <summary>The object is unchanged and some of its apps are out: read their secrets again.</summary>
    private async Task<RefreshOutcome> RetryLeftOutAsync(Partial cold, CancellationToken ct)
    {
        if (!await TryPreloadAsync(cold.LeftOut, cold.Validation.Revision, ct))
        {
            return RefreshOutcome.Failed;
        }

        (ImmutableArray<AppDefinition> joined, ImmutableArray<AppDefinition> stillOut) = Partition(cold.LeftOut, cold.Validation.Revision);
        if (joined.IsEmpty)
        {
            return RefreshOutcome.NotModified;
        }

        HashSet<string> excluded = [.. stillOut.Select(app => app.AppId)];
        Swap(cold.Validation, [.. cold.Validation.Apps.Where(app => !excluded.Contains(app.AppId))], cold.ETag);
        logger.LogInformation(
            "App(s) {AppIds} joined registry revision {Revision}: their client secrets can now be read.",
            string.Join(", ", joined.Select(app => app.AppId)), cold.Validation.Revision);

        if (stillOut.IsEmpty)
        {
            partial = null;
            settledETag ??= cold.ETag;
        }
        else
        {
            partial = cold with { LeftOut = stillOut };
        }

        return RefreshOutcome.Swapped;
    }

    /// <summary>
    /// Tells the secret source the poll has ended, whatever its outcome, so references nothing needs
    /// any more start their retirement grace and failures nothing reports any more are forgotten
    /// (#1759, decided on #1583 Q1 to Q5 and #1605 C6). After <see cref="Partition"/>, which must still
    /// see this poll's failures. The active set: every reference the live snapshot names (each read
    /// once and never again while it is named for the same client, F-46's control, #1981); those of the
    /// apps a cold start left out, while any are; and the unapplied candidate's only when this poll ended
    /// <see cref="RefreshOutcome.SecretsUnreadable"/>, so its readable references are not read again
    /// on each poll until a later poll swaps, rejects, fails or finds the document missing. What it
    /// read again for a replaced client is kept for as long.
    /// </summary>
    private void EndPoll(RefreshOutcome outcome)
    {
        ImmutableArray<AppDefinition> candidate = unapplied;
        unapplied = [];
        if (outcome != RefreshOutcome.SecretsUnreadable)
        {
            (secrets as ICandidateSecrets)?.Discard();
        }

        if (secrets is not ISecretRetirement retirement)
        {
            return;
        }

        HashSet<string> leftOut = new(partial?.LeftOut.SelectMany(SecretRefs) ?? [], StringComparer.Ordinal);
        HashSet<string> active = new(registry.Current.ByAppId.Values.SelectMany(SecretRefs), StringComparer.Ordinal);
        active.UnionWith(leftOut);
        if (outcome == RefreshOutcome.SecretsUnreadable)
        {
            active.UnionWith(candidate.SelectMany(SecretRefs));
        }

        retirement.PollEnded(active, leftOut);
    }

    private async Task<bool> TryPreloadAsync(IEnumerable<AppDefinition> apps, long revision, CancellationToken ct)
    {
        using ReadDeadline deadline = new(SecretBatchDeadline, time, ct);
        try
        {
            // IClientSecretSource: every reference before the swap, because Get never does I/O. A
            // fragment's code exchange reads its own client's secret, so its reference is preloaded
            // beside its shell's (#1538).
            await (secrets is ICandidateSecrets candidate
                ? candidate.PreloadAsync(ClientsByRef(apps), deadline.Token)
                : secrets.PreloadAsync(apps.SelectMany(SecretRefs).Distinct(StringComparer.Ordinal), deadline.Token));
            return true;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            // The interface promises one unreadable reference never fails the batch, so this is the
            // source itself failing. Its message can name a parameter ARN or an endpoint, so only the
            // bounded token is logged (#1759).
            logger.LogError(
                "Client secrets for registry revision {Candidate} could not be preloaded ({Failure}). Revision {Revision} stays live.",
                revision, RegistryFailure.Describe(ex, ct, deadline.Token), registry.Current.Revision);
            return false;
        }
    }

    /// <summary>
    /// Splits apps into those whose every secret reads, its shell's and each fragment's, and those with
    /// one that does not, and reports each unreadable reference by appId, fragmentId and reference
    /// (#1538: a fragment's secret is held to the shell's rule). The value read is discarded here:
    /// options setup reads it again from memory (task 3.2).
    /// </summary>
    private (ImmutableArray<AppDefinition> Readable, ImmutableArray<AppDefinition> Unreadable) Partition(
        IEnumerable<AppDefinition> apps, long revision)
    {
        ImmutableArray<AppDefinition>.Builder readable = ImmutableArray.CreateBuilder<AppDefinition>();
        ImmutableArray<AppDefinition>.Builder unreadable = ImmutableArray.CreateBuilder<AppDefinition>();
        foreach (AppDefinition app in apps)
        {
            // Every reference is tried, so each unreadable one is reported, not only the first.
            bool reads = true;
            foreach ((string? fragmentId, OAuthDefinition client) in ClientsOf(app))
            {
                string secretRef = client.ClientSecretRef;
                try
                {
                    if (secrets is ICandidateSecrets candidate)
                    {
                        candidate.EnsureReadable(secretRef);
                    }
                    else
                    {
                        _ = secrets.Get(secretRef);
                    }
                }
                catch (Exception ex)
                {
                    // IClientSecretSource.Get: the message never carries a value (task 2.5, N-16).
                    reads = false;
                    if (fragmentId is null)
                    {
                        LogAppUnreadable(logger, app.AppId, revision, secretRef, ex.Message, secretRef);
                    }
                    else
                    {
                        LogFragmentUnreadable(logger, app.AppId, revision, fragmentId, secretRef, ex.Message);
                    }
                }
            }

            (reads ? readable : unreadable).Add(app);
        }

        return (readable.ToImmutable(), unreadable.ToImmutable());
    }

    // Reference and not SecretRef in both messages, as in the secret source's own Warning,
    // ParameterStoreClientSecretSource.LogUnreadable (#2029). SecretRef stays in the app line's state,
    // where F-52 finds it; nothing reads it on the fragment's.
#pragma warning disable SYSLIB1015 // #2029: SecretRef is left out of the message on purpose; F-52 reads it from the state.
    [LoggerMessage(Level = LogLevel.Warning,
        Message = "App {AppId} in registry revision {Revision}: client secret {Reference} could not be read. {Reason}")]
    private static partial void LogAppUnreadable(
        ILogger logger, string appId, long revision, string reference, string reason, string SecretRef);
#pragma warning restore SYSLIB1015

    [LoggerMessage(Level = LogLevel.Warning,
        Message = "App {AppId} in registry revision {Revision}: fragment {FragmentId}'s client secret {Reference} could not be read. {Reason}")]
    private static partial void LogFragmentUnreadable(
        ILogger logger, string appId, long revision, string fragmentId, string reference, string reason);

    /// <summary>
    /// Reads the registry document's body as UTF-8, under the read deadline the caller links, the one
    /// place the poll reads that body.
    /// </summary>
    private static async Task<string> ReadDocumentAsync(Stream body, CancellationToken ct)
    {
        using StreamReader reader = new(body, Encoding.UTF8);
        return await reader.ReadToEndAsync(ct);
    }

    private void Swap(RegistryValidation validation, ImmutableArray<AppDefinition> apps, string etag)
    {
        RegistrySnapshot next = (validation with { Apps = apps }).ToSnapshot(etag);
        (secrets as ICandidateSecrets)?.Apply();
        registry.Swap(next);
        logger.LogInformation(
            "Registry revision {Revision} ({ETag}) is live with {Count} app(s).", next.Revision, etag, next.ByAppId.Count);
    }

    /// <summary>Every client an entry needs the secret of: its shell's, then each fragment's in document order.</summary>
    private static IEnumerable<(string? FragmentId, OAuthDefinition Client)> ClientsOf(AppDefinition app) =>
        app.Fragments.Select(fragment => ((string?)fragment.FragmentId, fragment.OAuth)).Prepend((null, app.OAuth));

    private static IEnumerable<string> SecretRefs(AppDefinition app) => ClientsOf(app).Select(named => named.Client.ClientSecretRef);

    /// <summary>Each reference and the clients that name it: nothing in the schema stops two from naming one.</summary>
    private static Dictionary<string, HashSet<SecretClient>> ClientsByRef(IEnumerable<AppDefinition> apps) =>
        apps.SelectMany(ClientsOf)
            .GroupBy(named => named.Client.ClientSecretRef, StringComparer.Ordinal)
            .ToDictionary(
                named => named.Key,
                named => named.Select(n => new SecretClient(n.Client.Issuer, n.Client.ClientId)).ToHashSet(),
                StringComparer.Ordinal);

    private sealed record Partial(RegistryValidation Validation, string ETag, ImmutableArray<AppDefinition> LeftOut);
}
