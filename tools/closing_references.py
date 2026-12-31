#!/usr/bin/env python3
"""Reads which tickets a pull request's description would close, and refuses a description that
closes a ticket no non-merge commit names, or one whose closing references are not the tickets
GitHub lists for it.

Owner: integrator. Moved out of tools/land.sh by #1741, ticket 1 of the spec #1701, whose
interface, statuses and sentences are #1701's "Implementation Decisions" and whose answers Adam
gave on 2026-12-14 (#1701, "Decided in a session: the open questions", Q1 to Q11). It is the
closing-reference rule's one implementation: tools/land.sh runs the lookup form, and
tools/commit_messages.py the stdin form for .claude/workflows/review-queue.js (#1742). Two forms,
which apply the rule to the same input alike (the shape #488 gave tools/review_record.py); the
lookup form alone also holds the description to GitHub's list:

    python3 -I tools/closing_references.py --pr <number> --base <branch> --head <40-hex head>
    python3 -I tools/closing_references.py  < {"description": "<text>", "commits": ["<message>", ...]}

    0  standard output: each closing reference as #n, one to a line, in the description's order,
       repeats kept; nothing when the description closes nothing
    1  standard error: one sentence, the refusal and its remedy; standard output empty
    2  standard error: one line on why it could not judge; standard output empty

**The lookup form** is what tools/land.sh runs before every merge, with or without --unreviewed.
It reads the description with `gh pr view <number> --json body --jq .body`, the call land.sh made
at the same point before this reader existed, then GitHub's list of the tickets the description
closes, whatever the description holds ("What GitHub lists" below), and only when the description
holds a closing reference does it read the commits: a `git cat-file` check that the clone holds the
head, a fetch of the head by sha when it does not, the way actions/checkout fetches a pull request's
commit (https://github.com/actions/checkout), then the non-merge messages from origin/<base> to the
head. It takes the head as given and never reads it again, because land.sh pins its merge to the
head it read once (ADR-0022 decision 4). gh's and git's output pass undecoded, and their words,
which can run to several lines, are folded onto the one status-2 line. **The stdin form** takes one
row of .claude/workflows/fixtures/closing-references.json minus its answer: exactly `description`, a
string, and `commits`, a list of strings, the non-merge messages oldest first. An empty list is a
real range, a pull request whose commits are all merges, and refuses every closing reference. Any
other key exits 2 naming it. Each string becomes bytes with `surrogateescape`, so a caller that
decoded git's or gh's bytes the same way hands this form the bytes the lookup form reads; a lone
surrogate outside U+DC80 to U+DCFF stands for no byte and exits 2 naming its field. Both forms call
one judging function, private to this module; the status table, the stdin shape and the lookup
form's arguments are the reader's whole interface (#1701 Q1). The stdin form reads nothing but
standard input, so it makes no check against GitHub's list. One function writes every refusal
sentence around one subject, "the description of #n" in the lookup form and "the description" in the
stdin form, so no sentence words its subject its own way.

**Why the rule exists.** A closing reference in the description, such as `Closes #n`, closes ticket
n when the pull request merges into the default branch:
https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue.
So each n has to be a ticket the branch did work for (#566). On 2026-10-29 #536's branch was rebuilt
without e2fc266, the one commit naming #352, and its description still closed #352, whose work
change request #551 still carried; only a sub-agent's reading caught it. Every n a closing
reference names must appear as `#n`, or as the token `issue-n`, in the message (subject, body or
trailer) of a non-merge commit between the base and the pinned head. `issue-n` is how an overnight
lane's task commit names a ticket with no plan row, `Task issue-<n>: ...` in
.claude/workflows/overnight.js, where only the lane's merge carries `Ticket: #n`; without it the
check refused 13 of the 23 Closes lines of #529, on the overnight route (decided on #566:
https://github.com/adammedford/spa-platform/issues/566#issuecomment-6511060750). A ticket whose body
has a `**Plan row:** X` line gets task id X, so its lane commit, `Task X: ...`, names it only where
the lane wrote #n in the body; one that did not is refused, failing closed, and the refusal's
remedy applies. A merge is left out because its message names what it joins, which a rebuild can
keep after the commit that did the work is gone.

**What it reads as closing.** The form docs/agents/landing-work.md -> "Land it" asks for, and
.claude/workflows/morning.js reads, is one `Closes #n` to a line. The rule reads what GitHub
documents (#578): any of its closing keywords (close, closes, closed, fix, fixes, fixed, resolve,
resolves, resolved), in any case, an optional colon after it, then `#n`, anywhere in a line and as
many times to a line as it occurs, on the page cited above, so a `Fixes #n` written by hand still
has to name a ticket the branch did work for. The keyword is a whole word (`prefixes #3` closes
nothing), n is every digit after the `#`, and what follows the number, such as the carriage return
that ends each line of a description edited on the web, is ignored.

**What it refuses before any commit is read.** A keyword before `owner/repo#n`, GitHub's form for a
ticket of another repository, also closes a ticket here when owner/repo is this repository, and
telling the two apart would take a read of this repository's name, so the form is refused, failing
closed (CODING_STANDARDS.md -> "A check fails closed"): the refusal asks for `Closes #n`, the form
docs/agents/landing-work.md gives, and nothing here closes another repository's ticket. GitHub
issue URLs after the keyword are refused on the same basis (#806); a URL must not bypass the check
simply because the local #n reader does not recognize it. The closing-keywords page cited above does
not list a URL, and
https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/autolinked-references-and-urls
lists one as a reference and says nothing of closing, so which shapes close is observed, not
documented, and GitHub can change it: #1053's Answer holds the table, read on 2026-11-07.
`https://github.com/owner/repo/issues/n` closed its ticket, as it did with a trailing `/` or a
`#fragment`, which the pattern reads because it does not anchor the URL's end. `http://`, `www.` and
no scheme closed nothing; the pattern still refuses the first two, because a needless refusal costs
a rewrite and a missed form merges a ticket no commit names. GitHub also closed on the URL of a
Markdown link, `[text](url)` or `[text][ref]`, on the URL inside `<url>` or `<a href>`, and on
`GH-n` (#1147), and each is refused before a commit is read. `GH-n` in any case is refused as
`owner/repo#n` is, and not read as `#n`. A keyword, an optional colon and whitespace, then `[` or `<`
refuses the description when it holds a GitHub issue URL on any line, since a reference-style
link's target and a link broken over two lines put the URL on another line; the rule parses no
Markdown, so `Fixes <thing>` beside an unrelated issue URL is refused too, and so is a link inside a
code span, which GitHub did not close on: the remedy is to reword it. The owner/repo, GH-n and URL
forms are refused on the first line holding one; the link form is looked for once the whole
description is read for those, so either of them wins over it, and on the first line holding a link
form the last on that line is named. On a line holding two refused forms the last is named, as
land.sh's greedy prefix found it (f0f30f93, #806). The rows of the table from "GH-n is refused, not
read as #n, though a commit names #26" on name each form refused and four that merge: a relative
link, the keyword alone on its line and a bold link, none of which closed on GitHub, and a link
beside a pull request's URL, which is no issue URL.

**What GitHub lists** (#1713, decided in
https://github.com/adammedford/spa-platform/issues/1713#issuecomment-7723741610). Which forms close
is observed, so a form this rule does not read could close a ticket unseen, as three did (#578,
#806, #1147). GitHub states its own answer before the merge, and the lookup form reads it with
`gh pr view <number> --json closingIssuesReferences` straight after the description, before any
commit. The two sides are compared as sets of owner/repository and number, so order and repeats
do not matter, and any difference is refused: a ticket GitHub alone lists, though a commit names
it, and one the description alone closes. GitHub also lists an issue linked by hand on the pull
request, and reads no keyword in a pull request whose base is not the default branch (the page
cited above), so both are refused as differences. A `#n` here is a ticket of the repository
the pull request is in, which its URL names; the URL is read only when both sides hold a reference,
since otherwise they are equal, both empty, or differ whatever the repository is called. A form
refused by the rule keeps its own sentence, which comes before this one.

A list that cannot be read, that is not in the shape gh prints
(https://github.com/cli/cli/blob/v2.96.0/api/query_builder.go, prClosingIssuesReferences) or that
cannot be shown complete exits 2. gh reads the list 100 to a page and follows every further page
(https://github.com/cli/cli/blob/v2.96.0/pkg/cmd/pr/shared/finder.go,
preloadPrClosingIssuesReferences), but prints no sign that it reached the last. A list ending
inside a page shows that it did; one whose length is a multiple of 100 is what a gh that stopped
early would print too, so it is not judged, at the cost of refusing a description that closes
exactly that many.

**What names a ticket.** `#n` and `issue-n` are matched in a message only where no digit follows, so
#35 is not found inside #352 nor issue-35 inside issue-352, and `issue-n` only where no letter,
digit or underscore comes before it.

**Bytes, never the locale** (#745, #1701 Q2). land.sh read the rule in the C locale whatever its
caller's, after b4bef84b: in a UTF-8 locale an é before a keyword hid it and a no-break space after
one was whitespace. This reader judges bytes with bytes patterns, so no class or case fold reaches
past ASCII and no flag can be forgotten: a word byte is a letter, a digit or `_`, whitespace is
space, tab, CR, LF, VT and FF, a digit is `[0-9]`, and every other byte is neither. Lines split on
LF alone. A long s, a dotted capital I and a digit outside ASCII are no keyword letter and no
digit, and a CR or VT between the keyword and `#` is whitespace, as rows 69 to 73 of the table pin.

Every row of the table runs through the stdin form in tools/closing_references_tests.py. Four run
through land.sh, so through the lookup form, in tools/land_tests.py: row 55, and the three rows
marked `locales` under C.UTF-8 (#1744). A change to the rule changes this reader and the table in
one commit, or a companion fails.
Python 3.9 compatible, run under `python3 -I` (D-3 in docs/dependencies.md).
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from typing import Callable, List, Optional, Tuple

USAGE = ("the two forms are `closing_references.py --pr <number> --base <branch> --head <40-hex "
         "head>`, which reads the description and the commits itself, and `closing_references.py` "
         "with {\"description\": <text>, \"commits\": [<non-merge message>, ...]} on standard input")

NUMBER = re.compile(r"[0-9]+")
FULL_SHA = re.compile(r"[0-9a-f]{40}")

# The ASCII classes, written out: a word byte, a byte that is not one, and whitespace.
NOT_WORD = rb"[^A-Za-z0-9_]"
SPACE = rb"[ \t\r\n\x0b\x0c]"
# One part of owner/repo or of a URL path: no whitespace, `/` or `#`.
PART = rb"[^ \t\r\n\x0b\x0c/#]+"
KEYWORD = (rb"(?:[Cc][Ll][Oo][Ss][Ee](?:[Ss]|[Dd])?|[Ff][Ii][Xx](?:[Ee][Ss]|[Ee][Dd])?"
           rb"|[Rr][Ee][Ss][Oo][Ll][Vv][Ee](?:[Ss]|[Dd])?)")
ISSUE_URL = (rb"[Hh][Tt][Tt][Pp][Ss]?://(?:[Ww][Ww][Ww][.])?[Gg][Ii][Tt][Hh][Uu][Bb][.][Cc][Oo][Mm]/"
             + PART + rb"/" + PART + rb"/[Ii][Ss][Ss][Uu][Ee][Ss]/[0-9]+")
# Each pattern opens with the longest prefix ending in a byte that is not a word byte, or none, so a
# match is the last keyword on the line, as land.sh's bash ERE found it; group 1 is that prefix.
BEFORE = rb"(?:(.*" + NOT_WORD + rb"))?"
# A whole line closing #n, group 2 the n; the line is read again from its prefix for the one before.
CLOSING = re.compile(BEFORE + KEYWORD + rb":?" + SPACE + rb"*#([0-9]+)(?:[^0-9].*)?", re.DOTALL)
# Group 2 is the refused form: owner/repo#n, GH-n or a GitHub issue URL.
OTHER_REPOSITORY = re.compile(BEFORE + KEYWORD + rb":?" + SPACE + rb"*(" + PART + rb"/" + PART
                              + rb"#[0-9]+|[Gg][Hh]-[0-9]+|" + ISSUE_URL + rb")", re.DOTALL)
# Group 2 is the keyword through the `[` or `<` that opens the link.
LINK_FORM = re.compile(BEFORE + rb"(" + KEYWORD + rb":?" + SPACE + rb"*[\[<])", re.DOTALL)
ANY_ISSUE_URL = re.compile(ISSUE_URL)

# How many entries gh asks GitHub for at a time, the most a GraphQL connection gives:
# https://docs.github.com/en/graphql/guides/using-pagination-in-the-graphql-api
PAGE = 100
# The characters GitHub allows in an owner's login and a repository's name.
NAME = re.compile(r"[A-Za-z0-9._-]+")
PULL_REQUEST_URL = re.compile(rb"https://[^/\s]+/([A-Za-z0-9._-]+/[A-Za-z0-9._-]+)/pull/([0-9]+)")

# A refusal: which sentence, and the bytes it names (the form, the link, the unnamed tickets, or what
# each side of a difference from GitHub's list holds alone).
Refusal = Tuple[str, List[bytes]]


class Unjudged(Exception):
    """The reader could not judge: the message is its one status-2 line, as bytes."""


def judge(description: bytes, read_messages: Callable[[], List[bytes]],
          against_github: Callable[[List[bytes]], Optional[Refusal]] = lambda closes: None
          ) -> Tuple[List[bytes], Optional[Refusal]]:
    """The closing references of `description` as the digits of each, in its order with repeats
    kept, and the refusal, or None. `against_github` is handed those references, none included, and
    gives the refusal when GitHub's list differs; the stdin form has no list to hold them to.
    `read_messages` is called only when there is a reference, and gives the non-merge messages.
    Either may raise Unjudged."""
    closes: List[bytes] = []
    link = b""
    for line in description.split(b"\n"):
        other = OTHER_REPOSITORY.match(line)
        if other:
            return [], ("other repository", [other.group(2)])
        if not link:
            form = LINK_FORM.match(line)
            if form:
                link = form.group(2)
        in_line: List[bytes] = []
        found = CLOSING.fullmatch(line)
        while found:
            in_line.insert(0, found.group(2))
            found = CLOSING.fullmatch(found.group(1) or b"")
        closes.extend(in_line)
    if link and ANY_ISSUE_URL.search(description):
        return [], ("link", [link])
    differs = against_github(closes)
    if differs:
        return [], differs
    if closes:
        messages = b"\n".join(read_messages())
        unnamed = [n for n in closes
                   if not re.search(rb"(?:#" + n + rb"|(?<![A-Za-z0-9_])issue-" + n + rb")(?![0-9])",
                                    messages)]
        if unnamed:
            return [], ("unnamed", unnamed)
    return closes, None


def sentence(refusal: Refusal, subject: bytes, range_: bytes) -> bytes:
    """The refusal's one sentence: fixed text around `subject`, the description as the form names
    it, and, in the unnamed sentence, `range_`, the commits read, which only the lookup form has."""
    kind, named = refusal
    unreadable = (b", which this check cannot read against the commits here, so it does not merge. "
                  b"Write Closes #n for a ticket of this repository (docs/agents/landing-work.md -> "
                  b"Land it); a ticket of another repository is not closed from here.")
    if kind == "other repository":
        return (subject + b" closes " + named[0]
                + b", the owner/repo#n form, the GH-n form or a GitHub issue URL" + unreadable)
    if kind == "link":
        return (subject + b" closes through a link, " + named[0] + b", beside a GitHub issue URL"
                + unreadable)
    if kind == "github":
        return (subject + b" and GitHub's own list of the tickets it closes (closingIssuesReferences) "
                b"differ: " + b" and ".join(named) + b", so it does not merge. Write Closes #n for "
                b"each ticket the pull request completes, and take away any other closing form and "
                b"any issue linked by hand (docs/agents/landing-work.md -> Land it).")
    return (subject + b" closes" + b"".join(b" #" + n for n in named)
            + b", which no non-merge commit" + range_
            + b" names as #n or issue-n, so it does not merge. Name each in the commit that did its "
              b"work; a ticket the branch only advances takes a Ticket: #n line instead "
              b"(docs/agents/landing-work.md -> Land it).")


def fold(said: bytes) -> bytes:
    """A tool's words on one line: every run of ASCII whitespace one space."""
    return b" ".join(said.split())


def run(command: List[str]) -> subprocess.CompletedProcess:
    """One gh or git call, its output undecoded; a command that cannot start is no judgement."""
    try:
        return subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as problem:
        raise Unjudged(f"`{command[0]}` could not start ({problem.strerror}); the lookup form "
                       f"needs gh and git on PATH".encode()) from None


def said(tool: str, completed: subprocess.CompletedProcess) -> bytes:
    words = fold(completed.stderr)
    if not words:
        return f"{tool} exited {completed.returncode} and said nothing".encode()
    return tool.encode() + b" said: " + words


def github_list(pr: str) -> List[Tuple[str, str]]:
    """GitHub's list of the tickets #pr closes, each as (owner/repository, number), whole."""
    cannot = (f"could not read which tickets GitHub lists #{pr} as closing "
              f"(closingIssuesReferences), so its closing references cannot be checked; ")
    view = run(["gh", "pr", "view", pr, "--json", "closingIssuesReferences"])
    if view.returncode != 0:
        raise Unjudged(cannot.encode() + said("gh", view) + b".")
    try:
        answer = json.loads(view.stdout.decode("utf-8"))
    except ValueError:
        raise Unjudged(f"{cannot}gh printed no JSON.".encode()) from None
    entries = answer.get("closingIssuesReferences") if isinstance(answer, dict) else None
    if not isinstance(entries, list):
        raise Unjudged(f"{cannot}gh printed no such list.".encode())
    tickets = []
    for i, entry in enumerate(entries):
        number = entry.get("number") if isinstance(entry, dict) else None
        repository = entry.get("repository") if isinstance(entry, dict) else None
        name = repository.get("name") if isinstance(repository, dict) else None
        owner = repository.get("owner") if isinstance(repository, dict) else None
        login = owner.get("login") if isinstance(owner, dict) else None
        # type() rather than isinstance, which takes True for the number 1.
        if (type(number) is not int or number < 1
                or not all(isinstance(part, str) and NAME.fullmatch(part) for part in (login, name))):
            raise Unjudged(f"{cannot}closingIssuesReferences[{i}] is not an issue's number, "
                           f"repository name and owner login.".encode())
        tickets.append((f"{login}/{name}", str(number)))
    if tickets and len(tickets) % PAGE == 0:
        raise Unjudged(f"{cannot}gh printed {len(tickets)} entries, which ends on a full page of "
                       f"{PAGE}, so nothing shows that it read the last one.".encode())
    return tickets


def repository_of(pr: str) -> str:
    """The owner/repository #pr is in, which a closing reference `#n` in its description means."""
    cannot = (f"could not read which repository #{pr} is in, so its closing references cannot be "
              f"held to GitHub's list; ").encode()
    view = run(["gh", "pr", "view", pr, "--json", "url", "--jq", ".url"])
    if view.returncode != 0:
        raise Unjudged(cannot + said("gh", view) + b".")
    url = PULL_REQUEST_URL.fullmatch(view.stdout.rstrip(b"\n"))
    if not url or url.group(2) != pr.encode():
        raise Unjudged(cannot + b"gh printed '" + fold(view.stdout) + b"', which is not the URL of #"
                       + pr.encode() + b".")
    return url.group(1).decode()


def look_up(pr: str, base: str, head: str) -> Tuple[List[bytes], Optional[Refusal]]:
    """The judgement of #pr's description against GitHub's list of the tickets it closes and the
    commits from origin/base to head."""
    view = run(["gh", "pr", "view", pr, "--json", "body", "--jq", ".body"])
    if view.returncode != 0:
        raise Unjudged(f"could not read the description of #{pr}, so its closing references "
                       f"cannot be checked; ".encode() + said("gh", view) + b".")
    # As `$(...)` read it in land.sh: `--jq .body` ends the text with a newline, and every trailing
    # newline goes.
    description = view.stdout.rstrip(b"\n")
    # Read here, before the description is judged, so a list that cannot be read stops a landing
    # whose description seems to close nothing.
    listed = github_list(pr)

    def against_github(closes: List[bytes]) -> Optional[Refusal]:
        # An empty side needs no repository: the sides are equal only when both are.
        here = repository_of(pr) if closes and listed else ""
        ours = [(here, n.decode()) for n in closes]
        github_alone = [f" {repository}#{n}" for repository, n in dict.fromkeys(listed)
                        if (repository, n) not in ours]
        ours_alone = [f" #{n}" for repository, n in dict.fromkeys(ours)
                      if (repository, n) not in listed]
        sides = []
        if github_alone:
            sides.append(f"GitHub alone lists{''.join(github_alone)}".encode())
        if ours_alone:
            sides.append(f"the description alone closes{''.join(ours_alone)}".encode())
        return ("github", sides) if sides else None

    def read_messages() -> List[bytes]:
        cannot = (f"could not read the commits of #{pr} up to {head}, so the tickets its closing "
                  f"references name cannot be checked; ").encode()
        if run(["git", "cat-file", "-e", f"{head}^{{commit}}"]).returncode != 0:
            fetched = run(["git", "fetch", "-q", "origin", head])
            if fetched.returncode != 0:
                raise Unjudged(cannot + said("git", fetched) + b".")
        log = run(["git", "log", "--no-merges", "--format=%B", f"origin/{base}..{head}"])
        if log.returncode != 0:
            raise Unjudged(cannot + said("git", log) + b".")
        return [log.stdout]

    return judge(description, read_messages, against_github)


def from_stdin(raw: bytes) -> Tuple[bytes, List[bytes]]:
    """The description and the messages of a row on standard input, as bytes."""
    shape = ("the stdin form takes {\"description\": <text>, \"commits\": [<non-merge message>, "
             "...]} and nothing else")
    try:
        row = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise Unjudged(f"standard input is not JSON; {shape}.".encode()) from None
    if not isinstance(row, dict):
        raise Unjudged(f"standard input is not an object; {shape}.".encode())
    unknown = sorted(key for key in row if key not in ("description", "commits"))
    if unknown:
        raise Unjudged(f"standard input has the key {', '.join(map(repr, unknown))}; {shape}."
                       .encode("utf-8", "backslashreplace"))
    for key in ("description", "commits"):
        if key not in row:
            raise Unjudged(f"standard input has no {key}; {shape}.".encode())
    if not isinstance(row["commits"], list):
        raise Unjudged(f"the commits are not a list; {shape}.".encode())
    fields = [("description", row["description"])]
    fields += [(f"commits[{i}]", message) for i, message in enumerate(row["commits"])]
    encoded = []
    for field, value in fields:
        if not isinstance(value, str):
            raise Unjudged(f"{field} is not a string; {shape}.".encode())
        try:
            encoded.append(value.encode("utf-8", "surrogateescape"))
        except UnicodeEncodeError:
            raise Unjudged(f"{field} holds a lone surrogate outside U+DC80 to U+DCFF, which stands "
                           f"for no byte, so it cannot be read as the bytes git or gh would give"
                           .encode()) from None
    return encoded[0], encoded[1:]


def parse(arguments: List[str]) -> Optional[Tuple[str, str, str]]:
    """(pull request, base, head) for the lookup form, or None for the stdin form."""
    if not arguments:
        return None
    if (len(arguments) != 6 or arguments[0] != "--pr" or arguments[2] != "--base"
            or arguments[4] != "--head"):
        raise Unjudged(f"{arguments!r} is in neither form; {USAGE}.".encode("utf-8", "backslashreplace"))
    pr, base, head = arguments[1], arguments[3], arguments[5]
    if not NUMBER.fullmatch(pr):
        raise Unjudged(f"--pr takes a pull request number, and {pr!r} is not one; {USAGE}."
                       .encode("utf-8", "backslashreplace"))
    if not base:
        raise Unjudged(f"--base takes the pull request's base branch, and it is empty; {USAGE}."
                       .encode())
    if not FULL_SHA.fullmatch(head):
        raise Unjudged(f"--head takes a full commit sha, and {head!r} is not one; {USAGE}."
                       .encode("utf-8", "backslashreplace"))
    return pr, base, head


def main(arguments: List[str]) -> int:
    try:
        lookup = parse(arguments)
        if lookup is None:
            description, messages = from_stdin(sys.stdin.buffer.read())
            closes, refusal = judge(description, lambda: messages)
            subject, range_ = b"the description", b""
        else:
            pr, base, head = lookup
            closes, refusal = look_up(pr, base, head)
            subject = f"the description of #{pr}".encode()
            range_ = f" between origin/{base} and {head}".encode("utf-8", "surrogateescape")
    except Unjudged as problem:
        sys.stderr.buffer.write(problem.args[0] + b"\n")
        return 2
    if refusal is not None:
        sys.stderr.buffer.write(sentence(refusal, subject, range_) + b"\n")
        return 1
    sys.stdout.buffer.write(b"".join(b"#" + n + b"\n" for n in closes))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
