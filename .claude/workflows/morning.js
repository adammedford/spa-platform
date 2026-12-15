export const meta = {
  name: 'morning',
  description: 'Land the mechanical half of an overnight run in three passes: the morning pass replays its pending tracker writes, verifies and pushes its integration branch, opens its one pull request and hands over what only Adam runs; the after pass, once the landing merged, cleans up, applies the confirmed answers and closes the night; the follow-ups pass files the review records\' follow-ups',
  whenToUse: 'The morning after an overnight run, in a foreground session, launched by scriptPath; copy the launch line, with every argument, from docs/agents/landing-work.md -> "The morning\'s launches": the morning pass, the draft Confirm check, the follow-ups pass, and the pass once Adam has landed the pull request',
  phases: [
    { title: 'Replay', detail: 'the morning pass: one agent finds the one open Overnight <date> issue, checks for the pending-writes file first, then applies it in order, recording each line, and renames it when every line is applied; it returns no comment' },
    { title: 'Verify', detail: 'the morning pass: one agent, first the merged-PR check (#661): a landing pull request already merged is reported as such, and none of the steps below runs; otherwise eight steps each a stop: the main checkout, the base, the lane worktrees, the check, the push with the hook, one pull request, CI on the exact head, a review record naming it; then, when the open pull request\'s description names an older head, one agent writes the description the script refreshed' },
    { title: 'Hand-over', detail: 'the morning pass: one index of the Overnight issue\'s comments and one reader of the earlier hand-overs of the night when it shows one (#969), through the verified read, up to three reads in all, a hand-over it could not hold being posted whole (#1694); then one agent posts the hand-over the script wrote as ## Morning <date> on the Overnight issue: whole the first time, as ## Morning <date> (delta) with only the changed sections on a later pass, and not at all when identical to the latest. It applies nothing and files no follow-up: it names the after pass\'s and the follow-ups pass\'s launches (#1082). The after pass\'s own Hand-over posts ## After <date> by the same rule' },
    { title: 'Check', detail: 'confirmFile only, one read agent: returns the issue\'s comments and the draft Confirm; the script sorts the questions with Apply\'s own code, prints the counts and lists, and stops (#302)' },
    { title: 'After', detail: 'after: true only (#635): one agent refuses a closed Overnight issue, and refuses until the merged landing pull request\'s head, matched to the head the morning verified, is in a fresh origin/main; then it closes, unassigns and removes worktrees whose tips are on origin/main, the integration worktree last, and prunes; then it runs tools/scratch_sweep.py --apply and reports its exit and last line, which fail nothing (#943). Apply follows, gated on the landed head\'s review record and CI, then one agent posts ## After <date>, a delta of it or nothing by the Hand-over rule (#969), and closes the issue once every question is settled and the pass refused nothing' },
    { title: 'Apply', detail: 'the after pass: one index of the Overnight issue\'s comments, one body reader per batch of the questions and Confirm comments, through the verified read, which reads again, up to three reads in all, only what a return did not hold and refuses Apply naming each comment it could not hold (#1694), one classifier, then at most maxParallel appliers: the chain (commit appliers on integrator/morning-<date>, and those that edit a ticket body another may write) one at a time, tracker-only appliers in parallel; follow-ups an answer asks for are filed, edits to other tickets applied; nothing is classified with no Confirm comment' },
    { title: 'Follow-ups', detail: 'followups: true only (#1082): one courier runs tools/follow_ups_reader.py window and returns its record (#1714): the Overnight <date> issue, open or closed, the discovery start and the checkpoint the earlier ## Morning and ## Follow-ups comments recorded, judged on disk; it is asked again, up to COURIER_READS reads, on a return the script cannot hold, and the pass halts naming the reader and its command when none holds; one reads the pull requests into main the window reaches (open, merged since, recorded since; every one with no checkpoint) as an index of their records, and the open Apply tickets of every night; one record reader per batch returns the latest records\' bodies and the follow-ups already filed; the script reads each follow-ups table, and one filer files the rows no issue holds. Then one index of the issue\'s comments, one reader of the night\'s earlier follow-ups comments when it shows one, and one agent posts ## Follow-ups <date>, which records the new checkpoint only when every read and filing completed: whole the first time, as ## Follow-ups <date> (delta) later, and not at all when the checkpoint was kept and only the discovery clock differs' },
  ],
}

// ---------------------------------------------------------------- what this is
// The morning spec (#78), built under #263; its proofs on real runs are #264. It does the landing's
// mechanical half and stops exactly where a human decision or an unreviewed change begins (#78 ->
// "Solution"): it never merges, because Adam runs the landing script (#78 grill Q2), and it reviews
// nothing, because a review is review-queue's or a /code-review session's (Q4). What it can decide
// in code it decides here, so its companion can hold it: which issue the run is, which questions
// exist and which a Confirm comment confirmed, whether a review record clears the head, how many
// appliers run and which run together, and the hand-over's text. The judgement and every tool call
// stay in the agents. Test companion: morning_tests.mjs beside this file.
//
// Four passes (#1082). The morning pass is Replay, Verify (with the description refresh) and the
// hand-over: what the morning is for, and cheap. It applies no answer and files no follow-up, also when
// Verify finds the landing already merged; its hand-over names the after pass's and the follow-ups
// pass's launches instead. The after pass applies the confirmed answers, gated on the landed head. The
// follow-ups pass files the review records' follow-ups on demand, and posts what it did as
// "## Follow-ups <date>" on the night's Overnight issue. The draft check sorts a draft Confirm. On
// 2026-11-05 (#1071) a morning that stopped at Verify still ran Apply dry with nine agents and
// Follow-ups with 44, 80% of the run's tokens, and Follow-ups still ended incomplete.
//
// Launch (Workflow tool), by scriptPath so the landed file runs and not a session's snapshot: the
// four launch lines, each complete, are in docs/agents/landing-work.md -> "The morning's launches"
// (#489), and morning_tests.mjs holds them to badArguments below, so they are not copied here.
// Arguments (#78 -> "Arguments"), and no others: an unknown one is refused, so a misspelt `after`
// can never run the wrong mode.
//   date         YYYY-MM-DD, the night's date as its Overnight issue's title carries it. One of date
//   issue        and issue is required; issue is the Overnight <date> issue's number, and the date is
//                read off its title. Given both, they must agree.
//   repo         required  the main checkout, an absolute path. Written only under its run log.
//   wt           required  the worktree root the run used, as the overnight workflow names it:
//                          <wt>/overnight is the integration worktree, <wt>/<owner>-<task id> each
//                          ticket's (#136; <wt>/<owner> on runs before it).
//   after        optional  boolean, default false: the post-landing mode (#78 grill Q10).
//   maxParallel  optional  positive integer, default 3: agents in flight at once, the most appliers
//                          Apply dispatches, and the bound on the record readers (#78 -> "Agent budget").
//   confirmFile  optional  an absolute path to a draft Confirm comment (#302). The run is then the
//                          draft check alone: it reads the issue and the file, sorts the questions
//                          the way the after pass's Apply would, prints the result and stops. wt is
//                          not needed for it, and after is refused beside it.
//   followups    optional  boolean, default false: the follow-ups pass (#1082). It reads no worktree,
//                          so wt may be left out, and wt and after: false beside it are accepted and
//                          ignored; after: true and confirmFile are refused beside it. false runs the
//                          morning pass.
//
// The draft check (#302). A Confirm is read by its first sentence and by the first word of each
// "Q<n>:" line, and nothing showed the human what a draft would do until it was posted: on 2026-10-22
// the draft for #286 opened with a bare "Confirm", which confirms only its override lines, and two of
// those opened "No". With confirmFile, one read agent returns the issue's comments and the file's
// text; the script sorts the questions through sortAnswers, the code Apply runs, with the draft as the
// one Confirm comment, and returns the counts and lists. It classifies nothing, runs no applier or
// verify agent and writes nothing. It fails only on a question number no questions comment yields; a
// leading "no" is a normal override, listed and never a failure.
//
// Agent budget: seven in #78 -> "Agent budget"; #292 added the follow-ups reader and filer (nine),
// #319 the comments index (ten), #514 the window reader (eleven); #1082 then split that budget by
// pass. The morning pass (#1082): Replay 1, Verify 1, and Hand-over 1 comments index (#969) and 1
// poster, or none when the hand-over is identical to the latest earlier
// one: four, besides the one reader of the night's earlier hand-overs when there is one, started at most
// VERIFIED_READS times in all, since the verified read reads again only what a return did not hold (#1694).
// The issue lookup
// is the Replay agent's first step, not an agent of its own. A re-run whose open pull request's
// description names an older head than the branch's adds one, the description writer (#300). A
// morning whose landing pull request is already merged (#661) takes the same four at most: Verify
// reports the merge in place of steps 1 to 8, and no description writer runs. The after pass (#635
// Q27): 1 cleanup agent, whose first step is the lookup, then Apply's 1 comments index, the body
// readers, 1 classifier and at most maxParallel appliers in the bounded grouping, and 1 agent for the
// After comment and the close, none when the comment is identical and the issue stays open: seven at
// the default, besides the body readers, and the reader of the night's earlier After comments when there
// are any (#969), each read through the verified read: VERIFIED_READS reads in all, so at most three
// times the first read's readers, and a read again starts readers only for the comments still missing,
// packed afresh. The body readers' cost rule (#661 Q24): the questions and Confirm comments are packed in
// order toward a 24,000-byte body budget (BATCH_BYTES), one reader per batch, and a comment larger than
// that is read alone; no total cap on the readers is imposed here. That is a packing target, not a hard
// bound on a return's size, and not an exact one-reader-per-24-KB formula. The follow-ups pass (#1082): 1 window courier, which runs
// tools/follow_ups_reader.py's window step, whose first step is the lookup (#514, #1714), and its
// re-asks, at most COURIER_READS - 1 more when a return is not held; 1 reader, one part reader per READ_PART_BYTES of what that reader read
// (#1649), one record reader per batch of the latest records it indexed, at most 1 filer (#292), then 1
// comments index, and 1 poster, or none when the follow-ups comment is identical with the discovery
// clock masked: six, besides the window courier's re-asks, the part and record readers and the one reader of the night's earlier
// follow-ups comments when there is one, started at most VERIFIED_READS times. A night reads two or three parts and one
// batch of records or none; a backfill, with no checkpoint, about fifteen parts (2026-12-10: 322 pull
// requests, 213 KB of listing and index) and about twenty batches (#514: 455 KB of latest records with
// a table on 2026-10-31). A window record that says the read failed runs neither the reader nor its
// parts (#1649), and a window courier whose return is never held halts the pass after it (#1714).
//
// A second hand-over on one night (#969). A pass run twice posted its whole hand-over twice: #799
// carries a "## Morning 2026-11-04" of 46 KB and a second of 42 KB, and 15 comments across the tracker
// were byte-for-byte copies of an earlier one. So before it posts, a pass looks in its index of the
// issue's comments for Adam's comments headed exactly "## Morning <date>" (the after pass: "## After
// <date>"; the follow-ups pass: "## Follow-ups <date>") or that with " (delta)", and reads the latest
// whole one and the latest delta after it in one reader. The first
// hand-over of a night is posted whole. A later one is diffed against the latest whole one, section by
// section ("### " blocks, and the opening as "Opening"), and posted as "<heading> (delta)": a link to
// the whole comment it extends, each changed section whole, each unchanged one as "### <title>
// (unchanged)", each one gone as "### <title> (removed)". Every delta extends the whole comment, never
// another delta, so a reader needs those two comments at most. A hand-over identical to the latest
// earlier one, whole or delta, is not posted, whatever its section titles (#1132), and the return says
// so. A read that failed, a delta with no whole comment before it, or any other hand-over whose section
// titles repeat is posted whole, and the first is named: posting it again costs bytes, losing it costs
// the hand-over.
//
// An already merged landing pull request (#661, from #706 Q21 to Q29). On 2026-10-30 Verify stopped
// at step 6 because #620 had merged, and the hand-over said "Review record: none" and "CI: none" and
// repeated the landing command; on 2026-10-29 tools/land.sh had pruned the integration branch and
// Verify stopped at step 2 (#476). Apply ran on neither. So Verify looks for a merged landing pull
// request first, before any step that needs the integration branch, and reports it as state, never
// as a step number: prState, merge {commit, mergedAt}, the merged pull requests it found, and the
// outcome merged, which is not a stop. judgeVerify refuses a malformed or ambiguous report and judges
// the rest with the after pass's own checks (judgeLanding, judgeEvidence): the merged head matched to
// the head an earlier morning verified, contained in a fresh origin/main, and its review record and
// CI. The morning applies nothing over it (#1082 Q4): the hand-over calls the pull request merged,
// names the evidence the after pass's Apply needs or the reason it will not run, carries no landing or
// review command, and names the after pass's launch, which applies, cleans up, settles and closes.
//
// The after pass (#635, from #659 Q22 to Q33). A Confirm posted after the landing had no applier,
// and nothing closed an Overnight issue: on 2026-10-29 nine stood open, #129 with 24 answers never
// applied. So the after pass runs cleanup, Apply, the hand-over and the close, in that order (Q27).
// Its first agent refuses a closed issue before anything else (Q31) and refuses unless the merged
// landing pull request's head, matched to the head the morning's verify.json recorded when there is
// one, is in a freshly fetched origin/main (Q23); it never needs the integration branch, which the
// landing deleted. Containment proves the landing, not the review, so Apply also needs the review
// record naming that head to say merge and its CI to be green, both read again. Apply sorts every
// confirmed question, whatever its date (Q24): the classification is reused by its inputs, which carry
// each answer's authority, but no applier's phase file is, so each applier checks its effect is still
// in place before it skips it. The pass posts "## After <date>", leaving the "## Morning <date>"
// comment the row source (Q25), and closes the issue only when every question is settled, answered
// no, applied, or held by a ticket the comment names (Q28, Q29), and the pass refused nothing (Q26).
// Once the worktrees are removed and pruned, the cleanup agent runs tools/scratch_sweep.py --apply in
// the main checkout (#943): on 2026-11-04 the overnight log held 1.78 GB, 92% of it caches probes had
// left behind. Its exit and last line go in the Cleanup section of the After comment; a non-zero exit
// is reported there and nowhere else, so it is no refusal and keeps nothing open.
// A commit answer is applied only once its commit is on origin/main, and its source ticket never
// holds it (Q30), so a morning branch not yet landed keeps the issue open and is named.
//
// The comments are read by the phase that uses them (#319). Replay once returned the issue's body and
// every comment verbatim, and on 2026-10-22, with no pending-writes file, it took 7.4 minutes and 108k
// tokens, most of it carrying sheets of 263 questions through its return. Replay now checks for the
// pending-writes file before any replay step and returns no comment; Apply's readers return them, for
// the questions, the Confirm comments and the hand-over's open lists. On 2026-10-31 the one reader could
// not hand back #659's comments, on two runs: both hand-overs on #659 (6543854407, 6545142123) say a
// safety classifier stopped the verbatim return, and neither names a size or a return limit. #659's
// eleven comments are about 75 KB, its Confirm comment 18 KB. Whether size is what trips the classifier is
// not established; the change keeps any one return small and puts no body in the index. An index agent
// returns each comment's author, URL, size and the head of its body, the script picks the questions
// and Confirm comments with the readers' own predicates, and one reader per batch of at most
// BATCH_BYTES returns those bodies.
//
// Follow-ups (#292). A finding a review carries rather than holds on gets filed as a ticket. The
// review-queue workflow ends a record's findings with a follow-ups table of the carried findings that
// name no open ticket; the follow-ups pass (#1082) reads the table of the latest record on each pull
// request into main its window reaches (open, merged since its checkpoint, or recorded since it; see
// "follow-ups, the window", #514), and files each row no issue already holds, with a "**Raised by:** #<pr>" line and a link
// to the record, as neither a sub-issue nor a blocker (docs/agents/tracker-policy.md). Neither Verify's
// verdict nor a Confirm comment gates it: the review decided the finding, and the night did not. Each
// carries the "**Touches:**" line its place derives and no "**Owner:**" line, since those paths derive
// the owner (#1070, #973), or is filed ready-for-human with the integrator's Owner line, saying why it
// has no Touches line, and is filed only when tools/ticket_shape.py passes its body (#479).
//
// Open Apply tickets (#481). The same reader lists the open "Apply Q<n> of Overnight <date> to #<m>"
// tickets of every night, and the follow-ups comment lists each, oldest first, as a step of its own:
// its target and its Confirm URL (#1082 Q2). See "open Apply tickets" below.
//
// The follow-ups pass (#1082). Its first agent finds the Overnight <date> issue, open or closed (Q9):
// it posts on a closed one without reopening it, and refuses only a date with no such issue, before
// any other agent runs. The comment it posts, "## Follow-ups <date>" (Q16: the follow-ups comment, not
// a hand-over), holds the Follow-ups window line last, what was filed and the open Apply tickets; the
// next pass's window reads the checkpoint from it and from the earlier "## Morning" comments alike (Q7,
// Q10). A later one on the same night follows #969's rule as "## Follow-ups <date> (delta)", except
// that a pass that kept the checkpoint compares its text with the discovery clock masked, so a re-run
// whose only change is the clock posts nothing, and a pass that advanced it always posts (Q10).
const A = args || {}
const KNOWN_ARGS = ['date', 'issue', 'repo', 'wt', 'after', 'maxParallel', 'confirmFile', 'followups']
const badArguments = (a) => {
  const bad = []
  const abs = (p) => typeof p === 'string' && p.startsWith('/') && p.length > 1
  const count = (v) => Number.isInteger(v) && v > 0
  for (const k of Object.keys(a)) if (!KNOWN_ARGS.includes(k)) bad.push(`${k}: not an argument of this workflow; it takes ${KNOWN_ARGS.join(', ')}`)
  if (a.date === undefined && a.issue === undefined) bad.push('date or issue: one is required, e.g. "date": "2026-10-21" or "issue": 226 (the Overnight <date> issue)')
  if (a.date !== undefined && (typeof a.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.date))) bad.push('date: YYYY-MM-DD, the night the Overnight issue is titled for')
  if (a.issue !== undefined && !count(a.issue)) bad.push('issue: the Overnight <date> issue\'s number, a positive integer')
  if (!abs(a.repo)) bad.push('repo: the main checkout as an absolute path, e.g. /Users/adammedford/Projects/spa-platform')
  if (a.confirmFile !== undefined && !abs(a.confirmFile)) bad.push('confirmFile: the draft Confirm comment\'s file as an absolute path')
  if (a.confirmFile !== undefined && a.after === true) bad.push('confirmFile: the draft check runs alone; drop after, or drop confirmFile')
  if (a.followups !== undefined && typeof a.followups !== 'boolean') bad.push('followups: true or false, a boolean (the string "true" is refused)')
  if (a.followups === true && a.after === true) bad.push('followups: the follow-ups pass runs alone; drop after, or drop followups')
  if (a.followups === true && a.confirmFile !== undefined) bad.push('followups: the follow-ups pass runs alone; drop confirmFile, or drop followups')
  // The follow-ups pass reads no worktree, so wt beside it is accepted and ignored (#1082 Q15).
  if (a.followups === true) { /* no worktree is read or made */ } else if (a.confirmFile !== undefined && a.wt === undefined) { /* the draft check makes and reads no worktree */ } else if (!abs(a.wt)) bad.push('wt: the worktree root the run used, an absolute path, e.g. /Users/adammedford/.worktrees/overnight-2026-10-21')
  else if (abs(a.repo) && (a.wt === a.repo || a.wt.startsWith(a.repo.replace(/\/+$/, '') + '/'))) bad.push('wt: must lie outside repo; no worktree is made under the repository')
  if (a.after !== undefined && typeof a.after !== 'boolean') bad.push('after: true or false, a boolean (the string "true" is refused)')
  if (a.maxParallel !== undefined && !count(a.maxParallel)) bad.push('maxParallel: a positive integer (default 3)')
  return bad
}
const BAD_LAUNCH = badArguments(A)
if (BAD_LAUNCH.length) {
  // Stops here: no agent is started, nothing is read or written.
  return { halted: 'bad launch; no agent started. Fix each argument and relaunch with all of them:\n- ' + BAD_LAUNCH.join('\n- ') }
}
const REPO = A.repo.replace(/\/+$/, '')
const FOLLOWUPS_PASS = A.followups === true
// The follow-ups pass ignores a wt it is given (#1082 Q15): its prompts name no worktree.
const WTROOT = FOLLOWUPS_PASS ? '' : (A.wt || '').replace(/\/+$/, '')
const CHECK = A.confirmFile !== undefined
const AFTER = A.after === true
const MAX_PAR = A.maxParallel || 3
// The night's git-ignored log directory (.gitignore: .scratch/*/log/), where the overnight run left
// its check logs and its pending-writes file. The morning writes only under morning-<date>/ there,
// apart from the pending file's progress file and its rename, which #78 -> "Replay" puts beside it.
const LOG = `${REPO}/.scratch/overnight/log`
// Adam's account, the one whose Confirm comment confirms a night (#78 -> "Apply": "Adam's comment on
// the Overnight issue beginning Confirm"; ADR-0021). The Replay agent returns each comment's author as
// its login, so a Confirm from any other account confirms and overrides nothing.
const ADAM = 'adammedford'
const PARENT_ISSUE = 51 // the parent the overnight workflow files plan-row tickets under (#78 -> "Apply")
const READER = `python3 -I ${REPO}/tools/review_record.py` // the repository's one record reader (#67)
// The Overnight report's ticket reader (#971): its `report` command reads the body's `## Tickets` table,
// or a body of an earlier night's shape, into rows, claimed branches and morning steps, as the retro does.
const REPORT_READER = `python3 -I ${REPO}/tools/retro_record.py report`
const TRAILER = 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>'
const paths = (date) => ({
  mdir: `${LOG}/morning-${date}`,
  pending: `${LOG}/pending-${date}.jsonl`,
  intBranch: `overnight/${date}`,
  intWt: `${WTROOT}/overnight`,
  morningBranch: `integrator/morning-${date}`,
  morningWt: `${WTROOT}/morning`,
  landWt: `${WTROOT}/land`,
})
// The integration pull request's merge subject describes the run and takes neither of the landing
// guide's row-landing forms, "Merge task <id>: ..." and "Merge part of task <id>: ...", because
// tools/roadmap.py reads every merge subject on main and the lane merges inside the branch already
// carry the rows (#78 -> "Verify" step 6; docs/agents/landing-work.md -> "Land it").
const ROW_FORM = /^Merge (part of )?task\b/i
const subjectFor = (date) => `Land the overnight run of ${date}`

// ---------------------------------------------------------------- keys, agents and slots
// A stable key for a phase's inputs: FNV-1a over JSON with sorted keys. No clock and no randomness,
// which a Workflow script may not use, so a resumed run computes the same key from the same inputs.
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',')}}`
    : JSON.stringify(v === undefined ? null : v))
const key = (v) => {
  let h = 0x811c9dc5
  const s = stable(v)
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h.toString(16).padStart(8, '0')
}

let agentsRun = 0
let running = 0
const waiting = []
const slot = async (fn) => {
  if (running >= MAX_PAR) await new Promise((resolve) => waiting.push(resolve))
  running++
  try { return await fn() } finally {
    running--
    const next = waiting.shift()
    if (next) next()
  }
}
const run = (prompt, opts) => slot(() => { agentsRun++; return agent(prompt, opts) })

// ---------------------------------------------------------------- what every prompt carries
// The overnight workflow's house rules by copy, with #78's three differences only: the integration
// branch and the morning branch may be pushed, with the hook running; the landing script is never
// run and no Confirm comment is written; and the pending-writes file is replayed, never written.
// A prohibition is prose and every command an agent is told to run is a backtick span, which is
// what the companion searches for forbidden commands.
const HOUSE = (mdir) => `House rules (a morning session; Adam reads the hand-over, and nobody answers questions while you run):
- The main checkout ${REPO} is Adam's. Never commit, checkout, switch, stash, reset or build there. The only files you may write there are under ${mdir}/, and the pending-writes file's progress file and its rename in ${LOG}/; git's own bookkeeping for fetches and worktrees is the only other change.
- The tracker is GitHub Issues. Run every \`gh\` command with \`cd ${REPO} &&\` in front so it resolves this repository. A multi-line comment or body goes through a file you write under ${mdir}/ and \`--body-file <that file>\`.
- If \`gh\` fails because GitHub is unreachable, stop and report it as your reason. The morning replays the pending-writes file and never writes one: a tracker write you cannot make is a failure you report, never a line you queue.
- Never write a comment that begins "Confirm" or "Approved" on any issue: a confirmation is Adam's act (docs/agents/tracker-policy.md; #78 grill Q7).
- Never run the landing script, tools/land.sh: Adam runs it (#78 grill Q2). Never merge, rebase or cherry-pick into any branch, never tag, never pass --admin or --no-verify, never force-push, never delete a branch (#71 owns deletion), and never remove a worktree by force.
- Only two branches may be pushed, each with the pre-push hook running: the integration branch and the morning branch. Before a push, compare the remote tip with the local one: equal, skip the push; not an ancestor of the local tip, stop, because someone else pushed and the morning never force-pushes.
- Begin every Bash command that touches a worktree with \`cd <worktree> &&\`, and use \`git -C <path>\` for every git command. A bare \`git commit\` lands on Adam's branch.
- To change an existing file with Edit or Write, open it with the Read tool first in this session, not with \`cat\`, \`head\` or \`sed -n\`: for a file you will change, this rule overrides the auto-mode advice to read with Bash. Open it with Read again after anything else wrote it (a script, the check, a merge, \`git\`). Otherwise make the change with a short script written to a file under your scratchpad and run by its path. Edit and Write refuse a file not read since its last write: 16 calls went to that refusal on 2026-10-18 and 16 over the four launches from 2026-10-19 to 2026-10-21 (#109).
${WTROOT ? `- Worktrees live under ${WTROOT}. Never create one under the repo.` : '- This pass reads and makes no worktree: never create one, under the repo or anywhere else.'}
- AGENTS.md's rules hold: owner paths only (OWNERSHIP.md); never log a secret, token, cookie, code or state value.
- Commit messages end with the attribution line "${TRAILER}" (or the one this session's own attribution reminder names, if it differs).
- Write each OUTPUT FILE and PHASE FILE line's path exactly as given, and no other file ${WTROOT ? `outside a worktree under ${WTROOT} ` : ''}but a script the edit rule above has you write under your scratchpad.`

// The lookup every first agent does before anything else (#78 user story 38): the run is one open
// issue titled exactly "Overnight <date>", or nothing happens. The script judges the listing the
// agent returns again, so the refusal does not rest on the agent alone.
// open: the after pass's lookup (#635 Q31), which lists closed issues too and stops on one, so a
// closed Overnight issue is refused by name before anything else is read.
// The follow-ups pass's lookup (#1082 Q9) is the window step's, in tools/follow_ups_reader.py.
const CLOSED_STOP = ' A closed Overnight issue is refused (#635 Q31): its comments are not read, and nothing is replayed, applied or cleaned up; a later change of mind goes to a new ticket.'
const LOOKUP = (then, open = false) => (A.issue
  ? `1. The issue. Run \`cd ${REPO} && gh issue view ${A.issue} --json number,title,state,url\`. listing is a one-element list of {number, title, state} from it. Unless its title is exactly "Overnight YYYY-MM-DD"${A.date ? ` with the date ${A.date}` : ''}${open ? ' and its state is OPEN' : ''}, stop here: return the listing with everything else empty or zero, and read, write and replay nothing more.${open ? CLOSED_STOP : ''} ${then}`
  : `1. The issue. Run \`cd ${REPO} && gh issue list --state ${open ? 'all' : 'open'} --search "Overnight ${A.date} in:title" --json number,title,state --limit 100\`. listing is its output, verbatim. Unless exactly one issue in it is titled exactly "Overnight ${A.date}"${open ? ' and its state is OPEN' : ''}, stop here: return the listing with everything else empty or zero, and read, write and replay nothing more.${open ? CLOSED_STOP : ''} ${then}`)

// ---------------------------------------------------------------- the courier read (#1694)
// A courier runs exactly one tools command and returns the record it printed, unchanged (GLOSSARY.md
// -> "Courier", "Tools reader"). The reader judges on disk and prints a small record, so the script
// carries a verdict and no text it would have to cut. This section is written to be copied whole into
// another workflow script, as review-queue's commit-message read will (#1694, ticket 6), and names
// nothing of this script but run, the agent call every script here has.
// - The hold. A record is this read's only when it names the step and the subject it was asked about,
//   each field of `subject` equal, and each list in `lists` holds as many entries as the count beside
//   it states: a courier that dropped an entry, or brought back another step's record or another
//   subject's, has a record that is not this read's.
// - Asked again. Nothing, an error, a throw, an empty record or a record not this read's is asked again,
//   up to COURIER_READS reads in all, the bound the morning's re-reads and review-queue's body reads keep
//   (#1694, Implementation Decisions). A tools reader writes nothing but its run-log record, so asking
//   again is safe; implement-ticket's couriers stop at once instead, because its tool steps write.
// - Halted. A read that no return held halts the step: its reason names the reader and the label, the
//   last fault, and the command to run by hand, as #1661's halt named the reader.
// A record that is held is the reader's verdict, whatever it says, and its caller judges it: a refused
// lookup or a failed read is held and never asked again.
const COURIER_READS = 3
const COURIER_READ = {
  type: 'object',
  properties: { record: { type: 'object' }, exit: { type: 'integer' }, error: { type: 'string' } },
  required: ['record', 'exit', 'error'],
}
const courierReadPrompt = (command) => `You are a courier. Run exactly one Bash command, giving that Bash call a timeout of 600000 ms, and nothing else:

\`${command}\`

It prints one JSON record on one line. Return that record exactly as printed, parsed but unchanged, as record ({} when it printed none), and the command's exit code as exit. error is "" unless the command could not be run, and then says why. Do not run it a second time, do not run any other command, do not edit or write any file, and do not interpret, shorten or repair the record: the script judges it.`
// The fault of a courier's return, or "" when its record is held.
const courierFault = (got, subject, lists) => {
  if (!got) return 'returned nothing'
  if (got.error) return `returned an error: ${got.error}`
  const r = got.record
  if (!r || typeof r !== 'object' || Array.isArray(r) || !Object.keys(r).length) return 'returned an empty record'
  for (const [k, v] of Object.entries(subject)) if (r[k] !== v) return `returned a record that is not this read's: its ${k} is ${JSON.stringify(r[k])}, not ${JSON.stringify(v)}`
  for (const [list, count] of lists) {
    if (!Array.isArray(r[list]) || r[list].length !== r[count]) return `returned a record that is not this read's: its ${list} holds ${Array.isArray(r[list]) ? r[list].length : 'no list'}, and its ${count} says ${JSON.stringify(r[count])}`
  }
  return ''
}
// courierRead({ command, subject, lists, reader, label, phase }) -> { record, exit, reads } when a return
// is held, else { record: null, reads, halted }. Each read after the first is labelled <label>:<read>.
const courierRead = async ({ command, subject, lists, reader, label, phase: phaseName }) => {
  let fault = ''
  for (let read = 1; read <= COURIER_READS; read++) {
    let got
    try {
      got = await run(courierReadPrompt(command), { label: read === 1 ? label : `${label}:${read}`, phase: phaseName, schema: COURIER_READ, effort: 'low' })
    } catch (e) {
      fault = `threw: ${e && e.message ? e.message : e}`
      continue
    }
    fault = courierFault(got, subject, lists)
    if (!fault) return { record: got.record, exit: got.exit, reads: read }
  }
  return { record: null, reads: COURIER_READS, halted: `the ${reader} courier (${label}) ${fault}, on each of ${COURIER_READS} reads, so its record was not held; run \`${command}\` yourself and read the record it prints` }
}

// ---------------------------------------------------------------- the verified read (#1694)
// A verified read holds each text a reader session returns to an index the script read separately
// (GLOSSARY.md -> "Verified read"). This section is written to be copied whole into review-queue, whose
// twin check will hold the two equal by text (#1694, ticket 5), and names nothing of this script but run
// and parallel, which every script here has.
//   verifiedRead({ entries, ask, schema, budget, label, phase }) -> { texts, extras, unread }
// - entries: [{ key, bytes, tail, head, ...fields }] as an index's jq printed them: the text's UTF-8 bytes,
//   how many newlines it ends in, and its first VERIFIED_HEAD characters ('' when the index carries none).
// - ask(keys, read, missed) -> one reader's prompt for those keys. read counts from 1; missed is '' on the
//   first read, and after it names, for each key, what the last read returned.
// - A reader returns { items: [{ key, text, ...fields }], error, ...the caller's fields of the read }, as
//   schema, the caller's, says.
// - budget: the bytes one reader is given, the caller's argument, stated with its evidence. Entries are
//   packed in order, and a text larger than the budget is read alone.
// - texts: key -> { text, fields }, each held; extras: [{ keys, fields }], the caller's own fields of each
//   well-formed return, untouched; unread: [{ key, fault }], one for every entry not held, naming its fault.
// The hold. A returned text's trailing newlines are set to the index's tail (#1084: a reader drops a final
// newline, and trailing newlines carry nothing); then its bytes and its first VERIFIED_HEAD characters must
// equal the entry's (#724), an empty head skipping the second, and a field the item carries that the entry
// carries too must equal it. The tail counts newlines only, so a dropped trailing space, tab or carriage
// return is a fault (#1694 Q1). A rewrite past the head that keeps the byte count is not caught.
// The faults. Nothing, a throw (#1076), an error, an empty return, a key left out, a stand-in for the text
// and a text short or long are each read again; a key not asked for is ignored. Each entry is read at most
// VERIFIED_READS times in all, the morning's two re-reads and review-queue's three reads (#1694), and a read
// again asks only for the entries still missing, packed by the same budget. An entry whose bytes or tail is
// not a count from 0 to its bytes is named before any reader runs, and then nothing is read (#1098).
// Labels: the first read's k-th reader is <label>:<k>, and read r's is <label>:<k>-retry<r - 1>.
const VERIFIED_READS = 3
const VERIFIED_HEAD = 200
const utf8Bytes = (s) => { let n = 0; for (const ch of String(s)) { const cp = ch.codePointAt(0); n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4 } return n }
const verifiedCount = (n) => Number.isInteger(n) && n >= 0
const verifiedEntryFault = (e) => (!verifiedCount(e.bytes) ? `its index entry has ${'bytes' in e ? `bytes ${JSON.stringify(e.bytes)}` : 'no bytes'}`
  : !(verifiedCount(e.tail) && e.tail <= e.bytes) ? `its index entry has ${'tail' in e ? `tail ${JSON.stringify(e.tail)}` : 'no tail'}` : '')
const verifiedPack = (entries, budget) => {
  const out = []
  let cur = null
  for (const e of entries) {
    if (!cur || cur.bytes + e.bytes > budget) { cur = { entries: [], bytes: 0 }; out.push(cur) }
    cur.entries.push(e); cur.bytes += e.bytes
  }
  return out.map((b) => b.entries)
}
// The text held, or the fault. A count names what the reader returned as well as what the restore made of
// it (#1097): a diagnosis reads that number (#1084), and 262 returned that restores to 261 is no "262, 262".
const verifiedHold = (item, e) => {
  if (typeof item.text !== 'string') return { fault: 'returned no text' }
  const text = item.text.replace(/\n+$/, '') + '\n'.repeat(e.tail)
  const bytes = utf8Bytes(text)
  if (bytes !== e.bytes) {
    const got = utf8Bytes(item.text)
    return { fault: `${got} bytes returned, ${got === bytes ? '' : `${bytes} with its trailing newlines set to the index's ${e.tail}, `}${e.bytes} in the index` }
  }
  if (e.head && Array.from(text).slice(0, VERIFIED_HEAD).join('') !== e.head) return { fault: 'its first characters differ from the index' }
  for (const [k, v] of Object.entries(item)) {
    if (k !== 'key' && k !== 'text' && k in e && JSON.stringify(v) !== JSON.stringify(e[k])) return { fault: `its ${k} is ${JSON.stringify(v)}, not the index's ${JSON.stringify(e[k])}` }
  }
  return { fault: '', text }
}
const verifiedRead = async ({ entries, ask, schema, budget, label, phase: phaseName }) => {
  const bent = new Map(entries.map((e) => [e.key, verifiedEntryFault(e)]).filter(([, f]) => f))
  if (bent.size) {
    const named = [...bent.keys()].join(', ')
    return { texts: {}, extras: [], unread: entries.map((e) => ({ key: e.key, fault: bent.has(e.key) ? `${bent.get(e.key)}, so nothing was read` : `not read, since the index entry of ${named} is bent` })) }
  }
  const texts = {}
  const extras = []
  const last = new Map()
  let missing = entries
  for (let read = 1; read <= VERIFIED_READS && missing.length; read++) {
    const batches = verifiedPack(missing, budget)
    const missed = (b) => (read === 1 ? '' : b.map((e) => `${e.key}: ${last.get(e.key)}`).join('; '))
    const got = await parallel(batches.map((b, k) => () => run(ask(b.map((e) => e.key), read, missed(b)), { label: read === 1 ? `${label}:${k + 1}` : `${label}:${k + 1}-retry${read - 1}`, phase: phaseName, schema })
      .then((r) => ({ r }), (x) => ({ threw: x && x.message ? x.message : String(x) }))))
    batches.forEach((b, k) => {
      const g = got[k] || {}
      const r = g.r
      const whole = g.threw ? `threw: ${g.threw}` : !r ? 'returned nothing'
        : r.error ? `returned an error: ${r.error}`
          : !Array.isArray(r.items) || !r.items.length ? 'returned no item and no error' : ''
      if (!whole) { const { items: _items, error: _error, ...fields } = r; extras.push({ keys: b.map((e) => e.key), fields }) }
      for (const e of b) {
        if (whole) { last.set(e.key, whole); continue }
        const mine = r.items.find((i) => i && i.key === e.key)
        if (!mine) { last.set(e.key, 'was left out of the return'); continue }
        const held = verifiedHold(mine, e)
        if (held.fault) { last.set(e.key, held.fault); continue }
        const { key: _key, text: _text, ...fields } = mine
        texts[e.key] = { text: held.text, fields }
      }
    })
    missing = missing.filter((e) => !Object.hasOwn(texts, e.key))
  }
  return { texts, extras, unread: missing.map((e) => ({ key: e.key, fault: `${last.get(e.key)}, on the last of ${VERIFIED_READS} reads` })) }
}

// ---------------------------------------------------------------- schemas
const COUNTS = { type: 'object', properties: { applied: { type: 'integer' }, skipped: { type: 'integer' }, failed: { type: 'integer' } }, required: ['applied', 'skipped', 'failed'] }
// The pending-writes file's verbs, each counted. create is a change request the overnight run could
// not file (#433; #421 Q2, Q3): only the overnight run queues one, and a create line counts as replayed.
const VERBS = ['comment', 'edit', 'close', 'create']
// What the Replay agent did with each create line it ran: the request it found or filed, and per
// ticket the request blocks, the edge and the comment naming its number (judgeCreates reads it).
const CREATED = {
  type: 'object',
  properties: {
    line: { type: 'integer' }, title: { type: 'string' }, number: { type: 'integer' }, found: { type: 'boolean' }, filed: { type: 'boolean' },
    tickets: { type: 'array', items: { type: 'object', properties: { number: { type: 'integer' }, edge: { type: 'string', enum: ['added', 'present', 'none'] }, comment: { type: 'string', enum: ['posted', 'present', 'none'] } }, required: ['number', 'edge', 'comment'] } },
  },
  required: ['line', 'title', 'number', 'found', 'filed', 'tickets'],
}
const LISTED = { type: 'array', items: { type: 'object', properties: { number: { type: 'integer' }, title: { type: 'string' }, state: { type: 'string' } }, required: ['number', 'title', 'state'] } }
const COMMENT = { type: 'object', properties: { author: { type: 'string' }, createdAt: { type: 'string' }, url: { type: 'string' }, body: { type: 'string' } }, required: ['author', 'createdAt', 'url', 'body'] }
const REPLAY = {
  type: 'object',
  properties: {
    listing: LISTED,
    issue: { type: 'object', properties: { number: { type: 'integer' }, title: { type: 'string' }, url: { type: 'string' }, state: { type: 'string' } }, required: ['number', 'title', 'url', 'state'] },
    phaseFiles: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, inputs: { type: 'string' }, result: { type: 'object' } }, required: ['name', 'inputs', 'result'] } },
    counts: { type: 'object', properties: Object.fromEntries(VERBS.map((v) => [v, COUNTS])), required: VERBS },
    creates: { type: 'array', items: CREATED },
    pending: { type: 'string' }, renamed: { type: 'string' },
    stoppedAt: { type: 'integer' }, reason: { type: 'string' },
  },
  required: ['listing', 'issue', 'phaseFiles', 'counts', 'creates', 'pending', 'renamed', 'stoppedAt', 'reason'],
}
const COMMENT_INDEXED = { type: 'object', properties: { author: { type: 'string' }, createdAt: { type: 'string' }, url: { type: 'string' }, bytes: { type: 'integer' }, tail: { type: 'integer', minimum: 0 }, head: { type: 'string' } }, required: ['author', 'createdAt', 'url', 'bytes', 'tail', 'head'] }
const COMMENTS_INDEX = {
  type: 'object',
  properties: {
    issue: { type: 'object', properties: { number: { type: 'integer' }, comments: { type: 'array', items: COMMENT_INDEXED } }, required: ['number', 'comments'] },
    error: { type: 'string' },
  },
  required: ['issue', 'error'],
}
// A batch of comments, in the verified read's shape: each item's key is the comment's URL and its text the body.
const COMMENT_READ = { type: 'object', properties: { key: { type: 'string' }, text: { type: 'string' }, author: { type: 'string' }, createdAt: { type: 'string' } }, required: ['key', 'text', 'author', 'createdAt'] }
const COMMENTS_BATCH = {
  type: 'object',
  properties: { items: { type: 'array', items: COMMENT_READ }, error: { type: 'string' } },
  required: ['items', 'error'],
}
const VERIFY = {
  type: 'object',
  properties: {
    outcome: { type: 'string', enum: ['ok', 'stop', 'merged'] }, step: { type: 'integer' }, reason: { type: 'string' },
    // The landing's state (#661 Q26), read first: prState, the merged pull requests from the branch
    // (landed), the merge, and the after pass's evidence fields for the merged head.
    prState: { type: 'string', enum: ['open', 'merged', 'none'] },
    landed: { type: 'array', items: { type: 'object', properties: { number: { type: 'integer' }, url: { type: 'string' }, headRefOid: { type: 'string' }, mergeCommit: { type: 'string' }, mergedAt: { type: 'string' } }, required: ['number', 'url', 'headRefOid', 'mergeCommit', 'mergedAt'] } },
    merge: { type: 'object', properties: { commit: { type: 'string' }, mergedAt: { type: 'string' } }, required: ['commit', 'mergedAt'] },
    verifiedHead: { type: 'string' }, originMain: { type: 'string' }, contained: { type: 'boolean' },
    base: { type: 'string' }, forkPoint: { type: 'string' }, head: { type: 'string' }, branch: { type: 'string' },
    pr: { type: 'object', properties: { number: { type: 'integer' }, url: { type: 'string' } }, required: ['number', 'url'] },
    prBodyFile: { type: 'string' }, mergeBodyFile: { type: 'string' }, mergeSubject: { type: 'string' },
    prReused: { type: 'boolean' }, prBody: { type: 'string' },
    merges: { type: 'array', items: { type: 'object', properties: { sha: { type: 'string' }, subject: { type: 'string' } }, required: ['sha', 'subject'] } },
    ci: { type: 'string', enum: ['green', 'red', 'pending', 'none'] }, ciUrl: { type: 'string' }, failingJobs: { type: 'array', items: { type: 'string' } },
    // Step 7's re-run of jobs no hosted runner acquired (#1626): the jobs re-run, and each still
    // unacquired after it as "<name>: <its link>".
    rerunJobs: { type: 'array', items: { type: 'string' } }, unacquiredJobs: { type: 'array', items: { type: 'string' } },
    pushed: { type: 'boolean' }, mainMoved: { type: 'boolean' }, findings: { type: 'array', items: { type: 'string' } },
    worktrees: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, branch: { type: 'string' }, tip: { type: 'string' }, clean: { type: 'boolean' }, ancestor: { type: 'boolean' }, lane: { type: 'string' }, partner: { type: 'string' } }, required: ['path', 'branch', 'tip', 'clean', 'ancestor', 'lane', 'partner'] } },
    oldTip: { type: 'string' },
    lanes: { type: 'array', items: { type: 'object', properties: { issue: { type: 'integer' }, task: { type: 'string' }, outcome: { type: 'string', enum: ['integrated', 'partial', 'failed'] }, complete: { type: 'boolean' }, mergeSha: { type: 'string' }, outstanding: { type: 'string' } }, required: ['issue', 'task', 'outcome', 'complete', 'mergeSha', 'outstanding'] } },
    claimed: { type: 'array', items: { type: 'string' } },
    steps: { type: 'array', items: { type: 'string' } },
    record: { type: 'object', properties: { verdict: { type: 'string', enum: ['merge', 'hold', 'none'] }, head: { type: 'string' }, url: { type: 'string' }, reader: { type: 'string' } }, required: ['verdict', 'head', 'url', 'reader'] },
  },
  required: ['outcome', 'step', 'reason', 'prState', 'landed', 'merge', 'verifiedHead', 'originMain', 'contained', 'base', 'forkPoint', 'head', 'branch', 'pr', 'prBodyFile', 'mergeBodyFile', 'mergeSubject', 'prReused', 'prBody', 'merges', 'ci', 'ciUrl', 'failingJobs', 'rerunJobs', 'unacquiredJobs', 'pushed', 'mainMoved', 'findings', 'worktrees', 'oldTip', 'lanes', 'claimed', 'steps', 'record'],
}
const KINDS = ['no-repo-change', 'integrator-edit', 'workstream-ticket', 'decision-to-record', 'follow-up', 'ticket-edit']
// Every question carries the follow-up and ticket-edit fields, empty when its kind is another (#320),
// so a classifier that leaves one out fails the schema rather than reading as one that stated nothing.
const FOLLOW_UP = { type: 'object', properties: { title: { type: 'string' }, touches: { type: 'array', items: { type: 'string' } }, blockedBy: { type: 'array', items: { type: 'integer' } }, what: { type: 'string' } }, required: ['title', 'touches', 'blockedBy', 'what'] }
const CLASSIFY = {
  type: 'object',
  properties: {
    questions: { type: 'array', items: { type: 'object', properties: { q: { type: 'integer' }, issue: { type: 'integer' }, task: { type: 'string' }, answer: { type: 'string' }, kind: { type: 'string', enum: KINDS }, summary: { type: 'string' }, target: { type: 'integer' }, removeBoxes: { type: 'array', items: { type: 'string' } }, addBlockedBy: { type: 'array', items: { type: 'integer' } }, unstated: { type: 'string' }, followUp: FOLLOW_UP }, required: ['q', 'issue', 'task', 'answer', 'kind', 'summary', 'target', 'removeBoxes', 'addBlockedBy', 'unstated', 'followUp'] } },
    rewrites: { type: 'array', items: { type: 'object', properties: { issue: { type: 'integer' }, questions: { type: 'array', items: { type: 'integer' } }, why: { type: 'string' } }, required: ['issue', 'questions', 'why'] } },
  },
  required: ['questions', 'rewrites'],
}
const MADE = (extra) => ({ type: 'array', items: { type: 'object', properties: { ...extra, questions: { type: 'array', items: { type: 'integer' } } }, required: [...Object.keys(extra), 'questions'] } })
const APPLIED = {
  type: 'object',
  properties: {
    unit: { type: 'string' },
    commits: MADE({ sha: { type: 'string' }, subject: { type: 'string' } }),
    issues: MADE({ number: { type: 'integer' }, url: { type: 'string' }, title: { type: 'string' } }),
    candidates: MADE({ url: { type: 'string' } }),
    rewrites: { type: 'array', items: { type: 'object', properties: { issue: { type: 'integer' }, comment: { type: 'string' } }, required: ['issue', 'comment'] } },
    edits: MADE({ issue: { type: 'integer' }, comment: { type: 'string' }, removed: { type: 'array', items: { type: 'string' } } }),
    edges: MADE({ issue: { type: 'integer' }, blockedBy: { type: 'array', items: { type: 'integer' } } }),
    skipped: { type: 'array', items: { type: 'object', properties: { q: { type: 'integer' }, why: { type: 'string' } }, required: ['q', 'why'] } },
    pushed: { type: 'object', properties: { branch: { type: 'string' }, tip: { type: 'string' }, ok: { type: 'boolean' }, reason: { type: 'string' } }, required: ['branch', 'tip', 'ok', 'reason'] },
    refused: { type: 'string' }, unreachable: { type: 'boolean' },
  },
  required: ['unit', 'commits', 'issues', 'candidates', 'rewrites', 'edits', 'edges', 'skipped', 'pushed', 'refused', 'unreachable'],
}
// One comment or review as the follow-ups reader's jq indexes it (#514): its record-like lines, size and
// whether it holds the follow-ups table's header, never its body; the record readers return the bodies.
const INDEXED = { type: 'object', properties: { url: { type: 'string' }, at: { type: 'string' }, association: { type: 'string' }, state: { type: 'string' }, bytes: { type: 'integer' }, hasTable: { type: 'boolean' }, lines: { type: 'array', items: { type: 'string' } } }, required: ['url', 'at', 'association', 'state', 'bytes', 'hasTable', 'lines'] }
// The follow-ups reader's return (#1649): the whole read is in its OUTPUT FILE, and it returns the
// listing's count, the comment listing, the Apply tickets, OWNERSHIP.md, and sizes, [number, bytes] for
// each pull request, its listing row and its index together; the part readers return the rows and
// entries themselves (FOLLOWUPS_PART).
const FOLLOWUPS = {
  type: 'object',
  properties: {
    listing: { type: 'object', properties: { count: { type: 'integer' }, limit: { type: 'integer' }, error: { type: 'string' } }, required: ['count', 'limit', 'error'] },
    commentPrs: { type: 'object', properties: { numbers: { type: 'array', items: { type: 'integer' } }, error: { type: 'string' } }, required: ['numbers', 'error'] },
    sizes: { type: 'array', items: { type: 'array', items: { type: 'integer' } } },
    applyTickets: { type: 'array', items: { type: 'object', properties: { number: { type: 'integer' }, title: { type: 'string' }, body: { type: 'string' }, url: { type: 'string' }, state: { type: 'string' }, author: { type: 'object', properties: { login: { type: 'string' } }, required: ['login'] } }, required: ['number', 'title', 'body', 'url', 'state', 'author'] } },
    ownership: { type: 'string' },
    error: { type: 'string' },
  },
  required: ['listing', 'commentPrs', 'sizes', 'applyTickets', 'ownership', 'error'],
}
// A part of that read (#1649): the listing rows and pull requests of the numbers it was given, as the
// file holds them. A pull request's state and merge time are not required here: the script judges them,
// so a reader that drops one is reported as incomplete rather than refused by the schema (#514 box 8).
const FOLLOWUPS_PART = {
  type: 'object',
  properties: {
    rows: { type: 'array', items: { type: 'object', properties: { number: { type: 'integer' }, state: { type: 'string' }, mergedAt: { type: 'string' }, updatedAt: { type: 'string' } }, required: ['number'] } },
    prs: { type: 'array', items: { type: 'object', properties: { number: { type: 'integer' }, state: { type: 'string' }, mergedAt: { type: 'string' }, comments: { type: 'array', items: INDEXED }, reviews: { type: 'array', items: INDEXED }, error: { type: 'string' } }, required: ['number', 'comments', 'reviews', 'error'] } },
    error: { type: 'string' },
  },
  required: ['rows', 'prs', 'error'],
}
const RECORDS_READ = {
  type: 'object',
  properties: {
    records: { type: 'array', items: { type: 'object', properties: { url: { type: 'string' }, at: { type: 'string' }, association: { type: 'string' }, state: { type: 'string' }, body: { type: 'string' } }, required: ['url', 'at', 'association', 'state', 'body'] } },
    filed: { type: 'array', items: { type: 'object', properties: { number: { type: 'integer' }, title: { type: 'string' }, body: { type: 'string' }, url: { type: 'string' } }, required: ['number', 'title', 'body', 'url'] } },
    error: { type: 'string' },
  },
  required: ['records', 'filed', 'error'],
}
const ISSUED = { type: 'array', items: { type: 'object', properties: { pr: { type: 'integer' }, title: { type: 'string' }, number: { type: 'integer' }, url: { type: 'string' } }, required: ['pr', 'title', 'number', 'url'] } }
const SHAPE_REFUSED = { type: 'array', items: { type: 'object', properties: { pr: { type: 'integer' }, title: { type: 'string' }, why: { type: 'string' } }, required: ['pr', 'title', 'why'] } }
// A row the reviewed pull request's description, or the latest Answer on an issue it closes, already
// fixes (#1111): filed by nobody, each with why naming the text that fixes it.
const ALREADY_FIXED = { type: 'array', items: { type: 'object', properties: { pr: { type: 'integer' }, title: { type: 'string' }, why: { type: 'string' } }, required: ['pr', 'title', 'why'] } }
const FILED = { type: 'object', properties: { filed: ISSUED, skipped: ISSUED, fixed: ALREADY_FIXED, refused: SHAPE_REFUSED, unreachable: { type: 'boolean' }, reason: { type: 'string' } }, required: ['filed', 'skipped', 'fixed', 'refused', 'unreachable', 'reason'] }
const HANDED = { type: 'object', properties: { url: { type: 'string' }, posted: { type: 'boolean' }, reason: { type: 'string' } }, required: ['url', 'posted', 'reason'] }
const REFRESHED = { type: 'object', properties: { edited: { type: 'boolean' }, reason: { type: 'string' } }, required: ['edited', 'reason'] }
const RECORDED = { type: 'object', properties: { verdict: { type: 'string', enum: ['merge', 'hold', 'none'] }, head: { type: 'string' }, url: { type: 'string' }, reader: { type: 'string' } }, required: ['verdict', 'head', 'url', 'reader'] }
const AFTERED = {
  type: 'object',
  properties: {
    listing: LISTED,
    issue: { type: 'object', properties: { number: { type: 'integer' }, title: { type: 'string' }, url: { type: 'string' } }, required: ['number', 'title', 'url'] },
    pr: { type: 'object', properties: { number: { type: 'integer' }, state: { type: 'string' }, headRefOid: { type: 'string' }, mergeCommit: { type: 'string' } }, required: ['number', 'state', 'headRefOid', 'mergeCommit'] },
    tip: { type: 'string' }, verifiedHead: { type: 'string' }, originMain: { type: 'string' }, contained: { type: 'boolean' },
    record: RECORDED, ci: { type: 'string', enum: ['green', 'red', 'pending', 'none'] }, ciUrl: { type: 'string' },
    closed: { type: 'array', items: { type: 'integer' } }, unassigned: { type: 'array', items: { type: 'integer' } },
    removed: { type: 'array', items: { type: 'string' } }, kept: { type: 'array', items: { type: 'string' } },
    pruned: { type: 'boolean' },
    // The scratch sweep (#943): its exit status, -1 when it did not run, and its last line unchanged.
    sweep: { type: 'object', properties: { exit: { type: 'integer' }, lastLine: { type: 'string' } }, required: ['exit', 'lastLine'] },
    phaseFiles: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, inputs: { type: 'string' }, result: { type: 'object' } }, required: ['name', 'inputs', 'result'] } },
    reason: { type: 'string' },
  },
  required: ['listing', 'issue', 'pr', 'tip', 'verifiedHead', 'originMain', 'contained', 'record', 'ci', 'ciUrl', 'closed', 'unassigned', 'removed', 'kept', 'pruned', 'sweep', 'phaseFiles', 'reason'],
}
// The after pass's applier also reports each question whose work is in place (#635 Q29, Q30), which
// is what the settled rule reads: the effect, the ticket that now holds the rest, and for a commit
// whether a fresh origin/main contains it.
const APPLIED_AFTER = {
  ...APPLIED,
  properties: { ...APPLIED.properties, verified: { type: 'array', items: { type: 'object', properties: { q: { type: 'integer' }, effect: { type: 'string' }, held: { type: 'integer' }, onMain: { type: 'boolean' } }, required: ['q', 'effect', 'held', 'onMain'] } } },
  required: [...APPLIED.required, 'verified'],
}
const AFTER_HANDED = { type: 'object', properties: { url: { type: 'string' }, posted: { type: 'boolean' }, closed: { type: 'boolean' }, reason: { type: 'string' } }, required: ['url', 'posted', 'closed', 'reason'] }

// ---------------------------------------------------------------- the lookup, judged here
const TITLE = /^Overnight (\d{4}-\d{2}-\d{2})$/
// open: the after pass (#635 Q31), which refuses a closed Overnight issue by name, read off the
// state the lookup returned, so the refusal does not rest on the agent's stop alone.
const isOpen = (i) => String(i.state).toUpperCase() === 'OPEN'
const CLOSED_SAID = 'is closed, so the after pass read no question and replayed, applied and cleaned up nothing; a later change of mind goes to a new ticket (#635 Q31)'
// any: the follow-ups pass (#1082 Q9), which takes the one issue of that title whatever its state.
const judgeLookup = (listing, open = false, any = false) => {
  const list = Array.isArray(listing) ? listing : []
  if (A.issue) {
    const it = list.find((i) => i.number === A.issue)
    const m = it && TITLE.exec(it.title)
    if (!m) return { refused: `issue #${A.issue} is not titled "Overnight YYYY-MM-DD" (${it ? JSON.stringify(it.title) : 'not found'}); nothing was replayed, verified or applied` }
    if (A.date && A.date !== m[1]) return { refused: `issue #${A.issue} is "${it.title}", not "Overnight ${A.date}"; nothing was replayed, verified or applied` }
    if (open && !isOpen(it)) return { refused: `#${A.issue}, "${it.title}", ${CLOSED_SAID}` }
    return { issue: A.issue, date: m[1] }
  }
  const named = list.filter((i) => i.title === `Overnight ${A.date}`)
  if (any) {
    if (named.length !== 1) return { refused: `found ${named.length} issues, open or closed, titled "Overnight ${A.date}"${named.length ? ` (${named.map((i) => '#' + i.number).join(', ')})` : ''}, and the follow-ups pass posts on exactly one; nothing was read, filed or posted` }
    return { issue: named[0].number, date: A.date }
  }
  const hits = named.filter(isOpen)
  if (open && !hits.length && named.length) return { refused: `${named.map((i) => '#' + i.number).join(', ')}, "Overnight ${A.date}", ${CLOSED_SAID}` }
  if (hits.length !== 1) return { refused: `found ${hits.length} open issues titled "Overnight ${A.date}"${hits.length ? ` (${hits.map((i) => '#' + i.number).join(', ')})` : ''}, and the morning runs against exactly one; nothing was replayed, verified or applied` }
  return { issue: hits[0].number, date: A.date }
}
const replayedAny = (counts) => Object.values(counts || {}).some((c) => c && (c.applied || c.failed))
// Where Replay stopped, or "" when no line failed (#319). A stop is a failed line: stoppedAt above zero
// names it, and a failed count with stoppedAt 0 is still one, whose number the agent did not give, so
// it is refused rather than read as no stop (CODING_STANDARDS.md -> "A check fails closed"). A
// pending file Replay read and left unrenamed is one too (#895): the prompt renames the file only once
// every line is applied, so with no line failed the replay stopped at a line it did not name, and its
// reason is that stop's, never a note. Read after blankField, so a pending of '""' names no file.
const replayStop = (r) => (r.stoppedAt > 0 ? `line ${r.stoppedAt}`
  : Object.values(r.counts || {}).some((c) => c && c.failed > 0) ? 'a line it did not number'
    : r.pending && !r.renamed ? 'a line it did not name (no line failed, but the pending file was left unrenamed)' : '')
// A Replay string field holding only a pair of quotes, or only whitespace, is empty (#299). On
// 2026-10-22 no pending-writes file existed and the Replay agent returned pending, renamed and reason
// as the two-character string "", which the run read as a stop and refused beside the real one.
const blankField = (s) => (typeof s === 'string' && /^\s*(?:""\s*)?$/.test(s) ? '' : s)
// The create lines Replay ran, judged against the rule its prompt states (#433; #421 Q3): a request
// found by its title files nothing, one not found is filed once, and either way every ticket it blocks
// carries its edge and a comment naming its number, since the lane's merge body names it by title
// alone. What the agent reports against that rule is a refusal naming the line, never read as done
// (CODING_STANDARDS.md -> "A check fails closed"), and so is a create line counted applied that it
// does not report.
const EDGE_SAID = { added: 'edge added', present: 'edge already there', none: 'no edge' }
const COMMENT_SAID = { posted: 'number commented', present: 'number already commented', none: 'no comment' }
const createsOf = (r) => (Array.isArray(r && r.creates) ? r.creates : [])
const judgeCreates = (r) => {
  const out = []
  const creates = createsOf(r)
  for (const c of creates) {
    const at = `Replay's create line ${c.line} ("${c.title}")`
    if (c.found && c.filed) out.push(`${at} was found open and filed again, so the request may be filed twice: check the open change-request issues for its title`)
    if ((c.found || c.filed) && !(c.number > 0)) out.push(`${at} was reported found or filed with no number, so no edge or comment can name it`)
    if (!c.found && !c.filed) continue
    for (const t of c.tickets || []) {
      if (!['added', 'present'].includes(t.edge)) out.push(`${at} blocks #${t.number}, which carries no edge from it`)
      if (!['posted', 'present'].includes(t.comment)) out.push(`${at} blocks #${t.number}, which carries no comment naming its number`)
    }
  }
  const applied = ((r && r.counts && r.counts.create) || {}).applied || 0
  const done = creates.filter((c) => c.found || c.filed).length
  if (applied > done) out.push(`Replay counts ${applied} create line(s) applied and reports ${done} found or filed, so the rest cannot be checked for a duplicate, an edge or a comment`)
  return out
}
const createLines = (r) => createsOf(r).map((c) => `create line ${c.line}: #${c.number} ${c.title}, ${c.found && !c.filed ? 'found open, filed nothing' : c.filed && !c.found ? 'filed' : c.found ? 'found open and filed again' : 'neither found nor filed'}; ${(c.tickets || []).length ? c.tickets.map((t) => `#${t.number}: ${EDGE_SAID[t.edge] || t.edge}, ${COMMENT_SAID[t.comment] || t.comment}`).join('; ') : 'blocks nothing'}`)

// ---------------------------------------------------------------- follow-ups, read here
// review-queue.js's record recogniser and follow-ups table, by copy: a workflow script imports
// nothing, and morning_tests.mjs holds each line below equal to its twin there, so a change to the
// grammar is an edit to both scripts together (and to tools/review_record.py for the record line and
// the table). The table has five columns since #966, its last the Fails on sentence each row's body
// carries; a record from before it has the four of FOLLOW_UP_HEAD_FOUR, and its rows read with
// failsOn "".
const PY_LINE_BREAK = /\r\n|[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/
const PY_SPACE = '[\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'
const PY_STRIP = new RegExp(`^${PY_SPACE}+|${PY_SPACE}+$`, 'g')
const RECORD = /^Reviewed ([0-9a-f]{40}) against ([0-9a-f]{40}): (merge|hold)$/
const REPOSITORY_ACCOUNTS = ['OWNER', 'MEMBER', 'COLLABORATOR']
const FOLLOW_UP_HEAD = '| Finding | Axis | Where | First carried by | Fails on |'
const FOLLOW_UP_HEAD_FOUR = '| Finding | Axis | Where | First carried by |'
const THIS_RECORD = 'this record'
const followUpsOf = (body, url = '') => {
  const lines = String(body || '').split(PY_LINE_BREAK).map((l) => l.trim())
  const at = lines.findIndex((l) => l === FOLLOW_UP_HEAD || l === FOLLOW_UP_HEAD_FOUR)
  if (at < 0) return []
  const width = lines[at] === FOLLOW_UP_HEAD ? 5 : 4
  const rows = []
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith('|') || !line.endsWith('|')) break
    const cells = line.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
    if (cells.length === width && cells[0]) rows.push({ title: cells[0], axis: cells[1], where: cells[2], firstCarried: cells[3] === THIS_RECORD ? url : cells[3], failsOn: width === 5 ? cells[4] : '' })
  }
  return rows
}
const sameFinding = (a, b) => String(a).toLowerCase().replace(/\s+/g, ' ').trim() === String(b).toLowerCase().replace(/\s+/g, ' ').trim()
// The latest record on a pull request, as review-queue.js's recordsIn orders them: every record line
// in its comments and its COMMENTED reviews from an account the repository let in, by time.
const latestRecordOf = (pr) => {
  const found = []
  const read = (entry, at) => {
    if (!entry || typeof entry.body !== 'string' || !REPOSITORY_ACCOUNTS.includes(entry.author_association)) return
    for (const raw of entry.body.split(PY_LINE_BREAK)) if (RECORD.test(raw.replace(PY_STRIP, ''))) found.push({ url: entry.html_url || '', at: entry[at] || '', body: entry.body })
  }
  for (const c of pr.comments || []) read(c, 'created_at')
  for (const r of pr.reviews || []) if (r && r.state === 'COMMENTED') read(r, 'submitted_at')
  found.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0))
  return found[found.length - 1] || null
}
// A follow-up is already filed when an issue carries its finding as its title and names the pull
// request on its Raised-by line, the shape this script files and a hand-filed one can take.
const filedAs = (filed, pr, title) => (filed || []).find((i) => i && sameFinding(i.title, title)
  && new RegExp(`^\\*\\*Raised by:\\*\\*[^\\n]*#${pr}(?!\\d)`, 'm').test(String(i.body || ''))) || null

// ---------------------------------------------------------------- follow-ups, owners and places
// #479. A follow-up filed with a Raised-by line alone failed tools/ticket_shape.py on owner-line the
// moment it was labelled ready-for-agent (#458 to #461; #386 to #401), though its place was in hand.
// So its Touches line is the paths the finding's Where cell names, and the role OWNERSHIP.md derives
// from them is its owner, which the body leaves to those paths (#1070, #973). OWNERSHIP.md's block is read as .github/path-ownership.py's rules()
// and owner_of() read it: the first fenced block, "#" opening a comment, the last matching line
// winning, "*" every path, a pattern ending "/" a directory, any other an fnmatch pattern. A path is
// read as tools/ticket_shape.py's owner_of() reads a Touches path: a directory written without its
// slash (`tools/scripts`) is that directory. morning_tests.mjs evaluates this section and holds its
// owners equal to ticket_shape's on every path OWNERSHIP.md names, so it uses nothing defined outside it.
const ownershipRules = (text) => {
  const rules = []
  let inside = false
  for (const line of String(text || '').split(/\r\n|\n|\r/)) {
    if (line.startsWith('```')) {
      if (inside) break
      inside = true
      continue
    }
    if (!inside) continue
    const fields = line.split('#')[0].trim().split(/\s+/).filter(Boolean)
    if (fields.length >= 2) rules.push([fields[0], fields[1]])
  }
  return rules
}
// fnmatch's "*" and "?", which match a "/" too; no line of OWNERSHIP.md uses a "[...]" set.
const fnmatchOf = (pattern) => new RegExp(`^${pattern.split('').map((c) => (c === '*' ? '[\\s\\S]*' : c === '?' ? '[\\s\\S]' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('')}$`)
const ruleMatches = (pattern, p) => {
  if (pattern === '*') return true
  const anchored = pattern.replace(/^\/+/, '')
  if (anchored.endsWith('/')) return p.startsWith(anchored)
  return p === anchored || fnmatchOf(anchored).test(p)
}
const ownerOfPath = (rules, p) => {
  const bare = String(p).trim().replace(/^\/+/, '').replace(/\/+$/, '')
  const read = rules.some(([pattern]) => pattern.replace(/^\/+/, '') === bare + '/') ? bare + '/' : bare
  let found = null
  for (const [pattern, owner] of rules) if (ruleMatches(pattern, read)) found = owner
  return found
}
// The paths a Where cell names, in its order, once each. The cell is prose a reviewer wrote
// (".github/workflows/ci.yml:657-658", "a.cs; b.cs", "76704c5:ci.yml lines 321-326 | tools/scripts",
// "#244 Q9; docs/runbooks/x.md", "fixtures/TestIdp/SigningKeyRing.cs NewKey", "the pull request
// description"), so a token is a path by tools/ticket_shape.py's BARE_PATH, once its code-span ticks,
// a commit prefix ("76704c5:") and a ":line" or ":line-line" suffix are taken off; a token with no "/"
// counts only as a dotfile or a name ending in a lower-case extension, so "SigningKeyRing.NewKey" is
// not read as a file.
const PLACE_PATH = /^(?=[^/]*\/|\.?[\w-]*[\w-]\.[\w-]|\.[\w-])[\w./*-]+$/
const NOT_PLACES = ['e.g', 'i.e', 'and/or']
const pathsOf = (where) => {
  const out = []
  for (const raw of String(where || '').split(/[\s,;|]+/)) {
    const t = raw.replace(/^[`'"([]+|[`'")\]]+$/g, '').replace(/[.,:;]+$/, '')
      .replace(/^[0-9a-f]{7,40}:(?=\S)/, '').replace(/(:\d+(-\d+)?)+$/, '').replace(/[.:]+$/, '')
    if (!t || NOT_PLACES.includes(t) || !PLACE_PATH.test(t)) continue
    if (!t.includes('/') && !/^\.[\w-]+$/.test(t) && !/\.[a-z0-9]{1,8}$/.test(t)) continue
    if (!out.includes(t)) out.push(t)
  }
  return out
}
// A follow-up's owner, Touches paths and label. One owner: its role, filed needs-triage as before. No
// path, a path no line owns, or paths of two owners: no Touches line, since ticket_shape fails two
// owners' paths under any label (one-owner); the integrator, who triages it, as its Owner; filed
// ready-for-human with why, which names the paths and their roles.
const placeOf = (rules, where) => {
  const touches = pathsOf(where)
  if (!touches.length) return { owner: 'integrator', touches, label: 'ready-for-human', why: `the finding names no repository path (its place: ${where || 'none named'}), so no owner is derived from it; give it a path and an owner, then relabel it` }
  const byOwner = {}
  for (const p of touches) {
    const owner = ownerOfPath(rules, p) || 'no owner'
    ;(byOwner[owner] = byOwner[owner] || []).push(p)
  }
  const owners = Object.keys(byOwner).sort()
  const listed = owners.map((o) => `${o}: ${byOwner[o].join(', ')}`).join('; ')
  if (owners.length > 1) return { owner: 'integrator', touches, label: 'ready-for-human', why: `the finding names paths of two owners or more (${listed}), and a ticket has one owner (docs/agents/tracker-policy.md); split it, one ticket per owner, then relabel each` }
  if (owners[0] === 'no owner') return { owner: 'integrator', touches, label: 'ready-for-human', why: `no line of OWNERSHIP.md owns ${byOwner['no owner'].join(', ')}, so no owner is derived from it` }
  return { owner: owners[0], touches, label: 'needs-triage', why: '' }
}

// ---------------------------------------------------------------- follow-ups, their bodies
// The finding is the ticket's title, and the body does not repeat it (#972): the Raised-by line
// filedAs reads; the Touches line, and no Owner line beside it, since tools/ticket_shape.py derives
// the owner from those paths and the collect step routes by them (#1070, #973); or, with no Touches
// line, the Owner line ticket_shape's owner-line wants (#479) and why it has none; then the row's
// Fails on sentence and one box. The record the Raised-by line links holds the rest of the row (its
// axis, place and first record).
const followUpBody = (pr, record, f, place) => [
  `**Raised by:** #${pr}, from its review record ${record}`,
  ...(place.label === 'needs-triage'
    ? [`**Touches:** ${place.touches.map((p) => '`' + p + '`').join(', ')}`]
    : [`**Owner:** ${place.owner}`, `**Filed ready-for-human:** ${place.why}`]),
  '',
  '## What to build',
  '',
  // The input or state on which it gives the wrong result (#966); a four-column row names none.
  ...(f.failsOn ? [`Fails on: ${f.failsOn}`, ''] : []),
  'The record lists it under Follow-ups; this issue is that ticket.',
  '',
  '## Acceptance criteria',
  '',
  "- [ ] Fixed, or declined with the reason in this issue's Answer.",
].join('\n')
// The rows to file and those already filed, from what the reader returned: per open pull request, the
// latest record's table, each row checked against the issues already filed, and its owner, Touches
// and label derived from its place under the OWNERSHIP.md the reader returned (#479).
const followUpsToFile = (read, mdir) => {
  const toFile = []
  const already = []
  const rules = ownershipRules(read.ownership)
  for (const pr of read.prs || []) {
    const latest = pr && Number.isInteger(pr.number) ? latestRecordOf(pr) : null
    if (!latest) continue
    followUpsOf(latest.body, latest.url).forEach((f) => {
      const hit = filedAs(read.filed, pr.number, f.title)
      if (hit) { already.push({ pr: pr.number, title: f.title, number: hit.number, url: hit.url || '' }); return }
      const k = toFile.filter((x) => x.pr === pr.number).length + 1
      const place = placeOf(rules, f.where)
      toFile.push({ pr: pr.number, title: f.title, record: latest.url, label: place.label, why: place.why, file: `${mdir}/followups/pr-${pr.number}-${k}.md`, body: followUpBody(pr.number, latest.url, f, place) })
    })
  }
  return { toFile, already }
}

// ---------------------------------------------------------------- follow-ups, the window (#514)
// A pull request tools/land.sh merged before the next morning took its carried findings with it, since
// the reader listed only the open ones (#38, #39, #40, #494 and #568 were filed by hand). So the reader
// also reads those merged since a durable checkpoint and those in any state that received a record since
// it (Q9 to Q17 of #599, confirmed at https://github.com/adammedford/spa-platform/issues/599#issuecomment-6526553163).
// - The checkpoint. A workflow script reads no clock, so the window step reads the clock after the
//   lookup, before any listing; that is the discovery start. When a pass's coverage completes, its
//   comment's last "Follow-ups window:" line opens "checkpoint advanced to <discovery start>", and the
//   next pass's window opens at the latest such boundary any of Adam's "## Morning" comments (before
//   #1082) or "## Follow-ups" comments (since) on an Overnight issue records. A boundary is the
//   discovery start, never the posting time, so windows overlap, and filedAs absorbs the overlap. With
//   none recorded the pass backfills every pull request into main (#1082 Q7). Only Adam's comments
//   count, only a comment's last window line, and a "kept at" line records none.
// - Where the window is judged (#1714). tools/follow_ups_reader.py's window step does the lookup,
//   reads the clock and the hand-overs and applies those rules on disk, and prints a record that does
//   not grow with the hand-overs: the listing, the discovery start, the checkpoint and its source, what
//   went unread, and failed when the read cannot tell no checkpoint from one it did not read (#1649).
//   Its companion, tools/follow_ups_reader_tests.py, holds each rule. Before it, a reader session
//   returned the hand-overs and this script judged them, and that return grew with every checkpoint a
//   pass advanced (#1651). A courier runs the step (the courier read, below); the script judges the
//   lookup from the listing, refuses a failed read, and takes the rest as the record states it.
// - Discovery. One listing of every pull request into main gives the open ones, those merged since and
//   those updated since; a record submitted as a COMMENTED review bumps its pull request's updatedAt and
//   is found that way, since no repository-wide listing serves reviews; the issue comments since the
//   window are listed too, as the confirmed answer names them. Both are candidate queries: the script
//   keeps a pull request only when it is open, merged at or after the checkpoint, or its latest record's
//   own time (created_at, submitted_at) is at or after it.
// - Size. On 2026-10-31 the 83 pull requests with a record held 147 records, 1.5 MB, and the latest with
//   a follow-ups table 41, 455 KB, far past what one agent's return has carried (#659). So the reader
//   returns an index (each record-like line, a size, whether the table's header is there) and never a
//   body; the script picks each kept pull request's latest record from it by the record grammar, and one
//   record reader per BATCH_BYTES of them returns those bodies, with the issues already filed from their
//   pull requests (the only ones filedAs is asked about).
// - A return too large (#1649). On 2026-12-10 the window reader returned a pointer to its file in place
//   of its 59 hand-overs, and the pass took that as no checkpoint and backfilled; the follow-ups reader
//   wrote its 322 pull requests, 217 KB, and returned a pointer too, so nothing was filed. So a window
//   read that failed is refused, never read as none, and the follow-ups reader returns the sizes of what
//   it wrote, which part readers, one per READ_PART_BYTES, return from its file. A reader that returns
//   no usable result is named among the refusals, the checkpoint is kept, and nothing is filed.
// - Failing closed (Q12). What was returned is filed; every listing, pull request or record not read and
//   every finding not filed is named on the window line, and then the checkpoint is kept, so the next
//   pass reads the same span again. A malformed or missing state or timestamp is such a gap (Q17).
const UTC = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\dZ$/
const isUtc = (s) => typeof s === 'string' && UTC.test(s)
const WINDOW_LINE = 'Follow-ups window: '
const PR_STATES = ['OPEN', 'CLOSED', 'MERGED']
// Whether an index entry is a record by latestRecordOf's rule: a repository account, a comment or a
// COMMENTED review, a line the record grammar reads.
const indexedRecord = (e, kind) => !!e && REPOSITORY_ACCOUNTS.includes(e.association) && (kind === 'comment' || e.state === 'COMMENTED')
  && (e.lines || []).some((l) => RECORD.test(String(l).replace(PY_STRIP, '')))
// The reader's return judged against the window (since, "" for a backfill, under which every time is
// at or after it): what was not read, the counts per discovery source, and the latest record to fetch
// for each kept pull request whose latest record holds the table's header.
const judgeDiscovery = (fr, since) => {
  const unread = []
  const counts = { open: 0, merged: 0, comments: 0, reviews: 0 }
  const fetch = []
  const L = fr.listing || {}
  const rows = Array.isArray(L.rows) ? L.rows : []
  if (L.error) unread.push(`the listing of pull requests into main: ${L.error}`)
  else if (!(L.limit > 0) || rows.length >= L.limit) unread.push(`the listing of pull requests into main returned ${rows.length} at its limit of ${L.limit}, so it may be truncated`)
  const C = fr.commentPrs || {}
  if (since && C.error) unread.push(`the listing of issue comments since ${since}: ${C.error}`)
  // What the reader was told to read, so one it passed over is named rather than read as nothing there.
  const want = new Set()
  const listed = new Set()
  for (const r of rows) {
    if (!r || !Number.isInteger(r.number)) { unread.push('a row of the listing with no number'); continue }
    listed.add(r.number)
    if (!PR_STATES.includes(r.state) || !isUtc(r.updatedAt) || !(r.state === 'MERGED' ? isUtc(r.mergedAt) : !r.mergedAt)) unread.push(`#${r.number} in the listing carries state ${JSON.stringify(r.state)}, mergedAt ${JSON.stringify(r.mergedAt)} and updatedAt ${JSON.stringify(r.updatedAt)}, which are not a state and UTC timestamps`)
    else if (r.state === 'OPEN' || (r.mergedAt || '') >= since || r.updatedAt >= since) want.add(r.number)
  }
  for (const n of since ? C.numbers || [] : []) if (L.error || listed.has(n)) want.add(n)
  const read = new Map((fr.prs || []).filter((p) => p && Number.isInteger(p.number)).map((p) => [p.number, p]))
  for (const n of want) if (!read.has(n)) unread.push(`#${n} was not read`)
  for (const p of read.values()) {
    if (p.error) { unread.push(`#${p.number}: ${p.error}`); continue }
    const merged = p.mergedAt || ''
    if (!PR_STATES.includes(p.state)) { unread.push(`#${p.number} was read with no state (${JSON.stringify(p.state)})`); continue }
    if (p.state === 'MERGED' ? !isUtc(merged) : merged !== '') { unread.push(`#${p.number} was read as ${p.state} with the merge time ${JSON.stringify(p.mergedAt)}`); continue }
    const entries = [...(p.comments || []).map((e) => ({ e, kind: 'comment' })), ...(p.reviews || []).map((e) => ({ e, kind: 'review' }))]
    const bad = entries.filter(({ e }) => !e || !isUtc(e.at))
    if (bad.length) { unread.push(`#${p.number}: ${bad.map(({ e }) => `${(e && e.url) || 'an entry'} carries the time ${JSON.stringify(e && e.at)}`).join(', ')}, not a UTC timestamp`); continue }
    // latestRecordOf's order: by time, a tie going to the later entry, comments before reviews.
    let latest = null
    for (const r of entries) {
      if (!indexedRecord(r.e, r.kind)) continue
      if (r.e.at >= since) counts[r.kind === 'comment' ? 'comments' : 'reviews']++
      if (!latest || r.e.at >= latest.e.at) latest = r
    }
    if (p.state === 'OPEN') counts.open++
    if (p.state === 'MERGED' && merged >= since) counts.merged++
    const keep = p.state === 'OPEN' || (p.state === 'MERGED' && merged >= since) || (latest && latest.e.at >= since)
    if (keep && latest && latest.e.hasTable) fetch.push({ pr: p.number, url: latest.e.url, kind: latest.kind, at: latest.e.at, bytes: latest.e.bytes || 0 })
  }
  return { unread, counts, fetch }
}
// The follow-ups reader's read, in parts (#1649): its sizes, [number, bytes], packed in order into parts of
// at most READ_PART_BYTES (one larger is a part of its own), each a part reader's numbers.
const readParts = (sizes) => {
  const out = []
  let cur = null
  for (const [n, bytes] of sizes) {
    if (!cur || cur.bytes + bytes > READ_PART_BYTES) { cur = { numbers: [], bytes: 0 }; out.push(cur) }
    cur.numbers.push(n)
    cur.bytes += bytes
  }
  return out
}
// The part readers' returns, joined: the rows and pull requests they returned, what they left unread, and
// refused, each part reader that returned no usable result (#1649), which makes the whole read partial.
const judgeParts = (parts, got) => {
  const rows = []
  const prs = []
  const unread = []
  const refused = []
  parts.forEach((p, k) => {
    const g = got[k]
    const who = `the follow-ups part reader ${k + 1} (${p.numbers.length} pull requests, #${p.numbers[0]} to #${p.numbers[p.numbers.length - 1]})`
    if (!g) { refused.push(`${who} returned nothing`); return }
    if (!Array.isArray(g.rows) || !Array.isArray(g.prs)) { refused.push(`${who} returned no rows or pull requests${g.error ? `: ${g.error}` : ''}`); return }
    // Empty rows and pull requests are what followupsPartPrompt's step 2 returns when its read failed: a part
    // names at least one pull request, so a sound read returns it, and nothing returned is no usable result.
    if (!g.rows.length && !g.prs.length) { refused.push(`${who} returned no rows or pull requests${g.error ? `: ${g.error}` : ''}`); return }
    if (g.error) unread.push(`${who}: ${g.error}`)
    rows.push(...g.rows)
    prs.push(...g.prs)
  })
  return { rows, prs, unread, refused }
}
// The records to fetch, in batches of at most BATCH_BYTES (one larger is a batch of its own).
const recordBatches = (fetch) => {
  const out = []
  let cur = null
  for (const f of fetch) {
    if (!cur || cur.bytes + f.bytes > BATCH_BYTES) { cur = { items: [], bytes: 0 }; out.push(cur) }
    cur.items.push(f)
    cur.bytes += f.bytes
  }
  return out
}
// The bodies the record readers returned, as the pull requests followUpsToFile reads: each the one
// record its index named, verified again by latestRecordOf on its body, its time the index's.
const judgeRecords = (batches, got) => {
  const prs = []
  const filed = []
  const unread = []
  batches.forEach((b, k) => {
    const g = got[k]
    const names = b.items.map((i) => `#${i.pr}`).join(', ')
    if (!g) { unread.push(`the record reader for ${names} returned nothing`); return }
    if (g.error) { unread.push(`the record reader for ${names}: ${g.error}`); return }
    filed.push(...(g.filed || []))
    for (const i of b.items) {
      const r = (g.records || []).find((x) => x && x.url === i.url)
      const entry = r && { body: r.body, author_association: r.association, html_url: r.url, ...(i.kind === 'comment' ? { created_at: r.at } : { submitted_at: r.at, state: r.state }) }
      const pr = { number: i.pr, comments: entry && i.kind === 'comment' ? [entry] : [], reviews: entry && i.kind === 'review' ? [entry] : [] }
      if (!entry || r.at !== i.at || !latestRecordOf(pr)) { unread.push(`#${i.pr}'s record ${i.url} was ${entry ? 'returned without the record its index named' : 'not returned'}`); continue }
      prs.push(pr)
    }
  })
  return { prs, filed, unread }
}
// The follow-ups comment's window line (Q15): the checkpoint first, so the next pass reads it at the line's
// start, then the window, its source, the discovery start, the coverage, the count from each discovery
// source and the work left. One line: whitespace an agent's error carried is folded.
// A window not read (#1649) keeps whatever checkpoint the hand-overs hold, which this pass did not see.
const windowLineOf = (w) => (WINDOW_LINE + [
  w.advanced ? `checkpoint advanced to ${w.startedAt}` : w.notRead ? 'checkpoint kept where the latest hand-over records it, not read' : `checkpoint kept at ${w.since || 'none'}`,
  w.notRead ? 'window not read, so no pull request was read' : `window since ${w.since || 'none, a backfill of every pull request into main'}`,
  `checkpoint source ${w.notRead ? 'not read' : w.source || 'none: no hand-over of Adam\'s records a completed boundary'}`,
  `discovery started ${w.startedAt || 'not read'}`,
  `coverage ${w.complete ? 'complete' : 'incomplete'}`,
  w.counts ? `read ${w.counts.open} open, ${w.counts.merged} merged since, ${w.counts.comments} issue-comment records since, ${w.counts.reviews} COMMENTED-review records since` : 'read no pull request',
  `unread or unprocessed: ${w.unprocessed.length ? w.unprocessed.join(' | ') : 'none'}`,
].join('; ')).replace(/\s+/g, ' ')

// ---------------------------------------------------------------- open Apply tickets (#481)
// An answer the morning cannot state as an edit is filed as "Apply Q<n> of Overnight <date> to #<m>",
// and the part an edit leaves unstated as "The rest of Q<n> of Overnight <date> on #<m>" (planOf).
// Each waited for a launch prep to find it: on 2026-10-28 #476's found nine open, three of them three
// days old. So the follow-ups comment lists every open one, from any night, as a step of its own, oldest
// first (by number, which GitHub gives in filing order), each with its target and the Confirm comment its
// Raised-by line names (followUpTicket); the morning hand-over listed them before #1082 (Q2). Two
// sources, one parser: the follow-ups reader's listing of the open issues, and the tickets a pass's
// appliers filed, which a listing taken minutes later may not show yet; the follow-ups pass runs no
// applier, so it passes an empty list (Q15). A ticket the listing names as closed is not listed. A listed ticket counts only when
// Adam's account opened it, as the morning's appliers do: a title and a Raised-by line are all it takes
// to read as a step, so an issue anyone else opened in that shape is never handed over as one
// (CODING_STANDARDS.md -> "An authorisation is read from its author").
const APPLY_TITLE = /^(?:Apply Q(\d+) of Overnight (\d{4}-\d{2}-\d{2}) to|The rest of Q(\d+) of Overnight (\d{4}-\d{2}-\d{2}) on) #(\d+)$/
const applyTicketOf = (i) => {
  const m = i && Number.isInteger(i.number) ? APPLY_TITLE.exec(String(i.title || '').trim()) : null
  if (!m) return null
  const c = /^\*\*Raised by:\*\*[^\n]*, confirmed at (https:\/\/\S+)/m.exec(String(i.body || ''))
  return { number: i.number, title: String(i.title).trim(), url: i.url || '', target: Number(m[5]), confirm: c ? c[1] : '' }
}
const openApplyTickets = (listed, filedToday) => {
  const closed = new Set((listed || []).filter((i) => i && String(i.state).toUpperCase() !== 'OPEN').map((i) => i.number))
  const byNumber = new Map()
  for (const i of [...(listed || []).filter((x) => x && x.author && x.author.login === ADAM), ...filedToday]) {
    const t = applyTicketOf(i)
    if (t && !closed.has(t.number) && !(byNumber.get(t.number) || {}).confirm) byNumber.set(t.number, t)
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number)
}

// ---------------------------------------------------------------- the questions, read here
// The night's questions are comments on the Overnight issue, never its body (#104): each headed
// "## Questions: #<issue>, <task id>, <title>", numbered Q1..Qn continuously across them, each
// with its "Recommended:" and "Answer:" lines. The overnight report does not pin the markup, and
// the nights have written "**Q1.** text" (2026-10-21), "Q1. **text**" with the lines under it
// indented, some as "- Answer:" list items (2026-10-20), and "**Q1** (#125 Q1). **text**"
// (2026-10-19). So a question opens at a line that begins with any of the three, "Q1 to Q15, from
// ..." opens none, and a Recommended: or Answer: line may be indented or a list item. A comment over 60,000
// characters is split into parts whose headings end "(part k of m)"; the parts are joined in k order
// before reading, so a question cut at a part boundary is read whole. A ticket whose parts are not
// all present, a questions comment with no question in it, or a number that appears twice, is a
// refusal, and those questions stay unread: nothing is applied from a partial read.
// A pre-accepted question is one table row (#965): under a "### Pre-accepted" heading, up to the next
// heading, each row of the table is a question, "| **Q94.** | (#244 Q9) | <question> | <recommendation> |",
// its first cell the number in any of the three forms above, its last the recommendation, the one
// before it the question, and anything between them (the ticket-local number) opens the question's
// text as it does in the full form. A row's answer is the standing answer's yes, so to Apply a row
// and a full-form question answered "yes, pre-accepted" are the same. The rows and the heading are
// taken out before the full form is read, so the last full-form question above the table does not
// swallow it. A table's header row (the line above its "---" separator) and the separator are not
// questions; any other row whose first cell carries no number is a refusal, as above.
const HEADING = /^## Questions: #(\d+), ([^,]+), (.*)$/
const PART = /\s*\(part (\d+) of (\d+)\)\s*$/
const Q_MARK = /^[ \t]*(?:\*\*Q(\d+)\.?\*\*|Q(\d+)\.(?=[ \t]))[ \t]*/gm
const PRE_ROWS_HEADING = /^[ \t]*###[ \t]+Pre-accepted\b.*$/
const ROW_NUMBER = /^(?:\*\*Q(\d+)\.?\*\*|Q(\d+)\.)$/
const isRow = (line) => /^[ \t]*\|/.test(line)
const isSeparator = (line) => /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/.test(line)
const rowCellsOf = (line) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
// The "### Pre-accepted" tables of one questions comment's text: { rest, rows, unnumbered }, rest
// being the text with each such heading and its table lines taken out, every other line kept in place.
const preAcceptedOf = (text) => {
  const lines = text.split('\n')
  const keep = []
  const rows = []
  const unnumbered = []
  let inSection = false
  let date = ''
  lines.forEach((line, i) => {
    if (PRE_ROWS_HEADING.test(line)) { inSection = true; date = (/granted (\d{4}-\d{2}-\d{2})/.exec(line) || [, ''])[1]; return }
    if (inSection && /^[ \t]*#{1,6}[ \t]/.test(line)) inSection = false
    if (!inSection) { keep.push(line); return }
    if (!isRow(line)) {
      // The section's own answer line, "Answer for every row: yes, pre-accepted under the standing answer
      // granted <date>", dates the rows and is no part of any full-form question.
      const d = /standing answer granted (\d{4}-\d{2}-\d{2})/.exec(line)
      if (d) date = d[1]
      else keep.push(line)
      return
    }
    if (isSeparator(line) || (i + 1 < lines.length && isSeparator(lines[i + 1]))) return
    const cells = rowCellsOf(line)
    const n = ROW_NUMBER.exec(cells[0])
    if (!n || cells.length < 3) { unnumbered.push(line.trim()); return }
    rows.push({
      q: Number(n[1] || n[2]),
      text: cells.slice(1, -1).filter((c) => c).join(' '),
      recommendation: cells[cells.length - 1],
      answer: `yes, pre-accepted under the standing answer${date ? ` granted ${date}` : ''}`,
    })
  })
  return { rest: keep.join('\n'), rows, unnumbered }
}
// What makes a comment one the readers read, said once: pickedOf picks the comments to fetch with
// these functions, on the head of each body, so it cannot pick a narrower set than the readers do.
// Both kinds count only from Adam's account (CODING_STANDARDS.md -> "An authorisation is read from its
// author"): a Confirm names numbers, and the questions comment says what they mean, so an outsider's
// questions comment is dropped before the grouping, as an outsider's Confirm is, with no refusal: it
// counts towards no parts total and no duplicate number, and adds no question (#1078).
const headingOf = (body) => HEADING.exec(String(body || '').split('\n')[0].trim())
const isQuestions = (author, body) => author === ADAM && headingOf(body)
const isConfirm = (author, body) => author === ADAM && /^Confirm\b/.test(String(body || '').trimStart())
const readQuestions = (comments) => {
  const groups = new Map()
  for (const c of comments) {
    const body = String(c.body || '')
    const nl = body.indexOf('\n')
    const m = isQuestions(c.author, body)
    if (!m) continue
    const pm = PART.exec(m[3])
    const title = m[3].replace(PART, '')
    const k = `${m[1]}|${m[2]}|${title}`
    if (!groups.has(k)) groups.set(k, { issue: Number(m[1]), task: m[2].trim(), title, of: pm ? Number(pm[2]) : 1, parts: [] })
    groups.get(k).parts.push({ k: pm ? Number(pm[1]) : 1, text: nl < 0 ? '' : body.slice(nl + 1) })
  }
  const found = []
  const refusals = []
  for (const g of groups.values()) {
    const ks = new Set(g.parts.map((p) => p.k))
    if (ks.size !== g.of || g.parts.length !== g.of) {
      refusals.push(`the questions of #${g.issue} are split into ${g.of} parts and ${ks.size} distinct part(s) were found; none of them is read`)
      continue
    }
    const joined = [...g.parts].sort((a, b) => a.k - b.k).map((p) => p.text).join('\n')
    const pre = preAcceptedOf(joined)
    if (pre.unnumbered.length) {
      refusals.push(`the questions comment of #${g.issue} has ${pre.unnumbered.length} "### Pre-accepted" row(s) the morning cannot number (the first cell opens none of "**Q<n>.**", "**Q<n>**" or "Q<n>.", or the row has no question and recommendation cells), the first ${JSON.stringify(pre.unnumbered[0].slice(0, 80))}; none of it is read`)
      continue
    }
    const text = pre.rest
    const marks = [...text.matchAll(Q_MARK)]
    if (!marks.length && !pre.rows.length) {
      refusals.push(`the questions comment of #${g.issue} carries no question the morning can read (none opens "**Q<n>.**", "**Q<n>**" or "Q<n>.", and no "### Pre-accepted" row); none of it is read`)
      continue
    }
    for (const r of pre.rows) found.push({ q: r.q, issue: g.issue, task: g.task, title: g.title, text: r.text, recommendation: r.recommendation, answer: r.answer })
    marks.forEach((mk, i) => {
      const block = text.slice(mk.index + mk[0].length, i + 1 < marks.length ? marks[i + 1].index : text.length)
      const rec = /^[ \t]*(?:[-*][ \t]+)?Recommended:[ \t]*(.*)$/m.exec(block)
      const answers = [...block.matchAll(/^[ \t]*(?:[-*][ \t]+)?Answer:[ \t]*(.*)$/gm)]
      found.push({
        q: Number(mk[1] || mk[2]), issue: g.issue, task: g.task, title: g.title,
        text: block.split(/^[ \t]*(?:[-*][ \t]+)?Recommended:/m)[0].trim(),
        recommendation: rec ? rec[1].trim() : '',
        answer: answers.length ? answers[answers.length - 1][1].trim() : '',
      })
    })
  }
  const twice = new Set(found.filter((e, i) => found.findIndex((x) => x.q === e.q) !== i).map((e) => e.q))
  for (const q of twice) refusals.push(`Q${q} is numbered more than once (${found.filter((e) => e.q === q).map((e) => '#' + e.issue).join(', ')}); none of them is applied`)
  return { questions: found.filter((e) => !twice.has(e.q)).sort((a, b) => a.q - b.q), refusals }
}

// A confirmation is Adam's comment on the Overnight issue beginning "Confirm" (ADR-0021; #78 grill
// Q1, Q7). Its first sentence names the questions it covers ("Q1 to Q57", "Q1-Q3", "Q58"), and only
// its first sentence, because a later one may name questions it leaves open ("Confirm D1, R1, R4.
// Q1–Q48, R2 and R3 are not covered by this comment and stay open.", on 2026-10-18's issue); its
// "Q<n>: <answer>" lines override, the last line per question winning across every Confirm comment
// in order. A question no Confirm comment names or overrides stays as the night left it: provisional.
const RANGE = /Q(\d+)\s*(?:to|through|–|—|-)\s*Q?(\d+)/g
const readConfirmations = (comments) => {
  const confirms = comments.filter((c) => isConfirm(c.author, c.body))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  const covered = new Map() // q -> the URL of the latest Confirm comment that names it
  const overrides = new Map() // q -> { answer, url }
  for (const c of confirms) {
    const body = String(c.body).trimStart()
    const firstLine = body.split('\n')[0].split(/\.(?:\s|$)/)[0]
    let rest = firstLine
    for (const r of firstLine.matchAll(RANGE)) {
      for (let q = Number(r[1]); q <= Number(r[2]); q++) covered.set(q, c.url)
      rest = rest.replace(r[0], ' ')
    }
    for (const s of rest.matchAll(/Q(\d+)/g)) covered.set(Number(s[1]), c.url)
    for (const line of body.split('\n')) {
      const o = /^Q(\d+):[ \t]*(.+)$/.exec(line.trim())
      if (o) overrides.set(Number(o[1]), { answer: o[2].trim(), url: c.url })
    }
  }
  return { confirms, covered, overrides }
}
const verdictOf = (answer) => (/^yes\b/i.test(answer) ? 'yes' : /^no\b/i.test(answer) ? 'no' : (!answer || /^open\b/i.test(answer)) ? 'open' : 'answered')
// The sort Apply runs and the draft check prints (#302): each question's answer (its override, or the
// night's), whether a Confirm confirmed it, and where it goes. Without a Confirm comment (dry) only a
// "yes" goes on, and the after pass then classifies nothing (#1082 Q14); with one, a question no Confirm names or overrides, or answered
// open, stays open, one answered no is recorded and applies nothing, and any other opening is applied
// as written.
const sortAnswers = (questions, conf, dry) => {
  const out = { answers: {}, open: [], no: [], toClassify: [] }
  for (const q of questions) {
    const o = conf.overrides.get(q.q)
    const confirmed = !dry && (conf.covered.has(q.q) || !!o)
    const answer = o ? o.answer : q.answer
    const vd = verdictOf(answer)
    out.answers[q.q] = { answer, confirmed, verdict: vd }
    if (dry ? vd !== 'yes' : (!confirmed || vd === 'open')) { out.open.push(q.q); continue }
    if (vd === 'no') { out.no.push(q.q); continue }
    out.toClassify.push({ q: q.q, issue: q.issue, task: q.task, title: q.title, text: q.text, recommendation: q.recommendation, answer, authority: dry ? '' : (o ? o.url : conf.covered.get(q.q)) })
  }
  return out
}
// The questions a Confirm names or overrides that no questions comment yielded.
const unreadOf = (questions, conf) => {
  const readQs = new Set(questions.map((q) => q.q))
  return [...new Set([...conf.covered.keys(), ...conf.overrides.keys()])].filter((q) => !readQs.has(q)).sort((a, b) => a - b)
}
// The draft check (#302), run by the confirmFile mode and by confirm_draft.mjs from the command line
// (#491), which reads this section out of this file so both run the same code: the issue's comments,
// as {author: the login, createdAt, url, body}, and a draft Confirm, as the one Confirm comment Adam
// would post, sorted by Apply's own code. An issue that already has a Confirm comment is refused
// (halted), since a draft is then no longer the whole confirmation. Answers are cut to sixty
// characters. noOverrides are the Q<n>: lines opening "no", which apply nothing.
const first60 = (s) => String(s).slice(0, 60)
const draftCheck = (comments, draft, url) => {
  if (readConfirmations(comments).confirms.length) return { halted: 'already has a Confirm comment, so a draft is no longer the whole confirmation; nothing was sorted' }
  const read = readQuestions(comments)
  const conf = readConfirmations([{ author: ADAM, createdAt: 'draft', url, body: draft }])
  const s = sortAnswers(read.questions, conf, false)
  const qs = read.questions.map((q) => q.q)
  const overridden = [...conf.overrides.entries()].sort((a, b) => a[0] - b[0])
  return {
    total: qs.length,
    covered: qs.filter((q) => conf.covered.has(q)).length,
    coveredList: qs.filter((q) => conf.covered.has(q)),
    overrides: conf.overrides.size,
    overridden: overridden.map(([q, o]) => ({ q, answer: first60(o.answer) })),
    noOverrides: overridden.filter(([, o]) => verdictOf(o.answer) === 'no').map(([q]) => q),
    byOwnLines: qs.filter((q) => conf.overrides.has(q) && !conf.covered.has(q)).length,
    confirmed: qs.filter((q) => s.answers[q].confirmed).length,
    applied: s.toClassify.length,
    no: s.no.map((q) => ({ q, answer: first60(s.answers[q].answer) })),
    open: s.open.map((q) => ({ q, answer: first60(s.answers[q].answer), confirmed: s.answers[q].confirmed })),
    unknown: unreadOf(read.questions, conf),
    notConfirm: conf.confirms.length === 0,
    refusals: read.refusals,
  }
}
// The lists both print: covered as runs ("Q1 to Q263"), then each question by its line.
const qRuns = (qs) => {
  const runs = []
  for (const q of qs) { const last = runs[runs.length - 1]; if (last && q === last[1] + 1) last[1] = q; else runs.push([q, q]) }
  return runs.map(([a, b]) => (a === b ? `Q${a}` : `Q${a} to Q${b}`))
}
const draftLists = (r) => {
  const L = []
  const list = (title, items) => { L.push('', `### ${title}`, ''); if (items.length) items.forEach((i) => L.push(`- ${i}`)); else L.push('none') }
  list('Covered', qRuns(r.coveredList))
  list('Overridden', r.overridden.map((n) => `Q${n.q}: ${n.answer}`))
  list('Answered no', r.no.map((n) => `Q${n.q}: ${n.answer}`))
  list('Left open', r.open.map((n) => `Q${n.q}: ${n.answer}${n.confirmed ? '' : ' (not confirmed)'}`))
  list('Not found', r.unknown.map((q) => `Q${q}: no "## Questions:" comment yields it`))
  if (r.refusals.length) list('Questions not read', r.refusals)
  return L
}

// ---------------------------------------------------------------- the record, judged here
// tools/review_record.py, run by the Verify agent, decides which record clears a head; the script
// still holds the agent's report to the head it verified, so a record of an older head, however it
// is reported, never clears this one (#78 -> "Verify" step 8: a review covers the head it read).
const FULL = /^[0-9a-f]{40}$/
// Step 3's stop names its remedy (#321). On 2026-10-22 Verify stopped there with the symptoms only,
// lane tips off the branch, and the reader edited the Overnight issue's body, which step 3 never
// reads: the gate is each lane worktree's tip, judged by git. So the script, not the agent's prose,
// builds the stop from the worktrees it reports: each one whose lane the issue lists as integrated
// or partial and whose tip is off the branch, with its tip and the commit on the branch that has the
// same tree, which marks a rebuild rather than a lane that never merged. When every such tip has one,
// the stop gives tools/remap_rebuild.py's command (#318) with both tips; a missing tip withholds it
// rather than print a half-filled one (CODING_STANDARDS.md -> "A check fails closed"). A failed
// lane's tip is off the branch by design (step 3), so it neither stops the run nor withholds the
// command.
const offBranch = (v) => {
  const outcomes = new Map((v.lanes || []).map((l) => [l.task, l.outcome]))
  return (v.worktrees || []).filter((w) => w && w.ancestor === false && ['integrated', 'partial'].includes(outcomes.get(w.lane)))
}
const laneTipsRemedy = (v, off, issue, intBranch) => {
  const lines = [`The gate is the lane worktree tips, not the issue body: step 3 runs \`git -C ${REPO} merge-base --is-ancestor <tip> ${intBranch}\` on each lane worktree under ${WTROOT}, so editing the shas in Overnight #${issue} clears nothing. Off the branch:`]
  for (const w of off) {
    lines.push(FULL.test(w.partner || '')
      ? `- ${w.path} (${w.branch}) at ${w.tip}: rebuilt as ${w.partner}, the commit on ${intBranch} with the same tree`
      : `- ${w.path} (${w.branch}) at ${w.tip}: not merged; no commit on ${intBranch} has its tree, so this tip is not on the branch, as merged or as rebuilt (part of its lane's work may be: compare the tip with the lane's merge)`)
  }
  if (off.some((w) => !FULL.test(w.partner || ''))) lines.push('Not every tip has a tree-equal partner, so this is not only a rebuild and no remap clears it: the report and git disagree on each lane named not merged.')
  else if (!FULL.test(v.oldTip || '') || !FULL.test(v.head || '')) lines.push(`Every tip has a tree-equal partner, so ${intBranch} was rebuilt, but ${!FULL.test(v.oldTip || '') ? 'the old tip, the one the lanes merged into, was not found' : 'the new tip was not read'}; find it and run tools/remap_rebuild.py (#318) with both.`)
  else lines.push(`Every tip has a tree-equal partner, so ${intBranch} was rebuilt (#318). Run the remap, read its dry run, then run it again with --apply: \`cd ${REPO} && python3 -I tools/remap_rebuild.py --old ${v.oldTip} --new ${v.head} --issue ${issue} --worktree-root ${WTROOT} --session "<who rebuilt it, and why>"\``)
  return lines.join('\n')
}
// A merged landing pull request (#661 Q23, Q26), judged from the state Verify reports, never from its
// step number or its reason. A report that is malformed or ambiguous is refused whole: a merged
// outcome with no prState or another one, a merged prState under another outcome, more than one
// merged pull request from the branch, or no full merge-commit sha. The rest is the after pass's own
// landing gate, judgeLanding, over the same fields its agent reports: the merged pull request's head,
// matched to the head an earlier morning's verify.json recorded when there is one, contained in a
// fresh origin/main. A full merge-commit sha alone establishes none of those. The record and the CI
// are judgeEvidence's (Q27): they decide whether Apply runs, not whether the merge is believed, so
// the merge itself is never a refusal.
const MERGED_REFUSED = 'Verify\'s merged report was refused, so no pull request is named as merged and nothing is applied over it'
const judgeMerged = (v, date) => {
  const no = (why) => ({ stop: `${MERGED_REFUSED}: ${why}`, kind: 'merged' })
  if (v.outcome !== 'merged') return no(`it reports prState merged under the outcome ${JSON.stringify(v.outcome)}, which is ambiguous`)
  if (v.prState !== 'merged') return no(`it reports the outcome merged with prState ${v.prState === undefined ? 'missing' : JSON.stringify(v.prState)}`)
  const landed = Array.isArray(v.landed) ? v.landed : []
  if (landed.length !== 1) return no(`${landed.length} merged pull requests from overnight/${date} were reported (${landed.map((p) => '#' + p.number).join(', ') || 'none'}), and the landing is exactly one`)
  const only = landed[0]
  const merge = v.merge || {}
  if (!FULL.test(merge.commit || '') || merge.commit !== only.mergeCommit) return no(`it names no full merge-commit sha of #${only.number} (${JSON.stringify(merge.commit)}${only.mergeCommit && merge.commit !== only.mergeCommit ? `, and #${only.number} lists ${only.mergeCommit}` : ''})`)
  if (!v.pr || v.pr.number !== only.number) return no(`its pull request #${(v.pr || {}).number} is not #${only.number}, the one that merged`)
  const a = {
    pr: { number: only.number, state: 'MERGED', headRefOid: only.headRefOid, mergeCommit: merge.commit },
    tip: v.head, verifiedHead: v.verifiedHead, originMain: v.originMain, contained: v.contained === true,
    record: v.record || {}, ci: v.ci, ciUrl: v.ciUrl,
  }
  const landing = judgeLanding(a, date)
  if (landing) return no(landing)
  return { merged: true, pr: only.number, url: only.url || (v.pr || {}).url || '', head: v.head, commit: merge.commit, mergedAt: merge.mergedAt || only.mergedAt || '', record: a.record, ci: a.ci, ciUrl: a.ciUrl, evidence: judgeEvidence(a) }
}
// What step 7 re-ran because no hosted runner acquired it, and what is still unacquired after that
// (#1626), as the hand-over's Landing line carries them; "" when it re-ran nothing.
const rerunSaid = (v) => {
  const reran = v.rerunJobs || []
  const still = v.unacquiredJobs || []
  return `${reran.length ? `; re-ran once, after no hosted runner acquired ${reran.length === 1 ? 'it' : 'them'}: ${reran.join(', ')}` : ''}${still.length ? `; still unacquired after the re-run: ${still.join('; ')}` : ''}`
}
const judgeVerify = (v, subject, issue, intBranch) => {
  if (!v) return { stop: 'Verify returned nothing', kind: 'stop' }
  if (v.outcome === 'merged' || v.prState === 'merged') return judgeMerged(v, intBranch.replace(/^overnight\//, ''))
  const off = offBranch(v)
  if (v.outcome === 'stop' && v.step === 3 && off.length) return { stop: `Verify stopped at step 3: ${v.reason}\n${laneTipsRemedy(v, off, issue, intBranch)}`, kind: 'stop' }
  if (v.outcome === 'stop') return { stop: `Verify stopped at step ${v.step}: ${v.reason}`, kind: 'stop' }
  if (off.length) return { stop: `Verify stopped at step 3: it reported ok over lane tips off ${intBranch}\n${laneTipsRemedy(v, off, issue, intBranch)}`, kind: 'stop' }
  if (!FULL.test(v.head || '')) return { stop: `Verify returned no full head sha (${JSON.stringify(v.head)})`, kind: 'stop' }
  if (v.mergeSubject !== subject || ROW_FORM.test(v.mergeSubject)) return { stop: `the drafted merge subject is ${JSON.stringify(v.mergeSubject)}, not ${JSON.stringify(subject)}`, kind: 'stop' }
  // A job still unacquired after step 7's re-run is never passing, whatever ci the agent returned (#1626).
  const unacquired = v.unacquiredJobs || []
  if (unacquired.length) return { stop: `CI is not green on ${v.head}: still not acquired by a hosted runner after a re-run: ${unacquired.join('; ')}${v.failingJobs.length ? `; failing: ${v.failingJobs.join(', ')}` : ''} (${v.ciUrl || 'no run URL'})`, kind: 'ci' }
  if (v.ci === 'red') return { stop: `CI is red on ${v.head}${v.failingJobs.length ? `: ${v.failingJobs.join(', ')}` : ''}${rerunSaid(v)} (${v.ciUrl || 'no run URL'})`, kind: 'ci' }
  if (v.ci !== 'green') return { stop: `CI is ${v.ci} on ${v.head} after the bounded wait (${v.ciUrl || 'no run URL'})`, kind: 'ci' }
  const r = v.record || {}
  if (r.head === v.head && r.verdict === 'hold') return { stop: `the review record of ${v.head} says hold: ${r.url}. Its findings are there; a fix is a new head that needs its own record`, kind: 'hold' }
  if (r.head === v.head && r.verdict === 'merge' && r.url) return { ok: true }
  const other = r.head && r.head !== v.head ? ` (the record reported names ${r.head}, which is not this head)` : ''
  return { stop: `no review record names ${v.head}, the pull request's head${other}`, kind: 'record' }
}

// ---------------------------------------------------------------- the description, refreshed here
// #300. On 2026-10-22 the run branch gained review-fix commits and was rebuilt to correct row 6.7's
// merge subject; the description the morning had written still named the first head, the old
// task-merge shas and the old counts, and #287's second review held on it until it was rewritten
// outside the workflow. So a re-run that finds the pull request open compares the head its
// description names with the branch's head and, when they differ, rewrites the lines it owns from
// the branch's first-parent merges: the head in the head line, the integrated and partial counts,
// and the rows of the Integrated and Partial tables, whose merge shas are replaced and which move
// between the two tables when a merge's subject did. Every other line is kept byte for byte (#300's
// acceptance), so a cell's annotation after its sha is kept too and the hand-over shows it. A
// description it cannot read in that shape is refused whole rather than half-refreshed
// (CODING_STANDARDS.md -> "A check fails closed"). A "Closes #<n>" line whose row is now partial is
// kept as well, since the rewrite does not own it, and named as a refusal: a Closes line closes its
// issue at the landing, which a partial row must not (#100).
const LANE_MERGE = /^Merge (part of )?task ([^\s:]+):/
const HEAD_IN = /\bhead `([0-9a-f]{7,40})`/
const COUNTS_IN = /\b(\d+) integrated, (\d+) partial\b/
const TABLES = ['Integrated', 'Partial']
const cellsOf = (line) => (line.startsWith('|') && line.trimEnd().endsWith('|') ? line.trimEnd().slice(1, -1).split('|').map((c) => c.trim()) : null)
const tableIn = (lines, name) => {
  const at = lines.findIndex((l) => l.trim() === `## ${name}`)
  if (at < 0) return null
  let i = at + 1
  while (i < lines.length && !lines[i].trim()) i++
  const header = cellsOf(lines[i] || '')
  if (!header || header.length !== 3) return null
  const start = Math.min(i + 2, lines.length) // past the header and its separator row
  let end = start
  while (end < lines.length && cellsOf(lines[end])) end++
  return { name, start, end, rows: lines.slice(start, end).map((line) => ({ line, cells: cellsOf(line) })) }
}
const refreshDescription = (body, head, merges, lanes) => {
  const lines = String(body).split('\n')
  const h = lines.findIndex((l) => HEAD_IN.test(l))
  if (h < 0) return { state: 'refused', reason: 'the open pull request\'s description names no head in the form head `<sha>`, so it was not compared or refreshed' }
  const named = HEAD_IN.exec(lines[h])[1]
  if (head.startsWith(named)) return { state: 'untouched', named }
  const refuse = (why) => ({ state: 'refused', named, reason: `the open pull request's description names the head ${named}, not ${head}, and was not refreshed: ${why}` })
  // Each task's last first-parent merge decides its table and its sha.
  const tasks = new Map()
  for (const m of merges || []) {
    const x = LANE_MERGE.exec(String(m.subject || ''))
    if (!x) continue
    tasks.delete(x[2])
    tasks.set(x[2], { sha: m.sha, partial: !!x[1] })
  }
  if (!tasks.size) return refuse('the branch reports no "Merge task" or "Merge part of task" merge to read rows from')
  const c = lines.findIndex((l) => COUNTS_IN.test(l))
  if (c < 0) return refuse('it carries no "<n> integrated, <m> partial" line')
  const tables = Object.fromEntries(TABLES.map((n) => [n, tableIn(lines, n)]))
  if (!tables.Integrated) return refuse('it has no "## Integrated" table with the columns Task, Issue and Task merge')
  const rowOf = new Map()
  for (const t of TABLES.map((n) => tables[n]).filter(Boolean)) {
    for (const r of t.rows) {
      if (!tasks.has(r.cells[0])) return refuse(`its ${t.name} row for ${r.cells[0]} names no task merge on the branch`)
      if (!/`[0-9a-f]{7,40}`/.test(r.cells[2])) return refuse(`its ${t.name} row for ${r.cells[0]} names no merge sha`)
      rowOf.set(r.cells[0], { table: t.name, ...r })
    }
  }
  const rewrote = []
  const out = { Integrated: [], Partial: [] }
  for (const t of TABLES) for (const r of (tables[t] || { rows: [] }).rows) out[t].push(r.cells[0])
  const rowText = new Map()
  for (const [task, m] of tasks) {
    const to = m.partial ? 'Partial' : 'Integrated'
    if (!tables[to]) return refuse(`${task}'s merge belongs in a "## ${to}" table it does not have`)
    const r = rowOf.get(task)
    if (!r) {
      const lane = (lanes || []).find((l) => l.task === task)
      if (!lane || !Number.isInteger(lane.issue)) return refuse(`${task} has a merge on the branch, no row, and no lane naming its issue`)
      const line = `| ${task} | #${lane.issue} | \`${m.sha.slice(0, 7)}\` |`
      out[to].push(task)
      rowText.set(task, line)
      rewrote.push(`added to ${to}: ${line}`)
      continue
    }
    const old = /`([0-9a-f]{7,40})`/.exec(r.cells[2])[1]
    const line = m.sha.startsWith(old) ? r.line : r.line.replace(`\`${old}\``, `\`${m.sha.slice(0, old.length)}\``)
    rowText.set(task, line)
    if (r.table !== to) {
      out[r.table] = out[r.table].filter((x) => x !== task)
      out[to].push(task)
      rewrote.push(`moved from ${r.table} to ${to}: ${r.line} became ${line}`)
    } else if (line !== r.line) rewrote.push(`${r.line} became ${line}`)
  }
  const counts = [...tasks.values()].reduce((n, m) => (m.partial ? { ...n, p: n.p + 1 } : { ...n, i: n.i + 1 }), { i: 0, p: 0 })
  const lineAt = new Map()
  lineAt.set(h, lines[h].replace(`head \`${named}\``, `head \`${head.slice(0, named.length)}\``))
  lineAt.set(c, (lineAt.get(c) || lines[c]).replace(COUNTS_IN, `${counts.i} integrated, ${counts.p} partial`))
  const result = []
  const headLines = []
  const at = Object.fromEntries(TABLES.filter((t) => tables[t]).map((t) => [tables[t].start, t]))
  for (let i = 0; i <= lines.length; i++) {
    const t = at[i]
    if (t) {
      // A table's rows, written where its old rows began; an empty table's go before the line there.
      for (const task of out[t]) result.push(rowText.get(task))
      if (tables[t].end > i) { i = tables[t].end - 1; continue }
    }
    if (i === lines.length) break
    if (lineAt.has(i) && lineAt.get(i) !== lines[i]) headLines.push(`${lines[i]} became ${lineAt.get(i)}`)
    result.push(lineAt.has(i) ? lineAt.get(i) : lines[i])
  }
  rewrote.unshift(...headLines)
  // The Closes lines the rewrite keeps but a partial row must not carry.
  const closing = [...tasks].filter(([, m]) => m.partial).map(([task]) => {
    const n = (/#(\d+)/.exec((rowOf.get(task) || { cells: ['', ''] }).cells[1]) || [])[1]
    return n && lines.some((l) => l.trim() === `Closes #${n}`) ? `the refreshed description still carries "Closes #${n}" for ${task}, whose merge on the branch is now "Merge part of task": change it to "Ticket: #${n}" before landing, or the landing closes #${n} (#100)` : null
  }).filter(Boolean)
  return { state: 'rewritten', named, body: result.join('\n'), rewrote, closing }
}

// ---------------------------------------------------------------- follow-ups and ticket edits
// #320. On 2026-10-22 Apply classed Q71 and Q174 of #286 as needing no repository change and skipped
// them, though each answer asked for an integrator follow-up ticket, and skipped Q91 and Q92 because
// their edit (two boxes off #62's body; blocked-by edges on #244) lands on a ticket outside the
// rewrite list. So an answer asking for a follow-up is filed as one, under the Overnight issue's
// rules: its body is written here, with a Touches line and no Owner line where it names a path, since
// those paths derive its owner (#1070, #973), and tools/ticket_shape.py checks its shape before it is
// filed (overnight.js -> NEW TICKETS). An answer
// whose change is an edit to a ticket's body boxes or blocked-by edges is applied to that ticket; the
// part of it the answer alone cannot state (a ticket not yet filed, a condition) is filed as a
// follow-up naming the ticket, and so is an edit stated nowhere. A follow-up names its origin on a
// Raised-by line and is neither a sub-issue nor a blocker of it (docs/agents/tracker-policy.md).
const BOX_LINE = /^- \[[ x]\] \S/
const followUpTicket = (date, issue, q, f) => ({
  q: q.q, title: f.title, blockedBy: f.blockedBy, file: `${paths(date).mdir}/apply/followup-q${q.q}.md`,
  body: [
    `**Raised by:** #${q.issue}, Q${q.q} of Overnight ${date} (#${issue}), confirmed at ${q.authority || 'no Confirm comment'}`,
    // A Touches line naming no path derives no owner, so only then is the Owner line written.
    ...(f.touches.length ? [] : [`**Owner:** ${f.owner}`]),
    `**Touches:** ${f.touches.length ? f.touches.map((p) => '`' + p + '`').join(', ') : 'none: a tracker edit, no repository path'}`,
    '',
    '## What to build',
    '',
    f.what,
    '',
    `The question, Q${q.q} on #${q.issue}: ${q.text}`,
    '',
    `Its confirmed answer: ${q.answer}`,
    '',
    '## Acceptance criteria',
    '',
    `- [ ] ${f.title}: done, or declined with the reason in this issue's Answer.`,
  ].join('\n'),
})
// What applying one classified question asks of an applier: the edits, edges and follow-ups, and the
// refusals for what it cannot be asked to do.
const planOf = (date, issue, q, c) => {
  const out = { edits: [], edges: [], followUps: [], refusals: [] }
  if (c.kind === 'follow-up') {
    const f = c.followUp
    const touches = f.touches.map((p) => String(p).trim()).filter(Boolean)
    const title = f.title.trim() || c.summary
    if (!touches.length) out.refusals.push(`Q${q.q} asks for a follow-up that names no path it writes, so no owner can be derived from it; it is not filed`)
    else out.followUps.push(followUpTicket(date, issue, q, { title, touches, blockedBy: f.blockedBy, what: f.what || c.summary }))
  }
  if (c.kind === 'ticket-edit') {
    const t = c.target
    if (!Number.isInteger(t) || t <= 0) { out.refusals.push(`Q${q.q} is an edit to a ticket the classifier did not name; it is not applied`); return out }
    const boxes = c.removeBoxes.filter((b) => BOX_LINE.test(b))
    const notBoxes = c.removeBoxes.filter((b) => !BOX_LINE.test(b))
    const edges = [...new Set(c.addBlockedBy.filter((n) => Number.isInteger(n) && n > 0 && n !== t))]
    if (boxes.length) out.edits.push({ q: q.q, target: t, removeBoxes: boxes })
    if (edges.length) out.edges.push({ q: q.q, target: t, addBlockedBy: edges })
    const rest = [c.unstated.trim(), notBoxes.length ? `remove ${notBoxes.map((b) => JSON.stringify(b)).join(', ')}, which ${notBoxes.length === 1 ? 'is' : 'are'} not a box line` : ''].filter(Boolean)
    if (!boxes.length && !edges.length && !rest.length) rest.push(c.summary)
    if (rest.length) {
      const title = boxes.length || edges.length ? `The rest of Q${q.q} of Overnight ${date} on #${t}` : `Apply Q${q.q} of Overnight ${date} to #${t}`
      out.followUps.push(followUpTicket(date, issue, q, { title, touches: [], blockedBy: [], owner: 'integrator', what: `On #${t}: ${rest.join('; ')}. The morning could not state this as an edit from the answer alone, so it is filed here for the integrator to apply to #${t}.` }))
    }
  }
  return out
}

// ---------------------------------------------------------------- applier units
// One applier per grilled ticket with work to do (#78 -> "Apply"), at most maxParallel in all
// (#78 -> "Agent budget"). Past that, every chained ticket shares one applier, since they run one at
// a time anyway, and the tracker-only tickets share the rest round-robin. The chain is the tickets
// that commit, on one branch, and those that write a ticket body another applier may write too: an
// edit of a ticket's boxes, or the rewrite of a ticket such an edit targets (#320), since two
// appliers writing one body at once would each clobber the other's. A follow-up or ticket-edit
// question's work is the followUps, edits and edges planOf made of it, so a question planOf refused
// sends its ticket no applier with nothing to do.
const TRACKER_KINDS = ['workstream-ticket', 'decision-to-record']
const unitsFor = (byTicket) => {
  const committing = (t) => t.questions.some((q) => q.kind === 'integrator-edit')
  const targets = new Set(byTicket.flatMap((t) => t.edits.map((e) => e.target)))
  const chained = (t) => committing(t) || t.edits.length > 0 || (t.rewrite && targets.has(t.issue))
  const chain = byTicket.filter(chained)
  const trackers = byTicket.filter((t) => !chain.includes(t) && (t.rewrite || t.followUps.length || t.edges.length || t.questions.some((q) => TRACKER_KINDS.includes(q.kind))))
  let cGroups = chain.map((t) => [t])
  let tGroups = trackers.map((t) => [t])
  if (cGroups.length + tGroups.length > MAX_PAR) {
    cGroups = chain.length ? [chain] : []
    const room = MAX_PAR - cGroups.length
    if (room <= 0) {
      cGroups = [[...chain, ...trackers]]
      tGroups = []
    } else if (trackers.length > room) {
      tGroups = Array.from({ length: room }, () => [])
      trackers.forEach((t, i) => tGroups[i % room].push(t))
    }
  }
  const unit = (g) => {
    const kind = g.some(committing) ? 'commit' : 'tracker'
    return { kind, key: `${kind}-${g.map((t) => t.issue).join('-')}`, tickets: g, followUps: g.flatMap((t) => t.followUps), edits: g.flatMap((t) => t.edits), edges: g.flatMap((t) => t.edges) }
  }
  return { chain: cGroups.map(unit), tracker: tGroups.map(unit) }
}

// ---------------------------------------------------------------- prompts
const replayPrompt = () => `Replay: find the night's Overnight issue, then replay the tracker writes GitHub refused overnight (#78 -> "Replay").

${HOUSE(paths(A.date || '<date>').mdir)}

${LOOKUP(`The date${A.date ? ` is ${A.date}` : ' is the one in that title'}; call it <date> below.`)}
2. The pending-writes file, checked before any replay step (#319): run \`test -e ${LOG}/pending-<date>.jsonl && echo pending; test -e ${LOG}/pending-<date>.replayed.jsonl && echo replayed\` and nothing else first. If neither exists, there is nothing to replay: pending and renamed are "", every count is zero, creates is [], stoppedAt is 0 and reason is "", and skip to step 3 at once, reading no other file and running no other command for this step. If only the replayed file exists, an earlier morning replayed it: replay nothing, and return pending and renamed as "" (this morning read no pending file and renamed none, and a pending path with no renamed one is read as a replay that stopped, #895), every count zero, creates [], stoppedAt 0 and reason "", then skip to step 3. Otherwise the pending file holds JSON lines {"issue", "action": "comment"|"edit"|"close"|"create", "body"}, a create line carrying "title", "label" and "blocking" too, and "searched" when a lane queued it since #678: apply its lines in file order, skipping each line already listed in the progress file ${LOG}/pending-<date>.progress (one line number per applied line), and append each line's number to the progress file the moment it is applied (a create line's once its last step is done, as below):
   - a comment: write its body to ${LOG}/morning-<date>/replay-<line>.md and post it, \`cd ${REPO} && gh issue comment <issue> --body-file ${LOG}/morning-<date>/replay-<line>.md\`;
   - an edit that changes labels or assignees: \`cd ${REPO} && gh issue edit <issue> <its flags>\`;
   - an edit that replaces a body (--body-file): only if the issue's body is still the one the lane read, which the lane's saved body file in ${LOG}/ shows (\`cd ${REPO} && gh issue view <issue> --json body --jq .body\`, compared byte for byte); otherwise skip it and count it skipped, because a stale body would clobber a newer spec;
   - a close: \`cd ${REPO} && gh issue close <issue>\`;
   - a create, {"issue": 0, "action": "create", "title", "label": "change-request,ready-for-human", "blocking", "searched", "body"}: a change request a lane could not file overnight, which only the overnight run queues (#433; #421 Q2, Q3). A create line whose issue is not 0, whose label is not exactly "change-request,ready-for-human" or whose title is empty is a failed line. blocking is the ticket the request blocks, or a list of them; 0 or [] blocks nothing. searched is when the lane's own search for the request began; a line queued before #678 carries none. Its steps run in this order, each skipped when already done, so a line run twice files one request:
     1. Search the open change-request issues for its title first. Run \`date -u +%FT%TZ\` just before this search and keep what it prints as <now>: \`cd ${REPO} && gh issue list --state open --label change-request --limit 100 --search "<title> in:title" --json number,title\`. An issue there whose title equals the line's title exactly is the request, found already filed: its number is the request's number, and the line files nothing.
     2. Only when none is found, search for what was filed since (docs/agents/tracker-policy.md; #678), since a request with another title may have been filed for the same change after the lane searched: <time> is the line's "searched" when it is a UTC time as \`date -u +%FT%TZ\` writes it, else <now>. Run \`cd ${REPO} && python3 -I tools/ticket_shape.py --since <time> --title "<title>"\`. On exit 1, read each issue a "ticket-shape: possible-duplicate:" line names (\`cd ${REPO} && gh issue view <n> --json title,body,labels,state\`): one that asks for the same change is the request, found already filed, as in step 1: its number is the request's number, and the line files nothing; name each that does not with --not-duplicate-of <n>[,<n>...] and run the check again. On any exit but 0 and 1 nothing was searched: file nothing, and the line is a failed line, its reason the check's last line. On exit 0, its last line starting "ticket-shape: pass:", file it: write its body to ${LOG}/morning-<date>/replay-<line>.md, then \`cd ${REPO} && gh issue create --title "<title>" --label change-request,ready-for-human --body-file ${LOG}/morning-<date>/replay-<line>.md\`, adding --blocking <ticket> for each ticket it blocks. The new issue's number is the request's number.
     3. Each ticket it blocks, its edge: \`cd ${REPO} && gh issue view <ticket> --json blockedBy\`, and when the request's number is not among them, \`cd ${REPO} && gh issue edit <ticket> --add-blocked-by <number>\`.
     4. Each ticket it blocks, the request's number, because the lane's merge body names the request only by its title and cannot be edited: \`cd ${REPO} && gh issue view <ticket> --json comments --jq '.comments[].body'\`, and unless a comment there already names #<number>, write "Change request #<number>, <title>, is the request this ticket's Outstanding line names by title; the morning of <date> replayed it from line <line> of the pending-writes file." to ${LOG}/morning-<date>/replay-<line>-<ticket>.md and post it, \`cd ${REPO} && gh issue comment <ticket> --body-file ${LOG}/morning-<date>/replay-<line>-<ticket>.md\`.
     A create line goes to the progress file only once its last step is done, never at the create, so a morning that crashed midway runs the line again and step 1 finds the request it filed. It counts as applied whether step 2 filed the request or step 1 found it. Return each create line you ran in creates as {line, title, number: the request's number (0 when it was neither found nor filed), found: step 1 found it, filed: step 2 filed it, tickets: one {number, edge: "added"|"present"|"none", comment: "posted"|"present"|"none"} per ticket it blocks}.
   The first line that fails stops the replay: nothing after it is applied, stoppedAt is its line number and reason the error. When every line is applied, rename the file, \`mv ${LOG}/pending-<date>.jsonl ${LOG}/pending-<date>.replayed.jsonl\`, and never delete it. pending is the pending file's path or "", renamed the new path or "".
3. The issue: \`cd ${REPO} && gh issue view <number> --json number,title,url,state\`. issue carries its number, title, url and state. Return none of its body or comments: the Apply phase reads the comments itself (#319).
4. The morning's durable state: every JSON file under ${LOG}/morning-<date>/ (apply/ included), each as {name: its path under that directory without .json, inputs, result} from its contents; an empty list when there is none.
Return listing, issue, phaseFiles, counts per action (applied, skipped, failed), creates, pending, renamed, stoppedAt (the number of the line that failed, 0 when no line failed) and reason (that line's error, "" when no line failed).`

const verifyPrompt = (date, issue, phaseKey) => {
  const p = paths(date)
  return `Verify: check the overnight run of ${date} the way its report writer would, push it, open its one pull request, and read CI and the review record on its exact head (#78 -> "Verify"). You review nothing and fix nothing: a finding that needs a fix is a stop.

${HOUSE(p.mdir)}

PHASE FILE: ${p.mdir}/verify.json INPUTS: ${phaseKey}
OUTPUT FILE: ${p.mdir}/pr-body.md
OUTPUT FILE: ${p.mdir}/merge-body.md
OUTPUT FILE: ${p.mdir}/report-body.md
Write {"inputs": "${phaseKey}", "result": <your return value>} to the PHASE FILE as JSON before you return, except on the merged outcome of step 0, which leaves the PHASE FILE as an earlier morning wrote it: it holds the head that morning verified, which step 0 and the after pass compare against.
MERGE SUBJECT: ${JSON.stringify(subjectFor(date))}

Read the Overnight issue first: \`cd ${REPO} && gh issue view ${issue} --json body,comments\`. It names the base, the integration branch ${p.intBranch} and its worktree ${p.intWt}, and the integrated, partial and failed rows; the lane merge bodies on the branch carry the rest. Its tickets are read by the reader, never by eye (#971): save the body, \`cd ${REPO} && gh issue view ${issue} --json body --jq .body > ${p.mdir}/report-body.md\`, then run \`${REPORT_READER} ${p.mdir}/report-body.md --title "Overnight ${date}"\`, which reads a body that opens with the \`## Tickets\` table and a body of an earlier night's shape alike and prints tickets {shape, rows, claimed, steps, unread}. claimed is its tickets.claimed and steps its tickets.steps, each verbatim and in order. Each line of its tickets.unread is a table row the reader could not read, so it is in neither list: add it to findings as "report row not read: <the line>", since a claimed branch it holds would otherwise leave the hand-over unnoticed. lanes are its tickets.rows whose outcome is integrated or failed, an integrated row whose detail is partial being partial, each row's task the task id its merge subject on ${p.intBranch} names and mergeSha that merge's full sha; for an earlier night's shape, whose rows hold only the integrated ones, the issue's "## Partial (Outstanding)" and "## Failed" sections give the rest. Step 0 runs first and is not a stop. Each step after it reads durable state first and skips what is already done. Each of steps 1 to 8 is a stop: on the first one that fails, set outcome "stop", step its number and reason what failed, push nothing more, and return.
0. The landing, first, before any step that needs ${p.intBranch}, which tools/land.sh deletes once the pull request merges (#661; #476). \`git -C ${REPO} fetch origin\`, then \`cd ${REPO} && gh pr list --head ${p.intBranch} --base main --state merged --json number,url,headRefOid,mergeCommit,mergedAt\`. landed is every pull request it lists, each as {number, url, headRefOid, mergeCommit: its merge commit's full oid, mergedAt}, never filtered or chosen among.
   - When it lists none: prState is "open" when \`cd ${REPO} && gh pr list --head ${p.intBranch} --base main --state open --json number\` lists one or step 6 opens one, else "none"; merge is {"commit": "", "mergedAt": ""}, verifiedHead and originMain are "", contained is false, and go on to step 1.
   - When it lists one or more: prState is "merged" and outcome "merged", which is not a stop, and you run none of steps 1 to 8: push nothing, open, edit or comment on no pull request, and run no check, since the pull request has merged. When it lists exactly one, pr is its {number, url}, head its headRefOid and merge {commit: its merge commit's full oid, mergedAt}; when it lists more, leave pr, head and merge empty and return, because the script refuses the report. verifiedHead is the result's head in ${p.mdir}/verify.json as an earlier morning wrote it, read before anything else and never overwritten on this outcome, or "" when that file does not exist. originMain is \`git -C ${REPO} rev-parse origin/main\`, after the fetch above; contained is whether \`git -C ${REPO} merge-base --is-ancestor <head> origin/main\` exits 0. The record naming head, read as step 8 reads it from that pull request's comments and reviews, with exit 2 read as record {verdict "none", head "", url ""}; CI on head as step 7 reads it, without the wait and without its re-run, so re-run nothing, rerunJobs and unacquiredJobs being []: \`cd ${REPO} && gh pr checks <number> --json name,state,bucket,link\`, ci green when every check passed or was skipped, red when one failed, pending when one has not finished, none when none is reported. lanes, claimed and steps from the issue, as below; every other field empty. Then return.
1. The main checkout's tracked files are unchanged: \`git -C ${REPO} status --porcelain --untracked-files=no\` prints nothing. Untracked files are listed in findings against what the run recorded at its start, never a stop.
2. \`git -C ${REPO} fetch origin\`. The integration branch exists and the base the issue names, resolved to its full sha, is an ancestor of it: \`git -C ${REPO} merge-base --is-ancestor <base> ${p.intBranch}\`. mainMoved is whether origin/main has moved past the base; that is reported, never merged in or rebased onto. forkPoint is the integration branch's merge base with origin/main, the commit the landing merges onto, as a full sha: \`git -C ${REPO} merge-base origin/main ${p.intBranch}\`. It is the base unless main was merged into the branch (#326). Return it even on a stop at this step; "" only when the branch does not exist.
3. Every worktree under ${WTROOT} other than ${p.intWt} and ${p.morningWt}: \`git -C <path> status --porcelain\` prints nothing (a dirty one is a stop naming the worktree and its files), and its tip is an ancestor of the integration tip, \`git -C ${REPO} merge-base --is-ancestor <tip> ${p.intBranch}\`. A tip that is not is a stop when the issue lists its lane as integrated or partial, because the report and git disagree; for a failed lane it is expected, and the worktree is kept and listed. Worktrees left from earlier runs are findings. Read every worktree before you stop, and return each as {path, branch, tip: its full sha, clean, ancestor, lane, partner}: lane is the task id of the issue's row whose branch it holds, "" for a worktree no row names; partner, for a tip that is not an ancestor, is the commit on the integration branch with the same tree, which marks a rebuild rather than a lane that never merged: compare \`git -C ${REPO} rev-parse <tip>^{tree}\` with \`git -C ${REPO} log --format=%H%x09%T%x09%P <base>..${p.intBranch}\` and take the matching commit with one parent over a merge, whose tree a --no-ff merge of a lane forked from the branch's own tip shares (tools/remap_rebuild.py); "" when none matches or the tip is an ancestor. oldTip, when any integrated or partial lane's tip is not an ancestor, is the integration tip those lanes were merged into: the tip the issue's Run: paragraph names, resolved to its full sha, when every such lane tip is an ancestor of it, else the newest entry of \`git -C ${REPO} reflog --format=%H refs/heads/${p.intBranch}\` that every such lane tip is an ancestor of; "" when neither is, or when every lane tip is an ancestor. head is the integration tip, \`git -C ${REPO} rev-parse ${p.intBranch}\`, and lanes are the issue's rows, both returned even on a stop here. The script builds this stop's remedy from those fields (#321): your reason states the symptoms only.
4. The check, as the hook runs it, from the base to the head, judging each commit of a history with merges: \`cd ${p.intWt} && tools/check.sh --base <base>\`. Its last line is its verdict; anything but "check: pass:" is a stop with the output's last lines.
5. The push, with the hook running: compare \`git -C ${REPO} ls-remote origin refs/heads/${p.intBranch}\` with the local tip as the house rules say, then \`git -C ${p.intWt} push -u origin ${p.intBranch}\`. pushed is whether the remote now holds the local tip.
6. One pull request from ${p.intBranch} to main: \`cd ${REPO} && gh pr list --head ${p.intBranch} --state open --json number,url,headRefOid\` reuses an open one. merges is the branch's first-parent merges from the base, oldest first, each {sha: the full sha, subject}: \`git -C ${REPO} log --first-parent --merges --reverse --format=%H%x09%s <base>..${p.intBranch}\`. prReused is whether you reused an open pull request rather than opening one. When you reuse one, prBody is its description exactly as served, \`cd ${REPO} && gh pr view <number> --json body --jq .body\`, and you never edit it: the script compares the head it names with this head and refreshes it (#300). Otherwise prBody is "". Draft its body to ${p.mdir}/pr-body.md from the issue and the lane merge bodies, in the shape a later morning's refresh reads: a line "Overnight issue: #${issue}. Base <base>, head <head>. <n> integrated, <m> partial, <k> failed." with both shas in full and each in backticks; then tables headed "## Integrated", "## Partial" and "## Failed", each with the header "| Task | Issue | Task merge |" and one row per lane, "| <task id> | #<n> | <the merge's short sha, in backticks> |" for an integrated or partial lane and "| <task id> | #<n> | none; <what is kept, such as its branch> |" for a failed one, even a table with no rows; one line "Closes #<n>" for each integrated row whose lane reported complete and one line "Ticket: #<n>" for each partial row (#100); the aggregated "Outstanding:" and "Outstanding test ids:" lines; the evidence line (how many gate logs, the last integration gate's head and its test count); and the merge subject above. Draft the merge body to ${p.mdir}/merge-body.md: what was verified and how, citing each task merge by sha, with the same Outstanding lines and no Closes line. Open the pull request when none is open: \`cd ${REPO} && gh pr create --base main --head ${p.intBranch} --title ${JSON.stringify(subjectFor(date))} --body-file ${p.mdir}/pr-body.md\`. mergeSubject is the merge subject above, verbatim.
7. CI on the exact head: the pull request's headRefOid must equal the local tip, else stop. Wait for its required checks in one Bash call with a 600000 ms timeout, \`cd ${REPO} && gh pr checks <number> --watch --interval 30\`, then read \`cd ${REPO} && gh pr checks <number> --json name,state,bucket,link\`. A skipped job counts as passing. A job that did not pass (bucket fail or cancel) may be one no hosted runner picked up, which ran no step and is no verdict on the head (#1626): each job's link reads .../actions/runs/<run id>/job/<job id>, and the job is unacquired when its check run's annotations include "was not acquired by Runner", read with \`cd ${REPO} && gh api repos/{owner}/{repo}/check-runs/<job id>/annotations\`. A job that failed with steps, or was cancelled without that annotation, is failing: ci is red as before, and nothing is re-run. Only when at least one job did not pass and every job that did not pass is unacquired, re-run the failed jobs once: \`cd ${REPO} && gh run rerun <run id> --failed\` once for each run id among them, then wait and read again as above, and judge the second read alone; its jobs carry new job ids, so read the annotations again from the second read's links. Never re-run a second time, and never re-run when a failing job is among them. ci is green, red (failingJobs naming each job of the last read that did not pass, an unacquired one too when nothing was re-run, and none that unacquiredJobs names), pending (the wait ran out) or none (no checks reported), judged on the last read; ciUrl is a run's link on that head. rerunJobs names each job you re-ran, [] when you re-ran none. unacquiredJobs names each job still unacquired after the re-run as "<name>: <its link>", and such a job is never passing: ci is red while unacquiredJobs is not empty.
8. The review record naming the head. Read the pull request's records with the reader's --pr form, pinned to the head as tools/land.sh pins it (#488): \`cd ${REPO} && ${READER} --pr <number> --head <head>\`, which lists every page of the comments and reviews itself. Exit 0: record {verdict "merge", head: the head you passed, url: the URL it printed}. Exit 1 with "says hold: <url>": record {verdict "hold", head, url}. Exit 1 otherwise: record {verdict "none", head "", url ""}. Exit 2: a stop with its message. reader is the exit status and its first line. A hand-written record in the fixed form counts; nothing else does, and you never write one.
Return every field: lanes from the issue's rows (issue, task, outcome, complete, mergeSha, outstanding), claimed and steps from the reader as above, worktrees as step 3 read them, findings as plain lines. Fields a stop left unread are empty.`
}

// Its agent writes nothing anywhere and keeps no phase file, since a rerun must read the comments as
// they are then, so it carries these rules rather than the house rules (as the draft check's does).
// The head of each comment's body the index carries: enough to run the readers' predicates on.
const HEAD_CHARS = VERIFIED_HEAD
const COMMENTS_RULES = `Rules (a comments read; you write nothing anywhere):
- Write no file, anywhere, and post, edit, file or close nothing on GitHub: use only \`gh issue view\`, with \`cd ${REPO} &&\` in front so it resolves this repository.
- Never commit, checkout, switch, stash, reset or build in ${REPO}, and make no worktree.`
const commentsPrompt = (issue) => `Comments: index the Overnight issue's comments for Apply, with no body (#319). You read; the script picks the comments it needs and has them read in batches.

${COMMENTS_RULES}
- Never quote a secret, token, cookie, code or state value in anything you return.

1. \`cd ${REPO} && gh issue view ${issue} --json number,comments --jq '{number, comments: [.comments[] | {author: .author.login, createdAt, url, bytes: (.body|utf8bytelength), tail: (.body|capture("(?<t>\\n*)\\\\z").t|length), head: .body[0:${HEAD_CHARS}]}]}'\`. issue is its output as printed: its number, and every comment, in order, as {author, createdAt, url, bytes, tail, head}. head is the first ${HEAD_CHARS} characters of the comment, whatever they are; return nothing more of any comment.
2. If GitHub cannot be reached or the read fails, error says why and comments is []. error is "" when nothing stopped you.
Return issue and error.`
// A batch of comments for the verified read (#1694). missed is what the last read of them returned, '' on the first.
const batchPrompt = (issue, at, purpose = 'for Apply (#319). You read; the script reads the questions and the Confirm comments from them.', missed = '') => `Comments: return ${at.length === 1 ? 'one comment' : `${at.length} comments`} of the Overnight issue verbatim ${purpose}

${COMMENTS_RULES}
- Never quote a secret, token, cookie, code or state value in anything you return but the comments, verbatim.

1. \`cd ${REPO} && gh issue view ${issue} --json comments --jq '[.comments[${at.join(',')}] | {key: .url, text: .body, author: .author.login, createdAt}]'\`. items is its output: ${at.length} comment(s), in that order, each as {key, text, author, createdAt}, each text verbatim, byte for byte: never a summary, a placeholder or a pointer to a file.
2. If GitHub cannot be reached or the read fails, error says why and items is []. error is "" when nothing stopped you.${missed ? `
3. A previous read of ${at.length === 1 ? 'this comment' : 'these comments'} did not come back as gh prints ${at.length === 1 ? 'it' : 'them'}: ${missed}. Return each text exactly as gh printed it: every character, every \`**\` and \`Q<n>.\` marker, nothing summarised, reworded or cleaned up.` : ''}
Return items and error.`
// The bodies a batch reader carries back are kept to this many bytes, so no one return is large:
// #659's comments were about 75 KB, its Confirm comment 18 KB. A comment larger than this is a batch alone.
// This is a precaution, not a known limit: what stopped the one reader on 2026-10-31 was a safety
// classifier (see the header), and nothing on #659 shows size is what trips it.
const BATCH_BYTES = 24000
// The follow-ups reader's read is returned in parts of at most this many bytes of listing rows and index
// entries (#1649): below BATCH_BYTES, since each part's return wraps them, and a pull request's index runs
// to 12 KB (2026-12-10: 322 pull requests, 562 bytes each on average). Since the 2026-12-10 returns of
// 31 KB and 217 KB came back as a pointer to the file, 24 KB is the size a return is kept to.
const READ_PART_BYTES = 16000
// The comments Apply reads (readQuestions, readConfirmations), picked from the index in order by
// the readers' own predicates (isQuestions, isConfirm) run on each comment's head, and read through the
// verified read, packed toward BATCH_BYTES. A head the readers' pattern cannot be judged on is not skipped: the
// comment is read whole and the readers decide, so a comment they would read is never dropped unread.
// Two heads cannot be judged. One is full length with less than MIN_VISIBLE characters of it after
// its leading whitespace: the cut may have fallen before the pattern could show. The other is full
// length, its first line cut (no newline in it), and what is visible is only the start of a heading,
// up to and including its second comma (a long padded or long second field): HEADING needs the whole
// line to match, so a head cut there says nothing either way. A cut at the second comma, or at the
// space after it, which the trim drops, leaves a line ending in that comma, short of the ", " HEADING
// needs after the second field (#832).
const MIN_VISIBLE = 40
const HEADING_CUT = /^## Questions: #\d*(?:, [^,]*,?)?$/
const undecidableHead = (head) => head.length >= HEAD_CHARS &&
  (head.trim().length < MIN_VISIBLE || (!head.includes('\n') && HEADING_CUT.test(head.trim())))
// The index's comments Apply reads, by position, in order.
const pickedOf = (indexed) => {
  const at = []
  indexed.forEach((c, i) => {
    const head = String(c.head || '')
    // Neither reader reads another account's comment, whatever its head (#1078), so none is fetched.
    if (c.author !== ADAM) return
    if (!undecidableHead(head) && !isQuestions(c.author, head) && !isConfirm(c.author, head)) return
    at.push(i)
  })
  return at
}
// An index entry as the verified read takes it: the comment's URL is its key, and its author and time are
// fields the reader's item must carry unchanged.
const entryOf = (c) => { const { url, ...rest } = c; return { key: url, ...rest } }

const classifyPrompt = (date, issue, questions, phaseKey) => {
  const p = paths(date)
  return `Classify the confirmed answers of the overnight run of ${date} (Overnight #${issue}) for Apply (#78 -> "Apply"). You write nothing but your phase file: you classify, and the appliers act.

${HOUSE(p.mdir)}

PHASE FILE: ${p.mdir}/classify.json INPUTS: ${phaseKey}
Write {"inputs": "${phaseKey}", "result": <your return value>} to the PHASE FILE as JSON before you return.
QUESTIONS: ${JSON.stringify(questions)}

For each question above, read its ticket's "## Questions for Adam" and "## Grilling record" comments, its labels, and its "## Proposed glossary / ADR" comment only for its ADR candidates, which are decision-to-record: a glossary or steering proposal there is never an answer, since proposals are filed as change requests (#421 Q9) (\`cd ${REPO} && gh issue view <issue> --json title,body,labels,comments\`), and assign it exactly one kind:
- no-repo-change: the answer needs nothing from the morning: the grilling already records the decision, and applying it is the ticket's own implementation (code, a test, a script, anything that needs a build or a run). An answer that asks for a follow-up or another ticket to be filed is never this kind, even when that ticket's work is code: it is follow-up. Nor is one whose change is to a ticket's boxes or blocked-by edges: it is ticket-edit. summary says why nothing is needed.
- follow-up: the answer asks for a ticket to be filed, an integrator or workstream follow-up, rather than for an edit the morning makes itself (#320). followUp carries title (what to build, as an issue title), touches (the repository paths its work writes, from which its owner is derived; at least one), blockedBy (the open issues it waits for, as numbers) and what (what to build, in a sentence or two, from the answer and its recommendation).
- ticket-edit: the answer's change is to a ticket's body boxes or blocked-by edges, this ticket's or another's, short of a rewrite (#320). target is that ticket's number; removeBoxes the box lines to take off its body, each copied whole and exactly from its current body (\`cd ${REPO} && gh issue view <target> --json body\`); addBlockedBy the issue numbers to add as its blockers; unstated whatever part of the change the answer alone does not state as those (a ticket not filed yet, a condition still open, a box reworded rather than removed), "" when none. A change you cannot state at all goes whole in unstated: the morning files it as a follow-up naming the target.
- integrator-edit: an edit to a document a session steers by, on an integrator path, such as a glossary term or a sentence in an agent guide, that a Confirmed answer to a question in a "## Questions for Adam" comment decides, on a ticket not labelled change-request (#78 grill Q8; #421 Q9). A question on a ticket labelled change-request is never this kind, whatever it asks: a Confirm on the Overnight issue never authorises a change request's edit, which only Adam's Decision: comment on the request does (#421 Q5), so it is no-repo-change, its summary saying so. Never a contract sentence or an ADR, its status or its index row: those are decision-to-record.
- workstream-ticket: an edit inside a workstream's paths (OWNERSHIP.md), which becomes a ticket rather than an edit.
- decision-to-record: an ADR candidate, drafted as a comment and never as a file.
Every question carries target, removeBoxes, addBlockedBy, unstated and followUp; give 0, [], [], "" and {"title": "", "touches": [], "blockedBy": [], "what": ""} where its kind uses none of them.
summary says in one line what applying it changes. rewrites lists each ticket whose answers say its body is rewritten before an agent takes it (#78 grill Q3), with the questions that say so; a spec (GLOSSARY.md -> Spec) is never rewritten by the morning (Q13). Return the questions in the order given, each with q, issue, task and answer as given.`
}

// The after pass's applier (#635), the only one since #1082 Q14, which runs once the landing merged: it
// fetches origin/main fresh, finds a commit already landed there, checks each effect is still in place
// before it skips it (Q24), and reports what is in place as verified, which the settled rule reads (Q29, Q30).
const afterApplyRules = (issue) => `This is the after pass (#635), run once the landing merged. First \`git -C ${REPO} fetch origin\`, so origin/main is fresh. A commit an earlier pass made may have landed already: look for one whose body cites #${issue} and the question on origin/main too, \`git -C ${REPO} log origin/main --format=%B\`, and when one does, that commit is the question's, made already. Before you skip anything as already done, check that its effect is still in place: the commit on origin/main or on the morning branch, the filed issue still there (\`cd ${REPO} && gh issue view <n> --json number,state\`), the comment still among its ticket's comments, the box still gone, the edge still among the blockers. An effect no longer in place is made again, never skipped.
verified lists each question of the unit whose work is now in place, made by you or found still in place, as {q, effect, held, onMain}: effect is the commit's full sha, or the URL of the issue filed, the comment posted or the ticket edited; held is the number of the issue that now holds the question's remaining work, the workstream ticket or the follow-up filed for it, and 0 when none does (a commit answer's own ticket never holds it); onMain, for a commit, is whether \`git -C ${REPO} merge-base --is-ancestor <sha> origin/main\` exits 0, and false for anything else. A commit you made on the morning branch now is not on origin/main. A no-repo-change question of a ticket whose rewrite is in place is listed in verified too, made by you or found still in place (its "## Body rewritten" comment still among the ticket's comments), with effect that comment's URL and held the ticket (#1157). A question whose work is not in place is not listed.
`
// The record a body rewrite posts (#968). GitHub keeps every edit of an issue body in the issue's edit
// history, so the verbatim old body exists without a copy: 142 "## Body before <date>" comments held
// 461 KB, the median one 80% identical to the body that replaced it. The comment names the questions
// applied and the changed paragraphs as a unified diff, whose context stops at a blank line, so a
// paragraph left alone is never quoted. The program runs as the applier writes it from the prompt,
// byte for byte, and morning_tests.mjs runs the copy the prompt carries on a fixture rewrite.
// GitHub's edit history covers issue bodies and keeps the original and the latest 99 edits of each
// (https://docs.github.com/en/communities/moderating-comments-and-conversations/tracking-changes-in-a-comment,
// "Edit limits"); a writer with write access can delete a revision's content.
const EDIT_HISTORY = 'The previous body verbatim is this issue\'s edit history, which GitHub keeps for every edit of a body.'
const BODY_DIFF = String.raw`import difflib, sys
def lines(name):
    text = open(name, encoding="utf-8").read()
    return (text[:-1] if text.endswith("\n") else text).split("\n")
old, new = lines(sys.argv[1]), lines(sys.argv[2])
ops = difflib.SequenceMatcher(None, old, new, autojunk=False).get_opcodes()
hunks = []
for k, (tag, i1, i2, j1, j2) in enumerate(ops):
    if tag == "equal":
        continue
    back = 0
    if k > 0:
        while back < i1 - ops[k - 1][1] and old[i1 - 1 - back].strip():
            back += 1
    ahead = 0
    if k + 1 < len(ops):
        while ahead < ops[k + 1][2] - i2 and old[i2 + ahead].strip():
            ahead += 1
    if hunks and i1 - back <= hunks[-1][1]:
        hunks[-1][1], hunks[-1][3] = i2 + ahead, j2 + ahead
    else:
        hunks.append([i1 - back, i2 + ahead, j1 - back, j2 + ahead])
print("--- before")
print("+++ after")
for a1, a2, b1, b2 in hunks:
    print("@@ -%d,%d +%d,%d @@" % (a1 + 1 if a2 > a1 else a1, a2 - a1, b1 + 1 if b2 > b1 else b1, b2 - b1))
    for tag, i1, i2, j1, j2 in ops:
        if tag == "equal":
            for i in range(max(i1, a1), min(i2, a2)):
                print(" " + old[i])
        elif a1 <= i1 and i2 <= a2:
            for line in old[i1:i2]:
                print("-" + line)
            for line in new[j1:j2]:
                print("+" + line)
`
const rewriteRecord = (date, issue, mdir) => `REWRITE RECORD: a ticket's body is changed in four steps (#968). 1. Save its current body, \`cd ${REPO} && gh issue view <n> --json body --jq .body > <a file under ${mdir}/>\`, and write the new body to another file under ${mdir}/. 2. Diff the two, \`python3 -I ${mdir}/body-diff.py <the current body's file> <the new body's file>\`: body-diff.py is the program between the lines "BEGIN body-diff.py" and "END body-diff.py" below, written to that path byte for byte when it is not there, and its output is the changed paragraphs as a unified diff, old lines and new. 3. Post a comment whose lines are, in order: "## Body rewritten ${date}"; "Applied: Q<n> of #${issue}." naming every question number applied, as "Applied: Q<n>, Q<m> of #${issue}."; "${EDIT_HISTORY}"; "~~~diff"; the diff's output, every line; "~~~" (\`cd ${REPO} && gh issue comment <n> --body-file <its file>\`). The comment carries no copy of the old body. 4. Edit the body, \`cd ${REPO} && gh issue edit <n> --body-file <the new body's file>\`.
BEGIN body-diff.py
${BODY_DIFF}END body-diff.py`
const applyPrompt = (date, issue, unit, phaseKey) => {
  const p = paths(date)
  const commits = unit.kind === 'commit'
  return `Apply the confirmed answers of the overnight run of ${date} (Overnight #${issue}) for ${unit.tickets.map((t) => '#' + t.issue).join(', ')} (#78 -> "Apply"). Every answer below was confirmed by the Confirm comment named as its authority; act on nothing else.

${HOUSE(p.mdir)}

PHASE FILE: ${p.mdir}/after/${unit.key}.json INPUTS: ${phaseKey}
Write {"inputs": "${phaseKey}", "result": <your return value>} to the PHASE FILE as JSON before you return.
UNIT: ${JSON.stringify(unit)}

Skip what an earlier morning already did, and list it in skipped with why: a commit on ${p.morningBranch} whose body cites #${issue} and the question (\`git -C ${REPO} log origin/main..${p.morningBranch} --format=%B\`), an issue whose body cites them (\`cd ${REPO} && gh issue list --state all --search "#${issue} Q<n> in:body" --json number,url,title\`), a candidate, or a "## Body rewritten" comment naming the question (an earlier morning's "## Body before" one), already among the ticket's comments, a box already gone from its target's body, an edge already among its target's blockers.
${commits ? `Integrator edits, one commit each, on ${p.morningBranch} in the morning worktree ${p.morningWt}, forked from origin/main: reuse it when it exists, else \`git -C ${REPO} fetch origin && git -C ${REPO} worktree add -b ${p.morningBranch} ${p.morningWt} origin/main\` (when the branch exists without the worktree, \`git -C ${REPO} worktree add ${p.morningWt} ${p.morningBranch}\`). Each commit's subject says what changed; its body cites the Overnight issue as #${issue}, the question as Q<n> and its answer line verbatim; its last paragraph carries the attribution line and, on a line of its own, "Authority: <the question's authority URL>", because every such edit is to a steering document (docs/agents/landing-work.md). Commit with \`git -C ${p.morningWt} commit -F <a message file under ${p.mdir}/>\`. When the branch has commits, push it with the hook running, as the house rules say: \`git -C ${p.morningWt} push -u origin ${p.morningBranch}\`. A hook failure leaves it local: pushed.ok false and reason the hook's last lines.
` : `You make no commit. pushed is {branch: "", tip: "", ok: true, reason: "no commits"}.
`}Workstream tickets: file each as \`cd ${REPO} && gh issue create --title "<what to build>" --label needs-triage --parent ${PARENT_ISSUE} --body-file <a file under ${p.mdir}/>\` (#78 grill Q9: the night's Route phase writes the brief), its body opening with the owner line (**Owner:** and the OWNERSHIP.md role) and the plan row where there is one, citing #${issue} and Q<n>, then a \`## What to build\` section and an \`## Acceptance criteria\` section of \`- [ ]\` boxes, under no other \`##\` heading, since the ticket template's headings are the ones tools/ticket_shape.py notes nothing on (#973), and add the blocked-by edges the recommendation names with \`cd ${REPO} && gh issue edit <new> --add-blocked-by <n>\`.
Decisions to record: draft each ADR candidate as a comment on its ticket, \`cd ${REPO} && gh issue comment <ticket> --body-file <a file under ${p.mdir}/>\`: the decision, the rejected alternatives, and any sentence that contradicts an existing ADR flagged as docs/agents/domain.md asks. Never an ADR file.
Rewrites (a ticket with "rewrite": true): rewrite its body as current decision, what to build and acceptance, naming every confirmed question number, by the REWRITE RECORD's four steps below. List each in rewrites {issue: the ticket, comment: the "## Body rewritten ${date}" comment's URL}. A spec's body is never rewritten (#78 grill Q13): list that one in skipped.
FOLLOW-UP TICKETS: the unit's followUps, each with its q, title, blockedBy, file and body, written by the script (#320). For each, in order:
1. Write its body to its file, exactly. A body whose Touches line names a path has no Owner line, and you add none: tools/ticket_shape.py derives its owner from those paths and the collect step routes it by them (#1070, #973); paths of more than one owner fail step 2's check (one-owner).
2. Check its shape as the overnight run checks a new ticket, under the label and blockers it will be filed with: \`cd ${REPO} && python3 -I -c 'import json,sys; print(json.dumps({"number": 0, "body": open(sys.argv[1]).read(), "labels": [{"name": sys.argv[2]}], "subIssuesSummary": {"total": 0}, "blockedBy": {"nodes": [{"number": int(n), "state": "OPEN"} for n in sys.argv[3:]]}}))' <its file> needs-triage <each blockedBy number> | python3 -I tools/ticket_shape.py -\` (bare numbers; with none, nothing after the label).
3. Only when that exits 0, its last line starting "ticket-shape: pass:", file it: \`cd ${REPO} && gh issue create --title "<its title>" --label needs-triage --body-file <its file>\`, adding --blocked-by <n> for each blockedBy number. It is neither a sub-issue nor a blocker of the ticket that raised it (docs/agents/tracker-policy.md): no --parent. On exit 1 file nothing and list it in skipped with each "ticket-shape: <rule>:" line; on any other exit file nothing and say in skipped that the check did not judge it, quoting its last line. Never reword a body to get past the check: a failure is reported, not repaired. List each one filed in issues with its number, url, title and questions [its q].
Ticket edits: the unit's edits, each {q, target, removeBoxes} (#320). Read the target, \`cd ${REPO} && gh issue view <target> --json body,subIssuesSummary\`. A spec, an issue with sub-issues, is never edited (#78 grill Q13): list it in skipped. Each line of removeBoxes must be a whole line of the body, byte for byte; when one is not, edit nothing for that q and list it in skipped with the line not found. Otherwise, as a rewrite does, change it by the REWRITE RECORD's four steps below, its new body the current one with exactly those lines removed and no other byte changed, and its comment's question line naming Q<n> of #${issue}. List each in edits {issue: the target, comment: the "## Body rewritten ${date}" comment's URL, removed: the lines removed, questions: [its q]}. The unit's edits run in order, each reading the body the last one left.
Ticket edges: the unit's edges, each {q, target, addBlockedBy}. Read the target's blockers, \`cd ${REPO} && gh issue view <target> --json blockedBy\`, and add each one missing, \`cd ${REPO} && gh issue edit <target> --add-blocked-by <n>\`, one call per number. List each in edges {issue: the target, blockedBy: the numbers it now carries from addBlockedBy, questions: [its q]}.
${afterApplyRules(issue)}A no-repo-change question needs nothing made, though it is still listed in verified once its ticket's rewrite is in place, as above. If GitHub cannot be reached, stop writing, set unreachable true and return what was made. refused is "" unless you refused the whole unit, with why.
${rewriteRecord(date, issue, p.mdir)}`
}

// The line split the jq programs below cut a body at: PY_LINE_BREAK's set, as a jq string.
const JQ_LINES = '"\\r\\n|[\\n\\u000b\\f\\r\\u001c-\\u001e\\u0085\\u2028\\u2029]"'
// A comment's or a review's index entry (#514), as INDEXED: the lines that look like a record line, a
// pattern looser than RECORD, which the script applies, so the cut drops no record.
const JQ_INDEX = (at, state) => `[.[][] | (.body // "") as $b | {url: .html_url, at: (.${at} // ""), association: .author_association, state: ${state}, bytes: ($b | utf8bytelength), hasTable: ($b | contains("${FOLLOW_UP_HEAD_FOUR}")), lines: [$b | splits(${JQ_LINES}) | select(test("Reviewed [0-9a-f]{40} against [0-9a-f]{40}: (merge|hold)"))]} | select(.lines | length > 0)]`
// What the follow-ups reader returns of its read (#1649): the listing's count, limit and error, the comment
// listing, the Apply tickets, OWNERSHIP.md, the error, and sizes: [number, bytes] for each pull request its
// listing rows and entries name, the bytes of its row and its entry together, by which readParts packs it.
const JQ_SIZES = '{listing: {count: (.listing.rows // [] | length), limit: .listing.limit, error: .listing.error}, commentPrs, applyTickets, ownership, error, sizes: ([(.listing.rows // [])[], (.prs // [])[] | select(.number | type == "number") | {n: .number, b: (tojson | utf8bytelength)}] | group_by(.n) | map([.[0].n, (map(.b) | add)]))}'
// The issues already filed from pull request <pr>, cut from the "Raised by #<pr> in:body" listing (#1155).
// That search matches loosely: 30 issues and about 400 KB for #38 to #40, whole Overnight reports for
// #475 and #474, so every record reader overflowed and the checkpoint never advanced. This keeps the
// issues whose body has a "**Raised by:**" line naming #<pr>, as tools/land.sh's filed_jq does, and
// reads that line as filedAs reads it: a line starts after \n, \r, U+2028 or U+2029 (a JS multiline
// ^), and runs to the next \n. So it keeps every issue filedAs can hold a follow-up by, and drops only
// ones filedAs would refuse anyway. U+2028 and U+2029 are written as jq escapes, as JQ_LINES writes
// them, so the command an agent copies carries no invisible character.
const JQ_FILED = (pr) => String.raw`[.[] | select((.body // "") | test("(^|[\n\r\u2028\u2029])\\*\\*Raised by:\\*\\*[^\n]*#${pr}([^0-9]|$)"))]`

// The follow-ups pass's first read (#1082 Q9, #1714): the window step, the lookup first, which takes the
// issue open or closed. A date given by issue number alone is the title's, so the reader names the run
// log's directory for it once the lookup has read it.
const WINDOW_COMMAND = `cd ${REPO} && python3 -I tools/follow_ups_reader.py window --repo ${REPO}${A.date ? ` --date ${A.date}` : ''}${A.issue ? ` --issue ${A.issue}` : ''}`

const followupsPrompt = (date, since) => {
  const p = paths(date)
  const window = since ? `the pull requests into main the window since ${since} reaches` : 'every pull request into main (no checkpoint is recorded, so this pass backfills)'
  return `Follow-ups: read ${window}, each one's review records as an index, the open Apply tickets and OWNERSHIP.md (#292, #514). Read and report; you file nothing, and the script decides what is read further and filed.

${HOUSE(p.mdir)}

OUTPUT FILE: ${p.mdir}/followups-read.txt
WINDOW SINCE: ${since || 'none'}
1. listing: \`cd ${REPO} && gh pr list --state all --base main --limit 1000 --json number,state,mergedAt,updatedAt --jq '[.[] | {number, state, mergedAt: (.mergedAt // ""), updatedAt}]'\`. listing is {rows: what it prints, verbatim, limit: 1000, error: "" or why it failed}.
2. commentPrs: ${since ? `\`cd ${REPO} && gh api --paginate --slurp "repos/{owner}/{repo}/issues/comments?since=${since}&per_page=100" | jq '[.[][] | select(.html_url | test("/pull/[0-9]+#")) | select((.body // "") | test("Reviewed [0-9a-f]{40} against [0-9a-f]{40}: (merge|hold)")) | .html_url | capture("/pull/(?<n>[0-9]+)#").n | tonumber] | unique'\`, the pull requests whose comments updated since the window hold a record line. commentPrs is {numbers: what it prints, error: "" or why it failed}.` : 'with no window there is no such listing: commentPrs is {numbers: [], error: ""}.'}
3. The pull requests to read: ${since ? `every row of the listing whose state is OPEN, whose mergedAt is at or after ${since} or whose updatedAt is at or after ${since} (the timestamps compare as text), and every number of commentPrs the listing holds; every number of commentPrs, when the listing failed. A COMMENTED review bumps its pull request's updatedAt, and no listing serves reviews, so updatedAt is how a record submitted as a review is found.` : 'every row of the listing.'}
4. For each of them: comments = \`cd ${REPO} && gh api --paginate --slurp repos/{owner}/{repo}/issues/<number>/comments | jq '${JQ_INDEX('created_at', '""')}'\`; reviews = \`cd ${REPO} && gh api --paginate --slurp repos/{owner}/{repo}/pulls/<number>/reviews | jq '${JQ_INDEX('submitted_at', '.state')}'\`. Each is one of prs, {number, state and mergedAt as its listing row has them, comments, reviews, error: "" or why either read failed}. Copy what the jq prints exactly: no body is returned here; the script picks each one's latest record, and a record reader returns its body.
5. applyTickets, the open Apply tickets of every night (#481): \`cd ${REPO} && gh issue list --state open --limit 500 --json number,title,body,url,state,author --jq '[.[] | select(.title | test("^(Apply|The rest of) Q[0-9]+ of Overnight "))]'\`, each issue as served, its body verbatim and its author as {login}. It lists without --search, whose index can miss an issue filed minutes ago.
6. ownership: OWNERSHIP.md as the main checkout holds it, \`cat ${REPO}/OWNERSHIP.md\`, verbatim (#479): the script derives each follow-up's owner from it, and tools/ticket_shape.py checks the result against the same file. "" when it cannot be read, which files nothing.
7. If GitHub cannot be reached, error says so and prs and applyTickets are []. error is "" when nothing stopped you; a listing or a pull request that failed says so in its own error, and the rest is still read.
8. Write the whole result, {listing, commentPrs, prs, applyTickets, ownership, error}, as JSON to the OUTPUT FILE. It is named .txt so that a later morning's Replay, which reads every .json file there as a phase file, passes over it. Then return exactly what the RETURN line's command prints: the listing's count, the Apply tickets, OWNERSHIP.md and each pull request's size, not the rows or the index, which part readers return from the file (#1649). On 2026-12-10 this read was 217 KB, too large for one return, and a return of only a pointer to the file filed nothing.
RETURN: \`jq -c '${JQ_SIZES}' ${p.mdir}/followups-read.txt\``
}

// A part reader (#1649): the listing rows and index entries of the numbers it is given, cut from the file
// the follow-ups reader wrote, so no one return carries the whole read. Its jq reads null or missing rows
// as none, as JQ_SIZES does, so a failed listing still returns the pull requests commentPrs named (Q12:
// what was returned is filed).
const followupsPartPrompt = (date, k, numbers) => {
  const p = paths(date)
  const list = numbers.join(',')
  return `Follow-ups: return part ${k} of the follow-ups read, the listing rows and index entries of the pull requests below, from the file the follow-ups reader wrote (#1649). Read and report; you run nothing but the RETURN line's command and write nothing but the OUTPUT FILE.

${HOUSE(p.mdir)}

OUTPUT FILE: ${p.mdir}/followups-part-${k}.txt
PART: ${JSON.stringify(numbers)}
1. Run the RETURN line's command, write what it prints to the OUTPUT FILE, and return exactly that: {rows, prs, error}.
2. If the file cannot be read or the command fails, return {rows: [], prs: [], error: why}.
RETURN: \`jq -c '{rows: [(.listing.rows // [])[] | select(.number | IN(${list}))], prs: [(.prs // [])[] | select(.number | IN(${list}))], error: ""}' ${p.mdir}/followups-read.txt\``
}

const recordsPrompt = (date, k, items) => {
  const p = paths(date)
  const prs = [...new Set(items.map((i) => i.pr))]
  return `Follow-ups: return the review records below, each body byte for byte, and the issues already filed from their pull requests (#514). Read and report; you file nothing.

${HOUSE(p.mdir)}

OUTPUT FILE: ${p.mdir}/followups-records-${k}.txt
RECORDS: ${JSON.stringify(items.map((i) => ({ pr: i.pr, url: i.url })))}
1. records, one per RECORDS entry, in its order: a comment, its URL ending "#issuecomment-<id>", is \`cd ${REPO} && gh api repos/{owner}/{repo}/issues/comments/<id> --jq '{url: .html_url, at: .created_at, association: .author_association, state: "", body}'\`; a review, its URL ending "#pullrequestreview-<id>", is \`cd ${REPO} && gh api repos/{owner}/{repo}/pulls/<pr>/reviews/<id> --jq '{url: .html_url, at: .submitted_at, association: .author_association, state, body}'\`. Copy bodies byte for byte: the script reads the record and its follow-ups table from them.
2. filed: the issues already filed from each pull request, one listing each, whose --jq keeps only the issues with a "**Raised by:**" line naming it (#1155): ${prs.map((n) => `#${n}, \`cd ${REPO} && gh issue list --state all --limit 500 --search "Raised by #${n} in:body" --json number,title,body,url --jq '${JQ_FILED(n)}'\``).join('; ')}. filed is every issue of every listing once, each body verbatim; run each command as written, since the search alone matches far more than the follow-ups it is for.
3. If GitHub cannot be reached, or a record cannot be read, error says so. error is "" when nothing stopped you.
Write the whole result as JSON to the OUTPUT FILE, then return it.`
}

const fileFollowUpsPrompt = (date, items) => {
  const p = paths(date)
  return `Follow-ups: file each carried review finding below as an issue of its own (#292). The script chose them: each is a row of the follow-ups table of the latest review record on its pull request, and no issue it was shown holds it.

${HOUSE(p.mdir)}

FOLLOW-UPS: ${JSON.stringify(items)}
${items.map((f) => `OUTPUT FILE: ${f.file}`).join('\n')}

For each follow-up, in order:
1. Write its body, exactly, to its file.
2. Look again before filing, since a rerun or a person may have filed it since the read: \`cd ${REPO} && gh issue list --state all --limit 100 --search "<its title> in:title" --json number,title,body,url\`. An issue whose title is the follow-up's title and whose body's Raised-by line names #<its pr> holds it: file nothing, and list it in skipped.
3. Re-read what may already fix it, since a finding is often fixed after the record that carried it (#1111): the reviewed pull request's description as it reads now, \`cd ${REPO} && gh pr view <its pr> --json body --jq .body\`, and, for each issue that description closes (each #<n> on a Closes, Fixes or Resolves line), the latest comment on it whose first line is "## Answer", from \`cd ${REPO} && gh issue view <n> --json comments\`. Whether either fixes the follow-up's finding is your judgement on reading them, not a title match. When either already fixes it, file nothing, and list it in fixed with its pr, title and why, why quoting the text that fixes it and naming where it stands (#<its pr>'s description, or the Answer's URL).
4. Check its shape as the overnight run checks a new ticket, under the label it will be filed with (#479): \`cd ${REPO} && python3 -I -c 'import json,sys; print(json.dumps({"number": 0, "body": open(sys.argv[1]).read(), "labels": [{"name": sys.argv[2]}], "subIssuesSummary": {"total": 0}, "blockedBy": {"nodes": []}}))' <its file> <its label> | python3 -I tools/ticket_shape.py -\`. Only when that exits 0 with its last line starting "ticket-shape: pass:" go on to step 5. On exit 1 file nothing, and list it in refused with its pr, title and why, each "ticket-shape: <rule>:" line it printed joined by "; "; on any other exit file nothing, and list it in refused with why "the check did not judge it: " and its last line. Never reword a body to get past the check: a failure is reported, not repaired.
5. File it: \`cd ${REPO} && gh issue create --title "<its title>" --label <its label> --body-file <its file>\`, with its label exactly as given (needs-triage, or ready-for-human for one whose place names no path or two owners' paths). A follow-up is filed as neither a sub-issue nor a blocker of anything (docs/agents/tracker-policy.md -> "An issue is held open by its own scope"): no parent, and no blocked-by edge either way. List it in filed with its pr, title, the new number and URL.
If GitHub cannot be reached, stop filing: unreachable true, reason the error, and return what was filed. reason is "" when nothing stopped you; fixed is [] when nothing already fixed one; refused is [] when the check refused none.`
}

const handoverPrompt = (date, issue, text) => {
  const p = paths(date)
  return `Hand-over: post the morning's hand-over on the Overnight issue (#78 -> "Hand-over"). The text between the markers is the hand-over, written by the script; post it exactly, adding and removing nothing.

${HOUSE(p.mdir)}

OUTPUT FILE: ${p.mdir}/handover.md
1. Write the text between the markers, without the markers, to ${p.mdir}/handover.md.
2. Read the issue's comments, \`cd ${REPO} && gh issue view ${issue} --json comments\`. If a comment headed "## Morning ${date}" or "## Morning ${date} (delta)" already has exactly this text, post nothing: url is that comment's URL and posted false.
3. Otherwise post it, \`cd ${REPO} && gh issue comment ${issue} --body-file ${p.mdir}/handover.md\`; url is the new comment's URL and posted true.
reason is "" unless the post failed, and then the error.
BEGIN HAND-OVER
${text}
END HAND-OVER`
}
// The follow-ups pass's poster (#1082): the follow-ups comment (Q16), on the Overnight issue open or
// closed, which it never reopens (Q9).
const followupsPostPrompt = (date, issue, text) => {
  const p = paths(date)
  return `Follow-ups comment: post the follow-ups pass's comment on the Overnight issue (#1082). The text between the markers is the comment, written by the script; post it exactly, adding and removing nothing. The issue may be closed: post on it as it is, and never reopen it or change its state.

${HOUSE(p.mdir)}

OUTPUT FILE: ${p.mdir}/followups.md
1. Write the text between the markers, without the markers, to ${p.mdir}/followups.md.
2. Read the issue's comments, \`cd ${REPO} && gh issue view ${issue} --json comments\`. If a comment headed "## Follow-ups ${date}" or "## Follow-ups ${date} (delta)" already has exactly this text, post nothing: url is that comment's URL and posted false.
3. Otherwise post it, \`cd ${REPO} && gh issue comment ${issue} --body-file ${p.mdir}/followups.md\`; url is the new comment's URL and posted true.
reason is "" unless the post failed, and then the error.
BEGIN COMMENT
${text}
END COMMENT`
}

const refreshPrompt = (date, pr, head, body) => {
  const p = paths(date)
  return `Refresh: replace the description of pull request #${pr} with the one the script refreshed to the branch's head ${head} (#300). The text between the markers is the new description; write it exactly, adding and removing nothing.

${HOUSE(p.mdir)}

OUTPUT FILE: ${p.mdir}/pr-body-refreshed.md
1. \`cd ${REPO} && gh pr view ${pr} --json state,headRefOid\`. Unless state is OPEN and headRefOid is ${head}, stop: edited false, reason says which, and edit nothing.
2. Write the text between the markers, without the markers, to ${p.mdir}/pr-body-refreshed.md.
3. \`cd ${REPO} && gh pr edit ${pr} --body-file ${p.mdir}/pr-body-refreshed.md\`. edited is true when it succeeded.
reason is "" unless you stopped or the edit failed, and then why.
BEGIN DESCRIPTION
${body}
END DESCRIPTION`
}

const afterPrompt = () => `After: the post-landing pass (#78 grill Q10; #635). Your part is the lookup, the landing and the cleanup: you close, unassign and remove worktrees only once a fresh origin/main contains the head the merged landing pull request names, and otherwise do nothing. Apply, the "## After <date>" comment and the close follow, each by agents of their own.

${HOUSE(paths(A.date || '<date>').mdir)}

${LOOKUP(`The date${A.date ? ` is ${A.date}` : ' is the one in that title'}; call it <date> below. issue is {number, title, url} of that issue.`, true)}
2. The landing (#635 Q23). You never need the integration branch overnight/<date>, which the landing deleted, and you run no Verify. The landing pull request: \`cd ${REPO} && gh pr list --head overnight/<date> --state all --json number,headRefOid,state,mergeCommit\`. pr is the one whose state is MERGED, as {number, state, headRefOid, mergeCommit: its merge commit's oid}; when none merged, the first listed, or {number: 0, state: "", headRefOid: "", mergeCommit: ""} when none is listed. tip is pr's headRefOid. verifiedHead is the head the morning verified, the result's head in ${LOG}/morning-<date>/verify.json, or "" when that file does not exist. \`git -C ${REPO} fetch origin\`; originMain is \`git -C ${REPO} rev-parse origin/main\`; contained is whether \`git -C ${REPO} merge-base --is-ancestor <tip> origin/main\` exits 0. If pr did not merge, verifiedHead is not "" and differs from tip, or tip is not contained, stop here: reason says which, with the shas, and close, unassign and remove nothing.
3. The landed head's evidence, read and never written (#635 Q23: containment proves the landing, not the review). The record naming tip, read with the reader's --pr form, pinned to tip as tools/land.sh pins its head (#488): \`cd ${REPO} && ${READER} --pr <pr number> --head <tip>\`, which lists every page of the comments and reviews itself. Exit 0: record {verdict "merge", head: tip, url: the URL it printed}. Exit 1 with "says hold: <url>": {verdict "hold", head: tip, url}. Exit 1 otherwise, or exit 2: {verdict "none", head "", url ""}. reader is the exit status and its first line. CI on tip: \`cd ${REPO} && gh pr checks <pr number> --json name,state,bucket,link\`; ci is green when every check passed or was skipped, red when one failed, pending when one has not finished, none when none is reported; ciUrl is a run's link on that head.
4. The cleanup. Read the Overnight issue (\`cd ${REPO} && gh issue view <number> --json body,comments\`) and its last "## Morning <date>" comment, which stays the source of the rows: the last one headed exactly that. A later "## Morning <date> (delta)" comment extends it (#969): it gives whole each section that changed since that comment and names each other "### <title> (unchanged)", and each delta is taken against that comment, so read only the latest delta: a section it gives whole from it, a section it names unchanged from that comment, and none it names removed. Close each landed row's issue that is still open, with a comment citing the merge sha: \`cd ${REPO} && gh issue close <n> --comment "Landed in <merge sha> on main."\`. Unassign each partial row's issue: \`cd ${REPO} && gh issue edit <n> --remove-assignee @me\`. Never close the Overnight issue itself: that is a later agent's, once the script has judged it.
5. Each lane worktree under ${WTROOT}, then the morning worktree ${WTROOT}/morning, then the integration worktree overnight last: remove it only when it is clean and \`git -C ${REPO} merge-base --is-ancestor <its tip> origin/main\` exits 0, with \`git -C ${REPO} worktree remove <path>\`; every other is kept and listed in kept with why. A morning worktree whose tip is not on origin/main holds morning commits not yet landed: keep it. Then \`git -C ${REPO} worktree prune\`.
5a. The scratch sweep (#943), only after the prune: \`cd ${REPO} && python3 -I tools/scratch_sweep.py --apply\`. It deletes the caches under ${LOG}/, packs the cold nights there into ${LOG}/archive/ and deletes stale directories under ${REPO}/.scratch/, refusing whatever git does not confirm ignored and untracked. That is the one exception to the house rule on where you write: run the command as written, and delete or move nothing by hand. sweep is {exit: its exit status, lastLine: the last line it printed, unchanged}, or {exit: -1, lastLine: ""} when you stopped before this step. A non-zero exit fails nothing: report it in sweep alone, never in reason, and go on to step 6.
6. phaseFiles: the classification an earlier pass made, ${LOG}/morning-<date>/classify.json, as [{name: "classify", inputs, result}] from its contents; [] when it does not exist.
Return listing, issue, pr, tip, verifiedHead, originMain, contained, record, ci, ciUrl, closed and unassigned (issue numbers), removed and kept (paths), pruned, sweep, phaseFiles and reason ("" unless a step you were told to do failed, and then what failed; the sweep's exit is never one).`

// The After comment and the close (#635 Q25, Q27): posted exactly as the script wrote it, under its
// own heading so the "## Morning <date>" comment stays the rows' source, then the close, only when
// the script says CLOSE: true. POST: false (#969) when the comment is identical to the latest earlier
// After comment, whose URL the agent returns: it posts nothing, and only closes.
const afterHandoverPrompt = (date, issue, text, close, same = '') => {
  const p = paths(date)
  const steps = same
    ? `1. POST is false: the script found this pass's comment identical to the latest earlier one, ${same}. Write nothing and post nothing: url is ${same} and posted false.
2. Read the issue's state, \`cd ${REPO} && gh issue view ${issue} --json state\`.`
    : `1. Write the text between the markers, without the markers, to ${p.mdir}/after.md.
2. Read the issue's comments, \`cd ${REPO} && gh issue view ${issue} --json state,comments\`. If a comment headed "## After ${date}" or "## After ${date} (delta)" already has exactly this text, post nothing: url is that comment's URL and posted false.
3. Otherwise post it, \`cd ${REPO} && gh issue comment ${issue} --body-file ${p.mdir}/after.md\`; url is the new comment's URL and posted true.`
  return `After hand-over: ${same ? 'the after pass\'s comment is already on the Overnight issue; close the issue' : 'post the after pass\'s comment on the Overnight issue, then close the issue'} only when CLOSE below is true (#635).${same ? '' : ' The text between the markers is the comment, written by the script; post it exactly, adding and removing nothing.'}

${HOUSE(p.mdir)}
${same ? '' : `
OUTPUT FILE: ${p.mdir}/after.md`}
POST: ${same ? 'false' : 'true'}
CLOSE: ${close ? 'true' : 'false'}
${steps}
${same ? 3 : 4}. ${close ? `CLOSE is true: once the comment is there, close the issue, \`cd ${REPO} && gh issue close ${issue}\`; closed is whether that succeeded, or true when step 2 showed it closed already.` : 'CLOSE is false: close nothing, and closed is false. The script found a question unsettled or a refusal in this pass, which the comment lists.'}
reason is "" unless the post or the close failed, and then the error.${same ? '' : `
BEGIN HAND-OVER
${text}
END HAND-OVER`}`
}

// ---------------------------------------------------------------- the hand-over's text
// Written here so that every item #78 -> "Hand-over" lists is always present and every refusal
// reaches it with its reason. It carries no backtick span, because a span is what a prompt asks an
// agent to run, and the landing command is Adam's to run, never an agent's.
// The report's per-ticket morning steps (#971), as the reader gives them from its ## Tickets table, or the
// Morning steps of a report of an earlier night's shape.
const STEPS_TITLE = 'Morning steps the report gives'
// The launch lines a hand-over names (#1082 Q4, Q11), in the doc's form, so a session can copy them:
// its args object is JSON, and morning_tests.mjs holds it to badArguments.
const launchArgs = (o) => `{${Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ')}}`
const passLaunch = (o) => `the Workflow tool with scriptPath ${REPO}/.claude/workflows/morning.js and args ${launchArgs({ repo: REPO, ...o })}`
const PASSES_SAID = 'Apply runs in the after pass, and Follow-ups in the follow-ups pass'
const handoverText = (s) => {
  const p = paths(s.date)
  const v = s.verify
  const L = []
  const list = (title, items, none = 'none') => {
    L.push('', `### ${title}`, '')
    if (items.length) items.forEach((i) => L.push(`- ${i}`)); else L.push(none)
  }
  L.push(`## Morning ${s.date}`, '')
  const afterLaunch = passLaunch({ date: s.date, wt: WTROOT, after: true })
  // A merged landing pull request (#661 Q25, Q28), keyed on the script's verdict, never the agent's
  // outcome, so a refused report prints no merged line. The pull request is merged and its rows are
  // landed; no landing or review command is given; the record and the CI appear only as the evidence
  // the after pass's Apply needs or as the reason it will not run; the morning applies nothing over it
  // (#1082 Q4), and names the after pass's launch, which does what is left.
  const m = s.verdict && s.verdict.merged ? s.verdict : null
  const refusedMerge = !!(s.verdict && s.verdict.kind === 'merged')
  if (m) {
    L.push(`Overnight #${s.issue}; pull request #${m.pr} from ${p.intBranch} is merged into main, merge commit ${m.commit}, at head ${m.head}. ${PASSES_SAID}.`)
    list('Refusals', s.refusals)
    list('Landing', [
      `Pull request #${m.pr} is merged: merge commit ${m.commit}${m.mergedAt ? ` at ${m.mergedAt}` : ''}, head ${m.head}; the rows it carries are landed (${m.url})`,
      m.evidence ? `The after pass's Apply will not run until this clears: ${m.evidence}` : `The after pass may apply: the review record of ${m.head} says merge (${m.record.url}), and CI is green on ${m.head} (${m.ciUrl || 'no run URL'})`,
      `Apply, the cleanup (closing the landed rows' issues still open, unassigning the partial rows' issues, removing the worktrees whose tips are on origin/main), the settlement of each question and the close of Overnight #${s.issue} are the after pass's. Launch it now: ${afterLaunch}`,
    ])
    list('Pull request description', [`#${m.pr} is merged, so its description is not compared or refreshed`])
    const lanes = (v && v.lanes) || [] // empty-ok: Verify's lanes are only reported here
    list('Issues landed by the merge', lanes.filter((l) => l.outcome === 'integrated' && l.complete).map((l) => `#${l.issue} (${l.task}, merge ${l.mergeSha}): its Closes line closed it at the merge; the after pass closes it if still open`))
    list('Partial rows, for the after pass to unassign', lanes.filter((l) => l.outcome === 'partial').map((l) => `#${l.issue} (${l.task}): Outstanding: ${l.outstanding || 'see its Answer'}`))
    list(STEPS_TITLE, (v && v.steps) || []) // empty-ok: these steps are only reported (#971)
  } else {
    // The fork point, not the night's base, is what the landing merges onto: on 2026-10-23 main was
    // merged into the branch, and the hand-over named the night's start as its base (#326).
    const same = v && v.forkPoint && v.forkPoint === v.base
    const fork = !v ? ''
      : `, fork point ${v.forkPoint ? `${v.forkPoint} (its merge base with origin/main${same ? ', the night\'s base' : ''})` : 'not read'}${v.base && !same ? `; the night's base ${v.base}` : ''}`
    L.push(`Overnight #${s.issue}; integration branch ${p.intBranch}${v && v.head ? ` at ${v.head}` : ''}${fork}. ${PASSES_SAID}.`)
    list('Refusals', s.refusals)
    const prN = v && v.pr && v.pr.number
    const land = []
    if (refusedMerge) land.push(`Verify reported a merged landing pull request and the report was refused (see Refusals), so no pull request is named here as merged and no review or landing command is given; relaunch the morning once Verify reports exactly one merged pull request it can judge`)
    else if (prN) {
      land.push(`Pull request #${prN}: ${v.pr.url}`)
      land.push(v.record && v.record.verdict !== 'none' && v.record.head === v.head
        ? `Review record (${v.record.verdict}): ${v.record.url}`
        : `Review record: none names ${v.head || 'the head'}. Review-queue command for #${prN}: the Workflow tool with scriptPath ${REPO}/.claude/workflows/review-queue.js and args {"repo": "${REPO}", "date": "${s.date}", "wt": "${WTROOT}-review-queue", "prs": [${prN}]}; then relaunch the morning.`)
      land.push(`CI on ${v.head || 'the head'}: ${v.ci}${v.ciUrl ? ` (${v.ciUrl})` : ''}${rerunSaid(v)}`)
      land.push(`Landing command, yours to run once a record names this head with merge and CI is green: git -C ${REPO} worktree add --detach ${p.landWt} origin/main, then cd ${p.landWt} && tools/land.sh ${prN} --subject "${subjectFor(s.date)}" --body-file ${v.mergeBodyFile || p.mdir + '/merge-body.md'}`)
    }
    list('Landing', land, 'no pull request: Verify stopped before step 6')
    const rf = s.refresh || { state: 'none' }
    const described = rf.state === 'rewritten'
      ? [`#${prN}'s description named ${rf.named}, not ${v.head}; ${rf.edited ? 'rewritten' : `not rewritten (${rf.reason || 'the writer returned nothing'})`}. The lines ${rf.edited ? 'it rewrote' : 'it would have rewritten'}, everything else kept:`, ...rf.rewrote]
      : rf.state === 'untouched' ? [`#${prN}'s description names this head (${rf.named}); untouched`]
        : rf.state === 'refused' ? [rf.reason]
          : []
    list('Pull request description', described, prN ? 'drafted by this run, or no open pull request was read' : 'none')
    const lanes = (v && v.lanes) || [] // empty-ok: a null Verify is named in Refusals by judgeVerify; these lists are only reported
    list('Issues to close', lanes.filter((l) => l.outcome === 'integrated' && l.complete).map((l) => `#${l.issue} (${l.task}, merge ${l.mergeSha}): its Closes line closes it at the landing; after: true closes it if still open`))
    list('Issues to unassign, once merged', lanes.filter((l) => l.outcome === 'partial').map((l) => `#${l.issue} (${l.task}): Outstanding: ${l.outstanding || 'see its Answer'}`))
    list('Worktrees to remove after the landing, then git worktree prune', ((v && v.worktrees) || []).map((w) => `${w.path} (${w.branch} at ${w.tip}: ${w.clean ? 'clean' : 'dirty'}, ${w.ancestor ? 'on the integration branch' : 'not on the integration branch'})`)) // empty-ok: a null Verify is named in Refusals by judgeVerify; these lists are only reported
    list('Claimed branches needing their own pull requests', (v && v.claimed) || []) // empty-ok: a null Verify is named in Refusals by judgeVerify; these lists are only reported
    list(STEPS_TITLE, (v && v.steps) || []) // empty-ok: a null Verify is named in Refusals by judgeVerify; these lists are only reported
    list('Failed lanes\' branches, kept', lanes.filter((l) => l.outcome === 'failed').map((l) => `#${l.issue} (${l.task})`))
  }
  // The passes this one leaves the rest to (#1082 Q4, Q11): their launch lines, whatever Verify said.
  // The follow-ups pass runs on demand, and the review-queue relaunch above stays (Q12).
  list('The other passes', [
    ...(m ? [] : [`The after pass, once the landing has merged the pull request: it cleans up, applies the confirmed answers and closes Overnight #${s.issue} once every question is settled: ${afterLaunch}`]),
    `The follow-ups pass, when the review records' follow-ups should be filed: it files them and lists the open Apply tickets on Overnight #${s.issue} as ## Follow-ups ${s.date}: ${passLaunch({ date: s.date, followups: true })}`,
  ])
  const c = s.replay.counts || {}
  // A stop is a failed line (#319), or a pending file left unrenamed (#895): only a stop (replayStop)
  // says "stopped"; a reason the agent gave with neither is kept as its note, never read as a stop.
  const stopped = replayStop(s.replay)
  const none = !stopped && !s.replay.renamed && VERBS.every((a) => !((c[a] || {}).applied || (c[a] || {}).skipped || (c[a] || {}).failed))
  list('Replay', [VERBS.map((a) => `${a} ${(c[a] || {}).applied || 0} applied, ${(c[a] || {}).skipped || 0} skipped, ${(c[a] || {}).failed || 0} failed`).join('; ') + (s.replay.renamed ? `; renamed to ${s.replay.renamed}` : '') + (stopped ? `; stopped at ${stopped}: ${s.replay.reason || 'no reason given'}` : '') + (!stopped && s.replay.reason ? `; the agent noted: ${s.replay.reason}` : '') + (none ? '; nothing was replayed' : ''), ...createLines(s.replay)])
  if (!m) list('main', [v && v.mainMoved ? 'origin/main has moved past the base; nothing was merged in or rebased' : 'origin/main has not moved past the base'])
  if (v && v.findings && v.findings.length) list('Findings', v.findings)
  return L.join('\n').replace(/`/g, "'")
}
// The follow-ups comment (#1082 Q2, Q16): what the follow-ups pass read, filed and found open, posted as
// "## Follow-ups <date>" on the night's Overnight issue. Like the hand-over, it carries no backtick span.
const followupsText = (s) => {
  const L = []
  const list = (title, items, none = 'none') => {
    L.push('', `### ${title}`, '')
    if (items.length) items.forEach((i) => L.push(`- ${i}`)); else L.push(none)
  }
  const fu = s.followUps
  L.push(`## Follow-ups ${s.date}`, '')
  L.push(`Overnight #${s.issue}; the follow-ups pass read the review records of the pull requests into main its window reaches and filed each follow-up no issue holds. Coverage ${fu.window.complete ? 'complete, so the checkpoint advanced' : 'incomplete, so the checkpoint stays'}.`)
  list('Refusals', s.refusals)
  // By number and title only (#972): GitHub links the number, and the ticket's body holds the rest,
  // a ready-for-human one's why on its "Filed ready-for-human" line.
  list('Follow-ups filed', fu.filed.map((f) => `#${f.number} from #${f.pr}: ${f.title}`), 'none')
  if ((fu.forHuman || []).length) list('Follow-ups filed ready-for-human', fu.forHuman.map((f) => `#${f.number} from #${f.pr}: ${f.title}`))
  if ((fu.refused || []).length) list('Follow-ups not filed: tools/ticket_shape.py failed them', fu.refused.map((f) => `from #${f.pr}: ${f.title}: ${f.why}`))
  if (fu.already.length) list('Follow-ups already filed', fu.already.map((f) => `#${f.number} from #${f.pr}: ${f.title}`))
  // #1111: each row the filer found already fixed, with the text that fixes it, so a reader can
  // check the judgement rather than read silence as "none carried".
  if ((fu.fixed || []).length) list('Follow-ups not filed: already fixed', fu.fixed.map((f) => `from #${f.pr}: ${f.title}: ${f.why}`))
  // #481: each open Apply ticket, from any night, a step of its own for the session that holds the context.
  const at = s.applyTickets
  list('Open Apply tickets, oldest first: apply each, then close it', [
    ...(at.unread ? [`the open Apply tickets were not read: ${at.unread}; none is listed`] : []),
    ...at.open.map((t) => `#${t.number}: ${t.title}: apply it to #${t.target}, as the answer confirmed at ${t.confirm || 'no Confirm URL on its Raised-by line'} says (${t.url})`),
  ])
  // Last, so its line is the comment's last window line, the one the next pass reads (#514).
  L.push('', '### Follow-ups window', '', fu.window.line)
  return L.join('\n').replace(/`/g, "'")
}
// The discovery clock, masked (#1082 Q10): a pass that kept the checkpoint compares its comment with the
// latest earlier one this way, so a re-run that only read the clock again posts nothing.
const maskClock = (t) => String(t || '').replace(/\bdiscovery started [^;\n]*/g, 'discovery started <masked>')
// What the follow-ups pass posts, by #969's rule with Q10's: a pass that advanced the checkpoint
// always posts, as a delta when an earlier one is there; one that kept it posts nothing when its text
// and the latest earlier one are the same with the clock masked.
const followupsPost = (text, earlier, advanced) => {
  if (earlier && !advanced) {
    const mask = (c) => ({ ...c, body: maskClock(c.body) })
    const masked = handoverPost(maskClock(text), { whole: mask(earlier.whole), latest: mask(earlier.latest) })
    if (masked.mode === 'identical') return { ...masked, note: `this follow-ups comment differs from the latest earlier one, ${earlier.latest.url}, only in the discovery clock, and the checkpoint was kept, so nothing was posted` }
  }
  const post = handoverPost(text, earlier)
  return post.mode === 'identical' ? { mode: 'whole', body: text, extends: '', url: '', note: 'the checkpoint advanced, so the follow-ups comment was posted whole although it reads as the latest earlier one' } : post
}

// ---------------------------------------------------------------- the after pass, judged here (#635)
// The landing gate (Q23): the tip is the merged landing pull request's head, and the head the morning
// verified, when verify.json recorded one, must be that head; a fresh origin/main must contain it.
// "" when it holds; otherwise the refusal, and nothing is closed, applied or removed.
const judgeLanding = (a, date) => {
  const pr = a.pr || {}
  if (!(pr.number > 0) || String(pr.state).toUpperCase() !== 'MERGED') return `no pull request from overnight/${date} has merged (${pr.number > 0 ? `#${pr.number} is ${pr.state || 'in no state'}` : 'none was found'}): land it first; nothing was closed, applied or removed`
  if (!FULL.test(a.tip || '') || a.tip !== pr.headRefOid) return `the tip ${JSON.stringify(a.tip)} is not ${pr.headRefOid || 'the head'}, the head the merged pull request #${pr.number} names; nothing was closed, applied or removed`
  if (a.verifiedHead && !FULL.test(a.verifiedHead)) return `the morning's verify.json names the head ${JSON.stringify(a.verifiedHead)}, not a full sha, so the landed head ${a.tip} cannot be matched to it; nothing was closed, applied or removed`
  if (a.verifiedHead && a.verifiedHead !== a.tip) return `pull request #${pr.number} landed ${a.tip}, but the morning verified ${a.verifiedHead}: the landed head is not the one the morning verified, so nothing was closed, applied or removed; judge the commits between them by hand`
  if (!a.contained) return `origin/main (${a.originMain}) does not contain the integration tip ${a.tip}: land the pull request first; nothing was closed, applied or removed`
  return ''
}
// Containment proves the landing, not the review (Q23): Apply runs only over a landed head a merge
// record names and CI cleared. "" when they do; otherwise why Apply did not run.
const judgeEvidence = (a) => {
  const r = a.record || {}
  if (r.head === a.tip && r.verdict === 'hold') return `the review record of ${a.tip}, the landed head, says hold: ${r.url}; Apply did not run`
  if (!(r.head === a.tip && r.verdict === 'merge' && r.url)) return `no review record names ${a.tip}, the landed head (${r.reader || 'the reader said nothing'}); containment proves the landing, not the review, so Apply did not run`
  if (a.ci !== 'green') return `CI is ${a.ci} on ${a.tip}, the landed head (${a.ciUrl || 'no run URL'}); Apply did not run`
  return ''
}
// Whether each question is settled (Q28 to Q30): answered no; applied, its effect reported in place;
// or held by a ticket that owns what is left, named. A commit answer is applied only once its commit
// is on origin/main, and its own ticket never holds it, whatever an applier says. Everything else is
// unsettled, each with its owner or its next step, so nothing left is unnamed.
const settleOf = (date, ap) => {
  const branch = paths(date).morningBranch
  const settled = []
  const unsettled = []
  const { apply } = ap
  for (const q of Object.keys(apply.answers).map(Number).sort((x, y) => x - y)) {
    const a = apply.answers[q]
    if (apply.no.includes(q)) { settled.push(`Q${q}: answered no (${a.answer})`); continue }
    if (apply.open.includes(q)) { unsettled.push(`Q${q}: ${a.confirmed ? 'answered open' : 'not confirmed by any Confirm comment'}; Adam's to answer`); continue }
    const c = ap.byQ.get(q)
    if (!c) { unsettled.push(`Q${q}: not applied: ${ap.skipped || 'not classified'}; relaunch the after pass`); continue }
    if (ap.refusedQs.has(q)) { unsettled.push(`Q${q}: refused (see Refusals); fix it and relaunch the after pass`); continue }
    if (c.kind === 'no-repo-change' && !c.rewrite) { settled.push(`Q${q}: held by #${c.issue}, its own ticket, whose implementation applies it`); continue }
    const r = c.result
    if (!r) { unsettled.push(`Q${q}: its applier ${c.unit || '(none)'} returned nothing; relaunch the after pass`); continue }
    if (r.refused || r.unreachable) { unsettled.push(`Q${q}: its applier ${c.unit} ${r.refused ? 'refused' : 'could not reach GitHub'}; relaunch the after pass`); continue }
    const v = (r.verified || []).filter((e) => e && e.q === q)
    // A no-repo-change answer on a rewritten ticket is held by that ticket once its rewrite is in
    // place (#1157): the applier made the rewrite, or found it in place and listed the answer in
    // verified. Until then it is unsettled, never read as an applier that reported nothing.
    if (c.kind === 'no-repo-change') {
      // A verified entry counts only when it names this ticket as holding the answer, as the applier
      // prompt asks: one naming no holder, or another, is not this ticket's rewrite found in place.
      const made = (r.rewrites || []).find((w) => w && w.issue === c.issue)
      const found = v.find((e) => e.held === c.issue)
      if (made || found) settled.push(`Q${q}: held by #${c.issue}, its own ticket, whose implementation applies it; its rewrite is in place (${made ? made.comment : found.effect})`)
      else unsettled.push(`Q${q}: needs nothing once #${c.issue}'s rewrite is in place, which its applier ${c.unit} does not report: rewrite #${c.issue} and relaunch the after pass`)
      continue
    }
    if (c.kind === 'integrator-edit') {
      const landed = v.find((e) => FULL.test(e.effect || '') && e.onMain === true)
      const made = v.find((e) => FULL.test(e.effect || ''))
      if (landed) settled.push(`Q${q}: applied: commit ${landed.effect} on origin/main`)
      else unsettled.push(`Q${q}: ${made ? `its commit ${made.effect} is on ${branch}` : `its commit is not made, and belongs on ${branch}`}, not yet on origin/main: open that branch's pull request, land it, then relaunch the after pass`)
      continue
    }
    const held = v.find((e) => Number.isInteger(e.held) && e.held > 0)
    if (!v.length) unsettled.push(`Q${q}: its applier reports no effect in place; relaunch the after pass`)
    else if (['workstream-ticket', 'follow-up'].includes(c.kind) && !held) unsettled.push(`Q${q}: no filed ticket holds it; relaunch the after pass`)
    else settled.push(held ? `Q${q}: held by #${held.held} (${held.effect})` : `Q${q}: applied: ${v.map((e) => e.effect).join(', ')}`)
  }
  for (const q of ap.unread) unsettled.push(`Q${q}: named by a Confirm comment, yielded by no "## Questions:" comment; fix the comment or the Confirm and relaunch`)
  return { settled, unsettled }
}
// The sweep's line of the Cleanup section (#943): its last line as it printed it, with its exit status
// in front when that is not 0. A sweep that exited non-zero is said here and in no refusal.
const sweepLine = (sw) => {
  if (!sw || sw.exit < 0) return 'sweep: not run'
  const last = sw.lastLine || 'no output'
  return sw.exit === 0 ? `sweep: ${last}` : `sweep: exited ${sw.exit}, failing nothing else: ${last}`
}
// The "## After <date>" comment (Q25): the landing and its evidence, the cleanup, what Apply did, each
// question settled or not, and the close decision. Like the morning's, it carries no backtick span.
const afterText = (s) => {
  const p = paths(s.date)
  const a = s.after
  const L = []
  const list = (title, items, none = 'none') => {
    L.push('', `### ${title}`, '')
    if (items.length) items.forEach((i) => L.push(`- ${i}`)); else L.push(none)
  }
  L.push(`## After ${s.date}`, '')
  L.push(`Overnight #${s.issue}; landed by pull request #${a.pr.number} at head ${a.tip}, merge commit ${a.pr.mergeCommit || 'not read'}; the head the morning verified: ${a.verifiedHead || 'none recorded (no verify.json)'}. origin/main, fetched fresh, is at ${a.originMain} and contains it. Review record of the landed head (${a.record.verdict}): ${a.record.url || 'none'}. CI on it: ${a.ci}${a.ciUrl ? ` (${a.ciUrl})` : ''}.`)
  L.push('', `Apply: ${s.apply.ran ? 'applied' : `not run${s.skipped ? `: ${s.skipped}` : ''}`}. ${s.close ? 'Close: every question is settled and this pass refused nothing, so the issue is closed after this comment.' : `Close: kept open, with ${s.unsettled.length} question(s) unsettled and ${s.refusals.length} refusal(s); relaunch the after pass after a later Confirm or landing.`}`)
  list('Refusals', s.refusals)
  list('Cleanup', [
    `closed: ${a.closed.length ? a.closed.map((n) => '#' + n).join(', ') : 'none'}`,
    `unassigned: ${a.unassigned.length ? a.unassigned.map((n) => '#' + n).join(', ') : 'none'}`,
    `removed: ${a.removed.length ? a.removed.join(', ') : 'none'}`,
    `kept: ${a.kept.length ? a.kept.join(', ') : 'none'}`,
    `pruned: ${a.pruned ? 'yes' : 'no'}`,
    sweepLine(a.sweep),
  ])
  list('Applied', s.apply.done, 'nothing')
  const mb = s.apply.morning
  list('Morning branch', mb.commits ? [`${p.morningBranch}: ${mb.commits} commit(s), ${mb.pushed ? 'pushed' : `not pushed (${mb.reason})`}. Its pull request is yours to open: gh pr create --base main --head ${p.morningBranch}`] : [], 'no commits')
  list('Settled', s.settled)
  list('Unsettled, which keeps the issue open', s.unsettled)
  return L.join('\n').replace(/`/g, "'")
}

// ---------------------------------------------------------------- a second hand-over (#969)
// See "A second hand-over on one night" in the header. The marks a delta carries, said once.
const DELTA = ' (delta)'
const UNCHANGED = ' (unchanged)'
const REMOVED = ' (removed)'
const OPENING = 'Opening'
// A hand-over as its delta reads it: the heading line, the opening (the lines between it and the first
// "### " line) and each "### " block by its title, each trimmed of the blank lines around it. A body
// GitHub serves with \r\n line ends reads as the one posted with \n.
const sectionsOf = (text) => {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const opening = []
  const sections = []
  for (const l of lines.slice(1)) {
    if (l.startsWith('### ')) sections.push({ title: l.slice(4), lines: [l] })
    else (sections.length ? sections[sections.length - 1].lines : opening).push(l)
  }
  const tidy = (ls) => ls.join('\n').trim()
  return { heading: lines[0], opening: tidy(opening), sections: sections.map((x) => ({ title: x.title, body: tidy(x.lines) })) }
}
const sameText = (a, b) => String(a || '').replace(/\r\n/g, '\n').trim() === String(b || '').replace(/\r\n/g, '\n').trim()
// What a pass posts, from the whole hand-over it wrote and the night's earlier ones (earlier: null when
// there is none to extend, else {whole, latest}, each {url, body}; latest is whole when no delta
// followed it): {mode, body, extends, url}. mode whole posts text as it is; delta posts body, which
// extends the whole comment; identical posts nothing, and url is the latest earlier hand-over it
// matches. A delta is always taken against the latest whole comment, and never against a delta.
const handoverPost = (text, earlier) => {
  const whole = { mode: 'whole', body: text, extends: '', url: '', note: '' }
  if (!earlier) return whole
  const identical = { mode: 'identical', body: '', extends: earlier.whole.url, url: earlier.latest.url, note: `this hand-over is identical to the latest earlier one, ${earlier.latest.url}, so nothing was posted` }
  // Before the titles are read: the same text needs no diff, so a title that cannot be diffed does not post it again (#1132).
  if (sameText(earlier.latest.body, text)) return identical
  const now = sectionsOf(text)
  const was = sectionsOf(earlier.whole.body)
  const titles = now.sections.map((x) => x.title)
  const before = new Map(was.sections.map((x) => [x.title, x.body]))
  // A title that repeats, or one a delta's own marks would misread, cannot be diffed by title.
  const marked = (t) => t === OPENING || t.endsWith(UNCHANGED) || t.endsWith(REMOVED)
  if (new Set(titles).size !== titles.length || before.size !== was.sections.length || titles.some(marked) || [...before.keys()].some(marked)) return { ...whole, note: `a section title repeats or reads as a delta's mark in this hand-over or in ${earlier.whole.url}, so it was posted whole` }
  const L = [`${now.heading}${DELTA}`, '', `Extends ${earlier.whole.url}: each section that changed since it is given whole below; each other is named unchanged, as it reads there, or removed.`]
  let changed = 0
  if (now.opening === was.opening) L.push('', `### ${OPENING}${UNCHANGED}`)
  else { changed++; L.push('', `### ${OPENING}`, '', now.opening) }
  for (const x of now.sections) {
    if (before.get(x.title) === x.body) L.push('', `### ${x.title}${UNCHANGED}`)
    else { changed++; L.push('', x.body) }
  }
  for (const t of before.keys()) if (!titles.includes(t)) { changed++; L.push('', `### ${t}${REMOVED}`) }
  const body = L.join('\n')
  const latestIsWhole = earlier.latest.url === earlier.whole.url
  if (latestIsWhole ? !changed : sameText(earlier.latest.body, body)) return identical
  return { mode: 'delta', body, extends: earlier.whole.url, url: '', note: '' }
}
// The earlier hand-overs' packing budget: both in one reader, whatever their size, as #969 read them. A
// whole hand-over has run to 46 KB (#799), so BATCH_BYTES would split the two into two readers, a second
// agent on a morning pass whose budget is four besides this reader.
const HANDOVER_READ_BYTES = Infinity
// The night's earlier hand-overs, found in the pass's index of the comments (index: null when it was not
// read): Adam's comments whose first line is heading exactly, or heading with " (delta)" (CODING_STANDARDS.md
// -> "An authorisation is read from its author"). The latest whole one, and the latest delta when one
// follows it, are read by one reader through the verified read, held to the index as Apply's readers'
// bodies are. Returns {earlier, failed, note}: failed names each comment the read could not hold.
const earlierHandovers = async (issue, index, heading, phase = 'Hand-over') => {
  if (!index) return { earlier: null, failed: 'the index of the comments was not read', note: '' }
  const firstLine = (c) => String((c && c.head) || '').replace(/\r\n/g, '\n').split('\n')[0]
  const at = []
  index.forEach((c, i) => { if (c && c.author === ADAM && (firstLine(c) === heading || firstLine(c) === heading + DELTA)) at.push(i) })
  if (!at.length) return { earlier: null, failed: '', note: '' }
  const wholes = at.filter((i) => firstLine(index[i]) === heading)
  if (!wholes.length) return { earlier: null, failed: '', note: `the night's earlier hand-overs, ${at.map((i) => index[i].url).join(', ')}, are deltas with no whole comment before them, so this one was posted whole` }
  const w = wholes[wholes.length - 1]
  const last = at[at.length - 1]
  const read = last === w ? [w] : [w, last]
  const posOf = new Map(read.map((i) => [index[i].url, i]))
  const vr = await verifiedRead({
    entries: read.map((i) => entryOf(index[i])),
    ask: (keys, _read, missed) => batchPrompt(issue, keys.map((k) => posOf.get(k)), 'for the hand-over (#969). You read; the script compares this pass\'s hand-over with them.', missed),
    schema: COMMENTS_BATCH, budget: HANDOVER_READ_BYTES, label: 'handover-read', phase,
  })
  if (vr.unread.length) return { earlier: null, failed: vr.unread.map((u) => `${u.key}: ${u.fault}`).join('; '), note: '' }
  const bodies = read.map((i) => ({ url: index[i].url, body: vr.texts[index[i].url].text }))
  return { earlier: { whole: bodies[0], latest: bodies[bodies.length - 1] }, failed: '', note: '' }
}
// The earlier hand-overs read, for either pass: before the pass judges its close and writes its text, so
// a read that failed is a refusal like any other, which keeps an After pass's issue open and is named in
// the hand-over (docs/agents/landing-work.md, the after pass).
const readHandovers = async (issue, index, heading, refusals, phase = 'Hand-over') => {
  const prior = await earlierHandovers(issue, index, heading, phase)
  if (prior.failed) refusals.push(`the earlier hand-over was not read as the index shows it (${prior.failed}), so this one was posted whole`)
  return prior
}
// The post decided: a read that failed posts the hand-over whole.
const decideHandover = (text, prior) => {
  const post = handoverPost(text, prior.earlier)
  const note = post.note || prior.note || (prior.failed ? 'the earlier hand-over was not read, so this one was posted whole' : '')
  if (note) log(`hand-over: ${note}`)
  return { ...post, note }
}

// ---------------------------------------------------------------- Apply, for the after pass
// The phase files a pass may reuse, by name and inputs; done says whether a result is a finished phase.
const reuser = (phaseFiles) => {
  const files = new Map((phaseFiles || []).map((f) => [f.name, f]))
  const reused = []
  const reuse = (name, inputs, done = () => true) => {
    const f = files.get(name)
    if (f && f.inputs === inputs && f.result && done(f.result)) { reused.push(name); return f.result }
    return null
  }
  return { reuse, reused }
}
// The comments index (#319), read by the pass that needs it: the after pass's Apply, and the morning's and
// the follow-ups pass's hand-over reads (#969, #1082 Q5). A read that failed is named, with what it
// leaves undone (consequence), and the index is null, never read as an issue with no comments
// (CODING_STANDARDS.md -> "A check fails closed").
const readIndex = async (issue, phase, consequence) => {
  const cr = await run(commentsPrompt(issue), { label: 'comments', phase, schema: COMMENTS_INDEX })
  let refusal = !cr ? `the comments reader returned nothing: no comment of #${issue} was read, so ${consequence}`
    : cr.error ? `the comments reader could not read the comments of #${issue}: ${cr.error}; ${consequence}`
      : cr.issue.number !== issue ? `the comments reader read the comments of #${cr.issue.number}, not #${issue}; ${consequence}`
        : ''
  // An entry whose bytes or tail no jq prints is named by the verified read that would read it (#1098).
  return { index: refusal ? null : cr.issue.comments || [], refusal }
}
// Apply (#78 -> "Apply"), run by the after pass behind the landing's evidence (#635), and by no other
// pass since #1082 Q14. gate is "" when the head is cleared, else why it is not. It reuses the
// classification by its inputs and no applier's phase file, and classifies nothing without a Confirm
// comment. byQ maps each classified question to its kind, ticket and applier's result, for the settled
// rule.
const applyAnswers = async ({ date, issue, gate, refusals, reuse }) => {
  const P = paths(date)
  // The comments, read here by the phase that uses them (#319). A read that failed is named and nothing
  // is sorted or applied.
  const ix = await readIndex(issue, 'Apply', 'nothing was sorted or applied; relaunch to apply')
  let commentsRefusal = ix.refusal
  // The index, kept for the hand-over, which finds the night's earlier hand-overs in it (#969).
  const index = ix.index
  // Every comment picked is read through the verified read (#1694), held to the index the jq printed: a
  // reader is a model, and it has returned a comment with a character or a line changed (2026-11-02:
  // "**Q46.** Source:" came back as "Source:", then as "From", on two runs; #724). A comment the read could
  // not hold is named, and nothing is sorted from a partial read.
  let comments = []
  if (!commentsRefusal) {
    const at = pickedOf(index)
    const posOf = new Map(at.map((i) => [index[i].url, i]))
    const vr = await verifiedRead({
      entries: at.map((i) => entryOf(index[i])),
      ask: (keys, _read, missed) => batchPrompt(issue, keys.map((k) => posOf.get(k)), undefined, missed),
      schema: COMMENTS_BATCH, budget: BATCH_BYTES, label: 'comments-batch', phase: 'Apply',
    })
    if (vr.unread.length) commentsRefusal = `the comments of #${issue} were not all read as the index shows them: ${vr.unread.map((u) => `${u.key}: ${u.fault}`).join('; ')}; nothing was sorted or applied; relaunch to apply`
    else comments = at.map((i) => ({ author: index[i].author, createdAt: index[i].createdAt, url: index[i].url, body: vr.texts[index[i].url].text }))
  }
  if (commentsRefusal) refusals.push(commentsRefusal)
  const read = readQuestions(comments)
  refusals.push(...read.refusals)
  const conf = readConfirmations(comments)
  const dry = conf.confirms.length === 0
  // A question a Confirm comment names or overrides that no questions comment yielded is a read that
  // missed something: nothing is applied over it, and the After comment says which.
  const unread = unreadOf(read.questions, conf)
  if (unread.length) refusals.push(`the Confirm comments name ${unread.map((q) => 'Q' + q).join(', ')}, which no "## Questions:" comment yielded; nothing is applied until every confirmed question is read`)
  const apply = { ran: false, dry, done: [], open: [], no: [], answers: {}, morning: { commits: 0, pushed: false, reason: '' } }
  const byQ = new Map()
  const refusedQs = new Set()
  let skipped = ''
  // Only what a Confirm comment confirms is classified and applied (#78 grill Q1); without one nothing is.
  const sorted = sortAnswers(read.questions, conf, dry)
  Object.assign(apply, { answers: sorted.answers, open: sorted.open, no: sorted.no })
  const toClassify = sorted.toClassify
  if (commentsRefusal) {
    skipped = 'the comments were not read'
    log('Apply skipped: the comments were not read')
  } else if (gate) {
    // Nothing is applied over a landed head no record or CI clears (#635 Q23).
    skipped = gate
    log(`Apply skipped: ${gate}`)
  } else if (unread.length) {
    skipped = 'a confirmed question was not read'
    log('Apply skipped: a confirmed question was not read')
  } else if (dry) {
    skipped = 'no Confirm comment confirms any question'
    log('Apply skipped: no Confirm comment')
  } else if (toClassify.length) {
    apply.ran = true
    // The key keeps the shape it had when a dry classification shared the phase file (#1082 Q14), so a
    // classification an earlier pass wrote is still found by its inputs.
    const classifyKey = key({ questions: toClassify, dry: false })
    const cls = reuse('classify', classifyKey) || await run(classifyPrompt(date, issue, toClassify, classifyKey), { label: 'classify', phase: 'Apply', schema: CLASSIFY })
    // A classifier that returned nothing is named, never read as one that classified nothing
    // (CODING_STANDARDS.md -> "A check fails closed"; #277), and no question is applied.
    if (!cls) { refusals.push(`the Classify agent returned nothing: ${toClassify.map((q) => 'Q' + q.q).join(', ')} ${toClassify.length === 1 ? 'was' : 'were'} not classified, so none is applied`); skipped = 'the Classify agent returned nothing' }
    const kinds = new Map(cls ? cls.questions.map((c) => [c.q, c]) : [])
    const rewrite = new Set(cls ? cls.rewrites.map((r) => r.issue) : [])
    const byTicket = []
    for (const q of cls ? toClassify : []) {
      const c = kinds.get(q.q)
      if (!c || !KINDS.includes(c.kind)) { refusals.push(`the classifier returned no kind for Q${q.q}; it is not applied`); refusedQs.add(q.q); continue }
      let t = byTicket.find((x) => x.issue === q.issue)
      if (!t) { t = { issue: q.issue, task: q.task, title: q.title, rewrite: rewrite.has(q.issue), questions: [], followUps: [], edits: [], edges: [] }; byTicket.push(t) }
      const plan = planOf(date, issue, q, c)
      refusals.push(...plan.refusals)
      if (plan.refusals.length) refusedQs.add(q.q)
      t.followUps.push(...plan.followUps)
      t.edits.push(...plan.edits)
      t.edges.push(...plan.edges)
      t.questions.push({ ...q, kind: c.kind, summary: c.summary })
      byQ.set(q.q, { kind: c.kind, issue: q.issue, rewrite: t.rewrite, unit: '', result: null })
    }
    const units = unitsFor(byTicket)
    const runUnit = (u) => {
      const k = key({ unit: u, date, issue, after: true })
      return run(applyPrompt(date, issue, u, k), { label: `apply:${u.kind}:${u.key}`, phase: 'Apply', schema: APPLIED_AFTER })
    }
    // Chained appliers, those that commit or write a ticket body another may write, run one at a
    // time; tracker-only appliers run beside them, bounded by the slots (#78 -> "Apply"; #320).
    const runChain = async () => {
      const out = []
      for (const u of units.chain) out.push(await runUnit(u))
      return out
    }
    const got = await parallel([runChain, ...units.tracker.map((u) => () => runUnit(u))])
    const all = [...units.chain, ...units.tracker]
    const results = [...(got[0] || units.chain.map(() => null)), ...got.slice(1)]
    all.forEach((u, i) => { for (const t of u.tickets) for (const q of t.questions) if (byQ.has(q.q)) Object.assign(byQ.get(q.q), { unit: u.key, result: results[i] || null }) })
    for (const r of results.filter(Boolean)) {
      for (const c of r.commits) apply.done.push(`commit ${c.sha} on ${P.morningBranch}: ${c.subject} (${c.questions.map((q) => 'Q' + q).join(', ')})`)
      for (const i of r.issues) apply.done.push(`filed #${i.number} ${i.title} (${i.questions.map((q) => 'Q' + q).join(', ')}): ${i.url}`)
      for (const c of r.candidates) apply.done.push(`ADR candidate (${c.questions.map((q) => 'Q' + q).join(', ')}): ${c.url}`)
      for (const w of r.rewrites) apply.done.push(`rewrote #${w.issue}; the diff is at ${w.comment}`)
      for (const e of r.edits) apply.done.push(`edited #${e.issue}: removed ${e.removed.length} box(es); the diff is at ${e.comment} (${e.questions.map((q) => 'Q' + q).join(', ')})`)
      for (const e of r.edges) apply.done.push(`blocked #${e.issue} by ${e.blockedBy.map((n) => '#' + n).join(', ')} (${e.questions.map((q) => 'Q' + q).join(', ')})`)
      for (const s of r.skipped) apply.done.push(`skipped Q${s.q}: ${s.why}`)
      if (r.refused) refusals.push(`applier ${r.unit} refused: ${r.refused}`)
      if (r.unreachable) refusals.push(`applier ${r.unit}: GitHub could not be reached; relaunch to finish it`)
      if (r.commits.length) { apply.morning.commits += r.commits.length; apply.morning.pushed = r.pushed.ok; apply.morning.reason = r.pushed.reason }
    }
    // An applier that returned nothing is named, since the settled rule reads it.
    all.forEach((u, i) => { if (!results[i]) refusals.push(`applier ${u.key} returned nothing; relaunch the after pass to finish it`) })
    // An answer needing nothing is named with its reason, never dropped from the After comment (#320).
    for (const t of byTicket) for (const q of t.questions) if (q.kind === 'no-repo-change') apply.done.push(`skipped Q${q.q} (#${t.issue}): needs nothing: ${q.summary}`)
  }
  return { apply, unread, byQ, refusedQs, skipped, index }
}

// ---------------------------------------------------------------- run: the draft check (#302)
const DRAFTED = {
  type: 'object',
  properties: {
    listing: LISTED,
    issue: { type: 'object', properties: { number: { type: 'integer' }, title: { type: 'string' }, url: { type: 'string' }, state: { type: 'string' }, comments: { type: 'array', items: COMMENT } }, required: ['number', 'title', 'url', 'state', 'comments'] },
    draft: { type: 'string' }, error: { type: 'string' },
  },
  required: ['listing', 'issue', 'draft', 'error'],
}
// Its agent writes nothing anywhere, so it carries these rules rather than the house rules, which
// let an agent write under the run log.
const draftPrompt = () => `Draft check: read the Overnight issue's comments and a draft Confirm comment, and return both verbatim (#302). You read; the script sorts.

Rules (a draft check; you write nothing anywhere):
- Write no file, anywhere, and post, edit, file or close nothing on GitHub: use only \`gh issue view\` and \`gh issue list\`, each with \`cd ${REPO} &&\` in front so it resolves this repository.
- Never commit, checkout, switch, stash, reset or build in ${REPO}, and make no worktree.
- Never quote a secret, token, cookie, code or state value in anything you return but the two texts below, verbatim.

${LOOKUP('')}
2. The issue: \`cd ${REPO} && gh issue view <number> --json number,title,url,state,comments\`. issue carries its number, title, url and state, and comments as {author: the login, createdAt, url, body}, every one, in order, each body verbatim.
3. The draft: open ${A.confirmFile} with the Read tool. draft is its whole text, byte for byte, without the Read tool's line numbers. If it cannot be read, draft is "" and error says why.
Return listing, issue, draft and error ("" when nothing stopped you).`

const checkText = (r) => {
  const L = [`## Draft Confirm, Overnight ${r.date} (#${r.issue})`, '']
  L.push(`The first sentence covers ${r.covered} of ${r.total} questions.`)
  L.push(`${r.overrides} Q<n>: line(s) override; ${r.byOwnLines} confirmed by their own Q<n>: lines alone, named by no first sentence.`)
  L.push(`${r.confirmed} confirmed of ${r.total}: ${r.applied} applied, ${r.no.length} answered no, ${r.open.length} left open.`)
  if (r.notConfirm) L.push('The draft does not begin with "Confirm", so the apply step would read it as no Confirm comment at all.')
  L.push(...draftLists(r))
  L.push('', r.ok ? `check: pass: ${r.confirmed} of ${r.total} confirmed, every question number in the draft found` : `check: fail: ${r.unknown.map((q) => 'Q' + q).join(', ')} named by the draft, yielded by no questions comment`)
  return L.join('\n')
}

if (CHECK) {
  phase('Check')
  const d = await run(draftPrompt(), { label: 'draft-read', phase: 'Check', schema: DRAFTED })
  const dl = judgeLookup(d && d.listing)
  if (dl.refused) return { mode: 'check', halted: dl.refused, agents: agentsRun }
  if (d.issue.number !== dl.issue) return { mode: 'check', halted: `the read agent read #${d.issue.number}, not the run's #${dl.issue}; nothing was sorted`, agents: agentsRun }
  if (d.error || !d.draft.trim()) return { mode: 'check', halted: `the draft ${A.confirmFile} was not read${d.error ? `: ${d.error}` : ': it came back empty'}; nothing was sorted`, agents: agentsRun }
  // The draft, as the one Confirm comment Adam would post, read and sorted by Apply's own code.
  const sorted = draftCheck(d.issue.comments || [], d.draft, A.confirmFile)
  if (sorted.halted) return { mode: 'check', halted: `#${dl.issue} ${sorted.halted}`, agents: agentsRun }
  const r = { mode: 'check', date: dl.date, issue: dl.issue, ...sorted }
  r.ok = r.unknown.length === 0
  r.text = checkText(r)
  log(r.text)
  return { ...r, agents: agentsRun }
}

// ---------------------------------------------------------------- run: after
if (AFTER) {
  phase('After')
  // Cleanup first (#635 Q27): the lookup, the landing gate and the cleanup are the first agent's.
  const a = await run(afterPrompt(), { label: 'after', phase: 'After', schema: AFTERED })
  const acted = (x) => (x && (x.closed.length || x.unassigned.length || x.removed.length) ? `; the agent acted anyway (closed ${x.closed.length}, unassigned ${x.unassigned.length}, removed ${x.removed.length}), which its prompt forbids` : '')
  const look = judgeLookup(a && a.listing, true)
  if (look.refused) return { mode: 'after', halted: look.refused + acted(a), agents: agentsRun }
  if (a.issue.number !== look.issue) return { mode: 'after', halted: `the after agent read #${a.issue.number}, not the run's #${look.issue}; nothing was applied${acted(a)}`, agents: agentsRun }
  const landing = judgeLanding(a, look.date)
  if (landing) return { mode: 'after', date: look.date, issue: look.issue, refused: landing + acted(a), closed: [], unassigned: [], removed: [], kept: a.kept, agents: agentsRun }
  log(`after: closed ${a.closed.length}, unassigned ${a.unassigned.length}, removed ${a.removed.length}, kept ${a.kept.length}`)
  const refusals = []
  if (blankField(a.reason)) refusals.push(`the cleanup reported a failure: ${a.reason}`)
  const evidence = judgeEvidence(a)
  if (evidence) refusals.push(evidence)
  // Apply, as the morning pass runs it, over every confirmed question (Q22, Q24).
  phase('Apply')
  const { reuse, reused } = reuser(a.phaseFiles)
  const ap = await applyAnswers({ date: look.date, issue: look.issue, gate: evidence ? 'the landed head\'s review record or CI does not clear it (see Refusals)' : '', refusals, reuse })
  const { settled, unsettled } = settleOf(look.date, ap)
  // Then the hand-over and the close (Q25 to Q27).
  phase('Hand-over')
  const prior = await readHandovers(look.issue, ap.index, `## After ${look.date}`, refusals)
  const close = refusals.length === 0 && unsettled.length === 0
  const text = afterText({ date: look.date, issue: look.issue, after: a, apply: ap.apply, skipped: ap.skipped, refusals, settled, unsettled, close })
  log(text)
  // An identical After comment is not posted (#969): its agent runs only to post, or to close.
  const post = decideHandover(text, prior)
  const same = post.mode === 'identical'
  const skip = same && !close
  const h = skip ? null : await run(afterHandoverPrompt(look.date, look.issue, post.body, close, same ? post.url : ''), { label: 'after-handover', phase: 'Hand-over', schema: AFTER_HANDED })
  if (skip) log(`after: no After agent ran: ${post.note}, and the issue stays open`)
  else if (!h) refusals.push(`the After agent returned nothing: the After comment may not be posted, and #${look.issue} was not closed; relaunch the after pass`)
  else {
    if (h.reason) refusals.push(`the After comment was not posted or #${look.issue} not closed: ${h.reason}`)
    if (h.closed && !close) refusals.push(`the After agent closed #${look.issue} though it was told not to, which its prompt forbids: reopen it, since the comment lists what is unsettled`)
    if (close && !h.closed && !h.reason) refusals.push(`the After agent did not close #${look.issue} though every question is settled; relaunch the after pass`)
  }
  return {
    mode: 'after', date: look.date, issue: look.issue, refused: '', runLog: paths(look.date).mdir,
    tip: a.tip, verifiedHead: a.verifiedHead, originMain: a.originMain, pr: a.pr, record: a.record, ci: a.ci,
    closed: a.closed, unassigned: a.unassigned, removed: a.removed, kept: a.kept, pruned: a.pruned, sweep: a.sweep,
    refusals, apply: ap.apply, settled, unsettled, close, issueClosed: !!(h && h.closed),
    handover: { url: same ? post.url : h ? h.url : '', posted: !same && !!(h && h.posted), mode: post.mode, extends: post.extends, posts: post.body, note: post.note, text },
    agents: agentsRun, reused,
  }
}

// ---------------------------------------------------------------- run: the follow-ups pass (#1082)
// The Follow-ups phase as it ran in the morning before #1082, with the same window, checkpoint, batches
// and filer, then the follow-ups comment. Its first agent is the window courier, whose reader's first step
// is the lookup (Q9, #1714): a date with no Overnight issue is refused there, and no other agent runs.
if (FOLLOWUPS_PASS) {
  phase('Follow-ups')
  const wr = await courierRead({
    command: WINDOW_COMMAND, subject: { step: 'window', date: A.date || '', issue: A.issue || 0 },
    lists: [['listing', 'listingCount'], ['unread', 'unreadCount']], reader: 'follow-ups window reader, tools/follow_ups_reader.py,',
    label: 'followups-window', phase: 'Follow-ups',
  })
  if (!wr.record) return { mode: 'followups', halted: `${wr.halted}; no Overnight issue was looked up; nothing was read, filed or posted; relaunch the follow-ups pass`, agents: agentsRun }
  const w = wr.record
  // A lookup gh could not answer is refused by the reader's name before the lookup is judged (#1661):
  // judgeLookup reads an absent listing as an empty one, and would blame a missing Overnight issue. A
  // listing it did read, empty or not, is the lookup's to judge, here as well as in the reader.
  if (w.lookupError) return { mode: 'followups', halted: `the follow-ups window reader, tools/follow_ups_reader.py (followups-window), could not look the Overnight issue up: ${w.lookupError}; nothing was read, filed or posted; run \`${WINDOW_COMMAND}\` yourself, then relaunch the follow-ups pass`, agents: agentsRun }
  const look = judgeLookup(w.listing, false, true)
  if (look.refused) return { mode: 'followups', halted: look.refused, agents: agentsRun }
  if (w.refused) return { mode: 'followups', halted: `the follow-ups window reader refused the lookup: ${w.refused}; nothing was read, filed or posted`, agents: agentsRun }
  const DATE = look.date
  const ISSUE = look.issue
  const P = paths(DATE)
  const refusals = []
  log(`follow-ups ${DATE} (#${ISSUE}): run log ${P.mdir}`)
  const followUps = { filed: [], already: [], fixed: [], refused: [], forHuman: [] }
  // The window first (#514), as the reader judged it on disk (#1714): the discovery start, then the
  // checkpoint. A read that cannot tell no checkpoint from one it did not read (#1649) is refused: the
  // pass reads nothing, rather than backfill, and the checkpoint is kept.
  // A held record that carries a field of the window as no string is refused as a failed read, never read
  // as no checkpoint: an absent since would otherwise backfill, an absent failed pass a failed read (#1649).
  const shapeless = ['since', 'source', 'startedAt', 'failed'].filter((k) => typeof w[k] !== 'string')
  const failed = shapeless.length ? `the follow-ups window reader's record carries no ${shapeless.join(', ')}, so the window was not read`
    : w.failed ? `the follow-ups window reader found the read failed: ${w.failed}`
      : w.since && !isUtc(w.since) ? `the follow-ups window reader recorded the checkpoint ${JSON.stringify(w.since)}, which is not a UTC timestamp` : ''
  const win = { since: failed ? '' : w.since, source: failed ? '' : w.source, startedAt: isUtc(w.startedAt) ? w.startedAt : '', unread: failed ? [] : [...w.unread, ...(isUtc(w.startedAt) || w.unread.some((u) => /discovery/.test(u)) ? [] : [`the discovery start ${JSON.stringify(w.startedAt)} is not a UTC timestamp`])], failed }
  const unprocessed = [...win.unread]
  let windowCounts = null
  if (win.failed) {
    refusals.push(`${win.failed}; the checkpoint was not read, so no pull request was read and none was filed; relaunch the follow-ups pass`)
    unprocessed.push(win.failed)
  }
  const fr = win.failed ? null : await run(followupsPrompt(DATE, win.since), { label: 'followups', phase: 'Follow-ups', schema: FOLLOWUPS })
  // What the follow-ups reader returned is usable when it carries the sizes of what it read (#1649); one
  // that returned a pointer to its file in error, or no sizes, is refused, and nothing is filed.
  const sized = !!fr && !fr.error && Array.isArray(fr.sizes) && !!fr.listing && !!fr.commentPrs
  // The open Apply tickets (#481): a reader that failed leaves them unread, which the comment says, never
  // "none" (CODING_STANDARDS.md -> "A check fails closed"). This pass files no Apply ticket (Q15).
  const applyTickets = {
    unread: win.failed ? 'the follow-ups agent did not run, since the window was not read' : !fr ? 'the follow-ups agent returned nothing' : fr.error ? `the follow-ups agent could not read them: ${fr.error}` : !sized ? 'the follow-ups agent returned no usable result' : '',
    open: openApplyTickets(sized ? fr.applyTickets : [], []),
  }
  const named = (fs) => fs.map((f) => `#${f.pr} ${JSON.stringify(f.title)}`).join(', ')
  const parts = sized ? readParts(fr.sizes) : []
  const got = sized ? await parallel(parts.map((pt, k) => () => run(followupsPartPrompt(DATE, k + 1, pt.numbers), { label: `followups-part:${k + 1}`, phase: 'Follow-ups', schema: FOLLOWUPS_PART }))) : []
  const read = judgeParts(parts, got)
  if (win.failed) {
    // Named above; nothing was read.
  } else if (!fr) {
    refusals.push('the follow-ups agent returned nothing: no review record\'s follow-ups were read, so none was filed')
    unprocessed.push('the follow-ups reader returned nothing')
  } else if (fr.error) {
    refusals.push(`the follow-ups agent could not read the pull requests: ${fr.error}; none was filed`)
    unprocessed.push(`the follow-ups reader: ${fr.error}`)
  } else if (!sized) {
    refusals.push('the follow-ups agent returned no usable result, no sizes of what it read: no review record\'s follow-ups were read, so none was filed')
    unprocessed.push('the follow-ups reader returned no sizes')
  } else if (read.refused.length) {
    // A part reader with no usable result leaves the read partial (#1649): nothing is filed from it.
    for (const r of read.refused) refusals.push(`${r}: the follow-ups read is partial, so none was filed; relaunch the follow-ups pass`)
    unprocessed.push(...read.refused)
  } else {
    const L = fr.listing
    if (!L.error && read.rows.length !== L.count) unprocessed.push(`the listing of pull requests into main held ${L.count} rows, and its parts returned ${read.rows.length}`)
    const found = judgeDiscovery({ listing: { rows: read.rows, limit: L.limit, error: L.error }, commentPrs: fr.commentPrs, prs: read.prs }, win.since)
    windowCounts = found.counts
    unprocessed.push(...read.unread, ...found.unread)
    const batches = recordBatches(found.fetch)
    const got = await parallel(batches.map((b, k) => () => run(recordsPrompt(DATE, k + 1, b.items), { label: `followups-batch:${k + 1}`, phase: 'Follow-ups', schema: RECORDS_READ })))
    const records = judgeRecords(batches, got)
    unprocessed.push(...records.unread)
    const { toFile, already } = followUpsToFile({ prs: records.prs, filed: records.filed, ownership: fr.ownership }, P.mdir)
    followUps.already.push(...already)
    // No rules, no owner: a follow-up is filed only with the owner its place derives (#479), so an
    // OWNERSHIP.md the reader could not return, or one with no block, files none (CODING_STANDARDS.md
    // -> "A check fails closed"), as .github/path-ownership.py refuses one.
    if (toFile.length && !ownershipRules(fr.ownership).length) {
      refusals.push(`the follow-ups agent returned no OWNERSHIP.md block, so no follow-up's owner could be derived and none was filed: ${named(toFile)}; relaunch to file them`)
      unprocessed.push(`not filed, with no OWNERSHIP.md block to derive an owner from: ${named(toFile)}`)
    } else if (toFile.length) {
      const fd = await run(fileFollowUpsPrompt(DATE, toFile), { label: 'followups-file', phase: 'Follow-ups', schema: FILED })
      if (!fd) {
        refusals.push(`the follow-ups filer returned nothing: ${named(toFile)} may be unfiled; relaunch to file them`)
        unprocessed.push(`the follow-ups filer returned nothing: ${named(toFile)} may be unfiled`)
      } else {
        followUps.filed.push(...fd.filed)
        followUps.already.push(...fd.skipped)
        // Already fixed by the pull request's description or an origin's later Answer (#1111): filed by
        // nobody, and accounted for, so it neither reads as lost nor holds the checkpoint.
        followUps.fixed.push(...fd.fixed)
        followUps.refused.push(...fd.refused)
        // Filed ready-for-human, each with why (#479): the comment lists them under a heading of their
        // own, and the return keeps the why the ticket's body carries.
        for (const f of fd.filed) {
          const sent = toFile.find((t) => t.pr === f.pr && sameFinding(t.title, f.title))
          if (sent && sent.label === 'ready-for-human') followUps.forHuman.push({ ...f, why: sent.why })
        }
        // A body tools/ticket_shape.py failed was filed by nobody (#479): named, so it is fixed and filed by hand.
        for (const r of fd.refused) refusals.push(`the follow-up #${r.pr} ${JSON.stringify(r.title)} failed tools/ticket_shape.py and was not filed: ${r.why}`)
        // A follow-up the filer accounts for in no list is named, never read as filed: the comment
        // would otherwise say "none" over a finding nobody filed (CODING_STANDARDS.md -> "A check fails closed").
        const told = [...fd.filed, ...fd.skipped, ...fd.fixed, ...fd.refused]
        const lost = toFile.filter((f) => !told.some((t) => t && t.pr === f.pr && sameFinding(t.title, f.title)))
        if (lost.length && !fd.unreachable && !fd.reason) refusals.push(`the follow-ups filer returned ${named(lost)} neither filed nor skipped; relaunch to file them`)
        if (fd.unreachable || fd.reason) refusals.push(`the follow-ups filer stopped: ${fd.reason || 'GitHub could not be reached'}; relaunch to file the rest`)
        // Filed, found already filed or found already fixed (#1111), or the checkpoint stays (Q12): a
        // refused or unaccounted row is none of these.
        if (fd.refused.length) unprocessed.push(`not filed, tools/ticket_shape.py failed them: ${named(fd.refused)}`)
        if (lost.length) unprocessed.push(`not filed${fd.unreachable || fd.reason ? ` (the filer stopped: ${fd.reason || 'GitHub could not be reached'})` : ', the filer accounted for none of them'}: ${named(lost)}`)
      }
    }
  }
  // The coverage boundary (Q9, Q12 of #599): advanced to the discovery start only when nothing above went
  // unread or unprocessed; otherwise kept, so the next pass reads the same span again.
  const complete = unprocessed.length === 0 && !!win.startedAt
  followUps.window = { since: win.since, source: win.source, startedAt: win.startedAt, complete, advanced: complete, boundary: complete ? win.startedAt : win.since, notRead: !!win.failed, counts: windowCounts, unprocessed }
  followUps.window.line = windowLineOf(followUps.window)
  if (!complete) refusals.push(`the follow-ups coverage is incomplete, so the checkpoint stays ${win.failed ? 'where the latest hand-over records it' : `at ${win.since || 'none'}`} and the next follow-ups pass reads the span again; the Follow-ups window line names what was not read or not processed`)
  // The follow-ups comment, by #969's rule with Q10's clock mask: the issue's comments indexed, and the
  // night's earlier follow-ups comments read, before the text is written, so a read that failed is named in it.
  const HEADING_FU = `## Follow-ups ${DATE}`
  const ix = await readIndex(ISSUE, 'Follow-ups', 'so the night\'s earlier follow-ups comments were not found and this one was posted whole')
  if (ix.refusal) refusals.push(ix.refusal)
  const prior = ix.refusal ? { earlier: null, failed: '', note: '' } : await readHandovers(ISSUE, ix.index, HEADING_FU, refusals, 'Follow-ups')
  const text = followupsText({ date: DATE, issue: ISSUE, refusals, followUps, applyTickets })
  log(text)
  const decided = followupsPost(text, prior.earlier, complete)
  const note = decided.note || prior.note || (prior.failed ? 'the earlier follow-ups comment was not read, so this one was posted whole' : '')
  if (note) log(`follow-ups comment: ${note}`)
  const posted = decided.mode === 'identical' ? null : await run(followupsPostPrompt(DATE, ISSUE, decided.body), { label: 'followups-post', phase: 'Follow-ups', schema: HANDED })
  if (decided.mode !== 'identical' && !posted) refusals.push('the follow-ups comment\'s poster returned nothing: the comment may not be posted; relaunch the follow-ups pass')
  if (posted && posted.reason) refusals.push(`the follow-ups comment was not posted: ${posted.reason}`)
  return {
    mode: 'followups', date: DATE, issue: ISSUE, runLog: P.mdir, refusals, followUps, applyTickets,
    comment: { url: decided.mode === 'identical' ? decided.url : posted ? posted.url : '', posted: !!(posted && posted.posted), mode: decided.mode, extends: decided.extends, posts: decided.body, note, text },
    agents: agentsRun,
  }
}

// ---------------------------------------------------------------- run: the morning
// Replay, Verify and the hand-over (#1082 Q4 to Q6): no Apply and no Follow-ups phase, also when Verify
// finds the landing already merged; the hand-over names the passes that do them.
phase('Replay')
const rep = await run(replayPrompt(), { label: 'replay', phase: 'Replay', schema: REPLAY })
if (rep) for (const f of ['pending', 'renamed', 'reason']) rep[f] = blankField(rep[f])
const look = judgeLookup(rep && rep.listing)
if (look.refused) {
  const breach = rep && replayedAny(rep.counts) ? '; the Replay agent applied lines despite the refusal, which its prompt forbids' : ''
  return { mode: 'morning', halted: look.refused + breach, agents: agentsRun }
}
if (rep.issue.number !== look.issue) return { mode: 'morning', halted: `the Replay agent read #${rep.issue.number}, not the run's #${look.issue}; nothing was verified or applied`, agents: agentsRun }
const DATE = look.date
const ISSUE = look.issue
const P = paths(DATE)
const SUBJECT = subjectFor(DATE)
// The phase files the morning reads back: Verify's, by its inputs (#1082 Q14: no applier's).
const { reused } = reuser(rep.phaseFiles)
const refusals = []
// A stop is a failed line, or a pending file left unrenamed (#895), so the refusal keys on those
// (replayStop), never on reason alone (#319): on 2026-10-22 a reason of "" with stoppedAt 0 was
// refused as "Replay stopped at line 0". A stop with no reason is still a stop (CODING_STANDARDS.md
// -> "A check fails closed").
if (replayStop(rep)) refusals.push(`Replay stopped at ${replayStop(rep)} of ${rep.pending || P.pending}: ${rep.reason || 'no reason given'}`)
refusals.push(...judgeCreates(rep))
log(`morning ${DATE} (#${ISSUE}): run log ${P.mdir}`)

phase('Verify')
const verifyKey = key({ date: DATE, issue: ISSUE, repo: REPO, wt: WTROOT })
const v = await run(verifyPrompt(DATE, ISSUE, verifyKey), { label: 'verify', phase: 'Verify', schema: VERIFY })
const verdict = judgeVerify(v, SUBJECT, ISSUE, P.intBranch)
// A merge is not a refusal (#661 Q27): only the reason the after pass's Apply would not run over it is.
if (verdict.merged) { if (verdict.evidence) refusals.push(verdict.evidence) } else if (!verdict.ok) refusals.push(verdict.stop)
// The description of a pull request an earlier morning opened, refreshed to this head (#300). Read
// whatever the record says: on 2026-10-22 it was the stale description a review held on.
let refresh = { state: 'none' }
if (v && v.outcome === 'ok' && v.prReused && !v.prBody) {
  // A reused pull request returned with no description is a read that failed, never one with
  // nothing to refresh (CODING_STANDARDS.md -> "A check fails closed").
  refresh = { state: 'refused', reason: `Verify reused #${(v.pr || {}).number} but returned no description, so it was not compared with ${v.head} or refreshed; relaunch to refresh it` }
  refusals.push(refresh.reason)
} else if (v && v.outcome === 'ok' && v.prReused && FULL.test(v.head || '') && v.pr && v.pr.number && v.prBody) {
  refresh = refreshDescription(v.prBody, v.head, v.merges, v.lanes)
  if (refresh.state === 'refused') refusals.push(refresh.reason)
  if (refresh.state === 'rewritten') {
    const w = await run(refreshPrompt(DATE, v.pr.number, v.head, refresh.body), { label: 'pr-refresh', phase: 'Verify', schema: REFRESHED })
    refresh.edited = !!(w && w.edited)
    refresh.reason = w ? w.reason : 'the description writer returned nothing'
    if (!refresh.edited) refusals.push(`the description of #${v.pr.number} names ${refresh.named}, not ${v.head}, and was not rewritten: ${refresh.reason || 'the writer said it did not edit it'}; relaunch to refresh it`)
    refusals.push(...refresh.closing)
  }
}

phase('Hand-over')
// The one comments index the morning keeps (#1082 Q5), for #969's delta: the night's earlier hand-overs.
const ix = await readIndex(ISSUE, 'Hand-over', 'so the night\'s earlier hand-overs were not found and this one was posted whole')
if (ix.refusal) refusals.push(ix.refusal)
const prior = ix.refusal ? { earlier: null, failed: '', note: '' } : await readHandovers(ISSUE, ix.index, `## Morning ${DATE}`, refusals)
const text = handoverText({ date: DATE, issue: ISSUE, verify: v, verdict, refusals, replay: rep, refresh })
log(text)
// The first hand-over of the night is posted whole, a later one as its delta, and one identical to the
// latest earlier hand-over not at all (#969).
const post = decideHandover(text, prior)
const handed = post.mode === 'identical' ? null : await run(handoverPrompt(DATE, ISSUE, post.body), { label: 'handover', phase: 'Hand-over', schema: HANDED })
if (handed && handed.reason) refusals.push(`the hand-over was not posted: ${handed.reason}`)
return {
  mode: 'morning', date: DATE, issue: ISSUE, runLog: P.mdir,
  ok: verdict.ok === true || (!!verdict.merged && !verdict.evidence), refusals,
  stop: verdict.ok ? '' : verdict.merged ? verdict.evidence : verdict.stop,
  stopKind: verdict.ok ? '' : verdict.merged ? (verdict.evidence ? 'evidence' : '') : verdict.kind,
  merged: verdict.merged ? { pr: verdict.pr, url: verdict.url, head: verdict.head, commit: verdict.commit, mergedAt: verdict.mergedAt, applyCleared: !verdict.evidence } : null,
  replay: { counts: rep.counts, renamed: rep.renamed, stoppedAt: rep.stoppedAt, reason: rep.reason },
  pr: v ? v.pr : null, head: v ? v.head : '', ci: v ? v.ci : 'none', record: v ? v.record : null,
  handover: { url: post.mode === 'identical' ? post.url : handed ? handed.url : '', posted: !!(handed && handed.posted), mode: post.mode, extends: post.extends, posts: post.body, note: post.note, text },
  refresh: { state: refresh.state, named: refresh.named || '', edited: !!refresh.edited, rewrote: refresh.rewrote || [], reason: refresh.reason || '', body: refresh.body || '' },
  agents: agentsRun, reused,
}
