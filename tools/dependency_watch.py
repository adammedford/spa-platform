#!/usr/bin/env python3
"""The daily dependency watch: gather what the inventory needs, then rewrite one standing issue (#2083).

Owner: integrator. ADR-0050 decides it, on #2079's Q2, Q4, Q11, Q12, Q21 and Q31. The workflow
.github/workflows/dependency-watch.yml runs both commands every day, with no agent:

    python3 -I tools/dependency_watch.py gather --repo . --out <dir>
    python3 -I tools/dependency_watch.py report --repo . --inputs <dir> [--now YYYY-MM-DDTHH:MM:SSZ]

**gather** asks tools/pins_inventory.py what the commit pins, reads each dependency's releases, and
writes the inventory's input files under <dir>. It judges nothing. Each source fails on its own: what
could not be read is left out of its file, or its file is not written, and a line on standard error says so.

- nuget.org's registration index: each listed version and the day it was published. An unlisted version
  is one its author withdrew, so it is never a newer release
  (https://learn.microsoft.com/en-us/nuget/api/registration-base-url-resource).
- GitHub's releases of each action, image, provider and Terraform itself
  (https://docs.github.com/en/rest/releases/releases#list-releases). UPSTREAMS says whose releases an
  image follows; the AWS CLI publishes tags and no releases, so its tags are read. An image not named
  there is not read.
- GitHub's advisory database, which says which releases carry a fix: the first listed version at or
  above an advisory's first patched version is a security release
  (https://docs.github.com/en/rest/security-advisories/global-advisories). Without it no release can
  be called ordinary, so no release is dated and no deadline is shown.
- Microsoft's release index, which marks .NET's own security releases.
- The registry, for the digest each base-image tag names today and the day that image was made.

**report** runs the inventory over those files and rewrites the standing issue's body from what it
prints: the table, the commit and the time of the read. The issue is the open one with exactly TITLE
that the workflow's account or a member of this repository opened, because anyone may open an issue
with that title here. It is created when there is none. A comment is added only when a row's version,
newest release, status or due date changed, a row came or a row went. The earlier values are read
from a comment in the body itself, as are the digests a tag has named since the pinned one, since no
registry lists those. The comment is written before the body: a run that stops between the two says a
change twice and never loses one.

**Advisories, image findings and acceptances** (#2084; #2079 Q2, Q16, Q18, Q22) have their own tables,
since the inventory has rows for versions alone. The workflow leaves two more files beside gather's:

- vulnerable.json, the SDK's vulnerable listing of the restored solution, transitive packages included.
  The inventory reads it too. A listing that leaves out a project of the solution, or reports a
  problem with one, is not read
  (https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-list-package).
- image-scan.txt, what tools/image-scan.sh printed for the two images built from the checkout. Its
  verdict line and its per-image counts say whether it judged both; a count its finding lines do not
  add up to is not read. The scan names a finding at its own threshold, HIGH or CRITICAL with a fix.

An action, an image, a provider or Terraform draws no Dependabot alert, so its version is held to the
advisories' ranges here, by the inventory's own in_range. An advisory's tier is that of the row it is
in, or of the strictest pin that brings a transitive package; the gateway's image is shipped and the
mock API's is support. Every severity gets the tier's security deadline. Its date is the row's own due
date when the inventory dated a security release, and otherwise counts from the day this job first saw
it: neither the listing nor the scan says when a fix came out. That day is kept in the body.

The acceptances are read at the commit from the three places that hold them: the image scan's
.github/image-scan-accepted.json, Directory.Build.props's NuGetAuditSuppress items, and the policy's
extensions. One within EXPIRY_DAYS of its expiry is marked.

**age** reads that issue's time of read for the two preflight scripts, tools/preflight.sh and
tools/overnight_preflight.sh, because this job cannot report its own absence (#2085):

    python3 -I tools/dependency_watch.py age --repo .

It prints one line. It exits 0 for a read of the last STALE_DAYS days, and 1 for an older one, a missing
issue, or an issue or a time it cannot read.

**Report-only.** `report` exits 0 whatever is overdue or unrecognised, and the body says so. It exits 1 when
the inventory printed nothing to report or GitHub refused a read or a write: the body then keeps its old
time of read, which tools/preflight.sh warns about. 2 is a bad argument.

**What came from outside is untrusted.** A version, a tag, a name and an advisory's id all pass
through safe() and stand in a code span, so none is a mention, a link, an issue reference or markup.
No advisory's title or description is read into the issue, and nothing here goes through a shell.
Nothing about PingFederate is an input, so none of its results can appear (#1269).

Its companion is tools/dependency_watch_tests.py, with doubles for gh, curl and docker.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime
import importlib.util
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

# Importing the inventory writes no __pycache__ beside it: tools/overnight_preflight.sh runs `age` in the
# main checkout, and writes nothing there.
sys.dont_write_bytecode = True
HERE = pathlib.Path(__file__).resolve().parent
INVENTORY = HERE / "pins_inventory.py"
spec = importlib.util.spec_from_file_location("pins_inventory", INVENTORY)
pins = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pins)

TITLE = "Dependency watch: every version pin and its due date"
BOT = "github-actions[bot]"  # the account behind a workflow's own token
MEMBERS = ("OWNER", "MEMBER", "COLLABORATOR")
BODY_LIMIT = 65536  # GitHub's, in characters
COMMENT_ROWS = 100
EXPIRY_DAYS = 10  # #2079 Q13: an acceptance this near its end is reported
IMAGE_TIERS = {"gateway": "shipped", "mock-api": "support"}  # tools/image-scan.sh's names for what it builds
NOT_READ = "not read"
TIME = "%Y-%m-%dT%H:%M:%SZ"
STALE_DAYS = 3
READ_AT = re.compile(r"^Read at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)", re.M)
STATE = re.compile(r"^<!-- dependency-watch-state (\{.*\}) -->\s*$", re.M)

# Whose releases an image follows on GitHub, and the package its advisories are filed under, "" where
# GitHub's database has none. The nginx image is left out: the inventory compares its tag, 1.30.9-trixie,
# with the tags that carry the same suffix, and a release on GitHub carries none.
UPSTREAMS = {
    "aquasec/trivy": ("aquasecurity/trivy", "releases", "go", "github.com/aquasecurity/trivy"),
    "docker/buildkit-syft-scanner": ("docker/buildkit-syft-scanner", "releases", "", ""),
    "hadolint/hadolint": ("hadolint/hadolint", "releases", "", ""),
    "motoserver/moto": ("getmoto/moto", "releases", "pip", "moto"),
    "public.ecr.aws/aws-cli/aws-cli": ("aws/aws-cli", "tags", "", ""),
    "hashicorp/terraform": ("hashicorp/terraform", "releases", "go", "github.com/hashicorp/terraform"),
}
NUGET = "https://api.nuget.org/v3/registration5-gz-semver2/{}/index.json"
DOTNET = "https://builds.dotnet.microsoft.com/dotnet/release-metadata/{}/releases.json"
TAGS = """query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
  refs(refPrefix: "refs/tags/", first: 100, after: $after, orderBy: {field: TAG_COMMIT_DATE, direction: DESC}) {
    pageInfo { hasNextPage endCursor }
    nodes { name target { ... on Commit { committedDate } ... on Tag { target { ... on Commit { committedDate } } } } } } } }"""


class Unread(Exception):
    """A source that did not answer, or answered in no form this reads."""


class Stop(Exception):
    """Nothing can be reported: exit 1."""


def err(line: str):
    print(f"dependency-watch: {line}", file=sys.stderr)


# ---------------------------------------------------------------- gather
def run(*command: str) -> str:
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=300, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise Unread(f"{command[0]} did not run: {error}") from None
    if done.returncode != 0:
        raise Unread(f"{command[0]} exited {done.returncode}: {(done.stderr.strip().splitlines() or ['no output'])[-1]}")
    return done.stdout


def parsed(text: str):
    try:
        return json.loads(text)
    except ValueError:
        raise Unread("the answer is not JSON") from None


def fetch(url: str):
    if not url.startswith(("https://api.nuget.org/", "https://builds.dotnet.microsoft.com/")):
        raise Unread("the answer names a page on another host")
    return parsed(run("curl", "-fsSL", "--proto", "=https", "--compressed", "--retry", "3", "-m", "60", url))


def pages(path: str) -> list:
    """Every item of a paged GitHub listing."""
    return [item for page in parsed(run("gh", "api", "--paginate", "--slurp", path)) for item in page]


def as_day(value) -> str:
    """The day of a timestamp, or Unread: a release with no date has no deadline."""
    if not isinstance(value, str) or pins.day(value[:10]) is None:
        raise Unread("a release has no date")
    return value[:10]


def nuget_versions(package: str, pinned: str) -> dict:
    """{version: day published} for each listed version of the pages that can hold a newer one."""
    found, floor = {}, pins.range_key(pinned)
    for page in fetch(NUGET.format(package.lower()))["items"]:
        upper = pins.range_key(page.get("upper", ""))
        if floor and upper and upper < floor:
            continue
        for leaf in page["items"] if "items" in page else fetch(page["@id"])["items"]:
            entry = leaf["catalogEntry"]
            version = entry["version"].split("+")[0]
            if entry.get("listed", True) and pins.parse_version(version):
                found[version] = as_day(entry["published"])
    if not found:
        raise Unread("it lists no version")
    return found


def github_versions(repo: str, kind: str, pinned: str) -> dict:
    """{version: day published} from a repository's releases, or from its tags back to the pinned one."""
    found: dict = {}
    if kind == "releases":
        for release in pages(f"repos/{repo}/releases?per_page=100"):
            if not release["draft"] and not release["prerelease"] and pins.parse_version(release["tag_name"]):
                found[release["tag_name"]] = as_day(release["published_at"])
    else:
        owner, name = repo.split("/")
        after: list = []
        for _ in range(20):
            answer = parsed(run("gh", "api", "graphql", "-f", f"query={TAGS}", "-f", f"owner={owner}", "-f", f"name={name}", *after))
            refs = answer["data"]["repository"]["refs"]
            for node in refs["nodes"]:
                if pins.parse_version(node["name"]):
                    target = node["target"].get("target") or node["target"]
                    found[node["name"]] = as_day(target.get("committedDate"))
            if pinned in found or not refs["pageInfo"]["hasNextPage"]:
                break
            after = ["-f", f"after={refs['pageInfo']['endCursor']}"]
        if pinned not in found:
            raise Unread(f"its tags do not reach {pinned}")
    if not found:
        raise Unread("it lists no version")
    return found


def fixes(advisories: list, package: str) -> list:
    """The first patched version of each advisory on a package."""
    return [v["first_patched_version"] for a in advisories for v in a.get("vulnerabilities") or []
            if ((v.get("package") or {}).get("name") or "").lower() == package.lower()
            and isinstance(v.get("first_patched_version"), str)]


def dated(found: dict, patched: list, marked=()) -> dict:
    """The inventory's release dates: a release is a security one when it is the first at or above a
    patched version, or when its vendor marks it."""
    secure = {pins.parse_version(v) for v in marked}
    for fix in patched:
        floor = pins.range_key(fix)
        above = [pins.parse_version(v) for v in found if floor and pins.range_key(v) >= floor]
        if above:
            secure.add(min(above))
    return {v: {"published": d, "security": pins.parse_version(v) in secure} for v, d in found.items()}


def digest(ref: str) -> dict:
    """What a tag names at its registry now, and the day that image was made. `{{json .}}` holds the
    manifest list's descriptor and each platform's configuration
    (https://docs.docker.com/reference/cli/docker/buildx/imagetools/inspect/)."""
    answer = parsed(run("docker", "buildx", "imagetools", "inspect", "--format", "{{json .}}", ref))
    now, image = answer["manifest"]["digest"], answer["image"]
    if not pins.DIGEST.match(now):
        raise Unread("its digest is in no form this reads")
    made = [image["created"]] if "created" in image else [i["created"] for i in image.values()]
    return {"digest": now, "published": max(as_day(m) for m in made)}


def inventory(repo: str, commit: str, *extra: str) -> dict:
    """What tools/pins_inventory.py prints. Its exit 1 is a dependency it does not recognise: the JSON
    is whole and names it. Any other failure prints none."""
    done = subprocess.run([sys.executable, "-I", str(INVENTORY), "inventory", "--repo", repo, "--commit", commit, "--terraform", *extra],
                          capture_output=True, text=True, check=False)
    if done.returncode not in (0, 1):
        raise Stop(f"the inventory exited {done.returncode}: {done.stderr.strip()}")
    try:
        return json.loads(done.stdout)
    except ValueError:
        raise Stop(f"the inventory printed no JSON: {done.stderr.strip()}") from None


def gather(a) -> int:
    out = pathlib.Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch:
        none = pathlib.Path(scratch, "none.json")
        none.write_text("{}")
        data = inventory(a.repo, a.commit, "--versions", str(none))
    policy = json.loads(pins_file(a.repo, data["commit"], pins.POLICY))

    def write(name: str, value):
        (out / name).write_text(json.dumps(value))

    def read(what: str, source, *args):
        try:
            return source(*args)
        except Unread as error:
            err(f"not read: {what}: {error}")
        except (KeyError, TypeError, AttributeError, IndexError, ValueError):
            err(f"not read: {what}: the answer is in no form this reads")
        return None

    releases = read("the .NET release index", lambda: fetch(DOTNET.format(data["sdk"]["channel"])))
    if releases is not None:
        write("releases.json", releases)

    # Each GitHub-released dependency, by its key in the release dates.
    upstream, pinned = {}, {}
    for row in data["actions"]:
        upstream[row["name"]], pinned[row["name"]] = (row["name"], "releases", "actions", row["name"]), row["version"]
    for row in data["images"] + data["terraformCli"]:
        key = "hashicorp/terraform" if row in data["terraformCli"] else row["name"]
        pinned[key] = row["version"]
        if key in UPSTREAMS:
            upstream[key] = UPSTREAMS[key]
        else:
            err(f"not read: {key}: UPSTREAMS names no source for it")
    providers = sorted({r["provider"] for r in data["terraform"]})
    for name in providers:
        repo = name.replace("/", "/terraform-provider-", 1)
        upstream[name], pinned[name] = (repo, "releases", "go", f"github.com/{repo}"), ""

    packages: dict = {"nuget": [p["id"] for p in data["pins"]]}
    for _, _, ecosystem, package in upstream.values():
        if ecosystem:
            packages.setdefault(ecosystem, []).append(package)

    def all_advisories():
        found = [adv for ecosystem, names in sorted(packages.items())
                 for adv in pages(f"/advisories?ecosystem={ecosystem}&affects={','.join(sorted(set(names)))}&per_page=100")]
        fixes(found, "")  # an advisory in another form fails here, as a source not read
        return found

    advisories = read("GitHub's advisory database", all_advisories)
    if advisories is not None:
        write("advisories.json", advisories)

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        nuget = list(pool.map(lambda p: read(f"nuget.org's {p['id']}", nuget_versions, p["id"], p["pinned"]), data["pins"]))
        keys = sorted(upstream)
        github = list(pool.map(lambda k: read(f"GitHub's {upstream[k][0]}", github_versions, upstream[k][0], upstream[k][1], pinned[k]), keys))
        refs = pins.pinned_tags(data["baseImages"])
        digests = list(pool.map(lambda r: read(f"the registry's {r}", digest, r), refs))

    dates, marked = {}, None
    if releases is not None:
        marked = read("the .NET release index", lambda: [r["release-version"] for r in releases["releases"] if r["security"]])
    for pin, found in zip(data["pins"], nuget):
        dotnet = pin["id"] in policy["sdkMajor"]
        if found is not None and advisories is not None and not (dotnet and marked is None):
            dates[pin["id"]] = dated(found, fixes(advisories, pin["id"]), [v for v in marked if pins.parse_version(v)] if dotnet else ())
    for key, found in zip(keys, github):
        if found is not None and advisories is not None:
            dates[key] = dated(found, fixes(advisories, upstream[key][3]) if upstream[key][3] else [])
    write("versions.json", {p["id"]: list(found) for p, found in zip(data["pins"], nuget) if found is not None})
    write("provider-versions.json", {k: list(found) for k, found in zip(keys, github) if k in providers and found is not None})
    write("release-dates.json", dates)
    write("digests.json", {r: d for r, d in zip(refs, digests) if d is not None})
    return 0


def pins_file(repo: str, commit: str, path: str) -> str:
    done = subprocess.run(["git", "-C", repo, "show", f"{commit}:{path}"], capture_output=True, text=True, check=False)
    if done.returncode != 0:
        raise Stop(f"{path} could not be read at {commit}")
    return done.stdout


# ---------------------------------------------------------------- the issue
def gh(*args: str, given=None) -> str:
    try:
        done = subprocess.run(["gh", "api", *args], input=None if given is None else json.dumps(given), stdin=subprocess.DEVNULL if given is None else None,
                              capture_output=True, text=True, timeout=120, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise Stop(f"gh did not run: {error}") from None
    if done.returncode != 0:
        raise Stop(f"gh api {args[0]} exited {done.returncode}: {(done.stderr.strip().splitlines() or ['no output'])[-1]}")
    return done.stdout


def standing_issue():
    """The open issue with exactly TITLE that a trusted account opened, the oldest of them, or None."""
    try:
        listed = [i for page in json.loads(gh("--paginate", "--slurp", "repos/{owner}/{repo}/issues?state=open&per_page=100")) for i in page]
        mine = [i for i in listed if i["title"] == TITLE and "pull_request" not in i
                and (i["user"]["login"] == BOT or i["author_association"] in MEMBERS)]
        return min(mine, key=lambda i: i["number"], default=None)
    except (ValueError, KeyError, TypeError):
        raise Stop("GitHub's issue listing is in no form this reads") from None


def safe(text) -> str:
    """Text from outside, held to the characters a name, a version or a date needs."""
    return re.sub(r"[^A-Za-z0-9 ._+:/(),-]", "?", str(text))[:160]


def code(text) -> str:
    return f"`{safe(text) or 'none'}`"


def read_state(body: str):
    """What the last run left in the body, or None when it holds nothing this can compare with."""
    found = STATE.search((body or "").replace("\r\n", "\n"))
    try:
        state = json.loads(found.group(1)) if found else None
        if state and all(isinstance(v, list) and all(isinstance(x, str) for x in v) and len(v) == size
                         for table, size in (("rows", 4), ("advisories", 4), ("acceptances", 3)) for v in state[table].values()) \
                and all(pins.day(d) for seen in [state["seen"], *state["digests"].values()] for d in seen.values()):
            return state
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
    return None


def write_state(state: dict) -> str:
    # An HTML comment ends at "-->", so no two hyphens stand together: \u002d is a hyphen to JSON.
    return "<!-- dependency-watch-state " + json.dumps(state, sort_keys=True, separators=(",", ":")).replace("--", "-\\u002d") + " -->"


def table_rows(data: dict, unread: bool, unlisted: bool) -> list:
    """Each dependency as {name, version, newest, status, tier, due, overdue, note}, from the
    inventory's output. `unread` is whether the advisories went unread, and `unlisted` whether the
    solution's vulnerable listing did: a row nothing newer was found for is then not known to be current."""
    undated = {f["pin"] for f in data["findings"] if f["kind"] == "no-release-date"}
    out = []

    def add(name, key, version, newest, row):
        status = row["status"]
        if status == "not-checked" or (status == "current" and (unread or (unlisted and row in data["pins"]))):
            status = NOT_READ
        due = row["due"] or (NOT_READ if status == NOT_READ or not newest or key in undated else "none")
        note = [text for text, on in (("security", row["security"]), ("overdue", row["overdue"])) if on]
        if row["extension"]:
            note.append(f"extended on #{int(row['extension'])}")
        out.append({"name": safe(name), "version": safe(version or "none"), "newest": safe(newest or NOT_READ), "status": safe(status),
                    "tier": safe(row["tier"] or "none"), "due": due, "overdue": row["overdue"], "note": ", ".join(note)})

    for p in data["pins"]:
        add(p["id"], p["id"], p["pinned"], p["newest"], p)
    add(".NET runtime (global.json)", "sdk", data["sdk"]["frameworkRuntime"], data["sdk"]["latestRuntime"], data["sdk"])
    for b in data["baseImages"]:
        ref = f"{b['image']}:{b['tag']}"
        add(f"{ref} ({b['dockerfile']}{', ' + b['stage'] if b['stage'] else ''})", ref, b["digest"][:19], b["current"][:19], b)
    for r in data["actions"] + data["images"] + data["terraformCli"]:
        add(r["name"], r["name"], r["version"], r["newest"], r)
    for t in data["terraform"]:
        add(f"{t['provider']} ({t['lockFile']})", t["provider"], t["pinned"], t["newest"], t)
    return out


def keyed(rows: list) -> dict:
    """The four fields a comment reports, by row; a name that comes twice is told apart by its order."""
    found: dict = {}
    for r in rows:
        key, n = r["name"], 2
        while key in found:
            key, n = f"{r['name']} ({n})", n + 1
        found[key] = [r["version"], r["newest"], r["status"], r["due"]]
    return found


FIELDS = {"rows": ("in use", "newest", "status", "due"), "advisories": ("in use", "fixed in", "severity", "due"),
          "acceptances": ("issue", "status", "expiry")}


def changes(before: dict, after: dict, fields: tuple) -> list:
    out = [f"- {code(k)} is new: {', '.join(f'{field} {code(value)}' for field, value in zip(fields, v))}." for k, v in after.items() if k not in before]
    out += [f"- {code(k)} is gone." for k in before if k not in after]
    for k, now in after.items():
        if k in before and before[k] != now:
            moved = [f"{field} {code(old)} to {code(new)}" for field, old, new in zip(fields, before[k], now) if old != new]
            out.append(f"- {code(k)}: {', '.join(moved)}.")
    return out


# ---------------------------------------------------------------- advisories, findings, acceptances (#2084)
def listing(folder: pathlib.Path, projects: list):
    """The SDK's vulnerable listing, or None when it is absent, names a problem or leaves out a project."""
    found = load(folder, "vulnerable.json", dict)
    try:
        listed = {pins.project_name(p["path"].replace("\\", "/")) for p in found["projects"]}
        clean = not found.get("problems") and not any(p.get("problems") for p in found["projects"])
        return found if clean and found["sources"] and projects and {pins.project_name(p) for p in projects} <= listed else None
    except (KeyError, TypeError, AttributeError):
        return None


SCANNED = re.compile(r"^image-scan: (?P<image>[\w-]+): read \d+ OS packages and \d+ \.NET packages; (?P<count>\d+) findings at the threshold\.$")
FINDING = re.compile(r"^image-scan: (?P<image>[\w-]+): (?P<id>\S+) in (?P<package>\S+)(?: (?P<version>\S+), (?P<severity>[A-Z]+), fixed in (?P<fixed>.+?))?,? "
                     r"(?:is not accepted|is accepted on #\d+ until [\d-]+|was accepted on #\d+ until [\d-]+, which has passed)\.$")
VERDICT = re.compile(r"^image-scan: (?:pass|fail): ")
JUDGED = re.compile(r"^image-scan: (?:pass: |fail: \d+ against )")


def image_findings(folder: pathlib.Path):
    """The findings tools/image-scan.sh printed, or None when it did not judge every image."""
    try:
        lines = (folder / "image-scan.txt").read_text(errors="replace").splitlines()
    except OSError:
        return None
    scanned = {m["image"]: int(m["count"]) for m in map(SCANNED.match, lines) if m}
    found = [m.groupdict() for m in map(FINDING.match, lines) if m]
    # The verdict is not the last line here: a failing one goes to standard error, which the pipe that
    # keeps both streams can carry ahead of the policy's buffered standard output.
    verdicts = [line for line in lines if VERDICT.match(line)]
    if len(verdicts) != 1 or not JUDGED.match(verdicts[0]) or set(scanned) != set(IMAGE_TIERS):
        return None
    return found if all(count == sum(f["image"] == image for f in found) for image, count in scanned.items()) else None


def advisory_rows(data: dict, advisories, findings, deadlines: dict) -> list:
    """Each advisory and finding as {source, id, name, version, fixed, severity, tier, due}; due is ""
    where the inventory dated no security release."""
    def strictest(tiers):
        return min((t for t in tiers if t), key=lambda t: deadlines[t]["security"], default=min(deadlines, key=lambda t: deadlines[t]["security"]))

    def add(source, found, name, version, tier, due="", fixed=""):
        severity = {"medium": "moderate"}.get(found["severity"].lower(), found["severity"].lower())
        out.append({"source": source, "id": safe(found["id"]), "name": safe(name), "version": safe(version or "none"),
                    "fixed": safe(fixed or found.get("fixed") or "none"), "severity": safe(severity or "none"), "tier": safe(tier), "due": due})

    out: list = []

    def dated(row):
        return row["due"] if row["security"] else ""

    patched = {(p, a["id"]): a["fixed"] for p, all_ in pins.github_advisories(advisories, data["pins"]).items() for a in all_}
    for p in data["pins"]:
        for a in p["advisories"]:
            if not a["via"]:
                add("nuget", a, p["id"], p["pinned"], p["tier"], dated(p), patched.get((p["id"], a["id"]), ""))
    tiers = {p["id"]: p["tier"] for p in data["pins"]}
    for t in data["transitives"]:
        for a in t["advisories"]:
            add("nuget", a, f"{t['id']}, via {', '.join(t['pins']) or 'no pin'}", t["version"], strictest(tiers[p] for p in t["pins"]))
    held = [(r["name"], r["name"], r["version"], r) for r in data["actions"]]
    held += [(r["name"], UPSTREAMS.get(r["name"], ("", "", "", ""))[3], r["version"], r) for r in data["images"]]
    held += [(r["name"], UPSTREAMS["hashicorp/terraform"][3], r["version"], r) for r in data["terraformCli"]]
    held += [(f"{t['provider']} ({t['lockFile']})", "github.com/" + t["provider"].replace("/", "/terraform-provider-", 1), t["pinned"], t) for t in data["terraform"]]
    for name, package, version, row in held:
        for a in advisories or []:
            for v in a.get("vulnerabilities") or []:
                if package and ((v.get("package") or {}).get("name") or "").lower() == package.lower() and pins.in_range(version, v.get("vulnerable_version_range") or ""):
                    add("github", {"id": a.get("ghsa_id") or "", "severity": a.get("severity") or ""}, name, version, row["tier"], dated(row), v.get("first_patched_version") or "")
    for f in findings or []:
        add("scan", {**f, "severity": f["severity"] or "accepted"}, f"{f['package']}, in the {f['image']} image", f["version"], IMAGE_TIERS[f["image"]], "", f["fixed"])
    unique = {(r["source"], r["id"], r["name"]): r for r in out}
    return list(unique.values())


def acceptances(repo: str, commit: str, today: datetime.date):
    """Each open acceptance as {name, id, package, issue, expires, status}, package "" where it covers every one, or None when a file that holds them
    could not be read."""
    out: list = []

    def add(name, found, package, issue, expires):
        until = pins.day(expires)
        left = (until - today).days if until else 0
        status = NOT_READ if until is None else "expired" if left < 0 else f"expires within {EXPIRY_DAYS} days" if left <= EXPIRY_DAYS else "open"
        out.append({"name": safe(name), "id": safe(found), "package": safe(package), "issue": int(issue), "expires": safe(expires or NOT_READ), "status": status})

    try:
        for e in json.loads(pins_file(repo, commit, ".github/image-scan-accepted.json"))["accepted"]:
            add(f"{e['id']} in {e['package']}", e["id"], e["package"], e["issue"], e["expires"])
        for item in ET.fromstring(pins_file(repo, commit, "Directory.Build.props")).iter():
            if pins.local(str(item.tag)) == "NuGetAuditSuppress":
                found = pins.advisory_id(item.get("Include", ""))
                add(found, found, "", item.get("Issue", ""), item.get("Expires", ""))
        for e in json.loads(pins_file(repo, commit, pins.POLICY))["extensions"]:
            add(f"extension of {e['pin']}", "", "", e["issue"], e["expires"])
    except (Stop, ET.ParseError, ValueError, KeyError, TypeError):
        return None
    return out


# The inventory's findings the table does not carry; a release with no date reads "not read" in its row.
SHOWN = {**pins.FAIL_TEXT, "hold-past-review": "the version hold {name} was due for review on {review}",
         "extension-expired": "the extension of {pin} on issue {issue} expired on {expires}",
         "unpinned-action": "the action {action} is pinned to no commit", "unpinned-image": "the image {image} is pinned to no digest",
         "unversioned-action": "the action {action} names no version beside its commit",
         "uncompared-version": "the version of {name} cannot be compared with its releases: {version}",
         "unpinned-base-image": "{dockerfile}: the base image {image} is pinned to no digest"}


def line_cells(r: dict) -> str:
    return f"| {code(r['name'])} | {code(r['version'])} | {code(r['newest'])} | {r['status']} | {r['tier']} | {r['due']}{', ' + r['note'] if r['note'] else ''} |"


def by_due(rows: list) -> list:
    return sorted(rows, key=lambda r: (pins.day(r["due"]) or datetime.date.max, r["name"].lower()))


def past(advisory: dict, today: datetime.date) -> bool:
    return today > pins.day(advisory["due"])


def advisory_table(rows: list, accepted, today: datetime.date) -> list:
    lines = ["", "## Advisories and image findings", "",
             "Every severity has its tier's security deadline. A date counts from the security release where the table above has one, "
             "and otherwise from the day this job first saw the advisory. The image scan names HIGH and CRITICAL findings that have a fix, in images "
             "built from this commit; what runs in a cell is read at a sitting.", ""]
    if not rows:
        return [*lines, "None found in what was read."]
    lines += ["| Advisory | In | In use | Fixed in | Severity | Tier | Due |", "| --- | --- | --- | --- | --- | --- | --- |"]
    for r in by_due(rows):
        notes = [r["due"]] + (["overdue"] if past(r, today) else [])
        notes += [f"accepted on #{a['issue']} until {a['expires']}" for a in accepted or [] 
                  if a["id"] == r["id"] and (not a["package"] or r["name"].startswith(a["package"] + ","))]
        lines.append(f"| {code(r['id'])} | {code(r['name'])} | {code(r['version'])} | {code(r['fixed'])} | {r['severity']} | {r['tier']} | {', '.join(notes)} |")
    return lines


def acceptance_table(accepted) -> list:
    if accepted is None:
        return ["", "## Acceptances", "", "Not read."]
    if not accepted:
        return ["", "## Acceptances", "", "None is open."]
    return ["", "## Acceptances", "", "| Accepted | Issue | Expiry | Status |", "| --- | --- | --- | --- |",
            *(f"| {code(a['name'])} | #{a['issue']} | {a['expires']} | {a['status']} |" for a in sorted(accepted, key=lambda a: (a["expires"], a["name"])))]


def compose(data: dict, rows: list, found: list, accepted, missing: list, state: dict, now: datetime.datetime) -> str:
    overdue, unread = sum(r["overdue"] for r in rows), sum(NOT_READ in (r["status"], r["due"]) for r in rows)
    lines = [f"Read at {now.strftime(TIME)}, at commit {data['commit']}.", "",
             f"**{overdue} overdue, {unread} not read, of {len(rows)} dependencies; {sum(past(f, now.date()) for f in found)} past due, of {len(found)} "
             "advisories and findings.** This job is report-only: it passes whatever is overdue or not "
             "recognised, until the catch-up batches of #2079 are done.", "",
             "A deadline counts from the oldest newer release not taken, so a row can be overdue on the day it first appears "
             "(ADR-0050). \"not read\" means a source did not answer, or none is read for that dependency. It never means current. "
             "GitHub's advisory database says which releases are security releases; it files nothing for the images of hadolint, "
             "the AWS CLI and the SBOM generator, nor for a base image's digest, so those are never marked.", "",
             "| Dependency | In use | Newest | Status | Tier | Due |", "| --- | --- | --- | --- | --- | --- |", *map(line_cells, by_due(rows)),
             *advisory_table(found, accepted, now.date()), *acceptance_table(accepted)]
    if missing:
        lines += ["", "## Sources not read", "", *(f"- {m}" for m in missing)]
    shown = [f"- {code(SHOWN[f['kind']].format(**f))}" for f in data["findings"] if f["kind"] in SHOWN]
    if shown:
        lines += ["", "## Not recognised, unpinned or past a date", "", *shown]
    lines += ["", "_Rewritten daily by `.github/workflows/dependency-watch.yml`. An edit made here is lost._", "", write_state(state)]
    body = "\n".join(lines) + "\n"
    if len(body) > BODY_LIMIT:
        raise Stop(f"the body is {len(body)} characters, over GitHub's {BODY_LIMIT}")
    return body


# Each input whose absence hides something the rows alone do not say.
SOURCES = {"advisories.json": "GitHub's advisory database: no release is dated and no row is called current",
           "releases.json": "Microsoft's .NET release index: .NET's own packages have no due date",
           "vulnerable.json": "the solution's vulnerable packages: no package is called current, and a transitive one is not listed",
           "image-scan.txt": "the scan of the images built from main: no finding is listed"}


def solution(repo: str, commit: str) -> list:
    """The solution's projects at the commit."""
    try:
        tree = pins.Tree(repo, commit)
        try:
            return pins.solution_projects(tree)
        finally:
            tree.close()
    except (pins.Bad, ET.ParseError):
        return []


def load(folder: pathlib.Path, name: str, kind: type):
    """An input gather wrote, or None when it is absent or not what it should be."""
    try:
        value = json.loads((folder / name).read_text())
    except (OSError, ValueError):
        return None
    return value if isinstance(value, kind) else None


def report(a) -> int:
    try:
        now = datetime.datetime.strptime(a.now, TIME) if a.now else datetime.datetime.now(datetime.timezone.utc)
    except ValueError:
        err(f"--now {a.now!r} is not a time such as 2026-12-30T05:00:00Z")
        return 2
    folder = pathlib.Path(a.inputs)
    issue = standing_issue()
    before = read_state(issue["body"]) if issue else None
    given = {name: load(folder, name, kind) for name, kind in (
        ("versions.json", dict), ("provider-versions.json", dict), ("release-dates.json", dict), ("digests.json", dict),
        ("advisories.json", list), ("releases.json", dict))}
    projects = solution(a.repo, a.commit)
    given["vulnerable.json"], given["image-scan.txt"] = listing(folder, projects), image_findings(folder)
    missing = [text for name, text in SOURCES.items() if given[name] is None]

    # A tag's earlier digests, kept from run to run: the clock is the oldest one not taken.
    history = dict((before or {}).get("digests", {}))
    dates = given["release-dates.json"] or {}
    for ref, read in (given["digests.json"] or {}).items():
        history[ref] = {**history.get(ref, {}), read["digest"]: history.get(ref, {}).get(read["digest"], read["published"])}
    with tempfile.TemporaryDirectory() as scratch:
        extra = ["--today", now.date().isoformat()]
        for flag, name, value in (("versions", "versions.json", given["versions.json"] or {}),
                                  ("provider-versions", "provider-versions.json", given["provider-versions.json"] or {}),
                                  ("advisories", "advisories.json", given["advisories.json"]),
                                  ("vulnerable", "vulnerable.json", given["vulnerable.json"]), ("releases", "releases.json", given["releases.json"]),
                                  ("release-dates", "dates.json", {**dates, **{ref: {d: {"published": p, "security": False} for d, p in seen.items()}
                                                                              for ref, seen in history.items()}}),
                                  ("image-digests", "digests.json", {ref: r["digest"] for ref, r in (given["digests.json"] or {}).items()})):
            if value is not None:
                path = pathlib.Path(scratch, name)
                path.write_text(json.dumps(value))
                extra += [f"--{flag}", str(path)]
        data = inventory(a.repo, a.commit, *extra)
    # A tag that names the pinned digest again has nothing newer to remember, and a tag no longer pinned goes.
    keep: dict = {}
    for b in data["baseImages"]:
        ref = f"{b['image']}:{b['tag']}"
        if ref in history and (b["status"] != "current" or ref in keep):
            keep[ref] = history[ref]
        elif ref in history:
            keep[ref] = {b["digest"]: history[ref][b["digest"]]}
    rows = table_rows(data, given["advisories.json"] is None, given["vulnerable.json"] is None)
    deadlines = json.loads(pins_file(a.repo, data["commit"], pins.POLICY))["deadlines"]
    found = advisory_rows(data, given["advisories.json"], given["image-scan.txt"], deadlines)
    # The day each was first seen, and what a source not read today said the last time: neither is lost
    # to one bad night, nor said to be gone.
    unread = {source for source, name in (("nuget", "advisories.json"), ("nuget", "vulnerable.json"), ("github", "advisories.json"), ("scan", "image-scan.txt"))
              if given[name] is None}
    old = before or {"seen": {}, "advisories": {}, "acceptances": {}}
    kept = {table: {k: v for k, v in old[table].items() if k.split(": ")[0] in unread} for table in ("seen", "advisories")}
    for r in found:
        key = f"{r['source']}: {r['id']} in {r['name']}"
        kept["seen"][key] = old["seen"].get(key, now.date().isoformat())
        r["due"] = r["due"] or (pins.day(kept["seen"][key]) + datetime.timedelta(days=deadlines[r["tier"]]["security"])).isoformat()
        kept["advisories"][key] = [r["version"], r["fixed"], r["severity"], r["due"]]
    accepted = acceptances(a.repo, data["commit"], now.date())
    state = {"rows": keyed(rows), "digests": keep, **kept, "acceptances": old["acceptances"] if accepted is None else {
        a_["name"]: [str(a_["issue"]), a_["status"], a_["expires"]] for a_ in accepted}}
    body = compose(data, rows, found, accepted, missing, state, now)

    if issue is None:
        made = json.loads(gh("--method", "POST", "repos/{owner}/{repo}/issues", "--input", "-", given={"title": TITLE, "body": body}))
        print(f"dependency-watch: pass: opened #{made['number']} with {len(rows)} rows.")
        return 0
    number = int(issue["number"])
    if before is None:
        moved = ["- The last read could not be compared with: the body no longer holds it."]
    else:
        moved = [line for table, fields in FIELDS.items() for line in changes(before[table], state[table], fields)]
    if moved:
        more = [f"- and {len(moved) - COMMENT_ROWS} more, in the table."] if len(moved) > COMMENT_ROWS else []
        text = "\n".join([f"Changed since the last read, at commit {data['commit']}:", "", *moved[:COMMENT_ROWS], *more])
        gh("--method", "POST", f"repos/{{owner}}/{{repo}}/issues/{number}/comments", "--input", "-", given={"body": text})
    gh("--method", "PATCH", f"repos/{{owner}}/{{repo}}/issues/{number}", "--input", "-", given={"body": body})
    print(f"dependency-watch: pass: rewrote #{number} with {len(rows)} rows, {len(moved)} changed.")
    return 0


def age(a) -> int:
    try:
        os.chdir(a.repo)  # gh reads the repository from the directory it runs in
        issue = standing_issue()
        found = READ_AT.search(issue["body"] or "") if issue else None
        at = datetime.datetime.strptime(found.group(1), TIME) if found else None
    except (Stop, OSError, KeyError, TypeError, ValueError) as error:
        print(f"its standing issue could not be read: {error}")
        return 1
    if issue is None:
        print(f'no open issue "{TITLE}", so nothing says which dependencies are overdue. Run the workflow dependency-watch.yml')
        return 1
    if at is None:
        print(f"#{issue['number']} has no time of read")
        return 1
    since = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None) - at
    said = f"#{issue['number']} was read at {found.group(1)}"
    if since < -datetime.timedelta(hours=1):
        print(f"{said}, which is in the future")
        return 1
    if since > datetime.timedelta(days=STALE_DAYS):
        print(f"{said}, over {STALE_DAYS} days ago. Look at the runs of dependency-watch.yml: GitHub may have disabled it")
        return 1
    print(said)
    return 0


def main(argv) -> int:
    ap = argparse.ArgumentParser(prog="dependency_watch.py")
    sub = ap.add_subparsers(dest="command", required=True)
    for name, folder in (("gather", "--out"), ("report", "--inputs")):
        command = sub.add_parser(name)
        command.add_argument("--repo", required=True)
        command.add_argument("--commit", default="HEAD")
        command.add_argument(folder, required=True)
        if name == "report":
            command.add_argument("--now")
    sub.add_parser("age").add_argument("--repo", required=True)
    a = ap.parse_args(argv)
    try:
        return {"gather": gather, "report": report, "age": age}[a.command](a)
    except Stop as error:
        err(f"fail: {error}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
