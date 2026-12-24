// The review-queue script's test companion. Owner: integrator. Tracked beside the script (#83), as
// #213 tracks the overnight script's companion.
//
//   node .claude/workflows/review-queue_tests.mjs [script]
//
// Runs review-queue.js end to end with agent, parallel, log and phase stubbed, and with gh stubbed
// where the script reaches it: through the inventory agent, which serves canned pull requests as gh
// would list them, each comment and review as the prompt's own jq prints it, without its body, the body agents, which serve each body
// whole or as a check says (#1018) from the endpoint their prompt names, a 404 from any other (#1073), and the post agent, which records the comment it was asked to post instead of
// posting it. A check that needs more of GitHub gives the run ghStub(): a store of posted comments
// that outlives one run, a head that moves before posting, and a GitHub that cannot be reached at
// posting time (#85). A stubbed range agent reports the delta range a check gives it. A stubbed mutation agent reports, per test, the result a check tells it to, or dies by
// throwing or returning nothing, and records the worktree its prompt names. No agent, gh or network
// call is made. The main checkout the script is given is a
// throwaway git repository with this repository's .gitignore, and a stubbed agent writes every file
// a prompt names as an OUTPUT FILE into it, so the checkout's state after the run is evidence.
// Exits 0 when every check holds, 1 when one fails (each failure printed), 2 when the script cannot
// run. Its last line is its verdict.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const scriptPath = process.argv[2] || path.join(here, 'review-queue.js')
const top = path.resolve(here, '..', '..')

const sha = (c) => c.repeat(40)
// The path a body prompt's gh api line asks for, below repos/{owner}/{repo}/, or '' when it has none.
const ghEndpoint = (prompt) => (/gh api repos\/\{owner\}\/\{repo\}\/(\S+) --jq /.exec(prompt) || [])[1] || ''
// The URL a body prompt names as the comment or review to read.
const bodyUrl = (prompt) => (/^1\. Read the (?:review|comment) at (\S+)$/m.exec(prompt) || [])[1] || ''
// What jq prints for a program and an input, one parsed value a line. gh's --jq is gojq, which reads the
// programs these prompts hold as jq does; CI and the morning's companion run jq too.
const jqLines = (program, input) => {
  const r = spawnSync('jq', ['-c', program], { input: JSON.stringify(input), encoding: 'utf8' })
  if (r.error || r.status !== 0) throw new Error(`jq did not run ${program}: ${r.error ? r.error.message : r.stderr}`)
  return r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l))
}
const FORK = sha('b')
// What the launch agent reports by default (#687): repo's script is origin/main's, on a clean main.
const LAUNCH_OK = { baseTip: sha('c'), differs: false, branch: 'main', behind: 0, trackedChanges: false, scriptEdited: false, error: '' }

// One open pull request into main, as the inventory agent reports it from gh and git.
const pr = (number, changedFiles, extra = {}) => ({
  number, title: `PR ${number}`, author: 'adammedford', branch: `task/pr-${number}`, baseRef: 'main',
  head: sha(String(number % 10)), baseTip: sha('c'), forkPoint: FORK,
  commits: [sha(String(number % 10))], changedFiles,
  ownership: { owners: ['integrator'], ok: true, output: 'path-ownership: one owner' },
  ci: [{ name: 'Documents', state: 'success' }, { name: 'Build and test', state: 'skipped' }],
  cites: { planRow: '', issues: [], mergeSubject: '' }, bodyClaims: [],
  candidates: [], statedMutations: [], reviewCommits: [], statedHeads: [],
  description: '', commitMessages: [],
  comments: [], reviews: [], error: '', ...extra,
})

// PR #76's head and fork point, and the review that cleared it, as GitHub serves them: the fixed line
// sits on a line of its own inside a COMMENTED review, between prose.
const H76 = '3d7d3c8070cbe4d374427aa662da3c7dce75c5c8'
const B76 = '247b3031f2bd1a15a00a346956d0f919ef8fde44'
const CLEARED_76 = {
  state: 'COMMENTED', author_association: 'OWNER', submitted_at: '2026-10-17T18:02:11Z',
  html_url: 'https://github.com/adammedford/spa-platform/pull/76#pullrequestreview-5559002050',
  body: `Final independent fix review\n\nReviewed ${H76} against ${B76}: merge\n\nThe source head is unchanged.\n`,
}
// Lines that name the head and are not records: the free prose of PR #76's first review, the line in
// backticks, an abbreviated sha, the line from an account outside the repository, the line in an
// approval rather than a COMMENTED review, and another verdict word.
const NOT_RECORDS = [
  { author_association: 'OWNER', created_at: '2026-10-17T17:00:00Z', html_url: 'u/1', body: `Reviewed head: ${H76}\nHold.` },
  { author_association: 'OWNER', created_at: '2026-10-17T17:01:00Z', html_url: 'u/2', body: `\`Reviewed ${H76} against ${B76}: merge\`` },
  { author_association: 'OWNER', created_at: '2026-10-17T17:02:00Z', html_url: 'u/3', body: `Reviewed ${H76.slice(0, 7)} against ${B76}: merge` },
  { author_association: 'NONE', created_at: '2026-10-17T17:03:00Z', html_url: 'u/4', body: `Reviewed ${H76} against ${B76}: merge` },
  { author_association: 'OWNER', created_at: '2026-10-17T17:04:00Z', html_url: 'u/5', body: `Reviewed ${H76} against ${B76}: approve` },
]
const APPROVAL = { ...CLEARED_76, state: 'APPROVED', html_url: 'u/6' }

const PRS = {
  101: pr(101, ['docs/agents/review.md']),                        // docs-only
  102: pr(102, ['.scratch/review-queue/issues/01-skeleton.md']),  // tracker-only
  76: pr(76, ['.scratch/x/issues/01.md'], { head: H76, forkPoint: B76, commits: [H76], reviews: [CLEARED_76] }),
  77: pr(77, ['docs/x.md'], { head: H76, forkPoint: B76, commits: [H76], comments: NOT_RECORDS, reviews: [APPROVAL] }),
  // A record of an earlier head is not a record of this one.
  78: pr(78, ['docs/y.md'], { reviews: [CLEARED_76] }),
}

const made = []
process.on('exit', () => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

// A candidate invariant test as the inventory reports it, and a mutation the body states.
const cand = (test, project = 'tests/Platform.Registry.Tests') => ({ test, project, file: `${project}/${test}.cs`, guards: `what ${test} guards`, breaks: `src/${test}.cs` })
const stated = (test, failed, total, project = 'tests/Platform.Registry.Tests') => ({ test, project, mutation: `break what ${test} guards`, failed, total, quote: `breaking it failed ${failed} of ${total}` })
// What a stubbed mutation agent reports: reproduced, did-not-fail or could-not-run, with counts.
const row = (result, failed = result === 'reproduced' ? 1 : 0, total = 10) => ({ result, failed, total })

// behave: { nominations: { [n]: [...] }, mutate: { [test]: row | 'throw' | 'null' }, verdict: 'merge' | 'hold',
//           boxes: { [n]: the verdict's boxes, one per acceptance box (#967) },
//           range: { [n]: what the range agent reports }, earlier: { [n]: the verdict's earlierFindings },
//           followUps: { [n]: the verdict's followUps, each carried finding with the ticket it names },
//           gh: a stubbed GitHub (ghStub below) }
// Without behave.gh the post agent posts and reports the head unchanged; with it, the stubbed gh
// decides, and its store of posted comments outlives the run, so a rerun reads what a run posted.
const allPrompts = []   // {label, prompt}, every agent's, across every run
function run(scriptArgs, served, behave = {}) {
  const calls = []
  const posted = []
  const mutations = []
  const prompts = {}
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-queue-tests-'))
  made.push(repo)
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' })
  git('init', '-q')
  fs.copyFileSync(path.join(top, '.gitignore'), path.join(repo, '.gitignore'))
  fs.writeFileSync(path.join(repo, 'README.md'), 'tracked\n')
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'start')
  const args = { repo, wt: path.join(os.tmpdir(), 'review-queue-tests-wt'), date: '2026-10-21', ...scriptArgs }
  // A prs of undefined is a launch with no list: the key is left out, as an operator would.
  if (args.prs === undefined) delete args.prs

  globalThis.args = args
  globalThis.phase = () => {}
  globalThis.log = () => {}
  // A rejected branch rejects the whole call. This is stricter than the Workflow tool, whose parallel()
  // resolves a thrower to null and never rejects, and whose agent() returns null for an agent that
  // dies (the workflow-authoring reference, "Script body hooks"). The stub is strict on purpose, so
  // the script's own guard turns a dying mutation agent into a row and no check rests on that promise.
  // Each task's return comes back as a JSON round trip. In #1576 the Workflow tool handed a Map
  // returned from a task back with none of its methods, which this models; how parallel() serialises a
  // return is undocumented (the workflow-authoring reference does not say), so whether the tool's round
  // trip is exactly JSON is unverified. behave.dies: a predicate on a task's return, for a task the
  // tool kills: the stub yields null in its place, as the tool's parallel() does for a task that dies.
  globalThis.parallel = (fns) => Promise.all(fns.map(async (f) => { const v = await f(); return v === undefined || (behave.dies && behave.dies(v)) ? null : JSON.parse(JSON.stringify(v)) }))
  // Agents in flight now and at most, across the run: what the slot count bounds.
  // events: every agent's start and end, in order, as `start <label>` and `end <label>`.
  const flight = { now: 0, max: 0 }
  const events = []
  // The comments and reviews the inventories served, by the id each is given (#1018): an entry keeps
  // the one id across the run, as a GitHub comment does.
  const ids = new Map()
  const servedAt = new Map()   // id -> the one endpoint that serves it, as ghEndpoint below reads a prompt
  const bodyReads = new Map()  // a body's URL -> how many body agents read it (#1423)
  const messageReads = new Map()  // a commit's sha -> how many message agents read it (#1522)
  const byUrl = new Map()
  // One list as the inventory prompt's own --jq prints it, run by jq on the entries as gh serves them, so
  // the stub holds no copy of the program that could agree with one side while the other drifts.
  // behave.index: { [url]: a function of an entry, for an inventory that returns another }.
  const projected = (prompt, list, at, entries) => {
    const m = new RegExp(`/${list} --jq '([^']*)'`).exec(prompt)
    if (!m) throw new Error(`the inventory prompt's ${list} has no --jq`)
    if (!entries.length) return []
    const served = entries.map((e) => {
      if (!ids.has(e)) ids.set(e, ids.size + 1)
      byUrl.set(e.html_url, e)
      servedAt.set(ids.get(e), `${at}/${ids.get(e)}`)
      return { ...e, id: ids.get(e) }
    })
    return jqLines(m[1], served).map((e) => ((behave.index || {})[e.html_url] || ((x) => x))(e))
  }
  // What the inventory prompt asks of the commit messages: the class its jq strips before it counts
  // one, read from the prompt, and the sum of lengths past which the
  // inventory returns no message.
  const messageRule = (prompt) => {
    const trim = /--format=%B "\$s" \| jq -Rs 'sub\("([^"]+)"; ""\) \| length'/.exec(prompt)
    const most = /when the lengths sum to at most (\d+),/.exec(prompt)
    if (!trim || !most) throw new Error('the inventory prompt has no jq count of a commit message, or no sum past which it returns none')
    return { trim: new RegExp(trim[1]), most: Number(most[1]) }
  }
  const batches = []   // {n, label, asked: [{sha, length}]}, every message agent's batch, as its prompt lists it
  globalThis.agent = async (prompt, opts) => {
    flight.now++
    flight.max = Math.max(flight.max, flight.now)
    events.push(`start ${opts.label}`)
    try { return await answer(prompt, opts) } finally { flight.now--; events.push(`end ${opts.label}`) }
  }
  const answer = async (prompt, opts) => {
    const [kind, n] = opts.label.split(':')
    calls.push(opts.label)
    prompts[opts.label] = prompt
    allPrompts.push({ label: opts.label, prompt, date: args.date })
    // behave.delay: how many milliseconds an agent takes, by label, so agents overlap in time.
    const ms = behave.delay ? behave.delay(opts.label) : 0
    if (ms) await new Promise((resolve) => setTimeout(resolve, ms))
    // behave.hold: a promise, by label, that the agent waits on, so a check decides when it ends.
    if (behave.hold) await behave.hold(opts.label)
    // behave.kill: { [label]: 'throw' | 'null' }, an agent killed mid-run, by throwing as the strict
    // parallel() above surfaces it, or by returning nothing as the Workflow tool's agent() does.
    const killed = (behave.kill || {})[opts.label]
    if (killed === 'throw') throw new Error(`the agent ${opts.label} was killed`)
    if (killed === 'null') return null
    for (const m of prompt.matchAll(/^OUTPUT FILE: (\S+)$/gm)) {
      // behave.unwritten: `<label>:<file name>`, an OUTPUT FILE that agent returns without writing (#1092).
      if ((behave.unwritten || []).includes(`${opts.label}:${path.basename(m[1])}`)) continue
      fs.mkdirSync(path.dirname(m[1]), { recursive: true })
      fs.writeFileSync(m[1], `${opts.label}\n`)
    }
    if (kind === 'launch') {
      // The launch agent's reading of repo against origin/main (#687): behave.launch, or a checkout
      // whose script is origin/main's.
      return behave.launch === 'null' ? null : (behave.launch || LAUNCH_OK)
    }
    if (kind === 'queue') {
      // gh pr list as the queue agent reports it: behave.queue, or no open pull request.
      return behave.queue === 'null' ? null : (behave.queue || { baseTip: sha('c'), prs: [], error: '' })
    }
    if (kind === 'inventory' && opts.label.split(':')[2] === 'body') {
      // A body agent (#1018): the one comment or review its prompt names by URL, as an item of the
      // verified read (#1694), its text as gh serves it, or what behave.bodies says of its URL: 'null' for
      // an agent that dies returning nothing, { throws } for one that dies throwing that value, whose
      // message the harness wrote and so need not name the URL (#1076), a function of the body for the
      // text it returns instead, { error } for a gh it cannot reach, with the whole body beside it when
      // whole is true, or the stand-in beside it when standIn is given (#1522), 'empty' for a return of no
      // item and no error, 'leftout' for one holding only a key nobody asked for, or 'stranger' for that
      // key beside the body. An array says one of those per read of that body, in the order the agents
      // ran, its last entry for every read past its end (#1423); bodyReads counts the reads of each URL.
      const e = byUrl.get(bodyUrl(prompt))
      if (!e) throw new Error(`a body agent for a URL the inventory never gave: ${opts.label} ${bodyUrl(prompt)}`)
      bodyReads.set(e.html_url, (bodyReads.get(e.html_url) || 0) + 1)
      const said = (behave.bodies || {})[e.html_url]
      const b = Array.isArray(said) ? said[Math.min(bodyReads.get(e.html_url), said.length) - 1] : said
      if (b && b.throws !== undefined) throw b.throws
      if (b === 'null') return null
      // gh answers from the endpoint the prompt names (#1073), whatever the label says. An id of the
      // other list, or a review id under another pull request's number, is a 404 on GitHub: read live
      // on 2026-11-07 against #76 and #1021, and the two pages are
      // https://docs.github.com/rest/pulls/reviews#get-a-review-for-a-pull-request and
      // https://docs.github.com/rest/issues/comments#get-an-issue-comment.
      if (ghEndpoint(prompt) !== servedAt.get(ids.get(e))) return { items: [], error: 'gh: Not Found (HTTP 404)' }
      const item = (text) => ({ key: e.html_url, text })
      const stranger = { key: 'https://github.com/o/r/pull/1#issuecomment-0', text: e.body }
      if (b && b.error) return { items: b.whole ? [item(e.body)] : b.standIn === undefined ? [] : [item(b.standIn)], error: b.error }
      if (b === 'empty') return { items: [], error: '' }
      if (b === 'leftout') return { items: [stranger], error: '' }
      return { items: [...(b === 'stranger' ? [stranger] : []), item(typeof b === 'function' ? b(e.body) : e.body)], error: '' }
    }
    if (kind === 'inventory' && opts.label.split(':')[2] === 'messages') {
      // A message agent: the commits its prompt lists, each with its message as the pull request
      // holds it, or what behave.messages says of a sha: 'null' for an agent that dies returning
      // nothing, { throws } for one that dies throwing that value, { error } for a commit it cannot
      // read, with no entry at all when none is true, as a stand-in return gives (#1522), 'missing' for
      // an entry it leaves out, or a function of the message for what it returns instead. An array
      // says one of those per read of that sha, its last entry for every read past its end, as
      // behave.bodies does; messageReads counts the reads of each sha.
      const asked = [...prompt.matchAll(/^COMMIT: ([0-9a-f]{40}) (\d+)$/gm)].map((m) => ({ sha: m[1], length: Number(m[2]) }))
      batches.push({ n: Number(n), label: opts.label, asked })
      const says = asked.map((c) => {
        messageReads.set(c.sha, (messageReads.get(c.sha) || 0) + 1)
        const said = (behave.messages || {})[c.sha]
        return Array.isArray(said) ? said[Math.min(messageReads.get(c.sha), said.length) - 1] : said
      })
      for (const b of says) {
        if (b && b.throws !== undefined) throw b.throws
        if (b === 'null') return null
      }
      const error = (says.find((b) => b && b.error) || { error: '' }).error
      if (says.some((b) => b && b.error && b.none)) return { messages: [], error }
      const held = (s) => (served[n].commitMessages.find((c) => c.sha === s) || {}).message
      const messages = asked.filter((c, i) => says[i] !== 'missing').map((c) => {
        const b = says[asked.indexOf(c)]
        return { sha: c.sha, message: typeof b === 'function' ? b(held(c.sha)) : held(c.sha) }
      })
      return { messages, error }
    }
    if (kind === 'inventory') {
      const inv = served[n]
      const gh = behave.gh
      // The store is read when the inventory runs, as gh would serve it; serveStore false is a resumed
      // run whose inventory was replayed from before the post.
      const comments = gh && gh.serveStore !== false ? [...inv.comments, ...gh.store.filter((c) => c.n === Number(n)).map((c) => c.entry)] : inv.comments
      // Each commit message as the prompt's loop prints it, its length counted once what the jq
      // strips is removed, and its text only when the lengths sum to no more than the prompt allows.
      // behave.inventoryMessages: a function of those entries, for an inventory that returns others.
      const rule = messageRule(prompt)
      const counted = (inv.commitMessages || []).map((c) => ({ ...c, length: Array.from((c.message || '').replace(rule.trim, '')).length }))
      const over = counted.reduce((sum, c) => sum + c.length, 0) > rule.most
      const commitMessages = over ? counted.map((c) => ({ ...c, message: '' })) : counted
      return { ...inv, commitMessages: behave.inventoryMessages ? behave.inventoryMessages(commitMessages) : commitMessages, comments: projected(prompt, 'comments', 'issues/comments', comments), reviews: projected(prompt, 'reviews', `pulls/${n}/reviews`, inv.reviews || []) }
    }
    if (kind === 'range') {
      const r = (behave.range || {})[n]
      return r === 'null' ? null : (r || { from: '', ancestor: false, commits: [], merges: [], changedFiles: [], error: '' })
    }
    if (kind === 'standards' || kind === 'spec') {
      const nominations = kind === 'standards' ? ((behave.nominations || {})[n] || []) : []
      return { axis: kind, sourcesRead: ['CODING_STANDARDS.md'], findings: [], claims: [], nominations }
    }
    if (kind === 'mutate') {
      const test = (/^TEST: (.+)$/m.exec(prompt) || [])[1]
      const worktree = (/^WORKTREE: (\S+)$/m.exec(prompt) || [])[1]
      mutations.push({ n: Number(n), test, worktree, prompt })
      const b = (behave.mutate || {})[test] || row('reproduced')
      if (b === 'throw') throw new Error('the mutation agent died')
      if (b === 'null') return null
      return { test, broken: `broke what ${test} guards`, failingNames: [], why: b.result === 'could-not-run' ? 'the project did not build' : '', ...b }
    }
    if (kind === 'verdict') return { verdict: behave.verdict || 'merge', findings: (behave.findings || {})[n] || [], claims: [], outstanding: ['nothing'], summary: 's', boxes: (behave.boxes || {})[n] || [], earlierFindings: (behave.earlier || {})[n] || [], caughtAccepted: (behave.caught || {})[n] || [], followUps: (behave.followUps || {})[n] || [], changeRequests: (behave.changeRequests || {})[n] || [] }
    if (kind === 'post') {
      const m = /^BEGIN COMMENT\n([\s\S]*)\nEND COMMENT$/m.exec(prompt)
      const body = m ? m[1] : null
      const file = (/^OUTPUT FILE: (\S+)$/m.exec(prompt) || [])[1]
      // Step 1 of the post prompt: the body goes to the log before gh is reached.
      if (file && body !== null) fs.writeFileSync(file, body)
      // And the verdict the script received, in place of whatever an earlier review left (#1092). The
      // prompt names the file; verdictFile is empty when the agent did not write it.
      const given = /^BEGIN VERDICT\n([\s\S]*?)\nEND VERDICT$/m.exec(prompt)
      const verdictAt = (/^OUTPUT FILE: (\S+\/verdict\.json)$/m.exec(prompt) || [])[1]
      const wrote = given && verdictAt && !(behave.unwritten || []).includes(`${opts.label}:verdict.json`)
      if (wrote) fs.writeFileSync(verdictAt, given[1])
      const verdictFile = wrote ? verdictAt : ''
      const gh = behave.gh
      if (!gh) {
        posted.push({ n: Number(n), body })
        return { posted: true, url: `https://github.com/o/r/pull/${n}#issuecomment-1`, headNow: served[n].head, unreachable: false, bodyFile: file, verdictFile }
      }
      return { ...gh.post(Number(n), prompt, body, file, posted, served[n]), verdictFile }
    }
    throw new Error(`unexpected agent label ${opts.label}`)
  }
  return { repo, wt: args.wt, calls, posted, mutations, prompts, git, flight, events, batches, bodyReads, messageReads }
}

// A stubbed gh shared across runs. failPost: GitHub cannot be reached at posting time. headNow: the
// head gh serves when the post agent re-reads it. The post agent follows its prompt's step 3 as
// written: a comment carrying the record line, among every comment gh serves, counts as this run's
// only when its URL is not among those the prompt lists as read by the inventory.
function ghStub(opts = {}) {
  const gh = { store: [], failPost: false, headNow: null, serveStore: true, ...opts }
  let next = 0
  gh.post = (n, prompt, body, file, posted, pull) => {
    const headNow = gh.headNow || pull.head
    if (gh.failPost) return { posted: false, url: '', headNow: '', unreachable: true, bodyFile: file }
    const record = (body || '').split('\n').pop()
    const read = new Set([...prompt.matchAll(/^READ BY THE INVENTORY: (\S+)$/gm)].map((x) => x[1]))
    // Every comment gh serves now: those the pull request came with, then those posted since.
    const all = [...pull.comments, ...gh.store.filter((c) => c.n === n).map((c) => c.entry)]
    const mine = all.find((c) => !read.has(c.html_url) && c.body.split('\n').includes(record))
    if (mine) return { posted: false, url: mine.html_url, headNow, unreachable: false, bodyFile: file }
    next++
    const entry = { author_association: 'OWNER', created_at: `2026-10-21T10:${String(next).padStart(2, '0')}:00Z`, html_url: `https://github.com/o/r/pull/${n}#issuecomment-${100 + next}`, body }
    gh.store.push({ n, entry })
    posted.push({ n, body })
    return { posted: true, url: entry.html_url, headNow, unreachable: false, bodyFile: file }
  }
  return gh
}

async function execute() {
  const src = fs.readFileSync(scriptPath, 'utf8').replace(/^export const meta/m, 'const meta')
  return await new Function('return (async () => {' + src + '\n})()')()
}
// The script's meta, evaluated alone, as the Workflow tool reads it before any run.
const loadMeta = () => {
  const src = fs.readFileSync(scriptPath, 'utf8')
  const m = /^export const meta = ([\s\S]*?\n})\n/m.exec(src)
  return m ? new Function(`return (${m[1]})`)() : null
}
// What whenToUse lacks of the working launch (#522): scriptPath, the script's path, and the three
// required arguments, each a whole word. Empty when it names them all.
const LAUNCH_WORDS = ['scriptPath', '.claude/workflows/review-queue.js', 'repo', 'date', 'wt']
const launchGaps = (whenToUse) => LAUNCH_WORDS.filter((w) =>
  !new RegExp(`(^|[^\\w.])${w.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![\\w])`).test(whenToUse || ''))

const failures = []
const fail = (msg) => failures.push(msg)
let checks = 0

try {
  // 1. A docs-only and a tracker-only pull request each get both axes and a verdict, and one comment
  //    whose last line is the record of the head and fork point the inventory read.
  checks++
  let env = run({ prs: [101, 102] }, PRS)
  let result = await execute(env)
  for (const n of [101, 102]) {
    for (const kind of ['inventory', 'standards', 'spec', 'verdict', 'post']) {
      if (!env.calls.includes(`${kind}:${n}`)) fail(`PR ${n}: no ${kind} agent ran`)
    }
    const r = (result.prs || []).find((x) => x.number === n)
    if (!r) { fail(`PR ${n}: no result returned`); continue }
    if (r.outcome !== 'recorded') fail(`PR ${n}: outcome ${r.outcome}, expected recorded`)
    if (r.verdict !== 'merge') fail(`PR ${n}: verdict ${r.verdict}, expected merge`)
    const comments = env.posted.filter((p) => p.n === n)
    if (comments.length !== 1) { fail(`PR ${n}: ${comments.length} comments posted, expected one`); continue }
    const lines = (comments[0].body || '').split('\n')
    const want = `Reviewed ${sha(String(n % 10))} against ${FORK}: merge`
    if (lines[lines.length - 1] !== want) fail(`PR ${n}: the comment's last line is ${JSON.stringify(lines[lines.length - 1])}, expected ${JSON.stringify(want)}`)
    if (!lines.some((l) => /^No mutations run/.test(l))) fail(`PR ${n}: with no candidate and no stated mutation, the comment does not say no mutations run`)
    if (env.calls.some((c) => c.startsWith(`mutate:${n}:`))) fail(`PR ${n}: a mutation agent ran with nothing to mutate`)
  }

  // 2. After that run the main checkout's tracked files are unchanged, nothing new is visible to git,
  //    and every file the run wrote is under its log directory.
  checks++
  const logRel = '.scratch/review-queue/log/2026-10-21/'
  if (env.git('status', '--porcelain') !== '') fail(`the main checkout changed: ${env.git('status', '--porcelain').trim()}`)
  const ignored = env.git('status', '--porcelain', '--ignored', '--untracked-files=all').split('\n').filter(Boolean)
  if (!ignored.length) fail('the run wrote no file at all, so the log directory was never exercised')
  for (const line of ignored) {
    const name = line.slice(3)
    if (!name.startsWith(logRel)) fail(`the run wrote ${name}, outside ${logRel}`)
  }

  // 3. A hand-written record on the current head, PR #76's fixed line in a COMMENTED review, skips the
  //    head: no review agent runs, nothing is posted, and the record's URL is returned.
  checks++
  env = run({ prs: [76] }, PRS)
  result = await execute(env)
  const r76 = (result.prs || []).find((x) => x.number === 76) || {}
  if (r76.skippedBecauseRecorded !== true) fail('PR 76: a record on the current head did not skip it')
  if (r76.outcome !== 'skipped') fail(`PR 76: outcome ${r76.outcome}, expected skipped`)
  if (r76.recordUrl !== CLEARED_76.html_url) fail(`PR 76: recordUrl ${r76.recordUrl}, expected the record's URL`)
  const ran76 = env.calls.filter((c) => c !== 'launch' && !c.startsWith('inventory:'))
  if (ran76.length) fail(`PR 76: agents ran after the inventory of a recorded head: ${ran76.join(', ')}`)
  if (env.posted.length) fail(`PR 76: ${env.posted.length} comment(s) posted on a recorded head`)

  // 4. Lines that are not records do not skip the head, and a record of another head does not either.
  checks++
  env = run({ prs: [77, 78] }, PRS)
  result = await execute(env)
  for (const n of [77, 78]) {
    const r = (result.prs || []).find((x) => x.number === n) || {}
    if (r.skippedBecauseRecorded !== false || r.outcome !== 'recorded') fail(`PR ${n}: outcome ${r.outcome}, skipped ${r.skippedBecauseRecorded}; a line that is not a record of this head skipped it`)
    if (env.posted.filter((p) => p.n === n).length !== 1) fail(`PR ${n}: expected one comment`)
  }
  // The lines that are not records are not read as records of another head either, and the record
  // of an earlier head is reported as one.
  const earlier = (n) => JSON.stringify(((result.prs || []).find((x) => x.number === n) || {}).earlierRecords)
  if (earlier(77) !== '[]') fail(`PR 77: earlierRecords ${earlier(77)}, expected none: a line that is not a record was read as one`)
  if (earlier(78) !== JSON.stringify([CLEARED_76.html_url])) fail(`PR 78: earlierRecords ${earlier(78)}, expected PR #76's review`)

  // 5. With skipRecorded false, a recorded head is reviewed again and gets a new record.
  checks++
  env = run({ prs: [76], skipRecorded: false }, PRS)
  result = await execute(env)
  const again = (result.prs || []).find((x) => x.number === 76) || {}
  if (again.outcome !== 'recorded' || env.posted.length !== 1) fail(`PR 76 with skipRecorded false: outcome ${again.outcome}, ${env.posted.length} comment(s)`)

  // 6. A bad launch starts no agent.
  checks++
  env = run({ prs: [] }, PRS)
  result = await execute(env)
  if (!result || !result.halted || env.calls.length) fail(`a launch with no pull request started ${env.calls.length} agent(s) and returned ${JSON.stringify(result)}`)

  // 7. The producer's comment is a record to the recogniser: served back as the owner's comment, the
  //    comment a first run posted makes a second run on the same head post nothing.
  checks++
  env = run({ prs: [101] }, PRS)
  await execute(env)
  const first = env.posted[0] ? env.posted[0].body : null
  if (first === null) fail('PR 101: the first run posted no comment to serve back')
  else {
    const echo = { author_association: 'OWNER', created_at: '2026-10-21T09:00:00Z', html_url: 'https://github.com/o/r/pull/101#issuecomment-1', body: first }
    env = run({ prs: [101] }, { 101: { ...PRS[101], comments: [echo] } })
    result = await execute(env)
    const r = (result.prs || []).find((x) => x.number === 101) || {}
    if (!r.skippedBecauseRecorded || env.posted.length) fail(`PR 101's second run: outcome ${r.outcome}, ${env.posted.length} comment(s); its own record did not skip the head`)
  }

  // 8. The recogniser agrees with the reader land.sh runs. Each body below holds a merge record of
  //    PR #76's head, separated or padded by a character on which JavaScript's and Python's notions
  //    of a line or of whitespace differ; tools/review_record.py is run on each, and the head must be
  //    skipped exactly when the reader clears it. Only merge records: the reader exits 1 on a hold.
  checks++
  const L = `Reviewed ${H76} against ${B76}: merge`
  const BODIES = [L, `  ${L}\t`, `\ufeff${L}`, `\x1f${L}`, `\xa0${L}`, `\u3000${L}`, `x\u200b${L}`,
    `prose\r${L}`, `prose\v${L}`, `prose\x1d${L}`, `${L}\x85`, `prose\u2028${L}`, `prose\u2029${L}`]
  for (const [i, body] of BODIES.entries()) {
    const entry = { author_association: 'OWNER', created_at: '2026-10-17T17:00:00Z', html_url: `u/r${i}`, body }
    let cleared
    try {
      execFileSync('python3', ['-I', path.join(top, 'tools', 'review_record.py'), H76],
        { input: JSON.stringify({ comments: [[entry]], reviews: [[]] }), stdio: ['pipe', 'ignore', 'ignore'] })
      cleared = true
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error('python3 is required to run tools/review_record.py, the reader this check holds the script to')
      if (e.status !== 1) throw new Error(`tools/review_record.py exited ${e.status} on body ${i}`)
      cleared = false
    }
    env = run({ prs: [76] }, { 76: { ...PRS[76], reviews: [], comments: [entry] } })
    const res = await execute(env)
    const skipped = !!(((res.prs || [])[0]) || {}).skippedBecauseRecorded
    if (skipped !== cleared) fail(`body ${i} ${JSON.stringify(body)}: the reader ${cleared ? 'clears' : 'refuses'} it, the script ${skipped ? 'skips' : 'reviews'} the head`)
  }

  // 9. Two records of the head at the same instant, one comment carrying both verdicts: a hold among
  //    them holds, as in the reader.
  checks++
  const both = { author_association: 'OWNER', created_at: '2026-10-17T17:00:00Z', html_url: 'u/both', body: `Reviewed ${H76} against ${B76}: hold\nReviewed ${H76} against ${B76}: merge` }
  env = run({ prs: [76] }, { 76: { ...PRS[76], reviews: [], comments: [both] } })
  result = await execute(env)
  const tie = (result.prs || [])[0] || {}
  if (tie.verdict !== 'hold') fail(`PR 76 with a hold and a merge at one instant: verdict ${tie.verdict}, expected hold`)

  // The mutations a run posted for one pull request: its comment's table rows (#967's four columns),
  // each as [test cell, what was broken, failed of total, result, log], the test cell the test with its
  // catch as the Broken cell names them, and a row whose Broken cell is not in that form as its cells.
  const TABLE_HEAD = '| Broken | Failed of total | Result | Log |'
  // The five-column table the records before #967 carry, which a check serves as an earlier record.
  const TABLE_HEAD_FIVE = '| Test | What was broken | Failed of total | Result | Log file |'
  const tableOf = (body) => {
    const lines = (body || '').split('\n')
    const at = lines.indexOf(TABLE_HEAD)
    if (at < 0) return null
    const rows = []
    for (const l of lines.slice(at + 2)) {
      if (!l.startsWith('|')) break
      const cells = l.slice(1, -1).split(' | ').map((c) => c.trim())
      const m = /^`([^`]+)`( \(caught by [^`]*?\))?: (.*)$/.exec(cells[0])
      rows.push(m && cells.length === 4 ? [m[1] + (m[2] || ''), m[3], ...cells.slice(1)] : cells)
    }
    return rows
  }
  // The line under the table that gives the why of a row that did not reproduce.
  const whyOf = (body, test) => (body || '').split('\n').find((l) => l.startsWith(`- \`${test}\` `)) || ''
  const resultOf = (n, result) => (result.prs || []).find((x) => x.number === n) || {}
  const commentOf = (env, n) => (env.posted.find((p) => p.n === n) || {}).body || ''

  // 10. A mutation agent that dies, by throwing or by returning nothing, becomes a could-not-run row
  //     and the verdict still runs. On a candidate nobody suspected it is reported and does not hold;
  //     on a nominated test it holds.
  checks++
  const DIES = { 201: pr(201, ['tests/Platform.Registry.Tests/A.cs'], { candidates: [cand('ThrowsTest'), cand('NullTest'), cand('FineTest')] }) }
  env = run({ prs: [201] }, DIES, { mutate: { ThrowsTest: 'throw', NullTest: 'null' } })
  result = await execute(env)
  {
    const r = resultOf(201, result)
    if (!env.calls.includes('verdict:201')) fail('PR 201: a dying mutation agent stopped the verdict')
    if (r.outcome !== 'recorded') fail(`PR 201: outcome ${r.outcome}, expected recorded`)
    for (const t of ['ThrowsTest', 'NullTest']) {
      const m = (r.mutations || []).find((x) => x.test === t)
      if (!m) fail(`PR 201: no mutation row for ${t}, whose agent died`)
      else if (m.result !== 'could-not-run' || !m.why) fail(`PR 201: ${t}'s row is ${JSON.stringify(m)}, expected could-not-run with why`)
      const cells = (tableOf(commentOf(env, 201)) || []).find((c) => c[0] === t)
      if (!cells || cells[3] !== 'could not run' || !/^- `[^`]+` could not run: \S/.test(whyOf(commentOf(env, 201), t))) fail(`PR 201: the comment's table has no could-not-run row with why for ${t}`)
    }
    if (r.verdict !== 'merge') fail(`PR 201: verdict ${r.verdict}; a could-not-run on candidates nobody suspected must not hold`)
  }
  env = run({ prs: [201] }, DIES, { mutate: { ThrowsTest: 'throw', NullTest: 'null' }, nominations: { 201: [{ test: 'NullTest', project: 'tests/Platform.Registry.Tests', why: 'asserts a constant' }] } })
  result = await execute(env)
  if (resultOf(201, result).verdict !== 'hold') fail(`PR 201 with NullTest nominated: verdict ${resultOf(201, result).verdict}; a could-not-run on a nominated test must hold`)

  // 11. Every mutation agent is given its own throwaway worktree under the worktree root, none under
  //     the repository, and is told to remove and prune it after its run.
  checks++
  const WIDE = { 202: pr(202, ['tests/x.cs'], { candidates: [cand('T1'), cand('T2'), cand('T3')] }), 203: pr(203, ['tests/y.cs'], { candidates: [cand('T4')] }) }
  env = run({ prs: [202, 203] }, WIDE)
  await execute(env)
  if (env.mutations.length !== 4) fail(`PRs 202 and 203: ${env.mutations.length} mutation agents, expected 4`)
  const seen = new Set()
  for (const m of env.mutations) {
    const w = m.worktree || ''
    if (!w.startsWith(env.wt + '/')) fail(`mutation ${m.test}: worktree ${JSON.stringify(w)} is not under the worktree root ${env.wt}`)
    if (w === env.repo || w.startsWith(env.repo + '/')) fail(`mutation ${m.test}: worktree ${w} is under the repository`)
    if (seen.has(w)) fail(`mutation ${m.test}: worktree ${w} is shared with another mutation`)
    seen.add(w)
    if (!m.prompt.includes(`git -C ${env.repo} worktree add --detach ${w} `)) fail(`mutation ${m.test}: not told to add its worktree detached at the head`)
    // Removed and pruned after the run: the instruction comes after the worktree is added.
    const added = m.prompt.indexOf(`git -C ${env.repo} worktree add --detach ${w} `)
    if (m.prompt.lastIndexOf(`git -C ${env.repo} worktree remove --force ${w}`) < added) fail(`mutation ${m.test}: not told to remove its worktree after its run`)
    if (m.prompt.lastIndexOf(`git -C ${env.repo} worktree prune`) < added) fail(`mutation ${m.test}: not told to prune worktrees after its run`)
  }

  // 12. With more candidates than the cap, the cap is honoured and what it cut is named in the comment
  //     body handed to gh. The list is the stated mutations, then the nominations, then the remaining
  //     candidates, deduplicated by test.
  checks++
  const CAPPED = { 204: pr(204, ['tests/z.cs'], {
    candidates: [cand('C1'), cand('C2'), cand('Nom'), cand('C3'), cand('Said')],
    statedMutations: [stated('Said', 1, 10)],
  }) }
  env = run({ prs: [204], maxMutationsPerPr: 3 }, CAPPED, { nominations: { 204: [{ test: 'Nom', project: 'tests/Platform.Registry.Tests', why: 'asserts a constant' }] } })
  result = await execute(env)
  {
    const ran = env.mutations.map((m) => m.test)
    if (JSON.stringify(ran) !== JSON.stringify(['Said', 'Nom', 'C1'])) fail(`PR 204 with a cap of 3: mutated ${JSON.stringify(ran)}, expected ["Said","Nom","C1"]`)
    const body = commentOf(env, 204)
    const cutLine = body.split('\n').find((l) => /^Not mutated/.test(l)) || ''
    for (const t of ['C2', 'C3']) if (!cutLine.includes(t)) fail(`PR 204: the comment's not-mutated line ${JSON.stringify(cutLine)} does not name ${t}, which the cap cut`)
    for (const t of ['Said', 'Nom', 'C1']) if (cutLine.includes(t)) fail(`PR 204: the not-mutated line names ${t}, which was mutated`)
    if (JSON.stringify(resultOf(204, result).notMutated) !== JSON.stringify(['C2', 'C3'])) fail(`PR 204: notMutated ${JSON.stringify(resultOf(204, result).notMutated)}, expected ["C2","C3"]`)
    const rows = tableOf(body)
    if (!rows || rows.length !== 3) fail(`PR 204: the comment's mutations table has ${rows ? rows.length : 'no'} rows, expected 3`)
  }
  // The default cap is 3.
  env = run({ prs: [204] }, { 204: { ...CAPPED[204], statedMutations: [] } })
  await execute(env)
  if (env.mutations.length !== 3) fail(`PR 204 with the default cap: ${env.mutations.length} mutation agents, expected 3`)

  // 13. The hold rules. A did-not-fail row holds, a stated mutation that does not reproduce holds, and
  //     a stated mutation that reproduces with its counts merges, its row saying the counts matched.
  //     Removed is for a held mutation only: reported on a stated, nominated or candidate one, the row
  //     is could-not-run and its why says so, which holds the stated and nominated kinds and only
  //     reports the candidate (#885).
  checks++
  const HOLDS = { 205: pr(205, ['tests/h.cs'], { candidates: [cand('Weak')] }), 206: pr(206, ['tests/i.cs'], { statedMutations: [stated('Said', 4, 153)] }) }
  const NOMINATED = { nominations: { 205: [{ test: 'Weak', project: 'tests/Platform.Registry.Tests', why: 'asserts a constant' }] } }
  const cases = [
    [205, { Weak: row('did-not-fail') }, 'hold', 'a did-not-fail row'],
    [206, { Said: row('did-not-fail', 0, 153) }, 'hold', 'a stated mutation that did not reproduce'],
    [206, { Said: row('could-not-run', 0, 0) }, 'hold', 'a stated mutation that could not run'],
    [206, { Said: row('reproduced', 4, 153) }, 'merge', 'a stated mutation reproduced with its counts'],
    [206, { Said: { result: 'went-red-ish', failed: 4, total: 153 } }, 'hold', 'a result that is none of the three', 'could-not-run'],
    [206, { Said: row('removed', 0, 0) }, 'hold', 'removed on a stated mutation, which only a held mutation may report', 'could-not-run', {}, 'stated'],
    [205, { Weak: row('removed', 0, 0) }, 'hold', 'removed on a nominated mutation, which only a held mutation may report', 'could-not-run', NOMINATED, 'nominated'],
    [205, { Weak: row('removed', 0, 0) }, 'merge', 'removed on a candidate mutation, which only a held mutation may report', 'could-not-run', {}, 'candidate'],
  ]
  for (const [n, mutate, want, what, rowWant, extra = {}, kindWant] of cases) {
    env = run({ prs: [n] }, HOLDS, { ...extra, mutate })
    result = await execute(env)
    const r = resultOf(n, result)
    if (r.verdict !== want) fail(`PR ${n} with ${what}: verdict ${r.verdict}, expected ${want}`)
    const first = (r.mutations || [])[0] || {}
    const got = first.result
    if (got !== (rowWant || Object.values(mutate)[0].result)) fail(`PR ${n} with ${what}: the row's result is ${got}, expected ${rowWant || Object.values(mutate)[0].result}`)
    if (kindWant && first.kind !== kindWant) fail(`PR ${n} with ${what}: the row's kind is ${first.kind}, expected ${kindWant}`)
    if (kindWant && !/^removed is only for a held mutation/.test(first.why || '')) fail(`PR ${n} with ${what}: the row's why ${JSON.stringify(first.why)} does not say removed is only for a held mutation`)
    // Nor is removed offered to it (#886): only the held mutation's prompt names it.
    if (kindWant && ((env.mutations[0] || {}).prompt || '').includes('removed, for this held mutation only')) fail(`PR ${n} with ${what}: the ${kindWant} mutation prompt offers removed, which is for a held mutation only`)
    const body = commentOf(env, n)
    if (body.split('\n').pop() !== `Reviewed ${HOLDS[n].head} against ${FORK}: ${want}`) fail(`PR ${n} with ${what}: the record does not say ${want}`)
    const rows = tableOf(body)
    if (!rows || rows.length !== 1 || rows[0].length !== 5) fail(`PR ${n} with ${what}: the comment's mutations table is ${JSON.stringify(rows)}, expected one row of four cells, its Broken cell naming the test, under ${TABLE_HEAD}`)
    else if (!/^mutation-1\.txt$|\/mutation-1\.txt$/.test(rows[0][4])) fail(`PR ${n} with ${what}: log file cell ${rows[0][4]}`)
  }
  {
    env = run({ prs: [206] }, HOLDS, { mutate: { Said: row('reproduced', 4, 153) } })
    result = await execute(env)
    const m = (resultOf(206, result).mutations || [])[0] || {}
    if (m.countsMatched !== true) fail(`PR 206: a stated 4 of 153 reproduced as 4 of 153 has countsMatched ${m.countsMatched}`)
    const cells = (tableOf(commentOf(env, 206)) || [])[0] || []
    if (cells[2] !== '4 of 153, as stated' || cells[3] !== 'reproduced') fail(`PR 206: the row reads ${JSON.stringify(cells)}, expected "4 of 153, as stated" and reproduced`)
    env = run({ prs: [206] }, HOLDS, { mutate: { Said: row('reproduced', 3, 153) } })
    result = await execute(env)
    const off = (resultOf(206, result).mutations || [])[0] || {}
    if (off.countsMatched !== false) fail(`PR 206: a stated 4 of 153 reproduced as 3 of 153 has countsMatched ${off.countsMatched}`)
    env = run({ prs: [206] }, HOLDS, { mutate: { Said: row('reproduced', 4, 150) } })
    result = await execute(env)
    const offTotal = (resultOf(206, result).mutations || [])[0] || {}
    if (offTotal.countsMatched !== false) fail(`PR 206: a stated 4 of 153 reproduced as 4 of 150 has countsMatched ${offTotal.countsMatched}`)
    // A body that gives the failed count and no total (-1) is compared on what it gives: a reproduced
    // 4 matches a stated "failed 4", whatever the total, and the prompt never quotes "of -1".
    const NO_TOTAL = { 206: { ...HOLDS[206], statedMutations: [stated('Said', 4, -1)] } }
    env = run({ prs: [206] }, NO_TOTAL, { mutate: { Said: row('reproduced', 4, 153) } })
    result = await execute(env)
    const noTotal = (resultOf(206, result).mutations || [])[0] || {}
    if (noTotal.countsMatched !== true) fail(`PR 206: a stated "failed 4" with no total reproduced as 4 of 153 has countsMatched ${noTotal.countsMatched}`)
    const said = (env.mutations[0] || {}).prompt || ''
    if (!said.includes('(failed 4).')) fail('PR 206: the mutation prompt does not give the stated "failed 4" alone, with no total')
  }

  // A caught candidate (#689): the inventory pinned a break to a test that could not go red on it, and
  // the project caught it through a sibling. Accepted by the verdict, the row is reproduced, merges and
  // its cell names both tests; not accepted, it holds, reads did-not-fail and loses its caught cell. A
  // stated or nominated mutation keeps its own test: reported reproduced on other tests alone, it is
  // did-not-fail and holds, with no caught cell, whatever the verdict accepts.
  checks++
  {
    const SIBLING = 'Platform.Registry.Tests.SiblingTests.Excludes_the_stand_in'
    const CAND = { 207: pr(207, ['tests/c.cs'], { candidates: [cand('Misaimed')] }) }
    const caughtCand = { Misaimed: { ...row('reproduced', 1, 222), failingNames: [SIBLING], why: 'the break is caught by the sibling, not by Misaimed' } }
    env = run({ prs: [207] }, CAND, { mutate: caughtCand, caught: { 207: ['Misaimed'] } })
    result = await execute(env)
    {
      const c = resultOf(207, result)
      const m = (c.mutations || [])[0] || {}
      if (m.result !== 'reproduced' || JSON.stringify(m.caughtBy) !== JSON.stringify([SIBLING])) fail(`PR 207 with the candidate Misaimed caught and accepted: its row is ${JSON.stringify(m)}`)
      if (c.verdict !== 'merge') fail(`PR 207 with the candidate Misaimed caught and accepted: verdict ${c.verdict}, expected merge`)
      const cells = (tableOf(commentOf(env, 207)) || [])[0] || []
      if (cells[0] !== `Misaimed (caught by ${SIBLING})`) fail(`PR 207 with the candidate Misaimed caught and accepted: its Test cell is ${JSON.stringify(cells[0])}, expected one naming both tests`)
      const prompt = (env.mutations[0] || {}).prompt || ''
      if (!/stayed green, the result is reproduced all the same/.test(prompt)) fail('the candidate mutation prompt does not say a break caught by another test is reproduced')
      if (/removed, for this held mutation only/.test(prompt)) fail('the candidate mutation prompt offers removed, which is for a held mutation only')
      const verdictPrompt = env.prompts['verdict:207'] || ''
      if (!/A caught row is a held or candidate break/.test(verdictPrompt)) fail('the verdict prompt does not say a candidate break can be caught')
      if (!/why the named test could not go red on that break/.test(verdictPrompt) || !/A candidate that guards the break and stayed green proves nothing/.test(verdictPrompt)) fail('the verdict prompt does not ask, for a caught candidate, why the named test could not go red')
    }
    env = run({ prs: [207] }, CAND, { mutate: caughtCand })
    result = await execute(env)
    {
      const c = resultOf(207, result)
      const m = (c.mutations || [])[0] || {}
      if (c.verdict !== 'hold' || m.result !== 'did-not-fail') fail(`PR 207 with the candidate Misaimed caught and not accepted: verdict ${c.verdict}, row ${m.result}, expected hold and did-not-fail`)
      if (commentOf(env, 207).includes('(caught by ')) fail('a caught candidate the verdict did not accept still reads "caught by" in the table')
    }
    // A nominated mutation, and a stated one, the project caught on another test alone: did-not-fail,
    // even when the verdict lists the test as accepted, since neither may be answered by a catch.
    const NOM = { 208: pr(208, ['tests/n.cs'], { candidates: [cand('Nom')] }) }
    const nominations = { 208: [{ test: 'Nom', project: 'tests/Platform.Registry.Tests', why: 'asserts a constant' }] }
    for (const [n, served, test, kind, extra] of [[208, NOM, 'Nom', 'nominated', { nominations }], [206, HOLDS, 'Said', 'stated', {}]]) {
      env = run({ prs: [n] }, served, { ...extra, mutate: { [test]: { ...row('reproduced', 1, 153), failingNames: [SIBLING], why: 'went red' } }, caught: { [n]: [test] } })
      result = await execute(env)
      const c = resultOf(n, result)
      const m = (c.mutations || []).find((x) => x.test === test) || {}
      if (m.result !== 'did-not-fail' || c.verdict !== 'hold') fail(`PR ${n} with the ${kind} ${test} red only on ${SIBLING}: row ${m.result}, verdict ${c.verdict}, expected did-not-fail and hold`)
      if ((m.caughtBy || []).length || commentOf(env, n).includes('(caught by ')) fail(`PR ${n} with the ${kind} ${test} red only on another test: it has a caught cell`)
      if (!(m.why || '').includes(`the project went red only on ${SIBLING}, and a ${kind} mutation keeps its own test`)) fail(`PR ${n} with the ${kind} ${test} red only on another test: why ${JSON.stringify(m.why)}`)
      // The fail-closed check runs before the counts are compared, so a stated row it turns
      // did-not-fail carries no counts verdict (#689's Answer).
      if (m.countsMatched !== null) fail(`PR ${n} with the ${kind} ${test} red only on another test: countsMatched ${m.countsMatched}, expected null on a did-not-fail row`)
      const prompt = (env.mutations.find((x) => x.test === test) || {}).prompt || ''
      if (!/stayed green, the result is did-not-fail: failingNames names the tests that went red/.test(prompt) || /reproduced all the same/.test(prompt)) fail(`the ${kind} mutation prompt does not say a break caught only by another test is did-not-fail`)
    }
    // A stated cell that names a unittest class is that class's methods (#1416): unittest prints a
    // failing name as a method of its class, so on #1406 the cell FencedBoxTests, red on all five of
    // its methods, matched none and read did-not-fail. Red only on that class's methods, in either
    // printed form or under a dotted module, it reproduces and merges; a cell naming the class with
    // its module does too. Red only on another class's methods, or on a class whose name merely ends
    // in the cell's, it is still did-not-fail and holds. A name xUnit printed, 'Ns.Class.Method(args)',
    // is read the same way (#1452): on #1451 the cell PolicyConfigurationTests, red on seven of its
    // methods, read did-not-fail. Red only on another class's methods, or on a class whose name ends
    // in the cell's but not at a dot, it is still did-not-fail and holds.
    {
      const CLS = 'FencedBoxTests'
      const PY = 'tools/landing_subjects_tests.py'
      for (const [cell, names, want, verdict] of [
        [CLS, ['test_a (__main__.FencedBoxTests)', 'test_b (__main__.FencedBoxTests)'], 'reproduced', 'merge'],
        [CLS, ['test_a (__main__.FencedBoxTests.test_a)'], 'reproduced', 'merge'],
        [CLS, ['test_a (tools.landing_subjects_tests.FencedBoxTests) (k=\'v\')'], 'reproduced', 'merge'],
        [`__main__.${CLS}`, ['test_a (__main__.FencedBoxTests)'], 'reproduced', 'merge'],
        [CLS, ['test_a (__main__.OtherTests)', 'test_b (__main__.OtherTests.test_b)'], 'did-not-fail', 'hold'],
        [CLS, ['test_a (__main__.XFencedBoxTests)'], 'did-not-fail', 'hold'],
        ['PolicyConfigurationTests', ['Platform.Registry.Tests.PolicyConfigurationTests.Nom', 'Platform.Registry.Tests.PolicyConfigurationTests.Other(value: "a.b")'], 'reproduced', 'merge'],
        ['PolicyConfigurationTests', ['Platform.Registry.Tests.OtherTests.Nom', 'Platform.Registry.Tests.OtherTests.Other'], 'did-not-fail', 'hold'],
        ['ConfigurationTests', ['Platform.Registry.Tests.PolicyConfigurationTests.Nom'], 'did-not-fail', 'hold'],
      ]) {
        const SERVED = { 206: pr(206, [PY], { statedMutations: [stated(cell, names.length, 104, PY)] }) }
        env = run({ prs: [206] }, SERVED, { mutate: { [cell]: { ...row('reproduced', names.length, 104), failingNames: names } } })
        result = await execute(env)
        const c = resultOf(206, result)
        const m = (c.mutations || []).find((x) => x.test === cell) || {}
        if (m.result !== want || c.verdict !== verdict) fail(`PR 206 with the stated row ${cell} red on ${JSON.stringify(names)}: row ${m.result}, verdict ${c.verdict}, expected ${want} and ${verdict}`)
      }
    }
    // A nomination whose test carries a qualifier after its name is mutated under the bare name, and
    // red on that test it reads reproduced and merges (#763): on #762 the qualifier turned it did-not-fail.
    {
      const QUALIFIED = { 208: [{ test: 'Nom (only the Assert.Null(response.Headers.Location) line)', project: 'tests/Platform.Registry.Tests', why: 'asserts a header nothing sets' }] }
      const red = { ...row('reproduced', 1, 10), failingNames: ['Platform.Registry.Tests.NomTests.Nom'] }
      env = run({ prs: [208] }, NOM, { nominations: QUALIFIED, mutate: { Nom: red, [QUALIFIED[208][0].test]: red } })
      result = await execute(env)
      const c = resultOf(208, result)
      const m = (c.mutations || []).find((x) => x.kind === 'nominated') || {}
      if (m.test !== 'Nom' || m.result !== 'reproduced' || c.verdict !== 'merge') fail(`PR 208 with the nomination "Nom (only the ... line)" red on Nom: row ${JSON.stringify({ test: m.test, result: m.result })}, verdict ${c.verdict}, expected Nom reproduced and merge`)
      const prompt = (env.mutations.find((x) => x.test === 'Nom') || {}).prompt || ''
      if (!/asserts a header nothing sets/.test(prompt)) fail('PR 208: the qualified nomination\'s why did not reach the mutation prompt')
      if (!/nominated as Nom \(only the Assert\.Null/.test(prompt)) fail('PR 208: the qualified nomination\'s qualifier did not reach the mutation prompt')
    }
    // A nomination that is prose before its first '(' keeps its whole text as its test, not its first
    // word (#1091): on #1085 'the comments index jq tail check (19a)' read as 'the', and a catch the
    // verdict accepted under the other rows' names held on that one. On a Node companion, red on its
    // own check's message, it is a caught row the verdict answers by that name: accepted it reproduces
    // and merges, and not accepted it holds, its Broken cell naming it for the next review.
    {
      const CMJS = '.claude/workflows/morning_tests.mjs'
      const PROSE_CELL = 'the comments index jq tail check (19a)'
      const SHAPE = { 208: pr(208, [CMJS, '.claude/workflows/morning.js']) }
      const prose = { 208: [{ test: PROSE_CELL, project: CMJS, why: 'asserts a constant tail' }] }
      const red = { ...row('reproduced', 1, 54), failingNames: ['the comments index counts the trailing newlines of [0,0,0], not 1,2,0'] }
      for (const [accept, want, verdict] of [[true, 'reproduced', 'merge'], [false, 'did-not-fail', 'hold']]) {
        env = run({ prs: [208] }, SHAPE, { nominations: prose, mutate: { [PROSE_CELL]: red, the: red }, caught: accept ? { 208: [PROSE_CELL] } : {} })
        result = await execute(env)
        const c = resultOf(208, result)
        const ms = (c.mutations || []).filter((x) => x.kind === 'nominated')
        if (ms.length !== 1 || ms[0].test !== PROSE_CELL || ms[0].result !== want || c.verdict !== verdict) fail(`PR 208 with the nomination ${JSON.stringify(PROSE_CELL)}, ${accept ? 'accepted' : 'not accepted'}: rows ${JSON.stringify(ms.map((m) => ({ test: m.test, result: m.result })))}, verdict ${c.verdict}, expected the whole cell ${want} and ${verdict}`)
        if (!(env.prompts['verdict:208'] || '').includes(`put ${JSON.stringify(PROSE_CELL)} in caughtAccepted`)) fail(`PR 208: the verdict prompt does not name the cell ${JSON.stringify(PROSE_CELL)} to accept`)
        if (!accept && !commentOf(env, 208).split('\n').some((l) => l.startsWith(`| \`${PROSE_CELL}\`: `))) fail(`PR 208: the held record's Broken cell does not name ${JSON.stringify(PROSE_CELL)}`)
      }
      // With no parenthesis the whole text is what comes before it, and it is prose all the same.
      const NOPAREN = 'the comments index jq tail check'
      env = run({ prs: [208] }, SHAPE, { nominations: { 208: [{ ...prose[208][0], test: NOPAREN }] }, mutate: { [NOPAREN]: red, the: red }, caught: { 208: [NOPAREN] } })
      result = await execute(env)
      {
        const m = (resultOf(208, result).mutations || []).find((x) => x.kind === 'nominated') || {}
        if (m.test !== NOPAREN || m.result !== 'reproduced') fail(`PR 208 with the nomination ${JSON.stringify(NOPAREN)}: row ${JSON.stringify({ test: m.test, result: m.result })}, expected the whole cell reproduced`)
      }
      // Two prose cells that differ only in their parenthesis keep a row each: read by the text before
      // it, the dedup by test folds the second one away and nobody mutates it.
      const TWO = ['the tail check (19a)', 'the tail check (19b)']
      env = run({ prs: [208] }, SHAPE, { nominations: { 208: TWO.map((test) => ({ test, project: CMJS, why: 'asserts a constant' })) }, mutate: { [TWO[0]]: red, [TWO[1]]: red }, caught: { 208: TWO } })
      result = await execute(env)
      {
        const tests = (resultOf(208, result).mutations || []).filter((x) => x.kind === 'nominated').map((m) => m.test)
        if (TWO.some((t) => !tests.includes(t))) fail(`PR 208 with the nominations ${JSON.stringify(TWO)}: rows ${JSON.stringify(tests)}, expected a row for each`)
      }
      // A backtick leaves the name: a Broken cell holding one reads as no row in the next review, so a
      // hold on it would be forgotten.
      const TICKED = 'the `tail` check (19a)'
      const UNTICKED = 'the tail check (19a)'
      env = run({ prs: [208] }, SHAPE, { nominations: { 208: [{ ...prose[208][0], test: TICKED }] }, mutate: { [UNTICKED]: red, [TICKED]: red } })
      result = await execute(env)
      {
        const m = (resultOf(208, result).mutations || []).find((x) => x.kind === 'nominated') || {}
        if (m.test !== UNTICKED) fail(`PR 208 with the nomination ${JSON.stringify(TICKED)}: row ${JSON.stringify(m.test)}, expected ${JSON.stringify(UNTICKED)}`)
      }
      // A cell that is only backticks and spaces names no test: its row could not run, and holds (#811).
      env = run({ prs: [208] }, SHAPE, { nominations: { 208: [{ ...prose[208][0], test: '` `' }] } })
      result = await execute(env)
      {
        const c = resultOf(208, result)
        const m = (c.mutations || []).find((x) => x.kind === 'nominated') || {}
        if (m.result !== 'could-not-run' || c.verdict !== 'hold') fail(`PR 208 with the nomination "\` \`": row ${JSON.stringify({ test: m.test, result: m.result })}, verdict ${c.verdict}, expected could-not-run and hold`)
      }
      // A backtick leaves a one-word name as well: held on '`Nom`', the Broken cell would read as no
      // row in the next review, and red on Nom the row would not read as its own.
      env = run({ prs: [208] }, NOM, { nominations: { 208: [{ test: '`Nom`', project: 'tests/Platform.Registry.Tests', why: 'asserts a constant' }] }, mutate: { Nom: row('did-not-fail') } })
      result = await execute(env)
      {
        const m = (resultOf(208, result).mutations || []).find((x) => x.kind === 'nominated') || {}
        if (m.test !== 'Nom' || m.result !== 'did-not-fail') fail(`PR 208 with the nomination "\`Nom\`": row ${JSON.stringify({ test: m.test, result: m.result })}, expected Nom did-not-fail`)
        if (commentOf(env, 208).includes('``Nom``')) fail('PR 208 with the nomination "`Nom`": the held record\'s Broken cell keeps its backticks')
      }
      const onTicked = { ...row('reproduced', 1, 10), failingNames: ['Platform.Registry.Tests.NomTests.Nom'] }
      for (const ticked of ['`Nom` (only the Assert.Null line)', '`Nom` only the Assert.Null line']) {
        env = run({ prs: [208] }, NOM, { nominations: { 208: [{ test: ticked, project: 'tests/Platform.Registry.Tests', why: 'asserts a constant' }] }, mutate: { Nom: onTicked } })
        result = await execute(env)
        const c = resultOf(208, result)
        const m = (c.mutations || []).find((x) => x.kind === 'nominated') || {}
        if (m.test !== 'Nom' || m.result !== 'reproduced' || c.verdict !== 'merge') fail(`PR 208 with the nomination ${JSON.stringify(ticked)}: row ${JSON.stringify({ test: m.test, result: m.result })}, verdict ${c.verdict}, expected Nom reproduced and merge`)
      }
      // A prose cell that is a candidate's whole name is that candidate: one row, lent what it guards.
      const NAMED = 'morning_tests check 19a (comments index jq)'
      const WITHCAND = { 208: pr(208, [CMJS, '.claude/workflows/morning.js'], { candidates: [{ test: NAMED, project: CMJS, file: CMJS, guards: 'the tail capture', breaks: '.claude/workflows/morning.js' }] }) }
      env = run({ prs: [208] }, WITHCAND, { nominations: { 208: [{ test: NAMED, project: CMJS, why: 'asserts a constant' }] }, mutate: { [NAMED]: red }, caught: { 208: [NAMED] } })
      result = await execute(env)
      {
        const ms = (resultOf(208, result).mutations || []).filter((x) => x.test === NAMED)
        const prompt = (env.mutations.find((x) => x.test === NAMED) || {}).prompt || ''
        if (ms.length !== 1 || ms[0].kind !== 'nominated') fail(`PR 208 with the nomination ${JSON.stringify(NAMED)}, a candidate's name: rows ${JSON.stringify(ms.map((m) => ({ test: m.test, kind: m.kind })))}, expected one nominated row`)
        if (!prompt.includes('It guards: the tail capture')) fail(`PR 208: the candidate ${JSON.stringify(NAMED)} did not lend the nomination what it guards`)
      }
      // A cell that is a candidate's whole name is that candidate even when its first word is another
      // candidate's test: read as the whole-file row, any red check in the file would be its own.
      const SCOPED = 'morning_tests.mjs check 19a'
      const BOTH = { 208: pr(208, [CMJS, '.claude/workflows/morning.js'], { candidates: [
        { test: 'morning_tests.mjs', project: CMJS, file: CMJS, guards: 'the whole companion', breaks: '.claude/workflows/morning.js' },
        { test: SCOPED, project: CMJS, file: CMJS, guards: 'the tail capture', breaks: '.claude/workflows/morning.js' },
      ] }) }
      env = run({ prs: [208] }, BOTH, { nominations: { 208: [{ test: SCOPED, project: CMJS, why: 'asserts a constant' }] }, mutate: { [SCOPED]: red, 'morning_tests.mjs': red }, caught: { 208: [SCOPED] } })
      result = await execute(env)
      {
        const ms = (resultOf(208, result).mutations || []).filter((x) => x.kind === 'nominated')
        if (ms.length !== 1 || ms[0].test !== SCOPED) fail(`PR 208 with the nomination ${JSON.stringify(SCOPED)}, a candidate's name whose first word is another candidate's: rows ${JSON.stringify(ms.map((m) => m.test))}, expected ${JSON.stringify(SCOPED)}`)
      }
      // A first word that is a candidate's test is that test, whatever prose follows it, and red on
      // it the row reproduces: this reading is why prose is not simply any cell with a space.
      const SPACED = 'Nom only the Assert.Null line'
      const onNom = { ...row('reproduced', 1, 10), failingNames: ['Platform.Registry.Tests.NomTests.Nom'] }
      env = run({ prs: [208] }, NOM, { nominations: { 208: [{ test: SPACED, project: 'tests/Platform.Registry.Tests', why: 'asserts a constant' }] }, mutate: { Nom: onNom, [SPACED]: onNom } })
      result = await execute(env)
      {
        const c = resultOf(208, result)
        const m = (c.mutations || []).find((x) => x.kind === 'nominated') || {}
        if (m.test !== 'Nom' || m.result !== 'reproduced' || c.verdict !== 'merge') fail(`PR 208 with the nomination ${JSON.stringify(SPACED)} and the candidate Nom: row ${JSON.stringify({ test: m.test, result: m.result })}, verdict ${c.verdict}, expected Nom reproduced and merge`)
      }
    }
    // A cell with no name before its first space or '(' keeps its whole text and still gets a row: an
    // empty name would be dropped with no row the verdict could see.
    {
      const UNNAMED = { 208: [{ test: '(x) Nom', project: 'tests/Platform.Registry.Tests', why: 'asserts a constant' }] }
      env = run({ prs: [208] }, NOM, { nominations: UNNAMED, mutate: { '(x) Nom': row('did-not-fail') } })
      result = await execute(env)
      const m = (resultOf(208, result).mutations || []).find((x) => x.kind === 'nominated')
      if (!m || m.test !== '(x) Nom') fail(`PR 208 with the nomination "(x) Nom": row ${JSON.stringify(m && { test: m.test, result: m.result })}, expected a row for "(x) Nom"`)
    }
    // A cell that names no test at all, empty or whitespace only, still gets a row (#811): it is
    // could-not-run without a mutation agent, since there is no test to break, and it holds. Two such
    // nominations keep a row each, so the dedup by test cannot fold one into the other.
    for (const cells of [['   '], [''], ['   ', '']]) {
      const BLANK = { 208: cells.map((test, i) => ({ test, project: 'tests/Platform.Registry.Tests', why: `asserts constant ${i + 1}` })) }
      env = run({ prs: [208] }, NOM, { nominations: BLANK, mutate: { Nom: row('reproduced', 1, 10) } })
      result = await execute(env)
      const c = resultOf(208, result)
      const ms = (c.mutations || []).filter((x) => x.kind === 'nominated')
      const label = `PR 208 with the nominations ${JSON.stringify(cells)}`
      if (ms.length !== cells.length) fail(`${label}: ${ms.length} nominated rows, expected ${cells.length}`)
      if (ms.some((m) => m.result !== 'could-not-run' || !/names no test/.test(m.why || ''))) fail(`${label}: rows ${JSON.stringify(ms.map((m) => ({ test: m.test, result: m.result, why: m.why })))}, expected could-not-run naming no test`)
      if (cells.some((_, i) => !ms.some((m) => (m.why || '').includes(`asserts constant ${i + 1}`)))) fail(`${label}: a nomination's why did not reach its row`)
      if (ms.some((m) => m.logFile !== '-')) fail(`${label}: a row that ran no agent names a log file: ${JSON.stringify(ms.map((m) => m.logFile))}`)
      if (c.verdict !== 'hold') fail(`${label}: verdict ${c.verdict}, expected hold`)
      if (env.mutations.some((x) => x.test !== 'Nom')) fail(`${label}: a mutation agent ran for a nomination that names no test`)
    }
    // A Python unittest cell is read as its whole dotted name: red on its own class it reads
    // reproduced, red only on another class's same-named method it is did-not-fail. Text after the
    // closing parenthesis leaves that reading as it is (#809): the cell is read by the unittest form
    // at its start, and the trailing text stays in why.
    for (const cell of ['test_x (pkg.C.test_x)', 'test_x (pkg.C.test_x) red on Assert']) {
      for (const [red, want] of [['test_x (pkg.C.test_x)', 'reproduced'], ['test_x (pkg.Other.test_x)', 'did-not-fail']]) {
        const PY = { 208: [{ test: cell, project: 'tests/py', why: 'asserts a constant' }] }
        env = run({ prs: [208] }, NOM, { nominations: PY, mutate: { 'pkg.C.test_x': { ...row('reproduced', 1, 10), failingNames: [red] } } })
        result = await execute(env)
        const m = (resultOf(208, result).mutations || []).find((x) => x.kind === 'nominated') || {}
        if (m.test !== 'pkg.C.test_x' || m.result !== want) fail(`PR 208 with the nomination "${cell}" red on ${red}: row ${JSON.stringify({ test: m.test, result: m.result })}, expected pkg.C.test_x ${want}`)
        const prompt = (env.mutations.find((x) => x.test === 'pkg.C.test_x') || {}).prompt || ''
        if (!prompt.includes(`asserts a constant (nominated as ${cell})`)) fail(`PR 208 with the nomination "${cell}": its why did not reach the mutation prompt with the cell's text`)
      }
    }
    // Only unittest's printed module.Class.method shape names the whole test, spaces before it or
    // not: three or more dotted parts ending in the bare name (#809). A dotted qualifier such as
    // '(Assert.Null)', or one ending in the bare name such as '(Assert.Nom)', and the pre-3.11
    // 'test_x (pkg.C)', read as the bare name; text after the parenthesis changes none of it. The
    // form is read only at the cell's start: 'Nom see Nom (a.b.Nom)', the first word a candidate, is Nom.
    for (const [cell, want] of [['Nom (Assert.Null)', 'Nom'], ['Nom (Assert.Nom)', 'Nom'], ['test_x (pkg.C)', 'test_x'], ['test_x  (pkg.C.test_x)', 'pkg.C.test_x'], ['test_x (pkg.C.test_x) red on Assert', 'pkg.C.test_x'], ['Nom see Nom (a.b.Nom)', 'Nom']]) {
      env = run({ prs: [208] }, NOM, { nominations: { 208: [{ test: cell, project: 'tests/py', why: 'asserts a constant' }] }, mutate: { [want]: row('reproduced', 1, 10) } })
      result = await execute(env)
      const m = (resultOf(208, result).mutations || []).find((x) => x.kind === 'nominated') || {}
      if (m.test !== want) fail(`PR 208 with the nomination "${cell}": row test ${m.test}, expected ${want}`)
    }
    // The pre-3.11 cell 'test_x (pkg.C)' keeps its parenthesis as a class to check (#808): red on a
    // failing name unittest printed, in either form, the row is the nomination only when that name's
    // class is pkg.C, so another class's test_x red alone is did-not-fail, as it was before the bare
    // reading. A failing name in no unittest form, as xUnit prints 'Ns.Class.Nom', is matched by the
    // bare name, so 'Nom (Assert.Null)' red on its own test still reproduces (#764), as 'Nom
    // (Assert.Nom)' does now that it reads as Nom (#809). Text after the parenthesis keeps its class.
    for (const [cell, red, want] of [
      ['test_x (pkg.C)', 'test_x (pkg.C)', 'reproduced'],
      ['test_x (pkg.C)', 'test_x (pkg.C.test_x)', 'reproduced'],
      ['test_x (pkg.C)', 'test_x (top.pkg.C) (k=\'v\')', 'reproduced'],
      ['test_x (pkg.C)', 'test_x (pkg.Other)', 'did-not-fail'],
      ['test_x (pkg.C)', 'test_x (pkg.Other.test_x)', 'did-not-fail'],
      ['test_x (pkg.C)', 'test_x (other.pkg.Cx)', 'did-not-fail'],
      ['Nom (Assert.Null)', 'Platform.Registry.Tests.NomTests.Nom', 'reproduced'],
      ['Nom (Assert.Null)', 'Platform.Registry.Tests.NomTests.Nom(kind: "a.b")', 'reproduced'],
      ['Nom (Assert.Nom)', 'Platform.Registry.Tests.NomTests.Nom', 'reproduced'],
      ['test_x (pkg.C) red on Assert', 'test_x (pkg.C.test_x)', 'reproduced'],
      ['test_x (pkg.C) red on Assert', 'test_x (pkg.Other.test_x)', 'did-not-fail'],
    ]) {
      const bare = cell.split(' ')[0]
      env = run({ prs: [208] }, NOM, { nominations: { 208: [{ test: cell, project: 'tests/py', why: 'asserts a constant' }] }, mutate: { [bare]: { ...row('reproduced', 1, 10), failingNames: [red] } } })
      result = await execute(env)
      const m = (resultOf(208, result).mutations || []).find((x) => x.kind === 'nominated') || {}
      if (m.test !== bare || m.result !== want) fail(`PR 208 with the nomination "${cell}" red on ${red}: row ${JSON.stringify({ test: m.test, result: m.result })}, expected ${bare} ${want}`)
    }
    // A candidate keyed by the bare name lends a dotted nomination what it guards and breaks.
    {
      const PYCAND = { 208: pr(208, ['tests/py/t.py'], { candidates: [cand('test_x', 'tests/py')] }) }
      env = run({ prs: [208] }, PYCAND, { nominations: { 208: [{ test: 'test_x (pkg.C.test_x)', project: 'tests/py', why: 'asserts a constant' }] }, mutate: { 'pkg.C.test_x': row('reproduced', 1, 10) } })
      result = await execute(env)
      const prompt = (env.mutations.find((x) => x.test === 'pkg.C.test_x') || {}).prompt || ''
      if (!/It guards: what test_x guards\. Break that in the source it guards \(src\/test_x\.cs\)/.test(prompt)) fail('PR 208: the candidate test_x did not lend the nomination pkg.C.test_x what it guards')
    }
    // Reported reproduced with no failing names, a nominated row stays as reported: nothing names a catch.
    env = run({ prs: [208] }, NOM, { nominations, mutate: { Nom: row('reproduced', 1, 10) } })
    result = await execute(env)
    if (((resultOf(208, result).mutations || [])[0] || {}).result !== 'reproduced') fail('PR 208: a nominated row reproduced with no failing names did not stay reproduced')
  }

  // A unittest subtest's printed name, 'test_x (pkg.Class) (k='v')', is read without its parameters
  // parenthesis (#793): on #792 a candidate red on its own subtest read as caught elsewhere and held.
  // Red on its own subtest, in either printed form, the candidate reproduces with no caught cell and
  // merges; red only on another class's subtest of the same method it is still a catch, and holds.
  checks++
  {
    const T = 'test_every_closing_keyword_is_read'
    const SUB = { 209: pr(209, ['tools/land_tests.py'], { candidates: [{ test: `ClosesTests.${T}`, project: 'tools/land_tests.py', file: 'tools/land_tests.py', guards: 'every closing keyword', breaks: 'tools/land.sh' }] }) }
    for (const [names, want, verdict] of [
      [[`test_a_closing_reference_anywhere_in_a_line_is_read (__main__.ClosesTests) (description='\\tResolved: #352\\r')`, `${T} (__main__.ClosesTests) (keyword='resolved')`], 'reproduced', 'merge'],
      [[`${T} (__main__.ClosesTests.${T}) (keyword='resolved')`], 'reproduced', 'merge'],
      [[`${T} (__main__.ClosesTests) (keyword='(re)solved')`], 'reproduced', 'merge'],
      [[`${T} (__main__.ClosesTests) [a message (with a parenthesis)]`], 'reproduced', 'merge'],
      [[`${T} (__main__.ClosesTests.${T}) [a message] (keyword='resolved')`], 'reproduced', 'merge'],
      [[`${T} (__main__.OtherTests) (keyword='resolved')`], 'did-not-fail', 'hold'],
    ]) {
      env = run({ prs: [209] }, SUB, { mutate: { [`ClosesTests.${T}`]: { ...row('reproduced', names.length, 85), failingNames: names } } })
      result = await execute(env)
      const c = resultOf(209, result)
      const m = (c.mutations || []).find((x) => x.test === `ClosesTests.${T}`) || {}
      if (m.result !== want || c.verdict !== verdict || (want === 'reproduced' && (m.caughtBy || []).length)) fail(`PR 209 with the candidate ClosesTests.${T} failing as ${JSON.stringify(names)}: row ${JSON.stringify({ result: m.result, caughtBy: m.caughtBy })}, verdict ${c.verdict}, expected ${want} with no caught cell and ${verdict}`)
    }
  }

  // A candidate that is its whole file, a Python companion listed as one row (#793): on #791 no
  // failing name matched 'overnight_answers_tests.py (companion)', so the companion red on its own test
  // read as caught elsewhere and held. A candidate whose project is its file and whose test is that
  // path or basename, and nothing else, owns every failing name in its run: reproduced, no caught
  // cell, merge, with no catch accepted, and it keeps its own row beside a candidate in the same file.
  // Anything else red only on another test is a catch the verdict did not accept, did-not-fail, and
  // holds (#794): a test that adds to the name; a file-shaped test that is not its file; a
  // Terraform test file, whose project is its directory, red on a sibling file's run; and a test
  // named as its project's path or basename but written in another file, since the whole file is
  // keyed off the candidate's file as well as its project (#805).
  checks++
  {
    const F = 'tools/overnight_answers_tests.py'
    const ONE = 'ConfirmTests.test_every_confirm_comment_counts'
    const RED = ['test_a_confirm_from_another_account_or_not_opening_confirm_does_not_count (__main__.ConfirmTests)']
    const comp = (test, project = F, file = F) => ({ test, project, file, guards: 'every rule of the reader', breaks: 'tools/overnight_answers.py' })
    const verdictOf = async (cands, mutate) => {
      env = run({ prs: [210] }, { 210: pr(210, [F], { candidates: cands }) }, { mutate })
      result = await execute(env)
      return resultOf(210, result)
    }
    for (const whole of [F, 'overnight_answers_tests.py']) {
      const c = await verdictOf([comp(whole), comp(ONE)], { [whole]: { ...row('reproduced', 1, 18), failingNames: RED }, [ONE]: row('reproduced', 1, 18) })
      const m = (c.mutations || []).find((x) => x.test === whole) || {}
      if (m.result !== 'reproduced' || (m.caughtBy || []).length || c.verdict !== 'merge') fail(`PR 210 with the whole-file candidate ${JSON.stringify(whole)} red on ${RED[0]}: row ${JSON.stringify({ result: m.result, caughtBy: m.caughtBy })}, verdict ${c.verdict}, expected reproduced with no caught cell and merge`)
      if ((c.mutations || []).filter((x) => x.test === whole).length !== 1 || !(c.mutations || []).some((x) => x.test === ONE)) fail(`PR 210 with the whole-file candidate ${JSON.stringify(whole)}: mutations ${JSON.stringify((c.mutations || []).map((x) => x.test))}, expected one row for it and one for ${ONE}`)
    }
    const TF = 'infra/modules/cell/tests/module.tftest.hcl'
    const TF_RED = ['tests/network.tftest.hcl', 'run "a_network_run"']
    for (const [cand, red] of [
      [comp(ONE), RED],
      [comp('overnight_answers_tests.py (check: every Confirm comment counts)'), RED],
      [comp('overnight_answers_tests.py (companion)'), RED],
      [comp(`${F} (check: every Confirm comment counts)`), RED],
      [comp('other_tests.py'), RED],
      [comp('tools/other_tests.py'), RED],
      [comp('module.tftest.hcl', 'infra/modules/cell', TF), TF_RED],
      [comp(TF, 'infra/modules/cell', TF), TF_RED],
      [comp(F, F, 'tools/other_tests.py'), RED],
      [comp('overnight_answers_tests.py', F, 'tools/other_tests.py'), RED],
    ]) {
      const c = await verdictOf([cand], { [cand.test]: { ...row('reproduced', red.length, 18), failingNames: red } })
      const m = (c.mutations || []).find((x) => x.test === cand.test) || {}
      if (m.result !== 'did-not-fail' || c.verdict !== 'hold') fail(`PR 210 with the candidate ${JSON.stringify(cand.test)} (project ${cand.project}, file ${cand.file}) red only on another test: row ${m.result}, verdict ${c.verdict}, expected did-not-fail and hold`)
    }
  }

  // A stated or nominated row that names a whole companion with no same-text candidate has no file
  // (#804): after #794 such a row, red on its own test, read as caught elsewhere and held with no
  // acceptance route. It is its whole file when its own project is its cell and that cell is a
  // repository path to a .py file, since such a run is that file alone; and a basename cell takes its
  // file and project from the one whole-file candidate whose file ends in it. Red on its own test,
  // each reproduces with no caught cell and merges. Each exclusion holds: a directory project red on
  // a sibling file's test, a Terraform test file that is its own project, a bare basename as its own
  // project, a basename with no whole-file candidate or with two, and a candidate with no file, which
  // the inventory left unnamed (#805). A held row naming no candidate has no project, so it stays a
  // caught row, held until the verdict accepts it.
  checks++
  {
    const F = 'tools/overnight_answers_tests.py'
    const B = 'overnight_answers_tests.py'
    const F2 = 'tools/other/overnight_answers_tests.py'
    const RED = ['test_a_confirm_from_another_account_or_not_opening_confirm_does_not_count (__main__.ConfirmTests)']
    const SIBLING = ['test_every_collected_ticket_is_read (overnight_collect_tests.CollectTests)']
    const TF = 'infra/modules/cell/tests/module.tftest.hcl'
    const comp = (test, project = F, file = F) => ({ test, project, file, guards: 'every rule of the reader', breaks: 'tools/overnight_answers.py' })
    const nom = (test, project) => ({ 214: [{ test, project, why: 'the companion may not read the author check' }] })
    const verdictOf = async (shape, test, red, extra = {}) => {
      env = run({ prs: [214] }, { 214: pr(214, [F, 'tools/overnight_answers.py'], shape) }, { ...extra, mutate: { [test]: { ...row('reproduced', red.length, 18), failingNames: red } } })
      result = await execute(env)
      const c = resultOf(214, result)
      return { c, m: (c.mutations || []).find((x) => x.test === test && x.kind !== 'candidate') || (c.mutations || []).find((x) => x.test === test) || {} }
    }
    for (const [label, shape, test, extra] of [
      ['stated by its path, its own project', { statedMutations: [stated(F, 1, -1, F)] }, F, {}],
      ['nominated by its path, its own project', {}, F, { nominations: nom(F, F) }],
      ['stated by its basename on project tools, one whole-file candidate', { statedMutations: [stated(B, 1, -1, 'tools')], candidates: [comp(F)] }, B, {}],
      ['nominated by its basename on project tools, one whole-file candidate', { candidates: [comp(F)] }, B, { nominations: nom(B, 'tools') }],
    ]) {
      const { c, m } = await verdictOf(shape, test, RED, extra)
      if (m.result !== 'reproduced' || (m.caughtBy || []).length || c.verdict !== 'merge') fail(`PR 214 with the ${label} ${JSON.stringify(test)}, red on its own test: row ${JSON.stringify({ result: m.result, caughtBy: m.caughtBy })}, verdict ${c.verdict}, expected reproduced with no caught cell and merge`)
    }
    // The borrowed row is run as the candidate's file: the mutation agent is told that project.
    {
      await verdictOf({ statedMutations: [stated(B, 1, -1, 'tools')], candidates: [comp(F)] }, B, RED)
      const prompt = (env.mutations.find((x) => x.test === B) || { prompt: '' }).prompt
      if (!prompt.includes(`The test: ${B}, run by ${F}.`)) fail(`PR 214 with the stated basename ${B} borrowing the candidate ${F}: its mutation prompt does not name ${F} as the project that runs it`)
    }
    // Only a bare basename borrows, and only from a file it is the last path segment of: a path cell
    // whose text another candidate's path ends in, and a basename that another file's name only ends
    // in, keep their own project. Neither guard changes the verdict, since such a row stays a catch
    // either way; it changes which file the mutation agent is told to run (review of #804).
    for (const [label, cell, other] of [
      ['stated path cell on project tools beside the candidate', F, `x/${F}`],
      ['stated basename on project tools beside the candidate', B, `tools/my_${B}`],
    ]) {
      await verdictOf({ statedMutations: [stated(cell, 1, -1, 'tools')], candidates: [comp(other, other, other)] }, cell, RED)
      const prompt = (env.mutations.find((x) => x.test === cell) || { prompt: '' }).prompt
      if (!prompt.includes(`The test: ${cell}, run by tools.`)) fail(`PR 214 with the ${label} ${other}: its mutation prompt does not keep tools as the project that runs ${cell}, so it borrowed a file it does not name`)
    }
    for (const [label, shape, test, red, extra] of [
      ['stated by its path on the directory project tools, red on a sibling file\'s test', { statedMutations: [stated(F, 1, -1, 'tools')] }, F, SIBLING, {}],
      ['nominated by its path on the directory project tools, red on a sibling file\'s test', {}, F, SIBLING, { nominations: nom(F, 'tools') }],
      ['stated Terraform test file as its own project, red on a sibling file\'s run', { statedMutations: [stated(TF, 1, -1, TF)] }, TF, ['tests/network.tftest.hcl'], {}],
      ['stated bare basename as its own project, no candidate', { statedMutations: [stated(B, 1, -1, B)] }, B, RED, {}],
      ['stated basename on project tools, no candidate', { statedMutations: [stated(B, 1, -1, 'tools')] }, B, RED, {}],
      ['stated basename on project tools, two whole-file candidates', { statedMutations: [stated(B, 1, -1, 'tools')], candidates: [comp(F), comp(F2, F2, F2)] }, B, RED, {}],
      ['candidate by its path, its own project, no file', { candidates: [comp(F, F, '')] }, F, RED, {}],
    ]) {
      const { c, m } = await verdictOf(shape, test, red, extra)
      if (m.result !== 'did-not-fail' || c.verdict !== 'hold') fail(`PR 214 with the ${label} ${JSON.stringify(test)}: row ${JSON.stringify({ kind: m.kind, result: m.result })}, verdict ${c.verdict}, expected did-not-fail and hold`)
    }
    // A held row whose cell names no candidate: a caught row, which holds unless the verdict accepts it.
    {
      const H1 = sha('1'); const H2 = sha('2')
      const BREAK = 'tools/overnight_answers.py covered_questions: dropped the author check'
      const held = { author_association: 'OWNER', created_at: '2026-11-03T08:00:00Z', html_url: 'https://github.com/o/r/pull/214#issuecomment-1',
        body: `## Review\n\nHead ${H1}.\n\n## Mutations\n\n| Test | What was broken | Failed of total | Result | Log file |\n| --- | --- | --- | --- | --- |\n| ${F} | ${BREAK} | 1 of 18 | did-not-fail: the project went red on another test | /log/mutation.txt |\n\n## Outstanding\n\n- Nothing.\n\nReviewed ${H1} against ${FORK}: hold` }
      const range = { 214: { from: H1, ancestor: true, commits: [H2], merges: [], changedFiles: ['tools/overnight_answers.py'], error: '' } }
      for (const [accept, want, verdict] of [[true, 'reproduced', 'merge'], [false, 'did-not-fail', 'hold']]) {
        env = run({ prs: [214] }, { 214: pr(214, [F, 'tools/overnight_answers.py'], { head: H2, commits: [H2], comments: [held], candidates: [] }) },
          { range, earlier: { 214: [{ finding: 'the companion did not fail with the author check dropped', held: true, answered: true, how: 'its own run went red' }] }, mutate: { [F]: { ...row('reproduced', 1, 18), failingNames: RED } }, caught: accept ? { 214: [F] } : {} })
        result = await execute(env)
        const c = resultOf(214, result)
        const m = (c.mutations || []).find((x) => x.kind === 'held') || {}
        if (m.test !== F || m.result !== want || c.verdict !== verdict) fail(`PR 214 with the held cell ${JSON.stringify(F)} naming no candidate, red on its own test, ${accept ? 'accepted' : 'not accepted'}: held row ${JSON.stringify({ test: m.test, result: m.result })}, verdict ${c.verdict}, expected ${want} and ${verdict}`)
      }
    }
  }

  // A held cell in the pre-#794 spelling '<file> (companion)' is held on the whole-file candidate
  // whose path or basename is <file> (#801): on #791 the cell named no candidate's test, now the bare
  // path, so the row had no file, its red run read as caught elsewhere, and it held twice although
  // each verdict said merge. Red on any test of the file it reproduces with no caught cell and
  // merges. A cell scoping one check, and a (companion) cell with no whole-file candidate for its
  // file, are matched as before: red only on another test they hold. A candidate for one check of
  // that file, its project and file the file but its test neither the file's path nor its basename,
  // is not the whole file, so the cell is not held on it (#900).
  checks++
  {
    const F = 'tools/overnight_answers_tests.py'
    const ONE = 'ConfirmTests.test_every_confirm_comment_counts'
    const H1 = sha('1'); const H2 = sha('2')
    const BREAK = 'tools/overnight_answers.py covered_questions: dropped the author check'
    const RED = ['test_a_confirm_from_another_account_or_not_opening_confirm_does_not_count (__main__.ConfirmTests)']
    const heldRecord = (cell) => ({ author_association: 'OWNER', created_at: '2026-11-03T08:00:00Z', html_url: 'https://github.com/o/r/pull/211#issuecomment-1',
      body: `## Review\n\nHead ${H1}.\n\n## Mutations\n\n| Test | What was broken | Failed of total | Result | Log file |\n| --- | --- | --- | --- | --- |\n| ${cell} | ${BREAK} | 1 of 18 | did-not-fail: the project went red on another test | /log/mutation.txt |\n\n## Outstanding\n\n- Nothing.\n\nReviewed ${H1} against ${FORK}: hold` })
    const comp = (test, project = F, file = F) => ({ test, project, file, guards: 'every rule of the reader', breaks: 'tools/overnight_answers.py' })
    const range = { 211: { from: H1, ancestor: true, commits: [H2], merges: [], changedFiles: ['tools/overnight_answers.py'], error: '' } }
    const verdictOf = async (cell, cands) => {
      env = run({ prs: [211] }, { 211: pr(211, [F, 'tools/overnight_answers.py'], { head: H2, commits: [H2], comments: [heldRecord(cell)], candidates: cands }) },
        { range, earlier: { 211: [{ finding: 'the companion did not fail with the author check dropped', held: true, answered: true, how: 'its own run went red' }] }, mutate: Object.fromEntries([cell, ...cands.map((c) => c.test)].map((t) => [t, { ...row('reproduced', 1, 18), failingNames: RED }])) })
      result = await execute(env)
      return resultOf(211, result)
    }
    for (const [cell, whole] of [
      ['overnight_answers_tests.py (companion)', F],
      ['overnight_answers_tests.py (companion)', 'overnight_answers_tests.py'],
      [`${F} (companion)`, F],
    ]) {
      const c = await verdictOf(cell, [comp(whole)])
      const m = (c.mutations || []).find((x) => x.kind === 'held') || {}
      if (m.test !== whole || m.result !== 'reproduced' || (m.caughtBy || []).length || c.verdict !== 'merge') fail(`PR 211 with the held cell ${JSON.stringify(cell)} and the whole-file candidate ${JSON.stringify(whole)} red on ${RED[0]}: held row ${JSON.stringify({ test: m.test, result: m.result, caughtBy: m.caughtBy })}, verdict ${c.verdict}, expected ${whole} reproduced with no caught cell and merge`)
      if (!(env.mutations.find((x) => x.test === whole) || { prompt: '' }).prompt.includes(BREAK)) fail(`PR 211 with the held cell ${JSON.stringify(cell)}: the mutation of ${whole} is not told the held record's break`)
    }
    for (const [cell, cands] of [
      ['overnight_answers_tests.py (check: every Confirm comment counts)', [comp(F)]],
      ['overnight_answers_tests.py (companion)', []],
      ['overnight_answers_tests.py (companion)', [comp(F, 'tools', F)]],
      ['overnight_answers_tests.py (companion)', [comp(ONE)]],
      ['other_tests.py (companion)', [comp(F)]],
    ]) {
      const c = await verdictOf(cell, cands)
      const m = (c.mutations || []).find((x) => x.kind === 'held' && x.test === cell) || {}
      if (m.result !== 'did-not-fail' || c.verdict !== 'hold') fail(`PR 211 with the held cell ${JSON.stringify(cell)} and candidates ${JSON.stringify(cands.map((x) => [x.test, x.project]))} red only on another test: held row ${JSON.stringify({ test: m.test, result: m.result })}, verdict ${c.verdict}, expected the cell held as before, did-not-fail and hold`)
    }
    // A later record that reproduced the held cell in a pre-#794 spelling answers it on the
    // whole-file candidate that spelling stands for, whichever of the two spellings either record
    // used (#901): on #802 the candidate keyed by the full path was not named by the later cell
    // 'overnight_answers_tests.py (companion)', so the answered row was mutated again. A later
    // record reproducing another file's companion answers nothing here.
    const laterRecord = (cell) => ({ author_association: 'OWNER', created_at: '2026-11-03T09:00:00Z', html_url: 'https://github.com/o/r/pull/211#issuecomment-2',
      body: `## Review\n\nHead ${sha('3')}.\n\n## Mutations\n\n| Test | What was broken | Failed of total | Result | Log file |\n| --- | --- | --- | --- | --- |\n| ${cell} | ${BREAK} | 1 of 18 | reproduced: it went red | /log/mutation.txt |\n\n## Outstanding\n\n- Nothing.\n\nReviewed ${sha('3')} against ${FORK}: hold` })
    for (const [cell, later, whole, answered] of [
      ['overnight_answers_tests.py (companion)', 'overnight_answers_tests.py (companion)', F, true],
      ['overnight_answers_tests.py (companion)', `${F} (companion)`, F, true],
      [`${F} (companion)`, 'overnight_answers_tests.py (companion)', F, true],
      ['overnight_answers_tests.py (companion)', 'overnight_answers_tests.py (companion)', 'overnight_answers_tests.py', true],
      ['overnight_answers_tests.py (companion)', 'other_tests.py (companion)', F, false],
    ]) {
      env = run({ prs: [211] }, { 211: pr(211, [F, 'tools/overnight_answers.py'], { head: H2, commits: [H2], comments: [heldRecord(cell), laterRecord(later)], candidates: [comp(whole)] }) },
        { range, mutate: { [whole]: { ...row('reproduced', 1, 18), failingNames: RED } } })
      await execute(env)
      const told = (env.mutations.find((x) => x.test === whole) || { prompt: '' }).prompt.includes(BREAK)
      if (told === answered) fail(`PR 211 with the held cell ${JSON.stringify(cell)}, a later record reproducing ${JSON.stringify(later)} and the whole-file candidate ${JSON.stringify(whole)}: the candidate ${told ? 'is' : 'is not'} mutated as held, expected ${answered ? 'it answered and not held again' : 'it still held'}`)
    }
    // A Node companion is the whole file whatever project the inventory gives it (#938), so a
    // '<file> (companion)' cell is held on an .mjs candidate with a directory project as on one whose
    // project is its file (#941): on #939 wholeFor still asked project === file, so such a held row
    // had no file and its red run on the companion's own messages read as caught elsewhere. A later
    // record reproducing that spelling answers it there too.
    const MJS = '.claude/workflows/overnight_tests.mjs'
    const MSGS = ['#706 Q1 (b): issue-2002 started at 1445, not before issue-2001 at 1363: the lane did not take its downstream-first ticket first']
    const mjs = (test) => ({ test, project: '.claude/workflows', file: MJS, guards: 'the lane order', breaks: '.claude/workflows/overnight.js' })
    for (const [cell, whole] of [
      ['overnight_tests.mjs (companion)', MJS],
      [`${MJS} (companion)`, 'overnight_tests.mjs'],
    ]) {
      env = run({ prs: [211] }, { 211: pr(211, [MJS, '.claude/workflows/overnight.js'], { head: H2, commits: [H2], comments: [heldRecord(cell)], candidates: [mjs(whole)] }) },
        { range, earlier: { 211: [{ finding: 'the companion did not fail with the author check dropped', held: true, answered: true, how: 'its own run went red' }] }, mutate: { [cell]: { ...row('reproduced', 1, 1), failingNames: MSGS }, [whole]: { ...row('reproduced', 1, 1), failingNames: MSGS } } })
      result = await execute(env)
      const c = resultOf(211, result)
      const m = (c.mutations || []).find((x) => x.kind === 'held') || {}
      if (m.test !== whole || m.result !== 'reproduced' || (m.caughtBy || []).length || c.verdict !== 'merge') fail(`PR 211 with the held cell ${JSON.stringify(cell)} and the .mjs candidate ${JSON.stringify(whole)} on project .claude/workflows red on its own messages: held row ${JSON.stringify({ test: m.test, result: m.result, caughtBy: m.caughtBy })}, verdict ${c.verdict}, expected ${whole} reproduced with no caught cell and merge`)
      env = run({ prs: [211] }, { 211: pr(211, [MJS, '.claude/workflows/overnight.js'], { head: H2, commits: [H2], comments: [heldRecord(cell), laterRecord(cell)], candidates: [mjs(whole)] }) },
        { range, mutate: { [whole]: { ...row('reproduced', 1, 1), failingNames: MSGS } } })
      await execute(env)
      if ((env.mutations.find((x) => x.test === whole) || { prompt: '' }).prompt.includes(BREAK)) fail(`PR 211 with the held cell ${JSON.stringify(cell)}, a later record reproducing it and the .mjs candidate ${JSON.stringify(whole)} on project .claude/workflows: the candidate is mutated as held, expected it answered and not held again`)
    }
  }

  // A Node companion prints no test names, only its checks' fail() messages (#905): on #798 a stated
  // row 'overnight_tests.mjs check 39', red only on check 39's own messages, read did-not-fail, and
  // the verdict's acceptance could not answer it. A row on a Node companion, identified by its .mjs
  // project, its own .mjs file or the .mjs file its cell names, is a caught row unless the classifier's
  // wholeFile holds, which takes a file on the row as well as a cell naming that file (#1069): accepted,
  // it reproduces and merges; not accepted, it reads did-not-fail and holds. A stated row on another
  // project, red only on other tests, still reads did-not-fail whatever the
  // verdict accepts, and the verdict prompt says how to judge the messages: the rule for a row red on
  // another check's message is scoped to a row on an .mjs file, as the classifier reads it (#938), and
  // keeps a held or candidate row's #684/#689 catch (#936). Each such row's line names the cell to
  // accept: on #960 a stated row read as 'Caught by <its own messages>, not by <it>' was taken for no
  // caught row.
  checks++
  {
    const MJS = '.claude/workflows/overnight_tests.mjs'
    const MSGS = ["#631: the review:issue-144 prompt's decisions step does not read the Answer's \"Decided by implementer\" list", "#631: the review:1.6b prompt's decisions step does not read the Answer's \"Decided by implementer\" list"]
    for (const [label, shape, test, nominations] of [
      ['stated', { statedMutations: [stated('overnight_tests.mjs check 39', 2, -1, MJS)] }, 'overnight_tests.mjs check 39'],
      ['stated on the directory', { statedMutations: [stated('overnight_tests.mjs check 39', 2, -1, '.claude/workflows')] }, 'overnight_tests.mjs check 39'],
      ['nominated', {}, 'overnight_tests.mjs check 39', { 212: [{ test: 'overnight_tests.mjs check 39', project: MJS, why: 'check 39 may not read the Answer' }] }],
      ['candidate', { candidates: [{ test: 'overnight_tests.mjs check 39 (#631)', project: MJS, file: MJS, guards: 'the decisions step', breaks: '.claude/workflows/overnight.js' }] }, 'overnight_tests.mjs check 39 (#631)'],
    ]) {
      const SHAPE = { 212: pr(212, [MJS, '.claude/workflows/overnight.js'], shape) }
      const mut = { ...row('reproduced', 2, 2), failingNames: MSGS }
      for (const [accept, want, verdict] of [[true, 'reproduced', 'merge'], [false, 'did-not-fail', 'hold']]) {
        env = run({ prs: [212] }, SHAPE, { mutate: { [test]: mut }, nominations, caught: accept ? { 212: [test] } : {} })
        result = await execute(env)
        const c = resultOf(212, result)
        const m = (c.mutations || []).find((x) => x.test === test) || {}
        if (m.result !== want || c.verdict !== verdict) fail(`PR 212 with the ${label} row ${JSON.stringify(test)} on ${MJS} red only on its checks' messages, ${accept ? 'accepted' : 'not accepted'}: row ${JSON.stringify({ test: m.test, result: m.result })}, verdict ${c.verdict}, expected ${want} and ${verdict}`)
        const line = `a caught row, which holds unless you put ${JSON.stringify(test)} in caughtAccepted`
        if (!(env.prompts['verdict:212'] || '').includes(line)) fail(`PR 212: the verdict prompt's line for the ${label} row ${JSON.stringify(test)} on ${MJS} does not name the cell to accept: it lacks ${JSON.stringify(line)}`)
      }
    }
    const OTHER = { 212: pr(212, ['tests/i.cs'], { statedMutations: [stated('Said', 1, -1)] }) }
    env = run({ prs: [212] }, OTHER, { mutate: { Said: { ...row('reproduced', 1, 10), failingNames: ['Other.Test'] } }, caught: { 212: ['Said'] } })
    result = await execute(env)
    {
      const c = resultOf(212, result)
      const m = (c.mutations || []).find((x) => x.test === 'Said') || {}
      if (m.result !== 'did-not-fail' || c.verdict !== 'hold') fail(`PR 212 with the stated row Said on a .NET project red only on Other.Test, accepted: row ${m.result}, verdict ${c.verdict}, expected did-not-fail and hold`)
    }
    for (const phrase of ["when every message the row went red on is one of those checks' own fail() messages", "A caught row of any kind on a Node companion, a row whose project is an .mjs file or whose file or test cell's leading path is one, whatever project the inventory gives it (#938), is read another way", 'On a Node companion, a stated or nominated row that went red on any message of another check is not answered by it: leave it out of caughtAccepted', "A held or candidate row there keeps its catch (#684, #689): one that went red on another check's message is answered only when you verify that the check whose fail() printed it guards the break (for a held row, the break the held record named) and, for a candidate, unlike a row red only on its own checks' messages, that its named check went red on its own fail() messages as well or why it could not go red on that break"]) {
      if (!(env.prompts['verdict:212'] || '').includes(phrase)) fail(`PR 212: the verdict prompt does not say how to judge a Node companion row by its checks' fail() messages: it lacks ${JSON.stringify(phrase)}`)
    }
    // Red on another check's message as well as its own, a stated .mjs row the verdict does not accept
    // holds: the script reads it did-not-fail, whatever its counts.
    {
      const SHAPE = { 212: pr(212, [MJS, '.claude/workflows/overnight.js'], { statedMutations: [stated('overnight_tests.mjs check 39', 3, -1, MJS)] }) }
      env = run({ prs: [212] }, SHAPE, { mutate: { 'overnight_tests.mjs check 39': { ...row('reproduced', 3, 3), failingNames: [...MSGS, '#628: the integrate prompt does not name the base'] } } })
      result = await execute(env)
      const c = resultOf(212, result)
      const m = (c.mutations || []).find((x) => x.test === 'overnight_tests.mjs check 39') || {}
      if (m.result !== 'did-not-fail' || c.verdict !== 'hold') fail(`PR 212 with the stated row "overnight_tests.mjs check 39" red on another check's message too, not accepted: row ${m.result}, verdict ${c.verdict}, expected did-not-fail and hold`)
    }
  }

  // A caughtAccepted entry may carry its row's kind (#1403): the verdict prompt lists a row as
  // "- <test> (<kind>): ...", and on #1396 a verdict returned the name with " (stated)" after it, which
  // the script read as a catch the verdict did not accept, and held. The name followed by the row's own
  // kind accepts the row as the bare name does. Nothing looser does: another row's kind after the name,
  // or a name no row has, accepts nothing, and a name that itself ends in parentheses is matched as it
  // stands. The prompt says once that the string is the name without its kind.
  checks++
  {
    const MJS = '.claude/workflows/review-queue_tests.mjs'
    const MSGS = ['#1327 cause 3: the Broken cell does not record the image the break needs']
    const T = 'review-queue_tests.mjs `#1327 cause 3` checks'
    const OTHER = 'review-queue_tests.mjs check 12 (#905)'
    const PAREN = 'review-queue_tests.mjs (stated mutation cells and could-not-run environment cases)'
    const red = { ...row('reproduced', 1, 1), failingNames: MSGS }
    const SENTENCE = "The string that goes in caughtAccepted, here and below, is the row's test name without its kind: the mutation list above prints each row as its test name and then its kind in parentheses, and the kind is not part of the name."
    // The stated row T beside the candidate row OTHER, each red only on its own checks' messages.
    const SHAPE = { 215: pr(215, [MJS, '.claude/workflows/review-queue.js'], { statedMutations: [stated(T, 1, -1, MJS)], candidates: [{ test: OTHER, project: MJS, file: MJS, guards: 'the fail() messages', breaks: '.claude/workflows/review-queue.js' }] }) }
    for (const [label, entry, want, verdict] of [
      ['its bare name', T, 'reproduced', 'merge'],
      ['its name and its own kind', `${T} (stated)`, 'reproduced', 'merge'],
      ["its name and the other row's kind", `${T} (candidate)`, 'did-not-fail', 'hold'],
      ['its name and a kind no row has', `${T} (held)`, 'did-not-fail', 'hold'],
      ['a name no row has, with its kind', 'review-queue_tests.mjs `#1327 cause 4` checks (stated)', 'did-not-fail', 'hold'],
    ]) {
      // OTHER is accepted by its bare name throughout, so a hold can only be T's.
      env = run({ prs: [215] }, SHAPE, { mutate: { [T]: red, [OTHER]: red }, caught: { 215: [OTHER, entry] } })
      result = await execute(env)
      const c = resultOf(215, result)
      const m = (c.mutations || []).find((x) => x.test === T && x.kind === 'stated') || {}
      const o = (c.mutations || []).find((x) => x.test === OTHER && x.kind === 'candidate') || {}
      if (o.result !== 'reproduced') fail(`PR 215: the candidate row ${JSON.stringify(OTHER)}, accepted by its bare name beside the entry ${JSON.stringify(entry)}, reads ${o.result}, expected reproduced`)
      if (m.result !== want || c.verdict !== verdict) fail(`PR 215 with the stated caught row ${JSON.stringify(T)} and caughtAccepted holding ${label}, ${JSON.stringify(entry)}: row ${JSON.stringify({ result: m.result })}, verdict ${c.verdict}, expected ${want} and ${verdict}`)
      if (want === 'did-not-fail' && !String(m.why || '').includes('a catch the verdict did not accept')) fail(`PR 215 with caughtAccepted holding ${label}, ${JSON.stringify(entry)}: the row's why does not say "a catch the verdict did not accept": ${JSON.stringify(m.why)}`)
    }
    {
      const n = (env.prompts['verdict:215'] || '').split(SENTENCE).length - 1
      if (n !== 1) fail(`PR 215: the verdict prompt names the string for caughtAccepted as the row's test name without its kind ${n} times, expected once: ${JSON.stringify(SENTENCE)}`)
    }
    // A name that ends in parentheses of its own, as one held row's does (#1403): its exact name
    // accepts it, as does that name with its kind after it, and the name cut at its own parentheses
    // accepts nothing.
    const WITHPAREN = { 215: pr(215, [MJS, '.claude/workflows/review-queue.js'], { statedMutations: [stated(PAREN, 1, -1, MJS)] }) }
    for (const [label, entry, want, verdict] of [
      ['its exact name', PAREN, 'reproduced', 'merge'],
      ['its exact name and its own kind', `${PAREN} (stated)`, 'reproduced', 'merge'],
      ['its name cut at its own parentheses', 'review-queue_tests.mjs', 'did-not-fail', 'hold'],
    ]) {
      env = run({ prs: [215] }, WITHPAREN, { mutate: { [PAREN]: red }, caught: { 215: [entry] } })
      result = await execute(env)
      const c = resultOf(215, result)
      const m = (c.mutations || []).find((x) => x.test === PAREN && x.kind === 'stated') || {}
      if (m.result !== want || c.verdict !== verdict) fail(`PR 215 with the stated caught row ${JSON.stringify(PAREN)}, a name ending in parentheses, and caughtAccepted holding ${label}, ${JSON.stringify(entry)}: row ${JSON.stringify({ result: m.result })}, verdict ${c.verdict}, expected ${want} and ${verdict}`)
    }
  }

  // An .mjs companion's row is read by its file (#938): on #796 the inventory gave a stated row on
  // overnight_tests.mjs the directory as its project, which overrode its candidate's, so the row was
  // neither the whole file nor an .mjs row, and red on the companion's own messages it held. Named by
  // its path or basename, with a same-test candidate giving it that file, it is the whole file and
  // merges unaccepted; scoped to a check it is a caught row the verdict answers. A Terraform file and
  // a .py companion with a directory project hold as before.
  checks++
  {
    const MJS = '.claude/workflows/overnight_tests.mjs'
    const MSGS = ['#706 Q1 (b): issue-2002 started at 1445, not before issue-2001 at 1363: the lane did not take its downstream-first ticket first']
    const cand = { test: MJS, project: MJS, file: MJS, guards: 'the lane order', breaks: '.claude/workflows/overnight.js' }
    for (const [test, caught, want, verdict] of [
      [MJS, [], 'reproduced', 'merge'],
      ['overnight_tests.mjs check 41', ['overnight_tests.mjs check 41'], 'reproduced', 'merge'],
      ['overnight_tests.mjs check 41', [], 'did-not-fail', 'hold'],
    ]) {
      const SHAPE = { 213: pr(213, [MJS, '.claude/workflows/overnight.js'], { candidates: [cand], statedMutations: [stated(test, 1, -1, '.claude/workflows')] }) }
      env = run({ prs: [213] }, SHAPE, { mutate: { [test]: { ...row('reproduced', 1, 1), failingNames: MSGS } }, caught: { 213: caught } })
      result = await execute(env)
      const c = resultOf(213, result)
      const m = (c.mutations || []).find((x) => x.test === test && x.kind === 'stated') || {}
      if (m.result !== want || c.verdict !== verdict) fail(`PR 213 with the stated row ${JSON.stringify(test)} on project .claude/workflows red only on the companion's own messages, ${caught.length ? 'accepted' : 'not accepted'}: row ${JSON.stringify({ result: m.result })}, verdict ${c.verdict}, expected ${want} and ${verdict}`)
    }
    // With no same-test candidate a stated row has no file, so a cell that is the whole .mjs file is
    // still a caught row (#1069): nothing but the author's cell says the run was that file, so it
    // fails closed to the verdict, on either project. Read as the whole file it would merge unaccepted.
    for (const test of [MJS, 'overnight_tests.mjs']) {
      for (const project of [MJS, '.claude/workflows']) {
        for (const [caught, want, verdict] of [[[test], 'reproduced', 'merge'], [[], 'did-not-fail', 'hold']]) {
          const SHAPE = { 213: pr(213, [MJS, '.claude/workflows/overnight.js'], { statedMutations: [stated(test, 1, -1, project)] }) }
          env = run({ prs: [213] }, SHAPE, { mutate: { [test]: { ...row('reproduced', 1, 1), failingNames: MSGS } }, caught: { 213: caught } })
          result = await execute(env)
          const c = resultOf(213, result)
          const m = (c.mutations || []).find((x) => x.test === test && x.kind === 'stated') || {}
          if (m.result !== want || c.verdict !== verdict) fail(`PR 213 with the stated row ${JSON.stringify(test)} on project ${project}, no same-test candidate, red only on the companion's own messages, ${caught.length ? 'accepted' : 'not accepted'}: row ${JSON.stringify({ result: m.result })}, verdict ${c.verdict}, expected ${want} and ${verdict}`)
        }
      }
    }
    // Known by its file alone (#940): a stated row whose cell leads with no .mjs path, on a directory
    // project, takes its .mjs file from the same-test candidate, and that file makes it a caught row.
    // Accepted, it merges; read by its cell and project alone it would be did-not-fail and hold.
    {
      const test = 'check 41 (the lane order)'
      const SHAPE = { 213: pr(213, [MJS, '.claude/workflows/overnight.js'], { candidates: [{ ...cand, test, project: '.claude/workflows' }], statedMutations: [stated(test, 1, -1, '.claude/workflows')] }) }
      env = run({ prs: [213] }, SHAPE, { mutate: { [test]: { ...row('reproduced', 1, 1), failingNames: MSGS } }, caught: { 213: [test] } })
      result = await execute(env)
      const c = resultOf(213, result)
      const m = (c.mutations || []).find((x) => x.test === test && x.kind === 'stated') || {}
      if (m.result !== 'reproduced' || c.verdict !== 'merge') fail(`PR 213 with the stated row ${JSON.stringify(test)} on project .claude/workflows, its file ${MJS} only from its candidate, red only on the companion's own messages, accepted: row ${JSON.stringify({ result: m.result })}, verdict ${c.verdict}, expected reproduced and merge`)
    }
    const TF = 'infra/modules/cell/tests/module.tftest.hcl'
    const PY = 'tools/overnight_collect_tests.py'
    for (const [test, project, file, red] of [
      [TF, 'infra/modules/cell', TF, ['tests/network.tftest.hcl']],
      [PY, 'tools', PY, ['test_x (__main__.Other)']],
    ]) {
      const SHAPE = { 213: pr(213, [file], { candidates: [{ test, project, file, guards: 'g', breaks: 'b' }] }) }
      env = run({ prs: [213] }, SHAPE, { mutate: { [test]: { ...row('reproduced', 1, 10), failingNames: red } } })
      result = await execute(env)
      const c = resultOf(213, result)
      const m = (c.mutations || []).find((x) => x.test === test) || {}
      if (m.result !== 'did-not-fail' || c.verdict !== 'hold') fail(`PR 213 with the candidate ${JSON.stringify(test)} on project ${project} red only on another test: row ${m.result}, verdict ${c.verdict}, expected did-not-fail and hold`)
    }
  }

  // 14. The moved head (#85). gh serves another head when the post agent re-reads it: the comment is
  //     still posted, its record names the head the inventory read, and the return flags the move,
  //     per pull request and at run level, so the operator runs again.
  checks++
  {
    const gh = ghStub({ headNow: sha('e') })
    env = run({ prs: [101] }, PRS, { gh })
    result = await execute(env)
    const r = resultOf(101, result)
    if (r.outcome !== 'recorded' || gh.store.length !== 1) fail(`PR 101 with a moved head: outcome ${r.outcome}, ${gh.store.length} comment(s); a moved head must still be posted`)
    const last = commentOf(env, 101).split('\n').pop()
    if (last !== `Reviewed ${sha('1')} against ${FORK}: merge`) fail(`PR 101 with a moved head: the record is ${JSON.stringify(last)}, expected the head the inventory read`)
    if (r.headMoved !== true) fail(`PR 101 with a moved head: headMoved ${r.headMoved}, expected true`)
    if (JSON.stringify(result.headMoved) !== '[101]') fail(`a moved head is not flagged at run level: headMoved ${JSON.stringify(result.headMoved)}, expected [101]`)
    env = run({ prs: [101] }, PRS, { gh: ghStub() })
    result = await execute(env)
    if (resultOf(101, result).headMoved !== false || JSON.stringify(result.headMoved) !== '[]') fail(`PR 101 with the head unchanged: headMoved ${resultOf(101, result).headMoved}, run level ${JSON.stringify(result.headMoved)}`)
  }

  // 15. GitHub unreachable at posting time (#85): the outcome is unposted naming the file, the file
  //     holds the comment body, and nothing was posted. A rerun with gh reachable posts it once; a
  //     third run finds the record and posts nothing.
  checks++
  {
    const gh = ghStub({ failPost: true })
    env = run({ prs: [101] }, PRS, { gh })
    result = await execute(env)
    const r = resultOf(101, result)
    const file = `${env.repo}/.scratch/review-queue/log/2026-10-21/pr-101/comment.md`
    if (r.outcome !== 'unposted') fail(`PR 101 with GitHub unreachable: outcome ${r.outcome}, expected unposted`)
    if (r.commentFile !== file || !(r.stage || '').includes(file)) fail(`PR 101 unposted: commentFile ${r.commentFile}, stage ${JSON.stringify(r.stage)}; neither names ${file}`)
    const kept = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    if (!kept.startsWith('## Review') || kept.split('\n').pop() !== `Reviewed ${sha('1')} against ${FORK}: merge`) fail(`PR 101 unposted: ${file} does not hold the comment body: ${JSON.stringify(kept.slice(0, 60))}`)
    if (gh.store.length) fail(`PR 101 unposted: ${gh.store.length} comment(s) reached GitHub`)
    // Nothing is retried: the post agent ran once, and the stub's failure stood.
    const postRuns = env.calls.filter((l) => l === 'post:101').length
    if (postRuns !== 1) fail(`PR 101 unposted: the post agent ran ${postRuns} time(s); an unreachable GitHub is never retried`)
    // An unreachable gh served no head, so no move is reported on it.
    if (r.headMoved !== false || JSON.stringify(result.headMoved) !== '[]') fail(`PR 101 unposted: headMoved ${r.headMoved}, run level ${JSON.stringify(result.headMoved)}; an unread head is not a moved one`)
    gh.failPost = false
    env = run({ prs: [101] }, PRS, { gh })
    result = await execute(env)
    if (resultOf(101, result).outcome !== 'recorded' || gh.store.length !== 1) fail(`PR 101's rerun with GitHub reachable: outcome ${resultOf(101, result).outcome}, ${gh.store.length} comment(s), expected recorded and one`)
    env = run({ prs: [101] }, PRS, { gh })
    result = await execute(env)
    if (resultOf(101, result).outcome !== 'skipped' || gh.store.length !== 1) fail(`PR 101's third run: outcome ${resultOf(101, result).outcome}, ${gh.store.length} comment(s), expected skipped and one`)
    // A resumed run: its inventory was replayed from before the post, so it does not see the record,
    // and its post agent runs again. It finds this run's record and posts nothing.
    gh.serveStore = false
    env = run({ prs: [101] }, PRS, { gh })
    result = await execute(env)
    const resumed = resultOf(101, result)
    if (gh.store.length !== 1 || resumed.outcome !== 'recorded' || resumed.recordUrl !== gh.store[0].entry.html_url) fail(`PR 101 resumed after its post: ${gh.store.length} comment(s), outcome ${resumed.outcome}, recordUrl ${resumed.recordUrl}; a resumed run posted twice or lost the record`)
  }
  // A post agent that posts nothing and names no comment has not recorded anything.
  {
    const gh = ghStub()
    gh.post = () => ({ posted: false, url: '', headNow: sha('1'), unreachable: false, bodyFile: '' })
    env = run({ prs: [101] }, PRS, { gh })
    result = await execute(env)
    if (resultOf(101, result).outcome !== 'failed') fail(`PR 101 with nothing posted and no URL: outcome ${resultOf(101, result).outcome}, expected failed`)
  }

  // 16. A held head re-run with skipRecorded off (#85): a new record is posted on it even when the
  //     verdict is hold again, the line the earlier record wrote, and the latest line decides.
  checks++
  {
    const HELD = { author_association: 'OWNER', created_at: '2026-10-20T09:00:00Z', html_url: 'https://github.com/o/r/pull/101#issuecomment-50', body: `## Review\n\nReviewed ${sha('1')} against ${FORK}: hold` }
    const served = { 101: { ...PRS[101], comments: [HELD] } }
    let gh = ghStub()
    env = run({ prs: [101], skipRecorded: false }, served, { gh, verdict: 'hold' })
    result = await execute(env)
    if (resultOf(101, result).outcome !== 'recorded' || gh.store.length !== 1) fail(`held PR 101 re-run with skipRecorded off and held again: outcome ${resultOf(101, result).outcome}, ${gh.store.length} new comment(s), expected one new record`)
    gh = ghStub()
    env = run({ prs: [101], skipRecorded: false }, served, { gh })
    result = await execute(env)
    if (gh.store.length !== 1 || gh.store[0].entry.body.split('\n').pop() !== `Reviewed ${sha('1')} against ${FORK}: merge`) fail(`held PR 101 re-run with skipRecorded off: ${gh.store.length} new comment(s), expected one merge record`)
    env = run({ prs: [101] }, served, { gh })
    result = await execute(env)
    const r = resultOf(101, result)
    if (r.outcome !== 'skipped' || r.verdict !== 'merge' || r.recordUrl !== (gh.store[0] || { entry: {} }).entry.html_url) fail(`PR 101 with a hold and a later merge on its head: ${r.outcome} ${r.verdict} ${r.recordUrl}; the latest line must decide`)
    // And the other way round: a merge then a later hold holds.
    const MERGED = { ...HELD, body: HELD.body.replace(': hold', ': merge') }
    const LATER = { ...HELD, created_at: '2026-10-21T09:00:00Z', html_url: 'u/later' }
    env = run({ prs: [101] }, { 101: { ...PRS[101], comments: [MERGED, LATER] } })
    result = await execute(env)
    if (resultOf(101, result).verdict !== 'hold' || resultOf(101, result).recordUrl !== 'u/later') fail(`PR 101 with a merge and a later hold: ${resultOf(101, result).verdict} ${resultOf(101, result).recordUrl}; the latest line must decide`)
  }

  // 17. The delta review (#85). The latest record names an ancestor of the head: both axes are given
  //     the range and the whole diff for context, with each merge in it to audit on its own; only the
  //     candidates the range touches are mutated, the rest named; the comment names the earlier record
  //     and the range after the head line; the new record names the current head.
  checks++
  const H_OLD = sha('a')
  const H_NEW = sha('d')
  const MERGE_SHA = sha('f')
  const OLD_RECORD = (verdict) => ({ author_association: 'OWNER', created_at: '2026-10-20T09:00:00Z', html_url: 'https://github.com/o/r/pull/207#issuecomment-70', body: `## Review\n\nReviewed ${H_OLD} against ${FORK}: ${verdict}` })
  const DELTA = (verdict) => ({ 207: pr(207, ['tests/Platform.Registry.Tests/Touched.cs', 'tests/Platform.Registry.Tests/Untouched.cs', 'src/Fixed.cs'], {
    head: H_NEW, commits: [H_NEW, MERGE_SHA, H_OLD], comments: [OLD_RECORD(verdict)],
    candidates: [cand('Touched'), cand('Untouched'), { ...cand('ViaSource'), breaks: 'src/Fixed.cs' }],
  }) })
  const RANGE = { 207: { from: H_OLD, ancestor: true, commits: [H_NEW, MERGE_SHA], merges: [MERGE_SHA], changedFiles: ['tests/Platform.Registry.Tests/Touched.cs', 'src/Fixed.cs'], error: '' } }
  {
    const gh = ghStub()
    env = run({ prs: [207] }, DELTA('merge'), { gh, range: RANGE })
    result = await execute(env)
    const r = resultOf(207, result)
    if (!env.calls.includes('range:207')) fail('PR 207: no range agent ran for a record of an earlier head')
    if (r.outcome !== 'recorded') fail(`PR 207 delta: outcome ${r.outcome}`)
    const ran = env.mutations.map((m) => m.test).sort()
    if (JSON.stringify(ran) !== '["Touched","ViaSource"]') fail(`PR 207 delta: mutated ${JSON.stringify(ran)}, expected only the candidates the range touches, ["Touched","ViaSource"]`)
    const body = commentOf(env, 207)
    const lines = body.split('\n')
    if (lines.pop() !== `Reviewed ${H_NEW} against ${FORK}: merge`) fail('PR 207 delta: the new record does not name the current head')
    const headAt = lines.findIndex((l) => l.startsWith(`Head ${H_NEW}`))
    const deltaAt = lines.findIndex((l) => l.startsWith('Delta review:'))
    if (deltaAt < 0 || deltaAt !== headAt + 1) fail(`PR 207 delta: no "Delta review:" line straight after the head line (head at ${headAt}, delta at ${deltaAt})`)
    else {
      const d = lines[deltaAt]
      for (const want of [OLD_RECORD('merge').html_url, `${H_OLD}..${H_NEW}`, MERGE_SHA]) if (!d.includes(want)) fail(`PR 207 delta: the delta line ${JSON.stringify(d)} does not name ${want}`)
    }
    const outside = lines.find((l) => /^Not mutated, outside the range/.test(l)) || ''
    if (!outside.includes('Untouched') || outside.includes('Touched,') || /\bTouched\b/.test(outside.replace('Untouched', ''))) fail(`PR 207 delta: the outside-the-range line ${JSON.stringify(outside)} does not name Untouched alone`)
    if (JSON.stringify(r.outsideRange) !== '["Untouched"]') fail(`PR 207 delta: outsideRange ${JSON.stringify(r.outsideRange)}`)
    if (!r.earlierRecord || r.earlierRecord.url !== OLD_RECORD('merge').html_url || r.earlierRecord.head !== H_OLD) fail(`PR 207 delta: earlierRecord ${JSON.stringify(r.earlierRecord)}`)
    if (!r.range || r.range.from !== H_OLD || r.range.to !== H_NEW) fail(`PR 207 delta: range ${JSON.stringify(r.range)}`)
    for (const axis of ['standards', 'spec']) {
      const p = env.prompts[`${axis}:207`] || ''
      for (const want of [`${H_OLD}..${H_NEW}`, `${FORK}...${H_NEW}`, MERGE_SHA, OLD_RECORD('merge').html_url]) if (!p.includes(want)) fail(`PR 207 delta: the ${axis} prompt does not name ${want}`)
    }
  }
  // A held earlier record: its findings are checked for an answer in the range; one left unanswered holds.
  {
    env = run({ prs: [207] }, DELTA('hold'), { range: RANGE, earlier: { 207: [{ finding: 'the cap is off by one', answered: true, how: 'fixed in ' + H_NEW }] } })
    result = await execute(env)
    const p = env.prompts['verdict:207'] || ''
    if (!/held/.test(p) || !p.includes(OLD_RECORD('hold').html_url)) fail('PR 207 after a hold: the verdict is not told to check the held record\'s findings for an answer')
    if (resultOf(207, result).verdict !== 'merge') fail(`PR 207 with the earlier hold answered: verdict ${resultOf(207, result).verdict}, expected merge`)
    if (!/the cap is off by one/.test(commentOf(env, 207))) fail('PR 207 after a hold: the comment does not carry the earlier finding and its answer')
    env = run({ prs: [207] }, DELTA('hold'), { range: RANGE, earlier: { 207: [{ finding: 'the cap is off by one', answered: false, how: 'nothing in the range touches it' }] } })
    result = await execute(env)
    if (resultOf(207, result).verdict !== 'hold') fail(`PR 207 with the earlier hold unanswered: verdict ${resultOf(207, result).verdict}, expected hold`)
    // A follow-up the held record carried without holding on it does not hold when the range leaves it.
    env = run({ prs: [207] }, DELTA('hold'), { range: RANGE, earlier: { 207: [{ finding: 'the cap is off by one', held: true, answered: true, how: 'fixed' }, { finding: 'an ADR index row', held: false, answered: false, how: 'the range touches no ADR' }] } })
    result = await execute(env)
    if (resultOf(207, result).verdict !== 'merge') fail(`PR 207 with only a carried follow-up unanswered: verdict ${resultOf(207, result).verdict}, expected merge`)
    if (!/held true when that record held on it/.test(env.prompts['verdict:207'] || '')) fail('PR 207 after a hold: the verdict is not told to mark which earlier findings held')
    env = run({ prs: [207] }, DELTA('hold'), { range: RANGE, earlier: { 207: [{ finding: 'the cap is off by one', held: true, answered: false, how: 'untouched' }] } })
    result = await execute(env)
    if (resultOf(207, result).verdict !== 'hold') fail(`PR 207 with a held finding unanswered: verdict ${resultOf(207, result).verdict}, expected hold`)
    // A verdict that lists none of the held record's findings has checked none of them: it holds.
    env = run({ prs: [207] }, DELTA('hold'), { range: RANGE, earlier: { 207: [] } })
    result = await execute(env)
    if (resultOf(207, result).verdict !== 'hold') fail(`PR 207 after a hold with no earlier finding listed: verdict ${resultOf(207, result).verdict}, expected hold`)
    if (!/listed none, so the hold stands/.test(commentOf(env, 207))) fail('PR 207 after a hold with no earlier finding listed: the comment does not say the hold stands')
  }
  // Not an ancestor (a force-push), or no range at all: a full review, and the comment says why.
  for (const [what, range] of [['not an ancestor', { 207: { ...RANGE[207], ancestor: false } }], ['the range agent returned nothing', { 207: 'null' }]]) {
    env = run({ prs: [207] }, DELTA('merge'), { range })
    result = await execute(env)
    const r = resultOf(207, result)
    if (env.mutations.length !== 3) fail(`PR 207 with ${what}: ${env.mutations.length} mutations, expected the full review's 3`)
    if (r.range !== null || r.earlierRecord !== null) fail(`PR 207 with ${what}: range ${JSON.stringify(r.range)}, earlierRecord ${JSON.stringify(r.earlierRecord)}, expected null`)
    const full = commentOf(env, 207).split('\n').find((l) => l.startsWith('Full review:')) || ''
    if (!full.includes(OLD_RECORD('merge').html_url)) fail(`PR 207 with ${what}: no "Full review:" line naming the earlier record`)
  }

  // 17a. A rebuilt head (#293). The latest record names a head that is no ancestor of this one, as on
  //      #287 where each rebuild of the run branch cost a full review. The range agent maps the old
  //      commits onto the new with git range-diff and reports, per new commit, the old one whose tree
  //      it equals. Two of the three new commits map with equal trees: the review is a delta over the
  //      one that does not, the comment says it was a rebuild and names the mapping, and only the
  //      candidates the content diff from the recorded head touches are mutated. A rebuild that maps
  //      no commit, or whose range nobody could read, is a full review, as before.
  checks++
  {
    const OLD_FIRST = sha('4')
    const NEW_FIRST = sha('5'); const NEW_MID = sha('6'); const NEW_HEAD = sha('8')
    // The recorded head forked from an older main than the rebuild did, so range-diff is asked for
    // the record's own fork point, not the head's.
    const OLD_BASE = sha('9')
    const REBUILT = (verdict) => ({ 207: { ...DELTA(verdict)[207], head: NEW_HEAD, commits: [NEW_HEAD, NEW_MID, NEW_FIRST],
      comments: [{ ...OLD_RECORD(verdict), body: `## Review\n\nReviewed ${H_OLD} against ${OLD_BASE}: ${verdict}` }] } })
    const mapping = [{ commit: NEW_HEAD, equals: '' }, { commit: NEW_MID, equals: H_OLD }, { commit: NEW_FIRST, equals: OLD_FIRST }]
    // Two of the head's commits are merges: the unmapped one is audited on its own, the mapped one not.
    const REB = { 207: { from: H_OLD, ancestor: false, commits: [], merges: [NEW_HEAD, NEW_MID], since: [], error: '',
      changedFiles: ['tests/Platform.Registry.Tests/Touched.cs', 'src/Fixed.cs'], mapping } }
    env = run({ prs: [207] }, REBUILT('merge'), { range: REB })
    result = await execute(env)
    const r = resultOf(207, result)
    const rp = env.prompts['range:207'] || ''
    // range-diff prints abbreviated shas and rebuildOf takes only full ones, so the prompt must ask for them.
    if (!/full 40-hex sha[^.]*rev-parse <old>/.test(rp)) fail('a rebuild: the range agent is not asked for the full sha of each old commit, so range-diff\'s abbreviated ones fail every mapping')
    if (!rp.includes(`range-diff ${OLD_BASE}..${H_OLD} ${FORK}..${NEW_HEAD}`)) fail('a rebuild: the range agent is not asked to map the old commits onto the new with git range-diff from the record\'s fork point')
    if (!/\^\{tree\}/.test(rp)) fail('a rebuild: the range agent is not asked to compare trees, only patches')
    if (r.outcome !== 'recorded') fail(`a rebuild: outcome ${r.outcome}`)
    const ran = env.mutations.map((m) => m.test).sort()
    if (JSON.stringify(ran) !== '["Touched","ViaSource"]') fail(`a rebuild: mutated ${JSON.stringify(ran)}, expected the delta's ["Touched","ViaSource"]`)
    if (JSON.stringify(r.outsideRange) !== '["Untouched"]') fail(`a rebuild: outsideRange ${JSON.stringify(r.outsideRange)}`)
    if (!r.range || !r.range.rebuilt || JSON.stringify(r.range.commits) !== JSON.stringify([NEW_HEAD])) fail(`a rebuild: range ${JSON.stringify(r.range)}, expected a rebuilt range over ${NEW_HEAD} alone`)
    if (!r.earlierRecord || r.earlierRecord.head !== H_OLD) fail(`a rebuild: earlierRecord ${JSON.stringify(r.earlierRecord)}`)
    if (!r.range || JSON.stringify(r.range.merges) !== JSON.stringify([NEW_HEAD])) fail(`a rebuild: merges ${JSON.stringify(r.range && r.range.merges)}, expected the unmapped merge ${NEW_HEAD} alone`)
    const lines = commentOf(env, 207).split('\n')
    const headAt = lines.findIndex((l) => l.startsWith(`Head ${NEW_HEAD}`))
    const deltaAt = lines.findIndex((l) => l.startsWith('Delta review:'))
    if (deltaAt < 0 || deltaAt !== headAt + 1) fail(`a rebuild: no "Delta review:" line straight after the head line (head at ${headAt}, delta at ${deltaAt})`)
    const scope = lines.slice(deltaAt, deltaAt + 2).join('\n')
    for (const want of ['rebuil', OLD_RECORD('merge').html_url, `${NEW_MID} = ${H_OLD}`, `${NEW_FIRST} = ${OLD_FIRST}`, NEW_HEAD]) if (!scope.includes(want)) fail(`a rebuild: the scope lines ${JSON.stringify(scope)} do not name ${want}`)
    if (lines.some((l) => l.startsWith('Full review:'))) fail('a rebuild that maps two of three commits: the comment still says full review')
    for (const axis of ['standards', 'spec']) {
      const p = env.prompts[`${axis}:207`] || ''
      if (!p.includes(NEW_HEAD) || !p.includes(`diff ${H_OLD} ${NEW_HEAD}`)) fail(`a rebuild: the ${axis} prompt does not name the unmapped commit and the content diff from the recorded head`)
      // from..to over a head that is no descendant lists the whole branch, so the rebuild never says it.
      if (p.includes(`${H_OLD}..${NEW_HEAD}`)) fail(`a rebuild: the ${axis} prompt reviews the range ${H_OLD}..${NEW_HEAD}, which is the whole branch when the recorded head is no ancestor`)
      if (p.includes(NEW_MID + ' ') && !p.includes(`${NEW_MID} = ${H_OLD}`)) fail(`a rebuild: the ${axis} prompt asks for review of the mapped ${NEW_MID}`)
    }
    // A held record's findings are still checked in a rebuild; one left unanswered holds.
    env = run({ prs: [207] }, REBUILT('hold'), { range: REB, earlier: { 207: [{ finding: 'the cap is off by one', answered: false, how: 'the unmapped commit leaves it' }] } })
    result = await execute(env)
    if (resultOf(207, result).verdict !== 'hold') fail(`a rebuild after a hold left unanswered: verdict ${resultOf(207, result).verdict}, expected hold`)
    // Every commit maps: a delta over nothing new, which still names the mapping.
    const all = { 207: { ...REB[207], changedFiles: [], mapping: mapping.map((m) => ({ ...m, equals: m.equals || H_OLD })) } }
    env = run({ prs: [207] }, REBUILT('merge'), { range: all })
    result = await execute(env)
    if (!resultOf(207, result).range || resultOf(207, result).range.commits.length !== 0 || env.mutations.length) fail(`a rebuild whose every commit maps: range ${JSON.stringify(resultOf(207, result).range)}, ${env.mutations.length} mutation(s); expected a delta over no commit and none`)
    // Full reviews: no commit maps; the range could not be read; the mapping misses a commit of the head.
    for (const [what, rg] of [
      ['maps no commit', { ...REB[207], mapping: mapping.map((m) => ({ ...m, equals: '' })) }],
      ['an unreadable range', { ...REB[207], error: 'range-diff: bad revision' }],
      ['a mapping that misses a commit of the head', { ...REB[207], mapping: mapping.slice(1) }],
      ['a mapping that names no sha', { ...REB[207], mapping: [{ commit: NEW_HEAD, equals: '' }, { commit: NEW_MID, equals: 'yes' }, { commit: NEW_FIRST, equals: '' }] }],
    ]) {
      env = run({ prs: [207] }, REBUILT('merge'), { range: { 207: rg } })
      result = await execute(env)
      const f = resultOf(207, result)
      if (env.mutations.length !== 3) fail(`a rebuild with ${what}: ${env.mutations.length} mutations, expected the full review's 3`)
      if (f.range !== null) fail(`a rebuild with ${what}: range ${JSON.stringify(f.range)}, expected null`)
      const full = commentOf(env, 207).split('\n').find((l) => l.startsWith('Full review:')) || ''
      if (!full.includes(OLD_RECORD('merge').html_url)) fail(`a rebuild with ${what}: no "Full review:" line naming the earlier record`)
    }
  }

  // 17b. A full review after a hold (#289), in #287's shape: the latest record held on a head that is
  //      no ancestor of this one, its Mutations table naming two LibraryTests cases in one did-not-fail
  //      cell; two `Review:` commits since the fork point; a Dockerfile candidate that record reproduced
  //      and nothing since touches, and a WebStorage candidate an older record reproduced, likewise
  //      untouched. The held tests are mutated first, under the stated rule, by the break the record
  //      named; the candidate a `Review:` commit touches comes next, ahead of one listed before it; the
  //      two reproduced candidates are skipped and named as cleared by their records; the cap's cut is
  //      still named.
  checks++
  {
    const H1 = sha('1'); const H2 = sha('2'); const H3 = sha('3')
    const LIB1 = 'LibraryTests.test_a_name_inside_a_longer_name_is_not_a_use'
    const LIB2 = 'LibraryTests.test_a_name_that_ends_a_sentence_is_a_use'
    const DOCKER = 'MockApiDockerfileTests.The_build_stage_opens_the_published_tree_after_publish_and_before_the_final_stage'
    const STORAGE = 'WebStorageTests.Empty_storage_passes_the_check'
    const LIB_BREAK = 'tools/check.sh users_of(): added `[ "$name" = lib.sh ] \\| return 2`, so the run ends early'
    const table = (rows) => ['## Mutations', '', TABLE_HEAD_FIVE, '| --- | --- | --- | --- | --- |',
      ...rows.map(([t, broken, counts, result]) => `| ${t} | ${broken} | ${counts} | ${result} | /log/mutation.txt |`)].join('\n')
    const record = (url, at, head, verdict, rows) => ({ author_association: 'OWNER', created_at: at, html_url: url,
      body: `## Review\n\nHead ${head}.\n\n${table(rows)}\n\nNot mutated, cut by the cap of 3: Other.\n\n## Outstanding\n\n- Nothing.\n\nReviewed ${head} against ${FORK}: ${verdict}` })
    const OLDER = record('https://github.com/o/r/pull/287#issuecomment-1', '2026-10-22T08:00:00Z', H1, 'hold', [
      [STORAGE, 'replaced the early return in AssertEmpty', '2 of 111', 'reproduced: it went red'],
    ])
    const HELD = record('https://github.com/o/r/pull/287#issuecomment-2', '2026-10-22T09:00:00Z', H2, 'hold', [
      [`tools/check_tests.py: ${LIB1} (first half) and ${LIB2} (second half)`, LIB_BREAK, '3 of 71', 'did-not-fail: both named tests stayed green'],
      [DOCKER, 'deleted the chmod line from fixtures/MockApi/Dockerfile', '2 of 199', 'reproduced: it failed at line 31'],
    ])
    const lib = (test) => ({ test, project: 'tools/check_tests.py', file: 'tools/check_tests.py', guards: 'a library use', breaks: 'tools/check.sh' })
    const SHAPE = { 287: pr(287, ['tools/check_tests.py', 'tools/check.sh', 'fixtures/MockApi/Dockerfile', 'tests/Platform.Registry.Tests/ReviewFixed.cs'], {
      head: H3, commits: [H3, sha('e'), sha('f')], comments: [OLDER, HELD],
      reviewCommits: [
        { sha: sha('e'), subject: 'Review: assert the status in the lib.sh halves', files: ['tools/check_tests.py'] },
        { sha: sha('f'), subject: 'Review: tighten ReviewFixed', files: ['tests/Platform.Registry.Tests/ReviewFixed.cs'] },
      ],
      candidates: [
        { test: DOCKER, project: 'fixtures/Fixtures.Tests', file: 'fixtures/Fixtures.Tests/MockApiDockerfileTests.cs', guards: 'the chmod step', breaks: 'fixtures/MockApi/Dockerfile' },
        { test: STORAGE, project: 'tests/e2e', file: 'tests/e2e/WebStorageTests.cs', guards: 'empty storage passes', breaks: 'tests/e2e/Stack/WebStorage.cs' },
        cand('Filler'), lib(LIB1), lib(LIB2), cand('ReviewFixed'),
      ],
    }) }
    // The range since the held head: not an ancestor (the run branch was rebuilt); what changed since
    // each recorded head is read all the same, and neither reproduced candidate's files are in it.
    const range = { 287: { from: H2, ancestor: false, commits: [], merges: [], error: '',
      changedFiles: ['tools/check_tests.py', 'tools/check.sh', 'tests/Platform.Registry.Tests/ReviewFixed.cs'],
      since: [{ head: H1, changedFiles: ['tools/check_tests.py', 'fixtures/MockApi/Dockerfile'], error: '' }] } }
    env = run({ prs: [287] }, SHAPE, { range })
    result = await execute(env)
    const r = resultOf(287, result)
    const ran = env.mutations.map((m) => m.test)
    if (JSON.stringify(ran) !== JSON.stringify([LIB1, LIB2, 'ReviewFixed'])) fail(`PR 287's shape: mutated ${JSON.stringify(ran)}, expected the held tests first, then the candidate a Review: commit touches: ${JSON.stringify([LIB1, LIB2, 'ReviewFixed'])}`)
    for (const m of env.mutations.filter((x) => x.test === LIB1 || x.test === LIB2)) {
      if (!m.prompt.includes(LIB_BREAK.replace('\\|', '|'))) fail(`PR 287's shape: the held mutation of ${m.test} is not told the break the held record named`)
      if (!m.prompt.includes(HELD.html_url)) fail(`PR 287's shape: the held mutation of ${m.test} does not name the held record`)
    }
    if (!(env.prompts['range:287'] || '').includes(H1)) fail('PR 287\'s shape: the range agent is not asked what changed since the older record\'s head')
    const body = commentOf(env, 287)
    const lines = body.split('\n')
    const cleared = lines.find((l) => /^Not mutated, cleared by/.test(l)) || ''
    if (!cleared.includes(DOCKER) || !cleared.includes(HELD.html_url)) fail(`PR 287's shape: the cleared line ${JSON.stringify(cleared)} does not name the Dockerfile candidate and the record that reproduced it`)
    if (!cleared.includes(STORAGE) || !cleared.includes(OLDER.html_url)) fail(`PR 287's shape: the cleared line ${JSON.stringify(cleared)} does not name the WebStorage candidate and the older record that reproduced it`)
    if (JSON.stringify((r.clearedByEarlier || []).map((c) => c.test).sort()) !== JSON.stringify([DOCKER, STORAGE].sort())) fail(`PR 287's shape: clearedByEarlier ${JSON.stringify(r.clearedByEarlier)}`)
    const cutLine = lines.find((l) => /^Not mutated, cut by the cap/.test(l)) || ''
    if (!cutLine.includes('Filler') || cutLine.includes(DOCKER)) fail(`PR 287's shape: the cap's line ${JSON.stringify(cutLine)} does not name Filler alone`)
    if (JSON.stringify(r.notMutated) !== '["Filler"]') fail(`PR 287's shape: notMutated ${JSON.stringify(r.notMutated)}, expected ["Filler"]`)
    if (r.verdict !== 'merge') fail(`PR 287's shape with every held test reproduced: verdict ${r.verdict}, expected merge`)
    // A held test that does not reproduce holds, under the stated rule: did-not-fail and could-not-run both.
    for (const res of ['did-not-fail', 'could-not-run']) {
      env = run({ prs: [287] }, SHAPE, { range, mutate: { [LIB2]: row(res) } })
      result = await execute(env)
      if (resultOf(287, result).verdict !== 'hold') fail(`PR 287's shape with the held ${LIB2} ${res}: verdict ${resultOf(287, result).verdict}, expected hold`)
    }
    // removed (#334): a held test whose break the branch deleted holds nothing in the script, so the
    // verdict is the agent's, and the agent is told to hold unless the deletion is shown sound.
    env = run({ prs: [287] }, SHAPE, { range, mutate: { [LIB2]: { ...row('removed', 0, 0), why: 'commit abc1234 removed the unreachable fail branch' } } })
    result = await execute(env)
    {
      const c = resultOf(287, result)
      const held = (c.mutations || []).find((m) => m.test === LIB2) || {}
      if (held.result !== 'removed') fail(`PR 287's shape with the held ${LIB2} removed: its row is ${JSON.stringify(held.result)}, expected removed`)
      if (c.verdict !== 'merge') fail(`PR 287's shape with the held ${LIB2} removed: verdict ${c.verdict}; the script must not hold on a removed row`)
      const verdictPrompt = env.prompts['verdict:287'] || ''
      if (!/A removed row is a held break whose target the range deleted/.test(verdictPrompt) || !/otherwise, or if you cannot show either, the held test is unanswered and the verdict is hold/.test(verdictPrompt)) fail('the verdict prompt does not tell the agent to hold on a removed row whose deletion is not shown sound')
      if (!new RegExp(`${LIB2}[^\\n]*removed`).test(commentOf(env, 287))) fail('the comment\'s table does not show the removed row')
      // The held mutation's prompt offers removed and asks for its proof (#886): a search of the head
      // for the quoted code, the git log -S that must name the removing commit, run in the mutation's
      // worktree over this review's range from the fork point to the head, and the boundary that
      // keeps moved or renamed code could-not-run.
      const asked = env.mutations.find((m) => m.test === LIB2) || {}
      const p = asked.prompt || ''
      if (!p.includes('removed, for this held mutation only')) fail(`the held ${LIB2} mutation prompt does not offer removed`)
      if (!p.includes('Prove it before you say so: search the head for the quoted code')) fail(`the held ${LIB2} mutation prompt does not ask to search the head for the quoted code`)
      if (!asked.worktree || !p.includes(`git -C ${asked.worktree} log -S'`)) fail(`the held ${LIB2} mutation prompt does not ask for git log -S in its worktree ${asked.worktree}`)
      if (!p.includes(`--oneline ${FORK}..${H3}\``)) fail(`the held ${LIB2} mutation prompt's git log -S does not search the range ${FORK}..${H3}`)
      if (!p.includes('must name the commit that removed it; why names that commit and quotes what it removed')) fail(`the held ${LIB2} mutation prompt does not ask why to name and quote the removing commit`)
      if (!p.includes('Code that moved or was renamed, a break you could not locate, or a test that fails to build is not removed: it is could-not-run.')) fail(`the held ${LIB2} mutation prompt does not say moved or renamed code is could-not-run, not removed`)
    }
    // caught (#684): the held break turns the project red on another test while the held one stays
    // green. Accepted by the verdict, the row is reproduced and its cell names both tests, so a later
    // review's held list drops it; not accepted, it holds and reads did-not-fail.
    const CATCHER = 'LibraryTests.test_a_name_inside_a_longer_name_is_still_read'
    const caught = { [LIB2]: { ...row('reproduced', 1, 71), failingNames: [`tools.check_tests.${CATCHER}`], why: 'the break is caught by the catcher, not by LIB2' } }
    env = run({ prs: [287] }, SHAPE, { range, mutate: caught, caught: { 287: [LIB2] } })
    result = await execute(env)
    {
      const c = resultOf(287, result)
      const held = (c.mutations || []).find((m) => m.test === LIB2) || {}
      if (held.result !== 'reproduced' || JSON.stringify(held.caughtBy) !== JSON.stringify([`tools.check_tests.${CATCHER}`])) fail(`PR 287's shape with the held ${LIB2} caught and accepted: its row is ${JSON.stringify(held)}`)
      if (c.verdict !== 'merge') fail(`PR 287's shape with the held ${LIB2} caught and accepted: verdict ${c.verdict}, expected merge`)
      if (!/A caught row is a held or candidate break the project caught through other tests/.test(env.prompts['verdict:287'] || '')) fail('the verdict prompt does not tell the agent how to judge a caught row')
      if (!/stayed green, the result is reproduced all the same/.test((env.mutations.find((m) => m.test === LIB2) || {}).prompt || '')) fail('the held mutation prompt does not say a break caught by another test is reproduced')
      if (!/failingNames: the tests it named as failing, each whole as the runner printed it/.test((env.mutations.find((m) => m.test === LIB2) || {}).prompt || '')) fail('the mutation prompt does not ask for each failing name whole as the runner printed it (#695)')
      const cellLine = commentOf(env, 287).split('\n').find((l) => l.startsWith(`| \`${LIB2}\` (caught by `)) || ''
      if (!cellLine.includes(CATCHER)) fail(`PR 287's shape with the held ${LIB2} caught: no table row reads "${LIB2} (caught by ...)"`)
      // A later review on a new head, the caught record now the latest: LIB2 is answered and not mutated
      // again. Its row is the cell the script wrote above, so the round trip reads what a record carries.
      const LATER = { author_association: 'OWNER', created_at: '2026-10-22T10:00:00Z', html_url: 'https://github.com/o/r/pull/287#issuecomment-3',
        body: `## Review\n\nHead ${H3}.\n\n## Mutations\n\n${TABLE_HEAD}\n| --- | --- | --- | --- |\n| \`${LIB1}\`: ${LIB_BREAK} | 3 of 71 | not reproduced | /log/mutation.txt |\n${cellLine}\n\n## Outstanding\n\n- Nothing.\n\nReviewed ${H3} against ${FORK}: hold` }
      const NEXT = { 287: { ...SHAPE[287], head: sha('4'), commits: [sha('4')], comments: [OLDER, HELD, LATER] } }
      env = run({ prs: [287] }, NEXT, { range: { 287: { ...range[287], from: H3 } } })
      result = await execute(env)
      const ranNext = env.mutations.filter((m) => m.prompt.includes('held because')).map((m) => m.test)
      if (ranNext.includes(LIB2) || !ranNext.includes(LIB1)) fail(`PR 287 after a caught record: held mutations ${JSON.stringify(ranNext)}, expected ${LIB1} and not ${LIB2}`)
      // A bare-named catcher (#693): the runner printed the catcher as the inventory names it, so the
      // caught cell names a test that is itself a candidate, or itself held. The record reproduced the
      // held test's break, never the catcher's, so a later review neither clears the catcher as a
      // candidate nor answers it as a held test. The cell is again the one the script wrote.
      const BARE = { [LIB2]: { ...caught[LIB2], failingNames: [CATCHER] } }
      const WITH_CATCHER = { 287: { ...SHAPE[287], candidates: [...SHAPE[287].candidates, lib(CATCHER)] } }
      env = run({ prs: [287], maxMutationsPerPr: 9 }, WITH_CATCHER, { range, mutate: BARE, caught: { 287: [LIB2] } })
      await execute(env)
      const bareLine = commentOf(env, 287).split('\n').find((l) => l.startsWith(`| \`${LIB2}\` (caught by ${CATCHER}): `)) || ''
      if (!bareLine) fail(`PR 287's shape with the held ${LIB2} caught by the bare-named ${CATCHER}: no table row reads "${LIB2} (caught by ${CATCHER})"`)
      const LATER_BARE = { ...LATER, body: LATER.body.replace(cellLine, bareLine) }
      const unchanged = { 287: { ...range[287], from: H3, changedFiles: ['tests/Platform.Registry.Tests/ReviewFixed.cs'], since: [] } }
      env = run({ prs: [287], maxMutationsPerPr: 9 }, { 287: { ...WITH_CATCHER[287], head: sha('4'), commits: [sha('4')], comments: [OLDER, HELD, LATER_BARE] } }, { range: unchanged })
      result = await execute(env)
      if ((resultOf(287, result).clearedByEarlier || []).some((x) => x.test === CATCHER) || !env.mutations.some((m) => m.test === CATCHER)) fail(`PR 287 after a record whose caught cell names the bare ${CATCHER}: the catcher was cleared by that record (cleared ${JSON.stringify(resultOf(287, result).clearedByEarlier)}), though its own break was never mutated`)
      if (!(resultOf(287, result).clearedByEarlier || []).some((x) => x.test === LIB2)) fail(`PR 287 after a record whose caught cell names the bare ${CATCHER}: the held ${LIB2} it reproduced is no longer cleared by it (cleared ${JSON.stringify(resultOf(287, result).clearedByEarlier)})`)
      const HELD_CATCHER = { ...HELD, body: HELD.body.replace(`| ${DOCKER} |`, `| ${CATCHER} | broke what the catcher guards | 0 of 71 | did-not-fail: it stayed green | /log/mutation.txt |\n| ${DOCKER} |`) }
      env = run({ prs: [287], maxMutationsPerPr: 9 }, { 287: { ...WITH_CATCHER[287], head: sha('4'), commits: [sha('4')], comments: [OLDER, HELD_CATCHER, LATER_BARE] } }, { range: unchanged })
      await execute(env)
      const heldBare = env.mutations.filter((m) => m.prompt.includes('held because')).map((m) => m.test)
      if (!heldBare.includes(CATCHER) || heldBare.includes(LIB2)) fail(`PR 287 after a record whose caught cell names the bare ${CATCHER}, itself held earlier: held mutations ${JSON.stringify(heldBare)}, expected ${CATCHER} and not ${LIB2}`)
    }
    env = run({ prs: [287] }, SHAPE, { range, mutate: caught })
    result = await execute(env)
    {
      const c = resultOf(287, result)
      const held = (c.mutations || []).find((m) => m.test === LIB2) || {}
      if (c.verdict !== 'hold' || held.result !== 'did-not-fail') fail(`PR 287's shape with the held ${LIB2} caught and not accepted: verdict ${c.verdict}, row ${held.result}, expected hold and did-not-fail`)
      if (commentOf(env, 287).includes('(caught by ')) fail('a caught row the verdict did not accept still reads "caught by" in the table')
    }
    // A held test that went red itself is an ordinary reproduction, whatever else failed beside it: it
    // is no catch, needs no acceptance and merges. A same-named method of another class is a catch,
    // which, unaccepted, reads did-not-fail and holds, and so is one of a class whose name ends in the
    // held class's name (#694): MyLibraryTests is not LibraryTests, so the match starts at a dot.
    for (const [names, want, verdict] of [
      [[`tools.check_tests.${LIB2}`, `tools.check_tests.${CATCHER}`], 'reproduced', 'merge'],
      [[`tools.check_tests.${LIB2}(case 1)`], 'reproduced', 'merge'],
      [[`tools.check_tests.OtherTests.${LIB2.split('.').pop()}`], 'did-not-fail', 'hold'],
      [[`tools.check_tests.My${LIB2}`], 'did-not-fail', 'hold'],
    ]) {
      env = run({ prs: [287] }, SHAPE, { range, mutate: { [LIB2]: { ...row('reproduced', names.length, 71), failingNames: names } } })
      result = await execute(env)
      const c = resultOf(287, result)
      const held = (c.mutations || []).find((m) => m.test === LIB2) || {}
      if (held.result !== want || c.verdict !== verdict) fail(`PR 287's shape with the held ${LIB2} failing as ${JSON.stringify(names)}: row ${held.result}, verdict ${c.verdict}, expected ${want} and ${verdict}`)
    }
    // Python unittest's printed forms, 'test_x (pkg.Class.test_x)' and the older 'test_x (pkg.Class)',
    // name the held test whole (#695): each is an ordinary reproduction, no catch, and merges. A
    // printed form whose parenthesis names another class is still a catch, and holds. A bare method
    // is shorter than the held cell's dotted name and could be another class's: it stays a catch.
    const M2 = LIB2.split('.').pop()
    for (const [names, want, verdict] of [
      [[M2], 'did-not-fail', 'hold'],
      [[`${M2} (tools.check_tests.${LIB2})`], 'reproduced', 'merge'],
      [[`${M2} (tools.check_tests.LibraryTests)`], 'reproduced', 'merge'],
      [[`${M2} (tools.check_tests.OtherTests.${M2})`], 'did-not-fail', 'hold'],
      [[`${M2} (tools.check_tests.OtherTests)`], 'did-not-fail', 'hold'],
    ]) {
      env = run({ prs: [287] }, SHAPE, { range, mutate: { [LIB2]: { ...row('reproduced', names.length, 71), failingNames: names } } })
      result = await execute(env)
      const c = resultOf(287, result)
      const held = (c.mutations || []).find((m) => m.test === LIB2) || {}
      if (held.result !== want || c.verdict !== verdict) fail(`PR 287's shape with the held ${LIB2} failing as ${JSON.stringify(names)}: row ${held.result}, verdict ${c.verdict}, expected ${want} and ${verdict}`)
    }
    // Under a namespace-qualified held cell, the whole name and its unittest printed form are the held
    // test, while a class-qualified name is shorter than the cell and stays a catch (#695).
    {
      const NS = `tools.check_tests.${LIB2}`
      const NS_HELD = record('https://github.com/o/r/pull/287#issuecomment-2', '2026-10-22T09:00:00Z', H2, 'hold', [
        [NS, LIB_BREAK, '1 of 71', 'did-not-fail: the named test stayed green'],
      ])
      const NS_SHAPE = { 287: { ...SHAPE[287], comments: [NS_HELD], candidates: [lib(NS)] } }
      for (const [names, want, verdict] of [
        [[NS], 'reproduced', 'merge'],
        [[`${M2} (${NS})`], 'reproduced', 'merge'],
        [[LIB2], 'did-not-fail', 'hold'],
        [[`OtherTests.${M2}`], 'did-not-fail', 'hold'],
      ]) {
        env = run({ prs: [287] }, NS_SHAPE, { range, mutate: { [NS]: { ...row('reproduced', 1, 71), failingNames: names } } })
        result = await execute(env)
        const c = resultOf(287, result)
        const held = (c.mutations || []).find((m) => m.test === NS) || {}
        if (held.kind !== 'held' || held.result !== want || c.verdict !== verdict) fail(`the held ${NS} failing as ${JSON.stringify(names)}: row ${held.kind} ${held.result}, verdict ${c.verdict}, expected held, ${want} and ${verdict}`)
      }
    }
    // A held test the cap cuts stays unanswered, so it holds, and the cap's line still names it: with a
    // cap of 1 only the first held test runs and reproduces, and the second may not let the review merge.
    env = run({ prs: [287], maxMutationsPerPr: 1 }, SHAPE, { range })
    result = await execute(env)
    {
      const c = resultOf(287, result)
      if (JSON.stringify(env.mutations.map((m) => m.test)) !== JSON.stringify([LIB1])) fail(`PR 287's shape with a cap of 1: mutated ${JSON.stringify(env.mutations.map((m) => m.test))}, expected ${LIB1} alone`)
      if (!(c.notMutated || []).includes(LIB2)) fail(`PR 287's shape with a cap of 1: notMutated ${JSON.stringify(c.notMutated)} does not name the cut held test`)
      if (c.verdict !== 'hold') fail(`PR 287's shape with a cap of 1: verdict ${c.verdict} with the held ${LIB2} cut by the cap, expected hold`)
    }
    // A reproduced candidate whose source changed since the record is mutated again, not cleared.
    const moved = { 287: { ...range[287], changedFiles: [...range[287].changedFiles, 'fixtures/MockApi/Dockerfile'] } }
    env = run({ prs: [287], maxMutationsPerPr: 9 }, SHAPE, { range: moved })
    result = await execute(env)
    if (!env.mutations.some((m) => m.test === DOCKER)) fail('PR 287\'s shape with the Dockerfile changed since the held record: the Dockerfile candidate was not mutated')
    if ((resultOf(287, result).clearedByEarlier || []).some((c) => c.test === DOCKER)) fail('PR 287\'s shape with the Dockerfile changed since the held record: it is still listed as cleared')
    // No range read: nothing is cleared, since what changed is unknown.
    env = run({ prs: [287], maxMutationsPerPr: 9 }, SHAPE, { range: { 287: 'null' } })
    result = await execute(env)
    if ((resultOf(287, result).clearedByEarlier || []).length) fail(`PR 287's shape with no range read: cleared ${JSON.stringify(resultOf(287, result).clearedByEarlier)}, expected nothing`)
    if (JSON.stringify(env.mutations.slice(0, 2).map((m) => m.test)) !== JSON.stringify([LIB1, LIB2])) fail('PR 287\'s shape with no range read: the held tests are not first')
    // A held cell that names no candidate is still mutated first, by its own name.
    const LONE = { 287: { ...SHAPE[287], candidates: SHAPE[287].candidates.filter((c) => !c.test.startsWith('LibraryTests')) } }
    env = run({ prs: [287] }, LONE, { range })
    await execute(env)
    if (!(env.mutations[0] || { test: '' }).test.includes(LIB1)) fail(`PR 287's shape with no LibraryTests candidate: the first mutation is ${JSON.stringify((env.mutations[0] || {}).test)}, expected the held cell itself`)
    // A delta review after the same hold: the held tests are not "outside the range" when the range
    // leaves their files alone; they are mutated first all the same.
    const delta = { 287: { ...range[287], ancestor: true, commits: [H3], changedFiles: ['tests/Platform.Registry.Tests/ReviewFixed.cs'] } }
    env = run({ prs: [287] }, SHAPE, { range: delta, earlier: { 287: [{ finding: 'the lib.sh halves cannot fail', answered: true, how: 'asserted' }] } })
    result = await execute(env)
    if (JSON.stringify(env.mutations.slice(0, 2).map((m) => m.test)) !== JSON.stringify([LIB1, LIB2])) fail(`PR 287's shape as a delta: mutated ${JSON.stringify(env.mutations.map((m) => m.test))}, expected the held tests first`)
    if ((resultOf(287, result).outsideRange || []).some((t) => t === LIB1 || t === LIB2)) fail('PR 287\'s shape as a delta: a held test is listed as outside the range, cleared by the record that held on it')
    // #287 as it happened: the first record held on the LibraryTests cases, the second held on
    // something else and mutated neither, and the third review is the one that must reach them. The
    // did-not-fail rows of the older held record are carried forward, since no later record reproduced them.
    const FIRST = record('https://github.com/o/r/pull/287#issuecomment-6340588449', '2026-10-22T08:00:00Z', H1, 'hold', [
      [`tools/check_tests.py: ${LIB1} (first half) and ${LIB2} (second half)`, LIB_BREAK, '3 of 71', 'did-not-fail: both named tests stayed green'],
      [STORAGE, 'replaced the early return in AssertEmpty', '2 of 111', 'reproduced: it went red'],
    ])
    const SECOND = record('https://github.com/o/r/pull/287#issuecomment-6342205384', '2026-10-22T09:00:00Z', H2, 'hold', [
      [DOCKER, 'deleted the chmod line from fixtures/MockApi/Dockerfile', '2 of 199', 'reproduced: it failed at line 31'],
    ])
    const CHAIN = { 287: { ...SHAPE[287], comments: [FIRST, SECOND] } }
    env = run({ prs: [287] }, CHAIN, { range })
    result = await execute(env)
    if (JSON.stringify(env.mutations.map((m) => m.test)) !== JSON.stringify([LIB1, LIB2, 'ReviewFixed'])) fail(`#287 as it happened: mutated ${JSON.stringify(env.mutations.map((m) => m.test))}, expected the first record's held tests first`)
    if (!(env.mutations[0] || { prompt: '' }).prompt.includes(FIRST.html_url)) fail('#287 as it happened: the held mutation does not name the record that held on it')
    // A later record that reproduced a held test answers it: it is not carried forward.
    const ANSWERED = { 287: { ...SHAPE[287], comments: [FIRST, record('https://github.com/o/r/pull/287#issuecomment-3', '2026-10-22T09:00:00Z', H2, 'hold', [
      [LIB1, 'the same break', '1 of 71', 'reproduced: it went red'],
    ])] } }
    env = run({ prs: [287], maxMutationsPerPr: 9 }, ANSWERED, { range })
    await execute(env)
    const kindsOf = (e) => Object.fromEntries(e.mutations.map((m) => [m.test, /The review record \S+ held because/.test(m.prompt) ? 'held' : 'other']))
    const kinds = kindsOf(env)
    if (kinds[LIB1] !== 'other' || kinds[LIB2] !== 'held') fail(`a held test a later record reproduced: kinds ${JSON.stringify(kinds)}, expected ${LIB2} held and ${LIB1} not`)
    // A later record's removed row answers the held test as a reproduced one does (#334), but only
    // when that record merged (#884): the script holds nothing on a removed row and leaves the
    // deletion's soundness to the verdict agent, so a removed row in a record that held may be the
    // very hold on an unsound deletion, and must not clear the test by itself.
    const REMOVED_ROW = [LIB1, 'the same break', '0 of 0', 'removed: commit abc1234 deleted the unreachable branch']
    const REMOVED_HELD = { 287: { ...SHAPE[287], comments: [FIRST, record('https://github.com/o/r/pull/287#issuecomment-4', '2026-10-22T09:00:00Z', H2, 'hold', [REMOVED_ROW])] } }
    env = run({ prs: [287], maxMutationsPerPr: 9 }, REMOVED_HELD, { range })
    await execute(env)
    if (kindsOf(env)[LIB1] !== 'held') fail(`a held test a later holding record found removed: kinds ${JSON.stringify(kindsOf(env))}, expected ${LIB1} still held, since a hold on an unsound deletion must not clear it`)
    const REMOVED_MERGED = { 287: { ...SHAPE[287], comments: [FIRST,
      record('https://github.com/o/r/pull/287#issuecomment-4', '2026-10-22T09:00:00Z', H2, 'merge', [REMOVED_ROW]),
      record('https://github.com/o/r/pull/287#issuecomment-5', '2026-10-22T10:00:00Z', sha('4'), 'hold', [])] } }
    env = run({ prs: [287], maxMutationsPerPr: 9 }, REMOVED_MERGED, { range })
    await execute(env)
    if (kindsOf(env)[LIB1] !== 'other' || kindsOf(env)[LIB2] !== 'held') fail(`a held test a later merging record found removed: kinds ${JSON.stringify(kindsOf(env))}, expected ${LIB1} answered and ${LIB2} still held`)
    // A range that read no changed file at all clears nothing: an empty list is no evidence.
    env = run({ prs: [287], maxMutationsPerPr: 9 }, SHAPE, { range: { 287: { ...range[287], changedFiles: [], since: [{ head: H1, changedFiles: [], error: '' }] } } })
    result = await execute(env)
    if ((resultOf(287, result).clearedByEarlier || []).length) fail(`PR 287's shape with an empty diff read: cleared ${JSON.stringify(resultOf(287, result).clearedByEarlier)}, expected nothing`)
  }

  // 18. The open queue (#86), empty: launched with no list, the queue agent runs, the stubbed gh lists
  //     no open pull request into main, and the run returns an empty list, posts nothing and starts
  //     no other agent. The return still says what the run saw: date, base tip, agents, log directory.
  checks++
  {
    env = run({ prs: undefined }, PRS, { queue: { baseTip: sha('c'), prs: [], error: '' } })
    result = await execute(env)
    if (!result || result.halted) fail(`an empty queue: the run halted or returned nothing: ${JSON.stringify(result)}`)
    else {
      if (JSON.stringify(result.prs) !== '[]') fail(`an empty queue: prs ${JSON.stringify(result.prs)}, expected []`)
      if (env.posted.length) fail(`an empty queue: ${env.posted.length} comment(s) posted`)
      if (JSON.stringify(env.calls) !== '["launch","queue"]') fail(`an empty queue: agents ${JSON.stringify(env.calls)}, expected the launch agent and the queue agent alone`)
      if (result.agents !== 2) fail(`an empty queue: agents ${result.agents}, expected 2, the launch and queue agents`)
      if (result.date !== '2026-10-21' || result.baseTip !== sha('c') || result.logDir !== `${env.repo}/.scratch/review-queue/log/2026-10-21`) fail(`an empty queue: date ${result.date}, baseTip ${result.baseTip}, logDir ${result.logDir}`)
    }
  }

  // 19. The open queue, with pull requests in it: each one into main is reviewed and posted, a row of
  //     another base is not, and the base tip reported is the launch agent's reading (#687), not the
  //     queue's, nor with a named list the inventory's. A queue agent that returns nothing is not an
  //     empty queue: the run halts saying so and posts nothing.
  checks++
  {
    const TIP = sha('9')
    const queue = { baseTip: TIP, prs: [{ number: 101, head: sha('1'), baseRef: 'main' }, { number: 102, head: sha('2'), baseRef: 'main' }, { number: 999, head: sha('3'), baseRef: 'develop' }], error: '' }
    env = run({ prs: undefined }, PRS, { queue })
    result = await execute(env)
    const got = (result.prs || []).map((r) => `${r.number} ${r.outcome}`).sort()
    if (JSON.stringify(got) !== '["101 recorded","102 recorded"]') fail(`a queue of 101, 102 and a develop-based 999: results ${JSON.stringify(got)}, expected 101 and 102 recorded`)
    if (env.calls.some((c) => c.endsWith(':999'))) fail('a queue row whose base is not main was reviewed')
    if (env.posted.map((p) => p.n).sort().join(',') !== '101,102') fail(`a queue of 101 and 102: comments on ${env.posted.map((p) => p.n).join(',')}`)
    if (result.baseTip !== sha('c')) fail(`a queue: baseTip ${result.baseTip}, expected the launch agent's ${sha('c')}, not the queue's ${TIP}`)
    env = run({ prs: [101] }, { 101: { ...PRS[101], baseTip: TIP } })
    result = await execute(env)
    if (result.baseTip !== sha('c')) fail(`a named list: baseTip ${result.baseTip}, expected the launch agent's ${sha('c')}, not the inventory's ${TIP}`)
    if (env.calls.includes('queue')) fail('a named list ran the queue agent')
    env = run({ prs: undefined }, PRS, { queue: 'null' })
    result = await execute(env)
    if (!result || !result.halted || JSON.stringify(result.prs) !== '[]' || env.posted.length || env.calls.length !== 2) fail(`a queue agent that returned nothing: ${JSON.stringify(result)}, ${env.calls.length} agent(s), ${env.posted.length} comment(s); expected a halt naming the queue, no review and no post`)
  }

  // 20. The agent budget (#86). Three pull requests with four candidates each, a mutation cap of 2 and
  //     agents that take different times, so the pipelines overlap. Per pull request that is one
  //     inventory, two axes, two mutations, one verdict and one post: 7, so 21, 22 with the launch
  //     agent (#687) and 23 with the queue too. The return reports exactly the agents that ran, and no
  //     more than the slot count are ever in flight at once. One pull request's mutations start while
  //     another is still under review: with three or more slots the order is forced by holds, not by
  //     timers, since a loaded machine can fire the stub's timers out of their millisecond order (#1192).
  checks++
  {
    const four = (n) => pr(n, ['tests/q.cs'], { candidates: [cand(`Q${n}a`), cand(`Q${n}b`), cand(`Q${n}c`), cand(`Q${n}d`)] })
    const WIDE3 = { 301: four(301), 302: four(302), 303: four(303) }
    // 301 reviews fast, 302 slowly, 303 in between; every other agent takes a few milliseconds. The
    // delays make the pipelines overlap for the slot bound; no assertion rests on their order.
    const delay = (label) => {
      const [kind, n] = label.split(':')
      if (kind === 'standards' || kind === 'spec') return { 301: 2, 302: 40, 303: 15 }[n] || 1
      return kind === 'mutate' ? 5 + Number(label.split(':')[2]) : 3
    }
    // The overlap's order by cause (#1192): 301's Standards axis ends only once 302's has started, so
    // 301's mutations, which wait for both its axes, start after it; and 302's Standards axis ends only
    // once 301's first mutation has started. The stub calls hold after it logs `start <label>`, so a
    // hold called for a label is that agent's start. A wait gives up after GIVE_UP ms, so a script that
    // cannot overlap the two fails the assertion below, naming the wait, and does not hang the run.
    // Only with three or more slots: with fewer, a held axis can sit on the slot its release needs.
    const GIVE_UP = 5000
    const AFTER = { 'standards:301': 'standards:302', 'standards:302': 'mutate:301:1' }
    const ordered = () => {
      const started = new Set()
      const waits = new Map()   // label -> the releases waiting for it to start
      const gaveUp = []
      const hold = (label) => {
        started.add(label)
        for (const release of waits.get(label) || []) release()
        waits.delete(label)
        const on = AFTER[label]
        if (!on || started.has(on)) return undefined
        return new Promise((resolve) => {
          const timer = setTimeout(() => { gaveUp.push(`${label} waited ${GIVE_UP} ms for ${on} to start`); resolve() }, GIVE_UP)
          waits.set(on, [...(waits.get(on) || []), () => { clearTimeout(timer); resolve() }])
        })
      }
      return { hold, gaveUp }
    }
    for (const [slots, queued, want] of [[2, false, 22], [1, false, 22], [3, true, 23], [5, false, 22]]) {
      const order = slots >= 3 ? ordered() : { hold: undefined, gaveUp: [] }
      env = run({ prs: queued ? undefined : [301, 302, 303], maxParallel: slots, maxMutationsPerPr: 2 }, WIDE3,
        { delay, hold: order.hold, queue: { baseTip: sha('c'), prs: [301, 302, 303].map((n) => ({ number: n, head: WIDE3[n].head, baseRef: 'main' })), error: '' } })
      result = await execute(env)
      const what = `three pull requests, ${slots} slot(s)${queued ? ', from the queue' : ''}`
      if (result.agents !== env.calls.length) fail(`${what}: the return reports ${result.agents} agents, ${env.calls.length} ran`)
      if (env.calls.length !== want) fail(`${what}: ${env.calls.length} agents ran, expected ${want}`)
      if (env.flight.max > slots) fail(`${what}: ${env.flight.max} agents in flight at once, over the slot count`)
      if ((result.prs || []).some((r) => r.outcome !== 'recorded')) fail(`${what}: outcomes ${(result.prs || []).map((r) => r.outcome).join(', ')}`)
      if (slots >= 3) {
        // Overlap: 301's first mutation starts while 302's Standards axis is still running.
        const at = (e) => env.events.indexOf(e)
        if (!(at('start mutate:301:1') >= 0 && at('start standards:302') >= 0 && at('start standards:302') < at('start mutate:301:1') && at('start mutate:301:1') < at('end standards:302'))) fail(`${what}: PR 301's mutations did not start while PR 302 was under review${order.gaveUp.length ? ` (${order.gaveUp.join('; ')})` : ''}: ${env.events.join(', ')}`)
      }
    }
  }

  // 21. A killed agent (#86). Two pull requests, 401 and 402, reviewed together; one of 401's agents is
  //     killed mid-run, at each stage that fails a pull request, by throwing and by returning nothing.
  //     401 alone fails, naming its stage; no comment for it reaches the stubbed gh; and 402's result is
  //     what 402 gets reviewed on its own. A killed mutation agent is the could-not-run row of check 10.
  checks++
  {
    const PAIR = { 401: pr(401, ['tests/k.cs'], { candidates: [cand('K1')] }), 402: pr(402, ['tests/l.cs'], { candidates: [cand('L1')] }) }
    // A result with the throwaway checkout's path taken out, so two runs' results compare.
    const plain = (env, r) => JSON.stringify(r).split(env.repo).join('<repo>')
    const solo = run({ prs: [402] }, PAIR, { gh: ghStub() })
    const alone = plain(solo, resultOf(402, await execute(solo)))
    for (const stage of ['inventory', 'standards', 'spec', 'verdict', 'post']) {
      for (const how of ['throw', 'null']) {
        const gh = ghStub()
        env = run({ prs: [401, 402] }, PAIR, { gh, kill: { [`${stage}:401`]: how }, delay: (l) => (l.endsWith(':401') ? 1 : 2) })
        const what = `PR 401's ${stage} agent killed (${how})`
        try { result = await execute(env) } catch (e) { fail(`${what}: the run itself failed: ${e && e.message}`); continue }
        const r = resultOf(401, result)
        if (r.outcome !== 'failed') fail(`${what}: outcome ${r.outcome}, expected failed`)
        const where = stage === 'standards' || stage === 'spec' ? 'review' : stage
        if (!(r.stage || '').startsWith(where)) fail(`${what}: stage ${JSON.stringify(r.stage)}, expected it to name ${where}`)
        if (r.verdict || r.recordUrl) fail(`${what}: verdict ${JSON.stringify(r.verdict)}, recordUrl ${JSON.stringify(r.recordUrl)}; a failed pull request records nothing`)
        if (gh.store.some((c) => c.n === 401) || env.posted.some((p) => p.n === 401)) fail(`${what}: a comment for 401 reached the stubbed gh`)
        if (stage !== 'post' && env.calls.includes('post:401')) fail(`${what}: a post agent ran for 401`)
        const other = plain(env, resultOf(402, result))
        if (other !== alone) fail(`${what}: PR 402's result changed: ${other}, alone it is ${alone}`)
      }
    }
  }

  // 22. The slot's hand-off (#86). Two agents that end in one macrotask, a few microtasks apart, while
  //     a third pull request waits for a slot: a waiter that takes its own slot on waking leaves a gap
  //     between the free and the take, and the first pull request's axes, asked for in that gap, take
  //     the freed slot too. Two slots, three pull requests; the inventories of 501 and 502 hold the
  //     slots and end k microtasks apart, for each k up to 24, and no more than two agents are ever in
  //     flight. The agent stub's timers end one agent per macrotask, which is why check 20 cannot see it.
  checks++
  {
    const TRIO = { 501: pr(501, ['docs/a.md']), 502: pr(502, ['docs/b.md']), 503: pr(503, ['docs/c.md']) }
    const over = []
    for (let k = 0; k <= 24; k++) {
      const gate = {}
      const hold = (label) => (label === 'inventory:501' || label === 'inventory:502' ? new Promise((resolve) => { gate[label] = resolve }) : undefined)
      env = run({ prs: [501, 502, 503], maxParallel: 2, maxMutationsPerPr: 1 }, TRIO, { hold })
      const done = execute(env)
      for (let i = 0; i < 50 && !(gate['inventory:501'] && gate['inventory:502']); i++) await new Promise((resolve) => setTimeout(resolve, 0))
      if (!(gate['inventory:501'] && gate['inventory:502'])) { fail(`the hand-off, k ${k}: the two inventories never both held a slot`); break }
      gate['inventory:501']()
      for (let i = 0; i < k; i++) await null
      gate['inventory:502']()
      result = await done
      if (env.flight.max > 2) over.push(`k ${k}: ${env.flight.max} in flight`)
      if ((result.prs || []).some((r) => r.outcome !== 'recorded')) fail(`the hand-off, k ${k}: outcomes ${(result.prs || []).map((r) => r.outcome).join(', ')}`)
    }
    if (over.length) fail(`the hand-off: more agents in flight than the 2 slots, at ${over.length} of 25 offsets: ${over.join('; ')}`)
  }
  // 23. Follow-ups (#292). The verdict returns each finding it carries with the open ticket that owns
  //     it, or none. #287's third record carried three findings: deploy.sh builds without --pull
  //     (owned by #288 by then), logs_tests.py and cell_doubles_tests.py run in no CI job, and the
  //     provisional #244 Q9 answer disagrees with end-app-sessions.md (#244 names it but owns no fix).
  //     The run returns the two that name no open ticket as followUps, each with its axis, where, and
  //     the earliest record on the pull request that carried it; the comment ends its findings with
  //     them as a table under "## Follow-ups", before "## Mutations", and the record stays last.
  checks++
  {
    const H287 = '76704c53c36ea51a9a4a81a206b76de7cf46e98c'
    const F287 = 'ae6e2e19be974ca96e75ac0a0aef1e588a9ba9a5'
    const R1 = 'https://github.com/adammedford/spa-platform/pull/287#issuecomment-6340588449'
    const R2 = 'https://github.com/adammedford/spa-platform/pull/287#issuecomment-6342205384'
    const rec = (url, head, at, extra = '') => ({ author_association: 'OWNER', created_at: at, html_url: url, body: `## Review\n\n${extra}Reviewed ${head} against ${F287}: hold` })
    const CARRIED = [
      { axis: 'Spec', title: 'deploy.sh builds the gateway image without --pull', where: 'tools/scripts/deploy.sh', failsOn: 'A base image retagged upstream is built from the stale local copy.', ticket: '#288', firstCarried: R1 },
      { axis: 'Standards', title: 'logs_tests.py and cell_doubles_tests.py run in no CI job', where: '.github/workflows/ci.yml lines 321-326 | tools/scripts', failsOn: 'A change that breaks logs.py | cell_doubles.py merges with CI green.', ticket: '', firstCarried: R1 },
      { axis: 'Spec', title: 'The provisional #244 Q9 answer disagrees with end-app-sessions.md', where: '#244 Q9; docs/runbooks/end-app-sessions.md', failsOn: 'An operator ending sessions by the runbook leaves the refresh token live.', ticket: '', firstCarried: R2 },
    ]
    const served = (comments) => ({ 287: pr(287, ['.github/workflows/ci.yml'], { head: H287, forkPoint: F287, commits: [H287], comments }) })
    const tableOf = (body) => {
      const lines = body.split('\n')
      const at = lines.indexOf('| Finding | Axis | Where | First carried by | Fails on |')
      if (at < 0) return null
      if (lines[at + 1] !== '| --- | --- | --- | --- | --- |') return null
      const rows = []
      for (const l of lines.slice(at + 2)) {
        if (!l.startsWith('|')) break
        rows.push(l.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|')))
      }
      return { at, rows }
    }
    const EARLIER = [rec(R1, 'ed8d0633e9c1360fb7c2e425f63237676f4db648', '2026-10-22T01:00:00Z'), rec(R2, '701ba9465d3d90575cecf19c09afee80346ada39', '2026-10-22T02:00:00Z')]
    env = run({ prs: [287] }, served(EARLIER), { followUps: { 287: CARRIED } })
    result = await execute(env)
    const r = resultOf(287, result)
    const want = [
      { axis: 'Standards', title: CARRIED[1].title, where: CARRIED[1].where, firstCarried: R1, failsOn: CARRIED[1].failsOn },
      { axis: 'Spec', title: CARRIED[2].title, where: CARRIED[2].where, firstCarried: R2, failsOn: CARRIED[2].failsOn },
    ]
    if (JSON.stringify(r.followUps) !== JSON.stringify(want)) fail(`PR 287: followUps ${JSON.stringify(r.followUps)}, expected the two carried findings that name no open ticket, ${JSON.stringify(want)}`)
    const body = commentOf(env, 287)
    const lines = body.split('\n')
    const t = tableOf(body)
    if (!t) fail('PR 287: the comment carries no follow-ups table under the five-column header `| Finding | Axis | Where | First carried by | Fails on |` and its five-cell separator (#966)')
    else {
      const head = lines.indexOf('## Follow-ups')
      if (!(lines.indexOf('## Spec') < head && head < t.at && t.at < lines.indexOf('## Mutations'))) fail('PR 287: the follow-ups table does not end the findings: it must sit under "## Follow-ups", after "## Spec" and before "## Mutations"')
      const rows = JSON.stringify(t.rows)
      const wantRows = JSON.stringify(want.map((f) => [f.title, f.axis, f.where, f.firstCarried, f.failsOn]))
      if (rows !== wantRows) fail(`PR 287: the follow-ups table reads back as ${rows}, expected ${wantRows}`)
    }
    if (lines[lines.length - 1] !== `Reviewed ${H287} against ${F287}: merge`) fail(`PR 287: the comment's last line is ${JSON.stringify(lines[lines.length - 1])}, not the record`)

    // An earlier record whose own table carried the finding decides the earliest record, whatever the
    // verdict says; "this record" in that table is that record. A first-carried URL that is no record
    // on this pull request is read as this record, the first to carry it.
    const R2_TABLE = rec(R2, '701ba9465d3d90575cecf19c09afee80346ada39', '2026-10-22T02:00:00Z', `## Follow-ups\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n| ${CARRIED[2].title} | Spec | there | this record |\n\n`)
    const later = [{ ...CARRIED[1], firstCarried: 'https://example.invalid/not-a-record' }, { ...CARRIED[2], firstCarried: '' }]
    env = run({ prs: [287] }, served([EARLIER[0], R2_TABLE]), { followUps: { 287: later } })
    result = await execute(env)
    const got = (resultOf(287, result).followUps || []).map((f) => f.firstCarried)
    if (JSON.stringify(got) !== JSON.stringify(['', R2])) fail(`PR 287: first carried by ${JSON.stringify(got)}, expected ["", "${R2}"]: an unknown URL is this record, and the earlier record's own table names it`)
    const rows = (tableOf(commentOf(env, 287)) || { rows: [] }).rows
    if (!rows[0] || rows[0][3] !== 'this record') fail(`PR 287: a finding this record carries first is written ${JSON.stringify(rows[0] && rows[0][3])}, expected "this record"`)

    // No carried finding without a ticket: the section says so, and nothing is returned.
    env = run({ prs: [287] }, served(EARLIER), { followUps: { 287: [CARRIED[0]] } })
    result = await execute(env)
    const none = commentOf(env, 287).split('\n')
    const h = none.indexOf('## Follow-ups')
    if (h < 0 || !/^- None/.test(none[h + 2] || '') || (resultOf(287, result).followUps || [1]).length) fail(`PR 287 with every carried finding owned: followUps ${JSON.stringify(resultOf(287, result).followUps)}, section line ${JSON.stringify(none[h + 2])}`)
    // A ticket that is not "#<n>" names no ticket: a verdict writing "none" or "-" for one loses no finding.
    env = run({ prs: [287] }, served(EARLIER), { followUps: { 287: [{ ...CARRIED[1], ticket: 'none' }, { ...CARRIED[2], ticket: '-' }, CARRIED[0]] } })
    result = await execute(env)
    const kept = (resultOf(287, result).followUps || []).map((f) => f.title)
    if (JSON.stringify(kept) !== JSON.stringify([CARRIED[1].title, CARRIED[2].title])) fail(`PR 287 with tickets "none" and "-": followUps ${JSON.stringify(kept)}, expected both findings kept and the one #288 owns dropped`)
    if (!/followUps/.test(env.prompts['verdict:287'] || '') || !/no open ticket/.test(env.prompts['verdict:287'] || '')) fail('PR 287: the verdict prompt does not ask for followUps naming no open ticket')

    // Fails on (#966): the verdict prompt asks for the one sentence naming the input or state on
    // which the finding gives the wrong result, and for the note rule: a carried finding with none is
    // a note under the axis that found it, not a row, and files nothing. A followUp the verdict
    // returns with an empty failsOn is written so, whatever the prompt said: it is no row of the
    // table and no followUp of the result, and it is not lost, since its axis's section names it.
    const vp = env.prompts['verdict:287'] || ''
    if (!/failsOn is the input or state on which the finding gives the wrong result, in one sentence/.test(vp)) fail('PR 287: the verdict prompt does not ask for each followUp\'s failsOn, the input or state on which it gives the wrong result, in one sentence (#966)')
    if (!/cannot name one, or whose failsOn shows none of the three, is not a follow-up: write it in findings under the axis that found it, as a note, and leave it out of followUps; it files nothing/.test(vp)) fail('PR 287: the verdict prompt does not state the note rule for a carried finding with no input it fails on, or one that shows none of the three cases (#966, #1307)')
    // The three cases (#1307): a carried finding is a row only when its Fails on shows the gateway, or
    // a proof of it, wrong. The prompt names each case, and the notes the rule makes of the rest.
    for (const [name, words] of [
      ['a gateway behaviour that is wrong', '(1) a gateway behaviour that is wrong'],
      ['a proof that would pass while the gateway is wrong', '(2) a test, suite, script or sitting step that would pass, or lose its evidence, while the gateway is wrong'],
      ['process tooling that would land or pass work it should refuse', '(3) process tooling that would land or pass work it should refuse'],
      ['the notes the rule makes', 'the wording of a document, and a defect in tooling that puts no proof at risk, are notes'],
    ]) if (!vp.includes(words)) fail(`PR 287: the verdict prompt's follow-up rule does not name ${name}: ${JSON.stringify(words)} (#1307)`)
    if (!vp.includes('"## Follow-ups" table (five columns: Finding, Axis, Where, First carried by, Fails on)')) fail('PR 287: the verdict prompt does not name the five-column follow-ups table (#966)')
    const NOTE = { axis: 'Standards', title: 'The helper reads as a second copy of the parser', where: 'tools/x.py:9', failsOn: ' ', ticket: '', firstCarried: '' }
    env = run({ prs: [287] }, served(EARLIER), { followUps: { 287: [CARRIED[1], NOTE, { ...CARRIED[2], failsOn: '' }] } })
    result = await execute(env)
    const noted = resultOf(287, result).followUps || []
    if (JSON.stringify(noted.map((f) => f.title)) !== JSON.stringify([CARRIED[1].title])) fail(`PR 287 with two carried findings naming no input they fail on: followUps ${JSON.stringify(noted.map((f) => f.title))}, expected only the one with a Fails on (#966)`)
    const nb = commentOf(env, 287)
    const nlines = nb.split('\n')
    const nt = tableOf(nb)
    if (!nt || nt.rows.length !== 1 || nt.rows[0][0] !== CARRIED[1].title) fail(`PR 287 with notes: the table rows are ${JSON.stringify(nt && nt.rows)}, expected the one row with a Fails on`)
    const section = (name) => nlines.slice(nlines.indexOf(name), nlines.indexOf(name === '## Standards' ? '## Spec' : "The author's claims:"))
    const noteLine = (f) => `- Note: **${f.title}** at ${f.where}. It names no input or state on which it gives the wrong result, so it is no follow-up row and files nothing (#966).`
    if (!section('## Standards').includes(noteLine(NOTE))) fail(`PR 287 with notes: the Standards section does not carry ${JSON.stringify(noteLine(NOTE))}:\n${section('## Standards').join('\n')}`)
    if (!section('## Spec').includes(noteLine(CARRIED[2]))) fail(`PR 287 with notes: the Spec section does not carry ${JSON.stringify(noteLine(CARRIED[2]))}:\n${section('## Spec').join('\n')}`)
    if (section('## Standards').includes('- None.')) fail('PR 287 with notes: the Standards section says "- None." above the note it carries')
    if (nlines.some((l) => l.startsWith('- Note:') && l.includes(CARRIED[1].title))) fail('PR 287 with notes: the finding with a Fails on is written as a note as well as a row')
    // An owned finding with no Fails on is neither row nor note: its ticket owns it.
    env = run({ prs: [287] }, served(EARLIER), { followUps: { 287: [{ ...CARRIED[0], failsOn: '' }] } })
    result = await execute(env)
    if (commentOf(env, 287).split('\n').some((l) => l.startsWith('- Note:'))) fail('PR 287: a carried finding #288 owns, with no Fails on, is written as a note; its ticket owns it')
  }
  // A description whose stated head is not the head (#294): #287's description still named ed8d063
  // after a rebuild. The inventory reports each sha the description states as the head; the script
  // compares it with the head it read, and each one that differs is a verified Spec finding naming
  // both shas. A full sha or an abbreviation of the head is current, and so is a description that
  // states none; a prefix under seven digits names no commit, so it is stale.
  checks++
  {
    const HEAD = '76704c5e1d2c3b4a5968778695a4b3c2d1e0f9a8'
    const quote = (s) => `Base \`ae6e2e1\`, head \`${s}\`.`
    const described = (n, stated) => pr(n, ['docs/z.md'], { head: HEAD, commits: [HEAD], statedHeads: stated.map((s) => ({ sha: s, quote: quote(s) })) })
    const SERVED = {
      301: described(301, ['ed8d063']),                 // stale: #287's second review
      302: described(302, [HEAD]),                      // current, full
      303: described(303, ['76704c5']),                 // current, abbreviated as #287's body does
      304: described(304, []),                          // states no head
      305: described(305, ['76704C5', 'ed8d0633e9c1360fb7c2e425f63237676f4db648']), // one current, one stale
      307: described(307, ['76704c']),                  // a prefix of six digits, under the seven a stated head needs
    }
    const env = run({ prs: [301, 302, 303, 304, 305, 307] }, SERVED)
    const result = await execute(env)
    const specOf = (n) => {
      const lines = commentOf(env, n).split('\n')
      return lines.slice(lines.indexOf('## Spec') + 1, lines.indexOf("The author's claims:")).filter((l) => l.startsWith('- '))
    }
    const stale = { 301: ['ed8d063'], 302: [], 303: [], 304: [], 305: ['ed8d0633e9c1360fb7c2e425f63237676f4db648'], 307: ['76704c'] }
    for (const [n, want] of Object.entries(stale).map(([k, v]) => [Number(k), v])) {
      const verified = (resultOf(n, result).findings || { verified: [] }).verified
      if (verified.length !== want.length) fail(`PR ${n}: ${verified.length} verified finding(s), expected ${want.length} from the description's stated head(s)`)
      for (const [i, s] of want.entries()) {
        const f = verified[i] || {}
        if (f.axis !== 'Spec' || f.status !== 'verified') fail(`PR ${n}: the stale-head finding is ${f.axis} ${f.status}, expected a verified Spec finding`)
        if (!String(f.title).includes(s) || !String(f.title).includes(HEAD)) fail(`PR ${n}: the stale-head finding ${JSON.stringify(f.title)} does not name both ${s} and ${HEAD}`)
        if (!String(f.checked).includes(quote(s))) fail(`PR ${n}: the stale-head finding does not quote the description's sentence`)
      }
      const spec = specOf(n)
      if (want.length ? !(spec.length === want.length && want.every((s, i) => spec[i].includes(s) && spec[i].includes(HEAD) && spec[i].includes('(verified,'))) : !(spec.length === 1 && spec[0] === '- None.')) fail(`PR ${n}: the comment's Spec section reads ${JSON.stringify(spec)}`)
    }
    if (!/statedHeads/.test(env.prompts['inventory:301'] || '')) fail('the inventory prompt does not ask for statedHeads')
    if (!(env.prompts['verdict:301'] || '').includes('ed8d063')) fail('PR 301: the verdict prompt does not carry the stale-head finding it is to weigh')
  }

  // A date later than the run's (#525): #507's description said "#44's was re-checked on 2026-10-29"
  // on a review run dated 2026-10-28, and neither axis noticed. The inventory hands over the
  // description and each commit message since the fork point as written; the script finds every
  // YYYY-MM-DD date in them later than the run's date (2026-10-21 here) and makes each a verified low
  // Spec finding quoting its sentence, which the comment carries and the verdict does not hold on. A
  // date on or before the run's date, or none, yields nothing. The review of #525 found the rules the
  // search states untested: the quote is the sentence, not the line; the same date in one sentence
  // counts once; a month past 12 or a day past 31 is no date; and a date inside a longer run of
  // digits is none. PR 515 breaks each, and the quote is matched whole.
  checks++
  {
    const C1 = sha('e')
    const LATER = '#44\'s was re-checked on 2026-10-22, a day after the run.'
    const SERVED = {
      511: pr(511, ['docs/z.md'], { description: `Lands the fix.\n\nThe record holds. ${LATER} Nothing else changed.` }),
      512: pr(512, ['docs/z.md'], { description: 'Checked on 2026-10-21, the run\'s own date. Filed 2026-10-20.', commitMessages: [{ sha: C1, message: 'Task x: done on 2026-10-19\n\nCo-Authored-By: t' }] }),
      513: pr(513, ['docs/z.md'], { commitMessages: [{ sha: C1, message: 'Task x: lands it\n\nVerified green on 2027-01-02 by the check.\n' }] }),
      514: pr(514, ['docs/z.md'], { description: 'No date at all.' }),
      515: pr(515, ['docs/z.md'], { description: 'Ran it on 2026-10-25 and again on 2026-10-25. Not dates: 2026-13-01, 2026-11-32, 12026-10-30 and 2026-10-301.' }),
    }
    const env = run({ prs: [511, 512, 513, 514, 515] }, SERVED)
    const result = await execute(env)
    const want = { 511: [['2026-10-22', LATER, 'description']], 512: [], 513: [['2027-01-02', 'Verified green on 2027-01-02 by the check.', C1]], 514: [], 515: [['2026-10-25', 'Ran it on 2026-10-25 and again on 2026-10-25.', 'description']] }
    for (const [n, list] of Object.entries(want).map(([k, v]) => [Number(k), v])) {
      const r = resultOf(n, result)
      const verified = (r.findings || { verified: [] }).verified
      if (verified.length !== list.length) fail(`PR ${n}: ${verified.length} verified finding(s), expected ${list.length} from dates later than the run's`)
      for (const [i, [date, quote, where]] of list.entries()) {
        const f = verified[i] || {}
        if (f.axis !== 'Spec' || f.status !== 'verified' || f.severity !== 'low') fail(`PR ${n}: the later-date finding is ${f.axis} ${f.status} ${f.severity}, expected a verified low Spec finding`)
        if (!String(f.title).includes(date) || !String(f.title).includes('2026-10-21')) fail(`PR ${n}: the later-date finding ${JSON.stringify(f.title)} does not name both ${date} and the run's date`)
        if (!String(f.checked).endsWith(JSON.stringify(quote))) fail(`PR ${n}: the later-date finding does not quote its sentence ${JSON.stringify(quote)}: ${JSON.stringify(f.checked)}`)
        if (!String(f.where).includes(where)) fail(`PR ${n}: the later-date finding is at ${JSON.stringify(f.where)}, expected it to name ${where}`)
      }
      if (r.verdict !== 'merge') fail(`PR ${n}: verdict ${r.verdict}; a later date is carried, not held on`)
      const lines = commentOf(env, n).split('\n')
      const spec = lines.slice(lines.indexOf('## Spec') + 1, lines.indexOf("The author's claims:")).filter((l) => l.startsWith('- '))
      if (list.length ? !(spec.length === list.length && list.every(([date, quote], i) => spec[i].includes(date) && spec[i].includes('(verified, low)') && spec[i].includes(quote))) : !(spec.length === 1 && spec[0] === '- None.')) fail(`PR ${n}: the comment's Spec section reads ${JSON.stringify(spec)}`)
    }
    const inv = env.prompts['inventory:511'] || ''
    if (!/description/.test(inv) || !/commitMessages/.test(inv)) fail('the inventory prompt does not ask for the description and the commit messages')
    if (!(env.prompts['verdict:511'] || '').includes('2026-10-22')) fail('PR 511: the verdict prompt does not carry the later-date finding it is to weigh')
  }

  // A Closes line no commit names (#688). tools/land.sh refuses a description whose Closes #n names a
  // ticket no non-merge commit since the fork point names as #n or issue-n (#566), and #683's record
  // cleared a head it then refused. The script applies the same rule after the skip of a recorded head
  // and before the range agent: a ticket only a merge names (a), one named only inside a URL (b), 35
  // beside commits naming 352 and reissue-35 (d), a commit with no parent count (h) and an indented
  // lower-case closes line naming a ticket no commit names (i) stop the pull
  // request at stage closes with no other agent run; issue-n in a one-parent commit (c), a lower-case closes line
  // ending in a carriage return (e) and no Closes line (f) are reviewed; a recorded head is skipped (g).
  // The numbers are built, not written: a literal hash-number here is a citation the steering check
  // reads, and these name no issue of this repository.
  checks++
  {
    const C1 = sha('e')
    const one = (message, parents = 1) => ({ sha: C1, message, parents })
    const h = (n) => '#' + n
    const SERVED = {
      // (a) named only by a merge.
      601: pr(601, ['docs/z.md'], { description: `Lands it.\n\nCloses ${h(41)}\n`, commitMessages: [one('Task x: lands it', 1), one(`Merge task x\n\nTicket: ${h(41)}`, 2)] }),
      // (b) named only inside a URL.
      602: pr(602, ['docs/z.md'], { description: `Closes ${h(42)}`, commitMessages: [one(`Task x: lands it\n\nAuthority: https://github.com/o/r/issues/42${h('issuecomment-9')}`)] }),
      // (c) named as issue-n by a one-parent commit.
      603: pr(603, ['docs/z.md'], { description: `Closes ${h(43)}`, commitMessages: [one('Task issue-43: lands it')] }),
      // (d) 35 is not found inside 352, nor issue-35 after a letter, digit or underscore.
      604: pr(604, ['docs/z.md'], { description: `Closes ${h(35)}`, commitMessages: [one(`Task x: lands it (${h(352)})`), one('Task issue-352: and the rest'), one('Task x: reissue-35, 0issue-35 and _issue-35')] }),
      // (e) the keyword in any case, and a carriage return after the number.
      605: pr(605, ['docs/z.md'], { description: `Lands it.\r\n\r\n  closes ${h(45)}\r\nCLOSES ${h(46)}\r\n`, commitMessages: [one(`Task x: lands it\n\nTicket: ${h(45)}, ${h(46)}`)] }),
      // (f) no Closes line.
      606: pr(606, ['docs/z.md'], { description: `Advances ${h(47)}.`, commitMessages: [one('Task x: lands it', 2)] }),
      // (g) a head that already carries a record is skipped, whatever its Closes line.
      607: pr(607, ['docs/z.md'], { head: H76, forkPoint: B76, commits: [H76], reviews: [CLEARED_76], description: `Closes ${h(48)}` }),
      // (h) a commit with no parent count does not count.
      608: pr(608, ['docs/z.md'], { description: `Closes ${h(49)}`, commitMessages: [{ sha: C1, message: `Task x: lands it (${h(49)})` }] }),
      // (i) the keyword's case and the leading whitespace are read: an indented lower-case closes line
      //     naming a ticket no commit names still stops the pull request. (e) alone cannot show it, since
      //     its tickets are named, so a matcher reading only `Closes` at the line's start passed (e) (review of #737).
      609: pr(609, ['docs/z.md'], { description: `Lands it.\r\n\r\n  closes ${h(50)}\r\n`, commitMessages: [one('Task x: lands it')] }),
    }
    const env = run({ prs: [601, 602, 603, 604, 605, 606, 607, 608, 609] }, SERVED)
    const result = await execute(env)
    const stopped = { 601: [41], 602: [42], 604: [35], 608: [49], 609: [50] }
    for (const [n, tickets] of Object.entries(stopped).map(([k, v]) => [Number(k), v])) {
      const r = resultOf(n, result)
      if (r.outcome !== 'failed') fail(`PR ${n}: outcome ${r.outcome}, expected failed for a Closes line no non-merge commit names`)
      if (!String(r.stage).startsWith('closes')) fail(`PR ${n}: stage ${JSON.stringify(r.stage)}, expected one starting closes`)
      for (const t of tickets) if (!new RegExp(`#${t}(?!\\d)`).test(String(r.stage))) fail(`PR ${n}: the stage ${JSON.stringify(r.stage)} does not name ${h(t)}`)
      if (!/Ticket: #n/.test(String(r.stage))) fail(`PR ${n}: the stage ${JSON.stringify(r.stage)} does not give land.sh's remedy`)
      const ran = env.calls.filter((c) => c.split(':')[1] === String(n) && !c.startsWith('inventory:'))
      if (ran.length) fail(`PR ${n}: stopped at closes, but ${ran.join(', ')} ran`)
      if (env.posted.some((p) => p.n === n)) fail(`PR ${n}: stopped at closes, but a comment was posted`)
      if (r.verdict || r.recordUrl) fail(`PR ${n}: stopped at closes, but carries verdict ${JSON.stringify(r.verdict)} and record ${JSON.stringify(r.recordUrl)}`)
    }
    if (String(resultOf(604, result).stage).includes(h(352))) fail(`PR 604: the stage names ${h(352)}, which a commit names: ${JSON.stringify(resultOf(604, result).stage)}`)
    for (const n of [603, 605, 606]) {
      const r = resultOf(n, result)
      if (r.outcome === 'failed' || r.verdict !== 'merge') fail(`PR ${n}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, verdict ${r.verdict}, expected a review that reaches its verdict`)
      for (const k of ['standards', 'spec', 'verdict', 'post']) if (!env.calls.includes(`${k}:${n}`)) fail(`PR ${n}: no ${k} agent ran`)
    }
    const g = resultOf(607, result)
    if (g.outcome !== 'skipped' || !g.skippedBecauseRecorded) fail(`PR 607: outcome ${g.outcome} at ${JSON.stringify(g.stage)}, expected a recorded head skipped, not stopped`)
    if (!/parents/.test(env.prompts['inventory:601'] || '') || !/--format=%P/.test(env.prompts['inventory:601'] || '')) fail('the inventory prompt does not ask for each commit\'s parent count from git log --format=%P')
  }

  // The closing-reference rule is land.sh's, row for row (#745). The script's copy was kept in step
  // with tools/land.sh by a comment alone, and when #578 widened land.sh's rule to every closing
  // keyword anywhere in a line and refused the owner/repo#n form, the copy still read only a Closes
  // at a line's start, so a `Fixes #n` no commit names passed the review and was refused at the
  // landing. fixtures/closing-references.json is the table both answer: tools/land_tests.py runs
  // land.sh against every row, and this runs the script end to end on every row, one pull request
  // each with its commits as one-parent commits. A row naming tickets stops its pull request at stage
  // closes naming exactly those, in order, with no other agent run; a row of the owner/repo#n form,
  // GH-n or a GitHub issue URL (#806, #1147) stops it naming that form and asking for Closes #n, and
  // a row of a link form beside a GitHub issue URL (#1147) stops it naming the keyword and its
  // bracket and asking the same; a row naming none is reviewed to its verdict.
  checks++
  {
    const table = path.join(here, 'fixtures', 'closing-references.json')
    let rows = []
    try { rows = JSON.parse(fs.readFileSync(table, 'utf8')).rows } catch (e) { fail(`the shared table ${table} did not read: ${e.message}`) }
    if (!Array.isArray(rows) || !rows.length) fail(`the shared table ${table} has no rows`)
    const C1 = sha('e')
    const SERVED = {}
    const numbers = rows.map((_, i) => 700 + i)
    rows.forEach((row, i) => {
      SERVED[numbers[i]] = pr(numbers[i], ['docs/z.md'], { description: row.description, commitMessages: row.commits.map((message) => ({ sha: C1, message, parents: 1 })) })
    })
    const env = run({ prs: numbers }, SERVED)
    const result = await execute(env)
    rows.forEach((row, i) => {
      const n = numbers[i]
      const r = resultOf(n, result)
      const what = `row ${i} (${row.why}) as PR ${n}`
      const refused = row.otherRepository || row.link
      const stops = row.otherRepository ? `closes: the description closes ${row.otherRepository}, the owner/repo#n form` : row.link ? `closes: the description closes through a link, ${row.link}, beside a GitHub issue URL` : row.unnamed.length ? `closes: the description closes ${row.unnamed.map((t) => '#' + t).join(', ')}, which` : ''
      if (stops) {
        if (r.outcome !== 'failed' || !String(r.stage).startsWith(stops)) fail(`${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected a stop beginning ${JSON.stringify(stops)}`)
        if (refused && !/Write Closes #n/.test(String(r.stage))) fail(`${what}: the stage ${JSON.stringify(r.stage)} does not ask for Closes #n`)
        const ran = env.calls.filter((c) => c.split(':')[1] === String(n) && !c.startsWith('inventory:'))
        if (ran.length) fail(`${what}: stopped at closes, but ${ran.join(', ')} ran`)
        if (env.posted.some((p) => p.n === n)) fail(`${what}: stopped at closes, but a comment was posted`)
      } else if (r.outcome === 'failed' || r.verdict !== 'merge') fail(`${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, verdict ${r.verdict}, expected a review that reaches its verdict`)
    })
  }

  // The return leads with one line per request (#294): the completion notice cuts the return short,
  // and on #287's runs the verdict and the mutation rows were past the cut. summary is the first
  // field, one line per pull request with its number, head, verdict, record URL, verified finding and
  // mutation counts, and the did-not-fail rows named; a halted run's summary is empty.
  checks++
  {
    const HEAD = '76704c5e1d2c3b4a5968778695a4b3c2d1e0f9a8'
    const SERVED = {
      301: pr(301, ['docs/z.md'], { head: HEAD, commits: [HEAD], statedHeads: [{ sha: 'ed8d063', quote: 'head `ed8d063`.' }] }),
      306: pr(306, ['tests/Platform.Registry.Tests/GuardsX.cs'], { candidates: [cand('GuardsX'), cand('GuardsY')] }),
      76: PRS[76],
    }
    const env = run({ prs: [301, 306, 76] }, SERVED, { mutate: { GuardsX: row('did-not-fail') } })
    const result = await execute(env)
    if (Object.keys(result)[0] !== 'summary') fail(`the return's first field is ${JSON.stringify(Object.keys(result)[0])}, expected summary`)
    const want = [
      `#301 ${HEAD} merge (recorded) https://github.com/o/r/pull/301#issuecomment-1: 1 verified finding(s), 0 mutation(s), did-not-fail: none`,
      `#306 ${sha('6')} hold (recorded) https://github.com/o/r/pull/306#issuecomment-1: 0 verified finding(s), 2 mutation(s), did-not-fail: GuardsX`,
      `#76 ${H76} merge (skipped) ${CLEARED_76.html_url}: 0 verified finding(s), 0 mutation(s), did-not-fail: none`,
    ]
    if (JSON.stringify(result.summary) !== JSON.stringify(want)) fail(`summary is ${JSON.stringify(result.summary, null, 1)}, expected ${JSON.stringify(want, null, 1)}`)
    // A pull request that fails names its stage where the verdict would be, and the head it read.
    const dead = run({ prs: [306] }, SERVED, { kill: { 'verdict:306': 'null' } })
    const r = await execute(dead)
    const line = (r.summary || [])[0] || ''
    if (!/^#306 6{40} - \(failed: verdict: the verdict agent returned nothing\) \(no record\): 0 verified finding\(s\), 2 mutation\(s\), did-not-fail: none$/.test(line)) fail(`a failed pull request's summary line is ${JSON.stringify(line)}`)
    // A halted run, a bad launch, a queue nobody could read or a script that is not origin/main's
    // (#687), leads with an empty summary.
    for (const [why, a, b] of [['a bad launch', { prs: [] }, {}], ['an unread queue', {}, { queue: 'null' }], ['a script that is not origin/main\'s', {}, { launch: { ...LAUNCH_OK, differs: true, behind: 1 } }]]) {
      const h = await execute(run(a, SERVED, b))
      if (Object.keys(h || {})[0] !== 'summary' || !Array.isArray(h.summary) || h.summary.length) fail(`${why} returns ${JSON.stringify(h)}, expected summary [] first`)
    }
  }

  // A ticket's change requests are spec sources (#434, #421 Q12): the Spec axis reads, for each issue
  // the pull request cites, the issues it is or was blocked by, and holds the diff to each one
  // labelled change-request, its body and its decision comment, open or closed, so the diff is held
  // to what was decided. The Standards axis is not sent there.
  checks++
  {
    const SERVED = { 434: pr(434, ['.claude/workflows/review-queue.js'], { cites: { planRow: '', issues: [434, 381], mergeSubject: '' } }) }
    const env = run({ prs: [434] }, SERVED)
    await execute(env)
    const spec = env.prompts['spec:434'] || ''
    for (const i of [434, 381]) if (!spec.includes(`cd ${env.repo} && gh issue view ${i} --json blockedBy`)) fail(`PR 434: the Spec prompt does not read the issues #${i} is blocked by`)
    if (!/labelled `change-request`/.test(spec)) fail('PR 434: the Spec prompt does not keep the blocking issues labelled change-request')
    if (!/open or closed/.test(spec)) fail('PR 434: the Spec prompt does not read a closed change request as well as an open one')
    if (!/its body and its decision comment/.test(spec) || !/`Decision:`/.test(spec)) fail('PR 434: the Spec prompt does not name each request\'s body and its Decision: comment as spec sources')
    if (!/what was decided/.test(spec)) fail('PR 434: the Spec prompt does not hold the diff to what the request\'s decision decided')
    if (/blockedBy/.test(env.prompts['standards:434'] || '')) fail('PR 434: the Standards prompt reads change requests, which are the Spec axis\'s sources')
  }

  // A held steering change is filed, not lost (#434, #411 Q5, #421 Q12). The Spec axis judges whether
  // the authority a steering change cites decides it; the citation itself is the steering check's,
  // so no prompt asks for a trailer to be read. A change it holds is a verified finding the author
  // takes out of the branch, and the verdict files it as a change-request issue blocking nothing,
  // after searching the open requests for its title; a request it cannot file is reported, since a
  // review keeps no pending-writes file (#421 Q11). The comment and the return name each one.
  checks++
  {
    const SERVED = { 435: pr(435, ['GLOSSARY.md'], { cites: { planRow: '', issues: [434], mergeSubject: '' } }) }
    const filed = [
      { title: 'Glossary: Held change', number: 501, found: false, error: '' },
      { title: 'Review guide: change requests as spec sources', number: 490, found: true, error: '' },
      { title: 'Agent guide: the done rule', number: 0, found: false, error: 'GitHub could not be reached' },
    ]
    const env = run({ prs: [435] }, SERVED, { verdict: 'hold', changeRequests: { 435: filed } })
    const result = await execute(env)
    const spec = env.prompts['spec:435'] || ''
    if (!/steering document/.test(spec) || !/whether the authority it cites decides this change/.test(spec)) fail('PR 435: the Spec prompt does not judge whether a steering change\'s cited authority decides it')
    const v = env.prompts['verdict:435'] || ''
    const search = v.indexOf(`cd ${env.repo} && gh issue list --state open --label change-request --search "<title> in:title"`)
    const create = v.indexOf(`cd ${env.repo} && gh issue create`)
    if (search < 0) fail('PR 435: the verdict prompt does not search the open change requests by title')
    if (create < 0) fail('PR 435: the verdict prompt does not file a held steering change as an issue')
    if (search >= 0 && create >= 0 && search > create) fail('PR 435: the verdict prompt files the request before it searches for one')
    const createLine = create >= 0 ? v.slice(create, v.indexOf('\n', create) < 0 ? undefined : v.indexOf('\n', create)) : ''
    if (!/--label change-request --label ready-for-human/.test(createLine)) fail('PR 435: the request is not filed labelled change-request and ready-for-human')
    if (/--blocking|--blocked-by/.test(v)) fail('PR 435: the held change\'s request blocks something, but it blocks nothing')
    if (!/--body-file -/.test(createLine)) fail('PR 435: the request body is not passed on stdin, so the review would write a file outside its OUTPUT FILE lines')
    if (!v.includes('**Raised by:** #435')) fail('PR 435: the request body does not say the review of #435 raised it')
    if (!/out of the branch/.test(v)) fail('PR 435: the verdict prompt does not say the held change comes out of the branch')
    if (!/file nothing/.test(v)) fail('PR 435: the verdict prompt files a second request when one with that title is open')
    for (const c of allPrompts) if (/trailer/i.test(c.prompt)) fail(`the ${c.label} prompt mentions a trailer; reading the citation is the steering check's (#411 Q5)`)
    const body = commentOf(env, 435)
    // The numbers are built, not written: a literal hash-number here is a citation the steering check
    // reads, and these name no issue of this repository.
    for (const want of ['## Change requests', `- #${filed[0].number} Glossary: Held change: filed, blocking nothing.`, `- #${filed[1].number} Review guide: change requests as spec sources: already open, nothing filed.`, '- Agent guide: the done rule: not filed: GitHub could not be reached.']) if (!body.includes(want)) fail(`PR 435: the comment lacks ${JSON.stringify(want)}`)
    if (JSON.stringify(resultOf(435, result).changeRequests) !== JSON.stringify(filed)) fail(`PR 435: the return's changeRequests are ${JSON.stringify(resultOf(435, result).changeRequests)}`)
    // A review that holds no steering change names no section for it.
    const quiet = run({ prs: [101] }, PRS)
    await execute(quiet)
    if (commentOf(quiet, 101).includes('## Change requests')) fail('PR 101: a review that filed no request carries a Change requests section')
  }

  // The edit rule (#109, Q164 of #286): every prompt that carries the house rules carries the amended
  // line verbatim, Edit and Write both, and no prompt still carries the Edit-only line it replaced.
  checks++
  {
    const EDIT_RULE = '- To change an existing file with Edit or Write, open it with the Read tool first in this session, not with `cat`, `head` or `sed -n`: for a file you will change, this rule overrides the auto-mode advice to read with Bash. Open it with Read again after anything else wrote it (a script, the check, a merge, `git`). Otherwise make the change with a short script written to a file under your scratch directory and run by its path. Edit and Write refuse a file not read since its last write: 16 calls went to that refusal on 2026-10-18 and 16 over the four launches from 2026-10-19 to 2026-10-21 (#109).'
    const housed = allPrompts.filter((c) => /(House|Read-only) rules \(/.test(c.prompt))
    if (!housed.length) fail('no prompt carries the house rules, so the edit-rule search read nothing')
    for (const c of housed) if (!c.prompt.includes(EDIT_RULE)) fail(`the ${c.label} prompt's house rules lack the edit rule of #109`)
    for (const c of allPrompts) if (/Change a file with Edit only after/.test(c.prompt)) fail(`the ${c.label} prompt still carries the Edit-only line #109 replaced`)
  }

  // The cache-directory rule (#943): on 2026-11-04 four 216 MB NuGet homes a review probe left under
  // .scratch/overnight/log/ were among the 1.64 GB of caches there, which tools/scratch_sweep.py's rule
  // 1 deletes. Every prompt carrying the house rules, the mutation runs that may run Terraform among
  // them, has one rule naming the three variables, the agent's own scratch directory (#1671) or $TMPDIR as their place, the
  // overnight log as where they never go, and rule 1 as the reason.
  checks++
  {
    const housed = allPrompts.filter((c) => /House rules \(/.test(c.prompt))
    if (!housed.length || !housed.some((c) => c.prompt.includes('terraform test'))) fail('#943: no prompt carries the house rules, or none of them runs Terraform, so the cache-directory rule search read nothing')
    for (const c of housed) {
      const rule = c.prompt.split('\n').filter((l) => l.startsWith('- ') && l.includes('`NUGET_PACKAGES`'))
      if (rule.length !== 1) { fail(`#943: the ${c.label} prompt has ${rule.length} rules naming NUGET_PACKAGES, not one`); continue }
      const r = rule[0]
      for (const want of ['`HOME`', '`NUGET_PACKAGES`', '`TF_PLUGIN_CACHE_DIR`']) if (!r.includes(want)) fail(`#943: the ${c.label} prompt's cache-directory rule does not name ${want}`)
      if (!/points it at a directory of its own under your scratch directory or `\$TMPDIR`/.test(r)) fail(`#943: the ${c.label} prompt's cache-directory rule does not put the directory under the agent's scratch directory or $TMPDIR`)
      if (!/never under \S*\/\.scratch\/overnight\/log\/ /.test(r)) fail(`#943: the ${c.label} prompt's cache-directory rule does not name .scratch/overnight/log/ as where it never goes`)
      if (!r.includes("tools/scratch_sweep.py's rule 1")) fail(`#943: the ${c.label} prompt's cache-directory rule does not name the sweep's rule 1 as its reason`)
    }
  }

  // An inventory of another pull request (#1671). On 2026-12-13 one inventory agent read another's gh
  // output, and an inventory naming a pull request other than the one it was asked about is refused at
  // the inventory, with both numbers, before any body, messages or review agent reads it: only the
  // launch and the inventory agent itself run.
  checks++
  {
    const asked = 1669
    const read = 1666
    const env = run({ prs: [asked] }, { [asked]: pr(asked, ['docs/x.md'], { number: read, reviews: [CLEARED_76] }) })
    const result = await execute(env)
    const r = resultOf(asked, result)
    const stage = String(r.stage || '')
    if (r.outcome !== 'failed') fail(`#1671: an inventory of #${read} returned for #${asked} gives outcome ${r.outcome}, expected failed`)
    if (!stage.startsWith('inventory')) fail(`#1671: the stage ${JSON.stringify(stage)} does not name the inventory`)
    for (const want of [asked, read]) if (!new RegExp(`#${want}(?!\\d)`).test(stage)) fail(`#1671: the stage ${JSON.stringify(stage)} does not name #${want}`)
    const after = env.calls.filter((c) => c !== 'launch' && c !== `inventory:${asked}`)
    if (after.length) fail(`#1671: agents ran after an inventory of another pull request: ${after.join(', ')}`)
    // The same pull request with its own number reaches its verdict, so the refusal is the number's,
    // and its run sends a body or messages agent, so their absence above is the refusal's doing.
    const same = run({ prs: [asked] }, { [asked]: pr(asked, ['docs/x.md'], { reviews: [CLEARED_76] }) })
    const ok = resultOf(asked, await execute(same))
    if (ok.outcome !== 'recorded') fail(`#1671: an inventory of #${asked} itself gives outcome ${ok.outcome} at ${JSON.stringify(ok.stage)}, expected recorded`)
    if (!same.calls.some((c) => c.startsWith(`inventory:${asked}:`))) fail(`#1671: the positive control sent no body or messages agent, so the refusal's run cannot show they were held back`)
  }

  // A script that is not origin/main's (#687; ADR-0026 decision 3: no launch runs a scriptPath from an
  // unlanded copy). The launch agent runs first and alone, and when repo's copy of the script differs
  // from origin/main's, or it cannot tell, the run halts before any other agent: summary [] first,
  // prs [], nothing posted, and a halted line starting `launch:` that names the fix the checkout's
  // state allows. Only a clean main behind origin/main is given the fast-forward.
  {
    const FF = 'merge --ff-only origin/main'
    const halts = [
      ['a clean main 84 behind', { differs: true, behind: 84 }, (h) => h.includes(FF) ? '' : `does not give the fast-forward ${FF}`],
      // Behind as well, so the edit's remedy must come first of the four, as the accepted draft orders them.
      ['an uncommitted edit of the script', { differs: true, scriptEdited: true, trackedChanges: true, behind: 5 },(h) => /uncommitted edit/.test(h) && !h.includes(FF) ? '' : 'does not name the uncommitted edit, or gives a fast-forward'],
      ['a checkout on task/x', { differs: true, branch: 'task/x', behind: 3 }, (h) => h.includes('task/x') && !h.includes(FF) ? '' : 'does not name task/x, or gives a fast-forward'],
      ['a main with tracked changes', { differs: true, trackedChanges: true, behind: 2 }, (h) => !h.includes(FF) ? '' : 'gives a fast-forward over tracked changes'],
      ['a main with a commit origin/main lacks', { differs: true, behind: 0 }, (h) => !h.includes(FF) ? '' : 'gives a fast-forward that cannot apply'],
      ['a launch agent that returns nothing', 'null', (h) => h.startsWith('launch: could not tell') ? '' : 'does not start "launch: could not tell"'],
      ['a launch agent that reports an error', { error: 'git fetch origin --tags: could not reach origin' }, (h) => h.startsWith('launch: could not tell') && h.includes('could not reach origin') ? '' : 'does not start "launch: could not tell" with the error'],
      ['a launch agent whose differs is no boolean', { differs: 'yes' }, (h) => h.startsWith('launch: could not tell') ? '' : 'does not start "launch: could not tell"'],
    ]
    for (const [what, launch, judge] of halts) {
      for (const a of [{}, { prs: [101, 102] }]) {
        checks++
        const env = run(a, PRS, { launch: launch === 'null' ? 'null' : { ...LAUNCH_OK, ...launch }, queue: { baseTip: sha('c'), prs: [{ number: 101, head: sha('1'), baseRef: 'main' }], error: '' } })
        const result = await execute(env)
        const how = `${what}${a.prs ? ', with a list' : ', from the queue'}`
        if (!result || Object.keys(result)[0] !== 'summary' || !Array.isArray(result.summary) || result.summary.length) { fail(`${how}: returns ${JSON.stringify(result)}, expected summary [] first`); continue }
        if (JSON.stringify(result.prs) !== '[]' || env.posted.length) fail(`${how}: prs ${JSON.stringify(result.prs)}, ${env.posted.length} comment(s); expected none`)
        if (JSON.stringify(env.calls) !== '["launch"]' || result.agents !== 1) fail(`${how}: agents ${JSON.stringify(env.calls)} (${result.agents} reported), expected the launch agent alone`)
        const h = String(result.halted || '')
        if (!h.startsWith('launch: ') || !h.endsWith('nothing was reviewed and nothing was posted')) fail(`${how}: halted ${JSON.stringify(h)}, expected a launch: line ending "nothing was reviewed and nothing was posted"`)
        if (h.includes('bad launch')) fail(`${how}: halted ${JSON.stringify(h)} says bad launch, which is an argument halt that started no agent`)
        if (!h.startsWith('launch: could not tell') && !h.includes(`${env.repo}/.claude/workflows/review-queue.js`)) fail(`${how}: halted ${JSON.stringify(h)} does not name repo's script`)
        const wrong = judge(h)
        if (wrong) fail(`${how}: halted ${JSON.stringify(h)} ${wrong}`)
        if (result.date !== '2026-10-21' || result.logDir !== `${env.repo}/.scratch/review-queue/log/2026-10-21` || JSON.stringify(result.headMoved) !== '[]') fail(`${how}: date ${result.date}, logDir ${result.logDir}, headMoved ${JSON.stringify(result.headMoved)}`)
      }
    }
    // The launch agent's reading is the run's base tip, whatever the queue or an inventory read
    // after it. A halted run returns the tip the launch agent read, and "" for an unread one.
    checks++
    {
      const env = run({ prs: [101] }, PRS, { launch: { ...LAUNCH_OK, baseTip: sha('7') } })
      const result = await execute(env)
      if (result.baseTip !== sha('7')) fail(`a launch agent that read origin/main at ${sha('7')}: baseTip ${result.baseTip}, expected the launch agent's`)
      const read = await execute(run({ prs: [101] }, PRS, { launch: { ...LAUNCH_OK, baseTip: sha('7'), differs: true, behind: 1 } }))
      if (read.baseTip !== sha('7')) fail(`a halted run whose launch agent read origin/main at ${sha('7')}: baseTip ${JSON.stringify(read.baseTip)}, expected the launch agent's`)
      const halted = await execute(run({ prs: [101] }, PRS, { launch: { ...LAUNCH_OK, baseTip: 'not a sha', error: 'rev-parse failed' } }))
      if (halted.baseTip !== '') fail(`a launch agent that read no sha: baseTip ${JSON.stringify(halted.baseTip)}, expected ""`)
    }
    // With a list, every pipeline starts at once, so only an agent run before them all can stop the
    // axes: the launch agent is the first call, and every inventory comes after it ends.
    checks++
    {
      const WIDE3 = { 301: pr(301, ['docs/a.md']), 302: pr(302, ['docs/b.md']), 303: pr(303, ['docs/c.md']) }
      const env = run({ prs: [301, 302, 303], maxParallel: 5 }, WIDE3)
      await execute(env)
      const ended = env.events.indexOf('end launch')
      if (env.calls[0] !== 'launch') fail(`three pull requests: the first agent is ${env.calls[0]}, expected launch`)
      if (ended < 0 || env.events.some((e, i) => e.startsWith('start inventory:') && i < ended)) fail(`three pull requests: an inventory started before the launch agent ended: ${env.events.join(', ')}`)
    }
    // The launch prompt reads and reports: it compares repo's script with origin/main's, reads the
    // checkout's state, carries the house rules, and moves nothing.
    checks++
    {
      const env = run({ prs: [101] }, PRS)
      await execute(env)
      const p = env.prompts.launch || ''
      // The fetch is held to step 1, before origin/main is read: HOUSE names the same command, so a
      // bare search for it would pass with the step's fetch gone (#687, Q7: an unfetched tip proves nothing).
      for (const want of [`1. \`git -C ${env.repo} fetch origin --tags\`, then baseTip = \`git -C ${env.repo} rev-parse origin/main\``,`git -C ${env.repo} diff --quiet origin/main -- .claude/workflows/review-queue.js`, `git -C ${env.repo} symbolic-ref --short -q HEAD`, `git -C ${env.repo} rev-list --count HEAD..origin/main`, `git -C ${env.repo} status --porcelain --untracked-files=no`, `git -C ${env.repo} diff --quiet HEAD -- .claude/workflows/review-queue.js`, `OUTPUT FILE: ${env.repo}/.scratch/review-queue/log/2026-10-21/launch.json`, 'House rules (']) if (!p.includes(want)) fail(`the launch prompt lacks ${JSON.stringify(want)}`)
      if (/merge --ff-only|git -C \S+ (checkout|switch|reset|pull)\b/.test(p)) fail('the launch prompt moves the checkout')
    }
  }

  // #796's history (#1018): six record comments of 11 to 21 KB, which the inventory agent would not
  // copy into one return. On 2026-11-04 it returned stand-ins for bodies 2 to 6 and the review failed
  // at inventory, twice. The inventory now reports each entry's bytes, tail and whether it carries a record,
  // and each record-bearing body comes back from an agent of its own. Each body here runs about 20 KB,
  // ends in an astral character as a posted comment does, holds others that are not ASCII, and holds a record of an earlier head, two
  // follow-up rows and two did-not-fail mutation rows; the latest record holds. Every record, row and
  // held test must reach the parsers, through one body agent per record and none for the human's
  // comment or the approval beside them.
  const H796 = sha('7')
  const F796 = sha('8')
  const U796 = (i) => `https://github.com/adammedford/spa-platform/pull/796#issuecomment-66${i}`
  const OLD796 = ['1', '2', '3', '4', '5', 'e'].map((c) => sha(c))
  const body796 = (i) => [
    `## Réview \u{1F50E} of ${OLD796[i]}`, '',
    ...Array.from({ length: 160 }, (_, k) => `Finding ${i}.${k}: the axis read the diff and the guide, and what it found stands as written in this paragraph of the record.`), '',
    '## Follow-ups', '', '| Finding | Axis | Where | First carried by |', '| --- | --- | --- | --- |',
    `| Follow-up ${i}a carried by record ${i} | Standards | src/a${i}.cs | this record |`,
    `| Follow-up ${i}b carried by record ${i} | Spec | docs/b${i}.md | this record |`, '',
    '## Mutations', '', '| Test | What was broken | Failed of total | Result | Log file |', '| --- | --- | --- | --- | --- |',
    `| Held${i}a | broke what Held${i}a guards | 0 of 10 | did-not-fail | /log/mutation-${i}a.txt |`,
    `| Held${i}b | broke what Held${i}b guards | 0 of 10 | did-not-fail | /log/mutation-${i}b.txt |`, '',
    `Reviewed ${OLD796[i]} against ${F796}: hold`, '', '\u{1F916} Generated with [Claude Code](https://claude.com/claude-code)',
  ].join('\n')
  const RECORDS796 = Array.from({ length: 6 }, (_, i) => ({ author_association: 'OWNER', created_at: `2026-11-04T1${i}:00:00Z`, html_url: U796(i), body: body796(i) }))
  const HUMAN796 = { author_association: 'OWNER', created_at: '2026-11-04T09:00:00Z', html_url: U796('h'), body: 'Rebased onto main; please review again.' }
  const APPROVAL796 = { state: 'APPROVED', author_association: 'OWNER', submitted_at: '2026-11-04T09:30:00Z', html_url: 'https://github.com/adammedford/spa-platform/pull/796#pullrequestreview-1', body: `Reviewed ${OLD796[0]} against ${F796}: merge` }
  const SERVED796 = { 796: pr(796, ['.claude/workflows/review-queue.js'], { head: H796, forkPoint: F796, commits: [H796], comments: [HUMAN796, ...RECORDS796], reviews: [APPROVAL796] }) }
  const CARRIED796 = RECORDS796.flatMap((_, i) => ['a', 'b'].map((x) => ({ axis: x === 'a' ? 'Standards' : 'Spec', title: `Follow-up ${i}${x} carried by record ${i}`, where: x === 'a' ? `src/a${i}.cs` : `docs/b${i}.md`, failsOn: `Input ${i}${x} gives the wrong result.`, ticket: '', firstCarried: '' })))
  const HELD796 = RECORDS796.flatMap((_, i) => [`Held${i}a`, `Held${i}b`])
  checks++
  {
    const sizes = RECORDS796.map((r) => Buffer.byteLength(r.body))
    if (sizes.some((b) => b < 19000 || b > 22000)) fail(`#796's shape: the record bodies run ${sizes.join(', ')} bytes, expected about 20 KB each`)
    env = run({ prs: [796], maxMutationsPerPr: 20 }, SERVED796, { followUps: { 796: CARRIED796 } })
    result = await execute(env)
    const r = resultOf(796, result)
    if (r.outcome !== 'recorded') fail(`#796's shape: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded`)
    const bodies = env.calls.filter((c) => /^inventory:796:body:/.test(c))
    if (bodies.length !== 6) fail(`#796's shape: ${bodies.length} body agent(s) ran (${bodies.join(', ')}), expected one per record comment, 6, and none for the human's comment or the approval`)
    if (JSON.stringify(r.earlierRecords) !== JSON.stringify(RECORDS796.map((x) => x.html_url))) fail(`#796's shape: recordsOf read ${JSON.stringify(r.earlierRecords)}, expected the six records ${JSON.stringify(RECORDS796.map((x) => x.html_url))}`)
    const want = CARRIED796.map((f, k) => ({ axis: f.axis, title: f.title, where: f.where, firstCarried: RECORDS796[Math.floor(k / 2)].html_url, failsOn: f.failsOn }))
    if (JSON.stringify(r.followUps) !== JSON.stringify(want)) fail(`#796's shape: followUpsOf gave ${JSON.stringify(r.followUps.map((f) => f.firstCarried))}, expected each of the twelve rows first carried by its own record`)
    const mutated = env.mutations.filter((m) => m.n === 796).map((m) => m.test)
    const missing = HELD796.filter((t) => !mutated.includes(t))
    if (missing.length) fail(`#796's shape: mutationTableOf lost the held row(s) ${missing.join(', ')}; mutated ${JSON.stringify(mutated)}`)
    for (const b of bodies) {
      const p = env.prompts[b] || ''
      const id = ghEndpoint(p).split('/').pop()
      for (const w of [`gh api repos/{owner}/{repo}/issues/comments/${id} --jq `, `OUTPUT FILE: ${env.repo}/.scratch/review-queue/log/2026-10-21/pr-796/body-${id}.json`]) if (!p.includes(w)) fail(`#796's shape: the body prompt ${b} lacks ${JSON.stringify(w)}`)
    }
    const inv = env.prompts['inventory:796'] || ''
    if (/Copy bodies byte for byte/.test(inv) || !inv.includes('test("Reviewed [0-9a-f]{40} against [0-9a-f]{40}: (merge|hold)")')) fail('#796\'s shape: the inventory prompt still asks for the bodies, or not for each entry\'s record flag through jq')
  }

  // A body that comes back other than whole fails the review at the inventory (#1018), with a stage
  // naming its URL, and never reads as a record with fewer rows: a stand-in that keeps the record line
  // but drops the tables, as #796's inventory wrote them, a body one character long or short, an
  // agent that returns nothing, one that cannot reach gh, and one that says its whole copy is in
  // doubt. Nothing runs after the inventory, so no record is posted.
  checks++
  {
    const target = RECORDS796[3].html_url
    const cases = {
      'a stand-in': (b) => `[Stand-in: the body of ${target}, 20.6 KB, is in inventory.json]\n\nReviewed ${OLD796[3]} against ${F796}: hold`,
      'one character short': (b) => b.replace(/[^ \t\r\n]([ \t\r\n]*)$/, '$1'),
      'one character long': (b) => b.replace(/[ \t\r\n]*$/, (w) => 'x' + w),
      'nothing returned': 'null',
      'gh unreachable': { error: 'gh could not reach api.github.com' },
      'whole beside an error': { error: 'gh served the comment twice, and the copies differ', whole: true },
    }
    for (const [what, b] of Object.entries(cases)) {
      env = run({ prs: [796], maxMutationsPerPr: 20 }, SERVED796, { followUps: { 796: CARRIED796 }, bodies: { [target]: b } })
      result = await execute(env)
      const r = resultOf(796, result)
      if (r.outcome !== 'failed' || !String(r.stage).startsWith('inventory: ') || !String(r.stage).includes(target)) fail(`a body ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected failed at the inventory naming ${target}`)
      const after = env.calls.filter((c) => !c.startsWith('inventory:') && c !== 'launch')
      if (after.length || env.posted.length) fail(`a body ${what}: ${after.join(', ') || 'nothing'} ran after the inventory and ${env.posted.length} comment(s) were posted, expected none`)
      if (r.recordUrl || r.verdict) fail(`a body ${what}: verdict ${JSON.stringify(r.verdict)} with record ${JSON.stringify(r.recordUrl)}, expected none`)
    }
  }

  // A body agent that throws fails the review at the inventory like one that returns nothing, with a
  // stage naming the body's URL beside the first line of what was thrown (#1076). The review of #1021
  // read the message as the harness's own, which need not name the URL, so these name none. Without
  // the script's catch, the strict parallel() stub carries the throw to review()'s catch, whose stage
  // names no body, which is how each case goes red here.
  checks++
  {
    const target = RECORDS796[3].html_url
    const cases = {
      'an Error': { thrown: new Error('the agent was killed\n    at agent (harness.js:1:1)'), says: 'the agent was killed', hides: 'harness.js' },
      'a bare string': { thrown: 'budget exhausted', says: 'budget exhausted' },
    }
    for (const [what, { thrown, says, hides }] of Object.entries(cases)) {
      env = run({ prs: [796], maxMutationsPerPr: 20 }, SERVED796, { followUps: { 796: CARRIED796 }, bodies: { [target]: { throws: thrown } } })
      result = await execute(env)
      const r = resultOf(796, result)
      const stage = String(r.stage)
      if (r.outcome !== 'failed' || !stage.startsWith('inventory: ') || !stage.includes(target)) fail(`a body agent throwing ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected failed at the inventory naming ${target}`)
      if (!stage.includes(says)) fail(`a body agent throwing ${what}: stage ${JSON.stringify(r.stage)}, expected it to carry ${JSON.stringify(says)}`)
      if (hides && stage.includes(hides)) fail(`a body agent throwing ${what}: stage ${JSON.stringify(r.stage)} carries more than the first line`)
      const after = env.calls.filter((c) => !c.startsWith('inventory:') && c !== 'launch')
      if (after.length || env.posted.length) fail(`a body agent throwing ${what}: ${after.join(', ') || 'nothing'} ran after the inventory and ${env.posted.length} comment(s) were posted, expected none`)
      if (r.recordUrl || r.verdict) fail(`a body agent throwing ${what}: verdict ${JSON.stringify(r.verdict)} with record ${JSON.stringify(r.recordUrl)}, expected none`)
    }
  }

  // A body whose return differs from it only in newlines at its end is whole (#1030): on 2026-11-05
  // one of #796's body agents returned a record without its final newline, which its file kept, and
  // the review failed at the inventory. The index counts those newlines, and the verified read sets a
  // returned body's to that count (#1694 Q1), so a body returned whole with its final newline, without
  // it, or with one added, is read once, and its record, follow-up rows and held mutation rows reach the parsers as from the whole
  // body. The target here ends in a newline, as the live records on #796 do.
  checks++
  {
    const RECORDS_NL = RECORDS796.map((r, i) => (i === 3 ? { ...r, body: r.body + '\n' } : r))
    const SERVED_NL = { 796: { ...SERVED796[796], comments: [HUMAN796, ...RECORDS_NL] } }
    const target = RECORDS_NL[3].html_url
    const cases = {
      'whole, ending in its newline': (b) => b,
      'without its final newline': (b) => b.replace(/\n$/, ''),
      'with a newline added': (b) => b + '\n',
    }
    for (const [what, b] of Object.entries(cases)) {
      if (what !== 'whole, ending in its newline' && b(RECORDS_NL[3].body) === RECORDS_NL[3].body) fail(`a body ${what}: the fixture body is unchanged by the case, so it tests nothing`)
      env = run({ prs: [796], maxMutationsPerPr: 20 }, SERVED_NL, { followUps: { 796: CARRIED796 }, bodies: { [target]: b } })
      result = await execute(env)
      const r = resultOf(796, result)
      if (env.bodyReads.get(target) !== 1) fail(`a body returned ${what}: read ${env.bodyReads.get(target)} time(s), expected 1, since the index's count restores it`)
      if (r.outcome !== 'recorded') fail(`a body returned ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded`)
      if ((r.earlierRecords || []).length !== RECORDS796.length) fail(`a body returned ${what}: ${(r.earlierRecords || []).length} earlier record(s) read, expected ${RECORDS796.length}`)
      const want = CARRIED796.map((f, k) => ({ axis: f.axis, title: f.title, where: f.where, firstCarried: RECORDS796[Math.floor(k / 2)].html_url, failsOn: f.failsOn }))
      if (JSON.stringify(r.followUps) !== JSON.stringify(want)) fail(`a body returned ${what}: followUpsOf gave ${(r.followUps || []).length} row(s), expected the twelve each record carries`)
      const mutated = env.mutations.filter((m) => m.n === 796).map((m) => m.test)
      const missing = HELD796.filter((t) => !mutated.includes(t))
      if (missing.length) fail(`a body returned ${what}: mutationTableOf lost the held row(s) ${missing.join(', ')}`)
    }
  }

  // A copy short or long is read again by a fresh agent (#1423). On #1421 a 13,718-character record
  // came back as 10,587 characters in one run and as 13,724 in the next, and neither run got past the
  // inventory. A first read short, or long, and a second read whole is taken: the review is recorded,
  // every record, follow-up row and held row read as from a first read whole, and the body read
  // exactly twice, the second time under a label and an OUTPUT FILE of its own, the other five bodies
  // once each. A body that never comes back whole fails at the inventory naming its URL, after
  // exactly three reads, the bound the script sets, and never after one.
  checks++
  {
    const target = RECORDS796[3].html_url
    const short = (b) => Array.from(b).slice(0, Math.floor(Array.from(b).length * 10587 / 13718)).join('')
    const long = (b) => `${b}xxxxxx`
    const cases = { 'short, then whole': [short, (b) => b], 'long, then whole': [long, (b) => b] }
    for (const [what, reads] of Object.entries(cases)) {
      env = run({ prs: [796], maxMutationsPerPr: 20 }, SERVED796, { followUps: { 796: CARRIED796 }, bodies: { [target]: reads } })
      result = await execute(env)
      const r = resultOf(796, result)
      if (r.outcome !== 'recorded') fail(`#1423 a body read ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded`)
      if (env.bodyReads.get(target) !== 2) fail(`#1423 a body read ${what}: read ${env.bodyReads.get(target)} time(s), expected 2`)
      const others = RECORDS796.filter((x) => x.html_url !== target).map((x) => env.bodyReads.get(x.html_url))
      if (others.some((k) => k !== 1)) fail(`#1423 a body read ${what}: the other bodies were read ${JSON.stringify(others)} times, expected once each`)
      if ((r.earlierRecords || []).length !== RECORDS796.length) fail(`#1423 a body read ${what}: ${(r.earlierRecords || []).length} earlier record(s) read, expected ${RECORDS796.length}`)
      const want = CARRIED796.map((f, k) => ({ axis: f.axis, title: f.title, where: f.where, firstCarried: RECORDS796[Math.floor(k / 2)].html_url, failsOn: f.failsOn }))
      if (JSON.stringify(r.followUps) !== JSON.stringify(want)) fail(`#1423 a body read ${what}: followUpsOf gave ${(r.followUps || []).length} row(s), expected the twelve each record carries`)
      const mutated = env.mutations.filter((m) => m.n === 796).map((m) => m.test)
      const missing = HELD796.filter((t) => !mutated.includes(t))
      if (missing.length) fail(`#1423 a body read ${what}: mutationTableOf lost the held row(s) ${missing.join(', ')}`)
      const again = env.calls.filter((c) => /^inventory:796:body:\d+-retry1$/.test(c))
      if (again.length !== 1) fail(`#1423 a body read ${what}: second-read agents ${JSON.stringify(again)}, expected one`)
      const p = env.prompts[again[0]] || ''
      const id = ghEndpoint(p).split('/').pop()
      if (!p.includes(`OUTPUT FILE: ${env.repo}/.scratch/review-queue/log/2026-10-21/pr-796/body-${id}-read-2.json`) || !p.includes('This is read 2')) fail(`#1423 a body read ${what}: the second read's prompt names no file of its own or does not say it is read 2`)
    }
    const never = { 'short every time': short, 'long every time': long, 'short, long, short': [short, long, short] }
    for (const [what, b] of Object.entries(never)) {
      env = run({ prs: [796], maxMutationsPerPr: 20 }, SERVED796, { followUps: { 796: CARRIED796 }, bodies: { [target]: b } })
      result = await execute(env)
      const r = resultOf(796, result)
      if (r.outcome !== 'failed' || !String(r.stage).startsWith('inventory: ') || !String(r.stage).includes(target)) fail(`#1423 a body ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected failed at the inventory naming ${target}`)
      if (env.bodyReads.get(target) !== 3) fail(`#1423 a body ${what}: read ${env.bodyReads.get(target)} time(s) before failing, expected the bound, 3`)
      const after = env.calls.filter((c) => !c.startsWith('inventory:') && c !== 'launch')
      if (after.length || env.posted.length) fail(`#1423 a body ${what}: ${after.join(', ') || 'nothing'} ran after the inventory and ${env.posted.length} comment(s) were posted, expected none`)
    }
  }

  // A read whose agent returns an error is read again, as a short copy is (#1522). On 2026-11-24 the
  // body agent for #1521's 10,043-character record wrote its OUTPUT FILE whole and returned
  // {"body":"FILE","error":"PLACEHOLDER"}, and the review failed at the inventory. A first read that
  // returns that stand-in, nothing, or throws, and a second read whole, is taken: the review is
  // recorded and the body read exactly twice, the second prompt naming no count the first never had.
  // A body that errors on every read fails at the inventory after the bound, its reason naming the
  // URL and the last read's error.
  checks++
  {
    const target = RECORDS796[3].html_url
    const firsts = {
      'a stand-in error': { error: 'PLACEHOLDER', standIn: 'FILE' },
      'nothing': 'null',
      'a throw': { throws: new Error('the agent was killed') },
    }
    for (const [what, first] of Object.entries(firsts)) {
      env = run({ prs: [796], maxMutationsPerPr: 20 }, SERVED796, { followUps: { 796: CARRIED796 }, bodies: { [target]: [first, (b) => b] } })
      result = await execute(env)
      const r = resultOf(796, result)
      if (r.outcome !== 'recorded') fail(`#1522 a body whose first read returns ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded`)
      if (env.bodyReads.get(target) !== 2) fail(`#1522 a body whose first read returns ${what}: read ${env.bodyReads.get(target)} time(s), expected 2`)
      const again = env.calls.filter((c) => /^inventory:796:body:\d+-retry1$/.test(c))
      const p = env.prompts[again[0]] || ''
      if (again.length !== 1 || !p.includes('This is read 2') || /\d+ bytes returned/.test(p)) fail(`#1522 a body whose first read returns ${what}: second-read agents ${JSON.stringify(again)}, expected one whose prompt says it is read 2 and names no count of a copy`)
    }
    env = run({ prs: [796], maxMutationsPerPr: 20 }, SERVED796, { followUps: { 796: CARRIED796 }, bodies: { [target]: [{ error: 'PLACEHOLDER', standIn: 'FILE' }, { error: 'gh: HTTP 502' }] } })
    result = await execute(env)
    const r = resultOf(796, result)
    const stage = String(r.stage)
    if (r.outcome !== 'failed' || !stage.startsWith('inventory: ') || !stage.includes(target) || !stage.includes('gh: HTTP 502')) fail(`#1522 a body that errors on every read: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected failed at the inventory naming ${target} and the last read's error`)
    if (env.bodyReads.get(target) !== 3) fail(`#1522 a body that errors on every read: read ${env.bodyReads.get(target)} time(s) before failing, expected the bound, 3`)
    const after = env.calls.filter((c) => !c.startsWith('inventory:') && c !== 'launch')
    if (after.length || env.posted.length) fail(`#1522 a body that errors on every read: ${after.join(', ') || 'nothing'} ran after the inventory and ${env.posted.length} comment(s) were posted, expected none`)
  }

  // Of the whitespace a body ends in, the index's count gives back newlines and nothing else (#1072, narrowed
  // by #1694 Q1). Each tail below reaches the script as a body ending in it, on a comment and on a COMMENTED
  // review, since each list has a --jq of its own. A body returned whole is read once whatever its tail. One
  // returned without its tail is read once when the tail is newlines; any other is a fault, read again and
  // taken from a whole second read, and one that never comes back whole fails the review naming its URL.
  checks++
  {
    const RESTORED = ['\n', '\n\n']
    const FAULTS = [' ', '\t', '\r', ' \n', '\r\n', ' \t\r\n', '\f', '\v', '\u00a0', '\u2028', '\ufeff']
    const last = RECORDS796.length - 1
    const earlier = RECORDS796.slice(0, last)
    const url = RECORDS796[last].html_url
    const servedWith = (tail, onReview) => {
      const record = { ...RECORDS796[last], body: RECORDS796[last].body + tail }
      return { 796: { ...SERVED796[796], ...(onReview
        ? { comments: [HUMAN796, ...earlier], reviews: [APPROVAL796, { ...record, state: 'COMMENTED', submitted_at: record.created_at }] }
        : { comments: [HUMAN796, ...earlier, record] }) } }
    }
    const reviewed = async (tail, onReview, returned) => {
      env = run({ prs: [796], maxMutationsPerPr: 20 }, servedWith(tail, onReview), { followUps: { 796: CARRIED796 }, bodies: { [url]: returned } })
      return resultOf(796, await execute(env))
    }
    const whole = (b) => b
    for (const tail of [...RESTORED, ...FAULTS]) {
      const cutTail = (b) => b.slice(0, -tail.length)
      const reads = RESTORED.includes(tail) ? 1 : 2
      for (const onReview of [false, true]) {
        const on = `a body ending in ${JSON.stringify(tail)} on a ${onReview ? 'review' : 'comment'}`
        let r = await reviewed(tail, onReview, whole)
        if (r.outcome !== 'recorded' || (r.earlierRecords || []).length !== RECORDS796.length || env.bodyReads.get(url) !== 1) fail(`${on}, returned whole: outcome ${r.outcome} at ${JSON.stringify(r.stage)} after ${env.bodyReads.get(url)} read(s), expected recorded after 1`)
        r = await reviewed(tail, onReview, [cutTail, whole])
        if (r.outcome !== 'recorded' || env.bodyReads.get(url) !== reads) fail(`${on}, returned without it and then whole: outcome ${r.outcome} at ${JSON.stringify(r.stage)} after ${env.bodyReads.get(url)} read(s), expected recorded after ${reads}`)
      }
      if (RESTORED.includes(tail)) continue
      const r = await reviewed(tail, false, cutTail)
      if (r.outcome !== 'failed' || !String(r.stage).startsWith('inventory: ') || !String(r.stage).includes(url) || env.bodyReads.get(url) !== 3) fail(`a body returned without its tail ${JSON.stringify(tail)} every time: outcome ${r.outcome} at ${JSON.stringify(r.stage)} after ${env.bodyReads.get(url)} read(s), expected failed at the inventory naming ${url} after 3`)
    }
  }

  // The verified read's fault table (#1694), played through whole runs for the record bodies, its one
  // caller here. Each row bends the first read of one body, and a whole second read is reviewed, that body
  // read twice and the other five once. The same row on every read fails the review at the inventory after
  // three reads, naming the body and its last fault, with nothing run or posted after. A row with no fault
  // is taken from the first read. The body ends in a space and two newlines.
  checks++
  {
    const target = { ...RECORDS796[3], body: `${RECORDS796[3].body} \n\n` }
    const url = target.html_url
    const served = { 796: { ...SERVED796[796], comments: [HUMAN796, ...RECORDS796.map((x, i) => (i === 3 ? target : x))] } }
    const size = Buffer.byteLength(target.body, 'utf8')
    const COUNT = /^\d+ bytes returned, (\d+ with its trailing newlines set to the index's 2, )?(\d+) in the index$/
    const HEAD = /^its first characters differ from the index$/
    const swap = (from, to) => (b) => { if (!b.includes(from)) fail(`#1694: the fault table's body holds no ${JSON.stringify(from)}`); return b.replace(from, to) }
    // [row, the answer, the last fault named on every read, or null for no fault]
    const ROWS = [
      ['nothing', 'null', /^returned nothing$/],
      ['a throw', { throws: new Error('the session ended') }, /^threw: the session ended$/],
      ['an error', { error: 'HTTP 502 from gh' }, /^returned an error: HTTP 502 from gh$/],
      ['the whole body beside an error', { error: 'the copy is in doubt', whole: true }, /^returned an error: the copy is in doubt$/],
      ['empty but well-formed', 'empty', /^returned no item and no error$/],
      ['the key left out, another in its place', 'leftout', /^was left out of the return$/],
      ['a stand-in for the text', () => 'FILE', COUNT],
      ['a short text', (b) => b.slice(0, 9000), COUNT],
      ['a long text', (b) => `${b}xxxxxx`, COUNT],
      ['a dropped trailing space', (b) => b.replace(/ (\n*)$/, '$1'), COUNT],
      // The same number of code points, and other bytes: an ASCII letter for an astral character.
      ['a character of other bytes', swap('\u{1F916}', 'x'), COUNT],
      // The same bytes, and other first characters.
      ['other first characters', swap('## R', '## Q'), HEAD],
      ['a key not asked for beside it', 'stranger', null],
      ['a short tail', (b) => b.replace(/\n+$/, ''), null],
    ]
    const others = () => RECORDS796.filter((x) => x.html_url !== url).map((x) => env.bodyReads.get(x.html_url))
    const reviewed = async (answers, more = {}) => {
      env = run({ prs: [796], maxMutationsPerPr: 20 }, served, { followUps: { 796: CARRIED796 }, bodies: { [url]: answers }, ...more })
      return resultOf(796, await execute(env))
    }
    // The faults the stage names, each body's after its URL.
    const faultOf = (r, u) => (new RegExp(`the body of ${u.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} was not read whole: (.*?), on the last of 3 reads(?=;)`).exec(String(r.stage)) || [])[1] || ''
    const stoppedAt = (r) => r.outcome === 'failed' && String(r.stage).startsWith('inventory: ') && !env.posted.length && !env.calls.some((c) => !c.startsWith('inventory:') && c !== 'launch')
    for (const [row, answer, named] of ROWS) {
      const once = await reviewed([answer, (b) => b])
      if (once.outcome !== 'recorded' || (once.earlierRecords || []).length !== 6 || (once.followUps || []).length !== 12) fail(`#1694 ${row}, on the first read: outcome ${once.outcome} at ${JSON.stringify(once.stage)} with ${(once.earlierRecords || []).length} record(s) and ${(once.followUps || []).length} follow-up(s), expected recorded with 6 and 12`)
      if (env.bodyReads.get(url) !== (named ? 2 : 1) || others().some((k) => k !== 1)) fail(`#1694 ${row}, on the first read: the body was read ${env.bodyReads.get(url)} time(s) and the others ${others().join(', ')}, expected ${named ? 2 : 1} and once each`)
      if (!named) continue
      const always = await reviewed(answer)
      if (!stoppedAt(always)) fail(`#1694 ${row}, on every read: outcome ${always.outcome} at ${JSON.stringify(always.stage)}, expected failed at the inventory with nothing run or posted after`)
      const fault = faultOf(always, url)
      if (!named.test(fault) || (named === COUNT && Number(COUNT.exec(fault)[2]) !== size)) fail(`#1694 ${row}, on every read: the stage does not name ${url} with its last fault and its ${size} bytes: ${JSON.stringify(always.stage)}`)
      if (env.bodyReads.get(url) !== 3 || others().some((k) => k !== 1)) fail(`#1694 ${row}, on every read: the body was read ${env.bodyReads.get(url)} time(s) and the others ${others().join(', ')}, expected 3 and once each`)
    }
    // Two bodies unread are each named with their own last fault.
    {
      const second = RECORDS796[5].html_url
      const r = await reviewed('null', { bodies: { [url]: 'empty', [second]: [() => 'FILE', 'null'] } })
      if (!stoppedAt(r) || faultOf(r, url) !== 'returned no item and no error' || faultOf(r, second) !== 'returned nothing') fail(`#1694: two bodies unread are not each named with their last fault: ${JSON.stringify(r.stage)}`)
    }
    // An index entry no reader could be held to stops the review before any body is read: bytes or a tail
    // that is no count from 0 to the bytes, or no first characters beside a record flag.
    for (const [what, bend] of Object.entries({
      'no bytes': (e) => { const { bytes: _, ...rest } = e; return rest },
      'a negative tail': (e) => ({ ...e, tail: -1 }),
      'a tail past its bytes': (e) => ({ ...e, tail: e.bytes + 1 }),
      'no first characters': (e) => ({ ...e, head: '' }),
      'no id': (e) => ({ ...e, id: 0 }),
    })) {
      const r = await reviewed((b) => b, { index: { [url]: bend } })
      if (!stoppedAt(r) || !String(r.stage).includes(url) || env.bodyReads.size) fail(`#1694 an index entry with ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)} after ${env.bodyReads.size} bod(ies) read, expected failed at the inventory naming ${url} with none read`)
    }
  }

  // What the inventory's two --jq programs and the body prompt's print, run by jq on GitHub's own shape:
  // bytes counted in UTF-8 and not in characters, the newlines at the end and no other whitespace, the
  // record flag, and the first 200 characters of a flagged body alone, an astral character counted once.
  // A body of null, as GitHub gives an empty review's, is an empty one.
  checks++
  {
    env = run({ prs: [796], maxMutationsPerPr: 20 }, SERVED796, { followUps: { 796: CARRIED796 } })
    await execute(env)
    const LINE = `Reviewed ${sha('1')} against ${sha('2')}: hold`   // 104 characters
    const flagged = `\u00e9\u{1F916}${'x'.repeat(300)}\n${LINE} \n\n`
    const from = [flagged, 'Plain \u00e9.\r\n', null, '\n\n'].map((body, i) => ({ id: i + 1, html_url: `u${i + 1}`, author_association: 'OWNER', state: 'COMMENTED', created_at: 'c', submitted_at: 's', body, user: { login: 'someone' } }))
    const wants = [
      { bytes: 2 + 4 + 300 + 1 + 104 + 3, tail: 2, record: true, head: `\u00e9\u{1F916}${'x'.repeat(198)}` },
      { bytes: 11, tail: 1, record: false, head: '' },
      { bytes: 0, tail: 0, record: false, head: '' },
      { bytes: 2, tail: 2, record: false, head: '' },
    ]
    const programOf = (prompt, at) => (new RegExp(`${at} --jq '([^']*)'`).exec(prompt) || [])[1] || 'empty'
    const inv = env.prompts['inventory:796'] || ''
    for (const [list, at, only] of [['comments', 'issues/796/comments', { created_at: 'c' }], ['reviews', 'pulls/796/reviews', { state: 'COMMENTED', submitted_at: 's' }]]) {
      const printed = jqLines(programOf(inv, at), from)
      const keyed = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)))
      wants.forEach((w, i) => {
        const want = { id: i + 1, author_association: 'OWNER', html_url: `u${i + 1}`, ...only, ...w }
        if (printed.length !== wants.length || keyed(printed[i]) !== keyed(want)) fail(`#1694: the inventory's ${list} --jq prints ${JSON.stringify(printed[i])}, expected ${JSON.stringify(want)}`)
      })
    }
    const items = jqLines(programOf(env.prompts['inventory:796:body:1'] || '', 'issues/comments/\\d+'), from[0])
    if (JSON.stringify(items) !== JSON.stringify([[{ key: 'u1', text: flagged }]])) fail(`#1694: the body prompt's --jq prints ${JSON.stringify(items)}, expected the one item with its URL and whole body`)
  }

  // Who a record is read from, and where (#1073). A body agent runs for a record on a comment or a
  // COMMENTED review from an account of the repository, and for nobody else's: a stranger who pastes a
  // record line costs no agent, and a body agent of theirs that dies cannot fail the review, so their
  // body agent is served as one that dies. recordsIn's own filter hides the first half, since it drops
  // the stranger's record once read. The accounts are GitHub's, written out here rather than taken from
  // the script: https://docs.github.com/en/graphql/reference/enums#commentauthorassociation. A
  // repository account's record on a review reaches the parsers only through the reviews endpoint,
  // since the stub answers a prompt naming any other with GitHub's 404.
  checks++
  {
    const OLD1073 = sha('d')
    const stray = (association, onReview) => {
      const entry = {
        author_association: association, created_at: '2026-11-04T08:00:00Z',
        html_url: `https://github.com/adammedford/spa-platform/pull/796#${onReview ? 'pullrequestreview' : 'issuecomment'}-1073${association}`,
        body: `Reviewed ${OLD1073} against ${F796}: hold`,
      }
      return onReview ? { ...entry, state: 'COMMENTED', submitted_at: entry.created_at } : entry
    }
    const served = (entry, onReview) => ({ 796: { ...SERVED796[796], ...(onReview ? { reviews: [APPROVAL796, entry] } : { comments: [HUMAN796, ...RECORDS796, entry] }) } })
    const six = RECORDS796.map((x) => x.html_url)
    for (const onReview of [false, true]) {
      const where = onReview ? 'review' : 'comment'
      for (const association of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN']) {
        const entry = stray(association, onReview)
        env = run({ prs: [796], maxMutationsPerPr: 20 }, served(entry, onReview), { followUps: { 796: CARRIED796 }, bodies: { [entry.html_url]: 'null' } })
        const r = resultOf(796, await execute(env))
        const bodies = env.calls.filter((c) => /^inventory:796:body:/.test(c))
        if (bodies.some((c) => (env.prompts[c] || '').includes(entry.html_url))) fail(`a record on a ${where} from ${association}: a body agent ran for it, expected none`)
        if (bodies.length !== 6) fail(`a record on a ${where} from ${association}: ${bodies.length} body agent(s) ran, expected the six repository records' alone`)
        if (r.outcome !== 'recorded') fail(`a record on a ${where} from ${association}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded, since its body agent is not the review's to wait on`)
        if (JSON.stringify(r.earlierRecords) !== JSON.stringify(six)) fail(`a record on a ${where} from ${association}: earlier records ${JSON.stringify(r.earlierRecords)}, expected the six alone`)
      }
      for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
        const entry = stray(association, onReview)
        env = run({ prs: [796], maxMutationsPerPr: 20 }, served(entry, onReview), { followUps: { 796: CARRIED796 } })
        const r = resultOf(796, await execute(env))
        const bodies = env.calls.filter((c) => /^inventory:796:body:/.test(c))
        if (bodies.length !== 7 || !bodies.some((c) => (env.prompts[c] || '').includes(entry.html_url))) fail(`a record on a ${where} from ${association}: ${bodies.length} body agent(s) ran, expected seven, one of them for it`)
        if (r.outcome !== 'recorded') fail(`a record on a ${where} from ${association}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded`)
        if (JSON.stringify(r.earlierRecords) !== JSON.stringify([entry.html_url, ...six])) fail(`a record on a ${where} from ${association}: earlier records ${JSON.stringify(r.earlierRecords)}, expected it and the six`)
      }
    }
  }

  // What costs a body agent (#1074): the inventory's flag, not a record line. RECORD_TEST finds the
  // record's text anywhere in a body, so a repository account's sentence quoting a record is flagged,
  // costs an agent of its own, and reads as no record; that agent dying fails the review as a record's
  // would, since nothing can tell the two apart before the body is read. meta's Inventory detail is
  // what a launch shows, so it is held to saying the same; an APPROVED review's flag costs nothing,
  // which #796's shape above proves.
  checks++
  {
    const OLD1074 = sha('c')
    const quoting = (onReview) => {
      const entry = {
        author_association: 'OWNER', created_at: '2026-11-04T08:00:00Z',
        html_url: `https://github.com/adammedford/spa-platform/pull/796#${onReview ? 'pullrequestreview' : 'issuecomment'}-1074`,
        body: `The last record read Reviewed ${OLD1074} against ${F796}: hold, and that head is gone.`,
      }
      return onReview ? { ...entry, state: 'COMMENTED', submitted_at: entry.created_at } : entry
    }
    const served = (entry, onReview) => ({ 796: { ...SERVED796[796], ...(onReview ? { reviews: [APPROVAL796, entry] } : { comments: [HUMAN796, ...RECORDS796, entry] }) } })
    for (const onReview of [false, true]) {
      const where = onReview ? 'review' : 'comment'
      const entry = quoting(onReview)
      env = run({ prs: [796], maxMutationsPerPr: 20 }, served(entry, onReview), { followUps: { 796: CARRIED796 } })
      let r = resultOf(796, await execute(env))
      const bodies = env.calls.filter((c) => /^inventory:796:body:/.test(c))
      if (bodies.length !== 7 || !bodies.some((c) => (env.prompts[c] || '').includes(entry.html_url))) fail(`a ${where} quoting a record: ${bodies.length} body agent(s) ran, expected seven, one of them for it`)
      if (r.outcome !== 'recorded') fail(`a ${where} quoting a record: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded`)
      if (JSON.stringify(r.earlierRecords) !== JSON.stringify(RECORDS796.map((x) => x.html_url))) fail(`a ${where} quoting a record: earlier records ${JSON.stringify(r.earlierRecords)}, expected the six alone, since it holds no record line`)
      env = run({ prs: [796], maxMutationsPerPr: 20 }, served(entry, onReview), { followUps: { 796: CARRIED796 }, bodies: { [entry.html_url]: 'null' } })
      r = resultOf(796, await execute(env))
      if (r.outcome !== 'failed' || !String(r.stage).includes(entry.html_url)) fail(`a ${where} quoting a record, its body agent dead: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected failed naming its URL`)
    }
    const meta = loadMeta()
    const inventory = (meta && meta.phases.find((ph) => ph.title === 'Inventory')) || {}
    for (const w of ['COMMENTED review', 'repository account', 'flags']) if (!String(inventory.detail).includes(w)) fail(`meta's Inventory detail does not name ${JSON.stringify(w)} of what costs a body agent`)
    if (String(inventory.detail).includes('carries a record line')) fail('meta\'s Inventory detail says a body agent runs per record line; it runs per flagged body')
  }

  // Commit messages past one return. On 2026-11-12 the review of #1175, 79 commits whose messages
  // run 95,615 characters, failed at the inventory, whose agent could not return them beside the
  // rest. The fixture has that shape: 79 commits, every other one a merge, about 96 KB of messages.
  // The inventory returns each message's length and no text, and message agents return the texts in
  // batches that keep the commits' order and hold no more than the prompt's sum each. What only the
  // messages hold is then read: the ticket the description closes, named by one non-merge commit, and
  // a date later than the run's in the last commit's message.
  const M1175 = 8000
  const C1175 = Array.from({ length: 79 }, (_, i) => (i + 1).toString(16).padStart(40, 'a'))
  const LATE1175 = 'Verified green on 2026-10-22 by the check.'
  const T1175 = '#' + 77   // the ticket the description closes, spelled as the closes check's h() spells one
  const message1175 = (i) => [
    i % 2 ? `Merge task issue-${2000 + i} into the run branch` : `Task issue-${2000 + i}: what commit ${i} lands`, '',
    ...Array.from({ length: 10 }, (_, k) => `Paragraph ${k} of commit ${i}: what it changed, why it changed it, and how that was checked, as its author left it.`),
    ...(i === 70 ? ['', `Ticket: ${T1175}`] : []), ...(i === 78 ? ['', LATE1175] : []), '', 'Co-Authored-By: t', '',
  ].join('\n')
  const MESSAGES1175 = C1175.map((s, i) => ({ sha: s, message: message1175(i), parents: i % 2 ? 2 : 1 }))
  const served1175 = (commitMessages = MESSAGES1175, extra = {}) => ({ 1175: pr(1175, ['docs/z.md'], { head: C1175[0], commits: C1175, description: `Lands the night.\n\nCloses ${T1175}\n`, commitMessages, ...extra }) })
  const lengthOf = (c) => Array.from(c.message.replace(/[ \t\r\n]+$/, '')).length
  // What every run's batches must be: the commits asked for, in order and once each, no batch over
  // the sum unless it holds one commit, and no two neighbours that would have fitted in one.
  const batchFaults = (env, wanted) => {
    const faults = []
    const asked = env.batches.flatMap((b) => b.asked.map((c) => c.sha))
    if (JSON.stringify(asked) !== JSON.stringify(wanted.map((c) => c.sha))) faults.push(`the batches ask for ${asked.length} commit(s), expected the ${wanted.length} wanted, in the commits' order and once each`)
    const sizes = env.batches.map((b) => b.asked.reduce((sum, c) => sum + c.length, 0))
    for (const [i, b] of env.batches.entries()) {
      if (sizes[i] > M1175 && b.asked.length > 1) faults.push(`batch ${i + 1} holds ${b.asked.length} messages of ${sizes[i]} characters, over ${M1175}`)
      if (i && sizes[i - 1] + b.asked[0].length <= M1175) faults.push(`batch ${i + 1} opens with a message that fitted in batch ${i}`)
      if (b.label !== `inventory:1175:messages:${i + 1}`) faults.push(`batch ${i + 1} ran as ${b.label}`)
    }
    return faults
  }
  checks++
  {
    const total = MESSAGES1175.reduce((sum, c) => sum + lengthOf(c), 0)
    if (total < 90000 || total > 100000) fail(`#1175's shape: the messages run ${total} characters, expected about 96,000`)
    env = run({ prs: [1175] }, served1175())
    result = await execute(env)
    const r = resultOf(1175, result)
    if (r.outcome !== 'recorded' || r.verdict !== 'merge') fail(`#1175's shape: outcome ${r.outcome} ${r.verdict} at ${JSON.stringify(r.stage)}, expected a recorded merge`)
    if (env.batches.length < Math.ceil(total / M1175)) fail(`#1175's shape: ${env.batches.length} message agent(s) ran for ${total} characters, fewer than ${M1175} a batch allows`)
    for (const f of batchFaults(env, MESSAGES1175)) fail(`#1175's shape: ${f}`)
    for (const b of env.batches) for (const c of b.asked) if (c.length !== lengthOf(MESSAGES1175[C1175.indexOf(c.sha)])) fail(`#1175's shape: ${b.label} is given ${c.length} characters for ${c.sha}, not the length the inventory counted`)
    const late = ((r.findings || {}).verified || []).filter((f) => String(f.title).includes('2026-10-22'))
    if (late.length !== 1 || !String(late[0].where).includes(C1175[78]) || !String(late[0].checked).endsWith(JSON.stringify(LATE1175))) fail(`#1175's shape: the later date in the last commit's message gave ${JSON.stringify(late)}, expected one finding naming ${C1175[78]} and quoting its sentence`)
    if (result.agents !== env.calls.length) fail(`#1175's shape: the return reports ${result.agents} agents, ${env.calls.length} ran`)
    for (const [i, b] of env.batches.entries()) {
      const p = env.prompts[b.label] || ''
      for (const w of [`git -C ${env.repo} log -1 --format=%B`, `OUTPUT FILE: ${env.repo}/.scratch/review-queue/log/2026-10-21/pr-1175/messages-${i + 1}.json`]) if (!p.includes(w)) fail(`#1175's shape: the message prompt ${b.label} lacks ${JSON.stringify(w)}`)
    }
    const inv = env.prompts['inventory:1175'] || ''
    if (!inv.includes('jq -Rs \'sub("[ \\t\\r\\n]+$"; "") | length\'') || !inv.includes(`at most ${M1175},`)) fail('#1175\'s shape: the inventory prompt does not count each message through jq, or does not name the sum past which it returns none')
    if (env.flight.max > 3) fail(`#1175's shape: ${env.flight.max} agents ran at once, over the default maxParallel of 3`)
    const meta = loadMeta()
    const inventory = (meta && meta.phases.find((ph) => ph.title === 'Inventory')) || {}
    if (!String(inventory.detail).includes('commit messages')) fail('meta\'s Inventory detail does not name the commit messages a message agent returns')

    // The ticket is named by a message only: with that line gone the review stops at closes, so the
    // run above read commit 70's message from its batch.
    env = run({ prs: [1175] }, served1175(MESSAGES1175.map((c, i) => (i === 70 ? { ...c, message: c.message.replace(`Ticket: ${T1175}`, 'Ticket: none') } : c))))
    const stopped = resultOf(1175, await execute(env))
    if (stopped.outcome !== 'failed' || !String(stopped.stage).startsWith('closes: ') || !String(stopped.stage).includes(T1175)) fail(`#1175's shape, no commit naming the ticket: outcome ${stopped.outcome} at ${JSON.stringify(stopped.stage)}, expected failed at closes naming ${T1175}`)

    // A message longer than a batch is read alone, and its neighbours in batches of their own.
    const LONG = MESSAGES1175.map((c, i) => (i === 40 ? { ...c, message: `Task x: a long one\n\n${'It says a great deal. '.repeat(900)}\n` } : c))
    env = run({ prs: [1175] }, served1175(LONG))
    const long = resultOf(1175, await execute(env))
    if (long.outcome !== 'recorded') fail(`a message over a batch: outcome ${long.outcome} at ${JSON.stringify(long.stage)}, expected recorded`)
    for (const f of batchFaults(env, LONG)) fail(`a message over a batch: ${f}`)
    const alone = env.batches.find((b) => b.asked.some((c) => c.sha === C1175[40])) || { asked: [] }
    if (lengthOf(LONG[40]) <= M1175 || alone.asked.length !== 1) fail(`a message over a batch: the ${lengthOf(LONG[40])}-character message shares its batch with ${alone.asked.length - 1} other(s), expected none`)

    // A head that already carries a record is skipped before any message is read.
    const RECORDED = { author_association: 'OWNER', created_at: '2026-10-20T09:00:00Z', html_url: 'https://github.com/o/r/pull/1175#issuecomment-5', body: `## Review\n\nReviewed ${C1175[0]} against ${FORK}: merge` }
    env = run({ prs: [1175] }, served1175(MESSAGES1175, { comments: [RECORDED] }))
    const skipped = resultOf(1175, await execute(env))
    if (skipped.outcome !== 'skipped' || env.batches.length) fail(`#1175's shape, its head recorded: outcome ${skipped.outcome} with ${env.batches.length} message agent(s), expected skipped with none`)
  }

  // A batch the messages fill to exactly the sum is full, not over it (#1191): the first batch's
  // last message is padded so the batch holds exactly M1175 characters, and it stays in that batch.
  // A limit taken as "at or over" moves it into the next, which batchFaults names as a message that
  // fitted in the batch before.
  checks++
  {
    let sum = 0
    let last = 0
    while (sum + lengthOf(MESSAGES1175[last]) <= M1175) sum += lengthOf(MESSAGES1175[last++])
    last--
    const pad = M1175 - sum
    const EXACT = MESSAGES1175.map((c, i) => (i === last ? { ...c, message: c.message.replace('\n\nCo-Authored-By: t', `\n\n${'x'.repeat(pad - 2)}\n\nCo-Authored-By: t`) } : c))
    env = run({ prs: [1175] }, served1175(EXACT))
    const r = resultOf(1175, await execute(env))
    const first = env.batches[0] ? env.batches[0].asked : []
    const held = first.reduce((s, c) => s + c.length, 0)
    if (r.outcome !== 'recorded') fail(`a batch filled to the sum: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded`)
    if (first.length !== last + 1 || held !== M1175) fail(`a batch filled to the sum: the first batch holds ${first.length} message(s) of ${held} characters, expected ${last + 1} of exactly ${M1175}`)
    for (const f of batchFaults(env, EXACT)) fail(`a batch filled to the sum: ${f}`)
  }

  // Messages the inventory can return in one piece cost no agent, and one it returns other than
  // whole is read again by a message agent rather than searched as it stands: a small pull request
  // whose inventory returns no text, and one whose last message came back a character short. An
  // entry with no length cannot be checked, so it fails the review at the inventory with no message
  // agent run.
  checks++
  {
    const SMALL = MESSAGES1175.slice(76)
    const servedSmall = () => served1175(SMALL, { commits: C1175.slice(76), description: '' })
    const lateIn = (r) => ((r.findings || {}).verified || []).filter((f) => String(f.title).includes('2026-10-22')).length
    env = run({ prs: [1175] }, servedSmall())
    let r = resultOf(1175, await execute(env))
    if (r.outcome !== 'recorded' || env.batches.length || lateIn(r) !== 1) fail(`three short messages: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, ${env.batches.length} message agent(s), ${lateIn(r)} later-date finding(s); expected recorded, none and one`)
    const cases = {
      'no text returned': (list) => list.map((c) => ({ ...c, message: '' })),
      'the last a character short': (list) => list.map((c, i) => (i === 2 ? { ...c, message: c.message.replace(LATE1175, LATE1175.slice(0, -1)) } : c)),
    }
    for (const [what, inventoryMessages] of Object.entries(cases)) {
      env = run({ prs: [1175] }, servedSmall(), { inventoryMessages })
      r = resultOf(1175, await execute(env))
      const asked = env.batches.flatMap((b) => b.asked.map((c) => c.sha))
      if (r.outcome !== 'recorded' || env.batches.length !== 1 || !asked.includes(C1175[78]) || lateIn(r) !== 1) fail(`a small inventory with ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, ${env.batches.length} message agent(s) asked for ${JSON.stringify(asked)}, ${lateIn(r)} later-date finding(s); expected recorded, one agent reading ${C1175[78]}, and the date found`)
    }
    for (const [what, drop] of Object.entries({ 'no length': (c) => { const { length, ...rest } = c; return rest }, 'a negative length': (c) => ({ ...c, length: -1 }) })) {
      env = run({ prs: [1175] }, servedSmall(), { inventoryMessages: (list) => list.map((c, i) => (i === 1 ? drop(c) : c)) })
      r = resultOf(1175, await execute(env))
      if (r.outcome !== 'failed' || !String(r.stage).startsWith('inventory: ') || !String(r.stage).includes(C1175[77]) || env.batches.length || env.posted.length) fail(`a commit message with ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)} with ${env.batches.length} message agent(s), expected failed at the inventory naming ${C1175[77]} with none`)
    }
    // An entry with no full sha cannot be asked for by a message agent or named in a finding, so it
    // fails the review at the inventory too, though its message came back whole (#1190): an entry
    // with no sha, one with the abbreviated sha git prints by default, and an entry that is null.
    const NO_SHA = 'inventory: a commit message came back with no sha to read it by'
    for (const [what, unnamed] of Object.entries({ 'no sha': (c) => { const { sha: _, ...rest } = c; return rest }, 'an abbreviated sha': (c) => ({ ...c, sha: c.sha.slice(0, 7) }), 'a null entry': () => null })) {
      env = run({ prs: [1175] }, servedSmall(), { inventoryMessages: (list) => list.map((c, i) => (i === 1 ? unnamed(c) : c)) })
      r = resultOf(1175, await execute(env))
      if (r.outcome !== 'failed' || r.stage !== NO_SHA || env.batches.length || env.posted.length) fail(`a commit message with ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)} with ${env.batches.length} message agent(s) and ${env.posted.length} comment(s) posted, expected failed at ${JSON.stringify(NO_SHA)} with none`)
    }
  }

  // A message that comes back other than whole fails the review at the inventory, naming its commit,
  // and nothing is searched in it: a stand-in, a message one character short or long, an entry left
  // out, and, naming the batch by its first commit, an agent that returns nothing, one that cannot
  // read a commit, and one that throws, whose first line alone is carried. Nothing runs after the
  // inventory, so no record is posted.
  checks++
  {
    const target = C1175[78]
    env = run({ prs: [1175] }, served1175())
    await execute(env)
    const first = (env.batches.find((b) => b.asked.some((c) => c.sha === target)) || { asked: [{}] }).asked[0].sha
    const cases = {
      'a stand-in': { b: () => `[Stand-in: the message of ${target} is in messages.json]`, names: target },
      'one character short': { b: (m) => m.replace(/[^ \t\r\n]([ \t\r\n]*)$/, '$1'), names: target },
      'one character long': { b: (m) => m.replace(/[ \t\r\n]*$/, (w) => 'x' + w), names: target },
      'left out': { b: 'missing', names: target },
      'nothing returned': { b: 'null', names: first },
      'a commit unread': { b: { error: `git could not read ${target}` }, names: first },
      'an agent throwing': { b: { throws: new Error('the agent was killed\n    at agent (harness.js:1:1)') }, names: first, says: 'the agent was killed', hides: 'harness.js' },
    }
    for (const [what, { b, names, says, hides }] of Object.entries(cases)) {
      env = run({ prs: [1175] }, served1175(), { messages: { [target]: b } })
      result = await execute(env)
      const r = resultOf(1175, result)
      const stage = String(r.stage)
      if (r.outcome !== 'failed' || !stage.startsWith('inventory: ') || !stage.includes(names)) fail(`a message with ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected failed at the inventory naming ${names}`)
      if (says && !stage.includes(says)) fail(`a message with ${what}: stage ${JSON.stringify(r.stage)}, expected it to carry ${JSON.stringify(says)}`)
      if (hides && stage.includes(hides)) fail(`a message with ${what}: stage ${JSON.stringify(r.stage)} carries more than the first line`)
      const after = env.calls.filter((c) => !c.startsWith('inventory:') && c !== 'launch')
      if (after.length || env.posted.length) fail(`a message with ${what}: ${after.join(', ') || 'nothing'} ran after the inventory and ${env.posted.length} comment(s) were posted, expected none`)
      if (r.recordUrl || r.verdict) fail(`a message with ${what}: verdict ${JSON.stringify(r.verdict)} with record ${JSON.stringify(r.recordUrl)}, expected none`)
    }
    // A message whose return differs only in the whitespace at its end is whole (#1030): spaces, tabs,
    // carriage returns and newlines, and nothing else (#1072). The tails are that class written down here,
    // so it is held by what a review does and not by how the script's trim or the inventory's jq spells it.
    for (const [tail, kept] of [['\n', false], [' ', false], ['\t', false], ['\r', false], [' \t\r\n', false], ['\f', true], ['\v', true], ['\u00a0', true], ['\u2028', true], ['\ufeff', true]]) {
      const tailed = MESSAGES1175.map((c) => (c.sha === target ? { ...c, message: c.message.trimEnd() + tail } : c))
      for (const [how, answer, want] of [['whole', (m) => m, 'recorded'], ['without it', (m) => m.slice(0, -tail.length), kept ? 'failed' : 'recorded']]) {
        env = run({ prs: [1175] }, served1175(tailed), { messages: { [target]: answer } })
        const r = resultOf(1175, await execute(env))
        if (r.outcome !== want || (want === 'failed' && !String(r.stage).includes(target))) fail(`a message ending in ${JSON.stringify(tail)} returned ${how}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected ${want}`)
      }
    }
  }

  // A batch whose agent returns a stand-in is read again by a fresh agent (#1522). On 2026-11-24 the
  // message agent for #1521's twelve messages 14060e03..d7dbee13 wrote messages-1.json whole and
  // returned {"messages":[],"error":"PLACEHOLDER"}, in two runs, and each review failed at the
  // inventory. A batch whose first read returns that, nothing, a throw, a message left out or short,
  // and whose second read comes back whole, is taken: the review is recorded, which needs the ticket
  // only commit 70's message names, that message read twice under a label and OUTPUT FILE of its
  // own, every other batch once. A batch that never comes back whole fails at the inventory after the bound, its
  // reason naming the batch's first sha and the last read's error, and nothing runs after it.
  checks++
  {
    // Commit 70 alone names the ticket the description closes, so a review recorded read it whole.
    const target = C1175[70]
    env = run({ prs: [1175] }, served1175())
    await execute(env)
    const batch = env.batches.find((b) => b.asked.some((c) => c.sha === target)) || { label: '', asked: [{}] }
    const first = batch.asked[0].sha
    const index = batch.label.split(':')[3]
    if (batch.asked.length < 2 || first === target) fail(`#1522 the batch holding ${target} holds ${batch.asked.length} message(s) and opens with it, expected it inside a batch of several`)
    const firsts = {
      'a stand-in error': { error: 'PLACEHOLDER', none: true },
      'nothing': 'null',
      'a throw': { throws: new Error('the agent was killed') },
      'the message left out': 'missing',
      'the message short': (m) => m.slice(0, 40),
    }
    for (const [what, b] of Object.entries(firsts)) {
      env = run({ prs: [1175] }, served1175(), { messages: { [target]: [b, (m) => m] } })
      const r = resultOf(1175, await execute(env))
      if (r.outcome !== 'recorded') fail(`#1522 a batch whose first read returns ${what}: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded`)
      if (env.messageReads.get(target) !== 2) fail(`#1522 a batch whose first read returns ${what}: ${target} read ${env.messageReads.get(target)} time(s), expected 2`)
      const readAgain = C1175.filter((s) => !batch.asked.some((c) => c.sha === s)).filter((s) => env.messageReads.has(s) && env.messageReads.get(s) !== 1)
      if (readAgain.length) fail(`#1522 a batch whose first read returns ${what}: commits of other batches read again: ${readAgain.join(', ')}`)
      const again = env.calls.filter((c) => c === `inventory:1175:messages:${index}:read-2`)
      const p = env.prompts[again[0]] || ''
      if (again.length !== 1 || !p.includes(`OUTPUT FILE: ${env.repo}/.scratch/review-queue/log/2026-10-21/pr-1175/messages-${index}-read-2.json`) || !p.includes('This is read 2')) fail(`#1522 a batch whose first read returns ${what}: second-read agents ${JSON.stringify(again)}, expected one with an OUTPUT FILE of its own that says it is read 2`)
    }
    env = run({ prs: [1175] }, served1175(), { messages: { [target]: [{ error: 'PLACEHOLDER', none: true }, { error: 'git: object not found' }] } })
    const r = resultOf(1175, await execute(env))
    const stage = String(r.stage)
    if (r.outcome !== 'failed' || !stage.startsWith('inventory: ') || !stage.includes(first) || !stage.includes('git: object not found')) fail(`#1522 a batch that errors on every read: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected failed at the inventory naming ${first} and the last read's error`)
    if (env.messageReads.get(target) !== 3) fail(`#1522 a batch that errors on every read: ${target} read ${env.messageReads.get(target)} time(s) before failing, expected the bound, 3`)
    const after = env.calls.filter((c) => !c.startsWith('inventory:') && c !== 'launch')
    if (after.length || env.posted.length) fail(`#1522 a batch that errors on every read: ${after.join(', ') || 'nothing'} ran after the inventory and ${env.posted.length} comment(s) were posted, expected none`)
  }

  // A batch task that dies inside parallel() is a batch with no read at all (#1076, #1576). The tool's
  // parallel() gives null for a task that dies, where the strict stub would reject, so behave.dies
  // turns the task that read commit 70's batch into that null: the review fails at the inventory,
  // its reason naming the batch's first sha as returning nothing, and nothing runs after it. A script
  // that rebuilt each batch's Map without passing a null over would throw instead, and its stage
  // would name no batch.
  checks++
  {
    const target = C1175[70]
    env = run({ prs: [1175] }, served1175())
    await execute(env)
    const batch = env.batches.find((b) => b.asked.some((c) => c.sha === target)) || { asked: [{}] }
    const first = batch.asked[0].sha
    env = run({ prs: [1175] }, served1175(), { dies: (v) => Boolean(v && Array.isArray(v.read) && v.read.some((e) => Array.isArray(e) && e[0] === target)) })
    const r = resultOf(1175, await execute(env))
    const stage = String(r.stage)
    if (r.outcome !== 'failed' || !stage.startsWith('inventory: ') || !stage.includes(first) || !stage.includes('returned nothing in 3 reads')) fail(`a batch task that dies inside parallel(): outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected failed at the inventory naming ${first} as returning nothing in 3 reads`)
    const after = env.calls.filter((c) => !c.startsWith('inventory:') && c !== 'launch')
    if (after.length || env.posted.length) fail(`a batch task that dies inside parallel(): ${after.join(', ') || 'nothing'} ran after the inventory and ${env.posted.length} comment(s) were posted, expected none`)
  }

  // Each return is kept small enough to be copied whole (#1522). The returns that came back as
  // stand-ins on 2026-11-24 held 10,043 and 14,990 characters, so a batch holds at most 8,000: #1521's
  // twelve messages at 14060e03, by the lengths its inventory counted (.scratch/review-queue/log/
  // 2026-11-24/pr-1521/inventory.json), are read in two batches of at most that, in order, and the
  // review is recorded. The size is written here and not read from the prompt, so a script back at
  // 16,000 fails it.
  checks++
  {
    const MOST = 8000
    const M1521 = [
      ['14060e0346fef5f3f5cecd9d79054a99031a2159', 1, 547], ['1edab222f4a16bb5667894a86a4d5fa1526bee1d', 2, 1475],
      ['c806e3381fba9a73b8179353ee9294f236b453c3', 1, 661], ['4b57e913a46b0371c02bdbb5f4dc6c3a828ccba0', 1, 1337],
      ['72b8786be284848b35bb4d674c3f7d7db38a6256', 1, 1674], ['ee672d685dc53c5a5c7fc3c558c988d8fe569f34', 2, 1545],
      ['5a4c992e314fcf0594f8f82307193c6a74c84927', 1, 641], ['4f2f6bf591122de0f52014efdfe73082769179c7', 2, 1800],
      ['ca14107cce296fecab7caefef597f72a9a292b40', 1, 1840], ['ed0c70c6f75840fb21de6662e94b19ffef01aaac', 2, 1023],
      ['ae9e5bf85bed436afbf5a4471f8cd98aceb6489e', 1, 1218], ['d7dbee13f3816126fa7417430c6367453fd4b290', 2, 1229],
    ].map(([s, parents, length]) => ({ sha: s, parents, message: `Commit ${s.slice(0, 8)}: ${'x'.repeat(length - 17)}\n` }))
    const total = M1521.reduce((sum, c) => sum + lengthOf(c), 0)
    if (total !== 14990) fail(`#1521's messages: the fixture runs ${total} characters, expected the 14,990 the inventory counted`)
    const served = { 1521: pr(1521, ['docs/z.md'], { head: M1521[0].sha, commits: M1521.map((c) => c.sha), commitMessages: M1521 }) }
    env = run({ prs: [1521] }, served, { inventoryMessages: (list) => list.map((c) => ({ ...c, message: '' })) })
    const r = resultOf(1521, await execute(env))
    if (r.outcome !== 'recorded') fail(`#1521's messages: outcome ${r.outcome} at ${JSON.stringify(r.stage)}, expected recorded`)
    const sizes = env.batches.map((b) => b.asked.reduce((sum, c) => sum + c.length, 0))
    const asked = env.batches.flatMap((b) => b.asked.map((c) => c.sha))
    if (sizes.length !== 2 || sizes.some((s) => s > MOST) || JSON.stringify(asked) !== JSON.stringify(M1521.map((c) => c.sha))) fail(`#1521's messages: read in batches of ${JSON.stringify(sizes)} characters asking for ${asked.length} commit(s), expected two of at most ${MOST}, the twelve in order`)
    if (!(env.prompts['inventory:1521'] || '').includes(`at most ${MOST},`)) fail(`#1521's messages: the inventory prompt does not return messages inline only up to ${MOST} characters`)
  }

  // The record's compact shape (#967). The verdict prompt asks for the Spec table of three columns,
  // one row per acceptance box, the Mutations table of four, the one-word result set, and, after a
  // hold, a link to the held record with only what changed since it. A record built from two boxes
  // and one mutation is under 3 KB, and tools/review_record.py reads its record line and its
  // follow-up row as before. A record of this shape that holds on a row is read back by the next
  // review, which mutates that test again as held, with the break the row named.
  checks++
  {
    const SPEC_HEAD = '| Box | Verdict | Evidence |'
    const MUT_HEAD = '| Broken | Failed of total | Result | Log |'
    const BOXES = [
      { box: '`review-queue_tests.mjs` proves the record prompt asks for the Spec table with those three columns', verdict: 'met', evidence: 'review-queue_tests.mjs: the record\'s compact shape', note: '' },
      { box: 'The fenced example reads as quoted above.', verdict: 'not met', evidence: 'docs/agents/review.md:142', note: 'the example still shows the Spec section as prose' },
    ]
    const FOLLOW = [{ axis: 'Standards', title: 'A comment names the old table', where: 'a.js:1', failsOn: 'reading the comment beside the four-column table', ticket: '', firstCarried: '' }]
    const H7 = sha('7')
    const ONE = { 967: pr(967, ['tests/Platform.Registry.Tests/One.cs'], { head: H7, commits: [H7], candidates: [cand('One')] }) }
    env = run({ prs: [967] }, ONE, { boxes: { 967: BOXES }, followUps: { 967: FOLLOW } })
    result = await execute(env)
    const p = env.prompts['verdict:967'] || ''
    for (const want of [SPEC_HEAD, MUT_HEAD, 'one row per acceptance box', 'one word of reproduced, not reproduced, could not run']) if (!p.includes(want)) fail(`#967: the verdict prompt does not ask for ${JSON.stringify(want)}`)
    const body = commentOf(env, 967)
    const lines = body.split('\n')
    const bytes = Buffer.byteLength(body, 'utf8')
    if (!body || bytes >= 3072) fail(`#967: a record of two boxes and one mutation is ${bytes} bytes, expected under 3 KB`)
    const at = lines.indexOf(SPEC_HEAD)
    if (at < 0 || at < lines.indexOf('## Spec') || at > lines.indexOf('## Mutations')) fail(`#967: no Spec table under "## Spec":\n${body}`)
    else {
      const want = ['| `review-queue_tests.mjs` proves the record prompt asks for the ... | met | review-queue_tests.mjs: the record\'s compact shape |',
        '| The fenced example reads as quoted above. | not met | docs/agents/review.md:142 |']
      if (JSON.stringify(lines.slice(at + 2, at + 4)) !== JSON.stringify(want)) fail(`#967: the Spec table's rows are ${JSON.stringify(lines.slice(at + 2, at + 4))}, expected ${JSON.stringify(want)}`)
      if (lines[at + 4] !== '') fail(`#967: the Spec table has a third row ${JSON.stringify(lines[at + 4])} for two boxes`)
      if (!lines.includes('- The fenced example reads as quoted above. (not met): the example still shows the Spec section as prose')) fail('#967: the box whose verdict needs more than a pointer has no prose line under the table')
      if (lines.filter((l) => l.startsWith('- `review-queue_tests.mjs` proves')).length) fail('#967: a box whose pointer is enough has a prose line')
    }
    const mt = lines.indexOf(MUT_HEAD)
    const mrow = mt < 0 ? '' : lines[mt + 2]
    if (!/^\| `One`: broke what One guards \| 1 of 10 \| reproduced \| \S*\/mutation-1\.txt \|$/.test(mrow) || (lines[mt + 3] || '').startsWith('|')) fail(`#967: the Mutations table's row is ${JSON.stringify(mrow)}, expected the break, the counts, one word and the log`)
    if (body.split('mutation-1.txt').length !== 2) fail('#967: the record prints the log path more than once')
    const entry = { author_association: 'OWNER', created_at: '2026-11-05T01:00:00Z', html_url: 'https://github.com/o/r/pull/967#issuecomment-9', body }
    let out = ''
    try {
      out = execFileSync('python3', ['-I', path.join(top, 'tools', 'review_record.py'), H7, '--follow-ups'], { input: JSON.stringify({ comments: [[entry]], reviews: [[]] }), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error('python3 is required to run tools/review_record.py')
      fail(`#967: tools/review_record.py exited ${e.status} on the record, expected it to clear the head`)
    }
    const read = `${entry.html_url}\nA comment names the old table\treading the comment beside the four-column table\n`
    if (out && out !== read) fail(`#967: tools/review_record.py printed ${JSON.stringify(out)}, expected ${JSON.stringify(read)}`)

    // A did-not-fail row in this shape is read back: the next review on a new head mutates it as held.
    env = run({ prs: [967] }, ONE, { mutate: { One: row('did-not-fail', 0, 10) } })
    await execute(env)
    const held = commentOf(env, 967)
    const heldRow = (held.split('\n').find((l) => l.startsWith('| `One`')) || '').split(' | ')
    if (heldRow[2] !== 'not reproduced') fail(`#967: the did-not-fail row reads ${JSON.stringify(heldRow)}, expected the result "not reproduced"`)
    const H8 = sha('8')
    const back = { author_association: 'OWNER', created_at: '2026-11-05T02:00:00Z', html_url: 'https://github.com/o/r/pull/967#issuecomment-10', body: held }
    env = run({ prs: [967] }, { 967: { ...ONE[967], head: H8, commits: [H8], comments: [back] } })
    await execute(env)
    const again = env.mutations.find((m) => m.test === 'One') || { prompt: '' }
    if (!again.prompt.includes(`The review record ${back.html_url} held because this test did not fail with this broken: broke what One guards.`)) fail(`#967: a held row of the four-column table was not mutated again as held with its break:\n${again.prompt.slice(0, 600)}`)

    // After a hold: the section links the held record and states only what changed since it.
    const EARLIER = [{ finding: 'the cap is off by one', held: true, answered: true, how: 'src/Fixed.cs now stops at the cap' },
      { finding: 'an ADR index row', held: false, answered: false, how: 'RESTATED: the range touches no ADR, as the held record said' }]
    env = run({ prs: [207] }, DELTA('hold'), { range: RANGE, earlier: { 207: EARLIER } })
    await execute(env)
    const hp = env.prompts['verdict:207'] || ''
    if (!hp.includes('how states only what changed since the held record, in one sentence; never restate its finding or its evidence, which the record links')) fail('#967: the verdict prompt does not ask for the link-and-delta rule after a hold')
    const hl = commentOf(env, 207).split('\n')
    const top967 = hl.indexOf('## The earlier hold')
    if (top967 < 0 || !(hl[top967 + 2] || '').includes(OLD_RECORD('hold').html_url)) fail(`#967: the earlier hold section does not link the held record: ${JSON.stringify(hl.slice(top967, top967 + 5))}`)
    if (!hl.includes('- Answered: the cap is off by one. src/Fixed.cs now stops at the cap') || !hl.includes('- Still open: an ADR index row.')) fail(`#967: the earlier hold section is ${JSON.stringify(hl.slice(top967, top967 + 6))}, expected each answered finding with what changed and each open one by name`)
    if (hl.some((l) => l.includes('RESTATED'))) fail('#967: the earlier hold section restates an unanswered finding\'s evidence')
  }

  // An earlier review's verdict.json is never read as this run's (#1092). On #1085's third review the
  // verdict agent returned its verdict and wrote no file, so verdict.json stayed the review written
  // earlier that day, in the log directory same-date runs share: a finding already answered, and a
  // hold where the agent had returned merge. The script has no filesystem, so the post agent writes
  // the verdict the script received, replacing what is there, and the file names its head and date.
  checks++
  {
    const LOGDIR = (e) => `${e.repo}/.scratch/review-queue/log/2026-10-21/pr-101`
    const EARLIER = 'the finding an earlier review held on'
    const seeded = async (behave) => {
      const e = run({ prs: [101], skipRecorded: false }, PRS, behave)
      fs.mkdirSync(LOGDIR(e), { recursive: true })
      fs.writeFileSync(`${LOGDIR(e)}/verdict.json`, JSON.stringify({ verdict: 'hold', findings: [{ title: EARLIER }] }))
      return { e, ret: await execute(e) }
    }
    const fileOf = (e) => (fs.existsSync(`${LOGDIR(e)}/verdict.json`) ? fs.readFileSync(`${LOGDIR(e)}/verdict.json`, 'utf8') : '')
    const parsed = (e) => { const text = fileOf(e); try { return JSON.parse(text) } catch { fail(`#1092: verdict.json is not JSON after the run: ${JSON.stringify(text.slice(0, 60))}`); return {} } }
    const ONE = { axis: 'Spec', title: 'this review found it', where: 'a.md', severity: 'low', status: 'verified', checked: 'read it' }
    // The verdict agent returns merge and writes nothing, with an earlier review's hold in the file.
    {
      const { e, ret } = await seeded({ verdict: 'merge', unwritten: ['verdict:101:verdict.json'], findings: { 101: [ONE] } })
      const text = fileOf(e)
      const v = parsed(e)
      if (text.includes(EARLIER)) fail('#1092: a verdict agent that wrote no file left the earlier review\'s verdict.json to be read as this run\'s')
      if (v.verdict !== 'merge') fail(`#1092: verdict.json says ${v.verdict}; the agent returned merge`)
      if (!(v.findings || []).some((f) => f.title === ONE.title)) fail('#1092: verdict.json does not carry the finding the verdict agent returned')
      if (v.head !== sha('1') || v.base !== FORK || v.date !== '2026-10-21') fail(`#1092: verdict.json names head ${v.head}, base ${v.base}, date ${v.date}; a repair session compares them with the summary line`)
      if (/not this run's/.test((ret.summary || [])[0] || '')) fail(`#1092: a written verdict.json is reported as not this run's: ${ret.summary[0]}`)
      const postP = e.prompts['post:101'] || ''
      if (!postP.includes(`OUTPUT FILE: ${LOGDIR(e)}/verdict.json`) || !postP.includes(`rm -f ${LOGDIR(e)}/verdict.json`)) fail('#1092: the post prompt does not have its agent replace verdict.json')
      if ((e.prompts['verdict:101'] || '').includes('/verdict.json')) fail('#1092: the verdict prompt still asks its agent for verdict.json, a write nothing checks')
    }
    // As the agent returned it: the script's own findings stay out, as "Repairing findings" says.
    {
      const stale = { ...PRS[101], statedHeads: [{ sha: 'ed8d063', quote: 'head `ed8d063`.' }] }
      const e = run({ prs: [101], skipRecorded: false }, { 101: stale }, { findings: { 101: [ONE] } })
      const ret = await execute(e)
      const v = parsed(e)
      if (resultOf(101, ret).findings.verified.length !== 2) fail(`#1092: the stale head's finding did not reach the return: ${resultOf(101, ret).findings.verified.length} verified`)
      if ((v.findings || []).length !== 1 || v.findings[0].title !== ONE.title) fail(`#1092: verdict.json holds other than the agent's findings: ${JSON.stringify((v.findings || []).map((f) => f.title))}`)
    }
    // A post agent that returns without writing it: the earlier file stands, and the summary says so.
    {
      const { e, ret } = await seeded({ unwritten: ['verdict:101:verdict.json', 'post:101:verdict.json'] })
      const line = (ret.summary || [])[0] || ''
      if (!fileOf(e).includes(EARLIER)) fail('#1092: the check\'s post agent wrote the file it was told to leave')
      if (!/verdict\.json is not this run's/.test(line)) fail(`#1092: a verdict.json the post agent did not write is not reported in the summary line: ${line}`)
      if (resultOf(101, ret).outcome !== 'recorded') fail(`#1092: an unwritten verdict.json stopped the record: ${resultOf(101, ret).outcome}`)
    }
    // A post agent that dies: nobody knows which file stands, and the stage says so.
    {
      for (const how of ['null', 'throw']) {
        const { ret } = await seeded({ kill: { 'post:101': how } })
        if (!/verdict\.json may be an earlier review's/.test(resultOf(101, ret).stage || '')) fail(`#1092: a post agent killed (${how}) leaves a stage that does not say verdict.json may be an earlier review's: ${resultOf(101, ret).stage}`)
      }
    }
  }

  // #1316's records, the three causes #1327 names. The Ctrl-C cases of tools/scripts/tunnel_tests.py
  // go red only in ubuntu:26.04, each printed by unittest under its own class.
  {
    const PYF = 'tools/scripts/tunnel_tests.py'
    const FILTER = 'test_ctrl_c_leaves_the_filter_to_pass_the_session_s_last_line'
    const NONE = 'test_ctrl_c_leaves_none_running'
    const RED_FILTER = `__main__.TunnelForwardsThroughTheTaskToTheAlb.${FILTER}`
    const RED_NONE = `__main__.TunnelKeepsAnIdleSessionOpen.${NONE}`
    const BREAK = "tools/scripts/tunnel.sh replaced by df4cf96's copy, which lacks the `trap - INT` reset before `trap '' INT` in session_errors"
    const IMAGE = 'ubuntu:26.04'
    const DESC = `At df4cf96's \`tunnel.sh\`: \`TunnelForwardsThroughTheTaskToTheAlb.${FILTER}\` fails in \`${IMAGE}\` (bash 5.3.9). At df4cf96's \`tunnel.sh\`: \`${NONE}\` fails in \`${IMAGE}\` and passes in \`ubuntu:24.04\`.`
    const said = (test, extra = {}) => ({ test, project: PYF, mutation: BREAK, failed: 2, total: 65, quote: 'fails in ubuntu:26.04 (0 != 120)', environment: IMAGE, ...extra })
    const served = (stated, extra = {}) => ({ 1316: pr(1316, [PYF, 'tools/scripts/tunnel.sh'], { statedMutations: stated, description: DESC, ...extra }) })
    const ran = (failingNames, extra = {}) => ({ ...row('reproduced', failingNames.length, 65), failingNames, broken: BREAK, environment: IMAGE, ...extra })

    // Cause 1 (#1327): a stated cell whose bracket lists two or more tests is one mutation over those
    // names: one agent, one slot of the cap, one row per name from that run, each judged by its own
    // name under the stated rule.
    checks++
    {
      const CELL = `${PYF} (both Ctrl-C cases: ${FILTER}, ${NONE})`
      env = run({ prs: [1316] }, served([said(CELL)], { candidates: [cand('A'), cand('B'), cand('C')] }), { mutate: { [CELL]: ran([RED_FILTER, RED_NONE]) } })
      result = await execute(env)
      const r = resultOf(1316, result)
      const listed = env.mutations.map((m) => m.test)
      if (JSON.stringify(listed) !== JSON.stringify([CELL, 'A', 'B'])) fail(`#1327 cause 1: mutated ${JSON.stringify(listed)}, expected the bracketed cell once, counted once against the cap, then A and B`)
      const rows = (r.mutations || []).filter((m) => m.kind === 'stated')
      if (JSON.stringify(rows.map((m) => [m.test, m.result, m.logFile.split('/').pop()])) !== JSON.stringify([[FILTER, 'reproduced', 'mutation-1.txt'], [NONE, 'reproduced', 'mutation-1.txt']])) fail(`#1327 cause 1: the bracketed cell red on both names gives rows ${JSON.stringify(rows.map((m) => [m.test, m.result, m.logFile]))}, expected one reproduced row per name from the one run`)
      if (!rows.every((m) => m.countsMatched === true)) fail(`#1327 cause 1: the rows of one run share its counts, and 2 of 65 is as stated: ${JSON.stringify(rows.map((m) => m.countsMatched))}`)
      if (r.verdict !== 'merge') fail(`#1327 cause 1: both names red, verdict ${r.verdict}, expected merge`)
      if ((r.notMutated || []).join() !== 'C') fail(`#1327 cause 1: the cap cut ${JSON.stringify(r.notMutated)}, expected C alone`)
      const prompt = (env.mutations[0] || {}).prompt || ''
      if (!prompt.includes(FILTER) || !prompt.includes(NONE)) fail('#1327 cause 1: the mutation prompt does not name both of the tests the cell lists')

      env = run({ prs: [1316] }, served([said(CELL)]), { mutate: { [CELL]: ran([RED_FILTER]) } })
      result = await execute(env)
      const one = resultOf(1316, result)
      const byName = Object.fromEntries((one.mutations || []).map((m) => [m.test, m.result]))
      if (byName[FILTER] !== 'reproduced' || byName[NONE] !== 'did-not-fail' || one.verdict !== 'hold') fail(`#1327 cause 1: only ${FILTER} red gives ${JSON.stringify(byName)}, verdict ${one.verdict}, expected ${NONE} did-not-fail and hold`)

      env = run({ prs: [1316] }, served([said(CELL)]), { mutate: { [CELL]: ran([RED_FILTER], { absent: [NONE] }) } })
      result = await execute(env)
      const gone = resultOf(1316, result)
      const absent = (gone.mutations || []).find((m) => m.test === NONE) || {}
      if (absent.result !== 'could-not-run' || gone.verdict !== 'hold') fail(`#1327 cause 1: ${NONE} absent from the run gives ${absent.result}, verdict ${gone.verdict}, expected could-not-run and hold`)
      // Named absent as unittest prints it, under its class, it is absent all the same.
      env = run({ prs: [1316] }, served([said(CELL)]), { mutate: { [CELL]: ran([RED_FILTER], { absent: [RED_NONE] }) } })
      result = await execute(env)
      const goneQ = ((resultOf(1316, result).mutations || []).find((m) => m.test === NONE) || {}).result
      if (goneQ !== 'could-not-run') fail(`#1327 cause 1: ${NONE} reported absent as ${RED_NONE} gives ${goneQ}, expected could-not-run`)

      env = run({ prs: [1316] }, served([said(CELL)]), { mutate: { [CELL]: ran([]) } })
      result = await execute(env)
      const blind = (resultOf(1316, result).mutations || []).map((m) => m.result)
      if (JSON.stringify(blind) !== JSON.stringify(['could-not-run', 'could-not-run'])) fail(`#1327 cause 1: a run reported reproduced naming no failing test gives ${JSON.stringify(blind)}; which name went red is unknown, so no row reproduces`)

      // A bracket of one token keeps today's reading: one row, the cell its test.
      for (const cell of [`${PYF} (companion)`, `${PYF} (check: ${NONE})`, 'Nom (Assert.Null)', 'test_x (pkg.Class)']) {
        env = run({ prs: [1316] }, served([said(cell, { environment: '' })]), { mutate: { [cell]: row('reproduced', 2, 65) } })
        result = await execute(env)
        const tests = (resultOf(1316, result).mutations || []).map((m) => m.test)
        if (JSON.stringify(tests) !== JSON.stringify([cell])) fail(`#1327 cause 1: the one-token bracket ${JSON.stringify(cell)} gives rows ${JSON.stringify(tests)}, expected it unsplit`)
      }
    }

    // A listed cell as the inventory hands it over (#1423). On #1421 it returned four backticked
    // names in one cell as 'test_a, test_b, test_c, test_d', and the cell
    // 'tools/roadmap_tests.py (TicketStageTests: test_a, ...)' with its wrapper dropped; each read as
    // one name, and runs red on exactly the stated tests, as unittest prints them, read did-not-fail.
    // Each is one mutation over its names, one row per name judged by its own name: all red is four
    // reproduced rows and merge, and a name that stayed green is did-not-fail and holds. A cell of
    // one name or of a file keeps its reading: one row, unsplit. A cell of prose, and of one name under
    // a label, which statedProse reads as prose, is one row too, read as the test the mutation agent
    // names (#1436, below); with no reading it keeps the cell as its test.
    checks++
    {
      const RPY = 'tools/roadmap_tests.py'
      const NAMES = ['test_a_lettered_row_and_heading_read_as_one_stage_in_order', 'test_a_plan_rows_line_of_tickets_yields_them_in_lower_case', 'test_a_ticket_in_one_stage_is_no_coverage_problem_and_in_two_stages_is', 'test_a_tickets_merges_count_in_its_stages_block_and_the_summary']
      const printed = (t) => `${t} (__main__.TicketStageTests)`
      const said1421 = (test) => ({ test, project: RPY, mutation: '`STAGE` reverted to `S\\d+\\|SX`', environment: '', failed: 4, total: 33, quote: 'red: 4 TicketStageTests cases' })
      const served1421 = (test) => ({ 1421: pr(1421, [RPY, 'tools/roadmap.py'], { statedMutations: [said1421(test)] }) })
      for (const cell of [NAMES.join(', '), `TicketStageTests: ${NAMES.join(', ')}`]) {
        env = run({ prs: [1421] }, served1421(cell), { mutate: { [cell]: { ...row('reproduced', 4, 33), failingNames: NAMES.map(printed) } } })
        result = await execute(env)
        const r = resultOf(1421, result)
        const rows = (r.mutations || []).map((m) => [m.test, m.result, (m.logFile || '').split('/').pop()])
        if (JSON.stringify(rows) !== JSON.stringify(NAMES.map((t) => [t, 'reproduced', 'mutation-1.txt']))) fail(`#1423 the listed cell ${JSON.stringify(cell)} red on its four names gives rows ${JSON.stringify(rows)}, expected one reproduced row per name from the one run`)
        if (r.verdict !== 'merge') fail(`#1423 the listed cell ${JSON.stringify(cell)} red on its four names gives verdict ${r.verdict}, expected merge`)
        if (env.mutations.length !== 1) fail(`#1423 the listed cell ${JSON.stringify(cell)} ran ${env.mutations.length} mutation agents, expected one`)

        env = run({ prs: [1421] }, served1421(cell), { mutate: { [cell]: { ...row('reproduced', 3, 33), failingNames: NAMES.filter((t) => t !== NAMES[1]).map(printed) } } })
        result = await execute(env)
        const three = resultOf(1421, result)
        const byName = Object.fromEntries((three.mutations || []).map((m) => [m.test, m.result]))
        const want = Object.fromEntries(NAMES.map((t) => [t, t === NAMES[1] ? 'did-not-fail' : 'reproduced']))
        if (JSON.stringify(byName) !== JSON.stringify(want) || three.verdict !== 'hold') fail(`#1423 the listed cell ${JSON.stringify(cell)} with ${NAMES[1]} green gives ${JSON.stringify(byName)}, verdict ${three.verdict}, expected ${NAMES[1]} did-not-fail, the rest reproduced, and hold`)
      }
      for (const cell of [`4 TicketStageTests cases, including ${NAMES[0]}`, NAMES[0], `TicketStageTests: ${NAMES[0]}`, RPY]) {
        env = run({ prs: [1421] }, served1421(cell), { mutate: { [cell]: { ...row('reproduced', 4, 33), failingNames: NAMES.map(printed) } } })
        result = await execute(env)
        const tests = (resultOf(1421, result).mutations || []).map((m) => m.test)
        if (JSON.stringify(tests) !== JSON.stringify([cell])) fail(`#1423 the stated cell ${JSON.stringify(cell)} gives rows ${JSON.stringify(tests)}, expected it unsplit`)
      }
    }

    // Cause 2 (#1327): a stated test's dotted qualifier that the description never writes is the
    // inventory's guess; the row reads the bare name, and its why says what was stated.
    checks++
    {
      const GUESS = `TunnelForwardsThroughANamedTask.${NONE}`
      env = run({ prs: [1316] }, served([said(GUESS)]), { mutate: { [NONE]: ran([RED_NONE]) } })
      result = await execute(env)
      const r = resultOf(1316, result)
      const m = (r.mutations || [])[0] || {}
      if (m.test !== NONE || m.result !== 'reproduced' || r.verdict !== 'merge') fail(`#1327 cause 2: the stated ${GUESS}, against a description writing only ${NONE}, gives ${JSON.stringify({ test: m.test, result: m.result })}, verdict ${r.verdict}, expected ${NONE} reproduced on ${RED_NONE} and merge`)
      if (!(m.why || '').includes(`(stated as ${GUESS}; the description names no TunnelForwardsThroughANamedTask)`)) fail(`#1327 cause 2: the row's why ${JSON.stringify(m.why)} does not say what was stated and which qualifier the description does not name`)
      // A qualifier the description writes is kept, and so is a file the description does not write.
      for (const kept of [`TunnelForwardsThroughTheTaskToTheAlb.${FILTER}`, 'other_tests.py']) {
        env = run({ prs: [1316] }, served([said(kept, { environment: '' })]), { mutate: { [kept]: row('reproduced', 2, 65) } })
        result = await execute(env)
        const k = (resultOf(1316, result).mutations || [])[0] || {}
        if (k.test !== kept) fail(`#1327 cause 2: the stated ${kept} reads as ${k.test}, expected it kept`)
      }
    }

    // A stated test the body names in prose (#1436). On #1435 the body's 'the refusal case' was the
    // row's test, no runner name could end in it, and a run red on the test it meant read did-not-fail.
    // The mutation agent reads the phrase as one test at the head (readAs), and the row is judged by
    // that name, its why saying what was stated; a phrase no single test answers is could-not-run.
    checks++
    {
      const SPY = 'tools/scripts/seed_tests.py'
      const PHRASE = 'the refusal case'
      const REFUSES = 'test_the_checker_refuses_what_the_schema_refuses'
      const CLS = '__main__.SeedWritesTheBastionServiceOnlyWhenTheRootPublishesIt'
      // As mutation-1.txt of #1435's 2026-11-19 runs printed it, its subtest after it.
      const RED_REFUSES = `${REFUSES} (${CLS}) (keys=['bucket'], value='bastion')`
      const RED_OTHER = `test_the_checker_accepts_what_the_schema_accepts (${CLS})`
      const said1435 = (test) => ({ test, project: SPY, mutation: 'the checker accepts a document missing a required field', environment: '', failed: -1, total: -1, quote: 'The mutation that makes the checker accept a document missing a required field fails the refusal case under both schemas' })
      const served1435 = (test, extra = {}) => ({ 1435: pr(1435, [SPY, 'tools/scripts/seed.py'], { statedMutations: [said1435(test)], ...extra }) })
      const ran1435 = (failingNames, extra = {}) => ({ ...row('reproduced', failingNames.length, 38), failingNames, ...extra })

      // Read as the test whose comment names it the refusal case, which went red.
      env = run({ prs: [1435] }, served1435(PHRASE), { mutate: { [PHRASE]: ran1435([RED_REFUSES], { readAs: REFUSES }) } })
      result = await execute(env)
      const r = resultOf(1435, result)
      const m = (r.mutations || [])[0] || {}
      if (m.test !== REFUSES || m.result !== 'reproduced' || r.verdict !== 'merge') fail(`#1436 the stated ${JSON.stringify(PHRASE)} read as ${REFUSES}, red on it, gives ${JSON.stringify({ test: m.test, result: m.result })}, verdict ${r.verdict}, expected ${REFUSES} reproduced and merge`)
      if (!(m.why || '').includes(`(stated as ${PHRASE}; read as ${REFUSES})`)) fail(`#1436 the row's why ${JSON.stringify(m.why)} does not say what was stated and the test it was read as`)

      // The mutation agent is asked to read the phrase as a test; the inventory is not, and
      // still hands the cell over in the body's own words.
      const prompt = (env.mutations[0] || {}).prompt || ''
      if (!prompt.includes(`names the test in prose: ${JSON.stringify(PHRASE)}`) || !prompt.includes('READ AS: ') || !/readAs: /.test(prompt)) fail('#1436 the mutation prompt does not ask for the stated phrase to be read as one test before the break')
      const invPrompt = env.prompts['inventory:1435'] || ''
      if (!prompt.includes('reproduced when the test you read the phrase as went red') || !prompt.includes('but the test you read the phrase as stayed green, the result is did-not-fail')) fail('#1436 the mutation prompt does not judge the run by the test the phrase was read as')
      if (!invPrompt.includes('the test exactly as the body writes it') || /READ AS|readAs|in prose/.test(invPrompt)) fail('#1436 the inventory prompt no longer takes the stated test in the body\'s own words, or asks for a reading')

      // Read as one test, only another went red: did-not-fail, which holds.
      env = run({ prs: [1435] }, served1435(PHRASE), { mutate: { [PHRASE]: ran1435([RED_OTHER], { readAs: REFUSES }) } })
      result = await execute(env)
      const other = resultOf(1435, result)
      const o = (other.mutations || [])[0] || {}
      if (o.test !== REFUSES || o.result !== 'did-not-fail' || other.verdict !== 'hold') fail(`#1436 the stated ${JSON.stringify(PHRASE)} read as ${REFUSES}, red only on another test, gives ${JSON.stringify({ test: o.test, result: o.result })}, verdict ${other.verdict}, expected did-not-fail and hold`)

      // No single test answers the phrase, whatever the agent reported: could-not-run, why
      // naming the phrase, never did-not-fail. A reading that is no one name answers nothing either.
      for (const [readAs, got] of [['', ran1435([RED_REFUSES])], ['', ran1435([], { result: 'did-not-fail', failed: 0 })], ['', ran1435([], { result: 'could-not-run', why: 'no test is the refusal case' })], [PHRASE, ran1435([RED_REFUSES])], [`${REFUSES}, test_x`, ran1435([RED_REFUSES])], [undefined, ran1435([RED_REFUSES])]]) {
        env = run({ prs: [1435] }, served1435(PHRASE), { mutate: { [PHRASE]: { ...got, ...(readAs === undefined ? {} : { readAs }) } } })
        result = await execute(env)
        const u = resultOf(1435, result)
        const x = (u.mutations || [])[0] || {}
        if (x.result !== 'could-not-run' || u.verdict !== 'hold' || !(x.why || '').includes(JSON.stringify(PHRASE))) fail(`#1436 the stated ${JSON.stringify(PHRASE)} read as ${JSON.stringify(readAs)} after ${got.result} gives ${JSON.stringify({ result: x.result, why: x.why })}, verdict ${u.verdict}, expected could-not-run naming the phrase, and hold`)
      }

      // A name, a dotted name, a file and a list keep their reading; a readAs is ignored, and
      // the prompt asks for none.
      const DOTTED = `SeedWritesTheBastionServiceOnlyWhenTheRootPublishesIt.${REFUSES}`
      for (const [cell, want] of [[REFUSES, [REFUSES]], [DOTTED, [DOTTED]], [SPY, [SPY]], [`${REFUSES}, test_x`, [REFUSES, 'test_x']]]) {
        const red = cell === SPY ? [RED_REFUSES] : [RED_REFUSES, `test_x (${CLS})`]
        env = run({ prs: [1435] }, served1435(cell, { description: `\`${DOTTED}\`` }), { mutate: { [cell]: ran1435(red, { readAs: 'test_something_else' }) } })
        result = await execute(env)
        const k = resultOf(1435, result)
        const rows = (k.mutations || []).map((x) => [x.test, x.result])
        if (JSON.stringify(rows) !== JSON.stringify(want.map((t) => [t, 'reproduced'])) || (k.mutations || []).some((x) => /read as/.test(x.why || ''))) fail(`#1436 the stated ${JSON.stringify(cell)} with a readAs gives rows ${JSON.stringify(rows)}, expected ${JSON.stringify(want)} reproduced, as before`)
        if (((env.mutations[0] || {}).prompt || '').includes('READ AS: ')) fail(`#1436 the mutation prompt for the stated ${JSON.stringify(cell)} asks for a reading`)
      }
      // A backtick leaves the cell before it is judged prose, as in nominated(): a cell led by a
      // backticked file keeps its reading, and the prompt asks for none.
      for (const cell of ['`seed_tests.py` the refusal case']) {
        env = run({ prs: [1435] }, served1435(cell), { mutate: { [cell]: ran1435([RED_REFUSES], { readAs: 'test_something_else' }) } })
        result = await execute(env)
        if (((env.mutations[0] || {}).prompt || '').includes('READ AS: ')) fail(`#1436 the stated ${JSON.stringify(cell)}, led by a backticked file, is read as prose`)
      }
      // A phrase on a Node companion is not read: the companion prints no test names, only its
      // checks' fail() messages, so its row stays the caught row the verdict answers by them (#905).
      const CMJS = '.claude/workflows/morning_tests.mjs'
      env = run({ prs: [1435] }, { 1435: pr(1435, [CMJS], { statedMutations: [{ ...said1435(PHRASE), project: CMJS }] }) }, { mutate: { [PHRASE]: ran1435(['the comments index counts 0'], { readAs: 'test_something_else' }) }, caught: { 1435: [PHRASE] } })
      result = await execute(env)
      const nm = (resultOf(1435, result).mutations || [])[0] || {}
      if (nm.test !== PHRASE || nm.result !== 'reproduced' || !(nm.caughtBy || []).length || ((env.mutations[0] || {}).prompt || '').includes('READ AS: ')) fail(`#1436 the stated ${JSON.stringify(PHRASE)} on ${CMJS} gives ${JSON.stringify({ test: nm.test, result: nm.result, caughtBy: nm.caughtBy })}, expected the phrase kept as a caught row the verdict accepted, with no reading asked for`)
    }

    // Cause 3 (#1327): the environment a break needs. A stated mutation's image reaches its prompt, the
    // Broken cell records where it ran, that cell reads back into a held mutation's prompt, and a run
    // anywhere else is could-not-run.
    checks++
    {
      env = run({ prs: [1316] }, served([said(NONE)]), { mutate: { [NONE]: ran([], { result: 'did-not-fail', failed: 0 }) } })
      result = await execute(env)
      const prompt = (env.mutations[0] || {}).prompt || ''
      if (!prompt.includes(`a container of the image ${IMAGE}`)) fail(`#1327 cause 3: the stated mutation's prompt does not say to run it in a container of ${IMAGE}`)
      const body = commentOf(env, 1316)
      const cellLine = body.split('\n').find((l) => l.startsWith(`| \`${NONE}\`:`)) || ''
      if (!cellLine.includes(`${BREAK.replace(/\|/g, '\\|')} (run in ${IMAGE}) |`)) fail(`#1327 cause 3: the Broken cell ${JSON.stringify(cellLine)} does not end (run in ${IMAGE})`)

      // The posted record, held, served to the next review of a later head.
      const H1 = sha('1'); const H2 = sha('2')
      const held = { author_association: 'OWNER', created_at: '2026-11-17T08:00:00Z', html_url: 'https://github.com/o/r/pull/1316#issuecomment-1', body: body.replace(/Reviewed [0-9a-f]{40}/, `Reviewed ${H1}`) }
      const range = { 1316: { from: H1, ancestor: true, commits: [H2], merges: [], changedFiles: ['tools/scripts/tunnel.sh'], error: '' } }
      const later = served([], { head: H2, commits: [H2], comments: [held] })
      const earlier = { 1316: [{ finding: 'the stated mutation did not reproduce', held: true, answered: true, how: 'it reproduces now' }] }
      for (const [where, want] of [[IMAGE, 'reproduced'], ['', 'could-not-run'], ['ubuntu:24.04', 'could-not-run']]) {
        env = run({ prs: [1316] }, later, { range, earlier, mutate: { [NONE]: ran([RED_NONE], { environment: where }) } })
        result = await execute(env)
        const m = (env.mutations.find((x) => x.test === NONE) || { prompt: '' })
        if (!m.prompt.includes(`a container of the image ${IMAGE}`)) fail(`#1327 cause 3: the held mutation's prompt does not carry ${IMAGE} from the record's Broken cell`)
        if (m.prompt.includes('(run in')) fail('#1327 cause 3: the held break still carries the (run in ...) suffix')
        const r = resultOf(1316, result)
        const h = (r.mutations || []).find((x) => x.kind === 'held') || {}
        if (h.result !== want) fail(`#1327 cause 3: the held break run in ${where || 'the host'} gives ${h.result}, expected ${want}`)
        if (want === 'could-not-run' && !(h.why || '').startsWith(`the break needs ${IMAGE} and ran in ${where || 'the host'}`)) fail(`#1327 cause 3: the row's why ${JSON.stringify(h.why)} does not say the break needs ${IMAGE}`)
        if (want === 'could-not-run' && r.verdict !== 'hold') fail(`#1327 cause 3: a held break run in ${where || 'the host'} gives verdict ${r.verdict}, expected hold`)
        // The cell records the image the break needs, never where a mismatched run happened (#1396).
        const heldCell = commentOf(env, 1316).split('\n').find((l) => l.includes(`${BREAK.replace(/\|/g, '\\|')} (run in`)) || ''
        if (!heldCell.includes(`${BREAK.replace(/\|/g, '\\|')} (run in ${IMAGE}) |`)) fail(`#1327 cause 3: the Broken cell ${JSON.stringify(heldCell)} of a held break run in ${where || 'the host'} does not end (run in ${IMAGE})`)
      }
      // An environment that is no image name could not be read back from the cell: could-not-run.
      env = run({ prs: [1316] }, served([said(NONE, { environment: '' })]), { mutate: { [NONE]: ran([RED_NONE], { environment: 'docker ubuntu:26.04' }) } })
      result = await execute(env)
      const odd = (resultOf(1316, result).mutations || [])[0] || {}
      if (odd.result !== 'could-not-run' || !/no image name/.test(odd.why || '')) fail(`#1327 cause 3: an environment reported as "docker ubuntu:26.04" gives ${odd.result} (${odd.why}), expected could-not-run naming no image name`)
      // A cell with no suffix reads as the host, as before: no container in the prompt.
      const plain = { ...held, body: held.body.replace(` (run in ${IMAGE})`, '') }
      env = run({ prs: [1316] }, served([], { head: H2, commits: [H2], comments: [plain] }), { range, earlier, mutate: { [NONE]: ran([RED_NONE], { environment: '' }) } })
      result = await execute(env)
      const h = (resultOf(1316, result).mutations || []).find((x) => x.kind === 'held') || {}
      if (h.result !== 'reproduced' || ((env.mutations[0] || {}).prompt || '').includes('a container of the image')) fail(`#1327 cause 3: a Broken cell with no (run in ...) suffix gives ${h.result} or names a container, expected a host run reproduced`)
    }
  }

  // Each agent's scratch directory (#1671), read last so every builder's prompts are among those
  // sent. Every agent of a run shares the session's one scratchpad, and on 2026-12-13 the inventory
  // agents of two pull requests ran at once, each saved gh's output as pr.json at its top, and one
  // built its inventory from the other's. Every prompt the run sends, of every builder, has one house
  // rule giving its scratch directory, read from the prompt: under the scratchpad, named after that
  // agent's label, holding every scratch file; the prompt names the scratchpad nowhere else, so no
  // rule sends a file to its top; and no two labels are given one directory.
  checks++
  {
    const own = (c) => `<scratchpad>/review-queue-${c.date}/${c.label.replace(/[^A-Za-z0-9._-]/g, '-')}/`
    const KINDS = ['launch', 'queue', 'inventory', 'inventory:body', 'inventory:messages', 'range', 'standards', 'spec', 'mutate', 'verdict', 'post']
    const kindOf = (label) => { const [k, , sub] = label.split(':'); return k === 'inventory' && (sub === 'body' || sub === 'messages') ? `${k}:${sub}` : k }
    const seen = new Set(allPrompts.map((c) => kindOf(c.label)))
    for (const k of KINDS) if (!seen.has(k)) fail(`#1671: no ${k} prompt was sent in any run, so the scratch-directory search did not read that builder`)
    const given = new Map()   // a directory a prompt gives -> the first label it was given to
    for (const c of allPrompts) {
      const rule = c.prompt.split('\n').filter((l) => l.startsWith('- Your scratch directory is `'))
      if (rule.length !== 1) { fail(`#1671: the ${c.label} prompt has ${rule.length} house rules giving its scratch directory, not one`); continue }
      const dir = (/^- Your scratch directory is `([^`]+)`/.exec(rule[0]) || [])[1]
      if (dir !== own(c)) fail(`#1671: the ${c.label} prompt gives the scratch directory ${dir}, not ${own(c)}, the one named after its label`)
      if (!/put every scratch file there/.test(rule[0])) fail(`#1671: the ${c.label} prompt's scratch-directory rule does not send every scratch file there`)
      if (/scratchpad/i.test(c.prompt.split(dir).join(''))) fail(`#1671: the ${c.label} prompt names the scratchpad outside its own scratch directory ${dir}`)
      const other = given.get(dir)
      if (other !== undefined && other !== c.label) fail(`#1671: the ${c.label} and ${other} agents are given one scratch directory, ${dir}`)
      if (other === undefined) given.set(dir, c.label)
    }
  }

  // The launch in whenToUse (#522): /review-queue shows meta and then a launch by name, which runs a
  // session's snapshot with no arguments and halts as a bad launch. whenToUse names the working one:
  // by scriptPath, with the required repo, date and wt. The check is held to itself: a whenToUse with
  // any one of those words taken out is reported as lacking it.
  checks++
  {
    const meta = loadMeta()
    if (!meta) fail('meta could not be read from the script')
    else {
      const gaps = launchGaps(meta.whenToUse)
      if (gaps.length) fail(`meta.whenToUse does not name ${gaps.join(', ')} of the scriptPath launch`)
      for (const w of LAUNCH_WORDS) {
        const cut = String(meta.whenToUse || '').split(w).join('')
        if (!launchGaps(cut).includes(w)) fail(`the whenToUse check misses a whenToUse with ${w} taken out`)
      }
    }
  }
} catch (e) {
  console.error(`review-queue tests: the script did not run: ${e && e.stack ? e.stack : e}`)
  process.exit(2)
}

if (failures.length) {
  console.log(`review-queue tests: FAILED, ${failures.length} failure(s) in ${checks} checks, on ${path.basename(scriptPath)}:`)
  failures.forEach((f) => console.log(`  - ${f}`))
  process.exit(1)
}
console.log(`review-queue tests: pass: ${checks} checks, on ${path.basename(scriptPath)}`)
