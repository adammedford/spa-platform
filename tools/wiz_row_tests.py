#!/usr/bin/env python3
"""Test companion for tools/wiz_row.sh, which runs one deployed row of tests/e2e. Owner: integrator.

Run: python3 -I tools/wiz_row_tests.py

Built in #1939. In sitting E, row 1's first run was spent on two faults of the workstation: Firefox
did not launch, and the AWS login the row's process held ran out. The second run's settings lived in
an untracked script whose exit was `tail`'s, so it hid the row's own.

**What runs is the script itself**, under /bin/bash (3.2 on macOS, the Bash tool's shell, #183), in a
throwaway repository laid out as the main checkout, with the files it reads copied in whole. The
environment is built, not inherited, and PATH holds the case's own directory and the system's, so no
case reaches AWS, starts an engine or runs a real test.

**The doubles.** `dotnet` writes down its arguments, its environment and what the private directory
held, prints canary values, writes a report in the shape xunit.v3's `--report-xunit-junit` writes
(copied from runs of the real host: one pass, one skip, none) and exits as the case says. `aws` prints
canary credentials for `configure export-credentials`, and refuses when its configuration is the
private file, where the real CLI would call itself; for `configure list` it resolves the profile as
the CLI does, by running the file's `credential_process` split into words with no shell. The driver
is a Playwright package whose engines launch or throw as the case says, run by the machine's node.
`--check` starts the same `dotnet` for the three-engine test (#2109), whose name is read from its source.

**The skill's text.** `SkillRunsTheScript` runs the lines e.md and SKILL.md give, so an option the
script does not take fails here, and compares the exports kept for E0 and E10 with what a row gets.

Checkout inputs: tests/e2e/Deployed/FetchMetadataTests.cs .claude/skills/wiz/SKILL.md .claude/skills/wiz/e.md .gitignore tools/wiz_prelude.sh tools/wiz_redact.py tools/aws-project.env infra/envs/poc/cell.env
"""
from __future__ import annotations

import calendar
import json
import os
import pathlib
import re
import shlex
import shutil
import signal
import subprocess
import tempfile
import time
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
COPIED = (".gitignore", "tools/wiz_row.sh", "tools/wiz_prelude.sh", "tools/wiz_redact.py", "tools/aws-project.env",
          "infra/envs/poc/cell.env")
SKILL = ROOT / ".claude" / "skills" / "wiz"
DAY = "2026-12-23"
BUNDLE = f".scratch/sitting/log/{DAY}"
METHOD = "FragmentsTests.G9_O2_refresh_latency"
REFUSED, UNPROVED, CHECK_FAILED = 64, 65, 67

ACCOUNT = "123456789012"
ACCESS_KEY = "AKIACANARYCANARY0001"
SECRET_KEY = "canary-secret-access-key"
TOKEN = "canary-session-token"
CANARIES = (ACCOUNT, ACCESS_KEY, SECRET_KEY, TOKEN)
CREDENTIALS = json.dumps({"Version": 1, "AccessKeyId": ACCESS_KEY, "SecretAccessKey": SECRET_KEY, "SessionToken": TOKEN})

PASSED = '<testcase name="Gateway.E2ETests.Deployed.X.a" time="0.004000" classname="Gateway.E2ETests.Deployed.X" />'
SKIPPED = PASSED.replace(" />", "><skipped>SPA_E2E_STACK is unset</skipped></testcase>")
FAILED = PASSED.replace(" />", '><failure type="Xunit.Sdk.TrueException" message="no">at X</failure></testcase>')


def report(*cases: str) -> str:
    return ('<testsuites name="Test results" tests="%d" failures="0" errors="0" disabled="0" time="0.053000">'
            '<testsuite name="Gateway.E2ETests.dll" tests="%d" failures="0" errors="0" disabled="0" skipped="0">%s'
            "</testsuite></testsuites>" % (len(cases), len(cases), "".join(cases)))


DOTNET = r"""#!/usr/bin/env python3
import json, os, pathlib, signal, stat, subprocess, sys, time
case = pathlib.Path(os.environ["WIZ_ROW_CASE"])
mode = json.loads((case / "dotnet.json").read_text())
home, config = os.environ.get("CFFIXED_USER_HOME"), os.environ.get("AWS_CONFIG_FILE")
seen = {"pid": os.getpid(), "args": sys.argv[1:], "env": dict(os.environ), "cwd": os.getcwd()}
if home and config:
    seen["home"] = os.listdir(home)
    seen["config"] = pathlib.Path(config).read_text()
    seen["config_mode"] = stat.S_IMODE(os.stat(config).st_mode)
    seen["private_mode"] = stat.S_IMODE(os.stat(os.path.dirname(config)).st_mode)
if home:
    # What a real engine leaves there: macOS makes a home's standard folders with an ACL that denies
    # their removal, which a real --check met. Linux has no such ACL, so there the folder is only full.
    library = pathlib.Path(home) / "Library"
    (library / "Application Support").mkdir(parents=True)
    if sys.platform == "darwin":
        subprocess.run(["/bin/chmod", "+a", "group:everyone deny delete", str(library)], check=True)
print("Running tests")
print("role arn:aws:iam::ACCOUNT:role/x of ACCOUNT")
print('CREDENTIALS', file=sys.stderr, flush=True)
if mode["report"] is not None:
    results = pathlib.Path(sys.argv[sys.argv.index("--results-directory") + 1])
    results.mkdir(parents=True)
    for n in range(mode["reports"]):
        (results / f"someone_host_{n}.junit.xml").write_text(mode["report"])
if mode["deaf"]:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
partial = case / "dotnet.partial"
partial.write_text(json.dumps(seen))
partial.rename(case / "dotnet.seen")
time.sleep(mode["sleep"])
print("the row's last line", flush=True)
sys.exit(mode["exit"])
""".replace("ACCOUNT", ACCOUNT).replace("CREDENTIALS", CREDENTIALS)

# The answer to `configure list` is aws-cli 2.37's, read from a run against a throwaway configuration.
AWS = r"""#!/usr/bin/env python3
import json, os, pathlib, re, shlex, subprocess, sys
case = pathlib.Path(os.environ["WIZ_ROW_CASE"])
mode = (case / "aws.mode").read_text()
config = os.environ.get("AWS_CONFIG_FILE")
with open(case / "aws.calls", "a") as calls:
    calls.write(json.dumps({"args": sys.argv[1:], "config": config}) + "\n")
text = pathlib.Path(config).read_text() if config and os.path.exists(config) else ""
process = re.search(r"^credential_process = (.*)$", text, re.M)
if sys.argv[1:3] == ["configure", "export-credentials"]:
    if process:
        sys.exit("the command read the private file and would call itself")
    if mode == "expired":
        sys.exit("Login Token has expired and failed to refresh")
    print('CREDENTIALS')
elif sys.argv[1:] == ["configure", "list"]:
    if mode != "static" and not process:
        sys.exit(255)
    if mode != "static":
        json.loads(subprocess.run(shlex.split(process.group(1)), stdout=subprocess.PIPE, check=True).stdout)
    # The private directory is gone when the script ends, so what it holds is read here, after the answer.
    if any(b"SecretAccessKey" in f.read_bytes() for f in pathlib.Path(config).parent.rglob("*") if f.is_file()):
        (case / "aws.leaked").write_text("")
    source = "env" if mode == "static" else "custom-process"
    print("NAME       : VALUE                    : TYPE             : LOCATION")
    print("access_key : ****************KEYEND     : %-16s : " % source)
else:
    sys.exit("the double takes no " + " ".join(sys.argv[1:]))
""".replace("CREDENTIALS", CREDENTIALS).replace("KEYEND", ACCESS_KEY[-4:])

DRIVER = r"""
const fs = require("fs"), path = require("path"), dir = process.env.WIZ_ROW_CASE;
const engine = name => ({ launch: async options => {
  fs.appendFileSync(path.join(dir, "driver.calls"), JSON.stringify({ engine: name, options,
    home: process.env.CFFIXED_USER_HOME, entries: fs.readdirSync(process.env.CFFIXED_USER_HOME),
    config: process.env.AWS_CONFIG_FILE }) + "\n");
  if (fs.readFileSync(path.join(dir, "driver.fails"), "utf8").split(" ").includes(name))
    throw new Error("Could not find profile folder of ACCOUNT\nCall log:\n  - a second line");
  return { close: async () => fs.appendFileSync(path.join(dir, "driver.closed"), name + "\n") };
} });
module.exports = { chromium: engine("chromium"), firefox: engine("firefox"), webkit: engine("webkit") };
""".replace("ACCOUNT", ACCOUNT)


def default_signals() -> None:
    """bash cannot trap a signal that was ignored when it started, as HUP is for all that nohup runs."""
    for number in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        signal.signal(number, signal.SIG_DFL)


class Case(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = pathlib.Path(tempfile.mkdtemp(prefix="wiz-row-")).resolve()
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.repo, self.bin, self.tmp = self.dir / "repo", self.dir / "bin", self.dir / "tmp"
        for path in (self.repo, self.bin, self.tmp, self.dir / "home"):
            path.mkdir()
        for path in COPIED:
            (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / path, self.repo / path)
        # The machine's own tools by wrapper, so their directory's `aws` and `dotnet` stay off PATH.
        for tool in ("git", "python3", "node"):
            found = shutil.which(tool)
            if found is None:
                raise RuntimeError(f"{tool} is not on PATH")
            self.executable(self.bin / tool, f'#!/bin/sh\nexec {shlex.quote(found)} "$@"\n')
        self.executable(self.bin / "dotnet", DOTNET)
        self.executable(self.bin / "aws", AWS)
        (self.dir / "aws.mode").write_text("answers")
        (self.dir / "gitconfig").write_text("")
        self.env = {
            "PATH": f"{self.bin}:/usr/bin:/bin", "HOME": str(self.dir / "home"), "TMPDIR": str(self.tmp),
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": str(self.dir / "gitconfig"), "LC_ALL": "C",
            "WIZ_ROW_CASE": str(self.dir),
        }
        subprocess.run(["git", "init", "-q", str(self.repo)], env=self.env, check=True, timeout=60)
        (self.repo / BUNDLE).parent.mkdir(parents=True)
        (self.repo / BUNDLE).parent.joinpath("date").write_text(DAY + "\n")
        self.bundle, self.record = self.repo / BUNDLE, self.repo / f"{BUNDLE}.log"
        self.dotnet()

    @staticmethod
    def executable(path: pathlib.Path, text: str) -> None:
        path.write_text(text)
        path.chmod(0o755)

    def dotnet(self, exits: int = 0, report: str | None = report(PASSED), reports: int = 1, sleep: float = 0,
               deaf: bool = False) -> None:
        (self.dir / "dotnet.json").write_text(json.dumps(
            {"exit": exits, "report": report, "reports": reports, "sleep": sleep, "deaf": deaf}))

    def driver(self) -> pathlib.Path:
        """The Playwright driver a built e2e project carries, whose engines all launch."""
        driver = self.repo / "tests" / "e2e" / "bin" / "Debug" / "net10.0" / ".playwright"
        (driver / "package").mkdir(parents=True)
        (driver / "package" / "index.js").write_text(DRIVER)
        (driver / "node" / "some-platform").mkdir(parents=True)
        shutil.copy2(self.bin / "node", driver / "node" / "some-platform" / "node")
        (self.dir / "driver.fails").write_text("")
        return driver

    def row(self, *args: str, **env: str) -> subprocess.CompletedProcess:
        return subprocess.run(["/bin/bash", "tools/wiz_row.sh", *args], cwd=self.repo, env={**self.env, **env},
                              capture_output=True, text=True, timeout=60, check=False)

    def seen(self) -> dict | None:
        path = self.dir / "dotnet.seen"
        return json.loads(path.read_text()) if path.exists() else None


class TheRowsStatus(Case):
    def test_a_row_that_exits_2_makes_the_script_exit_2(self) -> None:
        self.dotnet(exits=2, report=report(FAILED))
        done = self.row("E2", METHOD)
        self.assertIsNotNone(self.seen(), done.stdout + done.stderr)
        self.assertEqual(done.returncode, 2, done.stdout + done.stderr)

    def test_the_rows_status_outranks_what_its_report_says(self) -> None:
        self.dotnet(exits=8, report=None)
        self.assertEqual(self.row("E2", METHOD).returncode, 8)

    def test_one_executed_and_passed_test_is_a_pass_and_the_last_line_says_so(self) -> None:
        done = self.row("E2", METHOD)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertTrue(done.stdout.splitlines()[-1].startswith("wiz_row: pass: E2: "), done.stdout)

    def test_a_row_that_exits_0_without_one_passed_test_in_its_report_is_not_a_pass(self) -> None:
        for name, text, reports in (("missing", None, 0), ("no-test", report(), 1), ("two-tests", report(PASSED, PASSED), 1),
                                    ("skipped", report(SKIPPED), 1), ("failed", report(FAILED), 1),
                                    ("cut-short", report(PASSED)[:-9], 1), ("two-reports", report(PASSED), 2)):
            with self.subTest(report=name):
                self.dotnet(report=text, reports=reports)
                done = self.row(name, METHOD)
                self.assertEqual(done.returncode, UNPROVED, done.stdout + done.stderr)
                self.assertTrue(done.stdout.splitlines()[-1].startswith(f"wiz_row: fail: {name}: "), done.stdout)

    def test_a_pass_whose_output_did_not_reach_the_record_is_not_a_pass(self) -> None:
        self.record.mkdir()
        self.assertEqual(self.row("E2", METHOD).returncode, 66)


class Refusals(Case):
    def assertRefused(self, done: subprocess.CompletedProcess, why: str) -> None:
        self.assertEqual(done.returncode, REFUSED, done.stdout + done.stderr)
        self.assertTrue(done.stdout.splitlines()[-1].startswith("wiz_row: refused: "), done.stdout)
        self.assertIn(why, done.stdout)
        self.assertIsNone(self.seen(), "dotnet was started")
        self.assertEqual(list(self.tmp.iterdir()), [], "a private directory was left")

    def test_a_step_whose_evidence_directory_exists(self) -> None:
        (self.bundle / "E2").mkdir(parents=True)
        self.assertRefused(self.row("E2", METHOD), "exists")

    def test_a_step_that_left_any_other_file_of_its_own(self) -> None:
        # A stale report beside a new one would be read as this run's.
        self.bundle.mkdir(parents=True)
        for name in ("results-E2", "E2.start", "E2-test.out"):
            with self.subTest(left=name):
                (self.bundle / name).mkdir()
                self.assertRefused(self.row("E2", METHOD), "exists")
                (self.bundle / name).rmdir()

    def test_a_directory_git_does_not_ignore(self) -> None:
        (self.repo / ".gitignore").write_text("bin/\n")
        self.assertRefused(self.row("E2", METHOD), "does not ignore")
        self.assertFalse(self.bundle.exists())

    def test_a_step_name_with_anything_but_letters_digits_and_hyphens(self) -> None:
        for step in ("", "E2/x", "../E2", "E 2", "E2.start", "E_2", "E2\n", "\u00c92"):
            with self.subTest(step=step):
                self.assertRefused(self.row(step, METHOD, LC_ALL="en_US.UTF-8"), "step's name")

    def test_a_method_that_is_not_one_class_and_one_method(self) -> None:
        for method in ("", "FragmentsTests", "FragmentsTests.", ".G9", "FragmentsTests.*", "Deployed.FragmentsTests.G9",
                       "FragmentsTests.G9 x", "FragmentsTests.G9\n", "FragmentsTests.G9;id"):
            with self.subTest(method=method):
                self.assertRefused(self.row("E2", method), "one class and one method")

    def test_a_call_in_no_form_it_takes(self) -> None:
        for args in ((), ("E2",), ("E2", METHOD, "x"), ("--print", "E2"), ("--check", "E2"), ("--other", METHOD)):
            with self.subTest(args=args):
                self.assertRefused(self.row(*args), "usage")

    def test_a_sitting_with_no_pinned_date(self) -> None:
        (self.bundle.parent / "date").unlink()
        done = self.row("E2", METHOD)
        self.assertRefused(done, "prelude")
        self.assertIn("Stage 0", done.stderr)

    def test_a_temporary_directory_inside_the_repository(self) -> None:
        inside = self.repo / "tmp"
        inside.mkdir()
        self.assertRefused(self.row("E2", METHOD, TMPDIR=str(inside)), "inside the repository")
        self.assertEqual(list(inside.iterdir()), [])

    def test_a_print_whose_settings_did_not_reach_the_terminal(self) -> None:
        (self.repo / "tools" / "wiz_redact.py").write_text("raise SystemExit(1)\n")
        self.assertRefused(self.row("--print", "E2", METHOD), "could not be printed")

    def test_no_aws_command(self) -> None:
        (self.bin / "aws").unlink()
        self.assertRefused(self.row("E2", METHOD), "no aws command")


class WhatTheRowGets(Case):
    def test_every_switch_the_method_and_a_report_directory_of_its_own(self) -> None:
        done = self.row("E4", METHOD, SPA_G9_O4_TABLE="spa-poc-sessions")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        seen = self.seen()
        for name, value in {"SPA_E2E_STACK": "deployed", "SPA_G9_SHELL": "shell", "SPA_G9_O4_TABLE": "spa-poc-sessions",
                            "SPA_E2E_EVIDENCE": f"{self.bundle}/E4", "AWS_PROFILE": "spa-platform",
                            "SPA_E2E_PLATFORM_CONFIG": f"{self.bundle}/platform-config.json", "AWS_REGION": "us-east-2",
                            "SPA_E2E_OUTPUTS": f"{self.repo}/infra/envs/poc/outputs.json"}.items():
            self.assertEqual(seen["env"].get(name), value, name)
        self.assertEqual(seen["cwd"], str(self.repo))
        self.assertEqual(seen["args"], ["test", "--project", "tests/e2e", "--filter-method", f"Gateway.E2ETests.Deployed.{METHOD}",
                                        "--report-xunit-junit", "--results-directory", f"{self.bundle}/results-E4"])

    def test_the_evidence_directory_is_private_and_the_start_is_in_utc(self) -> None:
        before = int(time.time())
        self.row("E2", METHOD)
        self.assertEqual((self.bundle / "E2").stat().st_mode & 0o777, 0o700)
        start = (self.bundle / "E2.start").read_text()
        self.assertRegex(start, r"\A\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n\Z")
        started = calendar.timegm(time.strptime(start.strip(), "%Y-%m-%dT%H:%M:%SZ"))
        self.assertTrue(before <= started <= time.time(), start)

    def test_an_empty_home_and_a_private_configuration_that_holds_no_credential(self) -> None:
        self.row("E2", METHOD)
        seen = self.seen()
        self.assertEqual(seen["home"], [])
        self.assertEqual(seen["config_mode"], 0o600)
        self.assertEqual(seen["private_mode"], 0o700)
        self.assertFalse(seen["env"]["AWS_CONFIG_FILE"].startswith(str(self.repo)))
        self.assertEqual(seen["config"], "[profile spa-platform]\nregion = us-east-2\ncredential_process = /usr/bin/env -u "
                         f"AWS_CONFIG_FILE {self.bin}/aws configure export-credentials --profile spa-platform --format process\n")

    def assertAnswersFrom(self, config: str | None, **env: str) -> None:
        """Run the line as botocore does, in words, and as the .NET SDK does, through sh."""
        self.assertEqual(self.row(f"E{len(env)}", METHOD, **env).returncode, 0)
        seen = self.seen()
        line = re.search(r"^credential_process = (.*)$", seen["config"], re.M).group(1)
        # The row's private file is gone by now, so stand one in its place that the double would refuse.
        private = self.dir / "private-config"
        private.write_text(seen["config"])
        for command in (shlex.split(line), ["sh", "-c", line]):
            (self.dir / "aws.calls").unlink(missing_ok=True)
            done = subprocess.run(command, env={**self.env, **env, "AWS_CONFIG_FILE": str(private)}, capture_output=True,
                                  text=True, timeout=60, check=False)
            self.assertEqual((done.returncode, done.stdout.strip()), (0, CREDENTIALS), done.stderr)
            self.assertEqual(json.loads((self.dir / "aws.calls").read_text()), {
                "args": ["configure", "export-credentials", "--profile", "spa-platform", "--format", "process"], "config": config})

    def test_the_credential_process_reads_the_workstations_own_configuration(self) -> None:
        self.assertAnswersFrom(None)

    def test_the_credential_process_reads_the_callers_configuration_when_one_was_set(self) -> None:
        self.assertAnswersFrom(str(self.dir / "o'hara $x config"), AWS_CONFIG_FILE=str(self.dir / "o'hara $x config"))

    def test_a_callers_relative_configuration_is_the_one_it_meant(self) -> None:
        self.assertAnswersFrom(f"{self.repo}/mine", AWS_CONFIG_FILE="mine")


class ThePrivateDirectory(Case):
    def test_it_is_gone_after_a_pass_and_after_a_failure(self) -> None:
        for step, exits in (("pass", 0), ("fail", 2)):
            with self.subTest(step=step):
                self.dotnet(exits=exits)
                self.assertEqual(self.row(step, METHOD).returncode, exits)
                self.assertFalse(pathlib.Path(self.seen()["env"]["AWS_CONFIG_FILE"]).parent.exists())
                self.assertEqual(list(self.tmp.iterdir()), [])

    def stop(self, number: int, *args: str) -> tuple[int, str, float]:
        """Signal the script alone while its test runs: its status, its output and how long it took."""
        running = subprocess.Popen(["/bin/bash", "tools/wiz_row.sh", *(args or ("E2", METHOD))], cwd=self.repo, env=self.env,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, preexec_fn=default_signals)
        self.addCleanup(running.kill)
        until = time.monotonic() + 30
        while self.seen() is None and time.monotonic() < until:
            time.sleep(0.05)
        self.assertTrue(pathlib.Path(self.seen()["env"]["AWS_CONFIG_FILE"]).exists())
        sent = time.monotonic()
        running.send_signal(number)
        out, _ = running.communicate(timeout=45)
        return running.returncode, out, time.monotonic() - sent

    def assertStopped(self) -> None:
        self.assertEqual(list(self.tmp.iterdir()), [])
        with self.assertRaises(ProcessLookupError, msg="the row outlived the script"):
            os.kill(self.seen()["pid"], 0)

    def test_a_signal_stops_the_row_and_leaves_no_private_directory(self) -> None:
        for number, name in ((signal.SIGTERM, "TERM"), (signal.SIGINT, "INT"), (signal.SIGHUP, "HUP")):
            with self.subTest(signal=name):
                shutil.rmtree(self.bundle, True)
                (self.dir / "dotnet.seen").unlink(missing_ok=True)
                self.dotnet(sleep=40)
                status, out, took = self.stop(number)
                self.assertEqual(status, 128 + number, out)
                self.assertLess(took, 9, "the signal waited for the row")
                self.assertEqual(out.splitlines()[-1], f"wiz_row: fail: stopped by {name}")
                self.assertStopped()

    def test_a_signal_during_the_checks_test_stops_it_and_leaves_no_private_directory(self) -> None:
        self.driver()
        self.dotnet(sleep=40)
        status, out, took = self.stop(signal.SIGTERM, "--check")
        self.assertEqual(status, 143, out)
        self.assertLess(took, 9, "the signal waited for the test")
        self.assertEqual(out.splitlines()[-1], "wiz_row: fail: stopped by TERM")
        self.assertStopped()

    def test_a_signal_while_the_prelude_loads_is_a_stop_and_not_a_refusal(self) -> None:
        # The prelude's first command is git, so a git that waits holds the script there.
        called, git = self.dir / "git.called", (self.bin / "git").read_text()
        self.executable(self.bin / "git", git.replace("exec ", f"touch {shlex.quote(str(called))}; sleep 1; exec ", 1))
        running = subprocess.Popen(["/bin/bash", "tools/wiz_row.sh", "E2", METHOD], cwd=self.repo, env=self.env,
                                   stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, preexec_fn=default_signals)
        self.addCleanup(running.kill)
        until = time.monotonic() + 30
        while not called.exists() and time.monotonic() < until:
            time.sleep(0.05)
        running.send_signal(signal.SIGTERM)
        out, _ = running.communicate(timeout=45)
        self.assertEqual((running.returncode, out), (143, "wiz_row: fail: stopped by TERM\n"))
        self.assertIsNone(self.seen(), "dotnet was started")

    def test_a_row_that_ignores_the_signal_is_killed(self) -> None:
        self.dotnet(sleep=40, deaf=True)
        status, out, _ = self.stop(signal.SIGTERM)
        self.assertEqual(status, 143, out)
        self.assertStopped()


class Print(Case):
    def tree(self) -> dict[str, bytes | None]:
        return {str(path.relative_to(self.repo)): path.read_bytes() if path.is_file() else None
                for path in (self.repo / ".scratch").rglob("*")}

    def test_it_prints_the_command_and_every_setting_and_starts_and_writes_nothing(self) -> None:
        for bundle in ("absent", "present"):
            with self.subTest(bundle=bundle):
                if bundle == "present":
                    self.bundle.mkdir()
                    self.record.write_text("$ earlier\n")
                before = self.tree()
                done = self.row("--print", "E4", METHOD, SPA_G9_O4_TABLE="spa-poc-sessions")
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assertEqual(self.tree(), before)
                self.assertIsNone(self.seen())
                self.assertFalse((self.dir / "aws.calls").exists())
                self.assertEqual(list(self.tmp.iterdir()), [])
                lines = done.stdout.splitlines()
                for line in ("SPA_E2E_STACK=deployed", "SPA_G9_SHELL=shell", "SPA_G9_O4_TABLE=spa-poc-sessions",
                             f"SPA_E2E_EVIDENCE={self.bundle}/E4", f"SPA_E2E_PLATFORM_CONFIG={self.bundle}/platform-config.json",
                             f"SPA_E2E_OUTPUTS={self.repo}/infra/envs/poc/outputs.json", "AWS_PROFILE=spa-platform",
                             "AWS_REGION=us-east-2", "CFFIXED_USER_HOME=<private>/home", "AWS_CONFIG_FILE=<private>/aws-config"):
                    self.assertIn(line, lines)
                self.assertEqual(lines[-1], "$ dotnet test --project tests/e2e --filter-method "
                                 f"Gateway.E2ETests.Deployed.{METHOD} --report-xunit-junit --results-directory {self.bundle}/results-E4")

    def test_a_run_prints_the_same_and_the_record_holds_it_with_the_exit(self) -> None:
        printed = self.row("--print", "E2", METHOD).stdout
        done = self.row("E2", METHOD)
        private = str(pathlib.Path(self.seen()["env"]["AWS_CONFIG_FILE"]).parent)
        self.assertTrue(done.stdout.replace(private, "<private>").startswith(printed), done.stdout)
        record = self.record.read_text()
        self.assertTrue(record.replace(private, "<private>").startswith(printed), record)
        self.assertIn("the row's last line\nexit=0\nwiz_row: pass: E2: ", record)


class Check(Case):
    def setUp(self) -> None:
        super().setUp()
        self.built = self.driver()
        # The engines' files are all there, as they were in sitting E, so a check that looks for them passes.
        for engine in ("chromium_headless_shell-1243", "firefox-1543", "webkit-2359"):
            path = self.dir / "home" / "Library" / "Caches" / "ms-playwright" / engine / "engine"
            path.parent.mkdir(parents=True)
            self.executable(path, "#!/bin/sh\n")

    def fails(self, engines: str) -> None:
        (self.dir / "driver.fails").write_text(engines)

    def tried(self) -> list[dict]:
        path = self.dir / "driver.calls"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def assertFailed(self, done: subprocess.CompletedProcess, *named: str) -> None:
        self.assertEqual(done.returncode, CHECK_FAILED, done.stdout + done.stderr)
        self.assertEqual(done.stdout.splitlines()[-1], "wiz_row: fail: check: " + ", ".join(named))

    def test_three_engines_that_launch_and_a_profile_that_resolves_pass(self) -> None:
        done = self.row("--check")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertTrue(done.stdout.splitlines()[-1].startswith("wiz_row: pass: check: "), done.stdout)
        self.assertEqual([call["engine"] for call in self.tried()], ["chromium", "firefox", "webkit"])
        self.assertEqual((self.dir / "driver.closed").read_text().split(), ["chromium", "firefox", "webkit"])
        for call in self.tried():
            self.assertIs(call["options"]["headless"], True)
            self.assertEqual(call["entries"], [])
            self.assertEqual(pathlib.Path(call["home"]).parent, pathlib.Path(call["config"]).parent)
        self.assertEqual(list(self.tmp.iterdir()), [])

    def test_the_three_engine_test_gets_the_private_home_and_no_switch_of_a_row(self) -> None:
        source = (ROOT / "tests/e2e/Deployed/FetchMetadataTests.cs").read_text()
        name = re.search(r"\[Fact\(Explicit = true\)\]\s+public async Task (\w+)\(", source).group(1)
        switches = {"SPA_E2E_STACK": "deployed", "SPA_E2E_OUTPUTS": "x", "SPA_G9_SHELL": "shell", "SPA_G9_O4_TABLE": "two\nlines"}
        done = self.row("--check", **switches)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        seen = self.seen()
        private = pathlib.Path(self.tried()[0]["config"]).parent
        self.assertEqual(seen["args"], ["test", "--no-build", "--project", "tests/e2e", "--explicit", "only", "--filter-method",
                                        f"Gateway.E2ETests.Deployed.FetchMetadataTests.{name}", "--report-xunit-junit",
                                        "--results-directory", f"{private}/results"])
        self.assertEqual((seen["env"]["CFFIXED_USER_HOME"], seen["env"]["AWS_CONFIG_FILE"]), (f"{private}/home", f"{private}/aws-config"))
        self.assertEqual([key for key in seen["env"] if key.startswith(("SPA_E2E_", "SPA_G9_"))], [])
        self.assertEqual(seen["env"]["AWS_PROFILE"], "spa-platform")
        self.assertFalse(self.record.exists())

    def test_a_test_that_did_not_pass_fails_naming_the_recorded_headers(self) -> None:
        for name, exits, text, says in (("failed", 2, report(FAILED), "no"), ("skipped", 0, report(SKIPPED), "SPA_E2E_STACK is unset"),
                                        ("no-test", 0, report(), "the row's last line"), ("missing", 0, None, "the row's last line"),
                                        ("passed-and-exited-3", 3, report(PASSED), "the row's last line"),
                                        ("cut-short", 0, report(PASSED)[:-9], "the row's last line")):
            with self.subTest(report=name):
                self.dotnet(exits=exits, report=text)
                done = self.row("--check")
                self.assertFailed(done, "recorded headers")
                self.assertIn(says, done.stdout.splitlines())
                self.assertIn(f"the three-engine test exited {exits}, and ", done.stdout)
                self.assertEqual(list(self.tmp.iterdir()), [])

    def test_the_tests_message_is_printed_whole_and_redacted(self) -> None:
        message = f"firefox step 2 Sec-Fetch-Dest: received document of {ACCOUNT}&#10;Authorization: Bearer {TOKEN}&#10;the last difference"
        self.dotnet(exits=2, report=report(FAILED.replace('message="no"', f'message="{message}"')))
        done = self.row("--check")
        self.assertFailed(done, "recorded headers")
        self.assertIn("firefox step 2 Sec-Fetch-Dest: received document of <account>\nAuthorization: Bearer <elided>\n"
                      "the last difference\n", done.stdout)
        # With no message in the report the output is shown, whose lines the double fills with canaries.
        self.dotnet(exits=2, report=None)
        for shown in (done, self.row("--check")):
            for canary in CANARIES:
                self.assertNotIn(canary, shown.stdout + shown.stderr)

    def test_no_dotnet_fails_naming_the_recorded_headers(self) -> None:
        (self.bin / "dotnet").unlink()
        # A machine may have a dotnet of its own in /usr/bin, as CI's Linux runner does, so this case's
        # PATH holds links to every system tool but that one.
        system = self.dir / "system"
        system.mkdir()
        for folder in ("/usr/bin", "/bin"):
            for tool in pathlib.Path(folder).iterdir():
                if tool.name != "dotnet" and not (system / tool.name).is_symlink():
                    (system / tool.name).symlink_to(tool)
        done = self.row("--check", PATH=f"{self.bin}:{system}")
        self.assertFailed(done, "recorded headers")
        self.assertIn("no dotnet command is on PATH", done.stdout)

    def test_an_engine_that_does_not_launch_is_named_and_the_next_is_still_tried(self) -> None:
        self.fails("firefox")
        done = self.row("--check")
        self.assertFailed(done, "firefox")
        self.assertIn("wiz_row: check: firefox did not launch: Could not find profile folder of <account>\n", done.stdout)
        self.assertNotIn("a second line", done.stdout)
        self.assertIn("wiz_row: check: recorded headers: not compared, since the three engines did not all launch\n", done.stdout)
        self.assertIsNone(self.seen(), "the test was started")
        self.assertEqual([call["engine"] for call in self.tried()], ["chromium", "firefox", "webkit"])

    def test_every_engine_that_failed_is_named(self) -> None:
        self.fails("chromium webkit")
        self.assertFailed(self.row("--check"), "chromium", "webkit")

    def test_no_built_project_fails_naming_the_command(self) -> None:
        shutil.rmtree(self.repo / "tests")
        done = self.row("--check")
        self.assertFailed(done, "the e2e project's build")
        self.assertIn("dotnet build tests/e2e", done.stdout)

    def test_two_builds_fail_since_either_may_be_stale(self) -> None:
        shutil.copytree(self.built, self.built.parent.parent / "net11.0" / ".playwright")
        self.assertFailed(self.row("--check"), "the e2e project's build")

    def test_a_credential_process_that_does_not_answer_fails(self) -> None:
        (self.dir / "aws.mode").write_text("expired")
        done = self.row("--check")
        self.assertFailed(done, "profile spa-platform")
        self.assertIn("did not answer", done.stdout)

    def test_a_profile_that_resolves_from_another_source_fails(self) -> None:
        (self.dir / "aws.mode").write_text("static")
        done = self.row("--check")
        self.assertFailed(done, "profile spa-platform")
        self.assertIn("does not resolve through credential_process", done.stdout)

    def test_it_writes_no_answer_to_any_file_and_leaves_no_bundle(self) -> None:
        before = set(self.dir.rglob("*"))
        done = self.row("--check")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertGreater(len((self.dir / "aws.calls").read_text().splitlines()), 1, "the command was not run")
        self.assertFalse(self.bundle.exists())
        for canary in (*CANARIES, ACCESS_KEY[-4:]):
            self.assertNotIn(canary, done.stdout + done.stderr)
            for path in {path for path in self.dir.rglob("*") if path.is_file()} - before:
                self.assertNotIn(canary.encode(), path.read_bytes(), path)
        self.assertFalse((self.dir / "aws.leaked").exists(), "the private directory held the answer")


class NoCanary(Case):
    def test_the_terminal_and_the_output_file_hold_none_and_the_record_holds_the_whole_output(self) -> None:
        done = self.row("E2", METHOD)
        output = (self.bundle / "E2-test.out").read_text()
        for text in (done.stdout + done.stderr, output):
            self.assertIn("the row's last line", text)
            for canary in CANARIES:
                self.assertNotIn(canary, text)
        self.assertIn(CREDENTIALS, self.record.read_text())

    def test_a_setting_the_caller_exported_is_redacted_on_the_terminal(self) -> None:
        for args in (("--print", "E4", METHOD), ("E4", METHOD)):
            with self.subTest(args=args):
                done = self.row(*args, SPA_G9_O4_TABLE=f"table-{ACCOUNT}")
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assertIn("SPA_G9_O4_TABLE=table-<account>\n", done.stdout)
                self.assertNotIn(ACCOUNT, done.stdout + done.stderr)


class SkillRunsTheScript(Case):
    """The guide's lines, run as written against the doubles."""

    def setUp(self) -> None:
        super().setUp()
        section = re.search(r"^## Row command\n(.*?)(?=^## )", (SKILL / "e.md").read_text(), re.S | re.M)
        self.assertIsNotNone(section, "e.md has no Row command section")
        self.blocks = re.findall(r"^```bash\n(.*?)^```$", section.group(1), re.S | re.M)
        self.assertEqual(len(self.blocks), 2, "Row command should hold the script's two calls, then the exports")

    def test_the_row_commands_two_lines_print_then_run_the_row(self) -> None:
        lines = self.blocks[0].splitlines()
        self.assertEqual(len(lines), 2, lines)
        step = 'step=E2 method=G9_O2_refresh_latency; '
        outputs = [subprocess.run(["/bin/bash", "-c", step + line], cwd=self.repo, env=self.env, capture_output=True, text=True,
                                  timeout=60, check=False) for line in lines]
        self.assertEqual([done.returncode for done in outputs], [0, 0], outputs)
        self.assertNotIn("Running tests", outputs[0].stdout)
        self.assertIn(f"Gateway.E2ETests.Deployed.{METHOD}", self.seen()["args"])

    def test_item_6_calls_the_check(self) -> None:
        item = re.search(r"^6\. After `dotnet build tests/e2e`.*?(?=^7\. )", (SKILL / "SKILL.md").read_text(), re.S | re.M)
        self.assertIsNotNone(item, "Offering E's item 6 is not the script's check")
        self.assertEqual(re.findall(r"`(tools/wiz_row\.sh[^`]*)`", item.group(0)), ["tools/wiz_row.sh --check"])
        self.assertIn("`recorded headers`", item.group(0))

    def test_the_exports_kept_for_e0_and_e10_are_the_switches_a_row_gets(self) -> None:
        kept = subprocess.run(["/bin/bash", "-c", f"E={BUNDLE} step=E2\n{self.blocks[1]}\nenv"], cwd=self.repo,
                              env=self.env, capture_output=True, text=True, timeout=60, check=True).stdout.splitlines()
        self.assertEqual(self.row("E2", METHOD).returncode, 0)
        switches = {f"{name}={value}" for name, value in self.seen()["env"].items() if name.startswith(("SPA_E2E_", "SPA_G9_"))}
        self.assertEqual(len(switches), 5, switches)
        self.assertEqual({line for line in kept if line.startswith(("SPA_E2E_", "SPA_G9_"))}, switches)


if __name__ == "__main__":
    unittest.main()
