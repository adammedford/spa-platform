#!/usr/bin/env python3
"""Test companion for tools/dependency_watch.py and .github/workflows/dependency-watch.yml (#2083).

Owner: integrator. The shape is D-3's in docs/dependencies.md: the real script and the real
tools/pins_inventory.py, run as subprocesses against a small repository built here, with doubles for
gh, curl and docker alone on PATH. No case reaches GitHub, a registry or Docker, and none reads this
checkout's own pins, which move.

The gh double keeps the issues in a file, so a second run reads what the first one wrote, and records
each write. The curl, docker and gh reads are answered from a table by a word of their arguments; an
argument no answer matches fails, as a source that is down does.

The cases run at the same time on the threads of tools/companion_runner.py.

Run: python3 -I tools/dependency_watch_tests.py
"""

from __future__ import annotations

import importlib.util
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "tools" / "dependency_watch.py"
WORKFLOW = ROOT / ".github" / "workflows" / "dependency-watch.yml"
spec = importlib.util.spec_from_file_location("dependency_watch", SCRIPT)
watch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watch)
spec = importlib.util.spec_from_file_location("companion_runner", ROOT / "tools" / "companion_runner.py")
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

NOW = "2026-12-30T05:23:00Z"
LATER = "2026-12-31T05:23:00Z"
OLD, MID, NEW = ("sha256:" + c * 64 for c in "abc")
COMMIT = "c" * 40
ASPNET = "mcr.microsoft.com/dotnet/aspnet"
OIDC = "Microsoft.AspNetCore.Authentication.OpenIdConnect"

# Alone on PATH as gh, curl and docker. $DOUBLES holds answers.json, {word: answer}, issues.json and calls.
DOUBLE = f"""#!{sys.executable} -I
import json, os, pathlib, sys
home, args = pathlib.Path(os.environ["DOUBLES"]), sys.argv[1:]
name, issues = pathlib.Path(sys.argv[0]).name, json.loads((home / "issues.json").read_text())
if name == "gh" and "--method" in args:
    method, path = args[args.index("--method") + 1], next(a for a in args if a.startswith("repos/"))
    if os.environ.get("GH_REFUSES", "-") in path: sys.exit("gh: HTTP 403")
    body = json.load(sys.stdin)
    with open(home / "calls", "a") as calls: calls.write(json.dumps([method, path, body]) + "\\n")
    if path.endswith("/issues"):
        issues.append({{"number": 900, "user": {{"login": "github-actions[bot]"}}, "author_association": "NONE", **body}})
        print(json.dumps({{"number": 900}}))
    elif method == "PATCH":
        next(i for i in issues if i["number"] == int(path.split("/")[-1]))["body"] = body["body"]
    (home / "issues.json").write_text(json.dumps(issues))
elif name == "gh" and any("/issues?" in a for a in args):
    if os.environ.get("GH_REFUSES") == "list": sys.exit("gh: HTTP 502")
    print(json.dumps([issues]))
else:
    for word, answer in json.loads((home / "answers.json").read_text()).items():
        if any(word in a for a in args):
            print(answer if isinstance(answer, str) else json.dumps(answer)); sys.exit(0)
    sys.exit(f"{{name}}: no answer for {{args}}")
"""


def policy(**changes) -> dict:
    tiers = {f["id"]: "shipped" for f in watch.pins.ALL_FAMILIES}
    tiers.update({"actions": "check", "check-images": "check", "support-images": "support", "terraform-cli": "check", "terraform": "check"})
    return {"about": "a test's", "deadlines": {"shipped": {"security": 14, "other": 90}, "check": {"security": 14, "other": 90},
                                               "support": {"security": 30, "other": 180}},
            "families": tiers, "sdkMajor": [OIDC], "holds": [], "extensions": [],
            "claims": {"base-images": [ASPNET], "actions": ["actions/checkout"], "check-images": ["aquasec/trivy"], "support-images": []},
            "exclusions": [], **changes}


class Case:
    def __init__(self, test: unittest.TestCase, files: dict | None = None):
        scratch = tempfile.TemporaryDirectory()
        test.addCleanup(scratch.cleanup)
        self.test, self.dir = test, pathlib.Path(scratch.name).resolve()
        self.repo, self.bin, self.inputs = self.dir / "repo", self.dir / "bin", self.dir / "inputs"
        for folder in (self.repo, self.bin, self.inputs):
            folder.mkdir()
        for name in ("gh", "curl", "docker"):
            (self.bin / name).write_text(DOUBLE)
            (self.bin / name).chmod(0o755)
        (self.bin / "git").symlink_to(subprocess.run(["which", "git"], capture_output=True, text=True, check=True).stdout.strip())
        self.keep("issues.json", [])
        self.keep("answers.json", {})
        tree = {
            "Directory.Packages.props": f'<Project><ItemGroup Label="App">\n<PackageVersion Include="{OIDC}" Version="10.0.12" />\n'
                                        '<PackageVersion Include="Yarp.ReverseProxy" Version="2.3.0" />\n</ItemGroup></Project>\n',
            "global.json": '{"sdk": {"version": "10.0.100", "rollForward": "latestFeature"}}\n',
            ".terraform-version": "1.11.0\n",
            "SpaPlatform.slnx": '<Solution><Project Path="src/App/App.csproj" /></Solution>\n',
            "src/App/App.csproj": f'<Project><ItemGroup><PackageReference Include="{OIDC}" /><PackageReference Include="Yarp.ReverseProxy" /></ItemGroup></Project>\n',
            "src/App/Dockerfile": f"FROM {ASPNET}:10.0@{OLD} AS final\n",
            ".github/workflows/ci.yml": f"steps:\n  - uses: actions/checkout@{COMMIT} # v4.1.0\n",
            "infra/.terraform.lock.hcl": 'provider "registry.terraform.io/hashicorp/aws" {\n  version = "6.68.0"\n}\n',
            "tools/scan.sh": f'IMAGE="aquasec/trivy:0.76.0@{OLD}"\n',
            "tools/dependency_policy.json": json.dumps(policy()), **(files or {})}
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        self.commit(tree)

    def commit(self, files: dict):
        for path, text in files.items():
            (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
            (self.repo / path).write_text(text)
        git = ["git", "-C", str(self.repo), "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
        subprocess.run([*git, "add", "-A"], check=True)
        subprocess.run([*git, "commit", "-q", "-m", "a tree"], check=True)

    def keep(self, name: str, value):
        (self.dir / name).write_text(json.dumps(value))

    def given(self, **changes):
        """The files gather leaves: every source read, and a change or two. None takes one away."""
        def release(day, security=False):
            return {"published": day, "security": security}
        files = {
            "versions": {OIDC: ["10.0.12", "10.0.13", "10.0.16"], "Yarp.ReverseProxy": ["2.3.0"]},
            "provider-versions": {"hashicorp/aws": ["6.68.0", "6.75.0"]},
            "release-dates": {OIDC: {"10.0.13": release("2026-10-13", True), "10.0.16": release("2026-12-08", True)},
                              "Yarp.ReverseProxy": {}, "hashicorp/aws": {"6.75.0": release("2026-12-03")},
                              "hashicorp/terraform": {"v1.11.0": release("2025-02-27"), "v1.17.3": release("2026-12-02")},
                              "actions/checkout": {"v4.1.0": release("2026-01-01")}, "aquasec/trivy": {"v0.77.0": release("2026-12-01")}},
            "digests": {f"{ASPNET}:10.0": {"digest": OLD, "published": "2026-11-20"}},
            "advisories": [],
            "releases": {"latest-sdk": "10.0.401", "latest-runtime": "10.0.12", "latest-release-date": "2026-09-08",
                         "releases": [{"release-version": "10.0.12", "release-date": "2026-09-08", "security": True}]}}
        files.update({k.replace("_", "-"): v for k, v in changes.items()})
        for name, value in files.items():
            path = self.inputs / f"{name}.json"
            path.unlink(missing_ok=True)
            if value is not None:
                path.write_text(value if isinstance(value, str) else json.dumps(value))

    def run(self, *args: str, status: int = 0, **env) -> subprocess.CompletedProcess:
        done = subprocess.run([sys.executable, "-I", str(SCRIPT), *args, "--repo", str(self.repo)], capture_output=True, text=True, timeout=120,
                              env={"PATH": str(self.bin), "DOUBLES": str(self.dir), "HOME": str(self.dir), "GIT_CONFIG_NOSYSTEM": "1", **env})
        self.test.assertEqual(status, done.returncode, done.stdout + done.stderr)
        return done

    def report(self, now: str = NOW, status: int = 0, **env) -> list:
        """Runs report and returns the writes it made to GitHub."""
        (self.dir / "calls").unlink(missing_ok=True)
        self.last = self.run("report", "--inputs", str(self.inputs), "--now", now, status=status, **env)
        calls = self.dir / "calls"
        return [json.loads(line) for line in calls.read_text().splitlines()] if calls.exists() else []

    def body(self) -> str:
        return json.loads((self.dir / "issues.json").read_text())[-1]["body"]

    def row(self, name: str) -> str:
        found = [line for line in self.body().splitlines() if line.startswith(f"| `{name}")]
        self.test.assertEqual(1, len(found), f"{name}: {found}")
        return found[0]


class IssueTests(unittest.TestCase):
    def test_a_first_run_opens_the_issue_a_second_moves_only_the_time_and_a_newer_version_adds_one_comment(self):
        case = Case(self)
        case.given()
        writes = case.report()
        self.assertEqual([("POST", "repos/{owner}/{repo}/issues", watch.TITLE)], [(m, p, b["title"]) for m, p, b in writes])
        first = case.body()
        self.assertIn(f"Read at {NOW}, at commit ", first)
        self.assertIn(f"| `{OIDC}` | `10.0.12` | `10.0.16` | behind-patch | shipped | 2026-10-27, security, overdue |", first)

        writes = case.report(LATER)
        self.assertEqual([("PATCH", "repos/{owner}/{repo}/issues/900")], [(m, p) for m, p, _ in writes])
        self.assertEqual(first.replace(NOW, LATER), case.body())

        case.given(versions={OIDC: ["10.0.12", "10.0.13", "10.0.16"], "Yarp.ReverseProxy": ["2.3.0", "2.4.0"]},
                   release_dates={**json.loads((case.inputs / "release-dates.json").read_text()),
                                  "Yarp.ReverseProxy": {"2.4.0": {"published": "2026-12-31", "security": False}}})
        writes = case.report(LATER)
        self.assertEqual(["POST", "PATCH"], [m for m, _, _ in writes])
        self.assertEqual("repos/{owner}/{repo}/issues/900/comments", writes[0][1])
        self.assertEqual(["- `Yarp.ReverseProxy`: newest `2.3.0` to `2.4.0`, status `current` to `behind-minor`, due `none` to `2027-03-31`."],
                         writes[0][2]["body"].splitlines()[2:])

    def test_a_row_that_only_becomes_overdue_adds_no_comment(self):
        case = Case(self)
        case.given()
        case.report()
        self.assertNotIn("overdue", case.row("aquasec/trivy"))
        self.assertEqual(["PATCH"], [m for m, _, _ in case.report("2027-03-02T05:23:00Z")])
        self.assertIn("2027-03-01, overdue", case.row("aquasec/trivy"))

    def test_a_row_that_comes_or_goes_is_a_change(self):
        case = Case(self)
        case.given()
        case.report()
        case.commit({"tools/scan.sh": "echo none\n"})
        comment = case.report()[0][2]["body"]
        self.assertEqual(["- `aquasec/trivy` is gone."], comment.splitlines()[2:])

    def test_only_the_trusted_open_issue_with_the_exact_title_is_rewritten(self):
        def issue(number, **changes):
            return {"number": number, "title": watch.TITLE, "body": "theirs", "user": {"login": "someone"}, "author_association": "NONE", **changes}
        case = Case(self)
        case.given()
        case.keep("issues.json", [issue(1), issue(2, author_association="CONTRIBUTOR"), issue(3, title=watch.TITLE + "s", author_association="OWNER"),
                                  issue(4, author_association="OWNER", pull_request={})])
        self.assertEqual([("POST", "repos/{owner}/{repo}/issues")], [(m, p) for m, p, _ in case.report()])
        case.keep("issues.json", [issue(9, author_association="OWNER"), issue(7, user={"login": watch.BOT})])
        writes = case.report()
        self.assertEqual({"repos/{owner}/{repo}/issues/7/comments", "repos/{owner}/{repo}/issues/7"}, {p for _, p, _ in writes})
        self.assertIn("could not be compared", writes[0][2]["body"])

    def test_the_body_says_it_is_report_only_and_a_run_passes_with_rows_overdue(self):
        case = Case(self)
        case.given()
        case.report()
        self.assertIn("**1 overdue, 0 not read, of 8.** This job is report-only", case.body())

    def test_an_unrecognised_dependency_is_shown_and_passes(self):
        case = Case(self, {"tools/new.sh": f'X="ghcr.io/someone/new:1.0@{OLD}"\n'})
        case.given()
        case.report()
        self.assertIn("- `tools/new.sh:1: no family claims the image ghcr.io/someone/new`", case.body())

    def test_an_inventory_that_prints_nothing_leaves_the_issue_as_it_was_and_fails(self):
        case = Case(self, {"tools/dependency_policy.json": "{"})
        case.given()
        self.assertEqual([], case.report(status=1))
        self.assertIn("dependency-watch: fail: the inventory exited 2", case.last.stderr)

    def test_a_read_or_a_write_github_refuses_fails(self):
        for refused in ("list", "/issues"):
            with self.subTest(refused):
                case = Case(self)
                case.given()
                self.assertEqual([], case.report(status=1, GH_REFUSES=refused))

    def test_a_comment_that_fails_leaves_the_old_values_to_compare_with(self):
        case = Case(self)
        case.given()
        case.report()
        before = case.body()
        case.given(versions={OIDC: ["10.0.12"], "Yarp.ReverseProxy": ["2.3.0"]})
        case.report(status=1, GH_REFUSES="/comments")
        self.assertEqual(before, case.body())

    def test_a_tags_deadline_counts_from_the_oldest_digest_it_named_since_the_pinned_one(self):
        case = Case(self)
        for digest, made, now in ((OLD, "2026-11-20", NOW), (MID, "2026-12-31", LATER), (NEW, "2027-01-20", "2027-01-21T05:00:00Z")):
            case.given(digests={f"{ASPNET}:10.0": {"digest": digest, "published": made}})
            case.report(now)
        self.assertIn("| `sha256:cccccccccccc` | moved | shipped | 2027-03-31 |", case.row(ASPNET))
        # Taking the newest one clears what came before it.
        case.commit({"src/App/Dockerfile": f"FROM {ASPNET}:10.0@{NEW} AS final\n"})
        case.report("2027-01-22T05:00:00Z")
        self.assertIn("| current | shipped | none |", case.row(ASPNET))
        self.assertEqual({f"{ASPNET}:10.0": {NEW: "2027-01-20"}}, watch.read_state(case.body())["digests"])

    def test_a_body_over_githubs_limit_is_not_posted(self):
        case = Case(self, {f"tools/s{n}.sh": f'X="ghcr.io/someone/{"n" * 90}{n}:1.0@{OLD}"\n' for n in range(200)})
        case.given()
        self.assertEqual([], case.report(status=1))
        self.assertIn("over GitHub's 65536", case.last.stderr)


class NotReadTests(unittest.TestCase):
    def test_a_source_not_read_shows_as_not_read_and_never_as_current(self):
        case = Case(self)
        for name, change, rows in (
            ("nuget.org", {"versions": {OIDC: ["10.0.12"]}}, ["Yarp.ReverseProxy"]),
            ("a registry", {"digests": {}}, [ASPNET]),
            ("the providers", {"provider_versions": None}, ["hashicorp/aws"]),
            ("GitHub's releases", {"release_dates": {OIDC: {}, "Yarp.ReverseProxy": {}}}, ["actions/checkout", "aquasec/trivy", "terraform-floor"]),
            ("the .NET index", {"releases": None}, [".NET runtime"]),
            ("the .NET index, broken", {"releases": "{"}, [".NET runtime"]),
            ("the advisories", {"advisories": None, "release_dates": {}}, ["Yarp.ReverseProxy", "actions/checkout", ASPNET])):
            with self.subTest(name):
                case.given(**change)
                case.report()
                for row in rows:
                    self.assertRegex(case.row(row), r"\| not read \| \w+ \| not read \|$")

    def test_a_newer_release_with_no_date_has_an_unread_due_date(self):
        case = Case(self)
        case.given(release_dates={})
        case.report()
        self.assertIn("| `10.0.16` | behind-patch | shipped | not read |", case.row(OIDC))

    def test_the_two_sources_that_hide_a_deadline_are_named(self):
        case = Case(self)
        case.given(advisories=None, releases=None)
        case.report()
        self.assertIn("## Sources not read", case.body())
        for text in watch.SOURCES.values():
            self.assertIn(f"- {text}", case.body())

    def test_with_no_input_at_all_every_row_is_not_read(self):
        case = Case(self)
        case.report()
        self.assertIn("**0 overdue, 8 not read, of 8.**", case.body())


class UntrustedTests(unittest.TestCase):
    PLANTED = "9.9.9`@someone fixes #1 <b> --> | https://example.invalid \n## x"

    def test_no_text_from_outside_is_a_mention_a_reference_or_markup(self):
        case = Case(self)
        case.given()
        case.report()
        releases = json.loads((case.inputs / "releases.json").read_text())
        case.given(releases={**releases, "latest-runtime": self.PLANTED})
        writes = case.report()
        self.assertEqual(2, len(writes))
        for _, _, sent in writes:
            text = sent["body"]
            self.assertIn("9.9.9??someone fixes ?1 ?b? --? ? https://example.invalid ??? x", text)
            visible = re.sub(r"`[^`\n]*`", "", text.split("<!--")[0])
            for bad in ("someone", "@", "fixes", "<b>", "example.invalid", "## x"):
                self.assertNotIn(bad, visible)
        self.assertEqual(1, case.body().count("-->"))
        self.assertIsNotNone(watch.read_state(case.body()))

    def test_the_state_survives_hyphens_and_a_changed_line_ending(self):
        state = {"rows": {"a--b -->": ["1", "2", "3", "4"]}, "digests": {}}
        text = watch.write_state(state)
        self.assertEqual(1, text.count("-->"))
        self.assertEqual(state, watch.read_state(f"x\r\n{text}\r\n"))


class GatherTests(unittest.TestCase):
    def answers(self) -> dict:
        def page(*versions):
            return {"upper": versions[-1][0], "items": [{"catalogEntry": {"version": v, "published": d + "T10:00:00Z", "listed": on}} for v, d, on in versions]}
        def release(tag, day, **more):
            return {"tag_name": tag, "published_at": day + "T10:00:00Z", "draft": False, "prerelease": False, **more}
        def advisory(name, fixed):
            return {"ghsa_id": "GHSA-aaaa-bbbb-cccc", "severity": "low", "html_url": "", "vulnerabilities": [
                {"package": {"name": name}, "vulnerable_version_range": f"< {fixed}", "first_patched_version": fixed}]}
        return {
            "microsoft.aspnetcore.authentication.openidconnect/index.json": {"items": [
                {"@id": "https://api.nuget.org/old", "upper": "9.0.1"},
                {"@id": "https://api.nuget.org/page2", "upper": "11.0.1"}]},
            "https://api.nuget.org/page2": page(("10.0.12", "2026-09-08", True), ("10.0.13", "2026-10-13", True), ("10.0.14", "1900-01-01", False), ("11.0.1", "2026-12-08", True)),
            "yarp.reverseproxy/index.json": {"items": [page(("2.3.0", "2026-01-01", True), ("2.3.1", "2026-05-01", True), ("2.3.2+build", "2026-06-01", True))]},
            "/10.0/releases.json": {"releases": [{"release-version": "10.0.13", "release-date": "2026-10-13", "security": True}]},
            "ecosystem=nuget": [[advisory("yarp.reverseproxy", "2.3.1")]],
            "ecosystem=actions": [[advisory("actions/checkout", "4.1.1")]], "ecosystem=go": [[]],
            "repos/actions/checkout/releases": [[release("v4.2.0", "2026-03-01"), release("v4.1.0", "2026-01-01")], [release("v5.0.0", "2026-04-01", prerelease=True)]],
            "repos/aquasecurity/trivy/releases": [[release("v0.77.0", "2026-12-01")]],
            "repos/hashicorp/terraform/releases": [[release("v1.17.3", "2026-12-02")]],
            "repos/hashicorp/terraform-provider-aws/releases": [[release("v6.75.0", "2026-12-03")]],
            f"{ASPNET}:10.0": {"manifest": {"digest": NEW}, "image": {"linux/amd64": {"created": "2026-12-14T23:00:00Z"}, "linux/arm64": {"created": "2026-12-15T01:00:00Z"}}}}

    def gather(self, answers: dict) -> tuple:
        case = Case(self)
        case.keep("answers.json", answers)
        done = case.run("gather", "--out", str(case.inputs))
        return case, done.stderr, {p.stem: json.loads(p.read_text()) for p in case.inputs.iterdir()}

    def test_it_writes_what_the_inventory_reads(self):
        case, stderr, got = self.gather(self.answers())
        self.assertEqual("", stderr)
        self.assertEqual({OIDC: ["10.0.12", "10.0.13", "11.0.1"], "Yarp.ReverseProxy": ["2.3.0", "2.3.1", "2.3.2"]}, got["versions"])
        security = {k: [v for v, r in found.items() if r["security"]] for k, found in got["release-dates"].items()}
        self.assertEqual({OIDC: ["10.0.13"], "Yarp.ReverseProxy": ["2.3.1"], "actions/checkout": ["v4.2.0"], "aquasec/trivy": [],
                          "hashicorp/terraform": [], "hashicorp/aws": []}, security)
        self.assertEqual({"v4.2.0": {"published": "2026-03-01", "security": True}, "v4.1.0": {"published": "2026-01-01", "security": False}},
                         got["release-dates"]["actions/checkout"])
        self.assertEqual({"hashicorp/aws": ["v6.75.0"]}, got["provider-versions"])
        self.assertEqual({f"{ASPNET}:10.0": {"digest": NEW, "published": "2026-12-15"}}, got["digests"])
        case.report()
        self.assertNotIn("not read |", case.body())

    SOURCES = (("yarp.reverseproxy", ["Yarp.ReverseProxy"]), ("https://api.nuget.org/page2", [OIDC]), ("repos/actions/checkout", ["actions/checkout"]),
               ("repos/hashicorp/terraform-provider-aws", ["hashicorp/aws"]), ("repos/hashicorp/terraform/", ["terraform-floor"]),
               (ASPNET, [ASPNET]), ("ecosystem=go", ["Yarp.ReverseProxy", "actions/checkout"]), ("/10.0/releases.json", [".NET runtime"]))

    def each_source(self, change):
        for word, rows in self.SOURCES:
            with self.subTest(source=word):
                answers = self.answers()
                change(answers, next(k for k in answers if word in k))
                case, stderr, _ = self.gather(answers)
                self.assertIn("dependency-watch: not read: ", stderr)
                case.report()
                for row in rows:
                    self.assertRegex(case.row(row), r"\| not read \|$")

    def test_each_source_that_does_not_answer_leaves_its_row_not_read(self):
        self.each_source(lambda answers, key: answers.pop(key))

    def test_each_source_that_answers_in_another_form_leaves_its_row_not_read(self):
        self.each_source(lambda answers, key: answers.update({key: {"items": [{}], "manifest": 1}}))

    def test_a_page_on_another_host_is_not_fetched(self):
        answers = self.answers()
        answers["microsoft.aspnetcore.authentication.openidconnect/index.json"]["items"][1]["@id"] = "https://example.invalid/page2"
        answers["https://example.invalid"] = answers["https://api.nuget.org/page2"]
        _, stderr, got = self.gather(answers)
        self.assertIn("the answer names a page on another host", stderr)
        self.assertNotIn(OIDC, got["versions"])

    def test_an_image_with_no_known_source_is_said_to_have_none(self):
        case = Case(self, {"tools/dependency_policy.json": json.dumps(policy(claims={**policy()["claims"], "support-images": ["someone/new"]})),
                           "tools/new.sh": f'X="someone/new:1.0@{OLD}"\n'})
        case.keep("answers.json", self.answers())
        self.assertIn("not read: someone/new: UPSTREAMS names no source for it", case.run("gather", "--out", str(case.inputs)).stderr)

    def test_tags_are_read_back_to_the_pinned_one(self):
        def refs(names, more):
            return json.dumps({"data": {"repository": {"refs": {"pageInfo": {"hasNextPage": more, "endCursor": "next"}, "nodes": [
                {"name": n, "target": {"target": {"committedDate": "2026-12-01T00:00:00Z"}}} for n in names]}}}})
        asked = []
        def answer(*command):
            asked.append(command)
            return refs(["2.45.0", "2.45.0-preview"], True) if len(asked) == 1 else refs(["2.44.11"], len(asked) == 2)
        real, watch.run = watch.run, answer
        self.addCleanup(setattr, watch, "run", real)
        self.assertEqual(["2.45.0", "2.44.11"], list(watch.github_versions("aws/aws-cli", "tags", "2.44.11")))
        self.assertEqual(2, len(asked))
        self.assertIn("after=next", asked[1])
        with self.assertRaisesRegex(watch.Unread, "do not reach"):
            watch.github_versions("aws/aws-cli", "tags", "2.0.1")


class WorkflowTests(unittest.TestCase):
    """The workflow as text: the runner's Python has no YAML reader."""

    def setUp(self):
        self.lines = [line for line in WORKFLOW.read_text().splitlines() if not line.lstrip().startswith("#")]
        self.text = "\n".join(self.lines)

    def test_it_holds_the_two_permissions_and_no_other(self):
        blocks = [n for n, line in enumerate(self.lines) if line.strip().startswith("permissions")]
        self.assertEqual(1, len(blocks))
        self.assertEqual(["permissions:", "  contents: read", "  issues: write", ""], self.lines[blocks[0]:blocks[0] + 4])

    def test_it_runs_daily_and_by_hand_and_on_nothing_else(self):
        self.assertRegex(self.text, r"\non:\n  schedule:\n    - cron: '\d+ \d+ \* \* \*'\n  workflow_dispatch:\n\n")

    def test_only_the_steps_that_call_gh_get_the_token(self):
        steps = re.split(r"\n      - ", self.text)[1:]
        self.assertGreaterEqual(len(steps), 3)
        self.assertEqual(["gather", "report"], [re.search(r"dependency_watch\.py (\w+)", s).group(1) for s in steps if "github.token" in s])
        self.assertIn("persist-credentials: false", steps[0])
        self.assertNotIn("secrets.", self.text)

    def test_every_action_is_pinned_to_a_commit_and_no_expression_reaches_a_shell(self):
        for line in self.lines:
            if "uses:" in line:
                self.assertRegex(line, r"@[0-9a-f]{40} # v\d")
            if "${{" in line:
                self.assertRegex(line, r"^\s+(GH_TOKEN: \$\{\{ github\.token|GH_REPO: \$\{\{ github\.repository|if: \$\{\{ !cancelled\(\)) \}\}$")

    def test_the_body_names_this_workflow(self):
        self.assertIn(f"`{WORKFLOW.relative_to(ROOT)}`", SCRIPT.read_text())


if __name__ == "__main__":
    runner.main()
