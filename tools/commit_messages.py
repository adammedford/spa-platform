#!/usr/bin/env python3
"""Reads a pull request's description and commit messages for .claude/workflows/review-queue.js and
prints what they say of later dates and closing references (#1694, ticket 6; #1742). Owner: integrator.

    python3 -I tools/commit_messages.py --repo <main checkout> --pr <number> --fork <40-hex fork point>
        --head <40-hex head> --date <YYYY-MM-DD>

A courier session runs this and returns what it printed, unchanged (GLOSSARY.md -> "Courier", "Tools
reader"). The script cannot run a command, so every commit message used to come back to it as a
session's return, and a long landing's did not fit one (#1175: 79 commits, 95,615 characters) or came
back as a stand-in (#1522). This reader judges the texts here, on disk, and prints only the verdict.

**What it reads.** The description, `gh pr view <number> --json body`, and every commit from the fork
point to the head with git, the head fetched by sha first when the clone does not hold it, as
tools/closing_references.py's lookup form does. gh's and git's output is decoded with
`surrogateescape`, so a byte that is not UTF-8 stands as a lone surrogate until it is a byte again
(#1701 Q7).

**A date later than the run's** (#525). Every YYYY-MM-DD date, month 01 to 12 and day 01 to 31, not
part of a longer run of digits, in the description and in each commit message, a merge's included. One
later than --date is an entry of laterDates: where it stands, the date, and its sentence, which is the
line it is on cut at a full stop, question or exclamation mark followed by space. The same date in the
same sentence of the same text counts once.

**The closing references** (#566, #578, #688, #1147). The rule is tools/closing_references.py's and has
no spelling here. This runs that reader's stdin form (#1701 Q1) with the description and the messages
of the commits with fewer than two parents, oldest first, and carries its answer whole: closing is
"references" with each #n in references, "refused" with its sentence in closingSaid, or "unjudged"
with why in closingSaid. Any answer outside that reader's status table is unjudged, so a caller that
passes only "references" fails closed (CODING_STANDARDS.md -> "A check fails closed").

**The record**, one JSON object on one line: step ("commit-messages"), pr, fork, head and date as
given, commits (how many were read), laterDates with laterDatesCount, references with referencesCount,
closing, closingSaid, failed and log. Each list stands beside its count, so a courier that drops an
entry returns a record that is not this read's. failed names what could not be read; the rest is then
empty, and closing is "unjudged". A byte that is not UTF-8 prints as U+FFFD, and every character
outside ASCII as a JSON escape. The record is also written to
`<repo>/.scratch/review-queue/log/<date>/pr-<number>/commit-messages.json`, and nothing else is.

Exit 0: read whole, and the closing references are named. 1: the record names a refusal, an answer
that could not be judged, or what could not be read. 2: no record, the arguments were wrong.

Test companion: tools/commit_messages_tests.py, which holds .claude/workflows/fixtures/
commit-messages.json, the records review-queue_tests.mjs serves as the courier's returns, to the keys
this reader prints. Python 3.9 compatible, run under `python3 -I` (D-3 in docs/dependencies.md).
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import subprocess
import sys

FULL_SHA = re.compile(r"[0-9a-f]{40}")
RUN_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
# [0-9] and not \d, which matches digits outside ASCII in a str.
DATE_IN_TEXT = re.compile(r"(?<![0-9])[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])(?![0-9])")
LINE_END = re.compile(r"\r?\n")
SENTENCE_END = re.compile(r"(?<=[.!?])\s+")
SURROGATE = re.compile("[\ud800-\udfff]")
REFERENCE = re.compile(r"#[0-9]+")
CLOSING_READER = pathlib.Path(__file__).resolve().parent / "closing_references.py"


class Unread(Exception):
    """The description or the commits could not be read: the message says which and why."""


def printable(text: str) -> str:
    """`text` with each lone surrogate, a byte that was not UTF-8, as U+FFFD: a record a session
    returns holds only characters."""
    return SURROGATE.sub("\ufffd", text)


def call(repo: pathlib.Path, *command: str) -> str:
    """One gh or git command's output, decoded with surrogateescape and its line endings kept."""
    named = " ".join(command[:3])
    try:
        done = subprocess.run(command, cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as problem:
        raise Unread(f"`{named}` could not run: {problem.strerror}") from None
    if done.returncode != 0:
        said = " ".join(done.stderr.decode("utf-8", "replace").split())
        raise Unread(f"`{named}` exited {done.returncode}: {said or 'it said nothing'}")
    return done.stdout.decode("utf-8", "surrogateescape")


def read_description(repo: pathlib.Path, pr: int) -> str:
    try:
        body = json.loads(call(repo, "gh", "pr", "view", str(pr), "--json", "body"))["body"]
    except (ValueError, KeyError, TypeError):
        raise Unread("`gh pr view` printed no JSON object with a body") from None
    if not isinstance(body, str):
        raise Unread("`gh pr view` printed a body that is no string")
    return body


def read_commits(repo: pathlib.Path, fork: str, head: str) -> list[tuple[str, int, str]]:
    """(sha, how many parents, message) for each commit after the fork point, oldest first."""
    try:
        call(repo, "git", "cat-file", "-e", f"{head}^{{commit}}")
    except Unread:
        call(repo, "git", "fetch", "-q", "origin", head)
    # NUL ends each commit: a message holds any other character and never that one.
    out = call(repo, "git", "log", "-z", "--reverse", "--format=%H%n%P%n%B", f"{fork}..{head}")
    commits = []
    for entry in out.split("\0")[:-1]:
        sha, parents, message = entry.split("\n", 2)
        commits.append((sha, len(parents.split()), message))
    return commits


def later_dates(texts: list[tuple[str, str]], run_date: str) -> list[dict]:
    """Each date after run_date in `texts`, pairs of where a text stands and the text."""
    found: list[dict] = []
    for where, text in texts:
        for line in LINE_END.split(text):
            for sentence in SENTENCE_END.split(line):
                for date in DATE_IN_TEXT.findall(sentence):
                    entry = {"where": where, "date": date, "quote": printable(sentence.strip())}
                    if date > run_date and entry not in found:
                        found.append(entry)
    return found


def closing(description: str, messages: list[str]) -> tuple[str, list[str], str]:
    """(closing, references, closingSaid): the closing-reference reader's answer."""
    row = json.dumps({"description": description, "commits": messages}).encode("ascii")
    try:
        done = subprocess.run([sys.executable, "-I", str(CLOSING_READER)], input=row,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as problem:
        return "unjudged", [], f"{CLOSING_READER.name} could not start: {problem.strerror}"
    references = done.stdout.decode("utf-8", "replace").splitlines()
    said = printable(done.stderr.decode("utf-8", "replace")).strip()
    if done.returncode == 0 and all(REFERENCE.fullmatch(line) for line in references):
        return "references", references, ""
    # A refusal is one sentence; an uncaught exception also exits 1, and is no refusal.
    if done.returncode == 1 and said and "\n" not in said:
        return "refused", [], said
    return "unjudged", [], said or f"{CLOSING_READER.name} exited {done.returncode} with no answer it documents"


def read(repo: pathlib.Path, pr: int, fork: str, head: str, date: str) -> dict:
    record = {
        "step": "commit-messages", "pr": pr, "fork": fork, "head": head, "date": date, "commits": 0,
        "laterDates": [], "laterDatesCount": 0, "references": [], "referencesCount": 0,
        "closing": "unjudged", "closingSaid": "", "failed": "",
        "log": str(repo / ".scratch" / "review-queue" / "log" / date / f"pr-{pr}" / "commit-messages.json"),
    }
    try:
        description = read_description(repo, pr)
        commits = read_commits(repo, fork, head)
    except Unread as problem:
        record["failed"] = record["closingSaid"] = printable(str(problem))
        return record
    texts = [("the pull request description", description)]
    texts += [(f"the commit message of {sha}", message) for sha, _, message in commits]
    record["commits"] = len(commits)
    record["laterDates"] = later_dates(texts, date)
    record["laterDatesCount"] = len(record["laterDates"])
    record["closing"], record["references"], record["closingSaid"] = closing(
        description, [message for _, parents, message in commits if parents < 2])
    record["referencesCount"] = len(record["references"])
    return record


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="commit_messages.py", allow_abbrev=False)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--pr", type=int, required=True)
    parser.add_argument("--fork", required=True)
    parser.add_argument("--head", required=True)
    parser.add_argument("--date", required=True)
    args = parser.parse_args(argv)
    repo = pathlib.Path(args.repo)
    if not repo.is_absolute() or not repo.is_dir():
        parser.error("--repo is the main checkout, an absolute path")
    if args.pr < 1:
        parser.error("--pr is a pull request number")
    for name in ("fork", "head"):
        if not FULL_SHA.fullmatch(getattr(args, name)):
            parser.error(f"--{name} is a full commit sha")
    if not RUN_DATE.fullmatch(args.date):
        parser.error("--date is YYYY-MM-DD")
    record = read(repo, args.pr, args.fork, args.head, args.date)
    path = pathlib.Path(record["log"])
    line = json.dumps(record, separators=(",", ":"))
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(line + "\n", encoding="ascii")
    except OSError as problem:
        # A run log that cannot be written is said beside the verdict and does not change it: the
        # script takes the printed record.
        print(f"commit-messages: the run log {path}: {problem}", file=sys.stderr)
    print(line)
    return 0 if record["closing"] == "references" else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
