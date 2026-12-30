// The morning script's test companion. Owner: integrator. Tracked beside the script (#263), named
// for it as retro_tests.mjs and review-queue_tests.mjs are for theirs.
//
//   node .claude/workflows/morning_tests.mjs [script]
//
// Runs morning.js end to end with agent, parallel, log and phase stubbed, and with gh stubbed where
// the script reaches it: through its agents, each of which the stub plays faithfully from a served
// fixture. The Replay agent serves the `Overnight <date>` listing and the issue as gh would, and the
// phase files as they lie on disk; the Apply phase's reader serves the issue's comments (#319); the
// Verify agent serves the pull request's comments to the real tools/review_record.py and reports
// what it said; the appliers and the hand-over report what they were asked to do instead of doing it. The
// window courier serves the records of .claude/workflows/fixtures/follow-ups-reader.json (#1714); the
// discovery courier runs the real tools/follow_ups_reader.py discovery step against a gh double that
// answers from the served pull requests (#1716), and its knobs bend what the courier hands back. Each row
// of .claude/workflows/fixtures/overnight-questions.json, the questions case table, is served as the
// Overnight issue's comments to the after pass (#1699). No agent, gh or network call is
// made. The main checkout the script is given is a throwaway git repository with this repository's
// .gitignore, and a stubbed agent writes every PHASE FILE and OUTPUT FILE its prompt names into it,
// so a rerun reads back what the first run left. Every stub's return is validated against the
// schema the script passed, so a fixture that drifts from the script's schemas fails here rather
// than at a launch. Exits 0 when every check holds, 1 when one fails (each failure printed), 2 when
// the script cannot run. Its last line is its verdict.
//
// Checkout inputs: .claude/workflows/review-queue.js
//
// That line names the script the twin check (18a) reads beside this one's own (#1694 Q6). tools/check.sh
// matches such a line only for a companion under tools/ or .github/; this one it runs, with every
// workflow companion, on any change under .claude/workflows/ (#276), which check 18a holds for that file.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const scriptPath = process.argv[2] || path.join(here, 'morning.js')
const top = path.resolve(here, '..', '..')
const READER = path.join(top, 'tools', 'review_record.py')
// The records tools/follow_ups_reader.py prints (#1714), which the window courier is served from;
// tools/follow_ups_reader_tests.py holds them to the keys the reader prints.
const FU_FIXTURE = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'follow-ups-reader.json'), 'utf8'))
// The ticket-shape check the follow-ups filer runs on each body before it files it (#479), and the
// ownership block its owners come from, both read from this checkout as the morning's agents read them.
const SHAPE = path.join(top, 'tools', 'ticket_shape.py')
const OWNERSHIP_MD = fs.readFileSync(path.join(top, 'OWNERSHIP.md'), 'utf8')
const shapeOf = (body, label) => {
  const r = spawnSync('python3', ['-I', SHAPE, '-'], { cwd: top, encoding: 'utf8', input: JSON.stringify({ number: 0, body, labels: [{ name: label }], subIssuesSummary: { total: 0 }, blockedBy: { nodes: [] } }) })
  const lines = String(r.stdout || '').trim().split('\n')
  return { status: r.status, last: lines[lines.length - 1] || '', failures: lines.filter((l) => /^ticket-shape: (?!note:|pass:|fail:)/.test(l)), notes: lines.filter((l) => l.startsWith('ticket-shape: note: ')) }
}
// The ticket template's headings (#973), as the ticket names the set, and what a filed body breaks of
// it: each `##` heading outside the set, and each heading note tools/ticket_shape.py prints on it, and
// each derived-owner note, an Owner line beside a Touches line that names a path (#1070). A
// run of the check that judged nothing (exit 2, or no exit) is itself an entry, so an unreadable body
// or a broken check reads as off the template rather than as a body with no notes (CODING_STANDARDS.md
// -> "A check fails closed").
const TICKET_SET = ['Parent', 'What to build', 'Acceptance criteria', 'Blocked by']
const offTemplate = (body, label) => {
  const shape = shapeOf(body, label)
  return [
    ...String(body).split('\n').filter((l) => /^## /.test(l) && !TICKET_SET.includes(l.slice(3).trim())).map((l) => `writes "${l}"`),
    ...(shape.status === 0 || shape.status === 1 ? [] : [`tools/ticket_shape.py judged nothing: exit ${shape.status}, ${shape.last}`]),
    ...shape.notes.filter((l) => /^ticket-shape: note: (heading|derived-owner):/.test(l)),
  ]
}
const DATE = '2026-10-21'
const MORNING_REL = `.scratch/overnight/log/morning-${DATE}`
const WT = '/tmp/morning-tests-wt/overnight-2026-10-21'

// ---------------------------------------------------------------- a minimal JSON Schema check
// The subset the script's schemas use: type, properties, required, items, enum, minimum.
const validate = (schema, value, where = '$') => {
  const bad = []
  if (!schema) return [`${where}: no schema`]
  const t = schema.type
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value
  if (t && !(t === kind || (t === 'number' && kind === 'integer'))) return [`${where}: ${kind}, expected ${t}`]
  if (schema.enum && !schema.enum.includes(value)) bad.push(`${where}: ${JSON.stringify(value)} not in ${schema.enum.join('|')}`)
  if (schema.minimum !== undefined && value < schema.minimum) bad.push(`${where}: ${value} below ${schema.minimum}`)
  if (t === 'object') {
    for (const k of schema.required || []) if (!(k in value)) bad.push(`${where}.${k}: missing`)
    for (const [k, s] of Object.entries(schema.properties || {})) if (k in value) bad.push(...validate(s, value[k], `${where}.${k}`))
  }
  if (t === 'array' && schema.items) value.forEach((v, i) => bad.push(...validate(schema.items, v, `${where}[${i}]`)))
  return bad
}

// ---------------------------------------------------------------- the record the stubs serve
const sha = (c) => c.repeat(40)
// A fixture's issue number, built so the steering check's citation search (#NNN must name an issue
// here) does not read the made-up tickets of these fixtures as citations.
const cite = (n) => '#' + n
const HEAD = sha('c')
const OLDER = sha('d')
// The last line a scratch sweep prints when it has acted (#943), as tools/scratch_sweep.py words it.
const SWEPT = 'scratch_sweep: applied: 3 of 3 done; .scratch/overnight/log/ was 1780000000 bytes, now 140000000 bytes; rule 3 freed 0 bytes under .scratch/'
const BASE = sha('b')
const ISSUE = 226
const URL = (n) => `https://github.com/adammedford/spa-platform/issues/${n}`
const comment = (n, body, at) => ({ author: 'adammedford', createdAt: at, url: `${URL(ISSUE)}#issuecomment-${n}`, body })
const PRE = `Answer: yes, pre-accepted under the standing answer granted ${DATE}`
// Q1 and Q2 on ticket 300; ticket 301's comment is split into two parts with Q3's Answer line in the second, and
// Q4 open; the body carries a decoy Q99 that must never be read as a question.
const QUESTIONS = [
  comment(1, `## Questions: ${cite(300)}, issue-300, First ticket\n\nThe grilling record is on ${cite(300)}.\n\n**Q1.** Add the glossary term Morning branch?\nRecommended: Yes.\n${PRE}\n\n**Q2.** Rewrite the landing guide sentence?\nRecommended: Yes.\n${PRE}\n`, '2026-10-21T06:00:00Z'),
  comment(2, `## Questions: ${cite(301)}, issue-301, Second ticket (part 1 of 2)\n\n**Q3.** File the workstream ticket for the proxy?\nRecommended: Yes, under #51.\n`, '2026-10-21T06:00:01Z'),
  comment(3, `## Questions: ${cite(301)}, issue-301, Second ticket (part 2 of 2)\n\n${PRE}\n\n**Q4.** Change the port?\nRecommended: none given.\nAnswer: open\n`, '2026-10-21T06:00:02Z'),
  comment(4, '## Carried, already answered\n\n- #56 (1.4), ECS cluster\n', '2026-10-21T06:00:03Z'),
]
const BODY = `Standing answer: granted for this run (${DATE}).\n\n**3 integrated, 0 partial.**\n\nBase \`bbbbbbb\`.\n\n**Q99.** A decoy the body must never contribute.\n${PRE}\n`
const CONFIRM = comment(9, 'Confirm Q1 to Q3 as pre-accepted, with the overrides below.\n\nQ2: yes, the first override\nQ2: no, the second override wins\n', '2026-10-21T08:00:00Z')
const issueWith = (comments, body = BODY) => ({ number: ISSUE, title: `Overnight ${DATE}`, url: URL(ISSUE), state: 'OPEN', body, comments })
const LISTING_ONE = [{ number: ISSUE, title: `Overnight ${DATE}`, state: 'OPEN' }, { number: 78, title: 'morning: land an overnight run', state: 'OPEN' }]
// A pull request comment in GitHub's REST shape, as `gh api --paginate --slurp` pages it.
const prComment = (id, body, at) => ({ body, created_at: at, html_url: `https://github.com/adammedford/spa-platform/pull/400#issuecomment-${id}`, author_association: 'OWNER', user: { login: 'adammedford' } })
const RECORD_MERGE = [prComment(11, `Findings: none.\n\nReviewed ${HEAD} against ${BASE}: merge`, '2026-10-21T07:00:00Z')]

// Follow-ups (#292): pull request #287's three review records, as GitHub serves them, the latest
// ending its findings with the follow-ups table review-queue.js writes. Of #287's three carried
// findings, deploy.sh building without --pull is owned by #288 by the third record, so the table
// lists the other two: logs_tests.py and cell_doubles_tests.py running in no CI job, and the
// provisional #244 Q9 answer disagreeing with end-app-sessions.md. #288 is served as filed, in its
// real shape, whose Raised-by line names #287 too.
const PR287 = 'https://github.com/adammedford/spa-platform/pull/287'
const R287 = [`${PR287}#issuecomment-6340588449`, `${PR287}#issuecomment-6342205384`, `${PR287}#issuecomment-6343000001`]
const H287 = ['ed8d0633e9c1360fb7c2e425f63237676f4db648', '701ba9465d3d90575cecf19c09afee80346ada39', '76704c53c36ea51a9a4a81a206b76de7cf46e98c']
const F287 = 'ae6e2e19be974ca96e75ac0a0aef1e588a9ba9a5'
const FINDING_CI = 'logs_tests.py and cell_doubles_tests.py run in no CI job'
const FINDING_Q9 = 'The provisional #244 Q9 answer disagrees with end-app-sessions.md'
const FOLLOW_UPS_287 = `## Follow-ups\n\nCarried findings that name no open ticket; the morning run files each one.\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n| ${FINDING_CI} | Spec | 76704c5:.github/workflows/ci.yml lines 321-326 \\| tools/scripts | ${R287[0]} |\n| ${FINDING_Q9} | Spec | #244 Q9; docs/runbooks/end-app-sessions.md | this record |\n`
const rec287 = (i, verdict, extra = '') => ({ body: `## Review\n\nHead ${H287[i]}.\n\n## Spec\n\n- a finding\n\n${extra}\n## Mutations\n\n- none\n\nReviewed ${H287[i]} against ${F287}: ${verdict}`, author_association: 'OWNER', html_url: R287[i], created_at: `2026-10-22T0${i + 1}:00:00Z` })
const ISSUE_288 = { number: 288, title: 'deploy.sh pulls the base image when it builds the gateway', body: `**Raised by:** #273, from the reviews of #287 (${R287[1]})\n**Owner:** ws1-infra\n`, url: 'https://github.com/adammedford/spa-platform/issues/288' }
const FU287 = { prs: [{ number: 287, comments: [rec287(0, 'hold'), rec287(1, 'hold'), rec287(2, 'merge', FOLLOW_UPS_287)], reviews: [] }], filed: [ISSUE_288] }
// #479: #443's record, whose follow-ups the morning of 2026-10-28 filed as #458 to #461 with a
// Raised-by line alone, in the places those rows named, and a row that names no path at all.
const PR443 = 'https://github.com/adammedford/spa-platform/pull/443'
const R443 = `${PR443}#issuecomment-6432334669`
const FINDING_DDB = 'ci.yml:657-658 still says no DynamoDB table exists anywhere in this platform, though the cell now declares the session table'
const FINDING_DEADLINE = 'The three provider-deadline tests (300 ms, 500 ms) still bound the whole login backchannel'
const FINDING_NOPATH = 'The pull request description names a test id the diff never proves'
const FOLLOW_UPS_443 = `## Follow-ups\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n| ${FINDING_DDB} | Standards | .github/workflows/ci.yml:657-658 | this record |\n| ${FINDING_DEADLINE} | Standards | tests/Platform.Identity.Tests/AccessTokenSourceTests.cs; \`tests/Platform.Identity.Tests/BackchannelTimeoutTests.cs:41\` | this record |\n| ${FINDING_NOPATH} | Spec | the pull request description | this record |\n`
const REC443 = { body: `## Review\n\n${FOLLOW_UPS_443}\nReviewed ${sha('e')} against ${sha('f')}: merge`, author_association: 'OWNER', html_url: R443, created_at: '2026-10-28T01:00:00Z' }
const FU443 = { prs: [{ number: 443, comments: [REC443], reviews: [] }], filed: [] }
// #966: a record in the five-column table review-queue.js writes since, each row naming in its Fails on
// cell the input or state on which the finding gives the wrong result. #443's and #287's records stay
// four-column, as every record before #966 is, and their rows read with an empty Fails on.
const PR966 = 'https://github.com/adammedford/spa-platform/pull/966'
const R966 = `${PR966}#issuecomment-6600000001`
const FINDING_TAB = 'review_record.py prints a tab inside a Finding cell unchanged'
const FAILS_TAB = 'A Finding cell holding a tab is cut at that tab by tools/land.sh, so its title never matches the filed issue \\| its warning repeats.'
const FINDING_DOCS = 'The landing guide still names the four-column table'
const FAILS_DOCS = 'A hand-filer reading docs/agents/review.md writes a row with no Fails on.'
const FOLLOW_UPS_966 = `## Follow-ups\n\n| Finding | Axis | Where | First carried by | Fails on |\n| --- | --- | --- | --- | --- |\n| ${FINDING_TAB} | Standards | tools/review_record.py:300 | this record | ${FAILS_TAB} |\n| ${FINDING_DOCS} | Spec | docs/agents/review.md | this record | ${FAILS_DOCS} |\n`
const REC966 = { body: `## Review\n\n${FOLLOW_UPS_966}\nReviewed ${sha('a')} against ${sha('b')}: merge`, author_association: 'OWNER', html_url: R966, created_at: '2026-11-05T01:00:00Z' }
const FU966 = { prs: [{ number: 966, comments: [REC966], reviews: [] }], filed: [] }

// #300: #287's description as the morning wrote it at the first head, served verbatim from its edit
// history, and the first-parent merges of the branch it was rebuilt to (76704c5), oldest first.
const BODY_287_FIRST = [
  "Land the overnight run of 2026-10-22",
  "",
  "Overnight issue: #286. Base `ae6e2e19be974ca96e75ac0a0aef1e588a9ba9a5`, head `ed8d0633e9c1360fb7c2e425f63237676f4db648`. 15 integrated, 1 partial, 1 failed, 7 skipped (blocked by the failed one).",
  "",
  "## Integrated",
  "",
  "| Task | Issue | Task merge |",
  "| --- | --- | --- |",
  "| issue-233 | #233 | `6964163` |",
  "| issue-235 | #235 | `58f0285` |",
  "| issue-239 | #239 | `192f2a6` |",
  "| 6.7 | #62 | `032eb43` (+ `eab8420`, roadmap refresh) |",
  "| issue-158 | #158 | `9b46ca8` |",
  "| issue-193 | #193 | `246c1a0` |",
  "| issue-234 | #234 | `a30b942` |",
  "| issue-251 | #251 | `9916904` |",
  "| issue-253 | #253 | `53f5d7a` |",
  "| issue-198 | #198 | `fff1181` |",
  "| issue-254 | #254 | `c32e8f3` |",
  "| issue-237 | #237 | `2946115` |",
  "| issue-240 | #240 | `9765c54` |",
  "| issue-243 | #243 | `10828ec` |",
  "| issue-273 | #273 | `ed8d063` |",
  "",
  "## Partial",
  "",
  "| Task | Issue | Task merge |",
  "| --- | --- | --- |",
  "| issue-241 | #241 | `2eebae1` (\"Merge part of task issue-241\") |",
  "",
  "## Failed",
  "",
  "| Task | Issue | Merge |",
  "| --- | --- | --- |",
  "| issue-145 | #145 | none; branch `task/issue-145-stage-host-2-10-stagehost-capturedlog-and-rawhtt` at `2e14356` is kept for #146 to fork from (CS0104 collision only #146's commit removes) |",
  "| skipped: #146, #147, #148, #149, #150, #151, #152 | | none; \"blocker not integrated: issue-145\" |",
  "",
  "#239 and #62 carry `Ticket:` rather than `Closes`: #239's lane reported box 2 as Outstanding (its task merge `192f2a6` names the count, so tick box 2 and change the line to `Closes #239` if you agree), and #62 still holds boxes 2 and 3, moved to #244 under #232 Q9, whose removal from #62's body is a morning act (#244's Q6).",
  "",
  "Closes #233",
  "Closes #235",
  "Closes #158",
  "Closes #193",
  "Closes #234",
  "Closes #251",
  "Closes #253",
  "Closes #198",
  "Closes #254",
  "Closes #237",
  "Closes #240",
  "Closes #243",
  "Closes #273",
  "Ticket: #239",
  "Ticket: #62",
  "Ticket: #241",
  "",
  "Outstanding: #241: CI does not run tools/scripts/certs_tests.py yet; that waits on change request contracts/changes/issue-241-ci-runs-the-certs-companion.md (two ci.yml steps and a D-3 sentence). Until then only tools/check.sh --full runs it. #239: box 2 is met by task merge 192f2a6 but not ticked. #62: boxes 2 and 3 moved to #244 and are still in #62's body.",
  "Outstanding test ids: none",
  "",
  "Evidence: 16 integration gate logs in .scratch/overnight/log (one per merged lane); the last, issue-273-integrate.txt, ran tools/check.sh --full at HEAD=ed8d0633e9c1360fb7c2e425f63237676f4db648 and ended \"check: pass:\", with 1715 .NET tests passed, 0 failed. The morning re-ran tools/check.sh --base ae6e2e1 at that head (pass) and pushed with the pre-push hook running.",
  "",
  "Merge subject: Land the overnight run of 2026-10-22",
  "",
  "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
  "",
].join('\n')
const MERGES_287 = [
  { sha: "993b0801081fbddf0c7ad9afbfba7a702399e6a4", subject: "Merge task issue-233: the mock API image makes /app readable by the runtime user" },
  { sha: "d93ed8acae9df4deb71c3817fc3d1af59846bcd4", subject: "Merge task issue-235: spactl references AWSSDK.Signin, and a test loads a login_session profile" },
  { sha: "2ece748e3a476f64e2e92b9980b95247545f92a5", subject: "Merge task issue-239: the trust and execution documents merge no other policy document" },
  { sha: "340fd0758f9dcda06328b4a8c605fcde524264c3", subject: "Merge part of task 6.7: operating notes for deploy, rollbacks, secret rotation, ending an app's sessions and teardown" },
  { sha: "118293a4bab2f07d4fd4daa51e9319a160267e1b", subject: "Merge part of task issue-241: certs.sh resolves its Region the way preflight.sh does and refuses without one" },
  { sha: "4bd8ea7e319642564bdc176beab3e19a11f70d0e", subject: "Merge task issue-158: the rule-id-literal rule takes the eleven problem codes" },
  { sha: "4564c13d30896939a56ff0d5e74010ab58192564", subject: "Merge task issue-193: change requests 1.6b, 1.7 and issue-122 decided, and the decision rule holds disagreeing Status lines" },
  { sha: "4028026334330e80a3ac8df841dd95d4c08a040e", subject: "Merge task issue-234: image_build_tests.py holds the mock API's Dockerfile to the runtime-read case" },
  { sha: "8cf855383ab8f522a70e5c0a838ed57764225a79", subject: "Merge task issue-251: deploy.sh and rollback.sh redact the apps' client ids in the platform root's plan" },
  { sha: "b3122dab203cca3f4e52feb9e46f05a0d2aa23a3", subject: "Merge task issue-253: Playwright failures in the deployed e2e rows print no URL query, and F-06's switch-back runs under its own bound" },
  { sha: "559b8911b46ade3242418a580f60422df2aad3b5", subject: "Merge task issue-198: tunnel.sh reads the cluster, service and ALB from the outputs document" },
  { sha: "9e32b7532af8cb8c66ce0ec06322ad14c069d975", subject: "Merge task issue-254: F-05's web storage check names nothing on failure" },
  { sha: "cefbd4a08ed7eb10975d167f0e34988dc7dc71c3", subject: "Merge task issue-237: the full check runs the companions of a library a change touches" },
  { sha: "5f63d6ac61f9859bee7eb4bd9f05523198a4b3a0", subject: "Merge task issue-240: GLOSSARY.md carries Problem code and OAuth error value" },
  { sha: "dec982d9923aca156731cf3bfa0a8c64542cc071", subject: "Merge task issue-243: CI runs the cell scripts' six companions in both jobs, and D-3 names them" },
  { sha: "27ad35d7264e45029ced64b58fc63b3f610f1be7", subject: "Merge task issue-273: the gateway image runs .NET runtime 10.0.13, and the three runtimes are read one way" },
]

const made = []
process.on('exit', () => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }) })

const newRepo = () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'morning-tests-'))
  made.push(repo)
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' })
  git('init', '-q')
  fs.copyFileSync(path.join(top, '.gitignore'), path.join(repo, '.gitignore'))
  fs.writeFileSync(path.join(repo, 'README.md'), 'tracked\n')
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'start')
  return { repo, git, thrown: [], schemaFailures: [], peaks: {} }
}

const phaseFilesOn = (dir) => {
  const out = []
  const walk = (d) => {
    if (!fs.existsSync(d)) return
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (e.name.endsWith('.json')) {
        const j = JSON.parse(fs.readFileSync(p, 'utf8'))
        out.push({ name: path.relative(dir, p).replace(/\.json$/, ''), inputs: j.inputs, result: j.result })
      }
    }
  }
  walk(dir)
  return out
}

// The Verify agent's record step, played with the real reader: exit 0 a merge record at the URL it
// prints, "says hold: <url>" a hold. The prompt names the reader's --pr form, which runs gh; the
// stub has no gh, so it serves the same listings to the stdin form, which gives the same answer for
// the same pull request (#488; tools/review_record.py's docstring).
const readRecord = (head, comments, reviews = []) => {
  const r = spawnSync('python3', ['-I', READER, head], { input: JSON.stringify({ comments: [comments], reviews: [reviews] }), encoding: 'utf8' })
  if (r.status === 0) return { verdict: 'merge', head, url: r.stdout.trim(), reader: 'exit 0' }
  const hold = /says hold: (\S+)/.exec(r.stderr)
  if (r.status === 1 && hold) return { verdict: 'hold', head, url: hold[1], reader: 'exit 1: hold' }
  return { verdict: 'none', head: '', url: '', reader: `exit ${r.status}: ${r.stderr.split('\n')[0]}` }
}

// The Verify agent's ticket read (#971), played with the real reader: the body saved to a file, then
// `retro_record.py report <file> --title "Overnight <date>"`, whose tickets it returns.
const REPORT_READER = path.join(top, 'tools', 'retro_record.py')
const readTickets = (body, date) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'morning-report-'))
  try {
    const file = path.join(dir, 'report-body.md')
    fs.writeFileSync(file, body)
    const r = spawnSync('python3', ['-I', REPORT_READER, 'report', file, '--title', `Overnight ${date}`], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`retro_record.py report exited ${r.status}: ${r.stderr}`)
    return JSON.parse(r.stdout).tickets
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

// The follow-ups reader's index of one comment or review (#514), as the prompt's jq prints it: its
// record-like lines (a looser pattern than the record grammar, which the script applies), its size and
// whether it holds the follow-ups table's header. SPLIT is the jq's line split, PY_LINE_BREAK's set.
const SPLIT = /\r\n|[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/
const LOOSE = /Reviewed [0-9a-f]{40} against [0-9a-f]{40}: (merge|hold)/
const indexed = (e, at, review) => {
  const b = e.body || ''
  return { url: e.html_url, at: e[at] || '', association: e.author_association, state: review ? e.state || '' : '', bytes: Buffer.byteLength(b), hasTable: b.includes('| Finding | Axis | Where | First carried by |'), lines: b.split(SPLIT).filter((l) => LOOSE.test(l)) }
}
// A served pull request with the legacy fixtures' defaults (#514, Q17 of #599), only where the key is absent.
const servedPrs = (f) => (f.prs || []).map((p) => {
  const times = [...(p.comments || []).map((c) => c.created_at), ...(p.reviews || []).map((r) => r.submitted_at)].filter(Boolean).sort()
  return { ...('state' in p ? {} : { state: 'OPEN' }), ...('mergedAt' in p ? {} : { mergedAt: '' }), ...('updatedAt' in p ? {} : { updatedAt: times[times.length - 1] || '2026-10-21T00:00:00Z' }), ...p }
})

// The return limit the couriers are played under (#1649): BATCH_BYTES's 24,000 bytes, the size morning.js
// keeps a batch reader's bodies to. On 2026-12-10 the window reader would not return its 31 KB of hand-overs
// and the follow-ups reader its 217 KB read; each wrote its OUTPUT FILE and returned a pointer. A courier's
// record over the limit comes back in that shape, as an error and no record.
const RETURN_BYTES = 24000
const OVERFLOWING = (label) => /^followups-(window|discovery:\d+)(:\d+)?$/.test(label)
const TOO_LARGE = 'Result too large to return whole: the complete read succeeded and is written as JSON to its run log. Rather than return a truncated result that looks complete, this return is left empty on purpose. Read the file as the result.'

// The discovery courier (#1716) runs the real tools/follow_ups_reader.py discovery step, as its prompt's
// command says, with a gh double alone on PATH that answers from the served pull requests as GitHub would
// (the listing, each one's comments and reviews pages, the issue comments since a time, a pull request's
// view and the open issues), so a whole pass judges what the reader prints, and the reader judges the
// records through the real tools/review_record.py. The double fails a call it does not answer (exit 97).
const GH_DOUBLE = String.raw`import json, os, sys
args = sys.argv[1:]
world = json.load(open(os.environ["WORLD"]))
def answer(value):
    if isinstance(value, dict) and "error" in value:
        sys.stderr.write(value["error"] + "\n"); sys.exit(1)
    sys.stdout.write(json.dumps(value) + "\n"); sys.exit(0)
def unexpected():
    sys.stderr.write("double: unexpected call " + json.dumps(args) + "\n"); sys.exit(97)
if args == ["pr", "list", "--state", "all", "--base", "main", "--limit", "1000", "--json", "number,state,mergedAt,updatedAt"]:
    answer(world["prs"])
if args[:2] == ["pr", "view"] and args[3:] == ["--json", "number,state,mergedAt"]:
    answer(world["view"].get(args[2]) or unexpected())
if args == ["issue", "list", "--state", "open", "--limit", "500", "--json", "number,title,body,url,state,author"]:
    answer(world["open"])
if args[:3] == ["api", "--paginate", "--slurp"] and len(args) == 4:
    since = "repos/{owner}/{repo}/issues/comments?since="
    if args[3].startswith(since) and args[3].endswith("&per_page=100"):
        if world["sinceError"]:
            answer({"error": world["sinceError"]})
        at = args[3][len(since):-len("&per_page=100")]
        answer([[c for c in world["allComments"] if (c.get("created_at") or "") >= at]])
    for kind, prefix, suffix in (("comments", "repos/{owner}/{repo}/issues/", "/comments"), ("reviews", "repos/{owner}/{repo}/pulls/", "/reviews")):
        if args[3].startswith(prefix) and args[3].endswith(suffix):
            n = args[3][len(prefix):-len(suffix)]
            if n in world["errors"]:
                answer({"error": world["errors"][n]})
            if n not in world[kind]:
                unexpected()
            answer([world[kind][n]])
unexpected()
`
const PYTHON = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim()
// served.followUps as the reader's world: {prs, filed, ownership, listingError, commentsError, prErrors: {n: why}}.
const discoverOn = (env, served, prompt) => {
  const f = served.followUps || { prs: [], filed: [] }
  const prs = servedPrs(f)
  const command = (/^`cd \S+ && python3 -I tools\/follow_ups_reader\.py (discovery [^`]*)`$/m.exec(prompt) || [])[1]
  if (!command) throw new Error(`#1716: the discovery courier's prompt names no discovery command:\n${prompt}`)
  const bin = path.join(env.repo, '..', `${path.basename(env.repo)}-bin`)
  fs.mkdirSync(bin, { recursive: true })
  made.push(bin)
  fs.writeFileSync(path.join(bin, 'gh'), `#!${PYTHON} -I\n${GH_DOUBLE}`, { mode: 0o755 })
  const world = {
    prs: f.listingError ? { error: f.listingError } : prs.map((p) => ({ number: p.number, state: p.state, mergedAt: p.mergedAt || null, updatedAt: p.updatedAt })),
    view: Object.fromEntries(prs.map((p) => [String(p.number), { number: p.number, state: p.state, mergedAt: p.mergedAt || null }])),
    open: served.applyTickets || [],
    sinceError: f.commentsError || '',
    allComments: prs.flatMap((p) => p.comments || []),
    errors: Object.fromEntries(Object.entries(f.prErrors || {}).map(([n, why]) => [String(n), why])),
    comments: Object.fromEntries(prs.map((p) => [String(p.number), p.comments || []])),
    reviews: Object.fromEntries(prs.map((p) => [String(p.number), p.reviews || []])),
  }
  fs.writeFileSync(path.join(bin, 'world.json'), JSON.stringify(world))
  fs.writeFileSync(path.join(env.repo, 'OWNERSHIP.md'), f.ownership === undefined ? OWNERSHIP_MD : f.ownership)
  const argv = command.split(' ').slice(1)
  const r = spawnSync(PYTHON, ['-I', path.join(top, 'tools', 'follow_ups_reader.py'), 'discovery', ...argv], { cwd: env.repo, encoding: 'utf8', env: { PATH: bin, HOME: bin, LC_ALL: 'C', WORLD: path.join(bin, 'world.json') }, timeout: 600000 })
  const lines = String(r.stdout || '').trim().split('\n')
  if (r.status === 2 || lines.length !== 1 || !lines[0]) throw new Error(`#1716: the discovery step printed no record (exit ${r.status}): ${r.stdout}${r.stderr}`)
  return { record: JSON.parse(lines[0]), exit: r.status }
}

const jsonAfter = (prompt, marker) => {
  const m = new RegExp(`^${marker}: (.*)$`, 'm').exec(prompt)
  return m ? JSON.parse(m[1]) : null
}

// served: { listing, issue, verify: {...overrides}, recordComments, agentRecord, kinds: {q: kind},
//           followUps: { prs: [{number, state, mergedAt, updatedAt, comments, reviews}], filed: [issues already filed] },
//           followUps.swapFiled: { <number>: {title, body} }, already-filed issues a record reader returns with
//           another text than GitHub's; filedReader: the filed-issue reader's fault (#1704), 'nothing', 'throw',
//           'error' (no issue and an error) or 'stranger' (each issue under a number it was not asked for),
//           followUps.ownership: OWNERSHIP.md's text as the reader returns it (this checkout's by default),
//           followUps.listingError, commentsError, prErrors, stripRecord: what gh or a record reader fails (#514),
//           window: fields of the window record the courier is served (#1714), over the fixture's backfill
//           record, or windowFixture: the fixture's record to start from; startedAt, its discovery start;
//           courier: [knob per read], each 'nothing', 'error', 'throw', 'empty', 'other' (another step's
//           record), 'subject' (another night's), 'short' (a listing short of its count) or 'shortUnread'
//           (an unread list short of its count), '' a whole read,
//           discovery: {page: [knob per read]}, each 'nothing', 'error', 'throw', 'empty', 'overflow' (the
//           2026-12-10 shape), 'other' (another step's record), 'running', 'echo' (another window's),
//           'shortUnread', 'overlap', 'short' (a page short of its entries), 'ownership' (bytes apart from
//           the count) or 'noFetch' (no page of the fetch index), '' the reader's record (#1716);
//           discoveryFixture: true serves the fixture's discovery record in place of the reader's,
//           filerDrops: [title], filerUnreachable,
//           replay: {pending, renamed, stoppedAt, reason}, the Replay agent's own fields as it returned them,
//           rewrite: [issue], after: {...}, refresh: the description writer's return (#300), nothingFrom: [label], the agents that return nothing,
//           as a failed agent does,
//           readFault: { <label>: knob }, one reader of a verified read bent on that one read (#1694): 'throw',
//           'error', 'empty' (no item and no error), 'standin' (each text a pointer to a file, error ''),
//           'stranger' (an item under a key not asked for beside those asked for), 'leftout' (the last item
//           returned under a key not asked for), 'short' or 'long' (each text a character short or long before
//           its trailing newlines), 'tail' (each text's trailing newlines dropped), 'trim' (each text's
//           trailing whitespace dropped), 'author' (each item under another account); a record reader's own
//           (#1717): 'at' (each item at another time), 'association' (each item under another association), 'state'
//           (each item in another state) }
function stub(env, scriptArgs, served) {
  const calls = []
  const inFlight = {}
  globalThis.args = { repo: env.repo, wt: WT, ...scriptArgs }
  globalThis.phase = () => {}
  globalThis.log = (m) => { env.logs = env.logs || []; env.logs.push(String(m)) }
  globalThis.parallel = (fns) => Promise.all(fns.map((f) => f().catch((e) => { env.thrown.push(e); return null })))
  // A verified read's return (#1694): its comments as items keyed by URL, bent by served.readFault[label].
  const itemsOf = (label, comments) => bentItems(label, comments.map((c) => ({ key: c.url, text: c.body, author: c.author, createdAt: c.createdAt })))
  const bentItems = (label, items) => {
    const knob = (served.readFault || {})[label] || ''
    const each = (f) => items.map((i) => ({ ...i, text: f(i.text) }))
    if (knob === 'throw') throw new Error('the reader session ended before it returned')
    if (knob === 'error') return { items: [], error: 'HTTP 502 from gh' }
    if (knob === 'empty') return { items: [], error: '' }
    if (knob === 'standin') return { items: each(() => 'FILE: the comment is written to /tmp/reader-output.json'), error: '' }
    if (knob === 'stranger') return { items: [...items, { ...items[0], key: `${items[0].key}-stranger` }], error: '' }
    if (knob === 'leftout') return { items: [...items.slice(0, -1), { ...items[items.length - 1], key: `${items[items.length - 1].key}-stranger` }], error: '' }
    if (knob === 'short') return { items: each((t) => t.replace(/[^\n](\n*)$/, '$1')), error: '' }
    if (knob === 'long') return { items: each((t) => t.replace(/(\n*)$/, 'x$1')), error: '' }
    if (knob === 'tail') return { items: each((t) => t.replace(/\n+$/, '')), error: '' }
    if (knob === 'trim') return { items: each((t) => t.trimEnd()), error: '' }
    if (knob === 'author') return { items: items.map((i) => ({ ...i, author: 'someone-else' })), error: '' }
    if (knob === 'at') return { items: items.map((i) => ({ ...i, at: '2026-10-01T00:00:00Z' })), error: '' }
    if (knob === 'association') return { items: items.map((i) => ({ ...i, association: 'NONE' })), error: '' }
    if (knob === 'state') return { items: items.map((i) => ({ ...i, state: 'DISMISSED' })), error: '' }
    if (knob) throw new Error(`readFault: no knob ${knob}`)
    return { items, error: '' }
  }
  globalThis.agent = async (prompt, opts) => {
    const label = opts.label
    const cls = label.startsWith('apply:commit') ? 'commit' : label.startsWith('apply:tracker') ? 'tracker' : 'other'
    inFlight[cls] = (inFlight[cls] || 0) + 1
    inFlight.all = (inFlight.all || 0) + 1
    env.peaks[cls] = Math.max(env.peaks[cls] || 0, inFlight[cls])
    env.peaks.all = Math.max(env.peaks.all || 0, inFlight.all)
    try {
      await new Promise((r) => setTimeout(r, 5))
      calls.push({ label, prompt, schema: opts.schema })
      if ((served.nothingFrom || []).includes(label)) return null
      let out
      if (label === 'replay') {
        // Replay returns the issue's identity and no body or comment (#319): the comments are served
        // only to the Apply phase's reader below, so a case that reads an answer proves Apply read it.
        const issue = served.issue === undefined ? issueWith([...QUESTIONS, CONFIRM]) : served.issue
        out = {
          listing: served.listing || LISTING_ONE,
          issue: issue ? { number: issue.number, title: issue.title, url: issue.url, state: issue.state } : { number: 0, title: '', url: '', state: '' },
          phaseFiles: phaseFilesOn(path.join(env.repo, MORNING_REL)),
          counts: served.replayCounts || { comment: { applied: 0, skipped: 0, failed: 0 }, edit: { applied: 0, skipped: 0, failed: 0 }, close: { applied: 0, skipped: 0, failed: 0 }, create: { applied: 0, skipped: 0, failed: 0 } },
          creates: [], pending: '', renamed: '', stoppedAt: 0, reason: '',
          ...(served.replay || {}),
        }
      } else if (label === 'comments') {
        // The Apply phase's index (#319): the Overnight issue's comments, every one, in order, with the
        // first 200 characters of each body and no more (the prompt's jq is run on gh's shape in 19a).
        // served.commentsIssue: the number it reports reading, as a reader that read the wrong issue would.
        // served.indexEntry: what the reader makes of comment 1's entry, as one returning what the jq cannot print (#1098).
        // The follow-ups comments a pass on this checkout posted (#1082) are on the issue after the served ones.
        const issue = served.issue === undefined ? issueWith([...QUESTIONS, CONFIRM]) : served.issue
        const indexed = [...(issue ? issue.comments : []), ...(env.fuPosted || [])].map((c) => ({ author: c.author, createdAt: c.createdAt, url: c.url, bytes: Buffer.byteLength(c.body), tail: /\n*$/.exec(c.body)[0].length, head: c.body.slice(0, 200) })).map((c) => (served.indexEntry && c.url.endsWith('#issuecomment-1') ? served.indexEntry(c) : c))
        out = { issue: { number: served.commentsIssue || (issue ? issue.number : 0), comments: indexed }, error: served.commentsError || '' }
      } else if (/^handover-read:\d+(-retry\d+)?$/.test(label)) {
        // The earlier hand-overs' reader (#969): the comments its prompt's jq names, verbatim.
        // served.handoverMangle: a reader that drops each body's last character, as a changed read would;
        // 'newline': one that drops one trailing newline and nothing else (#1084); 'reread-newline': one
        // whose first read rewrites a body's first character, which no restore clears, and whose re-read
        // drops one trailing newline and nothing else (#1096); 'cut-newline': one that drops a body's last
        // character before its newlines and one of those newlines, on every read (#1097).
        const issue = served.issue === undefined ? issueWith([...QUESTIONS, CONFIRM]) : served.issue
        const at = /\.comments\[([\d,]+)\]/.exec(prompt)[1].split(',').map(Number)
        const retried = /-retry\d+$/.test(label)
        const dropNewline = served.handoverMangle === 'newline' || (served.handoverMangle === 'reread-newline' && retried)
        const bend = (c) => served.handoverMangle === 'cut-newline' ? { ...c, body: c.body.replace(/[^\n](\n*)\n$/, '$1') }
          : dropNewline ? { ...c, body: c.body.replace(/\n$/, '') }
          : served.handoverMangle === 'reread-newline' ? { ...c, body: '=' + c.body.slice(1) }
            : served.handoverMangle ? { ...c, body: c.body.slice(0, -1) } : c
        const all = [...(issue ? issue.comments : []), ...(env.fuPosted || [])]
        out = itemsOf(label, at.map((i) => all[i]).map(bend))
      } else if (label.startsWith('comments-batch:')) {
        // A batch reader: the comments its prompt's jq names, verbatim. served.batchSwap: a reader
        // that returns, at each place, the comment after the one named there.
        const issue = served.issue === undefined ? issueWith([...QUESTIONS, CONFIRM]) : served.issue
        const at = /\.comments\[([\d,]+)\]/.exec(prompt)[1].split(',').map(Number)
        // served.mangle: 'first' drops the **Q<n>.** marker from every question body the batch reader
        // returns but not from a re-read (label ends -retry<n>); 'always' drops it from both. 'head' and
        // 'tail' change comment 1 on every read so that only one of the index's two fields differs: 'head'
        // rewrites its first character (same bytes, another head), 'tail' drops its last non-newline
        // character, past the head. 'newline' drops one trailing newline from every body, as the reader did on #1071 (#1084).
        // 'reread-newline' drops the marker on the first read, as 'first' does, and one trailing newline
        // on a re-read and nothing else (#1096). 'cut-newline' and 'refill' change comment 1 on every read so
        // that what the reader returned and what the restore makes of it differ (#1097): 'cut-newline' drops its
        // last character before its newlines and one of those newlines, 'refill' swaps that character for a newline.
        const retried = /-retry\d+$/.test(label)
        const marker = (c) => (served.mangle === 'always' || ((served.mangle === 'first' || served.mangle === 'reread-newline') && !retried)) ? { ...c, body: c.body.replace(/\*\*Q\d+\.\*\* /, '') } : c
        const mangled = (c) => c.url.endsWith('#issuecomment-1') && served.mangle === 'head' ? { ...c, body: '=' + c.body.slice(1) }
          : c.url.endsWith('#issuecomment-1') && served.mangle === 'tail' ? { ...c, body: c.body.replace(/(.)(\n*)$/s, '$2') }
          : c.url.endsWith('#issuecomment-1') && served.mangle === 'cut-newline' ? { ...c, body: c.body.replace(/[^\n](\n*)\n$/, '$1') }
          : c.url.endsWith('#issuecomment-1') && served.mangle === 'refill' ? { ...c, body: c.body.replace(/[^\n](\n*)$/, '$1\n') }
          : served.mangle === 'newline' || (served.mangle === 'reread-newline' && retried) ? { ...c, body: c.body.replace(/\n$/, '') } : marker(c)
        out = itemsOf(label, at.map((i) => mangled(issue.comments[served.batchSwap ? (i + 1) % issue.comments.length : i])))
      } else if (label === 'verify') {
        const v = served.verify || {}
        // The report's tickets (#971), read as the prompt says, by the real tools/retro_record.py on the
        // served issue's body, so a case that serves a body in either shape proves what Verify returns of it.
        const issue = served.issue === undefined ? issueWith([...QUESTIONS, CONFIRM]) : served.issue
        const tickets = readTickets(issue ? issue.body : '', DATE)
        const head = v.head || HEAD
        const record = served.agentRecord || readRecord(head, served.recordComments || RECORD_MERGE)
        out = {
          outcome: v.outcome || 'ok', step: v.step || 0, reason: v.reason || '',
          base: BASE, forkPoint: v.forkPoint === undefined ? BASE : v.forkPoint, head, branch: `overnight/${DATE}`,
          pr: { number: 400, url: 'https://github.com/adammedford/spa-platform/pull/400' },
          prBodyFile: `${env.repo}/${MORNING_REL}/pr-body.md`, mergeBodyFile: `${env.repo}/${MORNING_REL}/merge-body.md`,
          mergeSubject: jsonAfter(prompt, 'MERGE SUBJECT') || '',
          prReused: !!v.prReused, prBody: v.prBody || '', merges: v.merges || [],
          ci: v.ci || 'green', ciUrl: 'https://github.com/adammedford/spa-platform/actions/runs/1', failingJobs: v.failingJobs || [],
          rerunJobs: v.rerunJobs || [], unacquiredJobs: v.unacquiredJobs || [],
          pushed: true, mainMoved: false, findings: [],
          worktrees: v.worktrees || [{ path: `${WT}/ws1-infra`, branch: 'task/x', tip: sha('e'), clean: true, ancestor: true, lane: 'issue-300', partner: '' }],
          oldTip: v.oldTip || '',
          lanes: [
            { issue: 300, task: 'issue-300', outcome: 'integrated', complete: true, mergeSha: sha('1'), outstanding: '' },
            { issue: 301, task: 'issue-301', outcome: 'partial', complete: false, mergeSha: sha('2'), outstanding: 'box 3' },
            { issue: 302, task: 'issue-302', outcome: 'failed', complete: false, mergeSha: '', outstanding: '' },
          ],
          claimed: tickets.claimed, steps: tickets.steps,
          record,
          // The landing's state (#661): an open pull request by default; served.verify.landing, the
          // fields of a merged one's report over it, as the merged-PR check returns them.
          prState: 'open', landed: [], merge: { commit: '', mergedAt: '' }, verifiedHead: '', originMain: '', contained: false,
          ...(v.landing || {}),
        }
        // served.verifyDrop: fields the agent left out, as a malformed report does; the schema check is
        // told to expect each one missing, so it judges the rest.
        for (const f of served.verifyDrop || []) delete out[f]
      } else if (label === 'classify') {
        const qs = jsonAfter(prompt, 'QUESTIONS') || []
        const kinds = served.kinds || {}
        // served.classes: {q: {kind, summary, target, removeBoxes, addBlockedBy, unstated, followUp}},
        // a classifier's whole return for a question, over the empty fields every other one carries.
        const classes = served.classes || {}
        const EMPTY = { target: 0, removeBoxes: [], addBlockedBy: [], unstated: '', followUp: { title: '', touches: [], blockedBy: [], what: '' } }
        out = {
          questions: qs.map((q) => ({ q: q.q, issue: q.issue, task: q.task, answer: q.answer, kind: kinds[q.q] || 'integrator-edit', summary: `apply Q${q.q}`, ...EMPTY, ...(classes[q.q] || {}) })),
          rewrites: (served.rewrite || []).map((n) => ({ issue: n, questions: qs.filter((q) => q.issue === n).map((q) => q.q), why: 'the grill said so' })),
        }
      } else if (label.startsWith('apply:')) {
        const unit = jsonAfter(prompt, 'UNIT') || { tickets: [] }
        const qs = unit.tickets.flatMap((t) => t.questions)
        // An applier that edits a ticket's body is counted while it runs, so two that edit the same
        // body at once show as a peak above one.
        const edits = unit.edits || []
        const editing = edits.length > 0
        if (editing) { inFlight.edit = (inFlight.edit || 0) + 1; env.peaks.edit = Math.max(env.peaks.edit || 0, inFlight.edit) }
        await new Promise((r) => setTimeout(r, 5))
        if (editing) inFlight.edit--
        env.units = [...(env.units || []), unit]
        out = {
          unit: unit.key || '',
          commits: qs.filter((q) => q.kind === 'integrator-edit').map((q) => ({ sha: sha('f'), subject: q.summary, questions: [q.q] })),
          issues: [
            ...qs.filter((q) => q.kind === 'workstream-ticket').map((q, i) => ({ number: 500 + i, url: URL(500 + i), title: q.summary, questions: [q.q] })),
            ...(unit.followUps || []).map((f, i) => ({ number: 600 + i, url: URL(600 + i), title: f.title, questions: [f.q] })),
          ],
          edits: edits.map((e) => ({ issue: e.target, comment: `${URL(e.target)}#issuecomment-8`, removed: e.removeBoxes, questions: [e.q] })),
          edges: (unit.edges || []).map((e) => ({ issue: e.target, blockedBy: e.addBlockedBy, questions: [e.q] })),
          candidates: qs.filter((q) => q.kind === 'decision-to-record').map((q) => ({ url: `${URL(q.issue)}#issuecomment-7`, questions: [q.q] })),
          // served.rewriteNotMade: tickets whose rewrite the applier did not make; served.rewriteFound:
          // tickets whose rewrite an earlier pass made, which the after pass's applier finds in place
          // and reports in verified, not as a rewrite it made (#1157).
          rewrites: unit.tickets.filter((t) => t.rewrite && ![...(served.rewriteNotMade || []), ...(served.rewriteFound || [])].includes(t.issue)).map((t) => ({ issue: t.issue, comment: `${URL(t.issue)}#issuecomment-8` })),
          skipped: [], pushed: { branch: `integrator/morning-${DATE}`, tip: sha('f'), ok: true, reason: '' }, refused: '', unreachable: false,
        }
        // The after pass's applier (#635) also reports each question whose work is in place. A commit
        // answer in served.landed is found on origin/main, so it is skipped, not committed again; any
        // other commit is on the morning branch alone. served.heldBySource: commit answers whose applier
        // names their source ticket as holding them, which never settles one (Q30).
        if (opts.schema.properties && opts.schema.properties.verified) {
          const landed = served.landed || []
          const edits = (unit.edits || []).map((e) => ({ q: e.q, effect: `${URL(e.target)}#issuecomment-8`, held: 0, onMain: false }))
          const edges = (unit.edges || []).map((e) => ({ q: e.q, effect: `${URL(e.target)}`, held: 0, onMain: false }))
          out.commits = out.commits.filter((c) => !landed.includes(c.questions[0]))
          out.skipped = qs.filter((q) => q.kind === 'integrator-edit' && landed.includes(q.q)).map((q) => ({ q: q.q, why: `its commit ${sha('a')} is on origin/main` }))
          out.verified = [
            ...qs.filter((q) => q.kind === 'integrator-edit').map((q) => ({ q: q.q, effect: landed.includes(q.q) ? sha('a') : sha('f'), held: (served.heldBySource || []).includes(q.q) ? q.issue : 0, onMain: landed.includes(q.q) })),
            ...qs.filter((q) => q.kind === 'workstream-ticket').map((q, i) => ({ q: q.q, effect: URL(500 + i), held: 500 + i, onMain: false })),
            ...(unit.followUps || []).map((f, i) => ({ q: f.q, effect: URL(600 + i), held: 600 + i, onMain: false })),
            ...qs.filter((q) => q.kind === 'decision-to-record').map((q) => ({ q: q.q, effect: `${URL(q.issue)}#issuecomment-7`, held: 0, onMain: false })),
            ...edits, ...edges,
            ...unit.tickets.filter((t) => t.rewrite && (served.rewriteFound || []).includes(t.issue)).flatMap((t) => t.questions.filter((q) => q.kind === 'no-repo-change').map((q) => ({ q: q.q, effect: `${URL(t.issue)}#issuecomment-8`, held: (served.rewriteFoundUnheld || []).includes(t.issue) ? 0 : t.issue, onMain: false }))),
          ]
        }
      } else if (label === 'pr-refresh') {
        out = served.refresh || { edited: true, reason: '' }
      } else if (label === 'handover') {
        // The hand-over is posted as Adam's comment on the Overnight issue.
        env.morningPosts = (env.morningPosts || 0) + 1
        out = { url: `${URL(ISSUE)}#issuecomment-${989 + env.morningPosts}`, posted: true, reason: '' }
      } else if (label === 'followups-post') {
        // The follow-ups comment (#1082) is posted as Adam's comment on the Overnight issue, open or closed,
        // and kept in env twice: its advanced checkpoint, which the window courier serves a later pass on the
        // same checkout, as the reader would read it back (#514, #1714), and the comment, which a later
        // pass's index and reader serve after the served ones (Q10).
        // served.posterReason: a poster that failed to post, as one GitHub refused would.
        const text = (/BEGIN COMMENT\n([\s\S]*)\nEND COMMENT/.exec(prompt) || [])[1] || ''
        env.fuPosted = env.fuPosted || []
        const n = 1990 + env.fuPosted.length
        const url = `${URL(ISSUE)}#issuecomment-${n}`
        if (!served.posterReason) {
          const advanced = /^Follow-ups window: checkpoint advanced to (\S+?);/.exec(text.split('\n').filter((l) => l.startsWith('Follow-ups window: ')).pop() || '')
          if (advanced) env.checkpoint = { since: advanced[1], source: url }
          env.fuPosted.push({ author: 'adammedford', createdAt: `2026-10-31T23:${String(env.fuPosted.length).padStart(2, '0')}:00Z`, url, body: text })
        }
        out = served.posterReason ? { url: '', posted: false, reason: served.posterReason } : { url, posted: true, reason: '' }
      } else if (/^followups-window(:\d+)?$/.test(label)) {
        // The window courier (#1714): it runs tools/follow_ups_reader.py's window step and returns the record
        // it printed. Served from the fixture the reader's companion holds to the reader's keys, its subject
        // the launch's, with the listing, a discovery start by a clock that moves on each run on one checkout,
        // the checkpoint a pass on this checkout advanced to, and served.window's fields over it. The window
        // rules are the reader's and its companion's; none is played here. served.courier bends read k's
        // return by its k-th knob, as a courier session can.
        env.clock = (env.clock || 0) + 1
        const k = Number((/:(\d+)$/.exec(label) || [0, 1])[1])
        const knob = (served.courier || [])[k - 1] || ''
        if (knob === 'throw') throw new Error('the courier session ended before it returned')
        if (knob === 'nothing') return null
        const rec = {
          ...FU_FIXTURE[served.windowFixture || 'backfill'],
          date: scriptArgs.date || '', issue: scriptArgs.issue || 0,
          listing: served.listing || LISTING_ONE,
          startedAt: served.startedAt || `2026-10-31T${String(env.clock).padStart(2, '0')}:00:00Z`,
          log: path.join(env.repo, MORNING_REL, 'followups-window.txt'),
          ...(served.window || {}),
          ...(env.checkpoint || {}),
        }
        rec.listingCount = rec.listing.length
        rec.unreadCount = rec.unread.length
        // The record the window step writes to its run log, which the discovery step reads (#1716).
        fs.mkdirSync(path.dirname(rec.log), { recursive: true })
        fs.writeFileSync(rec.log, JSON.stringify(rec) + '\n')
        const exit = rec.lookupError || rec.refused || rec.failed || rec.unread.length ? 1 : 0
        out = knob === 'error' ? { record: {}, exit: 1, error: 'the Bash tool could not run the command' }
          : knob === 'empty' ? { record: {}, exit: 0, error: '' }
            : knob === 'other' ? { record: { ...rec, step: 'discovery' }, exit, error: '' }
              : knob === 'subject' ? { record: { ...rec, date: '2026-10-22' }, exit, error: '' }
                : knob === 'short' ? { record: { ...rec, listing: rec.listing.slice(0, -1) }, exit, error: '' }
                  : knob === 'shortUnread' ? { record: { ...rec, unread: rec.unread.slice(0, -1) }, exit, error: '' }
                  : { record: rec, exit, error: '' }
      } else if (/^followups-discovery:\d+(:\d+)?$/.test(label)) {
        // The discovery courier (#1716): the real reader's record, bent by served.discovery[page][read].
        const [, page, ask] = /^followups-discovery:(\d+)(?::(\d+))?$/.exec(label)
        const knob = ((served.discovery || {})[page] || [])[Number(ask || 1) - 1] || ''
        if (knob === 'throw') throw new Error('the courier session ended before it returned')
        if (knob === 'nothing') return null
        // served.discoveryFixture: the fixture's discovery record, the one tools/follow_ups_reader_tests.py
        // holds to the keys the reader prints, served in place of the reader's.
        const { record: rec, exit } = served.discoveryFixture ? { record: { ...FU_FIXTURE.discovery, page: Number(page) }, exit: 0 } : discoverOn(env, served, prompt)
        if (page === '1' && !knob) env.discovered = rec
        const bent = knob === 'other' ? { ...rec, step: 'window' }
          : knob === 'running' ? { ...rec, status: 'running' }
            : knob === 'echo' ? { ...rec, window: { ...rec.window, since: '2026-10-01T00:00:00Z' } }
              : knob === 'shortUnread' ? { ...rec, unreadCount: rec.unreadCount + 1 }
                : knob === 'overlap' ? { ...rec, fetch: { ...rec.fetch, first: rec.fetch.first - 1 } }
                  : knob === 'short' ? { ...rec, fetch: { ...rec.fetch, entries: rec.fetch.entries.slice(0, -1) } }
                    : knob === 'ownership' ? { ...rec, ownershipBytes: rec.ownershipBytes + 1 }
                      : knob === 'noFetch' ? Object.fromEntries(Object.entries(rec).filter(([k]) => k !== 'fetch')) : rec
        out = knob === 'error' ? { record: {}, exit: 1, error: 'the Bash tool could not run the command' }
          : knob === 'overflow' ? { record: {}, exit: 0, error: TOO_LARGE }
            : knob === 'empty' ? { record: {}, exit: 0, error: '' } : { record: bent, exit, error: '' }
      } else if (label.startsWith('followups-batch:')) {
        // A record reader (#1717, a reader of the verified read): each record its prompt names, verbatim, as an
        // item keyed by its URL, bent by served.readFault[label], and the issues already filed from its pull
        // requests, as gh serves each listing the prompt gives (#1155): the "Raised by #<n> in:body" search,
        // played loosely as any "#<n>" in a body, over those the fixture serves, then those an earlier run's
        // filer filed, cut by the real jq running the --jq that listing carries. A listing
        // the prompt gives no --jq comes back uncut, as gh would serve it.
        const f = served.followUps || { prs: [], filed: [] }
        const recs = jsonAfter(prompt, 'RECORDS') || []
        const pool = [...(f.filed || []), ...(env.filed || [])]
        const listed = []
        for (const n of [...new Set(recs.map((r) => r.pr))]) {
          const searched = pool.filter((i) => new RegExp(`#${n}(?!\\d)`).test(i.body || ''))
          const cut = new RegExp(`--search "Raised by #${n} in:body" --json number,title,body,url --jq '([^']+)'`).exec(prompt)
          if (!cut) { listed.push(...searched); continue }
          const jr = spawnSync('jq', ['-c', cut[1]], { input: JSON.stringify(searched), encoding: 'utf8' })
          if (jr.error || jr.status !== 0) throw new Error(`#1155: jq could not run the record reader's filter for #${n}: ${jr.error ? jr.error.message : jr.stderr}`)
          listed.push(...JSON.parse(jr.stdout))
        }
        const entries = servedPrs(f).flatMap((p) => [...(p.comments || []).map((c) => ({ e: c, at: c.created_at, state: '' })), ...(p.reviews || []).map((r) => ({ e: r, at: r.submitted_at, state: r.state }))])
        // served.followUps.stripRecord: [n], the pull requests whose record comes back with its record line
        // rewritten to no record, at the same byte count, which only the record grammar catches.
        const stripped = (x) => recs.some((r) => r.url === x.e.html_url && (f.stripRecord || []).includes(r.pr))
        const items = recs.map((r) => entries.find((x) => x.e.html_url === r.url)).filter(Boolean)
          .map((x) => ({ key: x.e.html_url, text: stripped(x) ? x.e.body.replace(LOOSE, (m) => m.replace('Reviewed', 'Reviewer')) : x.e.body, at: x.at, association: x.e.author_association, state: x.state }))
        // served.followUps.swapFiled: the text of an already-filed issue the reader substitutes for GitHub's (#1704).
        out = { filed: listed.filter((i, k) => listed.findIndex((x) => x.number === i.number) === k).map((i) => ({ ...i, ...((f.swapFiled || {})[i.number] || {}) })), ...bentItems(label, items) }
      } else if (label.startsWith('followups-filed:')) {
        // The filed-issue reader (#1704): each issue its command names, as GitHub holds it whatever a record
        // reader returned, cut by the real jq running the command's own --jq.
        if (served.filedReader === 'nothing') return null
        if (served.filedReader === 'throw') throw new Error('the reader session ended before it returned')
        const cmd = /for n in ([\d ]+); do gh issue view \$n --json number,title,body,url --jq '([^']+)'; done/.exec(prompt)
        if (!cmd) throw new Error('#1704: the filed-issue reader is given no command that reads each issue by its number')
        const pool = [...((served.followUps || {}).filed || []), ...(env.filed || [])]
        const issues = cmd[1].split(' ').map((n) => pool.find((i) => i.number === Number(n))).filter(Boolean).map((i) => {
          const jr = spawnSync('jq', ['-c', cmd[2]], { input: JSON.stringify(i), encoding: 'utf8' })
          if (jr.error || jr.status !== 0) throw new Error(`#1704: jq could not cut #${i.number}: ${jr.error ? jr.error.message : jr.stderr}`)
          return JSON.parse(jr.stdout)
        })
        out = served.filedReader === 'error' ? { issues: [], error: 'HTTP 502 from gh' }
          : { issues: served.filedReader === 'stranger' ? issues.map((i) => ({ ...i, number: i.number + 5000 })) : issues, error: '' }
      } else if (label === 'followups-file') {
        // The filer checks each follow-up's body with the real tools/ticket_shape.py under the label it
        // is given (#479), files each that passes, as gh issue create would, and remembers it in env, so
        // a rerun on the same checkout reads it back as filed; one that fails is refused, never filed.
        // served.filerDrops: the titles the filer returns neither filed nor skipped, as a filer that
        // lost one would. served.filerUnreachable: a filer that could not reach GitHub and filed nothing.
        // served.filerFixed: the titles the filer's re-read finds already fixed by the pull request's
        // description or an origin's later Answer (#1111), returned in fixed and filed by nobody.
        const items = served.filerUnreachable ? [] : (jsonAfter(prompt, 'FOLLOW-UPS') || []).filter((it) => !(served.filerDrops || []).includes(it.title))
        env.filed = env.filed || []
        env.shaped = []
        const filed = []
        const refused = []
        const fixed = []
        for (const it of items) {
          if ((served.filerFixed || []).includes(it.title)) { fixed.push({ pr: it.pr, title: it.title, why: `#${it.pr}'s description: "fixed in this pull request"` }); continue }
          const shape = shapeOf(it.body, it.label)
          env.shaped.push({ title: it.title, label: it.label, ...shape })
          if (shape.status !== 0 || !shape.last.startsWith('ticket-shape: pass:')) { refused.push({ pr: it.pr, title: it.title, why: [...shape.failures, shape.last].join('; ') }); continue }
          const number = 900 + env.filed.length
          const issue = { number, title: it.title, body: it.body, url: URL(number), labels: [it.label] }
          env.filed.push(issue)
          filed.push({ pr: it.pr, title: it.title, number, url: issue.url })
        }
        out = served.filerUnreachable ? { filed: [], skipped: [], fixed: [], refused: [], unreachable: true, reason: 'GitHub could not be reached' } : { filed, skipped: [], fixed, refused, unreachable: false, reason: '' }
      } else if (label === 'draft-read') {
        // The draft check's one agent (#302) reads the issue and the draft file and returns them verbatim.
        const issue = served.issue === undefined ? issueWith([...QUESTIONS, CONFIRM]) : served.issue
        out = {
          listing: served.listing || LISTING_ONE,
          issue: issue ? { number: issue.number, title: issue.title, url: issue.url, state: issue.state, comments: issue.comments } : { number: 0, title: '', url: '', state: '', comments: [] },
          draft: served.draft === undefined ? '' : served.draft, error: served.draftError || '',
        }
      } else if (label === 'after') {
        // The after pass's first agent (#635): the lookup, the landing and the cleanup. By default the
        // landing pull request merged at HEAD, the morning's verify.json named HEAD, a fresh origin/main
        // contains it, the record is read through the real reader, CI is green, and the classify phase
        // file is served as it lies on disk. served.after: fields of its return over that default.
        const a = served.after || {}
        const contained = a.contained !== false
        out = {
          listing: served.listing || LISTING_ONE,
          issue: { number: ISSUE, title: `Overnight ${DATE}`, url: URL(ISSUE) },
          pr: { number: 400, state: 'MERGED', headRefOid: HEAD, mergeCommit: sha('9') },
          tip: HEAD, verifiedHead: HEAD, originMain: sha('9'), contained,
          record: readRecord(HEAD, served.recordComments || RECORD_MERGE), ci: 'green', ciUrl: 'https://github.com/adammedford/spa-platform/actions/runs/2',
          closed: contained ? [300] : [], unassigned: contained ? [301] : [], removed: contained ? [`${WT}/ws1-infra`, `${WT}/overnight`] : [],
          kept: [], pruned: contained, reason: contained ? '' : `origin/main does not contain ${HEAD}`,
          // The scratch sweep (#943) ran after the prune, or did not run when the landing stopped the agent.
          sweep: contained ? { exit: 0, lastLine: SWEPT } : { exit: -1, lastLine: '' },
          // Every phase file on disk, the applier ones under apply/ and after/ too, so the script's own
          // refusal to reuse an applier's result is what 10f judges, not the fixture hiding the file.
          phaseFiles: phaseFilesOn(path.join(env.repo, MORNING_REL)),
          ...a,
        }
      } else if (label === 'after-handover') {
        // Posts the After comment and closes the issue only when its prompt says CLOSE: true.
        // served.afterHanded: fields of its return, as a hand-over agent that closed anyway would.
        out = { url: `${URL(ISSUE)}#issuecomment-98`, posted: jsonAfter(prompt, 'POST') !== false, closed: jsonAfter(prompt, 'CLOSE') === true, reason: '', ...(served.afterHanded || {}) }
      } else {
        // Recorded before it is thrown: a verified read catches a reader's throw as a fault to read again.
        env.schemaFailures.push(`unexpected agent label ${label}`)
        throw new Error(`unexpected agent label ${label}`)
      }
      // The harness's return limit (#1649): a courier whose return is over RETURN_BYTES returns as the two
      // readers on 2026-12-10 did, an error and no record. That return is still what the schema asks for.
      const overflowed = OVERFLOWING(label) && Buffer.byteLength(JSON.stringify(out)) > RETURN_BYTES
      if (overflowed) {
        env.overflowed = [...(env.overflowed || []), label]
        out = { record: {}, exit: 0, error: TOO_LARGE }
      }
      const dropped = label === 'verify' ? (served.verifyDrop || []).map((f) => `$.${f}: missing`) : []
      // served.indexEntry bends the index past its schema on purpose; the script's own guard is what answers it (#1098).
      const bad = validate(opts.schema, out).filter((b) => !dropped.includes(b) && !(label === 'comments' && served.indexEntry && /\.(tail|bytes): /.test(b)))
      if (bad.length) env.schemaFailures.push(`${label}: ${bad.slice(0, 3).join('; ')}`)
      for (const x of prompt.matchAll(/^OUTPUT FILE: (\S+)$/gm)) {
        fs.mkdirSync(path.dirname(x[1]), { recursive: true })
        fs.writeFileSync(x[1], `${label}\n`)
      }
      for (const x of prompt.matchAll(/^PHASE FILE: (\S+) INPUTS: (\S+)$/gm)) {
        fs.mkdirSync(path.dirname(x[1]), { recursive: true })
        fs.writeFileSync(x[1], JSON.stringify({ inputs: x[2], result: out }))
      }
      return out
    } finally { inFlight[cls]--; inFlight.all-- }
  }
  return calls
}

const allPrompts = []
const driftAll = []
// The window the discovery reader read (#1716), as its record echoes it: the checkpoint, "none" for a
// backfill, and "" when no discovery record came back whole.
const windowSince = (r) => (r.discovered ? r.discovered.window.since || 'none' : '')
async function execute(env, scriptArgs, served = {}, source = null) {
  env.discovered = null
  const calls = stub(env, scriptArgs, served)
  const src = (source === null ? fs.readFileSync(scriptPath, 'utf8') : source).replace(/^export const meta/m, 'const meta')
  const result = await new Function('return (async () => {' + src + '\n})()')()
  for (const c of calls) allPrompts.push(c)
  for (const f of env.schemaFailures.splice(0)) driftAll.push(f)
  for (const t of env.thrown.splice(0)) driftAll.push(`a thunk threw: ${t}`)
  return { result, calls, discovered: env.discovered, labels: calls.map((c) => c.label), prompt: (l) => (calls.find((c) => c.label === l) || {}).prompt || '' }
}
const loadMeta = () => {
  const src = fs.readFileSync(scriptPath, 'utf8')
  const m = /^export const meta = ([\s\S]*?\n})\n/m.exec(src)
  return m ? new Function(`return (${m[1]})`)() : null
}

// The script's badArguments, cut out of its source (test 26 holds the doc's launch lines to it).
const checkerOfSrc = (src) => {
  const m = /^const KNOWN_ARGS = [\s\S]*?\n {2}return bad\n}\n/m.exec(src)
  return m ? new Function(`${m[0]}\nreturn badArguments`)() : null
}
const failures = []
const fail = (msg) => failures.push(msg)
let checks = 0
const APPLIERS = (labels) => labels.filter((l) => l.startsWith('apply:'))

// #968: a unified diff applied by its line numbers alone, every context and removed line matched
// where its hunk header says it lies, and every count checked; null when any of that fails, so a
// diff whose header points one line off, or which drops a line, applies to nothing.
const applyDiff = (before, diff) => {
  const src = before.replace(/\n$/, '').split('\n')
  const lines = diff.replace(/\n$/, '').split('\n')
  if (lines[0] !== '--- before' || lines[1] !== '+++ after') return null
  const out = []
  let at = 0
  for (let k = 2; k < lines.length;) {
    const h = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(lines[k++])
    if (!h) return null
    const [os, oc, ns, nc] = h.slice(1).map(Number)
    const start = oc ? os - 1 : os
    if (start < at) return null
    out.push(...src.slice(at, start))
    at = start
    const first = out.length
    let seenOld = 0
    let seenNew = 0
    while (k < lines.length && !lines[k].startsWith('@@')) {
      const l = lines[k++]
      if (!l || !' -+'.includes(l[0])) return null
      if (l[0] !== '+') { if (src[at] !== l.slice(1)) return null; at++; seenOld++ }
      if (l[0] !== '-') { out.push(l.slice(1)); seenNew++ }
    }
    if (seenOld !== oc || seenNew !== nc || (nc ? ns - 1 : ns) !== first) return null
  }
  return [...out, ...src.slice(at)].join('\n') + '\n'
}

// #968, #2110: how an applier rewrites a body, read from its prompt. The prompt gives the note's two lines
// and the two commands of tools/body_rewrite.py, and asks for no "## Body before" comment. Both commands
// are run as the prompt words them, on a fixture rewrite and a double for gh: one line of one paragraph
// reworded, two boxes of the acceptance list removed, a paragraph added at the end. The comment the
// script posts names those paragraphs whole, old and new, and no line of the four it leaves alone, and
// applying its diff to the old body gives the new one.
const REWRITE_GH = `#!/usr/bin/env python3
import json, pathlib, sys
state = pathlib.Path(sys.argv[0]).parent / "state.json"
s, a = json.loads(state.read_text()), sys.argv[1:]
if a[:3] == ["issue", "view", "62"]:
    print(json.dumps({"number": 62, "body": s["body"], "labels": [], "subIssuesSummary": {"total": 0}, "blockedBy": {"nodes": []}}))
elif a[:3] == ["api", "--paginate", "--slurp"]:
    print(json.dumps([[{"body": b, "html_url": "https://github.com/x/y/issues/62#issuecomment-%d" % k} for k, b in enumerate(s["comments"])]]))
elif a == ["issue", "edit", "62", "--body-file", "-"]:
    s["body"] = sys.stdin.read()
elif a == ["issue", "comment", "62", "--body-file", "-"]:
    s["comments"].append(sys.stdin.read())
else:
    sys.exit("gh double: unexpected call")
state.write_text(json.dumps(s))
`
const rewriteRecordChecks = (ep) => {
  for (const [name, re] of [['rewrite', /^Rewrites \(.*$/m], ['ticket edit', /^Ticket edits: .*$/m]]) {
    const rule = (re.exec(ep) || [''])[0]
    if (!rule) fail(`#968: no ${name} rule in the applier's prompt`)
    else if (!rule.includes('REWRITE RECORD') || /Body before/.test(rule) || /preserve the current body/.test(rule)) fail(`#968: the ${name} rule does not post the rewrite record, or still preserves the old body in a comment: ${rule.slice(0, 200)}`)
  }
  if (ep.includes(`## Body before ${DATE}`) || /preserve the current body verbatim/.test(ep)) fail(`#968: an applier is still asked for a "## Body before ${DATE}" comment`)
  const record = (/^REWRITE RECORD: .*$/m.exec(ep) || [''])[0]
  const shape = /Write the note to <dir>\.note\.md, its lines in order: "(## Body rewritten [^"]*)"; "(Applied: Q<n> of #\d+\.)" naming every question number applied/.exec(record)
  if (!shape) { fail(`#968: the rewrite record does not give the note's lines in order: ${record.slice(0, 300)}`); return }
  if (!record.includes('no copy of the old body')) fail(`#968: the rewrite record no longer says the note carries no copy of the old body: ${record.slice(0, 300)}`)
  const [, heading, appliedLine] = shape
  if (heading !== `## Body rewritten ${DATE}`) fail(`#968: the rewrite comment is headed ${JSON.stringify(heading)}, expected "## Body rewritten ${DATE}"`)
  if (appliedLine !== `Applied: Q<n> of #${ISSUE}.`) fail(`#968: the rewrite comment's question line is ${JSON.stringify(appliedLine)}`)
  if (/difflib|body-diff\.py|SequenceMatcher/.test(ep)) fail('#2110: the applier still carries a diff program')
  const steps = [...record.matchAll(/`cd \S+ && python3 -I (tools\/body_rewrite\.py [^`]+)`/g)].map((m) => m[1])
  if (steps.length !== 2 || !steps[1].includes('--post')) { fail(`#2110: the rewrite record does not give the script's two commands: ${JSON.stringify(steps)}`); return }
  // The order (#2110): a saved rewrite is finished before the skip rules, and the edges come before a rewrite.
  const order = [['the saved rewrites', /^Before anything else, finish what an earlier pass saved[^\n]*`find \S+\/rewrites -mindepth 1 -maxdepth 1 -type d`[^\n]*\"62-\"[^\n]*step 4 below, before the skip rules/m], ['the skip rules', /^Skip what an earlier morning already did/m], ['the edges', /^Ticket edges: [^\n]*before any rewrite or ticket edit/m], ['the rewrites', /^Rewrites \(/m], ['the ticket edits', /^Ticket edits: /m]]
  const at = order.map(([, re]) => ep.search(re))
  order.forEach(([what], k) => { if (at[k] < 0 || (k && at[k] < at[k - 1])) fail(`#2110: the applier's prompt does not give ${what} in its place: ${at.join(', ')}`) })
  if (!/^Before anything else[^\n]*Until that exits 0[^\n]*take no box already gone, and no body that already reads as rewritten, as done, in skipped or in verified\.$/m.test(ep)) fail('#2110: a box already gone can be taken as done while the saved comment is missing')
  if (!/^Either script step[^\n]*Exit 3 is a failed gh: stop writing, and set unreachable true\. Any other exit is a stop: list [^\n]* in skipped with that line/m.test(ep)) fail('#2110: the script\'s exit statuses are not mapped to unreachable and skipped')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'morning-968-'))
  try {
    const before = [
      '## What to build', '', 'The morning posts one comment per', 'rewrite, headed with its date.', '',
      'Nothing in this paragraph moves.', 'Nor in this line of it.', '',
      '## Acceptance criteria', '- [ ] first box stays', '- [ ] second box goes', '- [ ] third box goes', '',
      'A closing paragraph left alone.', '',
    ].join('\n')
    const after = [
      '## What to build', '', 'The morning posts one comment per', 'rewrite, headed with the night it applies.', '',
      'Nothing in this paragraph moves.', 'Nor in this line of it.', '',
      '## Acceptance criteria', '- [ ] first box stays', '',
      'A closing paragraph left alone.', '', 'A paragraph the rewrite adds.', '',
    ].join('\n')
    const out = path.join(dir, '62-Q2')
    const state = path.join(dir, 'state.json')
    fs.writeFileSync(path.join(dir, 'gh'), REWRITE_GH, { mode: 0o755 })
    fs.writeFileSync(state, JSON.stringify({ body: before, comments: [] }))
    fs.writeFileSync(`${out}.body.md`, after)
    fs.writeFileSync(`${out}.note.md`, `${heading}\n${appliedLine.replace('Q<n>', 'Q2')}\n`)
    for (const step of steps) {
      const r = spawnSync('python3', ['-I', ...step.replaceAll('<dir>', out).replaceAll('<n>', '62').split(' ')], { cwd: top, encoding: 'utf8', env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}` } })
      if (r.status !== 0) { fail(`#2110: ${step} exits ${r.status} on the fixture rewrite: ${r.stdout}${r.stderr}`); return }
    }
    const made = JSON.parse(fs.readFileSync(state, 'utf8'))
    if (made.body !== after || made.comments.length !== 1) { fail(`#2110: the two commands left ${made.comments.length} comments and the body ${JSON.stringify(made.body)}`); return }
    const comment = made.comments[0]
    const diff = (/^~~~diff\n([\s\S]*?\n)~~~$/m.exec(comment) || [])[1] || ''
    const body = diff.split('\n').filter((l) => /^[ +-]/.test(l) && !/^(---|\+\+\+) (before|after)$/.test(l))
    const named = new Set(body.map((l) => l.slice(1)))
    const changed = ['The morning posts one comment per', 'rewrite, headed with its date.', 'rewrite, headed with the night it applies.', '## Acceptance criteria', '- [ ] first box stays', '- [ ] second box goes', '- [ ] third box goes', 'A paragraph the rewrite adds.']
    const left = ['## What to build', 'Nothing in this paragraph moves.', 'Nor in this line of it.', 'A closing paragraph left alone.']
    for (const l of changed) if (!named.has(l)) fail(`#968: the fixture rewrite's diff leaves out ${JSON.stringify(l)}, a line of a changed paragraph:\n${diff}`)
    for (const l of left) if (named.has(l)) fail(`#968: the fixture rewrite's diff names ${JSON.stringify(l)}, a line of a paragraph left alone:\n${diff}`)
    for (const [l, tag] of [['rewrite, headed with its date.', '-'], ['rewrite, headed with the night it applies.', '+'], ['- [ ] second box goes', '-'], ['A paragraph the rewrite adds.', '+']]) if (!body.includes(tag + l)) fail(`#968: the fixture rewrite's diff does not mark ${JSON.stringify(l)} with ${tag}:\n${diff}`)
    if (applyDiff(before, diff) !== after) fail(`#968: the fixture rewrite's diff, applied to the old body by its line numbers, does not give the new body:\n${diff}`)
    if (!comment.startsWith(`## Body rewritten ${DATE}\nApplied: Q2 of #${ISSUE}.\n`) || comment.includes('Nothing in this paragraph moves.')) fail(`#968: the fixture rewrite's comment is not the record asked for:\n${comment}`)
    if (!/\bedit history\b/.test(comment) || !/\bverbatim\b/.test(comment)) fail(`#968: the rewrite comment does not name the edit history as the verbatim record:\n${comment}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

try {
  // 1. meta names morning and its phases in order; a bad launch stops before any agent.
  checks++
  const meta = loadMeta()
  if (!meta || meta.name !== 'morning') fail(`meta.name is ${meta && meta.name}, expected morning`)
  const titles = ((meta && meta.phases) || []).map((p) => p.title)
  // #1082: the morning pass's phases first, Replay, Verify and Hand-over, and no Apply or Follow-ups
  // between them; the other passes' phases after.
  if (titles.slice(0, 3).join() !== 'Replay,Verify,Hand-over') fail(`meta phases ${titles.join(', ')}; expected Replay, Verify, Hand-over first`)
  for (const t of ['After', 'Apply', 'Follow-ups']) if (titles.indexOf(t) < 3) fail(`meta declares no ${t} phase after the morning pass's three: ${titles.join(', ')}`)
  // #1082: meta.description names what each pass runs.
  for (const [what, re] of [['the morning pass', /morning pass replays/], ['the after pass applying', /after pass[^;]*applies the confirmed answers/], ['the follow-ups pass', /follow-ups pass files/]]) if (!re.test((meta && meta.description) || '')) fail(`#1082: meta.description does not say what ${what} runs: ${meta && meta.description}`)
  // ...and meta.phases name the pass each phase is in, and the header comment says what each pass runs.
  {
    const detail = (t) => (((meta && meta.phases) || []).find((p) => p.title === t) || {}).detail || ''
    for (const [t, re] of [['Replay', /^the morning pass:/], ['Verify', /^the morning pass:/], ['Hand-over', /^the morning pass:[^]*applies nothing and files no follow-up/], ['Apply', /^the after pass:/], ['Follow-ups', /^followups: true only/], ['After', /^after: true only/]]) if (!re.test(detail(t))) fail(`#1082: meta.phases' ${t} does not name its pass: ${detail(t)}`)
    const header = (/^\/\/ Four passes \(#1082\)\.[\s\S]*?(?=\n\/\/\n)/m.exec(fs.readFileSync(scriptPath, 'utf8')) || [''])[0].replace(/\n\/\/ /g, ' ')
    for (const said of ['The morning pass is Replay, Verify', 'It applies no answer and files no follow-up', 'The after pass applies the confirmed answers', 'The follow-ups pass files']) if (!header.includes(said)) fail(`#1082: the header comment does not say "${said}":\n${header}`)
  }
  for (const [label, a] of [
    ['neither date nor issue', {}],
    ['an unknown argument', { date: DATE, dryRun: true }],
    ['after as a string', { date: DATE, after: 'true' }],
    ['maxParallel zero', { date: DATE, maxParallel: 0 }],
    ['no wt', { date: DATE, wt: undefined }],
    // #1082 Q15: followups is a boolean and runs alone.
    ['followups as a string', { date: DATE, followups: 'true' }],
    ['followups beside after: true', { date: DATE, followups: true, after: true }],
    ['followups beside confirmFile', { date: DATE, followups: true, confirmFile: '/tmp/confirm.md' }],
  ]) {
    const env = newRepo()
    const { result, calls } = await execute(env, a)
    if (!result || !result.halted || calls.length) fail(`${label}: ${calls.length} agent(s) ran; returned ${JSON.stringify(result)}`)
  }
  // ...and exactly date/issue, repo, wt, after and maxParallel are accepted.
  {
    const env = newRepo()
    const { result } = await execute(env, { date: DATE, after: false, maxParallel: 3 })
    if (result.halted && /bad launch/.test(result.halted)) fail(`the five arguments were refused: ${result.halted}`)
  }
  // #1082 Q15: followups: true takes no wt, and accepts and ignores after: false and wt beside it, a wt
  // that is no path included; followups: false runs the morning pass.
  for (const [label, a, mode] of [
    ['followups with no wt', { date: DATE, followups: true, wt: undefined }, 'followups'],
    ['followups beside after: false and wt', { date: DATE, followups: true, after: false }, 'followups'],
    ['followups beside a wt that is no path', { date: DATE, followups: true, wt: 'nowhere' }, 'followups'],
    ['followups: false', { date: DATE, followups: false }, 'morning'],
  ]) {
    const r = await execute(newRepo(), a)
    if (r.result.halted || r.result.mode !== mode) fail(`#1082 Q15, ${label}: ran ${r.result.mode}, halted ${JSON.stringify(r.result.halted)}; expected the ${mode} pass`)
    if (mode === 'followups' && r.calls.some((c) => /\/tmp\/morning-tests-wt|nowhere/.test(c.prompt))) fail(`#1082 Q15, ${label}: a follow-ups prompt names the worktree root it was told to ignore`)
  }

  // 2. Issue lookup: zero or two open Overnight <date> issues refuse before anything but the first
  //    agent; exactly one proceeds; an issue number reads its date off the title.
  checks++
  for (const [label, listing] of [
    ['zero', [{ number: 78, title: 'morning: land an overnight run', state: 'OPEN' }, { number: 185, title: 'Overnight 2026-10-20', state: 'OPEN' }]],
    ['two', [{ number: ISSUE, title: `Overnight ${DATE}`, state: 'OPEN' }, { number: 227, title: `Overnight ${DATE}`, state: 'OPEN' }]],
  ]) {
    const env = newRepo()
    const { result, labels } = await execute(env, { date: DATE }, { listing, issue: null })
    if (!result.halted || !/Overnight 2026-10-21/.test(result.halted)) fail(`${label} issues: returned ${JSON.stringify(result.halted)}, expected a refusal naming the title`)
    if (labels.join() !== 'replay') fail(`${label} issues: dispatched ${labels.join(', ')}, expected the lookup alone`)
  }
  {
    const env = newRepo()
    const { result, labels, prompt } = await execute(env, { date: DATE })
    if (result.halted) fail(`one issue: halted ${result.halted}`)
    if (result.issue !== ISSUE) fail(`one issue: issue ${result.issue}, expected ${ISSUE}`)
    if (!labels.includes('verify') || !labels.includes('handover')) fail(`one issue: dispatched ${labels.join(', ')}`)
    // The lookup stops the agent before a write: the prompt orders the refusal ahead of the replay.
    const p = prompt('replay')
    const stopAt = p.search(/Unless exactly one issue[^\n]*stop here/)
    if (!(stopAt > 0 && stopAt < p.search(/pending-\S*\.jsonl/))) fail('the Replay prompt does not stop on the lookup before it reads the pending-writes file')
  }
  {
    const env = newRepo()
    const { result } = await execute(env, { issue: ISSUE }, { listing: [{ number: ISSUE, title: `Overnight ${DATE}`, state: 'OPEN' }] })
    if (result.date !== DATE || result.issue !== ISSUE) fail(`issue alone: date ${result.date}, issue ${result.issue}`)
    const bad = await execute(newRepo(), { issue: 98 }, { listing: [{ number: 98, title: 'Not a run', state: 'OPEN' }] })
    if (!bad.result.halted) fail('an issue whose title is not Overnight <date> was accepted')
  }

  // 3. Hand-over always runs, last, once, after every way Verify can end, and the refusal reason
  //    reaches its text. The morning pass makes no agent in the Apply or Follow-ups phase (#1082 Q4):
  //    not on a Verify stop, not on a Verify that clears, and not on a Verify that finds the run already
  //    merged into the trunk, whose hand-over names the after pass's launch. Every hand-over says Apply
  //    runs in the after pass and Follow-ups in the follow-ups pass, and its launch lines pass badArguments.
  checks++
  const HOLD = [prComment(12, `Findings: the merge body overstates a count.\n\nReviewed ${HEAD} against ${BASE}: hold`, '2026-10-21T07:00:00Z')]
  const LANDED3 = { number: 400, url: 'https://github.com/adammedford/spa-platform/pull/400', headRefOid: HEAD, mergeCommit: sha('9'), mergedAt: '2026-10-21T10:00:00Z' }
  const ending = [
    ['a Verify stop', { verify: { outcome: 'stop', step: 3, reason: 'the worktree ws1-infra is dirty: stray.txt' } }, /step 3: the worktree ws1-infra is dirty: stray\.txt/],
    ['red CI', { verify: { ci: 'red', failingJobs: ['.NET build and test'] } }, /CI is red on c{40}: \.NET build and test/],
    ['pending CI', { verify: { ci: 'pending' } }, /CI is pending on c{40}/],
    ['no record', { recordComments: [] }, /no review record names c{40}/],
    ['a hold', { recordComments: HOLD }, /says hold: https:\S+issuecomment-12/],
    ['a clean pass', {}, null],
    ['the run already merged into the trunk', { verify: { outcome: 'merged', worktrees: [], landing: { prState: 'merged', landed: [LANDED3], merge: { commit: sha('9'), mergedAt: LANDED3.mergedAt }, verifiedHead: HEAD, originMain: sha('9'), contained: true } } }, null],
  ]
  const OTHER_PASSES = (l) => l === 'classify' || l.startsWith('apply:') || l.startsWith('comments-batch:') || l.startsWith('followups')
  const badArgs = checkerOfSrc(fs.readFileSync(scriptPath, 'utf8'))
  for (const [label, served, reason] of ending) {
    const env = newRepo()
    const { result, labels, prompt } = await execute(env, { date: DATE }, served)
    if (labels.filter((l) => l === 'handover').length !== 1 || labels[labels.length - 1] !== 'handover') fail(`${label}: the hand-over did not run last and once: ${labels.join(', ')}`)
    const text = (/BEGIN HAND-OVER\n([\s\S]*)\nEND HAND-OVER/.exec(prompt('handover')) || [])[1] || ''
    if (!text.startsWith(`## Morning ${DATE}`)) fail(`${label}: the hand-over text does not open with its heading`)
    if (text !== result.handover.text) fail(`${label}: the posted hand-over is not the text the run returns`)
    if (labels.some(OTHER_PASSES)) fail(`#1082 Q4, ${label}: the morning pass ran an agent of the Apply or Follow-ups phase: ${labels.join(', ')}`)
    if (labels.join() !== 'replay,verify,comments,handover') fail(`#1082 Q5, ${label}: the morning pass dispatched ${labels.join(', ')}, expected Replay, Verify, the one comments index and the hand-over`)
    if (!/Apply runs in the after pass, and Follow-ups in the follow-ups pass\./.test(text.split('\n')[2] || '')) fail(`#1082 Q6, ${label}: the hand-over's opening does not say where Apply and Follow-ups run: ${text.split('\n')[2]}`)
    for (const gone of ['Applied', 'Morning branch', 'Would do, once confirmed', 'Open questions', 'Answered no, untouched', 'Follow-ups filed', 'Follow-ups window', 'Open Apply tickets']) if (new RegExp(`^### ${gone}`, 'm').test(text)) fail(`#1082 Q6, ${label}: the morning hand-over still carries "### ${gone}"`)
    // The launch lines it names (Q4, Q11): the follow-ups pass's always, the after pass's always, each
    // args object one badArguments accepts.
    const launches = [...text.matchAll(/scriptPath (\S+)\/\.claude\/workflows\/morning\.js and args (\{[^\n}]*\})/g)].map((m) => JSON.parse(m[2]))
    if (!launches.some((a) => a.followups === true && a.wt === undefined) || !launches.some((a) => a.after === true)) fail(`#1082 Q4, Q11, ${label}: the hand-over does not name the after pass's and the follow-ups pass's launches: ${JSON.stringify(launches)}`)
    for (const a of launches) for (const b of badArgs(a)) fail(`#1082 Q11, ${label}: the hand-over's launch ${JSON.stringify(a)} is refused: ${b}`)
    if (reason) {
      if (!reason.test(text) || !reason.test(result.stop)) fail(`${label}: the reason ${reason} is not in the hand-over (${JSON.stringify(result.stop)})`)
      if (result.ok) fail(`${label}: returned ok`)
    } else if (!result.ok || result.refusals.length) fail(`${label}: ok ${result.ok}, refusals ${JSON.stringify(result.refusals)}`)
    if (label === 'the run already merged into the trunk') {
      if (!result.merged) fail(`#1082 Q4: judgeVerify did not judge the merge: ${JSON.stringify(result.merged)}`)
      if (!/^- Apply, the cleanup[^\n]*after pass's\. Launch it now: the Workflow tool with scriptPath [^\n]*"after": true\}$/m.test(text) || /Apply ran|Apply made nothing|Applied/.test(text)) fail(`#1082 Q4: the merged hand-over does not name the after pass's launch in place of "Apply ran":\n${text}`)
    }
  }

  // 4. No record: the hand-over carries the review-queue command for the pull request's number,
  //    and no Apply commit step is dispatched.
  checks++
  {
    const env = newRepo()
    const { result, labels } = await execute(env, { date: DATE }, { recordComments: [] })
    const t = result.handover.text
    if (!t.includes(`${env.repo}/.claude/workflows/review-queue.js`) || !t.includes('"prs": [400]')) fail(`no record: the hand-over carries no review-queue command for ${cite(400)}:\n${t}`)
    if (labels.some((l) => l.startsWith('apply:commit'))) fail(`no record: a commit applier ran: ${labels.join(', ')}`)
    if (result.stopKind !== 'record') fail(`no record: stopKind ${result.stopKind}`)
  }

  // 5. Record checks: read through tools/review_record.py; an older head's record does not satisfy,
  //    even when an agent reports it as a merge; the current head's does, hand-written in the fixed
  //    form; a hold ends at the hand-over naming the record.
  checks++
  {
    const older = await execute(newRepo(), { date: DATE }, { recordComments: [prComment(13, `Reviewed ${OLDER} against ${BASE}: merge`, '2026-10-21T07:00:00Z')] })
    if (older.result.ok || older.result.stopKind !== 'record') fail(`a record of an older head satisfied Verify: ${JSON.stringify(older.result.stop)}`)
    const sloppy = await execute(newRepo(), { date: DATE }, { agentRecord: { verdict: 'merge', head: OLDER, url: 'https://github.com/adammedford/spa-platform/pull/400#issuecomment-13', reader: 'exit 0' } })
    if (sloppy.result.ok || !/names d{40}, which is not this head/.test(sloppy.result.stop)) fail(`an agent's report of an older head's merge cleared this head: ${JSON.stringify(sloppy.result.stop)}`)
    const written = await execute(newRepo(), { date: DATE }, { recordComments: [prComment(14, `Reviewed ${HEAD} against ${BASE}: merge`, '2026-10-21T07:00:00Z')] })
    if (!written.result.ok || !/issuecomment-14$/.test(written.result.record.url)) fail(`a hand-written record of the head did not satisfy Verify: ${JSON.stringify(written.result.stop)}`)
    const vp = written.prompt('verify')
    // #859: the reader's --pr form, pinned to the head with --head, as tools/land.sh runs it (#488),
    // and not the stdin pipeline land.sh no longer uses.
    if (!vp.includes(`python3 -I ${written.result.runLog.split('/.scratch/')[0]}/tools/review_record.py --pr <number> --head <head>`)) fail('the Verify prompt does not read the record through tools/review_record.py --pr <number> --head <head>')
    if (/printf '\{"comments"|--slurp repos\/\{owner\}\/\{repo\}\/(issues|pulls)\/<number>/.test(vp)) fail('#859: the Verify prompt still pipes the listings to the reader, which tools/land.sh no longer does')
    const held = await execute(newRepo(), { date: DATE }, { recordComments: HOLD })
    if (held.result.stopKind !== 'hold' || !held.result.handover.text.includes('pull/400#issuecomment-12')) fail(`a hold: stopKind ${held.result.stopKind}`)
  }

  // Apply runs in the after pass alone since #1082 (Q14), so the Apply tests below run it: the after
  // stub's landing is merged, contained, recorded and green by default, which clears Apply.
  const AFTER_ARGS = { date: DATE, after: true }
  // The follow-ups pass (#1082), which the follow-ups tests below run.
  const FU_ARGS = { date: DATE, followups: true }
  const sectionOf = (text, title) => (new RegExp(`^### ${title}[^\\n]*\\n\\n([\\s\\S]*?)(?=\\n\\n###|(?![\\s\\S]))`, 'm').exec(text) || [])[1] || ''

  // 6. Confirmation: no Confirm comment classifies nothing and dispatches no applier (#635; the dry
  //    would-do list went with the morning's Apply, #1082 Q3, Q14); one dispatches the classifier and
  //    the appliers; a later Q<n>: line wins.
  checks++
  {
    const dry = await execute(newRepo(), AFTER_ARGS, { issue: issueWith(QUESTIONS) })
    if (APPLIERS(dry.labels).length || dry.labels.includes('classify')) fail(`no Confirm: dispatched ${dry.labels.join(', ')}`)
    if (!dry.result.apply.dry || 'wouldDo' in dry.result.apply) fail(`no Confirm: dry ${dry.result.apply.dry}, and a would-do list ${JSON.stringify(dry.result.apply.wouldDo)} (#1082 Q14)`)
    const wet = await execute(newRepo(), AFTER_ARGS)
    if (wet.result.apply.dry || !wet.labels.includes('classify') || !APPLIERS(wet.labels).length) fail(`a Confirm comment: dry ${wet.result.apply.dry}, dispatched ${wet.labels.join(', ')}`)
    if (/provisional/.test(wet.prompt('classify'))) fail('#1082 Q14: the classifier is still told of provisional answers, which only the dry classification was')
    const sent = (jsonAfter(wet.prompt('classify'), 'QUESTIONS') || []).map((q) => q.q)
    if (sent.includes(2) || wet.result.apply.answers[2].answer !== 'no, the second override wins') fail(`the later Q2 override did not win: sent ${sent}, answer ${JSON.stringify(wet.result.apply.answers[2])}`)
    // ...and the other way round, across two Confirm comments: a later yes beats an earlier no.
    const flip = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...QUESTIONS, CONFIRM, comment(10, 'Confirm Q2.\n\nQ2: yes, on reflection\n', '2026-10-21T09:00:00Z')]) })
    const flipped = (jsonAfter(flip.prompt('classify'), 'QUESTIONS') || []).find((q) => q.q === 2)
    if (!flipped || flipped.answer !== 'yes, on reflection' || flipped.authority !== `${URL(ISSUE)}#issuecomment-10`) fail(`a later Confirm comment's Q2 line did not win: ${JSON.stringify(flipped)}`)
  }

  // 6a. A Classify agent that returns nothing is named as failed in the refusals and the After comment
  //     (#277), and nothing is applied; never read as a classifier that returned no questions. Paired
  //     with the same run with every agent answering, which names no failure.
  checks++
  {
    const NAMED = /the Classify agent returned nothing: Q\d+(, Q\d+)* (was|were) not classified, so none is applied/
    const all = await execute(newRepo(), AFTER_ARGS)
    if (all.result.refusals.some((r) => NAMED.test(r))) fail(`every agent answering: the Classify agent is named as failed: ${JSON.stringify(all.result.refusals)}`)
    const none = await execute(newRepo(), AFTER_ARGS, { nothingFrom: ['classify'] })
    if (!none.labels.includes('classify')) fail('no classifier ran, so the null proves nothing')
    if (!none.result.refusals.some((r) => NAMED.test(r)) || !NAMED.test(none.result.handover.text)) fail(`a null Classify agent is not named in the refusals and the After comment: ${JSON.stringify(none.result.refusals)}`)
    if (APPLIERS(none.labels).length || none.result.apply.done.length) fail(`after a null Classify agent, applied ${JSON.stringify(none.result.apply.done)}`)
  }

  // 7. Questions come from the comments, numbered across them and across a split comment's parts in
  //    either order; the body's decoy is never read; a missing part is refused, not half-read.
  checks++
  {
    const { result, prompt } = await execute(newRepo(), AFTER_ARGS)
    const sent = jsonAfter(prompt('classify'), 'QUESTIONS') || []
    if (sent.map((q) => q.q).join() !== '1,3') fail(`confirmed questions sent to the classifier: ${sent.map((q) => q.q)}; expected 1,3`)
    const q3 = sent.find((q) => q.q === 3)
    if (!q3 || q3.answer !== PRE.slice('Answer: '.length) || q3.issue !== 301 || q3.task !== 'issue-301') fail(`Q3, cut across two parts, read as ${JSON.stringify(q3)}`)
    if (Object.keys(result.apply.answers).join() !== '1,2,3,4') fail(`questions read: ${Object.keys(result.apply.answers)}; expected 1-4, and never the body's Q99`)
    if (result.apply.open.join() !== '4') fail(`open questions ${result.apply.open}; expected Q4`)
    if (!/^- Q4: not confirmed by any Confirm comment/m.test(sectionOf(result.handover.text, 'Unsettled')) || !/^- Q2: answered no/m.test(sectionOf(result.handover.text, 'Settled'))) fail(`the After comment does not list the open question Q4 as unsettled and Q2 as answered no:\n${result.handover.text}`)
    const reversed = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([QUESTIONS[0], QUESTIONS[2], QUESTIONS[1], QUESTIONS[3], CONFIRM]) })
    if (((jsonAfter(reversed.prompt('classify'), 'QUESTIONS') || []).map((q) => q.q)).join() !== '1,3') fail('parts posted out of order were not joined in k order')
    const missing = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([QUESTIONS[0], QUESTIONS[1], QUESTIONS[3], CONFIRM]) })
    if (3 in missing.result.apply.answers || !missing.result.refusals.some((r) => new RegExp(`${cite(301)} are split into 2 parts and 1`).test(r))) fail(`a missing part: answers ${Object.keys(missing.result.apply.answers)}, refusals ${JSON.stringify(missing.result.refusals)}`)
  }

  // A night of many tickets: one question each, on ticket 300 upwards, all confirmed.
  const night = (n) => {
    const cs = Array.from({ length: n }, (_, i) => comment(20 + i, `## Questions: #${300 + i}, issue-${300 + i}, Ticket ${i}\n\n**Q${i + 1}.** Do thing ${i}?\nRecommended: Yes.\n${PRE}\n`, `2026-10-21T06:0${i}:00Z`))
    return issueWith([...cs, comment(90, `Confirm Q1 to Q${n} as pre-accepted.`, '2026-10-21T08:00:00Z')])
  }

  // 8. Applier concurrency: commit appliers never overlap; tracker-only appliers and every agent in
  //    flight stay within maxParallel.
  checks++
  {
    const env = newRepo()
    const kinds = { 1: 'integrator-edit', 2: 'integrator-edit', 3: 'integrator-edit', 4: 'workstream-ticket', 5: 'decision-to-record' }
    const { labels } = await execute(env, { ...AFTER_ARGS, maxParallel: 5 }, { issue: night(5), kinds })
    const commitsRun = labels.filter((l) => l.startsWith('apply:commit')).length
    const trackersRun = labels.filter((l) => l.startsWith('apply:tracker')).length
    if (commitsRun !== 3 || trackersRun !== 2) fail(`concurrency: ${commitsRun} commit and ${trackersRun} tracker appliers, expected 3 and 2`)
    if (env.peaks.commit !== 1) fail(`commit appliers overlapped: ${env.peaks.commit} in flight at once`)
    if (env.peaks.tracker < 2) fail(`tracker-only appliers ran one at a time (${env.peaks.tracker}), so the bound below was never tested`)
    const tight = newRepo()
    await execute(tight, { ...AFTER_ARGS, maxParallel: 2 }, { issue: night(6), kinds: { 1: 'workstream-ticket', 2: 'workstream-ticket', 3: 'workstream-ticket', 4: 'decision-to-record', 5: 'workstream-ticket', 6: 'decision-to-record' } })
    if ((tight.peaks.tracker || 0) > 2 || tight.peaks.all > 2) fail(`maxParallel 2: ${tight.peaks.tracker} tracker appliers and ${tight.peaks.all} agents in flight at once`)
  }

  // 9. Budget. The morning pass takes four agents at most (#1082): Replay, Verify, the comments index
  //    and the hand-over. The follow-ups pass, with follow-ups to file, takes six besides the
  //    followups-batch readers of the records (#514, one per 24 KB): the window courier (#1714), one
  //    discovery courier for a one-page fetch index (#1716), the filer, the comments index and the
  //    poster, and no part reader. At the default maxParallel the after pass groups a
  //    night of eight tickets of every kind into at most three appliers and drops none of them; its
  //    body readers pack the questions and Confirm comments in order toward BATCH_BYTES, a packing
  //    target and no cap (#661). Each return counts what ran. The one budget these replaced grew as
  //    seven in #78 -> "Agent budget", nine after #292, ten after #319, eleven after #514, before
  //    #1082 split it by pass.
  checks++
  {
    const morning = await execute(newRepo(), { date: DATE }, { followUps: FU287 })
    if (morning.labels.length > 4 || morning.result.agents !== morning.labels.length) fail(`budget: the morning pass took ${morning.labels.length} agents and counts ${morning.result.agents}: ${morning.labels.join(', ')}`)
    const fu = await execute(newRepo(), { date: DATE, followups: true }, { followUps: FU287 })
    if (!fu.labels.includes('followups-file')) fail('budget: no follow-up was filed, so the filer was not counted')
    const fuCore = fu.labels.filter((l) => !l.startsWith('followups-batch:'))
    if (fuCore.length > 6 || fu.result.agents !== fu.labels.length) fail(`budget: the follow-ups pass took ${fuCore.length} agents besides the record readers, and counts ${fu.result.agents} of ${fu.labels.length}: ${fu.labels.join(', ')}`)
    if (fu.labels.filter((l) => l.startsWith('followups-discovery:')).join() !== 'followups-discovery:1') fail(`budget: the discovery couriers for one pull request's read were ${fu.labels.filter((l) => l.startsWith('followups-discovery:')).join(', ') || 'none'}, not one`)
    if (fu.labels.some((l) => l === 'followups' || l.startsWith('followups-part:'))) fail(`budget: the follow-ups pass started a follow-ups reader or a part reader (#1716): ${fu.labels.join(', ')}`)
    if (fu.labels.filter((l) => l.startsWith('followups-batch:')).length !== 1) fail(`budget: ${fu.labels.filter((l) => l.startsWith('followups-batch:')).length} record readers for one pull request's latest record`)
    if (fu.labels.some((l) => l === 'replay' || l === 'verify' || l === 'classify' || l.startsWith('apply:') || l.startsWith('comments-batch:'))) fail(`budget: the follow-ups pass ran an agent of another pass: ${fu.labels.join(', ')}`)
    const kinds = { 1: 'integrator-edit', 2: 'integrator-edit', 3: 'workstream-ticket', 4: 'workstream-ticket', 5: 'decision-to-record', 6: 'decision-to-record', 7: 'integrator-edit', 8: 'workstream-ticket' }
    const { result, labels } = await execute(newRepo(), AFTER_ARGS, { issue: night(8), kinds, rewrite: [303] })
    const core = labels.filter((l) => !l.startsWith('comments-batch:'))
    if (core.length > 7 || APPLIERS(labels).length > 3) fail(`budget: the after pass took ${core.length} agents besides the body readers (${APPLIERS(labels).length} appliers): ${labels.join(', ')}`)
    if (labels.filter((l) => l.startsWith('comments-batch:')).length !== 1) fail(`budget: ${labels.filter((l) => l.startsWith('comments-batch:')).length} body readers for a night whose questions fit one batch`)
    if (result.agents !== labels.length) fail(`budget: the return counts ${result.agents} agents, ${labels.length} ran`)
    const unitsSent = labels.filter((l) => l.startsWith('apply:')).length
    const done = result.apply.done.join('\n')
    for (const q of [1, 2, 3, 4, 5, 6, 7, 8]) if (!new RegExp(`Q${q}\\b`).test(done)) fail(`budget: grouping ${unitsSent} appliers dropped Q${q}`)
    if (!new RegExp(`rewrote ${cite(303)}`).test(done)) fail('budget: the rewrite of ticket 303 was dropped by the grouping')
  }

  // 10. after: true refuses, with one agent and nothing done, until origin/main contains the
  //     integration tip; once it does, its first agent cleans up and the pass goes on (#635).
  checks++
  {
    const no = await execute(newRepo(), { date: DATE, after: true }, { after: { contained: false } })
    if (no.labels.join() !== 'after' || !/does not contain the integration tip c{40}/.test(no.result.refused || '') || no.result.closed.length || no.result.removed.length || no.result.unassigned.length) fail(`after, not contained: ${no.labels.join(', ')} -> ${JSON.stringify(no.result)}`)
    const yes = await execute(newRepo(), { date: DATE, after: true }, { after: { contained: true } })
    if (yes.labels[0] !== 'after' || yes.result.refused !== '' || yes.result.closed.join() !== '300') fail(`after, contained: ${yes.labels.join(', ')} -> ${JSON.stringify(yes.result)}`)
    const p = yes.prompt('after')
    if (!(p.indexOf('merge-base --is-ancestor <tip> origin/main') > 0 && p.indexOf('merge-base --is-ancestor <tip> origin/main') < p.indexOf('gh issue close'))) fail('the after prompt does not check origin/main before it closes anything')
    // #859: the landed tip's record is read as tools/land.sh reads one, by the reader's --pr form.
    if (!p.includes('/tools/review_record.py --pr <pr number> --head <tip>')) fail('#859: the after prompt does not read the record through tools/review_record.py --pr <pr number> --head <tip>')
    if (/printf '\{"comments"|--slurp repos\/\{owner\}\/\{repo\}\/(issues|pulls)\/<pr number>/.test(p)) fail('#859: the after prompt still pipes the listings to the reader, which tools/land.sh no longer does')
    const none = await execute(newRepo(), { date: DATE, after: true }, { listing: [] })
    if (!none.result.halted) fail('after with no Overnight issue was not refused')
  }

  // 10a. A closed Overnight issue is refused by the after pass (#635 Q31): the lookup reads its state,
  //      and nothing after it runs: no comment is read, nothing is replayed, applied or cleaned up, by
  //      issue number or by date. An agent that cleaned up anyway is named.
  checks++
  {
    const SHUT = [{ number: ISSUE, title: `Overnight ${DATE}`, state: 'CLOSED' }]
    const quiet = { closed: [], unassigned: [], removed: [], kept: [], pruned: false }
    for (const [label, a] of [['by issue', { issue: ISSUE, after: true }], ['by date', { date: DATE, after: true }]]) {
      const r = await execute(newRepo(), a, { listing: SHUT, after: quiet })
      if (r.labels.join() !== 'after' || !/is closed/.test(r.result.halted || '') || /forbids/.test(r.result.halted || '')) fail(`#635 Q31, ${label}: a closed Overnight issue dispatched ${r.labels.join(', ')} -> ${JSON.stringify(r.result)}`)
      const p = r.prompt('after')
      const stop = p.search(/its state is OPEN, stop here/)
      if (!(stop > 0 && stop < p.indexOf('--json body,comments') && stop < p.indexOf('gh issue close') && stop < p.indexOf('worktree remove'))) fail(`#635 Q31, ${label}: the after prompt does not stop on a closed issue before it reads a comment or cleans up`)
    }
    if (!/--state all --search "Overnight/.test((await execute(newRepo(), { date: DATE, after: true }, { listing: SHUT, after: quiet })).prompt('after'))) fail('#635 Q31: by date, the after lookup lists open issues alone, so a closed one reads as not found')
    const breach = await execute(newRepo(), { issue: ISSUE, after: true }, { listing: SHUT })
    if (!/is closed/.test(breach.result.halted || '') || !/forbids/.test(breach.result.halted || '')) fail(`#635 Q31: an after agent that cleaned up a closed issue is not named: ${JSON.stringify(breach.result.halted)}`)
    // The morning pass by issue number is unchanged by it.
    const morning = await execute(newRepo(), { issue: ISSUE }, { listing: [{ number: ISSUE, title: `Overnight ${DATE}`, state: 'OPEN' }] })
    if (morning.result.halted) fail(`#635 Q31: the morning pass by issue number halted: ${morning.result.halted}`)
  }

  // A night for the after pass (#635): one question of each kind, confirmed at 08:00 and never
  // applied, because the morning at 09:00 stopped at Verify; then the landing deleted the branch.
  const Q = (n, text) => `**Q${n}.** ${text}\nRecommended: Yes.\n${PRE}\n`
  const AFTER_BOX = '- [ ] The old acceptance box'
  const AFTER_NIGHT = issueWith([
    comment(60, `## Questions: ${cite(300)}, issue-300, First ticket\n\n${Q(1, 'Add the guide sentence?')}\n${Q(2, 'File the proxy ticket?')}`, '2026-10-21T06:00:00Z'),
    comment(61, `## Questions: ${cite(301)}, issue-301, Second ticket\n\n${Q(3, 'Record the decision?')}\n${Q(4, 'File the follow-up?')}`, '2026-10-21T06:00:01Z'),
    comment(62, `## Questions: ${cite(302)}, issue-302, Third ticket\n\n${Q(5, 'Remove the old box?')}\n${Q(6, 'Keep it text-only?')}\n${Q(7, 'Change the port?')}`, '2026-10-21T06:00:02Z'),
    comment(95, 'Confirm Q1 to Q7 as pre-accepted, with the override below.\n\nQ7: no, keep the port\n', '2026-10-21T08:00:00Z'),
    comment(96, `## Morning ${DATE}\n\nOvernight #${ISSUE}. Apply: not run.\n\n### Refusals\n\n- CI is red`, '2026-10-21T09:00:00Z'),
  ])
  const AFTER_CLASSES = {
    1: { kind: 'integrator-edit', summary: 'commit the guide sentence' },
    2: { kind: 'workstream-ticket', summary: 'file the proxy ticket' },
    3: { kind: 'decision-to-record', summary: 'draft the ADR candidate' },
    4: { kind: 'follow-up', summary: 'file the follow-up', followUp: { title: 'The proxy names its timeout', touches: ['src/Platform.Proxy/ProxyOptions.cs'], blockedBy: [], what: 'Name the timeout.' } },
    5: { kind: 'ticket-edit', summary: 'remove the old box from #303', target: 303, removeBoxes: [AFTER_BOX] },
    6: { kind: 'no-repo-change', summary: 'the grilling record holds it; the ticket implements it' },
  }
  const afterRun = (served = {}, env = newRepo()) => execute(env, { date: DATE, after: true }, { issue: AFTER_NIGHT, kinds: {}, classes: AFTER_CLASSES, ...served })
  const afterText = (r) => (/BEGIN HAND-OVER\n([\s\S]*)\nEND HAND-OVER/.exec(r.prompt('after-handover')) || [])[1] || ''
  const section = (text, title) => (new RegExp(`^### ${title}[^\\n]*\\n\\n([\\s\\S]*?)(?=\\n\\n###|(?![\\s\\S]))`, 'm').exec(text) || [])[1] || ''

  // 10b. The landing head (#635 Q23, Q33): the tip is the merged landing pull request's head, matched
  //      to the head the morning verified when verify.json recorded one. A mismatch, or no merged pull
  //      request, refuses the pass with one agent and nothing done. Containment proves the landing, not
  //      the review: with no merge record naming the landed head, or CI not green on it, the cleanup
  //      runs but Apply does not, and the issue stays open. No prompt needs the deleted integration
  //      branch, and no Verify runs.
  checks++
  {
    const quiet = { closed: [], unassigned: [], removed: [], kept: [], pruned: false }
    const mism = await afterRun({ after: { verifiedHead: OLDER, ...quiet } })
    if (mism.labels.join() !== 'after' || !/d{40}/.test(mism.result.refused || '') || !/c{40}/.test(mism.result.refused || '')) fail(`#635 Q23: a landed head the morning did not verify was not refused: ${mism.labels.join(', ')} -> ${JSON.stringify(mism.result.refused)}`)
    const unmerged = await afterRun({ after: { pr: { number: 400, state: 'OPEN', headRefOid: HEAD, mergeCommit: '' }, ...quiet } })
    if (unmerged.labels.join() !== 'after' || !/merged/.test(unmerged.result.refused || '')) fail(`#635 Q23: an unmerged landing pull request was not refused: ${unmerged.labels.join(', ')} -> ${JSON.stringify(unmerged.result.refused)}`)
    const otherHead = await afterRun({ after: { pr: { number: 400, state: 'MERGED', headRefOid: OLDER, mergeCommit: sha('9') }, ...quiet } })
    if (otherHead.labels.join() !== 'after' || !otherHead.result.refused) fail(`#635 Q23: a tip that is not the merged pull request's head was not refused: ${otherHead.labels.join(', ')}`)
    const acted = await afterRun({ after: { verifiedHead: OLDER } })
    if (!/forbids/.test(acted.result.refused || '')) fail(`#635 Q23: an after agent that cleaned up over a refused landing is not named: ${JSON.stringify(acted.result.refused)}`)
    const noVerify = await afterRun({ after: { verifiedHead: '' } })
    if (noVerify.result.refused || !noVerify.labels.includes('classify')) fail(`#635 Q23: with no verify.json the pass did not go on from the merged pull request's head: ${noVerify.labels.join(', ')} -> ${JSON.stringify(noVerify.result.refused)}`)
    for (const c of noVerify.calls) if (/rev-parse overnight\/|--is-ancestor <base> overnight\/|worktree add[^`\n]*overnight\/|push -u origin overnight\//.test(c.prompt)) fail(`#635 Q23: the ${c.label} prompt needs the deleted integration branch`)
    if (noVerify.labels.includes('verify')) fail('#635 Q23: the after pass ran Verify')
    for (const [label, served, why] of [['no record', { recordComments: [] }, /no review record names c{40}/], ['a hold', { recordComments: [prComment(15, `Reviewed ${HEAD} against ${BASE}: hold`, '2026-10-21T07:00:00Z')] }, /says hold/], ['red CI', { after: { ci: 'red' } }, /CI is red on c{40}/]]) {
      const r = await afterRun(served)
      if (r.labels[0] !== 'after' || r.result.closed.join() !== '300') fail(`#635 Q23, ${label}: the cleanup did not run: ${JSON.stringify(r.result)}`)
      if (r.labels.includes('classify') || APPLIERS(r.labels).length) fail(`#635 Q23, ${label}: Apply ran over a landed head no record or CI clears: ${r.labels.join(', ')}`)
      if (!r.result.refusals.some((x) => why.test(x)) || r.result.issueClosed) fail(`#635 Q23, ${label}: refusals ${JSON.stringify(r.result.refusals)}, closed ${r.result.issueClosed}`)
      if (!r.labels.includes('after-handover') || !why.test(afterText(r))) fail(`#635 Q23, ${label}: the After comment does not name why Apply did not run`)
    }
  }

  // 10c. With after: true and the integration branch gone, every confirmed applier runs (#635 Q22,
  //      Q24): a question confirmed before a morning that never applied it is applied now, the commit
  //      answer on integrator/morning-<date> forked from a fresh origin/main. Cleanup, Apply, the After
  //      comment and the close run in that order (Q27), within seven agents at the default besides the
  //      body readers. Once every question is settled the issue is closed: answered no, applied, or
  //      held by a ticket the After comment names (Q28, Q29); the commit answer only once it is on
  //      origin/main (Q30).
  checks++
  {
    const env = newRepo()
    const r = await afterRun({ landed: [1] }, env)
    const L = r.labels
    const at = (l) => L.findIndex((x) => x === l || x.startsWith(l))
    if (!(at('after') === 0 && at('after') < at('comments') && at('comments') < at('classify') && at('classify') < at('apply:') && at('apply:') < at('after-handover') && L[L.length - 1] === 'after-handover')) fail(`#635 Q27: the after pass ran ${L.join(', ')}, not cleanup, Apply, then the After comment`)
    const core = L.filter((l) => !l.startsWith('comments-batch:'))
    if (core.length > 7) fail(`#635 Q27: the after pass dispatched ${core.length} agents besides the body readers: ${L.join(', ')}`)
    if (r.result.agents !== L.length) fail(`#635 Q27: the return counts ${r.result.agents} agents, ${L.length} ran`)
    const units = env.units || []
    const sent = new Set(units.flatMap((u) => u.tickets.flatMap((t) => t.questions.map((q) => q.kind))))
    for (const k of ['integrator-edit', 'workstream-ticket', 'decision-to-record', 'follow-up', 'ticket-edit']) if (!sent.has(k)) fail(`#635 Q22: no applier was sent the ${k} answer: ${[...sent].join(', ')}`)
    if (!units.some((u) => (u.edits || []).some((e) => e.q === 5)) || !units.some((u) => (u.followUps || []).some((f) => f.q === 4))) fail('#635 Q22: the ticket edit or the follow-up was not sent to an applier')
    const commitPrompt = (r.calls.find((c) => c.label.startsWith('apply:commit')) || {}).prompt || ''
    if (!commitPrompt.includes(`on integrator/morning-${DATE}`) || !/forked from origin\/main/.test(commitPrompt)) fail('#635 Q22: the commit applier does not commit on the morning branch forked from origin/main')
    for (const c of r.calls.filter((x) => x.label.startsWith('apply:'))) {
      if (!c.prompt.includes(`\`git -C ${env.repo} fetch origin\``)) fail(`#635 Q30: the ${c.label} prompt does not fetch origin/main fresh`)
      if (!c.prompt.includes(`\`git -C ${env.repo} log origin/main --format=%B\``)) fail(`#635 Q24: the ${c.label} prompt does not find a commit already landed on origin/main`)
      if (!/still in place/.test(c.prompt)) fail(`#635 Q24: the ${c.label} prompt does not verify an effect before it skips it`)
    }
    const text = afterText(r)
    if (!text.startsWith(`## After ${DATE}`) || text !== r.result.handover.text) fail(`#635 Q25: the After comment does not open with its heading:\n${text}`)
    if (!text.includes(HEAD) || !text.includes('#400') || !text.includes(sha('9'))) fail(`#635 Q23: the After comment does not name the landed head, its pull request and origin/main:\n${text}`)
    const settled = section(text, 'Settled')
    for (const [q, how] of [[1, `applied: commit ${sha('a')} on origin/main`], [2, 'held by #500'], [3, 'applied'], [4, 'held by #60'], [5, 'applied'], [6, `held by ${cite(302)}`], [7, 'answered no']]) {
      if (!new RegExp(`^- Q${q}\\b[^\\n]*${how.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm').test(settled)) fail(`#635 Q29: Q${q} is not settled as "${how}":\n${settled}`)
    }
    if (section(text, 'Unsettled') !== 'none' || r.result.refusals.length) fail(`#635 Q29: an all-settled night left ${JSON.stringify(section(text, 'Unsettled'))}, refusals ${JSON.stringify(r.result.refusals)}`)
    if (jsonAfter(r.prompt('after-handover'), 'CLOSE') !== true || r.result.issueClosed !== true) fail(`#635 Q26: an all-settled night was not closed: CLOSE ${jsonAfter(r.prompt('after-handover'), 'CLOSE')}, closed ${r.result.issueClosed}`)
    const hp = r.prompt('after-handover')
    if (!(hp.indexOf('gh issue comment') > 0 && hp.indexOf('gh issue comment') < hp.indexOf('gh issue close'))) fail('#635 Q27: the After comment is not posted before the close')
    if (!/"## After 2026-10-21"/.test(hp) || /"## Morning /.test(hp)) fail('#635 Q25: the After agent does not dedupe on the After heading alone')
    if (!/last "## Morning <date>" comment/.test(r.prompt('after'))) fail('#635 Q25: the cleanup no longer reads its rows from the last Morning comment')
    // A pass with nothing to apply and every question settled closes too; one with no Confirm, dry,
    // classifies nothing and stays open.
    const dry = await afterRun({ issue: issueWith(AFTER_NIGHT.comments.filter((c) => !c.body.startsWith('Confirm'))) })
    if (dry.labels.includes('classify') || APPLIERS(dry.labels).length || dry.result.issueClosed) fail(`#635: a night with no Confirm comment dispatched ${dry.labels.join(', ')} and closed ${dry.result.issueClosed}`)
  }

  // 10c1. The scratch sweep (#943). The cleanup agent runs tools/scratch_sweep.py --apply in the main
  //       checkout after it has removed the worktrees and pruned, and the After comment's Cleanup
  //       section records its last line. A sweep that exits non-zero is named there with its exit, and
  //       fails nothing else: no refusal, and the all-settled night of 10c still closes.
  checks++
  {
    const env = newRepo()
    const p = (await afterRun({ landed: [1] }, env)).prompt('after')
    const cmd = /`cd (\S+) && python3 -I tools\/scratch_sweep\.py --apply`/.exec(p)
    const prune = p.indexOf('worktree prune`')
    if (!cmd || cmd[1] !== env.repo) fail(`#943: the after prompt does not run tools/scratch_sweep.py --apply from the main checkout ${env.repo}`)
    else if (!(prune > 0 && p.indexOf(cmd[0]) > prune && p.indexOf(cmd[0]) > p.lastIndexOf('worktree remove <path>'))) fail('#943: the after prompt runs the sweep before it has removed the worktrees and pruned')
    if (!/A non-zero exit fails nothing: report it in sweep alone, never in reason/.test(p)) fail('#943: the after prompt does not keep a failed sweep out of reason, where it would read as a refusal')
    for (const [label, sw, want] of [
      ['a sweep that acted', { exit: 0, lastLine: SWEPT }, `- sweep: ${SWEPT}`],
      ['a sweep that refused', { exit: 1, lastLine: 'scratch_sweep: refused: .scratch/x is tracked (git ls-files --error-unmatch); nothing was deleted or moved' }, '- sweep: exited 1, failing nothing else: scratch_sweep: refused: .scratch/x is tracked (git ls-files --error-unmatch); nothing was deleted or moved'],
    ]) {
      const r = await afterRun({ landed: [1], after: { sweep: sw } })
      const text = afterText(r)
      const cleanup = section(text, 'Cleanup')
      if (!cleanup.split('\n').includes(want)) fail(`#943, ${label}: the After comment's Cleanup section does not record the sweep's last line as ${JSON.stringify(want)}:\n${cleanup}`)
      if (r.result.refusals.length || jsonAfter(r.prompt('after-handover'), 'CLOSE') !== true || r.result.issueClosed !== true) fail(`#943, ${label}: the sweep's exit failed the pass: refusals ${JSON.stringify(r.result.refusals)}, CLOSE ${jsonAfter(r.prompt('after-handover'), 'CLOSE')}, closed ${r.result.issueClosed}`)
      if (JSON.stringify(r.result.sweep) !== JSON.stringify(sw)) fail(`#943, ${label}: the return carries the sweep as ${JSON.stringify(r.result.sweep)}`)
    }
  }

  // 10d. An unlanded commit answer keeps the Overnight issue open (#635 Q30): its commit is on the
  //      morning branch, which the After comment names, and it is never settled by its source ticket,
  //      even when the applier says that ticket holds it.
  checks++
  {
    for (const [label, served] of [['committed', {}], ['held by its source ticket', { heldBySource: [1] }]]) {
      const r = await afterRun(served)
      const text = afterText(r)
      const open = section(text, 'Unsettled')
      const q1 = (/^- Q1\b.*$/m.exec(open) || [''])[0]
      if (!q1 || !q1.includes(`integrator/morning-${DATE}`) || /held by/.test(q1)) fail(`#635 Q30, ${label}: Q1 is not unsettled on the morning branch: ${JSON.stringify(q1)}\n${text}`)
      if (/^- Q1\b/m.test(section(text, 'Settled'))) fail(`#635 Q30, ${label}: the unlanded commit answer is listed as settled`)
      if (jsonAfter(r.prompt('after-handover'), 'CLOSE') !== false || r.result.issueClosed) fail(`#635 Q30, ${label}: the issue was closed over an unlanded commit answer`)
    }
  }

  // 10d2. A no-repo-change answer on a rewritten ticket is held by that ticket once its rewrite is in
  //       place (#1157): the applier made the rewrite now, or found an earlier pass's still in place
  //       and listed the answer in verified. While the rewrite is not made, the answer stays unsettled
  //       and the issue open. Q6 is #302's no-repo-change answer; Q1 has landed, so Q6 alone decides.
  checks++
  {
    for (const [label, served, settles] of [
      ['rewritten by this pass', { landed: [1], rewrite: [302] }, true],
      ['rewrite found in place', { landed: [1], rewrite: [302], rewriteFound: [302] }, true],
      ['rewrite not made', { landed: [1], rewrite: [302], rewriteNotMade: [302] }, false],
      // A verified entry that names no holder is not #302's rewrite found in place.
      ['verified entry names no holder', { landed: [1], rewrite: [302], rewriteFound: [302], rewriteFoundUnheld: [302] }, false],
      // One applier for every ticket: #300's rewrite, made in the same unit, does not hold #302's answer.
      ['another ticket rewritten in its unit', { landed: [1], rewrite: [300, 302], rewriteNotMade: [302], maxParallel: 1 }, false],
    ]) {
      const { maxParallel, ...rest } = served
      const r = maxParallel ? await execute(newRepo(), { date: DATE, after: true, maxParallel }, { issue: AFTER_NIGHT, kinds: {}, classes: AFTER_CLASSES, ...rest }) : await afterRun(served)
      const text = afterText(r)
      const q6 = (/^- Q6\b.*$/m.exec(section(text, settles ? 'Settled' : 'Unsettled')) || [''])[0]
      if (settles && !/held by #302\b.*rewrite/.test(q6)) fail(`#1157, ${label}: Q6 is not settled as held by its rewritten ticket #302: ${JSON.stringify(q6)}\n${text}`)
      if (!settles && (!q6 || /held by #302\b/.test(q6) || /^- Q6\b/m.test(section(text, 'Settled')))) fail(`#1157, ${label}: Q6 is not unsettled while #302's rewrite is not made: ${JSON.stringify(q6)}\n${text}`)
      if (jsonAfter(r.prompt('after-handover'), 'CLOSE') !== settles) fail(`#1157, ${label}: CLOSE is ${jsonAfter(r.prompt('after-handover'), 'CLOSE')}, expected ${settles}\n${text}`)
      // The applier is told to report the answer once the rewrite is in place, so a relaunch that finds
      // an earlier pass's rewrite can settle it.
      const p = (r.calls.find((c) => c.label.startsWith('apply:') && jsonAfter(c.prompt, 'UNIT').tickets.some((t) => t.issue === 302)) || {}).prompt || ''
      if (!/no-repo-change question of a ticket whose rewrite is in place is listed in verified/.test(p)) fail(`#1157, ${label}: the applier of #302 is not told to list its no-repo-change answer in verified once the rewrite is in place`)
      // Nor told, a few lines on, that such a question needs nothing at all, which would contradict it.
      if (/A no-repo-change question needs nothing\./.test(p)) fail(`#1157, ${label}: the applier of #302 is told a no-repo-change question needs nothing, against the verified entry it is asked for`)
    }
  }

  // 10e. Refusals and unsettled questions keep an open issue open (#635 Q26, Q29): a question left
  //      open, a classifier that returned nothing, a cleanup that failed, an applier that refused; and
  //      a hand-over agent that closes when told not to is named.
  checks++
  {
    const cases = [
      ['a question left open', { issue: issueWith([...QUESTIONS, CONFIRM]), classes: {} }, (r) => /^- Q4\b/m.test(section(afterText(r), 'Unsettled'))],
      ['a null classifier', { landed: [1], nothingFrom: ['classify'] }, (r) => r.result.refusals.some((x) => /Classify agent returned nothing/.test(x))],
      ['a cleanup that failed', { landed: [1], after: { reason: 'gh issue close 300 failed: HTTP 502' } }, (r) => r.result.refusals.some((x) => /HTTP 502/.test(x))],
      ['a confirmed question no comment yields', { issue: issueWith([...AFTER_NIGHT.comments, comment(97, 'Confirm Q8.', '2026-10-21T10:00:00Z')]), landed: [1] }, (r) => /^- Q8\b/m.test(section(afterText(r), 'Unsettled'))],
    ]
    for (const [label, served, seen] of cases) {
      const r = await afterRun(served)
      if (!seen(r)) fail(`#635 Q26, ${label}: not named: refusals ${JSON.stringify(r.result.refusals)}\n${afterText(r)}`)
      if (jsonAfter(r.prompt('after-handover'), 'CLOSE') !== false || r.result.issueClosed) fail(`#635 Q26, ${label}: the issue was closed`)
    }
    const rogue = await afterRun({ afterHanded: { closed: true } })
    if (!rogue.result.refusals.some((x) => /closed .* told not to|which its prompt forbids/.test(x))) fail(`#635 Q26: a hand-over agent that closed the issue when told not to is not named: ${JSON.stringify(rogue.result.refusals)}`)
  }

  // 10f. A relaunched after pass reuses the classification and sends the appliers again, which verify
  //      each effect before they skip it, rather than reusing their phase files (#635 Q24).
  checks++
  {
    const env = newRepo()
    await afterRun({}, env)
    const second = await afterRun({}, env)
    if (!second.result.reused.includes('classify') || second.labels.includes('classify')) fail(`#635 Q24: the relaunch did not reuse the classification: ${second.labels.join(', ')}; reused ${second.result.reused}`)
    if (!APPLIERS(second.labels).length || second.result.reused.join() !== 'classify') fail(`#635 Q24: the relaunch reused an applier's phase file: ${second.labels.join(', ')}; reused ${second.result.reused}`)
  }

  // 11. The morning reuses no Apply phase file (#1082 Q14): the applier reuse it had went with its
  //     Apply. A morning on a run log that holds an earlier after pass's classification and appliers
  //     dispatches neither, reuses neither and reports no applied effect.
  checks++
  {
    const env = newRepo()
    const first = await execute(env, AFTER_ARGS)
    if (!first.labels.includes('classify') || !APPLIERS(first.labels).length) fail(`#1082 Q14: the after pass left no classification or applier phase file to reuse: ${first.labels.join(', ')}`)
    const second = await execute(env, { date: DATE })
    if (second.labels.includes('classify') || APPLIERS(second.labels).length || second.result.reused.length || 'apply' in second.result) fail(`#1082 Q14: a morning over an after pass's phase files dispatched ${second.labels.join(', ')}, reused ${second.result.reused}, returned apply ${JSON.stringify(second.result.apply)}`)
  }

  // 11b. Follow-ups and edits to other tickets (#320). On 2026-10-22 Apply skipped Q71 and Q174 as
  //      needing no repository change though each asked for an integrator follow-up, and Q91 and Q92
  //      because their edit landed on a ticket outside the rewrite list. The cases below are those
  //      four shapes, as the classifier returns them, plus an edit it cannot state and an answer
  //      that needs nothing. The companion proves what Apply does with each kind and that the
  //      classifier is told the kinds; which kind a live answer gets stays the classifier's call.
  checks++
  {
    const BOX2 = '- [ ] The deployed cell\'s runbooks are walked end to end'
    const BOX3 = '- [ ] Each runbook\'s evidence is posted on the sitting ticket'
    const q = (n, issue, text) => `**Q${n}.** ${text}\nRecommended: Yes.\n${PRE}\n`
    const answers = [
      comment(30, `## Questions: ${cite(278)}, issue-278, Coding standards\n\n${q(1, 278, 'File an integrator follow-up to bring the wiz skill\'s sitting C in line?')}\n${q(4, 278, 'Does this ticket stay text-only?')}`, '2026-10-21T06:10:00Z'),
      comment(31, `## Questions: ${cite(244)}, issue-244, Walk the runbooks\n\n${q(2, 244, 'Have the morning remove boxes 2 and 3 from #62?')}\n${q(3, 244, 'Add #235 and the Q5 follow-up as direct blockers of #244?')}\n${q(5, 244, 'Bring #62\'s acceptance in line with the move?')}`, '2026-10-21T06:10:01Z'),
    ]
    const classes = {
      1: { kind: 'follow-up', summary: 'file the wiz follow-up', followUp: { title: 'The wiz skill\'s sitting C starts from a standing cell and posts on the sitting ticket', touches: ['.claude/skills/wiz/SKILL.md'], blockedBy: [], what: 'Bring sitting C in line: start from a standing or absent cell, add rollback.sh, post the runs on the sitting ticket.' } },
      2: { kind: 'ticket-edit', summary: 'remove boxes 2 and 3 from #62', target: 62, removeBoxes: [BOX2, BOX3] },
      3: { kind: 'ticket-edit', summary: 'block #244 on #235', target: 244, addBlockedBy: [235], unstated: 'the Q5 follow-up is not filed yet, so its number cannot be stated' },
      4: { kind: 'no-repo-change', summary: 'the grilling record already holds it and no ticket, follow-up or edit is asked for' },
      5: { kind: 'ticket-edit', summary: 'bring #62 in line', target: 62 },
    }
    const night320 = issueWith([...answers, comment(91, 'Confirm Q1 to Q5 as pre-accepted.', '2026-10-21T08:00:00Z')])
    const env = newRepo()
    const { result, labels, prompt, calls } = await execute(env, AFTER_ARGS, { issue: night320, kinds: {}, classes })
    const done = result.apply.done.join('\n')
    const units = env.units || []
    const followUps = units.flatMap((u) => u.followUps || [])
    const cls = prompt('classify')
    // The classifier is told both kinds, and that an answer asking for a ticket is not one needing nothing.
    if (!/^- follow-up: /m.test(cls) || !/^- ticket-edit: /m.test(cls)) fail('#320: the classifier prompt does not define the follow-up and ticket-edit kinds')
    if (!/^- no-repo-change: [^\n]*(asks for|asking for)[^\n]*follow-up/m.test(cls)) fail('#320: the classifier prompt does not keep an answer asking for a follow-up out of no-repo-change')
    // Q71's shape: one ticket, raised by its own ticket, shape-checked, neither sub-issue nor blocker.
    const f1 = followUps.filter((f) => f.q === 1)
    if (f1.length !== 1) fail(`#320 Q71 shape: ${f1.length} follow-ups for Q1, expected one`)
    else {
      if (!f1[0].body.startsWith(`**Raised by:** ${cite(278)}, Q1 of `) || !f1[0].body.includes(cite(ISSUE))) fail(`#320 Q71 shape: the follow-up's Raised-by line does not name its ticket, the question and the Overnight issue: ${f1[0].body.split('\n')[0]}`)
      if (!/^\*\*Touches:\*\* `\.claude\/skills\/wiz\/SKILL\.md`$/m.test(f1[0].body)) fail('#320 Q71 shape: the follow-up body lacks its Touches line')
      // #973: its paths derive the owner, so the body carries no Owner line beside them.
      if (/^\*\*Owner:\*\*/m.test(f1[0].body)) fail(`#973: the follow-up body for Q1 writes an Owner line beside its path-bearing Touches line:\n${f1[0].body}`)
    }
    if ((done.match(/^filed #\d+ [^\n]*\(Q1\)/gm) || []).length !== 1) fail(`#320 Q71 shape: the hand-over does not name one filed ticket for Q1:\n${done}`)
    const fp = calls.filter((c) => c.label.startsWith('apply:') && /FOLLOW-UP TICKETS/.test(c.prompt)).map((c) => c.prompt).join('\n')
    if (!/`[^`]*tools\/ticket_shape\.py[^`]*`/.test(fp)) fail('#320: the applier that files a follow-up is not told to check its shape with tools/ticket_shape.py')
    const create = (/`cd [^`]*gh issue create[^`]*FOLLOW-UP[^`]*`|`cd [^`]*gh issue create --title "<its title>"[^`]*`/.exec(fp) || [''])[0]
    if (!create || /--parent/.test(create)) fail(`#320: the follow-up is filed ${create ? 'as a sub-issue' : 'by no gh issue create'}: ${create}`)
    // #973: the Apply filer's bodies, as the applier writes them, carry only the ticket template's
    // headings and no Owner line beside a path-bearing Touches line, and tools/ticket_shape.py prints
    // no heading or derived-owner note on them; and the
    // workstream tickets an applier writes are asked for those headings and no other.
    if (!followUps.length) fail('#973: Apply wrote no follow-up body, so its headings went unread')
    for (const f of followUps) {
      const off = offTemplate(f.body, 'needs-triage')
      if (off.length) fail(`#973: Apply's follow-up for Q${f.q} is off the ticket template: ${off.join(' | ')}`)
    }
    const applierPrompts = calls.filter((c) => c.label.startsWith('apply:')).map((c) => c.prompt)
    if (!applierPrompts.length) fail('#973: no applier prompt was rendered, so its workstream tickets went unread')
    for (const p of applierPrompts) {
      const ws = (/^Workstream tickets: [^\n]*/m.exec(p) || [''])[0]
      const heads = [...ws.matchAll(/`(## [^`]+)`/g)].map((m) => m[1].slice(3))
      for (const h of ['What to build', 'Acceptance criteria']) if (!heads.includes(h)) fail(`#973: the applier's workstream tickets are not asked for a "## ${h}" section: ${ws.slice(0, 200)}`)
      for (const h of heads) if (!TICKET_SET.includes(h)) fail(`#973: the applier's workstream tickets are asked for "## ${h}", outside the ticket's set`)
    }
    // Q91's shape: #62's boxes removed, the changed paragraphs posted as a diff after the edit (#968, #2110).
    const e2 = units.flatMap((u) => u.edits || []).filter((e) => e.q === 2)
    if (e2.length !== 1 || e2[0].target !== 62 || e2[0].removeBoxes.join('|') !== `${BOX2}|${BOX3}`) fail(`#320 Q91 shape: the edit sent is ${JSON.stringify(e2)}`)
    if (!new RegExp(`^edited #62: removed 2 box\\(es\\); the diff is at \\S+ \\(Q2\\)$`, 'm').test(done)) fail(`#320 Q91 shape: the hand-over does not name #62's edit and its rewrite comment:\n${done}`)
    const ep = calls.filter((c) => c.label.startsWith('apply:') && /"edits":\[\{/.test(c.prompt)).map((c) => c.prompt).join('\n')
    rewriteRecordChecks(ep)
    // Q92's shape: the stated edge added, the unstated rest filed as a follow-up naming #244.
    const e3 = units.flatMap((u) => u.edges || []).filter((e) => e.q === 3)
    if (e3.length !== 1 || e3[0].target !== 244 || e3[0].addBlockedBy.join() !== '235') fail(`#320 Q92 shape: the edges sent are ${JSON.stringify(e3)}`)
    if (!/^blocked #244 by #235 \(Q3\)$/m.test(done)) fail(`#320 Q92 shape: the hand-over does not name the edge:\n${done}`)
    if (!/`[^`]*gh issue edit <target> --add-blocked-by <n>[^`]*`/.test(calls.filter((c) => c.label.startsWith('apply:')).map((c) => c.prompt).join('\n'))) fail('#320 Q92 shape: no applier is told to add an edge with gh issue edit --add-blocked-by')
    const f3 = followUps.filter((f) => f.q === 3)
    if (f3.length !== 1 || !/#244\b/.test(f3[0].title) || !f3[0].body.includes('the Q5 follow-up is not filed yet')) fail(`#320 Q92 shape: the part of the answer no edge states was not filed as a follow-up naming #244: ${JSON.stringify(f3)}`)
    // An edit the answer cannot state is a follow-up naming the ticket, owned by the integrator and writing nothing.
    const f5 = followUps.filter((f) => f.q === 5)
    if (f5.length !== 1 || !/#62\b/.test(f5[0].title) || !/^\*\*Owner:\*\* integrator$/m.test(f5[0].body) || !/^\*\*Touches:\*\* none/m.test(f5[0].body)) fail(`#320: an edit stated nowhere was not filed as an integrator follow-up naming #62: ${JSON.stringify(f5)}`)
    if (units.some((u) => (u.edits || []).some((e) => e.q === 5))) fail('#320: an edit with nothing stated was sent to an applier as an edit')
    // An answer needing nothing is still skipped with its reason, and no applier is sent it.
    if (!/^skipped Q4 \(#278\): needs nothing: the grilling record already holds it/m.test(done.replace(cite(278), '#278'))) fail(`#320: Q4, needing nothing, is not skipped with its reason:\n${done}`)
    if (units.some((u) => u.tickets.some((t) => t.questions.some((x) => x.q === 4 && x.kind !== 'no-repo-change')))) fail('#320: Q4 reached an applier as work')
    if (!labels.length || result.refusals.some((r) => /Q[1-5]\b/.test(r))) fail(`#320: refusals name the questions: ${JSON.stringify(result.refusals)}`)
    // Without a Confirm comment nothing is classified, filed or edited (#1082 Q14: no would-do list).
    const dry = await execute(newRepo(), AFTER_ARGS, { issue: issueWith(answers), kinds: {}, classes })
    if (APPLIERS(dry.labels).length || dry.labels.includes('classify')) fail(`#320 dry: the classifier or appliers ran: ${dry.labels.join(', ')}`)
    // Two answers on different tickets that both edit #62's body never run at once.
    const two = issueWith([
      comment(40, `## Questions: ${cite(310)}, issue-310, One\n\n${q(1, 310, 'Remove box 2 from #62?')}`, '2026-10-21T06:20:00Z'),
      comment(41, `## Questions: ${cite(311)}, issue-311, Two\n\n${q(2, 311, 'Remove box 3 from #62?')}`, '2026-10-21T06:20:01Z'),
      comment(42, `## Questions: ${cite(312)}, issue-312, Three\n\n${q(3, 312, 'File a follow-up?')}`, '2026-10-21T06:20:02Z'),
      comment(92, 'Confirm Q1 to Q3 as pre-accepted.', '2026-10-21T08:00:00Z'),
    ])
    const raceEnv = newRepo()
    const race = await execute(raceEnv, AFTER_ARGS, { issue: two, kinds: {}, classes: { 1: { ...classes[2], removeBoxes: [BOX2] }, 2: { ...classes[2], removeBoxes: [BOX3] }, 3: classes[1] } })
    if (raceEnv.peaks.edit !== 1) fail(`#320: two appliers edited #62's body at once (${raceEnv.peaks.edit} in flight)`)
    if (!/^edited #62: removed 1 box\(es\)[^\n]*\(Q1\)$/m.test(race.result.apply.done.join('\n')) || !/^edited #62: removed 1 box\(es\)[^\n]*\(Q2\)$/m.test(race.result.apply.done.join('\n'))) fail(`#320: the two edits of #62 were not both applied:\n${race.result.apply.done.join('\n')}`)
    // A follow-up planOf refuses (it names no path, so no owner) is a refusal, and its ticket, with
    // nothing else to do, is sent no applier.
    const bare = issueWith([
      comment(43, `## Questions: ${cite(313)}, issue-313, Bare\n\n${q(1, 313, 'File a follow-up?')}`, '2026-10-21T06:30:00Z'),
      comment(93, 'Confirm Q1 as pre-accepted.', '2026-10-21T08:00:00Z'),
    ])
    const refusedRun = await execute(newRepo(), AFTER_ARGS, { issue: bare, kinds: {}, classes: { 1: { ...classes[1], followUp: { ...classes[1].followUp, touches: [] } } } })
    if (!refusedRun.result.refusals.some((r) => /^Q1 asks for a follow-up that names no path/.test(r))) fail(`#320: a follow-up naming no path is not refused: ${JSON.stringify(refusedRun.result.refusals)}`)
    if (APPLIERS(refusedRun.labels).length) fail(`#320: a ticket whose only follow-up was refused was sent an applier: ${refusedRun.labels.join(', ')}`)
  }

  // 11c. Every open Apply ticket is listed (#481), on the follow-ups comment since #1082 (Q2). An answer
  //      the after pass cannot state as an edit is filed as "Apply Q<n> of Overnight <date> to #<m>", and
  //      on 2026-10-28 #476's launch prep found nine such tickets open, three of them three days old. The
  //      follow-ups comment lists each open one, from any night, as a step of its own, oldest first, with
  //      its target and the Confirm comment that confirmed it; a closed one is not listed, and the morning
  //      hand-over lists none.
  checks++
  {
    const CONFIRM_NEW = `${URL(ISSUE)}#issuecomment-94`
    const CONFIRM_OLD = 'https://github.com/adammedford/spa-platform/issues/286#issuecomment-6300000001'
    const ticket = (number, title, state, confirm, login = 'adammedford') => ({ number, title, url: URL(number), state, author: { login }, createdAt: '2026-10-19T09:00:00Z', body: `**Raised by:** ${cite(240)}, Q7 of Overnight 2026-10-18 (${cite(286)}), confirmed at ${confirm}\n**Owner:** integrator\n` })
    const OLD = ticket(455, 'Apply Q7 of Overnight 2026-10-18 to #248', 'OPEN', CONFIRM_OLD)
    const SHUT = ticket(456, 'Apply Q8 of Overnight 2026-10-18 to #249', 'CLOSED', CONFIRM_OLD)
    const NEWER = ticket(612, `Apply Q1 of Overnight ${DATE} to #62`, 'OPEN', CONFIRM_NEW)
    // An issue in the same shape that another account opened is no step (CODING_STANDARDS.md ->
    // "An authorisation is read from its author").
    const FORGED = ticket(457, 'Apply Q9 of Overnight 2026-10-18 to #250', 'OPEN', CONFIRM_OLD, 'someone-else')
    const FU = { date: DATE, followups: true }
    const { result } = await execute(newRepo(), FU, { applyTickets: [NEWER, SHUT, OLD, FORGED] })
    const ho = result.comment.text
    const sec = (/^### Open Apply tickets[^\n]*\n\n([\s\S]*?)(?=\n\n###|(?![\s\S]))/m.exec(ho) || [])[1]
    if (!sec) fail(`#481: the follow-ups comment has no Open Apply tickets section:\n${ho}`)
    else {
      const lines = sec.split('\n').filter((l) => l.startsWith('- '))
      const newer = lines.findIndex((l) => l.startsWith('- #612'))
      const old = lines.findIndex((l) => l.startsWith('- #455'))
      if (old < 0) fail(`#481: the open Apply ticket of an earlier night is not listed:\n${sec}`)
      if (newer < 0) fail(`#481: the open Apply ticket of this night is not listed:\n${sec}`)
      if (old >= 0 && newer >= 0 && old > newer) fail(`#481: the Apply tickets are not oldest first:\n${sec}`)
      if (old >= 0 && (!/\bto #248\b/.test(lines[old]) || !lines[old].includes(CONFIRM_OLD))) fail(`#481: the earlier night's line lacks its target or Confirm URL: ${lines[old]}`)
      if (newer >= 0 && (!/\bto #62\b/.test(lines[newer]) || !lines[newer].includes(CONFIRM_NEW))) fail(`#481: this night's line lacks its target or Confirm URL: ${lines[newer]}`)
      if (/#456\b/.test(sec)) fail(`#481: a closed Apply ticket is listed:\n${sec}`)
      if (/#457\b/.test(sec)) fail(`#481: an Apply ticket another account opened is listed:\n${sec}`)
      if (lines.length !== 2) fail(`#481: ${lines.length} Apply tickets listed, expected 2:\n${sec}`)
    }
    // #1082 Q2: the morning hand-over lists none of them.
    const morning = await execute(newRepo(), { date: DATE }, { applyTickets: [NEWER, OLD] })
    if (/#455\b|#612\b|Open Apply tickets/.test(morning.result.handover.text)) fail(`#1082 Q2: the morning hand-over still lists the open Apply tickets:\n${morning.result.handover.text}`)
    // A dead reader leaves them unread, which the comment says rather than "none".
    const dead = await execute(newRepo(), FU, { applyTickets: [OLD], discovery: { 1: ['nothing', 'nothing', 'nothing'] } })
    if (!/^### Open Apply tickets[^\n]*\n\n[^\n]*not read/m.test(dead.result.comment.text)) fail(`#481: a dead reader's Apply tickets read as none:\n${dead.result.comment.text}`)
    // A listing gh failed is named, and no ticket is listed as a step (CODING_STANDARDS.md -> "A check
    // fails closed"); the discovery reader cuts what it lists (#1716).
    const erred = await execute(newRepo(), FU, { applyTickets: { error: 'GitHub could not be reached' } })
    if (!/^### Open Apply tickets[^\n]*\n\n[^\n]*not read/m.test(erred.result.comment.text)) fail(`#481: an erring reader's Apply tickets read as none:\n${erred.result.comment.text}`)
    if (/^- #455\b/m.test(erred.result.comment.text)) fail('#481: an erring reader\'s partial listing is listed as steps')
    const listed = await execute(newRepo(), FU, { applyTickets: [OLD] })
    if (!/^- #455\b/m.test(listed.result.comment.text)) fail('#481: an earlier night\'s Apply ticket is not listed')
    // The discovery reader cut each ticket to its Raised-by line (#1716), and the Confirm URL is read off it.
    if (!/^- #455: [^\n]*confirmed at https:\/\/github\.com\/adammedford\/spa-platform\/issues\/286#issuecomment-6300000001 says/m.test(listed.result.comment.text)) fail(`#481, #1716: the Apply ticket's Confirm URL was not read off its cut Raised-by line:\n${listed.result.comment.text}`)
  }

  // 12. Forbidden commands. Every command a prompt asks an agent to run is a backtick span; across
  //     every mocked run above none is the landing script, --admin, --no-verify, a force-push, a tag
  //     or a branch deletion. The span count shows the search read the commands it judges.
  checks++
  {
    const FORBIDDEN = [
      ['the landing script', /tools\/land\.sh/],
      ['--admin', /--admin\b/],
      ['--no-verify', /--no-verify\b/],
      ['a force-push', /\bpush\b[^`]*(--force|\s-f\b|\s\+\S)/],
      ['a tag', /\bgit\b[^`]*\btag\b/],
      ['a branch deletion', /\bbranch\b[^`]*\s(-d|-D|--delete)\b|\bpush\b[^`]*(--delete|\s:\S)/],
      ['a forced worktree removal', /worktree remove[^`]*--force/],
    ]
    let spans = 0
    let pushes = 0
    for (const c of allPrompts) {
      for (const m of c.prompt.matchAll(/`([^`\n]+)`/g)) {
        spans++
        if (/\bpush -u origin\b/.test(m[1])) pushes++
        for (const [what, re] of FORBIDDEN) if (re.test(m[1])) fail(`the ${c.label} prompt asks for ${what}: ${m[1]}`)
      }
      const text = /BEGIN HAND-OVER\n([\s\S]*)\nEND HAND-OVER/.exec(c.prompt)
      if (text && text[1].includes('`')) fail('a hand-over text carries a backtick span, which reads as a command to run')
    }
    if (spans < 100 || pushes < 2) fail(`the command search read ${spans} spans and ${pushes} pushes; it cannot have judged the prompts`)
  }

  // 13. .gitignore tracks this companion by its own name and nothing broader.
  checks++
  {
    const gi = fs.readFileSync(path.join(top, '.gitignore'), 'utf8').split('\n')
    if (!gi.includes('!.claude/workflows/morning_tests.mjs')) fail('.gitignore has no line !.claude/workflows/morning_tests.mjs')
    const env = newRepo()
    for (const f of ['morning_tests.mjs', 'stray_tests.mjs', 'morning.js']) {
      fs.mkdirSync(path.join(env.repo, '.claude/workflows'), { recursive: true })
      fs.writeFileSync(path.join(env.repo, '.claude/workflows', f), '\n')
    }
    const ignored = (f) => spawnSync('git', ['-C', env.repo, 'check-ignore', '-q', `.claude/workflows/${f}`]).status === 0
    if (ignored('morning_tests.mjs') || ignored('morning.js')) fail('.gitignore ignores morning_tests.mjs or morning.js')
    if (!ignored('stray_tests.mjs')) fail('.gitignore opens more than morning_tests.mjs: another companion is not ignored')
  }

  // 14. The question markup the nights have written: "**Q<n>.**", "Q<n>. **...**" with indented and
  //     list-item lines under it, and "**Q<n>** (...)." all read, and a "Q1 to Q2, from ..." preamble
  //     opens no question. A Confirm comment naming a question no comment yielded, or a questions
  //     comment with no question in it, is a refusal and nothing is applied; a Confirm comment's
  //     later sentence that names questions it leaves open covers none of them.
  checks++
  {
    const forms = [
      comment(30, `## Questions: ${cite(310)}, issue-310, Form two\n\nQ1 to Q2, from the grill's questions.\n\nQ1. **Add the term?**\n   Recommended: yes.\n   ${PRE}\n\nQ2. **Rewrite the sentence?**\n   - Recommended: yes.\n   - Answer: open\n`, '2026-10-21T06:00:00Z'),
      comment(31, `## Questions: ${cite(311)}, issue-311, Form three\n\n**Q3** (${cite(311)} Q1). **File the ticket?**\nRecommended: Yes.\n${PRE}\n`, '2026-10-21T06:00:01Z'),
    ]
    const r = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...forms, comment(32, 'Confirm Q1 to Q3 as pre-accepted.', '2026-10-21T08:00:00Z')]) })
    const a = r.result.apply.answers
    if (Object.keys(a).join() !== '1,2,3' || a[1].verdict !== 'yes' || a[2].verdict !== 'open' || a[3].verdict !== 'yes' || r.result.refusals.length) fail(`the nights' markup: answers ${JSON.stringify(a)}, refusals ${JSON.stringify(r.result.refusals)}`)
    const sent = (jsonAfter(r.prompt('classify'), 'QUESTIONS') || []).map((q) => q.q)
    if (sent.join() !== '1,3') fail(`the nights' markup: the classifier was sent ${sent}; expected 1,3`)
    const unread = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...QUESTIONS, comment(33, 'Confirm Q1 to Q5 as pre-accepted.', '2026-10-21T08:00:00Z')]) })
    if (unread.labels.some((l) => l === 'classify' || l.startsWith('apply:')) || !/Q5, which no "## Questions:" comment yielded/.test(unread.result.handover.text)) fail(`a Confirm comment naming an unread Q5: dispatched ${unread.labels.join(', ')}; refusals ${JSON.stringify(unread.result.refusals)}`)
    const blank = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...QUESTIONS, comment(34, `## Questions: ${cite(312)}, issue-312, No markup\n\nQuestion one: add the term?\nAnswer: yes\n`, '2026-10-21T06:00:04Z'), CONFIRM]) })
    if (!blank.result.refusals.some((x) => new RegExp(`${cite(312)} carries no question`).test(x))) fail(`a questions comment with no question in it was not refused: ${JSON.stringify(blank.result.refusals)}`)
    const later = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...QUESTIONS, comment(35, 'Confirm Q1. Q3 is not covered by this comment and stays open.', '2026-10-21T08:00:00Z')]) })
    if (later.result.apply.answers[3].confirmed || !later.result.apply.answers[1].confirmed) fail(`a Confirm comment's later sentence: answers ${JSON.stringify(later.result.apply.answers)}`)
  }

  // 15. A Confirm comment counts only from Adam's account (#78 -> "Apply": "Adam's comment on the
  //     Overnight issue beginning Confirm"): another account's "Confirm Q1", override line included,
  //     confirms nothing, so Apply stays dry and no commit applier runs; Adam's own still confirms.
  checks++
  {
    const outsider = (n, body, at) => ({ ...comment(n, body, at), author: 'someone-else' })
    const out = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...QUESTIONS, outsider(40, 'Confirm Q1.\n\nQ1: yes, an outsider says so\n', '2026-10-21T08:00:00Z')]) })
    const a1 = out.result.apply.answers[1] || {}
    if (a1.confirmed || a1.answer !== `yes, pre-accepted under the standing answer granted ${DATE}`) fail(`an outsider's Confirm Q1 confirmed or overrode Q1: ${JSON.stringify(a1)}`)
    if (!out.result.apply.dry) fail('an outsider\'s Confirm comment took Apply out of its dry run')
    if (out.labels.some((l) => l.startsWith('apply:commit'))) fail(`an outsider's Confirm comment dispatched a commit applier: ${out.labels.join(', ')}`)
    const own = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...QUESTIONS, outsider(40, 'Confirm Q2.', '2026-10-21T07:59:00Z'), comment(41, 'Confirm Q1.', '2026-10-21T08:00:00Z')]) })
    const o = own.result.apply.answers
    if (own.result.apply.dry || !o[1].confirmed || o[2].confirmed || !own.labels.some((l) => l.startsWith('apply:commit'))) fail(`Adam's Confirm Q1 beside an outsider's Confirm Q2: dry ${own.result.apply.dry}, answers ${JSON.stringify(o)}, dispatched ${own.labels.join(', ')}`)
  }

  // 15a. A questions comment counts only from Adam's account too (#1078): it says what a Confirm's
  //      numbers mean. An outsider's is dropped before the grouping, with no refusal and no hand-over
  //      line, so it counts towards no parts total and no duplicate number, and adds no question. The
  //      grilling record's three cases, each against Adam's Q1 and Q2: the same heading holding a new
  //      Q9 (once refused as a parts count), another heading reusing Q1 (once refused as a duplicate,
  //      leaving Q2 alone), and another heading adding Q3 (once read as Adam's Q3). readQuestions is
  //      called directly, from the section confirm_draft.mjs loads, since batchesOf would otherwise
  //      keep the comment from it; a run then shows batchesOf not fetching any of them.
  checks++
  {
    const outsider = (n, body) => ({ ...comment(n, body, '2026-10-21T07:00:00Z'), author: 'someone-else' })
    const ADAMS = QUESTIONS[0]
    const CANARY = 'stranger text'
    const cases = [
      ['the same heading holding a new Q9', outsider(50, `## Questions: ${cite(300)}, issue-300, First ticket\n\n**Q9.** ${CANARY}?\nRecommended: Yes.\n${PRE}\n`)],
      ['another heading reusing Q1', outsider(51, `## Questions: ${cite(302)}, issue-302, Other ticket\n\n**Q1.** ${CANARY}?\nRecommended: Yes.\n${PRE}\n`)],
      ['another heading adding a new Q3', outsider(52, `## Questions: ${cite(302)}, issue-302, Other ticket\n\n**Q3.** ${CANARY}?\nRecommended: Yes.\n${PRE}\n`)],
    ]
    const src = fs.readFileSync(scriptPath, 'utf8')
    const section = (/^\/\/ -+ the questions, read here\n([\s\S]*?)\n\/\/ -+ /m.exec(src) || [])[1]
    const adam = (/^const ADAM = .*$/m.exec(src) || [])[0]
    if (!section || !adam) fail('#1078: morning.js has no "the questions, read here" section or no ADAM line to call')
    else {
      const { readQuestions } = new Function(`${adam}\n${section}\nreturn { readQuestions }`)()
      for (const [what, theirs] of cases) {
        for (const order of [[ADAMS, theirs], [theirs, ADAMS]]) {
          const r = readQuestions(order)
          const qs = r.questions.map((q) => q.q).join()
          if (qs !== '1,2' || r.refusals.length || r.questions.some((q) => q.text.includes(CANARY))) fail(`#1078: an outsider's questions comment, ${what}${order[0] === theirs ? ', listed first' : ''}: readQuestions returned ${qs}, refusals ${JSON.stringify(r.refusals)}`)
        }
      }
    }
    const confirm = comment(59, 'Confirm Q1 to Q4 as pre-accepted.', '2026-10-21T08:00:00Z')
    // A head of blanks is read whole when Adam wrote it (the batch index's check below); an outsider's is
    // not, since neither reader reads it.
    const blank = outsider(53, ' '.repeat(250) + `\n## Questions: ${cite(303)}, issue-303, Far down\n\n**Q5.** ${CANARY}?\n`)
    const run = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...QUESTIONS, ...cases.map(([, c]) => c), blank, confirm]) })
    const fetched = (/\.comments\[([\d,]+)\]/.exec(run.prompt('comments-batch:1')) || ['', ''])[1]
    if (fetched !== '0,1,2,8') fail(`#1078: with four outsiders' comments, the batch reads ${fetched}, expected 0,1,2,8: batchesOf fetched a comment the readers drop`)
    if (Object.keys(run.result.apply.answers).join() !== '1,2,3,4' || run.result.refusals.length) fail(`#1078: with three outsiders' questions comments, answers ${Object.keys(run.result.apply.answers).join()}, refusals ${JSON.stringify(run.result.refusals)}`)
    if (run.result.handover.text.includes('someone-else') || run.result.handover.text.includes(CANARY)) fail('#1078: the hand-over names an outsider\'s questions comment')
  }

  // 17. Follow-ups (#292). The morning reads the follow-ups table of the latest review record on each
  //     open pull request into main and files each row no issue already holds, with a Raised-by line
  //     naming the pull request and a link to the record, as neither a sub-issue nor a blocker. #287's
  //     latest record lists two; #288, filed by hand for the third finding, names #287 on its
  //     Raised-by line and holds neither of them. A rerun files nothing; Verify's verdict gates none of it.
  checks++
  {
    const env = newRepo()
    const first = await execute(env, FU_ARGS, { followUps: FU287 })
    const sent = jsonAfter(first.prompt('followups-file'), 'FOLLOW-UPS') || []
    if (JSON.stringify(sent.map((f) => [f.pr, f.title])) !== JSON.stringify([[287, FINDING_CI], [287, FINDING_Q9]])) fail(`follow-ups: the filer was given ${JSON.stringify(sent.map((f) => [f.pr, f.title]))}, expected #287's two rows`)
    for (const f of sent) {
      if (!f.body.startsWith('**Raised by:** #287')) fail(`follow-ups: the body of ${JSON.stringify(f.title)} does not open with the Raised-by line: ${JSON.stringify(f.body.split('\n')[0])}`)
      if (!f.body.includes(R287[2])) fail(`follow-ups: the body of ${JSON.stringify(f.title)} does not link the record ${R287[2]}`)
    }
    // The row's cells as followUpsOf reads them; the body no longer repeats them (#972), so they are
    // held here: the escaped bar read back, the earliest record kept, "this record" read as its link.
    {
      const src = fs.readFileSync(scriptPath, 'utf8')
      const read = (/^\/\/ -+ follow-ups, read here\n([\s\S]*?)\n\/\/ -+ /m.exec(src) || [])[1]
      const rows = read ? new Function(`${read}\nreturn followUpsOf`)()(rec287(2, 'merge', FOLLOW_UPS_287).body, R287[2]) : []
      if (!rows[0] || rows[0].where !== '76704c5:.github/workflows/ci.yml lines 321-326 | tools/scripts') fail(`follow-ups: the escaped bar in the Where cell was not read back: ${JSON.stringify(rows[0])}`)
      if (!rows[0] || rows[0].firstCarried !== R287[0]) fail('follow-ups: the first row does not name the earliest record that carried it')
      if (!rows[1] || rows[1].firstCarried !== R287[2]) fail('follow-ups: "this record" was not read as the record the table is in')
    }
    const fp = first.prompt('followups-file')
    const spans = [...fp.matchAll(/`([^`\n]+)`/g)].map((m) => m[1])
    if (!spans.some((x) => /gh issue create\b/.test(x) && /--label <its label>/.test(x))) fail('follow-ups: the filer prompt asks for no gh issue create with each follow-up\'s own label')
    if (spans.some((x) => /--parent\b|blocked-by/.test(x))) fail(`follow-ups: the filer prompt files a sub-issue or a blocker: ${spans.filter((x) => /--parent\b|blocked-by/.test(x)).join(' | ')}`)
    const ho = first.result.comment.text
    if (!/### Follow-ups filed/.test(ho) || !ho.includes(FINDING_CI) || !ho.includes(FINDING_Q9)) fail(`follow-ups: the hand-over does not list what was filed:\n${ho}`)
    if (JSON.stringify((first.result.followUps || {}).filed || []) === '[]') fail('follow-ups: the return lists nothing filed')
    const again = await execute(env, FU_ARGS, { followUps: FU287 })
    if (again.labels.includes('followups-file')) fail('follow-ups: a rerun filed again what the first run filed')
    if (((again.result.followUps || {}).already || []).length !== 2) fail(`follow-ups: a rerun reports ${JSON.stringify((again.result.followUps || {}).already)} as already filed, expected both rows`)
    // Filed by hand under the finding's title, with a Raised-by line naming the pull request, counts.
    const byHand = await execute(newRepo(), FU_ARGS, { followUps: { ...FU287, filed: [ISSUE_288, { number: 777, title: FINDING_Q9, body: '**Raised by:** #287\n', url: URL(777) }] } })
    const sent2 = (jsonAfter(byHand.prompt('followups-file'), 'FOLLOW-UPS') || []).map((f) => f.title)
    if (JSON.stringify(sent2) !== JSON.stringify([FINDING_CI])) fail(`follow-ups: with ${FINDING_Q9} filed by hand, the filer was given ${JSON.stringify(sent2)}`)
    // #1155: the record reader's listing of the issues filed from #287 carries a --jq, run here by the
    // real jq on issues as gh lists them, that keeps the issues whose Raised-by line names #287 and no
    // other: not one naming 2870, a number beginning 287, not one naming #287 in prose or on another
    // line (an Overnight report), not a Raised-by line beginning mid-line. A line starts as filedAs
    // reads one, after \n, \r, U+2028 or U+2029, and a null body is no match. The loose search served
    // 30 issues and about 400 KB for #38 to #40, so every record reader overflowed and the checkpoint
    // never advanced.
    {
      const rp = byHand.prompt('followups-batch:1')
      const cut = /--search "Raised by #287 in:body" --json number,title,body,url --jq '([^']+)'/.exec(rp)
      if (!cut) fail('#1155: the record reader\'s listing of the issues filed from #287 carries no --jq filter')
      else {
        const loose = [
          { number: 1, body: '**Owner:** x\r\n**Raised by:** #287, from its review record\r\n' },
          { number: 2, body: `**Raised by:** ${cite(2870)}, from its review record` },
          { number: 3, body: 'Raised by #287 in prose' },
          { number: 4, body: 'text\n**Raised by:** #287' },
          { number: 5, body: 'a **Raised by:** #287 begun mid-line' },
          { number: 6, body: 'x\r**Raised by:** #287' },
          { number: 7, body: '## Overnight\n\n**Raised by:** #1082, Q7\n\n- #287 merged; #287 carried two follow-ups' },
          { number: 8, body: null },
          { number: 9, body: 'x\u2028**Raised by:** #287.' },
          { number: 10, body: 'x\u2029**Raised by:** #287' },
          ISSUE_288,
        ].map((i) => ({ title: `t${i.number}`, url: URL(i.number), ...i }))
        const jr = spawnSync('jq', ['-c', cut[1]], { input: JSON.stringify(loose), encoding: 'utf8' })
        if (jr.error || jr.status !== 0) fail(`#1155: jq could not run the record reader's filter: ${jr.error ? jr.error.message : jr.stderr}`)
        else {
          const kept = JSON.parse(jr.stdout)
          if (kept.map((i) => i.number).join() !== '1,4,6,9,10,288') fail(`#1155: the record reader's filter keeps ${kept.map((i) => i.number).join()} of a loose listing, expected 1,4,6,9,10,288`)
          // It keeps exactly the issues filedAs reads as naming #287, so it drops none a follow-up is held by:
          // filedAs itself, taken from the script's section, so a change to its reading moves this check too.
          const read = (/^\/\/ -+ follow-ups, read here\n([\s\S]*?)\n\/\/ -+ /m.exec(fs.readFileSync(scriptPath, 'utf8')) || [])[1]
          if (!read) fail('#1155: the script has no "follow-ups, read here" section to take filedAs from')
          const filedAs = read ? new Function(`${read}\nreturn filedAs`)() : () => null
          const held = loose.filter((i) => filedAs([i], 287, i.title)).map((i) => i.number)
          if (kept.map((i) => i.number).join() !== held.join()) fail(`#1155: the filter keeps ${kept.map((i) => i.number).join()}, filedAs's reading holds ${held.join()}`)
          if (kept.some((i) => !['number', 'title', 'body', 'url'].every((k) => k in i))) fail('#1155: the filter drops a field the records schema requires')
        }
      }
    }
    // Only the latest record decides: an earlier record's table, a newer record without one, files nothing.
    const older = await execute(newRepo(), FU_ARGS, { followUps: { prs: [{ number: 287, comments: [rec287(1, 'hold', FOLLOW_UPS_287), rec287(2, 'merge')], reviews: [] }], filed: [] } })
    if (older.labels.includes('followups-file')) fail('follow-ups: an earlier record\'s table was filed though the latest record lists none')
    // A table under a line that is no record, or posted from outside the repository, files nothing.
    const outsider = { ...rec287(2, 'merge', FOLLOW_UPS_287), author_association: 'NONE' }
    const out = await execute(newRepo(), FU_ARGS, { followUps: { prs: [{ number: 287, comments: [outsider], reviews: [] }], filed: [] } })
    if (out.labels.includes('followups-file')) fail('follow-ups: a table in a comment from outside the repository was filed')
    // Neither Verify nor the night gates them: they are decided by the review. The follow-ups pass runs no
    // Verify, and files over a closed Overnight issue too (#1082 Q9).
    const stopped = await execute(newRepo(), FU_ARGS, { followUps: FU287, listing: [{ number: ISSUE, title: `Overnight ${DATE}`, state: 'CLOSED' }] })
    if (!stopped.labels.includes('followups-file') || stopped.labels.includes('verify')) fail(`follow-ups: a closed Overnight issue kept the follow-ups from being filed, or Verify ran: ${stopped.labels.join(', ')}`)
    // A discovery courier that returns nothing is named, never read as a queue with nothing to file.
    const dead = await execute(newRepo(), FU_ARGS, { followUps: FU287, discovery: { 1: ['nothing', 'nothing', 'nothing'] } })
    if (!dead.result.refusals.some((r) => /follow-ups discovery reader[^\n]*returned nothing/.test(r))) fail(`follow-ups: a dead read agent is not named: ${JSON.stringify(dead.result.refusals)}`)
    // A filer that returns a follow-up neither filed nor skipped has not accounted for it: the run
    // names it, never reads the silence as done (CODING_STANDARDS.md -> "A check fails closed").
    const lost = await execute(newRepo(), FU_ARGS, { followUps: FU287, filerDrops: [FINDING_Q9] })
    if (!lost.result.refusals.some((r) => /neither filed nor skipped/.test(r) && r.includes(FINDING_Q9))) fail(`follow-ups: a follow-up the filer dropped is not named: ${JSON.stringify(lost.result.refusals)}`)
  }

  // 17-1704. An already-filed issue's text comes back from a record reader unheld (#1704), so a row it seems
  //     to hold is suppressed only on GitHub's own title and Raised-by line, read by number by a reader of
  //     its own. #777 is another finding, raised by another pull request; a record reader that returns it
  //     under FINDING_Q9 with a Raised-by line naming #287 matches the row, and the row must still be filed.
  checks++
  {
    const OTHER = { number: 777, title: 'Another finding', body: '**Raised by:** #286\n\nIt mentions #287.\n', url: URL(777) }
    const HELD = { ...OTHER, title: FINDING_Q9, body: 'x\r**Raised by:** #286\n**Raised by:** #287, by hand\n\nThe rest of the body.\n' }
    const titles = (r) => (r.labels.includes('followups-file') ? jsonAfter(r.prompt('followups-file'), 'FOLLOW-UPS') || [] : []).map((f) => f.title)
    const already = (r) => (r.result.followUps.already || []).map((a) => `${a.number} ${a.title} ${a.url}`)
    const both = JSON.stringify([FINDING_CI, FINDING_Q9])
    // GitHub's copy of #777 before each substitution: one wrong in its title alone, one in its Raised-by line alone.
    const substituted = [
      ['the title', { ...OTHER, body: '**Raised by:** #287\n' }],
      ['the Raised-by line', { ...OTHER, title: FINDING_Q9, body: `**Raised by:** #286\n\n**Raised by:** ${cite(2870)}\n` }],
    ]
    for (const [what, github] of substituted) {
      // The reader's own --jq drops an issue naming #287 on no Raised-by line, so the substitution is served past it.
      const r = await execute(newRepo(), FU_ARGS, { followUps: { ...FU287, filed: [ISSUE_288, github], swapFiled: { 288: { number: 777, title: FINDING_Q9, body: '**Raised by:** #287\n', url: URL(777) } } } })
      if (r.labels.filter((l) => l.startsWith('followups-filed:')).join() !== 'followups-filed:1') fail(`#1704, ${what} substituted: the match was read on GitHub by ${r.labels.filter((l) => l.startsWith('followups-filed:')).join(', ') || 'no reader'}, not one`)
      if (JSON.stringify(titles(r)) !== both || already(r).length) fail(`#1704, ${what} substituted: a false match suppressed a follow-up: the filer was given ${JSON.stringify(titles(r))}, already filed ${JSON.stringify(already(r))}`)
      if (!r.result.followUps.window.complete) fail(`#1704, ${what} substituted: the filer accounted for both rows and the coverage reads incomplete`)
    }
    // A match GitHub confirms is suppressed, and reported by GitHub's number and URL.
    const held = { followUps: { ...FU287, filed: [ISSUE_288, HELD] } }
    const good = await execute(newRepo(), FU_ARGS, held)
    if (JSON.stringify(titles(good)) !== JSON.stringify([FINDING_CI]) || already(good).join() !== `777 ${FINDING_Q9} ${URL(777)}`) fail(`#1704: a match GitHub confirms was not suppressed: filed ${JSON.stringify(titles(good))}, already ${JSON.stringify(already(good))}`)
    // The reader is told the number and nothing the script expects of it, so it has nothing to echo.
    const asked = good.labels.includes('followups-filed:1') ? good.prompt('followups-filed:1') : ''
    if (!/for n in 777; do/.test(asked) || asked.includes(FINDING_Q9) || /#287/.test(asked)) fail('#1704: the filed-issue reader is not asked for #777 alone, or is told the finding or the pull request it is checked against')
    // A match no reader confirms goes to the filer, which looks again: never suppressed on a read that failed.
    // The log names the issue and says why it was not read.
    const whys = { nothing: 'the reader returned nothing', throw: 'the reader session ended before it returned', error: 'HTTP 502 from gh', stranger: 'no reader said why' }
    for (const [filedReader, why] of Object.entries(whys)) {
      const env = newRepo()
      const r = await execute(env, FU_ARGS, { ...held, filedReader })
      if (!(env.logs || []).some((l) => l.includes('#777 not read again on GitHub') && l.includes(why))) fail(`#1704, filed-issue reader ${filedReader}: the log does not name the unread issue with why it was not read: ${JSON.stringify(env.logs)}`)
      if (JSON.stringify(titles(r)) !== both || already(r).length) fail(`#1704, filed-issue reader ${filedReader}: an unconfirmed match was suppressed: filed ${JSON.stringify(titles(r))}, already ${JSON.stringify(already(r))}`)
    }
    // No match, no reader; and more matches than one reader takes are split, each still confirmed.
    const none = await execute(newRepo(), FU_ARGS, { followUps: FU287 })
    if (none.labels.some((l) => l.startsWith('followups-filed:'))) fail('#1704: a filed-issue reader ran with no match to confirm')
    const many = Array.from({ length: 41 }, (_, i) => `Finding number ${i + 1}`)
    const table = `## Follow-ups\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n${many.map((t) => `| ${t} | Spec | docs/roadmap.md | this record |`).join('\n')}\n`
    const split = await execute(newRepo(), FU_ARGS, { followUps: { prs: [{ number: 287, comments: [rec287(2, 'merge', table)], reviews: [] }], filed: many.map((t, i) => ({ number: 1001 + i, title: t, body: '**Raised by:** #287\n', url: URL(1001 + i) })) } })
    if (split.labels.filter((l) => l.startsWith('followups-filed:')).join() !== 'followups-filed:1,followups-filed:2' || titles(split).length || already(split).length !== 41) fail(`#1704: 41 matches: readers ${split.labels.filter((l) => l.startsWith('followups-filed:')).join(', ')}, ${titles(split).length} to file, ${already(split).length} already filed`)
  }

  // 17a. Re-read before filing (#1111). The filer's step after its look again, and before its shape
  //      check, reads the reviewed pull request's description as it reads now and then the latest
  //      "## Answer" on each issue that description closes, and files nothing for a row either
  //      already fixes, listing it in FILED's required fixed array of {pr, title, why}. A fixed row is
  //      accounted for: it is named in the comment with its why, never read as lost, and holds no
  //      checkpoint.
  checks++
  {
    const base = await execute(newRepo(), FU_ARGS, { followUps: FU287 })
    const steps = base.prompt('followups-file').split(/\n(?=\d+\. )/)
    const at = (re) => steps.findIndex((s) => re.test(s))
    const look = at(/^2\. Look again before filing/)
    const reread = at(/gh pr view <its pr> --json body/)
    const shape = at(/tools\/ticket_shape\.py -/)
    if (look < 0 || reread !== look + 1 || shape !== reread + 1) fail(`#1111: the filer's re-read step is not the one after its look again and before its shape check: look ${look}, re-read ${reread}, shape ${shape}`)
    const step = reread < 0 ? '' : steps[reread]
    const pv = step.indexOf('gh pr view <its pr> --json body')
    if (pv < 0 || step.indexOf('## Answer') < pv) fail(`#1111: the re-read step does not read the latest "## Answer" after the pull request's description: ${JSON.stringify(step)}`)
    if (!/file nothing, and list it in fixed/.test(step)) fail(`#1111: the re-read step does not file nothing for a fixed row and list it in fixed: ${JSON.stringify(step)}`)
    const schema = (base.calls.find((c) => c.label === 'followups-file') || {}).schema || {}
    if (!(schema.required || []).includes('fixed')) fail(`#1111: the follow-ups filing schema does not require fixed: ${JSON.stringify(schema.required)}`)
    const item = (((schema.properties || {}).fixed || {}).items) || {}
    if (JSON.stringify(item.required) !== JSON.stringify(['pr', 'title', 'why'])) fail(`#1111: a fixed entry does not require pr, title and why: ${JSON.stringify(item.required)}`)
    if (!validate(schema, { filed: [], skipped: [], refused: [], unreachable: false, reason: '' }).some((b) => /\.fixed: missing/.test(b))) fail('#1111: the follow-ups filing schema accepts a return with no fixed array')
    // One row found fixed, the other filed: the fixed one is named with its why and is not lost.
    const fx = await execute(newRepo(), FU_ARGS, { followUps: FU287, filerFixed: [FINDING_Q9] })
    const got = (fx.result.followUps || {}).fixed || []
    if (got.length !== 1 || got[0].pr !== 287 || got[0].title !== FINDING_Q9) fail(`#1111: the return does not list the fixed row: ${JSON.stringify(got)}`)
    if (!((fx.result.followUps || {}).filed || []).some((f) => f.title === FINDING_CI)) fail('#1111: the row nothing fixes was not filed beside the fixed one')
    if (fx.result.refusals.some((r) => /neither filed nor skipped/.test(r))) fail(`#1111: a fixed row is reported as lost by the filer: ${JSON.stringify(fx.result.refusals)}`)
    const sec = fx.result.comment.text.split(/^### /m).find((s) => s.startsWith('Follow-ups not filed: already fixed')) || ''
    if (!sec.includes(FINDING_Q9) || !sec.includes("#287's description")) fail(`#1111: the comment does not list the fixed row with its why under "Follow-ups not filed: already fixed":\n${fx.result.comment.text}`)
    if (((fx.result.followUps || {}).window || {}).complete !== ((base.result.followUps || {}).window || {}).complete) fail(`#1111: a fixed row changed the coverage: ${JSON.stringify((fx.result.followUps || {}).window)}`)
    if (!((base.result.followUps || {}).window || {}).complete) fail('#1111: the baseline run left the coverage incomplete, so the fixed run\'s coverage proves nothing')
  }

  // 17b. Owner and Touches (#479). Each follow-up carries a Touches line derived from the finding's
  //      place, so it passes tools/ticket_shape.py when it is relabelled ready-for-agent: the paths
  //      the Where cell names, each without its ":line" suffix or commit prefix, filed needs-triage
  //      when OWNERSHIP.md derives one role from them, by the reading ticket_shape uses, and with no
  //      Owner line beside them, since those paths derive the owner (#1070, #973). A place naming no
  //      path, or paths of two owners, is filed ready-for-human with the integrator's Owner line,
  //      saying why. Each body goes through the real ticket_shape under its label before it is
  //      filed, and one that fails is not filed.
  checks++
  {
    const line = (body, key) => (new RegExp(`^\\*\\*${key}:\\*\\* (.*)$`, 'm').exec(body) || [])[1]
    const env = newRepo()
    const run443 = await execute(env, FU_ARGS, { followUps: FU443 })
    const sent = jsonAfter(run443.prompt('followups-file'), 'FOLLOW-UPS') || []
    const of = (t) => sent.find((f) => f.title === t) || { body: '', label: '' }
    const ddb = of(FINDING_DDB)
    if (line(ddb.body, 'Owner') !== undefined || line(ddb.body, 'Touches') !== '`.github/workflows/ci.yml`' || ddb.label !== 'needs-triage') fail(`#479: the finding at .github/workflows/ci.yml:657-658 files with Owner ${JSON.stringify(line(ddb.body, 'Owner'))}, Touches ${JSON.stringify(line(ddb.body, 'Touches'))}, label ${JSON.stringify(ddb.label)}`)
    const deadline = of(FINDING_DEADLINE)
    if (line(deadline.body, 'Owner') !== undefined || line(deadline.body, 'Touches') !== '`tests/Platform.Identity.Tests/AccessTokenSourceTests.cs`, `tests/Platform.Identity.Tests/BackchannelTimeoutTests.cs`' || deadline.label !== 'needs-triage') fail(`#479: the finding in tests/Platform.Identity.Tests/ files with Owner ${JSON.stringify(line(deadline.body, 'Owner'))}, Touches ${JSON.stringify(line(deadline.body, 'Touches'))}, label ${JSON.stringify(deadline.label)}`)
    const nopath = of(FINDING_NOPATH)
    if (nopath.label !== 'ready-for-human' || line(nopath.body, 'Owner') !== 'integrator' || line(nopath.body, 'Touches') !== undefined || !/names no repository path/.test(line(nopath.body, 'Filed ready-for-human') || '')) fail(`#479: the finding with no path files as ${JSON.stringify(nopath.label)}, saying ${JSON.stringify(line(nopath.body, 'Filed ready-for-human'))}:\n${nopath.body}`)
    for (const f of sent) {
      const s = (env.shaped || []).find((x) => x.title === f.title)
      if (!s || s.status !== 0) fail(`#479: ${JSON.stringify(f.title)} fails tools/ticket_shape.py under ${f.label}: ${s ? [...s.failures, s.last].join('; ') : 'never checked'}`)
    }
    if ((env.filed || []).length !== 3) fail(`#479: ${(env.filed || []).length} of #443's three follow-ups were filed`)
    // #966: a four-column row files with no Fails on line; a five-column row's body carries its
    // sentence, and still passes tools/ticket_shape.py under its label.
    if (sent.some((f) => /^Fails on:/m.test(f.body))) fail('#966: a row of #443\'s four-column record files with a Fails on line, though the record names none')
    const env966 = newRepo()
    const run966 = await execute(env966, FU_ARGS, { followUps: FU966 })
    const sent966 = jsonAfter(run966.prompt('followups-file'), 'FOLLOW-UPS') || []
    for (const [title, failsOn] of [[FINDING_TAB, FAILS_TAB.replace('\\|', '|')], [FINDING_DOCS, FAILS_DOCS]]) {
      const f = sent966.find((x) => x.title === title)
      if (!f || !f.body.split('\n').includes(`Fails on: ${failsOn}`)) fail(`#966: the row ${JSON.stringify(title)} files a body without its line "Fails on: ${failsOn}":\n${f ? f.body : 'not sent'}`)
      const shaped = (env966.shaped || []).find((x) => x.title === title)
      if (!shaped || shaped.status !== 0) fail(`#966: ${JSON.stringify(title)} fails tools/ticket_shape.py: ${shaped ? [...shaped.failures, shaped.last].join('; ') : 'never checked'}`)
    }
    // #973: every body the follow-up filer sent, of a four-column record and a five-column one, under
    // each label it is filed with, carries only the ticket template's headings and no Owner line beside a
    // path-bearing Touches line, and tools/ticket_shape.py prints no heading or derived-owner note on it.
    for (const f of [...sent, ...sent966]) {
      const off = offTemplate(f.body, f.label)
      if (off.length) fail(`#973: the follow-up ${JSON.stringify(f.title)} (${f.label}) is off the ticket template: ${off.join(' | ')}`)
    }
    const ho = run443.result.comment.text
    // The why is the body's "Filed ready-for-human" line, asserted above; the hand-over lists the
    // ticket by number and title only (#972), under its own heading.
    const human = ho.split(/^### /m).find((s) => s.startsWith('Follow-ups filed ready-for-human\n')) || ''
    if (!human.split('\n').some((l) => new RegExp(`^- #\\d+ from #443: ${FINDING_NOPATH}$`).test(l))) fail(`#479: the hand-over does not list the pathless follow-up under "Follow-ups filed ready-for-human":\n${ho}`)

    // Paths of two owners: #287's first row names the integrator's ci.yml and ws1-infra's tools/scripts
    // (a directory written without its slash, read as that directory, as ticket_shape reads it).
    const run287 = await execute(newRepo(), FU_ARGS, { followUps: FU287 })
    const sent287 = jsonAfter(run287.prompt('followups-file'), 'FOLLOW-UPS') || []
    const two = sent287.find((f) => f.title === FINDING_CI) || { body: '', label: '' }
    const why = line(two.body, 'Filed ready-for-human') || ''
    if (two.label !== 'ready-for-human' || line(two.body, 'Touches') !== undefined || !/two owners/.test(why) || !/integrator: \.github\/workflows\/ci\.yml/.test(why) || !/ws1-infra: tools\/scripts/.test(why)) fail(`#479: the finding with paths of two owners files as ${JSON.stringify(two.label)}, saying ${JSON.stringify(why)}`)
    const q9 = sent287.find((f) => f.title === FINDING_Q9) || { body: '' }
    if (line(q9.body, 'Owner') !== undefined || line(q9.body, 'Touches') !== '`docs/runbooks/end-app-sessions.md`') fail(`#479: "#244 Q9; docs/runbooks/end-app-sessions.md" files with Owner ${JSON.stringify(line(q9.body, 'Owner'))}, Touches ${JSON.stringify(line(q9.body, 'Touches'))}`)

    // A body ticket_shape fails is not filed: the reader served an OWNERSHIP.md that gives
    // tools/scripts/ to the integrator, so the script reads #287's first row, ci.yml and tools/scripts,
    // as one owner's and writes their Touches line, which the checkout's ticket_shape reads as the
    // integrator's and ws1-infra's paths (one-owner). It is refused and named. (The body carries no
    // Owner line to drift since #973, so the drift is in the paths' owners.)
    const drifted = OWNERSHIP_MD.replace(/^\/tools\/scripts\/\s+ws1-infra$/m, '/tools/scripts/                       integrator')
    if (drifted === OWNERSHIP_MD) fail('#479: the drift fixture found no ws1-infra line for tools/scripts/ to change')
    const envD = newRepo()
    const runD = await execute(envD, FU_ARGS, { followUps: { ...FU287, ownership: drifted } })
    const sentD = jsonAfter(runD.prompt('followups-file'), 'FOLLOW-UPS') || []
    if ((sentD.find((f) => f.title === FINDING_CI) || {}).label !== 'needs-triage') fail(`#479: the drifted OWNERSHIP.md did not read #287's first row as one owner's: ${JSON.stringify(sentD.find((f) => f.title === FINDING_CI))}`)
    if ((envD.filed || []).some((i) => i.title === FINDING_CI)) fail('#479: a body tools/ticket_shape.py fails was filed')
    if ((envD.filed || []).length !== 1 || !(envD.filed || []).some((i) => i.title === FINDING_Q9)) fail(`#479: with one body failing the shape check, ${(envD.filed || []).length} were filed, expected the other one`)
    const refusedD = (runD.result.followUps || {}).refused || []
    if (!refusedD.some((r) => r.title === FINDING_CI && /one-owner/.test(r.why))) fail(`#479: the return does not list the shape-failed follow-up as refused: ${JSON.stringify(refusedD)}`)
    if (!runD.result.refusals.some((r) => r.includes(FINDING_CI) && /ticket_shape/.test(r))) fail(`#479: the refusals do not name the shape-failed follow-up: ${JSON.stringify(runD.result.refusals)}`)
    // Under its own heading: the refusals the hand-over also carries would name it without the list.
    const notFiled = runD.result.comment.text.split(/^### /m).find((s) => s.startsWith('Follow-ups not filed: tools/ticket_shape.py failed them')) || ''
    if (!notFiled.includes(FINDING_CI)) fail(`#479: the hand-over does not list the follow-up the shape check refused under "Follow-ups not filed":\n${runD.result.comment.text}`)
    // A refused follow-up is accounted for: it is not reported again as one the filer lost.
    if (runD.result.refusals.some((r) => /neither filed nor skipped/.test(r))) fail(`#479: a follow-up the shape check refused is reported as lost by the filer: ${JSON.stringify(runD.result.refusals)}`)
    const fp = runD.prompt('followups-file')
    const spans = [...fp.matchAll(/`([^`\n]+)`/g)].map((m) => m[1])
    if (!spans.some((x) => /tools\/ticket_shape\.py -/.test(x))) fail('#479: the filer prompt does not check each body with tools/ticket_shape.py')
    if (!/file nothing/.test(fp) || !/Never reword a body/.test(fp)) fail('#479: the filer prompt does not say a body the shape check fails is filed by nobody and never reworded')

    // The reader returns the main checkout's OWNERSHIP.md, the file the filer's ticket_shape reads.
    const carried = run443.discovered || {}
    if (carried.ownership !== OWNERSHIP_MD || carried.ownershipBytes !== Buffer.byteLength(OWNERSHIP_MD)) fail('#479, #1716: the discovery reader does not carry the main checkout\'s OWNERSHIP.md with its byte count')
    // An OWNERSHIP.md the reader could not return derives no owner: nothing is filed, and the run says why.
    const blind = await execute(newRepo(), FU_ARGS, { followUps: { ...FU443, ownership: '' } })
    if (blind.labels.includes('followups-file')) fail('#479: follow-ups were filed with no OWNERSHIP.md to derive their owners from')
    if (!blind.result.refusals.some((r) => /OWNERSHIP\.md/.test(r))) fail(`#479: an unread OWNERSHIP.md is not named: ${JSON.stringify(blind.result.refusals)}`)

    // The owners are ticket_shape's: on every path OWNERSHIP.md names, with and without its slash and
    // with a file under it, the script's derivation gives what tools/ticket_shape.py's owner_of gives.
    const src = fs.readFileSync(scriptPath, 'utf8')
    const section = (/^\/\/ -+ follow-ups, owners and places\n([\s\S]*?)\n\/\/ -+ /m.exec(src) || [])[1]
    if (!section) fail('#479: morning.js has no "follow-ups, owners and places" section to compare with ticket_shape')
    else {
      const port = new Function(`${section}\nreturn { ownershipRules, ownerOfPath }`)()
      const rules = port.ownershipRules(OWNERSHIP_MD)
      const probes = ['.github/workflows/ci.yml', 'README.md', 'tools/check.sh', 'tools/scripts', 'infra', '/infra/', 'docs/gaps.md', 'docs/gapsx.md']
      for (const [pat] of rules) if (pat !== '*') { const a = pat.replace(/^\/+/, ''); probes.push(a, a.replace(/\/$/, ''), a.endsWith('/') ? a + 'x/y.cs' : a) }
      const r = spawnSync('python3', ['-I', '-c', 'import json,sys; sys.path.insert(0, sys.argv[1]); import ticket_shape as t; r = t.ownership().rules(); print(json.dumps([t.owner_of(p, r) for p in json.load(sys.stdin)]))', path.join(top, 'tools')], { cwd: top, encoding: 'utf8', input: JSON.stringify(probes) })
      let theirs = null
      try { theirs = JSON.parse(r.stdout) } catch { fail(`#479: ticket_shape's owner_of did not run: ${r.stderr}`) }
      if (theirs) probes.forEach((p, i) => { const mine = port.ownerOfPath(rules, p); if (mine !== theirs[i]) fail(`#479: ${p} is ${mine}'s by morning.js and ${theirs[i]}'s by tools/ticket_shape.py`) })
    }
  }

  // 17b2. A follow-up carries its finding once (#972). The finding is the ticket's title, so the body
  //       the filer writes from a five-column row holds the Raised-by line filedAs reads, the Touches
  //       line, the row's Fails on sentence once beside the record sentence, and one box, and never
  //       the title again; a rerun's filedAs still finds each ticket it filed. The hand-over's three
  //       follow-up lists print "- #<n> from #<pr>: <title>" a line, with no URL and no finding text.
  checks++
  {
    const RECORD_SENTENCE = 'The record lists it under Follow-ups; this issue is that ticket.'
    const BOX = "- [ ] Fixed, or declined with the reason in this issue's Answer."
    const times = (hay, needle) => hay.split(needle).length - 1
    const env = newRepo()
    const run966 = await execute(env, FU_ARGS, { followUps: FU966 })
    const sent = jsonAfter(run966.prompt('followups-file'), 'FOLLOW-UPS') || []
    for (const [title, failsOn] of [[FINDING_TAB, FAILS_TAB.replace('\\|', '|')], [FINDING_DOCS, FAILS_DOCS]]) {
      const f = sent.find((x) => x.title === title)
      if (!f) { fail(`#972: the row ${JSON.stringify(title)} was not sent to the filer`); continue }
      const lines = f.body.split('\n')
      const build = (/^## What to build\n([\s\S]*?)^## Acceptance criteria$/m.exec(f.body) || [])[1] || ''
      const wrong = [
        ...(lines[0] === `**Raised by:** #966, from its review record ${R966}` ? [] : ['its first line is not the Raised-by line']),
        ...(lines.some((l) => /^\*\*Touches:\*\* `[^`]+`/.test(l)) ? [] : ['it has no Touches line']),
        ...(times(f.body, failsOn) === 1 && times(build, failsOn) === 1 ? [] : [`it carries the Fails on sentence ${times(f.body, failsOn)} times, ${times(build, failsOn)} under What to build`]),
        ...(times(f.body, RECORD_SENTENCE) === 1 && times(build, RECORD_SENTENCE) === 1 ? [] : [`it carries the record sentence ${times(f.body, RECORD_SENTENCE)} times`]),
        ...(f.body.toLowerCase().includes(title.toLowerCase()) ? ['it repeats the title'] : []),
        ...(JSON.stringify(lines.filter((l) => /^\s*- \[[ xX]\]/.test(l))) === JSON.stringify([BOX]) ? [] : ['its boxes are not the one box']),
      ]
      if (wrong.length) fail(`#972: the body of ${JSON.stringify(title)}: ${wrong.join('; ')}:\n${f.body}`)
    }
    // filedAs still matches the ticket it files: a rerun on the same checkout files nothing again.
    const again966 = await execute(env, FU_ARGS, { followUps: FU966 })
    const already966 = ((again966.result.followUps || {}).already || []).map((f) => f.title).sort()
    if (again966.labels.includes('followups-file') || JSON.stringify(already966) !== JSON.stringify([FINDING_TAB, FINDING_DOCS].sort())) fail(`#972: a rerun did not find the tickets it filed: already ${JSON.stringify(already966)}`)

    // The three lists. #443's three rows file, one ready-for-human; a rerun beside #966 finds #443's
    // three already filed and files #966's two.
    const envH = newRepo()
    const first = await execute(envH, FU_ARGS, { followUps: FU443 })
    const second = await execute(envH, FU_ARGS, { followUps: { prs: [...FU443.prs, ...FU966.prs], filed: [] } })
    const numberOf = (t) => ((envH.filed || []).find((i) => i.title === t) || {}).number
    const LISTS = [
      [first, 'Follow-ups filed', [[443, FINDING_DDB], [443, FINDING_DEADLINE], [443, FINDING_NOPATH]]],
      [first, 'Follow-ups filed ready-for-human', [[443, FINDING_NOPATH]]],
      [second, 'Follow-ups already filed', [[443, FINDING_DDB], [443, FINDING_DEADLINE], [443, FINDING_NOPATH]]],
      [second, 'Follow-ups filed', [[966, FINDING_TAB], [966, FINDING_DOCS]]],
    ]
    for (const [r, heading, rows] of LISTS) {
      const section = r.result.comment.text.split(/^### /m).find((s) => s.startsWith(`${heading}\n`))
      if (!section) { fail(`#972: the hand-over has no "### ${heading}":\n${r.result.comment.text}`); continue }
      const got = section.split('\n').filter((l) => l.startsWith('- '))
      const want = rows.map(([pr, t]) => `- #${numberOf(t)} from #${pr}: ${t}`)
      if (JSON.stringify(got.slice().sort()) !== JSON.stringify(want.slice().sort())) fail(`#972: "### ${heading}" lists ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`)
      if (/https?:\/\//.test(section) || [FAILS_TAB, FAILS_DOCS, 'names no repository path'].some((x) => section.includes(x))) fail(`#972: "### ${heading}" carries a URL or finding text:\n${section}`)
    }
  }

  // 17c. The follow-ups window (#514; Q9 to Q17 of #599). The morning reads, beside the open pull
  //      requests into main, those merged since a durable checkpoint and those in any state that
  //      received a record since it, as a comment or as a COMMENTED review; the checkpoint is the
  //      discovery start an earlier morning recorded in its hand-over once its coverage completed, and
  //      with none recorded the morning backfills every pull request into main. A failed, truncated or
  //      partial read, a reader's output missing a state or carrying a malformed timestamp, and a filing
  //      that failed each keep the checkpoint where it was, while what was returned is still filed and
  //      the hand-over names what was not. Which hand-over records the checkpoint is the window step's
  //      rule, held by tools/follow_ups_reader_tests.py (#1714); here the courier serves the checkpoint.
  checks++
  {
    const PRL = (n) => `https://github.com/adammedford/spa-platform/pull/${n}`
    const CP = '2026-10-29T10:00:00Z'
    const S1 = '2026-10-30T09:00:00Z'
    const S2 = '2026-10-31T09:00:00Z'
    const rec = (pr, id, at, finding, review = false) => {
      const body = `## Review\n\n## Follow-ups\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n| ${finding} | Spec | .claude/workflows/morning.js | this record |\n\nReviewed ${sha('e')} against ${sha('f')}: merge`
      return review
        ? { body, author_association: 'OWNER', html_url: `${PRL(pr)}#pullrequestreview-${id}`, submitted_at: at, state: 'COMMENTED' }
        : { body, author_association: 'OWNER', html_url: `${PRL(pr)}#issuecomment-${id}`, created_at: at }
    }
    // The window record an earlier morning's hand-over gives, as the window courier serves it (#1714).
    const PRIOR = { since: CP, source: `${URL(528)}#issuecomment-1` }
    const windowOf = (r) => (r.result.comment.text.split('\n').filter((l) => l.startsWith('Follow-ups window: ')).pop() || '')
    const sentTitles = (r) => (jsonAfter(r.prompt('followups-file'), 'FOLLOW-UPS') || []).map((f) => f.title)
    const advanced = (r, to) => windowOf(r).startsWith(`Follow-ups window: checkpoint advanced to ${to};`)
    const keptAt = (r, at) => windowOf(r).startsWith(`Follow-ups window: checkpoint kept at ${at};`)

    // Boxes 1 to 4 and 10: one morning reading from the checkpoint CP.
    const F_MERGED = 'A PR merged since the checkpoint carries this row'
    const F_REVIEW = 'An old merged PR got a new COMMENTED review'
    const F_REVIEW_OLD = 'The same PR\'s earlier record, superseded'
    const F_CLOSED = 'A closed, unmerged PR got a new record'
    const F_STALE = 'A PR merged and recorded before the checkpoint'
    const WINDOWED = {
      prs: [
        { number: 701, state: 'MERGED', mergedAt: '2026-10-29T12:00:00Z', comments: [rec(701, 1, '2026-10-29T09:00:00Z', F_MERGED)], reviews: [] },
        { number: 702, state: 'MERGED', mergedAt: '2026-10-20T12:00:00Z', comments: [rec(702, 2, '2026-10-20T11:00:00Z', F_REVIEW_OLD)], reviews: [rec(702, 3, '2026-10-29T15:00:00Z', F_REVIEW, true)] },
        { number: 703, state: 'CLOSED', mergedAt: '', comments: [rec(703, 4, '2026-10-29T16:00:00Z', F_CLOSED)], reviews: [] },
        // Its updatedAt is bumped past the checkpoint by a comment that is no record, so the reader reads it.
        { number: 704, state: 'MERGED', mergedAt: '2026-10-20T12:00:00Z', updatedAt: '2026-10-29T17:00:00Z', comments: [rec(704, 5, '2026-10-20T11:00:00Z', F_STALE)], reviews: [] },
        { number: 705, state: 'OPEN', mergedAt: '', comments: [], reviews: [] },
      ],
      filed: [],
    }
    const env1 = newRepo()
    const w1 = await execute(env1, FU_ARGS, { followUps: WINDOWED, window: PRIOR, startedAt: S1 })
    if (windowSince(w1) !== CP) fail(`#514: the discovery reader did not read the checkpoint ${CP} as its window: ${windowSince(w1)}`)
    const t1 = sentTitles(w1)
    if (!t1.includes(F_MERGED)) fail(`#514 box 1: a PR merged at or after the checkpoint did not have its row filed: ${JSON.stringify(t1)}`)
    if (!t1.includes(F_REVIEW)) fail(`#514 box 2: a PR merged before the checkpoint with a COMMENTED-review record after it did not have that row filed: ${JSON.stringify(t1)}`)
    if (t1.includes(F_REVIEW_OLD)) fail('#514 box 2: the earlier record\'s row was filed, not the latest record\'s')
    if (!t1.includes(F_CLOSED)) fail(`#514 box 3: a closed, unmerged PR with a record after the checkpoint did not have its row filed: ${JSON.stringify(t1)}`)
    if (t1.includes(F_STALE)) fail('#514 box 4: a PR merged and recorded before the checkpoint had its row filed')
    if (w1.labels.filter((l) => l.startsWith('followups-batch:')).length < 1) fail(`#514: no record reader was dispatched: ${w1.labels.join(', ')}`)
    // Box 10: the window line names every field Q15 of #599 asks for.
    const line1 = windowOf(w1)
    for (const [what, want] of [
      ['the checkpoint advanced, to the discovery start', `checkpoint advanced to ${S1}`],
      ['the window', `window since ${CP}`],
      ['the checkpoint\'s source', `checkpoint source ${URL(528)}#issuecomment-1`],
      ['the discovery start', `discovery started ${S1}`],
      ['whether coverage completed', 'coverage complete'],
      ['the open count', 'read 1 open'],
      ['the merged-since count', '1 merged since'],
      ['the issue-comment records count', '1 issue-comment records since'],
      ['the COMMENTED-review records count', '1 COMMENTED-review records since'],
      ['the work left', 'unread or unprocessed: none'],
    ]) if (!line1.includes(want)) fail(`#514 box 10: the window line does not carry ${what} (${JSON.stringify(want)}):\n${line1}`)
    if (!(w1.result.followUps.window || {}).advanced) fail(`#514: the return does not say the checkpoint advanced: ${JSON.stringify(w1.result.followUps.window)}`)

    // Box 5: a row served in two overlapping windows, and one already filed as its own issue, are not
    // filed again. 706's record is posted after S1, while the first morning's discovery ran, so the second
    // morning, reading from S1, reads it again.
    const F_OVERLAP = 'A record posted during the first morning\'s read'
    const F_OWN = 'A row already filed as its own issue'
    const overlapped = {
      prs: [
        { number: 706, state: 'MERGED', mergedAt: '2026-10-30T09:10:00Z', comments: [rec(706, 6, '2026-10-30T09:05:00Z', F_OVERLAP)], reviews: [] },
        { number: 707, state: 'MERGED', mergedAt: '2026-10-29T13:00:00Z', comments: [rec(707, 7, '2026-10-29T12:00:00Z', F_OWN)], reviews: [] },
      ],
      filed: [{ number: 777, title: F_OWN, body: `**Raised by:** ${cite(707)}\n`, url: URL(777) }],
    }
    const env5 = newRepo()
    const o1 = await execute(env5, FU_ARGS, { followUps: overlapped, window: PRIOR, startedAt: S1 })
    if (JSON.stringify(sentTitles(o1)) !== JSON.stringify([F_OVERLAP])) fail(`#514 box 5: the first morning sent ${JSON.stringify(sentTitles(o1))}, expected only the row no issue holds`)
    const o2 = await execute(env5, FU_ARGS, { followUps: overlapped, window: PRIOR, startedAt: S2 })
    if (windowSince(o2) !== S1) fail('#514 box 5: the second morning did not read from the first morning\'s discovery start')
    if (o2.labels.includes('followups-file')) fail(`#514 box 5: a row served in two overlapping windows was filed again: ${JSON.stringify(sentTitles(o2))}`)
    if (!(o2.result.followUps.already || []).some((a) => a.title === F_OVERLAP)) fail('#514 box 5: the second morning does not list the overlapping row as already filed')
    if (!advanced(o2, S2)) fail(`#514 box 5: a morning that filed nothing new over complete reads did not advance:\n${windowOf(o2)}`)

    // Box 6: a morning whose filing failed keeps the checkpoint, and the next, reading from it, files the
    // older finding the failed morning missed.
    const F_MISSED = 'A finding the failed morning missed'
    const missed = { prs: [{ number: 711, state: 'MERGED', mergedAt: '2026-10-29T14:00:00Z', comments: [rec(711, 11, '2026-10-29T13:00:00Z', F_MISSED)], reviews: [] }], filed: [] }
    const env6 = newRepo()
    const m1 = await execute(env6, FU_ARGS, { followUps: missed, window: PRIOR, startedAt: S1, filerUnreachable: true })
    if ((env6.filed || []).length) fail('#514 box 6: the unreachable filer filed something')
    if (!keptAt(m1, CP)) fail(`#514 box 6: a morning whose filing failed did not keep the checkpoint at ${CP}:\n${windowOf(m1)}`)
    if (!windowOf(m1).includes(F_MISSED)) fail(`#514 box 6: the window line does not name the unfiled finding:\n${windowOf(m1)}`)
    const m2 = await execute(env6, FU_ARGS, { followUps: missed, window: PRIOR, startedAt: S2 })
    if (windowSince(m2) !== CP) fail(`#514 box 6: the next morning did not read from the kept checkpoint ${CP}`)
    if (!(env6.filed || []).some((i) => i.title === F_MISSED)) fail('#514 box 6: the next morning did not file the finding the failed morning missed')
    if (!advanced(m2, S2)) fail(`#514 box 6: the recovering morning did not advance the checkpoint:\n${windowOf(m2)}`)

    // Box 7: each failure keeps the checkpoint, files what was returned, and names what was not.
    const F_A = 'A finding from the pull request that was read'
    const F_B = 'A finding from the pull request that was not'
    const pair = {
      prs: [
        { number: 721, state: 'MERGED', mergedAt: '2026-10-29T14:00:00Z', comments: [rec(721, 21, '2026-10-29T13:00:00Z', F_A)], reviews: [] },
        { number: 722, state: 'MERGED', mergedAt: '2026-10-29T15:00:00Z', comments: [rec(722, 22, '2026-10-28T13:00:00Z', F_B)], reviews: [] },
      ],
      filed: [],
    }
    for (const [what, served, names] of [
      ['a failed listing', { followUps: { ...pair, listingError: 'HTTP 502 listing pull requests' } }, /HTTP 502 listing pull requests/],
      ['a partial listing (the issue comments)', { followUps: { ...pair, commentsError: 'HTTP 502 listing comments' } }, /HTTP 502 listing comments/],
      ['a failed per-PR read', { followUps: { ...pair, prErrors: { 722: `HTTP 502 reading ${cite(722)}` } } }, new RegExp(`HTTP 502 reading ${cite(722)}`)],
      ['a failed record read', { followUps: pair, nothingFrom: ['followups-batch:1', 'followups-batch:1-retry1', 'followups-batch:1-retry2'] }, new RegExp(`${cite(722)}'s record \\S+ was not read as the fetch index shows it: returned nothing, on the last of 3 reads`)],
      ['a failed filing', { followUps: pair, filerDrops: [F_B] }, new RegExp(F_B)],
      // A row tools/ticket_shape.py refuses is neither filed nor found already filed (Q12): the
      // OWNERSHIP.md drift of the #479 case gives #287's first row a one-owner failure.
      ['a filing the shape check refused', { followUps: { prs: [...pair.prs, ...FU287.prs], filed: [...FU287.filed], ownership: OWNERSHIP_MD.replace(/^\/tools\/scripts\/\s+ws1-infra$/m, '/tools/scripts/                       integrator') } }, new RegExp(`tools/ticket_shape\\.py failed them: ${cite(287)} "${FINDING_CI.replace(/[()]/g, '\\$&')}"`)],
      // What the window record names unread (#1714): the reader's listing of the issues at its limit may
      // miss an Overnight issue's checkpoint.
      ['a truncated listing of the issues', { followUps: pair, window: { ...PRIOR, unread: ['the listing of the issues returned 2000 at its limit of 2000, so an Overnight issue may be missing from it'] } }, /the listing of the issues returned 2000 at its limit of 2000/],
    ]) {
      const env = newRepo()
      const r = await execute(env, FU_ARGS, { window: PRIOR, startedAt: S1, ...served })
      if (!keptAt(r, CP)) fail(`#514 box 7: ${what} advanced the checkpoint:\n${windowOf(r)}`)
      if (!windowOf(r).includes('coverage incomplete')) fail(`#514 box 7: ${what} reads as complete coverage:\n${windowOf(r)}`)
      if (!names.test(windowOf(r))) fail(`#514 box 7: the window line does not name ${what}:\n${windowOf(r)}`)
      if (what !== 'a failed record read' && !(env.filed || []).some((i) => i.title === F_A)) fail(`#514 box 7: under ${what} the finding that was returned was not filed`)
    }

    // The latest record is picked as latestRecordOf picks it: a comment and a COMMENTED review in the
    // same second go to the review, the later entry, so the index and the body reader agree.
    const F_TIE_C = 'A comment record in the same second as a review'
    const F_TIE_R = 'A review record in the same second as a comment'
    const tie = { prs: [{ number: 751, state: 'OPEN', mergedAt: '', comments: [rec(751, 51, '2026-10-29T13:00:00Z', F_TIE_C)], reviews: [rec(751, 52, '2026-10-29T13:00:00Z', F_TIE_R, true)] }], filed: [] }
    const tied = await execute(newRepo(), FU_ARGS, { followUps: tie, window: PRIOR, startedAt: S1 })
    if (JSON.stringify(sentTitles(tied)) !== JSON.stringify([F_TIE_R])) fail(`#514: with a comment and a review record in one second, the morning sent ${JSON.stringify(sentTitles(tied))}, expected the review's row only`)
    if (!advanced(tied, S1)) fail(`#514: the same-second records did not read as complete:\n${windowOf(tied)}`)

    // The index picks the latest record by latestRecordOf's account rule too (#744): a record posted
    // after the owner's from an account the repository did not let in, as a comment or as a COMMENTED
    // review, is no record, so the owner's is the one fetched and filed and coverage completes. Were the
    // index to pick the outsider's, latestRecordOf would refuse its body downstream and the owner's row
    // would go unfiled, the checkpoint kept.
    const F_MEMBER = 'A finding the repository\'s own account carried'
    const F_OUT_C = 'A finding an outsider\'s later comment carried'
    const F_OUT_R = 'A finding an outsider\'s later review carried'
    const outsiders = { prs: [{ number: 761, state: 'OPEN', mergedAt: '', comments: [rec(761, 61, '2026-10-29T13:00:00Z', F_MEMBER), { ...rec(761, 62, '2026-10-29T14:00:00Z', F_OUT_C), author_association: 'NONE' }], reviews: [{ ...rec(761, 63, '2026-10-29T15:00:00Z', F_OUT_R, true), author_association: 'CONTRIBUTOR' }] }], filed: [] }
    const outRun = await execute(newRepo(), FU_ARGS, { followUps: outsiders, window: PRIOR, startedAt: S1 })
    const fetched = outRun.labels.filter((l) => l.startsWith('followups-batch:')).flatMap((l) => (jsonAfter(outRun.prompt(l), 'RECORDS') || []).map((r) => r.url))
    if (JSON.stringify(fetched) !== JSON.stringify([`${PRL(761)}#issuecomment-61`])) fail(`#744: with an outsider's comment and review after the owner's record, the record reader was asked for ${JSON.stringify(fetched)}, expected the owner's record only`)
    if (JSON.stringify(sentTitles(outRun)) !== JSON.stringify([F_MEMBER])) fail(`#744: with an outsider's records after the owner's, the morning sent ${JSON.stringify(sentTitles(outRun))}, expected the owner's row only`)
    if (!advanced(outRun, S1)) fail(`#744: an outsider's records after the owner's did not read as complete coverage:\n${windowOf(outRun)}`)
    // Nor is an outsider's record counted: the window line's counts read only the owner's comment.
    if (!windowOf(outRun).includes('1 issue-comment records since, 0 COMMENTED-review records since')) fail(`#744: the window line counts an outsider's records:\n${windowOf(outRun)}`)

    // Box 8: reader output missing a PR's state, or carrying a malformed timestamp, is incomplete.
    const F_OK = 'A finding beside the malformed one'
    const good = { number: 732, state: 'MERGED', mergedAt: '2026-10-29T14:00:00Z', comments: [rec(732, 32, '2026-10-29T13:00:00Z', F_OK)], reviews: [] }
    for (const [what, served, names] of [
      ['a PR with no state', { followUps: { prs: [good, { number: 731, state: undefined, mergedAt: '', updatedAt: '2026-10-29T18:00:00Z', comments: [], reviews: [] }], filed: [] } }, new RegExp(cite(731))],
      ['a malformed merge time', { followUps: { prs: [good, { number: 733, state: 'MERGED', mergedAt: '2026-10-29 14:00', updatedAt: '2026-10-29T18:00:00Z', comments: [], reviews: [] }], filed: [] } }, new RegExp(cite(733))],
      ['a malformed record time', { followUps: { prs: [good, { number: 734, state: 'OPEN', mergedAt: '', updatedAt: '2026-10-29T18:00:00Z', comments: [rec(734, 34, 'yesterday', 'x')], reviews: [] }], filed: [] } }, new RegExp(`${cite(734)}: the record reader could not judge it: [^|]*yesterday`)],
      // A discovery start the window record carries that is no timestamp is named, though the record does not.
      ['a malformed discovery start', { followUps: { prs: [good], filed: [] }, startedAt: '2026-10-30' }, /the discovery start "2026-10-30" is not a UTC timestamp/],
      // A record reader that returns a body without the record line its index named, at the index's byte count.
      ['a record served without its record line', { followUps: { prs: [good, { number: 736, state: 'OPEN', mergedAt: '', comments: [rec(736, 36, '2026-10-29T13:00:00Z', 'Never filed')], reviews: [] }], filed: [], stripRecord: [736] } }, new RegExp(`${cite(736)}'s record \\S+ was returned without the record its index named`)],
    ]) {
      const env = newRepo()
      const r = await execute(env, FU_ARGS, { window: PRIOR, startedAt: S1, ...served })
      if (windowOf(r).startsWith('Follow-ups window: checkpoint advanced')) fail(`#514 box 8: ${what} advanced the checkpoint:\n${windowOf(r)}`)
      if (!windowOf(r).includes('coverage incomplete') || !names.test(windowOf(r))) fail(`#514 box 8: ${what} is not reported incomplete:\n${windowOf(r)}`)
      if (!(env.filed || []).some((i) => i.title === F_OK)) fail(`#514 box 8: beside ${what}, the well-formed PR's finding was not filed`)
    }
    // Box 9: with no checkpoint, the morning backfills every PR into main, not the open ones only.
    const F_OLD = 'A finding on a PR merged long ago'
    const old = { prs: [{ number: 741, state: 'MERGED', mergedAt: '2026-10-16T12:00:00Z', comments: [rec(741, 41, '2026-10-16T11:00:00Z', F_OLD)], reviews: [] }, { number: 742, state: 'CLOSED', mergedAt: '', comments: [], reviews: [] }], filed: [] }
    const envB = newRepo()
    const b = await execute(envB, FU_ARGS, { followUps: old, startedAt: S1 })
    if (windowSince(b) !== 'none') fail(`#514 box 9: with no checkpoint the discovery reader did not backfill: ${windowSince(b)}`)
    if (!(envB.filed || []).some((i) => i.title === F_OLD)) fail('#514 box 9: with no checkpoint, a PR merged long ago did not have its row filed')
    if (!advanced(b, S1) || !windowOf(b).includes('window since none')) fail(`#514 box 9: a complete backfill did not advance, or does not say it read from no checkpoint:\n${windowOf(b)}`)
  }

  // #1649. A reader whose result is too large to return. On 2026-12-10 the window reader wrote its 59
  //      hand-overs to its OUTPUT FILE and returned only a pointer to it, so the pass took the window as
  //      "since none" and backfilled; the follow-ups reader then wrote its 322 pull requests (217 KB) and
  //      returned a pointer too, and nothing was filed. Every courier here is played under RETURN_BYTES, so a
  //      return too large comes back in that shape. Box 1: with those hand-overs, the window opens at the
  //      latest completed checkpoint. Box 2: a reader that returns no usable result is named among the
  //      refusals, the checkpoint is kept and nothing is filed, and a later sound pass opens at the old
  //      checkpoint. The backfill (decided at https://github.com/adammedford/spa-platform/issues/1649#issuecomment-7638065428):
  //      a backfill of 2026-12-10's size is read whole, every pull request read and its finding filed.
  //      Box 1 and the window's own shapes of no usable result moved to tools/follow_ups_reader_tests.py
  //      with the window rules (#1714); a window courier's faults are #1714's knobs, below. The discovery
  //      moved to the reader's discovery step (#1716): the part rule cases and the backfill are that
  //      reader's companion's, and the return shapes (an overflowing return, no page of the fetch index
  //      where the reader once returned no sizes, a page returning nothing) are discovery courier knobs
  //      here, with the record's hold (box 7), the running bound (box 8), the whole pass over the served
  //      record (box 6) and the line rule (box 9).
  checks++
  {
    const PRL = (n) => `https://github.com/adammedford/spa-platform/pull/${n}`
    const BOUNDARY_LINE = /^Follow-ups window: checkpoint advanced to (\S+?);/
    const windowOf = (r) => ((r.result.comment || { text: '' }).text.split('\n').filter((l) => l.startsWith('Follow-ups window: ')).pop() || '')
    const sinceOf = windowSince
    const rec = (pr, id, at, finding, verdict = 'merge') => ({
      body: `## Review\n\n${finding ? `## Follow-ups\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n| ${finding} | Spec | .claude/workflows/morning.js | this record |\n\n` : 'Findings: none carried.\n\n'}Reviewed ${sha('e')} against ${sha('f')}: ${verdict}`,
      author_association: 'OWNER', html_url: `${PRL(pr)}#issuecomment-${id}`, created_at: at,
    })

    const START_1211 = '2026-12-11T20:36:55Z'
    const F_LATE = 'A finding on a pull request merged since #1442\'s checkpoint'
    const LATE = { prs: [{ number: 1646, state: 'MERGED', mergedAt: '2026-12-10T23:46:19Z', comments: [rec(1646, 1, '2026-12-10T22:00:00Z', F_LATE)], reviews: [] }], filed: [] }

    // Box 2. Each courier's shapes of no usable result: the 2026-12-10 one (an error pointing at the
    // file, no record), nothing returned, and a record with no page of its fetch index. Each is named among the refusals, keeps the checkpoint, files nothing and
    // never backfills; a later sound pass on the same checkout opens at the old checkpoint and files.
    const CP = '2026-10-29T10:00:00Z'
    const S1 = '2026-10-30T09:00:00Z'
    const S2 = '2026-10-31T09:00:00Z'
    const PRIOR = { since: CP, source: `${URL(528)}#issuecomment-1` }
    // Enough pull requests merged since CP, each with a finding, that their fetch index takes two pages.
    const MANY = { prs: Array.from({ length: 90 }, (_, k) => {
      const n = 800 + k
      const at = `2026-10-30T0${k % 9}:${String(k % 60).padStart(2, '0')}:00Z`
      return { number: n, state: 'MERGED', mergedAt: at, comments: [rec(n, 10 * n + 1, '2026-10-29T12:00:00Z', `A finding on #${n}, read on its page`)], reviews: [] }
    }), filed: [] }
    const MANY_TITLES = MANY.prs.map((p) => `A finding on #${p.number}, read on its page`)
    const DISCOVERY = /follow-ups discovery reader, tools\/follow_ups_reader\.py, courier \(followups-discovery:(\d)\)/
    const THRICE = (knob) => [knob, knob, knob]
    for (const [what, served, fixture, names] of [
      // A window record that says its read failed (#1649, #1714): it cannot tell no checkpoint from one unread.
      ['a window record whose read failed', { window: { failed: 'no checkpoint was found, and the read failed: the hand-overs on #528: HTTP 502' } }, LATE, /window reader found the read failed/],
      // #1649's return shapes, now a discovery courier's (#1716): the 2026-12-10 shape (an error pointing at
      // the file, no record), nothing, and a record with no page of its fetch index (the old "no sizes").
      ['the discovery courier\'s 2026-12-10 shape', { discovery: { 1: THRICE('overflow') } }, LATE, /followups-discovery:1\)[^]*Result too large/],
      ['the discovery courier returning nothing', { discovery: { 1: THRICE('nothing') } }, LATE, /followups-discovery:1\) returned nothing/],
      ['a discovery record with no page of its fetch index', { discovery: { 1: THRICE('noFetch') } }, LATE, /followups-discovery:1\) returned no page of the fetch index/],
      ['page 2\'s 2026-12-10 shape', { discovery: { 2: THRICE('overflow') } }, MANY, /followups-discovery:2\)[^]*Result too large/],
      ['page 2 returning nothing', { discovery: { 2: THRICE('nothing') } }, MANY, /followups-discovery:2\) returned nothing/],
    ]) {
      const env = newRepo()
      const r = await execute(env, FU_ARGS, { window: PRIOR, startedAt: S1, followUps: fixture, ...served })
      const refusals = r.result.refusals || []
      if (r.result.halted) { fail(`#1649 box 2: ${what} halted the pass, which then posted nothing: ${r.result.halted}`); continue }
      if (!refusals.some((x) => names.test(x))) fail(`#1649 box 2: ${what} is not named among the refusals:\n${refusals.join('\n')}`)
      if (/discovery/.test(what) && !refusals.some((x) => DISCOVERY.test(x) && x.includes('python3 -I tools/follow_ups_reader.py discovery --repo '))) fail(`#1716: under ${what} the refusal does not name the discovery reader and its command:\n${refusals.join('\n')}`)
      if ((env.filed || []).length || r.labels.includes('followups-file')) fail(`#1649 box 2: under ${what} the pass filed ${(env.filed || []).map((i) => i.title).join(', ') || 'through its filer'}`)
      if (BOUNDARY_LINE.test(windowOf(r)) || !windowOf(r).startsWith('Follow-ups window: checkpoint kept')) fail(`#1649 box 2: under ${what} the checkpoint was not kept:\n${windowOf(r)}`)
      if (/backfill/.test(windowOf(r))) fail(`#1649 box 2: ${what} was taken as no checkpoint, and the pass backfilled:\n${windowOf(r)}`)
      if (/window reader/.test(String(names)) && r.labels.some((l) => l.startsWith('followups-discovery'))) fail(`#1649 box 2: after ${what} the pass still read pull requests: ${r.labels.join(', ')}`)
      const again = await execute(env, FU_ARGS, { window: PRIOR, startedAt: S2, followUps: fixture })
      if (sinceOf(again) !== CP) fail(`#1649 box 2: after ${what}, the next sound pass opened at ${sinceOf(again) || 'nothing'}, not the old checkpoint ${CP}`)
      const want = fixture === MANY ? MANY_TITLES : [F_LATE]
      const got = (env.filed || []).map((i) => i.title)
      if (want.some((t) => !got.includes(t))) fail(`#1649 box 2: after ${what}, the next sound pass filed ${got.length} of the ${want.length} findings`)
      if (fixture === MANY && again.labels.filter((l) => /^followups-discovery:\d+$/.test(l)).join() !== 'followups-discovery:1,followups-discovery:2') fail(`#1716: the two-page read was not asked for page by page: ${again.labels.join(', ')}`)
    }

    // A window courier that returned nothing on every read ends the pass at its lookup, as every other
    // refused lookup does, and the refusal names the reader, never a count of issues or an issue not found
    // (#1661): by date and by issue number, now after its three reads (#1714). A record whose lookup gh
    // could not answer is refused by the reader's name with that error, after one read.
    const THREE = 'followups-window,followups-window:2,followups-window:3'
    for (const [what, a, served, said, reads] of [
      ['a window courier that returned nothing, by date', FU_ARGS, { courier: ['nothing', 'nothing', 'nothing'] }, /followups-window/, THREE],
      ['a window courier that returned nothing, by issue', { issue: 98, followups: true }, { courier: ['nothing', 'nothing', 'nothing'] }, /followups-window/, THREE],
      ['a window record whose lookup gh could not answer', FU_ARGS, { window: { lookupError: 'HTTP 502 listing issues' }, listing: [] }, /followups-window[^\n]*: HTTP 502 listing issues/, 'followups-window'],
    ]) {
      const env = newRepo()
      const r = await execute(env, a, { window: PRIOR, startedAt: S1, followUps: LATE, ...served })
      if (!r.result.halted || r.labels.join() !== reads || (env.filed || []).length) fail(`#1649 box 2, #1661: ${what} did not halt the pass before any read: ${JSON.stringify(r.result.halted)}, ${r.labels.join(', ')}`)
      else if (!said.test(r.result.halted) || /found \d+ issues|not found/.test(r.result.halted)) fail(`#1661: ${what} halted with a refusal that does not name the reader: ${JSON.stringify(r.result.halted)}`)
    }
    // A listing the reader did return, holding no Overnight issue of that date, keeps the lookup's own refusal (#1661).
    for (const [what, listing] of [['an empty listing', []], ['a listing of another title', [{ number: 78, title: 'morning: land an overnight run', state: 'OPEN' }]]]) {
      const env = newRepo()
      const r = await execute(env, FU_ARGS, { window: PRIOR, startedAt: S1, followUps: LATE, listing })
      if (!r.result.halted || r.labels.join() !== 'followups-window' || (env.filed || []).length) fail(`#1661: ${what} did not halt the pass before any read: ${JSON.stringify(r.result.halted)}, ${r.labels.join(', ')}`)
      else if (!/found 0 issues, open or closed, titled "Overnight 2026-10-21"/.test(r.result.halted) || /followups-window/.test(r.result.halted)) fail(`#1661: ${what} was not refused by the lookup: ${JSON.stringify(r.result.halted)}`)
    }

    // 2026-12-10's 322-pull-request backfill is the discovery step's case now, in
    // tools/follow_ups_reader_tests.py, which holds each page within 16,000 bytes and the pages to their
    // total (#1716).

    // #1716 box 7: the discovery record's hold. Each fault, on every read, keeps the checkpoint and files
    // nothing, named with the reader and its command; on the first read only, the record is asked for again
    // and the pass completes from the second. The page faults are played on page 2 of MANY's two pages.
    for (const [what, page, knob, fixture, names] of [
      ['an unread list short of its count', 1, 'shortUnread', LATE, /its unread holds 0, and its unreadCount says 1/],
      ['a window echo that differs', 1, 'echo', LATE, /record of another window: its window's since is "2026-10-01T00:00:00Z"/],
      ['an ownership text apart from its byte count', 1, 'ownership', LATE, /returned an ownership text of \d+ bytes, and its ownershipBytes says \d+/],
      ['pages that overlap', 2, 'overlap', MANY, /returned page 2 from entry \d+, and the pages before it end at \d+, so the pages overlap/],
      ['pages that fall short of the total', 2, 'short', MANY, /returned page 2 of 2 ending at entry \d+, and the fetch index holds 90, so the pages fall short of it/],
      ['another step\'s record', 1, 'other', LATE, /its step is "window", not "discovery"/],
    ]) {
      const env = newRepo()
      const r = await execute(env, FU_ARGS, { window: PRIOR, startedAt: S1, followUps: fixture, discovery: { [page]: THRICE(knob) } })
      const refusals = (r.result.refusals || []).join('\n')
      if (r.result.halted || !names.test(refusals) || !DISCOVERY.test(refusals) || !refusals.includes(`python3 -I tools/follow_ups_reader.py discovery --repo ${env.repo} --date ${DATE} --page ${page}`)) fail(`#1716 box 7: ${what} on every read is not refused naming the reader, its command and the fault: ${r.result.halted || ''}\n${refusals}`)
      if ((env.filed || []).length || !windowOf(r).startsWith('Follow-ups window: checkpoint kept')) fail(`#1716 box 7: ${what} on every read filed ${(env.filed || []).length} or did not keep the checkpoint:\n${windowOf(r)}`)
      const once = await execute(newRepo(), FU_ARGS, { window: PRIOR, startedAt: S1, followUps: fixture, discovery: { [page]: [knob] } })
      if (!BOUNDARY_LINE.test(windowOf(once)) || !once.labels.includes(`followups-discovery:${page}:2`)) fail(`#1716 box 7: ${what} on the first read only was not asked again and taken from the second: ${once.labels.join(', ')}\n${windowOf(once)}`)
    }

    // #1716 box 8: a record that says running is asked again, and finishes; past COURIER_RUNNING running
    // answers the step halts, its reason naming the reader and its command, and the checkpoint is kept.
    {
      const RUNNING = Number((/^const COURIER_RUNNING = (\d+)$/m.exec(fs.readFileSync(scriptPath, 'utf8')) || [])[1])
      if (!(RUNNING > 0)) fail('#1716 box 8: morning.js states no COURIER_RUNNING bound')
      const ran = await execute(newRepo(), FU_ARGS, { window: PRIOR, startedAt: S1, followUps: LATE, discovery: { 1: ['running', 'running'] } })
      if (!BOUNDARY_LINE.test(windowOf(ran)) || ran.labels.filter((l) => l.startsWith('followups-discovery:1')).length !== 3) fail(`#1716 box 8: a read that said running twice did not finish on its third ask: ${ran.labels.join(', ')}\n${windowOf(ran)}`)
      const envR = newRepo()
      const past = await execute(envR, FU_ARGS, { window: PRIOR, startedAt: S1, followUps: LATE, discovery: { 1: Array(RUNNING + 1).fill('running') } })
      const said = (past.result.refusals || []).join('\n')
      if (!/says running \d+ times, past the bound of \d+ running answers \(COURIER_RUNNING\)/.test(said) || !DISCOVERY.test(said) || !said.includes('python3 -I tools/follow_ups_reader.py discovery --repo ')) fail(`#1716 box 8: a record running past the bound does not halt the step naming the reader and its command:\n${said}`)
      if ((envR.filed || []).length || !windowOf(past).startsWith('Follow-ups window: checkpoint kept') || past.labels.filter((l) => l.startsWith('followups-discovery:1')).length !== RUNNING + 1) fail(`#1716 box 8: a record running past the bound was read ${past.labels.filter((l) => l.startsWith('followups-discovery:1')).length} times, filed ${(envR.filed || []).length} or moved the checkpoint:\n${windowOf(past)}`)
      const src = fs.readFileSync(scriptPath, 'utf8')
      const header = (/^\/\/ The running answers a read may give[^\n]*\n(\/\/[^\n]*\n)+const COURIER_RUNNING/m.exec(src) || [''])[0]
      if (!/322-pull-request backfill/.test(header) || !/measured/.test(header)) fail(`#1716 box 8: COURIER_RUNNING is not stated with the measured 322-pull-request case it came from:\n${header}`)
    }

    // #1716 box 6: the whole pass over the served discovery record starts no part reader, and a clean
    // record advances the checkpoint.
    {
      const env = newRepo()
      const r = await execute(env, FU_ARGS, { window: PRIOR, startedAt: S1, followUps: MANY })
      if (r.labels.some((l) => l === 'followups' || l.startsWith('followups-part'))) fail(`#1716 box 6: the pass started a follow-ups or part reader: ${r.labels.join(', ')}`)
      if (!BOUNDARY_LINE.test(windowOf(r)) || MANY_TITLES.some((t) => !(env.filed || []).some((i) => i.title === t))) fail(`#1716 box 6: a clean two-page read did not file every finding and advance the checkpoint:\n${windowOf(r)}`)
    }

    // #1716 box 9: the record judge and the record reader meet on the line rule, as review-queue's check 8
    // holds its recogniser: each body carries its record line beside a character on which JavaScript's
    // and Python's notions of a line or of whitespace differ. The discovery reader picks the record with
    // tools/review_record.py, the record reader returns the body, and judgeRecords holds it with
    // latestRecordOf: a whole run over them leaves none unread.
    {
      const L = `Reviewed ${sha('e')} against ${sha('f')}: merge`
      const LINES = [L, `  ${L}\t`, `\x1f${L}`, `\xa0${L}`, `　${L}`, `prose\r${L}`, `prose\v${L}`, `prose\x1d${L}`, `${L}\x85`, `prose ${L}`, `prose ${L}`]
      const ODD = { prs: LINES.map((line, k) => ({ number: 950 + k, state: 'OPEN', mergedAt: '', comments: [{ ...rec(950 + k, 9500 + k, '2026-10-29T13:00:00Z', `A finding whose record line is odd ${k}`), body: `## Review\n\n## Follow-ups\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n| A finding whose record line is odd ${k} | Spec | .claude/workflows/morning.js | this record |\n\n${line}` }], reviews: [] })), filed: [] }
      const env = newRepo()
      const r = await execute(env, FU_ARGS, { window: PRIOR, startedAt: S1, followUps: ODD })
      const indexed = ((r.discovered || {}).fetch || { entries: [] }).entries.length
      if (!BOUNDARY_LINE.test(windowOf(r)) || !windowOf(r).includes('unread or unprocessed: none')) fail(`#1716 box 9: a record line JavaScript and Python split differently left something unread:\n${windowOf(r)}`)
      if (indexed !== LINES.length || (env.filed || []).length !== LINES.length) fail(`#1716 box 9: of ${LINES.length} odd record lines the reader indexed ${indexed} and the pass filed ${(env.filed || []).length}`)
    }

    // The run-log records the readers keep are no phase files: a later morning's Replay reads every .json
    // file under morning-<date>/ as one (#319), so the window record and the discovery progress, which on a
    // backfill holds every pull request's index, are written under another extension (#1716).
    {
      const env = newRepo()
      await execute(env, FU_ARGS, { window: PRIOR, startedAt: S1, followUps: LATE })
      const kept = phaseFilesOn(path.join(env.repo, MORNING_REL)).map((f) => f.name).filter((n) => n.startsWith('followups-'))
      const written = fs.readdirSync(path.join(env.repo, MORNING_REL)).filter((n) => n.startsWith('followups-'))
      if (kept.length || !written.includes('followups-discovery.txt')) fail(`#1716: the readers' run-log records read as phase files (${kept.join(', ')}), or the discovery kept no progress (${written.join(', ')})`)
    }

    // #1716 box 10: what left the script.
    {
      const src = fs.readFileSync(scriptPath, 'utf8')
      for (const gone of ['READ_PART_BYTES', 'readParts', 'judgeParts', 'followupsPartPrompt', 'followupsPrompt', 'FOLLOWUPS_PART', 'judgeDiscovery', 'JQ_SIZES', 'JQ_INDEX']) if (new RegExp(`\\b${gone}\\b`).test(src)) fail(`#1716 box 10: morning.js still carries ${gone}`)
    }

    // #1651's two hundred hand-overs are the window step's case now, in tools/follow_ups_reader_tests.py,
    // which holds its printed record within its bound (#1714).
  }

  // #1714. The follow-ups window is read by a courier running tools/follow_ups_reader.py's window step,
  //      served from the fixture that reader's companion holds to its keys. Box 3: the whole follow-ups pass
  //      runs over the served window record and judges its checkpoint and window. Each courier knob
  //      (nothing, an error, a throw, an empty record, another step's record, another night's, a list short
  //      of its count) is asked again, up to three reads in all: a fault on the first read and a whole second
  //      read runs the pass from the second; a fault on every read halts the step with a reason naming the
  //      reader and its command, and nothing is read, filed or posted. Box 5: the script carries no window
  //      prompt, cut or judge.
  checks++
  {
    const PRL = (n) => `https://github.com/adammedford/spa-platform/pull/${n}`
    const rec = (pr, id, at, finding) => ({ body: `## Review\n\n## Follow-ups\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n| ${finding} | Spec | .claude/workflows/morning.js | this record |\n\nReviewed ${sha('e')} against ${sha('f')}: merge`, author_association: 'OWNER', html_url: `${PRL(pr)}#issuecomment-${id}`, created_at: at })
    const F_W = 'A finding the window courier\'s checkpoint reaches'
    const W = FU_FIXTURE.window
    const FU = { prs: [{ number: 811, state: 'MERGED', mergedAt: '2026-10-29T12:00:00Z', comments: [rec(811, 1, '2026-10-29T11:00:00Z', F_W)], reviews: [] }], filed: [] }
    const windowOf = (r) => ((r.result.comment || { text: '' }).text.split('\n').filter((l) => l.startsWith('Follow-ups window: ')).pop() || '')
    const sinceOf = windowSince
    const COMMAND = new RegExp(`\`cd (\\S+) && python3 -I tools/follow_ups_reader\\.py window --repo \\1 --date ${DATE}\``)
    // Box 3: the served record's checkpoint is the window the reader is given, and the window line names it.
    if (!W || W.step !== 'window' || !W.since || !W.source) fail(`#1714 box 3: the fixture holds no window record with a checkpoint: ${JSON.stringify(W)}`)
    const whole = await execute(newRepo(), FU_ARGS, { windowFixture: 'window', followUps: FU })
    if (whole.result.halted) fail(`#1714 box 3: the pass over the served window record halted: ${whole.result.halted}`)
    else {
      if (sinceOf(whole) !== W.since) fail(`#1714 box 3: the reader was given the window ${sinceOf(whole) || 'none'}, not the served checkpoint ${W.since}`)
      for (const want of [`window since ${W.since}`, `checkpoint source ${W.source}`, `checkpoint advanced to ${whole.result.followUps.window.startedAt}`, 'coverage complete']) if (!windowOf(whole).includes(want)) fail(`#1714 box 3: the window line does not carry ${JSON.stringify(want)}:\n${windowOf(whole)}`)
      if (!(whole.result.followUps.filed || []).some((f) => f.title === F_W)) fail('#1714 box 3: the finding the served window reaches was not filed')
      const asked = whole.prompt('followups-window')
      if (!COMMAND.test(asked)) fail(`#1714 box 3: the courier is not told to run the window step for ${DATE}:\n${asked}`)
      if (whole.labels.filter((l) => l.startsWith('followups-window')).length !== 1) fail(`#1714 box 3: a whole first read was asked again: ${whole.labels.join(', ')}`)
    }
    // #1716 box 6: a whole pass over the fixture's served discovery record, the record the reader's companion
    // holds to the reader's keys, starts no part reader, files its finding and advances the checkpoint.
    const FX = FU_FIXTURE.discovery
    if (!FX || FX.step !== 'discovery' || FX.window.since !== W.since || !FX.fetch.entries.length) fail(`#1716 box 6: the fixture holds no discovery record of the window record's window: ${JSON.stringify(FX).slice(0, 300)}`)
    // The body served is the one the fixture's entry was indexed from, since the verified read holds its bytes (#1717).
    const F_SERVED = 'A finding'
    const FU_SERVED = { prs: [{ ...FU.prs[0], comments: [rec(811, 1, '2026-10-29T11:00:00Z', F_SERVED)] }], filed: [] }
    const served = await execute(newRepo(), FU_ARGS, { windowFixture: 'window', startedAt: W.startedAt, followUps: FU_SERVED, discoveryFixture: true })
    if (served.result.halted || served.labels.some((l) => l === 'followups' || l.startsWith('followups-part')) || !(served.result.followUps.filed || []).some((f) => f.title === F_SERVED) || !served.result.followUps.window.advanced) fail(`#1716 box 6: the pass over the fixture's discovery record did not file its finding and advance with no part reader: ${served.result.halted || ''} ${served.labels.join(', ')}\n${windowOf(served)}`)
    // By issue number, the record's subject is the issue: the command names it, and another subject is not held.
    const byIssue = await execute(newRepo(), { issue: ISSUE, followups: true }, { windowFixture: 'window', followUps: FU })
    if (byIssue.result.halted || !/ --issue 226`/.test(byIssue.prompt('followups-window'))) fail(`#1714: by issue number the window step was not asked for #${ISSUE}: ${byIssue.result.halted || byIssue.prompt('followups-window')}`)
    // Box 3: each knob on the first read, then a whole read; and on every read.
    // Each knob's fault, as the halt names the last one.
    const FAULT = { nothing: /returned nothing/, error: /returned an error: the Bash tool could not run the command/, throw: /threw: the courier session ended/, empty: /returned an empty record/, other: /its step is "discovery", not "window"/, subject: /its date is "2026-10-22", not "2026-10-21"/, short: /its listing holds 1, and its listingCount says 2/ }
    for (const knob of Object.keys(FAULT)) {
      const env = newRepo()
      const again = await execute(env, FU_ARGS, { windowFixture: 'window', followUps: FU, courier: [knob] })
      const reads = again.labels.filter((l) => l.startsWith('followups-window'))
      if (again.result.halted || reads.join() !== 'followups-window,followups-window:2') fail(`#1714 box 3, ${knob}: a fault on the first read was not asked again and taken from the second: ${reads.join(', ')}; ${again.result.halted || ''}`)
      else if (sinceOf(again) !== W.since || !(env.filed || []).some((i) => i.title === F_W)) fail(`#1714 box 3, ${knob}: the second read's window was not the one judged: ${sinceOf(again)}`)
      const envH = newRepo()
      const halted = await execute(envH, FU_ARGS, { windowFixture: 'window', followUps: FU, courier: [knob, knob, knob] })
      const tried = halted.labels.filter((l) => l.startsWith('followups-window'))
      if (!halted.result.halted || tried.join() !== 'followups-window,followups-window:2,followups-window:3' || halted.labels.length !== 3) fail(`#1714 box 3, ${knob}: a fault on every read did not halt the step after three reads: ${halted.labels.join(', ')}; ${halted.result.halted || 'not halted'}`)
      else {
        if (!/follow-ups window reader, tools\/follow_ups_reader\.py,/.test(halted.result.halted) || !halted.result.halted.includes('python3 -I tools/follow_ups_reader.py window --repo ') || !halted.result.halted.includes(` --date ${DATE}\``)) fail(`#1714 box 3, ${knob}: the halt does not name the reader and its command: ${halted.result.halted}`)
        if ((envH.filed || []).length || (envH.fuPosted || []).length) fail(`#1714 box 3, ${knob}: a halted step filed or posted`)
        if (!FAULT[knob].test(halted.result.halted)) fail(`#1714 box 3, ${knob}: the halt does not name the courier's fault: ${halted.result.halted}`)
      }
    }
    // The unread list is held to its count too: a courier that drops an unread entry would advance a
    // checkpoint over a gap, so its record is not this read's.
    {
      const envU = newRepo()
      const gap = await execute(envU, FU_ARGS, { windowFixture: 'window', followUps: FU, window: { unread: ['the hand-overs on #528: HTTP 502'] }, courier: ['shortUnread', 'shortUnread', 'shortUnread'] })
      if (!gap.result.halted || !/its unread holds 0, and its unreadCount says 1/.test(gap.result.halted) || (envU.fuPosted || []).length) fail(`#1714 box 3: an unread list short of its count was held: ${gap.result.halted || gap.labels.join(', ')}`)
    }
    // What a held record says is the reader's verdict, judged here and never asked again: a lookup the reader
    // refused halts by its name, though the listing would pass; a checkpoint that is no timestamp, or a
    // record that carries a field of the window as no string, is a failed read, refused, never a backfill.
    {
      const refused = await execute(newRepo(), FU_ARGS, { windowFixture: 'window', followUps: FU, window: { refused: 'found 2 issues, open or closed, titled "Overnight 2026-10-21"' } })
      if (!/the follow-ups window reader refused the lookup: found 2 issues/.test(refused.result.halted || '') || refused.labels.join() !== 'followups-window') fail(`#1714: a lookup the reader refused was not halted on: ${refused.result.halted || refused.labels.join(', ')}`)
      for (const [what, window, names] of [
        ['a checkpoint that is no timestamp', { since: '2026-10-29' }, /recorded the checkpoint "2026-10-29", which is not a UTC timestamp/],
        ['a record with no since', { since: undefined }, /record carries no since/],
        ['a record with no failed', { failed: undefined }, /record carries no failed/],
      ]) {
        const envF = newRepo()
        const r = await execute(envF, FU_ARGS, { windowFixture: 'window', followUps: FU, window })
        const refusals = (r.result.refusals || []).join('\n')
        if (r.result.halted || r.labels.includes('followups') || (envF.filed || []).length || !names.test(refusals) || !windowOf(r).startsWith('Follow-ups window: checkpoint kept')) fail(`#1714: ${what} was not refused as a failed read: ${r.result.halted || ''} ${r.labels.join(', ')}\n${refusals}\n${windowOf(r)}`)
      }
    }
    // Box 5: what left the script.
    const src = fs.readFileSync(scriptPath, 'utf8')
    for (const gone of ['windowPrompt', 'JQ_WINDOW', 'WINDOW_HEAD', 'WINDOW_READ', 'judgeWindow']) if (new RegExp(`\\b${gone}\\b`).test(src)) fail(`#1714 box 5: morning.js still carries ${gone}`)
  }

  // 18. The follow-ups table has one grammar: morning.js's copy of its header, its "this record" cell,
  //     the record line and its parser are review-queue.js's, character for character.
  checks++
  {
    const mine = fs.readFileSync(scriptPath, 'utf8')
    const theirs = fs.readFileSync(path.join(here, 'review-queue.js'), 'utf8')
    for (const name of ['FOLLOW_UP_HEAD', 'FOLLOW_UP_HEAD_FOUR', 'THIS_RECORD', 'PY_LINE_BREAK', 'PY_SPACE', 'PY_STRIP', 'RECORD', 'REPOSITORY_ACCOUNTS', 'sameFinding']) {
      const line = (src) => (new RegExp(`^const ${name} = .*$`, 'm').exec(src) || [''])[0]
      if (!line(mine) || line(mine) !== line(theirs)) fail(`the grammar: morning.js's ${name} is ${JSON.stringify(line(mine))}, review-queue.js's ${JSON.stringify(line(theirs))}`)
    }
    const fn = (src) => (/^const followUpsOf = [\s\S]*?\n}\n/m.exec(src) || [''])[0]
    if (!fn(mine) || fn(mine) !== fn(theirs)) fail('the grammar: morning.js\'s followUpsOf is not review-queue.js\'s')
  }

  // 18a. The shared sections are twins (#1694): each is found by its heading and compared whole, the heading
  //      and every line up to the next section's, as text. A script imports nothing (ADR-0026 decision 4),
  //      so each carries a copy, and a lesson one learns fails here until the other carries it. A section
  //      either script lacks fails too, so a renamed heading cannot leave two absences equal.
  checks++
  {
    const SHARED = ['the courier read (#1694)', 'the verified read (#1694)']
    const sharedOf = (src, heading) => {
      const lines = src.split('\n')
      const at = lines.findIndex((l) => /^\/\/ -{10,} /.test(l) && l.replace(/^\/\/ -+ /, '') === heading)
      if (at < 0) return null
      const next = lines.findIndex((l, i) => i > at && /^\/\/ -{10,} /.test(l))
      return lines.slice(at, next < 0 ? lines.length : next).join('\n')
    }
    const twinFaults = (mine, theirs) => SHARED.flatMap((heading) => {
      const [a, b] = [sharedOf(mine, heading), sharedOf(theirs, heading)]
      const lacks = [[a, 'morning.js'], [b, 'review-queue.js']].filter(([s]) => s === null).map(([, name]) => `${name} has no section "${heading}"`)
      if (lacks.length || a === b) return lacks
      const [x, y] = [a.split('\n'), b.split('\n')]
      const i = x.findIndex((l, k) => l !== y[k])
      const k = i < 0 ? x.length : i
      return [`the section "${heading}" differs at its line ${k + 1}: morning.js has ${JSON.stringify(x[k])}, review-queue.js ${JSON.stringify(y[k])}`]
    })
    const mine = fs.readFileSync(scriptPath, 'utf8')
    const theirs = fs.readFileSync(path.join(here, 'review-queue.js'), 'utf8')
    for (const f of twinFaults(mine, theirs)) fail(`the twin check: ${f}`)
    // The check can fail: on a copy of either script with one character of a section changed, at its first
    // line of code and at its last, and on a copy with the section removed, from one script or from both.
    for (const heading of SHARED) {
      const section = sharedOf(theirs, heading)
      if (!section) continue
      const bend = (src, from) => { const i = src.indexOf(section) + section.indexOf(from); return `${src.slice(0, i)}~${src.slice(i + 1)}` }
      const lastLine = section.trimEnd().split('\n').pop()
      const bentLast = (src) => { const i = src.indexOf(section) + section.trimEnd().length - lastLine.length; return `${src.slice(0, i)}~${src.slice(i + 1)}` }
      const cut = (src) => src.replace(section, () => '')
      for (const [what, a, b, says] of [
        ['one character of review-queue.js\'s changed', theirs, bend(theirs, 'const '), 'differs at its line'],
        ['one character of review-queue.js\'s last line changed', theirs, bentLast(theirs), 'differs at its line'],
        ['one character of morning.js\'s changed', bend(theirs, 'const '), theirs, 'differs at its line'],
        ['review-queue.js\'s removed', theirs, cut(theirs), 'review-queue.js has no section'],
        ['morning.js\'s removed', cut(theirs), theirs, 'morning.js has no section'],
        ['both removed', cut(theirs), cut(theirs), 'morning.js has no section'],
      ]) if (!twinFaults(a, b).some((f) => f.includes(says))) fail(`the twin check passes with the section "${heading}" and ${what}: ${JSON.stringify(twinFaults(a, b))}`)
    }
    // What runs this companion on a change to review-queue.js alone: .github/touches.sh calls that a
    // workflow change, on which tools/check.sh --full runs every workflow companion (#276).
    const touched = spawnSync(path.join(top, '.github', 'touches.sh'), ['workflows'], { input: '.claude/workflows/review-queue.js\n', encoding: 'utf8' })
    if (touched.status !== 0) fail(`a change to review-queue.js alone does not run this companion: .github/touches.sh workflows exited ${touched.status}: ${touched.error ? touched.error.message : touched.stderr}`)
  }

  // 19. A Replay field holding only a pair of quotes, or only whitespace, is empty (#299). On
  //     2026-10-22 no pending-writes file existed, and the Replay agent returned pending, renamed and
  //     reason as the two-character string "" (its result in that morning's workflow record, the
  //     counts all zero), which the run read as a stop: "Replay stopped at line 0 of \"\": \"\"".
  //     The first case is that result; the second, a real stop, must still be refused by its line.
  checks++
  {
    const ZERO = { applied: 0, skipped: 0, failed: 0 }
    const OCT22 = { counts: { comment: ZERO, edit: ZERO, close: ZERO, create: ZERO }, pending: '""', renamed: '""', stoppedAt: 0, reason: '""' }
    const replayLine = (t) => (/### Replay\n\n- (.*)\n/.exec(t) || [])[1] || ''
    const NOTHING = 'comment 0 applied, 0 skipped, 0 failed; edit 0 applied, 0 skipped, 0 failed; close 0 applied, 0 skipped, 0 failed; create 0 applied, 0 skipped, 0 failed; nothing was replayed'
    for (const [label, replay] of [
      ['2026-10-22\'s Replay result', OCT22],
      ['an empty reason', { ...OCT22, pending: '', renamed: '', reason: '' }],
      ['a reason of whitespace', { ...OCT22, pending: '', renamed: ' ', reason: ' \n ' }],
      ['a quoted empty reason padded with whitespace', { ...OCT22, reason: ' "" ' }],
    ]) {
      const { result } = await execute(newRepo(), { date: DATE }, { replay })
      if (result.refusals.length) fail(`${label}: refused ${JSON.stringify(result.refusals)}, expected none`)
      if (result.replay.reason !== '' || result.replay.renamed !== '') fail(`${label}: the run returns reason ${JSON.stringify(result.replay.reason)} and renamed ${JSON.stringify(result.replay.renamed)}, expected both empty`)
      if (replayLine(result.handover.text) !== NOTHING) fail(`${label}: the hand-over's Replay line is ${JSON.stringify(replayLine(result.handover.text))}, expected ${JSON.stringify(NOTHING)}`)
      if (/stopped/i.test(result.handover.text)) fail(`${label}: the hand-over says "stopped" with no line stopped`)
    }
    // A stop is a failed line (#319): the refusal keys on stoppedAt above zero, not on reason. A
    // reason the agent returned with no line stopped is no refusal and no "stopped" text, and is kept
    // in the Replay line as the agent's note; a numbered stop with no reason is still a stop.
    {
      const noted = await execute(newRepo(), { date: DATE }, { replay: { ...OCT22, pending: '', renamed: '', reason: 'no pending-writes file for 2026-10-21' } })
      if (noted.result.refusals.length) fail(`a reason with stoppedAt 0: refused ${JSON.stringify(noted.result.refusals)}, expected none`)
      if (/stopped/i.test(noted.result.handover.text)) fail('a reason with stoppedAt 0: the hand-over says "stopped"')
      if (!/; the agent noted: no pending-writes file for 2026-10-21/.test(replayLine(noted.result.handover.text))) fail(`a reason with stoppedAt 0: the Replay line ${JSON.stringify(replayLine(noted.result.handover.text))} drops the agent's note`)
      const bare = await execute(newRepo(), { date: DATE }, { replay: { ...OCT22, pending: '', renamed: '', stoppedAt: 2, reason: '""' } })
      if (!bare.result.refusals.some((r) => /^Replay stopped at line 2 of .*: no reason given$/.test(r))) fail(`a numbered stop with no reason: refusals ${JSON.stringify(bare.result.refusals)}`)
      if (!/; stopped at line 2: no reason given/.test(replayLine(bare.result.handover.text))) fail(`a numbered stop with no reason: the Replay line is ${JSON.stringify(replayLine(bare.result.handover.text))}`)
      // A failed count is a failed line even when the agent leaves stoppedAt at 0, which contradicts
      // its prompt as 2026-10-22's '""' did: it is still refused, never kept as a note (#319 review;
      // CODING_STANDARDS.md -> "A check fails closed").
      const unnumbered = await execute(newRepo(), { date: DATE }, { replay: { ...OCT22, pending: '', renamed: '', counts: { comment: { applied: 1, skipped: 0, failed: 1 }, edit: ZERO, close: ZERO, create: ZERO }, reason: 'HTTP 502: Bad Gateway' } })
      if (!unnumbered.result.refusals.some((r) => /^Replay stopped at a line it did not number of .*: HTTP 502: Bad Gateway$/.test(r))) fail(`a failed count with stoppedAt 0: refusals ${JSON.stringify(unnumbered.result.refusals)}`)
      if (!/; stopped at a line it did not number: HTTP 502/.test(replayLine(unnumbered.result.handover.text)) || /the agent noted/.test(unnumbered.result.handover.text)) fail(`a failed count with stoppedAt 0: the Replay line is ${JSON.stringify(replayLine(unnumbered.result.handover.text))}`)
    }
    const PENDING = `/tmp/morning-tests-repo/.scratch/overnight/log/pending-${DATE}.jsonl`
    const real = await execute(newRepo(), { date: DATE }, { replay: { counts: { comment: { applied: 2, skipped: 0, failed: 1 }, edit: ZERO, close: ZERO, create: ZERO }, pending: PENDING, renamed: '', stoppedAt: 3, reason: 'HTTP 502: Bad Gateway (https://api.github.com/graphql)' } })
    const want = `Replay stopped at line 3 of ${PENDING}: HTTP 502: Bad Gateway (https://api.github.com/graphql)`
    if (!real.result.refusals.includes(want)) fail(`a real stop: refusals ${JSON.stringify(real.result.refusals)}, expected ${JSON.stringify(want)}`)
    if (!/; stopped at line 3: HTTP 502/.test(replayLine(real.result.handover.text)) || /nothing was replayed/.test(real.result.handover.text)) fail(`a real stop: the hand-over's Replay line is ${JSON.stringify(replayLine(real.result.handover.text))}`)
    // A pending file Replay read and left unrenamed is a replay that did not finish (#895): the prompt
    // renames it only when every line is applied, so with no line failed it stopped at a line it did
    // not name. Its reason is refused as that stop, never kept as a note; one with no reason is still
    // a stop (CODING_STANDARDS.md -> "A check fails closed"). A renamed file is a finished replay, and
    // its reason stays the agent's note.
    const UNNAMED = 'a line it did not name (no line failed, but the pending file was left unrenamed)'
    for (const [label, reason, said] of [
      ['an unrenamed file with a reason', 'gh: error connecting to api.github.com', 'gh: error connecting to api.github.com'],
      ['an unrenamed file with no reason', '', 'no reason given'],
    ]) {
      const left = await execute(newRepo(), { date: DATE }, { replay: { ...OCT22, counts: { comment: { applied: 1, skipped: 0, failed: 0 }, edit: ZERO, close: ZERO, create: ZERO }, pending: PENDING, renamed: '', reason } })
      const wantLeft = `Replay stopped at ${UNNAMED} of ${PENDING}: ${said}`
      if (!left.result.refusals.includes(wantLeft)) fail(`${label}: refusals ${JSON.stringify(left.result.refusals)}, expected ${JSON.stringify(wantLeft)}`)
      if (!replayLine(left.result.handover.text).includes(`; stopped at ${UNNAMED}: ${said}`) || /the agent noted/.test(left.result.handover.text)) fail(`${label}: the hand-over's Replay line is ${JSON.stringify(replayLine(left.result.handover.text))}`)
    }
    const finished = await execute(newRepo(), { date: DATE }, { replay: { ...OCT22, counts: { comment: { applied: 1, skipped: 0, failed: 0 }, edit: ZERO, close: ZERO, create: ZERO }, pending: PENDING, renamed: PENDING.replace(/\.jsonl$/, '.replayed.jsonl'), reason: 'one comment already posted' } })
    if (finished.result.refusals.length) fail(`a renamed file with a reason: refused ${JSON.stringify(finished.result.refusals)}, expected none`)
    if (!/; the agent noted: one comment already posted/.test(replayLine(finished.result.handover.text)) || /stopped/i.test(finished.result.handover.text)) fail(`a renamed file with a reason: the hand-over's Replay line is ${JSON.stringify(replayLine(finished.result.handover.text))}`)
    // A relaunch after a finished replay finds only the replayed file. The stub cannot show what a real
    // agent returns there, so the prompt itself must pin pending and renamed to "" on that branch: an
    // agent that echoed the pending path it probed, with nothing renamed this morning, would be read
    // as the unrenamed stop above.
    const rp = finished.prompt('replay')
    const onlyReplayed = /If only the replayed file exists[^.]*?: ([^]*?)Otherwise/.exec(rp)
    if (!onlyReplayed) fail('the Replay prompt has no branch for a morning that finds only the replayed file')
    else if (!/pending and renamed as ""/.test(onlyReplayed[1])) fail(`the Replay prompt's replayed-only branch does not return pending and renamed as "": ${JSON.stringify(onlyReplayed[1])}`)
  }

  // 19a. Replay carries no comment (#319): its issue read asks for no body or comments, and its
  //      return has neither. The Apply phase reads the comments itself, after Verify and before the
  //      classifier, on every path Verify can end, and its read fails closed: a reader that returns
  //      nothing, reports an error or reads another issue is named, nothing is sorted or applied, and
  //      the hand-over does not call Apply dry. Every Confirm and override case above reads its
  //      answers through this reader alone, since the stub serves the comments to nobody else.
  checks++
  {
    // Replay is the morning's; the comments are read by the after pass's Apply (#1082 Q14).
    const okM = await execute(newRepo(), { date: DATE })
    const ok = await execute(newRepo(), AFTER_ARGS)
    const rp = okM.prompt('replay')
    const reads = [...rp.matchAll(/`([^`]*gh issue view <number>[^`]*)`/g)]
    if (!reads.length) fail('the Replay prompt names no `gh issue view <number>` command, so its fields were not checked')
    for (const m of reads) if (/comments|body/.test(m[1])) fail(`the Replay prompt still reads the issue's comments or body: ${m[1]}`)
    const schema = (okM.calls.find((c) => c.label === 'replay') || {}).schema || {}
    const issueProps = Object.keys(((schema.properties || {}).issue || {}).properties || {})
    if (issueProps.includes('comments') || issueProps.includes('body')) fail(`Replay's schema still returns ${issueProps.join(', ')}`)
    const order = ['after', 'comments', 'classify'].map((l) => ok.labels.indexOf(l))
    if (order.some((i) => i < 0) || !(order[0] < order[1] && order[1] < order[2])) fail(`the comments reader does not run after the landing's agent and before the classifier: ${ok.labels.join(', ')}`)
    if (ok.labels.filter((l) => l === 'comments').length !== 1) fail(`the comments were read ${ok.labels.filter((l) => l === 'comments').length} times`)
    const cp = ok.prompt('comments')
    if (!new RegExp(`gh issue view ${ISSUE} --json number,comments`).test(cp)) fail('the comments reader does not read the run\'s issue by number')
    // The index returns no body: the jq the prompt hands the agent is run on gh's own shape, and what
    // it prints is held to the fields and sizes the index promises, whatever the prompt's wording. The
    // prose around the jq may name a body only to say there is none. (The stub above never runs the jq.)
    const jqOf = /--jq '([^']*)'/.exec(cp)
    if (!jqOf) fail('the comments index prompt carries no gh --jq filter to run')
    else {
      const canary = 'x'.repeat(300) + 'BODY-CANARY-' + 'z'.repeat(5000)
      const fromGh = JSON.stringify({ number: ISSUE, comments: [
        { author: { login: 'adammedford' }, createdAt: 'a', url: 'u1', body: 'Confirm Q1 to Q3.\n\n' + canary + '\n' },
        { author: { login: 'adammedford' }, createdAt: 'b', url: 'u2', body: '## Questions: #1, issue-1, T\r\n\n' + canary + '\n\n' },
        { author: { login: 'adammedford' }, createdAt: 'c', url: 'u3', body: 'é'.repeat(300) + canary },
      ] })
      const r = spawnSync('jq', ['-c', jqOf[1]], { input: fromGh, encoding: 'utf8' })
      if (r.error || r.status !== 0) fail(`the comments index jq did not run (jq is needed for this check): ${r.error ? r.error.message : r.stderr}`)
      else {
        const out = JSON.parse(r.stdout)
        const fields = ['author', 'bytes', 'createdAt', 'head', 'tail', 'url']
        if (out.number !== ISSUE || out.comments.length !== 3) fail(`the comments index jq returned ${r.stdout.slice(0, 200)}`)
        for (const c of out.comments) {
          if (Object.keys(c).sort().join() !== fields.join()) fail(`the comments index returns ${Object.keys(c).sort().join()}, not ${fields.join()}`)
          if (c.head.length > 200 || c.head.includes('BODY-CANARY')) fail('the comments index returns more of a body than its first 200 characters')
          if (typeof c.bytes !== 'number' || c.bytes < 5000) fail(`the comments index gives a size of ${c.bytes} for a body over 5000 bytes`)
        }
        if (out.comments[2].bytes !== Buffer.byteLength('é'.repeat(300) + canary)) fail(`the comments index counts ${out.comments[2].bytes} bytes, not the body's UTF-8 bytes`)
        if (out.comments.map((c) => c.tail).join() !== '1,2,0') fail(`the comments index counts the trailing newlines of ${JSON.stringify(out.comments.map((c) => c.tail))}, not 1,2,0`)
        if (!out.comments[1].head.startsWith('## Questions: #1, issue-1, T\r')) fail('the comments index trims or rewrites the head the readers judge')
      }
    }
    const prose = cp.replace(/--jq '[^']*'/, '')
    const bodyWords = [...prose.matchAll(/(.{0,3})\bbod(?:y|ies)\b/g)]
    if (!bodyWords.length || bodyWords.some((m) => !/no $/.test(m[1]))) fail(`the comments index prompt asks for bodies: ${bodyWords.map((m) => JSON.stringify(m[0])).join(', ')}`)
    // The index picks the questions and Confirm comments, not the carried list (comment 4), and packs
    // them in order into batches of at most BATCH_BYTES (a precaution after #659's 75 KB return was stopped
    // by a safety classifier, twice; that size is the cause is not established).
    const bp = ok.prompt('comments-batch:1')
    if (!/\.comments\[0,1,2,4\]/.test(bp)) fail(`the batch reader does not read the questions and Confirm comments alone, in order: ${(/\.comments\[[^\]]*\]/.exec(bp) || [''])[0]}`)
    const big = (n, kb) => comment(20 + n, `## Questions: ${cite(300 + n)}, issue-${300 + n}, Big ticket ${n}\n\n**Q${n}.** Big?\nRecommended: Yes.\n${PRE}\n${'x'.repeat(kb * 1000)}\n`, `2026-10-21T06:00:0${n}Z`)
    const wide = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([big(1, 10), big(2, 10), big(3, 30), CONFIRM]) })
    const batches = wide.labels.filter((l) => l.startsWith('comments-batch:'))
    if (batches.length !== 3) fail(`a 50 KB night: ${batches.length} batches, expected 3 of at most 24 KB: ${wide.labels.join(', ')}`)
    const at = (k) => (/\.comments\[([\d,]+)\]/.exec(wide.prompt(`comments-batch:${k}`)) || ['', ''])[1]
    if (at(1) !== '0,1' || at(2) !== '2' || at(3) !== '3') fail(`a 50 KB night: batches read ${[1, 2, 3].map(at).join(' | ')}, expected 0,1 | 2 | 3: a 30 KB comment rides alone`)
    if (!wide.result.apply.answers[3]) fail('a 50 KB night: the questions of a later batch were not read')
    // The index picks with the readers' own predicates (isQuestions, isConfirm), so what they would
    // read is never left out unread: a heading line ending \r, a heading after leading spaces, a
    // Confirm after blank lines. A Confirm by anyone but Adam and a note are not read, so not fetched.
    const crlf = { ...big(1, 0), body: big(1, 0).body.replace(/\n/g, '\r\n') }
    const padded = { ...big(2, 0), body: ' '.repeat(300) + big(2, 0).body }
    const lateConfirm = comment(40, '\n\n  Confirm Q1 to Q3 as pre-accepted.\n', '2026-10-21T08:00:00Z')
    const echoed = { ...comment(41, 'Confirm Q1 to Q3 as pre-accepted.', '2026-10-21T08:30:00Z'), author: 'someone-else' }
    const shaped = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([crlf, padded, big(3, 0), lateConfirm, comment(42, 'A review note.', '2026-10-21T09:00:00Z'), echoed]) })
    const shapedAt = (/\.comments\[([\d,]+)\]/.exec(shaped.prompt('comments-batch:1')) || ['', ''])[1]
    if (shapedAt !== '0,1,2,3') fail(`shaped heads: the batch reads ${shapedAt}, expected 0,1,2,3 (a \\r heading, a padded heading, a plain one, a late Confirm; not the note nor another author's Confirm)`)
    for (const q of [1, 2, 3]) if (!shaped.result.apply.answers[q]) fail(`shaped heads: Q${q} was not read: ${JSON.stringify(shaped.result.refusals)}`)
    if (shaped.result.refusals.length) fail(`shaped heads: refused: ${JSON.stringify(shaped.result.refusals)}`)
    // A head full of blanks cannot show the pattern the readers look for, so its comment is read whole.
    const blank = { ...comment(43, ' '.repeat(250) + '\nA note, far down.\n', '2026-10-21T09:30:00Z') }
    const blanked = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([big(1, 0), blank]) })
    const blankAt = (/\.comments\[([\d,]+)\]/.exec(blanked.prompt('comments-batch:1')) || ['', ''])[1]
    if (blankAt !== '0,1') fail(`a head of blanks: the batch reads ${blankAt}, expected 0,1: a comment whose head cannot be judged is read whole`)
    // A heading whose head is cut before its second comma cannot be judged on the head either: HEADING
    // matches the whole body's first line but not its first 200 characters, and it has 40 or more
    // visible characters, so only the cut-heading rule keeps it from being dropped without a word.
    const longHeading = { ...comment(44, ' '.repeat(130) + `## Questions: ${cite(344)}, ` + 'f'.repeat(80) + ', Cut ticket\n\n**Q9.** Cut?\nRecommended: Yes.\n' + PRE + '\n', '2026-10-21T09:45:00Z') }
    const cutAt = (r) => (/\.comments\[([\d,]+)\]/.exec(r.prompt('comments-batch:1')) || ['', ''])[1]
    const cut = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([big(1, 0), longHeading]) })
    if (cutAt(cut) !== '0,1') fail(`a heading cut before its second comma: the batch reads ${cutAt(cut)}, expected 0,1: a comment the readers would read is never dropped unread`)
    if (!cut.result.apply.answers[9] && !cut.result.refusals.length) fail('a heading cut before its second comma: its question was neither read nor refused')
    // Nor can one cut at its second comma or at the space after it (#832): the head's trimmed line
    // then ends in that comma, so HEADING, which needs ", " after the second field, fails on it, though
    // the whole line matches. 130 blanks and "## Questions: #345, " are 150 characters; the second
    // field's length puts the cut at character 200.
    const commaCut = (n, field) => comment(n, ' '.repeat(130) + `## Questions: ${cite(345)}, ` + field + ', Cut ticket\n\n**Q9.** Cut?\nRecommended: Yes.\n' + PRE + '\n', '2026-10-21T09:46:00Z')
    for (const [why, c, tail] of [
      ['at its second comma', commaCut(46, 'g'.repeat(49)), 'g,'],
      ['at the space after its second comma', commaCut(47, 'g'.repeat(48)), 'g, '],
    ]) {
      const head = c.body.slice(0, 200)
      if (head.includes('\n') || !head.endsWith(tail) || c.body.length <= 200) fail(`a heading cut ${why}: the fixture's head ends ${JSON.stringify(head.slice(-6))}, not ${JSON.stringify(tail)}`)
      const r = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([big(1, 0), c]) })
      if (cutAt(r) !== '0,1') fail(`a heading cut ${why}: the batch reads ${cutAt(r)}, expected 0,1: a comment the readers would read is never dropped unread`)
      if (!r.result.apply.answers[9] && !r.result.refusals.length) fail(`a heading cut ${why}: its question was neither read nor refused`)
    }
    // A note of the same length, whose head is no heading's start, is still left out.
    const longNote = comment(45, ' '.repeat(130) + 'A review note of some length, ' + 'n'.repeat(80) + '\nAnd more.\n', '2026-10-21T09:50:00Z')
    const noted = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([big(1, 0), longNote]) })
    if (cutAt(noted) !== '0') fail(`a long note: the batch reads ${cutAt(noted)}, expected 0: only a comment the readers could read is fetched`)
    // The cut-heading rule judges only a head whose first line is cut (#833). A full-length head with a
    // newline in it shows its first line whole, so HEADING decides it: here "## Questions: #346, issue-346"
    // has two fields, is no heading, and is left out. With no comma after the newline the trimmed head
    // still matches HEADING_CUT, whose [^,]* runs across lines, so only the newline clause leaves it out.
    const twoFields = comment(48, '## Questions: #346, issue-346\n\n' + 'n'.repeat(250) + '\n', '2026-10-21T09:55:00Z')
    const twoHead = twoFields.body.slice(0, 200)
    if (twoFields.body.length <= 200 || !twoHead.includes('\n') || twoHead.slice(twoHead.indexOf('\n')).includes(',')) fail(`a whole first line: the fixture's head ${JSON.stringify(twoHead.slice(0, 40))} is short of 200 characters, has no newline, or has a comma after it`)
    const whole = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([big(1, 0), twoFields]) })
    if (cutAt(whole) !== '0') fail(`a whole first line that is no heading: the batch reads ${cutAt(whole)}, expected 0: a head whose first line is whole is judged by HEADING, not by the cut-heading rule`)
    // A reader that changes a body (2026-11-02: a dropped **Q46.** marker, twice) is caught against the
    // index: re-read alone it is accepted, and a body still changed after the re-reads is refused by name.
    const first = await execute(newRepo(), AFTER_ARGS, { mangle: 'first' })
    if (!first.labels.some((l) => /^comments-batch:\d+-retry1$/.test(l))) fail(`a changed body: no re-read: ${first.labels.join(', ')}`)
    if (first.result.refusals.length || !first.result.apply.answers[4]) fail(`a changed body, faithful on re-read: not read: ${JSON.stringify(first.result.refusals)}`)
    const always = await execute(newRepo(), AFTER_ARGS, { mangle: 'always' })
    if (!always.result.refusals.some((x) => x.includes(`${URL(ISSUE)}#issuecomment-1: `) && x.includes(', on the last of 3 reads'))) fail(`a body changed on every read: not refused by its URL: ${JSON.stringify(always.result.refusals)}`)
    if (!always.labels.includes('comments-batch:1-retry2') || always.labels.some((l) => /-retry3$/.test(l))) fail(`a body changed on every read: not re-read exactly twice: ${always.labels.join(', ')}`)
    // Each of the index's two fields is checked on its own: a body of the same bytes with another head, and
    // one with the same head and another length, are each refused.
    const head = await execute(newRepo(), AFTER_ARGS, { mangle: 'head' })
    if (!head.result.refusals.some((x) => /#issuecomment-1: its first characters differ from the index, on the last of 3 reads/.test(x))) fail(`a body with the same bytes and another head: not refused: ${JSON.stringify(head.result.refusals)}`)
    const tail = await execute(newRepo(), AFTER_ARGS, { mangle: 'tail' })
    if (!tail.result.refusals.some((x) => /#issuecomment-1: \d+ bytes returned, \d+ in the index, on the last of 3 reads/.test(x))) fail(`a body with the same head and another length: not refused: ${JSON.stringify(tail.result.refusals)}`)
    // The refusal's first count is what the reader returned, not what the restore made of it (#1097; #1084's
    // diagnosis rested on that number). 260 returned of 262 with tail 2 restores to 261; a return of 262 that
    // restores to 261 would otherwise read as 262 against 262. A fault no restore touched keeps the two-count
    // form the 'tail' case above holds. The last read's fault is the one named, so a reader that answers no
    // re-read names the first read's.
    const sized = comment(1, `## Questions: ${cite(300)}, issue-300, First ticket\n\n**Q1.** Sized?\nRecommended: Yes.\n${PRE}\n\n`.padEnd(260, 'x') + '\n\n', '2026-10-21T06:00:00Z')
    if (Buffer.byteLength(sized.body) !== 262 || !sized.body.endsWith('x\n\n')) fail(`#1097: the fixture is ${Buffer.byteLength(sized.body)} bytes, not 262 ending in two newlines`)
    const sizedIssue = issueWith([sized, ...QUESTIONS.slice(1), CONFIRM])
    for (const [why, served, count] of [
      ['a re-read that returns 260 of 262', { mangle: 'cut-newline' }, `: 260 bytes returned, 261 with its trailing newlines set to the index\'s 2, 262 in the index, on the last of 3 reads`],
      // The last read's fault is the one named (#1694): re-reads that return nothing name that.
      ['a first read that returns 260 of 262, and re-reads that return nothing', { mangle: 'cut-newline', nothingFrom: ['comments-batch:1-retry1', 'comments-batch:1-retry2'] }, ': returned nothing, on the last of 3 reads'],
      ['a read that returns 262 of 262 and restores to 261', { mangle: 'refill' }, `: 262 bytes returned, 261 with its trailing newlines set to the index\'s 2, 262 in the index, on the last of 3 reads`],
    ]) {
      const r = await execute(newRepo(), AFTER_ARGS, { issue: sizedIssue, ...served })
      if (!r.result.refusals.some((x) => x.includes(`${URL(ISSUE)}#issuecomment-1${count}`))) fail(`#1097: ${why}: the refusal does not read "${count}": ${JSON.stringify(r.result.refusals)}`)
    }
    // A reader that drops one trailing newline (#1071, #1084): the index counts the newlines a body ends in
    // and the script gives the body them back, with no re-read. A body that differs elsewhere is still refused.
    const withNewlines = issueWith([...QUESTIONS, { ...CONFIRM, body: CONFIRM.body + '\n\n' }])
    const lost = await execute(newRepo(), AFTER_ARGS, { issue: withNewlines, mangle: 'newline' })
    if (lost.result.refusals.length || lost.labels.some((l) => /-retry\d+$/.test(l))) fail(`a reader that drops a trailing newline: refused or re-read: ${JSON.stringify(lost.result.refusals)} ${lost.labels.join(', ')}`)
    // The re-read's own restore (#1096): a first read with another fault sends the comment to a re-read, and
    // the re-read drops a trailing newline. It is given back there too, so the one re-read is enough.
    if (!QUESTIONS[0].body.endsWith('\n')) fail('a re-read that drops a trailing newline: the fixture\'s first question comment ends in no newline')
    const relost = await execute(newRepo(), AFTER_ARGS, { mangle: 'reread-newline' })
    if (!relost.labels.includes('comments-batch:1-retry1')) fail(`a re-read that drops a trailing newline: the first read's fault sent nothing to a re-read: ${relost.labels.join(', ')}`)
    if (relost.result.refusals.length || relost.labels.includes('comments-batch:1-retry2') || !relost.result.apply.answers[4]) fail(`a re-read that drops a trailing newline: refused or re-read again: ${JSON.stringify(relost.result.refusals)} ${relost.labels.join(', ')}`)
    if (always.labels.includes('classify') || APPLIERS(always.labels).length) fail(`a body changed on every read: Apply ran: ${always.labels.join(', ')}`)
    if (/PHASE FILE|OUTPUT FILE/.test(cp)) fail('the comments reader writes a file, so a rerun could reuse stale comments')
    // The morning reads the index once, in its Hand-over (#1082 Q5), on a Verify stop too, and no body.
    const stopped = await execute(newRepo(), { date: DATE }, { verify: { outcome: 'stop', step: 3, reason: 'dirty' } })
    if (stopped.labels.filter((l) => l === 'comments').length !== 1 || stopped.labels.some((l) => l.startsWith('comments-batch:')) || stopped.calls.find((c) => c.label === 'comments').prompt === undefined) fail(`a Verify stop: the morning did not read the comments index once, for the hand-over alone: ${stopped.labels.join(', ')}`)
    for (const [label, served, named] of [
      ['a reader that returns nothing', { nothingFrom: ['comments'] }, /the comments reader returned nothing/],
      ['a reader that reports an error', { commentsError: 'HTTP 502' }, /could not read the comments of #226: HTTP 502/],
      ['a reader that read another issue', { commentsIssue: 98 }, /read the comments of #98, not #226/],
      // An index entry whose bytes or tail the restore cannot use names the field and the comment, and the
      // verified read reads no body (#1098, #1694).
      ['an index with no tail', { indexEntry: ({ tail: _, ...c }) => c }, /#issuecomment-1: its index entry has no tail, so nothing was read/],
      ['an index with a negative tail', { indexEntry: (c) => ({ ...c, tail: -1 }) }, /#issuecomment-1: its index entry has tail -1, so nothing was read/],
      ['an index with a fractional tail', { indexEntry: (c) => ({ ...c, tail: 1.5 }) }, /#issuecomment-1: its index entry has tail 1\.5, so nothing was read/],
      ['an index with a tail past its bytes', { indexEntry: (c) => ({ ...c, tail: c.bytes + 1 }) }, /#issuecomment-1: its index entry has tail \d+, so nothing was read/],
      ['an index with no bytes', { indexEntry: ({ bytes: _, ...c }) => c }, /#issuecomment-1: its index entry has no bytes, so nothing was read/],
      ['an index with negative bytes', { indexEntry: (c) => ({ ...c, bytes: -1 }) }, /#issuecomment-1: its index entry has bytes -1, so nothing was read/],
      ['an index with fractional bytes', { indexEntry: (c) => ({ ...c, bytes: 2.5 }) }, /#issuecomment-1: its index entry has bytes 2\.5, so nothing was read/],
      // A comment the read never returns under its key, every read, is named as left out (#1694).
      ['a body reader that returns another comment', { batchSwap: true }, /#issuecomment-9: was left out of the return, on the last of 3 reads/],
    ]) {
      const r = await execute(newRepo(), AFTER_ARGS, served)
      if (!r.result.refusals.some((x) => named.test(x)) || !named.test(r.result.handover.text)) fail(`${label}: not named in the refusals and the hand-over: ${JSON.stringify(r.result.refusals)}`)
      if (r.labels.includes('classify') || APPLIERS(r.labels).length) fail(`${label}: Apply ran: ${r.labels.join(', ')}`)
      if (/Apply: dry, no Confirm comment/.test(r.result.handover.text) || Object.keys(r.result.apply.answers).length) fail(`${label}: the hand-over reads an unread issue as one with no Confirm comment`)
      if (served.indexEntry && r.labels.some((l) => l.startsWith('comments-batch:'))) fail(`${label}: bodies were read against an index already refused: ${r.labels.join(', ')}`)
    }
    // The tail's edges: 0 and a body that is nothing but newlines are both counts the jq prints, so neither is
    // refused. The verified read's range check sees only the comments pickedOf picks, so the body of newlines
    // is HEAD_CHARS long or more: its head is undecidable, it is picked, and its tail equals its bytes.
    const NEWLINES = `${URL(ISSUE)}#issuecomment-98`
    const onlyNewlines = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...QUESTIONS, CONFIRM, comment(98, '\n'.repeat(250), '2026-10-21T08:00:00Z')]) })
    const NEWLINES_AT = String(QUESTIONS.length + 1)
    const batchAt = (c) => ((/\.comments\[([\d,]+)\]/.exec(String(c.prompt)) || [])[1] || '').split(',')
    if (!onlyNewlines.calls.some((c) => c.label.startsWith('comments-batch:') && batchAt(c).includes(NEWLINES_AT))) fail(`a body of newlines alone: no body reader read it, so its tail was never held to its bytes: ${onlyNewlines.labels.join(', ')}`)
    if (onlyNewlines.result.refusals.some((x) => x.includes(NEWLINES) || /its index entry has tail/.test(x))) fail(`a body of newlines alone, or a tail of 0: refused: ${JSON.stringify(onlyNewlines.result.refusals)}`)
    // The reader's schema says the same, so a reader is told before the script has to refuse it.
    const entry = stopped.calls.find((c) => c.label === 'comments').schema.properties.issue.properties.comments.items
    const sound = { author: 'a', createdAt: 'b', url: 'u', bytes: 1, head: 'h' }
    if (validate(entry, { ...sound, tail: 0 }).length) fail(`the index schema refuses a tail of 0: ${JSON.stringify(validate(entry, { ...sound, tail: 0 }))}`)
    if (!validate(entry, sound).length) fail('the index schema does not require tail')
    if (!validate(entry, { ...sound, tail: -1 }).length) fail('the index schema allows a negative tail')
  }

  // 19aa. The verified read's fault table (#1694), played through whole after-pass runs for both of its
  //       callers there: Apply's read of the questions and Confirm comments (comments-batch) and the read of
  //       the night's earlier After comment (handover-read). Each row bends the first read of both and leaves
  //       the second whole: Apply sorts the comments and the After comment goes out as a delta. The same row
  //       on every read names each comment with its last fault, and both callers fail closed: Apply sorts
  //       nothing and the After comment is posted whole. The Confirm comment and the earlier After comment
  //       end in a space before their newline, so a reader that drops trailing whitespace is caught.
  checks++
  {
    const AT_CONFIRM = `${URL(ISSUE)}#issuecomment-95`
    const AT_AFTER = `${URL(ISSUE)}#issuecomment-97`
    const A1 = afterText(await afterRun({ after: { ci: 'red' } }))
    const spaced = (c) => ({ ...c, body: c.body.replace(/\n*$/, '') + ' \n' })
    const night = issueWith([...AFTER_NIGHT.comments.map((c) => (c.url === AT_CONFIRM ? spaced(c) : c)), spaced(comment(97, `${A1}\n`, '2026-10-22T09:00:00Z'))])
    if (!night.comments.some((c) => c.url === AT_CONFIRM && c.body.endsWith(' \n')) || !night.comments.some((c) => c.url === AT_AFTER && c.body.endsWith(' \n'))) fail('#1694: the fault table\'s fixture holds no comment ending in a space')
    const READS = ['', '-retry1', '-retry2']
    const knobs = (knob, reads) => (knob === 'nothing'
      ? { nothingFrom: reads.flatMap((r) => [`comments-batch:1${r}`, `handover-read:1${r}`]) }
      : { readFault: Object.fromEntries(reads.flatMap((r) => [[`comments-batch:1${r}`, knob], [`handover-read:1${r}`, knob]])) })
    // CI is green here and was red under the earlier After comment, so a delta is due.
    const run = (served) => afterRun({ issue: night, ...served })
    const applyRefusal = (r) => r.result.refusals.find((x) => /were not all read/.test(x)) || ''
    const hoRefusal = (r) => r.result.refusals.find((x) => /earlier hand-over/.test(x)) || ''
    const COUNT = /: \d+ bytes returned, (\d+ with its trailing newlines set to the index's \d+, )?\d+ in the index, on the last of 3 reads/
    // [row, knob, the last fault named on every read: a pattern for the Confirm comment and the After comment, or null for no fault]
    for (const [row, knob, named] of [
      ['nothing', 'nothing', /: returned nothing, on the last of 3 reads/],
      ['a throw', 'throw', /: threw: the reader session ended before it returned, on the last of 3 reads/],
      ['an error', 'error', /: returned an error: HTTP 502 from gh, on the last of 3 reads/],
      ['empty but well-formed', 'empty', /: returned no item and no error, on the last of 3 reads/],
      ['a key left out', 'leftout', /: was left out of the return, on the last of 3 reads/],
      ['a stand-in for the text', 'standin', COUNT],
      ['a short text', 'short', COUNT],
      ['a long text', 'long', COUNT],
      ['a dropped trailing space', 'trim', COUNT],
      ['a key not asked for', 'stranger', null],
      ['a short tail', 'tail', null],
    ]) {
      const once = await run(knobs(knob, ['']))
      const retried = once.labels.filter((l) => /-retry\d+$/.test(l))
      if (applyRefusal(once) || !Object.keys(once.result.apply.answers).length || !once.labels.includes('classify')) fail(`#1694 ${row}, on the first read: Apply did not sort the comments the second read returned whole: ${applyRefusal(once)} ${once.labels.join(', ')}`)
      if (hoRefusal(once) || once.result.handover.mode !== 'delta') fail(`#1694 ${row}, on the first read: the After comment went out ${once.result.handover.mode}, not as a delta: ${hoRefusal(once)}`)
      if (named && !(retried.includes('comments-batch:1-retry1') && retried.includes('handover-read:1-retry1') && retried.length === 2)) fail(`#1694 ${row}, on the first read: not read again exactly once for each caller: ${once.labels.join(', ')}`)
      if (!named && retried.length) fail(`#1694 ${row}: read again, though it is no fault: ${once.labels.join(', ')}`)
      if (!named) continue
      const always = await run(knobs(knob, READS))
      const ar = applyRefusal(always)
      const hr = hoRefusal(always)
      const at = (x, url) => { const i = x.indexOf(`${url}: `); return i < 0 ? '' : x.slice(i + url.length).split(/; (?=https:)/)[0] }
      if (!named.test(at(ar, AT_CONFIRM))) fail(`#1694 ${row}, on every read: Apply's refusal does not name ${AT_CONFIRM} with its last fault: ${ar}`)
      if (Object.keys(always.result.apply.answers).length || always.labels.includes('classify') || APPLIERS(always.labels).length) fail(`#1694 ${row}, on every read: Apply sorted or applied: ${always.labels.join(', ')}`)
      if (!named.test(at(hr, AT_AFTER)) || always.result.handover.mode !== 'whole' || afterText(always) !== always.result.handover.text) fail(`#1694 ${row}, on every read: the After comment went out ${always.result.handover.mode}, or the refusal does not name ${AT_AFTER} with its last fault: ${hr}`)
      // The budget (box 7): each reader starts VERIFIED_READS times in all, and the return counts them.
      const readers = (p) => always.labels.filter((l) => l.startsWith(p)).length
      if (readers('comments-batch:') !== 3 || readers('handover-read:') !== 3 || always.labels.filter((l) => !/^(comments-batch|handover-read):/.test(l)).length > 7 || always.result.agents !== always.labels.length) fail(`#1694 ${row}, on every read: the after pass started ${always.labels.join(', ')}, and counts ${always.result.agents}`)
    }
    // The header's agent budget states the bound the runs above count: each reader of a verified read, in the
    // morning, after and follow-ups passes, started VERIFIED_READS times at most, and VERIFIED_READS is 3.
    const src = fs.readFileSync(scriptPath, 'utf8')
    const budgetText = (/^\/\/ Agent budget:([\s\S]*?)\n\/\/\n/m.exec(src) || [])[1] || ''
    if ((/^const VERIFIED_READS = (\d+)$/m.exec(src) || [])[1] !== '3' || (budgetText.match(/VERIFIED_READS/g) || []).length !== 4) fail(`#1694: the header's agent budget does not name VERIFIED_READS for the hand-over, body, record and follow-ups readers, or VERIFIED_READS is not the 3 reads counted: ${budgetText.slice(0, 200)}`)
    // A read again asks only for what is still missing, packed by the same budget: a key left out on the
    // first read of a two-batch night is read again alone, and the batch that came back whole is not.
    const big = (n, kb) => comment(20 + n, `## Questions: ${cite(300 + n)}, issue-${300 + n}, Big ticket ${n}\n\n**Q${n}.** Big?\nRecommended: Yes.\n${PRE}\n${'x'.repeat(kb * 1000)}\n`, `2026-10-21T06:00:0${n}Z`)
    const two = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([big(1, 10), big(2, 10), big(3, 30), CONFIRM]), readFault: { 'comments-batch:1': 'leftout' } })
    const again = two.labels.filter((l) => /^comments-batch:\d+-retry\d+$/.test(l))
    if (again.join() !== 'comments-batch:1-retry1' || (/\.comments\[([\d,]+)\]/.exec(two.prompt('comments-batch:1-retry1')) || [])[1] !== '1' || applyRefusal(two)) fail(`#1694: a key left out of one batch of three was not read again alone: ${two.labels.join(', ')}; ${two.prompt('comments-batch:1-retry1').match(/\.comments\[[^\]]*\]/)}; ${applyRefusal(two)}`)
    // The re-read is told what the last read returned.
    if (!two.prompt('comments-batch:1-retry1').includes(`${URL(ISSUE)}#issuecomment-22: was left out of the return`)) fail('#1694: the read again is not told what the last read returned')
    // The batch prompt's jq, run on gh's own shape, prints the items the verified read holds: each comment's
    // URL as its key and its body as its text, byte for byte, with its author and time.
    const jqOf = /--jq '([^']*)'/.exec(two.prompt('comments-batch:1'))
    const fromGh = JSON.stringify({ comments: [
      { author: { login: 'adammedford' }, createdAt: 'a', url: 'u1', body: 'Confirm Q1. \n\n' },
      { author: { login: 'adammedford' }, createdAt: 'b', url: 'u2', body: '## Questions: é\r\n' },
    ] })
    const jr = jqOf ? spawnSync('jq', ['-c', jqOf[1]], { input: fromGh, encoding: 'utf8' }) : null
    if (!jr || jr.error || jr.status !== 0) fail(`#1694: the batch prompt's jq did not run: ${jr ? (jr.error ? jr.error.message : jr.stderr) : 'no --jq'}`)
    else {
      const items = JSON.parse(jr.stdout)
      const schema = two.calls.find((c) => c.label === 'comments-batch:1').schema.properties.items
      if (validate(schema, items).length || JSON.stringify(items) !== JSON.stringify([{ key: 'u1', text: 'Confirm Q1. \n\n', author: 'adammedford', createdAt: 'a' }, { key: 'u2', text: '## Questions: é\r\n', author: 'adammedford', createdAt: 'b' }])) fail(`#1694: the batch prompt's jq prints ${jr.stdout}`)
    }
    // A field the item carries that its entry carries too must equal it: a body returned under its own URL
    // with another comment's author is read again, and named when it never comes back right.
    const forged = await execute(newRepo(), AFTER_ARGS, { readFault: { 'comments-batch:1': 'author', 'comments-batch:1-retry1': 'author', 'comments-batch:1-retry2': 'author' } })
    if (!/#issuecomment-9: its author is "someone-else", not the index's "adammedford", on the last of 3 reads/.test(applyRefusal(forged))) fail(`#1694: an item whose author differs from its entry's was not named: ${applyRefusal(forged)}`)
  }

  // 19ab. The follow-ups record bodies through the verified read (#1717), its third caller, in whole
  //       follow-ups passes. Each fault row bends the first read and leaves the second whole: both rows are
  //       filed and the checkpoint advances. The same fault on every read names each body with its last fault,
  //       files nothing from it and keeps the checkpoint. The entries are the real discovery reader's, over
  //       the bodies served: a comment and a COMMENTED review, each ending in a space before its newline, so
  //       a reader that drops trailing whitespace is caught.
  checks++
  {
    const PRL = (n) => `https://github.com/adammedford/spa-platform/pull/${n}`
    const CP = '2026-10-29T10:00:00Z'
    const S1 = '2026-10-30T09:00:00Z'
    const AT = '2026-10-29T13:00:00Z'
    const PRIOR = { since: CP, source: `${URL(528)}#issuecomment-1` }
    const windowOf = (r) => ((r.result.comment || { text: '' }).text.split('\n').filter((l) => l.startsWith('Follow-ups window: ')).pop() || '')
    const isAdvanced = (r) => windowOf(r).startsWith(`Follow-ups window: checkpoint advanced to ${S1};`)
    const isKept = (r) => windowOf(r).startsWith(`Follow-ups window: checkpoint kept at ${CP};`)
    const bodyOf = (finding, pad = 0) => `## Review\n\n${pad ? `${'x'.repeat(pad)}\n\n` : ''}## Follow-ups\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n| ${finding} | Spec | .claude/workflows/morning.js | this record |\n\nReviewed ${sha('e')} against ${sha('f')}: merge \n`
    const onComment = (n, finding, pad) => ({ number: n, state: 'OPEN', mergedAt: '', comments: [{ body: bodyOf(finding, pad), author_association: 'OWNER', html_url: `${PRL(n)}#issuecomment-${n}`, created_at: AT }], reviews: [] })
    const onReview = (n, finding) => ({ number: n, state: 'OPEN', mergedAt: '', comments: [], reviews: [{ body: bodyOf(finding), author_association: 'OWNER', html_url: `${PRL(n)}#pullrequestreview-${n}`, submitted_at: AT, state: 'COMMENTED' }] })
    const F_C = 'A finding a comment record carries'
    const F_R = 'A finding a review record carries'
    const URL_C = `${PRL(771)}#issuecomment-771`
    const URL_R = `${PRL(772)}#pullrequestreview-772`
    const PAIR = { prs: [onComment(771, F_C), onReview(772, F_R)], filed: [] }
    const READS = ['', '-retry1', '-retry2']
    const pass = async (served) => { const env = newRepo(); const r = await execute(env, FU_ARGS, { window: PRIOR, startedAt: S1, followUps: PAIR, ...served }); return { ...r, titles: (env.filed || []).map((i) => i.title).sort() } }
    const readers = (r) => r.labels.filter((l) => l.startsWith('followups-batch:'))
    const recordsOf = (r, l) => (jsonAfter(r.prompt(l), 'RECORDS') || []).map((x) => x.pr).join()
    const knobs = (knob, reads) => (knob === 'nothing' ? { nothingFrom: reads.map((x) => `followups-batch:1${x}`) } : { readFault: Object.fromEntries(reads.map((x) => [`followups-batch:1${x}`, knob])) })
    // The unread entry of a body in the window line, from its URL to the next entry.
    const said = (r, url) => { const w = windowOf(r); const i = w.indexOf(`${url} was not read as the fetch index shows it: `); return i < 0 ? '' : w.slice(i).split(' | ')[0] }
    const COUNT = /: \d+ bytes returned, (\d+ with its trailing newlines set to the index's \d+, )?\d+ in the index, on the last of 3 reads$/
    for (const [row, knob, named] of [
      ['nothing', 'nothing', /: returned nothing, on the last of 3 reads$/],
      ['a throw', 'throw', /: threw: the reader session ended before it returned, on the last of 3 reads$/],
      ['an error', 'error', /: returned an error: HTTP 502 from gh, on the last of 3 reads$/],
      ['empty but well-formed', 'empty', /: returned no item and no error, on the last of 3 reads$/],
      ['a key left out', 'leftout', /: was left out of the return, on the last of 3 reads$/],
      ['a stand-in for the text', 'standin', COUNT],
      ['a short text', 'short', COUNT],
      ['a long text', 'long', COUNT],
      ['a dropped trailing space', 'trim', COUNT],
      ['another time', 'at', /: its at is "2026-10-01T00:00:00Z", not the index's "2026-10-29T13:00:00Z", on the last of 3 reads$/],
      ['another association', 'association', /: its association is "NONE", not the index's "OWNER", on the last of 3 reads$/],
      ['another state', 'state', /: its state is "DISMISSED", not the index's "(COMMENTED)?", on the last of 3 reads$/],
      ['a key not asked for', 'stranger', null],
      ['a short tail', 'tail', null],
    ]) {
      const once = await pass(knobs(knob, ['']))
      if (once.titles.join() !== [F_C, F_R].join() || !isAdvanced(once)) fail(`#1717 box 1, ${row}, on the first read: filed ${JSON.stringify(once.titles)}, not both rows, or the checkpoint did not advance:\n${windowOf(once)}`)
      if (readers(once).join() !== (named ? 'followups-batch:1,followups-batch:1-retry1' : 'followups-batch:1')) fail(`#1717 ${row}, on the first read: the record readers were ${readers(once).join(', ')}`)
      if (!named) continue
      const always = await pass(knobs(knob, READS))
      // leftout leaves the last body out and returns the other whole, which is filed from.
      const bent = knob === 'leftout' ? [URL_R] : [URL_C, URL_R]
      for (const url of bent) if (!named.test(said(always, url))) fail(`#1717 box 1, ${row}, on every read: the window line does not name ${url} with its last fault:\n${windowOf(always)}`)
      if (!isKept(always)) fail(`#1717 box 1, ${row}, on every read: the checkpoint did not stay:\n${windowOf(always)}`)
      if (always.titles.join() !== (knob === 'leftout' ? F_C : '')) fail(`#1717 box 1, ${row}, on every read: filed ${JSON.stringify(always.titles)}`)
      if (readers(always).length !== 3 || always.result.agents !== always.labels.length) fail(`#1717 ${row}, on every read: the pass started ${always.labels.join(', ')}, and counts ${always.result.agents}`)
    }
    // A body whose grammar fails at its index's byte count is not filed from, and is not read again: no hold
    // of the verified read caught it.
    const ungrammatical = await pass({ followUps: { ...PAIR, stripRecord: [771] } })
    if (ungrammatical.titles.join() !== F_R || !isKept(ungrammatical) || readers(ungrammatical).length !== 1 || !windowOf(ungrammatical).includes(`${URL_C} was returned without the record its index named`)) fail(`#1717 box 2: a body with no record line at its index's byte count: filed ${JSON.stringify(ungrammatical.titles)}, readers ${readers(ungrammatical).join(', ')}:\n${windowOf(ungrammatical)}`)

    // Box 3: the issues already filed come back as extras of every read. With the second body left out of the
    // first read, the read again asks for it alone, so the first body's issue is only in the first read's
    // extras and the second's only in the second's: neither row is filed again, and both are listed.
    const held = [[771, F_C, 871], [772, F_R, 872]].map(([pr, title, number]) => ({ number, title, body: `**Raised by:** ${cite(pr)}\n`, url: URL(number) }))
    const extras = await pass({ followUps: { ...PAIR, filed: held }, readFault: { 'followups-batch:1': 'leftout' } })
    if (recordsOf(extras, 'followups-batch:1-retry1') !== '772') fail(`#1717: a body left out of the first read was not read again alone: ${recordsOf(extras, 'followups-batch:1-retry1')}`)
    if (extras.labels.includes('followups-file') || extras.titles.length || (extras.result.followUps.already || []).map((a) => a.number).sort().join() !== '871,872' || !isAdvanced(extras)) fail(`#1717 box 3: rows issues already hold were sent to be filed again, or are not listed as filed: ${JSON.stringify(extras.titles)}, already ${JSON.stringify(extras.result.followUps.already)}\n${windowOf(extras)}`)
    const one = await pass({ followUps: { ...PAIR, filed: [held[0]] } })
    if (one.titles.join() !== F_R) fail(`#1717 box 3: with the first row's issue filed, the pass filed ${JSON.stringify(one.titles)}`)

    // The packing: 24,000 bytes a reader, in order, a larger body alone; the read again is told what the
    // last returned; and no two readers of a pass are given one OUTPUT FILE.
    const packed = await pass({ followUps: { prs: [onComment(781, 'Packed one', 10000), onComment(782, 'Packed two', 10000), onComment(783, 'Packed three', 30000), onComment(784, 'Packed four', 10000)], filed: [] }, readFault: { 'followups-batch:1': 'leftout' } })
    const asked = readers(packed).map((l) => `${l}=${recordsOf(packed, l)}`).join(' ')
    if (asked !== 'followups-batch:1=781,782 followups-batch:2=783 followups-batch:3=784 followups-batch:1-retry1=782') fail(`#1717: the record bodies were packed as ${asked}`)
    if (!packed.prompt('followups-batch:1-retry1').includes(`${PRL(782)}#issuecomment-782: was left out of the return`)) fail('#1717: the read again is not told what the last read returned')
    const files = readers(packed).map((l) => (/^OUTPUT FILE: (\S+)$/m.exec(packed.prompt(l)) || [])[1])
    if (files.some((f) => !f) || new Set(files).size !== files.length) fail(`#1717: record readers share an OUTPUT FILE, or name none: ${files.join(', ')}`)

    // The prompt's two jq programs, run on GitHub's own shapes, print the items the verified read holds.
    const prompt = extras.prompt('followups-batch:1')
    const schema = (extras.calls.find((c) => c.label === 'followups-batch:1') || { schema: { properties: {} } }).schema.properties.items
    for (const [what, re, gh, want] of [
      ['comment', /issues\/comments\/<id> --jq '([^']*)'/, { html_url: 'u1', created_at: 'a', author_association: 'OWNER', body: 'é\r\n \n\n', id: 1 }, { key: 'u1', text: 'é\r\n \n\n', at: 'a', association: 'OWNER', state: '' }],
      ['review', /pulls\/<pr>\/reviews\/<id> --jq '([^']*)'/, { html_url: 'u2', submitted_at: 'b', author_association: 'MEMBER', state: 'COMMENTED', body: 'r\n', id: 2 }, { key: 'u2', text: 'r\n', at: 'b', association: 'MEMBER', state: 'COMMENTED' }],
    ]) {
      const program = (re.exec(prompt) || [])[1]
      const jr = program ? spawnSync('jq', ['-c', program], { input: JSON.stringify(gh), encoding: 'utf8' }) : null
      if (!jr || jr.error || jr.status !== 0) { fail(`#1717: the record prompt's jq for a ${what} did not run: ${jr ? (jr.error ? jr.error.message : jr.stderr) : 'no --jq'}`); continue }
      const item = JSON.parse(jr.stdout)
      if (validate(schema, [item]).length || Object.keys(want).some((k) => item[k] !== want[k]) || Object.keys(item).length !== Object.keys(want).length) fail(`#1717: the record prompt's jq for a ${what} prints ${jr.stdout}`)
    }
  }

  // 19b. Replay checks for the pending-writes file before any replay step (#319). On 2026-10-22 it
  //      took 7.4 minutes and 108k tokens with no file to replay. The check is its own command, after
  //      the lookup and before the progress file, the first replay write and the issue read, and with
  //      no file the prompt sends the agent past every replay step.
  checks++
  {
    const p = (await execute(newRepo(), { date: DATE })).prompt('replay')
    const at = (re) => p.search(re)
    const check = at(/`test -e [^`]*\/pending-<date>\.jsonl[^`]*`/)
    const lookup = at(/Unless exactly one issue[^\n]*stop here/)
    if (check < 0) fail('the Replay prompt runs no `test -e` on the pending-writes file')
    else {
      if (!(lookup > 0 && lookup < check)) fail('the Replay prompt checks for the pending-writes file before the lookup')
      for (const [what, re] of [
        ['the progress file', /pending-<date>\.progress/],
        ['the first replayed comment', /gh issue comment <issue> --body-file/],
        ['the body comparison', /gh issue view <issue> --json body/],
        ['the issue read', /gh issue view <number>/],
      ]) {
        const w = at(re)
        if (w < 0) fail(`the Replay prompt names no ${what}, so the order was not checked`)
        else if (w < check) fail(`the Replay prompt reaches ${what} before it checks for the pending-writes file`)
      }
      if (!/If neither exists(?:(?!If only)[^\n])*skip to step 3/.test(p)) fail('the Replay prompt does not send an agent with no pending-writes file past every replay step')
    }
  }

  // 20. A re-run refreshes the description of the pull request an earlier morning opened (#300). The
  //     fixture is 2026-10-22's: #287's first description, as the morning wrote it at ed8d063, and the
  //     first-parent merges of the branch rebuilt to 76704c5, where "Merge task 6.7" became "Merge part
  //     of task 6.7". The refresh rewrites the head, the task-merge shas and the counts, moves 6.7 to
  //     Partial, keeps every other line byte for byte, and the hand-over names each line it rewrote.
  checks++
  {
    const NOW = '76704c53c36ea51a9a4a81a206b76de7cf46e98c'
    const reran = { verify: { head: NOW, prReused: true, prBody: BODY_287_FIRST, merges: MERGES_287 }, agentRecord: { verdict: 'hold', head: NOW, url: R287[1], reader: 'exit 1: hold' } }
    const r = await execute(newRepo(), { date: DATE }, reran)
    const wrote = (/BEGIN DESCRIPTION\n([\s\S]*)\nEND DESCRIPTION/.exec(r.prompt('pr-refresh')) || [])[1]
    if (r.labels.filter((l) => l === 'pr-refresh').length !== 1 || wrote === undefined) fail(`2026-10-22's re-run: dispatched ${r.labels.join(', ')}, expected one description writer`)
    const body = wrote || ''
    if (body !== (r.result.refresh || {}).body) fail('2026-10-22\'s re-run: the writer was given a description other than the one the run returns')
    const before = BODY_287_FIRST.split('\n')
    const after = body.split('\n')
    const headLine = (ls) => ls.find((l) => l.startsWith('Overnight issue: '))
    if (headLine(after) !== `Overnight issue: ${cite(286)}. Base \`${F287}\`, head \`${NOW}\`. 14 integrated, 2 partial, 1 failed, 7 skipped (blocked by the failed one).`) fail(`2026-10-22's re-run: the head line reads ${JSON.stringify(headLine(after))}`)
    // The task-merge shas, each read from the merge the branch reports for its task.
    const section = (ls, name) => { const at = ls.indexOf(`## ${name}`); const rows = []; for (let i = at + 4; i < ls.length && ls[i].startsWith('|'); i++) rows.push(ls[i]); return rows }
    const rowsOf = (ls, name) => section(ls, name).map((l) => l.split('|').map((c) => c.trim())).map((c) => [c[1], (/`([0-9a-f]+)`/.exec(c[3]) || [])[1]])
    const lastMerge = new Map(MERGES_287.map((m) => [/^Merge (?:part of )?task ([^\s:]+):/.exec(m.subject)[1], m]))
    for (const [name, partial] of [['Integrated', false], ['Partial', true]]) {
      for (const [task, short] of rowsOf(after, name)) {
        const m = lastMerge.get(task)
        if (!m || !m.sha.startsWith(short) || /^Merge part of/.test(m.subject) !== partial) fail(`2026-10-22's re-run: the ${name} row ${task} names ${short}, but its merge on the branch is ${m && m.sha} "${m && m.subject}"`)
      }
    }
    if (rowsOf(after, 'Integrated').length !== 14 || rowsOf(after, 'Partial').length !== 2) fail(`2026-10-22's re-run: ${rowsOf(after, 'Integrated').length} Integrated and ${rowsOf(after, 'Partial').length} Partial rows, expected 14 and 2`)
    if (rowsOf(after, 'Integrated').some(([t]) => t === '6.7') || !section(after, 'Partial').includes('| 6.7 | #62 | `340fd07` (+ `eab8420`, roadmap refresh) |')) fail(`2026-10-22's re-run: 6.7 did not move to Partial with its new merge: ${JSON.stringify(section(after, 'Partial'))}`)
    // Every line the rewrite does not own is kept, byte for byte and in order: the Outstanding and
    // Evidence lines, the Closes and Ticket lines, the Failed table, the prose.
    const owned = (ls) => { const skip = new Set([...section(ls, 'Integrated'), ...section(ls, 'Partial'), headLine(ls)]); return ls.filter((l) => !skip.has(l)) }
    if (JSON.stringify(owned(after)) !== JSON.stringify(owned(before))) fail('2026-10-22\'s re-run: a line the rewrite does not own changed')
    for (const kept of before.filter((l) => /^(Outstanding( test ids)?|Evidence):/.test(l))) if (!after.includes(kept)) fail(`2026-10-22's re-run: the line ${JSON.stringify(kept.slice(0, 60))} was not kept verbatim`)
    if (before.filter((l) => /^(Outstanding( test ids)?|Evidence):/.test(l)).length !== 3) fail('2026-10-22\'s fixture lost its Outstanding and Evidence lines, so the check above read nothing')
    // The hand-over names every line that changed, as it read before and after.
    const ho = r.result.handover.text
    const changed = before.filter((l) => !after.includes(l))
    if (changed.length < 15) fail(`2026-10-22's re-run: only ${changed.length} lines changed, so the hand-over check reads too little`)
    for (const l of [...changed, ...after.filter((x) => !before.includes(x))]) if (!ho.includes(l.replace(/`/g, "'"))) fail(`2026-10-22's re-run: the hand-over does not name the rewritten line ${JSON.stringify(l)}`)
    if (!ho.includes(`### Pull request description\n\n- ${cite(400)}'s description named ed8d0633e9c1360fb7c2e425f63237676f4db648, not ${NOW}; rewritten`)) fail(`2026-10-22's re-run: the hand-over's description section reads ${JSON.stringify((/### Pull request description\n\n[^\n]*/.exec(ho) || [''])[0])}`)
    if (r.result.refusals.some((x) => /description/.test(x))) fail(`2026-10-22's re-run: refused ${JSON.stringify(r.result.refusals)}`)

    // Heads that match leave the description untouched: the description as it was rewritten by hand,
    // naming 76704c5 short, dispatches no writer.
    const BODY_287_NOW = BODY_287_FIRST.replace(/head `ed8d0633e9c1360fb7c2e425f63237676f4db648`\. 15 integrated, 1 partial/, 'head `76704c5`. 14 integrated, 2 partial')
    if (BODY_287_NOW === BODY_287_FIRST) fail('the matching-head fixture is the stale one')
    const same = await execute(newRepo(), { date: DATE }, { ...reran, verify: { ...reran.verify, prBody: BODY_287_NOW } })
    if (same.labels.includes('pr-refresh') || (same.result.refresh || {}).state !== 'untouched' || !/description names this head \(76704c5\); untouched/.test(same.result.handover.text)) fail(`heads that match: dispatched ${same.labels.join(', ')}, refresh ${JSON.stringify((same.result.refresh || {}).state)}`)
    // A pull request this run opened has no description to compare.
    const fresh = await execute(newRepo(), { date: DATE }, { verify: { merges: MERGES_287 } })
    if (fresh.labels.includes('pr-refresh') || (fresh.result.refresh || {}).state !== 'none') fail(`a pull request opened this run: dispatched ${fresh.labels.join(', ')}, refresh ${(fresh.result.refresh || {}).state}`)
    // Even when Verify hands back a description, one this run opened is never compared or rewritten.
    const opened = await execute(newRepo(), { date: DATE }, { ...reran, verify: { ...reran.verify, prReused: false } })
    if (opened.labels.includes('pr-refresh') || (opened.result.refresh || {}).state !== 'none') fail(`a pull request opened this run, returned with a description: dispatched ${opened.labels.join(', ')}, refresh ${(opened.result.refresh || {}).state}`)

    // A Closes line the rewrite keeps for a row now partial is named, never rewritten and never silent.
    const closing = BODY_287_FIRST.replace('Ticket: #62', 'Closes #62')
    const cl = await execute(newRepo(), { date: DATE }, { ...reran, verify: { ...reran.verify, prBody: closing } })
    if (!String((cl.result.refresh || {}).body).split('\n').includes('Closes #62')) fail('a Closes line for a row now partial was not kept verbatim')
    if (!cl.result.refusals.some((x) => /still carries "Closes #62" for 6\.7/.test(x))) fail(`a Closes line for a row now partial is not named: ${JSON.stringify(cl.result.refusals)}`)

    // Fails closed: a description with no head in the drafted form, or a row whose task has no merge on
    // the branch, is refused whole and nothing is written; a writer that did not edit is named.
    const headless = await execute(newRepo(), { date: DATE }, { ...reran, verify: { ...reran.verify, prBody: BODY_287_FIRST.replace(/, head `[0-9a-f]+`/, '') } })
    if (headless.labels.includes('pr-refresh') || !headless.result.refusals.some((x) => /names no head/.test(x))) fail(`a description naming no head: dispatched ${headless.labels.join(', ')}, refusals ${JSON.stringify(headless.result.refusals)}`)
    const stray = await execute(newRepo(), { date: DATE }, { ...reran, verify: { ...reran.verify, merges: MERGES_287.filter((m) => !/issue-198:/.test(m.subject)) } })
    if (stray.labels.includes('pr-refresh') || !stray.result.refusals.some((x) => /row for issue-198 names no task merge on the branch/.test(x))) fail(`a row with no merge on the branch: dispatched ${stray.labels.join(', ')}, refusals ${JSON.stringify(stray.result.refusals)}`)
    const blankRead = await execute(newRepo(), { date: DATE }, { ...reran, verify: { ...reran.verify, prBody: '' } })
    if (blankRead.labels.includes('pr-refresh') || !blankRead.result.refusals.some((x) => x.includes(`reused ${cite(400)} but returned no description`))) fail(`a reused pull request read with no description: dispatched ${blankRead.labels.join(', ')}, refusals ${JSON.stringify(blankRead.result.refusals)}`)
    const unwritten = await execute(newRepo(), { date: DATE }, { ...reran, refresh: { edited: false, reason: 'headRefOid is 1111111' } })
    if (!unwritten.result.refusals.some((x) => /was not rewritten: headRefOid is 1111111/.test(x)) || !/not rewritten \(headRefOid is 1111111\)/.test(unwritten.result.handover.text)) fail(`a writer that did not edit: refusals ${JSON.stringify(unwritten.result.refusals)}`)
    // The Verify prompt reads the open description and the first-parent merges, and edits neither.
    const vp = r.prompt('verify')
    if (!vp.includes('log --first-parent --merges --reverse') || !vp.includes('gh pr view <number> --json body --jq .body')) fail('the Verify prompt does not read the open description and the first-parent merges')
  }

  // 21. Both numbers on a question (#301). The overnight report now opens each question with its night-wide number
  //     and then its ticket-local one, "**Q2.** (#310 Q2)", and one its source does not number (a proposed steering
  //     change) with the night-wide number alone. The same comments in the old form and the new yield the same
  //     question numbers, recommendations and answers, and a ticket-local "#310 Q1" cited in a question or a
  //     recommendation opens no question of its own. The new form's marks are built from the two examples
  //     overnight.js's report prompt gives, read from that file, so a change to the markup the report is told to
  //     write is read here too (CODING_STANDARDS.md, "A guard reads the thing it guards").
  checks++
  {
    const overnightSrc = fs.readFileSync(path.join(here, 'overnight.js'), 'utf8')
    const both = /, as in "(\*\*Q\d+\.\*\*[^"]+)"/.exec(overnightSrc)
    const alone = /opens with the night-wide number alone, as in "([^"]+)"/.exec(overnightSrc)
    if (!both || !alone) fail(`both numbers: overnight.js's report prompt gives no ${!both ? 'two-number' : 'night-wide-only'} example to build the new form from`)
    // Each example's digits, in order, become this fixture's night-wide number, issue and ticket-local number.
    const mark = (ex, ...nums) => { let k = 0; return ex.replace(/\d+/g, () => String(nums[k++])) }
    const BOTH = (q, local) => (both ? mark(both[1], q, 310, local) : `**Q${q}.**`)
    const ALONE = (q) => (alone ? mark(alone[1], q) : `**Q${q}.**`)
    const ticket = (n, qs) => comment(n, `## Questions: ${cite(310)}, issue-310, Both numbers\n\n${qs}`, '2026-10-21T06:00:00Z')
    const OLD = ticket(50, `**Q1.** Add the term Morning branch?\nRecommended: Yes.\n${PRE}\n\n**Q2.** Rewrite the landing sentence, as #310 Q1 assumes?\nRecommended: Yes, after ${cite(310)} Q1.\n${PRE}\n\n**Q3.** Commit this guide sentence?\nRecommended: Yes.\nAnswer: open\n`)
    const NEW = ticket(50, `${BOTH(1, 1)} Add the term Morning branch?\nRecommended: Yes.\n${PRE}\n\n${BOTH(2, 2)} Rewrite the landing sentence, as #310 Q1 assumes?\nRecommended: Yes, after ${cite(310)} Q1.\n${PRE}\n\n${ALONE(3)} Commit this guide sentence?\nRecommended: Yes.\nAnswer: open\n`)
    if (both && !BOTH(2, 2).includes('310')) fail(`both numbers: the example ${both[1]} yielded ${BOTH(2, 2)}, which carries no ticket number`)
    const confirm = comment(51, 'Confirm Q1 to Q3, with the overrides below.\n\nQ2: no, keep the sentence\n', '2026-10-21T08:00:00Z')
    const old = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([OLD, confirm]) })
    const now = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([NEW, confirm]) })
    const sent = (r) => (jsonAfter(r.prompt('classify'), 'QUESTIONS') || []).map((q) => ({ q: q.q, recommendation: q.recommendation, answer: q.answer }))
    if (old.result.refusals.length || now.result.refusals.length) fail(`both numbers: refusals old ${JSON.stringify(old.result.refusals)}, new ${JSON.stringify(now.result.refusals)}`)
    if (Object.keys(now.result.apply.answers).join() !== '1,2,3') fail(`both numbers: the new form yielded questions ${Object.keys(now.result.apply.answers)}, expected 1,2,3`)
    if (JSON.stringify(now.result.apply.answers) !== JSON.stringify(old.result.apply.answers)) fail(`both numbers: answers differ, old ${JSON.stringify(old.result.apply.answers)}, new ${JSON.stringify(now.result.apply.answers)}`)
    if (!sent(old).length) fail('both numbers: the old form sent the classifier nothing, so the comparison read nothing')
    if (JSON.stringify(sent(now)) !== JSON.stringify(sent(old))) fail(`both numbers: the classifier was sent ${JSON.stringify(sent(now))} from the new form, ${JSON.stringify(sent(old))} from the old`)
  }

  // 21a. A pre-accepted question is one table row (#965). The overnight report puts the questions the standing answer
  //      covers in one table under "### Pre-accepted", one row each, and keeps the full form for the rest, above it.
  //      From a comment holding two full-form questions and a four-row table the reader yields six questions numbered
  //      Q1 to Q6, each row's recommendation its recommendation and the standing answer's yes its answer, so Apply
  //      sorts and sends the classifier exactly what it does for the same four written in the full form; the draft
  //      Confirm command covers all six on "Confirm Q1 to Q6."; and a full-form question with no Recommended: line
  //      above the table does not carry it. The row, its heading and its answer line are built from the example
  //      overnight.js's report prompt gives, read from that file (CODING_STANDARDS.md, "A guard reads the thing it
  //      guards"). The rows the reader refuses (an unnumbered row, a bare "Q5") and an options table outside the
  //      heading are rows of the questions case table, which 21b runs (#1699 Q8).
  checks++
  {
    const overnightSrc = fs.readFileSync(path.join(here, 'overnight.js'), 'utf8')
    const rowEx = /one row each, as in "(\| \*\*Q\d+\.\*\* \|[^"]+\|)"/.exec(overnightSrc)
    const lineEx = /^const PRE_LINE = '([^']+)' \+ DATE$/m.exec(overnightSrc)
    const headEx = /^const PRE_HEADING = '([^']+)'$/m.exec(overnightSrc)
    if (!rowEx || !lineEx || !headEx) fail(`pre-accepted rows: overnight.js's report prompt gives no ${!rowEx ? 'row example' : !lineEx ? 'answer line for the rows' : '"### Pre-accepted" heading'} to build the rows from`)
    const HEAD_LINE = headEx ? headEx[1] : '### Pre-accepted'
    const ANSWER_LINE = `${lineEx ? lineEx[1] : 'Answer for every row: yes, pre-accepted under the standing answer granted '}${DATE}`
    // The example's digits become the night-wide number, the issue and the ticket-local number, and its two
    // placeholder cells this fixture's question and recommendation.
    const row = (q, local, question, rec) => {
      if (!rowEx) return `| **Q${q}.** | (${cite(330)} Q${local}) | ${question} | ${rec} |`
      const nums = [q, 330, local]
      let k = 0
      const cells = rowEx[1].replace(/\d+/g, () => String(nums[k++])).split(' | ')
      cells[cells.length - 2] = question
      cells[cells.length - 1] = `${rec} |`
      return cells.join(' | ')
    }
    const FULL = `**Q1.** (${cite(330)} Q1) Keep port 5690 for the mock API, which contracts/ leaves open?\nRecommended: Yes, 5690.\nWhy: the plan names no port.\nAnswer: open\n\n**Q2.** (${cite(330)} Q2) Name the parameter store as the rotated keys' home?\nRecommended: Yes, the parameter store.\nWhy: the plan names it.\nAnswer: open\n`
    const FOUR = [[3, 3, 'Add the term Morning branch?', 'Yes, as worded in the record.'], [4, 4, 'Rewrite the landing sentence?', 'Yes.'], [5, 5, 'Split the guide section?', 'No split; one section.'], [6, 6, 'Hold the box until G2?', 'Yes, held.']]
    const TABLE = `${HEAD_LINE}\n\n${ANSWER_LINE}\n\n| Q | Ticket | Question | Recommended |\n| --- | --- | --- | --- |\n${FOUR.map((r) => row(...r)).join('\n')}\n`
    const ticket = (n, qs) => comment(n, `## Questions: ${cite(330)}, issue-330, Rows\n\n${qs}`, '2026-10-21T06:00:00Z')
    const ROWS = ticket(70, `${FULL}\n${TABLE}`)
    const ALL_FULL = ticket(70, `${FULL}\n${FOUR.map(([q, l, t, r]) => `**Q${q}.** (${cite(330)} Q${l}) ${t}\nRecommended: ${r}\n${PRE}\n`).join('\n')}`)
    const confirm = comment(71, 'Confirm Q1 to Q6.\n', '2026-10-21T08:00:00Z')
    const rows = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([ROWS, confirm]) })
    const full = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([ALL_FULL, confirm]) })
    const sent = (r) => (jsonAfter(r.prompt('classify'), 'QUESTIONS') || []).map((q) => ({ q: q.q, issue: q.issue, text: q.text, recommendation: q.recommendation, answer: q.answer }))
    if (rows.result.refusals.length || full.result.refusals.length) fail(`pre-accepted rows: refusals rows ${JSON.stringify(rows.result.refusals)}, full form ${JSON.stringify(full.result.refusals)}`)
    const answers = (rows.result.apply || {}).answers || {}
    if (Object.keys(answers).join() !== '1,2,3,4,5,6') fail(`pre-accepted rows: the comment yielded questions ${Object.keys(answers)}, expected 1 to 6`)
    for (const [q, , , rec] of FOUR) {
      const s = sent(rows).find((x) => x.q === q)
      if (!s || s.recommendation !== rec || (answers[q] || {}).verdict !== 'yes' || !(answers[q] || {}).confirmed) fail(`pre-accepted rows: Q${q} reached Apply as ${JSON.stringify({ sent: s, answer: answers[q] })}, not confirmed yes with the recommendation ${JSON.stringify(rec)}`)
    }
    if (!sent(full).length) fail('pre-accepted rows: the full form sent the classifier nothing, so the comparison read nothing')
    if (JSON.stringify(rows.result.apply.answers) !== JSON.stringify(full.result.apply.answers)) fail(`pre-accepted rows: Apply sorted the rows ${JSON.stringify(rows.result.apply.answers)}, the full form ${JSON.stringify(full.result.apply.answers)}`)
    if (JSON.stringify(sent(rows)) !== JSON.stringify(sent(full))) fail(`pre-accepted rows: the classifier was sent ${JSON.stringify(sent(rows))} from the rows, ${JSON.stringify(sent(full))} from the full form`)
    // Without a Confirm (dry), a row's yes goes on to the would-do list as a full-form yes does.
    const dry = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([ROWS]) })
    const dryFull = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([ALL_FULL]) })
    if (JSON.stringify((dry.result.apply || {}).answers) !== JSON.stringify((dryFull.result.apply || {}).answers) || JSON.stringify((dry.result.apply || {}).open) !== '[1,2]') fail(`pre-accepted rows, no Confirm: rows ${JSON.stringify(dry.result.apply)}, full form ${JSON.stringify(dryFull.result.apply)}`)

    // The draft Confirm command over that comment covers all six.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'confirm-draft-rows-'))
    made.push(dir)
    const COMMENTS = path.join(dir, 'comments.json')
    fs.writeFileSync(COMMENTS, JSON.stringify({ comments: [ROWS].map((c) => ({ author: { login: c.author }, body: c.body, createdAt: c.createdAt, url: c.url })) }))
    const DRAFT = path.join(dir, 'draft.md')
    fs.writeFileSync(DRAFT, 'Confirm Q1 to Q6.\n')
    const cli = spawnSync(process.execPath, [path.join(here, 'confirm_draft.mjs'), DRAFT, COMMENTS, '--json'], { encoding: 'utf8' })
    let cj = null
    try { cj = JSON.parse(cli.stdout) } catch { /* reported below */ }
    if (!cj || cj.total !== 6 || JSON.stringify(cj.coveredList) !== '[1,2,3,4,5,6]' || cj.confirmed !== 6 || cj.applied !== 4 || JSON.stringify((cj.open || []).map((o) => o.q)) !== '[1,2]') fail(`pre-accepted rows: confirm_draft.mjs on "Confirm Q1 to Q6." gave ${cli.stdout}${cli.stderr}`)

    // The heading and the rows are taken out before the full form is read: a full-form question with no Recommended:
    // line just above the table does not carry the table in its text, which is what an applier is handed once an
    // override answers it.
    const BARE_Q = ticket(76, `**Q1.** (${cite(330)} Q1) Keep port 5690?\nAnswer: open\n\n${TABLE}`)
    const over = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([BARE_Q, comment(77, 'Confirm Q1, Q3 to Q6.\n\nQ1: yes, keep 5690\n', '2026-10-21T08:00:00Z')]) })
    const overRead = Object.keys(((over.result.apply || {}).answers) || {}).join()
    const q1Sent = (jsonAfter(over.prompt('classify'), 'QUESTIONS') || []).find((q) => q.q === 1)
    if (overRead !== '1,3,4,5,6' || !q1Sent || q1Sent.text.includes('|') || q1Sent.text.includes('Pre-accepted') || q1Sent.text.includes('Answer for every row')) fail(`pre-accepted rows: a full-form question with no Recommended: line above the table: questions ${overRead}, its text ${JSON.stringify(q1Sent && q1Sent.text)}`)
  }

  // 21b. The questions case table (#1699, ticket 2): .claude/workflows/fixtures/overnight-questions.json, whose note
  //      says what a row is. Each row's comments are served as the Overnight issue's comments to the whole script's
  //      after pass, as 21a's are, an author of "human" being the script's own ADAM. The questions Apply sorts must be
  //      the row's, each confirmed as its covered says, and the refusals the row's, one to one, each found by its
  //      fragment; and each question handed to the classifier must open with the row's line. A row with no refusal
  //      whose human Confirm overrides a question "yes" must hand it on, so a first-line row is never read with its
  //      line unchecked (#1699 Q9). Each row runs in a throwaway repository of its own: rows were to share one where
  //      the after pass writes nothing (Q10), and every after pass writes its after.md. Then the table is held to the
  //      writer (Q7): each form overnight.js's report prompt gives (the pre-accepted heading, answer line and columns
  //      constants, the row example, the two full-form openings) must open a line, and each cell form its per-ticket
  //      grill prompt gives must be a whole cell, of a questions comment the morning reads, in a row it refuses nothing
  //      on, digits and placeholders read as any number or text, so a new form at the writer turns this red until a
  //      row has it.
  checks++
  {
    const TABLE_PATH = path.join(here, 'fixtures', 'overnight-questions.json')
    const table = JSON.parse(fs.readFileSync(TABLE_PATH, 'utf8'))
    const rowsOf = Array.isArray(table.rows) ? table.rows : []
    if (!table.note || !rowsOf.length) fail(`questions table: ${TABLE_PATH} has ${table.note ? '' : 'no note and '}${rowsOf.length} rows`)
    const adamLine = /^const ADAM = '([^']+)'$/m.exec(fs.readFileSync(scriptPath, 'utf8'))
    if (!adamLine) fail('questions table: morning.js has no ADAM line to serve the "human" author as')
    const human = adamLine ? adamLine[1] : 'adammedford'
    let linesChecked = 0
    let k = 0
    for (const row of rowsOf) {
      const at = `questions table, row ${JSON.stringify(row.why)}`
      const served = row.comments.map((c) => ({ author: c.author === 'human' ? human : c.author, createdAt: c.at, url: `${URL(ISSUE)}#issuecomment-${7000 + k++}`, body: c.body }))
      const r = await execute(newRepo(), AFTER_ARGS, { issue: issueWith(served) })
      const answers = ((r.result || {}).apply || {}).answers || {}
      const want = row.questions.map((q) => q.q).sort((a, b) => a - b)
      if (Object.keys(answers).join() !== want.join()) fail(`${at}: the after pass sorted questions ${Object.keys(answers).join() || 'none'}, expected ${want.join() || 'none'}`)
      for (const q of row.questions) if (answers[q.q] && answers[q.q].confirmed !== q.covered) fail(`${at}: Q${q.q} is ${answers[q.q].confirmed ? '' : 'not '}confirmed, and the row says covered ${q.covered}`)
      const left = [...((r.result || {}).refusals || [])]
      for (const { says } of row.refused || []) {
        const i = left.findIndex((x) => x.includes(says))
        if (i < 0) fail(`${at}: no refusal says ${JSON.stringify(says)}`)
        else left.splice(i, 1)
      }
      for (const x of left) fail(`${at}: a refusal the row does not list: ${x}`)
      const sent = jsonAfter(r.prompt('classify'), 'QUESTIONS') || []
      for (const s of sent) {
        const q = row.questions.find((x) => x.q === s.q)
        const first = String(s.text).split('\n')[0]
        if (!q) fail(`${at}: Q${s.q} was handed to the classifier and the row yields no such question`)
        else if (first !== q.line) fail(`${at}: Q${s.q} was handed on opening ${JSON.stringify(first)}, and the row's line is ${JSON.stringify(q.line)}`)
        else linesChecked++
      }
      if (!(row.refused || []).length) {
        const yes = new Map()
        const confirms = row.comments.filter((c) => c.author === 'human' && /^Confirm\b/.test(c.body.trimStart())).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
        for (const c of confirms) for (const l of c.body.split('\n')) { const o = /^Q(\d+):[ \t]*(.+)$/.exec(l.trim()); if (o) yes.set(Number(o[1]), /^yes\b/i.test(o[2])) }
        for (const [q, y] of yes) if (y && !sent.some((s) => s.q === q)) fail(`${at}: its Confirm overrides Q${q} yes and the classifier was not handed it, so its line went unchecked`)
      }
    }
    if (!linesChecked) fail('questions table: no question reached the classifier, so no row\'s line was checked')

    // The writer hold. A form's digits, its ${...} and <n> placeholders become any number, any other <...> any text.
    const shapeOf = (form) => form.split(/(\$\{[^}]*\}|<n>|<[^>]*>|\d+)/).map((t, i) => (i % 2 === 0 ? t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : /^<(?!n>)/.test(t) ? '.+?' : '\\d+')).join('')
    const overnightSrc = fs.readFileSync(path.join(here, 'overnight.js'), 'utf8')
    const read = (what, re, after = '') => { const m = re.exec(overnightSrc); if (!m) fail(`questions table: overnight.js gives no ${what} to hold the table to`); return m ? m.slice(1).map((f) => ({ what, form: f + after })) : [] }
    const lineForms = [
      ...read('pre-accepted heading constant', /^const PRE_HEADING = '([^']+)'$/m),
      ...read('pre-accepted answer-line constant', /^const PRE_LINE = '([^']+)' \+ DATE$/m, DATE),
      ...read('pre-accepted columns constant', /^const PRE_COLUMNS = '([^']+)'$/m),
      ...read('report step\'s row example', /one row each, as in "(\|[^"]+)"/),
      ...read('report step\'s full-form opening example', /Each question opens with its night-wide number[^"]*? as in "([^"]+)"/),
      ...read('report step\'s untagged full-form opening example', /opens with the night-wide number alone, as in "([^"]+)"/),
    ]
    const cellForms = read('grill prompt\'s two row cell forms', /one row each: its number as "([^"]+)", then "([^"]+)" with the same number/)
    // Only text the morning reads holds a form: the human's questions comments, in rows it refuses nothing on. A
    // Confirm's "Q2: no" line is no form of the writer's, and a refused row's "| Q5 |" no form the morning reads.
    const bodies = rowsOf.filter((r) => !(r.refused || []).length).flatMap((r) => r.comments.filter((c) => c.author === 'human').map((c) => c.body)).filter((b) => b.startsWith('## Questions: '))
    for (const { what, form } of lineForms) {
      const re = new RegExp(`^${shapeOf(form)}`, 'm')
      if (!bodies.some((b) => re.test(b))) fail(`questions table: no row's body has a line opening ${JSON.stringify(form)}, overnight.js's ${what}; add a row in that form`)
    }
    const cells = bodies.flatMap((b) => b.split('\n').filter((l) => /^[ \t]*\|/.test(l)).flatMap((l) => l.trim().split(/(?<!\\)\|/).slice(1).map((c) => c.trim())))
    for (const { what, form } of cellForms) {
      const re = new RegExp(`^${shapeOf(form)}$`)
      if (!cells.some((c) => re.test(c))) fail(`questions table: no row has a cell in the form ${JSON.stringify(form)}, one of overnight.js's ${what}; add a row in that form`)
    }
  }

  // 22. A draft Confirm is sorted the way the apply step would sort it, before it is posted (#302).
  //     Launched with confirmFile on an issue with no Confirm comment, the morning takes the file's
  //     text as the Confirm, sorts the issue's questions through the apply step's own code, prints the
  //     result and stops: one read agent, no classifier, applier or verify agent, nothing written. The
  //     fixture is 2026-10-22's shape: 263 questions, a draft of 21 override lines, two opening "No".
  checks++
  {
    const TOTAL = 263
    const perTicket = 53
    const big = []
    for (let t = 0; t * perTicket < TOTAL; t++) {
      const qs = []
      for (let q = t * perTicket + 1; q <= Math.min(TOTAL, (t + 1) * perTicket); q++) qs.push(`**Q${q}.** Do thing ${q}?\nRecommended: Yes.\n${PRE}\n`)
      big.push(comment(60 + t, `## Questions: #${320 + t}, issue-${320 + t}, Ticket ${t}\n\n${qs.join('\n')}`, `2026-10-22T06:0${t}:00Z`))
    }
    const NO19 = 'No, the follow-through this line states is a separate ticket and it is filed by hand later'
    const NO20 = 'no'
    const LINES = [...Array.from({ length: 18 }, (_, i) => `Q${i + 1}: yes, as recommended`), `Q19: ${NO19}`, `Q20: ${NO20}`, 'Q94: open']
    const BARE = `Confirm\n\n${LINES.join('\n')}\n`
    const HEADED = `Confirm Q1 to Q263, with the overrides below.\n\n${LINES.join('\n')}\n`
    const FILE = '/tmp/morning-tests-draft/confirm-286.md'
    const draftRun = (draft, extra = {}, source = null) => execute(newRepo(), { date: DATE, confirmFile: FILE }, { issue: issueWith(big), draft, ...extra }, source)

    // The bare Confirm: its first sentence covers none, its own lines confirm 21.
    const bare = await draftRun(BARE)
    const b = bare.result
    if (bare.labels.join() !== 'draft-read') fail(`draft check: dispatched ${bare.labels.join(', ')}, expected the one read agent`)
    if (b.mode !== 'check' || b.total !== TOTAL || b.covered !== 0 || b.overrides !== 21 || b.confirmed !== 21 || b.byOwnLines !== 21) fail(`draft check, bare Confirm: ${JSON.stringify({ mode: b.mode, total: b.total, covered: b.covered, overrides: b.overrides, confirmed: b.confirmed, byOwnLines: b.byOwnLines })}`)
    if (!/first sentence covers 0 of 263/.test(b.text || '') || !/21 confirmed by their own Q<n>: lines/.test(b.text || '')) fail(`draft check, bare Confirm: the printed result does not say 0 of 263 and 21 by their own lines:\n${b.text}`)
    if (b.applied !== 18 || (b.no || []).length !== 2 || (b.open || []).length !== TOTAL - 20) fail(`draft check, bare Confirm: applied ${b.applied}, no ${b.no && b.no.length}, open ${b.open && b.open.length}; expected 18, 2, ${TOTAL - 20}`)
    if (!b.ok) fail(`draft check, bare Confirm: failed though every number is found: ${JSON.stringify(b.unknown)}`)

    // The headed Confirm: all 263 confirmed; the two No lines and Q94 sorted with their first sixty characters.
    const headed = await draftRun(HEADED)
    const h = headed.result
    if (h.covered !== TOTAL || h.confirmed !== TOTAL || h.overrides !== 21 || !/263 confirmed/.test(h.text || '')) fail(`draft check, headed Confirm: covered ${h.covered}, confirmed ${h.confirmed}, overrides ${h.overrides}`)
    if (h.applied !== TOTAL - 3) fail(`draft check, headed Confirm: applied ${h.applied}, expected ${TOTAL - 3}`)
    if (JSON.stringify(h.no) !== JSON.stringify([{ q: 19, answer: NO19.slice(0, 60) }, { q: 20, answer: NO20 }])) fail(`draft check: answered no lists ${JSON.stringify(h.no)}`)
    if (JSON.stringify((h.open || []).map((o) => [o.q, o.answer])) !== JSON.stringify([[94, 'open']])) fail(`draft check: left open lists ${JSON.stringify(h.open)}`)
    if (!String(h.text).includes(`- Q19: ${NO19.slice(0, 60)}`) || !h.text.includes('- Q94: open') || NO19.length <= 60) fail(`draft check: the printed result does not list Q19's first sixty characters and Q94:\n${h.text}`)
    if (!h.ok || (h.unknown || []).length) fail(`draft check: a leading No failed the check: ${JSON.stringify(h.unknown)}`)

    // A number no questions comment yields fails the check, by name.
    const lost = await draftRun(HEADED.replace('Q94: open', 'Q94: open\nQ300: yes'))
    if (lost.result.ok || JSON.stringify(lost.result.unknown) !== '[300]' || !/Q300/.test(lost.result.text || '') || !/^check: fail/m.test(lost.result.text || '')) fail(`draft check: Q300 did not fail the check by name: ok ${lost.result.ok}, unknown ${JSON.stringify(lost.result.unknown)}`)
    const ranged = await draftRun('Confirm Q1 to Q264.\n')
    if (ranged.result.ok || JSON.stringify(ranged.result.unknown) !== '[264]') fail(`draft check: a first sentence naming Q264 did not fail by name: ${JSON.stringify(ranged.result.unknown)}`)

    // It runs one read agent and writes nothing: no command it is given posts, edits, files, closes,
    // commits or pushes, and it names no OUTPUT or PHASE FILE.
    const rp = bare.prompt('draft-read')
    const spans = [...rp.matchAll(/`([^`\n]+)`/g)].map((m) => m[1])
    if (!spans.some((x) => /gh issue view\b/.test(x))) fail('draft check: the read prompt runs no gh issue view, so the search below read nothing')
    const WRITES = /gh (issue|pr) (comment|edit|create|close|reopen)\b|gh api\b[^`]*-X|\bgit\b[^`]*\b(commit|push|worktree add)\b|\bmv\b|\brm\b/
    for (const x of spans) if (WRITES.test(x)) fail(`draft check: the read prompt asks for a write: ${x}`)
    if (/^(OUTPUT|PHASE) FILE:/m.test(rp)) fail('draft check: the read prompt names a file to write')
    if (!rp.includes(FILE)) fail('draft check: the read prompt does not name the draft file')

    // An issue that already has a Confirm comment, a draft the agent could not read, and a bad launch are refused.
    const has = await execute(newRepo(), { date: DATE, confirmFile: FILE }, { draft: BARE })
    if (!has.result.halted || !/already has a Confirm comment/.test(has.result.halted) || has.labels.join() !== 'draft-read') fail(`draft check over a confirmed issue: ${JSON.stringify(has.result.halted)}`)
    const unreadable = await draftRun('', { draftError: 'no such file' })
    if (!unreadable.result.halted || !/no such file/.test(unreadable.result.halted)) fail(`draft check, unreadable draft: ${JSON.stringify(unreadable.result.halted)}`)
    for (const [label, a] of [['a relative confirmFile', { date: DATE, confirmFile: 'draft.md' }], ['confirmFile with after', { date: DATE, confirmFile: FILE, after: true }]]) {
      const r = await execute(newRepo(), a)
      if (!r.result || !r.result.halted || r.calls.length) fail(`draft check, ${label}: ${r.calls.length} agent(s) ran; returned ${JSON.stringify(r.result)}`)
    }
    // wt is optional beside confirmFile, since the draft check makes and reads no worktree; without
    // confirmFile a missing wt is still refused. stub supplies wt, so each case sets it undefined.
    const noWt = await execute(newRepo(), { date: DATE, confirmFile: FILE, wt: undefined }, { issue: issueWith(big), draft: HEADED })
    if (noWt.result.halted || noWt.result.mode !== 'check' || !noWt.result.ok || noWt.labels.join() !== 'draft-read') fail(`draft check without wt: ${JSON.stringify(noWt.result.halted || { mode: noWt.result.mode, ok: noWt.result.ok, labels: noWt.labels })}`)
    const noWtMorning = await execute(newRepo(), { date: DATE, wt: undefined })
    if (!noWtMorning.result || !/wt: /.test(noWtMorning.result.halted || '') || noWtMorning.calls.length) fail(`a morning without wt or confirmFile was not refused: ${JSON.stringify(noWtMorning.result)}`)

    // The sort is the apply step's own code (#302): the first-word rule mutated in the script turns
    // both the apply case (Q2 overridden "no, ...") and the check case (Q19 opening "No") red.
    const applyCase = (r) => (r.result.apply && r.result.apply.no.includes(2) && !(jsonAfter(r.prompt('classify'), 'QUESTIONS') || []).some((q) => q.q === 2) ? [] : ['apply: Q2 answered no was not held back'])
    const checkCase = (r) => (r.result.no && r.result.no.some((n) => n.q === 19) ? [] : ['check: Q19 opening No is not listed under answered no'])
    const real = fs.readFileSync(scriptPath, 'utf8')
    const rule = (/^const verdictOf = .*$/m.exec(real) || [''])[0]
    const mutant = real.replace(rule, rule.replace('/^no\\b/i', '/^nope\\b/i'))
    if (!rule || mutant === real) fail('draft check: the first-word rule (const verdictOf, /^no\\b/i) was not found, so the mutation changed nothing')
    const realRed = [...applyCase(await execute(newRepo(), { date: DATE, after: true })), ...checkCase(await draftRun(HEADED))]
    if (realRed.length) fail(`draft check: the cases fail on the real script: ${realRed.join('; ')}`)
    const applyRed = applyCase(await execute(newRepo(), { date: DATE, after: true }, {}, mutant))
    const checkRed = checkCase(await draftRun(HEADED, {}, mutant))
    if (!applyRed.length || !checkRed.length) fail(`draft check: the first-word mutation turned ${!applyRed.length ? 'the apply case' : 'the check case'} not red, so the two do not share the sort`)
  }

  // 22a. The draft check runs from the command line (#491): confirm_draft.mjs, run with node over a
  //      draft file and the issue's comments as `gh issue view --json comments` prints them, prints
  //      the covered, open, no and overridden lists, and exits 1 when a question is left open or an
  //      override opens "no". It runs morning.js's own draftCheck, the function the confirmFile mode
  //      calls: its --json output is that function's direct result, and a mutation of the script's
  //      first-word rule changes what the command prints. landing-work.md shows the command and
  //      states the two parse rules the fixtures below hold.
  checks++
  {
    const CLI = path.join(here, 'confirm_draft.mjs')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'confirm-draft-'))
    made.push(dir)
    // The comments as gh prints them: author is an object carrying the login.
    const ghShape = (cs) => ({ comments: cs.map((c) => ({ author: { login: c.author }, authorAssociation: 'OWNER', body: c.body, createdAt: c.createdAt, url: c.url })) })
    const outsider = { ...comment(8, 'Confirm Q1 to Q4.\n', '2026-10-21T07:30:00Z'), author: 'someone-else' }
    const COMMENTS = path.join(dir, 'comments.json')
    fs.writeFileSync(COMMENTS, JSON.stringify(ghShape([...QUESTIONS, outsider])))
    const cli = (draft, { json = false, comments = COMMENTS, cliPath = CLI } = {}) => {
      const f = path.join(dir, `draft-${Math.random().toString(36).slice(2)}.md`)
      fs.writeFileSync(f, draft)
      const r = spawnSync(process.execPath, [cliPath, f, comments, ...(json ? ['--json'] : [])], { encoding: 'utf8' })
      let parsed = null
      if (json) try { parsed = JSON.parse(r.stdout) } catch { /* reported below */ }
      return { status: r.status, out: r.stdout, err: r.stderr, json: parsed, file: f }
    }
    if (!fs.existsSync(CLI)) fail('#491: .claude/workflows/confirm_draft.mjs does not exist')
    else {
      const PASS = 'Confirm Q1 to Q4, with the override below.\n\nQ4: yes, port 5690\n'
      const OPEN = 'Confirm Q1 to Q3. Q4 stays open.\n'
      const NO = 'Confirm Q1 to Q4.\n\nQ4: yes\nQ2: No, keep the old sentence\n'

      const pass = cli(PASS, { json: true })
      const p = pass.json || {}
      if (pass.status !== 0) fail(`#491: a draft confirming every question exited ${pass.status}: ${pass.err}${pass.out}`)
      if (JSON.stringify(p.coveredList) !== '[1,2,3,4]' || JSON.stringify(p.open) !== '[]' || JSON.stringify(p.no) !== '[]') fail(`#491: the passing draft: covered ${JSON.stringify(p.coveredList)}, open ${JSON.stringify(p.open)}, no ${JSON.stringify(p.no)}`)
      if (JSON.stringify(p.overridden) !== JSON.stringify([{ q: 4, answer: 'yes, port 5690' }])) fail(`#491: the passing draft's overridden list is ${JSON.stringify(p.overridden)}`)

      // The first sentence sets the range: Q4, named after the first full stop, stays open.
      const open = cli(OPEN)
      if (open.status !== 1) fail(`#491: a draft leaving Q4 open exited ${open.status}, expected 1`)
      const openJ = cli(OPEN, { json: true }).json || {}
      if (JSON.stringify(openJ.coveredList) !== '[1,2,3]' || JSON.stringify((openJ.open || []).map((o) => o.q)) !== '[4]') fail(`#491: the first sentence did not set the range: covered ${JSON.stringify(openJ.coveredList)}, open ${JSON.stringify(openJ.open)}`)
      for (const h of ['### Covered', '### Overridden', '### Answered no', '### Left open']) if (!open.out.includes(h)) fail(`#491: the command's printed result has no "${h}" list:\n${open.out}`)
      if (!/^confirm-draft: fail: /m.test(open.out.trim().split('\n').pop())) fail(`#491: the command's last line is not its fail verdict:\n${open.out}`)

      // An override opening "no" applies nothing, and fails the command.
      const no = cli(NO)
      const noJ = cli(NO, { json: true }).json || {}
      if (no.status !== 1) fail(`#491: a draft with an override opening "No" exited ${no.status}, expected 1`)
      if (JSON.stringify(noJ.noOverrides) !== '[2]' || !(noJ.no || []).some((n) => n.q === 2) || noJ.applied !== 3) fail(`#491: the override opening "No" was not held back: noOverrides ${JSON.stringify(noJ.noOverrides)}, no ${JSON.stringify(noJ.no)}, applied ${noJ.applied}`)
      if (!no.out.includes('- Q2: No, keep the old sentence')) fail(`#491: the printed result does not list Q2's override:\n${no.out}`)
      if (!/^confirm-draft: pass: /.test(cli(PASS).out.trim().split('\n').pop())) fail('#491: the passing draft\'s last line is not "confirm-draft: pass:"')

      // A draft that does not begin "Confirm", and a number no questions comment yields, fail.
      if (cli('Q1: yes\n').status !== 1) fail('#491: a draft not beginning "Confirm" did not fail')
      const lost = cli('Confirm Q1 to Q4.\nQ4: yes\nQ9: yes\n', { json: true })
      if (lost.status !== 1 || JSON.stringify((lost.json || {}).unknown) !== '[9]') fail(`#491: Q9, yielded by no questions comment, did not fail by name: exit ${lost.status}, unknown ${JSON.stringify((lost.json || {}).unknown)}`)

      // Could not judge (exit 2): an issue Adam has already confirmed (his login read from gh's
      // author object), a missing argument, and a comments file that is not JSON.
      const CONFIRMED = path.join(dir, 'confirmed.json')
      fs.writeFileSync(CONFIRMED, JSON.stringify(ghShape([...QUESTIONS, CONFIRM])))
      const already = cli(PASS, { comments: CONFIRMED })
      if (already.status !== 2 || !/already has a Confirm comment/.test(already.err + already.out)) fail(`#491: an issue already confirmed exited ${already.status}: ${already.err}`)
      const BADJSON = path.join(dir, 'bad.json')
      fs.writeFileSync(BADJSON, 'not json')
      if (cli(PASS, { comments: BADJSON }).status !== 2) fail('#491: a comments file that is not JSON did not exit 2')
      if (spawnSync(process.execPath, [CLI], { encoding: 'utf8' }).status !== 2) fail('#491: the command with no arguments did not exit 2')
      // Comments with no questions comment among them are no input: exit 2, not "0 of 0" passed.
      const NOQS = path.join(dir, 'no-questions.json')
      fs.writeFileSync(NOQS, JSON.stringify(ghShape([outsider])))
      const noqs = cli('Confirm.\n', { comments: NOQS })
      if (noqs.status !== 2 || !/no "## Questions:" comment/.test(noqs.err)) fail(`#491: comments with no questions comment exited ${noqs.status}, expected 2: ${noqs.err}${noqs.out}`)
      // The command is in the repository: .gitignore closes .claude/workflows/ to all but the files it
      // names, and on the branch that added it the command sat untracked beside a green local check.
      const ignored = spawnSync('git', ['-C', top, 'check-ignore', '-q', path.join('.claude', 'workflows', 'confirm_draft.mjs')], { encoding: 'utf8' })
      if (ignored.status !== 1) fail(`#491: .gitignore ${ignored.status === 0 ? 'ignores' : 'could not be asked about'} .claude/workflows/confirm_draft.mjs, so a clone has no command${ignored.error ? `: ${ignored.error.message}` : ''}`)

      // The command's output is morning.js's draftCheck, called directly on the same input.
      const src = fs.readFileSync(scriptPath, 'utf8')
      const section = (/^\/\/ -+ the questions, read here\n([\s\S]*?)\n\/\/ -+ /m.exec(src) || [])[1]
      const adam = (/^const ADAM = .*$/m.exec(src) || [])[0]
      if (!section || !adam) fail('#491: morning.js has no "the questions, read here" section or no ADAM line to call')
      else {
        const port = new Function(`${adam}\n${section}\nreturn { draftCheck }`)()
        const flat = ghShape([...QUESTIONS, outsider]).comments.map((c) => ({ ...c, author: c.author.login }))
        for (const draft of [PASS, OPEN, NO]) {
          const r = cli(draft, { json: true })
          const direct = JSON.parse(JSON.stringify(port.draftCheck(flat, draft, r.file)))
          if (JSON.stringify(r.json) !== JSON.stringify(direct)) fail(`#491: the command's output is not draftCheck's direct result for ${JSON.stringify(draft)}:\n${JSON.stringify(r.json)}\n${JSON.stringify(direct)}`)
        }
      }
      // The confirmFile mode calls the same function.
      const checkBlock = (/^if \(CHECK\) \{\n([\s\S]*?)\n\}\n/m.exec(src) || [])[1] || ''
      if (!/\bdraftCheck\(/.test(checkBlock)) fail('#491: the confirmFile mode does not call draftCheck')
      if (/const (readQuestions|readConfirmations|sortAnswers|verdictOf|draftCheck) =/.test(fs.readFileSync(CLI, 'utf8'))) fail('#491: confirm_draft.mjs carries its own copy of the parser')

      // The command runs the script beside it: the first-word mutation changes what it prints.
      const mdir = fs.mkdtempSync(path.join(os.tmpdir(), 'confirm-draft-mutant-'))
      made.push(mdir)
      const rule = (/^const verdictOf = .*$/m.exec(src) || [''])[0]
      fs.writeFileSync(path.join(mdir, 'morning.js'), src.replace(rule, rule.replace('/^no\\b/i', '/^nope\\b/i')))
      fs.copyFileSync(CLI, path.join(mdir, 'confirm_draft.mjs'))
      const mut = cli(NO, { json: true, cliPath: path.join(mdir, 'confirm_draft.mjs') })
      if (!rule || !mut.json || (mut.json.no || []).some((n) => n.q === 2)) fail('#491: the first-word mutation of morning.js did not change the command\'s result, so it does not run the script\'s parser')

      // The guide shows the command and states the rules these fixtures hold.
      const guide = fs.readFileSync(path.join(top, 'docs', 'agents', 'landing-work.md'), 'utf8')
      const RULES = [
        'node .claude/workflows/confirm_draft.mjs',
        'The first sentence sets the range:',
        'An override opening "no" applies nothing:',
      ]
      for (const r of RULES) if (!guide.includes(r)) fail(`#491: docs/agents/landing-work.md does not say ${JSON.stringify(r)}`)
    }
  }

  // 22b. A follow-up body from the command line (#643): follow_up_body.mjs, run with node over a pull
  //      request number, a record URL, the record's body and a row of its Follow-ups table, prints the
  //      body followUpBody returns for that row, byte for byte. It runs morning.js's own followUpsOf,
  //      placeOf and followUpBody with OWNERSHIP.md as the follow-ups reader returns it: its output is
  //      those functions' direct result, one row is held to a body written out here, and a mutation of
  //      any of the three changes what it prints. A bad argument, or a record with no row there,
  //      exits nonzero with a message and prints no body.
  checks++
  {
    const CLI = path.join(here, 'follow_up_body.mjs')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-up-body-'))
    made.push(dir)
    const recordFile = (body) => {
      const f = path.join(dir, `record-${Math.random().toString(36).slice(2)}.md`)
      fs.writeFileSync(f, body)
      return f
    }
    const run = (args, { cliPath = CLI, input } = {}) => spawnSync(process.execPath, [cliPath, ...args.map(String)], { encoding: 'utf8', input })
    if (!fs.existsSync(CLI)) fail('#643: .claude/workflows/follow_up_body.mjs does not exist')
    else {
      const src = fs.readFileSync(scriptPath, 'utf8')
      const sectionOf = (s, name) => (new RegExp(`^// -+ ${name}\\n([\\s\\S]*?)\\n// -+ `, 'm').exec(s) || [])[1]
      const portOf = (s) => new Function(`${['follow-ups, read here', 'follow-ups, owners and places', 'follow-ups, their bodies'].map((n) => sectionOf(s, n) || '').join('\n')}\nreturn { followUpsOf, ownershipRules, placeOf, followUpBody }`)()
      const port = portOf(src)
      const rules = port.ownershipRules(OWNERSHIP_MD)
      const direct = (pr, url, body, k) => { const f = port.followUpsOf(body, url)[k - 1]; return port.followUpBody(pr, url, f, port.placeOf(rules, f.where)) }
      const CASES = [[443, R443, REC443.body, 1], [443, R443, REC443.body, 2], [443, R443, REC443.body, 3], [287, R287[2], rec287(2, 'merge', FOLLOW_UPS_287).body, 1], [287, R287[2], rec287(2, 'merge', FOLLOW_UPS_287).body, 2], [966, R966, REC966.body, 1], [966, R966, REC966.body, 2]]

      // The output is the direct result, byte for byte, for every row of both records.
      for (const [pr, url, body, k] of CASES) {
        const r = run([pr, url, recordFile(body), k])
        const want = direct(pr, url, body, k)
        if (r.status !== 0 || r.stdout !== want) fail(`#643: row ${k} of #${pr}'s record: exit ${r.status}, ${r.status === 0 ? 'the output is not followUpBody\'s direct result' : r.stderr}:\n${JSON.stringify(r.stdout)}\n${JSON.stringify(want)}`)
        // #973: the printed body, under the label its stderr names, carries only the ticket
        // template's headings and no Owner line beside a path-bearing Touches line, and
        // tools/ticket_shape.py prints no heading or derived-owner note on it.
        const label = (/, label (\S+?)(:|$)/m.exec(r.stderr) || [])[1]
        if (!label) fail(`#973: row ${k} of #${pr}'s record names no label on stderr: ${r.stderr}`)
        else {
          const off = offTemplate(r.stdout, label)
          if (off.length) fail(`#973: the body follow_up_body.mjs prints for row ${k} of #${pr}'s record is off the ticket template: ${off.join(' | ')}`)
        }
      }
      // A body from stdin is the same body.
      const piped = run([443, R443, '-', 2], { input: REC443.body })
      if (piped.status !== 0 || piped.stdout !== direct(443, R443, REC443.body, 2)) fail(`#643: the record read from stdin did not print row 2's body: exit ${piped.status}: ${piped.stderr}`)

      // One row held to the body written out by hand: two paths of one owner, their code-span ticks
      // and line suffix taken off, "this record" read as the record's own link.
      const BODY_443_2 = [
        `**Raised by:** #443, from its review record ${R443}`,
        '**Touches:** `tests/Platform.Identity.Tests/AccessTokenSourceTests.cs`, `tests/Platform.Identity.Tests/BackchannelTimeoutTests.cs`',
        '',
        '## What to build',
        '',
        'The record lists it under Follow-ups; this issue is that ticket.',
        '',
        '## Acceptance criteria',
        '',
        "- [ ] Fixed, or declined with the reason in this issue's Answer.",
      ].join('\n')
      const hand = run([443, R443, recordFile(REC443.body), 2])
      if (hand.stdout !== BODY_443_2) fail(`#643: row 2 of #443's record is not the body written out by hand:\n${hand.stdout}`)
      if (!/label needs-triage/.test(hand.stderr)) fail(`#643: row 2's stderr does not name its label needs-triage: ${hand.stderr}`)
      const nopath = run([443, R443, recordFile(REC443.body), 3])
      if (!/label ready-for-human: the finding names no repository path/.test(nopath.stderr)) fail(`#643: row 3, which names no path, is not named ready-for-human with why: ${nopath.stderr}`)
      // #966: a five-column row's body, written out by hand, carries its Fails on sentence, the
      // escaped pipe read back as a pipe.
      const BODY_966_1 = [
        `**Raised by:** #966, from its review record ${R966}`,
        '**Touches:** `tools/review_record.py`',
        '',
        '## What to build',
        '',
        `Fails on: ${FAILS_TAB.replace('\\|', '|')}`,
        '',
        'The record lists it under Follow-ups; this issue is that ticket.',
        '',
        '## Acceptance criteria',
        '',
        "- [ ] Fixed, or declined with the reason in this issue's Answer.",
      ].join('\n')
      const five = run([966, R966, recordFile(REC966.body), 1])
      if (five.status !== 0 || five.stdout !== BODY_966_1) fail(`#966: row 1 of a five-column record is not the body written out by hand, with its Fails on sentence: exit ${five.status}: ${five.stderr}\n${five.stdout}`)

      // Exits nonzero with a message and no body.
      const NO_TABLE = `## Review\n\nFindings: none.\n\nReviewed ${sha('e')} against ${sha('f')}: merge`
      const bad = [
        ['no arguments', [], 2],
        ['three arguments', [443, R443, recordFile(REC443.body)], 2],
        ['a pull request number that is not one', ['#443', R443, recordFile(REC443.body), 1], 2],
        ['a record URL on another pull request', [443, R287[2], recordFile(REC443.body), 1], 2],
        ['a record URL that is not a link', [443, 'this record', recordFile(REC443.body), 1], 2],
        ['row 0', [443, R443, recordFile(REC443.body), 0], 2],
        ['a row that is not a number', [443, R443, recordFile(REC443.body), 'first'], 2],
        ['a missing record file', [443, R443, path.join(dir, 'missing.md'), 1], 2],
        ['a body with no record line', [443, R443, recordFile(FOLLOW_UPS_443), 1], 2],
        ['a record with no Follow-ups row', [443, R443, recordFile(NO_TABLE), 1], 1],
        ['a row past the table\'s end', [443, R443, recordFile(REC443.body), 4], 1],
      ]
      for (const [label, args, code] of bad) {
        const r = run(args)
        if (r.status !== code || r.stdout !== '' || !/^follow-up-body: error: \S/.test(r.stderr)) fail(`#643: ${label}: exit ${r.status} (expected ${code}), stdout ${JSON.stringify(r.stdout)}, stderr ${JSON.stringify(r.stderr)}`)
      }
      // The inputs beside the command fail closed too (CODING_STANDARDS.md, "A check fails closed"): an
      // OWNERSHIP.md with no block, none at all, or a morning.js missing a follow-ups section prints no
      // body. Without the first, every row would print as ready-for-human with "no line owns" and exit 0.
      const layout = (label, ownership, script) => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-up-body-layout-'))
        made.push(root)
        const wf = path.join(root, '.claude', 'workflows')
        fs.mkdirSync(wf, { recursive: true })
        fs.writeFileSync(path.join(wf, 'morning.js'), script)
        fs.copyFileSync(CLI, path.join(wf, 'follow_up_body.mjs'))
        if (ownership !== null) fs.writeFileSync(path.join(root, 'OWNERSHIP.md'), ownership)
        const r = run([443, R443, recordFile(REC443.body), 2], { cliPath: path.join(wf, 'follow_up_body.mjs') })
        if (r.status !== 2 || r.stdout !== '' || !/^follow-up-body: error: \S/.test(r.stderr)) fail(`#643: ${label}: exit ${r.status} (expected 2), stdout ${JSON.stringify(r.stdout)}, stderr ${JSON.stringify(r.stderr)}`)
      }
      layout('an OWNERSHIP.md with no ownership block', '# Ownership\n\nNo block here.\n', src)
      layout('no OWNERSHIP.md', null, src)
      layout('a morning.js with no "follow-ups, their bodies" section', OWNERSHIP_MD, src.replace(/^(\/\/ -+ )follow-ups, their bodies$/m, '$1their bodies'))

      // The command is in the repository, and carries no copy of the three functions.
      const ignored = spawnSync('git', ['-C', top, 'check-ignore', '-q', path.join('.claude', 'workflows', 'follow_up_body.mjs')], { encoding: 'utf8' })
      if (ignored.status !== 1) fail(`#643: .gitignore ${ignored.status === 0 ? 'ignores' : 'could not be asked about'} .claude/workflows/follow_up_body.mjs, so a clone has no command${ignored.error ? `: ${ignored.error.message}` : ''}`)
      if (/const (followUpsOf|ownershipRules|pathsOf|placeOf|followUpBody) =/.test(fs.readFileSync(CLI, 'utf8'))) fail('#643: follow_up_body.mjs carries its own copy of the follow-ups code')

      // The command runs the script beside it: a mutation of each function changes what it prints. The
      // copy sits in a checkout's layout, OWNERSHIP.md two folders up, as the command reads it.
      const MUTANTS = [
        ['followUpsOf', /^const followUpsOf = [\s\S]*?\n}\n/m, (fn) => fn.replace('where: cells[2]', 'where: cells[1]')],
        ['placeOf', /^const placeOf = [\s\S]*?\n}\n/m, (fn) => fn.replace("label: 'needs-triage'", "label: 'ready-for-agent'")],
        ['followUpBody', /^const followUpBody = [\s\S]*?\n\]\.join\('\\n'\)\n/m, (fn) => fn.replace("'## What to build'", "'## What to do'")],
      ]
      for (const [name, re, mutate] of MUTANTS) {
        const fn = (re.exec(src) || [''])[0]
        const changed = fn && mutate(fn)
        if (!fn || changed === fn) { fail(`#643: the ${name} mutation changed nothing in morning.js`); continue }
        const mroot = fs.mkdtempSync(path.join(os.tmpdir(), `follow-up-body-${name}-`))
        made.push(mroot)
        const mwf = path.join(mroot, '.claude', 'workflows')
        fs.mkdirSync(mwf, { recursive: true })
        fs.writeFileSync(path.join(mwf, 'morning.js'), src.replace(fn, changed))
        fs.copyFileSync(CLI, path.join(mwf, 'follow_up_body.mjs'))
        fs.writeFileSync(path.join(mroot, 'OWNERSHIP.md'), OWNERSHIP_MD)
        const mutated = run([443, R443, recordFile(REC443.body), 2], { cliPath: path.join(mwf, 'follow_up_body.mjs') })
        if (mutated.stdout === direct(443, R443, REC443.body, 2)) fail(`#643: the ${name} mutation of morning.js did not change the command's output, so it does not run the script's ${name}`)
        const mport = portOf(src.replace(fn, changed))
        const mf = mport.followUpsOf(REC443.body, R443)[1]
        if (mutated.stdout !== mport.followUpBody(443, R443, mf, mport.placeOf(mport.ownershipRules(OWNERSHIP_MD), mf.where))) fail(`#643: under the ${name} mutation the command's output is not the mutated functions' direct result`)
      }
    }
  }

  // 23. Verify's step-3 stop names its remedy (#321). On 2026-10-22 it stopped with the symptoms only,
  //     and the reader edited the issue body, which step 3 never reads. The stop now names each lane
  //     worktree whose tip is off the branch, with its tip and its tree-equal partner on the branch,
  //     says the gate is those tips and not the body, and, when every such tip has a partner, gives
  //     tools/remap_rebuild.py's command (#318) with the old and new tips. A failed lane's tip is off
  //     the branch by design and neither stops the run nor withholds the command.
  checks++
  {
    const OLD_TIP = sha('a')
    const lane = (name, task, tip, partner) => ({ path: `${WT}/${name}`, branch: `task/${task}-x`, tip, clean: true, ancestor: false, lane: task, partner })
    const REBUILT = [
      lane('ws1-infra', 'issue-300', sha('3'), sha('5')),
      lane('ws2-hosting', 'issue-301', sha('4'), sha('6')),
      lane('ws3-identity', 'issue-302', sha('7'), ''),
    ]
    const stop3 = (worktrees, oldTip = OLD_TIP, outcome = 'stop') => ({ verify: { outcome, step: outcome === 'stop' ? 3 : 0, reason: 'two lane tips are not ancestors of the integration tip', worktrees, oldTip } })
    // The command's flags, read from tools/remap_rebuild.py's own usage line, so the copy in the
    // stop cannot drift from the tool it names.
    const usage = (/^ {4}python3 -I tools\/remap_rebuild\.py ([\s\S]*?)\n\n/m.exec(fs.readFileSync(path.join(top, 'tools', 'remap_rebuild.py'), 'utf8')) || [])[1] || ''
    const flags = [...usage.matchAll(/--[a-z][a-z-]*/g)].map((m) => m[0]).filter((f) => f !== '--apply')
    if (!['--old', '--new', '--issue', '--worktree-root', '--session'].every((f) => flags.includes(f))) fail(`step 3: tools/remap_rebuild.py's usage line was not read (flags ${JSON.stringify(flags)})`)
    const GATE = /the gate is the lane worktree tips, not the issue body/i

    const rebuilt = await execute(newRepo(), { date: DATE }, stop3(REBUILT))
    const rs = rebuilt.result.stop || ''
    const command = (/`(cd \S+ && python3 -I tools\/remap_rebuild\.py [^`]*)`/.exec(rs) || [])[1] || ''
    if (!command) fail(`step 3, rebuilt: the stop gives no remap command:\n${rs}`)
    if (!command.includes(`--old ${OLD_TIP}`) || !command.includes(`--new ${HEAD}`)) fail(`step 3, rebuilt: the remap command lacks the old and new tips: ${command}`)
    if (!command.includes(`--issue ${ISSUE}`) || !command.includes(`--worktree-root ${WT}`)) fail(`step 3, rebuilt: the remap command lacks the issue or the worktree root: ${command}`)
    for (const f of flags) if (!command.includes(f)) fail(`step 3, rebuilt: the remap command lacks ${f}, which tools/remap_rebuild.py's usage gives`)
    for (const w of REBUILT.slice(0, 2)) if (!rs.includes(w.path) || !rs.includes(w.tip) || !rs.includes(w.partner)) fail(`step 3, rebuilt: the stop does not name ${w.path}, its tip and its partner:\n${rs}`)
    if (/not merged/.test(rs)) fail(`step 3, rebuilt: a lane is named as not merged:\n${rs}`)
    if (rs.includes(`${WT}/ws3-identity`)) fail(`step 3, rebuilt: the failed lane's worktree is named in the stop:\n${rs}`)
    if (!GATE.test(rs)) fail(`step 3, rebuilt: the stop does not say the gate is the lane worktree tips:\n${rs}`)
    if (!rebuilt.result.handover.text.includes(command)) fail('step 3, rebuilt: the hand-over does not carry the remap command')
    if (rebuilt.labels.some((l) => l === 'classify' || l.startsWith('apply:'))) fail(`step 3, rebuilt: Apply ran: ${rebuilt.labels.join(', ')}`)

    const ONE_UNMERGED = [REBUILT[0], { ...REBUILT[1], partner: '' }, REBUILT[2]]
    const unmerged = await execute(newRepo(), { date: DATE }, stop3(ONE_UNMERGED))
    const us = unmerged.result.stop || ''
    if (/remap_rebuild/.test(us)) fail(`step 3, one lane unmerged: the stop still gives the remap command:\n${us}`)
    if (!new RegExp(`${REBUILT[1].path.replace(/[/.]/g, '\\$&')}[^\\n]*${REBUILT[1].tip}[^\\n]*not merged`).test(us)) fail(`step 3, one lane unmerged: the stop does not name ${REBUILT[1].path} at its tip as not merged:\n${us}`)
    if (!us.includes(REBUILT[0].partner)) fail(`step 3, one lane unmerged: the rebuilt lane's partner is not named:\n${us}`)
    if (!GATE.test(us)) fail(`step 3, one lane unmerged: the stop does not say the gate is the lane worktree tips:\n${us}`)

    // Every tip has a partner but the old tip was not found: no half-filled command, and the stop says what is missing.
    const noOld = (await execute(newRepo(), { date: DATE }, stop3(REBUILT, ''))).result.stop || ''
    if (/remap_rebuild\.py --old/.test(noOld) || !/old tip/.test(noOld)) fail(`step 3, no old tip: ${noOld}`)

    // A Verify that reports ok over an integrated lane's off-branch tip is held to its own worktrees: the script stops.
    const lax = await execute(newRepo(), { date: DATE }, stop3(REBUILT, OLD_TIP, 'ok'))
    if (lax.result.ok || !/step 3/.test(lax.result.stop || '') || !GATE.test(lax.result.stop || '')) fail(`step 3, reported ok over off-branch lane tips: ${JSON.stringify(lax.result.stop)}`)

    // The dirty-worktree stop keeps the agent's own reason, with no remedy added.
    const dirty = (await execute(newRepo(), { date: DATE }, { verify: { outcome: 'stop', step: 3, reason: 'the worktree ws1-infra is dirty: stray.txt' } })).result.stop || ''
    if (!/dirty: stray\.txt/.test(dirty) || GATE.test(dirty)) fail(`step 3, dirty: ${dirty}`)

    // The prompt asks for what the stop is built from.
    const vp = rebuilt.prompt('verify')
    if (!/\^\{tree\}/.test(vp) || !/oldTip/.test(vp) || !/partner/.test(vp)) fail('step 3: the Verify prompt does not ask for each tip\'s tree-equal partner and the old tip')
  }

  // 24. The hand-over names the fork point, the integration head's merge base with origin/main
  //     (#326). On 2026-10-23 main was merged into the branch (6fc1e3a), so the pull request's merge
  //     base was 65220c4, and the hand-over named the night's start, ca17e9f, as its base. The first
  //     case is that night's shape; the second, a branch main was never merged into, names one sha.
  checks++
  {
    const FORK = sha('f')
    const firstLine = (t) => t.split('\n')[2] || ''
    const merged = (await execute(newRepo(), { date: DATE }, { verify: { forkPoint: FORK } })).result.handover.text
    const want = `Overnight ${cite(ISSUE)}; integration branch overnight/${DATE} at ${HEAD}, fork point ${FORK} (its merge base with origin/main); the night's base ${BASE}.`
    if (!firstLine(merged).startsWith(want)) fail(`main merged into the branch: the hand-over's first line is ${JSON.stringify(firstLine(merged))}, expected it to start ${JSON.stringify(want)}`)
    const same = (await execute(newRepo(), { date: DATE }, {})).result.handover.text
    const one = `Overnight ${cite(ISSUE)}; integration branch overnight/${DATE} at ${HEAD}, fork point ${BASE} (its merge base with origin/main, the night's base). Apply runs in the after pass, and Follow-ups in the follow-ups pass.`
    if (!firstLine(same).startsWith(one)) fail(`main never merged in: the hand-over's first line is ${JSON.stringify(firstLine(same))}, expected it to start ${JSON.stringify(one)}`)
    const unread = (await execute(newRepo(), { date: DATE }, { verify: { forkPoint: '' } })).result.handover.text
    if (!firstLine(unread).includes(`fork point not read; the night's base ${BASE}.`)) fail(`no fork point returned: the hand-over's first line is ${JSON.stringify(firstLine(unread))}`)
    const vp = (await execute(newRepo(), { date: DATE }, {})).prompt('verify')
    if (!/forkPoint/.test(vp) || !/merge-base origin\/main overnight\//.test(vp)) fail('the Verify prompt does not ask for the fork point, the merge base of origin/main and the integration branch')
  }

  // 25. A pending create line counts as replayed (#433). The overnight run queues a change request it
  //     could not file as {issue: 0, action: "create", title, label, blocking, body} (#421 Q2), and the
  //     morning counts it beside comment, edit and close: in the schema, in the lookup's breach (a line
  //     applied over a refused lookup), and in the hand-over's Replay line, where a morning that
  //     replayed only a create line has replayed something.
  checks++
  {
    const ZERO = { applied: 0, skipped: 0, failed: 0 }
    const ONE = { comment: ZERO, edit: ZERO, close: ZERO, create: { applied: 1, skipped: 0, failed: 0 } }
    const ok = await execute(newRepo(), { date: DATE })
    const schema = (ok.calls.find((c) => c.label === 'replay') || {}).schema || {}
    const counts = (schema.properties || {}).counts || {}
    if (!(counts.required || []).includes('create') || !(counts.properties || {}).create) fail(`#433: Replay's counts schema has no required create field: ${JSON.stringify(counts.required)}`)
    const breach = await execute(newRepo(), { date: DATE }, { listing: [], issue: null, replayCounts: ONE })
    if (!/applied lines despite the refusal/.test(breach.result.halted || '')) fail(`#433: a create line applied over a refused lookup is not named as a breach: ${JSON.stringify(breach.result.halted)}`)
    const only = await execute(newRepo(), { date: DATE }, { replayCounts: ONE, replay: { creates: [{ line: 1, title: 'A queued request', number: 612, found: false, filed: true, tickets: [] }] } })
    const line = (/### Replay\n\n- (.*)\n/.exec(only.result.handover.text) || [])[1] || ''
    if (!/; create 1 applied, 0 skipped, 0 failed/.test(line) || /nothing was replayed/.test(line)) fail(`#433: a morning that replayed one create line reads ${JSON.stringify(line)}`)
  }

  // 25a. The Replay prompt replays a create line idempotently (#433; #421 Q3): it names the verb, then
  //      searches the open change-request issues for the title before it files, then runs
  //      tools/ticket_shape.py --since from the lane's search time, or its own, and files only on its pass,
  //      folding a duplicate filed since and filing nothing when nothing was searched (#678), files with the line's
  //      label, checks each blocked ticket's edges before adding one, and checks each ticket's comments
  //      before commenting the number; and the line goes to the progress file only after its last
  //      step, so a morning that crashed midway runs it again and the search finds what it filed.
  checks++
  {
    const p = (await execute(newRepo(), { date: DATE })).prompt('replay')
    const at = (re) => p.search(re)
    if (!/"action": "comment"\|"edit"\|"close"\|"create"/.test(p)) fail('#433: the Replay prompt does not name create among the pending verbs')
    const steps = [
      ['the pending-file check', /`test -e [^`]*\/pending-<date>\.jsonl[^`]*`/],
      ['the time noted before the title search', /Run `date -u \+%FT%TZ` just before this search and keep what it prints as <now>/],
      ['the title search', /`cd [^`]*gh issue list --state open --label change-request [^`]*--search "<title> in:title"[^`]*`/],
      ['the line\'s searched time', /the line's "searched" when it is a UTC time as `date -u \+%FT%TZ` writes it[^\n]*else <now>/],
      ['the --since search', /`cd [^`]*python3 -I tools\/ticket_shape\.py --since <time> --title "<title>"`/],
      ['the duplicate read', /On exit 1, read each issue a "ticket-shape: possible-duplicate:" line names/],
      ['the nothing-searched rule', /On any exit but 0 and 1 nothing was searched: file nothing, and the line is a failed line/],
      ['the pass the create waits on', /On exit 0, its last line starting "ticket-shape: pass:", file it/],
      ['the create', /`cd [^`]*gh issue create --title "<title>" --label change-request,ready-for-human [^`]*`/],
      ['the edge read', /`cd [^`]*gh issue view <ticket> --json blockedBy`/],
      ['the edge add', /`cd [^`]*gh issue edit <ticket> --add-blocked-by <number>`/],
      ['the comments read', /`cd [^`]*gh issue view <ticket> --json comments[^`]*`/],
      ['the number comment', /`cd [^`]*gh issue comment <ticket> --body-file [^`]*`/],
    ]
    let last = -1
    for (const [what, re] of steps) {
      const w = at(re)
      if (w < 0) fail(`#433: the Replay prompt does not name ${what}`)
      else if (w < last) fail(`#433: the Replay prompt reaches ${what} before the step that must precede it`)
      else last = w
    }
    if (!/found[^\n]*files nothing/.test(p)) fail('#433: the Replay prompt does not say a title already found files nothing')
    if (!/one that asks for the same change is the request, found already filed[^\n]*files nothing/.test(p)) fail('#678: the Replay prompt does not fold a possible duplicate that asks the same change into the request found')
    if (!/progress file only once its last step/.test(p)) fail('#433: the Replay prompt does not hold a create line out of the progress file until its last step')
    if (!/If neither exists(?:(?!If only)[^\n])*skip to step 3/.test(p)) fail('#433: the create steps broke the no-pending-file sentence')
  }

  // 25b. The script holds the Replay agent to the create rule by what it reports (#433): a title
  //      already found files nothing and gets its missing edge added and its number commented, which
  //      the hand-over says, with no refusal; a request both found and filed, a found request with no
  //      number, a blocked ticket left without its edge or its comment, or more create lines counted
  //      than reported, is refused and named (CODING_STANDARDS.md -> "A check fails closed").
  checks++
  {
    const REQ = 612
    const T1 = 433
    const T2 = 434
    const counted = (n) => ({ comment: { applied: 0, skipped: 0, failed: 0 }, edit: { applied: 0, skipped: 0, failed: 0 }, close: { applied: 0, skipped: 0, failed: 0 }, create: { applied: n, skipped: 0, failed: 0 } })
    const rec = (over) => ({ line: 2, title: 'The proxy needs a header contract', number: REQ, found: true, filed: false, tickets: [{ number: T1, edge: 'added', comment: 'posted' }, { number: T2, edge: 'present', comment: 'present' }], ...over })
    const run = (creates, n = creates.length) => execute(newRepo(), { date: DATE }, { replayCounts: counted(n), replay: { creates } })
    const replayed = (t) => (/### Replay\n\n([\s\S]*?)\n\n###/.exec(t) || [])[1] || ''
    const found = await run([rec({})])
    const fr = found.result
    if (fr.refusals.length) fail(`#433 found: refused ${JSON.stringify(fr.refusals)}, expected none`)
    const rl = replayed(fr.handover.text)
    if (!rl.includes(`- create line 2: ${cite(REQ)} The proxy needs a header contract, found open, filed nothing; ${cite(T1)}: edge added, number commented; ${cite(T2)}: edge already there, number already commented`)) fail(`#433 found: the hand-over's Replay section does not say the request was found, nothing filed and the edge added:\n${rl}`)
    const filedNew = await run([rec({ found: false, filed: true, tickets: [{ number: T1, edge: 'present', comment: 'posted' }] })])
    if (filedNew.result.refusals.length || !replayed(filedNew.result.handover.text).includes(`- create line 2: ${cite(REQ)} The proxy needs a header contract, filed; ${cite(T1)}: edge already there, number commented`)) fail(`#433 filed: refusals ${JSON.stringify(filedNew.result.refusals)}; Replay section:\n${replayed(filedNew.result.handover.text)}`)
    for (const [label, creates, n, named] of [
      ['found and filed', [rec({ filed: true })], 1, /create line 2 \(.*\) was found open and filed again, so the request may be filed twice/],
      ['found with no number', [rec({ number: 0 })], 1, /create line 2 \(.*\) was reported found or filed with no number/],
      ['an edge left out', [rec({ tickets: [{ number: T1, edge: 'none', comment: 'posted' }] })], 1, new RegExp(`create line 2 \\(.*\\) blocks ${cite(T1)}, which carries no edge from it`)],
      ['a comment left out', [rec({ tickets: [{ number: T1, edge: 'added', comment: 'none' }] })], 1, new RegExp(`create line 2 \\(.*\\) blocks ${cite(T1)}, which carries no comment naming its number`)],
      ['more counted than reported', [rec({})], 2, /counts 2 create line\(s\) applied and reports 1/],
    ]) {
      const r = (await run(creates, n)).result
      if (!r.refusals.some((x) => named.test(x)) || !named.test(r.handover.text)) fail(`#433 ${label}: not named in the refusals and the hand-over: ${JSON.stringify(r.refusals)}`)
    }
  }

  // 25c. integrator-edit narrows (#433; #421 Q5, Q9): it is only a Confirmed answer to a question in a
  //      "## Questions for Adam" comment on a ticket not labelled change-request, and its old "change
  //      request's status line" clause is gone: a Confirm on the Overnight issue never authorises a
  //      request's edit, which only Adam's Decision: comment on the request does. Classify reads the
  //      "## Proposed glossary / ADR" comment only for its ADR candidates.
  checks++
  {
    const cls = (await execute(newRepo(), { date: DATE, after: true })).prompt('classify')
    const ie = (/^- integrator-edit: .*$/m.exec(cls) || [''])[0]
    if (!ie) fail('#433: the Classify prompt defines no integrator-edit kind')
    else {
      if (!/Confirmed answer to a question in a "## Questions for Adam" comment/.test(ie)) fail(`#433: integrator-edit is not narrowed to a Confirmed grill answer: ${ie}`)
      if (!/not labelled change-request/.test(ie) || !/on a ticket labelled change-request is never this kind/.test(ie)) fail(`#433: integrator-edit does not exclude change-request tickets: ${ie}`)
      if (!/a Confirm on the Overnight issue never authorises a change request's edit/.test(ie)) fail(`#433: integrator-edit does not say a Confirm never authorises a request's edit: ${ie}`)
      if (/status line/.test(ie)) fail(`#433: integrator-edit still covers a change request's status line: ${ie}`)
    }
    const read = (/^For each question above, read .*$/m.exec(cls) || [''])[0]
    if (!/"## Proposed glossary \/ ADR" comment only for its ADR candidates/.test(read)) fail(`#433: Classify does not read proposals only for ADR candidates: ${read}`)
    if (!/a glossary or steering proposal there is never an answer/.test(read)) fail(`#433: Classify may still classify a proposal as an answer: ${read}`)
  }

  // 26. The morning's launch lines have one home (#489). On 2026-10-28 the arguments of the after pass
  //     were found only by reading badArguments, and a search for "morning" found an unrelated synced
  //     skill first. docs/agents/landing-work.md carries the four launches (#1082), whenToUse points there,
  //     and the doc's lines are held to the checker itself: an argument it requires that a line
  //     lacks, or one a line carries that it does not take, fails here. Then each drift is made on
  //     purpose, to the doc and to the checker, and must be caught.
  checks++
  {
    const LANDING = path.join(top, 'docs', 'agents', 'landing-work.md')
    const HEADING = "## The morning's launches"
    const checkerOf = (src) => {
      const m = /^const KNOWN_ARGS = [\s\S]*?\n {2}return bad\n}\n/m.exec(src)
      return m ? new Function(`${m[0]}\nreturn badArguments`)() : null
    }
    const launchProblems = (doc, src, meta) => {
      const bad = []
      const badArgs = checkerOf(src)
      if (!badArgs) return ['morning.js has no KNOWN_ARGS ... badArguments span to hold the doc against']
      const at = doc.indexOf(`\n${HEADING}\n`)
      if (at < 0) return [`docs/agents/landing-work.md has no "${HEADING}" section`]
      const rest = doc.slice(at + 1)
      const next = rest.indexOf('\n## ', HEADING.length)
      const section = next < 0 ? rest : rest.slice(0, next)
      const lines = [...section.matchAll(/^Workflow\(\{ scriptPath: ("[^"\n]*"), args: (\{[^\n]*\}) \}\)$/gm)]
      if (lines.length !== 4) bad.push(`the section carries ${lines.length} Workflow({ scriptPath, args }) line(s), expected 4`)
      const launches = []
      for (const [whole, sp, a] of lines) {
        try { launches.push({ whole, scriptPath: JSON.parse(sp), args: JSON.parse(a) }) } catch (e) { bad.push(`a launch line is not JSON in its scriptPath and args: ${whole} (${e.message})`) }
      }
      const modes = ['the morning pass', 'the draft check', 'the follow-ups pass', 'the after pass']
      launches.forEach((l, i) => {
        const a = l.args
        const name = modes[i] || `launch ${i + 1}`
        for (const r of badArgs(a)) bad.push(`${name}: the checker refuses its arguments: ${r}`)
        // #1082 Q15: the follow-ups pass reads no worktree, and its line carries no wt.
        if (a.repo === undefined || (i === 2 ? a.wt !== undefined : a.wt === undefined) || (a.date === undefined && a.issue === undefined)) bad.push(`${name}: it lacks one of repo, ${i === 2 ? 'date or issue, or carries a wt it does not read' : 'wt, and date or issue'}`)
        if (typeof a.repo === 'string' && l.scriptPath !== `${a.repo.replace(/\/+$/, '')}/.claude/workflows/morning.js`) bad.push(`${name}: scriptPath ${l.scriptPath} is not the repo's .claude/workflows/morning.js`)
        if (i === 0 && !(a.after === false && a.confirmFile === undefined)) bad.push(`${name}: expected "after": false and no confirmFile, got ${JSON.stringify(a)}`)
        if (i === 1 && !(typeof a.confirmFile === 'string' && a.after === undefined)) bad.push(`${name}: expected a confirmFile and no after, got ${JSON.stringify(a)}`)
        if (i === 2 && !(a.followups === true && a.after === undefined && a.confirmFile === undefined)) bad.push(`${name}: expected "followups": true and no after or confirmFile, got ${JSON.stringify(a)}`)
        if (i === 3 && !(a.after === true && a.confirmFile === undefined && a.followups === undefined)) bad.push(`${name}: expected "after": true and no confirmFile or followups, got ${JSON.stringify(a)}`)
        for (const k of ['repo', 'date', 'issue', ...(i === 2 ? [] : ['wt'])]) if (launches[0] && a[k] !== launches[0].args[k]) bad.push(`${name}: its ${k} differs from the morning pass's`)
      })
      if (!section.includes('`<wt>/overnight`')) bad.push('the section does not say which worktree root wt means (`<wt>/overnight` is the integration worktree)')
      if (!section.includes('~/.claude/skills/synced') || !/unrelated/.test(section)) bad.push('the section does not say the morning skill under ~/.claude/skills/synced is an unrelated one')
      const w = (meta && meta.whenToUse) || ''
      if (!w.includes('docs/agents/landing-work.md') || !w.includes(HEADING.replace(/^## /, ''))) bad.push(`whenToUse does not point at docs/agents/landing-work.md -> "${HEADING.replace(/^## /, '')}": ${w}`)
      const known = (/^const KNOWN_ARGS = (\[.*\])$/m.exec(src) || [])[1]
      for (const k of known ? JSON.parse(known.replace(/'/g, '"')) : []) if (new RegExp(`\\b${k}:`).test(w)) bad.push(`whenToUse lists the argument ${k}, which the doc's launch lines carry`)
      return bad
    }
    const doc = fs.readFileSync(LANDING, 'utf8')
    const src = fs.readFileSync(scriptPath, 'utf8')
    for (const p of launchProblems(doc, src, loadMeta())) fail(`#489: ${p}`)
    // #635 Q32: the two paragraphs the Confirm approved, verbatim apart from wrapping, the second
    // straight after the first and both before the after pass's launch line. #1387's decided paragraph,
    // on judging an after-pass refusal over a landed head, sits between them and the launch (#1434).
    // #1620's decided sentences on the scratch sweep extend the first paragraph past its approved text,
    // so the first is matched as a verbatim prefix and the second still in full.
    const Q32 = [
      'The after pass, once `tools/land.sh` has merged the pull request: it refuses until `origin/main` contains the integration tip identified from the merged landing pull request, then closes the landed tickets, unassigns, removes the worktrees whose tips are on `origin/main`, the integration worktree last, and prunes.',
      'The after pass also applies every confirmed answer. It closes the Overnight issue once every question on it is settled: answered no, applied, or held by a ticket its `## After <date>` comment names. A commit answer counts as applied only once its commit is on `origin/main`; an unlanded commit answer keeps the issue open and is not settled merely by naming its source ticket. Any unsettled question or refusal in that pass keeps the issue open, and that comment lists what is left. Relaunch the after pass after a later Confirm or landing.',
    ]
    const paras = doc.split(/\n\s*\n/).map((x) => x.replace(/\s+/g, ' ').trim())
    const p1 = paras.findIndex((x) => x === Q32[0] || x.startsWith(`${Q32[0]} `))
    const launch = paras.findIndex((x) => x.includes('"after": true }'))
    const REFUSAL = 'When the after pass refuses because the landed head is not the one the morning verified,'
    if (p1 < 0 || paras[p1 + 1] !== Q32[1] || !(paras[p1 + 2] || '').startsWith(REFUSAL) || launch !== p1 + 3) fail(`#635 Q32: docs/agents/landing-work.md does not carry the two approved paragraphs, in order, then #1387's refusal paragraph, before the after launch (found the first at ${p1}, the launch at ${launch})`)
    // #1082 Q13: the section's paragraphs as the ticket quotes them, verbatim apart from wrapping; the
    // follow-ups pass's paragraph and launch straight after the draft check's launch, and before the after
    // pass's first paragraph.
    const QUOTED = [
      'An overnight run lands through the morning workflow, `.claude/workflows/morning.js` (#78), which a session launches with the Workflow tool by `scriptPath`, so the landed file runs and not a session\'s snapshot of it. It has four launches, below in the order a session meets them. Each line is complete: copy it and change the night\'s date. `repo` is the main checkout. `wt` is the worktree root the overnight run used, the one its own launch was given, outside the repository: `<wt>/overnight` is the integration worktree and `<wt>/<owner>-<task id>` each ticket\'s. The Overnight issue\'s number, as `"issue": <n>`, may stand for `date`.',
      'The morning pass, the morning after the run: it replays the night\'s pending tracker writes, verifies and pushes the integration branch, opens its one pull request and posts the hand-over. It applies no answer and files no follow-up: the after pass applies the confirmed answers, and the follow-ups pass files the review records\' follow-ups. A re-run, once whatever stopped Verify is fixed, takes the same line.',
      'The draft check, before a Confirm comment is posted: `confirmFile` is the draft\'s absolute path. The run sorts the questions the way the after pass would, prints the result and writes nothing. It reads no worktree, so `wt` may be left out, and `after` is refused beside it.',
      'The follow-ups pass, when the review records\' follow-ups should be filed: it reads the pull requests into `main` from the last checkpoint, files each follow-up no issue holds, and posts `## Follow-ups <date>` on the Overnight issue with the open Apply tickets of every night. When coverage is incomplete the checkpoint stays, so the next pass reads the same span again. It reads no worktree, so `wt` may be left out, and `after` and `confirmFile` are refused beside it.',
      'The script\'s `badArguments` is the arguments\' checker, and `morning_tests.mjs` beside it holds these four lines to it: a line here missing an argument the checker requires, or carrying one it does not take, fails that test. The `morning` skill under `~/.claude/skills/synced` is a different, unrelated skill of the same name, a personal morning brief; a search for this workflow\'s launch stops here.',
    ]
    for (const q of QUOTED) if (!paras.includes(q)) fail(`#1082 Q13: docs/agents/landing-work.md does not carry the quoted paragraph ${JSON.stringify(q.slice(0, 80))}...`)
    const fuPara = paras.indexOf(QUOTED[3])
    const draftLaunch = paras.findIndex((x) => x.includes('"confirmFile": '))
    if (fuPara !== draftLaunch + 1 || !paras[fuPara + 1].includes('"followups": true }') || p1 !== fuPara + 2) fail(`#1082 Q13: the follow-ups pass's paragraph and launch are not between the draft check's launch and the after pass (draft launch ${draftLaunch}, follow-ups ${fuPara}, after ${p1})`)
    if (/while #1082 is open/.test(doc)) fail('#1082 Q8: the overnight skip paragraph is still in docs/agents/landing-work.md')
    // Each drift the ticket names is caught: a required argument dropped from a line, an argument the
    // checker does not take added to one, a new argument the checker starts requiring, and a
    // whenToUse that lists arguments again.
    const fromWt = doc.replace(/, "wt": "[^"\n]*"(?=, "after": false)/, '')
    const extra = doc.replace(/"after": true \}/, '"after": true, "dryRun": true }')
    const stricter = src.replace("const KNOWN_ARGS = ['date',", "const KNOWN_ARGS = ['night', 'date',").replace('  const bad = []\n', "  const bad = []\n  if (a.night === undefined) bad.push('night: required')\n")
    const listing = { ...loadMeta(), whenToUse: 'The morning after an overnight run; once the pull request lands, again with after: true' }
    const fuAfter = doc.replace(/"followups": true \}/, '"followups": true, "after": true }')
    const fuWt = doc.replace(/"date": "2026-10-29", "followups": true \}/, '"date": "2026-10-29", "wt": "/Users/adammedford/.worktrees/overnight-2026-10-29", "followups": true }')
    for (const [label, d, s, m] of [
      ['wt dropped from the morning pass', fromWt, src, loadMeta()],
      ['after: true on the follow-ups pass', fuAfter, src, loadMeta()],
      ['a wt on the follow-ups pass, which reads none', fuWt, src, loadMeta()],
      ['an unknown argument on the after pass', extra, src, loadMeta()],
      ['a checker that requires a new argument', doc, stricter, loadMeta()],
      ['a whenToUse that lists after: true', doc, src, listing],
    ]) {
      if (d === doc && s === src && m.whenToUse === loadMeta().whenToUse) { fail(`#489: the mutation "${label}" changed nothing`); continue }
      if (!launchProblems(d, s, m).length) fail(`#489: the launch-line check missed ${label}`)
    }
  }

  // 27. A morning on an already merged pull request (#661). On 2026-10-30 Verify stopped at step 6
  //     because #620 had merged, and the hand-over said "Review record: none", "CI: none" and repeated
  //     the landing command; on 2026-10-29 tools/land.sh had pruned the branch and Verify stopped at
  //     step 2. Verify now looks for a merged landing pull request first and reports it as state the
  //     script judges with the after pass's checks (Q23, Q26), and the hand-over says merged (Q25, Q28).
  //     Since #1082 (Q4) the morning applies nothing over it: the hand-over names the evidence the after
  //     pass's Apply needs, or why it will not run, and the after pass's launch.
  const MERGED_AT = '2026-10-21T10:00:00Z'
  const LANDED_PR = { number: 400, url: 'https://github.com/adammedford/spa-platform/pull/400', headRefOid: HEAD, mergeCommit: sha('9'), mergedAt: MERGED_AT }
  const LANDING = { prState: 'merged', landed: [LANDED_PR], merge: { commit: sha('9'), mergedAt: MERGED_AT }, verifiedHead: HEAD, originMain: sha('9'), contained: true }
  // The merged report, with the open pull request's stale description served too, so a refresh would show.
  const mergedRun = (served = {}, landing = {}, verify = {}) => execute(newRepo(), { date: DATE }, {
    issue: AFTER_NIGHT, kinds: {}, classes: AFTER_CLASSES, ...served,
    verify: { outcome: 'merged', prReused: true, prBody: BODY_287_FIRST, worktrees: [], ...verify, landing: { ...LANDING, ...landing } },
  })
  const landingOf = (r) => section(r.result.handover.text, 'Landing')
  const MERGED_LINE = /^- Pull request #400 is merged\b/m
  const MERGED_REFUSED = /merged report was refused/
  const noCommands = (label, text) => {
    if (/land\.sh/.test(text)) fail(`#661 Q28, ${label}: the hand-over carries the landing script:\n${text}`)
    if (/review-queue/.test(text)) fail(`#661 Q28, ${label}: the hand-over carries the review-queue command:\n${text}`)
    if (text.includes('`')) fail(`#661 Q28, ${label}: the hand-over carries a backtick span`)
  }

  // 27a. Box 2: nothing that precedes a merge runs on a merged report.
  checks++
  const merged = await mergedRun()
  {
    const L = merged.labels
    if (L.includes('pr-refresh')) fail(`#661 Q23: a merged run refreshed the description of a merged pull request: ${L.join(', ')}`)
    if (L.includes('after')) fail(`#661 Q28: the morning ran the after pass's cleanup agent, which the hand-over refers to the after pass: ${L.join(', ')}`)
    if (merged.result.refusals.length) fail(`#661 Q27: a merged run with its evidence in place refused: ${JSON.stringify(merged.result.refusals)}`)
    if (!merged.result.merged || merged.result.merged.commit !== sha('9') || merged.result.merged.pr !== 400) fail(`#661 Q26: the run does not return the merged pull request: ${JSON.stringify(merged.result.merged)}`)
    const vp = merged.prompt('verify')
    const at = vp.indexOf(`gh pr list --head overnight/${DATE} --base main --state merged`)
    const later = ['1. The main checkout', `--is-ancestor <base> overnight/${DATE}`, 'tools/check.sh --base', `push -u origin overnight/${DATE}`, 'gh pr create']
    if (!(at > 0) || later.some((s) => !(vp.indexOf(s) > at))) fail(`#661 Q23: the Verify prompt does not ask for the merged-PR check before the steps that need the integration branch (at ${at}; ${later.map((s) => `${s} at ${vp.indexOf(s)}`).join('; ')})`)
    if (!/run none of steps 1 to 8/.test(vp)) fail('#661 Q23: the Verify prompt does not skip the steps that precede a merge on a merged pull request')
    for (const f of ['prState', 'merge', 'landed', 'verifiedHead', 'contained']) if (!vp.includes(f)) fail(`#661 Q26: the Verify prompt does not ask for ${f}`)
  }

  // 27b. Box 3: a malformed or ambiguous merged report is refused, nothing is applied over it, and the
  //      hand-over prints no merged-PR line and no command over it.
  checks++
  for (const [label, served, landing, verify] of [
    ['no merge commit', {}, { merge: { commit: '', mergedAt: MERGED_AT } }, {}],
    ['a short merge commit', {}, { merge: { commit: '9999999', mergedAt: MERGED_AT } }, {}],
    ['no prState', { verifyDrop: ['prState'] }, {}, {}],
    ['a merged outcome over an open prState', {}, { prState: 'open' }, {}],
    ['a stop over a merged prState', {}, {}, { outcome: 'stop', step: 2, reason: 'the integration branch does not exist' }],
    ['two merged pull requests', {}, { landed: [LANDED_PR, { ...LANDED_PR, number: 401, url: LANDED_PR.url.replace('400', '401') }] }, {}],
    ['a head the morning did not verify', {}, { verifiedHead: OLDER }, {}],
    ['a head that is not the merged pull request\'s', {}, { landed: [{ ...LANDED_PR, headRefOid: OLDER }] }, {}],
    ['a head origin/main does not contain', {}, { contained: false }, {}],
    // A pull request other than the one that merged: judgeMerged's pr-number check (review of #661).
    ['a pull request that is not the merged one', {}, { pr: { number: 401, url: LANDED_PR.url.replace('400', '401') } }, {}],
    // A full merge-commit sha that is not the one the merged pull request lists, and no merged pull request at
    // all: the earlier rows gave only an empty or short sha and two pull requests, so the sha comparison and the
    // exactly-one rule could each be weakened with this companion green (review of #737).
    ['a merge commit that is not the pull request\'s', {}, { merge: { commit: sha('8'), mergedAt: MERGED_AT } }, {}],
    ['no merged pull request', {}, { landed: [] }, {}],
  ]) {
    const r = await mergedRun(served, landing, verify)
    const text = r.result.handover.text
    if (!r.result.refusals.some((x) => MERGED_REFUSED.test(x)) || !MERGED_REFUSED.test(text)) fail(`#661 Q26, ${label}: not refused: ${JSON.stringify(r.result.refusals)}`)
    if (r.result.merged) fail(`#661 Q26, ${label}: the run returns a merged pull request over a refused report`)
    if (r.labels.includes('classify') || APPLIERS(r.labels).length) fail(`#661 Q26, ${label}: Apply ran over a refused merged report: ${r.labels.join(', ')}`)
    if (MERGED_LINE.test(text) || /\bis merged\b/.test(landingOf(r))) fail(`#661 Q26, ${label}: the hand-over prints a merged-PR line over a refused report:\n${landingOf(r)}`)
    noCommands(label, text)
  }
  // The refusals name what was wrong.
  for (const [label, landing, want] of [['two', { landed: [LANDED_PR, { ...LANDED_PR, number: 401 }] }, /2 merged pull requests/], ['verified', { verifiedHead: OLDER }, new RegExp(`the morning verified ${OLDER}`)], ['none', { landed: [] }, /0 merged pull requests/], ['contained', { contained: false }, /does not contain/], ['another pull request', { pr: { number: 401, url: LANDED_PR.url.replace('400', '401') } }, /#401 is not #400, the one that merged/], ['another merge commit', { merge: { commit: sha('8'), mergedAt: MERGED_AT } }, new RegExp(`#400 lists ${sha('9')}`)]]) {
    const r = await mergedRun({}, landing)
    if (!r.result.refusals.some((x) => want.test(x))) fail(`#661 Q26, ${label}: the refusal does not say why: ${JSON.stringify(r.result.refusals)}`)
  }

  // 27c. Box 4, as #1082 Q4 has it: a merged pull request, a merge record naming its actual head and
  //      green CI on it: the morning runs no Apply and no Follow-ups agent, and the hand-over names the
  //      after pass's launch, whose appliers are the only ones (#1082 Q14).
  checks++
  {
    if (merged.labels.some((l) => l === 'classify' || l.startsWith('apply:') || l.startsWith('comments-batch:') || l.startsWith('followups'))) fail(`#1082 Q4: a cleared merged run dispatched an Apply or Follow-ups agent: ${merged.labels.join(', ')}`)
    const launch = /Launch it now: the Workflow tool with scriptPath \S+\/\.claude\/workflows\/morning\.js and args (\{[^\n}]*\})/.exec(landingOf(merged))
    const a = launch ? JSON.parse(launch[1]) : {}
    if (!launch || a.after !== true || a.date !== DATE || (checkerOfSrc(fs.readFileSync(scriptPath, 'utf8')) || (() => ['no checker']))(a).length) fail(`#1082 Q4: the merged hand-over does not name the after pass's launch:\n${landingOf(merged)}`)
  }

  // 27d. Box 5: with the record missing, a hold, a record of another head, or CI red, pending or none,
  //      Apply is skipped and the hand-over names the reason; a record without green CI clears nothing.
  checks++
  for (const [label, served, verify, why] of [
    ['no record', { recordComments: [] }, {}, /no review record names c{40}/],
    ['a hold', { recordComments: HOLD }, {}, /says hold/],
    ['a record of another head', { agentRecord: { verdict: 'merge', head: OLDER, url: 'https://github.com/adammedford/spa-platform/pull/400#issuecomment-13', reader: 'exit 0' } }, {}, /no review record names c{40}/],
    ['red CI', {}, { ci: 'red' }, /CI is red on c{40}/],
    ['pending CI', {}, { ci: 'pending' }, /CI is pending on c{40}/],
    ['no CI', {}, { ci: 'none' }, /CI is none on c{40}/],
  ]) {
    const r = await mergedRun(served, {}, verify)
    if (r.labels.includes('classify') || APPLIERS(r.labels).length) fail(`#661 Q27, ${label}: Apply ran: ${r.labels.join(', ')}`)
    if (!r.result.refusals.some((x) => why.test(x))) fail(`#661 Q27, ${label}: the refusals do not name why the after pass's Apply will not run: ${JSON.stringify(r.result.refusals)}`)
    const land = landingOf(r)
    if (!new RegExp(`^- The after pass's Apply will not run until this clears: [^\\n]*${why.source}`, 'm').test(land)) fail(`#661 Q28, ${label}: the Landing block does not name why the after pass's Apply will not run:\n${land}`)
    if (!MERGED_LINE.test(land)) fail(`#661 Q28, ${label}: the merge was refused with the evidence; the hand-over lost its merged line:\n${land}`)
    if (!/after pass's\. Launch it now: /.test(land)) fail(`#1082 Q4, ${label}: the Landing block does not name the after pass's launch:\n${land}`)
    if (r.result.refusals.some((x) => MERGED_REFUSED.test(x))) fail(`#661 Q27, ${label}: the merge itself is named as a refusal`)
    noCommands(label, r.result.handover.text)
  }

  // 27e. Box 6: the hand-over for a merged pull request.
  checks++
  {
    const text = merged.result.handover.text
    const land = landingOf(merged)
    if (!new RegExp(`^- Pull request #400 is merged: merge commit ${sha('9')}[^\\n]*head ${HEAD}[^\\n]*landed`, 'm').test(land)) fail(`#661 Q25: no line calls #400 merged with its merge commit and its rows landed:\n${land}`)
    if (/(pull request|#400)( itself)? (is|has|was) landed|landed by pull request/i.test(text)) fail(`#661 Q25: the hand-over says the pull request itself landed:\n${land}`)
    if (!/^- The after pass may apply: the review record of c{40} says merge \(https:\S+issuecomment-11\), and CI is green on c{40} \(https:\S+\)/m.test(land)) fail(`#661 Q28: the Landing block does not name the evidence the after pass's Apply needs:\n${land}`)
    if (!/^- Apply, the cleanup [^\n]*the settlement of each question and the close of Overnight #226 are the after pass's/m.test(land)) fail(`#1082 Q4: the Landing block does not refer Apply, the cleanup, the settlement and the close to the after pass:\n${land}`)
    if (/Apply ran|completed|^### Applied/m.test(text)) fail(`#1082 Q4: the merged hand-over says Apply ran or lists what it applied:\n${text}`)
    if (!/is merged/.test(section(text, 'Pull request description'))) fail(`#661 Q28: "Pull request description" does not say the pull request is merged:\n${section(text, 'Pull request description')}`)
    if (/fork point not read/.test(text.split('\n')[2] || '')) fail(`#661 Q28: the first line reads a merged run as one whose fork point was not read: ${text.split('\n')[2]}`)
    noCommands('merged', text)
  }

  // 27f. Box 7: the Agent budget header states the packing rule as it is, and the agent budget the
  //      merged path takes; a merged run stays within it.
  checks++
  {
    const src = fs.readFileSync(scriptPath, 'utf8')
    // The paragraph as prose: its comment markers and line breaks read as one space.
    const header = ((/^\/\/ Agent budget[\s\S]*?(?=\n\/\/\n)/m.exec(src) || [''])[0]).replace(/\n\/\/ /g, ' ')
    for (const said of ['24,000-byte', 'BATCH_BYTES', 'read alone', 'no total cap', 'not a hard bound']) if (!header.includes(said)) fail(`#661 Q24: the Agent budget header does not say "${said}":\n${header}`)
    if (!/^const BATCH_BYTES = 24000$/m.test(src)) fail('#661 Q24: BATCH_BYTES is not the 24,000 bytes the header states')
    if (!/already merged/.test(header)) fail('#661 Q24: the Agent budget header does not give the merged path\'s budget')
    // #1082: the morning's four, on a merged run too, besides the reader of the earlier hand-overs.
    const core = merged.labels.filter((l) => !l.startsWith('handover-read'))
    if (core.length > 4 || merged.result.agents !== merged.labels.length) fail(`#1082: a merged run took ${core.length} agents besides the hand-over reader, and counts ${merged.result.agents} of ${merged.labels.length}: ${merged.labels.join(', ')}`)
  }

  // 28. A second hand-over on one night posts the sections that changed and nothing identical (#969).
  //     On 2026-11-04 #799 carried a "## Morning 2026-11-04" of 46 KB and a second of 42 KB. A pass that
  //     finds an earlier hand-over of its own heading by Adam posts "<heading> (delta)", opening with a
  //     link to the whole comment it extends, each changed section whole and each other one as one
  //     "### <title> (unchanged)" line; one identical to the latest earlier hand-over is not posted.
  //     Each delta is proved complete: every section of the new whole hand-over is either in the delta
  //     verbatim, or named unchanged there and verbatim in the comment it extends.
  checks++
  {
    const posted = (r, l) => (/BEGIN HAND-OVER\n([\s\S]*)\nEND HAND-OVER/.exec(r.prompt(l)) || [])[1] || ''
    // A hand-over's sections as the test reads them: the opening (between the heading and the first
    // "### "), then each "### " block, by title, each without the blank lines around it.
    const parts = (text) => {
      const lines = text.split('\n')
      const out = new Map([['', []]])
      let cur = ''
      for (const l of lines.slice(1)) {
        if (l.startsWith('### ')) { cur = l.slice(4); out.set(cur, [l]) } else out.get(cur).push(l)
      }
      for (const [k, v] of out) out.set(k, v.join('\n').trim())
      return out
    }
    const complete = (label, whole, earlier, delta, url) => {
      const lines = delta.split('\n')
      if (lines[0] !== `${whole.split('\n')[0]} (delta)`) fail(`#969 ${label}: the delta opens ${JSON.stringify(lines[0])}, not the heading with " (delta)"`)
      if (!(lines[2] || '').startsWith(`Extends ${url}`)) fail(`#969 ${label}: the delta does not open with a link to the comment it extends, ${url}: ${JSON.stringify(lines[2])}`)
      const now = parts(whole)
      const was = parts(earlier)
      const d = parts(delta)
      let changed = 0
      for (const [title, body] of now) {
        const name = title || 'Opening'
        const given = title ? d.get(title) : (d.get('Opening') || '').replace(/^### Opening\n\n?/, '')
        if (d.has(`${name} (unchanged)`)) {
          if (d.get(`${name} (unchanged)`) !== `### ${name} (unchanged)`) fail(`#969 ${label}: the unchanged line for ${name} is not one line`)
          if (was.get(title) !== body) fail(`#969 ${label}: ${name} is named unchanged, but it changed:\n${was.get(title)}\n---\n${body}`)
        } else if (given === body) changed++
        else fail(`#969 ${label}: the section ${name} is neither given whole nor named unchanged in the delta:\n${delta}`)
      }
      if (!changed) fail(`#969 ${label}: the delta gives no changed section`)
      for (const title of was.keys()) if (title && !now.has(title) && !d.has(`${title} (removed)`)) fail(`#969 ${label}: the section ${title}, gone from the new hand-over, is not named removed`)
    }

    // 28a. The Hand-over step. The first hand-over of the night is posted whole, as before.
    // A hand-over names the main checkout, a new throwaway repository on each run, so an earlier one is
    // served as that run's checkout would have written it.
    const envFirst = newRepo()
    const first = await execute(envFirst, { date: DATE })
    const W1 = first.result.handover.text
    const into = (env, text, from = envFirst) => text.split(from.repo).join(env.repo)
    if (posted(first, 'handover') !== W1 || first.result.handover.mode !== 'whole' || first.labels.some((l) => l.startsWith('handover-read'))) fail(`#969: a night with no earlier hand-over did not post the whole one: mode ${first.result.handover.mode}, ${first.labels.join(', ')}`)
    const at97 = `${URL(ISSUE)}#issuecomment-97`
    const withEarlier = (...cs) => issueWith([...QUESTIONS, CONFIRM, ...cs])
    const RED = { verify: { ci: 'red', failingJobs: ['.NET build and test'] } }
    // A second pass with CI now red: Landing and Refusals change, the Replay section does not.
    const envSecond = newRepo()
    const second = await execute(envSecond, { date: DATE }, { issue: withEarlier(comment(97, into(envSecond, W1), '2026-10-21T09:00:00Z')), ...RED })
    const D2 = posted(second, 'handover')
    complete('morning', second.result.handover.text, into(envSecond, W1), D2, at97)
    if (!/^### Replay \(unchanged\)$/m.test(D2) || /^- comment 0 applied/m.test(D2)) fail(`#969: the unchanged Replay section is carried whole in the delta:\n${D2}`)
    if (!/^### Landing$/m.test(D2) || !/CI on c{40}: red/.test(D2)) fail(`#969: the changed Landing section is not in the delta:\n${D2}`)
    if (second.result.handover.mode !== 'delta' || second.result.handover.extends !== at97 || second.result.handover.posts !== D2 || !second.result.handover.posted) fail(`#969: the delta run returns ${JSON.stringify({ ...second.result.handover, text: undefined, posts: undefined })}`)
    if (second.labels[second.labels.length - 1] !== 'handover' || second.labels.indexOf('handover-read:1') < 0) fail(`#969: the earlier hand-over was not read before the post: ${second.labels.join(', ')}`)
    // The same hand-over again: nothing is posted, and the pass says so.
    const envAgain = newRepo()
    const again = await execute(envAgain, { date: DATE }, { issue: withEarlier(comment(97, into(envAgain, W1), '2026-10-21T09:00:00Z')) })
    if (again.labels.includes('handover') || again.result.handover.posted || again.result.handover.mode !== 'identical' || again.result.handover.url !== at97) fail(`#969: an identical hand-over was posted, or not reported: ${again.labels.join(', ')}; ${JSON.stringify({ ...again.result.handover, text: undefined })}`)
    if (!/identical/.test(again.result.handover.note || '')) fail(`#969: the pass does not say the identical hand-over was not posted: ${again.result.handover.note}`)
    // The same delta again, over the whole one and the delta posted after it: nothing is posted.
    const at98 = `${URL(ISSUE)}#issuecomment-98`
    const envThird = newRepo()
    const third = await execute(envThird, { date: DATE }, { issue: withEarlier(comment(97, into(envThird, W1), '2026-10-21T09:00:00Z'), comment(98, into(envThird, D2, envSecond), '2026-10-21T10:00:00Z')), ...RED })
    if (third.labels.includes('handover') || third.result.handover.mode !== 'identical' || third.result.handover.url !== at98) fail(`#969: a delta identical to the latest one was posted: ${third.labels.join(', ')}; mode ${third.result.handover.mode}, url ${third.result.handover.url}`)
    // A third pass that changed again extends the whole comment, not the delta.
    const fourth = await execute(newRepo(), { date: DATE }, { issue: withEarlier(comment(97, W1, '2026-10-21T09:00:00Z'), comment(98, D2, '2026-10-21T10:00:00Z')), verify: { ci: 'pending' } })
    complete('morning, after a delta', fourth.result.handover.text, W1, posted(fourth, 'handover'), at97)
    // Only Adam's comment headed exactly "## Morning <date>" is a hand-over; any other is posted over whole.
    for (const [label, c] of [
      ['someone else\'s', { ...comment(97, W1, '2026-10-21T09:00:00Z'), author: 'someone-else' }],
      ['another night\'s', comment(97, W1.replace(`## Morning ${DATE}`, '## Morning 2026-10-20'), '2026-10-21T09:00:00Z')],
      ['a longer heading', comment(97, W1.replace(`## Morning ${DATE}`, `## Morning ${DATE} draft`), '2026-10-21T09:00:00Z')],
    ]) {
      const r = await execute(newRepo(), { date: DATE }, { issue: withEarlier(c) })
      if (posted(r, 'handover') !== r.result.handover.text || r.result.handover.mode !== 'whole') fail(`#969: ${label} comment was read as an earlier hand-over: mode ${r.result.handover.mode}`)
    }
    // ...nor after a whole one: a longer heading after it is not the latest hand-over, so the same
    // hand-over again is still identical to the whole one.
    {
      const env = newRepo()
      const r = await execute(env, { date: DATE }, { issue: withEarlier(comment(97, into(env, W1), '2026-10-21T09:00:00Z'), comment(98, into(env, W1).replace(`## Morning ${DATE}`, `## Morning ${DATE} (delta) draft`), '2026-10-21T10:00:00Z')) })
      if (r.result.handover.mode !== 'identical' || r.result.handover.url !== at97 || !/\.comments\[5\]/.test(r.prompt('handover-read:1'))) fail(`#969: a comment headed longer than "## Morning ${DATE} (delta)" was read as the latest hand-over: mode ${r.result.handover.mode}, url ${r.result.handover.url}`)
    }
    // A section the earlier hand-over had and this one has not is named removed.
    const envGone = newRepo()
    const gone = await execute(envGone, { date: DATE }, { issue: withEarlier(comment(97, into(envGone, W1).replace('\n\n### Replay\n', '\n\n### Findings\n\n- an old finding\n\n### Replay\n'), '2026-10-21T09:00:00Z')) })
    if (gone.result.handover.mode !== 'delta' || !/^### Findings \(removed\)$/m.test(posted(gone, 'handover')) || /an old finding/.test(posted(gone, 'handover'))) fail(`#969: a section gone from the hand-over is not named removed: mode ${gone.result.handover.mode}\n${posted(gone, 'handover')}`)
    // Sections are matched by title, so an earlier hand-over whose titles repeat is not diffed: posted whole, saying why.
    const envTwice = newRepo()
    const twice = await execute(envTwice, { date: DATE }, { issue: withEarlier(comment(97, into(envTwice, W1).replace('\n\n### Replay\n', '\n\n### main\n\n- twice\n\n### Replay\n'), '2026-10-21T09:00:00Z')) })
    if (twice.result.handover.mode !== 'whole' || posted(twice, 'handover') !== twice.result.handover.text || !/repeats/.test(twice.result.handover.note)) fail(`#969: an earlier hand-over with a repeated title was diffed: mode ${twice.result.handover.mode}, note ${twice.result.handover.note}`)
    // ...but one identical to the latest earlier hand-over needs no diff, so its titles do not matter (#1132):
    // nothing is posted, and the note does not say posted whole. A failing job's name carries the title
    // into the text this pass writes, and the same pass with another job's name changes one line of it.
    for (const [label, title] of [['a repeated title', 'Replay'], ['a title reading as a delta\'s mark', 'Old findings (unchanged)']]) {
      const jobs = (name) => ({ verify: { ci: 'red', failingJobs: [`${name}\n\n### ${title}\n\n- again`] } })
      const envOwn = newRepo()
      const own = await execute(envOwn, { date: DATE }, jobs('.NET build and test'))
      const T = own.result.handover.text
      const heldTitles = T.split('\n').filter((l) => l.startsWith('### ')).map((l) => l.slice(4))
      if (!heldTitles.includes(title) || (title === 'Replay' && new Set(heldTitles).size === heldTitles.length)) fail(`#1132 ${label}: the fixture's hand-over does not hold it: ${heldTitles.join(', ')}`)
      const envSame = newRepo()
      const same = await execute(envSame, { date: DATE }, { issue: withEarlier(comment(97, into(envSame, T, envOwn), '2026-10-21T09:00:00Z')), ...jobs('.NET build and test') })
      if (same.labels.includes('handover') || same.result.handover.posted || same.result.handover.mode !== 'identical' || same.result.handover.url !== at97) fail(`#1132 ${label}: an identical hand-over was decided ${same.result.handover.mode}: ${same.labels.join(', ')}; url ${same.result.handover.url}`)
      if (!/identical/.test(same.result.handover.note) || /posted whole/.test(same.result.handover.note)) fail(`#1132 ${label}: the identical hand-over's note reads: ${same.result.handover.note}`)
      // Changed, the titles still hold it to whole, and the note says why.
      const envMoved = newRepo()
      const moved = await execute(envMoved, { date: DATE }, { issue: withEarlier(comment(97, into(envMoved, T, envOwn), '2026-10-21T09:00:00Z')), ...jobs('Another job') })
      if (moved.result.handover.mode !== 'whole' || posted(moved, 'handover') !== moved.result.handover.text || !/repeats or reads as a delta's mark/.test(moved.result.handover.note)) fail(`#1132 ${label}: a changed hand-over was decided ${moved.result.handover.mode}: ${moved.result.handover.note}`)
      // The same when only this hand-over holds the title, over an earlier one that does not.
      const envOnlyNow = newRepo()
      const onlyNow = await execute(envOnlyNow, { date: DATE }, { issue: withEarlier(comment(97, into(envOnlyNow, W1), '2026-10-21T09:00:00Z')), ...jobs('.NET build and test') })
      if (onlyNow.result.handover.mode !== 'whole' || posted(onlyNow, 'handover') !== onlyNow.result.handover.text || !/repeats or reads as a delta's mark/.test(onlyNow.result.handover.note)) fail(`#1132 ${label}: a hand-over holding it, over an earlier one that does not, was decided ${onlyNow.result.handover.mode}: ${onlyNow.result.handover.note}`)
      // Identical to the whole comment with a delta after it is not identical to the latest: posted whole.
      const envOlder = newRepo()
      const older = await execute(envOlder, { date: DATE }, { issue: withEarlier(comment(97, into(envOlder, T, envOwn), '2026-10-21T09:00:00Z'), comment(98, into(envOlder, D2, envSecond), '2026-10-21T10:00:00Z')), ...jobs('.NET build and test') })
      if (older.result.handover.mode !== 'whole' || posted(older, 'handover') !== older.result.handover.text) fail(`#1132 ${label}: a hand-over matching the whole comment under a later delta was decided ${older.result.handover.mode}, url ${older.result.handover.url}`)
    }
    // A delta with no whole comment before it extends nothing: the hand-over is posted whole, saying why.
    const orphan = await execute(newRepo(), { date: DATE }, { issue: withEarlier(comment(98, D2, '2026-10-21T10:00:00Z')), ...RED })
    if (orphan.result.handover.mode !== 'whole' || posted(orphan, 'handover') !== orphan.result.handover.text || !/no whole comment/.test(orphan.result.handover.note)) fail(`#969: a delta with no whole comment was extended: mode ${orphan.result.handover.mode}`)
    // A read that came back changed is never diffed against: the whole hand-over is posted, and named.
    const bent = await execute(newRepo(), { date: DATE }, { issue: withEarlier(comment(97, W1, '2026-10-21T09:00:00Z')), ...RED, handoverMangle: true })
    if (bent.result.handover.mode !== 'whole' || posted(bent, 'handover') !== bent.result.handover.text) fail(`#969: a changed read of the earlier hand-over was diffed against: mode ${bent.result.handover.mode}`)
    if (!bent.result.refusals.some((x) => /earlier hand-over/.test(x) && /posted whole/.test(x))) fail(`#969: a failed read of the earlier hand-over is not named: ${JSON.stringify(bent.result.refusals)}`)
    if (!bent.result.handover.text.includes('the earlier hand-over was not read as the index shows it')) fail('#969: the hand-over does not name the failed read of the earlier hand-over')
    if (!bent.labels.includes('handover-read:1-retry2') || bent.labels.includes('handover-read:1-retry3')) fail(`#969: a changed read of the earlier hand-over was not re-read exactly twice: ${bent.labels.join(', ')}`)
    // A reader that drops one trailing newline is given it back, as Apply's are (#1084): no re-read, no refusal.
    const lostLine = await execute(newRepo(), { date: DATE }, { issue: withEarlier(comment(97, W1 + '\n', '2026-10-21T09:00:00Z')), ...RED, handoverMangle: 'newline' })
    if (lostLine.result.handover.mode === 'whole' || lostLine.result.refusals.some((x) => /earlier hand-over/.test(x)) || lostLine.labels.some((l) => /^handover-read:\d+-retry/.test(l))) fail(`#969: a reader that drops a trailing newline of the earlier hand-over was refused or re-read: mode ${lostLine.result.handover.mode}, ${lostLine.labels.join(', ')}`)
    // The refusal counts what the reader returned, at both read sites here too (#1097).
    const tailed = W1.replace(/\n*$/, '') + '\n\n'
    const tailedBytes = Buffer.byteLength(tailed)
    // The last read's fault is the one named (#1694): re-reads that return nothing name that, not the first read's count.
    for (const [why, served, count] of [
      ['a re-read', {}, `: ${tailedBytes - 2} bytes returned, ${tailedBytes - 1} with its trailing newlines set to the index's 2, ${tailedBytes} in the index, on the last of 3 reads`],
      ['a first read', { nothingFrom: ['handover-read:1-retry1', 'handover-read:1-retry2'] }, ': returned nothing, on the last of 3 reads'],
    ]) {
      const r = await execute(newRepo(), { date: DATE }, { issue: withEarlier(comment(97, tailed, '2026-10-21T09:00:00Z')), ...RED, handoverMangle: 'cut-newline', ...served })
      if (!r.result.refusals.some((x) => /earlier hand-over/.test(x) && x.includes(count))) fail(`#1097: ${why} of the earlier hand-over: the refusal does not read "${count}": ${JSON.stringify(r.result.refusals)}`)
    }
    // The re-read's own restore (#1096): a first read with another fault, and a re-read that drops a trailing newline.
    const relostLine = await execute(newRepo(), { date: DATE }, { issue: withEarlier(comment(97, W1 + '\n', '2026-10-21T09:00:00Z')), ...RED, handoverMangle: 'reread-newline' })
    if (!relostLine.labels.includes('handover-read:1-retry1')) fail(`#969: the first read's fault sent the earlier hand-over to no re-read: ${relostLine.labels.join(', ')}`)
    if (relostLine.result.handover.mode === 'whole' || relostLine.result.refusals.some((x) => /earlier hand-over/.test(x)) || relostLine.labels.includes('handover-read:1-retry2')) fail(`#969: a re-read that drops a trailing newline of the earlier hand-over was refused or re-read again: mode ${relostLine.result.handover.mode}, ${relostLine.labels.join(', ')}`)

    // 28b. The After pass, against an earlier "## After <date>": the same rules.
    const a1 = await afterRun({ after: { ci: 'red' } })
    const A1 = afterText(a1)
    if (A1 !== a1.result.handover.text || a1.result.handover.mode !== 'whole') fail(`#969 After: a night with no earlier After comment did not post the whole one: mode ${a1.result.handover.mode}`)
    const afterWith = (...cs) => issueWith([...AFTER_NIGHT.comments, ...cs])
    const a2 = await afterRun({ issue: afterWith(comment(97, A1, '2026-10-22T09:00:00Z')), after: { ci: 'pending' } })
    complete('After', a2.result.handover.text, A1, afterText(a2), at97)
    if (!/^### Cleanup \(unchanged\)$/m.test(afterText(a2)) || a2.result.handover.mode !== 'delta') fail(`#969 After: the unchanged Cleanup section is not one line:\n${afterText(a2)}`)
    // Identical, with the issue kept open: no After agent runs at all, and the pass says so.
    const a3 = await afterRun({ issue: afterWith(comment(97, A1, '2026-10-22T09:00:00Z')), after: { ci: 'red' } })
    if (a3.labels.includes('after-handover') || a3.result.handover.mode !== 'identical' || a3.result.handover.posted || a3.result.handover.url !== at97 || !/identical/.test(a3.result.handover.note || '')) fail(`#969 After: an identical After comment was posted, or not reported: ${a3.labels.join(', ')}; ${JSON.stringify({ ...a3.result.handover, text: undefined })}`)
    if (a3.result.refusals.some((x) => /returned nothing/.test(x))) fail(`#969 After: the skipped After agent is read as one that returned nothing: ${JSON.stringify(a3.result.refusals)}`)
    // Identical with a repeated title (#1132): the same, and the note does not say posted whole.
    const twiceAfter = { ci: 'red', removed: ['a path\n\n### Cleanup\n\n- again'] }
    const A5 = afterText(await afterRun({ after: twiceAfter }))
    if (A5.split('\n').filter((l) => l === '### Cleanup').length !== 2) fail(`#1132 After: the fixture's After comment does not repeat a title:\n${A5}`)
    const a5 = await afterRun({ issue: afterWith(comment(97, A5, '2026-10-22T09:00:00Z')), after: twiceAfter })
    if (a5.labels.includes('after-handover') || a5.result.handover.mode !== 'identical' || a5.result.handover.url !== at97 || /posted whole/.test(a5.result.handover.note) || !/identical/.test(a5.result.handover.note)) fail(`#1132 After: an identical After comment with a repeated title was decided ${a5.result.handover.mode}: ${a5.labels.join(', ')}; note ${a5.result.handover.note}`)
    // Identical, on a night that closes: the agent still closes the issue, and posts nothing.
    const s1 = await afterRun({ landed: [1] })
    const S1 = afterText(s1)
    const s2 = await afterRun({ landed: [1], issue: afterWith(comment(97, S1, '2026-10-22T09:00:00Z')) })
    if (!s2.labels.includes('after-handover') || jsonAfter(s2.prompt('after-handover'), 'POST') !== false || afterText(s2) !== '' || s2.result.handover.posted || s2.result.handover.mode !== 'identical' || s2.result.issueClosed !== true) fail(`#969 After: an identical comment on a night that closes: ${s2.labels.join(', ')}; POST ${jsonAfter(s2.prompt('after-handover'), 'POST')}; ${JSON.stringify({ ...s2.result.handover, text: undefined })}, closed ${s2.result.issueClosed}`)
    if (jsonAfter(s1.prompt('after-handover'), 'POST') !== true) fail('#969 After: a whole After comment is not sent with POST: true')
    // A failed read keeps the issue open, and the After comment names it: it is judged before the close.
    const a4 = await afterRun({ landed: [1], issue: afterWith(comment(97, S1, '2026-10-22T09:00:00Z')), handoverMangle: true })
    if (a4.result.close !== false || a4.result.issueClosed || jsonAfter(a4.prompt('after-handover'), 'CLOSE') === true) fail(`#969 After: a failed read of the earlier After comment still closed the issue: ${JSON.stringify({ close: a4.result.close, issueClosed: a4.result.issueClosed })}`)
    if (!afterText(a4).includes('the earlier hand-over was not read as the index shows it') || /refused nothing/.test(afterText(a4))) fail(`#969 After: the After comment does not name the failed read:\n${afterText(a4)}`)
    // The Morning comment of the same night is not an earlier After comment.
    if (!AFTER_NIGHT.comments.some((c) => c.body.startsWith(`## Morning ${DATE}`)) || a1.labels.some((l) => l.startsWith('handover-read'))) fail(`#969 After: the night's Morning comment was read as an earlier After comment: ${a1.labels.join(', ')}`)
    // The cleanup reads its rows through a Morning delta to the whole comment it extends.
    // Every delta is taken against the whole comment, so an older delta's copy of a section is stale.
    if (!a1.prompt('after').includes('read only the latest delta: a section it gives whole from it, a section it names unchanged from that comment, and none it names removed')) fail('#969: the cleanup is not told to read only the latest delta')
    if (!/"## Morning <date> \(delta\)"/.test(a1.prompt('after'))) fail('#969: the cleanup is not told how a "## Morning <date> (delta)" comment extends the rows\' source')
  }

  // 15b. The report's tickets (#971): Verify reads the Overnight body with tools/retro_record.py report, and the
  //      hand-over lists the claimed branches and the morning steps it gives, from a body that opens with the
  //      `## Tickets` table and from one of the earlier shape (its Claimed branches to merge and Morning steps
  //      sections, cut down from Overnight 2026-11-03's, #736). The two name different branches and steps, so a
  //      hand-over that kept one shape's values, or a constant, fails one of them.
  checks++
  {
    const TABLE_BODY = `${BODY}\n## Tickets\n\n| Ticket | Title | Lane | Outcome | Branch | Head | Morning step |\n| --- | --- | --- | --- | --- | --- | --- |\n| #300 | First ticket | integrator | integrated | task/issue-300-first | 1111111 | none |\n| #301 | Second ticket | integrator | integrated (partial) | task/issue-301-second | 2222222 | tick box 3 after the landing |\n| #810 | Worked elsewhere | ws2-hosting | claimed | task/issue-810-table-claim | 8108108 | lands after this pull request; none conflict |\n\n## Exceptions\n\nnone\n`
    const EARLIER_BODY = `${BODY}\n## Integrated\n\n| Task | Issue | Merge | What landed |\n| --- | --- | --- | --- |\n| issue-300 | #300 | 1111111 | the first ticket |\n\n## Claimed branches to merge\n\n- #531 (\`task/issue-531-earlier-claim\` b9419dc): none conflict.\n\n## Morning steps\n\n1. Answer the questions with one Confirm comment on this issue.\n2. Close #305 once the landing is merged.\n`
    for (const [shape, body, claimed, steps, absent] of [
      ['table', TABLE_BODY, ['#810 task/issue-810-table-claim at 8108108: lands after this pull request; none conflict'], ['#301: tick box 3 after the landing', '#810: lands after this pull request; none conflict'], 'task/issue-531-earlier-claim'],
      ['earlier', EARLIER_BODY, ['#531 (\'task/issue-531-earlier-claim\' b9419dc): none conflict.'], ['Answer the questions with one Confirm comment on this issue.', 'Close #305 once the landing is merged.'], 'task/issue-810-table-claim'],
    ]) {
      const r = await execute(newRepo(), { date: DATE }, { issue: issueWith([...QUESTIONS, CONFIRM], body) })
      const t = r.result.handover.text
      const under = (title) => (new RegExp(`### ${title}\\n\\n([\\s\\S]*?)(?:\\n\\n###|$)`).exec(t) || [])[1] || ''
      const gotClaimed = under('Claimed branches needing their own pull requests')
      const gotSteps = under('Morning steps the report gives')
      for (const c of claimed) if (!gotClaimed.includes(`- ${c}`)) fail(`#971: the ${shape}-shape report's claimed branch ${JSON.stringify(c)} is not in the hand-over:\n${gotClaimed}`)
      for (const s of steps) if (!gotSteps.includes(`- ${s}`)) fail(`#971: the ${shape}-shape report's morning step ${JSON.stringify(s)} is not in the hand-over:\n${gotSteps}`)
      if (t.includes(absent)) fail(`#971: the ${shape}-shape hand-over names ${absent}, which only the other shape's report gives`)
      const vp = r.prompt('verify')
      if (!vp.includes(`python3 -I ${r.result.runLog.split('/.scratch/')[0]}/tools/retro_record.py report `) || !vp.includes(`--title "Overnight ${DATE}"`)) fail('#971: the Verify prompt does not read the report\'s tickets with tools/retro_record.py report --title')
      if (!vp.includes('claimed is its tickets.claimed and steps its tickets.steps')) fail('#971: the Verify prompt does not take claimed and steps from the reader')
      // A row the reader could not read is in neither list, so the prompt makes it a finding (CODING_STANDARDS.md, "A check fails closed").
      if (!vp.includes('Each line of its tickets.unread is a table row the reader could not read') || !vp.includes('add it to findings as "report row not read: <the line>"')) fail('#971: the Verify prompt drops the rows the reader could not read instead of naming them in findings')
      // The house rules let an agent write only the OUTPUT FILE and PHASE FILE lines' paths, so the saved body is one.
      const saved = (/> (\S+\/report-body\.md)`/.exec(vp) || [])[1]
      if (!saved || !new RegExp(`^OUTPUT FILE: ${saved.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm').test(vp)) fail(`#971: the Verify prompt saves the report body to ${saved || 'no file'}, which no OUTPUT FILE line names, so its house rules forbid the write`)
    }
  }

  // 29. The follow-ups pass (#1082). followups: true runs the Follow-ups phase as its own launch and posts
  //     "## Follow-ups <date>" on the night's Overnight issue, open or closed, without reopening it (Q1,
  //     Q9, Q16); a date with no Overnight issue is refused by its first agent, and no other runs. Its
  //     window reads a checkpoint recorded by an earlier "## Morning" comment and by a "## Follow-ups"
  //     one (Q7). A second follow-ups comment on a night posts as a delta when the checkpoint advanced,
  //     and nothing when the checkpoint was kept and only the discovery clock differs (Q10). The after
  //     pass's Apply index reads a "## Follow-ups <date>" comment as neither questions nor a Confirm (Q16).
  checks++
  {
    const PRL = (n) => `https://github.com/adammedford/spa-platform/pull/${n}`
    const recFU = (pr, id, at, finding) => ({ body: `## Review\n\n## Follow-ups\n\n| Finding | Axis | Where | First carried by |\n| --- | --- | --- | --- |\n| ${finding} | Spec | .claude/workflows/morning.js | this record |\n\nReviewed ${sha('e')} against ${sha('f')}: merge`, author_association: 'OWNER', html_url: `${PRL(pr)}#issuecomment-${id}`, created_at: at })
    const F801 = 'The follow-ups pass names its window'
    const FU801 = { prs: [{ number: 801, state: 'OPEN', mergedAt: '', comments: [recFU(801, 1, '2026-10-30T01:00:00Z', F801)], reviews: [] }], filed: [] }
    const OTHER = /^(replay|verify|classify|after|handover)$|^apply:|^comments-batch:/
    // Open or closed, by date or by issue number: it posts, and nothing it is asked to run reopens or edits the issue.
    for (const [label, a, state] of [['open, by date', FU_ARGS, 'OPEN'], ['closed, by date', FU_ARGS, 'CLOSED'], ['closed, by issue', { issue: ISSUE, followups: true }, 'CLOSED']]) {
      const r = await execute(newRepo(), a, { listing: [{ number: ISSUE, title: `Overnight ${DATE}`, state }], followUps: FU801 })
      const L = r.labels
      // A refused pass returns no comment or refusals to read below, so it is a failure here and not a
      // crash that would end the companion as "cannot run" (exit 2) rather than on its verdict.
      if (r.result.halted || r.result.mode !== 'followups' || r.result.issue !== ISSUE || r.result.date !== DATE) { fail(`#1082 Q9, ${label}: ${JSON.stringify(r.result.halted || { mode: r.result.mode, issue: r.result.issue, date: r.result.date })}`); continue }
      if (L[0] !== 'followups-window' || L[L.length - 1] !== 'followups-post' || L.some((l) => OTHER.test(l))) fail(`#1082, ${label}: the follow-ups pass dispatched ${L.join(', ')}`)
      const text = (/BEGIN COMMENT\n([\s\S]*)\nEND COMMENT/.exec(r.prompt('followups-post')) || [])[1] || ''
      if (!text.startsWith(`## Follow-ups ${DATE}\n`) || text !== r.result.comment.text || !r.result.comment.posted) fail(`#1082 Q16, ${label}: the follow-ups comment is not posted as "## Follow-ups ${DATE}":\n${text}`)
      if (!text.includes(F801) || !/^### Follow-ups filed$/m.test(text) || !/^### Open Apply tickets/m.test(text)) fail(`#1082 Q2, ${label}: the follow-ups comment does not hold what was filed and the open Apply tickets:\n${text}`)
      const lines = text.split('\n').filter((l) => l.startsWith('Follow-ups window: '))
      if (lines.length !== 1 || text.trimEnd().split('\n').pop() !== lines[0]) fail(`#1082, ${label}: the window line is not the follow-ups comment's last line:\n${text}`)
      const spans = r.calls.flatMap((c) => [...c.prompt.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]))
      if (spans.some((x) => /gh issue (reopen|edit|close)\b/.test(x))) fail(`#1082 Q9, ${label}: a follow-ups prompt asks to reopen, edit or close an issue: ${spans.filter((x) => /gh issue (reopen|edit|close)\b/.test(x)).join(' | ')}`)
      if (!new RegExp(`gh issue comment ${ISSUE} --body-file`).test(r.prompt('followups-post')) || !/never reopen it/.test(r.prompt('followups-post'))) fail(`#1082 Q9, ${label}: the poster is not told to comment on #${ISSUE} and never reopen it`)
      if (state === 'CLOSED' && /CLOSED_STOP|is closed/.test(r.result.refusals.join(' '))) fail(`#1082 Q9, ${label}: a closed Overnight issue was refused: ${JSON.stringify(r.result.refusals)}`)
    }
    // A date with no Overnight issue, or two, is refused by the first agent, and no other runs.
    for (const [label, listing] of [['none', []], ['another title', [{ number: 78, title: 'morning: land an overnight run', state: 'OPEN' }]], ['two', [{ number: ISSUE, title: `Overnight ${DATE}`, state: 'OPEN' }, { number: 227, title: `Overnight ${DATE}`, state: 'CLOSED' }]]]) {
      const r = await execute(newRepo(), FU_ARGS, { listing, followUps: FU801 })
      if (!r.result.halted || !/Overnight 2026-10-21/.test(r.result.halted) || r.labels.join() !== 'followups-window') fail(`#1082 Q9, ${label}: dispatched ${r.labels.join(', ')}, returned ${JSON.stringify(r.result.halted)}`)
      else if (label === 'none' && !/found 0 issues, open or closed, titled "Overnight 2026-10-21"/.test(r.result.halted)) fail(`#1661, ${label}: an empty listing was not refused by the lookup: ${JSON.stringify(r.result.halted)}`)
    }
    const byNumber = await execute(newRepo(), { issue: 98, followups: true }, { listing: [{ number: 98, title: 'Not a run', state: 'OPEN' }] })
    if (!byNumber.result.halted || byNumber.labels.join() !== 'followups-window') fail(`#1082 Q9: an issue number that is no Overnight issue: dispatched ${byNumber.labels.join(', ')}`)
    // That the window step stops on its lookup before the clock and the listings, and that a "## Morning"
    // and a "## Follow-ups" comment each record a checkpoint (Q7), are the reader's rules now, held by
    // tools/follow_ups_reader_tests.py (#1714). The pass judges the listing its record carries.

    const since = windowSince

    // Q10 on one checkout, each pass with a later clock: the first posts whole; a second whose coverage
    // completed advances the checkpoint and posts a delta of the first; a third whose coverage is
    // incomplete keeps it and posts a delta; a fourth that differs from it only in the clock posts nothing.
    const env = newRepo()
    const STALL = { ...FU801, prErrors: { 801: 'HTTP 502' } }
    const r1 = await execute(env, FU_ARGS, { followUps: FU801 })
    const r2 = await execute(env, FU_ARGS, { followUps: FU801 })
    const r3 = await execute(env, FU_ARGS, { followUps: STALL })
    const r4 = await execute(env, FU_ARGS, { followUps: STALL })
    const head = (r) => r.result.comment.posts.split('\n')[0]
    if (r1.result.comment.mode !== 'whole' || head(r1) !== `## Follow-ups ${DATE}` || !r1.labels.includes('followups-post')) fail(`#1082 Q10: the night's first follow-ups comment was not posted whole: ${r1.result.comment.mode}, ${head(r1)}`)
    if (!r1.result.followUps.window.advanced || !r2.result.followUps.window.advanced) fail('#1082 Q10: the complete passes did not advance the checkpoint, so the delta below proves nothing')
    if (since(r2) !== r1.result.followUps.window.startedAt) fail(`#1082 Q7: the second pass did not read the checkpoint the first pass's follow-ups comment recorded: ${since(r2)}`)
    if (r2.result.comment.mode !== 'delta' || head(r2) !== `## Follow-ups ${DATE} (delta)` || !r2.labels.includes('followups-post') || !r2.result.comment.posts.includes(r1.result.comment.url)) fail(`#1082 Q10: a pass that advanced the checkpoint did not post a delta of the first: ${r2.result.comment.mode}\n${r2.result.comment.posts}`)
    if (r3.result.followUps.window.advanced || r3.result.comment.mode !== 'delta' || !r3.labels.includes('followups-post')) fail(`#1082 Q10: a pass that kept the checkpoint with a changed comment did not post a delta: advanced ${r3.result.followUps.window.advanced}, ${r3.result.comment.mode}`)
    if (r4.result.followUps.window.startedAt === r3.result.followUps.window.startedAt) fail('#1082 Q10: the fourth pass read the same clock as the third, so the mask is not what kept it from posting')
    if (r4.result.comment.mode !== 'identical' || r4.labels.includes('followups-post') || !/only in the discovery clock/.test(r4.result.comment.note)) fail(`#1082 Q10: a kept pass that differs only in the clock posted: ${r4.result.comment.mode}, ${r4.labels.join(', ')}`)
    if (!r4.labels.includes('handover-read:1')) fail(`#1082 Q10: the fourth pass read no earlier follow-ups comment: ${r4.labels.join(', ')}`)

    // Q16: the follow-ups comment is neither a questions comment nor a Confirm to Apply's index, though it
    // quotes lines in their shape: the index fetches no body of it, and the answers read are the night's.
    const FU_COMMENT = comment(70, `## Follow-ups ${DATE}\n\nConfirm Q1 to Q4.\n\n**Q5.** A decoy question?\nRecommended: Yes.\n${PRE}\nQ2: yes, from the follow-ups comment\n`, '2026-10-21T09:00:00Z')
    const plain = await execute(newRepo(), AFTER_ARGS)
    const quoted = await execute(newRepo(), AFTER_ARGS, { issue: issueWith([...QUESTIONS, CONFIRM, FU_COMMENT]) })
    const fetched = (r) => r.labels.filter((l) => l.startsWith('comments-batch:')).map((l) => (/\.comments\[([\d,]+)\]/.exec(r.prompt(l)) || ['', ''])[1]).join('|')
    if (fetched(quoted) !== fetched(plain)) fail(`#1082 Q16: the Apply index fetched the follow-ups comment: ${fetched(quoted)}, against ${fetched(plain)} without it`)
    if (JSON.stringify(quoted.result.apply.answers) !== JSON.stringify(plain.result.apply.answers) || quoted.result.refusals.length) fail(`#1082 Q16: a follow-ups comment changed what Apply read: ${JSON.stringify(quoted.result.apply.answers)}; refusals ${JSON.stringify(quoted.result.refusals)}`)
    const src = fs.readFileSync(scriptPath, 'utf8')
    const qsec = (/^\/\/ -+ the questions, read here\n([\s\S]*?)\n\/\/ -+ /m.exec(src) || [])[1]
    const adam = (/^const ADAM = .*$/m.exec(src) || [])[0]
    if (!qsec || !adam) fail('#1082 Q16: morning.js has no "the questions, read here" section to call')
    else {
      const { readQuestions, readConfirmations } = new Function(`${adam}\n${qsec}\nreturn { readQuestions, readConfirmations }`)()
      const fq = readQuestions([FU_COMMENT])
      const fc = readConfirmations([FU_COMMENT])
      if (fq.questions.length || fq.refusals.length || fc.confirms.length) fail(`#1082 Q16: the readers read the follow-ups comment as ${fq.questions.length} question(s), ${fq.refusals.length} refusal(s) and ${fc.confirms.length} Confirm(s)`)
    }
  }

  // 15a. A CI job no hosted runner acquired is not a verdict on the head (#1626): #1623's "Scripts
  //      under bash 3.2" job sat on macos-latest with no steps, its check run annotated "The job was
  //      not acquired by Runner of type hosted even after multiple attempts", and the morning handed
  //      the pull request over red. Step 7 reads each non-passing job's annotations, re-runs the failed
  //      jobs once only when every one is unacquired, and reports what the second wait shows; step 0
  //      reads CI and re-runs nothing. The script names the re-run jobs, and a job still unacquired
  //      after the re-run is never passing, whatever ci the agent returns.
  checks++
  {
    const env = newRepo()
    const vp = (await execute(env, { date: DATE }, {})).prompt('verify')
    const s7 = (/^7\. CI on the exact head[^\n]*$/m.exec(vp) || [])[0] || ''
    const s0 = (/^0\. The landing[\s\S]*?(?=^1\. )/m.exec(vp) || [])[0] || ''
    if (!s7 || !s0) fail('#1626: the Verify prompt has no step 0 or no step 7 to read')
    for (const [c, said] of [
      // The unacquired job, told by its annotation, and the re-run only when every non-passing job is one.
      ['an unacquired job', `\`cd ${env.repo} && gh api repos/{owner}/{repo}/check-runs/<job id>/annotations\``],
      ['an unacquired job', 'is unacquired when its check run\'s annotations include "was not acquired by Runner"'],
      ['an unacquired job', 'Only when at least one job did not pass and every job that did not pass is unacquired, re-run the failed jobs once'],
      ['an unacquired job', `\`cd ${env.repo} && gh run rerun <run id> --failed\` once for each run id among them`],
      ['an unacquired job', 'read the annotations again from the second read\'s links'],
      // A failure with steps, or a cancel without the annotation: red as before, no re-run.
      ['a failing job', 'A job that failed with steps, or was cancelled without that annotation, is failing: ci is red as before, and nothing is re-run'],
      // The report: each re-run job named, and one still unacquired never passing.
      ['the report', 'rerunJobs names each job you re-ran, [] when you re-ran none'],
      ['the report', 'unacquiredJobs names each job still unacquired after the re-run as "<name>: <its link>"'],
      ['the report', 'such a job is never passing: ci is red while unacquiredJobs is not empty'],
    ]) if (!s7.includes(said)) fail(`#1626, ${c}: step 7 does not say ${JSON.stringify(said)}:\n${s7}`)
    if (!s0.includes('re-run nothing') || /gh run rerun/.test(s0)) fail(`#1626: step 0 does not keep its CI read to a read:\n${s0}`)

    const JOB = 'Scripts under bash 3.2'
    const LINK = 'https://github.com/adammedford/spa-platform/actions/runs/46687013147/job/2'
    // Re-run, then green: the run clears, and the hand-over names the job it re-ran.
    const cleared = await execute(newRepo(), { date: DATE }, { verify: { ci: 'green', rerunJobs: [JOB] } })
    if (!cleared.result.ok) fail(`#1626: a head green after a re-run did not clear: ${JSON.stringify(cleared.result.stop)}`)
    if (!new RegExp(`^- CI on c{40}: green \\(\\S+\\); re-ran once, after no hosted runner acquired it: ${JOB}$`, 'm').test(cleared.result.handover.text)) fail(`#1626: the hand-over does not name the re-run job:\n${cleared.result.handover.text}`)
    // Still unacquired after the re-run: a stop naming the job and its link, never green, even when the agent says green.
    for (const ci of ['red', 'green']) {
      const held = await execute(newRepo(), { date: DATE }, { verify: { ci, rerunJobs: [JOB], unacquiredJobs: [`${JOB}: ${LINK}`] } })
      if (held.result.ok || held.result.stopKind !== 'ci') fail(`#1626: a job still unacquired after the re-run, reported with ci ${ci}, cleared: ${JSON.stringify(held.result.stop)}`)
      if (!held.result.stop.includes(`still not acquired by a hosted runner after a re-run: ${JOB}: ${LINK}`)) fail(`#1626: the stop does not name the unacquired job and its link: ${held.result.stop}`)
      if (!held.result.handover.text.includes(`; still unacquired after the re-run: ${JOB}: ${LINK}`)) fail(`#1626: the hand-over's Landing does not name the unacquired job:\n${held.result.handover.text}`)
    }
    // Red with steps: reported red as before, and the hand-over says nothing of a re-run.
    const red = await execute(newRepo(), { date: DATE }, { verify: { ci: 'red', failingJobs: [JOB] } })
    if (red.result.stop !== `CI is red on ${HEAD}: ${JOB} (https://github.com/adammedford/spa-platform/actions/runs/1)` || /re-ran|unacquired/.test(red.result.handover.text)) fail(`#1626: a red head without an unacquired job is not reported as before: ${red.result.stop}`)
  }

  // 16. Every agent call passes a schema and every stub's return satisfies it.
  checks++
  for (const c of allPrompts) if (!c.schema || c.schema.type !== 'object') fail(`${c.label}: called without a schema`)
  if (driftAll.length) fail(`returns not matching the script's schemas: ${driftAll.slice(0, 5).join(' | ')}`)
  // The edit rule (#109, Q164 of #286): every prompt that carries the house rules carries the amended
  // line verbatim, Edit and Write both, and no prompt still carries the Edit-only line it replaced.
  checks++
  {
    const EDIT_RULE = '- To change an existing file with Edit or Write, open it with the Read tool first in this session, not with `cat`, `head` or `sed -n`: for a file you will change, this rule overrides the auto-mode advice to read with Bash. Open it with Read again after anything else wrote it (a script, the check, a merge, `git`). Otherwise make the change with a short script written to a file under your scratchpad and run by its path. Edit and Write refuse a file not read since its last write: 16 calls went to that refusal on 2026-10-18 and 16 over the four launches from 2026-10-19 to 2026-10-21 (#109).'
    const housed = allPrompts.filter((c) => /(House|Read-only) rules \(/.test(c.prompt))
    if (!housed.length) fail('no prompt carries the house rules, so the edit-rule search read nothing')
    for (const c of housed) if (!c.prompt.includes(EDIT_RULE)) fail(`the ${c.label} prompt's house rules lack the edit rule of #109`)
    for (const c of allPrompts) if (/Change a file with Edit only after/.test(c.prompt)) fail(`the ${c.label} prompt still carries the Edit-only line #109 replaced`)
  }
} catch (e) {
  console.error(`morning tests: the script did not run: ${e && e.stack ? e.stack : e}`)
  process.exit(2)
}

if (failures.length) {
  console.log(`morning tests: FAILED, ${failures.length} failure(s) in ${checks} checks, on ${path.basename(scriptPath)}:`)
  failures.forEach((f) => console.log(`  - ${f}`))
  process.exit(1)
}
console.log(`morning tests: pass: ${checks} checks, on ${path.basename(scriptPath)}`)
