#!/usr/bin/env python3
"""Rewrite an issue's body and record the change: a dated comment that holds the changed paragraphs as
a diff, posted with the edit it describes. Owner: integrator. Built in #2110.

    python3 -I tools/body_rewrite.py <issue> --body <new body> --note <note> --out <dir>
    python3 -I tools/body_rewrite.py --post <issue> --out <dir>

docs/agents/tracker-policy.md says when a body may be rewritten and what the record holds (ADR-0044).
There are two steps so that a person can read the text between them.

**This script decides nothing.** The second step runs only on the approval tracker-policy.md asks for,
and the script checks no approval, no question number and no label: whoever runs it answers for those.

**The first step** writes nothing to GitHub. It reads the live body, saves it, the new body and the
finished comment under <dir> as <issue>-before.md, <issue>-after.md and <issue>-comment.md, and prints
the comment: the note, the diff in a fence longer than any run of its character in the diff, and the
sentence that names the issue's edit history. It stops, and saves nothing, when:

- the note's first line is not a `##` heading with a date in it;
- the new body is the live one;
- the diff, applied to the live body, does not give the new body exactly;
- the comment or the new body is longer than LIMIT characters. The limit is this script's own, so that
  a length GitHub might refuse stops the rewrite before anything is written;
- the new body breaks a rule of tools/ticket_shape.py that the live body does not, or that check could
  not judge one of them. A rule the live body already breaks is printed as a note and stops nothing;
- a rule of tools/wiz_redact.py would change a line of the note or a line the diff adds. A line the live
  body already has is not judged. That script's stop on a refusal from AWS is a sitting's, not this one's;
- <dir> holds an earlier rewrite of the issue whose edit is live and whose comment is not posted.
  Saving over it would lose that comment, so the second step runs first.

**The second step** applies the saved comment's diff to the saved body, which must give the saved new
body, and reads the live body and the comments again. It edits first and comments last, so a posted
comment always means that the edit was made:

    the live body is      the comment is    it
    the saved one         not there         edits, reads back, comments and reads back
    the new one           not there         comments and reads back: an earlier run stopped between the two
    not the saved one     there             writes nothing and exits 0
    the saved one         there             stops: the edit was made and then undone
    any other             not there         stops

**The diff** is a unified diff whose context is the rest of each changed paragraph, so a paragraph left
alone is never quoted and a changed one is quoted whole (#968). A paragraph is a run of lines that are
not blank. `\\ No newline at end of file` follows a last line that has none, as diff writes it.

**The last line** is the verdict, `body-rewrite: <verdict>: ...`, and says what was written:

    0   ready, posted or done
    1   stop: a rule above, or text that reads back different, or the script broke
    2   the arguments name no step
    3   gh failed: a call failed or its answer could not be read. Run the same step again: each step
        reads what GitHub holds before it writes

Standard library only, kept 3.9-compatible (D-3 in docs/dependencies.md). Run its companion:
python3 -I tools/body_rewrite_tests.py
"""
from __future__ import annotations

import argparse
import datetime
import difflib
import importlib.util
import json
import pathlib
import re
import subprocess
import sys
import typing

ROOT = pathlib.Path(__file__).resolve().parent.parent
LIMIT = 65536
STOPPED, GH_FAILED = 1, 3

# GitHub keeps the original of an issue body and its latest 99 edits
# (https://docs.github.com/en/communities/moderating-comments-and-conversations/tracking-changes-in-a-comment).
EDIT_HISTORY = ("The previous body verbatim is this issue's edit history, which GitHub keeps for every "
                "edit of a body.")
NO_NEWLINE = "\\ No newline at end of file"
HUNK = re.compile(r"@@ -(\d+),(\d+) \+(\d+),(\d+) @@")
DATE = re.compile(r"(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)")


class Stop(Exception):
    """A rule of the docstring stops the step."""


class GhFailed(Exception):
    """gh failed, or its answer could not be read."""


class Misfit(Exception):
    """A diff that does not apply where its headers say."""


def sibling(name: str):
    """tools/<name>.py as a module. Under -I the script's own directory is not on sys.path."""
    spec = importlib.util.spec_from_file_location(name, ROOT / "tools" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ---- the diff

def lines_of(text: str) -> list[str]:
    """The lines, each with its newline. str.splitlines would also split at a carriage return."""
    *whole, last = text.split("\n")
    return [line + "\n" for line in whole] + ([last] if last else [])


def paragraphs(lines: list[str]) -> list[tuple[int, int] | None]:
    """For each line, the bounds of its paragraph, or None for a blank line."""
    bounds: list[tuple[int, int] | None] = [None] * len(lines)
    start = 0
    for at in range(len(lines) + 1):
        if at == len(lines) or not lines[at].strip():
            bounds[start:at] = [(start, at)] * (at - start)
            start = at + 1
    return bounds


def changed_paragraphs(before: str, after: str) -> str:
    """The unified diff of two bodies that quotes the changed paragraphs whole, and no other."""
    old, new = lines_of(before), lines_of(after)
    old_bounds, new_bounds = paragraphs(old), paragraphs(new)
    out = ["--- before\n", "+++ after\n"]
    hunk: list[tuple[str, str]] = []
    at_old = at_new = 0

    def close() -> None:
        if not hunk:
            return
        olds = sum(tag != "+" for tag, _ in hunk)
        news = sum(tag != "-" for tag, _ in hunk)
        # A side with no line names the line before it, as diff does.
        start_old = at_old - olds + (1 if olds else 0)
        start_new = at_new - news + (1 if news else 0)
        out.append(f"@@ -{start_old},{olds} +{start_new},{news} @@\n")
        out.extend(tag + line if line.endswith("\n") else f"{tag}{line}\n{NO_NEWLINE}\n"
                   for tag, line in hunk)
        hunk.clear()

    matcher = difflib.SequenceMatcher(None, old, new, autojunk=False)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag != "equal":
            hunk.extend(("-", line) for line in old[i1:i2])
            hunk.extend(("+", line) for line in new[j1:j2])
            at_old, at_new = i2, j2
            continue
        for i, j in zip(range(i1, i2), range(j1, j2)):
            was, now = old_bounds[i], new_bounds[j]
            # Left alone: blank, or in a paragraph that is whole inside this run of equal lines.
            if was is None or now is None or (i1 <= was[0] and was[1] <= i2
                                              and now == (was[0] - i + j, was[1] - i + j)):
                close()
            else:
                hunk.append((" ", old[i]))
            at_old, at_new = i + 1, j + 1
    close()
    return "".join(out)


def apply_diff(diff: str, before: str) -> str:
    """The body the diff makes of another. Each hunk is read by its counts, so a line that looks like a
    header is a line, and lies exactly where its header says; anything else is a Misfit."""
    source, lines = lines_of(before), diff.split("\n")
    if lines[:2] != ["--- before", "+++ after"] or lines[-1] != "":
        raise Misfit("the diff has no header, or is cut short")
    lines.pop()
    out: list[str] = []
    at, k = 0, 2
    while k < len(lines):
        header = HUNK.fullmatch(lines[k])
        if not header:
            raise Misfit(f"line {k + 1} of the diff is no hunk header")
        start_old, olds, start_new, news = map(int, header.groups())
        k += 1
        begin = start_old - 1 if olds else start_old
        if not at <= begin <= len(source):
            raise Misfit(f"the hunk {header.group(0)} lies outside the body")
        out += source[at:begin]
        at = begin
        if len(out) != (start_new - 1 if news else start_new):
            raise Misfit(f"the hunk {header.group(0)} names another line of the new body")
        while olds or news:
            if k == len(lines) or lines[k][:1] not in (" ", "-", "+"):
                raise Misfit(f"the hunk {header.group(0)} is cut short")
            tag, text = lines[k][0], lines[k][1:] + "\n"
            k += 1
            if k < len(lines) and lines[k] == NO_NEWLINE:
                text = text[:-1]
                k += 1
            if tag != "+":
                if not olds or at == len(source) or source[at] != text:
                    raise Misfit(f"the hunk {header.group(0)} does not match the body")
                at += 1
                olds -= 1
            if tag != "-":
                if not news:
                    raise Misfit(f"the hunk {header.group(0)} adds more than it says")
                out.append(text)
                news -= 1
    return "".join(out + source[at:])


def gives(diff: str, before: str, after: str) -> bool:
    try:
        return apply_diff(diff, before) == after
    except Misfit:
        return False


# ---- the comment

def comment_of(note: str, diff: str) -> str:
    fence = "~" * max(3, 1 + max(map(len, re.findall("~+", diff)), default=0))
    return f"{note.rstrip()}\n\n{fence}diff\n{diff}{fence}\n\n{EDIT_HISTORY}\n"


def diff_in(comment: str) -> str:
    """The diff of a comment comment_of() made. No line of the diff can hold its fence."""
    tail = f"\n\n{EDIT_HISTORY}\n"
    head = comment[:-len(tail)] if comment.endswith(tail) else ""
    fence = head.rpartition("\n")[2]
    opening = head.rfind(f"\n{fence}diff\n")
    if not re.fullmatch("~{3,}", fence) or opening < 0:
        raise Misfit("the comment holds no diff where this script writes it")
    return head[opening + len(f"\n{fence}diff\n"):-len(fence)]


# ---- GitHub, through gh

def gh(*args: str, stdin: str = "") -> str:
    what = f"gh {' '.join(args[:3])}"
    try:
        done = subprocess.run(["gh", *args], input=stdin.encode("utf-8"), capture_output=True, check=False)
    except OSError as error:
        raise GhFailed(f"gh could not run: {error}") from error
    if done.returncode != 0:
        raise GhFailed(f"{what} exited {done.returncode}: {done.stderr.decode('utf-8', 'replace').strip()}")
    try:
        return done.stdout.decode("utf-8")
    except UnicodeDecodeError as error:
        raise GhFailed(f"{what}: the answer is not UTF-8") from error


def issue_json(issue: int, fields: str) -> dict:
    """`gh issue view --json`, parsed: its --jq form would add a newline to the body
    (https://cli.github.com/manual/gh_issue_view)."""
    answer = gh("issue", "view", str(issue), "--json", fields)
    try:
        raw = json.loads(answer)
        if not isinstance(raw["body"], str):
            raise TypeError("body")
    except (ValueError, KeyError, TypeError) as error:
        raise GhFailed(f"gh issue view {issue}: the answer has no readable body") from error
    return raw


def live_body(issue: int) -> str:
    return issue_json(issue, "body")["body"]


def comment_url(issue: int, comment: str) -> str | None:
    """The URL of the issue's comment with exactly this text. --paginate reads every page, and --slurp
    makes one array of them (https://cli.github.com/manual/gh_api): a comment missed here would be
    posted twice."""
    answer = gh("api", "--paginate", "--slurp",
                f"repos/{{owner}}/{{repo}}/issues/{issue}/comments?per_page=100")
    try:
        found = [(entry["body"], entry["html_url"]) for page in json.loads(answer) for entry in page]
    except (ValueError, KeyError, TypeError) as error:
        raise GhFailed(f"gh api: the comments of #{issue} could not be read") from error
    return next((url for body, url in found if body == comment), None)


# ---- what is saved between the steps

class Saved(typing.NamedTuple):
    before: str
    after: str
    comment: str


def saved_paths(issue: int, out: pathlib.Path) -> list[pathlib.Path]:
    return [out / f"{issue}-{part}.md" for part in Saved._fields]


def read_text(path: pathlib.Path) -> str:
    """The file's text as it is: open() in text mode would translate a carriage return."""
    try:
        return path.read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise Stop(f"{path} could not be read: {error}") from error


def saved(issue: int, out: pathlib.Path) -> Saved | None:
    paths = saved_paths(issue, out)
    return Saved(*map(read_text, paths)) if all(path.exists() for path in paths) else None


# ---- the first step

def redactions(note: str, before: str, after: str) -> list[str]:
    """What tools/wiz_redact.py would change in the note and in the lines the diff adds, each as that
    script would leave it. A run of lines is judged whole too, for a value broken over several."""
    redact = sibling("wiz_redact").redact
    old, new = lines_of(before), lines_of(after)
    runs = [("the note", lines_of(note))]
    for tag, _, _, j1, j2 in difflib.SequenceMatcher(None, old, new, autojunk=False).get_opcodes():
        if tag != "equal":
            runs.append(("a line the diff adds", [line for line in new[j1:j2] if line not in old]))
    found = []
    for where, run in runs:
        single = [f"{where}: {redact(line).strip()}" for line in run if redact(line) != line]
        if not single and redact("".join(run)) != "".join(run):
            single = [f"{where}, with the lines beside it: {redact(''.join(run)).strip()}"]
        found += single
    return found


def ticket_shape():
    try:
        return sibling("ticket_shape")
    except (Exception, SystemExit) as error:
        raise Stop(f"tools/ticket_shape.py could not be loaded: {type(error).__name__}: {error}") from error


def shape_notes(shape, raw: dict, after: str) -> list[str]:
    """A note for each rule of the ticket shape that both bodies break; a Stop for one only the new body
    does. The labels and the edges are the live issue's for both."""
    try:
        live = shape.issue_of(raw)
        broken = {failure.rule for failure in shape.judge(live)}
        failures = shape.judge(live._replace(body=after))
    except shape.Unreadable as error:
        raise GhFailed(f"tools/ticket_shape.py could not judge the bodies: {error}") from error
    except (Exception, SystemExit) as error:
        raise Stop("tools/ticket_shape.py could not judge the bodies: "
                   f"{type(error).__name__}: {error}") from error
    fresh = [f"{failure.rule}: {failure.detail}" for failure in failures if failure.rule not in broken]
    if fresh:
        raise Stop("the new body breaks a rule of the ticket shape that the live body does not: "
                   + "; ".join(fresh))
    return [f"the live body breaks this rule already: {failure.rule}: {failure.detail}"
            for failure in failures]


def dated(line: str) -> bool:
    if not line.startswith("## "):
        return False
    for found in DATE.findall(line):
        try:
            datetime.date.fromisoformat(found)
            return True
        except ValueError:
            continue
    return False


def prepare(issue: int, body: pathlib.Path, note: pathlib.Path, out: pathlib.Path) -> str:
    after, heading = read_text(body), read_text(note)
    if not dated(heading.split("\n")[0]):
        raise Stop("the note's first line is not a `##` heading with a date in it")
    # One read for the diff and the shape check, so what was judged is what was diffed.
    shape = ticket_shape()
    raw = issue_json(issue, shape.FIELDS)
    before = raw["body"]
    if after == before:
        raise Stop("the new body is the live one")
    earlier = saved(issue, out)
    if earlier and earlier.after == before and comment_url(issue, earlier.comment) is None:
        raise Stop(f"{out} holds a rewrite whose edit is live and whose comment is not posted; finish it "
                   f"first: python3 -I tools/body_rewrite.py --post {issue} --out {out}")
    diff = changed_paragraphs(before, after)
    if not gives(diff, before, after):
        raise Stop("the diff, applied to the live body, does not give the new body exactly")
    comment = comment_of(heading, diff)
    for what, text in (("comment", comment), ("new body", after)):
        if len(text) > LIMIT:
            raise Stop(f"the {what} has {len(text)} characters, over this script's limit of {LIMIT}")
    changed = redactions(heading, before, after)
    if changed:
        raise Stop("tools/wiz_redact.py would change what this posts, to: " + "; ".join(changed))
    notes = shape_notes(shape, raw, after)

    out.mkdir(parents=True, exist_ok=True)
    for path, text in zip(saved_paths(issue, out), (before, after, comment)):
        path.write_bytes(text.encode("utf-8"))
    for line in notes:
        print(f"body-rewrite: note: {line}")
    print(comment)
    return (f"ready: nothing was written to GitHub. The live body, the new body and the comment above are "
            f"saved under {out}. Once approved: python3 -I tools/body_rewrite.py --post {issue} --out {out}")


# ---- the second step

def post(issue: int, out: pathlib.Path, written: list[str]) -> str:
    """written gains each write as it is made, for the last line of a run that fails after it."""
    held = saved(issue, out)
    if held is None:
        raise Stop(f"{out} holds no saved rewrite of #{issue}")
    try:
        diff = diff_in(held.comment)
    except Misfit as error:
        raise Stop(f"the saved comment is not one the first step wrote: {error}") from error
    if not gives(diff, held.before, held.after):
        raise Stop("the saved comment's diff, applied to the saved body, does not give the saved new body")

    live, url = live_body(issue), comment_url(issue, held.comment)
    if url:
        if live == held.before:
            raise Stop(f"the comment is at {url} and the body is the one before the edit, so the edit was "
                       "made and then undone")
        return f"done: nothing was written: the edit and its comment were made already: {url}"
    if live == held.before:
        gh("issue", "edit", str(issue), "--body-file", "-", stdin=held.after)
        written.append("the body was edited")
        if live_body(issue) != held.after:
            raise Stop("the body reads back different from the new body, so its comment was not posted")
    elif live == held.after:
        written.append("the body was edited by an earlier run")
    else:
        raise Stop("the live body is neither the saved one nor the new one: it changed since the first step")
    gh("issue", "comment", str(issue), "--body-file", "-", stdin=held.comment)
    written.append("the comment was posted")
    url = comment_url(issue, held.comment)
    if url is None:
        raise Stop("the comment reads back different: no comment of the issue has the saved text")
    return f"posted: {', and '.join(written)}: {url}"


# ---- the command line

def number(text: str) -> int:
    if not re.fullmatch(r"[1-9][0-9]*", text):
        raise argparse.ArgumentTypeError(f"{text!r} is no issue number")
    return int(text)


def arguments(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="body_rewrite.py", allow_abbrev=False,
        usage="body_rewrite.py <issue> --body <new body> --note <note> --out <dir>\n"
              "       body_rewrite.py --post <issue> --out <dir>",
        description="Rewrite an issue's body with its dated diff, in two steps.")
    parser.add_argument("issue", nargs="?", type=number)
    parser.add_argument("--post", type=number, metavar="<issue>")
    parser.add_argument("--body", type=pathlib.Path)
    parser.add_argument("--note", type=pathlib.Path)
    parser.add_argument("--out", type=pathlib.Path, required=True)
    asked = parser.parse_args(argv)
    first = (asked.issue, asked.body, asked.note)
    if (None in first) if asked.post is None else (first != (None, None, None)):
        parser.error("name one step: an issue with --body and --note, or --post with an issue")
    return asked


def main(argv: list[str]) -> int:
    asked = arguments(argv)
    written: list[str] = []
    try:
        if asked.post is None:
            verdict = prepare(asked.issue, asked.body, asked.note, asked.out)
        else:
            verdict = post(asked.post, asked.out, written)
        code = 0
    except GhFailed as error:
        verdict, code = f"gh failed: {error}", GH_FAILED
    except Stop as error:
        verdict, code = f"stop: {error}", STOPPED
    except Exception as error:   # the script broke: a verdict all the same, never a bare traceback
        verdict, code = f"stop: the script broke: {type(error).__name__}: {error}", STOPPED
    if code and asked.post is not None:
        verdict += f". Written: {', and '.join(written) or 'nothing'}"
    elif code:
        verdict += ". Nothing was written to GitHub, and this run saved no rewrite"
        if any(path.exists() for path in saved_paths(asked.issue, asked.out)):
            verdict += f"; do not post what {asked.out} holds, which is not this one"
    print(f"body-rewrite: {' '.join(verdict.split())}")
    return code


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
