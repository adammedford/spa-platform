#!/usr/bin/env python3
"""tools/schema_version_monotonicity.py against synthetic git repositories (#1769). Owner: integrator.

Each case builds a throwaway repository whose commits hold a contracts/registry.schema.json and
whose tags are gates, runs the check there as CI does, and reads its exit code and its lines. Every
commit and tag carries a date of its own, because "the latest gate tag" is read from the tag's date.
The last class reads .github/workflows/ci.yml, since the rule holds only where it runs.

Checkout inputs: .github/workflows/ci.yml

Run: python3 -I tools/schema_version_monotonicity_tests.py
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
CHECK = ROOT / "tools" / "schema_version_monotonicity.py"
SCHEMA = "contracts/registry.schema.json"


class Repository(unittest.TestCase):

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = pathlib.Path(tmp.name).resolve()
        self.clock = 1_700_000_000
        self.env = {"PATH": os.environ["PATH"], "HOME": str(self.dir), "LC_ALL": "C",
                    "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
                    "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
                    "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}
        self.git("init", "-q", "-b", "main")

    def git(self, *args: str) -> str:
        self.clock += 60
        dated = {**self.env, "GIT_AUTHOR_DATE": f"{self.clock} +0000", "GIT_COMMITTER_DATE": f"{self.clock} +0000"}
        return subprocess.run(["git", *args], cwd=self.dir, env=dated, check=True, capture_output=True,
                              text=True).stdout.strip()

    def commit(self, schema_version: object) -> str:
        """Commits a schema whose schemaVersion is that subschema, or the text given in its place."""
        text = schema_version if isinstance(schema_version, str) else json.dumps(
            {"type": "object", "properties": {"schemaVersion": schema_version}})
        (self.dir / SCHEMA).parent.mkdir(exist_ok=True)
        (self.dir / SCHEMA).write_text(text)
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", "schema")
        return self.git("rev-parse", "HEAD")

    def tag(self, name: str) -> None:
        self.git("tag", "-a", name, "-m", name)

    def check(self, *args: str) -> tuple[int, str]:
        done = subprocess.run([sys.executable, "-I", str(CHECK), *args], cwd=self.dir, env=self.env,
                              capture_output=True, text=True, check=False)
        return done.returncode, done.stdout + done.stderr

    def assert_check(self, code: int, *expected: str, args: tuple[str, ...] = ()) -> None:
        actual, output = self.check(*args)
        self.assertEqual(code, actual, output)
        for text in expected:
            self.assertIn(text, output)


class WhatEarlierRevisionsAccepted(Repository):

    def test_a_widened_set_passes_and_const_and_enum_both_read(self):
        base = self.commit({"const": 1})
        self.tag("g1-one")
        self.commit({"enum": [1, 2]})
        self.assert_check(0, "accepts 1, 2", "g1-one", args=("--base", base))

    def test_an_unchanged_set_passes_as_a_const(self):
        base = self.commit({"const": 1})
        self.tag("g1-one")
        self.assert_check(0, args=("--base", base))

    def test_a_value_the_base_accepted_is_kept(self):
        # The gate is older than the widening, so only the base says 2 was accepted.
        self.commit({"const": 1})
        self.tag("g1-one")
        base = self.commit({"enum": [1, 2]})
        self.commit({"const": 1})
        self.assert_check(1, f"drops 2, which the base {base} accepts", args=("--base", base))

    def test_a_value_the_latest_gate_accepted_is_kept(self):
        # The base has already dropped it, so only the gate says so; and with no base it still does.
        self.commit({"enum": [1, 2]})
        self.tag("g1-one")
        base = self.commit({"const": 1})
        for args in (("--base", base), ("--base", ""), ()):
            with self.subTest(args=args):
                self.assert_check(1, "drops 2, which the gate tag g1-one accepts", args=args)

    def test_the_latest_gate_is_the_last_tagged_of_the_annotated_merged_ones(self):
        self.commit({"const": 1})
        # G9 was tagged before G7, as this repository's ladder has them: a gate's number is no order.
        self.tag("g9-first")
        self.commit({"enum": [1, 2]})
        self.tag("g7-second")
        # Neither of these is a merged gate's record: another name, and a gate tagged on a branch
        # this one has not merged.
        self.commit({"enum": [1, 2, 3]})
        self.tag("archive-g8")
        self.git("checkout", "-q", "-b", "elsewhere")
        self.commit({"enum": [1, 2, 3, 4]})
        self.tag("g8-elsewhere")
        self.git("checkout", "-q", "main")
        self.commit({"enum": [1, 2]})
        self.assert_check(0, "the gate tag g7-second")
        self.commit({"const": 1})
        self.assert_check(1, "drops 2, which the gate tag g7-second accepts")


class WhatHeadAccepts(Repository):

    def test_a_set_that_is_empty_or_not_contiguous_from_1_fails(self):
        self.commit({"const": 1})
        self.tag("g1-one")
        for accepted, message in (({"enum": []}, "accepts no schemaVersion"),
                                  ({"enum": [1, 3]}, "accepts 1, 3, which misses 2"),
                                  ({"enum": [0, 1]}, "accepts 0, 1, and 0 is below 1"),
                                  ({"const": 2}, "accepts 2, which misses 1")):
            with self.subTest(accepted=accepted):
                self.commit(accepted)
                self.assert_check(1, message)

    def test_the_committed_schema_is_judged_and_not_the_working_copy(self):
        self.commit({"enum": [1, 2]})
        self.tag("g1-one")
        self.commit({"const": 1})
        (self.dir / SCHEMA).write_text(json.dumps({"properties": {"schemaVersion": {"enum": [1, 2]}}}))
        self.assert_check(1, "drops 2")


class WhatCannotBeJudged(Repository):
    """Exit 2, never a pass (CODING_STANDARDS.md, "A check fails closed")."""

    def test_a_schema_that_names_no_set_of_integers(self):
        self.commit({"const": 1})
        self.tag("g1-one")
        for schema in ({"type": "integer"}, {"enum": [1, "2"]}, {"enum": [True]}, {"enum": 1}, "{", "[]"):
            with self.subTest(schema=schema):
                self.commit(schema)
                self.assert_check(2, "not judged")

    def test_a_revision_that_is_not_there_or_holds_no_schema(self):
        self.git("commit", "-q", "--allow-empty", "-m", "before the schema")
        before = self.git("rev-parse", "HEAD")
        self.commit({"const": 1})
        self.tag("g1-one")
        self.assert_check(2, "not judged", "no-such-revision", args=("--base", "no-such-revision"))
        self.assert_check(2, "not judged", before, args=("--base", before))

    def test_a_history_with_no_gate_tag(self):
        # What a checkout without the tags looks like, which CI's default one is. A lightweight tag
        # records no gate: a gate's exit test and evidence are in its annotated tag's message.
        base = self.commit({"const": 1})
        self.git("tag", "g1-lightweight")
        self.assert_check(2, "not judged", "no annotated gate tag", args=("--base", base))


class CiRunsTheCheck(unittest.TestCase):

    def test_the_documents_job_runs_it_against_the_base_on_the_whole_history(self):
        body = (ROOT / ".github" / "workflows" / "ci.yml").read_text().split("\njobs:\n", 1)[1]
        parts = re.split(r"^  ([a-z0-9-]+):\n", body, flags=re.M)
        steps = re.split(r"^      - ", dict(zip(parts[1::2], parts[2::2]))["documents"], flags=re.M)[1:]
        runs = [step for step in steps if re.search(
            r'(?m)^ +(?:run: )?python3 -I tools/schema_version_monotonicity\.py --base "\$BASE"$', step)]
        self.assertEqual(1, len(runs), "the Documents job does not run the check once")
        self.assertIn("\n          BASE: ${{ steps.touches.outputs.base }}\n", runs[0])
        self.assertNotRegex(runs[0], r"(?m)^        (if|continue-on-error):")
        checkouts = [step for step in steps if step.startswith("uses: actions/checkout@")]
        self.assertEqual(1, len(checkouts))
        self.assertRegex(checkouts[0], r"(?m)^          fetch-depth: 0$")


if __name__ == "__main__":
    unittest.main()
