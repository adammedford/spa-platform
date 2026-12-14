#!/usr/bin/env python3
"""Every central pin is the floor of its package in every restore graph (#1645). Owner: integrator.

#1645 came from the image scan (#779): `Microsoft.Bcl.Cryptography` 10.0.2, which IdentityModel
8.19.2 asks for, carries CVE-2026-128145, and no project references it, so a `PackageVersion` alone
did not move it. `CentralPackageTransitivePinningEnabled` in Directory.Packages.props makes each
`PackageVersion` the version of that package wherever it is only transitive, and NuGet refuses a pin
below what a dependency asks for with NU1109 rather than downgrade
(https://learn.microsoft.com/en-us/nuget/consume-packages/central-package-management#transitive-pinning).
Nothing in the build reads the resolved graph, so dropping the switch, or the pin, builds green and
puts the vulnerable version back in the gateway's and the mock API's images, which only CI's image
scan would see.

The cases restore the solution in the checkout they run in, the working tree and not a commit, and
read each solution project's obj/project.assets.json, the file restore writes
(https://learn.microsoft.com/en-us/nuget/reference/msbuild-targets#restore-outputs), whose
`libraries` keys are `<id>/<version>`:

- every package a `PackageVersion` names resolves at or above that version in every graph that has
  it, so the transitive-pinning switch holds for every pin;
- each package `ADVISORY_FLOORS` names resolves at or above its fixed version in every graph that has
  it, and in the gateway's and the mock API's, the two images the scan reads, so lowering the pin
  itself is caught.

A solution that lists no project, or a props file that names no `PackageVersion`, fails with a
discovery diagnostic rather than leaving the cases nothing to read, and both are read by each
element's local name, so a root written with an `xmlns` still finds them (#1647). A failed restore
fails the cases rather than skipping them. Restore needs the .NET SDK and NuGet's
sources or its local cache.

Checkout inputs: Directory.Packages.props Directory.Build.props global.json nuget.config SpaPlatform.slnx *.csproj

Run: python3 -I tools/restore_floor_tests.py
"""

from __future__ import annotations

import json
import pathlib
import re
import subprocess
import unittest
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parent.parent
PROPS = ROOT / "Directory.Packages.props"
SOLUTION = ROOT / "SpaPlatform.slnx"

# A package held above what its dependants ask for because of an advisory, with the first fixed
# version: the floor a change to the pin itself may not go under.
ADVISORY_FLOORS = {
    # CVE-2026-128145 (HIGH) in 10.0.2, fixed in 10.0.16 (#1645).
    "Microsoft.Bcl.Cryptography": "10.0.16",
}
# The projects whose published trees the images carry, which must resolve each advisory package.
IMAGE_PROJECTS = ("src/Gateway/Gateway.csproj", "fixtures/MockApi/MockApi.csproj")

RESTORE: subprocess.CompletedProcess | None = None


def setUpModule():
    global RESTORE
    RESTORE = subprocess.run(["dotnet", "restore", str(SOLUTION)], cwd=ROOT, capture_output=True,
                             text=True, check=False)


def version(text: str) -> tuple[tuple[int, ...], int]:
    """A NuGet version as numbers, then 0 for a prerelease and 1 for a release, so 10.0.16-rc.1
    orders below 10.0.16, as NuGet orders it."""
    release, _, suffix = text.partition("-")
    return tuple(int(part) for part in release.split(".")), 0 if suffix else 1


class DiscoveryError(AssertionError):
    """The solution named no project, or the props file no pin, so the cases would read nothing
    and pass (#1647)."""


def elements(root: ET.Element, name: str) -> list[ET.Element]:
    """Every element under root whose local name is name, in any XML namespace or none: a root
    written `<Solution xmlns="...">` names its children `{...}Project`, which iter("Project")
    does not match (#1647). ElementTree writes a namespaced tag as `{uri}local`:
    https://docs.python.org/3/library/xml.etree.elementtree.html#parsing-xml-with-namespaces"""
    return [item for item in root.iter() if item.tag.rpartition("}")[2] == name]


def pins(text: str | None = None) -> dict[str, str]:
    """The central pins: Directory.Packages.props's, or those of the props text given."""
    source = PROPS.name if text is None else "the props file given"
    root = ET.fromstring(PROPS.read_text() if text is None else text)
    found = {item.get("Include"): item.get("Version") for item in elements(root, "PackageVersion")}
    if not found:
        raise DiscoveryError(f"pin discovery found no PackageVersion in {source}: "
                             "the every-pin case would hold no floor and pass")
    return found


def projects(text: str | None = None) -> list[str]:
    """The project paths the solution lists: SpaPlatform.slnx, or the solution text given."""
    source = SOLUTION.name if text is None else "the solution given"
    root = ET.fromstring(SOLUTION.read_text() if text is None else text)
    found = [item.get("Path") for item in elements(root, "Project")]
    if not found:
        raise DiscoveryError(f"solution discovery found no projects in {source}: "
                             "every case would read no restore graph and pass")
    return found


def resolved(project: str) -> dict[str, str]:
    """The package versions project's restore resolved, by id, case-folded."""
    assets = ROOT / pathlib.Path(project).parent / "obj" / "project.assets.json"
    libraries = json.loads(assets.read_text())["libraries"]
    found = {}
    for key, value in libraries.items():
        if value.get("type") == "package":
            pid, _, ver = key.partition("/")
            found[pid.lower()] = ver
    return found


class Case(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        self.assertIsNotNone(RESTORE)
        self.assertEqual(0, RESTORE.returncode,
                         "dotnet restore failed:\n" + (RESTORE.stdout + RESTORE.stderr)[-3000:])

    def below(self, floors: dict[str, str]) -> list[str]:
        found = []
        for project in projects():
            graph = resolved(project)
            for pid, floor in floors.items():
                got = graph.get(pid.lower())
                if got is not None and version(got) < version(floor):
                    found.append(f"{project}: {pid} {got}, below {floor}")
        return found


class EveryPinIsTheFloor(Case):
    def test_every_package_version_is_the_floor_in_every_graph(self):
        self.assertEqual([], self.below(pins()))


class AdvisoryFloors(Case):
    def test_each_advisory_package_resolves_at_its_fixed_version_or_later(self):
        self.assertEqual([], self.below(ADVISORY_FLOORS))

    def test_the_image_projects_resolve_each_advisory_package(self):
        missing = [f"{project}: no {pid}" for project in IMAGE_PROJECTS
                   for pid in ADVISORY_FLOORS if pid.lower() not in resolved(project)]
        self.assertEqual([], missing)


class SolutionDiscovery(unittest.TestCase):
    """What the solution reader finds, from solutions written here, without a restore (#1647)."""

    def test_a_solution_with_no_projects_fails_with_a_discovery_diagnostic(self):
        with self.assertRaisesRegex(AssertionError, r"solution discovery found no projects"):
            projects("<Solution>\n  <Folder Name=\"/src/\" />\n</Solution>\n")

    def test_a_namespaced_solution_discovers_its_projects(self):
        text = ('<Solution xmlns="http://schemas.microsoft.com/developer/msbuild/2003">\n'
                '  <Folder Name="/src/">\n    <Project Path="src/A/A.csproj" />\n  </Folder>\n'
                '  <Project Path="tests/B/B.csproj" />\n</Solution>\n')
        self.assertEqual(["src/A/A.csproj", "tests/B/B.csproj"], projects(text))

    def test_the_solution_lists_the_image_projects(self):
        missing = [project for project in IMAGE_PROJECTS if project not in projects()]
        self.assertEqual([], missing)

    def test_a_props_file_with_no_pins_fails_with_a_discovery_diagnostic(self):
        with self.assertRaisesRegex(AssertionError, r"pin discovery found no PackageVersion"):
            pins("<Project>\n  <ItemGroup />\n</Project>\n")

    def test_a_namespaced_props_file_discovers_its_pins(self):
        text = ('<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">\n'
                '  <ItemGroup>\n    <PackageVersion Include="A" Version="1.2.3" />\n'
                '  </ItemGroup>\n</Project>\n')
        self.assertEqual({"A": "1.2.3"}, pins(text))


if __name__ == "__main__":
    unittest.main()
