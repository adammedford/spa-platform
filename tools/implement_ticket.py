#!/usr/bin/env python3
"""The deterministic half of the foreground implement harness (#1563). Owner: integrator.

A foreground session building one ticket runs these, from the main checkout, in this order:

    python3 -I tools/implement_ticket.py read <n> --wt <path> [--port <p>]
                                                                gate the ticket and record it
    python3 -I tools/implement_ticket.py launch <n> --seams <file>|implementer
                                                                check the confirmed seams
    python3 -I tools/implement_ticket.py start <n>              claim it and make its worktree
    python3 -I tools/implement_ticket.py check <n> [--port <p>] the full check, detached, judged
    python3 -I tools/implement_ticket.py prove <n>              re-run each saved mutation
    python3 -I tools/implement_ticket.py handover <n> [--findings <file>] [--push]
                                                                the matrix, the two bodies, the push
    python3 -I tools/implement_ticket.py release <n>            unclaim a run that failed

Each command writes its record as one JSON object to `.scratch/implement/log/<n>/<step>.json` in
the main checkout, prints that object on one line, and ends on a verdict line:
`implement-ticket: <step>: pass: ...` with exit 0, `implement-ticket: <step>: fail: ...` with exit 1,
or the same `fail:` with exit 2 when it could not judge: gh or git did not answer, a record it needs
is missing or unreadable, an argument is missing, or the check has no verdict yet. A later command
reads the earlier records and git itself, never what a caller says they held.

read fetches origin, reads the issue through gh and records it: its title, state, labels,
assignees and open blockers; the open acceptance boxes' texts in order, by tools/ticket_shape.py's
OPEN_BOX; the Touches paths, the owner, the task id and the slug, by tools/overnight_collect.py's
functions; the branch `task/<id>-<slug>`, the worktree path --wt names, the base (origin/main's
sha), whether the branch exists, locally or on origin, and the kinds (KINDS). It passes only when
every gate holds, and fails naming each that does not:
- open: the issue is open;
- ready-for-agent: it carries the label;
- no-open-blocker: no blocked-by edge to an open issue;
- ticket-shape: tools/ticket_shape.py's judge() finds no failure;
- unclaimed: it has no assignee, or its task branch already exists (a run to continue);
- boxes: the open boxes OPEN_BOX reads are as many as overnight_collect.py's open_boxes() counts,
  so no box is built that the overnight run would not see, or the reverse.

A passing read's record ends on the first launch of .claude/workflows/implement-ticket.js (#1565):
`"launch": {"scriptPath": <the script in this checkout>, "args": {"repo", "issue", "wt", "port"}}`,
port being --port, default DEFAULT_PORT. That launch runs the Plan agent alone and returns proposed
seams. A refused read has no launch.

launch checks the seams Adam confirmed against read's record and, when they hold, ends its record on
the second launch: the first's args with "seams" added, the file's JSON unchanged. --seams is a JSON
file `{"seams": [{"name", "interface", "boxes"}], "noTest": [{"box", "why"}]}`, where a box is the
1-based index of an open box in read's record ("boxes"), or the one word `implementer`, which lets
the build agent choose and list its own seams. It fails naming each box that is in no seam and not in
noTest, each box in two seams (or a seam and noTest), each index the ticket has no box for, each
field missing or of the wrong kind, and a field the file should not have; and it fails when read did
not pass. --port, read's and check's alone, is an integer from 1024 to 65535, the range the script
takes, so the tool never prints a launch the script refuses.

start reads the issue again and applies the same gates to what it finds now, so a ticket
relabelled or claimed since read is refused before anything is written. It is refused, too, when
the open boxes it reads are not read's, in the same order: the confirmed seams number read's boxes. With no task branch it
assigns the issue (`gh issue edit --add-assignee @me`) and adds the worktree on a new branch at
read's base, undoing the assignment when the worktree cannot be added. With a branch it adds the
worktree on it, or reuses the one that has it checked out, and assigns nobody anew. Its state is
`new`, `continued`, or `finished` when check.json records a pass on the branch's head; it records
the fork point (`git merge-base` of the branch and origin/main) and the head.

check runs `tools/check.sh --full --base <fork> --port <p>` in the worktree, detached, by the
recipe in .claude/workflows/overnight.js's GATE: SIGINT reset to its default before bash starts
(#1532), stdout and stderr to one log, check.log, whose first line is `HEAD=<sha>`, and the pid in
check.pid beside it. One check runs per issue: the pid file is claimed with O_EXCL under a lock on
check.lock as `claim <the tool's pid>`, and the check itself, under the same lock, replaces the
claim with its own pid before it execs bash, so a tool killed once the check is launched leaves the
file naming the check (#1564); a check that finds its starter's claim already cleared exits unrun.
A call that finds a check running, or a claim being started, waits on it rather than starting a
second; one running for an earlier head is waited out, and then this head's starts. A pid file
naming a pid that is gone is stale and removed, and so is a claim once its writer is gone and
EMPTY_CLAIM seconds have passed; a pid file whose text is not a pid as str() writes it (`0123`)
is removed as no pid. A launch that ends without naming itself fails. Every call returns within
WAIT_BOUND seconds: its wait for a verdict ends JUDGING_RESERVE seconds before that, with state
`running` when there is no verdict yet, and every git, gh and helper it runs is given only the time
left, so one that hangs ends the call unjudged (exit 2), never passed. IMPLEMENT_TICKET_WAIT and
IMPLEMENT_TICKET_RESERVE may shorten the two, never lengthen them. A log for the worktree's head that already has a verdict is
judged without a new run. The verdict passes only when the log's last line starts `check: pass:`,
its `HEAD=` equals the worktree's HEAD, the worktree has no uncommitted or untracked change, and
`.github/path-ownership.py <fork> <head>`, the main checkout's copy, names the ticket's owner and
no other, so a branch that edits A-05 does not judge itself. The record lists
the changed files outside the Touches paths without failing on them, and on a red check carries what
`tools/test_reach.py` prints for the log.

prove re-runs every mutation the build claims (#1566; "claims are re-run, not read", #202). A mutation
is a patch made with `git diff` in the worktree, `mutations/<k>.patch` in the issue's log directory,
beside `mutations/<k>.json`, the sidecar `{"box": <1-based open box>, "project": <path in the
worktree>}`. prove refuses, with state `refused`, exit 1 and nothing run, unless check.json exists
and records a pass on the worktree's HEAD. A docs-only ticket (read's kinds are docs alone) then passes with nothing to
prove. Otherwise every mutation is read first, and the step fails (state `fail`) naming each whose
patch or sidecar is missing or unreadable, whose box is not an open box, or whose project is outside
the worktree, absent from it, or of no single kind with a command in KINDS (kinds_of names its
kinds). In a throwaway worktree at HEAD, under TMPDIR, it runs each named project once by its kind's
command as a baseline, then for each patch, in name order, applies it, runs its project and restores
the tree. A patch's result is `proved` when a test failed (FAILED_A_TEST reads that from the run's
exit and output, by its kind), `did-not-fail` when the run exits 0, `did-not-run` when it exits
non-zero with no test failed, as a patch that breaks the build or the companion's syntax does, so no
assertion was shown able to fail, `did-not-apply` when `git apply` refuses it, and `baseline-red`
when its project's baseline failed. A box's state is `no-test` when it has no patch and launch's
confirmed noTest lists it, `unproved` when it has no patch otherwise (under seams `implementer` no
noTest is confirmed), the first of did-not-fail, did-not-run, did-not-apply and baseline-red among
its patches' results, or `proved`. The state is
`proved` (exit 0) when every box is proved or no-test, and `gaps` (exit 1) naming each box that is
not. A project run is given the time left before the call's wait ends (the reserve after it is for
restoring the tree and writing the record), in a session of its own, and one that does not end in
it is killed. prove resumes across calls (#1614): the record a call writes when it ends holds each
baseline and each patch result it finished or reused, each with the test command it was run by and
a patch's with the sha256 of its bytes and the judge, the sha256 of its kind's FAILED_A_TEST entry
as this file's source spells it. A call reuses what the last prove record holds for the same head: a
baseline only while its kind and command are unchanged, and a patch's result only while its digest,
project, kind, command and judge are unchanged and its project's baseline is reused with it, so a
main checkout updated to a trunk that changed the tool's judge judges again (#1660); a row that
records no command or judge is not reused. It runs only the rest. A call whose deadline kills a
run after it finished another records what it finished, with state `running`, the patches still to run as `remaining`, and exit 2, its `fail:` line
naming how many remain. A call whose first run is killed gave that run the whole bound, so no call
fits it: the state is `too-long` (exit 1), and `tooLong` names the project, the patch (null for a
baseline) and the seconds it was given. Any other failure to judge records what was finished, with
state `unjudged`. The throwaway worktree is removed whatever happens, with CLEANUP seconds of its own
past the call's deadline.

handover (#1567) builds what goes to the remote from the records, and nothing unverified goes. It
refuses, with state `refused`, exit 1 and nothing written, unless check.json records a pass on the
worktree's HEAD, prove.json records a run on that HEAD (state proved, gaps, or fail on unreadable
mutations, which the script's repair is handed), and the worktree has no uncommitted or untracked
change. It then reads, before it writes anything: the findings file --findings names, the script's
outstanding findings as {"outstanding": [{"axis", "title", "where", ...}]}, exit 2 when it is
unreadable or misshapen; and the merge subject's head, from `tools/landing_subjects.py --subject-for
<id> --ticket <n>`, the main checkout's copy, followed by the ticket's title, or why it gave none. It
writes three files to handover/ in the issue's log directory and records their paths: matrix.md, the
coverage matrix, one row per open box of read's record in its order, with the seam launch's
confirmed seams give it (or "the implementer's own" under seams `implementer`), the test projects its
saved patches name, and prove's state for it, `n/a` for a box noTest holds; description.md, the pull
request's description, `Closes #<n>`, the matrix and an `Outstanding:` line per finding; and
answer.md, the `## Answer` comment, the branch's commits since the fork, the seams and who chose them,
the check's last line, the matrix and the same `Outstanding:` lines. With no --findings both bodies
say "Outstanding: none recorded"; with an empty list, "Outstanding: none". Only those lines carry
an agent's word: the matrix's tests are the projects prove ran, and what was built is git's log.

Without --push it writes nothing else and records the three commands a person would run, state
`written`. --push is the only way anything leaves the machine: `git push -u origin <branch>` from
the worktree, then `gh pr create --head <branch> --base main --title <the ticket's title>
--body-file <description>`, then `gh issue comment <n> --body-file <answer>`, in that order, stopping
at the first that fails (state `fail`, exit 1), and recording what each returned in writes. Each is
skipped as `found` when it was already made: the push when origin's branch is at HEAD, the request
when gh lists an open one from this repository's branch, not a fork's of the same name, and the
Answer when an earlier --push posted one for this HEAD. What the writes made is kept in pushed.json
beside the records, which a refused or unjudged run does not overwrite. The record ends on steps,
what remains: the handover --push command until the request exists; the review-queue launch, from a
fresh top-level session Adam starts, with the request's number in prs; and `land <number>` with the
merge subject. handover never merges, runs tools/land.sh or writes a review record (ADR-0021,
ADR-0022).

release removes the assignee, reads the assignees again, and records who still holds the issue,
with the branch and worktree it left in place: it says the issue is unassigned only when nobody
does, and names whoever still does (another login, which start may have continued under) without
failing, since its own removal went through.
"""
from __future__ import annotations

import argparse
import ast
import contextlib
import copy
import fcntl
import fnmatch
import hashlib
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
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
LOG_ROOT = ROOT / ".scratch" / "implement" / "log"
FIELDS = "number,title,state,body,labels,assignees,blockedBy,subIssuesSummary,url,author"
READY = "ready-for-agent"
DEFAULT_PORT = 5180
SCRIPT_PATH = ".claude/workflows/implement-ticket.js"
# How many open pull requests the listing for a branch asks for. gh stops at 30 when it is not told,
# and a listing that comes back this long may be cut short.
REQUEST_LIMIT = 1000
# The Bash tool's limit is 600 s. A call returns within WAIT_BOUND, so its wait ends JUDGING_RESERVE
# earlier, leaving room for A-05 and test_reach.py after it; run() gives every command only the time
# left before the call's deadline, so the reserve holds (#1569's review).
WAIT_BOUND = 540.0
JUDGING_RESERVE = 30.0
POLL = 0.2

# The kinds of change a Touches path is, in this order, and the test command each runs for a named
# project ("{project}"): #1564 asks for the table whole, the commands included, so that the
# mutation proof #1566 adds reads them here. A path may be of several kinds and of none. dotnet,
# terraform and workflow are the halves .github/touches.sh answers for, read from it so the two
# never disagree; script and docs are this table's own.
KINDS = (
    ("dotnet", ("dotnet", "test", "--project", "{project}")),
    ("terraform", ("terraform", "-chdir={project}", "test")),
    ("script", ("python3", "-I", "{project}")),
    ("workflow", ("node", "{project}")),
    ("docs", None),
)
HALVES = {"dotnet": "build", "terraform": "terraform", "workflow": "workflows"}
SCRIPT = re.compile(r"^(tools|\.github)/(?!.*\.(cs|csproj|props|targets|tf|json|md)$)")
DOCS = re.compile(r"(^docs/|\.md$)")

A05_WHOLE = re.compile(r"^A-05: \d+ file\(s\), all owned by (?P<owner>\S+)\.$", re.MULTILINE)
A05_COMMIT = re.compile(r"^  [0-9a-f]{9}  (?P<owner>\S+) ", re.MULTILINE)
PASS_LINE, FAIL_LINE = "check: pass:", "check: fail:"


class Unjudged(Exception):
    """Nothing could be judged: exit 2."""


class Failed(Exception):
    """Judged, and a gate or a step failed: exit 1."""


class OutOfTime(Unjudged):
    """A project run did not end in the time it was given (#1614): prove records what it finished
    and says what remains, rather than dropping it."""

    def __init__(self, message: str, given: float):
        super().__init__(message)
        self.given = given


def test_command(kind: str, project: str) -> list[str] | None:
    """The command that runs a named project's tests, by its kind, or None for docs."""
    command = dict(KINDS)[kind]
    return None if command is None else [part.replace("{project}", project) for part in command]


# --- the world: git, gh and the records -----------------------------------------------------------

# When the call must have returned, by time.monotonic(): main() sets it from bound() and reserve().
DEADLINE = float("inf")


def run(args: list[str], cwd: pathlib.Path = ROOT, stdin: str | None = None,
        check: bool = True) -> subprocess.CompletedProcess:
    """args run to its end, given only the time left before DEADLINE: one that does not end in it
    is killed and nothing is judged."""
    left = DEADLINE - time.monotonic()
    if left <= 0:
        raise Unjudged(f"{' '.join(args[:4])} was not run: the call's time bound has passed")
    try:
        done = subprocess.run(args, cwd=cwd, capture_output=True, text=True, input=stdin,
                              check=False, timeout=left)
    except subprocess.TimeoutExpired as error:
        raise Unjudged(f"{' '.join(args[:4])} did not end within the call's time bound "
                       f"({left:.1f} s were left), so it was killed") from error
    except OSError as error:
        raise Unjudged(f"{args[0]} could not run: {error}") from error
    if check and done.returncode != 0:
        raise Unjudged(f"{' '.join(args[:4])} exited {done.returncode}: "
                       f"{(done.stderr or done.stdout).strip()[:300]}")
    return done


def git(*args: str, cwd: pathlib.Path = ROOT) -> str:
    return run(["git", *args], cwd=cwd).stdout.strip()


def gh(*args: str) -> str:
    return run(["gh", *args]).stdout


def load(name: str, path: pathlib.Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def collect():
    if not hasattr(collect, "module"):
        collect.module = load("overnight_collect", ROOT / "tools" / "overnight_collect.py")
    return collect.module


def record_path(number: int, step: str) -> pathlib.Path:
    return LOG_ROOT / str(number) / f"{step}.json"


def write_json(path: pathlib.Path, value: dict) -> None:
    """value as one JSON line at path, written beside it and renamed, so no reader sees half."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(value) + "\n")
    temporary.replace(path)


def write_record(number: int, step: str, record: dict) -> None:
    write_json(record_path(number, step), record)


def read_record(number: int, step: str) -> dict:
    path = record_path(number, step)
    try:
        record = json.loads(path.read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise Unjudged(f"the {step} record {path} is missing or unreadable: {error}") from error
    if not isinstance(record, dict) or record.get("issue") != number:
        raise Unjudged(f"the {step} record {path} is not #{number}'s")
    return record


# --- read's judgement ------------------------------------------------------------------------------

def fetch_issue(number: int) -> dict:
    try:
        raw = json.loads(gh("issue", "view", str(number), "--json", FIELDS))
    except json.JSONDecodeError as error:
        raise Unjudged(f"gh gave #{number} in no JSON: {error}") from error
    if not isinstance(raw, dict):
        raise Unjudged(f"gh gave #{number} as something other than an issue")
    return raw


def branch_refs() -> list[str]:
    out = git("for-each-ref", "--format=%(refname)", "refs/heads/task/",
              "refs/remotes/origin/task/")
    names = []
    for ref in out.split():
        for prefix in ("refs/heads/", "refs/remotes/origin/"):
            if ref.startswith(prefix):
                names.append(ref[len(prefix):])
    return names


def kinds_of(paths: list[str]) -> list[str]:
    found = set()
    for path in paths:
        for kind, half in HALVES.items():
            # touches.sh exits 0 when the half is touched and 1 when not; anything else is no answer.
            done = run(["bash", str(ROOT / ".github" / "touches.sh"), half], stdin=path + "\n",
                       check=False)
            if done.returncode not in (0, 1):
                raise Unjudged(f".github/touches.sh {half} exited {done.returncode} on {path}")
            if done.returncode == 0:
                found.add(kind)
        if SCRIPT.match(path):
            found.add("script")
        if DOCS.search(path):
            found.add("docs")
    return [kind for kind, _ in KINDS if kind in found]


def judged(raw: dict, worktree: str) -> dict:
    """The record of the issue as gh gave it, with every gate judged."""
    c = collect()
    shape = c.ticket_shape()
    try:
        labels = [label["name"] for label in raw["labels"]]
        issue = c.issues_of({READY: [raw]})[0]
        assignees = [entry["login"] for entry in raw["assignees"]]
        state = raw["state"]
    except (KeyError, TypeError, ValueError) as error:
        raise Unjudged(f"gh gave #{raw.get('number')} with no readable {error}") from error

    rules = c.ownership_rules()
    tid = c.ticket_id(issue)
    owner, _ = c.owner_of(issue, tid, rules)
    touches = c.touches_of(issue, rules) or []
    slug = c.slug_of(issue.title, tid)
    branch = f"task/{tid}-{slug}"
    existing = sorted(set(branch_refs()))
    if branch not in existing:
        # A title edited since the branch was made changes the slug, not the claim (#187's rule:
        # a `task/<id>-` branch claims the ticket).
        claimed = [name for name in existing if name.startswith(f"task/{tid}-")]
        if len(claimed) == 1:
            branch = claimed[0]
    branch_exists = branch in existing

    boxes = [found.group("text").strip() for found in shape.OPEN_BOX.finditer(issue.body)]
    counted = c.open_boxes(issue.body)
    try:
        shaped = shape.issue_of(raw)
        failures = shape.judge(shaped, rules, shape.states_of(shaped))
    except (Exception, SystemExit) as error:
        raise Unjudged(f"the ticket-shape check could not judge #{issue.number}: "
                       f"{type(error).__name__}: {error}") from error

    others = sorted(set(existing) - {branch})
    clashing = [name for name in others if name.startswith(f"task/{tid}-")]
    gates = [
        {"gate": "open", "ok": state == "OPEN", "detail": f"the issue is {state}"},
        {"gate": "ready-for-agent", "ok": READY in labels,
         "detail": f"its labels are {', '.join(labels) or 'none'}"},
        {"gate": "no-open-blocker", "ok": not issue.blockers,
         "detail": "open blockers: " + (", ".join(f"#{n}" for n in issue.blockers) or "none")},
        {"gate": "ticket-shape", "ok": not failures,
         "detail": "; ".join(f"{f.rule}: {f.detail}" for f in failures) or "the shape holds"},
        {"gate": "unclaimed", "ok": (not assignees or branch_exists) and not clashing,
         "detail": (f"task branches {', '.join(clashing)} claim it" if clashing else
                    f"assigned to {', '.join(assignees)} with no branch {branch}"
                    if assignees and not branch_exists else
                    f"assignees: {', '.join(assignees) or 'none'}; branch {branch} "
                    f"{'exists' if branch_exists else 'is new'}")},
        {"gate": "boxes", "ok": len(boxes) == counted,
         "detail": f"{len(boxes)} open box text(s) read, and overnight_collect.py counts "
                   f"{counted}"},
    ]
    return {
        "issue": issue.number, "title": issue.title, "state": state, "labels": labels,
        "assignees": assignees, "blockers": list(issue.blockers), "boxes": boxes,
        "touches": touches, "owner": owner, "id": tid, "slug": slug, "branch": branch,
        "worktree": worktree, "branchExists": branch_exists,
        "kinds": kinds_of(touches), "gates": gates,
    }


def gate_verdict(record: dict, step: str) -> tuple[int, str]:
    failed = [entry for entry in record["gates"] if not entry["ok"]]
    if failed:
        return 1, (f"#{record['issue']} fails the gate(s) "
                   + "; ".join(f"{entry['gate']} ({entry['detail']})" for entry in failed))
    return 0, f"#{record['issue']} passes every gate{'' if step == 'read' else ' now'}"


def fetch() -> str:
    git("fetch", "-q", "origin")
    return git("rev-parse", "origin/main")


def first_launch(record: dict, port: int) -> dict:
    return {"scriptPath": str(ROOT / SCRIPT_PATH),
            "args": {"repo": str(ROOT), "issue": record["issue"], "wt": record["worktree"],
                     "port": port}}


def do_read(number: int, args) -> tuple[int, dict, str]:
    if not args.wt:
        raise Unjudged("read needs --wt <path>, the worktree to build in")
    base = fetch()
    record = judged(fetch_issue(number), str(pathlib.Path(args.wt).resolve()))
    record["base"] = base
    record["port"] = args.port or DEFAULT_PORT
    code, why = gate_verdict(record, "read")
    if code == 0:
        record["launch"] = first_launch(record, record["port"])
    return code, record, why


# --- launch ----------------------------------------------------------------------------------------

def seam_problems(seams, boxes: list[str]) -> list[str]:
    """What is wrong with the confirmed seams against the open boxes, each named; [] when every
    open box is in exactly one seam or in noTest."""
    if seams == "implementer":
        return []
    if not isinstance(seams, dict) or not isinstance(seams.get("seams"), list):
        return ['the seams file holds neither {"seams": [...], "noTest": [...]} nor the word '
                '"implementer"']
    unknown = sorted(set(seams) - {"seams", "noTest"})
    if unknown:
        return [f"{', '.join(unknown)}: not a field; a seams file has seams and noTest"]
    no_test = seams.get("noTest", [])
    if not isinstance(no_test, list):
        return ["noTest is not a list"]
    problems, holders = [], {}

    def index(value, where: str) -> int | None:
        if isinstance(value, bool) or not isinstance(value, int):
            problems.append(f"{where}: a box is a 1-based integer index, not {value!r}")
            return None
        if not 1 <= value <= len(boxes):
            problems.append(f"{where}: box {value} is not one of the ticket's {len(boxes)} open "
                            "box(es)")
            return None
        return value

    for at, seam in enumerate(seams["seams"], 1):
        if not isinstance(seam, dict):
            problems.append(f"seam {at} is not an object")
            continue
        name = seam.get("name") if isinstance(seam.get("name"), str) else f"seam {at}"
        for field in ("name", "interface"):
            if not (isinstance(seam.get(field), str) and seam[field].strip()):
                problems.append(f"{name}: {field} is missing or empty")
        if not (isinstance(seam.get("boxes"), list) and seam["boxes"]):
            problems.append(f"{name}: boxes is missing or empty")
            continue
        for value in seam["boxes"]:
            box = index(value, f"{name}'s boxes")
            if box is not None:
                holders.setdefault(box, []).append(name)
    for at, entry in enumerate(no_test, 1):
        if not isinstance(entry, dict):
            problems.append(f"noTest entry {at} is not an object")
            continue
        if not (isinstance(entry.get("why"), str) and entry["why"].strip()):
            problems.append(f"noTest entry {at}: why is missing or empty")
        box = index(entry.get("box"), f"noTest entry {at}")
        if box is not None:
            holders.setdefault(box, []).append("noTest")
    for box, text in enumerate(boxes, 1):
        held = holders.get(box, [])
        if not held:
            problems.append(f"box {box} ({text!r}) is in no seam and not in noTest")
        elif len(held) > 1:
            problems.append(f"box {box} is in {' and '.join(held)}; a box belongs to one")
    return problems


def do_launch(number: int, args) -> tuple[int, dict, str]:
    ticket = read_record(number, "read")
    if not args.seams:
        raise Unjudged("launch needs --seams <file>, the confirmed seams, or --seams implementer")
    if args.seams == "implementer":
        seams = "implementer"
    else:
        try:
            seams = json.loads(pathlib.Path(args.seams).read_text())
        except (OSError, json.JSONDecodeError) as error:
            raise Unjudged(f"the seams file {args.seams} is missing or unreadable: {error}") \
                from error
    record = {"issue": number, "seamsFile": args.seams, "seams": seams,
              "boxes": ticket.get("boxes", [])}
    if ticket.get("verdict") != "pass" or "launch" not in ticket:
        return 1, record, "read did not pass, so there is nothing to launch: run read again"
    problems = seam_problems(seams, ticket["boxes"])
    if problems:
        return 1, record, "; ".join(problems)
    second = copy.deepcopy(ticket["launch"])
    second["args"]["seams"] = seams
    record["launch"] = second
    held = ("the implementer's own" if seams == "implementer" else
            f"{len(seams['seams'])} seam(s) and {len(seams.get('noTest', []))} box(es) with no "
            "test")
    return 0, record, f"#{number}'s {len(ticket['boxes'])} open box(es) are covered: {held}"


# --- start -----------------------------------------------------------------------------------------

def worktrees() -> dict[str, str]:
    """Each worktree's path by the branch it has checked out."""
    found, path = {}, None
    for line in git("worktree", "list", "--porcelain").splitlines():
        if line.startswith("worktree "):
            path = line[len("worktree "):]
        elif line.startswith("branch refs/heads/") and path:
            found[line[len("branch refs/heads/"):]] = path
    return found


def passed_on(number: int, head: str) -> bool:
    try:
        record = read_record(number, "check")
    except Unjudged:
        return False
    return record.get("state") == "pass" and record.get("head") == head


def do_start(number: int, args) -> tuple[int, dict, str]:
    earlier = read_record(number, "read")
    fetch()
    record = judged(fetch_issue(number), earlier["worktree"])
    record["base"] = earlier["base"]
    code, why = gate_verdict(record, "start")
    if code:
        record["state"] = "refused"
        return code, record, why
    if record["boxes"] != earlier.get("boxes"):
        # The confirmed seams number read's boxes, and the build is handed these: when the two lists
        # differ, a seam's box number may point at another box (#1594's review).
        record["state"] = "refused"
        return 1, record, (f"#{number}'s open boxes are not the ones read recorded, so the seams "
                           "confirmed against them may name other boxes: run read and launch again")
    branch, wt = record["branch"], pathlib.Path(record["worktree"])
    local = run(["git", "rev-parse", "--verify", "-q", f"refs/heads/{branch}"],
                check=False).returncode == 0
    if record["branchExists"]:
        held = worktrees().get(branch)
        if held:
            wt = pathlib.Path(held)
        elif wt.exists():
            raise Failed(f"{wt} exists and does not have {branch} checked out")
        elif local:
            git("worktree", "add", "-q", str(wt), branch)
        else:
            git("worktree", "add", "-q", "--track", "-b", branch, str(wt), f"origin/{branch}")
        head = git("rev-parse", "HEAD", cwd=wt)
        record["state"] = "finished" if passed_on(number, head) else "continued"
    else:
        if wt.exists() and any(wt.iterdir()):
            raise Failed(f"{wt} exists and is not empty, so no worktree is added there")
        gh("issue", "edit", str(number), "--add-assignee", "@me")
        added = run(["git", "worktree", "add", "-q", "--no-track", "-b", branch, str(wt),
                     record["base"]], check=False)
        if added.returncode != 0:
            cause = f"git worktree add failed: {added.stderr.strip()[:300]}"
            try:
                gh("issue", "edit", str(number), "--remove-assignee", "@me")
            except Unjudged as undo:
                raise Unjudged(f"{cause}; and the assignment could not be undone, so #{number} "
                               f"is still assigned: {undo}") from undo
            raise Failed(f"{cause}; the assignment was undone")
        head = git("rev-parse", "HEAD", cwd=wt)
        record["state"] = "new"
    record["worktree"] = str(wt)
    record["head"] = head
    record["fork"] = git("merge-base", head, "origin/main")
    return 0, record, f"#{number} is {record['state']} on {branch} at {head[:12]} in {wt}"


# --- check -----------------------------------------------------------------------------------------

def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def log_state(log: pathlib.Path) -> tuple[str | None, str | None]:
    """The log's HEAD= sha and its verdict line, each None when absent."""
    try:
        lines = log.read_text(errors="replace").splitlines()
    except OSError:
        return None, None
    logged = lines[0][len("HEAD="):] if lines and lines[0].startswith("HEAD=") else None
    last = next((line for line in reversed(lines) if line.strip()), "")
    verdict = last if last.startswith((PASS_LINE, FAIL_LINE)) else None
    return logged, verdict


def last_lines(log: pathlib.Path, count: int = 25) -> list[str]:
    try:
        return log.read_text(errors="replace").splitlines()[-count:]
    except OSError:
        return []


def shortened(name: str, longest: float) -> float:
    """The environment's value of name in seconds when it is shorter than longest, which the
    companion uses, never longer."""
    try:
        return min(longest, max(0.0, float(os.environ.get(name, longest))))
    except ValueError:
        return longest


def bound() -> float:
    """How long a call waits for a verdict."""
    return shortened("IMPLEMENT_TICKET_WAIT", WAIT_BOUND - JUDGING_RESERVE)


def reserve() -> float:
    """How long a call has, after its wait, to judge what it waited for."""
    return shortened("IMPLEMENT_TICKET_RESERVE", JUDGING_RESERVE)


# The check's first act, run as `python3 -I -c LAUNCHER <pid file> <lock> <claim> <command...>`
# (#1564): SIGINT back to its default (#1532), then, under the lock every call's look at the pid
# file takes, its own pid in place of the claim, written to a side file and renamed so no reader
# sees half of it, then exec, which keeps that pid. It names itself only while the file still holds
# the claim of the call that started it: a call that has since cleared that claim as stale may have
# started a check of its own, so this one exits 3 without running. The lock's file is closed before
# the exec, so the check holds no lock while it runs.
LAUNCHER = """\
import fcntl, os, signal, sys
signal.signal(signal.SIGINT, signal.SIG_DFL)
pid_file, lock, claim, command = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:]
with open(lock, "a") as held:
    fcntl.flock(held, fcntl.LOCK_EX)
    try:
        with open(pid_file) as current:
            mine = current.read().strip() == claim
    except FileNotFoundError:
        mine = False
    if not mine:
        sys.exit(3)
    named = pid_file + ".named"
    with open(named, "w") as handle:
        handle.write(f"{os.getpid()}\\n")
    os.replace(named, pid_file)
os.execvp(command[0], command)
"""


def launch(wt: pathlib.Path, fork: str, port: int, log: pathlib.Path,
           pid_file: pathlib.Path, lock: pathlib.Path) -> subprocess.Popen | None:
    """Start the check detached, as GATE does, once the pid file is ours; None when another call
    holds it. The claim reads claim_for(this process) until the check replaces it with its own pid
    by LAUNCHER: the tool never writes the check's pid, so a tool killed after Popen still leaves
    the file naming the check (#1564). A launch that fails removes its claim."""
    try:
        claim = os.open(pid_file, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    except FileExistsError:
        return None
    try:
        os.write(claim, f"{claim_for(os.getpid())}\n".encode())
        log.unlink(missing_ok=True)
        script = ('{ echo "HEAD=$(git -C "$1" rev-parse HEAD)"; '
                  'tools/check.sh --full --base "$2" --port "$3"; } > "$4" 2>&1')
        process = subprocess.Popen(
            [sys.executable, "-I", "-c", LAUNCHER, str(pid_file), str(lock),
             claim_for(os.getpid()),
             "bash", "-c", script, "bash", str(wt), fork, str(port), str(log)],
            cwd=wt, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, start_new_session=True)
    except BaseException:
        pid_file.unlink(missing_ok=True)
        raise
    finally:
        os.close(claim)
    return process


# A pid file left empty, or holding a claim whose writer is gone, this long is a claim whose check
# never named itself; one younger is read as CLAIMING, a check being started. A claim whose writer
# lives is CLAIMING at any age: that call is starting a check, or watching one it started (#1564).
EMPTY_CLAIM = 10.0
CLAIMING = -1
CLAIM_PREFIX = "claim "


def claim_for(pid: int) -> str:
    """The pid file's text while the call with this pid starts a check, before the check names
    itself."""
    return f"{CLAIM_PREFIX}{pid}"


def as_pid(text: str) -> int:
    """The pid text names, or 0 when it names none. Only the form str() writes is a pid: `0123` or
    a non-ASCII digit, which int() reads, would make the pid and the text drop_claim compares
    disagree, and the file would never be dropped (#1569's review)."""
    return int(text) if text.isascii() and text.isdigit() and str(int(text)) == text else 0


def claim_writer(text: str) -> int | None:
    """The pid of the call whose claim text is, or None when text is no claim; 0 for a claim that
    names no pid."""
    if not text.startswith(CLAIM_PREFIX):
        return None
    return as_pid(text[len(CLAIM_PREFIX):])


@contextlib.contextmanager
def locked(path: pathlib.Path):
    """An exclusive lock on path, held for the block."""
    with open(path, "a", encoding="utf-8") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def running_pid(pid_file: pathlib.Path) -> int | None:
    """The pid the issue's pid file names; CLAIMING for a file still empty within EMPTY_CLAIM, or a
    claim whose writer lives or that is younger than EMPTY_CLAIM; or None when there is none,
    removing a file that is no pid, or an empty file or claim past EMPTY_CLAIM whose writer is gone.
    Whether the pid still runs is live()'s to say, or the Popen's for this call's own check."""
    try:
        text = pid_file.read_text().strip()
        age = time.time() - pid_file.stat().st_mtime
    except FileNotFoundError:
        return None
    writer = claim_writer(text)
    if writer is not None:
        if age < EMPTY_CLAIM or (writer > 0 and alive(writer)):
            return CLAIMING
        drop_claim(pid_file, text)
        return None
    if not text and age < EMPTY_CLAIM:
        return CLAIMING
    pid = as_pid(text)
    if pid > 0:
        return pid
    drop_claim(pid_file, text)
    return None


def live(pid: int) -> bool:
    """Whether a check another call started still runs: a claim being written, or a pid alive."""
    return pid == CLAIMING or alive(pid)


def claim_text(pid_file: pathlib.Path) -> str | None:
    """The pid file's text, or None when there is no file: no call holds the issue."""
    try:
        return pid_file.read_text().strip()
    except FileNotFoundError:
        return None


def drop_claim(pid_file: pathlib.Path, text: str) -> None:
    """Remove the pid file only while it still holds text, so another call's fresh claim stays."""
    try:
        if pid_file.read_text().strip() == text:
            pid_file.unlink()
    except FileNotFoundError:
        pass


def dirty(wt: pathlib.Path) -> list[str]:
    return [line for line in git("status", "--porcelain", "--untracked-files=all",
                                 cwd=wt).splitlines() if line]


def covered(path: str, touches: list[str]) -> bool:
    for entry in touches:
        entry = entry.strip("/")
        if path == entry or path.startswith(entry + "/") or fnmatch.fnmatch(path, entry):
            return True
    return False


def ownership(fork: str, head: str, owner: str) -> dict:
    """A-05 on the fork and head by sha, run by the main checkout's copy in the main checkout, which
    shares the worktree's objects: the branch under judgement never judges itself."""
    done = run([sys.executable, "-I", str(ROOT / ".github" / "path-ownership.py"), fork, head],
               check=False)
    output = done.stdout.strip()
    named = [found.group("owner") for found in A05_WHOLE.finditer(output)]
    named += [found.group("owner") for found in A05_COMMIT.finditer(output)]
    named = list(dict.fromkeys(named))
    ok = done.returncode == 0 and named == [owner]
    return {"ok": ok, "exit": done.returncode, "named": named, "output": output[-2000:]}


def do_check(number: int, args) -> tuple[int, dict, str]:
    ticket = read_record(number, "read")
    begun = read_record(number, "start")
    if begun.get("state") not in ("new", "continued", "finished"):
        raise Unjudged(f"the start record made no worktree: its state is {begun.get('state')}")
    wt = pathlib.Path(begun["worktree"])
    if not wt.is_dir():
        raise Unjudged(f"the worktree {wt} that start made is gone")
    port = args.port or DEFAULT_PORT
    directory = LOG_ROOT / str(number)
    directory.mkdir(parents=True, exist_ok=True)
    log, pid_file = directory / "check.log", directory / "check.pid"
    # The wait ends reserve() before the call's deadline, so the judging after it has that long.
    wait_until = DEADLINE - reserve()
    head = git("rev-parse", "HEAD", cwd=wt)
    fork = git("merge-base", head, "origin/main", cwd=wt)
    record = {"issue": number, "worktree": str(wt), "head": head, "fork": fork, "port": port,
              "log": str(log), "started": False}

    # Every look at the pid file and the log, and every claim or drop of it, happens under one
    # lock, which LAUNCHER also takes to name the check, so two calls never both read a claim as
    # stale and both start a check, and no call clears a claim while its check names itself.
    lock = directory / "check.lock"
    changes = dirty(wt)
    with locked(lock):
        claimed = running_pid(pid_file)
    if changes and (claimed is None or not live(claimed)):
        record.update(state="fail", clean=False, uncommitted=changes)
        return 1, record, (f"the worktree has {len(changes)} uncommitted change(s), so no check "
                           "is started: commit them first")

    process = None
    while True:
        with locked(lock):
            pid = running_pid(pid_file)
            logged, verdict = log_state(log)
            current = git("rev-parse", "HEAD", cwd=wt)
            if pid is None:
                # head is the head this call began on, current the worktree's now: a log of either
                # is judged, and the judgement below fails one that is not current's.
                if logged in (head, current) and verdict:
                    break
                if logged in (head, current) and record["started"]:
                    record.update(state="fail", logHead=logged, tail=last_lines(log))
                    return 1, record, f"the check stopped with no verdict line; its log is {log}"
                if current != head:
                    head, fork = current, git("merge-base", current, "origin/main", cwd=wt)
                    record.update(head=head, fork=fork)
                process = launch(wt, fork, port, log, pid_file, lock)
                if process is not None:
                    record.update(started=True, pid=process.pid)
            else:
                own_claim = claim_for(os.getpid())
                if (pid == CLAIMING and process is not None and process.poll() is not None
                        and claim_text(pid_file) == own_claim):
                    drop_claim(pid_file, own_claim)
                    record.update(state="fail", launchExit=process.returncode,
                                  tail=last_lines(log))
                    return 1, record, (f"the check ended (exit {process.returncode}) before it "
                                       f"named itself in {pid_file}, so it never ran")
                record["pid"] = pid
                ours = process is not None and process.pid == pid
                if not (process.poll() is None if ours else live(pid)):
                    drop_claim(pid_file, str(pid))   # it ended; a later pass reads its log
        # Every pass, one that launched or dropped included, reaches the bound and the sleep, so a
        # pid file a pass cannot drop holds the call to its bound rather than spinning it (#1569's
        # review).
        if time.monotonic() >= wait_until:
            whose = "this head" if logged in (head, current) else f"{(logged or '?')[:12]}"
            record.update(state="running", logHead=logged, tail=last_lines(log, 5))
            held = "being started" if pid in (None, CLAIMING) else f"pid {pid}"
            return 2, record, (f"no verdict yet: the check for {whose} is still running "
                               f"({held}); run check again")
        time.sleep(POLL)

    head = git("rev-parse", "HEAD", cwd=wt)
    fork = git("merge-base", head, "origin/main", cwd=wt)
    changes = dirty(wt)
    owned = ownership(fork, head, ticket["owner"])
    changed = [path for path in git("diff", "--no-renames", "--name-only", fork, head,
                                    cwd=wt).splitlines() if path]
    record.update(head=head, fork=fork, logHead=logged, lastLine=verdict, clean=not changes,
                  uncommitted=changes, ownership=owned,
                  outsideTouches=[path for path in changed
                                  if not covered(path, ticket["touches"])],
                  tail=last_lines(log))
    reasons = []
    if not verdict.startswith(PASS_LINE):
        reasons.append(f"the log's last line is {verdict!r}")
        # The main checkout's copy, run in the worktree the log was written in.
        reach = run([sys.executable, "-I", str(ROOT / "tools" / "test_reach.py"), "--log",
                     str(log), "--base", fork, "--head", head], cwd=wt, check=False)
        try:
            record["testReach"] = json.loads(reach.stdout)
        except json.JSONDecodeError:
            record["testReach"] = {"exit": reach.returncode,
                                   "output": (reach.stdout + reach.stderr).strip()[-2000:]}
    if logged != head:
        reasons.append(f"the log ran on {(logged or 'no HEAD= line')[:12]}, and the worktree is "
                       f"at {head[:12]}")
    if changes:
        reasons.append(f"the worktree has {len(changes)} uncommitted change(s)")
    if not owned["ok"]:
        reasons.append(f"A-05 names {', '.join(owned['named']) or 'no owner'} (exit "
                       f"{owned['exit']}), not {ticket['owner']} alone")
    if reasons:
        record["state"] = "fail"
        return 1, record, "; ".join(reasons)
    record["state"] = "pass"
    return 0, record, f"the full check passed on {head[:12]}, all {ticket['owner']}'s"


# --- prove -----------------------------------------------------------------------------------------

MUTATION_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
# A patch's result, and a box's state when one of its patches has it, in the order a box takes the
# first it finds: a box is proved only when every patch it has is.
GAPS = ("did-not-fail", "did-not-run", "did-not-apply", "baseline-red")
# The patch results a later call for the same head reuses when the patch's bytes, project, kind,
# command and judge are unchanged (#1614, #1660).
REUSED = ("proved", "did-not-fail", "did-not-run", "did-not-apply")
ANSI = re.compile(r"\x1b\[[0-9;]*m")
# Whether a run that exited non-zero failed a test, by its kind, from its exit and its output: #1566
# item 2 says a patch is proved when a test failed, and a build, syntax or collection error is no
# failed test. dotnet: Microsoft Testing Platform's exit 2, "at least one test failed"
# (https://aka.ms/testingplatform/exitcodes), where a build error exits 1. terraform: test's summary,
# "Failure! <n> passed, <m> failed.", with m at least 1, where a configuration error prints no summary.
# script: unittest's summary, "FAILED (failures=..." or "FAILED (errors=...", which every script
# companion prints through unittest.main or tools/companion_runner.py, where a SyntaxError or an
# import error before the tests prints none. workflow: a Node companion's exit 1 with a failed
# check's line, its "FAILED, <n> failure(s)" verdict or gate-evidence_tests.mjs's "FAIL: <check>",
# where 2 is "the script cannot run" and an uncaught throw exits 1 with neither line.
FAILED_A_TEST = {
    "dotnet": lambda code, out: code == 2,
    "terraform": lambda code, out: code != 0 and re.search(
        r"^Failure! \d+ passed, [1-9]\d* failed", out, re.MULTILINE) is not None,
    "script": lambda code, out: code != 0 and re.search(
        r"^FAILED \((failures|errors)=", out, re.MULTILINE) is not None,
    "workflow": lambda code, out: code == 1 and re.search(
        r"\bFAILED\b|^FAIL: ", out, re.MULTILINE) is not None,
}


def judge(kind: str) -> str:
    """The sha256 of FAILED_A_TEST's entry for kind as this file's source spells it, parsed, so a
    comment or a line moved elsewhere leaves it, and a change to the entry's own expression moves
    it: prove keys a reused result on it (#1660). It covers the entry's text only, not a name the
    entry calls (re's behaviour, a helper it might call), which a change to would not move it."""
    tree = ast.parse(pathlib.Path(__file__).read_text())
    for node in tree.body:
        names = [getattr(target, "id", None) for target in getattr(node, "targets", [])]
        if (isinstance(node, ast.Assign) and names == ["FAILED_A_TEST"]
                and isinstance(node.value, ast.Dict)):
            for key, value in zip(node.value.keys, node.value.values):
                if isinstance(key, ast.Constant) and key.value == kind:
                    return hashlib.sha256(ast.dump(value).encode()).hexdigest()
    raise Unjudged(f"{__file__} spells no FAILED_A_TEST entry for {kind}")


# How long the throwaway worktree's removal may take, after the call's deadline if need be: a project
# that hung is the case that most needs it.
CLEANUP = 30.0


def project_kind(wt: pathlib.Path, project: str) -> tuple[str | None, str | None]:
    """The kind whose command runs project, and None; or None and why no kind runs it. project is
    a path inside the worktree, and the kind is the one KINDS entry with a command kinds_of names."""
    if not isinstance(project, str) or not project.strip():
        return None, "names no project"
    target = (wt / project).resolve()
    try:
        relative = target.relative_to(wt.resolve()).as_posix()
    except ValueError:
        return None, f"names {project}, a path outside the worktree"
    if not target.exists():
        return None, f"names {project}, which the worktree does not hold"
    runnable = [kind for kind in kinds_of([relative]) if dict(KINDS)[kind] is not None]
    if len(runnable) != 1:
        return None, (f"names {project}, which no kind's command runs" if not runnable else
                      f"names {project}, which is of the kinds {', '.join(runnable)}, so no one "
                      "kind's command runs it")
    return runnable[0], None


def mutations(directory: pathlib.Path, wt: pathlib.Path, boxes: int) -> tuple[list[dict], list[str]]:
    """The saved mutations, by name, each with its box, project and kind; and what is wrong with
    them, each named."""
    found, problems = [], []
    if not directory.is_dir():
        return found, problems
    names = sorted({path.stem for path in directory.iterdir()
                    if path.suffix in (".patch", ".json")})
    for name in names:
        patch, sidecar = directory / f"{name}.patch", directory / f"{name}.json"
        if not MUTATION_NAME.match(name):
            problems.append(f"{name}: a mutation's name is letters, digits, '.', '_' and '-'")
            continue
        if not patch.is_file() or not sidecar.is_file():
            problems.append(f"{name}: a mutation is {name}.patch beside {name}.json, and "
                            f"{name}.{'patch' if not patch.is_file() else 'json'} is missing")
            continue
        try:
            side = json.loads(sidecar.read_text())
        except (OSError, json.JSONDecodeError) as error:
            problems.append(f"{name}: its sidecar is unreadable: {error}")
            continue
        if not isinstance(side, dict):
            problems.append(f"{name}: its sidecar is not an object")
            continue
        box = side.get("box")
        if isinstance(box, bool) or not isinstance(box, int) or not 1 <= box <= boxes:
            problems.append(f"{name}: its sidecar's box {box!r} is not one of the {boxes} open "
                            "box(es)")
            continue
        kind, why = project_kind(wt, side.get("project"))
        if kind is None:
            problems.append(f"{name}: its sidecar {why}")
            continue
        found.append({"patch": name, "box": box, "project": side["project"], "kind": kind,
                      "path": str(patch)})
    return found, problems


def run_project(kind: str, project: str, cwd: pathlib.Path) -> dict:
    """One run of a project's tests by its kind's command, given the time left before the call's
    wait ends, so the reserve after it is left for restoring the tree and writing the record; in a
    session of its own, so a test host it starts is killed with it; failedATest is read from its
    whole output, not the tail it keeps."""
    command = test_command(kind, project)
    began = time.monotonic()
    left = DEADLINE - reserve() - began
    if left <= 0:
        raise OutOfTime(f"{' '.join(command)} was not run: the call's time bound has passed", 0.0)
    try:
        process = subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                   start_new_session=True)
    except OSError as error:
        raise Unjudged(f"{command[0]} could not run: {error}") from error
    try:
        output, _ = process.communicate(timeout=left)
    except subprocess.TimeoutExpired as error:
        with contextlib.suppress(OSError):
            os.killpg(process.pid, 9)
        # A grandchild that left the session may hold the pipe: the wait for it is bounded too.
        with contextlib.suppress(subprocess.TimeoutExpired):
            process.communicate(timeout=5)
        raise OutOfTime(f"{' '.join(command)} did not end within the call's time bound "
                        f"({left:.1f} s were left), so it was killed", left) from error
    output = ANSI.sub("", output or "")
    return {"command": command, "exit": process.returncode, "tail": output.splitlines()[-5:],
            "seconds": round(time.monotonic() - began, 1),
            "failedATest": FAILED_A_TEST[kind](process.returncode, output)}


def remove_throwaway(path: pathlib.Path) -> None:
    """Remove the throwaway worktree whatever the deadline says, with a bound of its own."""
    with contextlib.suppress(OSError, subprocess.TimeoutExpired):
        subprocess.run(["git", "worktree", "remove", "--force", str(path)], cwd=ROOT,
                       capture_output=True, timeout=CLEANUP, check=False)
    shutil.rmtree(path, ignore_errors=True)
    with contextlib.suppress(OSError, subprocess.TimeoutExpired):
        subprocess.run(["git", "worktree", "prune"], cwd=ROOT, capture_output=True,
                       timeout=CLEANUP, check=False)


def reset(path: pathlib.Path) -> None:
    git("reset", "-q", "--hard", "HEAD", cwd=path)
    git("clean", "-q", "-fd", cwd=path)


def box_rows(boxes: list[str], patches: list[dict], no_test: set[int]) -> list[dict]:
    rows = []
    for at, text in enumerate(boxes, 1):
        mine = [row for row in patches if row["box"] == at]
        results = [row["result"] for row in mine]
        state = ("no-test" if not mine and at in no_test else "unproved" if not mine else
                 next((gap for gap in GAPS if gap in results), "proved"))
        rows.append({"box": at, "text": text, "state": state,
                     "patches": [row["patch"] for row in mine]})
    return rows


def digest(path: str) -> str:
    return hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()


def recorded(number: int, head: str) -> tuple[dict, dict]:
    """The baselines, by project, and the patch results, by (digest, project, kind, command,
    judge), that the last prove record holds for head; none when it is another head's, missing or
    misshapen. A patch's baseline-red is read again from its baseline, so it is not reused. The tool
    that judges is the main checkout's, which moves without the head (#1660): a baseline is kept
    only with the command it was run by, and a patch result only with its command and the judge it
    was read by, so a patch row that records no judge, as one written before #1660 does, is no
    key's. A baseline row written before #1660 holds its command already, and is judged by its exit
    alone, so it is kept while that command is unchanged."""
    try:
        last = json.loads(record_path(number, "prove").read_text())
    except (OSError, ValueError):
        return {}, {}
    if not isinstance(last, dict) or not head or last.get("head") != head:
        return {}, {}

    def rows(key: str) -> list[dict]:
        found = last.get(key)
        return [row for row in found if isinstance(row, dict)] if isinstance(found, list) else []

    def number_or_none(value) -> bool:
        return value is None or (isinstance(value, int) and not isinstance(value, bool))

    def command_of(row: dict) -> tuple | None:
        found = row.get("command")
        return (tuple(found) if isinstance(found, list) and found
                and all(isinstance(part, str) for part in found) else None)

    baselines = {row["project"]: row for row in rows("baselines")
                 if isinstance(row.get("project"), str) and isinstance(row.get("kind"), str)
                 and command_of(row) is not None
                 and row.get("exit") is not None and number_or_none(row.get("exit"))}
    patches = {(row["digest"], row["project"], row["kind"], command_of(row), row["judge"]): row
               for row in rows("patches")
               if all(isinstance(row.get(key), str)
                      for key in ("digest", "project", "kind", "judge"))
               and command_of(row) is not None
               and row.get("result") in REUSED and number_or_none(row.get("exit"))}
    return baselines, patches


def do_prove(number: int, args) -> tuple[int, dict, str]:
    ticket = read_record(number, "read")
    begun = read_record(number, "start")
    confirmed = read_record(number, "launch").get("seams")
    wt = pathlib.Path(begun["worktree"])
    if not wt.is_dir():
        raise Unjudged(f"the worktree {wt} that start made is gone")
    head = git("rev-parse", "HEAD", cwd=wt)
    directory = LOG_ROOT / str(number) / "mutations"
    record = {"issue": number, "worktree": str(wt), "head": head, "mutations": str(directory)}
    try:
        checked = read_record(number, "check")
    except Unjudged as error:
        record["state"] = "refused"
        return 1, record, f"there is no check record to prove against ({error}): run check first"
    if checked.get("state") != "pass" or checked.get("verdict") != "pass":
        record["state"] = "refused"
        return 1, record, (f"the check record {checked.get('head', '?')[:12]} did not pass, so "
                           "no mutation is proved: run check until it passes")
    if checked.get("head") != head:
        record["state"] = "refused"
        return 1, record, (f"the check passed on an earlier head, {checked['head'][:12]}, and "
                           f"the worktree is at {head[:12]}: run check on this head first")
    boxes = ticket.get("boxes", [])
    if ticket.get("kinds") == ["docs"]:
        record.update(state="proved", docsOnly=True, baselines=[], patches=[], boxes=[])
        return 0, record, "a docs-only ticket: nothing to prove"
    found, problems = mutations(directory, wt, len(boxes))
    if problems:
        record.update(state="fail", problems=problems)
        return 1, record, "the saved mutations cannot be proved: " + "; ".join(problems)
    no_test = ({entry["box"] for entry in confirmed.get("noTest", [])}
               if isinstance(confirmed, dict) else set())

    # What an earlier call recorded for this head is reused, and only the rest is run (#1614).
    old_baselines, old_patches = recorded(number, head)
    projects = list(dict.fromkeys(row["project"] for row in found))
    baselines, judges = {}, {}
    for row in found:
        if row["kind"] not in judges:
            judges[row["kind"]] = judge(row["kind"])
        # What judges a row is written on every row, reused or run, so the next call can key it.
        row.update(digest=digest(row["path"]), command=test_command(row["kind"], row["project"]),
                   judge=judges[row["kind"]])
        old = old_baselines.get(row["project"])
        if old is not None and old["kind"] == row["kind"] and old["command"] == row["command"]:
            baselines[row["project"]] = {**old, "reused": True}
        old = old_patches.get((row["digest"], row["project"], row["kind"],
                               tuple(row["command"]), row["judge"]))
        # A patch's result stands on the baseline it was judged against, so it is reused only with it.
        if old is not None and row["project"] in baselines:
            row.update({key: old[key] for key in ("result", "exit", "tail", "seconds")
                        if key in old}, reused=True)

    throwaway = pathlib.Path(tempfile.mkdtemp(prefix=f"implement-prove-{number}-"))
    record["throwaway"] = str(throwaway)
    ran_here, current, stopped, unjudged = 0, None, None, None
    try:
        git("worktree", "add", "-q", "--detach", str(throwaway), head)
        for row in found:
            if row["project"] not in baselines:
                current = (row["project"], None)
                ran = run_project(row["kind"], row["project"], throwaway)
                ran_here += 1
                del ran["failedATest"]
                baselines[row["project"]] = {"project": row["project"], "kind": row["kind"],
                                             **ran, "reused": False}
                reset(throwaway)
        for row in found:
            if "result" in row:
                continue
            if baselines[row["project"]]["exit"] != 0:
                row.update(result="baseline-red", reused=False)
                continue
            applied = run(["git", "apply", row["path"]], cwd=throwaway, check=False)
            if applied.returncode != 0:
                row.update(result="did-not-apply", reused=False,
                           tail=(applied.stderr or applied.stdout).strip().splitlines()[-5:])
                reset(throwaway)
                continue
            current = (row["project"], row["patch"])
            ran = run_project(row["kind"], row["project"], throwaway)
            ran_here += 1
            row.update(result=("did-not-fail" if ran["exit"] == 0 else
                               "proved" if ran["failedATest"] else "did-not-run"),
                       exit=ran["exit"], tail=ran["tail"], seconds=ran["seconds"], reused=False)
            reset(throwaway)
    except OutOfTime as error:
        stopped = error
    except Unjudged as error:
        # Kept, with what this call finished, so the results already recorded are not lost.
        unjudged = error
    finally:
        remove_throwaway(throwaway)
    finished = [row for row in found if "result" in row]
    record.update(baselines=[baselines[project] for project in projects if project in baselines],
                  patches=finished)
    if stopped is not None and not ran_here and stopped.given > 0:
        project, patch = current
        seconds = round(stopped.given, 1)
        record.update(state="too-long",
                      tooLong={"project": project, "patch": patch, "seconds": seconds})
        what = f"{project}'s baseline" if patch is None else f"patch {patch}'s run of {project}"
        return 1, record, (f"{what} did not end in the {seconds:.1f} s a whole call gives a project "
                           "run, so prove cannot judge it in any call: run it by hand, or prove "
                           "the box with a quicker project")
    if stopped is not None and ran_here:
        remaining = [row["patch"] for row in found if "result" not in row]
        record.update(state="running", remaining=remaining)
        return 2, record, (f"{len(remaining)} of {len(found)} patch(es) remain to run on "
                           f"{head[:12]} ({stopped}): {len(finished)} judged so far are recorded, "
                           "so call prove again for the rest")
    if stopped is not None or unjudged is not None:
        record["state"] = "unjudged"
        return 2, record, str(stopped or unjudged)
    rows = box_rows(boxes, found, no_test)
    record.update(boxes=rows)
    gaps = [f"box {row['box']} {row['state']}" + (f" ({', '.join(row['patches'])})"
                                                  if row["patches"] else "")
            for row in rows if row["state"] not in ("proved", "no-test")]
    if gaps:
        record["state"] = "gaps"
        return 1, record, "; ".join(gaps)
    record["state"] = "proved"
    return 0, record, (f"every open box is proved or has no test: {len(found)} patch(es) failed "
                       f"their tests on {head[:12]}")


# --- handover --------------------------------------------------------------------------------------

# prove's record states that say it ran on its head: `fail` is a run that found the saved mutations
# unreadable, which the script's repair is handed as a finding and a run may end done on.
PROVE_RAN = ("proved", "gaps", "fail")
# What earlier --push runs made, kept apart from handover.json, which a refused or unjudged run
# overwrites.
PUSHED = "pushed.json"
SUBJECT_LINE = re.compile(r"^landing-subjects: subject: (?P<head>.+)$", re.MULTILINE)
REVIEW_QUEUE = ".claude/workflows/review-queue.js"


def one_line(text) -> str:
    return " ".join(str(text).split())


def cell(text: str) -> str:
    """text as one Markdown table cell: on one line, its pipes escaped."""
    return one_line(text).replace("|", "\\|")


def matrix_rows(ticket: dict, confirmed, proved: dict) -> list[dict]:
    """One row per open box of read's record, in its order: the seam that holds it, the test projects
    its saved patches name, and what prove found for it; `n/a` for a box noTest holds."""
    no_test = {entry["box"]: entry["why"] for entry in confirmed.get("noTest", [])} \
        if isinstance(confirmed, dict) else {}
    seams = {}
    if isinstance(confirmed, dict):
        for seam in confirmed["seams"]:
            for box in seam["boxes"]:
                seams[box] = seam["name"]
    states = {row["box"]: row["state"] for row in proved.get("boxes") or []}
    rows = []
    for at, text in enumerate(ticket["boxes"], 1):
        tests = list(dict.fromkeys(row["project"] for row in proved.get("patches") or []
                                   if row["box"] == at))
        if at in no_test:
            seam, result = f"no test: {no_test[at]}", "n/a"
        else:
            seam = seams.get(at, "the implementer's own")
            result = (states.get(at) if at in states else
                      "n/a: a docs-only ticket" if proved.get("docsOnly") else
                      f"not proved: prove {proved['state']}")
        rows.append({"box": at, "text": text, "seam": seam, "tests": tests, "prove": result})
    return rows


def matrix_text(rows: list[dict]) -> str:
    lines = ["| Box | Acceptance criterion | Seam | Tests | Proof |", "| --- | --- | --- | --- | --- |"]
    for row in rows:
        tests = ", ".join(f"`{test}`" for test in row["tests"]) or "none"
        lines.append(f"| {row['box']} | {cell(row['text'])} | {cell(row['seam'])} | {cell(tests)} "
                     f"| {cell(row['prove'])} |")
    return "\n".join(lines)


def outstanding_of(path: str | None) -> list[str] | None:
    """The `Outstanding:` lines for the findings file the script's run wrote, or None with no file.
    The file is {"outstanding": [finding...]}, each finding with an axis, a title and a where."""
    if path is None:
        return None
    try:
        parsed = json.loads(pathlib.Path(path).read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise Unjudged(f"the findings file {path} is missing or unreadable: {error}") from error
    found = parsed.get("outstanding") if isinstance(parsed, dict) else None
    if not isinstance(found, list) or not all(
            isinstance(entry, dict) and all(isinstance(entry.get(key), str)
                                            for key in ("axis", "title", "where"))
            for entry in found):
        raise Unjudged(f"the findings file {path} is not {{\"outstanding\": [{{\"axis\", \"title\", "
                       "\"where\"}, ...]}")
    return [f"Outstanding: {one_line(entry['axis'])}, {one_line(entry['where'])}: "
            f"{one_line(entry['title'])}" for entry in found]


def subject_of(ticket: dict) -> dict:
    """The merge subject's head tools/landing_subjects.py --subject-for gives, the main checkout's
    copy, with the ticket's title after it; or why there is none."""
    command = [sys.executable, "-I", str(ROOT / "tools" / "landing_subjects.py"), "--subject-for",
               ticket["id"], "--ticket", str(ticket["issue"])]
    done = run(command, check=False)
    found = SUBJECT_LINE.search(done.stdout)
    if done.returncode != 0 or not found:
        return {"subject": None, "exit": done.returncode,
                "why": (done.stdout + done.stderr).strip().splitlines()[-1:] or ["no output"]}
    return {"subject": f"{found.group('head').strip()}: {ticket['title']}", "exit": 0}


def pushed_record(number: int) -> dict:
    """What earlier --push runs made: the head each write was made for, and the URL it returned."""
    try:
        held = json.loads((LOG_ROOT / str(number) / PUSHED).read_text())
    except FileNotFoundError:
        return {}
    except (OSError, json.JSONDecodeError) as error:
        raise Unjudged(f"{PUSHED} is unreadable: {error}") from error
    return held if isinstance(held, dict) else {}


def save_pushed(number: int, made: dict) -> None:
    write_json(LOG_ROOT / str(number) / PUSHED, made)


def remote_head(branch: str, wt: pathlib.Path) -> str | None:
    out = git("ls-remote", "origin", f"refs/heads/{branch}", cwd=wt)
    return out.split()[0] if out else None


def open_request(branch: str) -> dict | None:
    """The open pull request from this repository's branch, or None. `gh pr list --head` matches the
    branch's name alone (https://cli.github.com/manual/gh_pr_list), so it lists a fork's request from
    a branch of that name too, and isCrossRepository tells the two apart. The heads are not compared:
    this is read before the push, when the branch's own request may still be at an earlier head."""
    try:
        listed = json.loads(gh("pr", "list", "--head", branch, "--state", "open", "--limit",
                               str(REQUEST_LIMIT), "--json", "number,url,isCrossRepository"))
    except json.JSONDecodeError as error:
        raise Unjudged(f"gh gave the pull requests for {branch} in no JSON: {error}") from error
    if not isinstance(listed, list):
        raise Unjudged(f"gh gave no list of open pull requests for {branch}")
    if len(listed) >= REQUEST_LIMIT:
        raise Unjudged(f"gh gave {len(listed)} open pull requests for {branch}, its limit, so the "
                       "listing may be cut short")
    own = [request for request in listed if not request["isCrossRepository"]]
    if len(own) > 1:
        raise Unjudged(f"gh gave {len(own)} open pull requests from this repository's {branch}, "
                       "where one or none is expected")
    return own[0] if own else None


def last_url(out: str) -> str | None:
    urls = re.findall(r"https://\S+", out)
    return urls[-1] if urls else None


def do_handover(number: int, args) -> tuple[int, dict, str]:
    ticket = read_record(number, "read")
    begun = read_record(number, "start")
    confirmed = read_record(number, "launch").get("seams")
    wt = pathlib.Path(begun["worktree"])
    if not wt.is_dir():
        raise Unjudged(f"the worktree {wt} that start made is gone")
    head = git("rev-parse", "HEAD", cwd=wt)
    branch = begun["branch"]
    record = {"issue": number, "worktree": str(wt), "branch": branch, "head": head}

    def refused(why: str, **extra) -> tuple[int, dict, str]:
        record.update(state="refused", **extra)
        return 1, record, why

    try:
        checked = read_record(number, "check")
    except Unjudged as error:
        return refused(f"there is no check record to hand over ({error}): run check first")
    if checked.get("state") != "pass" or checked.get("verdict") != "pass":
        return refused(f"the check record {str(checked.get('head', '?'))[:12]} did not pass: run "
                       "check until it passes")
    if checked.get("head") != head:
        return refused(f"the check passed on an earlier head, {checked['head'][:12]}, and the "
                       f"worktree is at {head[:12]}: run check and prove on this head")
    try:
        proved = read_record(number, "prove")
    except Unjudged as error:
        return refused(f"there is no prove record to hand over ({error}): run prove first")
    if proved.get("head") != head:
        return refused(f"prove ran on an earlier head, {str(proved.get('head', '?'))[:12]}, and "
                       f"the worktree is at {head[:12]}: run prove on this head")
    if proved.get("state") not in PROVE_RAN:
        return refused(f"prove did not run on {head[:12]}: its state is {proved.get('state')}")
    changes = dirty(wt)
    if changes:
        return refused(f"the worktree has {len(changes)} uncommitted change(s): commit them, then "
                       "check and prove again", uncommitted=changes)

    # Every read that can fail comes before the first write.
    outstanding = outstanding_of(args.findings)
    fork = checked["fork"]
    commits = git("log", "--format=%h %s", f"{fork}..{head}", cwd=wt).splitlines()
    rows = matrix_rows(ticket, confirmed, proved)
    matrix = matrix_text(rows)
    lines = outstanding if outstanding is not None else ["Outstanding: none recorded"]
    lines = lines or ["Outstanding: none"]
    subject = subject_of(ticket)
    made = pushed_record(number)
    remote = (remote_head(branch, wt), open_request(branch)) if args.push else None
    if isinstance(confirmed, dict):
        seams = "\n".join(f"- {seam['name']}: {seam['interface']} (box(es) "
                          f"{', '.join(map(str, seam['boxes']))})" for seam in confirmed["seams"])
        chose = ("The seams were confirmed in the session before the build "
                 f"(`{record_path(number, 'launch')}`):\n\n{seams or '- none'}")
    else:
        chose = ("No seams were confirmed: the build agent chose its own (seams `implementer`), "
                 "and the commits below hold its tests.")
    tail = "\n".join(lines) + "\n"
    description = f"Closes #{number}\n\n## Coverage\n\n{matrix}\n\n" + tail
    answer = (f"## Answer\n\nBuilt on `{branch}` at {head}, forked from {fork}:\n\n"
              + "\n".join(f"- {line}" for line in commits) + f"\n\n{chose}\n\n"
              f"The full check's last line on {head[:12]}: `{checked.get('lastLine')}`\n\n"
              f"Each open box, its seam, its tests and what `tools/implement_ticket.py prove` "
              f"found when its saved break was re-run:\n\n{matrix}\n\n" + tail)
    directory = LOG_ROOT / str(number) / "handover"
    directory.mkdir(parents=True, exist_ok=True)
    files = {"matrix": directory / "matrix.md", "description": directory / "description.md",
             "answer": directory / "answer.md"}
    for key, text in (("matrix", matrix + "\n"), ("description", description), ("answer", answer)):
        files[key].write_text(text)
    title = ticket["title"]
    commands = [
        f"git -C {wt} push -u origin {branch}",
        f"gh pr create --head {branch} --base main --title {shlex.quote(title)} --body-file "
        f"{files['description']}",
        f"gh issue comment {number} --body-file {files['answer']}",
    ]
    record.update(fork=fork, title=title, matrix=rows, outstanding=lines,
                  files={key: str(path) for key, path in files.items()}, subject=subject,
                  commands=commands)

    code, why = 0, (f"#{number}'s bodies are written; nothing left the machine: run handover "
                    "again with --push, on Adam's word, or the commands it records")
    request = made.get("request")
    if args.push:
        code, why, request = push(number, record, wt, head, title, files, made, *remote)
    record["state"] = "pushed" if args.push and code == 0 else "fail" if code else "written"
    record["steps"] = steps(number, args, request, subject)
    return code, record, why


def push(number: int, record: dict, wt: pathlib.Path, head: str, title: str, files: dict,
         made: dict, found_head: str | None, request: dict | None) -> tuple[int, str, dict | None]:
    """The three writes, in order, each skipped when it was already made, stopping at the first that
    fails: the branch pushed, the pull request opened, the Answer posted. made is pushed.json's
    record; found_head is origin's sha for the branch and request its open pull request, both read
    before any file was written."""
    branch = record["branch"]
    writes = []
    record["writes"] = writes

    def failed(write: str, error: str) -> tuple[int, str, dict | None]:
        writes.append({"write": write, "result": "failed", "error": error})
        return 1, f"the {write} failed, so nothing after it was tried: {error}", request

    if found_head == head:
        writes.append({"write": "push", "result": "found", "head": head})
    else:
        done = run(["git", "push", "-u", "origin", branch], cwd=wt, check=False)
        if done.returncode != 0:
            return failed("push", (done.stderr or done.stdout).strip()[-300:])
        writes.append({"write": "push", "result": "made", "head": head})
    made["push"] = {"head": head}
    save_pushed(number, made)

    if request:
        writes.append({"write": "pull request", "result": "found", "url": request["url"]})
    else:
        try:
            out = gh("pr", "create", "--head", branch, "--base", "main", "--title", title,
                     "--body-file", str(files["description"]))
        except Unjudged as error:
            return failed("pull request", str(error))
        url = last_url(out)
        found = re.search(r"/pull/(\d+)$", url or "")
        if not found:
            return failed("pull request", f"gh pr create printed no pull request URL: {out[-300:]}")
        request = {"number": int(found.group(1)), "url": url}
        writes.append({"write": "pull request", "result": "made", "url": url})
    made["request"] = request
    save_pushed(number, made)

    if made.get("answer", {}).get("head") == head:
        writes.append({"write": "answer", "result": "found", "url": made["answer"]["url"]})
    else:
        try:
            out = gh("issue", "comment", str(number), "--body-file", str(files["answer"]))
        except Unjudged as error:
            return failed("answer", str(error))
        url = last_url(out)
        made["answer"] = {"head": head, "url": url}
        save_pushed(number, made)
        writes.append({"write": "answer", "result": "made", "url": url})
    return 0, (f"#{number} is handed over at {head[:12]}: pull request {request['url']}, its "
               "Answer posted"), request


def steps(number: int, args, request: dict | None, subject: dict) -> list[str]:
    """What remains, in order, as the record's last field."""
    pr = str(request["number"]) if request else "<the pull request's number>"
    out = []
    if not (args.push and request):
        findings = f" --findings {args.findings}" if args.findings else ""
        out.append(f"On Adam's word: `cd {ROOT} && python3 -I tools/implement_ticket.py handover "
                   f"{number}{findings} --push`")
    out.append(f"From a fresh top-level session Adam starts, launch the review-queue workflow by "
               f"scriptPath {ROOT / REVIEW_QUEUE}, its header's line, with {pr} in prs "
               "(docs/agents/landing-work.md -> \"Launching the review\"); this session wrote "
               "the branch, so it does not review it")
    merge = (f"with the merge subject \"{subject['subject']}\"" if subject["subject"] else
            "with the merge subject `python3 -I tools/landing_subjects.py --subject-for` gives: it "
            f"gave none here (exit {subject['exit']}: {' '.join(subject['why'])})")
    out.append(f"`land {pr}`, {merge}")
    return out


# --- release ---------------------------------------------------------------------------------------

def do_release(number: int, args) -> tuple[int, dict, str]:
    ticket = read_record(number, "read")
    try:
        begun = read_record(number, "start")
    except Unjudged:
        begun = ticket
    gh("issue", "edit", str(number), "--remove-assignee", "@me")
    # Read back, not assumed: start continues an issue another login holds when its task branch
    # exists, and removing @me leaves that login assigned (#1569's review).
    try:
        remaining = [entry["login"] for entry in fetch_issue(number)["assignees"]]
    except (KeyError, TypeError) as error:
        raise Unjudged(f"the removal was sent, but gh gave #{number}'s assignees back unreadable: "
                       f"{error}") from error
    except Unjudged as error:
        raise Unjudged(f"the removal was sent, but #{number}'s assignees could not be read back: "
                       f"{error}") from error
    branch = begun.get("branch") or ticket["branch"]
    wt = begun.get("worktree") or ticket["worktree"]
    kept = run(["git", "rev-parse", "--verify", "-q", f"refs/heads/{branch}"],
               check=False).returncode == 0
    record = {"issue": number, "assignees": remaining, "branch": branch, "worktree": wt,
              "branchKept": kept, "worktreeKept": pathlib.Path(wt).is_dir()}
    held = (f"still assigned to {', '.join(remaining)}" if remaining else "unassigned")
    return 0, record, (f"#{number} is {held}; branch {branch} "
                       f"{'kept' if kept else 'absent'}, worktree {wt} "
                       f"{'kept' if record['worktreeKept'] else 'absent'}")


# --- the command line ------------------------------------------------------------------------------

STEPS = {"read": do_read, "launch": do_launch, "start": do_start, "check": do_check,
         "prove": do_prove, "handover": do_handover, "release": do_release}


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Unjudged(message)


def main(argv: list[str]) -> int:
    global DEADLINE
    DEADLINE = time.monotonic() + bound() + reserve()
    step = argv[0] if argv and argv[0] in STEPS else "usage"
    number = None
    try:
        parser = Parser(prog="implement_ticket.py", add_help=False)
        parser.add_argument("step", choices=sorted(STEPS))
        parser.add_argument("issue", type=int)
        parser.add_argument("--wt")
        parser.add_argument("--port", type=int)
        parser.add_argument("--seams")
        parser.add_argument("--findings")
        parser.add_argument("--push", action="store_true")
        args = parser.parse_args(argv)
        number = args.issue
        if args.wt and step != "read":
            raise Unjudged("--wt is read's alone; later steps take it from read's record")
        if args.port is not None and not 1024 <= args.port <= 65535:
            raise Unjudged("--port is an integer from 1024 to 65535, as the script takes it")
        if args.port and step not in ("read", "check"):
            raise Unjudged("--port is read's and check's alone")
        if args.seams and step != "launch":
            raise Unjudged("--seams is launch's alone")
        if (args.findings or args.push) and step != "handover":
            raise Unjudged("--findings and --push are handover's alone")
        os.chdir(ROOT)
        try:
            code, record, why = STEPS[step](number, args)
        except Failed as failure:
            code, record, why = 1, {"issue": number, "state": "fail"}, str(failure)
    except (Exception, SystemExit) as error:
        why = str(error) if isinstance(error, Unjudged) else f"{type(error).__name__}: {error}"
        code, record = 2, ({"issue": number, "state": "unjudged"} if number else None)
    if record is not None:
        record = {"step": step, **record, "verdict": "pass" if code == 0 else "fail",
                  "exit": code, "why": why}
        for last in ("launch", "steps"):
            if last in record:
                # The launch line, or the steps that remain, end the record, as the session copies
                # them from there.
                record[last] = record.pop(last)
        if number is not None:
            try:
                write_record(number, step, record)
            except OSError as error:
                code, why = 2, f"the record could not be written: {error}"
        print(json.dumps(record))
    print(f"implement-ticket: {step}: {'pass' if code == 0 else 'fail'}: {why}")
    return code


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
