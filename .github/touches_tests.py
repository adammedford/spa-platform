#!/usr/bin/env python3
"""Exercise the shared path classifier through its pipefail caller (PR #50), and what ci.yml decides
with it: which jobs a change runs, and which runs a newer one cancels (#1991)."""

import importlib.util
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import textwrap
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent


class ClassifierTests(unittest.TestCase):
    def classify(self, half, paths):
        # Both the hook and CI pipe their path list into the executable under pipefail.
        return subprocess.run(
            ["bash", "-o", "pipefail", "-c",
             'changed=$(cat); printf "%s\\n" "$changed" | "$1" "$2"',
             "classifier-test", str(ROOT / ".github/touches.sh"), half],
            input="\n".join(paths) + "\n", text=True, capture_output=True,
        ).returncode

    def test_contract_inputs_and_restore_configuration_trigger_the_build(self):
        for path in ("contracts/registry.schema.json", "contracts/app-definition.schema.json",
                     "contracts/request-gate.md", "nuget.config"):
            with self.subTest(path=path):
                self.assertEqual(0, self.classify("build", [path]))

    def test_the_reference_client_triggers_the_build(self):
        # The browser client's tests will be in fixtures/Fixtures.Tests, which the build half runs
        # (#1338). client/ is not on the tree until #1353, so this proves the pattern, not a live read.
        self.assertEqual(0, self.classify("build", ["client/bff-client.js"]))

    def test_the_analyzer_configs_trigger_the_build(self):
        # The build enforces every analyzer severity, so a change to the files that set them is proved
        # by building: a ramp batch's promotion deletes pending lines from .globalconfig alone (#606).
        for path in (".globalconfig", ".editorconfig", "build/strict.globalconfig"):
            with self.subTest(path=path):
                self.assertEqual(0, self.classify("build", [path]))
                self.assertEqual(1, self.classify("terraform", [path]))
                self.assertEqual(1, self.classify("workflows", [path]))
        for path in ("docs/.editorconfig", ".globalconfig.bak", ".editorconfig.orig"):
            with self.subTest(path=path):
                self.assertEqual(1, self.classify("build", [path]))

    def test_the_banned_symbol_lists_trigger_the_build(self):
        # A list's entry is an RS0030 error the build enforces, and an id that names no symbol bans
        # nothing without a word, so only a build proves a change to one (#608).
        for path in ("BannedSymbols.Shipping.txt", "BannedSymbols.NoToken.txt"):
            with self.subTest(path=path):
                self.assertEqual(0, self.classify("build", [path]))
                self.assertEqual(1, self.classify("terraform", [path]))
        for path in ("docs/BannedSymbols.Shipping.txt", "BannedSymbols.Shipping.txt.orig"):
            with self.subTest(path=path):
                self.assertEqual(1, self.classify("build", [path]))

    def test_the_analyzer_config_build_companion_triggers_the_build(self):
        # The companion runs dotnet build, which only the build job can do, so a change to it alone
        # must still run that job (#1369); a near name must not.
        self.assertEqual(0, self.classify("build", ["tools/analyzer_configs_build_tests.py"]))
        self.assertEqual(1, self.classify("terraform", ["tools/analyzer_configs_build_tests.py"]))
        self.assertEqual(1, self.classify("build", ["tools/analyzer_configs_build_tests.py.orig"]))
        self.assertEqual(1, self.classify("build", ["docs/tools/analyzer_configs_build_tests.py"]))

    def test_the_package_advisory_switch_companion_triggers_the_build(self):
        # The companion evaluates every project with the SDK, which only the build job has, so a
        # change to it alone must still run that job (#1752); a near name must not.
        self.assertEqual(0, self.classify("build", ["tools/package_advisories_switch_tests.py"]))
        self.assertEqual(1, self.classify("terraform", ["tools/package_advisories_switch_tests.py"]))
        self.assertEqual(1, self.classify("build", ["tools/package_advisories_switch_tests.py.orig"]))
        self.assertEqual(1, self.classify("build", ["docs/tools/package_advisories_switch_tests.py"]))

    def test_the_build_version_stamp_companion_triggers_the_build(self):
        # The companion runs dotnet build, which only the build job can do, so a change to it alone
        # must still run that job (#1769); a near name must not.
        self.assertEqual(0, self.classify("build", ["tools/build_version_stamp_tests.py"]))
        self.assertEqual(1, self.classify("terraform", ["tools/build_version_stamp_tests.py"]))
        self.assertEqual(1, self.classify("build", ["tools/build_version_stamp_tests.py.orig"]))
        self.assertEqual(1, self.classify("build", ["docs/tools/build_version_stamp_tests.py"]))

    def test_the_restore_floor_companion_triggers_the_build(self):
        # The companion restores the solution, which only the build job can do, so a change to it alone
        # must still run that job (#2106); a near name must not.
        self.assertEqual(0, self.classify("build", ["tools/restore_floor_tests.py"]))
        self.assertEqual(1, self.classify("terraform", ["tools/restore_floor_tests.py"]))
        self.assertEqual(1, self.classify("build", ["tools/restore_floor_tests.py.orig"]))
        self.assertEqual(1, self.classify("build", ["docs/tools/restore_floor_tests.py"]))

    def test_what_the_gateway_image_is_built_from_triggers_the_build(self):
        # The build half builds the gateway's image too, and .dockerignore decides its context (#210).
        self.assertEqual(0, self.classify("build", [".dockerignore"]))
        self.assertEqual(1, self.classify("terraform", [".dockerignore"]))
        self.assertEqual(1, self.classify("build", ["docs/.dockerignore"]))

    def test_documentation_alone_triggers_neither_half(self):
        for half in ("build", "terraform"):
            with self.subTest(half=half):
                self.assertEqual(1, self.classify(half, ["docs/adr/0020-decision.md"]))

    def test_what_decides_which_terraform_runs_triggers_the_terraform_half(self):
        # Raising the floor changes what every root is checked with, so it has to be checked (#69).
        for path in (".terraform-version", "tools/terraform-floor.sh"):
            with self.subTest(path=path):
                self.assertEqual(0, self.classify("terraform", [path]))
                self.assertEqual(1, self.classify("build", [path]))

    def test_the_poc2_rule_triggers_the_terraform_half(self):
        # The Terraform job holds infra/envs/poc2 to links through this file, so a change to it alone
        # must run that job on the tree (#2107).
        self.assertEqual(0, self.classify("terraform", ["tools/poc2-links.sh"]))
        self.assertEqual(1, self.classify("build", ["tools/poc2-links.sh"]))

    def test_neighbours_of_those_paths_trigger_neither_half(self):
        for path in ("docs/.terraform-version", ".terraform-version.bak", "tools/terraform-floor.sh.orig",
                     "tools/scripts/terraform-floor.sh", "tools/poc2-links.sh.orig",
                     "tools/scripts/poc2-links.sh", "tools/part-row-merges.sh"):
            with self.subTest(path=path):
                self.assertEqual(1, self.classify("terraform", [path]))

    def test_a_contract_file_alone_triggers_the_terraform_half(self):
        # The cell suite holds the task role's actions to contracts/runtime-contract.md -> Identity and
        # the bucket's prefixes to contracts/s3-layout.md, both read with file(), so a change to either
        # alone changes what terraform test asserts (#1664). The bootstrap suite reads
        # contracts/registry.schema.json, and the cell suite lists contracts/changes/ with fileset().
        for path in ("contracts/runtime-contract.md", "contracts/s3-layout.md",
                     "contracts/registry.schema.json", "contracts/changes/p2-1-example.md"):
            with self.subTest(path=path):
                self.assertEqual(0, self.classify("terraform", [path]))

    def test_neighbours_of_the_contracts_folder_do_not_trigger_the_terraform_half(self):
        for path in ("docs/contracts/runtime-contract.md", "contracts.md", "src/contracts/s3-layout.md",
                     "docs/plan/02-contracts.md"):
            with self.subTest(path=path):
                self.assertEqual(1, self.classify("terraform", [path]))

    def test_every_contract_file_a_terraform_root_reads_triggers_the_terraform_half(self):
        # Derived from the tree, so a suite or a root that adds a file() or fileset() read of a contract
        # file is held by this test without anyone remembering to add the path here.
        call = re.compile(r'\b(file|fileset|fileexists|templatefile|filesha256|filemd5)\("([^"]*)"')
        reads = set()
        for source in sorted((ROOT / "infra").rglob("*")):
            if source.suffix not in (".tf", ".hcl"):
                continue
            for name, argument in call.findall(source.read_text()):
                found = re.search(r"(?:^|/)(contracts/[^\"$]*)$", argument)
                if found:
                    read = found.group(1).rstrip("/")
                    # fileset() names a folder; a file it would list stands for it.
                    reads.add(f"{read}/example.md" if name == "fileset" else read)
        self.assertIn("contracts/runtime-contract.md", reads)
        self.assertIn("contracts/s3-layout.md", reads)
        for path in sorted(reads):
            with self.subTest(path=path):
                self.assertEqual(0, self.classify("terraform", [path]))

    def test_anything_under_the_workflows_folder_triggers_the_workflows_half(self):
        # A script, a companion or a fixture: the companions share the fixtures (#276).
        for path in (".claude/workflows/overnight.js", ".claude/workflows/overnight_tests.mjs",
                     ".claude/workflows/fixtures/2026-10-20-tickets.json"):
            with self.subTest(path=path):
                self.assertEqual(0, self.classify("workflows", [path]))
                self.assertEqual(1, self.classify("build", [path]))
                self.assertEqual(1, self.classify("terraform", [path]))

    def test_neighbours_of_the_workflows_folder_do_not_trigger_it(self):
        for path in (".claude/settings.json", ".claude/skills/wiz/SKILL.md", ".github/workflows/ci.yml",
                     "docs/.claude/workflows/x.js", "tools/workflow_parse_tests.py"):
            with self.subTest(path=path):
                self.assertEqual(1, self.classify("workflows", [path]))

    def test_an_early_match_survives_a_path_list_larger_than_the_pipe_buffer(self):
        trailing = [f"docs/{i:05d}-{'a' * 100}.md" for i in range(3000)]
        for half, first in (("build", "Directory.Build.props"),
                            ("terraform", "infra/main.tf"),
                            ("workflows", ".claude/workflows/overnight.js"),
                            ("scripts", "tools/land.sh")):
            with self.subTest(half=half):
                self.assertEqual(0, self.classify(half, [first, *trailing]))


class WorkflowDecisionTests(unittest.TestCase):
    def decide(self, paths, *, event="push", missing_base=False):
        """Which expensive jobs run: the decision step's outputs, less the base it resolved, the
        workflow companions' answer, which WorkflowCompanionDecisionTests reads, and the bash 3.2
        job's, which ScriptsJobTests does."""
        outputs = self.outputs(paths, event=event, missing_base=missing_base)
        outputs.pop("base")
        outputs.pop("workflows")
        outputs.pop("scripts")
        return outputs

    def outputs(self, paths, *, event="push", missing_base=False, moved=None):
        result, written = self.run_step(paths, event=event, missing_base=missing_base, moved=moved)
        self.assertEqual(0, result.returncode, result.stderr)
        return dict(line.split("=", 1) for line in written.splitlines())

    def run_step(self, paths, *, event="push", missing_base=False, moved=None, failing=None, status=2,
                 drains=True):
        """The step's run and what it wrote to GITHUB_OUTPUT. `failing` names the search that exits
        `status`: a half, or "deciding" for the one over the deciding files. The real classifier runs,
        and it is its grep, or its awk, that fails. `moved` is a file's old path and its new one."""
        # Execute the workflow's real run block, rather than a second copy of its decision logic.
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        step = workflow.split("        id: touches\n", 1)[1].split("\n      - name:", 1)[0]
        script = textwrap.dedent(step.split("        run: |\n", 1)[1])
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)

            def git(*args):
                return subprocess.run(
                    ["git", "-c", "core.hooksPath=/dev/null", "-c", "maintenance.auto=false",
                     "-c", "user.name=CI decision test", "-c", "user.email=test@example.test", *args],
                    cwd=root, check=True, text=True, capture_output=True,
                ).stdout.strip()

            classifier = root / ".github/touches.sh"
            classifier.parent.mkdir()
            classifier.write_bytes((ROOT / ".github/touches.sh").read_bytes())
            classifier.chmod(0o755)
            search_path = os.environ["PATH"]
            if failing:
                # The classifier says which half it is asked for, so the double can tell the searches apart.
                real = classifier.rename(root / ".github/touches-real.sh")
                classifier.write_text(f'#!/bin/bash\nHALF="$1" exec "{real}" "$@"\n')
                classifier.chmod(0o755)
                doubles = root / "bin"
                doubles.mkdir()
                for tool in ("grep", "awk"):
                    double = doubles / tool
                    double.write_text(
                        f'#!/bin/bash\nif [ "${{HALF:-deciding}}" = "{failing}" ]; then\n'
                        f'  {"cat > /dev/null" if drains else ":"}\n  exit {status}\nfi\n'
                        f'exec "{shutil.which(tool)}" "$@"\n')
                    double.chmod(0o755)
                search_path = f"{doubles}{os.pathsep}{search_path}"
            if moved:
                # With content, or git has nothing to call the two paths one file by.
                (root / moved[0]).parent.mkdir(parents=True, exist_ok=True)
                (root / moved[0]).write_text("".join(f"line {i}\n" for i in range(50)))
            git("init", "-q", "-b", "main")
            git("add", ".")
            git("commit", "-qm", "baseline")
            base = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", base)
            for path in paths:
                target = root / path
                target.parent.mkdir(parents=True, exist_ok=True)
                # Keep the real classifier executable when it is itself the changed input.
                with target.open("a") as output:
                    output.write("\n")
            if moved:
                (root / moved[1]).parent.mkdir(parents=True, exist_ok=True)
                git("mv", *moved)
            git("add", ".")
            git("commit", "-qm", "changed input")
            output = root / "job-outputs"
            result = subprocess.run(
                ["bash", "-c", script], cwd=root, text=True, capture_output=True, timeout=30,
                env={**os.environ, "PATH": search_path, "EVENT": event, "BASE_REF": "main",
                     "BEFORE": "0" * 40 if missing_base else base, "GITHUB_OUTPUT": str(output)},
            )
            return result, output.read_text() if output.exists() else ""

    def test_a_documentation_pull_request_skips_both_expensive_jobs(self):
        self.assertEqual({"build": "false", "terraform": "false"},
                         self.decide(["docs/note.md"], event="pull_request"))

    def test_analyzer_configuration_alone_runs_build_and_tests(self):
        for path in (".editorconfig", ".globalconfig"):
            with self.subTest(path=path):
                self.assertEqual({"build": "true", "terraform": "false"},
                                 self.decide([path], event="pull_request"))

    def test_a_schema_only_push_runs_build_and_terraform(self):
        # The bootstrap suite reads the registry schema with file() (#1664).
        self.assertEqual({"build": "true", "terraform": "true"},
                         self.decide(["contracts/registry.schema.json"]))

    def test_a_contract_only_pull_request_runs_terraform(self):
        # The cell suite holds the task role's actions to contracts/runtime-contract.md -> Identity, so
        # removing a row there alone must run terraform test (#1664).
        self.assertEqual({"build": "true", "terraform": "true"},
                         self.decide(["contracts/runtime-contract.md"], event="pull_request"))

    def test_raising_the_floor_runs_the_terraform_job(self):
        self.assertEqual({"build": "false", "terraform": "true"},
                         self.decide([".terraform-version"], event="pull_request"))

    def test_a_change_in_both_halves_runs_both_jobs(self):
        self.assertEqual({"build": "true", "terraform": "true"},
                         self.decide(["src/Example.cs", "infra/main.tf"]))

    def test_a_change_to_the_image_check_runs_both_jobs(self):
        # Only the build job runs tools/image-check.sh, so no half's paths can vouch for it (#210).
        self.assertEqual({"build": "true", "terraform": "true"},
                         self.decide(["tools/image-check.sh"], event="pull_request"))

    def test_a_change_to_the_image_scan_runs_both_jobs(self):
        # Only the build job runs the scan, so an accepted finding, a policy change or the script
        # itself must run it (#785); a near name must not.
        for path in ("tools/image-scan.sh", "tools/image_scan.py", ".github/image-scan-accepted.json"):
            with self.subTest(path=path):
                self.assertEqual({"build": "true", "terraform": "true"},
                                 self.decide([path], event="pull_request"))
        for path in ("tools/image_scan_tests.py", "docs/image-scan-accepted.json"):
            with self.subTest(path=path):
                self.assertEqual({"build": "false", "terraform": "false"},
                                 self.decide([path], event="pull_request"))

    def test_a_change_to_the_restore_floor_companion_alone_runs_the_build_job(self):
        self.assertEqual({"build": "true", "terraform": "false"},
                         self.decide(["tools/restore_floor_tests.py"], event="pull_request"))

    def test_an_unresolvable_base_runs_both_jobs(self):
        self.assertEqual({"build": "true", "terraform": "true"},
                         self.decide(["docs/note.md"], missing_base=True))

    def test_large_source_diffs_run_build_and_tests(self):
        trailing = [f"docs/{i:05d}-{'a' * 100}.md" for i in range(3000)]
        self.assertEqual({"build": "true", "terraform": "false"},
                         self.decide(["Directory.Build.props", *trailing]))

    # Each search, and the words the step's error names it by.
    SEARCHES = {"deciding": "the files that decide which jobs run", "build": "the build half",
                "terraform": "the terraform half", "workflows": "the workflows half",
                "scripts": "the scripts half"}

    def assert_not_decided(self, failing, **kwargs):
        result, written = self.run_step(failing=failing, **kwargs)
        self.assertNotEqual(0, result.returncode, f"the step passed, and wrote {written!r}")
        self.assertIn(f"::error::could not search the changed files for {self.SEARCHES[failing]},", result.stdout)
        self.assertEqual("", written, "the step wrote an answer")

    def test_a_search_that_does_not_complete_fails_the_step(self):
        # Read as a no, it skipped a job the change had earned and the run stayed green (#2069).
        for failing in self.SEARCHES:
            with self.subTest(failing=failing):
                self.assert_not_decided(failing, paths=["docs/note.md"])

    def test_no_match_on_a_list_that_was_not_read_whole_fails_the_step(self):
        # The list is larger than the pipe's buffer, so a search that stops reading it kills the printf.
        paths = [f"docs/{i:05d}-{'a' * 100}.md" for i in range(3000)]
        for failing in self.SEARCHES:
            with self.subTest(failing=failing):
                self.assert_not_decided(failing, paths=paths, status=1, drains=False)

    def test_the_base_it_resolved_is_an_output_for_the_steering_check(self):
        # The steering check's authority rule judges the commits from this base to HEAD (#102), so
        # the step names the base it diffed against, and nothing when it had none to diff against.
        self.assertEqual("origin/main", self.outputs(["docs/note.md"], event="pull_request")["base"])
        self.assertRegex(self.outputs(["docs/note.md"])["base"], r"^[0-9a-f]{40}$")
        self.assertEqual("", self.outputs(["docs/note.md"], missing_base=True)["base"])

    def test_the_workflows_overrides_survive_large_diffs(self):
        trailing = [f"z-docs/{i:05d}-{'a' * 100}.md" for i in range(3000)]
        for path in (".github/workflows/ci.yml", ".github/touches.sh", "tools/smoke.sh"):
            with self.subTest(path=path):
                self.assertEqual({"build": "true", "terraform": "true"},
                                 self.decide([path, *trailing]))


class WorkflowCompanionDecisionTests(unittest.TestCase):
    """#276: the Documents job's step that runs the workflow scripts' test companions runs when a
    file under .claude/workflows/ changed, and whenever every job runs; otherwise it is skipped."""

    # The same run of the decision step's real block, without inheriting its cases.
    outputs = WorkflowDecisionTests.outputs
    run_step = WorkflowDecisionTests.run_step

    def workflows(self, paths, **kwargs):
        return self.outputs(paths, **kwargs)["workflows"]

    def test_a_workflow_change_runs_the_companions(self):
        for path in (".claude/workflows/overnight.js", ".claude/workflows/fixtures/tickets.json"):
            with self.subTest(path=path):
                self.assertEqual("true", self.workflows([path], event="pull_request"))

    def test_a_change_elsewhere_skips_them(self):
        for path in ("docs/note.md", "src/Example.cs", "infra/main.tf", ".claude/settings.json"):
            with self.subTest(path=path):
                self.assertEqual("false", self.workflows([path], event="pull_request"))

    def test_they_run_whenever_every_job_runs(self):
        self.assertEqual("true", self.workflows(["docs/note.md"], missing_base=True))
        for path in (".github/workflows/ci.yml", ".github/touches.sh"):
            with self.subTest(path=path):
                self.assertEqual("true", self.workflows([path]))


def workflow_jobs():
    """Each job of ci.yml by its id: its text above its steps, and its steps' texts in order."""
    body = (ROOT / ".github/workflows/ci.yml").read_text().split("\njobs:\n", 1)[1]
    parts = re.split(r"^  ([a-z0-9-]+):\n", body, flags=re.M)
    jobs = {}
    for name, text in zip(parts[1::2], parts[2::2]):
        head, steps = text.split("    steps:\n", 1)
        jobs[name] = (head, re.split(r"^      - ", steps, flags=re.M)[1:])
    return jobs


def steps_running(steps, command):
    """The places in `steps` of those that run `command` on a line of its own, comments left out."""
    line = re.compile(rf"^ +(?:run: )?{re.escape(command)}$", re.M)
    return [place for place, step in enumerate(steps) if line.search(step)]


class CompanionStepTests(unittest.TestCase):
    """#2106: the test companions no workflow ran, each with a step in the job that can run it. The
    lists are the ticket's: which job runs one is a decision, not something the tree could say."""

    DOCUMENTS = (
        ".github/outside_issues_tests.py", "tools/landing_subjects_tests.py", "tools/remap_rebuild_tests.py",
        "tools/scratch_sweep_tests.py", "tools/sweep_worktrees_tests.py", "tools/smoke_tests.py",
        "tools/bench/e2e_evidence_tests.py", "tools/bench/startup_tests.py", "tools/bench/fargate_tests.py",
        "tools/scripts/drill_tests.py", "tools/scripts/logs_tests.py",
        "tools/scripts/poc/platform_tfvars_tests.py")
    # Whether the companion reads SCRIPT_TESTS_REQUIRE_BASH: tools/sweep_worktrees.py is Python.
    BASH_3_2 = {"tools/sweep_worktrees_tests.py": False, "tools/scripts/logs_tests.py": True,
                "tools/scripts/poc/platform_tfvars_tests.py": True}
    LEFT_OUT = ("tools/scripts/cell_doubles_tests.py", "tools/image_check_tests.py")

    def the_step(self, job, companion):
        """The companion's one step in the job, as its place and text, which nothing may skip."""
        steps = workflow_jobs()[job][1]
        found = steps_running(steps, f"python3 -I {companion}")
        self.assertEqual(1, len(found), f"{job} does not run {companion} once")
        self.assertNotRegex(steps[found[0]], r"(?m)^        (if|continue-on-error):")
        return found[0], steps[found[0]]

    def test_the_documents_job_runs_each(self):
        for companion in self.DOCUMENTS:
            with self.subTest(companion=companion):
                self.the_step("documents", companion)

    def test_the_bash_3_2_job_runs_three_and_holds_the_shell_where_the_companion_can(self):
        for companion, guarded in self.BASH_3_2.items():
            with self.subTest(companion=companion):
                step = self.the_step("scripts-bash-3-2", companion)[1]
                self.assertEqual(guarded, '\n          SCRIPT_TESTS_REQUIRE_BASH: "3.2"\n' in step)

    def test_the_restore_runs_once_nothing_after_it_reads_the_builds_output(self):
        # Its restore rewrites what the --no-build steps read: the tests, and the smoke test's publish.
        place = self.the_step("build-and-test", "tools/restore_floor_tests.py")[0]
        steps = workflow_jobs()["build-and-test"][1]
        unbuilt = [i for i, step in enumerate(steps)
                   if re.search(r"^ +run: (dotnet test .*--no-build|tools/smoke\.sh )", step, re.M)]
        self.assertEqual(2, len(unbuilt), "build-and-test has no one test step and one smoke step")
        self.assertGreater(place, max(unbuilt))

    def test_the_two_left_out_run_nowhere_and_ci_says_why(self):
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        comments = "\n".join(re.findall(r"^ *# (.*)$", workflow, re.M))
        for companion in self.LEFT_OUT:
            with self.subTest(companion=companion):
                self.assertTrue((ROOT / companion).is_file())
                for job, (_, steps) in workflow_jobs().items():
                    self.assertEqual([], steps_running(steps, f"python3 -I {companion}"), job)
                self.assertRegex(comments, rf"(?m)^- {re.escape(companion)}: \S")


class ScriptsJobTests(unittest.TestCase):
    """#2105: the bash 3.2 job is skipped when every changed path is on a list its suites do not read.
    The lists are the ticket's, from a reading of the suites; anything on neither runs the job."""

    outputs = WorkflowDecisionTests.outputs
    run_step = WorkflowDecisionTests.run_step
    classify = ClassifierTests.classify

    # A path for each entry of the skip list, one of them deeper where the entry is a folder.
    SKIPPED = (
        "tests/Spactl.Tests/ATests.cs", "tests/e2e/Stack/A.cs", "fixtures/TestIdp/Program.cs",
        "fixtures/Fixtures.Tests/ATests.cs", "docs/adr/0001-a.md", "docs/runbooks/deploy.md",
        "docs/runbooks/poc/proof-cell.md", ".claude/skills/wiz/SKILL.md", "docs/agents/review.md",
        ".claude/workflows/overnight_tests.mjs", ".claude/workflows/gate-evidence.js",
        ".claude/workflows/implement-ticket.js", ".claude/workflows/morning.js",
        ".claude/workflows/pins-sweep.js", ".claude/workflows/retro.js",
        ".claude/workflows/review-queue.js", ".claude/workflows/truth-audit.js",
        "GLOSSARY.md", "CODING_STANDARDS.md", "AGENTS.md", "CLAUDE.md")
    # A path for each entry of the never list, and for a kind of file, one inside a skipped folder.
    NEVER = (
        "tools/land.sh", "tools/bench/README.md", ".github/steering.py", ".githooks/pre-push",
        "contracts/README.md", "src/Gateway/Program.cs", "infra/envs/poc/cell.env",
        "fixtures/apps/app1.json", "fixtures/spa/index.html", "fixtures/MockApi/Program.cs",
        "docs/runbooks/a.sh", "tests/Spactl.Tests/Spactl.Tests.csproj",
        "fixtures/TestIdp/TestIdp.csproj", ".gitignore", "tests/.gitignore", "tests/e2e/Dockerfile",
        ".claude/settings.json", ".claude/workflows/overnight.js",
        ".claude/workflows/fixtures/closing-references.json", "README.md", "OWNERSHIP.md",
        "docs/roadmap.md", "docs/dependencies.md", "Brewfile", "docs/plan/04-tests.md", "docs/agents/tracker-policy.md",
        "Directory.Build.props", "Directory.Packages.props", "SpaPlatform.slnx", "global.json",
        "nuget.config", ".globalconfig", ".editorconfig", ".dockerignore", ".gitattributes",
        ".terraform-version")
    # Near names, each one thing away from an entry of the skip list.
    NEIGHBOURS = (
        "tests/e2e/README.md", "tests/A.cs.orig", "docs/A.cs", "fixtures/A.cs", "docs/note.md",
        "docs/adr/a.json", "docs/runbooks/.gitkeep", ".claude/skills/wiz/a.py",
        ".claude/workflows/fixtures/a_tests.mjs", ".claude/workflows/follow_up_body.mjs",
        ".claude/workflows/new.js", "docs/GLOSSARY.md", "x/docs/adr/0001-a.md", "GLOSSARY_md")

    def test_a_change_made_only_of_skipped_paths_skips_the_job(self):
        for path in self.SKIPPED:
            with self.subTest(path=path):
                self.assertEqual(1, self.classify("scripts", [path]))
        self.assertEqual("false", self.outputs(self.SKIPPED, event="pull_request")["scripts"])

    def test_one_other_path_among_skipped_ones_runs_the_job(self):
        for path in ("src/Gateway/Program.cs", "a-new-folder/note.md"):
            with self.subTest(path=path):
                self.assertEqual("true", self.outputs([*self.SKIPPED, path])["scripts"])
        self.assertEqual(0, self.classify("scripts", ["a-new-folder/note.md"]))

    def test_every_path_a_suite_reads_and_every_near_name_runs_the_job(self):
        for path in (*self.NEVER, *self.NEIGHBOURS):
            with self.subTest(path=path):
                self.assertEqual(0, self.classify("scripts", [path]))

    def test_every_tracked_shell_script_runs_the_job(self):
        # The job parses each of them under bash 3.2, so the list is read from the check that does.
        spec = importlib.util.spec_from_file_location("shell_parse", ROOT / ".github/shell-parse.py")
        shell_parse = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(shell_parse)
        scripts = shell_parse.shell_scripts(str(ROOT))
        self.assertIn(".githooks/pre-push", scripts)
        for path in scripts:
            with self.subTest(path=path):
                self.assertEqual(0, self.classify("scripts", [path]))

    def test_an_empty_list_runs_the_job(self):
        # The callers' printf makes an empty list one blank line; a list of no bytes is the other form.
        for given in ("", "\n"):
            with self.subTest(given=given):
                self.assertEqual(0, subprocess.run([str(ROOT / ".github/touches.sh"), "scripts"],
                                                   input=given, text=True).returncode)

    def test_a_file_moved_out_of_a_read_folder_runs_the_job(self):
        # Without --no-renames git lists a moved file by its new path alone.
        moved = ("tools/note.md", "docs/runbooks/note.md")
        self.assertEqual("true", self.outputs([], moved=moved, event="pull_request")["scripts"])

    def test_no_base_and_a_changed_decision_run_the_job(self):
        self.assertEqual("true", self.outputs(["GLOSSARY.md"], missing_base=True)["scripts"])
        for path in (".github/workflows/ci.yml", ".github/touches.sh"):
            with self.subTest(path=path):
                self.assertEqual("true", self.outputs([path])["scripts"])

    def test_the_job_waits_for_the_answer_and_only_a_no_skips_it(self):
        jobs = workflow_jobs()
        keys = re.findall(r"^    ((?:needs|if): .*)$", jobs["scripts-bash-3-2"][0], re.M)
        self.assertEqual(["needs: documents",
                          "if: ${{ !cancelled() && needs.documents.outputs.scripts != 'false' }}"], keys)
        # An output the job does not declare reads as empty, which would run the job on every change.
        self.assertIn("\n      scripts: ${{ steps.touches.outputs.scripts }}\n", jobs["documents"][0])


class ConcurrencyTests(unittest.TestCase):
    """#1991: each push to main runs to its end, because the decision step above compares only the
    push's own files, so the next run can skip what a cancelled one never built. A newer push to a
    pull request still cancels that pull request's earlier run.

    The settings are read from the workflow and evaluated for two runs, under GitHub's rule: a group
    holds one run in progress and, by default, one pending, and a newer run replaces the pending one
    even where cancel-in-progress is false. So only runs in different groups leave each other alone.
    https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency"""

    def settings(self):
        workflow = (ROOT / ".github/workflows/ci.yml").read_text()
        # One block, the workflow's: a job's own would be a second rule this test does not judge.
        blocks = re.findall(r"^( *)concurrency:(.*)\n((?:\1 +.*\n)*)", workflow, re.M)
        self.assertEqual(1, len(blocks), "ci.yml holds exactly one concurrency block")
        indent, inline, body = blocks[0]
        self.assertEqual(("", ""), (indent, inline), "the block is the workflow's, one key a line")
        settings = dict(line.strip().split(": ", 1) for line in body.splitlines()
                        if not line.strip().startswith("#"))
        self.assertEqual({"group", "cancel-in-progress"}, set(settings))
        return settings

    def evaluate(self, expression, github):
        """The part of GitHub's expression language the settings use; anything else fails."""
        def operand(text):
            text = text.strip()
            if literal := re.fullmatch(r"'([^']*)'", text):
                return literal.group(1)
            name = re.fullmatch(r"github\.(\w+)", text)
            self.assertIsNotNone(name, f"this test cannot evaluate {text!r}")
            return github[name.group(1)]

        def comparison(text):
            left, *right = text.split("==")
            self.assertLessEqual(len(right), 1, f"this test cannot evaluate {text!r}")
            # GitHub ignores case when it compares strings.
            return operand(left).lower() == operand(right[0]).lower() if right else operand(left)

        # && binds tighter than ||, and each returns an operand, as Python's `and` and `or` do.
        value = ""
        for alternative in expression.split("||"):
            value = True
            for term in alternative.split("&&"):
                value = value and comparison(term)
            if value:
                break
        return value

    def render(self, setting, github):
        def text(match):
            value = self.evaluate(match.group(1), github)
            return str(value).lower() if isinstance(value, bool) else value
        return re.sub(r"\$\{\{(.*?)\}\}", text, setting)

    def fate(self, earlier, newer):
        """What the newer run does to the earlier: cancels it, at most replaces it, or nothing."""
        settings = self.settings()
        # A group's name is case-insensitive.
        groups = [self.render(settings["group"], run).lower() for run in (earlier, newer)]
        if groups[0] != groups[1]:
            return "leaves it alone"
        cancel = self.render(settings["cancel-in-progress"], newer)
        self.assertIn(cancel, ("true", "false"))
        return "cancels it" if cancel == "true" else "replaces it while it is pending"

    @staticmethod
    def push(run_id):
        # The same commit both times, so a group told apart by the commit alone is not enough.
        return {"event_name": "push", "ref": "refs/heads/main", "ref_name": "main", "head_ref": "",
                "sha": "a" * 40, "workflow": "CI", "run_id": run_id}

    @staticmethod
    def pull_request(number, run_id):
        # The same branch name on every pull request, as two forks can have.
        return {"event_name": "pull_request", "ref": f"refs/pull/{number}/merge",
                "ref_name": f"{number}/merge", "head_ref": "fix", "sha": run_id * 40,
                "workflow": "CI", "run_id": run_id}

    def test_two_pushes_to_main_neither_cancel_nor_replace_each_other(self):
        self.assertEqual("leaves it alone", self.fate(self.push("1"), self.push("2")))

    def test_a_newer_run_of_one_pull_request_cancels_the_older(self):
        self.assertEqual("cancels it",
                         self.fate(self.pull_request(7, "1"), self.pull_request(7, "2")))

    def test_two_pull_requests_leave_each_other_alone(self):
        self.assertEqual("leaves it alone",
                         self.fate(self.pull_request(7, "1"), self.pull_request(8, "2")))

    def test_a_push_to_main_and_a_pull_request_leave_each_other_alone(self):
        self.assertEqual("leaves it alone", self.fate(self.push("1"), self.pull_request(7, "2")))
        self.assertEqual("leaves it alone", self.fate(self.pull_request(7, "1"), self.push("2")))


if __name__ == "__main__":
    unittest.main()
