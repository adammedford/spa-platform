#!/usr/bin/env python3
"""Test companion for .github/failed_search.py: a loop or a classifier call that reads a failed search
as an empty one fails, its safe form passes, and what could not be read fails too.

Owner: integrator. Built in #2076. Each case builds a throwaway repository, tracks the files it names,
and runs the real check from there with `python3 -I`, as CI's step does. Every repository starts with
one clean script and one clean workflow, because the check fails with none of either to read.

Run: python3 -I .github/failed_search_tests.py
"""

from __future__ import annotations

import pathlib
import re
import subprocess
import sys
import tempfile
import textwrap
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
CHECK = ROOT / ".github" / "failed_search.py"
WORKFLOW = ".github/workflows/ci.yml"
PATH = "/usr/bin:/bin"

LOOP = "a `for` list filled by a search loses its exit status"
CLASSIFIER = "a failed touches.sh is taken as an answer"
FIX = "assign the listing to a variable first, and fail when it fails"


class Repository:
    def __init__(self, test: unittest.TestCase):
        scratch = tempfile.TemporaryDirectory()
        test.addCleanup(scratch.cleanup)
        self.dir = pathlib.Path(scratch.name).resolve()
        self.path = PATH
        self.git("init", "-q", "-b", "main")
        self.write("clean.sh", "echo clean\n")
        self.write(WORKFLOW, "jobs:\n  a:\n    steps:\n      - run: echo clean\n")

    def git(self, *args: str):
        subprocess.run(["git", *args], cwd=self.dir, check=True, capture_output=True,
                       env={"PATH": PATH, "HOME": str(self.dir), "GIT_CONFIG_NOSYSTEM": "1",
                            "GIT_CONFIG_GLOBAL": "/dev/null", "LC_ALL": "C"})

    def write(self, name: str, text: str) -> str:
        path = self.dir / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        self.git("add", name)
        return name

    def check(self) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, "-I", str(CHECK)], cwd=self.dir, capture_output=True, text=True,
                              timeout=60, env={"PATH": self.path, "HOME": str(self.dir)})


class FailedSearchTests(unittest.TestCase):
    def found(self, repository: Repository) -> list[tuple[str, int, str]]:
        """What the check named: each file, line and form. Each finding carries the fix."""
        result = repository.check()
        self.assertIn(result.returncode, (0, 1), result.stdout + result.stderr)
        lines = result.stderr.splitlines()
        if result.returncode == 0:
            self.assertEqual([], lines)
            self.assertRegex(result.stdout, r"^failed-search: pass: \d+ shell scripts and \d+ workflow run blocks\.\n$")
            return []
        self.assertEqual(f"failed-search: fail: {len(lines) - 1} found.", lines[-1])
        found = []
        for line in lines[:-1]:
            match = re.fullmatch(r"failed-search: (\S+):(\d+): ([^:]+): (.*)", line)
            self.assertIsNotNone(match, line)
            self.assertTrue(match[4].startswith(FIX), line)
            found.append((match[1], int(match[2]), match[3]))
        return found

    def in_scripts(self, texts: list[str]) -> list[tuple[str, list[tuple[int, str]]]]:
        """Each text with the lines and forms the check named in it, each a script of one repository."""
        repository = Repository(self)
        scripts = {repository.write(f"s{i}.sh", text): text for i, text in enumerate(texts)}
        found = self.found(repository)
        self.assertLessEqual({file for file, _, _ in found}, set(scripts))
        return [(text, [(line, form) for file, line, form in found if file == name])
                for name, text in scripts.items()]

    def assertNotJudged(self, repository: Repository, *reasons: str):
        result = repository.check()
        self.assertEqual(2, result.returncode, result.stdout + result.stderr)
        self.assertEqual("", result.stdout)
        for reason in ("failed-search: not judged: ", *reasons):
            self.assertIn(reason, result.stderr)

    def test_a_loop_over_a_search_fails(self):
        texts = [f"set -e\n{loop}\necho; done{'; fi' if loop.startswith('if') else ''}\n" for loop in (
            "for x in $(find infra -name '*.tf' -exec dirname {} \\; | sort -u); do",
            "for x in $(git ls-files -- tools); do",
            "for x in $(grep -l a b); do",
            "for x in $(printf '%s\\n' \"$list\" | grep a); do",
            "for x in $(cd infra && find .); do",
            "for x in $(LC_ALL=C git ls-files); do",
            "for x in $(printf '%s' a | xargs grep -l b); do",
            "for x in $(/usr/bin/find .); do",
            "for x in $(basename \"$(git rev-parse HEAD)\"); do",
            "for x in \"$(git ls-files)\"; do",
            "for x in `git ls-files`; do",
            "for x in first $(git ls-files); do",
            "for x in \"$(tr a b < c)\" $(git ls-files); do",
            "for x in $(git ls-files || true); do",
            "for x in \\\n  $(git ls-files); do",
            "for x in $(\n  git ls-files\n); do",
            "for x in $(case a in a) git ls-files ;; esac); do",
            "if true; then for x in $(git ls-files); do",
        )]
        for text, found in self.in_scripts(texts):
            with self.subTest(text=text):
                self.assertEqual([(2, LOOP)], found)

    def test_a_loop_over_a_listing_kept_in_a_variable_passes(self):
        for text, found in self.in_scripts([
            "listed=\"$(find infra | sort)\" || exit 1\nfor x in $listed; do echo; done\n",
            "for x in $(printf '%s\\n' $listed | sort -u); do echo; done\n",
            "for x in $(seq 1 3); do echo; done\n",
            "for x in $(tr '\\t' ' ' < \"$OUT\"); do echo; done\n",
            # A search in the body, or before the loop, fills no list.
            "for x in a b; do git add \"$x\"; done\n",
            "for x in a b\ndo y=$(git ls-files)\ndone\n",
            "for x; do echo \"$(git ls-files)\"; done\n",
            # A word that only names one, or part of a longer word.
            "for x in $(echo git find grep); do echo; done\n",
            "for x in $(legit x; ./find-it; my.git); do echo; done\n",
            "for x in $(list $git); do echo; done\n",
        ]):
            with self.subTest(text=text):
                self.assertEqual([], found)

    def test_a_classifier_whose_failure_is_an_answer_fails(self):
        texts = [f"set -e\n{call}\n" for call in (
            "printf '%s\\n' \"$changed\" | .github/touches.sh build || build=false",
            ".github/touches.sh \"$half\" || answer=\"no\"",
            "bash .github/touches.sh build || build=false",
            "\"$root/.github/touches.sh\" build || build=",
            ".github/touches.sh build > /dev/null 2>&1 || build=false",
            ".github/touches.sh build && build=true || build=false",
            ".github/touches.sh build ||\n  build=false",
            ".github/touches.sh build \\\n  || build=false",
            ".github/touches.sh build || { build=false; }",
        )]
        for text, found in self.in_scripts(texts):
            with self.subTest(text=text):
                self.assertEqual([(2, CLASSIFIER)], found)

    def test_a_classifier_whose_status_is_judged_passes(self):
        for text, found in self.in_scripts([
            ".github/touches.sh build || status=$?\n",
            ".github/touches.sh build || status=\"$?\"\n",
            "found \"the build half\" .github/touches.sh build || build=false\n",
            "printf '%s\\n' \"$changed\" | .github/touches.sh build || {\n  fail \"not searched\"\n}\n",
            ".github/touches.sh build || exit 1\nbuild=false\n",
            ".github/touches.sh build; true || build=false\n",
            "echo .github/touches.sh || build=false\n",
        ]):
            with self.subTest(text=text):
                self.assertEqual([], found)

    def test_what_is_not_a_command_is_not_judged(self):
        bad = "for x in $(git ls-files); do .github/touches.sh a || b=false; done"
        for text, found in self.in_scripts([
            f"# {bad}\n", f"echo a # {bad}\n", f"echo '{bad}'\n", "echo \"for x in \\$(git ls-files); do\"\n",
            f"cat << EOF\n{bad}\nEOF\n", f"cat <<-'EOF'\n{bad}\n\tEOF\n", f"echo $'it\\'s {bad}'\n",
        ]):
            with self.subTest(text=text):
                self.assertEqual([], found)

    def test_what_follows_them_is(self):
        # Each stops where it ends, so the loop after it is read, and on its own line.
        befores = [
            "# it's\n", "echo 'a # b'\n", "echo \"it's\" # \"\n", "cat << EOF\nit's\nEOF\n",
            "cat <<-'A' <<\"B\"\n'\n\tA\n\"\nB\n", "echo $((1 << 3)) ${#x} ${x#\\'} $#\n", "(( x = 1 << 3 ))\n",
            "echo \"${x:-it's}\" ${y:-'}'}\n", "cat <<< it\\'s\n", "case $x in\n  a) echo ;;\nesac\n",
            "echo \"$(echo \"a $(echo ')')\")\"\n", "echo \"`echo 'a'`\"\n", "x=(a 'b c')\n",
        ]
        texts = [f"{before}for x in $(git ls-files); do echo; done\n" for before in befores]
        for before, (_, found) in zip(befores, self.in_scripts(texts)):
            with self.subTest(before=before):
                self.assertEqual([(before.count("\n") + 1, LOOP)], found)

    def test_every_one_is_named_and_not_only_the_first(self):
        repository = Repository(self)
        bad = "for x in $(git ls-files); do echo; done\n"
        repository.write("a.sh", bad + bad)
        repository.write("tools/b.sh", "# b\n.github/touches.sh a || b=false\n")
        self.assertEqual([("a.sh", 1, LOOP), ("a.sh", 2, LOOP), ("tools/b.sh", 2, CLASSIFIER)],
                         self.found(repository))

    def test_which_files_it_reads(self):
        bad = "for x in $(git ls-files); do echo; done\n"
        for name, text, read in (("tools/deep/a.sh", bad, True), ("bin/tool", "#!/bin/bash\n" + bad, True),
                                 (".githooks/pre-push", "#!/bin/sh\n" + bad, True), (".githooks/common", bad, True),
                                 ("notes.md", bad, False), ("tool.py", "#!/usr/bin/env python3\n" + bad, False)):
            with self.subTest(name=name):
                repository = Repository(self)
                repository.write(name, text)
                self.assertEqual([(name, text.count("\n"), LOOP)] if read else [], self.found(repository))
        repository = Repository(self)
        (repository.dir / "untracked.sh").write_text(bad)
        self.assertEqual([], self.found(repository))

    def in_workflow(self, steps: str, name: str = ".github/workflows/other.yml") -> list[int]:
        repository = Repository(self)
        repository.write(name, "jobs:\n  a:\n    steps:\n" + textwrap.indent(textwrap.dedent(steps), "      "))
        return [line for _, line, _ in self.found(repository)]

    def test_each_way_a_workflow_writes_a_run_block_is_read(self):
        loop = "for x in $(git ls-files); do echo; done"
        for steps, line in (
            (f"- run: {loop}\n", 4),
            (f"- name: A\n  run: {loop}\n", 5),
            (f"- run: \"for x in $(git ls-files); do echo \\\"$x\\\"; done\"\n", 4),
            (f"- run: |\n    set -e\n    {loop}\n", 6),
            (f"- name: A\n  run: |-\n\n    set -e\n\n    {loop}\n", 9),
            (f"- run: >  # folded\n    {loop}\n", 5),
            (f"- run:\n    {loop}\n", 5),
            (f"- run: |\n    cat << EOF\n    a\n    EOF\n    {loop}\n- name: B\n", 8),
            (f"- run: echo a\n- run: |\n    {loop}\n", 6),
        ):
            with self.subTest(steps=steps):
                self.assertEqual([line], self.in_workflow(steps))
        self.assertEqual([4], self.in_workflow(f"- run: {loop}\n", ".github/workflows/other.yaml"))

    def test_what_is_not_a_run_block_is_not_read(self):
        loop = "for x in $(git ls-files); do echo; done"
        for steps in (f"- name: \"{loop}\"\n  run: echo\n", f"# run: {loop}\n- run: echo\n",
                      f"- run: |\n    echo\n  # {loop}\n  name: {loop}\n"):
            with self.subTest(steps=steps):
                self.assertEqual([], self.in_workflow(steps))
        self.assertEqual([], self.in_workflow(f"- run: {loop}\n", "docs/other.yml"))

    def test_the_real_workflow_passes_until_it_takes_a_failure_as_an_answer(self):
        # #2069's fault, put back into the step that had it.
        text = (ROOT / WORKFLOW).read_text(encoding="utf-8")
        safe = 'found "the build half" .github/touches.sh build || build=false'
        self.assertEqual(1, text.count(safe))
        repository = Repository(self)
        repository.write(WORKFLOW, text)
        self.assertEqual([], self.found(repository))
        repository.write(WORKFLOW, text.replace(
            safe, 'printf \'%s\\n\' "$changed" | .github/touches.sh build || build=false'))
        line = text[:text.index(safe)].count("\n") + 1
        self.assertEqual([(WORKFLOW, line, CLASSIFIER)], self.found(repository))

    def test_the_documents_job_runs_the_check_and_this_companion(self):
        documents = (ROOT / WORKFLOW).read_text(encoding="utf-8").split("\n  documents:\n", 1)[1]
        documents = re.split(r"\n  [a-z0-9-]+:\n", documents, maxsplit=1)[0]
        for name in ("failed_search_tests.py", "failed_search.py"):
            with self.subTest(name=name):
                self.assertEqual(1, documents.count(f"          python3 -I .github/{name}\n"))

    def test_a_listing_that_fails_is_not_a_clean_tree(self):
        repository = Repository(self)
        fake = repository.dir / "bin"
        fake.mkdir()
        (fake / "git").write_text('#!/bin/sh\nif [ "$1" = ls-files ]; then echo a.sh; exit 128; fi\n'
                                  'exec /usr/bin/git "$@"\n')
        (fake / "git").chmod(0o755)
        repository.path = f"{fake}:{PATH}"
        self.assertNotJudged(repository, "could not list the tracked files")

    def test_outside_a_checkout_nothing_is_judged(self):
        repository = Repository(self)
        (repository.dir / ".git").rename(repository.dir / "not-git")
        self.assertNotJudged(repository, "could not find the checkout")

    def test_a_file_it_cannot_read_is_not_a_clean_one(self):
        for name in ("a.sh", ".githooks/pre-push", ".github/workflows/other.yml"):
            with self.subTest(name=name, how="missing"):
                repository = Repository(self)
                (repository.dir / repository.write(name, "echo\n")).unlink()
                self.assertNotJudged(repository, f"could not read {name}")
            with self.subTest(name=name, how="not UTF-8"):
                repository = Repository(self)
                (repository.dir / repository.write(name, "echo\n")).write_bytes(b"echo \xff\n")
                self.assertNotJudged(repository, f"could not read {name}")

    def test_shell_it_cannot_follow_is_not_clean_shell(self):
        for text, reason in (("echo\necho 'a\n", "a single quote opened on line 2"),
                             ("echo \"a\n", "a double quote opened on line 1"),
                             ("echo $(a\n", "opened on line 1"), ("echo ${a\n", "a parameter expansion"),
                             ("echo $((a\n", "an arithmetic expression"), ("cat << EOF\na\n", "the here-document EOF"),
                             ("cat << EOF", "the here-document EOF"), ("cat << $x\n", "a here-document on line 1")):
            with self.subTest(text=text):
                repository = Repository(self)
                repository.write("a.sh", text)
                self.assertNotJudged(repository, "could not read a.sh", reason)

    def test_with_no_script_or_no_run_block_nothing_was_judged(self):
        repository = Repository(self)
        repository.git("rm", "-q", "-f", "clean.sh")
        self.assertNotJudged(repository, "found no tracked shell script")
        repository = Repository(self)
        repository.git("rm", "-q", "-f", WORKFLOW)
        self.assertNotJudged(repository, "found no `run:` block")


if __name__ == "__main__":
    unittest.main()
