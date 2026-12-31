#!/usr/bin/env bash
# The local check: what a branch must pass on this machine. Owner: integrator.
#
#     tools/check.sh [--base <ref>]                          what .githooks/pre-push runs
#     tools/check.sh --full --port <port> [--base <ref>]     and what CI runs that the hook leaves to it
#     ... [--both-halves]                                    either, without the skips
#
# Everything that checks a branch runs this file as written: the pre-push hook, a person before a
# push, and every lane of the overnight run (#68). There used to be two copies. The hook held its
# checks, and the overnight workflow held its own build-and-test command as a string inside a
# JavaScript template literal, pasted into every lane's prompt. On the 2026-10-17 run that string
# wrote `\;`, which a template literal renders as a bare `;`, zsh refused to parse the whole
# command, and 15 agents spent about 85 tool calls repairing it before any could run. A file has no
# quoting layer to lose a character in, and a change to it reaches every caller at once.
#
# The default mode is the hook's checks, as they were when they lived in the hook: the same checks,
# the same skips and the same messages, which is why its lines say "pre-push:". The exception is the
# Terraform half, which #69 changed on purpose: its skip message names the floor too, a line names
# the Terraform it ran, and the last line names that version. They cost about a second, plus the
# build and Terraform when the change touches their half.
#
# --full adds what CI runs and the hook leaves to it: the .NET test suite, tools/smoke.sh on the
# port the caller names, tools/image-check.sh, `terraform test` for every root and module that has
# tests, hadolint over every Dockerfile through tools/dockerfile-lint.sh when the change touches a
# Dockerfile, .hadolint.yaml or that script (#785), and the test companions the change earns: that of each script in tools/ or .github/ it
# touches (#134), and that of each script or companion naming a library it touches, followed through
# the libraries that name that one (#237), though a change to this script earns only the companions
# that declare it and a workflow passes nothing on (#2104), and that of each companion declaring, on its
# `Checkout inputs:` line, a file of the checkout the change touches (#354), so a new pin runs the
# pins inventory's companion, and a change to .dockerignore, a Dockerfile or a file one copies runs
# the image build's (#390). CI runs the companions .github/workflows/ci.yml lists,
# one step each, whatever the diff, so that file says which run there; this check runs only those
# the diff earns, CI's or not. Neither side's list is copied into the other, so neither goes stale
# when the other changes. Last, when a file under .claude/workflows/ changed, it runs every workflow
# script's test companion with node, and fails on a script that has none (#276); those CI runs on
# the same answer from .github/touches.sh, in one step. Neither mode runs tools/check_tests.py,
# which runs this file and so stays CI's. A red test companion, of either kind, does not stop the
# check: every companion the change earns runs, each red one is said on a line of its own under its
# output, `check: the test companion <path> failed.` or `check: the workflow test companion <path>
# failed.`, and the verdict names every one (#1472), so a reviewer reads one red check rather than
# re-running the companions after the first by hand. A check that fails after a red companion,
# through fail() or a stop under set -e, keeps its own reason and adds the companions to it.
# Its lines say "check:", and it ends on one line, `check: pass: ...` or `check: fail: ...`,
# exiting non-zero on failure, so a log's last line is the verdict. Its first two lines name the
# bash running it and the file-mode mask, so a log can be compared with another machine's (#230).
# In both modes each step it executes, and each test companion, writes its elapsed seconds on a line
# of its own, `check: elapsed: <step>: <N>s` (`pre-push:` in the default mode), and the total comes
# on the line just before the verdict (#629), so a log shows which steps a slow check spent its time on.
#
# tools/image-check.sh builds the gateway's image the way a workstation does, from a copy of the
# tree it has first given a host obj/ and an owner-only appsettings.json, and starts it as the
# image's runtime user (#210). It catches the two defects the first deployment found and a clean
# checkout cannot show: host build output reaching the image's restore, which .dockerignore keeps
# out, and a file the runtime user cannot read, which the Dockerfile's chmod clears and which kills
# the gateway in WebApplication.CreateBuilder (#58, #204). It needs Docker, so a full check without
# it fails. It runs with the build half, and a change to .dockerignore is in that half.
#
# The Terraform half, in both modes, holds infra/envs/poc2, the second proof cell's directory, to
# symbolic links: a regular .tf file there fails the check, which names it, so the second cell's
# roots and bootstrap stay the first cell's code (#1784, #1250 Q9).
#
# Two things differ from the default mode, both because a verdict is read without the lines above
# it:
#   - It shows the build's and Terraform's own output, which the hook sends to /dev/null: a lane
#     reads its failure from the log, and a hidden compiler error costs it a second run.
#   - A tool a check needs that is not on PATH fails it, where the hook warns and passes. So does
#     having no base to judge against. A green verdict that skipped a check is the failure CODING_
#     STANDARDS.md describes as "a test that skips on the machine it runs on".
#
# Both modes skip the same halves: the build, the tests, the smoke test and the gateway image when
# no .NET source changed, and Terraform and its tests when nothing under infra/ or contracts/ did,
# whose files the Terraform suites read with file(), nor the floor's file or its helper.
# .github/touches.sh says what each half is, and CI's jobs skip by the same
# classifier, so a green full check predicts CI's verdict on the same diff. CI additionally runs
# both halves when its workflow, the classifier, tools/smoke.sh, tools/image-check.sh or the image
# scan's files change; this check does not, so a change to one of those is proved in CI, and
# tools/image-check.sh and the image scan by their companions here as well. The image scan itself,
# tools/image-scan.sh, is CI's alone: it downloads Trivy's database each run, and its verdict moves
# with the database rather than with the change (#785). So is the expiry of an accepted package
# advisory, `tools/nuget_audit_accepted.py --expiry`, whose verdict moves with the date; the .NET
# half here runs the same tool without it, the shape check, whose verdict moves only with the
# change (#1673, #1679).
#
# Both modes run Terraform at the floor, the version CI runs, when this machine has it, and name the
# version in the last line either way (#69). Without the floor they run the terraform on PATH and
# say so in a warning and in that line, rather than fail: the check still catches most of what it
# did, and the substitution is visible to whoever reads the verdict. tools/terraform-floor.sh says
# where the floor lives, and tools/preflight.sh says how to install it.
#
# --both-halves runs both halves whatever the diff touches, and every test companion the full check
# would run for some diff. On main the diff against origin/main is empty, so without it the full
# check would pass having run none of the things it adds; #68's second box asks for the full mode
# green on main, and only this makes that run test anything. The hook never passes it, and a lane
# does not need it: its diff earns its skips.
#
# --skip-tests, with --full only, runs everything the full check runs except `dotnet test --solution`:
# the build, the smoke test, the gateway image, Terraform and its tests and the companions still
# run. The overnight integrate step passes it once, after a local check that failed on test projects
# the ticket's change cannot reach has had those projects re-run alone and pass (#375), judged against
# the same merge's first parent (#629): the check stops at its first failure, so a check red on the
# tests never ran what comes after them, and counting it
# passed on the re-run alone would be a green verdict that skipped a check. The suite's verdict is
# then the first log's, every other project passed, plus each re-run's. The verdict line names the
# skip, "the build, not the tests (--skip-tests), ...", so the log never reads as a whole pass.
#
# --base names what the branch is judged against, for A-05, the steering check's authority rule and
# the halves. The default is the default branch, origin/main, else main: the question is what the
# branch adds to main. An overnight lane names its fork point instead, so its own commits are
# judged rather than the night's merges. The overnight integrate step's local check names the
# merge's first parent, so each merge is judged alone, with its roadmap refresh, and earns only its
# own companions; once every lane has settled, one closing check names the run base and judges the
# whole run (#629). On 2026-10-29 each integrate named the run base, and the last merge's check
# re-ran every companion the night's earlier merges had earned.
#
# Both modes hold a part-row merge without its Outstanding lines (#291): every commit from that base
# to HEAD whose subject starts "Merge part of task" must carry a line starting `Outstanding:` and
# one starting `Outstanding test ids:`, which docs/agents/landing-work.md asks of a row that lands
# unfinished. The check names each such commit and each line it lacks, on its own line, and fails.
# A "Merge task" commit is held to neither. On #287 row 6.7's merge 340fd07 carried neither line,
# and fixing it then would have rewritten every later commit.
#
# Both modes hold a full-landing merge whose ticket is unfinished (#296): tools/landing_subjects.py
# reads every commit over the same range whose subject starts "Merge task" or "Merge tasks", takes
# each issue a `Ticket: #<n>` line of its message names, and fails when that issue's body holds an
# open `- [ ]` box, naming the commit, the issue and each open box. A "Merge part of task" commit,
# and a commit with no Ticket line, is never judged by it. On 2026-10-22 the overnight integrate step
# wrote "Merge task 6.7" over #62 with two boxes open, and tools/roadmap.py, which reads such a
# subject as landed for good, said S7 owed nothing. It also fails a full landing that names a plan
# row while an open issue, other than one on the merge's Ticket lines, declares itself part of that
# row (#388, #457): "Merge task P2-2" landed so on 2026-10-24 with #338 and #342 open. Without gh, a
# login or GitHub it says the merges went unchecked. The hook then fails nothing, as the steering
# check does offline, so an offline push is not held up on it; --full passes it --fail-unchecked and
# fails, as it fails a tool that is not on PATH, because the full check is what a lane and the
# overnight integrate gate run, and there a pass over a ticket it could not read would let
# 2026-10-22's open-box "Merge task" through whenever gh is signed out (#894). A full landing that
# names a plan row needs the complete list of open issues, so without it the check fails in the hook
# too (#871). Only python3 is a tool it needs.
#
# Not called a gate: GLOSSARY.md reserves Gate for the platform's checkpoint ladder.
#
# Written for the bash 3.2 macOS ships, whatever shell calls it: no associative arrays, no
# mapfile, no ${var,,}, and no arrays at all, since under set -u bash 3.2 calls an empty
# "${array[@]}" unbound. tools/check_tests.py runs it under /bin/bash, and CI runs that companion
# under bash 3.2 on macOS as well as bash 5 on Linux.

set -euo pipefail

usage() {
  echo "usage: tools/check.sh [--base <ref>] [--both-halves]" >&2
  echo "       tools/check.sh --full --port <port> [--base <ref>] [--both-halves] [--skip-tests]" >&2
  echo "check: fail: $1." >&2
  exit 2
}

full=false
both=false
skip_tests=false
port=""
named_base=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --full) full=true ;;
    --both-halves) both=true ;;
    --skip-tests) skip_tests=true ;;
    --port)
      [ "$#" -ge 2 ] || usage "--port needs a value"
      port="$2"
      shift
      ;;
    --base)
      [ "$#" -ge 2 ] || usage "--base needs a value"
      named_base="$2"
      shift
      ;;
    *) usage "unknown argument $1" ;;
  esac
  shift
done

if $full; then
  [ -n "$port" ] || usage "--full needs --port <port>"
  case "$port" in
    '' | *[!0-9]*) usage "--port takes a number, not $port" ;;
  esac
  me="check"
else
  [ -z "$port" ] || usage "--port is for --full"
  ! $skip_tests || usage "--skip-tests is for --full"
  me="pre-push"
fi

# The verdict, in full mode, for every way out: fail() below writes its own and exits, and anything
# else that stops the script under set -e reaches this line instead of ending the log mid-step.
verdict=""
# The red test companions so far, comma-separated, of each kind (#1472).
red_tests=""
red_workflows=""
# Whether this run holds the Terraform provider cache's lock, which every way out releases (#1502).
# The Terraform half below says why the lock exists; these two take and release it.
cache_lock=""
cache_lock_held=false

# Takes the lock: a file named pid, in a directory made for it in the cache, that holds the
# holder's pid. The file is the lock and the directory only its place. Only one run can create the
# file, because bash creates it under noclobber, `set -C`, which opens it with O_EXCL, so of two
# runs only one gets it; macOS has no flock. The mkdir alone is not trusted to choose: Ubuntu
# 26.04's mkdir is uutils' 0.10.0 (coreutils 9.5-1ubuntu2+0.0.0~ubuntu25, the version CI's runner
# image lists), which answered success to both of two runs racing to make one directory in 260 of
# 300 tries, where GNU's did in none, and two inits ran at once that way in CI (#1535's review). A
# directory with no pid file in it is held by no one.
# A pid file whose pid no longer runs is taken over, and the run says so. A pid file holding a live
# pid, or not written yet, which is how a holder's lock looks in the instant between its create and
# its write, is waited on, with a line at once and every 30 seconds after naming the holder. A run
# killed in that instant, by SIGKILL, which no trap sees, would leave one that names no pid for
# good, so one that has named none for cache_lock_grace seconds of this run's wait is taken over
# too, and the run says so; a live holder writes its pid in the same printf that creates the file.
# Only "No such process" from kill -0 means gone: a pid of another user's answers "Operation not
# permitted", and that one still runs. A known limit: two runs that find the same dead lock at once
# can both pass the second read, and the later one's rm can remove the lock the earlier one just
# took. Closing it takes a second lock around the takeover, which a run killed inside it would
# leave behind for good; a takeover follows only a killed run, so the window stays. Another known
# limit: a lock left by a killed run whose pid the system has since given to another live process
# is waited on with no deadline, since kill -0 cannot tell that process from a holder. The line
# repeated every 30 seconds names the pid; once `ps -p <pid>` shows it is no check, remove the pid
# file in the lock directory the line names and the wait ends.
cache_lock_grace=10
cache_lock_take() {
  local holder again said_at gone unnamed_since unwritten
  said_at=""
  unnamed_since=""
  unwritten=0
  while :; do
    # A mkdir that failed with no directory there is a cache that cannot hold the lock, not a lock
    # to wait on: the directory is looked for again after it, since another run may have made it.
    if [ ! -d "$cache_lock" ] && ! mkdir "$cache_lock" 2> /dev/null && [ ! -d "$cache_lock" ]; then
      fail "could not make Terraform's provider cache lock $cache_lock."
    fi
    if (set -C && printf '%s\n' "$$" > "$cache_lock/pid") 2> /dev/null; then
      break
    fi
    # Not created, and no file there: a holder released it between the two, or the directory is
    # one this run cannot write in. Tried again at once, a few times, and then the run fails.
    if [ ! -e "$cache_lock/pid" ]; then
      unwritten=$((unwritten + 1))
      [ "$unwritten" -lt 3 ] || fail "could not write this run's pid into $cache_lock."
      continue
    fi
    unwritten=0
    holder=""
    { read -r holder < "$cache_lock/pid"; } 2> /dev/null || holder=""
    case "$holder" in
      '' | *[!0-9]*)
        if [ -z "$unnamed_since" ]; then
          unnamed_since=$SECONDS
        elif [ $((SECONDS - unnamed_since)) -ge "$cache_lock_grace" ]; then
          # Read again just before removing it, as below: a lock that names a pid now is live.
          again=""
          { read -r again < "$cache_lock/pid"; } 2> /dev/null || again=""
          if [ "$again" = "$holder" ]; then
            rm -f "$cache_lock/pid"
            echo "$me: took over Terraform's provider cache lock $cache_lock, which named no pid for $cache_lock_grace seconds."
          fi
          unnamed_since=""
          continue
        fi
        ;;
      *)
        unnamed_since=""
        # In the C locale, so the text matched below is not a translation of it.
        gone="$(LC_ALL=C kill -0 "$holder" 2>&1)" || true
        case "$gone" in
          *"No such process"*)
            # Read again just before removing it: another run may have taken it over already and
            # written its own pid, and that lock is live.
            again=""
            { read -r again < "$cache_lock/pid"; } 2> /dev/null || again=""
            if [ "$again" = "$holder" ]; then
              rm -f "$cache_lock/pid"
              echo "$me: took over Terraform's provider cache lock $cache_lock from pid $holder, which no longer runs."
            fi
            continue
            ;;
        esac
        ;;
    esac
    if [ -z "$said_at" ] || [ $((SECONDS - said_at)) -ge 30 ]; then
      echo "$me: waiting for Terraform's provider cache lock $cache_lock, held by pid ${holder:-not yet written}."
      said_at=$SECONDS
    fi
    sleep 1
  done
  cache_lock_held=true
}

# Releases it: the pid file, then the directory with rm -d, which removes only an empty one and so
# fails, harmlessly, once another run has created its own pid file in it. Removed in that order,
# and not with one rm -rf, whose order a run taking the lock at the same moment would depend on.
cache_lock_release() {
  if $cache_lock_held; then
    cache_lock_held=false
    rm -f "$cache_lock/pid" || true
    rm -d "$cache_lock" 2> /dev/null || true
  fi
}

on_exit() {
  status=$?
  cache_lock_release
  if $full && [ "$status" -ne 0 ] && [ -z "$verdict" ]; then
    elapsed_total
    echo "check: fail: stopped with status $status.$(after_reds)" >&2
    exit 1
  fi
}
trap on_exit EXIT
# A run ended by HUP, INT or TERM goes through on_exit too, so a killed run leaves no lock behind.
# That rests on measurement, not on bash's manual, which says only that the EXIT trap runs "on exit
# from the shell": HUP, INT and TERM sent to a bash -c's process group, while it waited on a child
# and while it ran a builtin loop, each ran its EXIT trap, on 3.2.57 and on 5.3.9 (#1535's review).
# tools/check_tests.py's signal case proves HUP and TERM on every run. It leaves INT out: a runner
# started in the background starts this script with SIGINT ignored, which bash cannot undo ("Signals
# ignored upon entry to the shell cannot be trapped or reset", its manual), and resetting it per
# case takes a preexec_fn, which is not safe beside the companion's threads. A SIGINT that does
# reach the run reaches its terraform too, whose failed init ends the run through fail() and
# on_exit in any case.

# The elapsed lines (#629): after each step it executes, and after each test companion, the check
# writes `<me>: elapsed: <step>: <N>s` on a line of its own, and `<me>: elapsed: total: <N>s` just
# before the verdict, pass or fail, in whole seconds from bash's $SECONDS. A skipped step writes
# none. On 2026-10-29 the integrate step's span grew from 2m31s to 10m27s while the suite took
# about 2 minutes, and no log could say which steps took the rest. The lines go to standard output
# and change no other line: the verdict, the fail lines and the test runner's summary read as
# before, which is what tools/test_reach.py and tools/retro_record.py parse.
step_at=$SECONDS
elapsed() {
  echo "$me: elapsed: $1: $((SECONDS - step_at))s"
  step_at=$SECONDS
}
elapsed_total() {
  echo "$me: elapsed: total: ${SECONDS}s"
}

# The red test companions, as the verdict names them: empty when none is red.
reds() {
  local phrase=""
  case "$red_tests" in
    *", "*) phrase="the test companions $red_tests" ;;
    ?*) phrase="the test companion $red_tests" ;;
  esac
  case "$red_workflows" in
    *", "*) phrase="${phrase:+$phrase and }the workflow test companions $red_workflows" ;;
    ?*) phrase="${phrase:+$phrase and }the workflow test companion $red_workflows" ;;
  esac
  printf '%s' "$phrase"
}

# What a failure's reason adds after a red companion, so the last line still names every one.
after_reds() {
  local red
  red="$(reds)"
  [ -z "$red" ] || printf ' Before it, %s failed.' "$red"
}

# A failure: its reason, then the red companions before it.
fail() {
  fail_as "$1$(after_reds)"
}

# The verdict that fails on the red companions alone, once every one has run.
fail_on_reds() {
  fail_as "$(reds) failed."
}

fail_as() {
  local message="$1"
  verdict="fail"
  elapsed_total
  if $full; then
    echo "check: fail: $message" >&2
  else
    echo "pre-push: $message" >&2
    echo "pre-push: fix it, or push with --no-verify if you mean it." >&2
  fi
  exit 1
}

# A tool a check needs. The hook warns and skips the check ("<what> not checked: ..."); the full
# check fails, for the reason the header gives.
missing() {
  if $full; then
    fail "$1 is not on PATH."
  fi
  echo "pre-push: $2 not checked: $1 is not on PATH." >&2
}

# The full check shows what the hook sends to /dev/null; the header says why.
quietly() {
  if $full; then
    "$@"
  else
    "$@" > /dev/null
  fi
}

# --- in full, the environment, before any check -----------------------------------------------
#
# Two lanes, #205's and #210's, found a companion red on their fork point that passed on main and
# in CI, and #205's had had to force file modes under a restrictive mask; neither log said which
# bash or which mask it ran under, so nothing could be compared (#230). The bash is this script's
# interpreter, which is the one whose version matters (the bash 3.2 note above), not the caller's
# login shell. The mask is printed as `umask` prints it, never normalised: 0077 is the finding.
# Before the first check, so a log that stops at one still has both.
if $full; then
  echo "check: shell: $BASH, bash $BASH_VERSION"
  echo "check: file-mode mask: $(umask)"
fi

root="$(git rev-parse --show-toplevel)"
cd "$root"

# --- the author email -------------------------------------------------------------------------
#
# GitHub refuses a push carrying a private email when the account asks it to, and by then the
# history already has it: the only ways out are rewriting every commit or weakening an
# account-wide setting. Catch it at the first commit instead of the thirteenth.
noreply_domain="users.noreply.github.com"
author_email="$(git config user.email || true)"

[ -n "$author_email" ] || fail "git config user.email is unset."

case "$author_email" in
*@"$noreply_domain")
  : # The address GitHub hands out for exactly this. Nothing to check.
  ;;
*)
  echo "$me: warning: committing as '$author_email', not an @${noreply_domain} address." >&2
  echo "$me: if that address is private on GitHub, it will refuse the push." >&2
  ;;
esac

# --- check A-05: path ownership ---------------------------------------------------------------
#
# The only place this runs. A failure here is one amended commit; the same failure found after a
# push would cost a red pull request and buy nothing, since the same person reviews it either way.
# There is no override but --no-verify, which is the point: an override nobody can verify is a
# permissions model for a team of one.
#
# An integration branch is judged per commit instead of by its whole diff, so a branch that merges
# single-owner lanes passes here rather than needing --no-verify -- which would have skipped the
# other checks below it as well. .github/path-ownership.py carries the reasoning.
#
# The default branch, not this branch's upstream. The question is what this branch adds to main;
# against its own upstream it would compare a branch to itself after the first push and pass on an
# empty diff every time. A base the caller names must resolve: a typo there would otherwise judge
# nothing and pass.
if [ -n "$named_base" ]; then
  base="$named_base"
  git rev-parse --verify --quiet "$base^{commit}" > /dev/null || fail "no commit $base to judge against."
else
  base="origin/main"
  git rev-parse --verify --quiet "$base^{commit}" > /dev/null || base="main"
fi

if git rev-parse --verify --quiet "$base^{commit}" > /dev/null; then
  # --no-renames, as CI's step has it: without it a moved file is listed by its new path alone, and
  # the half it left is not judged.
  changed="$(git diff --no-renames --name-only "$base"...HEAD)"
else
  base=""
fi

# Whether this change touches a half. What counts as a half is .github/touches.sh's to say, and CI
# reads the same patterns. CI's decision step additionally runs both jobs for changes to the workflow,
# the classifier, tools/smoke.sh, tools/image-check.sh or the image scan's files. With no base to diff against, assume this
# change touches both halves: a skipped check has to be earned by a diff that proves it
# unnecessary. --both-halves asks for both outright; the header says when.
# Only the classifier's own 1, on a list it was given whole, is a no. Any other failure is a search
# that did not complete, and fails the check: read as a no, it skips what the change earned (#2043).
touches() {
  $both && return 0
  [ -n "$base" ] || return 0
  printf '%s\n' "$changed" | .github/touches.sh "$1" || {
    [ "${PIPESTATUS[*]}" = "0 1" ] && return 1
    fail "could not search the changed files for the $1 half, so whether it runs was not judged."
  }
}

step_at=$SECONDS
if command -v python3 > /dev/null; then
  if [ -n "$base" ]; then
    python3 -I .github/path-ownership.py "$base" HEAD || fail "check A-05 failed."
    elapsed "A-05"
  elif $full; then
    fail "no origin/main or main to judge against; name one with --base."
  else
    echo "pre-push: A-05 not checked: no main to diff against." >&2
  fi
else
  missing python3 A-05
fi

# --- the documents a session steers by, every ticket any file cites, and the tickets' numbers ---
#
# AGENTS.md and CLAUDE.md are loaded into every session, and the contracts index is read by every
# workstream before it builds. A progress claim, a pointer at a file that does not exist, a freeze
# cell the contract it indexes denies, or a ticket number that resolves to no spec costs every
# later session, so catch it at the push that writes it.
# The citation rule is not scoped to those documents: an ADR, a contract or a code comment cites
# tickets too, so it reads every tracked file. One consequence worth knowing before it surprises
# someone: deleting a ticket file turns every citation of it red, in whatever push comes next and
# whatever it happened to touch.
# The numbering rule fails when two tickets in one tracker directory share a number, which is how
# two sessions that filed concurrently find out at the second push rather than after it. This is
# where that has to be caught: neither session's branch is wrong until the other's lands.
# The issue rule reads every `#NNN` the same files cite and asks GitHub, through gh, whether the
# number is an issue or pull request here. Without gh, a login or a network it says so and fails
# nothing, so an offline push is not held up on it; CI asks again with its own token.
# The authority rule reads commits rather than files: every commit from the base A-05 judges
# against to HEAD that changes a steering document needs an `Authority:` trailer naming what
# decided the change (ADR-0023, #102), so it is handed that base. With none, it reads every commit
# HEAD reaches, so no base is not a skip. Offline it still requires the trailer, and says it could
# not check what the trailer cites.
# The ADR rule reads the same range net, from the merge-base of the base and HEAD: an ADR that
# existed there may change only its Status item, and a body edit, delete or rename fails whatever
# the trailer says (ADR-0032 decision 7, #634); with no base it says no ADR was judged.
if command -v python3 > /dev/null; then
  if [ -n "$base" ]; then
    python3 -I .github/steering.py --base "$base" || fail "the steering check failed."
  else
    python3 -I .github/steering.py || fail "the steering check failed."
  fi
  elapsed "the steering check"
else
  missing python3 steering
fi

# --- the part-row merges ----------------------------------------------------------------------
#
# docs/agents/landing-work.md asks a merge that lands a row unfinished, "Merge part of task <id>:
# ...", for two lines: `Outstanding:`, what the row still owes, and `Outstanding test ids:`. On #287
# row 6.7's merge 340fd07 carried neither while its sibling 118293a carried both, and by the time
# the review saw it, fixing it meant rewriting every later commit, so it was carried instead (#291).
# A fixed pattern belongs here rather than with the reviewer.
#
# It reads commits, like the steering check's authority rule, over the same range: from the base
# A-05 judges against to HEAD, so an overnight lane that names its fork point is judged on its own
# commits and not on an earlier lane's. The subject decides, as it does for tools/roadmap.py and
# tools/land.sh, whatever the commit's parents: "Merge part of task" and "Merge part of tasks" are
# held, "Merge task(s)" is not. Each line must start a line of the message; a mention mid-sentence
# is not the line. Every offending commit and every missing line is named before the one verdict.
#
# With no base it does not read every commit HEAD reaches, as the steering check does: 340fd07 is
# on main for good, and would hold every push. The hook says it did not check; the full check has
# already failed at A-05. A git that cannot list or read the range fails the check rather than
# reading as a range with nothing to hold (CODING_STANDARDS.md, "A check fails closed").
if [ -n "$base" ]; then
  part_rows="$(git log --format='%H %s' "$base..HEAD")" \
    || fail "the part-row merges were not judged: git log failed."
  part_rows_missing=0
  while IFS= read -r part_row; do
    [ -n "$part_row" ] || continue
    part_row_sha="${part_row%% *}"
    part_row_subject="${part_row#* }"
    case "$part_row_subject" in
      "Merge part of task"*) ;;
      *) continue ;;
    esac
    part_row_body="$(git show -s --format=%B "$part_row_sha")" \
      || fail "the part-row merges were not judged: git show failed on $part_row_sha."
    part_row_short="$(git rev-parse --short "$part_row_sha")" \
      || fail "the part-row merges were not judged: git rev-parse failed on $part_row_sha."
    for part_row_line in "Outstanding:" "Outstanding test ids:"; do
      if ! printf '%s\n' "$part_row_body" | grep -E -e "^$part_row_line" > /dev/null; then
        echo "$me: the part-row merge $part_row_short \"$part_row_subject\" has no line starting \"$part_row_line\"." >&2
        part_rows_missing=$((part_rows_missing + 1))
      fi
    done
  done << EOF
$part_rows
EOF
  [ "$part_rows_missing" -eq 0 ] \
    || fail "a part-row merge lacks a line docs/agents/landing-work.md requires of a row that stays unfinished."
  elapsed "the part-row merges"
else
  echo "pre-push: part-row merges not checked: no main to diff against." >&2
fi

# --- the full-landing merges ------------------------------------------------------------------
#
# A "Merge task" subject says the row landed whole, and tools/roadmap.py reads it so anywhere in the
# history and never takes it back. On 2026-10-22 the 6.7 lane reported itself complete while #62
# held two open boxes, the overnight integrate step wrote "Merge task 6.7", and correcting it took
# two review rounds, two rebuilds of the run branch and a force-push; on main it could not have been
# corrected at all (#296). tools/landing_subjects.py says what it judges and what it leaves; this
# hands it the same range as the part-row merges, and, the same way, no base is no check: the
# hook says so, and the full check has already failed at A-05. Its own exit 2, a range or a list of
# open issues it could not read completely (#871), fails here as surely as a held merge. Under
# --full a ticket it could not read fails it too (#894), and the hook's offline push still passes;
# the header says why.
if command -v python3 > /dev/null; then
  if [ -n "$base" ]; then
    landing_unread=""
    landing_why="the full-landing merges were not judged."
    if $full; then
      landing_unread="--fail-unchecked"
      landing_why="its tickets could not be read, which the full check fails and the hook passes, or $landing_why"
    fi
    # $landing_unread is unquoted on purpose: empty, it adds no argument (bash 3.2, no arrays).
    python3 -I tools/landing_subjects.py --base "$base" $landing_unread \
      || fail "a full-landing merge names a ticket with an open box or a plan row with an open part ticket, or $landing_why"
    elapsed "the full-landing merges"
  else
    echo "pre-push: full-landing merges not checked: no main to diff against." >&2
  fi
else
  missing python3 "the full-landing merges"
fi

# --- the roadmap ------------------------------------------------------------------------------
#
# docs/roadmap.md states how far the work has got, which is the one thing a document must never
# state from memory. Its block is derived from the tags, the merge subjects and the plan's task
# tables, so the push that lands a row is the push that updates it: one command, and nobody has to
# remember a number. The check also fails if the ladder stops covering every plan row exactly once,
# which is what a fresh plan export would do.
if command -v python3 > /dev/null; then
  python3 -I tools/roadmap.py --check \
    || fail "the roadmap is out of date. Run tools/roadmap.py and commit what it writes."
  elapsed "the roadmap"
else
  missing python3 "the roadmap"
fi

# --- the analysis guard -----------------------------------------------------------------------
#
# The build enforces every analyzer severity, but not the shape of the files that set them, nor the
# shape of a suppression: a relaxation of a security rule, a later .editorconfig section that
# overrides the relaxed tier's, a category line, or a suppression citing nothing would all leave the
# build green (ADR-0035 decisions 5, 12 and 13; #606). tools/analysis_guard.py says what it fails
# and why. It reads the tree, not the diff, so it is never skipped; its exit 2, a tree it could not
# read, fails here as surely as a finding.
if command -v python3 > /dev/null; then
  python3 -I tools/analysis_guard.py \
    || fail "the analyzer configs or a suppression break ADR-0035's rules, or were not judged."
  elapsed "the analysis guard"
else
  missing python3 "the analysis guard"
fi

# --- the endpoint paths -----------------------------------------------------------------------
#
# A skill or a runbook that names an endpoint the gateway does not have sends a sitting to a 404 and
# a wrong post: on 2026-11-03 the wiz skill's `/bff/user` cost three round trips with the human and a
# post that blamed the runbook (#760). tools/endpoint_paths.py reads every gateway path the skills,
# the runbooks and the test catalogue name against contracts/http-contract.md's Endpoints table and
# reserved-paths sentence, and says what it reads and why. It reads the tree, not the diff, so it is
# never skipped; its exit 2, a contract or a file it could not read, fails here as a finding does.
if command -v python3 > /dev/null; then
  python3 -I tools/endpoint_paths.py \
    || fail "a skill, a runbook or the test catalogue names a path contracts/http-contract.md does not make known, or none was judged."
  elapsed "the endpoint paths"
else
  missing python3 "the endpoint paths"
fi

# --- the mode split ---------------------------------------------------------------------------
#
# What an adopter may take is answered by one table, README.md's path table, with the list in
# contracts/README.md for the files under contracts/ (#1335). A path added with no value, or with
# two, would leave that answer wrong without anything noticing, and a reference or a unit contract
# that names the proof cell, the plan or a fixture could not be copied without them.
# tools/mode_split.py gives every tracked path its one value from the table and the list (#1344),
# then holds A-06: the cell module, the reference scripts, the reference notes and the unit
# contracts name nothing their mode forbids (#1360). It says what it reads and why. It reads the
# tree, not the diff, so it is never skipped; its exit 2, a table, a list or a file it could not
# read, fails here as a finding does.
if command -v python3 > /dev/null; then
  python3 -I tools/mode_split.py \
    || fail "a tracked path has no one value of README.md's path table, a part names what its mode forbids, or none was judged."
  elapsed "the mode split"
else
  missing python3 "the mode split"
fi

# --- duplicated build artifacts ---------------------------------------------------------------
#
# iCloud Drive leaves files like "Platform.Abstractions 2.dll" and "project.assets 2.json" in bin/
# and obj/. A clone under ~/Documents or ~/Desktop is synced when "Desktop & Documents Folders" is
# on, and the file provider keeps a numbered copy when a build replaces a file it has not finished
# syncing. A clean checkout there held nearly two thousand of them. Keep clones and worktrees
# outside iCloud; this check is for the clone that is not.
#
# They do not fail the build. They make it lie: a project compiles clean while its consumer reports
# CS0103 on a type that is plainly there, and MSBuild reports an import "cannot be imported again"
# from a path with a space and a digit in it. That cost two debugging sessions and produced a
# confident wrong diagnosis in between, which is worse than a failure.
#
# Checked before the build, because the build is what the artifacts corrupt.
duplicates="$(find src tests fixtures tools \( -path "*/bin/*" -o -path "*/obj/*" \) -name "* [0-9].*" 2> /dev/null || true)"

if [ -n "$duplicates" ]; then
  echo "$me: duplicated build artifacts:" >&2
  echo "$duplicates" | head -5 >&2
  echo "$me: delete every bin/ and obj/ and build again, and move the clone out of iCloud Drive:" >&2
  echo "  find src tests fixtures tools -type d \\( -name bin -o -name obj \\) -prune -exec rm -rf {} +" >&2
  fail "duplicated build artifacts make the build report errors that are not in the source."
fi
elapsed "the artifacts"

# --- tracked files their owner alone can read ------------------------------------------------
#
# Git records one bit of a file's mode, the exec bit, so a tracked file written under `umask 077`
# is mode 600 on this machine while nothing in the repository shows it: no diff, no status line.
# An image built from this tree keeps the mode, unless its Dockerfile resets it, and a container
# that runs as anyone but the owner cannot read the file. On 2026-10-21 97 such files under src/,
# contracts/ and fixtures/ made the gateway's container die at WebApplication.CreateBuilder with
# UnauthorizedAccessException on /app/appsettings.json (#58, #205). CI checks out with 644 and
# never sees it, so the hook and the overnight lanes are the only places this can be caught.
#
# Read by group and others both, because the fix is `chmod go+r` and a container user is usually
# neither the owner nor in its group: a 640 file breaks the image as surely as a 600 one. Only
# regular files are judged: a symlink's own mode is not what a container reads (its tracked target
# is judged in its own right), macOS gives a link the umask's mode, and `chmod go+r` follows the
# link, so judging one would refuse a push that the named fix cannot clear (#205's review). A
# tracked path missing from the working tree is not a file to judge, so find's complaint and status
# about it are dropped inside the bash, and only there: a git or xargs that fails still fails the
# check under pipefail rather than passing it with nothing judged. xargs appends what it reads after
# the command it runs, and find wants its paths before its expression, so a bash between them puts
# them first, each behind a `./` that keeps a path beginning with `-` a path to find. Never skipped,
# because no diff shows a mode.
unreadable="$(git ls-files -z \
  | xargs -0 -r "$BASH" -c 'for p; do shift; set -- "$@" "./$p"; done
      find "$@" -prune -type f ! -perm -044 -print 2> /dev/null; :' file-modes)" \
  || fail "the file modes were not judged: git ls-files or xargs failed."

if [ -n "$unreadable" ]; then
  echo "$me: tracked files that group and others cannot read:" >&2
  shown=0
  total=0
  while IFS= read -r path; do
    total=$((total + 1))
    if [ "$shown" -lt 10 ]; then
      echo "${path#./}" >&2
      shown=$((shown + 1))
    fi
  done << EOF
$unreadable
EOF
  [ "$total" -le "$shown" ] || echo "... and $((total - shown)) more" >&2
  echo "$me: git does not record these modes, but an image built from this tree keeps them. Make them readable:" >&2
  echo "  git ls-files -z | xargs -0 chmod go+r" >&2
  fail "a tracked file only its owner can read is a file the gateway's container cannot read; run chmod go+r on it."
fi
elapsed "the file modes"

# --- the build, and in full the tests and the smoke test ----------------------------------------
#
# Warnings are errors, so this catches what a reviewer should never have to. Skipped when nothing
# that compiles changed, and .github/touches.sh says what compiles.
#
# The full check then runs what CI's Build and test job runs after its build, on this build: every
# test project, where 8 is Microsoft Testing Platform's "zero tests" and expected of a project that
# has none yet, and G1a's exit test, which nothing else proves. CI builds Release; this builds the
# default Debug, as the hook always has, and smokes what it built. Last, the gateway's image, built
# and started as the header says; it publishes in the image, so it does not use this build.
ran="A-05, the steering documents, every ticket citation, the ticket numbers, the part-row merges, the full-landing merges, the roadmap, the analysis guard, the endpoint paths, the mode split, the artifacts, the file modes"

if touches build; then
  command -v dotnet > /dev/null || fail "dotnet is not on PATH."
  quietly dotnet build --nologo --verbosity quiet || fail "the solution does not build."
  elapsed "the build"
  ran="$ran, the build"
  # The accepted package advisories' shape (#1673, #1679): each NuGetAuditSuppress item is declared
  # in Directory.Build.props alone, with its issue and at most 30 days. Without --expiry, which is
  # CI's, as the header says; its exit 2, a project it could not evaluate, fails here as a finding does.
  command -v python3 > /dev/null || fail "python3 is not on PATH."
  python3 -I tools/nuget_audit_accepted.py \
    || fail "an accepted package advisory breaks Directory.Build.props's rule, or none was judged."
  elapsed "the accepted advisories"
  ran="$ran, the accepted advisories"
  if $full; then
    if $skip_tests; then
      echo "check: the tests skipped: --skip-tests says they were run another way (#375)."
      tests_ran="not the tests (--skip-tests)"
    else
      dotnet test --solution SpaPlatform.slnx --no-build --ignore-exit-code 8 || fail "the tests failed."
      elapsed "the tests"
      tests_ran="the tests"
    fi
    tools/smoke.sh Debug "$port" || fail "the smoke test failed."
    elapsed "the smoke test"
    tools/image-check.sh || fail "the image check failed; see image-check's diagnostic above."
    elapsed "the gateway image"
    ran="$ran, $tests_ran, the smoke test, the gateway image"
  fi
elif $full; then
  echo "check: build, tests, smoke test and gateway image skipped: no .NET source changed."
else
  echo "pre-push: build skipped: no .NET source changed."
fi

# --- Terraform, and in full its tests ----------------------------------------------------------
#
# The same argument as the build, for the other half of the repository. CI checks both; finding a
# misformatted root here costs an amended commit instead of a red pull request.
#
# -backend=false: validation needs no state and no credentials, which is also why it can run on a
# workstation that has never signed in to AWS.
#
# The full check then runs `terraform test` where CI's Terraform job does: in every directory whose
# configuration has a *.tftest.hcl beside it or in its tests/ directory, which are the two places
# Terraform loads them from (https://developer.hashicorp.com/terraform/language/tests#test-directory).
# The tests use mock providers, so they need no credentials either. Each such directory holds .tf
# files, so the loop above has already initialised it.
#
# Which Terraform: the floor, the version CI runs, when this machine has it, and otherwise the
# terraform on PATH, named as a substitute in a warning and in the last line, so a green result
# never hides it (#69). tools/terraform-floor.sh says where the floor lives and why.
terraform_half=false
terraform_bin=""
if touches terraform; then
  terraform_half=true
  . tools/terraform-floor.sh
  floor="$(terraform_floor_read .terraform-version)" \
    || fail ".terraform-version does not name one exact version, such as 1.11.0, so nothing says which Terraform CI runs."
  terraform_choose "$floor"
fi

# The second proof cell's directory, infra/envs/poc2, holds the first cell's roots and bootstrap as
# symbolic links to their .tf files, under a second set of inputs of its own, so the two cells are
# one code (#1245 R1 Q1, #1250 Q9). A regular .tf file there is Terraform of the second cell's own:
# the check names each one and fails. Its inputs, a regular .tfvars or entry file, are not held to
# it, and with no infra/envs/poc2 there is nothing to check. `find` without -L reports a symbolic
# link as type l, not f, and does not descend through a linked directory. It reads the tree, as the
# validation below does, and needs no Terraform, so it runs whichever Terraform this machine has.
# A listing that fails, on a directory it cannot read for one, fails the check: in a `for` list its
# status is lost, and what it did not list would pass (#2053).
if $terraform_half && [ -d infra/envs/poc2 ]; then
  own_tf=""
  poc2_tf="$(find infra/envs/poc2 -name '*.tf' -type f -not -path '*/.terraform/*' | sort)" \
    || fail "could not list the .tf files under infra/envs/poc2, so whether they are links was not judged."
  for file in $poc2_tf; do
    own_tf="${own_tf:+$own_tf, }$file"
  done
  [ -z "$own_tf" ] \
    || fail "infra/envs/poc2 holds Terraform of its own, where only symbolic links to the first cell's .tf files belong: $own_tf."
fi

if ! $terraform_half; then
  if $full; then
    echo "check: Terraform and its tests skipped: nothing under infra/ or contracts/, nor the floor, changed."
  else
    echo "pre-push: Terraform skipped: nothing under infra/ or contracts/, nor the floor, changed."
  fi
elif [ -n "$terraform_bin" ]; then
  if [ "$terraform_used" = "$floor" ]; then
    terraform_named="Terraform $floor"
    echo "$me: Terraform $floor from $terraform_bin: the floor, which CI runs."
  else
    terraform_named="Terraform ${terraform_used:-of no known version} instead of the floor $floor"
    echo "$me: warning: Terraform ${terraform_used:-of no known version} from $terraform_bin, not the floor $floor that .terraform-version names and CI runs." >&2
    echo "$me: tools/preflight.sh says how to install the floor." >&2
  fi

  # The provider cache (#1502). Without one, every init downloads its own copy of every provider
  # into its directory's .terraform/: on 2026-11-23 an infra worktree held six copies of the AWS
  # provider, 755 MB each, and 89 worktrees left 3.4 GB free of 460 GB, a full disk that fails
  # every lane at once. With TF_PLUGIN_CACHE_DIR set, init installs a provider into the cache once
  # and links each directory's copy to it
  # (https://developer.hashicorp.com/terraform/cli/config/config-file#provider-plugin-cache). A
  # TF_PLUGIN_CACHE_DIR the caller set is used as it is; otherwise the check exports the default,
  # one directory for every worktree on the machine. Only the variable is read: a plugin_cache_dir
  # in the caller's CLI config file is not, and the exported default overrides it, as the page above
  # says the variable does ("to override an existing cache directory"). tools/preflight.sh names
  # the same directory, by the same rule.
  # Terraform does not create the directory, so the check does, before the first init.
  if [ -n "${TF_PLUGIN_CACHE_DIR:-}" ]; then
    cache_chosen="the caller's TF_PLUGIN_CACHE_DIR"
  else
    TF_PLUGIN_CACHE_DIR="$HOME/.terraform.d/plugin-cache"
    cache_chosen="the default, since TF_PLUGIN_CACHE_DIR was unset"
  fi
  export TF_PLUGIN_CACHE_DIR
  mkdir -p "$TF_PLUGIN_CACHE_DIR" || fail "could not create Terraform's provider cache $TF_PLUGIN_CACHE_DIR."
  echo "$me: Terraform's provider cache: $TF_PLUGIN_CACHE_DIR, $cache_chosen."
  # HashiCorp does not promise the cache is safe under concurrent inits, and the overnight lanes
  # run this check side by side, so one init at a time writes to it: cache_lock_take, near the top,
  # says how. The lock is held for init alone, the one command that installs into the cache;
  # validate and `terraform test` read what init linked and run without it.
  cache_lock="$TF_PLUGIN_CACHE_DIR/.tools-check-init.lock"

  quietly "$terraform_bin" fmt -check -recursive infra || fail "terraform fmt -check -recursive infra failed."

  # Listed first, and a failed listing fails the check: in a `for` list its status is lost, and a
  # directory it did not list would pass without being validated (#2054).
  terraform_dirs="$(find infra -name '*.tf' -not -path '*/.terraform/*' -exec dirname {} \; | sort -u)" \
    || fail "could not list the directories under infra/ that hold .tf files, so not every one was validated."
  for dir in $terraform_dirs; do
    # init's progress lines stay hidden in both modes. Its errors go to standard error, which the
    # full check shows and the hook, as it always has, does not.
    cache_lock_take
    if $full; then
      "$terraform_bin" -chdir="$dir" init -backend=false -input=false > /dev/null \
        || fail "terraform init failed in $dir."
    else
      "$terraform_bin" -chdir="$dir" init -backend=false -input=false > /dev/null 2>&1 \
        || fail "terraform init failed in $dir."
    fi
    cache_lock_release
    quietly "$terraform_bin" -chdir="$dir" validate || fail "terraform validate failed in $dir."
  done
  elapsed "Terraform"
  ran="$ran, $terraform_named"

  if $full; then
    tested=""
    # Listed first, for the reason the validation above is (#2054).
    terraform_test_dirs="$(find infra -type f -name '*.tftest.hcl' -not -path '*/.terraform/*' -exec dirname {} \; | sort -u)" \
      || fail "could not list the directories under infra/ that hold *.tftest.hcl files, so not every one was tested."
    for found in $terraform_test_dirs; do
      if [ "$(basename "$found")" = tests ]; then
        found="$(dirname "$found")"
      fi
      case " $tested " in
        *" $found "*) continue ;;
      esac
      tested="$tested $found"
    done
    [ -n "$tested" ] || fail "no Terraform test roots found under infra/."
    for dir in $(printf '%s\n' $tested | sort -u); do
      "$terraform_bin" -chdir="$dir" test || fail "terraform test failed in $dir."
    done
    elapsed "the Terraform tests"
    ran="$ran, the Terraform tests"
  fi
else
  missing terraform Terraform
fi

# --- in full, hadolint over every Dockerfile ----------------------------------------------------
#
# Nothing linted a Dockerfile, and hadolint was out of #584's scope (#785). tools/dockerfile-lint.sh
# runs the pinned hadolint image over every Dockerfile git tracks, with .hadolint.yaml, and says
# what it fails and why. It runs when the diff touches a Dockerfile, at the top level or at any
# depth, the configuration or the script, as the image build's companion runs on a change to a
# Dockerfile (#390), and under --both-halves, which promises no skips. A Dockerfile under
# tools/bench/ is in neither half, so this is gated on its own paths and not on the build half's. It
# needs Docker, and the script fails without it, as the header says a full check must. The hook
# leaves it to the full check and to CI's Documents job, which runs it on every push.
lints_dockerfiles() {
  local path
  $both && return 0
  for path in ${changed:-}; do
    case "$path" in
      Dockerfile | */Dockerfile | .hadolint.yaml | tools/dockerfile-lint.sh) return 0 ;;
    esac
  done
  return 1
}

if $full; then
  if lints_dockerfiles; then
    tools/dockerfile-lint.sh || fail "hadolint failed a Dockerfile, or did not run."
    elapsed "the Dockerfiles' lint"
    ran="$ran, the Dockerfiles' lint"
  else
    echo "check: the Dockerfiles' lint skipped: no Dockerfile, .hadolint.yaml or tools/dockerfile-lint.sh changed."
  fi
fi

# --- in full, the test companions of the scripts the change touches ------------------------------
#
# A change to tools/ or .github/ touches neither half, so without this a green full check on it
# would have run none of its code: on 2026-10-19, 7 of the 12 merged tickets were such changes, and
# their reviewers ran the companions by hand (#134). CI runs the companions
# .github/workflows/ci.yml lists, one step each, whatever the diff, and that file is where to read
# which; this runs those the diff earns, as the halves are gated, including any CI does not list.
#
# A script's companion is the file beside it named `<name>_tests.py`, its name with the extension
# dropped and hyphens as underscores (tools/land.sh's is tools/land_tests.py, and
# .github/path-ownership.py's .github/path_ownership_tests.py), or else its named test file
# `<name>-tests.py` (.github/plan-secrecy.py's is .github/plan-secrecy-tests.py). A companion runs
# when the diff touches its script, the companion itself, or a library either names (below), and
# every tracked one runs under --both-halves, which promises no skips. Each is a tracked
# `*_tests.py` or `*-tests.py` under tools/ or .github/, at any depth, tools/scripts/ included,
# whether CI lists it or not. The hook leaves them to the full check and to CI, as it does the test
# suite.
companion_names() {
  # The companions a changed path could name: itself if it is one, else the two names above.
  while IFS= read -r path; do
    dir="${path%/*}"
    name="${path##*/}"
    case "$name" in
      *_tests.py | *-tests.py)
        echo "$path"
        continue
        ;;
    esac
    stem="${name%.*}"
    echo "$dir/${stem//-/_}_tests.py"
    echo "$dir/$stem-tests.py"
  done
}

# A library is a file a script or a companion names that has no companion of its own: on 2026-10-20
# #186's review broke redact() in tools/scripts/cell-common.sh, which seed.sh, deploy.sh, rollback.sh
# and teardown.sh source, and the full check passed green, since the change touched no script with a
# companion, while deploy_tests.py alone failed 18 cases (#186 P6). So the paths a change reaches are
# what the companion names are taken from: each changed path, each tracked file under tools/ or
# .github/ that names one under tools/ or .github/, and, followed through libraries, each that names
# one of those in turn. tools/scripts/cell_documents.py is two names from deploy.sh, through
# cell-common.sh, and the companions load tools/scripts/cell_doubles.py, which names it too (#237).
#
# Three things bound it, measured over the 30 tracked companions on 2026-10-22. Without them a
# change to almost any script reached 24 of them, through the names in tools/check.sh's and the
# workflow's comments, which is a slower directory rule:
#   - A file with a companion of its own ends the chain: it earns its companion, which is what tests
#     it, and its own users earn nothing from it.
#   - A companion ends it too, whether it changed or names the change: the workflow names every
#     companion it runs, and a companion's change is its own companion's run alone.
#   - A name counts whole: tools/check.sh is not in tools/image-check.sh, nor tunnel.sh in
#     verify-tunnel.sh, nor lib.sh in lib.sh.bak. A full stop that ends a sentence ends a name too,
#     so "for logs.sh." in tools/scripts/cell_doubles.py names logs.sh (#237's review).
# A name in a comment counts as a use. That over-runs, which costs time and is safe; skipping
# comments would need a reader for each language, and a rule that fails open when it misreads one.
#
# Two files are not searched for, because nearly every use of theirs is such a mention. On 2026-12-30
# a change to this script and tools/check_tests.py ran 28 companions, 554 s of a 585 s check, and 22
# of them, 456 s, depended on neither file (#2104, which narrows #193's Q8 and #237's bounds):
#   - tools/check.sh, when it changed. It earns its own companion, which is CI's, and each companion
#     whose "Checkout inputs:" line names it, below. A companion that comes to read this script
#     declares it there; a case in tools/check_tests.py fails one that names it in a string, does not
#     declare it and is not in that file's CHECK_NAMED_ONLY, with its reason. .github/steering_tests.py reads this script, as it reads every tracked text file, and
#     declares nothing on purpose: this check runs .github/steering.py on the tree in every run, and
#     CI runs that companion on every change. tools/image_check_tests.py copies this script with
#     every tracked file, but reads nothing in it, and the gateway's image is built from none of
#     tools/; a change to tools/image-check.sh still runs it.
#   - A workflow the search reached. It names the companions it runs, and its own users are not users
#     of what it names. A workflow that itself changed is searched for as any other file is.
is_companion() {
  case "$1" in
    *_tests.py | *-tests.py) return 0 ;;
  esac
  return 1
}

# Whether $2 is a whole line of the list $1. The shell matches it itself, with no grep behind a pipe:
# a grep, a printf or a fork that failed there read as "not listed". In `earned` that runs a companion
# less and still passes; in the other two callers it only widens or repeats the search. Twice in CI a
# companion the change had earned did not run and the check passed; the cause was not found, and
# `earned` is a place it could have been (#2043).
lists() {
  case "
$1
" in
    *"
$2
"*) return 0 ;;
  esac
  return 1
}

# Whether $1 is a library: neither a companion nor a file with a tracked companion of its own.
is_library() {
  local candidate candidates
  is_companion "$1" && return 1
  candidates="$(printf '%s\n' "$1" | companion_names)" || fail "could not work out the companions $1 could have."
  for candidate in $candidates; do
    lists "$tracked" "$candidate" && return 1
  done
  return 0
}

# The tracked files under tools/ or .github/ that name the path $1, by its file name, whole. git
# grep searches tracked files only, as the companions are found, and exits 1 on no match; any other
# status is a search that did not happen, and returns 2 so the caller fails rather than run less.
users_of() {
  local name status
  name="${1##*/}"
  status=0
  git grep -I -l -E -e "(^|[^A-Za-z0-9_.-])${name//./\\.}([^A-Za-z0-9_.-]|\.([^A-Za-z0-9_-]|\$)|\$)" -- tools .github || status=$?
  [ "$status" -le 1 ] || return 2
}

# Sets reach to the paths the changed paths reach, the changed paths included. It sets a variable
# rather than printing, so that fail() ends the check and not a command substitution around it.
reach_from_changes() {
  local frontier next path user users
  reach="${changed:-}"
  frontier=""
  for path in $reach; do
    case "$path" in
      tools/check.sh) ;;
      tools/* | .github/*) is_companion "$path" || frontier="$frontier $path" ;;
    esac
  done
  while [ -n "$frontier" ]; do
    next=""
    for path in $frontier; do
      users="$(users_of "$path")" || fail "could not search tools/ and .github/ for the files that name $path."
      for user in $users; do
        lists "$reach" "$user" && continue
        reach="$reach
$user"
        case "$user" in
          .github/workflows/*) continue ;;
        esac
        if is_library "$user"; then
          next="$next $user"
        fi
      done
    done
    frontier="$next"
  done
}

# Whether the diff changes a file of the checkout the companion $1 declares it reads. A companion can
# read files outside tools/ and .github/, which no rule above reaches: tools/pins_inventory_tests.py
# copies the live pins file, SDK pin file, solution, build properties and project files and counts
# what they hold, so on #336 a new pin passed this check with its companions skipped and failed
# three cases in CI's Documents job (#354). Such a companion says which on a line of its own,
#
#     Checkout inputs: Directory.Packages.props global.json *.csproj
#
# and a changed path matching one of the patterns earns it. A pattern is a shell `case` pattern
# held to the whole path from the top level, so `global.json` is the top-level file alone and
# `*.csproj` is a project file at any depth. The list lives in the companion, beside the copies that
# depend on it, and not here, so a companion that starts reading another file changes one file. The
# patterns are split with pathname expansion off, or `*.csproj` would become the names of the
# project files in the working directory. grep exits 1 on no such line; any other status is a
# companion that was not read, and fails the check rather than run less.
declares_a_changed_input() {
  local line pattern path status
  status=0
  line="$(grep -h -e '^Checkout inputs:' -- "$1")" || status=$?
  [ "$status" -le 1 ] || fail "could not read the checkout inputs $1 declares."
  [ -n "$line" ] || return 1
  line="${line//Checkout inputs:/ }"
  set -f
  for pattern in $line; do
    for path in ${changed:-}; do
      case "$path" in
        $pattern)
          set +f
          return 0
          ;;
      esac
    done
  done
  set +f
  return 1
}

# Whether the companion $1 runs: the diff names it, or a file of the checkout it declares, or
# --both-halves asks for every one.
earned() {
  $both && return 0
  lists "$named" "$1" && return 0
  declares_a_changed_input "$1"
}

# What the verdict adds when it ran no check of the check itself.
unrun=""
if $full; then
  # Listed once, and a failed listing fails the check: in a `for` list its status is lost, and an
  # empty list passes with no companion judged.
  tracked="$(git ls-files -- tools .github)" \
    || fail "the test companions were not judged: git ls-files failed."
  reach_from_changes
  named="$(printf '%s\n' "$reach" | companion_names)" \
    || fail "could not work out the companions the change could earn."
  companions=""
  others=""
  for found in $tracked; do
    case "$found" in
      *_tests.py | *-tests.py) ;;
      *) continue ;;
    esac
    case "$found" in
      # tools/check_tests.py runs this script, so running it from here would recurse: every case
      # there that runs --full on a change to the check would start the companion again. It stays
      # CI's, in the Documents job and the bash 3.2 job.
      tools/check_tests.py)
        if earned "$found"; then
          echo "check: tools/check_tests.py not run: it runs this check, so CI runs it."
          others=" other"
          unrun=", but not tools/check_tests.py, which is CI's"
        fi
        continue
        ;;
    esac
    if earned "$found"; then
      companions="$companions $found"
    fi
  done
  elapsed "the test companions' reach"

  if [ -z "$companions" ] && $both; then
    echo "check: no test companion is tracked in tools/ or .github/."
  elif [ -z "$companions" ]; then
    echo "check: test companions skipped: no${others} script with one in tools/ or .github/, nor a file one names, changed."
  else
    listed=""
    count=0
    for found in $companions; do
      echo "check: the test companion $found:"
      if ! python3 -I "$found"; then
        echo "check: the test companion $found failed." >&2
        red_tests="${red_tests:+$red_tests, }$found"
      fi
      elapsed "the test companion $found"
      listed="${listed:+$listed, }$found"
      count=$((count + 1))
    done
    if [ "$count" -eq 1 ]; then
      ran="$ran, the test companion $listed"
    else
      ran="$ran, the test companions $listed"
    fi
  fi
fi

# --- in full, the workflow scripts' test companions -------------------------------------------
#
# Every workflow script under .claude/workflows/ has a test companion beside it, `<name>_tests.mjs`
# with the script's name kept whole (overnight.js's is overnight_tests.mjs, pins-sweep.js's is
# pins-sweep_tests.mjs), and on #271 all of them were run by hand before each fix round because
# nothing else ran them (#276). A change anywhere under .claude/workflows/ runs every one, since
# they share the fixtures there, and a change elsewhere skips them, as the halves skip;
# .github/touches.sh says what a workflow change is, and CI's Documents job reads the same answer
# and runs the same companions. A workflow script without its companion fails the check, naming
# the script, before any companion runs, so a script cannot lose its companion and stay green. The
# companions' own output is shown, so a red one's last lines sit above the verdict, and the check
# runs the rest after a red one, as it does the test companions above (#1472). Only a tracked file
# directly in the folder is a script or a companion: what sits under fixtures/ is data. Without
# node the check fails, as the header says of any tool.
if $full; then
  if touches workflows; then
    workflow_scripts=""
    workflow_companions=""
    # A failed listing is not an empty folder: in a `for` list its exit status is lost, and an
    # empty list passes with nothing judged (CODING_STANDARDS.md, "A check fails closed").
    workflow_tracked="$(git ls-files -- .claude/workflows)" \
      || fail "the workflow test companions were not judged: git ls-files failed."
    for found in $workflow_tracked; do
      case "${found#.claude/workflows/}" in
        */*) ;;
        *_tests.mjs) workflow_companions="$workflow_companions $found" ;;
        *.js) workflow_scripts="$workflow_scripts $found" ;;
      esac
    done
    for found in $workflow_scripts; do
      case "$workflow_companions " in
        *" ${found%.js}_tests.mjs "*) ;;
        *) fail "the workflow script $found has no test companion; add ${found%.js}_tests.mjs beside it." ;;
      esac
    done
    if [ -z "$workflow_companions" ]; then
      echo "check: no workflow test companion is tracked in .claude/workflows/."
    else
      command -v node > /dev/null || missing node "the workflow test companions"
      listed=""
      count=0
      for found in $workflow_companions; do
        echo "check: the workflow test companion $found:"
        if ! node "$found"; then
          echo "check: the workflow test companion $found failed." >&2
          red_workflows="${red_workflows:+$red_workflows, }$found"
        fi
        elapsed "the workflow test companion $found"
        listed="${listed:+$listed, }$found"
        count=$((count + 1))
      done
      if [ "$count" -eq 1 ]; then
        ran="$ran, the workflow test companion $listed"
      else
        ran="$ran, the workflow test companions $listed"
      fi
    fi
  else
    echo "check: workflow test companions skipped: nothing under .claude/workflows/ changed."
  fi
fi

[ -z "$(reds)" ] || fail_on_reds

verdict="pass"
elapsed_total
if $full; then
  echo "check: pass: $ran$unrun."
else
  echo "pre-push: $ran pass."
fi
