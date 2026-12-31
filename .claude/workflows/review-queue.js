export const meta = {
  name: 'review-queue',
  description: 'Review every open pull request into main, or a named list, on the Standards and Spec axes, and post one comment per pull request ending in its review record',
  whenToUse: 'An integrator session, in the foreground, wants the open pull requests into main, or the ones it names, to carry a review record before tools/land.sh merges them; launched by scriptPath .claude/workflows/review-queue.js with args { repo, date, wt } and an optional prs list (the header comment has the full launch)',
  phases: [
    { title: 'Inventory', detail: 'with no list, one queue agent lists the open pull requests into main; then one agent per pull request reads head, fork point, files, owner set, CI, citations and the comments and reviews already posted, and one agent per comment or COMMENTED review from a repository account whose body the inventory flags as holding the text of a record, a record line or a sentence quoting one, returns its body, held to the bytes, trailing newlines and first characters the inventory counted, and read again by a fresh agent, a bounded number of times, when its copy differs or its agent returns an error or nothing; they judge nothing. Then, unless a record already names the head, one courier runs tools/commit_messages.py, which reads the description and the commit messages on disk and prints the dates later than the run\'s and the closing references tools/land.sh would refuse, asked again, up to COURIER_READS reads in all, on a return the script cannot hold. When the latest record names another head, one range agent says whether it is an ancestor and what the commits since it touch, or, for a rebuilt head, which new commits have the tree of an old one' },
    { title: 'Review', detail: 'two fresh agents per pull request, Standards and Spec, read the branch through origin and rebuild nothing' },
    { title: 'Mutate', detail: 'one agent per mutation, up to the cap, breaks what a test guards in a throwaway worktree, runs that test\'s project, and removes the worktree' },
    { title: 'Verdict', detail: 'one agent per pull request re-takes the severity of every finding the axes report and says merge or hold, held to the mutation rows; one comment is posted, its last line the record' },
  ],
}

// ---------------------------------------------------------------- what this is
// The review-queue workflow of the spec #79. For each pull request it is given it inventories, reviews
// on both axes, mutates the tests the diff adds or changes, decides, and posts exactly one comment
// whose last line is the review record docs/agents/review.md -> "The review record" defines. It never
// merges, pushes, tags, labels, assigns or edits a branch; the one other tracker write is a held
// steering change filed as a change-request issue (below). Every build or test run happens in a
// throwaway worktree under wt, detached at the head and removed after the run. Test companion:
// review-queue_tests.mjs beside it.
//
// Launch (Workflow tool), by scriptPath so the landed file runs and not a session's snapshot:
//   scriptPath: /Users/adammedford/Projects/spa-platform/.claude/workflows/review-queue.js
//   args: { "repo": "/Users/adammedford/Projects/spa-platform", "date": "2026-10-22",
//           "wt": "/Users/adammedford/.worktrees/review-queue-2026-10-22", "prs": [<pull request number>] }
// Leave prs out to review the open queue: every open pull request into main (#86).
// The file must be origin/main's, since no launch runs an unlanded copy (ADR-0026 decision 3, #687):
// the launch agent compares repo's copy with origin/main's, and the run halts before any other agent
// when they differ or it cannot tell, its halted line naming the fix. The check reads repo's copy, so
// scriptPath is always repo's own .claude/workflows/review-queue.js. An unlanded change of this script
// is tried in review-queue_tests.mjs, never by a launch.
// Arguments. Every required one is required because the script can derive none of them: it has no
// clock, environment or filesystem.
//   repo          required  the main checkout, an absolute path. Read-only apart from the run's log.
//   date          required  YYYY-MM-DD. Names the run's log directory.
//   wt            required  the root for throwaway worktrees, an absolute path outside repo.
//   prs           optional  a non-empty array of pull request numbers into main, reviewed exactly. Left
//                           out, one queue agent lists every open pull request whose base is main and
//                           the run reviews those (#86); a queue of zero returns an empty list and
//                           posts nothing. An empty array is refused as a bad launch, since it names
//                           nothing and is not the absent list that asks for the queue.
//   maxParallel   optional  positive integer, default 3: agents running at once.
//   maxMutationsPerPr optional positive integer, default 3: mutation agents per pull request. The
//                           list is cut here, and the comment names what the cap left unmutated.
//   skipRecorded  optional  boolean, default true. A head that already carries a record of either
//                           verdict is skipped and reported; false reviews it again and posts a new
//                           record, which is how a hold answered without a new commit becomes merge.
//                           It is the one way a head gets a second record (#85).
//
// The agent budget (#86). Every agent runs through one set of maxParallel slots, so the pull
// requests' pipelines (inventory, axes, mutations, verdict, post) overlap and one pull request's
// mutations start while another is still under review. A run starts one launch agent (#687), then at
// most one queue agent (none with a list), then per pull request one inventory, one body agent per
// flagged body, a comment or a COMMENTED review from an account of the repository whose body
// RECORD_TEST flags (#1018, #1073), and a fresh one for each read again after any fault the verified
// read names, up to VERIFIED_READS reads of a body in all (#1423, #1522, #1694), one
// courier for the commit messages and a fresh one for each read again, up to COURIER_READS reads in all
// ("The commit messages" below), one range agent when an earlier head carries a record, two axes, up to
// maxMutationsPerPr mutations, one verdict and one post: 7 + the cap + the flagged bodies and the re-reads
// each, 10 + those with the defaults, beside the run's launch and queue agents. A head skipped for its
// record starts no courier. RECORD_TEST also flags a sentence quoting a record, so the flagged bodies can
// outnumber the records. The return's agents is the count that ran, beside the date, the base tip the run
// saw and the log directory. A wide queue is kept under a session's guideline by naming pull requests or
// lowering the cap.
//
// A delta review (#85): when the latest record names an ancestor of the head, the axes review the
// commits since that head with the whole diff for context, each merge in the range audited on its
// own; only the candidates the range touches are mutated; a held record's findings are checked for
// an answer in the range; the comment names the earlier record and the range, and the new record
// names the current head.
//
// A rebuilt head (#293): when the latest record's head is no ancestor, the range agent maps the
// recorded head's commits onto the new ones with `git range-diff` and reports, for each new commit,
// the old one whose tree it equals, or none. range-diff's own `=` means an equal patch, which a
// rebase onto a moved main keeps while every tree changes, so the pairing is range-diff's and the
// equality is the trees' (https://git-scm.com/docs/git-range-diff: `=` marks commits whose patches
// are the same; range-diff also prints abbreviated shas, so the agent expands each pair with
// rev-parse, and rebuildOf takes only a full sha). When at least one new commit maps, the review
// is a delta over the ones that do not: the axes read each of them, and the content diff
// `git diff <recorded> <head>`, which needs no ancestry; the comment says it was a rebuild and
// names the mapping. On #287 each rebuild
// of the run branch cost a full review, about 700k to 860k subagent tokens and 17 to 18 minutes,
// though most trees were unchanged. A rebuild that maps no commit, a mapping that leaves out a
// commit of the head or names no sha, a force-push, or a range nobody could read is a full review,
// and the comment says which.
//
// A review after a hold (#289), full or delta: the tests the earlier records' Mutations tables list
// as did-not-fail, and no later record reproduced, are mutated first, with the break the record named
// and under the stated mutation's hold rule, since a rebuilt branch is no descendant of the held
// head and a full review would otherwise put them back in inventory order. A held or candidate break
// the project catches through another test while the named test stays green is reproduced, its Test
// cell reading `<named test> (caught by <catching test>)`, once the verdict verifies that the
// catching test guards the break and, for a candidate, why the named test could not go red on it, so
// a row pinned to a test that could never guard its break is answered by the test that does (#684,
// #689). A stated or nominated mutation keeps its own test: the author named it, or the Standards
// axis suspects it cannot fail, and a catch elsewhere confirms that, so the row is did-not-fail;
// except on a Node companion, which prints no test names: a row whose project is an .mjs file, or
// whose file or test cell's leading path is one, whatever project the inventory gives it (#938).
// There a row of any kind is a caught row unless the classifier reads it as its whole file
// (wholeFile below), whose failures are all its own (#793). The verdict answers a caught row there
// by its checks' fail() messages (#905), and a held or candidate row red on another check's message
// keeps its catch when the check that printed it guards the break and, for a candidate, its named
// check went red too or could not (#936). A later review reads a caught cell as the named test
// alone, so a catcher, whose own break nobody mutated, is neither answered nor cleared by it
// (#693). A held test the cap cuts is still unanswered, so it holds the verdict as well as being
// named in the cap's line. The candidates a `Review: ...` commit touches come next among the
// candidates. A candidate an earlier record reproduced is not mutated again while neither its test
// file nor the source it breaks has changed since that record's head; the comment names it as
// cleared by that record, beside the cap's cut.
//
// A held test whose break the branch has since deleted (#334: a dead `fail` branch removed instead of
// tested). There is nothing left to break, so the row is could-not-run, which holds, and a fix that
// deletes unreachable code could never be answered. The mutation agent may report removed for a held
// mutation only, proving it with the commit `git log -S` names; the script then holds nothing on the
// row, and the verdict agent holds unless it shows the removed code could never run or is enforced
// elsewhere. A removed row answers the held test in later reviews as a reproduced one does, but only
// in a record whose verdict is merge (#884): the script cannot tell a hold on an unsound deletion from
// a hold on something else, so a removed row in a holding record answers nothing, and the next review
// mutates the test again as held. On a stated, nominated or candidate mutation it is a could-not-run.
//
// A stated mutation the Mutate phase will not run (#2077). The cap cuts some, and a second mutation of
// a test already listed is dropped, since the list is deduplicated by test. Neither goes unrun unsaid:
// held and stated mutations come before the nominations, so the script knows both kinds before the axes
// start (statedLeft). The Spec agent runs each one alone in a throwaway worktree and answers it in its
// claims, and the verdict prompt, the comment and the return's statedToSpec name them. In a delta review
// one outside the range stays unrun, and the same three (statedOutsideRange) name it as that.
//
// The claim that the local check passed (#2077). In both reviews of #2055 the Spec agent ran
// tools/check.sh --full on the head to answer it, for over ten minutes each time. CI alone cannot
// answer it, since no CI job runs path ownership, the merge rules or every companion, so the axes and
// the verdict answer it from a saved log of this head and fork point, or carry it as not verified
// (checkClaimRule).
//
// A stated mutation as the body states it (#1327). On #1316 three things read a sound break as not
// reproduced. A cell listing tests in a bracket, '<file> (<label>: test_a, test_b)', or as the
// inventory hands it over without one, '<label>: test_a, test_b' or 'test_a, test_b' (#1423), is one mutation
// over those names: one agent and one place under the cap, and one row per name from that run, each
// judged by its own name (statedList); a bracket of one token keeps its reading. A stated test keeps
// the name as the body writes it: a dotted qualifier the description never writes is the inventory's
// guess, and the row reads the bare name, its why saying what was stated (statedName). A stated test
// the body names in prose, 'the refusal case' (#1436), is read as one runner test by the mutation
// agent, which has the head checked out, before it breaks anything (statedProse, readProse); the row
// is judged by that name, its why reading '(stated as <phrase>; read as <test>)', and a phrase no
// single test answers is could-not-run, never did-not-fail. The inventory still hands the cell over
// as the body writes it, and the script drops its backticks before it reads it (statedCell, #2039). A
// cell that names the .NET test project the row ran, 'Platform.Hosting.Tests', owns every failing test
// of that run (namesProject). And a break
// that fails only in one image runs there: the body's environment for a stated mutation, the Broken
// cell's ` (run in <image>)` for a held one (RUN_IN), once, in a container of that image; the agent
// reports where it ran, the cell records it when that was not the host, and a run anywhere else is
// could-not-run, which holds.
//
// Follow-ups (#292). A finding the review carries rather than holds on lived only in records: #287's
// three records each carried three with no ticket. The verdict agent names, for every carried finding,
// the open ticket that owns it or none, and the earliest record on the pull request that carried it;
// the ones with none are returned as followUps and end the comment's findings as the table under
// "## Follow-ups", which morning.js's follow-ups pass reads from the latest record of each pull
// request its window reaches, open, merged since its checkpoint or recorded since it, and files
// (#514, #1082); a row still unfiled at the merge is named by tools/land.sh (#573). Each row names,
// in its Fails on cell, the input or state on which the finding gives the wrong result (#966); one
// the verdict gives none for is no row but a note under its axis, and files nothing. The prompt asks
// for a row only when that input shows the gateway wrong, a proof of it that would pass or lose its
// evidence while the gateway is wrong, or process tooling that would land or pass work it should
// refuse (#1307); any other carried finding it asks for as a note. The review still writes nothing
// outside its log and its one comment, but for the change requests below.
//
// Change requests (#434, from #411 Q5 and #421 Q12). The Spec axis reads the change-request issues
// each cited ticket is or was blocked by, with their decision comments, as spec sources. It judges
// whether the authority a steering change cites decides it, and reads no citation itself: the
// steering check does that. A steering change the review holds comes out of the branch at its
// author's hand, and so that it is not lost the verdict agent files it as a change-request issue
// blocking nothing, after a title search finds no open one; the comment's "## Change requests" lists
// each, and one it could not file is reported there, never queued.
//
// Reading a review at a glance (#294). A description whose stated head is not the head is a verified
// Spec finding reached by comparison, not by an axis's reading: the inventory reports each sha the
// description gives as the head, and the script compares it with the head it read (#287's second
// review found the description still naming ed8d063 after a rebuild). The return leads with summary,
// one line per pull request with its number, head, verdict, record URL, verified finding and mutation
// counts and the did-not-fail rows named, because the completion notice cuts a return short and on
// #287's runs the verdict and the mutation rows were past the cut. A halted run's summary is [].
// A repair session reads a pull request's findings from its log in place of the cut return
// (docs/agents/review.md -> "Repairing findings"), and they are in two places (#692). The verdict
// agent's, verified and suspected, are in <logDir>/pr-<n>/verdict.json. The script's own, the head
// comparison's and the later dates' (#525 below), are never there, since the verdict agent is told not
// to repeat them: they lead the comment's Spec findings, in <logDir>/pr-<n>/comment.md and the posted
// record. A pull request reaches verdict.json only by reaching its post stage: one skipped for a
// record already on its head has none from the run, and its findings are in the record its summary
// line names; one failed before or at its verdict, at the stage its summary line names, has none, and
// no findings to repair, only a run to repeat. One failed at posting has its verdict.json, and
// comment.md, unless its stage says the post agent died.
//
// Whose verdict.json it is (#1092). Same-date runs share a log directory, so the file a run does not
// write is an earlier review's, and on #1085's third review a verdict agent returned its verdict
// without writing one: the file stayed the review written earlier that day, holding a finding already
// answered and a hold where the agent had returned merge. The script has no filesystem, so the verdict agent is no longer
// asked for the file, and the post agent, which runs on every verdict, replaces it with the verdict as
// the script received it, before any of the script's own findings join it. It names its head, base and
// date, and the post agent's return says it wrote it; when that return does not, the summary line says
// the file is not this run's. So a file found after a stage that wrote none is told by that stage.
//
// A date later than the run's (#525). A description and its commits are a dated record of what was
// verified, and a date later than the review's own cannot be true when the review reads it (#507's
// description said "#44's was re-checked on 2026-10-29" to a run dated 2026-10-28, and neither axis
// noticed). The commit-message reader (below) finds each YYYY-MM-DD date in them later than date: each is
// a verified low Spec finding quoting its sentence, which the comment carries beside the head
// comparison's and the verdict weighs but does not re-take. It carries; it does not hold.
//
// A closing reference no commit names (#688). tools/land.sh refuses a description whose closing
// reference, `Closes #n` or any other form GitHub closes a ticket on (#578), names a ticket no
// non-merge commit since the fork point names (#566), or is in a form it cannot read (#806, #1147), so a
// merge record on such a head clears what the landing then refuses (#683's record on 3982a6f, which cost
// an empty commit and a delta review). The rule has one implementation, tools/closing_references.py,
// which land.sh runs and which the commit-message reader runs here (#1694, #1742). Its refusal, or an
// answer it could not judge, fails the pull request at stage closes, before any range or axis agent runs,
// in that reader's own words. Nothing is posted, and once the head or description is fixed the review
// runs again on the final head. land.sh stays the gate, since a description can change after a review.
//
// The commit messages. Both searches above read every commit message whole, and a script can run no
// command, so until #1742 agents copied the messages into their returns. On 2026-11-12 the review of
// #1175, 79 commits whose messages run 95,615 characters, could not fit them in one return, and on
// 2026-11-24 an agent returned a stand-in for #1521's (#1522). Now tools/commit_messages.py reads the
// description with gh and the commits with git, judges both searches on disk, and writes its record to
// <logDir>/pr-<n>/commit-messages.json; one courier runs it and returns the record (the courier read
// below), which is taken only when it names this pull request, fork point, head and date. A read no
// return held, or a record saying the description or the commits could not be read, fails the review at
// the inventory naming the reader and its command. The courier runs after the skip of a recorded head.
//
// Posting (#85). The post agent re-reads the head first; a head that moved is still posted, because
// the record names the head the inventory read, and the return flags it (per pull request and in
// the run-level headMoved list) so the operator runs again. GitHub unreachable at posting time is
// outcome unposted: the body is in the pull request's comment.md under the log, the return names
// that file, and nothing is retried. Before posting, the agent looks for this run's record among the
// comments the inventory did not read, so a resumed run never posts twice and an earlier run's
// identical line never stops a skipRecorded-off re-run.
const A = args || {}
const badArguments = (a) => {
  const bad = []
  const abs = (p) => typeof p === 'string' && p.startsWith('/') && p.length > 1
  const count = (v) => Number.isInteger(v) && v > 0
  if (!abs(a.repo)) bad.push('repo: the main checkout as an absolute path, e.g. /Users/adammedford/Projects/spa-platform')
  if (typeof a.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) bad.push('date: YYYY-MM-DD, which names the run\'s log directory')
  if (!abs(a.wt)) bad.push('wt: the root for throwaway worktrees, an absolute path outside repo')
  else if (abs(a.repo) && (a.wt === a.repo || a.wt.startsWith(a.repo.replace(/\/+$/, '') + '/'))) bad.push('wt: must lie outside repo; no worktree is made under the repository')
  if (a.prs !== undefined && (!Array.isArray(a.prs) || a.prs.length === 0 || !a.prs.every(count))) bad.push('prs: a non-empty array of pull request numbers, e.g. [<pull request number>], or left out for every open pull request into main')
  if (a.maxParallel !== undefined && !count(a.maxParallel)) bad.push('maxParallel: a positive integer (default 3)')
  if (a.maxMutationsPerPr !== undefined && !count(a.maxMutationsPerPr)) bad.push('maxMutationsPerPr: a positive integer (default 3)')
  if (a.skipRecorded !== undefined && typeof a.skipRecorded !== 'boolean') bad.push('skipRecorded: true or false, a boolean (default true)')
  return bad
}
const BAD_LAUNCH = badArguments(A)
if (BAD_LAUNCH.length) {
  // Stops here: no agent is started, nothing is read or written.
  return { summary: [], halted: 'bad launch; no agent started. Fix each argument and relaunch with all of them:\n- ' + BAD_LAUNCH.join('\n- ') }
}
const REPO = A.repo.replace(/\/+$/, '')
const DATE = A.date
const WTROOT = A.wt.replace(/\/+$/, '')
// The named list, or null when the open queue decides (#86).
const NAMED = A.prs === undefined ? null : [...new Set(A.prs)]
const MAX_PAR = A.maxParallel || 3
const MUTATION_CAP = A.maxMutationsPerPr || 3
const SKIP_RECORDED = A.skipRecorded !== false
// The bytes of record bodies one body agent is given, as the verified read packs them: none, so any two
// flagged bodies, each at least a record line long, run past it and every body is read alone. A body is
// one return at any size, since it cannot be cut, and a second beside it only makes that return larger:
// one inventory agent asked for #796's six, of 11 to 21 KB, returned stand-ins for five (#1018), and one
// body alone of 10,043 characters still came back as a stand-in (#1522).
const BODY_BUDGET = 0
// The run's directory under the git-ignored scratch log (.gitignore: .scratch/*/log/). It is the only
// place the run writes in the main checkout, apart from git's own bookkeeping for fetches and worktrees.
const LOG = `${REPO}/.scratch/review-queue/log/${DATE}`
const DIR = (n) => `${LOG}/pr-${n}`

// ---------------------------------------------------------------- the review record
// The one producer and the one recogniser of the record line. The grammar is fixed by #67: the
// reader tools/land.sh runs is tools/review_record.py, and docs/agents/review.md -> "The review
// record" states it. This copy agrees with that reader on what counts: one stripped line in the
// exact form with both shas full and lowercase, in an issue comment or in a review whose state is
// COMMENTED, posted by an account the repository let in (OWNER, MEMBER, COLLABORATOR). A change to
// the grammar is an edit to these lines and to the reader, together.
//
// "Line" and "stripped" are Python's, because the reader splits a body with str.splitlines() and
// strips each line with str.strip(): https://docs.python.org/3/library/stdtypes.html#str.splitlines
// and #str.strip. JavaScript's /\r?\n/ and trim() differ from both. trim() strips U+FEFF, which
// isspace() does not, so a BOM-prefixed line would skip a head the reader refuses to clear; and
// neither treats \x1c-\x1f or \x85 as Python does, nor splits at \r, \v, \f, \x1c-\x1e, \x85, U+2028
// or U+2029. The two classes below are those sets as python3 3.9 enumerates them over every code
// point, and the companion's reader check runs tools/review_record.py itself to hold them to it.
const PY_LINE_BREAK = /\r\n|[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/
const PY_SPACE = '[\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'
const PY_STRIP = new RegExp(`^${PY_SPACE}+|${PY_SPACE}+$`, 'g')
const RECORD = /^Reviewed ([0-9a-f]{40}) against ([0-9a-f]{40}): (merge|hold)$/
const REPOSITORY_ACCOUNTS = ['OWNER', 'MEMBER', 'COLLABORATOR']
// The inventory's jq test for a body that may carry a record (#1018): the record's text anywhere in
// the body, which every record line holds, so it flags each record and some bodies that hold none.
const RECORD_TEST = 'Reviewed [0-9a-f]{40} against [0-9a-f]{40}: (merge|hold)'
const recordLine = (head, base, verdict) => {
  const line = `Reviewed ${head} against ${base}: ${verdict}`
  if (!RECORD.test(line)) throw new Error(`refusing to write a record not in the form: ${line}`)
  return line
}
// Every record in an inventory's comments and reviews: { head, base, verdict, url, at }.
const recordsIn = (inv) => {
  const found = []
  const read = (entry, at) => {
    if (!entry || typeof entry.body !== 'string') return
    if (!REPOSITORY_ACCOUNTS.includes(entry.author_association)) return
    for (const raw of entry.body.split(PY_LINE_BREAK)) {
      const m = RECORD.exec(raw.replace(PY_STRIP, ''))
      if (m) found.push({ head: m[1], base: m[2], verdict: m[3], url: entry.html_url || '', at: entry[at] || '', body: entry.body })
    }
  }
  for (const c of inv.comments || []) read(c, 'created_at')
  for (const r of inv.reviews || []) if (r && r.state === 'COMMENTED') read(r, 'submitted_at')
  return found.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0))
}
// The rows of a review comment's Mutations table, as mutationLines below writes it (#289): one
// { test, broken, result } per row, each cell unescaped as cell() escaped it, result the internal
// value of RESULTS. A comment with no such table, a human's, yields none. A caught row, held or
// candidate (#689), or of any kind on a Node companion (#905), yields the named test alone (#693):
// the row reproduced the named test's break, not the catchers', so a catcher the runner printed by
// the name the inventory gives it is neither answered as held nor cleared as a candidate by that row.
// Since #967 the table has four columns, MUTATION_HEAD: the Broken cell is the test in backticks, its
// catch when it has one, a colon and what was broken (`<test>` (caught by <tests>): <broken>), and
// the Result cell one word of RESULT_WORDS. A test whose name holds a backtick cannot be written in
// that cell, and its row reads as none. The records written before #967 carry the five-column
// MUTATION_HEAD_FIVE, whose Test cell is `<named test> (caught by <tests>)` for a caught row and whose
// Result cell leads with the internal value; it still reads, so a hold or a reproduced row on an open
// pull request keeps counting for its next review.
// Since #1327 a Broken cell whose run was not on the host ends ` (run in <image>)`, RUN_IN: the row
// reads it back as its environment, and its broken without it. A cell with no such suffix, every
// record written before #1327 and every five-column one, reads as the host.
const RUN_IN = / \(run in ([^()\s]+)\)$/
const MUTATION_HEAD = '| Broken | Failed of total | Result | Log |'
const MUTATION_HEAD_FIVE = '| Test | What was broken | Failed of total | Result | Log file |'
const RESULT_WORDS = { reproduced: 'reproduced', 'did-not-fail': 'not reproduced', 'could-not-run': 'could not run', removed: 'removed' }
// The record's Spec table (#967): one row per acceptance box, its first words, a verdict and one
// evidence pointer.
const SPEC_HEAD = '| Box | Verdict | Evidence |'
const BOX_VERDICTS = ['met', 'not met', 'carried']
const CAUGHT_BY = ' (caught by '
const heldTestOf = (cellText) => {
  const at = cellText.indexOf(CAUGHT_BY)
  return at > 0 && cellText.endsWith(')') ? cellText.slice(0, at) : cellText
}
const BROKEN_CELL = /^`([^`]+)`(?: \(caught by [^`]*?\))?: ([\s\S]*)$/
const mutationTableOf = (body) => {
  const lines = String(body || '').split(PY_LINE_BREAK).map((l) => l.trim())
  const at = lines.findIndex((l) => l === MUTATION_HEAD || l === MUTATION_HEAD_FIVE)
  if (at < 0) return []
  const five = lines[at] === MUTATION_HEAD_FIVE
  const rows = []
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith('|') || !line.endsWith('|')) break
    const cells = line.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
    if (five) {
      const result = cells.length === 5 && /^(reproduced|did-not-fail|could-not-run|removed)\b/.exec(cells[3])
      if (result && cells[0]) rows.push({ test: heldTestOf(cells[0]), broken: cells[1], result: result[1], environment: '' })
      continue
    }
    const broken = cells.length === 4 && BROKEN_CELL.exec(cells[0])
    const result = Object.keys(RESULT_WORDS).find((k) => RESULT_WORDS[k] === cells[2])
    const ranIn = broken && RUN_IN.exec(broken[2])
    if (broken && result) rows.push({ test: broken[1], broken: ranIn ? broken[2].slice(0, ranIn.index) : broken[2], result, environment: ranIn ? ranIn[1] : '' })
  }
  return rows
}
// Whether a row's Test cell names a test: the cell is the name, or holds it whole, as #287's first
// record held two LibraryTests cases in one cell.
const names = (cellText, test) => !!test && new RegExp(`(?<![\\w.])${test.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w)`).test(cellText)

// The follow-ups table (#292): the carried findings that name no open ticket, which the comment ends
// its findings with and the follow-ups pass files from each pull request its window reaches, open,
// merged since its checkpoint or recorded since it (#514, #1082); a row still unfiled when
// tools/land.sh merges is named by its land: warning, and the next follow-ups pass files it unless
// it is filed by hand first (#573; docs/agents/review.md -> "Landing or holding"). One row per
// finding, its First carried by cell the earliest record on the pull request that carried it, or
// THIS_RECORD for the record the comment ends in, and its Fails on cell the input or state on which
// it gives the wrong result (#966).
// morning.js reads the same table with its own copy of FOLLOW_UP_HEAD, FOLLOW_UP_HEAD_FOUR,
// THIS_RECORD and this parser, since a workflow script imports nothing; morning_tests.mjs holds the
// two copies equal, so a change to the table is an edit to both scripts together, and to
// tools/review_record.py, which reads it for tools/land.sh. followUpsOf(body, url) reads a comment's
// table back, THIS_RECORD resolved to url, the comment's own address; a comment with no table yields
// none. The records written before #966 carry the four-column FOLLOW_UP_HEAD_FOUR, which still reads,
// each row with failsOn "": a row counts when it has its header's number of cells and a Finding.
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
// The verdict's carried findings that name no open ticket, each with the earliest record on the pull
// request that carried it: the earliest of the record the verdict names and every earlier record whose
// own follow-ups table lists the finding by title. A URL that is no record here is not trusted, and
// a finding no record carried before is this record's, "" until it is posted. Only one that names
// the input it fails on is a row (#966); the rest are followUpNotes.
// Only a "#<n>" names a ticket: "none" or "-" in its place loses no finding (a check fails closed).
const unowned = (carried) => (carried || []).filter((f) => f && f.title && !/^#\d+$/.test(String(f.ticket || '').trim()))
const failsOnOf = (f) => String(f.failsOn || '').replace(/\s+/g, ' ').trim()
const followUpsFrom = (carried, records) => {
  const urls = records.map((r) => r.url).filter(Boolean)
  return unowned(carried).filter((f) => failsOnOf(f)).map((f) => {
    const named = records.flatMap((r) => followUpsOf(r.body, r.url)).filter((x) => sameFinding(x.title, f.title)).map((x) => x.firstCarried)
    const first = [...named, f.firstCarried].filter((u) => urls.includes(u)).sort((a, b) => urls.indexOf(a) - urls.indexOf(b))[0] || ''
    return { axis: f.axis, title: f.title, where: f.where, firstCarried: first, failsOn: failsOnOf(f) }
  })
}
// The carried findings that name no open ticket and no input they fail on (#966): each is a note under
// the axis that found it, no row, and files nothing, whatever the verdict was asked; none is lost.
const followUpNotes = (carried) => unowned(carried).filter((f) => !failsOnOf(f))

// ---------------------------------------------------------------- agents and slots
let agentsRun = 0
let running = 0
const waiting = []
// A freed slot passes straight to the first waiter, and running drops only when nobody waits. A
// waiter that took its own slot on waking would leave a gap between the free and the take, in which
// another caller sees a slot open and takes it too: one over maxParallel (#86, review check 22).
const slot = async (fn) => {
  if (running >= MAX_PAR) await new Promise((resolve) => waiting.push(resolve))
  else running++
  try { return await fn() } finally {
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}
// Each agent's scratch directory (#1671). Every agent of a run is handed the session's one scratchpad,
// and on 2026-12-13 the inventory agents of #1666 and #1669 ran at once, each saved gh's output as
// pr.json at the scratchpad's top, and #1669's inventory was built from #1666's. So the house rules
// name a directory under the scratchpad for each agent, after its label, which no two agents of a run
// share. The script has no filesystem and the scratchpad's path is in each agent's own system prompt,
// so the directory is written relative to it. HOUSE holds SCRATCH where that directory goes, and run
// writes in the directory of the label it starts the agent with, so a prompt and its label cannot
// disagree.
const SCRATCH = '<<scratch directory>>'
const scratchOf = (label) => `<scratchpad>/review-queue-${DATE}/${label.replace(/[^A-Za-z0-9._-]/g, '-')}/`
const run = (prompt, opts) => slot(() => { agentsRun++; return agent(prompt.split(SCRATCH).join(scratchOf(opts.label)), opts) })

// ---------------------------------------------------------------- the courier read (#1694)
// A courier runs exactly one tools command and returns the record it printed, unchanged (GLOSSARY.md
// -> "Courier", "Tools reader"). The reader judges on disk and prints a small record, so the script
// carries a verdict and no text it would have to cut. This section is written to be copied whole into
// another workflow script, as review-queue's commit-message read will (#1694, ticket 6), and names
// nothing of this script but run, the agent call every script here has.
// - The hold. A record is this read's only when it names the step and the subject it was asked about,
//   each field of `subject` equal, and each list in `lists` holds as many entries as the count beside
//   it states: a courier that dropped an entry, or brought back another step's record or another
//   subject's, has a record that is not this read's. A caller's `hold`, given the record, names a fault
//   of its own the same way: a record the caller can hold only against what it already holds.
// - Asked again. Nothing, an error, a throw, an empty record or a record not this read's is asked again,
//   up to COURIER_READS reads in all, the bound the morning's re-reads and review-queue's body reads keep
//   (#1694, Implementation Decisions). A tools reader writes nothing but its run-log record, so asking
//   again is safe; implement-ticket's couriers stop at once instead, because its tool steps write.
// - Running. A held record whose status is "running" is a reader that kept its progress on disk and ran
//   out of time (#1694, Q4): it is asked again, and its running answers count apart from the faults, up
//   to COURIER_RUNNING of them; one more halts the step.
// - Halted. A read that no return held halts the step: its reason names the reader and the label, the
//   last fault, and the command to run by hand, as #1661's halt named the reader.
// A record that is held is the reader's verdict, whatever it says, and its caller judges it: a refused
// lookup or a failed read is held and never asked again.
const COURIER_READS = 3
// The running answers a read may give before it halts (#1694 Q4), set from the discovery step's case of
// 2026-12-10's 322-pull-request backfill (#1716): that read is two gh reads a pull request, each 0.39 s
// to 0.65 s when ten of them were measured on 2026-12-15, so about 330 s in all, extrapolated from those
// reads and not timed as a whole backfill. At tools/follow_ups_reader.py's DISCOVERY_SECONDS (300 s a
// call) it finishes on its second call, after one running answer. A GitHub three times slower takes
// four calls, three running answers; the bound doubles that.
const COURIER_RUNNING = 6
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
// courierRead({ command, subject, lists, hold, reader, label, phase }) -> { record, exit, reads } when a
// finished return is held, else { record: null, reads, halted }. Each read after the first is labelled
// <label>:<read>, a running answer's re-read too.
const courierRead = async ({ command, subject, lists, hold, reader, label, phase: phaseName }) => {
  let fault = ''
  let faults = 0
  let running = 0
  for (let read = 1; ; read++) {
    let got
    try {
      got = await run(courierReadPrompt(command), { label: read === 1 ? label : `${label}:${read}`, phase: phaseName, schema: COURIER_READ, effort: 'low' })
      fault = courierFault(got, subject, lists) || (hold ? hold(got.record) : '')
    } catch (e) {
      fault = `threw: ${e && e.message ? e.message : e}`
    }
    if (!fault && got.record.status === 'running') {
      if (++running > COURIER_RUNNING) return { record: null, reads: read, halted: `the ${reader} courier (${label}) returned a record that says running ${running} times, past the bound of ${COURIER_RUNNING} running answers (COURIER_RUNNING), so its read did not finish; run \`${command}\` yourself until the record it prints says done` }
      continue
    }
    if (!fault) return { record: got.record, exit: got.exit, reads: read }
    if (++faults >= COURIER_READS) return { record: null, reads: read, halted: `the ${reader} courier (${label}) ${fault}, on each of ${COURIER_READS} reads, so its record was not held; run \`${command}\` yourself and read the record it prints` }
  }
}

// ---------------------------------------------------------------- the verified read (#1694)
// A verified read holds each text a reader session returns to an index the script read separately
// (GLOSSARY.md -> "Verified read"). The comments Apply reads and the night's earlier hand-overs are read
// through it (#1694). It names nothing of this script but run and parallel, which every script here has,
// so another script that reads text it cannot read itself can take it whole.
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

// ---------------------------------------------------------------- shared rules
const HOUSE = `House rules (a review run; you write nothing under review):
- Your scratch directory is \`${SCRATCH}\`, whose part before \`/review-queue-\` is the directory your system prompt names for temporary files. Make it with \`mkdir -p\` before you write there. It is yours alone, since every agent of this run is handed that one directory: put every scratch file there (a saved gh or git output, a helper script, a draft), never at that directory's top nor in another agent's, and read back only what you wrote there in this session. On 2026-12-13 two inventory agents ran at once, each saved gh's output as pr.json at its top, and one pull request's inventory was built from the other's (#1671).
- The main checkout ${REPO} is read-only. Never commit, checkout, switch, stash, reset, build or edit there. The only files you may write there are under ${LOG}/, and git's own bookkeeping for \`git fetch\` and \`git worktree\` is the only other change allowed.
- Run every \`gh\` command with \`cd ${REPO} &&\` in front so it resolves this repository.
- Read the branch through origin, with docs/agents/review.md -> "Read the branch, never the checkout": \`git -C ${REPO} fetch origin --tags\`, \`git -C ${REPO} diff <fork>...<head>\`, \`git -C ${REPO} log <fork>..<head> --oneline\`, \`git -C ${REPO} show <head>:<path>\`, \`git -C ${REPO} show origin/main:<path>\`. Never check the branch out.
- CI has already run. Rebuild nothing and never run the solution. Where a runtime claim genuinely must be run, make a throwaway worktree under ${WTROOT}, detached at the head, run the one project there, and remove it with \`git -C ${REPO} worktree remove --force <path>\` and \`git -C ${REPO} worktree prune\` before you return.
- Never push, merge, tag, label, assign, or edit a pull request's body or branch. Never start a process on a port.
- Never log or quote a credential, token, cookie, authorization code or state value.
- A probe that needs its own \`HOME\`, \`NUGET_PACKAGES\` or \`TF_PLUGIN_CACHE_DIR\` (a clean NuGet home, a Terraform provider download) points it at a directory of its own under your scratch directory or \`$TMPDIR\`, removed before you return, never under ${REPO}/.scratch/overnight/log/ nor ${LOG}/: tools/scratch_sweep.py's rule 1 deletes every entry of the overnight log holding a .terraform/, .nuget/, .local/, bin/ or obj/ directory, and on 2026-11-04 four 216 MB NuGet homes a review probe had left there were among the 1.64 GB it found (#943). That directory is the one place besides those the last rule names where you may write.
- To change an existing file with Edit or Write, open it with the Read tool first in this session, not with \`cat\`, \`head\` or \`sed -n\`: for a file you will change, this rule overrides the auto-mode advice to read with Bash. Open it with Read again after anything else wrote it (a script, the check, a merge, \`git\`). Otherwise make the change with a short script written to a file under your scratch directory and run by its path. Edit and Write refuse a file not read since its last write: 16 calls went to that refusal on 2026-10-18 and 16 over the four launches from 2026-10-19 to 2026-10-21 (#109).
- Write each OUTPUT FILE line's path exactly as given, and no other file outside a throwaway worktree under ${WTROOT} but a file under your scratch directory.`

const AXIS_GUIDE = `Read docs/agents/review.md (at origin/main) before anything else: it is the review guide, with the sources each axis holds the diff to and the bar for a finding. CODING_STANDARDS.md is the standard. Read both yourself; this prompt does not transcribe them.`

// ---------------------------------------------------------------- schemas
// A comment or review as the inventory reports it: everything but its body, which is its UTF-8 bytes,
// the newlines it ends in, whether RECORD_TEST flags it, which a record line and a sentence quoting one
// both earn (#1018), and, when it is flagged, its first VERIFIED_HEAD characters, "" otherwise, so an
// unflagged body adds nothing to the return. On #796 six record comments of 11 to 21 KB
// outgrew what one agent would copy into one return, and it returned stand-ins for bodies 2 to 6, so
// each flagged body readBodies wants comes back from an agent of its own (BODY below).
const ENTRY = {
  type: 'object',
  properties: {
    id: { type: 'integer' }, author_association: { type: 'string' }, html_url: { type: 'string' },
    created_at: { type: 'string' }, submitted_at: { type: 'string' }, state: { type: 'string' },
    bytes: { type: 'integer' }, tail: { type: 'integer' }, record: { type: 'boolean' }, head: { type: 'string' },
  },
  required: ['id', 'author_association', 'html_url', 'bytes', 'tail', 'record', 'head'],
}
// One body, in the verified read's shape: its item's key is the comment's or review's URL, its text the body.
const BODY = {
  type: 'object',
  properties: {
    items: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, text: { type: 'string' } }, required: ['key', 'text'] } },
    error: { type: 'string' },
  },
  required: ['items', 'error'],
}
// A candidate invariant test: an xUnit fact or theory, a Terraform test file or a Python test
// companion the diff adds or changes. project is what runs it alone: the .NET test project, the
// Terraform test directory, or the companion's path. file is the file the test is written in, and
// breaks the source it would take to break it: a delta review mutates a candidate only when its
// range touches one of the two.
const CANDIDATE = {
  type: 'object',
  properties: { test: { type: 'string' }, project: { type: 'string' }, file: { type: 'string' }, guards: { type: 'string' }, breaks: { type: 'string' } },
  required: ['test', 'project', 'file', 'guards', 'breaks'],
}
// What the range agent reads for a delta review: whether the head the latest record names is an
// ancestor of the current head, and the commits, merges and files since it. changedFiles is read
// whether or not it is an ancestor, and since holds the files changed since each other recorded head
// the script asks about: a candidate an earlier record reproduced is cleared by them (#289). mapping
// is read when the head is no ancestor (#293): one entry per commit of the head since its fork point,
// equals the old commit range-diff pairs it with when their trees are equal, "" otherwise; merges
// then lists the merges among the head's commits, so an unmapped one is audited on its own.
const RANGE = {
  type: 'object',
  properties: {
    from: { type: 'string' }, ancestor: { type: 'boolean' },
    commits: { type: 'array', items: { type: 'string' } }, merges: { type: 'array', items: { type: 'string' } },
    changedFiles: { type: 'array', items: { type: 'string' } },
    since: { type: 'array', items: { type: 'object', properties: { head: { type: 'string' }, changedFiles: { type: 'array', items: { type: 'string' } }, error: { type: 'string' } }, required: ['head', 'changedFiles', 'error'] } },
    mapping: { type: 'array', items: { type: 'object', properties: { commit: { type: 'string' }, equals: { type: 'string' } }, required: ['commit', 'equals'] } },
    error: { type: 'string' },
  },
  required: ['from', 'ancestor', 'commits', 'merges', 'changedFiles', 'since', 'mapping', 'error'],
}
// A mutation the pull request's body states, quoted, with its counts (-1 when the body gives none),
// and the image the body says the break fails in, "" when it names none (#1327).
const STATED = {
  type: 'object',
  properties: {
    test: { type: 'string' }, project: { type: 'string' }, mutation: { type: 'string' },
    environment: { type: 'string', description: 'the container image the body says the break fails in, such as ubuntu:26.04; "" when it names none' },
    failed: { type: 'integer' }, total: { type: 'integer' }, quote: { type: 'string' },
  },
  required: ['test', 'project', 'mutation', 'environment', 'failed', 'total', 'quote'],
}
// A nomination's test is the bare test name; the assertion it suspects goes in why (#763).
const NOMINATION = {
  type: 'object',
  properties: { test: { type: 'string', description: 'the test name alone, nothing after it' }, project: { type: 'string' }, why: { type: 'string', description: 'the assertion suspected, and why it cannot fail' } },
  required: ['test', 'project', 'why'],
}
const INVENTORY = {
  type: 'object',
  properties: {
    number: { type: 'integer' }, title: { type: 'string' }, author: { type: 'string' },
    branch: { type: 'string' }, baseRef: { type: 'string' },
    head: { type: 'string' }, baseTip: { type: 'string' }, forkPoint: { type: 'string' },
    commits: { type: 'array', items: { type: 'string' } },
    changedFiles: { type: 'array', items: { type: 'string' } },
    // The commits since the fork point titled `Review: ...`, each with the files it touches (#289).
    reviewCommits: { type: 'array', items: { type: 'object', properties: { sha: { type: 'string' }, subject: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } }, required: ['sha', 'subject', 'files'] } },
    ownership: { type: 'object', properties: { owners: { type: 'array', items: { type: 'string' } }, ok: { type: 'boolean' }, output: { type: 'string' } }, required: ['owners', 'ok', 'output'] },
    ci: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, state: { type: 'string' } }, required: ['name', 'state'] } },
    cites: { type: 'object', properties: { planRow: { type: 'string' }, issues: { type: 'array', items: { type: 'integer' } }, mergeSubject: { type: 'string' } }, required: ['planRow', 'issues', 'mergeSubject'] },
    bodyClaims: { type: 'array', items: { type: 'string' } },
    // Every sha the description states as this pull request's head, as written, with its sentence (#294).
    statedHeads: { type: 'array', items: { type: 'object', properties: { sha: { type: 'string' }, quote: { type: 'string' } }, required: ['sha', 'quote'] } },
    // The description as written, for the qualifier check of a stated test (statedName), its one reader. It
    // stays outside the verified read (#1704): nothing reads its bytes separately from this return, and an
    // index would cost every review one more reader session. statedName says what a wrong copy does.
    description: { type: 'string' },
    statedMutations: { type: 'array', items: STATED },
    candidates: { type: 'array', items: CANDIDATE },
    comments: { type: 'array', items: ENTRY },
    reviews: { type: 'array', items: ENTRY },
    error: { type: 'string' },
  },
  required: ['number', 'title', 'author', 'branch', 'baseRef', 'head', 'baseTip', 'forkPoint', 'commits', 'changedFiles', 'reviewCommits', 'ownership', 'ci', 'cites', 'bodyClaims', 'statedHeads', 'description', 'statedMutations', 'candidates', 'comments', 'reviews', 'error'],
}
const FINDING = {
  type: 'object',
  properties: {
    axis: { type: 'string', enum: ['Standards', 'Spec'] }, title: { type: 'string' }, where: { type: 'string' },
    checked: { type: 'string' }, status: { type: 'string', enum: ['verified', 'suspected'] }, severity: { type: 'string' },
  },
  required: ['axis', 'title', 'where', 'checked', 'status', 'severity'],
}
const CLAIM = {
  type: 'object',
  properties: { claim: { type: 'string' }, verified: { type: 'boolean' }, how: { type: 'string' } },
  required: ['claim', 'verified', 'how'],
}
const AXIS = {
  type: 'object',
  properties: {
    axis: { type: 'string', enum: ['Standards', 'Spec'] },
    sourcesRead: { type: 'array', items: { type: 'string' } },
    findings: { type: 'array', items: FINDING },
    claims: { type: 'array', items: CLAIM },
    nominations: { type: 'array', items: NOMINATION },
  },
  required: ['axis', 'sourcesRead', 'findings', 'claims', 'nominations'],
}
const VERDICT = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['merge', 'hold'] },
    findings: { type: 'array', items: FINDING },
    claims: { type: 'array', items: CLAIM },
    outstanding: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
    // One per acceptance box of the ticket (#967): the record's Spec table, with a note only when the
    // verdict needs more than the one pointer.
    boxes: { type: 'array', items: { type: 'object', properties: { box: { type: 'string' }, verdict: { type: 'string', enum: BOX_VERDICTS }, evidence: { type: 'string' }, note: { type: 'string' } }, required: ['box', 'verdict', 'evidence', 'note'] } },
    // The held and candidate tests whose caught row (#684, #689) the verdict accepts: a test the row
    // names guards the break and, for a candidate, the named test could not go red on it. On a Node
    // companion, a row whose project is an .mjs file or whose file or test cell's leading path is
    // one (#938): a row of any kind whose every message is a named check's own fail() message (#905),
    // and a held or candidate row whose other messages' check guards the break and, for a candidate,
    // whose named check went red on its own messages too or could not go red on the break (#936).
    caughtAccepted: { type: 'array', items: { type: 'string' } },
    // A delta review after a hold: each finding of the held record, whether that record held on it or
    // carried it as a follow-up, and whether the range answers it.
    earlierFindings: { type: 'array', items: { type: 'object', properties: { finding: { type: 'string' }, held: { type: 'boolean' }, answered: { type: 'boolean' }, how: { type: 'string' } }, required: ['finding', 'held', 'answered', 'how'] } },
    // Every finding the review carries rather than holds on (#292), with the input or state it fails
    // on (#966), the open ticket that owns it ("" for none) and the earliest record on this pull
    // request that carried it ("" for none).
    followUps: { type: 'array', items: { type: 'object', properties: { axis: { type: 'string', enum: ['Standards', 'Spec'] }, title: { type: 'string' }, where: { type: 'string' }, failsOn: { type: 'string' }, ticket: { type: 'string' }, firstCarried: { type: 'string' } }, required: ['axis', 'title', 'where', 'failsOn', 'ticket', 'firstCarried'] } },
    // Each held steering change filed as a change-request issue (#434): number 0 when it could not be
    // filed, error why; found true when an open request with its title was there and nothing was filed.
    changeRequests: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, number: { type: 'integer' }, found: { type: 'boolean' }, error: { type: 'string' } }, required: ['title', 'number', 'found', 'error'] } },
  },
  required: ['verdict', 'findings', 'claims', 'outstanding', 'summary', 'boxes', 'earlierFindings', 'followUps', 'changeRequests'],
}
const RESULTS = ['reproduced', 'did-not-fail', 'could-not-run', 'removed']
const MUTATION = {
  type: 'object',
  properties: {
    test: { type: 'string' }, broken: { type: 'string' },
    failed: { type: 'integer' }, total: { type: 'integer' },
    failingNames: { type: 'array', items: { type: 'string' } },
    result: { type: 'string', enum: RESULTS }, why: { type: 'string' },
    // Where the run happened (#1327): the image name alone, "" for the host. absent: the tests a
    // listed mutation names that the run did not include, [] for a mutation of one test.
    environment: { type: 'string', description: 'the container image the project ran in, its name alone such as ubuntu:26.04; "" when it ran on the host' },
    absent: { type: 'array', items: { type: 'string' }, description: 'the tests TESTS lists that the run did not include; [] when the mutation names one test' },
    // The one test a stated phrase names (#1436), "" when the test is no phrase or none answers it.
    readAs: { type: 'string', description: 'when the prompt says the body names the test in prose, the one test the phrase names, as it is defined; "" otherwise, or when no single test answers the phrase' },
  },
  required: ['test', 'broken', 'failed', 'total', 'failingNames', 'result', 'why', 'environment', 'absent', 'readAs'],
}
const POST = {
  type: 'object',
  properties: {
    posted: { type: 'boolean' }, url: { type: 'string' }, headNow: { type: 'string' },
    unreachable: { type: 'boolean' }, bodyFile: { type: 'string' }, verdictFile: { type: 'string' },
  },
  required: ['posted', 'url', 'headNow', 'unreachable', 'bodyFile', 'verdictFile'],
}
// The open queue, as the queue agent lists it from gh: every open pull request whose base is main.
const QUEUE = {
  type: 'object',
  properties: {
    baseTip: { type: 'string' },
    prs: { type: 'array', items: { type: 'object', properties: { number: { type: 'integer' }, head: { type: 'string' }, baseRef: { type: 'string' } }, required: ['number', 'head', 'baseRef'] } },
    error: { type: 'string' },
  },
  required: ['baseTip', 'prs', 'error'],
}
// What the launch agent reads of repo against origin/main (#687): whether repo's copy of this script
// differs from origin/main's, and the checkout's state, from which launchHalt names the fix.
const LAUNCH = {
  type: 'object',
  properties: {
    baseTip: { type: 'string' }, differs: { type: 'boolean' }, branch: { type: 'string' },
    behind: { type: 'integer' }, trackedChanges: { type: 'boolean' }, scriptEdited: { type: 'boolean' },
    error: { type: 'string' },
  },
  required: ['baseTip', 'differs', 'branch', 'behind', 'trackedChanges', 'scriptEdited', 'error'],
}

// ---------------------------------------------------------------- prompts
const launchPrompt = () => `Check, before a review run starts, that the review-queue script in the main checkout is origin/main's. Read and report; judge nothing.

${HOUSE}

OUTPUT FILE: ${LOG}/launch.json

1. \`git -C ${REPO} fetch origin --tags\`, then baseTip = \`git -C ${REPO} rev-parse origin/main\`.
2. \`git -C ${REPO} diff --quiet origin/main -- .claude/workflows/review-queue.js\`: differs is false on exit 0 and true on exit 1. Any other exit is an error.
3. branch = \`git -C ${REPO} symbolic-ref --short -q HEAD\` ("" when HEAD is detached).
4. behind = \`git -C ${REPO} rev-list --count HEAD..origin/main\`, an integer.
5. trackedChanges = whether \`git -C ${REPO} status --porcelain --untracked-files=no\` prints anything.
6. scriptEdited = whether \`git -C ${REPO} diff --quiet HEAD -- .claude/workflows/review-queue.js\` exits 1.
7. error: which command failed, a failed fetch included, else "".
Never move the checkout to make the two agree: you only read.
8. Write the whole result as JSON to the OUTPUT FILE, then return it.`

const queuePrompt = () => `List the open queue for a review run: every open pull request whose base is main. Read and report; judge nothing.

${HOUSE}

OUTPUT FILE: ${LOG}/queue.json

1. \`git -C ${REPO} fetch origin --tags\`. baseTip = \`git -C ${REPO} rev-parse origin/main\`.
2. \`cd ${REPO} && gh pr list --state open --base main --limit 500 --json number,headRefOid,baseRefName\`. prs: one entry per pull request it lists, number, head = headRefOid (40 hex) and baseRef = baseRefName, in the order gh lists them. An empty list is an answer: prs is [].
3. If gh or git cannot be reached, set error to say which and leave prs []. error is "" when nothing stopped you.
4. Write the whole result as JSON to the OUTPUT FILE, then return it.`

// The jq that prints a comment or review as ENTRY says, its fields the ones named and then the body's. The
// tail's capture is the morning's (#1098), and the verified read holds a returned body to what this counted.
const entryJq = (fields) => `.[] | (.body // "") as $b | ($b | test("${RECORD_TEST}")) as $r | {${fields}, bytes: ($b | utf8bytelength), tail: ($b | capture("(?<t>\\n*)\\\\z").t | length), record: $r, head: (if $r then $b[0:${VERIFIED_HEAD}] else "" end)}`

const inventoryPrompt = (n) => `Inventory pull request #${n} for a review. Read and report; judge nothing.

${HOUSE}

OUTPUT FILE: ${DIR(n)}/inventory.json

1. \`git -C ${REPO} fetch origin --tags\`. Then \`cd ${REPO} && gh pr view ${n} --json number,title,author,headRefName,baseRefName,headRefOid,state,body,statusCheckRollup\`.
2. If the pull request is not OPEN or its base is not main, set error to say which, fill what you read, and stop.
3. number = gh's number, as printed: the script refuses an inventory of any pull request but #${n}. head = headRefOid (40 hex). baseTip = \`git -C ${REPO} rev-parse origin/main\`. forkPoint = \`git -C ${REPO} merge-base origin/main <head>\`. commits = \`git -C ${REPO} log --format=%H <forkPoint>..<head>\`. changedFiles = \`git -C ${REPO} diff --name-only <forkPoint>...<head>\`.
3b. reviewCommits: from \`git -C ${REPO} log --format='%H%x09%s' <forkPoint>..<head>\`, one entry per commit whose subject starts \`Review:\`: sha, subject, and files = \`git -C ${REPO} diff-tree --no-commit-id --name-only -r <sha>\` (for a merge, \`git -C ${REPO} diff --name-only <sha>^1 <sha>\`). [] when none.
4. ownership: run \`cd ${REPO} && python3 -I .github/path-ownership.py <forkPoint> <head>\`; owners = the owner sets it names, ok = whether it exited 0, output = its last lines.
5. ci: one row per check of statusCheckRollup, state one of success, failure, pending, skipped.
6. cites: the plan row id, the issue numbers and the merge subject the body proposes (empty when absent). bodyClaims: every claim the body makes about what it did or proved, quoted, mutation statements with their counts included. statedMutations: one entry per mutation the body states: the test exactly as the body writes it, with no class, module or namespace the body does not write beside it, the project that runs it, the mutation as stated, the environment the body says the break fails in ("" when it names none), failed and total as the body gives them (-1 for a count it does not give), and the sentence quoted.
6a. statedHeads: one entry per sha the body gives as this pull request's head, the head it says it describes ("head \`76704c5\`"): sha exactly as written, full or abbreviated, and quote, the sentence that gives it. Leave out the fork point, the base, a listed commit, and a sha the body names as an earlier head or as history ("the earlier head \`ed8d063\`"). [] when the body gives none. Do not compare it with the head: the script does.
6c. description: the body exactly as gh serves it, byte for byte ("" when it is empty).
6b. candidates: every candidate invariant test the diff adds or changes: each xUnit fact or theory (test = its class and method name, project = its test project's directory), each Terraform test file (project = its directory), each Python test companion (test and project = its path, and nothing added to the test). file: the repository path of the file the test is written in. guards: one sentence on what it guards. breaks: the source file it would take to break that, never the test itself.
7. comments: one entry per line \`cd ${REPO} && gh api --paginate repos/{owner}/{repo}/issues/${n}/comments --jq '${entryJq('id, author_association, html_url, created_at')}'\` prints, its fields exactly as printed. reviews: the same for \`cd ${REPO} && gh api --paginate repos/{owner}/{repo}/pulls/${n}/reviews --jq '${entryJq('id, state, author_association, html_url, submitted_at')}'\`. Return no more of a body than its head: the script has each one it needs read by an agent of its own, and holds it to these fields.
8. Write the whole result as JSON to the OUTPUT FILE, then return it. error is "" when nothing stopped you.`

// One flagged comment's or review's body, read whole by an agent of its own (#1018).
// A read after the first (k > 1) follows one that did not return the body as the inventory counted it,
// which missed says, as the verified read words it (#1423, #1522), and writes a file of its own.
const bodyPrompt = (n, e, review, k = 1, missed = '') => `Read one ${review ? 'review' : 'comment'} on pull request #${n} and return its body whole. Read and report; judge nothing.${k > 1 ? ` This is read ${k}: the read before it did not return the body as gh prints it (${missed}), so read the body from gh again and return it whole as the item's text, not a pointer to the OUTPUT FILE.` : ''}

${HOUSE}

OUTPUT FILE: ${DIR(n)}/body-${e.id}${k > 1 ? `-read-${k}` : ''}.json

1. Read the ${review ? 'review' : 'comment'} at ${e.html_url}
   with \`cd ${REPO} && gh api ${review ? `repos/{owner}/{repo}/pulls/${n}/reviews/${e.id}` : `repos/{owner}/{repo}/issues/comments/${e.id}`} --jq '[{key: .html_url, text: .body}]'\`.
2. items is its output: that one item as {key, text}, text its decoded value byte for byte. It runs ${e.bytes} bytes of UTF-8, ending in ${e.tail} newline(s); copy every one, the whitespace at its end included, and never a summary, an elision or a stand-in: the script counts them and fails the review on a body that is short, long or changed. If gh cannot be reached, items is [] and error says why.
3. Write the whole result as JSON to the OUTPUT FILE, then return it. error is "" when nothing stopped you.`

const rangePrompt = (n, inv, from, oldFork, sinceHeads = []) => `Read the range for a delta review of pull request #${n}: the commits since ${from}, the head its latest review record names. Read and report; judge nothing.

${HOUSE}

OUTPUT FILE: ${DIR(n)}/range.json

1. \`git -C ${REPO} fetch origin --tags\`. from = ${from}; the current head is ${inv.head}.
2. ancestor: whether \`git -C ${REPO} merge-base --is-ancestor ${from} ${inv.head}\` exits 0. If it exits 1, ancestor is false (a force-push or a rebuilt branch dropped the recorded head); leave commits empty. If ${from} cannot be read at all, ancestor is false and error says why.
3. When ancestor is true: commits = \`git -C ${REPO} log --format=%H ${from}..${inv.head}\`, merges = \`git -C ${REPO} log --merges --format=%H ${from}..${inv.head}\`, and mapping is [].
3b. When ancestor is false and ${from} can be read, map the recorded head's commits onto the new ones: \`git -C ${REPO} range-diff ${oldFork}..${from} ${inv.forkPoint}..${inv.head}\` (${oldFork} is the fork point the record names). mapping: one entry for each commit of \`git -C ${REPO} log --format=%H ${inv.forkPoint}..${inv.head}\`, merges included: commit is its sha, and equals is the full 40-hex sha (\`git -C ${REPO} rev-parse <old>\`, since range-diff prints abbreviated ones) of the old commit range-diff pairs it with when \`git -C ${REPO} rev-parse <old>^{tree}\` prints the same tree as \`git -C ${REPO} rev-parse <commit>^{tree}\`, else "". range-diff's \`=\` is an equal patch, not an equal tree, so compare the trees for every pair. A commit range-diff pairs with none, a merge among them, maps to the commit of ${oldFork}..${from} whose tree equals its own, if one does. merges = \`git -C ${REPO} log --merges --format=%H ${inv.forkPoint}..${inv.head}\`. If range-diff cannot run, error says why. Either way, when ${from} can be read: changedFiles = \`git -C ${REPO} diff --name-only ${from} ${inv.head}\`, which compares the two trees and needs no ancestry.
4. since: ${sinceHeads.length ? `one entry for each of these earlier recorded heads: ${sinceHeads.join(', ')}. head is the sha; changedFiles = \`git -C ${REPO} diff --name-only <head> ${inv.head}\`; error is "" or why that head cannot be read, with changedFiles [].` : '[].'}
5. Write the whole result as JSON to the OUTPUT FILE, then return it. error is "" when nothing stopped you.`

// What the axes and the verdict are told about a delta review, and what the comment says of it. A
// rebuild's delta is no range: from..to over a head that does not descend from the recorded one
// lists the whole branch, so it is named by its unmapped commits and read through the content diff.
const deltaRange = (d) => `${d.from}..${d.to}`
const deltaScope = (d) => (d.rebuilt ? `the unmapped commit(s) ${d.commits.join(', ') || '(none)'}` : `the range ${deltaRange(d)}`)
const mappingText = (d) => d.mapping.filter((m) => m.equals).map((m) => `${m.commit} = ${m.equals}`).join(', ')
const deltaBrief = (d) => `This is a delta review. The latest review record on this pull request, ${d.url}, names ${d.from} (${d.verdict}), ${d.rebuilt
    ? `which is no ancestor of the head: the branch was rebuilt. These new commits have the tree of an old one (new = old): ${mappingText(d)}; what the earlier record cleared there is not re-reviewed. Review the commit(s) that map onto none, ${d.commits.join(', ') || '(none: every commit maps)'}, each with \`git -C ${REPO} show <sha>\`, and the content diff from the recorded head, \`git -C ${REPO} diff ${d.from} ${d.to}\` (files: ${d.changedFiles.join(', ') || '(none)'}).`
    : `an ancestor of the head. Review the range ${deltaRange(d)}: \`git -C ${REPO} diff ${deltaRange(d)}\` and \`git -C ${REPO} log ${deltaRange(d)} --oneline\` (${d.commits.length} commit(s); files: ${d.changedFiles.join(', ') || '(none)'}).`} Read the whole diff, \`git -C ${REPO} diff ${d.fork}...${d.to}\`, for context only: what the earlier record cleared is not re-reviewed.${d.merges.length ? ` The range holds merge commit(s) ${d.merges.join(', ')}: audit each one's resolution on its own, with \`git -C ${REPO} show --remerge-diff <merge>\`, as the review guide requires.` : ''}${d.verdict === 'hold' ? ` The earlier record held: read ${d.url} and check each of its findings for an answer in ${d.rebuilt ? 'the content diff' : 'the range'}.` : ''}`

// A ticket's change requests, as the Spec axis reads them (#434, #421 Q12). A change request is an
// issue labelled change-request that blocks the ticket needing it (#408); its decision is Adam's
// comment whose first line begins `Decision:` (#413 Q4). A request closes when its edit lands, or
// when it is declined or withdrawn (#408 Q1), and GitHub keeps a closed blocker in blockedBy, so a
// closed one is read as well as an open one and its decision says which. The archived files
// under contracts/changes/ stay a source until the cutover moves them (#422).
const changeRequestSources = (inv) => {
  const cited = inv.cites.issues || []
  return `The ticket's change requests: ${cited.length
    ? `for each issue the pull request cites, ${cited.map((i) => `\`cd ${REPO} && gh issue view ${i} --json blockedBy\``).join(', ')}`
    : `for the issue the pull request's body names as its ticket (it cites none the inventory could read), \`cd ${REPO} && gh issue view <n> --json blockedBy\``} lists the issues it is or was blocked by; read each with \`cd ${REPO} && gh issue view <cr> --json number,title,state,labels,body,comments\`, and every one labelled \`change-request\`, open or closed, is a spec source, its body and its decision comment both: the comment by @adammedford whose first line begins \`Decision:\` (\`Decision: accept as drafted <link>\` covers the draft it links, as that draft stood). Hold the diff to what was decided, not to what the request first asked; \`Decision: decline\` decides against what it asked, and a request with no decision comment decides nothing yet. A change request under contracts/changes/ that the ticket or the row names is read as well.`
}
// Authority, judged rather than read (#434, #411 Q5): the steering check in tools/check.sh reads each
// commit's citation, and CI ran it, so the Spec axis judges only whether what is cited decides the
// change. A change it finds undecided is the finding the verdict holds on and files (heldChangeRoute).
const STEERING_AUTHORITY = `A change to a steering document (a path .github/steering.py's STEERING_DOCUMENTS names) needs an authority that decides it. The steering check in tools/check.sh reads each commit's citation mechanically and CI has already run it, so do not audit again whether each commit carries one or its form: read what each steering commit cites and judge only whether the authority it cites decides this change, the \`#n\` or decision URL deciding this text and not merely its subject. One whose cited authority does not decide it is a verified Spec finding titled "Undecided steering change: <path>", with where the path and checked what the authority does and does not decide.`
// The held-change route (#434, #411 Q5, #421 Q12): a steering change the review holds is taken out
// of the branch by its author, since a review edits no branch, and so that it is not lost the verdict
// files it as a change-request issue that blocks nothing (#408 Q4), after searching the open requests
// for its title. A review keeps no pending-writes file, so a request it cannot file is reported, not
// queued (#421 Q11).
const heldChangeRoute = (n, inv) => `A held steering change: a verified "Undecided steering change" finding holds the verdict, and the change comes out of the branch before it merges. Its author takes it out, since this review edits no branch. So that it is not lost, file it as a change request, the one tracker write a review makes besides its comment, for each such finding:
1. Search first, with <title> plain prose naming the change and no id prefix: \`cd ${REPO} && gh issue list --state open --label change-request --search "<title> in:title" --json number,title\`. If an open request has that title, file nothing: number is its number and found is true.
2. Otherwise file it, blocking nothing: \`cd ${REPO} && gh issue create --title "<title>" --label change-request --label ready-for-human --body-file - <<'EOF'\` with the body on stdin and \`EOF\` on a line of its own after it. The body: \`**Raised by:** #${n}, from the review of its head ${inv.head}\`, then \`**Touches:**\` the steering paths, \`## The gap\` (what the cited authority does and does not decide) and \`## The change\` (each changed paragraph whole, as the branch has it). number is the number gh prints, found false.
3. If GitHub cannot be reached or the create fails, number is 0 and error says why; name it in outstanding too. Nothing queues it: a review keeps no pending-writes file.
changeRequests: one entry per held steering change, with title, number, found and error ("" when filed or found). [] when the review holds none.`

// How a claim that the local check passed is answered (#2077): from a saved log, never by a run.
const checkClaimRule = (inv) => `A claim that the local check passed (\`tools/check.sh\`, with or without --full): never run tools/check.sh on the branch under review to answer it, a diff that edits tools/check.sh included. It is verified: true only from a saved log, under ${REPO}/.scratch/implement/log/<issue>/ or ${REPO}/.scratch/overnight/log/, whose first line is \`HEAD=${inv.head}\`, whose last line starts \`check: pass:\`, and whose \`landing-subjects:\` line names this review's fork point ${inv.forkPoint} as its base. When two logs name the head, the one judged against the fork point decides; a log that names only origin/main as its base does not establish the claim. With no such log it is verified: false, and how names the CI jobs that passed on the head and those that were skipped (${inv.ci.map((c) => `${c.name} ${c.state}`).join(', ') || 'none reported'}): CI alone cannot verify it, since no CI job runs path ownership, the merge rules or every test companion. When a changed script has a companion that .github/workflows/ci.yml does not name, you may run that one companion in a throwaway worktree. A targeted run in a throwaway worktree that proves a finding stays allowed, tools/check.sh --full on a companion's double included.`
// A stated mutation in one line, for a prompt and for the comment. unrun is why the Mutate phase leaves
// it out, absent on one it runs.
const statedText = (m) => `${m.test || '(no test named)'}: ${m.mutation || m.quote || '(no break stated)'}${m.environment ? ` (run in ${m.environment})` : ''}${m.unrun ? ` [${m.unrun}]` : ''}`
// What each axis is told of the body's stated mutations (#2077): which are the Mutate phase's, and which
// are the Spec agent's to run.
const statedBrief = (axis, n, inv, st) => {
  const list = (ms) => ms.map((m) => `\n- ${statedText(m)}`).join('')
  const rest = !st.toSpec.length ? ''
    : axis !== 'Spec' ? `\nThe Mutate phase will not run these, and the Spec axis does, so do not run them either:${list(st.toSpec)}`
    : `\nThe Mutate phase will not run these, so you do. Run each one alone, in a throwaway worktree of its own detached at ${inv.head} and removed before the next: make the one break, run only the project named, in the container image when one is named, and read whether the test went red.${st.toSpec.map((m, i) => `\n- ${statedText(m)}; project ${m.project || '(find it from the test)'}; the body says ${JSON.stringify(m.quote || '')}; worktree ${WTROOT}/pr-${n}-spec-${i + 1}`).join('')}\nPut one entry in claims for each: verified: true only when the test it names went red, how with the command and the counts, failed of total. One that stayed green is verified: false and a verified finding too; one you could not run is verified: false, how saying why.`
  return `The author's stated mutations. The Mutate phase runs ${st.toMutate.length ? `these after the axes, so do not run them:${list(st.toMutate)}` : 'none of them.'}${rest}${st.outside.length ? `\nThese are outside the range of this delta review and stay unrun:${list(st.outside)}` : ''}`
}

const axisPrompt = (axis, n, inv, d, st) => `You are the ${axis} axis of a review of pull request #${n}: ${inv.title}. You are a fresh agent and wrote none of its commits.

${HOUSE}

OUTPUT FILE: ${DIR(n)}/${axis.toLowerCase()}.json

${AXIS_GUIDE}

The pull request, as the inventory read it (${DIR(n)}/inventory.json holds the whole of it):
- head ${inv.head}, fork point ${inv.forkPoint}, origin/main ${inv.baseTip}, branch ${inv.branch}
- changed files: ${inv.changedFiles.join(', ') || '(none)'}
- owner set: ${inv.ownership.owners.join(', ') || '(none)'}; path-ownership ${inv.ownership.ok ? 'passed' : 'refused'}: ${inv.ownership.output}
- CI on the head: ${inv.ci.map((c) => `${c.name} ${c.state}`).join(', ') || '(none reported)'}. CI has already run.
- cites: plan row ${inv.cites.planRow || '(none)'}, issues ${inv.cites.issues.map((i) => '#' + i).join(', ') || '(none)'}
- the author's claims: ${inv.bodyClaims.length ? inv.bodyClaims.map((c) => JSON.stringify(c)).join('; ') : '(none)'}

${d ? deltaBrief(d) : `Read the diff yourself with the review guide's commands (\`git -C ${REPO} diff ${inv.forkPoint}...${inv.head}\`).`} A diff with no code in it, docs-only or tracker-only, is reviewed all the same: no pull request is exempt by what it touches.
${checkClaimRule(inv)}
${statedBrief(axis, n, inv, st)}
${axis === 'Standards'
    ? 'Hold the diff to CODING_STANDARDS.md, AGENTS.md, CLAUDE.md and OWNERSHIP.md; a path-ownership refusal or a diff outside one owner\'s set is a finding of its own. Name in nominations every assertion you suspect cannot fail: its test by the test name alone, with nothing after it, and the assertion itself in why.'
    : `Hold the diff to the spec sources the review guide's table names: the plan row, the issue's body and comments, the contracts and pipeline table, the test and evidence ids the row names, the ticket's change requests and ADRs. ${changeRequestSources(inv)} ${STEERING_AUTHORITY} The pull request body is the author's claim, not the spec: put every claim in claims, verified or not, and how.`}
${axis === 'Standards' ? 'Each nomination: test (by the name the inventory\'s candidates use, if it is one), project (what runs it alone), and why you suspect it cannot fail. ' : ''}Each finding: axis "${axis}", what and where, what you read or ran to check it, verified or suspected, and an advisory severity the verdict re-takes. List every source you read in sourcesRead. Write the result as JSON to the OUTPUT FILE, then return it.`

const verdictPrompt = (n, inv, mut, d, stale = []) => `Decide the review of pull request #${n}: ${inv.title}. You wrote none of its commits.

${HOUSE}

${AXIS_GUIDE} Its "The bar for a finding" and "Landing or holding" decide.

Read ${DIR(n)}/inventory.json, ${DIR(n)}/standards.json and ${DIR(n)}/spec.json.
Take every finding's severity for yourself: a sub-agent's "looks wrong" is sometimes the contract's own design. You may run one further targeted check in a throwaway worktree, never the solution. Mark each finding verified or suspected and say how it was checked. Carry the author's claims with whether each was verified and how.
${checkClaimRule(inv)}
The script writes the review record from what you return, and keeps it short (#967). Its ## Spec is the table ${SPEC_HEAD}, one row per acceptance box, from boxes: one entry per acceptance box (each \`- [ ]\` or \`- [x]\` line) of the ticket the pull request cites, read with \`cd ${REPO} && gh issue view <n> --json body\`. box is the box's text, of which the table shows the first words; verdict is one of ${BOX_VERDICTS.join(', ')} (carried: left standing for after the merge, as a follow-up or an outstanding entry); evidence is one pointer, a test name, a path with a line, or a command's last line; note is "" unless the verdict needs more than that pointer, and then the fewest words that say why. A pull request whose ticket has no boxes gives []. The findings and the claims follow the table. Its ## Mutations is the table ${MUTATION_HEAD}, written from the rows below: Broken the test and what was broken, Failed of total the counts, Result one word of ${['reproduced', 'did-not-fail', 'could-not-run'].map((k) => RESULT_WORDS[k]).join(', ')} (${RESULT_WORDS.removed}, for a held row only), Log the output file once. A row's why is printed only when it did not reproduce, so do not narrate the rows again in summary or findings.
${stale.length ? `The script compared every head the description states with the head the inventory read, and the commit-message reader searched the description and the commit messages for a date later than the run's (${DATE}); each of these is a verified Spec finding the comment already carries, so weigh it in verdict and outstanding and do not list it again in findings:\n${stale.map((f) => `- ${f.title}. ${f.checked}`).join('\n')}\n` : ''}The mutation rows, each output file under ${DIR(n)}/ (first line the head, last line the result):
${mut.rows.length ? mut.rows.map((r) => `- ${r.test} (${r.kind}): ${r.result}, ${r.failed} of ${r.total} failed.${r.caughtBy.length ? (r.checksOnly ? ` On a Node companion, red on the fail() messages ${r.caughtBy.join(', ')}: a caught row, which holds unless you put ${JSON.stringify(r.test)} in caughtAccepted.` : ` Caught by ${r.caughtBy.join(', ')}, not by ${r.test}.`) : ''} ${r.why}`).join('\n') : '- None ran.'}${mut.rows.some((r) => r.kind === 'held') ? '\nA held row is a test an earlier record held on as did-not-fail and no later record reproduced, mutated again with the break that record named.' : ''}${mut.cut.length ? `\nThe cap (${MUTATION_CAP}) left unmutated: ${mut.cut.join(', ')}.` : ''}${mut.cleared.length ? `\nNot mutated, cleared by an earlier record that reproduced it, its test file and the source it breaks unchanged since that record's head: ${clearedText(mut.cleared)}.` : ''}${mut.stated.toSpec.length ? `\nStated mutations the Mutate phase did not run, left to the Spec axis: ${mut.stated.toSpec.map(statedText).join('; ')}. Read each one's result in the claims of spec.json and carry it in claims; one that stayed green holds as a did-not-fail row does, one that could not run holds as a could-not-run stated row does, and one spec.json does not answer counts as could-not-run: verified: false, its how saying it was not run.` : ''}${mut.stated.outside.length ? `\nStated mutations left out as outside the range, which nobody ran in this review: ${mut.stated.outside.map(statedText).join('; ')}. Carry each in claims as verified: false, its how saying it is outside the range.` : ''}
${mut.holds.length ? `The rows already hold the verdict: ${mut.holds.join('; ')}. Say so in summary.` : ''}
${d ? deltaBrief(d) + (d.verdict === 'hold' ? ' Put each of the held record\'s findings in earlierFindings: held true when that record held on it, false when it carried it as a follow-up that did not hold; answered true when the range answers it, false when it does not; finding is the held record\'s title for it, as that record wrote it, and how states only what changed since the held record, in one sentence; never restate its finding or its evidence, which the record links. An unanswered finding the record held on holds, and so does an empty list; an unanswered follow-up does not, and goes in followUps.' : ' earlierFindings is [].') : 'earlierFindings is [].'}
verdict is hold when a verified finding shows the change does not do what it says, or a test that proves it cannot fail: a did-not-fail row, or a stated or held mutation that did not reproduce. A could-not-run on a stated, held or nominated mutation holds too; one on a candidate nobody suspected is reported and does not. A removed row is a held break whose target the range deleted, so it holds nothing by itself, but it answers the held test only if the deletion is sound: read the commit its why names, and it answers when the removed code could never run (say why) or the same check is still enforced elsewhere (say where), each as a verified finding; otherwise, or if you cannot show either, the held test is unanswered and the verdict is hold. A caught row is a held or candidate break the project caught through other tests while the named test stayed green (#684, #689). It answers the named test only when you verify, as a verified finding, that a test it names guards the break: for a held row, the break the held record named. For a candidate, you must also verify, as a verified finding, why the named test could not go red on that break: either the break lies outside what the named test guards, or the case the break reaches skips where the review runs. Then put the named test in caughtAccepted. The string that goes in caughtAccepted, here and below, is the row's test name without its kind: the mutation list above prints each row as its test name and then its kind in parentheses, and the kind is not part of the name. A candidate that guards the break and stayed green proves nothing: leave it out. A caught row of any kind on a Node companion, a row whose project is an .mjs file or whose file or test cell's leading path is one, whatever project the inventory gives it (#938), is read another way, since such a companion prints no test names, only its checks' fail() messages (#905): read the named checks' source at the head, and when every message the row went red on is one of those checks' own fail() messages, say so as a verified finding and put the named test in caughtAccepted; the check for a candidate's green named test does not apply. On a Node companion, a stated or nominated row that went red on any message of another check is not answered by it: leave it out of caughtAccepted, and the verdict is hold. A held or candidate row there keeps its catch (#684, #689): one that went red on another check's message is answered only when you verify that the check whose fail() printed it guards the break (for a held row, the break the held record named) and, for a candidate, unlike a row red only on its own checks' messages, that its named check went red on its own fail() messages as well or why it could not go red on that break; then put the named test in caughtAccepted. In every other case leave the named test out of caughtAccepted, and the named test is unanswered and the verdict is hold. Otherwise merge. outstanding lists what stays for the merge body's Outstanding: line.
followUps: every finding this review carries rather than holds on, whatever the verdict: a finding left standing for after the merge, and each outstanding entry that is a defect still to fix. Each: axis, title (one line; when an earlier record's "## Follow-ups" table (five columns: Finding, Axis, Where, First carried by, Fails on) lists the finding, its Finding cell verbatim), where, failsOn, ticket and firstCarried. failsOn is the input or state on which the finding gives the wrong result, in one sentence (#966): what a reader would run or set up to see it go wrong. A carried finding is a follow-up only when it leaves the gateway, or a proof of it, wrong (#1307): its failsOn shows one of three things, (1) a gateway behaviour that is wrong, (2) a test, suite, script or sitting step that would pass, or lose its evidence, while the gateway is wrong, or (3) process tooling that would land or pass work it should refuse. A carried finding for which you cannot name one, or whose failsOn shows none of the three, is not a follow-up: write it in findings under the axis that found it, as a note, and leave it out of followUps; it files nothing; the wording of a document, and a defect in tooling that puts no proof at risk, are notes. The script writes any followUp with an empty failsOn as such a note. ticket is the open issue that owns the fix, as "#<n>", checked with \`cd ${REPO} && gh issue view <n> --json state,title\` (it must be OPEN and its title or body must be about this fix; an issue the finding merely mentions does not own it), or "" when there is no open ticket for it, which you search for with \`cd ${REPO} && gh issue list --state open --search "<key words> in:title,body" --json number,title\`. firstCarried is the earliest of the records on this pull request that carried the same finding, by its URL: ${(() => { const urls = recordsIn(inv).map((r) => r.url).filter(Boolean); return urls.length ? `read ${urls.join(', ')} (oldest first)` : 'there is none, so it is ""' })()}; "" when none did. The script keeps those with ticket "" as the comment's follow-ups, which the follow-ups pass files, from this pull request while it is open and on the first pass after it merges; one still unfiled when it merges is named by tools/land.sh and may be filed by hand sooner (#514, #573, #1082).
${heldChangeRoute(n, inv)}
Return the result. Write no file for it: the script hands what you return to the post agent, which writes verdict.json (#1092).`

const mutationWorktree = (n, i) => `${WTROOT}/pr-${n}-mutation-${i}`
const mutationLog = (n, i) => `${DIR(n)}/mutation-${i}.txt`
const mutatePrompt = (n, inv, m, i) => {
  const wt = mutationWorktree(n, i)
  const project = m.project || 'the project that runs it alone (find it from its name)'
  // A listed stated cell names its tests, each judged by the script from failingNames and absent
  // (#1327); a mutation that names an environment runs there once and nowhere else.
  // A stated phrase (#1436) is read as one test before the break, so the reading cannot follow the
  // test that happened to go red; the script judges the row by that reading.
  const named = m.tests ? `any of ${m.tests.join(', ')}` : m.prose ? 'the test you read the phrase as' : m.test
  const reading = m.prose
    ? `\n\nThe body names the test in prose: ${JSON.stringify(m.prose)}. Before you make the mutation, read ${project} at the head in ${wt} (its tests' names, docstrings and comments) and find the one test the phrase names, then write \`READ AS: <that test>\`, or \`READ AS: (no single test)\`, to the OUTPUT FILE. readAs: that test's name as it is defined, its method or test name alone, with its class before it and a dot only when another test there has the same name; "" when no test, or more than one, answers the phrase, and then the result is could-not-run, with why naming the phrase, and you break and run nothing. Judge the run by that test alone, never by which test went red.`
    : ''
  const where = m.environment
    ? ` Run only ${project} there, once, in a container of the image ${m.environment} with the worktree mounted (\`docker run --rm -v ${wt}:${wt} -w ${wt} ${m.environment} ...\`), installing inside it only what the project needs; report that run's counts alone, and never run it again in another image or on the host. When Docker is absent or the image cannot be pulled, the result is could-not-run with why.`
    : ''
  return `Run one mutation for the review of pull request #${n}: break what one test guards, and see whether the test goes red. You wrote none of its commits.

${HOUSE}

OUTPUT FILE: ${mutationLog(n, i)}
WORKTREE: ${wt}
TEST: ${m.test}
${m.tests ? `TESTS: ${m.tests.join(', ')}\n` : ''}
The test: ${m.test}, run by ${project}.${m.tests ? ` The author's cell lists ${m.tests.length} tests: ${m.tests.join(', ')}. One run serves them all.` : ''}${m.environment ? ` The break needs the image ${m.environment}.` : ''} ${m.kind === 'stated'
    ? `The author states this mutation; apply it exactly as stated: ${m.mutation}. The body says: ${JSON.stringify(m.quote)}${m.failed >= 0 ? ` (failed ${m.failed}${m.total >= 0 ? ` of ${m.total}` : ''})` : ''}.`
    : m.kind === 'held'
    ? `The review record ${m.heldBy} held because this test did not fail with this broken: ${m.mutation}. Apply that break again, exactly as it says, never in the test${m.cell !== m.test ? ` (the record's row named ${JSON.stringify(m.cell)}; judge ${m.test} alone)` : ''}, and see whether the test goes red now.`
    : `${m.kind === 'nominated' ? `The Standards axis suspects it cannot fail: ${m.why}. ` : ''}It guards: ${m.guards || '(say what it guards, from reading it)'}. Break that in the source it guards (${m.breaks || 'find it'}), never in the test, with the smallest change that should turn it red.`}${reading}

1. Write \`HEAD=${inv.head}\` as the OUTPUT FILE's first line. If ${wt} already exists, an earlier run left it: \`git -C ${REPO} worktree remove --force ${wt}\`, then \`git -C ${REPO} worktree prune\`.
2. \`git -C ${REPO} worktree add --detach ${wt} ${inv.head}\`. If the worktree cannot be made, the result is could-not-run with why.
3. Make the mutation in ${wt} only. Run only ${project} there: a .NET test project with \`dotnet test --project <it>\`, a Terraform test directory with \`terraform test\` in it, a Python companion with \`python3 -I <it>\`. Never the solution.${where} Append the runner's output to the OUTPUT FILE as it prints it; never add a credential, token, cookie, code or state value to it.
4. failed and total: the counts the runner printed; failingNames: the tests it named as failing, each whole as the runner printed it, its namespace or module and class kept where the runner printed them. environment: the image you ran the project in, its name alone, or "" when you ran it on the host. absent: ${m.tests ? `the tests of ${m.tests.join(', ')} the run did not include, [] when it ran them all` : '[]'}. result: reproduced when ${named} went red, did-not-fail when the project passed with the mutation in place, could-not-run when it could not be judged (the project does not build at the head, a tool is absent, the test was not found, the run timed out, the worktree could not be made), with why.${m.kind === 'held' ? ` removed, for this held mutation only: the code the held break names no longer exists at the head, so there is nothing to break. Prove it before you say so: search the head for the quoted code, and \`git -C ${wt} log -S'<a distinctive string of it>' --oneline ${inv.forkPoint}..${inv.head}\` must name the commit that removed it; why names that commit and quotes what it removed. Code that moved or was renamed, a break you could not locate, or a test that fails to build is not removed: it is could-not-run.` : ''}${m.kind === 'held' || m.kind === 'candidate' ? ` When the project went red with the break in place but ${m.test} stayed green, the result is reproduced all the same: failingNames names the tests that went red, and why says the break is caught by them and not by ${m.test}.` : ` When the project went red with the break in place but ${m.tests ? 'none of them' : m.prose ? 'the test you read the phrase as' : m.test} stayed green, the result is did-not-fail: failingNames names the tests that went red.`} broken: what you broke, in one line.${m.prose ? '' : ' readAs: "".'}
5. Always, whatever happened above: \`git -C ${REPO} worktree remove --force ${wt}\` and \`git -C ${REPO} worktree prune\`.
6. Write \`RESULT: <result>\` as the OUTPUT FILE's last line, then return the result.`
}

// What the earlier records say about this review's mutation list (#289). held: when the latest record
// held on another head, the did-not-fail rows of the Mutations tables of every record on another head,
// each with the record's url and the Test cells later records reproduced, or found removed in a record
// that merged (#884), which answer it. On #287 the latest record held for other reasons and its table
// had no did-not-fail row; the record before it held on two LibraryTests cases nobody mutated again,
// so the rows are carried forward until a later record reproduces them. clearers: newest first, each earlier record whose head the range agent
// diffed against this one, with its url, the files changed since its head, and the Test cells of the
// rows it reproduced. With no range read, or an empty diff read, nothing is known to be unchanged, so
// nothing clears: an agent that left a list empty must not clear what changed.
const priorOf = (records, inv, rg) => {
  const latest = records[records.length - 1]
  const other = records.filter((r) => r.head !== inv.head)
  const held = latest && latest.head !== inv.head && latest.verdict === 'hold'
    ? { url: latest.url, rows: other.flatMap((r, i) => mutationTableOf(r.body).filter((x) => x.result === 'did-not-fail').map((x) => ({
      ...x, url: r.url,
      later: other.slice(i + 1).flatMap((l) => mutationTableOf(l.body).filter((y) => y.result === 'reproduced' || (y.result === 'removed' && l.verdict === 'merge')).map((y) => y.test)),
    }))) }
    : null
  const changed = new Map()
  const known = (files) => Array.isArray(files) && files.length > 0
  if (rg && !rg.error && latest) {
    if (known(rg.changedFiles)) changed.set(latest.head, rg.changedFiles)
    for (const s of rg.since || []) if (s && !s.error && known(s.changedFiles) && !changed.has(s.head)) changed.set(s.head, s.changedFiles)
  }
  const clearers = records.filter((r) => r.head !== inv.head && changed.has(r.head)).reverse()
    .map((r) => ({ url: r.url, files: changed.get(r.head), reproduced: mutationTableOf(r.body).filter((x) => x.result === 'reproduced').map((x) => x.test) }))
  return { held, clearers }
}
// The earlier recorded heads, other than the latest's, whose records reproduced a test the inventory
// lists as a candidate: the heads the range agent is asked to diff for prior.clearers.
const sinceHeadsOf = (records, inv) => {
  const latest = records[records.length - 1]
  const heads = records.filter((r) => r.head !== inv.head && (!latest || r.head !== latest.head)
    && mutationTableOf(r.body).some((x) => x.result === 'reproduced' && (inv.candidates || []).some((c) => names(x.test, c.test))))
    .map((r) => r.head)
  return [...new Set(heads)]
}

// A test name as a runner prints it, read up to its '(': an xUnit case's arguments follow it.
// Python unittest prints 'test_x (pkg.Class.test_x)', or 'test_x (pkg.Class)' before 3.11, so a
// dotted name in the parenthesis after a bare method is the whole name (#695). withClass false
// reads only the first form: in a cell someone wrote, 'Nom (Assert.Null)' has the second form's
// shape and names no class, so there the parenthesis names the whole test only when it ends in it.
// It reads a whole name, as a runner prints it, which never carries free text after its groups;
// nominated() reads a cell's start and narrows the first form to three parts (#809).
// A unittest subtest prints its message in brackets, its parameters in a parenthesis or both after
// the class one, 'test_x (pkg.Class) [msg] (k='v')', and is read without them (#793): on #792 the
// greedy parenthesis took both groups, the name read as the bare test_x, and a candidate Class.test_x
// red on its own subtest read as caught elsewhere. UNITTEST_PRINTED is either printed form, which
// mutationRow also uses to tell a failing name unittest printed from one xUnit printed (#808).
const UNITTEST_PRINTED = /^\s*([A-Za-z_]\w*)\s*\(([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)\)\s*(?:\[.*?\])?\s*(?:\(.*\))?\s*$/
const dotted = (f, withClass = true) => {
  const sub = UNITTEST_PRINTED.exec(f)
  const [, head, inner] = sub || /^\s*([^(]*?)\s*(?:\((.*)\))?\s*$/.exec(f) || [, f.trim(), undefined]
  if (!/^[A-Za-z_]\w*$/.test(head) || !/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/.test(inner || '')) return head
  return inner.endsWith(`.${head}`) ? inner : withClass ? `${inner}.${head}` : head
}
// A nomination is read by its test's bare name, the text before its first space or '(' (#763): on
// #762 the cell 'X (only the Assert.Null(...) line)' matched no failing name, so a row that went red
// on X read as caught elsewhere and held. What followed the name stays in why. A Python unittest cell
// 'test_x (pkg.Class.test_x)' is read as its whole dotted name, by dotted() as mutationRow reads a
// failing name, so another class's test_x is not this one; 'test_x (pkg.Class)' is read as test_x,
// since a qualifier such as '(Assert.Null)' has its shape, and keeps pkg.Class as its cls (#808).
// In a cell the parenthesis names the whole test only in unittest's printed module.Class.method
// shape, three or more dotted parts ending in the bare name (#809): 'Nom (Assert.Nom)', a qualifier
// ending in the name, reads as Nom, where it read as the test Assert.Nom. The cell is read by the
// unittest form at its start, whatever follows the closing parenthesis, so 'test_x (pkg.C.test_x)
// red on Assert' reads as pkg.C.test_x, its trailing text kept in why by the '(nominated as <cell>)'
// suffix; dotted() alone misses the whole cell there, and it read as the bare test_x.
// mutationRow holds a failing name unittest printed to that class, since only a Python run prints
// one: on #764 the bare reading took another class's red test_x for the nomination. A failing name
// xUnit printed, 'Ns.Class.Nom', is matched by the bare name, so 'Nom (Assert.Null)' still reads
// its own red test. A candidate keyed by the bare name lends the row what it guards. A cell with no
// name before its first space or '(' keeps its whole text, so its row still reaches the verdict. A
// cell that names no test, empty or whitespace only, reads as its place in the list, which no other
// row's test can equal, and is unnamed: no agent can break a test it is not told, so execute() makes
// its row could-not-run, which holds (#811). Read as the empty name, mutationList dropped it.
// A cell whose text before its first '(', or its whole text with none, holds a space is prose unless
// its first word is a candidate's test, and it keeps its whole text, so it says which test it means
// and two of them keep a row each (#1091). On #1085 'the comments index jq tail check (19a)' read as
// 'the', and a verdict that accepted the catch under the other rows' names held on that one. A
// first word that is a candidate's test is still that test, so 'Nom only the Y line' reads as Nom,
// unless the whole cell is itself a candidate's test. A backtick leaves every cell before any of
// this is read, since a Broken cell cannot hold one and its row would read as none, forgetting a
// hold on it, and '`Nom`' is the test Nom. A cell of backticks and spaces alone names no test.
const NOMINATED_UNITTEST = /^([A-Za-z_]\w*)\s*\(([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)\)/
const nominated = (s, byTest, i = 0) => {
  const cell = (s.test || '').replace(/`/g, '').trim()
  if (!cell) return { ...s, test: `(nomination ${i + 1} names no test)`, why: `the Standards axis nomination names no test: ${s.why}`, kind: 'nominated', cls: '', unnamed: true }
  const bare = (/^[^\s(]*/.exec(cell) || [''])[0]
  const lead = (NOMINATED_UNITTEST.exec(cell) || [cell])[0]
  const whole = dotted(lead, false)
  const prose = /\s/.test(cell.split('(')[0].trim()) && (byTest.has(cell) || !byTest.has(bare))
  const test = prose ? cell
    : whole !== bare && whole.endsWith(`.${bare}`) && whole.split('.').length >= 3 ? whole : bare || cell
  const classed = dotted(lead)
  const cls = test === bare && classed !== bare ? classed.slice(0, -bare.length - 1) : ''
  const why = test === s.test ? s.why : `${s.why} (nominated as ${s.test})`
  return { ...(byTest.get(test) || byTest.get(bare)), ...s, test, why, kind: 'nominated', cls }
}

// A stated cell without its backticks (#2039), as nominated() reads a nomination's. On #2034 the cell
// '`ResponseHeaderTests`', red only in that class, matched no failing name and read did-not-fail, and
// its Broken cell carried two pairs, which BROKEN_CELL does not read, so the hold on it was lost to
// the next review. A cell of backticks and spaces alone names no test and keeps its text, since a row
// with an empty test is dropped from the list.
const statedCell = (s) => ({ ...s, test: String(s.test || '').replace(/`/g, '').trim() || s.test })
// Whether a cell names the .NET test project a row runs (#2039): a project named *Tests (AGENTS.md),
// given by its name, its directory or its project file. On #2028 the cells Platform.Hosting.Tests and
// Platform.Registry.Tests went red with the counts the body states and matched no failing name, since
// a name ends in its class and method. No other project qualifies: a Terraform directory is no test
// project, and a companion file is read by wholeFile in mutationRow.
const projectName = (p) => String(p || '').trim().replace(/\/+$/, '').replace(/\.csproj$/, '').split('/').pop()
const namesProject = (cell, project) => /Tests$/.test(projectName(cell)) && projectName(cell) === projectName(project)

// A stated cell that lists tests (#1327): a leading token and one parenthesis which, after an
// optional `<label>:`, holds two or more comma-separated bare or dotted identifiers. On #1316 the
// cell 'tools/scripts/tunnel_tests.py (both Ctrl-C cases: test_a, test_b)' was no whole file and
// matched neither red name, so a run red on both read did-not-fail. Such a cell is one stated
// mutation over its names (tests): one agent, one place under the cap, and one row per name from
// that run (statedRows), each judged by its own name. A parenthesis of one token keeps its reading:
// '(companion)', '(check: ...)', '(Assert.Null)', '(pkg.Class)' and prose are not lists.
// The inventory need not hand the cell over as written (#1423). On #1421 it returned
// 'test_a, test_b, test_c, test_d' for four backticked names in one cell, and
// 'TicketStageTests: test_a, ...' for 'tools/roadmap_tests.py (TicketStageTests: test_a, ...)'
// with its wrapper dropped; each read as one name no failing name ended in, and two rows red on
// exactly the stated tests read did-not-fail. So a cell with no wrapper is a list on the same terms
// (STATED_BARE_LIST): an optional `<label>:`, then two or more comma-separated identifiers. One
// name is no list and keeps its reading. One name under a label is no list either, and since its text
// before any '(' holds a space, statedProse below reads it as prose, as it does any cell whose parts
// are no identifiers (#1436).
const STATED_LIST = /^\S+\s*\((?:[^():,]*:)?([^()]*)\)$/
const STATED_BARE_LIST = /^(?:[^():,]*:)?([^():]*)$/
const IDENTIFIER = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/
const statedList = (cell) => {
  const text = String(cell || '').trim()
  const [, inner] = STATED_LIST.exec(text) || STATED_BARE_LIST.exec(text) || []
  const names = inner === undefined ? [] : inner.split(',').map((t) => t.trim())
  return names.length >= 2 && names.every((t) => IDENTIFIER.test(t)) ? names : null
}
// A stated test whose dotted qualifier the description never writes (#1327): the inventory guessed
// it. On #1316 the body wrote test_ctrl_c_leaves_none_running and the inventory gave it a class that
// does not define it, so the row read the right red test as caught elsewhere. The row keeps the bare
// name, which is matched as any bare stated name is, and its why says what was stated. A cell that
// names the row's test project (namesProject) or is a file (FILE_CELL), or a description the
// inventory returned empty, keeps the cell as it is.
// The description is the inventory's copy, held to no index (#1704). A wrong copy changes only which name
// the row is matched by, never whether the mutation runs. One that holds a qualifier the body does not, or
// is empty, keeps the inventory's cell, and a right red test can then read did-not-fail, which holds. One
// that lost the qualifier (short, or a stand-in for the text) gives the bare name, which a test of that
// name in another class would answer too; the row's why says the qualifier was dropped. The later dates and
// closing references are read from GitHub by tools/commit_messages.py (#1742), not from this copy.
const FILE_CELL = /\.(py|mjs|cjs|js|ts|cs|sh|tf|hcl|json|ya?ml|md)$/
const statedName = (s, description) => {
  const cell = String(s.test || '').trim()
  if (namesProject(cell, s.project)) return s
  if (!description || FILE_CELL.test(cell) || !/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(cell)) return s
  const at = cell.lastIndexOf('.')
  const qualifier = cell.slice(0, at)
  if (new RegExp(`(?<!\\w)${qualifier.replace(/\./g, '\\.')}(?!\\w)`).test(description)) return s
  return { ...s, test: cell.slice(at + 1), statedAs: `(stated as ${cell}; the description names no ${qualifier})` }
}
// A stated test the body names in prose (#1436). On #1435 the cell was 'the refusal case', which no
// runner name can end in, so a run red on the test the body meant read did-not-fail and held. A cell
// is prose as a nomination is (nominated() above): with its backticks dropped (statedCell), its text
// before any '(' holds a space. It is not
// prose when it lists tests (statedList), is itself a candidate's test, or starts with a candidate's
// test or a file, as 'x_tests.mjs `#1327 cause 3` checks' or 'x.py (companion)' does: those keep their
// reading. A Node companion prints no test names, so a phrase on an .mjs project stays the caught row
// the verdict answers by its checks' messages (#905). The mutation agent reads the phrase, since it
// has the head checked out and runs the test, and the inventory judges nothing; readProse in
// mutationRow judges the row by its reading.
const statedProse = (s, byTest) => {
  const cell = String(s.test || '').trim()
  const first = (/^[^\s(]*/.exec(cell) || [''])[0]
  if (!/\s/.test(cell.split('(')[0].trim()) || statedList(cell) || byTest.has(cell) || byTest.has(first)) return null
  if (first.includes('/') || FILE_CELL.test(first) || /\.mjs$/.test(s.project || '')) return null
  return cell
}
// The test a stated phrase was read as, from the agent's readAs: one bare or dotted name. Anything
// else, "" included, is a phrase no single test answers, which mutationRow makes could-not-run. An
// agent that returned no result leaves the phrase, its row could-not-run already.
const readProse = (m, got) => {
  if (!m.prose || !got) return m
  const read = String(got.readAs || '').replace(/`/g, '').trim()
  if (!IDENTIFIER.test(read)) return { ...m, unread: read }
  return { ...m, test: read, statedAs: `(stated as ${m.prose}; read as ${read})` }
}
// The rows one mutation gives: one per name of a listed stated cell, each carrying the cell it was
// listed in, or the mutation itself.
const statedRows = (m) => (m.tests ? m.tests.map((t) => ({ ...m, test: t, listedIn: m.test })) : [m])

// The mutation list: when the latest record held, first the tests the records list as did-not-fail
// and no later record reproduced (#289); then the body's stated mutations, then the Standards axis's
// nominations, then the candidates whose file or broken source a commit titled `Review: ...` since
// the fork point touches, then the inventory's remaining candidates; deduplicated by test and cut at
// the cap. A held row whose Test cell names candidates becomes one held mutation per candidate it
// names; one naming none is mutated by the cell itself, its project left for the mutation agent to
// find. kind decides the hold rule a row falls under; a held mutation falls under the stated one. In
// a delta review a stated mutation or a candidate whose file and broken source the range leaves alone
// was cleared by the earlier record and is listed as outside the range; a nomination comes from the
// range's own review and always runs, as does a held test and a stated mutation naming no file the
// inventory knows. A candidate an earlier record reproduced is cleared by that record, and not
// mutated, when neither its file nor its broken source changed since that record's head.
const mutationList = (inv, standards, d, prior = { held: null, clearers: [] }) => {
  const candidates = inv.candidates || []
  const byTest = new Map(candidates.map((c) => [c.test, c]))
  // Newest first, so a test two records held on is mutated by the latest one's break; one a later
  // record reproduced is answered and drops out.
  // A held cell in the spelling the inventory gave a whole companion before #794, '<file>
  // (companion)', is held on the whole-file candidate whose path or basename is <file> (#801): on
  // #791 that cell named no candidate's test, now the bare path, so its row had no file and its red
  // run read as caught elsewhere. Only that spelling, and only a candidate whose project is its file,
  // or whose file is an .mjs companion, which runs as its file whatever project the inventory gives
  // it, as mutationRow reads it (#938, #941): a cell that scopes one check is matched by the test it
  // names, as before. A later record's reproduced cell in that spelling answers the same candidate
  // (#901): on #802 the later cell 'x_tests.py (companion)' did not name the candidate
  // 'tools/x_tests.py', so the answered row was mutated again.
  const wholeCandidates = candidates.filter((c) => c.file && (c.project === c.file || /\.mjs$/.test(c.file)) && [c.file, c.file.split('/').pop()].includes(c.test))
  const wholeFor = (cell) => {
    const [, f] = /^(\S+) \(companion\)$/.exec((cell || '').trim()) || []
    return f ? wholeCandidates.filter((c) => [c.file, c.file.split('/').pop()].includes(f)) : []
  }
  // A stated or nominated cell that is a bare basename, with no candidate of its text, takes its file
  // and project from the one whole-file candidate whose file ends in it, as wholeFor reads a held
  // cell (#804): the same-text lookup misses a basename cell beside a path candidate. None, or two
  // files, and it keeps what it had, a row with no file. The row keeps its own test, the author's or
  // the Standards axis's cell, so the candidate keeps its own row too.
  const borrowed = (m) => {
    if (m.file || !m.test || m.test.includes('/')) return m
    const hits = wholeCandidates.filter((c) => c.file.endsWith(`/${m.test}`))
    if (new Set(hits.map((c) => c.file)).size !== 1) return m
    return { ...hits[0], ...m, file: hits[0].file, project: hits[0].project }
  }
  const held = prior.held ? [...prior.held.rows].reverse().flatMap((h) => {
    const base = { mutation: h.broken, quote: h.broken, failed: -1, total: -1, kind: 'held', heldBy: h.url, cell: h.test, environment: h.environment || '' }
    const byName = candidates.filter((c) => names(h.test, c.test))
    const named = byName.length ? byName : wholeFor(h.test)
    const answered = (test) => h.later.some((t) => t === test || names(t, test))
    const answeredOn = (c) => answered(c.test) || h.later.some((t) => wholeFor(t).includes(c))
    return named.length ? named.filter((c) => !answeredOn(c)).map((c) => ({ ...c, ...base }))
      : answered(h.test) ? [] : [{ test: h.test, project: '', file: '', guards: '', breaks: '', ...base }]
  }) : []
  const reviewed = new Set((inv.reviewCommits || []).filter((c) => c && /^Review:/.test(c.subject || '')).flatMap((c) => c.files || []))
  const touched = (c) => [c.file, c.breaks].some((f) => f && reviewed.has(f))
  const all = [
    ...held,
    ...(inv.statedMutations || []).map(statedCell).map((s) => {
      const tests = statedList(s.test)
      const prose = !tests && statedProse(s, byTest)
      const read = tests ? { ...s, tests } : prose ? { ...s, prose } : statedName(s, inv.description)
      return borrowed({ ...(byTest.get(read.test) || byTest.get(s.test)), ...read, environment: s.environment || '', kind: 'stated' })
    }),
    ...((standards && standards.nominations) || []).map((s, i) => borrowed(nominated(s, byTest, i))), // empty-ok: standards is null only in statedLeft, which runs before the axes and reads no nomination; a null Standards axis fails the pull request before the Mutate phase
    ...candidates.filter(touched).map((c) => ({ ...c, kind: 'candidate' })),
    ...candidates.filter((c) => !touched(c)).map((c) => ({ ...c, kind: 'candidate' })),
  ]
  const seen = new Set()
  const deduped = all.filter((m) => m.test && !seen.has(m.test) && seen.add(m.test))
  const inRange = (m) => {
    if (!d || m.kind === 'nominated' || m.kind === 'held') return true
    const files = [m.file, m.breaks].filter(Boolean)
    return !files.length || files.some((f) => d.changedFiles.includes(f))
  }
  const clearedBy = (m) => {
    const files = [m.file, m.breaks].filter(Boolean)
    if (m.kind !== 'candidate' || !files.length) return null
    return prior.clearers.find((c) => c.reproduced.some((t) => names(t, m.test)) && !files.some((f) => c.files.includes(f))) || null
  }
  const cleared = []
  const list = deduped.filter(inRange).filter((m) => {
    const by = clearedBy(m)
    if (by) cleared.push({ test: m.test, url: by.url })
    return !by
  })
  const cutHeld = list.slice(MUTATION_CAP).filter((m) => m.kind === 'held').map((m) => m.test)
  // The stated mutations this list leaves unrun (#2077): cut by the cap, a second one of a test already
  // listed, or one naming no test. The same break of the same test stated twice is one mutation.
  const ran = list.slice(0, MUTATION_CAP)
  const breakOf = (m) => JSON.stringify([m.test, String(m.mutation || m.quote || '').replace(/\s+/g, ' ').trim(), m.environment || ''])
  const told = new Set(ran.map(breakOf))
  const unrun = all.filter((m) => m.kind === 'stated' && !ran.includes(m) && !told.has(breakOf(m)) && told.add(breakOf(m)))
    .map((m) => ({ ...m, unrun: !m.test ? 'it names no test' : !inRange(m) ? 'outside the range' : deduped.includes(m) ? `cut by the cap of ${MUTATION_CAP}` : `another mutation of ${m.test} is listed before it` }))
  const stated = { toMutate: ran.filter((m) => m.kind === 'stated'), toSpec: unrun.filter(inRange), outside: unrun.filter((m) => !inRange(m)) }
  return { stated, list: ran, cut: list.slice(MUTATION_CAP).map((m) => m.test), cutHeld, outside: deduped.filter((m) => !inRange(m)).map((m) => m.test), cleared }
}
// The body's stated mutations, split before the axes start (#2077). The Standards axis's nominations come
// after every stated one, so they move none of this.
const statedLeft = (inv, d, prior) => mutationList(inv, null, d, prior).stated
const clearedText = (cleared) => cleared.map((c) => `${c.test} (cleared by ${c.url})`).join(', ')

// One row per mutation. An agent that dies, returns nothing or returns a result that is none of the
// three is a could-not-run row, so a dead agent never reads as a pass and the verdict still runs.
const mutationRow = (n, given, i, got) => {
  const ok = got && RESULTS.includes(got.result)
  // A stated phrase is judged by the test the agent read it as (#1436), from here on as if stated so.
  const m = readProse(given, ok && got)
  const row = {
    test: m.test, kind: m.kind, guards: m.guards || m.why || '', mutation: m.mutation || '',
    broken: (ok && got.broken) || m.mutation || '', failed: ok && Number.isInteger(got.failed) ? got.failed : 0,
    total: ok && Number.isInteger(got.total) ? got.total : 0, failingNames: (ok && got.failingNames) || [],
    result: ok ? (got.result === 'removed' && m.kind !== 'held' ? 'could-not-run' : got.result) : 'could-not-run',
    why: ok ? (got.result === 'removed' && m.kind !== 'held' ? `removed is only for a held mutation: ${got.why || ''}` : (got.why || '')) : (got ? `the mutation agent returned the result ${JSON.stringify(got.result)}, which is none of ${RESULTS.join(', ')}` : 'the mutation agent died or returned nothing'),
    // An unnamed nomination ran no agent, so it has no log to name (#811).
    countsMatched: null, logFile: m.unnamed ? '-' : mutationLog(n, i),
    environment: ok ? String(got.environment || '').trim() : '',
    // The image the break needs, which the Broken cell records: where a run happened to be is no
    // requirement, and the next review reads the cell back as one (#1396).
    needs: m.environment || '',
  }
  // A judged row (reproduced or did-not-fail) the script cannot take as judged becomes could-not-run,
  // which holds a stated or held row; removed is proven from git history, wherever the agent ran.
  const unjudged = (when, why) => {
    if (!when || (row.result !== 'reproduced' && row.result !== 'did-not-fail')) return
    row.why = `${why}: ${row.why}`
    row.result = 'could-not-run'
  }
  // The environment the break needs (#1327): a run anywhere else cannot show it, so a held break
  // re-run on the host reads as unjudged, not as gone. An environment that is no image name cannot be
  // written into the Broken cell so that RUN_IN reads it back, and would be lost to the next review.
  unjudged(row.environment && !/^[^()\s]+$/.test(row.environment), `the agent reported the environment ${JSON.stringify(row.environment)}, which is no image name`)
  unjudged(m.environment && row.environment !== m.environment, `the break needs ${m.environment} and ran in ${row.environment || 'the host'}`)
  // A stated phrase no single test answers (#1436): no run can show a test nobody named green, so the
  // row is could-not-run whatever the agent reported, and why names the phrase. Before the catch
  // below, so a red run on other tests never makes it did-not-fail.
  if (m.prose && m.unread !== undefined) {
    row.why = `no single test answers the stated phrase ${JSON.stringify(m.prose)}${m.unread ? `; the agent read it as ${JSON.stringify(m.unread)}, which is no one test` : ''}: ${row.why}`.replace(/: $/, '')
    row.result = 'could-not-run'
  }
  // A name of a listed stated cell (#1327), judged by its own name from the one run: absent from the
  // run, it is could-not-run; reported red with no failing name, which name went red is unknown.
  const own = (f) => `.${dotted(f)}`.endsWith(`.${m.test}`)
  unjudged(m.listedIn && ((ok && got.absent) || []).some(own), `${m.test} was not in the run of ${m.listedIn}`)
  unjudged(m.listedIn && row.result === 'reproduced' && !row.failingNames.length, `the run of ${m.listedIn} went red and named no failing test, so whether ${m.test} did is unknown`)
  // A held or candidate break the project caught through other tests, the named one not among them
  // (#684, #689): the tests that went red, which the verdict must accept before the row answers the
  // named test. A stated or nominated row the agent reported reproduced on other tests alone is
  // did-not-fail, since its test is the author's or the Standards axis's; one with no failing names
  // stays as reported. A failing name is the named test when it ends in the named test's whole dotted
  // name at a dot. A name shorter than that, a bare method or a class-qualified name under a
  // namespace-qualified cell, could be a same-named method of another class, so it is a catch, which
  // fails closed to the verdict's check (#695). dotted() above reads each name. A test that is its
  // whole file owns every test in that file: any failing name is its own (#793). That is a row whose
  // test is its file's path or basename and nothing else, and whose run is that file alone: one whose
  // project is its file, as a Python companion's is, or a Node companion, an .mjs file, which runs as
  // its file whatever project the inventory gives it (#938; nodeFile below). On #791 no failing name
  // could match the cell, so the companion red on its own test read as caught elsewhere and held.
  // Anything else stays a catch, failing closed to the verdict (#794): a test that adds to the name,
  // 'x_tests.py (check: ...)' scoping one check of it or 'x_tests.py (companion)', and a Terraform
  // test file, whose run is its whole directory, so a sibling file's red run would read as its own.
  // A row with no file names its file another way, or stays a catch (#804). On #794 a stated or held
  // row naming a whole companion with no same-text candidate read caught elsewhere when its own run
  // went red, and a stated or nominated one was did-not-fail, with no acceptance route. A stated or
  // nominated row with no file is its whole file when its own project is its cell and that cell is a
  // repository path to a .py file (ownPy below): the agent is told to run that file alone, so no
  // sibling file can go red in it. A directory project, a bare basename and a Terraform test file,
  // whose run is its directory, stay a catch. A basename cell takes its file and project from the one
  // whole-file candidate whose file ends in it (borrowed() in mutationList), and is read by the rule
  // above. A candidate with no file is the inventory's omission and stays a catch (#805). A held row
  // whose cell names no candidate is out of scope: its project is empty, and the mutation agent does
  // not report the project it ran, so nothing says its run was that file. It stays a caught row,
  // which the verdict answers by accepting it.
  const cell = (m.test || '').trim()
  // A Node companion is run as `node <file>`, so its run is its file whatever project the inventory's
  // cell names (#938): on #796 a stated row on overnight_tests.mjs took the directory as its project.
  // A stated row has no file but a same-test candidate's, so with none, or scoped to a check, it is
  // known by the .mjs file its cell names; that makes it only a caught row, which the verdict still
  // has to answer (#1069), since only a candidate's file, not the author's cell, shows the run was it.
  const nodeFile = /\.mjs$/.test(m.file || '') || /\.mjs$/.test((/^[^\s(]*/.exec(m.listedIn || cell) || [''])[0])
  const ownPy = !m.file && (m.kind === 'stated' || m.kind === 'nominated') && m.project === cell && /^\S+\/\S+\.py$/.test(cell)
  const wholeFile = ownPy || (!!m.file && (m.project === m.file || nodeFile) && (cell === m.file || cell === m.file.split('/').pop()))
  // A nomination's cls, from a cell 'test_x (pkg.Class)', is that class when unittest printed the
  // failing name, and nothing when xUnit did (#808); see nominated().
  const nameIn = (f) => (m.cls && UNITTEST_PRINTED.test(f) ? `${m.cls}.${m.test}` : m.test)
  // A cell may name a unittest class, which unittest never prints alone: it prints each failing
  // method of it, 'test_x (pkg.Class)' or 'test_x (pkg.Class.test_x)' (#1416). On #1406 the stated
  // cell FencedBoxTests went red on all five of its methods, matched none, and read did-not-fail.
  // So a failing name unittest printed is the cell's too when its class, its dotted name less the
  // method, ends in the cell at a dot. xUnit prints a failing name as 'Ns.Class.Method(args)', and
  // a cell may name its class the same way (#1452): on #1451 the stated cell
  // PolicyConfigurationTests went red on seven of its methods, matched none, and read did-not-fail.
  // So a name xUnit printed is the cell's by that rule too. The match is at a dot, so a cell
  // ConfigurationTests is not PolicyConfigurationTests, and an empty cell names no class.
  const classOf = (f) => dotted(f).split('.').slice(0, -1).join('.')
  const isClass = (f) => !!m.test && `.${classOf(f)}`.endsWith(`.${m.test}`)
  // A stated cell that names the test project the row ran owns every failing test of that run (#2039).
  // Only the author's own cell: a phrase was read as one test, which a project is not, and a nominated
  // or held row keeps its reading.
  const wholeProject = m.kind === 'stated' && !m.prose && namesProject(cell, m.project)
  const isNamed = (f) => wholeFile || wholeProject || `.${dotted(f)}`.endsWith(`.${nameIn(f)}`) || isClass(f)
  const caughtElsewhere = row.result === 'reproduced' && row.failingNames.length > 0 && !row.failingNames.some(isNamed)
  // A Node companion, identified by its project or by nodeFile above, prints no test names: a
  // check is a block of the file, and its failures are its fail() messages, which no cell such as
  // 'x_tests.mjs check 39' can match by name (#905). On #798 and #796 a stated row red only on its
  // own checks' messages read did-not-fail, and no acceptance could answer it. So a row there is a
  // caught row unless wholeFile above holds, whose failures are all its own, which takes a file on
  // the row as well as a cell naming that file. A row with no file is a caught row even when its cell
  // is the whole .mjs file: a stated or nominated one with no same-test candidate, or a held one
  // with no candidate it names (#1069). The verdict answers a caught row when it verifies the
  // messages are the named checks' own, and holds otherwise.
  const checksOnly = (/\.mjs$/.test(m.project || '') || nodeFile) && !wholeFile
  if (caughtElsewhere && !checksOnly && (m.kind === 'stated' || m.kind === 'nominated')) {
    row.why = `the project went red only on ${row.failingNames.join(', ')}, and a ${m.kind} mutation keeps its own test: ${row.why}`
    row.result = 'did-not-fail'
  }
  // -1 is a count the body does not give (STATED): compare only the counts the author stated.
  if (m.kind === 'stated' && row.result === 'reproduced' && m.failed >= 0) row.countsMatched = row.failed === m.failed && (m.total < 0 || row.total === m.total)
  row.caughtBy = caughtElsewhere && (checksOnly || m.kind === 'held' || m.kind === 'candidate') ? row.failingNames : []
  // The verdict prompt names such a row's acceptance by its cell: on #960 a stated row read as
  // 'Caught by <its own messages>, not by <it>' was taken for no caught row, and held unaccepted.
  row.checksOnly = checksOnly
  if (m.statedAs) row.why = `${row.why} ${m.statedAs}`.trim()
  return row
}
// What in the rows holds the verdict, each named. A held test the cap cut was never mutated, so the
// hold it answers stays open (#289): merging past it is #287's third review again.
const mutationHolds = (rows, cutHeld = []) => [...rows.flatMap((r) => {
  if (r.result === 'did-not-fail') return [`${r.test} did not fail with ${r.broken || 'what it guards'} broken`]
  if (r.kind === 'stated' && r.result !== 'reproduced') return [`the stated mutation of ${r.test} did not reproduce (${r.result})`]
  if (r.kind === 'held' && r.result !== 'reproduced' && r.result !== 'removed') return [`the held test ${r.test} did not reproduce with the break the held record named (${r.result})`]
  if (r.kind === 'nominated' && r.result === 'could-not-run') return [`the nominated mutation of ${r.test} could not run: ${r.why}`]
  return []
}), ...cutHeld.map((t) => `the held test ${t} was cut by the cap of ${MUTATION_CAP} and stays unanswered; a run with a higher maxMutationsPerPr reaches it`)]

// The comments the inventory read, by URL: a record line in one of them is an earlier run's, and a
// record line in any other comment on this pull request is this run's, posted before a resume.
const postPrompt = (n, record, body, inv, returned) => `Post one review comment on pull request #${n}, at most once.

${HOUSE}

OUTPUT FILE: ${DIR(n)}/comment.md
OUTPUT FILE: ${DIR(n)}/verdict.json
${(inv.comments || []).map((c) => c && c.html_url).filter(Boolean).map((u) => `READ BY THE INVENTORY: ${u}`).join('\n')}

1. Write the text between the line BEGIN COMMENT and the line END COMMENT below, exactly and without those two lines, to ${DIR(n)}/comment.md. bodyFile is that path. Then replace the verdict file, whatever an earlier review left there: \`rm -f ${DIR(n)}/verdict.json\`, then write the text between the line BEGIN VERDICT and the line END VERDICT below, exactly and without those two lines, to ${DIR(n)}/verdict.json. verdictFile is that path, or "" if you could not write it. Go on to step 2 either way.
2. headNow = \`cd ${REPO} && gh pr view ${n} --json headRefOid --jq .headRefOid\`.
3. Read the pull request's comments (\`cd ${REPO} && gh api --paginate repos/{owner}/{repo}/issues/${n}/comments\`). Leave out every comment whose html_url is on a READ BY THE INVENTORY line above: those were there before this run, and a record in one of them never stops this post. If a remaining comment carries the line \`${record}\` on a line of its own, this run posted it before a resume: post nothing, set posted false and url to that comment's html_url.
4. Otherwise post it: \`cd ${REPO} && gh pr comment ${n} --body-file ${DIR(n)}/comment.md\`; posted true, url the comment's URL it prints. Post it even if headNow differs from the head the record names: the record names the head that was read.
5. If GitHub cannot be reached at any of steps 2 to 4, post nothing and retry nothing: unreachable true, posted false, url "", headNow as read or "". comment.md keeps the body.

BEGIN VERDICT
${returned}
END VERDICT

BEGIN COMMENT
${body}
END COMMENT`

// ---------------------------------------------------------------- the comment
const findingLines = (list) => (list.length
  ? list.map((f) => `- **${f.title}** (${f.status}, ${f.severity}) at ${f.where}. Checked: ${f.checked}`)
  : ['- None.'])
// An axis's section: its findings, then each carried finding it found that names no input it fails
// on, as a note that files nothing (#966); "- None." only when there is neither.
const axisLines = (findings, notes) => [
  ...(findings.length || !notes.length ? findingLines(findings) : []),
  ...notes.map((f) => `- Note: **${f.title}** at ${f.where || '-'}. It names no input or state on which it gives the wrong result, so it is no follow-up row and files nothing (#966).`),
]
const cell = (s) => String(s).replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|')
// The Spec table (#967): one row per acceptance box, its first words, its verdict and one evidence
// pointer, then a line for each box whose verdict needs more than the pointer. No box read is said so.
const BOX_WORDS = 8
const firstWords = (s) => {
  const words = String(s).replace(/^\s*-\s*\[[ xX]\]\s*/, '').trim().split(/\s+/)
  return words.length > BOX_WORDS ? `${words.slice(0, BOX_WORDS).join(' ')} ...` : words.join(' ')
}
const boxLines = (boxes) => (boxes.length
  ? [SPEC_HEAD, '| --- | --- | --- |',
    ...boxes.map((b) => `| ${[firstWords(b.box), b.verdict, b.evidence || '-'].map(cell).join(' | ')} |`), '',
    ...boxes.filter((b) => String(b.note || '').trim()).map((b) => `- ${cell(firstWords(b.box))} (${b.verdict}): ${cell(b.note)}`),
    ...(boxes.some((b) => String(b.note || '').trim()) ? [''] : [])]
  : ['No acceptance box was read: the verdict listed none.', ''])
const mutationLines = (mut) => [
  ...(mut.rows.length
    ? [MUTATION_HEAD, '| --- | --- | --- | --- |',
      ...mut.rows.map((r) => `| ${[`\`${r.test}\`${r.caughtBy.length ? `${CAUGHT_BY}${r.caughtBy.join(', ')})` : ''}: ${r.broken || '-'}${r.needs || r.environment ? ` (run in ${r.needs || r.environment})` : ''}`,
        `${r.failed} of ${r.total}${r.countsMatched === true ? ', as stated' : r.countsMatched === false ? ', not as stated' : ''}`,
        RESULT_WORDS[r.result], r.logFile].map(cell).join(' | ')} |`),
      // The why of a row that did not reproduce, which is what a reader of a hold needs (#967); a
      // reproduced row's run is its log's to tell.
      ...(mut.rows.some((r) => r.result !== 'reproduced' && r.why) ? ['', ...mut.rows.filter((r) => r.result !== 'reproduced' && r.why).map((r) => `- \`${r.test}\` ${RESULT_WORDS[r.result]}: ${cell(r.why)}`)] : [])]
    : [mut.outside.length ? 'No mutations run: the range touches no candidate invariant test and no stated mutation.'
      : mut.cleared.length ? 'No mutations run: every candidate invariant test was cleared by an earlier record, and the body states no mutation.'
      : 'No mutations run: the diff adds or changes no candidate invariant test and the body states no mutation.']),
  '',
  mut.cut.length ? `Not mutated, cut by the cap of ${MUTATION_CAP}: ${mut.cut.join(', ')}.` : `Not mutated: nothing; the cap of ${MUTATION_CAP} cut nothing.`,
  ...(mut.outside.length ? [`Not mutated, outside the range, cleared by the earlier record: ${mut.outside.join(', ')}.`] : []),
  ...(mut.cleared.length ? [`Not mutated, cleared by an earlier record that reproduced it, neither its test file nor the source it breaks changed since that record's head: ${clearedText(mut.cleared)}.`] : []),
  ...(mut.stated.toSpec.length ? [`Stated mutations the Mutate phase did not run, left to the Spec axis, each answered among the author's claims: ${mut.stated.toSpec.map(statedText).join('; ').replace(/[\r\n]+/g, ' ')}.`] : []),
  ...(mut.stated.outside.length ? [`Stated mutations nobody ran, outside the range: ${mut.stated.outside.map(statedText).join('; ').replace(/[\r\n]+/g, ' ')}.`] : []),
]
// The line after the head line: the delta's earlier record and range, or why a pull request with an
// earlier record got a full review.
const scopeLines = (d, full) => (d
  ? d.rebuilt
    ? [`Delta review: a rebuild, since the record ${d.url} (${d.verdict}) names ${d.from}, no ancestor of the head; ${d.mapping.filter((m) => m.equals).length} of ${d.mapping.length} new commit(s) map onto an old one with an equal tree, and ${deltaScope(d)}${d.merges.length ? `, merge(s) ${d.merges.join(', ')} audited on their own` : ''} and the content diff ${d.from} ${d.to} were reviewed, with the whole diff from the fork point for context.`,
      `Rebuild mapping (new = old, equal trees): ${mappingText(d)}.`]
    : [`Delta review: since the record ${d.url} (${d.verdict}) on ${d.from}, the range ${deltaRange(d)}, ${d.commits.length} commit(s)${d.merges.length ? `, merge(s) ${d.merges.join(', ')} audited on their own` : ''}; the whole diff from the fork point was read for context.`]
  : full ? [`Full review: the latest record, ${full.url}, names ${full.head}, ${full.why}.`] : [])
const earlierLines = (d, v) => (d && d.verdict === 'hold'
  ? ['## The earlier hold', '', `This record answers the hold ${d.url}; what changed since it, in ${d.rebuilt ? `${deltaScope(d)} and the content diff ${d.from} ${d.to}` : deltaRange(d)}:`,
    ...(v.earlierFindings.length ? v.earlierFindings.map((f) => (f.answered ? `- Answered: ${f.finding}. ${f.how}` : `- Still open: ${f.finding}.`)) : ['- The verdict listed none, so the hold stands: a held record\'s findings are never dropped unchecked.']), '']
  : [])
const followUpLines = (list) => ['## Follow-ups', '',
  ...(list.length
    ? ['Carried findings that name no open ticket, each with the input or state it fails on; the follow-ups pass files each one, from this pull request while it is open and on the first pass after it merges (#292, #514, #1082), and `tools/land.sh` names any still unfiled when it merges, which may be filed by hand sooner (#573; `docs/agents/review.md` -> Landing or holding).', '', FOLLOW_UP_HEAD, '| --- | --- | --- | --- | --- |',
      ...list.map((f) => `| ${[f.title, f.axis, f.where || '-', f.firstCarried || THIS_RECORD, f.failsOn].map(cell).join(' | ')} |`)]
    : ['- None: the review carries no finding that names no open ticket.']),
  '']
// The held steering changes the verdict filed (#434), as a section only when there is one: filed,
// found already open, or not filed and why.
const changeRequestLines = (list) => (list.length
  ? ['## Change requests', '', 'Held steering changes, each filed as a change-request issue blocking nothing, so none is lost when it comes out of the branch (#411 Q5).', '',
    ...list.map((c) => (c.number > 0
      ? `- #${c.number} ${c.title}: ${c.found ? 'already open, nothing filed' : 'filed, blocking nothing'}.`
      : `- ${c.title}: not filed: ${c.error || 'the verdict named no number'}.`)), '']
  : [])
const commentBody = (inv, v, record, mut, d, full, followUps = [], notes = []) => [
  '## Review',
  '',
  `Head ${inv.head}, read against the fork point ${inv.forkPoint} (origin/main at ${inv.baseTip}).`,
  ...scopeLines(d, full),
  `CI on the head: ${inv.ci.map((c) => `${c.name} ${c.state}`).join(', ') || 'none reported'}.`,
  `Owner set: ${inv.ownership.owners.join(', ') || 'none'} (path-ownership ${inv.ownership.ok ? 'passed' : 'refused'}).`,
  'Axes: Standards and Spec reported; the verdict re-took every severity but those of the script\'s head comparison (#294) and later-date search (#525). Run by the review-queue workflow (#83).',
  '',
  '## Standards',
  '',
  ...axisLines(v.findings.filter((f) => f.axis === 'Standards'), notes.filter((f) => f.axis === 'Standards')),
  '',
  '## Spec',
  '',
  ...boxLines(v.boxes),
  ...axisLines(v.findings.filter((f) => f.axis === 'Spec'), notes.filter((f) => f.axis !== 'Standards')),
  '',
  "The author's claims:",
  ...(v.claims.length ? v.claims.map((c) => `- ${c.claim}: ${c.verified ? 'verified' : 'not verified'}. ${c.how}`) : ['- None stated.']),
  '',
  ...followUpLines(followUps),
  ...changeRequestLines(v.changeRequests),
  ...earlierLines(d, v),
  '## Mutations',
  '',
  ...mutationLines(mut),
  '',
  '## Outstanding',
  '',
  ...(v.outstanding.length ? v.outstanding.map((o) => `- ${o}`) : ['- Nothing.']),
  '',
  record,
].join('\n')

// ---------------------------------------------------------------- the description's head
// A description whose stated head is not the head (#294). #287's second review found its description
// still naming ed8d063 after a rebuild, and only an axis's reading caught it. The inventory reports
// each sha the description states as the head; this compares each with the head it read, a full sha
// or an abbreviation of at least seven hex digits matching as its prefix, case aside, and makes each
// one that differs, or is no sha at all, a verified Spec finding naming both. A description that
// states no head yields none. The verdict cannot re-take a finding it did not write, so the severity
// is set here: low, because the fix is an edit to the description, not to the branch.
const staleHeadFindings = (inv) => (inv.statedHeads || []).filter((s) => s && typeof s.sha === 'string')
  .filter((s) => { const h = s.sha.trim().toLowerCase(); return !(/^[0-9a-f]{7,40}$/.test(h) && inv.head.startsWith(h)) })
  .map((s) => ({
    axis: 'Spec', status: 'verified', severity: 'low', where: 'the pull request description',
    title: `The description names the head ${s.sha.trim()}, but the head is ${inv.head}`,
    checked: `Compared by the script with the head gh serves; the description says: ${JSON.stringify(s.quote || '')}`,
  }))

// ---------------------------------------------------------------- the commit messages
// What tools/commit_messages.py says of the description and the commit messages, through the courier read
// ("The commit messages" in the header): { record }, or { failed } with the reason the review fails at the
// inventory. The reader holds the later-date rule (#525) and runs tools/closing_references.py for the
// closing references (#688); this script holds neither. closing is one of three answers, and closingSaid
// is empty for references alone, so a record whose two disagree is not this read's. A fault is cut to its
// first line, as a body's is: a thrown message can carry a stack (#1076).
const MESSAGES_READER = 'commit-message reader, tools/commit_messages.py,'
const messagesCommand = (n, inv) => `cd ${REPO} && python3 -I tools/commit_messages.py --repo ${REPO} --pr ${n} --fork ${inv.forkPoint} --head ${inv.head} --date ${DATE}`
const closingFault = (r) => (['references', 'refused', 'unjudged'].includes(r.closing) && typeof r.closingSaid === 'string' && (r.closing === 'references') === (r.closingSaid === '') ? ''
  : `returned a record that is not this read's: its closing is ${JSON.stringify(r.closing)} and its closingSaid ${JSON.stringify(r.closingSaid)}`)
const readMessages = async (n, inv) => {
  const command = messagesCommand(n, inv)
  const got = await courierRead({
    command, subject: { step: 'commit-messages', pr: n, fork: inv.forkPoint, head: inv.head, date: DATE },
    lists: [['laterDates', 'laterDatesCount'], ['references', 'referencesCount']], hold: closingFault,
    reader: MESSAGES_READER, label: `inventory:${n}:messages`, phase: 'Inventory',
  })
  if (!got.record) return { failed: got.halted.replace(/\n[\s\S]*?(?=, on each of \d+ reads, )/, '') }
  if (got.record.failed) return { failed: `the ${MESSAGES_READER} could not read the description and the commits: ${got.record.failed}; run \`${command}\` yourself` }
  return { record: got.record }
}
// Each later date the reader found, as a verified low Spec finding (#525). Low, as the head comparison's:
// the fix is an edit to the text.
const laterDateFindings = (messages) => messages.laterDates.map(({ where, date, quote }) => ({
  axis: 'Spec', status: 'verified', severity: 'low', where,
  title: `A date later than the run's (${DATE}): ${date}, in ${where}`,
  checked: `Found by tools/commit_messages.py, which compares every date with the run's; it says: ${JSON.stringify(quote)}`,
}))

// ---------------------------------------------------------------- a rebuilt head
// The range agent's mapping judged against the inventory's commits (#293): null when it cannot be
// trusted, so the review is full, as a range nobody could read is. It must name every commit of the
// head and no other, each once, with equals a full sha or "". mapped is whether any commit maps;
// unmapped is the named set the delta reviews, in the mapping's order.
const SHA = /^[0-9a-f]{40}$/
const rebuildOf = (inv, rg) => {
  const mapping = Array.isArray(rg.mapping) ? rg.mapping : []
  const heads = new Set(inv.commits || [])
  const seen = new Set()
  for (const m of mapping) {
    if (!m || !heads.has(m.commit) || seen.has(m.commit) || !(m.equals === '' || SHA.test(m.equals))) return null
    seen.add(m.commit)
  }
  if (!heads.size || seen.size !== heads.size) return null
  const unmapped = mapping.filter((m) => !m.equals).map((m) => m.commit)
  return { mapping: mapping.map((m) => ({ commit: m.commit, equals: m.equals })), unmapped, mapped: unmapped.length < mapping.length }
}

// ---------------------------------------------------------------- one pull request
// A stage that fails fails its pull request alone (#86): the result is outcome failed with the stage,
// no verdict and no record, and nothing is posted for it, since the post is the last stage. An agent
// that returns nothing, or a stage that throws, fails that stage, named with the message; the other pull requests run on in their own
// pipelines. Two stages are built not to fail: a range agent that dies makes a full review, and a
// mutation agent that dies makes a could-not-run row.
const blank = (n) => ({
  number: n, head: '', base: '', baseTip: '', verdict: '', outcome: 'failed', stage: '', recordUrl: '',
  findings: { verified: [], suspected: [] }, mutations: [], notMutated: [], skippedBecauseRecorded: false,
  headMoved: false, earlierRecords: [], earlierRecord: null, range: null, outsideRange: [], statedToSpec: [], statedOutsideRange: [], clearedByEarlier: [], commentFile: '',
  followUps: [], changeRequests: [],
})
const failed = (res, stage) => ({ ...res, outcome: 'failed', stage, verdict: '', recordUrl: '' })
const thrownReason = (e) => String((e && e.message) || e).split('\n')[0]
const review = async (n) => {
  const res = blank(n)
  const at = { stage: 'inventory' }
  try { return await reviewOne(n, res, at) } catch (e) {
    const why = `${at.stage}: ${thrownReason(e)}`
    log(`#${n}: failed at ${why}`)
    return failed(res, why)
  }
}
// The bodies recordsIn reads (#1018): each comment, and each COMMENTED review, by an account the
// repository let in whose inventory entry RECORD_TEST flags, read by an agent of its own and written
// into its entry, so a flagged body holding no record line costs an agent and reads as no record. Any
// other entry keeps no body, and recordsIn passes over it as before. The bodies come through the
// verified read (#1694), each alone (BODY_BUDGET), held to the bytes, trailing newlines and first
// characters the inventory's jq printed, so the review never reads a record with fewer rows. A body
// still unheld after VERIFIED_READS reads is the reason returned, naming its URL and its last fault,
// and the review fails at the inventory. null when every body was held.
// What the reads have met: on 2026-11-05 one of #796's body agents returned a record without its final
// newline, which its file kept, so the index's count gives it back (#1030); on #1421 a 13,718-character
// record came back as 10,587 characters in one run and 13,724 in the next (#1423); and on 2026-11-24
// #1521's 10,043-character record was written to its OUTPUT FILE whole three times while each agent
// returned {"body":"FILE","error":"PLACEHOLDER"} in place of it (#1522). Each read has a label and
// OUTPUT FILE of its own, so the log keeps every copy.
// A flagged entry with no first characters is refused, since the verified read skips that comparison
// for an empty head and a body holding a record's text is never empty. A fault is cut to its first line:
// a thrown message can carry a stack (#1076).
const readBodies = async (n, inv) => {
  const wanted = [
    ...(inv.comments || []).map((e) => ({ e, review: false })),
    ...(inv.reviews || []).filter((r) => r && r.state === 'COMMENTED').map((e) => ({ e, review: true })),
  ].filter(({ e }) => e && e.record === true && REPOSITORY_ACCOUNTS.includes(e.author_association))
  for (const { e } of wanted) {
    if (!Number.isInteger(e.id) || e.id <= 0) return `${e.html_url} has no id to read its body by`
    if (typeof e.head !== 'string' || !e.head) return `${e.html_url} has no first characters to hold its body to`
  }
  const byUrl = new Map(wanted.map((w) => [w.e.html_url, w]))
  const { texts, unread } = await verifiedRead({
    entries: wanted.map(({ e }) => ({ key: e.html_url, bytes: e.bytes, tail: e.tail, head: e.head })),
    ask: ([url], read, missed) => bodyPrompt(n, byUrl.get(url).e, byUrl.get(url).review, read, missed),
    schema: BODY, budget: BODY_BUDGET, label: `inventory:${n}:body`, phase: 'Inventory',
  })
  if (unread.length) return `${unread.map((u) => `the body of ${u.key} was not read whole: ${u.fault.replace(/\n[\s\S]*?(?=, on the last of \d+ reads$|$)/, '')}`).join('; ')}; no record, follow-up or mutation row is read from it`
  for (const { e } of wanted) e.body = texts[e.html_url].text
  return null
}
const reviewOne = async (n, res, at) => {
  const inv = await run(inventoryPrompt(n), { label: `inventory:${n}`, phase: 'Inventory', schema: INVENTORY })
  if (!inv || inv.error) return failed(res, 'inventory' + (inv ? ': ' + inv.error : ': the inventory agent returned nothing'))
  // An inventory that names another pull request is refused whole, before any body is read for it
  // (#1671). On 2026-12-13 #1669's inventory agent read #1666's gh output from the shared scratchpad;
  // the value it returned was #1669's own and only its file was mixed, so this check would not have
  // caught that night: the scratch directory of each agent (SCRATCH above) removes the cause, and this
  // refuses a return that names the wrong pull request outright.
  if (inv.number !== n) return failed(res, `inventory: the inventory agent returned pull request #${inv.number}, not #${n}, the one it was asked about, so nothing it read is taken`)
  if (!/^[0-9a-f]{40}$/.test(inv.head) || !/^[0-9a-f]{40}$/.test(inv.forkPoint)) return failed(res, 'inventory: head or fork point is not a full sha')
  const unread = await readBodies(n, inv)
  if (unread) return failed(res, `inventory: ${unread}`)
  res.head = inv.head
  res.base = inv.forkPoint
  res.baseTip = /^[0-9a-f]{40}$/.test(inv.baseTip || '') ? inv.baseTip : ''
  const records = recordsIn(inv)
  const onHead = records.filter((r) => r.head === inv.head)
  res.earlierRecords = records.filter((r) => r.head !== inv.head).map((r) => r.url)
  if (SKIP_RECORDED && onHead.length) {
    // The latest record decides, and a hold among records sharing the latest instant holds, as the
    // reader's docstring says (tools/review_record.py, "The latest record naming the head decides").
    const last = onHead[onHead.length - 1]
    const latest = onHead.find((r) => r.at === last.at && r.verdict === 'hold') || last
    log(`#${n}: ${inv.head} already carries a record (${latest.verdict}): ${latest.url}; skipped`)
    return { ...res, outcome: 'skipped', stage: '', verdict: latest.verdict, recordUrl: latest.url, skippedBecauseRecorded: true }
  }

  const { record: messages, failed: unreadMessages } = await readMessages(n, inv)
  if (unreadMessages) return failed(res, `inventory: ${unreadMessages}`)
  // A closing reference land.sh would refuse, or one nothing could judge, stops the pull request before
  // any other agent runs (#688).
  if (messages.closing !== 'references') {
    const why = `closes: ${messages.closing === 'refused' ? '' : 'tools/closing_references.py could not judge the description: '}${messages.closingSaid}`
    log(`#${n}: failed at ${why}`)
    return failed(res, why)
  }

  // A delta review when the latest record names another head and that head is an ancestor of this
  // one, or when this head rebuilt it and some of its commits keep an old tree (#293). A range agent
  // that dies, or a head that is neither, is a full review, said so.
  let d = null
  let full = null
  const latestRecord = records[records.length - 1]
  let rg = null
  if (latestRecord && latestRecord.head !== inv.head) {
    at.stage = 'range'
    try { rg = await run(rangePrompt(n, inv, latestRecord.head, latestRecord.base, sinceHeadsOf(records, inv)), { label: `range:${n}`, phase: 'Inventory', schema: RANGE }) } catch (e) { rg = null }
    const rebuild = rg && !rg.ancestor && !rg.error ? rebuildOf(inv, rg) : null
    if (rg && rg.ancestor && !rg.error) {
      d = { from: latestRecord.head, to: inv.head, fork: inv.forkPoint, url: latestRecord.url, verdict: latestRecord.verdict, commits: rg.commits || [], merges: rg.merges || [], changedFiles: rg.changedFiles || [], rebuilt: false, mapping: [] }
    } else if (rebuild && rebuild.mapped) {
      d = { from: latestRecord.head, to: inv.head, fork: inv.forkPoint, url: latestRecord.url, verdict: latestRecord.verdict, commits: rebuild.unmapped, merges: (rg.merges || []).filter((m) => rebuild.unmapped.includes(m)), changedFiles: rg.changedFiles || [], rebuilt: true, mapping: rebuild.mapping }
    }
    if (d) {
      res.earlierRecord = { url: d.url, head: d.from, verdict: d.verdict }
      res.range = { from: d.from, to: d.to, commits: d.commits, merges: d.merges, rebuilt: d.rebuilt, mapping: d.mapping }
    } else {
      full = { url: latestRecord.url, head: latestRecord.head, why: !rg ? 'and the range agent returned nothing, so its ancestry is unread' : rg.error ? `and its range could not be read: ${rg.error}` : `which is not an ancestor of the head, ${rebuild ? 'and no commit of the rebuild maps onto an old one with an equal tree' : 'and the rebuild\'s mapping does not cover every commit of the head with a sha or ""'}` }
      log(`#${n}: full review; the latest record ${latestRecord.url} names ${latestRecord.head}, ${full.why}`)
    }
  }

  at.stage = 'review'
  const prior = priorOf(records, inv, rg)
  const stated = statedLeft(inv, d, prior)
  res.statedToSpec = stated.toSpec.map(statedText)
  res.statedOutsideRange = stated.outside.map(statedText)
  const [standards, spec] = await parallel([
    () => run(axisPrompt('Standards', n, inv, d, stated), { label: `standards:${n}`, phase: 'Review', schema: AXIS }),
    () => run(axisPrompt('Spec', n, inv, d, stated), { label: `spec:${n}`, phase: 'Review', schema: AXIS }),
  ])
  // An axis that returned nothing fails the pull request here, with no comment: a hold posted for it
  // would be a record, and a skipRecorded run would then skip the head no axis reviewed.
  const missing = [standards ? '' : 'Standards', spec ? '' : 'Spec'].filter(Boolean)
  if (missing.length) return failed(res, `review: the ${missing.join(' and ')} axis returned nothing`)

  at.stage = 'mutate'
  const { list, cut, cutHeld, outside, cleared } = mutationList(inv, standards, d, prior)
  const got = await parallel(list.map((m, i) => async () => {
    if (m.unnamed) return { result: 'could-not-run', why: m.why }
    try { return await run(mutatePrompt(n, inv, m, i + 1), { label: `mutate:${n}:${i + 1}`, phase: 'Mutate', schema: MUTATION }) } catch (e) { return null }
  }))
  const rows = list.flatMap((m, i) => statedRows(m).map((one) => mutationRow(n, one, i + 1, got && got[i])))
  const mut = { rows, cut, outside, cleared, stated, holds: mutationHolds(rows, cutHeld) }
  res.mutations = rows
  res.notMutated = cut
  res.outsideRange = outside
  res.clearedByEarlier = cleared

  at.stage = 'verdict'
  const stale = [...staleHeadFindings(inv), ...laterDateFindings(messages)]
  const v = await run(verdictPrompt(n, inv, mut, d, stale), { label: `verdict:${n}`, phase: 'Verdict', schema: VERDICT })
  if (!v) return failed(res, 'verdict: the verdict agent returned nothing')
  // verdict.json is the verdict as returned, taken before the script's own findings join it below, and
  // names the review it is (#1092; the header's "Whose verdict.json it is").
  const returned = JSON.stringify({ ...v, head: inv.head, base: inv.forkPoint, date: DATE }, null, 2)
  v.earlierFindings = v.earlierFindings || []
  v.boxes = (v.boxes || []).filter((b) => b && String(b.box || '').trim())
  v.changeRequests = (v.changeRequests || []).filter((c) => c && c.title)
  // The script's findings, the head comparison's and the later dates', lead the verdict's own: the verdict was told of them and not to repeat them.
  v.findings = [...stale, ...(v.findings || [])]
  // The script holds on what it can judge itself: a mutation row under the hold rules, or a held
  // record's finding the range leaves unanswered (an axis that returned nothing failed the pull
  // request above). The verdict agent can hold on more, never on less. An empty earlierFindings after
  // a hold holds too: a hold always had a reason, and a list with none in it is that reason left
  // unchecked (A check fails closed). A follow-up the held record carried without holding on it does
  // not hold here either (#331's third record held on one no commit could answer); a finding that does
  // not say held: false counts as held.
  const unanswered = d && d.verdict === 'hold' && (!v.earlierFindings.length || v.earlierFindings.some((f) => f.answered === false && f.held !== false))
  // A caught row the verdict did not accept leaves its named test unanswered (#684, #689): it holds,
  // and its row reads did-not-fail, so the next review mutates the test again as a held row. An entry
  // accepts a row as its test name, or as that name with the row's own kind in parentheses after it,
  // which is how the verdict prompt's row line prints it: on #1396 a verdict returned the name that
  // way and the pull request was held on a catch it had accepted (#1403). The entries are compared
  // as returned, never trimmed of a parenthesis, so a name that ends in one of its own still matches
  // and another row's kind after a name accepts nothing.
  const accepted = new Set(v.caughtAccepted || [])
  const isAccepted = (x) => accepted.has(x.test) || accepted.has(`${x.test} (${x.kind})`)
  for (const r of rows.filter((x) => x.caughtBy.length && !isAccepted(x))) {
    r.why = `the project went red on ${r.caughtBy.join(', ')}, a catch the verdict did not accept: ${r.why}`
    r.result = 'did-not-fail'
    r.caughtBy = []
    mut.holds.push(`the ${r.kind} test ${r.test} was caught only by tests the verdict did not accept as guarding its break`)
  }
  const verdict = mut.holds.length || unanswered ? 'hold' : v.verdict
  // The record names the head the inventory read, whatever the post agent finds later.
  const record = recordLine(inv.head, inv.forkPoint, verdict)
  const followUps = followUpsFrom(v.followUps, records)
  const body = commentBody(inv, v, record, mut, d, full, followUps, followUpNotes(v.followUps))
  res.verdict = verdict
  res.followUps = followUps
  res.changeRequests = v.changeRequests
  res.findings = {
    verified: v.findings.filter((f) => f.status === 'verified'),
    suspected: v.findings.filter((f) => f.status === 'suspected'),
  }

  at.stage = 'post, so verdict.json may be an earlier review\'s'
  const post = await run(postPrompt(n, record, body, inv, returned), { label: `post:${n}`, phase: 'Verdict', schema: POST })
  res.commentFile = `${DIR(n)}/comment.md`
  if (!post) return failed(res, 'post: the post agent returned nothing, so whether it posted is unknown; it was handed the body to write to ' + res.commentFile + ', and verdict.json may be an earlier review\'s')
  if (post.verdictFile !== `${DIR(n)}/verdict.json`) res.verdictNotThisRun = true
  // Moved only on a head gh served that is not the one read; an unreachable gh served none.
  res.headMoved = /^[0-9a-f]{40}$/.test(post.headNow || '') && post.headNow !== inv.head
  if (res.headMoved) log(`#${n}: the head moved to ${post.headNow} during the run; the record names ${inv.head}. Run again for the new head.`)
  if (post.unreachable) {
    log(`#${n}: GitHub unreachable at posting time; nothing posted and nothing retried. The comment is in ${res.commentFile}`)
    return { ...res, outcome: 'unposted', stage: 'post: GitHub unreachable; the body is in ' + res.commentFile }
  }
  if (!post.url) return failed(res, 'post: the post agent posted nothing and named no comment')
  return { ...res, outcome: 'recorded', stage: '', recordUrl: post.url }
}

// ---------------------------------------------------------------- the return's summary
// One line per pull request, the return's first field (#294): the completion notice cuts a return
// short, and on #287's runs the verdict and the mutation rows were past the cut. The line names the
// number, the head read, the verdict ("-" when none was reached) with the outcome and any stage, the
// record's URL, the verified findings and mutations counted, and the tests whose rows did not fail.
const summaryLine = (r) => {
  const didNotFail = (r.mutations || []).filter((m) => m.result === 'did-not-fail').map((m) => m.test)
  return `#${r.number} ${r.head || '(unread)'} ${r.verdict || '-'} (${r.outcome}${r.stage ? ': ' + r.stage : ''}) ${r.recordUrl || '(no record)'}: ${((r.findings || {}).verified || []).length} verified finding(s), ${(r.mutations || []).length} mutation(s), did-not-fail: ${didNotFail.join(', ') || 'none'}${r.verdictNotThisRun ? `; verdict.json is not this run's, so read the findings from its comment.md or record` : ''}`
}

// ---------------------------------------------------------------- the launch check
// No launch runs a scriptPath from an unlanded copy (ADR-0026 decision 3, #687). The script has no
// filesystem, so the launch agent reads repo against origin/main, and this judges it: "" when the run
// may go on, otherwise the halted line, naming the fix the checkout's state allows. A reading it
// cannot trust halts too (a check fails closed). Its own wording, never "bad launch", which is an
// argument halt that started no agent.
const launchHalt = (L) => {
  const file = `\`${REPO}/.claude/workflows/review-queue.js\``
  const end = '; nothing was reviewed and nothing was posted'
  if (!L || L.error || typeof L.differs !== 'boolean') {
    return `launch: could not tell whether ${file} is origin/main's: ${!L ? 'the launch agent returned nothing' : L.error || 'the launch agent reported no comparison'}${end}`
  }
  if (!L.differs) return ''
  const fix = L.scriptEdited
    ? 'the file carries an uncommitted edit, an unlanded copy: land it, or restore it, then relaunch'
    : L.branch === 'main' && !L.trackedChanges && L.behind > 0
      ? `fast-forward and relaunch: \`git -C ${REPO} merge --ff-only origin/main\``
      : L.branch !== 'main'
        ? `the checkout is on ${L.branch ? `\`${L.branch}\`` : 'a detached HEAD'}, not main, and only the human moves it (docs/agents/landing-work.md -> "The main checkout is shared")`
        : 'the checkout\'s main has tracked changes or a commit origin/main lacks, so no fast-forward is given'
  return `launch: the script is not origin/main's: ${file} differs from origin/main (${L.baseTip ? `\`${L.baseTip}\`` : 'unread'}), so this run ran another copy (ADR-0026 decision 3); ${fix}${end}`
}

// ---------------------------------------------------------------- run
phase('Inventory')
// The base tip the run saw: the launch agent's reading of origin/main.
let baseTip = ''
const L = await run(launchPrompt(), { label: 'launch', phase: 'Inventory', schema: LAUNCH })
const launchStop = launchHalt(L)
if (launchStop) {
  log(`review-queue ${DATE}: ${launchStop}`)
  return { summary: [], date: DATE, baseTip: L && /^[0-9a-f]{40}$/.test(L.baseTip || '') ? L.baseTip : '', logDir: LOG, agents: agentsRun, halted: launchStop, headMoved: [], prs: [] }
}
baseTip = /^[0-9a-f]{40}$/.test(L.baseTip || '') ? L.baseTip : ''
let PRS = NAMED
if (!PRS) {
  const q = await run(queuePrompt(), { label: 'queue', phase: 'Inventory', schema: QUEUE })
  if (!q || q.error) {
    const why = `queue: ${q ? q.error : 'the queue agent returned nothing'}; no pull request was reviewed and nothing was posted`
    log(`review-queue ${DATE}: ${why}`)
    return { summary: [], date: DATE, baseTip: '', logDir: LOG, agents: agentsRun, halted: why, headMoved: [], prs: [] }
  }
  if (!baseTip) baseTip = /^[0-9a-f]{40}$/.test(q.baseTip || '') ? q.baseTip : ''
  // gh was asked for base main; a row of another base, or a number that is not one, is dropped.
  PRS = [...new Set((q.prs || []).filter((p) => p && p.baseRef === 'main' && Number.isInteger(p.number) && p.number > 0).map((p) => p.number))]
}
log(`review-queue ${DATE}: ${PRS.length} pull request(s)${NAMED ? '' : ' in the open queue'}: ${PRS.map((n) => '#' + n).join(', ') || '(none)'}; log ${LOG}`)
const results = await parallel(PRS.map((n) => () => review(n)))
const prs = results.map((r, i) => r || failed(blank(PRS[i]), 'unknown'))
for (const r of prs) log(`#${r.number}: ${r.outcome}${r.verdict ? ' ' + r.verdict : ''}${r.stage ? ' (' + r.stage + ')' : ''}${r.recordUrl ? ' ' + r.recordUrl : ''}`)
// headMoved: the pull requests whose head moved during the run, each to be run again.
if (!baseTip) baseTip = (prs.find((r) => r.baseTip) || {}).baseTip || ''
log(`review-queue ${DATE}: ${agentsRun} agent(s) ran; origin/main at ${baseTip || '(unread)'}; log ${LOG}`)
return { summary: prs.map(summaryLine), date: DATE, baseTip, logDir: LOG, agents: agentsRun, headMoved: prs.filter((r) => r.headMoved).map((r) => r.number), prs }
