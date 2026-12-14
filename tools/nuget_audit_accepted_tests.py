#!/usr/bin/env python3
"""Test companion for tools/nuget_audit_accepted.py, the accepted package advisories (#1679). Owner: integrator.

The shape is D-3's in docs/dependencies.md: the real script, run as a subprocess, against inputs
built to trip each rule.

**The rules** are run against a `dotnet` double on PATH, so no case needs the SDK, a restore or the
network. Each case writes a throwaway root holding a Directory.Build.props and a SpaPlatform.slnx,
and tells the double what `dotnet msbuild <file> -getItem:NuGetAuditSuppress` prints for each file
it is asked about, in the JSON shape SDK 10.0.401 prints (an item's own metadata beside MSBuild's
well-known metadata, DefiningProjectFullPath among it). Every rule #1679's section 3 lists is a
case: a command that fails or prints something else, an item with no Issue, Accepted or Expires
or a date that is not YYYY-MM-DD, an Expires before Accepted or more than 30 days after it, two
items naming one advisory and two advisories sharing one issue, and under `--expiry` alone an
Accepted after today or a today after Expires. The decision on #1679 adds the evaluated projects:
an item a project file declares, one an import brings in, one a project's `Update` changes, and a
solution that lists no project each fail. The review of #1679 adds the gate's configuration: the
tool evaluates each file again with `-p:Configuration=Release`, the double answers that call from a
`<file>|Release` answer when the case wrote one, and an item only Release evaluates fails.

**The workflows and the check** are read as they stand: the companion runs in the Documents job,
the `--expiry` step runs in the Build job before its build with no `if` of its own, the CodeQL
builds pass `-p:SpaPackageAdvisoriesFail=false`, and tools/check.sh runs the shape check without
`--expiry`.

Checkout inputs: .github/workflows/ci.yml .github/workflows/codeql-weekly.yml tools/check.sh

Run: python3 -I tools/nuget_audit_accepted_tests.py
"""

from __future__ import annotations

import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "nuget_audit_accepted.py"
WORKFLOW = ROOT / ".github" / "workflows" / "ci.yml"
WEEKLY = ROOT / ".github" / "workflows" / "codeql-weekly.yml"
CHECK = ROOT / "tools" / "check.sh"

TODAY = "2026-12-14"
ADVISORY = "https://github.com/advisories/GHSA-846f-f764-76mx"
OTHER = "https://github.com/advisories/GHSA-7hqp-7c5m-4vq6"
PROJECTS = ("src/A/A.csproj", "tests/B.Tests/B.Tests.csproj")

# The double: it answers `dotnet msbuild <file> -getItem:NuGetAuditSuppress` from the answers file
# the case wrote, keyed by the file's path, and records each call.
DOUBLE = """#!/usr/bin/env python3
import json, os, sys
answers = json.load(open(os.environ["NUGET_AUDIT_DOUBLE"]))
with open(os.environ["NUGET_AUDIT_DOUBLE"] + ".calls", "a") as calls:
    calls.write(json.dumps(sys.argv[1:]) + "\\n")
args = sys.argv[1:]
configuration = args.pop(2)[len("-p:Configuration="):] if len(args) == 4 and args[2].startswith("-p:Configuration=") else None
if len(args) != 3 or args[0] != "msbuild" or args[2] != "-getItem:NuGetAuditSuppress":
    print("double: unexpected call " + " ".join(sys.argv[1:]), file=sys.stderr)
    sys.exit(97)
# A file's answer under a configuration is its own when the case wrote one, else the default's.
answer = answers.get(args[1] + "|" + configuration, answers.get(args[1])) if configuration else answers.get(args[1])
if answer is None:
    print("MSBUILD : error MSB1009: Project file does not exist.", file=sys.stderr)
    sys.exit(1)
sys.stdout.write(answer.get("stdout", ""))
sys.exit(answer.get("exit", 0))
"""


def item(url: str = ADVISORY, defined_by: pathlib.Path | None = None, **metadata) -> dict:
    """One NuGetAuditSuppress item as -getItem prints it. Metadata given as None is left out."""
    values = {"Issue": "1680", "Accepted": "2026-12-01", "Expires": "2026-12-31"}
    values.update(metadata)
    entry = {"Identity": url}
    entry.update({key: value for key, value in values.items() if value is not None})
    if defined_by is not None:
        entry.update({"FullPath": "/irrelevant", "DefiningProjectFullPath": str(defined_by),
                      "DefiningProjectDirectory": str(defined_by.parent) + "/",
                      "DefiningProjectName": defined_by.stem, "DefiningProjectExtension": defined_by.suffix})
    return entry


def listing(*items: dict) -> dict:
    return {"stdout": json.dumps({"Items": {"NuGetAuditSuppress": list(items)}}, indent=2) + "\n"}


class Tree:
    """A throwaway root, its solution, and the double's answers for each file."""

    def __init__(self, test: unittest.TestCase, projects=PROJECTS):
        scratch = tempfile.TemporaryDirectory()
        test.addCleanup(scratch.cleanup)
        self.dir = pathlib.Path(scratch.name).resolve()
        self.central = self.dir / "Directory.Build.props"
        self.central.write_text("<Project />\n")
        self.bin = self.dir / "double"
        self.bin.mkdir()
        dotnet = self.bin / "dotnet"
        dotnet.write_text(DOUBLE)
        dotnet.chmod(0o755)
        self.answers_file = self.bin / "answers.json"
        self.projects = list(projects)
        self.solution("".join(f'  <Project Path="{p}" />\n' for p in self.projects))
        self.answers: dict[str, dict] = {}

    def solution(self, body: str, root: str = "<Solution>"):
        (self.dir / "SpaPlatform.slnx").write_text(f"{root}\n{body}</Solution>\n")

    def project(self, path: str) -> pathlib.Path:
        return self.dir / path

    def accept(self, *items: dict):
        """Central items, which every project evaluates as the central file defines them."""
        central = [dict(i, **self.defined(i, self.central)) for i in items]
        self.answers[str(self.central)] = listing(*central)
        for path in self.projects:
            self.answers[str(self.project(path))] = listing(*central)

    @staticmethod
    def defined(entry: dict, by: pathlib.Path) -> dict:
        if "DefiningProjectFullPath" in entry:
            return {}
        return {"DefiningProjectFullPath": str(by), "DefiningProjectDirectory": str(by.parent) + "/",
                "DefiningProjectName": by.stem, "DefiningProjectExtension": by.suffix}

    def run(self, *args: str, today: str | None = TODAY) -> subprocess.CompletedProcess:
        self.answers_file.write_text(json.dumps(self.answers))
        env = dict(os.environ, PATH=f"{self.bin}{os.pathsep}{os.environ.get('PATH', '')}",
                   NUGET_AUDIT_DOUBLE=str(self.answers_file))
        dated = ["--today", today] if today is not None else []
        # This interpreter, not PATH's python3, so the YYYY-MM-DD case is held under the Python the
        # companion was run with (from 3.11, fromisoformat alone would read 20261201).
        return subprocess.run([sys.executable, "-I", str(TOOL), "--root", str(self.dir), *dated, *args],
                              capture_output=True, text=True, timeout=60, env=env, check=False)

    def calls(self) -> list[list[str]]:
        path = pathlib.Path(str(self.answers_file) + ".calls")
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


class Verdicts(unittest.TestCase):
    def assertVerdict(self, completed: subprocess.CompletedProcess, status: int, start: str, *names: str):
        text = completed.stdout + completed.stderr
        self.assertEqual(status, completed.returncode, text)
        stream = completed.stdout if status == 0 else completed.stderr
        lines = stream.splitlines()
        self.assertTrue(lines, text)
        self.assertTrue(lines[-1].startswith(f"nuget-audit-accepted: {start}"), text)
        for name in names:
            self.assertIn(name, text)


class CentralShape(Verdicts):
    """The items in Directory.Build.props, as section 3 of #1679 lists their rules."""

    def test_no_items_passes_and_says_so(self):
        tree = Tree(self)
        tree.accept()
        completed = tree.run()
        self.assertVerdict(completed, 0, "pass:", "no accepted advisory")
        # The central file and every listed project were evaluated, by default and as the gate's
        # Release build evaluates them.
        files = [str(tree.central)] + [str(tree.project(p)) for p in PROJECTS]
        self.assertEqual(sorted([["msbuild", f, "-getItem:NuGetAuditSuppress"] for f in files]
                                + [["msbuild", f, "-p:Configuration=Release", "-getItem:NuGetAuditSuppress"]
                                   for f in files]),
                         sorted(tree.calls()))

    def test_a_well_formed_item_passes(self):
        tree = Tree(self)
        tree.accept(item(), item(OTHER, Issue="1681", Accepted="2026-12-01", Expires="2026-12-31"))
        self.assertVerdict(tree.run(), 0, "pass:", "2 accepted advisories")

    def test_an_item_missing_its_metadata_fails_naming_it(self):
        for key in ("Issue", "Accepted", "Expires"):
            with self.subTest(missing=key):
                tree = Tree(self)
                tree.accept(item(**{key: None}))
                self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, key)

    def test_an_issue_that_is_not_a_number_fails(self):
        for value in ("", "#1680", "x", "0"):
            with self.subTest(issue=value):
                tree = Tree(self)
                tree.accept(item(Issue=value))
                self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, "Issue")

    def test_a_date_not_written_yyyy_mm_dd_fails(self):
        for key, value in (("Accepted", "2026-12-1"), ("Expires", "12/31/2026"), ("Expires", "2026-02-30"),
                           ("Accepted", "20261201")):
            with self.subTest(**{key: value}):
                tree = Tree(self)
                tree.accept(item(**{key: value}))
                self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, value)

    def test_expires_before_accepted_fails(self):
        tree = Tree(self)
        tree.accept(item(Accepted="2026-12-10", Expires="2026-12-09"))
        self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, "before")

    def test_thirty_days_passes_and_thirty_one_fails(self):
        tree = Tree(self)
        tree.accept(item(Accepted="2026-12-01", Expires="2026-12-31"))
        self.assertVerdict(tree.run(), 0, "pass:")
        tree = Tree(self)
        tree.accept(item(Accepted="2026-12-01", Expires="2027-01-01"))
        self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, "30 days")

    def test_two_items_naming_one_advisory_fail(self):
        tree = Tree(self)
        tree.accept(item(), item(Issue="1681"))
        self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, "twice")

    def test_two_advisories_sharing_one_issue_fail(self):
        tree = Tree(self)
        tree.accept(item(), item(OTHER))
        self.assertVerdict(tree.run(), 1, "fail:", "1680", OTHER)

    def test_an_item_the_central_file_imports_from_elsewhere_fails(self):
        tree = Tree(self)
        imported = tree.dir / "build" / "advisories.props"
        tree.accept(item(defined_by=imported))
        # The projects would name it too; leave them out so the central rule alone must.
        for path in PROJECTS:
            tree.answers[str(tree.project(path))] = listing()
        self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, str(imported), "not in Directory.Build.props itself")


class Expiry(Verdicts):
    """The date rules, which move with the day and so run under --expiry alone."""

    def test_the_date_rules_do_not_run_without_expiry(self):
        tree = Tree(self)
        tree.accept(item(Accepted="2026-12-20", Expires="2026-12-30"),
                    item(OTHER, Issue="1681", Accepted="2026-11-01", Expires="2026-11-30"))
        self.assertVerdict(tree.run(), 0, "pass:")

    def test_an_item_covers_its_advisory_through_its_expiry_day(self):
        tree = Tree(self)
        tree.accept(item(Accepted="2026-12-01", Expires="2026-12-14"))
        self.assertVerdict(tree.run("--expiry"), 0, "pass:")
        self.assertVerdict(tree.run("--expiry", today="2026-12-15"), 1, "fail:", ADVISORY, "expired")

    def test_an_item_accepted_after_today_fails(self):
        tree = Tree(self)
        tree.accept(item(Accepted="2026-12-15", Expires="2026-12-31"))
        self.assertVerdict(tree.run("--expiry"), 1, "fail:", ADVISORY, "ahead of today")

    def test_a_today_that_is_not_a_date_is_not_judged(self):
        tree = Tree(self)
        tree.accept()
        self.assertVerdict(tree.run("--expiry", today="tomorrow"), 2, "fail:", "--today")


class Commands(Verdicts):
    """A command that failed or printed something else fails closed, as unjudged."""

    def test_a_failing_command_is_not_judged(self):
        tree = Tree(self)
        tree.accept()
        # A listing on standard output does not make a failed command's answer good.
        tree.answers[str(tree.central)] = dict(listing(), exit=1)
        self.assertVerdict(tree.run(), 2, "fail:", "Directory.Build.props", "exited 1")
        tree = Tree(self)
        tree.accept()
        tree.answers[str(tree.project(PROJECTS[1]))] = dict(listing(), exit=1)
        self.assertVerdict(tree.run(), 2, "fail:", PROJECTS[1], "exited 1")

    def test_output_that_is_not_the_listing_is_not_judged(self):
        for stdout in ("not json\n", json.dumps({"Properties": {}}), json.dumps({"Items": {}}),
                       json.dumps({"Items": {"NuGetAuditSuppress": {}}}),
                       json.dumps({"Items": {"NuGetAuditSuppress": ["x"]}}),
                       json.dumps({"Items": {"NuGetAuditSuppress": [{"Issue": "1"}]}})):
            with self.subTest(stdout=stdout):
                tree = Tree(self)
                tree.accept()
                tree.answers[str(tree.central)] = {"stdout": stdout}
                self.assertVerdict(tree.run(), 2, "fail:", "Directory.Build.props")

    def test_no_dotnet_is_not_judged(self):
        tree = Tree(self)
        tree.accept()
        tree.answers_file.write_text("{}")
        env = dict(os.environ, PATH=str(tree.dir / "empty"))
        completed = subprocess.run([sys.executable, "-I", str(TOOL), "--root", str(tree.dir)],
                                   capture_output=True, text=True, timeout=60, env=env, check=False)
        self.assertVerdict(completed, 2, "fail:", "dotnet")


class Projects(Verdicts):
    """The evaluated projects (the decision on #1679): every item a project evaluates is one the
    central file declares, as it declares it."""

    def test_a_project_local_item_fails_naming_the_project(self):
        tree = Tree(self)
        tree.accept(item())
        local = tree.project(PROJECTS[0])
        tree.answers[str(local)] = listing(item(defined_by=tree.central),
                                           item(OTHER, Issue="1681", defined_by=local))
        self.assertVerdict(tree.run(), 1, "fail:", OTHER, PROJECTS[0], str(local))

    def test_an_item_an_import_brings_into_a_project_fails(self):
        tree = Tree(self)
        tree.accept()
        imported = tree.dir / "tests" / "Directory.Build.targets"
        tree.answers[str(tree.project(PROJECTS[1]))] = listing(item(defined_by=imported))
        self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, PROJECTS[1], str(imported))

    def test_a_project_that_updates_a_central_item_fails(self):
        tree = Tree(self)
        tree.accept(item())
        tree.answers[str(tree.project(PROJECTS[0]))] = listing(item(defined_by=tree.central, Expires="2099-01-01"))
        self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, PROJECTS[0], "2099-01-01")

    def test_a_project_item_only_the_release_build_evaluates_fails(self):
        # The review of #1679: an item conditioned on Release is effective in ci.yml's gate build and
        # absent from a default evaluation.
        tree = Tree(self)
        tree.accept()
        local = tree.project(PROJECTS[0])
        tree.answers[f"{local}|Release"] = listing(item(defined_by=local))
        self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, PROJECTS[0], str(local))

    def test_a_central_item_only_the_release_build_evaluates_is_judged(self):
        tree = Tree(self)
        tree.accept()
        bare = item(Issue=None, Accepted=None, Expires=None, defined_by=tree.central)
        for path in [tree.central] + [tree.project(p) for p in PROJECTS]:
            tree.answers[f"{path}|Release"] = listing(bare)
        self.assertVerdict(tree.run(), 1, "fail:", ADVISORY, "Issue, Accepted, Expires")

    def test_a_project_without_a_central_item_passes(self):
        # A project that drops an acceptance audits more, not less.
        tree = Tree(self)
        tree.accept(item())
        tree.answers[str(tree.project(PROJECTS[0]))] = listing()
        self.assertVerdict(tree.run(), 0, "pass:")

    def test_a_solution_with_no_projects_is_not_judged(self):
        tree = Tree(self, projects=())
        tree.solution('  <Folder Name="/src/" />\n')
        tree.accept()
        self.assertVerdict(tree.run(), 2, "fail:", "no projects")

    def test_a_namespaced_solution_discovers_its_projects(self):
        tree = Tree(self)
        tree.solution("".join(f'  <Folder Name="/x/">\n    <Project Path="{p}" />\n  </Folder>\n' for p in PROJECTS),
                      root='<Solution xmlns="http://schemas.microsoft.com/developer/msbuild/2003">')
        tree.accept(item())
        tree.answers[str(tree.project(PROJECTS[1]))] = listing(item(OTHER, Issue="1681",
                                                                    defined_by=tree.project(PROJECTS[1])))
        self.assertVerdict(tree.run(), 1, "fail:", PROJECTS[1])

    def test_a_missing_solution_is_not_judged(self):
        tree = Tree(self)
        tree.accept()
        (tree.dir / "SpaPlatform.slnx").unlink()
        self.assertVerdict(tree.run(), 2, "fail:", "SpaPlatform.slnx")


class Workflow(unittest.TestCase):
    """Where #1679 puts the tool and the advisory switch, read as the files stand."""

    @staticmethod
    def jobs(path: pathlib.Path) -> dict[str, str]:
        body = path.read_text().split("\njobs:\n", 1)[1]
        parts = re.split(r"^  ([a-z0-9-]+):\n", body, flags=re.M)
        return dict(zip(parts[1::2], parts[2::2]))

    @staticmethod
    def steps(job: str) -> list[str]:
        return re.split(r"^      - ", job, flags=re.M)[1:]

    def test_the_companion_runs_in_the_documents_job(self):
        self.assertIn("run: python3 -I tools/nuget_audit_accepted_tests.py\n", self.jobs(WORKFLOW)["documents"])

    def test_the_expiry_step_runs_before_the_build_with_no_if_of_its_own(self):
        steps = self.steps(self.jobs(WORKFLOW)["build-and-test"])
        runs = [i for i, s in enumerate(steps) if "run: python3 -I tools/nuget_audit_accepted.py --expiry\n" in s]
        build = [i for i, s in enumerate(steps) if s.startswith("name: Build\n")]
        self.assertEqual(1, len(runs), "the --expiry step is not in build-and-test once")
        self.assertEqual(1, len(build), "build-and-test has no one Build step")
        self.assertLess(runs[0], build[0], "the --expiry step runs after the build")
        self.assertNotRegex(steps[runs[0]], r"(?m)^        if:", "the --expiry step has an if of its own")

    def test_the_tool_evaluates_the_configuration_the_gate_builds(self):
        # The Build step is the advisory gate; an item conditioned on its configuration must be seen.
        build = [s for s in self.steps(self.jobs(WORKFLOW)["build-and-test"]) if s.startswith("name: Build\n")]
        self.assertEqual(1, len(build))
        configuration = re.search(r"(?m)^        run: dotnet build --configuration (\S+)$", build[0])
        self.assertIsNotNone(configuration, "the Build step names no --configuration")
        self.assertIn(f'CONFIGURATIONS = (None, "{configuration.group(1)}")\n', TOOL.read_text())

    def test_the_codeql_builds_do_not_fail_on_an_advisory(self):
        for path, job in ((WORKFLOW, "codeql"), (WEEKLY, "codeql")):
            with self.subTest(workflow=path.name):
                build = [s for s in self.steps(self.jobs(path)[job]) if s.startswith("name: Build\n")]
                self.assertEqual(1, len(build))
                self.assertRegex(build[0], r"(?m)^        run: dotnet build .*-p:SpaPackageAdvisoriesFail=false\b")

    def test_the_local_check_runs_the_shape_check_without_expiry(self):
        # The header names the --expiry run as CI's; no line the shell runs passes it.
        code = [line for line in CHECK.read_text().splitlines() if not line.lstrip().startswith("#")]
        runs = [line.strip() for line in code if "tools/nuget_audit_accepted.py" in line]
        self.assertEqual(["python3 -I tools/nuget_audit_accepted.py \\"], runs)


if __name__ == "__main__":
    unittest.main()
