// Mock harness for autobuilder-loop/autobuilder-unit.js: runs the workflow body with a fake agent() and asserts
// per-scenario expectations. The repository-identity step runs the script's REAL ID_SH block against scratch git
// repositories (lib.mjs realIdentity), and every scenario also asserts that no configured remote URL reaches any prompt
// or the result (Astra r12 finding 2).
// Library: import { scenarios, runScenario, runAll } from './harness.mjs'
// CLI:     node harness.mjs [script] [scenario] [v]
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { loadScript, shellBlock, realIdentity, SHA, DEFAULT_SCRIPT, fake } from './lib.mjs'
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
// security review r20: repo paths are never scrubbed; token- / userinfo-shaped ones are sensitive and shown only by id
// (the first 12 hex of the git blob id of the path text, computed here independently with node:crypto)
const gitId = f => crypto.createHash('sha1').update(`blob ${Buffer.byteLength(f)}\0${f}`).digest('hex').slice(0, 12)
const TOK = fake.sk('pathTokenAbcdefghijklmnop0123') // built at runtime: no credential-shaped literal in the source
const TOK_PATH = `config/${TOK}.ts`
const UI_PASS = 'Pw0rdValue77'
const UI_PATH = 'deploy/ops' + ':' + UI_PASS + '@' + 'db.example/seed.ts'
// a token path long enough that `blob <len>\0<path>` crosses the SHA-1 55/56-byte padding edge (pins the pure-JS SHA-1)
const TOK_LONG = fake.sk('longPathToken' + 'Q'.repeat(40))
const TOK_LONG_PATH = `config/secrets/${TOK_LONG}/settings.ts`
// GENERIC (round 22): any secret-shaped path an agent returns in a path list is recorded, and no prompt, log or result
// of the scenario may contain it (nor its token part). Shapes mirror the script's scrubber (token / userinfo forms).
// (assembled from pieces like `fake`, so no source line holds a token-shaped literal for the pre-push scanner)
const SECRET_PATH_RE = new RegExp('(?:^|[^A-Za-z0-9])((?:' + 's' + 'k-[A-Za-z0-9_-]{20,})|(?:' + 'g' + 'h[pousr]_[A-Za-z0-9]{30,})|(?:' + 'github' + '_pat_[A-Za-z0-9_]{30,})|(?:[^\\s:/@]+:[^\\s@/]*@[A-Za-z0-9.-]+))')
const PATH_KEYS = ['files', 'files_since_base', 'files_since_prev', 'files_since', 'tree_delta', 'suite_failing']
// The credential COMPONENTS of a secret-shaped path (round 23), each a leak marker: the full path, its scrubbed form
// (config/<token>.ts still names the path's structure: the script must show <path:ID>), every token value, the userinfo
// user and password, all verbatim; plus case-folded markers (the lowercased token core = 16 chars after its marker,
// the lowercased user / password). Components shorter than MIN_COMPONENT are skipped (no false positives on words).
const MIN_COMPONENT = 6
const TOKEN_RES = [['s' + 'k-', '[A-Za-z0-9_-]{20,}'], ['g' + 'hp_', '[A-Za-z0-9]{30,}'], ['g' + 'ho_', '[A-Za-z0-9]{30,}'], ['g' + 'hu_', '[A-Za-z0-9]{30,}'], ['g' + 'hs_', '[A-Za-z0-9]{30,}'], ['g' + 'hr_', '[A-Za-z0-9]{30,}'], ['github' + '_pat_', '[A-Za-z0-9_]{30,}']]
function secretMarkers(f, scrub) {
  const exact = new Set([f]), folded = new Set()
  const sf = scrub(f)
  if (sf !== f && sf.length >= 8 && !/^<(url|token)>$/.test(sf)) exact.add(sf)
  for (const [mk, body] of TOKEN_RES) for (const m of f.matchAll(new RegExp(mk + body, 'g'))) { exact.add(m[0]); folded.add(m[0].slice(mk.length, mk.length + 16).toLowerCase()) }
  for (const m of f.matchAll(/([^\s:/@]+):([^\s@/]*)@/g)) for (const c of [m[1], m[2]]) if (c.length >= MIN_COMPONENT) { exact.add(c); folded.add(c.toLowerCase()) }
  return { exact: [...exact], folded: [...folded].filter(c => c.length >= MIN_COMPONENT) }
}
// the script's own scrubber, so the scrubbed form is exactly what scrubText would produce
const scrubberFrom = src => { const a = src.indexOf('const SECRET_RES = ['), b = src.indexOf('\nconst scrubText', a); return new Function(src.slice(a, b) + '\nreturn x => SECRET_RES.reduce((t, [re, to]) => t.replace(re, to), String(x))')() }
const LITE1 = { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }
// Next.js App Router names (round 21): brackets, parentheses and spaces are valid repo paths
const NEXT = ['src/app/[locale]/(marketing)/page.tsx', 'src/app/[...slug]/page.tsx', 'src/app/[[...catchall]]/route.ts', 'src/components/Hero Banner.tsx']
const shq1 = x => `'${x}'`
const withheld = (p, ids) => p.includes(`Review ONLY the changes to these paths: [] plus ${ids.length} credential-shaped path(s) withheld from this prompt, by id: ${JSON.stringify(ids)}.`) && /git -C '\/lane' hash-object --stdin \| cut -c1-12/.test(p)
const ID = spec => ({ __id: spec }) // an identity spec: run the real ID_SH against scratch repos configured from it
const DEFAULT_ID = { repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app', push_urls: [] }
const rangeEnd = p => { const m = String(p).match(/RANGE=([0-9a-f]{40})\.\.([0-9a-f]{40})/); return m ? m[2] : '' }

const SETL = o => ({ line: `SETUP recorded_pr=${o.recorded_pr} recorded_branch=${o.recorded_branch || 'none'} state=${o.state} cross=${o.cross_repo} head_repo=${o.head_repo} head_ref=${o.head_ref} head=${o.head} remote_head=${o.remote_head} reason=${o.reason || 'ok'}` })
const PSET = { repo_slug: 'acme/app', lane_slug: 'acme/app', recorded_pr: 12, recorded_branch: 'feat/u1', state: 'OPEN', head_ref: 'feat/u1', cross_repo: false, head_repo: 'acme/app', head: SHA('1'), remote_head: SHA('1') }
const SEATC_OK = { member: 'seat_c', status: 'PRESENT', verdict: 'PASS', p1: [], final_line: 'REVIEW_COMPLETE: findings=0', actual_model: 'claude-fable-5-1' }
const SEATX_OK = { member: 'seat_x', status: 'PRESENT', verdict: 'PASS', class: 'ok', report: '/r.md', verdict_line: 'VERDICT=PRESENT_CLEAN reason=no_p1 p1_count=0 runtime_model=gpt-6-astra' }
const CONS_CLEAN = { verdict: 'CLEAN', members_present: { seat_c: 'PRESENT', seat_x: 'PRESENT' }, p1: [], fixes: [], deferred_p2: [{ finding: 'minor naming', owner: 'T-A' }], members: 'all' }
const INTEGRATION_P1 = { verdict: 'FAIL', members_present: {}, p1: ['broken merge'], fixes: [{ owner: 'integration', item: 'broken merge', severity: 'P1', checks: [{ name: 'unit', command: 'bun test a' }] }], deferred_p2: [], members: 'x', new_p1: true }
const CONS_P1 = { verdict: 'FAIL', members_present: { seat_c: 'PRESENT', seat_x: 'PRESENT' }, p1: ['bug'], fixes: [{ owner: 'T-A', item: 'fix bug', severity: 'P1', checks: [{ name: 'unit', command: 'bun test a' }] }], deferred_p2: [], members: 'x', new_p1: true }

// the model an implementation dispatch really ran on: a CLI lane's own model (its wrapper is Sonnet), else the L1 model
const ranModel = (L, opts) => (L.match(/\(l[23] ([^)]+)\)/) || [])[1] || opts.model
const DONE_AS = actual_model => ({ status: 'DONE', head: SHA('b'), test_result: 'pass', actual_model, checks: [{ name: 'typecheck', command: 'bun run typecheck', exit_code: 0 }, { name: 'unit', command: 'bun test a', exit_code: 0 }] })
const T3 = extra => ({ waves: [[Object.assign({ id: 'T-C', impl: 'claude', tier: 'T3' }, extra)]] })
const T2X = { waves: [[{ id: 'T-B', impl: 'codex', tier: 'T2' }]] }
const REFUSED = (k) => (r, c) => r.status === 'STOPPED' && new RegExp(`${k} must be one of fable, `).test(r.stopped) && c.length === 0
const SEATC_RAN = ran => L => (/seat C/.test(L) && !/shadow/.test(L) ? Object.assign({}, SEATC_OK, { actual_model: ran }) : undefined)
const L1_ONLY = ran => L => (/^build T-C \(l[23]/.test(L) ? { status: 'LANE_UNAVAILABLE', head: '', test_result: '', failure_class: 'quota' } : /^build T-C \(L1/.test(L) ? DONE_AS(ran) : undefined)
const WRONG_MODEL = id => (r, c) => r.status === 'STOPPED' && new RegExp(`wave 1 not DONE: ${id}`).test(r.stopped) && r.incidents.some(i => i.class === 'model_below_tier') && !has(c, /^merge wave|^r1 /)

// ---- receipts. The mock reads the SPEC line of a prompt and returns the honest receipt of it; a scenario changes the
// exit code of an entry (sc.exit) or damages the receipt (sc.damage), one thing at a time.
const specOf = p => JSON.parse((String(p).match(/\nSPEC (\[.*\])\n/) || [])[1] || 'null')
const cwdOf = p => (p.match(/PROOF RUN: the last thing you do in (\S+), on/) || [])[1]
const arrOf = v => (Array.isArray(v) ? v : [])
const pairs = (...xs) => xs.map(x => (Array.isArray(x) ? { name: x[0], error: x[1] } : { name: x, error: '0123456789abcdef Error: boom' }))
const receiptOf = (L, p, head, sc, extra = []) => {
  const spec = specOf(p)
  if (!spec) return undefined
  const entries = spec.concat(extra).map(e => ({ ...e, exit_code: (sc.exit && sc.exit(e.id, L)) || 0, seconds: 1, log: '/x.log' })).map(e => (e.exit_code ? { ...e, ...factsOf(e.id, sc, L) } : e))
  const r = { cwd: cwdOf(p), head_before: head, head_after: head, clean_before: true, clean_after: true, entries }
  return (sc.damage && sc.damage(L, r)) || r
}
// what gstack-check-run reads from the log of a failed entry: one failing test in the file the entry runs, unless sc.facts
// says otherwise; for the full suite it is the list the scenario names (suite.suite_failing; the script reads only the receipt)
function factsOf(id, sc, L) {
  const f = (id.match(/^(?:alone|at base|control): (.*)$/) || [])[1], suite = arrOf((/^full suite /.test(L) ? sc.late : sc.suite || {})?.suite_failing)
  const facts = f ? { failing_files: [f], failing_files_count: 1, failing_files_complete: true, failures: pairs('s > old') } : { failing_files: suite, failing_files_count: suite.length, failing_files_complete: id === 'full suite' }
  return { ...facts, ...(sc.facts && sc.facts(id, L)) }
}
const promptOf = (c, re) => (c.find(x => re.test(x.label)) || { prompt: '' }).prompt
const entryOf = (c, re, id) => (specOf(promptOf(c, re)) || []).find(e => (id instanceof RegExp ? id.test(e.id) : e.id === id)) || {}
const on = (re, f) => (L, r) => { if (re.test(L)) f(r) } // damage only the receipts of these labels
const RED = o => ({ ...o, expect: (r, c) => r.status === 'STOPPED' && /^integration RED: /.test(r.stopped) && (o.why || /./).test(r.stopped) && !has(c, /^r1 /) })
const REDFILE = ['test/a.test.ts']
const codes = m => id => m[id] || 0
// the full suite failed in test/a.test.ts, which passes alone, with `evidence` about what it covers
const FLAKY = (evidence, o = {}) => ({ suite: { suite_failing: REDFILE }, exit: codes({ 'full suite': 1 }), evidence, ...o })
const APART = [{ file: 'test/a.test.ts', covers_changed: false, evidence: 'imports only src/z.ts, unchanged' }]
// ... or fails alone too, and at the base it ends with these exit codes
const OLDCODES = { 'full suite': 1, 'alone: test/a.test.ts': 1, 'at base: test/a.test.ts': 1 }
const OLD = (atBase, inBase, o = {}) => ({ suite: { suite_failing: REDFILE, suite_control: 'test/ok.test.ts' }, exit: codes({ 'full suite': 1, 'alone: test/a.test.ts': 1, 'at base: test/a.test.ts': atBase, 'in base: test/a.test.ts': inBase }), ...o })
const BOTH = (here, there) => id => (/^alone/.test(id) ? { failures: here } : /^at base/.test(id) ? { failures: there } : {})
const SAMEWAY = /not shown to fail in the same way there: test\/a\.test\.ts/
const PASSES = o => ({ ...o, expect: r => r.status === 'READY_TO_PUBLISH' })
const late = c => c.filter(x => /^full suite /.test(x.label))
const LATE_GATE = o => ({ args: LITE1, wt: [], prod: 100, files: ['src/x.ts'], ...o, override(L) { if (/r1 consolidate/.test(L)) return CONS_P1 } })
const PROJECT = { checks: [{ name: 'typecheck', command: 'bun run typecheck' }, { name: 'lint', command: 'bun run lint' }], full_suite_command: 'bun run test', test_file_command: 'bun test @FILE@' }
// full-suite demands: by scope under an unusual command, by command although declared targeted, by command with no scope
const T_A = (...named_checks) => ({ status: 'READY', disjoint: true, baseline: 'GREEN', project: PROJECT, tasks: [{ id: 'T-A', named_checks: [{ name: 'typecheck', command: 'bun run typecheck' }, { name: 'unit', command: 'bun test a' }, ...named_checks], mutation_targets: [] }, { id: 'T-B', named_checks: [], mutation_targets: [] }] })
const WIDE = [{ name: 'whole-by-scope', command: 'bin/everything', scope: 'full_suite' }, { name: 'whole-by-command', command: 'bun run test', scope: 'targeted' }, { name: 'whole-no-scope', command: 'npx vitest run' }]
const REFRESHED = (...checks) => L => (L.startsWith('refresh') ? T_A(...checks) : undefined)
const DB_ARGS = { privtest: '/tools/privtest.sh' }
// a check whose command cannot run in every checkout stops the unit at refresh, by name
const NOPLACE = (command, why, args) => ({ args, override: REFRESHED({ name: 'odd', command }), expect: (r, c) => r.status === 'STOPPED' && /T-A check "odd"/.test(r.stopped) && why.test(r.stopped) && !has(c, /^build|^wave/) })
const NOFILE = test_file_command => ({ override(L) { if (L.startsWith('refresh')) return { ...T_A(), project: { ...PROJECT, test_file_command } } }, expect: r => r.status === 'STOPPED' && /test_file_command: it needs @FILE@ as a word of its own/.test(r.stopped) })
const HIDES = /anything else can hide a failure/
const PLACED = (command, args, want) => ({ args, override: REFRESHED({ name: 'odd', command }), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && entryOf(c, /^integrate/, /T-A: odd$/).command === want })
const FIXCMD = (command, o = {}) => ({ args: { ...PATCH, extraFixes: [{ owner: 'T-A', item: 'CI fix', checks: [{ name: 'race', command }] }] }, ...o })
const CONS_FIX = (...fixes) => ({ verdict: 'FAIL', members_present: {}, p1: ['x'], fixes, deferred_p2: [], members: 'x' })
const MUT_UNPROVEN = (answer, why) => ({ override(L) { if (/^r1 mutation worktree/.test(L) && answer) return answer() }, expect: (r, c) => r.status !== 'READY_TO_PUBLISH' && r.final.members_present.mutation === 'ABSENT' && why.test(promptOf(c, /^r1 consolidate/)) })
// the refresh is short only when the briefs' recorded base is BASE and a receipt shows each brief's recorded blob id
const BRIEFS_AT = { base: SHA('0'), blobs: { 'T-A': SHA('7'), 'T-B': SHA('8') } }
const isShort = p => /do not verify their paths, symbols or facts again/.test(p) && !/verify every path/.test(p)
const isFull = p => /verify every path, anchor, symbol/.test(p) && !/do not verify their paths/.test(p)
const refreshes = c => c.filter(x => /^refresh/.test(x.label)).map(x => (isShort(x.prompt) ? 'short' : isFull(x.prompt) ? 'full' : '?')).join()
const STILL_FULL = (briefsAt, asked, o = {}) => ({ args: { briefsAt }, ...o, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && refreshes(c) === 'full' && has(c, /^briefs unchanged/) === asked })
const SHORT_THEN_FULL = change => ({ args: { briefsAt: BRIEFS_AT }, override(L) { if (/^refresh .*\(short\)/.test(L)) return { ...T_A({ name: 'stale', command: 'bun test stale' }), ...change } }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && refreshes(c) === 'short,full' && !/bun test stale/.test(intPrompt(c)) })
const beforeIntegrate = c => c.filter(x => /^(build|esc-Build|spill-Build|merge wave)/.test(x.label))
const intPrompt = c => c.find(x => /^integrate/.test(x.label)).prompt
// What the workflow runtime does with opts.schema: an answer that breaks it never reaches the script, the model answers
// again. An override returns ANSWERS(first, second, ...) to give the model's answers in that order; null = none was valid.
const ANSWERS = (...answers) => ({ __answers: answers })
function fits(v, s) {
  if (s.enum && !s.enum.includes(v)) return false
  if (s.type === 'array') return Array.isArray(v) && v.every(x => !s.items || fits(x, s.items))
  if (s.type === 'object') return !!v && typeof v === 'object' && !Array.isArray(v) && (s.required || []).every(k => k in v) && Object.keys(s.properties || {}).every(k => !(k in v) || fits(v[k], s.properties[k]))
  if (s.type === 'integer') return Number.isInteger(v)
  return !s.type || typeof v === s.type
}
const checksAsked = p => [{ name: 'typecheck', command: 'bun run typecheck' }, ...JSON.parse((p.match(/Named checks: (\[.*?\])\./) || [])[1] || '[]')].map(n => ({ ...n, exit_code: 0 }))
const MUT = o => ({ member: 'mutation', status: 'PRESENT', verdict: 'PASS', ...o })
// an r1 mutation envelope that is no result: the gate must stop as DEGRADED, with the check ABSENT
const MUT_STOPS = env => ({ override(L) { if (L === 'r1 mutation') return env }, expect: (r, c) => r.status !== 'READY_TO_PUBLISH' && !r.publish && r.final.verdict === 'DEGRADED' && r.final.members_present.mutation === 'ABSENT' && !has(c, /ship prepare/) })
const GATE_WORDS = { status: 'ABSENT,INVALID,PRESENT', verdict: 'ABSENT,FAIL,INVALID,PASS' }
const wordsOf = (c, re, k) => ((((c.find(x => re.test(x.label)) || {}).schema || {}).properties || {})[k] || {}).enum
const gateWords = (c, re) => Object.keys(GATE_WORDS).every(k => [...(wordsOf(c, re, k) || [])].sort().join() === GATE_WORDS[k])
const SHIP_FILES = o => L => (L === 'ship delta files' ? { head: SHA('f'), files: ['CHANGELOG.md', 'VERSION'], snap_tree: SHA('e'), ...o } : undefined)
const NO_INVENTORY = o => ({ override: SHIP_FILES(o), expect: noPacket(/delta file inventory unreadable/) })
const STATE_SAYS = text => L => (/^state: Ship/.test(L) ? text : undefined)
const STATE_REFUSED = text => ({ override: STATE_SAYS(text), expect: (r, c) => r.status === 'BLOCKED' && /state\.json write failed/.test(r.stopped) && !has(c, /ship prepare/) })
function makeAgent(sc, calls, ctx) {
  const st = { headN: 1, gated: '', fixed: false }
  const head = () => SHA(String(st.headN % 10))
  return async (prompt, opts = {}) => {
    const L = opts.label || ''
    calls.push({ label: L, model: opts.model, effort: opts.effort, required: (opts.schema && opts.schema.required) || [], schema: opts.schema, prompt })
    if (typeof prompt !== 'string' || /undefined|\[object Object\]/.test(prompt)) throw new Error(`prompt leak in: ${L}`)
    // sc.needs(label) = the label that must have STARTED before this call may return: only calls in flight together pass
    const want = sc.needs && sc.needs(L)
    for (let i = 0; want && !calls.some(c => want.test(c.label)); i++) { if (i > 200) throw new Error(`${L} waited in vain for ${want}`); await new Promise(f => setTimeout(f, 0)) }
    const o = sc.override && sc.override(L, opts, prompt, calls, st)
    let r = o !== undefined ? o : base(L, prompt, opts)
    if (r && r.__answers) r = r.__answers.find(a => !opts.schema || fits(a, opts.schema)) || null
    if (/^(fix|(esc|spill)-(?!Build))/.test(L) && r && /^DONE/i.test(r.status) && !('receipt' in r)) { // a fix commits, then proves the new head
      if (!st.fixed) { st.fixed = true; st.headN++ }
      r = { ...r, head: head(), receipt: receiptOf(L, prompt, head(), sc) }
    }
    if (r && r.__id) { // the real ID_SH, run on scratch repos; the agent returns its stdout lines verbatim
      ctx.specs.push(r.__id)
      r = { lines: realIdentity(ctx.idsh, r.__id).concat(/defaultBranchRef/.test(prompt) ? [sc.defaultLine || 'DEFAULT trunk'] : []) } // DEFAULT_SH has its own test
      calls[calls.length - 1].output = r.lines.join('\n')
    }
    if (r && typeof r === 'object') for (const k of PATH_KEYS) for (const f of Array.isArray(r[k]) ? r[k] : []) if (typeof f === 'string' && SECRET_PATH_RE.test(f)) ctx.secretPaths.add(f)
    return r && typeof r === 'object' ? structuredClone(r) : r
  }
  function base(L, prompt, opts) {
    if (L.startsWith('probe ')) return 'OK'
    if (L.startsWith('state:')) return 'ok'
    if (L.startsWith('refresh')) return { status: 'READY', disjoint: true, baseline: 'GREEN', project: PROJECT, tasks: [{ id: 'T-A', named_checks: [{ name: 'typecheck', command: 'bun run typecheck' }, { name: 'unit', command: 'bun test a' }], mutation_targets: ['m1'] }, { id: 'T-B', named_checks: [], mutation_targets: [] }] }
    if (/^briefs unchanged /.test(L)) return { receipt: receiptOf(L, prompt, SHA('0'), sc) }
    if (/^project checks /.test(L)) return PROJECT
    if (/^wave \d+ base/.test(L)) return { head: SHA('a'), worktrees: (sc.wt || ['T-B']).map(id => ({ task: `u1-${id}`, path: `/run/wt/u1-${id}`, branch: `ab/run/u1-${id}`, base_sha: SHA('a') })) }
    if (/^wave \d+ meter/.test(L)) return { prod_loc: sc.waveProd || 100, test_loc: 10 }
    if (/^(build|fix|esc|spill)/.test(L)) return { status: 'DONE', head: SHA('b'), test_result: 'pass', actual_model: ranModel(L, opts), checks: [{ name: 'typecheck', command: 'bun run typecheck' }, ...JSON.parse((prompt.match(/Named checks: (\[.*?\])\./) || [])[1] || '[]')].map(n => ({ ...n, exit_code: 0 })), ...(/^esc-Build/.test(L) ? { receipt: receiptOf(L, prompt, SHA('b'), sc) } : {}) }
    if (L.startsWith('merge wave')) { const conflicts = sc.conflicts || [], rest = JSON.parse(prompt.match(/and of no other: (\[.*?\])\. An array/)[1]); return { status: 'GREEN', head: SHA('c'), conflicts, receipt: receiptOf(L, prompt, SHA('c'), sc, rest.filter(x => conflicts.includes(x.task)).flatMap(x => x.entries)) } }
    if (L.startsWith('integrate')) { st.headN = 2; return { status: 'GREEN', head: head(), prod_loc: sc.prod || 300, test_loc: 200, linear: sc.linear !== false, files: sc.files || ['src/a.ts'], receipt: receiptOf(L, prompt, head(), sc), ...sc.suite } }
    if (/^full suite /.test(L)) return { files: sc.files || ['src/a.ts'], receipt: receiptOf(L, prompt, (prompt.match(/HEAD must be ([0-9a-f]{40})/) || [])[1], sc), ...sc.late }
    if (/^proof alone /.test(L)) return { receipt: receiptOf(L, prompt, st.gated && !st.fixed ? st.gated : head(), sc), evidence: sc.evidence }
    if (/^proof base /.test(L)) return { receipt: receiptOf(L, prompt, SHA('0'), sc) }
    if (/gate start/.test(L) && /frozen SHA ([0-9a-f]{40})/.test(prompt)) { const fz = prompt.match(/frozen SHA ([0-9a-f]{40})/)[1]; st.gated = fz; return { guard_exit: 0, guard_lines: [], reviewed_sha: fz, files_since_base: sc.files || ['src/a.ts'], files_since_prev: [], rulings: 0 } }
    if (/gate start/.test(L)) { st.fixed = false; st.gated = head(); return { guard_exit: 0, guard_lines: ['no_changes=true'], reviewed_sha: st.gated, files_since_base: sc.files || ['src/a.ts'], files_since_prev: ['src/a.ts'], rulings: 0 } }
    if (/seat C/.test(L)) return SEATC_OK
    if (/seat X/.test(L)) return SEATX_OK
    if (/docker/.test(L)) return { member: 'docker', status: 'PRESENT', verdict: 'PASS' }
    if (/mutation worktree/.test(L)) return { receipt: receiptOf(L, prompt, (prompt.match(/--base ([0-9a-f]{40})/) || [])[1], sc) }
    if (/mutation/.test(L)) return { member: 'mutation', status: 'PRESENT', verdict: 'PASS' }
    if (/consolidate/.test(L)) return CONS_CLEAN
    if (/delta head/.test(L)) { st.fixed = false; st.gated = head(); return { head: head(), files: ['src/a.ts'] } }
    if (/delta review/.test(L)) return { verdict: 'PASS', p1: [], reviewed_sha: rangeEnd(prompt) }
    if (/hardening rows|ledger rows/.test(L)) return (JSON.parse((prompt.match(/with exactly these ids in the order given: (\[.*?\])/) || [])[1] || '[]').join('\n') || 'none')
    if (L === 'gated head') return st.gated
    if (/\/ship prepare/.test(L)) return { status: 'COMMITTED', head: SHA('f'), code_changed: !!sc.codeChanged, reviewed_tree: SHA('e') }
    if (L === 'ship delta files') return { head: SHA('f'), files: sc.deltaFiles || ['CHANGELOG.md', 'VERSION'], snap_tree: SHA('e') }
    if (/fact-check/.test(L)) return { verdict: 'CLEAN', p1: [], doc_fixes: [], members: 'factcheck' }
    if (/ PR body$/.test(L)) return { status: 'WRITTEN', title: 'feat: unit one' }
    if (L === 'ship guard scan') return SCAN(prompt, SHA('f'), { tree_delta: ['VERSION', 'CHANGELOG.md'] })
    if (/^repo identity/.test(L)) return ID(sc.id || DEFAULT_ID)
    if (/PATCH #\d+ setup/.test(L)) return SETL(PSET)
    if (L === 'PATCH delta files') return { head: SHA('2'), files: sc.patchFiles || ['src/a.ts'] }
    if (L === 'PATCH guard scan') return SCAN(prompt, SHA('2'))
    throw new Error('unmocked label: ' + L)
  }
}

const baseArgs = { runDir: '/run', lane: '/lane', repo: '/repo', briefsDir: '/b', reportsDir: '/r', unit: 'U1', base: SHA('0'), branch: 'feat/u1', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }, { id: 'T-B', impl: 'codex', model: 'gpt-6.1-sol', tier: 'T2' }]] }
// a clean read-only scan of the head it reports; o overrides fields, `drop` removes stdout lines by prefix
const SCAN = (prompt, head, { drop = [], ...o } = {}) => ({ exit_code: 0, lines: ['scan=clean', `scanned_head=${head}`, `base_sha=${(prompt.match(/--base ([0-9a-f]{40})/) || [])[1]}`, 'commits=2'].filter(l => !drop.some(d => l.startsWith(d))), head, files_since: [], reviewed_tree: SHA('8'), body_blob: SHA('6'), ...o })
const scanWith = (o, args) => ({ args, override(L, _o, p) { if (/guard scan$/.test(L)) return SCAN(p, args ? SHA('2') : SHA('f'), args ? o : { tree_delta: ['VERSION', 'CHANGELOG.md'], ...o }) } })
const noPacket = re => (r, c) => r.status === 'BLOCKED' && re.test(r.stopped) && r.publish === undefined
// no dispatch of a run may publish: no push / PR / CI step exists, and no prompt carries a command that would do it
const PUBLISHES = /\bgit (?:-C \S+ )?push\b(?! --all)|\bgh pr (?:create|edit|comment|ready|merge)\b|\bgh api .*(?:-X|--method)/
const neverPublishes = c => !c.some(x => /(?:^| )push$|publish$|find PR|wait CI/.test(x.label) && !/^repo identity/.test(x.label)) && !c.some(x => PUBLISHES.test(x.prompt))
const PATCH = { flow: 'PATCH', prNumber: 12, extraFixes: [{ owner: 'T-A', item: 'CI fix', checks: [{ name: 'unit', command: 'bun test a' }] }] }
const has = (calls, re) => calls.some(c => re.test(c.label))
const count = (calls, re) => calls.filter(c => re.test(c.label)).length
const idx = (calls, re) => calls.findIndex(c => re.test(c.label))

const scenarios = {
  // ---- carried over from the v1 harness (expectations updated to the round-1 rules) ----
  cleanFull: { expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.publish.head === SHA('f') },
  verdictParserOff: { // flag absent: no shadow step, no env prefix on the adjudicator
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !has(c, /verdict shadow/) && !c.some(x => x.prompt.includes('GSTACK_VERDICT_PARSER')),
  },
  verdictParserOtherValue: {
    args: { verdictParser: 'on' },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !has(c, /verdict shadow/) && !c.some(x => x.prompt.includes('GSTACK_VERDICT_PARSER')),
  },
  verdictParserShadow: { // regex decides: Jev disagreeing changes no verdict, the seats only gain a tag
    args: { verdictParser: 'jev' },
    override(L) { if (/verdict shadow/.test(L)) return { line: '{"verdict":"PRESENT_CLEAN","parser":"shadow","jev":"PRESENT_P1"}' } },
    expect: (r, c) => {
      const shadowC = c.find(x => /verdict shadow r1 seat C/.test(x.label)), seatX = c.find(x => /r1 seat X/.test(x.label))
      return r.status === 'READY_TO_PUBLISH'
        && /--mode adjudicate --regex PRESENT_CLEAN /.test(shadowC.prompt) && /--file '.*seat-c\.md'/.test(shadowC.prompt) && /GSTACK_VERDICT_PARSER=jev bun /.test(shadowC.prompt)
        && /\$\(GSTACK_VERDICT_PARSER=jev ~\/\.claude\/skills\/gstack\/bin\/gstack-lane adjudicate/.test(seatX.prompt)
        && c.some(x => /consolidate/.test(x.label) && /"parser":"shadow"/.test(x.prompt))
    },
  },
  verdictParserShadowP1: { // a P1 seat is labelled PRESENT_P1, and Jev reading it clean leaves the gate failing on it
    args: { verdictParser: 'jev' },
    override(L) {
      if (/r1 seat C/.test(L) && !/shadow/.test(L)) return Object.assign({}, SEATC_OK, { verdict: 'FAIL', p1: ['bug'], final_line: 'REVIEW_COMPLETE: findings=1' })
      if (/verdict shadow/.test(L)) return { line: '{"verdict":"PRESENT_P1","parser":"shadow","jev":"PRESENT_CLEAN"}' }
    },
    expect: (r, c) => /--regex PRESENT_P1 /.test(c.find(x => /verdict shadow r1 seat C/.test(x.label)).prompt) && c.some(x => /consolidate/.test(x.label) && /"verdict":"FAIL"/.test(x.prompt)),
  },
  verdictParserNoMarker: { // a drifted marker stays INVALID, and is the case the shadow exists to measure
    args: { verdictParser: 'jev' },
    override(L) {
      if (/r1 seat C/.test(L) && !/shadow/.test(L)) return Object.assign({}, SEATC_OK, { final_line: 'done' })
      if (/verdict shadow/.test(L)) return { line: '{"verdict":"INVALID","parser":"shadow","jev":"PRESENT_CLEAN"}' }
    },
    expect: (r, c) => /--regex INVALID /.test(c.find(x => /verdict shadow r1 seat C/.test(x.label)).prompt) && c.some(x => /consolidate/.test(x.label) && /"status":"INVALID"/.test(x.prompt)),
  },
  verdictParserWrongModelNotShadowed: { // a coerced runtime model is deterministic: the content verdict is never asked for
    args: { verdictParser: 'jev' },
    override(L) { if (/r1 seat C/.test(L) && !/shadow/.test(L)) return Object.assign({}, SEATC_OK, { actual_model: 'claude-haiku-5-5' }) },
    expect: (r, c) => !has(c, /verdict shadow r1 seat C/),
  },
  verdictParserSeatCL2: { // the L2 relay's SEATC line goes through seatc mode; p1 > 0 is BLOCKED and the line is piped with its newline
    args: { verdictParser: 'jev' },
    override(L, o) {
      if (/verdict shadow/.test(L)) return { line: '{"verdict":"BLOCKED","parser":"shadow","jev":"READY"}' }
      if (/^r1 seat C \(L2/.test(L)) return { member: 'seat_c', status: 'PRESENT', verdict: 'FAIL', class: 'ok', p1_count: 2, verdict_line: 'SEATC status=PRESENT class=ok reason=complete p1=2 runtime_model=claude-opus-5-6' }
      if (/^r1 seat C/.test(L) && o.model !== 'haiku') return null
    },
    expect: (r, c) => {
      const p = c.find(x => /verdict shadow r1 seat C L2/.test(x.label)).prompt
      const l2 = c.find(x => /^r1 seat C \(L2/.test(x.label)).prompt
      return /--lane l2 --mode review --model claude-opus-5-6 --effort high /.test(l2) && /--mode seatc --regex BLOCKED /.test(p) && p.includes("printf '%s\\n' 'SEATC status=PRESENT") && c.some(x => /consolidate/.test(x.label) && /"parser":"shadow"/.test(x.prompt))
    },
  },
  verdictParserRelayDead: { // the shadow relay dying is a fallback tag; the unit still reaches READY
    args: { verdictParser: 'jev' },
    override(L) { if (/verdict shadow/.test(L)) return { line: 'garbage' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.some(x => /consolidate/.test(x.label) && /"parser":"fallback"/.test(x.prompt)),
  },
  verdictParserRelayThrows: {
    args: { verdictParser: 'jev' },
    override(L) { if (/verdict shadow/.test(L)) throw new Error('limit') },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.some(x => /consolidate/.test(x.label) && /"parser":"fallback"/.test(x.prompt)),
  },
  p1ThenP2: {
    override(L, o) {
      if (/r1 seat X/.test(L)) return Object.assign({}, SEATX_OK, { verdict: 'FAIL', verdict_line: 'VERDICT=PRESENT_P1 reason=p1_found p1_count=1 runtime_model=gpt-6-astra' })
      if (/r1 consolidate/.test(L)) return { verdict: 'FAIL', members_present: {}, p1: ['race in a.ts'], fixes: [{ owner: 'T-B', item: 'fix race', severity: 'P1', mutants: ['m9'], checks: [{ name: 'race', command: 'bun test race' }] }, { owner: 'T-A', item: 'rename', severity: 'P2', checks: [] }], deferred_p2: [], members: 'x', new_p1: true }
      if (/fix-r1 T-B/.test(L)) return { status: 'DONE', head: SHA('b'), test_result: 'pass', actual_model: ranModel(L, o), checks: [{ name: 'race', command: 'bun test race', exit_code: 0 }] }
      if (/r2 consolidate/.test(L)) return { verdict: 'CLEAN', members_present: {}, p1: [], fixes: [{ owner: 'integration', item: 'doc cite', severity: 'P2', checks: [] }], deferred_p2: [], members: 'x' }
    },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /r2-p2 delta review/) && !has(c, /r2 seat C/) && has(c, /r2 seat X/),
  },
  integrationP1Opus56: { // a P1 no task owns: the integration owner row starts on L1 Opus 5.6
    override(L) { if (/r1 consolidate/.test(L)) return INTEGRATION_P1 },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.some(x => /^fix-r1 integration/.test(x.label) && !/\(l[23]/.test(x.label) && x.model === 'claude-opus-5-6' && x.effort === 'high') && !has(c, /^fix-r1 integration \(l[23]/),
  },
  integrationP1Spill: { // ... then L2 Opus 5.6, before L3
    override(L) {
      if (/r1 consolidate/.test(L)) return INTEGRATION_P1
      if (/^fix-r1 integration/.test(L) && !/\(l[23]/.test(L)) return { status: 'LANE_UNAVAILABLE', head: '', test_result: '', failure_class: 'quota' }
    },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^fix-r1 integration \(l2 claude-opus-5-6\)/) && !has(c, /^fix-r1 integration \(l3/),
  },
  astraQuotaOrdinaryWaits: { // R1: no Sol after an Astra quota; ordinary gate waits without acceptDegraded
    override(L) { if (/seat X \(gpt-6-astra\)/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'quota', reset_at: '2026-10-19T22:00:00Z' } },
    expect: (r, c) => r.status === 'BLOCKED' && r.wait_until === '2026-10-19T22:00:00Z' && !has(c, /seat X \(gpt-6\.1-sol\)/) && /\+ 2 min/.test(r.decision),
  },
  astraQuotaOrdinaryAccepted: {
    args: { acceptDegraded: 'operator: ordinary gates may close DEGRADED on a cooling Codex lane' },
    override(L) { if (/seat X \(gpt-6-astra\)/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'quota', reset_at: 'x' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].verdict === 'DEGRADED' && !has(c, /seat X \(gpt-6\.1-sol\)/),
  },
  astraTimeoutSol: {
    override(L) { if (/seat X \(gpt-6-astra\)/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'timeout', verdict_line: 'VERDICT=ABSENT reason=timeout p1_count=0 runtime_model=null' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].verdict === 'CLEAN' && /astra->sol \(timeout\)/.test(r.rounds[0].members),
  },
  astraErrorInvalidSol: {
    override(L) { if (/seat X \(gpt-6-astra\)/.test(L)) return { member: 'seat_x', status: 'INVALID', verdict: 'INVALID', class: 'error', verdict_line: 'VERDICT=INVALID reason=class_error' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /seat X \(gpt-6\.1-sol\)/),
  },
  astraAuthNoSol: {
    override(L) { if (/seat X \(gpt-6-astra\)/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'auth' } },
    expect: (r, c) => r.status === 'STOPPED' && /DEGRADED/.test(r.stopped) && !has(c, /seat X \(gpt-6\.1-sol\)/),
  },
  codexDisabled: {
    override(L) { if (/seat X/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'disabled' } },
    expect: (r, c) => r.status === 'STOPPED' && /DEGRADED/.test(r.stopped) && !has(c, /seat X \(gpt-6\.1-sol\)/),
  },
  codexDisabledCritical: {
    args: { gateClass: 'critical' },
    override(L) { if (/seat X/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'disabled' } },
    expect: (r) => r.status === 'BLOCKED' && /codex_reviews is off/.test(r.decision) && !r.wait_until,
  },
  astraQuotaCritical: {
    args: { gateClass: 'critical' },
    override(L) { if (/seat X \(gpt-6-astra\)/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'quota', reset_at: 'R' } },
    expect: (r, c) => r.status === 'BLOCKED' && r.wait_until === 'R' && !has(c, /seat X \(gpt-6\.1-sol\)/),
  },
  fableQuota: { override(L, o) { if (o.model === 'fable') return null }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /r1 seat C \[claude-opus-5-6\]/) && c.some(x => /r1 consolidate/.test(x.label) && x.model === 'claude-opus-5-6') },
  seatCAllDown: {
    override(L, o) {
      if (/seat C \(L2/.test(L)) return { member: 'seat_c', status: 'ABSENT', verdict: 'ABSENT', class: 'quota' }
      if (/seat C/.test(L) && o.model !== 'haiku') return null
    },
    expect: (r) => r.status === 'STOPPED' && /DEGRADED/.test(r.stopped),
  },
  consolidatorDead: { override(L) { if (/consolidate/.test(L)) return null }, expect: (r) => r.status === 'BLOCKED' && /consolidator failed/.test(r.stopped) },
  haikuMissingCheck: {
    override(L) { if (L.startsWith('build T-A (haiku')) return { status: 'DONE', head: SHA('b'), test_result: 'pass', checks: [{ name: 'typecheck', command: 'bun run typecheck', exit_code: 0 }] } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /esc-Build T-A \(l3 gpt-6\.1-sol\)/),
  },
  liteP1Upgrade: {
    args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [],
    override(L) { if (/r1 consolidate/.test(L)) return CONS_P1 },
    expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' && r.flow_upgrades.length === 1,
  },
  failAtCap: { args: { maxRounds: 1, autoFourth: false }, override(L) { if (/consolidate/.test(L)) return CONS_P1 }, expect: (r) => r.status === 'STOPPED' && /gate FAIL: 1 kept/.test(r.stopped) },
  degradedNoAccept: { override(L) { if (/docker/.test(L)) return { member: 'docker', status: 'ABSENT', verdict: 'ABSENT', class: 'error' } }, expect: (r) => r.status === 'STOPPED' && /DEGRADED/.test(r.stopped) },
  meterStop: { prod: 3500, expect: (r) => /SHIP_METER STOP/.test(r.stopped) },
  patchCode: { args: PATCH, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /patch delta review/) && r.head === SHA('2') },
  patchProse: { args: Object.assign({}, PATCH, { extraFixes: [{ owner: 'integration', item: 'CHANGELOG wording', tier: 'T1' }] }), patchFiles: ['CHANGELOG.md'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /patch CHANGELOG fact-check/) && !has(c, /delta review/) },
  patchSensitive: { args: PATCH, patchFiles: ['src/auth/session.ts'], expect: (r) => r.escalate === 'FULL' },
  missingArgs: { args: { runDir: '' }, expect: (r) => r.status === 'STOPPED' && /missing required/.test(r.stopped) },

  // ---- R3: INVALID seats resolved before any cap / shipOpenP1 / DEGRADED path ----
  seatCNoMarker: {
    override(L) { if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { final_line: 'REVIEW_INCOMPLETE: could not read the diff' }) },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].verdict === 'RERUN_INVALID' && has(c, /^r2 seat C/) && !has(c, /^r2 seat X/),
  },
  seatCCoercedModel: {
    override(L) { if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { actual_model: 'claude-sonnet-5-5' }) },
    expect: (r) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].verdict === 'RERUN_INVALID',
  },
  seatCInvalidTwice: {
    override(L) { if (/seat C/.test(L)) return Object.assign({}, SEATC_OK, { final_line: '' }) },
    expect: (r) => r.status === 'BLOCKED' && /INVALID again/.test(r.stopped),
  },
  liteInvalidAtCap: { // LITE maxR=1: an INVALID seat extends the cap instead of BLOCKing (F12)
    args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [],
    override(L) { if (/^r1 seat X/.test(L)) return Object.assign({}, SEATX_OK, { status: 'INVALID', verdict: 'INVALID', verdict_line: 'VERDICT=INVALID reason=no-completion-marker' }) },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.flow === 'LITE' && has(c, /^r2 seat X/),
  },
  invalidWithKeptP1AtCap: { // kept P1 + INVALID seat at the cap: the INVALID seat is re-run at the SAME SHA before any fix / cap path
    args: { maxRounds: 1, autoFourth: false, shipOpenP1: 'ship anyway' },
    override(L) {
      if (/^r1 seat X/.test(L)) return Object.assign({}, SEATX_OK, { status: 'INVALID', verdict: 'INVALID', verdict_line: 'VERDICT=INVALID reason=stale_sha' })
      if (/r1 consolidate/.test(L)) return CONS_P1
    },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].verdict === 'RERUN_INVALID' && has(c, /^r2 seat X/) && !has(c, /^r2 seat C/) && !has(c, /^fix-r1 /) && idx(c, /^r2 seat X/) < Math.max(0, idx(c, /^fix/)) + 1e9,
  },
  astraInvalidSolAbsent: { // Astra INVALID (error) + Sol ABSENT: INVALID stays (never DEGRADED)
    args: { acceptDegraded: 'policy' },
    override(L) {
      if (/^r1 seat X \(gpt-6-astra\)/.test(L)) return { member: 'seat_x', status: 'INVALID', verdict: 'INVALID', class: 'error', verdict_line: 'VERDICT=INVALID reason=class_error' }
      if (/^r1 seat X \(gpt-6\.1-sol\)/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'timeout' }
    },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].verdict === 'RERUN_INVALID' && r.rounds[0].members_present.seat_x === 'INVALID' && has(c, /^r2 seat X/),
  },
  astraInvalidSolAbsentTwice: { // ...and the same again on the re-run: BLOCKED, never DEGRADED
    args: { acceptDegraded: 'policy' },
    override(L) {
      if (/seat X \(gpt-6-astra\)/.test(L)) return { member: 'seat_x', status: 'INVALID', verdict: 'INVALID', class: 'error', verdict_line: 'VERDICT=INVALID reason=class_error' }
      if (/seat X \(gpt-6\.1-sol\)/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'timeout' }
    },
    expect: (r, c) => r.status === 'BLOCKED' && /INVALID again/.test(r.stopped) && !has(c, /ship prepare/),
  },
  invalidThenAbsentRetry: { // INVALID in r1, the re-run ends ABSENT: sticky INVALID -> BLOCKED, not DEGRADED
    args: { acceptDegraded: 'policy' },
    override(L, o) {
      if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { final_line: '' })
      if (/^r2 seat C \(L2/.test(L)) return { member: 'seat_c', status: 'ABSENT', verdict: 'ABSENT', class: 'quota' }
      if (/^r2 seat C/.test(L) && o.model !== 'haiku') return null
    },
    expect: (r, c) => r.status === 'BLOCKED' && /INVALID again/.test(r.stopped) && !has(c, /ship prepare/),
  },
  invalidRerunFrozen: { // the INVALID re-run reviews the frozen SHA: no guard commit, same SHA
    override(L) { if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { final_line: '' }) },
    expect: (r, c) => { const g2 = c.find(x => x.label === 'r2 gate start'); return r.status === 'READY_TO_PUBLISH' && /do NOT commit/.test(g2.prompt) && !/commit --cwd/.test(g2.prompt) && r.rounds.some(x => x.round === 2) && r.rounds.some(x => x.invalid_rerun_round === 2 && x.counts_as_round === false) },
  },
  invalidRerunHeadMoved: {
    override(L) {
      if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { final_line: '' })
      if (L === 'r2 gate start') return { guard_exit: 0, guard_lines: [], reviewed_sha: SHA('8'), files_since_base: [], files_since_prev: ['x'] }
    },
    expect: (r, c) => r.status === 'BLOCKED' && /HEAD moved/.test(r.stopped) && !has(c, /^r2 seat/),
  },
  invalidRerunDirty: {
    override(L) {
      if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { final_line: '' })
      if (L === 'r2 gate start') return { guard_exit: 2, guard_lines: ['dirty: src/a.ts'], reviewed_sha: '', files_since_base: [], files_since_prev: [] }
    },
    expect: (r, c) => r.status === 'BLOCKED' && /dirty lane/.test(r.stopped) && !has(c, /^r2 seat/),
  },
  relayDiedNoSol: { // a dead relay means Astra never ran: no Sol substitute (Fable r3)
    override(L) { if (/seat X \(gpt-6-astra\)/.test(L)) return null },
    expect: (r, c) => !has(c, /seat X \(gpt-6\.1-sol\)/) && r.rounds[0].members_present.seat_x === 'ABSENT',
  },
  gateAttemptSeatXOnly: {
    args: { gateAttempt: 2 },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && /gate attempt 2/.test(c.find(x => /^r1 seat X/.test(x.label)).prompt) && !c.some(x => !/seat X/.test(x.label) && /gate attempt/.test(x.prompt)),
  },
  quotaWaitMentionsGateAttempt: {
    override(L) { if (/seat X \(gpt-6-astra\)/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'quota', reset_at: 'R' } },
    expect: (r) => r.status === 'BLOCKED' && /gateAttempt incremented/.test(r.decision),
  },
  sensitiveAcronym: { args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['src/HTTPAuthHandler.ts'], expect: (r) => r.flow === 'FULL' },
  sensitiveAcronymOAuth2: { args: PATCH, patchFiles: ['src/OAuth2Client.ts'], expect: (r) => r.escalate === 'FULL' },
  sensitiveAcronymXML: { args: PATCH, patchFiles: ['src/XMLPaymentParser.ts'], expect: (r) => r.escalate === 'FULL' },
  notSensitiveAcronyms: { args: PATCH, patchFiles: ['src/HTMLParser.ts', 'src/AuthorCard.tsx'], expect: (r) => r.status === 'READY_TO_PUBLISH' && !r.escalate },
  sensitiveAcronymPatch: { args: PATCH, patchFiles: ['src/APIPermissions.ts'], expect: (r) => r.escalate === 'FULL' },
  invalidRerunNotCounted: { // r1 INVALID re-run does not consume the budget: cap 2 -> two full rounds after the re-run
    args: { maxRounds: 2, autoFourth: false },
    override(L) {
      if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { final_line: '' })
      if (/^r[23] consolidate/.test(L)) return CONS_P1
    },
    expect: (r, c) => r.status === 'STOPPED' && /after 2 full round\(s\) \(\+1 INVALID re-run/.test(r.stopped) && has(c, /^fix-r2 /) && has(c, /^r3 /),
  },
  invalidRerunMidBudget: { // INVALID in r1 (before the cap) + P1 later: the template's example, cap 3 -> 3 full rounds + the re-run
    args: { maxRounds: 3, autoFourth: false },
    override(L) {
      if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { final_line: '' })
      if (/^r[2-9] consolidate/.test(L)) return CONS_P1
    },
    expect: (r, c) => r.status === 'STOPPED' && has(c, /^r4 consolidate/) && !has(c, /^r5 /) && count(c, /^fix-r\d /) >= 2,
  },
  shipCleanUpstreamMerge: { // a clean upstream merge + VERSION/CHANGELOG bump: /ship's own scope is bookkeeping only -> no BLOCK, no review
    deltaFiles: ['VERSION', 'CHANGELOG.md'],
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !has(c, /ship delta review/) && /arrived cleanly from the base branch does not count/.test(c.find(x => /ship prepare/.test(x.label)).prompt),
  },
  sensitiveLoginR8: { args: PATCH, patchFiles: ['src/LoginForm.tsx'], expect: (r) => r.escalate === 'FULL' },
  sensitiveJwtR8: { args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['lib/jwtVerify.ts'], expect: (r) => r.flow === 'FULL' },
  userSignInR9: { args: PATCH, patchFiles: ['src/userSignIn.ts'], expect: (r) => r.escalate === 'FULL' },
  userLogInR9: { args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['src/userLogIn.ts'], expect: (r) => r.flow === 'FULL' },
  consoleNotSensitiveR8: { args: PATCH, patchFiles: ['src/console.ts'], expect: (r) => r.status === 'READY_TO_PUBLISH' && !r.escalate },
  sensitiveACLs: { args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['src/ACLs.ts'], expect: (r) => r.flow === 'FULL' },
  sensitiveUserACLs: { args: PATCH, patchFiles: ['src/userACLs.ts'], expect: (r) => r.escalate === 'FULL' },
  sensitiveRBACs: { args: PATCH, patchFiles: ['src/RBACs.ts'], expect: (r) => r.escalate === 'FULL' },
  authorTsNotSensitive: { args: PATCH, patchFiles: ['src/author.ts'], expect: (r) => r.status === 'READY_TO_PUBLISH' && !r.escalate },
  prsArchiveFallback: { args: PATCH, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && /state\.final\.json/.test(c.find(x => /setup/.test(x.label)).prompt) },
  seatXModelSolRefused: { args: { seatXModel: 'gpt-6.1-sol' }, expect: (r, c) => r.status === 'STOPPED' && /seatXModel must be gpt-6-astra/.test(r.stopped) && c.length === 0 },
  seatXModelAstraExplicit: { args: { seatXModel: 'gpt-6-astra' }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^r1 seat X \(gpt-6-astra\)/) && !has(c, /seat X \(gpt-6\.1-sol\)/) },
  seatXDefaultAstraFirst: { expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.filter(x => /seat X/.test(x.label)).every(x => /gpt-6-astra/.test(x.label)) },
  seatCModelNotExact: { override(L) { if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { actual_model: 'claude-opus-5-6-preview' }) }, expect: (r) => r.rounds[0].verdict === 'RERUN_INVALID' },
  seatCModelOpus56: { override(L) { if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { actual_model: 'claude-opus-5-6' }) }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].verdict === 'CLEAN' && c.filter(x => /seat C/.test(x.label)).length === 1 },
  seatCModelOpus55StillAllowed: { override(L) { if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { actual_model: 'claude-opus-5-5' }) }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].verdict === 'CLEAN' && c.filter(x => /seat C/.test(x.label)).length === 1 },
  seatCModelOpus5Refused: { override(L) { if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { actual_model: 'claude-opus-5' }) }, expect: (r) => r.rounds[0].verdict === 'RERUN_INVALID' },
  seatCModelLookalike: { override(L) { if (/^r1 seat C/.test(L)) return Object.assign({}, SEATC_OK, { actual_model: 'not-fable' }) }, expect: (r) => r.rounds[0].verdict === 'RERUN_INVALID' },
  seatCL2ModelNotAllowed: {
    override(L, o) {
      if (/^r1 seat C \(L2/.test(L)) return { member: 'seat_c', status: 'PRESENT', verdict: 'PASS', class: 'ok', verdict_line: 'SEATC status=PRESENT class=ok reason=complete p1=0 runtime_model=claude-sonnet-5-5' }
      if (/^r1 seat C/.test(L) && o.model !== 'haiku') return null
    },
    expect: (r) => r.rounds[0].verdict === 'RERUN_INVALID',
  },
  relayPresentWithoutVerdict: {
    override(L) { if (/^r1 seat X/.test(L)) return Object.assign({}, SEATX_OK, { verdict_line: '' }) },
    expect: (r) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].verdict === 'RERUN_INVALID',
  },
  unknownSeatStatus: { // the relay's own status is ignored: an INVALID VERDICT line reported as ABSENT is INVALID (Fable r2)
    override(L) { if (/^r1 seat X/.test(L)) return Object.assign({}, SEATX_OK, { status: 'ABSENT', verdict_line: 'VERDICT=INVALID reason=stale_sha p1_count=0' }) },
    expect: (r) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].members_present.seat_x === 'INVALID',
  },
  relayGarbageStatus: {
    override(L) { if (/^r1 seat X/.test(L)) return Object.assign({}, SEATX_OK, { status: 'MAYBE', verdict_line: '' }) },
    expect: (r) => r.status === 'READY_TO_PUBLISH' && r.rounds[0].members_present.seat_x === 'INVALID',
  },
  seatCL2Invalid: {
    override(L, o) {
      if (/seat C \(L2/.test(L)) return { member: 'seat_c', status: 'INVALID', verdict: 'INVALID', class: 'ok', runtime_model: 'claude-opus-5-6', verdict_line: 'SEATC status=INVALID class=ok reason=no-completion-marker p1=0' }
      if (/seat C/.test(L) && o.model !== 'haiku') return null
    },
    expect: (r) => r.status === 'BLOCKED' && /INVALID again/.test(r.stopped),
  },
  seatCL2LiesPresent: {
    override(L, o) {
      if (/seat C \(L2/.test(L)) return { member: 'seat_c', status: 'PRESENT', verdict: 'PASS', class: 'ok', runtime_model: 'claude-opus-5-6', verdict_line: 'SEATC status=INVALID class=ok reason=no-completion-marker p1=0' }
      if (/seat C/.test(L) && o.model !== 'haiku') return null
    },
    expect: (r) => r.status === 'BLOCKED' && /INVALID/.test(r.stopped),
  },

  // ---- consolidator consistency (F6, F21) ----
  consFailNoP1: { override(L) { if (/r1 consolidate/.test(L)) return Object.assign({}, CONS_CLEAN, { verdict: 'FAIL', p1: [] }) }, expect: (r, c) => r.status === 'BLOCKED' && /inconsistency/.test(r.stopped) && !has(c, /^fix/) },
  dockerFailNoP1: { override(L) { if (/r1 docker/.test(L)) return { member: 'docker', status: 'PRESENT', verdict: 'FAIL' } }, expect: (r) => r.status === 'BLOCKED' && /docker FAIL/.test(r.stopped) },
  dockerFailDowngraded: {
    override(L) {
      if (/r1 docker/.test(L)) return { member: 'docker', status: 'PRESENT', verdict: 'FAIL' }
      if (/r1 consolidate/.test(L)) return Object.assign({}, CONS_CLEAN, { member_downgrades: [{ member: 'docker', reason: 'port clash, re-verified' }] })
    },
    expect: (r) => r.status === 'READY_TO_PUBLISH',
  },

  // ---- R4: P2 delta review ----
  p2DeltaIncompleteTwice: {
    override(L) {
      if (/r1 consolidate/.test(L)) return Object.assign({}, CONS_CLEAN, { fixes: [{ owner: 'T-A', item: 'rename', severity: 'P2', checks: [] }] })
      if (/delta review/.test(L)) return { verdict: 'FAIL', p1: [], notes: 'could not finish' }
    },
    expect: (r, c) => r.status === 'BLOCKED' && /incomplete twice/.test(r.stopped) && count(c, /r1-p2 delta review/) === 2 && !has(c, /^r2 /) && r.flow === 'FULL',
  },
  p2DeltaIncompleteOnce: {
    override(L, o, p, calls) {
      if (/r1 consolidate/.test(L)) return Object.assign({}, CONS_CLEAN, { fixes: [{ owner: 'T-A', item: 'rename', severity: 'P2', checks: [] }] })
      if (L === 'r1-p2 delta review') return { verdict: 'PASS', p1: [], reviewed_sha: SHA('9') } // wrong SHA => incomplete
    },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /r1-p2 delta review \(re-run\)/),
  },
  liteP2DeltaIncompleteNoUpgrade: {
    args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [],
    override(L) {
      if (/r1 consolidate/.test(L)) return Object.assign({}, CONS_CLEAN, { fixes: [{ owner: 'T-A', item: 'rename', severity: 'P2', checks: [] }] })
      if (/delta review/.test(L)) return { verdict: 'FAIL', p1: [] }
    },
    expect: (r) => r.status === 'BLOCKED' && r.flow === 'LITE' && !r.flow_upgrades.length,
  },
  fixMissingNamedCheck: { // a fix job's spec holds the finding's checks: a receipt without one escalates, then fails
    damage: on(/^(fix|esc)/, x => { x.entries = x.entries.filter(e => !/rename-test/.test(e.id)) }),
    override(L) {
      if (/r1 consolidate/.test(L)) return Object.assign({}, CONS_CLEAN, { fixes: [{ owner: 'T-A', item: 'rename', severity: 'P2', checks: [{ name: 'rename-test', command: 'bun test rename' }] }] })
    },
    expect: (r, c) => r.status === 'STOPPED' && /\(check: the receipt does not list exactly the commands/.test(r.stopped) && has(c, /esc-Fix T-A/),
  },

  // ---- R4: ship ----
  shipDeltaIncomplete: { codeChanged: true, deltaFiles: ['src/merge.ts', 'VERSION'], override(L) { if (/ship delta review/.test(L)) return { verdict: 'FAIL', p1: [] } }, expect: (r, c) => r.status === 'BLOCKED' && /incomplete twice/.test(r.stopped) && !r.publish },
  shipDeltaP2Hardening: { codeChanged: true, deltaFiles: ['src/merge.ts', 'VERSION'], override(L, o, p) { if (/ship delta review/.test(L)) return { verdict: 'PASS', p1: [], p2: ['nit'], reviewed_sha: rangeEnd(p) } }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /ship delta hardening rows/) },
  shipDeltaP1: { codeChanged: true, deltaFiles: ['src/merge.ts', 'VERSION'], override(L) { if (/ship delta review/.test(L)) return { verdict: 'FAIL', p1: ['bad merge'] } }, expect: (r, c) => /ship-born \[P1\]/.test(r.stopped) && !r.publish },
  shipNestedPkgIsCode: { deltaFiles: ['CHANGELOG.md', 'packages/api/package.json'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /ship delta review/) },
  shipDeltaScopedToOwnChanges: { codeChanged: true, deltaFiles: ['src/conflict.ts', 'VERSION'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && /Review ONLY the changes to these paths: \["src\/conflict\.ts"\]/.test((c.find(x => /ship delta review/.test(x.label)) || {}).prompt || '') },
  reviewedTreeMissing: { override(L) { if (/\/ship prepare/.test(L)) return { status: 'COMMITTED', head: SHA('f'), code_changed: false } }, expect: (r, c) => r.status === 'BLOCKED' && /reviewed-tree snapshot/.test(r.stopped) && !r.publish },
  shipOpenPreparesOnOpus56: { // both seats PRESENT, P1 kept by the operator: a non-clean gate prepares on Opus 5.6, not Haiku
    args: { maxRounds: 1, autoFourth: false, shipOpenP1: 'ship anyway' },
    override(L) { if (/consolidate/.test(L)) return CONS_P1 },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.some(x => x.label === 'U1 /ship prepare' && x.model === 'claude-opus-5-6' && x.effort === 'high'),
  },
  shipOpenAbsentSeat: {
    args: { maxRounds: 1, autoFourth: false, shipOpenP1: 'ship anyway' },
    override(L) {
      if (/seat X/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'auth' }
      if (/consolidate/.test(L)) return CONS_P1
    },
    expect: (r, c) => r.status === 'STOPPED' && /acceptDegraded/.test(r.stopped) && !has(c, /ship prepare/),
  },
  reviewedTreeMismatch: { override(L) { if (/\/ship prepare/.test(L)) return { status: 'COMMITTED', head: SHA('f'), code_changed: false, reviewed_tree: SHA('9') } }, expect: (r, c) => r.status === 'BLOCKED' && /not the merged gated tree/.test(r.stopped) && !r.publish },
  treeDeltaCode: { override(L, o, p) { if (L === 'ship guard scan') return SCAN(p, SHA('f'), { files_since: [], tree_delta: ['VERSION', 'src/x.ts'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /differs from the reviewed tree/.test(r.stopped) && !r.publish },
  treeDeltaMissing: { override(L, o, p) { if (L === 'ship guard scan') return SCAN(p, SHA('f'), { files_since: [] }) }, expect: noPacket(/guard scan did not report \(no evidence\)/) },
  shipCodeChangedEmptyScope: { codeChanged: true, deltaFiles: ['VERSION'], expect: (r, c) => r.status === 'BLOCKED' && /lists no code path/.test(r.stopped) && !r.publish },
  pkgBumpDeltaReviewPublished: { // any package.json change is code: the version bump gets the cheap one-seat ship-delta review, then publishes
    deltaFiles: ['package.json', 'VERSION', 'CHANGELOG.md'],
    override(L, o, p) { if (L === 'ship guard scan') return SCAN(p, SHA('f'), { files_since: [], tree_delta: ['package.json', 'VERSION', 'CHANGELOG.md'] }) },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && count(c, /^ship delta review/) === 1 && /Review ONLY the changes to these paths: \["package\.json"\]/.test(c.find(x => /^ship delta review/.test(x.label)).prompt) && r.publish.head === SHA('f') && !r.rounds.some(x => x.round === 2) && !has(c, /^r2 /),
  },
  pkgBumpDeltaFailNotPublished: {
    deltaFiles: ['package.json', 'VERSION', 'CHANGELOG.md'],
    override(L) { if (/^ship delta review/.test(L)) return { verdict: 'FAIL', p1: ['postinstall script added in package.json'] } },
    expect: (r, c) => /ship-born \[P1\]/.test(r.stopped) && !r.publish,
  },
  pkgTreeDeltaUnreviewed: { // package.json changed after the snapshot but no ship-delta review ran -> BLOCKED before publish
    override(L, o, p) { if (L === 'ship guard scan') return SCAN(p, SHA('f'), { files_since: [], tree_delta: ['package.json', 'VERSION'] }) },
    expect: (r, c) => r.status === 'BLOCKED' && /beyond release bookkeeping: package\.json/.test(r.stopped) && !r.publish,
  },
  shipPkgJsonCode: { deltaFiles: ['CHANGELOG.md', 'package.json'], override(L) { if (L === 'ship delta files') return { head: SHA('f'), files: ['package.json'], snap_tree: SHA('e') } }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /ship delta review/) },
  shipDocsJsIsCode: { deltaFiles: ['docs/example.js'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /ship delta review/) },
  factCheckFail: { override(L) { if (/fact-check/.test(L)) return { verdict: 'FAIL', p1: [], doc_fixes: [], members: 'f' } }, expect: (r, c) => r.status === 'BLOCKED' && /fact-check not CLEAN/.test(r.stopped) && !r.publish },
  inventoryFail: { override(L) { if (L === 'ship delta files') return null }, expect: (r, c) => r.status === 'BLOCKED' && /inventory unreadable/.test(r.stopped) && !r.publish },
  shipGuardRefused: { override(L) { if (L === 'ship guard scan') return { exit_code: 1, lines: ['secret_path=.env commit=abc'], head: SHA('f'), files_since: [] } }, expect: (r, c) => r.status === 'BLOCKED' && /secret_path=\.env/.test(r.stopped) && !r.publish },
  lateCodeAfterReview: { override(L, o, p) { if (L === 'ship guard scan') return SCAN(p, SHA('f'), { files_since: ['src/x.ts'], tree_delta: [] }) }, expect: (r, c) => r.status === 'BLOCKED' && /unreviewed change/.test(r.stopped) && !r.publish },
  shipPrLaneSlug: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'git@github.com:fork/app.git', push_urls: ['git@github.com:fork/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /lane fetches from github\.com\/fork\/app/.test(r.stopped) && !r.publish },
  shipUnparseableRemote: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: '/srv/mirror/app', push_urls: ['/srv/mirror/app'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /rejected/.test(r.stopped) && !r.publish },
  shipRemoteForms: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'ssh://git@github.com:22/acme/app.git', lane_url: 'https://github.com/acme/app', push_urls: ['https://github.com/acme/app'] }) }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.publish.repo === 'github.com/acme/app' },
  shipGheHost: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@ghe.corp.example:acme/app.git', lane_url: 'https://ghe.corp.example/acme/app.git', push_urls: ['https://ghe.corp.example/acme/app.git'] }) }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.publish.repo === 'ghe.corp.example/acme/app' && /--hostname 'ghe\.corp\.example' and repos\/acme\/app\//.test(c.find(x => /ship prepare/.test(x.label)).prompt) },
  prepRepoScoped: { // identity resolved BEFORE prepare; prepare gets the gh rule: --repo for pr/run, positional repo view, api --hostname
    expect: (r, c) => { const prep = c.find(x => /ship prepare/.test(x.label)).prompt; return r.status === 'READY_TO_PUBLISH' && idx(c, /^repo identity \(ship\)/) < idx(c, /ship prepare/) && /Repository: github\.com\/acme\/app\./.test(prep) && /--repo 'github\.com\/acme\/app'/.test(prep) && /gh repo view with the repository positional \('github\.com\/acme\/app', never --repo\)/.test(prep) && /gh api with --hostname 'github\.com' and repos\/acme\/app\/\.\.\. paths \(never --repo\)/.test(prep) }
  },
  shipInjectionRemote: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'https://$(printf injected)/owner/repo.git', lane_url: 'https://$(printf injected)/owner/repo.git', push_urls: ['https://$(printf injected)/owner/repo.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /rejected/.test(r.stopped) && !has(c, /ship prepare|PR body/) && !c.some(x => /printf injected/.test(x.prompt)) },
  shipHttpsUserinfoRejected: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://user@github.com/acme/app', push_urls: ['https://user@github.com/acme/app'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /scheme https, host valid, reason userinfo/.test(r.stopped) && !has(c, /ship prepare/) },
  shipCredentialRemote: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: fake.auth('https', 'user', fake.ghp('secret'), 'github.com/acme/app.git'), lane_url: fake.auth('https', 'user', fake.ghp('secret'), 'github.com/acme/app.git'), push_urls: [fake.auth('https', 'user', fake.ghp('secret'), 'github.com/acme/app.git')] }) }, expect: (r, c) => r.status === 'BLOCKED' && /rejected/.test(r.stopped) && !has(c, /ship prepare/) && !c.some(x => new RegExp(fake.ghp('secret')).test(x.prompt)) && !new RegExp(fake.ghp('secret')).test(r.stopped) },
  patchInjectionRemote: { args: PATCH, override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'git@$(id):acme/app.git', push_urls: ['git@$(id):acme/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && !has(c, /setup|^fix/) },
  pushUrlOtherRepo: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app.git', push_urls: ['https://github.com/attacker/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /push URL #1 targets github\.com\/attacker\/app/.test(r.stopped) && !has(c, /ship prepare|PR body/) },
  pushInsteadOfOtherHost: { args: PATCH, override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'https://github.com/acme/app.git', lane_url: 'https://github.com/acme/app.git', push_urls: ['git@evil.host:acme/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /targets evil\.host\/acme\/app/.test(r.stopped) && !has(c, /setup|^fix/) },
  pushUrlSecondRedirect: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app.git', push_urls: ['https://github.com/acme/app.git', 'https://github.com/other/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /push URL #2/.test(r.stopped) },
  pushUrlMatchingSsh: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app.git', push_urls: ['git@github.com:acme/app.git'] }) }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.publish.repo === 'github.com/acme/app' },
  passwordWithAtNotLeaked: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: fake.auth('https', 'u', 'p', 'ss@w0rd@github.com/acme/app.git'), lane_url: fake.auth('https', 'u', 'p', 'ss@w0rd@github.com/acme/app.git'), push_urls: [] }) }, expect: (r, c) => r.status === 'BLOCKED' && /scheme https, host valid, reason userinfo/.test(r.stopped) && !/ss@w0rd|p@ss|u:p/.test(r.stopped) && !c.some(x => !/^repo identity/.test(x.label) && /w0rd/.test(x.prompt)) },
  // ---- READY_TO_PUBLISH: the unit ends before any push with a complete packet, or with no packet at all ----
  packetShip: {
    expect: (r, c) => {
      const p = r.publish, body = c.find(x => x.label === 'U1 ship PR body')
      return r.status === 'READY_TO_PUBLISH' && neverPublishes(c)
        && JSON.stringify({ ...p, record_pr: 0, rounds: 0, members: 0 }) === JSON.stringify({ repo: 'github.com/acme/app', host: 'github.com', slug: 'acme/app', lane: '/lane', branch: 'feat/u1', head: SHA('f'), base: SHA('0'), base_branch: 'trunk', reviewed_tree: SHA('e'), gated_head: r.gated_head, verdict: 'CLEAN', shipped_open: false, members: 0, rounds: 0, known_issues: [], ledger_ids: ['U1-F1'], pr_title: 'feat: unit one', pr_title_sh: "'feat: unit one'", pr_body_file: `/run/publish/U1-${SHA('f').slice(0, 12)}-pr-body.md`, pr_body_blob: SHA('6'), record_pr: 0 })
        && p.members.seat_c === 'PRESENT' && p.rounds.length === 1 && /^r1:CLEAN /.test(p.rounds[0])
        && JSON.stringify(p.record_pr) === JSON.stringify({ runDir: '/run', lane: '/lane', unit: 'U1', flow: 'FULL', phase: 'Ship: PR #<n>', round: 1, base: SHA('0'), decisions: [], extra: { prs: { U1: { pr: 0, branch: 'feat/u1', head: SHA('f'), repo: 'github.com/acme/app' } } } })
        && body.prompt.includes(p.pr_body_file) && /contact no remote/.test(body.prompt) && /U1-F1/.test(body.prompt) && !/Known issues/.test(body.prompt)
        && !c.some(x => /^state: Ship: PR/.test(x.label))
    },
  },
  packetNoDefaultBranch: { defaultLine: 'DEFAULT_FAIL', expect: noPacket(/the default branch of github\.com\/acme\/app could not be read/) }, // never guessed as main
  packetOddDefaultBranch: { defaultLine: 'DEFAULT a..b', expect: noPacket(/the default branch of .* could not be read/) },
  packetPatch: {
    args: PATCH,
    expect: (r, c) => {
      const p = r.publish
      return r.status === 'READY_TO_PUBLISH' && neverPublishes(c) && r.pr === 12 && p.pr === 12 && p.head === SHA('2') && p.patch_from === SHA('1') && p.repo === 'github.com/acme/app' && p.branch === 'feat/u1' && p.base_branch === 'trunk' && p.reviewed_tree === SHA('8')
        && p.verdict === 'PATCH_DELTA_PASS' && !!p.members && p.pr_body_file === `/run/publish/U1-${SHA('2').slice(0, 12)}-pr-body.md` && p.pr_body_blob === SHA('6') && p.record_pr.extra.prs.U1.pr === 12 && p.record_pr.phase === 'Ship: PR #12' && p.record_pr.flow === 'PATCH'
    },
  },
  packetTitleUrl: { override(L) { if (/ PR body$/.test(L)) return { status: 'WRITTEN', title: 'fix: read https://ci.example/x' } }, expect: r => r.status === 'READY_TO_PUBLISH' && r.publish.pr_title_sh === "'fix: read <url>'" }, // scrubbed before it is quoted, so the closing quote survives
  packetPatchProse: { args: PATCH, patchFiles: ['README.md'], expect: r => r.status === 'READY_TO_PUBLISH' && r.publish.verdict === 'PATCH_FACTCHECK_CLEAN' },
  packetShippedOpen: { // a kept P1 shipped by the operator's decision is a known issue in the packet and in the PR text
    args: { maxRounds: 1, autoFourth: false, shipOpenP1: 'ship anyway' }, override(L) { if (/consolidate/.test(L)) return CONS_P1 },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.publish.shipped_open === true && JSON.stringify(r.publish.known_issues) === '["bug"]' && r.publish.ledger_ids.join() === "U1-F1,U1-F2" && r.publish.verdict !== 'CLEAN' && /MUST carry a "Known issues \(shipped open\)" section naming each kept P1.*\["bug"\]/.test(c.find(x => / PR body$/.test(x.label)).prompt),
  },
  packetSkBranchExact: { // a real branch with an sk prefix reaches the packet and its state request exactly, never as <token>
    args: { branch: 'fix/' + fake.sk('validation-of-the-input-parser') },
    expect: r => { const b = 'fix/' + fake.sk('validation-of-the-input-parser'); return r.status === 'READY_TO_PUBLISH' && r.publish.branch === b && r.publish.record_pr.extra.prs.U1.branch === b && !/<token>/.test(JSON.stringify(r.publish)) },
  },
  scanIsReadOnly: { expect: (r, c) => { const p = c.find(x => x.label === 'ship guard scan').prompt; return r.status === 'READY_TO_PUBLISH' && p.includes(`gstack-lane scan --cwd /lane --base ${SHA('0')} `) && !/gstack-lane commit/.test(p) && idx(c, /^ship guard scan$/) > idx(c, / PR body$/) } },
  scanNoLines: { ...scanWith({ lines: [] }), expect: noPacket(/not a clean scan of this head and base \(missing: scan=clean, scanned_head=f{40}, base_sha=0{40}, commits=<n>\)/) },
  scanOldGuardLine: { ...scanWith({ lines: ['no_changes=true'] }), expect: noPacket(/missing: scan=clean/) },
  scanNoCleanLine: { ...scanWith({ drop: ['scan='] }), expect: noPacket(/missing: scan=clean\)/) },
  scanNoBaseLine: { ...scanWith({ drop: ['base_sha='] }), expect: noPacket(/missing: base_sha=/) },
  scanNoCommits: { ...scanWith({ drop: ['commits='] }), expect: noPacket(/missing: commits=<n>/) },
  scanOtherHead: { ...scanWith({ lines: ['scan=clean', `scanned_head=${SHA('9')}`, `base_sha=${SHA('0')}`, 'commits=2'] }), expect: noPacket(/missing: scanned_head=f{40}\)/) },
  scanExitMissing: { ...scanWith({ exit_code: undefined }), expect: noPacket(/did not report \(no evidence\)/) },
  scanExitNull: { ...scanWith({ exit_code: null }), expect: noPacket(/did not report \(no evidence\)/) },
  scanFilesMissing: { ...scanWith({ files_since: undefined }), expect: noPacket(/did not report \(no evidence\)/) },
  scanTreeDeltaMissing: { ...scanWith({ tree_delta: undefined }), expect: noPacket(/did not report \(no evidence\)/) },
  scanDead: { override(L) { if (L === 'ship guard scan') return null }, expect: noPacket(/did not report \(no evidence\)/) },
  scanTreeMissing: { ...scanWith({ reviewed_tree: '' }), expect: noPacket(/reviewed tree could not be read/) },
  bodyFileMissing: { ...scanWith({ body_blob: '' }), expect: noPacket(/PR body file \/run\/publish\/U1-f{12}-pr-body\.md is missing or unreadable/) },
  bodyNotWritten: { override(L) { if (/ PR body$/.test(L)) return { status: 'BLOCKED', title: 'x', notes: 'disk full' } }, expect: noPacket(/PR body not written: disk full/) },
  bodyAgentDead: { override(L) { if (/PR body/.test(L)) return null }, expect: noPacket(/PR body not written/) },
  bodyTitleMissing: { override(L) { if (/ PR body$/.test(L)) return { status: 'WRITTEN', title: ' ' } }, expect: noPacket(/PR title is missing/) },
  bodyTitleTwoLines: { override(L) { if (/ PR body$/.test(L)) return { status: 'WRITTEN', title: 'a\nb' } }, expect: noPacket(/PR title is missing, too long or not one line/) },
  ledgerIdMissing: { override(L) { if (/ledger \+/.test(L)) return 'done, all rows written' }, expect: noPacket(/ledger rows not confirmed \(expected ids U1-F1\)/) },
  ledgerIdPrefixOnly: { override(L) { if (/ledger \+/.test(L)) return 'U1-F10' }, expect: noPacket(/ledger rows not confirmed/) },
  patchScanNoLines: { ...scanWith({ lines: [] }, PATCH), expect: noPacket(/not a clean scan/) },
  patchBodyFileMissing: { ...scanWith({ body_blob: '' }, PATCH), expect: noPacket(/PR body file .* is missing or unreadable/) },
  patchBodyDead: { args: PATCH, override(L) { if (/PR body/.test(L)) return null }, expect: noPacket(/PR body not written/) },
  patchLateCode: { ...scanWith({ files_since: ['src/x.ts'] }, PATCH), expect: noPacket(/unreviewed change after the reviewed head/) },
  redirectCaughtPrePublish: { // a redirect configured between the first identity check and the packet
    override(L) { if (/^repo identity \(ship pre-publish\)/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app', push_urls: ['https://github.com/attacker/app.git'] }) },
    expect: noPacket(/pre-publish identity check: the lane's push URL #1 targets github\.com\/attacker\/app/),
  },
  patchRedirectCaughtPrePublish: {
    args: PATCH, override(L) { if (/^repo identity \(PATCH #12 pre-publish\)/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app', push_urls: ['https://github.com/attacker/app.git'] }) },
    expect: noPacket(/pre-publish identity check: the lane's push URL #1 targets github\.com\/attacker\/app/),
  },
  repoChangedPrePublish: { // both URLs of the pair moved together to another repository: consistent, but not the one resolved at the start
    override(L) { if (/^repo identity \(ship pre-publish\)/.test(L)) return ID({ repo_url: 'git@github.com:acme/other.git', lane_url: 'https://github.com/acme/other', push_urls: [] }) },
    expect: noPacket(/the lane now pushes to github\.com\/acme\/other, not github\.com\/acme\/app/),
  },
  // ---- round 15: whole-result scrubbing, broader patterns, no echo of rejected values ----
  credUrlParenPassword: { // a ) inside the password must not end the redaction
    override(L) {
      if (/r1 consolidate/.test(L)) return Object.assign({}, CONS_CLEAN, { fixes: [{ owner: 'T-A', item: 'rename', severity: 'P2', checks: [] }] })
      if (/delta review/.test(L)) return { verdict: 'FAIL', p1: [], notes: 'fatal: could not read ' + fake.auth('https', 'user', 'pre)fix]sec"ret>', 'github.com/acme/app.git') + ' (exit 128)' }
    },
    secrets: ['pre)fix', 'fix]sec', 'sec"ret', 'ret>@github', '@github.com/acme/app.git'],
    expect: (r) => r.status === 'BLOCKED' && /incomplete twice \(fatal: could not read <url> \(exit 128\)\)/.test(r.stopped) && r.incidents.some(i => /<url>/.test(i.note || '')),
  },
  tokenInIncidentNote: {
    override(L) {
      if (/r1 consolidate/.test(L)) return Object.assign({}, CONS_CLEAN, { fixes: [{ owner: 'T-A', item: 'rename', severity: 'P2', checks: [] }] })
      if (/delta review/.test(L)) return { verdict: 'FAIL', p1: [], notes: 'env ' + fake.ghp('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') + ' ' + fake.gho('ZYXWVUTSRQPONMLKJIHGFEDCBA98765') + ' ' + fake.pat('11AAAAAAA_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb') + ' ' + fake.sk('proj-abcdefghijklmnopqrstuvwx') + ' Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.x.y and bearer lowercaseTokenValue123 and u:hunter2@build.example.com and u:localSecret@localhost/repo and git@internal.example.com:org/secret-repo.git' }
    },
    secrets: [fake.ghp('ABCDEFGHIJKLMNOPQRST'), fake.gho('ZYXWVUTSRQPONMLK'), fake.pat('11AAAAAAA'), fake.sk('proj-abcdefghijklmnop'), 'eyJhbGciOiJIUzI1NiJ9', 'lowercaseTokenValue123', 'hunter2', 'localSecret', 'org/secret-repo'],
    expect: (r) => r.status === 'BLOCKED' && r.incidents.some(i => /<token>/.test(i.note || '') && /Authorization: <redacted>/.test(i.note || '')),
  },
  deepNestedSecret: { // strings at any depth are scrubbed (no depth cut-off)
    override(L) {
      if (/\/ship prepare/.test(L)) { let deep = { leaf: 'see ' + fake.auth('https', 'u', 'deepS3cret', 'host.example/x') }; for (let i = 0; i < 14; i++) deep = { ['l' + i]: deep }; return { status: 'COMMITTED', head: SHA('f'), code_changed: false, reviewed_tree: SHA('e'), decisions_auto_taken: [JSON.stringify({ a: 'x' })], deep } }
    },
    secrets: ['deepS3cret', 'u:deepS3cret'], expect: (r) => r.status === 'READY_TO_PUBLISH' && JSON.stringify(r.ship).includes('<url>'),
  },
  cyclicAgentResult: { // a cyclic result does not hang or crash the scrubber
    override(L) { if (/\/ship prepare/.test(L)) { const o = { status: 'COMMITTED', head: SHA('f'), code_changed: false, reviewed_tree: SHA('e'), note: fake.ghp('CYCLECYCLECYCLECYCLECYCLECYCLE1234') }; o.self = o; return o } },
    secrets: [fake.ghp('CYCLECYCLECYCLECYCLECYCLECYCLE1234')], expect: (r) => r.status === 'READY_TO_PUBLISH',
  },
  credentialAsBase: { args: { base: fake.auth('https', 'u', 'baseSecret99', 'github.com/acme/app.git') }, secrets: ['baseSecret99', 'u:baseSecret99'], expect: (r, c) => r.status === 'STOPPED' && r.stopped === 'invalid argument: base must be a full 40-hex commit SHA' && c.length === 0 },
  credentialAsLanePath: { args: { lane: '/x/' + fake.auth('https', 'u', 'laneSecret77', 'h.example/') }, secrets: ['laneSecret77'], expect: (r, c) => r.status === 'STOPPED' && /^lane must be an absolute path/.test(r.stopped) && c.length === 0 },
  credentialAsBranch: { args: { branch: 'u:branchSecret55@h.example' }, secrets: ['branchSecret55'], expect: (r, c) => r.status === 'STOPPED' && c.length === 0 },
  // ---- round 16: exact identity (reject, never rewrite), no CI free text, scrubbing never corrupts identifiers ----
  mixedCaseIdentityReady: { // uppercase host + mixed-case owner/repo in the remote vs GitHub's lowercase canonical -> READY
    override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@GitHub.com:SneakyGriff/Repo.git', lane_url: 'https://GitHub.com/SneakyGriff/Repo', push_urls: [] }) },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.publish.repo === 'github.com/sneakygriff/repo' && /--repo 'github\.com\/sneakygriff\/repo'/.test(c.find(x => /ship prepare/.test(x.label)).prompt),
  },
  plusBranchStops: { args: { branch: 'feat/u+1' }, expect: (r, c) => r.status === 'STOPPED' && /^branch must be/.test(r.stopped) && c.length === 0 },
  patchSetupInvalidField: { args: PATCH, override(L) { if (/PATCH #12 setup/.test(L)) return { line: 'SETUP reason=invalid_field:recorded_branch' } }, expect: (r, c) => r.status === 'BLOCKED' && /recorded_branch has a character outside its allowlist/.test(r.stopped) && !has(c, /^fix/) },
  injectedBase: { args: { base: '$(printf INJECTED >&2)' }, expect: (r, c) => r.status === 'STOPPED' && /base must be a full 40-hex commit SHA/.test(r.stopped) && c.length === 0 },
  shortBase: { args: { base: 'abc123' }, expect: (r, c) => r.status === 'STOPPED' && c.length === 0 },
  injectedPrNumber: { args: Object.assign({}, PATCH, { prNumber: '12; touch /tmp/abu-pwned #' }), expect: (r, c) => r.status === 'STOPPED' && /prNumber must be a positive integer/.test(r.stopped) && c.length === 0 },
  injectedUnit: { args: { unit: 'U1"; $(id) "' }, expect: (r, c) => r.status === 'STOPPED' && /unit must be a plain id/.test(r.stopped) && c.length === 0 },
  injectedTaskModel: { args: { waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku; id', tier: 'T1' }]] }, expect: (r, c) => r.status === 'STOPPED' && /model must be a plain model id/.test(r.stopped) && c.length === 0 },
  injectedTaskId: { args: { waves: [[{ id: 'T-A/../../x', impl: 'claude', tier: 'T1' }]] }, expect: (r, c) => r.status === 'STOPPED' && /id must be a plain id/.test(r.stopped) && c.length === 0 },
  injectedGateAttempt: { args: { gateAttempt: '2; id' }, expect: (r, c) => r.status === 'STOPPED' && c.length === 0 },
  injectedPrivtest: { args: { privtest: 'bin/x; id' }, expect: (r, c) => r.status === 'STOPPED' && /privtest/.test(r.stopped) && c.length === 0 },
  injectedExtraFixOwner: { args: Object.assign({}, PATCH, { extraFixes: [{ owner: 'core$(id)', item: 'x', tier: 'T1' }] }), expect: (r, c) => r.status === 'STOPPED' && c.length === 0 },
  injectedLanePath: { args: { lane: '/tmp/my lane/$(touch /tmp/abu-pwned)' }, expect: (r, c) => r.status === 'STOPPED' && /lane must be an absolute path/.test(r.stopped) && c.length === 0 },
  injectedRepoPath: { args: Object.assign({}, PATCH, { repo: "/repo';id;'" }), expect: (r, c) => r.status === 'STOPPED' && /repo must be an absolute path/.test(r.stopped) && c.length === 0 },
  relativeRunDir: { args: { runDir: 'run' }, expect: (r, c) => r.status === 'STOPPED' && /runDir must be an absolute path/.test(r.stopped) },
  branchDotComponent: { args: { branch: 'feat/.hidden' }, expect: (r, c) => r.status === 'STOPPED' && c.length === 0 },
  branchHEAD: { args: { branch: 'HEAD' }, expect: (r, c) => r.status === 'STOPPED' && c.length === 0 },
  branchLockComponent: { args: { branch: 'feat.lock/child' }, expect: (r, c) => r.status === 'STOPPED' && c.length === 0 },
  pushHttpScheme: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app', push_urls: ['http://github.com/acme/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /push URL #1 uses http; pushes go over https or ssh only/.test(r.stopped) },
  sshDashUser: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app', push_urls: ['ssh://-f@github.com/acme/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /push URL #1 was rejected/.test(r.stopped) },
  // ---- Astra r12: in-shell identity, verbatim push-URL list ----
  noLaneOrigin: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: null }) }, expect: (r, c) => r.status === 'BLOCKED' && /lane's origin remote was rejected \(scheme none, host invalid, reason git_error\)/.test(r.stopped) && !has(c, /ship prepare/) },
  pushInsteadOfRewrite: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app.git', push_instead_of: ['https://github.com/', 'git@evil.host:'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /push URL #1 targets evil\.host\/acme\/app/.test(r.stopped) && !has(c, /ship prepare/) },
  pushUrlWhitespace: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app.git', push_urls: ['   '] }) }, expect: (r, c) => r.status === 'BLOCKED' && /push URL #1 was rejected \(scheme none, host invalid, reason empty\)/.test(r.stopped) },
  pushUrlEmptyEntryKept: { // an empty entry is a fail line (never dropped): BLOCKED even though entry #1 is valid
    override(L) { if (/^repo identity/.test(L)) return { lines: ['ID repo ok github.com/acme/app scheme=scp user=git port=', 'ID lane ok github.com/acme/app scheme=https user= port=', 'ID push1 ok github.com/acme/app scheme=https user= port=', 'ID push2 fail scheme=none host_ok=0 reason=empty', 'PUSH_N 2'] } },
    expect: (r, c) => r.status === 'BLOCKED' && /push URL #2 was rejected \(scheme none, host invalid, reason empty\)/.test(r.stopped) && !has(c, /ship prepare/),
  },
  pushUrlEntryMissing: { override(L) { if (/^repo identity/.test(L)) return { lines: ['ID repo ok github.com/acme/app scheme=scp user=git port=', 'ID lane ok github.com/acme/app scheme=https user= port=', 'ID push1 ok github.com/acme/app scheme=https user= port=', 'PUSH_N 2'] } }, expect: (r, c) => r.status === 'BLOCKED' && /push URL #2 was rejected \(no push2 identity line\)/.test(r.stopped) },
  pushUrlCountMissing: { override(L) { if (/^repo identity/.test(L)) return { lines: ['ID repo ok github.com/acme/app scheme=scp user=git port=', 'ID lane ok github.com/acme/app scheme=https user= port=', 'ID push1 ok github.com/acme/app scheme=https user= port='] } }, expect: (r, c) => r.status === 'BLOCKED' && /push URL count was not reported/.test(r.stopped) },
  identityLineForged: { // a relayed line that is not in the strict format is never trusted
    override(L) { if (/^repo identity/.test(L)) return { lines: ['ID repo ok github.com/acme/app scheme=scp user=git port=', 'ID lane ok github.com/acme/app scheme=https user=x:secret port=', 'ID push1 ok github.com/acme/app scheme=https user= port=', 'PUSH_N 1'] } },
    expect: (r, c) => r.status === 'BLOCKED' && /lane's origin remote was rejected \(unrecognized lane identity line\)/.test(r.stopped),
  },
  pushUrlTwoValid: { override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'https://github.com/acme/app.git', push_urls: ['https://github.com/acme/app.git', 'git@github.com:acme/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /2 effective push URLs; exactly one/.test(r.stopped) },
  identityPromptHasNoUrl: { expect: (r, c) => { const ip = c.find(x => /^repo identity/.test(x.label)); return r.status === 'READY_TO_PUBLISH' && !/github\.com|git@github/.test(ip.prompt) && /R='\/repo' L='\/lane' bash/.test(ip.prompt) && /^ID repo ok github\.com\/acme\/app /.test(ip.output) && !/:\/\/|@/.test(ip.output) } },
  badBranchName: { args: { branch: "feat/u1'; rm -rf ~; '" }, expect: (r, c) => r.status === 'STOPPED' && /plain, valid git branch name/.test(r.stopped) && c.length === 0 },
  ghRepoEnvNeutralized: { // GH_REPO / GH_HOST cannot redirect: every gh call is env -u GH_REPO -u GH_HOST gh ... --repo <origin slug>
    args: PATCH,
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.every(x => !/(^|[^-\w])gh (pr|run|repo) /.test(x.prompt.replace(/Run every gh command as .*?paths \(never --repo\)\./g, '').replace(/env -u GH_REPO -u GH_HOST gh /g, 'GHX '))) && c.some(x => /GH_REPO/.test(x.prompt)),
  },
  ghRepoEnvNeutralizedShip: { expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.filter(x => !/^repo identity/.test(x.label)).every(x => !/(^|[^-\w])gh (pr|run|repo) /.test(x.prompt.replace(/Run every gh command as .*?paths \(never --repo\)\./g, '').replace(/env -u GH_REPO -u GH_HOST gh /g, 'GHX '))) && /Run every gh command as env -u GH_REPO -u GH_HOST gh \(never a bare gh\): gh pr \/ run \/ release \/ workflow subcommands with --repo 'github\.com\/acme\/app'/.test(c.find(x => /\/ship prepare/.test(x.label)).prompt) },
  stateWriteFailShip: { override(L) { if (/^state: Ship/.test(L)) return null }, expect: (r, c) => r.status === 'BLOCKED' && /state\.json write failed/.test(r.stopped) && !has(c, /ship prepare/) },
  gateStartGuardRefused: { override(L) { if (/r1 gate start/.test(L)) return { guard_exit: 1, guard_lines: ['filter_path=big.bin filter=lfs'], reviewed_sha: '', files_since_base: [], files_since_prev: [] } }, expect: (r, c) => r.status === 'BLOCKED' && /filter_path/.test(r.stopped) && !has(c, /seat/) },
  gatedHeadMoved: { override(L) { if (L === 'gated head') return SHA('6') }, expect: (r, c) => r.status === 'BLOCKED' && /not the gated head/.test(r.stopped) },
  shipMergeConflictAlreadyOpus56: { // prepare aborts a conflicted merge whatever its model, so the resolving retry must still run
    args: { shipModel: 'claude-opus-5-6' }, codeChanged: true, deltaFiles: ['src/conflict.ts', 'VERSION'],
    override(L, o) { if (L === 'U1 /ship prepare') return { status: 'BLOCKED', merge_conflict: true, notes: 'conflict' } },
    expect: (r, c) => {
      const p = c.filter(x => /\/ship prepare/.test(x.label))
      return r.status === 'READY_TO_PUBLISH' && p.length === 2 && p.every(x => x.model === 'claude-opus-5-6') && / merge --abort /.test(p[0].prompt) && !/resolve every conflict/.test(p[0].prompt)
        && !/ merge --abort /.test(p[1].prompt) && /resolve every conflict/.test(p[1].prompt) && /src\/conflict\.ts/.test(c.find(x => /ship delta review/.test(x.label)).prompt)
    },
  },
  opus56OwnsMergeAndIntegration: { // the single integration owner, and the commit trailer in every prompt that commits
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && [/^merge wave/, /^integrate U1/].every(re => c.some(x => re.test(x.label)) && c.filter(x => re.test(x.label)).every(x => x.model === 'claude-opus-5-6'))
      && [/^build T-A/, /^build T-B \(l3/, /^merge wave/, /^integrate U1/, /\/ship prepare/].every(re => c.filter(x => re.test(x.label)).every(x => x.prompt.includes('Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>')) && c.some(x => re.test(x.label))),
  },
  shipMergeConflictUnresolved: { // one bounded retry: a second conflict stops the unit
    override(L, o) { if (/^U1 \/ship prepare/.test(L)) return { status: 'BLOCKED', merge_conflict: true, notes: 'conflict' } },
    expect: (r, c) => r.status === 'BLOCKED' && c.filter(x => /prepare \(merge conflict\)/.test(x.label)).length === 1,
  },
  shipMergeConflictOpus: {
    override(L, o) { if (L === 'U1 /ship prepare') return { status: 'BLOCKED', merge_conflict: true, notes: 'conflict' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.some(x => /prepare \(merge conflict\)/.test(x.label) && x.model === 'claude-opus-5-6'),
  },

  // ---- R4: PATCH ----
  patchPrMerged: { args: PATCH, override(L) { if (/PATCH #12 setup/.test(L)) return SETL(Object.assign({}, PSET, { state: 'MERGED' })) }, expect: (r, c) => r.status === 'BLOCKED' && /new unit/.test(r.decision) && !has(c, /^fix/) },
  patchWrongBranch: { args: PATCH, override(L) { if (/PATCH #12 setup/.test(L)) return SETL(Object.assign({}, PSET, { head_ref: 'other' })) }, expect: (r, c) => r.status === 'BLOCKED' && !has(c, /^fix/) },
  patchDeltaIncomplete: { args: PATCH, override(L) { if (/patch delta review/.test(L)) return { verdict: 'FAIL', p1: [] } }, expect: (r, c) => r.status === 'BLOCKED' && /incomplete twice/.test(r.stopped) && !r.publish },
  patchDeltaP2: { args: PATCH, override(L, o, p) { if (/patch delta review/.test(L)) return { verdict: 'PASS', p1: [], p2: ['nit'], reviewed_sha: rangeEnd(p) } }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /PATCH #12 delta hardening rows/) },
  patchDocsJs: { args: PATCH, patchFiles: ['docs/example.js'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /patch delta review/) && !has(c, /fact-check/) },
  patchFactCheckFail: { args: PATCH, patchFiles: ['README.md'], override(L) { if (/fact-check/.test(L)) return { verdict: 'FAIL', p1: [], doc_fixes: [], members: 'f' } }, expect: (r, c) => r.status === 'BLOCKED' && !r.publish },
  patchRepoMismatch: { args: PATCH, override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: 'git@github.com:acme/app.git', lane_url: 'git@github.com:fork/app.git', push_urls: ['git@github.com:fork/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /repository identity unverified: the lane fetches from github\.com\/fork\/app/.test(r.stopped) && !has(c, /setup|^fix/) },
  patchUnparseableRemote: { args: PATCH, override(L) { if (/^repo identity/.test(L)) return ID({ repo_url: '', lane_url: 'https://github.com/acme/app.git', push_urls: ['https://github.com/acme/app.git'] }) }, expect: (r, c) => r.status === 'BLOCKED' && /rejected/.test(r.stopped) && !has(c, /setup|^fix/) },
  patchCrossRepo: { args: PATCH, override(L) { if (/PATCH #12 setup/.test(L)) return SETL(Object.assign({}, PSET, { cross_repo: true, head_repo: 'evil/app' })) }, expect: (r, c) => r.status === 'BLOCKED' && !has(c, /^fix/) },
  patchGhRepoScoped: { args: PATCH, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && /N=12 X='github\.com\/acme\/app' L='\/lane' B='feat\/u1' bash/.test(c.find(x => /setup/.test(x.label)).prompt) && /env -u GH_REPO -u GH_HOST gh pr view "\$N" --repo "\$X"/.test(c.find(x => /setup/.test(x.label)).prompt) && /git -C "\$L" fetch --quiet origin "\$B" >\/dev\/null 2>"\$E"/.test(c.find(x => /setup/.test(x.label)).prompt) && !/gh repo view/.test(c.find(x => /setup/.test(x.label)).prompt) },
  patchUnknownOwnerNoTier: { args: Object.assign({}, PATCH, { waves: [], extraFixes: [{ owner: 'core', item: 'x' }] }), expect: (r, c) => r.status === 'BLOCKED' && /carries no tier/.test(r.stopped) && !has(c, /setup/) },
  patchOwnerTierT2: { args: Object.assign({}, PATCH, { waves: [], extraFixes: [{ owner: 'core', item: 'x', tier: 'T2', checks: [{ name: 'unit', command: 'bun test a' }] }] }), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^fix-patch core \(l2 claude-opus-5-6\)/) && !has(c, /^fix-patch core \(haiku/) },
  patchMdxIsCode: { args: PATCH, patchFiles: ['docs/page.mdx'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /patch delta review/) && !has(c, /fact-check/) },
  patchNotRecorded: { args: PATCH, override(L) { if (/PATCH #12 setup/.test(L)) return SETL(Object.assign({}, PSET, { recorded_pr: 0, recorded_branch: '' })) }, expect: (r, c) => r.status === 'BLOCKED' && /not recorded/.test(r.stopped) && !has(c, /^fix/) },
  patchOtherPrRecorded: { args: PATCH, override(L) { if (/PATCH #12 setup/.test(L)) return SETL(Object.assign({}, PSET, { recorded_pr: 13 })) }, expect: (r, c) => r.status === 'BLOCKED' && !has(c, /^fix/) },
  patchIntegrationNoTier: { args: Object.assign({}, PATCH, { waves: [], extraFixes: [{ owner: 'integration', item: 'x' }] }), expect: (r, c) => r.status === 'BLOCKED' && /carries no tier/.test(r.stopped) },
  patchIntegrationT3: { args: Object.assign({}, PATCH, { waves: [], extraFixes: [{ owner: 'integration', item: 'x', tier: 'T3', checks: [{ name: 'unit', command: 'bun test a' }] }] }), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^fix-patch integration \(l2 claude-opus-5-6\)/) && !c.some(x => /^fix-patch/.test(x.label) && x.model === 'haiku') },
  patchStateWriteFail: { args: PATCH, override(L) { if (/^state: PATCH ready/.test(L)) return null }, expect: (r, c) => r.status === 'BLOCKED' && !r.publish },
  // ---- R6 sensitive globs ----
  // ---- security review r20: repo paths are validated, never scrubbed; token-shaped paths are sensitive, never echoed ----
  tokenPathSensitiveFull: { // LITE + a token-shaped path: verbatim to the classifier (FULL), exact path in the delta scope (by id), never echoed
    args: LITE1, wt: [], files: [TOK_PATH], codeChanged: true, deltaFiles: [TOK_PATH, 'VERSION'], secrets: [TOK, 'pathTokenAbcdefghijklmnop0123'],
    expect: (r, c) => {
      const dp = (c.find(x => /^ship delta review/.test(x.label)) || {}).prompt || ''
      return r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' && r.flow_upgrades.length === 1 && r.flow_upgrades[0].why === `sensitive path(s) <path:${gitId(TOK_PATH)}>` && withheld(dp, [gitId(TOK_PATH)])
    },
  },
  userinfoPathSensitiveFull: { args: LITE1, wt: [], files: ['src/a.ts', UI_PATH], secrets: [UI_PASS], expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' && r.flow_upgrades[0].why === `sensitive path(s) <path:${gitId(UI_PATH)}>` },
  tokenPathSensitiveDespiteGlobs: { args: Object.assign({}, LITE1, { sensitiveGlobs: ['**/nothing-matches-this'] }), wt: [], files: [TOK_PATH], secrets: [TOK], expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' },
  tokenPathMixedScope: { codeChanged: true, deltaFiles: ['src/merge.ts', TOK_PATH, 'VERSION'], secrets: [TOK], expect: (r, c) => { const dp = (c.find(x => /^ship delta review/.test(x.label)) || {}).prompt || ''; return r.status === 'READY_TO_PUBLISH' && dp.includes(`Review ONLY the changes to these paths: ["src/merge.ts"] plus 1 credential-shaped path(s) withheld from this prompt, by id: ["${gitId(TOK_PATH)}"]`) } },
  tokenPathPatchEscalates: { args: PATCH, patchFiles: [TOK_PATH], secrets: [TOK], expect: (r) => r.status === 'STOPPED' && r.escalate === 'FULL' && r.stopped.endsWith(`sensitive path(s) <path:${gitId(TOK_PATH)}>`) },
  tokenPathLateChangeById: { // a late change named by id, never by its text
    override(L, o, p) { if (L === 'ship guard scan') return SCAN(p, SHA('f'), { files_since: [TOK_PATH], tree_delta: ['VERSION'] }) },
    secrets: [TOK], expect: (r) => r.status === 'BLOCKED' && r.stopped.endsWith(`unreviewed change after the reviewed head ${SHA('f')}: <path:${gitId(TOK_PATH)}>`),
  },
  tokenPathLongSensitive: { args: LITE1, wt: [], files: [TOK_LONG_PATH], expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' && r.flow_upgrades[0].why === `sensitive path(s) <path:${gitId(TOK_LONG_PATH)}>` },
  r2TokenPathMutationScoped: { // round 2's scoped mutation probe names a token-shaped files_since_prev path only by id, with the resolver
    override(L, o, p, c, st) {
      if (/r1 seat X/.test(L)) return Object.assign({}, SEATX_OK, { verdict: 'FAIL', verdict_line: 'VERDICT=PRESENT_P1 reason=p1_found p1_count=1 runtime_model=gpt-6-astra' })
      if (/r1 consolidate/.test(L)) return { verdict: 'FAIL', members_present: {}, p1: ['race in a.ts'], fixes: [{ owner: 'T-B', item: 'fix race', severity: 'P1', mutants: ['m9'], checks: [{ name: 'race', command: 'bun test race' }] }], deferred_p2: [], members: 'x', new_p1: true }
      if (/fix-r1 T-B/.test(L)) return { status: 'DONE', head: SHA('b'), test_result: 'pass', actual_model: ranModel(L, o), checks: [{ name: 'race', command: 'bun test race', exit_code: 0 }] }
      if (L === 'r2 gate start') { st.gated = SHA('3'); return { guard_exit: 0, guard_lines: ['no_changes=true'], reviewed_sha: SHA('3'), files_since_base: ['src/a.ts', TOK_LONG_PATH], files_since_prev: [TOK_LONG_PATH], rulings: 0 } }
    },
    expect: (r, c) => {
      const mp = (c.find(x => x.label === 'r2 mutation') || {}).prompt || ''
      const g1 = (c.find(x => x.label === 'r1 gate start') || {}).prompt ? SHA('2') : ''
      return r.status === 'READY_TO_PUBLISH' && mp.includes(`whose target file is in ["<path:${gitId(TOK_LONG_PATH)}>"] (a <path:ID> is a credential-shaped path withheld from this text: resolve ids locally with git -C '/lane' diff --name-only ${g1}..${SHA('3')} | while IFS= read -r p; do printf '%s %s\\n' "$(printf '%s' "$p" | git -C '/lane' hash-object --stdin | cut -c1-12)" "$p"; done | awk '`) && /done \| awk '\{ c\[\$1\]\+\+; l\[NR\] = \$0 \} END \{ for \(k in c\) if \(c\[k\] > 1\) \{ print "AMBIGUOUS " k; exit 1 \}/.test(mp)
    },
  },
  pathDotDotBlocked: { files: ['src/../../etc/hosts.ts'], secrets: ['etc/hosts'], expect: (r, c) => r.status === 'BLOCKED' && r.stopped === `BLOCKED: invalid_path:files (integration file list; <path:${gitId('src/../../etc/hosts.ts')}>: traversal; a path outside the allowlist)` && !has(c, /^r1 /) },
  pathLeadingDashBlocked: { files: ['-rf.ts'], secrets: ['-rf.ts'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files .*: option; /.test(r.stopped) },
  pathNewlineBlocked: { files: ['src/a.ts\nsrc/evil.ts'], secrets: ['evil.ts'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files .*: control; /.test(r.stopped) },
  pathAbsoluteBlocked: { files: ['/etc/hostsfile.ts'], secrets: ['hostsfile'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files .*: absolute; /.test(r.stopped) },
  pathSchemeUrlBlocked: { files: ['vendor/' + fake.auth('https', 'u', 'urlPw55', 'h.example/x.ts')], secrets: ['urlPw55'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files .*: url; /.test(r.stopped) },
  pathGateStartBlocked: {
    override(L) { if (/^r1 gate start/.test(L)) return { guard_exit: 0, guard_lines: ['no_changes=true'], reviewed_sha: SHA('1'), files_since_base: ['src/a.ts'], files_since_prev: ['src/a;b.ts'], rulings: 0 } },
    expect: (r, c) => r.status === 'BLOCKED' && /invalid_path:files_since_prev \(gate start of round 1/.test(r.stopped) && !has(c, /seat C/),
  },
  pathGuardTreeDeltaBlocked: {
    override(L, o, p) { if (L === 'ship guard scan') return SCAN(p, SHA('f'), { files_since: [], tree_delta: ['VERSION', '../escape.ts'] }) },
    secrets: ['escape.ts'], expect: (r, c) => r.status === 'BLOCKED' && r.stopped === `BLOCKED: pre-publish guard: invalid_path:tree_delta (ship guard scan; <path:${gitId('../escape.ts')}>: traversal; a path outside the allowlist)` && !r.publish,
  },
  pathShipDeltaBlocked: { deltaFiles: ['CHANGELOG.md', '-x.ts'], expect: (r, c) => r.status === 'BLOCKED' && /invalid_path:files \(\/ship delta inventory/.test(r.stopped) && !has(c, /ship delta review/) && !r.publish },
  pathPatchBlocked: { args: PATCH, patchFiles: ['src/../x.ts'], expect: (r, c) => r.status === 'BLOCKED' && /invalid_path:files \(PATCH delta files inventory; <path:[0-9a-f]{12}>: traversal; /.test(r.stopped) && !has(c, /delta review/) && !r.publish },
  // ---- round 21: Next.js App Router paths are accepted, classified by the same rules, and reach git literally ----
  nextAppPagesStayLite: { args: LITE1, wt: [], files: [NEXT[0], NEXT[1], NEXT[3]], expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'LITE' && !r.flow_upgrades.length },
  nextAppRouteSensitive: { args: LITE1, wt: [], files: [NEXT[0], NEXT[2]], expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' && r.flow_upgrades[0].why === `sensitive path(s) ${NEXT[2]}` },
  nextAppDeltaScopeExact: { codeChanged: true, deltaFiles: [...NEXT, 'VERSION', 'CHANGELOG.md'], expect: (r, c) => {
    const dp = (c.find(x => /^ship delta review/.test(x.label)) || {}).prompt || ''
    const range = (dp.match(/RANGE=([0-9a-f]{40}\.\.[0-9a-f]{40})/) || [])[1]
    return r.status === 'READY_TO_PUBLISH' && dp.includes(`Review ONLY the changes to these paths: ${JSON.stringify(NEXT)}. Diff exactly these paths as literal pathspecs, each single-quoted (a [name] is NOT a glob here): git -C /lane --literal-pathspecs diff ${range} -- ${NEXT.map(shq1).join(' ')}. The rest of the range`)
  } },
  nextLocaleScopeLiteral: { codeChanged: true, deltaFiles: ['src/app/[locale]/page.tsx', 'VERSION'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^ship delta review/) },
  nextAppPatchDelta: { args: PATCH, patchFiles: [NEXT[0], NEXT[1]], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /patch delta review/) },
  pathQuoteBlocked: { files: [`src/app/it's.tsx`], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files .*: quote; /.test(r.stopped) },
  pathDoubleQuoteBlocked: { files: ['src/app/"x".tsx'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files/.test(r.stopped) },
  pathBacktickBlocked: { files: ['src/app/`id`.tsx'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files/.test(r.stopped) },
  pathDollarBlocked: { files: ['src/app/$HOME.tsx'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files .*: shell; /.test(r.stopped) },
  pathNonAsciiBlocked: { files: ['src/caf\u00e9.ts'], expect: (r) => r.status === 'BLOCKED' && r.stopped === `BLOCKED: invalid_path:files (integration file list; <path:${gitId('src/caf\u00e9.ts')}>: non_ascii; a path outside the allowlist)` },
  pathGitQuotedBlocked: { files: ['"src/caf\\303\\251.ts"'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files .*: non_ascii; /.test(r.stopped) },
  pathSemicolonBlocked: { files: ['src/app/a;rm -rf x.tsx'], secrets: ['rm -rf'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files/.test(r.stopped) },
  pathTabBlocked: { files: ['src/app/a\tb.tsx'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files/.test(r.stopped) },
  pathGlobStarBlocked: { deltaFiles: ['CHANGELOG.md', 'src/app/*.tsx'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files \(\/ship delta inventory/.test(r.stopped) },
  pathNextDotDotBlocked: { args: PATCH, patchFiles: ['src/app/[locale]/../../x.tsx'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files \(PATCH delta files inventory; <path:[0-9a-f]{12}>: traversal; /.test(r.stopped) },
  pathNextLeadingDashBlocked: { files: ['-[locale]/page.tsx'], expect: (r) => r.status === 'BLOCKED' && /invalid_path:files/.test(r.stopped) },
  liteAuthorNotSensitive: { args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['docs/author.md', 'src/authors/list.ts', 'src/coauthor.tsx'], expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'LITE' },
  liteCriticalRunsDockerFull: { args: { flow: 'LITE', gateClass: 'critical', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['src/a.ts'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' && has(c, /^r1 docker/) },
  liteAuthSensitive: { args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['src/lib/auth.ts'], expect: (r) => r.flow === 'FULL' && /sensitive/.test(r.flow_upgrades[0].why) },
  sensitiveCamelCase: { args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['src/sessionStore.ts'], expect: (r) => r.flow === 'FULL' },
  sensitiveOAuthCamel: { args: { flow: 'LITE', waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['src/components/OAuthButton.tsx'], expect: (r) => r.flow === 'FULL' },
  sensitiveStripe: { args: PATCH, patchFiles: ['lib/stripeClient.ts'], expect: (r) => r.escalate === 'FULL' },
  // the narrowed defaults: an admin folder, a UI component or a test file alone keeps LITE / PATCH; the real thing does not
  adminUiAndTestsStayLite: { args: LITE1, wt: [], files: ['app/admin/day/day-board.tsx', 'app/admin/day/day-drag.ts', 'src/auth/session.test.ts', 'app/api/orders/route.test.ts'], expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'LITE' && !(r.flow_upgrades || []).length },
  adminUiPatchDoesNotEscalate: { args: PATCH, patchFiles: ['app/admin/day/day-board.tsx'], expect: (r) => r.status === 'READY_TO_PUBLISH' && !r.escalate },
  pricingLogicSensitive: { args: LITE1, wt: [], files: ['app/admin/day/day-board.tsx', 'lib/admin/pricing.ts'], expect: (r) => r.flow === 'FULL' && r.flow_upgrades[0].why === 'sensitive path(s) lib/admin/pricing.ts' },
  pricingOutsideAdminStaysLite: { args: LITE1, wt: [], files: ['lib/pricing.ts', 'lib/invoices/send.ts'], expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'LITE' },
  adminGuardSensitive: { args: PATCH, patchFiles: ['lib/admin/page-gates.ts'], expect: (r) => r.escalate === 'FULL' },
  tokenPathTestFileStillSensitive: { args: PATCH, patchFiles: [`src/${TOK}.test.ts`], secrets: [TOK], expect: (r) => r.escalate === 'FULL' },
  sensitiveGlobsReplaceDefaults: { args: Object.assign({}, LITE1, { sensitiveGlobs: ['**/secret-sauce/**'] }), wt: [], files: ['lib/pricing.ts', 'src/auth/session.ts'], expect: (r) => r.status === 'READY_TO_PUBLISH' && r.flow === 'LITE' },
  sensitiveGlobsMayNameTests: { args: Object.assign({}, LITE1, { sensitiveGlobs: ['**/secret-sauce/**'] }), wt: [], files: ['src/secret-sauce/x.test.ts'], expect: (r) => r.flow === 'FULL' },
  sensitiveGlobsArg: { args: { flow: 'LITE', sensitiveGlobs: ['**/secret-sauce/**'], waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], files: ['src/secret-sauce/x.ts'], expect: (r) => r.flow === 'FULL' },

  // ---- routing (Astra U:723, U:165; Fable F15) ----
  routeT3Claude: {
    args: { waves: [[{ id: 'T-C', impl: 'claude', model: 'sonnet', tier: 'T3' }]] }, wt: [],
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^build T-C \(l2 claude-opus-5-6\)/) && !c.some(x => /^build T-C/.test(x.label) && x.model === 'sonnet' && !/l2|l3/.test(x.label)) && r.incidents.some(i => i.class === 'override_refused'),
  },
  routeT3Opus55Override: {
    args: { waves: [[{ id: 'T-C', impl: 'claude', model: 'claude-opus-5-5', tier: 'T3' }]] }, wt: [],
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^build T-C \(l2 claude-opus-5-5\)/) && !r.incidents.some(i => i.class === 'override_refused'),
  },
  routeT1Opus55Override: { // low tier takes its own path (lowModel): the explicit 5.5 override is honoured there too
    args: { waves: [[{ id: 'T-A', impl: 'claude', model: 'claude-opus-5-5', tier: 'T1' }]] }, wt: [],
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.some(x => x.label === 'build T-A (claude-opus-5-5)' && x.model === 'claude-opus-5-5' && x.effort === 'high'),
  },
  routeT3L2Unavailable: {
    args: { waves: [[{ id: 'T-C', impl: 'claude', tier: 'T3' }]] }, wt: [],
    override(L) { if (/^build T-C \(l2/.test(L)) return { status: 'LANE_UNAVAILABLE', head: '', test_result: '', failure_class: 'quota' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && idx(c, /^build T-C \(l3 gpt-6-astra\)/) > idx(c, /^build T-C \(l2/),
  },
  routeT3FinalSpill: { // L2 and L3 both down: T3 lands on L1 Opus 5.6
    args: { waves: [[{ id: 'T-C', impl: 'claude', tier: 'T3' }]] }, wt: [],
    override(L) { if (/^build T-C \(l[23]/.test(L)) return { status: 'LANE_UNAVAILABLE', head: '', test_result: '', failure_class: 'quota' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && idx(c, /^build T-C \(l2 claude-opus-5-6\)/) >= 0 && idx(c, /^build T-C \(l3 gpt-6-astra\)/) > idx(c, /^build T-C \(l2/) && c.findIndex(x => /^build T-C/.test(x.label) && !/\(l[23]/.test(x.label) && x.model === 'claude-opus-5-6') > idx(c, /^build T-C \(l3/),
  },
  routeT2FinalSpill: {
    args: { waves: [[{ id: 'T-B', impl: 'codex', tier: 'T2' }]] },
    override(L) { if (/^build T-B \(l[23]/.test(L)) return { status: 'LANE_UNAVAILABLE', head: '', test_result: '', failure_class: 'quota' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && idx(c, /^build T-B \(l3 gpt-6\.1-sol\)/) >= 0 && idx(c, /^build T-B \(l2 claude-opus-5-6\)/) > idx(c, /^build T-B \(l3/) && c.findIndex(x => /^build T-B/.test(x.label) && !/\(l[23]/.test(x.label) && x.model === 'claude-opus-5-6') > idx(c, /^build T-B \(l2/),
  },
  routeT2CodexUnavailable: {
    args: { waves: [[{ id: 'T-B', impl: 'codex', model: 'gpt-6-luna', tier: 'T2' }]] },
    override(L) { if (/^build T-B \(l3/.test(L)) return { status: 'LANE_UNAVAILABLE', head: '', test_result: '', failure_class: 'quota' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^build T-B \(l3 gpt-6\.1-sol\)/) && has(c, /^build T-B \(l2 claude-opus-5-6\)/) && !has(c, /^build T-B \(L1/),
  },

  // ---- orchestration / review model overrides: only the synthesis set, refused before any dispatch ----
  synModelOpus5Refused: { args: { synModel: 'claude-opus-5' }, expect: REFUSED('synModel') },
  synModelSonnetRefused: { args: { synModel: 'sonnet' }, expect: REFUSED('synModel') },
  synModelOpus55Refused: { args: { synModel: 'claude-opus-5-5' }, expect: REFUSED('synModel') }, // 5.5: per-task override only
  synModelLookalikeRefused: { args: { synModel: 'claude-opus-5-6-preview' }, expect: REFUSED('synModel') },
  deltaModelOpus5Refused: { args: { deltaModel: 'claude-opus-5' }, expect: REFUSED('deltaModel') },
  deltaModelHaikuRefused: { args: { deltaModel: 'haiku' }, expect: REFUSED('deltaModel') },
  seatCModelArgOpus5Refused: { args: { seatCModel: 'claude-opus-5' }, expect: REFUSED('seatCModel') },
  seatCModelArgOpus55Refused: { args: { seatCModel: 'claude-opus-5-5' }, expect: REFUSED('seatCModel') }, // accepted at runtime, never dispatched
  synModelOpus56Accepted: {
    args: { synModel: 'claude-opus-5-6', synConsFrom: 1, synGateFrom: 1 },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && ['refresh U1', 'r1 consolidate', 'r1 seat C'].every(l => c.some(x => x.label === l && x.model === 'claude-opus-5-6')),
  },
  reviewModelsAccepted: { args: { synModel: 'claude-opus-4-8', deltaModel: 'claude-fable-5-1', seatCModel: 'claude-opus-4-8' }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.some(x => x.label === 'r1 seat C' && x.model === 'claude-opus-4-8') },

  // ---- T2/T3 implementation: the model that RAN is checked, not only the one requested ----
  tierT3LaneRanSonnet: { args: T3(), wt: [], override(L) { if (/^build T-C/.test(L)) return DONE_AS('claude-sonnet-5-5') }, expect: (r, c) => WRONG_MODEL('T-C')(r, c) && count(c, /^build T-C/) === 1 },
  tierT3LaneRanNothing: { args: T3(), wt: [], override(L) { if (/^build T-C/.test(L)) return DONE_AS(undefined) }, expect: WRONG_MODEL('T-C') },
  tierT3CodexRanSol: { args: { waves: [[{ id: 'T-B', impl: 'codex', tier: 'T3' }]] }, override(L) { if (/^build T-B/.test(L)) return DONE_AS('gpt-6.1-sol') }, expect: WRONG_MODEL('T-B') },
  tierT2CodexRanLuna: { args: T2X, override(L) { if (/^build T-B/.test(L)) return DONE_AS('gpt-6-luna') }, expect: WRONG_MODEL('T-B') },
  tierT2CodexRanAstra: { args: T2X, override(L) { if (/^build T-B/.test(L)) return DONE_AS('gpt-6-astra') }, expect: (r) => r.status === 'READY_TO_PUBLISH' },
  tierT2LaneRanOtherVendor: { args: T2X, override(L) { if (/^build T-B/.test(L)) return DONE_AS('claude-opus-5-6') }, expect: WRONG_MODEL('T-B') },
  tierT3L1RanHaiku: { // the last spillover is in-session: a coerced L1 dispatch is caught too, and is asked for its own id
    args: T3(), wt: [],
    override(L) { if (/^build T-C \(l[23]/.test(L)) return { status: 'LANE_UNAVAILABLE', head: '', test_result: '', failure_class: 'quota' }; if (/^build T-C \(L1/.test(L)) return DONE_AS('claude-haiku-5-5') },
    expect: (r, c) => WRONG_MODEL('T-C')(r, c) && /actual_model = the literal model id you are running as/.test(c.find(x => /^build T-C \(L1/.test(x.label)).prompt),
  },
  tierT3RanOpus55Unasked: { args: T3(), wt: [], override(L) { if (/^build T-C/.test(L)) return DONE_AS('claude-opus-5-5') }, expect: WRONG_MODEL('T-C') }, // 5.5 only when the task asked for it (routeT3Opus55Override)
  tierT3RanOpus5: { args: T3(), wt: [], override(L) { if (/^build T-C/.test(L)) return DONE_AS('claude-opus-5') }, expect: WRONG_MODEL('T-C') },
  tierT3RanDatedOpus56: { args: T3(), wt: [], override(L) { if (/^build T-C/.test(L)) return DONE_AS('claude-opus-5-6-20261001') }, expect: (r) => r.status === 'READY_TO_PUBLISH' },
  tierT1ModelUnchecked: { args: { waves: [[{ id: 'T-A', impl: 'claude', tier: 'T1' }]] }, wt: [], override(L) { if (/^build T-A/.test(L)) return DONE_AS('') }, expect: (r) => r.status === 'READY_TO_PUBLISH' && !r.incidents.some(i => i.class === 'model_below_tier') },
  tierT3RanOpus56LongContext: { args: T3(), wt: [], override(L) { if (/^build T-C/.test(L)) return DONE_AS('claude-opus-5-6[1m]') }, expect: (r) => r.status === 'READY_TO_PUBLISH' },
  seatCRanFable52: { args: {}, override: SEATC_RAN('claude-fable-5-2'), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.filter(x => /seat C$/.test(x.label)).length === 1 }, // what the `fable` alias names since 2026-12-22
  seatCRanUnlistedFable: { args: {}, override: SEATC_RAN('claude-fable-5-9'), expect: (r) => r.status === 'BLOCKED' && /seat_c INVALID/.test(r.stopped) }, // exact list: a new version needs the operator's yes
  fable52ArgsAccepted: { args: { synModel: 'claude-fable-5-2', deltaModel: 'claude-fable-5-2', seatCModel: 'claude-fable-5-2' }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.some(x => x.label === 'r1 seat C' && x.model === 'claude-fable-5-2') },
  tierT3AskedFableRanNewer: { args: T3({ model: 'fable' }), wt: [], override: L1_ONLY('claude-fable-5-9'), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && c.find(x => /^build T-C \(L1/.test(x.label)).model === 'fable' }, // the alias moves to newer versions
  tierT3RanFableLookalike: { args: T3({ model: 'fable' }), wt: [], override: L1_ONLY('claude-fable-mini'), expect: WRONG_MODEL('T-C') },
  tierT1CodexModelUnchecked: { args: { waves: [[{ id: 'T-B', impl: 'codex', tier: 'T1' }]] }, override(L) { if (/^build T-B/.test(L)) return DONE_AS('') }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^build T-B \(l3/) && !r.incidents.some(i => i.class === 'model_below_tier') },
  tierModelFieldRequired: { // the schema itself makes a T2/T3 envelope name its model (L3 wrapper and L1), and leaves T0/T1 alone
    override(L) { if (/^build T-B \(l[23]/.test(L)) return { status: 'LANE_UNAVAILABLE', head: '', test_result: '', failure_class: 'quota' } },
    expect: (r, c) => { const req = re => c.find(x => re.test(x.label)).required.includes('actual_model'); return r.status === 'READY_TO_PUBLISH' && req(/^build T-B \(l3/) && req(/^build T-B \(L1/) && !req(/^build T-A/) },
  },
  tierFixRanSonnet: { // a T2 owner's fix is an implementation too
    override(L) { if (/^r1 consolidate/.test(L)) return Object.assign({}, CONS_P1, { fixes: [{ owner: 'T-B', item: 'fix bug', severity: 'P1', checks: [{ name: 'unit', command: 'bun test a' }] }] }); if (/^fix-r1 T-B/.test(L)) return DONE_AS('claude-sonnet-5-5') },
    expect: (r, c) => /fix r1 owner T-B not DONE \(model_below_tier\)/.test(r.stopped) && !has(c, /^r2 /),
  },

  // ---- mid-milestone meter, resume base ----
  meterMidWave: {
    args: { waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }], [{ id: 'T-D', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], waveProd: 2600, prod: 2600,
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !has(c, /^build T-D/) && r.integ && r.integ.meter_stop && r.integ.meter_stop.after_wave === 1
      && has(c, /^state: Build: meter stop after wave 1/) && /deferred_tasks/.test(c.find(x => /^state: Build: meter stop/.test(x.label)).prompt)
      && !c.some(x => /^(integrate|r1 seat C|r1 seat X|r1 consolidate|r1 mutation|r1 docker)/.test(x.label) && /T-D/.test(x.prompt)),
  },
  meterMidWaveDeferStateFail: {
    args: { waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }], [{ id: 'T-D', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], waveProd: 2600,
    override(L) { if (/^state: Build: meter stop/.test(L)) return null },
    expect: (r, c) => r.status === 'BLOCKED' && !has(c, /^integrate/),
  },
  meterGitErrorWave: {
    args: { waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }], [{ id: 'T-D', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [],
    override(L) { if (/wave 1 meter/.test(L)) return { prod_loc: -1, test_loc: -1, line: 'SHIP_METER FAIL: git error' } },
    expect: (r, c) => /meter failed/.test(r.stopped) && !has(c, /^build T-D/),
  },
  meterGitErrorIntegrate: { override(L) { if (/^integrate/.test(L)) return { status: 'GREEN', prod_loc: -1, test_loc: -1, linear: true, files: [] } }, expect: (r, c) => /SHIP_METER STOP/.test(r.stopped) && !has(c, /seat/) },
  routeT3CodexSol: { args: { waves: [[{ id: 'T-B', impl: 'codex', model: 'gpt-6.1-sol', tier: 'T3' }]] }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^build T-B \(l3 gpt-6-astra\)/) && !has(c, /^build T-B \(l3 gpt-6\.1-sol/) && r.incidents.some(i => i.class === 'override_refused') },
  routeT1CodexLuna: { args: { waves: [[{ id: 'T-B', impl: 'codex', model: 'gpt-6-luna', tier: 'T1' }]] }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^build T-B \(l3 gpt-6\.1-sol\)/) && !c.some(x => /luna/.test(x.label)) },
  meterBroken: {
    args: { waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }], [{ id: 'T-D', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [],
    override(L) { if (/wave 1 meter/.test(L)) return null },
    expect: (r, c) => /meter failed/.test(r.stopped) && !has(c, /^build T-D/),
  },
  meterLinearFalse: { prod: 2700, linear: false, expect: (r) => /not linear/.test(r.stopped) },
  waveBaseMismatch: {
    override(L) { if (/^wave 1 base/.test(L)) return { head: SHA('a'), worktrees: [{ task: 'u1-T-B', path: '/run/wt/u1-T-B', branch: 'b', base_sha: SHA('5') }] } },
    expect: (r, c) => r.status === 'BLOCKED' && /base mismatch/.test(r.stopped) && !has(c, /^build/),
  },
  // ---- the one full-suite run (Integrate) ----
  suiteSharded: {
    args: DB_ARGS,
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && entryOf(c, /^integrate/, 'full suite').command === '~/.claude/skills/gstack/bin/gstack-suite-shards run --runner /tools/privtest.sh --db-prefix ab_u1_full --worktree /lane --shards 4 --out "$GSTACK_CHECK_OUT/suite"' && c.filter(x => /gstack-suite-shards/.test(x.prompt)).length === 1,
  },
  suitePlain: { expect: (r, c) => { const s = specOf(intPrompt(c)); return s[s.length - 1].id === 'full suite' && s[s.length - 1].command === 'bun run test' } },
  suiteRouting: {
    override: REFRESHED(...WIDE),
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && beforeIntegrate(c).length >= 3 && !beforeIntegrate(c).some(x => /whole-by|whole-no|bin\/everything|vitest run/.test(x.prompt)) && beforeIntegrate(c).every(x => /Do not run the whole test suite here/.test(x.prompt))
      && specOf(intPrompt(c)).filter(e => e.command === 'bun run test').length === 1 && entryOf(c, /^integrate/, /T-A: whole-by-scope$/).command === 'bin/everything' && entryOf(c, /^integrate/, /T-A: whole-no-scope$/).command === 'npx vitest run' && !has(c, /^esc-/),
  },
  suiteRoutingLiteDemand: { args: LITE1, wt: [], prod: 100, files: ['src/x.ts'], override: REFRESHED(WIDE[0]), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.flow === 'LITE' && !!entryOf(c, /^integrate/, 'full suite').command && late(c).length === 0 },
  // every demand of another configuration is an entry of its own; only exactly the default suite is the sharded run
  suiteOwnFailed: RED({ override: REFRESHED(WIDE[0]), exit: id => (/whole-by-scope/.test(id) ? 1 : 0), why: /failed check\(s\): suite 1 T-A: whole-by-scope/ }),
  suiteOwnWithPrivtest: { args: DB_ARGS, override: REFRESHED(...WIDE), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && specOf(intPrompt(c)).filter(e => /^suite /.test(e.id)).map(e => e.command).join() === 'bin/everything' },
  suiteOptionsAreOwn: {
    args: DB_ARGS, override: REFRESHED(...['npx vitest run --coverage', 'npx vitest run --workspace w.ts', 'npx vitest run --config other.ts', 'bun run test:all', '/tools/privtest.sh @DB@ @WT@ shards 4'].map((command, i) => ({ name: `w${i}`, command, scope: 'full_suite' }))),
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && specOf(intPrompt(c)).filter(e => /^suite /.test(e.id)).map(e => e.id.slice(-2)).join() === 'w0,w1,w2,w3',
  },
  // a demand of a task the meter stop deferred is not owed by this unit
  suiteRoutingDeferredTask: {
    args: { flow: 'LITE', liteLocCap: 5000, waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }], [{ id: 'T-D', impl: 'claude', model: 'haiku', tier: 'T1' }]] }, wt: [], waveProd: 2600, prod: 100, files: ['src/x.ts'],
    override(L) { if (L.startsWith('refresh')) { const r = T_A(); r.tasks[1] = { id: 'T-D', named_checks: [WIDE[0]] }; return r } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !entryOf(c, /^integrate/, 'full suite').id,
  },
  suiteRefreshBaseline: { expect: (r, c) => { const p = c.find(x => /^refresh/.test(x.label)).prompt; return /Do not run the full suite for it/.test(p) && /CI on 0{40} is the wider evidence/.test(p) && /full_suite when the command runs the whole test suite/.test(p) } },
  suiteLiteTargeted: { args: LITE1, wt: [], prod: 100, files: ['src/x.ts'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.flow === 'LITE' && !entryOf(c, /^integrate/, 'full suite').id && /tests of touched modules/.test(intPrompt(c)) && late(c).length === 0 },
  suiteFixDrops: { // a finding's whole-suite check is left to CI, its targeted ones are proven
    override(L) { if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-A', item: 'fix x', severity: 'P1', checks: [{ name: 'race', command: 'bun test race' }, { name: 'whole', command: 'bun run test' }] }) },
    expect: (r, c) => { const cmds = specOf(promptOf(c, /^fix/)).map(e => e.command); return r.status === 'READY_TO_PUBLISH' && cmds.includes('bun test race') && !cmds.includes('bun run test') && r.incidents.some(i => /full-suite check\(s\) not run in a fix round.*whole/.test(i.note || '')) },
  },
  suiteFixOrderedKept: { args: FIXCMD('bun run test').args, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && entryOf(c, /^fix/, /race$/).command === 'bun run test' },
  // concurrency suites: once while building, 5x at Integrate and in fixes, not again by the round-1 probe
  concurrencyRepeats: {
    override(L) { if (L.startsWith('refresh')) return T_A({ name: 'race', command: 'bun test race', concurrency: true }); if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-A', item: 'fix race', severity: 'P1', mutants: ['m9'], checks: [{ name: 'unit', command: 'bun test a' }] }) },
    expect: (r, c) => {
      const times = re => specOf(promptOf(c, re)).filter(e => e.command === 'bun test race')
      return r.status === 'READY_TO_PUBLISH' && beforeIntegrate(c).every(x => /run once here/.test(x.prompt)) && times(/^integrate/).length === 5 && new Set(times(/^integrate/).map(e => e.id)).size === 5 && times(/^fix-r1/).length === 5 && !has(c, /^esc-/)
        && /Integrate already ran the concurrency suites/.test(promptOf(c, /^r1 mutation/)) && /5x only when a file/.test(promptOf(c, /^r2 mutation/))
    },
  },
  refreshShort: {
    args: { briefsAt: BRIEFS_AT },
    expect: (r, c) => {
      const e = promptOf(c, /^briefs unchanged/), p = promptOf(c, /^refresh/)
      return r.status === 'READY_TO_PUBLISH' && refreshes(c) === 'short' && cwdOf(e) === '/lane' && c.find(x => /^refresh/.test(x.label)).effort === 'medium'
        && JSON.stringify(specOf(e).map(x => x.command)) === JSON.stringify([`test "$(git hash-object --no-filters /b/T-A.md)" = ${SHA('7')}`, `test "$(git hash-object --no-filters /b/T-B.md)" = ${SHA('8')}`])
        && [/list its NAMED CHECKS/, /runs from t/, /project: /, /mutation targets/, /file-disjoint/, /Baseline at 0{40}: GREEN when/, /-brief-refresh\.md/, /do not edit them/, /Check that the briefs agree/].every(x => x.test(p))
        && entryOf(c, /^integrate/, /T-A: unit$/).command === 'bun test a'
    },
  },
  refreshNoRecord: { expect: (r, c) => refreshes(c) === 'full' && !has(c, /^briefs unchanged/) && c.find(x => /^refresh/.test(x.label)).effort === 'high' },
  refreshOtherBase: STILL_FULL({ ...BRIEFS_AT, base: SHA('9') }, false),
  refreshShortBase: STILL_FULL({ ...BRIEFS_AT, base: '0000000' }, false),
  refreshNoBase: STILL_FULL({ blobs: BRIEFS_AT.blobs }, false),
  refreshBriefNotRecorded: STILL_FULL({ base: SHA('0'), blobs: { 'T-A': SHA('7') } }, false),
  refreshBadBlob: STILL_FULL({ base: SHA('0'), blobs: { ...BRIEFS_AT.blobs, 'T-B': 'x; true' } }, false),
  refreshRecordIsText: STILL_FULL('unchanged', false),
  refreshBriefChanged: STILL_FULL(BRIEFS_AT, true, { exit: (id, L) => (/^briefs/.test(L) && /T-B/.test(id) ? 1 : 0) }),
  refreshLaneElsewhere: STILL_FULL(BRIEFS_AT, true, { damage: (L, r) => (/^briefs/.test(L) ? { ...r, head_before: SHA('4'), head_after: SHA('4') } : undefined) }),
  refreshProofPartial: STILL_FULL(BRIEFS_AT, true, { damage: (L, r) => (/^briefs/.test(L) ? { ...r, entries: r.entries.slice(0, 1) } : undefined) }),
  refreshProofDead: STILL_FULL(BRIEFS_AT, true, { override(L) { if (/^briefs unchanged/.test(L)) return null } }),
  // any doubt the short refresh reports is settled by the full one, not by stopping the unit
  refreshShortBlocked: SHORT_THEN_FULL({ status: 'BLOCKED' }),
  refreshShortNotDisjoint: SHORT_THEN_FULL({ disjoint: false }),
  refreshShortNoDisjoint: SHORT_THEN_FULL({ disjoint: undefined }),
  refreshShortBaseline: SHORT_THEN_FULL({ baseline: 'UNKNOWN' }),
  refreshShortIssue: SHORT_THEN_FULL({ open_issues: ['a path in T-A is gone'] }),
  refreshShortBadCheck: SHORT_THEN_FULL({ project: { ...PROJECT, test_file_command: 'bun test' } }),
  refreshShortTaskMissing: { args: { briefsAt: BRIEFS_AT }, override(L) { if (/^refresh .*\(short\)/.test(L)) return { ...T_A(), tasks: [] } }, expect: (r, c) => refreshes(c) === 'short,full' },
  refreshShortLeavesNothing: { // a task the full refresh does not list keeps no check of the rejected short one
    args: { briefsAt: BRIEFS_AT }, override(L) { if (/^refresh/.test(L)) { const t = T_A(), short = /short/.test(L); t.tasks = short ? [t.tasks[0], { id: 'T-B', named_checks: [{ name: 'stale', command: 'bun test stale' }] }] : [t.tasks[0]]; return { ...t, ...(short ? { status: 'BLOCKED' } : {}) } } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && refreshes(c) === 'short,full' && !/bun test stale/.test(intPrompt(c)),
  },
  refreshFullStillStops: { args: { briefsAt: BRIEFS_AT }, override(L) { if (L.startsWith('refresh')) return { ...T_A(), baseline: 'RED' } }, expect: (r, c) => r.status === 'STOPPED' && /baseline RED/.test(r.stopped) && refreshes(c) === 'short,full' },
  refreshPrebuilt: { args: { prebuilt: 'yes', waves: [], briefsAt: BRIEFS_AT }, wt: [], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !has(c, /^briefs unchanged|^refresh/) },
  // the mutation probe: a worktree and a database of its own, in flight with the reviewers, never in the lane
  mutationOwnWorktree: {
    args: DB_ARGS, needs: L => (L === 'r1 mutation' ? /^r1 seat C/ : /^r1 seat C/.test(L) ? /^r1 mutation$/ : null),
    expect: (r, c) => {
      const p = promptOf(c, /^r1 mutation$/), w = promptOf(c, /^r1 mutation worktree/), wt = '/run/wt/mut-r1-u1'
      return r.status === 'READY_TO_PUBLISH' && r.final.verdict === 'CLEAN' && p.includes(`worktree add --run-dir /run --task mut-r1-u1 --base ${SHA('2')} --detach --repo /repo`) && p.includes(`/tools/privtest.sh ab_u1_gate ${wt} `)
        && p.includes(`git -C ${wt} --literal-pathspecs checkout`) && p.includes(`Worktree ${wt} (detached) at ${SHA('2')}`) && !/(?:in|Worktree|git -C) \/lane\b/.test(p.replace(/resolve ids locally with .*?; refer/g, ''))
        && cwdOf(w) === wt && specOf(w).map(e => e.command).join() === 'bun run typecheck,bun test a' && w.indexOf('SPEC [') < w.indexOf('worktree rm --run-dir /run --task mut-r1-u1 --force')
        && w.includes(`If ${wt} does not exist`) && [p, w].every(x => /install the project's dependencies there without changing a tracked file/.test(x))
        && c.findIndex(x => x.label === 'r1 mutation') < c.findIndex(x => /^r1 seat X/.test(x.label)) /* a gateAttempt resume re-runs what comes after Seat X */ && !c.some(x => x.label !== 'r1 mutation' && !/^r1 mutation worktree/.test(x.label) && x.prompt.includes('mut-r1-u1'))
    },
  },
  // dead: ABSENT as before, never a pass; the worktree still goes, and nothing is proven for it
  mutationDead: { override(L) { if (L === 'r1 mutation') return null }, expect: (r, c) => r.status !== 'READY_TO_PUBLISH' && /DEGRADED/.test(r.stopped) && r.final.members_present.mutation === 'ABSENT' && /worktree rm/.test(promptOf(c, /^r1 mutation worktree/)) && !specOf(promptOf(c, /^r1 mutation worktree/)) && /died; not a probe result/.test(promptOf(c, /^r1 consolidate/)) },
  // a PASS counts only with the receipt of the named checks in that worktree: else "killed" may mean "could not start"
  mutationNoReceipt: MUT_UNPROVEN(() => null, /no receipt|did not answer|error/),
  mutationChecksFailThere: { ...MUT_UNPROVEN(undefined, /failed check\(s\): 2 unit/), exit: (id, L) => (/mutation worktree/.test(L) && /unit/.test(id) ? 1 : 0) },
  mutationLeftDirty: { ...MUT_UNPROVEN(undefined, /tree was not clean/), damage: (L, r) => (/mutation worktree/.test(L) ? { ...r, clean_before: false } : undefined) },
  mutationProvenInLane: { ...MUT_UNPROVEN(undefined, /another worktree/), damage: (L, r) => (/mutation worktree/.test(L) ? { ...r, cwd: '/lane' } : undefined) },
  mutationProvenElsewhere: { ...MUT_UNPROVEN(undefined, /not about the head/), damage: (L, r) => (/mutation worktree/.test(L) ? { ...r, head_before: SHA('0'), head_after: SHA('0') } : undefined) },
  // a survivor is never weakened into ABSENT by a missing receipt; its worktree goes too
  mutationSurvivorKept: {
    override(L) { if (L === 'r1 mutation') return { member: 'mutation', status: 'PRESENT', verdict: 'FAIL', p1: ['m1 survived'], mutants: [{ name: 'm1', killed: false, brief_named: true }] }; if (/^r1 mutation worktree/.test(L)) return null; if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-A', item: 'kill m1', severity: 'P1', mutants: ['m1'], checks: [{ name: 'unit', command: 'bun test a' }] }) },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && /"verdict":"FAIL"/.test(promptOf(c, /^r1 consolidate/)) && has(c, /^fix-r1/) && /mut-r2-u1/.test(promptOf(c, /^r2 mutation$/)) && /worktree rm .*mut-r1-u1/.test(promptOf(c, /^r1 mutation worktree/)) && !specOf(promptOf(c, /^r1 mutation worktree/)),
  },
  mutationDeadOwedInFull: { // round 1's full probe died: round 2 owes the full one, not a scoped one
    override(L) { if (L === 'r1 mutation') return null; if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-A', item: 'x', severity: 'P1', mutants: ['m1'], checks: [{ name: 'unit', command: 'bun test a' }] }) },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && /Round probe per SECTION F/.test(promptOf(c, /^r2 mutation$/)),
  },
  mutationScopedEmpty: { // nothing to probe: no worktree is made, so none is removed
    override(L) { if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-A', item: 'x', severity: 'P1', mutants: [], checks: [{ name: 'unit', command: 'bun test a' }] }); if (L === 'r2 mutation') return { member: 'mutation', status: 'PRESENT', verdict: 'SKIPPED' } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && /empty, return status PRESENT, verdict SKIPPED, and create nothing/.test(promptOf(c, /^r2 mutation$/)) && !/"mutation"/.test(promptOf(c, /^r2 consolidate/).split('Carried members')[0]) && wordsOf(c, /^r2 mutation$/, 'verdict').includes('SKIPPED') && !has(c, /^r2 mutation worktree/),
  },
  mutationStopsWithSeatX: { args: { gateClass: 'critical' }, override(L) { if (/seat X/.test(L)) return { member: 'seat_x', status: 'ABSENT', verdict: 'ABSENT', class: 'quota', reset_at: 'x' } }, expect: (r, c) => r.status === 'BLOCKED' && /critical gate requires/.test(r.stopped) && /worktree rm/.test(promptOf(c, /^r1 mutation worktree/)) },
  mutationPrebuiltProof: { args: { prebuilt: 'yes', waves: [] }, wt: [], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && specOf(promptOf(c, /^r1 mutation worktree/)).map(e => e.command).join() === 'bun run typecheck,bun run lint' },
  // a check command copied from the probe's report names its worktree: placed like any other checkout
  mutationPathInFixCheck: { override(L) { if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-A', item: 'x', severity: 'P1', mutants: ['m1'], checks: [{ name: 'cfg', command: 'bun test --cwd /run/wt/mut-r1-u1 a' }] }) }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && entryOf(c, /^fix-r1/, /cfg$/).command === 'bun test --cwd /lane a' },
  concurrencyOneRepeatFails: RED({ override: REFRESHED({ name: 'race', command: 'bun test race', concurrency: true }), exit: id => (/race \(repeat 4\)/.test(id) ? 1 : 0), why: /race \(repeat 4\)/ }),
  // ---- who ran a check: coder and wrapper while building; everything after that is proven by a receipt ----
  checksSplitBuild: {
    expect: (r, c) => { const p = promptOf(c, /^build T-B \(l3/); return r.status === 'READY_TO_PUBLISH' && /End with a CHECKS block/.test(p) && /source "coder"/.test(p) && /not reported, NOT_RUN, non-zero, a different command, database-backed/.test(p) && !/PROOF RUN/.test(p) },
  },
  checksFixWhole: { // the wrapper commits first, then runs the spec itself
    override(L) { if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-B', item: 'fix x', severity: 'P1', checks: [{ name: 'race', command: 'bun test race' }] }) },
    expect: (r, c) => { const p = promptOf(c, /^fix.* T-B \(l3/); return r.status === 'READY_TO_PUBLISH' && /whatever the coder reports/.test(p) && !/CHECKS block|source "coder"/.test(p) && entryOf(c, /^fix.* T-B \(l3/, /race$/).command === 'bun test race' },
  },
  checksFixNoReceipt: { // a coder's word, or a list of passed checks, is not a receipt
    args: Object.assign({}, PATCH, { waves: [[{ id: 'T-A', impl: 'codex', tier: 'T2' }]] }),
    override(L) { if (/^(fix|esc)/.test(L)) return { status: 'DONE', head: SHA('2'), test_result: 'pass', actual_model: ranModel(L, {}) || 'claude-sonnet-5-6', receipt: null, checks: [{ name: 'unit', command: 'bun test a', exit_code: 0, source: 'coder' }] } },
    expect: r => r.status === 'STOPPED' && /no receipt of the checks/.test(r.stopped),
  },
  checksEscalationProves: {
    override(L) { if (/^build T-A/.test(L)) return { status: 'DONE', head: SHA('b'), test_result: 'pass', checks: [] } },
    expect: (r, c) => { const s = specOf(promptOf(c, /^esc-Build T-A/)); return r.status === 'READY_TO_PUBLISH' && s.map(e => e.command).join() === 'bun run typecheck,bun run lint,bun test a' },
  },
  checksEscalationUnproven: {
    override(L) { if (/^build T-A/.test(L)) return { status: 'DONE', head: SHA('b'), test_result: 'pass', checks: [] } }, damage: on(/^esc-Build/, x => { x.entries[1].exit_code = 1 }),
    expect: (r, c) => r.status === 'STOPPED' && /wave 1 not DONE: T-A/.test(r.stopped) && !has(c, /^merge wave/),
  },
  checksIntegrateSpec: { expect: (r, c) => { const p = intPrompt(c), s = specOf(p); return s.map(e => e.command).join() === 'bun run typecheck,bun run lint,bun test a,bun run test' && new Set(s.map(e => e.id)).size === s.length && /gstack-check-run --spec "\$D\/spec\.json" --cwd \/lane --out "\$D\/run"/.test(p) } },
  checksIntegrateOrder: { expect: (r, c) => { const p = intPrompt(c), at = t => p.indexOf(t); return at('codegen step') > 0 && at('codegen step') < at('commit seam fixes via') && at('commit seam fixes via') < at('Size meter') && at('Size meter') < at('PROOF RUN: the last thing') && /Any edit or commit afterwards makes the receipt worthless/.test(p) } },
  checksIntegrateNoChecks: { args: { ...LITE1, prebuilt: 'yes', waves: [] }, wt: [], prod: 100, files: ['src/x.ts'], override(L) { if (/^project checks/.test(L)) return { ...PROJECT, checks: [] } }, expect: (r, c) => r.status === 'STOPPED' && /^nothing can prove this unit: .*typecheck or lint.*flow FULL/.test(r.stopped) && !has(c, /^integrate/) },
  checksPrebuiltProject: { args: { prebuilt: 'yes', waves: [] }, wt: [], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && count(c, /^project checks/) === 1 && specOf(intPrompt(c)).map(e => e.command).join() === 'bun run typecheck,bun run lint,bun run test' },
  checksProjectDead: { args: { prebuilt: 'yes', waves: [] }, wt: [], override(L) { if (/^project checks/.test(L)) return null }, expect: r => r.status === 'BLOCKED' && /commands could not be read/.test(r.stopped) },
  // ---- the receipt is compared by plain equality; each difference alone is no proof ----
  receiptNone: RED({ damage: on(/^integrate/, x => { x.entries = [] }), why: /no receipt/ }),
  receiptFailed: RED({ exit: id => (/T-A: unit/.test(id) ? 1 : 0), why: /failed check\(s\): 3 T-A: unit$/ }),
  receiptMissingEntry: RED({ damage: on(/^integrate/, x => { x.entries.splice(2, 1) }), why: /exactly the commands/ }),
  receiptExtraEntry: RED({ damage: on(/^integrate/, x => { x.entries.push({ ...x.entries[0], id: 'more' }) }), why: /exactly the commands/ }),
  receiptOtherId: RED({ damage: on(/^integrate/, x => { x.entries[2].id = 'T-A: unit' }), why: /exactly the commands/ }),
  receiptHidesExit: RED({ damage: on(/^integrate/, x => { x.entries[2].command += '; echo $?' }), why: /exactly the commands/ }),
  receiptOtherFile: RED({ damage: on(/^integrate/, x => { x.entries[2].command = 'bun test b' }), why: /exactly the commands/ }),
  receiptOtherOrder: RED({ damage: on(/^integrate/, x => { x.entries.reverse() }), why: /exactly the commands/ }),
  receiptOtherTree: RED({ damage: on(/^integrate/, x => { x.cwd = '/repo' }), why: /another worktree/ }),
  receiptOldHead: RED({ damage: on(/^integrate/, x => { x.head_before = SHA('9') }), why: /not about the head/ }),
  receiptCommittedDuring: RED({ damage: on(/^integrate/, x => { x.head_after = SHA('9') }), why: /not about the head/ }),
  receiptOtherHead: RED({ damage: on(/^integrate/, x => { x.head_before = x.head_after = SHA('9') }), why: /not about the head/ }),
  receiptShortHead: RED({ suite: { head: '2222222' }, damage: on(/^integrate/, x => { x.head_before = x.head_after = '2222222' }), why: /not about the head/ }),
  receiptDirtyBefore: RED({ damage: on(/^integrate/, x => { x.clean_before = false }), why: /not clean/ }),
  receiptDirtyAfter: RED({ damage: on(/^integrate/, x => { x.clean_after = false }), why: /not clean/ }),
  receiptNoExit: RED({ damage: on(/^integrate/, x => { x.entries[2].exit_code = undefined }), why: /lacks an exit code/ }),
  receiptTextExit: RED({ damage: on(/^integrate/, x => { x.entries[2].exit_code = '0' }), why: /lacks an exit code/ }),
  // the head that goes to a gate or into a packet is the one the receipt is about
  headMovedBeforeGate: { override(L) { if (L === 'r1 gate start') return { guard_exit: 0, guard_lines: [], reviewed_sha: SHA('9'), files_since_base: ['src/a.ts'], files_since_prev: ['src/a.ts'], rulings: 0 } }, expect: (r, c) => r.status === 'BLOCKED' && /not at 2{40} the checks passed on/.test(r.stopped) && !has(c, /^r1 seat/) },
  headMovedAfterP2: { override(L) { if (/r1 consolidate/.test(L)) return Object.assign({}, CONS_CLEAN, { fixes: [{ owner: 'T-A', item: 'rename', severity: 'P2', checks: [] }] }); if (/delta head/.test(L)) return { head: SHA('9'), files: ['src/a.ts'] } }, expect: r => r.status === 'BLOCKED' && /the checks passed on/.test(r.stopped) },
  headMovedPatch: { args: PATCH, override(L) { if (L === 'PATCH delta files') return { head: SHA('9'), files: ['src/a.ts'] } }, expect: r => r.status === 'BLOCKED' && /the checks passed on/.test(r.stopped) && !r.publish },
  // ---- commands are location-free: known checkouts become the token, everything else stops the unit at refresh ----
  placeLane: PLACED('bun test /lane/test/a.test.ts', undefined, 'bun test /lane/test/a.test.ts'),
  placeTaskWorktree: PLACED('bun test /run/wt/u1-T-A/test/a.test.ts', undefined, 'bun test /lane/test/a.test.ts'),
  placeRunner: PLACED('/tools/privtest.sh @DB@ @WT@ run test/a.test.ts', DB_ARGS, '/tools/privtest.sh ab_u1 /lane run test/a.test.ts'),
  placeCd: NOPLACE('cd test && bun test a', /it changes directory/),
  placeRunDir: NOPLACE('bun test /run/other/a.test.ts', /run or repository path/),
  placeRepo: NOPLACE('bun test /repo/test/a.test.ts', /run or repository path/),
  placeOtherTask: NOPLACE('bun test /run/wt/u1-T-A2/a.test.ts', /run or repository path/), // T-A's path is not a prefix match
  placeEmpty: NOPLACE(' ', /it has no command/),
  placeLiteralDb: NOPLACE('/tools/privtest.sh ab_u1 @WT@ run test/a.test.ts', /private runner without/, DB_ARGS),
  placeNoWorktree: NOPLACE('/tools/privtest.sh @DB@ . run test/a.test.ts', /private runner without/, DB_ARGS),
  placeProject: { override(L) { if (L.startsWith('refresh')) return { ...T_A(), project: { ...PROJECT, checks: [{ name: 'tc', command: 'cd /x && tsc' }] } } }, expect: r => r.status === 'STOPPED' && /project check "tc": it changes directory/.test(r.stopped) },
  placeNoSuiteCommand: { override(L) { if (L.startsWith('refresh')) return { ...T_A(), project: { ...PROJECT, full_suite_command: '' } } }, expect: r => r.status === 'STOPPED' && /full_suite_command: it has no command/.test(r.stopped) },
  placeNoFileToken: { override(L) { if (L.startsWith('refresh')) return { ...T_A(), project: { ...PROJECT, test_file_command: 'bun test' } } }, expect: r => r.status === 'STOPPED' && /test_file_command: it needs @FILE@ as a word of its own/.test(r.stopped) },
  placeFileQuoted: NOFILE("bash -c 'bun test @FILE@ --bail'"),
  placeFileInWord: NOFILE('bun test --file=@FILE@'),
  placeHiddenOr: NOPLACE('false || true', HIDES),
  placeHiddenBackground: NOPLACE('false & wait', HIDES),
  placeHiddenAndList: NOPLACE('false && true; true', HIDES),
  placeHiddenAndLines: NOPLACE('false && true\ntrue', HIDES),
  placeAndAllowed: PLACED('bun run gen && bun test a 2>&1 | cat', undefined, 'bun run gen && bun test a 2>&1 | cat'),
  placeUrl: NOPLACE('DATABASE_URL=postgres://localhost/app bun test a', /it contains a URL or credential-shaped text: put it in a script/),
  placeUserAtHost: NOPLACE('deploy-check me:pw@db.internal', /it contains a URL or credential-shaped text/),
  placeUrlInArgs: { args: { ...PATCH, extraFixes: [{ owner: 'T-A', item: 'x', checks: [{ name: 'db', command: 'psql postgres://localhost/app' }] }] }, expect: (r, c) => r.status === 'STOPPED' && /it contains a URL or credential-shaped text/.test(r.stopped) && !has(c, /^fix/) }, // args are never scrubbed
  suiteScrubbedCommand: RED({ ...FLAKY(APART), suite: { suite_failing: ['test/a@b:'] }, exit: codes({ 'full suite': 1 }), why: /could not be run alone: .*no receipt can show/ }), // only the quote after it makes it look like user@host:x
  placeAtSegment: PLACED('bun test src/app/@modal/page.test.ts', undefined, 'bun test src/app/@modal/page.test.ts'),
  suiteAtSegment: PASSES({ ...OLD(1, 0, { suite: { suite_failing: ['src/app/@modal/page.test.ts'], suite_control: 'src/app/@side/ok.test.ts' } }), exit: id => (/^(full suite|alone|at base)/.test(id) ? 1 : 0) }),
  placeSemicolon: NOPLACE('bun run gen; bun test a', HIDES),
  placeTwoLines: NOPLACE('bun run gen\nbun test a', HIDES),
  placeSetPlusE: NOPLACE('set +e; bun test a; true', HIDES),
  placeInnerNot: NOPLACE('bun run gen && ! grep -r todo src', HIDES),
  placeLeadingNot: PLACED('! grep -r todo src', undefined, '! grep -r todo src'),
  placeBuildFilled: { args: DB_ARGS, override: REFRESHED({ name: 'db', command: '/tools/privtest.sh @DB@ @WT@ run a' }), expect: (r, c) => /\/tools\/privtest\.sh ab_u1_ta \/lane run a/.test(promptOf(c, /^build T-A/)) && !/Named checks: [^\n]*@DB@/.test(promptOf(c, /^build T-A/)) },
  placeRuleTold: { override(L) { if (/r1 consolidate/.test(L)) return CONS_P1 }, expect: (r, c) => [/^refresh/, /^r1 consolidate/].every(re => /runs from the root of any checkout: no cd/.test(promptOf(c, re))) },
  // ---- fixes: one spec per owner that also holds what earlier owners fixed ----
  fixUnplaceable: { ...FIXCMD('cd /lane && bun test a'), expect: (r, c) => r.status === 'STOPPED' && /unusable check command\(s\): fix check of T-A "race": it changes directory/.test(r.stopped) && !has(c, /^fix/) },
  fixReceiptFails: { ...FIXCMD('bun test race'), exit: id => (/race$/.test(id) ? 1 : 0), expect: (r, c) => r.status === 'STOPPED' && has(c, /^esc-Fix/) && /failed check\(s\): \d race/.test(r.stopped) },
  fixReceiptEscalates: { ...FIXCMD('bun test race'), exit: (id, L) => (/race$/.test(id) && /^fix/.test(L) ? 1 : 0), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^esc-Fix/) },
  fixReceiptOtherHead: { ...FIXCMD('bun test race'), damage: on(/^(fix|esc)/, x => { x.head_before = SHA('1') }), expect: r => r.status === 'STOPPED' && /not about the head/.test(r.stopped) },
  fixSameNameTwoCommands: { // two findings, one check name, two commands: both are in the spec
    args: { ...PATCH, extraFixes: ['a', 'b'].map(x => ({ owner: 'T-A', item: x, checks: [{ name: 'race', command: `bun test test/${x}.test.ts` }] })) },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && ['a', 'b'].every(x => specOf(promptOf(c, /^fix/)).some(e => e.command === `bun test test/${x}.test.ts`)),
  },
  fixLaterOwnerProvesEarlier: {
    override(L) { if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-A', item: 'one', severity: 'P1', checks: [{ name: 'one', command: 'bun test one' }] }, { owner: 'T-B', item: 'two', severity: 'P1', checks: [{ name: 'two', command: 'bun test two' }] }) },
    expect: (r, c) => { const f = c.filter(x => /^fix-r1/.test(x.label)); return r.status === 'READY_TO_PUBLISH' && f.length === 2 && specOf(f[1].prompt).some(e => e.command === 'bun test one') && specOf(f[1].prompt).some(e => e.command === 'bun test two') && !specOf(f[0].prompt).some(e => e.command === 'bun test two') },
  },
  // ---- the wave merge: the spec grows by the checks of the tasks it names as conflicted ----
  mergeNoConflict: { expect: (r, c) => r.status === 'READY_TO_PUBLISH' && specOf(promptOf(c, /^merge wave/)).map(e => e.command).join() === 'bun run typecheck,bun run lint' && /"task":"T-A","entries":\[\{"id":"T-A 1 unit","command":"bun test a"\}\]/.test(promptOf(c, /^merge wave/)) },
  mergeConflictProven: { conflicts: ['T-A'], expect: r => r.status === 'READY_TO_PUBLISH' },
  mergeConflictNotRun: { conflicts: ['T-A'], damage: on(/^merge wave/, x => { x.entries.pop() }), expect: (r, c) => r.status === 'STOPPED' && /wave 1 merge RED: .*exactly the commands/.test(r.stopped) && !has(c, /^integrate/) },
  mergeConflictFails: { conflicts: ['T-A'], exit: (id, L) => (/^merge/.test(L) && id === 'T-A 1 unit' ? 1 : 0), expect: r => r.status === 'STOPPED' && /wave 1 merge RED: failed check\(s\): T-A 1 unit/.test(r.stopped) },
  mergeOtherHead: { damage: on(/^merge wave/, x => { x.head_after = SHA('9') }), expect: r => r.status === 'STOPPED' && /wave 1 merge RED: .*not about the head/.test(r.stopped) },
  // a deferred finding keeps the tier of the task that owns it
  hardeningOwnerTier: {
    args: { waves: [[{ id: 'T-A', impl: 'claude', model: 'haiku', tier: 'T1' }, { id: 'T-B', impl: 'codex', tier: 'T2' }, { id: 'T-C', impl: 'codex', tier: 'T3' }]] }, wt: ['T-B', 'T-C'],
    override(L) { if (/consolidate/.test(L)) return { ...CONS_CLEAN, deferred_p2: ['T-A', 'T-B', 'T-C', 'integration'].map(owner => ({ finding: `f-${owner}`, owner })) } },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && [['T-A', 'T1'], ['T-B', 'T2'], ['T-C', 'T3'], ['integration', 'T1']].every(([o, t]) => new RegExp(`"finding":"f-${o}"[^}]*"owner_tier":"${t}"`).test(promptOf(c, /hardening rows/))),
  },
  // ---- a red full suite: the script orders the runs that could explain it ----
  suiteRedOther: RED({ suite: { suite_failing: REDFILE }, exit: codes({ 'full suite': 1, '3 T-A: unit': 1 }), why: /failed check\(s\): 3 T-A: unit/ }), // the suite entry excuses nothing else
  suiteFailNoFile: RED({ exit: codes({ 'full suite': 2 }), why: /no failing file is named/ }),
  suiteFailZeroExit: RED({ damage: on(/^integrate/, x => { x.entries.find(e => e.id === 'full suite').failing_files = REDFILE }), why: /exited 0 but/ }),
  suiteFlakyOwnFile: RED({ ...FLAKY(APART), files: ['src/a.ts', 'test/a.test.ts'], why: /this unit changed/ }),
  suiteFlakyElsewhere: PASSES(FLAKY(APART)),
  suiteFlakyCoverageMissing: RED(FLAKY(undefined)),
  suiteFlakyCoverageUnknown: RED(FLAKY([{ file: 'test/a.test.ts', evidence: 'could not tell' }])),
  suiteFlakyCoverageTrue: RED(FLAKY([{ file: 'test/a.test.ts', covers_changed: true, evidence: 'imports src/a.ts' }])),
  suiteFlakyCoverageContradicted: RED(FLAKY(APART.concat([{ file: 'test/a.test.ts', covers_changed: true, evidence: 'mocks src/a.ts' }]))),
  suiteFlakyCoverageNoReason: RED(FLAKY([{ file: 'test/a.test.ts', covers_changed: false, evidence: ' ' }])),
  suiteFlakyCoverageOtherFile: RED(FLAKY([{ ...APART[0], file: 'test/b.test.ts' }])),
  suiteFlakySpec: { ...FLAKY(APART), expect: (r, c) => { const p = promptOf(c, /^proof alone/); return JSON.stringify(specOf(p)) === JSON.stringify([{ id: 'alone: test/a.test.ts', command: "bun test 'test/a.test.ts'" }]) && cwdOf(p) === '/lane' && ['{file, covers_changed, evidence}', 'vitest list --filesOnly --changed ' + SHA('0'), 'direct and transitive', 'unknown is RED'].every(t => p.includes(t)) && !has(c, /^proof base/) } },
  suiteFlakyOtherHead: RED({ ...FLAKY(APART), damage: on(/^proof alone/, x => { x.head_before = SHA('9') }), why: /could not be run alone: .*not about the head/ }),
  suiteFlakyOtherFileRun: RED({ ...FLAKY(APART), damage: on(/^proof alone/, x => { x.entries[0].command = "bun test 'test/b.test.ts'" }), why: /could not be run alone: .*exactly the commands/ }),
  suiteListIncomplete: RED({ ...FLAKY(APART), facts: id => (id === 'full suite' ? { failing_files_complete: false } : {}), why: /does not name every failure/ }),
  suiteListUnread: RED({ ...FLAKY(APART), facts: id => (id === 'full suite' ? { failing_files_complete: undefined } : {}), why: /does not name every failure/ }),
  // the agent copied fewer files, or one twice, than the program counted
  suiteListFromReceipt: { ...FLAKY([{ ...APART[0], file: 'test/new.test.ts' }]), facts: id => (id === 'full suite' ? { failing_files: ['test/new.test.ts'] } : {}), // an envelope that names another file changes nothing
    expect: (r, c) => { const p = promptOf(c, /^proof alone/); return r.status === 'READY_TO_PUBLISH' && p.includes('test/new.test.ts') && !p.includes('test/a.test.ts') && !c.some(x => /suite_failing/.test(x.prompt)) } },
  suiteFileDropped: RED({ ...FLAKY(APART), facts: id => (id === 'full suite' ? { failing_files_count: 2 } : {}), why: /not the whole list the program counted: 1 file\(s\) named, 2 counted/ }),
  suiteFileTwice: RED({ ...FLAKY(APART), suite: { suite_failing: ['test/a.test.ts', 'test/a.test.ts'] }, why: /not the whole list the program counted: 1 file\(s\) named, 2 counted/ }),
  suiteNoCount: RED({ ...FLAKY(APART), facts: id => (id === 'full suite' ? { failing_files_count: undefined } : {}), why: /not the whole list the program counted/ }),
  suiteTooMany: RED({ suite: { suite_failing: Array.from({ length: 21 }, (_, i) => `test/f${i}.test.ts`) }, exit: codes({ 'full suite': 1 }), why: /not explained one by one/ }),
  suiteTokenPath: RED({ facts: () => ({ failing_files: [TOK_PATH], failing_files_count: 1 }), exit: codes({ 'full suite': 1 }), secrets: [TOK], why: /credential-shaped name\): <path:credential-shaped>/ }),
  suitePreexisting: PASSES(OLD(1, 0)),
  suitePreexistingSpec: { ...OLD(1, 0), expect: (r, c) => { const p = promptOf(c, /^proof base/); return JSON.stringify(specOf(p)) === JSON.stringify([
    { id: 'control in base: test/ok.test.ts', command: "git --literal-pathspecs ls-files --error-unmatch -- 'test/ok.test.ts'" },
    { id: 'control unchanged: test/ok.test.ts', command: `git --literal-pathspecs diff --quiet ${SHA('0')} ${SHA('2')} -- 'test/ok.test.ts'` },
    { id: 'control: test/ok.test.ts', command: "bun test 'test/ok.test.ts'" },
    { id: 'in base: test/a.test.ts', command: "git --literal-pathspecs ls-files --error-unmatch -- 'test/a.test.ts'" }, { id: 'at base: test/a.test.ts', command: "bun test 'test/a.test.ts'" }]) && cwdOf(p) === '/run/wt/u1-suite-base' && p.includes(`worktree add --run-dir /run --task u1-suite-base --base ${SHA('0')} --detach`) && entryOf(c, /^proof alone/, /^control/).command === "bun test 'test/ok.test.ts'" } },
  // two files that fail under the private runner on every unit: excused, with one control per receipt and one base worktree
  suitePreexistingEveryUnit: {
    args: DB_ARGS, suite: { suite_failing: ['test/seed.db.test.ts', 'test/band.db.test.ts'], suite_control: 'test/ok.db.test.ts' }, exit: id => (/^full suite|^alone|^at base/.test(id) ? 1 : 0),
    facts: id => (/seed/.test(id) ? { failures: pairs(['seed defang', '1f PrismaClientKnownRequestError: | The table is gone']) } : /band/.test(id) ? { failures: pairs(...[0, 1, 2, 3, 4, 5].map(n => `Product.id band > (${n}) case`)) } : {}),
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && [/^proof alone/, /^proof base/].every(l => c.filter(x => l.test(x.label)).length === 1 && specOf(promptOf(c, l)).filter(e => /^control:/.test(e.id)).length === 1)
      && entryOf(c, /^proof base/, /^control:/).command === "/tools/privtest.sh ab_u1_base /run/wt/u1-suite-base run 'test/ok.db.test.ts'" && specOf(promptOf(c, /^proof base/)).length === 7,
  },
  // same file, but not the same failure
  suiteOtherTestFails: RED({ ...OLD(1, 0), facts: BOTH(pairs('s > old', 's > new'), pairs('s > old')), why: SAMEWAY }),
  suiteFewerFailHere: PASSES({ ...OLD(1, 0), facts: BOTH(pairs('s > old'), pairs('s > old', 's > fixed')) }),
  suiteSameNameMoreOften: RED({ ...OLD(1, 0), facts: BOTH(pairs('s > each', 's > each'), pairs('s > each')), why: SAMEWAY }),
  suiteSameNameAsOften: PASSES({ ...OLD(1, 0), facts: BOTH(pairs('s > each', 's > each'), pairs('s > each', 's > each')) }),
  suiteOtherValue: RED({ ...OLD(1, 0), facts: BOTH(pairs(['s > tax', '1a expected 7 to be 10']), pairs(['s > tax', '1b expected 0 to be 10'])), why: SAMEWAY }),
  suiteErrorsSwapped: RED({ ...OLD(1, 0), facts: BOTH(pairs(['a', '1'], ['b', '2']), pairs(['a', '2'], ['b', '1'])), why: SAMEWAY }),
  suiteOrderFree: PASSES({ ...OLD(1, 0), facts: BOTH(pairs(['a', '1'], ['b', '2']), pairs(['b', '2'], ['a', '1'])) }),
  suiteUrlInError: RED({ ...OLD(1, 0), facts: BOTH(pairs(['a', '1a Error: GET https://a.example/x']), pairs(['a', '1b Error: GET https://a.example/y'])), why: SAMEWAY }),
  suiteFileLevelError: PASSES({ ...OLD(1, 0), facts: BOTH(pairs(['', '1a Error: Cannot find module']), pairs(['', '1a Error: Cannot find module'])) }),
  suiteErrorEmpty: RED({ ...OLD(1, 0), facts: BOTH(pairs(['a', '']), pairs(['a', ''])), why: SAMEWAY }),
  suiteListOpenHere: RED({ ...OLD(1, 0), facts: id => (/^alone/.test(id) ? { failing_files_complete: false } : {}), why: SAMEWAY }),
  suiteListOpenAtBase: RED({ ...OLD(1, 0), facts: id => (/^at base/.test(id) ? { failing_files_complete: false } : {}), why: SAMEWAY }),
  suiteNoPairs: RED({ ...OLD(1, 0), facts: BOTH([], []), why: SAMEWAY }),
  suiteOtherFileRead: RED({ ...OLD(1, 0), facts: id => (/^at base/.test(id) ? { failing_files: ['test/b.test.ts'] } : {}), why: SAMEWAY }),
  suiteTwoFilesRead: RED({ ...OLD(1, 0), facts: id => (/^at base/.test(id) ? { failing_files_count: 2 } : {}), why: SAMEWAY }),
  suiteNobodyReadsLogs: { ...OLD(1, 0), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !c.some(x => /entry in failures|setup_error|suite_failing/.test(x.prompt)) },
  suiteControlBadPath: RED({ ...OLD(1, 0, { suite: { suite_failing: REDFILE, suite_control: '../x.test.ts' } }), why: /no usable control/ }),
  suiteControlTokenPath: RED({ ...OLD(1, 0, { suite: { suite_failing: REDFILE, suite_control: TOK_PATH } }), secrets: [TOK], why: /no usable control/ }),
  suiteControlMissing: RED({ ...OLD(1, 0, { suite: { suite_failing: REDFILE } }), why: /no usable control/ }),
  suiteControlIsRed: RED({ ...OLD(1, 0, { suite: { suite_failing: ['test/a.test.ts', 'test/b.test.ts'], suite_control: 'test/b.test.ts' } }), evidence: [{ file: 'test/b.test.ts', covers_changed: false, evidence: 'imports nothing' }], why: /no usable control/ }),
  suiteControlFailsHere: RED({ ...OLD(1, 0), exit: codes({ ...OLDCODES, 'control: test/ok.test.ts': 1 }), why: /no usable control/ }),
  suiteControlFailsAtBase: RED({ ...OLD(1, 0), exit: (id, L) => (/^control: /.test(id) && /^proof base/.test(L) ? 1 : OLDCODES[id] || 0), why: /failures there prove nothing/ }),
  suiteControlNotInBase: RED({ ...OLD(1, 0), exit: codes({ ...OLDCODES, 'control in base: test/ok.test.ts': 128 }), why: /failures there prove nothing/ }),
  suiteControlChanged: RED({ ...OLD(1, 0), exit: codes({ ...OLDCODES, 'control unchanged: test/ok.test.ts': 1 }), why: /failures there prove nothing/ }),
  suiteControlNotNeeded: PASSES(FLAKY(APART)), // passes alone: no control named, none asked for
  suitePreexistingPrivtest: { args: DB_ARGS, ...OLD(1, 0), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && entryOf(c, /^proof alone/, /^alone/).command === "/tools/privtest.sh ab_u1_rerun /lane run 'test/a.test.ts'" && entryOf(c, /^proof base/, /^at base/).command === "/tools/privtest.sh ab_u1_base /run/wt/u1-suite-base run 'test/a.test.ts'" },
  suitePreexistingPassesAtBase: RED({ ...OLD(0, 0), why: /failure\(s\) of this unit/ }),
  suitePreexistingNotInBase: RED({ ...OLD(1, 128), why: /failure\(s\) of this unit/ }),
  suitePreexistingNeverRan: RED({ ...OLD(127, 0), why: /failure\(s\) of this unit/ }),
  suitePreexistingInLane: RED({ ...OLD(1, 0), damage: on(/^proof base/, x => { x.cwd = '/lane' }), why: /could not be run at the base: .*another worktree/ }),
  suitePreexistingAtHead: RED({ ...OLD(1, 0), damage: on(/^proof base/, x => { x.head_before = x.head_after = SHA('2') }), why: /could not be run at the base: .*not about the head/ }),
  suiteProofDead: RED({ ...FLAKY(APART), override(L) { if (/^proof alone/.test(L)) return null }, why: /could not be run alone/ }),
  // ---- a LITE unit that becomes FULL after Integrate still gets its one full-suite run ----
  suiteLateLoc: { args: LITE1, wt: [], prod: 900, files: ['src/x.ts'], expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' && late(c).length === 1 && specOf(late(c)[0].prompt).map(e => e.id).join() === 'full suite' && c.indexOf(late(c)[0]) < c.findIndex(x => /^r1 /.test(x.label)) },
  suiteLateLocMovedHead: { args: LITE1, wt: [], prod: 900, files: ['src/x.ts'], damage: on(/^full suite/, x => { x.head_after = SHA('9') }), expect: (r, c) => r.status === 'BLOCKED' && /proves nothing: .*not about the head/.test(r.stopped) && !has(c, /^r1 /) },
  suiteLateSensitive: { args: LITE1, wt: [], prod: 100, files: ['prisma/schema.prisma'], exit: codes({ 'full suite': 1 }), late: { suite_failing: REDFILE }, expect: (r, c) => r.status === 'STOPPED' && /^full suite RED: /.test(r.stopped) && late(c).length === 1 && !has(c, /^r1 /) },
  suiteLateFileDropped: { args: LITE1, wt: [], prod: 900, files: ['src/x.ts'], late: { suite_failing: REDFILE }, exit: codes({ 'full suite': 1 }), facts: id => (id === 'full suite' ? { failing_files_count: 2 } : {}), expect: r => r.status === 'STOPPED' && /^full suite RED: .*not the whole list the program counted/.test(r.stopped) },
  suiteLateGate: { ...LATE_GATE({}), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' && late(c).length === 1 && c.indexOf(late(c)[0]) > c.findLastIndex(x => /^r\d+ consolidate/.test(x.label)) },
  suiteLateGateRed: { ...LATE_GATE({ late: { suite_failing: REDFILE }, exit: codes({ 'full suite': 1 }) }), expect: (r, c) => r.status === 'STOPPED' && /^full suite RED: /.test(r.stopped) && late(c).length === 1 && !has(c, /\/ship prepare|^push|ledger/) },
  suiteLateGateOtherHead: { ...LATE_GATE({ damage: on(/^full suite/, x => { x.head_before = x.head_after = SHA('9') }) }), expect: (r, c) => r.status === 'BLOCKED' && /not about the head/.test(r.stopped) && !has(c, /\/ship prepare|ledger/) },
  suiteLateGateDirty: { ...LATE_GATE({ damage: on(/^full suite/, x => { x.clean_after = false }) }), expect: r => r.status === 'BLOCKED' && /not clean/.test(r.stopped) },
  suiteLateGateNoFiles: { ...LATE_GATE({ late: { files: [] } }), expect: r => r.status === 'BLOCKED' && /no changed files/.test(r.stopped) },
  suiteLateGateDead: { args: LITE1, wt: [], prod: 100, files: ['src/x.ts'], override(L) { if (/r1 consolidate/.test(L)) return CONS_P1; if (/^full suite/.test(L)) return null }, expect: (r, c) => r.status === 'BLOCKED' && /full-suite run failed/.test(r.stopped) && !has(c, /\/ship prepare/) },
  suiteNeverTwice: { override(L) { if (/r1 consolidate/.test(L)) return CONS_P1 }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && r.flow === 'FULL' && late(c).length === 0 },
  suiteBadPath: { suite: { suite_failing: ['../x.test.ts'] }, exit: codes({ 'full suite': 1 }), expect: r => /^integration RED: invalid_path:failing_files/.test(r.stopped) },
  // ---- loosely worded agent results (audit 2026-12-24): the schema makes the agent say it again in the script's words ----
  mutationCompleted: { // 14 of 18 finished probes said done / completed / ok: a DEGRADED gate with nothing wrong
    override(L) { if (L === 'r1 mutation') return ANSWERS(MUT({ status: 'completed' }), MUT()) },
    expect: (r) => r.status === 'READY_TO_PUBLISH' && r.publish.verdict === 'CLEAN' && r.publish.members.mutation === 'PASS',
  },
  mutationVerdictWords: { override(L) { if (L === 'r1 mutation') return ANSWERS(MUT({ verdict: 'all killed' }), MUT()) }, expect: (r) => r.status === 'READY_TO_PUBLISH' && r.publish.members.mutation === 'PASS' },
  mutationPromptStatesStatus: { expect: (r, c) => /status PRESENT when the probe ran to a result[^.]*, ABSENT when it could not/.test(promptOf(c, /^r1 mutation$/)) && /never done, completed or ok/.test(promptOf(c, /^r1 mutation$/)) },
  gateWordsAllMembers: { // every dispatch on the GATE schema: seat C (L1 and L2), seat X, docker, mutation
    override(L) { if (/^r1 seat C(?! \(L2)/.test(L)) return null },
    expect: (r, c) => [/^r1 seat C$/, /^r1 seat C \(L2/, /^r1 seat X/, /^r1 docker$/, /^r1 mutation$/].every(re => gateWords(c, re)),
  },
  // fail closed: whatever reaches the script without the word PRESENT is no result (no word is ever read as a synonym)
  mutationCompletedUnchecked: MUT_STOPS(MUT({ status: 'completed' })),
  mutationStatusMissing: MUT_STOPS({ member: 'mutation', verdict: 'PASS' }),
  mutationAbsent: MUT_STOPS(MUT({ status: 'ABSENT', verdict: 'ABSENT' })),
  mutationAbsentSaysPass: MUT_STOPS(MUT({ status: 'ABSENT' })),
  mutationInvalid: MUT_STOPS(MUT({ status: 'INVALID', verdict: 'INVALID' })),
  mutationAbsentSaysSkipped: MUT_STOPS(MUT({ status: 'ABSENT', verdict: 'SKIPPED' })), // SKIPPED = nothing to probe, only from a probe that ran
  // SKIPPED = an empty scoped set, and only a scoped probe with no fix-named mutant can have one
  mutationFullSaysSkipped: MUT_STOPS(MUT({ verdict: 'SKIPPED' })),
  mutationNamedSaysSkipped: {
    override(L) { if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-A', item: 'x', severity: 'P1', mutants: ['m1'], checks: [{ name: 'unit', command: 'bun test a' }] }); if (L === 'r2 mutation') return MUT({ verdict: 'SKIPPED' }) },
    expect: (r, c) => r.status !== 'READY_TO_PUBLISH' && r.final.verdict === 'DEGRADED' && r.final.members_present.mutation === 'ABSENT' && !wordsOf(c, /^r2 mutation$/, 'verdict').includes('SKIPPED') && !/verdict SKIPPED/.test(promptOf(c, /^r2 mutation$/)),
  },
  mutationEmptyButAbsent: { // even where SKIPPED is allowed it needs a probe that ran
    override(L) { if (/r1 consolidate/.test(L)) return CONS_FIX({ owner: 'T-A', item: 'x', severity: 'P1', mutants: [], checks: [{ name: 'unit', command: 'bun test a' }] }); if (L === 'r2 mutation') return MUT({ status: 'ABSENT', verdict: 'SKIPPED' }) },
    expect: (r) => r.status !== 'READY_TO_PUBLISH' && r.final.verdict === 'DEGRADED' && r.final.members_present.mutation === 'ABSENT',
  },
  dockerSaysSkipped: { override(L) { if (L === 'r1 docker') return { member: 'docker', status: 'PRESENT', verdict: 'SKIPPED' } }, expect: (r) => r.status !== 'READY_TO_PUBLISH' && r.final.verdict === 'DEGRADED' && r.final.members_present.docker === 'ABSENT' },
  dockerAbsentSaysPass: { override(L) { if (L === 'r1 docker') return { member: 'docker', status: 'ABSENT', verdict: 'PASS' } }, expect: (r) => r.status !== 'READY_TO_PUBLISH' && r.final.verdict === 'DEGRADED' && r.final.members_present.docker === 'ABSENT' },
  buildDoneLowercase: { override(L, o, p) { if (/^build T-A/.test(L)) return { status: 'done', head: SHA('b'), test_result: 'pass', checks: checksAsked(p) } }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !has(c, /^esc-/) },
  buildStatusFixed: { // a word that is not in the contract: the agent says it again
    override(L, o, p) { if (/^build T-A/.test(L)) return ANSWERS({ status: 'fixed', head: SHA('b'), test_result: 'pass', checks: checksAsked(p) }, { status: 'DONE', head: SHA('b'), test_result: 'pass', checks: checksAsked(p) }) },
    expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !has(c, /^esc-/),
  },
  buildNotDone: { override(L, o, p) { if (/^build T-A/.test(L)) return { status: 'not done', head: SHA('b'), test_result: 'pass', checks: checksAsked(p) } }, expect: (r, c) => has(c, /^esc-Build T-A/) },
  buildLaneWordOnlyForWrappers: { expect: (r, c) => wordsOf(c, /^build T-B \(l3/, 'status').includes('LANE_UNAVAILABLE') && !wordsOf(c, /^build T-A/, 'status').includes('LANE_UNAVAILABLE') && ['DONE', 'DONE_WITH_CONCERNS', 'NEEDS_CONTEXT', 'BLOCKED'].every(w => wordsOf(c, /^build T-A/, 'status').includes(w)) },
  fixDoneLowercase: { args: PATCH, override(L) { if (/^fix-patch/.test(L)) return { status: 'done', head: '', test_result: 'pass' } }, expect: (r, c) => r.status === 'READY_TO_PUBLISH' && !has(c, /^esc-/) },
  shipFilesLabelled: { override: SHIP_FILES({ head: `HEAD ${SHA('f')}`, snap_tree: `SNAP ${SHA('e')}` }), expect: (r) => r.status === 'READY_TO_PUBLISH' && r.publish.head === SHA('f') },
  shipFilesOtherLabel: NO_INVENTORY({ head: `COMMIT ${SHA('f')}` }),
  shipFilesSwappedLabels: NO_INVENTORY({ head: `SNAP ${SHA('f')}`, snap_tree: `HEAD ${SHA('e')}` }),
  shipFilesLabelledError: NO_INVENTORY({ head: 'HEAD ERROR' }),
  shipFilesTrailingText: NO_INVENTORY({ snap_tree: `SNAP ${SHA('e')} (clean)` }),
  stateFencedOk: { override: STATE_SAYS('```\nok\n```'), expect: (r, c) => r.status === 'READY_TO_PUBLISH' && has(c, /^state: Ship/) && !has(c, /^state: .*\(retry\)/) },
  stateFencedFailed: STATE_REFUSED('```\nFAILED: state operation failed\n```'),
  stateFencedOkThenFailed: STATE_REFUSED('```\nok\nFAILED: state operation failed\n```'),
  stateProseOk: STATE_REFUSED('BLOCKED: the state command ran and exited 0 with stdout `ok`.'), // a real relay answer
  stateFencedOkThenProse: STATE_REFUSED('```\nok\n```\nThen it exited 1.'),
  waveBaseStateFail: { override(L) { if (/^state: Build wave 1/.test(L)) return null }, expect: (r, c) => r.status === 'BLOCKED' && !has(c, /^build/) },
}

// URLs configured by the identity specs must never reach a prompt, an agent output or the result (no exemption: the
// push goes to the remote name and the verification to the forge API, neither needs a URL).
function urlLeaks(ctx, calls, res) {
  const urls = ctx.specs.flatMap(s => [s.repo_url, s.lane_url, ...(s.push_urls || []), ...(s.push_instead_of || [])]).filter(u => u && u.trim().length >= 6)
  const out = []
  for (const u of urls) {
    for (const c of calls) {
      if (c.prompt.includes(u) || String(c.output || '').includes(u)) out.push(`${c.label}: ${u}`)
    }
    if (JSON.stringify(res || {}).includes(u)) out.push(`result: ${u}`)
  }
  return out
}

export { scenarios, receiptOf }
// genericOnly: ignore the scenario's own secrets and expect(); ok = no crash and no GENERIC leak (negative controls)
export async function runScenario(name, scriptPath = DEFAULT_SCRIPT, { genericOnly = false } = {}) {
  const sc = scenarios[name]
  if (!sc) throw new Error(`unknown scenario ${name}`)
  const { src, body } = loadScript(scriptPath)
  const ctx = { idsh: shellBlock(src, 'ID_SH'), specs: [], secretPaths: new Set() }
  const calls = [], logs = []
  const fn = new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', body)
  const parallel = async thunks => Promise.all(thunks.map(t => t().catch(e => { logs.push('THUNK ERR ' + e.message); return null })))
  let res
  try { res = await fn(Object.assign({}, baseArgs, sc.args || {}), makeAgent(sc, calls, ctx), parallel, () => {}, m => logs.push(m)) } catch (e) { res = { CRASH: e.stack } }
  let ok = false
  const leaks = urlLeaks(ctx, calls, res)
  // scenario secrets (relayed by a mocked agent) must never reach the result, any later prompt (state writes included)
  // or a log line
  const scrub = scrubberFrom(src), resText = JSON.stringify(res || {})
  const exact = new Set(genericOnly ? [] : sc.secrets || []), folded = new Set()
  for (const f of ctx.secretPaths) { const m = secretMarkers(f, scrub); m.exact.forEach(x => exact.add(x)); m.folded.forEach(x => folded.add(x)) }
  for (const sec of exact) {
    if (resText.includes(sec)) leaks.push(`result: ${sec}`)
    for (const c of calls) if (c.prompt.includes(sec)) leaks.push(`${c.label} prompt: ${sec}`)
    if (logs.some(l => l.includes(sec))) leaks.push(`log: ${sec}`)
  }
  for (const sec of folded) {
    if (resText.toLowerCase().includes(sec)) leaks.push(`result (case-folded): ${sec}`)
    for (const c of calls) if (c.prompt.toLowerCase().includes(sec)) leaks.push(`${c.label} prompt (case-folded): ${sec}`)
    if (logs.some(l => l.toLowerCase().includes(sec))) leaks.push(`log (case-folded): ${sec}`)
  }
  try { ok = !res.CRASH && !logs.some(l => /THUNK ERR/.test(l)) && !leaks.length && (genericOnly || !!sc.expect(res, calls)) } catch (e) { ok = false; logs.push('EXPECT ERR ' + e.message) }
  const detail = `${name}: status=${res.status} stopped=${res.stopped || ''} flow=${res.flow} agents=${calls.length}` + (ok ? '' : `\n  crash: ${res.CRASH || ''}\n  url leaks: ${leaks.join(' | ')}\n  labels: ${calls.map(c => `${c.label} [${c.model}]`).join(' | ')}\n  logs: ${logs.join(' | ')}\n  rounds: ${JSON.stringify(res.rounds)}`)
  return { name, ok, detail, res, calls, leaks }
}
export async function runAll(scriptPath = DEFAULT_SCRIPT, only) {
  const results = []
  for (const name of Object.keys(scenarios)) if (!only || name === only) results.push(await runScenario(name, scriptPath))
  return results
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = await runAll(process.argv[2] || DEFAULT_SCRIPT, process.argv[3])
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.detail}`)
  const fail = results.filter(r => !r.ok).length
  console.log(`\n${results.length - fail} passed, ${fail} failed`)
  process.exitCode = fail ? 1 : 0
}
