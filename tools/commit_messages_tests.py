#!/usr/bin/env python3
"""Test companion for tools/commit_messages.py: later dates and closing references, judged on disk
(#1742).

Owner: integrator. Built under ticket 6 of spec #1694, at its second seam (#1694, "Decided in a
session: the seams"): the reader is run as its courier runs it, `python3 -I tools/commit_messages.py
...`, and nothing in it is imported, so no case reaches a part of it the courier cannot.

**A strict gh double alone on PATH, and a real git.** Each case builds a throwaway repository with
the commits it names and a bin directory that is the whole of its PATH: the double, which answers
only `gh pr view <number> --json body` for the case's pull request and exits 97 on any other call,
and a wrapper that runs this machine's git.

**The real closing-reference reader answers** (#1701 Q1). References, a refusal and an answer it could
not judge are each carried whole into the record. None of the shared table's rows runs here. The case
that asks which bytes that reader is given runs a copy of the reader under test beside a
closing_references.py that saves its standard input and then runs the real one.

**The later-date cases** are #525's, moved here from review-queue_tests.mjs with the rule: the quote is
the sentence and not the line, one sentence's date counts once, and what is no date is none.

**The shared fixture.** .claude/workflows/fixtures/commit-messages.json holds the records
review-queue_tests.mjs serves as the courier's returns. FixtureKeys runs the scenarios that wrote it
and fails when a record the reader prints has a key the fixture's lacks, or the reverse.
`--write-fixture` rewrites it from those scenarios.

Checkout inputs: .claude/workflows/fixtures/commit-messages.json tools/closing_references.py

Run: python3 -I tools/commit_messages_tests.py
"""

from __future__ import annotations

import json
import os
import pathlib
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
READER = ROOT / "tools" / "commit_messages.py"
CLOSING_READER = ROOT / "tools" / "closing_references.py"
FIXTURE = ROOT / ".claude" / "workflows" / "fixtures" / "commit-messages.json"
# The temporary directory a fixture record names is replaced by this, so the fixture is stable.
FIXTURE_ROOT = "/tmp/commit-messages-fixture"
GIT = shutil.which("git")

PR = 601
DATE = "2026-10-21"
LATER = "#44's was re-checked on 2026-10-22, a day after the run."

DOUBLE = """#!{python} -I
# A double for gh, written by tools/commit_messages_tests.py for one case.
import json, os, sys
world = json.load(open(os.environ["WORLD"]))
if sys.argv[1:] != ["pr", "view", world["pr"], "--json", "body"]:
    sys.stderr.write("double: unexpected call " + json.dumps(sys.argv[1:]) + "\\n")
    sys.exit(97)
if "error" in world:
    sys.stderr.write(world["error"] + "\\n")
    sys.exit(1)
sys.stdout.write(world["answer"] + "\\n")
"""
# Beside a copy of the reader under test: saves what it is given, then is the real reader.
SAVING_READER = """import pathlib, subprocess, sys
given = sys.stdin.buffer.read()
pathlib.Path(__file__).with_name("given.json").write_bytes(given)
sys.exit(subprocess.run([sys.executable, "-I", {real!r}], input=given).returncode)
"""


class Commit:
    """A commit of the case's branch: its message as bytes, and whether it is a merge."""

    def __init__(self, message: str | bytes, merge: bool = False):
        self.message = message.encode("utf-8") if isinstance(message, str) else message
        self.merge = merge


class Case:
    """A throwaway repository whose branch holds `commits`, oldest first, after its fork point."""

    def __init__(self, directory: str, commits: list[Commit]):
        self.root = pathlib.Path(directory).resolve()
        self.repo, self.bin = self.root / "repo", self.root / "bin"
        self.repo.mkdir()
        self.bin.mkdir()
        (self.bin / "gh").write_text(DOUBLE.format(python=sys.executable))
        (self.bin / "git").write_text(f'#!/bin/sh\nexec {shlex.quote(GIT)} "$@"\n')
        for tool in ("gh", "git"):
            (self.bin / tool).chmod(0o755)
        self.env = {"PATH": str(self.bin), "HOME": str(self.root), "LC_ALL": "C",
                    "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
                    "WORLD": str(self.root / "world.json")}
        self.git("init", "-q")
        self.tree = self.git("mktree")
        # Each merge's second parent, behind the fork point, so a merge adds no commit but itself.
        side = self.commit(b"The first commit, for #41\n")
        self.fork = self.commit(b"The fork point, for #41\n", side)
        self.shas: list[str] = []
        self.head = self.fork
        for commit in commits:
            self.head = self.commit(commit.message, self.head, *([side] if commit.merge else []))
            self.shas.append(self.head)

    def git(self, *arguments: str, stdin: bytes = b"") -> str:
        return subprocess.run([GIT, *arguments], cwd=self.repo, env=self.env, input=stdin, check=True,
                              stdout=subprocess.PIPE).stdout.decode().strip()

    def commit(self, message: bytes, *parents: str) -> str:
        # The object is written whole: `git commit-tree` rewrites a message that is not UTF-8.
        who = "t <t@t> 1760000000 +0000"
        header = "".join([f"tree {self.tree}\n", *(f"parent {p}\n" for p in parents),
                          f"author {who}\ncommitter {who}\n\n"])
        return self.git("hash-object", "-t", "commit", "-w", "--stdin", stdin=header.encode() + message)

    def run(self, description: str | None = "", *, answer: str | None = None, error: str = "",
            reader: pathlib.Path = READER, **changed: str) -> "Run":
        world = {"pr": str(PR), "answer": json.dumps({"body": description}) if answer is None else answer}
        if error:
            world["error"] = error
        (self.root / "world.json").write_text(json.dumps(world))
        given = {"repo": str(self.repo), "pr": str(PR), "fork": self.fork, "head": self.head, "date": DATE,
                 **changed}
        return Run(subprocess.run(
            [sys.executable, "-I", str(reader), *(a for k, v in given.items() for a in (f"--{k}", v))],
            cwd=self.root, env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120), self)


class Run:
    def __init__(self, completed: subprocess.CompletedProcess, case: Case):
        self.status = completed.returncode
        self.stdout = completed.stdout
        self.stderr = completed.stderr.decode("utf-8", "replace")
        lines = self.stdout.splitlines()
        self.record = json.loads(lines[0]) if len(lines) == 1 else None
        self.files = sorted(str(f.relative_to(case.repo)) for f in case.repo.rglob("*")
                            if f.is_file() and ".git" not in f.relative_to(case.repo).parts)
        self.written = (case.repo / self.files[0]).read_bytes() if len(self.files) == 1 else None


class Harness(unittest.TestCase):
    def case(self, *commits: str | bytes | Commit) -> Case:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return Case(directory.name, [c if isinstance(c, Commit) else Commit(c) for c in commits])

    def assertDates(self, run: Run, *expected: tuple[str, str, str]) -> None:
        self.assertIsNotNone(run.record, run.stderr)
        self.assertEqual([{"where": w, "date": d, "quote": q} for w, d, q in expected], run.record["laterDates"])
        self.assertEqual(len(expected), run.record["laterDatesCount"])

    def assertClosing(self, run: Run, closing: str, references: list[str], status: int) -> None:
        self.assertIsNotNone(run.record, run.stderr)
        self.assertEqual((closing, references, len(references), status),
                         (run.record["closing"], run.record["references"], run.record["referencesCount"], run.status),
                         run.record["closingSaid"])


class LaterDates(Harness):
    """#525: a date later than the run's, 2026-10-21 here, in the description or a commit message."""

    BODY = "the pull request description"

    def test_the_description_gives_the_sentence_and_not_its_line(self):
        run = self.case("Task x").run(f"Lands the fix.\r\n\r\nThe record holds. {LATER} Nothing else changed.\r\n")
        self.assertDates(run, (self.BODY, "2026-10-22", LATER))
        self.assertEqual(0, run.status)

    def test_each_commit_message_is_read_a_merges_included(self):
        case = self.case("Task x: lands it\n\nVerified green on 2027-01-02 by the check.\n",
                         Commit("Merge task y\n\n  Checked 2026-10-25 \n", merge=True), "Done on 2026-10-19\n")
        self.assertDates(case.run(),
                         (f"the commit message of {case.shas[0]}", "2027-01-02", "Verified green on 2027-01-02 by the check."),
                         (f"the commit message of {case.shas[1]}", "2026-10-25", "Checked 2026-10-25"))

    def test_the_runs_own_date_and_an_earlier_one_are_none(self):
        self.assertDates(self.case("Task x: done on 2026-10-19").run("Checked on 2026-10-21. Filed 2026-10-20."))

    def test_the_same_date_in_one_sentence_counts_once_and_in_two_texts_twice(self):
        said = "Ran it on 2026-10-25 and again on 2026-10-25."
        case = self.case(said)
        self.assertDates(case.run(said), (self.BODY, "2026-10-25", said),
                         (f"the commit message of {case.shas[0]}", "2026-10-25", said))

    def test_what_is_no_date_is_none(self):
        self.assertDates(self.case("Task x").run(
            "Not dates: 2026-13-01, 2026-11-32, 2026-00-10, 2026-11-00, 12026-10-30, 2026-10-301 and "
            "\u0662\u0660\u0662\u0667-10-30."))

    def test_a_quote_holding_a_byte_that_is_not_utf_8_prints_as_a_character(self):
        case = self.case(b"Caf\xe9 checked on 2026-10-25\n")
        run = case.run()
        self.assertDates(run, (f"the commit message of {case.shas[0]}", "2026-10-25", "Caf\ufffd checked on 2026-10-25"))
        run.stdout.decode("ascii")


class ClosingReferences(Harness):
    """The real closing-reference reader's answer, carried whole."""

    def test_references_a_commit_names_are_carried_in_the_descriptions_order(self):
        run = self.case("Task issue-43: lands it", "The rest, for #42").run("Closes #43\nfixes #42\nCloses #43")
        self.assertClosing(run, "references", ["#43", "#42", "#43"], 0)
        self.assertEqual("", run.record["closingSaid"])

    def test_a_description_that_closes_nothing_is_read_whole(self):
        self.assertClosing(self.case("Task x").run("Advances #47."), "references", [], 0)

    def test_an_empty_description_closes_nothing(self):
        self.assertClosing(self.case("Task x").run(answer='{"body": ""}'), "references", [], 0)

    def test_a_refusal_is_carried_as_that_reader_words_it(self):
        description, messages = "Closes #41 and closes #42", ["Task x: for #42"]
        run = self.case(*messages).run(description)
        direct = subprocess.run([sys.executable, "-I", str(CLOSING_READER)], capture_output=True, text=True,
                                input=json.dumps({"description": description, "commits": messages}))
        self.assertEqual(1, direct.returncode, direct.stderr)
        self.assertClosing(run, "refused", [], 1)
        self.assertEqual(direct.stderr.rstrip("\n"), run.record["closingSaid"])
        self.assertIn("closes #41, which no non-merge commit", run.record["closingSaid"])
        self.assertEqual("", run.record["failed"])

    def test_a_description_that_reader_cannot_judge_is_unjudged(self):
        # gh's JSON can escape a lone surrogate that stands for no byte, which the stdin form refuses.
        run = self.case("Task x").run(answer='{"body": "Closes #41 \\ud800"}')
        self.assertClosing(run, "unjudged", [], 1)
        self.assertIn("description holds a lone surrogate", run.record["closingSaid"])
        self.assertEqual("", run.record["failed"])

    def test_a_merges_message_names_no_ticket(self):
        merge = Commit("Merge task x\n\nTicket: #41", merge=True)
        self.assertClosing(self.case("Task x: lands it", merge).run("Closes #41"), "refused", [], 1)
        self.assertClosing(self.case("Task x: for #41", merge).run("Closes #41"), "references", ["#41"], 0)

    def beside(self, case: Case, closing_reader: str) -> pathlib.Path:
        """A copy of the reader under test beside another closing_references.py."""
        tools = case.root / "tools"
        tools.mkdir()
        shutil.copy(READER, tools / READER.name)
        (tools / CLOSING_READER.name).write_text(closing_reader)
        return tools / READER.name

    def test_that_reader_is_given_each_messages_own_bytes_and_no_merges(self):
        messages = [b"Caf\xe9\xff: for #41\r\n\r\nits body  \n", b"Merge task y, for #41\n", "Task é: the rest\n".encode()]
        case = self.case(messages[0], Commit(messages[1], merge=True), messages[2])
        reader = self.beside(case, SAVING_READER.format(real=str(CLOSING_READER)))
        self.assertClosing(case.run("Closes #41", reader=reader), "references", ["#41"], 0)
        given = json.loads((reader.parent / "given.json").read_bytes())
        self.assertEqual(["commits", "description"], sorted(given))
        self.assertEqual([messages[0], messages[2]], [m.encode("utf-8", "surrogateescape") for m in given["commits"]])

    def test_an_answer_outside_that_readers_status_table_is_unjudged(self):
        # An uncaught exception exits 1 as a refusal does, and prints a traceback.
        for name, stub in (("a traceback", "raise RuntimeError('broken')"), ("no word", "import sys; sys.exit(1)"),
                           ("another status", "import sys; print('one line', file=sys.stderr); sys.exit(3)"),
                           ("a line that is no reference", "print('#41 and more')")):
            with self.subTest(answer=name):
                case = self.case("Task x: for #41")
                run = case.run("Closes #41", reader=self.beside(case, stub))
                self.assertClosing(run, "unjudged", [], 1)


class Record(Harness):
    """What the record names, where it is written, and a read that failed."""

    def test_the_record_names_what_it_was_asked_about_and_is_written_to_the_run_log(self):
        case = self.case("Task x", "Task y")
        run = case.run()
        self.assertEqual(("commit-messages", PR, case.fork, case.head, DATE, 2),
                         tuple(run.record[k] for k in ("step", "pr", "fork", "head", "date", "commits")))
        self.assertEqual([f".scratch/review-queue/log/{DATE}/pr-{PR}/commit-messages.json"], run.files)
        self.assertEqual(run.stdout, run.written)
        self.assertEqual(str(case.repo / run.files[0]), run.record["log"])

    def test_a_description_gh_cannot_give_fails_the_read(self):
        for name, given, said in (("an error", {"error": "HTTP 502"}, "HTTP 502"),
                                  ("no JSON", {"answer": "oops"}, "no JSON object with a body"),
                                  ("a list", {"answer": "[]"}, "no JSON object with a body"),
                                  ("a null body", {"description": None}, "a body that is no string")):
            with self.subTest(answer=name):
                run = self.case("Verified on 2026-10-25").run(**given)
                self.assertClosing(run, "unjudged", [], 1)
                self.assertIn(said, run.record["failed"])
                self.assertDates(run)

    def test_a_head_no_clone_can_give_fails_the_read(self):
        run = self.case("Task x").run(head="d" * 40)
        self.assertClosing(run, "unjudged", [], 1)
        self.assertIn("`git fetch -q` exited", run.record["failed"])

    def test_a_head_the_clone_does_not_hold_is_fetched_by_its_sha(self):
        case = self.case("Task x: for #41")
        origin = case.root / "origin"
        case.repo.rename(origin)
        case.repo.mkdir()
        case.git("init", "-q")
        case.git("remote", "add", "origin", str(origin))
        subprocess.run([GIT, "config", "uploadpack.allowAnySHA1InWant", "true"], cwd=origin, env=case.env, check=True)
        self.assertClosing(case.run("Closes #41"), "references", ["#41"], 0)

    def test_wrong_arguments_print_no_record(self):
        case = self.case("Task x")
        for name, value in (("repo", "relative"), ("pr", "0"), ("pr", "x"), ("fork", "abc"), ("head", "abc"),
                            ("date", "today")):
            with self.subTest(argument=name, value=value):
                run = case.run(**{name: value})
                self.assertEqual((2, b""), (run.status, run.stdout))
                self.assertIn(f"--{name}", run.stderr)


def fixture_records() -> dict:
    """The records of the scenarios review-queue_tests.mjs serves."""
    scenarios = {
        "references": (["Task issue-41: lands it"], {"description": "Lands it.\n\nCloses #41"}),
        "refused": (["Task x: lands it"], {"description": "Lands it.\n\nCloses #41"}),
        "unjudged": (["Task x: lands it"], {"answer": '{"body": "Closes #41 \\ud800"}'}),
        "laterDates": (["Task x: lands it\n\nVerified green on 2027-01-02 by the check."],
                       {"description": f"The record holds. {LATER}"}),
        "failed": (["Task x: lands it"], {"error": "HTTP 502"}),
    }
    records = {}
    for name, (messages, given) in scenarios.items():
        with tempfile.TemporaryDirectory() as directory:
            case = Case(directory, [Commit(m) for m in messages])
            record = case.run(**given).record
            records[name] = json.loads(json.dumps(record).replace(str(case.root), FIXTURE_ROOT))
    return records


class FixtureKeys(unittest.TestCase):
    """review-queue_tests.mjs serves the fixture's records as the courier's returns, so neither side
    changes a record's shape alone."""

    def test_each_record_the_reader_prints_has_the_fixtures_keys(self):
        fixture = json.loads(FIXTURE.read_text())
        self.assertIn("commit_messages_tests.py", fixture.pop("note"))
        written = fixture_records()
        self.assertEqual(sorted(written), sorted(fixture))
        for name, record in written.items():
            with self.subTest(record=name):
                self.assertEqual(sorted(fixture[name]), sorted(record),
                                 f"the reader's {name} record and {FIXTURE.name}'s differ in their keys: change "
                                 "the reader, the fixture and review-queue.js together")
                self.assertEqual(fixture[name]["closing"], record["closing"])
                self.assertEqual([sorted(e) for e in fixture[name]["laterDates"]],
                                 [sorted(e) for e in record["laterDates"]])
        self.assertEqual(2, len(written["laterDates"]["laterDates"]))


def write_fixture() -> None:
    note = ("The records tools/commit_messages.py prints, for review-queue_tests.mjs to serve as the "
            "commit-message courier's returns (#1742). Written by running tools/commit_messages_tests.py "
            "--write-fixture, which runs that companion's fixture scenarios against its gh double and "
            f"throwaway repositories, with the temporary directory replaced by {FIXTURE_ROOT}. That "
            "companion's FixtureKeys fails when a record the reader prints and the one held here differ in "
            "a key, so a record's shape changes in the reader, this file and the script together.")
    FIXTURE.write_text(json.dumps({"note": note, **fixture_records()}, indent=1) + "\n")


if __name__ == "__main__":
    if sys.argv[1:] == ["--write-fixture"]:
        write_fixture()
        sys.exit(0)
    unittest.main()
