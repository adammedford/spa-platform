#!/usr/bin/env python3
"""The registry schema never stops accepting a schemaVersion (ADR-0047 decision 3; #1769). Owner: integrator.

    python3 -I tools/schema_version_monotonicity.py [--base <rev>]

During a rolling deployment two gateway builds read one registry document, and a build accepts
exactly the `schemaVersion` values its copy of contracts/registry.schema.json names (ADR-0019
decision 1). A schema that dropped one would make the next build refuse a document a running cell
still holds. So the values the schema accepts at HEAD must be 1 to some maximum with none missing,
and must include every value accepted

- at `--base`, the revision this change starts from, when one is given. An empty one is none given:
  CI passes what its decision step resolved, which is empty for a push with no base; and
- at the latest gate tag merged into HEAD: of the annotated tags named `g`, a digit and the rest, the
  one tagged last. The date orders them and not the number, since numbers fix no order: either
  of G7 and G9 may close second (contracts/gates.md, "G9 Fragments").

The values are read from `enum` or `const` under /properties/schemaVersion, the two ways a schema
names a finite set, and where both stand a document must satisfy both. Each schema is the one
committed at its revision, so an edit in the working tree is not judged until it is committed.

CI's Documents job runs this on every change, with the whole history and every tag. Its lines say
"schema-version-monotonicity:". Exit 0 is a pass; 1 a schema that breaks the rule; 2 an input it could
not judge, such as a revision that is not there, one holding no readable schema, or a history with no
gate tag, which is a checkout made without them (CODING_STANDARDS.md, "A check fails closed").
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys

SCHEMA = "contracts/registry.schema.json"
GATE_TAG = re.compile(r"^g[0-9]")


class Unjudged(Exception):
    """An input the rule could not judge: exit 2."""


def git(*args: str) -> str:
    try:
        done = subprocess.run(["git", *args], capture_output=True, text=True, check=False)
    except OSError as error:
        raise Unjudged(f"git did not run: {error}") from error
    if done.returncode != 0:
        raise Unjudged(f"git {' '.join(args)} failed: {done.stderr.strip().rstrip('.')}")
    return done.stdout


def accepted(revision: str) -> set[int]:
    """The schemaVersion values the schema committed at a revision accepts."""
    text = git("show", f"{revision}:{SCHEMA}")
    where = f"{SCHEMA} at {revision}"
    try:
        subschema = json.loads(text)["properties"]["schemaVersion"]
    except (ValueError, KeyError, TypeError) as error:
        raise Unjudged(f"{where} has no readable /properties/schemaVersion ({error!r})") from error
    sets = []
    if isinstance(subschema, dict):
        if "enum" in subschema:
            sets.append(subschema["enum"])
        if "const" in subschema:
            sets.append([subschema["const"]])
    # A bool is an int to Python and is not one to JSON Schema.
    if not sets or not all(isinstance(values, list) and all(type(value) is int for value in values)
                           for values in sets):
        raise Unjudged(f"{where} names no set of integers under schemaVersion, by enum or const")
    return set.intersection(*map(set, sets))


def latest_gate() -> str:
    """The latest annotated gate tag merged into HEAD."""
    # The last key is the first compared, so two gates tagged in the same second fall to their names:
    # https://git-scm.com/docs/git-for-each-ref, --sort.
    listed = git("for-each-ref", "--merged=HEAD", "--sort=version:refname", "--sort=taggerdate",
                 "--format=%(objecttype) %(refname:strip=2)", "refs/tags")
    gates = [name for kind, name in (line.split(" ", 1) for line in listed.splitlines())
             if kind == "tag" and GATE_TAG.match(name)]
    if not gates:
        raise Unjudged("no annotated gate tag is merged into HEAD; fetch the whole history and its tags")
    return gates[-1]


def said(values: set[int]) -> str:
    return ", ".join(str(value) for value in sorted(values))


def problems(head: set[int], earlier: list[tuple[str, set[int]]]) -> list[str]:
    found = []
    if not head:
        found.append(f"{SCHEMA} at HEAD accepts no schemaVersion.")
    else:
        missing = set(range(1, max(head) + 1)) - head
        below = {value for value in head if value < 1}
        if missing:
            found.append(f"{SCHEMA} at HEAD accepts {said(head)}, which misses {said(missing)}.")
        if below:
            found.append(f"{SCHEMA} at HEAD accepts {said(head)}, and {said(below)} is below 1.")
    for name, values in earlier:
        if values - head:
            found.append(f"{SCHEMA} at HEAD drops {said(values - head)}, which {name} accepts.")
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description="Refuse a registry schema that drops a schemaVersion.")
    parser.add_argument("--base", default="", help="the revision this change starts from; empty for none")
    base = parser.parse_args().base

    me = "schema-version-monotonicity"
    try:
        gate = latest_gate()
        revisions = [(f"the gate tag {gate}", f"refs/tags/{gate}")]
        if base:
            revisions.insert(0, (f"the base {base}", base))
        earlier = [(name, accepted(revision)) for name, revision in revisions]
        head = accepted("HEAD")
    except Unjudged as reason:
        print(f"{me}: not judged: {reason}.", file=sys.stderr)
        return 2

    found = problems(head, earlier)
    for problem in found:
        print(f"{me}: {problem}", file=sys.stderr)
    if found:
        print(f"{me}: fail: a build of this schema would refuse a registry document an earlier build accepts, "
              "or its versions are not 1 to a maximum (ADR-0047).", file=sys.stderr)
        return 1
    print(f"{me}: pass: HEAD accepts {said(head)}, every value accepted by "
          f"{' and '.join(name for name, _ in revisions)}{'' if base else '; no base was given'}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
