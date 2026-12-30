using System.Text;
using System.Text.RegularExpressions;
using Gateway.TestHarness;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// Firefox's own network log for one launch (#2071), read for one thing: the Fetch Metadata of each <c>GET</c> for
/// <c>/bff/chain</c> on the shell's host. Every chain step is reached by a redirect, and Playwright 1.63.0 reports a
/// redirected Firefox request without its <c>Sec-Fetch-*</c> headers.
///
/// <para>Firefox writes it for <c>MOZ_LOG</c> and <c>MOZ_LOG_FILE</c>
/// (https://firefox-source-docs.mozilla.org/xpcom/logging.html); <c>sync</c> flushes each line, so it is complete up to
/// the last response while the browser is still open. It also holds every cookie, authorization code, state and
/// continuation the browser sent. So its directory is the user's alone and outside the evidence directory, nothing but
/// the three values leaves <see cref="ChainRequestsAsync"/>, no failure to read it is described, and
/// <see cref="Delete"/> removes it once Firefox has closed (N-16).</para>
/// </summary>
public sealed partial class FirefoxNetworkLog
{
    /// <summary>The variable that names the home Firefox starts with on the sitting's Mac (#1939); <c>tools/wiz_row.sh</c> removes that directory when the row ends.</summary>
    public const string HomeVariable = "CFFIXED_USER_HOME";

    private const int DeleteAttempts = 5;

    private readonly string shellHost;

    private FirefoxNetworkLog(string directory, string shellHost)
    {
        Location = directory;
        this.shellHost = shellHost;
    }

    /// <summary>The launch's own directory, which holds the log and nothing else.</summary>
    public string Location { get; }

    private string LogFile => Path.Combine(Location, "network");

    /// <summary>
    /// A new directory, mode 700, under <see cref="HomeVariable"/> when it is set and the temporary directory when it is
    /// not. Null when that is inside the evidence directory, and on Windows, which has no such mode: Firefox then starts
    /// with no log and the row is not proved.
    /// </summary>
    public static FirefoxNetworkLog? Create(IReadOnlyDictionary<string, string> environment, string shellHost)
    {
        string root = Path.GetFullPath(environment.GetValueOrDefault(HomeVariable) is { Length: > 0 } home ? home : Path.GetTempPath());
        if (environment.GetValueOrDefault(FragmentsEvidence.Variable) is { Length: > 0 } evidence && IsInside(root, Path.GetFullPath(evidence)))
        {
            return null;
        }

        if (OperatingSystem.IsWindows())
        {
            return null;
        }

        string directory = Path.Combine(root, "spa-firefox-log-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return new FirefoxNetworkLog(directory, shellHost);
    }

    private static bool IsInside(string path, string directory)
    {
        string relative = Path.GetRelativePath(directory, path);
        return relative != ".." && !relative.StartsWith("../", StringComparison.Ordinal) && !Path.IsPathRooted(relative);
    }

    /// <summary>Every variable of <paramref name="environment"/>, since Playwright gives the browser these in place of its own, and the two that turn the log on.</summary>
    public IReadOnlyDictionary<string, string> Environment(IReadOnlyDictionary<string, string> environment) =>
        new Dictionary<string, string>(environment, StringComparer.Ordinal) { ["MOZ_LOG"] = "sync,nsHttp:3", ["MOZ_LOG_FILE"] = LogFile };

    /// <summary>Whether <paramref name="url"/> is a chain step on the shell, whatever its port.</summary>
    public bool IsStep(Uri url) => url.AbsolutePath == FragmentsWorkloads.ChainPath && IsShell(url.Host);

    /// <summary>
    /// The Fetch Metadata of each chain request so far, in order; null when there is no log, or a request in it is not in
    /// the form Firefox 155.0 writes. The parent process makes the requests, and its log is the one with no child's number.
    /// </summary>
    public async Task<IReadOnlyList<ChainStep>?> ChainRequestsAsync(CancellationToken ct)
    {
        List<string> lines = [];
        try
        {
            // Firefox still has it open for writing.
            await using FileStream stream = new(LogFile + ".moz_log", FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using StreamReader reader = new(stream, Encoding.Latin1);
            while (await reader.ReadLineAsync(ct) is { } line)
            {
                lines.Add(line);
            }

            return ChainRequests(lines);
        }
        catch (Exception unread) when (unread is IOException or UnauthorizedAccessException or RegexMatchTimeoutException)
        {
            // Nothing of it goes on: a match that ran out of time carries its input, a line of the log.
            return null;
        }
    }

    /// <summary>
    /// Each <c>[process: thread]</c> prefix is followed separately, since another thread's lines, an
    /// <c>http response [</c> block with its own <c>]</c> among them, can fall inside a request's block.
    /// </summary>
    private List<ChainStep>? ChainRequests(IEnumerable<string> lines)
    {
        List<ChainStep> steps = [];
        Dictionary<string, List<string>> open = new(StringComparer.Ordinal);
        foreach (string line in lines)
        {
            Match entry = Entry().Match(line);
            if (!entry.Success)
            {
                continue;
            }

            string thread = entry.Groups["thread"].Value;
            string text = entry.Groups["text"].Value;
            if (!open.TryGetValue(thread, out List<string>? block))
            {
                if (text == "http request [")
                {
                    open[thread] = [];
                }
            }
            else if (text != "]")
            {
                block.Add(text);
            }
            else
            {
                open.Remove(thread);
                if (!Take(block, steps))
                {
                    return null;
                }
            }
        }

        // A block still open is a request being written now, such as one of the page's own. A chain step's response has
        // come, so its block has ended.
        return open.Values.Any(block => block.Count > 0 && block[0].Contains(FragmentsWorkloads.ChainPath, StringComparison.Ordinal)) ? null : steps;
    }

    /// <summary>Adds the block's step when it is one on the shell; false when the block is not in the form a request has.</summary>
    private bool Take(List<string> block, List<ChainStep> steps)
    {
        if (block.Count == 0 || RequestLine().Match(block[0]) is not { Success: true } request)
        {
            return false;
        }

        if (!IsChain(request))
        {
            return true;
        }

        Dictionary<string, string> headers = new(StringComparer.OrdinalIgnoreCase);
        foreach (string line in block.Skip(1))
        {
            if (string.IsNullOrWhiteSpace(line))
            {
                // Firefox logs the empty line that ends the request's head.
                continue;
            }

            Match header = Header().Match(line);
            if (!header.Success)
            {
                return false;
            }

            string name = header.Groups["name"].Value;
            if (name.ToUpperInvariant() is "HOST" or "SEC-FETCH-SITE" or "SEC-FETCH-MODE" or "SEC-FETCH-DEST" && !headers.TryAdd(name, header.Groups["value"].Value))
            {
                return false;
            }
        }

        if (!headers.TryGetValue("Host", out string? host) || !Uri.TryCreate("http://" + host, UriKind.Absolute, out Uri? at))
        {
            return false;
        }

        if (!IsShell(at.Host))
        {
            return true;
        }

        if (headers.GetValueOrDefault("Sec-Fetch-Site") is not { Length: > 0 } site
            || headers.GetValueOrDefault("Sec-Fetch-Mode") is not { Length: > 0 } mode
            || headers.GetValueOrDefault("Sec-Fetch-Dest") is not { Length: > 0 } dest)
        {
            return false;
        }

        steps.Add(new ChainStep(site, mode, dest));
        return true;
    }

    private bool IsShell(string host) => string.Equals(host, shellHost, StringComparison.OrdinalIgnoreCase);

    private static bool IsChain(Match request) => request.Groups["method"].Value == "GET" && request.Groups["path"].Value == FragmentsWorkloads.ChainPath;

    /// <summary>Removes the directory. Firefox has closed, but a child of it that is still ending can add a file under the removal, so it is tried again.</summary>
    public void Delete()
    {
        for (int attempt = 1; Directory.Exists(Location); attempt++)
        {
            try
            {
                Directory.Delete(Location, recursive: true);
            }
            catch (IOException) when (attempt < DeleteAttempts)
            {
                Thread.Sleep(TimeSpan.FromMilliseconds(100));
            }
        }
    }

    [GeneratedRegex(@"^\[(?<thread>[^\]]+)\]: [A-Z]/nsHttp (?<text>.*)$", RegexOptions.ExplicitCapture, RegexTimeout.Milliseconds)]
    private static partial Regex Entry();

    // The target in origin form, as over TLS, or in absolute form, as for plain HTTP through a proxy; CONNECT names an authority alone.
    [GeneratedRegex(@"^  (?<method>[A-Z]+) (?:https?://[^/?\s]+)?(?<path>[^?\s]*)(?:\?\S*)? HTTP/[0-9.]+$", RegexOptions.ExplicitCapture, RegexTimeout.Milliseconds)]
    private static partial Regex RequestLine();

    [GeneratedRegex(@"^  (?<name>[^:\s]+):(?: (?<value>.*))?$", RegexOptions.ExplicitCapture, RegexTimeout.Milliseconds)]
    private static partial Regex Header();
}
