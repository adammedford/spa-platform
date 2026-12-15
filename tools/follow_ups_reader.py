#!/usr/bin/env python3
"""The follow-ups pass's tools reader (#1694): reads GitHub itself and prints a record for
.claude/workflows/morning.js. Owner: integrator.

    python3 -I tools/follow_ups_reader.py window --repo <main checkout> --date <YYYY-MM-DD>
    python3 -I tools/follow_ups_reader.py window --repo <main checkout> --issue <n> [--date <YYYY-MM-DD>]

A courier session runs one of these and returns what it printed, unchanged (GLOSSARY.md ->
"Courier", "Tools reader"). The script cannot read a file, run a command or reach GitHub, so what it
judges of the follow-ups window used to come back as a reader session's return, and that return grew
with every checkpoint a pass advanced until it was refused (#1649, #1651). This reader judges the
window here, on disk, and prints only the verdict, which stays the same size however many hand-overs
there are (RECORD_BOUND).

**The window step** (#1694, ticket 1, #1714). In this order:

1. The lookup (#1082 Q9). By date: `gh issue list --state all --search "Overnight <date> in:title"`;
   by issue: `gh issue view <n>`. A listing that does not hold exactly one issue titled exactly
   "Overnight <date>", open or closed, is refused, and nothing else is run: no clock, no listing.
   The listing stays in the record, so the script judges the lookup itself (judgeLookup). A lookup
   gh could not answer is named in lookupError, never read as an empty listing (#1661).
2. The discovery clock, `date -u +%Y-%m-%dT%H:%M:%SZ`, before any listing (Q9 of #599): the
   discovery start, which the follow-ups comment records as the next checkpoint. It is read through
   `date` on PATH, so the companion's log orders it against the gh calls.
3. The Overnight issues: `gh issue list --state all --limit 2000`, the titles matched here. A listing
   at its limit may miss an Overnight issue's checkpoint, and is named.
4. Each Overnight issue's comments, `gh api --paginate --slurp`. Of Adam's "## Morning" and
   "## Follow-ups" comments, each comment's last "Follow-ups window:" line is read, and only one that
   opens "checkpoint advanced to <boundary>;" records a checkpoint (#514). The hand-overs are reduced
   on disk: the latest boundary that is a UTC timestamp is the checkpoint, the first comment that
   records it its source, and every boundary that is not a timestamp is named in unread, so it is
   never passed over silently (#1651's reduction).
5. The window rules (#1649, #743): what went unread (each gh failure, the listing at its limit, a
   discovery start that is no timestamp or is before the checkpoint), and failed, when the read cannot
   tell no checkpoint from one it did not read: the listing of the Overnight issues failed, or no
   checkpoint was found and something went unread. A failed read is refused by the script, never
   taken as a backfill.

The record is written to `<repo>/.scratch/overnight/log/morning-<date>/followups-window.json`
(`morning-issue-<n>` when the date is not known) and printed as one JSON object on one line. It names
its step and the subject it was asked about, the date and issue as given ("" and 0 when not given),
and each list beside its count (listing and listingCount, unread and unreadCount), so a courier's
return of another step, another subject, or a list short of its count is not this read's. It is at
most RECORD_BOUND bytes: past it, the gaps that do not fit are folded into one unread entry that
counts them (bounded). It writes nothing else.

Exit 0: the record printed, with the window read whole. 1: the record printed, naming a refusal, a
lookup error, a failed read or what went unread. 2: no record, the arguments were wrong.

Test companion: tools/follow_ups_reader_tests.py, which holds .claude/workflows/fixtures/
follow-ups-reader.json, the records morning_tests.mjs serves as the courier's returns, to the keys
this reader prints.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import subprocess
import sys

# Adam's account, the one whose hand-overs record a checkpoint (CODING_STANDARDS.md -> "An
# authorisation is read from its author"); morning.js's ADAM.
ADAM = "adammedford"
TITLE = re.compile(r"^Overnight (\d{4}-\d{2}-\d{2})$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
UTC = re.compile(r"^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\dZ$",
                 re.ASCII)
WINDOW_LINE = "Follow-ups window: "
BOUNDARY = re.compile(r"^Follow-ups window: checkpoint advanced to (\S+?);")
HEADINGS = ("## Morning ", "## Follow-ups ")
# The listing of the Overnight issues lists every issue, without --search, whose index can miss an
# issue filed minutes ago; at this limit it may have missed one.
ISSUES_LIMIT = 2000
LOOKUP_LIMIT = 100
# The most a window record may print, in bytes: the 16,000 bytes a part reader's return is kept to
# (morning.js READ_PART_BYTES, #1649). A record holds one checkpoint and what went unread, never a
# hand-over, so it does not grow with the hand-overs (#1651); the companion holds it to this bound
# with two hundred of them.
RECORD_BOUND = 16000
# How much of failed a record past RECORD_BOUND keeps (bounded).
FAILED_HEAD = 4000


def is_utc(value: object) -> bool:
    return isinstance(value, str) and UTC.match(value) is not None


def call(repo: pathlib.Path, *args: str) -> tuple[str, str]:
    """One command in the main checkout: (stdout, "") or ("", why it failed)."""
    try:
        done = subprocess.run(list(args), cwd=repo, capture_output=True, text=True, timeout=600)
    except (OSError, subprocess.SubprocessError) as error:
        return "", f"`{' '.join(args[:3])}` could not run: {error}"
    if done.returncode != 0:
        why = (done.stderr or done.stdout).strip().splitlines()
        return "", f"`{' '.join(args[:3])}` exited {done.returncode}: {why[-1] if why else 'no output'}"
    return done.stdout, ""


def lookup(repo: pathlib.Path, date: str, issue: int) -> tuple[list, str, str]:
    """The listing, the error gh gave, and the refusal: "" when exactly one Overnight issue answers."""
    if issue:
        out, error = call(repo, "gh", "issue", "view", str(issue), "--json", "number,title,state,url")
    else:
        out, error = call(repo, "gh", "issue", "list", "--state", "all", "--search",
                          f"Overnight {date} in:title", "--json", "number,title,state",
                          "--limit", str(LOOKUP_LIMIT))
    if error:
        return [], error, ""
    try:
        got = json.loads(out)
    except ValueError:
        return [], "the lookup printed no JSON", ""
    # An answer of the wrong shape is the lookup's failure, named in lookupError, never an empty
    # listing that blames a missing Overnight issue for the reader (#1661).
    if issue and not isinstance(got, dict):
        return [], "the lookup printed no JSON object", ""
    if not issue and not isinstance(got, list):
        return [], "the lookup printed no JSON list", ""
    rows = [got] if issue else got
    listing = [{"number": r.get("number"), "title": r.get("title"), "state": r.get("state")}
               for r in rows if isinstance(r, dict)]
    if issue:
        found = next((r for r in listing if r["number"] == issue), None)
        match = TITLE.match(found["title"]) if found and isinstance(found["title"], str) else None
        if not match:
            return listing, "", f"issue {issue} is not titled \"Overnight YYYY-MM-DD\""
        if date and match.group(1) != date:
            return listing, "", f"issue {issue} is \"{found['title']}\", not \"Overnight {date}\""
        return listing, "", ""
    named = [r for r in listing if r["title"] == f"Overnight {date}"]
    if len(named) != 1:
        return listing, "", (f"found {len(named)} issues, open or closed, titled "
                             f"\"Overnight {date}\", and the follow-ups pass reads exactly one")
    return listing, "", ""


def last_window_line(body: str) -> str | None:
    """A comment's last "Follow-ups window:" line. str.splitlines splits at the set morning.js's
    PY_LINE_BREAK names, so a line here is a line there."""
    lines = [line for line in body.splitlines() if line.startswith(WINDOW_LINE)]
    return lines[-1] if lines else None


def read_window(repo: pathlib.Path, numbers: list[int], issues_error: str, count: int,
                started_at: str, clock_error: str) -> dict:
    """Steps 4 and 5: the checkpoint, its source, what went unread, and failed."""
    unread: list[str] = []
    missed: list[str] = []
    if clock_error:
        unread.append(f"the discovery clock: {clock_error}")
    elif not is_utc(started_at):
        unread.append(f"the discovery start {json.dumps(started_at)} is not a UTC timestamp")
    if issues_error:
        missed.append(f"the listing of the Overnight issues: {issues_error}")
    elif count >= ISSUES_LIMIT:
        missed.append(f"the listing of the issues returned {count} at its limit of {ISSUES_LIMIT}, "
                      "so an Overnight issue may be missing from it")
    best: tuple[str, str] | None = None
    # Each issue whose comments gh could not read, grouped by what gh said, so an outage that fails
    # every read names each issue once in one entry rather than one entry each, and the record stays
    # within RECORD_BOUND (#1649) while every gh failure is still named.
    failures: dict[str, list[int]] = {}
    for number in numbers:
        out, error = call(repo, "gh", "api", "--paginate", "--slurp",
                          f"repos/{{owner}}/{{repo}}/issues/{number}/comments")
        pages = None
        if not error:
            try:
                pages = json.loads(out)
            except ValueError:
                error = "gh printed no JSON"
        if error or not isinstance(pages, list):
            failures.setdefault(error or "gh printed no pages", []).append(number)
            continue
        for page in pages:
            for comment in page if isinstance(page, list) else []:
                if not isinstance(comment, dict):
                    continue
                body = comment.get("body") or ""
                if not isinstance(body, str) or not body.startswith(HEADINGS):
                    continue
                if (comment.get("user") or {}).get("login") != ADAM:
                    continue
                line = last_window_line(body)
                match = BOUNDARY.match(line) if line else None
                if not match:
                    continue
                url = comment.get("html_url") or f"a hand-over on #{number}"
                boundary = match.group(1)
                if not is_utc(boundary):
                    unread.append(f"the hand-over {url} records the boundary {json.dumps(boundary)}, "
                                  "which is not a UTC timestamp")
                    continue
                if best is None or boundary > best[0]:
                    best = (boundary, url)
    for why, issues in failures.items():
        missed.append(f"the hand-overs on {', '.join(f'#{n}' for n in issues)}: {why}")
    unread.extend(missed)
    if best and is_utc(started_at) and started_at < best[0]:
        unread.append(f"the discovery start {started_at} is before the checkpoint {best[0]}")
    failed = ""
    if issues_error:
        failed = f"the listing of the Overnight issues failed, so no checkpoint was read: {issues_error}"
    elif best is None and missed:
        failed = f"no checkpoint was found, and the read failed: {' | '.join(missed)}"
    return {
        "since": best[0] if best else "",
        "source": best[1] if best else "",
        # A refused read names why in failed alone: the rest of what it left unread says nothing more.
        "unread": [] if failed else unread,
        "failed": failed,
    }


def window(repo: pathlib.Path, date: str, issue: int) -> dict:
    listing, lookup_error, refused = lookup(repo, date, issue)
    record = {
        "step": "window", "date": date, "issue": issue,
        "listing": listing, "listingCount": len(listing),
        "lookupError": lookup_error, "refused": refused,
        "startedAt": "", "since": "", "source": "",
        "issues": {"count": 0, "limit": ISSUES_LIMIT, "error": ""},
        "unread": [], "unreadCount": 0, "failed": "", "log": "",
    }
    if lookup_error or refused:
        return record
    found = date or next(TITLE.match(r["title"]).group(1) for r in listing if r["number"] == issue)
    record["found"] = found
    out, clock_error = call(repo, "date", "-u", "+%Y-%m-%dT%H:%M:%SZ")
    started_at = out.strip()
    record["startedAt"] = started_at if is_utc(started_at) else ""
    out, issues_error = call(repo, "gh", "issue", "list", "--state", "all", "--limit",
                             str(ISSUES_LIMIT), "--json", "number,title")
    numbers: list[int] = []
    count = 0
    if not issues_error:
        try:
            rows = json.loads(out)
            # A listing that is no JSON list judged nothing, so it is a failed listing, never an empty
            # one read whole (CODING_STANDARDS.md -> "A check fails closed"): a dict would otherwise
            # iterate as its keys, match no title and read as a backfill.
            if not isinstance(rows, list):
                raise TypeError("not a list")
            count = len(rows)
            numbers = [r["number"] for r in rows
                       if isinstance(r, dict) and isinstance(r.get("title"), str)
                       and TITLE.match(r["title"]) and isinstance(r.get("number"), int)]
        except (ValueError, TypeError):
            issues_error = "gh printed no JSON list"
    record["issues"] = {"count": count, "limit": ISSUES_LIMIT, "error": issues_error}
    judged = read_window(repo, numbers, issues_error, count, started_at, clock_error)
    record.update(judged)
    record["unreadCount"] = len(record["unread"])
    return record


def bounded(record: dict) -> str:
    """The record as one JSON line of at most RECORD_BOUND bytes. The checkpoint never grows it, but
    each gap is named: one unread entry per distinct gh failure of the comment reads (each naming its
    issues) and one per boundary that is no timestamp, and failed joins the gaps of a read with no
    checkpoint. Many distinct failures, or many malformed boundaries, would otherwise print a record
    past the bound a courier's return is kept to (#1649). Past the bound, failed is cut to its head and
    the unread entries that do not fit are folded into one that counts them, so the record still says
    something went unread and the checkpoint is kept; unreadCount stays the length of unread, which the
    courier read holds. The run log holds the same bounded record."""
    def line() -> str:
        return json.dumps(record, ensure_ascii=False, separators=(",", ":"))

    def fits() -> bool:
        return len(line().encode("utf-8")) <= RECORD_BOUND

    if fits():
        return line()
    failed = record["failed"].encode("utf-8")
    if len(failed) > FAILED_HEAD:
        record["failed"] = (failed[:FAILED_HEAD].decode("utf-8", errors="ignore")
                            + f" ... cut to keep the record within {RECORD_BOUND} bytes")
    unread = list(record["unread"])
    for keep in range(len(unread), -1, -1):
        folded = len(unread) - keep
        record["unread"] = unread[:keep] + (
            [f"{folded} more went unread, left out to keep the record within {RECORD_BOUND} bytes"]
            if folded else [])
        record["unreadCount"] = len(record["unread"])
        if fits():
            return line()
    # The last resort: the lookup's rows that are no Overnight issue, which judgeLookup never counts.
    record["listing"] = [r for r in record["listing"]
                         if isinstance(r.get("title"), str) and TITLE.match(r["title"])]
    record["listingCount"] = len(record["listing"])
    return line()


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="follow_ups_reader.py", description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="step", required=True)
    step = sub.add_parser("window", help="the lookup, the discovery clock and the checkpoint")
    step.add_argument("--repo", required=True)
    step.add_argument("--date", default="")
    step.add_argument("--issue", type=int, default=0)
    try:
        args = parser.parse_args(argv)
    except SystemExit as stop:
        return 2 if stop.code else 0
    repo = pathlib.Path(args.repo)
    if not repo.is_absolute() or not repo.is_dir():
        print("follow-ups-reader: --repo must be the main checkout, an absolute path", file=sys.stderr)
        return 2
    if args.date and not DATE.match(args.date):
        print("follow-ups-reader: --date is YYYY-MM-DD", file=sys.stderr)
        return 2
    if not args.date and args.issue <= 0:
        print("follow-ups-reader: one of --date and --issue is required", file=sys.stderr)
        return 2
    record = window(repo, args.date, args.issue if args.issue > 0 else 0)
    found = record.pop("found", "") or args.date
    run_log = repo / ".scratch" / "overnight" / "log" / (f"morning-{found}" if found else f"morning-issue-{args.issue}")
    path = run_log / "followups-window.json"
    record["log"] = str(path)
    line = bounded(record)
    try:
        run_log.mkdir(parents=True, exist_ok=True)
        path.write_text(line + "\n", encoding="utf-8")
    except OSError as error:
        record["unread"].append(f"the run log {path}: {error}")
        record["unreadCount"] = len(record["unread"])
        line = bounded(record)
    print(line)
    whole = not (record["lookupError"] or record["refused"] or record["failed"] or record["unread"])
    return 0 if whole else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
