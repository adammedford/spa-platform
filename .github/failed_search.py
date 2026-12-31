#!/usr/bin/env python3
"""No shell script or workflow reads a failed search as an empty one. Owner: integrator.

CODING_STANDARDS.md, "A check fails closed", has the rule, and the local check and CI both broke it
(#2043, #2053, #2054, #2069): the first repair fixed some places and missed another in the same script
(#2076). This check refuses two of the forms those faults took:

- A `for` list filled by a search: `for x in $(find ...)`, and the same with `git` or `grep`, wherever
  the search stands in the substitution. The list keeps what the search printed and loses its exit
  status, so one that failed partway reads as a short list, and one that failed at once as no list.
- A failed classifier taken as an answer: `.github/touches.sh <half> || <name>=false`. The classifier
  exits 1 for no and above 1 when its search did not complete, and this reads both as no. Keeping the
  status, `|| status=$?`, is not this form, nor is handing the classifier to a command that judges its
  status, as ci.yml's `found` does.

It reads every tracked shell script, as .github/shell-parse.py finds them, every file under .githooks/,
and each `run:` block of the workflows under .github/workflows/. A comment, the text of a quoted string
and a here-document are not commands, so they are not judged. It parses no shell beyond that: a
search behind a function or a variable, a `while read` loop fed by one, and a pipe's status read by
an `if`, which was #2043's fault, all pass here. The standard still needs its reviewer.

It exits 1 when it finds either form, naming the file, the line and the fix, and 2 when it could not
judge: a listing that failed, a file it could not read, quoting that never closes, or no shell script or
no `run:` block to read at all.

Run from a checkout: python3 -I .github/failed_search.py
"""

from __future__ import annotations

import importlib.util
import os
import pathlib
import re
import subprocess
import sys

# Which tracked files are shell scripts is that check's to say.
_spec = importlib.util.spec_from_file_location("shell_parse", pathlib.Path(__file__).with_name("shell-parse.py"))
shell_parse = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(shell_parse)

SEARCHES = {"find", "git", "grep"}
CLASSIFIER = "touches.sh"

LOOP_FIX = ("assign the listing to a variable first, and fail when it fails: "
            'listed="$(...)" || exit 1, then loop over $listed')
CLASSIFIER_FIX = ("assign the listing to a variable first, and fail when it fails; then take only the "
                  "classifier's own 1 as a no, and fail on any other status")

# What stands for a quoted or escaped character that would otherwise read as syntax, and what stands
# for a quotation mark itself, which joins the words around it.
MASKED, JOINED = "_", "\0"
PLAIN = re.compile(r"[\w./=:$?-]")
HEREDOC = re.compile(r"<<(-?)[ \t]*(?:'([^'\n]+)'|\"([^\"\n]+)\"|\\?([\w.-]+))")
OPERATOR = re.compile(r"\|\||&&|;+|\n|(?<!>)\||(?<![<>])&(?!>)|[()`]")
CASE = re.compile(r"(?<![\w./$-])(case|esac)(?![\w./=-])")
FOR = re.compile(r"(?<![\w./$-])for[ \t]+[A-Za-z_]\w*\s+in(?=[ \t])")
ASSIGNMENT = re.compile(r"[A-Za-z_]\w*=\S*$")
# Words that may stand before a command's name.
BEFORE_A_COMMAND = {"!", "{", "if", "then", "elif", "else", "while", "until", "do", "time", "command", "env",
                    "exec", "builtin", "local", "export", "declare", "readonly"}


class Unjudged(Exception):
    """Something this check could not read, so it cannot say the tree is clean."""


class Shell:
    """A piece of shell with everything that is not a command masked, character for character, so that
    an offset in `masked` is the same offset in the text. `substitutions` maps the offset of each
    command substitution's first character to the offsets of its contents and of what follows it."""

    def __init__(self, text: str):
        self.text = text
        self.out = list(text)
        self.at = 0
        self.substitutions: dict[int, tuple[int, int, int]] = {}
        self.heredocs: list[tuple[str, bool]] = []
        self.code(None)
        if self.heredocs:
            raise Unjudged(f"the here-document {self.heredocs[0][0]} never ends")
        self.masked = "".join(self.out)

    def line(self, offset: int) -> int:
        return self.text.count("\n", 0, offset)

    def mask(self, start: int, end: int, keep: bool = False):
        """Masks a stretch: with keep, the characters of a plain word stay."""
        for i in range(start, end):
            if not (keep and PLAIN.match(self.text[i])):
                self.out[i] = MASKED

    def blank(self, start: int, end: int):
        for i in range(start, end):
            if self.text[i] != "\n":
                self.out[i] = " "

    def unclosed(self, what: str, start: int) -> Unjudged:
        return Unjudged(f"{what} opened on line {{}} never closes", self.line(start))

    def code(self, closer: str | None):
        """Commands, up to the closer: `)`, a backquote, or the end of the text."""
        text, opened, cases = self.text, self.at, 0
        while self.at < len(text):
            c, start = text[self.at], self.at
            if c == closer and not (c == ")" and cases):
                return
            if self.dollar_or_backquote(quoted=False):
                continue
            if c == "\\":
                self.escape()
            elif c == "'":
                self.single()
            elif c == '"':
                self.double()
            elif text.startswith("((", start):
                self.arithmetic(2)
            elif c == "(":
                self.at += 1
                self.code(")")
                self.close(")", "a parenthesis", start)
            elif c == "#" and (start == 0 or text[start - 1] in " \t\n;|&()`"):
                end = text.find("\n", start)
                self.at = len(text) if end < 0 else end
                self.blank(start, self.at)
            elif text.startswith("<<<", start):
                self.at += 3
            elif text.startswith("<<", start):
                found = HEREDOC.match(text, start)
                if not found:
                    raise Unjudged("a here-document on line {} has no delimiter this check can read", self.line(start))
                self.heredocs.append((found[2] or found[3] or found[4], found[1] == "-"))
                self.at = found.end()
                self.blank(start, self.at)
            elif c == "\n":
                self.at += 1
                self.skip_heredocs()
            elif word := CASE.match(text, start):
                # A pattern of a `case` ends in a `)` that closes nothing.
                if self.starts_a_command(start):
                    cases = cases + 1 if word[1] == "case" else max(cases - 1, 0)
                self.at = word.end()
            else:
                self.at += 1
        if closer:
            raise self.unclosed("a substitution or a parenthesis", opened)

    def starts_a_command(self, start: int) -> bool:
        before = "".join(self.out[:start]).rstrip(" \t")
        return not before or before[-1] in "\n;|&()`{" or re.search(r"(?<!\S)(do|then|else|in|!)$", before) is not None

    def close(self, closer: str, what: str, start: int):
        if not self.text.startswith(closer, self.at):
            raise self.unclosed(what, start)
        self.at += len(closer)

    def dollar_or_backquote(self, quoted: bool) -> bool:
        """An expansion, in commands or inside double quotes. False when there is none here."""
        text, start = self.text, self.at
        if text.startswith("$((", start):
            self.arithmetic(3)
        elif text.startswith("$(", start) or text[start] == "`":
            closer = "`" if text[start] == "`" else ")"
            self.at += len("`" if closer == "`" else "$(")
            inside = self.at
            self.code(closer)
            end = self.at
            self.close(closer, "a substitution", start)
            self.substitutions[start] = (inside, end, self.at)
        elif text.startswith("${", start):
            self.at += 2
            self.parameter(quoted, start)
        elif not quoted and text.startswith("$'", start):
            self.at += 1
            self.single(escapes=True)
        else:
            return False
        return True

    def escape(self):
        self.out[self.at] = JOINED
        if self.text[self.at + 1:self.at + 2] == "\n":
            # A continued line: the two lines are one.
            self.out[self.at] = self.out[self.at + 1] = " "
        else:
            self.mask(self.at + 1, min(self.at + 2, len(self.text)), keep=True)
        self.at += 2

    def single(self, escapes: bool = False):
        start = self.at
        self.at += 1
        while self.at < len(self.text) and self.text[self.at] != "'":
            self.at += 2 if escapes and self.text[self.at] == "\\" else 1
        self.close("'", "a single quote", start)
        self.mask(start + 1, self.at - 1, keep=True)
        self.out[start] = self.out[self.at - 1] = JOINED

    def double(self):
        start = self.at
        self.out[start] = JOINED
        self.at += 1
        while self.at < len(self.text) and self.text[self.at] != '"':
            here = self.at
            if self.text[here] == "\\":
                self.at += 2
                self.mask(here, min(self.at, len(self.text)))
            elif not self.dollar_or_backquote(quoted=True):
                self.at += 1
                self.mask(here, self.at, keep=True)
        self.close('"', "a double quote", start)
        self.out[self.at - 1] = JOINED

    def parameter(self, quoted: bool, start: int):
        """The rest of `${...}`. Inside double quotes a single quote is only a character."""
        self.out[self.at - 1] = MASKED
        while self.at < len(self.text) and self.text[self.at] != "}":
            here = self.at
            if self.text[here] == "\\":
                self.at += 2
                self.mask(here, min(self.at, len(self.text)))
            elif self.text[here] == "'" and not quoted:
                self.single()
            elif self.text[here] == '"':
                self.double()
            elif not self.dollar_or_backquote(quoted):
                self.at += 1
                self.mask(here, self.at)
        self.close("}", "a parameter expansion", start)
        self.out[self.at - 1] = MASKED

    def arithmetic(self, opening: int):
        start, depth = self.at, 2
        self.at += opening
        while self.at < len(self.text) and depth:
            depth += {"(": 1, ")": -1}.get(self.text[self.at], 0)
            self.at += 1
        if depth:
            raise self.unclosed("an arithmetic expression", start)
        self.mask(start, self.at)

    def skip_heredocs(self):
        """At the start of a line: the bodies of the here-documents the line before it opened."""
        for delimiter, tabs in self.heredocs:
            start = self.at
            while True:
                if self.at >= len(self.text):
                    raise Unjudged(f"the here-document {delimiter} opened above line {{}} never ends", self.line(start))
                end = self.text.find("\n", self.at)
                end = len(self.text) if end < 0 else end
                line = self.text[self.at:end]
                self.at = min(end + 1, len(self.text))
                if (line.lstrip("\t") if tabs else line) == delimiter:
                    break
            self.blank(start, self.at)
        self.heredocs = []


def commands(masked: str) -> list[tuple[int, list[str], str]]:
    """Each simple command: the offset of its first word, its words, and the operator after it."""
    found, start = [], 0
    for operator in [*OPERATOR.finditer(masked), None]:
        piece = masked[start:operator.start() if operator else len(masked)]
        words = piece.replace(JOINED, "").split()
        found.append((start + len(piece) - len(piece.lstrip()), words, operator[0] if operator else ""))
        start = operator.end() if operator else len(masked)
    return found


def names(words: list[str]) -> set[str]:
    """The programs a simple command runs: its own, by file name, and for xargs any word it is given."""
    while words and (words[0] in BEFORE_A_COMMAND or ASSIGNMENT.match(words[0])):
        words = words[1:]
    if words and words[0] in ("bash", "sh"):
        words = words[1:]
    run = words if words and os.path.basename(words[0]) == "xargs" else words[:1]
    return {os.path.basename(word) for word in run}


def loops(shell: Shell) -> list[int]:
    """The offset of each `for` whose list a search fills."""
    masked, found = shell.masked, []
    for loop in FOR.finditer(masked):
        at = loop.end()
        while at < len(masked) and masked[at] not in ";\n&|":
            if at not in shell.substitutions:
                at += 1
                continue
            inside, end, at = shell.substitutions[at]
            if any(names(words) & SEARCHES for _, words, _ in commands(masked[inside:end])):
                found.append(loop.start())
                break
    return found


def answers(shell: Shell) -> list[int]:
    """The offset of each classifier whose failure, whatever it was, sets a variable."""
    found = []
    listed = commands(shell.masked)
    for i, (offset, words, operator) in enumerate(listed):
        if CLASSIFIER not in names(words):
            continue
        for _, after, following in listed[i + 1:]:
            if operator not in ("||", "&&"):
                break
            if not after and following == "\n":
                continue  # A line may end after the operator.
            after = after[1:] if after[:1] == ["{"] else after
            if operator == "||" and len(after) == 1 and ASSIGNMENT.match(after[0]) and "$?" not in after[0]:
                found.append(offset)
                break
            operator = following
    return found


def judge(name: str, text: str, first: int = 1) -> list[tuple[str, int, str]]:
    """What is wrong in one piece of shell, whose first line is line `first` of the file."""
    try:
        shell = Shell(text)
    except Unjudged as problem:
        message, *line = problem.args
        raise Unjudged(f"could not read {name}: {message.format(*(first + n for n in line))}.") from None
    return [(name, first + shell.line(offset), f"a `for` list filled by a search loses its exit status: {LOOP_FIX}.")
            for offset in loops(shell)] + [
        (name, first + shell.line(offset), f"a failed {CLASSIFIER} is taken as an answer: {CLASSIFIER_FIX}.")
        for offset in answers(shell)]


RUN = re.compile(r"^( *(?:- +)*)(['\"]?)run\2 *:(?: +(.*))?$")
BLOCK = re.compile(r"[|>][-+0-9]*(?: +#.*)?$")


def run_blocks(text: str) -> list[tuple[int, str]]:
    """The shell of each `run:` key of a workflow, with the number of its first line. Read by
    indentation, because Python carries no YAML reader: a value is its line and every deeper line
    under it, whatever style it is written in."""
    lines, blocks, n = text.split("\n"), [], 0
    while n < len(lines):
        found = RUN.match(lines[n].rstrip("\r"))
        n += 1
        if not found:
            continue
        first, value, body = n, (found[3] or "").strip(), []
        while n < len(lines) and (not lines[n].strip() or len(lines[n]) - len(lines[n].lstrip(" ")) > len(found[1])):
            body.append(lines[n])
            n += 1
        while body and not body[-1].strip():
            body.pop()
        margin = min((len(line) - len(line.lstrip(" ")) for line in body if line.strip()), default=0)
        body = [line[margin:] for line in body]
        if BLOCK.match(value) or not value:
            first += 1
        else:
            if len(value) > 1 and value[0] == value[-1] and value[0] in "'\"" and not body:
                value = value[1:-1].replace("''", "'") if value[0] == "'" else value[1:-1].replace('\\"', '"')
            body.insert(0, value)
        if body:
            blocks.append((first, "\n".join(body)))
    return blocks


def read(root: str, name: str) -> str:
    try:
        return pathlib.Path(root, name).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as problem:
        raise Unjudged(f"could not read {name}: {problem}") from None


def check(root: str) -> tuple[list[tuple[str, int, str]], int, int]:
    """What is wrong in the checkout at `root`, and how many scripts and `run:` blocks were read."""
    try:
        tracked = [name for name in shell_parse.tracked(root) if not os.path.islink(os.path.join(root, name))]
        # Those it knows by name are read even when they are missing, which fails; the rest it finds.
        scripts = {name for name in tracked if name.endswith(".sh") or name.startswith(".githooks/")}
        scripts |= set(shell_parse.shell_scripts(root))
    except (OSError, subprocess.CalledProcessError) as problem:
        raise Unjudged(f"could not list the tracked files: {problem}") from None
    workflows = [name for name in tracked if re.fullmatch(r"\.github/workflows/[^/]+\.ya?ml", name)]
    found, blocks = [], 0
    for name in sorted(scripts):
        found += judge(name, read(root, name))
    for name in workflows:
        for first, block in run_blocks(read(root, name)):
            blocks += 1
            found += judge(name, block, first)
    if not scripts:
        raise Unjudged("found no tracked shell script, so none was judged.")
    if not blocks:
        raise Unjudged("found no `run:` block in .github/workflows/, so none was judged.")
    return sorted(found), len(scripts), blocks


def main() -> int:
    try:
        top = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True)
        if top.returncode != 0:
            raise Unjudged(f"could not find the checkout: {top.stderr.strip()}")
        found, scripts, blocks = check(top.stdout.rstrip("\n"))
    except (OSError, Unjudged) as problem:
        print(f"failed-search: not judged: {problem}", file=sys.stderr)
        return 2
    for name, line, problem in found:
        print(f"failed-search: {name}:{line}: {problem}", file=sys.stderr)
    if found:
        print(f"failed-search: fail: {len(found)} found.", file=sys.stderr)
        return 1
    print(f"failed-search: pass: {scripts} shell scripts and {blocks} workflow run blocks.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
