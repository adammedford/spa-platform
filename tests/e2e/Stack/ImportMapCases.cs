using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Platform.Abstractions;

namespace Gateway.E2ETests.Stack;

/// <summary>
/// One of O5's case pages (#961 O5, F-39): a page next to the shell's <c>index.html</c> holding one import map
/// that maps <see cref="Specifier"/> to <see cref="ImportMapCases.Module"/>, and the <c>script-src</c> source
/// the drive lists for it, none for the wrong-hash case. The HTML standard runs CSP's inline check on an import
/// map (https://html.spec.whatwg.org/multipage/webappapis.html#import-maps), so the specifier resolves only where
/// the source admits the map's text as the parser read it, with CR LF made LF
/// (https://html.spec.whatwg.org/multipage/parsing.html#preprocessing-the-input-stream).
/// </summary>
public sealed record MapCasePage(string Case, string File, string Html, string Specifier, string? Source);

/// <summary>O5's four pages, generated here so that git never normalises the CR LF one.</summary>
public static class ImportMapCases
{
    /// <summary>The module every map names, published beside the pages.</summary>
    public const string Module = "o5-mapped.js";

    public const string ModuleText = "export const mapped = true;\n";

    public static IReadOnlyList<MapCasePage> Pages { get; } = [.. FragmentsObserver.MapCases.Keys.Select(Page)];

    /// <summary>The page's own <c>import()</c> of its specifier: it loads only where the page's map was admitted.</summary>
    public const string ProbeScript = """
        async (specifier) => {
          try { await import(specifier); return { loaded: true }; } catch { return { loaded: false }; }
        }
        """;

    private static MapCasePage Page(string name)
    {
        string specifier = $"o5/{name}";
        bool crlf = name == FragmentsObserver.CrlfWithLfHash;
        string newline = crlf ? "\r\n" : "\n";
        string map = string.Join(newline, "{", $"  \"imports\": {{ \"{specifier}\": \"/{Module}\" }}", "}");
        string html = string.Join(newline,
            "<!doctype html>",
            "<html><head><meta charset=\"utf-8\">",
            $"<title>O5 {name}</title>",
            $"<script type=\"importmap\">{map}</script>",
            "</head><body></body></html>",
            "");
        string? source = name switch
        {
            FragmentsObserver.StrictSha256 => Hash("sha256", SHA256.HashData, map),
            FragmentsObserver.CrlfWithLfHash => Hash("sha256", SHA256.HashData, map.Replace("\r\n", "\n", StringComparison.Ordinal)),
            FragmentsObserver.Sha384 => Hash("sha384", SHA384.HashData, map),
            _ => null,
        };
        return new MapCasePage(name, name + ".html", html, specifier, source);
    }

    private static string Hash(string algorithm, Func<byte[], byte[]> hash, string text) =>
        $"'{algorithm}-{Convert.ToBase64String(hash(Encoding.UTF8.GetBytes(text)))}'";
}

/// <summary>
/// O5's lever (#1411's decision of 2026-11-24, option (a)): a shell release of the seed's site
/// (fixtures/spa/&lt;shell&gt;) with <see cref="ImportMapCases.Pages"/> and their module beside its
/// <c>index.html</c>, published by <c>spactl release publish</c>; the entry written by <c>spactl app add</c> at that
/// release with the cases' sources added to its <c>csp.script-src</c>; and the entry written back at the release
/// and <c>csp</c> the live registry gave it when the row began. The definition is the fixture's with the live
/// entry's fragments, in its order; <c>app add</c> keeps each one's live release.
/// </summary>
public sealed class O5Lever(
    SpactlRun spactl,
    IObjectStore store,
    FragmentsReaders readers,
    string shell,
    JsonObject definition,
    string site,
    string release,
    string config,
    string outputs,
    TimeSpan propagation)
{
    private JsonObject? start;
    private string? startRelease;

    public string Release => release;

    public TimeSpan Propagation => propagation + TimeSpan.FromSeconds(30);

    public TimeSpan Restore => TimeSpan.FromMinutes(5);

    /// <summary>The definitions <c>app add</c> was given, in order, for a test that reads them.</summary>
    public List<string> Written { get; } = [];

    /// <summary>The live entry the row began from: its release, its fragments and its <c>csp</c>.</summary>
    public async Task StartAsync(CancellationToken ct)
    {
        JsonObject entry = await readers.EntryAsync(shell, ct);
        startRelease = entry["release"]?.GetValue<string>()
            ?? throw new InvalidOperationException($"the live entry of {shell} names no release, so O5 has none to write back.");
        string[] live = [.. FragmentsReaders.LiveFragmentsOf(entry).Select(fragment => fragment.FragmentId)];
        JsonObject begun = (JsonObject)definition.DeepClone();
        JsonObject[] fixture = [.. ((begun["fragments"] as JsonArray) ?? []).OfType<JsonObject>()];
        if (live.FirstOrDefault(id => fixture.All(fragment => fragment["fragmentId"]?.GetValue<string>() != id)) is { } unknown)
        {
            throw new InvalidOperationException($"the live entry of {shell} names fragment {unknown}, which the fixture definition has none of: O5 writes the seed's entry back.");
        }

        begun.Remove("fragments");
        if (live.Length > 0)
        {
            begun["fragments"] = new JsonArray([.. live.Select(id => fixture.First(fragment => fragment["fragmentId"]!.GetValue<string>() == id).DeepClone())]);
        }

        begun.Remove("csp");
        if (entry["csp"] is JsonObject csp)
        {
            begun["csp"] = csp.DeepClone();
        }

        start = begun;
    }

    /// <summary><c>spactl release publish</c> of the site with the four pages and their module beside its <c>index.html</c>.</summary>
    public async Task PublishAsync(CancellationToken ct)
    {
        string directory = Directory.CreateTempSubdirectory("spa-e2e-o5-").FullName;
        try
        {
            Copy(site, directory);
            foreach (MapCasePage page in ImportMapCases.Pages)
            {
                await File.WriteAllBytesAsync(Path.Combine(directory, page.File), Encoding.UTF8.GetBytes(page.Html), ct);
            }

            await File.WriteAllTextAsync(Path.Combine(directory, ImportMapCases.Module), ImportMapCases.ModuleText, ct);
            await RunAsync(["release", "publish", shell, directory, release, "--outputs", outputs], $"spactl release publish of {shell} release {release}", ct);
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    /// <summary>The entry at the published release, its <c>script-src</c> the live one with each case's source added.</summary>
    public Task WriteAsync(CancellationToken ct)
    {
        JsonObject written = (JsonObject)Begun().DeepClone();
        JsonObject csp = written["csp"] as JsonObject ?? [];
        written["csp"] = csp;
        JsonArray sources = csp["script-src"] as JsonArray ?? [];
        csp["script-src"] = sources;
        foreach (string source in ImportMapCases.Pages.Select(page => page.Source).OfType<string>())
        {
            if (sources.All(each => each?.GetValue<string>() != source))
            {
                sources.Add(source);
            }
        }

        return AddAsync(written, release, ct);
    }

    /// <summary>The entry written back as the row found it.</summary>
    public Task RestoreAsync(CancellationToken ct) => AddAsync(Begun(), startRelease!, ct);

    private JsonObject Begun() => start ?? throw new InvalidOperationException("O5's lever writes nothing before StartAsync has read the live entry.");

    private async Task AddAsync(JsonObject written, string at, CancellationToken ct)
    {
        string directory = Directory.CreateTempSubdirectory("spa-e2e-o5-").FullName;
        try
        {
            string path = Path.Combine(directory, "definition.json");
            string text = written.ToJsonString();
            await File.WriteAllTextAsync(path, text, ct);
            Written.Add(text);
            await RunAsync(["app", "add", path, "--release", at, "--config", config, "--outputs", outputs], $"spactl app add of {shell} at release {at}", ct);
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    private async Task RunAsync(string[] arguments, string what, CancellationToken ct)
    {
        int? exit = await spactl(arguments, store, ct);
        if (exit != 0)
        {
            throw new InvalidOperationException($"{what} exited {exit?.ToString(CultureInfo.InvariantCulture) ?? "by an exception"}; {SpactlErrors.Where}.");
        }
    }

    private static void Copy(string from, string to)
    {
        foreach (string file in Directory.EnumerateFiles(from, "*", SearchOption.AllDirectories))
        {
            string target = Path.Combine(to, Path.GetRelativePath(from, file));
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(file, target);
        }
    }
}
