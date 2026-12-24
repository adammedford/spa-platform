#!/usr/bin/env python3
"""Test companion for tools/closing_references.py: which tickets a pull request's description would
close, and whether every one is named by a non-merge commit.

Owner: integrator. Built for #1741, ticket 1 of the spec #1701, whose seams Adam confirmed on
2026-12-14 (#1701, "Decided in a session: the seams").

**The seam is the reader's stdin form.** Every case starts the real file as `python3 -I
tools/closing_references.py` with no arguments and hands it, on standard input, one row's own two
fields, `{"description": ..., "commits": [...]}`. It asserts the exit status, the references on
standard output and the fragment of standard error that names a refusal or why the reader could
not judge. Nothing is imported from the reader, so no case can reach a part of it that its callers
cannot. The lookup form, which reads gh and git, is proved where its caller runs it: in
tools/land_tests.py, through tools/land.sh, and with it the check against GitHub's own list of the
tickets a description closes, which only that form makes (#1713).

**Every row of the shared table runs here** (#745, #1701). .claude/workflows/fixtures/
closing-references.json holds descriptions, the messages of the non-merge commits between the base
and the head, oldest first, and what the rule answers. Each row is one case, named for its index,
stripped to its two input keys; each row marked `locales` runs again under LC_ALL=C.UTF-8, because
the reader reads bytes and never the locale. The table's shape check lives here as well, beside
the rows it guards.

**Each refusal sentence and each status-2 input has a case of its own**, on input that would merge
without the check, so every refusal is seen firing (CODING_STANDARDS.md -> "An assertion must be
able to fail").

Checkout inputs: .claude/workflows/fixtures/closing-references.json

Run: python3 -I tools/closing_references_tests.py
"""

from __future__ import annotations

import json
import pathlib
import subprocess
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
READER = ROOT / "tools" / "closing_references.py"
TABLE = ROOT / ".claude" / "workflows" / "fixtures" / "closing-references.json"
ROWS = json.loads(TABLE.read_text(encoding="utf-8"))["rows"]

# The refusal sentences' fragments, in the stdin form's wording, whose subject is "the description".
OTHER_REPOSITORY = "the owner/repo#n form, the GH-n form or a GitHub issue URL"
LINK = "beside a GitHub issue URL"
UNNAMED = "which no non-merge commit names as #n or issue-n"
REMEDY = "Write Closes #n"


class Outcome:
    def __init__(self, completed: subprocess.CompletedProcess):
        self.status = completed.returncode
        self.stdout = completed.stdout.decode("utf-8", "surrogateescape")
        self.stderr = completed.stderr.decode("utf-8", "surrogateescape")


def judge(payload: object = None, *, raw: bytes | None = None, locale: str = "C",
          arguments: tuple[str, ...] = ()) -> Outcome:
    """Runs the reader with `payload` as JSON, or `raw` as the bytes, on standard input, in an
    environment holding nothing but PATH and LC_ALL."""
    if raw is None:
        raw = json.dumps(payload).encode("utf-8")
    completed = subprocess.run([sys.executable, "-I", str(READER), *arguments], input=raw,
                               capture_output=True, timeout=30,
                               env={"PATH": "/usr/bin:/bin", "LC_ALL": locale})
    return Outcome(completed)


class ReaderTestCase(unittest.TestCase):
    def assertCloses(self, outcome: Outcome, *references: str):
        """Status 0, each reference on a line of its own in order, and nothing on standard error."""
        self.assertEqual(0, outcome.status, outcome.stderr)
        self.assertEqual("".join(f"{reference}\n" for reference in references), outcome.stdout)
        self.assertEqual("", outcome.stderr)

    def assertRefused(self, outcome: Outcome, *fragments: str):
        """Status 1, one line on standard error holding every fragment, and nothing on standard
        output a caller could take for a reference."""
        self.assertEqual(1, outcome.status, outcome.stderr)
        self.assertEqual("", outcome.stdout)
        self.assertEqual(1, outcome.stderr.count("\n"), outcome.stderr)
        self.assertTrue(outcome.stderr.endswith("\n"), outcome.stderr)
        for fragment in fragments:
            self.assertIn(fragment, outcome.stderr)

    def assertUnjudged(self, outcome: Outcome, *fragments: str):
        """Status 2, one line on standard error holding every fragment, and an empty standard
        output."""
        self.assertEqual(2, outcome.status, outcome.stderr)
        self.assertEqual("", outcome.stdout)
        self.assertEqual(1, outcome.stderr.count("\n"), outcome.stderr)
        self.assertTrue(outcome.stderr.endswith("\n"), outcome.stderr)
        for fragment in fragments:
            self.assertIn(fragment, outcome.stderr)


class TableTests(ReaderTestCase):
    """The shared table: its shape here, and one case for each row below."""

    def test_the_shared_table_is_whole(self):
        # A row answers one way, a ticket as digits, and carries no merge: its commits are
        # non-merge messages, so a row that meant a merge would test nothing.
        self.assertGreater(len(ROWS), 0)
        for row in ROWS:
            with self.subTest(why=row.get("why")):
                self.assertEqual({"why", "description", "commits"},
                                 set(row) - {"unnamed", "otherRepository", "link", "locales"})
                self.assertEqual(1, len({"unnamed", "otherRepository", "link"} & set(row)))
                self.assertIs(True, row.get("locales", True))
                self.assertTrue(row["commits"] and all(isinstance(m, str) for m in row["commits"]))
                for n in row.get("unnamed", []):
                    self.assertRegex(n, r"^[0-9]+$")

    def assertRowAnswered(self, row: dict, locale: str = "C"):
        """One row through the stdin form, stripped to its two input keys: the reader's answer the
        row's."""
        outcome = judge({"description": row["description"], "commits": row["commits"]},
                        locale=locale)
        if "otherRepository" in row:
            self.assertRefused(outcome, f"the description closes {row['otherRepository']}, "
                                        f"{OTHER_REPOSITORY}", REMEDY)
        elif "link" in row:
            self.assertRefused(outcome, f"the description closes through a link, {row['link']}, "
                                        f"{LINK}", REMEDY)
        elif row["unnamed"]:
            unnamed = " ".join(f"#{n}" for n in row["unnamed"])
            self.assertRefused(outcome, f"the description closes {unnamed}, {UNNAMED}")
        else:
            self.assertEqual(0, outcome.status, outcome.stderr)
            self.assertEqual("", outcome.stderr)
            for line in outcome.stdout.splitlines():
                self.assertRegex(line, r"^#[0-9]+$")


# One case for each row of the shared table, named for the row's index, which a failure is looked
# up by in the table, as tools/land_tests.py names its own.
for index, row in enumerate(ROWS):
    def test_row(self, row=row):
        self.assertRowAnswered(row)
    test_row.__doc__ = f"Row {index} of {TABLE.name}: {row['why']}."
    setattr(TableTests, f"test_shared_table_row_{index:02d}", test_row)
    # A row marked locales runs again under C.UTF-8, whose classes hold é and, on macOS, a no-break
    # space: the reader reads bytes, so the caller's locale changes nothing.
    if row.get("locales"):
        def test_row_in_utf8(self, row=row):
            self.assertRowAnswered(row, "C.UTF-8")
        test_row_in_utf8.__doc__ = f"Row {index} of {TABLE.name} under C.UTF-8: {row['why']}."
        setattr(TableTests, f"test_shared_table_row_{index:02d}_in_c_utf8", test_row_in_utf8)
        del test_row_in_utf8
del index, row, test_row


class RefusalTests(ReaderTestCase):
    """One case for each sentence the stdin form can refuse with, each on a description that closes
    nothing the rule's other checks would stop, so without its own check it exits 0."""

    def test_the_owner_repo_form_is_refused_though_a_commit_names_the_ticket(self):
        outcome = judge({"description": "Fixes o/r#352", "commits": ["The work for #352"]})
        self.assertRefused(outcome, f"the description closes o/r#352, {OTHER_REPOSITORY}", REMEDY)

    def test_a_link_beside_an_issue_url_is_refused_though_a_commit_names_the_ticket(self):
        outcome = judge({"description": "Fixes [the bug](https://github.com/o/r/issues/352)",
                         "commits": ["The work for #352"]})
        self.assertRefused(outcome, f"the description closes through a link, Fixes [, {LINK}",
                           REMEDY)

    def test_a_ticket_no_commit_names_is_refused(self):
        outcome = judge({"description": "Closes #352", "commits": ["The change under review"]})
        self.assertRefused(outcome, f"the description closes #352, {UNNAMED}",
                           "Name each in the commit that did its work")

    def test_an_empty_range_refuses_every_closing_reference(self):
        # A pull request whose commits are all merges: no non-merge message names anything.
        outcome = judge({"description": "Closes #352\nFixes #35", "commits": []})
        self.assertRefused(outcome, f"the description closes #352 #35, {UNNAMED}")

    def test_an_empty_range_with_nothing_closed_merges(self):
        self.assertCloses(judge({"description": "Ticket: #352", "commits": []}))


class AnswerTests(ReaderTestCase):
    """What the reader prints when the description merges."""

    def test_references_print_in_the_description_order_with_repeats_kept(self):
        outcome = judge({"description": "Fixes #388, closes #35\nResolves #388\nTicket: #9",
                         "commits": ["The work for #35", "Task issue-388: the rest"]})
        self.assertCloses(outcome, "#388", "#35", "#388")

    def test_an_escaped_byte_reads_as_the_byte_git_would_hand_the_lookup_form(self):
        # surrogateescape gives U+DCE9 for the byte 0xE9, which is no word byte, so the keyword
        # after it is a whole word, as row 32 has it for the UTF-8 é; and U+DCFF before issue-352
        # leaves the token whole, so the commit names the ticket.
        outcome = judge({"description": "The \udce9fixes #352 case.",
                         "commits": ["The \udcffissue-352 work"]})
        self.assertCloses(outcome, "#352")


class UnjudgedTests(ReaderTestCase):
    """Input not in the row's shape exits 2, with nothing on standard output."""

    def test_standard_input_that_is_not_json(self):
        self.assertUnjudged(judge(raw=b"Closes #352\n"), "not JSON")

    def test_standard_input_that_is_not_utf8(self):
        self.assertUnjudged(judge(raw=b'{"description": "Closes #352 \xe9", "commits": []}'),
                            "not JSON")

    def test_a_value_that_is_not_an_object(self):
        for payload in (["Closes #352"], "Closes #352", 352, None):
            with self.subTest(payload=payload):
                self.assertUnjudged(judge(payload), "not an object", "description", "commits")

    def test_a_missing_field_is_named(self):
        for payload, missing in (({"commits": []}, "description"),
                                 ({"description": "Closes #352"}, "commits")):
            with self.subTest(missing=missing):
                self.assertUnjudged(judge(payload), f"no {missing}")

    def test_a_description_that_is_not_a_string(self):
        self.assertUnjudged(judge({"description": ["Closes #352"], "commits": []}),
                            "description is not a string")

    def test_commits_that_are_not_a_list(self):
        self.assertUnjudged(judge({"description": "Closes #352", "commits": "the work for #352"}),
                            "the commits are not a list")

    def test_a_message_that_is_not_a_string(self):
        self.assertUnjudged(judge({"description": "Closes #352", "commits": ["#352", 352]}),
                            "commits[1] is not a string")

    def test_an_unknown_key_is_named(self):
        self.assertUnjudged(judge({"description": "Closes #352", "commits": ["#352"],
                                   "parents": []}), "parents")

    def test_a_string_that_does_not_encode_is_named_by_its_field(self):
        # A lone surrogate outside U+DC80 to U+DCFF stands for no byte, so surrogateescape cannot
        # encode it; JSON can still carry it as an escape.
        for payload, field in (({"description": "Closes #352 \ud800", "commits": ["#352"]},
                                "description"),
                               ({"description": "Closes #352", "commits": ["#352", "\udc7f"]},
                                "commits[1]")):
            with self.subTest(field=field):
                self.assertUnjudged(judge(payload), field)


class ArgumentTests(ReaderTestCase):
    """The lookup form's arguments are checked before anything is read. Each case asserts the
    sentence of the check it is for, not the usage every argument error carries, so a form that
    skipped that check would answer with another sentence, or with gh's words once it read.

    Two cases hold values that pass in every position, so only the flags' names stop them: with
    that check removed, the reader would go on to read #7 with gh (#1741's review)."""

    HEAD = "0123456789abcdef0123456789abcdef01234567"

    def test_arguments_in_neither_form(self):
        for arguments in (("--pr", "7"),
                          ("--pr", "7", "--head", "main", "--base", self.HEAD),
                          ("--pr", "7", "--bass", "main", "--head", self.HEAD)):
            with self.subTest(arguments=arguments):
                self.assertUnjudged(judge(raw=b"", arguments=arguments), "is in neither form",
                                    "--pr <number>")

    def test_each_argument_s_value_is_checked(self):
        for arguments, fragment in (
                (("--pr", "seven", "--base", "main", "--head", self.HEAD), "'seven' is not one"),
                (("--pr", "7", "--base", "main", "--head", "0123abc"), "'0123abc' is not one"),
                (("--pr", "7", "--base", "", "--head", self.HEAD),
                 "--base takes the pull request's base branch, and it is empty")):
            with self.subTest(arguments=arguments):
                self.assertUnjudged(judge(raw=b"", arguments=arguments), fragment,
                                    "--pr <number>")


if __name__ == "__main__":
    unittest.main()
