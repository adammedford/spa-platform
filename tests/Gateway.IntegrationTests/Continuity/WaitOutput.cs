using System.Globalization;
using System.Text.RegularExpressions;

namespace Gateway.IntegrationTests.Continuity;

/// <summary>
/// How F-16 and F-46 read what <c>spactl wait --instances</c> printed: its summary on stdout and the
/// instances still behind on stderr. Each instance is accepted with or without its build version,
/// <c>instance &lt;id&gt; (version &lt;v&gt;)</c>, which spactl prints when <c>/readyz</c> carries one
/// (ADR-0047 decision 2; #1602 Q2). The version itself is F-54's to assert.
/// </summary>
internal static class WaitOutput
{
    // MA0009 asks every pattern for a match timeout (ADR-0035 decision 4). This one is generous: spactl's
    // output is a line or two, and a loaded machine must not fail a row on it.
    private static readonly TimeSpan MatchTimeout = TimeSpan.FromSeconds(5);

    /// <summary>
    /// True when <paramref name="output"/> names every one of <paramref name="instances"/>, in that order
    /// and with none between them, at exactly <paramref name="revision"/>.
    /// </summary>
    public static bool NamesAt(string output, long revision, params string[] instances) =>
        instances.Length > 0
            ? Matches(output, string.Join(", ", instances.Select(id => Instance(id) + " at revision " + Number(revision))))
            : throw new ArgumentException("Name at least one instance.", nameof(instances));

    /// <summary>True when <paramref name="output"/> names <paramref name="instance"/> as lagging at exactly <paramref name="revision"/>.</summary>
    public static bool NamesLagging(string output, string instance, long revision) =>
        Matches(output, Instance(instance) + " last answered revision " + Number(revision));

    private static bool Matches(string output, string pattern) =>
        Regex.IsMatch(output, pattern, RegexOptions.CultureInvariant, MatchTimeout);

    private static string Instance(string id) => @"\binstance " + Regex.Escape(id) + @"(?: \(version [^\s()]+\))?";

    // No digit after it, so revision 2 is not found in revision 20.
    private static string Number(long revision) => revision.ToString(CultureInfo.InvariantCulture) + @"(?!\d)";
}
