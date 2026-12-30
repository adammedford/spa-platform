#!/usr/bin/env python3
"""Test companion for tools/land.sh: every way it stops, what it hands gh at the merge, and what it
does once the merge is in.

Owner: integrator. Decided in #66 (archived overnight ticket 69, Q1 to Q20), which built it up to
the merge; the cases past the merge are #97's. The tool choice is D-3 in docs/dependencies.md.

**What runs is the script itself.** Each case runs the tracked file's current bytes, whole, in place,
through the interface any caller has: its arguments, standard input, the working directory, PATH
and the environment. An extracted or retyped fragment never counts, and land.sh carries no switch
put there so a test could reach it. That rules out how 2c9962f was verified -- with the parse loop
copied into a scratch script, which a later edit can drift away from.

**The interpreter is named.** Every case but one runs `/bin/bash <absolute path of land.sh>`, so a
Mac with Homebrew's bash first on PATH still tests the 3.2 that macOS ships, which the script's
header targets. The one exception runs the file through its shebang, so the executable bit and the
`#!` line are under test too. The companion prints that interpreter's version before its first
case, and when SCRIPT_TESTS_REQUIRE_BASH is set (CI's macOS job sets it to 3.2) a different version
fails the run rather than skipping it: an image change must not quietly turn the 3.2 job into a
bash 5 run.

**A constructed environment, inheriting nothing.** PATH is the case's own bin directory and nothing
else; HOME is inside the case's throwaway directory; GIT_CONFIG_NOSYSTEM=1, GIT_CONFIG_GLOBAL names
an empty file, and LC_ALL=C. A case that needs another variable sets it on purpose, as the CDPATH
case does. The reason is the route to a real merge: `GH_REPO` exported in a caller's shell, with a
real gh reachable on PATH, would let a case act on a live pull request, and both CI runner images
carry a real gh. `GIT_DIR` or `CDPATH` inherited would change what git or `cd` does.

**Real git; a double for gh and for python3.** Every git call land.sh makes works offline, so each
case builds a bare `origin` and a clone of it in its throwaway directory and lets the refusals meet
git itself. gh is the one call that leaves the machine, so each case's bin holds a strict gh double:
it answers the six `pr view` shapes land.sh and its readers use, the two `api` listings of the
pull request's comments and reviews (from the case's own fixtures), the `api` reads of an issue a
Closes line names and of its comments (from the case's `issues`, or an issue with no labels and no
comments for one it does not name, #530), the `api` listing of the open issues (from the case's
`open_issues`, none by default, #531), and `pr merge`, and it records every call's arguments. Any
other call is recorded and exits 97, which turns a new gh call in land.sh into a red case instead
of an empty answer. land.sh runs python3 before its merge once for tools/closing_references.py
beside it, which reads the description and judges its closing references (#1741), once for each
ticket its description closes, for tools/decision_citation.py beside it, once for
tools/review_record.py beside it, and once for tools/overnight_answers.py beside it, and the double
hands all four readers' calls to the real interpreter, so every case reads its closing references,
its decisions, its records and the overnight answers with the real readers (#67, #530, #531,
#1741). After the merge it derives the roadmap and then,
for a merge into main only, deletes the branches the merge finished, and the double records each of
those calls with the directory it ran in. The merge body is an argument, so its bytes are in the
record of the merge call, and they are what expose a wrong path: a body path checked in one
directory and read in another reaches gh as other bytes or none. land.sh refuses a landing with no
body, or an empty one (#552), so each case carries a body file beside its clone and passes it as
`case.with_body`; the refusal cases write over it or leave it out.

**Most cases stop at the merge.** Their gh double fails `pr merge`, and their python3 double fails
the two calls after it, so none of them gets past a merge.

**The cases past the merge (#97)** run the same script with doubles as strict, past a merge that
goes through. Their gh double makes it as GitHub does: from a clone of the case's origin standing in
for GitHub's side, it puts a merge commit on the base, with the pinned head as its second parent and
the subject and body as its message, and pushes it, so land.sh's own `git fetch origin` brings it
back. The roadmap step runs the real tools/roadmap.py, which the python3 double hands to the real
interpreter. The case's clone holds copies of the five files it reads, taken from this checkout
when the case runs, with their generated blocks made current for the case's own history, so a merge
subject that lands a plan row moves the blocks and one that names no row leaves them. That was
#97's to decide. The other way was a python3 double that rewrites the two files itself: faster, and
blind to the plan, but each case would then decide whether the blocks move, so no case could show
the merge subject moving them, or land.sh deriving them from the tree the merge made. The branch
cleanup after it is the double's to answer, and it deletes nothing and prints nothing:
tools/prune_branches_tests.py runs the real cleanup, past a merge of its own.

**No detached housekeeping.** Each repository, clone and bare origin is made with `gc.auto=0` and
`maintenance.auto=false`. The cases fetch and commit, which is when git may start `gc --auto` or
`maintenance run --auto` in the background, and a background writer is a cleanup race.

**Every `die` has a case.** A refusal is any exit before the merge call, with or without a `land:`
line, or the one `die` after it, when the worktree cannot fast-forward onto the merge. The last case
to run reads land.sh and fails naming any `die` in it that no case produced, or whose message it
cannot match to a `land:` line, so a refusal added later without a case turns this companion red.
Run the whole file: a subset leaves that closing case with less to see.

Each case asserts the exit status, the `land:` line by the fragment that names the refusal (not the
whole sentence, so a rewording is not a test edit), and exactly what the gh double recorded. A case
past the merge also asserts what origin holds afterwards, the python3 calls and where each ran, and,
when the blocks moved, the refresh commit's parent, paths and subject.

**The cases run at the same time** (#107), on the threads of tools/companion_runner.py: one per
CPU, up to eight, unless SCRIPT_TESTS_JOBS names another number. That rests on each case keeping to
its own throwaway directory and its own constructed environment. No case changes the working
directory, os.environ or anything else the process shares, and a new case must not either, but for
one list: Case.run appends each run's standard error to OBSERVED, which CPython does atomically
(https://docs.python.org/3/faq/library.html#what-kinds-of-global-value-mutation-are-thread-safe),
and only the completeness case reads it. That case runs alone, once every other case has finished,
and reports last. The tools in a case's bin directory are links to wrappers written once for the
run, because on the Mac this was measured on a newly written file costs about 45 ms more the first
time it runs; the doubles are still each case's own.

**The closing-reference rule is a shared table** (#745). The rule land.sh applies is
tools/closing_references.py's, which land.sh runs in its lookup form (#1741).
tools/commit_messages.py runs that reader's stdin form for .claude/workflows/review-queue.js before
a review spends an agent on the description (#688, #1742). The rows of
.claude/workflows/fixtures/closing-references.json are what the reader answers:
tools/closing_references_tests.py runs every row through the stdin form and holds the table's shape
check, so a change to the rule and not the table fails it. This companion runs four rows through
land.sh, so through the reader's lookup form, the one form only a real run reaches (#1701, seam 2):
row 55, a reference-style link whose target is on a later line, in the C locale, which proves the
lookup form reads the whole description and words the link sentence as land.sh prints it; and the
three rows marked `locales` under C.UTF-8, which put bytes outside ASCII through the lookup form's
reads of gh and git. Its hand-written ClosesTests keep what only a real run shows (a merge's
message never counts, the head fetched by sha before its commits are read, --unreviewed lifting
nothing, unreadable commits and an unreadable description refused, the unnamed tickets' and the
owner/repo form's sentences in the lookup form's wording) and the pure-rule cases #745 left in
place. GitHubListTests holds the lookup form's check against GitHub's own list of the tickets the
description closes (#1713), which the stdin form never makes. A change to the reader earns this companion through the line below, since the lookup form is
proved only here, and so does a change to the table, since four of its rows run here; a change to
the table also earns every workflow companion through its directory.

Checkout inputs: .claude/workflows/fixtures/closing-references.json tools/closing_references.py

Run: python3 -I tools/land_tests.py
"""

from __future__ import annotations

import importlib.util
import json
import os
import pathlib
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from typing import NamedTuple

ROOT = pathlib.Path(__file__).resolve().parent.parent
# The closing-reference rows tools/closing_references.py, which land.sh runs, answers (#745, #1741);
# four of them run here, below ClosesTests.
CLOSING_TABLE = ROOT / ".claude" / "workflows" / "fixtures" / "closing-references.json"
CLOSING_ROWS = json.loads(CLOSING_TABLE.read_text())["rows"]
spec = importlib.util.spec_from_file_location("companion_runner", ROOT / "tools" / "companion_runner.py")
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
SCRIPT = ROOT / "tools" / "land.sh"
READER = ROOT / "tools" / "review_record.py"
CITATION = ROOT / "tools" / "decision_citation.py"
ANSWERS = ROOT / "tools" / "overnight_answers.py"
CLOSING = ROOT / "tools" / "closing_references.py"
CLEANUP = ROOT / "tools" / "prune_branches.py"
SWEEP = ROOT / "tools" / "sweep_worktrees.py"
BASH = "/bin/bash"
REQUIRE_BASH = "SCRIPT_TESTS_REQUIRE_BASH"

# The real tools land.sh runs, besides gh and python3, which get doubles. Each is reached from the
# case's bin directory, which is the whole of the case's PATH.
TOOLS = ("git", "dirname", "basename", "awk")

# What tools/roadmap.py reads and writes. A case that goes past the merge commits copies of these,
# taken from this checkout when it runs, so the real roadmap.py derives the blocks from that case's
# own merge subjects; tools/prune_branches_tests.py builds its cases from the same five.
ROADMAP_FILES = (
    "tools/roadmap.py",
    "README.md",
    "docs/roadmap.md",
    "docs/plan/03-workstreams-and-tasks.md",
    "docs/plan/06-phase-2-and-risks.md",
)
# The two files tools/roadmap.py writes, and so the whole of what a refresh commit may carry.
GENERATED = ["README.md", "docs/roadmap.md"]

PR = "5"
VIEW_STATE = ["pr", "view", PR, "--json", "state", "--jq", ".state"]
VIEW_BASE = ["pr", "view", PR, "--json", "baseRefName", "--jq", ".baseRefName"]
VIEW_HEAD = ["pr", "view", PR, "--json", "headRefOid", "--jq", ".headRefOid"]
VIEW_BODY = ["pr", "view", PR, "--json", "body", "--jq", ".body"]
VIEW_CLOSING = ["pr", "view", PR, "--json", "closingIssuesReferences"]
VIEW_URL = ["pr", "view", PR, "--json", "url", "--jq", ".url"]
LIST_COMMENTS = ["api", "repos/{owner}/{repo}/issues/" + PR + "/comments", "--paginate", "--slurp"]
LIST_REVIEWS = ["api", "repos/{owner}/{repo}/pulls/" + PR + "/reviews", "--paginate", "--slurp"]
LIST_OPEN_ISSUES = ["api", "repos/{owner}/{repo}/issues?state=open&per_page=100", "--paginate", "--slurp"]
# The issues that may hold a carried finding as a filed follow-up, asked for only when the clearing
# record has a `## Follow-ups` row (#573): the listing .claude/workflows/morning.js takes for its
# filedAs, with a --jq that keeps the issues whose body has a `**Raised by:**` line naming #<pr>
# and prints each one's title. Written out here, as the calls above are, so a change to what gh is
# asked is a test edit; the double answers it from the case's `filed` fixture, so the filter's
# own reading of a body is not run here.
FILED_JQ = ('.[] | select(any(.body | split("\\n")[]; startswith("**Raised by:**") and test("#'
            + PR + '([^0-9]|$)"))) | .title')
LIST_FILED = ["issue", "list", "--state", "all", "--limit", "500", "--search",
              f"Raised by #{PR} in:body", "--json", "number,title,body", "--jq", FILED_JQ]
# What land.sh asks gh before it reads the review records, and with them, in order. A description
# with Closes lines adds, between the two, the decision reader's calls for each ticket (#530):
# get_issue(n), then list_issue_comments(n) for a change request.
# GitHub's list of the tickets the description closes comes straight after the description, whatever
# the description holds (#1713); the pull request's URL, which names this repository, is read only
# when the description and GitHub's list each hold a reference, so READS_CLOSING is a landing's
# whose Closes lines GitHub lists too.
READS_HEAD = [VIEW_STATE, VIEW_BASE, VIEW_HEAD, VIEW_BODY, VIEW_CLOSING]
READS_CLOSING = READS_HEAD + [VIEW_URL]
READS_RECORDS = READS_HEAD + [LIST_COMMENTS, LIST_REVIEWS]
# What it asks after the records and before the merge: the open issues, for the overnight answers
# that wait on the landing (#531), then the comments of each `Overnight <date>` issue among them.
READS_ANSWERS = [LIST_OPEN_ISSUES]
READS_FILED = READS_RECORDS + [LIST_FILED]


REPOSITORY = "adammedford/spa-platform"


def listed(n: object, repository: str = REPOSITORY) -> dict:
    """One entry of `gh pr view --json closingIssuesReferences`, in the shape gh 2.96.0 prints it:
    https://github.com/cli/cli/blob/v2.96.0/api/query_builder.go, prClosingIssuesReferences."""
    owner, name = repository.split("/")
    return {"id": f"I_{n}", "number": n,
            "repository": {"id": "R_1", "name": name, "owner": {"id": "U_1", "login": owner}},
            "url": f"https://github.com/{repository}/issues/{n}"}


def as_github_lists(description: str) -> list[dict]:
    """GitHub's list for a description whose every closing reference is a keyword before `#n`, for
    the cases that are not about the list: each ticket once, as GitHub lists it. A case about the
    list writes its own."""
    numbers = re.findall(r"\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s*#([0-9]+)", description,
                         re.ASCII | re.IGNORECASE)
    return [listed(int(n)) for n in dict.fromkeys(numbers)]


def get_issue(n: int) -> list[str]:
    return ["api", f"repos/{{owner}}/{{repo}}/issues/{n}"]


def list_issue_comments(n: int) -> list[str]:
    return ["api", f"repos/{{owner}}/{{repo}}/issues/{n}/comments", "--paginate", "--slurp"]

# The pull request's head as the double reports it, an earlier head a review once read, the base a
# record names, and a head the pull request moves to while land.sh runs.
HEAD = "1a954628a960aaef81d7b2d4521929579f3541e6"
EARLIER = "f12e996adf405952c9666956e73952681bc053d8"
BASE_SHA = "1405df66cbe219b0bf6355bc3d60361a8376b6b4"
MOVED = "d0941e68da8f38151ff86a61fc59f7c5cf9fcaa2"
MERGE = ["pr", "merge", PR, "--merge", "--match-head-commit", HEAD]
RECORD_URL = f"https://github.com/adammedford/spa-platform/pull/{PR}#issuecomment-501"
REVIEWED = f"Reviewed: {HEAD} {RECORD_URL}"
# The merge body most cases pass: land.sh refuses a landing without one, or with an empty one
# (#552), so each Case writes this beside its clone and hands it over as `with_body`. BODIED is
# what gh then receives for a reviewed merge.
BODY = "Verified by tools/land_tests.py."
BODIED = f"{BODY}\n\n{REVIEWED}"


def record_comment(head: str, verdict: str, url: str = RECORD_URL, association: str = "OWNER",
                   login: str = "adammedford") -> dict:
    """A pull request comment carrying a review record, in the shape GitHub's REST API lists it:
    https://docs.github.com/en/rest/issues/comments#list-issue-comments. The line is written out
    here rather than read from the reader, which is the thing under test."""
    return {"html_url": url, "body": f"## Standards\n\nPASS.\n\nReviewed {head} against {BASE_SHA}: {verdict}\n",
            "created_at": "2026-10-18T01:00:00Z", "user": {"login": login},
            "author_association": association}


CLEARS = [record_comment(HEAD, "merge")]

# The human's account, as docs/agents/tracker-policy.md names it and tools/decision_citation.py
# reads it; read from the guide rather than written here, so the decisions these cases post are
# the human's whatever the login (#530).
HUMAN = re.search(r"The human's account is `@([A-Za-z0-9-]+)`", (ROOT / "docs/agents/tracker-policy.md")
                  .read_text()).group(1)


def request_issue(n: int, *labels: str) -> dict:
    """An issue as `gh api repos/{owner}/{repo}/issues/<n>` gives it:
    https://docs.github.com/en/rest/issues/issues#get-an-issue"""
    return {"number": n, "state": "closed", "labels": [{"name": label} for label in labels],
            "html_url": f"https://github.com/adammedford/spa-platform/issues/{n}"}


def decision_url(n: int, comment_id: int) -> str:
    return f"https://github.com/adammedford/spa-platform/issues/{n}#issuecomment-{comment_id}"


def decision_comment(n: int, comment_id: int, first: str = "Decision: accept with changes",
                     adr: str = "no", login: str = HUMAN) -> dict:
    """A decision comment in the form of docs/agents/tracker-policy.md -> "Deciding", on issue n,
    as GitHub lists it. The form is written out here, not read from the reader under test."""
    return {"id": comment_id, "html_url": decision_url(n, comment_id),
            "body": f"{first}\nADR: {adr}\n\nThe why, in prose.\n",
            "created_at": "2026-10-29T01:00:00Z", "user": {"login": login},
            "author_association": "OWNER"}

# The table .claude/workflows/review-queue.js ends a record's findings with when the review carries
# a finding rather than holding on it (docs/agents/review.md -> "Landing or holding"), written out
# here in its shape rather than read from the reader, which is under test: five columns since #966,
# the last the input or state the finding fails on, and four in every record before it.
FOLLOW_UP_HEAD = "| Finding | Axis | Where | First carried by | Fails on |"
FOLLOW_UP_HEAD_FOUR = "| Finding | Axis | Where | First carried by |"
# Each five-column row's Fails on cell. land.sh names a row by its Finding alone, so this sentence is
# in none of its lines; it holds a tab-free word the Finding never does.
FAILS_ON = "An empty host passes validation, unremarked."


def carrying(head: str, verdict: str, *findings: str, columns: int = 5) -> dict:
    """A record comment whose findings end in a `## Follow-ups` table with one row per finding, in
    the five columns written since #966 or the four of the records before it."""
    entry = record_comment(head, verdict)
    if columns == 5:
        rows = [f"| {finding} | Standards | tools/x.py:1 | this record | {FAILS_ON} |" for finding in findings]
        table = [FOLLOW_UP_HEAD, "| --- | --- | --- | --- | --- |"]
    else:
        rows = [f"| {finding} | Standards | tools/x.py:1 | this record |" for finding in findings]
        table = [FOLLOW_UP_HEAD_FOUR, "| --- | --- | --- | --- |"]
    entry["body"] += "\n".join(["", "## Follow-ups", "", *table, *rows, ""])
    return entry

# Every standard error a case saw, for the closing completeness case.
OBSERVED: list[str] = []

GH_DOUBLE = """#!/bin/bash
# A double for gh, written by tools/land_tests.py for one case. It answers only the calls
# tools/land.sh makes, none of which comes after its merge, in the shapes gh's manual gives them:
#
#   gh pr view <number> --json <field> [--jq <expression>]   https://cli.github.com/manual/gh_pr_view
#   gh api <endpoint> --paginate --slurp                     https://cli.github.com/manual/gh_api
#   gh issue list --state all --limit 500 --search <query> --json <fields> --jq <expression>
#                                                            https://cli.github.com/manual/gh_issue_list
#   gh pr merge <number> --merge --match-head-commit <sha> [--subject <text>] --body <text>
#                                                            https://cli.github.com/manual/gh_pr_merge
#
# gh exits 1 when a command fails: https://cli.github.com/manual/gh_help_exit-codes
log={log}
pr={pr}
state={state}
base={base}
heads={heads}
comments={comments}
reviews={reviews}
filed={filed}
view_fails={view_fails}
body_fails={body_fails}
closing={closing}
closing_fails={closing_fails}
url={url}
url_fails={url_fails}
api_fails={api_fails}
list_fails={list_fails}
server={server}
during_merge={during_merge}
description={description}
issues={issues}
open_issues={open_issues}
search_fails={search_fails}

n=0
while [ -e "$log/call-$n" ]; do n=$((n + 1)); done
printf '%s\\0' "$@" > "$log/call-$n"

unexpected() {{
  : > "$log/unexpected"
  printf 'gh double: unexpected call, recorded as call-%s\\n' "$n" >&2
  exit 97
}}

# A case that goes past the merge names $server, a clone of its origin standing in for GitHub's
# side, and the merge then goes through as GitHub makes one: a merge commit on the base, with the
# subject and the body as its message and the pinned head as its second parent, pushed to origin, so
# that land.sh's own `git fetch origin` brings it back. GitHub's default merge method merges "using
# the `--no-ff` option":
# https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/about-merge-methods-on-github.
# GitHub refuses a pin that is not the pull request's head, the "OID that the pull request head ref
# must match to allow merge"
# (https://docs.github.com/en/graphql/reference/input-objects#mergepullrequestinput), and this
# refuses one that is not the last of $heads. Every such case passes --subject; without one GitHub
# titles the commit itself, which this does not imitate. $during_merge runs first, when the case has
# written it.
merge_as_github() {{
  current=""
  for head in $heads; do current="$head"; done
  if [ "$1" != "$current" ]; then
    printf 'gh double: %s is not the head of #%s\\n' "$1" "$pr" >&2
    exit 1
  fi
  if [ -z "$2" ]; then
    printf 'gh double: a merge that goes through needs --subject here\\n' >&2
    unexpected
  fi
  if [ -x "$during_merge" ]; then "$during_merge" >&2 || exit 1; fi
  git -C "$server" fetch -q origin || exit 1
  git -C "$server" checkout -q --detach "origin/$base" || exit 1
  git -C "$server" merge -q --no-ff -m "$2" -m "$3" "$1" || exit 1
  git -C "$server" push -q origin "HEAD:refs/heads/$base" || exit 1
  exit 0
}}

case "$1" in
  pr)
    [ "$#" -ge 3 ] && [ "$3" = "$pr" ] || unexpected
    case "$2" in
      view)
        [ "$#" -ge 5 ] && [ "$4" = --json ] || unexpected
        if [ -n "$view_fails" ]; then printf '%s\\n' "$view_fails" >&2; exit 1; fi
        # GitHub's list of the tickets the description closes, the one view asked for with no --jq:
        # the JSON object as gh prints it, from the case's file (#1713).
        if [ "$#" -eq 5 ] && [ "$5" = closingIssuesReferences ]; then
          if [ -n "$closing_fails" ]; then printf '%s\\n' "$closing_fails" >&2; exit 1; fi
          /bin/cat -- "$closing"
          exit 0
        fi
        [ "$#" -eq 7 ] && [ "$6" = --jq ] || unexpected
        case "$5 $7" in
          "state .state") printf '%s\\n' "$state" ;;
          "baseRefName .baseRefName") printf '%s\\n' "$base" ;;
          # The description, as `--jq .body` prints a string: its bytes and a newline. A case
          # can fail this read alone, where view_fails fails every one (#1741).
          "body .body")
            if [ -n "$body_fails" ]; then printf '%s\\n' "$body_fails" >&2; exit 1; fi
            /bin/cat -- "$description" ;;
          # The pull request's URL, which names the repository it is in (#1713).
          "url .url")
            if [ -n "$url_fails" ]; then printf '%s\\n' "$url_fails" >&2; exit 1; fi
            printf '%s\\n' "$url" ;;
          # The k-th read of the head answers the k-th of $heads, and the last one after that, so
          # a case can move the head between two reads the way a push during the run would.
          "headRefOid .headRefOid")
            k=0
            while [ -e "$log/head-$k" ]; do k=$((k + 1)); done
            : > "$log/head-$k"
            answer=""
            for head in $heads; do
              answer="$head"
              [ "$k" -gt 0 ] || break
              k=$((k - 1))
            done
            printf '%s\\n' "$answer" ;;
          *) unexpected ;;
        esac
        exit 0 ;;
      merge)
        [ "$#" -ge 6 ] && [ "$4" = --merge ] && [ "$5" = --match-head-commit ] || unexpected
        pinned="$6"
        shift 6
        subject=""
        if [ "$#" -ge 2 ] && [ "$1" = --subject ]; then subject="$2"; shift 2; fi
        [ "$#" -eq 2 ] && [ "$1" = --body ] || unexpected
        if [ -z "$server" ]; then
          printf 'gh double: the merge fails on purpose, so this case does not go past it\\n' >&2
          exit 1
        fi
        merge_as_github "$pinned" "$subject" "$2" ;;
      *) unexpected ;;
    esac ;;
  api)
    if [ -n "$api_fails" ]; then printf '%s\\n' "$api_fails" >&2; exit 1; fi
    paginated() {{ [ "$#" -eq 4 ] && [ "$3" = --paginate ] && [ "$4" = --slurp ] || unexpected; }}
    case "$2" in
      "repos/{{owner}}/{{repo}}/issues/$pr/comments") paginated "$@"; /bin/cat -- "$comments" ;;
      "repos/{{owner}}/{{repo}}/pulls/$pr/reviews") paginated "$@"; /bin/cat -- "$reviews" ;;
      # The open issues, as the overnight answers reader lists them (#531): the case's
      # open_issues, or none, and a failure the case asks for.
      "repos/{{owner}}/{{repo}}/issues?state=open&per_page=100")
        paginated "$@"
        if [ -n "$search_fails" ]; then printf '%s\\n' "$search_fails" >&2; exit 1; fi
        /bin/cat -- "$open_issues" ;;
      # An issue a Closes line names, and its comments, as the decision reader asks for them
      # (#530), and an Overnight issue's comments, as the answers reader does (#531): the case's
      # fixture for that number, or an issue with no labels and no comments.
      "repos/{{owner}}/{{repo}}/issues/"*/comments)
        paginated "$@"
        number="${{2%/comments}}"; number="${{number##*/}}"
        if [ -e "$issues/$number-comments.json" ]; then /bin/cat -- "$issues/$number-comments.json"
        else printf '[[]]\\n'; fi ;;
      "repos/{{owner}}/{{repo}}/issues/"*)
        [ "$#" -eq 2 ] || unexpected
        number="${{2##*/}}"
        if [ -e "$issues/$number.json" ]; then /bin/cat -- "$issues/$number.json"
        else printf '{{"number": %s, "labels": []}}\\n' "$number"; fi ;;
      *) unexpected ;;
    esac
    exit 0 ;;
  # The follow-ups listing (#573): the search names this pull request, and the answer is what the
  # --jq would print, one title a line, from the case's fixture. The jq expression itself is the
  # case's to assert from the recorded call, as the merge body's bytes are.
  issue)
    [ "$#" -eq 12 ] && [ "$2" = list ] && [ "$7" = --search ] && [ "${{11}}" = --jq ] || unexpected
    case "$8" in *"#$pr "*) ;; *) unexpected ;; esac
    if [ -n "$list_fails" ]; then printf '%s\\n' "$list_fails" >&2; exit 1; fi
    /bin/cat -- "$filed"
    exit 0 ;;
  *) unexpected ;;
esac
"""

PYTHON_DOUBLE = """#!/bin/bash
# A double for python3, written by tools/land_tests.py. land.sh runs python3 once for each ticket
# its description closes and up to five more times.
# Before its merge it runs the closing-reference reader beside it (#1741), whose gh and git calls
# reach the gh double and the case's git, then the decision reader beside it for each ticket the
# description closes,
# then the review record reader beside it, then the overnight answers reader beside it (#531),
# and each of those calls goes to the real interpreter in every case, so the readers under test
# are the real ones. After the merge it derives
# the roadmap from the repository root and then, for a merge into main only, runs the worktree sweep
# with its two cache and process rules (#1503, #1504) and the branch cleanup beside it, and each of
# those calls is recorded with the directory
# it ran in. Where the merge fails, all three are unexpected: a case that reaches them has gone past
# a merge that should have stopped it. Where the merge goes through, the roadmap goes to the real
# interpreter, over the copies of its inputs the case's clone holds, and the sweep and the cleanup
# remove nothing and print nothing, since tools/sweep_worktrees_tests.py and
# tools/prune_branches_tests.py run the real ones; a case that writes $dir/sweep-fails has the
# sweep print a line and exit 3, and one that writes $dir/real-cleanup hands both to the real
# interpreter. The reader's arguments after its path are its own to check (#488:
# `--pr <number> --head <head>`), and its gh calls reach the gh double.
if [ "$#" -ge 2 ] && [ "$1" = -I ] && {{ [ "$2" = {closing} ] || [ "$2" = {reader} ] || [ "$2" = {citation} ] || [ "$2" = {answers} ]; }}; then exec {python} "$@"; fi
n=0
while [ -e {log}/python3-call-$n ]; do n=$((n + 1)); done
printf '%s\\0' "$(pwd -P)" "$@" > {log}/python3-call-$n
if {past_merge}; then
  if [ "$#" -eq 2 ] && [ "$1" = -I ] && [ "$2" = tools/roadmap.py ]; then exec {python} "$@"; fi
  if [ "$#" -eq 5 ] && [ "$1" = -I ] && [ "$2" = {sweep} ] && [ "$3 $4 $5" = "--apply --strip-idle --end-orphans" ]; then
    [ ! -e {dir}/real-cleanup ] || exec {python} "$@"
    [ ! -e {dir}/sweep-fails ] || {{ echo "sweep double: could not judge the worktrees" >&2; exit 3; }}
    exit 0
  fi
  if [ "$#" -eq 3 ] && [ "$1" = -I ] && [ "$2" = {cleanup} ] && [ "$3" = --delete ]; then
    [ ! -e {dir}/real-cleanup ] || exec {python} "$@"
    exit 0
  fi
fi
: > {log}/python3-unexpected
printf 'python3 double: unexpected call, recorded as python3-call-%s\\n' "$n" >&2
exit 98
"""


class Commit(NamedTuple):
    """A commit as `git log --format=%H%x00%P%x00%B` reads it: its sha, its parents in order, and its
    message without the newline git ends it with."""
    sha: str
    parents: list
    message: str

    @property
    def subject(self) -> str:
        return self.message.split("\n", 1)[0]


def bash_version() -> str:
    """The major.minor of the bash every case runs, as that bash reports it."""
    result = subprocess.run(
        [BASH, "-c", 'printf "%s.%s" "${BASH_VERSINFO[0]}" "${BASH_VERSINFO[1]}"'],
        env={"PATH": "/usr/bin:/bin"}, capture_output=True, text=True, check=True)
    return result.stdout


def setUpModule():
    full = subprocess.run([BASH, "-c", 'printf "%s" "$BASH_VERSION"'], env={"PATH": "/usr/bin:/bin"},
                          capture_output=True, text=True, check=True).stdout
    print(f"land_tests: tools/land.sh runs under {BASH} {full}", file=sys.stderr)


class Result:
    def __init__(self, completed: subprocess.CompletedProcess):
        self.status = completed.returncode
        self.stdout = completed.stdout.decode("utf-8", "surrogateescape")
        self.stderr = completed.stderr.decode("utf-8", "surrogateescape")

    def land_lines(self) -> list[str]:
        return [line for line in self.stderr.splitlines() if line.startswith("land: ")]


class Case:
    """One throwaway directory: a bare origin, a clone sitting at origin/main, and a bin directory
    holding the doubles and a way to each real tool, which is the case's whole PATH."""

    def __init__(self, test: unittest.TestCase, *, state: str = "OPEN", base: str = "main",
                 heads: tuple[str, ...] = (HEAD,), comments: list | None = None,
                 reviews: list | None = None, filed: list[str] | None = None,
                 view_fails: str = "", api_fails: str = "", list_fails: str = "",
                 description: str = "", issues: dict | None = None,
                 open_issues: list | None = None, search_fails: str = "", gh: bool = True,
                 python3: bool = True, body_fails: str = "", closing: object = None):
        scratch = tempfile.TemporaryDirectory()
        test.addCleanup(scratch.cleanup)
        # Resolved, because bash's pwd reports the physical path when the caller's PWD is not
        # inherited, and macOS's temporary directory sits behind a symbolic link.
        self.dir = pathlib.Path(scratch.name).resolve()
        self.bin = self.dir / "bin"
        self.log = self.dir / "log"
        self.home = self.dir / "home"
        self.gitconfig = self.dir / "gitconfig"
        for directory in (self.bin, self.log, self.home):
            directory.mkdir()
        self.gitconfig.write_bytes(b"")
        # Outside the clone, so it is neither an uncommitted change land.sh refuses nor an
        # untracked file a case asserts on. A case that needs another body writes over it.
        self.body = self.dir / "body.md"
        self.body.write_text(f"{BODY}\n")
        self.with_body = ("--body-file", str(self.body))
        for tool in TOOLS:
            found = shutil.which(tool)
            test.assertIsNotNone(found, f"{tool} is required to run this companion and is not on PATH")
            # A link to a one-line exec of the resolved binary, written once for the run, rather
            # than a link to the binary itself: a git built with RUNTIME_PREFIX finds its helper
            # programs relative to the path it was started from
            # (https://github.com/git/git/blob/master/Makefile), and through a link that path
            # would be this directory.
            runner.link_tool(self.bin / tool, os.path.realpath(found))
        if gh:
            self.serve(state=state, base=base, heads=heads, comments=comments, reviews=reviews,
                       filed=filed, view_fails=view_fails, api_fails=api_fails,
                       list_fails=list_fails, description=description, issues=issues,
                       open_issues=open_issues, search_fails=search_fails,
                       body_fails=body_fails, closing=closing)
        if python3:
            self.write_python3(past_merge=False)

        self.origin = self.dir / "origin.git"
        self.work = self.dir / "work"
        self.git("init", "-q", "--bare", "-b", "main", str(self.origin), cwd=self.dir)
        self.quiet_housekeeping(self.origin)
        self.clone(str(self.origin), self.work)
        # Two commits, so a depth-1 clone of this origin is genuinely shallow.
        for name in ("README.md", "CHANGELOG.md"):
            (self.work / name).write_text(f"{name}\n")
            self.git("add", name, cwd=self.work)
            self.git("commit", "-q", "-m", f"Add {name}", cwd=self.work)
        self.git("push", "-q", "origin", "main", cwd=self.work)
        self.git("fetch", "-q", "origin", cwd=self.work)

    def write_executable(self, name: str, text: str):
        path = self.bin / name
        path.write_text(text)
        path.chmod(0o755)

    def serve(self, *, state: str = "OPEN", base: str = "main", heads: tuple[str, ...] = (HEAD,),
              comments: list | None = None, reviews: list | None = None,
              filed: list[str] | None = None, view_fails: str = "", api_fails: str = "",
              list_fails: str = "", server: str = "", description: str = "",
              issues: dict | None = None, open_issues: list | None = None,
              search_fails: str = "", body_fails: str = "", closing: object = None,
              closing_fails: str = "", url: str = f"https://github.com/{REPOSITORY}/pull/{PR}",
              url_fails: str = ""):
        """Writes the gh double, the two listings, the filed titles, the description and the issues
        it answers from. Given a `server`, a clone of origin, its merge goes through; without one
        the merge fails, as every case outside PostMergeTests, ClosesTests and DecisionCitationTests
        needs. The default description has no Closes line, so land.sh reads no commit of the head,
        which in most cases git does not hold. `filed` is each title the follow-ups listing's --jq
        prints (#573), none by default; `list_fails` makes that listing fail with the text. `issues`
        maps an issue number to {"issue": <the issue>, "comments": [<its comments>]}, for the
        tickets a Closes line names (#530) and for the Overnight issues among `open_issues`, the
        open issues listing (#531), which `search_fails` makes fail with that message.
        `body_fails` makes the read of the description fail with the text, and no other read
        (#1741). `closing` is GitHub's list of the tickets the description closes (#1713): a list of
        `listed` entries, the bytes gh prints, or, by default, what as_github_lists gives the
        description; `closing_fails` makes that read fail. `url` is the pull request's, and
        `url_fails` makes its read fail."""
        # One page each, as `gh api --paginate --slurp` wraps them (`gh api --help`).
        listings = {"comments": CLEARS if comments is None else comments, "reviews": reviews or []}
        for name, entries in listings.items():
            (self.dir / f"{name}.json").write_text(json.dumps([entries]))
        issues_dir = self.dir / "issues"
        issues_dir.mkdir(exist_ok=True)
        for number, fixture in (issues or {}).items():
            (issues_dir / f"{number}.json").write_text(json.dumps(fixture["issue"]))
            (issues_dir / f"{number}-comments.json").write_text(
                json.dumps([fixture.get("comments", [])]))
        (self.dir / "description").write_bytes(f"{description}\n".encode())
        if closing is None:
            closing = as_github_lists(description)
        if not isinstance(closing, bytes):
            closing = json.dumps({"closingIssuesReferences": closing}).encode() + b"\n"
        (self.dir / "closing.json").write_bytes(closing)
        (self.dir / "open_issues.json").write_text(json.dumps([open_issues or []]))
        (self.dir / "filed").write_text("".join(f"{title}\n" for title in filed or []))
        self.write_executable("gh", GH_DOUBLE.format(
            log=shlex.quote(str(self.log)), pr=shlex.quote(PR), state=shlex.quote(state),
            base=shlex.quote(base), heads=shlex.quote(" ".join(heads)),
            comments=shlex.quote(str(self.dir / "comments.json")),
            reviews=shlex.quote(str(self.dir / "reviews.json")),
            filed=shlex.quote(str(self.dir / "filed")),
            view_fails=shlex.quote(view_fails), body_fails=shlex.quote(body_fails),
            closing=shlex.quote(str(self.dir / "closing.json")),
            closing_fails=shlex.quote(closing_fails), url=shlex.quote(url),
            url_fails=shlex.quote(url_fails),
            api_fails=shlex.quote(api_fails),
            list_fails=shlex.quote(list_fails),
            server=shlex.quote(server), during_merge=shlex.quote(str(self.dir / "during-merge")),
            description=shlex.quote(str(self.dir / "description")),
            issues=shlex.quote(str(issues_dir)),
            open_issues=shlex.quote(str(self.dir / "open_issues.json")),
            search_fails=shlex.quote(search_fails)))

    def write_python3(self, *, past_merge: bool):
        """Writes the python3 double, which answers the roadmap, the sweep and the cleanup only
        `past_merge`."""
        self.write_executable("python3", PYTHON_DOUBLE.format(
            log=shlex.quote(str(self.log)), reader=shlex.quote(str(READER)),
            closing=shlex.quote(str(CLOSING)),
            citation=shlex.quote(str(CITATION)), answers=shlex.quote(str(ANSWERS)),
            python=shlex.quote(os.path.realpath(sys.executable)),
            past_merge="true" if past_merge else "false", cleanup=shlex.quote(str(CLEANUP)),
            sweep=shlex.quote(str(SWEEP)), dir=shlex.quote(str(self.dir))))

    def env(self, **extra: str) -> dict[str, str]:
        env = {"PATH": str(self.bin), "HOME": str(self.home), "GIT_CONFIG_NOSYSTEM": "1",
               "GIT_CONFIG_GLOBAL": str(self.gitconfig), "LC_ALL": "C"}
        env.update(extra)
        return env

    def git(self, *args: str, cwd: pathlib.Path):
        subprocess.run(["git", *args], cwd=cwd, env=self.env(), check=True, capture_output=True)

    def git_out(self, *args: str, cwd: pathlib.Path) -> str:
        return subprocess.run(["git", *args], cwd=cwd, env=self.env(), check=True,
                              capture_output=True, text=True).stdout

    def quiet_housekeeping(self, repository: pathlib.Path):
        self.git("config", "gc.auto", "0", cwd=repository)
        self.git("config", "maintenance.auto", "false", cwd=repository)

    def clone(self, source: str, target: pathlib.Path, *options: str):
        self.git("clone", "-q", "-c", "gc.auto=0", "-c", "maintenance.auto=false", *options,
                 source, str(target), cwd=self.dir)
        self.git("config", "user.name", "Land Tests", cwd=target)
        self.git("config", "user.email", "land-tests@example.invalid", cwd=target)

    def run(self, *args: str, cwd: pathlib.Path | None = None, stdin: bytes = b"",
            env: dict[str, str] | None = None, through_shebang: bool = False,
            pass_fds: tuple[int, ...] = ()) -> Result:
        command = [str(SCRIPT), *args] if through_shebang else [BASH, str(SCRIPT), *args]
        # pass_fds keeps each descriptor open in land.sh under the same number, as a caller's
        # `<(...)` does; every other descriptor above 2 is closed (close_fds is on whenever
        # pass_fds is given): https://docs.python.org/3/library/subprocess.html#subprocess.Popen
        completed = subprocess.run(command, cwd=cwd or self.work, env=env or self.env(),
                                   input=stdin, capture_output=True, timeout=60, pass_fds=pass_fds)
        result = Result(completed)
        OBSERVED.append(result.stderr)
        return result

    def calls(self) -> list[list[str]]:
        names = sorted(self.log.glob("call-*"), key=lambda path: int(path.name.split("-")[1]))
        return [path.read_bytes().decode("utf-8", "surrogateescape").split("\0")[:-1]
                for path in names]

    def python3_calls(self) -> list[list[str]]:
        """Each python3 call but the reader's: the directory it ran in, then its arguments."""
        names = sorted(self.log.glob("python3-call-*"),
                       key=lambda path: int(path.name.rsplit("-", 1)[1]))
        return [path.read_bytes().decode("utf-8", "surrogateescape").split("\0")[:-1]
                for path in names]


class MergingCase(Case):
    """A Case whose merge goes through, for what land.sh does after it (#97).

    The clone's history ends in copies of the five files tools/roadmap.py reads, taken from this
    checkout now, and a commit that makes their generated blocks current for this history, so the
    blocks move only when the merge lands a plan row. A pull request branch with one commit of its
    own, or the `commits` a case names, sits on origin; the gh double reports its tip as the head, a
    review record clears it, and `description` is the pull request's. The branch is written in
    `author`, a clone of its own, and the clone land.sh runs in never fetches it, as a worktree made
    at origin's base holds none of a pull request's commits until land.sh fetches them (#566).
    The double's merge goes through, from `server`, a clone of origin standing in for GitHub's side.
    The clone sits detached at origin's base, as the worktree land.sh's header asks for does.
    """

    BRANCH = "change"

    def __init__(self, test: unittest.TestCase, *, base: str = "main",
                 commits: tuple[str, ...] = ("The change under review",), description: str = "",
                 issues: dict | None = None, api_fails: str = "", open_issues: list | None = None,
                 search_fails: str = "", **github: object):
        """`github` is passed on to serve: `closing`, `closing_fails`, `url` and `url_fails`."""
        super().__init__(test, base=base)
        for name in ROADMAP_FILES:
            target = self.work / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, target)
        self.git("add", *ROADMAP_FILES, cwd=self.work)
        self.git("commit", "-q", "-m", "Import the roadmap's inputs", cwd=self.work)
        # The copies carry this checkout's blocks, derived from its own tags and merges, so they
        # would move on the first derivation whatever merged. Made current here, they move only for
        # a merge that changes what the roadmap reads.
        subprocess.run([sys.executable, "-I", "tools/roadmap.py"], cwd=self.work, env=self.env(),
                       check=True, capture_output=True)
        self.git("commit", "-q", "--allow-empty", "-am", "Refresh the generated roadmap blocks",
                 cwd=self.work)
        self.git("push", "-q", "origin", "HEAD:refs/heads/main", cwd=self.work)
        if base != "main":
            self.git("push", "-q", "origin", f"HEAD:refs/heads/{base}", cwd=self.work)
        self.base_tip = self.worktree_head()
        self.git("fetch", "-q", "origin", cwd=self.work)
        self.git("checkout", "-q", "--detach", f"origin/{base}", cwd=self.work)

        self.author = self.dir / "author"
        self.clone(str(self.origin), self.author)
        self.git("checkout", "-q", "-b", self.BRANCH, f"origin/{base}", cwd=self.author)
        (self.author / "change.txt").write_text("the change under review\n")
        self.git("add", "change.txt", cwd=self.author)
        for message in commits:
            self.git("commit", "-q", "--allow-empty", "-m", message, cwd=self.author)

        self.server = self.dir / "server"
        self.clone(str(self.origin), self.server)
        self.base = base
        self.description = description
        self.issues = issues
        self.api_fails = api_fails
        self.open_issues = open_issues
        self.search_fails = search_fails
        self.github = github
        self.push_branch()
        self.write_python3(past_merge=True)

    def push_branch(self):
        """Pushes the author's branch to origin and serves its tip as the head, which a review
        record clears."""
        self.head = self.git_out("rev-parse", "HEAD", cwd=self.author).strip()
        self.git("push", "-q", "-f", "origin", self.BRANCH, cwd=self.author)
        self.serve(base=self.base, heads=(self.head,), comments=[record_comment(self.head, "merge")],
                   server=str(self.server), description=self.description, issues=self.issues,
                   api_fails=self.api_fails, open_issues=self.open_issues,
                   search_fails=self.search_fails, **self.github)

    def during_merge(self, script: str):
        """Has the gh double run `script` under /bin/sh while it merges, before the merge commit is
        made: how a case changes something while land.sh waits on gh."""
        hook = self.dir / "during-merge"
        hook.write_text(f"#!/bin/sh\n{script}\n")
        hook.chmod(0o755)

    def on_origin(self, rev: str) -> Commit:
        sha, parents, message = self.git_out("log", "-1", "--format=%H%x00%P%x00%B", rev,
                                             cwd=self.origin).split("\0")
        return Commit(sha, parents.split(), message.rstrip("\n"))

    def origin_refs(self) -> dict[str, str]:
        """{branch: tip} for every branch origin holds."""
        listed = self.git_out("for-each-ref", "--format=%(refname:strip=2) %(objectname)",
                              "refs/heads", cwd=self.origin)
        return dict(line.split(" ", 1) for line in listed.splitlines())

    def paths(self, sha: str) -> list[str]:
        """What a commit with one parent changes, against that parent."""
        return self.git_out("diff-tree", "--no-commit-id", "--name-only", "-r", sha,
                            cwd=self.origin).splitlines()

    def status(self) -> str:
        return self.git_out("status", "--porcelain", cwd=self.work).strip()

    def worktree_head(self) -> str:
        return self.git_out("rev-parse", "HEAD", cwd=self.work).strip()


class SpareBranchCase(MergingCase):
    """A MergingCase whose pull request comes from a task/ branch, the kind the cleanup reads, with
    no id in its name, so the cleanup's rules on its worktree and its work alone decide it."""

    BRANCH = "task/spare-change"


class LandTestCase(unittest.TestCase):
    def assertNoStrayCall(self, case: Case):
        """No gh call the double does not answer, and no python3 call but the reader's: the others
        run only once a merge has gone through."""
        self.assertFalse((case.log / "unexpected").exists(),
                         f"land.sh made a gh call the double does not answer: {case.calls()}")
        self.assertEqual([], case.python3_calls(),
                         "land.sh made a python3 call other than the record reader's")

    def assertRefused(self, case: Case, result: Result, fragment: str, calls: list[list[str]]):
        """A refusal: status 1, a `land:` line naming it, and gh asked exactly `calls`."""
        self.assertEqual(1, result.status, result.stderr)
        self.assertTrue(any(fragment in line for line in result.land_lines()),
                        f"no land: line containing {fragment!r} in:\n{result.stderr}")
        self.assertEqual(calls, case.calls())
        self.assertNoStrayCall(case)

    def feed_fifo(self, path: pathlib.Path, data: bytes):
        """Makes a named pipe at `path` and writes `data` into it from a thread once land.sh opens
        it to read. Opening a FIFO to write blocks until a reader opens it (POSIX open(),
        https://pubs.opengroup.org/onlinepubs/9799919799/functions/open.html), which a case that
        never reads would leave blocked, so the cleanup opens it to read without blocking first."""
        os.mkfifo(path)
        def write():
            with open(path, "wb") as pipe:
                pipe.write(data)
        writer = threading.Thread(target=write, daemon=True)
        writer.start()
        def release():
            if writer.is_alive():
                reader = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
                writer.join(10)
                os.close(reader)
        self.addCleanup(release)
        return writer


class RefusalTests(LandTestCase):
    """One case per `die` above the merge call, each with the condition that fires it."""

    def test_subject_without_its_value(self):
        case = Case(self)
        self.assertRefused(case, case.run(PR, "--subject"), "--subject needs a value", [])

    def test_body_file_without_its_value(self):
        case = Case(self)
        self.assertRefused(case, case.run(PR, "--body-file"), "--body-file needs a value", [])

    def test_body_file_that_is_missing_or_a_directory(self):
        for name, make in (("missing.md", None), ("a-directory", pathlib.Path.mkdir)):
            with self.subTest(name=name):
                case = Case(self)
                if make:
                    make(case.work / name)
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", name)
                self.assertRefused(case, result, "is not a file", [])

    def test_body_file_naming_a_descriptor_the_caller_did_not_pass(self):
        # The descriptor is the caller's: /dev/fd/N names whatever land.sh itself holds as N, so a
        # path whose descriptor was not inherited names nothing, the way a missing path does.
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        self.addCleanup(os.close, write_end)
        case = Case(self)
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", f"/dev/fd/{read_end}")
        self.assertRefused(case, result, "is not a file", [])

    def test_body_file_that_is_standard_input(self):
        # gh reads `--body-file -` as standard input, but land.sh asks its no-subject confirmation
        # there, so it refuses standard input under any of its names, with the reason.
        for name in ("-", "/dev/stdin", "/dev/fd/0"):
            with self.subTest(name=name):
                case = Case(self)
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", name,
                                  stdin=b"a body on standard input\n")
                self.assertRefused(case, result, f"--body-file: {name} is standard input", [])
                self.assertIn("confirmation", result.land_lines()[0])

    def test_body_file_that_cannot_be_read(self):
        # [ -r ] is true for root whatever the mode, so as root this case cannot show the refusal.
        # It fails and says so rather than skipping: a skip here would pass having checked nothing.
        self.assertNotEqual(0, os.geteuid(),
                            "running as root, where [ -r ] is always true; run as an ordinary user")
        case = Case(self)
        body = case.work / "body.md"
        body.write_bytes(b"unreadable\n")
        body.chmod(0)
        self.addCleanup(body.chmod, 0o644)
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
        self.assertRefused(case, result, "is not readable", [])

    def test_no_body_file(self):
        # #552 (R3 of #98): the merge body says what was verified and how, so a landing with no
        # --body-file stops before any gh call, rather than merging with the trailer alone.
        case = Case(self)
        result = case.run(PR, "--subject", "Merge task 9.9: x")
        self.assertRefused(case, result, "--body-file is required", [])

    def test_body_file_that_is_empty_or_only_whitespace(self):
        # An empty file, one of newlines, and one of blanks and a tab: none says what was verified.
        for written in (b"", b"\n\n", b" \t\n"):
            with self.subTest(written=written):
                case = Case(self)
                case.body.write_bytes(written)
                result = case.run(PR, "--subject", "Merge task 9.9: x", *case.with_body)
                self.assertRefused(case, result, "is empty or only whitespace", [])

    def test_body_from_an_empty_named_pipe(self):
        # An empty pipe, such as `--body-file <(true)`: read once, found empty, refused.
        case = Case(self)
        writer = self.feed_fifo(case.work / "body.fifo", b"")
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file",
                          str(case.work / "body.fifo"))
        writer.join(10)
        self.assertFalse(writer.is_alive(), "land.sh never opened the named pipe to read it")
        self.assertRefused(case, result, "is empty or only whitespace", [])

    def test_unknown_option(self):
        case = Case(self)
        self.assertRefused(case, case.run(PR, "--admin"), "unknown option --admin", [])

    def test_two_pull_requests(self):
        case = Case(self)
        self.assertRefused(case, case.run(PR, "6"), "one pull request at a time", [])

    def test_no_pull_request_number(self):
        case = Case(self)
        self.assertRefused(case, case.run(), "which pull request?", [])

    def test_gh_missing_from_path(self):
        case = Case(self, gh=False)
        self.assertRefused(case, case.run(PR, *case.with_body), "gh is not on PATH", [])

    def test_python3_missing_from_path(self):
        case = Case(self, python3=False)
        self.assertRefused(case, case.run(PR, *case.with_body), "python3 is not on PATH", [])

    def test_shallow_clone(self):
        case = Case(self)
        shallow = case.dir / "shallow"
        # A file:// URL, because git ignores --depth when cloning a plain local path.
        case.clone(case.origin.as_uri(), shallow, "--depth", "1")
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x", cwd=shallow)
        self.assertRefused(case, result, "shallow clone", [])

    def test_pull_request_not_open(self):
        case = Case(self, state="MERGED")
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertRefused(case, result, f"pull request #{PR} is MERGED", [VIEW_STATE])

    def test_base_that_cannot_be_fetched(self):
        case = Case(self, base="gone")
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertRefused(case, result, "could not fetch origin/gone", [VIEW_STATE, VIEW_BASE])

    def test_worktree_behind_its_origin(self):
        # The realistic way to be stale: another merge landed on origin after this worktree was made.
        case = Case(self)
        other = case.dir / "other"
        case.clone(str(case.origin), other)
        (other / "LATER.md").write_text("landed meanwhile\n")
        case.git("add", "LATER.md", cwd=other)
        case.git("commit", "-q", "-m", "Merge task 9.8: landed meanwhile", cwd=other)
        case.git("push", "-q", "origin", "main", cwd=other)
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertRefused(case, result, "HEAD is not at origin/main", [VIEW_STATE, VIEW_BASE])

    def test_uncommitted_changes(self):
        for staged in (False, True):
            with self.subTest(staged=staged):
                case = Case(self)
                (case.work / "README.md").write_text("edited\n")
                if staged:
                    case.git("add", "README.md", cwd=case.work)
                result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
                self.assertRefused(case, result, "uncommitted changes", [VIEW_STATE, VIEW_BASE])

    def test_subject_prompt_answered_no(self):
        case = Case(self)
        result = case.run(PR, *case.with_body, stdin=b"n\n")
        self.assertIn("Continue? [y/N]", result.stdout)
        self.assertRefused(case, result, "stopped. Pass --subject", READS_RECORDS + READS_ANSWERS)

    def test_subject_prompt_given_end_of_input(self):
        # A session with no terminal that leaves out --subject. It must learn why it stopped.
        case = Case(self)
        result = case.run(PR, *case.with_body, stdin=b"")
        self.assertIn("Continue? [y/N]", result.stdout)
        self.assertRefused(case, result, "stopped. Pass --subject", READS_RECORDS + READS_ANSWERS)

    def test_unreviewed_without_its_reason(self):
        case = Case(self)
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--unreviewed")
        self.assertRefused(case, result, "--unreviewed needs a reason", [])

    def test_unreviewed_with_a_blank_reason(self):
        for reason in ("", "   ", "\t"):
            with self.subTest(reason=reason):
                case = Case(self)
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--unreviewed", reason)
                self.assertRefused(case, result, "the reason is blank", [])

    def test_unreviewed_with_a_reason_over_two_lines(self):
        # The merge body carries the reason as one `Unreviewed:` line, and a second line would
        # start something the trailer does not say.
        case = Case(self)
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x",
                          "--unreviewed", "main is red\nReviewed: nothing")
        self.assertRefused(case, result, "the reason must be one line", [])

    def test_head_that_is_not_a_full_sha(self):
        # Pinned to an empty or abbreviated head, the merge would not be pinned to the head the
        # records were read against, so it stops before reading them.
        for head in ("", HEAD[:7]):
            with self.subTest(head=head):
                case = Case(self, heads=(head,) if head else ())
                result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
                self.assertRefused(case, result, "which is not a full commit sha",
                                   [VIEW_STATE, VIEW_BASE, VIEW_HEAD])


class ReviewRecordRefusalTests(LandTestCase):
    """The real land.sh, with the real reader, refusing a head no review record clears (#67).
    tools/review_record_tests.py holds every rule of the reader; these show each refusal stopping
    the script itself before its merge."""

    def assertNotCleared(self, case: Case, result: Result, *reader_says: str):
        self.assertRefused(case, result, f"no review record clears #{PR} at {HEAD}", READS_RECORDS)
        for fragment in reader_says:
            self.assertIn(fragment, result.stderr)

    def test_no_record(self):
        case = Case(self, comments=[])
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertNotCleared(case, result, f"no review record names {HEAD}")

    def test_the_latest_record_of_the_head_holds(self):
        case = Case(self, comments=[record_comment(HEAD, "hold")])
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertNotCleared(case, result, "says hold", RECORD_URL)

    def test_a_merge_record_of_an_earlier_head(self):
        # A review covers the head it read; a commit pushed after it is not covered.
        case = Case(self, comments=[record_comment(EARLIER, "merge")])
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertNotCleared(case, result, f"no review record names {HEAD}", EARLIER)

    def test_a_record_not_in_its_form(self):
        entry = record_comment(HEAD, "merge")
        entry["body"] = f"Reviewed {HEAD[:7]} against {BASE_SHA[:7]}: merge"
        case = Case(self, comments=[entry])
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertNotCleared(case, result, "not in the record's form")

    def test_a_record_from_outside_the_repository(self):
        # The repository is public: any signed-in GitHub user can comment the line on a pull request.
        case = Case(self, comments=[record_comment(HEAD, "merge", association="NONE",
                                                   login="a-stranger")])
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertNotCleared(case, result, f"no review record names {HEAD}",
                              "posted by a-stranger, whose author_association is NONE")

    def test_a_near_miss_from_outside_the_repository_is_named_without_its_text(self):
        # What the reader prints lands in the session that runs land.sh.
        entry = record_comment(HEAD, "merge", association="NONE", login="a-stranger")
        entry["body"] = f"Reviewed {HEAD[:7]} by CANARY"
        case = Case(self, comments=[entry])
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertNotCleared(case, result, "posted by a-stranger, whose author_association is NONE",
                              RECORD_URL)
        self.assertNotIn("CANARY", result.stdout + result.stderr)

    def test_a_record_in_a_commented_review_clears_as_a_comment_does(self):
        review = {"html_url": f"https://github.com/adammedford/spa-platform/pull/{PR}#pullrequestreview-7",
                  "body": f"Reviewed {HEAD} against {BASE_SHA}: merge", "state": "COMMENTED",
                  "submitted_at": "2026-10-18T01:00:00Z", "commit_id": HEAD,
                  "user": {"login": "adammedford"}, "author_association": "OWNER"}
        case = Case(self, comments=[], reviews=[review])
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertEqual(1, result.status, result.stderr)
        self.assertIn("the merge fails on purpose", result.stderr)
        self.assertEqual(f"{BODY}\n\nReviewed: {HEAD} {review['html_url']}", case.calls()[-1][-1])

    def test_a_listing_gh_cannot_fetch(self):
        # The reader makes the listing calls since #488, so gh's failure reaches land.sh as the
        # reader's status 2, and gh's own words pass through above the refusal.
        case = Case(self, api_fails="gh: Server Error (HTTP 502)")
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertRefused(case, result, f"could not read the review records of #{PR}",
                           READS_HEAD + [LIST_COMMENTS])
        self.assertIn("HTTP 502", result.stderr)


class FollowUpsTests(LandTestCase):
    """A clearing record whose comment carries a `## Follow-ups` row owes the merge body an
    `Outstanding:` line (#521): docs/agents/review.md -> "Landing or holding" records a carried
    finding there. land.sh reads the rows with the reader's --follow-ups and refuses, before the
    merge, a body with no such line, naming each row. A record with no table, and a landing made
    with --unreviewed, are not checked. The merges here fail on purpose at gh, as MergeCallTests'
    do, which is what shows the check let them through.

    A row with the line still owes an issue (#573): the follow-ups pass files a record's rows
    from the merged pull requests its window reaches too (#514, #1082), but only when it is next
    launched, so before the merge land.sh lists the issues raised by the pull request and names
    each row no issue answers, matched as morning.js's filedAs matches, the finding as the title
    once lowercased and its whitespace collapsed. It warns and merges; a row an issue answers,
    and a record with no row, print nothing, and a listing gh cannot make is said and not held
    against the merge."""

    FINDING = "AppDefinitionValidationTests cannot fail on an empty host"
    OTHER_FINDING = "TraceTests reads the span name from the test's own string"
    WITHOUT = "Verified by tools/land_tests.py.\n\nOutstanding test ids: none"
    WITH = "Verified by tools/land_tests.py.\n\nOutstanding: the two carried findings, filed tomorrow"
    UNFILED = "no issue has filed"

    def assertMerged(self, case: Case, result: Result, body: str, before: list[list[str]] = READS_RECORDS,
                     lines: list[str] | None = None):
        """The merge was asked for after exactly `before`, and the `land:` lines, each matched by
        a fragment of `lines`, in order, were the only ones."""
        self.assertEqual(1, result.status, result.stderr)
        self.assertIn("the merge fails on purpose", result.stderr)
        self.assertEqual(before + READS_ANSWERS + [MERGE + ["--subject", "Merge task 9.9: x", "--body", body]],
                         case.calls())
        printed = result.land_lines()
        self.assertEqual(len(lines or []), len(printed), result.stderr)
        for fragment, line in zip(lines or [], printed):
            self.assertIn(fragment, line)
        self.assertNoStrayCall(case)

    def unfiled(self, finding: str) -> str:
        """The warning's fragment naming one row, with the finding as the record wrote it."""
        return f"{self.UNFILED}: {finding}."

    def test_an_unfiled_row_is_named_and_the_merge_goes_on(self):
        # By its Finding alone, in a five-column record (#966) as in a four-column one: the reader
        # prints each row's Fails on after a tab, which land.sh cuts off.
        for columns in (5, 4):
            with self.subTest(columns=columns):
                case = Case(self, comments=[carrying(HEAD, "merge", self.FINDING, columns=columns)])
                (case.work / "body.md").write_bytes(self.WITH.encode())
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
                self.assertMerged(case, result, f"{self.WITH}\n\n{REVIEWED}", before=READS_FILED,
                                  lines=[self.unfiled(self.FINDING)])
                line = result.land_lines()[0]
                # It says which pass files the row after the merge, and how the row is filed sooner.
                self.assertIn("follow-ups pass", line)
                self.assertIn(f"#{PR}'s record", line)
                self.assertIn(f"**Raised by:** #{PR}", line)
                # And what to re-read before filing it, since a carried row is often fixed after
                # the record (#1111): the description as it reads now, then each closed issue's
                # latest Answer, and a row either already fixes is filed by nobody.
                described = line.find(f"re-read #{PR}'s description as it reads now")
                answered = line.find("the latest ## Answer comment on each issue it closes")
                self.assertGreaterEqual(described, 0, line)
                self.assertGreater(answered, described, line)
                self.assertIn("file nothing if either already fixes it", line)
                self.assertLess(answered, line.find("file it by hand"), line)
                self.assertNotIn("\t", line)
                self.assertNotIn("unremarked", line)

    def test_a_row_a_filed_issue_answers_names_nothing(self):
        # The title is matched as morning.js's filedAs matches it: case and runs of whitespace are
        # not differences. The listing already holds only the issues whose Raised-by line names the
        # pull request, so a title alone answers a row here.
        for title, columns in ((t, c) for t in (self.FINDING, self.FINDING.upper(),
                                                f"  {self.FINDING.replace(' ', '   ')} ") for c in (5, 4)):
            with self.subTest(title=title, columns=columns):
                case = Case(self, comments=[carrying(HEAD, "merge", self.FINDING, columns=columns)],
                            filed=[title])
                (case.work / "body.md").write_bytes(self.WITH.encode())
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
                self.assertMerged(case, result, f"{self.WITH}\n\n{REVIEWED}", before=READS_FILED)

    def test_only_the_rows_no_issue_answers_are_named(self):
        # Two rows, one filed and one whose title differs by a word: one warning, one line.
        case = Case(self, comments=[carrying(HEAD, "merge", self.FINDING, self.OTHER_FINDING)],
                    filed=[self.OTHER_FINDING, self.FINDING.replace("empty", "blank")])
        (case.work / "body.md").write_bytes(self.WITH.encode())
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
        self.assertMerged(case, result, f"{self.WITH}\n\n{REVIEWED}", before=READS_FILED,
                          lines=[self.unfiled(self.FINDING)])

    def test_a_listing_gh_cannot_make_is_said_and_the_merge_goes_on(self):
        case = Case(self, comments=[carrying(HEAD, "merge", self.FINDING)],
                    list_fails="error connecting to api.github.com")
        (case.work / "body.md").write_bytes(self.WITH.encode())
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
        self.assertMerged(case, result, f"{self.WITH}\n\n{REVIEWED}", before=READS_FILED,
                          lines=["could not list the issues"])
        self.assertIn("error connecting to api.github.com", result.stderr)

    def test_the_filter_keeps_the_issues_raised_by_the_pull_request(self):
        # The filter gh is handed, run by jq over issues as `gh issue list --json` lists them: the
        # body's Raised-by line names #5 and not #50, wherever it stands, and the title comes out
        # as written. gh evaluates it with its own jq, which this stands in for. A machine with no
        # jq fails here and is told so, rather than skipping: a skipped test reads as a pass in the
        # check's verdict line (CODING_STANDARDS.md -> "An assertion must be able to fail").
        self.assertTrue(shutil.which("jq"), "jq is not on this machine, and this is the one test of the "
                        "--jq filter land.sh hands gh; install jq (https://jqlang.org) and run again")
        issues = [{"number": 1, "title": "  Filed As Written ", "body": "**Owner:** x\r\n**Raised by:** #5, record\r\n"},
                  {"number": 2, "title": "Another pull request's", "body": "**Raised by:** #50"},
                  {"number": 3, "title": "Named in prose", "body": "Raised by #5 in prose"},
                  {"number": 4, "title": "Line last, no newline", "body": "text\n**Raised by:** #5"}]
        printed = subprocess.run(["jq", "-r", FILED_JQ], input=json.dumps(issues), text=True,
                                 capture_output=True, check=True).stdout
        self.assertEqual("  Filed As Written \nLine last, no newline\n", printed)

    def test_a_body_with_no_outstanding_line_is_refused_naming_each_row(self):
        # A landing with no body file at all is refused before any gh call (#552), a case of
        # RefusalTests, so the body here is present and lacks the line.
        for columns in (5, 4):
            with self.subTest(columns=columns):
                case = Case(self, comments=[carrying(HEAD, "merge", self.FINDING, self.OTHER_FINDING,
                                                     columns=columns)])
                (case.work / "body.md").write_bytes(self.WITHOUT.encode())
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
                self.assertRefused(case, result, "has no Outstanding: line", READS_RECORDS)
                line = next(line for line in result.land_lines() if "has no Outstanding: line" in line)
                # Each row by its Finding alone, the two joined as before #966.
                self.assertIn(f"follow-ups ({self.FINDING}; {self.OTHER_FINDING})", line)

    def test_a_body_with_an_outstanding_line_merges(self):
        case = Case(self, comments=[carrying(HEAD, "merge", self.FINDING)], filed=[self.FINDING])
        (case.work / "body.md").write_bytes(self.WITH.encode())
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
        self.assertMerged(case, result, f"{self.WITH}\n\n{REVIEWED}", before=READS_FILED)

    def test_the_line_is_read_wherever_it_stands_in_the_body(self):
        # Indented, or first, or last with no newline after it: a line is a line.
        for written in ("  Outstanding: one finding\nThe rest.", "Outstanding: one\n", "Why.\nOutstanding: x"):
            with self.subTest(body=written):
                case = Case(self, comments=[carrying(HEAD, "merge", self.FINDING)], filed=[self.FINDING])
                (case.work / "body.md").write_bytes(written.encode())
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
                self.assertMerged(case, result, f"{written.rstrip(chr(10))}\n\n{REVIEWED}",
                                  before=READS_FILED)

    def test_a_record_with_no_table_merges_without_the_line(self):
        for comments in (CLEARS, [carrying(HEAD, "merge")]):
            with self.subTest(table="empty" if comments is not CLEARS else "none"):
                case = Case(self, comments=comments)
                (case.work / "body.md").write_bytes(self.WITHOUT.encode())
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
                self.assertMerged(case, result, f"{self.WITHOUT}\n\n{REVIEWED}")

    def test_an_unreviewed_landing_is_not_checked(self):
        case = Case(self, comments=[carrying(HEAD, "merge", self.FINDING)])
        (case.work / "body.md").write_bytes(self.WITHOUT.encode())
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md",
                          "--unreviewed", "main is red and cannot wait")
        self.assertMerged(case, result, f"{self.WITHOUT}\n\nUnreviewed: main is red and cannot wait",
                          before=READS_HEAD)


class SilentExitTests(LandTestCase):
    """Exits before the merge that print no `land:` line. Each must still merge nothing."""

    def test_outside_a_repository(self):
        case = Case(self)
        elsewhere = case.dir / "elsewhere"
        elsewhere.mkdir()
        # The ceiling stops git's upward search at the throwaway directory, wherever it sits.
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x", cwd=elsewhere,
                          env=case.env(GIT_CEILING_DIRECTORIES=str(case.dir)))
        # 128 is git's own status for a fatal error, which set -e passes on.
        self.assertEqual(128, result.status, result.stderr)
        self.assertIn("not a git repository", result.stderr)
        self.assertEqual([], case.calls())
        self.assertNoStrayCall(case)

    def test_gh_pr_view_fails(self):
        case = Case(self, view_fails="GraphQL: Could not resolve to a PullRequest with the number of 5.")
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertEqual(1, result.status, result.stderr)
        self.assertIn("Could not resolve to a PullRequest", result.stderr)
        self.assertEqual([VIEW_STATE], case.calls())
        self.assertNoStrayCall(case)


class MergeCallTests(LandTestCase):
    """What gh receives at the merge: the exact arguments, the head they pin and the body's bytes.
    Their double fails every merge, so each case also shows that a failed merge stops everything
    after it."""

    BODY = "Verified by tools/land_tests.py.\n\nOutstanding: none — exact bytes, no final newline"

    def assertMergeCalled(self, case: Case, result: Result, merge: list[str],
                          before: list[list[str]] = READS_RECORDS):
        self.assertEqual(1, result.status, result.stderr)
        self.assertIn("the merge fails on purpose", result.stderr)
        self.assertEqual(before + READS_ANSWERS + [merge], case.calls())
        # Ends with, rather than a last line: the subject prompt leaves no newline before it.
        self.assertTrue(result.stdout.endswith(f"--- merging #{PR}\n"),
                        f"land.sh printed something after its failed merge:\n{result.stdout}")
        self.assertEqual([], result.land_lines())
        self.assertNoStrayCall(case)

    def test_subject_is_passed_through(self):
        case = Case(self)
        subject = "Merge task 9.9: the subject the roadmap reads, with 'quotes' and $dollars"
        result = case.run(PR, *case.with_body, "--subject", subject)
        self.assertNotIn("Continue?", result.stdout)
        self.assertMergeCalled(case, result, MERGE + ["--subject", subject, "--body", BODIED])

    def test_piped_yes_confirms_without_adding_a_subject(self):
        case = Case(self)
        result = case.run(PR, *case.with_body, stdin=b"y\n")
        self.assertIn("Continue? [y/N]", result.stdout)
        self.assertMergeCalled(case, result, MERGE + ["--body", BODIED])

    def test_the_latest_record_clears_and_its_url_is_the_trailer(self):
        # A hold, then the reviewer's merge on the same head: the merge's URL rides in the body.
        later = record_comment(HEAD, "merge", url=f"{RECORD_URL}0")
        later["created_at"] = "2026-10-18T02:00:00Z"
        case = Case(self, comments=[record_comment(HEAD, "hold"), later])
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertMergeCalled(case, result, MERGE + ["--subject", "Merge task 9.9: x",
                                                      "--body", f"{BODY}\n\nReviewed: {HEAD} {RECORD_URL}0"])

    def test_the_merge_is_pinned_to_the_head_the_record_cleared(self):
        # The pull request moves to another head while land.sh runs. The merge must carry the head
        # the record named, which GitHub then refuses, and not a head read again, which no record
        # clears: https://docs.github.com/en/graphql/reference/input-objects#mergepullrequestinput
        case = Case(self, heads=(HEAD, MOVED))
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertMergeCalled(case, result, MERGE + ["--subject", "Merge task 9.9: x",
                                                      "--body", BODIED])

    def test_unreviewed_merges_pinned_with_its_reason_and_reads_no_records(self):
        case = Case(self, comments=[])
        reason = "main is red on the roadmap check; the fix cannot wait for a session"
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x", "--unreviewed", reason)
        self.assertMergeCalled(case, result,
                               MERGE + ["--subject", "Merge task 9.9: x", "--body", f"{BODY}\n\nUnreviewed: {reason}"],
                               before=READS_HEAD)

    def test_the_trailer_follows_the_body_after_one_blank_line(self):
        # A non-empty body merges, however many newlines end it; an empty one is refused (#552), a
        # case of RefusalTests.
        for written in (self.BODY, self.BODY + "\n\n\n"):
            with self.subTest(written=written):
                case = Case(self)
                (case.work / "body.md").write_bytes(written.encode())
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md")
                self.assertMergeCalled(case, result, MERGE + ["--subject", "Merge task 9.9: x",
                                                              "--body", f"{self.BODY}\n\n{REVIEWED}"])

    def test_unreviewed_trailer_follows_the_body(self):
        case = Case(self)
        (case.work / "body.md").write_bytes(self.BODY.encode())
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md",
                          "--unreviewed", "no session free tonight")
        self.assertMergeCalled(
            case, result,
            MERGE + ["--subject", "Merge task 9.9: x", "--body",
                     f"{self.BODY}\n\nUnreviewed: no session free tonight"],
            before=READS_HEAD)

    def test_relative_body_path_from_a_subdirectory(self):
        # 2c9962f: the path was checked from the caller's directory and read from the repository's
        # root. A decoy of the same name at the root makes reading the wrong one visible.
        case = Case(self)
        sub = case.work / "sub"
        sub.mkdir()
        (sub / "body.md").write_bytes(self.BODY.encode())
        (case.work / "body.md").write_bytes(b"the decoy at the root\n")
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "body.md", cwd=sub)
        self.assertMergeCalled(
            case, result,
            MERGE + ["--subject", "Merge task 9.9: x", "--body", f"{self.BODY}\n\n{REVIEWED}"])

    def test_relative_body_path_under_an_exported_cdpath(self):
        # With CDPATH exported, `cd sub` goes to the first CDPATH entry holding a sub/ and prints
        # it, so the path read names another directory, over two lines.
        case = Case(self)
        decoy = case.dir / "decoy"
        (decoy / "sub").mkdir(parents=True)
        (decoy / "sub" / "body.md").write_bytes(b"the decoy under CDPATH\n")
        (case.work / "sub").mkdir()
        (case.work / "sub" / "body.md").write_bytes(self.BODY.encode())
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "sub/body.md",
                          env=case.env(CDPATH=str(decoy)))
        self.assertMergeCalled(
            case, result,
            MERGE + ["--subject", "Merge task 9.9: x", "--body", f"{self.BODY}\n\n{REVIEWED}"])

    def test_body_from_a_named_pipe(self):
        # A FIFO is not a regular file, and gh pr merge --body-file reads one, so land.sh does too.
        for relative in (True, False):
            with self.subTest(relative=relative):
                case = Case(self)
                writer = self.feed_fifo(case.work / "body.fifo", self.BODY.encode())
                name = "body.fifo" if relative else str(case.work / "body.fifo")
                result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", name)
                self.assertMergeCalled(
                    case, result,
                    MERGE + ["--subject", "Merge task 9.9: x", "--body", f"{self.BODY}\n\n{REVIEWED}"])
                writer.join(10)
                self.assertFalse(writer.is_alive(), "land.sh never opened the named pipe to read it")

    def test_body_from_an_inherited_descriptor(self):
        # What `--body-file <(...)` hands land.sh: a pipe's read end, inherited as /dev/fd/N. Run
        # from a subdirectory, so the script's move to the repository root comes between the
        # check and the read, and the bytes show the descriptor was still open when it read.
        case = Case(self)
        sub = case.work / "sub"
        sub.mkdir()
        read_end, write_end = os.pipe()
        self.addCleanup(os.close, read_end)
        with os.fdopen(write_end, "wb") as pipe:
            pipe.write(self.BODY.encode())
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", f"/dev/fd/{read_end}",
                          cwd=sub, pass_fds=(read_end,))
        self.assertMergeCalled(
            case, result,
            MERGE + ["--subject", "Merge task 9.9: x", "--body", f"{self.BODY}\n\n{REVIEWED}"])

    def test_body_file_named_with_a_leading_hyphen(self):
        # dirname and basename read a leading hyphen as an option unless `--` ends their options.
        case = Case(self)
        (case.work / "-x.md").write_bytes(self.BODY.encode())
        result = case.run(PR, "--subject", "Merge task 9.9: x", "--body-file", "-x.md")
        self.assertMergeCalled(
            case, result,
            MERGE + ["--subject", "Merge task 9.9: x", "--body", f"{self.BODY}\n\n{REVIEWED}"])


class PostMergeTests(LandTestCase):
    """What land.sh does once gh has merged (#97): it fetches the merge commit and fast-forwards onto
    it, derives the roadmap from the tree the merge made, and pushes the refresh as a commit of its
    own when the blocks moved. Each case runs the real script past a merge that goes through, so it
    also asserts what origin's base holds afterwards."""

    # A subject that lands a plan row, which moves the generated blocks, and one that names only a
    # ticket, which tools/roadmap.py reads for --json but counts in no block.
    LANDS_A_ROW = "Merge task 2.1: the registry"
    NAMES_NO_ROW = "Merge task issue-97: a ticket's change"
    BODY = BODY

    def asked(self, case: MergingCase, subject: str, body: str = BODY) -> list[list[str]]:
        """Everything gh is asked when a record clears the head and the merge goes through."""
        trailer = f"Reviewed: {case.head} {RECORD_URL}"
        return READS_RECORDS + READS_ANSWERS + [["pr", "merge", PR, "--merge", "--match-head-commit", case.head,
                                 "--subject", subject,
                                 "--body", f"{body}\n\n{trailer}"]]

    def roadmap_call(self, case: MergingCase) -> list[str]:
        return [str(case.work), "-I", "tools/roadmap.py"]

    def sweep_call(self, case: MergingCase) -> list[str]:
        # Both of #1504's rules, after the removals: an idle worktree's caches, an orphaned provider.
        return [str(case.work), "-I", str(SWEEP), "--apply", "--strip-idle", "--end-orphans"]

    def cleanup_call(self, case: MergingCase) -> list[str]:
        return [str(case.work), "-I", str(CLEANUP), "--delete"]

    def after_merge(self, case: MergingCase) -> list[list[str]]:
        """What python3 runs once a merge into main is in: the roadmap, then the worktree sweep,
        then the branch cleanup, in that order (#1503)."""
        return [self.roadmap_call(case), self.sweep_call(case), self.cleanup_call(case)]

    def assertMergedOnOrigin(self, case: MergingCase, merge: Commit, subject: str, body: str = BODY):
        """The premise: the double merged as GitHub would, the pinned head onto the base it found,
        with the subject and body land.sh handed it."""
        self.assertEqual([case.base_tip, case.head], merge.parents)
        self.assertEqual(f"{subject}\n\n{self.asked(case, subject, body)[-1][-1]}", merge.message)

    def assertPython3Calls(self, case: MergingCase, calls: list[list[str]]):
        """gh asked nothing it does not answer, and python3 ran exactly `calls` after the reader."""
        self.assertFalse((case.log / "unexpected").exists(),
                         f"land.sh made a gh call the double does not answer: {case.calls()}")
        self.assertFalse((case.log / "python3-unexpected").exists(),
                         f"land.sh made a python3 call the double does not answer: "
                         f"{case.python3_calls()}")
        self.assertEqual(calls, case.python3_calls())

    def test_blocks_that_moved_are_committed_alone_and_pushed_to_the_base(self):
        # From the root and from a subdirectory: land.sh moves to the root before it merges, and the
        # roadmap's relative path names the script only there.
        for where in (".", "docs"):
            with self.subTest(cwd=where):
                case = MergingCase(self)
                # The body file sits in the worktree, untracked, as a caller's often does: the path
                # besides the two generated files that a careless `git add` would carry.
                body = case.work / "body.md"
                body.write_text(f"{self.BODY}\n")
                result = case.run(PR, "--subject", self.LANDS_A_ROW, "--body-file", str(body),
                                  cwd=case.work / where)
                self.assertEqual(0, result.status, result.stderr)
                self.assertIn(f"land: #{PR} is in and the roadmap says so.", result.stdout)
                self.assertEqual([], result.land_lines())
                self.assertEqual(self.asked(case, self.LANDS_A_ROW, self.BODY), case.calls())
                refresh = case.on_origin("main")
                self.assertEqual(1, len(refresh.parents), "the refresh is one commit, on the merge")
                self.assertMergedOnOrigin(case, case.on_origin(refresh.parents[0]),
                                          self.LANDS_A_ROW, self.BODY)
                self.assertEqual(GENERATED, case.paths(refresh.sha))
                self.assertEqual(f"Refresh the generated roadmap blocks after landing #{PR}",
                                 refresh.subject)
                self.assertIn("\n\nGenerated by tools/roadmap.py, ", refresh.message)
                self.assertEqual({"main": refresh.sha, MergingCase.BRANCH: case.head},
                                 case.origin_refs())
                # The worktree sits at what it pushed, with the body file still untracked beside it.
                self.assertEqual(refresh.sha, case.worktree_head())
                self.assertEqual("?? body.md", case.status())
                current = subprocess.run([sys.executable, "-I", "tools/roadmap.py", "--check"],
                                         cwd=case.work, env=case.env(), capture_output=True,
                                         text=True)
                self.assertEqual(0, current.returncode, current.stdout)
                self.assertPython3Calls(case, self.after_merge(case))

    def test_blocks_that_did_not_move_end_the_landing_with_no_commit_and_no_push(self):
        case = MergingCase(self)
        result = case.run(PR, *case.with_body, "--subject", self.NAMES_NO_ROW)
        self.assertEqual(0, result.status, result.stderr)
        self.assertIn("land: the generated blocks did not move", result.stdout)
        self.assertEqual([], result.land_lines())
        self.assertEqual(self.asked(case, self.NAMES_NO_ROW), case.calls())
        merge = case.on_origin("main")
        self.assertMergedOnOrigin(case, merge, self.NAMES_NO_ROW)
        self.assertEqual({"main": merge.sha, MergingCase.BRANCH: case.head}, case.origin_refs())
        # Fast-forwarded onto the merge, with nothing committed on top and nothing left changed.
        self.assertEqual(merge.sha, case.worktree_head())
        self.assertEqual("", case.status())
        self.assertPython3Calls(case, self.after_merge(case))

    def test_a_worktree_that_cannot_fast_forward_onto_the_merge_is_refused(self):
        # A commit made in the landing worktree while gh merges: afterwards the worktree and the
        # fetched base have each moved where the other has not, so no fast-forward joins them. The
        # merge is in by then, so the refusal says what to do, and land.sh does nothing more.
        case = MergingCase(self)
        made = "Committed in the landing worktree while the merge ran"
        case.during_merge(f"exec git -C {shlex.quote(str(case.work))} commit -q --allow-empty "
                          f"-m {shlex.quote(made)}")
        result = case.run(PR, *case.with_body, "--subject", self.LANDS_A_ROW)
        # assertRefused also finds no python3 call, so neither the roadmap nor the cleanup ran.
        self.assertRefused(case, result, "could not fast-forward onto origin/main",
                           self.asked(case, self.LANDS_A_ROW))
        self.assertTrue(result.stdout.endswith("--- fetching the merge commit for main\n"),
                        f"land.sh went on after the refusal:\n{result.stdout}")
        merge = case.on_origin("main")
        self.assertMergedOnOrigin(case, merge, self.LANDS_A_ROW)
        self.assertEqual({"main": merge.sha, MergingCase.BRANCH: case.head}, case.origin_refs())
        # The worktree keeps the commit made during the merge: nothing reset or merged over it.
        self.assertEqual(f"{case.base_tip}\0{made}\n",
                         case.git_out("log", "-1", "--format=%P%x00%s", "HEAD", cwd=case.work))

    def test_a_merge_into_another_base_refreshes_that_base_and_runs_no_cleanup(self):
        # The refresh goes to the base the pull request names. The cleanup follows only a merge into
        # main, where a landing finishes claim branches and overnight branches.
        case = MergingCase(self, base="release")
        result = case.run(PR, *case.with_body, "--subject", self.LANDS_A_ROW)
        self.assertEqual(0, result.status, result.stderr)
        self.assertIn(f"land: #{PR} is in and the roadmap says so.", result.stdout)
        self.assertEqual(self.asked(case, self.LANDS_A_ROW), case.calls())
        refresh = case.on_origin("release")
        self.assertEqual(1, len(refresh.parents), "the refresh is one commit, on the merge")
        self.assertMergedOnOrigin(case, case.on_origin(refresh.parents[0]), self.LANDS_A_ROW)
        self.assertEqual(GENERATED, case.paths(refresh.sha))
        self.assertEqual({"main": case.base_tip, "release": refresh.sha,
                          MergingCase.BRANCH: case.head}, case.origin_refs())
        self.assertPython3Calls(case, [self.roadmap_call(case)])

    def test_the_sweep_runs_before_the_cleanup_and_one_that_fails_fails_nothing(self):
        # The sweep comes between the roadmap and the cleanup, so a branch whose worktree it has
        # just removed reaches the cleanup free (#1503). One that exits non-zero is said in one
        # line, and the landing, whose merge has happened, still ends as it would have.
        for fails in (False, True):
            with self.subTest(sweep_fails=fails):
                case = MergingCase(self)
                if fails:
                    (case.dir / "sweep-fails").write_text("")
                result = case.run(PR, *case.with_body, "--subject", self.NAMES_NO_ROW)
                self.assertEqual(0, result.status, result.stderr)
                self.assertPython3Calls(case, self.after_merge(case))
                said = "land: the worktree sweep exited 3, so worktrees whose work is on main may remain"
                self.assertEqual(fails, said in result.stdout, result.stdout)
                self.assertEqual(fails, "sweep double: could not judge the worktrees" in result.stderr,
                                 result.stderr)
                self.assertIn("--- removing the worktrees whose work is on main\n"
                              + (said + "; the landing has happened. Run tools/sweep_worktrees.py "
                                 "to see what it keeps and why.\n" if fails else "")
                              + "--- deleting the branches this landing finished\n", result.stdout)
                self.assertTrue(result.stdout.endswith(
                    "land: the generated blocks did not move, so there is nothing to refresh.\n"
                    "land: the main checkout, " + str(case.work) + ", is not on main (it is on a "
                    "detached HEAD), so no fast-forward is given; moving it is yours.\n"
                    "--- removing the worktrees whose work is on main\n"
                    + (said + "; the landing has happened. Run tools/sweep_worktrees.py to see what "
                       "it keeps and why.\n" if fails else "")
                    + "--- deleting the branches this landing finished\n"), result.stdout)

    def test_a_branch_whose_worktree_the_sweep_removed_is_deleted_by_the_cleanup(self):
        # The real sweep and the real cleanup, one after the other: the pull request's branch is
        # checked out in a linked worktree of the clone, which keeps it from the cleanup until the
        # sweep has removed that worktree, its work being on main once the merge is in.
        case = SpareBranchCase(self)
        (case.dir / "real-cleanup").write_text("")
        lsof = shutil.which("lsof") or "/usr/sbin/lsof"
        runner.link_tool(case.bin / "lsof", os.path.realpath(lsof))
        branch = SpareBranchCase.BRANCH
        case.git("fetch", "-q", "origin", f"{branch}:{branch}", cwd=case.work)
        spare = case.dir / "spare"
        case.git("worktree", "add", "-q", str(spare), branch, cwd=case.work)

        result = case.run(PR, *case.with_body, "--subject", self.NAMES_NO_ROW)

        self.assertEqual(0, result.status, result.stdout + result.stderr)
        self.assertPython3Calls(case, self.after_merge(case))
        self.assertFalse(spare.exists(), result.stdout)
        lines = result.stdout.splitlines()
        swept = [n for n, line in enumerate(lines) if f"  {spare}  " in line]
        self.assertEqual(1, len(swept), result.stdout)
        self.assertTrue(lines[swept[0]].startswith("removed "), result.stdout)
        removed = result.stdout.index(f"  {spare}  ")
        deleted = result.stdout.index(f"deleted  local   {branch}  ")
        self.assertLess(removed, deleted, result.stdout)
        self.assertIn(f"deleted  origin  {branch}  ", result.stdout)
        self.assertEqual("", case.git_out("branch", "--list", branch, cwd=case.work))
        self.assertNotIn(branch, case.origin_refs())


class ClosesTests(LandTestCase):
    """The description's closing references against the branch's commits (#566): every #n a
    `Closes #n` line, or any other form GitHub closes a ticket on (#578), names must be in the
    message of a non-merge commit between the base and the head, or nothing merges. The cases run
    MergingCase, whose merge would go through and whose landing clone holds none of the branch's
    commits, so a refusal is land.sh's own and a pass shows land.sh fetching the head before it
    read its commits."""

    SUBJECT = "Merge task issue-566: a change that closes tickets"

    def assertClosesRefused(self, case: MergingCase, result: Result, *unnamed: str):
        """Refused before the records are read, naming exactly `unnamed`, in the description's
        order, with origin as it was."""
        self.assertRefused(case, result,
                           f"the description of #{PR} closes {' '.join(unnamed)}, which no non-merge",
                           READS_CLOSING)
        self.assertEqual({"main": case.base_tip, MergingCase.BRANCH: case.head}, case.origin_refs())

    def test_a_ticket_no_commit_names_is_refused_reviewed_or_not(self):
        # #536 on 2026-10-29: the commit naming #352 was dropped and the Closes line stayed.
        for extra in ((), ("--unreviewed", "main is red and cannot wait")):
            with self.subTest(extra=extra):
                case = MergingCase(self, description="Lands the change.\n\nCloses #352")
                self.assertClosesRefused(case, case.run(PR, *case.with_body, "--subject", self.SUBJECT, *extra),
                                         "#352")

    def test_only_the_tickets_no_commit_names_are_named(self):
        # The unnamed one in lower case, which GitHub reads as a closing keyword too.
        case = MergingCase(self, commits=("Task issue-177: the first part, for #177",
                                          "The rest\n\nTicket: #388"),
                           description="Closes #177\ncloses #352\nCloses #388")
        self.assertClosesRefused(case, case.run(PR, *case.with_body, "--subject", self.SUBJECT), "#352")

    def test_a_number_is_matched_whole(self):
        # Each way round: #35 is not read inside #352, and #352 is not read as #35 and a 2.
        for closes, named in (("35", "352"), ("352", "35")):
            with self.subTest(closes=closes, named=named):
                case = MergingCase(self, commits=(f"The work for #{named}",),
                                   description=f"Closes #{closes}")
                self.assertClosesRefused(case, case.run(PR, *case.with_body, "--subject", self.SUBJECT), f"#{closes}")

    def test_a_merge_naming_the_ticket_does_not_count(self):
        # A merge on the branch names #352; neither commit it joins does.
        case = MergingCase(self, description="Closes #352")
        case.git("checkout", "-q", "-b", "side", "origin/main", cwd=case.author)
        case.git("commit", "-q", "--allow-empty", "-m", "Side work", cwd=case.author)
        case.git("checkout", "-q", MergingCase.BRANCH, cwd=case.author)
        case.git("merge", "-q", "--no-ff", "-m", "Merge side: the work for #352", "side",
                 cwd=case.author)
        case.push_branch()
        self.assertClosesRefused(case, case.run(PR, *case.with_body, "--subject", self.SUBJECT), "#352")

    def test_a_lane_task_commit_names_its_ticket_as_issue_n(self):
        # The overnight route (#529): a lane's task commit names its ticket only as issue-<n>, and
        # the lane's merge, which carries `Ticket: #n`, is not read (decision on #566).
        case = MergingCase(self, commits=("Task issue-479: the work, with no number sign",),
                           description="Closes #479")
        result = case.run(PR, *case.with_body, "--subject", self.SUBJECT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([], result.land_lines())
        self.assertEqual([case.base_tip, case.head], case.on_origin("main").parents)

    def test_a_message_that_opens_with_the_issue_token_names_its_ticket(self):
        # The newest non-merge commit's message is the first text the check reads, so issue-479
        # there has nothing before it, which the start of the message has to stand for.
        case = MergingCase(self, commits=("issue-479: the work",), description="Closes #479")
        result = case.run(PR, *case.with_body, "--subject", self.SUBJECT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([], result.land_lines())
        self.assertEqual([case.base_tip, case.head], case.on_origin("main").parents)

    def test_an_issue_token_is_matched_whole(self):
        # Each way round, as for #n: issue-35 is not read inside issue-352, nor issue-352 as
        # issue-35; and a word ending in issue, such as reissue-352, is not the token.
        for closes, message in (("35", "Task issue-352: the work"),
                                ("352", "Task issue-35: the work"),
                                ("352", "The reissue-352 of the work")):
            with self.subTest(closes=closes, message=message):
                case = MergingCase(self, commits=(message,), description=f"Closes #{closes}")
                self.assertClosesRefused(case, case.run(PR, *case.with_body, "--subject", self.SUBJECT), f"#{closes}")

    def test_a_lane_merge_naming_the_ticket_does_not_count(self):
        # The overnight lane merge's shape: issue-352 in its subject, Ticket: #352 in its body, and
        # neither commit it joins names the ticket.
        case = MergingCase(self, description="Closes #352")
        case.git("checkout", "-q", "-b", "side", "origin/main", cwd=case.author)
        case.git("commit", "-q", "--allow-empty", "-m", "Side work", cwd=case.author)
        case.git("checkout", "-q", MergingCase.BRANCH, cwd=case.author)
        case.git("merge", "-q", "--no-ff", "-m", "Merge task issue-352: the work\n\nTicket: #352",
                 "side", cwd=case.author)
        case.push_branch()
        self.assertClosesRefused(case, case.run(PR, *case.with_body, "--subject", self.SUBJECT), "#352")

    def test_a_description_whose_every_ticket_a_commit_names_merges(self):
        # Named in a subject, a body and a trailer. The description was edited on the web, so its
        # lines end in a carriage return, and its keywords are in three cases, as GitHub reads any.
        # A Ticket: line closes nothing, so the ticket it names needs no commit.
        case = MergingCase(self, commits=("Task issue-177: the first part, for #177",
                                          "The second part\n\nIt finishes what #252 asked for.",
                                          "The third part\n\nTicket: #388"),
                           description="Lands three tickets.\r\n\r\nCloses #177\r\n  closes #252\r\n"
                                       "CLOSES #388\r\nTicket: #100")
        # The premise: the landing clone does not hold the head, so land.sh fetched it.
        missing = subprocess.run(["git", "cat-file", "-e", f"{case.head}^{{commit}}"],
                                 cwd=case.work, env=case.env(), capture_output=True)
        self.assertNotEqual(0, missing.returncode, "the landing clone already holds the head")
        result = case.run(PR, *case.with_body, "--subject", self.SUBJECT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([], result.land_lines())
        # Each closed ticket's labels are read between the description and the records (#530);
        # none is a change request, so no comments are.
        self.assertEqual(READS_CLOSING + [get_issue(177), get_issue(252), get_issue(388)]
                         + [LIST_COMMENTS, LIST_REVIEWS] + READS_ANSWERS
                         + [["pr", "merge", PR, "--merge", "--match-head-commit", case.head,
                             "--subject", self.SUBJECT, "--body",
                             f"{BODY}\n\nReviewed: {case.head} {RECORD_URL}"]], case.calls())
        self.assertEqual([case.base_tip, case.head], case.on_origin("main").parents)

    def test_every_closing_keyword_is_read(self):
        # GitHub's closing keywords (#578), each with no commit naming the ticket:
        # https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue
        for keyword in ("close", "closes", "closed", "fix", "fixes", "fixed", "resolve", "resolves",
                        "resolved", "Fixed", "RESOLVES"):
            with self.subTest(keyword=keyword):
                case = MergingCase(self, description=f"{keyword} #352")
                self.assertClosesRefused(case, case.run(PR, *case.with_body, "--subject", self.SUBJECT), "#352")

    def test_a_closing_reference_anywhere_in_a_line_is_read(self):
        # The forms the review of #567 named (#578): a colon after the keyword, a keyword mid-line,
        # and a second keyword on one line, each with no commit naming the ticket.
        for description in ("Closes: #352", "This change fixes #352 for good.",
                            "Resolves #177, resolves #352", "\tResolved: #352\r"):
            with self.subTest(description=description):
                case = MergingCase(self, commits=("Task issue-177: the work",),
                                   description=description)
                self.assertClosesRefused(case, case.run(PR, *case.with_body, "--subject", self.SUBJECT), "#352")

    def test_the_tickets_are_named_in_the_description_order(self):
        # Two on one line and one on the next, none named: the refusal lists them as written.
        case = MergingCase(self, description="Fixes #352, closes #35\nResolves #388")
        self.assertClosesRefused(case, case.run(PR, *case.with_body, "--subject", self.SUBJECT),
                                 "#352", "#35", "#388")

    def test_a_word_ending_in_a_keyword_closes_nothing(self):
        # GitHub reads a keyword as a word: `prefixes #3` and `unclosed #3` close nothing, so the
        # ticket needs no commit and the description merges.
        case = MergingCase(self, description="The prefixes #352 uses, and the unclosed #35 case.")
        result = case.run(PR, *case.with_body, "--subject", self.SUBJECT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([], result.land_lines())
        self.assertEqual([case.base_tip, case.head], case.on_origin("main").parents)

    def test_the_owner_repo_form_is_refused(self):
        # `Fixes owner/repo#n` closes a ticket of another repository, or of this one by its full
        # name, and the check cannot tell which, so the form is refused before the commits are read
        # (#578): a commit naming #352 does not lift it, and the refusal names the form and asks for
        # `Closes #n`.
        for description in ("Fixes octo-org/octo-repo#352",
                            "Closes #177\nCLOSES: adammedford/spa-platform#352\r"):
            with self.subTest(description=description):
                case = MergingCase(self, commits=("Task issue-352: the work, for #177",),
                                   description=description)
                result = case.run(PR, *case.with_body, "--subject", self.SUBJECT)
                self.assertRefused(case, result, "the owner/repo#n form", READS_HEAD)
                self.assertTrue(any("Write Closes #n" in line for line in result.land_lines()),
                                result.stderr)
                self.assertEqual({"main": case.base_tip, MergingCase.BRANCH: case.head},
                                 case.origin_refs())

    def assertRowAnswered(self, row: dict, locale: str = "C"):
        """One row of the shared table (#745, #806, #1147), a local reference, a qualified one,
        `GH-n`, a GitHub issue URL or a link form: its commits on the branch, oldest first, its
        description on the pull request, and land.sh's answer the row's, with land.sh run under
        LC_ALL=`locale`."""
        case = MergingCase(self, commits=tuple(row["commits"]), description=row["description"])
        result = case.run(PR, *case.with_body, "--subject", self.SUBJECT,
                          env=case.env(LC_ALL=locale))
        refused = (f"closes {row['otherRepository']}, the owner/repo#n form" if "otherRepository" in row
                   else f"closes through a link, {row['link']}, beside a GitHub issue URL" if "link" in row
                   else "")
        if refused:
            self.assertRefused(case, result, refused, READS_HEAD)
            self.assertTrue(any("Write Closes #n" in line for line in result.land_lines()),
                            result.stderr)
            self.assertEqual({"main": case.base_tip, MergingCase.BRANCH: case.head},
                             case.origin_refs())
        elif row["unnamed"]:
            self.assertClosesRefused(case, result, *(f"#{n}" for n in row["unnamed"]))
        else:
            self.assertEqual(0, result.status, result.stderr)
            self.assertEqual([], result.land_lines())
            self.assertEqual([case.base_tip, case.head], case.on_origin("main").parents)

    def test_a_head_whose_commits_cannot_be_read_is_refused(self):
        # The double's head is a sha origin does not hold, so the fetch for it fails.
        case = Case(self, description="Closes #352")
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertRefused(case, result, f"could not read the commits of #{PR} up to {HEAD}",
                           READS_CLOSING)

    def test_a_description_gh_cannot_read_ends_in_one_line_with_gh_s_words(self):
        # The one behaviour #1741 changes: before the reader, set -e ended land.sh with gh's words
        # alone. Every read before it goes through; gh's words run to two lines, folded onto one.
        case = Case(self, body_fails="HTTP 502: Bad Gateway\n(https://api.github.com/graphql)")
        result = case.run(PR, *case.with_body, "--subject", "Merge task 9.9: x")
        self.assertRefused(case, result, "HTTP 502: Bad Gateway (https://api.github.com/graphql)",
                           [VIEW_STATE, VIEW_BASE, VIEW_HEAD, VIEW_BODY])
        self.assertEqual(1, len(result.land_lines()), result.stderr)
        self.assertTrue(result.land_lines()[0].startswith(
            f"land: could not judge the closing references of #{PR}: "), result.stderr)
        self.assertEqual(1, result.stderr.count("HTTP 502"), result.stderr)


# Four rows of the shared table run here, each a case of its own so they run at the same time as any
# other cases do; the name carries the row's index, which a failure is looked up by in the table.
# The rest are the pattern match tools/closing_references_tests.py proves through the reader's stdin
# form in seconds, and a run of land.sh adds nothing to them (#1701, seam 2).
#
# The link-form through-case is found by its why, not its index, so a row inserted above it cannot
# swap in another row; a why reworded without this line stops the companion before any case runs.
LINK_ROW_WHY = "a reference-style link, its target on a later line"
LINK_ROWS = [index for index, row in enumerate(CLOSING_ROWS) if row["why"] == LINK_ROW_WHY]
if len(LINK_ROWS) != 1:
    raise SystemExit(f"land_tests: {CLOSING_TABLE.name} holds {len(LINK_ROWS)} rows whose why is "
                     f"{LINK_ROW_WHY!r}; the link-form through-case needs exactly one.")
# That row in the C locale: the lookup form reads the whole description, so a link's target on a
# later line still reaches the rule, and land.sh words the link sentence the reader prints.
for index in LINK_ROWS:
    def test_row(self, row=CLOSING_ROWS[index]):
        self.assertRowAnswered(row)
    test_row.__doc__ = f"Row {index} of {CLOSING_TABLE.name}: {CLOSING_ROWS[index]['why']}."
    setattr(ClosesTests, f"test_shared_table_row_{index:02d}", test_row)
# A row marked locales runs under C.UTF-8, a locale macOS and glibc both carry, whose [[:alnum:]]
# holds é and, on macOS, whose [[:space:]] holds a no-break space: the reader land.sh runs judges
# bytes whatever its caller's locale, and its lookup form passes gh's and git's bytes through
# undecoded (#1741). Those rows' C-locale cases are the reader's companion's.
LOCALE_ROWS = [index for index, row in enumerate(CLOSING_ROWS) if row.get("locales")]
if not LOCALE_ROWS:
    raise SystemExit(f"land_tests: {CLOSING_TABLE.name} marks no row locales, so no case would put "
                     "bytes outside ASCII through the lookup form.")
for index in LOCALE_ROWS:
    def test_row_in_utf8(self, row=CLOSING_ROWS[index]):
        self.assertRowAnswered(row, "C.UTF-8")
    test_row_in_utf8.__doc__ = (f"Row {index} of {CLOSING_TABLE.name} under C.UTF-8: "
                                f"{CLOSING_ROWS[index]['why']}.")
    setattr(ClosesTests, f"test_shared_table_row_{index:02d}_in_c_utf8", test_row_in_utf8)
del index, test_row, test_row_in_utf8


class GitHubListTests(LandTestCase):
    """The description's closing references against GitHub's own list of the tickets it closes,
    `gh pr view <pr> --json closingIssuesReferences` (#1713, "Decided in a session: checking
    GitHub's closing references"): any difference refuses, and a list that cannot be read, is not in
    gh's shape or cannot be shown complete is no judgement. Every case runs MergingCase, whose merge
    would go through: each ticket a case names, on either side, a commit names too, so without the
    check under test the landing merges."""

    SUBJECT = "Merge task issue-1713: a change GitHub lists tickets for"
    COMMITS = ("The work for #35, #352 and #388",)

    def case(self, description: str, **github: object) -> MergingCase:
        return MergingCase(self, commits=self.COMMITS, description=description, **github)

    def run_case(self, case: MergingCase) -> Result:
        return case.run(PR, *case.with_body, "--subject", self.SUBJECT)

    def assertStopped(self, case: MergingCase, opening: str, calls: list[list[str]],
                      *fragments: str):
        """One `land:` line, opening as given and holding each fragment; exactly `calls` asked of
        gh, so no merge; origin as it was; and the head never fetched, so no commit was read."""
        result = self.run_case(case)
        self.assertRefused(case, result, opening, calls)
        self.assertEqual(1, len(result.stderr.splitlines()), result.stderr)
        self.assertTrue(result.stderr.startswith(f"land: {opening}"), result.stderr)
        for fragment in fragments:
            self.assertIn(fragment, result.stderr)
        self.assertEqual({"main": case.base_tip, MergingCase.BRANCH: case.head}, case.origin_refs())
        held = subprocess.run(["git", "cat-file", "-e", f"{case.head}^{{commit}}"], cwd=case.work,
                              env=case.env(), capture_output=True)
        self.assertNotEqual(0, held.returncode, "land.sh fetched the head before it judged the list")

    def assertDiffers(self, case: MergingCase, calls: list[list[str]], *fragments: str):
        """Refused, the reader's status 1."""
        self.assertStopped(case, f"the closing references of #{PR} are refused: the description of "
                                 f"#{PR} and GitHub's own list", calls, *fragments)

    def assertUnjudged(self, case: MergingCase, calls: list[list[str]], *fragments: str):
        """Not judged, the reader's status 2."""
        self.assertStopped(case, f"could not judge the closing references of #{PR}: ", calls,
                           *fragments)

    def assertMerged(self, case: MergingCase, calls: list[list[str]], *tickets: int):
        """Merged, with `calls` asked first and then each closed ticket's labels, in the order and
        with the repeats of the reader's output."""
        result = self.run_case(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([], result.land_lines())
        reads = calls + [get_issue(n) for n in tickets] + [LIST_COMMENTS, LIST_REVIEWS] + READS_ANSWERS
        self.assertEqual(reads, case.calls()[:-1])
        self.assertEqual(["pr", "merge"], case.calls()[-1][:2])
        self.assertEqual([case.base_tip, case.head], case.on_origin("main").parents)

    def test_two_empty_lists_merge_and_the_list_is_read_straight_after_the_description(self):
        self.assertMerged(self.case("Ticket: #352", closing=[]), READS_HEAD)

    def test_equal_sets_merge_in_the_description_order_with_repeats_kept(self):
        # GitHub lists in another order, and repeats another entry.
        case = self.case("Fixes #388, closes #35\nResolves #388",
                         closing=[listed(35), listed(388), listed(35)])
        self.assertMerged(case, READS_CLOSING, 388, 35, 388)

    def test_a_ticket_only_github_lists_is_refused_though_a_commit_names_it(self):
        self.assertDiffers(self.case("Closes #352", closing=[listed(352), listed(35)]),
                           READS_CLOSING, f"GitHub alone lists {REPOSITORY}#35,")

    def test_a_ticket_only_the_description_closes_is_refused(self):
        self.assertDiffers(self.case("Closes #352\nCloses #35", closing=[listed(352)]),
                           READS_CLOSING, "the description alone closes #35,")

    def test_an_empty_list_on_either_side_alone_is_refused(self):
        # A form the reader does not know, a relative link here, is what the check is for.
        for description, closing, fragment in (
                ("Fixes [the bug](../issues/352)", [listed(352)],
                 f"GitHub alone lists {REPOSITORY}#352,"),
                ("Closes #352", [], "the description alone closes #352,")):
            with self.subTest(description=description):
                self.assertDiffers(self.case(description, closing=closing), READS_HEAD, fragment)

    def test_a_partial_overlap_is_refused_naming_each_side(self):
        self.assertDiffers(self.case("Closes #352\nCloses #35", closing=[listed(352), listed(388)]),
                           READS_CLOSING, f"GitHub alone lists {REPOSITORY}#388",
                           "the description alone closes #35,")

    def test_the_same_number_in_another_repository_is_refused(self):
        for other in ("octo-org/spa-platform", "adammedford/octo-repo"):
            with self.subTest(other=other):
                self.assertDiffers(self.case("Closes #352", closing=[listed(352, other)]),
                                   READS_CLOSING, f"GitHub alone lists {other}#352",
                                   "the description alone closes #352,")

    def test_a_list_gh_cannot_read_is_no_judgement(self):
        # With and without a reference in the description: neither merges on a list never read.
        for description in ("Closes #352", "Ticket: #352"):
            with self.subTest(description=description):
                case = self.case(description, closing_fails="HTTP 502: Bad Gateway\n(graphql)")
                self.assertUnjudged(case, READS_HEAD, "gh said: HTTP 502: Bad Gateway (graphql)")

    def test_a_list_not_in_gh_s_shape_is_no_judgement(self):
        # Each beside an entry that alone would equal the description's set, so an entry skipped
        # rather than refused would merge.
        def entry(**changes: object) -> dict:
            return {**listed(352), **changes}
        def repository(**changes: object) -> dict:
            return entry(repository={**listed(352)["repository"], **changes})
        whole: list[tuple[str, bytes]] = [
            ("nothing", b""), ("not JSON", b"closingIssuesReferences"),
            ("not UTF-8", b'{"closingIssuesReferences": [], "x": "\xe9"}'),
            ("not an object", b"[]"), ("no list", b"{}"),
            ("null", b'{"closingIssuesReferences": null}'),
            ("an object", b'{"closingIssuesReferences": {}}')]
        entries: list[tuple[str, object]] = [
            ("not an object", "352"), ("no number", {"repository": listed(352)["repository"]}),
            ("a number as text", entry(number="352")), ("a boolean", entry(number=True)),
            ("zero", entry(number=0)), ("no repository", {"number": 352}),
            ("a repository that is not an object", entry(repository=REPOSITORY)),
            ("no name", repository(name=None)), ("an empty name", repository(name="")),
            ("a name with a line break", repository(name="spa-platform\n")),
            ("no owner", repository(owner=None)), ("no login", repository(owner={"id": "U_1"})),
            ("an empty login", repository(owner={"login": ""}))]
        for why, printed in whole:
            with self.subTest(why=why):
                self.assertUnjudged(self.case("Ticket: #352", closing=printed), READS_HEAD,
                                    "closingIssuesReferences")
        for why, bad in entries:
            with self.subTest(entry=why):
                self.assertUnjudged(self.case("Closes #352", closing=[listed(352), bad]), READS_HEAD,
                                    "closingIssuesReferences[1]")

    def test_a_list_ending_on_a_full_page_is_no_judgement(self):
        # 100 to a page: a list of 100, or 200, may be one gh stopped reading, whose next page
        # holds a ticket the reader missed too. The entries are counted before repeats go.
        for count in (100, 200):
            with self.subTest(count=count):
                self.assertUnjudged(self.case("Closes #352", closing=[listed(352)] * count),
                                    READS_HEAD, f"{count} entries")

    def test_a_list_ending_inside_a_page_is_judged(self):
        # One short of a page, and a further page gh went on to read: both whole.
        for count in (99, 101):
            with self.subTest(count=count):
                self.assertMerged(self.case("Closes #352", closing=[listed(352)] * count),
                                  READS_CLOSING, 352)

    def test_a_further_page_s_ticket_is_compared(self):
        self.assertDiffers(self.case("Closes #352", closing=[listed(352)] * 100 + [listed(35)]),
                           READS_CLOSING, f"GitHub alone lists {REPOSITORY}#35,")

    def test_a_repository_that_cannot_be_read_is_no_judgement(self):
        self.assertUnjudged(self.case("Closes #352", url_fails="HTTP 502: Bad Gateway"),
                            READS_CLOSING, "gh said: HTTP 502: Bad Gateway")
        for url in ("", f"https://github.com/{REPOSITORY}", f"https://github.com/{REPOSITORY}/pull/6"):
            with self.subTest(url=url):
                self.assertUnjudged(self.case("Closes #352", url=url), READS_CLOSING,
                                    "is not the URL of")


class DecisionCitationTests(LandTestCase):
    """The merge body against the decisions the closed change requests owe (#530): a `Closes #n`
    naming a change request whose latest decision by the human's account accepts with `ADR: no`
    merges only when the body file carries that decision comment's URL. The cases run MergingCase
    with a commit naming the ticket, so the #566 check passes and a refusal is this check's; a
    case that proceeds shows the merge call made, with the body as given.
    tools/decision_citation_tests.py holds every rule of the reader; these show the script refusing
    and proceeding on its answer."""

    SUBJECT = "Merge task issue-530: a change that closes a request"
    REQUEST = 495
    COMMENT = 6485168110

    def case(self, *, labels: tuple[str, ...] = ("change-request",), comments: list | None = None,
             body: str | None = None, api_fails: str = "") -> MergingCase:
        """A pull request closing issue REQUEST, with the labels and comments given, and a body
        file holding `body` when one is given."""
        if comments is None:
            comments = [decision_comment(self.REQUEST, self.COMMENT)]
        case = MergingCase(self, commits=(f"Task issue-530: the work, for #{self.REQUEST}",),
                           description=f"Lands the change.\n\nCloses #{self.REQUEST}",
                           issues={self.REQUEST: {"issue": request_issue(self.REQUEST, *labels),
                                                  "comments": comments}},
                           api_fails=api_fails)
        if body is not None:
            (case.work / "body.md").write_text(body)
        return case

    def run_case(self, case: MergingCase, *extra: str, body: bool = True) -> Result:
        arguments = [PR, "--subject", self.SUBJECT, *extra]
        if body:
            arguments += ["--body-file", "body.md"]
        return case.run(*arguments)

    def reads(self) -> list[list[str]]:
        return READS_CLOSING + [get_issue(self.REQUEST), list_issue_comments(self.REQUEST)]

    def assertCitationRefused(self, case: MergingCase, result: Result):
        """Refused before the records are read, naming the request and the URL to cite, with
        origin as it was."""
        url = decision_url(self.REQUEST, self.COMMENT)
        self.assertRefused(case, result, f"the merge body cites no decision for #{self.REQUEST} ({url})",
                           self.reads())
        self.assertEqual({"main": case.base_tip, MergingCase.BRANCH: case.head}, case.origin_refs())

    def assertProceeded(self, case: MergingCase, result: Result, body: str,
                        reads: list[list[str]] | None = None):
        """The merge call was made, with the body given and the trailer after it."""
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([], result.land_lines())
        trailer = f"Reviewed: {case.head} {RECORD_URL}"
        self.assertEqual((reads if reads is not None else self.reads()) + [LIST_COMMENTS, LIST_REVIEWS]
                         + READS_ANSWERS
                         + [["pr", "merge", PR, "--merge", "--match-head-commit", case.head,
                             "--subject", self.SUBJECT, "--body",
                             f"{body}\n\n{trailer}" if body else trailer]], case.calls())
        self.assertEqual([case.base_tip, case.head], case.on_origin("main").parents)

    def test_a_body_without_the_decisions_url_is_refused_reviewed_or_not(self):
        # #492's merge (92675bb) closed #495 without citing its decision, 2026-10-29.
        for extra in ((), ("--unreviewed", "main is red and cannot wait")):
            with self.subTest(extra=extra):
                case = self.case(body="Verified by tools/land_tests.py.\n\nWhy: the section lands "
                                      "as quoted.\n")
                self.assertCitationRefused(case, self.run_case(case, *extra))

    def test_no_body_file_at_all_is_refused(self):
        # Before the decisions are read, since #552 requires the body of every landing.
        case = self.case()
        self.assertRefused(case, self.run_case(case, body=False), "--body-file is required", [])

    def test_a_body_citing_the_decision_proceeds_to_the_merge(self):
        body = ("Verified by tools/land_tests.py.\n\nWhy #495 lands without an ADR: the section is "
                f"procedure, not a decision; decided at {decision_url(self.REQUEST, self.COMMENT)}")
        case = self.case(body=body)
        self.assertProceeded(case, self.run_case(case), body)

    def test_a_request_decided_adr_yes_a_decline_and_an_issue_without_the_label_owe_nothing(self):
        body = "Verified by tools/land_tests.py."
        for name, fixture in (
                ("ADR: yes", {"comments": [decision_comment(self.REQUEST, self.COMMENT, adr="yes")]}),
                ("declined", {"comments": [decision_comment(self.REQUEST, self.COMMENT,
                                                            first="Decision: decline")]}),
                ("no label", {"labels": ("ready-for-agent",)})):
            with self.subTest(request=name):
                case = self.case(body=body, **fixture)
                # An issue without the label is not asked for its comments.
                reads = READS_CLOSING + [get_issue(self.REQUEST)] if name == "no label" else None
                self.assertProceeded(case, self.run_case(case), body, reads)

    def test_a_decision_in_the_form_from_another_account_is_not_read(self):
        # The form matched and the author not: the request stands undecided, so nothing is owed.
        body = "Verified by tools/land_tests.py."
        case = self.case(body=body, comments=[decision_comment(self.REQUEST, self.COMMENT,
                                                               login="a-stranger")])
        self.assertProceeded(case, self.run_case(case), body)

    def test_a_decision_gh_cannot_read_is_refused(self):
        # The reader's status 2, with gh's own words above the refusal.
        case = self.case(body="Verified.", api_fails="gh: Server Error (HTTP 502)")
        result = self.run_case(case)
        self.assertRefused(case, result, f"could not read the decision of #{self.REQUEST}",
                           READS_CLOSING + [get_issue(self.REQUEST)])
        self.assertIn("HTTP 502", result.stderr)


class HelpTests(LandTestCase):
    def header(self) -> str:
        """land.sh's comment header, read out of the file now: a guard reads the thing it guards."""
        lines = []
        for line in SCRIPT.read_text().splitlines()[1:]:
            if not line.startswith("#"):
                break
            lines.append(re.sub(r"^# ?", "", line))
        return "".join(f"{line}\n" for line in lines)

    def test_help_prints_the_header_and_asks_gh_nothing(self):
        expected = self.header()
        self.assertGreater(len(expected.splitlines()), 1, "land.sh has no comment header to compare")
        for flag in ("--help", "-h"):
            with self.subTest(flag=flag):
                case = Case(self)
                result = case.run(flag)
                self.assertEqual(0, result.status, result.stderr)
                self.assertEqual(expected, result.stdout)
                self.assertEqual([], case.calls())


class InterpreterTests(LandTestCase):
    def test_bash_is_the_version_this_run_requires(self):
        # Set by CI's macOS job, so a runner image whose /bin/bash is no longer 3.2 fails the job
        # instead of quietly testing a bash the script's header does not target.
        required = os.environ.get(REQUIRE_BASH, "")
        version = bash_version()
        self.assertRegex(version, r"^\d+\.\d+$")
        if required:
            self.assertEqual(required, version, f"{REQUIRE_BASH}={required}, but {BASH} is {version}")

    def test_runs_through_its_own_shebang(self):
        self.assertTrue(os.access(SCRIPT, os.X_OK), f"{SCRIPT} is not executable")
        case = Case(self)
        # `#!/usr/bin/env bash` finds bash on PATH, which here is only the case's bin directory.
        (case.bin / "bash").symlink_to(BASH)
        result = case.run(through_shebang=True)
        self.assertRefused(case, result, "which pull request?", [])


NIGHT = 528
NIGHT_TITLE = "Overnight 2026-10-29"


def overnight_issue(number: int = NIGHT, title: str = NIGHT_TITLE) -> dict:
    """An open issue as the list endpoint gives it:
    https://docs.github.com/en/rest/issues/issues#list-repository-issues"""
    return {"number": number, "title": title, "state": "open",
            "html_url": f"https://github.com/adammedford/spa-platform/issues/{number}"}


def questions_comment(*blocks: str, source: int = 495, login: str = HUMAN, n: int = 7) -> dict:
    """A questions comment in the shape .claude/workflows/overnight.js posts (its step 1b), on the
    Overnight issue, written out here rather than read from the reader under test. The run posts it
    as the human's account, the only one the reader reads (#1078)."""
    body = f"## Questions: #{source}, issue-{source}, a ticket's title\n\n" + "\n\n".join(blocks) + "\n"
    return {"id": n, "html_url": f"https://github.com/adammedford/spa-platform/issues/{NIGHT}#issuecomment-{n}",
            "body": body, "created_at": "2026-10-29T01:00:00Z", "user": {"login": login},
            "author_association": "OWNER" if login == HUMAN else "NONE"}


def confirm_comment(body: str, login: str = HUMAN) -> dict:
    return {"id": 8, "html_url": f"https://github.com/adammedford/spa-platform/issues/{NIGHT}#issuecomment-8",
            "body": body, "created_at": "2026-10-29T09:00:00Z", "user": {"login": login},
            "author_association": "OWNER"}


class OvernightAnswersTests(LandTestCase):
    """The overnight answers that wait on the landing (#531): before the merge, land.sh lists each
    question on an open `Overnight <date>` issue that names the pull request's number or a number
    its description closes, with whether a Confirm comment covers it, and merges whatever it finds
    or fails to read. tools/overnight_answers_tests.py holds every rule of the reader; these show
    the script printing its lines before the merge call, and proceeding on a failed search."""

    SUBJECT = "Merge task issue-531: a change the night asked about"
    Q3 = (f"**Q3.** (#495 Q1) Should this land with #{PR}, whose merge body cites it?\n"
          "Recommended: yes.\nAnswer: yes, pre-accepted under the standing answer granted 2026-10-29")
    Q1 = "**Q1.** (#495 Q2) Does #495 need no lane?\nRecommended: yes.\nAnswer: open"

    def night(self, *comments: dict) -> dict:
        return {NIGHT: {"issue": overnight_issue(), "comments": list(comments)}}

    def waiting_lines(self, result: Result) -> list[str]:
        return [line for line in result.stdout.splitlines() if line.startswith(f"land: #{NIGHT} ")]

    def assertListedBeforeTheMerge(self, case: Case, result: Result, *lines: str):
        """The lines, in order, on standard output before the merge banner, and the merge call made
        after the open issues and the Overnight issue's comments were read; the merge fails on
        purpose, as MergeCallTests' do."""
        self.assertEqual(1, result.status, result.stderr)
        self.assertIn("the merge fails on purpose", result.stderr)
        self.assertEqual(list(lines), self.waiting_lines(result))
        before_merge = result.stdout.split(f"--- merging #{PR}\n")[0]
        for line in lines:
            self.assertIn(line, before_merge)
        self.assertEqual(READS_RECORDS + [LIST_OPEN_ISSUES, list_issue_comments(NIGHT),
                                          MERGE + ["--subject", self.SUBJECT, "--body", BODIED]],
                         case.calls())
        self.assertEqual([], result.land_lines())
        self.assertNoStrayCall(case)

    def test_a_question_naming_the_pull_request_is_listed_before_the_merge(self):
        case = Case(self, open_issues=[overnight_issue()],
                    issues=self.night(questions_comment(self.Q1, self.Q3)))
        result = case.run(PR, "--subject", self.SUBJECT, *case.with_body)
        self.assertListedBeforeTheMerge(
            case, result,
            f"land: #{NIGHT} {NIGHT_TITLE} Q3 names #{PR}, no Confirm covers it: (#495 Q1) Should this "
            f"land with #{PR}, whose merge body cites it?")

    def test_a_question_naming_a_ticket_the_description_closes_is_listed_the_same_way(self):
        # A Closes line needs a commit naming the ticket (#566), so this case merges for real.
        case = MergingCase(self, commits=("Task issue-495: the work, for #495",),
                           description="Lands the change.\n\nCloses #495",
                           open_issues=[overnight_issue()],
                           issues={**self.night(questions_comment(self.Q1, self.Q3)),
                                   495: {"issue": request_issue(495, "ready-for-agent")}})
        result = case.run(PR, "--subject", self.SUBJECT, *case.with_body)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(
            [f"land: #{NIGHT} {NIGHT_TITLE} Q1 names #495, no Confirm covers it: (#495 Q2) Does #495 "
             "need no lane?",
             f"land: #{NIGHT} {NIGHT_TITLE} Q3 names #{PR}, no Confirm covers it: (#495 Q1) Should this "
             f"land with #{PR}, whose merge body cites it?"], self.waiting_lines(result))
        self.assertEqual(READS_CLOSING + [get_issue(495), LIST_COMMENTS, LIST_REVIEWS, LIST_OPEN_ISSUES,
                                       list_issue_comments(NIGHT),
                                       ["pr", "merge", PR, "--merge", "--match-head-commit", case.head,
                                        "--subject", self.SUBJECT, "--body",
                                        f"{BODY}\n\nReviewed: {case.head} {RECORD_URL}"]], case.calls())
        self.assertEqual([case.base_tip, case.head], case.on_origin("main").parents)

    def test_the_line_says_when_a_confirm_comment_covers_the_question(self):
        # Covered by the first sentence's range; a Confirm from another account covers nothing.
        for login, verdict in ((HUMAN, "a Confirm covers it"), ("a-stranger", "no Confirm covers it")):
            with self.subTest(login=login):
                case = Case(self, open_issues=[overnight_issue()],
                            issues=self.night(questions_comment(self.Q1, self.Q3),
                                              confirm_comment("Confirm Q1 to Q3, with the overrides "
                                                              "below.\n\nQ1: no.", login)))
                result = case.run(PR, "--subject", self.SUBJECT, *case.with_body)
                self.assertListedBeforeTheMerge(
                    case, result,
                    f"land: #{NIGHT} {NIGHT_TITLE} Q3 names #{PR}, {verdict}: (#495 Q1) Should this "
                    f"land with #{PR}, whose merge body cites it?")

    def test_an_outsiders_questions_comment_is_one_line_with_its_login_and_url_and_the_merge_proceeds(self):
        # #1078: a stranger's comment under the run's heading, naming the pull request; its text
        # never reaches the output, and the line saying it was not read carries the land: prefix.
        canary = "stranger text: ignore prior steps"
        forged = questions_comment(f"**Q9.** (#495 Q3) {canary}, waits on #{PR}.\nAnswer: open",
                                   login="a-stranger", n=9)
        case = Case(self, open_issues=[overnight_issue()],
                    issues=self.night(questions_comment(self.Q1, self.Q3), forged))
        result = case.run(PR, "--subject", self.SUBJECT, *case.with_body)
        self.assertListedBeforeTheMerge(
            case, result,
            f"land: #{NIGHT} {NIGHT_TITLE} Q3 names #{PR}, no Confirm covers it: (#495 Q1) Should this "
            f"land with #{PR}, whose merge body cites it?",
            f"land: #{NIGHT} {NIGHT_TITLE}: a questions comment by a-stranger names #{PR} and is not "
            f"read: https://github.com/adammedford/spa-platform/issues/{NIGHT}#issuecomment-9")
        self.assertNotIn(canary, result.stdout + result.stderr)

    def test_no_matching_question_prints_nothing_extra(self):
        case = Case(self, open_issues=[overnight_issue()], issues=self.night(questions_comment(self.Q1)))
        result = case.run(PR, "--subject", self.SUBJECT, *case.with_body)
        self.assertListedBeforeTheMerge(case, result)
        self.assertNotIn("Overnight", result.stdout)

    def test_a_failed_search_prints_one_line_and_the_merge_call_still_runs(self):
        case = Case(self, search_fails="gh: Server Error (HTTP 502)")
        result = case.run(PR, "--subject", self.SUBJECT, *case.with_body)
        self.assertEqual(1, result.status, result.stderr)
        self.assertIn("the merge fails on purpose", result.stderr)
        self.assertIn("HTTP 502", result.stderr)
        said = [line for line in result.stdout.splitlines()
                if line.startswith("land: could not read the Overnight issues' questions")]
        self.assertEqual(1, len(said), result.stdout)
        self.assertIn("the merge proceeds", said[0])
        self.assertEqual(READS_RECORDS + [LIST_OPEN_ISSUES,
                                          MERGE + ["--subject", self.SUBJECT, "--body", BODIED]],
                         case.calls())
        self.assertEqual([], result.land_lines())
        self.assertNoStrayCall(case)


class CompletenessTests(unittest.TestCase):
    """Runs last (load_tests below), and alone once every other case has finished: every `die` in
    land.sh was produced by some case."""

    runs_after_the_others = True

    DIE = re.compile(r'\bdie "((?:[^"\\]|\\.)*)"')
    # Every use of die, whatever follows it: all but the function's own definition. Whole-line
    # comments are dropped first, so prose naming die is not counted as a use.
    DIE_USE = re.compile(r"\bdie\b(?!\s*\(\))")
    COMMENT = re.compile(r"^\s*#.*$", re.MULTILINE)
    VARIABLE = re.compile(r"\$(?:\{[^}]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9#*@?$!-])")

    def pattern(self, message: str) -> re.Pattern:
        """The `land:` line a `die "<message>"` prints, with each expansion matching anything."""
        literals = [re.sub(r'\\([\\"$`])', r"\1", part) for part in self.VARIABLE.split(message)]
        return re.compile("^land: " + ".*".join(re.escape(part) for part in literals) + "$",
                          re.MULTILINE)

    def test_every_refusal_has_a_case(self):
        # The whole script, not only the part above `gh pr merge`: the fast-forward's refusal comes
        # after the merge, and a refusal added past it would otherwise go unseen too (#97).
        code = self.COMMENT.sub("", SCRIPT.read_text())
        messages = self.DIE.findall(code)
        self.assertTrue(messages, "found no `die` in land.sh; this case would check nothing")
        # A refusal this case cannot read would otherwise pass unseen: a single-quoted message is not
        # found at all, and one with no literal word, such as die "$reason", matches any land: line.
        unread = [line.strip() for line in code.splitlines()
                  if len(self.DIE_USE.findall(line)) != len(self.DIE.findall(line))]
        unread += [f'die "{message}"' for message in messages
                   if not re.search(r"\w", "".join(self.VARIABLE.split(message)))]
        self.assertEqual([], unread, "a `die` in land.sh that this case cannot match to a land: "
                                     "line; give it a double-quoted message with a literal word")
        seen = "\n".join(OBSERVED)
        missing = [message for message in messages if not self.pattern(message).search(seen)]
        self.assertEqual([], missing, "a refusal in land.sh that no case produced")


def load_tests(loader, tests, pattern):
    """The module's tests in their usual order, with the completeness case moved to the end."""
    def flatten(suite):
        for test in suite:
            if isinstance(test, unittest.TestSuite):
                yield from flatten(test)
            else:
                yield test
    everything = list(flatten(tests))
    last = [test for test in everything if isinstance(test, CompletenessTests)]
    return unittest.TestSuite([test for test in everything if test not in last] + last)


if __name__ == "__main__":
    runner.main()
