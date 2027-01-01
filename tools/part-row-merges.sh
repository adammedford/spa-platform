#!/usr/bin/env bash
# The part-row rule: a merge that lands a row unfinished says what it still owes. Owner: integrator.
# Sourced, not run:
#
#     . tools/part-row-merges.sh
#
# tools/check.sh and CI's Documents job both hold the rule through this file, so the two cannot judge
# it differently (#2107). CI's step sees the commits of a pull request's branch, not the merge
# tools/land.sh makes on GitHub, and a push to main is not judged: a merge already there is permanent.
#
# docs/agents/landing-work.md asks a merge that lands a row unfinished, "Merge part of task <id>:
# ...", for two lines: `Outstanding:`, what the row still owes, and `Outstanding test ids:`. On #287
# row 6.7's merge 340fd07 carried neither while its sibling 118293a carried both, and by the time
# the review saw it, fixing it meant rewriting every later commit, so it was carried instead (#291).
#
# The subject decides, as it does for tools/roadmap.py and tools/land.sh, whatever the commit's
# parents: "Merge part of task" and "Merge part of tasks" are held, "Merge task(s)" is not. Each line
# must start a line of the message; a mention mid-sentence is not the line.
#
# Written for the bash 3.2 macOS ships. Every command's failure is handled here, so the answer does
# not rest on the caller's set -e or pipefail.

# part_row_merges NAME BASE: judges every commit from BASE to HEAD. Returns 0 when each part-row
# commit carries both lines. Otherwise returns 1 with the reason in part_rows_why, having written each
# such commit and each line it lacks to standard error, on lines that start with NAME. A range it
# cannot read is a reason too, not a range with nothing to hold (CODING_STANDARDS.md, "A check fails
# closed").
part_row_merges() {
  local me="$1" base="$2" commits commit sha subject body short line lacking=0
  part_rows_why=""
  # An empty base would read as HEAD..HEAD, which holds nothing.
  git rev-parse --verify --quiet "$base^{commit}" > /dev/null || {
    part_rows_why="the part-row merges were not judged: no commit '$base' to judge from."
    return 1
  }
  commits="$(git log --format='%H %s' "$base..HEAD")" || {
    part_rows_why="the part-row merges were not judged: git log failed."
    return 1
  }
  while IFS= read -r commit; do
    [ -n "$commit" ] || continue
    sha="${commit%% *}"
    subject="${commit#* }"
    case "$subject" in
      "Merge part of task"*) ;;
      *) continue ;;
    esac
    body="$(git show -s --format=%B "$sha")" || {
      part_rows_why="the part-row merges were not judged: git show failed on $sha."
      return 1
    }
    short="$(git rev-parse --short "$sha")" || {
      part_rows_why="the part-row merges were not judged: git rev-parse failed on $sha."
      return 1
    }
    for line in "Outstanding:" "Outstanding test ids:"; do
      # The shell matches it itself: a newline before the line, and one put before the message.
      case "
$body" in
        *"
$line"*) ;;
        *)
          echo "$me: the part-row merge $short \"$subject\" has no line starting \"$line\"." >&2
          lacking=$((lacking + 1))
          ;;
      esac
    done
  done << COMMITS
$commits
COMMITS
  [ "$lacking" -eq 0 ] || {
    part_rows_why="a part-row merge lacks a line docs/agents/landing-work.md requires of a row that stays unfinished."
    return 1
  }
}
