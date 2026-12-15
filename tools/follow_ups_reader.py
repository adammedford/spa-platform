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

The record is written to `<repo>/.scratch/overnight/log/morning-<date>/followups-window.txt`
(`morning-issue-<n>` when the date is not known), JSON named .txt, as the discovery step's progress is,
because a later morning's Replay reads every .json file in that directory as a phase file (#1716), and printed as one JSON object on one line. It
names its step and the subject it was asked about, the date and issue as given ("" and 0 when not given),
and each list beside its count (listing and listingCount, unread and unreadCount), so a courier's
return of another step, another subject, or a list short of its count is not this read's. It is at
most RECORD_BOUND bytes: past it, the gaps that do not fit are folded into one unread entry that
counts them (bounded). It writes nothing else.

Exit 0: the record printed, with the window read whole. 1: the record printed, naming a refusal, a
lookup error, a failed read or what went unread. 2: no record, the arguments were wrong.

    python3 -I tools/follow_ups_reader.py discovery --repo <main checkout> --date <YYYY-MM-DD> --page <k>

**The discovery step** (#1694, ticket 3, #1716). It reads the window from the window step's record
on disk, `morning-<date>/followups-window.txt`, never from the script, and echoes it (window), so a
record read against another window is not this read's. A window record that is missing, unreadable or
names a refusal, a lookup error or a failed read fails the discovery (failed). Then:

1. The pull requests into main, `gh pr list --state all --base main --limit 1000`: a listing gh
   could not answer, or one at its limit, is named unread. With a checkpoint, the issue comments since
   it, `gh api --paginate --slurp "repos/{owner}/{repo}/issues/comments?since=<checkpoint>"`, give the
   pull requests whose comments since then hold a record line; a failed one is named.
2. Which to read (#514, Q9 to Q17 of #599): a row that is open, merged at or after the checkpoint or
   updated at or after it, and each pull request the comment listing names that the listing holds (each
   it names, when the listing failed, its state read with `gh pr view`). A row with no state or with a
   time that is no UTC timestamp is named unread. With no checkpoint, every row (a backfill).
3. Each one's comments and reviews, `gh api --paginate --slurp`, judged through the repository's record
   reader, tools/review_record.py, loaded by path as tools/implement_ticket.py loads a sibling: its
   records() reads the record line, the repository accounts and the COMMENTED reviews, and the latest
   record is the last of them by time, as morning.js's latestRecordOf orders them. So the record
   pattern has no spelling here. A read gh failed, or one the record reader cannot judge, is named
   unread, one entry per distinct failure naming its pull requests (#1649).
4. The counts (open, merged since, records since as comments and as COMMENTED reviews), and the fetch
   index: for each pull request kept (open, merged since, or its latest record since the checkpoint)
   whose latest record holds the follow-ups table's header, that record's URL, kind, time, association,
   state, bytes and the newlines it ends in (tail), and no first characters (#1694).
5. The open Apply tickets of every night, `gh issue list --state open --limit 500`, each cut to its
   number, title, URL, state, author and Raised-by line (#481), and OWNERSHIP.md from --repo with its
   byte count (#479).

**Running.** The step keeps its progress in `morning-<date>/followups-discovery.txt` and, once
DISCOVERY_SECONDS have passed (--seconds), stops after the pull request in hand and prints a record
whose status is "running"; the next call continues from what it kept, while the window record it kept
it against is the one on disk. A pull request is the smallest unit: a call reads at least one.

**The finished record** (status "done") names its step, the date and the page asked for, and carries
the counts, unread with unreadCount, applyTickets with applyTicketsCount, the ownership text with
ownershipBytes, and one page of the fetch index: fetch {page, pages, total, first, entries}, whole
entries within PAGE_BYTES, first the index in the whole fetch index of its first entry. Every page is
cut from the one finished read on disk, so a later page reads nothing from GitHub. Exit 0: done, read
whole. 1: done naming what went unread or a failed read. 3: running. 2: the arguments were wrong.

Test companion: tools/follow_ups_reader_tests.py, which holds .claude/workflows/fixtures/
follow-ups-reader.json, the records morning_tests.mjs serves as the courier's returns, to the keys
this reader prints.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import pathlib
import re
import subprocess
import sys
import time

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
# The most a window record may print, in bytes: the 16,000 bytes a part reader's return was kept to
# (#1649) until the discovery step replaced the part readers (#1716). A record holds one checkpoint and what went unread, never a
# hand-over, so it does not grow with the hand-overs (#1651); the companion holds it to this bound
# with two hundred of them.
RECORD_BOUND = 16000
# How much of failed a record past RECORD_BOUND keeps (bounded).
FAILED_HEAD = 4000

# The discovery step (#1716).
# The most one page of the fetch index holds, in bytes of its entries as compact JSON: the 16,000 bytes
# the part readers kept to (#1649), so a backfill asks for a few pages (#1694, "The finished record").
PAGE_BYTES = 16000
# How long one call reads before it keeps its progress and says running: under the courier's 600-second
# Bash timeout with room for the pull request in hand. A pull request costs two gh reads, about half a
# second each on 2026-12-15 (ten reads of this repository's comments and reviews, 0.39 s to 0.65 s), so
# the 322-pull-request backfill of 2026-12-10 is about 330 s: two calls, one running answer. morning.js's
# COURIER_RUNNING bounds the running answers from that case.
DISCOVERY_SECONDS = 300
PRS_LIMIT = 1000
APPLY_LIMIT = 500
APPLY_TITLE = re.compile(r"^(Apply|The rest of) Q[0-9]+ of Overnight ")
RAISED_BY = re.compile(r"^\*\*Raised by:\*\*.*$", re.MULTILINE)
PR_STATES = ("OPEN", "CLOSED", "MERGED")
# The pull request a comment URL names, and a line that looks like a record (the comment listing's
# filter, looser than the record reader's rule, which judges each pull request's own read).
PULL_URL = re.compile(r"/pull/([0-9]+)#")
LOOSE_RECORD = re.compile(r"Reviewed [0-9a-f]{40} against [0-9a-f]{40}: (merge|hold)")
# How many bytes of unread a discovery record keeps before it folds the rest into one counting entry.
UNREAD_BYTES = 4000


def record_reader():
    """tools/review_record.py, the repository's one record reader (#67), loaded by path beside this
    file, so the record line, the repository accounts and COMMENTED are its rule and nobody's copy."""
    path = pathlib.Path(__file__).resolve().parent / "review_record.py"
    spec = importlib.util.spec_from_file_location("review_record", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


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


WINDOW_ECHO = ("date", "issue", "since", "source", "startedAt")


def run_log_of(repo: pathlib.Path, date: str) -> pathlib.Path:
    return repo / ".scratch" / "overnight" / "log" / f"morning-{date}"


def gh_json(repo: pathlib.Path, *args: str) -> tuple[object, str]:
    out, error = call(repo, *args)
    if error:
        return None, error
    try:
        return json.loads(out), ""
    except ValueError:
        return None, "gh printed no JSON"


def fold(unread: list[str]) -> list[str]:
    """unread within UNREAD_BYTES: the entries past it folded into one that counts them."""
    kept: list[str] = []
    size = 0
    for k, entry in enumerate(unread):
        size += len(json.dumps(entry, ensure_ascii=False).encode("utf-8")) + 1
        if size > UNREAD_BYTES and k:
            return kept + [f"{len(unread) - k} more went unread, left out to keep the record within "
                           f"{UNREAD_BYTES} bytes of unread"]
        kept.append(entry)
    return kept


def list_discovery(repo: pathlib.Path, since: str) -> dict:
    """The listings: the pull requests to read, what went unread, and the open Apply tickets."""
    unread: list[str] = []
    rows, error = gh_json(repo, "gh", "pr", "list", "--state", "all", "--base", "main", "--limit",
                          str(PRS_LIMIT), "--json", "number,state,mergedAt,updatedAt")
    if not error and not isinstance(rows, list):
        error = "gh printed no JSON list"
    if error:
        unread.append(f"the listing of pull requests into main: {error}")
        rows = []
    elif len(rows) >= PRS_LIMIT:
        unread.append(f"the listing of pull requests into main returned {len(rows)} at its limit of "
                      f"{PRS_LIMIT}, so it may be truncated")
    listing_failed = bool(error)
    to_read: list[int] = []
    states: dict[str, list] = {}
    for row in rows:
        number = row.get("number") if isinstance(row, dict) else None
        if not isinstance(number, int) or isinstance(number, bool):
            unread.append("a row of the listing of pull requests into main with no number")
            continue
        state, merged, updated = row.get("state"), row.get("mergedAt") or "", row.get("updatedAt")
        if (state not in PR_STATES or not is_utc(updated)
                or not (is_utc(merged) if state == "MERGED" else merged == "")):
            unread.append(f"#{number} in the listing carries state {json.dumps(state)}, mergedAt "
                          f"{json.dumps(row.get('mergedAt'))} and updatedAt {json.dumps(updated)}, which "
                          "are not a state and UTC timestamps")
            continue
        states[str(number)] = [state, merged]
        if state == "OPEN" or merged >= since or updated >= since:
            to_read.append(number)
    if since:
        pages, error = gh_json(repo, "gh", "api", "--paginate", "--slurp",
                               f"repos/{{owner}}/{{repo}}/issues/comments?since={since}&per_page=100")
        if not error and not (isinstance(pages, list) and all(isinstance(p, list) for p in pages)):
            error = "gh printed no list of pages"
        if error:
            unread.append(f"the listing of issue comments since {since}: {error}")
        else:
            for page in pages:
                for comment in page:
                    if not isinstance(comment, dict):
                        continue
                    match = PULL_URL.search(str(comment.get("html_url") or ""))
                    if not match or not LOOSE_RECORD.search(str(comment.get("body") or "")):
                        continue
                    number = int(match.group(1))
                    if number not in to_read and (listing_failed or str(number) in states):
                        to_read.append(number)
    issues, error = gh_json(repo, "gh", "issue", "list", "--state", "open", "--limit", str(APPLY_LIMIT),
                            "--json", "number,title,body,url,state,author")
    if not error and not isinstance(issues, list):
        error = "gh printed no JSON list"
    apply_tickets = []
    for issue in issues if not error else []:
        if not (isinstance(issue, dict) and APPLY_TITLE.match(str(issue.get("title") or ""))):
            continue
        raised = RAISED_BY.search(str(issue.get("body") or ""))
        author = issue.get("author") if isinstance(issue.get("author"), dict) else {}
        apply_tickets.append({"number": issue.get("number"), "title": issue.get("title"),
                              "url": issue.get("url") or "", "state": issue.get("state") or "",
                              "author": {"login": author.get("login") or ""},
                              "raisedBy": raised.group(0) if raised else ""})
    return {"listed": True, "toRead": to_read, "states": states, "unread": unread,
            "listingFailed": listing_failed, "applyTickets": apply_tickets,
            "applyTicketsError": f"the listing of the open Apply tickets: {error}" if error else ""}


def read_pull(repo: pathlib.Path, reader, number: int, known: list | None, since: str) -> dict:
    """One pull request: its latest record judged by the record reader, what it counts, and its fetch
    index entry when it is kept and that record holds the follow-ups table."""
    if known is None:
        # Named by the comment listing alone, when the listing failed: its state read on its own.
        view, error = gh_json(repo, "gh", "pr", "view", str(number), "--json", "number,state,mergedAt")
        if error or not isinstance(view, dict):
            return {"error": error or "gh printed no JSON object"}
        known = [view.get("state"), view.get("mergedAt") or ""]
    state, merged = known
    if state not in PR_STATES or not (is_utc(merged) if state == "MERGED" else merged == ""):
        return {"error": f"read with the state {json.dumps(state)} and the merge time {json.dumps(merged)}"}
    listings = {}
    for kind, path in (("comments", f"repos/{{owner}}/{{repo}}/issues/{number}/comments"),
                       ("reviews", f"repos/{{owner}}/{{repo}}/pulls/{number}/reviews")):
        pages, error = gh_json(repo, "gh", "api", "--paginate", "--slurp", path)
        if error:
            return {"error": error}
        listings[kind] = pages
    try:
        found, _ = reader.records(listings)
    except reader.Unreadable as unreadable:
        return {"error": f"the record reader could not judge it: {unreadable}"}
    entries: dict[str, tuple[dict, str, str]] = {}
    for kind, at_field in (("comments", "created_at"), ("reviews", "submitted_at")):
        for page in listings[kind]:
            for entry in page:
                if isinstance(entry.get("html_url"), str):
                    entries.setdefault(entry["html_url"], (entry, "comment" if kind == "comments" else "review",
                                                           entry.get(at_field)))
    since_urls: dict[str, set] = {"comment": set(), "review": set()}
    for record in found:
        entry, kind, at = entries[record.url]
        if not is_utc(at):
            return {"error": f"{record.url} carries the time {json.dumps(at)}, not a UTC timestamp"}
        if at >= since:
            since_urls[kind].add(record.url)
    # The latest record: the last by time, a tie going to the later one in the record reader's order
    # (comments, then reviews), as morning.js's latestRecordOf orders them.
    latest = sorted(found, key=lambda record: record.at)[-1] if found else None
    result = {"error": "", "open": state == "OPEN", "merged": state == "MERGED" and merged >= since,
              "comments": len(since_urls["comment"]), "reviews": len(since_urls["review"]), "fetch": None}
    if latest is None:
        return result
    entry, kind, at = entries[latest.url]
    keep = result["open"] or result["merged"] or at >= since
    body = entry.get("body") or ""
    if keep and reader.FOLLOW_UP_HEAD_FOUR in body:
        result["fetch"] = {"pr": number, "url": latest.url, "kind": kind, "at": at,
                           "bytes": len(body.encode("utf-8")), "tail": len(body) - len(body.rstrip("\n")),
                           "association": entry.get("author_association") or "",
                           "state": entry.get("state") or "" if kind == "review" else ""}
    return result


def pages_of(entries: list[dict]) -> list[tuple[int, list[dict]]]:
    """The fetch index cut into pages of whole entries within PAGE_BYTES; one larger is a page alone."""
    pages: list[tuple[int, list[dict]]] = []
    current: list[dict] = []
    size = 2
    first = 0
    for k, entry in enumerate(entries):
        cost = len(json.dumps(entry, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) + 1
        if current and size + cost > PAGE_BYTES:
            pages.append((first, current))
            current, size, first = [], 2, k
        current.append(entry)
        size += cost
    pages.append((first, current))
    return pages


def discovery(repo: pathlib.Path, date: str, page: int, seconds: float) -> tuple[dict, int]:
    run_log = run_log_of(repo, date)
    state_path = run_log / "followups-discovery.txt"
    record = {
        "step": "discovery", "date": date, "page": page, "status": "done",
        "window": {"date": "", "issue": 0, "since": "", "source": "", "startedAt": ""}, "progress": {"read": 0, "of": 0},
        "counts": {"open": 0, "merged": 0, "comments": 0, "reviews": 0},
        "unread": [], "unreadCount": 0, "applyTickets": [], "applyTicketsCount": 0, "applyTicketsError": "",
        "ownership": "", "ownershipBytes": 0,
        "fetch": {"page": page, "pages": 0, "total": 0, "first": 0, "entries": []},
        "failed": "", "log": str(state_path),
    }
    window_path = run_log / "followups-window.txt"
    try:
        window = json.loads(window_path.read_text(encoding="utf-8"))
        if not isinstance(window, dict):
            raise ValueError("it holds no JSON object")
    except (OSError, ValueError) as error:
        record["failed"] = f"the window record {window_path} could not be read: {error}"
        return record, 1
    echo = {k: window.get(k) for k in WINDOW_ECHO}
    record["window"] = echo
    named = window.get("lookupError") or window.get("refused") or window.get("failed")
    since = window.get("since")
    if named or not isinstance(since, str) or (since and not is_utc(since)):
        record["failed"] = (f"the window record {window_path} names no window to read: "
                            f"{named or 'its checkpoint ' + json.dumps(since) + ' is no UTC timestamp'}")
        return record, 1
    try:
        kept = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        kept = None
    # Progress kept against another window is another read's: it starts again.
    progress = kept if isinstance(kept, dict) and kept.get("window") == echo else {"window": echo, "done": {}}

    def save() -> str:
        try:
            run_log.mkdir(parents=True, exist_ok=True)
            state_path.write_text(json.dumps(progress, ensure_ascii=False) + "\n", encoding="utf-8")
            return ""
        except OSError as error:
            return f"the progress file {state_path}: {error}"

    start = time.monotonic()
    worked = False
    if not progress.get("finished"):
        if not progress.get("listed"):
            progress.update(list_discovery(repo, since))
            worked = True
            error = save()
            if error:
                record["failed"] = error
                return record, 1
        reader = record_reader()
        for number in progress["toRead"]:
            if str(number) in progress["done"]:
                continue
            if worked and time.monotonic() - start >= seconds:
                record["status"] = "running"
                record["progress"] = {"read": len(progress["done"]), "of": len(progress["toRead"])}
                return record, 3
            progress["done"][str(number)] = read_pull(repo, reader, number, progress["states"].get(str(number)),
                                                      since)
            worked = True
            error = save()
            if error:
                record["failed"] = error
                return record, 1
        failures: dict[str, list[int]] = {}
        counts = {"open": 0, "merged": 0, "comments": 0, "reviews": 0}
        entries = []
        for number in progress["toRead"]:
            done = progress["done"][str(number)]
            if done["error"]:
                failures.setdefault(done["error"], []).append(number)
                continue
            counts["open"] += done["open"]
            counts["merged"] += done["merged"]
            counts["comments"] += done["comments"]
            counts["reviews"] += done["reviews"]
            if done["fetch"]:
                entries.append(done["fetch"])
        unread = list(progress["unread"])
        unread += [f"the comments and reviews of {', '.join(f'#{n}' for n in numbers)}: {why}"
                   for why, numbers in failures.items()]
        if progress["applyTicketsError"]:
            unread.append(progress["applyTicketsError"])
        try:
            ownership = (repo / "OWNERSHIP.md").read_text(encoding="utf-8")
        except (OSError, ValueError):
            ownership = ""
        progress.update({"finished": True, "counts": counts, "entries": entries, "unreadAll": fold(unread),
                         "ownership": ownership})
        error = save()
        if error:
            record["failed"] = error
            return record, 1
    pages = pages_of(progress["entries"])
    record.update({
        "progress": {"read": len(progress["done"]), "of": len(progress["toRead"])},
        "counts": progress["counts"], "unread": progress["unreadAll"], "unreadCount": len(progress["unreadAll"]),
        "applyTickets": progress["applyTickets"], "applyTicketsCount": len(progress["applyTickets"]),
        "applyTicketsError": progress["applyTicketsError"],
        "ownership": progress["ownership"], "ownershipBytes": len(progress["ownership"].encode("utf-8")),
    })
    if not 1 <= page <= len(pages):
        record["failed"] = f"page {page} was asked for, and the fetch index has {len(pages)}"
        record["fetch"] = {"page": page, "pages": len(pages), "total": len(progress["entries"]), "first": 0,
                           "entries": []}
        return record, 1
    first, entries = pages[page - 1]
    record["fetch"] = {"page": page, "pages": len(pages), "total": len(progress["entries"]), "first": first,
                       "entries": entries}
    return record, 1 if record["unread"] else 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="follow_ups_reader.py", description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="step", required=True)
    step = sub.add_parser("window", help="the lookup, the discovery clock and the checkpoint")
    step.add_argument("--repo", required=True)
    step.add_argument("--date", default="")
    step.add_argument("--issue", type=int, default=0)
    found = sub.add_parser("discovery", help="the pull requests the window reaches, as a fetch index")
    found.add_argument("--repo", required=True)
    found.add_argument("--date", required=True)
    found.add_argument("--page", type=int, default=1)
    found.add_argument("--seconds", type=float, default=DISCOVERY_SECONDS)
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
    if args.step == "discovery":
        if args.page < 1 or args.seconds < 0:
            print("follow-ups-reader: --page is a positive integer and --seconds no less than 0", file=sys.stderr)
            return 2
        record, status = discovery(repo, args.date, args.page, args.seconds)
        print(json.dumps(record, ensure_ascii=False, separators=(",", ":")))
        return status
    if not args.date and args.issue <= 0:
        print("follow-ups-reader: one of --date and --issue is required", file=sys.stderr)
        return 2
    record = window(repo, args.date, args.issue if args.issue > 0 else 0)
    found = record.pop("found", "") or args.date
    run_log = repo / ".scratch" / "overnight" / "log" / (f"morning-{found}" if found else f"morning-issue-{args.issue}")
    path = run_log / "followups-window.txt"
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
