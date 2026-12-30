namespace Gateway.E2ETests.Deployed;

/// <summary>
/// One row Fact of <see cref="FragmentsTests"/> and what the stand-in does for it: the test that rehearses its drive
/// (<see cref="Rehearsal"/>), or the row's own <see cref="Reason"/> for having none. Exactly one is set.
/// </summary>
internal sealed record FragmentsRow(string Fact, string? Rehearsal, string? Reason)
{
    public static FragmentsRow Rehearsed(string fact, string rehearsal) => new(fact, rehearsal, null);

    public static FragmentsRow LeftOut(string fact, string reason) => new(fact, null, reason);

    /// <summary>Why the row's own Fact does not run over the stand-in: a rehearsal drives the row and is not its verdict (#1937).</summary>
    public string Why => Rehearsal is null
        ? Reason ?? ""
        : $"rehearsed by {nameof(FragmentsRehearsalTests)}.{Rehearsal}, which is not the row's verdict: that needs the cell's own tasks and bucket";
}

/// <summary>
/// Every row Fact of <see cref="FragmentsTests"/> against the stand-in (#1937). One shared reason once left all of them out, and
/// hid that three drives could be tried before a cell was paid for. A row that could be rehearsed and is not yet says so.
/// </summary>
internal static class FragmentsStandIn
{
    public static readonly IReadOnlyList<FragmentsRow> Rows =
    [
        FragmentsRow.LeftOut(nameof(FragmentsTests.G9_O1_redirects_and_the_cap_are_recorded_in_each_engine_at_N_0_to_6),
            "needs Chromium, Firefox and WebKit before its first write, and only Chromium can be told to trust the stand-in's key"),
        FragmentsRow.Rehearsed(nameof(FragmentsTests.G9_O2_refresh_latency_and_write_contention_are_recorded_on_one_task_and_two),
            nameof(FragmentsRehearsalTests.O2s_drive_is_answered_200_by_every_api_call_and_each_of_its_steps_is_found_in_the_gateways_lines)),
        FragmentsRow.Rehearsed(nameof(FragmentsTests.G9_O3_a_successor_obtained_during_logout_is_refused),
            nameof(FragmentsRehearsalTests.O3s_drive_gives_its_sessions_reference_and_its_refresh_and_logout_are_found_in_the_gateways_lines)),
        FragmentsRow.LeftOut(nameof(FragmentsTests.G9_O4_the_record_size_and_write_capacity_are_recorded),
            "measures DynamoDB's item sizes and its write capacity in CloudWatch, and the stand-in keeps its sessions in memory"),
        FragmentsRow.LeftOut(nameof(FragmentsTests.G9_O5_the_hashed_import_map_cases_in_each_browser),
            "could be rehearsed in Chromium and is not yet: its drive takes no bucket but S3, and its engines take no key of the stand-in's"),
        FragmentsRow.LeftOut(nameof(FragmentsTests.G9_O8_the_fallback_is_page_less_inside_the_managed_login_hour_and_prompts_after_it),
            "measures Cognito's managed-login hour, and the test provider approves at once and never prompts"),
        FragmentsRow.LeftOut(nameof(FragmentsTests.G9_O9_header_limits_are_recorded_against_the_merged_csp_at_the_cap),
            "measures the ALB's limit on response headers, and the stand-in's listener is Kestrel's"),
        FragmentsRow.Rehearsed(nameof(FragmentsTests.G9_O10_F_T5_two_racing_publishes_on_the_cell_s_bucket_complete_once),
            nameof(FragmentsRehearsalTests.F_T5s_drive_reads_the_winners_bytes_through_the_gateway_and_leaves_the_earlier_release_live)),
        FragmentsRow.LeftOut(nameof(FragmentsTests.G9_O12_the_entry_module_imports_and_its_relative_chunk_resolves),
            "could be rehearsed and is not yet: it runs in Chromium alone and writes nothing, but the engine it launches is given no key of the stand-in's to trust"),
        FragmentsRow.LeftOut(nameof(FragmentsTests.G9_O13_the_chain_completes_and_each_step_s_fetch_metadata_is_recorded),
            "records the Fetch Metadata each engine sends on the way back from Cognito's site, and the test provider is on another"),
        FragmentsRow.LeftOut(nameof(FragmentsTests.G9_O13_a_replayed_foreign_or_expired_step_lands_on_root),
            "reads the session record's version from the table in DynamoDB, before and after each refused step"),
        FragmentsRow.LeftOut(nameof(FragmentsTests.G9_a_pre_fragments_build_refuses_a_schemaVersion_2_document_across_a_rolling_deploy),
            "watches ECS replace tasks of one image with tasks of another, and the stand-in is one process of one build"),
    ];

    /// <summary>What stops a row Fact from running over the stand-in, from its one entry.</summary>
    public static string WhyNot(string fact) => Rows.Single(row => row.Fact == fact).Why;

    /// <summary>
    /// Every way <paramref name="rows"/> fails to say one thing about each of <paramref name="facts"/>: a Fact with no
    /// entry or two, an entry with no Fact, an entry with neither a rehearsal nor a reason or with both, a rehearsal
    /// that is not one of <paramref name="rehearsals"/>, and a rehearsal or reason two entries share.
    /// </summary>
    public static IReadOnlyList<string> Faults(IReadOnlyCollection<string> facts, IReadOnlyCollection<string> rehearsals, IReadOnlyList<FragmentsRow> rows) =>
    [
        .. facts.Where(fact => rows.Count(row => row.Fact == fact) != 1).Select(fact => $"{fact} has {rows.Count(row => row.Fact == fact)} entries"),
        .. rows.Where(row => !facts.Contains(row.Fact)).Select(row => $"{row.Fact} is no row Fact"),
        .. rows.Where(row => string.IsNullOrWhiteSpace(row.Rehearsal) == string.IsNullOrWhiteSpace(row.Reason)).Select(row => $"{row.Fact} needs a rehearsal or a reason, and not both"),
        .. rows.Where(row => row.Rehearsal is { } named && !rehearsals.Contains(named)).Select(row => $"{row.Fact} names {row.Rehearsal}, which is no rehearsal"),
        .. rows.GroupBy(row => row.Rehearsal ?? row.Reason, StringComparer.Ordinal).Where(shared => shared.Count() > 1)
            .Select(shared => $"{string.Join(" and ", shared.Select(row => row.Fact))} share \"{shared.Key}\""),
    ];
}
