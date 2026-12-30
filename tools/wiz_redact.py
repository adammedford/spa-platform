#!/usr/bin/env python3
"""Redact a post of the `wiz` skill: text in on stdin, redacted text out on stdout. Owner: integrator.

    python3 -I tools/wiz_redact.py [--keep-last-four] < draft > post
    <an AWS read> 2>&1 | tee -a <record> | python3 -I tools/wiz_redact.py --stream

The `wiz` skill posts each stage's evidence to its ticket from captured output, and every post goes
through this script first (#259). It used to follow a paragraph of prose, which can fail quietly;
tools/wiz_redact_tests.py holds each rule to a case.

Before the first rule, in both modes, it removes every ANSI colour code: `ESC[`, digits and
semicolons, then `m` (#1950). The rules match plain text, so a colour code inside an account id or a
token would hide it from them, and one before `F-31:` hides that line from a search for its start.
Any other escape sequence is kept. It then applies ten rules, in this order:

1. A twelve-digit number, or one written 1234-5678-9012, becomes `<account>`. With
   --keep-last-four it becomes `<account-9012>`, for a ticket whose grill asks for the last four
   digits, as #125 does. Without the option no twelve-digit number survives on its own; a run of
   twelve digits inside a longer hexadecimal word, one whose letters and digits are all 0-9 and
   a-f (either case), is part of a hash, a `sha256:` image digest or a file's SHA-256, or of an ECS
   task id, and is kept, so a post carries the hash or the id whole (#1004, #1065). A run beside
   any other word (`web123456789012`) is still an account.
2. An ARN, `arn:aws:<service>:<region>:<account>:<resource>`, becomes its resource field, the part
   after the account: `arn:aws:iam::<account>:role/x` becomes `role/x`.
3. The value after `code=`, `state=`, `client_id=`, `client_secret=`, `code_verifier=`,
   `access_token=`, `refresh_token=`, `id_token=`, `X-Amz-Security-Token=`, `X-Amz-Signature=`,
   `ClientId`, `ClientSecret`, `SessionToken` or a parameter's `Value` becomes `<elided>`. A `Value`
   beside a `Key`, which is a tag's, is kept.
4. A JSON member named `clientId`, `secret`, `SecretString`, `AccessKeyId`, `SecretAccessKey`,
   `access_token`, `refresh_token`, `id_token`, `client_secret`, `code` or `state` becomes
   `"<elided>"`, whatever its value; so does a header held as a JSON member, `Cookie`,
   `Set-Cookie`, `Authorization` or one of rule 7's, in any case.
5. In a `Cookie:` or `Set-Cookie:` line, the value of every cookie becomes `<elided>`; its name and
   its attributes (`Path`, `Expires`, `HttpOnly` and the rest) are kept.
6. The credential after `Authorization:` becomes `<elided>`, its scheme (`Bearer`, `Basic`) kept; a
   `Bearer` token of sixteen characters or more elsewhere is elided the same way.
7. The value of an `X-XSRF-TOKEN:`, `X-CSRF-TOKEN:`, `RequestVerificationToken:` or
   `X-Amz-Security-Token:` header line becomes `<elided>`.
8. A client id Terraform prints (#468): the `[id=...]` on a line naming an
   `aws_cognito_user_pool_client` resource (`Creation complete`, `Refreshing state...`,
   `Destroying...`) becomes `[id=<elided>]`; a `clientId = "..."` attribute, its key quoted or not,
   as an apply's Outputs block prints the apps root's `clients`, becomes `clientId = "<elided>"`;
   and each word of 25 or 26 lowercase letters and digits, the two lengths of the cell's client ids
   and a shape no other id in the roots has, becomes `<elided>` where it is the whole of a named
   value or a whole member of its comma-separated list, with or without a space after the comma
   (#1950). The commas stay, so a reader can count the ids, and so does a member of another shape.
   The named values are:
   - an `id`, `client_id` or `value` attribute, on both sides of a plan's `->`, as a plan prints the
     client, the managed login branding's `client_id` and the mock API's environment;
   - a JSON member of those names, plain or inside an escaped string;
   - what follows `MockApi__App1Client`, `MockApi__App2Client` or `MockApi__FragmentClients` and a
     tab or `=`, as the CLI's text output, an environment assignment and a plan's map print it, the
     last on both sides of its `->` too.
   A bare word of that shape anywhere else is kept, since the shape alone fits other words.
9. A Cognito user pool id, a region, an underscore and nine letters and digits
   (`us-east-2_Ab3dE6gH9`, as the identity root's apply prints it and the issuer URL carries it),
   becomes `<user-pool>` (#1004). The nine must hold a digit or a capital, so a region beside a
   lower-case word (`us-east-2_telemetry`) is kept.
10. The SSM session id after `SessionId:` or `sessionId` becomes `<elided>`, as tunnel.sh's
   session manager plugin prints it on its `Starting session with SessionId: ...`,
   `Port 8443 opened for sessionId ....` and `Exiting session with sessionId: ....` lines, or as
   a JSON member (#1004); a sentence's closing full stop and a member's quotes are kept. The id
   inside the brackets of the plugin's `Connection accepted for session [...]` line, which it
   prints when a client connects through the forwarded port, becomes `[<elided>]` (#1196); a
   sentence with `for session` and no bracketed id is kept.

It catches shapes, not meaning, so the skill still reads the result once as a reviewer would.

A post that carries `AccessDenied` or `Access Denied`, read with its colour codes removed, is not
redacted at all: AWS answering that where it did not before is a stop of the skill's (ask about the
spend limit, per docs/agents/aws-rules.md), so the script writes nothing to stdout, one line to
stderr, and exits 3.
One shape is let through (#468): a whole line of P-04's passing cases,
`pass  <case>: 403 AccessDenied (<the kind of policy>)`, as verify-release-immutability.sh prints
it, since there the refusal is the evidence. Any other line naming the refusal still stops.

--stream is the terminal's mode (#468). Each line goes through the same ten rules as it arrives
and is flushed at once, so a long-running command reads live; `AccessDenied` passes through, since
the human has to see it to stop (the skill's rule 7), and the mode always exits 0. A rule that spans
lines, a JSON value broken over several, is applied to each line alone.

A usage error exits 2. Input that is not UTF-8 passes through byte for byte where no rule matches.

Standard library only, kept 3.9-compatible (D-3 in docs/dependencies.md).
"""
from __future__ import annotations

import argparse
import os
import re
import sys
import typing

ACCESS_DENIED_EXIT = 3

# A console's colour code. The rules match plain text, so one left inside a value hides it from them
# all, and one inside a refusal hides that from the stop (#1950). Nothing else of the text goes with it.
COLOUR_CODE = re.compile(r"\x1b\[[0-9;]*m")

ACCESS_DENIED = re.compile(r"AccessDenied|Access Denied")

# A passing case line of P-04 (tools/scripts/verify-release-immutability.sh), whole: the refusal is
# the case's subject, and its parentheses hold only the kind of policy S3 named, in one of the two
# forms the script's denial() prints.
P04_CASE = re.compile(
    r"^pass  (?:(?!AccessDenied|Access Denied)[^\n])+: 403 AccessDenied "
    r"\((?:explicit deny in an? [A-Za-z -]+ policy|no [A-Za-z -]+ policy allows it)\)$",
    re.MULTILINE,
)

# The plain form goes wherever no digit touches it, a hyphen included, because a CDK bootstrap
# bucket (cdk-hnb659fds-assets-123456789012-us-east-1) carries the account between hyphens; account()
# keeps a run whose whole word is a longer hexadecimal one, a hash or an ECS task id (#1004, #1065).
# Only the console's dashed form needs the hyphen guard, so 1234-5678-9012-3456 is not read as an
# account.
ACCOUNT = re.compile(r"(?<!\d)(\d{12})(?!\d)|(?<![\d-])(\d{4}-\d{4}-\d{4})(?![\d-])")
WORD_CHARACTER = re.compile(r"[0-9A-Za-z]")
HEXADECIMAL_WORD = re.compile(r"[0-9A-Fa-f]{13,}")

# arn:<partition>:<service>:<region>:<account>:<resource>. The resource runs to whitespace, a quote,
# a comma or a closing bracket, so an ARN inside JSON or a sentence keeps what follows it.
ARN = re.compile(r"\barn:aws[\w-]*:[\w-]*:[\w-]*:[^:\s\"']*:([^\s\"',;)\]}>]+)")

# `code=` and `state=` and the like are query parameters: the value runs to the next parameter.
QUERY_KEY = re.compile(
    r"(?<![\w-])(code|state|client_id|client_secret|code_verifier|access_token|refresh_token|id_token"
    r"|X-Amz-Security-Token|X-Amz-Signature)="
    r"([^&\s\"'#`<>]+)"
)

# The AWS names, as a JSON member ("ClientId": "x"), in YAML (ClientId: x) or in the CLI's
# shorthand (ClientId=x).
AWS_KEY = re.compile(
    r"(?<![\w-])(\"?)(ClientId|ClientSecret|SessionToken|Value)\1(\s*[:=]\s*)"
    r"(\"(?:[^\"\\]|\\.)*\"|[^\s,\"'}\]]+)"
)

JSON_MEMBER = re.compile(
    r"\"(clientId|secret|SecretString|AccessKeyId|SecretAccessKey"
    r"|access_token|refresh_token|id_token|client_secret|code|state)\"\s*:\s*"
)

# The headers a captured request or response can carry as JSON members, in whatever case the
# client wrote them; the whole value goes, a list of cookies included.
TOKEN_HEADERS = r"X-XSRF-TOKEN|X-CSRF-TOKEN|RequestVerificationToken|X-Amz-Security-Token"
JSON_HEADER = re.compile(rf"\"(Set-Cookie|Cookie|Authorization|{TOKEN_HEADERS})\"\s*:\s*", re.IGNORECASE)

# A cookie header line, request or response, with or without a curl -v prefix. The attributes a
# Set-Cookie line carries are not cookies, so their names keep their values.
COOKIE_LINE = re.compile(r"(?<![\w-])((?:Set-)?Cookie\s*:[ \t]*)([^\r\n]*)", re.IGNORECASE)
COOKIE_ATTRIBUTES = frozenset(
    ("path", "domain", "expires", "max-age", "samesite", "secure", "httponly", "partitioned", "priority")
)
COOKIE_PAIR = re.compile(r"([^;=\s][^;=]*)=([^;]*)")

# `Authorization: Bearer abc` keeps its scheme and elides the credential; a bare `Bearer <token>` of
# sixteen characters or more goes the same way, which leaves the words "Bearer token" alone.
AUTHORIZATION = re.compile(r"(?<![\w-])(Authorization\s*:[ \t]*)(?:([A-Za-z]+)[ \t]+)?([^\s]+)", re.IGNORECASE)
BEARER = re.compile(r"(?<![\w-])(Bearer[ \t]+)[A-Za-z0-9._~+/=-]{16,}")

TOKEN_HEADER = re.compile(rf"(?<![\w-])((?:{TOKEN_HEADERS})\s*:[ \t]*)[^\s]+", re.IGNORECASE)

# Terraform's progress line for a user pool client, whose resource id is the client id; and the
# HCL attribute an Outputs block prints it as.
TERRAFORM_CLIENT_ID = re.compile(r"(aws_cognito_user_pool_client[^\n]*\[id=)[^\]\n]+(\])")
HCL_CLIENT_ID = re.compile(r"((?<![\w-])\"?clientId\"?\s*=\s*\")[^\"\n]*(\")")

# The cell's client ids by their shape, alone or as members of a comma-separated list, inside a value
# that one of the patterns below found by its name (#1950). A member must match whole, up to its comma,
# its quote, an escape that is no quote's or the value's end, so a 32-character task id is kept.
CLIENT_ID_MEMBER = re.compile(r"((?:\A|(?<=[\",])) *)[a-z0-9]{25,26}(?=[\",]|\\+[^\"\\]|\Z)")
# The names the mock API's containers give a client id or a list of them (infra/envs/poc/platform).
MOCK_API_CLIENTS = r"MockApi__(?:App1Client|App2Client|FragmentClients)"
# A named attribute's value, with the right side of a plan's `->`.
HCL_STRING = r"\"(?:[^\"\\\n]|\\.)*\""
HCL_CLIENT_IDS = re.compile(
    rf"((?<![\w-])\"?(?:client_id|id|value|{MOCK_API_CLIENTS})\"?\s*=\s*)"
    rf"(?P<value>(?:{HCL_STRING}|null)(?:[ \t]*->[ \t]*{HCL_STRING})?)"
)
# The JSON member of those names. Inside an escaped string each quote carries its backslashes, the
# same number at each of the member's quotes. A value runs over an escape such as `\n`, and ends at any
# quote, an escaped one too, since a member of a string held in this one may start there.
JSON_CLIENT_IDS = re.compile(
    r"((\\*\")(?:client_id|id|value)\2\s*:\s*\2)(?P<value>(?:[^\"\\\n]|\\+[^\"\\\n])*)"
)
# The value after one of the mock API's names, as an environment assignment or the CLI's text output
# prints it. It has no closing quote to run to, so it ends at whitespace that follows no comma, at a
# quote, a backtick or a closing bracket, less a sentence's full stop, and before another of the names.
UNQUOTED_MEMBER = r"(?:[^\s,\"'`\\;)\]}>]*[^\s,\"'`\\;)\]}>.])?"
NAMED_CLIENT_IDS = re.compile(
    rf"({MOCK_API_CLIENTS}[ \t]*[=\t][ \t]*(?:\\*[\"'])?)"
    rf"(?P<value>{UNQUOTED_MEMBER}(?:, *(?!MockApi__){UNQUOTED_MEMBER})*)"
)

# A user pool id: <region>_ and nine letters and digits, at least one a digit or a capital. A hyphen
# may come before the region, as in a name that ends with one, but no letter or digit may.
USER_POOL_ID = re.compile(r"(?<![A-Za-z0-9])[a-z]{2}(?:-[a-z]+)+-\d_(?=[a-z]*[0-9A-Z])[0-9A-Za-z]{9}(?![0-9A-Za-z])")

# The session manager plugin's session id, with or without a colon after the key, or as a JSON
# member; the id runs to whitespace, a quote or a comma, less a closing full stop.
# The key starts a word, so a cookie named JSESSIONID keeps rule 5's `=<elided>`.
SSM_SESSION_ID = re.compile(
    r"((?<![A-Za-z0-9_])SessionId\b\"?[ \t]*:?[ \t]*\"?)[^\s\"',;]*[^\s\"',;.]", re.IGNORECASE
)
# The plugin's `Connection accepted for session [<id>]` line names no SessionId key (#1196): the id
# is a single word between the brackets, which are kept.
SSM_SESSION_BRACKETED = re.compile(r"(for session \[)[^\]\s]+(\])", re.IGNORECASE)


def in_a_hash(match: re.Match) -> bool:
    """Whether the twelve-digit run at match lies inside a longer, wholly hexadecimal word."""
    text, start, end = match.string, match.start(), match.end()
    while start > 0 and WORD_CHARACTER.match(text, start - 1):
        start -= 1
    while end < len(text) and WORD_CHARACTER.match(text, end):
        end += 1
    return HEXADECIMAL_WORD.fullmatch(text, start, end) is not None


def account(keep_last_four: bool) -> typing.Callable[[re.Match], str]:
    def replace(match: re.Match) -> str:
        if match.group(1) and in_a_hash(match):
            return match.group(0)
        if keep_last_four:
            return f"<account-{match.group(0)[-4:]}>"
        return "<account>"
    return replace


def in_a_tag(text: str, start: int) -> bool:
    """Whether the `Value` at start shares its object, or its shorthand list, with a `Key`.

    The window stops at any bracket, so a `Key` inside an object nested beside the `Value` (a
    parameter carrying "Tags": [{"Key": ...}]) does not count as the `Value`'s own.
    """
    opened = max(text.rfind(c, 0, start) for c in "{}[]\n")
    closes = [i for i in (text.find(c, start) for c in "{}[]\n") if i != -1]
    closed = min(closes) if closes else len(text)
    return re.search(r"(?<![\w-])\"?Key\"?\s*[:=]", text[opened + 1:closed]) is not None


def aws_key(text: str) -> str:
    def replace(match: re.Match) -> str:
        if match.group(2) == "Value" and in_a_tag(text, match.start()):
            return match.group(0)
        value = match.group(4)
        elided = '"<elided>"' if value.startswith('"') else "<elided>"
        return match.group(0)[: match.start(4) - match.start()] + elided
    return AWS_KEY.sub(replace, text)


def client_ids(match: re.Match) -> str:
    """The match's name as it was, and its value with each client id in it elided."""
    return match.group(1) + CLIENT_ID_MEMBER.sub(r"\1<elided>", match.group("value"))


def cookie_line(match: re.Match) -> str:
    def pair(found: re.Match) -> str:
        if found.group(1).strip().lower() in COOKIE_ATTRIBUTES:
            return found.group(0)
        return f"{found.group(1)}=<elided>"
    return match.group(1) + COOKIE_PAIR.sub(pair, match.group(2))


def authorization(match: re.Match) -> str:
    scheme = f"{match.group(2)} " if match.group(2) else ""
    return f"{match.group(1)}{scheme}<elided>"


def json_value_end(text: str, start: int) -> int:
    """The index just past the JSON value at start: a string, an object or array, or a scalar."""
    if start >= len(text):
        return start
    if text[start] == '"':
        i = start + 1
        while i < len(text):
            if text[i] == "\\":
                i += 2
                continue
            if text[i] == '"':
                return i + 1
            i += 1
        return len(text)
    if text[start] in "{[":
        depth, i = 0, start
        while i < len(text):
            c = text[i]
            if c == '"':
                i = json_value_end(text, i)
                continue
            if c in "{[":
                depth += 1
            elif c in "}]":
                depth -= 1
                if depth == 0:
                    return i + 1
            i += 1
        return len(text)
    match = re.compile(r"[^\s,}\]]*").match(text, start)
    return match.end()


def json_members(text: str, member: re.Pattern) -> str:
    out, pos = [], 0
    for match in member.finditer(text):
        if match.start() < pos:
            continue
        end = json_value_end(text, match.end())
        out.append(text[pos:match.end()])
        out.append('"<elided>"')
        pos = end
    out.append(text[pos:])
    return "".join(out)


def redact(text: str, keep_last_four: bool = False) -> str:
    text = COLOUR_CODE.sub("", text)
    text = ACCOUNT.sub(account(keep_last_four), text)
    text = ARN.sub(lambda m: m.group(1), text)
    text = QUERY_KEY.sub(lambda m: f"{m.group(1)}=<elided>", text)
    text = aws_key(text)
    text = json_members(text, JSON_MEMBER)
    text = json_members(text, JSON_HEADER)
    text = COOKIE_LINE.sub(cookie_line, text)
    text = AUTHORIZATION.sub(authorization, text)
    text = BEARER.sub(lambda m: f"{m.group(1)}<elided>", text)
    text = TOKEN_HEADER.sub(lambda m: f"{m.group(1)}<elided>", text)
    text = TERRAFORM_CLIENT_ID.sub(r"\1<elided>\2", text)
    text = HCL_CLIENT_ID.sub(r"\1<elided>\2", text)
    text = HCL_CLIENT_IDS.sub(client_ids, text)
    text = JSON_CLIENT_IDS.sub(client_ids, text)
    text = NAMED_CLIENT_IDS.sub(client_ids, text)
    text = USER_POOL_ID.sub("<user-pool>", text)
    text = SSM_SESSION_ID.sub(lambda m: f"{m.group(1)}<elided>", text)
    text = SSM_SESSION_BRACKETED.sub(r"\1<elided>\2", text)
    return text


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        prog="wiz_redact.py",
        description="Redact a wiz post: text on stdin, redacted text on stdout.",
    )
    parser.add_argument(
        "--keep-last-four", action="store_true",
        help="keep the last four digits of a twelve-digit number, as <account-1234>",
    )
    parser.add_argument(
        "--stream", action="store_true",
        help="redact line by line for the terminal, flushing each line, and pass AccessDenied through",
    )
    args = parser.parse_args(argv)

    if args.stream:
        try:
            for line in sys.stdin.buffer:
                text = line.decode("utf-8", "surrogateescape")
                sys.stdout.buffer.write(redact(text, args.keep_last_four).encode("utf-8", "surrogateescape"))
                sys.stdout.buffer.flush()
        except BrokenPipeError:
            # A reader such as `head` went away; the record already holds the whole output. Point
            # stdout at /dev/null so the flush at exit does not raise again.
            os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
        return 0

    text = sys.stdin.buffer.read().decode("utf-8", "surrogateescape")
    if ACCESS_DENIED.search(P04_CASE.sub("", COLOUR_CODE.sub("", text))):
        sys.stderr.write(
            "wiz_redact: the input carries an AWS AccessDenied answer; nothing was written. "
            "Stop the sitting and ask about the spend limit (docs/agents/aws-rules.md).\n"
        )
        return ACCESS_DENIED_EXIT
    sys.stdout.buffer.write(redact(text, args.keep_last_four).encode("utf-8", "surrogateescape"))
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
