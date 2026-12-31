#!/usr/bin/env python3
"""Test companion for tools/body_rewrite.py (#2110). Owner: integrator.

Run: python3 -I tools/body_rewrite_tests.py

**What runs is the script itself**, as a process, with its arguments and PATH (D-3 in
docs/dependencies.md). It loads the real tools/ticket_shape.py and tools/wiz_redact.py beside it.

**The double for gh** keeps one issue in a file: its body, its comments and its blockers. It answers
the calls the script and the shape check make, in the shapes gh's manual gives, writes down each call,
and exits 97 on any other. A case can make the nth call of a kind fail, answer nonsense, or keep a
text other than the one it was given.

**The diff is judged twice**: by the script's own reader, and by `git apply`, which shares no code with
it. A case that needs a wrong diff runs the script with its differ replaced, since the real one gives
none.

**An environment built, not inherited:** PATH holds the case's double and nothing else. The cases run
at the same time on tools/companion_runner.py's threads, so none changes what the process shares.

Checkout inputs: OWNERSHIP.md tools/ticket_shape.py tools/wiz_redact.py tools/overnight_collect.py .github/path-ownership.py
"""
from __future__ import annotations

import importlib.util
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "tools" / "body_rewrite.py"


def load(name: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "tools" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


runner = load("companion_runner")
script = load("body_rewrite")

ISSUE = 7
URL = "https://github.com/example/repo/issues/7#issuecomment-"
NOTE = "## Body rewritten 2026-12-30\nApplied: Q2 of the night's issue.\n"
BEFORE = """**Touches:** `tools/smoke.sh`

## What to build

The morning posts one comment per
rewrite, headed with its date.

Nothing in this paragraph moves.
Nor in this line of it.

## Acceptance criteria

- [ ] first box stays
- [ ] second box goes

A closing paragraph left alone.
"""
AFTER = BEFORE.replace("headed with its date.", "headed with the night it applies.").replace(
    "- [ ] second box goes\n", "")

GH_DOUBLE = """#!{python} -I
# A double for gh, written by tools/body_rewrite_tests.py for one case. The calls and their shapes:
#   gh issue view <n> --json <fields>               https://cli.github.com/manual/gh_issue_view
#   gh issue edit|comment <n> --body-file -         https://cli.github.com/manual/gh_issue_edit
#   gh api --paginate --slurp <comments>, gh api graphql   https://cli.github.com/manual/gh_api
import json, pathlib, re, sys
here = pathlib.Path({here!r})
args = sys.argv[1:]
state = json.loads((here / "state.json").read_text())
kind = args[1] if args[0] == "issue" else "graphql" if args[1] == "graphql" else "comments"
with open(here / "calls.jsonl", "a") as log:
    log.write(json.dumps([kind, args]) + "\\n")
nth = sum(json.loads(line)[0] == kind for line in (here / "calls.jsonl").read_text().splitlines())
fault = state["faults"].get(kind + " " + str(nth))
if fault == "fail":
    print("could not reach GitHub", file=sys.stderr)
    sys.exit(1)
if fault == "nonsense":
    print("<html>a gateway's page</html>")
    sys.exit(0)
if args == ["issue", "view", "7", "--json", args[-1]]:
    raw = dict(number=7, body=state["body"], labels=[dict(name=name) for name in state["labels"]],
               subIssuesSummary=dict(total=0), blockedBy=dict(nodes=[]))
    print(json.dumps({{field: raw[field] for field in args[-1].split(",")}}))
elif args == ["api", "--paginate", "--slurp", "repos/{{owner}}/{{repo}}/issues/7/comments?per_page=100"]:
    entries = [dict(body=body, html_url={url!r} + str(k + 1)) for k, body in enumerate(state["comments"])]
    print(json.dumps([entries[:1], entries[1:]]))
elif kind == "graphql":
    asked = re.findall(r"number: (\\d+)", args[-1])
    print(json.dumps(dict(data=dict(repository={{"n" + n: dict(__typename="Issue", state="OPEN") for n in asked}}))))
elif args in (["issue", "edit", "7", "--body-file", "-"], ["issue", "comment", "7", "--body-file", "-"]):
    text = sys.stdin.buffer.read().decode("utf-8")
    if fault == "mangle":
        text = text.replace("night", "day")
    if kind == "edit":
        state["body"] = text
    else:
        state["comments"].append(text)
        print({url!r} + str(len(state["comments"])))
else:
    print("gh double: unexpected call", file=sys.stderr)
    sys.exit(97)
(here / "state.json").write_text(json.dumps(state))
"""


class Case(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="body-rewrite-")
        self.addCleanup(scratch.cleanup)
        self.here = pathlib.Path(scratch.name).resolve()
        self.out = self.here / "out"
        double = self.here / "bin" / "gh"
        double.parent.mkdir()
        double.write_text(GH_DOUBLE.format(python=sys.executable, here=str(self.here), url=URL))
        double.chmod(0o755)
        self.set(body=BEFORE, comments=["An older comment.", "Another."], labels=[], faults={})

    # --- the issue, and the script on it

    @property
    def state(self) -> dict:
        return json.loads((self.here / "state.json").read_text())

    def set(self, **changes) -> None:
        path = self.here / "state.json"
        path.write_text(json.dumps({**(json.loads(path.read_text()) if path.exists() else {}), **changes}))

    def calls(self) -> list[str]:
        log = self.here / "calls.jsonl"
        return [json.loads(line)[0] for line in log.read_text().splitlines()] if log.exists() else []

    def fail_next(self, kind: str, fault: str = "fail", later: int = 0) -> None:
        """The next call of a kind, or the one `later` calls after it, goes wrong."""
        self.set(faults={f"{kind} {self.calls().count(kind) + 1 + later}": fault})

    def run_script(self, *args, program: list[str] | None = None) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, "-I", *(program or [str(SCRIPT)]), *map(str, args)],
                              env={"PATH": str(self.here / "bin"), "LC_ALL": "C.UTF-8"}, cwd=self.here,
                              stdin=subprocess.DEVNULL, capture_output=True, encoding="utf-8", check=False)

    def prepare(self, after: str = AFTER, note: str = NOTE, **kwargs) -> subprocess.CompletedProcess:
        (self.here / "new.md").write_bytes(after.encode())
        (self.here / "note.md").write_bytes(note.encode())
        return self.run_script(ISSUE, "--body", self.here / "new.md", "--note", self.here / "note.md",
                               "--out", self.out, **kwargs)

    def post(self, **kwargs) -> subprocess.CompletedProcess:
        return self.run_script("--post", ISSUE, "--out", self.out, **kwargs)

    def saved(self, part: str) -> str:
        return (self.out / f"{ISSUE}-{part}.md").read_bytes().decode()

    # --- what a case asserts

    def assertVerdict(self, done, code: int, *says: str) -> None:
        shown = done.stdout + done.stderr
        self.assertEqual(done.returncode, code, shown)
        last = done.stdout.splitlines()[-1]
        self.assertTrue(last.startswith("body-rewrite: "), shown)
        for text in says:
            self.assertIn(text, last)

    def assertStops(self, done, *says: str) -> None:
        """The first step stopped: nothing is saved and nothing is posted."""
        self.assertVerdict(done, 1, "stop: ", "Nothing was written to GitHub, and this run saved no rewrite", *says)
        self.assertFalse(self.out.exists())
        self.assertWroteNothing()

    def assertWroteNothing(self) -> None:
        self.assertEqual([kind for kind in self.calls() if kind in ("edit", "comment")], [])


def git_applies(diff: str, before: str) -> str:
    """The body git makes of another with the diff."""
    with tempfile.TemporaryDirectory(prefix="body-rewrite-git-") as scratch:
        body = pathlib.Path(scratch) / "body"
        body.write_bytes(before.encode())
        done = subprocess.run([shutil.which("git"), "apply", "--unidiff-zero", "--whitespace=nowarn", "-p0", "-"],
                              input=diff.replace("--- before\n+++ after\n", "--- body\n+++ body\n", 1).encode(),
                              cwd=scratch, env={"PATH": "/usr/bin:/bin", "GIT_CEILING_DIRECTORIES": scratch,
                                                "GIT_CONFIG_NOSYSTEM": "1", "HOME": scratch},
                              capture_output=True, check=False)
        if done.returncode != 0:
            raise AssertionError(f"git apply: {done.stderr.decode()}\n{diff}")
        return body.read_bytes().decode()


# Each a pair of bodies, by what it tests.
PAIRS = {
    "a changed line": (BEFORE, BEFORE.replace("its date", "the night")),
    "a removed box": (BEFORE, BEFORE.replace("- [ ] second box goes\n", "")),
    "a paragraph added at the end": (BEFORE, BEFORE + "\nAdded.\n"),
    "a paragraph added at the start": (BEFORE, "Added.\n\n" + BEFORE),
    "an added blank line": (BEFORE, BEFORE.replace("comment per\n", "comment per\n\n")),
    "a blank line added between paragraphs": (BEFORE, BEFORE.replace("\n\n## Acc", "\n\n\n## Acc")),
    "a line that looks like a hunk header": ("a\n@@ -1,1 +1,1 @@\nb\n", "a\n@@ -1,1 +1,1 @@\n@@ -9,9 +9,9 @@\nc\n"),
    "lines that look like file headers": ("-- before\n++ x\n", "++ after\n-- y\n"),
    "a body that ends with no newline": ("one\n\ntwo", "one\n\ntwo\nthree"),
    "a newline added at the end": ("one\n\ntwo", "one\n\ntwo\n"),
    "a newline removed from the end": ("one\n\ntwo\n", "one\n\ntwo"),
    "carriage returns": ("one\r\ntwo\r\n\r\nthree\r\n", "one\r\n2\r\n\r\nthree\n"),
    "a whole new body": ("one\n", "two\n\nthree\n"),
    "an empty body": ("", "one\n"),
}


class TheDiff(unittest.TestCase):
    def test_it_applies_exactly(self):
        for name, (before, after) in PAIRS.items():
            with self.subTest(name):
                diff = script.changed_paragraphs(before, after)
                self.assertEqual(script.apply_diff(diff, before), after)
                self.assertEqual(git_applies(diff, before), after)

    def quoted(self, before: str, after: str) -> list[str]:
        return [line for line in script.changed_paragraphs(before, after).splitlines()[2:]
                if not line.startswith("@@")]

    def test_a_changed_paragraph_is_whole_and_one_left_alone_is_not_there(self):
        self.assertEqual(self.quoted(BEFORE, AFTER + "\nAdded.\n"), [
            " The morning posts one comment per",
            "-rewrite, headed with its date.",
            "+rewrite, headed with the night it applies.",
            " - [ ] first box stays",
            "-- [ ] second box goes",
            "+",
            "+Added.",
        ])

    def test_a_paragraph_split_or_joined_is_a_changed_one(self):
        self.assertEqual(self.quoted("a\nb\n\nc\n", "a\n\nb\n\nc\n"), [" a", "+", " b"])
        self.assertEqual(self.quoted("a\n\nb\n\nc\n", "a\nb\n\nc\n"), [" a", "-", " b"])

    def test_a_diff_that_does_not_fit_is_refused(self):
        diff = script.changed_paragraphs(BEFORE, AFTER)
        header = script.HUNK.search(diff).group(0)
        first, count = script.HUNK.search(diff).group(1, 2)
        for name, wrong in {
            "a header one line off": diff.replace(header, header.replace(f"-{first},", f"-{int(first) + 1},")),
            "a new side one line off": diff.replace(header, re.sub(r"\+(\d+),", lambda m: f"+{int(m[1]) + 1},", header)),
            "a wrong count": diff.replace(header, header.replace(f",{count} +", f",{int(count) + 1} +")),
            "a dropped line": diff.replace("-- [ ] second box goes\n", ""),
            "another line": diff.replace("-- [ ] second box goes\n", "-- [ ] third box goes\n"),
            "no file header": diff.split("\n", 2)[2],
            "a cut end": diff[:-1],
        }.items():
            with self.subTest(name):
                self.assertNotEqual(wrong, diff)
                with self.assertRaises(script.Misfit):
                    script.apply_diff(wrong, BEFORE)


class TheFirstStep(Case):
    def test_it_saves_three_files_prints_the_comment_and_writes_nothing(self):
        done = self.prepare()
        self.assertVerdict(done, 0, "ready: nothing was written to GitHub", f"--post {ISSUE} --out {self.out}")
        self.assertEqual((self.saved("before"), self.saved("after")), (BEFORE, AFTER))
        comment = self.saved("comment")
        self.assertIn(comment, done.stdout)
        self.assertEqual(comment, NOTE + "\n~~~diff\n" + script.changed_paragraphs(BEFORE, AFTER) + "~~~\n\n"
                         + script.EDIT_HISTORY + "\n")
        self.assertEqual(self.state["comments"], ["An older comment.", "Another."])
        self.assertWroteNothing()

    def test_the_fence_is_longer_than_any_run_in_the_diff(self):
        after = BEFORE + "\n~~~~~diff\nquoted\n~~~~~\n"
        self.assertVerdict(self.prepare(after), 0)
        comment = self.saved("comment")
        self.assertIn("\n~~~~~~diff\n--- before\n", comment)
        self.assertEqual(script.apply_diff(script.diff_in(comment), BEFORE), after)

    def test_a_note_without_a_dated_heading_stops(self):
        for note in ("Applied on 2026-12-30.\n", "## Body rewritten\n2026-12-30\n", "\n" + NOTE,
                     "### Body rewritten 2026-12-30\n", "## Body rewritten 2026-13-40\n", ""):
            with self.subTest(note):
                self.assertStops(self.prepare(note=note), "`##` heading with a date")

    def test_the_live_body_unchanged_stops(self):
        self.assertStops(self.prepare(BEFORE), "the new body is the live one")

    def test_a_diff_that_does_not_give_the_new_body_stops(self):
        wrong = ("import importlib.util, sys; spec = importlib.util.spec_from_file_location('b', sys.argv.pop(1)); "
                 "b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b); real = b.changed_paragraphs; "
                 "b.changed_paragraphs = lambda old, new: real(old, new.replace('night', 'day')); "
                 "sys.exit(b.main(sys.argv[1:]))")
        self.assertStops(self.prepare(program=["-c", wrong, str(SCRIPT)]), "does not give the new body exactly")

    def test_a_text_over_the_limit_stops(self):
        # A change in a short body: the comment quotes both sides, so it is over where the body is not.
        long = BEFORE + "\n" + "x" * 40000 + "\n"
        self.set(body=long)
        self.assertStops(self.prepare(long.replace("xx\n", "xy\n")), "the comment has", "limit of 65536")
        # A long body whose changed paragraph is short: only the body is over.
        body = "\n\n".join(str(n) * 200 for n in range(100, 209)) + "\n"
        self.set(body=body)
        self.assertStops(self.prepare(body + "\nend\n"), "the new body has", "limit of 65536")

    def test_a_body_at_the_limit_passes(self):
        end = "\nend\n"
        body = BEFORE + "\n" + "w" * (65536 - len(BEFORE) - 2 - len(end)) + "\n"
        self.set(body=body)
        self.assertStops(self.prepare(body + end + "\n"), "the new body has 65537 characters")
        self.assertVerdict(self.prepare(body + end), 0)

    def test_a_shape_rule_only_the_new_body_breaks_stops(self):
        self.assertStops(self.prepare(AFTER.replace("tools/smoke.sh", "src/Platform.Proxy/ProxyOptions.cs`, `tools/smoke.sh")),
                         "one-owner: ")
        self.assertStops(self.prepare(AFTER + "\nBlocked by #12.\n"), "blocker-edge: ", "#12")

    def test_a_shape_rule_the_live_body_breaks_is_a_note(self):
        live = BEFORE + "\nBlocked by #12.\n"
        self.set(body=live)
        done = self.prepare(live.replace("its date", "the night"))
        self.assertVerdict(done, 0, "ready: ")
        self.assertIn("body-rewrite: note: the live body breaks this rule already: blocker-edge: ", done.stdout)

    def test_a_shape_check_that_judges_nothing_stops(self):
        # A copy of the script beside a ticket_shape that cannot read OWNERSHIP.md, which the copy lacks.
        tree = self.here / "tree"
        (tree / "tools").mkdir(parents=True)
        (tree / ".github").mkdir()
        for name in ("tools/body_rewrite.py", "tools/ticket_shape.py", "tools/wiz_redact.py",
                     "tools/overnight_collect.py", ".github/path-ownership.py"):
            shutil.copy(ROOT / name, tree / name)
        self.assertStops(self.prepare(program=[str(tree / "tools/body_rewrite.py")]), "could not judge the bodies")
        (tree / "tools/ticket_shape.py").unlink()
        self.assertStops(self.prepare(program=[str(tree / "tools/body_rewrite.py")]), "could not be loaded")

    def test_a_line_the_redactor_would_change_stops(self):
        account = "123456789012"
        for done in (self.prepare(AFTER + f"\nIn account {account}.\n"), self.prepare(note=NOTE + account + "\n"),
                     self.prepare(AFTER + f'\n"SecretString":\n"{account[::-1]}x"\n')):
            self.assertStops(done, "tools/wiz_redact.py would change")
            self.assertNotIn(account, done.stdout)
            self.assertNotIn(account[::-1], done.stdout)

    def test_a_line_already_in_the_body_is_not_judged(self):
        live = BEFORE + "\nIn account 123456789012.\n"
        self.set(body=live)
        self.assertVerdict(self.prepare(live.replace("its date", "the night")), 0)
        # Nor one the rewrite moves.
        self.assertVerdict(self.prepare("In account 123456789012.\n\n" + BEFORE), 0)

    def test_a_refusal_from_aws_in_the_text_is_no_stop(self):
        self.assertVerdict(self.prepare(AFTER + "\nThe read answered AccessDenied.\n"), 0)

    def test_a_missing_file_stops(self):
        self.assertStops(self.run_script(ISSUE, "--body", "absent.md", "--note", "absent.md", "--out", self.out),
                         "could not be read")

    def test_a_failed_or_unreadable_gh_has_its_own_status(self):
        for fault in ("fail", "nonsense"):
            with self.subTest(fault):
                self.fail_next("view", fault)
                done = self.prepare()
                self.assertVerdict(done, 3, "gh failed: ", "Nothing was written to GitHub")
                self.fail_next("graphql", fault)
                self.assertVerdict(self.prepare(AFTER + "\nBlocked by #12.\n"), 3, "gh failed: ")
                self.assertFalse(self.out.exists())
                self.assertWroteNothing()

    def test_a_stop_over_an_earlier_rewrite_says_not_to_post_it(self):
        self.prepare()
        done = self.prepare(note="no heading\n")
        self.assertVerdict(done, 1, f"do not post what {self.out} holds")
        self.assertEqual(self.saved("after"), AFTER)

    def test_a_rewrite_whose_comment_is_missing_is_not_saved_over(self):
        self.prepare()
        self.set(body=AFTER)
        done = self.prepare(AFTER + "\nMore.\n")
        self.assertVerdict(done, 1, "stop: ", f"--post {ISSUE} --out {self.out}")
        self.assertEqual(self.saved("after"), AFTER)
        self.assertVerdict(self.post(), 0)
        self.assertVerdict(self.prepare(AFTER + "\nMore.\n"), 0)
        self.assertEqual(self.saved("before"), AFTER)


class TheSecondStep(Case):
    def setUp(self):
        super().setUp()
        done = self.prepare()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.comment = self.saved("comment")

    def writes(self) -> list[str]:
        return [kind for kind in self.calls() if kind in ("edit", "comment")]

    def test_it_edits_then_comments_and_reads_both_back(self):
        done = self.post()
        self.assertVerdict(done, 0, "posted: the body was edited, and the comment was posted", URL + "3")
        self.assertEqual(self.state["body"], AFTER)
        self.assertEqual(self.state["comments"][2:], [self.comment])
        self.assertEqual(self.calls()[1:], ["view", "comments", "edit", "view", "comment", "comments"])

    def test_a_text_outside_ascii_is_posted_as_it_was_saved(self):
        after = AFTER + "\nThe caf\u00e9 \u2192 \u201cdone\u201d \U0001f389\n"
        self.assertVerdict(self.prepare(after), 0)
        self.assertVerdict(self.post(), 0, "posted: ")
        self.assertEqual((self.state["body"], self.state["comments"][2:]), (after, [self.saved("comment")]))

    def test_the_live_body_changed_since_stops_before_a_write(self):
        self.set(body=BEFORE + "\nAnother session's paragraph.\n")
        self.assertVerdict(self.post(), 1, "stop: ", "changed since the first step", "Written: nothing")
        self.assertEqual(self.writes(), [])

    def test_the_new_body_live_and_no_comment_posts_the_comment_alone(self):
        self.set(body=AFTER)
        self.assertVerdict(self.post(), 0, "posted: the body was edited by an earlier run", URL + "3")
        self.assertEqual(self.writes(), ["comment"])

    def test_the_comment_there_and_the_body_moved_on_writes_nothing_and_passes(self):
        self.post()
        for body in (AFTER, AFTER + "\nA later rewrite.\n"):
            with self.subTest(body[-20:]):
                self.set(body=body)
                self.assertVerdict(self.post(), 0, "done: nothing was written", URL + "3")
        self.assertEqual(self.writes(), ["edit", "comment"])

    def test_the_comment_there_and_the_saved_body_live_stops(self):
        self.set(comments=["An older comment.", self.comment])
        self.assertVerdict(self.post(), 1, "stop: ", "then undone", "Written: nothing")
        self.assertEqual(self.writes(), [])

    def test_a_failed_edit_posts_no_comment(self):
        self.fail_next("edit")
        self.assertVerdict(self.post(), 3, "gh failed: ", "Written: nothing")
        self.assertEqual(self.writes(), ["edit"])
        self.assertEqual(len(self.state["comments"]), 2)

    def test_a_failed_comment_says_the_body_was_edited_and_the_next_run_finishes(self):
        self.fail_next("comment")
        self.assertVerdict(self.post(), 3, "gh failed: ", "Written: the body was edited")
        self.assertEqual((self.state["body"], len(self.state["comments"])), (AFTER, 2))
        self.assertVerdict(self.post(), 0, "posted: ")
        self.assertEqual(self.writes(), ["edit", "comment", "comment"])
        self.assertEqual(self.state["comments"][2:], [self.comment])

    def test_a_body_that_reads_back_different_is_named(self):
        self.fail_next("edit", "mangle")
        self.assertVerdict(self.post(), 1, "the body reads back different", "Written: the body was edited")
        self.assertEqual(self.writes(), ["edit"])

    def test_a_comment_that_reads_back_different_is_named(self):
        self.fail_next("comment", "mangle")
        self.assertVerdict(self.post(), 1, "the comment reads back different",
                           "Written: the body was edited, and the comment was posted")

    def test_each_read_that_fails_has_ghs_status_and_says_what_was_written(self):
        edited = "Written: the body was edited"
        for kind, later, written in (("view", 0, "Written: nothing"), ("comments", 0, "Written: nothing"),
                                     ("view", 1, edited), ("comments", 1, edited + ", and the comment was posted")):
            for fault in ("fail", "nonsense"):
                with self.subTest(f"{kind} {later} {fault}"):
                    self.set(body=BEFORE, comments=[])
                    self.fail_next(kind, fault, later)
                    done = self.post()
                    self.assertVerdict(done, 3, "gh failed: ")
                    self.assertTrue(done.stdout.rstrip().endswith(written), done.stdout)

    def test_saved_files_that_disagree_stop(self):
        for part, text in (("after", AFTER + "\nSlipped in.\n"), ("comment", self.comment.replace("night", "day")),
                           ("comment", NOTE)):
            with self.subTest(part):
                path = self.out / f"{ISSUE}-{part}.md"
                kept = path.read_bytes()
                path.write_text(text)
                self.assertVerdict(self.post(), 1, "stop: the saved comment", "Written: nothing")
                path.write_bytes(kept)
        self.assertEqual(self.writes(), [])

    def test_nothing_saved_for_the_issue_stops(self):
        self.assertVerdict(self.run_script("--post", 8, "--out", self.out), 1, "holds no saved rewrite of #8")
        self.assertEqual(self.writes(), [])


class TheArguments(Case):
    def test_arguments_that_name_no_step_exit_2(self):
        for args in ([], [ISSUE], [ISSUE, "--out", "x"], ["--post", ISSUE], ["--out", "x"],
                     [ISSUE, "--post", ISSUE, "--out", "x"], ["--post", "seven", "--out", "x"],
                     ["--post", ISSUE, "--note", "n", "--out", "x"]):
            with self.subTest(args):
                self.assertEqual(self.run_script(*args).returncode, 2)
        self.assertEqual(self.calls(), [])


if __name__ == "__main__":
    runner.main()
