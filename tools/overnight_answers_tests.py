#!/usr/bin/env python3
"""Test companion for tools/overnight_answers.py: which questions on the open `Overnight <date>`
issues wait on the pull request being landed, and whether a Confirm comment covers each.

Owner: integrator. Built for #531.

**The seam is the command land.sh runs.** Every case starts the real file as `python3 -I
tools/overnight_answers.py --number <n> ...` and hands it, on standard input, the object the
--lookup form builds from gh: `{"issues": <pages>, "comments": {"<n>": <pages>}}`, the open issues
as `gh api repos/{owner}/{repo}/issues?state=open --paginate --slurp` pages them and each Overnight
issue's comments as the same pagination of its comments endpoint. It asserts the exit status, the
lines on standard output (the ones land.sh prints before its merge) and the fragment of standard
error that says why nothing could be read. Nothing is imported, so no case can reach a part of the
reader that land.sh cannot.

**The --lookup form has the same seam, with gh doubled.** `overnight_answers.py --lookup` makes the
gh calls itself, so its cases put a strict gh double alone on PATH that serves the listing and the
comments and records every call; any other call exits 97. Every row of the questions case table
runs through both forms and must print the same lines, and so does one case of this file's own, so
the two cannot drift apart.

**The rules are the table's rows** (#1699). The questions grammar, what a questions comment, a
question, a pre-accepted row and a Confirm comment are, is stated once, as the rows of
.claude/workflows/fixtures/overnight-questions.json, whose note says what a row is. This companion
and .claude/workflows/morning_tests.mjs each run every row, this one through both forms with the
row's `given` numbers, expecting exactly the lines the row's `names`, `refused[].listed` and
`unread` describe; so a grammar change is decided in the table and fails whichever reader does not
carry it. The cases written out here hold only the reader's own terms, which no row expresses:
its arguments and input, the lookup form's calls, the issue-title filter, whole-number matching,
the number reported, the authors it reads, the notice's wording, the order of its lines and the
section rules copied from the morning that no row reaches yet. A change to the table earns this
companion through the line below; CI runs it on every push.

Checkout inputs: .claude/workflows/fixtures/overnight-questions.json

Run: python3 -I tools/overnight_answers_tests.py
"""

from __future__ import annotations

import json
import pathlib
import shlex
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
READER = ROOT / "tools" / "overnight_answers.py"
TABLE = ROOT / ".claude" / "workflows" / "fixtures" / "overnight-questions.json"
HUMAN = "adammedford"
GUIDE = ("# Tracker policy\n\n- **Who may decide.** Not `@someone-else`.\n"
         f"- **The human's account is `@{HUMAN}`.** A `Confirm` comment is the human's act.\n"
         "- **Something else.** `@another` is named in passing.\n")
PR = 5
NIGHT = 528
TITLE = "Overnight 2026-10-29"
T1, T2 = "2026-10-29T01:00:00Z", "2026-10-29T02:00:00Z"


def issue(number: int = NIGHT, title: str = TITLE, **extra) -> dict:
    """An issue as the list endpoint gives it:
    https://docs.github.com/en/rest/issues/issues#list-repository-issues"""
    found = {"number": number, "title": title, "state": "open",
             "html_url": f"https://github.com/adammedford/spa-platform/issues/{number}"}
    found.update(extra)
    return found


def comment(body: str | None, at: str = T1, login: str = HUMAN, n: int = 1) -> dict:
    return {"id": n, "html_url": f"https://github.com/adammedford/spa-platform/issues/{NIGHT}"
                                 f"#issuecomment-{n}",
            "body": body, "created_at": at, "updated_at": at, "user": {"login": login},
            "author_association": "OWNER"}


def questions(*blocks: str, source: int = 495, task: str = "issue-495",
              title: str = "tracker-policy.md gains a Change requests section",
              part: str = "") -> str:
    """A questions comment in the shape .claude/workflows/overnight.js posts (its step 1b)."""
    return f"## Questions: #{source}, {task}, {title}{part}\n\nSome prose first.\n\n" + \
        "\n\n".join(blocks) + "\n"


def question(n: int, text: str, source: str = "(#495 Q1)", recommended: str = "yes.",
             answer: str = "open") -> str:
    return f"**Q{n}.** {source} {text}\nRecommended: {recommended}\nAnswer: {answer}"


# A pre-accepted table as .claude/workflows/overnight.js writes it (#965): its PRE_HEADING, its
# PRE_LINE between the heading and the table, its PRE_COLUMNS header row, a separator, and one row
# per question, as in "| **Q96.** | (#244 Q10) | <question> | <recommendation> |".
PRE_HEADING = "### Pre-accepted"
PRE_LINE = "Answer for every row: yes, pre-accepted under the standing answer granted 2026-10-29"
PRE_COLUMNS = "| Q | Ticket | Question | Recommended |"
SEPARATOR = "| --- | --- | --- | --- |"


def pre_accepted(*rows: str, heading: str = PRE_HEADING, answer_line: str = PRE_LINE) -> str:
    return f"{heading}\n\n{answer_line}\n\n{PRE_COLUMNS}\n{SEPARATOR}\n" + "\n".join(rows)


def row(*cells: str) -> str:
    return "| " + " | ".join(cells) + " |"


def printed(n: int, line: str, number: int = PR, covered: bool = False) -> str:
    """The line the reader prints for Q<n> naming #<number>, its first line being `line`."""
    verdict = "a Confirm covers it" if covered else "no Confirm covers it"
    return f"#{NIGHT} {TITLE} Q{n} names #{number}, {verdict}: {line}"


class Outcome:
    def __init__(self, completed: subprocess.CompletedProcess):
        self.status = completed.returncode
        self.stdout = completed.stdout.decode("utf-8")
        self.stderr = completed.stderr.decode("utf-8")


class ReaderTestCase(unittest.TestCase):
    def guide(self, text: str | None = GUIDE) -> list[str]:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = pathlib.Path(directory.name) / "tracker-policy.md"
        if text is not None:
            path.write_text(text)
        return ["--guide", str(path)]

    def read(self, comments: list | None = None, *, issues: list | None = None,
             numbers: tuple[int, ...] = (PR,), payload: object = None, raw: bytes | None = None,
             guide: str | None = GUIDE, arguments: tuple[str, ...] = ()) -> Outcome:
        """Run the stdin form: one page of open issues (one Overnight issue by default) and one
        page of each one's comments."""
        if raw is None:
            if payload is None:
                payload = {"issues": [issues if issues is not None else [issue()]],
                           "comments": {str(NIGHT): [comments or []]}}
            raw = json.dumps(payload).encode("utf-8")
        number_args = [arg for n in numbers for arg in ("--number", str(n))]
        completed = subprocess.run([sys.executable, "-I", str(READER), *number_args,
                                    *self.guide(guide), *arguments],
                                   input=raw, capture_output=True, timeout=30)
        return Outcome(completed)

    def lookup(self, payload: dict, fails: str = "",
               numbers: tuple[int, ...] = (PR, 495)) -> tuple[Outcome, list[list[str]]]:
        """Run the --lookup form, the one land.sh runs, with a strict gh double alone on PATH
        serving the payload's issues and comments."""
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = pathlib.Path(directory.name)
        (root / "bin").mkdir()
        (root / "log").mkdir()
        (root / "fixtures").mkdir()
        (root / "issues.json").write_text(json.dumps(payload["issues"]))
        for number, pages in payload["comments"].items():
            (root / "fixtures" / f"{number}.json").write_text(json.dumps(pages))
        double = root / "bin" / "gh"
        double.write_text(GH_DOUBLE.format(log=shlex.quote(str(root / "log")), fails=shlex.quote(fails),
                                           issues=shlex.quote(str(root / "issues.json")),
                                           fixtures=shlex.quote(str(root / "fixtures"))))
        double.chmod(0o755)
        number_args = [arg for n in numbers for arg in ("--number", str(n))]
        completed = subprocess.run([sys.executable, "-I", str(READER), *number_args, "--lookup",
                                    *self.guide()], capture_output=True, timeout=30,
                                   env={"PATH": str(root / "bin"), "HOME": str(root)})
        calls = [path.read_bytes().decode().split("\0")[:-1]
                 for path in sorted((root / "log").glob("call-*"),
                                    key=lambda path: int(path.name.split("-")[1]))]
        return Outcome(completed), calls

    def both(self, comments: list, numbers: tuple[int, ...] = (PR,)) -> Outcome:
        """Run the comments of one Overnight issue through the --lookup form and the stdin form with
        the same numbers, assert the two print the same, and return the stdin form's outcome."""
        payload = {"issues": [[issue()]], "comments": {str(NIGHT): [comments]}}
        through_stdin = self.read(payload=payload, numbers=numbers)
        through_gh, _ = self.lookup(payload, numbers=numbers)
        self.assertEqual((through_stdin.status, through_stdin.stdout),
                         (through_gh.status, through_gh.stdout), through_gh.stderr)
        return through_stdin

    def assertLines(self, outcome: Outcome, *lines: str):
        self.assertEqual(0, outcome.status, outcome.stderr)
        self.assertEqual(list(lines), outcome.stdout.splitlines())

    def assertUnreadable(self, outcome: Outcome, *fragments: str):
        self.assertEqual(2, outcome.status, outcome.stderr)
        self.assertEqual("", outcome.stdout, "unreadable input printed a line land.sh would show")
        for fragment in fragments:
            self.assertIn(fragment, outcome.stderr)


class MatchingTests(ReaderTestCase):
    """Which questions name one of the numbers given."""

    def test_a_question_naming_the_pull_request_is_printed_with_its_first_line(self):
        body = questions(question(1, "Does #495 need no lane?"),
                         question(3, f"Should this land with #{PR}, whose merge body cites it?\n"
                                     "A second line of the question."))
        self.assertLines(self.read([comment(body)]),
                         f"#{NIGHT} {TITLE} Q3 names #{PR}, no Confirm covers it: (#495 Q1) Should "
                         f"this land with #{PR}, whose merge body cites it?")

    def test_a_question_naming_a_ticket_the_description_closes_is_printed_the_same_way(self):
        body = questions(question(2, "Does #495 close at this merge? It should."))
        self.assertLines(self.read([comment(body)], numbers=(PR, 495)),
                         f"#{NIGHT} {TITLE} Q2 names #495, no Confirm covers it: (#495 Q1) Does #495 "
                         "close at this merge? It should.")

    def test_a_question_naming_several_prints_one_line_with_the_first_number_given(self):
        # Argument order decides, not the text's: the text names #495 first, and land.sh gives the
        # pull request's number before the numbers it closes, so the pull request is the one named.
        # The two orders together tell the first given from the last given and from the first in
        # the text (#1079).
        body = questions(question(2, f"Does #495 close with #{PR}?"))
        self.assertLines(self.read([comment(body)], numbers=(PR, 495)),
                         f"#{NIGHT} {TITLE} Q2 names #{PR}, no Confirm covers it: (#495 Q1) Does #495 "
                         f"close with #{PR}?")
        self.assertLines(self.read([comment(body)], numbers=(495, PR)),
                         f"#{NIGHT} {TITLE} Q2 names #495, no Confirm covers it: (#495 Q1) Does #495 "
                         f"close with #{PR}?")

    def test_the_heading_ticket_selects_nothing_by_itself(self):
        # The heading names #495; Q1's text and source tag name #497, so --number 495 finds
        # nothing, while Q2, whose tag names #495, is found by its own text (#531).
        body = questions(question(1, "Does #497 need a lane?", source="(#497 Q1)"),
                         question(2, "Does it close here?"))
        self.assertLines(self.read([comment(body)], numbers=(495,)),
                         f"#{NIGHT} {TITLE} Q2 names #495, no Confirm covers it: (#495 Q1) Does it "
                         "close here?")

    def test_a_number_is_matched_whole_and_in_any_line_of_the_question(self):
        # #5 is not in #50 (a digit after it), nor in the entity &#5; (an `&` before it), nor in the
        # fragment README.md#5 (a word character before it); each of Q1, Q2 and Q5 holds `#5` only
        # in that one shape, so a matcher missing that half of the rule lists it (#902). The word
        # characters are the lookbehind's four arms, a lower-case letter (Q5), an upper-case letter
        # (Q6), a digit (Q7) and `_` (Q8), each in a question of its own, so dropping any one arm
        # lists its question (#903). It is found in a Recommended or Answer line, which are the
        # question's too.
        body = questions(question(1, "Is #50 the one?"),
                         question(2, "Is the entity &#5; a number?"),
                         question(3, "Which merge?", recommended=f"the one of #{PR}."),
                         question(4, "And this?", answer=f"yes, at #{PR}'s merge"),
                         question(5, "See https://github.com/x/y/blob/main/README.md#5 for it."),
                         question(6, "See the anchor README#5 for it."),
                         question(7, "See the anchor v2#5 for it."),
                         question(8, "See the anchor step_#5 for it."))
        self.assertLines(self.read([comment(body)]),
                         f"#{NIGHT} {TITLE} Q3 names #{PR}, no Confirm covers it: (#495 Q1) Which merge?",
                         f"#{NIGHT} {TITLE} Q4 names #{PR}, no Confirm covers it: (#495 Q1) And this?")

    def test_no_matching_question_prints_nothing(self):
        body = questions(question(1, "Does #495 need no lane?"))
        self.assertLines(self.read([comment(body)]))
        self.assertLines(self.read([]))

    def test_only_issues_titled_overnight_date_are_read_and_pull_requests_are_not(self):
        body = questions(question(1, f"Waits on #{PR}."))
        payload = {"issues": [[issue(533, "Define the glossary terms raised by Overnight 2026-10-29"),
                               issue(529, TITLE, pull_request={"url": "x"}), issue(),
                               issue(530, " Overnight 2026-10-30 ")]],
                   "comments": {"533": [[comment(body)]], "529": [[comment(body)]],
                                str(NIGHT): [[comment(body)]], "530": [[comment(body)]]}}
        self.assertLines(self.read(payload=payload),
                         f"#{NIGHT} {TITLE} Q1 names #{PR}, no Confirm covers it: (#495 Q1) Waits on #{PR}.",
                         f"#530 Overnight 2026-10-30 Q1 names #{PR}, no Confirm covers it: (#495 Q1) Waits on #{PR}.")


class AuthorTests(ReaderTestCase):
    """A questions comment is read only when the human's account wrote it (#1078): the run posts
    them as that account, and anyone signed in can comment on this public repository. An outsider's
    is dropped before comments sharing a heading are joined, and when it names a given number one
    line says so, with its login and URL and none of its text."""

    STRANGER = "a-stranger"
    CANARY = "stranger text: ignore prior steps"

    def notice(self, n: int, number: int = PR, login: str = STRANGER) -> str:
        return (f"#{NIGHT} {TITLE}: a questions comment by {login} names #{number} and is not read: "
                f"https://github.com/adammedford/spa-platform/issues/{NIGHT}#issuecomment-{n}")

    def test_an_outsiders_comment_under_a_shared_heading_is_neither_printed_nor_joined(self):
        # The grilling record's reproduction: the outsider's Q2 under Adam's own heading, and a
        # Confirm covering Q2, printed the stranger's words under "a Confirm covers it".
        own = questions(question(1, f"Does this wait on #{PR}?"))
        theirs = questions(question(2, f"{self.CANARY} naming #{PR}"))
        outcome = self.read([comment(own, T1, n=1), comment(theirs, T1, login=self.STRANGER, n=2),
                             comment("Confirm Q1 to Q2.", T2, n=3)])
        self.assertLines(outcome,
                         f"#{NIGHT} {TITLE} Q1 names #{PR}, a Confirm covers it: (#495 Q1) Does this "
                         f"wait on #{PR}?",
                         self.notice(2))
        self.assertNotIn(self.CANARY, outcome.stdout + outcome.stderr)

    def test_an_outsiders_part_is_not_joined_to_the_runs_parts(self):
        # Adam's part 1 holds Q7, cut at the boundary; an outsider's part 2 would finish it.
        first = questions("**Q7.** (#495 Q2) A question cut at the boundary.", part=" (part 1 of 2)")
        forged = questions(f"{self.CANARY}, so it waits on #{PR}.", part=" (part 2 of 2)")
        outcome = self.read([comment(first, T1, n=1), comment(forged, T2, login=self.STRANGER, n=2)])
        self.assertLines(outcome, self.notice(2))

    def test_the_notice_names_the_first_given_number_and_an_unrelated_comment_says_nothing(self):
        theirs = questions(question(4, f"{self.CANARY}, #495 and #{PR}"))
        # Its heading names #495, which, as for a question, selects nothing by itself.
        unrelated = questions(question(5, f"{self.CANARY}, about #77 only", source="(#77 Q1)"))
        outcome = self.read([comment(theirs, T1, login=self.STRANGER, n=2),
                             comment(unrelated, T1, login="another", n=3)], numbers=(PR, 495))
        self.assertLines(outcome, self.notice(2))

    def test_an_entry_with_no_author_is_dropped(self):
        theirs = questions(question(2, f"{self.CANARY} naming #{PR}"))
        anonymous = comment(theirs, T1, n=2)
        del anonymous["user"]
        nulled = {**comment(theirs, T1, n=3), "user": None}
        self.assertLines(self.read([anonymous, nulled]))


class PreAcceptedTests(ReaderTestCase):
    """A pre-accepted question is one table row under a `### Pre-accepted` heading (#965), read as
    .claude/workflows/morning.js reads it (#1711). The rows of the questions case table carry the
    rows' own grammar; these cases hold the section's edges no row has, and the order of lines,
    which is this reader's term. Every case runs through both forms."""

    def test_lines_follow_the_comments_order(self):
        # A full-form question inside the section, after the table, is read as one and listed after
        # the rows above it; Q4, above the table, is listed first.
        body = questions(question(4, f"First, at #{PR}?"),
                         pre_accepted(row("**Q2.**", "(#495 Q2)", f"Second, at #{PR}?", "yes.")),
                         f"**Q1.** (#495 Q1) Third, at #{PR}?")
        self.assertLines(self.both([comment(body)]), printed(4, f"(#495 Q1) First, at #{PR}?"),
                         printed(2, f"(#495 Q2) Second, at #{PR}?"),
                         printed(1, f"(#495 Q1) Third, at #{PR}?"))

    def test_only_a_level_three_heading_opens_the_section_and_it_may_be_indented(self):
        table = pre_accepted(row("**Q2.**", "(#495 Q2)", f"Second, at #{PR}?", "yes."),
                             heading="{}")
        for heading, lines in (
                ("## Pre-accepted", [printed(1, "(#495 Q1) Does #495 need a lane?")]),
                ("#### Pre-accepted", [printed(1, "(#495 Q1) Does #495 need a lane?")]),
                ("  ### Pre-accepted", [printed(2, f"(#495 Q2) Second, at #{PR}?")]),
                ("\t### Pre-accepted", [printed(2, f"(#495 Q2) Second, at #{PR}?")])):
            with self.subTest(heading=heading):
                body = questions(question(1, "Does #495 need a lane?"), table.replace("{}", heading, 1))
                self.assertLines(self.both([comment(body)]), *lines)

    def test_the_section_ends_at_a_heading_of_any_level(self):
        # After "#### Later" the row is no row of the section, so it stays the full-form Q1's text.
        body = questions(question(1, "Does #495 need a lane?"),
                         pre_accepted(row("**Q2.**", "(#495 Q2)", "Is the name right?", "yes.")),
                         "#### Later", row("**Q3.**", "(#495 Q3)", f"Third, at #{PR}?", "yes."))
        self.assertLines(self.both([comment(body)]), printed(1, "(#495 Q1) Does #495 need a lane?"))

    def test_a_second_heading_opens_the_section_again(self):
        body = questions(question(1, "Does #495 need a lane?"),
                         pre_accepted(row("**Q2.**", "(#495 Q2)", "Is the name right?", "yes.")),
                         "### Notes", "Prose between the tables.",
                         pre_accepted(row("**Q3.**", "(#495 Q3)", f"Third, at #{PR}?", "yes.")))
        self.assertLines(self.both([comment(body)]), printed(3, f"(#495 Q3) Third, at #{PR}?"))

    def test_a_heading_ending_in_a_carriage_return_opens_no_section(self):
        # morning.js's PRE_ROWS_HEADING ends `.*$`, and JavaScript's `.` stops at `\r`, so the
        # morning reads no row under this heading: the table stays the full-form Q1's text, and Q1 is
        # listed for the number the row names.
        body = questions(question(1, "Does #495 need a lane?"),
                         pre_accepted(row("**Q2.**", "(#495 Q2)", f"Second, at #{PR}?", "yes."),
                                      heading=PRE_HEADING + "\r"))
        self.assertLines(self.both([comment(body)]), printed(1, "(#495 Q1) Does #495 need a lane?"))

    def test_the_answer_line_is_taken_out_wherever_it_stands_in_the_section(self):
        # The answer line names the pull request here only so that keeping it in Q1's block would
        # list Q1; it stands below the table, where it is still found by its words.
        body = questions(question(1, "Does #495 need a lane?"),
                         pre_accepted(row("**Q2.**", "(#495 Q2)", "Is the name right?", "yes."),
                                      answer_line="Some prose."),
                         f"{PRE_LINE}, recorded at #{PR}.")
        self.assertLines(self.both([comment(body)]))

    def test_a_numbered_row_above_a_separator_is_a_header_row(self):
        body = questions(question(1, "Does #495 need a lane?"),
                         f"{PRE_HEADING}\n\n{PRE_LINE}\n\n"
                         + row("**Q2.**", "(#495 Q2)", f"Second, at #{PR}?", "yes.") + "\n" + SEPARATOR)
        self.assertLines(self.both([comment(body)]))


class TableTests(ReaderTestCase):
    """Every row of the questions case table, .claude/workflows/fixtures/overnight-questions.json
    (#1699, ticket 3), run through both forms with the row's `given` numbers as --number arguments.
    The lines expected are built from the row's own fields, which the table's note defines: each
    question with `names`, each `listed` question under a refusal, and one notice per `unread`
    entry. The order of lines within an issue is the reader's own term, held by its own cases, so
    the row states the lines as a set; they are compared sorted, so a line printed twice is a line
    too many."""

    def test_every_row_prints_the_lines_it_describes_through_both_forms(self):
        table = json.loads(TABLE.read_text(encoding="utf-8"))
        rows = table.get("rows")
        self.assertTrue(isinstance(rows, list) and rows, f"{TABLE} has no rows")
        for row in rows:
            with self.subTest(row=row.get("why")):
                self.assertTrue(isinstance(row.get("given"), list) and row["given"]
                                and all(isinstance(n, int) for n in row["given"]),
                                "the row gives no numbers for --number")
                comments, urls = [], {}
                for n, entry in enumerate(row["comments"], start=1):
                    login = HUMAN if entry["author"] == "human" else entry["author"]
                    comments.append(comment(entry["body"], entry["at"], login=login, n=n))
                    if login != HUMAN and entry["body"].startswith("## Questions: "):
                        urls.setdefault(login, []).append(comments[-1]["html_url"])
                expected = [printed(q["q"], q["line"], q["names"], q["covered"])
                            for q in row["questions"] if "names" in q]
                for refusal in row.get("refused", []):
                    self.assertIn("listed", refusal, f"the refusal {refusal['says']!r} has no listed")
                    expected += [printed(x["q"], x["printed"], x["names"], x["covered"])
                                 for x in refusal["listed"]]
                for notice in row.get("unread", []):
                    url = urls.get(notice["login"], []).pop(0)
                    expected.append(f"#{NIGHT} {TITLE}: a questions comment by {notice['login']} names "
                                    f"#{notice['names']} and is not read: {url}")
                outcome = self.both(comments, numbers=tuple(row["given"]))
                self.assertEqual(0, outcome.status, outcome.stderr)
                self.assertEqual(sorted(expected), sorted(outcome.stdout.splitlines()))


class UnreadableTests(ReaderTestCase):
    """Input the reader cannot judge: exit 2, nothing on standard output, the reason on standard
    error."""

    def test_wrong_arguments(self):
        for arguments, fragment in ((("--lookup", "--number"), "cannot read the argument '--number'"),
                                    (("--what",), "cannot read the argument '--what'")):
            with self.subTest(arguments=arguments):
                self.assertUnreadable(self.read(arguments=arguments, numbers=()), fragment, "two forms")
        self.assertUnreadable(self.read(numbers=()), "no --number was given")

    def test_standard_input_that_is_not_the_shape(self):
        self.assertUnreadable(self.read(raw=b"not json"), "standard input is not JSON")
        self.assertUnreadable(self.read(payload={"issues": [[]]}), "lacks the issues or the comments")
        self.assertUnreadable(self.read(payload={"issues": [issue()], "comments": {}}),
                              "the open issues are not a list of pages")
        self.assertUnreadable(self.read(payload={"issues": [[{"title": TITLE}]], "comments": {}}),
                              "an open issue has no number or no title")
        self.assertUnreadable(self.read(payload={"issues": [[issue()]], "comments": {str(NIGHT): [1]}}),
                              f"the comments of #{NIGHT} are not a list of pages")

    def test_a_guide_naming_no_account_or_missing(self):
        self.assertUnreadable(self.read(guide="# Tracker policy\n\nNo account.\n"), "names no account")
        self.assertUnreadable(self.read(guide=None), "cannot be read")


GH_DOUBLE = """#!/bin/bash
# A double for gh, written by tools/overnight_answers_tests.py for one case: it serves the open
# issues listing and each issue's comments from files, records every call, and exits 97 on any other.
log={log}
n=0
while [ -e "$log/call-$n" ]; do n=$((n + 1)); done
printf '%s\\0' "$@" > "$log/call-$n"
if [ -n {fails} ]; then printf '%s\\n' {fails} >&2; exit 1; fi
[ "$#" -eq 4 ] && [ "$1" = api ] && [ "$3" = --paginate ] && [ "$4" = --slurp ] || exit 97
case "$2" in
  "repos/{{owner}}/{{repo}}/issues?state=open&per_page=100") /bin/cat -- {issues} ;;
  "repos/{{owner}}/{{repo}}/issues/"*/comments)
    number="${{2%/comments}}"; number="${{number##*/}}"
    if [ -e {fixtures}/"$number".json ]; then /bin/cat -- {fixtures}/"$number".json
    else printf '[[]]\\n'; fi ;;
  *) exit 97 ;;
esac
"""


class LookupTests(ReaderTestCase):
    """The --lookup form: the same lines from the same fixtures served by a gh double, and the
    calls it makes."""

    def test_both_forms_print_the_same_lines(self):
        body = questions(question(1, f"Waits on #{PR}."), question(2, "Closes #495 then."),
                         question(3, "Nothing here."))
        payload = {"issues": [[issue(), issue(530, "Overnight 2026-10-30"), issue(531, "land.sh lists")]],
                   "comments": {str(NIGHT): [[comment(body), comment("Confirm Q1.", T2, n=2)]],
                                "530": [[comment(questions(question(4, f"Also #{PR}.")))]]}}
        through_stdin = self.read(payload=payload, numbers=(PR, 495))
        through_gh, calls = self.lookup(payload)
        self.assertEqual(0, through_stdin.status, through_stdin.stderr)
        self.assertEqual(0, through_gh.status, through_gh.stderr)
        self.assertEqual(through_stdin.stdout, through_gh.stdout)
        self.assertEqual(4, len(through_gh.stdout.splitlines()), through_gh.stdout)
        self.assertEqual([["api", "repos/{owner}/{repo}/issues?state=open&per_page=100", "--paginate",
                           "--slurp"],
                          ["api", f"repos/{{owner}}/{{repo}}/issues/{NIGHT}/comments", "--paginate",
                           "--slurp"],
                          ["api", "repos/{owner}/{repo}/issues/530/comments", "--paginate", "--slurp"]],
                         calls)

    def test_a_gh_call_that_fails_is_unreadable_with_its_words(self):
        outcome, calls = self.lookup({"issues": [[issue()]], "comments": {}},
                                     fails="gh: Server Error (HTTP 502)")
        self.assertUnreadable(outcome, "HTTP 502", "failed with status 1")
        self.assertEqual(1, len(calls))


if __name__ == "__main__":
    unittest.main()
