#!/usr/bin/env bash
#
# wiz_row.sh -- run one deployed row of tests/e2e with the switches, the AWS configuration and the
# browser home its process needs, or check that environment before a cell exists. Owner: integrator.
#
#   tools/wiz_row.sh <step> <Class.method>           run the row, a method under Gateway.E2ETests.Deployed.
#   tools/wiz_row.sh --print <step> <Class.method>   print its settings and command; start and write nothing
#   tools/wiz_row.sh --check                         launch each pinned engine, compare the headers the rows
#                                                    record with the ones sent, and resolve the AWS profile
#
# Built in #1939. Sitting E's first run of row 1 was spent on two faults of the workstation
# (https://github.com/adammedford/spa-platform/issues/1011#issuecomment-8006111810). Firefox did not
# launch and said "Could not find profile folder", the error #1411 recorded a month before; it
# launches when CFFIXED_USER_HOME names an empty home. AWS calls began to fail partway through,
# probably because the login token a long-lived .NET client holds lasts 15 minutes; with a
# credential_process the client asks the CLI again. The rerun set both through an untracked script
# whose exit was `tail`'s and hid the row's own.
#
# It sources tools/wiz_prelude.sh, so it runs from the main checkout and takes the record R, the
# bundle E, the profile and the Region from there. A run, in order:
#
#   1. Refuses, starting nothing, a step name with anything but letters, digits and hyphens, a method
#      that is not one class and one method, and a step whose files exist or are not ignored by git.
#   2. Makes the evidence directory $E/<step>, mode 700, and writes the UTC start to $E/<step>.start.
#   3. Makes a private directory outside the repository, mode 700, removed on every exit: an empty
#      home for the engines, and an AWS configuration file, mode 600, which holds the profile, the
#      Region and a credential_process, and no credential.
#   4. The credential_process gives the CLI the caller's own configuration back. The private file's
#      profile has the same name, so a CLI that read it would call itself.
#   5. Sets the deployed suite's switches. An SPA_G9_* variable the caller exported is passed on.
#   6. Prints the settings and the command, then runs it. The output goes unredacted to the record and
#      through tools/wiz_redact.py --stream to $E/<step>-test.out; the terminal gets that file's end.
#      The JUnit report goes to $E/results-<step>/.
#   7. Ends on one line, `wiz_row: pass: ...`, `wiz_row: fail: ...` or `wiz_row: refused: ...`.
#
# It asks for no approval: the operator shows --print's output first and waits (the skill's rule 1).
# It does not judge the row's evidence. E0's rollback row and E10 do not use it: they print a line
# the operator waits for, which `dotnet test` withholds (#1216).
#
# --check launches and closes Chromium, Firefox and WebKit, headless, under step 3's settings, with
# the Playwright driver the built e2e project carries, trying each even after one fails. When all three
# launched it runs the built project's three-engine test (#2108, #2109), which sends a chain of loopback
# redirects through each engine and compares the Fetch Metadata the rows record with what the listener
# received. Sitting E of 2026-12-29 paid for a cell to find a value missing there. The test gets step 3's
# settings and no SPA_E2E_* or SPA_G9_* variable, and is judged by its report, as a row is. It runs
# Playwright's installer first, as every browser row does: that downloads a pinned part that is missing,
# full Chromium or FFmpeg among them, and may remove old browsers from Playwright's cache. The test's
# report and output stay in the private directory; a failure prints its message redacted.
# --check then requires that the credential_process answers, and that the CLI resolves the profile
# through it; neither answer is printed or written anywhere. A pass shows the configuration and the
# recording, not that a login will renew or that a row will pass against the cell. It writes nothing to
# the record: run it under the prelude's `shown`.
#
# Exit status. The test platform's own are 0 to 13 (https://aka.ms/testingplatform/exitcodes), so
# this script's start at 64:
#   0         the row exited 0 and its report shows exactly one test, executed and passed; or, for
#             --print, it printed; or, for --check, everything held
#   the row's own, when that is not 0
#   64        refused; no row and no engine was started
#   65        the row exited 0, and its report is missing or shows anything but one passed test
#   66        the row exited 0, and its output did not reach the record and the output file whole
#   67        --check: an engine did not launch, the three-engine test did not pass, the profile did not
#             resolve, or no project is built
#   129, 130, 143   stopped by HUP, INT or TERM; the row was stopped first
#
# Run its companion: python3 -I tools/wiz_row_tests.py. Written for the bash 3.2 that ships with macOS.

set -u

REFUSED=64 UNPROVED=65 UNRECORDED=66 CHECK_FAILED=67
PROJECT="tests/e2e"
BUILT="$PROJECT/bin/Debug"   # what `dotnet build tests/e2e` and `dotnet test` write
HEADERS_TEST="Gateway.E2ETests.Deployed.FetchMetadataTests.Each_engine_records_the_fetch_metadata_the_listener_received"
PRIVATE="" JOB="" DRAIN="" MODE="" RECORDING=""

# Every verdict is the last line printed, and in the record once a run has begun writing there.
say() {
  printf 'wiz_row: %s\n' "$*"
  [ -z "$RECORDING" ] || printf 'wiz_row: %s\n' "$*" >> "$R"
}
refuse() { say "refused: $*"; exit "$REFUSED"; }
usage() { refuse "usage: tools/wiz_row.sh [--print] <step> <Class.method>, or tools/wiz_row.sh --check"; }

# Whether the process group $1 has ended, waiting up to ten seconds for it.
ended() {
  local tries=0
  while kill -0 -- "-$1" 2> /dev/null; do
    [ "$tries" -lt 50 ] || return 1
    sleep 0.2
    tries=$((tries + 1))
  done
}
stop_group() {
  kill -TERM -- "-$1" 2> /dev/null
  ended "$1" || kill -KILL -- "-$1" 2> /dev/null
}
# macOS makes a home's standard folders (Library, Downloads) with an ACL that denies their removal, and
# a real engine leaves some, so a first failed removal clears the ACLs (chmod -N, macOS's own).
clean_up() {
  [ -n "$PRIVATE" ] || return 0
  rm -rf "$PRIVATE" 2> /dev/null && return 0
  chmod -RN "$PRIVATE" 2> /dev/null
  rm -rf "$PRIVATE"
}
stopped() {   # <signal's name> <its number>
  trap '' HUP INT TERM
  [ -z "$JOB" ] || stop_group "$JOB"
  # The drain ends when the last writer does. A browser that left the group may still be one.
  [ -z "$DRAIN" ] || ended "$DRAIN" || stop_group "$DRAIN"
  trap clean_up EXIT   # while the prelude loads, the EXIT trap would call this stop a refusal
  say "fail: stopped by $1"
  exit $((128 + $2))
}
# bash runs a trap only once a foreground command returns, so whatever may take long runs as a job
# this script waits for, in a process group of its own that a stop can end whole.
trap 'stopped HUP 1' HUP
trap 'stopped INT 2' INT
trap 'stopped TERM 15' TERM

case "${1-}" in
  --check) [ "$#" -eq 1 ] || usage; MODE="check" ;;
  --print) [ "$#" -eq 3 ] || usage; MODE="print"; shift ;;
  -*) usage ;;
  *) [ "$#" -eq 2 ] || usage; MODE="run" ;;
esac

# Before the prelude changes directory, so a relative path still means what the caller meant.
CALLERS_CONFIG="${AWS_CONFIG_FILE-}"
case "$CALLERS_CONFIG" in '' | /*) ;; *) CALLERS_CONFIG="$PWD/$CALLERS_CONFIG" ;; esac

HERE="$(cd "$(dirname "$0")" && pwd)" && cd "$HERE" || refuse "this script's directory could not be read"
# The prelude exits 1 when no date is pinned, which is a status of the test platform's too.
trap 'say "refused: the prelude did not load; its reason is above"; exit "$REFUSED"' EXIT
# The prelude makes the bundle's directory. Only a run may write there.
[ "$MODE" = "run" ] || mkdir() { :; }
. "$HERE/wiz_prelude.sh"
unset -f mkdir
trap clean_up EXIT

AWS="$(type -P aws)"
case "$AWS" in /*) ;; *) refuse "no aws command is on PATH" ;; esac

# One word of a credential_process line. botocore splits the line into words with no shell, and the
# .NET SDK hands it to sh; both read single quotes alike.
word() {
  case "$1" in
    *[!A-Za-z0-9_./:=-]*) printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")" ;;
    *) printf '%s' "$1" ;;
  esac
}
credential_process() {
  if [ -n "$CALLERS_CONFIG" ]; then
    printf '/usr/bin/env %s' "$(word "AWS_CONFIG_FILE=$CALLERS_CONFIG")"
  else
    printf '/usr/bin/env -u AWS_CONFIG_FILE'
  fi
  printf ' %s configure export-credentials --profile %s --format process' "$(word "$AWS")" "$(word "$AWS_PROFILE")"
}

outside_the_repository() {
  local temporary
  temporary="$(cd "${TMPDIR:-/tmp}" 2> /dev/null && pwd -P)" || refuse "the temporary directory ${TMPDIR:-/tmp} cannot be entered"
  case "$temporary/" in "$(pwd -P)"/*) refuse "the temporary directory $temporary is inside the repository" ;; esac
}
make_private() {
  PRIVATE="$(mktemp -d "${TMPDIR:-/tmp}/wiz-row.XXXXXX")" || refuse "no private directory could be made"
  mkdir -m 700 "$PRIVATE/home" &&
    printf '[profile %s]\nregion = %s\ncredential_process = %s\n' \
      "$AWS_PROFILE" "$AWS_REGION" "$(credential_process)" > "$PRIVATE/aws-config" &&
    chmod 600 "$PRIVATE/aws-config" || refuse "the private directory could not be filled"
}
# The two variables go to the process under test alone, through env.
with_private() { exec env CFFIXED_USER_HOME="$PRIVATE/home" AWS_CONFIG_FILE="$PRIVATE/aws-config" "$@"; }

redacted() { python3 -I tools/wiz_redact.py --stream; }

# A run whose one test was skipped exits 0, and so may one that wrote no report. xunit.v3 writes a
# passed test as a testcase with no outcome inside; anything there but its output is not a pass.
JUDGE='
import pathlib, sys, xml.etree.ElementTree as xml
reports = sorted(pathlib.Path(sys.argv[1]).glob("*.junit.xml"))
if len(reports) != 1:
    print(f"{len(reports)} reports were written, not one")
    sys.exit(1)
try:
    cases = list(xml.parse(reports[0]).getroot().iter("testcase"))
except (OSError, xml.ParseError):
    print("its report could not be read")
    sys.exit(1)
passed = [case for case in cases if all(child.tag in ("system-out", "system-err", "properties") for child in case)]
print(f"its report shows tests: {len(cases)}, executed and passed: {len(passed)}")
sys.exit(0 if len(cases) == len(passed) == 1 else 1)'
judge() { python3 -I -c "$JUDGE" "$1"; }   # <a results directory>: whether its report shows one passed test

# What the tests in a report said of not passing. Exits 1 when it holds no such message.
MESSAGE='
import pathlib, sys, xml.etree.ElementTree as xml
said = []
for report in sorted(pathlib.Path(sys.argv[1]).glob("*.junit.xml")):
    try:
        outcomes = [child for case in xml.parse(report).getroot().iter("testcase") for child in case]
    except (OSError, xml.ParseError):
        continue
    said += [child.get("message") or child.text for child in outcomes if child.tag in ("failure", "error", "skipped")]
said = [text for text in said if text]
print("\n".join(said), end="\n" if said else "")
sys.exit(0 if said else 1)'

# ---- --check

if [ "$MODE" = "check" ]; then
  outside_the_repository
  make_private
  failed=""
  package="" node="" builds=0
  for found in "$BUILT"/*/.playwright/package/index.js; do
    [ -f "$found" ] || continue
    package="$PWD/${found%/index.js}"
    builds=$((builds + 1))
  done
  for found in "${package%/package}"/node/*/node; do
    [ -n "$package" ] && [ -x "$found" ] && node="$found"
  done
  if [ "$builds" -gt 1 ]; then
    say "check: $BUILT holds $builds builds' Playwright drivers, so which one a row uses is unknown"
    failed="the e2e project's build"
  elif [ -z "$node" ]; then
    say "check: no Playwright driver under $BUILT; run: dotnet build $PROJECT"
    failed="the e2e project's build"
  else
    launch='const [driver, engine] = process.argv.slice(1);
      const first = e => String((e && e.message) || e).split("\n").find(line => line.trim()) || "";
      (async () => { await (await require(driver)[engine].launch({ headless: true, timeout: 60000 })).close(); })()
        .then(() => process.exit(0), e => { console.log(first(e)); process.exit(1); });'
    for engine in chromium firefox webkit; do
      set -m
      (with_private "$node" -e "$launch" "$package" "$engine") < /dev/null > "$PRIVATE/launch.out" 2>&1 &
      JOB=$!
      set +m
      wait "$JOB"
      status=$?
      JOB=""
      if [ "$status" -eq 0 ]; then
        say "check: $engine launched and closed"
      else
        say "check: $engine did not launch: $(sed -n '/[^[:space:]]/{p;q;}' "$PRIVATE/launch.out" | redacted)"
        failed="${failed:+$failed, }$engine"
      fi
    done
  fi

  if [ -n "$failed" ]; then
    say "check: recorded headers: not compared, since the three engines did not all launch"
  elif ! type -P dotnet > /dev/null; then
    say "check: recorded headers: not compared: no dotnet command is on PATH"
    failed="recorded headers"
  else
    set -m
    (
      # A switch left from a row would point the test, or what it starts, at a cell.
      for name in $(compgen -e | grep -E '^SPA_(E2E|G9)_'); do unset "$name"; done
      with_private dotnet test --no-build --project "$PROJECT" --explicit only --filter-method "$HEADERS_TEST" \
        --report-xunit-junit --results-directory "$PRIVATE/results"
    ) < /dev/null > "$PRIVATE/headers.out" 2>&1 &
    JOB=$!
    set +m
    wait "$JOB"
    status=$?
    JOB=""
    judged="$(judge "$PRIVATE/results")"
    if [ $? -eq 0 ] && [ "$status" -eq 0 ]; then
      say "check: recorded headers: what each engine's rows record is what a listener received"
    else
      say "check: recorded headers: the three-engine test exited $status, and ${judged:-its report could not be judged}"
      { python3 -I -c "$MESSAGE" "$PRIVATE/results" || tail -n 20 "$PRIVATE/headers.out"; } | redacted
      failed="recorded headers"
    fi
    rm -rf "$PRIVATE/results" "$PRIVATE/headers.out"   # unredacted, and read by nothing after this
  fi

  # The answer goes down a pipe to a reader that prints nothing. The CLI's listing names the
  # provider each key came from, beside the key's last four characters, so it is not shown either.
  sh -c "$(sed -n 's/^credential_process = //p' "$PRIVATE/aws-config")" 2> /dev/null < /dev/null | python3 -I -c '
import json, sys
try:
    answer = json.load(sys.stdin)
    sys.exit(0 if answer["Version"] == 1 and answer["AccessKeyId"] and answer["SecretAccessKey"] else 1)
except (ValueError, KeyError, TypeError):
    sys.exit(1)'
  answered="${PIPESTATUS[*]}"
  if [ "$answered" != "0 0" ]; then
    say "check: the credential_process for profile $AWS_PROFILE did not answer; renew the login: aws login --remote --profile $AWS_PROFILE"
    failed="${failed:+$failed, }profile $AWS_PROFILE"
  else
    (with_private "$AWS" configure list) 2> /dev/null < /dev/null |
      awk '$1 == "access_key" && /custom-process/ { found = 1 } END { exit !found }'
    resolved="${PIPESTATUS[*]}"
    if [ "$resolved" != "0 0" ]; then
      say "check: profile $AWS_PROFILE does not resolve through credential_process; another source of credentials comes first"
      failed="${failed:+$failed, }profile $AWS_PROFILE"
    else
      say "check: profile $AWS_PROFILE resolves through credential_process"
    fi
  fi

  if [ -n "$failed" ]; then
    say "fail: check: $failed"
    exit "$CHECK_FAILED"
  fi
  say "pass: check: the three engines launch, their recorded headers are the ones sent, and the profile resolves; this does not show that a login will renew"
  exit 0
fi

# ---- a row

STEP="$1" METHOD="$2"
# In a subshell under LC_ALL=C, where a range holds ASCII alone; set here it would reach the row.
(LC_ALL=C; case "$STEP" in '' | *[!A-Za-z0-9-]*) exit 1 ;; esac) ||
  refuse "the step's name may hold only letters, digits and hyphens"
(LC_ALL=C; name='[A-Za-z_][A-Za-z0-9_]*'; [[ "$METHOD" =~ ^${name}\.${name}$ ]]) ||
  refuse "the method must be one class and one method, as in FragmentsTests.G9_O2_a_row"

EVIDENCE="$E/$STEP" START="$E/$STEP.start" OUTPUT="$E/$STEP-test.out" RESULTS="$E/results-$STEP"
for path in "$EVIDENCE" "$START" "$OUTPUT" "$RESULTS"; do
  # Something under the path, so a rule for a directory's contents counts too.
  git check-ignore -q "$path/x" || refuse "git does not ignore $path"
  if [ -e "$path" ] || [ -L "$path" ]; then
    refuse "$path exists; give this run a step name of its own"
  fi
done
type -P dotnet > /dev/null || refuse "no dotnet command is on PATH"
outside_the_repository

export SPA_E2E_STACK=deployed SPA_G9_SHELL=shell
export SPA_E2E_EVIDENCE="$PWD/$EVIDENCE" SPA_E2E_PLATFORM_CONFIG="$PWD/$E/platform-config.json"
export SPA_E2E_OUTPUTS="$PWD/infra/envs/poc/outputs.json"
# No `--` before the flags: after one, dotnet test reads an existing results directory as the project (#1199).
COMMAND=(dotnet test --project "$PROJECT" --filter-method "Gateway.E2ETests.Deployed.$METHOD"
  --report-xunit-junit --results-directory "$PWD/$RESULTS")

settings() {   # <the private directory, or its placeholder>
  env | grep -E '^(SPA_E2E_(STACK|EVIDENCE|PLATFORM_CONFIG|OUTPUTS)|SPA_G9_[A-Z0-9_]*|AWS_PROFILE|AWS_REGION)=' | sort
  printf 'CFFIXED_USER_HOME=%s/home\nAWS_CONFIG_FILE=%s/aws-config\n' "$1" "$1"
  printf '  its credential_process = %s\n' "$(credential_process)"
  printf '$'
  printf ' %q' "${COMMAND[@]}"
  printf '\n'
}

if [ "$MODE" = "print" ]; then
  settings "<private>" | redacted
  [ "${PIPESTATUS[*]}" = "0 0" ] || refuse "the settings could not be printed"
  exit 0
fi

mkdir -m 700 "$EVIDENCE" || refuse "$EVIDENCE could not be made"
date -u +%Y-%m-%dT%H:%M:%SZ > "$START" || refuse "$START could not be written"
make_private
RECORDING=1
settings "$PRIVATE" | tee -a "$R" | redacted

mkfifo "$PRIVATE/output" || refuse "no pipe could be made for the row's output"
set -m
(set -o pipefail; tee -a "$R" < "$PRIVATE/output" | redacted > "$OUTPUT") &
DRAIN=$!
(with_private "${COMMAND[@]}") < /dev/null > "$PRIVATE/output" 2>&1 &
JOB=$!
set +m
wait "$JOB"
ROW=$?
JOB=""
wait "$DRAIN"
DRAINED=$?
DRAIN=""
echo "exit=$ROW" >> "$R"
tail -n 40 "$OUTPUT"

if [ "$ROW" -ne 0 ]; then
  say "fail: $STEP: the row exited $ROW"
  exit "$ROW"
fi
if [ "$DRAINED" -ne 0 ]; then
  say "fail: $STEP: the row exited 0, and its output did not reach the record and $OUTPUT whole"
  exit "$UNRECORDED"
fi
if ! judged="$(judge "$RESULTS")"; then
  say "fail: $STEP: the row exited 0, but ${judged:-its report could not be judged}"
  exit "$UNPROVED"
fi
say "pass: $STEP: the row exited 0 and its report shows one test, executed and passed"
exit 0
