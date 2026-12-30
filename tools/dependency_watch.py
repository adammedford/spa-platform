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

**Report-only.** It exits 0 whatever is overdue or unrecognised, and the body says so. It exits 1 when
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
import pathlib
import re
import subprocess
import sys
import tempfile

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
NOT_READ = "not read"
TIME = "%Y-%m-%dT%H:%M:%SZ"
READ_AT = re.compile(r"^Read at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)", re.M)
STATE = re.compile(r"^<!-- dependency-watch-state (\{.*\}) -->\s*$", re.M)

# Whose releases an image follows on GitHub, and the package its advisories are filed under, "" where
# GitHub's database has none. The nginx image is left out: its tag names a distribution, 1.30.9-trixie,
# which the inventory cannot order.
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
        if state and all(isinstance(v, list) and len(v) == 4 for v in state["rows"].values()) \
                and all(pins.day(d) for seen in state["digests"].values() for d in seen.values()):
            return state
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
    return None


def write_state(state: dict) -> str:
    # An HTML comment ends at "-->", so no two hyphens stand together: \u002d is a hyphen to JSON.
    return "<!-- dependency-watch-state " + json.dumps(state, sort_keys=True, separators=(",", ":")).replace("--", "-\\u002d") + " -->"


def table_rows(data: dict, unread) -> list:
    """Each dependency as {name, version, newest, status, tier, due, overdue, note}, from the
    inventory's output. `unread` is whether the advisories went unread: a row nothing newer was found
    for is then not known to be current."""
    undated = {f["pin"] for f in data["findings"] if f["kind"] == "no-release-date"}
    out = []

    def add(name, key, version, newest, row):
        status = row["status"]
        if status == "not-checked" or (status == "current" and unread):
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


def changes(before: dict, after: dict) -> list:
    out = [f"- {code(k)} is new: in use {code(v[0])}, newest {code(v[1])}, {code(v[2])}, due {code(v[3])}." for k, v in after.items() if k not in before]
    out += [f"- {code(k)} is gone." for k in before if k not in after]
    for k, now in after.items():
        if k in before and before[k] != now:
            moved = [f"{field} {code(old)} to {code(new)}" for field, old, new in zip(("in use", "newest", "status", "due"), before[k], now) if old != new]
            out.append(f"- {code(k)}: {', '.join(moved)}.")
    return out


# The inventory's findings the table does not carry; a release with no date reads "not read" in its row.
SHOWN = {**pins.FAIL_TEXT, "hold-past-review": "the version hold {name} was due for review on {review}",
         "extension-expired": "the extension of {pin} on issue {issue} expired on {expires}",
         "unpinned-action": "the action {action} is pinned to no commit", "unpinned-image": "the image {image} is pinned to no digest",
         "unversioned-action": "the action {action} names no version beside its commit",
         "unpinned-base-image": "{dockerfile}: the base image {image} is pinned to no digest"}


def line_cells(r: dict) -> str:
    return f"| {code(r['name'])} | {code(r['version'])} | {code(r['newest'])} | {r['status']} | {r['tier']} | {r['due']}{', ' + r['note'] if r['note'] else ''} |"


def by_due(rows: list) -> list:
    return sorted(rows, key=lambda r: (pins.day(r["due"]) or datetime.date.max, r["name"].lower()))


def compose(data: dict, rows: list, missing: list, state: dict, now: datetime.datetime) -> str:
    overdue, unread = sum(r["overdue"] for r in rows), sum(NOT_READ in (r["status"], r["due"]) for r in rows)
    lines = [f"Read at {now.strftime(TIME)}, at commit {data['commit']}.", "",
             f"**{overdue} overdue, {unread} not read, of {len(rows)}.** This job is report-only: it passes whatever is overdue or not "
             "recognised, until the catch-up batches of #2079 are done.", "",
             "A deadline counts from the oldest newer release not taken, so a row can be overdue on the day it first appears "
             "(ADR-0050). \"not read\" means a source did not answer, or none is read for that dependency. It never means current. "
             "GitHub's advisory database says which releases are security releases; it files nothing for the images of hadolint, "
             "the AWS CLI and the SBOM generator, nor for a base image's digest, so those are never marked.", "",
             "| Dependency | In use | Newest | Status | Tier | Due |", "| --- | --- | --- | --- | --- | --- |", *map(line_cells, by_due(rows))]
    if missing:
        lines += ["", "## Sources not read", "", *(f"- {m}" for m in missing)]
    found = [f"- {code(SHOWN[f['kind']].format(**f))}" for f in data["findings"] if f["kind"] in SHOWN]
    if found:
        lines += ["", "## Not recognised, unpinned or past a date", "", *found]
    lines += ["", "_Rewritten daily by `.github/workflows/dependency-watch.yml`. An edit made here is lost._", "", write_state(state)]
    body = "\n".join(lines) + "\n"
    if len(body) > BODY_LIMIT:
        raise Stop(f"the body is {len(body)} characters, over GitHub's {BODY_LIMIT}")
    return body


# Each input whose absence hides something the rows alone do not say.
SOURCES = {"advisories.json": "GitHub's advisory database: no release is dated and no row is called current",
           "releases.json": "Microsoft's .NET release index: .NET's own packages have no due date"}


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
                                  ("advisories", "advisories.json", given["advisories.json"]), ("releases", "releases.json", given["releases.json"]),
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
    rows = table_rows(data, given["advisories.json"] is None)
    state = {"rows": keyed(rows), "digests": keep}
    body = compose(data, rows, missing, state, now)

    if issue is None:
        made = json.loads(gh("--method", "POST", "repos/{owner}/{repo}/issues", "--input", "-", given={"title": TITLE, "body": body}))
        print(f"dependency-watch: pass: opened #{made['number']} with {len(rows)} rows.")
        return 0
    number = int(issue["number"])
    if before is None:
        moved = ["- The last read could not be compared with: the body no longer holds it."]
    else:
        moved = changes(before["rows"], state["rows"])
    if moved:
        more = [f"- and {len(moved) - COMMENT_ROWS} more, in the table."] if len(moved) > COMMENT_ROWS else []
        text = "\n".join([f"Changed since the last read, at commit {data['commit']}:", "", *moved[:COMMENT_ROWS], *more])
        gh("--method", "POST", f"repos/{{owner}}/{{repo}}/issues/{number}/comments", "--input", "-", given={"body": text})
    gh("--method", "PATCH", f"repos/{{owner}}/{{repo}}/issues/{number}", "--input", "-", given={"body": body})
    print(f"dependency-watch: pass: rewrote #{number} with {len(rows)} rows, {len(moved)} changed.")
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
    a = ap.parse_args(argv)
    try:
        return gather(a) if a.command == "gather" else report(a)
    except Stop as error:
        err(f"fail: {error}")
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
