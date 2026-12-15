#!/usr/bin/env python3
"""Test companion for tools/follow_ups_reader.py: the follow-ups window, judged on disk (#1714).

Owner: integrator. Built under ticket 1 of spec #1694, at its second seam (#1694, "Decided in a
session: the seams"): the reader is run as its courier runs it, `python3 -I
tools/follow_ups_reader.py window ...`, and nothing in it is imported, so no case reaches a part of
it the courier cannot.

**A strict double alone on PATH.** Each case writes a world file and puts two doubles, `gh` and
`date`, alone on PATH, as the record reader's companion does (#488). They answer only from the world:
the lookup, the listing of every issue, each issue's comments as `gh api --paginate --slurp` pages
them (GitHub's shape: https://docs.github.com/en/rest/issues/comments#list-issue-comments), and the
clock. Each logs its call, in order, to one log, and any call the world does not answer exits 97, so
a case asserts the reader's call shape as well as its record. `date` is doubled beside `gh` so the
log orders the clock read against the listings.

**The window rule cases moved here from morning_tests.mjs** (#1694, Testing Decisions): #514's
(Adam's account only, the last window line only, a kept line records none, the latest boundary
wins), #1082 Q7's (a "## Morning" and a "## Follow-ups" comment both record one), #743's (a discovery
start before the checkpoint), #1649's (2026-12-10's hand-overs, a long boundary that is no
timestamp, a failed read that cannot tell no checkpoint from one unread) and #1651's (two hundred
hand-overs that advanced a checkpoint, the record within RECORD_BOUND). The courier's faults stay in
morning_tests.mjs as knobs of its stub.

**The shared fixture.** .claude/workflows/fixtures/follow-ups-reader.json holds the records
morning_tests.mjs serves as the window courier's returns. FixtureKeys runs the scenarios that wrote
it and fails when a record the reader prints has a key the fixture's lacks, or the reverse, so a
record's shape changes in the reader, the fixture and the script together. `--write-fixture` rewrites
the fixture from those scenarios.

Checkout inputs: .claude/workflows/fixtures/follow-ups-reader.json

Run: python3 -I tools/follow_ups_reader_tests.py
"""

from __future__ import annotations

import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
READER = ROOT / "tools" / "follow_ups_reader.py"
FIXTURE = ROOT / ".claude" / "workflows" / "fixtures" / "follow-ups-reader.json"
# The temporary directory a fixture record names is replaced by this, so the fixture is stable.
FIXTURE_ROOT = "/tmp/follow-ups-reader-fixture"

ADAM = "adammedford"
DATE = "2026-10-21"
ISSUE = 226
REPO_URL = "https://github.com/adammedford/spa-platform/issues"
CLOCK = "2026-10-30T09:00:00Z"
CP = "2026-10-29T10:00:00Z"
# The reader's bound on a printed record, written out here rather than imported.
RECORD_BOUND = 16000

DOUBLE = """#!{python} -I
# A double for gh and for date, written by tools/follow_ups_reader_tests.py for one case. It answers
# only from the world file, logs each call in order, and exits 97 on any call the world does not answer.
import json, os, sys
tool = os.path.basename(sys.argv[0])
args = sys.argv[1:]
with open(os.environ["CALL_LOG"], "a") as log:
    log.write(json.dumps([tool, *args]) + "\\n")
world = json.load(open(os.environ["WORLD"]))
def unexpected():
    sys.stderr.write("double: unexpected call " + json.dumps([tool, *args]) + "\\n")
    sys.exit(97)
def answer(value):
    if isinstance(value, dict) and "error" in value:
        sys.stderr.write(value["error"] + "\\n")
        sys.exit(1)
    sys.stdout.write(value if isinstance(value, str) else json.dumps(value))
    sys.stdout.write("\\n")
    sys.exit(0)
if tool == "date":
    if args != ["-u", "+%Y-%m-%dT%H:%M:%SZ"]:
        unexpected()
    answer(world["clock"])
if tool != "gh":
    unexpected()
if args[:2] == ["issue", "view"] and args[3:] == ["--json", "number,title,state,url"]:
    issue = world.get("view", {{}}).get(args[2])
    if issue is None:
        answer({{"error": "GraphQL: Could not resolve to an issue with the number of " + args[2]}})
    answer(issue)
if args[:5] == ["issue", "list", "--state", "all", "--search"] and args[6:] == ["--json", "number,title,state", "--limit", "100"]:
    lookups = world.get("lookup", {{}})
    if args[5] not in lookups:
        unexpected()
    answer(lookups[args[5]])
if args == ["issue", "list", "--state", "all", "--limit", "2000", "--json", "number,title"]:
    answer(world["issues"])
if args[:3] == ["api", "--paginate", "--slurp"] and len(args) == 4:
    prefix, suffix = "repos/{{owner}}/{{repo}}/issues/", "/comments"
    if args[3].startswith(prefix) and args[3].endswith(suffix):
        number = args[3][len(prefix):-len(suffix)]
        comments = world.get("comments", {{}})
        if number not in comments:
            unexpected()
        answer(comments[number])
unexpected()
"""


def overnight(number: int, date: str = DATE, state: str = "OPEN") -> dict:
    return {"number": number, "title": f"Overnight {date}", "state": state}


def handover(issue: int, comment_id: int, boundary: str | None, *, heading: str = "## Follow-ups",
             author: str = ADAM, kept: bool = False, tail: str = "", above: str = "") -> dict:
    """A comment on an Overnight issue as GitHub lists it, carrying a window line as morning.js
    writes it: "checkpoint advanced to <boundary>;" or "checkpoint kept at <boundary>;"."""
    line = "" if boundary is None else (
        f"\n\n### Follow-ups window\n\nFollow-ups window: checkpoint "
        f"{'kept at' if kept else 'advanced to'} {boundary}; window since 2026-10-28T09:00:00Z{tail}")
    return {"html_url": f"{REPO_URL}/{issue}#issuecomment-{comment_id}", "user": {"login": author},
            "created_at": "2026-10-29T10:16:02Z", "author_association": "OWNER",
            "body": f"{heading} 2026-10-29\n\nOvernight {issue}.{above}{line}"}


class Run:
    def __init__(self, completed: subprocess.CompletedProcess, calls: list, written: str | None,
                 root: str):
        self.status = completed.returncode
        self.stdout = completed.stdout
        self.stderr = completed.stderr
        self.calls = calls
        self.written = written
        self.root = root
        lines = self.stdout.splitlines()
        self.record = json.loads(lines[0]) if len(lines) == 1 else None

    def tools(self) -> list[str]:
        return [" ".join(call[:3]) for call in self.calls]


def world(*, issues: list | dict | None = None, comments: dict | None = None, clock: str = CLOCK,
          lookup: dict | None = None, view: dict | None = None) -> dict:
    """A world with one Overnight issue of DATE, ISSUE, unless the case says otherwise."""
    return {
        "lookup": lookup if lookup is not None else {f"Overnight {DATE} in:title": [overnight(ISSUE)]},
        "view": view or {},
        "issues": issues if issues is not None else [overnight(ISSUE), {"number": 78, "title": "morning"}],
        "comments": comments if comments is not None else {str(ISSUE): [[]]},
        "clock": clock,
    }


def read(the_world: dict, *arguments: str) -> Run:
    """Run the window step as the courier runs it, with the doubles first and alone on PATH."""
    with tempfile.TemporaryDirectory() as directory:
        root = pathlib.Path(directory)
        bin_dir, repo = root / "bin", root / "repo"
        bin_dir.mkdir()
        repo.mkdir()
        for tool in ("gh", "date"):
            double = bin_dir / tool
            double.write_text(DOUBLE.format(python=sys.executable))
            double.chmod(0o755)
        (root / "world.json").write_text(json.dumps(the_world))
        env = {"PATH": str(bin_dir), "HOME": str(root), "LC_ALL": "C",
               "WORLD": str(root / "world.json"), "CALL_LOG": str(root / "calls.log")}
        args = list(arguments) or ["--date", DATE]
        completed = subprocess.run([sys.executable, "-I", str(READER), "window", "--repo", str(repo), *args],
                                   capture_output=True, text=True, timeout=120, env=env, cwd=root)
        log = root / "calls.log"
        calls = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
        written = None
        files = sorted(str(f.relative_to(repo)) for f in repo.rglob("*") if f.is_file())
        logs = list((repo / ".scratch" / "overnight" / "log").glob("*/followups-window.json"))
        if len(logs) == 1:
            written = logs[0].read_text()
        run = Run(completed, calls, written, str(root))
        run.files = files
        return run


def checkpoints(*boundaries_by_issue: tuple[int, list]) -> dict:
    """The world's comments for each issue, one page each."""
    return {str(issue): [comments] for issue, comments in boundaries_by_issue}


class Harness(unittest.TestCase):
    def assertWhole(self, run: Run, since: str, source: str = "") -> None:
        self.assertIsNotNone(run.record, run.stdout + run.stderr)
        self.assertEqual(0, run.status, run.stdout + run.stderr)
        self.assertEqual(since, run.record["since"], run.stdout)
        if source:
            self.assertEqual(source, run.record["source"], run.stdout)
        self.assertEqual([], run.record["unread"])
        self.assertEqual("", run.record["failed"])

    def assertNamed(self, run: Run, fragment: str) -> None:
        self.assertIsNotNone(run.record, run.stdout + run.stderr)
        self.assertEqual(1, run.status, run.stdout)
        said = [*run.record["unread"], run.record["failed"], run.record["lookupError"], run.record["refused"]]
        self.assertTrue(any(fragment in s for s in said), f"{fragment!r} is not named in {said}")


class Lookup(Harness):
    """#1082 Q9: a date with no Overnight issue is refused before anything else runs."""

    def test_a_date_with_no_overnight_issue_is_refused_before_any_other_call(self):
        run = read(world(lookup={f"Overnight {DATE} in:title": [{"number": 78, "title": "morning", "state": "OPEN"}]}))
        self.assertNamed(run, f'found 0 issues, open or closed, titled "Overnight {DATE}"')
        self.assertEqual(["gh issue list"], run.tools())
        self.assertEqual([{"number": 78, "title": "morning", "state": "OPEN"}], run.record["listing"])
        self.assertEqual(1, run.record["listingCount"])
        self.assertEqual("", run.record["startedAt"])

    def test_two_issues_of_that_title_are_refused(self):
        run = read(world(lookup={f"Overnight {DATE} in:title": [overnight(ISSUE), overnight(227, state="CLOSED")]}))
        self.assertNamed(run, "found 2 issues")
        self.assertEqual(["gh issue list"], run.tools())

    def test_a_closed_overnight_issue_is_taken(self):
        run = read(world(lookup={f"Overnight {DATE} in:title": [overnight(ISSUE, state="CLOSED")]}))
        self.assertWhole(run, "")
        self.assertEqual("", run.record["refused"])

    def test_an_issue_that_is_no_overnight_issue_is_refused_before_any_other_call(self):
        run = read(world(view={"98": {"number": 98, "title": "Not a run", "state": "OPEN", "url": "u"}}),
                   "--issue", "98")
        self.assertNamed(run, 'issue 98 is not titled "Overnight YYYY-MM-DD"')
        self.assertEqual(["gh issue view"], run.tools())
        self.assertEqual((98, ""), (run.record["issue"], run.record["date"]))

    def test_an_issue_by_number_names_its_date_and_writes_under_it(self):
        run = read(world(view={str(ISSUE): {**overnight(ISSUE), "url": "u"}}), "--issue", str(ISSUE))
        self.assertWhole(run, "")
        self.assertTrue(run.record["log"].endswith(f"morning-{DATE}/followups-window.json"), run.record["log"])

    def test_an_issue_whose_date_is_not_the_one_given_is_refused(self):
        run = read(world(view={str(ISSUE): {**overnight(ISSUE, date="2026-10-22"), "url": "u"}}),
                   "--issue", str(ISSUE), "--date", DATE)
        self.assertNamed(run, 'not "Overnight 2026-10-21"')
        self.assertEqual(["gh issue view"], run.tools())

    def test_a_lookup_of_the_wrong_shape_is_named_never_read_as_no_issue(self):
        # #1661: an answer that is no listing is the reader's failure, not "found 0 issues".
        for args, the_world, said in (
                ((), world(lookup={f"Overnight {DATE} in:title": {"total": 1}}), "the lookup printed no JSON list"),
                (("--issue", "98"), world(view={"98": [overnight(98)]}), "the lookup printed no JSON object")):
            with self.subTest(said=said):
                run = read(the_world, *args)
                self.assertNamed(run, said)
                self.assertEqual(said, run.record["lookupError"])
                self.assertEqual("", run.record["refused"])
                self.assertEqual(1, len(run.calls))

    def test_a_lookup_gh_could_not_answer_is_named_never_read_as_no_issue(self):
        # #1661: a lookup with no listing is the reader's failure, not "found 0 issues".
        run = read(world(lookup={f"Overnight {DATE} in:title": {"error": "HTTP 502 listing issues"}}))
        self.assertNamed(run, "HTTP 502 listing issues")
        self.assertEqual("", run.record["refused"])
        self.assertEqual(["gh issue list"], run.tools())


class Clock(Harness):
    """Q9 of #599: the discovery start is read after the lookup and before any listing."""

    def test_the_clock_is_read_before_any_listing(self):
        run = read(world(comments=checkpoints((ISSUE, [handover(ISSUE, 1, CP)]))))
        self.assertWhole(run, CP)
        self.assertEqual(["gh issue list", "date -u +%Y-%m-%dT%H:%M:%SZ", "gh issue list", "gh api --paginate"],
                         run.tools())
        self.assertEqual(CLOCK, run.record["startedAt"])

    def test_a_clock_that_is_no_utc_timestamp_is_named(self):
        run = read(world(clock="2026-10-30"))
        self.assertNamed(run, 'the discovery start "2026-10-30" is not a UTC timestamp')
        self.assertEqual("", run.record["startedAt"])

    def test_a_discovery_start_before_the_checkpoint_is_named(self):
        # #743: advancing to it would move the checkpoint back.
        early = "2026-10-29T09:59:59Z"
        run = read(world(clock=early, comments=checkpoints((ISSUE, [handover(ISSUE, 1, CP)]))))
        self.assertNamed(run, f"the discovery start {early} is before the checkpoint {CP}")
        self.assertEqual(CP, run.record["since"])

    def test_a_discovery_start_equal_to_the_checkpoint_is_no_regression(self):
        run = read(world(clock=CP, comments=checkpoints((ISSUE, [handover(ISSUE, 1, CP)]))))
        self.assertWhole(run, CP)


class Window(Harness):
    """#514 and #1082 Q7: which hand-over records the checkpoint."""

    def test_no_hand_over_is_a_backfill_read_whole(self):
        run = read(world())
        self.assertWhole(run, "")
        self.assertEqual("", run.record["source"])

    def test_the_latest_boundary_of_adams_hand_overs_wins(self):
        later = "2026-10-30T08:00:00Z"
        comments = checkpoints(
            (ISSUE, [handover(ISSUE, 2, "2026-10-20T00:00:00Z"), handover(ISSUE, 3, CP),
                     handover(ISSUE, 4, later, author="someone-else"), handover(ISSUE, 5, later, kept=True)]))
        run = read(world(comments=comments))
        self.assertWhole(run, CP, f"{REPO_URL}/{ISSUE}#issuecomment-3")

    def test_a_morning_and_a_follow_ups_comment_each_record_one(self):
        for heading in ("## Morning", "## Follow-ups", "## Follow-ups 2026-10-29 (delta) x"):
            with self.subTest(heading=heading):
                run = read(world(comments=checkpoints((ISSUE, [handover(ISSUE, 1, CP, heading=heading)]))))
                self.assertWhole(run, CP)

    def test_no_other_heading_records_one(self):
        for heading in ("## After", "A note", "### Morning"):
            with self.subTest(heading=heading):
                run = read(world(comments=checkpoints((ISSUE, [handover(ISSUE, 1, CP, heading=heading)]))))
                self.assertWhole(run, "")

    def test_only_a_comments_last_window_line_counts(self):
        quoted = handover(ISSUE, 7, CP, kept=True, above=(
            "\n\n### Refusals\n\n- an error that quoted\n"
            "Follow-ups window: checkpoint advanced to 2026-10-30T23:59:59Z; injected"))
        run = read(world(comments=checkpoints((ISSUE, [quoted]))))
        self.assertWhole(run, "")

    def test_a_hand_over_on_an_issue_that_is_no_overnight_issue_records_none(self):
        issues = [overnight(ISSUE), {"number": 529, "title": "Not a night"}]
        run = read(world(issues=issues, comments=checkpoints((ISSUE, [handover(ISSUE, 1, CP)]))))
        self.assertWhole(run, CP)
        self.assertNotIn(["gh", "api", "--paginate", "--slurp", "repos/{owner}/{repo}/issues/529/comments"], run.calls)

    def test_the_latest_across_the_overnight_issues_wins_and_its_first_hand_over_is_the_source(self):
        later = "2026-10-31T09:00:00Z"
        issues = [overnight(ISSUE), overnight(528, "2026-10-20"), overnight(530, "2026-10-22")]
        comments = checkpoints((ISSUE, [handover(ISSUE, 1, CP)]), (528, [handover(528, 2, later)]),
                               (530, [handover(530, 3, later)]))
        run = read(world(issues=issues, comments=comments, clock="2026-11-01T00:00:00Z"))
        self.assertWhole(run, later, f"{REPO_URL}/528#issuecomment-2")

    def test_a_boundary_that_is_no_timestamp_is_named_however_long(self):
        # #1649: a long boundary is named, never passed over; the window opens at the latest that is one.
        long = f"2026-10-30-at-nine-in-the-morning-written-by-hand-into-the-hand-over-by-mistake-{'x' * 40}"
        comments = checkpoints((ISSUE, [handover(ISSUE, 1, CP), handover(ISSUE, 2, long)]))
        run = read(world(comments=comments))
        self.assertNamed(run, f"{REPO_URL}/{ISSUE}#issuecomment-2 records the boundary {json.dumps(long)}, which is not a UTC timestamp")
        self.assertEqual(CP, run.record["since"])
        self.assertEqual(1, run.record["unreadCount"])

    def test_the_hand_overs_of_december_tenth_open_at_the_latest_checkpoint(self):
        # #1649 box 1: the shape of #1637's window on 2026-12-10, as morning_tests.mjs held it: four
        # checkpoints that advanced, five long kept lines and quiet hand-overs on 27 Overnight issues.
        # The window opens at #1442's 2026-11-20 checkpoint.
        dec10 = [
            (1442, 7048008959, "2026-11-20T18:46:21Z"), (1419, 7018148669, "2026-11-19T18:16:24Z"),
            (1361, 6991090416, "2026-11-18T20:35:37Z"), (1217, 6929768507, "2026-11-16T20:30:28Z"),
        ]
        kept = [(1173, 6806173016), (1150, 6711576385), (1150, 6716895898), (1071, 6662222522), (799, 6633214950)]
        quiet = [1637, 1622, 1603, 1572, 1520, 1467, 1456, 736, 706, 659, 599, 528, 476, 442, 384, 349, 324, 286]
        by_issue: dict[int, list] = {}
        for issue, cid, boundary in dec10:
            by_issue.setdefault(issue, []).append(handover(issue, cid, boundary, tail="; unread or unprocessed: " + "x" * 300))
        for issue, cid in kept:
            by_issue.setdefault(issue, []).append(handover(issue, cid, "none", kept=True, tail="x" * 2000))
        for n, issue in enumerate(quiet):
            by_issue.setdefault(issue, []).append(handover(issue, 6000000000 + n, None))
        issues = [overnight(issue, f"2026-11-{1 + n % 28:02d}") for n, issue in enumerate(by_issue)]
        run = read(world(issues=issues, comments={str(i): [c] for i, c in by_issue.items()},
                         clock="2026-12-11T20:36:55Z"))
        self.assertWhole(run, "2026-11-20T18:46:21Z", f"{REPO_URL}/1442#issuecomment-7048008959")

    def test_two_hundred_hand_overs_that_advanced_a_checkpoint_print_within_the_bound(self):
        # #1651: one per Overnight issue, so no reduction within an issue bounds them; the latest in the
        # middle of the order, a later one by another account, a later one on an issue that is no
        # Overnight issue, a later one that is no timestamp and a second at the latest checkpoint.
        n, mid, latest = 200, 117, "2026-12-12T10:00:00Z"

        def at(k: int) -> str:
            return latest if k == mid else f"2026-11-{1 + k % 28:02d}T{k % 24:02d}:{k % 60:02d}:00Z"
        malformed = "2026-12-31-written-into-the-hand-over-by-hand"
        rows = [(2000 + k, at(k), ADAM) for k in range(n)] + [
            (2000 + n, "2026-12-13T01:00:00Z", "someone-else"), (2000 + n + 1, malformed, ADAM),
            (2000 + n + 2, "2026-12-13T02:00:00Z", ADAM), (2000 + n + 3, latest, ADAM)]
        comments = {str(issue): [[handover(issue, 7000000000 + issue, boundary, author=author,
                                           tail="; unread or unprocessed: " + "x" * 300)]]
                    for issue, boundary, author in rows}
        issues = [overnight(issue) if issue != 2000 + n + 2 else {"number": issue, "title": "A note"}
                  for issue, _, _ in rows]
        many = read(world(issues=issues, comments=comments, clock="2026-12-13T08:00:00Z"))
        self.assertNamed(many, f"{REPO_URL}/{2000 + n + 1}#issuecomment-{7000000000 + 2000 + n + 1} records the boundary {json.dumps(malformed)}")
        self.assertEqual(latest, many.record["since"])
        self.assertEqual(f"{REPO_URL}/{2000 + mid}#issuecomment-{7000000000 + 2000 + mid}", many.record["source"])
        self.assertLessEqual(len(many.stdout.encode("utf-8")), RECORD_BOUND)
        one = read(world(issues=issues[:1], comments={k: v for k, v in list(comments.items())[:1]},
                         clock="2026-12-13T08:00:00Z"))
        # The record does not grow with the hand-overs: two hundred print what one prints, give or take
        # the one name of the malformed boundary and the source's digits.
        self.assertLess(len(many.stdout) - len(one.stdout), 400, many.stdout)


class Failures(Harness):
    """#1649: each gh failure is named, and a read that cannot tell no checkpoint from one unread fails."""

    def test_a_failed_listing_of_the_overnight_issues_fails_the_read(self):
        run = read(world(issues={"error": "HTTP 502 listing issues"}))
        self.assertNamed(run, "the listing of the Overnight issues failed, so no checkpoint was read: ")
        self.assertIn("HTTP 502 listing issues", run.record["failed"])
        self.assertEqual("HTTP 502 listing issues", run.record["issues"]["error"].split(": ")[-1])
        self.assertEqual([], run.record["unread"])

    def test_a_failed_comment_read_with_no_checkpoint_found_fails_the_read(self):
        issues = [overnight(ISSUE), overnight(528, "2026-10-20")]
        run = read(world(issues=issues, comments={str(ISSUE): [[]], "528": {"error": "HTTP 502 reading 528"}}))
        self.assertTrue(run.record["failed"].startswith("no checkpoint was found, and the read failed: "), run.stdout)
        self.assertIn("the hand-overs on #528: ", run.record["failed"])
        self.assertIn("HTTP 502 reading 528", run.record["failed"])

    def test_a_failed_comment_read_beside_a_checkpoint_is_named_unread(self):
        issues = [overnight(ISSUE), overnight(528, "2026-10-20")]
        run = read(world(issues=issues, comments={str(ISSUE): [[handover(ISSUE, 1, CP)]], "528": {"error": "HTTP 502 reading 528"}}))
        self.assertNamed(run, "HTTP 502 reading 528")
        self.assertEqual("", run.record["failed"])
        self.assertEqual(CP, run.record["since"])

    def test_a_listing_that_is_no_json_list_fails_the_read(self):
        # A check fails closed: an object iterates as its keys, matches no title and would read as a
        # backfill with nothing named.
        run = read(world(issues={"total": 3}))
        self.assertNamed(run, "the listing of the Overnight issues failed, so no checkpoint was read: gh printed no JSON list")
        self.assertEqual("", run.record["since"])

    def test_many_failed_comment_reads_beside_a_checkpoint_print_within_the_bound(self):
        # #1649: one unread entry per issue whose comments gh could not read; a night when GitHub fails
        # them all must still print a record a courier can return, naming that something went unread.
        n = 150
        issues = [overnight(ISSUE)] + [overnight(3000 + k, "2026-10-20") for k in range(n)]
        comments = {str(ISSUE): [[handover(ISSUE, 1, CP)]],
                    **{str(3000 + k): {"error": f"HTTP 502 reading comments {k} " + "x" * 150} for k in range(n)}}
        run = read(world(issues=issues, comments=comments))
        self.assertIsNotNone(run.record, run.stdout + run.stderr)
        self.assertEqual(1, run.status)
        self.assertLessEqual(len(run.stdout.encode("utf-8")), RECORD_BOUND)
        self.assertEqual(CP, run.record["since"])
        self.assertEqual(len(run.record["unread"]), run.record["unreadCount"])
        self.assertTrue(run.record["unread"][-1].endswith(f"more went unread, left out to keep the record within {RECORD_BOUND} bytes"), run.record["unread"][-1])
        self.assertIn(f"the hand-overs on #{issues[1]['number']}: ", run.record["unread"][0])
        self.assertEqual(run.stdout, run.written)

    def test_many_failed_comment_reads_with_no_checkpoint_fail_within_the_bound(self):
        n = 150
        issues = [overnight(3000 + k, "2026-10-20") for k in range(n)]
        comments = {str(3000 + k): {"error": f"HTTP 502 reading comments {k} " + "x" * 150} for k in range(n)}
        run = read(world(issues=issues, comments=comments))
        self.assertIsNotNone(run.record, run.stdout + run.stderr)
        self.assertLessEqual(len(run.stdout.encode("utf-8")), RECORD_BOUND)
        self.assertTrue(run.record["failed"].startswith("no checkpoint was found, and the read failed: "), run.stdout[:300])
        self.assertTrue(run.record["failed"].endswith(f"cut to keep the record within {RECORD_BOUND} bytes"))

    def test_one_gh_failure_of_many_comment_reads_names_each_issue_in_one_entry(self):
        # An outage fails every read with one message: each issue is named, in one entry, and nothing
        # is folded.
        n = 150
        issues = [overnight(ISSUE)] + [overnight(3000 + k, "2026-10-20") for k in range(n)]
        comments = {str(ISSUE): [[handover(ISSUE, 1, CP)]],
                    **{str(3000 + k): {"error": "HTTP 502 reading comments"} for k in range(n)}}
        run = read(world(issues=issues, comments=comments))
        self.assertIsNotNone(run.record, run.stdout + run.stderr)
        self.assertEqual(1, run.record["unreadCount"], run.record["unread"])
        entry = run.record["unread"][0]
        self.assertTrue(entry.endswith(": HTTP 502 reading comments"), entry)
        self.assertTrue(all(f"#{3000 + k}," in entry or f"#{3000 + k}:" in entry for k in range(n)), entry)

    def test_a_listing_at_its_limit_is_named(self):
        issues = [overnight(ISSUE)] + [{"number": 10000 + k, "title": "x"} for k in range(1999)]
        run = read(world(issues=issues, comments=checkpoints((ISSUE, [handover(ISSUE, 1, CP)]))))
        self.assertNamed(run, "the listing of the issues returned 2000 at its limit of 2000")

    def test_a_clock_that_failed_is_named(self):
        run = read(world(clock={"error": "date: no clock"}))
        self.assertNamed(run, "the discovery clock: ")
        self.assertIn("no clock", run.record["unread"][0])


class Record(Harness):
    """The record names its step and subject, each list beside its count, and is what the run log holds."""

    def test_the_record_names_its_step_and_the_subject_it_was_asked_about(self):
        run = read(world())
        self.assertEqual(("window", DATE, 0), (run.record["step"], run.record["date"], run.record["issue"]))
        self.assertEqual(len(run.record["listing"]), run.record["listingCount"])
        self.assertEqual(len(run.record["unread"]), run.record["unreadCount"])

    def test_the_run_log_holds_what_was_printed(self):
        run = read(world(comments=checkpoints((ISSUE, [handover(ISSUE, 1, CP)]))))
        self.assertEqual(run.stdout, run.written)
        self.assertTrue(run.record["log"].endswith(f"/.scratch/overnight/log/morning-{DATE}/followups-window.json"))
        # It writes nothing else.
        self.assertEqual([f".scratch/overnight/log/morning-{DATE}/followups-window.json"], run.files)

    def test_bad_arguments_print_no_record(self):
        for arguments in (["--date", "2026-10"], ["--issue", "0"], []):
            with self.subTest(arguments=arguments):
                run = read(world(), *(arguments or ["--repo-only"]))
                self.assertEqual(2, run.status, run.stdout + run.stderr)
                self.assertEqual("", run.stdout)
                self.assertEqual([], run.calls)


# --- the shared fixture -------------------------------------------------------------------------
# The scenarios that write the fixture: a window with a checkpoint, and a backfill with none.
def fixture_records() -> dict:
    runs = {
        "window": read(world(comments=checkpoints((ISSUE, [handover(ISSUE, 1, CP)])))),
        "backfill": read(world()),
    }
    records = {}
    for name, run in runs.items():
        if run.record is None:
            raise AssertionError(f"the {name} scenario printed no record: {run.stdout}{run.stderr}")
        records[name] = json.loads(json.dumps(run.record).replace(run.root, FIXTURE_ROOT))
    return records


class FixtureKeys(unittest.TestCase):
    """morning_tests.mjs serves the fixture's records as the courier's returns; a record the reader
    prints must carry exactly the fixture's keys, so neither side changes a record's shape alone."""

    def test_the_fixture_says_where_it_came_from(self):
        fixture = json.loads(FIXTURE.read_text())
        self.assertIn("follow_ups_reader_tests.py", fixture["note"])

    def test_each_record_the_reader_prints_has_the_fixtures_keys(self):
        fixture = json.loads(FIXTURE.read_text())
        written = fixture_records()
        self.assertEqual(sorted(written), sorted(k for k in fixture if k != "note"))
        for name, record in written.items():
            with self.subTest(record=name):
                self.assertEqual(sorted(fixture[name]), sorted(record),
                                 f"the reader's {name} record and {FIXTURE.name}'s differ in their keys: "
                                 "change the reader, the fixture and morning.js together")
                self.assertEqual(sorted(fixture[name]["issues"]), sorted(record["issues"]))


def write_fixture() -> None:
    note = ("The records tools/follow_ups_reader.py prints, for morning_tests.mjs to serve as the window "
            "courier's returns (#1714). Written by running tools/follow_ups_reader_tests.py "
            "--write-fixture, which runs that companion's fixture scenarios (a window with a checkpoint, "
            "a backfill with none) against its gh and date doubles, with its temporary directory replaced "
            f"by {FIXTURE_ROOT}. That companion's FixtureKeys fails when a record the reader prints and the "
            "one held here differ in a key, so a record's shape changes in the reader, this file and the "
            "script together.")
    FIXTURE.write_text(json.dumps({"note": note, **fixture_records()}, indent=1, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    if sys.argv[1:] == ["--write-fixture"]:
        write_fixture()
        sys.exit(0)
    unittest.main()
