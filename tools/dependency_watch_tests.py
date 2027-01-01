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

import datetime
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
SCAN_POLICY = ROOT / "tools" / "image_scan.py"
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


def vulnerable(*packages, kind: str = "transitivePackages", **changes) -> dict:
    """`dotnet list package --vulnerable --include-transitive --format json`, as SDK 10.0.401 prints it."""
    project = {"path": "/home/runner/work/x/src/App/App.csproj"}
    if packages:
        project["frameworks"] = [{"framework": "net10.0", kind: [
            {"id": name, "resolvedVersion": version, "vulnerabilities": [{"severity": severity, "advisoryurl": f"https://github.com/advisories/{found}"}]}
            for name, version, severity, found in packages]}]
    return {"version": 1, "parameters": "--vulnerable --include-transitive", "sources": ["https://api.nuget.org/v3/index.json"], "projects": [project], **changes}


def advisory(name: str, found: str, severity: str, held: str, fixed: str | None) -> dict:
    return {"ghsa_id": found, "severity": severity, "html_url": "", "vulnerabilities": [
        {"package": {"name": name}, "vulnerable_version_range": held, "first_patched_version": fixed}]}


def scan(*findings, accepted=(), today: str = "2026-12-30", packages: int = 10) -> str:
    """What tools/image-scan.sh prints: the real policy's own lines, over a report in Trivy's shape
    whose findings are (image, id, package, severity, fix)."""
    with tempfile.TemporaryDirectory() as scratch:
        folder = pathlib.Path(scratch)
        (folder / "accepted.json").write_text(json.dumps({"accepted": list(accepted)}))
        reports = []
        for image in watch.IMAGE_TIERS:
            found = [{"VulnerabilityID": i, "PkgName": p, "InstalledVersion": "3.0.13", "Severity": s, "FixedVersion": f} for where, i, p, s, f in findings if where == image]
            (folder / f"{image}.json").write_text(json.dumps({"SchemaVersion": 2, "Results": [
                {"Class": "os-pkgs", "Packages": [{}] * packages, "Vulnerabilities": found}, {"Type": "dotnet-core", "Packages": [{}]}]}))
            reports.append(f"{image}={folder / image}.json")
        done = subprocess.run([sys.executable, "-I", str(SCAN_POLICY), "--accepted", str(folder / "accepted.json"), "--today", today, *reports],
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, check=False)
    return "image-scan: building src/Gateway/Dockerfile as spa-image-scan/gateway:1\n#5 a build line\n" + done.stdout


ACCEPTED = {"id": "CVE-2026-0002", "package": "libc6", "issue": 1640, "accepted": "2026-12-15", "expires": "2027-01-10", "reason": "no fix"}


def release(day: str, security: bool = False) -> dict:
    return {"published": day, "security": security}


DATES = {OIDC: {"10.0.13": release("2026-10-13", True), "10.0.16": release("2026-12-08", True)},
         "Yarp.ReverseProxy": {}, "hashicorp/aws": {"6.75.0": release("2026-12-03")},
         "hashicorp/terraform": {"v1.11.0": release("2025-02-27"), "v1.17.3": release("2026-12-02")},
         "actions/checkout": {"v4.1.0": release("2026-01-01")}, "aquasec/trivy": {"v0.77.0": release("2026-12-01")}}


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
            ".github/image-scan-accepted.json": '{"accepted": []}\n', "Directory.Build.props": "<Project />\n",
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
        """The files the steps before report leave: every source read, and a change or two. None takes one away."""
        files = {
            "versions": {OIDC: ["10.0.12", "10.0.13", "10.0.16"], "Yarp.ReverseProxy": ["2.3.0"]},
            "provider-versions": {"hashicorp/aws": ["6.68.0", "6.75.0"]},
            "release-dates": DATES,
            "digests": {f"{ASPNET}:10.0": {"digest": OLD, "published": "2026-11-20"}},
            "advisories": [], "vulnerable": vulnerable(),
            "releases": {"latest-sdk": "10.0.401", "latest-runtime": "10.0.12", "latest-release-date": "2026-09-08",
                         "releases": [{"release-version": "10.0.12", "release-date": "2026-09-08", "security": True}]}}
        files.update({{"image_scan": "image-scan.txt"}.get(k, k.replace("_", "-")): v for k, v in changes.items()})
        files.setdefault("image-scan.txt", scan())
        for name, value in files.items():
            path = self.inputs / (name if name.endswith(".txt") else f"{name}.json")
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
        self.assertIn("**1 overdue, 0 not read, of 8 dependencies; 0 past due, of 0 advisories and findings.** This job is report-only", case.body())

    def test_an_unrecognised_dependency_is_shown_and_passes(self):
        case = Case(self, {"tools/new.sh": f'X="ghcr.io/someone/new:1.0@{OLD}"\n'})
        case.given()
        case.report()
        self.assertIn("- `tools/new.sh:1: no family claims the image ghcr.io/someone/new`", case.body())

    def test_a_version_that_cannot_be_compared_is_shown(self):
        case = Case(self, {"tools/scan.sh": f'IMAGE="aquasec/trivy:0.76.0-alpine3.22@{OLD}"\n'})
        case.given()
        case.report()
        self.assertIn("- `the version of aquasec/trivy cannot be compared with its releases: 0.76.0-alpine3.22`", case.body())

    def test_every_finding_the_inventory_makes_is_shown_or_left_out_by_name(self):
        # An inventory finding added later would otherwise be dropped from the issue unseen.
        made = set(re.findall(r'"kind": "([a-z-]+[a-z])"', pathlib.Path(watch.pins.__file__).read_text()))
        self.assertIn("uncompared-version", made)
        left_out = {"missing-project", "no-release-date", "unreferenced", "versioned-reference"}
        self.assertEqual(left_out, made - set(watch.SHOWN))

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


class AgeTests(unittest.TestCase):
    """What the two preflight scripts print; their own companions hold what they make of it."""

    def age(self, issues: list, status: int, **env) -> str:
        case = Case(self)
        case.keep("issues.json", issues)
        done = case.run("age", status=status, **env)
        self.assertEqual((1, ""), (len(done.stdout.splitlines()), done.stderr))
        return done.stdout.strip()

    def issue(self, hours: float, **changes) -> dict:
        at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=hours)
        return {"number": 5, "title": watch.TITLE, "user": {"login": watch.BOT}, "author_association": "NONE",
                "body": f"Read at {at:{watch.TIME}}, at commit {COMMIT}.\n", **changes}

    def test_the_body_a_report_writes_is_one_it_can_read(self):
        case = Case(self)
        case.given()
        case.report(f"{datetime.datetime.now(datetime.timezone.utc):{watch.TIME}}")
        self.assertRegex(case.run("age").stdout, r"^#900 was read at \S+Z\n$")

    def test_three_days_is_the_limit(self):
        self.assertIn("#5 was read at", self.age([self.issue(71.9)], 0))
        self.assertIn("over 3 days ago", self.age([self.issue(72.1)], 1))

    def test_a_missing_an_untrusted_and_an_unreadable_one_each_say_so(self):
        self.assertIn("no open issue", self.age([], 1))
        self.assertIn("no open issue", self.age([self.issue(1, user={"login": "someone"})], 1))
        self.assertIn("#5 has no time of read", self.age([self.issue(1, body=None)], 1))
        self.assertIn("could not be read", self.age([self.issue(1, body="Read at 2026-99-99T00:00:00Z")], 1))
        self.assertIn("could not be read", self.age([{"title": watch.TITLE}], 1))
        self.assertIn("could not be read: gh api --paginate exited 1", self.age([], 1, GH_REFUSES="list"))
        self.assertIn("in the future", self.age([self.issue(-2)], 1))


class AdvisoryTests(unittest.TestCase):
    def line(self, case: Case, start: str) -> str:
        found = [text for text in case.body().splitlines() if text.startswith(f"| `{start}")]
        self.assertEqual(1, len(found), f"{start}: {found}")
        return found[0]

    def test_each_kind_of_finding_has_a_tier_and_a_due_date(self):
        case = Case(self)
        fixed = {**DATES, "actions/checkout": {"v4.1.0": release("2026-01-01"), "v4.1.1": release("2026-12-20", True)}}
        case.given(release_dates=fixed,
                   vulnerable=vulnerable(("Some.Transitive", "1.0.0", "High", "GHSA-high-0000-0001"), ("Other.Transitive", "2.0.0", "Moderate", "GHSA-mode-0000-0002")),
                   advisories=[advisory("actions/checkout", "GHSA-acti-0000-0003", "medium", "< 4.1.1", "4.1.1"),
                               advisory("actions/checkout", "GHSA-past-0000-0004", "high", "< 4.0.0", "4.0.0"),
                               advisory(OIDC, "GHSA-pins-0000-0005", "low", "< 10.0.13", "10.0.13"),
                               advisory("github.com/aquasecurity/trivy", "GHSA-none-0000-0006", "critical", ">= 0.1.0", None)],
                   image_scan=scan(("gateway", "CVE-2026-0001", "libssl3t64", "HIGH", "3.0.14"), ("mock-api", "CVE-2026-0001", "libssl3t64", "CRITICAL", "3.0.14")))
        case.report()
        via = f"{OIDC}, Yarp.ReverseProxy"
        for start, rest in (
            # Fourteen days from the read, for what nothing dates.
            ("GHSA-high-0000-0001", f"` | `Some.Transitive, via {via}` | `1.0.0` | `none` | high | shipped | 2027-01-13 |"),
            ("GHSA-mode-0000-0002", f"` | `Other.Transitive, via {via}` | `2.0.0` | `none` | moderate | shipped | 2027-01-13 |"),
            ("CVE-2026-0001` | `libssl3t64, in the gateway image", "` | `3.0.13` | `3.0.14` | high | shipped | 2027-01-13 |"),
            ("CVE-2026-0001` | `libssl3t64, in the mock-api image", "` | `3.0.13` | `3.0.14` | critical | support | 2027-01-29 |"),
            ("GHSA-none-0000-0006", "` | `aquasec/trivy` | `0.76.0` | `none` | critical | check | 2027-01-13 |"),
            # The release's own date, for what the inventory dates.
            ("GHSA-acti-0000-0003", "` | `actions/checkout` | `v4.1.0` | `4.1.1` | moderate | check | 2027-01-03 |"),
            ("GHSA-pins-0000-0005", f"` | `{OIDC}` | `10.0.12` | `10.0.13` | low | shipped | 2026-10-27, overdue |")):
            self.assertEqual(f"| `{start}{rest}", self.line(case, start))
        self.assertNotIn("GHSA-past", case.body())
        self.assertIn("1 past due, of 7 advisories and findings.", case.body())

    def test_an_advisory_keeps_the_day_it_was_first_seen_and_comments_when_it_comes_and_goes(self):
        case = Case(self)
        case.given()
        case.report()
        listed = vulnerable(("Some.Transitive", "1.0.0", "High", "GHSA-high-0000-0001"))
        case.given(vulnerable=listed)
        comment = case.report()[0][2]["body"].splitlines()[2:]
        # The two pins that bring it change status as well.
        self.assertEqual([False, False, True], [text.startswith("- `nuget: GHSA-high-0000-0001 in Some.Transitive") for text in comment], comment)
        self.assertEqual(["PATCH"], [m for m, _, _ in case.report("2027-01-20T05:23:00Z")])
        self.assertIn("| 2027-01-13, overdue |", self.line(case, "GHSA-high"))
        # One night the listing is not read: the finding is neither gone nor new after it.
        case.given(vulnerable=None)
        self.assertNotIn("GHSA-high", "".join(b["body"] for _, p, b in case.report("2027-01-21T05:23:00Z") if "comments" in p))
        case.given(vulnerable=listed)
        self.assertNotIn("GHSA-high", "".join(b["body"] for _, p, b in case.report("2027-01-22T05:23:00Z") if "comments" in p))
        self.assertIn("| 2027-01-13, overdue |", self.line(case, "GHSA-high"))
        case.given()
        self.assertIn("in Some.Transitive, via", [b["body"] for _, p, b in case.report("2027-01-23T05:23:00Z") if "comments" in p][0])

    def test_an_acceptance_is_shown_from_each_of_its_places_and_marked_within_ten_days_of_its_expiry(self):
        suppress = ('<Project><ItemGroup><NuGetAuditSuppress Include="https://github.com/advisories/GHSA-high-0000-0001" Issue="1679" '
                    'Accepted="2026-12-20" Expires="2027-01-09" /></ItemGroup></Project>\n')
        extension = {"pin": "aquasec/trivy", "issue": 77, "reason": "a test's", "start": "2026-12-20", "expires": "2027-01-15"}
        case = Case(self, {".github/image-scan-accepted.json": json.dumps({"accepted": [ACCEPTED]}), "Directory.Build.props": suppress,
                           "tools/dependency_policy.json": json.dumps(policy(extensions=[extension]))})
        case.given(vulnerable=vulnerable(("Yarp.ReverseProxy", "2.3.0", "High", "GHSA-high-0000-0001"), kind="topLevelPackages"),
                   image_scan=scan(("gateway", "CVE-2026-0002", "libc6", "HIGH", "2.39"), accepted=[ACCEPTED]))
        number = "#"
        for now, image, nuget in (("2026-12-29", "open", "open"), ("2026-12-30", "open", "expires within 10 days"),
                                  ("2026-12-31", "expires within 10 days", "expires within 10 days"), ("2027-01-10", "expires within 10 days", "expired")):
            with self.subTest(now):
                case.report(now + "T05:23:00Z")
                self.assertEqual(f"| `CVE-2026-0002 in libc6` | {number}1640 | 2027-01-10 | {image} |", self.line(case, "CVE-2026-0002 in"))
                self.assertEqual(f"| `GHSA-high-0000-0001` | {number}1679 | 2027-01-09 | {nuget} |", self.line(case, f"GHSA-high-0000-0001` | {number}"))
                self.assertIn(f"| {number}77 | 2027-01-15 |", self.line(case, "extension of aquasec/trivy"))
        self.assertIn(f"accepted on {number}1640 until 2027-01-10 |", self.line(case, "CVE-2026-0002` | `libc6, in"))
        self.assertIn(f"accepted on {number}1679 until 2027-01-09 |", self.line(case, "GHSA-high-0000-0001` | `Yarp"))

    def test_an_acceptance_coming_near_its_expiry_comments_once(self):
        case = Case(self, {".github/image-scan-accepted.json": json.dumps({"accepted": [ACCEPTED]})})
        case.given()
        case.report()
        self.assertIn("status `open` to `expires within 10 days`", case.report(LATER)[0][2]["body"])
        self.assertEqual(["PATCH"], [m for m, _, _ in case.report("2027-01-01T05:23:00Z")])

    def test_acceptances_that_cannot_be_read_are_said_to_be_unread(self):
        for path, text in ((".github/image-scan-accepted.json", "{"), (".github/image-scan-accepted.json", '{"accepted": [{}]}'), ("Directory.Build.props", '<Project><ItemGroup><NuGetAuditSuppress Include="x" /></ItemGroup></Project>')):
            with self.subTest(path=path, text=text):
                case = Case(self, {path: text})
                case.given()
                case.report()
                self.assertIn("## Acceptances\n\nNot read.\n", case.body())

    def test_a_restore_a_scan_or_an_advisory_read_that_fails_shows_as_not_read(self):
        good = scan(("gateway", "CVE-2026-0001", "libssl3t64", "HIGH", "3.0.14"))
        case = Case(self)
        for name, change, source in (
            ("no listing", {"vulnerable": None}, "vulnerable.json"),
            ("half a listing", {"vulnerable": '{"version": 1, "proj'}, "vulnerable.json"),
            ("a listing of no project", {"vulnerable": vulnerable(projects=[])}, "vulnerable.json"),
            ("a listing of another project", {"vulnerable": vulnerable(projects=[{"path": "Other.csproj"}])}, "vulnerable.json"),
            ("a listing with a problem", {"vulnerable": vulnerable(problems=[{"level": "error", "text": "no assets file"}])}, "vulnerable.json"),
            ("a listing from no source", {"vulnerable": vulnerable(sources=[])}, "vulnerable.json"),
            ("no advisories", {"advisories": None}, "advisories.json"),
            ("no scan", {"image_scan": None}, "image-scan.txt"),
            ("an image that did not build", {"image_scan": "image-scan: building x\nimage-scan: fail: the gateway image did not build from x.\n"}, "image-scan.txt"),
            ("a scan that read nothing", {"image_scan": scan(packages=0)}, "image-scan.txt"),
            ("a scan of one image", {"image_scan": "\n".join(x for x in good.splitlines() if "mock-api: read" not in x)}, "image-scan.txt"),
            ("a finding line in another form", {"image_scan": good.replace("fixed in", "patched by")}, "image-scan.txt"),
            ("a scan with no verdict", {"image_scan": re.sub(r"image-scan: fail: .*\n", "", good)}, "image-scan.txt")):
            with self.subTest(name):
                case.given(**change)
                case.report()
                self.assertIn(f"- {watch.SOURCES[source]}", case.body())
                if source != "image-scan.txt":
                    self.assertRegex(case.row("Yarp.ReverseProxy"), r"\| not read \| shipped \| not read \|$")
        case.given(image_scan=good)
        case.report()
        self.assertNotIn("## Sources not read", case.body())

    def test_the_lines_read_are_the_ones_the_scan_prints(self):
        # The policy's lines above are its own; this holds the names it gives the two images.
        named = re.search(r"for pair in (.*); do", (ROOT / "tools" / "image-scan.sh").read_text()).group(1)
        self.assertEqual(list(watch.IMAGE_TIERS), [pair.split("=")[0] for pair in named.split()])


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
        for name in ("advisories.json", "releases.json"):
            self.assertIn(f"- {watch.SOURCES[name]}", case.body())

    def test_with_no_input_at_all_every_row_is_not_read(self):
        case = Case(self)
        case.report()
        self.assertIn("**0 overdue, 8 not read, of 8 dependencies;", case.body())


class UntrustedTests(unittest.TestCase):
    PLANTED = "9.9.9`@someone fixes #1 <b> --> | https://example.invalid \n## x"

    def test_no_text_from_outside_is_a_mention_a_reference_or_markup(self):
        case = Case(self)
        case.given()
        case.report()
        releases = json.loads((case.inputs / "releases.json").read_text())
        case.given(releases={**releases, "latest-runtime": self.PLANTED},
                   vulnerable=vulnerable(("Some.Transitive", self.PLANTED, "High", self.PLANTED)),
                   advisories=[advisory("actions/checkout", self.PLANTED, "high", "< 9", self.PLANTED)])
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
        state = {"rows": {"a--b -->": ["1", "2", "3", "4"]}, "digests": {}, "advisories": {}, "acceptances": {}, "seen": {}}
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
        got = {p.stem: json.loads(p.read_text()) for p in case.inputs.iterdir()}
        (case.inputs / "vulnerable.json").write_text(json.dumps(vulnerable()))
        (case.inputs / "image-scan.txt").write_text(scan())
        return case, done.stderr, got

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

    def test_a_restore_or_a_scan_that_fails_stops_nothing_and_leaves_no_half_listing(self):
        steps = re.split(r"\n      - ", self.text)[1:]
        dotnet = next(s for s in steps if "dotnet restore" in s)
        self.assertIn("continue-on-error: true", dotnet)
        # In the environment, so it reaches the restore `dotnet list package` runs by itself as well.
        self.assertIn("env:\n          SpaPackageAdvisoriesFail: 'false'\n", dotnet)
        self.assertLess(dotnet.index("> \"$RUNNER_TEMP/vulnerable.json\""), dotnet.index("mv "))
        for step in steps[2:]:
            self.assertIn("if: ${{ !cancelled() }}", step)
        self.assertIn("tools/image-scan.sh", "".join(steps))
        self.assertIn("dependency_watch.py report", steps[-1])

    def test_the_body_names_this_workflow(self):
        self.assertIn(f"`{WORKFLOW.relative_to(ROOT)}`", SCRIPT.read_text())


if __name__ == "__main__":
    runner.main()
