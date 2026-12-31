# Landing work

How a task gets from the dispatch table into `main`. One page, because the process is not the
product.

## Take a task

The dispatch table in `docs/plan/03-workstreams-and-tasks.md` says what is open. A task's `Needs`
column names gates and other tasks. How to read whether each is met: `AGENTS.md` → "Where the work
stands".

**The branch is the claim** for a plan row that no issue carries. Git refuses a second branch of
the same name, so nothing else is needed. A row an issue carries is claimed on the issue
(`docs/agents/tracker-policy.md` → "Lifecycle: not labels"), and its branch is made the same way:

```bash
git worktree add -b task/<id>-<slug> ../spa-<id> origin/main
git config core.hooksPath .githooks   # once per clone, not per worktree
```

**The main checkout is shared.** Concurrent sessions run in the clone's own working tree, and its
branch is whichever one a session last left it on, so a commit, rebase or switch made there acts on
another session's work. A session never moves the main checkout's branch, rewrites its history or
changes its files or index: its own branch lives in its own worktree, made as above. The one
exception is a fast-forward of a clean `main` to what has landed, which leaves the checkout no
longer behind origin/main after a landing: `git fetch origin`, then exactly `git merge --ff-only
origin/main`, `--quiet` or `-q` allowed, while HEAD is `main` and no tracked file has changes
(untracked files are allowed). `git pull` is not that fast-forward. While HEAD is `main`, a tracked
file whose changes equal its origin/main content, with nothing staged, may first be restored with
`git restore <path>` or `git checkout -- <path>`, as a call of its own, since once `main` is
fast-forwarded that restore has changed nothing (#376). In a Claude Code session started in a
checkout that holds it, the tracked `.claude/settings.json` runs `tools/main_checkout_guard.py`
as it stands on `origin/main`, or the checkout's own copy when that ref does not resolve or holds
none, before each Bash call, and in the main checkout it refuses the branch-moving git commands and
those that change files or the index (`git rm`, `mv`, `add`, `restore`, `clean`, `apply`, and `git
checkout -- <path>`), admits that one fast-forward and that one restore, and names this route (#114,
#200). A person's terminal runs no such hook.

The same file sets `CLAUDE_CODE_SHELL=/bin/bash`, which a Claude Code process reads when it starts:
after a change to `.claude/settings.json` or after trusting a checkout, restart Claude Code (the
editor, for the extension), and confirm with `ps -p $$ -o comm=` in the Bash tool, which should
print `/bin/bash`, or `bash` on Linux, whose `ps` prints the name without its path (#183).

## Build it

Which paths are your owner's, the check that holds a push to them and what to do when it fires:
`OWNERSHIP.md`.

A foreground session building one ticket may run it through `tools/implement_ticket.py` and
`.claude/workflows/implement-ticket.js`, whose header is the one source of its launch line and its
two-launch protocol.

**Needing an integrator path** — a contract, a package version, a new project, anything in
`src/Platform.Abstractions` — means filing a change request and stopping the task:
`docs/agents/tracker-policy.md` → "Change requests".

Needing *another workstream's* path means something has gone wrong: under A-03 (`AGENTS.md` →
"Rules that hold everywhere"), a real need for another workstream's code is a need for
Abstractions, which is the case above. Otherwise the row was taken out of order.

**A commit that changes a steering document names its authority** (ADR-0023). The steering
documents are `GLOSSARY.md`, `AGENTS.md`, `CLAUDE.md`, `OWNERSHIP.md`, `CODING_STANDARDS.md`,
`docs/agents/`, `docs/adr/` and `contracts/`, except `docs/agents/issue-tracker.md`,
`docs/agents/triage-labels.md` and `docs/agents/aws-rules.md`, which a setup skill rewrites when it
is run again (#411, #412). `docs/agents/domain.md` stays in the set while it holds a rule of this
repository's. The commit's message ends with a trailer in one of two forms, on a line of its own in
the last paragraph, beside any other trailers:

```
Authority: #<n>     the ticket whose acceptance criterion asks for the change,
                    a ticket the human wrote or approved
Authority: <URL>    the comment on this repository that holds a confirmed answer, as GitHub
                    links it: https://github.com/<owner>/<repo>/issues/<n>#issuecomment-<id>
```

A change request, or a frozen contract's sentence, lands only on a decision comment's URL or on an
integrator ticket the human labelled `ready-for-agent`; which `#<n>` the check refuses, and why:
`docs/agents/tracker-policy.md` → "Change requests".
A pre-accepted answer, a follow-up a night raised, an archived ticket's proposal and a reviewer's
finding are not authority. `git commit --amend --no-edit --trailer "Authority: #<n>"` adds the
trailer to the last commit. git reads trailers from the message's last paragraph alone, and an
`Authority:` line inside the prose is not one.

`.github/steering.py` holds this, in the pre-push hook and in CI, on every branch (#102). It reads
each non-merge commit between the base the check judges against and HEAD, made since the starting
points the script records, and fails one that changes a steering document with no `Authority:`
trailer, a `#<n>` that names no issue (a pull request's number included) or names a change request,
or a URL that is not a comment on this repository, naming the commit and the paths. A merge needs
no trailer. A file added under `contracts/changes/`, the read-only archive of requests filed before
they were issues, fails whatever its trailer cites; editing or removing one needs a trailer like any
other steering change. Whether what the trailer cites decides the change is the reviewer's call, not
the check's.

## Land it

One branch per task, one pull request, merged with a merge commit. CI must be green.

The merge subject names every task id it lands. Two forms, because a row can outlive one session:

```
Merge task(s) <id...>: <what landed>      the row is landed (landed is not done)
Merge part of task <id>: <what landed>    more of the row to come, on this branch or a part ticket's
```

The subject is read by a check: `tools/roadmap.py` derives the roadmap's state from these
subjects, so "Merge task 2.4: ..." lands the row and "Merge part of task 2.4: ..." does not. Run the
script before the push and commit what it writes, or `.githooks/pre-push` will say so.

**A row whose last work is no merge is closed by the next merge's subject.** A row can end in a
sitting: its last part is sitting records on a ticket, and no merge is left to name it whole, so
`tools/roadmap.py` reads it as owed for good (#1219). The next merge names each such row after its
own ids, behind the word `closing`, under either form: `Merge task issue-1219, closing rows 1.3 and
6.9: <what landed>`, or `Merge part of task 2.4, closing row 6.9: <what landed>`. `tools/roadmap.py`
reads every id after `closing` as a row landed whole, and `--check` fails a clause that names
anything but a plan row, or that closes a row the same range merges in part. A row is closed only
when no open issue names it, by its title's leading row id, its `**Plan row:**` line or a part
declaration: `python3 -I tools/landing_subjects.py --closing <row>[,<row>...]` answers that before
the subject is written, and `tools/check.sh` holds a `closing` clause in the range it judges on the
same ground. The merge body names, for each row it closes, the tickets whose sitting records
finished it. The clause is only for a row no merge will name: a row the merge itself lands takes the
two forms above. The tracker is read before the merge and never by the derivation, which stays a
function of tags, merge subjects and the plan (ADR-0034).

**Two halves that must land together land as one combined branch**
(`docs/agents/tracker-policy.md` rule 4). Each half commits on its own owner's branch, and neither
is pushed alone when it fails the check without the other: on 2026-10-29 #504's half failed
`.github/steering.py` on its own, because
`AGENTS.md` names the `docs/gaps.md` that only #503 writes, so the halves reached `origin` only
combined (#568). The combined branch is `task/<a>-and-<b>-<slug>`, the form `tools/prune_branches.py`
reads, such as `task/issue-503-and-issue-504-gap-register`: make it from the base and merge each
half into it with `--no-ff`, so every commit that changes a file keeps one owner and A-05 still
reads each commit as single-owner. One pull request carries a `Closes` line per half, and its merge
subject is `Merge tasks <a>, <b>: ...`. A half's acceptance boxes are judged on the combined tree, so
a half red on its own is the expected state, not a defect. Before running `tools/land.sh`, a session
removes its own task worktrees, because the prune below deletes no branch a worktree has checked
out: on 2026-10-29 both halves' branches stayed behind for that reason.

**Merge with `tools/land.sh <pr> --subject "..." --body-file <path>`.** The merge subject is the
input to that derivation and `docs/roadmap.md` is its output, so the merge commit is the one commit
that moves the roadmap — and a merge made through the GitHub API or the web UI is created on the
server, where the hook cannot reach it. The script merges, derives the roadmap and pushes the
refresh as its own commit; it refuses to start without a body, or with an empty one (#552).
`gh pr merge` on its own leaves `main` red on the roadmap check until someone notices.

**It runs from a worktree of its own, which is disposable.** The roadmap is derived from the tree
the merge makes, so the script runs where `HEAD` sits at the base with nothing uncommitted:

```bash
git worktree add --detach ../spa-land origin/main
git worktree remove ../spa-land        # the script does this when the landing succeeds
```

Once the merge, the roadmap refresh and its push have all succeeded, a landing run from a linked
worktree that is detached and clean, untracked files included, removes that worktree as its last
act and names it (#490). A worktree on a branch, or one holding an untracked file such as a body
file, stays, and the script prints the `git worktree remove` line for it; a landing that fails
leaves its worktree for inspection. The repository's own working tree is never removed.

**It merges only a reviewed head.** Before merging, `tools/land.sh` reads the pull request's review
records and refuses unless the latest record naming its current head says `merge`
(`docs/agents/review.md` → "The review record"). It then merges pinned to that head, so a push that
lands while it runs makes GitHub refuse the merge, and it never merges with `--admin`, so the
required CI checks still bind. It ends the merge body with `Reviewed: <head> <record URL>`. The one
escape is `--unreviewed "<reason>"`, for a red `main` that cannot wait or no session free to review:
it merges pinned to the head it saw, ends the body with `Unreviewed: <reason>`, and leaves that
review open until a record names the merged head ("Gates" below). A merge made any other way is not
checked at all, which is why nothing else is a sanctioned merge path.

**The pull request's description closes the tickets it completes.** When a ticket closes, and
the Answer comment it carries first: `docs/agents/tracker-policy.md` → "An issue is held open by
its own scope". The description carries one `Closes #n`
line for each of them and one `Ticket: #n` line for each ticket it only advances. When
`tools/land.sh` merges the pull request into `main`, GitHub closes each ticket a `Closes` line
names; `Ticket:` is not a closing keyword, so its ticket stays open
(https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue).
`gh pr view <pr> --json closingIssuesReferences --jq '.closingIssuesReferences[].number'` prints
the tickets the description will close; read it before landing.
A complete ticket stays open and assigned until then. The lines go in the description, not in the
merge body passed with `--body-file`, and that body puts no closing keyword (close, fix or resolve,
in any form) before a `#n`, because GitHub reads it there too: a keyword in a commit message closes
its issue once the commit is on the default branch, and the merge body becomes the merge commit's
message (https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue).
A keyword in a commit on the branch does the same once that commit reaches `main`, a part-landing
included, so a task commit names its ticket on a `Ticket: #n` line too. A keyword in the merge
body closes its ticket at the merge, whatever the description says: 83f53f0, the merge of #120,
closed #105, which #120's description named on a `Ticket: #105` line and never after a closing
keyword, through a sentence in its body saying a later session would close it.

**It lists the overnight answers that wait on the landing, and does not wait for them** (#531).
After its refusals and before the merge call, `tools/land.sh` runs `tools/overnight_answers.py` over
the `## Questions:` comments on the open `Overnight <date>` issues, and prints one line for each
question that names the pull request's number or a number its description closes, and one for each
questions comment written by an account other than the human's whose text below its heading names
one, which is not read (#1078):

```
land: #<issue> Overnight <date> Q<n> names #<number>, a Confirm covers it: <its first line>
land: #<issue> Overnight <date> Q<n> names #<number>, no Confirm covers it: <its first line>
land: #<issue> Overnight <date>: a questions comment by <login> names #<number> and is not read: <url>
```

"A Confirm covers it" says Adam has answered the question, perhaps no. "No Confirm covers it" says
the answer is open or pre-accepted, so provisional. Neither says what the answer is: read it on the
issue. A comment that is not read is no question and no answer; its URL is there for Adam to look
at. A line is a report, neither an instruction nor an authority. Nothing listed stops the merge,
and a reader that fails prints one line, `land: could not read the Overnight issues' questions`, and
the merge proceeds, the departure from `CODING_STANDARDS.md` -> "A check fails closed" that #531
decided.

**Read them before writing the body.** With `--subject` given, nothing pauses between the list and
the merge call, and the body is fixed by then. So run the reader first, from the repository:
`python3 -I tools/overnight_answers.py --number <pr> --number <each ticket it closes> --lookup`. It
prints the same lines without the `land: ` prefix and writes nothing. What a confirmed answer asks
of this merge, a line in the merge body or a closing comment, the landing session does. A question
no Confirm covers goes to Adam before the merge, who may Confirm it first or land without it.

The body says what was verified and how; write it to a file and pass `--body-file <path>`, so it
rides in the merge commit rather than staying on the pull request. A named pipe or a process
substitution, `--body-file <(...)`, works as well; `-` does not, because the script keeps standard
input for the confirmation it asks when no `--subject` is given. If the row landed without
being finished, add an `Outstanding:` line saying what it still owes, and an
`Outstanding test ids:` line listing the test ids the row names that are not yet proven.
Both lines are required. Write `Outstanding test ids: none` when none remain. When a
`Closes #n` line names a change request whose decision says `ADR: no`, the body states the why and
cites the decision comment's URL (`docs/agents/tracker-policy.md` → "Landing"); `tools/land.sh`
refuses a body that lacks the URL, naming the request and the URL to cite (#530), and the why
stays the reviewer's to judge. The claim branch is deleted when the row has landed, not when a
pull request merges.

In a run-branch landing, each ticket's task merge on the run branch is that ticket's merge body. A
box that asks for something in the merge body is met there, and the landing body cites those merges
by sha rather than copying them. The morning drafts that landing body at
`.scratch/overnight/log/morning-<date>/merge-body.md`: start from it, and add the commits since
the head it names and the review record's carried findings as `Outstanding:` lines.

**A task merge's message is changed by rebuilding the run branch.** A fix to what a ticket built
goes on top as a commit of its own, but git changes a message only by rewriting its commit and every
one after it. Rewrite every commit after the run's base with `git commit-tree`, parents first: each
keeps its tree and its author and committer, dates included; each parent inside the range becomes
its rewritten form, the second parents included; and only the messages being edited change.
Rewriting the first-parent line alone leaves the old graph, and every subject `tools/roadmap.py`
reads in it, reachable through the second parents (#287). Before committing anything on top,
confirm that the rebuilt tip's tree equals the old tip's, so every build and test result of the old
head holds for the rebuilt one, and that `git merge-base --is-ancestor` fails for each commit the
rebuild replaced. A reworded subject leaves the generated blocks of every commit from it to the tip
derived from the old subject: reset the branch to the rebuilt tip, run `tools/roadmap.py`, commit
what it writes, and leave the commits between with their old blocks. A rebuild is
foreground-session work, because the push rewrites a branch that a pull request and its review
records name. Push with `git push --force-with-lease=<branch>:<origin's old tip>` and the pre-push
hook running, then update the pull request's description to the new shas.

**A rebuilt overnight branch carries its run's record with it.** The Overnight issue cites the old
merge shas, and every lane worktree's tip falls out of the branch's ancestry, which stops the
morning's Verify step 3; on 2026-10-22 neither was followed up and the map was rebuilt by hand
(#318). So the rebuilding session runs, from the repository, `python3 -I tools/remap_rebuild.py
--old <old tip> --new <new tip> --issue <Overnight issue> --worktree-root <the run's worktree root>
--session "<this session, and why it rebuilt>"`. It maps every replaced commit to the rebuilt one
with its tree, the commits reached through second parents included, and refuses when one has no
such partner; it prints the map, the issue body rewritten to the new shas with a line naming the
rebuild, and the lane worktrees it would move, and writes nothing. Read that, then run it again with
`--apply`: it moves each clean lane worktree under the root to its rebuilt tip, names each dirty one
and leaves it to its owner, writes the body, and comments the map on the issue.

**`tools/land.sh` deletes a finished branch**, after a merge into `main`, by running
`tools/prune_branches.py --delete` (#71), and when that deletes anything, land.sh's last line names
the file holding the commands that recreate each deleted branch at its old tip:
`pruned-branches/<UTC date>-<12-hex HEAD sha>.txt` in the repository's common git directory,
`git rev-parse --git-common-dir`, which outlives the worktree a landing ran in; a cleanup that
cannot write that file stops deleting, and the last line says it stopped (#115). A command
recreates its branch while the repository still has the commit it names: a tip `main` does not
reach, one whose work landed only as patch-equivalents, has no other copy once git's garbage
collection prunes it. A `task/*` branch goes, locally and on `origin`, once every id its name carries
reads as landed in `tools/roadmap.py --json`, as a merge subject of the first form above makes it,
and a split no merge subject names reads as its row; a name whose ids are no plan row, split or
ticket, left from the archived tracker, claims nothing and is held to the rest of this paragraph
alone; an `overnight/*` branch goes once its pull request has merged. Either goes only when its
current tip's work is on `main`, as an ancestor or as patch-equivalent commits with no merge
carrying changes of its own, and no worktree has it checked out or is rebasing it, and a push to it
on `origin` since it was checked keeps it there. Everything else stays: a `--delete` run counts
what it keeps under each reason, and `--verbose` or a dry run lists each with its reason (#524).
A part-landed row keeps its branch. For a plan row no issue carries, that branch is the claim,
which is how the next session knows the row is taken; how the rest of a part-landed ticket is
freed: `docs/agents/tracker-policy.md` → "Lifecycle: not labels". Run without `--delete` from a
checkout at `origin/main`, the script says what it would do, deletes nothing and writes no file;
with it, it clears what an earlier landing left, by the same rule, and when it deletes anything its
own last line names that file.

**Before that cleanup, `tools/land.sh` runs `tools/sweep_worktrees.py --apply --strip-idle --end-orphans`** (#1503, #1504), which
removes each linked worktree whose work is on `origin/main`, never with `--force` and never deleting
its branch, and keeps one that is locked, holds `main`, is the one it runs in, has a change or an
untracked file, has a commit with no equivalent on `origin/main` or a detached tip that is not its
ancestor, holds an ignored file no build rebuilds, has a process running in it, sits under the `overnight-<date>` directory of a night whose
`Overnight <date>` issue does not read closed, or sits on `origin/main`'s first-parent line with
something in it changed in the last 72 hours. After the removals it runs two rules: it deletes the
ignored `.terraform`, `bin` and `obj` directories of each worktree it keeps, other than the one
holding `main`, in which nothing else has changed for 72 hours and no process runs, and it sends
SIGTERM to each Terraform provider whose parent is pid 1 and whose working directory is gone. A
sweep that fails is said in one line and fails nothing, and run with no flag it lists every
worktree with its verdict, reason and size.

A task is **done** as `GLOSSARY.md` → "Done" defines it.

## Preparing the overnight launch

The session that will launch the overnight run prepares it, and launches `.claude/workflows/overnight.js` with the Workflow tool by `scriptPath`, so the landed file runs. The previous run's pull request has landed and its after pass, the third of the morning's launches below, has finished first, never beside the new run: it unassigns the partial tickets and removes the worktrees that the next collect would otherwise read as claims.

`tools/overnight_preflight.sh --fixture <path> <date>` judges each launch precondition and prints the launch arguments; its header says what each line checks, and `<date>` is the morning the run ends. Set `standingAnswer` to the grant the human gave for this launch, which is off unless given (ADR-0021 decision 3). The printed `skip` already holds the candidates of the demoted, shape, adr, decision, frozen and moves lines. Name with `--skip`, and run again, each other ticket a lane cannot finish, so the arguments and the fixture both carry it. A ticket the claims line lists as held is read as claimed, so no lane takes it; one with an open box a lane can build is freed by the rename that line prints, once its remaining local and remote claims are checked, since the rename frees no same-id branch origin still holds; the rest stay held.

`node .claude/workflows/overnight_tests.mjs --forecast <path>` is the forecast run: it runs the script on that fixture with every agent mocked and no synthetic scenario, and its last line, starting `overnight_tests: forecast: pass:`, is read before the launch. The lines above it name each path wait, and each ticket that two or more others wait behind, which is the one to consider naming with `--skip`; they never change the verdict. It is the overnight script's tracked test companion, so a fresh clone or a worktree runs it as the main checkout does. The git-ignored `overnight_harness.mjs` it replaces is retired: a copy still in a checkout is deleted, never run. A landing on `main` or a tracker edit moves the forecast, so after either, run preflight and the forecast run again, last before the launch.

## The morning's launches

An overnight run lands through the morning workflow, `.claude/workflows/morning.js` (#78), which a
session launches with the Workflow tool by `scriptPath`, so the landed file runs and not a session's
snapshot of it. It has four launches, below in the order a session meets them. Each line is
complete: copy it and change the night's date. `repo` is the main checkout. `wt` is the worktree
root the overnight run used, the one its own launch was given, outside the repository:
`<wt>/overnight` is the integration worktree and `<wt>/<owner>-<task id>` each ticket's. The
Overnight issue's number, as `"issue": <n>`, may stand for `date`.

The morning pass, the morning after the run: it replays the night's pending tracker writes,
verifies and pushes the integration branch, opens its one pull request and posts the hand-over.
It applies no answer and files no follow-up: the after pass applies the confirmed answers, and the
follow-ups pass files the review records' follow-ups. A re-run, once whatever stopped Verify is
fixed, takes the same line.

```js
Workflow({ scriptPath: "/Users/adammedford/Projects/spa-platform/.claude/workflows/morning.js", args: { "repo": "/Users/adammedford/Projects/spa-platform", "date": "2026-10-29", "wt": "/Users/adammedford/.worktrees/overnight-2026-10-29", "after": false } })
```

The draft check, before a Confirm comment is posted: `confirmFile` is the draft's absolute path.
The run sorts the questions the way the after pass would, prints the result and writes nothing.
It reads no worktree, so `wt` may be left out, and `after` is refused beside it.

```js
Workflow({ scriptPath: "/Users/adammedford/Projects/spa-platform/.claude/workflows/morning.js", args: { "repo": "/Users/adammedford/Projects/spa-platform", "date": "2026-10-29", "wt": "/Users/adammedford/.worktrees/overnight-2026-10-29", "confirmFile": "/Users/adammedford/Projects/spa-platform/.scratch/overnight/log/confirm-2026-10-29.md" } })
```

The follow-ups pass, when the review records' follow-ups should be filed: it reads the pull
requests into `main` from the last checkpoint, files each follow-up no issue holds, and posts
`## Follow-ups <date>` on the Overnight issue with the open Apply tickets of every night. When
coverage is incomplete the checkpoint stays, so the next pass reads the same span again. It reads
no worktree, so `wt` may be left out, and `after` and `confirmFile` are refused beside it.

```js
Workflow({ scriptPath: "/Users/adammedford/Projects/spa-platform/.claude/workflows/morning.js", args: { "repo": "/Users/adammedford/Projects/spa-platform", "date": "2026-10-29", "followups": true } })
```

The after pass, once `tools/land.sh` has merged the pull request: it refuses until `origin/main`
contains the integration tip identified from the merged landing pull request, then closes the
landed tickets, unassigns, removes the worktrees whose tips are on `origin/main`, the integration
worktree last, and prunes. Then it runs `tools/scratch_sweep.py --apply` in the main checkout,
which deletes the caches under `.scratch/overnight/log/`, packs the cold nights there into its
`archive/` and deletes stale directories under `.scratch/` (#943), and its `## After <date>`
comment records the sweep's last line; a sweep that exits non-zero is reported there and fails
nothing else. The first `--apply` on the main checkout is a human's, after reading the dry
listing `tools/scratch_sweep.py` prints with no argument.

The after pass also applies every confirmed answer. It closes the
Overnight issue once every question on it is settled: answered no, applied, or held by a ticket
its `## After <date>` comment names. A commit answer counts as applied only once its commit is on
`origin/main`; an unlanded commit answer keeps the issue open and is not settled merely by naming
its source ticket. Any unsettled question or refusal in that pass keeps the issue open, and that
comment lists what is left. Relaunch the after pass after a later Confirm or landing.

When the after pass refuses because the landed head is not the one the morning verified, judge
the commits between them by hand. When the verified head is an ancestor of the landed head, every
commit between them is a review repair, the landed head's review record says merge and names the
range from the verified head, and CI on the landed head is green, a foreground session may, on
Adam's word, set `result.head` in `.scratch/overnight/log/morning-<date>/verify.json` to the
landed head, keep the original beside it as `verify.json.before-head-edit`, and relaunch the after
pass. Any other difference stays refused until Adam decides it.

```js
Workflow({ scriptPath: "/Users/adammedford/Projects/spa-platform/.claude/workflows/morning.js", args: { "repo": "/Users/adammedford/Projects/spa-platform", "date": "2026-10-29", "wt": "/Users/adammedford/.worktrees/overnight-2026-10-29", "after": true } })
```

The script's `badArguments` is the arguments' checker, and `morning_tests.mjs` beside it holds these
four lines to it: a line here missing an argument the checker requires, or carrying one it does
not take, fails that test. The `morning` skill under `~/.claude/skills/synced` is a different,
unrelated skill of the same name, a personal morning brief; a search for this workflow's launch
stops here.

## Review

Who may review a pull request into `main`, what each axis is held to, when a finding holds a merge
and the review record a review leaves: `docs/agents/review.md`.

`tools/land.sh` refuses a head no record clears ("Land it" above). The check sits in the merge
script rather than in branch protection because this repository has one GitHub account, which can
neither approve its own pull request nor be held to a required review without `--admin`, and
`--admin` would skip the required CI checks too. ADR-0022 records that choice and when it reopens.

Only one kind of change reaches `main` without a pull request: a generated roadmap refresh, the one
`tools/land.sh` pushes after a merge or the one made after a gate tag. Everything else arrives
through a pull request whose head a review record names. This is a rule in prose, not a check, until
the first time it is broken.

### Launching the review

`.claude/workflows/review-queue.js` reviews the open pull requests, or the ones `prs` names. Launch
it with the Workflow tool by `scriptPath` and an `args` object `{ repo, date, wt }`; the script's
header holds the full line and is its one source. The slash command's own text says
`Workflow({ name: "review-queue" })` and a bare `/review-queue 325` passes a string, so both halt as
a bad launch: copy the header's line instead. What to do with its findings is in
`docs/agents/review.md` -> "Repairing findings".

### Reading the records

To ask whether a pull request `<n>` is cleared, ask the record reader by its number. It gives the
verdict `tools/land.sh` would act on, from the repository the working directory is in:

```bash
python3 -I tools/review_record.py --pr <n>                       # its current head
python3 -I tools/review_record.py --pr <n> --head <40-hex head>  # a head you name, such as a merged head
```

It looks up the head itself unless `--head` names one, and lists the pull request's comments and
reviews with gh, every page. It prints the URL of the record that clears the head and exits 0;
otherwise it says on standard error why not, the latest record naming the head saying `hold` or no
record naming it, and exits 1. A wrong argument, a gh call that fails or a listing it cannot read
exits 2. `tools/land.sh` runs the `--head` form with the head it pins the merge to.

A caller already holding the two listings, each as `gh api --paginate --slurp` gives it, hands
them over on standard input instead, with the head as the one argument:

```bash
python3 -I tools/review_record.py <40-hex head> < listings.json   # {"comments": <pages>, "reviews": <pages>}
```

Both forms give the same answer for the same pull request. A number where the head belongs, or a
head after `--pr`, is refused with both forms named.

## Drafting a Confirm comment

Who may post a `Confirm` comment on an `Overnight <date>` issue: `docs/agents/tracker-policy.md` →
"A body is rewritten only to carry confirmed decisions". A session that drafts one for Adam writes the draft
to a file and runs the morning's own parser over it and the issue's comments before handing it over
or posting it, and posts it only when the check exits 0 or Adam accepts what it reports:

```bash
gh issue view <n> --json comments > .scratch/overnight/log/confirm-<date>-comments.json
node .claude/workflows/confirm_draft.mjs .scratch/overnight/log/confirm-<date>.md .scratch/overnight/log/confirm-<date>-comments.json
```

It prints the questions the draft covers, those it overrides, those answered no and those left
open, then one verdict line. It exits 0 when every question is confirmed and none is answered no by
an override, 1 when a question is left open, an override opens "no", the draft names a number no
questions comment yields, does not begin `Confirm`, or a `## Questions:` comment could not be
read, and 2 when it cannot judge, such as on an issue that already has a `Confirm` comment. `--json` prints the sort as JSON. It reads the parser
out of `.claude/workflows/morning.js`, so it runs the code the morning runs, and needs no agent.
The morning workflow's `confirmFile` argument is the full check, with an agent reading the issue;
its verdict fails only on a number no questions comment yields.

The rules it holds, which the morning applies:

- The first sentence sets the range: the questions named on the draft's first line, up to its
  first full stop (`Confirm Q1 to Q57.`, `Q1-Q3`, `Q58`), are the ones it confirms; a question named
  after that stop is not, and a bare `Confirm` confirms only its own override lines.
- An override is a line `Q<n>: <answer>`; the last one for a question wins, and it confirms that
  question even when the first sentence does not name it.
- An override opening "no" applies nothing: the question is recorded as answered no, and nothing is
  done for it. One opening "open" leaves it open.

## Gates

A gate closes when its exit test in `docs/plan/01-plan.md`, or for a gate defined after the export
in `contracts/gates.md`, passes and no review of a change it covers is open. A gate tag covers every
merge since the previous gate tag, and it is permanent: what its commit says stays said there
however soon `main` corrects it. So it waits while any merge in its range has an open review:

- a review still running, or one whose latest record says `hold`;
- commits pushed after the last reviewed head;
- a merge made with `--unreviewed`, or before the check existed, that no record clears yet;
- a re-review of a merged pull request still running.

A review stays open until a record naming the head says `merge` and the findings it raised have
landed, fixed or carried as `Outstanding:` lines. For a merged pull request that is a record naming
its **merged head**, the merge commit's second parent, posted on the merged pull request, with its
findings landing in a follow-up pull request; that clears the review debt the merge left. Then, once
the exit test's CI run on the commit to be tagged has passed, tag it:

```bash
git tag -a <name> -m "<gate>: <exit test>, proved by <CI run URL>"
```

To see what the range holds, list its merges, each with both parents and the trailer
`tools/land.sh` wrote:

```bash
git fetch origin --tags
git log --first-parent --merges --format='%h %s%n  parents: %P%n%(trailers:key=Reviewed,key=Unreviewed)' <previous gate tag>..origin/main
```

A `Reviewed:` line names the record the merge was checked against. An `Unreviewed:` line, or no
line at all, is a merge to check by hand: its pull request must carry a record naming the merged
head with `merge`. Before the check landed, a review naming the merged head in full counts in
whatever shape it was written, as #41 to #43 do; after, only the record line does. To ask the record
reader about a merged pull request `<n>`, name its merged head ("Reading the records" above):

```bash
python3 -I tools/review_record.py --pr <n> --head <merged head>
```

Whether a review is still running is in no record: the tagger checks that none they or anyone else
dispatched is. That is why this rule is prose and a command rather than a hook or a tag script.

The tag is the record. There is no separate checklist. The name each gate's tag takes is in the
ladder table in `docs/roadmap.md`, which is where `tools/roadmap.py` reads it to tell a closed gate
from an open one.
