#!/usr/bin/env python3
"""Test companion for tools/check.sh, the local check, and for .githooks/pre-push, which runs it.

Owner: integrator. Built in #68; the tool choice is D-3 in docs/dependencies.md, and the shape is
tools/land_tests.py's.

**What runs is the script itself.** Each case runs the tracked files' current bytes, whole, in
place: `/bin/bash <absolute path of the hook or the script>`, with a throwaway repository as the
working directory. Both start by moving to that repository's top level, so the check files they
reach from there -- .github/touches.sh, tools/smoke.sh, tools/image-check.sh, the Python checks --
are the case's. The case links .github/touches.sh and tools/check.sh to the real ones, so the halves
are decided by the real classifier and the hook reaches the real script; it puts doubles at
tools/smoke.sh, tools/image-check.sh and tools/dockerfile-lint.sh. A case that asks for real_tools
gets copies of every tracked file under tools/ and .github/ instead of the links, and may change them.

**The interpreter is named**, as in land_tests.py: /bin/bash, so a Mac with Homebrew's bash first
on PATH still tests the 3.2 macOS ships, and SCRIPT_TESTS_REQUIRE_BASH (CI's macOS job sets it to
3.2) fails the run when /bin/bash is another version. The case's PATH holds a `bash` that is
/bin/bash too, because `.github/touches.sh` and tools/smoke.sh run through `#!/usr/bin/env bash`.

**A constructed environment, inheriting nothing.** PATH is the case's bin directory alone; HOME,
the git configuration and the locale are the case's own. An inherited GIT_DIR would point every
git call at another repository.

**Real git; doubles for python3, dotnet, terraform, the smoke test and the image check.** The
Python checks have their own companions and ask GitHub things; the build, the suite, Terraform and
the image take minutes and reach the network. Each double records its arguments, in one sequence
shared by all of them, so a case asserts what ran and in what order. dotnet and terraform print a
line on standard output, so a case can see whether the script showed or hid it. A double fails
when a case names the call.

**The hook's output is asserted literally.** The expected lines in HookTests are the old hook's
messages, typed from its text, not read from the script under test (#68: same checks, same skips,
same messages), except the Terraform lines #69 changed on purpose: the skip message names the floor
too, a line names the Terraform that ran, and the last line names that version.

**The cases run at the same time** (#107), on the threads of tools/companion_runner.py: one per
CPU, up to eight, unless SCRIPT_TESTS_JOBS names another number. That rests on each case keeping to
its own throwaway directory and its own constructed environment. No case changes the working
directory, os.environ or anything else the process shares, and a new case must not either. The
real tools in a case's bin directory are links to wrappers written once for the run, because on the
Mac this was measured on a newly written file costs about 45 ms more the first time it runs; the
doubles are still each case's own.

Run: python3 -I tools/check_tests.py
"""

from __future__ import annotations

import ast
import contextlib
import fnmatch
import functools
import importlib.util
import os
import pathlib
import re
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest
from collections.abc import Callable

ROOT = pathlib.Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("companion_runner", ROOT / "tools" / "companion_runner.py")
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
SCRIPT = ROOT / "tools" / "check.sh"
HOOK = ROOT / ".githooks" / "pre-push"
TOUCHES = ROOT / ".github" / "touches.sh"
FLOOR_HELPER = ROOT / "tools" / "terraform-floor.sh"
WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"
# The rules the check and CI both hold, each through one file they source (#2107).
PART_ROW_RULE = ROOT / "tools" / "part-row-merges.sh"
POC2_RULE = ROOT / "tools" / "poc2-links.sh"

# The floor, as the repository's one file names it: CI installs exactly this version and the local
# check runs it when this machine has it (#69). Read, not typed, so raising the floor raises the
# cases with it; the file's own shape is FloorFileTests' to check.
FLOOR_FILE = ROOT / ".terraform-version"
FLOOR = FLOOR_FILE.read_text().strip()


def later_than(version: str) -> str:
    """A release five minor versions after `version`, or 99.0.0 when `version` is not one exact
    MAJOR.MINOR.PATCH, which FloorFileTests reports."""
    match = re.fullmatch(r"(\d+)\.(\d+)\.\d+", version)
    return f"{match[1]}.{int(match[2]) + 5}.5" if match else "99.0.0"


# What the Mac runs while the floor is not installed: a later release, as 1.16.5 was to the 1.11.0
# floor on 2026-10-17. Worked out from the floor rather than typed, so raising the floor to 1.16.5
# or past it leaves these cases a substitute that is not the floor (#69: a one-line change).
LATER = later_than(FLOOR)
BASH = "/bin/bash"
REQUIRE_BASH = "SCRIPT_TESTS_REQUIRE_BASH"

# The real tools the script and the classifier use, reached from the case's bin directory, which
# is the whole of the case's PATH. find runs dirname itself, through PATH; xargs runs find for the
# file modes (#205).
TOOLS = ("git", "find", "xargs", "sort", "head", "dirname", "basename", "grep", "mkdir", "rm", "sleep")

PORT = "5299"

# A double: records its name and arguments as one call in the shared sequence, then fails when the
# case named this call, and otherwise prints a line (dotnet, terraform, smoke, image) or nothing
# (python3). The image check takes no arguments, so a case names its call as `*`, which fails any.
# A case names several calls by joining them with `|`, as two red companions need (#1472).
# A Terraform double answers `version` as Terraform does, first line `Terraform v<version>`, with the
# version the case gave it (#69).
DOUBLE = """#!/bin/bash
log={log}
name={name}
fails_on={fails_on}
loud={loud}
reports={reports}
n=0
while [ -e "$log/call-$n" ]; do n=$((n + 1)); done
printf '%s\\0' "$name" "$@" > "$log/call-$n"
if [ -n "$reports" ] && [ "$*" = version ]; then
  printf 'Terraform v%s\\non darwin_arm64\\n' "$reports"
  exit 0
fi
if [ "$fails_on" = "*" ]; then printf '%s double failed\\n' "$name" >&2; exit 1; fi
if [ -n "$fails_on" ]; then
  args="$*"
  set -f
  IFS='|'
  for pattern in $fails_on; do
    case " $args " in
      *" $pattern "*) printf '%s double failed: %s\\n' "$name" "$args" >&2; exit 1 ;;
    esac
  done
  unset IFS
  set +f
fi
if [ -n "$loud" ]; then printf '%s double ran: %s\\n' "$name" "$*"; fi
exit 0
"""

# The files each case's repository starts with. Three Terraform directories: two roots and a
# module; one root keeps its test in tests/, the module beside its configuration, which are the two
# places Terraform looks (https://developer.hashicorp.com/terraform/language/tests#test-directory).
FILES = {
    ".terraform-version": FLOOR + "\n",
    "README.md": "readme\n",
    "docs/notes.md": "notes\n",
    "src/App/App.cs": "class App {}\n",
    "infra/roots/a/main.tf": "# a\n",
    "infra/roots/b/main.tf": "# b\n",
    "infra/roots/b/tests/b.tftest.hcl": "# b's test\n",
    "infra/modules/m/main.tf": "# m\n",
    "infra/modules/m/m.tftest.hcl": "# m's test\n",
}

ROOTS = ["infra/modules/m", "infra/roots/a", "infra/roots/b"]
TEST_DIRS = ["infra/modules/m", "infra/roots/b"]

# The hook's lines, as the hook before #68 printed them. #69 changed one on purpose: the Terraform
# half now names the version it ran, in a line of its own and in the last line. #205 added a check,
# the file modes, and so a name to the list of what ran; #291 added the part-row merges, and #296
# the full-landing merges; #606 added the analysis guard, #760 the endpoint paths, and #1344 the mode
# split. #2076 added the failed searches. #1679 added the accepted advisories, after the build.
HOOK_RAN = ("A-05, the steering documents, every ticket citation, the ticket numbers, the part-row merges, "
            "the full-landing merges, the roadmap, the analysis guard, the endpoint paths, the mode split, "
            "the failed searches, the artifacts, the file modes")
HOOK_BUILD_SKIPPED = "pre-push: build skipped: no .NET source changed."
HOOK_TERRAFORM_SKIPPED = "pre-push: Terraform skipped: nothing under infra/ or contracts/, nor the floor, changed."
HOOK_FIX = "pre-push: fix it, or push with --no-verify if you mean it."

# The steering check is handed the base A-05 judges against, for its authority rule's range
# (#102), and is run without one when there is no base, so that it reads every commit instead.
STEERING = ["python3", "-I", ".github/steering.py"]
# The full-landing merges (#296) are judged over the same range, after the part-row merges, which
# run in the script itself, and before the roadmap.
LANDING_SUBJECTS = ["python3", "-I", "tools/landing_subjects.py", "--base", "origin/main"]
PYTHON_CHECKS = [
    ["python3", "-I", ".github/path-ownership.py", "origin/main", "HEAD"],
    STEERING + ["--base", "origin/main"],
    LANDING_SUBJECTS,
    ["python3", "-I", "tools/roadmap.py", "--check"],
    # The analysis guard (#606) reads the tree, not the diff, so it runs with or without a base.
    ["python3", "-I", "tools/analysis_guard.py"],
    # The endpoint paths (#760) read the tree too, after the analysis guard.
    ["python3", "-I", "tools/endpoint_paths.py"],
    # The mode split (#1344) reads the tree as well, after the endpoint paths.
    ["python3", "-I", "tools/mode_split.py"],
    # The failed searches (#2076) read the tree too, after the mode split.
    ["python3", "-I", ".github/failed_search.py"],
]
# The full check fails a full-landing merge whose ticket it could not read, where the hook passes it
# (#894), so it alone passes the flag.
LANDING_SUBJECTS_FULL = LANDING_SUBJECTS + ["--fail-unchecked"]
FULL_PYTHON_CHECKS = [LANDING_SUBJECTS_FULL if call == LANDING_SUBJECTS else call for call in PYTHON_CHECKS]
BUILD = [["dotnet", "build", "--nologo", "--verbosity", "quiet"]]
# The accepted package advisories' shape (#1679) runs after a build that passed, in both modes.
ADVISORIES = [["python3", "-I", "tools/nuget_audit_accepted.py"]]
BUILT = BUILD + ADVISORIES
TESTS = [["dotnet", "test", "--solution", "SpaPlatform.slnx", "--no-build", "--ignore-exit-code", "8"]]
SMOKE = [["smoke", "Debug", PORT]]
IMAGE = [["image"]]
# hadolint over every Dockerfile (#785), after Terraform and before the companions, under --full only.
LINT = [["lint"]]


def terraform_checks() -> list[list[str]]:
    # The check first asks which version it has, to run the floor and name it (#69).
    calls = [["terraform", "version"], ["terraform", "fmt", "-check", "-recursive", "infra"]]
    for root in ROOTS:
        calls += [["terraform", f"-chdir={root}", "init", "-backend=false", "-input=false"],
                  ["terraform", f"-chdir={root}", "validate"]]
    return calls


TERRAFORM_TESTS = [["terraform", f"-chdir={directory}", "test"] for directory in TEST_DIRS]


def floor_binary(home: pathlib.Path) -> pathlib.Path:
    """Where the floor is installed on a machine whose home is `home`: the -path preflight's
    hc-install line names, typed here from docs/dependencies.md rather than read from the helper."""
    return home / ".local" / "share" / "terraform" / FLOOR / "terraform"


def at_the_floor(me: str, binary: pathlib.Path) -> str:
    """The line that names the floor when the check runs it (#69)."""
    return f"{me}: Terraform {FLOOR} from {binary}: the floor, which CI runs."


def the_cache(me: str, home: pathlib.Path) -> str:
    """The line that names Terraform's provider cache when the caller set none: the default under
    the case's HOME, typed here from #1502 rather than read from the script (#1502)."""
    return (f"{me}: Terraform's provider cache: {home / '.terraform.d' / 'plugin-cache'}, "
            "the default, since TF_PLUGIN_CACHE_DIR was unset.")


def as_run_by(name: str, calls: list[list[str]]) -> list[list[str]]:
    """The same calls, made by the double called `name` rather than by `terraform`."""
    return [[name, *call[1:]] if call[0] == "terraform" else call for call in calls]


def bash_version() -> str:
    """The major.minor of the bash every case runs, as that bash reports it."""
    return subprocess.run(
        [BASH, "-c", 'printf "%s.%s" "${BASH_VERSINFO[0]}" "${BASH_VERSINFO[1]}"'],
        env={"PATH": "/usr/bin:/bin"}, capture_output=True, text=True, check=True).stdout


def bash_full_version() -> str:
    """The whole version string of the bash every case runs, such as 3.2.57(1)-release, as that
    bash reports it."""
    return subprocess.run([BASH, "-c", 'printf "%s" "$BASH_VERSION"'], env={"PATH": "/usr/bin:/bin"},
                          capture_output=True, text=True, check=True).stdout


def setUpModule():
    print(f"check_tests: tools/check.sh runs under {BASH} {bash_full_version()}", file=sys.stderr)


# The elapsed lines (#629): one per executed step and per companion, and the total just before the
# verdict, all on standard output. ElapsedTests asserts them; every other case reads standard
# output without them, so the lines the hook printed before #68, typed into HookTests, stay as typed.
ELAPSED = re.compile(r"^(check|pre-push): elapsed: (.+): (\d+)s$")


class Result:
    def __init__(self, completed: subprocess.CompletedProcess):
        self.status = completed.returncode
        self.raw_stdout = completed.stdout.decode("utf-8", "surrogateescape")
        self.stdout = "".join(line for line in self.raw_stdout.splitlines(keepends=True)
                              if not ELAPSED.match(line.rstrip("\n")))
        self.stderr = (completed.stderr or b"").decode("utf-8", "surrogateescape")

    def elapsed(self) -> list[tuple[str, str, int]]:
        """Each elapsed line of standard output, in order, as (prefix, step, seconds)."""
        return [(m.group(1), m.group(2), int(m.group(3))) for m in map(ELAPSED.match, self.raw_stdout.splitlines()) if m]

    def last_line(self, stream: str) -> str:
        lines = stream.splitlines()
        return lines[-1] if lines else ""


@functools.lru_cache(maxsize=None)
def real_tools_modes() -> dict[str, int]:
    """Every tracked file under tools/ and .github/, and the mode a checkout under umask 022 gives it."""
    listing = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-s", "-z", "--", "tools", ".github"],
                             capture_output=True, text=True, check=True).stdout
    entries = [entry.split("\t", 1) for entry in listing.split("\0") if entry]
    return {name: 0o755 if entry.startswith("100755") else 0o644 for entry, name in entries}


# How long a run that is followed line by line may take before it is killed and its case fails. It
# only ends a run that would never end, one waiting on a lock its case never releases, say, so it is
# far past what a loaded machine needs.
FOLLOWED_LIMIT = 120


def kill_group(run: subprocess.Popen):
    """Kills whatever is left of a run started in a process group of its own."""
    # macOS answers EPERM, not ESRCH, for a group whose only processes have ended and are not reaped.
    with contextlib.suppress(ProcessLookupError, PermissionError):
        os.killpg(run.pid, signal.SIGKILL)


def followed(command: list[str], on_line: Callable[[str], None], **settings) -> subprocess.CompletedProcess:
    """Runs the command, handing on_line each line of standard output as it comes. The command is not
    read on until on_line returns. It leads a process group of its own, which is killed at the limit
    or when on_line raises, so nothing it started outlives the case."""
    run = subprocess.Popen(command, start_new_session=True, **settings)
    late = threading.Event()

    def stop():
        late.set()
        kill_group(run)

    # Standard error is read on a thread of its own, or a run that fills its pipe would stop there.
    errors: list[bytes] = []
    reader = threading.Thread(target=lambda: errors.append(run.stderr.read())) if run.stderr else None
    limit = threading.Timer(FOLLOWED_LIMIT, stop)
    lines: list[bytes] = []
    if reader:
        reader.start()
    limit.start()
    try:
        for line in run.stdout:
            lines.append(line)
            on_line(line.decode("utf-8", "surrogateescape").rstrip("\n"))
        run.wait()
    finally:
        limit.cancel()
        if run.returncode is None:
            kill_group(run)
            run.wait()
        if reader:
            reader.join()
            run.stderr.close()
        run.stdout.close()
    output, error = b"".join(lines), b"".join(errors)
    if late.is_set():
        raise subprocess.TimeoutExpired(command, FOLLOWED_LIMIT, output, error)
    return subprocess.CompletedProcess(command, run.returncode, output, error)


class Case:
    """One throwaway directory: a bare origin, a clone of it on a branch named `task`, and a bin
    directory holding the doubles and a way to each real tool, which is the case's whole PATH."""

    def __init__(self, test: unittest.TestCase, *, change: str | tuple[str, ...] | None = None,
                 fails_on: dict[str, str] | None = None, missing: tuple[str, ...] = (),
                 email: str = "check-tests@users.noreply.github.com", origin: bool = True,
                 path_terraform: str = FLOOR, floor_terraform: str | None = None,
                 floor_file: str | None = None, extra: dict[str, str] | None = None,
                 real_tools: bool = False):
        """With real_tools, the repository starts with the real text of every tracked file under tools/
        and .github/, tools/check.sh included, each a copy a case may change (#2104)."""
        scratch = tempfile.TemporaryDirectory()
        test.addCleanup(scratch.cleanup)
        self.dir = pathlib.Path(scratch.name).resolve()
        self.bin = self.dir / "bin"
        self.log = self.dir / "log"
        self.home = self.dir / "home"
        self.gitconfig = self.dir / "gitconfig"
        for directory in (self.bin, self.log, self.home):
            directory.mkdir()
        self.gitconfig.write_bytes(b"")
        for tool in TOOLS:
            # rm is the system's: in a Claude Code session the first on PATH is a guard that, from a
            # case's bin, finds itself again and removes nothing.
            found = shutil.which(tool, path="/bin:/usr/bin" if tool == "rm" else None)
            test.assertIsNotNone(found, f"{tool} is required to run this companion and is not on PATH")
            # A link to an exec of the resolved binary, written once for the run, rather than a
            # link to the binary, as land_tests.py does: a git built with RUNTIME_PREFIX finds its
            # helpers relative to the path it was started from.
            runner.link_tool(self.bin / tool, os.path.realpath(found))
        (self.bin / "bash").symlink_to(BASH)
        fails_on = fails_on or {}
        for name, loud in (("python3", ""), ("dotnet", "yes"), ("terraform", "yes"), ("node", "yes")):
            if name not in missing:
                reports = path_terraform if name == "terraform" else ""
                self.write_executable(self.bin / name,
                                      self.double(name, fails_on.get(name, ""), loud, reports))
        # The floor where preflight's line installs it, outside PATH, as hc-install leaves it. It
        # records its calls as `floor-terraform`, so a case can tell which Terraform ran.
        self.floor = floor_binary(self.home)
        if floor_terraform is not None:
            self.floor.parent.mkdir(parents=True)
            self.write_executable(self.floor, self.double("floor-terraform", fails_on.get("terraform", ""),
                                                          "yes", floor_terraform))

        self.work = self.dir / "work"
        if origin:
            self.origin = self.dir / "origin.git"
            self.git("init", "-q", "--bare", "-b", "main", str(self.origin), cwd=self.dir)
            self.git("clone", "-q", str(self.origin), str(self.work), cwd=self.dir)
        else:
            self.git("init", "-q", "-b", "main", str(self.work), cwd=self.dir)
        self.git("config", "user.name", "Check Tests", cwd=self.work)
        self.git("config", "user.email", email, cwd=self.work)
        files = dict(FILES)
        if floor_file is not None:
            files[".terraform-version"] = floor_file
        files.update(extra or {})
        for name, text in files.items():
            path = self.work / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
            # The mode a checkout under umask 022 gives, whatever the umask of the process running
            # this companion: under an agent session's 077, write_text leaves 600, which the file
            # modes check refuses (#205), and every case would fail on that instead of its own point.
            path.chmod(0o644)
        if real_tools:
            for name, mode in real_tools_modes().items():
                path = self.work / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes((ROOT / name).read_bytes())
                path.chmod(mode)
        self.git("add", ".", cwd=self.work)
        self.git("commit", "-q", "-m", "Start", cwd=self.work)
        if origin:
            self.git("push", "-q", "origin", "main", cwd=self.work)
        self.git("checkout", "-q", "-b", "task", cwd=self.work)

        # The check files the script reaches from the top level: the real classifier and the real
        # script, linked, and doubles for the smoke test, the image check and the Dockerfiles' lint.
        # Left untracked, so no diff includes them. With real_tools the copies stand where the links
        # would, and each double is followed by the real script's text, which the double's exit keeps
        # from running and the check's search for names still reads.
        for folder in (".github", "tools"):
            (self.work / folder).mkdir(exist_ok=True)
        if not real_tools:
            (self.work / ".github" / "touches.sh").symlink_to(TOUCHES)
            (self.work / "tools" / "check.sh").symlink_to(SCRIPT)
            (self.work / "tools" / "terraform-floor.sh").symlink_to(FLOOR_HELPER)
            (self.work / "tools" / "part-row-merges.sh").symlink_to(PART_ROW_RULE)
            (self.work / "tools" / "poc2-links.sh").symlink_to(POC2_RULE)
        for script, name in (("smoke.sh", "smoke"), ("image-check.sh", "image"), ("dockerfile-lint.sh", "lint")):
            path = self.work / "tools" / script
            self.write_executable(path, self.double(name, fails_on.get(name, ""), "yes")
                                  + (path.read_text(encoding="utf-8") if real_tools else ""))

        for name in (change,) if isinstance(change, str) else change or ():
            path = self.work / name
            # A link leads to the checkout's own file, which a write through it would change.
            test.assertFalse(path.is_symlink(), f"{name} is the checkout's own file here; change a copy, "
                                                "with real_tools")
            path.parent.mkdir(parents=True, exist_ok=True)
            # A double the check runs, changed by the case, stays a program it can run: the case
            # touching tools/dockerfile-lint.sh is what earns the lint (#785).
            executable = path.exists() and os.access(path, os.X_OK)
            path.write_text(path.read_text() + "changed\n" if path.exists() else "new\n")
            path.chmod(0o755 if executable else 0o644)
            self.git("add", name, cwd=self.work)
            self.git("commit", "-q", "-m", f"Change {name}", cwd=self.work)

    def double(self, name: str, fails_on: str, loud: str, reports: str = "") -> str:
        return DOUBLE.format(log=shlex.quote(str(self.log)), name=shlex.quote(name),
                             fails_on=shlex.quote(fails_on), loud=shlex.quote(loud),
                             reports=shlex.quote(reports))

    @staticmethod
    def write_executable(path: pathlib.Path, text: str):
        path.write_text(text)
        path.chmod(0o755)

    def env(self) -> dict[str, str]:
        return {"PATH": str(self.bin), "HOME": str(self.home), "GIT_CONFIG_NOSYSTEM": "1",
                "GIT_CONFIG_GLOBAL": str(self.gitconfig), "LC_ALL": "C"}

    def git(self, *args: str, cwd: pathlib.Path):
        subprocess.run(["git", *args], cwd=cwd, env=self.env(), check=True, capture_output=True)

    def run(self, *args: str, hook: bool = False, through_shebang: bool = False,
            cwd: pathlib.Path | None = None, umask: int = 0o022, merged: bool = False,
            env: dict[str, str] | None = None,
            on_line: Callable[[str], None] | None = None) -> Result:
        # The file-mode mask is the child's own, set between fork and exec, so the cases running
        # at the same time on other threads keep theirs; os.umask would change the whole process's.
        # 022 by default, what a checkout and CI have, whatever mask runs this companion.
        # merged sends standard error to standard output, as a lane's `> log 2>&1` does, so a case
        # reads the two streams in the order a log holds them. env adds to the case's own variables.
        # on_line is handed each line of standard output as the script writes it, for a case that acts
        # on what the script has reached.
        target = HOOK if hook else SCRIPT
        command = [str(target), *args] if through_shebang else [BASH, str(target), *args]
        settings = {"cwd": cwd or self.work, "env": {**self.env(), **(env or {})}, "umask": umask,
                    "stdin": subprocess.DEVNULL, "stdout": subprocess.PIPE,
                    "stderr": subprocess.STDOUT if merged else subprocess.PIPE}
        if on_line is not None:
            return Result(followed(command, on_line, **settings))
        return Result(subprocess.run(command, timeout=60, **settings))

    def calls(self) -> list[list[str]]:
        names = sorted(self.log.glob("call-*"), key=lambda path: int(path.name.split("-")[1]))
        return [path.read_bytes().decode("utf-8", "surrogateescape").split("\0")[:-1]
                for path in names]


def ci_step(test: unittest.TestCase, step_id: str) -> str:
    """The step of ci.yml with this id, as the workflow holds it, from the line under its id."""
    workflow = WORKFLOW.read_text()
    marker = f"        id: {step_id}\n"
    test.assertEqual(1, workflow.count(marker), f"ci.yml has no single step with id {step_id}")
    return workflow.split(marker, 1)[1].split("\n      - ", 1)[0]


class CheckTestCase(unittest.TestCase):
    def assertLines(self, expected: list[str], stream: str):
        self.assertEqual(expected, stream.splitlines())


class HookTests(CheckTestCase):
    """#68's first box: the hook's output is unchanged for a docs-only push, a .NET change and a
    change under infra/, now that the checks are tools/check.sh's."""

    def test_a_docs_only_push(self):
        case = Case(self, change="docs/notes.md")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertLines([HOOK_BUILD_SKIPPED, HOOK_TERRAFORM_SKIPPED, f"pre-push: {HOOK_RAN} pass."],
                         result.stdout)
        self.assertEqual("", result.stderr)
        self.assertEqual(PYTHON_CHECKS, case.calls())

    def test_a_dotnet_change(self):
        case = Case(self, change="src/App/App.cs")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        # The build's own output is not shown: the hook sends it to /dev/null.
        self.assertLines([HOOK_TERRAFORM_SKIPPED, f"pre-push: {HOOK_RAN}, the build, the accepted advisories pass."],
                         result.stdout)
        self.assertEqual("", result.stderr)
        self.assertEqual(PYTHON_CHECKS + BUILT, case.calls())

    def test_a_change_under_infra(self):
        case = Case(self, change="infra/roots/a/main.tf")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertLines([HOOK_BUILD_SKIPPED, at_the_floor("pre-push", case.bin / "terraform"),
                          the_cache("pre-push", case.home),
                          f"pre-push: {HOOK_RAN}, Terraform {FLOOR} pass."], result.stdout)
        self.assertEqual("", result.stderr)
        self.assertEqual(PYTHON_CHECKS + terraform_checks(), case.calls())

    def test_a_build_that_fails(self):
        case = Case(self, change="src/App/App.cs", fails_on={"dotnet": "build"})
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertLines([], result.stdout)
        self.assertLines(["dotnet double failed: build --nologo --verbosity quiet",
                          "pre-push: the solution does not build.", HOOK_FIX], result.stderr)

    def test_a_validate_that_fails(self):
        case = Case(self, change="infra/roots/a/main.tf", fails_on={"terraform": "validate"})
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertLines([HOOK_BUILD_SKIPPED, at_the_floor("pre-push", case.bin / "terraform"),
                          the_cache("pre-push", case.home)],
                         result.stdout)
        self.assertLines(["terraform double failed: -chdir=infra/modules/m validate",
                          "pre-push: terraform validate failed in infra/modules/m.", HOOK_FIX],
                         result.stderr)

    def test_a_steering_check_that_fails(self):
        case = Case(self, change="docs/notes.md", fails_on={"python3": ".github/steering.py"})
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertLines(["python3 double failed: -I .github/steering.py --base origin/main",
                          "pre-push: the steering check failed.", HOOK_FIX], result.stderr)
        self.assertEqual(PYTHON_CHECKS[:2], case.calls())

    def test_an_analysis_guard_that_fails(self):
        # #606: the guard runs after the roadmap and before the artifacts, and its failure stops the hook.
        case = Case(self, change="docs/notes.md", fails_on={"python3": "tools/analysis_guard.py"})
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertLines(["python3 double failed: -I tools/analysis_guard.py",
                          "pre-push: the analyzer configs or a suppression break ADR-0035's rules, or were not judged.",
                          HOOK_FIX], result.stderr)
        self.assertEqual(PYTHON_CHECKS[:-3], case.calls())

    def test_an_endpoint_paths_check_that_fails(self):
        # #760: the endpoint paths run after the analysis guard and before the artifacts, and their
        # failure stops the hook.
        case = Case(self, change="docs/notes.md", fails_on={"python3": "tools/endpoint_paths.py"})
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertLines(["python3 double failed: -I tools/endpoint_paths.py",
                          "pre-push: a skill, a runbook or the test catalogue names a path contracts/http-contract.md "
                          "does not make known, or none was judged.",
                          HOOK_FIX], result.stderr)
        self.assertEqual(PYTHON_CHECKS[:-2], case.calls())

    def test_a_mode_split_that_fails(self):
        # #1344: the mode split runs after the endpoint paths and before the failed searches, and its
        # failure stops the hook.
        case = Case(self, change="docs/notes.md", fails_on={"python3": "tools/mode_split.py"})
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertLines(["python3 double failed: -I tools/mode_split.py",
                          "pre-push: a tracked path has no one value of README.md's path table, a part names "
                          "what its mode forbids, or none was judged.",
                          HOOK_FIX], result.stderr)
        self.assertEqual(PYTHON_CHECKS[:-1], case.calls())

    def test_a_failed_search_that_reads_as_an_empty_one_fails(self):
        # #2076: the check runs after the mode split and before the artifacts, and its failure, a
        # finding or a tree it could not read, stops the hook.
        case = Case(self, change="docs/notes.md", fails_on={"python3": ".github/failed_search.py"})
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertLines(["python3 double failed: -I .github/failed_search.py",
                          "pre-push: a shell script or a workflow reads a failed search as an empty one, or none "
                          "was judged.",
                          HOOK_FIX], result.stderr)
        self.assertEqual(PYTHON_CHECKS, case.calls())

    def test_an_email_that_is_not_the_noreply_address(self):
        case = Case(self, change="docs/notes.md", email="someone@example.com")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertLines([
            "pre-push: warning: committing as 'someone@example.com', not an @users.noreply.github.com address.",
            "pre-push: if that address is private on GitHub, it will refuse the push.",
        ], result.stderr)

    def test_without_python3_or_terraform(self):
        case = Case(self, change="infra/roots/a/main.tf", missing=("python3", "terraform"))
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertLines([
            "pre-push: A-05 not checked: python3 is not on PATH.",
            "pre-push: steering not checked: python3 is not on PATH.",
            "pre-push: the full-landing merges not checked: python3 is not on PATH.",
            "pre-push: the roadmap not checked: python3 is not on PATH.",
            "pre-push: the analysis guard not checked: python3 is not on PATH.",
            "pre-push: the endpoint paths not checked: python3 is not on PATH.",
            "pre-push: the mode split not checked: python3 is not on PATH.",
            "pre-push: the failed searches not checked: python3 is not on PATH.",
            "pre-push: Terraform not checked: terraform is not on PATH.",
        ], result.stderr)
        self.assertLines([HOOK_BUILD_SKIPPED, f"pre-push: {HOOK_RAN} pass."], result.stdout)

    def test_without_a_main_to_diff_against(self):
        # No origin/main and no main: both halves run, because a skip has to be earned by a diff.
        case = Case(self, origin=False)
        case.git("branch", "-q", "-m", "main", "trunk", cwd=case.work)
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertLines(["pre-push: A-05 not checked: no main to diff against.",
                          "pre-push: part-row merges not checked: no main to diff against.",
                          "pre-push: full-landing merges not checked: no main to diff against."], result.stderr)
        self.assertLines([at_the_floor("pre-push", case.bin / "terraform"), the_cache("pre-push", case.home),
                          f"pre-push: {HOOK_RAN}, the build, the accepted advisories, Terraform {FLOOR} pass."], result.stdout)
        # No base, so the steering check is handed none and reads every commit HEAD reaches, and the
        # full-landing merges, like the part-row merges, are not judged.
        self.assertEqual([STEERING] + PYTHON_CHECKS[3:] + BUILT + terraform_checks(), case.calls())

    def test_duplicated_build_artifacts(self):
        case = Case(self, change="docs/notes.md")
        duplicate = case.work / "src" / "App" / "bin" / "App 2.dll"
        duplicate.parent.mkdir(parents=True)
        duplicate.write_bytes(b"")
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertLines([
            "pre-push: duplicated build artifacts:",
            "src/App/bin/App 2.dll",
            "pre-push: delete every bin/ and obj/ and build again, and move the clone out of iCloud Drive:",
            "  find src tests fixtures tools -type d \\( -name bin -o -name obj \\) -prune -exec rm -rf {} +",
            "pre-push: duplicated build artifacts make the build report errors that are not in the source.",
            HOOK_FIX,
        ], result.stderr)

    def test_a_tracked_file_only_its_owner_can_read(self):
        # #205: git records only the exec bit, so a file written under umask 077 is 600 with no
        # diff to show it, and an image built from the tree keeps the mode. The check names the
        # file, the fix and why, and judges the working tree, so the file needs no change of its own.
        case = Case(self, change="docs/notes.md")
        (case.work / "src" / "App" / "App.cs").chmod(0o600)
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertLines([
            "pre-push: tracked files that group and others cannot read:",
            "src/App/App.cs",
            "pre-push: git does not record these modes, but an image built from this tree keeps them. "
            "Make them readable:",
            "  git ls-files -z | xargs -0 chmod go+r",
            "pre-push: a tracked file only its owner can read is a file the gateway's container cannot "
            "read; run chmod go+r on it.",
            HOOK_FIX,
        ], result.stderr)
        # Refused before the build, which would have carried the mode into what it wrote.
        self.assertEqual(PYTHON_CHECKS, case.calls())

    def test_a_file_the_group_can_read_but_others_cannot(self):
        # 640 is group-readable and still not readable by a container user outside the group.
        case = Case(self, change="docs/notes.md")
        (case.work / "README.md").chmod(0o640)
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        self.assertEqual(["pre-push: tracked files that group and others cannot read:", "README.md"],
                         result.stderr.splitlines()[:2])

    def test_more_than_ten_such_files_are_counted_past_the_tenth(self):
        names = [f"docs/owner-only-{n:02}.md" for n in range(12)]
        case = Case(self, change="docs/notes.md", extra={name: "x\n" for name in names})
        for name in names:
            (case.work / name).chmod(0o600)
        result = case.run(hook=True)
        self.assertEqual(1, result.status)
        lines = result.stderr.splitlines()
        self.assertEqual(sorted(names)[:10], lines[1:11])
        self.assertEqual("... and 2 more", lines[11])

    def test_files_that_are_not_tracked_or_not_there_are_not_judged(self):
        # An untracked owner-only file, a key under .certs/ say, is meant to be 600, and a tracked
        # file deleted from the working tree has no mode to judge.
        case = Case(self, change="docs/notes.md")
        untracked = case.work / "notes.local"
        untracked.write_text("private\n")
        untracked.chmod(0o600)
        (case.work / "README.md").unlink()
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"pre-push: {HOOK_RAN} pass.", result.last_line(result.stdout))

    def test_a_tracked_executable_and_a_tracked_symlink_pass(self):
        # The link gets the mode a umask 077 gives it on macOS, where a link has a mode of its own:
        # chmod go+r follows a link, so a check that judged the link's mode could not be cleared.
        # Linux has no lchmod and keeps every link 777.
        case = Case(self, change="docs/notes.md")
        script = case.work / "run.sh"
        script.write_text("#!/bin/sh\n")
        script.chmod(0o755)
        link = case.work / "link.md"
        link.symlink_to("README.md")
        if hasattr(os, "lchmod"):
            os.lchmod(link, 0o700)
        case.git("add", "run.sh", "link.md", cwd=case.work)
        case.git("commit", "-q", "-m", "Add a script and a link", cwd=case.work)
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"pre-push: {HOOK_RAN} pass.", result.last_line(result.stdout))

    def test_the_hook_ignores_what_git_passes_it(self):
        # git runs a pre-push hook with the remote's name and URL as arguments and the refs on
        # standard input (https://git-scm.com/docs/githooks#_pre_push); none of it is an option.
        case = Case(self, change="docs/notes.md")
        result = case.run("origin", "git@github.com:example/example.git", hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"pre-push: {HOOK_RAN} pass.", result.last_line(result.stdout))

    def test_the_hook_runs_through_its_own_shebang(self):
        self.assertTrue(os.access(HOOK, os.X_OK), f"{HOOK} is not executable")
        case = Case(self, change="docs/notes.md")
        result = case.run(hook=True, through_shebang=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"pre-push: {HOOK_RAN} pass.", result.last_line(result.stdout))


FULL_RAN = HOOK_RAN


class FullModeTests(CheckTestCase):
    """--full: the hook's checks, and what CI runs that the hook leaves to it, ending on a verdict."""

    def full(self, case: Case, *extra: str) -> Result:
        return case.run("--full", "--port", PORT, *extra)

    def assertVerdict(self, result: Result, status: int, verdict: str):
        """The last line of everything the check wrote is its verdict: a log's tail is enough."""
        self.assertEqual(status, result.status, result.stdout + result.stderr)
        stream = result.stdout if status == 0 else result.stderr
        self.assertEqual(verdict, result.last_line(stream))

    def test_a_dotnet_change_runs_the_build_the_tests_the_smoke_test_and_the_image(self):
        case = Case(self, change="src/App/App.cs")
        result = self.full(case)
        self.assertVerdict(result, 0, f"check: pass: {FULL_RAN}, the build, the accepted advisories, the tests, the smoke test, "
                                      "the gateway image.")
        self.assertEqual(FULL_PYTHON_CHECKS + BUILT + TESTS + SMOKE + IMAGE, case.calls())
        # Shown, not hidden: a lane reads its failure from the log.
        self.assertIn("dotnet double ran: build --nologo --verbosity quiet", result.stdout)
        self.assertIn("check: Terraform and its tests skipped: nothing under infra/ or contracts/, nor the floor, changed.",
                      result.stdout)
        self.assertNotIn("pre-push", result.stdout + result.stderr)

    def test_a_change_to_the_dockerignore_builds_the_gateway_image(self):
        # .dockerignore decides what the image is built from, so it is in the build half (#210).
        case = Case(self, change=".dockerignore")
        result = self.full(case)
        self.assertVerdict(result, 0, f"check: pass: {FULL_RAN}, the build, the accepted advisories, the tests, the smoke test, "
                                      "the gateway image.")
        self.assertEqual(FULL_PYTHON_CHECKS + BUILT + TESTS + SMOKE + IMAGE, case.calls())
        self.assertIn("image double ran: ", result.stdout)

    def test_skip_tests_runs_all_but_the_suite_and_names_the_skip(self):
        # #375: the overnight integrate step's re-run after a gate red on projects the change cannot
        # reach. Everything after the suite still runs, and the verdict says the suite did not.
        case = Case(self, change="src/App/App.cs")
        result = self.full(case, "--skip-tests")
        self.assertVerdict(result, 0, f"check: pass: {FULL_RAN}, the build, the accepted advisories, not the tests (--skip-tests), "
                                      "the smoke test, the gateway image.")
        self.assertEqual(FULL_PYTHON_CHECKS + BUILT + SMOKE + IMAGE, case.calls())
        self.assertIn("check: the tests skipped: --skip-tests says they were run another way (#375).",
                      result.stdout)

    def test_skip_tests_still_fails_on_what_follows_the_suite(self):
        case = Case(self, change="src/App/App.cs", fails_on={"smoke": "Debug"})
        result = self.full(case, "--skip-tests")
        self.assertVerdict(result, 1, "check: fail: the smoke test failed.")
        self.assertEqual(FULL_PYTHON_CHECKS + BUILT + SMOKE, case.calls())

    def test_a_change_under_infra_runs_terraform_test_where_there_are_tests(self):
        case = Case(self, change="infra/roots/a/main.tf")
        result = self.full(case)
        self.assertVerdict(result, 0, f"check: pass: {FULL_RAN}, Terraform {FLOOR}, the Terraform tests.")
        self.assertEqual(FULL_PYTHON_CHECKS + terraform_checks() + TERRAFORM_TESTS, case.calls())
        self.assertIn("check: build, tests, smoke test and gateway image skipped: no .NET source changed.",
                      result.stdout)

    def test_a_docs_only_change_runs_neither_half(self):
        case = Case(self, change="docs/notes.md")
        result = self.full(case)
        self.assertVerdict(result, 0, f"check: pass: {FULL_RAN}.")
        self.assertEqual(FULL_PYTHON_CHECKS, case.calls())

    def test_a_base_the_caller_names(self):
        # An overnight lane judges its branch against its fork point, not main.
        case = Case(self, change="src/App/App.cs")
        fork = subprocess.run(["git", "rev-parse", "HEAD"], cwd=case.work, env=case.env(),
                              capture_output=True, text=True, check=True).stdout.strip()
        (case.work / "docs" / "notes.md").write_text("later\n")
        case.git("commit", "-q", "-am", "Docs after the fork", cwd=case.work)
        result = self.full(case, "--base", fork)
        self.assertVerdict(result, 0, f"check: pass: {FULL_RAN}.")
        self.assertEqual(["python3", "-I", ".github/path-ownership.py", fork, "HEAD"], case.calls()[0])
        # The steering check's authority rule judges the same range A-05 does (#102).
        self.assertEqual(STEERING + ["--base", fork], case.calls()[1])

    def environment(self, mask: str) -> list[str]:
        """The two lines the full check's log opens with (#230): the bash that runs it, by path and
        by version as that bash reports it, and the file-mode mask as `umask` prints it."""
        return [f"check: shell: {BASH}, bash {bash_full_version()}", f"check: file-mode mask: {mask}"]

    def test_the_log_opens_with_the_shell_and_the_file_mode_mask(self):
        # #230: a lane's "already red on the fork point" is compared with main by its environment,
        # so the log names it before any check has run or said anything.
        case = Case(self, change="docs/notes.md")
        result = self.full(case)
        self.assertVerdict(result, 0, f"check: pass: {FULL_RAN}.")
        self.assertEqual(self.environment("0022"), result.stdout.splitlines()[:2])

    def test_a_mask_that_is_not_the_default_is_printed_as_it_is(self):
        # An agent session's 077, the mask #205's lane had: printed, not normalised, and not judged,
        # since the file modes check judges the files themselves.
        for mask, printed in ((0o077, "0077"), (0o027, "0027"), (0o002, "0002")):
            with self.subTest(mask=printed):
                case = Case(self, change="docs/notes.md")
                result = case.run("--full", "--port", PORT, umask=mask)
                self.assertVerdict(result, 0, f"check: pass: {FULL_RAN}.")
                self.assertEqual(self.environment(printed), result.stdout.splitlines()[:2])

    def test_the_environment_is_logged_when_the_first_check_fails(self):
        # Printed before the author email, the first thing the check refuses, so a log that stops
        # there still says which shell and mask it stopped under.
        case = Case(self, change="docs/notes.md")
        case.git("config", "--unset", "user.email", cwd=case.work)
        result = self.full(case)
        self.assertVerdict(result, 1, "check: fail: git config user.email is unset.")
        self.assertEqual(self.environment("0022"), result.stdout.splitlines())
        self.assertEqual([], case.calls())

    def test_the_hook_does_not_log_the_environment(self):
        # The hook's lines are #68's, unchanged; HookTests asserts them whole.
        case = Case(self, change="docs/notes.md")
        result = case.run(hook=True, umask=0o077)
        self.assertEqual(0, result.status, result.stderr)
        self.assertNotIn("shell:", result.stdout + result.stderr)
        self.assertNotIn("mask", result.stdout + result.stderr)

    def test_failures_end_on_the_verdict_and_stop_there(self):
        cases = {
            "the build": ({"dotnet": "build"}, "src/App/App.cs", "check: fail: the solution does not build.",
                          FULL_PYTHON_CHECKS + BUILD),
            "the accepted advisories": ({"python3": "tools/nuget_audit_accepted.py"}, "src/App/App.cs",
                                        "check: fail: an accepted package advisory breaks Directory.Build.props's "
                                        "rule, or none was judged.", FULL_PYTHON_CHECKS + BUILT),
            "the tests": ({"dotnet": "test"}, "src/App/App.cs", "check: fail: the tests failed.",
                          FULL_PYTHON_CHECKS + BUILT + TESTS),
            "the smoke test": ({"smoke": "Debug"}, "src/App/App.cs", "check: fail: the smoke test failed.",
                               FULL_PYTHON_CHECKS + BUILT + TESTS + SMOKE),
            "the gateway image": ({"image": "*"}, "src/App/App.cs",
                                  "check: fail: the image check failed; see image-check's diagnostic "
                                  "above.", FULL_PYTHON_CHECKS + BUILT + TESTS + SMOKE + IMAGE),
            "terraform test": ({"terraform": "test"}, "infra/roots/a/main.tf",
                               "check: fail: terraform test failed in infra/modules/m.",
                               FULL_PYTHON_CHECKS + terraform_checks() + TERRAFORM_TESTS[:1]),
            "A-05": ({"python3": ".github/path-ownership.py"}, "docs/notes.md",
                     "check: fail: check A-05 failed.", PYTHON_CHECKS[:1]),
        }
        for name, (fails_on, change, verdict, calls) in cases.items():
            with self.subTest(failing=name):
                case = Case(self, change=change, fails_on=fails_on)
                result = self.full(case)
                self.assertVerdict(result, 1, verdict)
                self.assertEqual(calls, case.calls())
                self.assertNotIn("--no-verify", result.stderr)

    def test_an_owner_only_file_fails_the_verdict_with_the_fix(self):
        case = Case(self, change="src/App/App.cs")
        (case.work / "src" / "App" / "App.cs").chmod(0o600)
        result = self.full(case)
        self.assertVerdict(result, 1, "check: fail: a tracked file only its owner can read is a file the "
                                      "gateway's container cannot read; run chmod go+r on it.")
        self.assertIn("src/App/App.cs", result.stderr.splitlines())
        self.assertEqual(FULL_PYTHON_CHECKS, case.calls())

    def test_the_file_modes_fail_rather_than_pass_when_they_cannot_be_read(self):
        # Without xargs nothing is judged, and an empty list is what a clean tree gives: the check
        # must say it judged nothing rather than pass (#205's review).
        case = Case(self, change="docs/notes.md")
        (case.bin / "xargs").unlink()
        result = self.full(case)
        self.assertVerdict(result, 1, "check: fail: the file modes were not judged: git ls-files or "
                                      "xargs failed.")

    def test_a_missing_tool_fails_rather_than_skipping(self):
        # The hook skips a check whose tool is missing and passes; a verdict must not hide that.
        for tool, change in (("python3", "docs/notes.md"), ("terraform", "infra/roots/a/main.tf"),
                             ("dotnet", "src/App/App.cs")):
            with self.subTest(tool=tool):
                case = Case(self, change=change, missing=(tool,))
                result = self.full(case)
                self.assertVerdict(result, 1, f"check: fail: {tool} is not on PATH.")

    def test_no_base_fails_rather_than_skipping_a_05(self):
        case = Case(self, origin=False)
        case.git("branch", "-q", "-m", "main", "trunk", cwd=case.work)
        result = self.full(case)
        self.assertVerdict(result, 1, "check: fail: no origin/main or main to judge against; name one with --base.")

    def test_a_named_base_that_does_not_resolve(self):
        for mode in ((), ("--full", "--port", PORT)):
            with self.subTest(mode=mode or "the hook's"):
                case = Case(self, change="docs/notes.md")
                result = case.run(*mode, "--base", "no-such-ref")
                self.assertEqual(1, result.status)
                self.assertIn("no commit no-such-ref to judge against.", result.stderr)
                self.assertEqual([], case.calls())

    def test_an_unexpected_failure_still_ends_on_the_verdict(self):
        # Outside any repository, the first git call fails, which no fail() line names.
        case = Case(self)
        outside = case.dir / "outside"
        outside.mkdir()
        result = case.run("--full", "--port", PORT, cwd=outside)
        self.assertEqual(1, result.status)
        self.assertRegex(result.last_line(result.stderr), r"^check: fail: stopped with status \d+\.$")

    def test_usage_errors(self):
        for args, message in (
            (("--full",), "--full needs --port <port>"),
            (("--full", "--port"), "--port needs a value"),
            (("--full", "--port", "eighty"), "--port takes a number, not eighty"),
            (("--port", PORT), "--port is for --full"),
            (("--skip-tests",), "--skip-tests is for --full"),
            (("--base",), "--base needs a value"),
            (("--fast",), "unknown argument --fast"),
        ):
            with self.subTest(args=args):
                case = Case(self)
                result = case.run(*args)
                self.assertEqual(2, result.status, result.stderr)
                self.assertEqual(f"check: fail: {message}.", result.last_line(result.stderr))
                self.assertIn("usage: tools/check.sh", result.stderr)
                self.assertEqual([], case.calls())


class HalfSearchTests(CheckTestCase):
    """#2043: a search for a half that does not complete fails the check, naming the half. Read as a
    no, it skipped what the change had earned and the check passed."""

    HALVES = (("build", "BannedSymbols", "src/App/App.cs"),
              ("terraform", "terraform-floor", "infra/roots/a/main.tf"),
              ("workflows", "workflows/", ".claude/workflows/alpha.js"))

    def assertNotJudged(self, half: str, result: Result):
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual(f"check: fail: could not search the changed files for the {half} half, so "
                         "whether it runs was not judged.", result.last_line(result.stderr))

    def test_a_classifier_search_that_fails_fails_the_check(self):
        for half, pattern, change in self.HALVES:
            with self.subTest(half=half):
                case = Case(self, extra=WORKFLOW_SCRIPTS, change=change)
                fail_tool(case, "grep", f'[[ "$1" = -E && "$2" = *{pattern}* ]]', 2)
                self.assertNotJudged(half, case.run("--full", "--port", PORT))


class MovedFileTests(CheckTestCase):
    def test_a_file_moved_out_of_a_half_runs_that_half(self):
        # The review of #2120: git lists a move by its new path alone unless told not to.
        case = Case(self, extra={"infra/roots/a/extra.tf": "# a file that moves, long enough to be seen as one\n"})
        case.git("mv", "infra/roots/a/extra.tf", "docs/extra.tf", cwd=case.work)
        case.git("commit", "-q", "-m", "Move extra.tf", cwd=case.work)
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(FULL_PYTHON_CHECKS + terraform_checks() + TERRAFORM_TESTS, case.calls())


class BothHalvesTests(CheckTestCase):
    """--both-halves: both halves run whatever the diff touches. On main the diff against
    origin/main is empty, and #68's second box asks for the full mode green there."""

    def test_an_empty_diff_runs_nothing_heavy_without_it(self):
        # The case --both-halves exists for: main's own diff, which earns every skip.
        case = Case(self)
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"check: pass: {FULL_RAN}.", result.last_line(result.stdout))
        self.assertEqual(FULL_PYTHON_CHECKS, case.calls())

    def test_the_full_check_runs_everything_on_an_empty_diff(self):
        case = Case(self)
        result = case.run("--full", "--port", PORT, "--both-halves")
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(
            f"check: pass: {FULL_RAN}, the build, the accepted advisories, the tests, the smoke test, the gateway image, Terraform {FLOOR}, "
            "the Terraform tests, the Dockerfiles' lint.",
            result.last_line(result.stdout))
        self.assertEqual(FULL_PYTHON_CHECKS + BUILT + TESTS + SMOKE + IMAGE + terraform_checks() + TERRAFORM_TESTS
                         + LINT, case.calls())
        self.assertNotIn("skipped", result.stdout)

    def test_the_hooks_checks_run_both_halves_on_a_docs_only_change(self):
        case = Case(self, change="docs/notes.md")
        result = case.run("--both-halves")
        self.assertEqual(0, result.status, result.stderr)
        self.assertLines([at_the_floor("pre-push", case.bin / "terraform"), the_cache("pre-push", case.home),
                          f"pre-push: {HOOK_RAN}, the build, the accepted advisories, Terraform {FLOOR} pass."], result.stdout)
        self.assertEqual(PYTHON_CHECKS + BUILT + terraform_checks(), case.calls())


LINT_SKIPPED = "check: the Dockerfiles' lint skipped: no Dockerfile, .hadolint.yaml or tools/dockerfile-lint.sh changed."


def poc2_own_tf(*files: str) -> str:
    """The failure that names each regular .tf file under infra/envs/poc2, typed here from #1784
    rather than read from the script."""
    return ("infra/envs/poc2 holds Terraform of its own, where only symbolic links to the first "
            f"cell's .tf files belong: {', '.join(files)}.")


def fail_tool(case: Case, tool: str, condition: str, status: int):
    """Swap one of the case's tools, after the case has set itself up with it, for one that exits
    with the status when the bash condition holds and runs the real tool otherwise."""
    real = os.path.realpath(shutil.which(tool))
    (case.bin / tool).unlink()
    case.write_executable(case.bin / tool, "#!/bin/bash\n"
                          f"if {condition}; then\n"
                          f'  echo "{tool} double: failed" >&2\n'
                          f"  exit {status}\n"
                          "fi\n"
                          f'exec {shlex.quote(real)} "$@"\n')


class Poc2SymlinkTests(CheckTestCase):
    """#1784's third box: the Terraform half fails on a regular .tf file under infra/envs/poc2 and
    names it, passes on a tree of symbolic links, and passes with no infra/envs/poc2, so the second
    cell's roots and bootstrap stay the first cell's code under a second set of inputs (#1250 Q9)."""

    OWN = ("infra/envs/poc2/bootstrap/main.tf", "infra/envs/poc2/platform/main.tf")

    def test_a_regular_tf_file_fails_the_hook_and_is_named(self):
        case = Case(self, change=self.OWN)
        result = case.run(hook=True)
        self.assertEqual(1, result.status, result.stdout)
        self.assertLines([HOOK_BUILD_SKIPPED], result.stdout)
        self.assertLines([f"pre-push: {poc2_own_tf(*self.OWN)}", HOOK_FIX], result.stderr)
        # It needs no Terraform beyond the version the half asks first: nothing is validated.
        self.assertEqual(PYTHON_CHECKS + [["terraform", "version"]], case.calls())

    def test_a_regular_tf_file_fails_the_full_check(self):
        case = Case(self, change=self.OWN[1])
        result = case.run("--full", "--port", PORT)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual(f"check: fail: {poc2_own_tf(self.OWN[1])}", result.last_line(result.stderr))

    def test_a_listing_that_fails_fails_the_check(self):
        # #2053: the find failed, listed nothing, and the check passed over a regular .tf file.
        case = Case(self, change=self.OWN[1])
        fail_tool(case, "find", '[ "$1" = infra/envs/poc2 ]', 1)
        result = case.run("--full", "--port", PORT)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: could not list the .tf files under infra/envs/poc2, so whether "
                         "they are links was not judged.", result.last_line(result.stderr))

    def test_a_tree_of_symbolic_links_passes(self):
        # The second cell's own inputs are regular files; only its .tf files must be links.
        case = Case(self)
        for root, target in (("platform", "../../../roots/a/main.tf"),
                             ("bootstrap", "../../../modules/m/main.tf")):
            directory = case.work / "infra" / "envs" / "poc2" / root
            directory.mkdir(parents=True)
            (directory / "main.tf").symlink_to(target)
        inputs = case.work / "infra" / "envs" / "poc2" / "platform" / "terraform.tfvars"
        inputs.write_text('cell = "poc2"\n')
        inputs.chmod(0o644)
        case.git("add", "infra/envs/poc2", cwd=case.work)
        case.git("commit", "-q", "-m", "Add poc2", cwd=case.work)
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"pre-push: {HOOK_RAN}, Terraform {FLOOR} pass.", result.last_line(result.stdout))
        self.assertEqual("", result.stderr)
        validated = [call[1] for call in case.calls() if call[-1] == "validate"]
        self.assertEqual(["-chdir=infra/envs/poc2/bootstrap", "-chdir=infra/envs/poc2/platform",
                          *(f"-chdir={root}" for root in ROOTS)], validated)

    def test_no_poc2_passes(self):
        # The first cell's directory holds regular .tf files and is not held to the rule.
        case = Case(self, change="infra/envs/poc/platform/main.tf")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"pre-push: {HOOK_RAN}, Terraform {FLOOR} pass.", result.last_line(result.stdout))
        self.assertEqual("", result.stderr)


class CiPoc2SymlinkTests(CheckTestCase):
    """#2107: CI's Terraform job holds the same rule through the same file, with no Terraform. The
    step's block runs here as the workflow holds it."""

    STEP_ID = "poc2-links"
    PASSES = "infra/envs/poc2 holds no Terraform of its own, or is not there"

    def run_step(self, case: Case) -> subprocess.CompletedProcess:
        script = textwrap.dedent(ci_step(self, self.STEP_ID).split("        run: |\n", 1)[1])
        return subprocess.run([BASH, "-c", script], cwd=case.work, env=case.env(), capture_output=True,
                              text=True, timeout=30)

    def test_a_regular_tf_file_fails_it_and_is_named(self):
        case = Case(self, change=Poc2SymlinkTests.OWN, missing=("terraform",))
        completed = self.run_step(case)
        self.assertEqual(1, completed.returncode, completed.stderr)
        self.assertLines([f"::error::{poc2_own_tf(*Poc2SymlinkTests.OWN)}"], completed.stdout)

    def test_a_listing_that_fails_fails_it(self):
        case = Case(self, change="infra/envs/poc2/README.md")
        fail_tool(case, "find", '[ "$1" = infra/envs/poc2 ]', 1)
        completed = self.run_step(case)
        self.assertEqual(1, completed.returncode, completed.stderr)
        self.assertLines(["::error::could not list the .tf files under infra/envs/poc2, so whether they are "
                          "links was not judged."], completed.stdout)

    def test_links_and_the_cells_own_inputs_pass(self):
        case = Case(self, change="infra/envs/poc2/platform/terraform.tfvars")
        (case.work / "infra" / "envs" / "poc2" / "platform" / "main.tf").symlink_to("../../../roots/a/main.tf")
        completed = self.run_step(case)
        self.assertEqual(0, completed.returncode, completed.stdout + completed.stderr)
        self.assertLines([self.PASSES], completed.stdout)

    def test_no_poc2_passes(self):
        completed = self.run_step(Case(self, change="infra/envs/poc/platform/main.tf"))
        self.assertEqual(0, completed.returncode, completed.stdout + completed.stderr)
        self.assertLines([self.PASSES], completed.stdout)

    def test_a_missing_rule_file_fails_it(self):
        case = Case(self)
        (case.work / "tools" / "poc2-links.sh").unlink()
        self.assertNotEqual(0, self.run_step(case).returncode)


class TerraformListingTests(CheckTestCase):
    """#2054: the check lists the directories it validates and tests with `find`. One that failed
    partway left directories out, and the check passed over what it had not run."""

    def full(self, pattern: str, listed: str) -> tuple[Case, Result]:
        """A full check whose find for the pattern lists one directory and then fails."""
        case = Case(self, change="infra/roots/a/main.tf")
        fail_tool(case, "find", f'[ "$1" = infra ] && [[ " $* " = *" {pattern} "* ]] && echo {listed}', 1)
        return case, case.run("--full", "--port", PORT)

    def test_a_listing_to_validate_that_fails_fails_the_check(self):
        case, result = self.full("*.tf", ROOTS[0])
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: could not list the directories under infra/ that hold .tf files, so not "
                         "every one was validated.", result.last_line(result.stderr))
        self.assertEqual([], [call for call in case.calls() if call[-1] == "validate"])

    def test_a_listing_to_test_that_fails_fails_the_check(self):
        case, result = self.full("*.tftest.hcl", TEST_DIRS[0])
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: could not list the directories under infra/ that hold *.tftest.hcl files, "
                         "so not every one was tested.", result.last_line(result.stderr))
        self.assertEqual([], [call for call in case.calls() if call[-1] == "test"])


class DockerfileLintTests(CheckTestCase):
    """#785's fourth box: under --full, a change to a Dockerfile, at the top level or at any depth,
    to .hadolint.yaml or to tools/dockerfile-lint.sh runs the script, after Terraform and before the
    companions, and the verdict names it; its failure fails the verdict; any other change skips it and
    says so; and the hook never runs it."""

    def full(self, case: Case, *extra: str) -> Result:
        return case.run("--full", "--port", PORT, *extra)

    def test_a_dockerfile_or_its_lints_inputs_run_it(self):
        for change, before in (("Dockerfile", []),
                               ("tools/bench/floor/Dockerfile", []),
                               (".hadolint.yaml", []),
                               ("tools/dockerfile-lint.sh", []),
                               ("src/App/Dockerfile", BUILT + TESTS + SMOKE + IMAGE)):
            with self.subTest(change=change):
                case = Case(self, change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stdout + result.stderr)
                self.assertEqual(FULL_PYTHON_CHECKS + before + LINT, case.calls())
                self.assertTrue(result.last_line(result.stdout).endswith(", the Dockerfiles' lint."),
                                result.last_line(result.stdout))
                # Shown, not hidden: hadolint's findings are the log a lane reads.
                self.assertIn("lint double ran: ", result.stdout)
                self.assertNotIn(LINT_SKIPPED, result.stdout.splitlines())

    def test_it_runs_after_terraform_and_before_the_companions(self):
        case = Case(self, extra=SCRIPTS, change=("tools/bench/floor/Dockerfile", "infra/roots/a/main.tf",
                                                 "tools/thing.sh"))
        result = self.full(case)
        self.assertEqual(0, result.status, result.stdout + result.stderr)
        self.assertEqual(FULL_PYTHON_CHECKS + terraform_checks() + TERRAFORM_TESTS + LINT
                         + [companion("tools/thing_tests.py")], case.calls())
        self.assertEqual(f"check: pass: {FULL_RAN}, Terraform {FLOOR}, the Terraform tests, the Dockerfiles' lint, "
                         "the test companion tools/thing_tests.py.", result.last_line(result.stdout))

    def test_any_other_change_skips_it_and_says_so(self):
        for change in ("docs/notes.md", "src/App/App.cs", "docs/Dockerfile.md", "src/App/Dockerfile.dev",
                       "infra/roots/a/main.tf"):
            with self.subTest(change=change):
                case = Case(self, change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stdout + result.stderr)
                self.assertNotIn(LINT[0], case.calls())
                self.assertIn(LINT_SKIPPED, result.stdout.splitlines())
                self.assertNotIn("lint", result.last_line(result.stdout))

    def test_a_failing_lint_fails_the_verdict_and_stops_there(self):
        case = Case(self, extra=SCRIPTS, change=("tools/bench/floor/Dockerfile", "tools/thing.sh"),
                    fails_on={"lint": "*"})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: hadolint failed a Dockerfile, or did not run.", result.last_line(result.stderr))
        self.assertEqual(FULL_PYTHON_CHECKS + LINT, case.calls())

    def test_it_is_timed_as_a_step_of_its_own(self):
        case = Case(self, change="tools/bench/floor/Dockerfile")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(ELAPSED_STEPS + ["the Dockerfiles' lint", REACH, "total"],
                         [step for _, step, _ in result.elapsed()])

    def test_the_hook_never_runs_it(self):
        case = Case(self, change="tools/bench/floor/Dockerfile")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(PYTHON_CHECKS, case.calls())
        self.assertLines([HOOK_BUILD_SKIPPED, HOOK_TERRAFORM_SKIPPED, f"pre-push: {HOOK_RAN} pass."], result.stdout)


OUTSTANDING = "Outstanding: box 2 waits on a change request."
OUTSTANDING_IDS = "Outstanding test ids: none"
PART_ROW_FAIL = ("a part-row merge lacks a line docs/agents/landing-work.md requires of a row that "
                 "stays unfinished.")


def part_row_missing(me: str, sha: str, subject: str, line: str) -> str:
    """The line the check writes for one part-row merge lacking one line (#291)."""
    return f'{me}: the part-row merge {sha} "{subject}" has no line starting "{line}".'


class PartRowMergeTests(CheckTestCase):
    """#291: a "Merge part of task" commit carries the two lines docs/agents/landing-work.md asks of
    a row that lands unfinished, `Outstanding:` and `Outstanding test ids:`. On #287 row 6.7's merge
    340fd07 carried neither, and nothing caught it before later commits sat on top of it."""

    def full(self, case: Case, *extra: str) -> Result:
        return case.run("--full", "--port", PORT, *extra)

    @staticmethod
    def short(case: Case, ref: str = "HEAD") -> str:
        return subprocess.run(["git", "rev-parse", "--short", ref], cwd=case.work, env=case.env(),
                              capture_output=True, text=True, check=True).stdout.strip()

    def merge(self, case: Case, subject: str, *body: str) -> str:
        """Merges a one-commit side branch into `task` with --no-ff and the message `subject`, a
        blank line, then `body`'s lines; returns the merge's short sha."""
        side = f"side-{len(list(case.work.glob('docs/side-*.md')))}"
        case.git("checkout", "-q", "-b", side, cwd=case.work)
        path = case.work / "docs" / f"{side}.md"
        path.write_text(f"{side}\n")
        path.chmod(0o644)
        case.git("add", str(path.relative_to(case.work)), cwd=case.work)
        case.git("commit", "-q", "-m", f"Task {side}: a change", cwd=case.work)
        case.git("checkout", "-q", "task", cwd=case.work)
        message = subject + ("\n\n" + "\n".join(body) if body else "")
        case.git("merge", "-q", "--no-ff", "-m", message, side, cwd=case.work)
        return self.short(case)

    def test_a_missing_outstanding_line_fails_naming_the_merge_and_the_line(self):
        case = Case(self, change="docs/notes.md")
        subject = "Merge part of task 6.7: operating notes"
        sha = self.merge(case, subject, "What landed.", "", "Ticket: #62", OUTSTANDING_IDS)
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertLines([part_row_missing("check", sha, subject, "Outstanding:"),
                          f"check: fail: {PART_ROW_FAIL}"], result.stderr)
        # Held before the roadmap, after the steering check, whose range it shares.
        self.assertEqual(PYTHON_CHECKS[:2], case.calls())

    def test_a_missing_outstanding_test_ids_line_is_reported_on_its_own(self):
        case = Case(self, change="docs/notes.md")
        subject = "Merge part of task issue-241: certs.sh resolves its Region"
        sha = self.merge(case, subject, "What landed.", "", "Ticket: #241", OUTSTANDING)
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertLines([part_row_missing("check", sha, subject, "Outstanding test ids:"),
                          f"check: fail: {PART_ROW_FAIL}"], result.stderr)

    def test_both_missing_are_each_reported_and_a_mention_mid_line_is_not_the_line(self):
        case = Case(self, change="docs/notes.md")
        subject = "Merge part of task 6.7: operating notes"
        sha = self.merge(case, subject, "It should have had an Outstanding: line and an",
                         "  Outstanding test ids: line, and has neither at the start of a line.")
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertLines([part_row_missing("check", sha, subject, "Outstanding:"),
                          part_row_missing("check", sha, subject, "Outstanding test ids:"),
                          f"check: fail: {PART_ROW_FAIL}"], result.stderr)

    def test_both_lines_present_pass(self):
        case = Case(self, change="docs/notes.md")
        self.merge(case, "Merge part of task issue-241: certs.sh resolves its Region", "What landed.", "",
                   "Ticket: #241", OUTSTANDING, "the request's two ci.yml steps.", OUTSTANDING_IDS)
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"check: pass: {FULL_RAN}.", result.last_line(result.stdout))
        self.assertNotIn("part-row", result.stderr)

    def test_a_full_row_merge_is_held_to_neither_line(self):
        case = Case(self, change="docs/notes.md")
        for subject in ("Merge task 6.7: operating notes", "Merge tasks issue-145 and issue-146: StageHost"):
            self.merge(case, subject, "What landed.", "", "Ticket: #62")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"check: pass: {FULL_RAN}.", result.last_line(result.stdout))

    def test_every_offending_merge_is_named_before_the_verdict(self):
        # A plural subject is the same rule: "Merge part of tasks" is in main's history once.
        case = Case(self, change="docs/notes.md")
        first = "Merge part of task 2.4: one"
        first_sha = self.merge(case, first, OUTSTANDING_IDS)
        self.merge(case, "Merge part of task 2.5: fine", OUTSTANDING, OUTSTANDING_IDS)
        second = "Merge part of tasks 2.6 and 2.7: two"
        second_sha = self.merge(case, second, OUTSTANDING)
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        # Newest first, as git log lists them.
        self.assertLines([part_row_missing("check", second_sha, second, "Outstanding test ids:"),
                          part_row_missing("check", first_sha, first, "Outstanding:"),
                          f"check: fail: {PART_ROW_FAIL}"], result.stderr)

    def test_a_part_row_commit_that_is_not_a_merge_is_held_too(self):
        # The subject is the convention roadmap.py and land.sh read, whatever the commit's shape.
        case = Case(self, change="docs/notes.md")
        subject = "Merge part of task 2.4: squashed"
        case.git("commit", "-q", "--allow-empty", "-m", subject, cwd=case.work)
        sha = self.short(case)
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertIn(part_row_missing("check", sha, subject, "Outstanding:"), result.stderr.splitlines())

    def test_a_merge_the_base_already_has_is_not_judged(self):
        # 340fd07 is on main and stays there: the check judges what the branch adds, from its base.
        case = Case(self)
        case.git("checkout", "-q", "main", cwd=case.work)
        subject = "Merge part of task 6.7: operating notes"
        case.git("commit", "-q", "--allow-empty", "-m", subject, cwd=case.work)
        case.git("push", "-q", "origin", "main", cwd=case.work)
        case.git("checkout", "-q", "task", cwd=case.work)
        case.git("merge", "-q", "--ff-only", "main", cwd=case.work)
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        # Nor one before a base the caller names, as an overnight lane names its fork point.
        sha = self.merge(case, subject)
        self.merge(case, "Merge part of task 6.8: later", OUTSTANDING, OUTSTANDING_IDS)
        result = self.full(case, "--base", sha)
        self.assertEqual(0, result.status, result.stderr)

    def test_the_hook_holds_it_too(self):
        case = Case(self, change="docs/notes.md")
        subject = "Merge part of task 6.7: operating notes"
        sha = self.merge(case, subject, OUTSTANDING_IDS)
        result = case.run(hook=True)
        self.assertEqual(1, result.status, result.stdout)
        self.assertLines([part_row_missing("pre-push", sha, subject, "Outstanding:"),
                          f"pre-push: {PART_ROW_FAIL}", HOOK_FIX], result.stderr)


class CiPartRowMergeTests(CheckTestCase):
    """#2107: CI's Documents job holds the same rule through the same file, on a pull request. The
    step's block runs here as the workflow holds it."""

    STEP_ID = "part-row-merges"
    SUBJECT = "Merge part of task 6.7: operating notes"

    merge = PartRowMergeTests.merge
    short = staticmethod(PartRowMergeTests.short)

    def run_step(self, case: Case, base: str = "origin/main") -> subprocess.CompletedProcess:
        script = textwrap.dedent(ci_step(self, self.STEP_ID).split("        run: |\n", 1)[1])
        return subprocess.run([BASH, "-c", script], cwd=case.work, env={**case.env(), "BASE": base},
                              capture_output=True, text=True, timeout=30)

    def test_it_runs_on_a_pull_request_over_the_base_the_decision_step_resolved(self):
        step = ci_step(self, self.STEP_ID)
        self.assertIn("        if: ${{ github.event_name == 'pull_request' }}\n", step)
        self.assertIn("          BASE: ${{ steps.touches.outputs.base }}\n", step)

    def test_a_merge_missing_either_line_fails_it_and_is_named(self):
        for present, absent in ((OUTSTANDING_IDS, "Outstanding:"), (OUTSTANDING, "Outstanding test ids:")):
            with self.subTest(absent=absent):
                case = Case(self, change="docs/notes.md")
                sha = self.merge(case, self.SUBJECT, "What landed.", "", present)
                completed = self.run_step(case)
                self.assertEqual(1, completed.returncode, completed.stderr)
                self.assertLines([part_row_missing("part-row-merges", sha, self.SUBJECT, absent)],
                                 completed.stderr)
                self.assertLines([f"::error::{PART_ROW_FAIL}"], completed.stdout)

    def test_both_lines_pass(self):
        case = Case(self, change="docs/notes.md")
        self.merge(case, self.SUBJECT, OUTSTANDING, OUTSTANDING_IDS)
        completed = self.run_step(case)
        self.assertEqual(0, completed.returncode, completed.stdout + completed.stderr)
        self.assertLines(["every part-row merge from origin/main to HEAD carries its Outstanding lines"],
                         completed.stdout)

    def test_a_base_that_does_not_resolve_fails_it(self):
        # The decision step's output is empty when it resolved no base.
        case = Case(self, change="docs/notes.md")
        for base in ("", "origin/gone"):
            with self.subTest(base=base):
                completed = self.run_step(case, base)
                self.assertEqual(1, completed.returncode, completed.stderr)
                self.assertLines([f"::error::the part-row merges were not judged: no commit '{base}' to judge "
                                  "from."], completed.stdout)

    def test_a_git_that_fails_fails_it(self):
        for command, reason in (("log", "git log failed"), ("show", "git show failed on "),
                                ("rev-parse --short", "git rev-parse failed on ")):
            with self.subTest(command=command):
                case = Case(self, change="docs/notes.md")
                self.merge(case, self.SUBJECT, OUTSTANDING, OUTSTANDING_IDS)
                fail_tool(case, "git", f'[[ "$*" = "{command} "* ]]', 128)
                completed = self.run_step(case)
                self.assertEqual(1, completed.returncode, completed.stderr)
                self.assertTrue(completed.stdout.startswith(
                    f"::error::the part-row merges were not judged: {reason}"), completed.stdout)

    def test_a_missing_rule_file_fails_it(self):
        case = Case(self)
        (case.work / "tools" / "part-row-merges.sh").unlink()
        self.assertNotEqual(0, self.run_step(case).returncode)


LANDING_FAIL = ("a full-landing merge names a ticket with an open box or a plan row with an open part ticket, "
                "or the full-landing merges were not judged.")
LANDING_FAIL_FULL = ("a full-landing merge names a ticket with an open box or a plan row with an open part ticket, "
                     "or its tickets could not be read, which the full check fails and the hook passes, or the "
                     "full-landing merges were not judged.")


class FullLandingMergeTests(CheckTestCase):
    """#296: tools/landing_subjects.py is run over the range the part-row merges are judged on, in
    both modes, and its failure fails the check. What it judges is its own companion's to prove,
    tools/landing_subjects_tests.py; here python3 is a double, as for every Python check."""

    def test_the_full_check_runs_it_over_the_base_the_caller_names(self):
        case = Case(self, change="docs/notes.md")
        fork = subprocess.run(["git", "rev-parse", "HEAD~1"], cwd=case.work, env=case.env(),
                              capture_output=True, text=True, check=True).stdout.strip()
        result = case.run("--full", "--port", PORT, "--base", fork)
        self.assertEqual(0, result.status, result.stderr)
        self.assertIn(["python3", "-I", "tools/landing_subjects.py", "--base", fork, "--fail-unchecked"],
                      case.calls())

    def test_only_the_full_check_fails_a_ticket_it_could_not_read(self):
        # #894: the hook lets an offline push through; the full check, which a lane and the
        # overnight integrate gate run, holds what it could not read.
        for mode, expected in (((), LANDING_SUBJECTS), (("--full", "--port", PORT), LANDING_SUBJECTS_FULL)):
            with self.subTest(mode=mode or "the hook's"):
                case = Case(self, change="docs/notes.md")
                result = case.run(*mode)
                self.assertEqual(0, result.status, result.stderr)
                self.assertEqual([expected], [call for call in case.calls() if "tools/landing_subjects.py" in call])

    def test_a_held_merge_fails_the_full_check_before_the_roadmap(self):
        case = Case(self, change="docs/notes.md", fails_on={"python3": "tools/landing_subjects.py"})
        result = case.run("--full", "--port", PORT)
        self.assertEqual(1, result.status, result.stdout)
        self.assertLines(["python3 double failed: -I tools/landing_subjects.py --base origin/main --fail-unchecked",
                          f"check: fail: {LANDING_FAIL_FULL}"], result.stderr)
        self.assertEqual(FULL_PYTHON_CHECKS[:3], case.calls())

    def test_the_hook_holds_it_too(self):
        case = Case(self, change="docs/notes.md", fails_on={"python3": "tools/landing_subjects.py"})
        result = case.run(hook=True)
        self.assertEqual(1, result.status, result.stdout)
        self.assertLines(["python3 double failed: -I tools/landing_subjects.py --base origin/main",
                          f"pre-push: {LANDING_FAIL}", HOOK_FIX], result.stderr)
        self.assertEqual(PYTHON_CHECKS[:3], case.calls())

    def test_the_header_says_what_it_catches(self):
        header = "\n".join(line for line in SCRIPT.read_text().splitlines() if line.startswith("#"))
        self.assertIn("tools/landing_subjects.py", header)
        self.assertIn('"Merge task"', header)
        self.assertIn("open `- [ ]` box", header)
        # #894: the header says the two modes part on a ticket the check could not read.
        self.assertIn("--full passes it --fail-unchecked", header)


class FloorTests(CheckTestCase):
    """#69: a Terraform change checked here is checked by the Terraform CI runs, the floor that
    .terraform-version names, when this machine has it; when it does not, the check names the
    version it used instead, so a green result never hides the substitution."""

    def test_the_floor_in_its_directory_runs_every_terraform_call_and_is_named(self):
        case = Case(self, change="infra/roots/a/main.tf", path_terraform=LATER, floor_terraform=FLOOR)
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(
            FULL_PYTHON_CHECKS + as_run_by("floor-terraform", terraform_checks() + TERRAFORM_TESTS),
            case.calls())
        self.assertIn(at_the_floor("check", case.floor), result.stdout.splitlines())
        self.assertEqual(f"check: pass: {FULL_RAN}, Terraform {FLOOR}, the Terraform tests.",
                         result.last_line(result.stdout))
        self.assertEqual("", result.stderr)

    def test_without_the_floor_the_version_used_is_named_in_the_warning_and_the_verdict(self):
        # Box 4: a green result says it was not the floor, in the lines a log's tail shows.
        case = Case(self, change="infra/roots/a/main.tf", path_terraform=LATER)
        path = case.bin / "terraform"
        warning = [f"check: warning: Terraform {LATER} from {path}, not the floor {FLOOR} that "
                   ".terraform-version names and CI runs.",
                   "check: tools/preflight.sh says how to install the floor."]
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(FULL_PYTHON_CHECKS + terraform_checks() + TERRAFORM_TESTS, case.calls())
        self.assertLines(warning, result.stderr)
        self.assertEqual(f"check: pass: {FULL_RAN}, Terraform {LATER} instead of the floor {FLOOR}, "
                         "the Terraform tests.", result.last_line(result.stdout))

    def test_the_hook_names_the_substitute_too(self):
        case = Case(self, change="infra/roots/a/main.tf", path_terraform=LATER)
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertLines([f"pre-push: warning: Terraform {LATER} from {case.bin / 'terraform'}, not the "
                          f"floor {FLOOR} that .terraform-version names and CI runs.",
                          "pre-push: tools/preflight.sh says how to install the floor."], result.stderr)
        self.assertLines([HOOK_BUILD_SKIPPED, the_cache("pre-push", case.home),
                          f"pre-push: {HOOK_RAN}, Terraform {LATER} instead of the floor {FLOOR} pass."],
                         result.stdout)

    def test_a_terraform_that_reports_no_version_is_named_as_such(self):
        # Whatever the PATH holds, the verdict must not read as the floor.
        case = Case(self, change="infra/roots/a/main.tf", path_terraform="")
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"check: pass: {FULL_RAN}, Terraform of no known version instead of the floor "
                         f"{FLOOR}, the Terraform tests.", result.last_line(result.stdout))

    def test_a_floor_directory_holding_another_version_is_not_the_floor(self):
        # A binary is the floor by what it reports, not by where it sits.
        case = Case(self, change="infra/roots/a/main.tf", path_terraform=LATER, floor_terraform="1.10.5")
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(FULL_PYTHON_CHECKS + [["floor-terraform", "version"]] + terraform_checks() + TERRAFORM_TESTS,
                         case.calls())
        self.assertIn(f"Terraform {LATER} instead of the floor {FLOOR}", result.last_line(result.stdout))

    def test_the_floor_runs_where_no_terraform_is_on_path(self):
        case = Case(self, change="infra/roots/a/main.tf", missing=("terraform",), floor_terraform=FLOOR)
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual("", result.stderr)
        self.assertEqual(f"pre-push: {HOOK_RAN}, Terraform {FLOOR} pass.", result.last_line(result.stdout))

    def test_neither_the_floor_nor_a_terraform_on_path(self):
        case = Case(self, change="infra/roots/a/main.tf", missing=("terraform",))
        hook = case.run(hook=True)
        self.assertEqual(0, hook.status, hook.stderr)
        self.assertLines(["pre-push: Terraform not checked: terraform is not on PATH."], hook.stderr)
        full = case.run("--full", "--port", PORT)
        self.assertEqual(1, full.status)
        self.assertEqual("check: fail: terraform is not on PATH.", full.last_line(full.stderr))

    def test_a_file_that_names_no_exact_version_fails_both_modes(self):
        # A range or `latest` would have CI install the newest release that matches, not the floor.
        for text in ("<1.12.0\n", "latest\n", "1.11\n", "1.11.0\n1.12.0\n", "1.11.0 \n", ""):
            for mode in ((), ("--full", "--port", PORT)):
                with self.subTest(text=text, mode=mode or "the hook's"):
                    case = Case(self, change="infra/roots/a/main.tf", floor_file=text)
                    result = case.run(*mode)
                    self.assertEqual(1, result.status)
                    self.assertIn(".terraform-version does not name one exact version, such as 1.11.0, so "
                                  "nothing says which Terraform CI runs.", result.stderr)
                    self.assertEqual(FULL_PYTHON_CHECKS if mode else PYTHON_CHECKS, case.calls())


# The lock tools/check.sh holds in the provider cache around each init, typed from #1502's design
# rather than read from the script.
CACHE_LOCK = ".tools-check-init.lock"
# How long a pid file that names no pid is waited on before it is taken over, typed from check.sh's
# cache_lock_grace.
CACHE_GRACE = 10

# A mkdir that answers as uutils' mkdir 0.10.0, Ubuntu 26.04's, did under a race (#1535's review):
# it looks for the directory, fails if it is there, and otherwise makes it as `mkdir -p` would, so
# two runs that both looked before either made it are both told they made it. The pause holds the
# window open; a call with an option, `mkdir -p` among them, goes to the real mkdir.
RACING_MKDIR = """#!/bin/sh
case "$1" in -*) exec {real} "$@" ;; esac
if [ -e "$1" ]; then echo "mkdir: $1: File exists" >&2; exit 1; fi
sleep 0.5
exec {real} -p "$1"
"""

# A terraform for the provider cache's cases (#1502). It answers `version` with the floor, and
# appends one line a call to the file it is given, shared by every run that is handed the same file:
# `<event> <run's pid> <-chdir=dir> cache=<TF_PLUGIN_CACHE_DIR, or unset> made=<yes|no> lock=<yes|no>
# holder=<the lock's pid file, or nothing>`, where made says whether the cache directory existed,
# lock whether the check's lock directory was in it and holder what the lock's pid file held, the
# last two as the line is written, so a record shows whose lock each init started and ended under.
# An init writes `start` before a pause and `end` after it, so overlapping inits show as two starts
# in a row; an init fails, after its start, while the file `<record>.fail` exists.
CACHE_DOUBLE = """#!/bin/bash
record={record}
case "$*" in
  version) printf 'Terraform v%s\\non darwin_arm64\\n' {floor}; exit 0 ;;
esac
cache="${{TF_PLUGIN_CACHE_DIR-unset}}"
made=no; [ -d "$cache" ] && made=yes
event="$2"
line() {{
  lock=no; [ -d "$cache/{lock}" ] && lock=yes
  holder=""; {{ read -r holder < "$cache/{lock}/pid"; }} 2> /dev/null
  printf '%s %s %s cache=%s made=%s lock=%s holder=%s\\n' "$1" "$PPID" "${{2:-}}" "$cache" "$made" "$lock" "$holder" >> "$record"
}}
if [ "$event" = init ]; then
  line start "$1"
  [ -e "$record.fail" ] && exit 1
  sleep {pause}
  line end "$1"
else
  line "$event" "$1"
fi
exit 0
"""


class ProviderCacheTests(CheckTestCase):
    """#1502: every init the check runs shares one provider cache, the caller's or the default under
    HOME, and the inits of every run on the machine write to it one at a time."""

    def cached(self, case: Case, record: pathlib.Path, pause: str = "0.2") -> Case:
        case.write_executable(case.bin / "terraform", CACHE_DOUBLE.format(
            record=shlex.quote(str(record)), floor=shlex.quote(FLOOR), lock=CACHE_LOCK, pause=pause))
        return case

    # No case here starts a clock before the check, whose time to the lock is the machine's to decide:
    # on 2026-12-30 three did, and under load the lock had changed before the check first read it
    # (#2075). A case that changes the lock under a waiting check acts on the check's own signals: the
    # line it prints when it first waits, and the second it sleeps after each read of the lock.
    WAITING = "check: waiting for Terraform's provider cache lock "

    def at_the_first_wait(self, act: Callable[[], None]) -> Callable[[str], None]:
        """What Case.run's on_line calls: `act`, once, at the first line that says the check waits."""
        waiting: list[str] = []

        def on_line(line: str):
            if line.startswith(self.WAITING) and not waiting:
                waiting.append(line)
                act()
        return on_line

    @staticmethod
    def record_waits(case: Case) -> pathlib.Path:
        """Swap the case's sleep for one that records its argument first, and return the record."""
        waits = case.dir / "waits"
        waits.write_text("")
        real = os.readlink(case.bin / "sleep")
        (case.bin / "sleep").unlink()
        case.write_executable(case.bin / "sleep", "#!/bin/sh\n"
                              f"echo \"$1\" >> {shlex.quote(str(waits))}\n"
                              f'exec {shlex.quote(real)} "$@"\n')
        return waits

    def let_it_read(self, waits: pathlib.Path):
        """Return once the check has read the lock as it now stands: at its second sleep from here,
        since the first may follow a read made before. Only the check's own wait sleeps for 1."""
        def slept() -> int:
            return waits.read_text().splitlines().count("1")

        until = slept() + 2
        deadline = time.monotonic() + 30
        while slept() < until:
            self.assertLess(time.monotonic(), deadline, "the check stopped waiting on the lock")
            time.sleep(0.05)

    @staticmethod
    def events(record: pathlib.Path) -> list[list[str]]:
        return [line.split(" ") for line in record.read_text().splitlines()] if record.exists() else []

    def test_unset_gives_every_init_the_default_made_before_the_first(self):
        for mode in ((), ("--full", "--port", PORT)):
            with self.subTest(mode=mode or "the hook's"):
                case = Case(self, change="infra/roots/a/main.tf")
                record = case.dir / "record"
                self.cached(case, record)
                result = case.run(*mode)
                self.assertEqual(0, result.status, result.stdout + result.stderr)
                default = case.home / ".terraform.d" / "plugin-cache"
                me = "check" if mode else "pre-push"
                self.assertIn(the_cache(me, case.home), result.stdout.splitlines())
                inits = [event for event in self.events(record) if event[0] == "start"]
                self.assertEqual([f"-chdir={root}" for root in ROOTS], [event[2] for event in inits])
                for event in inits:
                    self.assertEqual([f"cache={default}", "made=yes"], event[3:5], event)

    def test_a_value_the_caller_set_reaches_init_unchanged(self):
        case = Case(self, change="infra/roots/a/main.tf")
        record = case.dir / "record"
        self.cached(case, record)
        # A trailing slash, and no space: the line is split on spaces. Neither is normalised away.
        mine = str(case.dir / "the-callers-cache") + "/"
        result = case.run("--full", "--port", PORT, env={"TF_PLUGIN_CACHE_DIR": mine})
        self.assertEqual(0, result.status, result.stdout + result.stderr)
        self.assertIn(f"check: Terraform's provider cache: {mine}, the caller's TF_PLUGIN_CACHE_DIR.",
                      result.stdout.splitlines())
        calls = self.events(record)
        self.assertEqual(1 + len(ROOTS) * 3 + len(TEST_DIRS), len(calls), calls)
        for event in calls:
            self.assertEqual(f"cache={mine}", event[3], event)
        self.assertFalse((case.home / ".terraform.d").exists())

    def test_the_lock_is_held_for_init_and_not_for_validate_or_test(self):
        case = Case(self, change="infra/roots/a/main.tf")
        record = case.dir / "record"
        self.cached(case, record)
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stdout + result.stderr)
        calls = self.events(record)
        held = {(event[0], event[2]): event[5] for event in calls}
        for root in ROOTS:
            self.assertEqual("lock=yes", held[("start", f"-chdir={root}")])
            self.assertEqual("lock=no", held[("validate", f"-chdir={root}")])
        for directory in TEST_DIRS:
            self.assertEqual("lock=no", held[("test", f"-chdir={directory}")])
        self.assertFalse((case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK).exists())

    def test_a_failed_init_releases_the_lock(self):
        for mode in ((), ("--full", "--port", PORT)):
            with self.subTest(mode=mode or "the hook's"):
                case = Case(self, change="infra/roots/a/main.tf")
                record = case.dir / "record"
                self.cached(case, record)
                (case.dir / "record.fail").write_text("")
                result = case.run(*mode)
                self.assertEqual(1, result.status, result.stdout + result.stderr)
                self.assertIn(f"terraform init failed in {ROOTS[0]}.", result.stderr)
                # The first init started, failed and never ended, and nothing ran after it.
                self.assertEqual([["start", f"-chdir={ROOTS[0]}"]],
                                 # `fmt -check -recursive infra` records its event as "-check".
                                 [[event[0], event[2]] for event in self.events(record) if event[0] != "-check"])
                self.assertFalse((case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK).exists())

    def concurrent(self, racing_mkdir: bool):
        """Two full runs at once, sharing one cache and one record; returns nothing, asserts all."""
        shared = tempfile.TemporaryDirectory()
        self.addCleanup(shared.cleanup)
        cache = pathlib.Path(shared.name).resolve() / "cache"
        record = pathlib.Path(shared.name).resolve() / "record"
        cases = [self.cached(Case(self, change="infra/roots/a/main.tf"), record, pause="0.5") for _ in range(2)]
        if racing_mkdir:
            for case in cases:
                real = os.readlink(case.bin / "mkdir")
                (case.bin / "mkdir").unlink()
                case.write_executable(case.bin / "mkdir", RACING_MKDIR.format(real=shlex.quote(real)))
        results: list[Result | None] = [None, None]

        def run(index: int):
            results[index] = cases[index].run("--full", "--port", PORT, env={"TF_PLUGIN_CACHE_DIR": str(cache)})

        threads = [threading.Thread(target=run, args=(index,)) for index in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        # A red names the whole record, each line with its run's pid, the lock's state and the pid
        # the lock named, and both runs' output, which holds their waiting and took-over lines.
        told = "\n".join(["the record:", *(record.read_text().splitlines() if record.exists() else []),
                          *(f"run {index}, status {result.status}:\n{result.stdout}{result.stderr}"
                            for index, result in enumerate(results))])
        for result in results:
            self.assertEqual(0, result.status, told)
        events = [event for event in self.events(record) if event[0] in ("start", "end")]
        self.assertEqual(len(ROOTS) * 2 * 2, len(events), told)
        # Each start is followed by its own end before the next start: never two inits at once.
        self.assertEqual(["start", "end"] * len(ROOTS) * 2, [event[0] for event in events], told)
        # And each init ran under its own run's lock, named by its pid from start to end.
        for event in events:
            self.assertEqual(["lock=yes", f"holder={event[1]}"], event[5:7], told)
        runs = {event[1] for event in events if event[0] == "start"}
        self.assertEqual(2, len(runs), told)

    def test_two_concurrent_runs_never_init_at_once(self):
        self.concurrent(racing_mkdir=False)

    def test_two_concurrent_runs_never_init_at_once_when_mkdir_answers_both(self):
        # CI's Ubuntu 26.04 ran two inits at once on #1535's head: its mkdir, uutils', told two
        # runs racing to make the lock's directory that each had made it. The double does the same.
        self.concurrent(racing_mkdir=True)

    def test_a_lock_directory_with_no_pid_file_is_taken_at_once(self):
        case = Case(self, change="infra/roots/a/main.tf")
        record = case.dir / "record"
        self.cached(case, record)
        (case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK).mkdir(parents=True)
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stdout + result.stderr)
        self.assertNotIn("waiting for", result.stdout)
        self.assertNotIn("took over", result.stdout)
        self.assertEqual(len(ROOTS), len([event for event in self.events(record) if event[0] == "start"]))

    def test_a_pid_file_that_names_no_pid_past_the_grace_is_taken_over(self):
        # What a run SIGKILLed between creating the pid file and writing it would leave, for good.
        for text in ("", "not a pid\n"):
            with self.subTest(text=text):
                case = Case(self, change="infra/roots/a/main.tf")
                record = case.dir / "record"
                self.cached(case, record)
                lock = case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK
                lock.mkdir(parents=True)
                (lock / "pid").write_text(text)
                result = case.run("--full", "--port", PORT)
                self.assertEqual(0, result.status, result.stdout + result.stderr)
                lines = result.stdout.splitlines()
                holder = "not yet written" if text == "" else "not a pid"
                self.assertIn(f"check: waiting for Terraform's provider cache lock {lock}, held by pid {holder}.",
                              lines)
                self.assertIn(f"check: took over Terraform's provider cache lock {lock}, which named no pid "
                              f"for {CACHE_GRACE} seconds.", lines)
                self.assertEqual(len(ROOTS), len([event for event in self.events(record) if event[0] == "start"]))

    def test_a_holder_that_writes_its_pid_within_the_grace_is_not_taken_over(self):
        case = Case(self, change="infra/roots/a/main.tf")
        record = case.dir / "record"
        self.cached(case, record)
        lock = case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK
        lock.mkdir(parents=True)
        (lock / "pid").write_text("")
        waits = self.record_waits(case)

        # Once the check waits, this process writes its pid and holds the lock past the grace, then
        # empties the file, as the next holder's would look in the instant before its write, and
        # releases it once the check has read that: a wait counts the grace afresh each time the file
        # stops naming a pid.
        def hold():
            (lock / "pid").write_text(f"{os.getpid()}\n")
            time.sleep(CACHE_GRACE + 2)
            (lock / "pid").write_text("")
            self.let_it_read(waits)
            shutil.rmtree(lock)

        result = case.run("--full", "--port", PORT, on_line=self.at_the_first_wait(hold))
        self.assertEqual(0, result.status, result.stdout + result.stderr)
        self.assertIn(f"check: waiting for Terraform's provider cache lock {lock}, held by pid not yet written.",
                      result.stdout.splitlines())
        self.assertNotIn("took over", result.stdout)
        self.assertEqual(len(ROOTS), len([event for event in self.events(record) if event[0] == "start"]))

    def test_a_lock_naming_a_pid_that_no_longer_runs_is_taken_over(self):
        case = Case(self, change="infra/roots/a/main.tf")
        record = case.dir / "record"
        self.cached(case, record)
        gone = subprocess.Popen(["/bin/sh", "-c", ":"])
        gone.wait()
        lock = case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK
        lock.mkdir(parents=True)
        (lock / "pid").write_text(f"{gone.pid}\n")
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stdout + result.stderr)
        self.assertIn(f"check: took over Terraform's provider cache lock {lock} from pid {gone.pid}, "
                      "which no longer runs.", result.stdout.splitlines())
        self.assertNotIn("waiting for", result.stdout)
        self.assertFalse(lock.exists())

    def test_a_dead_pid_is_recognised_under_a_locale_that_translates_kill(self):
        # glibc translates strerror, and so kill's "No such process", under a locale whose messages
        # are installed; macOS's libc translates nothing, and no runner can be relied on to have a
        # translated locale installed. So the case stands one in: BASH_ENV, which a non-interactive
        # bash reads before its script, defines a kill that answers as glibc's German does unless
        # LC_ALL is C where it is called, and the run's own locale is not C. A takeover then proves
        # that the check reads kill's answer in the C locale, whatever the caller's.
        case = Case(self, change="infra/roots/a/main.tf")
        record = case.dir / "record"
        self.cached(case, record)
        translated = case.dir / "translated-kill.sh"
        translated.write_text(textwrap.dedent("""\
            kill() {
              if [ "${LC_ALL-}" = C ]; then builtin kill "$@"; return; fi
              builtin kill "$@" 2> /dev/null && return 0
              echo "bash: kill: (${2-}) - Kein passender Prozess gefunden" >&2
              return 1
            }
            """))
        gone = subprocess.Popen(["/bin/sh", "-c", ":"])
        gone.wait()
        lock = case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK
        lock.mkdir(parents=True)
        (lock / "pid").write_text(f"{gone.pid}\n")
        # A check that reads the translation waits on the lock instead; this ends that wait, so the
        # case fails on its assertions rather than on the run's limit.
        release = self.at_the_first_wait(lambda: shutil.rmtree(lock, ignore_errors=True))
        result = case.run("--full", "--port", PORT, on_line=release,
                          env={"BASH_ENV": str(translated), "LC_ALL": "", "LANG": "de_DE.UTF-8"})
        self.assertEqual(0, result.status, result.stdout + result.stderr)
        self.assertIn(f"check: took over Terraform's provider cache lock {lock} from pid {gone.pid}, "
                      "which no longer runs.", result.stdout.splitlines())
        self.assertNotIn("waiting for", result.stdout)

    def test_a_lock_held_by_a_live_pid_is_waited_on_and_names_its_holder(self):
        case = Case(self, change="infra/roots/a/main.tf")
        record = case.dir / "record"
        self.cached(case, record)
        lock = case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK
        lock.mkdir(parents=True)
        # This process runs, and holds the lock until the check has said it waits and read it again.
        (lock / "pid").write_text(f"{os.getpid()}\n")
        waits = self.record_waits(case)

        def release():
            self.let_it_read(waits)
            shutil.rmtree(lock)

        result = case.run("--full", "--port", PORT, on_line=self.at_the_first_wait(release))
        self.assertEqual(0, result.status, result.stdout + result.stderr)
        lines = result.stdout.splitlines()
        waiting = f"check: waiting for Terraform's provider cache lock {lock}, held by pid {os.getpid()}."
        # Said at once, and once only, since the wait is shorter than the 30 seconds between lines.
        self.assertEqual(1, lines.count(waiting), result.stdout)
        self.assertNotIn("took over", result.stdout)
        self.assertEqual(len(ROOTS), len([event for event in self.events(record) if event[0] == "start"]))

    def test_a_cache_that_cannot_hold_the_lock_fails_rather_than_waits(self):
        case = Case(self, change="infra/roots/a/main.tf")
        record = case.dir / "record"
        self.cached(case, record)
        cache = case.dir / "read-only-cache"
        cache.mkdir()
        cache.chmod(0o500)
        self.addCleanup(cache.chmod, 0o700)
        result = case.run("--full", "--port", PORT, env={"TF_PLUGIN_CACHE_DIR": str(cache)})
        self.assertEqual(1, result.status, result.stdout + result.stderr)
        self.assertEqual(f"check: fail: could not make Terraform's provider cache lock {cache / CACHE_LOCK}.",
                         result.last_line(result.stderr))
        self.assertEqual([], [event for event in self.events(record) if event[0] == "start"])

    def test_a_lock_directory_the_run_cannot_write_in_fails_rather_than_waits(self):
        case = Case(self, change="infra/roots/a/main.tf")
        record = case.dir / "record"
        self.cached(case, record)
        lock = case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK
        lock.mkdir(parents=True)
        lock.chmod(0o500)
        self.addCleanup(lock.chmod, 0o700)
        result = case.run("--full", "--port", PORT)
        self.assertEqual(1, result.status, result.stdout + result.stderr)
        self.assertEqual(f"check: fail: could not write this run's pid into {lock}.", result.last_line(result.stderr))
        self.assertEqual([], [event for event in self.events(record) if event[0] == "start"])

    def test_a_run_ended_by_a_signal_during_init_releases_the_lock(self):
        # A hung-up terminal or a kill ends the whole process group, as here, and a lock left behind
        # would stall every other lane until a takeover found its pid gone. SIGINT is left out: a
        # runner started in the background, as the overnight gate starts the check, ignores it.
        for signum in (signal.SIGHUP, signal.SIGTERM):
            with self.subTest(signal=signum.name):
                case = Case(self, change="infra/roots/a/main.tf")
                record = case.dir / "record"
                self.cached(case, record, pause=str(FOLLOWED_LIMIT * 2))
                lock = case.home / ".terraform.d" / "plugin-cache" / CACHE_LOCK
                output = case.dir / "output"
                with output.open("wb") as log:
                    run = subprocess.Popen([BASH, str(SCRIPT), "--full", "--port", PORT], cwd=case.work,
                                           env=case.env(), stdin=subprocess.DEVNULL, stdout=log,
                                           stderr=subprocess.STDOUT, start_new_session=True)
                self.addCleanup(kill_group, run)
                # As long as the run lasts, for the reason FOLLOWED_LIMIT gives.
                deadline = time.monotonic() + FOLLOWED_LIMIT
                while not any(event[0] == "start" for event in self.events(record)):
                    self.assertIsNone(run.poll(), "the run ended before the first init started")
                    self.assertLess(time.monotonic(), deadline, "the first init never started")
                    time.sleep(0.05)
                self.assertTrue(lock.is_dir(), "the lock is held while init runs")
                os.killpg(run.pid, signum)
                # The run alone is waited for, and its output goes to a file: a pipe would stay open as
                # long as the init's own sleep, which under load can lose the signal between its fork
                # and its exec and then outlives the run (#2075).
                run.wait(timeout=FOLLOWED_LIMIT)
                # The run ends through its EXIT trap, which bash runs for a fatal signal too.
                self.assertNotEqual(0, run.returncode, output.read_text())
                self.assertFalse(lock.exists())


class FloorFileTests(CheckTestCase):
    """#69's first box: one file names the floor, and CI's Terraform job installs the version it
    names, on one leg; #2091's: a second leg runs the current release, and both decide the check. The
    job's step runs here as the workflow holds it, as .github/touches_tests.py runs the decision
    step, rather than as a second copy of it."""

    STEP_ID = "terraform-floor"

    def workflow_step(self) -> str:
        step = ci_step(self, self.STEP_ID)
        self.assertIn("        run: |\n", step)
        return textwrap.dedent(step.split("        run: |\n", 1)[1])

    def run_step(self, text: str) -> tuple[subprocess.CompletedProcess, str]:
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / "tools").mkdir()
            (root / "tools" / "terraform-floor.sh").symlink_to(FLOOR_HELPER)
            (root / ".terraform-version").write_text(text)
            output = root / "github-output"
            output.write_text("")
            completed = subprocess.run([BASH, "-c", self.workflow_step()], cwd=root, capture_output=True,
                                       text=True, timeout=30,
                                       env={"PATH": "/usr/bin:/bin", "GITHUB_OUTPUT": str(output)})
            return completed, output.read_text()

    def test_the_file_names_one_exact_version(self):
        # What the reader refuses, CI would refuse too; this is the repository's own file.
        read = subprocess.run([BASH, "-c", '. "$1"; terraform_floor_read "$2"', "read", str(FLOOR_HELPER),
                               str(FLOOR_FILE)], env={"PATH": "/usr/bin:/bin"}, capture_output=True, text=True)
        self.assertEqual(0, read.returncode, f"{FLOOR_FILE} does not name one exact version")
        self.assertEqual(FLOOR + "\n", read.stdout)

    def test_ci_reads_the_version_the_file_names(self):
        for version in (FLOOR, "1.12.3"):
            with self.subTest(version=version):
                completed, output = self.run_step(version + "\n")
                self.assertEqual(0, completed.returncode, completed.stderr)
                self.assertEqual([f"version={version}"], output.splitlines())

    def test_ci_refuses_a_file_that_names_no_exact_version(self):
        for text in ("<1.12.0\n", "latest\n", "1.11\n", ""):
            with self.subTest(text=text):
                completed, output = self.run_step(text)
                self.assertNotEqual(0, completed.returncode)
                self.assertIn("::error::.terraform-version does not name one exact version", completed.stdout)
                self.assertEqual("", output)

    def test_setup_terraform_installs_the_legs_version_or_what_the_step_read(self):
        workflow = WORKFLOW.read_text()
        versions = [line.strip() for line in workflow.splitlines() if line.strip().startswith("terraform_version:")]
        self.assertEqual([f"terraform_version: ${{{{ matrix.version || steps.{self.STEP_ID}.outputs.version }}}}"],
                         versions)
        # The step runs first, in the same job as the install.
        job = self.job("terraform")
        self.assertLess(job.index(f"id: {self.STEP_ID}"), job.index("uses: hashicorp/setup-terraform@"))

    def job(self, key: str) -> str:
        """One job of ci.yml as text, from the line under its key to the next job's."""
        parts = WORKFLOW.read_text().split(f"\n  {key}:\n")
        self.assertEqual(2, len(parts), f"ci.yml has no single job {key}")
        return re.split(r"\n  [a-z][a-z0-9-]*:\n", parts[1], maxsplit=1)[0]

    def legs(self) -> list[tuple[str, str]]:
        """The Terraform job's legs, each its name and the version it pins, empty for the floor's."""
        block = self.job("terraform").split("        include:\n", 1)[1].split("    steps:\n", 1)[0]
        return re.findall(r"^ {10}- leg: (.+)\n(?: {12}version: (.+)\n)?", block, re.MULTILINE)

    def test_one_leg_runs_the_floor_and_one_an_exact_later_release(self):
        # #2091. A leg with no version of its own runs what .terraform-version names.
        self.assertEqual(["", "exact"], ["exact" if re.fullmatch(r"\d+\.\d+\.\d+", version) else version
                                         for _, version in self.legs()])
        current = self.legs()[1][1]
        self.assertGreater(tuple(map(int, current.split("."))), tuple(map(int, FLOOR.split("."))))
        # Format, validate and test run on every leg: no step of the job has a condition of its own.
        job = self.job("terraform")
        for command in ("terraform fmt -check", '" validate', '" test'):
            self.assertIn(command, job)
        self.assertNotRegex(job, r"\n {6,8}(- )?(if|continue-on-error):")
        self.assertNotIn("continue-on-error", job)
        self.assertIn("fail-fast: false", job)

    def test_the_register_names_the_floor_and_the_current_release(self):
        register = (ROOT / "docs" / "dependencies.md").read_text().splitlines()
        rows = [line for line in register if line.startswith("| Terraform CLI |")]
        self.assertEqual(1, len(rows))
        for version in (FLOOR, self.legs()[1][1]):
            self.assertIn(version, rows[0])

    def test_the_required_check_passes_only_when_every_leg_did(self):
        # Main's protection requires `Terraform` by name, and a leg's check carries the leg's name.
        workflow = WORKFLOW.read_text()
        self.assertEqual(1, workflow.count("\n    name: Terraform\n"))
        job = self.job("terraform-verdict")
        self.assertIn("    name: Terraform\n", job)
        self.assertIn("    needs: [documents, terraform]\n", job)
        # always(), because a job skipped by a cancellation would report the required check as passed.
        self.assertIn("    if: ${{ always() && needs.documents.outputs.terraform != 'false' }}\n", job)
        self.assertIn("          LEGS: ${{ needs.terraform.result }}\n", job)
        script = textwrap.dedent(job.split("        run: |\n", 1)[1])
        for result, passes in (("success", True), ("failure", False), ("cancelled", False), ("skipped", False),
                               ("", False)):
            with self.subTest(result=result):
                completed = subprocess.run([BASH, "-c", script], capture_output=True, text=True, timeout=30,
                                           env={"PATH": "/usr/bin:/bin", "LEGS": result})
                self.assertEqual(passes, completed.returncode == 0, completed.stdout + completed.stderr)
                if not passes:
                    self.assertIn("::error::", completed.stdout)


# Scripts and their test companions, for CompanionTests: one of each shape the repository has. A
# script's companion is `<its name, extension dropped and hyphens as underscores>_tests.py` beside
# it, as tools/land.sh's is tools/land_tests.py and .github/path-ownership.py's is
# .github/path_ownership_tests.py, or its named test file `<its name>-tests.py`, as
# .github/plan-secrecy.py's is .github/plan-secrecy-tests.py. tools/check_tests.py is here so a case
# can show it never runs.
SCRIPTS = {
    "tools/thing.sh": "# a script\n",
    "tools/thing_tests.py": "# its companion\n",
    "tools/other.py": "# another\n",
    "tools/other_tests.py": "# its companion\n",
    ".github/gizmo.py": "# a check\n",
    ".github/gizmo_tests.py": "# its companion\n",
    ".github/two-words.py": "# a hyphenated check\n",
    ".github/two_words_tests.py": "# its companion\n",
    ".github/named.py": "# a check with a named test file\n",
    ".github/named-tests.py": "# its named test file\n",
    "tools/scripts/deep.sh": "# a script a level down\n",
    "tools/scripts/deep_tests.py": "# its companion\n",
    "tools/lonely.sh": "# a script with no companion\n",
    "tools/check_tests.py": "# the check's own companion\n",
}


# Libraries for LibraryTests: files under tools/ or .github/ with no companion of their own, which a
# script or a companion names, as tools/scripts/deploy.sh sources tools/scripts/cell-common.sh, which
# names tools/scripts/cell_documents.py, and the cell companions load tools/scripts/cell_doubles.py
# (#237). Over SCRIPTS, so deep.sh names its library.
LIBRARIES = {
    "tools/scripts/deep.sh": '. "$(dirname "$0")/lib.sh"\n',
    "tools/scripts/lib.sh": "python3 \"$here/lib2.py\"\n",
    "tools/scripts/lib2.py": "# a library only lib.sh names\n",
    "tools/scripts/deep_tests.py": "doubles = load('tools/scripts/doubles.py')\n",
    "tools/scripts/doubles.py": "# a library only the companion names\n",
    "tools/scripts/mylib.sh": "# a library with a longer name\n",
    "tools/other.py": "# reads tools/scripts/mylib.sh\n",
    "tools/scripts/ending.sh": "# a library one comment names at a sentence's end\n",
    ".github/gizmo.py": "# Sources tools/scripts/ending.sh. Reads tools/scripts/lib.sh.bak too.\n",
}


def companion_names(path: str) -> list[str]:
    """The two companions a script at `path` could have, as tools/check.sh's companion_names
    spells them: its name with the extension dropped, hyphens made underscores, and `_tests.py`
    added, or with hyphens kept and `-tests.py` added, beside it."""
    folder, _, name = path.rpartition("/")
    stem = name.rsplit(".", 1)[0] if "." in name else name
    return [f"{folder}/{stem.replace('-', '_')}_tests.py", f"{folder}/{stem}-tests.py"]


def companion(path: str) -> list[str]:
    """The call that runs the companion at `path`."""
    return ["python3", "-I", path]


def companions_run(case: Case) -> list[list[str]]:
    """The calls of the case that ran a test companion, in order."""
    return [call for call in case.calls() if call[0] == "python3" and re.search(r"[_-]tests\.py$", call[-1])]


class CompanionTests(CheckTestCase):
    """#134: under --full, the test companion of each script a change touches in tools/ or .github/
    runs, and its failure fails the verdict; an untouched script's companion does not run; and
    tools/check_tests.py, which runs this check, never does."""

    def full(self, case: Case, *extra: str) -> Result:
        return case.run("--full", "--port", PORT, *extra)

    def test_a_touched_scripts_companion_runs_and_the_verdict_names_it(self):
        case = Case(self, extra=SCRIPTS, change="tools/thing.sh")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        # Only the touched script's: every other companion here belongs to an untouched script.
        self.assertEqual(FULL_PYTHON_CHECKS + [companion("tools/thing_tests.py")], case.calls())
        self.assertEqual(f"check: pass: {FULL_RAN}, the test companion tools/thing_tests.py.",
                         result.last_line(result.stdout))

    def test_each_shape_of_script_reaches_its_own_companion(self):
        for change, expected in (
            ("tools/other.py", "tools/other_tests.py"),
            (".github/gizmo.py", ".github/gizmo_tests.py"),
            (".github/two-words.py", ".github/two_words_tests.py"),
            (".github/named.py", ".github/named-tests.py"),
            ("tools/scripts/deep.sh", "tools/scripts/deep_tests.py"),
            # A change to the companion alone runs it too.
            ("tools/thing_tests.py", "tools/thing_tests.py"),
            (".github/named-tests.py", ".github/named-tests.py"),
        ):
            with self.subTest(change=change):
                case = Case(self, extra=SCRIPTS, change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stderr)
                self.assertEqual(FULL_PYTHON_CHECKS + [companion(expected)], case.calls())
                self.assertEqual(f"check: pass: {FULL_RAN}, the test companion {expected}.",
                                 result.last_line(result.stdout))

    def test_a_companion_that_fails_fails_the_verdict(self):
        case = Case(self, extra=SCRIPTS, change=("tools/thing.sh", "tools/other.py"),
                    fails_on={"python3": "tools/other_tests.py"})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: the test companion tools/other_tests.py failed.",
                         result.last_line(result.stderr))
        # Said where it failed, under its own lines, and the companion after it still runs (#1472).
        self.assertEqual(["python3 double failed: -I tools/other_tests.py",
                          "check: the test companion tools/other_tests.py failed."],
                         result.stderr.splitlines()[:2])
        self.assertEqual(FULL_PYTHON_CHECKS + [companion("tools/other_tests.py"),
                                               companion("tools/thing_tests.py")], case.calls())
        self.assertIn("check: the test companion tools/thing_tests.py:", result.stdout.splitlines())

    def test_two_companions_that_fail_are_each_said_and_the_verdict_names_both(self):
        # #1472: the #1349 reviewer ran by hand the two companions a red one had stopped.
        case = Case(self, extra=SCRIPTS, change=("tools/thing.sh", "tools/other.py", ".github/gizmo.py"),
                    fails_on={"python3": ".github/gizmo_tests.py|tools/thing_tests.py"})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual(FULL_PYTHON_CHECKS + [companion(".github/gizmo_tests.py"),
                                               companion("tools/other_tests.py"),
                                               companion("tools/thing_tests.py")], case.calls())
        lines = result.stderr.splitlines()
        self.assertIn("check: the test companion .github/gizmo_tests.py failed.", lines)
        self.assertIn("check: the test companion tools/thing_tests.py failed.", lines)
        self.assertNotIn("check: the test companion tools/other_tests.py failed.", lines)
        self.assertEqual("check: fail: the test companions .github/gizmo_tests.py, tools/thing_tests.py failed.",
                         result.last_line(result.stderr))

    def test_several_touched_scripts_run_each_companion_once(self):
        case = Case(self, extra=SCRIPTS,
                    change=("tools/thing.sh", "tools/thing_tests.py", ".github/gizmo.py"))
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(FULL_PYTHON_CHECKS + [companion(".github/gizmo_tests.py"),
                                               companion("tools/thing_tests.py")], case.calls())
        self.assertEqual(f"check: pass: {FULL_RAN}, the test companions .github/gizmo_tests.py, "
                         "tools/thing_tests.py.", result.last_line(result.stdout))

    def test_no_companion_runs_for_a_change_that_touches_no_script_with_one(self):
        for change in ("docs/notes.md", "tools/lonely.sh", "src/App/App.cs", "infra/roots/a/main.tf"):
            with self.subTest(change=change):
                case = Case(self, extra=SCRIPTS, change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stderr)
                self.assertEqual([], companions_run(case))
                self.assertIn("check: test companions skipped: no script with one in tools/ or "
                              ".github/, nor a file one names, changed.", result.stdout.splitlines())
                self.assertNotIn("test companion", result.last_line(result.stdout))

    def test_the_checks_own_companion_never_runs_from_the_check(self):
        # It runs this script, so the check running it would recurse; it stays CI's.
        for mode in ((), ("--both-halves",)):
            with self.subTest(mode=mode or "the diff's"):
                case = Case(self, extra=SCRIPTS, change="tools/check_tests.py")
                result = self.full(case, *mode)
                self.assertEqual(0, result.status, result.stderr)
                self.assertNotIn(companion("tools/check_tests.py"), case.calls())
                # Said, so a green line on a change to the check does not read as having tested it.
                self.assertIn("check: tools/check_tests.py not run: it runs this check, so CI runs it.",
                              result.stdout.splitlines())
                self.assertTrue(result.last_line(result.stdout).endswith(
                    ", but not tools/check_tests.py, which is CI's."), result.stdout)
        case = Case(self, extra=SCRIPTS, change="tools/check_tests.py")
        self.assertIn("check: test companions skipped: no other script with one in tools/ or .github/, "
                      "nor a file one names, changed.", self.full(case).stdout.splitlines())

    def test_the_hook_runs_no_companion(self):
        # The hook's checks are unchanged (#68); the companions are the full check's and CI's.
        case = Case(self, extra=SCRIPTS, change="tools/thing.sh")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(PYTHON_CHECKS, case.calls())
        self.assertLines([HOOK_BUILD_SKIPPED, HOOK_TERRAFORM_SKIPPED, f"pre-push: {HOOK_RAN} pass."],
                         result.stdout)

    def test_both_halves_runs_every_companion_but_the_checks_own(self):
        # --both-halves promises a run with no skips, which on main's empty diff is its point.
        case = Case(self, extra=SCRIPTS)
        result = self.full(case, "--both-halves")
        self.assertEqual(0, result.status, result.stderr)
        expected = [".github/gizmo_tests.py", ".github/named-tests.py", ".github/two_words_tests.py",
                    "tools/other_tests.py", "tools/scripts/deep_tests.py", "tools/thing_tests.py"]
        self.assertEqual([companion(path) for path in expected],
                         companions_run(case))
        self.assertNotIn("skipped", result.stdout)
        self.assertTrue(result.last_line(result.stdout).endswith(
            ", the test companions " + ", ".join(expected) + ", but not tools/check_tests.py, which is CI's."))

    def test_every_companion_in_the_repository_is_reached_from_its_script(self):
        # The repository's own layout, in stand-ins: every tracked file beside a real companion,
        # empty. A change to every one that is not a companion must run every real companion, or a
        # companion is named so that a change to its script would never run it.
        tracked = subprocess.run(["git", "-C", str(ROOT), "ls-files", "--", "tools", ".github"],
                                 capture_output=True, text=True, check=True).stdout.split()
        real = [path for path in tracked if re.search(r"[_-]tests\.py$", path)]
        self.assertIn("tools/land_tests.py", real)
        folders = {path.rsplit("/", 1)[0] for path in real}
        # The files Case links to the real ones, which a case must not change. Two have a companion
        # this case cannot reach, because it changes neither script: .github/touches.sh, whose rule
        # is tools/land.sh's, and tools/smoke.sh, whose tools/smoke_tests.py came with #1401.
        linked = {".github/touches.sh", "tools/check.sh", "tools/terraform-floor.sh", "tools/part-row-merges.sh",
                  "tools/poc2-links.sh", "tools/smoke.sh"}
        beside = [path for path in tracked
                  if path.rsplit("/", 1)[0] in folders and path not in linked]
        scripts = tuple(path for path in beside if path not in real)
        case = Case(self, extra={path: "" for path in beside}, change=scripts)
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        # A companion with no script beside it, tools/image_build_tests.py among them, is not
        # reached from one, so no change here earns it. What it judges lies outside tools/ and
        # .github/ (for that one: .dockerignore, the Dockerfiles, what they copy), so it must
        # declare those files on its "Checkout inputs:" line, and a change to one earns it (#390;
        # InputTests proves that). It was in the expected list from #204's merge until #390, and the
        # case failed on it.
        named = {name for path in tracked if path not in real for name in companion_names(path)}
        scriptless = set(real) - named
        self.assertIn("tools/image_build_tests.py", scriptless)
        for path in sorted(scriptless):
            with self.subTest(scriptless=path):
                self.assertNotEqual([], declared_inputs((ROOT / path).read_text(encoding="utf-8")),
                                    f"{path} has no script, so only a Checkout inputs line earns it")
        expected = sorted(set(real) - {"tools/check_tests.py", ".github/touches_tests.py",
                                       "tools/smoke_tests.py"} - scriptless)
        self.assertEqual([companion(path) for path in expected],
                         companions_run(case))


class LibraryTests(CheckTestCase):
    """#237: under --full, a change to a library -- a file under tools/ or .github/ with no
    companion of its own -- runs the companion of every script or companion that names it, followed
    through the libraries that name it in turn. On 2026-10-20 a broken redaction in
    tools/scripts/cell-common.sh passed the full check green, because the change touched no script
    with a companion (#186 P6). A file with a companion of its own ends the chain: its companion is
    what tests it."""

    def full(self, case: Case, *extra: str) -> Result:
        return case.run("--full", "--port", PORT, *extra)

    def scripts(self, **override: str) -> dict[str, str]:
        return {**SCRIPTS, **LIBRARIES, **override}

    def test_a_library_a_script_names_runs_that_scripts_companion(self):
        case = Case(self, extra=self.scripts(), change="tools/scripts/lib.sh")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(FULL_PYTHON_CHECKS + [companion("tools/scripts/deep_tests.py")], case.calls())
        self.assertEqual(f"check: pass: {FULL_RAN}, the test companion tools/scripts/deep_tests.py.",
                         result.last_line(result.stdout))

    def test_a_library_two_names_away_runs_it_too(self):
        # lib2.py is named only by lib.sh, which deep.sh names: cell_documents.py's shape, which
        # tools/scripts/cell-common.sh names and the cell scripts source.
        case = Case(self, extra=self.scripts(), change="tools/scripts/lib2.py")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        # The check's output, since this case once found no companion run in CI and its log could not
        # say why (#2043).
        self.assertEqual([companion("tools/scripts/deep_tests.py")], companions_run(case),
                         f"the check's output:\n{result.stdout}\n{result.stderr}")

    def test_a_companion_is_earned_with_no_grep_to_fail(self):
        # #2043: the check matched its lists with `printf | grep -Fx`, so a grep that failed read as
        # no match, the companion did not run, and the check passed. Every grep fails here but the
        # classifier's (-E) and the declared inputs' (-h), whose failures fail the check.
        case = Case(self, extra=self.scripts(), change="tools/scripts/lib2.py")
        fail_tool(case, "grep", '[ "$1" != -E ] && [ "$1" != -h ]', 2)
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([companion("tools/scripts/deep_tests.py")], companions_run(case),
                         f"the check's output:\n{result.stdout}\n{result.stderr}")

    def test_a_search_for_users_that_fails_fails_the_check(self):
        case = Case(self, extra=self.scripts(), change="tools/scripts/lib2.py")
        fail_tool(case, "git", '[ "$1" = grep ]', 2)
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: could not search tools/ and .github/ for the files that name "
                         "tools/scripts/lib2.py.", result.last_line(result.stderr))
        self.assertEqual([], companions_run(case))

    def test_a_listing_of_the_companions_that_fails_fails_the_check(self):
        case = Case(self, extra=self.scripts(), change="tools/scripts/lib2.py")
        fail_tool(case, "git", '[ "$*" = "ls-files -- tools .github" ]', 128)
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: the test companions were not judged: git ls-files failed.",
                         result.last_line(result.stderr))
        self.assertEqual([], companions_run(case))

    def test_a_library_a_companion_names_runs_that_companion(self):
        case = Case(self, extra=self.scripts(), change="tools/scripts/doubles.py")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([companion("tools/scripts/deep_tests.py")], companions_run(case))

    def test_a_failing_companion_a_library_reaches_fails_the_verdict(self):
        # The committed break in a redaction: the companion that runs it fails, and so does the check.
        case = Case(self, extra=self.scripts(), change="tools/scripts/lib2.py",
                    fails_on={"python3": "tools/scripts/deep_tests.py"})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: the test companion tools/scripts/deep_tests.py failed.",
                         result.last_line(result.stderr))

    def test_a_file_with_its_own_companion_ends_the_chain(self):
        # thing.sh names deep.sh, and other.py names thing.sh. A change to deep.sh runs deep.sh's
        # companion and thing.sh's, whose script names it; other.py's does not run, since thing.sh
        # has a companion of its own and the chain stops there. Without the stop, a change to
        # almost any script reached through tools/check.sh or the workflow ran 24 of the 30 real
        # companions.
        case = Case(self, extra=self.scripts(**{
            "tools/thing.sh": "# runs tools/scripts/deep.sh\n",
            "tools/other.py": "# runs tools/thing.sh\n",
        }), change="tools/scripts/deep.sh")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([companion("tools/scripts/deep_tests.py"), companion("tools/thing_tests.py")],
                         companions_run(case))

    def test_a_companion_passes_nothing_on(self):
        # A changed companion runs itself alone, whoever names it: .github/workflows/ci.yml names
        # every companion CI runs. And a file that names a companion earns nothing from its library.
        case = Case(self, extra=self.scripts(**{".github/gizmo.py": "# runs tools/scripts/deep_tests.py\n"}),
                    change=("tools/scripts/deep_tests.py",))
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([companion("tools/scripts/deep_tests.py")], companions_run(case))
        case = Case(self, extra=self.scripts(**{".github/gizmo.py": "# runs tools/scripts/deep_tests.py\n"}),
                    change=("tools/scripts/doubles.py",))
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([companion("tools/scripts/deep_tests.py")], companions_run(case))

    def test_a_workflow_the_search_reached_passes_nothing_on(self):
        # #2104: the workflow names lib2.py and gizmo.py names the workflow, which makes gizmo.py no
        # user of lib2.py. A workflow that itself changed is searched for as any other file is.
        scripts = self.scripts(**{".github/workflows/ci.yml": "# runs tools/scripts/lib2.py\n",
                                  ".github/gizmo.py": "# reads .github/workflows/ci.yml\n"})
        for change, expected in (("tools/scripts/lib2.py", "tools/scripts/deep_tests.py"),
                                 (".github/workflows/ci.yml", ".github/gizmo_tests.py")):
            with self.subTest(change=change):
                case = Case(self, extra=scripts, change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stderr)
                self.assertEqual([companion(expected)], companions_run(case))

    def test_a_name_inside_a_longer_name_is_not_a_use(self):
        # other.py names mylib.sh, not lib.sh; check.sh is not image-check.sh.
        case = Case(self, extra=self.scripts(), change="tools/scripts/lib.sh")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertNotIn(companion("tools/other_tests.py"), case.calls())
        case = Case(self, extra=self.scripts(), change="tools/scripts/mylib.sh")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([companion("tools/other_tests.py")], companions_run(case))

    def test_a_name_that_ends_a_sentence_is_a_use(self):
        # The full stop after ending.sh ends the name; the one inside lib.sh.bak does not, so
        # gizmo.py names ending.sh and not lib.sh. On 2026-10-22 the stop was read as part of the
        # name, and a change to tools/scripts/logs.sh missed cell_doubles.py's "for logs.sh."
        case = Case(self, extra=self.scripts(), change="tools/scripts/ending.sh")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([companion(".github/gizmo_tests.py")], companions_run(case))
        case = Case(self, extra=self.scripts(), change="tools/scripts/lib.sh")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertNotIn(companion(".github/gizmo_tests.py"), case.calls())

    def test_a_library_no_one_names_runs_nothing(self):
        case = Case(self, extra=self.scripts(), change="tools/lonely.sh")
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([], companions_run(case))
        self.assertIn("check: test companions skipped: no script with one in tools/ or .github/, nor "
                      "a file one names, changed.", result.stdout.splitlines())

    def test_the_hook_runs_no_companion_for_a_library(self):
        case = Case(self, extra=self.scripts(), change="tools/scripts/lib.sh")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(PYTHON_CHECKS, case.calls())

    def test_both_halves_runs_the_same_companions_with_libraries_present(self):
        case = Case(self, extra=self.scripts())
        result = self.full(case, "--both-halves")
        self.assertEqual(0, result.status, result.stderr)
        expected = [".github/gizmo_tests.py", ".github/named-tests.py", ".github/two_words_tests.py",
                    "tools/other_tests.py", "tools/scripts/deep_tests.py", "tools/thing_tests.py"]
        self.assertEqual([companion(path) for path in expected], companions_run(case))


# A companion that reads files of the checkout outside tools/ and .github/, for InputTests, in the
# shape of tools/pins_inventory_tests.py, which copies the live pins file, SDK pin file, solution,
# build properties and project files and asserts on what they hold (#354). Its declaration is a
# line of its own starting "Checkout inputs:"; the fixture writes it with escapes, so no line of this
# file starts that way. Root.csproj sits at the top level so a pattern the check let the shell expand
# would turn into that file's name and miss every other project.
INPUTS = {
    "tools/reader.py": "# reads the checkout\n",
    "tools/reader_tests.py": '"""Copies the checkout.\n\nCheckout inputs: Directory.Packages.props global.json *.csproj\n"""\n',
    "Directory.Packages.props": "<Project />\n",
    "global.json": "{}\n",
    "Root.csproj": "<Project />\n",
    "src/App/App.csproj": "<Project />\n",
    "spikes/g0/global.json": "{}\n",
}
PINS_COMPANION = "tools/pins_inventory_tests.py"
IMAGE_COMPANION = "tools/image_build_tests.py"


def declared_inputs(text: str) -> list[str]:
    """The patterns a companion's "Checkout inputs:" line names."""
    lines = [line for line in text.splitlines() if line.startswith("Checkout inputs:")]
    return lines[0].split(":", 1)[1].split() if lines else []


class InputTests(CheckTestCase):
    """#354: under --full, a change to a file of the checkout that a companion declares on its
    "Checkout inputs:" line runs that companion. On #336 a new pin in Directory.Packages.props passed
    the full check with "test companions skipped", and tools/pins_inventory_tests.py, which copies
    that file and counts its pins, failed three cases in CI's Documents job."""

    def full(self, case: Case, *extra: str) -> Result:
        return case.run("--full", "--port", PORT, *extra)

    def scripts(self) -> dict[str, str]:
        return {**SCRIPTS, **INPUTS}

    def test_a_declared_input_runs_the_companion_that_declares_it_and_no_other(self):
        for change in ("Directory.Packages.props", "global.json", "src/App/App.csproj", "src/New/New.csproj"):
            with self.subTest(change=change):
                case = Case(self, extra=self.scripts(), change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stderr)
                # These are .NET source to the classifier, so the build half runs as well.
                self.assertEqual([companion("tools/reader_tests.py")], companions_run(case))
                self.assertTrue(result.last_line(result.stdout).endswith(
                    ", the test companion tools/reader_tests.py."), result.stdout)

    def test_a_file_no_companion_declares_runs_none(self):
        # A pattern with no slash in it and no wildcard names the top-level file alone: the spike's
        # own global.json is not the solution's SDK pin.
        for change in ("src/App/App.cs", "README.md", "spikes/g0/global.json", "docs/notes.md"):
            with self.subTest(change=change):
                case = Case(self, extra=self.scripts(), change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stderr)
                self.assertEqual([], companions_run(case))

    def test_a_declared_input_and_a_touched_script_run_each_companion_once(self):
        case = Case(self, extra=self.scripts(),
                    change=("Directory.Packages.props", "tools/reader.py", "tools/thing.sh"))
        result = self.full(case)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([companion("tools/reader_tests.py"), companion("tools/thing_tests.py")],
                         companions_run(case))

    def test_a_failing_companion_an_input_earns_fails_the_verdict(self):
        case = Case(self, extra=self.scripts(), change="global.json",
                    fails_on={"python3": "tools/reader_tests.py"})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: the test companion tools/reader_tests.py failed.",
                         result.last_line(result.stderr))

    def test_the_hook_runs_no_companion_for_an_input(self):
        case = Case(self, extra=self.scripts(), change="Directory.Packages.props")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([], companions_run(case))

    def test_a_companion_whose_inputs_cannot_be_read_fails_the_check(self):
        # A tracked companion missing from the working tree: grep exits 2, and the check fails
        # rather than reading that as "declares nothing" and running less (CODING_STANDARDS.md, "A
        # check fails closed").
        case = Case(self, extra=self.scripts(), change="global.json")
        (case.work / "tools" / "reader_tests.py").unlink()
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: could not read the checkout inputs tools/reader_tests.py declares.",
                         result.last_line(result.stderr))

    def test_a_new_pin_runs_the_pins_inventory_companion_and_its_failure_fails_the_check(self):
        # #354's own shape: the real companion's text, and a change to the pins file alone.
        text = (ROOT / PINS_COMPANION).read_text(encoding="utf-8")
        for fails_on in ({}, {"python3": PINS_COMPANION}):
            with self.subTest(fails_on=fails_on):
                case = Case(self, extra={PINS_COMPANION: text, "Directory.Packages.props": "<Project />\n"},
                            change="Directory.Packages.props", fails_on=fails_on)
                result = self.full(case)
                self.assertEqual([companion(PINS_COMPANION)], companions_run(case))
                if fails_on:
                    self.assertEqual(1, result.status, result.stdout)
                    self.assertEqual(f"check: fail: the test companion {PINS_COMPANION} failed.",
                                     result.last_line(result.stderr))
                else:
                    self.assertEqual(0, result.status, result.stderr)

    def test_the_pins_companion_declares_every_file_it_copies_from_the_checkout(self):
        # The files are read from the companion's own Repo, built as its cases build it, not from a
        # list kept here: a file Repo starts copying that the line leaves out is a change the full
        # check would pass and CI's Documents job would fail.
        text = (ROOT / PINS_COMPANION).read_text(encoding="utf-8")
        patterns = declared_inputs(text)
        self.assertNotEqual([], patterns, f"{PINS_COMPANION} has no Checkout inputs line")
        spec = importlib.util.spec_from_file_location("pins_inventory_tests", ROOT / PINS_COMPANION)
        pins = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pins)
        repo = pins.Repo(self)
        copied = sorted(path.relative_to(repo.dir).as_posix() for path in repo.dir.rglob("*")
                        if path.is_file() and ".git" not in path.relative_to(repo.dir).parts)
        self.assertIn("src/Gateway/Gateway.csproj", copied)
        self.assertIn("Directory.Packages.props", copied)
        self.assertEqual([], [path for path in copied
                              if not any(fnmatch.fnmatchcase(path, pattern) for pattern in patterns)])

    def test_a_change_the_image_build_companion_reads_runs_it_and_its_failure_fails_the_check(self):
        # #390, #354's shape for the other companion that reads the checkout: the real text of
        # tools/image_build_tests.py, which has no script of its own, so before its line no change
        # but its own earned it. Each change below is one it reads: the build context's ignore file,
        # a Dockerfile it holds, a new Dockerfile its census would find, git's ignore files, and a
        # file each Dockerfile's COPY takes from the context.
        text = (ROOT / IMAGE_COMPANION).read_text(encoding="utf-8")
        for change in (".dockerignore", "src/Gateway/Dockerfile", "tests/e2e/Dockerfile", "Dockerfile",
                       ".gitignore", "infra/envs/poc/.gitignore", "src/App/App.cs",
                       "contracts/new.schema.json", "fixtures/MockApi/Program.cs",
                       "tools/bench/floor/Program.cs", "nuget.config"):
            with self.subTest(change=change):
                case = Case(self, extra={IMAGE_COMPANION: text, ".dockerignore": "bin\n"}, change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stderr)
                self.assertEqual([companion(IMAGE_COMPANION)], companions_run(case))
        for change in ("README.md", "docs/notes.md", "infra/roots/a/main.tf", "fixtures/TestIdp/Program.cs"):
            with self.subTest(change=change):
                case = Case(self, extra={IMAGE_COMPANION: text}, change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stderr)
                self.assertEqual([], companions_run(case))
        case = Case(self, extra={IMAGE_COMPANION: text, ".dockerignore": "bin\n"}, change=".dockerignore",
                    fails_on={"python3": IMAGE_COMPANION})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual(f"check: fail: the test companion {IMAGE_COMPANION} failed.",
                         result.last_line(result.stderr))

    def test_the_image_build_companion_declares_every_file_of_the_checkout_it_reads(self):
        # As the pins guard does, this reads the companion's own names for what it reads, not a list
        # kept here: a Dockerfile added to DOCKERFILES, a COPY a Dockerfile gains, or a path the
        # outputs case moves to joins what the line must cover, or this fails. A COPY of a directory
        # stands for every file that may be tracked under it later, which the context case reads too.
        text = (ROOT / IMAGE_COMPANION).read_text(encoding="utf-8")
        patterns = declared_inputs(text)
        self.assertNotEqual([], patterns, f"{IMAGE_COMPANION} has no Checkout inputs line")
        spec = importlib.util.spec_from_file_location("image_build_tests", ROOT / IMAGE_COMPANION)
        image = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(image)
        reads = [image.DOCKERIGNORE.relative_to(ROOT).as_posix(), image.CELL_COMMON, image.CELL_ENV]
        dockerfiles = (*image.DOCKERFILES, *image.OTHER_OWNERS)
        reads += dockerfiles
        # Its census of Dockerfiles finds a new one anywhere, at the top level too.
        reads += image.tracked(["*Dockerfile"]) + ["Dockerfile", "some/new/place/Dockerfile"]
        for dockerfile in dockerfiles:
            sources = image.copied_from_context(dockerfile)
            reads += image.tracked(sources)
            reads += [source.rstrip("/") + "/new/file.cs" for source in sources if source.endswith("/")]
        # git check-ignore reads the ignore file of the top level and of each directory above the
        # outputs document.
        parts = image.OUTPUTS_DOCUMENT.split("/")[:-1]
        reads += ["/".join([*parts[:n], ".gitignore"]) for n in range(len(parts) + 1)]
        self.assertIn("src/Gateway/Program.cs", reads)
        self.assertIn("infra/envs/poc/.gitignore", reads)
        self.assertEqual([], sorted({path for path in reads
                                     if not any(fnmatch.fnmatchcase(path, pattern) for pattern in patterns)}))


# What a change to tools/check.sh and this file runs, and why each is a real dependency (#2104).
CHECK_EARNS = {
    ".github/plan-secrecy-tests.py": "runs the guard on every shell script under tools/ and .github/",
    ".github/shell_parse_tests.py": "parses every tracked shell script, and asserts tools/check.sh is among them",
    "tools/issue_labels_tests.py": "declares *, so any change runs it",
    "tools/nuget_audit_accepted_tests.py": "reads how tools/check.sh runs the shape check",
}

# The companions that name check.sh in a string and do not depend on what it holds, with the reason
# each needs no declaration (#2104).
CHECK_NAMED_ONLY = {
    "tools/implement_ticket_tests.py": "writes a stub of its own at that path",
    "tools/mode_split_tests.py": "a path in the table of modes it expects",
    "tools/overnight_collect_tests.py": "a path on the Touches line of a ticket it makes up",
    "tools/preflight_tests.py": "text it expects preflight.sh to print",
    "tools/ticket_shape_tests.py": "a path on the Touches lines of tickets it makes up",
}

CHECK_NAME = re.compile(r"(?<![A-Za-z0-9_.-])check\.sh(?![A-Za-z0-9_-]|\.[A-Za-z0-9_-])")


def names_the_check(text: str) -> bool:
    """Whether a Python file names check.sh, whole, in a string that is not a docstring."""
    tree = ast.parse(text)
    docstrings = {id(node.body[0].value) for node in ast.walk(tree)
                  if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef))
                  and node.body and isinstance(node.body[0], ast.Expr)}
    return any(isinstance(node, ast.Constant) and isinstance(node.value, str)
               and id(node) not in docstrings and CHECK_NAME.search(node.value) is not None
               for node in ast.walk(tree))


def undeclared(companions: dict[str, str]) -> list[str]:
    """The companions, by path and text, that name check.sh in a string and do not declare it."""
    return [path for path, text in companions.items() if names_the_check(text)
            and not any(fnmatch.fnmatchcase("tools/check.sh", pattern) for pattern in declared_inputs(text))]


class RealToolsTests(CheckTestCase):
    """#2104: which companions a change earns on the real text of tools/ and .github/. A change to
    tools/check.sh runs only those that declare it, and every other file keeps its rule."""

    def earned(self, change: str | tuple[str, ...]) -> list[str]:
        case = Case(self, real_tools=True, change=change)
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        return [call[-1] for call in companions_run(case)]

    def test_a_case_changes_a_copy_of_the_check(self):
        before = SCRIPT.read_bytes()
        case = Case(self, real_tools=True, change="tools/check.sh")
        copy = case.work / "tools" / "check.sh"
        self.assertFalse(copy.is_symlink())
        self.assertEqual(before + b"changed\n", copy.read_bytes())
        self.assertEqual(before, SCRIPT.read_bytes())

    def test_a_case_that_links_the_check_refuses_to_change_it(self):
        before = SCRIPT.read_bytes()
        with self.assertRaisesRegex(AssertionError, "tools/check.sh is the checkout's own file here"):
            Case(self, change="tools/check.sh")
        self.assertEqual(before, SCRIPT.read_bytes())

    def test_a_change_to_the_check_runs_only_what_depends_on_it(self):
        self.assertEqual(sorted(CHECK_EARNS), self.earned(("tools/check.sh", "tools/check_tests.py")))

    def test_a_change_to_the_check_still_earns_its_own_companion(self):
        case = Case(self, real_tools=True, change="tools/check.sh")
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertTrue(result.last_line(result.stdout).endswith(", but not tools/check_tests.py, which is CI's."),
                        result.stdout)

    def test_every_other_file_still_runs_what_names_it(self):
        cell = {"tools/image_build_tests.py", "tools/scripts/cell_doubles_tests.py", "tools/scripts/deploy_tests.py",
                "tools/scripts/logs_tests.py", "tools/scripts/poc/seed_tests.py", "tools/scripts/rollback_tests.py",
                "tools/scripts/teardown_tests.py"}
        for change, expected in (
            # #237's seven, on the library and on the one it names.
            ("tools/scripts/cell-common.sh", cell),
            ("tools/scripts/cell_documents.py", cell),
            # #354's: a declared input outside tools/ and .github/.
            ("Directory.Packages.props", {PINS_COMPANION}),
            (".github/workflows/ci.yml", {
                ".github/plan-secrecy-tests.py", ".github/touches_tests.py", "tools/image_scan_tests.py",
                "tools/nuget_audit_accepted_tests.py", "tools/package_advisories_switch_tests.py",
                "tools/schema_version_monotonicity_tests.py"}),
        ):
            with self.subTest(change=change):
                self.assertEqual(set(), expected - set(self.earned(change)))

    def test_a_companion_that_names_the_check_declares_it_or_says_why_not(self):
        companions = {path: (ROOT / path).read_text(encoding="utf-8") for path in real_tools_modes()
                      if re.search(r"[_-]tests\.py$", path) and path != "tools/check_tests.py"}
        self.assertEqual(sorted(CHECK_NAMED_ONLY), sorted(undeclared(companions)),
                         "a companion that reads tools/check.sh declares it on its Checkout inputs line; one "
                         "that only names it goes in CHECK_NAMED_ONLY with its reason, and leaves it when it stops")

    def test_what_naming_the_check_means(self):
        declared = '"""Reads.\n\nCheckout inputs: *.sh\n"""\n'
        for text, expected in (
            ('CHECK = ROOT / "tools" / "check.sh"\n', True),
            ('print(f"{ROOT}/tools/check.sh, read")\n', True),
            ('x = "as tools/check.sh."\n', True),
            (declared + 'CHECK = "tools/check.sh"\n', False),
            ('"""As tools/check.sh does."""\n# tools/check.sh\ndef f():\n    """tools/check.sh"""\n', False),
            ('x = "tools/image-check.sh", "check.sh.bak"\n', False),
        ):
            with self.subTest(text=text):
                self.assertEqual(["a_tests.py"] if expected else [], undeclared({"a_tests.py": text}))


# Workflow scripts and their test companions, for WorkflowCompanionTests: a script's companion is
# `<its name, extension dropped, hyphens kept>_tests.mjs` beside it, as overnight.js's is
# overnight_tests.mjs and pins-sweep.js's is pins-sweep_tests.mjs. The fixture is what the overnight
# companion reads, so a change to it is a workflow change too.
WORKFLOW_SCRIPTS = {
    ".claude/workflows/alpha.js": "// a workflow script\n",
    ".claude/workflows/alpha_tests.mjs": "// its companion\n",
    ".claude/workflows/two-words.js": "// a hyphenated workflow script\n",
    ".claude/workflows/two-words_tests.mjs": "// its companion\n",
    ".claude/workflows/fixtures/tickets.json": "{}\n",
    ".claude/workflows/fixtures/helper.js": "// not a workflow script: it is a level down\n",
}
WORKFLOW_COMPANIONS = [".claude/workflows/alpha_tests.mjs", ".claude/workflows/two-words_tests.mjs"]
WORKFLOW_SKIPPED = "check: workflow test companions skipped: nothing under .claude/workflows/ changed."


def node_calls(case: Case) -> list[list[str]]:
    """The calls of the case that ran node."""
    return [call for call in case.calls() if call[0] == "node"]


def fail_workflow_listing(case: Case):
    """Swap the case's git, after the case has set itself up with it, for one that fails the listing
    of .claude/workflows and runs the real git for everything else."""
    real = os.path.realpath(shutil.which("git"))
    (case.bin / "git").unlink()
    case.write_executable(case.bin / "git", "#!/bin/bash\n"
                          'if [ "$*" = "ls-files -- .claude/workflows" ]; then\n'
                          '  echo "git double: ls-files failed" >&2\n'
                          "  exit 128\n"
                          "fi\n"
                          f'exec {shlex.quote(real)} "$@"\n')


class WorkflowCompanionTests(CheckTestCase):
    """#276: under --full, a change under .claude/workflows/ runs every workflow script's test
    companion with node, and the verdict names each; a red one fails the verdict below its own lines;
    a script with no companion fails it, naming the script; a change elsewhere skips them unless
    --both-halves is given; and without node the check fails rather than skips."""

    def full(self, case: Case, *extra: str) -> Result:
        return case.run("--full", "--port", PORT, *extra)

    def test_a_workflow_change_runs_every_companion_and_the_verdict_names_each(self):
        for change in (".claude/workflows/alpha.js", ".claude/workflows/fixtures/tickets.json"):
            with self.subTest(change=change):
                case = Case(self, extra=WORKFLOW_SCRIPTS, change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stderr)
                # Every companion, not only the changed script's: they share the fixtures.
                self.assertEqual([["node", path] for path in WORKFLOW_COMPANIONS], node_calls(case))
                self.assertEqual(f"check: pass: {FULL_RAN}, the workflow test companions "
                                 + ", ".join(WORKFLOW_COMPANIONS) + ".", result.last_line(result.stdout))
                # Shown, not hidden: a companion's lines are the log a lane reads.
                self.assertIn("node double ran: .claude/workflows/alpha_tests.mjs", result.stdout)

    def test_a_change_elsewhere_skips_them_and_says_so(self):
        for change in ("docs/notes.md", "src/App/App.cs", ".claude/settings.json"):
            with self.subTest(change=change):
                case = Case(self, extra=WORKFLOW_SCRIPTS, change=change)
                result = self.full(case)
                self.assertEqual(0, result.status, result.stderr)
                self.assertEqual([], node_calls(case))
                self.assertIn(WORKFLOW_SKIPPED, result.stdout.splitlines())
                self.assertNotIn("workflow", result.last_line(result.stdout))

    def test_both_halves_runs_them_on_an_empty_diff(self):
        case = Case(self, extra=WORKFLOW_SCRIPTS)
        result = self.full(case, "--both-halves")
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual([["node", path] for path in WORKFLOW_COMPANIONS], node_calls(case))
        self.assertNotIn("skipped", result.stdout)

    def test_a_red_companion_fails_the_verdict_below_its_own_lines(self):
        case = Case(self, extra=WORKFLOW_SCRIPTS, change=".claude/workflows/alpha.js",
                    fails_on={"node": ".claude/workflows/alpha_tests.mjs"})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual(["node double failed: .claude/workflows/alpha_tests.mjs",
                          "check: the workflow test companion .claude/workflows/alpha_tests.mjs failed.",
                          "check: fail: the workflow test companion .claude/workflows/alpha_tests.mjs failed."],
                         result.stderr.splitlines()[-3:])
        # The companion after it still runs (#1472).
        self.assertEqual([["node", path] for path in WORKFLOW_COMPANIONS], node_calls(case))

    def test_a_red_test_companion_runs_the_workflow_companions_and_the_verdict_names_each_red(self):
        # #1472: a red companion in tools/ no longer stops the workflow companions after it.
        case = Case(self, extra={**SCRIPTS, **WORKFLOW_SCRIPTS},
                    change=("tools/thing.sh", ".claude/workflows/alpha.js"),
                    fails_on={"python3": "tools/thing_tests.py",
                              "node": ".claude/workflows/alpha_tests.mjs|.claude/workflows/two-words_tests.mjs"})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual([["node", path] for path in WORKFLOW_COMPANIONS], node_calls(case))
        self.assertEqual("check: fail: the test companion tools/thing_tests.py and the workflow test companions "
                         + ", ".join(WORKFLOW_COMPANIONS) + " failed.", result.last_line(result.stderr))

    def test_a_check_that_fails_after_a_red_companion_keeps_its_reason_and_names_the_red_one(self):
        scripts = {**SCRIPTS, **WORKFLOW_SCRIPTS}
        scripts[".claude/workflows/lonely.js"] = "// a workflow script that lost its companion\n"
        case = Case(self, extra=scripts, change=("tools/thing.sh", ".claude/workflows/alpha.js"),
                    fails_on={"python3": "tools/thing_tests.py"})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: the workflow script .claude/workflows/lonely.js has no test companion; "
                         "add .claude/workflows/lonely_tests.mjs beside it. Before it, the test companion "
                         "tools/thing_tests.py failed.", result.last_line(result.stderr))

    def test_no_node_after_a_red_companion_keeps_its_reason_and_names_the_red_one(self):
        case = Case(self, extra={**SCRIPTS, **WORKFLOW_SCRIPTS}, missing=("node",),
                    change=("tools/thing.sh", ".claude/workflows/alpha.js"),
                    fails_on={"python3": "tools/thing_tests.py"})
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: node is not on PATH. Before it, the test companion tools/thing_tests.py "
                         "failed.", result.last_line(result.stderr))

    def test_a_stop_under_set_e_after_a_red_companion_keeps_its_status_and_names_the_red_one(self):
        # Every command after a red companion is guarded today, so the stop is made: BASH_ENV, which a
        # non-interactive bash reads before the script, shadows echo with one that returns 7 on the
        # red companion's elapsed line alone, and set -e stops there, outside any fail() (#1487).
        case = Case(self, extra=SCRIPTS, change=("tools/thing.sh", "tools/other.py"),
                    fails_on={"python3": "tools/thing_tests.py"})
        shadow = case.dir / "shadow-echo.sh"
        shadow.write_text('echo() {\n'
                          '  case "$*" in "check: elapsed: the test companion tools/thing_tests.py: "*) return 7 ;; esac\n'
                          '  builtin echo "$@"\n'
                          '}\n')
        result = case.run("--full", "--port", PORT, env={"BASH_ENV": str(shadow)})
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: stopped with status 7. Before it, the test companion tools/thing_tests.py "
                         "failed.", result.last_line(result.stderr))

    def test_a_script_with_no_companion_fails_naming_the_script(self):
        scripts = dict(WORKFLOW_SCRIPTS)
        scripts[".claude/workflows/lonely.js"] = "// a workflow script that lost its companion\n"
        case = Case(self, extra=scripts, change=".claude/workflows/alpha.js")
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: the workflow script .claude/workflows/lonely.js has no test companion; "
                         "add .claude/workflows/lonely_tests.mjs beside it.", result.last_line(result.stderr))
        self.assertEqual([], node_calls(case))

    def test_without_node_the_check_fails_rather_than_skips(self):
        case = Case(self, extra=WORKFLOW_SCRIPTS, change=".claude/workflows/alpha.js", missing=("node",))
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: node is not on PATH.", result.last_line(result.stderr))

    def test_no_companion_tracked_is_said_under_both_halves(self):
        case = Case(self)
        result = self.full(case, "--both-halves")
        self.assertEqual(0, result.status, result.stderr)
        self.assertIn("check: no workflow test companion is tracked in .claude/workflows/.",
                      result.stdout.splitlines())

    def test_a_failed_listing_fails_rather_than_reads_as_empty(self):
        # A git that cannot list the folder must not pass as a folder with nothing in it (#276's
        # review; CODING_STANDARDS.md, "A check fails closed").
        case = Case(self, extra=WORKFLOW_SCRIPTS, change=".claude/workflows/alpha.js")
        fail_workflow_listing(case)
        result = self.full(case)
        self.assertEqual(1, result.status, result.stdout)
        self.assertEqual("check: fail: the workflow test companions were not judged: git ls-files failed.",
                         result.last_line(result.stderr))
        self.assertEqual([], node_calls(case))

    def test_the_hook_runs_no_workflow_companion(self):
        case = Case(self, extra=WORKFLOW_SCRIPTS, change=".claude/workflows/alpha.js")
        result = case.run(hook=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(PYTHON_CHECKS, case.calls())
        self.assertLines([HOOK_BUILD_SKIPPED, HOOK_TERRAFORM_SKIPPED, f"pre-push: {HOOK_RAN} pass."],
                         result.stdout)


class CiWorkflowCompanionTests(CheckTestCase):
    """#276's first box: CI's Documents job runs the same companions, as the workflow holds the step,
    and fails on a red one and on a script without one. Which pushes run it is the decision step's,
    and .github/touches_tests.py runs that."""

    STEP_ID = "workflow-companions"

    def step(self) -> tuple[str, str]:
        """The step's `if` and its run block, as ci.yml holds them."""
        step = ci_step(self, self.STEP_ID)
        condition = next(line.strip() for line in step.splitlines() if line.strip().startswith("if:"))
        return condition, textwrap.dedent(step.split("        run: |\n", 1)[1])

    def run_step(self, case: Case) -> subprocess.CompletedProcess:
        return subprocess.run([BASH, "-c", self.step()[1]], cwd=case.work, env=case.env(),
                              capture_output=True, text=True, timeout=30)

    def test_it_runs_when_the_decision_step_says_a_workflow_file_changed(self):
        self.assertEqual("if: ${{ steps.touches.outputs.workflows != 'false' }}", self.step()[0])

    def test_it_runs_every_companion(self):
        case = Case(self, extra=WORKFLOW_SCRIPTS)
        completed = self.run_step(case)
        self.assertEqual(0, completed.returncode, completed.stdout + completed.stderr)
        self.assertEqual([["node", "--version"]] + [["node", path] for path in WORKFLOW_COMPANIONS],
                         node_calls(case))

    def test_a_red_companion_fails_it(self):
        case = Case(self, extra=WORKFLOW_SCRIPTS, fails_on={"node": ".claude/workflows/alpha_tests.mjs"})
        completed = self.run_step(case)
        self.assertNotEqual(0, completed.returncode)
        self.assertIn("::error::the workflow test companion .claude/workflows/alpha_tests.mjs failed.",
                      completed.stdout)

    def test_a_script_with_no_companion_fails_it(self):
        scripts = dict(WORKFLOW_SCRIPTS)
        scripts[".claude/workflows/lonely.js"] = "// no companion\n"
        case = Case(self, extra=scripts)
        completed = self.run_step(case)
        self.assertNotEqual(0, completed.returncode)
        self.assertIn("::error::the workflow script .claude/workflows/lonely.js has no test companion; "
                      "add .claude/workflows/lonely_tests.mjs beside it.", completed.stdout)
        self.assertEqual([], [call for call in node_calls(case) if call != ["node", "--version"]])

    def test_without_node_it_fails(self):
        case = Case(self, extra=WORKFLOW_SCRIPTS, missing=("node",))
        completed = self.run_step(case)
        self.assertNotEqual(0, completed.returncode)
        self.assertIn("::error::node is not on PATH.", completed.stdout)

    def test_a_failed_listing_fails_it(self):
        case = Case(self, extra=WORKFLOW_SCRIPTS)
        fail_workflow_listing(case)
        completed = self.run_step(case)
        self.assertNotEqual(0, completed.returncode)
        self.assertIn("::error::the workflow test companions were not judged: git ls-files failed.",
                      completed.stdout)
        self.assertEqual([["node", "--version"]], node_calls(case))

    def test_the_overnight_step_is_folded_into_it(self):
        # #213's own step ran the overnight companion alone; this step runs it with the rest.
        self.assertNotIn("run: node .claude/workflows/overnight_tests.mjs", WORKFLOW.read_text())


# The steps that every run with a base executes, in order, as the elapsed lines name them (#629).
ELAPSED_STEPS = ["A-05", "the steering check", "the part-row merges", "the full-landing merges", "the roadmap",
                 "the analysis guard", "the endpoint paths", "the mode split",
                 "the failed searches", "the artifacts", "the file modes"]
# Under --full, finding which test companions the change earns is a step of its own: on 2026-10-29
# the companions were where the integrate step's span went (#629).
REACH = "the test companions' reach"


class ElapsedTests(CheckTestCase):
    """#629: each step the check executes, and each test companion, writes its elapsed time in whole
    seconds on a line of its own, `<me>: elapsed: <step>: <N>s`, and the total comes just before the
    verdict, in both modes; a skipped step writes none. The verdict, the fail lines and the test
    runner's own lines are unchanged, which every other class asserts."""

    def steps(self, result: Result) -> list[str]:
        return [step for _, step, _ in result.elapsed()]

    def assertTotalBeforeVerdict(self, result: Result, me: str, verdict: str):
        """In the log, as `> log 2>&1` writes it, the total is the line before the verdict, and the
        verdict is the last line."""
        lines = result.raw_stdout.splitlines()
        self.assertEqual(verdict, lines[-1])
        total = ELAPSED.match(lines[-2])
        self.assertIsNotNone(total, f"the line before the verdict is {lines[-2]!r}, not the total")
        self.assertEqual((me, "total"), (total.group(1), total.group(2)))

    def test_a_docs_only_full_check_times_each_step_it_runs_and_no_other(self):
        case = Case(self, change="docs/notes.md")
        result = case.run("--full", "--port", PORT, merged=True)
        self.assertEqual(0, result.status, result.raw_stdout)
        self.assertEqual(ELAPSED_STEPS + [REACH, "total"], self.steps(result))
        self.assertEqual({"check"}, {me for me, _, _ in result.elapsed()})
        self.assertTotalBeforeVerdict(result, "check", f"check: pass: {FULL_RAN}.")

    def test_a_dotnet_change_times_the_build_the_tests_the_smoke_test_and_the_image(self):
        case = Case(self, change="src/App/App.cs")
        result = case.run("--full", "--port", PORT, merged=True)
        self.assertEqual(0, result.status, result.raw_stdout)
        self.assertEqual(ELAPSED_STEPS + ["the build", "the accepted advisories", "the tests", "the smoke test", "the gateway image", REACH, "total"],
                         self.steps(result))
        # Each line comes after its step's own output.
        lines = result.raw_stdout.splitlines()
        self.assertLess(lines.index("smoke double ran: Debug " + PORT), lines.index(next(
            line for line in lines if line.startswith("check: elapsed: the smoke test: "))))

    def test_skip_tests_writes_no_line_for_the_suite(self):
        case = Case(self, change="src/App/App.cs")
        result = case.run("--full", "--port", PORT, "--skip-tests")
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(ELAPSED_STEPS + ["the build", "the accepted advisories", "the smoke test", "the gateway image", REACH, "total"],
                         self.steps(result))

    def test_a_change_under_infra_times_terraform_and_its_tests(self):
        case = Case(self, change="infra/roots/a/main.tf")
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(ELAPSED_STEPS + ["Terraform", "the Terraform tests", REACH, "total"], self.steps(result))

    def test_each_test_companion_is_timed_on_its_own(self):
        case = Case(self, extra=SCRIPTS, change=("tools/thing.sh", ".github/gizmo.py"))
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(ELAPSED_STEPS + [REACH, "the test companion .github/gizmo_tests.py",
                                          "the test companion tools/thing_tests.py", "total"], self.steps(result))

    def test_a_red_companion_is_timed_and_the_total_still_precedes_the_verdict(self):
        # #1472: the check runs on past a red companion, so its time is its own, not the next one's.
        case = Case(self, extra=SCRIPTS, change=("tools/thing.sh", ".github/gizmo.py"),
                    fails_on={"python3": ".github/gizmo_tests.py"})
        result = case.run("--full", "--port", PORT, merged=True)
        self.assertEqual(1, result.status)
        self.assertEqual(ELAPSED_STEPS + [REACH, "the test companion .github/gizmo_tests.py",
                                          "the test companion tools/thing_tests.py", "total"], self.steps(result))
        self.assertTotalBeforeVerdict(result, "check", "check: fail: the test companion .github/gizmo_tests.py failed.")

    def test_each_workflow_companion_is_timed_on_its_own(self):
        case = Case(self, extra=WORKFLOW_SCRIPTS, change=".claude/workflows/alpha.js")
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(ELAPSED_STEPS + [REACH] + [f"the workflow test companion {path}" for path in WORKFLOW_COMPANIONS]
                         + ["total"], self.steps(result))

    def test_the_hook_times_its_steps_with_its_own_prefix(self):
        case = Case(self, change="src/App/App.cs")
        result = case.run(hook=True, merged=True)
        self.assertEqual(0, result.status, result.raw_stdout)
        # The hook's lines say "pre-push:", as the header says of the default mode; it finds no companions.
        self.assertEqual(ELAPSED_STEPS + ["the build", "the accepted advisories", "total"], self.steps(result))
        self.assertEqual({"pre-push"}, {me for me, _, _ in result.elapsed()})
        self.assertTotalBeforeVerdict(result, "pre-push", f"pre-push: {HOOK_RAN}, the build, the accepted advisories pass.")

    def test_a_failed_check_ends_on_the_total_and_then_its_verdict(self):
        # The step that failed writes no line of its own; the total still comes before the verdict.
        case = Case(self, change="src/App/App.cs", fails_on={"smoke": "Debug"})
        result = case.run("--full", "--port", PORT, merged=True)
        self.assertEqual(1, result.status)
        self.assertEqual(ELAPSED_STEPS + ["the build", "the accepted advisories", "the tests", "total"], self.steps(result))
        self.assertTotalBeforeVerdict(result, "check", "check: fail: the smoke test failed.")

    def test_a_failure_in_the_hook_puts_the_total_before_its_two_lines(self):
        case = Case(self, change="src/App/App.cs", fails_on={"dotnet": "build"})
        result = case.run(hook=True, merged=True)
        self.assertEqual(1, result.status)
        lines = result.raw_stdout.splitlines()
        self.assertEqual(["pre-push: the solution does not build.", HOOK_FIX], lines[-2:])
        self.assertRegex(lines[-3], r"^pre-push: elapsed: total: \d+s$")

    def test_an_unexpected_failure_ends_on_the_total_and_then_its_verdict(self):
        case = Case(self)
        outside = case.dir / "outside"
        outside.mkdir()
        result = case.run("--full", "--port", PORT, cwd=outside, merged=True)
        self.assertEqual(1, result.status)
        lines = result.raw_stdout.splitlines()
        self.assertRegex(lines[-1], r"^check: fail: stopped with status \d+\.$")
        self.assertRegex(lines[-2], r"^check: elapsed: total: \d+s$")

    def test_the_seconds_are_the_steps_own(self):
        # A smoke test that takes two seconds is timed as such, and the total holds it.
        case = Case(self, change="src/App/App.cs")
        case.write_executable(case.work / "tools" / "smoke.sh", "#!/bin/bash\n/bin/sleep 2\n")
        result = case.run("--full", "--port", PORT)
        self.assertEqual(0, result.status, result.stderr)
        seconds = {step: n for _, step, n in result.elapsed()}
        self.assertGreaterEqual(seconds["the smoke test"], 2)
        # Loose above: CI runs the cases eight at a time, and a loaded runner can stretch a sleep.
        self.assertLessEqual(seconds["the smoke test"], 6)
        self.assertGreaterEqual(seconds["total"], seconds["the smoke test"])
        self.assertLess(seconds["the gateway image"], 2)

    def test_the_parsers_that_read_a_log_do_not_read_an_elapsed_line(self):
        # tools/retro_record.py reads the test runner's indented summary lines and the verdict, and
        # tools/test_reach.py the tests' fail line: an elapsed line is none of them (#629 Q16). The
        # patterns are read from the two parsers and the lines from a run, so a change to either
        # side is judged here (CODING_STANDARDS.md, "A guard reads the thing it guards").
        def load(name: str):
            spec = importlib.util.spec_from_file_location(name, ROOT / "tools" / f"{name}.py")
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module

        retro, reach = load("retro_record"), load("test_reach")
        lines = [line for line in Case(self, change="src/App/App.cs").run("--full", "--port", PORT).raw_stdout.splitlines()
                 if ELAPSED.match(line)]
        self.assertIn("the tests", [ELAPSED.match(line).group(2) for line in lines])
        for line in lines:
            self.assertIsNone(retro.SUMMARY.match(line), line)
            self.assertFalse(any(pattern.match(line) for pattern, _ in retro.VERDICTS), line)
            self.assertNotEqual(reach.TESTS_FAILED, line)


class InterpreterTests(CheckTestCase):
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
        case = Case(self, change="docs/notes.md")
        result = case.run("--full", "--port", PORT, through_shebang=True)
        self.assertEqual(0, result.status, result.stderr)
        self.assertEqual(f"check: pass: {FULL_RAN}.", result.last_line(result.stdout))


if __name__ == "__main__":
    runner.main()
