using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using Amazon;
using Amazon.Runtime;
using Amazon.S3;
using Platform.Abstractions;
using Platform.Registry;
using Spactl;

namespace Gateway.E2ETests.Stack;

/// <summary>spactl run in this process over the store the caller gives it, answering its exit; a run that throws past spactl's own handlers answers null.</summary>
public delegate Task<int?> SpactlRun(IReadOnlyList<string> arguments, IObjectStore store, CancellationToken ct);

/// <summary>A <see cref="SpactlRun"/> as it is before its error text is kept: spactl writes that text to <paramref name="error"/>.</summary>
public delegate Task<int?> SpactlCommand(IReadOnlyList<string> arguments, IObjectStore store, TextWriter error, CancellationToken ct);

/// <summary>How F-T5 reaches the bucket: a spactl run whose errors <paramref name="errors"/> keeps, and the store it runs over, whose refusals <paramref name="statuses"/> sees.</summary>
public delegate (SpactlRun Spactl, IObjectStore Store) PublishRaceBucket(Cell cell, S3Statuses statuses, SpactlErrors errors);

/// <summary>
/// spactl's own errors, kept in <see cref="FileName"/> in the evidence directory (#1935): one entry for each run that
/// exits other than 0 or throws, with the UTC time, the command's first two words, how it ended and the screened text
/// (<see cref="FragmentsEvidence.Screened"/>). An AWS message may name an ARN or an account, which the screen leaves
/// in, so the text goes to that private file alone, and a lever's failure points to it (<see cref="Where"/>). F-T5's
/// loser exits non-zero by design, so its entry is no fault.
/// </summary>
public sealed class SpactlErrors(FragmentsEvidence evidence, TextWriter output)
{
    public const string FileName = "spactl-errors.txt";

    /// <summary>What a lever's failure says of spactl's own error.</summary>
    public const string Where = "spactl's error is in " + FileName;

    public Task ExitedAsync(IReadOnlyList<string> arguments, int exit, string error) =>
        KeepAsync(arguments, $"exited {exit.ToString(CultureInfo.InvariantCulture)}", error);

    /// <summary>A run that threw past spactl's handlers: its type and message in the file, its type alone on the output, since a row's output is its verdict.</summary>
    public async Task StoppedAsync(IReadOnlyList<string> arguments, Exception stopped)
    {
        ArgumentNullException.ThrowIfNull(stopped);
        string ended = $"stopped with {stopped.GetType().Name}";
        await output.WriteLineAsync($"spactl {Command(arguments)} {ended}");
        await KeepAsync(arguments, ended, stopped.Message);
    }

    /// <summary>The first two words: every later argument may name a path, a bucket or a release.</summary>
    private static string Command(IReadOnlyList<string> arguments) => string.Join(' ', arguments.Take(2));

    /// <summary>Never throws: a failed append must change neither the run's exit nor the drive. It is not cancelled with the row, whose error it is.</summary>
    private async Task KeepAsync(IReadOnlyList<string> arguments, string ended, string text)
    {
        try
        {
            await evidence.AppendAsync(
                FileName,
                $"{DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture)} spactl {Command(arguments)} {ended}\n{FragmentsEvidence.Screened(text).TrimEnd()}\n\n",
                CancellationToken.None);
        }
        catch (Exception unkept)
        {
            await output.WriteLineAsync($"spactl's error was not kept in {FileName}: {unkept.GetType().Name}");
        }
    }
}

/// <summary>
/// F-T5's drive (#1005 F-T5; #961's traces comment, F-T2 against the cell's bucket). It signs in to the
/// shell first, since the gateway serves the winner's URL to a session alone (#1937); a sign-in that does
/// not end signed in stops it before anything is published. Then two
/// <c>spactl fragment publish</c> runs of one <c>assets/</c> key, in this process, each holding its claim
/// write at a barrier (<see cref="ClaimHold"/>) until both have reached it, then racing S3's
/// <c>If-None-Match: *</c>. A loser's refusal is the status S3 answered its claim with, read off the
/// HTTP response (<see cref="S3Statuses"/>), never inferred from spactl's exit. With different bytes the
/// winner's release is activated for the fragment, its URL read through the tunnel on that session, and the fragment's
/// earlier release activated again under a bound of its own (#1411's decision of 2026-11-24 on the cell's
/// levers); with the same bytes both runs must complete.
/// </summary>
public sealed class PublishRaceDrive(PublishRaceSetup setup)
{
    public static readonly IReadOnlyList<string> Variants = ["different", "same"];

    /// <summary>How long a run waits at the barrier for the other before it stops.</summary>
    public static readonly TimeSpan Barrier = TimeSpan.FromSeconds(60);

    /// <summary>How long the restore of the fragment's earlier release may take, whatever the row's token says.</summary>
    public static readonly TimeSpan Restore = TimeSpan.FromMinutes(5);

    /// <summary>How often the winner's URL is read until it answers, up to the cell's registry propagation and a margin.</summary>
    public static readonly TimeSpan ServedPoll = TimeSpan.FromSeconds(5);

    /// <summary>The sign-in's step, by name.</summary>
    public const string SignInStep = "f-t5-sign-in";

    public async Task<(PublishRaceRecord Record, IReadOnlyList<Step> Steps)> RunAsync(string appId, LiveFragment fragment, string stamp, CancellationToken ct)
    {
        (Step signIn, SessionCookies? cookies) = await setup.SignIn(SignInStep, ct);
        if (cookies is null)
        {
            throw new InvalidOperationException(
                $"F-T5's sign-in to {appId} ({SignInStep}) did not end signed in ({signIn.ConnectionError ?? "no session"}): the winner's URL needs a session, so nothing was published.");
        }

        List<PublishRaceDrive.Variant> variants = [];
        foreach (string variant in Variants)
        {
            variants.Add(await PublishAsync(appId, fragment, stamp, variant, ct));
        }

        PublishRaceDrive.Variant different = variants[0];
        PublishRun[] completed = [.. different.Race.Runs.Where(run => run.Completed == true)];
        if (completed.Length != 1)
        {
            return (new PublishRaceRecord([.. variants.Select(each => each.Race)]), [signIn]);
        }

        int won = Array.IndexOf([.. different.Race.Runs], completed[0]);
        string winner = different.Releases[won];
        string loser = different.Releases[1 - won];
        string? storedSha = await Sha256Async(setup.Store, Namespace(appId, fragment.FragmentId) + $"releases/{winner}/{different.File}", ct);

        // #1005 F-T5: "the loser has no object for the key". The record holds one stored digest, so a loser's object
        // is recorded in its place, and the observer fails a key holding bytes other than the winner's.
        if (await Sha256Async(setup.Store, Namespace(appId, fragment.FragmentId) + $"releases/{loser}/{different.File}", ct) is { } loserSha)
        {
            storedSha = loserSha;
        }

        Served served = await ServeWinnerAsync(appId, fragment, winner, different.File, cookies, ct);
        variants[0] = different with
        {
            Race = different.Race with { StoredSha256 = storedSha, ServedSha256 = served.Sha256, LastStatus = served.LastStatus, ActivationFailed = served.ActivationFailed },
        };
        return (new PublishRaceRecord([.. variants.Select(each => each.Race)]), [signIn]);
    }

    private sealed record Variant(PublishRace Race, string File, string[] Releases);

    private async Task<PublishRaceDrive.Variant> PublishAsync(string appId, LiveFragment fragment, string stamp, string variant, CancellationToken ct)
    {
        string file = $"assets/race-{stamp}-{variant}.js";
        byte[][] bytes = variant == "same"
            ? [Module(stamp, variant, "a"), Module(stamp, variant, "a")]
            : [Module(stamp, variant, "a"), Module(stamp, variant, "b")];
        string[] releases = [$"race-{stamp}-{variant}-a", $"race-{stamp}-{variant}-b"];
        string root = Directory.CreateTempSubdirectory("spa-e2e-race-").FullName;
        try
        {
            ClaimHold hold = new(setup.Store, Namespace(appId, fragment.FragmentId) + "claims/" + file, 2, setup.Barrier);
            string[] directories = [.. bytes.Select((body, i) => Release(root, releases[i], fragment.Entry, file, body))];
            int?[] exits = await Task.WhenAll(Enumerable.Range(0, 2).Select(i => setup.Statuses.WithinAsync(releases[i], () => setup.Spactl(
                ["fragment", "publish", appId, fragment.FragmentId, directories[i], releases[i], "--entry", fragment.Entry, "--outputs", setup.OutputsPath], hold, ct))));
            string claim = hold.ClaimKey;
            PublishRun[] runs = [.. exits.Select((exit, i) => new PublishRun(
                exit is null ? null : exit == 0,
                exit is 0 or null ? null : setup.Statuses.RefusalOf(claim, releases[i]),
                Convert.ToHexStringLower(SHA256.HashData(bytes[i]))))];
            return new PublishRaceDrive.Variant(new PublishRace(variant, runs, null, null), file, releases);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    /// <summary>What the winner's URL gave: its bytes' digest once it answered 200, the last status it answered, or the activation that failed before any read.</summary>
    private sealed record Served(string? Sha256, int? LastStatus, FailedActivation? ActivationFailed);

    /// <summary>The winner activated for the fragment, its URL read until it answers, and the earlier release activated again.</summary>
    private Task<Served> ServeWinnerAsync(string appId, LiveFragment fragment, string winner, string file, SessionCookies cookies, CancellationToken ct) =>
        Restoring.RunAsync(
            async () =>
            {
                int? activated = await setup.Spactl(Activate(appId, fragment.FragmentId, winner), setup.Store, ct);
                if (activated != 0)
                {
                    return new Served(null, null, new FailedActivation(activated));
                }

                DateTimeOffset until = setup.Clock.GetUtcNow() + setup.Propagation + TimeSpan.FromSeconds(30);
                Uri url = setup.Shell.Url($"/fragments/{fragment.FragmentId}/{file}");
                while (true)
                {
                    (int status, byte[] body) = await setup.Read(url, cookies, ct);
                    if (status == 200)
                    {
                        return new Served(Convert.ToHexStringLower(SHA256.HashData(body)), status, null);
                    }

                    if (setup.Clock.GetUtcNow() >= until)
                    {
                        return new Served(null, status, null);
                    }

                    await setup.Delay(ServedPoll, ct);
                }
            },
            async bound =>
            {
                int? restored = await setup.Spactl(Activate(appId, fragment.FragmentId, fragment.Release), setup.Store, bound);
                if (restored != 0)
                {
                    throw new InvalidOperationException(
                        $"the restore of {appId}/{fragment.FragmentId} by spactl fragment activate to release {fragment.Release} exited {restored?.ToString(CultureInfo.InvariantCulture) ?? "by an exception"}: activate it by hand before the next row; {SpactlErrors.Where}.");
                }
            },
            Restore);

    private string[] Activate(string appId, string fragmentId, string release) =>
        ["fragment", "activate", appId, fragmentId, release, "--config", setup.PlatformConfig, "--outputs", setup.OutputsPath];

    /// <summary>A module no other run publishes: the stamp, the variant and the side.</summary>
    private static byte[] Module(string stamp, string variant, string side) =>
        Encoding.UTF8.GetBytes($"export const race = \"{stamp}-{variant}-{side}\";\n");

    /// <summary>A minimal fragment release: the entry, re-exporting nothing, and the racing asset.</summary>
    private static string Release(string root, string release, string entry, string file, byte[] body)
    {
        string directory = Path.Combine(root, release);
        Directory.CreateDirectory(Path.Combine(directory, "assets"));
        File.WriteAllText(Path.Combine(directory, entry), "export {};\n");
        File.WriteAllBytes(Path.Combine(directory, file), body);
        return directory;
    }

    /// <summary>contracts/s3-layout.md: one fragment's namespace, under its shell's.</summary>
    public static string Namespace(string appId, string fragmentId) => $"apps/{appId}/fragments/{fragmentId}/";

    private static async Task<string?> Sha256Async(IObjectStore store, string key, CancellationToken ct)
    {
        StoredObject? stored = await store.GetAsync(key, ifNoneMatch: null, ct);
        if (stored?.Body is not { } body)
        {
            return null;
        }

        await using (body)
        {
            return Convert.ToHexStringLower(await SHA256.HashDataAsync(body, ct));
        }
    }
}

/// <summary>What F-T5 drives through: spactl in this process, the cell's bucket, S3's statuses, a sign-in to the shell, its host through the tunnel, and the cell's names.</summary>
public sealed record PublishRaceSetup(
    SpactlRun Spactl,
    IObjectStore Store,
    S3Statuses Statuses,
    HarnessAppUrl Shell,
    Func<string, CancellationToken, Task<(Step Step, SessionCookies? Cookies)>> SignIn,
    Func<Uri, SessionCookies, CancellationToken, Task<(int Status, byte[] Body)>> Read,
    string OutputsPath,
    string PlatformConfig,
    TimeSpan Propagation)
{
    public Func<TimeSpan, CancellationToken, Task> Delay { get; init; } = Task.Delay;

    /// <summary>What the polls of the winner's URL are timed by.</summary>
    public TimeProvider Clock { get; init; } = TimeProvider.System;

    /// <summary>How long a run waits at the claim for its rival: <see cref="PublishRaceDrive.Barrier"/>, shorter in a test.</summary>
    public TimeSpan Barrier { get; init; } = PublishRaceDrive.Barrier;

    /// <summary>The live path: spactl's own environment with its store replaced, over an S3 client whose responses <paramref name="statuses"/> sees, its errors kept by <paramref name="errors"/>.</summary>
    public static (SpactlRun Spactl, IObjectStore Store) Live(Cell cell, S3Statuses statuses, SpactlErrors errors)
    {
        AmazonS3Client client = new(Config(cell.Region, statuses));
        return (InProcess(errors), new S3ObjectStore(client, cell.Bucket));
    }

    /// <summary>The S3 client's configuration: the cell's Region, and its HTTP clients from <paramref name="statuses"/>, which is how a refusal's status is seen.</summary>
    public static AmazonS3Config Config(string region, S3Statuses statuses) =>
        new() { RegionEndpoint = RegionEndpoint.GetBySystemName(region), HttpClientFactory = statuses };

    /// <summary>
    /// <paramref name="run"/>, answering null when it throws past spactl's own handlers, as a run stopped at the
    /// barrier (<see cref="ClaimHold"/>'s <see cref="TimeoutException"/>) does: the drive records such a run's
    /// outcome as unknown, never as completed. <paramref name="errors"/> keeps the exception.
    /// </summary>
    public static SpactlRun Stopping(SpactlRun run, SpactlErrors errors) => async (arguments, store, ct) =>
    {
        try
        {
            return await run(arguments, store, ct);
        }
        catch (Exception stopped) when (stopped is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            await errors.StoppedAsync(arguments, stopped);
            return null;
        }
    };

    /// <summary><paramref name="command"/> with the error text of each exit other than 0 kept by <paramref name="errors"/>; the exit is answered as it came.</summary>
    public static SpactlRun Keeping(SpactlCommand command, SpactlErrors errors) => async (arguments, store, ct) =>
    {
        await using StringWriter error = new(CultureInfo.InvariantCulture);
        int? exit = await command(arguments, store, error, ct);
        if (exit is { } refused and not 0)
        {
            await errors.ExitedAsync(arguments, refused, error.ToString());
        }

        return exit;
    };

    /// <summary>spactl itself in this process, as <see cref="Live"/> runs it, over whatever store the caller gives.</summary>
    public static SpactlRun InProcess(SpactlErrors errors) => Stopping(Keeping(SpactlAsync, errors), errors);

    /// <summary>
    /// <see cref="SpactlApp.RunAsync"/> over the given store, with spactl's own history and HTTP handler. Its
    /// standard output is dropped: it names keys and releases only, but a row's output is its verdict.
    /// </summary>
    private static async Task<int?> SpactlAsync(IReadOnlyList<string> arguments, IObjectStore store, TextWriter error, CancellationToken ct)
    {
        SpactlEnvironment live = SpactlEnvironment.Live();
        return await SpactlApp.RunAsync(arguments, new SpactlEnvironment
        {
            Store = _ => store,
            History = live.History,
            Http = live.Http,
            Out = TextWriter.Null,
            Error = error,
        }, ct);
    }
}

/// <summary>An app's origin, for the one URL F-T5 reads.</summary>
public sealed record HarnessAppUrl(Uri Origin)
{
    public Uri Url(string path) => new(Origin, path);
}

/// <summary>
/// Holds the claim write of one key until <see cref="Parties"/> publishes have reached it, then lets them
/// race: F-T2's barrier before the claim. Every other call goes straight to the store. A run that waits
/// past the barrier's bound stops with <see cref="TimeoutException"/>.
/// </summary>
public sealed class ClaimHold(IObjectStore inner, string claimKey, int parties, TimeSpan wait) : IObjectStore
{
    private readonly TaskCompletionSource all = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int arrived;

    public string ClaimKey => claimKey;

    public int Parties => parties;

    public int Arrived => Volatile.Read(ref arrived);

    public Task<StoredObject?> GetAsync(string key, string? ifNoneMatch, CancellationToken ct) => inner.GetAsync(key, ifNoneMatch, ct);

    public async Task<bool> PutAsync(string key, Stream body, string? ifMatch, CancellationToken ct)
    {
        if (key == claimKey)
        {
            if (Interlocked.Increment(ref arrived) >= parties)
            {
                all.TrySetResult();
            }

            await all.Task.WaitAsync(wait, ct);
        }

        return await inner.PutAsync(key, body, ifMatch, ct);
    }
}

/// <summary>
/// The status S3 answered each <c>PUT</c> with, seen at the SDK's HTTP client
/// (<see cref="ClientConfig.HttpClientFactory"/>): S3 declines a conditional write with 412 when the
/// condition fails and 409 <c>ConditionalRequestConflict</c> when another conditional write to the key is
/// in flight (https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html), and
/// <see cref="S3ObjectStore"/> turns both into false, so only the response says which.
/// </summary>
public sealed class S3Statuses : HttpClientFactory
{
    private readonly ConcurrentQueue<(string Key, string? Run, int Status)> puts = new();
    private readonly AsyncLocal<string?> run = new();
    private readonly Func<HttpMessageHandler> inner;

    public S3Statuses()
        : this(() => new SocketsHttpHandler())
    {
    }

    public S3Statuses(Func<HttpMessageHandler> inner) => this.inner = inner;

    public override HttpClient CreateHttpClient(IClientConfig clientConfig) => new(new Tap(this, inner()));

    /// <summary>
    /// Runs <paramref name="action"/> as <paramref name="name"/>'s: every PUT its flow sends is recorded under
    /// that name, since the SDK's handler runs on the caller's async flow.
    /// </summary>
    public async Task<T> WithinAsync<T>(string name, Func<Task<T>> action)
    {
        run.Value = name;
        try
        {
            return await action();
        }
        finally
        {
            run.Value = null;
        }
    }

    /// <summary>The refusal S3 answered <paramref name="name"/>'s PUT of the claim key with, 412 or 409; null when no such answer was seen.</summary>
    public int? RefusalOf(string claimKey, string name) =>
        puts.LastOrDefault(put => put.Key == claimKey && put.Run == name
            && put.Status is (int)HttpStatusCode.PreconditionFailed or (int)HttpStatusCode.Conflict) is { Key: not null } seen
            ? seen.Status
            : null;

    /// <summary>Records one PUT: its key, the run whose flow sent it, and S3's status.</summary>
    public void Saw(string key, int status) => puts.Enqueue((key, run.Value, status));

    private sealed class Tap(S3Statuses statuses, HttpMessageHandler inner) : DelegatingHandler(inner)
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            HttpResponseMessage response = await base.SendAsync(request, cancellationToken);
            if (request.Method == HttpMethod.Put && request.RequestUri is { } uri)
            {
                statuses.Saw(Key(uri), (int)response.StatusCode);
            }

            return response;
        }

        /// <summary>The object key: the path after the bucket in path style, the whole path in virtual-hosted style (the SDK's default).</summary>
        private static string Key(Uri uri)
        {
            string path = Uri.UnescapeDataString(uri.AbsolutePath).TrimStart('/');
            int apps = path.IndexOf("apps/", StringComparison.Ordinal);
            return apps > 0 ? path[apps..] : path;
        }
    }
}
