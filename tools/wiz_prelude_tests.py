#!/usr/bin/env python3
"""Test companion for tools/wiz_prelude.sh, the wiz skill's prelude. Owner: integrator.

Run: python3 -I tools/wiz_prelude_tests.py

Built in #1010. Every Bash call of a sitting used to repeat the prelude by hand from a block in
.claude/skills/wiz/SKILL.md. In sitting D one call left out its Docker PATH line and
tools/scripts/platform-tfvars.sh failed on docker-credential-desktop, and at midnight UTC its
`date -u +%F` moved the record and bundle paths to the next day mid-sitting. Now every call sources
one file, and the file names the record and the bundle after the date Stage 0 pinned, refusing to
run without one.

**What runs is the script itself.** The prelude finds the repository from git, as the skill's line
does, so each case makes a throwaway git repository, copies the tracked .gitignore,
tools/wiz_prelude.sh, tools/aws-project.env, infra/envs/poc/cell.env and tools/wiz_redact.py into it whole, and starts /bin/bash there, the shell
the Bash tool runs (#183), which on macOS is 3.2. The environment is built, not inherited: PATH is
the directories of git and python3 and the system's own, HOME is inside the case's directory, and
git reads no configuration of the machine's.

**The skill's text.** `SkillHoldsNoCopy` reads the wiz skill's two files from this checkout and holds
that no line of the prelude's commands is copied into them, so the file stays the one copy.

**Row 2's number (#1088).** D2's `awk` and `grep` count the sitting browser's lines and the skill
writes the tokens they match by hand, so renaming a token left them printing 0 sign-outs on a roll
that signed the browser out, and the row read as failed. `SkillCountsTheWatchsLines` reads the tokens,
the log's name and the watch's flags from tests/e2e/SittingBrowser/, builds a log out of those tokens,
and runs the skill's own two lines over it through the prelude.

**A stop before the watch's first line (#1135).** The watch writes no line for its first interval, so
`SkillCountsTheWatchsLines` runs the confirm's own block and then the two lines over what it leaves:
a count of 0, an earlier attempt's log kept whole, and a log as private as the one the watch creates.

**Stage 0's lines in the record (#1139).** `SkillRecordsStage0sLines` runs the skill's `pmset` and
preflight lines as written, against doubles, and reads the record for each line's command, output and
verdict; the plan list's cases read its first record line the same way. Rule 6 says the record holds
every command and every output, and a bare pipeline keeps that only by echoing itself.

**Which authority the System keychain holds (#1140).** A name matches an older authority left there by
`certs.sh --new-ca`, and the login keychain's copy satisfies `security verify-cert`, so
`SkillMatchesTheAuthorityByFingerprint` runs Stage 0's CA line against a double of `security` that keeps
each keychain apart and the real openssl on certificates made for the case. The expected hashes come
from the certificate's own bytes, not from the line's openssl and sed.

**The plans a confirm reads (#1136).** The route's plan list reads a saved file, and N's plans saved
none. `SkillSavesThePlansItsConfirmsRead` runs N's two blocks and the list through the prelude against
a double of terraform, runs the list over a refresh-only plan's shape, and reads the prose that joins
them: the blocks do not themselves say that the list leads the confirm or that a declined one cleans up.

**The list's verdict (#1137).** A failed read prints no rows, as a plan with no changes does, so the list
ends on a verdict line. The same class runs the line against doubles that fail, print what is not JSON,
print a state file's keys and print a plan terraform marked errored, each of which must name the failure,
and against a plan with no changes, which must not.

**A lost `claude` (#1138).** D10 restores D2's copy and posts on #348, so sitting C has its own way out
and the new session keeps the lost sitting's pin. `SkillGivesEachSittingItsOwnWayOutOfALostClaude` holds
the route's wording, not a run: the route itself has not been run (#1094).

**N's `init` under a guard, and a test user's password (#760).** In the sitting of 2026-11-02 and
2026-11-03 N's `init` exited 1 on "Backend configuration changed" over a cache that lacked a `region`,
and run with `-reconfigure` unguarded it would follow a moved key to empty state. `GuardedInit` runs
`shown guarded_init <root>` as N's step 2 does, on a root made for each case and against a double of
terraform, through every branch the decision on #760 lists: no cached backend, a match, a difference,
a value that cannot be read, and a failed `init`; on each, neither bucket's name reaches the terminal
or the record. The same sitting asked three times for alice's password and got an improvised
`aws ssm get-parameter | pbcopy`. `WizPassword` runs `wiz_password <user>` against doubles of `aws`,
`pbcopy` and `sleep`: the parameter is the one the identity module names, the password reaches the
clipboard and nothing else, the clipboard is emptied after 45 seconds by a job that does not hold the
call's output open, and a failed read touches the clipboard not at all.

**Sitting D's levers and drafts (#1205, #1216).** The run of 2026-11-14 found four gaps in `d.md` by failing:
D6 gave no launch time, a driver fixed mid-run had no route, D1's `Value` reads came back elided and
D7 asked for lines its test never prints. `SkillRunsSittingDsLeversAndDrafts` holds D6 to the driver's
`LaunchLine` and to flags `tools/wiz_d6.sh` takes, on the file the row's run writes, and holds D6's run
to the suite's console runner, which passes the driver's standard output to that file; each row's run to
the output file `tools/wiz_row_post.py` reads; D1's `Value` reads to `--output text`, with the
redactor's own elision of a JSON `Value` as the reason; and the worktree route to `SPA_E2E_OUTPUTS`
as `DeployedStack.cs` names it. It holds the wording and the names, not a run: D runs on a cell.

**D0's login kinds (#1199).** The sitting of 2026-11-13 met rows 5 and 7's hold timing out at the
provider's form only at D5, after the cutover, and D0 read `login-prompt` and went on.
`SkillProvesD0sLoginKinds` reads D0's `--filter-class` and holds that tests/e2e/Deployed declares the
class with exactly the two facts D0 names, that the step sets the switch `StackSwitch.cs` reads, keeps
its flags before any `--`, runs after D0's reads and before its post, and reads its verdict from the
summary, since an all-skipped run exits 0; and that D0's retry is one `reload`, with the sitting
browser's own verbs and `signed-in` token, and every failed D0 a rule 7 stop that offers D10.

**Ctrl-C under the wrappers (#2022).** Ctrl-C goes to the whole foreground group, and with the filters
of `shown` and `captured` gone, Terraform's next write would kill it before it saved its state (#1993).
`FiltersOutliveCtrlC` runs each wrapper over a stand-in that interrupts its own process group and goes on
writing, in a session of the case's own, so the signal never reaches this test runner. It is a stand-in,
not Terraform at a terminal.

**The bastion in sitting D and from nothing (#1395).** `deploy.sh` and `tunnel.sh` refuse a platform
root without `bastion = true` (#1168), and Stage 0 took the bastion's keys for G6 inputs while N
step 3 wrote neither. `SkillAdmitsTheBastionToSittingD` runs Stage 0's own check against the tree's
example and a file holding every key `platform-tfvars.sh` writes, read from the script: it lists no G6
key there and still lists a continuity key set beside them. It holds N step 3 to `--bastion` in both
forms, step 4's count to the bastion's service, D0 and D2 to the bastion's two keys, and C1 to the
bastion's task as the hop.

**Walk 3 on #1359 (#1654).** #244's "Secret rotation walked" box is ticked on its walk at `71d8602`, and
#1359 carries the walk again across both notes, but Stage 0 read no box of #1359, so walk 3 was never
offered. `SkillOffersEachWalkOnItsOwnTicket` runs Stage 0's loop and its "Offering W's walks" block as
written, against a double of `gh` over fixture tickets whose box lines are the tracker's: walk 3 is
offered on #1359's box alone, to both notes and to #1359, and the other walks on #244's.

**Sitting E's order and the tunnels' keepalive (#1940).** The guide put row 9, which cuts the shell's
entry to two fragments, inside row 6's managed-login hour, and row 6 uses the entry's last fragment again
after the hour: the row failed on a state the guide had made. `SkillKeepsRow6sHourFreeOfFragmentWrites`
reads which steps e.md puts inside the hour and holds that none of them writes the shell's fragment list,
that E9's first step waits for row 6 to end, and that the opening runs E6, E9 and E11 in that order.
Session Manager ends a session idle for 20 minutes, so `SkillHoldsItsTunnelsOpenWhileIdle` holds every
command of sittings C, D and E that starts a tunnel to `--keepalive` under 1200 seconds. Both hold the
wording, not a run: no sitting has run this order yet.

**The running images' findings (#2092).** c.md's stage S reads ECR's scan findings on what a standing cell
runs. `SkillReadsTheRunningImagesFindings` runs its block as written, through the prelude, against a double
of `aws`: a digest with no completed scan is named as not scanned, a failed read stops with no verdict, and
the four reads are the only calls it makes.

Checkout inputs: .claude/skills/wiz/*.md .gitignore infra/envs/poc/platform/terraform.tfvars.example tools/scripts/poc/platform-tfvars.sh infra/modules/idp-cognito/main.tf tests/e2e/Program.cs tests/e2e/Deployed/LoginKindsTests.cs tests/e2e/Stack/StackSwitch.cs tests/e2e/Stack/RollingDeployLoop.cs tests/e2e/Stack/ContinuityObserver.cs tests/e2e/Stack/DeployedStack.cs tools/wiz_d6.sh tools/wiz_row_post.py tools/wiz_redact.py tools/scripts/cell_documents.py tests/e2e/SittingBrowser/Observations.cs tests/e2e/SittingBrowser/ObservationLine.cs tests/e2e/SittingBrowser/SittingBrowser.cs tests/e2e/SittingBrowser/SittingCommand.cs
"""
from __future__ import annotations

import datetime
import hashlib
import json
import os
import pathlib
import re
import shutil
import signal
import ssl
import stat
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
PRELUDE = ROOT / "tools" / "wiz_prelude.sh"
# .gitignore is the checkout's own, copied whole rather than restated, so the case reads the rule
# that keeps the pin, the record and the bundle out of git: .scratch/sitting/ is tracked, its log/
# is not (CODING_STANDARDS.md, "A guard reads the thing it guards").
COPIED = (".gitignore", "tools/wiz_prelude.sh", "tools/aws-project.env", "infra/envs/poc/cell.env",
          "tools/wiz_redact.py")
SKILL = ROOT / ".claude" / "skills" / "wiz"
SKILL_FILES = (SKILL / "SKILL.md", SKILL / "c.md", SKILL / "d.md", SKILL / "a-and-b.md")
# The skill a sitting runs by: the main file, then sittings C and D, which #1198 moved beside it.
SKILL_TEXT = "".join(path.read_text() for path in SKILL_FILES[:3])
PIN = ".scratch/sitting/log/date"
SOURCE = ". tools/wiz_prelude.sh"
SITTING_BROWSER = ROOT / "tests" / "e2e" / "SittingBrowser"


def utc_day(offset: int = 0) -> str:
    return (datetime.datetime.now(datetime.timezone.utc).date() + datetime.timedelta(days=offset)).isoformat()


def tool_path() -> str:
    dirs = []
    for tool in ("git", "python3"):
        found = shutil.which(tool)
        if found is None:
            raise RuntimeError(f"{tool} is not on PATH")
        dirs.append(str(pathlib.Path(found).parent))
    dirs += ["/usr/bin", "/bin"]
    return ":".join(dict.fromkeys(dirs))


class Sitting(unittest.TestCase):
    """A throwaway repository laid out as the main checkout, with the prelude copied in."""

    def setUp(self) -> None:
        self.dir = pathlib.Path(tempfile.mkdtemp(prefix="wiz-prelude-")).resolve()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.repo = self.dir / "repo"
        (self.repo / "tools").mkdir(parents=True)
        for path in COPIED:
            (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / path, self.repo / path)
        empty = self.dir / "gitconfig"
        empty.write_text("")
        self.env = {
            "PATH": tool_path(),
            "HOME": str(self.dir / "home"),
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_CONFIG_GLOBAL": str(empty),
            "LC_ALL": "C",
        }
        (self.dir / "home").mkdir()
        done = subprocess.run(["git", "init", "-q", str(self.repo)], env=self.env, capture_output=True, text=True,
                              timeout=60, check=False)
        self.assertEqual(done.returncode, 0, done.stderr)

    def pin(self, text: str) -> None:
        path = self.repo / PIN
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def bash(self, script: str, cwd: pathlib.Path | None = None) -> subprocess.CompletedProcess:
        return subprocess.run(["/bin/bash", "-c", script], cwd=cwd or self.repo, env=self.env, capture_output=True,
                              text=True, timeout=60, check=False)


class PinnedDate(Sitting):
    def test_a_date_pinned_yesterday_names_the_record_and_the_bundle_not_today(self) -> None:
        yesterday = utc_day(-1)
        self.pin(yesterday + "\n")
        done = self.bash(SOURCE + ' && printf "%s\\n%s\\n" "$R" "$E" && shown echo hello')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.splitlines()[:2],
                         [f".scratch/sitting/log/{yesterday}.log", f".scratch/sitting/log/{yesterday}"])
        log = self.repo / ".scratch" / "sitting" / "log"
        self.assertTrue((log / yesterday).is_dir(), "the bundle directory of the pinned date was not made")
        self.assertEqual((log / f"{yesterday}.log").read_text(), "$ echo hello\nhello\nexit=0\n")
        for day in (utc_day(0), utc_day(1)):
            self.assertFalse((log / day).exists(), f"a bundle directory was made for {day}")
            self.assertFalse((log / f"{day}.log").exists(), f"a record was written for {day}")

    def test_the_prelude_sets_the_profile_region_docker_path_umask_and_spactl(self) -> None:
        self.pin(utc_day(-1) + "\n")
        done = self.bash(SOURCE + ' && printf "%s\\n" "$AWS_PROFILE" "$AWS_REGION" "${PATH%%:*}" "$(umask)"'
                         ' "$(type -t shown)" "$(type -t captured)" "$(type -t spactl)" "${SPACTL-unset}"')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.splitlines(),
                         ["spa-platform", "us-east-2", str(self.dir / "home" / ".docker" / "bin"), "0077",
                          "function", "function", "function", "unset"])

    def test_sitting_browser_runs_the_e2e_project_on_the_sittings_bundle(self) -> None:
        day = utc_day(-1)
        self.pin(day + "\n")
        # dotnet is a function here, so the case reads the words the prelude passes and starts nothing.
        done = self.bash(SOURCE + ' && dotnet() { printf "%s\\n" "$@"; } && sitting_browser login main --app app1')
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.splitlines(),
                         ["run", "--project", "tests/e2e", "--", "sitting-browser", "--bundle",
                          f".scratch/sitting/log/{day}", "login", "main", "--app", "app1"])
        # The two words are the entry point's constants: a rename there has to fail here.
        entry_point = (ROOT / "tests" / "e2e" / "Program.cs").read_text()
        self.assertIn('SittingBrowserCommand = "sitting-browser"', entry_point)
        self.assertIn('BundleOption = "--bundle"', entry_point)

    def test_the_prelude_exports_the_proof_cells_entry_values(self) -> None:
        self.pin(utc_day(-1) + "\n")
        done = self.bash(SOURCE + ' && /usr/bin/env')
        self.assertEqual(done.returncode, 0, done.stderr)
        exported = dict(line.split("=", 1) for line in done.stdout.splitlines() if "=" in line)
        entry = re.findall(r"^(SPA_[A-Z_]+)=(.*)$", (ROOT / "infra" / "envs" / "poc" / "cell.env").read_text(), re.M)
        self.assertGreater(len(entry), 3, "cell.env's keys were not read")
        for name, value in entry:
            self.assertEqual(exported.get(name), value, f"{name} from cell.env is not exported")

    def test_a_call_from_a_subdirectory_runs_at_the_top_level(self) -> None:
        self.pin(utc_day(-1) + "\n")
        (self.repo / "infra").mkdir(exist_ok=True)  # cell.env, copied, already made it
        done = self.bash(". ../tools/wiz_prelude.sh && pwd -P", cwd=self.repo / "infra")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout, f"{self.repo}\n")


class NoPinnedDate(Sitting):
    def assertRefuses(self) -> None:
        done = self.bash(SOURCE + "; echo the call went on")
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("Stage 0", done.stderr)
        self.assertNotIn("the call went on", done.stdout)
        log = self.repo / ".scratch" / "sitting" / "log"
        self.assertFalse(log.exists() and any(p.name != "date" for p in log.iterdir()),
                         "the refused prelude wrote a record or a bundle")

    def test_no_pin_exits_non_zero_naming_stage_0(self) -> None:
        self.assertRefuses()

    def test_a_pin_that_is_not_a_date_exits_non_zero_naming_stage_0(self) -> None:
        for text in ("", "\n", "today\n", "2026-11-4\n", "2026-11-04 extra\n", "2026-11-04\n2026-11-05\n"):
            with self.subTest(pin=text):
                self.pin(text)
                self.assertRefuses()


class NoEntryFile(Sitting):
    def test_a_missing_cell_env_exits_the_call(self) -> None:
        self.pin(utc_day(-1) + "\n")
        (self.repo / "infra" / "envs" / "poc" / "cell.env").unlink()
        done = self.bash(SOURCE + "; echo the call went on")
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("cell.env", done.stderr)
        self.assertNotIn("the call went on", done.stdout)


class StageZeroPins(Sitting):
    def test_pin_writes_todays_utc_date_once_and_the_prelude_reads_it(self) -> None:
        before = utc_day(0)
        done = self.bash("/bin/bash tools/wiz_prelude.sh --pin")
        after = utc_day(0)
        self.assertEqual(done.returncode, 0, done.stderr)
        pinned = (self.repo / PIN).read_text()
        self.assertIn(pinned, (before + "\n", after + "\n"))
        self.assertEqual(done.stdout, f"wiz prelude: the sitting's date is pinned to {pinned.strip()} in {PIN}\n")
        self.assertEqual((self.repo / PIN).stat().st_mode & 0o777, 0o600)
        ignored = subprocess.run(["git", "check-ignore", "-q", PIN], cwd=self.repo, env=self.env, capture_output=True,
                                 text=True, timeout=60, check=False)
        self.assertEqual(ignored.returncode, 0, "the pin is not ignored, so Stage 0's git status would show it")
        later = self.bash(SOURCE + ' && echo "$R"')
        self.assertEqual(later.returncode, 0, later.stderr)
        self.assertEqual(later.stdout, f".scratch/sitting/log/{pinned.strip()}.log\n")

    def test_pin_replaces_an_earlier_sittings_date(self) -> None:
        self.pin("2026-01-01\n")
        done = self.bash("/bin/bash tools/wiz_prelude.sh --pin")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertNotEqual((self.repo / PIN).read_text(), "2026-01-01\n")

    def test_run_without_pin_it_refuses_and_writes_nothing(self) -> None:
        for args in ("", " --pinn", " --pin extra"):
            with self.subTest(args=args):
                done = self.bash("/bin/bash tools/wiz_prelude.sh" + args)
                self.assertEqual(done.returncode, 2, done.stderr)
                self.assertIn("usage", done.stderr)
                self.assertFalse((self.repo / PIN).exists())


class FiltersOutliveCtrlC(Sitting):
    """After Ctrl-C, the filters of `shown` and `captured` read until the command ends (#2022)."""

    ACCOUNT = "123456789012"  # made up
    # A command that takes Ctrl-C as Terraform does: it goes on, writes what it did, and exits 7. bash
    # dies of SIGPIPE on a write nobody reads, as Terraform does. It interrupts only once the record
    # shows both filters reading, and exits only once its stderr line is there, since captured does not
    # wait for that filter; each wait is bounded. The pause is for an unprotected filter to die in: the
    # signal is already pending on it when kill returns, so it dies when it is next scheduled, and 0.3 s
    # is what the Ctrl-C cases in tools/scripts use. A filter that ignores the signal needs no pause,
    # so its length cannot turn a sound wrapper red. The trap marks that the signal came: without one,
    # the cases would pass with the filters unprotected.
    STAND_IN = r"""#!/bin/bash
recorded() { for _ in $(seq 100); do grep -qF -- "$1" "$RECORD" && return; sleep 0.05; done; }
trap 'echo INT >> "$INTERRUPTED"' INT
echo "stdout before"; echo "stderr before" >&2
recorded "stdout before"; recorded "stderr before"
kill -INT 0
sleep 0.3
echo "stderr after: lock released in ACCOUNT" >&2
recorded "stderr after"
echo "stdout after: state saved in ACCOUNT"
exit 7
""".replace("ACCOUNT", ACCOUNT)

    def interrupt(self, call: str) -> tuple[subprocess.CompletedProcess, list[str]]:
        """The call, made over the stand-in in a session of its own; how it ended, and the record's lines."""
        day = utc_day(-1)
        self.pin(day + "\n")
        record = self.repo / ".scratch" / "sitting" / "log" / f"{day}.log"
        stand_in = self.dir / "stand-in.sh"
        stand_in.write_text(self.STAND_IN)
        interrupted = self.dir / "interrupted"
        script = f"{SOURCE} && {call.format(command=f'/bin/bash {stand_in}')}"
        run = subprocess.Popen(["/bin/bash", "-c", script], cwd=self.repo,
                               env={**self.env, "RECORD": str(record), "INTERRUPTED": str(interrupted)},
                               stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                               start_new_session=True,
                               # A runner started in the background ignores SIGINT, and its children with
                               # it, which would leave nothing here to interrupt.
                               preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
        try:
            stdout, stderr = run.communicate(timeout=60)
        finally:
            try:
                os.killpg(run.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):  # nothing is left; macOS says EPERM of a zombie
                pass
            run.wait()
        self.assertTrue(interrupted.exists(), "the stand-in was never interrupted, so this case proves nothing")
        return subprocess.CompletedProcess(script, run.returncode, stdout, stderr), record.read_text().splitlines()

    def test_shown_passes_what_the_command_writes_after_ctrl_c(self) -> None:
        done, record = self.interrupt("shown {command}")
        self.assertIn(f"stderr after: lock released in {self.ACCOUNT}", record)
        self.assertIn(f"stdout after: state saved in {self.ACCOUNT}", record)
        self.assertEqual(record[-1], "exit=7")
        printed = done.stdout.splitlines()
        self.assertIn("stderr after: lock released in <account>", printed)
        self.assertIn("stdout after: state saved in <account>", printed)
        self.assertNotIn(self.ACCOUNT, done.stdout + done.stderr)

    def test_captured_passes_what_the_command_writes_after_ctrl_c(self) -> None:
        """Nothing is asserted of X or of the calling shell's status: that shell ends on the signal.

        On macOS's bash 3.2 this can fail only for the stdout filter. The stderr filter is a process
        substitution, which 3.2 starts with SIGINT ignored: its trap needs bash 5.2 to fail, and the
        reset before the trap needs 5.3."""
        done, record = self.interrupt("X=$(captured {command})")
        self.assertIn(f"stderr after: lock released in {self.ACCOUNT}", record)
        self.assertIn(f"stdout after: state saved in {self.ACCOUNT}", record)
        self.assertEqual(record[-1], "exit=7")
        self.assertIn("stderr after: lock released in <account>", done.stderr.splitlines())
        self.assertNotIn(self.ACCOUNT, done.stderr)


class SkillHoldsNoCopy(unittest.TestCase):
    """The skill describes the prelude and sources it; it never repeats its commands (#1010)."""

    # The commands a hand copy of the old block carried, written out here rather than read from the
    # prelude, so a copy is caught even when the prelude changes.
    SIGNATURES = ("date -u", ".docker/bin", "umask 077;", "aws-project.env && set +a", ". infra/envs/poc/cell.env && set +a", "shown() {", "captured() {",
                  "spactl() {", "sitting_browser() {", "wiz_password() {", "guarded_init() {", "wiz_redact.py --stream; echo", "wiz_redact.py --stream); echo", "git check-ignore -q \"$E/x\"")

    def skill_lines(self) -> list[tuple[str, int, str]]:
        return [(path.name, n, line) for path in SKILL_FILES
                for n, line in enumerate(path.read_text().splitlines(), 1)]

    def test_the_skill_holds_none_of_the_old_blocks_commands(self) -> None:
        for name, n, line in self.skill_lines():
            for signature in self.SIGNATURES:
                self.assertNotIn(signature, line, f"{name}:{n} copies the prelude")

    def test_the_skill_holds_no_line_of_the_prelude(self) -> None:
        commands = set()
        for line in PRELUDE.read_text().splitlines():
            code = line.split(" # ")[0].strip()
            if len(code) >= 16 and not code.startswith("#"):
                commands.add(code)
        self.assertGreater(len(commands), 10, "the prelude's commands were not read")
        for name, n, line in self.skill_lines():
            for code in commands:
                self.assertNotIn(code, line, f"{name}:{n} copies the prelude")


class SkillCountsTheWatchsLines(Sitting):
    """D2's lines decide row 2's number, so they are run over a log made of the source's own tokens (#1088)."""

    def setUp(self) -> None:
        super().setUp()
        source = (SITTING_BROWSER / "Observations.cs").read_text()
        self.tokens = dict(re.findall(r'public const string (\w+Token) = "([^"]+)";', source))
        listed = re.search(r"NavigationTokens = \[([^\]]*)\]", source)
        self.assertIsNotNone(listed, "Observations.cs has no NavigationTokens list")
        self.navigation = [self.tokens[name.strip()] for name in listed.group(1).split(",")]
        browser = (SITTING_BROWSER / "SittingBrowser.cs").read_text()
        self.watch_log = re.search(r'WatchLog = "([^"]+)"', browser).group(1)
        self.skill = SKILL_TEXT.splitlines()

    def skill_line(self, start: str, end: str = "") -> str:
        found = [line for line in self.skill if line.startswith(start) and line.endswith(end)]
        self.assertEqual(len(found), 1, f"SKILL.md should hold one line starting {start!r}, ending {end!r}: {found}")
        return found[0]

    def run_over_log(self, tool: str, tokens: list[str]) -> tuple[list[str], list[str]]:
        """The skill's line for the tool, run through the prelude; the log it read and what it printed."""
        line = self.skill_line(f"shown {tool} ", f'"$E/{self.watch_log}"')
        day = utc_day(-1)
        self.pin(day + "\n")
        bundle = self.repo / ".scratch" / "sitting" / "log" / day
        bundle.mkdir(parents=True, exist_ok=True)
        lines = [f"{token:<{self.token_width()}} 2026-11-07T00:00:{n:02}Z main app=app1 revision=7 instance=i-1"
                 for n, token in enumerate(tokens)]
        (bundle / self.watch_log).write_text("".join(item + "\n" for item in lines))
        done = self.bash(f"{SOURCE} && {line}")
        self.assertEqual(done.returncode, 0, done.stderr)
        return lines, done.stdout.splitlines()

    @staticmethod
    def token_width() -> int:
        return int(re.search(r"TokenWidth = (\d+);", (SITTING_BROWSER / "ObservationLine.cs").read_text()).group(1))

    def test_the_awk_counts_a_repeated_prompt_once_and_nothing_else_as_a_sign_out(self) -> None:
        signed_in, prompt = self.tokens["SignedInToken"], self.tokens["LoginPromptToken"]
        others = [token for token in self.navigation if token not in (signed_in, prompt)]
        # Two sign-outs: a prompt repeated after a failed login is one (#1025 Q3), and every other
        # token in between is missing coverage, which neither counts nor ends a sign-out.
        _, printed = self.run_over_log("awk", [signed_in, prompt, prompt, *others, prompt, signed_in, *others, prompt])
        self.assertEqual(printed, ["2", "exit=0"])

    def test_the_awk_prints_0_on_a_roll_with_no_sign_out(self) -> None:
        # The row posts this number, and a line with nothing on it is not one (#1088).
        signed_in, prompt = self.tokens["SignedInToken"], self.tokens["LoginPromptToken"]
        others = [token for token in self.navigation if token not in (signed_in, prompt)]
        _, printed = self.run_over_log("awk", [signed_in, *others, signed_in])
        self.assertEqual(printed, ["0", "exit=0"])

    def test_the_grep_prints_every_navigation_line_but_signed_in(self) -> None:
        signed_in = self.tokens["SignedInToken"]
        self.assertIn(signed_in, self.navigation)
        lines, printed = self.run_over_log("grep", self.navigation)
        self.assertEqual(printed, [line for line in lines if not line.startswith(signed_in + " ")] + ["exit=0"])

    def confirm_block(self) -> str:
        """The fenced block the confirm runs before the watch, as the skill holds it."""
        blocks = [block for block in re.findall(r"^```bash\n(.*?)^```$", SKILL_TEXT, re.M | re.S)
                  if f'mv "$E/{self.watch_log}"' in block]
        self.assertEqual(len(blocks), 1, f"SKILL.md should hold one block setting the log aside: {blocks}")
        return blocks[0]

    def stop_before_the_first_line(self, earlier: str | None = None) -> pathlib.Path:
        """The confirm's block run through the prelude; the bundle it leaves."""
        day = utc_day(-1)
        self.pin(day + "\n")
        bundle = self.repo / ".scratch" / "sitting" / "log" / day
        bundle.mkdir(parents=True, exist_ok=True)
        if earlier is not None:
            (bundle / self.watch_log).write_text(earlier)
        done = self.bash(f"{SOURCE} && {self.confirm_block()}")
        self.assertEqual(done.returncode, 0, done.stderr)
        return bundle

    def fence(self, tool: str) -> list[str]:
        line = self.skill_line(f"shown {tool} ", f'"$E/{self.watch_log}"')
        done = self.bash(f"{SOURCE} && {line}")
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout.splitlines()

    def test_a_stop_before_the_first_line_counts_0_and_lists_nothing(self) -> None:
        self.stop_before_the_first_line()
        self.assertEqual(self.fence("awk"), ["0", "exit=0"])
        # grep's 1 is "no line matched", the answer here; a missing file would be its 2.
        self.assertEqual(self.fence("grep"), ["exit=1"])

    def test_a_stop_before_the_first_line_does_not_read_or_lose_an_earlier_attempts_log(self) -> None:
        earlier = f"{self.tokens['LoginPromptToken']} 2026-11-06T00:00:00Z main app=app1 revision=7 instance=i-1\n"
        bundle = self.stop_before_the_first_line(earlier)
        self.assertEqual(self.fence("awk"), ["0", "exit=0"])
        kept = [path.read_text() for path in bundle.glob(f"{self.watch_log}.*")]
        self.assertEqual(kept, [earlier])

    def test_the_log_the_confirm_leaves_is_as_private_as_the_one_the_watch_creates(self) -> None:
        # UnixCreateMode applies "when a new file is created", so the watch's append would not narrow a
        # wider one (https://learn.microsoft.com/en-us/dotnet/api/system.io.filestreamoptions.unixcreatemode);
        # the block leans on the prelude's umask.
        bundle = self.stop_before_the_first_line()
        self.assertEqual(stat.S_IMODE((bundle / self.watch_log).stat().st_mode), 0o600)

    def test_the_watch_appends_to_the_log_the_confirm_leaves_and_the_block_comes_first(self) -> None:
        browser = (SITTING_BROWSER / "SittingBrowser.cs").read_text()
        # A log that exists already must not refuse the watch: WritePrivateAsync's other mode is CreateNew.
        self.assertIn('Path.Combine(bundle, WatchLog), line + "\\n", append: true', browser)
        self.assertIn("Mode = append ? FileMode.Append : FileMode.CreateNew", browser)
        text = SKILL_TEXT
        self.assertLess(text.index(self.confirm_block()), text.index("shown sitting_browser watch main "))

    def test_a_line_starts_with_its_token_then_a_space_as_both_read_it(self) -> None:
        source = (SITTING_BROWSER / "ObservationLine.cs").read_text()
        self.assertIn("line.Append(token.PadRight(TokenWidth)).Append(' ')", source)

    def test_the_watch_and_unwatch_lines_use_the_commands_verbs_and_flags(self) -> None:
        source = (SITTING_BROWSER / "SittingCommand.cs").read_text()
        verbs = dict(re.findall(r'public const string (Watch|Unwatch) = "([^"]+)";', source))
        self.skill_line(f"shown sitting_browser {verbs['Unwatch']} ")
        watch = self.skill_line(f"shown sitting_browser {verbs['Watch']} ").split(" # ")[0]
        flags = re.findall(r"--[a-z-]+", watch)
        # Without these two the watch neither clears a provider session that hides a sign-out (#1012)
        # nor logs in again after one, so the count reads low.
        for needed in ("--clear-provider", "--relogin"):
            self.assertIn(needed, flags)
        allowed = re.search(r"\bWatch => \(\[([^\]]*)\]", source)
        self.assertIsNotNone(allowed, "SittingCommand.cs has no shape for watch")
        for flag in flags:
            self.assertIn(f'"{flag}"', allowed.group(1), f"watch refuses {flag}")
            self.assertRegex(source, rf'options\.(ContainsKey|GetValueOrDefault)\("{flag}"\)', f"watch ignores {flag}")


class SkillSavesThePlansItsConfirmsRead(Sitting):
    """The route's plan list reads a saved file, so a confirm it leads needs one (#1136)."""

    def setUp(self) -> None:
        super().setUp()
        self.text = SKILL_TEXT
        self.n_section = self.between("**N, from nothing", "**C4, the gate tags.**")

    def between(self, start: str, end: str) -> str:
        found = re.search(re.escape(start) + r".*?(?=" + re.escape(end) + ")", self.text, re.S)
        self.assertIsNotNone(found, f"SKILL.md has nothing from {start!r} to {end!r}")
        return found.group(0)

    def step(self, number: int) -> str:
        """Step n of N's list, its wrapped lines joined."""
        found = re.search(rf"^{number}\. (.*?)(?=^{number + 1}\. )", self.n_section, re.M | re.S)
        self.assertIsNotNone(found, f"N has no step {number}")
        return " ".join(found.group(1).split())

    def plan_list(self) -> str:
        """The route's plan list, the one line of it in the skill."""
        listed = [line.strip() for line in self.text.splitlines()
                  if "; terraform -chdir=<root> show -json <plan> | python3" in line]
        self.assertEqual(len(listed), 1, f"SKILL.md should hold one plan list: {listed}")
        return listed[0]

    def rotation_rule(self) -> str:
        """Secret rotation's rule 2 note, its wrapped lines joined."""
        return " ".join(self.between("- **Rule 2.** Secret rotation's", "The deletion of the old secret").split())

    def saved_file(self, plan_block: str) -> str:
        saved = re.search(r'-out="(\$P/[^"]+)"', plan_block)
        self.assertIsNotNone(saved, f"N's plan saves no file under $P: {plan_block}")
        return saved.group(1)

    def n_blocks(self) -> list[str]:
        blocks = re.findall(r"^```bash\n(.*?)^```$", self.n_section, re.M | re.S)
        self.assertEqual(len(blocks), 2, f"N should hold its saved plan's two blocks: {blocks}")
        return blocks

    def test_ns_saved_plan_reaches_the_list_and_the_apply_reads_the_same_file(self) -> None:
        plan_block, apply_block = (block.replace("<root>", "infra/envs/poc/idp") for block in self.n_blocks())
        saved = self.saved_file(plan_block)
        plan_list = self.plan_list().replace("<root>", "infra/envs/poc/idp").replace("<plan>", f'"{saved}"')
        self.pin(utc_day(-1) + "\n")
        changes = {"planned_values": {}, "resource_changes": [
            {"address": "aws_cognito_user_pool.main", "change": {"actions": ["create"]}},
            {"address": "aws_kept.same", "change": {"actions": ["no-op"]}},
        ]}
        # A double of terraform that writes the file plan is told to, and refuses a file that is not there.
        double = ("terraform() { shift; case $1 in\n"
                  "plan) for a in \"$@\"; do case $a in -out=*) echo saved > \"${a#-out=}\";; esac; done;;\n"
                  f"show) [ -f \"$3\" ] && printf '%s' '{json.dumps(changes)}';;\n"
                  "apply) test -f \"$3\" && echo \"applied $3\";;\n"
                  "esac; }\n")
        done = self.bash(f"{SOURCE}\n{double}{plan_block}{plan_list}\n{apply_block}"
                         'test ! -e "$P" && echo removed\n')
        self.assertEqual(done.returncode, 0, done.stderr)
        printed = done.stdout.splitlines()
        self.assertIn("create aws_cognito_user_pool.main", printed)
        self.assertNotIn("no-op aws_kept.same", printed)
        directory = printed[0]
        self.assertIn(f"applied {directory}/{saved.removeprefix('$P/')}", printed)
        self.assertEqual(printed[-1], "removed")

    def test_ns_saved_plan_keeps_the_file_in_rule_6s_private_directory(self) -> None:
        self.assertIn('P=$(mktemp -d); echo "$P"', self.n_section)

    def test_ns_list_on_the_saved_file_leads_the_confirm_and_a_declined_one_removes_it(self) -> None:
        prose = " ".join(self.n_section.split())
        saved = self.saved_file(self.n_blocks()[0])
        self.assertIn(f"Run the route's plan list on `\"{saved}\"` and ask for the confirm", prose)
        self.assertIn("A declined confirm removes the directory", prose)

    def test_steps_2_and_4_run_the_saved_plan_and_name_no_bare_plan_or_apply(self) -> None:
        for number in (2, 4):
            step = self.step(number)
            self.assertIn("N's saved plan", step, f"step {number}")
            self.assertNotRegex(step, r"`(plan|apply)`", f"step {number} names a plan with no file")

    def test_secret_rotations_plan_saves_a_file_in_the_walks_private_directory(self) -> None:
        rule = self.rotation_rule()
        self.assertRegex(rule, r'shown terraform -chdir=infra/envs/poc/apps plan -refresh-only [^`]*-out="\$RUN/[^"]+"')
        self.assertIn("plan list", rule)

    def test_secret_rotations_list_reads_the_drift_where_a_refresh_only_plan_reports_its_moves(self) -> None:
        self.assertIn("with `resource_drift` in place of `resource_changes`", self.rotation_rule())
        # The shape of terraform 1.16's show -json on a refresh-only plan with one move: no resource_changes.
        plan = {"planned_values": {},
                "resource_drift": [{"address": "aws_ssm_parameter.client_secret", "change": {"actions": ["update"]}}]}
        self.pin(utc_day(-1) + "\n")
        double = f"terraform() {{ printf '%s' '{json.dumps(plan)}'; }}\n"
        as_written = self.plan_list().replace("<root>", "infra/envs/poc/apps").replace("<plan>", "x")
        written = self.bash(f"{SOURCE}\n{double}{as_written}\n")
        self.assertEqual(written.returncode, 0, written.stderr)
        self.assertEqual(written.stdout.splitlines(), [self.VERDICT_READ],
                         "the line as written reads a refresh-only plan's moves")
        swapped = as_written.replace("resource_changes", "resource_drift")
        done = self.bash(f"{SOURCE}\n{double}{swapped}\n")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout.splitlines(), ["update aws_ssm_parameter.client_secret", self.VERDICT_READ])

    VERDICT_READ = "plan list show exit=0 filter exit=0"

    def run_list(self, double: str) -> tuple[subprocess.CompletedProcess, str]:
        """The list as the skill holds it, against a double of terraform; what it did and the record's text."""
        self.pin(utc_day(-1) + "\n")
        line = self.plan_list().replace("<root>", "infra/envs/poc/apps").replace("<plan>", "x")
        done = self.bash(f"{SOURCE}\n{double}\n{line}\n")
        return done, (self.repo / PIN).with_name(f"{utc_day(-1)}.log").read_text()

    def test_a_failed_show_prints_no_rows_and_a_verdict_naming_it(self) -> None:
        done, record = self.run_list("terraform() { echo 'Error: no such file' >&2; return 3; }")
        self.assertEqual(done.stdout.splitlines(), ["plan list show exit=3 filter exit=1"], done.stderr)
        self.assertEqual(record.splitlines()[1:], ["plan list show exit=3 filter exit=1"])

    def test_output_that_is_not_json_is_the_filters_failure(self) -> None:
        done, _ = self.run_list("terraform() { echo 'not json'; }")
        self.assertEqual(done.stdout.splitlines(), ["plan list show exit=0 filter exit=1"], done.stderr)

    def test_a_state_file_read_as_the_plan_fails_and_leaves_its_values_out_of_the_chat_and_the_record(self) -> None:
        # The keys of terraform 1.16's show -json on a state file, which it reads as readily as a plan.
        state = {"format_version": "1.0", "terraform_version": "1.16.5", "values": {"canary": "canary-secret"}}
        done, record = self.run_list(f"terraform() {{ printf '%s' '{json.dumps(state)}'; }}")
        self.assertEqual(done.stdout.splitlines(), ["plan list show exit=0 filter exit=1"], done.stderr)
        for where in (done.stdout, done.stderr, record):
            self.assertNotIn("canary-secret", where)

    def test_a_plan_terraform_marked_errored_fails_and_lists_none_of_its_partial_changes(self) -> None:
        # terraform 1.16 saves the file of a plan that failed, with these keys, and show -json reads it with exit 0.
        plan = {"planned_values": {}, "errored": True, "complete": False, "resource_changes": [
            {"address": "aws_a.b", "change": {"actions": ["create"]}},
        ]}
        done, record = self.run_list(f"terraform() {{ printf '%s' '{json.dumps(plan)}'; }}")
        self.assertEqual(done.stdout.splitlines(), ["plan list show exit=0 filter exit=2"], done.stderr)
        self.assertEqual(record.splitlines()[1:], ["plan list show exit=0 filter exit=2"])

    def test_a_read_plan_lists_its_changes_and_the_record_holds_them_with_the_verdict(self) -> None:
        plan = {"planned_values": {}, "resource_changes": [
            {"address": "aws_a.b", "change": {"actions": ["delete", "create"]}},
            {"address": "aws_kept.same", "change": {"actions": ["no-op"]}},
        ]}
        done, record = self.run_list(f"terraform() {{ printf '%s' '{json.dumps(plan)}'; }}")
        self.assertEqual(done.stdout.splitlines(), ["delete,create aws_a.b", self.VERDICT_READ], done.stderr)
        self.assertEqual(record.splitlines()[1:], ["delete,create aws_a.b", self.VERDICT_READ])

    def test_the_record_opens_on_the_command_as_it_ran_and_the_chat_is_not_given_it(self) -> None:
        plan = {"planned_values": {}, "resource_changes": []}
        self.pin(utc_day(-1) + "\n")
        line = self.plan_list().replace("<root>", "infra/envs/poc/apps").replace("<plan>", '"$P/n.tfplan"')
        double = f"P=/private/dir\nterraform() {{ echo \"$*\" >&2; printf '%s' '{json.dumps(plan)}'; }}"
        done = self.bash(f"{SOURCE}\n{double}\n{line}\n")
        record = (self.repo / PIN).with_name(f"{utc_day(-1)}.log").read_text().splitlines()
        self.assertEqual(done.stdout.splitlines(), [self.VERDICT_READ], done.stderr)
        self.assertRegex(record[0], r"^\$ terraform -chdir=infra/envs/poc/apps show -json /private/dir/n\.tfplan "
                                    r"\| python3 -I -c 'import json,sys; .*'$")
        self.assertIn("-chdir=infra/envs/poc/apps show -json /private/dir/n.tfplan", done.stderr)

    def test_a_plan_with_no_changes_is_an_empty_list_under_a_passing_verdict(self) -> None:
        plan = {"planned_values": {}, "resource_changes": [{"address": "aws_kept.same", "change": {"actions": ["no-op"]}}]}
        done, _ = self.run_list(f"terraform() {{ printf '%s' '{json.dumps(plan)}'; }}")
        self.assertEqual(done.stdout.splitlines(), [self.VERDICT_READ], done.stderr)

    def test_the_route_makes_any_other_verdict_a_stop(self) -> None:
        self.assertIn("# both 0, or stop:", self.plan_list())
        route = " ".join(self.between("- **Plans (#1090 Q7).**", "- **A lost `claude`").split())
        self.assertIn("any other verdict is a rule 7 stop (#1137)", route)


class SkillRecordsStage0sLines(Sitting):
    """Rule 6's record holds Stage 0's two pipelines and their verdicts, as it holds a `shown` line's (#1139).

    Run as the skill holds them, under the prelude, against doubles of what they read, so no case
    depends on this machine's sleep setting or its preflight.
    """

    def setUp(self) -> None:
        super().setUp()
        self.skill = SKILL_TEXT.splitlines()
        self.pin(utc_day(-1) + "\n")

    def run_line(self, marker: str, double: str = "") -> tuple[subprocess.CompletedProcess, list[str]]:
        """The one skill line naming the pipeline; what it did and the record's lines."""
        found = [line for line in self.skill if marker in line]
        self.assertEqual(len(found), 1, f"SKILL.md should hold one line with {marker!r}: {found}")
        done = self.bash(f"{SOURCE}\n{double}\n{found[0]}\n")
        return done, (self.repo / PIN).with_name(f"{utc_day(-1)}.log").read_text().splitlines()

    def pmset(self, row: str) -> tuple[subprocess.CompletedProcess, list[str]]:
        double = f"pmset() {{ printf '%s\\n' 'Currently in use:' '{row}' ' hibernatemode 3'; }}"
        return self.run_line("; pmset -g | awk", double)

    def preflight(self, row: str, code: int) -> tuple[subprocess.CompletedProcess, list[str]]:
        script = self.repo / "tools" / "preflight.sh"
        script.write_text(f"#!/bin/bash\nprintf '%s\\n' 'ok    AWS account' '{row}'\nexit {code}\n")
        script.chmod(0o755)
        return self.run_line("; tools/preflight.sh | awk")

    def test_the_sleep_line_records_its_command_its_row_and_its_verdict(self) -> None:
        done, record = self.pmset(" sleep                0 (sleep prevented by Claude)")
        self.assertEqual(done.stdout.splitlines(), [" sleep                0 (sleep prevented by Claude)", "sleep exit=0"],
                         done.stderr)
        self.assertEqual(len(record), 3, record)
        self.assertRegex(record[0], r"""^\$ pmset -g \| awk '\$1=="sleep" \{.*\}'$""")
        self.assertEqual(record[1:], [" sleep                0 (sleep prevented by Claude)", "sleep exit=0"])

    def test_system_sleep_on_is_a_failing_verdict_in_the_record(self) -> None:
        done, record = self.pmset(" sleep                1")
        self.assertEqual(done.stdout.splitlines()[-1], "sleep exit=1", done.stderr)
        self.assertEqual(record[-1], "sleep exit=1")

    def test_no_sleep_row_is_a_failing_verdict_in_the_record(self) -> None:
        done, record = self.pmset(" standby              1")
        self.assertEqual(done.stdout.splitlines(), ["sleep exit=1"], done.stderr)
        self.assertEqual(record[1:], ["sleep exit=1"])

    def test_the_preflight_line_records_its_command_its_rows_and_its_verdict(self) -> None:
        row = "ok    Container engine  docker server 29"
        done, record = self.preflight(row, 0)
        self.assertEqual(done.stdout.splitlines(), ["ok    AWS account", row, "preflight exit=0 engine exit=0"], done.stderr)
        self.assertEqual(len(record), 4, record)
        self.assertRegex(record[0], r"""^\$ tools/preflight\.sh \| awk '\{print\} /Container engine/ .*'$""")
        self.assertEqual(record[1:], ["ok    AWS account", row, "preflight exit=0 engine exit=0"])

    def test_the_preflight_verdict_keeps_each_exit_apart_in_the_record(self) -> None:
        done, record = self.preflight("later Container engine  no engine", 3)
        self.assertEqual(done.stdout.splitlines()[-1], "preflight exit=3 engine exit=1", done.stderr)
        self.assertEqual(record[-1], "preflight exit=3 engine exit=1")

    def test_the_awk_program_recorded_is_the_one_that_ran(self) -> None:
        # The recorded text comes from the variable the pipeline runs, so a double of awk can compare them.
        double = ("awk() { echo \"$1\" >&2; command awk \"$1\"; }\n"
                  "pmset() { echo ' sleep 0'; }")
        done, record = self.run_line("; pmset -g | awk", double)
        self.assertEqual(record[0], f"$ pmset -g | awk '{done.stderr.strip()}'")


class SkillMatchesTheAuthorityByFingerprint(Sitting):
    """Stage 0 passes only on the current authority in the System keychain, not on its name (#1140)."""

    SYSTEM = "/Library/Keychains/System.keychain"
    LOGIN = "~/Library/Keychains/login.keychain-db"
    CERT = ".certs/spa-platform-poc-ca.pem"

    @classmethod
    def setUpClass(cls) -> None:
        super().setUpClass()
        made = pathlib.Path(tempfile.mkdtemp(prefix="wiz-ca-"))
        cls.addClassCleanup(shutil.rmtree, made, True)
        cls.pem = {}
        cls.sha = {}
        for label in ("current", "stale"):
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                            "-subj", "/CN=SPA Platform poc Local CA", "-keyout", str(made / "k"),
                            "-out", str(made / label)], capture_output=True, timeout=60, check=True)
            cls.pem[label] = (made / label).read_text()
            cls.sha[label] = hashlib.sha256(ssl.PEM_cert_to_DER_cert(cls.pem[label])).hexdigest().upper()

    def setUp(self) -> None:
        super().setUp()
        self.env["PATH"] = self.env["PATH"] + ":" + str(pathlib.Path(shutil.which("openssl")).parent)
        self.pin(utc_day(-1) + "\n")
        self.cert = self.repo / self.CERT
        self.cert.parent.mkdir()
        self.cert.write_text(self.pem["current"])

    def double(self, system: tuple[str, ...], login: tuple[str, ...] = ()) -> str:
        """`security find-certificate` as its manual has it: -a for every match, -Z for the hashes."""
        rows = {self.SYSTEM: " ".join(self.sha[c] for c in system), self.LOGIN: " ".join(self.sha[c] for c in login)}
        return f"""security() {{
  local all="" hashes="" name="" keychain="" rows="" found="" hash
  shift
  while [ $# -gt 0 ]; do
    case "$1" in -a) all=1 ;; -Z) hashes=1 ;; -c) name="$2"; shift ;; *) keychain="$1" ;; esac
    shift
  done
  if [ "$name" = "SPA Platform poc Local CA" ]; then
    case "$keychain" in
      {self.SYSTEM}) rows="{rows[self.SYSTEM]}" ;;
      "") rows="{rows[self.SYSTEM]} {rows[self.LOGIN]}" ;;
      *) rows="{rows[self.LOGIN]}" ;;
    esac
  fi
  for hash in $rows; do
    found=1
    [ -z "$hashes" ] || printf 'SHA-256 hash: %s\\nSHA-1 hash: 0000\\n' "$hash"
    printf 'keychain: "%s"\\n    "labl"<blob>="%s"\\n' "$keychain" "$name"
    [ -n "$all" ] || break
  done
  [ -n "$found" ] || {{ echo 'security: The specified item could not be found in the keychain.' >&2; return 44; }}
}}"""

    def run_line(self, double: str) -> tuple[subprocess.CompletedProcess, list[str]]:
        found = [line for line in SKILL_TEXT.splitlines() if "openssl x509 -in" in line]
        self.assertEqual(len(found), 1, f"SKILL.md should hold one CA line: {found}")
        done = self.bash(f"{SOURCE}\n{double}\n{found[0]}\n")
        return done, (self.repo / PIN).with_name(f"{utc_day(-1)}.log").read_text().splitlines()

    def verdict(self, done: subprocess.CompletedProcess) -> str:
        return done.stdout.splitlines()[-1] if done.stdout else f"no output: {done.stderr}"

    def test_the_current_authority_in_the_system_keychain_passes(self) -> None:
        done, _ = self.run_line(self.double(("current",)))
        self.assertEqual(self.verdict(done), "ca lookup exit=0 match exit=0")

    def test_a_stale_authority_of_the_same_name_is_a_failing_verdict(self) -> None:
        done, record = self.run_line(self.double(("stale",)))
        self.assertEqual(self.verdict(done), "ca lookup exit=0 match exit=1")
        self.assertEqual(record[-1], "ca lookup exit=0 match exit=1")

    def test_the_current_authority_found_first_beside_a_stale_one_passes(self) -> None:
        done, _ = self.run_line(self.double(("current", "stale")))
        self.assertEqual(self.verdict(done), "ca lookup exit=0 match exit=0")

    def test_the_current_authority_found_after_a_stale_one_passes(self) -> None:
        done, _ = self.run_line(self.double(("stale", "current")))
        self.assertEqual(self.verdict(done), "ca lookup exit=0 match exit=0")

    def test_the_login_keychains_copy_does_not_satisfy_the_check(self) -> None:
        done, _ = self.run_line(self.double(("stale",), login=("current",)))
        self.assertEqual(self.verdict(done), "ca lookup exit=0 match exit=1")

    def test_no_authority_of_that_name_keeps_each_exit_apart(self) -> None:
        done, record = self.run_line(self.double(()))
        self.assertEqual(self.verdict(done), "ca lookup exit=44 match exit=1")
        self.assertEqual(record[-1], "ca lookup exit=44 match exit=1")

    def test_no_certificate_file_is_a_failing_verdict(self) -> None:
        self.cert.unlink()
        done, record = self.run_line(self.double(("current",)))
        self.assertEqual(self.verdict(done), "ca lookup exit=0 match exit=1")
        self.assertIn("CA file SHA-256: none", done.stdout.splitlines())
        self.assertGreater(record.index("CA file SHA-256: none"), 1, "openssl's own error stays in the record")

    def test_a_certificate_file_that_does_not_parse_is_a_failing_verdict(self) -> None:
        self.cert.write_text("not a certificate\n")
        done, _ = self.run_line(self.double(("current",)))
        self.assertEqual(self.verdict(done), "ca lookup exit=0 match exit=1")

    def test_the_record_holds_both_commands_every_hash_and_the_verdict(self) -> None:
        done, record = self.run_line(self.double(("stale", "current")))
        self.assertEqual(record[0], f"$ openssl x509 -in {self.CERT} -noout -fingerprint -sha256")
        self.assertEqual(len(record), 7, record)
        self.assertRegex(record[1], r"Fingerprint=")
        self.assertEqual(record[2], f"CA file SHA-256: {self.sha['current']}")
        self.assertIn(f'security find-certificate -a -c "SPA Platform poc Local CA" -Z {self.SYSTEM}', record[3])
        self.assertEqual(record[4:], [f"SHA-256 hash: {self.sha['stale']}", f"SHA-256 hash: {self.sha['current']}",
                                      "ca lookup exit=0 match exit=0"])
        self.assertEqual(done.stdout.splitlines(), [record[2]] + record[4:], done.stderr)


class SkillGivesEachSittingItsOwnWayOutOfALostClaude(unittest.TestCase):
    """D10 restores D2's copy and posts on #348, so sitting C has its own way out (#1138)."""

    def setUp(self) -> None:
        text = SKILL_TEXT
        found = re.search(r"- \*\*A lost `claude`.*?(?=- \*\*AWS Settings)", text, re.S)
        self.assertIsNotNone(found, "SKILL.md's route has no lost-claude item")
        self.item = " ".join(found.group(0).split())

    def sitting_c(self) -> str:
        found = re.search(r"\*\*Sitting C never offers D10 \(#1138\)\.\*\*.*", self.item)
        self.assertIsNotNone(found, f"the item gives sitting C no way out: {self.item}")
        return found.group(0)

    def test_only_sitting_d_is_offered_d10(self) -> None:
        self.assertIn("**Sitting D offers D10**", self.item)
        self.assertNotIn("A rule 7 stop that offers D10", self.item)

    def test_sitting_c_asks_c5s_question_and_posts_on_its_own_tickets(self) -> None:
        way_out = self.sitting_c()
        self.assertIn("C5's question", way_out)
        for ticket in ("#242", "#63"):
            self.assertIn(ticket, way_out)

    def test_sitting_c_restores_nothing_and_posts_nothing_on_d_s_ticket(self) -> None:
        way_out = self.sitting_c()
        self.assertIn("Nothing is restored", way_out)
        self.assertNotIn("cp -p", way_out)
        self.assertEqual(way_out.count("#348"), 1, way_out)
        self.assertIn("#348 is not its ticket", way_out)

    def test_sitting_c_reads_what_stands_and_posts_the_cut_stage_as_failed(self) -> None:
        way_out = self.sitting_c()
        self.assertIn("runs Stage 0's reads from the renewal on", way_out)
        self.assertIn("posts the stage that was cut short as failed", way_out)
        # C4 and C5 post on no ticket of their own, and the item's range runs to C5.
        self.assertIn("C4 and C5 have none", way_out)

    def test_a_destroy_first_reads_what_the_lost_session_left_running(self) -> None:
        # R, T and N run in the foreground, and what a kill does to those is as unknown as the background's.
        way_out = self.sitting_c()
        for running in ("`deploy.sh`", "`rollback.sh`", "`teardown.sh`", "`terraform`", "suite"):
            self.assertIn(running, way_out.partition("A destroy runs as T does")[0])
        self.assertIn("in the background or not, is still running", way_out)

    def test_the_new_session_keeps_the_lost_sittings_pin(self) -> None:
        self.assertIn("runs no `--pin`", self.item)

class SkillRunsSittingDsLeversAndDrafts(unittest.TestCase):
    """D1's reads print their values, D6 runs its lever, rows 3 to 9 post the drafter's draft (#1205)."""

    STACK = ROOT / "tests" / "e2e" / "Stack"
    LEVER = ROOT / "tools" / "wiz_d6.sh"
    DRAFTER = ROOT / "tools" / "wiz_row_post.py"

    def setUp(self) -> None:
        self.text = (SKILL / "d.md").read_text()

    def section(self, start: str, end: str) -> str:
        found = re.search(re.escape(start) + r".*?(?=" + re.escape(end) + ")", self.text, re.S)
        self.assertIsNotNone(found, f"d.md has no text from {start!r} to {end!r}")
        return found.group(0)

    @staticmethod
    def flat(text: str) -> str:
        return " ".join(text.split())

    def d6(self) -> str:
        return self.section("- **D6 (row 6", "- **D7 (row 7")

    def lever_line(self) -> str:
        found = [line for line in self.d6().splitlines() if "tools/wiz_d6.sh --" in line]
        self.assertEqual(len(found), 1, f"D6 should run the lever on one line: {found}")
        return found[0].strip()

    def test_d6_waits_for_the_drivers_line_and_says_why(self) -> None:
        source = (self.STACK / "RollingDeployLoop.cs").read_text()
        launch = re.search(r'public const string LaunchLine = "([^"]+)";', source)
        self.assertIsNotNone(launch, "RollingDeployLoop.cs has no LaunchLine")
        bullet = self.flat(self.d6())
        self.assertIn(f"`{launch.group(1)}`", bullet)
        self.assertIn("a session's refresh must fall inside the deployment interval", bullet)
        bound = "Row6LaunchAfterFirstSignIn"
        self.assertIn(f"public static TimeSpan {bound}", (self.STACK / "ContinuityObserver.cs").read_text())
        self.assertIn(f"`ContinuityBounds.{bound}`", bullet)

    def test_d6_runs_the_lever_bare_with_flags_it_takes_on_the_file_the_row_writes(self) -> None:
        line = self.lever_line()
        self.assertTrue(self.LEVER.is_file())
        # The lever writes deploy.sh's output and its own lines to the record; under `shown` they would go twice.
        self.assertTrue(line.startswith("tools/wiz_d6.sh "), line)
        lever = self.LEVER.read_text()
        flags = re.findall(r"(?<![\w-])--[a-z][a-z-]+", line)
        self.assertIn("--test-output", flags)
        for flag in flags:
            self.assertIn(f"{flag})", lever, f"wiz_d6.sh takes no {flag}")
        written = re.findall(r'> "(\$E/[^"]+)" &$', self.d6(), re.M)
        read = re.findall(r'--test-output "([^"]+)"', line)
        self.assertEqual(len(written), 1, "D6 should start the row once in the background, its output to a file")
        self.assertEqual(read, written)

    def test_d6_runs_the_row_through_the_console_runner(self) -> None:
        # Under `dotnet test` the testing platform keeps the driver's launch line from the output file (#1216).
        d6 = self.d6()
        self.assertIn('dotnet run --project tests/e2e -- -method "Gateway.E2ETests.Deployed.ContinuityTests.Row6_*"', d6)
        self.assertRegex(d6, r'-result-junit "\$E/results-row6/[^"/]+\.junit\.xml"')
        # The bullet still names `dotnet test`, to say why the row does not run under it.
        self.assertNotIn("shown dotnet test", d6)
        self.assertIn("return await ConsoleRunner.Run(args);", (ROOT / "tests" / "e2e" / "Program.cs").read_text())

    def test_d6s_confirm_on_launch_is_given_before_the_levers_call(self) -> None:
        rule = self.flat(self.section("**Rule 2 for D.**", "**Parts read from the tree"))
        self.assertIn("D6's is given before `tools/wiz_d6.sh`", rule)

    def test_d1s_reads_of_a_value_print_it(self) -> None:
        d1 = self.section("**D1, the configuration as decided", "**D3 to D9")
        items = [self.flat(item) for item in re.split(r"\n(?=\d\. )", d1) if re.search(r"\bValue\b", item)]
        self.assertGreaterEqual(len(items), 2, "D1's target group and tag reads should both name Value")
        for item in items:
            renamed = re.search(r"\{[^}]*:\s*Value\b", item)
            self.assertTrue("--output text" in item or renamed, f"this read's Value comes back elided: {item}")

    def test_the_redactor_elides_a_json_value_apart_from_its_key_and_keeps_text(self) -> None:
        # Why D1 asks for text: pretty-printed JSON puts Key and Value on lines of their own.
        def redacted(text: str) -> str:
            return subprocess.run(["python3", "-I", str(ROOT / "tools" / "wiz_redact.py"), "--stream"], input=text,
                                  capture_output=True, text=True, timeout=60, check=True).stdout
        json_shape = '[\n    {\n        "Key": "deregistration_delay.timeout_seconds",\n        "Value": "30"\n    }\n]\n'
        self.assertIn('"Value": "<elided>"', redacted(json_shape))
        text_shape = "deregistration_delay.timeout_seconds\t30\nProject\tspa-platform\n"
        self.assertEqual(redacted(text_shape), text_shape)

    def test_each_row_writes_the_output_file_the_drafter_reads(self) -> None:
        self.assertIn('bundle / f"row{n}-test.out"', self.DRAFTER.read_text())
        rows = self.section("**D3 to D9, #358's class", "- **D4 (row 4")
        self.assertIn('| tee "$E/row<n>-test.out"', rows)
        self.assertIn('> "$E/row6-test.out" &', self.d6())

    def test_rows_3_to_9_post_the_drafters_draft(self) -> None:
        self.assertTrue(self.DRAFTER.is_file())
        post = self.flat(self.section("Rows 3, 5, 8 and 9 mutate nothing", "**D10, the teardown"))
        self.assertIn('`python3 -I tools/wiz_row_post.py <n> --bundle "$E"`', post)
        self.assertIn("writes the draft", post)

    def test_only_d4_and_d6_post_lever_lines_and_d7_names_its_proof(self) -> None:
        post = self.flat(self.section("Rows 3, 5, 8 and 9 mutate nothing", "**D10, the teardown"))
        self.assertIn("for D4 and D6 the lever's output lines", post)
        self.assertNotIn("D4, D6 and D7", post)
        self.assertIn("the offboarding ran inside the test", post)
        self.assertIn("the apps root's plan", post)

    def test_a_driver_fixed_mid_run_runs_from_a_worktree_on_the_main_checkouts_outputs(self) -> None:
        variable = re.search(r'OutputsVariable = "([^"]+)"', (self.STACK / "DeployedStack.cs").read_text())
        self.assertIsNotNone(variable, "DeployedStack.cs has no OutputsVariable")
        way_out = self.flat(self.section("**Failure, and the way out.**", "**D0, the fresh deploy"))
        self.assertIn(f'{variable.group(1)}="$PWD/infra/envs/poc/outputs.json"', way_out)
        self.assertIn("after row 3 passes from that worktree", way_out)
        self.assertIn("names the branch and the commit the driver came from", way_out)


class SkillKeepsRow6sHourFreeOfFragmentWrites(unittest.TestCase):
    """Row 6 uses the live entry's last fragment before and after its hour, so no write falls inside it (#1940)."""

    # How e.md words a write of the shell's fragment list: its own seed of an entry file, and, for E5,
    # whose driver writes the entry, the entry's change.
    WRITE = re.compile(r"seed\.sh --shell|change the entry")

    def setUp(self) -> None:
        self.text = (SKILL / "e.md").read_text()

    def step(self, name: str) -> str:
        """A step's own text: its bullet under "E2 to E11", or its section."""
        found = re.findall(rf"^- \*\*{name}, .*?(?=^- \*\*E|^## )|^## {name}, .*?(?=^## )", self.text, re.S | re.M)
        self.assertEqual(len(found), 1, f"e.md should give {name} one step")
        return " ".join(found[0].split())

    def opening(self) -> str:
        found = re.search(r"Run E0, .*?\.(?=\s)", self.text, re.S)
        self.assertIsNotNone(found, "e.md's opening gives no order")
        return " ".join(found.group(0).split())

    def no_write_in(self, named: re.Match[str] | None) -> None:
        self.assertIsNotNone(named, "no text names the steps inside E6's hour")
        steps = re.findall(r"\bE\d+\b", named.group(1))
        self.assertTrue(steps, f"no step is named inside E6's hour: {named.group(0)}")
        for name in steps:
            self.assertNotRegex(self.step(name), self.WRITE, f"{name} runs inside E6's hour")

    def test_the_wording_of_a_write_finds_each_step_that_writes_the_list(self) -> None:
        # The two cases below pass on a pattern that finds nothing, so this one holds it to the known writers.
        for name in ("E1", "E5", "E9", "E10"):
            self.assertRegex(self.step(name), self.WRITE)

    def test_the_e6_item_puts_no_step_that_writes_the_list_inside_its_hour(self) -> None:
        self.no_write_in(re.search(r"During its managed-login hour run ([^.]*)\.", self.step("E6")))

    def test_the_opening_puts_no_step_that_writes_the_list_inside_row_6s_hour(self) -> None:
        self.no_write_in(re.search(r"E6 with ([^,]*) inside its hour", self.opening()))

    def test_e9s_first_step_waits_for_row_6_to_end(self) -> None:
        first = re.search(r" 1\. (.*?) 2\. ", self.step("E9"))
        self.assertIsNotNone(first, "the E9 item has no first step")
        self.assertRegex(first.group(1), r"^After E8, and once E6's process has ended, ")
        self.assertIn("Join E6 before E9, whatever its verdict.", self.step("E6"))

    def test_the_opening_runs_e9_after_e6_and_e11_after_e9(self) -> None:
        order = re.findall(r"\bE\d+\b", re.sub(r"\bE(\d+) to E(\d+)\b", lambda span: " ".join(
            f"E{n}" for n in range(int(span.group(1)), int(span.group(2)) + 1)), self.opening()))
        self.assertEqual([name for name in order if name in ("E6", "E9", "E11")], ["E6", "E9", "E11"], order)


class SkillHoldsItsTunnelsOpenWhileIdle(unittest.TestCase):
    """Session Manager ends a session idle for 20 minutes; `--keepalive` under that holds it open (#1940)."""

    # Session Manager's default; tools/scripts/tunnel.sh's header explains it and how an account changes it.
    # https://docs.aws.amazon.com/systems-manager/latest/userguide/session-preferences-timeout.html
    IDLE_TIMEOUT_SECONDS = 1200

    def held_open(self, command: str) -> None:
        seconds = re.findall(r" --keepalive ([1-9]\d*)(?![^\s;])", command)
        self.assertEqual(len(seconds), 1, f"no --keepalive with a number of seconds: {command}")
        self.assertLess(int(seconds[0]), self.IDLE_TIMEOUT_SECONDS, command)

    @staticmethod
    def starts(text: str) -> list[str]:
        """Each command that runs tunnel.sh by its path, to the end of its line, its comment or its backticks."""
        return [found.strip() for found in re.findall(r"tools/scripts/tunnel\.sh[^`#\n]*", text)]

    def between(self, file: str, start: str, end: str) -> str:
        found = re.search(re.escape(start) + r".*?(?=" + re.escape(end) + ")", (SKILL / file).read_text(), re.S)
        self.assertIsNotNone(found, f"{file} has no text from {start!r} to {end!r}")
        return found.group(0)

    def test_every_command_that_starts_the_tunnel_script_holds_it_open(self) -> None:
        for file in ("c.md", "d.md", "e.md"):
            for command in self.starts((SKILL / file).read_text()):
                with self.subTest(file=file, command=command):
                    self.held_open(command)

    def test_c1_and_d2s_restart_each_give_the_command(self) -> None:
        # The sweep above passes on a file with no command, so the two places that start one are named here.
        c1 = self.between("c.md", "shown tools/scripts/deploy.sh  ", "shown tools/scripts/verify-tunnel.sh")
        d2 = self.between("d.md", "The restart #348 Q20 set", "Then convergence:")
        for place in (c1, d2):
            self.assertEqual(len(self.starts(place)), 1, place)

    def test_ns_step_7_holds_the_tunnel_open(self) -> None:
        step = self.between("c.md", "7. `deploy.sh` as C1 runs it", "**C4, the gate tags.**")
        found = re.findall(r"`(tunnel\.sh[^`]*)`", step)
        self.assertEqual(len(found), 1, step)
        self.held_open(found[0])

    def test_d6s_lever_holds_the_tunnel_it_restarts_open(self) -> None:
        lines = [line for line in (SKILL / "d.md").read_text().splitlines() if "tools/wiz_d6.sh --" in line]
        self.assertEqual(len(lines), 1, f"D6 should run the lever on one line: {lines}")
        self.held_open(lines[0])


class SkillProvesD0sLoginKinds(unittest.TestCase):
    """D0 runs each kind of login the rows use before D2, and its login verdict is a stop (#1199)."""

    DEPLOYED = ROOT / "tests" / "e2e" / "Deployed"
    STACK = ROOT / "tests" / "e2e" / "Stack"

    def setUp(self) -> None:
        found = re.search(r"\*\*D0, the fresh deploy.*?(?=\*\*D2, the cutover)", (SKILL / "d.md").read_text(), re.S)
        self.assertIsNotNone(found, "d.md has no D0 section ending at D2")
        self.d0 = found.group(0)

    @staticmethod
    def flat(text: str) -> str:
        return " ".join(text.split())

    def step(self) -> str:
        """The one fenced block of D0 that runs dotnet test."""
        blocks = [block for block in re.findall(r"^```bash\n(.*?)^```$", self.d0, re.M | re.S) if "dotnet test" in block]
        self.assertEqual(len(blocks), 1, f"D0 should run dotnet test in one block: {blocks}")
        return blocks[0]

    def filter_class(self) -> str:
        named = re.findall(r"--filter-class (\S+)", self.step())
        self.assertEqual(len(named), 1, f"D0's step should name one class: {named}")
        return named[0]

    def test_the_steps_class_declares_exactly_the_two_facts_d0_names(self) -> None:
        namespace, _, name = self.filter_class().rpartition(".")
        declaring = [path for path in self.DEPLOYED.glob("*.cs")
                     if f"namespace {namespace};" in path.read_text() and re.search(rf"\bclass {name}\b", path.read_text())]
        self.assertEqual(len(declaring), 1, f"tests/e2e/Deployed should declare {namespace}.{name} once: {declaring}")
        facts = re.findall(r"\[Fact\]\s*public \S+ (\w+)\(", declaring[0].read_text())
        # One of each kind the rows use (#1199 Q1): a rename leaves D0 naming a fact the run does not hold.
        self.assertEqual(len(facts), 2, f"{name} should hold the two login kinds: {facts}")
        for fact in facts:
            self.assertIn(f"`{fact}`", self.d0, f"D0 does not name {fact}")
        self.assertIn(f"`total: {len(facts)}`, `succeeded: {len(facts)}`", self.flat(self.d0))

    def test_the_step_sets_the_switch_deployed_stack_reads(self) -> None:
        variable = re.search(r'public const string Variable = "([^"]+)";', (self.STACK / "StackSwitch.cs").read_text())
        self.assertIsNotNone(variable, "StackSwitch.cs has no Variable")
        self.assertIn(f"export {variable.group(1)}=deployed\n", self.step())

    def test_the_verdict_counts_a_skip_and_zero_tests_as_a_failed_d0(self) -> None:
        # An all-skipped run exits 0, so an exit-code verdict would pass the switch left unset.
        text = self.flat(self.d0)
        self.assertIn("The verdict is the run's summary, never its exit", text)
        self.assertIn("`skipped: 0`. Anything else is a failed D0", text)
        self.assertIn("a skip; zero tests; or an exit of 5", text)

    def test_the_flags_come_before_any_double_dash(self) -> None:
        # After `--`, dotnet test reads an existing --results-directory as the project and refuses the call.
        line = self.flat(self.step().split("\n", 1)[1])
        self.assertTrue(line.startswith("shown dotnet test --project tests/e2e --filter-class "), line)
        self.assertNotIn(" -- ", line)

    def test_the_step_runs_after_d0s_reads_and_before_its_post(self) -> None:
        step = self.d0.index(self.step())
        self.assertLess(self.d0.index("shown aws ecs describe-tasks"), step)
        self.assertLess(step, self.d0.index("Post `## D0` on #348"))

    def test_the_retry_is_one_reload_with_the_browsers_verb_and_token(self) -> None:
        verbs = dict(re.findall(r'public const string (Login|Reload) = "([^"]+)";',
                                (SITTING_BROWSER / "SittingCommand.cs").read_text()))
        token = re.search(r'public const string SignedInToken = "([^"]+)";',
                          (SITTING_BROWSER / "Observations.cs").read_text()).group(1)
        lines = self.d0.splitlines()
        self.assertEqual(len([line for line in lines if line.startswith(f"shown sitting_browser {verbs['Reload']} main")]), 1)
        # A second login would refill the provider's form and hide the flake the retry tells apart (#1199 Q6).
        self.assertEqual(len([line for line in lines if line.startswith(f"shown sitting_browser {verbs['Login']} ")]), 1)
        text = self.flat(self.d0)
        self.assertIn(f"A `{verbs['Login']}` line that is not `{token}` is followed by one reload", text)
        self.assertIn(f"a second line that is not `{token}` is a failed D0", text)

    def test_every_failed_d0_is_a_rule_7_stop_that_offers_d10(self) -> None:
        self.assertIn("**Every failed D0 is a rule 7 stop that offers D10", self.d0)


class SkillAdmitsTheBastionToSittingD(unittest.TestCase):
    """N step 3 declares the bastion, and Stage 0 and D0 admit what it writes (#1395).

    `deploy.sh` and `tunnel.sh` refuse a platform root without `bastion = true` (#1168). Stage 0's
    check took every key of the example beyond the Phase 1 eight as a G6 input, so a file that set
    the bastion held D back, and N step 3 wrote no bastion key, so D0 and sitting C from nothing
    reached a `tunnel.sh` that refused.
    """

    PLATFORM = ROOT / "infra" / "envs" / "poc" / "platform"
    TFVARS_SCRIPT = ROOT / "tools" / "scripts" / "poc" / "platform-tfvars.sh"

    @staticmethod
    def flat(text: str) -> str:
        return " ".join(text.split())

    def stage_0_check(self) -> str:
        """The one Python block of "Offering D" in SKILL.md, as the sitting runs it."""
        section = re.search(r"\*\*Offering D\.\*\*.*?(?=^## )", (SKILL / "SKILL.md").read_text(), re.S | re.M)
        self.assertIsNotNone(section, "SKILL.md has no Offering D section")
        blocks = re.findall(r"^python3 -I - <<'EOF'\n(.*?)^EOF$", section.group(0), re.M | re.S)
        self.assertEqual(len(blocks), 1, f"Offering D should hold one Python block: {blocks}")
        return blocks[0]

    def written_keys(self) -> set[str]:
        """The keys platform-tfvars.sh writes with --bastion, read from the script: issuers and its scalars."""
        keys = set(re.findall(r'set_scalar\("([a-z_]+)"', self.TFVARS_SCRIPT.read_text()))
        self.assertIn("bastion", keys, "platform-tfvars.sh writes no bastion key")
        return keys | {"issuers"}

    def run_check(self, extra: str = "", example_extra: str = "") -> list[str]:
        """Runs the check from a root holding the tree's example plus example_extra, and a file N step 3 with --bastion leaves."""
        work = pathlib.Path(tempfile.mkdtemp(prefix="wiz-stage0-")).resolve()
        self.addCleanup(shutil.rmtree, work, True)
        root = work / "infra" / "envs" / "poc" / "platform"
        root.mkdir(parents=True)
        example = (self.PLATFORM / "terraform.tfvars.example").read_text() + example_extra
        (root / "terraform.tfvars.example").write_text(example)
        written = self.written_keys()
        # The example with each key the script writes uncommented, as the script leaves it, and an issuers block.
        tfvars = re.sub(r"^#\s*([a-z_]+)(\s*=)", lambda m: m.group(1) + m.group(2) if m.group(1) in written else m.group(0),
                        example, flags=re.M)
        tfvars += '\nissuers = {\n  "cognito-poc" = {\n    authority = "https://example.test"\n  }\n}\n' + extra
        (root / "terraform.tfvars").write_text(tfvars)
        done = subprocess.run(["python3", "-I", "-"], input=self.stage_0_check(), cwd=work, capture_output=True,
                              text=True, timeout=60, check=False)
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout.splitlines()

    def test_a_file_n_step_3_writes_with_the_bastion_sets_no_g6_key(self) -> None:
        lines = self.run_check()
        self.assertEqual(lines[1], "G6 keys set in terraform.tfvars: []", lines)

    def test_the_bastion_keys_are_not_g6_keys_and_the_continuity_keys_are(self) -> None:
        listed = self.run_check()[0]
        for key in ("bastion", "bastion_image"):
            self.assertNotIn(f"'{key}'", listed)
        for key in ("multi_task", "session_store", "data_protection_parameter_prefix", "data_protection_kms_key_id"):
            self.assertIn(f"'{key}'", listed)

    def test_the_gateways_writable_root_is_a_phase_1_key_not_a_g6_key(self) -> None:
        # #1380's example names the key uncommented beside health_check_path, and N step 3 writes it on every
        # run (#1441): the example here names it as #1380's does, so the check meets it whether or not the
        # tree's example carries it yet. The file copies that uncommented line, so it sets the key once, as N
        # step 3 leaves it: a second assignment would be a file no sitting writes (Terraform refuses it at plan).
        lines = self.run_check(example_extra='\ngateway_writable_root = true\n')
        self.assertNotIn("'gateway_writable_root'", lines[0], lines)
        self.assertEqual(lines[1], "G6 keys set in terraform.tfvars: []", lines)

    def test_n_step_3_names_the_writable_root_platform_tfvars_writes(self) -> None:
        self.assertIn('with `health_check_path = "/"` and `gateway_writable_root = true` (#1380: the sample image '
                      "cannot start on the gateway's read-only root)", self.n_step_3())

    def test_a_continuity_key_beside_the_bastion_still_holds_d_back(self) -> None:
        lines = self.run_check("multi_task = true\n")
        self.assertEqual(lines[1], "G6 keys set in terraform.tfvars: ['multi_task']", lines)

    def test_stage_0s_bullet_and_d0_name_the_bastion_keys_as_admitted(self) -> None:
        skill = self.flat((SKILL / "SKILL.md").read_text())
        self.assertIn("beyond the Phase 1 nine and the bastion's two, `bastion` and `bastion_image`", skill)
        d0 = re.search(r"\*\*D0, the fresh deploy.*?(?=\*\*D2, the cutover)", (SKILL / "d.md").read_text(), re.S)
        self.assertIsNotNone(d0, "d.md has no D0 section ending at D2")
        self.assertIn("with `bastion = true` and `bastion_image` beside the Phase 1 keys, and no G6 key",
                      self.flat(d0.group(0)))

    def test_d2_appends_no_bastion_key_d0s_file_already_sets(self) -> None:
        # A key set twice in terraform.tfvars is an error at plan, so the cutover appends the continuity block alone.
        d2 = re.search(r"\*\*D2, the cutover.*?(?=^\*\*D)", (SKILL / "d.md").read_text(), re.S | re.M)
        self.assertIsNotNone(d2, "d.md has no D2 section")
        self.assertIn("never the bastion's two, which D0's file already sets", self.flat(d2.group(0)))

    def n_step_3(self) -> str:
        n_section = re.search(r"\*\*N, from nothing.*?(?=\*\*C4, the gate tags\.\*\*)", SKILL_TEXT, re.S)
        self.assertIsNotNone(n_section)
        step = re.search(r"^3\. (.*?)(?=^4\. )", n_section.group(0), re.M | re.S)
        self.assertIsNotNone(step)
        return self.flat(step.group(1))

    def test_n_step_3_runs_platform_tfvars_with_the_bastion_in_both_forms(self) -> None:
        runs = re.findall(r"`shown tools/scripts/poc/platform-tfvars\.sh([^`]*)`", self.n_step_3())
        self.assertEqual(len(runs), 2, f"N step 3 should run the script in two forms: {runs}")
        self.assertEqual(runs[0], " --bastion")
        self.assertEqual(runs[1], " --bastion --sample-digest sha256:<64 hex>")
        # The option is the script's own: a rename there has to fail here.
        self.assertRegex(self.TFVARS_SCRIPT.read_text(), re.compile(r"^\s*--bastion\)", re.M))

    def test_n_step_4_counts_the_bastions_service_beside_the_gateways(self) -> None:
        n_section = re.search(r"\*\*N, from nothing.*?(?=\*\*C4, the gate tags\.\*\*)", SKILL_TEXT, re.S)
        step = re.search(r"^4\. (.*?)(?=^5\. )", n_section.group(0), re.M | re.S)
        self.assertIsNotNone(step)
        text = self.flat(step.group(1))
        self.assertIn("one gateway service and, under `bastion`, the bastion's one", text)
        self.assertNotIn("one target group, one service,", text)

    def test_c1_names_the_bastions_task_as_the_tunnels_hop(self) -> None:
        c1 = re.search(r"\*\*C1, the deploy.*?(?=\*\*C2, )", (SKILL / "c.md").read_text(), re.S)
        self.assertIsNotNone(c1, "c.md has no C1 section")
        text = self.flat(c1.group(0))
        self.assertIn("Its hop is the bastion's task (#1168), never a gateway task", text)
        for stale in ("a task of the new deployment", "a task the deployment replaced"):
            self.assertNotIn(stale, text)


class GuardedInit(Sitting):
    """N's step 2 runs a root's `init` under the guard the decision on #760 gives, as `shown guarded_init <root>`."""

    ROOT_DIR = "infra/envs/poc/idp"
    KEY = "poc/idp/terraform.tfstate"
    MOVED = "poc/moved/terraform.tfstate"
    BUCKET = "spa-platform-poc-tfstate-111122223333"
    OTHER = "spa-platform-poc-tfstate-444455556666"
    # A double of terraform that names each call and exits as the case says.
    DOUBLE = 'terraform() { echo "terraform $*"; return "${TF_EXIT:-0}"; }'
    PLAIN = f"terraform -chdir={ROOT_DIR} init -backend-config=backend.hcl"
    RECONFIGURE = f"terraform -chdir={ROOT_DIR} init -reconfigure -backend-config=backend.hcl"

    def setUp(self) -> None:
        super().setUp()
        self.pin(utc_day(-1) + "\n")
        self.root = self.repo / self.ROOT_DIR
        self.root.mkdir(parents=True)
        self.versions(self.KEY)

    def versions(self, key: str) -> None:
        (self.root / "versions.tf").write_text(
            'terraform {\n  required_version = ">= 1.11.0"\n\n  backend "s3" {\n'
            f'    key          = "{key}"\n    encrypt      = true\n    use_lockfile = true\n  }}\n}}\n')

    def backend_hcl(self, bucket: str | None = BUCKET, key: str | None = KEY) -> None:
        lines = ['region = "us-east-2"']
        if bucket is not None:
            lines.insert(0, f'bucket       = "{bucket}"')
        if key is not None:
            lines.append(f'key = "{key}"')
        lines += ["encrypt      = true", "use_lockfile = true"]
        (self.root / "backend.hcl").write_text("\n".join(lines) + "\n")

    def cache(self, bucket: str = BUCKET, key: str = KEY, region: str | None = "us-east-2", text: str | None = None) -> None:
        directory = self.root / ".terraform"
        directory.mkdir(exist_ok=True)
        if text is None:
            config = {"bucket": bucket, "key": key, "encrypt": True, "use_lockfile": True}
            if region is not None:
                config["region"] = region
            text = json.dumps({"version": 3, "terraform_version": "1.16.5",
                               "backend": {"type": "s3", "config": config, "hash": 1}})
        (directory / "terraform.tfstate").write_text(text)

    def run_guard(self, exit_code: int = 0) -> tuple[list[str], str]:
        """`shown guarded_init <root>` through the prelude; the terminal's lines and the record."""
        done = self.bash(f"{SOURCE}\n{self.DOUBLE}\nTF_EXIT={exit_code}\nshown guarded_init {self.ROOT_DIR}\n")
        self.assertEqual(done.returncode, 0, done.stderr)
        record = (self.repo / PIN).with_name(f"{utc_day(-1)}.log").read_text()
        for where in (done.stdout, done.stderr, record):
            # Neither bucket's name, masked or not: the masked one keeps its prefix.
            self.assertNotIn("tfstate-", where)
        return done.stdout.splitlines(), record

    def line(self, rest: str) -> str:
        return f"guarded_init {self.ROOT_DIR}: {rest}"

    def assertStops(self, printed: list[str], rest: str) -> None:
        self.assertEqual(len(printed), 2, printed)
        self.assertEqual(printed[0], self.line("stop, no init: " + rest))
        self.assertRegex(printed[1], r"^exit=[1-9][0-9]*$")

    def test_a_root_with_no_cache_runs_the_plain_init(self) -> None:
        self.backend_hcl()
        printed, _ = self.run_guard()
        self.assertEqual(printed, [self.line("no cached backend; init -backend-config=backend.hcl"), self.PLAIN, "exit=0"])

    def test_a_cache_with_no_backend_object_runs_the_plain_init(self) -> None:
        self.backend_hcl()
        self.cache(text=json.dumps({"version": 3, "terraform_version": "1.16.5"}))
        printed, _ = self.run_guard()
        self.assertEqual(printed, [self.line("no cached backend; init -backend-config=backend.hcl"), self.PLAIN, "exit=0"])

    def test_a_cache_that_matches_runs_the_init_with_reconfigure(self) -> None:
        self.backend_hcl()
        self.cache()
        printed, _ = self.run_guard()
        self.assertEqual(printed, [self.line("bucket same, key same (key from backend.hcl); "
                                             "init -reconfigure -backend-config=backend.hcl"),
                                   self.RECONFIGURE, "exit=0"])

    def test_a_cache_that_differs_in_region_alone_is_a_match(self) -> None:
        self.backend_hcl()
        for region in (None, "us-west-1"):
            with self.subTest(region=region):
                self.cache(region=region)
                printed, _ = self.run_guard()
                self.assertEqual(printed[1:], [self.RECONFIGURE, "exit=0"])

    def test_a_backend_hcl_with_no_key_reads_the_key_from_versions_tf(self) -> None:
        self.backend_hcl(key=None)
        self.cache()
        printed, _ = self.run_guard()
        self.assertEqual(printed, [self.line("bucket same, key same (key from versions.tf); "
                                             "init -reconfigure -backend-config=backend.hcl"),
                                   self.RECONFIGURE, "exit=0"])

    def test_a_key_moved_in_versions_tf_stops_and_prints_both_keys(self) -> None:
        self.backend_hcl(key=None)
        self.versions(self.MOVED)
        self.cache()
        printed, _ = self.run_guard()
        self.assertStops(printed, f"bucket same, key differs (cached {self.KEY}, configured {self.MOVED} from versions.tf)")

    def test_a_key_in_backend_hcl_is_the_one_compared(self) -> None:
        self.versions(self.MOVED)
        self.backend_hcl(key=self.KEY)
        self.cache()
        printed, _ = self.run_guard()
        self.assertEqual(printed[1:], [self.RECONFIGURE, "exit=0"])
        self.versions(self.KEY)
        self.backend_hcl(key=self.MOVED)
        printed, _ = self.run_guard()
        self.assertStops(printed, f"bucket same, key differs (cached {self.KEY}, configured {self.MOVED} from backend.hcl)")

    def test_a_cached_bucket_that_differs_stops(self) -> None:
        self.backend_hcl()
        self.cache(bucket=self.OTHER)
        printed, _ = self.run_guard()
        self.assertStops(printed, f"bucket differs, key same (cached {self.KEY}, configured {self.KEY} from backend.hcl)")

    def test_a_cached_backend_beside_a_backend_hcl_that_names_no_bucket_stops_naming_the_file(self) -> None:
        self.cache()
        printed, _ = self.run_guard()
        self.assertStops(printed, f"cannot read bucket from {self.ROOT_DIR}/backend.hcl (absent)")
        self.backend_hcl(bucket=None)
        printed, _ = self.run_guard()
        self.assertStops(printed, f"cannot read bucket from {self.ROOT_DIR}/backend.hcl (not set)")

    def test_a_key_neither_file_sets_stops(self) -> None:
        self.backend_hcl(key=None)
        (self.root / "versions.tf").write_text('terraform {\n  backend "s3" {\n    encrypt = true\n  }\n}\n')
        self.cache()
        printed, _ = self.run_guard()
        self.assertStops(printed, f"cannot read key from {self.ROOT_DIR}/backend.hcl or {self.ROOT_DIR}/versions.tf (not set)")

    def test_a_cache_that_does_not_parse_stops(self) -> None:
        self.backend_hcl()
        for text in ("not json", json.dumps({"backend": {"type": "s3", "config": {"key": self.KEY}}})):
            with self.subTest(text=text):
                self.cache(text=text)
                printed, _ = self.run_guard()
                self.assertEqual(len(printed), 2, printed)
                self.assertTrue(printed[0].startswith(self.line("stop, no init: cannot read ")), printed)
                self.assertIn(f"{self.ROOT_DIR}/.terraform/terraform.tfstate", printed[0])
                self.assertRegex(printed[1], r"^exit=[1-9]")

    def test_a_failed_init_is_the_exit_shown_prints(self) -> None:
        self.backend_hcl()
        printed, _ = self.run_guard(exit_code=3)
        self.assertEqual(printed[1:], [self.PLAIN, "exit=3"])
        self.cache()
        printed, _ = self.run_guard(exit_code=4)
        self.assertEqual(printed[1:], [self.RECONFIGURE, "exit=4"])

    def test_the_record_holds_the_call_the_line_and_the_exit(self) -> None:
        self.backend_hcl()
        self.cache(bucket=self.OTHER)
        printed, record = self.run_guard()
        self.assertEqual(record.splitlines(), [f"$ guarded_init {self.ROOT_DIR}"] + printed)

    def test_no_argument_is_a_usage_error_and_runs_nothing(self) -> None:
        done = self.bash(f"{SOURCE}\n{self.DOUBLE}\nshown guarded_init\n")
        self.assertEqual(done.stdout.splitlines()[-1], "exit=2", done.stderr)
        self.assertNotIn("terraform ", done.stdout)

    def test_ns_step_2_names_the_guard_and_no_init_of_its_own(self) -> None:
        n_section = re.search(r"\*\*N, from nothing.*?(?=\*\*C4, the gate tags\.\*\*)", SKILL_TEXT, re.S)
        self.assertIsNotNone(n_section)
        step = re.search(r"^2\. (.*?)(?=^3\. )", n_section.group(0), re.M | re.S)
        self.assertIsNotNone(step)
        text = " ".join(step.group(1).split())
        self.assertIn("`shown guarded_init <root>`", text)
        self.assertNotIn("shown terraform", text)


class WizPassword(Sitting):
    """`wiz_password <user>` puts a test user's password on the clipboard and nowhere else (#760)."""

    CANARY = "canary-Pw-0123456789"
    DOUBLES = ('aws() { printf "%s\\n" "$*" >> "$HOME/aws.args"; [ -z "$AWS_FAIL" ] || { echo "An error occurred '
               '(ParameterNotFound)" >&2; return 254; }; printf "%s\\n" "$AWS_VALUE"; }\n'
               'pbcopy() { { cat; echo "<end>"; } >> "$HOME/clip"; }\n'
               'sleep() { echo "$1" >> "$HOME/sleep.args"; }\n')

    def setUp(self) -> None:
        super().setUp()
        self.pin(utc_day(-1) + "\n")
        self.home = self.dir / "home"

    def run_password(self, user: str = "alice", value: str | None = None, fail: bool = False,
                     shown: bool = False) -> subprocess.CompletedProcess:
        value = self.CANARY if value is None else value
        call = f"shown wiz_password {user}" if shown else f"wiz_password {user}"
        done = self.bash(f"{SOURCE}\n{self.DOUBLES}AWS_VALUE='{value}'\nAWS_FAIL='{'1' if fail else ''}'\n"
                         f"{call}\necho \"rc=$?\"\nwait\n")
        for where in (done.stdout, done.stderr):
            self.assertNotIn(self.CANARY, where)
        record = (self.repo / PIN).with_name(f"{utc_day(-1)}.log")
        if record.exists():
            self.assertNotIn(self.CANARY, record.read_text())
        return done

    def read(self, name: str) -> str:
        path = self.home / name
        return path.read_text() if path.exists() else ""

    def test_the_password_reaches_the_clipboard_and_is_emptied_after_45_seconds(self) -> None:
        done = self.run_password()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.read("clip"), f"{self.CANARY}<end>\n<end>\n")
        self.assertEqual(self.read("sleep.args"), "45\n")

    def test_it_prints_only_the_length_and_the_time_the_clipboard_clears(self) -> None:
        done = self.run_password()
        printed = done.stdout.splitlines()
        self.assertEqual(len(printed), 2, printed)
        self.assertRegex(printed[0], rf"^wiz_password alice: {len(self.CANARY)} characters on the clipboard; "
                                     r"it clears at [0-2][0-9]:[0-5][0-9]:[0-5][0-9]Z$")
        self.assertEqual(printed[1], "rc=0")

    def test_it_reads_the_parameter_the_identity_module_writes(self) -> None:
        module = (ROOT / "infra" / "modules" / "idp-cognito" / "main.tf").read_text()
        template = re.search(r'password_parameter = \{ for name, _ in local\.users : name => "([^"]+)" \}', module)
        self.assertIsNotNone(template, "the identity module names no password parameter")
        name = template.group(1).replace("${var.cell}", "poc").replace("${name}", "bob")
        self.run_password(user="bob")
        self.assertEqual(self.read("aws.args"),
                         f"ssm get-parameter --name {name} --with-decryption --query Parameter.Value --output text\n")

    def test_under_shown_the_record_holds_the_length_and_not_the_password(self) -> None:
        done = self.run_password(shown=True)
        self.assertEqual(done.returncode, 0, done.stderr)
        record = (self.repo / PIN).with_name(f"{utc_day(-1)}.log").read_text().splitlines()
        self.assertEqual(record[0], "$ wiz_password alice")
        self.assertRegex(record[1], rf"^wiz_password alice: {len(self.CANARY)} characters on the clipboard")

    def test_a_failed_read_leaves_the_clipboard_alone_and_exits_non_zero(self) -> None:
        done = self.run_password(fail=True)
        self.assertIn("rc=1", done.stdout.splitlines())
        self.assertEqual(self.read("clip"), "")
        self.assertEqual(self.read("sleep.args"), "")
        self.assertIn("/test-users/alice", done.stderr)

    def test_an_empty_value_leaves_the_clipboard_alone_and_exits_non_zero(self) -> None:
        done = self.run_password(value="")
        self.assertIn("rc=1", done.stdout.splitlines())
        self.assertEqual(self.read("clip"), "")

    def test_no_user_or_two_is_a_usage_error(self) -> None:
        for args in ("", "alice bob"):
            with self.subTest(args=args):
                done = self.bash(f"{SOURCE}\n{self.DOUBLES}wiz_password {args}\necho \"rc=$?\"\n")
                self.assertIn("rc=2", done.stdout.splitlines())
                self.assertEqual(self.read("aws.args"), "")

    def test_the_clearing_job_does_not_hold_the_calls_output_open(self) -> None:
        # The Bash tool reads a call's output to its end; a job that kept it open would hold the call 45 seconds.
        doubles = self.DOUBLES.replace('sleep() { echo "$1" >> "$HOME/sleep.args"; }',
                                       'sleep() { echo "$1" >> "$HOME/sleep.args"; command sleep 3; }')
        started = datetime.datetime.now()
        done = self.bash(f"{SOURCE}\n{doubles}AWS_VALUE='{self.CANARY}'\nwiz_password alice\n")
        took = (datetime.datetime.now() - started).total_seconds()
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertLess(took, 2.5, "the call waited for the clearing job")
        deadline = datetime.datetime.now() + datetime.timedelta(seconds=10)
        while self.read("clip").count("<end>") < 2 and datetime.datetime.now() < deadline:
            subprocess.run(["/bin/sleep", "0.2"], check=False)
        self.assertEqual(self.read("clip"), f"{self.CANARY}<end>\n<end>\n", "the job did not outlive the call")


class SkillOffersEachWalkOnItsOwnTicket(unittest.TestCase):
    """Stage 0 offers walk 3 on #1359's box, and walks 1, 2, 4 and 5 on #244's (#1654).

    Stage 0 read boxes only from #63, #242, #236, #244 and #348. #244's "Secret rotation walked" box is
    ticked on its walk at `71d8602`, and #1359 carries the walk again across both notes, so a sitting C
    started with #1359 open never offered walk 3 and #1359's evidence was never collected. Each case runs
    Stage 0's loop and its "Offering W's walks" block as the skill writes them, against a double of `gh`
    that answers from fixture tickets and applies the loop's own `--jq` programs through jq.
    """

    # The box lines of #244 and #1359 as the tracker held them on 2026-12-14, an independent source for the
    # text each walk's box starts with.
    BOXES_244 = (
        "Deploy and teardown exercised by 6.9: ticked on #63's and #242's deploy and teardown posts, each naming "
        "the runbook file and the `main` commit followed, with any step that differed posted here",
        'Release rollback walked, posted here under "## Release rollback"',
        'Registry rollback walked, posted here under "## Registry rollback"',
        'Secret rotation walked, posted here under "## Secret rotation"',
        'Ending an app\'s sessions walked, posted here under "## Ending an app\'s sessions"',
        'Gateway rollback walked, posted here under "## Gateway rollback", or ticked on #242\'s `rollback.sh` run '
        "as Q97 allows",
    )
    BOXES_1359 = (
        "Secret rotation walked at sitting C from `docs/runbooks/secret-rotation.md` and "
        "`docs/runbooks/poc/proof-cell.md` together, as written on `main`, posted here under \"## Secret rotation\" "
        "naming the commit, each command, its exit code and the observables above, redacted",
        "Any step of either note that differed is posted here, with the workstream 6 follow-up it filed",
    )
    WALK_3 = ("walk 3, Secret rotation: offered, secret-rotation.md and poc/proof-cell.md together, posts on #1359 "
              "under ## Secret rotation")

    GH = r"""#!/usr/bin/env python3
import json, os, re, subprocess, sys
args = sys.argv[1:]
fixtures = os.environ["GH_FIXTURES"]
jq = args[args.index("--jq") + 1] if "--jq" in args else None
if args[:2] == ["issue", "view"]:
    ticket = json.load(open(os.path.join(fixtures, args[2] + ".json")))
    fields = args[args.index("--json") + 1].split(",")
    out = {k: ticket[k] for k in fields}
elif args[0] == "api":
    n = re.fullmatch(r"repos/\{owner\}/\{repo\}/issues/(\d+)/dependencies/blocked_by", args[1]).group(1)
    out = json.load(open(os.path.join(fixtures, n + ".json")))["blocked_by"]
else:
    sys.exit("gh double: unexpected call " + " ".join(args))
text = json.dumps(out)
if jq is None:
    print(text)
else:
    sys.exit(subprocess.run(["jq", "-r", jq], input=text, text=True).returncode)
"""

    def ticket(self, n: int, title: str, boxes: tuple[str, ...], ticked: set[int], state: str = "OPEN") -> None:
        lines = "\n".join(f"- [{'x' if i in ticked else ' '}] {box}" for i, box in enumerate(boxes))
        body = f"## Acceptance criteria\n\n{lines}\n"
        (self.fixtures / f"{n}.json").write_text(json.dumps(
            {"number": n, "state": state, "title": title, "body": body, "blocked_by": []}))

    def setUp(self) -> None:
        self.dir = pathlib.Path(tempfile.mkdtemp(prefix="wiz-walks-")).resolve()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.fixtures = self.dir / "tickets"
        self.fixtures.mkdir()
        bin_dir = self.dir / "bin"
        bin_dir.mkdir()
        (bin_dir / "gh").write_text(self.GH)
        (bin_dir / "gh").chmod(0o755)
        jq = shutil.which("jq")
        self.assertIsNotNone(jq, "jq is not on PATH")
        self.env = {"PATH": ":".join(dict.fromkeys([str(bin_dir), str(pathlib.Path(jq).parent), tool_path()])),
                    "GH_FIXTURES": str(self.fixtures), "LC_ALL": "C"}
        for n in (63, 242, 236, 348):
            self.ticket(n, f"ticket {n}", ("Done",), {0})

    def stage_0(self) -> str:
        section = re.search(r"^## Stage 0: where things stand$.*?(?=^## The sittings$)", (SKILL / "SKILL.md").read_text(),
                            re.S | re.M)
        self.assertIsNotNone(section, "SKILL.md has no Stage 0 section")
        return section.group(0)

    def offer(self) -> subprocess.CompletedProcess:
        section = re.search(r"\*\*Offering W's walks\.\*\*.*?(?=^\*\*Offering D\.\*\*)", self.stage_0(), re.S | re.M)
        self.assertIsNotNone(section, "Stage 0 has no Offering W's walks section before Offering D")
        blocks = re.findall(r"^(python3 -I - <<'EOF'\n.*?^EOF)$", section.group(0), re.M | re.S)
        self.assertEqual(len(blocks), 1, f"Offering W's walks should hold one Python block: {blocks}")
        return subprocess.run(["/bin/bash", "-c", blocks[0]], cwd=self.dir, env=self.env, capture_output=True,
                              text=True, timeout=60, check=False)

    def walks(self, ticked_244: set[int], ticked_1359: set[int], state_1359: str = "OPEN") -> list[str]:
        self.ticket(244, "Runbook walks", self.BOXES_244, ticked_244, "CLOSED" if len(ticked_244) == 6 else "OPEN")
        self.ticket(1359, "Secret rotation walked again", self.BOXES_1359, ticked_1359, state_1359)
        done = self.offer()
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout.splitlines()

    ALL = {0, 1, 2, 3, 4, 5}

    def test_with_244s_rotation_box_ticked_and_1359_open_walk_3_is_offered_on_both_notes_to_1359(self) -> None:
        lines = self.walks(self.ALL, set())
        self.assertIn(self.WALK_3, lines)
        for walk in (1, 2, 4, 5):
            self.assertIn(f"walk {walk},", " ".join(line for line in lines if "not offered" in line))

    def test_with_both_complete_walk_3_is_absent(self) -> None:
        lines = self.walks(self.ALL, {0, 1})
        self.assertIn("walk 3, Secret rotation: not offered, #1359's box is ticked", lines)
        self.assertFalse([line for line in lines if line.endswith(("under ## Secret rotation",))], lines)

    def test_other_open_walks_appear_beside_walk_3_and_without_it(self) -> None:
        open_244 = self.ALL - {1, 4}   # release rollback and ending an app's sessions left open
        offered = [line for line in self.walks(open_244, set()) if ": offered," in line]
        self.assertEqual([line.split(",")[0] for line in offered], ["walk 1", "walk 3", "walk 4"], offered)
        self.assertIn("walk 1, Release rollback: offered, release-rollback.md, posts on #244 under ## Release rollback",
                      offered)
        offered = [line for line in self.walks(open_244, {0, 1}) if ": offered," in line]
        self.assertEqual([line.split(",")[0] for line in offered], ["walk 1", "walk 4"], offered)

    def test_244s_open_rotation_box_does_not_offer_walk_3(self) -> None:
        # The old walk's box and the new evidence are independent: walk 3 posts on #1359 alone.
        lines = self.walks(self.ALL - {3}, {0, 1})
        self.assertIn("walk 3, Secret rotation: not offered, #1359's box is ticked", lines)

    def test_a_closed_ticket_offers_none_of_its_walks(self) -> None:
        lines = self.walks(self.ALL, set(), state_1359="CLOSED")
        self.assertIn("walk 3, Secret rotation: not offered, #1359 is closed", lines)

    def test_a_box_the_ticket_no_longer_carries_stops_the_offer(self) -> None:
        boxes = tuple(box.replace("Secret rotation walked at sitting C", "Rotation walked") for box in self.BOXES_1359)
        self.ticket(244, "Runbook walks", self.BOXES_244, self.ALL, "CLOSED")
        self.ticket(1359, "Secret rotation walked again", boxes, set())
        done = self.offer()
        self.assertNotEqual(done.returncode, 0, done.stdout)
        self.assertIn("#1359 has no box starting 'Secret rotation walked at sitting C'", done.stderr)

    def test_stage_0s_loop_reads_1359s_open_boxes(self) -> None:
        self.ticket(244, "Runbook walks", self.BOXES_244, self.ALL, "CLOSED")
        self.ticket(1359, "Secret rotation walked again", self.BOXES_1359, set())
        loop = re.search(r"^for n in [0-9 ]+; do\n.*?^done$", self.stage_0(), re.M | re.S)
        self.assertIsNotNone(loop, "Stage 0 has no tracker loop")
        done = subprocess.run(["/bin/bash", "-c", loop.group(0)], cwd=self.dir, env=self.env, capture_output=True,
                              text=True, timeout=60, check=False)
        self.assertEqual(done.returncode, 0, done.stderr)
        lines = done.stdout.splitlines()
        self.assertIn("#1359 OPEN Secret rotation walked again", lines)
        self.assertIn(f"- [ ] {self.BOXES_1359[0]}", lines)

    def test_the_skill_reads_1359_first_and_w_posts_walk_3_there(self) -> None:
        flat = " ".join((SKILL / "SKILL.md").read_text().split())
        self.assertIn("#1359 (secret rotation walked again across both notes, which W's walk 3 posts on)", flat)
        c = " ".join((SKILL / "c.md").read_text().split())
        self.assertIn("except walk 3's: it goes on #1359 under `## Secret rotation`", c)


class SkillReadsTheRunningImagesFindings(Sitting):
    """c.md's stage S reads ECR's findings on what runs, and a digest with no scan never reads as clean (#2092).

    Each case runs the stage's block as the skill writes it, through the prelude, against a double of `aws`
    that answers from a fixture and refuses any call that is not one of the stage's four reads. The answers
    have the API reference's shapes, not a cell's: #788 records the first real ones.
    https://docs.aws.amazon.com/AmazonECR/latest/APIReference/API_DescribeImageScanFindings.html
    """

    REGISTRY = "123456789012.dkr.ecr.us-east-2.amazonaws.com"  # made up
    INDEX, IMAGE, ATTESTATION, MOCK, SAMPLE = ("sha256:" + c * 64 for c in "abcde")
    READS = (["ecs", "list-tasks"], ["ecs", "describe-tasks"], ["ecr", "batch-get-image"],
             ["ecr", "describe-image-scan-findings"])

    AWS = r"""#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
fixture = json.load(open(os.environ["AWS_FIXTURE"]))
with open(os.environ["AWS_FIXTURE"] + ".calls", "a") as calls:
    calls.write(json.dumps(args) + "\n")
digest = next((a.split("=", 1)[1] for a in args if a.startswith("imageDigest=")), None)
key = " ".join(args[:2]) + (" " + digest if digest else "")
answer = fixture.get(key)
if answer is None:
    sys.exit("aws double: unexpected call " + key)
if isinstance(answer, str):
    print("\nAn error occurred (" + answer + ") when calling the operation: refused", file=sys.stderr)
    sys.exit(254)
print(json.dumps(answer))
"""

    def setUp(self) -> None:
        super().setUp()
        self.pin(utc_day(-1) + "\n")
        (self.repo / "tools" / "scripts").mkdir()
        shutil.copy2(ROOT / "tools" / "scripts" / "cell_documents.py", self.repo / "tools" / "scripts")
        bin_dir = self.dir / "bin"
        bin_dir.mkdir()
        (bin_dir / "aws").write_text(self.AWS)
        (bin_dir / "aws").chmod(0o755)
        self.env["PATH"] = f"{bin_dir}:{self.env['PATH']}"
        self.env["AWS_FIXTURE"] = str(self.dir / "aws.json")
        gateway = {"name": "gateway", "image": f"{self.REGISTRY}/spa-poc/gateway@{self.INDEX}", "imageDigest": self.INDEX}
        mock = {"name": "mock-api", "image": f"{self.REGISTRY}/spa-poc/mock-api@{self.MOCK}", "imageDigest": self.MOCK}
        bastion = {"name": "bastion", "image": f"public.ecr.aws/nginx/nginx@{self.SAMPLE}", "imageDigest": self.SAMPLE}
        index = {"mediaType": "application/vnd.oci.image.index.v1+json", "manifests": [
            {"digest": self.IMAGE, "platform": {"os": "linux", "architecture": "arm64"}},
            {"digest": self.ATTESTATION, "platform": {"os": "unknown", "architecture": "unknown"}}]}
        single = {"mediaType": "application/vnd.oci.image.manifest.v1+json"}
        self.answers = {
            "ecs list-tasks": {"taskArns": ["arn:aws:ecs:us-east-2:123456789012:task/spa-poc/one"]},
            # Two tasks on one gateway image: its findings are read once.
            "ecs describe-tasks": {"tasks": [{"containers": [gateway, mock]}, {"containers": [gateway]},
                                             {"containers": [bastion]}], "failures": []},
            f"ecr batch-get-image {self.INDEX}": {"images": [{"imageManifest": json.dumps(index)}], "failures": []},
            f"ecr batch-get-image {self.MOCK}": {"images": [{"imageManifest": json.dumps(single)}], "failures": []},
            f"ecr describe-image-scan-findings {self.IMAGE}": self.scan(),
            f"ecr describe-image-scan-findings {self.MOCK}": self.scan(),
        }

    @staticmethod
    def scan(*severities: str, status: str = "COMPLETE") -> dict:
        findings = [{"name": f"CVE-2026-{n}", "severity": severity, "uri": f"https://ubuntu.com/security/CVE-2026-{n}",
                     "attributes": [{"key": "package_name", "value": "libc6"}, {"key": "package_version", "value": "2.39"}]}
                    for n, severity in enumerate(severities, 1)]
        return {"imageScanStatus": {"status": status},
                "imageScanFindings": {"findings": findings, "imageScanCompletedAt": "2026-12-01T10:00:00+00:00",
                                      "vulnerabilitySourceUpdatedAt": "2026-12-01T04:00:00+00:00",
                                      "findingSeverityCounts": {s: severities.count(s) for s in severities}}}

    @staticmethod
    def stage() -> str:
        found = re.search(r"^\*\*S, the running images' findings.*?(?=^\*\*C1, )", (SKILL / "c.md").read_text(), re.S | re.M)
        assert found is not None, "c.md has no stage S before C1"
        return found.group(0)

    def read(self) -> list[str]:
        (self.dir / "aws.json").write_text(json.dumps(self.answers))
        blocks = re.findall(r"^```bash\n(.*?)^```$", self.stage(), re.M | re.S)
        self.assertEqual(len(blocks), 1, f"stage S should hold one block: {blocks}")
        done = self.bash(SOURCE + "\n" + blocks[0])
        self.assertEqual(done.stderr, "")
        return done.stdout.splitlines()

    def line(self, lines: list[str], name: str) -> str:
        found = [line for line in lines if line.startswith(name + " ")]
        self.assertEqual(len(found), 1, lines)
        return found[0]

    def assertStops(self, lines: list[str], why: str) -> None:
        self.assertEqual(lines[-1], "exit=1", lines)
        self.assertTrue([line for line in lines if line.startswith("stop: ") and why in line], lines)
        self.assertFalse([line for line in lines if line.startswith("scan findings: ")], "a stopped read gave a verdict")

    def test_each_running_image_is_read_once_by_its_arm64_digest_with_four_reads(self) -> None:
        lines = self.read()
        self.assertEqual(lines[-2:], ["scan findings: 3 running images: 0 with HIGH or CRITICAL findings, 1 not scanned", "exit=0"])
        calls = [json.loads(line) for line in (self.dir / "aws.json.calls").read_text().splitlines()]
        self.assertEqual({tuple(call[:2]) for call in calls}, {tuple(read) for read in self.READS})
        read = [call[call.index("--image-id") + 1] for call in calls if call[1] == "describe-image-scan-findings"]
        self.assertEqual(sorted(read), [f"imageDigest={self.IMAGE}", f"imageDigest={self.MOCK}"])

    def test_no_severe_finding_is_reported_as_of_the_scans_dates_and_never_as_clean(self) -> None:
        lines = self.read()
        self.assertIn("ECR reports no HIGH or CRITICAL finding", self.line(lines, "gateway"))
        self.assertIn("scanned 2026-12-01T10:00:00+00:00, vulnerability data of 2026-12-01T04:00:00+00:00",
                      self.line(lines, "gateway"))
        self.assertNotIn("clean", "\n".join(lines))

    def test_each_severe_finding_is_listed_with_its_attributes_and_advisory(self) -> None:
        self.answers[f"ecr describe-image-scan-findings {self.IMAGE}"] = self.scan("HIGH", "LOW", "CRITICAL")
        lines = self.read()
        self.assertIn("2 HIGH or CRITICAL findings", self.line(lines, "gateway"))
        self.assertIn("  HIGH CVE-2026-1 package_name=libc6 package_version=2.39 https://ubuntu.com/security/CVE-2026-1", lines)
        self.assertIn("  CRITICAL CVE-2026-3 package_name=libc6 package_version=2.39 https://ubuntu.com/security/CVE-2026-3", lines)
        self.assertFalse([line for line in lines if "CVE-2026-2" in line], "a LOW finding was listed")
        self.assertIn("scan findings: 3 running images: 1 with HIGH or CRITICAL findings, 1 not scanned", lines)

    def test_a_count_the_list_does_not_carry_is_still_a_severe_finding(self) -> None:
        scan = self.scan()
        scan["imageScanFindings"]["findingSeverityCounts"] = {"CRITICAL": 1}
        self.answers[f"ecr describe-image-scan-findings {self.IMAGE}"] = scan
        self.assertIn("1 HIGH or CRITICAL findings, 0 of them listed", self.line(self.read(), "gateway"))

    def test_no_scan_result_is_not_scanned(self) -> None:
        self.answers[f"ecr describe-image-scan-findings {self.IMAGE}"] = "ScanNotFoundException"
        lines = self.read()
        self.assertIn("NOT SCANNED: ECR holds no scan of it", self.line(lines, "gateway"))
        self.assertEqual(lines[-2:], ["scan findings: 3 running images: 0 with HIGH or CRITICAL findings, 2 not scanned", "exit=0"])

    def test_every_status_but_complete_is_not_scanned(self) -> None:
        for status in ("IN_PROGRESS", "PENDING", "FAILED", "UNSUPPORTED_IMAGE", "FINDINGS_UNAVAILABLE", "ACTIVE"):
            with self.subTest(status=status):
                self.answers[f"ecr describe-image-scan-findings {self.IMAGE}"] = self.scan(status=status)
                self.assertIn(f"NOT SCANNED: its scan's status is {status}", self.line(self.read(), "gateway"))

    def test_an_image_outside_the_cells_repositories_is_not_scanned(self) -> None:
        self.assertIn("NOT SCANNED: not in the cell's ECR repositories", self.line(self.read(), "bastion"))

    def test_a_read_that_fails_stops_and_is_not_a_missing_scan(self) -> None:
        for key in list(self.answers):
            with self.subTest(read=key):
                kept = self.answers[key]
                self.answers[key] = "AccessDeniedException"
                self.assertStops(self.read(), "AccessDeniedException")
                self.answers[key] = kept

    def test_an_answer_that_judges_nothing_stops(self) -> None:
        for key, answer, why in (
                ("ecs list-tasks", {"taskArns": []}, "no running task"),
                ("ecs describe-tasks", {"tasks": [], "failures": [{"reason": "MISSING"}]}, "MISSING"),
                ("ecs describe-tasks", {"tasks": [{"containers": [{"name": "gateway", "image": "x"}]}], "failures": []},
                 "reports no digest"),
                (f"ecr batch-get-image {self.INDEX}", {"images": [], "failures": []}, "no manifest"),
                (f"ecr describe-image-scan-findings {self.IMAGE}", {"imageScanStatus": {"status": "COMPLETE"}},
                 "no findings")):
            with self.subTest(why=why):
                kept = self.answers[key]
                self.answers[key] = answer
                self.assertStops(self.read(), why)
                self.answers[key] = kept

    def test_the_chat_shows_no_account_id_and_the_record_holds_each_answer(self) -> None:
        self.assertNotIn("123456789012", "\n".join(self.read()))
        record = (self.repo / ".scratch" / "sitting" / "log" / f"{utc_day(-1)}.log").read_text()
        self.assertIn('"imageScanCompletedAt"', record)
        self.assertIn(f"$ aws ecr describe-image-scan-findings --repository-name spa-poc/gateway --image-id imageDigest={self.IMAGE}", record)

    def test_the_stage_offers_only_the_confirmed_stages_and_is_offered_on_a_standing_root(self) -> None:
        # Every offer S makes is read, not only the two it should make: a third one, or one with no
        # confirm, fails here wherever in the stage's prose it stands.
        prose = re.sub(r"^```bash\n.*?^```$", "", self.stage(), flags=re.M | re.S)
        offers = re.findall(r"^  - ((?:.+\n)+?)(?=  - |\n|- )", prose, re.M)
        self.assertEqual([" ".join(offer.split()).split(". ")[0].rstrip(".") for offer in offers],
                         ["`main` has the fix: a redeploy from `main`: C1, on its own confirm",
                          "`main` has no fix yet: a teardown: T, on its own confirm"])
        flat = " ".join(prose.split())
        self.assertEqual(re.findall(r": ([A-Z]\d*)\b,? ([^.:;]*)", flat),
                         [("C1", "on its own confirm"), ("T", "on its own confirm")])
        self.assertEqual(re.findall(r"\boffers?\b [a-z]+ [a-z]+", flat), ["offer the human", "offers no redeploy"])
        self.assertEqual(len(re.findall(r"\bconfirm", flat)), 2)
        self.assertIn("- **Standing**, a service with a running task: S, C1,", (SKILL / "SKILL.md").read_text())


if __name__ == "__main__":
    unittest.main()
