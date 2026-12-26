export const meta = {
  name: 'overnight',
  description: 'Collect open tickets from GitHub Issues, implement agent-ready ones in owner lanes onto overnight/<date>, grill human ones on paper, report as an Overnight <date> issue',
  whenToUse: 'Unattended overnight run over the open rows of docs/plan/03-workstreams-and-tasks.md',
  phases: [
    { title: 'Collect', detail: 'open issues labelled ready-for-agent / ready-for-human become tonight\'s tickets; plan rows with no issue yet get one' },
    { title: 'Route', detail: 'needs-triage tickets the human\'s account opened, routed with ask-matt; routing is a comment and a label swap' },
    { title: 'Implement', detail: 'one lane per owner, one worktree per ticket, so a lane implements its next ticket while its last is in review or integrating (#136); a ticket whose Touches paths overlap an earlier ticket\'s of the night waits to start until that one settles, or until its implement\'s committed diff, fork to head, names files none of which overlaps the waiter\'s Touches paths, which releases that edge alone (#1385), and one with no readable path waits on every ticket ahead of it in its lane\'s downstream-first order, then by n (#665; #706 Q1 (b)); every fork takes the run branch\'s last verified tip, or the run base before any gate has passed (#665); implement skill text with tdd, one check; the issue is claimed, commented and ticked, and stays open until the landing closes it (#100); first a resume probe asks whether the ticket\'s branch is already on the run branch, and one that is skips implement and review for the gate alone, which passes on the record or runs once (#712); then a live read of the issue\'s labels, so a ticket relabelled since collect, ready-for-human above all, is not built again on a resume\'s cached snapshot (#721); a lane whose implement check\'s last line is "check: fail:" and whose own change request blocks it is held on that request, with no review or integrate, and the tickets it blocks skip at once (#1470)' },
    { title: 'Review', detail: 'code-review against the fork point, reusing the implement gate; findings as a comment' },
    { title: 'Integrate', detail: 'serialized merge into overnight/<date>, integration gate with smoke; the merge body cites #<n>; a complete lane\'s subject is asked of tools/landing_subjects.py, so a row with an open part ticket merges in part and a row\'s last open part names it (#388, #457); tickets whose branches changed the same file integrate in order (#279); a conflict sends the ticket back to its lane, which back-merges the run branch, resolves, re-runs the check and passes a second review, and integrate retries once (#136, #279); a gate red only on test projects the change cannot reach re-runs them once, alone, then the rest of the check, and keeps the merge when both pass (#375), read from the pass recorded for each project on the head the gate ran, not from the ok the re-run agent answers, resetting the run branch when it keeps none (#397)' },
    { title: 'Grill', detail: 'grilling + domain-modeling on paper, record and questions as comments on the issue; a change request gets a draft decision and no questions (#436)' },
    { title: 'Closing check', detail: 'once every lane has settled, one tools/check.sh --full on the run branch\'s tip judged against the run base, since each integrate judged its merge alone against its first parent (#629); red is reported, and every merge stays' },
    { title: 'Report', detail: 'one issue, Overnight <date>: the report, then the questions Q1..Qn' },
  ],
}

// ---------------------------------------------------------------- args and paths
// Launch (Workflow tool). Pass scriptPath, so the file as edited runs and not a session's snapshot. A sample, with
// one machine's paths; put your own checkout, worktree root and skills directory in their places:
//   scriptPath: /Users/adammedford/Projects/spa-platform/.claude/workflows/overnight.js
//   args: { "repo": "/Users/adammedford/Projects/spa-platform", "date": "2026-10-19",
//           "wt": "/Users/adammedford/.worktrees/overnight-2026-10-19", "standingAnswer": true, "maxParallel": 3 }
// Arguments (#106). Every required one is required because the script can derive none of them: an argless
// `new Date()` throws in a Workflow script, and it has no environment or filesystem access. A resume
// (resumeFromRunId) passes no arguments on its own: pass the original ones again.
//   repo            required  the main checkout, an absolute path. Collect refuses to start unless it sits at
//                             origin/main with no tracked change.
//   date            required  YYYY-MM-DD, the morning the run ends: an evening launch on the 18th uses
//                             2026-10-19. Names overnight/<date> and the "Overnight <date>" issue.
//   wt              required  the worktree root, an absolute path outside repo (and outside iCloud Drive):
//                             <wt>/overnight is the integration worktree, <wt>/<owner>-<task id> each
//                             ticket's (#136).
//   standingAnswer  required  a boolean. true grants Adam's standing answer for this run (ADR-0021 decision 3:
//                             per launch, default off). The string "true" is refused, not read as false.
//   base            optional  the full 40-hex sha of origin/main; absent, collect takes the main checkout's
//                             HEAD and checks it against origin.
//   skills          optional  the skills directory, an absolute path holding <name>/SKILL.md for each skill a
//                             prompt names (implement, ask-matt, grill-with-docs, and the fallbacks of the Skill
//                             tool); default SKILLS_DEFAULT below, one machine's ~/.agents/skills (#501).
//   maxParallel     optional  positive integer, default 3.      maxFailures  optional  positive integer, default 4.
//   only            optional  array of task ids to run.         skip         optional  array of task ids to
//                             leave out of this run.
// Shell (#129): every agent's Bash must run /bin/bash. settings.json sets CLAUDE_CODE_SHELL=/bin/bash, but only a
// Claude Code process started after that setting merged honours it; collect reports the shell, and the run halts
// before Route, with no lane started, when it is not bash. Restart Claude Code before a launch if in doubt.
const A = args || {}
// The skills argument's documented default (#501): the one home path the script reads, and only when a launch
// passes no skills directory of its own.
const SKILLS_DEFAULT = '/Users/adammedford/.agents/skills'
const badArguments = (a) => {
  const bad = []
  const abs = (p) => typeof p === 'string' && p.startsWith('/') && p.length > 1
  const ids = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0)
  const count = (v) => Number.isInteger(v) && v > 0
  if (!abs(a.repo)) bad.push('repo: the main checkout as an absolute path, e.g. /path/to/spa-platform')
  if (typeof a.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) bad.push('date: YYYY-MM-DD, the morning the run ends (an evening launch on the 18th uses 2026-10-19)')
  if (!abs(a.wt)) bad.push('wt: the worktree root as an absolute path outside repo, e.g. <home>/.worktrees/overnight-<date>')
  else if (abs(a.repo) && (a.wt === a.repo || a.wt.startsWith(a.repo.replace(/\/+$/, '') + '/'))) bad.push('wt: must lie outside repo; the house rules forbid a worktree under the repository')
  if (typeof a.standingAnswer !== 'boolean') bad.push('standingAnswer: true or false, a boolean (the string "true" is refused); it grants the standing answer for this run (ADR-0021 decision 3)')
  if (a.base !== undefined && !/^[0-9a-f]{40}$/.test(String(a.base))) bad.push('base: when given, the full 40-hex sha of origin/main')
  if (a.skills !== undefined && !abs(a.skills)) bad.push('skills: when given, the skills directory as an absolute path, the one holding <name>/SKILL.md')
  if (a.maxParallel !== undefined && !count(a.maxParallel)) bad.push('maxParallel: a positive integer (default 3)')
  if (a.maxFailures !== undefined && !count(a.maxFailures)) bad.push('maxFailures: a positive integer (default 4)')
  if (a.only !== undefined && a.only !== null && !ids(a.only)) bad.push('only: an array of task ids, e.g. ["2.1b", "issue-96"]')
  if (a.skip !== undefined && !ids(a.skip)) bad.push('skip: an array of task ids to leave out')
  return bad
}
const BAD_LAUNCH = badArguments(A)
if (BAD_LAUNCH.length) {
  // Stops here, before Collect: no agent is started, nothing is read or written (#106).
  return { halted: 'bad launch; no agent started. Fix each argument and relaunch with all of them:\n- ' + BAD_LAUNCH.join('\n- ') }
}
const REPO = A.repo
let BASE = A.base || ''          // '' = the collect step takes the main checkout's HEAD, which must be origin's main
const DATE = A.date
const WTROOT = A.wt
const MAX_PAR = A.maxParallel || 3
const MAX_FAIL = A.maxFailures || 4
const ONLY = A.only || null          // task ids to implement/grill; null = all (applied after collect)
// Task ids left out of this run. No id is left out of every run: the workflow files are tracked (ADR-0026), so a
// lane can write them, and #137 dropped the foreground-only list and the `**Session:** foreground` rule with it.
const SKIP = new Set(A.skip || [])
// The standing answer is granted per launch (#78 grill, Q5/Q12), default off. Granted, grills and lanes take each
// recommendation as decided and write pre-accepted answers; not granted, answers stay open and human-owned
// decisions stop the lane. A pre-accepted answer is provisional until Adam confirms it on the Overnight issue.
const STANDING = A.standingAnswer === true
const STANDING_LINE = STANDING ? 'granted for this run (' + DATE + ')' : 'not granted; nothing is pre-accepted'
// A pre-accepted question is one table row (#965): with the standing answer granted, the grill's "## Questions for
// Adam" comment and the report's per-ticket questions comments put the questions it covers in one table under this
// heading, with this answer line above the table, and keep the full form for the questions it does not cover. The
// morning's question reader (morning.js, "the questions, read here") reads a row as a question; morning_tests.mjs
// builds its fixture from these three lines and the report's row example.
const PRE_HEADING = '### Pre-accepted'
const PRE_LINE = 'Answer for every row: yes, pre-accepted under the standing answer granted ' + DATE
const PRE_COLUMNS = '| Q | Ticket | Question | Recommended |'

const OVR = `${REPO}/.scratch/overnight`
const LOG = `${OVR}/log`                 // git-ignored (.scratch/*/log/)
const RESEARCH = `${LOG}/research`    // under log/, which git ignores; the archive's research/ is not
const PENDING = `${LOG}/pending-${DATE}.jsonl`
const PARENT_ISSUE = 51                  // "Plan rows and integrator tickets open at the switch to Issues": new plan-row tickets are its sub-issues
const INT_BRANCH = `overnight/${DATE}`
const INT_WT = `${WTROOT}/overnight`
// One worktree per ticket (#136), named for its owner and task id: a lane implements its next ticket in a fresh
// worktree while its last one is still in review or integrating there. With one per owner, 2026-10-19's
// integrator lane ran its 12 tickets strictly serial: 341 minutes implementing, 179 in review, 96 integrating.
const WT = (t) => `${WTROOT}/${t.owner}-${t.id}`
const PORT = (n) => 5100 + 10 * n
// The closing check's port (#629): PORT(0), which no lane has, since tools/overnight_collect.py numbers tickets from 1.
const CLOSING_PORT = PORT(0)
const CLOSING_LOG = `${LOG}/closing-check.txt`
const TRAILER = 'Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>'
const SKILLS = (A.skills || SKILLS_DEFAULT).replace(/\/+$/, '')   // no trailing slash, so ${SKILLS}/<name> is one path
// A workflow agent has no Agent tool (#1475), so a skill whose steps hand work to a background agent or a sub-agent
// is called with the override that keeps that step in the agent's own session. code-review's override is the review
// prompt's own, since it says how the two axes stay separate. tdd is here for the skill it hands on to: when an
// interface's shape is in question it calls codebase-design, whose design-it-twice step spawns parallel sub-agents.
const SKILLS_WITH_AGENTS = new Set(['research', 'grilling', 'tdd'])
const NO_AGENT_TOOL = 'you have no Agent tool, so do yourself, in this session, every step the skill hands to a background agent or a sub-agent'
const skill = (name) => `call the Skill tool with "${name}" (if the Skill tool is unavailable or refuses, read ${SKILLS}/${name}/SKILL.md and follow it${SKILLS_WITH_AGENTS.has(name) ? `; ${NO_AGENT_TOOL}` : ''})`

// ---------------------------------------------------------------- shared rules
const HOUSE = `House rules (unattended; nobody will answer questions tonight):
- The main checkout ${REPO} is Adam's. Never commit, checkout, switch, stash, reset or build there. The only files you may write there are under ${LOG}/ and ${RESEARCH}/.
- Every file you write outside your worktree goes under ${LOG}/ (${RESEARCH}/ for research): a listing, a snapshot, a script, a body file, a draft. A file these instructions do not name by path begins with your task id (collect's with \`collect-\`, the report's with \`report-\`), so no two agents write the same file. The session scratchpad your system prompt names is off limits: every agent of the run is handed the launching session's, and on 2026-10-20 the collect agent's listings overwrote the pre-launch audit's snapshot of the same name there (#202).
- The tracker is GitHub Issues: read with \`gh issue view\`, write with \`gh issue comment\` / \`gh issue edit\`, and \`gh issue create\` only for a change request, after the search your prompt's change-request route names; never write a ticket file, the directories under .scratch/<slug>/issues/ are an archive. Run every \`gh\` command with \`cd ${REPO} &&\` in front so it resolves this repository. A multi-line comment body goes through stdin: \`gh issue comment <n> --body-file - <<'EOF' ... EOF\`.
- If \`gh\` fails because GitHub is unreachable, append the comment or label change you meant to make as one JSON line to ${PENDING} ({"issue": <n>, "action": "comment"|"edit"|"close", "body": "<the comment text, or the gh issue edit flags>"}; a change request you could not file is a "create" line, in the shape your prompt's change-request route gives) and continue; the morning session replays it.
- Never write a comment that begins "Confirm" or "Decision:" on any issue: a confirmation, and a change request's decision, are the human's act (docs/agents/tracker-policy.md). A draft decision opens with its heading, never with "Decision:" (#436).
- An ADR you write is a draft: put it under ${LOG}/, name its path in your "## Answer" or "## Review" comment, and leave it uncommitted, because a scripted session drafts an ADR and never commits one (ADR-0021 decision 4). Title it \`ADR draft: <title>\`, cite it by that title, and leave its number to the session that commits it, which takes the next free one then (docs/adr/README.md).
- Begin every Bash command that touches your worktree with \`cd <worktree> &&\`, and use \`git -C <path>\` for every git command. To delete a file under tests/, run \`cd <worktree> && git rm tests/<path>\` as ONE Bash call: the shell's directory resets after every call, so a \`git rm\` in a call of its own runs in Adam's main checkout. A bare \`git commit\` lands on Adam's branch.
- To change an existing file with Edit or Write, open it with the Read tool first in this session, not with \`cat\`, \`head\` or \`sed -n\`: for a file you will change, this rule overrides the auto-mode advice to read with Bash. Open it with Read again after anything else wrote it (a script, the check, a merge, \`git\`). Otherwise make the change with a short script written to a file under ${LOG}/ and run by its path. Edit and Write refuse a file not read since its last write: 16 calls went to that refusal on 2026-10-18 and 16 over the four launches from 2026-10-19 to 2026-10-21 (#109).
- Worktrees live under ${WTROOT}, outside iCloud Drive. Never create one under the repo.
- AGENTS.md's rules hold: owner paths only (OWNERSHIP.md); an integrator need is a change request, an issue labelled change-request (#408), never an edit and never a file; never log a secret, token, cookie, code or state value.
- Read contracts/pipeline.md before touching the composed gateway. Its stage order changed at G1b (ADR-0018: UsePlatformTelemetry first); outside that table a stage is named by its entry point, never numbered (CODING_STANDARDS.md).
- Never run \`dotnet build-server shutdown\`, \`dotnet nuget locals --clear\`, or anything that deletes outside your worktree.
- A probe that needs its own \`HOME\`, \`NUGET_PACKAGES\` or \`TF_PLUGIN_CACHE_DIR\` (a clean NuGet home, a Terraform provider download) points it at a directory of its own under \`$TMPDIR\`, made with \`mktemp -d\` and removed before you return (the one deletion outside your worktree the rule above allows), never under ${LOG}/: tools/scratch_sweep.py's rule 1 deletes every entry there holding a .terraform/, .nuget/, .local/, bin/ or obj/ directory, and on 2026-11-04 five such directories were 1.64 GB of the log's 1.78 GB (#943). That directory is the one place outside your worktree and ${LOG}/ you may write; the session scratchpad stays off limits, as above.
- Docker Desktop installs \`docker\` in \`~/.docker/bin\`, which your non-login Bash PATH leaves out: begin every Bash call that runs docker with \`export PATH="$HOME/.docker/bin:$PATH" &&\`, since the shell's state resets after every call, and call docker absent only when neither \`command -v docker\` nor \`~/.docker/bin/docker\` finds it, as tools/image-check.sh looks. On 2026-11-02 the lanes for #731 and #732 were skipped for a docker that was installed there (#742).
- If you start a process by hand (a gateway, the mock API), bind only the port you are given (ASPNETCORE_HTTP_PORTS), and kill it before you return.
- Commit messages end with the attribution line "${TRAILER}" (or the one this session's own attribution reminder names, if it differs). Never push.`

// The check is tools/check.sh, run as written (#68): the same file the pre-push hook runs, so a lane
// never repairs a pasted command again. --base is what the check is judged against: a lane's fork point; at
// integrate, the merge's first parent <old>, so each merge's check judges that merge alone (#629); and the run base
// once, for the closing check after every lane has settled. --port is the lane's own, for the smoke test. Its last line is its verdict. skipTests is the re-run's after a local check red on
// test projects the ticket cannot reach (#375): those projects have just passed alone, and the rest of the check,
// which stopped at the suite, still has to run.
// A full check runs longer than the Bash tool's 600 s limit (#1469: 1064 s on 2026-11-22), so it starts detached, with
// its pid beside its log, and the agent waits in Bash calls each bounded under that limit until the log's last line is
// a verdict or the check's process is gone. The rm runs on its own, before the start: chained with && it would go to the
// background with the check and could delete the pid file the start has just written. The braces background the nohup
// alone: `cd && nohup ... &` backgrounds the whole list, whose subshell holds the call's output open until the check ends.
// A job a non-interactive bash backgrounds starts with SIGINT ignored, every child inherits that, and no trap in such a
// shell can undo it, so a companion that interrupts its own child goes red under the launch (#1532: deploy_tests.py's
// interrupt test, 130 != 1). So python3 sets SIGINT to its default and execs the check's bash, which keeps the pid
// that $! names. Bash's manual, Signals (https://www.gnu.org/software/bash/manual/html_node/Signals.html): with job
// control off, asynchronous commands ignore SIGINT; and the trap builtin: signals ignored upon entry to a
// non-interactive shell cannot be trapped or reset.
const GATE = ({ dir, log, kind, fork, port, skipTests }) => `THE CHECK (${kind}). It runs longer than one Bash call may (600 s), so start it detached and wait for its verdict, output to ${log}. Three Bash calls, each exactly as written:
  1. rm -f ${log} ${log}.pid
  2. cd ${dir} && { nohup python3 -I -c "import os, signal, sys; signal.signal(signal.SIGINT, signal.SIG_DFL); os.execvp(sys.argv[1], sys.argv[1:])" bash -c '{ echo "HEAD=$(git -C ${dir} rev-parse HEAD)"; tools/check.sh --full --base ${fork} --port ${port}${skipTests ? ' --skip-tests' : ''}; } > ${log} 2>&1' < /dev/null > /dev/null 2>&1 & echo $! > ${log}.pid; }
  3. The wait, with a 600000 ms timeout; it returns within 560 s:
  P=$(cat ${log}.pid); for i in $(seq 54); do case "$(tail -n 1 ${log} 2>/dev/null)" in "check: pass:"*|"check: fail:"*) break;; esac; kill -0 $P 2>/dev/null || break; sleep 10; done; tail -25 ${log}
Repeat call 3 until the last line of ${log} starts "check: pass:" or "check: fail:", however many times that takes: a full check runs twenty minutes and more. Never return while the check is running and its log has no verdict line: an answer given before the verdict is no gate, and where the script judges a gate from its last line (integrate, the re-run, the gate alone and the closing check) it keeps nothing on one with no verdict (#1469). When call 3 returns, the last line is no verdict, and \`kill -0 $(cat ${log}.pid)\` fails, the check stopped without one: the check failed to run. Green means the last line of ${log} starts "check: pass:", and only that line judges it. Run the commands exactly as written; if the check itself fails to run, report that, do not repair it. This is the only full build-and-suite run: do not run \`dotnet build\` or the full suite any other way. Per-project runs (\`dotnet test --project tests/<X>.Tests\`) are fine while working. To learn what the check does, read its header only, \`sed -n 1,60p tools/check.sh\`, not the whole file.`

// How a lane ticks or unticks acceptance boxes: the body is the spec and must otherwise stay byte-identical.
const TICK = (t, verb) => `To ${verb} acceptance boxes, edit the issue body and nothing else in it: \`cd ${REPO} && gh issue view ${t.issue} --json body --jq .body > ${LOG}/${t.id}-body.md\`, change only the \`- [ ]\` / \`- [x]\` markers of the lines concerned (no other byte of the file), then \`cd ${REPO} && gh issue edit ${t.issue} --body-file ${LOG}/${t.id}-body.md\`.`

// Why a ticket with every acceptance box ticked gets no lane (#129, #379): the collect prompt gives it, the run records
// it as the ticket's result, and the report prompt names it, so the three say it alike. tools/overnight_collect.py's
// CLOSE_IN_MORNING is the same sentence.
const CLOSE_WHY = 'every acceptance box is ticked; close it in the morning'
// Why a ticket whose Touches line says none gets no lane, no Route and no grill (#480): a tracker edit, such as "Apply
// Qn of Overnight <date> to #m", whose answer is already confirmed, so it is worked in the foreground the next day.
// tools/overnight_collect.py's FOREGROUND is the same sentence.
const FOREGROUND_WHY = '**Touches:** none, a tracker edit no lane can make; work it in the foreground'

// The change-request route (#409, #421, #436): an integrator need, or a steering change, is filed as an issue
// labelled change-request, never written as a file. The lane searches first, so two lanes needing one change add
// edges to one request; it files blocking its ticket only when the ticket needs the change; and when GitHub is
// unreachable it queues a pending create line in the shape morning.js replays (#433; #421 Q2). Just before it files,
// tools/ticket_shape.py --since lists what was filed since its search began, so a request another lane filed in
// between is folded, not filed twice; on exit 2 nothing was searched and the lane queues the line instead, which
// carries the search's time for the morning's own --since check (#678). Filing one does not depend on the standing
// answer (#436 Q4): a request asks for a change and decides nothing.
const REQUEST_LABEL = 'change-request,ready-for-human'
const REQUEST_ROUTE = (t) => `THE CHANGE-REQUEST ROUTE (#409, #436). A change request is an issue labelled change-request, filed ready-for-human, that asks for a change on an integrator path (OWNERSHIP.md) or to a steering document; it decides nothing, so you file one whether or not a standing answer was granted. Never write it as a file.
1. Search first. Run \`date -u +%FT%TZ\` just before it and keep what it prints as <searched>, the time this search began: \`cd ${REPO} && gh issue list --state open --label change-request --limit 500 --json number,title,body\`. If an open request already asks for the same change, it is yours: when ticket #${t.issue} needs it, add the edge, \`cd ${REPO} && gh issue edit ${t.issue} --add-blocked-by <its number>\`; otherwise change nothing and report nothing for it. File no second one.
2. Only when none asks for it, file one. Write its body to ${LOG}/${t.id}-cr.md (${LOG}/${t.id}-cr2.md for a second, and so on), in this shape:
   **Owner:** integrator
   **Touches:** <each integrator path it changes>
   **Rows:** <the plan rows it serves; leave the line out when it serves none>
   **Raised by:** #${t.issue} <only when it blocks nothing>
   ## The gap
   <what is missing, and where ticket #${t.issue} meets it>
   ## The change
   <the change as it would land, each changed paragraph whole as it will read, with its neighbours when one is inserted or removed>
   Its title is plain prose with no id prefix. Just before filing, search for what was filed since your search (docs/agents/tracker-policy.md; #678), since another lane can file the same request in between: \`cd ${REPO} && python3 -I tools/ticket_shape.py --since <searched> --title "<title>"\`, adding \`--not-duplicate-of <n>[,<n>...]\` for each request you filed earlier tonight. On exit 0, its last line starting "ticket-shape: pass:", file it: \`cd ${REPO} && gh issue create --title "<title>" --label ${REQUEST_LABEL} --blocking ${t.issue} --body-file ${LOG}/${t.id}-cr.md\`, leaving out \`--blocking ${t.issue}\` when it blocks nothing. On exit 1, read each issue a "ticket-shape: possible-duplicate:" line names (\`cd ${REPO} && gh issue view <n> --json title,body,labels,state\`, since the search lists closed issues too): one that asks for the same change is the request, filed since your search, so treat it as step 1 treats an open one and file nothing; name each that does not with \`--not-duplicate-of\` and run the check again, filing only on its exit 0. On any other exit nothing was searched, so file nothing: queue it as step 3 does, and the morning searches again before it files.
3. When \`gh\` fails because GitHub is unreachable, queue a create line for the morning instead of filing: \`cd ${REPO} && jq -cn --arg t "<title>" --arg s "<searched>" --argjson k <${t.issue}, or 0 when it blocks nothing> --rawfile b ${LOG}/${t.id}-cr.md '{issue: 0, action: "create", title: $t, label: "${REQUEST_LABEL}", blocking: $k, searched: $s, body: $b}' >> ${PENDING}\`. The morning searches for its title and for what was filed since <searched>, files it, adds the edge and comments its number on #${t.issue}. Its line number, \`wc -l < ${PENDING}\` read right after the append, is its "queued".
A request blocks ticket #${t.issue} only when the ticket cannot be finished without it; a steering change the ticket does not need blocks nothing. Each request you filed, queued or added an edge to is one entry of "changeRequests": {number (0 when queued), title, blocking (#${t.issue}'s number when it blocks it, else 0), queued (its pending line's number, else 0), filed (true only when you filed it tonight; false when you added an edge to an open one, or queued it)}.`

// ---------------------------------------------------------------- schemas
// One entry per change request a lane, review or grill found, filed or queued (#421 Q6, #436 Q10).
const CHANGE_REQUESTS = { type: 'array', items: { type: 'object', properties: {
  number: { type: 'integer' }, title: { type: 'string' }, blocking: { type: 'integer' }, queued: { type: 'integer' }, filed: { type: 'boolean' },
}, required: ['number', 'title', 'blocking', 'queued', 'filed'] } }
const TICKET = {
  type: 'object',
  properties: {
    n: { type: 'integer' }, id: { type: 'string' }, slug: { type: 'string' },
    issue: { type: 'integer' }, url: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'string', enum: ['ready-for-agent', 'ready-for-human', 'needs-triage', 'blocked', 'claimed', 'close-in-morning', 'foreground', 'outside'] },
    owner: { type: 'string' }, blockedBy: { type: 'array', items: { type: 'string' } }, why: { type: 'string' },
    openBoxes: { type: 'integer' },
    // true when the issue is labelled change-request (#436 Q2): the lane, the grill and the report branch on it.
    changeRequest: { type: 'boolean' },
    // tools/overnight_collect.py's forecast (#228): why a lane cannot finish this ticket, [] when nothing says so.
    // Since #248 each entry is a tools/ticket_shape.py failure: the rule's name and the line the check prints for it.
    willEndPartial: { type: 'array', items: { type: 'object', properties: {
      rule: { type: 'string' }, reason: { type: 'string' },
    }, required: ['rule', 'reason'] } },
    // tools/overnight_collect.py's Touches paths (#665), as tools/ticket_shape.py's touches() reads them, [] when the
    // tool printed null (no Touches line), listed none, or did not run. The path waits read it; [] waits on every
    // ticket ahead of it in its lane's run order, downstream first and then by n, not by n alone, and a later ticket
    // of the lane in that order waits on it (#706 Q1 (b)).
    touches: { type: 'array', items: { type: 'string' } },
  },
  required: ['n', 'id', 'slug', 'issue', 'url', 'title', 'status', 'owner', 'blockedBy', 'why', 'openBoxes', 'changeRequest', 'willEndPartial', 'touches'],
}
const COLLECT = {
  type: 'object',
  properties: {
    outcome: { type: 'string', enum: ['ok', 'dirty-start'] },
    reason: { type: 'string' },
    tickets: { type: 'array', items: TICKET },
    landed: { type: 'array', items: { type: 'string' } },
    base: { type: 'string' },
    shell: { type: 'string' }, shellCommand: { type: 'string' },
    // '' when tools/overnight_collect.py's forecast ran (#228), else its stderr's last line, so a forecast that did not
    // run never reads as one that flagged nothing.
    forecastFailed: { type: 'string' },
  },
  required: ['outcome', 'reason', 'tickets', 'landed', 'base', 'shell', 'shellCommand', 'forecastFailed'],
}
const ROUTE = {
  type: 'object',
  properties: { flow: { type: 'string', enum: ['agent', 'human', 'research-then-human'] }, reason: { type: 'string' } },
  required: ['flow', 'reason'],
}
const IMPL = {
  type: 'object',
  properties: {
    outcome: { type: 'string', enum: ['resolved', 'needs-human', 'failed', 'skipped'] },
    branch: { type: 'string' }, forkSha: { type: 'string' }, headSha: { type: 'string' },
    complete: { type: 'boolean' }, outstanding: { type: 'string' },
    summary: { type: 'string' }, question: { type: 'string' },
    delegatedDecisions: { type: 'array', items: { type: 'string' } },
    changeRequests: CHANGE_REQUESTS,
    // the files the branch changed, fork to head after the implementer's commit, both sides of a rename included: a
    // path wait behind this ticket releases on them when none overlaps the waiter's Touches paths (#1385; #1419 Q4)
    changedFiles: { type: 'array', items: { type: 'string' } },
    // the last line of the implement check's log, unchanged, "" when no check ran: the held rule routes on it (#1470)
    lastLine: { type: 'string' },
  },
  required: ['outcome', 'branch', 'forkSha', 'headSha', 'complete', 'outstanding', 'summary', 'question', 'delegatedDecisions', 'changeRequests', 'changedFiles', 'lastLine'],
}
const REVIEW = {
  type: 'object',
  properties: {
    outcome: { type: 'string', enum: ['committed', 'needs-human', 'failed'] },
    headSha: { type: 'string' },
    findingsFixed: { type: 'array', items: { type: 'string' } },
    findingsSkipped: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' }, question: { type: 'string' },
    changeRequests: CHANGE_REQUESTS,
    // the files the branch changed, read from its diff against the review's fixed point after the review's commit,
    // both sides of a rename included: the integrate step locks them, so two tickets that changed one file
    // integrate in order (#279)
    changedFiles: { type: 'array', items: { type: 'string' } },
  },
  required: ['outcome', 'headSha', 'findingsFixed', 'findingsSkipped', 'summary', 'question', 'changeRequests', 'changedFiles'],
}
const INT = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' }, mergeSha: { type: 'string' }, notes: { type: 'string' },
    // the integration branch's HEAD the gate passed on, "" on failure: the last verified tip, which a ticket sent back
    // to its lane back-merges, never a merge whose gate is still running (#279)
    headSha: { type: 'string' },
    // the files a content conflict stopped the merge on, [] when the merge did not conflict (#136)
    conflictFiles: { type: 'array', items: { type: 'string' } },
    // On a red gate (#375): the run branch's head before the merge, which the red path reset it to; the head the
    // gate ran on; and tools/test_reach.py's one line of output, unchanged, "" when it did not run or failed. The
    // script reads these to decide whether the failed test projects are re-run; "" everywhere else.
    old: { type: 'string' }, redHead: { type: 'string' }, reach: { type: 'string' },
    // The last line of the integrate log, unchanged, "" when no gate ran or was on record (#1469). The script judges
    // the gate from it, not from ok: a merge kept needs ok and "check: pass:".
    lastLine: { type: 'string' },
  },
  required: ['ok', 'mergeSha', 'notes', 'conflictFiles', 'headSha', 'old', 'redHead', 'reach', 'lastLine'],
}
// The re-run of a gate red on test projects the ticket's change cannot reach (#375).
const RERUN = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' }, mergeSha: { type: 'string' }, headSha: { type: 'string' }, notes: { type: 'string' },
    // The last line of the skip-tests log, unchanged, "" when that check did not run (#1469): the keep rule reads it.
    lastLine: { type: 'string' },
    projects: { type: 'array', items: { type: 'object', properties: {
      project: { type: 'string' }, log: { type: 'string' }, passed: { type: 'boolean' },
    }, required: ['project', 'log', 'passed'] } },
  },
  required: ['ok', 'mergeSha', 'headSha', 'notes', 'lastLine', 'projects'],
}
// Putting the run branch back after a re-run whose merge the script did not keep (#397). ok: the branch is at the old
// head on return; head: its sha then.
const RESET = {
  type: 'object',
  properties: { ok: { type: 'boolean' }, head: { type: 'string' }, notes: { type: 'string' } },
  required: ['ok', 'head', 'notes'],
}
// The resume probe (#712), before a lane implements a ticket: merged when the ticket's branch, with a "Task <id>:"
// commit of its own since the run base, is already on the run branch; mergeSha is its merge there and subject that
// merge's subject, "" when not merged.
const PROBE = {
  type: 'object',
  properties: { merged: { type: 'boolean' }, mergeSha: { type: 'string' }, subject: { type: 'string' }, notes: { type: 'string' } },
  required: ['merged', 'mergeSha', 'subject', 'notes'],
}
// The live read (#721), before a lane implements a ticket: the issue's state, label names and assignee logins as gh
// prints them now, "UNREAD" for a state gh did not give. The script, not the agent, judges them (liveRule below).
const LIVE = {
  type: 'object',
  properties: {
    state: { type: 'string', enum: ['OPEN', 'CLOSED', 'UNREAD'] },
    labels: { type: 'array', items: { type: 'string' } }, assignees: { type: 'array', items: { type: 'string' } },
    notes: { type: 'string' },
  },
  required: ['state', 'labels', 'assignees', 'notes'],
}
// The gate alone (#712), for a ticket whose merge is already on the run branch: ran is false when the integrate log
// already records a pass on a head holding the merge, true when the gate ran now; headSha the head it passed on.
const GATED = {
  type: 'object',
  // lastLine: the integrate log's last line, unchanged, which the script judges the gate from (#1469)
  properties: { ok: { type: 'boolean' }, ran: { type: 'boolean' }, mergeSha: { type: 'string' }, headSha: { type: 'string' }, lastLine: { type: 'string' }, notes: { type: 'string' } },
  required: ['ok', 'ran', 'mergeSha', 'headSha', 'lastLine', 'notes'],
}
// The closing check (#629): ok as the agent read it, the head it ran on, and its log's last line unchanged; the
// script reads the verdict from that line.
const CLOSING = {
  type: 'object',
  properties: { ok: { type: 'boolean' }, headSha: { type: 'string' }, lastLine: { type: 'string' }, notes: { type: 'string' } },
  required: ['ok', 'headSha', 'lastLine', 'notes'],
}
const RESOLVE = {
  type: 'object',
  // tip: the run branch's sha the back-merge took in, the fixed point of the second review (#279)
  properties: { outcome: { type: 'string', enum: ['resolved', 'unresolved'] }, headSha: { type: 'string' }, tip: { type: 'string' }, notes: { type: 'string' } },
  required: ['outcome', 'headSha', 'tip', 'notes'],
}
const GRILL = {
  type: 'object',
  properties: {
    questions: { type: 'array', items: { type: 'object', properties: { q: { type: 'string' }, recommendation: { type: 'string' } }, required: ['q', 'recommendation'] } },
    changeRequests: CHANGE_REQUESTS,
    adrCandidates: { type: 'array', items: { type: 'string' } },
    // A change request's grill (#436 Q10): the draft decision's URL, the existing one's when carried, "" otherwise;
    // and the first line of Adam's decision comment, "" when there is none. Both "" on any other ticket.
    draftDecision: { type: 'string' }, decided: { type: 'string' },
    summary: { type: 'string' },
  },
  required: ['questions', 'changeRequests', 'adrCandidates', 'draftDecision', 'decided', 'summary'],
}
const REPORT = {
  type: 'object',
  properties: {
    questions: { type: 'integer' }, mainCheckoutClean: { type: 'boolean' }, leftovers: { type: 'string' },
    issue: { type: 'integer' }, url: { type: 'string' },
  },
  required: ['questions', 'mainCheckoutClean', 'leftovers', 'issue', 'url'],
}

// ---------------------------------------------------------------- prompts
const BASE_REF = BASE || '<base>'  // what the collect prompt calls the base before its SETUP 1 resolves it
const collectPrompt = `Collect tonight's tickets for the SPA platform. Repo (main checkout): ${REPO}. Base commit: ${BASE || 'none given; SETUP 1 resolves it'}. Integration branch: ${INT_BRANCH}. Date: ${DATE}.
${HOUSE}

SETUP, in order:
0. The shell, before anything else and whatever happens after: run \`echo "BASH_VERSION=$BASH_VERSION"; ps -p $$ -o comm=\` as one Bash call and return what it prints: "shell" is the value after BASH_VERSION= ("" when it is empty), "shellCommand" the line ps prints (e.g. /bin/zsh). Return both on "dirty-start" too. The script halts the run when "shell" is empty (#129); do not try to fix the shell yourself.
1. \`git -C ${REPO} status --porcelain --untracked-files=no\` must print nothing: no tracked file may differ. Untracked and ignored files do not count, because every build runs in a worktree. ${BASE ? `\`git -C ${REPO} rev-parse HEAD\` must equal ${BASE}.` : `No base was given, so the base is \`git -C ${REPO} rev-parse HEAD\`, and it must equal the sha \`git -C ${REPO} ls-remote origin refs/heads/main\` prints (read-only, so nothing in the main checkout's .git changes). Below, <base> is that full sha.`} Otherwise return outcome "dirty-start" with the reason, and do nothing else.
2. If branch ${INT_BRANCH} exists it must be ${BASE_REF} or a descendant of it (\`git -C ${REPO} merge-base --is-ancestor ${BASE_REF} ${INT_BRANCH}\`); otherwise "dirty-start". If it does not exist, \`git -C ${REPO} worktree add -b ${INT_BRANCH} ${INT_WT} ${BASE_REF}\`. If it exists but ${INT_WT} is not a worktree, \`git -C ${REPO} worktree add ${INT_WT} ${INT_BRANCH}\`.
3. \`mkdir -p ${LOG} ${RESEARCH}\`, then record what is untracked before the run starts: \`git -C ${REPO} status --porcelain --untracked-files=all > ${LOG}/untracked-at-start.txt\`. The report compares against it. That file is the only thing this step writes to disk.

COLLECT. Read docs/plan/03-workstreams-and-tasks.md in full (every task table and the "Dispatch order" table), docs/plan/01-plan.md's gates table, docs/agents/landing-work.md, docs/agents/issue-tracker.md, docs/agents/tracker-policy.md, OWNERSHIP.md, AGENTS.md and contracts/README.md. A change request is an issue labelled change-request (#436), listed below with the other tickets; the request files of the archive are not read.
- LANDED: run \`cd ${REPO} && python3 -I tools/roadmap.py --json\` and read its "rows": a task id is landed when its state is "landed", which is how docs/roadmap.md counts it, merges inside merges included. "part-landed" and "open" are not landed, and "ongoing" (I-7, 6.8) is SKIP. Gates: its "closed_gates". If it exits non-zero, say so in "reason" and stop rather than guess (#70).
- CLAIMED: a task with a branch \`task/<id>-...\` (local or origin) that is not landed. It is Adam's to merge in the morning; status "claimed", no ticket work.
- SKIP: rows whose Needs is "Ongoing" (I-7, 6.8) and landed rows. List landed ids in "landed".

TICKETS come from GitHub Issues, one list per triage label (\`--label a,b\` is an AND filter, so three calls):
  cd ${REPO} && gh issue list --state open --label ready-for-agent --author @me --limit 500 --json number,title,body,labels,assignees,url,blockedBy
  cd ${REPO} && gh issue list --state open --label ready-for-human --author @me --limit 500 --json number,title,body,labels,assignees,url,blockedBy
  cd ${REPO} && gh issue list --state open --label needs-triage --author @me --limit 500 --json number,title,body,labels,assignees,url,blockedBy
The lists hold only the issues this account opened (#1995): one another account opened comes from FORECAST below alone, so never list, view or read its body or comments.
An open issue carrying none of the three (a parent such as #${PARENT_ISSUE}, an Overnight report) is not a ticket. Each listed issue is ONE ticket:
- issue: its number; url: its url; title: its title.
- changeRequest: true when its labels include change-request, false otherwise (#436). It is a ticket like any other, with the status the rules below give it; the lane, the grill and the report branch on this field.
- id: the X of a \`**Plan row:** X\` line in the body, else \`issue-<number>\`; a value of \`none\` (or an empty value) counts as absent, so a spec issue filed with \`**Plan row:** none\` gets \`issue-<number>\`, never the id \`none\`. slug: a short kebab-case slug of the title.
- owner: the \`**Owner:**\` line mapped to the OWNERSHIP.md role: ws1-infra (workstream 1, AWS and IaC, infra/), ws2-hosting (workstream 2, Registry/Hosting/spactl), ws3-identity (workstream 3, Identity), ws4-proxy (workstream 4, Proxy/Security), ws5-fixtures (workstream 5, fixtures/), ws6-verification (workstream 6, Telemetry, tests/Gateway.*, e2e, runbooks), integrator (everything else, and every I-* row). A body that says "workstream 2 (...)" maps the same way. When it names more than one owner, the ticket's owner is the first named and "why" says the others land in their own PRs.
- blockedBy: the ids (by the rule above; \`issue-<number>\` for a blocker that is not in tonight's set) of the issues in \`blockedBy.nodes\` whose state is OPEN. Closed blockers do not count.
- status (exactly one, in this order of precedence):
  * a \`**Touches:** none\` line, whatever its label -> "foreground", "why" "${FOREGROUND_WHY}" (#480): a tracker edit with no repository path, such as "Apply Qn of Overnight <date> to #m", which no lane can make and a grill adds nothing to, so it gets no lane, no Route and no grill, and the report lists it under Foreground; a ticket waiting on it is "blocked";
  * label ready-for-human -> "ready-for-human" (whether or not it has an assignee);
  * label needs-triage -> "needs-triage", which Route may give a lane, so only on an issue this account opened (#1995);
  * label ready-for-agent last applied by an account other than the one docs/agents/tracker-policy.md names (the repository's owner while it names none) -> "outside", "why" naming who applied it (#316, #1995): an authorisation is read from its author (CODING_STANDARDS.md), so whoever can label an issue cannot send a lane at it, and it gets no lane, no Route and no grill. Only tools/overnight_collect.py reads who applied it, from the issue's timeline; FORECAST below gives you its answer;
  * label ready-for-agent with an assignee, or whose plan row is CLAIMED by a branch -> "claimed";
  * label ready-for-agent with openBoxes 0 (every acceptance box ticked), whatever it waits on -> "close-in-morning", "why" "${CLOSE_WHY}" (#379): it gets no lane, and the report lists it with the issues to close;
  * label ready-for-agent whose every open blocker is itself a ticket in tonight's set that resolves to "ready-for-agent" or "close-in-morning" by these rules -> "ready-for-agent", with blockedBy naming those blockers' ids: the lane runs it after they integrate, which is how the G2 chain landed on 2026-10-17;
  * label ready-for-agent with any other open blocker (a human row, a claimed row, a blocked row, an issue outside tonight's set) -> "blocked", blockedBy naming them;
  * label ready-for-agent otherwise -> "ready-for-agent".
  Do not re-classify an issue by reading its plan row: the labels are the tracker's state. "why" is one sentence saying which rule fired and, for blocked, what it waits on.
- openBoxes: the open acceptance boxes in the issue body, or -1 when the body has no checkbox at all; FORECAST below gives it, copied from tools/overnight_collect.py. The count the close-in-morning status rule above reads is the forecast's, never one you make: a ready-for-agent ticket with 0 there is "close-in-morning" and gets no lane tonight (every box is ticked; Adam closes it in the morning), and -1 is not 0.
- n: the ticket's ordinal, 1.. in plan order (rows in the plan's order first, then \`issue-<number>\` tickets by number). It picks the lane's port, so every ticket needs a distinct one.
Then, for every id in "landed", say in "reason" if an open issue still carries that plan row (Adam closes it; do not close it yourself).

NEW TICKETS. Every open row of docs/plan/03 that is not landed, not SKIP, and not present as an issue (\`cd ${REPO} && gh issue list --state all --author @me --limit 5000 --json number,body --jq '.[].body | scan("\\\\*\\\\*Plan row:\\\\*\\\\* *([A-Za-z0-9.-]+)") | .[0]'\`, which prints the row ids this account's issues name and nothing else; any state counts) gets one, as a sub-issue of #${PARENT_ISSUE}, in three steps:
  1. Write its body to ${LOG}/new-ticket-<id>.md (the Write tool, or a quoted heredoc \`cat > ${LOG}/new-ticket-<id>.md <<'EOF'\`):
  **Owner:** <role>
  **Plan row:** <id>

  ## What to build

  The row's What, the contracts/ rows and test ids that name it (cite paths), and its Done when.

  ## Acceptance criteria

  - [ ] one box per Done-when clause and per test id
  2. Check its shape under the label and blockers you will file it with, by the rules the ticket-shape workflow holds at creation and tools/overnight_collect.py forecasts from (#248): \`cd ${REPO} && python3 -I -c 'import json,sys; print(json.dumps({"number": 0, "body": open(sys.argv[1]).read(), "labels": [{"name": sys.argv[2]}], "subIssuesSummary": {"total": 0}, "blockedBy": {"nodes": [{"number": int(n), "state": "OPEN"} for n in sys.argv[3:]]}}))' ${LOG}/new-ticket-<id>.md <label> <each --blocked-by number> | python3 -I tools/ticket_shape.py -\` (bare numbers, such as 213; with no blockers, nothing after the label: a word there, such as "none", stops the check on exit 2 and files nothing)
  3. Only when that exits 0, its last line starting "ticket-shape: pass:", file it: \`cd ${REPO} && gh issue create --title "<id> — <short title>" --label <ready-for-agent|ready-for-human> --parent ${PARENT_ISSUE} --body-file ${LOG}/new-ticket-<id>.md\`. On exit 1 file nothing for that row and name the row and each "ticket-shape: <rule>:" line in "reason"; on any other exit file nothing either and say in "reason" that the check did not judge it, quoting its last line. Never reword a body to get past the check: a failure is reported, not repaired.
Choose the label by this rule: ready-for-agent when the repo part is provable on this Mac by build, tests, or terraform validate; it writes only its owner's paths; and every Need is landed or is itself an issue (then \`--blocked-by <that issue's number>\`, which also makes tonight's status "blocked"). Terraform rows count: written and validated, not applied, is how 1.0 and 1.6a landed. A row needing tooling not installed here is not ready-for-agent. The headless-browser test is NOT \`which chromium\`: Playwright keeps its browsers under ~/Library/Caches/ms-playwright. Read the Microsoft.Playwright version from Directory.Packages.props and the chromium revision from ~/.nuget/packages/microsoft.playwright/<version>/.playwright/package/browsers.json; the browser is present when ~/Library/Caches/ms-playwright/chromium-<revision> exists. ready-for-human when the next step is a human's: an AWS apply or credentials, a gate decision (a gate is closed when the JSON's "closed_gates" lists it, and open otherwise), an integrator decision, an open change request, a decision the plan leaves open. The owner is the workstream's OWNERSHIP.md role; integrator for I-* rows. A row whose Need is an open change-request issue is filed \`--blocked-by\` that issue. Add each created issue to "tickets" with the status its label and blockers give it, and name each one in "reason" ("created #<n> for <id>").

FORECAST (#228), after NEW TICKETS: run \`cd ${REPO} && python3 -I tools/overnight_collect.py --json\` (it only reads: gh, each ready-for-agent issue's timeline among it, the task branches, the roadmap, OWNERSHIP.md and docs/agents/tracker-policy.md). Give each ticket in "tickets" the "willEndPartial" list of the tool's ticket with the same issue number, copied as printed, and [] for a ticket the tool does not list. Each entry is a failure of tools/ticket_shape.py, the check that holds #227's rules where a ticket is written (#248): its "rule" (one-owner, owner-line, sitting-or-landing, blocker-edge or foreground) and its "reason", the line the check prints. A ticket is judged under its own label, so sitting-or-landing and foreground flag only a ready-for-agent one, and blocker-edge flags a wait the body states with no blocked-by edge, which would let a lane start before its blocker. Do not judge a ticket by reading it: the tool's list is the forecast. The status the tool gives is the ticket's (#316): give each ticket in "tickets" the "status" and "why" of the tool's ticket with the same issue number, copied as printed, in place of yours, since the tool alone reads who applied ready-for-agent. Add to "tickets" each ticket the tool lists that you have not listed (#1995), every field copied as printed; read nothing else of its issue. Leave out of "tickets" each one the tool does not list, a spec or an issue relabelled since, and name it in "reason": nobody read who labelled it (#1995). Give each ticket in "tickets" the "touches" list of the tool's ticket with the same issue number, copied as printed (#665): the paths tools/ticket_shape.py's touches() reads from its Touches line, which the script's path waits read; give [] where the tool prints null (no Touches line) and for a ticket the tool does not list, and never read a Touches line yourself. Give each ticket in "tickets" the "owner" of the tool's ticket with the same issue number, copied as printed, in place of yours (#1070): a body with no Owner line takes the role its Touches paths derive, which only the tool reads, so never derive one yourself; a ticket the tool does not list keeps yours. Give each ticket in "tickets" the "openBoxes" of the tool's ticket with the same issue number, copied as printed (#1750): the open acceptance boxes the tool reads from its body, the count the close-in-morning status rule reads; give -1 for a ticket the tool does not list, and never count a box yourself. Set "forecastFailed" to "" when the tool exits 0. If it exits non-zero, give every ticket [] for willEndPartial and for touches, and -1 for openBoxes, set "forecastFailed" to its stderr's last line (non-empty: "exit <code>" when stderr is empty), and say in "reason" that the forecast did not run; and, since who applied each label then went unread, give every ticket whose status would be "ready-for-agent" the status "blocked", blockedBy [], and the why "tools/overnight_collect.py did not run, so who applied ready-for-agent is unread (#316)", so no lane starts on a label nobody checked.

Return outcome "ok", tickets (sorted by n), landed, reason, base: the base's full sha (on "dirty-start", whatever HEAD is), and shell and shellCommand from SETUP 0.`

const routePrompt = (t) => `Route one unclear ticket: issue #${t.issue} (${t.url}; task ${t.id}). Read ${SKILLS}/ask-matt/SKILL.md, and before relying on any skill it names, that skill's SKILL.md. Read the issue (\`cd ${REPO} && gh issue view ${t.issue} --json title,body,comments\`: the body is the spec, the comments its record), its plan row in ${REPO}/docs/plan/03-workstreams-and-tasks.md, and anything it cites.
Decide the flow: "agent" (an AFK agent can build and prove it tonight in its owner's paths), "human" (a decision or an action only Adam can take), or "research-then-human" (a primary-source question must be answered before Adam can decide). When in doubt, "human".
For research-then-human: ${skill('research')}, writing the findings to ${RESEARCH}/${t.id}.md and nowhere else; that is the only file this step writes.
Then record the routing on the issue: one comment headed "## Routing" with your reason (and, for research, the line "Research: ${RESEARCH}/${t.id}.md"), then swap the label: \`cd ${REPO} && gh issue edit ${t.issue} --remove-label needs-triage --add-label ready-for-agent\` for "agent", \`--add-label ready-for-human\` otherwise. Write nothing else. Do not build.`

// A needs-triage ticket with an open blocker labelled ready-for-human (#379): no lane can finish it tonight, so its
// flow is decided before the route agent runs, which only records it. On 2026-10-24 #329 routed to an agent while its
// one open blocker, #322, was a human's, and its lane returned skipped on the blocker.
const heldBy = (t, byId) => t.blockedBy.map((b) => byId[b]).filter((o) => o && o.status === 'ready-for-human')
const heldNames = (held) => held.map((o) => `#${o.issue} (${o.id})`).join(', ')
const heldRoutePrompt = (t, held) => `Route one unclear ticket: issue #${t.issue} (${t.url}; task ${t.id}). Its flow is already decided, so weigh nothing and build nothing: it is "human", because its open blocker${held.length > 1 ? 's' : ''} ${heldNames(held)} ${held.length > 1 ? 'are' : 'is'} labelled ready-for-human, and no lane routes to an agent while a blocker waits on a human (#379).
Record the routing on the issue: one comment headed "## Routing" (\`cd ${REPO} && gh issue comment ${t.issue} --body-file - <<'EOF' ... EOF\`) saying it routes to a human because ${heldNames(held)} ${held.length > 1 ? 'are' : 'is'} labelled ready-for-human, and that it can be triaged again once ${held.length > 1 ? 'those blockers close' : 'that blocker closes'}; then swap the label: \`cd ${REPO} && gh issue edit ${t.issue} --remove-label needs-triage --add-label ready-for-human\`. Write nothing else.
Return flow "human" and that reason.`

const OWNER_NOTES = {
  'ws3-identity': `
WORKSTREAM 3, read before designing anything:
- src/Platform.Identity holds the whole chain (3.1 to 3.9). Extend it; do not re-port spikes/g0, and never reference spikes/.
- ADR-0005 as amended 2026-10-16 is binding: gateway-owned refresh locking; ClientCredentialStyle governs refresh and revocation, not the code exchange; a provider outage is AccessTokenResult.ProviderUnavailable (change request 4.2, decided), never an exception.
- session_ref and the auth.* rule ids are written through IRequestTelemetryFeature; Platform.Abstractions.RuleIds is the only source of a rule id (ADR-0015).
`,
}

// What a decision comment is (#436 Q1, Q7), read alike by the integrator lane and a change request's grill: the
// comments with their times, and the confirming account's comments whose first line begins "Decision:".
const COMMENTS_WITH_TIMES = (t) => `\`cd ${REPO} && gh api --paginate repos/{owner}/{repo}/issues/${t.issue}/comments --jq '.[] | {html_url, created_at, updated_at, login: .user.login, body}'\``
const DECISION_COMMENT = 'A decision comment is one written by the account docs/agents/tracker-policy.md names (the repository\'s owner while it names none) whose first line begins "Decision:"'

// The integrator lane on a change request (#436 Q7, Q8; #421 Q4): only Adam's decision comment authorises the build,
// read from the confirming account's comments whose first line begins "Decision:", latest first. Rendered only for a
// ticket collect flagged changeRequest, so an ordinary ticket's prompt carries none of it.
const REQUEST_DECISION = (t) => `
THE DECISION (#436). Issue #${t.issue} is a change request, labelled change-request. Only Adam's decision comment on it authorises building it: a draft decision, a Confirm on an Overnight issue and a pre-accepted answer never do. Before STEP 1, read its comments with their times: ${COMMENTS_WITH_TIMES(t)}. ${DECISION_COMMENT}. Read those latest first, and act on the latest alone; a comment whose first line is "## Draft decision" is a draft, never a decision. Its first line decides:
- "Decision: accept" or "Decision: accept with changes": build the change as that comment states it, steering paragraphs as quoted there, and commit it with the trailer "Authority: <that comment's html_url>".
- "Decision: accept as drafted <link>": build the draft the link names, as it stands, with the trailer "Authority: <the accepting comment's html_url>", never the draft's own URL. If the draft's updated_at is later than the accepting comment's created_at, it was edited after Adam accepted it, so stop, as below, saying so.
- "Decision: decline", no decision comment, or a first line you cannot read as one of those: stop, as below.
Then its "ADR:" line. "ADR: yes" stops before you build anything, as below: a scripted session drafts an ADR and never commits one (ADR-0021 decision 4), so a foreground session lands the change together with its ADR. "ADR: no" goes on. A frozen contract sentence (contracts/README.md, "What G1b froze") you commit only by transcribing the decision, and only when ADR-0021's decision 4, as it reads on your fork, lets a scripted session commit one on a decision comment's URL; while it says a scripted session "drafts, and never commits, a frozen contract's sentence", stop on it, as below.
To stop: write a comment headed "## Status note" naming what you found (the decision's first line and URL, or that there is none) and what the request waits on; \`cd ${REPO} && gh issue edit ${t.issue} --remove-label ready-for-agent --add-label ready-for-human --remove-assignee @me\`; build and commit nothing; and return outcome "needs-human" with that in question. Never close a change request, declined or not: closing one is Adam's (#413 Q4).
`

const implPrompt = (t) => `Implement ticket ${t.n} (task ${t.id}, owner ${t.owner}): issue #${t.issue}, ${t.url}. Unattended overnight.
${HOUSE}

Worktree: ${WT(t)}. Branch: task/${t.id}-${t.slug}. Your port: ${PORT(t.n)}.
${OWNER_NOTES[t.owner] || ''}
STEP 0 — durable state (this may be a resumed run):
- First, the issue's state now: \`cd ${REPO} && gh issue view ${t.issue} --json state --jq .state\`. Tonight's tickets are a snapshot taken at collect, so a ticket can close before its lane starts (#108). If it prints CLOSED, return outcome "skipped" with summary "closed before the lane started", branch "", forkSha "", headSha "", complete false, outstanding "", question "", changedFiles [] and no decisions; do nothing else and write nothing.
- If branch task/${t.id}-${t.slug} exists and its log (\`git -C ${REPO} log ${INT_BRANCH}..task/${t.id}-${t.slug} --format=%s\`) has a commit whose subject starts "Task ${t.id}:", the implementation is done: make sure the worktree has it checked out (\`git -C ${REPO} worktree add ${WT(t)} task/${t.id}-${t.slug}\` if ${WT(t)} is missing, else \`git -C ${WT(t)} checkout task/${t.id}-${t.slug}\`), read the issue's state and its "## Answer" comment (\`cd ${REPO} && gh issue view ${t.issue} --json state,labels,comments\`), and return those facts (forkSha = \`git -C ${REPO} merge-base ${INT_BRANCH} task/${t.id}-${t.slug}\`). Do no other work.
- If the branch exists without that commit, check it out as above and continue the work on it; read the issue's comments once for what an earlier attempt recorded.
- Otherwise fork from ${forkFrom().why}: forkSha = ${forkFrom().sha}. Take that sha, never \`git -C ${REPO} rev-parse ${INT_BRANCH}\`: the branch may hold a merge whose integration gate is still running, which a red gate resets away (#665, #279). If ${WT(t)} is not a worktree: \`git -C ${REPO} worktree add -b task/${t.id}-${t.slug} ${WT(t)} <forkSha>\`. If it is, it must be clean (\`git -C ${WT(t)} status --porcelain\` empty; if not, return "failed" saying so), then \`git -C ${WT(t)} checkout -b task/${t.id}-${t.slug} <forkSha>\`.
- If the ticket's body names another base to build on (a landing branch or sha that ${INT_BRANCH} does not hold), the fork above still wins: commit only your owner's paths, and prove the change on a throwaway worktree of that base merged with <forkSha> and your branch; a full \`tools/check.sh --full\` there is proof, not the gate, and counts against no limit. If the change is red on <forkSha> because it needs that base, as the body expects, take the "Cannot get green" route in STEP 2 and open its Status note with "Red alone by design: lands with <that base>", naming the throwaway tree's result.
Claim the issue: \`cd ${REPO} && gh issue edit ${t.issue} --add-assignee @me\`. The branch remains the claim git sees.
${t.changeRequest ? REQUEST_DECISION(t) : ''}
STEP 1 — build it, following ${SKILLS}/implement/SKILL.md (read it; it is not callable) with two changes: do NOT run its code-review step (a separate reviewer does that next), and the ticket is GitHub issue #${t.issue}: read its body (\`cd ${REPO} && gh issue view ${t.issue} --json title,body\`), which is the spec and the acceptance list; the comments are history and you need them only in the resumed cases of STEP 0.
- Read the ticket, its plan row (${REPO}/docs/plan/03-workstreams-and-tasks.md), the contracts/ files it names, GLOSSARY.md, docs/agents/domain.md, the ADRs in the area, CODING_STANDARDS.md.
- Build test-first: ${skill('tdd')}. Nobody can confirm seams tonight: choose the seams yourself at the contract's public interfaces, and list them in the Answer as "Seams (chosen by implementer)". Prove each test id the row names in your owner's test project, against the Platform.Testing doubles.
- Every guard, filter and assertion you add must be able to fail (CODING_STANDARDS.md, "An assertion must be able to fail"): break each one on purpose, one at a time, run only its test or companion, see it fail, and restore it before the next: copy the file aside before you break it (\`cp ${WT(t)}/<path> ${LOG}/${t.id}-mutation.bak\`) and copy it back after (\`cp ${LOG}/${t.id}-mutation.bak ${WT(t)}/<path>\`), which returns exactly what you wrote. Never restore with \`git checkout -- <path>\`: nothing is committed until STEP 2, so it resets the file to <forkSha> and discards the guard with the rest of your uncommitted work, and on a file you created it restores nothing. Name each mutation and its failure count in the Task commit's body ("A new invariant test names the mutation that made it fail"). On 2026-10-29 reviewers made nine guards across eight tickets able to fail after the lane's check had passed them.
- While working, run single test projects (\`cd ${WT(t)} && dotnet test --project tests/<X>.Tests\`).
- At the end, run the gate once:
${GATE({ dir: WT(t), log: `${LOG}/${t.id}-implement.txt`, kind: 'task', fork: '<forkSha>', port: PORT(t.n) })}
  Fix and re-run until green, at most three runs in total.

STEP 2 — outcomes. Every record below is a comment on issue #${t.issue} (\`cd ${REPO} && gh issue comment ${t.issue} --body-file - <<'EOF' ... EOF\`), with the heading named as the comment's first line; nothing is written to a ticket file.
- Needs an integrator path (a contract, a package, a new project, anything in src/Platform.Abstractions or Platform.Testing): take the change-request route below, build what you can without it, and land partial: complete=false, and outstanding and the Answer's "Outstanding:" line cite the request's number (#<n>), or, for one queued for the morning, its title and ${LOG}/${t.id}-cr.md.
- Human-owned decision (the plan, contracts and ADRs are silent or contradict, and the choice is hard to reverse): ${STANDING ? "Adam's standing answer, granted for this run (" + DATE + "), is that he accepts the implementer's recommendation, so take it and keep going, on one condition: the recommendation is weighed, not asserted. It covers the code on your own branch and nothing else (ADR-0023 decision 1): on it no steering document changes, no ticket body is rewritten beyond its boxes, no ticket is filed except a change request (#409, #436), and nothing merges." : "No standing answer was granted for this run, so every human-owned decision goes the \"## Status note\" way described at the end of this bullet, and the \"## Decisions taken\" route below is closed tonight."} In a comment headed "## Decisions taken" write, for each: the question; at least two real alternatives, each with what it costs and what it breaks, citing the plan row, contract or ADR that bears on it; the one you took and why it beats the others on those terms; what evidence would show it was wrong, and how it is reversed. A decision whose alternatives are strawmen, or whose choice contradicts a frozen contract or an accepted ADR, is not yours to take: that one goes in a comment headed "## Status note" with the question, the options and your recommendation, then \`cd ${REPO} && gh issue edit ${t.issue} --remove-label ready-for-agent --add-label ready-for-human\`, a commit with subject "Task ${t.id}: partial, question for Adam", and outcome "needs-human". List every decision taken in delegatedDecisions prefixed "Human-owned:", to tell it from a gap decision.
- Steering documents (GLOSSARY.md, AGENTS.md, CLAUDE.md, OWNERSHIP.md, CODING_STANDARDS.md, docs/agents/, docs/adr/, contracts/): a new term or guide sentence you need is a change request, not an edit. File it by the change-request route below, blocking this ticket only when the ticket cannot be finished without it, and change no steering file for it; once Adam decides it, the integrator lands it (#411). ${t.changeRequest ? 'The steering change you commit is the one the decision comment of THE DECISION above states, in a commit whose message ends with the trailer "Authority: <that decision\'s URL, as THE DECISION gives it>", never the request\'s own number, which the steering check refuses (#421 Q4)' : 'The one steering change you commit is one this ticket\'s acceptance criteria ask for, in a commit whose message ends with the trailer "Authority: #' + t.issue + '" (ADR-0023 decision 3)'}; the reviewer holds any other.
- Cannot get green (or it needs AWS, network the machine refuses, or another owner's path): a comment headed "## Status note" saying what blocks it and what you tried; \`cd ${REPO} && gh issue edit ${t.issue} --remove-assignee @me\` (the label stays ready-for-agent); commit what exists with subject "Task ${t.id}: attempt, not green"; return "failed".
- Green: tick the boxes you can point at (${TICK(t, 'tick')}), then a comment headed "## Answer" (what landed, where, seams, the check's last line, and an "Outstanding:" line if partial), and commit everything in the worktree with subject "Task ${t.id}: <what landed>" and a short body. The Answer says where each part went, the branch and the sha, and that the issue closes when that lands on main. Never close the issue: complete or partial, it stays open and assigned until the landing pull request's \`Closes #${t.issue}\` line closes it on the merge into main (#100; docs/agents/tracker-policy.md). A partial row's Answer carries its Outstanding line.
- No commit: if the lane makes no commit (\`git -C ${WT(t)} rev-parse HEAD\` equals forkSha), you claimed an issue you did no work on, so remove the assignee before returning: \`cd ${REPO} && gh issue edit ${t.issue} --remove-assignee @me\`.
Gap decisions that are not human-owned you may take; list each in delegatedDecisions and in the Answer as "Decided by implementer". For each, that list gives the question, at least two alternatives with what each costs, and the one you took and why: the morning report takes a gap decision's alternatives from it (#915).

${REQUEST_ROUTE(t)}

Return outcome, branch, forkSha, headSha (\`git -C ${WT(t)} rev-parse HEAD\`), complete, outstanding ("" if none), summary (2-4 sentences), question ("" if none), delegatedDecisions, changeRequests (each change request the route above filed, queued or added an edge to; [] if none), changedFiles (after your last commit, every path \`git -C ${WT(t)} diff --no-renames --name-only <forkSha> HEAD\` prints, both sides of a rename included; [] when it prints nothing or you made no commit: the files this branch changed, which release a later ticket of the night waiting behind this one on its Touches paths when none of them overlaps those paths, #1385), lastLine (what \`tail -n 1 ${LOG}/${t.id}-implement.txt\` prints, unchanged, read after the check's last run and in every case STEP 0 returns early; "" when that file does not exist: the script routes on it, so a lane whose check is red and whose own change request blocks it stops here, held on that request, #1470).`

// The review, and the second review of a ticket sent back to its lane by a conflict at integrate (#279): `back` is
// {tip, files, notes} from the resolve, and the second review judges the ticket's change and its resolution against
// the run branch's tip the back-merge took in, so its fixed point is that tip and its record a heading of its own.
const reviewPrompt = (t, impl, back) => {
  const fork = back ? back.tip : impl.forkSha
  const heading = back ? '## Review after conflict' : '## Review'
  const subject = back ? 'Review after conflict:' : 'Review:'
  const gateLog = `${LOG}/${t.id}-${back ? 'review-again' : 'review'}.txt`
  const prior = `${LOG}/${t.id}-${back ? 'resolve' : 'implement'}.txt`
  return `Review ticket ${t.n} (task ${t.id}, issue #${t.issue}, ${t.url}) before it integrates. You did not write it. Unattended overnight.
${HOUSE}

Worktree ${WT(t)}, branch ${impl.branch}, fixed point ${fork}. Implementer's summary (orientation only): ${impl.summary}
${back ? `
This is the second review (#279). The ticket passed its first review (its "## Review" comment), then its merge into ${INT_BRANCH} stopped on a content conflict in: ${back.files.join(', ')}. It went back to its lane, where its branch back-merged ${INT_BRANCH} at ${back.tip} and resolved the conflict, with the check green (the "## Conflict at integrate" comment). The resolver's notes: ${back.notes}
Review the ticket's change as it now stands against that tip, the resolution commits included: the diff from the fixed point is what the retry merges. Hold each conflicted file to the resolver's rule: both intents kept, the ticket's change and every change the run branch already holds. In this review, "## Review" below reads "${heading}" and "Review:" reads "${subject}" wherever they name this review's record or commit, and the "## Review" comment of the first review is history, not this review's record.
` : ''}
STEP 0 — durable state: read the issue once, \`cd ${REPO} && gh issue view ${t.issue} --json title,body,comments\` (the body is the spec; the comments hold the implementer's "## Decisions taken" and "## Answer"). If \`git -C ${WT(t)} log -1 --format=%s\` starts with "${subject}" or a comment headed "${heading}" already exists, the review is done: return "committed" with the current HEAD and the findings recorded there.

STEP 1 — the gate, once. If the first line of ${prior} is "HEAD=<sha>" equal to \`git -C ${WT(t)} rev-parse HEAD\` and its last line starts "check: pass:", copy it to ${gateLog} and do NOT rebuild. Otherwise run:
${GATE({ dir: WT(t), log: gateLog, kind: 'task', fork, port: PORT(t.n) })}

STEP 2 — ${skill('code-review')}, fixed point ${fork}, in ${WT(t)}. The spec is issue #${t.issue}'s body plus its plan row and the contracts/ rows naming the task (landing-work.md "Review": there is no per-task spec file). Standards sources include CODING_STANDARDS.md. You have no Agent tool, so the skill's two sub-agents cannot run here: do the Standards axis yourself and write its report, then the Spec axis and its report, and keep the two reports separate in your record. Change nothing on the branch or the issue until both reports are written. On both axes the tests have been run and their output is ${gateLog}; read it rather than running dotnet. CODING_STANDARDS.md asks a runtime claim to be verified by a run — that file is the run; a claim it does not cover may run one test project, never the solution.
Steering documents (#103, #411 Q5): for every path in the diff under GLOSSARY.md, AGENTS.md, CLAUDE.md, OWNERSHIP.md, CODING_STANDARDS.md, docs/agents/, docs/adr/ or contracts/, judge whether the authority the change cites decides it. The check's steering step (.github/steering.py) already reads each commit's Authority trailer, so do not read trailers again: read the item the commit messages you read below cite. Authority is an acceptance criterion of issue #${t.issue} that asks for that change, a confirmed answer, or, on a change request, Adam's decision comment; a pre-accepted answer, a draft decision, a follow-up a night raised and a reviewer's finding are none (ADR-0023 decision 3). A change whose cited item does not decide it is held: take it out of the branch (restore the file to ${fork} when the whole change lacks authority, else edit the sentence out, and commit), file it as a change request by the route below, blocking nothing unless the ticket cannot be finished without it, and list it under "Held" in your "## Review" comment with the request's number. Make no steering change of your own; file it the same way.
Then read the "## Decisions taken" comment, if any, and the Answer's "Decided by implementer" list, where a gap decision is recorded (no gap decision gets a "## Decisions taken" comment, so its absence is no finding). Each human-owned decision the implementer took is a finding on the Spec axis unless its alternatives were real (not strawmen), its costs were stated against the plan row, contract or ADR that bears on it, and the choice holds against every frozen contract and accepted ADR. Re-weigh each one yourself; where the implementer's choice loses on those terms, reverse it in code and say so in your "## Review" comment under "Decisions reversed".
Claims are re-run, not read (#202): read every commit message and merge body on the branch, \`git -C ${WT(t)} log --format='%h%n%B' ${fork}..HEAD\`, and the implementer's "## Answer" comment, and re-run every mutation they claim, such as a guard broken on purpose with its test or companion failing each time: apply each mutation in ${WT(t)}, run only the test project or companion the claim names, see it fail, and restore the file with \`git -C ${WT(t)} checkout -- <path>\` before the next. A claimed failure you cannot reproduce is a finding on the Spec axis: on 2026-10-20 a merge body said every guard had been broken on purpose and the companions failed each time, and five of those guards could be removed with every companion green. A promise that something "never prints X" (a token, a secret, a cookie, a path) is unproven until a test plants a canary value of X and asserts that the output lacks it, as N-16 does for every log line; with no such test it is a finding, not a fact. List each claim in your "## Review" comment as reproduced or not. \`git -C ${WT(t)} status --porcelain\` must print nothing before STEP 3, so no mutation reaches the review's commit.

STEP 3 — fix every finding you verify as real; for each one you reject, say why. If you changed files, re-run the gate above into ${gateLog} (at most twice) and keep it green. Untick any acceptance box that is not actually met (${TICK(t, 'untick')}). Post one comment headed "${heading}" on issue #${t.issue} (both axes' findings, what you fixed, what you skipped and why, decisions upheld or reversed). Commit with subject "${subject} <what changed>" (a review with no code change commits nothing; say so). The issue stays open whatever you tick or untick: the landing closes it (#100).
A human-owned decision of your own: same rule as the implementer, weigh it and record it in a comment headed "## Decisions taken", or hand it over in a comment headed "## Status note" plus \`cd ${REPO} && gh issue edit ${t.issue} --remove-label ready-for-agent --add-label ready-for-human\` and outcome needs-human when it is not yours to take. Cannot get green: a "## Status note" comment, \`cd ${REPO} && gh issue edit ${t.issue} --remove-assignee @me\`, commit what exists, return failed.

${REQUEST_ROUTE(t)}

Return outcome, headSha, findingsFixed, findingsSkipped (with reasons), summary, question ("" if none), changeRequests (each change request the route above filed, queued or added an edge to, held changes included; [] if none), changedFiles (after your commit, every path \`git -C ${WT(t)} diff --no-renames --name-only ${fork} HEAD\` prints: the files this branch changed, which the integrate step locks so that two tickets that changed one file integrate one after the other, #279; --no-renames lists both sides of a rename, where git's default lists only the new path and would leave the old one unlocked).`
}

// A resumed lane whose work is already on the run branch (#712). On 2026-11-01, after two resumes, #677's merge
// 02d755d was on the branch while its result read "skipped": its lane's STEP 0 found no "Task" commit outside the run
// branch, since the run branch held them all, so it re-forked from a tip holding its own merge and saw head equal to
// fork. #634's merge fd8c797 was on the branch while its result read "failed": its integrate agent had died before the
// gate finished, and the replayed one took the run branch's latest merge, #553's 1435e21, for its own, and judged that.
// So before a lane implements a ticket the probe asks git whether its work is already in, and a ticket whose merge is
// there skips implement and review and goes to the gate alone. A resume replays the cached prefix of agent calls and
// runs the rest live (the Workflow tool's resume), so the probe is asked per ticket, just before its implement: a
// probe asked once at the start would be replayed from the first attempt, when nothing had merged.
// <merge>, the ticket's own merge on the run branch: the oldest first-parent merge since the run base that holds the
// branch, never the latest, which is another ticket's once a later merge has landed on it.
const MERGE_OF = (branch, dir = INT_WT, head = 'HEAD') => `the first sha \`git -C ${dir} rev-list --first-parent --merges --reverse ${BASE}..${head}\` prints for which \`git -C ${dir} merge-base --is-ancestor ${branch} <that sha>\` succeeds`
const probePrompt = (t) => `Resume probe for ticket ${t.n} (task ${t.id}, issue #${t.issue}), before its lane implements it (#712): is its work already on ${INT_BRANCH}, from an earlier attempt of this run? Read only: no checkout, no worktree, no commit, no gh call, and write no file.
1. \`git -C ${REPO} rev-parse -q --verify refs/heads/task/${t.id}-${t.slug}\`. If it prints nothing, the branch does not exist: return merged false.
2. The work is on the run branch only when both hold: \`git -C ${REPO} merge-base --is-ancestor task/${t.id}-${t.slug} ${INT_BRANCH}\` succeeds, and \`git -C ${REPO} log ${BASE}..task/${t.id}-${t.slug} --format=%s\` prints a subject starting "Task ${t.id}:". So a branch forked from the run branch with no commit of its own yet, and an earlier night's branch already on main, are not merged. Otherwise return merged false.
3. When both hold, mergeSha is ${MERGE_OF(`task/${t.id}-${t.slug}`, REPO, INT_BRANCH)}, and subject is \`git -C ${REPO} log -1 --format=%s <mergeSha>\`. When no merge holds the branch (it reached ${INT_BRANCH} some other way), return merged false and say so in notes.
Return merged, mergeSha and subject ("" when not merged), and notes (what each command printed, in a line).`
// The live read (#721). A resume (resumeFromRunId) replays collect's cached answer, so tonight's statuses are the
// first launch's: on 2026-11-01 #544 and #562 were each dispatched for implement three times after an earlier launch's
// lane had relabelled them ready-for-human, and each lane stopped on the same status note. So, after the resume probe
// and just before its implement, a ticket's labels are read live, for the reason the probe is asked there (#712): a
// read asked once at the start would itself be replayed from the first attempt. The script judges what it prints.
const livePrompt = (t) => `Live labels for ticket ${t.n} (task ${t.id}, issue #${t.issue}), before its lane implements it (#721): collect read it ready-for-agent, and a resumed run replays that snapshot. Read only: this one gh call, no other command, no gh write, and write no file.
  cd ${REPO} && gh issue view ${t.issue} --json state,labels,assignees --jq '{state, labels: [.labels[].name], assignees: [.assignees[].login]}'
Return state, labels and assignees exactly as it prints them, and notes "". Judge nothing: the script decides from them. When gh fails, return state "UNREAD", labels [], assignees [], and notes its last line of error.`
// The live verdict (#721): proceed only on an open issue labelled ready-for-agent and not ready-for-human, as collect's
// own precedence reads the labels. A closed issue settles as met, as the implementer's closed case does (#108). An
// assignee is reported, never judged: every session posts under one account, so a resumed lane's own claim reads as
// anyone else's. A read that died or that the script cannot parse fails the ticket (CODING_STANDARDS.md, "A check
// fails closed"). Returns {go}, {closed}, {status, why} for a ticket relabelled since collect, or {fail}.
const liveRule = (live) => {
  if (!live) return { fail: 'the live read of its labels died, so whether it is still ready-for-agent is unknown (#721)' }
  const labels = Array.isArray(live.labels) ? live.labels : null
  if (!labels || !Array.isArray(live.assignees) || !['OPEN', 'CLOSED'].includes(live.state)) return { fail: `the live read of its labels gave no state or label list: ${live.notes || 'no notes'} (#721)` }
  if (live.state === 'CLOSED') return { closed: true }
  const status = labels.includes('ready-for-human') ? 'ready-for-human' : labels.includes('needs-triage') ? 'needs-triage'
    : labels.includes('ready-for-agent') ? 'ready-for-agent' : 'unlabelled'
  if (status === 'ready-for-agent') return { go: true }
  const who = live.assignees.length ? `, assigned to ${live.assignees.join(', ')}` : ''
  return { status, why: `relabelled since collect: its live labels are ${labels.length ? labels.join(', ') : 'none'}${who}, so no lane builds it (#721)` }
}
// The gate alone (#712): the ticket's merge is already on the run branch, so nothing merges and nothing is fixed. A
// pass already recorded on a head holding the merge stands, since each integrate judges its merge alone against its
// first parent (#629); otherwise the gate runs once. A red gate resets the branch only when nothing has been built on
// the merge: a merge with later merges on it stays, unverified, and the closing check and the landing's CI judge it.
const GATE_ALONE = (t, merge) => `THE GATE ALONE (#712), for ${merge}, ${t.id}'s merge, already on ${INT_BRANCH}. Merge, resolve and fix nothing.
a. Recorded: if the first line of ${LOG}/${t.id}-integrate.txt is "HEAD=<h>", its last line starts "check: pass:", and both \`git -C ${INT_WT} merge-base --is-ancestor ${merge} <h>\` and \`git -C ${INT_WT} merge-base --is-ancestor <h> HEAD\` succeed, the gate passed on an earlier attempt: do not run it again; return ok true, ran false, headSha <h>.
b. Otherwise run it once, judged against <old>, the merge's first parent, \`git -C ${INT_WT} rev-parse ${merge}^1\`. In the command below, write <old>'s 40-character sha where it says <old>, and nothing else changes: in bash, \`<old>\` itself is a redirect from a file named old.
${GATE({ dir: INT_WT, log: `${LOG}/${t.id}-integrate.txt`, kind: 'integration, the merge already in', fork: '<old>', port: PORT(t.n) })}
Green: return ok true, ran true, headSha the sha after "HEAD=" on the log's first line.
Red: read \`git -C ${INT_WT} log --format=%s ${merge}..HEAD\`. When it prints nothing, or only "Refresh the generated roadmap blocks after merging ${t.id}", nothing is built on the merge: \`git -C ${INT_WT} reset --hard <old>\`, and notes say so. Otherwise later merges sit on it, so reset nothing: notes begin "the merge stays on ${INT_BRANCH}, unverified: later merges sit on it." Either way notes quote the log's last line unchanged, and you return ok false, ran true, headSha "".`
const gatePrompt = (t, probe) => `Gate ticket ${t.n} (task ${t.id}, issue #${t.issue}), whose merge is already on ${INT_BRANCH} (#712). You are the only integrator running.
${HOUSE}

Integration worktree ${INT_WT} (branch ${INT_BRANCH}). The resume probe found task/${t.id}-${t.slug} on ${INT_BRANCH}, merged by ${probe.mergeSha} ("${probe.subject}"), so its lane skipped implement and review.
STEP 0 — durable state: if \`git -C ${INT_WT} rev-parse -q --verify MERGE_HEAD\` succeeds, \`git -C ${INT_WT} merge --abort\`. If \`git -C ${INT_WT} merge-base --is-ancestor ${probe.mergeSha} HEAD\` fails, the merge is not on the branch the worktree holds: change nothing, and return ok false, ran false, headSha "", notes "${probe.mergeSha} is not on ${INT_BRANCH} at <HEAD>".
${GATE_ALONE(t, probe.mergeSha)}

Return ok, ran, mergeSha (${probe.mergeSha}), headSha, lastLine (the last line of ${LOG}/${t.id}-integrate.txt, unchanged; "" when no gate ran or was on record) and notes. The script judges the gate from lastLine (#1469), so never return while the check is still running.`

// How an integrate agent's notes open when tools/landing_subjects.py --subject-for chose no subject (#1052): no merge
// was made and no gate ran, so the log must not call it a red gate.
const NO_SUBJECT = 'no subject: '
const integratePrompt = (t, impl, rev, retry) => `Integrate ticket ${t.n} (task ${t.id}, issue #${t.issue}) into ${INT_BRANCH}. You are the only integrator running.
${HOUSE}
${retry ? `
This is the retry (#136, #279): the first merge of ${impl.branch} stopped on a conflict, the ticket went back to its lane, and its branch has since back-merged ${INT_BRANCH} and resolved it in ${WT(t)}, with the check green there, and passed a second review. A conflict now is not resolved again: it is reported, not merged, and the ticket fails.
` : ''}
Integration worktree ${INT_WT} (branch ${INT_BRANCH}). Task branch ${impl.branch}. Partial row: ${impl.complete ? 'no' : 'yes — outstanding: ' + impl.outstanding}.
The implementer's summary: ${impl.summary}
The reviewer's summary: ${rev.summary}
Findings the review fixed: ${(rev.findingsFixed || []).join(' | ') || 'none'}.
These, the task branch's own commit messages and the gate logs under ${LOG} are the merge body's sources.${impl.complete ? '' : ` For the "Outstanding test ids:" line, read the issue body's acceptance list alone: \`cd ${REPO} && gh issue view ${t.issue} --json body --jq .body | awk '/^## /{p=($0 ~ /^## Acceptance/)} p'\`; an unticked box naming a test id is outstanding.`}

STEP 0 — durable state: if \`git -C ${INT_WT} rev-parse -q --verify MERGE_HEAD\` succeeds, \`git -C ${INT_WT} merge --abort\`. If \`git -C ${INT_WT} merge-base --is-ancestor ${impl.branch} HEAD\` succeeds, the merge is already in, and STEP 1 and STEP 2 do not run: <merge> is ${MERGE_OF(impl.branch)}, never the run branch's latest merge, which may be another ticket's (#712). Follow THE GATE ALONE below for <merge>, and return what it returns, with mergeSha <merge>, conflictFiles [], lastLine as the return line below gives it, and old, redHead and reach "", so a red gate there is never re-run or reset by the script.
${GATE_ALONE(t, '<merge>')}

STEP 1 — merge. Record old=\`git -C ${INT_WT} rev-parse HEAD\`. ${impl.complete ? `The lane is complete, but its ticket is not its row (#388): before writing the message, ask the subject's head of the run branch as it stands, \`cd ${INT_WT} && python3 -I tools/landing_subjects.py --subject-for ${t.id} --ticket ${t.issue}\`. <head> is its last line after "landing-subjects: subject: ", taken as printed: "Merge task ${t.id}" when nothing more is owed; "Merge part of task ${t.id}" while an open part ticket declares itself part of the row, each named on a "landing-subjects: open part: " line; or "Merge tasks ${t.id} and <row>" when this ticket is the last open part of a row landed in part, which names the row (#388 Q6). The integration gate's tools/landing_subjects.py holds a full subject this question would not have given, so never write one it did not give. When it exits non-zero it chose no subject, and a full subject must not stand in for the answer it could not give (#871, #1052): write no message, merge nothing, leave ${INT_BRANCH} at <old>, and return ok=false, mergeSha "", conflictFiles [], headSha, old, redHead and reach "", and notes that begin "${NO_SUBJECT}" and quote its last line. The ticket fails at integrate, and its task branch stays for a later run to merge.\n` : ''}The merge message is the one docs/agents/landing-work.md "Land it" gives:
- subject "${impl.complete ? '<head>: <what landed>' : `Merge part of task ${t.id}: <what landed>`}"
- body: what was verified and how (the gate, the review's findings fixed), the line "Ticket: #${t.issue}" (ADR-0020 decision 4: the merge body cites the issue it came from, as #<n>, never by file path), ${impl.complete ? 'when <head> is a "Merge part of task" an "Outstanding:" line naming each open part ticket as "#<n>, part of <row>" and an "Outstanding test ids:" line reading "none on this ticket; each part ticket carries its own", ' : 'an "Outstanding:" line and an "Outstanding test ids:" line, '}then the attribution line the house rules name.
Write the message to ${LOG}/${t.id}-merge-message.txt first, with a quoted heredoc (\`cat > <that file> <<'EOF'\`), which replaces the file an earlier attempt at this ticket left there, where the Write tool refuses a file this session has not read (#109), then merge from that file: \`git -C ${INT_WT} merge --no-ff --no-edit -F ${LOG}/${t.id}-merge-message.txt ${impl.branch}\`. The message goes through the file, never on standard input: git merge reads no message from stdin (\`-F -\` fails with "could not read file '-'"), and the integrate agents of #155 and #194 each spent a retry on that (#231).
A conflict: list the conflicted files with \`git -C ${INT_WT} diff --name-only --diff-filter=U\`, then \`git -C ${INT_WT} merge --abort\`, and return ok=false, mergeSha "", and those paths in conflictFiles. Resolve nothing here: ${retry ? 'this was the one retry, so the ticket is reported with its files' : 'the script sends the ticket back to its lane, which resolves it in the ticket\'s own worktree, and retries once'} (#136, #279). Every other return has conflictFiles [].
Then run \`python3 -I tools/roadmap.py\` in ${INT_WT}; if it changed README.md or docs/roadmap.md, commit those two alone there, subject "Refresh the generated roadmap blocks after merging ${t.id}". The check below runs the roadmap check, and a lane forked from this tip cannot fix docs/roadmap.md from another owner's paths.

STEP 2 — the integrate step's local check, judged against the merge's first parent <old>, so the diff it judges is this merge and its roadmap refresh, not every merge since the run base (#629). The whole run is judged once, by the closing check after every lane has settled. In the command below, write <old>'s 40-character sha where it says <old>, and nothing else changes: in bash, \`<old>\` itself is a redirect from a file named old, and the check would never run.
${GATE({ dir: INT_WT, log: `${LOG}/${t.id}-integrate.txt`, kind: 'integration', fork: '<old>', port: PORT(t.n) })}
Red: first record what the script's re-run rule reads (#375), before anything moves: redHead is the sha after "HEAD=" on the first line of ${LOG}/${t.id}-integrate.txt, and <merge> is STEP 1's merge commit (\`git -C ${INT_WT} rev-list --merges --first-parent -n 1 <redHead>\`). Run \`cd ${INT_WT} && python3 -I tools/test_reach.py --log ${LOG}/${t.id}-integrate.txt --base <old> --head <merge>\` and return the one line it prints on standard output, unchanged, as reach; when it exits non-zero, reach is "" and notes quote its last line of standard error. It judges which failed test projects the ticket's merge could reach; you judge nothing from it. Then \`git -C ${INT_WT} reset --hard <old>\` and return ok=false with the failing lines, old and redHead. Do not fix code here, and re-run nothing: whether the failed projects are re-run is the script's decision, made after you return.

Return ok, mergeSha (the merge commit, or "" on failure), notes, conflictFiles, headSha (when green, the sha after "HEAD=" on the first line of ${LOG}/${t.id}-integrate.txt, the head the gate passed on; "" otherwise), old (<old> of STEP 1; "" when the merge was not made), redHead and reach (as the red path says; "" when the gate was green or never ran), and lastLine (the last line of ${LOG}/${t.id}-integrate.txt, unchanged, whenever the gate ran or THE GATE ALONE found it on record; "" when no gate ran). The script judges the gate from lastLine (#1469): a merge whose lastLine does not start "check: pass:" is not kept, so never return while the check is still running.`

// A gate red on test projects the ticket's change cannot reach (#375). On 2026-10-24 #305 changed Python under
// tools/bench/ alone and was reset because 30 Spactl.Tests tests failed with #373's RefResolutionException, as #150
// was the night before. The script re-runs such projects once, alone, here, under the integration lock the red
// integrate held, so nothing merges between them. tools/check.sh stops at its first failure, so a gate red on the
// suite never ran the smoke test, the image, Terraform or the companions: after the projects pass, the check runs
// again with --skip-tests, and the gate counts as passed only when that is green too.
const rerunLog = (t, project) => `${LOG}/${t.id}-rerun-${project.replace(/[^A-Za-z0-9._-]+/g, '_')}.txt`
const rerunPrompt = (t, impl, red, projects) => `Re-run, once and alone, the test projects that failed the integration gate of ticket ${t.n} (task ${t.id}, issue #${t.issue}) on ${INT_BRANCH}. You are the only integrator running: the integration lock the gate held is held for you (#375).
${HOUSE}

Integration worktree ${INT_WT} (branch ${INT_BRANCH}). Task branch ${impl.branch}. Its merge's gate, ${LOG}/${t.id}-integrate.txt, failed on the tests, and the integrate step reset ${INT_BRANCH} to ${red.old}. tools/test_reach.py judged every failed project to lie outside the reference closure of the files the merge changed: ${projects.join(', ')}. So each is re-run once, alone, on the head the gate ran, ${red.redHead}. The merge stays only when each passes and the rest of the check, which never ran after the suite failed, passes too.

STEP 0 — durable state. Read HEAD=\`git -C ${INT_WT} rev-parse HEAD\`. If it is ${red.redHead}, the first line of ${LOG}/${t.id}-rerun.txt is "HEAD=${red.redHead}" and its last line starts "check: pass:", the re-run is done: go to STEP 4. If it is ${red.redHead} otherwise, go to STEP 2. If it is neither ${red.old} nor ${red.redHead}, the run branch moved under the lock: change nothing and return ok=false with notes "re-run failed: ${INT_BRANCH} is at <HEAD>, not ${red.old}".
STEP 1 — \`git -C ${INT_WT} reset --hard ${red.redHead}\`: the merge, and the roadmap commit if one followed it, back as the gate ran them.
STEP 2 — each project alone, once: one Bash call per line, each with a 600000 ms timeout, in this order:
  ${projects.map((p) => `cd ${INT_WT} && dotnet test --project ${p} --ignore-exit-code 8 > ${rerunLog(t, p)} 2>&1; echo "exit=$?"`).join('\n  ')}
A project passed when its exit is 0. Run no other project, and never run a project a second time: a project that fails again is the answer.
STEP 3 — only when every project passed, the rest of the check:
The rest of the check is judged against ${red.old}, the merge's first parent, as the red check was (#629): the same merge's diff, so it earns no companion the first check did not run.
${GATE({ dir: INT_WT, log: `${LOG}/${t.id}-rerun.txt`, kind: 'integration, the suite skipped', fork: red.old, port: PORT(t.n), skipTests: true })}
STEP 4 — the verdict. Green, every project passed and the check's last line starts "check: pass:": the merge stays; mergeSha is \`git -C ${INT_WT} rev-list --merges --first-parent -n 1 HEAD\`. Red, any project failed again or the check is red: \`git -C ${INT_WT} reset --hard ${red.old}\`, and notes begin "re-run failed: " and name each project that failed again with its log, or quote the check's last line. Do not fix code here.
STEP 5 — record it on the issue: one comment headed "## Flake at integrate" (\`cd ${REPO} && gh issue comment ${t.issue} --body-file - <<'EOF' ... EOF\`): each project, its re-run log and whether it passed alone; the first gate's log ${LOG}/${t.id}-integrate.txt; the skip-tests log ${LOG}/${t.id}-rerun.txt and its last line, or that it did not run; and whether the merge stayed or the re-run failed and ${INT_BRANCH} was reset to ${red.old}.

Return ok, mergeSha ("" when red), headSha (${red.redHead} when green, "" otherwise), notes, lastLine (the last line of ${LOG}/${t.id}-rerun.txt, unchanged; "" when STEP 3 did not run) and projects (one per project above: project, log, passed). The script keeps the merge only on a lastLine that starts "check: pass:" (#1469), so never return while the check is still running.`

// Stopping a check started detached (#1469), its process tree from the pid file beside its log; nothing when it is gone.
const STOP_CHECK = (pidFile) => `\`P=$(cat ${pidFile} 2>/dev/null); kt(){ for c in $(pgrep -P $1); do kt $c; done; kill -TERM $1 2>/dev/null; }; [ -n "$P" ] && kill -0 $P 2>/dev/null && kt $P; echo "pid=$P"\``

// The script keeps a re-run's merge on its own reading of the answer (#397): every failed project recorded as passed
// alone, on the gate's head. When it keeps none although the re-run agent answered ok, or the agent died, the merge
// may still be on the run branch, so this agent puts the branch back to the old head, inside the same lock, before
// another ticket merges on top of a merge the run reports failed.
const resetPrompt = (t, red, why) => `Put ${INT_BRANCH} back to the head it had before ticket ${t.n}'s merge (task ${t.id}, issue #${t.issue}). You are the only integrator running: the integration lock the gate held is held for you (#375, #397).
${HOUSE}

Integration worktree ${INT_WT} (branch ${INT_BRANCH}). The merge's gate, ${LOG}/${t.id}-integrate.txt, failed on test projects the change cannot reach, and their re-run did not show each one passed alone on the gate's head ${red.redHead}: ${why}. So the script keeps no merge, and the re-run may have left it on ${INT_BRANCH}. Re-run, fix and judge nothing here.

STEP 0 — stop the re-run's check if it still runs, so nothing builds in ${INT_WT} after you return (#1469): ${STOP_CHECK(`${LOG}/${t.id}-rerun.txt.pid`)}.
STEP 1 — if \`git -C ${INT_WT} merge-base --is-ancestor ${red.old} HEAD\` succeeds (it does when HEAD is ${red.old} itself), everything after ${red.old} is this ticket's merge and what followed it under the lock: \`git -C ${INT_WT} reset --hard ${red.old}\`. Otherwise change nothing, and return ok=false with notes "${INT_BRANCH} is at <HEAD>, which does not descend from ${red.old}".
STEP 2 — record it on the issue: one comment headed "## Flake at integrate: merge not kept" (\`cd ${REPO} && gh issue comment ${t.issue} --body-file - <<'EOF' ... EOF\`): why the script kept no merge (the reason above), that it overrides any "## Flake at integrate" comment the re-run posted, and whether ${INT_BRANCH} was put back to ${red.old}, found there, or left where it was.

Return ok (true when ${INT_BRANCH} is at ${red.old} on return), head (\`git -C ${INT_WT} rev-parse HEAD\` on return) and notes.`

// Putting the run branch back after an integrate that made a merge and returned with no verdict from its gate (#1469):
// the check may still be running in the integration worktree, so it is stopped first, or the next merge's check would
// run beside it there. The script keeps no merge it has no verdict for.
const unverifiedResetPrompt = (t, out, why) => `Put ${INT_BRANCH} back to the head it had before ticket ${t.n}'s merge (task ${t.id}, issue #${t.issue}). You are the only integrator running: the integration lock the gate held is held for you (#1469).
${HOUSE}

Integration worktree ${INT_WT} (branch ${INT_BRANCH}). The integrate step merged ${out.mergeSha || 'the ticket'} on ${out.old} and returned without a verdict from its gate, ${LOG}/${t.id}-integrate.txt: ${why}. So the script keeps no merge. Re-run, fix and judge nothing here.

STEP 0 — stop the check if it still runs, so nothing builds in ${INT_WT} after you return: ${STOP_CHECK(`${LOG}/${t.id}-integrate.txt.pid`)}.
STEP 1 — if \`git -C ${INT_WT} merge-base --is-ancestor ${out.old} HEAD\` succeeds (it does when HEAD is ${out.old} itself), everything after ${out.old} is this ticket's merge and what followed it under the lock: \`git -C ${INT_WT} reset --hard ${out.old}\`. Otherwise change nothing, and return ok=false with notes "${INT_BRANCH} is at <HEAD>, which does not descend from ${out.old}".
STEP 2 — record it on the issue: one comment headed "## Integration gate: no verdict" (\`cd ${REPO} && gh issue comment ${t.issue} --body-file - <<'EOF' ... EOF\`): that the gate's log ended with no verdict line (quote its last line, or say it was empty), whether a running check was stopped, and whether ${INT_BRANCH} was put back to ${out.old}, found there, or left where it was.

Return ok (true when ${INT_BRANCH} is at ${out.old} on return), head (\`git -C ${INT_WT} rev-parse HEAD\` on return) and notes.`

// The closing check (#629 Q15, Q18). Each integrate step's local check judges its merge alone, against the merge's
// first parent, which gives up one proof: that a later merge did not break a companion an earlier merge earned without
// earning it itself. The lanes run in parallel, so which merge is last is unknown until every lane has settled; this
// check, run once then, restores that proof against the run base. It cannot name the merge that broke it, every merge
// passed its own check, and CI's run on the landing pull request is the binding proof, so a red one is reported and
// nothing is reset or held.
const closingPrompt = () => `Run the closing check of the ${DATE} run on ${INT_BRANCH}: every lane has settled, and each merge's own check judged that merge alone against its first parent (#629), so this one check judges the whole run against the run base ${BASE}, once. No other agent is working in the integration worktree.
${HOUSE}

Integration worktree ${INT_WT} (branch ${INT_BRANCH}). Change nothing in it: commit, merge, reset, fix and re-run nothing. A red verdict is reported, not acted on, and every merge stays: each passed its own check, this one cannot name the merge that broke it, and CI's run on the landing pull request is the binding proof (#629 Q18).

STEP 0 — durable state: if the first line of ${CLOSING_LOG} is "HEAD=" followed by \`git -C ${INT_WT} rev-parse HEAD\`, and its last line starts "check: pass:" or "check: fail:", the check already ran on this head: go to STEP 2.
STEP 1 — the closing check, judged against the run base:
${GATE({ dir: INT_WT, log: CLOSING_LOG, kind: 'closing, judged against the run base', fork: BASE, port: CLOSING_PORT })}
Run it once: red or green, it is not repaired or re-run.
STEP 2 — read the log: headSha is the sha after "HEAD=" on its first line, and lastLine its last line, unchanged.

Return ok (true only when lastLine starts "check: pass:"), headSha, lastLine and notes (when the check failed to run, what stopped it).`

// A conflict at integrate (#136): the ticket goes back to its lane (#279), where its branch back-merges the run
// branch in its own worktree and resolves it there, so the integration worktree never holds a half-resolved merge.
// The integration lock is released meanwhile, so other tickets integrate; the files this ticket changed stay
// locked, so no ticket that changed one of them merges under the resolve, and a conflict on the retry fails it.
const resolvePrompt = (t, impl, rev, files, verified) => `Resolve a merge conflict for ticket ${t.n} (task ${t.id}, issue #${t.issue}, ${t.url}) so it can integrate into ${INT_BRANCH}. Unattended overnight. The ticket is back in its lane (#279): ${INT_BRANCH} may move while you work, though no ticket that changed one of this branch's files merges until this one has integrated or failed; the retry merges once, after a second review, and a conflict then fails the ticket.
${HOUSE}

Worktree ${WT(t)}, branch ${impl.branch}, fork point ${impl.forkSha}. Merging it into ${INT_BRANCH} stopped on a content conflict in: ${files.join(', ')}.
The implementer's summary: ${impl.summary}
The reviewer's summary: ${rev.summary}

STEP 0 — durable state: tip=${verified || BASE}, ${verified ? `the head of ${INT_BRANCH} whose integration gate last passed` : `the run base, since no integration gate has passed in this run (#665)`}. Take it, not \`git -C ${REPO} rev-parse ${INT_BRANCH}\`: outside the integration lock the branch may hold a merge whose gate is still running, and a red gate resets it away (#279). If \`git -C ${WT(t)} merge-base --is-ancestor <tip> HEAD\` succeeds, the back-merge is in: skip to STEP 2. In every case before=${rev.headSha}, the reviewed head the ticket arrived with, so a reset below undoes the back-merge and every resolution commit even on a resumed run. If \`git -C ${WT(t)} rev-parse -q --verify MERGE_HEAD\` succeeds, a back-merge is under way: continue it at STEP 1's resolution.
STEP 1 — the back-merge. \`git -C ${WT(t)} merge --no-ff ${verified || BASE}\`. For each conflicted file (\`git -C ${WT(t)} diff --name-only --diff-filter=U\`), read both sides and what the run branch landed there since the fork (\`git -C ${WT(t)} log --oneline ${impl.forkSha}..<tip> -- <file>\`), and keep both intents: the ticket's change and every change the run branch already holds. Never take one side whole when the other changed lines this ticket did not. A conflict in the generated blocks of README.md or docs/roadmap.md takes the run branch's side, then \`python3 -I tools/roadmap.py\` in ${WT(t)} regenerates them. Commit the merge with subject "Merge ${INT_BRANCH} into ${impl.branch}: resolve <files>", a body saying how each file was resolved, and the attribution line. If a file cannot be resolved without deciding something the ticket did not (a human-owned choice, another owner's change to undo), \`git -C ${WT(t)} merge --abort\` and return "unresolved" with why.
STEP 2 — the check, against the run branch's tip that was merged in, so the diff judged is this ticket's change and its resolution:
${GATE({ dir: WT(t), log: `${LOG}/${t.id}-resolve.txt`, kind: 'task', fork: '<tip>', port: PORT(t.n) })}
  Red: fix the resolution only (never the ticket's own behaviour) and re-run, at most two runs in total. Still red: \`git -C ${WT(t)} reset --hard <before>\` and return "unresolved" with the failing lines.
STEP 3 — record it on the issue: one comment headed "## Conflict at integrate" (\`cd ${REPO} && gh issue comment ${t.issue} --body-file - <<'EOF' ... EOF\`): the files, how each was resolved or why it was not, the back-merge's sha, and the check's last line.

Return outcome "resolved" or "unresolved", headSha (\`git -C ${WT(t)} rev-parse HEAD\`), tip (the <tip> sha of STEP 0, the run branch's tip the back-merge took in; "" when unresolved), notes (the files and how each was resolved, or why not).`

// The summary a grill returns when an earlier night already asked its questions (#487): the run's reasons read it to
// say carried rather than grilled on paper, and the report reads it to leave those questions out of tonight's count.
const CARRIED_GRILL = 'carried from an earlier night, not re-grilled'
// A grill on a change request (#436 Q9; #421 Q5) drafts a decision and asks no numbered question: only Adam's
// decision comment authorises a request, so the standing answer does not apply and nothing is pre-accepted. Its
// draft opens with its heading, never with "Decision:", which would read as Adam's decision to the integrator lane
// and to .github/steering.py alike, since every session posts under his account (#436 Q1).
const DRAFT_HEADING = '## Draft decision'
const requestGrillPrompt = (t, context) => `Grill change request ${t.n} (task ${t.id}) on paper for Adam: issue #${t.issue}, ${t.url}, labelled change-request. Adam is asleep and decides it tomorrow, on the request itself.
${context ? `Context from tonight: ${context}\n` : ''}
STEP 0, do not draft twice. Read the issue once with its comments' times: \`cd ${REPO} && gh issue view ${t.issue} --json title,body\` and ${COMMENTS_WITH_TIMES(t)}. ${DECISION_COMMENT}; a draft is a comment whose first line is "${DRAFT_HEADING}". If a draft or a decision comment already exists, carry it and write nothing: return questions [], changeRequests [], adrCandidates [], draftDecision the latest draft's html_url ("" when there is none), decided the first line of the latest decision comment ("" when there is none), and summary "carried from an earlier night, not re-drafted". Only when context from tonight is given above and it shows that the existing draft or decision cannot be built as written do you draft again below; you never edit a posted draft, since the integrator lane stops on a draft edited after Adam accepted it.

The standing answer does not apply to a change request: write no "Answer:" line and no numbered question. The draft is a recommendation, and it decides nothing.

Follow ${SKILLS}/grill-with-docs/SKILL.md (read it; it is not callable): ${skill('grilling')}, then ${skill('domain-modeling')}. Run the design tree ON PAPER, adopting each recommendation provisionally to reach the next round, until the frontier is empty and nothing is silently assumed. Facts are your job: read the repo (${REPO}: the plan, contracts/, docs/adr/, GLOSSARY.md, the code, \`git log\`), never guess.

Write ONLY to issue #${t.issue}, as two comments in this order (\`cd ${REPO} && gh issue comment ${t.issue} --body-file - <<'EOF' ... EOF\`, the heading as the first line of each), and to disk nothing but the route's request bodies under ${LOG}/:
- "## Grilling record": every round, in order.
- "${DRAFT_HEADING}": its first line is that heading, never "Decision:". The two lines after it are the draft's, as docs/agents/tracker-policy.md gives them (#442 Q43): "Proposed decision: accept|accept with changes|decline", then "Proposed ADR: yes|no" (with the title \`ADR draft: <title>\` of the ADR it would need when yes, by docs/adr/README.md's threshold). Then "Not a decision: Adam accepts it with \`Decision: accept as drafted <this comment's URL>\`.", then the change as it would land, each steering paragraph quoted whole.
Post no numbered questions and no glossary or ADR proposal comment: the ADR call lives in the draft's ADR line, and a glossary term the draft needs is a change request of its own, filed by the change-request route below (#436 Q9). Never write a comment that begins "Confirm" or "Decision:" (docs/agents/tracker-policy.md). Edit nothing in the repo; do not run dotnet; do not edit the body, the labels (ready-for-human stays) or the assignees.

${REQUEST_ROUTE(t)}

Return questions [], changeRequests (each change request the route above filed, queued or added an edge to; [] if none), adrCandidates [], draftDecision (the html_url of the draft you posted), decided ("", since a decision found in STEP 0 is carried), and a 2-sentence summary.`

const grillPrompt = (t, context) => t.changeRequest ? requestGrillPrompt(t, context) : `Grill ticket ${t.n} (task ${t.id}) on paper for Adam: issue #${t.issue}, ${t.url}. Adam is asleep and will answer in bulk tomorrow.
${context ? `Context from tonight: ${context}\n` : ''}
STEP 0, do not grill twice. Read the issue once: \`cd ${REPO} && gh issue view ${t.issue} --json title,body,comments\` (the body is the spec; the comments are the record). If a comment headed "## Questions for Adam" already exists and no context from tonight is given above, it was grilled on an earlier night: return its existing questions (q, recommendation), changeRequests [], adrCandidates read from the "## Proposed glossary / ADR" comment, draftDecision "", decided "", summary "${CARRIED_GRILL}", and write nothing. Only an issue with no such comment, or one with context from tonight, is grilled below.

${STANDING ? `ADAM'S STANDING ANSWER, granted for this run (${DATE}): he accepts your recommendation on every question it covers, and it covers every question but one kind (#965): a human-owned decision the plan cannot settle, one whose choice would contradict a frozen contract or an accepted ADR, or whose alternatives nothing in the plan, contracts/ or docs/adr/ gives ground to weigh, while the choice is hard to reverse. A change request is the other kind it leaves out, and it is never a question here: it goes by the change-request route below (#436). A question the standing answer covers is pre-accepted: in later rounds treat its recommendation as decided rather than provisional. One it does not cover keeps the line "Answer: open", and to reach the next round you assume its recommendation provisionally and say so. A pre-accepted answer is provisional until Adam confirms it on the Overnight issue (docs/agents/tracker-policy.md).` : "NO STANDING ANSWER was granted for this run. Under each question write the line \"Answer: open\". To reach the next round, assume your recommendation provisionally and say so; nothing is decided until Adam answers."}

Follow ${SKILLS}/grill-with-docs/SKILL.md (read it; it is not callable): ${skill('grilling')}, then ${skill('domain-modeling')}.
Run the design tree ON PAPER, because nobody can answer: write round 1 in the grilling format (numbered ❓ question with its options, ➡️ your recommendation), ADOPT each recommendation as decided when a standing answer was granted, and as provisional when not (the rule above), recompute the frontier, write the next round; stop when the frontier is empty and nothing is silently assumed. Facts are your job: read the repo (${REPO}: the plan, contracts/, docs/adr/, GLOSSARY.md, the code, \`git log\`), never guess and never ask Adam a fact. Decisions are Adam's: every one goes in the questions.
Domain modelling: challenge the ticket's terms against GLOSSARY.md, sharpen fuzzy ones, test them on concrete scenarios, cross-check the code.

A glossary term the ticket needs is a change request (#411 Q7, #436 Q10), filed by the change-request route below, blocking this ticket only when it cannot be built without the term.

Write ONLY to issue #${t.issue}, as three comments in this order (\`cd ${REPO} && gh issue comment ${t.issue} --body-file - <<'EOF' ... EOF\`, the heading as the first line of each), and to disk nothing but the route's request bodies under ${LOG}/:
- "## Grilling record": every round, in order.
${STANDING ? `- "## Questions for Adam": numbered Q1..Qn in the order they stand in the comment, each worded so "yes" accepts your recommendation. The full form only for the questions the standing answer does not cover, first: each as "**Q<n>.**" and the question, "Recommended:" your recommendation, "Why:" a one-line why, and the line "Answer: open". Then the questions it covers, pre-accepted, in one table under the heading "${PRE_HEADING}", with the line "${PRE_LINE}" between the heading and the table, the columns "${PRE_COLUMNS}", and one row each: its number as "**Q<n>.**", then "(#${t.issue} Q<n>)" with the same number, the question in one sentence, and the recommendation in one sentence. A row has no why: it is in the "## Grilling record". Escape a | inside a cell as \\|. Leave the table out when the standing answer covers no question, and the full form out when it covers every one.` : `- "## Questions for Adam": numbered, each worded so "yes" accepts your recommendation, each with the recommendation, a one-line why, and its "Answer:" line as the standing-answer rule above dictates.`}
- "## Proposed glossary / ADR": under "Glossary", each change request you filed, found or queued for a term, by number (by title when queued); under "ADR candidates", only those where all three of domain-modeling's criteria hold. Title each candidate \`ADR draft: <title>\`, cite it by that title, and leave its number to the session that commits it, which takes the next free one then, even though domain-modeling's ADR format numbers one: a scripted session drafts an ADR and never commits one (ADR-0021 decision 4; docs/adr/README.md).
Edit nothing in the repo, GLOSSARY.md and docs/adr/ included, even though domain-modeling says to update inline: a glossary term or an ADR is a steering change, and a steering change rests on a decision. A term goes by the change-request route, which Adam decides on the request; an ADR candidate goes in the comment above. Never write a comment that begins "Confirm" or "Decision:" (docs/agents/tracker-policy.md). Do not run dotnet. Do not edit the body, the labels (ready-for-human stays) or the assignees.

${REQUEST_ROUTE(t)}

Return the questions (q, recommendation), changeRequests (each change request the route above filed, queued or added an edge to; [] if none), adrCandidates, draftDecision "", decided "", and a 2-sentence summary.`

// The report's ticket table (#971): one row per ticket the run touched, read back by tools/retro_record.py
// report for the morning's Verify and hand-over and for the retro, which also read the earlier nights' shape.
const TICKET_COLUMNS = '| Ticket | Title | Lane | Outcome | Branch | Head | Morning step |'
const TICKET_OUTCOMES = 'integrated, claimed, failed, grilled or carried'
// The landing order of the claimed branches, from their rows' Morning steps (#628).
const CLAIMED_ORDER = 'in the order the claimed rows\' Morning steps give: when none conflicts, after this pull request; when one does, the pull request its step names first lands first and the other back-merges main and is reviewed again on its new head'

const reportPrompt = (summary) => `Write the overnight report as one GitHub issue. Repo ${REPO}, base ${BASE}, integration branch ${INT_BRANCH} (worktree ${INT_WT}), gate logs in ${LOG}. The tickets are GitHub issues; "tickets" below lists each one's id, issue number and status, and every record a lane wrote tonight is a comment on its issue (\`cd ${REPO} && gh issue view <n> --json title,body,comments\`).
Run results (JSON): ${JSON.stringify(summary)}
The results JSON already holds what the lanes returned (#129): each grill's full questions (q, recommendation), changeRequests, adrCandidates, draftDecision and decided under results.<id>.grill, and each implementer's and reviewer's changeRequests under results.<id>.changeRequests (an integrated ticket keeps them as {implement, review}; any other keeps the stopping stage's list there) and results.<id>.impl.changeRequests wherever the implementer's result is kept. The run results' "changeRequests" already sorts the night's change requests into the five lists the Change requests section gives. Take them from there. Read an issue's comments only for what the JSON lacks: a "## Status note" question, the "## Decisions taken" alternatives, the "Decided by implementer" list in an "## Answer" comment and the review's verdict on them, or the records of a resumed run.

0. Run \`python3 -I tools/roadmap.py\` in ${INT_WT}; if it changed README.md or docs/roadmap.md, commit those alone there, subject "Refresh the generated roadmap blocks for the ${DATE} run's merges". That commit is integrator-only, so the per-commit ownership check holds. Nothing else is committed, and nothing is written into ${REPO} outside ${LOG}. Any file you write (a body, a measurement, a script) goes under ${LOG}/ and begins with \`report-\`; the session scratchpad your system prompt names is off limits, as it is to every agent of the run (#202).
1. The report issue, created once at the end of this step with \`cd ${REPO} && gh issue create --title "Overnight ${DATE}" --body-file - <<'EOF' ... EOF\` (no label, no parent; if an open issue titled "Overnight ${DATE}" already exists from a resumed run, edit its body with \`gh issue edit <n> --body-file -\` instead of creating a second). Its body holds no question text: the questions are comments, step 1b below (#104). The body, for Adam first thing in the morning:
   - first line: "Standing answer: ${STANDING_LINE}." Adam confirms pre-accepted answers with one comment on this issue beginning "Confirm", whose first sentence names the questions it covers, as in "Confirm Q1 to Q<last>, with the overrides below." where Q<last> is the last question's night-wide number; a bare "Confirm" covers no question, because the morning reads only that first sentence for them (ADR-0021 decision 2) (overrides as "Q<n>: <answer>" lines); until then they are provisional;
   - one line: N integrated, N partial, N skipped, N failed, N need you, N blocked;
   - Tickets (#971): the first section, under the heading \`## Tickets\`, the same text every night: one table holding each ticket's state once, so no section below walks the tickets again. One row per ticket the run touched (every ticket of the run results, and every claimed branch named below), with the header "${TICKET_COLUMNS}". Ticket is #<issue>; Title its title; Lane its owner lane, or "none" when no lane ran it; Outcome one of ${TICKET_OUTCOMES}, with a detail in parentheses where the word alone would mislead: "integrated (partial)" for a part merge, and for carried, why no lane finished it tonight, as in "carried (skipped)", "carried (blocked)", "carried (stopped)", "carried (needs you)", "carried (close in the morning)", "carried (foreground)" and "carried (outside)", and for a lane of the run results' "held" "failed (held on #<n>)", #<n> the request it is held on, or "failed (held on a queued request)" when that request was queued (#1470); Branch the task branch, and Head the task merge's short sha on ${INT_BRANCH} for an integrated row and the branch's tip for any other, each "none" where there is none (from \`git -C ${REPO} log --oneline ${BASE}..${INT_BRANCH}\`); Morning step what the morning must do for that ticket alone, in a few words, or "none" when the landing pull request covers it, as in "tick box 3 after the landing" or "close it". A foreground ticket's step names the issue it edits (#480): "edit #<m> in a foreground session", the #<m> its title or body names as the edit's target, as in "Apply Q4 of Overnight <date> to #248", or "target not named" when neither names one, so Adam opens one session for them. An outside ticket's step is "read #<issue>, then replace its triage label with ready-for-agent or ready-for-human" (#1995). A claimed row is a ticket whose branch or open pull request the run names and did not merge: for each open pull request, \`git -C ${REPO} merge-tree --write-tree ${INT_BRANCH} <its head>\`, its head being the headRefOid \`cd ${REPO} && gh pr view <n> --json headRefOid\` gives; git prints the merged tree's id on its first line, then, on a conflict, the conflicting files (https://git-scm.com/docs/git-merge-tree), and a head not among ${REPO}'s objects exits 1 as a conflict does, so a run whose first line is not a tree id, such as "not something we can merge", reads "not checked: <that line>", never "none conflict" and never a conflict. Its Morning step is "lands after this pull request; none conflict" when none conflicts, and when a file conflicts it says which pull request lands first and that the other back-merges main before its review and is reviewed again on its new head, since GitHub runs no CI on a pull request CONFLICTING with main, as #529 met on 2026-10-29 (#628), the conflicting files going under Exceptions. Escape a | inside a cell as \\|. The morning's Verify and hand-over and the retro read this table with \`python3 -I tools/retro_record.py report <body file> --title "Overnight ${DATE}"\`, so keep its header and cells in this form;
   - Exceptions (#971): under the heading \`## Exceptions\`, one paragraph for each ticket whose row needs more than its cells and whose need no section below holds, opening with its #<issue>: a claimed branch's conflicting files, a step too long for its cell, a row whose outcome needs its why; "none" under the heading when no row needs one;
   - Collect: will end partial (#228): the run results' "willEndPartial", the lane tickets collect flagged before any lane started, each as #<issue> with every reason it gives, and after each whether it did end partial; "none" when the list is empty and "forecastFailed" is "". When "forecastFailed" is not empty, the section says the forecast did not run and quotes it, never "none". This section comes before Conflicts at integrate, so the forecast reads as made before the lanes ran;
   - Conflicts at integrate (#136): every entry of the run results' "conflicts", each as #<issue>, its files and "resolved" (merged after the back-merge) or "unresolved" (reported, not merged), from its "## Conflict at integrate" comment; then the count of each; "none" when the list is empty;
   - Path waits (#665): every entry of the run results' "pathWaits", a ticket whose implement waited to start behind an earlier ticket of the night whose Touches paths overlap its own, or, where it or the ticket ahead has no readable Touches path, behind every ticket ahead of it in its lane's downstream-first order. Under its own heading \`### Path waits\`, the same text every night, one line per entry: #<issue>, the task, each ticket it waited behind as #<issue> with the paths the entry gives (as printed, "every path: ..." included), and its elapsed minutes, "minutes" as the entry gives it, or "not measured" when that is null; a predecessor whose "released" is not "" adds \`released: <its released, as printed>\` after its paths, the edge ended at its implement's committed diff rather than at its settle (#1385), and one whose "released" is "" waited until it settled and adds nothing; then the count and the total minutes, and the count of early releases, the length of the run results' "pathReleases", with one line per entry under it: #<issue>, the task, the ticket it was released from behind as #<behindIssue>, and its why as printed, a release made before the waiter's lane was free to take it included, which cost no wait; "none" under the heading when "pathWaits" and "pathReleases" are both empty. It claims no conflict saved: the waits are recorded so a later night can weigh them against its conflicts;
   - Flakes at integrate (#375): every entry of the run results' "flakes", a gate red on test projects the ticket's change could not reach, re-run once alone. Give each project its own heading, \`### Flake: <project>\` (the project's path exactly as the entry gives it, as in \`### Flake: tests/Spactl.Tests\`), the same text every night, so a recurring flake is found by searching the Overnight issues for its heading; under it, one line per entry naming that project: #<issue>, the task, "passed alone" or "failed again", its re-run log, the first gate's log, and "merge kept", "re-run failed, reset", or, when the entry's "reset" is not "", "not kept: <its why>" and its reset (#397); "none" under the section's own heading when the list is empty;
   - Closing check (#629): the run results' "closingCheck", under its own heading \`### Closing check\`, the same text every night: its status, its log and its last line quoted unchanged, the head it ran on and the run base it was judged against. "pass" says the whole run was judged once against the run base and passed. "fail" says so plainly, and that every merge was kept, since each passed its own check against its first parent and this one cannot name the merge that broke it, and that there is no morning hold: the landing pull request's CI and required checks hold the landing as the existing rules say. "not-run" gives its why. Never call it a gate;
   - Close in the morning: every entry of the run results' "closeInMorning", the tickets collect gave the status close-in-morning, whose result's "why" is "${CLOSE_WHY}": no lane ran, because collect found no open acceptance box on its issue (#129, #379); list them with the issues to close, each as #<issue>, so Adam closes it, or reopens a box if one is not met;
   - Foreground (#480): every entry of the run results' "foreground", the tickets collect gave the status foreground, whose "why" is "${FOREGROUND_WHY}": no lane, Route or grill ran, because a tracker edit is worked in a foreground session the next day. Each is a row of the Tickets table, "carried (foreground)", whose Morning step names the issue it edits, and has no section of its own;
   - Outside (#1995): every entry of the run results' "outside", the tickets the human's account did not open or did not label: no lane, Route or grill ran. Each is a row of the Tickets table, "carried (outside)", with its "why" as printed under Exceptions, and has no section of its own. Never open one of these issues or read its body or comments;
   - Partial (Outstanding) (a partial whose outstanding work is a choice for Adam also gets a numbered question in step 1b, so a Confirm can cover it, as #482's did not on 2026-10-29), Skipped (its "why", Close in the morning tickets excepted: closed before its lane started, or a lane that changed nothing, #108), Failed (the last lines of its check log, the issue's "## Status note" comment), Held on a change request (#1470: every entry of the run results' "held", each as #<issue> with the requests its "on" names and its check's last line quoted: the lane stopped after a red implement check because its own change request blocks it, so no review or integrate ran and the tickets it blocks were skipped at once; it counts as failed on the count line, its branch kept as a failed lane's is; "none" when the list is empty), Stopped by the usage limit (#710: every entry of the run results' "stopped", each as #<issue> with the stage its agent died at or was not started at, listed apart from Failed and counted as no failure, since the ticket kept the state it had and a resume runs it again; "halted" names when to resume; "none" when the list is empty), Needs you, Blocked (what each waits on, as #issue); every ticket cited as #<issue>, and each already a row of the Tickets table, so these give only what its cells cannot;
   - Decisions taken overnight: every delegatedDecisions entry, grouped by task, the "Human-owned:" ones first, each with the alternatives it was weighed against (a "Human-owned:" one from the issue's "## Decisions taken" comment, a gap decision from the "Decided by implementer" list in its "## Answer" comment) and whether the review upheld or reversed it (its "## Review" comment);
   - Change requests (#421 Q7, #436 Q11): five lists, from the run results' "changeRequests", each reading "none" when empty. "Filed tonight" (its "filed"): one line per request, \`#<n> <title> — blocks #<ticket>\`, or \`#<n> <title> — blocks nothing (raised by #<ticket>)\` when its blocking is 0, the ticket being the one whose lane, review or grill filed it. "Edges added to an existing request" (its "edges"): the same line form. A request whose "held" is true, in whichever list holds it, adds \`— held: #<ticket> stopped after its red implement check, with no review or integrate (#1470)\` to its line, so the lane is listed under the request it waits on. "Queued for the morning" (its "queued"): \`queued for the morning: <title> (pending line <k>, body ${LOG}/<task id>-cr.md)\`. "Awaiting a decision" (its "awaiting"): an open change request grilled tonight with no decision comment, each as #<issue>, its title and its draft's link. "Decided, not yet labelled ready-for-agent or closed" (its "decided"): each as #<issue>, its title and its decision's first line. A change request adds no numbered question: Adam decides it on the request itself;
   - Pending tracker writes: if ${PENDING} exists, how many lines it holds, by action, and that the morning session replays them (a comment, label change or close that GitHub refused tonight, or a change request's create line); otherwise "none";
   - Landing pull request (#100): the description Adam opens the pull request with, as a fenced block ready to paste: a title naming the run, then one line \`Closes #<issue>\` per ticket whose outcome is integrated and whose lane reported complete, and one line \`Ticket: #<issue>\` per partial one. GitHub closes the \`Closes\` issues when \`tools/land.sh\` merges the pull request into main; nothing closes a partial ticket.
   - The morning (#971), one paragraph after the Landing pull request block and no heading of its own, since each ticket's step is its row's Morning step: launch the morning workflow as docs/agents/landing-work.md -> "The morning's launches" gives it, which pushes ${INT_BRANCH} with the pre-push hook running (never --no-verify), opens the one pull request, and hands over the review, the landing (ADR-0022) and the cleanup. Answer the questions (the comments below) as comments on this issue; the after pass applies what a Confirm confirms, once the pull request has landed. Each ticket's task merge on ${INT_BRANCH} is that ticket's merge body, so a box asking for something "in the merge body" is met by the task merge: the landing body cites those merges by sha and copies none of their lists. The claimed branches land in their own pull requests, ${CLAIMED_ORDER} (#628);
   - Findings: under the heading \`## Findings\`, step 2's main-checkout result and the leftovers: \`lsof -nP -iTCP -sTCP:LISTEN | grep -E 'dotnet|Gateway|MockApi'\` and \`pgrep -fl ${WTROOT}\`; kill nothing, list it.
1b. The questions, as comments on the report issue (#104), one comment per ticket that has any, \`cd ${REPO} && gh issue comment <report issue> --body-file - <<'EOF' ... EOF\`, posted in the order that puts the questions unblocking the most work first. Each comment is headed "## Questions: #<issue>, <task id>, <title>", and the questions are numbered Q1..Qn continuously across all the comments so that one "Confirm" comment names them as before (ADR-0021 decision 2). Each question opens with its night-wide number, then, in parentheses, the number it carries in its ticket's own comment, taken unchanged from that comment, as in "**Q94.** (#244 Q9)"; a question its source does not number (a status note's question) opens with the night-wide number alone, as in "**Q95.**". So an answer that cites another question as "#244 Q9" turns into the number a Confirm names without counting down a comment. Each comment lists that ticket's questions from its "## Questions for Adam" and "## Status note" comments tonight, each as the question, "Recommended:", and the "Answer:" line as the comment records it ("Answer: yes, pre-accepted under the standing answer granted <date>" when one was granted; "Answer: open" when none was, and for a status note's question), and, for a partial whose outstanding work is a choice for Adam, that choice as one question, its options as its outstanding line words them, "Recommended:" the lane's recommendation or "none recorded", and "Answer: open", numbered as a status note's question is (#632).${STANDING ? ` With the standing answer granted, a pre-accepted question is one table row, and the full form is kept for what needs a human (#965): in each comment the questions whose "Answer:" line is open (a status note's question, a partial's choice for Adam, a grill question its comment gives in full with "Answer: open") come first, in the full form above; the questions the standing answer covers follow in one table under the heading "${PRE_HEADING}", with the line "${PRE_LINE}" between the heading and the table, the columns "${PRE_COLUMNS}", and one row each, as in "| **Q96.** | (#244 Q10) | <the question in one sentence> | <the recommendation in one sentence> |": the night-wide number, then in parentheses the number the question carries in its ticket's own comment, taken unchanged from that comment, the question in one sentence and the recommendation in one sentence; a row a grill's comment already gives is copied with only its first cell renumbered. A row has no why, which is in the ticket's "## Grilling record", and a | inside a cell is escaped as \\|. The night-wide numbers run in the order the questions stand, the full form first, so Q1..Qn stays continuous across every comment and a Confirm names them as before (ADR-0021 decision 2).` : ''} A steering change is a change request now, listed in the Change requests section and never a question here (#436), and a change request's draft decision adds none either. A grill whose summary says "carried from an earlier night" contributes none: name those tickets in one closing comment headed "## Carried, already answered". Before filing anything, measure the body and every comment: GitHub refuses a body or comment over 65,536 characters, so split any that would pass 60,000 into consecutive parts headed "(part k of m)", dropping nothing. "questions" in your return is the count across every comment.
2. Check \`git -C ${REPO} status --porcelain --untracked-files=no\` is empty (the lanes write no tracked file in the main checkout any more; a modified tracked file is a finding: list it), that \`git -C ${REPO} status --porcelain --untracked-files=all\` lists nothing ${LOG}/untracked-at-start.txt does not, judged by where each new path sits (#714): a new untracked path under .scratch/ but outside .scratch/overnight/ is a note, not a finding, because foreground sessions write their scratch there while a run goes on and no lane writes there (331 such files on 2026-11-01): list it as a note naming its directories, each directory one level below .scratch/ (or .scratch/ itself for a file directly in it) with how many new files it holds, not file by file, and a note alone leaves mainCheckoutClean true; any other untracked path untracked-at-start.txt does not list is a finding: list it, since the run left it, .scratch/overnight/ included; delete nothing either way; ${LOG} and ${RESEARCH} are not findings when git ignores them, and that \`git -C ${REPO} rev-parse HEAD\` is ${BASE}; record the result under the body's \`## Findings\` before you create the issue.
Return questions (the count), mainCheckoutClean, leftovers, issue (the report issue's number) and url.`

// ---------------------------------------------------------------- concurrency helpers
let slots = MAX_PAR
const waiters = []
const acquire = () => new Promise((res) => { if (slots > 0) { slots--; res() } else waiters.push(res) })
const release = () => { const w = waiters.shift(); if (w) w(); else slots++ }
const withSlot = async (fn) => { await acquire(); try { return await fn() } finally { release() } }
let intLock = Promise.resolve()
const serial = (fn) => { const p = intLock.then(fn, fn); intLock = p.catch(() => {}); return p }
// File locks (#279): a ticket about to integrate queues on the files its branch changed, as its review read them
// from its diff against its fork point, and waits for every earlier ticket in the queue that changed one of them,
// so two tickets that both edited a file integrate in the order they reached integrate, whatever their planned
// groups. A ticket holds its files from its first merge to its last, its time back in its lane included, so no
// ticket merges a change to them under its resolve. An empty list locks every file: a reviewer that read no diff
// is not taken to have changed nothing (CODING_STANDARDS.md, "A check fails closed"). A ticket waits only on
// tickets queued before it, so the waits cannot form a cycle.
const fileQueue = []   // {id, files: Set, all, done}, in the order the tickets reached integrate
const lockFiles = async (t, files) => {
  const me = { id: t.id, files: new Set(files), all: !files.length }
  me.done = new Promise((res) => { me.release = () => { fileQueue.splice(fileQueue.indexOf(me), 1); res() } })
  const shared = (o) => (o.all || me.all) ? ['every file'] : [...o.files].filter((f) => me.files.has(f))
  const ahead = fileQueue.filter((o) => shared(o).length)
  fileQueue.push(me)
  if (ahead.length) {
    log(`${t.id}: waiting to integrate behind ${ahead.map((o) => `${o.id} (${shared(o).join(', ')})`).join(', ')}`)
    await Promise.all(ahead.map((o) => o.done))
  }
  return me.release
}

// The usage limit (#710). An agent that dies on the account's usage limit is no failure: the next agent would die the
// same way until the limit resets, so the first such death stops the run. On 2026-11-01 the error read "You've hit
// your weekly limit · resets 10pm (America/Chicago)", and each death went through fail() toward maxFailures, so the
// run halted at "8 failures" with 4 real ones, and a resume before the reset lost 18 more agents. Every agent of the
// run starts through ask(): once the limit is met it starts none, and throws a stop instead, so each caller records
// its ticket as stopped, not failed, keeping the state it had, and a resume runs it again. Only an error the runtime
// throws carries the message; an agent() that returns null is a death with no message, and stays one.
const USAGE_LIMIT = /\bhit your (?:\w+ )?limit\b/i
const RESETS = /\bresets\s+(.+?)\s*$/i
let halted = null
let usageLimit = null   // {message, reset, label}, from the first agent that died on the limit
// died: this agent was the one that died on the limit, mid-task, rather than one refused before it started.
const limitStop = (died = false) => Object.assign(new Error(`stopped by the usage limit: ${usageLimit.message}`), { usageLimit: true, died })
const isStop = (e) => !!(e && e.usageLimit)
const ask = async (prompt, opts) => {
  if (usageLimit) throw limitStop()
  try { return await agent(prompt, opts) } catch (e) {
    const message = String((e && e.message) || e || '')
    if (!USAGE_LIMIT.test(message)) throw e
    if (!usageLimit) {
      const reset = (RESETS.exec(message) || [])[1] || ''
      usageLimit = { message, reset, label: opts.label }
      // It replaces any earlier halt in front, since the time to resume is what the launching session needs first.
      halted = `usage limit; resume after ${reset || 'the reset (the message names no time)'}${halted ? `; earlier: ${halted}` : ''}`
      log(`${opts.label}: ${message}; ${halted}; no new agent starts`)
    }
    throw limitStop(true)
  }
}

// ---------------------------------------------------------------- run
phase('Collect')
let col
try { col = await ask(collectPrompt, { label: 'collect', phase: 'Collect', schema: COLLECT }) } catch (e) { if (isStop(e)) return { halted }; throw e }
if (!col) return { halted: 'collect agent died' }
if (col.outcome !== 'ok') return { halted: `dirty-start: ${col.reason}` }
// The Bash tool must be bash (#129): on 2026-10-19 every agent ran /bin/zsh. Halt before Route, as the bad-launch
// refusal does, so no lane starts in the wrong shell.
if (!col.shell) return { halted: `the Bash tool runs ${col.shellCommand || 'zsh'}, not bash; restart Claude Code so CLAUDE_CODE_SHELL=/bin/bash takes effect, then relaunch`, shellCommand: col.shellCommand || '' }
BASE = col.base || BASE

const inScope = (t) => !SKIP.has(t.id) && (!ONLY || ONLY.includes(t.id))
const tickets = col.tickets
log(`collected ${tickets.length}: ` + ['ready-for-agent', 'ready-for-human', 'needs-triage', 'blocked', 'claimed', 'close-in-morning', 'foreground', 'outside']
  .map((s) => `${tickets.filter((t) => t.status === s).length} ${s}`).join(', '))

phase('Route')
// Who opened a needs-triage ticket is read by tools/overnight_collect.py alone (#1995), and Route may send the ticket to
// a lane, so when the tool did not run none is routed: each waits a night, as collect has a ready-for-agent one wait.
if (col.forecastFailed) {
  tickets.filter((t) => t.status === 'needs-triage').forEach((t) => {
    t.status = 'blocked'
    t.why = `tools/overnight_collect.py did not run, so who opened #${t.issue} is unread (#1995)`
  })
}
const triage = tickets.filter((t) => t.status === 'needs-triage' && inScope(t))
const byId = Object.fromEntries(tickets.map((t) => [t.id, t]))
// Read from collect's statuses before any route returns, so the batch routes on the labels collect read (#379).
const held = triage.map((t) => heldBy(t, byId))
const routed = await parallel(triage.map((t, i) => () =>
  ask(held[i].length ? heldRoutePrompt(t, held[i]) : routePrompt(t), { label: `route:${t.id}`, phase: 'Route', schema: ROUTE })
    .catch((e) => { if (isStop(e)) return null; throw e })))
// A ticket routed to a human stopped at route, with the router's reason (#280). One held by a ready-for-human blocker
// goes to a human whatever its route agent returned (#379).
const humanStage = {}, humanWhy = {}
const routeStopped = []   // stopped by the usage limit at route (#710): each keeps needs-triage, so a resume routes it
triage.forEach((t, i) => {
  const r = routed[i]
  if (!r && usageLimit) { routeStopped.push(t); return }
  t.status = !held[i].length && r && r.flow === 'agent' ? 'ready-for-agent' : 'ready-for-human'
  if (t.status === 'ready-for-human') {
    humanStage[t.id] = 'route'
    humanWhy[t.id] = held[i].length ? `routed human: its open blocker${held[i].length > 1 ? 's' : ''} ${heldNames(held[i])} ${held[i].length > 1 ? 'are' : 'is'} labelled ready-for-human (#379)`
      : r ? `routed ${r.flow}: ${r.reason}` : 'the route agent died, so it went to a human'
  }
})

const agentT = tickets.filter((t) => t.status === 'ready-for-agent' && inScope(t))
const humanT = tickets.filter((t) => t.status === 'ready-for-human' && inScope(t))

const results = {}      // id -> {stage, outcome, ...}
const grillQueue = []   // grill promises
let failures = 0
// The head of the run branch whose integration gate last passed (#279): a ticket sent back to its lane back-merges
// this, since outside the integration lock the branch's tip may be a merge still under its gate.
let verifiedTip = ''
// Where an implement forks (#665; #659 Q2): the last verified tip, or the immutable run base before any integration
// gate has passed, never the branch's tip as read, which may be a merge still under its gate.
const forkFrom = () => verifiedTip
  ? { sha: verifiedTip, why: `the run branch's last verified tip, the head of ${INT_BRANCH} whose integration gate last passed` }
  : { sha: BASE, why: `the run base, since no integration gate has passed in this run yet` }
const conflicts = []    // {id, issue, files, resolved}, one per ticket whose first merge conflicted (#136)
const flakes = []       // {id, issue, projects: [{project, log, passed}], gateLog, rerunLog, kept, notes, why, reset}, one per re-run (#375); why and reset are "" when the merge was kept (#397)
// A ticket the usage limit stopped (#710): its agent died on the limit, or was not started after it. It counts as no
// failure and keeps the state it had, so a resume runs it again.
const stop = (t, stage, info) => {
  results[t.id] = { ...(results[t.id] || {}), stage, outcome: 'stopped', why: `stopped by the usage limit at ${stage}: ${usageLimit.message}${info && info.note ? `; ${info.note}` : ''}`, ...info }
  return false
}
routeStopped.forEach((t) => stop(t, 'route'))

const grill = (t, context) => {
  const p = ask(grillPrompt(t, context), { label: `grill:${t.id}`, phase: 'Grill', schema: GRILL })
    .then((g) => { results[t.id] = { ...(results[t.id] || {}), grill: g ? { questions: g.questions, changeRequests: g.changeRequests || [], adrCandidates: g.adrCandidates, draftDecision: g.draftDecision || '', decided: g.decided || '', summary: g.summary } : 'grill agent died' } },
      (e) => { if (!isStop(e)) throw e; results[t.id] = { ...(results[t.id] || {}), grill: `grill stopped by the usage limit: ${usageLimit.message}` } })
  grillQueue.push(p)
  return p
}
const fail = (t, stage, info) => {
  results[t.id] = { stage, outcome: 'failed', ...info }
  if (++failures >= MAX_FAIL && !halted) { halted = `${failures} failures; no new tickets started`; log(halted) }
  return false
}

// Human tickets grill from the start, alongside the build lanes.
humanT.forEach((t) => grill(t, ''))

// Lanes: one per owner, serial inside, parallel across. Cross-lane blockers via promises.
// A lane runs its first READY ticket, not its next one in plan order (2026-10-20): with the lanes chained in n
// order, a ticket blocked on another lane at the head of its lane idled the lane's unblocked work behind it
// (ws3's free #164 chain behind #151, which waited on the integrator's #145). A ticket is ready when every
// blocker that is itself one of tonight's agent tickets has settled, integrated or not; a lane with nothing
// ready waits for the first of its queue's blockers to settle, then looks again. Order among the ready: the most of
// tonight's lane tickets downstream first, ties by n (#662; see the sort after the close-in-morning tickets leave).
const done = {}      // id -> Promise<boolean integrated>, one per agent ticket, created before any lane starts
const settled = {}   // id -> boolean, once its promise settled
const resolveDone = {}
agentT.forEach((t) => { done[t.id] = new Promise((res) => { resolveDone[t.id] = res }) })
agentT.forEach((t) => { done[t.id].then((ok) => { settled[t.id] = ok }, () => { settled[t.id] = false }) })
const lanes = {}
;[...agentT].sort((a, b) => a.n - b.n).forEach((t) => { (lanes[t.owner] = lanes[t.owner] || []).push(t) })
const laneBlockers = (t) => t.blockedBy.filter((b) => byId[b] && done[b])   // blockers that are tonight's agent tickets
// Ready also waits out a ticket's path predecessors (#665), each until it settles or its edge releases (#1385), so a
// lane takes other ready work while one is held. A ticket whose blockers have all settled with one unmet never gets
// here: skipUnmet below has taken it off its lane (#1821).
const ready = (t) => laneBlockers(t).every((b) => b in settled) && pathPreds(t).every((p) => cleared(t, p))

// Every acceptance box is already ticked (#129, #379): collect gives the ticket the status close-in-morning, and it
// gets no lane. It counts as met for the tickets it blocks, settled before any lane starts so a dependant in another
// lane sees it at once, in scope or not, since nothing is left to build. A ready-for-agent ticket with openBoxes 0 is
// one too, should collect's status not say so. -1 (no checkbox in the body) still gets a lane.
const closeT =tickets.filter((t) => t.status === 'close-in-morning' || (agentT.includes(t) && t.openBoxes === 0))
closeT.forEach((t) => {
  results[t.id] = { stage: 'collect', outcome: 'skipped', why: CLOSE_WHY }
  log(`${t.id}: no lane, ${CLOSE_WHY}`)
  if (lanes[t.owner] && lanes[t.owner].includes(t)) lanes[t.owner].splice(lanes[t.owner].indexOf(t), 1)
  if (!done[t.id]) done[t.id] = Promise.resolve(true)
  else resolveDone[t.id](true)
  settled[t.id] = true
})

// Among a lane's ready tickets, the one with the most of tonight's lane tickets downstream runs first, ties by n
// (#662). Collect's n orders by plan row and then issue number, which says nothing of what waits: on 2026-10-31 the
// static-analysis head #605 had 18 of the night's tickets downstream, the five workstream lanes' only work (#615 to
// #619) among them, and sat at n=70 behind 19 ready integrator tickets with nothing downstream, so the prep held ten
// of those back for a night to bring it forward. Downstream is counted once, here, after Route and after the
// close-in-morning tickets left their lanes: through blockedBy edges, transitively and across lanes, but only through
// tickets a lane will implement, since a ticket waiting on one that no lane runs is skipped and gains nothing. Each
// ticket downstream counts once, however many paths reach it.
// Each lane ticket's place in its lane's run order once sorted, 0 first: the order a ticket with no readable Touches
// path reads "earlier" by (#706 Q1 (b)).
const laneRank = {}
{
  const laneT = Object.values(lanes).flat()
  const inLane = new Set(laneT.map((t) => t.id))
  const waiters = {}   // id -> the lane tickets whose blockedBy names it
  laneT.forEach((d) => d.blockedBy.filter((b) => inLane.has(b)).forEach((b) => { (waiters[b] = waiters[b] || []).push(d.id) }))
  const downstream = {}
  laneT.forEach((t) => {
    const seen = new Set(), stack = [...(waiters[t.id] || [])]
    while (stack.length) { const d = stack.pop(); if (d === t.id || seen.has(d)) continue; seen.add(d); stack.push(...(waiters[d] || [])) }
    downstream[t.id] = seen.size
  })
  Object.values(lanes).forEach((q) => q.sort((a, b) => downstream[b.id] - downstream[a.id] || a.n - b.n))
  Object.values(lanes).forEach((q) => q.forEach((t, i) => { laneRank[t.id] = i }))
  const ahead = laneT.filter((t) => downstream[t.id]).sort((a, b) => downstream[b.id] - downstream[a.id] || a.n - b.n)
  if (ahead.length) log(`downstream first: ${ahead.map((t) => `${t.id} (${downstream[t.id]})`).join(', ')}`)
}

// The forecast (#228), before any lane starts: a lane ticket whose shape collect says will end partial (another owner
// on its Owner line, or an open box only a sitting, a push or a landing can tick). A ticket with no list (a collect
// result from before the field) counts as unflagged.
// A forecast that did not run says so (CODING_STANDARDS.md, "A check fails closed"): its count would read as zero flagged.
const forecastFailed = col.forecastFailed || ''
const willEndPartial = Object.values(lanes).flat().filter((t) => (t.willEndPartial || []).length)
  .map((t) => ({ id: t.id, issue: t.issue, reasons: t.willEndPartial.map((w) => w.reason) }))
log(forecastFailed ? `forecast: did not run: ${forecastFailed}`
  : `forecast: ${willEndPartial.length} of ${Object.values(lanes).flat().length} lane tickets will end partial`
  + willEndPartial.map((w) => `\n  ${w.id} (#${w.issue}): ${w.reasons.join('; ')}`).join(''))

// Path waits (#665; #659 Q1, Q4 to Q8, Q10). Four of 24 first merges stopped on a conflict at integrate on
// 2026-10-27 to -30 (#481, #484, #512, #513), each against an earlier ticket of the same night whose Touches line
// named the same files. So a lane ticket waits to start its implement until every earlier lane ticket, by collect's
// ordinal n and in any lane, whose Touches paths overlap its own has settled, with any outcome: the wait orders two
// tickets, and only a blocked-by edge means one needs the other, so a predecessor that fails releases its waiter and
// skips nothing. Two paths overlap when they are equal or one is a directory holding the other, compared on whole path
// segments, never on a textual prefix: tools/overnight_collect.py does not hold tools/overnight_collect_tests.py. A
// segment with a * matches as a glob within that segment, so `tests/Gateway.*` holds tests/Gateway.Tests. A ticket
// with no readable Touches path waits for every ticket ahead of it in its lane, and a later ticket of the lane waits for
// it, since a check fails closed (CODING_STANDARDS.md), as #279's empty file list locks every file. Ahead, for such a
// pair, is the lane's run order, downstream first and then by n (#662), not n alone (#706 Q1 (b)): a ticket with no
// path and the most downstream runs first, as #662 has it, and does not wait on a lower-n ticket of its lane. An
// overlap of readable paths, in any lane, stays earlier by n. So a wait may point forwards in n, and a blocked-by edge
// may too: a path wait that would close a cycle with the edges already taken is dropped and logged, since the edges
// taken already order the two. #279's file locks at integrate and
// its back-to-lane resolve stay as the backstop for a change beyond its Touches line (#659 Q9).
// A release (#1385; #1419 Q1 to Q8) ends one edge before its predecessor settles: once the predecessor's implement
// has resolved with a committed diff, fork to head, whose file list (the implementer's changedFiles) is readable and
// nonempty, and none of those files overlaps the waiter's Touches paths by overlap() above. A directory on the
// predecessor's Touches line is a guess at what it will change, and its diff replaces the guess with the fact; a
// directory on the waiter's side still holds every file under it. Each edge is judged on its own, once, when the
// predecessor's implement returns, and the waiter starts when its last edge has released or settled. An edge stays
// until its predecessor settles on a true file overlap and on anything unread, since a check fails closed: a
// forecast that did not run, a waiter or a predecessor with no readable Touches path, a file list missing, empty or
// holding an entry that is no repo-relative path as git prints one, and a predecessor the resume probe found on the
// run branch, which has no implement diff (#712). A released waiter forks from the last verified tip as any ticket
// does (#1419 Q7), which may not hold its predecessor yet: #279's file locks and the back-to-lane resolve hold any
// overlap the diff did not show.
const laneT = Object.values(lanes).flat()
const pathsOf = (t) => (Array.isArray(t.touches) ? t.touches : [])
  .map((p) => String(p).trim().replace(/^\.\//, '').replace(/^\/+|\/+$/g, '')).filter(Boolean)
const segmentsMatch = (a, b) => {
  if (a === b) return true
  const glob = (s) => new RegExp('^' + s.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$')
  return (a.includes('*') && glob(a).test(b)) || (b.includes('*') && glob(b).test(a))
}
// a and b overlap when the shorter's segments match the longer's first segments: equal, or a directory holding the other.
const overlap = (a, b) => {
  const x = a.split('/'), y = b.split('/'), k = Math.min(x.length, y.length)
  for (let i = 0; i < k; i++) if (!segmentsMatch(x[i], y[i])) return false
  return true
}
const NO_PATHS = (t) => col.forecastFailed
  ? `${t.id} has no readable Touches path, since tools/overnight_collect.py did not run`
  : `${t.id} has no readable Touches path (no Touches line, or one naming no path)`
const shares = (t, p) => {
  const a = pathsOf(t), b = pathsOf(p)
  if (!a.length || !b.length) return t.owner === p.owner ? [`every path: ${NO_PATHS(a.length ? p : t)}`] : []
  return [...new Set(a.flatMap((x) => b.filter((y) => overlap(x, y)).flatMap((y) => x === y ? [x] : [x, y])))]
}
// Whether p is ahead of t for a path wait: in t's lane's run order when either has no readable path, else by n.
const ahead = (p, t) => p !== t && (p.owner === t.owner && (!pathsOf(p).length || !pathsOf(t).length)
  ? laneRank[p.id] < laneRank[t.id] : p.n < t.n)
const pathEdges = {}   // id -> [{id, issue, paths}], the lane tickets ahead of it that it waits behind
const waitsOn = (t) => [...laneBlockers(t), ...(pathEdges[t.id] || []).map((p) => p.id)]
const reaches = (from, to, seen = new Set()) => from === to || (!seen.has(from) && (seen.add(from), waitsOn(byId[from]).some((x) => reaches(x, to, seen))))
;[...laneT].sort((a, b) => a.n - b.n).forEach((t) => {
  pathEdges[t.id] = []
  for (const p of laneT.filter((o) => ahead(o, t)).sort((a, b) => a.n - b.n)) {
    const paths = shares(t, p)
    if (!paths.length) continue
    if (reaches(p.id, t.id)) { log(`${t.id}: no path wait behind ${p.id} (${paths.join(', ')}): ${p.id} already waits on ${t.id}, so the wait would close a cycle`); continue }
    pathEdges[t.id].push({ id: p.id, issue: p.issue, paths })
  }
})
const pathPreds = (t) => pathEdges[t.id] || []
const edgeKey = (t, p) => `${t.id}<${p.id}`
const released = {}       // edgeKey -> {files, why}, set the moment the predecessor's implement returns
const pathReleases = []   // {id, issue, behind, behindIssue, files, why}, one per edge released, in release order
const cleared = (t, p) => p.id in settled || edgeKey(t, p) in released
// Each edge's promise resolves when it clears, by settle or release, so a lane or a wait races only on edges still
// open: one held on an overlap waits on its predecessor's settle alone.
const edgeOpen = {}, clearEdge = {}
laneT.forEach((t) => pathPreds(t).forEach((p) => {
  const k = edgeKey(t, p)
  edgeOpen[k] = new Promise((res) => { clearEdge[k] = res })
  done[p.id].then(() => clearEdge[k](), () => clearEdge[k]())
}))
// Whether p's implement result releases t's edge behind it: {release, files, why}, or {why} it stays until p settles.
const releaseRule = (t, p, impl) => {
  if (forecastFailed) return { why: `the forecast did not run (${forecastFailed}), so no Touches path was read` }
  if (!pathsOf(t).length) return { why: NO_PATHS(t) }
  if (!pathsOf(p).length) return { why: NO_PATHS(p) }
  const raw = impl && impl.changedFiles
  if (!Array.isArray(raw)) return { why: `${p.id}'s implement returned no changedFiles` }
  if (!raw.length) return { why: `${p.id}'s implement diff lists no file` }
  // An entry is a path as git --name-only prints one, repo-relative and unquoted, or the list is unread: an absolute
  // path, a git-quoted one or a ./ segment matches no Touches path, so judging it would release on a file it names.
  const plain = (f) => typeof f === 'string' && f === f.trim() && !f.startsWith('"')
    && !f.split('/').some((s) => s === '' || s === '.' || s === '..')
  if (!raw.every(plain)) return { why: `${p.id}'s implement diff lists an entry that is no repo-relative path` }
  const files = raw
  const hit = files.filter((f) => pathsOf(t).some((x) => overlap(f, x)))
  if (hit.length) return { why: `${p.id}'s implement diff changes ${hit.join(', ')}, under ${t.id}'s Touches paths` }
  return { release: true, files, why: `#${p.issue}'s implement diff shares no file with ${t.id}'s Touches paths` }
}
// Every edge behind p, judged once, the moment p's implement returns impl: its result, or the resume probe's, which
// carries no changedFiles and so releases nothing. No waiter has started then, since ready() waits out every edge; one
// skipped for an unmet blocker has settled already, and has no edge left to judge (#1821).
const releaseBehind = (p, impl) => laneT.forEach((t) => {
  if (t.id in settled || !pathPreds(t).some((x) => x.id === p.id)) return
  const k = edgeKey(t, p)
  const r = releaseRule(t, p, impl)
  if (!r.release) { log(`${t.id}: path wait behind ${p.id} kept until it settles: ${r.why}`); return }
  released[k] = { files: r.files, why: r.why }
  pathReleases.push({ id: t.id, issue: t.issue, behind: p.id, behindIssue: p.issue, files: r.files, why: r.why })
  log(`${t.id}: path wait behind ${p.id} released: ${r.why} (${r.files.join(', ')})`)
  clearEdge[k]()
})
// Each wait's elapsed minutes (#659 Q10): a Workflow script has no clock (Date.now() throws), so an agent reads one,
// once when the wait starts and once when it ends. A clock that dies leaves the wait unmeasured, never zero.
const CLOCK = { type: 'object', properties: { epoch: { type: 'integer' } }, required: ['epoch'] }
const clockPrompt = 'Run `date -u +%s` as one Bash call and return the integer it prints as epoch. Run nothing else and write nothing.'
const clock = (label) => agent(clockPrompt, { label, phase: 'Implement', schema: CLOCK, effort: 'low' })
  .then((c) => (c && Number.isInteger(c.epoch) ? c.epoch : null), () => null)
const pathWaits = []   // {id, issue, behind: [{id, issue, paths}], startEpoch, endEpoch, minutes}, one per ticket that waited
// A wait starts when its lane, free to take work, would take the ticket but for a path predecessor that has not
// settled: the minutes are what the wait cost (#659 Q10, Q11), so they never hold time the lane spent implementing a
// ticket it would have taken first anyway. It ends when the last of those edges has released or settled (#1385;
// #1419 Q8), and each predecessor it waited behind carries released, the release's reason, or "" when it settled.
const watchPath = async (t, open) => {
  for (const p of open) log(`${t.id}: waiting to start behind ${p.id} (${p.paths.join(', ')})`)
  const start = clock(`clock:${t.id}:start`)
  await Promise.all(open.map((p) => edgeOpen[edgeKey(t, p)]))
  const end = clock(`clock:${t.id}:end`)
  const [s, e] = await Promise.all([start, end])
  const behind = open.map((p) => ({ ...p, released: (released[edgeKey(t, p)] || {}).why || '' }))
  pathWaits.push({ id: t.id, issue: t.issue, behind, startEpoch: s, endEpoch: e,
    minutes: s !== null && e !== null && e >= s ? Math.round((e - s) / 6) / 10 : null })
}
const pathWatch = {}   // id -> the wait's promise, started once, by its lane (runLane)
const startPathWait = (t) => {
  if (t.id in pathWatch) return
  const open = pathPreds(t).filter((p) => !cleared(t, p))
  if (!open.length) return
  // A wait that throws is said so in the log, never dropped silently (CODING_STANDARDS.md: a check fails closed).
  pathWatch[t.id] = watchPath(t, open).catch((e) => log(`${t.id}: path wait not recorded: ${e && e.message ? e.message : e}`))
}

// The held rule (#1470): a lane whose implement check is red and that filed, queued or added an edge to a change
// request blocking its own ticket cannot integrate until Adam decides that request, so its review and integrate, each a
// full check red the same way, buy nothing, and the tickets behind it wait for no result. Returns the requests it is
// held on, [] when it is not: only a last line read as "check: fail:" holds, so a check with no verdict, or a lane
// that returned none, keeps today's routing, as does a request blocking nothing or another ticket.
const FAIL = /^check: fail:/
const heldRule = (t, impl) => FAIL.test(String((impl && impl.lastLine) || ''))
  ? ((impl && impl.changeRequests) || []).filter((c) => c && c.blocking === t.issue) // empty-ok: a lane that returned no list filed no request
  : []
// A request as the record names it: its number, or a queued one's title and pending line.
const requestName = (c) => c.number ? `#${c.number}` : `"${c.title}" (queued for the morning, pending line ${c.queued})`

// A ticket's unmet blockers, each named with what became of it, never one that did integrate (#280); read once every
// lane blocker has settled. A blocker not in tonight's agent set counts as met only if collect did not list it.
const unmetBlockers = (t) => t.blockedBy.filter((b) => byId[b] && !settled[b]).map((b) => {
  const r = results[b], o = byId[b]
  if (r && r.outcome === 'held') return `${b} (held at implement on ${r.heldOn.map(requestName).join(', ')})`
  if (r && r.outcome) return `${b} (${r.outcome} at ${r.stage})`
  if (!done[b]) return `${b} (${o.status}${inScope(o) ? '' : ', left out of this run'}, so no lane ran it)`
  return `${b} (did not integrate)`
})
// Every ticket's settle goes through here. settled is set before the promise's own handler runs, so a lane's next pick
// sees it, and a ticket this one's outcome dooms is skipped in the same turn.
const settle = (t, ok) => {
  settled[t.id] = ok === true
  resolveDone[t.id](ok === true)
  skipUnmet()
}
// Skips every queued ticket whose blockers have all settled with one unmet (#1821): on 2026-12-15 #1777, whose blocker
// was left out of the run, waited 593 minutes behind its path predecessors for a skip decided at launch, and held the
// tickets behind it (#1816). It runs once before the lanes start and again at each settle, whatever the ticket's own
// lane is doing, so no such ticket starts a path wait. A blocker still in flight keeps the ticket queued, since the
// reason names every unmet one. It awaits nothing, so no lane picks from a queue half swept.
const skipUnmet = () => {
  for (const queue of Object.values(lanes)) for (const t of [...queue]) {
    if (!queue.includes(t) || !laneBlockers(t).every((b) => b in settled)) continue   // a nested settle may have taken it
    const unmet = unmetBlockers(t)
    if (!unmet.length) continue
    queue.splice(queue.indexOf(t), 1)
    results[t.id] = { stage: 'implement', outcome: 'skipped', why: `blocker not integrated: ${unmet.join(', ')}` }
    log(`${t.id}: skipped, ${results[t.id].why}`)
    settle(t, false)
  }
}

// A ticket's implement stage, which a lane reaches only with every blocker met. It returns true or false when the
// ticket settles here (skipped, stopped, failed), or the implementer's result when it goes on to review and integrate,
// which the lane runs as a tail (#136).
const implement = async (t) => {
    if (halted) { results[t.id] = { stage: 'implement', outcome: 'skipped', why: halted }; return false }

    // The resume probe (#712): a ticket whose work is already on the run branch skips implement and review, and its
    // tail runs the gate alone. A probe that died fails the ticket: whether its work is in is unknown, and an implement
    // on that guess is how #677 read as skipped (CODING_STANDARDS.md, "A check fails closed").
    const probe = await withSlot(() => ask(probePrompt(t), { label: `resume:${t.id}`, phase: 'Implement', schema: PROBE, effort: 'low' }))
    if (!probe) return fail(t, 'implement', { why: 'the resume probe died, so whether its work is already on the run branch is unknown (#712)' })
    if (probe.merged) {
      if (!SHA.test(probe.mergeSha || '')) return fail(t, 'implement', { why: `the resume probe found its branch on ${INT_BRANCH} but gave no merge sha: ${probe.notes}` })
      log(`${t.id}: its merge ${probe.mergeSha} is already on ${INT_BRANCH}; implement and review skipped, the gate alone (#712)`)
      return { resumed: probe }
    }

    // The live read (#721), after the probe, so a merge already on the run branch still has its gate whatever its labels
    // now say. A ticket relabelled since collect takes its live status: ready-for-human joins the human tickets, whose
    // grill may still run (with no context its STEP 0 carries an earlier record and writes nothing); any other is
    // skipped. Neither counts as met for the tickets it blocks, since nothing of it landed.
    const live = liveRule(await withSlot(() => ask(livePrompt(t), { label: `live:${t.id}`, phase: 'Implement', schema: LIVE, effort: 'low' })))
    if (live.fail) return fail(t, 'implement', { why: live.fail })
    if (live.closed) { results[t.id] = { stage: 'implement', outcome: 'skipped', why: 'closed before the lane started' }; log(`${t.id}: skipped, closed before the lane started`); return true }
    if (!live.go) {
      log(`${t.id}: not implemented, ${live.why}`)
      t.status = live.status
      if (live.status === 'ready-for-human') { humanT.push(t); humanStage[t.id] = 'implement'; humanWhy[t.id] = live.why; grill(t, '') }
      else results[t.id] = { stage: 'implement', outcome: 'skipped', why: live.why }
      return false
    }

    const impl = await withSlot(() => ask(implPrompt(t), { label: `implement:${t.id}`, phase: 'Implement', schema: IMPL }))
    if (!impl) return fail(t, 'implement', { why: 'agent died; worktree may be mid-change' })
    // A ticket closed since collect has no work tonight; it counts as met for the tickets it blocked, as GitHub's
    // blocked-by count, which reads open blockers only, already says (#108).
    if (impl.outcome === 'skipped') { results[t.id] = { stage: 'implement', outcome: 'skipped', why: impl.summary }; log(`${t.id}: skipped, ${impl.summary}`); return true }
    // Held (#1470): read from the check's last line and the lane's change requests, whatever its outcome says, except a
    // question for Adam, whose own routing already stops here and grills it.
    const held = impl.outcome === 'needs-human' ? [] : heldRule(t, impl)
    if (held.length) {
      const on = held.map(requestName).join(', ')
      results[t.id] = { stage: 'implement', outcome: 'held', heldOn: held, impl,
        why: `held on ${on}: its implement check is red ("${impl.lastLine}") and its own change request blocks #${t.issue}, so no review or integrate ran (#1470)` }
      log(`${t.id}: held on ${on} after implement: check red, own change request blocks it; no review, no integrate (#1470)`)
      return false
    }
    if (impl.outcome === 'needs-human') { results[t.id] = { stage: 'implement', ...impl }; grill(t, `The implementer stopped on: ${impl.question}`); return false }
    if (impl.outcome !== 'resolved') return fail(t, 'implement', impl)
    // A lane that changed nothing has nothing to review or integrate, and its dependants have nothing to build on (#108).
    if (impl.headSha === impl.forkSha) { results[t.id] = { stage: 'implement', outcome: 'skipped', why: 'the lane changed nothing: its head is its fork point, so there was nothing to review or integrate', impl }; log(`${t.id}: skipped, nothing changed`); return false }
    return impl
}

// The re-run rule (#375): a red integrate is re-run only when its gate failed on the tests, tools/test_reach.py named
// at least one failed project, and no changed file reaches any of them. Anything else resets as before #375,
// including what the rule cannot read (a missing sha, a reach line that does not parse, a project with no
// reachedBy list), since a check fails closed (CODING_STANDARDS.md). Returns {projects} to re-run, or {why} not.
const SHA = /^[0-9a-f]{40}$/
const rerunRule = (out) => {
  if (!out || out.ok) return { why: out ? 'the gate passed' : 'the integrate agent died' }
  if ((out.conflictFiles || []).length) return { why: 'the merge conflicted' }
  let reach
  try { reach = JSON.parse(out.reach) } catch (e) { return { why: 'tools/test_reach.py gave no judgement' } }
  if (!reach || typeof reach !== 'object') return { why: 'tools/test_reach.py gave no judgement' }
  if (reach.failedAt !== 'tests') return { why: `the gate failed on something other than the tests: ${reach.verdict || 'no verdict line'}` }
  const ps = Array.isArray(reach.projects) ? reach.projects : []
  if (!ps.length) return { why: 'the tests failed, but no failed test project was named' }
  const bad = ps.filter((p) => !p || typeof p.project !== 'string' || !p.project || !Array.isArray(p.reachedBy))
  if (bad.length) return { why: 'tools/test_reach.py named a project without its reach' }
  const reached = ps.filter((p) => p.reachedBy.length)
  if (reached.length) return { why: 'the change reaches ' + reached.map((p) => `${p.project} (${p.reachedBy.join(', ')})`).join('; ') }
  if (!SHA.test(out.old || '') || !SHA.test(out.redHead || '')) return { why: 'the red integrate gave no old head or gate head to re-run from' }
  return { projects: [...new Set(ps.map((p) => p.project))] }
}

// The verdict rule (#1469): the script, not the agent's ok, judges an integrate's gate, from the log's last line the
// agent returns, as closeRun does. Green is ok with "check: pass:"; red is not ok with "check: fail:", whose agent reset
// the branch itself and which the re-run rule reads. Any other answer after a merge was made (old a sha, no conflict)
// is unverified: no verdict, or one the ok contradicts. Returns {why, reset} for an unverified merge, reset true when
// the answer names the <old> to put the branch back to, and {} otherwise. STEP 0's merge, already on the branch when
// integrate began, comes with no <old>: the script resets nothing there, as it resets no red gate alone (#712). A
// not-ok answer with no merge (a conflict, a refused subject, a dead agent) is for the other paths; an ok one that names
// no merge is judged like any other, and fails with nothing reset.
const PASS = /^check: pass:/
const verdictRule = (out) => {
  if (!out || (out.conflictFiles || []).length || String(out.notes || '').startsWith(NO_SUBJECT)) return {}
  const reset = SHA.test(out.old || '')
  // An answer that names no merge and no <old> made none here only when it is not ok: an ok answer claims a green gate,
  // and needs its pass line like any other (a check fails closed, CODING_STANDARDS.md).
  if (!reset && !out.mergeSha && !out.ok) return {}
  const line = String(out.lastLine || '')
  const verdict = (/^check: (pass|fail):/.exec(line) || [])[1]
  if (verdict === 'pass' && out.ok) return {}
  if (verdict === 'fail' && !out.ok) return {}
  const quoted = line ? `"${line}"` : 'nothing'
  if (!verdict) return { why: `the gate gave no verdict: its log's last line is ${quoted}, and the agent answered ${out.ok ? 'ok' : 'not ok'}`, reset }
  return { why: `the agent answered ${out.ok ? 'ok' : 'not ok'} on a gate whose last line is ${quoted}`, reset }
}

// How a reset agent's answer reads (#397, #1469): back only when it answered ok on the old head itself.
const readReset = (rs, old) => {
  const back = !!(rs && rs.ok && rs.head === old)
  return { back, said: back ? `${INT_BRANCH} reset to ${old}`
    : `${INT_BRANCH} not reset to ${old}: ${!rs ? 'the reset agent died' : rs.ok ? `the reset agent answered ok on head ${rs.head || '""'}` : rs.notes}` }
}

// The keep rule (#397): a re-run's merge stays only when the agent answered ok on the gate's own head, its record
// shows every project the rule re-ran as passed alone, and its skip-tests check's last line is a pass (#1469). The agent's ok alone is not enough: its prompt ties ok to
// those passes, but an answer that contradicts itself keeps nothing, since a check fails closed (CODING_STANDARDS.md).
// projects is the script's list, each with passed as the agent recorded it. Returns {kept} or {why} not.
const keepRule = (rr, red, projects) => {
  if (!rr) return { why: 'the re-run agent died' }
  if (!rr.ok) return { why: String(rr.notes || '').replace(/^re-run failed:\s*/, '') || 'no notes' }
  const notPassed = projects.filter((p) => !p.passed).map((p) => p.project)
  if (notPassed.length) return { why: `the re-run agent answered ok, but by its own record ${notPassed.join(', ')} did not pass alone` }
  if (rr.headSha !== red.redHead) return { why: `the re-run agent answered ok on head ${rr.headSha || '""'}, not the gate's head ${red.redHead}` }
  // The skip-tests check judged from its last line, not from the agent's ok (#1469): it may have answered while it ran.
  if (!PASS.test(rr.lastLine || '')) return { why: `the re-run agent answered ok, but its skip-tests check's last line is ${rr.lastLine ? `"${rr.lastLine}"` : 'nothing'}, no pass` }
  return { kept: true }
}

// The tail of a ticket whose merge the resume probe found on the run branch (#712): the gate alone, under the
// integration lock, so no merge lands while it runs, and no file lock, since nothing merges. A "Merge part of task"
// subject is a partial row, as the integrate step's subject was when it merged. The gate's red is the ticket's
// failure, never re-run as a flake nor reset by the script: the gate alone resets only a merge nothing is built on.
const gateAlone = async (t, probe, at) => {
  at.stage = 'integrate'
  const g = await serial(() => withSlot(async () => {
    const out = await ask(gatePrompt(t, probe), { label: `gate:${t.id}`, phase: 'Integrate', schema: GATED })
    if (out && out.ok && PASS.test(out.lastLine || '') && out.ran && out.headSha) verifiedTip = out.headSha
    return out
  }))
  if (!g || !g.ok) return fail(t, 'integrate', { why: g ? g.notes : 'the gate agent died', resumed: probe })
  // The script's verdict, not the agent's ok (#1469): an ok with no pass line resets nothing, as a red gate alone
  // resets nothing the script judges, and the merge stays on the run branch unverified.
  if (!PASS.test(g.lastLine || '')) return fail(t, 'integrate', { why: `no verdict at integrate: the gate agent answered ok, but its log's last line is ${g.lastLine ? `"${g.lastLine}"` : 'nothing'}; ${probe.mergeSha} stays on ${INT_BRANCH}, unverified (#712)`, resumed: probe })
  const complete = !/^Merge part of task/.test(probe.subject)
  results[t.id] = { stage: 'integrated', outcome: complete ? 'integrated' : 'partial', mergeSha: probe.mergeSha,
    outstanding: complete ? '' : `its merge ${probe.mergeSha} is "Merge part of task": the Outstanding lines are in that merge's body`,
    summary: `on ${INT_BRANCH} from an earlier attempt of this run, merge ${probe.mergeSha} ("${probe.subject}"); implement and review skipped, and the gate ${g.ran ? 'ran once and passed' : 'had already passed'} (#712)`,
    findingsFixed: [], delegatedDecisions: [], resumed: { mergeSha: probe.mergeSha, gateRan: !!g.ran }, changeRequests: { implement: [], review: [] } }
  log(`${t.id}: integrated ${probe.mergeSha}, already on ${INT_BRANCH}; the gate ${g.ran ? 'ran once' : 'was on record'}`)
  return true
}

// Review and integrate, in the ticket's own worktree, while its lane implements the next ticket (#136). at.stage
// names the stage it is in, so a throw from the tail is reported against that stage, not always review.
const finish = async (t, impl, at) => {
    if (impl.resumed) return gateAlone(t, impl.resumed, at)
    const rev = await withSlot(() => ask(reviewPrompt(t, impl), { label: `review:${t.id}`, phase: 'Review', schema: REVIEW }))
    if (!rev) return fail(t, 'review', { why: 'agent died', impl })
    if (rev.outcome === 'needs-human') { results[t.id] = { stage: 'review', ...rev, impl }; grill(t, `The reviewer stopped on: ${rev.question}`); return false }
    if (rev.outcome !== 'committed') return fail(t, 'review', { ...rev, impl })

    at.stage = 'integrate'
    // One merge at a time (#136): the integration lock covers each merge and its gate, not a conflict's resolve.
    // A green merge's head becomes the verified tip as the agent returns, before its slot is released (#279).
    // A red gate on test projects the change cannot reach is re-run inside the same lock and slot (#375); the script's
    // keep rule, not the re-run agent's ok, decides whether its merge stays, and a reset inside that lock undoes one
    // it does not keep (#397).
    // A stop that may leave this ticket's merge on the run branch says so in the ticket's why (#710): after the limit
    // no reset agent can start, so the branch stays as the agent that died left it, and a resume must check it first.
    const mayHold = (why, when) => (e) => { if (isStop(e) && when(e)) e.note = `${INT_BRANCH} may hold ${t.id}'s unverified merge (${why}): check it before a resume`; throw e }
    const merge = (retry, head, r) => serial(() => withSlot(async () => {
      let out = await ask(integratePrompt(t, head, r, retry), { label: `integrate:${t.id}`, phase: 'Integrate', schema: INT })
        .catch(mayHold('integrate died on the limit mid-merge', (e) => e.died))
      // A merge with no verdict is reset before anything else reads the answer (#1469): it is never re-run as a flake,
      // and its head never becomes the verified tip.
      const unverified = verdictRule(out)
      if (unverified.why && !unverified.reset) {
        log(`${t.id}: its merge, already on ${INT_BRANCH}, has no verdict from the integration gate: ${unverified.why}; nothing reset (#1469, #712)`)
        const where = out.mergeSha ? `${out.mergeSha} was already on ${INT_BRANCH} and stays there, unverified (#712)` : `the answer names no merge and no <old>, so nothing was reset`
        return { ...out, ok: false, headSha: '', notes: `no verdict at integrate: ${unverified.why}. ${where}. ${out.notes}` }
      }
      if (unverified.why) {
        log(`${t.id}: merged with no verdict from the integration gate: ${unverified.why}; resetting ${INT_BRANCH} to ${out.old} (#1469)`)
        const rs = await ask(unverifiedResetPrompt(t, out, unverified.why), { label: `reset:${t.id}`, phase: 'Integrate', schema: RESET })
          .catch(mayHold(`merged with no verdict; the limit stopped the reset to ${out.old}`, () => true))
        const { back, said } = readReset(rs, out.old)
        if (!back && !halted) { halted = `${said}, after ${t.id}'s merge with no verdict; no new tickets started`; log(halted) }
        return { ...out, ok: false, headSha: '', notes: `no verdict at integrate: ${unverified.why}. ${said}. ${out.notes}` }
      }
      const rule = rerunRule(out)
      if (rule.projects) {
        log(`${t.id}: integration gate red on ${rule.projects.join(', ')}, which its change cannot reach; re-running them once, alone (#375)`)
        const rr = await ask(rerunPrompt(t, head, out, rule.projects), { label: `rerun:${t.id}`, phase: 'Integrate', schema: RERUN })
          .catch(mayHold(`re-run died on the limit; no reset to ${out.old} ran`, (e) => e.died))
        const ran = Object.fromEntries(((rr && rr.projects) || []).map((p) => [p.project, p])) // empty-ok: a null rr, or one naming no project, records each project as not passed, and the keep rule keeps no merge
        const projects = rule.projects.map((p) => ({ project: p, log: rerunLog(t, p), passed: !!(ran[p] && ran[p].passed) }))
        // The script's verdict, not the agent's ok (#397).
        const keep = keepRule(rr, out, projects)
        const kept = !!keep.kept
        const flake = { id: t.id, issue: t.issue, kept, gateLog: `${LOG}/${t.id}-integrate.txt`, rerunLog: `${LOG}/${t.id}-rerun.txt`,
          projects, notes: rr ? String(rr.notes || '') : 'the re-run agent died', why: keep.why || '', reset: '' }
        flakes.push(flake)
        // An agent that answered red reset the branch itself (its STEP 4); one that answered ok, or died, may have left
        // the merge in, so the script puts the branch back before the lock is released (#397).
        if (!kept && (!rr || rr.ok)) {
          log(`flake: ${t.id} ${rule.projects.join(', ')} -> not kept: ${keep.why}; resetting ${INT_BRANCH} to ${out.old}`)
          const rs = await ask(resetPrompt(t, out, keep.why), { label: `reset:${t.id}`, phase: 'Integrate', schema: RESET })
            .catch(mayHold(`re-run not kept; the limit stopped the reset to ${out.old}`, () => true))
          // The reset is read from the head it reports, not from its ok alone, as the keep rule reads the re-run (#397).
          const { back, said } = readReset(rs, out.old)
          flake.reset = said
          // A run branch that may hold a merge the run reports failed is no base to start more tickets on.
          if (!back && !halted) { halted = `${flake.reset}, after ${t.id}'s re-run was not kept; no new tickets started`; log(halted) }
        } else log(`flake: ${t.id} ${rule.projects.join(', ')} -> ${kept ? 'passed alone, merge kept' : 're-run failed, reset'}`)
        out = kept
          ? { ...out, ok: true, mergeSha: rr.mergeSha, headSha: rr.headSha, notes: `the gate's tests failed only in ${rule.projects.join(', ')}, which the change cannot reach; they passed alone and the rest of the check passed (#375). ${flake.notes}`, flake }
          : { ...out, ok: false, notes: `re-run failed: ${keep.why}. ${flake.reset ? `${flake.reset}. ` : ''}${out.notes}`, flake }
      } else if (out && !out.ok && !(out.conflictFiles || []).length) log(String(out.notes || '').startsWith(NO_SUBJECT) ? `${t.id}: no merge made, no gate ran: ${out.notes}` : `${t.id}: integration gate red; no re-run: ${rule.why}`)
      if (out && out.ok && out.headSha) verifiedTip = out.headSha
      return out
    }))
    const release = await lockFiles(t, rev.changedFiles || [])
    let integ, conflict = null, rev2 = null
    try {
      integ = await merge(false, impl, rev)
      const files = (integ && !integ.ok && integ.conflictFiles) || [] // empty-ok: a null first leaves integ null, failed below as integrate 'agent died'
      if (files.length) {
        // Back to its lane (#279): the resolve and a second review run in the ticket's own worktree outside the
        // integration lock, holding its file locks, and the retry merges once; a second conflict fails the ticket.
        at.stage = 'resolve'
        log(`${t.id}: conflict at integrate in ${files.join(', ')}; back to its lane to back-merge ${INT_BRANCH} into ${impl.branch}`)
        const res = await withSlot(() => ask(resolvePrompt(t, impl, rev, files, verifiedTip), { label: `resolve:${t.id}`, phase: 'Integrate', schema: RESOLVE }))
        if (!res || res.outcome !== 'resolved') {
          integ = { ok: false, mergeSha: '', notes: `conflict in ${files.join(', ')} not resolved: ${res ? res.notes : 'resolve agent died'}`, conflictFiles: files }
          conflict = { files, resolved: false }
        } else {
          at.stage = 'review'
          const head = { ...impl, headSha: res.headSha }
          rev2 = await withSlot(() => ask(reviewPrompt(t, head, { tip: res.tip, files, notes: res.notes }), { label: `review:${t.id}`, phase: 'Review', schema: REVIEW }))
          if (!rev2 || rev2.outcome !== 'committed') {
            conflict = { files, resolved: false }
            if (rev2 && rev2.outcome === 'needs-human') { results[t.id] = { stage: 'review', ...rev2, impl, rev1: rev, conflict }; grill(t, `The second review, after a conflict at integrate, stopped on: ${rev2.question}`); return false }
            return fail(t, 'review', { ...(rev2 || { why: 'agent died' }), impl, rev1: rev, conflict })
          }
          at.stage = 'integrate'
          const second = await merge(true, { ...head, headSha: rev2.headSha }, rev2)
          const again = (second && !second.ok && second.conflictFiles) || [] // empty-ok: a null second leaves integ null, failed below as integrate 'agent died'
          integ = again.length ? { ...second, notes: `still in conflict after the back-merge, in ${again.join(', ')}; reported, not merged. ${second.notes}` } : second
          conflict = { files: [...new Set([...files, ...again])], resolved: !!(second && second.ok) }
        }
      }
    } finally {
      release()
      if (conflict) {
        conflicts.push({ id: t.id, issue: t.issue, ...conflict })
        log(`conflict: ${t.id} ${conflict.files.join(', ')} -> ${conflict.resolved ? 'resolved' : 'unresolved'}`)
      }
    }
    if (!integ || !integ.ok) return fail(t, 'integrate', { why: integ ? integ.notes : 'agent died', conflict, flake: integ ? integ.flake : undefined, impl, rev: rev2 || rev, rev1: rev2 ? rev : undefined })

    const last = rev2 || rev
    results[t.id] = { stage: 'integrated', outcome: impl.complete ? 'integrated' : 'partial', mergeSha: integ.mergeSha, outstanding: impl.outstanding,
      summary: impl.summary, findingsFixed: [...rev.findingsFixed, ...(rev2 ? rev2.findingsFixed : [])], delegatedDecisions: impl.delegatedDecisions, conflict, flake: integ.flake,
      changeRequests: { implement: impl.changeRequests || [], review: [...(rev.changeRequests || []), ...(rev2 ? rev2.changeRequests || [] : [])] } }
    log(`${t.id}: integrated ${integ.mergeSha}${last === rev2 ? ' after a second review' : ''}`)
    return true
}

// A lane awaits a ticket's implement stage only: its review and integrate run as a tail while the lane picks its
// next ready ticket (#136), and the ticket settles, for the tickets it blocks, when that tail ends. The lane
// returns once every tail has.
const runLane = async (owner, queue) => {
  const tails = []
  // A stop is the usage limit's (#710), not a lane that threw: the ticket is stopped, and counts as no failure.
  const guard = (t, at, p) => p.catch((e) => isStop(e) ? stop(t, at.stage, e.note ? { note: e.note } : undefined) : fail(t, at.stage, { why: `lane threw: ${e && e.message ? e.message : e}` }))
  while (queue.length) {
    // The ticket this lane would take now but for the path waits (#665): if a path predecessor holds it, its wait
    // starts here, when the lane is free for it.
    const next = queue.find((q) => laneBlockers(q).every((b) => b in settled))
    if (next) startPathWait(next)
    const t = queue.find(ready)
    if (!t) {
      // A path edge is waited on until it clears, by release or settle, never on an implement already judged (#1385).
      const waitFor = queue.flatMap((q) => [
        ...laneBlockers(q).filter((b) => !(b in settled)).map((b) => ({ id: b, on: done[b] })),
        ...pathPreds(q).filter((p) => !cleared(q, p)).map((p) => ({ id: p.id, on: edgeOpen[edgeKey(q, p)] })),
      ])
      log(`${owner}: nothing ready; waiting on ${[...new Set(waitFor.map((w) => w.id))].join(', ')}`)
      await Promise.race(waitFor.map((w) => w.on.then(() => true, () => false)))
      continue
    }
    queue.splice(queue.indexOf(t), 1)
    const out = await guard(t, { stage: 'implement' }, implement(t))
    const at = { stage: 'review' }
    if (out && typeof out === 'object') {
      // The edges behind it are judged on its committed diff before its tail starts (#1385).
      releaseBehind(t, out)
      tails.push(guard(t, at, finish(t, out, at)).then((ok) => settle(t, ok)))
    } else settle(t, out)
  }
  await Promise.all(tails)
}

phase('Implement')
skipUnmet()
await Promise.all(Object.entries(lanes).map(([owner, queue]) => runLane(owner, queue)))
// Every predecessor has settled once the lanes have, so the last clocks are all that is left (#665).
await Promise.all(Object.values(pathWatch))
log(`path waits: ${pathWaits.length}` + pathWaits.map((w) => `\n  ${w.id} behind ${w.behind.map((p) => p.id + (p.released ? ' (released)' : '')).join(', ')}: ${w.minutes === null ? 'not measured' : `${w.minutes} min`}`).join(''))
log(`path releases: ${pathReleases.length}` + pathReleases.map((r) => `\n  ${r.id} behind ${r.behind}: ${r.why}`).join(''))

// The closing check (#629), once every lane has settled, so no merge lands after it; it runs beside the grills still
// going, which write no file in the integration worktree. The verdict is read from the log's last line, not from the
// agent's ok, as the keep rule reads a re-run (#397). A run that integrated nothing has a run branch at its base, so
// there is nothing to judge.
const closeRun = async () => {
  const base = { log: CLOSING_LOG, base: BASE, headSha: '', lastLine: '' }
  const limited = { ...base, log: '', status: 'not-run', why: `${halted}, so no closing check started (#710)` }
  if (usageLimit) return limited
  if (!Object.values(results).some((r) => r.stage === 'integrated')) return { ...base, log: '', status: 'not-run', why: 'nothing integrated tonight, so the run branch is its base' }
  phase('Closing check')
  let c
  try { c = await withSlot(() => ask(closingPrompt(), { label: 'closing', phase: 'Closing check', schema: CLOSING })) } catch (e) { if (isStop(e)) return limited; throw e }
  if (!c) return { ...base, status: 'not-run', why: `the closing-check agent died; its log, if it wrote one, is ${CLOSING_LOG}` }
  const lastLine = String(c.lastLine || '')
  const status = /^check: pass:/.test(lastLine) ? 'pass' : 'fail'
  return { ...base, headSha: c.headSha || '', lastLine, status, why: status === 'pass' ? '' : (c.notes || '') }
}
const [closingCheck] = await Promise.all([closeRun(), Promise.all(grillQueue)])
log(`closing check: ${closingCheck.status}${closingCheck.lastLine ? `: ${closingCheck.lastLine}` : closingCheck.why ? `: ${closingCheck.why}` : ''}`)

phase('Report')
const foregroundT = tickets.filter((t) => t.status === 'foreground')
const outsideT = tickets.filter((t) => t.status === 'outside')
// The night's change requests (#436 Q11), read from the results, one list per kind, for the report's "Change
// requests" section. A lane's, a review's and a grill's entries are each gathered wherever its result is kept. A
// request ticket grilled tonight awaits a decision until Adam's decision comment exists, and is decided after.
const requestsOf = (r) => {
  const own = Array.isArray(r.changeRequests) ? r.changeRequests
    : r.changeRequests ? [...(r.changeRequests.implement || []), ...(r.changeRequests.review || [])] : []
  const grilled = r.grill && typeof r.grill === 'object' ? r.grill.changeRequests || [] : []
  const kept = [r.impl, r.rev, r.rev1].filter(Boolean).flatMap((x) => x.changeRequests || [])
  return [...own, ...kept, ...grilled]
}
// One entry per request and ticket: an implementer and its reviewer may both report the request they share. held is
// true on a request that blocks the ticket whose lane stopped on it after implement (#1470), so the report lists the
// lane under it.
const seen = new Set()
const nightRequests = Object.entries(results).flatMap(([id, r]) => requestsOf(r).map((c) => ({ id, issue: byId[id].issue, ...c,
  held: r.outcome === 'held' && c.blocking === byId[id].issue })))
  .filter((c) => { const key = `${c.id} ${c.number || c.title}`; if (seen.has(key)) return false; seen.add(key); return true })
const grilledRequests = tickets.filter((t) => t.changeRequest === true && results[t.id] && typeof results[t.id].grill === 'object')
const changeRequests = {
  filed: nightRequests.filter((c) => c.filed),
  edges: nightRequests.filter((c) => !c.filed && !c.queued && c.blocking),
  queued: nightRequests.filter((c) => !c.filed && c.queued),
  awaiting: grilledRequests.filter((t) => !results[t.id].grill.decided).map((t) => ({ id: t.id, issue: t.issue, title: t.title, draftDecision: results[t.id].grill.draftDecision })),
  decided: grilledRequests.filter((t) => results[t.id].grill.decided).map((t) => ({ id: t.id, issue: t.issue, title: t.title, decided: results[t.id].grill.decided })),
}
const summary = {
  base: BASE, integrationBranch: INT_BRANCH, halted,
  landedBeforeTonight: col.landed,
  tickets: tickets.map((t) => ({ id: t.id, issue: t.issue, url: t.url, title: t.title, status: t.status, owner: t.owner })),
  blocked: tickets.filter((t) => t.status === 'blocked').map((t) => ({ id: t.id, issue: t.issue, waitsOn: t.blockedBy, why: t.why })),
  claimed: tickets.filter((t) => t.status === 'claimed').map((t) => t.id),
  closeInMorning: closeT.map((t) => ({ id: t.id, issue: t.issue })),
  // A tracker edit (#480): no lane, Route or grill filtered it in, since each reads another status; the report lists it.
  foreground: foregroundT.map((t) => ({ id: t.id, issue: t.issue, title: t.title })),
  // A ticket the human's account did not open or did not label (#1995): no lane, Route or grill ran, as above.
  outside: outsideT.map((t) => ({ id: t.id, issue: t.issue, why: t.why })),
  outOfScope: tickets.filter((t) => !inScope(t)).map((t) => t.id),
  willEndPartial, forecastFailed,
  conflicts, flakes, changeRequests,
  pathWaits, pathReleases,
  closingCheck,
  stopped: Object.entries(results).filter(([, r]) => r.outcome === 'stopped').map(([id, r]) => ({ id, issue: byId[id].issue, stage: r.stage })),
  // The lanes held on their own change request after a red implement check (#1470), each with the requests it is held on.
  held: Object.entries(results).filter(([, r]) => r.outcome === 'held').map(([id, r]) => ({ id, issue: byId[id].issue, on: r.heldOn.map(requestName), lastLine: r.impl.lastLine })),
  results,
}
// After the usage limit (#710) the report is one more agent, so it starts only on a run the limit did not stop; the
// return value lists the stopped tickets for the launching session either way.
let rep = null
try { rep = await ask(reportPrompt(summary), { label: 'report', phase: 'Report', schema: REPORT }) } catch (e) { if (!isStop(e)) throw e }

const ids = (pred) => Object.entries(results).filter(([, r]) => pred(r)).map(([id]) => id)
// Why, in the return value (#280): one entry per failed, skipped and needs-human ticket, with the stage it stopped
// at and a one-line reason, the short form a launching session reads first; the report issue keeps the detail. On
// 2026-10-21 the notice carried ids alone, and why #213 failed and five tickets skipped was rebuilt from the journal.
const REASON_MAX = 300
const oneLine = (s) => { const l = String(s || '').replace(/\s+/g, ' ').trim(); return l.length > REASON_MAX ? l.slice(0, REASON_MAX - 1) + '…' : l }
const reasonOf = (r) => oneLine((r.outcome === 'needs-human' && r.question) || r.why || r.notes || r.summary) || 'no reason recorded'
const entry = (id, outcome, stage, reason) => ({ id, issue: byId[id].issue, outcome, stage, reason })
const fromResults = (outcome) => ids((r) => r.outcome === outcome).map((id) => entry(id, outcome, results[id].stage, reasonOf(results[id])))
// A ready-for-human ticket has no outcome in results, only its grill: say how the grill went. A grill carried from an
// earlier night asked nothing tonight, so its line says carried and already answered (#487): on 2026-10-28 39 carried
// grills each read "grilled on paper, N question(s)", hundreds of questions beside a run that asked 22 (#476).
const grillNote = (id) => {
  const g = results[id] && results[id].grill
  if (!g) return 'grilled on paper'
  // A grill the usage limit stopped (#710) did not die: it keeps its state, and a resume grills it again.
  if (typeof g !== 'object') return String(g).startsWith('grill stopped by the usage limit') ? 'not grilled: the usage limit stopped its grill' : 'grilled on paper: the grill agent died'
  const n = (g.questions || []).length, issue = byId[id].issue
  // The clause before the comma, as the report's rule reads it, so a grill that drops "not re-grilled" still counts.
  return String(g.summary || '').toLowerCase().includes(CARRIED_GRILL.split(',')[0])
    ? `carried, ${n} question(s) already answered on #${issue}`
    : `grilled on paper, ${n} question(s) on #${issue}`
}
const humanWithoutOutcome = humanT.map((t) => t.id).filter((id) => !(results[id] && results[id].outcome))
const reasons = [
  ...fromResults('failed'),
  ...fromResults('held'),
  ...fromResults('stopped'),
  ...fromResults('skipped'),
  ...humanWithoutOutcome.map((id) => entry(id, 'needs-human', humanStage[id] || 'collect',
    oneLine(`${humanWhy[id] || byId[id].why || 'labelled ready-for-human'}; ${grillNote(id)}`))),
  ...fromResults('needs-human'),
]
return {
  halted,
  integrated: ids((r) => r.outcome === 'integrated'),
  partial: ids((r) => r.outcome === 'partial'),
  skipped: ids((r) => r.outcome === 'skipped'),
  failed: ids((r) => r.outcome === 'failed'),
  held: ids((r) => r.outcome === 'held'),
  failures,
  stopped: summary.stopped,
  needsHuman: [...new Set([...humanT.map((t) => t.id), ...ids((r) => r.outcome === 'needs-human')])],
  blocked: summary.blocked.map((b) => b.id),
  closeInMorning: closeT.map((t) => t.id),
  foreground: foregroundT.map((t) => t.id),
  outside: outsideT.map((t) => t.id),
  willEndPartial: willEndPartial.map((w) => w.id), forecastFailed,
  questions: rep ? rep.questions : null,
  mainCheckoutClean: rep ? rep.mainCheckoutClean : null,
  conflicts,
  flakes,
  pathWaits,
  pathReleases,
  closingCheck,
  reasons,
  reportIssue: rep ? rep.issue : null,
  reportUrl: rep ? rep.url : null,
}
