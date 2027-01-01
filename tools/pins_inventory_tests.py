#!/usr/bin/env python3
"""Test companion for tools/pins_inventory.py, the pins sweep's inventory. Owner: integrator.

Specified in #82 -> Testing Decisions -> "Companion tests"; built under #269.

**The seam is the command the Inventory agent runs.** Every case starts the real file as
`python3 -I tools/pins_inventory.py ...` against a throwaway git repository this companion builds
from copies of this checkout's pins file, SDK pin file, solution, build properties and project
files, in the shape of the roadmap tests' temp copies, and asserts on the JSON or table it prints.
Every network input is a file the case writes, so no case reaches nuget.org; the one case that
needs it unreachable points the proxy at a closed port.

Each rule has a case that would pass if the rule were gone: a planted newest beside an unplanted
one, a swapped pair of version lists, an advisory and its removal, a document naming the pinned
version beside one naming another, the decision comment and its removal.

The copies are of the checkout, so a change to one of them can turn a case red with no change
here: on #336 a new pin did. The line below names them for tools/check.sh, whose full mode runs
this companion when a change touches one (#354), as CI's Documents job runs it on every change. A
file Repo starts copying joins the line; tools/check_tests.py fails while one is missing.

The base-image family reads the gateway's Dockerfile, so Repo copies that too (#781). The dependency
policy is copied as well, and the live policy is held to the ADR and the register, which the cases
read where they are (#2081). One case reads this whole checkout at HEAD, so an uncommitted change is
not in it: what it holds is that nothing tracked here is an action, an image or a manifest that no
family claims (#2082).

Checkout inputs: Directory.Packages.props global.json SpaPlatform.slnx Directory.Build.props *.csproj src/Gateway/Dockerfile tools/dependency_policy.json .terraform-version docs/dependencies.md docs/adr/0050-*.md

Run: python3 -I tools/pins_inventory_tests.py
"""

from __future__ import annotations

import fnmatch
import json
import os
import pathlib
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
COMPANION = ROOT / "tools" / "pins_inventory.py"
GHSA = "GHSA-jrjw-qgr2-wfcg"
PROPS = "Directory.Packages.props"
POLICY = "tools/dependency_policy.json"
# The fixed day of every case that names none, and the version holds of every throwaway repository.
# The live policy's dated entries are left out of them, since a renewal or an extension dated after a
# fixed day would turn every case red.
TODAY = "2026-12-30"
HOLDS = [{"name": name, "covers": covers, "line": line, "decision": "D-1", "reviewed": TODAY, "review": "2027-06-28"}
         for name, covers, line in (("The validator", ["JsonSchema.Net"], "8"), ("The floor", ["terraform-floor"], "1.11"))]
GATEWAY_DOCKERFILE = "src/Gateway/Dockerfile"
DIGEST = re.compile(r"^sha256:[0-9a-f]{64}$")


def git(repo, *argv):
    subprocess.run(["git", "-C", str(repo), *argv], check=True, capture_output=True)


def solution_projects():
    text = (ROOT / "SpaPlatform.slnx").read_text(encoding="utf-8")
    return re.findall(r'<Project Path="([^"]+)"', text)


class Repo:
    """A throwaway repository holding copies of this checkout's inventory inputs, committed."""

    def __init__(self, case: unittest.TestCase):
        self.dir = pathlib.Path(tempfile.mkdtemp(prefix="pins-inventory-tests-"))
        case.addCleanup(shutil.rmtree, self.dir, True)
        git(self.dir, "init", "-q")
        for rel in [PROPS, "global.json", "SpaPlatform.slnx", "Directory.Build.props", GATEWAY_DOCKERFILE, POLICY, ".terraform-version",
                    *solution_projects()]:
            self.copy(rel)
        self.policy(holds=HOLDS, extensions=[])

    def copy(self, rel):
        target = self.dir / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / rel, target)

    def write(self, rel, text):
        target = self.dir / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        return target

    def read(self, rel):
        return (self.dir / rel).read_text(encoding="utf-8")

    def pin_at(self, pid, version):
        """The pins file with one package at a version the case names."""
        text, n = re.subn(rf'(<PackageVersion Include="{re.escape(pid)}" Version=")[^"]+"', rf'\g<1>{version}"', self.read(PROPS))
        assert n == 1, pid
        self.write(PROPS, text)

    def policy(self, **changes):
        """The policy with keys replaced; a function takes the live value and returns the new one."""
        data = json.loads(self.read(POLICY))
        for key, value in changes.items():
            data[key] = value(data[key]) if callable(value) else value
        self.write(POLICY, json.dumps(data))

    def remove(self, rel):
        (self.dir / rel).unlink()

    def commit(self):
        git(self.dir, "add", "-A")
        git(self.dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "fixture")

    def input(self, name, data):
        path = self.dir.parent / f"{self.dir.name}-{name}.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        self.inputs = getattr(self, "inputs", []) + [path]
        return str(path)


def run(*argv, env=None):
    done = subprocess.run([sys.executable, "-I", str(COMPANION), *argv], capture_output=True, text=True, env=env)
    return done.returncode, done.stdout, done.stderr


class Case(unittest.TestCase):
    def repo(self) -> Repo:
        r = Repo(self)
        self.addCleanup(lambda: [p.unlink() for p in getattr(r, "inputs", []) if p.exists()])
        return r

    def inventory(self, repo: Repo, versions=None, **inputs):
        code, out, err = self.attempt(repo, versions, **inputs)
        self.assertEqual(0, code, err)
        return json.loads(out)

    def attempt(self, repo: Repo, versions=None, today=TODAY, **inputs):
        repo.commit()
        argv = ["inventory", "--repo", str(repo.dir), "--today", today, "--versions", repo.input("versions", versions or {})]
        for name, data in inputs.items():
            if name == "terraform":
                argv.append("--terraform")
                continue
            argv += ["--" + name.replace("_", "-"), repo.input(name, data)]
        return run(*argv)

    @staticmethod
    def pin(data, pid):
        return next(p for p in data["pins"] if p["id"] == pid)


def drop_pin(text: str, pid: str) -> str:
    """The pins file without one PackageVersion, and without the comment that belongs to it."""
    pattern = re.compile(r"(?:[ \t]*<!--(?:(?!-->).)*-->\n)?[ \t]*<PackageVersion Include=\"" + re.escape(pid) + r"\"[^>]*/>\n", re.S)
    out, n = pattern.subn("", text)
    assert n == 1, pid
    return out


class Parsing(Case):
    def test_the_pins_file_as_the_spec_counted_it_yields_20_pins_in_the_labelled_groups(self):
        # #82 counted 20 on 17 October 2026; #206 added AWSSDK.Signin, #336 the DynamoDB and
        # DataProtection.SSM pins, #607 the three analyzer packages, #1645 Microsoft.Bcl.Cryptography. The copy without them is
        # the file #82 counted; a pin added later joins this drop list, and the live copy is held to
        # the family table below.
        r = self.repo()
        text = r.read(PROPS)
        for later in ("AWSSDK.Signin", "AWSSDK.DynamoDBv2", "Amazon.AspNetCore.DataProtection.SSM",
                      "Meziantou.Analyzer", "Microsoft.VisualStudio.Threading.Analyzers",
                      "Microsoft.CodeAnalysis.BannedApiAnalyzers", "Microsoft.Bcl.Cryptography"):
            text = drop_pin(text, later)
        r.write(PROPS, text)
        data = self.inventory(r)
        self.assertEqual(20, len(data["pins"]))
        groups = {}
        for p in data["pins"]:
            groups[p["group"]] = groups.get(p["group"], 0) + 1
        self.assertEqual({"Identity": 3, "Proxy": 1, "AWS": 2, "Telemetry": 5, "Fixtures": 2, "Tests": 7}, groups)

    def test_the_live_pins_file_maps_every_pin_to_a_family(self):
        r = self.repo()
        data = self.inventory(r)
        # Counted from the file itself, so a pin added after this was written is held to the family
        # table rather than breaking a literal. 21 when #269 landed, 23 when #336 did, 26 when #607 did, 27 when #1645 did, 29 when #1679 did, 27 when #2098 removed two.
        self.assertEqual(len(re.findall(r"<PackageVersion\s", r.read(PROPS))), len(data["pins"]))
        self.assertEqual([], [p["id"] for p in data["pins"] if not p["family"]])
        self.assertEqual(["aspnetcore", "duende", "yarp", "aws-sdk", "opentelemetry", "xunit", "playwright",
                          "schema-validator", "fake-clock", "mvc-testing", "analyzers", "sdk", "base-images",
                          "actions", "check-images", "support-images", "terraform-cli"],
                         [f["id"] for f in data["families"]])

    def test_deleting_one_pin_drops_the_count_and_its_family(self):
        r = self.repo()
        # Counted from the live file, as the case above counts it, so a pin added later moves both.
        before = len(re.findall(r"<PackageVersion\s", r.read(PROPS)))
        r.write(PROPS, drop_pin(r.read(PROPS), "Yarp.ReverseProxy"))
        data = self.inventory(r)
        self.assertEqual(before - 1, len(data["pins"]))
        self.assertNotIn("yarp", [f["id"] for f in data["families"]])
        self.assertNotIn("Yarp.ReverseProxy", [p["id"] for p in data["pins"]])

    def test_the_reference_map_names_each_referencing_project(self):
        data = self.inventory(self.repo())
        self.assertEqual(["src/Platform.Proxy/Platform.Proxy.csproj"], self.pin(data, "Yarp.ReverseProxy")["referencedBy"])
        self.assertEqual(["src/Platform.Registry/Platform.Registry.csproj", "tools/spactl/spactl.csproj"],
                         self.pin(data, "AWSSDK.S3")["referencedBy"])
        # Directory.Build.props's conditional reference reaches every *Tests project and no other.
        xunit = self.pin(data, "xunit.v3")["referencedBy"]
        tests = [p for p in solution_projects() if pathlib.PurePosixPath(p).stem.endswith("Tests")]
        self.assertEqual(sorted(tests), xunit)
        self.assertNotIn("tests/Gateway.TestHarness/Gateway.TestHarness.csproj", xunit)
        # Its unconditional analyzer references reach every project of the solution (#607), and the
        # analyzers family trials the whole solution, because an upgrade can bring a rule that errors.
        for pid in ("Meziantou.Analyzer", "Microsoft.VisualStudio.Threading.Analyzers", "Microsoft.CodeAnalysis.BannedApiAnalyzers"):
            self.assertEqual(("analyzers", "Analyzers", sorted(solution_projects())),
                             (self.pin(data, pid)["family"], self.pin(data, pid)["group"], self.pin(data, pid)["referencedBy"]))
        analyzers = next(f for f in data["families"] if f["id"] == "analyzers")
        self.assertEqual((["solution"], True), (analyzers["trialScope"], analyzers["smoke"]))
        # The trial scope is the test projects that reach a member, through the project graph.
        yarp = next(f for f in data["families"] if f["id"] == "yarp")
        self.assertIn("tests/Platform.Proxy.Tests/Platform.Proxy.Tests.csproj", yarp["trialScope"])
        self.assertIn("tests/Gateway.IntegrationTests/Gateway.IntegrationTests.csproj", yarp["trialScope"])
        self.assertNotIn("tests/Platform.Registry.Tests/Platform.Registry.Tests.csproj", yarp["trialScope"])

    def test_a_versioned_reference_inside_the_solution_is_a_finding_and_a_spike_one_is_not(self):
        r = self.repo()
        clean = self.inventory(r)
        self.assertEqual([], [f for f in clean["findings"] if f["kind"] == "versioned-reference"])
        proj = "src/Platform.Proxy/Platform.Proxy.csproj"
        r.write(proj, r.read(proj).replace('<PackageReference Include="Yarp.ReverseProxy" />',
                                           '<PackageReference Include="Yarp.ReverseProxy" Version="2.2.0" />'))
        r.write("spikes/g0/x/X.csproj", '<Project><ItemGroup><PackageReference Include="Yarp.ReverseProxy" Version="2.3.0" /></ItemGroup></Project>\n')
        data = self.inventory(r)
        self.assertEqual([{"kind": "versioned-reference", "project": proj, "package": "Yarp.ReverseProxy", "version": "2.2.0"}],
                         [f for f in data["findings"] if f["kind"] == "versioned-reference"])
        self.assertIn({"project": "spikes/g0/x/X.csproj", "package": "Yarp.ReverseProxy", "version": "2.3.0"}, data["spikes"])


class Classification(Case):
    LISTS = {
        "AWSSDK.S3": ["4.0.100.1", "4.0.101.6", "4.0.104.4"],
        "OpenTelemetry.Extensions.Hosting": ["1.19.1", "1.20.0"],
        "Yarp.ReverseProxy": ["2.2.0", "2.3.0", "2.4.0-preview.1"],
        "OpenTelemetry.Instrumentation.AspNetCore": ["1.19.0", "1.19.3"],
        "OpenTelemetry.Instrumentation.Http": ["1.19.0", "1.20.0"],
    }

    def behind(self):
        """A checkout whose pins are the versions LISTS plants a newer release after."""
        r = self.repo()
        for pid, version in (("AWSSDK.S3", "4.0.101.6"), ("OpenTelemetry.Extensions.Hosting", "1.19.1"),
                             ("OpenTelemetry.Instrumentation.AspNetCore", "1.19.0"), ("OpenTelemetry.Instrumentation.Http", "1.19.0")):
            r.pin_at(pid, version)
        return r

    def test_each_planted_newest_gives_its_status_and_prereleases_are_ignored(self):
        data = self.inventory(self.behind(), self.LISTS)
        self.assertEqual("behind-patch", self.pin(data, "AWSSDK.S3")["status"])
        self.assertEqual("4.0.104.4", self.pin(data, "AWSSDK.S3")["newest"])
        self.assertEqual("behind-minor", self.pin(data, "OpenTelemetry.Extensions.Hosting")["status"])
        self.assertEqual("current", self.pin(data, "Yarp.ReverseProxy")["status"])
        self.assertEqual("2.3.0", self.pin(data, "Yarp.ReverseProxy")["newest"])
        self.assertEqual("not-checked", self.pin(data, "Microsoft.Playwright")["status"])

    def test_swapping_two_lists_flips_two_statuses(self):
        a, b = "OpenTelemetry.Instrumentation.AspNetCore", "OpenTelemetry.Instrumentation.Http"
        before = self.inventory(self.behind(), self.LISTS)
        swapped = dict(self.LISTS, **{a: self.LISTS[b], b: self.LISTS[a]})
        after = self.inventory(self.behind(), swapped)
        self.assertEqual(("behind-patch", "behind-minor"), (self.pin(before, a)["status"], self.pin(before, b)["status"]))
        self.assertEqual(("behind-minor", "behind-patch"), (self.pin(after, a)["status"], self.pin(after, b)["status"]))


class Advisories(Case):
    @staticmethod
    def listing(_=None, with_entry=True):
        def vuln(pid, ver):
            return {"id": pid, "resolvedVersion": ver,
                    "vulnerabilities": [{"severity": "High", "advisoryurl": f"https://github.com/advisories/{GHSA}"}] if with_entry else []}
        return {"version": 1, "projects": [
            {"path": "/w/src/Platform.Proxy/Platform.Proxy.csproj",
             "frameworks": [{"framework": "net10.0", "topLevelPackages": [dict(vuln("Yarp.ReverseProxy", "2.3.0"), requestedVersion="2.3.0")]}]},
            {"path": "/w/src/Platform.Telemetry/Platform.Telemetry.csproj",
             "frameworks": [{"framework": "net10.0", "topLevelPackages": [],
                             "transitivePackages": [dict(vuln("Planted.Transitive", "1.0.0"), vulnerabilities=[
                                 {"severity": "Moderate", "advisoryurl": "https://github.com/advisories/GHSA-aaaa-bbbb-cccc"}] if with_entry else [])]}]},
        ]}

    def test_the_planted_advisory_lands_on_the_right_pin_and_the_right_transitive(self):
        data = self.inventory(self.repo(), {"Yarp.ReverseProxy": ["2.3.0"]}, vulnerable=self.listing(None))
        yarp = self.pin(data, "Yarp.ReverseProxy")
        self.assertEqual("advisory", yarp["status"])
        self.assertEqual([(GHSA, "High", "")], [(a["id"], a["severity"], a["via"]) for a in yarp["advisories"]])
        self.assertEqual(["Planted.Transitive"], [t["id"] for t in data["transitives"]])
        self.assertEqual("GHSA-aaaa-bbbb-cccc", data["transitives"][0]["advisories"][0]["id"])
        # The transitive is reported on the pins its listing project references, and on no other.
        hosting = self.pin(data, "OpenTelemetry.Extensions.Hosting")
        self.assertEqual([("GHSA-aaaa-bbbb-cccc", "Moderate", "Planted.Transitive")], [(a["id"], a["severity"], a["via"]) for a in hosting["advisories"]])
        self.assertEqual([], self.pin(data, "OpenTelemetry.Exporter.InMemory")["advisories"])
        self.assertEqual([], self.pin(data, "AWSSDK.S3")["advisories"])

    def test_removing_the_entry_removes_the_status(self):
        data = self.inventory(self.repo(), {"Yarp.ReverseProxy": ["2.3.0"]}, vulnerable=self.listing(None, False))
        self.assertEqual("current", self.pin(data, "Yarp.ReverseProxy")["status"])
        self.assertEqual([], data["transitives"])

    def test_a_github_advisory_applies_only_inside_its_range(self):
        adv = [{"ghsa_id": GHSA, "severity": "high", "html_url": f"https://github.com/advisories/{GHSA}",
                "vulnerabilities": [{"package": {"ecosystem": "nuget", "name": "Yarp.ReverseProxy"},
                                     "vulnerable_version_range": ">= 2.0.0, < 2.0.1", "first_patched_version": "2.0.1"}]}]
        r = self.repo()
        self.assertEqual("current", self.pin(self.inventory(r, {"Yarp.ReverseProxy": ["2.3.0"]}, advisories=adv), "Yarp.ReverseProxy")["status"])
        r.write(PROPS, r.read(PROPS).replace('"Yarp.ReverseProxy" Version="2.3.0"', '"Yarp.ReverseProxy" Version="2.0.0"'))
        yarp = self.pin(self.inventory(r, {"Yarp.ReverseProxy": ["2.0.0", "2.3.0"]}, advisories=adv), "Yarp.ReverseProxy")
        self.assertEqual("advisory", yarp["status"])
        self.assertEqual("2.0.1", yarp["advisories"][0]["fixed"])

    def test_a_prerelease_bound_orders_below_its_release_and_an_unread_range_holds_the_pin(self):
        # GitHub writes .NET ranges with prerelease bounds; read as unparseable, 2.0.0 inside
        # ">= 2.0.0-preview.1, < 2.0.1" was reported clean (#269's review).
        def adv(spec):
            return [{"ghsa_id": GHSA, "severity": "high", "html_url": f"https://github.com/advisories/{GHSA}",
                     "vulnerabilities": [{"package": {"ecosystem": "nuget", "name": "Yarp.ReverseProxy"},
                                          "vulnerable_version_range": spec, "first_patched_version": "2.0.1"}]}]
        lists = {"Yarp.ReverseProxy": ["2.0.0", "2.3.0"]}
        r = self.repo()
        self.assertEqual("current", self.pin(self.inventory(r, lists, advisories=adv("< 2.0.1-rc.1")), "Yarp.ReverseProxy")["status"])
        self.assertEqual("advisory", self.pin(self.inventory(r, lists, advisories=adv("< 2.3.1-rc.1")), "Yarp.ReverseProxy")["status"])
        self.assertEqual("current", self.pin(self.inventory(r, lists, advisories=adv("<= 2.3.0-rc.1")), "Yarp.ReverseProxy")["status"])
        self.assertEqual("advisory", self.pin(self.inventory(r, lists, advisories=adv("unreadable 2.x")), "Yarp.ReverseProxy")["status"])
        r.write(PROPS, r.read(PROPS).replace('"Yarp.ReverseProxy" Version="2.3.0"', '"Yarp.ReverseProxy" Version="2.0.0"'))
        self.assertEqual("advisory", self.pin(self.inventory(r, lists, advisories=adv(">= 2.0.0-preview.1, < 2.0.1")), "Yarp.ReverseProxy")["status"])


class EvidenceTies(Case):
    def test_a_document_naming_the_pinned_version_is_reported_with_its_line(self):
        r = self.repo()
        r.write("docs/adr/0099-planted.md", "# Planted\n\nG0 item 5 ran Yarp.ReverseProxy\n2.3.0 on this runtime.\n")
        r.write("docs/notes.md", "Line one.\nThe proxy package Yarp.ReverseProxy 2.3.0 is pinned.\n")
        yarp = self.pin(self.inventory(r, {"Yarp.ReverseProxy": ["2.3.0", "2.4.0"]}), "Yarp.ReverseProxy")
        self.assertEqual([("docs/adr/0099-planted.md", 4)], [(d["path"], d["line"]) for d in yarp["evidence"]])
        self.assertIn(("docs/notes.md", 2), [(d["path"], d["line"]) for d in yarp["documents"]])
        self.assertEqual("blocked-by-evidence", yarp["status"])

    def test_a_document_naming_a_different_version_is_not(self):
        r = self.repo()
        r.write("docs/adr/0099-planted.md", "# Planted\n\nG0 item 5 ran Yarp.ReverseProxy 2.3.1 and 12.3.0 on this runtime.\n")
        yarp = self.pin(self.inventory(r, {"Yarp.ReverseProxy": ["2.3.0", "2.4.0"]}), "Yarp.ReverseProxy")
        self.assertEqual([], yarp["documents"])
        self.assertEqual("behind-minor", yarp["status"])


class DecisionHold(Case):
    LISTS = {"JsonSchema.Net": ["8.0.5", "8.0.9", "9.4.1", "10.0.0-beta"]}

    def test_a_comment_naming_a_decision_holds_the_pin(self):
        schema = self.pin(self.inventory(self.repo(), self.LISTS), "JsonSchema.Net")
        self.assertEqual(("held-by-decision", "D-1", "9.4.1", "8.0.9"),
                         (schema["status"], schema["hold"], schema["newest"], schema["newestInBound"]))

    def test_removing_the_comment_gives_behind_minor(self):
        r = self.repo()
        text = r.read(PROPS)
        start = text.index("<!-- Decision D-1")
        end = text.index("-->", start) + len("-->\n")
        r.write(PROPS, text[:start] + text[end:].lstrip(" "))
        schema = self.pin(self.inventory(r, self.LISTS), "JsonSchema.Net")
        self.assertEqual(("behind-minor", ""), (schema["status"], schema["hold"]))


class BaseImages(Case):
    """The base images every tracked Dockerfile builds on, by digest, as one report-only family (#781)."""

    def test_the_gateway_dockerfile_gives_both_stages_digests_as_one_family(self):
        data = self.inventory(self.repo())
        rows = [r for r in data["baseImages"] if r["dockerfile"] == GATEWAY_DOCKERFILE]
        self.assertEqual([("build", "mcr.microsoft.com/dotnet/sdk", "10.0-noble"),
                          ("final", "mcr.microsoft.com/dotnet/aspnet", "10.0-noble-chiseled-extra")],
                         [(r["stage"], r["image"], r["tag"]) for r in rows])
        for r in rows:
            self.assertRegex(r["digest"], DIGEST)
            self.assertEqual("not-checked", r["status"])
        family = next(f for f in data["families"] if f["id"] == "base-images")
        self.assertEqual((True, False, [GATEWAY_DOCKERFILE], "not-checked"),
                         (family["reportOnly"], family["frameworkWide"], family["trialScope"], family["status"]))
        self.assertEqual(["mcr.microsoft.com/dotnet/sdk:10.0-noble", "mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra"],
                         family["members"])
        self.assertEqual([], [f for f in data["findings"] if f["kind"] == "unpinned-base-image"])

    def test_a_from_without_a_digest_is_a_finding_and_a_stage_or_scratch_is_not_a_base(self):
        r = self.repo()
        r.write("fixtures/Other/Dockerfile",
                "# a comment\nFROM --platform=$BUILDPLATFORM mcr.microsoft.com/dotnet/sdk:10.0-noble AS build\n"
                "RUN true\nFROM build AS again\nFROM scratch\nFROM \\\n  mcr.microsoft.com/dotnet/aspnet:10.0-noble\n")
        data = self.inventory(r)
        rows = [x for x in data["baseImages"] if x["dockerfile"] == "fixtures/Other/Dockerfile"]
        self.assertEqual([("build", "mcr.microsoft.com/dotnet/sdk", "10.0-noble", ""),
                          ("", "mcr.microsoft.com/dotnet/aspnet", "10.0-noble", "")],
                         [(x["stage"], x["image"], x["tag"], x["digest"]) for x in rows])
        self.assertEqual([{"kind": "unpinned-base-image", "dockerfile": "fixtures/Other/Dockerfile",
                           "image": "mcr.microsoft.com/dotnet/sdk:10.0-noble"},
                          {"kind": "unpinned-base-image", "dockerfile": "fixtures/Other/Dockerfile",
                           "image": "mcr.microsoft.com/dotnet/aspnet:10.0-noble"}],
                         [f for f in data["findings"] if f["kind"] == "unpinned-base-image"])
        family = next(f for f in data["families"] if f["id"] == "base-images")
        self.assertEqual(["fixtures/Other/Dockerfile", GATEWAY_DOCKERFILE], family["trialScope"])

    def test_dropping_the_gateways_digest_leaves_its_row_unpinned(self):
        r = self.repo()
        r.write(GATEWAY_DOCKERFILE, re.sub(r"@sha256:[0-9a-f]{64}", "", r.read(GATEWAY_DOCKERFILE), count=1))
        data = self.inventory(r)
        rows = [x for x in data["baseImages"] if x["dockerfile"] == GATEWAY_DOCKERFILE]
        self.assertEqual(["", "pinned"], ["pinned" if DIGEST.match(x["digest"]) else x["digest"] for x in rows])
        self.assertEqual(["mcr.microsoft.com/dotnet/sdk:10.0-noble"],
                         [f["image"] for f in data["findings"] if f["kind"] == "unpinned-base-image"])

    def test_the_table_has_a_row_per_base_image_with_its_digest(self):
        r = self.repo()
        data = self.inventory(r)
        out = run("render", "--input", r.input("inventory", data))[1]
        for row in data["baseImages"]:
            self.assertIn(f"| {row['image']}:{row['tag']} ({row['dockerfile']}, {row['stage']}) | {row['digest']} | ? | "
                          f"not-checked | {posixpath.dirname(row['dockerfile'])} |", out)
        # With a family scope, as the sweep renders it, the rows stay.
        scoped = run("render", "--input", r.input("inventory2", data), "--families", "yarp")[1]
        self.assertEqual(len(data["baseImages"]), scoped.count("(src/Gateway/Dockerfile, "))


class BaseImageDigests(Case):
    """The registry's answer for each pinned tag, read monthly by the sweep (#1166; #779, answer 5)."""

    MOVED = "sha256:" + "1" * 64

    def gateway(self, data):
        return {r["stage"]: r for r in data["baseImages"] if r["dockerfile"] == GATEWAY_DOCKERFILE}

    def answer(self, r, sdk=None, aspnet=None):
        """A recorded registry answer: the sdk tag's digest moved, the aspnet tag's did not."""
        rows = self.gateway(self.inventory(self.repo()))
        out = {}
        if sdk is not None:
            out["mcr.microsoft.com/dotnet/sdk:10.0-noble"] = sdk
        if aspnet is not None:
            out["mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra"] = rows["final"]["digest"] if aspnet == "same" else aspnet
        return out

    def test_a_moved_tag_is_moved_and_an_unmoved_one_is_current(self):
        r = self.repo()
        data = self.inventory(r, image_digests=self.answer(r, sdk=self.MOVED, aspnet="same"))
        rows = self.gateway(data)
        self.assertEqual(("moved", self.MOVED), (rows["build"]["status"], rows["build"]["current"]))
        self.assertEqual(("current", rows["final"]["digest"]), (rows["final"]["status"], rows["final"]["current"]))
        self.assertNotEqual(rows["build"]["digest"], rows["build"]["current"])
        family = next(f for f in data["families"] if f["id"] == "base-images")
        self.assertEqual("moved", family["status"])

    def test_both_tags_unmoved_make_the_family_current(self):
        r = self.repo()
        rows = self.gateway(self.inventory(self.repo()))
        data = self.inventory(r, image_digests={"mcr.microsoft.com/dotnet/sdk:10.0-noble": rows["build"]["digest"],
                                                "mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra": rows["final"]["digest"]})
        self.assertEqual(["current", "current"], [x["status"] for x in self.gateway(data).values()])
        # Every row is read, the other Dockerfiles' too, since they pin the same two tags.
        self.assertEqual({"current"}, {x["status"] for x in data["baseImages"]})
        self.assertEqual("current", next(f for f in data["families"] if f["id"] == "base-images")["status"])

    def test_a_tag_with_no_answer_stays_not_checked_and_the_table_says_it_was_not_read(self):
        r = self.repo()
        data = self.inventory(r, image_digests=self.answer(r, aspnet="same"))
        rows = self.gateway(data)
        self.assertEqual(("not-checked", ""), (rows["build"]["status"], rows["build"]["current"]))
        self.assertEqual("current", rows["final"]["status"])
        # One tag unread holds the family at not-checked: a half-read family is never current.
        self.assertEqual("not-checked", next(f for f in data["families"] if f["id"] == "base-images")["status"])
        out = run("render", "--input", r.input("inventory", data))[1]
        line = next(l for l in out.splitlines() if l.startswith(f"| mcr.microsoft.com/dotnet/sdk:10.0-noble ({GATEWAY_DOCKERFILE}, build)"))
        cells = [c.strip() for c in line.split(" | ")]
        self.assertEqual(("?", "not-checked"), (cells[2], cells[3]))
        self.assertIn("not read", cells[5])
        self.assertNotIn("current", cells[3])

    def test_an_answer_that_is_not_a_digest_is_not_read(self):
        r = self.repo()
        data = self.inventory(r, image_digests=self.answer(r, sdk="", aspnet="not-a-digest"))
        self.assertEqual(["not-checked", "not-checked"], [x["status"] for x in self.gateway(data).values()])

    def test_the_table_names_the_current_digest_of_a_moved_tag_and_of_a_current_one(self):
        r = self.repo()
        data = self.inventory(r, image_digests=self.answer(r, sdk=self.MOVED, aspnet="same"))
        rows = self.gateway(data)
        out = run("render", "--input", r.input("inventory", data))[1]
        self.assertIn(f"| mcr.microsoft.com/dotnet/sdk:10.0-noble ({GATEWAY_DOCKERFILE}, build) | {rows['build']['digest']} | "
                      f"{self.MOVED} | moved |", out)
        self.assertIn(f"| mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra ({GATEWAY_DOCKERFILE}, final) | "
                      f"{rows['final']['digest']} | {rows['final']['digest']} | current |", out)

    def test_the_tags_command_lists_each_pinned_tag_once(self):
        r = self.repo()
        r.write("fixtures/Other/Dockerfile", "FROM mcr.microsoft.com/dotnet/sdk:10.0-noble AS build\n")
        r.commit()
        code, out, err = run("tags", "--repo", str(r.dir))
        self.assertEqual(0, code, err)
        # The unpinned FROM names a tag with no digest to compare, so it is not read.
        self.assertEqual(["mcr.microsoft.com/dotnet/aspnet:10.0-noble-chiseled-extra", "mcr.microsoft.com/dotnet/sdk:10.0-noble"],
                         out.split())


def released(published, security=False):
    return {"published": published, "security": security}


class DeadlineRules(Case):
    """Each row's tier, target and due date, on a fixed day from recorded releases (#2081; ADR-0050)."""

    YARP, PLAYWRIGHT = "Yarp.ReverseProxy", "Microsoft.Playwright"
    LISTS = {YARP: ["2.3.0", "2.4.0", "2.5.0", "3.0.0-preview.1"], PLAYWRIGHT: ["1.63.0", "1.64.0"]}

    def rows(self, dates, today=TODAY, repo=None, lists=None):
        r = repo or self.repo()
        r.pin_at(self.YARP, "2.3.0")
        r.pin_at(self.PLAYWRIGHT, "1.63.0")
        return self.inventory(r, lists or self.LISTS, today=today, release_dates=dates)

    def test_any_other_release_is_due_after_the_tiers_days_from_the_oldest_newer_one(self):
        data = self.rows({self.YARP: {"2.4.0": released("2026-11-01"), "2.5.0": released("2026-12-01")},
                          self.PLAYWRIGHT: {"1.64.0": released("2026-11-01")}})
        yarp, playwright = self.pin(data, self.YARP), self.pin(data, self.PLAYWRIGHT)
        self.assertEqual(("shipped", "2.5.0", {"version": "2.4.0", "published": "2026-11-01"}, False, "2027-01-30", False),
                         (yarp["tier"], yarp["target"], yarp["oldestNewer"], yarp["security"], yarp["due"], yarp["overdue"]))
        self.assertEqual(("support", False, "2027-04-30"), (playwright["tier"], playwright["security"], playwright["due"]))

    def test_a_security_release_shortens_the_deadline_by_tier(self):
        data = self.rows({self.YARP: {"2.4.0": released("2026-12-20", True), "2.5.0": released("2026-12-22")},
                          self.PLAYWRIGHT: {"1.64.0": released("2026-12-20", True)}})
        yarp, playwright = self.pin(data, self.YARP), self.pin(data, self.PLAYWRIGHT)
        self.assertEqual((True, "2027-01-03", False), (yarp["security"], yarp["due"], yarp["overdue"]))
        self.assertEqual((True, "2027-01-19"), (playwright["security"], playwright["due"]))

    def test_a_later_security_release_counts_from_the_oldest_newer_release(self):
        # #2079 Q17 read as written: the clock is the oldest newer release's, whichever is the security one.
        yarp = self.pin(self.rows({self.YARP: {"2.4.0": released("2026-12-01"), "2.5.0": released("2026-12-29", True)}, self.PLAYWRIGHT: {"1.64.0": released("2026-12-01")}}), self.YARP)
        self.assertEqual(("2.4.0", True, "2026-12-15", True), (yarp["oldestNewer"]["version"], yarp["security"], yarp["due"], yarp["overdue"]))

    def test_a_row_is_overdue_from_the_day_after_its_due_date(self):
        dates = {self.YARP: {"2.4.0": released("2026-11-01"), "2.5.0": released("2026-12-01")}, self.PLAYWRIGHT: {"1.64.0": released("2026-12-01")}}
        self.assertEqual([False, True], [self.pin(self.rows(dates, day), self.YARP)["overdue"] for day in ("2027-01-30", "2027-01-31")])

    def test_a_newer_release_with_no_date_is_a_finding_and_never_a_due_date(self):
        data = self.rows({self.YARP: {"2.5.0": released("2026-12-01")}, self.PLAYWRIGHT: {"1.64.0": released("2026-12-01")}})
        self.assertEqual("", self.pin(data, self.YARP)["due"])
        self.assertEqual([{"kind": "no-release-date", "pin": self.YARP, "versions": ["2.4.0"]}],
                         [f for f in data["findings"] if f["kind"] == "no-release-date"])

    def test_a_malformed_release_date_is_refused(self):
        for entry in ({"published": "1 December", "security": False}, {"published": "2026-12-01"}, "2026-12-01"):
            with self.subTest(entry=entry):
                r = self.repo()
                r.pin_at(self.YARP, "2.3.0")
                code, out, err = self.attempt(r, {self.YARP: ["2.3.0", "2.4.0"]}, release_dates={self.YARP: {"2.4.0": entry}})
                self.assertEqual((2, ""), (code, out))
                self.assertIn("Yarp.ReverseProxy 2.4.0", err)

    def test_dotnet_packages_stay_on_the_sdks_major_version(self):
        pid = "Microsoft.AspNetCore.Authentication.OpenIdConnect"
        lists = {pid: ["10.0.12", "10.0.16", "11.0.1"]}
        dates = {pid: {"10.0.16": released("2026-12-20", True)}}
        behind, current = self.repo(), self.repo()
        behind.pin_at(pid, "10.0.12")
        current.pin_at(pid, "10.0.16")
        row = self.pin(self.inventory(behind, lists, release_dates=dates), pid)
        self.assertEqual(("10.0.16", "10.0.16", "behind-patch", "11.0.1", "2027-01-03"),
                         (row["target"], row["newest"], row["status"], row["nextMajor"], row["due"]))
        row = self.pin(self.inventory(current, lists, release_dates=dates), pid)
        self.assertEqual(("", "current", "11.0.1", ""), (row["target"], row["status"], row["nextMajor"], row["due"]))

    def test_a_version_hold_excuses_any_other_release_and_not_a_security_one(self):
        pid = "JsonSchema.Net"
        lists = {pid: ["8.0.5", "8.0.9", "9.0.0", "9.1.0"]}
        dates = {"8.0.9": released("2026-03-01"), "9.0.0": released("2026-02-01"), "9.1.0": released("2026-12-20")}
        r = self.repo()
        r.pin_at(pid, "8.0.5")
        row = self.pin(self.inventory(r, lists, release_dates={pid: dates}), pid)
        self.assertEqual(("8.0.9", "", False), (row["target"], row["due"], row["overdue"]))
        dates["9.1.0"] = released("2026-12-20", True)
        row = self.pin(self.inventory(r, lists, release_dates={pid: dates}), pid)
        self.assertEqual(("9.1.0", True, "2027-01-03"), (row["oldestNewer"]["version"], row["security"], row["due"]))
        # Without the version hold the same releases have a deadline, long past.
        r.policy(holds=[])
        dates["9.1.0"] = released("2026-12-20")
        row = self.pin(self.inventory(r, lists, release_dates={pid: dates}), pid)
        self.assertEqual(("9.1.0", "2026-05-02", True), (row["target"], row["due"], row["overdue"]))

    def test_the_sdk_a_base_image_and_a_provider_carry_a_tier_and_a_due_date(self):
        r = self.repo()
        r.pin_at("Microsoft.AspNetCore.Authentication.OpenIdConnect", "10.0.12")
        r.write("infra/envs/a/.terraform.lock.hcl", 'provider "registry.terraform.io/hashicorp/aws" {\n  version     = "6.68.0"\n}\n')
        tag, now, between = "mcr.microsoft.com/dotnet/sdk:10.0-noble", "sha256:" + "1" * 64, "sha256:" + "2" * 64
        releases = {"latest-sdk": "10.0.402", "latest-runtime": "10.0.13", "latest-release-date": "2026-12-20",
                    "releases": [{"release-version": "10.0.13", "release-date": "2026-12-20", "security": True}]}
        data = self.inventory(r, releases=releases, image_digests={tag: now}, provider_versions={"hashicorp/aws": ["6.68.0", "6.69.1"]}, terraform=True,
                              release_dates={tag: {between: released("2026-12-18"), now: released("2026-12-21", True)}, "hashicorp/aws": {"6.69.1": released("2026-12-01")}})
        self.assertEqual(("check", "10.0.13", "2027-01-03"), tuple(data["sdk"][k] for k in ("tier", "target", "due")))
        moved = next(x for x in data["baseImages"] if x["dockerfile"] == GATEWAY_DOCKERFILE and x["stage"] == "build")
        # The clock starts at the digest the tag named between the pinned one and today's.
        self.assertEqual(("shipped", now, between, "2027-01-01"), (moved["tier"], moved["target"], moved["oldestNewer"]["version"], moved["due"]))
        self.assertEqual(("check", "6.69.1", "2027-03-01"), tuple(data["terraform"][0][k] for k in ("tier", "target", "due")))

    def test_the_table_ends_each_row_with_its_tier_and_due_date(self):
        r = self.repo()
        data = self.rows({self.YARP: {"2.4.0": released("2026-12-01", True), "2.5.0": released("2026-12-02")}, self.PLAYWRIGHT: {"1.64.0": released("2026-11-01")}}, repo=r)
        lines = run("render", "--input", r.input("inventory", data))[1].splitlines()
        self.assertTrue(lines[0].endswith("| Why | Tier | Due |"))
        self.assertEqual({lines[0].count(" | ")}, {l.count(" | ") for l in lines})
        ends = {l.split(" | ")[0]: l.split(" | ")[-2:] for l in lines}
        self.assertEqual(["shipped", "2026-12-15, security, overdue |"], ends["| Yarp.ReverseProxy"])
        self.assertEqual(["support", "2027-04-30 |"], ends["| Microsoft.Playwright"])


class Policy(Case):
    """The policy file: what it reports by name, what it refuses, and that the live one says what the ADR does."""

    @staticmethod
    def extension(**changes):
        return dict({"pin": "Yarp.ReverseProxy", "issue": 77, "reason": "waits for a fix", "start": "2026-12-20", "expires": "2027-01-19"}, **changes)

    def test_a_version_hold_past_its_review_date_is_reported_by_name(self):
        kinds = lambda day: [(f["name"], f["review"]) for f in self.inventory(self.repo(), today=day)["findings"] if f["kind"] == "hold-past-review"]
        self.assertEqual([], kinds("2027-06-28"))
        self.assertEqual([(h["name"], h["review"]) for h in HOLDS], kinds("2027-06-29"))

    def test_an_extension_moves_the_due_date_until_it_expires_and_is_then_reported_by_name(self):
        other = "Microsoft.Playwright"
        lists = {"Yarp.ReverseProxy": ["2.3.0", "2.4.0"], other: ["1.63.0", "1.64.0"]}
        dates = {"Yarp.ReverseProxy": {"2.4.0": released("2026-12-01", True)}, other: {"1.64.0": released("2026-12-01", True)}}
        seen = {}
        for day in ("2027-01-19", "2027-01-20"):
            r = self.repo()
            r.pin_at("Yarp.ReverseProxy", "2.3.0")
            r.pin_at(other, "1.63.0")
            r.policy(extensions=[self.extension()])
            data = self.inventory(r, lists, today=day, release_dates=dates)
            # A pin the extension does not name keeps its own due date.
            self.assertEqual(("2026-12-31", True, 0), tuple(self.pin(data, other)[k] for k in ("due", "overdue", "extension")))
            row = self.pin(data, "Yarp.ReverseProxy")
            seen[day] = (row["due"], row["overdue"], row["extension"], [(f["pin"], f["issue"]) for f in data["findings"] if f["kind"] == "extension-expired"])
        self.assertEqual({"2027-01-19": ("2027-01-19", False, 77, []), "2027-01-20": ("2026-12-15", True, 0, [("Yarp.ReverseProxy", 77)])}, seen)

    def test_a_malformed_entry_is_refused_by_name(self):
        hold = {"name": "Planted", "covers": [], "line": "1", "decision": "D-9", "reviewed": "2026-12-30", "review": "2027-06-28"}
        cases = {
            "extension Yarp.ReverseProxy: expires 2027-01-20 is 31 days": {"extensions": [self.extension(expires="2027-01-20")]},
            "extension Yarp.ReverseProxy: issue": {"extensions": [self.extension(issue=0)]},
            "extension Yarp.ReverseProxy: reason": {"extensions": [self.extension(reason=" ")]},
            "extension Yarp.ReverseProxy: start 2026-12-31 is ahead": {"extensions": [self.extension(start="2026-12-31")]},
            "extension Yarp.ReverseProxy: expires 2026-12-19 is before": {"extensions": [self.extension(expires="2026-12-19")]},
            "extension Yarp.ReverseProxy: expires '20270119'": {"extensions": [self.extension(expires="20270119")]},
            "version hold Planted: review 2027-06-29 is 181 days": {"holds": [dict(hold, review="2027-06-29")]},
            "version hold Planted: decision": {"holds": [dict(hold, decision="")]},
            "version hold Planted has an unknown key: until": {"holds": [dict(hold, until="x")]},
            "the deadlines of tier check: security": {"deadlines": lambda d: dict(d, check={"security": True, "other": 90})},
            "'gate' is no tier": {"families": lambda f: dict(f, yarp="gate")},
            "yrap is no family": {"families": lambda f: dict(f, yrap="shipped")},
        }
        for expected, change in cases.items():
            with self.subTest(expected=expected):
                r = self.repo()
                r.policy(**change)
                code, out, err = self.attempt(r)
                self.assertEqual((2, ""), (code, out), err)
                self.assertIn(expected, err)

    def test_a_missing_policy_is_refused(self):
        r = self.repo()
        r.remove(POLICY)
        code, out, err = self.attempt(r)
        self.assertEqual((2, ""), (code, out))
        self.assertIn(POLICY, err)

    def test_a_family_with_no_tier_fails_and_the_inventory_is_still_printed(self):
        for family in ("yarp", "terraform"):
            with self.subTest(family=family):
                r = self.repo()
                r.policy(families=lambda f: {k: v for k, v in f.items() if k != family})
                code, out, err = self.attempt(r)
                self.assertEqual(1, code)
                self.assertIn(f"fail: family {family} has no tier", err)
                self.assertIn({"kind": "no-tier", "family": family}, json.loads(out)["findings"])

    def test_a_package_in_no_family_fails(self):
        r = self.repo()
        r.write(PROPS, r.read(PROPS).replace('Include="Yarp.ReverseProxy"', 'Include="Planted.Package"'))
        code, _, err = self.attempt(r)
        self.assertEqual(1, code)
        self.assertIn("package Planted.Package is in no family", err)

    def test_the_live_policy_says_what_the_adr_the_register_and_the_sdk_pin_say(self):
        policy = json.loads((ROOT / POLICY).read_text(encoding="utf-8"))
        adr = next((ROOT / "docs" / "adr").glob("0050-*.md")).read_text(encoding="utf-8")
        m = re.search(r"security release is taken within (\d+), (\d+) and (\d+) days, any other release within (\d+), (\d+) and (\d+)", adr)
        days = [int(n) for n in m.groups()]
        self.assertEqual({t: {"security": days[i], "other": days[i + 3]} for i, t in enumerate(("shipped", "check", "support"))}, policy["deadlines"])
        register = (ROOT / "docs" / "dependencies.md").read_text(encoding="utf-8")
        for hold in policy["holds"]:
            self.assertRegex(register, rf"(?m)^\| {re.escape(hold['name'])} \|[^|]*\| {hold['review']} \|")
        major = json.loads((ROOT / "global.json").read_text(encoding="utf-8"))["sdk"]["version"].split(".")[0]
        self.assertEqual(major, next(h["line"] for h in policy["holds"] if h["name"].startswith(".NET")))
        # A Microsoft or System package pinned at the SDK's major is .NET's own, so the policy bounds it.
        pins = re.findall(r'<PackageVersion Include="((?:Microsoft|System)\.[^"]+)" Version="(\d+)\.', (ROOT / PROPS).read_text(encoding="utf-8"))
        ours = {pid for pid, version in pins if version == major}
        self.assertIn("Microsoft.AspNetCore.Authentication.OpenIdConnect", ours)
        self.assertEqual(set(), ours - set(policy["sdkMajor"]))


class ActionsImagesAndTerraform(Case):
    """The rows read from workflows, scripts and .terraform-version, and what no family claims (#2082)."""

    WORKFLOW = ".github/workflows/x.yml"
    SHA, DIGEST_ = "a" * 40, "sha256:" + "b" * 64

    @staticmethod
    def names(data, kind):
        return {(r["name"], r["version"]) for r in data[kind]}

    def fails(self, files, *expected):
        """Planting files fails the command, naming each expected line and nothing else."""
        r = self.repo()
        for path, text in files.items():
            r.write(path, text)
        code, out, err = self.attempt(r)
        self.assertEqual(1, code, err)
        self.assertEqual(sorted(expected), sorted(l.split("fail: ", 1)[1] for l in err.splitlines()))
        self.assertTrue(json.loads(out)["pins"])

    def test_this_checkout_has_a_row_for_each_and_nothing_unclaimed(self):
        r = self.repo()
        code, out, err = run("inventory", "--repo", str(ROOT), "--commit", "HEAD", "--versions", r.input("versions", {}))
        self.assertEqual(0, code, err)
        data = json.loads(out)
        used = set()
        for path in (ROOT / ".github" / "workflows").glob("*.yml"):
            used |= set(re.findall(r"(?m)^\s*(?:- )?uses: ([\w.-]+/[\w.-]+)", path.read_text(encoding="utf-8")))
        self.assertIn("actions/checkout", used)
        self.assertEqual(used, {x["name"] for x in data["actions"]})
        families = {x["name"]: x["family"] for x in data["images"]}
        self.assertEqual(("check-images", "check-images", "support-images"),
                         tuple(families.get(n) for n in ("aquasec/trivy", "hadolint/hadolint", "motoserver/moto")))
        self.assertIn("terraform-floor", {x["name"] for x in data["terraformCli"]})
        # Every exclusion leaves something out: one that matches nothing is a rule nobody needs.
        paths = subprocess.run(["git", "-C", str(ROOT), "ls-files"], check=True, capture_output=True, text=True).stdout.splitlines()
        rules = json.loads((ROOT / POLICY).read_text(encoding="utf-8"))["exclusions"]
        self.assertEqual([], [x["paths"] for x in rules if not any(fnmatch.fnmatchcase(p, x["paths"]) for p in paths)])

    def test_an_action_carries_its_commit_and_its_version_comment(self):
        r = self.repo()
        r.write(self.WORKFLOW, f"steps:\n  - uses: actions/checkout@{self.SHA} # v7.0.1\n  - uses: 'actions/cache@v4'\n"
                               f"  # - uses: planted/comment@v1\n  - {{ uses: github/codeql-action/init@{self.SHA} }}\n  - uses: ./.github/actions/own\n")
        data = self.inventory(r, release_dates={"actions/checkout": {"v7.0.1": released("2026-11-01"), "v7.0.2": released("2026-12-20", True)},
                                                "actions/cache": {"v4.9.0": released("2026-11-01"), "v5.0.0": released("2026-12-01")}})
        rows = {x["name"]: x for x in data["actions"]}
        self.assertEqual({"actions/checkout", "actions/cache", "github/codeql-action"}, set(rows))
        checkout = rows["actions/checkout"]
        self.assertEqual((self.SHA, "v7.0.1", "v7.0.2", "check", "2027-01-03", "behind-patch"),
                         tuple(checkout[k] for k in ("commit", "version", "newest", "tier", "due", "status")))
        self.assertEqual([{"path": self.WORKFLOW, "line": 2}], checkout["where"])
        # v4 already runs v4.9.0, so only v5 is newer than it.
        self.assertEqual(("", "v5.0.0", "2027-03-01"), (rows["actions/cache"]["commit"], rows["actions/cache"]["oldestNewer"]["version"], rows["actions/cache"]["due"]))
        found = [f for f in data["findings"] if f["kind"] in ("unpinned-action", "unversioned-action")]
        self.assertEqual([("unpinned-action", "actions/cache"), ("unversioned-action", "github/codeql-action")], sorted((f["kind"], f["action"]) for f in found))

    def test_each_way_a_script_names_an_image_is_read(self):
        r = self.repo()
        r.write("tools/a.sh", f'TRIVY="aquasec/trivy:0.76.1@{self.DIGEST_}"\n# hadolint/hadolint:v1.0.0 in a comment\n'
                              'REPOSITORY="public.ecr.aws/nginx/nginx-unprivileged"\ndocker run --rm -p 8080:80 -u 1000:1000 -v cache:/c docker.io/motoserver/moto:5.2.4\n')
        r.write("infra/x.tf", 'error_message = "public.ecr.aws/aws-cli/aws-cli@sha256:<digest> is the form"\nimage = "hadolint/hadolint:v2.15.1"\n'
                              '    The sample image, public.ecr.aws/aws-cli/aws-cli, by digest.\n')
        r.write("tools/own", "#!/bin/sh\ndocker pull aquasec/trivy:0.70.0\ndocker run --rm mcr.microsoft.com/dotnet/sdk true\n")
        r.write("docs/notes.md", "docker run planted/image:1\n")
        data = self.inventory(r)
        self.assertEqual({("aquasec/trivy", "0.76.1"), ("public.ecr.aws/nginx/nginx-unprivileged", ""), ("motoserver/moto", "5.2.4"),
                          ("hadolint/hadolint", "v2.15.1"), ("aquasec/trivy", "0.70.0"), ("mcr.microsoft.com/dotnet/sdk", "")}, self.names(data, "images"))
        self.assertEqual(self.DIGEST_, next(x["digest"] for x in data["images"] if x["version"] == "0.76.1"))

    def image(self, version, listed):
        """The sample image's row at a tag, and what the inventory says it could not compare."""
        name = "public.ecr.aws/nginx/nginx-unprivileged"
        r = self.repo()
        r.write("tools/scripts/image-pins.env", f"SAMPLE_IMAGE={name}:{version}@{self.DIGEST_}\n")
        data = self.inventory(r, release_dates={name: listed})
        row = next(x for x in data["images"] if x["name"] == name)
        return row, [(f["name"], f["version"]) for f in data["findings"] if f["kind"] == "uncompared-version"]

    def test_a_tag_that_names_a_build_is_compared_with_that_builds_releases(self):
        listed = {"1.30.9-trixie": released("2026-09-01"), "1.30.10-trixie": released("2026-10-01", True), "1.30.11-trixie": released("2026-12-01"),
                  "1.30.10": released("2026-09-15"), "1.32.0": released("2026-09-20"), "1.32.0-trixie-perl": released("2026-09-20")}
        row, uncompared = self.image("1.30.9-trixie", listed)
        self.assertEqual(("behind-patch", "1.30.11-trixie", "1.30.11-trixie", "1.30.10-trixie", True, True),
                         (row["status"], row["newest"], row["target"], row["oldestNewer"]["version"], row["security"], row["overdue"]))
        self.assertEqual([], uncompared)
        row, uncompared = self.image("1.30.11-trixie", listed)
        self.assertEqual(("current", "", ""), (row["status"], row["target"], row["due"]))
        self.assertEqual([], uncompared)

    def test_a_version_that_cannot_be_compared_is_a_finding(self):
        listed = {"1.30.10": released("2026-10-01", True)}
        for version in ("1.30.9-trixie", "1.30.9-rc", "1.30.9-alpine3.22", "latest"):
            with self.subTest(version=version):
                row, uncompared = self.image(version, dict(listed, **{} if version == "1.30.9-trixie" else {version: released("2026-09-01")}))
                self.assertEqual(("not-checked", ""), (row["status"], row["due"]))
                self.assertEqual([("public.ecr.aws/nginx/nginx-unprivileged", version)], uncompared)

    def test_an_unclaimed_image_fails_with_its_file_and_line(self):
        self.fails({"tools/a.sh": 'x=1\nP="planted/one:1.0"\ndocker run --rm python:3.12 true\n', "tools/b.py": 'IMAGE = "redis:7"\n',
                    "infra/x.tf": f'\n\nimage = "ghcr.io/planted/two@{self.DIGEST_}"\n', ".github/workflows/x.yml": "services:\n  db:\n    image: postgres\n",
                    "fixtures/P/Dockerfile": f"# one\nRUN a \\\n  b\nFROM node:22@{self.DIGEST_}\n"},
                   "tools/a.sh:2: no family claims the image planted/one", "tools/a.sh:3: no family claims the image python",
                   "tools/b.py:1: no family claims the image redis", "infra/x.tf:3: no family claims the image ghcr.io/planted/two",
                   ".github/workflows/x.yml:3: no family claims the image postgres", "fixtures/P/Dockerfile:4: no family claims the image node")

    def test_an_unclaimed_or_unreadable_action_fails_with_its_file_and_line(self):
        self.fails({self.WORKFLOW: "a:\n  - uses: planted/action@v1\n  - uses: ${{ inputs.action }}\n  - uses: docker://planted/image:2\n"},
                   f"{self.WORKFLOW}:2: no family claims the action planted/action",
                   f"{self.WORKFLOW}:3: this uses: names no action that can be read: ${{{{",
                   f"{self.WORKFLOW}:4: no family claims the image planted/image")

    def test_an_unclaimed_package_manifest_fails_with_its_file_and_line(self):
        planted = ("client/package.json", "tools/requirements.txt", "tools/Other.csproj", "src/global.json", "tools/x/action.yml", "Dockerfile.other")
        self.fails({p: "{}\n" for p in planted}, *(f"{p}:1: no family claims the package manifest {posixpath.basename(p)}" for p in planted))

    def test_only_the_stated_exclusions_leave_a_path_out(self):
        files = {"spikes/x/package.json": "{}\n", "spikes/x/run.sh": 'I="planted/one:1"\n', "tools/a_tests.py": 'I = "planted/one:1"\n'}
        r = self.repo()
        for path, text in files.items():
            r.write(path, text)
        self.assertEqual([], self.inventory(r)["images"])
        r.policy(exclusions=[])
        code, _, err = self.attempt(r)
        self.assertEqual((1, 3), (code, len(err.splitlines())), err)
        r.policy(exclusions=[{"paths": "spikes/*", "reason": ""}])
        code, _, err = self.attempt(r)
        self.assertEqual(2, code)
        self.assertIn("exclusion spikes/*: reason", err)

    def test_the_floor_and_each_other_terraform_version_ci_installs_are_rows(self):
        floor = (ROOT / ".terraform-version").read_text(encoding="utf-8").strip()
        step = "terraform_version: ${{ steps.terraform-floor.outputs.version }}\n"
        for given in ("  terraform_version: 1.17.3\n", "  t: [1.17.3]\n  terraform_version: ${{ matrix.t }}\n", "  T: '1.17.3'\n  terraform_version: ${{ env.T }}\n",
                      "  dotnet-version: 9.0.1\n  version: 1.17.3\n  terraform_version: ${{ matrix.version || steps.terraform-floor.outputs.version }}\n"):
            with self.subTest(given=given):
                r = self.repo()
                r.write(self.WORKFLOW, step + given)
                data = self.inventory(r, release_dates={"hashicorp/terraform": {"1.17.3": released("2026-11-01"), "1.17.4": released("2026-12-20")}})
                rows = {x["name"]: x for x in data["terraformCli"]}
                self.assertEqual({("terraform-floor", floor), ("terraform", "1.17.3")}, self.names(data, "terraformCli"))
                self.assertEqual(("1.17.4", "2027-03-20", "check"), tuple(rows["terraform"][k] for k in ("target", "due", "tier")))
                # The floor is a version hold: only a security release gives it a due date.
                self.assertEqual(("", ""), (rows["terraform-floor"]["target"], rows["terraform-floor"]["due"]))

    def test_a_terraform_version_that_cannot_be_read_fails(self):
        self.fails({self.WORKFLOW: "a:\n  terraform_version: ${{ matrix.gone }}\n  terraform_version: latest\n"
                                   "  terraform_version: ${{ matrix.gone || steps.terraform-floor.outputs.version }}\n"},
                   f"{self.WORKFLOW}:2: which Terraform this installs could not be read: ${{{{ matrix.gone }}}}",
                   f"{self.WORKFLOW}:3: which Terraform this installs could not be read: latest",
                   f"{self.WORKFLOW}:4: which Terraform this installs could not be read: ${{{{ matrix.gone || steps.terraform-floor.outputs.version }}}}")

    def test_a_name_claimed_twice_is_refused(self):
        r = self.repo()
        r.policy(claims=lambda c: dict(c, **{"support-images": c["support-images"] + ["aquasec/trivy"]}))
        code, _, err = self.attempt(r)
        self.assertEqual(2, code)
        self.assertIn("aquasec/trivy is claimed by check-images and support-images", err)

    def test_the_table_has_a_row_for_each(self):
        r = self.repo()
        r.write(self.WORKFLOW, f"  - uses: actions/checkout@{self.SHA} # v7.0.1\n")
        r.write("tools/a.sh", 'M="motoserver/moto:5.2.4"\n')
        out = run("render", "--input", r.input("inventory", self.inventory(r)))[1]
        self.assertIn(f"| actions/checkout | v7.0.1 | ? | not-checked | {self.WORKFLOW} | pinned to {self.SHA} | check | none |", out)
        self.assertIn("| motoserver/moto | 5.2.4 | ? | not-checked | tools/a.sh | unpinned: the tag floats | support | none |", out)
        self.assertRegex(out, r"(?m)^\| terraform-floor \| [\d.]+ \| \? \| not-checked \| \.terraform-version \|")


class Rendering(Case):
    def canned(self):
        r = self.repo()
        r.pin_at("Microsoft.AspNetCore.Authentication.OpenIdConnect", "10.0.12")
        r.pin_at("AWSSDK.S3", "4.0.101.6")
        r.write("docs/adr/0099-planted.md", "Yarp.ReverseProxy 2.3.0 and JsonSchema.Net 8.0.5 ran.\n")
        vul = Advisories.listing(None, True)
        releases = {"latest-sdk": "10.0.402", "latest-runtime": "10.0.13", "latest-release-date": "2026-10-13",
                    "releases": [{"release-version": "10.0.13", "security": True}, {"release-version": "10.0.12", "security": True}]}
        lists = {"Yarp.ReverseProxy": ["2.3.0", "2.4.0"], "JsonSchema.Net": ["8.0.5", "9.4.1"], "AWSSDK.S3": ["4.0.101.6", "4.0.104.4"]}
        data = self.inventory(r, lists, vulnerable=vul, releases=releases)
        return r, r.input("inventory", data), data

    def table(self, path, *extra):
        code, out, err = run("render", "--input", path, *extra)
        self.assertEqual(0, code, err)
        return out

    def test_one_row_per_pin_with_the_precedence_applied(self):
        _, path, data = self.canned()
        out = self.table(path)
        rows = [l for l in out.splitlines() if l.startswith("| ") and not l.startswith("| Pin ") and not l.startswith("| ---")]
        # A row per pin, the SDK's, one per base image (#781), and the Terraform floor's (#2082).
        self.assertEqual(len(data["pins"]) + 1 + len(data["baseImages"]) + len(data["terraformCli"]), len(rows))
        status = {l.split(" | ")[0][2:]: l.split(" | ")[3] for l in rows}
        # Yarp has an advisory and an evidence tie: the advisory outranks. JsonSchema.Net has a tie and
        # a hold: the tie outranks. AWSSDK.S3 is only behind.
        self.assertEqual("advisory", status["Yarp.ReverseProxy"])
        self.assertEqual("blocked-by-evidence", status["JsonSchema.Net"])
        self.assertEqual("behind-patch", status["AWSSDK.S3"])
        self.assertEqual("advisory", status["SDK (global.json)"])
        self.assertIn("security release 10.0.13", out)
        self.assertIn(GHSA, out)

    def test_a_family_out_of_scope_is_not_checked(self):
        _, path, _ = self.canned()
        out = self.table(path, "--families", "aws-sdk")
        self.assertRegex(out, r"\| AWSSDK\.S3 \| [^|]+ \| [^|]+ \| behind-patch \|")
        self.assertRegex(out, r"\| Yarp\.ReverseProxy \| [^|]+ \| [^|]+ \| not-checked \|")

    def test_the_table_is_byte_stable_across_two_renders(self):
        _, path, _ = self.canned()
        self.assertEqual(self.table(path).encode(), self.table(path).encode())


class Inputs(Case):
    def test_an_unreachable_nuget_halts(self):
        r = self.repo()
        r.commit()
        env = dict(os.environ, HTTPS_PROXY="http://127.0.0.1:9", https_proxy="http://127.0.0.1:9", NO_PROXY="", no_proxy="")
        code, out, err = run("inventory", "--repo", str(r.dir), env=env)
        self.assertEqual(3, code, err)
        self.assertIn("halt: nuget.org unreachable", err)
        self.assertEqual("", out)

    def test_the_sdk_row_reports_a_newer_security_release(self):
        rel = {"latest-sdk": "10.0.402", "latest-runtime": "10.0.13", "latest-release-date": "2026-10-13",
               "releases": [{"release-version": "10.0.13", "security": True}]}
        r = self.repo()
        r.pin_at("Microsoft.AspNetCore.Authentication.OpenIdConnect", "10.0.12")
        sdk = self.inventory(r, releases=rel)["sdk"]
        self.assertEqual(("10.0.100", "latestFeature", "advisory", "10.0.13", "10.0.12"),
                         (sdk["floor"], sdk["rollForward"], sdk["status"], sdk["securityRelease"], sdk["frameworkRuntime"]))
        rel["releases"][0]["security"] = False
        self.assertEqual("behind-patch", self.inventory(r, releases=rel)["sdk"]["status"])

    def test_terraform_lock_files_are_rows_only_when_asked(self):
        r = self.repo()
        r.write("infra/envs/a/.terraform.lock.hcl", 'provider "registry.terraform.io/hashicorp/aws" {\n  version     = "6.68.0"\n  constraints = "~> 6.0"\n  hashes = []\n}\n')
        self.assertNotIn("terraform", self.inventory(r))
        data = self.inventory(r, provider_versions={"hashicorp/aws": ["6.68.0", "6.69.1"]}, terraform=True)
        rows = data["terraform"]
        self.assertEqual(["infra/envs/a"], next(f for f in data["families"] if f["id"] == "terraform")["trialScope"])
        self.assertEqual([("infra/envs/a/.terraform.lock.hcl", "hashicorp/aws", "6.68.0", "~> 6.0", "6.69.1", "behind-minor")],
                         [(t["lockFile"], t["provider"], t["pinned"], t["constraints"], t["newest"], t["status"]) for t in rows])

    def test_the_families_command_lists_the_inventory_families(self):
        code, out, _ = run("families")
        self.assertEqual(0, code)
        ids = [f["id"] for f in json.loads(out)]
        self.assertEqual(13, len(ids))
        self.assertEqual("terraform", ids[-1])


if __name__ == "__main__":
    unittest.main()
