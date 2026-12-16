using System.Globalization;

namespace Gateway.TestHarness;

/// <summary>
/// What a never-logged search found (N-16; #1696 Q3, Q4, Q6): the run-wide result of
/// <see cref="RunSweep.Verdict"/> and the per-harness result of <see cref="GatewayHarness.Sweep"/> alike.
/// The harness returns it and never asserts, so it keeps no test-framework reference (#1696 user story
/// 21); each suite asserts <see cref="Failures"/> is empty in its own words.
/// </summary>
/// <param name="Harnesses">How many sources were searched: enrolled harnesses, live or snapshotted.</param>
/// <param name="Lines">How many lines were searched, in every form the reading asked for.</param>
/// <param name="Values">How many distinct values were searched for, after the floor.</param>
/// <param name="SearchedByKind">How many values of each kind were searched for (#1696 Q4).</param>
/// <param name="RefusedUnderFloor">
/// How many recorded values were refused for being shorter than <see cref="RunSweep.Floor"/>; an
/// empty value is refused without a count (#1696 Q5).
/// </param>
/// <param name="Elapsed">How long the search took (#1696 Q6: measured, with no budget yet).</param>
/// <param name="Failures">
/// Each fault of the verdict's table, empty when it passes. Never holds a value or a line: a test
/// runner's output is a log too.
/// </param>
public sealed record SweepVerdict(
    int Harnesses,
    int Lines,
    int Values,
    IReadOnlyDictionary<string, int> SearchedByKind,
    int RefusedUnderFloor,
    TimeSpan Elapsed,
    IReadOnlyList<string> Failures)
{
    /// <summary>
    /// The verdict as one line: what was searched, then each failure. A verdict over no harness says
    /// nothing was searched, so a run filtered to tests that start none is not mistaken for a clean
    /// sweep (#1696 user story 11).
    /// </summary>
    public override string ToString()
    {
        if (Harnesses == 0)
        {
            return "never-logged sweep: no harness enrolled, so nothing was searched (a filtered run).";
        }

        string searched = string.Create(
            CultureInfo.InvariantCulture,
            $"never-logged sweep: {Harnesses} harnesses, {Lines} lines, {Values} values searched in {Elapsed.TotalMilliseconds:0} ms; {RefusedUnderFloor} refused under the floor");
        return Failures.Count == 0
            ? searched + "; no value found."
            : searched + ". " + string.Join(" ", Failures);
    }
}
