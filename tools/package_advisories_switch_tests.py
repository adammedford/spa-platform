#!/usr/bin/env python3
"""The package-advisory switch, as MSBuild evaluates it in every project (#1752). Owner: integrator.

Directory.Build.props decides what a package advisory does to a build (#1673): a low or moderate
one (NU1901, NU1902) warns everywhere, and a high or critical one (NU1903, NU1904) fails where
SpaPackageAdvisoriesFail is true, by default where GITHUB_ACTIONS is true, which is CI, and warns
elsewhere; the CodeQL builds pass -p:SpaPackageAdvisoriesFail=false. Until #1752 nothing evaluated
that switch: a commit that defaulted the property to false passed every companion, tools/check.sh
and CI while no high advisory was open, and CI then passed a build that resolved one.

Each case asks MSBuild what every project in SpaPlatform.slnx evaluates, with `dotnet msbuild
<project> -p:Configuration=Release -getProperty:...` (Release is the configuration ci.yml's Build
step builds), in an environment the case sets: GITHUB_ACTIONS true, as on CI; absent, as on a
workstation or in an agent's check; and true with -p:SpaPackageAdvisoriesFail=false, as the CodeQL
builds run. Every variable that names a property the verdict reads is removed from the inherited
environment first, because CI sets GITHUB_ACTIONS and a workstation does not. An evaluation needs
the SDK, not a restore, the network or the advisory feed, so the cases are the same on every day;
CI runs this companion in its Build and test job, which has the SDK, before that job's build.

**What a code does** is read from the evaluated properties by NuGet's rule, `verdict()` below:
NoWarn silences a code; otherwise it is an error when WarningsAsErrors names it, or when
TreatWarningsAsErrors is true and WarningsNotAsErrors does not name it; otherwise it warns. NuGet
documents the four properties it honours (https://learn.microsoft.com/en-us/nuget/reference/errors-and-warnings,
the configuration properties table) but not which wins when WarningsAsErrors and WarningsNotAsErrors
both name a code, so #1752 measured that rule with a real restore of a package with a high advisory (Newtonsoft.Json 12.0.1,
GHSA-5crp-9r3c-p9vr) under a copy of the props, and TheRuleIsWhatARestoreDid holds the rule to
those measurements. One of them answers the ticket's first premise: with the condition dropped
from the `!= 'true'` group, CI's restore still failed, because WarningsAsErrors wins over
WarningsNotAsErrors, so that edit alone lets nothing through; defaulting the property to false did.

CiRunsThisCompanion holds ci.yml to running it there.

Checkout inputs: Directory.Build.props SpaPlatform.slnx global.json *.csproj *.props *.targets .github/workflows/ci.yml

Run: python3 -I tools/package_advisories_switch_tests.py
"""

from __future__ import annotations

import concurrent.futures
import json
import os
import pathlib
import re
import subprocess
import unittest
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOLUTION = ROOT / "SpaPlatform.slnx"

LOW = ("NU1901", "NU1902")
HIGH = ("NU1903", "NU1904")
# The audit's own failures (no vulnerability data) are errors everywhere, as the props say.
UNAUDITED = ("NU1900", "NU1905")

PROPERTIES = ("TreatWarningsAsErrors", "WarningsAsErrors", "WarningsNotAsErrors", "NoWarn",
              "NuGetAudit", "NuGetAuditMode", "NuGetAuditLevel", "SpaPackageAdvisoriesFail")

# An environment variable is an MSBuild property of the same name, matched without regard to case.
CLEARED = {name.upper() for name in PROPERTIES} | {"GITHUB_ACTIONS", "CONFIGURATION"}

# The three places a build runs, as (name, GITHUB_ACTIONS, extra arguments).
CI = ("CI", "true", ())
LOCAL = ("local", None, ())
CODEQL = ("CodeQL", "true", ("-p:SpaPackageAdvisoriesFail=false",))


def codes(value: str) -> set[str]:
    return {part.strip().upper() for part in value.split(";") if part.strip()}


def truthy(value: str) -> bool:
    return value.strip().lower() == "true"


def verdict(props: dict[str, str], code: str) -> str:
    """What NuGet does with a warning `code` under these evaluated properties."""
    if code in codes(props.get("NoWarn", "")):
        return "silent"
    if code in codes(props.get("WarningsAsErrors", "")):
        return "error"
    if truthy(props.get("TreatWarningsAsErrors", "")) and code not in codes(props.get("WarningsNotAsErrors", "")):
        return "error"
    return "warning"


def projects() -> list[str]:
    tree = ET.parse(SOLUTION)
    found = [element.get("Path") for element in tree.iter()
             if element.tag.rsplit("}", 1)[-1] == "Project" and element.get("Path")]
    if not found:
        raise AssertionError(f"{SOLUTION} lists no projects")
    return found


def evaluate(project: str, github_actions: str | None, extra: tuple[str, ...]) -> dict[str, str]:
    env = {key: value for key, value in os.environ.items() if key.upper() not in CLEARED}
    env.update({"DOTNET_CLI_TELEMETRY_OPTOUT": "1", "DOTNET_NOLOGO": "1", "MSBUILDDISABLENODEREUSE": "1",
                "DOTNET_CLI_UI_LANGUAGE": "en"})
    if github_actions is not None:
        env["GITHUB_ACTIONS"] = github_actions
    command = ["dotnet", "msbuild", str(ROOT / project), "-nodeReuse:false", "-p:Configuration=Release",
               *extra, *(f"-getProperty:{name}" for name in PROPERTIES)]
    try:
        result = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, text=True, timeout=300,
                                check=False)
    except FileNotFoundError as error:
        raise AssertionError(f"no dotnet to evaluate {project}: {error}") from error
    if result.returncode != 0:
        raise AssertionError(f"{' '.join(command)} exited {result.returncode}:\n{result.stdout}{result.stderr}")
    try:
        properties = json.loads(result.stdout)["Properties"]
    except (ValueError, KeyError, TypeError) as error:
        raise AssertionError(f"{project} printed no property listing: {result.stdout!r}") from error
    missing = [name for name in PROPERTIES if not isinstance(properties.get(name), str)]
    if missing:
        raise AssertionError(f"{project}'s listing has no {', '.join(missing)}: {result.stdout!r}")
    return properties


class EveryProjectEvaluatesTheSwitch(unittest.TestCase):
    """Every project in the solution, in each place a build runs."""

    evaluated: dict[tuple[str, str], dict[str, str]] = {}

    @classmethod
    def setUpClass(cls) -> None:
        listed = projects()
        jobs = [(place, project) for place in (CI, LOCAL, CODEQL) for project in listed]
        with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 1)) as pool:
            results = pool.map(lambda job: evaluate(job[1], job[0][1], job[0][2]), jobs)
            cls.evaluated = {(place[0], project): props for (place, project), props in zip(jobs, results)}

    def outcomes(self, place: tuple, wanted: dict[str, str]) -> None:
        wrong = []
        for (name, project), props in sorted(self.evaluated.items()):
            if name != place[0]:
                continue
            for code, expected in wanted.items():
                actual = verdict(props, code)
                if actual != expected:
                    wrong.append(f"{project}: {code} is {actual}, not {expected} ({props})")
        self.assertEqual([], wrong, f"in the {place[0]} build")

    def test_ci_fails_on_a_high_or_critical_advisory_and_warns_on_a_low_one(self):
        self.outcomes(CI, {**dict.fromkeys(HIGH, "error"), **dict.fromkeys(LOW, "warning"),
                           **dict.fromkeys(UNAUDITED, "error")})

    def test_a_local_build_warns_on_every_advisory(self):
        self.outcomes(LOCAL, {**dict.fromkeys(HIGH + LOW, "warning"), **dict.fromkeys(UNAUDITED, "error")})

    def test_the_codeql_builds_warn_on_every_advisory(self):
        self.outcomes(CODEQL, {**dict.fromkeys(HIGH + LOW, "warning"), **dict.fromkeys(UNAUDITED, "error")})

    def test_the_switch_follows_github_actions_unless_given(self):
        expected = {CI[0]: "true", LOCAL[0]: "", CODEQL[0]: "false"}
        wrong = [f"{name} {project}: {props['SpaPackageAdvisoriesFail']!r}"
                 for (name, project), props in sorted(self.evaluated.items())
                 if props["SpaPackageAdvisoriesFail"] != expected[name]]
        self.assertEqual([], wrong)

    def test_every_package_is_audited_at_every_severity(self):
        # An audit that is off, narrowed to direct packages, or raised above low reports nothing the
        # verdicts above could turn into an error.
        wrong = [f"{name} {project}: {props}" for (name, project), props in sorted(self.evaluated.items())
                 if props["NuGetAudit"].strip().lower() == "false"
                 or props["NuGetAuditMode"].strip().lower() != "all"
                 or props["NuGetAuditLevel"].strip().lower() not in ("", "low")]
        self.assertEqual([], wrong)


class TheRuleIsWhatARestoreDid(unittest.TestCase):
    """verdict() against what #1752's restores of Newtonsoft.Json 12.0.1 printed for NU1903, each row
    the properties that restore evaluated and the level it reported."""

    def test_the_measured_restores(self):
        rows = (
            # The props as they stand, on CI: error.
            ({"TreatWarningsAsErrors": "true", "WarningsAsErrors": ";NU1903;NU1904",
              "WarningsNotAsErrors": ";NU1901;NU1902"}, "error"),
            # The props as they stand, locally, and with -p:SpaPackageAdvisoriesFail=false: warning.
            ({"TreatWarningsAsErrors": "true", "WarningsAsErrors": "",
              "WarningsNotAsErrors": ";NU1901;NU1902;NU1903;NU1904"}, "warning"),
            # The `!= 'true'` group's condition dropped, on CI: both lists name it, and it is an error.
            ({"TreatWarningsAsErrors": "true", "WarningsAsErrors": ";NU1903;NU1904",
              "WarningsNotAsErrors": ";NU1901;NU1902;NU1903;NU1904"}, "error"),
            # The `== 'true'` group removed, on CI: neither list names it, and it is an error.
            ({"TreatWarningsAsErrors": "true", "WarningsAsErrors": "",
              "WarningsNotAsErrors": ";NU1901;NU1902"}, "error"),
            # -p:NoWarn=NU1903 on CI: nothing reported.
            ({"TreatWarningsAsErrors": "true", "WarningsAsErrors": ";NU1903;NU1904",
              "WarningsNotAsErrors": ";NU1901;NU1902", "NoWarn": "NU1903"}, "silent"),
        )
        for props, expected in rows:
            with self.subTest(props=props):
                self.assertEqual(expected, verdict(props, "NU1903"))


class CiRunsThisCompanion(unittest.TestCase):
    """The guard holds only where it runs: in ci.yml's build-and-test job, before its Build step."""

    def test_the_step_runs_before_the_build(self):
        body = (ROOT / ".github" / "workflows" / "ci.yml").read_text().split("\njobs:\n", 1)[1]
        parts = re.split(r"^  ([a-z0-9-]+):\n", body, flags=re.M)
        steps = re.split(r"^      - ", dict(zip(parts[1::2], parts[2::2]))["build-and-test"], flags=re.M)[1:]
        runs = [i for i, s in enumerate(steps)
                if re.search(r"(?m)^        run: python3 -I tools/package_advisories_switch_tests\.py$", s)]
        build = [i for i, s in enumerate(steps) if s.startswith("name: Build\n")]
        self.assertEqual(1, len(runs), "build-and-test does not run this companion once")
        self.assertEqual(1, len(build), "build-and-test has no one Build step")
        self.assertLess(runs[0], build[0], "the companion runs after the build")
        self.assertNotRegex(steps[runs[0]], r"(?m)^        if:", "the companion's step has an if of its own")


if __name__ == "__main__":
    unittest.main()
