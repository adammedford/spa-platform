using Gateway.TestHarness;

namespace Gateway.IntegrationTests.Harness;

/// <summary>
/// The harness records, with their kinds, the values N-16's sweep searches for, and enrols itself in
/// the run-wide sweep (#1696, ticket 1 #1722). Each case asks by kind or by count, or plants a line
/// holding a value the harness exposes and reads the verdict's failure, which names the kind; none
/// quotes a value. A guard case that could fail a verdict uses a fresh <see cref="RunSweep"/>, so the
/// run's own verdict (<see cref="RunSweep.Default"/>) is untouched.
/// </summary>
public sealed class HarnessSweepTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>A fresh sweep over the harness and one planted line holding <paramref name="value"/>.</summary>
    private static SweepVerdict FoundIn(GatewayHarness harness, string value)
    {
        RunSweep sweep = new();
        sweep.Enrol(harness);
        sweep.Enrol(new PlantedSource("a planted line", ["leaked " + value], ["leaked " + value], []));
        return sweep.Verdict();
    }

    private static bool Names(SweepVerdict verdict, string kind) =>
        verdict.Failures.Any(failure => failure.Contains(kind + " appears", StringComparison.Ordinal));

    [Fact]
    public async Task A_secret_minted_at_registration_and_its_rotation_are_both_on_the_list_after_the_rotation()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        int registered = harness.Apps.Count;

        (HarnessApp before, HarnessApp after, _) = await harness.RotateClientAsync("app1", Ct);

        Assert.Equal(registered + 1, harness.Sweep(LogReading.Rendered).SearchedByKind[CanaryKinds.AppClientSecret]);
        Assert.True(Names(FoundIn(harness, before.ClientSecret), CanaryKinds.AppClientSecret), "the rotated-out secret is searched for");
        Assert.True(Names(FoundIn(harness, after.ClientSecret), CanaryKinds.AppClientSecret), "the new secret is searched for");
    }

    [Fact]
    public async Task A_fragment_client_secret_is_on_the_list_under_its_own_kind()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(GatewayHarnessOptions.Shell(2), Ct);
        HarnessApp shell = harness.App("shell");

        SweepVerdict verdict = harness.Sweep(LogReading.Rendered);

        Assert.Equal(shell.Fragments.Length, verdict.SearchedByKind[CanaryKinds.FragmentClientSecret]);
        Assert.Equal(1, verdict.SearchedByKind[CanaryKinds.AppClientSecret]);
        Assert.True(Names(FoundIn(harness, shell.Fragments[0].ClientSecret), CanaryKinds.FragmentClientSecret), "the fragment's secret is searched for under its kind");
    }

    [Fact]
    public async Task A_rotated_fragment_secret_stays_on_the_list_beside_its_successor()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(GatewayHarnessOptions.Shell(1), Ct);
        string fragmentId = harness.App("shell").Fragments[0].FragmentId;

        (HarnessFragment before, HarnessFragment after, _) = await harness.RotateFragmentClientAsync("shell", fragmentId, Ct);

        Assert.Equal(2, harness.Sweep(LogReading.Rendered).SearchedByKind[CanaryKinds.FragmentClientSecret]);
        Assert.True(Names(FoundIn(harness, before.ClientSecret), CanaryKinds.FragmentClientSecret), "the rotated-out fragment secret is searched for");
        Assert.True(Names(FoundIn(harness, after.ClientSecret), CanaryKinds.FragmentClientSecret), "the new fragment secret is searched for");
    }

    [Fact]
    public async Task An_access_token_and_a_refresh_token_the_provider_issued_are_on_the_list_under_their_own_kinds()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);

        SweepVerdict verdict = harness.Sweep(LogReading.Rendered);

        Assert.Equal(harness.Idp.IssuedAccessTokens.Count, verdict.SearchedByKind[CanaryKinds.AccessToken]);
        Assert.Equal(harness.Idp.IssuedRefreshTokens.Count, verdict.SearchedByKind[CanaryKinds.RefreshToken]);
        Assert.True(Names(FoundIn(harness, harness.Idp.IssuedAccessTokens[0]), CanaryKinds.AccessToken), "the access token is searched for");
        Assert.True(Names(FoundIn(harness, harness.Idp.IssuedRefreshTokens[0]), CanaryKinds.RefreshToken), "the refresh token is searched for");
    }

    [Fact]
    public async Task A_clean_harness_passes_its_own_search_in_both_readings_with_what_it_searched()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        using TestBrowser browser = harness.CreateBrowser();
        await harness.SignInAsync(browser, "app1", Ct);

        SweepVerdict rendered = harness.Sweep(LogReading.Rendered, new Canary("a path the test sent", "/canary-" + Guid.NewGuid().ToString("N")));
        SweepVerdict strict = harness.Sweep(LogReading.RenderedAndText);

        Assert.Empty(rendered.Failures);
        Assert.Empty(strict.Failures);
        Assert.Equal(1, rendered.SearchedByKind["a path the test sent"]);
        Assert.True(strict.Lines > rendered.Lines, "the stricter reading searches the record text too");
        Assert.Equal(1, rendered.Harnesses);
    }

    [Fact]
    public async Task A_canary_a_test_passes_to_its_harness_under_the_floor_throws()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);

        Assert.Throws<ArgumentException>(() => harness.Sweep(LogReading.Rendered, new Canary("a path the test sent", "/short")));
    }

    [Fact]
    public async Task A_disposed_harness_leaves_its_issued_tokens_and_rendered_lines_and_keeps_no_record_text()
    {
        GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);
        string accessToken;
        using (TestBrowser browser = harness.CreateBrowser())
        {
            await harness.SignInAsync(browser, "app1", Ct);
            accessToken = harness.Idp.IssuedAccessTokens[0];
        }

        int linesLive = harness.Log.Rendered.Count;
        await harness.DisposeAsync();

        SweepVerdict verdict = harness.Sweep(LogReading.Rendered);
        Assert.Empty(verdict.Failures);
        Assert.True(verdict.Lines >= linesLive, "the snapshot holds the rendered lines");
        Assert.Equal(1, verdict.SearchedByKind[CanaryKinds.AccessToken]);
        Assert.Equal(1, verdict.SearchedByKind[CanaryKinds.RefreshToken]);
        Assert.True(Names(FoundIn(harness, accessToken), CanaryKinds.AccessToken), "the snapshot's access token is searched for");

        InvalidOperationException refused = Assert.Throws<InvalidOperationException>(() => harness.Sweep(LogReading.RenderedAndText));
        Assert.Contains("not kept after disposal", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task A_harness_started_with_no_suite_helper_is_enrolled_in_the_run_wide_sweep()
    {
        await using GatewayHarness harness = await GatewayHarness.StartAsync(ct: Ct);

        Assert.True(RunSweep.Default.IsEnrolled(harness), "GatewayHarness.StartAsync enrols the harness in RunSweep.Default");
        Assert.False(new RunSweep().IsEnrolled(harness), "a fresh sweep holds only what a test enrols in it");
    }
}
