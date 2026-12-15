using System.Diagnostics;
using System.Globalization;

namespace Gateway.TestHarness;

/// <summary>
/// The run-wide never-logged sweep (N-16; #1696): every gateway test harness enrols itself in
/// <see cref="Default"/> when its start succeeds, so no test opts in, and a suite's end-of-run fixture
/// asks it for a <see cref="Verdict"/> after the last test. A suite adds the canaries it plants itself
/// with <see cref="Plant"/>; it never builds the list of what the harness minted or saw issued.
///
/// <para>The search keeps the cross product (#1696 Q6): every value of every enrolled source, and every
/// planted canary, against every line of every enrolled source. It is ordinal and case-sensitive.</para>
///
/// <para>The public constructor is for the harness's own tests: a guard case that enrols a source with
/// no line enrols it in a fresh sweep, so it cannot fail the run's verdict.</para>
/// </summary>
public sealed class RunSweep
{
    /// <summary>
    /// The shortest value searched for (#1696 Q5). A shorter one matches lines by coincidence: refused
    /// and counted when recorded, and refused with an exception when a test passes it, since the test
    /// asked for a search that would not happen. Two measurements bound it. From above: the shortest
    /// recorded kind measured, the provider's authorization codes, is 37 characters. From below: the
    /// shortest canary a converted test passes, the asset read-refusal check's path, is 16. Raising the
    /// floor means lengthening that canary first.
    /// </summary>
    public const int Floor = 16;

    /// <summary>The process-wide sweep every harness enrols in when its start succeeds.</summary>
    public static RunSweep Default { get; } = new();

    private readonly Lock gate = new();
    private readonly List<ISweepSource> sources = [];
    private readonly List<Canary> planted = [];

    /// <summary>
    /// Enrols one harness. <see cref="GatewayHarness.StartAsync"/> enrols every harness it starts in
    /// <see cref="Default"/>, so a test calls this only on a sweep of its own. Enrolling twice is one
    /// enrolment.
    /// </summary>
    public void Enrol(GatewayHarness harness)
    {
        ArgumentNullException.ThrowIfNull(harness);
        Enrol(harness.SweepSource);
    }

    /// <summary>Enrols one source: a harness's, or a planted one in the harness's own tests.</summary>
    internal void Enrol(ISweepSource source)
    {
        lock (gate)
        {
            if (!sources.Contains(source))
            {
                sources.Add(source);
            }
        }
    }

    /// <summary>Whether <paramref name="harness"/> is enrolled here.</summary>
    public bool IsEnrolled(GatewayHarness harness)
    {
        ArgumentNullException.ThrowIfNull(harness);
        lock (gate)
        {
            return sources.Contains(harness.SweepSource);
        }
    }

    /// <summary>
    /// Adds canaries a suite planted, each under its own kind, to every later verdict. Throws for one
    /// shorter than <see cref="Floor"/>, empty included.
    /// </summary>
    public void Plant(params Canary[] canaries)
    {
        ArgumentNullException.ThrowIfNull(canaries);
        RequireAboveFloor(canaries);
        lock (gate)
        {
            planted.AddRange(canaries);
        }
    }

    /// <summary>
    /// The run-wide verdict, over the rendered form of every enrolled source's lines (dbb5b606): live
    /// harnesses as they stand, disposed ones from their snapshots.
    /// </summary>
    public SweepVerdict Verdict()
    {
        ISweepSource[] enrolled;
        Canary[] plantedNow;
        lock (gate)
        {
            enrolled = [.. sources];
            plantedNow = [.. planted];
        }

        return Search(enrolled, plantedNow, LogReading.Rendered);
    }

    /// <summary>
    /// The search behind every verdict: <paramref name="sources"/>' values and <paramref name="sent"/>
    /// against every line of every source, in the forms <paramref name="reading"/> names, with the
    /// verdict's fault table (#1696, "The verdict holds the three guards").
    /// </summary>
    internal static SweepVerdict Search(IReadOnlyCollection<ISweepSource> sources, IReadOnlyCollection<Canary> sent, LogReading reading)
    {
        RequireAboveFloor(sent);
        Stopwatch elapsed = Stopwatch.StartNew();
        List<string> failures = [];

        // Value to kind, first kind wins: a value recorded twice is searched for once.
        Dictionary<string, string> values = new(StringComparer.Ordinal);
        int refused = 0;
        foreach (Canary recorded in sources.SelectMany(source => source.Values))
        {
            if (recorded.Value.Length == 0)
            {
                // A cookie deletion's empty value is the common case, and it is no credential (#1696 Q5).
                continue;
            }

            if (recorded.Value.Length < Floor)
            {
                refused++;
                continue;
            }

            values.TryAdd(recorded.Value, recorded.Kind);
        }

        foreach (Canary canary in sent)
        {
            values.TryAdd(canary.Value, canary.Kind);
        }

        List<(string Form, string Line)> lines = [];
        foreach (ISweepSource source in sources)
        {
            IReadOnlyList<string> rendered = source.Rendered;

            // A harness whose console formatter went missing renders nothing, and the other harnesses'
            // lines would hide that it was never searched (CODING_STANDARDS.md -> "A check that is
            // vacuous today"). Named by its apps, never by a value.
            if (rendered.Count == 0)
            {
                failures.Add($"{source.Name} rendered no line, so the sweep could not search it.");
            }

            lines.AddRange(rendered.Select(line => ("rendered", line)));
            if (reading == LogReading.RenderedAndText)
            {
                lines.AddRange(source.Text.Select(line => ("record", line)));
            }
        }

        if (sources.Count > 0 && (lines.Count == 0 || values.Count == 0))
        {
            failures.Add(string.Create(
                CultureInfo.InvariantCulture,
                $"nothing was searched: {lines.Count} lines and {values.Count} values from {sources.Count} harnesses."));
        }

        List<string> leaks = [];
        foreach ((string form, string line) in lines)
        {
            foreach ((string value, string kind) in values)
            {
                int at = line.IndexOf(value, StringComparison.Ordinal);
                if (at >= 0)
                {
                    // Never the value or the line: whoever reads the failure is debugging the leak, and
                    // the runner's output is a log too.
                    leaks.Add(string.Create(
                        CultureInfo.InvariantCulture, $"{kind} appears in the {form} form at offset {at} of a {line.Length}-character line"));
                }
            }
        }

        elapsed.Stop();
        if (leaks.Count > 0)
        {
            string firstFive = string.Join("; ", leaks.Take(5));
            failures.Add(string.Create(
                CultureInfo.InvariantCulture,
                $"a value reached a log line: {sources.Count} harnesses, {lines.Count} lines, {values.Count} values searched in {elapsed.Elapsed.TotalMilliseconds:0} ms; {leaks.Count} leaks, the first {Math.Min(5, leaks.Count)}: {firstFive}."));
        }

        Dictionary<string, int> byKind = values.Values
            .GroupBy(kind => kind, StringComparer.Ordinal)
            .ToDictionary(group => group.Key, group => group.Count(), StringComparer.Ordinal);
        return new SweepVerdict(sources.Count, lines.Count, values.Count, byKind, refused, elapsed.Elapsed, failures);
    }

    /// <summary>A canary a test passes under the floor asked for a search that would not happen (#1696 Q5).</summary>
    private static void RequireAboveFloor(IEnumerable<Canary> canaries)
    {
        foreach (Canary canary in canaries)
        {
            ArgumentNullException.ThrowIfNull(canary, nameof(canaries));
            if (canary.Value.Length < Floor)
            {
                string message = string.Create(
                    CultureInfo.InvariantCulture, $"{canary.Kind} is shorter than the sweep's floor of {Floor} characters, so it would not be searched for.");
                throw new ArgumentException(message, nameof(canaries));
            }
        }
    }
}
