using Gateway.TestHarness;

namespace Gateway.IntegrationTests.Harness;

/// <summary>
/// The never-logged search and its verdict (N-16; #1696, ticket 1 #1722), through planted sources and
/// a fresh <see cref="RunSweep"/>, so no case here can fail the run's own verdict
/// (<see cref="RunSweep.Default"/>). A planted source is the second adapter of the search's one
/// internal seam: lines and values a test chooses, where the harness's adapter reads a live cell.
///
/// <para>No assertion here quotes a value or a line: a membership check asks by kind or by count, and
/// the failure text's freedom from both is asserted over a boolean, because xUnit's string overloads
/// print the substring they looked for.</para>
/// </summary>
public sealed class SweepSearchTests
{
    private const string Kind = "a planted secret";

    // Per run, so no line in any harness of the run carries it by coincidence.
    private static readonly string Secret = "planted-" + Guid.NewGuid().ToString("N");

    private static PlantedSource Source(
        string name, IReadOnlyList<string> rendered, IReadOnlyList<string>? text = null, params Canary[] values) =>
        new(name, rendered, text ?? rendered, values);

    [Fact]
    public void A_value_in_a_rendered_line_is_found_by_the_run_wide_reading()
    {
        RunSweep sweep = new();
        sweep.Enrol(Source("app9", ["clean", "{\"msg\":\"" + Secret + "\"}"], values: new Canary(Kind, Secret)));

        SweepVerdict verdict = sweep.Verdict();

        string failure = Assert.Single(verdict.Failures);
        Assert.True(failure.Contains(Kind, StringComparison.Ordinal), "the failure names the value's kind");
        Assert.True(failure.Contains("rendered", StringComparison.Ordinal), "the failure names the form");
        Assert.True(failure.Contains("offset 8", StringComparison.Ordinal), "the failure names the offset");
        Assert.False(failure.Contains(Secret, StringComparison.Ordinal), "the failure text quotes the value");
        Assert.False(failure.Contains("{\"msg\"", StringComparison.Ordinal), "the failure text quotes the line");
    }

    [Fact]
    public void A_value_only_in_the_record_text_is_found_by_the_stricter_reading_and_not_by_the_rendered_one()
    {
        // The formatter redacted it, as the platform's JSON formatter drops an exception's message
        // (dbb5b606); the record's text still holds it.
        PlantedSource source = Source(
            "app9", ["{\"exception\":\"InvalidOperationException\"}"],
            ["refused System.InvalidOperationException: " + Secret], new Canary(Kind, Secret));

        SweepVerdict rendered = RunSweep.Search([source], [], LogReading.Rendered);
        SweepVerdict strict = RunSweep.Search([source], [], LogReading.RenderedAndText);

        Assert.Empty(rendered.Failures);
        string failure = Assert.Single(strict.Failures);
        Assert.True(failure.Contains("record", StringComparison.Ordinal), "the failure names the record form");
        Assert.False(failure.Contains(Secret, StringComparison.Ordinal), "the failure text quotes the value");
        Assert.Equal(1, rendered.Lines);
        Assert.Equal(2, strict.Lines);
    }

    [Fact]
    public void A_value_inside_other_text_is_found()
    {
        RunSweep sweep = new();
        sweep.Enrol(Source("app9", ["before" + Secret + "after"], values: new Canary(Kind, Secret)));

        SweepVerdict verdict = sweep.Verdict();

        string failure = Assert.Single(verdict.Failures);
        Assert.True(failure.Contains("offset 6 of a", StringComparison.Ordinal), "the failure names the offset");
    }

    [Fact]
    public void A_value_one_source_recorded_is_searched_for_in_every_source_lines()
    {
        // The cross product (#1696 Q6): a value is matched against every enrolled source's lines.
        RunSweep sweep = new();
        sweep.Enrol(Source("app8", ["clean"], values: new Canary(Kind, Secret)));
        sweep.Enrol(Source("app9", ["leaked " + Secret]));

        Assert.Single(sweep.Verdict().Failures);
    }

    [Fact]
    public void A_canary_the_suite_plants_is_searched_for_under_its_own_kind()
    {
        RunSweep sweep = new();
        sweep.Enrol(Source("app9", ["leaked " + Secret]));
        sweep.Plant(new Canary("a cookie value", Secret));

        SweepVerdict verdict = sweep.Verdict();

        Assert.Equal(1, verdict.SearchedByKind["a cookie value"]);
        Assert.True(Assert.Single(verdict.Failures).Contains("a cookie value", StringComparison.Ordinal), "the failure names the planted kind");
    }

    [Fact]
    public void The_verdict_counts_what_it_searched_by_kind()
    {
        RunSweep sweep = new();
        sweep.Enrol(Source(
            "app9", ["one", "two"],
            values: [new Canary("a refresh token", "refresh-" + Guid.NewGuid().ToString("N")),
                new Canary("a refresh token", "refresh-" + Guid.NewGuid().ToString("N")),
                new Canary("an access token", "access-" + Guid.NewGuid().ToString("N"))]));

        SweepVerdict verdict = sweep.Verdict();

        Assert.Empty(verdict.Failures);
        Assert.Equal(1, verdict.Harnesses);
        Assert.Equal(2, verdict.Lines);
        Assert.Equal(3, verdict.Values);
        Assert.Equal(2, verdict.SearchedByKind["a refresh token"]);
        Assert.Equal(1, verdict.SearchedByKind["an access token"]);
        Assert.Equal(2, verdict.SearchedByKind.Count);
    }

    [Fact]
    public void An_empty_value_is_refused_without_a_count_and_one_under_the_floor_is_refused_and_counted()
    {
        RunSweep sweep = new();
        sweep.Enrol(Source(
            "app9", ["a line that holds short and nothing else"],
            values: [new Canary(Kind, string.Empty), new Canary(Kind, "short"), new Canary(Kind, Secret)]));

        SweepVerdict verdict = sweep.Verdict();

        Assert.Empty(verdict.Failures);
        Assert.Equal(1, verdict.RefusedUnderFloor);
        Assert.Equal(1, verdict.Values);
        Assert.Equal(1, verdict.SearchedByKind[Kind]);
    }

    [Fact]
    public void A_canary_a_test_passes_under_the_floor_throws()
    {
        RunSweep sweep = new();
        PlantedSource source = Source("app9", ["clean"]);

        Assert.Throws<ArgumentException>(() => sweep.Plant(new Canary(Kind, "short")));
        Assert.Throws<ArgumentException>(() => sweep.Plant(new Canary(Kind, new string('x', RunSweep.Floor - 1))));
        Assert.Throws<ArgumentException>(() => RunSweep.Search([source], [new Canary(Kind, "short")], LogReading.Rendered));
        sweep.Plant(new Canary(Kind, new string('x', RunSweep.Floor)));
    }

    [Fact]
    public void A_canary_names_its_kind_and_never_its_value()
    {
        Canary canary = new(Kind, Secret);

        Assert.Equal(Kind, canary.ToString());
        Assert.DoesNotContain(
            typeof(Canary).GetProperties(), property => property.GetMethod is { IsPublic: true } && property.Name == nameof(Canary.Value));
    }

    // The verdict's fault table (#1696, "The verdict holds the three guards"), one row per case.

    [Fact]
    public void No_harness_enrolled_passes_and_says_nothing_was_searched()
    {
        SweepVerdict verdict = new RunSweep().Verdict();

        Assert.Empty(verdict.Failures);
        Assert.Equal(0, verdict.Harnesses);
        Assert.Contains("nothing was searched", verdict.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void Harnesses_with_no_value_in_all_fail()
    {
        RunSweep sweep = new();
        sweep.Enrol(Source("app9", ["a line"]));

        SweepVerdict verdict = sweep.Verdict();

        Assert.Contains(verdict.Failures, failure => failure.Contains("nothing was searched", StringComparison.Ordinal));
    }

    [Fact]
    public void Harnesses_with_no_line_in_all_fail()
    {
        RunSweep sweep = new();
        sweep.Enrol(Source("app9", [], values: new Canary(Kind, Secret)));

        SweepVerdict verdict = sweep.Verdict();

        Assert.Contains(verdict.Failures, failure => failure.Contains("nothing was searched", StringComparison.Ordinal));
    }

    [Fact]
    public void An_enrolled_harness_that_rendered_no_line_fails_named_by_its_apps()
    {
        RunSweep sweep = new();
        sweep.Enrol(Source("app8", ["a line"], values: new Canary(Kind, Secret)));
        sweep.Enrol(Source("app9", [], ["a record the formatter never rendered"]));

        SweepVerdict verdict = sweep.Verdict();

        string failure = Assert.Single(verdict.Failures);
        Assert.Contains("app9", failure, StringComparison.Ordinal);
        Assert.DoesNotContain("app8", failure, StringComparison.Ordinal);
        Assert.Contains("rendered no line", failure, StringComparison.Ordinal);
    }

    [Fact]
    public void A_found_value_fails_with_what_was_searched_and_at_most_five_leaks()
    {
        RunSweep sweep = new();
        sweep.Enrol(Source("app9", [.. Enumerable.Range(0, 7).Select(i => i + " " + Secret)], values: new Canary(Kind, Secret)));

        SweepVerdict verdict = sweep.Verdict();

        string failure = Assert.Single(verdict.Failures);
        Assert.Contains("7 leaks", failure, StringComparison.Ordinal);
        Assert.Contains("1 harnesses, 7 lines, 1 values", failure, StringComparison.Ordinal);
        // The elapsed time (#1696 Q6), read by its own clause: every leak entry says "appears in the
        // rendered form", so a bare " in " held nothing.
        Assert.Matches(@"1 values searched in \d+ ms; 7 leaks", failure);
        Assert.Equal(5, failure.Split(Kind).Length - 1);
        Assert.False(failure.Contains(Secret, StringComparison.Ordinal), "the failure text quotes the value");
    }
}
