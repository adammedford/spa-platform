namespace Contracts.Tests;

/// <summary>
/// The browser contract's "When a dependency is unavailable" table (change request #543, decided
/// https://github.com/adammedford/spa-platform/issues/543#issuecomment-6595705178, accepting the draft
/// at https://github.com/adammedford/spa-platform/issues/543#issuecomment-6554274281): what the gateway
/// answers, logs and keeps when a dependency it reads cannot be read. The table lands only the rows
/// whose behaviour a landed test proves, so each row here names that behaviour; the owners' own tests
/// (<c>tests/Platform.Hosting.Tests</c>, <c>tests/Platform.Registry.Tests</c>,
/// <c>tests/Platform.Identity.Tests</c>) prove it, and this project reads only the contract.
/// </summary>
public sealed class DependencyUnavailableContractTests
{
    private const string ErrorsHeading = "## Errors";
    private const string TableHeading = "## When a dependency is unavailable";

    [Fact]
    public void The_table_follows_the_errors_section()
    {
        // Mutation: put the section before Errors, and this fails on the order; put a heading between
        // them, and it fails on the heading in between.
        string text = ContractFiles.ReadText("http-contract.md");

        int errors = text.IndexOf(ErrorsHeading + "\n", StringComparison.Ordinal);
        int table = text.IndexOf(TableHeading + "\n", StringComparison.Ordinal);

        Assert.True(errors >= 0, $"http-contract.md has no '{ErrorsHeading}' heading.");
        Assert.True(table >= 0, $"http-contract.md has no '{TableHeading}' heading.");
        Assert.True(table > errors, $"'{TableHeading}' comes before '{ErrorsHeading}'.");
        Assert.Equal(-1, text.IndexOf("\n#", errors + 1, table - errors - 1, StringComparison.Ordinal));
    }

    [Fact]
    public void The_preamble_points_at_the_cases_contracted_elsewhere_rather_than_restating_them()
    {
        // The accepted draft replaces the preamble's last sentence, which said a case with no row has
        // no promised answer, with pointers to where the others are contracted. Mutation: put the old
        // sentence back, and this fails on it; drop a pointer, and it fails on that pointer.
        string section = Section(ContractFiles.ReadText("http-contract.md"), TableHeading);
        string preamble = string.Join(' ', section[..section.IndexOf("\n|", StringComparison.Ordinal)]
            .Split((char[])[' ', '\n'], StringSplitOptions.RemoveEmptyEntries));

        Assert.DoesNotContain("a case with no row has no answer", preamble);
        Assert.Contains("the codes in Errors above, `idp_unavailable` among them", preamble);
        Assert.Contains("in `contracts/upstream-contract.md`", preamble);
        Assert.Contains("which leaves the live snapshot serving (ADR-0002)", preamble);
        Assert.Contains("A case named in none of these has no answer the contract promises yet.", preamble);
    }

    [Fact]
    public void The_store_outage_is_an_errors_row()
    {
        // The accepted draft (#543) registers the code in Errors; the table's own row for the outage
        // is The_object_store_outage_is_a_503_before_the_response_starts_and_an_abort_after_it.
        // Mutation: drop the Errors row, or give it another status, and this fails.
        string errors = Section(ContractFiles.ReadText("http-contract.md"), ErrorsHeading);

        Assert.Contains(
            "| 503 | `store_unavailable` | The object store could not be read to serve an asset or the app's document, for a reason other than a refusal; the live snapshot is unaffected |",
            errors);
    }

    [Fact]
    public void Each_row_states_the_answer_the_log_and_the_snapshot()
    {
        // Mutation: drop a column from the header, or a cell from a row, and this fails on the count.
        IReadOnlyList<IReadOnlyList<string>> rows = Rows(Section(ContractFiles.ReadText("http-contract.md"), TableHeading));

        Assert.Equal(["Dependency, case", "Answer", "Logged", "Snapshot"], rows[0]);
        Assert.All(rows, row => Assert.Equal(4, row.Count));
        Assert.All(rows.Skip(1), row => Assert.All(row, cell => Assert.NotEqual("", cell)));
    }

    [Fact]
    public void A_refused_asset_read_is_404_and_a_refused_shell_500_as_issue_381_decided()
    {
        // Mutation: write the draft's 503 store_unavailable for a refused read, and this fails on both
        // answers; drop the shell's answer, and it fails on shell_unavailable; drop "no rule id", the
        // shell's "with the same header", the asset or shell label, "never the key" or the shell's
        // Error clause, and it fails on each. The Snapshot cell is its own fact, below.
        string row = Row(TableHeading, "The object store refuses a read");

        Assert.Contains("`404` `not_found`", row);
        Assert.Contains("`500` `shell_unavailable` with the same header", row);
        Assert.Contains("`Cache-Control: private, no-store`, no rule id", row);
        Assert.Contains("`read_refused`, `asset` or `shell`", row);
        Assert.Contains("never the key", row);
        Assert.Contains("one Error naming the app, the release and that the store refused", row);
    }

    [Fact]
    public void A_refused_read_leaves_the_live_snapshot_standing()
    {
        // #381: a refusal says the key is unreadable, not that the release is gone, so the snapshot
        // is not touched. A fact of its own, so that changing this cell and dropping a Logged clause
        // each fail a different test. Mutation: write "Is replaced", and this fails.
        Assert.Equal("Stays", Cells(TableHeading, "The object store refuses a read")[3]);
    }

    [Fact]
    public void Parameter_store_unreadable_at_a_cold_start_leaves_the_gateway_not_ready_and_every_host_unknown()
    {
        // RegistrySource stays without a snapshot only when no app's secret reads; when some do, those
        // apps go live and the rest are left out (contracts/README.md, clientSecretRef), so the row's
        // case is the every-secret one. Mutation: drop that qualification, or the pointer to the
        // partial case, and this fails on it; say /readyz answers 200, or drop "every app path is" or
        // "every host is unknown", and it fails on the answer; drop either Warning, "or fragment", the
        // fragment's name or "never the value", and it fails on the Warnings (#1822); change the
        // Logged clause for the revision, or the Snapshot cell, and it fails on that.
        IReadOnlyList<string> cells = Cells(TableHeading, "Parameter Store cannot be read at a cold start");
        string row = string.Join(" | ", cells);

        Assert.Contains("for the secret of every app in the document", cells[0]);
        Assert.Contains("when only some cannot, those apps are left out and the rest go live: `contracts/README.md`, `clientSecretRef`", cells[0]);
        Assert.Contains("`/readyz` stays `503`", row);
        Assert.Contains("every app path is `404` `not_found`, since before a snapshot every host is unknown", cells[1]);
        Assert.Contains("One Warning per unreadable secret from the secret source, naming the reference, and one per app or fragment that names it, naming the app, the fragment when the secret is a fragment's, and the reference, never the value", cells[2]);
        Assert.Contains("one Error per poll that the revision is not applied", row);
        Assert.Equal("There is none, and each poll reads the document again", cells[3]);
    }

    [Fact]
    public void A_session_store_at_its_bound_ends_the_session_nearest_its_expiry()
    {
        // Mutation: write the draft's Information line, which MemorySessionStore does not log, and this
        // fails on the Logged cell; say the login is refused, and it fails on the answer; say the newest
        // session is ended, and it fails on the eviction rule.
        IReadOnlyList<string> cells = Cells(TableHeading, "The in-memory session store is at `Session:MaxSessions`");

        Assert.Contains("The login succeeds", cells[1]);
        Assert.Contains("the session nearest its expiry, an expired one first, is ended", cells[1]);
        Assert.Contains("that session's next request is `401` `unauthenticated`", cells[1]);
        Assert.Equal("Nothing at the eviction", cells[2]);
        Assert.Equal("Stays", cells[3]);
    }

    [Fact]
    public void A_provider_whose_discovery_cannot_be_read_is_a_503_page_for_a_navigation_and_401_for_a_fetch()
    {
        // Change request #1062, decided https://github.com/adammedford/spa-platform/issues/1062#issuecomment-6767124420,
        // proved by tests/Platform.Identity.Tests/DiscoveryFailureTests.cs. The decision leaves out the
        // standing auth.session, the discard at GET /bff/login and the callback's Logged clause until a
        // composed test proves them. Mutation: drop one of the three ways, the 503 page, the 401, the
        // gate.navigation refusal, the callback's 400 under auth.callback, the Warning's category or one
        // of its exclusions, "when a login starts", "as every refused callback" or "that caused the
        // failure", or write "Is replaced", and this fails on it; put a dropped clause back, and it fails
        // on that.
        IReadOnlyList<string> cells = Cells(TableHeading, "The identity provider's discovery document cannot be read");

        Assert.Contains("cannot be read when a login starts, at `GET /bff/login` or the shell gate's challenge, or when a login callback needs it", cells[0]);
        Assert.Contains("the connection is refused", cells[0]);
        Assert.Contains("the provider does not answer within the provider deadline (the backchannel's timeout)", cells[0]);
        Assert.Contains("or it answers `5xx`", cells[0]);
        Assert.Contains("the process holds no copy of the document for that issuer", cells[0]);
        Assert.Contains("A navigation to either: `503` with the static failure page (HTML, `Cache-Control: no-store`) and no login state set", cells[1]);
        Assert.Contains("Anything else the shell gate challenges: `401` `unauthenticated`, as a fetch always gets", cells[1]);
        Assert.Contains("a `GET /bff/login` that is not a navigation is refused earlier, under `gate.navigation`", cells[1]);
        Assert.Contains("The outage writes no rule id.", cells[1]);
        Assert.Contains("A login callback that meets it: `400` with the static failure page under `auth.callback`, as every refused callback.", cells[1]);
        Assert.Contains("A browser gone before the read ended is not answered", cells[1]);
        Assert.Contains("One Warning per challenge under `Platform.Identity.ProviderDiscovery` naming the issuer and the type of the exception that caused the failure (`HttpRequestException`, `TaskCanceledException`, `IOException`)", cells[2]);
        Assert.Contains("never the discovery URL, the provider's answer or the exception's message", cells[2]);
        Assert.Contains("no such Warning for a browser gone first", cells[2]);
        Assert.DoesNotContain("auth.session", string.Join(" | ", cells));
        Assert.DoesNotContain("discarded", cells[1]);
        Assert.DoesNotContain("for a callback, nothing beyond its request line", cells[2]);
        Assert.Equal("Stays", cells[3]);
    }

    [Fact]
    public void The_object_store_outage_is_a_503_before_the_response_starts_and_an_abort_after_it()
    {
        // Change request #1762, proved by the component tests of #1760. Mutation: drop one of the ways
        // the read fails, "other than a refusal", the 503, its Cache-Control, "no rule id", the
        // document beside the asset, the abort or the 200 on the request line, and this fails on it;
        // drop either Warning, deadline_exceeded, "never the key or the exception's message" or
        // read_refused unset, and it fails on that; write "Is replaced", and it fails on the snapshot.
        IReadOnlyList<string> cells = Cells(TableHeading, "The object store cannot be read to serve");

        Assert.Contains("for a reason other than a refusal", cells[0]);
        Assert.Contains("it fails, the header read or a body chunk's read runs out the gateway's deadline, or the body fails part-way", cells[0]);
        Assert.Contains("Before the response has started (the header read or the first body chunk failed or ran out its deadline): `503` `store_unavailable` with `Cache-Control: private, no-store`, no rule id, for an asset and the app's document alike", cells[1]);
        Assert.Contains("After the `200` headers have started on the wire: the connection is aborted", cells[1]);
        Assert.Contains("the request line carries `200`", cells[1]);
        Assert.Contains("Before the start, one Warning per request naming the app, the release, `asset` or `shell`, and the exception's type or `deadline_exceeded`, never the key or the exception's message (`read_refused` unset)", cells[2]);
        Assert.Contains("after the start, one mid-response Warning with the same fields, never the key or the exception's message", cells[2]);
        Assert.Equal("Stays", cells[3]);
    }

    [Fact]
    public void Parameter_store_unreadable_on_a_live_poll_leaves_the_live_snapshot_serving()
    {
        // Change request #1762, proved by the component tests of #1759. Mutation: drop the secret's own
        // deadline or the preload's cap, the 200 at the live revision, the serving snapshot or the
        // spactl wait clause, and this fails on it; drop either Warning, "never the value", either
        // poll's Error, SecretsUnreadable, Failed or deadline_exceeded, and it fails on that; change
        // the Snapshot cell, and it fails on the last assertion.
        IReadOnlyList<string> cells = Cells(TableHeading, "Parameter Store cannot be read on a live poll");

        Assert.Contains("a read runs out the gateway's deadline, a secret's own or the cap on the poll's whole preload", cells[0]);
        Assert.Contains("`/readyz` stays `200` at the live revision", cells[1]);
        Assert.Contains("every live app keeps serving from the live snapshot", cells[1]);
        Assert.Contains("`spactl wait` for the candidate revision times out", cells[1]);
        Assert.Contains("(`SecretsUnreadable`): one Warning per unreadable secret from the secret source, naming the reference and the store's error code, the exception's type or `deadline_exceeded`, and one per app or fragment that names it, never the value, and one Error per poll that the candidate revision is not applied", cells[2]);
        Assert.Contains("When the preload's cap runs out (`Failed`): one Error per poll naming `deadline_exceeded` and the live revision", cells[2]);
        Assert.Equal("Stays, and each later poll reads the candidate again", cells[3]);
    }

    [Fact]
    public void The_discovery_outage_page_is_named_beside_the_callback_failure_page_in_errors()
    {
        // #1062's Errors sentence: the outage's 503 page is a second answer that is not a problem body,
        // and not a refusal. Mutation: drop the sentence, give the page a rule id of its own, or drop
        // the pointer to the table, and this fails.
        string errors = string.Join(' ', Section(ContractFiles.ReadText("http-contract.md"), ErrorsHeading)
            .Split((char[])[' ', '\n'], StringSplitOptions.RemoveEmptyEntries));

        Assert.Contains(
            "A navigation to `GET /bff/login` or the shell gate whose provider's discovery cannot be read gets the same page with `503` and no rule id of its own, for the same reason (\"When a dependency is unavailable\").",
            errors);
    }

    [Fact]
    public void The_table_lands_no_row_the_decision_left_out()
    {
        // The decision leaves out the P2-1, P2-5 and P2-7 rows, each to land with its own request, and
        // lands no code the Errors table does not hold. Mutation: add the draft's session-store,
        // task-metadata or telemetry row, and this fails.
        string section = Section(ContractFiles.ReadText("http-contract.md"), TableHeading);

        Assert.DoesNotContain("P2-1", section);
        Assert.DoesNotContain("P2-5", section);
        Assert.DoesNotContain("P2-7", section);
    }

    private static string Row(string heading, string firstCell) => string.Join(" | ", Cells(heading, firstCell));

    /// <summary>The cells of the one row whose first cell starts with <paramref name="firstCell"/>: dependency, answer, logged, snapshot.</summary>
    private static IReadOnlyList<string> Cells(string heading, string firstCell)
    {
        IReadOnlyList<IReadOnlyList<string>> rows = Rows(Section(ContractFiles.ReadText("http-contract.md"), heading));
        IReadOnlyList<string>[] matched = [.. rows.Where(row => row[0].StartsWith(firstCell, StringComparison.Ordinal))];
        Assert.True(matched.Length == 1, $"'{heading}' has {matched.Length} rows starting '{firstCell}'.");
        return matched[0];
    }

    /// <summary>The section's table rows, the header first and the separator left out, each as its trimmed cells.</summary>
    private static IReadOnlyList<IReadOnlyList<string>> Rows(string section)
    {
        IReadOnlyList<string>[] rows = [.. section.Split('\n')
            .Where(line => line.StartsWith('|'))
            .Where(line => !line.StartsWith("| ---", StringComparison.Ordinal))
            .Select(line => (IReadOnlyList<string>)[.. line.Trim().Trim('|').Split(" | ").Select(cell => cell.Trim())])];
        Assert.True(rows.Length > 1, "The section holds no table rows.");
        return rows;
    }

    private static string Section(string text, string heading)
    {
        int start = text.IndexOf(heading + "\n", StringComparison.Ordinal);
        Assert.True(start >= 0, $"http-contract.md has no '{heading}' heading.");
        int next = text.IndexOf("\n#", start + heading.Length, StringComparison.Ordinal);
        return next < 0 ? text[start..] : text[start..next];
    }
}
