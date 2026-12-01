#!/usr/bin/env python3
"""Test companion for tools/scratch_sweep.py (#943). Owner: integrator.

Checkout inputs: .gitignore

**What runs is the script itself**, as in tools/prune_branches_tests.py: each case starts the tracked
file whole, through its arguments, the working directory, PATH and the environment, and the script
carries no switch put there so a test could reach it. Ages are reached by setting file times back
with os.utime, not by a clock the script would read from the environment. A night's entries are
stamped at noon of its day, so the day the script reads is the night's whatever the time zone.

**Real git, real tar, a double for gh.** Each case builds a repository in a throwaway directory
whose .gitignore is this checkout's own, so rule 3 reads the ten opened names, and the guards the
ignore rules, as the main checkout has them; a change to .gitignore runs this companion (its
"Checkout inputs:" line). gh is the one call that leaves the machine, so each case's bin holds a
strict gh double that answers the four listings the sweep makes from the case's fixture and records
every call; any other call exits 97.

**A constructed environment, inheriting nothing**, for tools/land_tests.py's reasons: PATH is the
case's own bin directory, HOME is inside the throwaway directory, GIT_CONFIG_NOSYSTEM=1,
GIT_CONFIG_GLOBAL names the case's own file, LC_ALL=C.

**The cases run at the same time**, on the threads of tools/companion_runner.py. Each keeps to its
own throwaway directory and its own constructed environment, and changes nothing the process shares.

Run: python3 -I tools/scratch_sweep_tests.py
"""

from __future__ import annotations

import datetime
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
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("companion_runner", ROOT / "tools" / "companion_runner.py")
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
SCRIPT = ROOT / "tools" / "scratch_sweep.py"
LOG = ".scratch/overnight/log"
DAY = 86400
# gzip too: GNU tar runs it for -z, where macOS's tar does not.
TOOLS = ("git", "tar", "gzip")

# The four listings, as the script asks for them.
PRS = "pr list --state open --json headRefName --limit 1000"
OPEN_ISSUES = "issue list --state open --json title --limit 1000"
OVERNIGHTS = "issue list --state all --search Overnight in:title --json title,state --limit 1000"
RETROS = "issue list --state all --search Retro in:title --json title,state --limit 1000"

GH_DOUBLE = """#!{python} -I
# A double for gh, written by tools/scratch_sweep_tests.py for one case. It answers each listing the
# sweep makes from {fixture}, keyed by its arguments joined by spaces, and records every call in
# {calls}. A key whose value is "fail" exits 1, as gh does when it cannot reach GitHub, after
# printing an empty list, so only the exit status says the listing failed; an unknown call exits 97.
import json, sys
key = " ".join(sys.argv[1:])
with open({calls!r}, "a") as f:
    f.write(key + "\\n")
answers = json.load(open({fixture!r}))
if key not in answers:
    print("gh double: unexpected call: " + key, file=sys.stderr)
    sys.exit(97)
if answers[key] == "fail":
    print("[]")
    print("gh double: could not reach GitHub", file=sys.stderr)
    sys.exit(1)
print(json.dumps(answers[key]))
"""

# A tar that leaves the last name out of the archive it writes, as a tar that skipped a file would,
# and passes every other call to the real one.
TAR_DROPPING = """#!{python} -I
import os, sys
args = sys.argv[1:]
if args and args[0] == "-czf":
    args = args[:-1]
os.execv({tar!r}, [{tar!r}, *args])
"""


def noon(date: datetime.date) -> float:
    return datetime.datetime.combine(date, datetime.time(12)).timestamp()


class Case(unittest.TestCase):
    """One throwaway repository, its .scratch/ tree and a gh double."""

    def setUp(self):
        scratch = tempfile.TemporaryDirectory(prefix="scratch-sweep-")
        self.addCleanup(scratch.cleanup)
        self.scratch = pathlib.Path(scratch.name).resolve()
        self.bin = self.scratch / "bin"
        self.repo = self.scratch / "repo"
        self.outside = self.scratch / "outside"
        for directory in (self.bin, self.repo, self.outside, self.scratch / "home"):
            directory.mkdir(parents=True)
        for tool in TOOLS:
            found = shutil.which(tool)
            if found is None and tool == "gzip":
                continue
            self.assertIsNotNone(found, f"{tool} is not on PATH")
            (self.bin / tool).symlink_to(found)
        config = self.scratch / "gitconfig"
        config.write_text("[user]\n\tname = Case\n\temail = case@example.invalid\n"
                          "[init]\n\tdefaultBranch = main\n[gc]\n\tauto = 0\n"
                          "[maintenance]\n\tauto = false\n")
        self.env = {
            "PATH": str(self.bin),
            "HOME": str(self.scratch / "home"),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": str(config),
            "LC_ALL": "C",
        }
        self.fixture = self.scratch / "gh.json"
        self.calls = self.scratch / "gh-calls"
        gh = self.bin / "gh"
        gh.write_text(GH_DOUBLE.format(python=sys.executable, fixture=str(self.fixture),
                                       calls=str(self.calls)))
        gh.chmod(0o755)
        self.now = time.time()
        self.today = datetime.date.today()
        self.git("init", "-q")
        shutil.copyfile(ROOT / ".gitignore", self.repo / ".gitignore")
        self.write(".scratch/sitting/notes.md", "tracked notes\n", days=0)
        self.git("add", ".gitignore", ".scratch/sitting/notes.md")
        self.git("commit", "-q", "-m", "The ignore list and a tracked file of the archive")
        self.answer({PRS: [], OPEN_ISSUES: [], OVERNIGHTS: [], RETROS: []})

    # --- building the tree --------------------------------------------------------------------

    def git(self, *args):
        done = subprocess.run(["git", *args], cwd=self.repo, env=self.env, capture_output=True,
                              text=True, check=False)
        self.assertEqual(0, done.returncode, f"git {' '.join(args)}: {done.stderr}")
        return done.stdout

    def day(self, n: int) -> datetime.date:
        return self.today - datetime.timedelta(days=n)

    def write(self, rel, text, days=None, at=None, base=None):
        """A file under the repository (or base) whose mtime is `days` ago, or `at`."""
        path = (base or self.repo) / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        stamp = at if at is not None else self.now - days * DAY
        os.utime(path, (stamp, stamp))
        return path

    def log(self, rel, size, days=None, at=None):
        return self.write(f"{LOG}/{rel}", "x" * size, days=days, at=at)

    def answer(self, answers):
        self.fixture.write_text(json.dumps(answers))

    def sweep(self, *args):
        done = subprocess.run([sys.executable, "-I", str(SCRIPT), *args], cwd=self.repo,
                              env=self.env, capture_output=True, text=True, check=False)
        return done.returncode, done.stdout, done.stderr

    # --- reading the result -------------------------------------------------------------------

    @staticmethod
    def acted(output):
        """{label: line} of each delete or pack line in the listing."""
        found = {}
        for line in output.splitlines():
            m = re.match(r"^  (delete|pack) (\S+)", line)
            if m:
                found[(m.group(1), m.group(2))] = line
        return found

    @staticmethod
    def listing(output):
        """The listing's lines: from the first rule heading to the last rule total."""
        lines = output.splitlines()
        first = next(i for i, l in enumerate(lines) if l.startswith("rule 1, "))
        last = max(i for i, l in enumerate(lines) if re.match(r"^rule 3 (frees|packs) ", l))
        return lines[first:last + 1]

    def exists(self, rel):
        return os.path.lexists(self.repo / rel)

    def tar_list(self, archive):
        done = subprocess.run(["tar", "-tzf", str(archive)], env=self.env, capture_output=True,
                              text=True, check=False)
        self.assertEqual(0, done.returncode, done.stderr)
        return {line.rstrip("/").removeprefix("./") for line in done.stdout.splitlines()}


class TheSweepListsAndActsOnWhatEachRuleHolds(Case):
    """Acceptance 1: the fixture tree the ticket names, dry and then applied."""

    def build(self):
        cold, shut, still = self.day(5), self.day(6), self.day(30)
        self.cold, self.shut, self.still = cold.isoformat(), shut.isoformat(), still.isoformat()
        # Rule 1: a cache nothing open names, holding a link to a file outside the repository, and
        # one an open pull request's branch names. issue-4170's branch does not name issue-417. The
        # kept cache was last written on the cold night's day, so only its being rule 1's keeps it
        # out of the night's archive.
        self.log("issue-417-schema668/.terraform/providers/p.bin", 3000, days=2)
        self.target = self.write("target.txt", "the link's target\n", days=0, base=self.outside)
        (self.repo / LOG / "issue-417-schema668" / "link").symlink_to(self.target)
        self.log("issue-342-review-home/.nuget/packages/x.nupkg", 4000, at=noon(cold))
        # A link as an entry, stamped on the cold night's day, whose target holds a NuGet home sixty
        # days old: never an entry, so neither deleted as a cache nor packed with the night.
        self.write("cachey/.nuget/old.bin", "y" * 10, days=60, base=self.outside)
        (self.repo / LOG / "issue-500-link").symlink_to(self.outside / "cachey")
        os.utime(self.repo / LOG / "issue-500-link", (noon(cold),) * 2, follow_symlinks=False)
        # Rule 2: the cold night, closed with a Retro; one whose Overnight issue is open, thirty
        # days old; one closed without a Retro, six days old.
        self.log(f"morning-{self.cold}/merge-body.md", 100, at=noon(cold))
        self.log(f"morning-{self.cold}/verify.json", 50, at=noon(cold))
        self.log(f"pending-{self.cold}.replayed.jsonl", 40, at=noon(cold))
        self.log("issue-10-implement.txt", 200, at=noon(cold))
        self.log("report-body.md", 60, at=noon(cold))
        self.log("research/issue-10-notes.md", 70, at=noon(cold))
        self.log("1.1-implement.txt", 30, at=noon(cold))  # no night's prefix: kept
        self.log(f"morning-{self.shut}/merge-body.md", 10, at=noon(shut))
        self.log("issue-11-implement.txt", 80, at=noon(shut))
        self.log(f"morning-{self.still}/merge-body.md", 10, at=noon(still))
        self.log(f"pending-{self.still}.jsonl", 10, at=noon(still))
        # Rule 3: a stale session directory holding a link to a kept directory; a fresh one; and
        # the tracked file, set old, under a directory the ignore list opens.
        self.write("old-session/a.txt", "z" * 500, days=30, base=self.repo / ".scratch")
        self.target2 = self.write("kept-dir/target2.txt", "kept\n", days=0, base=self.outside)
        (self.repo / ".scratch" / "old-session" / "link").symlink_to(self.outside / "kept-dir")
        os.utime(self.repo / ".scratch/old-session/link", (self.now - 30 * DAY,) * 2, follow_symlinks=False)
        self.write("new-session/b.txt", "fresh\n", days=1, base=self.repo / ".scratch")
        os.utime(self.repo / ".scratch/sitting/notes.md", (self.now - 60 * DAY,) * 2)
        self.answer({
            PRS: [{"headRefName": "task/issue-342-fix"}, {"headRefName": "task/issue-4170-other"}],
            OPEN_ISSUES: [{"title": f"Apply Q1 of Overnight {self.cold} to #1349"},
                          {"title": f"Overnight {self.still}"}],
            OVERNIGHTS: [{"title": f"Overnight {self.cold}", "state": "CLOSED"},
                         {"title": f"Apply Q1 of Overnight {self.cold} to #1349", "state": "OPEN"},
                         {"title": f"Overnight {self.still}", "state": "OPEN"},
                         {"title": f"Overnight {self.shut}", "state": "CLOSED"}],
            RETROS: [{"title": f"Retro {self.cold}: what cost time", "state": "OPEN"},
                     {"title": f"Apply Q2 of Retro {self.shut}", "state": "OPEN"},
                     {"title": "retro: build the workflow script", "state": "CLOSED"}],
        })

    def test_a_dry_run_lists_the_unreferenced_cache_the_cold_night_and_the_stale_directory(self):
        self.build()
        code, out, err = self.sweep()

        self.assertEqual(0, code, out + err)
        acted = self.acted(out)
        self.assertEqual({("delete", "issue-417-schema668"), ("pack", self.cold),
                          ("delete", ".scratch/old-session")}, set(acted), out)
        cache = acted[("delete", "issue-417-schema668")]
        self.assertIn("(3000 bytes)", cache)
        self.assertIn("no open pull request's branch and no open issue's title names issue-417", cache)
        night = acted[("pack", self.cold)]
        self.assertIn("520 bytes", night)
        self.assertIn("5 entries", night)
        self.assertIn(f"a Retro {self.cold} issue exists", night)
        session = acted[("delete", ".scratch/old-session")]
        self.assertIn("500 bytes", session)
        self.assertIn("30 days old", session)
        self.assertTrue(out.splitlines()[-1].startswith("scratch_sweep: dry run: rule 1 would free 3000 bytes, "
                                                        "rule 2 would pack 520 bytes, rule 3 would free 500 bytes"),
                        out)
        for rel in (f"{LOG}/issue-417-schema668", f"{LOG}/morning-{self.cold}", ".scratch/old-session"):
            self.assertTrue(self.exists(rel), f"a dry run removed {rel}")
        self.assertFalse(self.exists(f"{LOG}/archive"), "a dry run wrote an archive")

    def test_apply_deletes_and_packs_those_alone_and_the_archive_lists_the_nights_paths(self):
        self.build()
        _, dry, _ = self.sweep()
        code, out, err = self.sweep("--apply")

        self.assertEqual(0, code, out + err)
        self.assertEqual(self.listing(dry), self.listing(out), "--apply printed another listing")
        for rel in (f"{LOG}/issue-417-schema668", ".scratch/old-session", f"{LOG}/morning-{self.cold}",
                    f"{LOG}/pending-{self.cold}.replayed.jsonl", f"{LOG}/issue-10-implement.txt",
                    f"{LOG}/report-body.md", f"{LOG}/research/issue-10-notes.md"):
            self.assertFalse(self.exists(rel), f"{rel} is still there")
        archive = self.repo / LOG / "archive" / f"{self.cold}.tar.gz"
        self.assertEqual({f"morning-{self.cold}", f"morning-{self.cold}/merge-body.md",
                          f"morning-{self.cold}/verify.json", f"pending-{self.cold}.replayed.jsonl",
                          "issue-10-implement.txt", "report-body.md", "research/issue-10-notes.md"},
                         self.tar_list(archive))
        for rel in (f"{LOG}/issue-342-review-home/.nuget/packages/x.nupkg", f"{LOG}/1.1-implement.txt",
                    f"{LOG}/issue-11-implement.txt", f"{LOG}/morning-{self.shut}/merge-body.md",
                    f"{LOG}/morning-{self.still}/merge-body.md", f"{LOG}/pending-{self.still}.jsonl",
                    ".scratch/new-session/b.txt"):
            self.assertTrue(self.exists(rel), f"{rel} was removed")
        self.assertEqual("tracked notes\n", (self.repo / ".scratch/sitting/notes.md").read_text())
        self.assertEqual("the link's target\n", self.target.read_text())
        self.assertEqual("kept\n", self.target2.read_text())
        self.assertTrue((self.repo / LOG / "issue-500-link").is_symlink())
        self.assertTrue((self.outside / "cachey/.nuget/old.bin").exists())
        self.assertEqual("", self.git("status", "--porcelain"))
        last = out.splitlines()[-1]
        m = re.match(r"^scratch_sweep: applied: 3 of 3 done; \.scratch/overnight/log/ was (\d+) bytes, now (\d+) bytes",
                     last)
        self.assertIsNotNone(m, out)
        self.assertGreater(int(m.group(1)), int(m.group(2)))


class AGuardRefusesBeforeAnythingGoes(Case):
    """Acceptance 2: a candidate git does not confirm ignored, or finds tracked, refuses the run."""

    def candidates(self):
        self.log("issue-417-schema668/.terraform/p.bin", 30, days=2)
        self.write("old-session/a.txt", "z", days=30, base=self.repo / ".scratch")

    def test_a_tracked_candidate_refuses_the_run_naming_it_and_deletes_nothing(self):
        self.candidates()
        self.git("add", "-f", ".scratch/old-session/a.txt")
        self.git("commit", "-q", "-m", "A file the ignore list does not open, tracked anyway")
        os.utime(self.repo / ".scratch/old-session/a.txt", (self.now - 30 * DAY,) * 2)

        code, out, _ = self.sweep("--apply")

        self.assertEqual(1, code, out)
        self.assertIn(".scratch/old-session is tracked", out.splitlines()[-1])
        self.assertTrue(self.exists(f"{LOG}/issue-417-schema668/.terraform/p.bin"), out)
        self.assertTrue(self.exists(".scratch/old-session/a.txt"), out)

    def test_a_candidate_the_ignore_list_does_not_cover_refuses_the_run_naming_it(self):
        self.candidates()
        text = (self.repo / ".gitignore").read_text()
        self.assertIn(".scratch/*/log/\n", text, "the premise: the ignore list closes each log/")
        (self.repo / ".gitignore").write_text(text.replace(".scratch/*/log/\n", ""))

        code, out, _ = self.sweep("--apply")

        self.assertEqual(1, code, out)
        self.assertIn(f"{LOG}/issue-417-schema668 is not ignored", out.splitlines()[-1])
        self.assertTrue(self.exists(f"{LOG}/issue-417-schema668/.terraform/p.bin"), out)
        self.assertTrue(self.exists(".scratch/old-session/a.txt"), out)


class WhatCannotBeReadRefuses(Case):
    """A directory the sweep cannot list refuses the run (#943 review): read as empty, a fresh file
    inside it would leave a session directory looking old enough to delete."""

    def unreadable(self, rel):
        path = self.repo / rel
        path.chmod(0o000)
        # Registered after the throwaway directory's clean-up, so it runs first and that one can
        # remove the tree.
        self.addCleanup(path.chmod, 0o755)
        try:
            os.listdir(path)
        except PermissionError:
            return
        self.fail(f"the premise: {rel} at mode 000 can still be listed (is this run root?), so the case "
                  "would judge nothing")

    def test_a_stale_directory_holding_one_it_cannot_list_refuses_and_deletes_nothing(self):
        self.write("old-session/a.txt", "z", days=30, base=self.repo / ".scratch")
        self.write("old-session/sub/fresh.txt", "fresh", days=0, base=self.repo / ".scratch")
        self.unreadable(".scratch/old-session/sub")

        code, out, err = self.sweep("--apply")

        self.assertEqual(1, code, out + err)
        last = out.splitlines()[-1] if out else ""
        self.assertTrue(last.startswith("scratch_sweep: refused: "), out + err)
        self.assertIn("Permission denied", last)
        self.assertEqual("", err, "the run ended on a traceback")
        self.assertTrue(self.exists(".scratch/old-session/a.txt"), out)

    def test_a_log_it_cannot_list_refuses_on_its_verdict_line(self):
        self.log("issue-417-schema668/obj/p.bin", 30, days=2)
        self.unreadable(LOG)

        code, out, err = self.sweep()

        self.assertEqual(1, code, out + err)
        self.assertEqual("", err, "the run ended on a traceback")
        self.assertTrue(out.splitlines()[-1].startswith("scratch_sweep: refused: "), out)


class APackRemovesOnlyWhatItsArchiveLists(Case):

    def test_an_archive_lacking_a_path_leaves_the_night_in_place(self):
        old = self.day(20)
        date = old.isoformat()
        self.log(f"morning-{date}/merge-body.md", 10, at=noon(old))
        self.log(f"pending-{date}.jsonl", 10, at=noon(old))
        self.answer({PRS: [], OPEN_ISSUES: [], RETROS: [],
                     OVERNIGHTS: [{"title": f"Overnight {date}", "state": "CLOSED"}]})
        real = os.path.realpath(self.bin / "tar")
        (self.bin / "tar").unlink()
        (self.bin / "tar").write_text(TAR_DROPPING.format(python=sys.executable, tar=real))
        (self.bin / "tar").chmod(0o755)

        code, out, _ = self.sweep("--apply")

        self.assertEqual(1, code, out)
        self.assertIn(f"does not list pending-{date}.jsonl", out.splitlines()[-1])
        self.assertTrue(self.exists(f"{LOG}/morning-{date}/merge-body.md"), out)
        self.assertTrue(self.exists(f"{LOG}/pending-{date}.jsonl"), out)
        self.assertEqual([], os.listdir(self.repo / LOG / "archive"), "a partial archive was left")


class TheTrackerIsReadClosed(Case):
    """A gh that cannot answer, or a listing as long as its limit, refuses: nothing open was seen."""

    def test_a_gh_that_fails_refuses_and_deletes_nothing(self):
        self.log("issue-417-schema668/obj/p.bin", 30, days=2)
        self.answer({PRS: "fail", OPEN_ISSUES: [], OVERNIGHTS: [], RETROS: []})

        code, out, _ = self.sweep("--apply")

        self.assertEqual(1, code, out)
        self.assertTrue(out.splitlines()[-1].startswith("scratch_sweep: refused: gh pr list"), out)
        self.assertTrue(self.exists(f"{LOG}/issue-417-schema668/obj/p.bin"))

    def test_a_listing_as_long_as_its_limit_refuses(self):
        self.log("issue-417-schema668/bin/p.bin", 30, days=2)
        self.answer({PRS: [], OPEN_ISSUES: [{"title": f"t{n}"} for n in range(1000)],
                     OVERNIGHTS: [], RETROS: []})

        code, out, _ = self.sweep("--apply")

        self.assertEqual(1, code, out)
        self.assertIn("its limit", out.splitlines()[-1])
        self.assertTrue(self.exists(f"{LOG}/issue-417-schema668/bin/p.bin"))


class AgeDecidesWhatNothingElseDoes(Case):

    def test_an_old_cache_goes_though_an_open_pull_request_names_it(self):
        self.log("issue-342-review-home/.local/share/x", 10, days=20)
        self.answer({PRS: [{"headRefName": "task/issue-342-fix"}], OPEN_ISSUES: [], OVERNIGHTS: [], RETROS: []})

        code, out, _ = self.sweep()

        self.assertEqual(0, code, out)
        line = self.acted(out)[("delete", "issue-342-review-home")]
        self.assertIn("20 days old, more than 14", line)
        self.assertNotIn("no open pull request", line)

    def test_a_closed_night_with_no_retro_is_packed_once_older_than_fourteen_days(self):
        old = self.day(20)
        date = old.isoformat()
        self.log(f"morning-{date}/merge-body.md", 10, at=noon(old))
        self.log(f"pending-{date}.jsonl", 10, at=noon(old))
        (self.repo / LOG / "archive").mkdir()
        (self.repo / LOG / "archive" / f"{date}.tar.gz").write_text("an earlier pack\n")
        self.answer({PRS: [], OPEN_ISSUES: [], RETROS: [],
                     OVERNIGHTS: [{"title": f"Overnight {date}", "state": "CLOSED"}]})

        code, out, err = self.sweep("--apply")

        self.assertEqual(0, code, out + err)
        line = self.acted(out)[("pack", date)]
        self.assertIn("the night is 20 days old, more than 14", line)
        self.assertEqual("an earlier pack\n", (self.repo / LOG / "archive" / f"{date}.tar.gz").read_text())
        self.assertEqual({f"morning-{date}", f"morning-{date}/merge-body.md", f"pending-{date}.jsonl"},
                         self.tar_list(self.repo / LOG / "archive" / f"{date}-2.tar.gz"))

    def test_a_night_with_an_open_overnight_issue_is_never_packed(self):
        old = self.day(40)
        date = old.isoformat()
        self.log(f"morning-{date}/merge-body.md", 10, at=noon(old))
        self.answer({PRS: [], OPEN_ISSUES: [], RETROS: [{"title": f"Retro {date}", "state": "CLOSED"}],
                     OVERNIGHTS: [{"title": f"Overnight {date}", "state": "OPEN"}]})

        code, out, _ = self.sweep("--apply")

        self.assertEqual(0, code, out)
        self.assertEqual({}, self.acted(out))
        self.assertIn(f"Overnight {date} is open", out)
        self.assertTrue(self.exists(f"{LOG}/morning-{date}/merge-body.md"))


    def test_a_night_with_no_overnight_issue_is_never_packed(self):
        old = self.day(40)
        date = old.isoformat()
        self.log(f"morning-{date}/merge-body.md", 10, at=noon(old))
        self.answer({PRS: [], OPEN_ISSUES: [], RETROS: [{"title": f"Retro {date}", "state": "CLOSED"}],
                     OVERNIGHTS: [{"title": f"Overnight {self.day(41).isoformat()}", "state": "CLOSED"}]})

        code, out, _ = self.sweep("--apply")

        self.assertEqual(0, code, out)
        self.assertEqual({}, self.acted(out))
        self.assertIn(f"no issue is titled Overnight {date}", out)
        self.assertTrue(self.exists(f"{LOG}/morning-{date}/merge-body.md"))


class ItsArguments(Case):

    def test_an_unknown_argument_exits_2_and_asks_nothing(self):
        self.log("issue-417-schema668/obj/p.bin", 30, days=2)
        code, _, _ = self.sweep("--delete")
        self.assertEqual(2, code)
        self.assertFalse(self.calls.exists())
        self.assertTrue(self.exists(f"{LOG}/issue-417-schema668/obj/p.bin"))


if __name__ == "__main__":
    runner.main()
