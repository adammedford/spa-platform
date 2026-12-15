// The gate-evidence script's test companion. Owner: integrator. Tracked beside the script (#265),
// named for it as truth-audit_tests.mjs and pins-sweep_tests.mjs are for theirs.
//
//   node .claude/workflows/gate-evidence_tests.mjs [script]
//
// Runs gate-evidence.js end to end with agent, parallel, log and phase stubbed, and with git and gh
// stubbed where the script reaches them: through its agents, each of which the stub plays from a
// served fixture as its prompt asks. The Scope agent serves the ladder, the tag listings, origin's
// main, the gate's row of the gates table, the table lines of the export, the test id register and
// the gate register (#328, #403), the roadmap script's row and ticket states, the change requests,
// the open issues, CI, the count of merges since the previous tag, and the durable results it reads
// from disk under the run's log for the base it resolved; the Reviews agents serve the merges on the
// lines of the listing their prompt names, each with its review record (#1207); the Locate agents serve
// the tests citing the ids their prompt names; the Prove agents play each item their prompt lists
// and write its result file; the Row-audit agents serve each row's merges; the Report agent writes
// the report its prompt carries and creates or edits the issue its prompt names. No agent, gh, git
// or network call is made. The script's repo argument is a throwaway git repository with this
// repository's .gitignore, so a write outside the log shows in that repository's status. Every
// stub's return is validated against the schema the script passed. Exits 0 when every check holds,
// 1 when one fails (each failure printed), 2 when the script cannot run. Its last line is its verdict.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const scriptPath = process.argv[2] || path.join(here, 'gate-evidence.js')
const top = path.resolve(here, '..', '..')
const SHA = 'a'.repeat(40)
const OTHER = 'c'.repeat(40)
const DATE = '2026-10-21'
const LOG_REL = '.scratch/gate-evidence/log'
// A fixture's issue number, built so the steering check's citation search does not read the made-up
// issues of these fixtures as citations.
const cite = (n) => '#' + n

// ---------------------------------------------------------------- a minimal JSON Schema check
const validate = (schema, value, where = '$') => {
  const bad = []
  if (!schema) return [`${where}: no schema`]
  const t = schema.type
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value
  if (t && !(t === kind || (t === 'number' && kind === 'integer'))) return [`${where}: ${kind}, expected ${t}`]
  if (schema.enum && !schema.enum.includes(value)) bad.push(`${where}: ${JSON.stringify(value)} not in ${schema.enum.join('|')}`)
  if (t === 'object') {
    for (const k of schema.required || []) if (!(k in value)) bad.push(`${where}.${k}: missing`)
    for (const [k, s] of Object.entries(schema.properties || {})) if (k in value) bad.push(...validate(s, value[k], `${where}.${k}`))
  }
  if (t === 'array' && schema.items) value.forEach((v, i) => bad.push(...validate(schema.items, v, `${where}[${i}]`)))
  return bad
}

// ---------------------------------------------------------------- the trunk the stubs serve
const LADDER = [
  ['S1', 'G1a', 'skeleton-v1'], ['S2', 'G0', 'g0-mechanism'], ['S3', 'G1b', 'contracts-v1'], ['S4', 'G2', 'g2-local-slice'],
  ['S5', 'G3', 'g3-deployed-slice'], ['S6', 'G4', 'g4-negative-green'], ['S7', 'G5', 'g5-phase-1-accepted'],
  ['S8', 'G6', 'g6-continuity'], ['S9', 'G7', 'g7-pingfederate'], ['S10', 'G8', 'g8-enterprise-ready'], ['SX', 'none', '—'],
].map(([stage, gate, tag]) => ({ stage, gate, tag }))
const TAGGED = ['skeleton-v1', 'g0-mechanism', 'contracts-v1', 'g2-local-slice']
const range = (p, a, b) => Array.from({ length: b - a + 1 }, (_, i) => `${p}-${String(a + i).padStart(2, '0')}`)
const ids = (list, tiers) => list.map((id) => ({ id, tiers }))
const row = (r, owner = 'ws1-aws', idsNamed = []) => ({ row: r, owner, doneWhen: `the tests of ${r} pass`, ids: idsNamed })
// The gates the stub's Scope agent reads. G3: deployed F- clauses and P- checks, whose cell gives the
// P- ids no tier, so their rows do (#328); G4: 26 hermetic N- ids and N-26 deployed; G6 has no row
// here, since the export's table stops at G5 and contracts/gates.md defines it (#364). READY is a
// gate with nothing withheld.
const GATES = {
  G3: { exitTest: 'F-01 to F-06 and F-08, deployed. P-01 to P-06.', ids: [...ids([...range('F', 1, 6), 'F-08'], ['D']), ...ids(range('P', 1, 6), [])], rows: [row('1.5', 'ws1-aws', ['P-04']), row('1.7'), row('6.9', 'ws6-verification')] },
  G4: { exitTest: 'N-01 to N-25 and N-27, hermetic. The deployed subset, which adds N-26.', ids: [...ids([...range('N', 1, 25), 'N-27'], ['H']), ...ids(['N-26'], ['D'])], rows: [row('6.3', 'ws6-verification')] },
  G5: { exitTest: 'F-07 in both tiers, and all seven acceptance criteria signed off', ids: ids(['F-07'], ['H', 'D']), rows: [row('6.7', 'ws6-verification')], criteria: [{ criterion: '6 Third SPA onboarded', ids: ['F-07'] }] },
}
const READY = { exitTest: 'N-01 to N-03, hermetic.', ids: ids(range('N', 1, 3), ['H']), rows: [row('4.1', 'ws4-api', ['N-01']), row('4.2', 'ws4-api')] }
// The table lines the Scope agent copies from the two documents that hold test ids (#328), read here
// from the committed files, as `git show <base>:<path> | grep -E '^[|]'` prints them, so the
// companion holds the script to the export and the register as they are and not to a copy of them
// (Q42 of #349; CODING_STANDARDS.md -> "A guard reads the thing it guards"). A case that needs
// other rows edits these lines: a row dropped, added after another, or a cell rewritten.
const EXPORT = 'docs/plan/04-tests.md'
const REGISTER = 'contracts/test-ids.md'
const tableLines = (rel) => fs.readFileSync(path.join(top, rel), 'utf8').split('\n').filter((l) => l.startsWith('|'))
const EXPORT_LINES = tableLines(EXPORT)
const REGISTER_LINES = tableLines(REGISTER)
// The one line whose first cell is `first`; a fixture that names a row the file lacks is an error,
// not a quietly different case.
const lineOf = (lines, first) => {
  const found = lines.filter((l) => l.split('|')[1].trim() === first)
  if (found.length !== 1) throw new Error(`the committed table lines carry ${found.length} rows whose first cell is ${first}, expected one`)
  return found[0]
}
const without = (lines, first) => { const l = lineOf(lines, first); return lines.filter((x) => x !== l) }
const after = (lines, first, added) => { const l = lineOf(lines, first); return lines.flatMap((x) => (x === l ? [x, added] : [x])) }
const rewrite = (lines, first, from, to) => { const l = lineOf(lines, first); if (!l.includes(from)) throw new Error(`the row ${first} has no ${from}`); return lines.map((x) => (x === l ? x.replace(from, to) : x)) }
const tables = (exportLines = EXPORT_LINES, registerLines = REGISTER_LINES) => [{ document: EXPORT, lines: exportLines }, { document: REGISTER, lines: registerLines }]
const ID_TABLES = tables()
// The gate register, contracts/gates.md (#403, Q1 and Q6 of #364), as the Scope agent copies its table
// lines. These lines are made here, so each case holds whatever the committed register says, in the
// shape the script's header gives: a one-row gates table, its ids table beneath it, then its criteria
// table. GATE_REGISTER is the committed file's lines when it exists, read as EXPORT_LINES are.
const GATES_DOC = 'contracts/gates.md'
const registerOf = (gate, idRows, criteria = [], exitTest = `the ${gate} fixture's exit test`) => [
  '| Gate | Proves | Exit test | Unblocks | Recorded by |', '| --- | --- | --- | --- | --- |',
  `| ${gate} | What the ${gate} fixture proves | ${exitTest} | The next gate | a fixture decision |`,
  '| Id | Tiers required |', '| --- | --- |',
  ...idRows.map(([id, t]) => `| ${id} | ${t} |`),
  ...(criteria.length ? ['| Criterion | Ids |', '| --- | --- |', ...criteria.map(([c, i]) => `| ${c} | ${i} |`)] : []),
]
const NO_REGISTER = { exists: false, lines: [] }
const GATE_REGISTER = fs.existsSync(path.join(top, GATES_DOC)) ? { exists: true, lines: tableLines(GATES_DOC) } : NO_REGISTER
// An Evidence table row's cells, split on the pipes the report does not escape.
const cells = (line) => line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim())

const MERGES = [{ sha: 'e'.repeat(40), subject: 'Merge task 6.2: the composed suite', pr: 47, head: 'f'.repeat(40), cleared: true, record: 'https://github.com/adammedford/spa-platform/pull/47#issuecomment-1' }]
// n merges, each cleared, with distinct shas; open names the 1-based lines whose review is open.
const manyMerges = (n, open = []) => Array.from({ length: n }, (_, i) => ({ sha: String(i + 1).padStart(40, '0'), subject: `Merge task issue-${i + 1}: work ${i + 1}`, pr: 2000 + i, head: String(i + 1).padStart(40, 'b'), cleared: !open.includes(i + 1), record: open.includes(i + 1) ? 'no record names the head' : `https://github.com/adammedford/spa-platform/pull/${2000 + i}#issuecomment-1` }))
const made = []
process.on('exit', () => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })
const newRepo = () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-evidence-tests-'))
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-evidence-wt-'))
  made.push(repo, wt)
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' })
  git('init', '-q')
  fs.copyFileSync(path.join(top, '.gitignore'), path.join(repo, '.gitignore'))
  fs.writeFileSync(path.join(repo, 'README.md'), 'tracked\n')
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'start')
  return { repo, wt, git, thrown: [], schemaFailures: [], peak: 0, provePeak: 0, gh: [], items: [] }
}

const dataLine = (prompt, marker) => {
  const m = new RegExp(`^${marker}: (.*)$`, 'm').exec(prompt)
  return m ? JSON.parse(m[1]) : null
}
const block = (prompt, name) => {
  const m = new RegExp(`^BEGIN ${name}\\n([\\s\\S]*?)\\nEND ${name}$`, 'm').exec(prompt)
  return m ? m[1] : null
}
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }

// The tests citing an id: served.tests[id], else a composed and an owner test for a hermetic id and a
// deployed browser test beside them for an id the gate requires deployed (its hermetic twins too).
const testsFor = (served, id) => {
  if (served.tests && served.tests[id]) return served.tests[id]
  const t = (name, project, role, tier, extra = {}) => ({ test: name, project, runner: 'dotnet', owner: role === 'composed' ? 'ws6-verification' : 'ws4-api', role, tier, inCi: true, notInCiWhy: '', guards: `what ${id} names`, ...extra })
  const slugId = id.replace('-', '')
  const out = [
    t(`Gateway.ComposedTests.${slugId}Composed`, 'tests/Gateway.ComposedTests', 'composed', 'H'),
    t(`Platform.Security.Tests.${slugId}Owner`, 'tests/Platform.Security.Tests', 'owner', 'H'),
  ]
  if (/^P-/.test(id)) return [t(`plan_${slugId}`, 'infra/envs/poc', 'owner', 'H', { runner: 'terraform', owner: 'ws1-aws' })]
  if ((served.deployedIds || []).includes(id)) out.push(t(`e2e.${slugId}Deployed`, 'tests/e2e', 'other', 'D'))
  return out
}

// served: { ladder, tagsReachable, tagsAll, originMain, baseResolved, gates, rowStates, ticketStates, changeRequests,
//           openIssues, ci, merges, tests: {id: [test]}, outcome: {test: 'proved'|'did-not-fail'|
//           'other-failed'|'red'|'one-mutation'}, audit: {row: [merge]}, deployedIds,
//           nothingFrom: [label], the agents that return nothing, as a failed agent does,
//           mergeCount, the count the Scope agent returns when it is not the merges' own,
//           previousTag, the previous tag the Scope agent returns when it is not the ladder's own,
//           reviewsShort: {label: n}, the entries a Reviews agent leaves off the end of its batch,
//           reviewsLong: {label: n}, the entries of the next lines it adds to the end of its batch,
//           reviewsBadSha: [label], the Reviews agents whose first entry's sha is no commit id,
//           reviewsNextSha: {label: sha}, the sha a Reviews agent reads on the line after its last
//           when it is not the listing's own (#1210); every Reviews agent reads the listing's length
//           as the merges' own, so a served mergeCount that differs is a Scope agent's miscount,
//           reviewsListing: {label: n}, the listing's length a Reviews agent returns when it is not
//           the merges' own; a label served undefined returns a reply with no listingLines,
//           fetchFails, the error of the Scope agent's fetch when it fails,
//           runId, the run id the Scope agent returns when it is not the next of the clock's
//           (undefined returns a reply with none), reportPostsFirst, a Report agent that runs
//           its gh command before it writes the report (#1212) }
// The run id each Scope agent reads, `date -u +%Y%m%dT%H%M%SZ` as the clock would print it, one second
// later each run, so two runs on one base and date share a run log and never a report file.
let runClock = 0
const nextRunId = () => `20261021T${String(++runClock).padStart(6, '0')}Z`
function stub(env, scriptArgs, served) {
  const calls = []
  let inFlight = 0
  let proveInFlight = 0
  globalThis.args = { repo: env.repo, wt: env.wt, ...scriptArgs }
  globalThis.phase = () => {}
  globalThis.log = (m) => { env.logs = env.logs || []; env.logs.push(String(m)) }
  globalThis.parallel = (fns) => Promise.all(fns.map((f) => f().catch((e) => { env.thrown.push(e); return null })))
  const LOG = path.join(env.repo, LOG_REL)
  globalThis.agent = async (prompt, opts) => {
    const label = opts.label
    inFlight++
    env.peak = Math.max(env.peak, inFlight)
    if (label.startsWith('prove')) { proveInFlight++; env.provePeak = Math.max(env.provePeak, proveInFlight) }
    try {
      await new Promise((r) => setTimeout(r, 3))
      calls.push({ label, prompt, schema: opts.schema })
      if ((served.nothingFrom || []).includes(label)) return null
      let out
      if (label === 'scope') {
        const want = dataLine(prompt, 'GATE')
        const baseArg = dataLine(prompt, 'BASE ARGUMENT')
        const originMain = served.originMain || SHA
        const base = baseArg ? (served.baseResolved || baseArg) : originMain
        const ladder = served.ladder || LADDER
        const reach = served.tagsReachable || TAGGED
        const gname = want === 'first untagged' ? (ladder.find((l) => /^G/.test(l.gate) && !reach.includes(l.tag)) || {}).gate || '' : want
        const gates = { ...GATES, ...(served.gates || {}) }
        const gd = gates[gname]
        const prevIdx = ladder.findIndex((l) => l.gate === gname)
        const prev = served.previousTag !== undefined ? { tag: served.previousTag } : ladder.slice(0, Math.max(0, prevIdx)).reverse().find((l) => reach.includes(l.tag))
        const dir = path.join(LOG, 'results', base)
        const durable = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))) : []
        env.durableServed = durable.length
        write(path.join(LOG, `${DATE}-${base.slice(0, 12)}`, 'checkout-at-start.txt'), '')
        out = {
          fetched: true, reason: '', date: DATE, runId: Object.hasOwn(served, 'runId') ? served.runId : nextRunId(), base, originMain,
          tagsReachable: reach, tagsAll: served.tagsAll || reach, ladder,
          gate: gd
            ? { gate: gname, phase: 1, defined: true, exitTest: gd.exitTest, previousTag: prev ? prev.tag : '', ids: gd.ids, criteria: gd.criteria || [], rows: gd.rows }
            : { gate: gname, phase: 2, defined: false, exitTest: '', previousTag: prev ? prev.tag : '', ids: [], criteria: [], rows: [] },
          rowStates: served.rowStates || { '1.5': 'part-landed', '1.7': 'open', '6.9': 'open', '6.3': 'part-landed', '6.7': 'open', '4.1': 'landed', '4.2': 'landed' },
          ticketStates: served.ticketStates || {},
          idTables: served.idTables || ID_TABLES,
          gateRegister: served.gateRegister || GATE_REGISTER,
          changeRequests: served.changeRequests || [], changeRequestsRead: served.changeRequestsRead || { ok: true, why: '' }, openIssues: served.openIssues || [],
          ci: served.ci || { url: 'https://github.com/adammedford/spa-platform/actions/runs/1', sha: base, jobs: [{ name: 'Documents', conclusion: 'success' }, { name: 'Build and test', conclusion: 'skipped' }] },
          lastFull: { sha: 'd'.repeat(40), url: 'https://github.com/adammedford/spa-platform/actions/runs/0' },
          mergeCount: served.mergeCount !== undefined ? served.mergeCount : (served.merges || MERGES).length,
          durable,
        }
        if (served.fetchFails) out = { ...out, fetched: false, reason: served.fetchFails }
      } else if (label.startsWith('reviews')) {
        const [from, to] = dataLine(prompt, 'LINES')
        env.reviewLines = env.reviewLines || []
        env.reviewLines.push([from, to])
        const listing = served.merges || MERGES
        const mine = listing.slice(from - 1, to + ((served.reviewsLong || {})[label] || 0))
        const next = (served.reviewsNextSha || {})[label]
        const listed = Object.hasOwn(served.reviewsListing || {}, label)
        out = {
          listingLines: listed ? served.reviewsListing[label] : listing.length,
          nextSha: next !== undefined ? next : (listing[to] || { sha: '' }).sha,
          merges: mine.slice(0, mine.length - ((served.reviewsShort || {})[label] || 0)),
        }
        if ((served.reviewsBadSha || []).includes(label)) out.merges[0] = { ...out.merges[0], sha: 'not-a-sha' }
      } else if (label.startsWith('locate')) {
        const want = dataLine(prompt, 'IDS') || []
        env.locateIds = env.locateIds || []
        env.locateIds.push(want)
        out = { ids: want.map((id) => ({ id, tests: testsFor(served, id), ownerProof: true, composedProof: true, missing: '', wouldRun: 'the deployed gate runs of row 6.9 over the tunnel of row 1.6b' })) }
      } else if (label.startsWith('prove')) {
        const items = dataLine(prompt, 'ITEMS') || []
        const base = (/worktree add --detach \S+ ([0-9a-f]{40})/.exec(prompt) || [])[1]
        env.items.push(...items)
        out = {
          items: items.map((it) => {
            const o = (served.outcome || {})[it.test] || 'proved'
            const m = (broken, failed, citingFailed) => ({ broken, failed, total: 50, failingNames: citingFailed ? [it.test] : failed ? ['Some.OtherTest'] : [], citingFailed })
            const rec = {
              key: it.key, baseline: o === 'red' ? 'red' : 'green', timedOut: false,
              mutations: o === 'proved' ? [m(`inverted the guard of ${it.id}`, 3, true)]
                : o === 'did-not-fail' ? [m('inverted the guard', 0, false), m('deleted the attribute', 0, false)]
                  : o === 'other-failed' ? [m('swapped two rule ids', 2, false)]
                    : o === 'one-mutation' ? [m('inverted the guard', 0, false)] : [],
              why: '',
            }
            write(it.resultFile, JSON.stringify({ base, id: it.id, test: it.test, project: it.project, ...rec }))
            return rec
          }),
          cleanup: { worktreeRemoved: true, listening: [], checkoutChanged: [] },
        }
      } else if (label.startsWith('audit')) {
        const rows = dataLine(prompt, 'ROWS') || []
        env.auditRows = env.auditRows || []
        env.auditRows.push(rows)
        out = {
          rows: rows.map((r) => ({ row: r.row, merges: (served.audit || {})[r.row] || [{ sha: '1'.repeat(40), subject: `Merge task ${r.row}: the work`, form: 'landed', outstanding: [], ownership: 'pass', ownershipDetail: '' }], why: '' })),
          cleanup: { worktreeRemoved: true, checkoutChanged: [] },
        }
      } else if (label === 'report') {
        const text = block(prompt, 'REPORT')
        const outFile = (/^OUTPUT FILE: (\S+)$/m.exec(prompt) || [])[1]
        const fmt = dataLine(prompt, 'CHECKOUT FORMAT')
        // The file its gh command posts, and what that file held when it posted: before it wrote the
        // report when served.reportPostsFirst, as the second G6 run's Report agent did (#1212).
        const bodyFile = (commands(prompt).map((c) => /^cd \S+ && gh issue (?:edit|create) .*--body-file (\S+)$/.exec(c)).find(Boolean) || [])[1]
        const posted = () => (bodyFile && fs.existsSync(bodyFile) ? fs.readFileSync(bodyFile, 'utf8') : null)
        env.reports = env.reports || []
        const seen = { outFile, bodyFile, existedBefore: fs.existsSync(outFile), body: served.reportPostsFirst ? posted() : undefined }
        write(outFile, text.replace(/^CHECKOUT: pending$/m, fmt.clean))
        if (!served.reportPostsFirst) seen.body = posted()
        env.reports.push(seen)
        const target = dataLine(prompt, 'REPORT ISSUE')
        let issue = 0
        if (target.mode === 'edit') { issue = target.issue; env.gh.push({ action: 'edit', issue, title: target.title, body: seen.body }) }
        if (target.mode === 'create') { issue = 950; env.gh.push({ action: 'create', title: target.title, body: seen.body }) }
        out = { checkout: served.reportCheckout || { trackedChanged: [], newUntracked: [] }, worktreesLeft: [], issue, url: `https://github.com/adammedford/spa-platform/issues/${issue}`, posted: true, reason: '' }
      } else throw new Error(`unexpected agent label ${label}`)
      const bad = validate(opts.schema, out)
      if (bad.length) env.schemaFailures.push(`${label}: ${bad.slice(0, 3).join('; ')}`)
      for (const x of prompt.matchAll(/^PHASE FILE: (\S+)$/gm)) write(x[1], JSON.stringify(out))
      return out
    } finally {
      inFlight--
      if (label.startsWith('prove')) proveInFlight--
    }
  }
  return calls
}

const allCalls = []
const driftAll = []
async function execute(env, scriptArgs = {}, served = {}) {
  const calls = stub(env, scriptArgs, served)
  const src = fs.readFileSync(scriptPath, 'utf8').replace(/^export const meta/m, 'const meta')
  const result = await new Function('return (async () => {' + src + '\n})()')()
  for (const c of calls) allCalls.push({ ...c, repo: env.repo, wt: env.wt })
  for (const f of env.schemaFailures.splice(0)) driftAll.push(f)
  for (const t of env.thrown.splice(0)) driftAll.push(`a thunk threw: ${t}`)
  const labels = calls.map((c) => c.label)
  return { result, calls, labels, n: (p) => labels.filter((l) => l.startsWith(p)).length, prompt: (l) => (calls.find((c) => c.label === l) || {}).prompt || '' }
}
const loadMeta = () => {
  const src = fs.readFileSync(scriptPath, 'utf8')
  const m = /^export const meta = ([\s\S]*?\n})\n/m.exec(src)
  return m ? new Function(`return (${m[1]})`)() : null
}
// The commands a prompt asks an agent to run: its backtick spans, outside the data it carries (a
// BEGIN/END block, or a NAME: [json] line), which are never run.
const commands = (prompt) => {
  const text = prompt.replace(/^BEGIN (\S+)\n[\s\S]*?\nEND \1$/gm, '').replace(/^[A-Z][A-Z ]*: [[{"].*$/gm, '')
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1])
}
const section = (text, heading) => {
  const m = new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(text || '')
  return m ? m[1] : null
}
const tableRow = (text, id) => ((section(text, 'Evidence') || '').split('\n').find((l) => l.startsWith(`| ${id} |`)) || '')

const failures = []
const fail = (msg) => failures.push(msg)
let checks = 0

try {
  // 1. Box 2: meta names gate-evidence and the six phases; exactly the arguments of #80 ->
  //    "Arguments" are accepted, and anything else stops the run before any agent.
  checks++
  {
    const meta = loadMeta()
    if (!meta || meta.name !== 'gate-evidence') fail(`meta.name is ${meta && meta.name}, expected gate-evidence`)
    const titles = ((meta && meta.phases) || []).map((p) => p.title)
    if (titles.join() !== 'Scope,Reviews,Locate,Prove,Row audit,Report') fail(`meta phases ${titles.join(', ')}; expected Scope, Reviews, Locate, Prove, Row audit, Report`)
    for (const [label, a] of [
      ['an unknown argument', { files: ['x'] }],
      ['dryRun, which this workflow does not take', { dryRun: true }],
      ['maxParallel zero', { maxParallel: 0 }],
      ['mutationCap zero', { mutationCap: 0 }],
      ['auditRows as a string', { auditRows: 'false' }],
      ['a relative repo', { repo: 'spa-platform' }],
      ['wt inside the repository', (env) => ({ wt: `${env.repo}/wt` })],
      ['a bad date', { date: '21-10-2026' }],
      ['only not ids', { only: ['N16'] }],
      ['skipIds empty', { skipIds: [] }],
      ['a gate that is not one', { gate: 'S5' }],
    ]) {
      const env = newRepo()
      const { result, calls } = await execute(env, typeof a === 'function' ? a(env) : a)
      if (!result || !/bad launch/.test(result.halted || '') || calls.length) fail(`${label}: ${calls.length} agent(s) ran; returned ${JSON.stringify(result).slice(0, 200)}`)
    }
    const env = newRepo()
    const all = { gate: 'G4', maxParallel: 2, mutationCap: 2, auditRows: true, base: SHA, date: DATE, only: ['N-01', 'N-02'], skipIds: ['N-02'] }
    const { result } = await execute(env, all)
    if (result.halted) fail(`the ten arguments were refused: ${result.halted}`)
    if (result.gate !== 'G4') fail(`gate G4 ran ${result.gate}`)
  }

  // 2. Box 4: with no gate, the run picks the first ladder gate whose tag the stubbed listing does not
  //    reach.
  checks++
  {
    const a = await execute(newRepo())
    if (a.result.gate !== 'G3' || a.result.tag !== 'g3-deployed-slice') fail(`with G2 the last tag reached, the default gate is ${a.result.gate} (${a.result.tag}), expected G3`)
    if (dataLine(a.prompt('scope'), 'GATE') !== 'first untagged') fail('the Scope prompt was not asked for the first untagged gate')
    const b = await execute(newRepo(), {}, { tagsReachable: [...TAGGED, 'g3-deployed-slice'] })
    if (b.result.gate !== 'G4') fail(`with g3-deployed-slice reached, the default gate is ${b.result.gate}, expected G4`)
    // Out of order: the ladder's order decides, not the listing's.
    const c = await execute(newRepo(), {}, { tagsReachable: ['g2-local-slice', 'skeleton-v1', 'contracts-v1', 'g0-mechanism', 'g4-negative-green'] })
    if (c.result.gate !== 'G3') fail(`with g4 reached but not g3, the default gate is ${c.result.gate}, expected G3`)
    const named = await execute(newRepo(), { gate: 'G5' })
    if (named.result.gate !== 'G5' || dataLine(named.prompt('scope'), 'GATE') !== 'G5') fail(`gate G5 ran ${named.result.gate}`)
  }

  // 3. Box 5: each refusal ends the run with a report saying why, and no Prove agent is dispatched.
  checks++
  {
    for (const [label, a, served, why] of [
      ['base differs from origin', { base: 'feature' }, { baseResolved: OTHER }, /trunk differs from origin/],
      ['the gate\'s tag exists', { gate: 'G3' }, { tagsAll: [...TAGGED, 'g3-deployed-slice'] }, /tag g3-deployed-slice already exists/],
      // A gate neither the gates table nor the gate register defines (#403, Q3 of #364): with no
      // register at base, and with a register that defines another gate only.
      ['a gate neither table defines', { gate: 'G6' }, { gateRegister: NO_REGISTER }, /G6 has no exit test: neither the gates table nor the gate register defines one/],
      ['a gate neither table defines, by default', {}, { gateRegister: NO_REGISTER, tagsReachable: [...TAGGED, 'g3-deployed-slice', 'g4-negative-green', 'g5-phase-1-accepted'] }, /G6 has no exit test: neither the gates table nor the gate register defines one/],
      ['a gate the register does not define', { gate: 'G6' }, { gateRegister: { exists: true, lines: registerOf('G7', [['N-01', 'H']]) } }, /G6 has no exit test: neither the gates table nor the gate register defines one/],
    ]) {
      const env = newRepo()
      const { result, labels, n } = await execute(env, a, served)
      if (n('prove') || n('locate') || n('audit')) fail(`${label}: dispatched ${labels.join(', ')}`)
      if (labels.join() !== 'scope,report') fail(`${label}: dispatched ${labels.join(', ')}, expected scope then report`)
      if (result.verdict !== 'tag withheld' || !result.reasons.some((r) => why.test(r))) fail(`${label}: verdict ${result.verdict}, reasons ${JSON.stringify(result.reasons)}`)
      if (!why.test(result.report.text) || !/stopped after Scope/.test(result.report.text)) fail(`${label}: the report does not say why: ${(result.report.text || '').slice(0, 300)}`)
      if (env.gh.length !== 1) fail(`${label}: ${env.gh.length} report writes`)
    }
    // The base matching origin is not refused, so the base check above can fail.
    const ok = await execute(newRepo(), { base: 'main' }, { baseResolved: SHA })
    if (ok.result.refused) fail(`a base equal to origin's main was refused: ${JSON.stringify(ok.result.reasons)}`)
  }

  // 4. Box 6: fan-out bounds.
  checks++
  {
    // G4: 27 ids, 9 landed rows, a cap of 20 over many projects.
    const rows = Array.from({ length: 9 }, (_, i) => row(`4.${i + 1}`, 'ws4-api'))
    const states = Object.fromEntries(rows.map((r) => [r.row, 'landed']))
    const tests = {}
    for (const id of [...range('N', 1, 25), 'N-27']) tests[id] = [{ test: `T.${id}`, project: `tests/Project${id}`, runner: 'dotnet', owner: 'ws4-api', role: 'owner', tier: 'H', inCi: true, notInCiWhy: '', guards: 'g' }]
    for (const mp of [3, 2, 1]) {
      const env = newRepo()
      const { result, n } = await execute(env, { gate: 'G4', mutationCap: 20, maxParallel: mp }, { gates: { G4: { ...GATES.G4, rows } }, rowStates: states, tests })
      if (n('scope') !== 1) fail(`maxParallel ${mp}: ${n('scope')} Scope agents`)
      if (n('locate') < 1 || n('locate') > 3) fail(`maxParallel ${mp}: ${n('locate')} Locate agents for 27 ids, expected 1 to 3`)
      const located = (env.locateIds || []).flat().sort()
      if (located.length !== 27 || new Set(located).size !== 27) fail(`maxParallel ${mp}: the Locate agents were given ${located.length} ids`)
      if (n('prove') > mp || n('prove') < 1) fail(`maxParallel ${mp}: ${n('prove')} Prove agents`)
      if (env.provePeak > mp) fail(`maxParallel ${mp}: ${env.provePeak} Prove agents in flight`)
      if (env.peak > mp) fail(`maxParallel ${mp}: ${env.peak} agents in flight`)
      if (env.items.length !== 20) fail(`maxParallel ${mp}: ${env.items.length} items dealt under a cap of 20`)
      if (n('audit') !== 3) fail(`maxParallel ${mp}: ${n('audit')} Row-audit agents for 9 rows, expected 3`)
      if ((env.auditRows || []).some((b) => b.length > 4)) fail(`maxParallel ${mp}: a Row-audit agent holds more than four rows`)
      if (n('report') !== 1) fail(`maxParallel ${mp}: ${n('report')} Report agents`)
      if (result.halted) fail(`maxParallel ${mp}: halted ${result.halted}`)
    }
    const env = newRepo()
    await execute(env, { gate: 'G4', mutationCap: 20 }, { gates: { G4: { ...GATES.G4, rows } }, rowStates: states, tests })
    if (env.peak !== 3) fail(`the default maxParallel peaked at ${env.peak}, expected exactly 3`)
    // Four rows are one agent, five are two.
    for (const [k, want] of [[4, 1], [5, 2], [1, 1]]) {
      const rs = rows.slice(0, k)
      const r = await execute(newRepo(), { gate: 'G4' }, { gates: { G4: { ...GATES.G4, rows: rs } }, rowStates: states, tests })
      if (r.n('audit') !== want) fail(`${k} landed rows made ${r.n('audit')} Row-audit agents, expected ${want}`)
    }
  }

  // 5. Box 7: items are dealt round-robin across ids and cut at the cap; the untried appear as
  //    "not mutated this run".
  checks++
  {
    const three = (id) => ['composed', 'owner', 'other'].map((role, i) => ({ test: `${id}.${role}`, project: `tests/P${i}`, runner: 'dotnet', owner: 'ws4-api', role, tier: 'H', inCi: true, notInCiWhy: '', guards: 'g' }))
    const env = newRepo()
    const { result } = await execute(env, { gate: 'G4', mutationCap: 4 }, {
      gates: { G4: { exitTest: 'N-01 to N-03, hermetic.', ids: ids(range('N', 1, 3), ['H']), rows: [] } },
      tests: { 'N-01': three('N-01'), 'N-02': three('N-02'), 'N-03': three('N-03') },
    })
    const dealt = env.items.map((i) => i.test).sort()
    const want = ['N-01.composed', 'N-02.composed', 'N-03.composed', 'N-01.owner'].sort()
    if (dealt.join() !== want.join()) fail(`a cap of 4 over three ids of three tests dealt ${dealt.join(', ')}, expected ${want.join(', ')}`)
    if ((result.notMutatedThisRun || []).length !== 5) fail(`the return lists ${(result.notMutatedThisRun || []).length} untried items, expected 5`)
    if (!/N-03\.owner \(tests\/P1, ws4-api\): not mutated this run/.test(tableRow(result.report.text, 'N-03'))) fail(`N-03's untried owner test is not "not mutated this run": ${tableRow(result.report.text, 'N-03')}`)
    if (!/N-01\.owner[^;]*: proved/.test(tableRow(result.report.text, 'N-01'))) fail(`N-01's second test was dealt but not shown proved: ${tableRow(result.report.text, 'N-01')}`)
    if (result.counts.notMutated !== 5 || result.counts.proved !== 4) fail(`counts ${JSON.stringify(result.counts)}, expected 4 proved and 5 not mutated`)
    // A deployed-tier test, and a test CI does not run, are never dealt.
    const d = newRepo()
    await execute(d, { gate: 'G3', mutationCap: 30 }, { deployedIds: [...range('F', 1, 6), 'F-08'] })
    if (d.items.some((i) => /Deployed$/.test(i.test))) fail('a deployed-tier test was dealt to a Prove agent')
  }

  // 6. Box 8: a second run on the same base reuses the first run's durable files, dispatches no Prove
  //    agent and produces an identical evidence table; a run on a different base ignores them.
  checks++
  {
    const env = newRepo()
    const served = { gates: { G4: { ...GATES.G4, rows: [] } } }
    const a = await execute(env, { gate: 'G4', mutationCap: 60 }, served)
    if (!a.n('prove')) fail('the first run dispatched no Prove agent')
    const files = fs.readdirSync(path.join(env.repo, LOG_REL, 'results', SHA))
    if (files.length !== env.items.length) fail(`the first run wrote ${files.length} durable files for ${env.items.length} items`)
    const b = await execute(env, { gate: 'G4', mutationCap: 60 }, served)
    if (b.n('prove')) fail(`the second run on the same base dispatched ${b.n('prove')} Prove agent(s)`)
    if (!env.durableServed) fail('the second run\'s Scope agent read no durable file')
    if (section(a.result.report.text, 'Evidence') !== section(b.result.report.text, 'Evidence') || !section(a.result.report.text, 'Evidence')) fail('the second run\'s evidence table differs from the first\'s')
    if (a.result.report.text !== b.result.report.text) fail('the second run\'s report differs from the first\'s')
    if (b.result.reused !== files.length) fail(`the second run reused ${b.result.reused} results, expected ${files.length}`)
    // A third run, wider: only the tests the first did not reach are dealt.
    const before = env.items.length
    const capped = newRepo()
    await execute(capped, { gate: 'G4', mutationCap: 4 }, served)
    const firstFour = capped.items.map((i) => i.key)
    await execute(capped, { gate: 'G4', mutationCap: 4 }, served)
    const second = capped.items.slice(4).map((i) => i.key)
    if (second.length !== 4 || second.some((k) => firstFour.includes(k))) fail(`a capped rerun dealt again what the first had proved: ${second.join(', ')}`)
    // A different base starts clean.
    const c = await execute(env, { gate: 'G4', mutationCap: 60 }, { ...served, originMain: OTHER })
    if (!c.n('prove') || c.result.base !== OTHER) fail(`a run on a new base dispatched ${c.n('prove')} Prove agents at ${c.result.base}`)
    if (env.items.length - before !== before) fail(`a run on a new base dealt ${env.items.length - before} items, expected all ${before}`)
  }

  // 7. Box 9: the verdict rules.
  checks++
  {
    const ready = await execute(newRepo(), { gate: 'G3' }, { gates: { G3: READY } })
    if (ready.result.verdict !== 'tag ready' || ready.result.reasons.length) fail(`with nothing withheld the verdict is ${ready.result.verdict}: ${JSON.stringify(ready.result.reasons)}`)
    if (!/\*\*Verdict:\*\* tag ready/.test(ready.result.report.text)) fail('the ready report does not say tag ready')
    const base = { gates: { G3: READY } }
    for (const [label, served, args, why] of [
      ['a required id is not proved at its tier', { ...base, tests: { 'N-02': [{ test: 'T.N02', project: 'tests/X', runner: 'dotnet', owner: 'ws4-api', role: 'owner', tier: 'H', inCi: false, notInCiWhy: 'the project is not in the solution', guards: 'g' }] } }, {}, /N-02 is not proved at the hermetic tier: not in CI/],
      ['a required id with no citing test', { ...base, tests: { 'N-03': [] } }, {}, /N-03 is not proved at the hermetic tier: no citing test/],
      ['a citing test did not fail', { ...base, outcome: { 'Gateway.ComposedTests.N02Composed': 'did-not-fail' } }, {}, /Gateway\.ComposedTests\.N02Composed, citing N-02, did not fail/],
      ['a mutation that failed other tests only', { ...base, outcome: { 'Gateway.ComposedTests.N01Composed': 'other-failed' } }, {}, /N01Composed, citing N-01, did not fail/],
      ['a baseline that is red', { ...base, outcome: { 'Gateway.ComposedTests.N01Composed': 'red' } }, {}, /N-01 is not proved at the hermetic tier: baseline red/],
      ['a red baseline says trunk is not green', { ...base, outcome: { 'Gateway.ComposedTests.N01Composed': 'red' } }, {}, /tests\/Gateway\.ComposedTests failed unmutated at base, so trunk is not green here/],
      // N-99, far past the register's next N id, so no numbering turns this case green by accident:
      // these named N-28 until #538 numbered it, and went red on main without running (#364).
      ['an id in neither document, with no tier', { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'N-99', tiers: [] }] } } }, {}, /N-99 is in neither .*so it is unknown: it was not tiered or judged/],
      ['an id in neither document, though the cell tiers it', { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'N-99', tiers: ['H'] }] } } }, {}, /N-99 is in neither .*so it is unknown: it was not tiered or judged/],
      ['an id no row and no cell tiers', { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'P-04', tiers: [] }] } }, idTables: tables(EXPORT_LINES, without(REGISTER_LINES, 'P-04 to P-06')) }, {}, /the exit test gives P-04 no tier and no row of .* gives it one, so it was not judged/],
      ['an id whose rows disagree', { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'P-04', tiers: [] }] } }, idTables: tables(EXPORT_LINES, after(REGISTER_LINES, 'P-04 to P-06', '| P-04 | H | a second tier row |')) }, {}, /the exit test gives P-04 no tier and its rows disagree/],
      ['an unreadable Tier cell', { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'P-04', tiers: [] }] } }, idTables: tables(EXPORT_LINES, rewrite(REGISTER_LINES, 'P-04 to P-06', '| D |', '| deployed |')) }, {}, /P-04's Tier cell "deployed" in contracts\/test-ids\.md is not H, L or D, or a list of them/],
      ['no table line read from either document', { gates: { G3: READY }, idTables: [] }, {}, /returned no table line of docs\/plan\/04-tests\.md/],
      ['no table line read from the register', { gates: { G3: READY }, idTables: tables(EXPORT_LINES, []) }, {}, /returned no table line of contracts\/test-ids\.md, so no id it lists could be tiered from it/],
      ['the register given twice', { gates: { G3: READY }, idTables: [...ID_TABLES, { document: REGISTER, lines: REGISTER_LINES }] }, {}, /returned more than one copy of contracts\/test-ids\.md/],
      ['table lines of a third document', { gates: { G3: READY }, idTables: [...ID_TABLES, { document: 'docs/plan/01-plan.md', lines: ['| ID | Tier |', '| --- | --- |', '| N-01 | D |'] }] }, {}, /table lines of "docs\/plan\/01-plan\.md", which is neither docs\/plan\/04-tests\.md nor contracts\/test-ids\.md, so they were not read/],
      ['a row whose cells do not match its header', { gates: { G3: READY }, idTables: tables(rewrite(EXPORT_LINES, 'N-05', '| H, D |', '|')) }, {}, /a row of docs\/plan\/04-tests\.md for N-05 has 3 cells where its table's header has 4, so it was not read/],
      ['an id retired in the register', { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'P-07', tiers: ['H'] }] } }, idTables: tables(EXPORT_LINES, rewrite(REGISTER_LINES, 'P-07', 'ADR-0016 decision 7', 'Retired; ADR-0016 decision 7')) }, {}, /P-07 is retired in contracts\/test-ids\.md, so it was not judged/],
      ['an id both documents define', { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'N-04', tiers: ['H'] }] } }, idTables: tables(EXPORT_LINES, after(REGISTER_LINES, 'P-07', '| N-04 | A second home | Rejected | H, D | none |')) }, {}, /N-04 is listed by both docs\/plan\/04-tests\.md and contracts\/test-ids\.md, so it was not judged/],
      ['an id the Scope agent returned malformed', { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'N-4', tiers: ['H'] }] } } }, {}, /"N-4" .*was not judged/],
      ['a row is not done', { ...base, audit: { '4.1': [{ sha: '2'.repeat(40), subject: 'Merge task 4.1: x', form: 'landed', outstanding: ['Outstanding test ids: N-01 (4.1)'], ownership: 'pass', ownershipDetail: '' }] } }, {}, /row 4\.1 is not done/],
      ['a row whose merge crosses owners', { ...base, audit: { '4.2': [{ sha: '3'.repeat(40), subject: 'Merge task 4.2: x', form: 'landed', outstanding: [], ownership: 'fail', ownershipDetail: 'src/Platform.Identity/X.cs is ws3-oauth' }] } }, {}, /row 4\.2 is not done/],
      ['a row with an open change request', { ...base, changeRequests: [{ number: 900, title: 'x', state: 'OPEN', labels: ['change-request', 'ready-for-human'], rowsLine: '**Rows:** 4.2', blocking: [] }] }, {}, /row 4\.2 is not done/],
      ['trunk differs from origin', base, { base: 'feature' }, /trunk differs from origin/],
      ['a merge since the previous tag has an open review', { ...base, merges: [{ sha: '9'.repeat(40), subject: 'Merge task 4.2: x', pr: 70, head: '8'.repeat(40), cleared: false, record: 'no record names the head' }] }, {}, /merge 999999999999 since g2-local-slice has an open review/],
      ['a part-landed row', { ...base, rowStates: { '4.1': 'landed', '4.2': 'part-landed' } }, {}, /row 4\.2 is not done/],
    ]) {
      const r = await execute(newRepo(), { gate: 'G3', ...args }, { baseResolved: OTHER, ...served })
      if (r.result.verdict !== 'tag withheld' || !r.result.reasons.some((x) => why.test(x))) fail(`${label}: verdict ${r.result.verdict}, reasons ${JSON.stringify(r.result.reasons)}`)
      if (!why.test(r.result.report.text)) fail(`${label}: the report does not name the reason`)
    }
    // A deployed clause is never counted as proved, even when a test claims the deployed tier and a
    // durable record claims it proved.
    const env = newRepo()
    const dTest = { test: 'e2e.F01Deployed', project: 'tests/e2e', runner: 'dotnet', owner: 'ws6-verification', role: 'composed', tier: 'D', inCi: true, notInCiWhy: '', guards: 'g' }
    const forged = path.join(env.repo, LOG_REL, 'results', SHA, 'forged.json')
    write(forged, JSON.stringify({ base: SHA, key: 'F-01|e2e.F01Deployed|tests/e2e', id: 'F-01', test: 'e2e.F01Deployed', project: 'tests/e2e', baseline: 'green', timedOut: false, mutations: [{ broken: 'x', failed: 1, total: 1, failingNames: ['e2e.F01Deployed'], citingFailed: true }], why: '' }))
    const dep = await execute(env, { gate: 'G3' }, { gates: { G3: { exitTest: 'F-01, deployed.', ids: ids(['F-01'], ['D']), rows: [] } }, tests: { 'F-01': [dTest] } })
    if (dep.result.verdict !== 'tag withheld' || !dep.result.reasons.some((x) => /F-01 is not proved at the deployed tier: deployed, not run here/.test(x))) fail(`a deployed clause: ${dep.result.verdict} ${JSON.stringify(dep.result.reasons)}`)
    if (dep.result.counts.notRunHere !== 1 || dep.result.counts.proved !== 0) fail(`a deployed clause counted ${JSON.stringify(dep.result.counts)}`)
    if (!/deployed, not run here \(would run it: the deployed gate runs/.test(tableRow(dep.result.report.text, 'F-01'))) fail(`the deployed row does not name what would run it: ${tableRow(dep.result.report.text, 'F-01')}`)
    // The open reviews are the range's merges (docs/agents/landing-work.md -> "Gates"), so a direct
    // commit on trunk, such as a generated roadmap refresh, is not read as a merge with no review.
    if (!commands(ready.prompt('scope')).some((c) => /\brev-list --count --first-parent --merges <previousTag>\.\.<base>/.test(c))) fail('the Scope prompt does not count the merges since the previous tag with --first-parent --merges')
    if (!commands(ready.prompt('reviews-1')).some((c) => new RegExp(`\\blog --first-parent --merges --format=%H%x09%s g2-local-slice\\.\\.${SHA} \\| sed -n '1,1p'`).test(c))) fail(`the Reviews prompt does not list its lines of the merges since the previous tag with --first-parent --merges: ${JSON.stringify(commands(ready.prompt('reviews-1')).filter((c) => /\blog\b/.test(c)))}`)
    // A row's merges are every merge naming it, not the first-parent line alone: a row landed through
    // an overnight run has its "Merge task <id>" under the trunk's "Land the overnight run" merge (#1143).
    const step2 = (ready.prompt('audit-1').match(/^2\. Per row:[^\n]*/m) || [''])[0]
    const listing = commands(step2).filter((c) => /\blog\b.*--format=%H%x09%s/.test(c))
    if (!listing.length || !listing.every((c) => /\blog --merges\b/.test(c)) || listing.some((c) => /--first-parent/.test(c))) fail(`the Row-audit prompt's step 2 does not read the row's merges with --merges and without --first-parent: ${JSON.stringify(listing)}`)
    // With --merges the walk reaches the merges made on a task branch, which brought main or another
    // branch into it; their subjects name the task, but none is the row's merge (#1143).
    if (!/A merge into the task's own branch, whose subject is "Merge <from> into task\/<branch>", is not the row's merge: leave it out\./.test(step2)) fail(`the Row-audit prompt's step 2 does not leave out a merge into the task's own branch: ${step2}`)
    // A landed row whose audit read no merge naming it is not done: nothing was read, so no
    // Outstanding line and no ownership check held it (#1143).
    {
      const none = await execute(newRepo(), { gate: 'G3' }, { baseResolved: OTHER, ...base, audit: { '4.2': [] } })
      if (none.result.verdict !== 'tag withheld' || !none.result.reasons.includes('row 4.2 is not done')) fail(`a landed row whose audit read no merge: verdict ${none.result.verdict}, reasons ${JSON.stringify(none.result.reasons)}`)
      if (!none.result.report.text.includes('the audit read no merge naming it')) fail('a landed row whose audit read no merge: the report does not say the audit read no merge naming it')
    }
    // The report's closing section claims no clean checkout the Report agent did not find.
    const dirty = await execute(newRepo(), { gate: 'G3' }, { gates: { G3: READY }, reportCheckout: { trackedChanged: ['README.md'], newUntracked: [] } })
    const closing = section(dirty.result.report.text, 'What this run did not do') || ''
    if (!/tracked files changed: README\.md/.test(closing) || /wrote no tracked file/.test(closing)) fail(`with README.md changed, the closing section says: ${closing.trim()}`)
    // Both tiers: hermetic proved, deployed not run here, still withheld.
    const g5 = await execute(newRepo(), { gate: 'G5' })
    if (g5.result.verdict !== 'tag withheld' || !g5.result.reasons.some((x) => /F-07 is not proved at the deployed tier/.test(x)) || g5.result.reasons.some((x) => /F-07 is not proved at the hermetic/.test(x))) fail(`F-07 in both tiers: ${JSON.stringify(g5.result.reasons)}`)
    if (!/Acceptance criteria/.test(g5.result.report.text)) fail('G5\'s report does not list its acceptance criteria')
    // A single mutation that failed nothing is not did-not-fail: a second, different one is owed.
    const one = await execute(newRepo(), { gate: 'G3' }, { ...base, outcome: { 'Gateway.ComposedTests.N01Composed': 'one-mutation' } })
    if (one.result.reasons.some((x) => /N01Composed, citing N-01, did not fail/.test(x)) || !/N01Composed[^;]*: not proved: could not run/.test(tableRow(one.result.report.text, 'N-01'))) fail(`one mutation that failed nothing: ${tableRow(one.result.report.text, 'N-01')}`)
    // The report body follows #80's order.
    const order = ['**Run:**', '**Verdict:**', '## Evidence', '## Ids with no failing-capable proof', '## Rows not done', '## Open reviews', '## DRAFT tag message', '## What this run did not do']
    const t = g5.result.report.text
    const at = order.map((h) => t.indexOf(h))
    if (at.some((i) => i < 0) || at.some((i, k) => k && i < at[k - 1])) fail(`the report's sections are out of order or missing: ${JSON.stringify(at)}`)
    if (!/```text\nG5: F-07 in both tiers, and all seven acceptance criteria signed off, proved by https:\/\/github\.com\/adammedford\/spa-platform\/actions\/runs\/1/.test(t)) fail('the DRAFT tag message is not in the landing guide\'s form')
    if (!/Deciding CI: https:\/\/github\.com\/adammedford\/spa-platform\/actions\/runs\/0/.test(t) || !/Build and test skipped/.test(t)) fail('the draft does not name the deciding run and the skipped job')
    for (const k of ['gate', 'base', 'verdict', 'counts', 'rowsNotDone', 'report']) if (!(k in g5.result)) fail(`the return has no ${k}`)
    if (!(g5.result.report.issue === 950 && /issues\/950$/.test(g5.result.report.url))) fail(`the return names report ${JSON.stringify([g5.result.report.issue, g5.result.report.url])}`)
    for (const k of ['proved', 'didNotFail', 'notRunHere', 'notMutated']) if (!Number.isInteger(g5.result.counts[k])) fail(`counts.${k} is not an integer`)
  }

  // 8. Box 10: auditRows false dispatches no Row-audit agent.
  checks++
  {
    const off = await execute(newRepo(), { gate: 'G3', auditRows: false }, { gates: { G3: READY } })
    if (off.n('audit')) fail(`auditRows false dispatched ${off.n('audit')} Row-audit agent(s)`)
    if (!off.result.reasons.some((r) => /row 4\.1 is not done/.test(r)) || !/not audited: auditRows is false/.test(off.result.report.text)) fail('a run that audited no row reports its landed rows as done')
    const on = await execute(newRepo(), { gate: 'G3' }, { gates: { G3: READY } })
    if (!on.n('audit')) fail('auditRows true dispatched no Row-audit agent, so the check above proves nothing')
  }

  // 9. Box 11: with an open "<gate> evidence, <date>" issue in the stubbed listing, the report edits
  //    it and creates no second.
  checks++
  {
    const env = newRepo()
    await execute(env, { gate: 'G3' }, { openIssues: [{ number: 812, title: `G3 evidence, ${DATE}`, rows: [], label: '', assignee: '' }, { number: 813, title: `G4 evidence, ${DATE}`, rows: [], label: '', assignee: '' }] })
    if (env.gh.length !== 1 || env.gh[0].action !== 'edit' || env.gh[0].issue !== 812) fail(`with ${cite(812)} open, the report wrote ${JSON.stringify(env.gh)}`)
    const fresh = newRepo()
    const f = await execute(fresh, { gate: 'G3' }, { openIssues: [{ number: 813, title: `G3 evidence, 2026-10-20`, rows: [], label: '', assignee: '' }] })
    if (fresh.gh.length !== 1 || fresh.gh[0].action !== 'create' || fresh.gh[0].title !== `G3 evidence, ${DATE}`) fail(`with only yesterday's open, the report wrote ${JSON.stringify(fresh.gh)}`)
    if (!/gh issue create --title "G3 evidence, 2026-10-21" --body-file/.test(f.prompt('report')) || /--label/.test(commands(f.prompt('report')).join('\n'))) fail('the create carries a label or the wrong title')
  }

  // 10. Box 12: across every mocked run, no command pushes, merges or tags, and none writes to a
  //     tracked path in the main checkout.
  checks++
  {
    const FORBIDDEN = [/\bgit\b[^`]*\bpush\b/, /\bgit\b(\s+-C\s+\S+)?\s+merge\b(?!-)/, /\bgh\s+pr\s+merge\b/, /\bgit\b(\s+-C\s+\S+)?\s+tag\b/, /\bgh\s+release\b/, /\baws\s/]
    let seen = 0
    for (const c of allCalls) {
      for (const cmd of commands(c.prompt)) {
        seen++
        for (const re of FORBIDDEN) if (re.test(cmd)) fail(`${c.label} asks for a forbidden command: ${cmd}`)
        const main = new RegExp(`git -C ${c.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(checkout|switch|stash|reset|commit|add|rm|restore|clean|rebase|cherry-pick|apply|am)\\b`)
        if (main.test(cmd)) fail(`${c.label} changes the main checkout: ${cmd}`)
        for (const m of cmd.matchAll(/(?:(?:^|\s)>>?|\btee\s+(?:-a\s+)?)\s+(\S+)/g)) {
          const target = m[1]
          if (target === '/dev/null') continue
          if (!(target.startsWith(path.join(c.repo, LOG_REL) + '/') || target.startsWith(c.wt + '/'))) fail(`${c.label} writes ${target}, outside the run's log and worktrees: ${cmd}`)
        }
        for (const m of cmd.matchAll(/worktree add --detach (\S+)/g)) if (!m[1].startsWith(c.wt + '/')) fail(`${c.label} adds a worktree outside wt: ${cmd}`)
      }
    }
    if (seen < 50) fail(`only ${seen} commands were read across the runs, so the search read almost nothing`)
    // The search can fail: a planted tag and a planted push are caught.
    for (const planted of ['git -C /x tag -a g3-deployed-slice', 'git -C /x push origin main', 'git -C /x merge --no-ff y']) if (!FORBIDDEN.some((re) => re.test(planted))) fail(`the forbidden search misses ${planted}`)
    if (FORBIDDEN.some((re) => re.test('git -C /x for-each-ref --merged abc refs/tags'))) fail('the forbidden search refuses a read of the tags')
    // And nothing outside the log appeared in the throwaway repository's status.
    const env = newRepo()
    await execute(env, { gate: 'G4', mutationCap: 6 })
    const status = env.git('status', '--porcelain', '--untracked-files=all').trim()
    if (status) fail(`a run left the throwaway checkout dirty: ${status}`)
  }

  // 11. Box 13: the companion is tracked by its named line, and nothing broader.
  checks++
  {
    const gi = fs.readFileSync(path.join(top, '.gitignore'), 'utf8').split('\n')
    if (!gi.includes('!.claude/workflows/gate-evidence_tests.mjs')) fail('.gitignore has no line !.claude/workflows/gate-evidence_tests.mjs')
    if (gi.some((l) => /^!\.claude\/workflows\/\*?_?tests|^!\.claude\/workflows\/\*\.mjs/.test(l))) fail('.gitignore opens the workflows folder wider than the named companion')
  }

  // 12. A Locate or Row-audit agent that returns nothing is named as failed in the reasons and the
  //     report (#277), never read as ids no test cites or rows nobody audited. Paired with the same
  //     run with every agent answering, which names no agent.
  checks++
  {
    const served = { gates: { G3: READY } }
    const named = (r, re) => r.result.reasons.some((x) => re.test(x)) && re.test(r.result.report.text)
    const LOCATE = /locate-1 returned nothing: N-01 was not located/
    const AUDIT = /audit-1 returned nothing: rows? 4\.1, 4\.2 (was|were) not audited/
    const all = await execute(newRepo(), { gate: 'G3' }, served)
    if (named(all, LOCATE) || named(all, AUDIT)) fail(`with every agent answering, a Locate or Row-audit agent is named as failed: ${JSON.stringify(all.result.reasons)}`)
    const locate = await execute(newRepo(), { gate: 'G3' }, { ...served, nothingFrom: ['locate-1'] })
    if (locate.result.verdict !== 'tag withheld' || !named(locate, LOCATE)) fail(`a null locate-1 is not named in the reasons and the report: ${JSON.stringify(locate.result.reasons)}`)
    const audit = await execute(newRepo(), { gate: 'G3' }, { ...served, nothingFrom: ['audit-1'] })
    if (audit.result.verdict !== 'tag withheld' || !named(audit, AUDIT)) fail(`a null audit-1 is not named in the reasons and the report: ${JSON.stringify(audit.result.reasons)}`)
  }

  if (driftAll.length) fail(`schema drift or thrown thunks:\n  ${driftAll.join('\n  ')}`)
  // The edit rule (#109, Q164 of #286): every prompt that carries the house rules carries the amended
  // line verbatim, Edit and Write both, and no prompt still carries the Edit-only line it replaced.
  checks++
  {
    const EDIT_RULE = '- To change an existing file with Edit or Write, open it with the Read tool first in this session, not with `cat`, `head` or `sed -n`: for a file you will change, this rule overrides the auto-mode advice to read with Bash. Open it with Read again after anything else wrote it (a script, the check, a merge, `git`). Otherwise make the change with a short script written to a file under your scratchpad and run by its path. Edit and Write refuse a file not read since its last write: 16 calls went to that refusal on 2026-10-18 and 16 over the four launches from 2026-10-19 to 2026-10-21 (#109).'
    const housed = allCalls.filter((c) => /(House|Read-only) rules \(/.test(c.prompt))
    if (!housed.length) fail('no prompt carries the house rules, so the edit-rule search read nothing')
    for (const c of housed) if (!c.prompt.includes(EDIT_RULE)) fail(`the ${c.label} prompt's house rules lack the edit rule of #109`)
    for (const c of allCalls) if (/Change a file with Edit only after/.test(c.prompt)) fail(`the ${c.label} prompt still carries the Edit-only line #109 replaced`)
  }
  // The plan policy's place in CI (#367, Q43 of #349): the Locate prompt says what ci.yml says, that
  // P-01 to P-03 and P-07 are mock-provider assertions the Terraform job's test step runs, so a
  // plan-policy test is in CI by the Terraform discovery leg and has no deployed clause to run.
  checks++
  {
    const located = allCalls.filter((c) => /^locate-/.test(c.label))
    if (!located.length) fail('no Locate prompt was dispatched, so the plan-policy search read nothing')
    for (const c of located) {
      const p = c.prompt
      if (/plan-policy check for P-01 to P-03 is not in CI while it is a notice/.test(p)) fail(`the ${c.label} prompt still calls the plan policy a notice outside CI`)
      if (/for P-01 to P-03, the plan policy of row 1\.9\)/.test(p)) fail(`the ${c.label} prompt still lists P-01 to P-03 as a deployed clause's wouldRun`)
      const inCi = (p.match(/^inCi, leg by leg[^\n]*/m) || [''])[0]
      if (!/P-01 to P-03 and P-07/.test(inCi) || !/Terraform job's test step/.test(inCi)) fail(`the ${c.label} prompt's inCi legs do not place P-01 to P-03 and P-07 under the Terraform job's test step: ${inCi.slice(-300)}`)
      // Any wording of "not in CI" in the legs, not only the sentence #367 removed (its brief's second box).
      if (/not in CI/i.test(inCi)) fail(`the ${c.label} prompt's inCi legs say something is not in CI: ${inCi.slice(-300)}`)
      const would = (p.match(/wouldRun:[^\n]*/) || [''])[0]
      if (!/"" for P-01 to P-03 and P-07/.test(would)) fail(`the ${c.label} prompt's wouldRun does not leave P-01 to P-03 and P-07 empty: ${would}`)
      // The deployed clause, up to its '"" otherwise', names what runs a deployed clause; no plan-policy id belongs in it.
      const deployed = would.split('"" otherwise')[0]
      if (/P-0[1237]\b/.test(deployed)) fail(`the ${c.label} prompt's wouldRun lists a plan-policy id as a deployed clause: ${deployed}`)
    }
  }
  // 15. Tiers come from the rows of both documents (#328): an id the exit test gives no tier takes
  //     the tier its row in the export or the test id register gives, and an id in neither is
  //     reported as unknown, never tiered.
  checks++
  {
    const required = (r, id) => cells(tableRow(r.result.report.text, id))[2]
    const unknown = (id) => new RegExp(`${id} is in neither docs/plan/04-tests\\.md nor contracts/test-ids\\.md, so it is unknown`)
    const named = (r, re) => r.result.reasons.some((x) => re.test(x)) && re.test(r.result.report.text)
    // Box 1: the committed register's row (P-07, Tier H) tiers P-07 H; the same row saying D tiers it
    // D, so the tier is the row's and not a default; with the row omitted, P-07 is unknown and has no
    // evidence row; and an invented row, P-99 Tier D, tiers P-99 D, so the ids are read from the
    // register's lines and never derived from the ids the gate requires (Q42 of #349).
    const p07 = { gates: { G3: { exitTest: 'P-07.', ids: ids(['P-07'], []), rows: [] } } }
    const h = await execute(newRepo(), { gate: 'G3' }, p07)
    if (required(h, 'P-07') !== 'H' || named(h, unknown('P-07'))) fail(`the committed register row tiering P-07 H: required ${required(h, 'P-07')}, reasons ${JSON.stringify(h.result.reasons)}`)
    if (h.result.verdict !== 'tag ready') fail(`P-07 tiered H from the register and proved is still withheld: ${JSON.stringify(h.result.reasons)}`)
    const d = await execute(newRepo(), { gate: 'G3' }, { ...p07, idTables: tables(EXPORT_LINES, rewrite(REGISTER_LINES, 'P-07', '| H |', '| D |')) })
    if (required(d, 'P-07') !== 'D') fail(`a register row tiering P-07 D: required ${required(d, 'P-07')}`)
    const none = await execute(newRepo(), { gate: 'G3' }, { ...p07, idTables: tables(EXPORT_LINES, without(REGISTER_LINES, 'P-07')) })
    if (!named(none, unknown('P-07')) || tableRow(none.result.report.text, 'P-07') || none.n('locate')) fail(`P-07 with its register row omitted: reasons ${JSON.stringify(none.result.reasons)}, located ${none.n('locate')}`)
    if (!named(none, /no test id the exit test of G3 names could be tiered/) || named(none, /names no test id/)) fail(`with P-07 its one id and unknown, the verdict says the exit test names no id: ${JSON.stringify(none.result.reasons)}`)
    const p99 = { gates: { G3: { exitTest: 'P-99.', ids: ids(['P-99'], []), rows: [] } } }
    const invented = await execute(newRepo(), { gate: 'G3' }, { ...p99, idTables: tables(EXPORT_LINES, after(REGISTER_LINES, 'P-07', '| P-99 | Invented check | Holds | D | none |')) })
    if (required(invented, 'P-99') !== 'D' || named(invented, unknown('P-99'))) fail(`an invented register row tiering P-99 D: required ${required(invented, 'P-99')}, reasons ${JSON.stringify(invented.result.reasons)}`)
    const notInvented = await execute(newRepo(), { gate: 'G3' }, p99)
    if (!named(notInvented, unknown('P-99'))) fail(`P-99, in neither committed document, is not reported as unknown: ${JSON.stringify(notInvented.result.reasons)}`)
    // Box 2: G3's "P-01 to P-06." gives no tier, so the committed register's table of the export's
    // untiered rows does: P-01 to P-03 H, P-04 to P-06 D, and none of them is a duplicate of its export
    // row, since that table defines no check (Q40 of #349). Swapped in that table, the tiers swap, so
    // no rule of the prompt or the code tiers them by number; and the Scope prompt no longer carries
    // the P-range rule.
    const g3 = await execute(newRepo(), { gate: 'G3' })
    const g3Tiers = range('P', 1, 6).map((id) => required(g3, id))
    if (g3Tiers.join() !== 'H,H,H,D,D,D') fail(`G3's P-01 to P-06 tiered ${g3Tiers.join(', ')}, expected H for P-01 to P-03 and D for P-04 to P-06 from the register: ${JSON.stringify(g3.result.reasons)}`)
    const swappedLines = rewrite(rewrite(REGISTER_LINES, 'P-01 to P-03', '| H |', '| D |'), 'P-04 to P-06', '| D |', '| H |')
    const swapped = await execute(newRepo(), { gate: 'G3' }, { idTables: tables(EXPORT_LINES, swappedLines) })
    const swappedTiers = range('P', 1, 6).map((id) => required(swapped, id))
    if (swappedTiers.join() !== 'D,D,D,H,H,H') fail(`with the register's P tiers swapped, P-01 to P-06 tiered ${swappedTiers.join(', ')}, expected D, D, D, H, H, H`)
    const scope = g3.prompt('scope')
    for (const re of [/D for P-04 to P-06/, /H for the plan checks P-01 to P-03/, /a P- id with none/]) if (re.test(scope)) fail(`the Scope prompt still tiers P- ids by number: ${re}`)
    // This proves the prompt names the register, for idTables and for the deployed subset, not that
    // an agent's expansion of the deployed subset is complete (Q41 of #349).
    if (!scope.includes("show <base>:contracts/test-ids.md | grep -E '^[|]'") || !/idTables/.test(scope)) fail('the Scope prompt does not ask for the register\'s table lines beside the export\'s')
    if (!/"the deployed subset" is every N- id whose row in docs\/plan\/04-tests\.md or contracts\/test-ids\.md has a Tier cell that includes D/.test(scope)) fail('the Scope prompt\'s deployed subset does not read the register beside the export')
    // An id the cell does tier keeps the cell's tier, though its row lists more: G4 requires N-01 to
    // N-25 hermetic, and their rows say H, D.
    const g4 = await execute(newRepo(), { gate: 'G4' }, { gates: { G4: { ...GATES.G4, rows: [] } } })
    if (required(g4, 'N-01') !== 'H' || required(g4, 'N-26') !== 'D') fail(`G4's cell tiers were not kept: N-01 ${required(g4, 'N-01')}, N-26 ${required(g4, 'N-26')}`)
    // And an export id the cell leaves untiered takes its own row's Tier column: N-04 is H, D.
    const n04 = await execute(newRepo(), { gate: 'G3' }, { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'N-04', tiers: [] }] } } })
    if (required(n04, 'N-04') !== 'H, D') fail(`N-04 with no cell tier was tiered ${required(n04, 'N-04')}, expected H, D from the export's row`)
  }
  // 16. The gate register (#403; Q3, Q6, Q7, Q9 and Q10 of #364): a gate is admitted exactly when the
  //     export's gates table or contracts/gates.md has its row, its ids and tiers read from the
  //     register's Id | Tiers required table and its criteria from its Criterion | Ids table; a
  //     definition the register cannot hold, or one naming an unknown or retired id, is refused
  //     before Locate. What this proves: that the Scope prompt names contracts/gates.md, and that the
  //     code admits or refuses on a given Scope result. It does not prove that an agent copies the
  //     file's lines correctly; the lines below are made here, so no case depends on the committed
  //     register, which the last assertion reads when there is one.
  checks++
  {
    const driftBefore = driftAll.length
    const required = (r, id) => cells(tableRow(r.result.report.text, id))[2]
    const refusedFor = (r, re) => r.result.refused && r.labels.join() === 'scope,report' && r.result.reasons.some((x) => re.test(x)) && re.test(r.result.report.text)
    const G6_IDS = [['N-01', 'H'], ['F-07', 'D'], ['P-01', 'H'], ['P-05', 'D']]
    const G6_CRITERIA = [['P2-1 A session survives a task replacement', 'N-01, F-07'], ['P2-5 The two-host harness passes', 'P-01, P-05']]
    const g6 = (idRows = G6_IDS, criteria = G6_CRITERIA) => ({ exists: true, lines: registerOf('G6', idRows, criteria, 'N-01 and P-01, hermetic. F-07 and P-05, deployed.') })
    // The positive G6 fixture: admitted, located, tiered from the register's cells, and its criteria
    // and exit test carried to the report.
    const pos = await execute(newRepo(), { gate: 'G6' }, { gateRegister: g6() })
    if (pos.result.refused || !pos.n('locate')) fail(`G6 with a register row was not admitted: ${pos.labels.join(', ')}; ${JSON.stringify(pos.result.reasons)}`)
    const located = pos.calls.filter((c) => c.label.startsWith('locate')).flatMap((c) => dataLine(c.prompt, 'IDS') || []).sort()
    if (located.join() !== 'F-07,N-01,P-01,P-05') fail(`G6's Locate agents were given ${located.join(', ')}, expected F-07, N-01, P-01 and P-05`)
    const tiers = G6_IDS.map(([id]) => `${id} ${required(pos, id)}`).join(', ')
    if (tiers !== 'N-01 H, F-07 D, P-01 H, P-05 D') fail(`G6's ids were tiered ${tiers}, expected the register's Tiers required cells`)
    if (!/P2-1 A session survives a task replacement: N-01, F-07/.test(pos.result.report.text) || !/P2-5 The two-host harness passes: P-01, P-05/.test(pos.result.report.text)) fail('G6\'s criteria from the register are not in the report')
    if (!/```text\nG6: N-01 and P-01, hermetic\. F-07 and P-05, deployed\., proved by/.test(pos.result.report.text)) fail('the DRAFT tag message does not quote the register\'s Exit test cell')
    if (!/F-07 is not proved at the deployed tier: deployed, not run here/.test(pos.result.reasons.join('\n'))) fail(`G6's deployed F-07 is not reported as not run here: ${JSON.stringify(pos.result.reasons)}`)
    // The tiers are the register's data and not a rule: F-07 required H there is tiered H.
    const asH = await execute(newRepo(), { gate: 'G6' }, { gateRegister: g6([['N-01', 'H'], ['F-07', 'H']], []) })
    if (required(asH, 'F-07') !== 'H') fail(`the register requiring F-07 hermetic tiered it ${required(asH, 'F-07')}`)
    // Q10: G6's Locate prompt names #348's sitting and #358's deployed class for a D id, and an export
    // gate's still names Phase 1's rows.
    const would = (r) => r.calls.filter((c) => c.label.startsWith('locate')).map((c) => (c.prompt.match(/wouldRun:[^\n]*/) || [''])[0])
    for (const w of would(pos)) if (!/#348's sitting/.test(w) || !/#358's deployed class/.test(w) || /row 6\.9/.test(w)) fail(`G6's wouldRun does not name #348's sitting and #358's deployed class: ${w}`)
    const g3 = await execute(newRepo(), { gate: 'G3' }, { gates: { G3: READY } })
    for (const w of would(g3)) if (!/row 6\.9/.test(w) || /#348/.test(w)) fail(`G3's wouldRun lost Phase 1's rows: ${w}`)
    // The Scope prompt asks for the register's table lines and whether the file exists at base.
    const scope = pos.prompt('scope')
    if (!scope.includes("show <base>:contracts/gates.md | grep -E '^[|]'") || !scope.includes('cat-file -e <base>:contracts/gates.md') || !/gateRegister/.test(scope)) fail('the Scope prompt does not ask for the gate register\'s table lines')
    // The negatives, each refused before any Locate agent, naming the gate, the id and why.
    for (const [label, served, a, why] of [
      ['a missing definition', { gateRegister: { exists: true, lines: registerOf('G7', [['N-01', 'H']]) } }, { gate: 'G6' }, /G6 has no exit test: neither the gates table nor the gate register defines one/],
      ['an unknown id', { gateRegister: g6([['N-01', 'H'], ['P-99', 'H']], []) }, { gate: 'G6' }, /the gate register's definition of G6 names P-99: P-99 is in neither docs\/plan\/04-tests\.md nor contracts\/test-ids\.md/],
      ['a retired id', { gateRegister: g6([['N-01', 'H'], ['P-07', 'H']], []), idTables: tables(EXPORT_LINES, rewrite(REGISTER_LINES, 'P-07', '| H |', '| retired |')) }, { gate: 'G6' }, /the gate register's definition of G6 names P-07: P-07 is retired in contracts\/test-ids\.md, so it was not judged \(recorded by ADR-0016 decision 7/],
      ['G7 with only G6 defined', { gateRegister: g6() }, { gate: 'G7' }, /G7 has no exit test: neither the gates table nor the gate register defines one/],
      ['a gate both define', { gateRegister: { exists: true, lines: registerOf('G3', [['N-01', 'H']]) } }, { gate: 'G3' }, /G3 is defined twice: by the gates table of docs\/plan\/01-plan\.md and by the gate register contracts\/gates\.md/],
      ['a register copied with no line', { gateRegister: { exists: true, lines: [] } }, { gate: 'G6' }, /the gate register contracts\/gates\.md exists at base, but the Scope agent returned none of its table lines/],
      ['an unreadable Tiers required cell', { gateRegister: g6([['N-01', 'hermetic']], []) }, { gate: 'G6' }, /G6's Tiers required cell for N-01 reads "hermetic", which is not H, L or D, or a list of them/],
      ['a range in an Id cell', { gateRegister: g6([['N-01 to N-03', 'H']], []) }, { gate: 'G6' }, /G6's ids table names "N-01 to N-03", which is not one test id/],
      ['a gate with no ids', { gateRegister: g6([], []) }, { gate: 'G6' }, /G6's row names no id: its Id \| Tiers required table is missing or empty/],
      ['a criterion naming an id the gate does not', { gateRegister: g6(G6_IDS, [['P2-2 Something', 'N-02']]) }, { gate: 'G6' }, /G6's criterion "P2-2 Something" names N-02, which its ids table does not/],
      ['an ids table under two gate rows', { gateRegister: { exists: true, lines: [...registerOf('G6', []).slice(0, 3), '| G7 | x | y | z | w |', '| Id | Tiers required |', '| --- | --- |', '| N-01 | H |'] } }, { gate: 'G6' }, /an Id \| Tiers required table follows a gates table of 2 rows, so whose ids it lists is unclear/],
      ['a table of another shape', { gateRegister: { exists: true, lines: [...registerOf('G6', [['N-01', 'H']]), '| Gate | Ids |', '| --- | --- |', '| G6 | N-01 |'] } }, { gate: 'G6' }, /a table of contracts\/gates\.md with the header "Gate \| Ids" is none of the register's tables/],
      // The reader's remaining guards, each of which the review of #403 could delete with this check
      // green: a gate with two rows, an empty Exit test cell, a second ids table, an id listed twice, a
      // row of the wrong cell count and a criterion naming no test id.
      ['a gate with two rows', { gateRegister: { exists: true, lines: [...registerOf('G6', [['N-01', 'H']]), ...registerOf('G6', [['F-07', 'D']])] } }, { gate: 'G6' }, /G6 has more than one row in the gate register/],
      ['an empty Exit test cell', { gateRegister: { exists: true, lines: registerOf('G6', [['N-01', 'H']], [], '') } }, { gate: 'G6' }, /G6's Exit test cell is empty/],
      ['two ids tables for a gate', { gateRegister: { exists: true, lines: [...registerOf('G6', [['N-01', 'H']]), '| Id | Tiers required |', '| --- | --- |', '| F-07 | D |'] } }, { gate: 'G6' }, /G6 has more than one Id \| Tiers required table/],
      ['an id listed twice', { gateRegister: g6([['N-01', 'H'], ['N-01', 'D']], []) }, { gate: 'G6' }, /G6's ids table lists N-01 twice/],
      ['a row of the wrong cell count', { gateRegister: { exists: true, lines: [...registerOf('G6', [['N-01', 'H']]), '| F-07 | D | extra |'] } }, { gate: 'G6' }, /a row of contracts\/gates\.md's Id \| Tiers required table has 3 cells where its header has 2/],
      ['a criterion naming no test id', { gateRegister: g6(G6_IDS, [['P2-1 A session survives a task replacement', 'N-01, session']]) }, { gate: 'G6' }, /G6's criterion "P2-1 A session survives a task replacement" names "session", which is not a test id/],
    ]) {
      const r = await execute(newRepo(), a, served)
      if (!refusedFor(r, why)) fail(`${label}: dispatched ${r.labels.join(', ')}; reasons ${JSON.stringify(r.result.reasons)}`)
    }
    // A register problem another gate's row carries does not refuse this gate, and an absent or
    // malformed register does not refuse a gate the export's table defines (the default stub serves
    // G3 with no register, which every check above runs).
    const other = await execute(newRepo(), { gate: 'G6' }, { gateRegister: { exists: true, lines: [...g6().lines, '| Gate | Proves | Exit test | Unblocks | Recorded by |', '| --- | --- | --- | --- | --- |', '| G7 | x | y | z | w |', '| Id | Tiers required |', '| --- | --- |', '| N-01 | sometimes |'] } })
    if (other.result.refused) fail(`a bad Tiers required cell in G7's table refused G6: ${JSON.stringify(other.result.reasons)}`)
    const g3bad = await execute(newRepo(), { gate: 'G3' }, { gates: { G3: READY }, gateRegister: { exists: true, lines: registerOf('G7', [['N-01', 'sometimes']]) } })
    if (g3bad.result.refused) fail(`a bad row of G7 in the register refused G3: ${JSON.stringify(g3bad.result.reasons)}`)
    // A problem naming no gate leaves open whether the register also defines G3: the tag is withheld
    // with the problem named, and the run is not refused.
    const g3doubt = await execute(newRepo(), { gate: 'G3' }, { gates: { G3: READY }, gateRegister: { exists: true, lines: [] } })
    if (g3doubt.result.refused || !g3doubt.n('locate') || !g3doubt.result.reasons.some((x) => /the gate register contracts\/gates\.md could not be read \(.*none of its table lines\), so whether it also defines G3 is unknown/.test(x))) fail(`a register with no line read, under G3: refused ${g3doubt.result.refused}, reasons ${JSON.stringify(g3doubt.result.reasons)}`)
    // An unknown or retired id in the export's own exit test stays #328's verdict reason, not a refusal.
    const exportUnknown = await execute(newRepo(), { gate: 'G3' }, { gates: { G3: { ...READY, ids: [...READY.ids, { id: 'N-99', tiers: ['H'] }] } } })
    if (exportUnknown.result.refused || !exportUnknown.n('locate')) fail(`an unknown id in the export's exit test refused the run: ${JSON.stringify(exportUnknown.result.reasons)}`)
    // The committed register parses (a guard reads the thing it guards): every gate it defines is
    // admitted with no register problem named. G6 is defined there since #364, so the file must exist,
    // G6 must be admitted from it, located and tiered by its Id | Tiers required table, and G7, which
    // it does not define, must still be refused as having no exit test. G8 is defined since #1779.
    if (!GATE_REGISTER.exists) fail(`${GATES_DOC} is not committed, so G6 has no exit test (#364)`)
    else {
      const defined = [...new Set(GATE_REGISTER.lines.map((l) => cells(l)[0]).filter((c) => /^G\d+[a-z]?$/.test(c || '')))]
      if (!defined.includes('G6')) fail(`the committed ${GATES_DOC} does not define G6: it defines ${defined.join(', ') || 'no gate'}`)
      for (const gname of defined) {
        const r = await execute(newRepo(), { gate: gname }, {})
        if (r.result.reasons.some((x) => /gate register/.test(x))) fail(`the committed ${GATES_DOC} refuses ${gname}: ${JSON.stringify(r.result.reasons)}`)
      }
      // G6 from the committed file: admitted, every id of its ids table handed to Locate, each tiered
      // as its Tiers required cell says, and each of its criteria carried to the report.
      const g6rows = []
      let inG6Ids = false
      let seenG6 = false
      GATE_REGISTER.lines.forEach((l, i) => {
        const c = cells(l)
        const next = GATE_REGISTER.lines[i + 1] || ''
        if (/^\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(next.trim())) { inG6Ids = seenG6 && c.join('|') === 'Id|Tiers required'; if (c[0] === 'Gate') seenG6 = false; return }
        if (/^\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(l.trim())) return
        if (c.length === 5 && c[0] === 'G6') seenG6 = true
        else if (inG6Ids) g6rows.push(c)
      })
      if (!g6rows.length) fail(`the committed ${GATES_DOC} has no Id | Tiers required row beneath G6`)
      const committed = await execute(newRepo(), { gate: 'G6' }, {})
      if (committed.result.refused || !committed.n('locate')) fail(`G6 from the committed ${GATES_DOC} was not admitted: ${committed.labels.join(', ')}; ${JSON.stringify(committed.result.reasons)}`)
      const sent = committed.calls.filter((c) => c.label.startsWith('locate')).flatMap((c) => dataLine(c.prompt, 'IDS') || []).sort()
      const listed = g6rows.map(([id]) => id).sort()
      if (sent.join() !== listed.join()) fail(`G6's Locate agents were given ${sent.join(', ')}, where the committed ids table lists ${listed.join(', ')}`)
      for (const [id, t] of g6rows) if (required(committed, id) !== t) fail(`${id} was tiered ${required(committed, id)}, where the committed ids table requires ${t}`)
      // G6's ids are what #364 Q2 decided: every register row #538 or #539 numbered, at the tier its
      // Tier cell gives, plus F-07 D, P-01 H and P-05 D. Read from contracts/test-ids.md, so an id
      // dropped from or added to G6's table, or tiered off its register row, turns this red; the
      // parse checks above stay green on any such table (review of #364: F-12 dropped held them).
      const decided = new Map([['F-07', 'D'], ['P-01', 'H'], ['P-05', 'D']])
      let tierAt = -1
      let recordedAt = -1
      REGISTER_LINES.forEach((l, i) => {
        const c = cells(l)
        if (/^\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(String(REGISTER_LINES[i + 1] || '').trim())) { tierAt = c.indexOf('Tier'); recordedAt = c.indexOf('Recorded by'); return }
        if (tierAt < 0 || recordedAt < 0 || !/^[FNPA]-\d+$/.test(c[0] || '')) return
        if (/#53[89]\b/.test(c[recordedAt] || '')) decided.set(c[0], c[tierAt])
      })
      if (decided.size === 3) fail(`no row of contracts/test-ids.md is recorded by #538 or #539, so G6's decided ids cannot be read`)
      const want = [...decided].map(([id, t]) => `${id} ${t}`).sort().join(', ')
      const have = g6rows.map(([id, t]) => `${id} ${t}`).sort().join(', ')
      if (want !== have) fail(`G6's committed ids table lists ${have}, where #364 Q2 and the register's #538 and #539 rows give ${want}`)
      if (!/Acceptance criteria/.test(committed.result.report.text)) fail('G6\'s criteria from the committed register are not in the report')
      for (const gname of ['G7']) {
        const r = await execute(newRepo(), { gate: gname }, {})
        if (!refusedFor(r, new RegExp(`${gname} has no exit test: neither the gates table nor the gate register defines one`))) fail(`${gname} with the committed ${GATES_DOC} was not refused as undefined: dispatched ${r.labels.join(', ')}; reasons ${JSON.stringify(r.result.reasons)}`)
      }
    }
    if (driftAll.length > driftBefore) fail(`schema drift or thrown thunks in the register's runs:\n  ${driftAll.slice(driftBefore).join('\n  ')}`)
  }
  // The Scope prompt's tiers (#392, from #367's review): an id named after the export, P-07 among
  // them, has its row in contracts/test-ids.md and not in docs/plan/04-tests.md, so Scope must read
  // the register too. #392 first did this by adding P-07 to the prompt's P-range fallback; #328 then
  // removed that fallback and tiers each untiered id in code from idTables, and check 15 proves P-07
  // takes H from its register row. What stays of #392 here: step 4 leaves an untiered id to the
  // script's idTables, idTables and the deployed subset name the register, and no clause of step 4
  // tiers P-07 by number in either tier.
  checks++
  {
    const scoped = allCalls.filter((c) => c.label === 'scope')
    if (!scoped.length) fail('no Scope prompt was dispatched, so the tier search read nothing')
    for (const c of scoped) {
      const step = (c.prompt.match(/^4\. gate:[^\n]*/m) || [''])[0]
      if (!step) { fail('the Scope prompt has no step 4, so its tier rules were not read'); continue }
      const tierRule = (step.match(/an id the cell gives no tier[^.]*/) || [''])[0]
      if (!/idTables/.test(tierRule) || /\b[HD] for\b/.test(tierRule)) fail(`the Scope prompt does not leave an untiered id to the script's idTables: ${tierRule}`)
      if (!/document "contracts\/test-ids\.md"/.test(step)) fail('the Scope prompt\'s idTables do not include the register, contracts/test-ids.md')
      const subset = (step.match(/"the deployed subset" is[^;)]*/) || [''])[0]
      if (!/contracts\/test-ids\.md/.test(subset)) fail(`the Scope prompt reads the deployed subset only from the export: ${subset}`)
      if (/\b[HD] for\b[^.;)]*\bP-07\b/.test(step)) fail(`the Scope prompt tiers P-07 by number: ${step.match(/\b[HD] for\b[^.;)]*\bP-07\b/)[0]}`)
    }
  }

  // 18. #435 Q1 to Q6 (confirmed as #442 Q55 to Q60): a plan row waits on an open change-request
  //     issue, read from the tracker by the Scope agent and decided in code. (a) its Rows line names
  //     the row;
  //     (b) it blocks an open issue whose title names the row as a whole token. A closed request, an
  //     unlabelled one, an unlabelled open issue and a blocked ticket that is closed each hold
  //     nothing; a Rows-line token that is no plan row withholds the tag; an unread listing withholds
  //     it and marks every stage row; the "carries it" annotation skips a request the row already
  //     waits on; a served rowsLine without the **Rows:** prefix names no row and withholds the
  //     tag, quoting the line (#435's decision comment of 2026-10-29: it fails closed). The archive under
  //     contracts/changes/ is not read: that is proved by absence, since no prompt names it and the
  //     schema has no field a served file could ride in.
  checks++
  {
    const base = { gates: { G3: READY } }
    const CR = (extra = {}) => ({ number: 900, title: 'Number the rows', state: 'OPEN', labels: ['change-request', 'ready-for-human'], rowsLine: '', blocking: [], ...extra })
    const ticket = (number, title, rows, label = 'ready-for-agent') => ({ number, title, rows, label, assignee: '' })
    const whyOf = (r, row = '4.2') => (r.result.rowsNotDone.find((x) => x.row === row) || { why: [] }).why
    const rowsWhy = `change request ${cite(900)} is open (Number the rows): its Rows line names 4.2`
    const blocksWhy = `change request ${cite(900)} is open (Number the rows): it blocks ${cite(901)}, whose title names 4.2`
    const run = (served) => execute(newRepo(), { gate: 'G3' }, { ...base, ...served })
    // (a) and (b), each with Q5's reason, in the return and in the report, and no Rows-line token
    // read as no plan row: the backticks and the word "and" are separators, not tokens (Q4).
    for (const [label, served, want] of [
      ['a Rows line naming the row', { changeRequests: [CR({ rowsLine: '**Rows:** 4.2' })] }, rowsWhy],
      ['a Rows line naming the row among others, in backticks and with "and"', { changeRequests: [CR({ rowsLine: '**Rows:** `4.1`, `6.9` and `4.2`' })] }, rowsWhy],
      ['a request blocking an open ticket whose title names the row', { changeRequests: [CR({ blocking: [{ number: 901, state: 'OPEN' }] })], openIssues: [ticket(901, '4.2 — the proxy rules', ['4.2'])] }, blocksWhy],
    ]) {
      const r = await run(served)
      if (r.result.verdict !== 'tag withheld' || !whyOf(r).includes(want)) fail(`${label}: verdict ${r.result.verdict}, row 4.2 reads ${JSON.stringify(whyOf(r))}`)
      if (!r.result.report.text.includes(want) || !r.result.reasons.includes('row 4.2 is not done')) fail(`${label}: the report or the reasons do not say why 4.2 is not done`)
      const unknown = r.result.reasons.filter((w) => /which is no plan row/.test(w))
      if (unknown.length) fail(`${label}: a separator was read as a token: ${JSON.stringify(unknown)}`)
    }
    // Each of these leaves 4.2 done, and the tag ready (Q3, AC 3).
    for (const [label, served] of [
      ['a request blocking a ticket that names the row only in its body', { changeRequests: [CR({ blocking: [{ number: 901, state: 'OPEN' }] })], openIssues: [ticket(901, 'stage-host 5/10: the move', ['4.2'])] }],
      ['a CLOSED request', { changeRequests: [CR({ state: 'CLOSED', rowsLine: '**Rows:** 4.2' })] }],
      ['an open issue served without the change-request label', { changeRequests: [CR({ labels: ['ready-for-human'], rowsLine: '**Rows:** 4.2' })] }],
      ['an open unlabelled issue among openIssues naming the row', { openIssues: [ticket(903, '4.2 — a sibling', ['4.2'], '')] }],
      ['a request blocking a CLOSED ticket whose title names the row', { changeRequests: [CR({ blocking: [{ number: 901, state: 'CLOSED' }] })], openIssues: [ticket(901, '4.2 — the proxy rules', ['4.2'])] }],
      ['a Rows line naming a plan row outside the stage', { changeRequests: [CR({ rowsLine: '**Rows:** 6.9' })] }],
      ['a Rows line naming a longer row id sharing the prefix', { gates: { G3: { ...READY, rows: [row('P2-1', 'ws6-verification')] } }, rowStates: { '4.1': 'landed', 'P2-1': 'landed', 'P2-10': 'landed' }, changeRequests: [CR({ rowsLine: '**Rows:** P2-10' })] }],
      ['a request blocking a ticket whose title names the longer row id', { gates: { G3: { ...READY, rows: [row('P2-1', 'ws6-verification')] } }, rowStates: { '4.1': 'landed', 'P2-1': 'landed', 'P2-10': 'landed' }, changeRequests: [CR({ blocking: [{ number: 901, state: 'OPEN' }] })], openIssues: [ticket(901, 'continuity 12/13 (P2-10): export', ['P2-10'])] }],
    ]) {
      const r = await run(served)
      const held = r.result.rowsNotDone.filter((x) => /change request/.test(x.why.join(' ')))
      if (r.result.verdict !== 'tag ready' || held.length) fail(`${label}: verdict ${r.result.verdict}, reasons ${JSON.stringify(r.result.reasons)}, rows ${JSON.stringify(held)}`)
    }
    // A token that is no plan row withholds the tag, naming the request and the token (Q4).
    const mr = await run({ changeRequests: [CR({ rowsLine: '**Rows:** MR-4' })] })
    const mrWhy = `change request ${cite(900)}'s Rows line names MR-4, which is no plan row`
    if (mr.result.verdict !== 'tag withheld' || !mr.result.reasons.includes(mrWhy) || !mr.result.report.text.includes(mrWhy)) fail(`a Rows line naming MR-4: verdict ${mr.result.verdict}, reasons ${JSON.stringify(mr.result.reasons)}`)
    if (whyOf(mr).length) fail(`a Rows line naming MR-4 made row 4.2 not done: ${JSON.stringify(whyOf(mr))}`)
    // A served rowsLine without the **Rows:** prefix names no row and withholds the tag, quoting the
    // line (#435's decision comment of 2026-10-29: it fails closed).
    const stray = await run({ changeRequests: [CR({ rowsLine: 'Rows: 4.2' })] })
    const strayWhy = `change request ${cite(900)}'s Rows line "Rows: 4.2" does not begin **Rows:**, so it names no row`
    if (stray.result.verdict !== 'tag withheld' || !stray.result.reasons.includes(strayWhy) || !stray.result.report.text.includes(strayWhy)) fail(`a rowsLine without the prefix: verdict ${stray.result.verdict}, reasons ${JSON.stringify(stray.result.reasons)}`)
    if (whyOf(stray).length) fail(`a rowsLine without the prefix made row 4.2 not done: ${JSON.stringify(whyOf(stray))}`)
    // A served rowsLine is trimmed before it is judged (#537's review record, 6509543463): a
    // whitespace-only line is an empty one and withholds nothing ("an empty Rows line still
    // withholds nothing", #435's decision comment), and a line with leading space is parsed, not
    // quoted as a stray.
    const strayOf = (r) => r.result.reasons.filter((w) => /does not begin \*\*Rows:\*\*/.test(w))
    const blank = await run({ changeRequests: [CR({ rowsLine: '  ' })] })
    if (blank.result.verdict !== 'tag ready' || strayOf(blank).length || whyOf(blank).length) fail(`a whitespace-only rowsLine: verdict ${blank.result.verdict}, reasons ${JSON.stringify(blank.result.reasons)}`)
    const padded = await run({ changeRequests: [CR({ rowsLine: ' **Rows:** 4.2' })] })
    if (strayOf(padded).length || !whyOf(padded).includes(rowsWhy)) fail(`a rowsLine with leading space: reasons ${JSON.stringify(padded.result.reasons)}, row 4.2 reads ${JSON.stringify(whyOf(padded))}`)
    // An unread listing withholds the tag and marks every stage row (Q2).
    const unread = await run({ changeRequestsRead: { ok: false, why: 'the label change-request does not exist' }, changeRequests: [CR({ rowsLine: '**Rows:** 4.2' })] })
    if (unread.result.verdict !== 'tag withheld' || !unread.result.reasons.includes('the open change requests could not be read (the label change-request does not exist)')) fail(`an unread listing: verdict ${unread.result.verdict}, reasons ${JSON.stringify(unread.result.reasons)}`)
    for (const row of ['4.1', '4.2']) if (!whyOf(unread, row).includes('change requests unread')) fail(`an unread listing left row ${row} reading ${JSON.stringify(whyOf(unread, row))}`)
    if (whyOf(unread).some((w) => /is open/.test(w))) fail(`an unread listing still judged a request: ${JSON.stringify(whyOf(unread))}`)
    if (!/change requests unread/.test(section(unread.result.report.text, 'Rows not done') || '')) fail('the report of an unread listing does not say change requests unread')
    // The "carries it" annotation skips a request the row already waits on, and keeps the rest (Q6).
    const dup = await run({ changeRequests: [CR({ rowsLine: '**Rows:** 4.2' })], openIssues: [ticket(900, 'Number the rows', ['4.2'], 'change-request'), ticket(902, 'a ticket whose body names 4.2', ['4.2'])] })
    const dupWhy = whyOf(dup)
    if (dupWhy.filter((w) => w === rowsWhy).length !== 1 || dupWhy.some((w) => w.startsWith(`open issue ${cite(900)} carries it`))) fail(`the annotation repeats a request the row waits on: ${JSON.stringify(dupWhy)}`)
    if (!dupWhy.some((w) => w.startsWith(`open issue ${cite(902)} carries it`))) fail(`the annotation dropped a ticket that is no request: ${JSON.stringify(dupWhy)}`)
    // Proof by absence (AC "reads no file under contracts/changes/" and "an archived moved-to file
    // holds nothing"): no prompt of any run names the archive, and the Scope schema has no field a
    // served file, or its Status line, could ride in. The prompt reads the requests as issues, in
    // the shape the other workflow scripts use, and asks for the three checks of Q2.
    for (const c of allCalls) if (/contracts\/changes/.test(c.prompt)) fail(`the ${c.label} prompt names contracts/changes`)
    const scope = dup.calls.find((c) => c.label === 'scope')
    const item = (((scope.schema.properties || {}).changeRequests || {}).items || {}).properties || {}
    for (const k of ['file', 'status']) if (k in item) fail(`the Scope schema's changeRequests carry a ${k} field`)
    for (const k of ['number', 'title', 'state', 'labels', 'rowsLine', 'blocking']) if (!(k in item)) fail(`the Scope schema's changeRequests carry no ${k} field`)
    if (!('changeRequestsRead' in (scope.schema.properties || {}))) fail('the Scope schema has no changeRequestsRead')
    const cmds = commands(scope.prompt)
    if (!cmds.some((c) => /^cd \S+ && gh issue list --state open --label change-request --limit 500 --json number,title,state,labels,body,blocking$/.test(c))) fail('the Scope prompt does not list the open change-request issues with the listing the other scripts use')
    if (!cmds.some((c) => /^cd \S+ && gh label list --search change-request --json name$/.test(c))) fail('the Scope prompt does not check the change-request label exists')
    if (!cmds.some((c) => /gh api graphql .*labels: \["change-request"\].*totalCount/.test(c))) fail('the Scope prompt does not ask GraphQL for the open change-request count')
  }
  // The B- class and tier L (#1121; ADR-0033, "The test id" and "The proof exception"): B-01 on L and D
  // and B-02 on D, tiered from register rows these fixtures make themselves, so the check says the same
  // whatever contracts/test-ids.md holds (#848). A B- id is proved by the startup benchmark's verdict
  // on its tier, never by a test project, and this run runs no benchmark, so an L clause is reported as a
  // D clause is: named, not run here, and never proved, whatever a test or a record claims. Actual deployed
  // results stay separate.
  checks++
  {
    const driftBefore = driftAll.length
    const noB = REGISTER_LINES.filter((l) => !/^\| B-/.test(l))
    const bTable = (b01 = 'L, D', b02 = 'D') => [
      ...noB, '| ID | Check | Expect | Tier | Recorded by |', '| --- | --- | --- | --- | --- |',
      `| B-01 | The startup benchmark's verdict | The container clocks at or under budget | ${b01} | a fixture decision |`,
      `| B-02 | The startup benchmark's verdict, deployed | The Fargate clocks at or under budget | ${b02} | a fixture decision |`,
    ]
    const bench = (name, tier, extra = {}) => ({ test: name, project: 'tools/bench/startup.py', runner: 'none', owner: 'ws6-verification', role: 'owner', tier, inCi: false, notInCiWhy: 'the benchmark runs on its own cadence', guards: 'the budgeted clocks', ...extra })
    const benchTests = { 'B-01': [bench('bench.B01Local', 'L'), bench('bench.B01Deployed', 'D')], 'B-02': [bench('bench.B02Deployed', 'D')] }
    const gateOf = (idList) => ({ G4: { exitTest: 'The startup benchmark\'s ids.', ids: idList, rows: [] } })
    const untiered = ids(['B-01', 'B-02'], [])
    const serve = (over = {}) => ({ gates: gateOf(untiered), idTables: tables(EXPORT_LINES, bTable()), tests: benchTests, ...over })
    const run = (over = {}, env = newRepo()) => execute(env, { gate: 'G4' }, serve(over))
    const col = (r, id, i) => cells(tableRow(r.result.report.text, id))[i]
    const said = (r, re) => r.result.reasons.some((x) => re.test(x))

    // B-01 on L and D and B-02 on D, each tier read from its row: two clauses named for B-01, one for
    // B-02, and nothing proved or mutated.
    const both = await run()
    if (col(both, 'B-01', 2) !== 'L, D' || col(both, 'B-02', 2) !== 'D') fail(`B- ids were tiered ${col(both, 'B-01', 2)} and ${col(both, 'B-02', 2)}, expected L, D and D from their rows`)
    if (col(both, 'B-01', 3) !== 'L, D' || col(both, 'B-02', 3) !== 'D') fail(`B- ids exercised ${col(both, 'B-01', 3)} and ${col(both, 'B-02', 3)}, expected L, D and D`)
    if (both.result.verdict !== 'tag withheld') fail(`a gate with B- clauses reads ${both.result.verdict}`)
    for (const re of [/B-01 is not proved at the local tier: local, not run here/, /B-01 is not proved at the deployed tier: deployed, not run here/, /B-02 is not proved at the deployed tier: deployed, not run here/]) if (!said(both, re) || !re.test(both.result.report.text)) fail(`the B- verdict does not say ${re}: ${JSON.stringify(both.result.reasons)}`)
    if (said(both, /B-0\d is not proved at the hermetic tier/) || said(both, /B-02 is not proved at the local tier/)) fail(`a B- id was judged at a tier its row does not give: ${JSON.stringify(both.result.reasons)}`)
    if (said(both, /is in neither/) || said(both, /as no test id/)) fail(`a registered B- id was read as unknown: ${JSON.stringify(both.result.reasons)}`)
    if (both.result.counts.notRunHere !== 3 || both.result.counts.proved !== 0) fail(`B- clauses counted ${JSON.stringify(both.result.counts)}, expected 3 not run here and 0 proved`)
    if (both.n('prove')) fail(`a benchmark clause was dealt to a Prove agent: ${both.labels.join(', ')}`)
    if (!/^L: local, not run here; D: deployed, not run here \(would run it:/.test(col(both, 'B-01', 6))) fail(`B-01's verdict cell reads ${col(both, 'B-01', 6)}`)
    if (!/bench\.B01Local \(tools\/bench\/startup\.py, ws6-verification\): local, not run here/.test(col(both, 'B-01', 1))) fail(`B-01's tier L test reads ${col(both, 'B-01', 1)}`)
    const draft = both.result.report.text
    if (!new RegExp(`hermetically proved by mutation at ${SHA}: none\\.`).test(draft)) fail('the draft tag message claims a B- id was hermetically proved')
    if (!/Local: B-01, from <the startup benchmark's verdict/.test(draft)) fail('the draft tag message does not name B-01\'s local evidence from the startup benchmark')
    if (!/Deployed: B-01, B-02, from/.test(draft)) fail('the draft tag message does not name the B- deployed clauses')
    if (!/ran no deployed suite and no startup benchmark/.test(section(draft, 'What this run did not do') || '')) fail('the report does not say the run ran no startup benchmark')

    // The exit test cell's tier comes first, so a gate can require B-01 on L alone; L is a tier the
    // Scope schema takes. No deployed clause of it is named, in the reasons or the draft, even though
    // the stub's wouldRun names a deployed run.
    const localOnly = await run({ gates: gateOf(ids(['B-01'], ['L'])) })
    if (col(localOnly, 'B-01', 2) !== 'L') fail(`B-01 required L by the cell was tiered ${col(localOnly, 'B-01', 2)}`)
    if (said(localOnly, /B-01 is not proved at the deployed tier/) || !said(localOnly, /B-01 is not proved at the local tier/)) fail(`B-01 required L alone: ${JSON.stringify(localOnly.result.reasons)}`)
    if (localOnly.result.counts.notRunHere !== 1) fail(`B-01 required L alone counted ${localOnly.result.counts.notRunHere} clauses not run here`)
    if (/Deployed: /.test(localOnly.result.report.text)) fail('the draft tag message names a deployed clause for a gate requiring L alone')
    if (!/\(would run it:/.test(col(localOnly, 'B-01', 6))) fail(`an L clause does not name what would run it: ${col(localOnly, 'B-01', 6)}`)

    // Neither a durable record claiming a tier L test proved nor a proved hermetic test proves an L
    // clause: the companion's mutation proves the benchmark's logic, not the clause.
    const env = newRepo()
    const local = bench('bench.B01Local', 'L', { runner: 'python', inCi: true, notInCiWhy: '' })
    const companion = bench('startup_tests', 'H', { project: 'tools/bench/startup_tests.py', runner: 'python', inCi: true, notInCiWhy: '', guards: 'the benchmark\'s logic' })
    write(path.join(env.repo, LOG_REL, 'results', SHA, 'forged.json'), JSON.stringify({ base: SHA, key: 'B-01|bench.B01Local|tools/bench/startup.py', id: 'B-01', test: 'bench.B01Local', project: 'tools/bench/startup.py', baseline: 'green', timedOut: false, mutations: [{ broken: 'x', failed: 1, total: 1, failingNames: ['bench.B01Local'], citingFailed: true }], why: '' }))
    const forged = await run({ gates: gateOf(ids(['B-01'], ['L'])), tests: { 'B-01': [local, companion] } }, env)
    if (!said(forged, /B-01 is not proved at the local tier: local, not run here/)) fail(`a forged record or a proved companion proved an L clause: ${JSON.stringify(forged.result.reasons)}`)
    if (!/bench\.B01Local \(tools\/bench\/startup\.py, ws6-verification\): local, not run here/.test(col(forged, 'B-01', 1))) fail(`a record changed a tier L test's status: ${col(forged, 'B-01', 1)}`)
    // With no record to settle it, a tier L test the runners could run is still never dealt to a Prove agent.
    const unforged = newRepo()
    await run({ gates: gateOf(ids(['B-01'], ['L'])), tests: { 'B-01': [local, companion] } }, unforged)
    if (unforged.items.map((i) => i.test).join() !== 'startup_tests') fail(`the Prove agents were dealt ${unforged.items.map((i) => i.test).join()}, expected the hermetic companion alone`)

    // The proof exception, closed: a B- id required hermetically is not judged, from the cell or from a
    // row, on a gate of the export; and a register's definition is refused for it.
    const cellH = await run({ gates: gateOf(ids(['B-01'], ['H'])) })
    const rowH = await run({ gates: gateOf(ids(['B-02'], [])), idTables: tables(EXPORT_LINES, bTable('L, D', 'H, D')) })
    for (const [label, r, id] of [['the exit test cell', cellH, 'B-01'], ['its row', rowH, 'B-02']]) {
      if (!said(r, new RegExp(`${id} is required hermetically by .*never by a test project`))) fail(`${id} required H by ${label} was not named: ${JSON.stringify(r.result.reasons)}`)
      if (r.n('locate')) fail(`${id} required H by ${label} was still located`)
    }
    const regRun = (idRows) => execute(newRepo(), { gate: 'G6' }, serve({ gates: undefined, gateRegister: { exists: true, lines: registerOf('G6', idRows) } }))
    const regH = await regRun([['F-07', 'D'], ['B-01', 'H']])
    if (!regH.result.refused || !said(regH, /the gate register's definition of G6 names B-01: B-01 is required hermetically/)) fail(`a register requiring B-01 hermetically was not refused: ${JSON.stringify(regH.result.reasons)}`)

    // The gate register's Id | Tiers required table takes the class and the tier, in canonical order.
    const reg = await regRun([['B-01', 'D, L'], ['B-02', 'D']])
    if (reg.result.refused || col(reg, 'B-01', 2) !== 'L, D' || col(reg, 'B-02', 2) !== 'D') fail(`the register's B- ids: refused ${reg.result.refused}, tiered ${col(reg, 'B-01', 2)} and ${col(reg, 'B-02', 2)}; ${JSON.stringify(reg.result.reasons)}`)
    const regBad = await regRun([['B-01', 'local']])
    if (!regBad.result.refused || !said(regBad, /G6's Tiers required cell for B-01 reads "local", which is not H, L or D, or a list of them/)) fail(`an unreadable tier cell on a B- id: ${JSON.stringify(regBad.result.reasons)}`)

    // A row's Tier cell is canonicalised too, so the same tiers in two orders agree; a range reads as
    // its ids; an unreadable cell is named.
    const reordered = await run({ idTables: tables(EXPORT_LINES, bTable('D, L')) })
    if (col(reordered, 'B-01', 2) !== 'L, D') fail(`a Tier cell "D, L" was tiered ${col(reordered, 'B-01', 2)}`)
    const ranged = await run({ idTables: tables(EXPORT_LINES, [...noB, '| ID | Check | Expect | Tier | Recorded by |', '| --- | --- | --- | --- | --- |', '| B-01 to B-02 | The verdict | The clocks | D | a fixture decision |']) })
    if (col(ranged, 'B-01', 2) !== 'D' || col(ranged, 'B-02', 2) !== 'D') fail(`a B- range was tiered ${col(ranged, 'B-01', 2)} and ${col(ranged, 'B-02', 2)}`)
    const unreadable = await run({ idTables: tables(EXPORT_LINES, bTable('local')) })
    if (!said(unreadable, /B-01's Tier cell "local" in contracts\/test-ids\.md is not H, L or D, or a list of them/)) fail(`an unreadable B- Tier cell: ${JSON.stringify(unreadable.result.reasons)}`)

    // Fail closed: a B- id no row lists stays unknown, so the class does not admit an id without its
    // row, and a class nothing defines is still no test id.
    const noRow = await run({ idTables: tables(EXPORT_LINES, noB), gates: gateOf(ids(['B-01'], ['L'])) })
    if (!said(noRow, /B-01 is in neither docs\/plan\/04-tests\.md nor contracts\/test-ids\.md/)) fail(`a B- id with no row was judged: ${JSON.stringify(noRow.result.reasons)}`)
    const third = await run({ gates: gateOf(ids(['B-03'], [])) })
    if (!said(third, /B-03 is in neither/)) fail(`B-03, which no row lists, was judged: ${JSON.stringify(third.result.reasons)}`)
    const otherClass = await run({ gates: gateOf(ids(['C-01'], ['L'])) })
    if (!said(otherClass, /returned "C-01" from the exit test as no test id/)) fail(`C-01 was read as a test id: ${JSON.stringify(otherClass.result.reasons)}`)

    // What a real run's agents are told: Scope that L is a tier the cell can give, Locate how a B- id
    // is proved and what would run it.
    if (!/"L" local/.test((both.prompt('scope').match(/^4\. gate:[^\n]*/m) || [''])[0])) fail('the Scope prompt\'s step 4 does not name tier L')
    const locate = both.prompt('locate-1')
    if (!/L for a clause of a fresh container/.test(locate)) fail('the Locate prompt does not define tier L')
    if (!/a B- id is proved by the startup benchmark's verdict on its tier, never by a test project/.test(locate) || !/tools\/bench\/startup\.py --verdict/.test(locate)) fail('the Locate prompt does not say how a B- id is proved')
    if (!/Its wouldRun is `tools\/bench\/startup\.py --verdict` with the `--budget` flags/.test(locate)) fail('the Locate prompt does not say what would run a B- id on tier L, with the budgets its verdict mode refuses to run without')

    if (driftAll.length > driftBefore) fail(`schema drift or thrown thunks in the B- runs:\n  ${driftAll.slice(driftBefore).join('\n  ')}`)
  }
  // The ticket rows (#1057): a stage cut after the export names GitHub tickets as issue-N on its
  // **Plan rows.** line (#990). A ticket row takes its state from the roadmap script's "tickets"
  // object, served as ticketStates, and reads open when that object does not list it; a plan row's
  // state still comes from rowStates alone. An open request blocking the ticket a row names holds
  // that row, whatever openIssues serves. The Scope prompt bounds a ticket's ids by step 4's ids
  // list, and a G9 run's Locate prompt names #1011's sitting for a deployed clause.
  checks++
  {
    const driftBefore = driftAll.length
    const TICKET = 'issue-5'
    const stage = { gates: { G3: { ...READY, rows: [row('4.1', 'ws4-api', ['N-01']), row(TICKET, 'integrator')] } } }
    const run = (served) => execute(newRepo(), { gate: 'G3' }, { ...stage, ...served })
    const whyOf = (r, rw = TICKET) => (r.result.rowsNotDone.find((x) => x.row === rw) || { why: [] }).why
    const auditedRows = (env) => (env.auditRows || []).flat().map((x) => x.row)
    // A landed ticket is audited like a landed plan row: dealt to a Row-audit agent, and done.
    const landedEnv = newRepo()
    const landed = await execute(landedEnv, { gate: 'G3' }, { ...stage, ticketStates: { [TICKET]: 'landed' } })
    if (!auditedRows(landedEnv).includes(TICKET)) fail(`a landed ticket row was not audited: the audit agents were dealt ${JSON.stringify(auditedRows(landedEnv))}`)
    if (landed.result.verdict !== 'tag ready' || whyOf(landed).length) fail(`a landed ticket row: verdict ${landed.result.verdict}, ${TICKET} reads ${JSON.stringify(whyOf(landed))}`)
    // The same row with an empty ticketStates reads open, and is not audited; a rowStates entry for
    // it does not stand in for the tickets object.
    for (const [label, served] of [['an empty ticketStates', { ticketStates: {} }], ['rowStates naming the ticket', { ticketStates: {}, rowStates: { '4.1': 'landed', [TICKET]: 'landed' } }]]) {
      const env = newRepo()
      const r = await execute(env, { gate: 'G3' }, { ...stage, ...served })
      if (!whyOf(r).includes('not landed (open)') || !r.result.reasons.includes(`row ${TICKET} is not done`)) fail(`${label}: ${TICKET} reads ${JSON.stringify(whyOf(r))}, reasons ${JSON.stringify(r.result.reasons)}`)
      if (auditedRows(env).includes(TICKET)) fail(`${label}: an open ticket row was audited`)
    }
    // A plan row's state still comes from rowStates alone: a ticketStates entry naming it changes nothing.
    const plan = await run({ ticketStates: { [TICKET]: 'landed', '4.1': 'open' } })
    if (whyOf(plan, '4.1').length || plan.result.verdict !== 'tag ready') fail(`a ticketStates entry for plan row 4.1 changed it: 4.1 reads ${JSON.stringify(whyOf(plan, '4.1'))}, verdict ${plan.result.verdict}`)
    const planOpen = await run({ ticketStates: { [TICKET]: 'landed', '4.1': 'landed' }, rowStates: { '4.1': 'open' } })
    if (!whyOf(planOpen, '4.1').includes('not landed (open)')) fail(`plan row 4.1 open in rowStates read ${JSON.stringify(whyOf(planOpen, '4.1'))} with ticketStates calling it landed`)
    // An open request blocking open issue 5 holds issue-5 though openIssues serves no entry for it,
    // and the row's why names the edge; blocking it CLOSED, or blocking another open issue, holds nothing.
    const CR = (blocking) => ({ number: 900, title: 'Number the rows', state: 'OPEN', labels: ['change-request', 'ready-for-human'], rowsLine: '', blocking })
    const edgeWhy = `change request ${cite(900)} is open (Number the rows): it blocks ${cite(5)}, the ticket this row names`
    const held = await run({ ticketStates: { [TICKET]: 'landed' }, changeRequests: [CR([{ number: 5, state: 'OPEN' }])] })
    if (held.result.verdict !== 'tag withheld' || !whyOf(held).includes(edgeWhy)) fail(`a request blocking open issue 5: verdict ${held.result.verdict}, ${TICKET} reads ${JSON.stringify(whyOf(held))}`)
    if (held.result.reasons.some((x) => /which is no plan row/.test(x))) fail(`a request blocking a ticket row was read as naming no plan row: ${JSON.stringify(held.result.reasons)}`)
    for (const [label, blocking] of [['blocking issue 5 CLOSED', [{ number: 5, state: 'CLOSED' }]], ['blocking another open issue', [{ number: 6, state: 'OPEN' }]]]) {
      const r = await run({ ticketStates: { [TICKET]: 'landed' }, changeRequests: [CR(blocking)] })
      if (r.result.verdict !== 'tag ready' || whyOf(r).length) fail(`a request ${label}: verdict ${r.result.verdict}, ${TICKET} reads ${JSON.stringify(whyOf(r))}`)
    }
    // The Scope prompt asks for the tickets object, and bounds a ticket's ids by step 4's ids list.
    const scope = landed.prompt('scope')
    const step4 = (scope.match(/^4\. gate:[^\n]*/m) || [''])[0]
    if (!/A row written issue-N is a ticket[^\n]*its ids the ids of this step's ids list that section names/.test(step4)) fail('the Scope prompt\'s step 4 does not bound a ticket row\'s ids by its ids list')
    const step5 = (scope.match(/^5\. rowStates:[^\n]*/m) || [''])[0]
    if (!/its "tickets" object as it prints it as ticketStates/.test(step5)) fail('the Scope prompt\'s step 5 does not ask for the tickets object as ticketStates')
    if (!('ticketStates' in ((landed.calls.find((c) => c.label === 'scope').schema || {}).properties || {}))) fail('the Scope schema has no ticketStates')
    // A G9 run's Locate prompt names #1011's sitting and #1005's deployed class for a deployed clause.
    const g9 = await execute(newRepo(), { gate: 'G9' }, { ladder: [...LADDER.slice(0, -1), { stage: 'S8a', gate: 'G9', tag: 'g9-fragments' }, LADDER[LADDER.length - 1]], gateRegister: { exists: true, lines: registerOf('G9', [['N-01', 'H'], ['F-07', 'D']]) } })
    const g9would = g9.calls.filter((c) => c.label.startsWith('locate')).map((c) => (c.prompt.match(/wouldRun:[^\n]*/) || [''])[0])
    if (g9.result.refused || !g9would.length) fail(`G9 with a register row was not located: ${g9.labels.join(', ')}; ${JSON.stringify(g9.result.reasons)}`)
    for (const w of g9would) if (!/#1011's sitting/.test(w) || !/#1005's deployed class/.test(w)) fail(`G9's wouldRun does not name #1011's sitting and #1005's deployed class: ${w}`)
    if (driftAll.length > driftBefore) fail(`schema drift or thrown thunks in the ticket-row runs:\n  ${driftAll.slice(driftBefore).join('\n  ')}`)
  }
  // 21. #1207: the merges since the previous tag are read thirty to a Reviews agent, never by the
  //     Scope agent, whose reply could not hold the 90 since g5-phase-1-accepted; a batch that
  //     comes back short or not at all withholds the tag; past sixty merges the report counts the
  //     cleared ones; a Scope agent that returns nothing is not reported as a failed fetch.
  checks++
  {
    const driftBefore = driftAll.length
    const served = { gates: { G3: READY } }
    const reviewsOf = (r) => section(r.result.report.text, 'Open reviews') || ''
    const schemaOf = (r, label) => ((r.calls.find((c) => c.label === label) || {}).schema || {}).properties || {}
    // 95 merges, one open on line 64: four agents, each given its own lines and no more than thirty.
    const env = newRepo()
    const many = await execute(env, { gate: 'G3' }, { ...served, merges: manyMerges(95, [64]) })
    if ('merges' in schemaOf(many, 'scope') || !('mergeCount' in schemaOf(many, 'scope'))) fail('the Scope schema still carries the merges, or no mergeCount')
    if (many.n('reviews') !== 4 || JSON.stringify(env.reviewLines.sort((a, b) => a[0] - b[0])) !== '[[1,30],[31,60],[61,90],[91,95]]') fail(`95 merges were dealt as ${JSON.stringify(env.reviewLines)} to ${many.n('reviews')} Reviews agents, expected 1-30, 31-60, 61-90 and 91-95`)
    if (env.peak > 3) fail(`${env.peak} agents were in flight with the Reviews phase, over maxParallel's default of 3`)
    const openSha = String(64).padStart(40, '0').slice(0, 12)
    if (many.result.verdict !== 'tag withheld' || many.result.reasons.filter((x) => /has an open review/.test(x)).join() !== `merge ${openSha} since g2-local-slice has an open review`) fail(`one open review among 95 merges: verdict ${many.result.verdict}, reasons ${JSON.stringify(many.result.reasons)}`)
    const text = reviewsOf(many)
    const lines = text.split('\n').filter((l) => l.startsWith('- '))
    if (lines.length !== 2 || !lines[0].startsWith(`- ${openSha} `) || !lines[0].endsWith(`: pull request ${cite(2063)}, open (no record names the head)`)) fail(`with 95 merges the report's open reviews are not the one open merge and a count: ${JSON.stringify(lines)}`)
    if (!/^- 94 of the 95 merges read are each cleared by a review record: \S+\/reviews-<n>\.json list them/.test(lines[1] || '')) fail(`with 95 merges the report does not count the 94 cleared ones and name the phase files: ${lines[1]}`)
    for (const k of [1, 2, 3, 4]) if (!fs.existsSync(path.join(env.repo, LOG_REL, `${DATE}-${SHA.slice(0, 12)}`, `reviews-${k}.json`))) fail(`reviews-${k}.json, which the report names, is not in the run log`)
    // At the bound every merge is listed, as it was before; with none, the section says none.
    const sixty = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(60) })
    if (sixty.result.verdict !== 'tag ready' || reviewsOf(sixty).split('\n').filter((l) => /^- \d{12} .*cleared by https/.test(l)).length !== 60) fail(`60 cleared merges: verdict ${sixty.result.verdict}, ${reviewsOf(sixty).split('\n').filter((l) => l.startsWith('- ')).length} lines listed`)
    // A count of none still deals one Reviews agent, which reads the listing's length and no merge (#1210).
    const zero = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: [] })
    if (zero.n('reviews') !== 1 || JSON.stringify(zero.calls.filter((c) => c.label.startsWith('reviews')).map((c) => dataLine(c.prompt, 'LINES'))) !== '[[1,0]]' || zero.result.verdict !== 'tag ready' || !/\nnone\n/.test(reviewsOf(zero))) fail(`no merge since the previous tag: ${zero.n('reviews')} Reviews agents, verdict ${zero.result.verdict}, section ${JSON.stringify(reviewsOf(zero))}`)
    // A batch that is not read whole is named, in the reasons and the report, and never read as cleared.
    const named = (r, re) => r.result.verdict === 'tag withheld' && r.result.reasons.some((x) => re.test(x)) && re.test(reviewsOf(r))
    const nothing = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(95), nothingFrom: ['reviews-2'] })
    if (!named(nothing, /reviews-2 returned nothing: the reviews of the merges on lines 31 to 60 of the listing since g2-local-slice were not read/)) fail(`a null reviews-2: verdict ${nothing.result.verdict}, reasons ${JSON.stringify(nothing.result.reasons)}`)
    const short = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(95), reviewsShort: { 'reviews-4': 1 } })
    if (!named(short, /reviews-4 returned 4 of its 5 merges: the reviews of the merges on lines 91 to 95 of the listing since g2-local-slice were not read/)) fail(`a short reviews-4: verdict ${short.result.verdict}, reasons ${JSON.stringify(short.result.reasons)}`)
    const long = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(95), reviewsLong: { 'reviews-1': 1 } })
    if (!named(long, /reviews-1 returned 31 of its 30 merges: the reviews of the merges on lines 1 to 30 of the listing since g2-local-slice were not read/)) fail(`a long reviews-1: verdict ${long.result.verdict}, reasons ${JSON.stringify(long.result.reasons)}`)
    const badSha = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(95), reviewsBadSha: ['reviews-3'] })
    if (!named(badSha, /reviews-3 returned a merge whose sha is no commit id: the reviews of the merges on lines 61 to 90 of the listing since g2-local-slice were not read/)) fail(`a malformed sha from reviews-3: verdict ${badSha.result.verdict}, reasons ${JSON.stringify(badSha.result.reasons)}`)
    const twice = manyMerges(31)
    twice[30] = { ...twice[30], sha: twice[0].sha }
    const dup = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: twice })
    if (!named(dup, /two entries the Reviews agents returned name one merge/)) fail(`one merge returned twice: verdict ${dup.result.verdict}, reasons ${JSON.stringify(dup.result.reasons)}`)
    const noCount = await execute(newRepo(), { gate: 'G3' }, { ...served, mergeCount: -1 })
    if (noCount.n('reviews') !== 0 || !named(noCount, /the Scope agent returned -1 as the count of merges since g2-local-slice, so no review was read/)) fail(`a count of -1: ${noCount.n('reviews')} Reviews agents, reasons ${JSON.stringify(noCount.result.reasons)}`)
    // A previous tag base does not reach starts no Reviews agent: the listing's range would name no trunk history.
    const noTag = await execute(newRepo(), { gate: 'G3' }, { ...served, previousTag: 'g9-unreached', merges: manyMerges(95) })
    if (noTag.n('reviews') !== 0 || !named(noTag, /the Scope agent returned previous tag "g9-unreached", which is no tag base reaches, so no review of a merge since it was read/)) fail(`a previous tag base does not reach: ${noTag.n('reviews')} Reviews agents, verdict ${noTag.result.verdict}, reasons ${JSON.stringify(noTag.result.reasons)}`)
    // A refused run starts no Reviews agent, and its report says the reviews were not read.
    const refused = await execute(newRepo(), { gate: 'G3', base: 'feature' }, { ...served, baseResolved: OTHER, merges: manyMerges(95, [64]) })
    if (!refused.result.refused || refused.labels.join() !== 'scope,report' || !/- not read: the run was refused before Reviews, so no review of the 95 merges since g2-local-slice was read/.test(reviewsOf(refused)) || /\nnone\n/.test(reviewsOf(refused))) fail(`a refused run: dispatched ${refused.labels.join(', ')}; open reviews ${JSON.stringify(reviewsOf(refused))}`)
    // The two halts after Scope are told apart.
    const dead = await execute(newRepo(), { gate: 'G3' }, { ...served, nothingFrom: ['scope'] })
    if (!/^the Scope agent returned nothing/.test(dead.result.halted || '') || /the fetch of origin failed/.test(dead.result.halted || '') || dead.calls.length !== 1) fail(`a null Scope agent: ${JSON.stringify(dead.result)}`)
    const unfetched = await execute(newRepo(), { gate: 'G3' }, { ...served, fetchFails: 'could not resolve host' })
    if (unfetched.result.halted !== 'the fetch of origin failed: could not resolve host; progress is unverified, and nothing was proved or reported' || unfetched.calls.length !== 1) fail(`a failed fetch: ${JSON.stringify(unfetched.result)}`)
    if (driftAll.length > driftBefore) fail(`schema drift or thrown thunks in the Reviews runs:\n  ${driftAll.slice(driftBefore).join('\n  ')}`)
    // A count that is no integer deals no batch either: null, which the count's arithmetic would read as
    // none. The Scope schema refuses such a reply, so these three runs drift from it, and only there.
    const offSchema = driftAll.length
    const nullCount = await execute(newRepo(), { gate: 'G3' }, { ...served, mergeCount: null })
    if (nullCount.n('reviews') !== 0 || !named(nullCount, /the Scope agent returned null as the count of merges since g2-local-slice, so no review was read/)) fail(`a count of null: ${nullCount.n('reviews')} Reviews agents, verdict ${nullCount.result.verdict}, reasons ${JSON.stringify(nullCount.result.reasons)}`)
    const half = await execute(newRepo(), { gate: 'G3' }, { ...served, mergeCount: 1.5 })
    if (half.n('reviews') !== 0 || !named(half, /the Scope agent returned 1\.5 as the count of merges since g2-local-slice, so no review was read/)) fail(`a count of 1.5: ${half.n('reviews')} Reviews agents, verdict ${half.result.verdict}, reasons ${JSON.stringify(half.result.reasons)}`)
    const refusedNoCount = await execute(newRepo(), { gate: 'G3', base: 'feature' }, { ...served, baseResolved: OTHER, mergeCount: null })
    if (!refusedNoCount.result.refused || !/- not read: the run was refused before Reviews, so no review of a merge since g2-local-slice was read/.test(reviewsOf(refusedNoCount))) fail(`a refused run with no count: open reviews ${JSON.stringify(reviewsOf(refusedNoCount))}`)
    const drifted = driftAll.splice(offSchema)
    if (drifted.length !== 3 || !drifted.every((d) => /^scope: \$\.mergeCount: /.test(d))) fail(`the runs with a count that is no integer drifted from the schema other than in mergeCount:\n  ${drifted.join('\n  ')}`)
  }
  // 22. #1210: the Scope agent's count and each batch's shas are held to the listing the Reviews
  //     agents read. Each agent returns the listing's length and the sha on the line after its
  //     last; a count the listing does not have, a listing that runs past the last batch, and two
  //     agents that read a boundary line differently each withhold the tag, naming the lines.
  checks++
  {
    const driftBefore = driftAll.length
    const served = { gates: { G3: READY } }
    const reviewsOf = (r) => section(r.result.report.text, 'Open reviews') || ''
    const named = (r, re) => r.result.verdict === 'tag withheld' && r.result.reasons.some((x) => re.test(x)) && re.test(reviewsOf(r))
    // The ticket's input: a count of 60 for a listing of 90 deals two full batches and leaves 61 to 90.
    const under = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(90), mergeCount: 60 })
    if (!named(under, /the Scope agent counted 60 merges since g2-local-slice, and the listing reviews-1 and reviews-2 read has 90: the reviews of the merges on lines 61 to 90 were not read/)) fail(`a count of 60 for a listing of 90: ${under.n('reviews')} Reviews agents, verdict ${under.result.verdict}, reasons ${JSON.stringify(under.result.reasons)}`)
    // Each agent is asked for the listing's length and the line after its last; the agent of a count
    // of none is dealt no line, so its prompt lists none.
    const asked = (r, label) => commands(r.prompt(label))
    if (!asked(under, 'reviews-1').some((c) => new RegExp(`\\blog --first-parent --merges --format=%H g2-local-slice\\.\\.${SHA} \\| wc -l$`).test(c)) || !asked(under, 'reviews-2').some((c) => new RegExp(`\\blog --first-parent --merges --format=%H g2-local-slice\\.\\.${SHA} \\| sed -n '61p'$`).test(c))) fail(`the Reviews prompts do not ask for the listing's length and the line after the batch: ${JSON.stringify(asked(under, 'reviews-2'))}`)
    // A count of none for a listing of 90, which would otherwise start no agent to see it.
    const none = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(90), mergeCount: 0 })
    if (asked(none, 'reviews-1').some((c) => /--format=%H%x09%s/.test(c)) || !asked(none, 'reviews-1').some((c) => /\| sed -n '1p'$/.test(c))) fail(`the Reviews prompt of a count of none lists merges, or does not ask for line 1: ${JSON.stringify(asked(none, 'reviews-1'))}`)
    if (none.n('reviews') !== 1 || !named(none, /the Scope agent counted 0 merges since g2-local-slice, and the listing reviews-1 read has 90: the reviews of the merges on lines 1 to 90 were not read/)) fail(`a count of 0 for a listing of 90: ${none.n('reviews')} Reviews agents, verdict ${none.result.verdict}, reasons ${JSON.stringify(none.result.reasons)}`)
    // A count past the listing: 95 for 90 deals lines the listing does not have.
    const over = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(90), mergeCount: 95 })
    if (!named(over, /the Scope agent counted 95 merges since g2-local-slice, and the listing reviews-1, reviews-2, reviews-3 and reviews-4 read has 90: the batches were dealt lines 91 to 95, which the listing does not have/)) fail(`a count of 95 for a listing of 90: verdict ${over.result.verdict}, reasons ${JSON.stringify(over.result.reasons)}`)
    // Two agents that read a boundary line differently: reviews-2's line 61 is not reviews-3's first.
    const seam = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(95), reviewsNextSha: { 'reviews-2': OTHER } })
    const sha61 = String(61).padStart(40, '0').slice(0, 12)
    if (!named(seam, new RegExp(`reviews-2 read "${OTHER}" on line 61 of the listing since g2-local-slice, and reviews-3 read ${sha61} there, so the merges on lines 31 to 90 may not be the lines they were dealt and were not read`))) fail(`a boundary read two ways: verdict ${seam.result.verdict}, reasons ${JSON.stringify(seam.result.reasons)}`)
    // A listing that runs past the last batch, though its length agrees with the count.
    const past = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(95), reviewsNextSha: { 'reviews-4': 'd'.repeat(40) } })
    if (!named(past, new RegExp(`reviews-4 read "${'d'.repeat(40)}" on line 96 of the listing since g2-local-slice, past the 95 merges the Scope agent counted, so the merges from line 96 were not read`))) fail(`a listing past the last batch: verdict ${past.result.verdict}, reasons ${JSON.stringify(past.result.reasons)}`)
    // A length that is no count says the count is unchecked; the schema refuses it, so this run drifts there only.
    const offSchema = driftAll.length
    const noLength = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(95), reviewsListing: { 'reviews-1': null } })
    if (!named(noLength, /the Scope agent counted 95 merges since g2-local-slice, and reviews-1 returned null as the listing's length, so whether the listing has 95 is unknown/)) fail(`a listing length of null: verdict ${noLength.result.verdict}, reasons ${JSON.stringify(noLength.result.reasons)}`)
    const drifted = driftAll.splice(offSchema)
    if (drifted.length !== 1 || !/^reviews-1: \$\.listingLines: /.test(drifted[0])) fail(`the run with a listing length of null drifted other than in listingLines:\n  ${drifted.join('\n  ')}`)
    // A reply with no length at all is named the same way, not a script that stops with no verdict.
    const offSchemaMissing = driftAll.length
    const missing = await execute(newRepo(), { gate: 'G3' }, { ...served, merges: manyMerges(95), reviewsListing: { 'reviews-2': undefined } })
    if (!named(missing, /the Scope agent counted 95 merges since g2-local-slice, and reviews-2 returned no value as the listing's length, so whether the listing has 95 is unknown/)) fail(`a reply with no listing length: verdict ${missing.result.verdict}, reasons ${JSON.stringify(missing.result.reasons)}`)
    const driftedMissing = driftAll.splice(offSchemaMissing)
    if (driftedMissing.length !== 1 || !/^reviews-2: .*listingLines/.test(driftedMissing[0])) fail(`the run with no listing length drifted other than in listingLines:\n  ${driftedMissing.join('\n  ')}`)
    if (driftAll.length > driftBefore) fail(`schema drift or thrown thunks in the #1210 runs:\n  ${driftAll.slice(driftBefore).join('\n  ')}`)
  }
  // 23. #1212: two runs on one base and date share a run log, and each posts the report it wrote. The
  //     second G6 run of 2026-11-15 posted the first run's report.md, which sat at the path it was told
  //     to write, before it wrote its own. Each run's report file is named by the run id its Scope
  //     agent reads, so a Report agent that posts before it writes finds no file instead of another
  //     run's; a run id that is no clock reading stops the run before any other agent.
  checks++
  {
    const driftBefore = driftAll.length
    const env = newRepo()
    const served = { gates: { G3: READY } }
    const a = await execute(env, { gate: 'G3' }, served)
    // The second run differs from the first only in its CI run, so its report is another text.
    const ci = { url: 'https://github.com/adammedford/spa-platform/actions/runs/2', sha: SHA, jobs: [{ name: 'Documents', conclusion: 'success' }] }
    const b = await execute(env, { gate: 'G3' }, { ...served, ci, reportPostsFirst: true, openIssues: [{ number: 950, title: `G3 evidence, ${DATE}`, rows: [], label: '', assignee: '' }] })
    // The stub's clock is the one the Scope prompt asks the agent to read.
    if (!commands(a.prompt('scope')).includes('date -u +%Y%m%dT%H%M%SZ')) fail(`the Scope prompt asks for no run id read from the clock: ${JSON.stringify(commands(a.prompt('scope')).filter((c) => /date/.test(c)))}`)
    const [ra, rb] = env.reports || []
    if (!ra || !rb) fail(`two runs reported ${(env.reports || []).length} time(s)`)
    else {
      if (a.result.runLog !== b.result.runLog) fail(`the two runs on one base and date have run logs ${a.result.runLog} and ${b.result.runLog}, so this case is not #1212's`)
      if (a.result.report.text === b.result.report.text) fail('the two runs\' reports are one text, so a stale post would not show')
      for (const [r, x, label] of [[ra, a, 'first'], [rb, b, 'second']]) {
        if (r.bodyFile !== r.outFile || x.result.report.file !== r.outFile) fail(`the ${label} run's gh command posts ${r.bodyFile}, its OUTPUT FILE is ${r.outFile} and its return names ${x.result.report.file}`)
        if (path.dirname(r.outFile) !== x.result.runLog) fail(`the ${label} run's report file ${r.outFile} is not in its run log ${x.result.runLog}`)
      }
      if (ra.outFile === rb.outFile) fail(`both runs write and post ${ra.outFile}`)
      if (rb.existedBefore) fail(`the second run's report file ${rb.outFile} existed before its Report agent wrote it`)
      if (rb.body === ra.body || rb.body === a.result.report.text) fail('the second run\'s Report agent, posting before it wrote, posted the first run\'s report')
      if (rb.body !== null) fail(`the second run's Report agent posted before it wrote and found a file: ${String(rb.body).slice(0, 120)}`)
      if (fs.readFileSync(ra.outFile, 'utf8') !== a.result.report.text) fail('the first run\'s report file no longer holds its report')
    }
    // A run id that is no clock reading, or none, stops the run after Scope: no report path is named
    // from it and no other agent runs.
    for (const [label, runId] of [['a date', DATE], ['an empty run id', ''], ['a path', '../x'], ['no run id', undefined]]) {
      const r = await execute(newRepo(), { gate: 'G3' }, { ...served, runId })
      if (!/^the Scope agent returned run id /.test((r.result && r.result.halted) || '') || r.calls.length !== 1) fail(`${label}: ${r.calls.length} agent(s) ran; returned ${JSON.stringify(r.result).slice(0, 200)}`)
    }
    const drifted = driftAll.splice(driftBefore)
    if (drifted.length !== 1 || !/^scope: \$\.runId: /.test(drifted[0])) fail(`the #1212 runs drifted from the schema other than in the missing run id:\n  ${drifted.join('\n  ')}`)
  }
} catch (e) {
  console.error(`gate-evidence_tests: the script could not run: ${e && e.stack ? e.stack : e}`)
  console.log('gate-evidence_tests: ERROR')
  process.exit(2)
}

for (const f of failures) console.error(`FAIL: ${f}`)
console.log(failures.length ? `gate-evidence_tests: ${failures.length} failure(s) across ${checks} checks` : `gate-evidence_tests: ${checks} checks, all held`)
process.exit(failures.length ? 1 : 0)
