#!/usr/bin/env python3
"""The accepted package advisories: Directory.Build.props's NuGetAuditSuppress items (#1673, #1679). Owner: integrator.

    python3 -I tools/nuget_audit_accepted.py [--expiry] [--today YYYY-MM-DD] [--root DIR]

CI fails a high or critical package advisory (NU1903, NU1904), and an accepted one is one
`NuGetAuditSuppress` item in Directory.Build.props, named by its advisory URL, with the issue that
tracks it and a date it was accepted and a date it expires, at most 30 days apart (#1673's answers,
https://github.com/adammedford/spa-platform/issues/1673#issuecomment-7684736177). NuGet reads the
items and suppresses what they name, and says nothing about an item that names no advisory
(https://learn.microsoft.com/en-us/nuget/concepts/auditing-packages#excluding-advisories), so
nothing in the build holds the rule. This does.

It asks MSBuild, not the XML: `dotnet msbuild <file> -getItem:NuGetAuditSuppress` prints the items
as evaluated, with their metadata and MSBuild's well-known `DefiningProjectFullPath`, the file that
declared each one (https://learn.microsoft.com/en-us/visualstudio/msbuild/evaluate-items-and-properties
and https://learn.microsoft.com/en-us/visualstudio/msbuild/msbuild-well-known-item-metadata).
Each file is evaluated twice: with MSBuild's default properties, as a local build evaluates it, and
with `-p:Configuration=Release`, as the advisory gate, ci.yml's `dotnet build --configuration
Release`, evaluates it; the rules below hold in both. An item conditioned on Release is effective in
the gate and absent from a default evaluation, and passed the first version of this (the review of
#1679). An item conditioned on any other property this does not set is still unseen.

- **The central items**, Directory.Build.props evaluated alone. Each fails, naming it, when it has
  no `Issue`, `Accepted` or `Expires`; when `Issue` is not an issue number; when a date is not
  YYYY-MM-DD; when `Expires` is before `Accepted` or more than 30 days after it; when two items name
  one advisory or two advisories share one issue; and when a file Directory.Build.props imports
  declared it, since the rule names one file.
- **Every project the solution lists**, evaluated as restore evaluates it. The decision on #1679
  (https://github.com/adammedford/spa-platform/issues/1679#issuecomment-7685044772) asks that an
  item declared outside the central file fail: a suppression reaches every project that evaluates
  it, so one in a project file, or in an import such as a folder's Directory.Build.targets, would
  accept an advisory the central rule never sees. Each item a project evaluates must be one the
  central file declared, with the central metadata, so a project's `Update` of a central item
  fails too. A project that leaves a central item out audits more, and passes.
- **With `--expiry` alone**, the dates against today (UTC, or `--today`): an item dated ahead of
  today fails, and one covers its advisory through its expiry day and fails from the day after, as
  tools/image_scan.py reads .github/image-scan-accepted.json. That verdict moves with the date, not
  with the change, so it is CI's alone, like the image scan; tools/check.sh runs the rest.

A solution that lists no project, a command that fails or prints anything but the listing, and a
missing `dotnet` are not judged (CODING_STANDARDS.md, "A check fails closed"). Exit 0 is a pass, 1
an item the rule fails, 2 an input it could not judge. Its lines say "nuget-audit-accepted:", and
its last line is its verdict, on standard error when it fails. `--root` names the checkout to read,
for the companion, tools/nuget_audit_accepted_tests.py.
"""

from __future__ import annotations

import concurrent.futures
import datetime
import json
import os
import pathlib
import re
import subprocess
import sys
import xml.etree.ElementTree as ET

MAX_DAYS = 30
METADATA = ("Issue", "Accepted", "Expires")
# From Python 3.11, date.fromisoformat also reads 20261201 and 2026-W50-1, so the shape is held here:
# https://docs.python.org/3/library/datetime.html#datetime.date.fromisoformat
DATE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
ISSUE = re.compile(r"^[1-9][0-9]*$")
# None is MSBuild's default; "Release" is the configuration ci.yml's Build step, the advisory gate,
# builds, which the companion reads from the workflow.
CONFIGURATIONS = (None, "Release")


class Unjudged(Exception):
    """An input the rule could not judge: exit 2."""


def out(line: str):
    print(f"nuget-audit-accepted: {line}")


def err(line: str):
    print(f"nuget-audit-accepted: {line}", file=sys.stderr)


def evaluate(path: pathlib.Path, root: pathlib.Path, configuration: str | None) -> list[dict]:
    """The NuGetAuditSuppress items MSBuild evaluates in path, under configuration when one is named."""
    name = path.relative_to(root).as_posix()
    if configuration:
        name += f" with Configuration={configuration}"
    chosen = [f"-p:Configuration={configuration}"] if configuration else []
    try:
        completed = subprocess.run(["dotnet", "msbuild", str(path), *chosen, "-getItem:NuGetAuditSuppress"],
                                   cwd=root, capture_output=True, text=True, timeout=300, check=False)
    except FileNotFoundError:
        raise Unjudged("dotnet is not on PATH") from None
    except subprocess.TimeoutExpired:
        raise Unjudged(f"evaluating {name} did not finish in 300 seconds") from None
    if completed.returncode != 0:
        tail = (completed.stdout + completed.stderr).strip().splitlines()[-3:]
        raise Unjudged(f"evaluating {name} exited {completed.returncode}: {' / '.join(tail)}")
    try:
        items = json.loads(completed.stdout)["Items"]["NuGetAuditSuppress"]
    except (ValueError, KeyError, TypeError):
        raise Unjudged(f"evaluating {name} printed no NuGetAuditSuppress listing") from None
    if not isinstance(items, list) or not all(
            isinstance(i, dict) and isinstance(i.get("Identity"), str)
            and isinstance(i.get("DefiningProjectFullPath"), str) for i in items):
        raise Unjudged(f"evaluating {name} printed a listing whose items are not MSBuild's")
    return items


def projects(root: pathlib.Path) -> list[str]:
    """The project paths SpaPlatform.slnx lists, read by each element's local name, so a root
    written with an xmlns still finds them, as tools/restore_floor_tests.py reads it (#1647)."""
    solution = root / "SpaPlatform.slnx"
    try:
        tree = ET.fromstring(solution.read_text())
    except (OSError, ET.ParseError) as error:
        raise Unjudged(f"SpaPlatform.slnx could not be read: {error}") from None
    found = [e.get("Path") for e in tree.iter() if e.tag.rpartition("}")[2] == "Project"]
    if not found or not all(found):
        raise Unjudged("solution discovery found no projects in SpaPlatform.slnx, "
                       "so no project's suppressions would be read")
    return found


def date(value: str) -> datetime.date | None:
    if not DATE.match(value):
        return None
    try:
        return datetime.date.fromisoformat(value)
    except ValueError:
        return None


def same_file(a: str, b: pathlib.Path) -> bool:
    return os.path.realpath(a) == os.path.realpath(b)


def check_central(items: list[dict], central: pathlib.Path) -> list[str]:
    broken: list[str] = []
    issues: dict[str, str] = {}
    seen: set[str] = set()
    for entry in items:
        url = entry["Identity"]
        where = f"the accepted advisory {url}"
        if not same_file(entry["DefiningProjectFullPath"], central):
            broken.append(f"{where} is declared in {entry['DefiningProjectFullPath']}, not in "
                          "Directory.Build.props itself")
        if url in seen:
            broken.append(f"{where} is accepted twice")
        seen.add(url)
        missing = [key for key in METADATA if not entry.get(key)]
        if missing:
            broken.append(f"{where} has no {', '.join(missing)}")
        issue = entry.get("Issue") or ""
        if issue and not ISSUE.match(issue):
            broken.append(f"{where} has Issue {issue!r}, not an issue number")
        elif issue:
            if issue in issues:
                broken.append(f"{where} shares issue {issue} with {issues[issue]}: one issue for each advisory")
            issues.setdefault(issue, url)
        since = until = None
        for key in ("Accepted", "Expires"):
            value = entry.get(key) or ""
            if value and date(value) is None:
                broken.append(f"{where} has {key} {value!r}, not a YYYY-MM-DD date")
        if entry.get("Accepted") and entry.get("Expires"):
            since, until = date(entry["Accepted"]), date(entry["Expires"])
        if since and until:
            if until < since:
                broken.append(f"{where} expires on {until}, before it was accepted on {since}")
            elif (until - since).days > MAX_DAYS:
                broken.append(f"{where} runs from {since} to {until}, more than {MAX_DAYS} days (#1673)")
    return broken


def check_expiry(items: list[dict], today: datetime.date) -> list[str]:
    broken: list[str] = []
    for entry in items:
        url = entry["Identity"]
        since, until = date(entry.get("Accepted") or ""), date(entry.get("Expires") or "")
        if since and since > today:
            broken.append(f"the accepted advisory {url} is dated {since}, ahead of today, {today}")
        if until and today > until:
            broken.append(f"the accepted advisory {url} expired on {until}; today is {today}")
    return broken


def key(entry: dict) -> tuple:
    return (entry["Identity"],) + tuple(entry.get(k) for k in METADATA)


def check_project(name: str, items: list[dict], central: pathlib.Path, governed: set[tuple]) -> list[str]:
    broken: list[str] = []
    for entry in items:
        url, defined = entry["Identity"], entry["DefiningProjectFullPath"]
        if not same_file(defined, central):
            broken.append(f"{name} evaluates the accepted advisory {url} from {defined}: "
                          "an accepted advisory is declared in Directory.Build.props alone")
        elif key(entry) not in governed:
            got = ", ".join(f"{k}={entry.get(k)}" for k in METADATA)
            broken.append(f"{name} evaluates the accepted advisory {url} as {got}, "
                          "which is not how Directory.Build.props declares it")
    return broken


def main(argv: list[str]) -> int:
    root = pathlib.Path(__file__).resolve().parent.parent
    today = datetime.datetime.now(datetime.timezone.utc).date()
    expiry = False
    args = list(argv)
    try:
        while args:
            arg = args.pop(0)
            if arg == "--expiry":
                expiry = True
            elif arg in ("--today", "--root"):
                if not args:
                    raise Unjudged(f"{arg} needs a value")
                value = args.pop(0)
                if arg == "--root":
                    root = pathlib.Path(value).resolve()
                else:
                    parsed = date(value)
                    if parsed is None:
                        raise Unjudged(f"--today {value!r} is not a YYYY-MM-DD date")
                    today = parsed
            else:
                raise Unjudged(f"{arg} is not an argument this reads")

        central = root / "Directory.Build.props"
        listed = projects(root)
        runs = [(configuration, path) for configuration in CONFIGURATIONS for path in [None, *listed]]
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            evaluated = list(pool.map(
                lambda run: run + (evaluate(central if run[1] is None else root / run[1], root, run[0]),), runs))
    except Unjudged as error:
        err(f"fail: not judged: {error}.")
        return 2

    # Each configuration is judged on its own; an item both evaluate is reported once.
    broken: list[str] = []
    urls: set[str] = set()
    for configuration in CONFIGURATIONS:
        items = next(found for c, p, found in evaluated if c == configuration and p is None)
        urls.update(entry["Identity"] for entry in items)
        broken += check_central(items, central)
        if expiry:
            broken += check_expiry(items, today)
        governed = {key(entry) for entry in items}
        for c, name, found in evaluated:
            if c == configuration and name is not None:
                broken += check_project(name, found, central, governed)
    broken = list(dict.fromkeys(broken))

    count = "no accepted advisory" if not urls else (
        "1 accepted advisory" if len(urls) == 1 else f"{len(urls)} accepted advisories")
    dates = f", dated against {today}" if expiry else "; the dates are CI's, under --expiry"
    if broken:
        for line in broken:
            err(line + ".")
        err(f"fail: {len(broken)} broken in {count} across {len(listed)} projects.")
        return 1
    out(f"pass: {count} in Directory.Build.props, and no other in {len(listed)} projects{dates}.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
