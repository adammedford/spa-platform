#!/usr/bin/env python3
"""The build version a real build stamps into its assembly (ADR-0047 decision 1; #1769). Owner: integrator.

Directory.Build.props's `_SpaStampBuildVersion` target computes each assembly's informational version
from `SpaVersion`, `SpaRevision` and, when no revision is given, the checkout's own commit; the
glossary's Build version is the grammar. `GatewayBuild.Current` reports that string on /readyz, in
the logs and to OpenTelemetry, so what matters is what the compiler wrote and not what a property
evaluated to: the SDK appends its own source revision after evaluation, for one.

Each case copies the build files below into a throwaway tree outside the checkout, adds one project
that prints its own assembly's informational version, runs `dotnet build` on it, runs the assembly
and compares the whole of what it printed. The tree is a git repository of one commit, or a plain
folder. The environment is the caller's without `SpaVersion`, `SpaRevision` and every `GIT_`
variable: MSBuild reads an environment variable as a property, and a `GIT_DIR` from a hook would
point the probe at another repository. The restore reads the analyzer packages from the machine's
package cache, which a build of the solution has filled; CI runs this companion in its Build and
test job, after that job's build.

The line below is both what tools/check.sh reads, whose full mode runs this companion when a change
touches one of these files (#354), and what each tree is given, so the two cannot differ.

Checkout inputs: Directory.Build.props Directory.Packages.props global.json nuget.config .editorconfig .globalconfig BannedSymbols.*.txt

Run: python3 -I tools/build_version_stamp_tests.py
"""

from __future__ import annotations

import os
import pathlib
import shlex
import shutil
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent

INPUTS = next(line for line in __doc__.splitlines() if line.startswith("Checkout inputs:"))
BUILD_FILES = sorted(path.name for pattern in INPUTS.removeprefix("Checkout inputs:").split()
                     for path in ROOT.glob(pattern))

# A relaxed-tier project, by its folder: the strict tier bans the Console it prints through.
PROJECT = "fixtures/Probe/Probe.csproj"
PROJECT_TEXT = ('<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n'
                "  </PropertyGroup>\n</Project>\n")
SOURCE = "fixtures/Probe/Program.cs"
SOURCE_TEXT = """using System.Reflection;

namespace Probe;

internal static class Program
{
    private static void Main() =>
        Console.Out.Write(typeof(Program).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion);
}
"""
# A tracked file no project compiles, so a change to it alone reaches the stamp only through git.
NOTES = "NOTES.md"

COMMIT = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678"


def tool(name: str) -> str:
    found = shutil.which(name)
    if found is None:
        raise AssertionError(f"no {name} on PATH, which every case needs")
    return os.path.realpath(found)


class BuildVersionStamp(unittest.TestCase):

    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        # Resolved, for the reason tools/analyzer_configs_build_tests.py gives.
        self.top = pathlib.Path(tmp.name).resolve()
        self.tree = self.top / "tree"
        self.tree.mkdir()
        self.env = {key: value for key, value in os.environ.items()
                    if key.upper() not in ("SPAVERSION", "SPAREVISION") and not key.startswith("GIT_")}
        self.env.update({"DOTNET_CLI_TELEMETRY_OPTOUT": "1", "DOTNET_NOLOGO": "1",
                         "MSBUILDDISABLENODEREUSE": "1", "DOTNET_CLI_UI_LANGUAGE": "en",
                         "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull})
        for name in BUILD_FILES:
            shutil.copyfile(ROOT / name, self.tree / name)
        for path, text in ((PROJECT, PROJECT_TEXT), (SOURCE, SOURCE_TEXT), (NOTES, "Notes.\n"),
                           (".gitignore", "bin/\nobj/\n")):
            (self.tree / path).parent.mkdir(parents=True, exist_ok=True)
            (self.tree / path).write_text(text, encoding="utf-8")

    def git(self, *args: str, cwd: pathlib.Path | None = None) -> str:
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                              cwd=cwd or self.tree, env=self.env, check=True, capture_output=True,
                              text=True).stdout.strip()

    def commit_tree(self) -> str:
        """Makes the tree a git repository of one commit, and returns that commit."""
        self.git("init", "-q")
        self.git("add", "-A")
        self.git("commit", "-q", "-m", "one")
        return self.git("rev-parse", "HEAD")

    def build(self, *properties: str, path: str | None = None) -> subprocess.CompletedProcess:
        env = self.env if path is None else {**self.env, "PATH": path}
        return subprocess.run([tool("dotnet"), "build", str(self.tree / PROJECT), "-tl:off", "-nodeReuse:false",
                               "-p:UseSharedCompilation=false", *(f"-p:{given}" for given in properties)],
                              cwd=self.tree, env=env, capture_output=True, text=True, check=False)

    def stamp(self, *properties: str, path: str | None = None) -> str:
        """What the built assembly says its informational version is."""
        built = self.build(*properties, path=path)
        output = built.stdout + built.stderr
        self.assertEqual(0, built.returncode, output)
        self.assertIn("0 Warning(s)", output)
        assemblies = list((self.tree / "fixtures/Probe/bin").rglob("Probe.dll"))
        self.assertEqual(1, len(assemblies), assemblies)
        ran = subprocess.run([tool("dotnet"), str(assemblies[0])], env=self.env, capture_output=True,
                             text=True, check=False)
        self.assertEqual(0, ran.returncode, ran.stderr)
        return ran.stdout

    def recording_git(self) -> tuple[str, pathlib.Path]:
        """A PATH whose git records each call and then runs the real one, and the record."""
        calls = self.top / "git-calls"
        shims = self.top / "shims"
        shims.mkdir()
        shim = shims / "git"
        shim.write_text(f'#!/bin/sh\necho "$*" >> {shlex.quote(str(calls))}\nexec {shlex.quote(tool("git"))} "$@"\n')
        shim.chmod(0o755)
        return f"{shims}{os.pathsep}{self.env['PATH']}", calls

    # --- a release version ---

    def test_a_release_version_and_a_commit(self):
        # A repository, so a stamp that took the checkout's commit over the given one would show.
        self.commit_tree()
        for given, expected in ((COMMIT, "1.4.0+a1b2c3d4e5f6"),
                                (f"{COMMIT}-dirty", "1.4.0+a1b2c3d4e5f6.dirty"),
                                (f"{COMMIT[:12].upper()}.dirty", "1.4.0+a1b2c3d4e5f6.dirty")):
            with self.subTest(given=given):
                self.assertEqual(expected, self.stamp("SpaVersion=1.4.0", f"SpaRevision={given}"))

    def test_a_given_revision_that_is_no_commit_fails_the_build(self):
        # A branch's name, or a prefix too short to be the twelve characters the stamp promises.
        for given in ("main", COMMIT[:11]):
            with self.subTest(given=given):
                built = self.build("SpaVersion=1.4.0", f"SpaRevision={given}")
                self.assertNotEqual(0, built.returncode, built.stdout)
                self.assertIn(f"SpaRevision is '{given}'", built.stdout)

    def test_a_release_version_with_the_commit_unset_probes_no_git(self):
        # In a repository with a commit, where the SDK would append its own suffix and a probe would
        # find one to stamp.
        self.commit_tree()
        path, calls = self.recording_git()
        self.assertEqual("1.4.0", self.stamp("SpaVersion=1.4.0", "SpaRevision=unset", path=path))
        self.assertFalse(calls.exists(), calls.read_text() if calls.exists() else "")
        # The control: the same git is the one a build that does probe calls.
        self.stamp("SpaVersion=1.4.0", path=path)
        self.assertTrue(calls.exists(), "the recording git was never called, so the case above shows nothing")

    # --- no release version ---

    def test_a_commit_and_no_release_version(self):
        for given, expected in ((("SpaRevision=" + COMMIT,), "0.0.0-dev+a1b2c3d4e5f6"),
                                ((f"SpaRevision={COMMIT}-dirty",), "0.0.0-dev+a1b2c3d4e5f6.dirty"),
                                (("SpaVersion=unset", "SpaRevision=" + COMMIT), "0.0.0-dev+a1b2c3d4e5f6")):
            with self.subTest(given=given):
                self.assertEqual(expected, self.stamp(*given))

    def test_neither_outside_a_git_checkout(self):
        self.assertEqual("unset", self.stamp())

    def test_neither_in_a_folder_of_some_other_repository(self):
        # The source of an archive unpacked inside a repository that is not its own: that
        # repository's commit is not the build's.
        self.git("init", "-q", cwd=self.top)
        self.git("commit", "-q", "--allow-empty", "-m", "other", cwd=self.top)
        self.assertEqual("unset", self.stamp())

    def test_neither_with_no_git_on_the_path(self):
        self.commit_tree()
        # dotnet, and the shell MSBuild's Exec task starts by name. macOS keeps git beside the
        # system's own tools, so no directory of the real PATH can be left out instead.
        only = self.top / "no-git"
        only.mkdir()
        for name in ("dotnet", "sh"):
            (only / name).symlink_to(tool(name))
        self.assertIsNone(shutil.which("git", path=str(only)))
        self.assertEqual("unset", self.stamp(path=str(only)))

    def test_neither_before_the_first_commit(self):
        self.git("init", "-q")
        self.assertEqual("unset", self.stamp())

    # --- the checkout's own commit ---

    def test_a_checkout_stamps_its_commit_and_whether_its_tracked_files_differ(self):
        head = self.commit_tree()[:12]
        self.assertEqual(f"0.0.0-dev+{head}", self.stamp())

        # An untracked file is not a tracked file that differs, nor is one rewritten as it was.
        (self.tree / "scratch.txt").write_text("scratch\n")
        os.utime(self.tree / NOTES, (1, 1))
        self.assertEqual(f"0.0.0-dev+{head}", self.stamp())

        (self.tree / NOTES).write_text("Notes, changed.\n")
        self.assertEqual(f"0.0.0-dev+{head}.dirty", self.stamp())
        self.git("add", NOTES)
        self.assertEqual(f"0.0.0-dev+{head}.dirty", self.stamp())
        self.assertEqual(f"1.4.0+{head}.dirty", self.stamp("SpaVersion=1.4.0"))


if __name__ == "__main__":
    unittest.main()
