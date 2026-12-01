#!/usr/bin/env python3
"""Deletes the reproducible caches under the overnight log, packs cold nights, and deletes stale
session directories under .scratch/. Owner: integrator.

    tools/scratch_sweep.py            list what --apply would delete and pack, with sizes, and act on nothing
    tools/scratch_sweep.py --apply    print that same listing, then act on it, then say what it did

Run it from the checkout it sweeps: the repository is the working directory's top level. The
morning's After pass runs --apply in the main checkout once it has removed the night's worktrees and
pruned (#943), and records the last line in its "## After <date>" comment.

Measured on 2026-11-04 in the main checkout (#943): .scratch/overnight/log/ held 1.78 GB in 3,229
entries, and 1.64 GB of it was five cache directories probes left behind, a Terraform provider
download and four identical 216 MB NuGet homes. The text the runs wrote was 93 MB. Nothing reads
across nights: the morning reads its own night until the landing merges, the retro one night, and
the other workflows each their own run's directory.

The log's entries are its direct children, and research/'s, named research/<name>; archive/ holds
what rule 2 packed, and is no entry. A symlink is never an entry, and nothing here follows one: sizes
and ages are read with lstat, a walk does not descend through a link, and a deletion removes a link
inside a deleted directory, never what it points at. Each rule reads the tree alone, and the
tracker for what is open:

  1. Caches are deleted, not kept. An entry is a cache when it is a directory holding a .terraform/,
     .nuget/, .local/, bin/ or obj/ directory at any depth. It is deleted when no open pull
     request's branch name and no open issue's title names its issue-N prefix (issue-417 is not
     named by issue-4170), or when its newest file is more than 14 days old; the listing gives each
     condition that held. An entry whose name carries no issue-N prefix is named by nothing open, so
     it goes too.
  2. A cold night is packed. A night is the <date> a morning-<date>/ directory names. Its entries are
     that directory, pending-<date>.jsonl and its replayed rename pending-<date>.replayed.jsonl, and
     each entry named issue-*, report-*, collect-* or research/* whose newest file was modified on
     that day, as this machine's clock reads the day. A cache is rule 1's alone and never packed,
     whichever way rule 1 judged it. A night is cold when the issue titled exactly
     "Overnight <date>" is closed and either an issue titled "Retro <date>..." exists or the night
     is more than 14 days old. A night with an open "Overnight <date>" issue, or with none, is
     never packed. A cold night's entries are written to archive/<date>.tar.gz under the log (the
     next free archive/<date>-<n>.tar.gz when that exists, so no archive is overwritten), and the
     originals are removed only once `tar -tzf` lists every path they hold.
  3. A stale session directory is deleted: a directory directly under .scratch/ whose newest file is
     more than 14 days old, unless .gitignore opens it with a `!.scratch/<name>/` line. Those are
     the tracked archive's directories (#935), read from the ignore list rather than copied here.

The guards, before anything is deleted or moved, in a dry run too: every path a rule would delete,
pack or write must be one `git check-ignore` confirms ignored, and none may be one
`git ls-files --error-unmatch` finds tracked, a tracked file inside a directory included. Either
refuses the whole run, naming each path. A gh call that fails, or a listing that comes back as long
as its --limit and so may be cut short, refuses it too: an open pull request it did not see would
read as nothing naming a cache (CODING_STANDARDS.md -> "A check fails closed"). So does a path the
rules cannot read, a directory inside an entry among them: its files unread would make the entry
look older than it is.

--apply prints the listing a dry run prints, then each thing it did, then the size of
.scratch/overnight/log/ before and after. Every run ends on one line starting "scratch_sweep: ",
which the After comment records. It exits 0 when it has listed (and with --apply, done) everything;
1 when it refuses, deleting nothing, or when an action fails, which stops it there and names what it
had done; 2 for an unknown argument.

Run its companion: python3 -I tools/scratch_sweep_tests.py
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import pathlib
import re
import shutil
import stat
import subprocess
import sys
import time
from typing import NamedTuple

LOG = ".scratch/overnight/log"
SCRATCH = ".scratch"
ARCHIVE = "archive"
RESEARCH = "research"
DAYS = 14
CACHE_DIRS = frozenset({".terraform", ".nuget", ".local", "bin", "obj"})
NIGHT_PREFIXES = ("issue-", "report-", "collect-")
MORNING = re.compile(r"^morning-(\d{4}-\d{2}-\d{2})$")
PENDING = re.compile(r"^pending-(\d{4}-\d{2}-\d{2})(?:\.replayed)?\.jsonl$")
ISSUE_PREFIX = re.compile(r"^(issue-\d+)(?!\d)", re.IGNORECASE)
# A `!.scratch/<name>/` line of .gitignore: a directory of the tracked archive (#935).
OPENED = re.compile(r"^!/?\.scratch/([^/*?\[\]]+)/?$")
# How many items each gh listing asks for. A listing that comes back this long may be cut short.
LIMIT = 1000
PREFIX = "scratch_sweep: "


class Refused(Exception):
    """The sweep cannot decide, or a guard stops it: nothing is deleted or moved."""


class Failed(Exception):
    """An action failed part-way: what was done before it stands, and the run stops."""


class Measure(NamedTuple):
    size: int        # bytes in regular files, links not followed
    newest: float    # the newest mtime of any non-directory inside, or the entry's own
    cache: bool      # holds one of CACHE_DIRS, as a real directory, at any depth
    paths: tuple     # every path inside, relative to the entry's parent, the entry first


class Entry(NamedTuple):
    rel: str         # relative to the log directory, or to .scratch/ for rule 3
    path: pathlib.Path
    measure: Measure


class Action(NamedTuple):
    rule: int
    verb: str        # delete, pack or keep
    label: str       # what the listing names
    size: int
    reason: str
    entries: tuple = ()   # the entries it deletes or packs
    archive: str = ""     # rule 2: the archive's name under archive/


def _raise(error: OSError) -> None:
    raise error


def measure(path: pathlib.Path) -> Measure:
    """Size, newest mtime and cache flag of an entry, read with lstat and never through a link."""
    top = os.lstat(path)
    name = path.name
    if not stat.S_ISDIR(top.st_mode):
        return Measure(top.st_size if stat.S_ISREG(top.st_mode) else 0, top.st_mtime, False, (name,))
    size, newest, cache, paths = 0, None, False, [name]
    # os.walk skips a directory it cannot list unless told otherwise, and an unlisted directory's
    # files would then read as absent: a fresh file in it would leave the entry looking old (#943
    # review). So a listing that fails raises, and the run refuses (CODING_STANDARDS.md -> "A check
    # fails closed"). https://docs.python.org/3/library/os.html#os.walk ("onerror")
    for root, dirs, files in os.walk(path, followlinks=False, onerror=_raise):
        here = pathlib.Path(root)
        base = pathlib.Path(name) / here.relative_to(path)
        for d in list(dirs):
            info = os.lstat(here / d)
            paths.append((base / d).as_posix())
            if stat.S_ISLNK(info.st_mode):
                # os.walk lists a link to a directory among the directories; it is a file here.
                dirs.remove(d)
                newest = info.st_mtime if newest is None else max(newest, info.st_mtime)
            elif d in CACHE_DIRS:
                cache = True
        for f in files:
            info = os.lstat(here / f)
            paths.append((base / f).as_posix())
            if stat.S_ISREG(info.st_mode):
                size += info.st_size
            newest = info.st_mtime if newest is None else max(newest, info.st_mtime)
    return Measure(size, top.st_mtime if newest is None else newest, cache, tuple(paths))


def human(n: int) -> str:
    for unit, scale in (("GB", 10**9), ("MB", 10**6), ("KB", 10**3)):
        if n >= scale:
            return f"{n / scale:.1f} {unit} ({n} bytes)"
    return f"{n} bytes"


def days_old(newest: float, now: float) -> int:
    return int((now - newest) // 86400)


def git(repo: pathlib.Path, *args: str, stdin: str | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(repo), *args], input=stdin, capture_output=True,
                          text=True, check=False)


class Tracker:
    """The four gh listings the rules read, each asked once and only when a rule needs it."""

    def __init__(self, repo: pathlib.Path):
        self.repo = repo
        self.cache = {}

    def listing(self, *args: str) -> list:
        if args in self.cache:
            return self.cache[args]
        command = ["gh", *args, "--limit", str(LIMIT)]
        shown = " ".join(command)
        try:
            done = subprocess.run(command, cwd=self.repo, capture_output=True, text=True, check=False)
        except OSError as error:
            raise Refused(f"{shown} could not run: {error}") from error
        if done.returncode != 0:
            raise Refused(f"{shown} failed: {done.stderr.strip() or f'exit {done.returncode}'}")
        try:
            items = json.loads(done.stdout)
        except ValueError as error:
            raise Refused(f"{shown} printed no JSON: {error}") from error
        if not isinstance(items, list):
            raise Refused(f"{shown} printed no list")
        if len(items) >= LIMIT:
            raise Refused(f"{shown} returned {len(items)} items, its limit, so it may be cut short")
        self.cache[args] = items
        return items

    def open_names(self) -> list:
        """Every open pull request's branch name and every open issue's title."""
        prs = self.listing("pr", "list", "--state", "open", "--json", "headRefName")
        issues = self.listing("issue", "list", "--state", "open", "--json", "title")
        return [str(p.get("headRefName", "")) for p in prs] + [str(i.get("title", "")) for i in issues]

    def titled(self, word: str) -> list:
        """(title, state) of every issue, open or closed, whose title the search finds the word in."""
        found = self.listing("issue", "list", "--state", "all", "--search", f"{word} in:title",
                             "--json", "title,state")
        return [(str(i.get("title", "")), str(i.get("state", ""))) for i in found]


def entries_of(log: pathlib.Path) -> list:
    """The log's entries: its children and research/'s, never archive/, never a link."""
    found = []
    if not log.is_dir() or log.is_symlink():
        return found
    for child in sorted(log.iterdir()):
        if child.is_symlink():
            continue
        if child.name == ARCHIVE and child.is_dir():
            continue
        if child.name == RESEARCH and child.is_dir():
            for inner in sorted(child.iterdir()):
                if not inner.is_symlink():
                    found.append(Entry(f"{RESEARCH}/{inner.name}", inner, measure(inner)))
            continue
        found.append(Entry(child.name, child, measure(child)))
    return found


def rule_caches(entries: list, tracker: Tracker, now: float) -> list:
    actions = []
    for e in entries:
        if not (e.path.is_dir() and e.measure.cache):
            continue
        age = days_old(e.measure.newest, now)
        prefix = ISSUE_PREFIX.match(pathlib.Path(e.rel).name)
        held = []
        if age > DAYS:
            held.append(f"its newest file is {age} days old, more than {DAYS}")
        if prefix is None:
            held.append("its name carries no issue-N, so nothing open can name it")
        else:
            key = prefix.group(1).lower()
            named = re.compile(re.escape(key) + r"(?!\d)", re.IGNORECASE)
            if not any(named.search(n) for n in tracker.open_names()):
                held.append(f"no open pull request's branch and no open issue's title names {key}")
        if held:
            actions.append(Action(1, "delete", e.rel, e.measure.size, "; ".join(held), (e,)))
        else:
            actions.append(Action(1, "keep", e.rel, e.measure.size,
                                  f"an open pull request or issue names {prefix.group(1).lower()}, "
                                  f"and its newest file is {age} days old"))
    return actions


def free_archive(log: pathlib.Path, date: str) -> str:
    name = f"{date}.tar.gz"
    n = 2
    while os.path.lexists(log / ARCHIVE / name):
        name = f"{date}-{n}.tar.gz"
        n += 1
    return name


def rule_nights(entries: list, log: pathlib.Path, tracker: Tracker, today: datetime.date) -> list:
    nights = sorted(m.group(1) for e in entries if "/" not in e.rel and e.path.is_dir()
                    for m in [MORNING.match(e.rel)] if m)
    if not nights:
        return []
    overnight = tracker.titled("Overnight")
    retro = tracker.titled("Retro")
    actions = []
    for date in nights:
        members = []
        for e in entries:
            if e.path.is_dir() and e.measure.cache:
                continue  # rule 1's alone
            name = e.rel
            if name == f"morning-{date}":
                members.append(e)
            elif "/" not in name and PENDING.match(name) and PENDING.match(name).group(1) == date:
                members.append(e)
            elif (name.startswith(NIGHT_PREFIXES) or name.startswith(RESEARCH + "/")) and \
                    datetime.date.fromtimestamp(e.measure.newest).isoformat() == date:
                members.append(e)
        size = sum(e.measure.size for e in members)
        label = f"{date} ({len(members)} entries)"
        states = [state for title, state in overnight if title == f"Overnight {date}"]
        retro_of = re.compile(rf"^Retro {re.escape(date)}(?!\d)")
        has_retro = any(retro_of.match(title) for title, _ in retro)
        age = (today - datetime.date.fromisoformat(date)).days
        if not states:
            actions.append(Action(2, "keep", label, size, f"no issue is titled Overnight {date}"))
        elif any(s.upper() != "CLOSED" for s in states):
            actions.append(Action(2, "keep", label, size, f"Overnight {date} is open"))
        elif has_retro or age > DAYS:
            why = f"a Retro {date} issue exists" if has_retro else f"the night is {age} days old, more than {DAYS}"
            archive = free_archive(log, date)
            actions.append(Action(2, "pack", label, size,
                                  f"Overnight {date} is closed and {why}; into {ARCHIVE}/{archive}",
                                  tuple(members), archive))
        else:
            actions.append(Action(2, "keep", label, size,
                                  f"Overnight {date} is closed, but no Retro {date} issue exists "
                                  f"and the night is {age} days old, not more than {DAYS}"))
    return actions


def opened_names(repo: pathlib.Path) -> set:
    """The .scratch/ directories .gitignore opens: the tracked archive's (#935)."""
    try:
        text = (repo / ".gitignore").read_text(encoding="utf-8")
    except OSError as error:
        raise Refused(f"cannot read .gitignore for the directories it opens: {error}") from error
    return {m.group(1) for line in text.splitlines() for m in [OPENED.match(line.strip())] if m}


def rule_sessions(repo: pathlib.Path, now: float) -> list:
    scratch = repo / SCRATCH
    if not scratch.is_dir() or scratch.is_symlink():
        return []
    opened = opened_names(repo)
    actions = []
    for child in sorted(scratch.iterdir()):
        if child.is_symlink() or not child.is_dir() or child.name in opened:
            continue
        m = measure(child)
        age = days_old(m.newest, now)
        rel = f"{SCRATCH}/{child.name}"
        if age > DAYS:
            actions.append(Action(3, "delete", rel, m.size,
                                  f"its newest file is {age} days old, more than {DAYS}",
                                  (Entry(rel, child, m),)))
        else:
            actions.append(Action(3, "keep", rel, m.size, f"its newest file is {age} days old"))
    return actions


def repo_rel(action: Action, entry: Entry) -> str:
    return entry.rel if action.rule == 3 else f"{LOG}/{entry.rel}"


def guard(repo: pathlib.Path, actions: list) -> None:
    """Every path a rule would delete, pack or write is ignored and untracked, or nothing happens."""
    paths = []
    for a in actions:
        for e in a.entries:
            rel = repo_rel(a, e)
            paths.append(rel + "/" if e.path.is_dir() else rel)
        if a.archive:
            paths.append(f"{LOG}/{ARCHIVE}/{a.archive}")
    if not paths:
        return
    done = git(repo, "check-ignore", "--stdin", "-z", stdin="\0".join(paths) + "\0")
    if done.returncode not in (0, 1):
        raise Refused(f"git check-ignore failed: {done.stderr.strip()}")
    ignored = set(p for p in done.stdout.split("\0") if p)
    problems = [f"{p.rstrip('/')} is not ignored (git check-ignore)" for p in paths if p not in ignored]
    for p in paths:
        tracked = git(repo, "ls-files", "--error-unmatch", "--", p.rstrip("/"))
        if tracked.returncode == 0:
            problems.append(f"{p.rstrip('/')} is tracked (git ls-files --error-unmatch)")
    if problems:
        raise Refused("; ".join(problems))


def size_of(path: pathlib.Path) -> int:
    return measure(path).size if os.path.lexists(path) else 0


def remove(path: pathlib.Path) -> None:
    """Deletes an entry. rmtree unlinks a link inside rather than following it."""
    if path.is_symlink() or not path.is_dir():
        path.unlink()
    else:
        shutil.rmtree(path)


def pack(log: pathlib.Path, action: Action) -> str:
    archive_dir = log / ARCHIVE
    archive_dir.mkdir(exist_ok=True)
    final = archive_dir / action.archive
    partial = archive_dir / f".{action.archive}.partial-{os.getpid()}"
    names = [e.rel for e in action.entries]
    made = subprocess.run(["tar", "-czf", str(partial), "-C", str(log), "--", *names],
                          capture_output=True, text=True, check=False)
    if made.returncode != 0:
        if os.path.lexists(partial):
            partial.unlink()
        raise Failed(f"tar could not write {final.name}: {made.stderr.strip()}")
    listed = subprocess.run(["tar", "-tzf", str(partial)], capture_output=True, text=True, check=False)
    held = {line.rstrip("/").removeprefix("./") for line in listed.stdout.splitlines()}
    wanted = []
    for e in action.entries:
        parent = pathlib.PurePosixPath(e.rel).parent
        wanted += [(parent / p).as_posix() if str(parent) != "." else p for p in e.measure.paths]
    missing = [p for p in wanted if p not in held]
    if listed.returncode != 0 or missing:
        partial.unlink()
        raise Failed(f"tar -tzf of the archive for {action.label} does not list "
                     f"{', '.join(missing[:5]) or 'anything'}: {listed.stderr.strip()}; nothing of it was removed")
    if os.path.lexists(final):
        partial.unlink()
        raise Failed(f"{final.name} appeared while it was written; nothing of {action.label} was removed")
    os.replace(partial, final)
    for e in action.entries:
        remove(e.path)
    return f"{ARCHIVE}/{action.archive}"


def main(argv: list) -> int:
    parser = argparse.ArgumentParser(description="Sweep the overnight log and .scratch/ (#943).")
    parser.add_argument("--apply", action="store_true", help="act on the listing")
    args = parser.parse_args(argv)

    try:
        top = git(pathlib.Path.cwd(), "rev-parse", "--show-toplevel")
    except OSError as error:
        print(f"{PREFIX}refused: git could not run: {error}; nothing was deleted or moved")
        return 1
    if top.returncode != 0:
        print(f"{PREFIX}refused: not in a git checkout: {top.stderr.strip()}; nothing was deleted or moved")
        return 1
    repo = pathlib.Path(top.stdout.strip())
    log = repo / LOG
    now = time.time()
    today = datetime.date.today()
    tracker = Tracker(repo)
    try:
        entries = entries_of(log)
        actions = rule_caches(entries, tracker, now)
        actions += rule_nights(entries, log, tracker, today)
        actions += rule_sessions(repo, now)
        acting = [a for a in actions if a.verb != "keep"]
        guard(repo, acting)
    except (Refused, OSError) as error:
        # An OSError here is a path the rules could not read (#943 review): it refuses, on the
        # verdict line the After comment records, rather than ending on a traceback.
        print(f"{PREFIX}refused: {error}; nothing was deleted or moved")
        return 1

    print(f"{PREFIX}{'--apply' if args.apply else 'dry run'} in {repo}")
    titles = {1: "rule 1, caches under the log", 2: "rule 2, cold nights", 3: "rule 3, stale session directories"}
    totals = {}
    for rule in (1, 2, 3):
        print(titles[rule])
        mine = [a for a in actions if a.rule == rule]
        for a in mine:
            print(f"  {a.verb} {a.label}  {human(a.size)}: {a.reason}")
        totals[rule] = sum(a.size for a in mine if a.verb != "keep")
        verb = "packs" if rule == 2 else "frees"
        print(f"rule {rule} {verb} {human(totals[rule])}" + (", less the archives' own size" if rule == 2 else ""))

    if not args.apply:
        print(f"{PREFIX}dry run: rule 1 would free {totals[1]} bytes, rule 2 would pack {totals[2]} "
              f"bytes, rule 3 would free {totals[3]} bytes; nothing was deleted or moved")
        return 0

    try:
        before = size_of(log)
    except OSError as error:
        print(f"{PREFIX}refused: {error}; nothing was deleted or moved")
        return 1
    done = []
    try:
        for a in acting:
            if a.verb == "pack":
                where = pack(log, a)
                done.append(f"packed {a.label} into {where}")
            else:
                remove(a.entries[0].path)
                done.append(f"deleted {a.label}")
            print(f"  {done[-1]}")
    except (Failed, OSError) as error:
        print(f"{PREFIX}failed: {error}; done before it: {len(done)} of {len(acting)}")
        return 1
    try:
        after = size_of(log)
    except OSError as error:
        print(f"{PREFIX}failed: {LOG}/ could not be measured after: {error}; done: {len(done)} of {len(acting)}")
        return 1
    print(f"{PREFIX}applied: {len(done)} of {len(acting)} done; {LOG}/ was {before} bytes, now {after} "
          f"bytes; rule 3 freed {totals[3]} bytes under {SCRATCH}/")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
