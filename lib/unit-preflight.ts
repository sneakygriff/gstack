/**
 * The check behind `gstack-lane probe --unit-args`: does every lane, model and effort that one ship-unit is going to
 * use work, and will the unit accept the evidence it returns?
 *
 * No routing or acceptance rule lives here. The unit script (autobuilder-loop/autobuilder-unit.js) is loaded with a stub
 * agent() and its own functions are rehearsed:
 *   discover  the stub answers "unavailable" to everything, so each function walks its whole fallback chain; the calls
 *             it tries are the lanes, models and efforts of the unit
 *   judge     the stub answers with what the real calls returned; the unit's own verdict is the result
 * Evidence is produced by the code that produces it in a run: `gstack-lane run --mode review`, `gstack-lane adjudicate`
 * (Seat X), the script's SEATC_L2_ADJ block (Seat C on L2). In-session (L1) models cannot be called from a shell:
 * autobuilder-loop/autobuilder-preflight.js calls them and its answers come back through --l1-answers.
 *
 * The script is plain JavaScript run in a fresh VM context (no process, no require), as the Workflow runtime runs it. If
 * a function or a prompt shape this file relies on is gone, that is an error (exit 1), never a pass.
 *
 * What is NOT checked: the lane of a call whose model list is written inline in the script (Integrate, wave merge:
 * claude-opus-5-6 high, which Seat C covers), Docker, the private test runner, and whether a long real job finishes.
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';

export const EXIT = { GO: 0, ERROR: 1, USAGE: 2, STOP: 10, UNPROVEN: 11 } as const;
const MARKER = 'REVIEW_COMPLETE: findings=0';
/** How long the first half of a check may wait for its in-session answers. */
const SAME_CHECK_S = 1800;

type State = 'works' | 'signed out' | 'not installed' | 'no quota' | 'model not available' | 'evidence would be rejected' | 'turned off' | 'unknown';
type Lane = 'l1' | 'l2' | 'l3';
/** direct = an in-session dispatch; relay = the in-session agent that starts a CLI lane; impl / review = that lane. */
type Use = 'direct' | 'relay' | 'impl' | 'review';
interface Item { lane: Lane; model: string; effort: string }
interface Call extends Item { claude_dir: string; out: string; at: number; check_id: string; ok?: boolean }
interface L1Answer { model: string; effort: string; answer: { actual_model: string; final_line: string } | null; at: number; check_id: string }
interface Evidence {
  state: State; detail: string; answeredAs: string | null;
  /** The in-session half has not run yet. */
  pending?: boolean;
  cls?: string; line?: string; implModel?: string | null; resetAt?: string; exitOk?: boolean;
  l1?: L1Answer['answer'];
}
interface Step { item: Item; use: Use }
interface Outcome { accepted: boolean; absent?: boolean; note: string }
interface Role { id: string; label: string; required: boolean; status: string; run: (u: Unit) => Promise<Outcome> }
interface Stub { l1: (i: Item, relay: boolean) => L1Answer['answer']; up: (model: string) => boolean; lane: (i: Item, use: Use) => Record<string, unknown> }
type Env = Record<string, string | undefined>;
export interface Tools {
  laneState: (lane: string) => { status: string; active: number | boolean; next: string };
  /** The model an implementation run would report for this answer (gstack-lane's own impl-mode rule). */
  implModel: (out: string, lane: string, model: string) => string | null;
}
type Unit = Record<string, any>;

class RulesError extends Error {}
class UsageError extends Error {}

const keyOf = (i: Item) => `${i.lane} ${i.model} ${i.effort}`;
const nameOf = (i: Item) => `${i.lane.toUpperCase()} ${i.model} ${i.effort}`;
const nowS = () => Date.now() / 1000;
const readJson = (f: string) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function writeJson(f: string, o: unknown) {
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(o, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, f);
}
/** CLI text for a report: one short line without addresses or links. */
const clean = (s: unknown) => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>').replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '<address>').trim().slice(0, 160);

// ── the unit script ──────────────────────────────────────────────────────────
const USED = ['main', 'runChain', 'implChain', 'tierOf', 'isLow', 'tierGuard', 'seatC', 'seatX', 'callChain', 'synChain', 'synFirst', 'fixPass', 'escalate', 'TASKS', 'IDS', 'OWNERS', 'byId', 'ORCH_MODELS', 'GATE_CLASS', 'FLOW_REQ', 'MAXR', 'LANE', 'BASE', 'SEATC_L2_ADJ'];
type Agent = (prompt: string, opts?: Record<string, unknown>) => Promise<unknown>;

function compile(script: string): (args: unknown, agent: Agent) => Promise<Unit> {
  const bad = (why: string) => new RulesError(`cannot read the rules of ${script}: ${why}`);
  let src: string;
  try { src = fs.readFileSync(script, 'utf8'); } catch { throw bad('no such file'); }
  const meta = src.indexOf('export const meta');
  const start = meta < 0 ? -1 : src.indexOf('\n}\n', meta);
  const end = src.lastIndexOf('\nreturn await main()');
  if (start < 0 || end < start) throw bad('not the unit workflow');
  // Receipts and named checks are about the work, not about the lane: a rehearsal has none.
  const body = `${src.slice(start + 3, end)}\nif (typeof checkGap !== 'function') throw new Error('checkGap is gone')\ncheckGap = () => ''\nreturn { ${USED.join(', ')} }`;
  let fn: (...a: unknown[]) => Promise<Unit>;
  try { fn = vm.runInNewContext(`(async (args, agent, parallel, phase, log) => {${body}\n})`, {}); } catch (e) { throw bad(clean((e as Error).message)); }
  const all = (ts: (() => Promise<unknown>)[]) => Promise.all(ts.map((t) => t()));
  return async (args, agent) => {
    try { return await fn(JSON.parse(JSON.stringify(args)), agent, all, () => {}, () => {}); } catch (e) { throw bad(clean((e as Error).message)); }
  };
}

/** The script's own validation, by its real entry point: '' or its reason. The first real dispatch means "accepted". */
async function refusal(load: ReturnType<typeof compile>, args: unknown): Promise<string> {
  let dispatched!: (v: null) => void;
  const first = new Promise<null>((r) => { dispatched = r; });
  const u = await load(args, async (_p, o) => {
    if (/^state: /.test(String(o?.label))) return 'ok';
    dispatched(null);
    return new Promise(() => {});
  });
  const r = await Promise.race([first, u.main() as Promise<{ stopped?: string } | null>]);
  return r ? String(r.stopped || 'the script ended without starting') : '';
}

const LANE_CALL = /\brun --run-dir \S+ --lane (l[23]) --mode (impl|review)\b[^\n]*? --model (\S+) --effort ([a-z]+)\b/;
function laneCall(prompt: string): Step | null {
  const m = prompt.match(LANE_CALL);
  if (m) return { item: { lane: m[1] as Lane, model: m[3], effort: m[4] }, use: m[2] as Use };
  if (/\brun --run-dir |--mode (?:impl|review)\b/.test(prompt)) throw new RulesError('cannot read a gstack-lane call in the unit script (its wording changed)');
  return null;
}

async function rehearse(load: ReturnType<typeof compile>, args: unknown, role: Role, stub: Stub): Promise<{ steps: Step[]; out: Outcome }> {
  const steps: Step[] = [];
  let broken: unknown = null;
  const u = await load(args, async (prompt, opts = {}) => {
    const item: Item = { lane: 'l1', model: String(opts.model ?? ''), effort: String(opts.effort ?? '') };
    if (!opts.schema && /^probe /.test(String(opts.label))) return stub.up(item.model) ? 'OK' : null; // classify()
    let call: Step | null;
    try { call = laneCall(String(prompt)); } catch (e) { broken = e; throw e; }
    steps.push({ item, use: call ? 'relay' : 'direct' });
    const a = stub.l1(item, !!call);
    if (!a) return null;
    if (!call) return { status: role.status, verdict: 'PASS', p1: [], p1_count: 0, checks: [], ...a };
    steps.push(call);
    return stub.lane(call.item, call.use);
  });
  let out: Outcome;
  try { out = await role.run(u); } catch (e) { throw broken ?? new RulesError(`cannot read the rules of the unit script: ${role.label}: ${clean((e as Error).message)}`); }
  if (broken) throw broken;
  return { steps, out };
}

// ── the roles of a unit ──────────────────────────────────────────────────────
const implOutcome = (e: Unit | null): Outcome => ({ accepted: /^DONE/.test(String(e?.status || '')), note: clean(e?.test_result || e?.failure_class) });
const seatOutcome = (e: Unit): Outcome => {
  const st = String(e.status).toUpperCase();
  return { accepted: st === 'PRESENT', absent: st === 'ABSENT', note: clean([e.notes, e.verdict_line].filter(Boolean).join(' ')) };
};
const chainRole = (id: string, label: string, required: boolean, effort: string, chain: (u: Unit) => string[]): Role => ({
  id, label, required, status: 'READY',
  run: async (u) => { const c = await u.callChain(label, chain(u), '', { label, phase: 'Gate', effort, schema: {} }); return { accepted: !!c.r, note: c.r ? '' : `no model of the chain answered (${c.class})` }; },
});

function rolesOf(u: Unit, A: Record<string, any>): Role[] {
  const patch = u.FLOW_REQ === 'PATCH';
  const roles: Role[] = [];
  const has = (v: unknown) => v !== undefined && v !== null && v !== '';
  const job = (id: string, tier: string) => ({ id, tag: 'check', tier, named: [], text: '', report: '' });
  const where = (x: Unit) => ({ kind: 'lane', cwd: x.LANE });

  if (!patch && !has(A.prebuilt)) roles.push(chainRole('refresh', 'brief refresh', true, 'high', (x) => x.synChain(x.synFirst(1, 1))));

  // tasks that route alike are one role
  const groups = new Map<string, Unit[]>();
  if (!patch) for (const t of u.TASKS) { const k = JSON.stringify([u.tierOf(t), t.impl, u.implChain(t)]); groups.set(k, [...(groups.get(k) ?? []), t]); }
  for (const ts of groups.values()) {
    const ids = ts.map((t) => t.id).join(', ');
    roles.push({ id: `build ${ids}`, label: `build ${ids}`, required: !has(A.prebuilt), status: 'DONE',
      run: async (x) => implOutcome(await x.runChain(job(ts[0].id, x.tierOf(ts[0])), where(x), '', x.implChain(ts[0]), 'Build')) });
  }
  if ([...groups.values()].some(([t]) => u.implChain(t).some((s: Unit) => s.low && /haiku/.test(s.m.model)))) {
    roles.push({ id: 'escalation', label: 'escalation of Haiku tasks', required: false, status: 'DONE',
      run: async (x) => implOutcome(await x.escalate(job('escalation', 'T1'), where(x), null, 'check', 'Build')) });
  }

  if (patch) {
    // the owner mapping of patchFlow(): a fix whose owner is no task of `waves` carries its own tier
    const owners = [...new Set((A.extraFixes as Unit[]).map((f) => String(f.owner)))];
    for (const id of owners) {
      const fixes = (A.extraFixes as Unit[]).filter((f) => String(f.owner) === id).map((f) => ({ severity: 'P2', checks: [], ...f, ordered: true }));
      roles.push({ id: `fix ${id}`, label: `fix ${id}`, required: true, status: 'DONE', run: async (x) => {
        for (const f of fixes) {
          if (x.IDS.includes(id)) break;
          const tier = String((f as Unit).tier).toUpperCase();
          if (!x.byId[id] || tier > x.byId[id].tier) x.byId[id] = { id, tier, impl: (f as Unit).impl === 'codex' ? 'codex' : 'claude', model: (f as Unit).model, effort: (f as Unit).effort };
          if (!x.OWNERS.includes(id)) x.OWNERS.push(id);
        }
        const r = await x.fixPass(fixes, 'check', '', 'Fix');
        return r.stop ? { accepted: false, note: clean(r.stop.fix?.test_result || r.stop.stopped) } : { accepted: true, note: '' };
      } });
    }
  } else {
    const gs = { reviewed_sha: u.BASE };
    const seatC = (round: number, id: string, label: string, required: boolean): Role => ({ id, label, required, status: 'PRESENT', run: async (x) => seatOutcome(await x.seatC(round, 'full', gs, '')) });
    roles.push(seatC(1, 'seat_c', 'Seat C', true));
    if (has(A.synModel) && Number(A.synGateFrom) > 1) roles.push(seatC(Number(A.synGateFrom), 'seat_c_later', `Seat C from round ${Number(A.synGateFrom)}`, false));
    roles.push({ id: 'seat_x', label: 'Seat X', required: true, status: 'PRESENT', run: async (x) => seatOutcome(await x.seatX(1, gs)) });
    roles.push(chainRole('consolidate', 'gate consolidation', true, 'high', (x) => x.synChain(x.synFirst(A.synConsFrom || 99, 1))));
    roles.push({ id: 'fix integration', label: 'fixes without a task owner', required: false, status: 'DONE', run: async (x) => {
      const r = await x.fixPass([{ owner: 'integration', severity: 'P1', item: '', checks: [] }], 'check', '', 'Fix');
      return r.stop ? { accepted: false, note: clean(r.stop.fix?.test_result || r.stop.stopped) } : { accepted: true, note: '' };
    } });
    const ship = String(A.shipModel || 'haiku');
    roles.push(chainRole('ship', '/ship prepare', has(A.shipModel), /haiku/.test(ship) ? 'max' : 'high', () => [ship]));
  }
  roles.push(chainRole('delta_review', 'delta review', patch, 'high', (x) => x.synChain(A.deltaModel || x.synFirst(1, 1))));
  return roles;
}

const UNAVAILABLE = (i: Item, use: Use): Record<string, unknown> => use === 'impl'
  ? { status: 'LANE_UNAVAILABLE', failure_class: 'quota' }
  : { status: 'ABSENT', class: 'timeout', verdict_line: i.lane === 'l3' ? 'VERDICT=ABSENT reason=timeout p1_count=0 runtime_model=null' : 'SEATC status=ABSENT class=timeout reason=timeout p1=0 runtime_model=null' };
const NOTHING_WORKS: Stub = { l1: (_i, relay) => (relay ? { actual_model: '', final_line: '' } : null), up: () => false, lane: UNAVAILABLE };

interface Discovered { role: Role; chain: Step[]; relays: Item[] }
interface Discovery { load: ReturnType<typeof compile>; unit: Unit; roles: Discovered[]; items: Map<string, { item: Item; uses: { role: Role; use: Use }[] }>; notes: string[] }
async function discover(script: string, args: Record<string, unknown>): Promise<Discovery | { refused: string }> {
  const load = compile(script);
  const refused = await refusal(load, args);
  if (refused) return { refused };
  const unit = await load(args, async () => null);
  const roles: Discovered[] = [];
  const items: Discovery['items'] = new Map();
  for (const role of rolesOf(unit, args)) {
    const { steps } = await rehearse(load, args, role, NOTHING_WORKS);
    const uniq = steps.filter((s, i) => steps.findIndex((o) => keyOf(o.item) === keyOf(s.item) && o.use === s.use) === i);
    const chain = uniq.filter((s) => s.use !== 'relay');
    if (!chain.length || uniq.some((s) => !s.item.model || !s.item.effort)) throw new RulesError(`cannot read which models ${role.label} uses in ${script}`);
    if (role.id === 'seat_x' && chain[0].item.lane !== 'l3') throw new RulesError(`cannot read which models Seat X uses in ${script}`);
    roles.push({ role, chain, relays: uniq.filter((s) => s.use === 'relay').map((s) => s.item) });
    for (const s of uniq) { const k = keyOf(s.item), e = items.get(k) ?? { item: s.item, uses: [] }; e.uses.push({ role, use: s.use }); items.set(k, e); }
  }
  const notes = unit.TASKS.map((t: Unit) => [t, unit.tierGuard(t).refused]).filter(([, r]: [Unit, string]) => r)
    .map(([t, r]: [Unit, string]) => `${t.id}: the model override ${clean(r)} is refused by the tier guard; the tier default runs and is what was checked`);
  return { load, unit, roles, items, notes };
}

// ── files of one run ─────────────────────────────────────────────────────────
interface Plan { check_id: string; same_check: boolean; calls: Call[]; known: Call[]; l1: L1Answer[]; ignored_answers: boolean; reused: number; answered: number; started: number }
const filesOf = (runDir: string) => ({ plan: path.join(runDir, 'preflight', 'plan.json'), report: path.join(runDir, 'preflight.json') });
function unitArgs(E: Env): Record<string, unknown> {
  const A = readJson(E.GL_UNIT_ARGS!);
  if (!A || typeof A !== 'object' || Array.isArray(A)) throw new UsageError('--unit-args is not a JSON object');
  let same = true;
  if (typeof A.runDir === 'string') try { same = fs.realpathSync(A.runDir) === fs.realpathSync(E.GL_RUN_DIR!); } catch { same = false; }
  if (!same) throw new UsageError('--run-dir is not the runDir of --unit-args: the unit would use other lane states');
  return A;
}
const usableLane = (T: Tools, lane: string) => { const s = T.laneState(lane); return s.status !== 'absent' && !(s.status === 'cooling' && Number(s.active)); };

/** Writes plan.json and prints one line per CLI call to make: lane, model, effort, output file (tab-separated). */
export async function plan(E: Env, T: Tools): Promise<number> {
  const started = nowS(), F = filesOf(E.GL_RUN_DIR!), A = unitArgs(E);
  const found = await discover(E.GL_UNIT_SCRIPT!, A);
  const prev = readJson(F.report);
  if ('refused' in found) {
    const report = finishReport({ unit: clean(A.unit), check_id: '', items: [], roles: [], notes: [], advice: [`The unit script refuses these arguments: ${clean(found.refused)}`], in_session: { script: '', calls: [] }, cost: { calls: 0, reused: 0, in_session: 0 }, evidence: prev?.evidence ?? { calls: [], l1: [] } }, 'STOP', started);
    writeJson(F.report, report);
    print(E, report);
    return EXIT.STOP;
  }
  const given = E.GL_L1_ANSWERS ? readJson(E.GL_L1_ANSWERS) : null;
  if (E.GL_L1_ANSWERS && !(given && Array.isArray(given.answers))) throw new UsageError('--l1-answers is not the result of autobuilder-preflight.js');
  const same = !!given && !!prev?.check_id && given.check_id === prev.check_id && prev.in_session?.calls?.length > 0;
  const check_id = same ? prev.check_id : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const reuse = Number(E.GL_REUSE_S), at = nowS();
  const fresh = (x: { at: number; check_id: string }, ok: boolean) => (same && x.check_id === check_id ? at - x.at <= SAME_CHECK_S : ok && at - x.at < reuse);
  const oldL1: L1Answer[] = (prev?.evidence?.l1 ?? []).filter((x: L1Answer) => fresh(x, x.answer !== null));
  const newL1: L1Answer[] = same ? given.answers.filter((x: L1Answer) => prev.in_session.calls.some((c: Item) => c.model === x.model && c.effort === x.effort)).map((x: L1Answer) => {
    const a = x.answer && typeof x.answer === 'object' ? { actual_model: String(x.answer.actual_model ?? ''), final_line: String(x.answer.final_line ?? '') } : null;
    return { model: x.model, effort: x.effort, answer: a, at, check_id };
  }) : [];
  const known: Call[] = (prev?.evidence?.calls ?? []).filter((c: Call) => fresh(c, c.ok === true) && fs.existsSync(`${c.out}.status.json`));
  const calls: Call[] = [];
  let reused = 0;
  for (const { item } of found.items.values()) {
    if (item.lane === 'l1') { if (oldL1.some((x) => x.model === item.model && x.effort === item.effort && x.check_id !== check_id)) reused++; continue; }
    if (item.lane === 'l3' && E.GL_CODEX_REVIEWS_OFF === '1' && found.items.get(keyOf(item))!.uses.every((u) => u.use === 'review')) continue;
    const dir = item.lane === 'l2' ? E.GL_L2_DIR ?? '' : '';
    const hit = known.find((c) => keyOf(c) === keyOf(item) && c.claude_dir === dir);
    if (hit && (hit.check_id === check_id || usableLane(T, item.lane))) { if (hit.check_id !== check_id) reused++; continue; }
    if (hit) known.splice(known.indexOf(hit), 1);
    const out = path.join(E.GL_RUN_DIR!, 'attempts', `preflight-${item.lane}`, `${check_id}-${calls.length + 1}-${process.pid}`, 'out.txt');
    calls.push({ ...item, claude_dir: dir, out, at, check_id });
  }
  const p: Plan = { check_id, same_check: same, calls, known, l1: [...newL1, ...oldL1], ignored_answers: !!given && !same, reused, answered: newL1.length, started };
  fs.mkdirSync(path.dirname(F.plan), { recursive: true });
  writeJson(F.plan, p);
  for (const c of calls) console.log([c.lane, c.model, c.effort, c.out].join('\t'));
  return EXIT.GO;
}

// ── evidence ─────────────────────────────────────────────────────────────────
// Texts of 2026-12-23: codex "The '<m>' model is not supported when using Codex with a ChatGPT account" / model_not_found;
// claude "There's an issue with the selected model (<m>). It may not exist or you may not have access to it."
const NO_MODEL = /model_not_found|model_not_in_accessible_catalog|model is not supported|issue with the selected model|may not exist or you may not have access|unknown model|invalid model|model .{0,80}(?:does not exist|not found)/i;

function laneEvidence(E: Env, T: Tools, c: Call, gateClass: string, adj: string): Evidence {
  const s = readJson(`${c.out}.status.json`);
  const base = { answeredAs: null, detail: '' };
  if (!s) return { ...base, state: 'unknown', cls: 'error', detail: 'the call left no result', line: c.lane === 'l3' ? 'VERDICT=ABSENT reason=no_status p1_count=0 runtime_model=null' : 'SEATC status=ABSENT class=error reason=no_status p1=0 runtime_model=null' };
  let cls = String(s.class), line = '';
  const lane = T.laneState(c.lane), detail = clean(s.class_detail);
  const cooled = lane.status === 'cooling' && Number(lane.active), gone = lane.status === 'absent';
  if (cls === 'ok' && (cooled || gone)) { // another call took the lane away after this one had answered
    cls = cooled ? 'quota' : 'auth';
    line = c.lane === 'l3' ? `VERDICT=ABSENT reason=${cls} p1_count=0 runtime_model=null` : `SEATC status=ABSENT class=${cls} reason=${cls} p1=0 runtime_model=null`;
  } else if (c.lane === 'l3') {
    const env = { ...process.env, GSTACK_VERDICT_PARSER: '' };
    line = spawnSync(E.GL_SELF!, ['adjudicate', '--out', c.out, '--seat', 'codex', '--gate-class', gateClass, '--reviewed-sha', E.GL_CHECK_SHA!, '--requested-model', c.model], { encoding: 'utf8', timeout: 30_000, env }).stdout?.trim() ?? '';
  } else {
    const dir = path.dirname(c.out), f = path.join(dir, 'adj.sh');
    fs.writeFileSync(f, adj);
    line = spawnSync('bash', [f], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, OUT: c.out, ADIR: dir } }).stdout?.trim() ?? '';
  }
  const ev: Evidence = { ...base, state: 'unknown', cls, line, detail, exitOk: s.exit === 0 && s.exit_code === 0 };
  if (cls === 'ok') {
    const m = T.implModel(c.out, c.lane, c.model);
    return { ...ev, state: 'works', detail: '', implModel: m, answeredAs: m };
  }
  if (cls === 'auth') return { ...ev, state: s.note === 'cli-missing' ? 'not installed' : 'signed out', detail: s.note === 'same-account' ? 'it is the same account as this session' : detail };
  if (cls === 'quota') { const until = (detail.match(/until (\d{4}-\S+)/) || [])[1] || (cooled ? lane.next : ''); return { ...ev, state: 'no quota', resetAt: until, detail: until ? `until ${until}` : detail }; }
  if (s.rejected) return { ...ev, state: 'model not available', detail: `refused by gstack-lane: ${clean(s.rejected)}` };
  if (cls === 'timeout') return { ...ev, detail: 'no answer in time' };
  if (cls === 'throttle') return { ...ev, detail: 'rate-limited' };
  let text = String(s.class_detail ?? '');
  for (const x of ['stdout', 'stderr']) try { text += fs.readFileSync(`${c.out}.${x}.log`, 'utf8').slice(-20_000); } catch {}
  return NO_MODEL.test(text) ? { ...ev, state: 'model not available', detail: 'this account cannot use it' } : ev;
}
function l1Evidence(p: Plan, i: Item): Evidence {
  const x = p.l1.find((a) => a.model === i.model && a.effort === i.effort);
  if (!x) return { state: 'unknown', detail: 'not asked yet (in-session half)', answeredAs: null, pending: true };
  if (!x.answer) return { state: 'model not available', detail: 'it did not answer in this session (no access, or no quota)', answeredAs: null };
  return { state: 'works', detail: '', answeredAs: x.answer.actual_model || null, l1: x.answer };
}
/** What the relay of a real run would hand to the script for this evidence (its prompts say how). */
function relayed(i: Item, use: Use, e: Evidence): Record<string, unknown> {
  if (use === 'impl') {
    if (e.cls === 'ok' && e.exitOk && e.implModel) return { status: 'DONE', actual_model: e.implModel };
    if (e.cls === 'quota' || e.cls === 'auth') return { status: 'LANE_UNAVAILABLE', failure_class: e.cls, reset_at: e.resetAt ?? '' };
    return { status: 'BLOCKED', failure_class: e.cls === 'ok' ? 'error' : e.cls, test_result: `${nameOf(i)}: ${e.state}${e.detail ? ` (${e.detail})` : ''}` };
  }
  if (e.state === 'turned off') return { status: 'ABSENT', verdict: 'ABSENT', class: 'disabled', notes: 'codex_reviews is off' };
  return { status: 'INVALID', verdict_line: e.line, class: e.cls, reset_at: e.resetAt ?? '' }; // the script takes the status from the line
}

// ── the result ───────────────────────────────────────────────────────────────
interface ReportItem extends Item { state: State; detail: string; answered_as: string | null; used_for: string[]; rejected_for?: string[] }
interface ReportRole { id: string; label: string; required: boolean; outcome: 'ok' | 'rerouted' | 'without' | 'unproven' | 'stop'; via: string; chain: string[]; note: string }
interface Body {
  unit: string; check_id: string; items: ReportItem[]; roles: ReportRole[]; notes: string[]; advice: string[];
  in_session: { script: string; calls: { model: string; effort: string }[] };
  cost: { calls: number; reused: number; in_session: number }; evidence: { calls: Call[]; l1: L1Answer[] };
}
type Result = 'GO' | 'STOP' | 'UNPROVEN';
interface Report extends Body { version: 1; result: Result; exit: number; duration_s: number; checked_at: string }
const finishReport = (b: Body, result: Result, started: number, before = 0): Report =>
  ({ version: 1, result, exit: EXIT[result], duration_s: Math.round(before + nowS() - started), checked_at: new Date().toISOString(), ...b });

function print(E: Env, r: Report) {
  if (E.GL_JSON === '1') { console.log(JSON.stringify(r, null, 2)); return; }
  const L: string[] = [`Lane check for unit ${r.unit || '(none)'}`];
  const w = Math.max(5, ...r.items.map((i) => i.state.length));
  for (const i of r.items) {
    const as = i.answered_as && i.answered_as !== i.model ? `answered as ${clean(i.answered_as)}` : '';
    L.push(`  ${i.state.padEnd(w)}  ${nameOf(i)}  (${i.used_for.join(', ')})${[as, i.detail].filter(Boolean).map((x) => ` - ${x}`).join('')}`);
  }
  for (const x of r.roles) {
    if (x.outcome === 'ok' || (x.outcome === 'unproven' && r.in_session.calls.length)) continue;
    const what = x.outcome === 'rerouted' ? `will run on ${x.via} instead of ${x.chain[0]}` : x.outcome === 'without' ? 'will be missing; acceptDegraded allows that' : x.outcome === 'unproven' ? 'not proven' : 'would stop the unit';
    L.push(`  ${x.required ? '' : '(only if needed) '}${x.label}: ${what}${x.note ? ` - ${x.note}` : ''}`);
  }
  for (const n of r.notes) L.push(`  note: ${n}`);
  if (r.advice.length) L.push('What to do:', ...r.advice.map((a) => `  - ${a}`));
  if (r.in_session.calls.length) {
    L.push('Next, in this session: run the Workflow script below with these args, save its result as JSON, and repeat this command with --l1-answers <that file>:',
      `  script: ${r.in_session.script}`, `  args: ${JSON.stringify({ check_id: r.check_id, calls: r.in_session.calls })}`);
  }
  L.push(`PREFLIGHT=${r.result} calls=${r.cost.calls} reused=${r.cost.reused} in_session=${r.cost.in_session} duration=${r.duration_s}s`);
  console.log(L.join('\n'));
}

export async function judge(E: Env, T: Tools): Promise<number> {
  const F = filesOf(E.GL_RUN_DIR!), A = unitArgs(E), p: Plan = readJson(F.plan), prev = readJson(F.report);
  const found = await discover(E.GL_UNIT_SCRIPT!, A);
  if (!p || 'refused' in found) throw new Error('the plan of this check is gone');
  const { load, unit, roles, items } = found;
  const critical = unit.GATE_CLASS === 'critical', acceptsMissing = !critical && A.acceptDegraded !== undefined && A.acceptDegraded !== null && A.acceptDegraded !== '';
  const off = E.GL_CODEX_REVIEWS_OFF === '1';
  const have = [...p.calls, ...p.known];
  const ev = new Map<string, Evidence>();
  for (const [k, { item }] of items) {
    if (item.lane === 'l1') { ev.set(k, l1Evidence(p, item)); continue; }
    const c = have.find((x) => keyOf(x) === k && (item.lane !== 'l2' || x.claude_dir === (E.GL_L2_DIR ?? '')));
    ev.set(k, c ? laneEvidence(E, T, c, unit.GATE_CLASS, unit.SEATC_L2_ADJ) : { state: 'turned off', detail: 'codex_reviews is off', answeredAs: null });
    if (c) c.ok = ev.get(k)!.state === 'works';
  }
  const evOf = (i: Item) => ev.get(keyOf(i)) ?? { state: 'unknown' as State, detail: 'not checked', answeredAs: null, pending: true };
  const forUse = (i: Item, use: Use): Evidence => (off && i.lane === 'l3' && use === 'review' ? { state: 'turned off', detail: 'codex_reviews is off', answeredAs: null } : evOf(i));
  const ANY = { actual_model: '', final_line: MARKER };
  const real: Stub = {
    l1: (i, relay) => { const e = evOf(i); return e.pending ? (relay ? ANY : null) : e.l1 ?? null; },
    up: (m) => [...items.values()].some(({ item }) => item.lane === 'l1' && item.model === m && evOf(item).state === 'works'),
    lane: (i, use) => relayed(i, use, forUse(i, use)),
  };

  // Each answer on its own: would the role accept it if everything before it in the chain were unavailable?
  const refusedFor = new Map<string, { label: string; note: string }[]>();
  const accepted = new Set<string>(); // `${role} ${item}`
  for (const { role, chain } of roles) for (const s of chain) {
    const k = keyOf(s.item);
    if (forUse(s.item, s.use).state !== 'works') continue;
    const alone: Stub = {
      l1: (i, relay) => (relay ? ANY : keyOf(i) === k ? evOf(i).l1 ?? null : null),
      up: (m) => s.item.lane === 'l1' && s.item.model === m,
      lane: (i, use) => (keyOf(i) === k ? relayed(i, use, forUse(i, use)) : UNAVAILABLE(i, use)),
    };
    const { out } = await rehearse(load, A, role, alone);
    if (out.accepted) accepted.add(`${role.id} ${k}`);
    else refusedFor.set(k, [...(refusedFor.get(k) ?? []), { label: role.label, note: out.note }]);
  }

  const done: ReportRole[] = [];
  const absent = new Set<string>();
  for (const { role, chain, relays } of roles) {
    const { steps, out } = await rehearse(load, A, role, real);
    const tried = steps.filter((s) => s.use !== 'relay');
    const waiting = tried.some((s) => evOf(s.item).pending);
    const open = tried.some((s) => forUse(s.item, s.use).state === 'unknown');
    const last = tried[tried.length - 1];
    if (out.absent) absent.add(role.id);
    let outcome: ReportRole['outcome'];
    if (out.accepted) outcome = waiting || relays.some((r) => evOf(r).pending && steps.some((s) => keyOf(s.item) === keyOf(r))) ? 'unproven' : keyOf(last.item) === keyOf(chain[0].item) ? 'ok' : 'rerouted';
    else if (waiting) outcome = 'unproven';
    else if (out.absent && acceptsMissing) outcome = 'without';
    else outcome = open ? 'unproven' : 'stop';
    done.push({ id: role.id, label: role.label, required: role.required, outcome, via: out.accepted && last ? nameOf(last.item) : '', chain: chain.map((s) => nameOf(s.item)), note: out.accepted ? '' : out.note });
  }
  // both seats missing is no gate at all, whatever acceptDegraded says
  const seats = done.filter((r) => r.id === 'seat_c' || r.id === 'seat_x');
  if (seats.length === 2 && seats.every((r) => r.outcome === 'without')) for (const r of seats) r.outcome = 'stop';

  const reportItems: ReportItem[] = [...items.values()].map(({ item, uses }) => {
    const k = keyOf(item), e = evOf(item), no = refusedFor.get(k);
    return { ...item, state: no ? 'evidence would be rejected' as State : e.state, detail: no ? `${no.map((n) => n.label).join(', ')}: ${no[0].note}` : e.detail, answered_as: e.answeredAs, used_for: [...new Set(uses.map((u) => u.role.label))], ...(no ? { rejected_for: no.map((n) => n.label) } : {}) };
  });
  const pending = reportItems.filter((i) => i.lane === 'l1' && evOf(i).pending).map(({ model, effort }) => ({ model, effort }));
  const must = done.filter((r) => r.required);
  const result: Result = pending.length ? 'UNPROVEN' : must.some((r) => r.outcome === 'stop') ? 'STOP' : must.some((r) => r.outcome === 'unproven') ? 'UNPROVEN' : 'GO';

  const advice = await advise({ E, A, load, unit, roles, done, items: reportItems, accepted, real, evOf, critical, absent });
  const notes = [...found.notes, ...(p.ignored_answers ? ['the --l1-answers file belongs to another check and was ignored'] : [])];
  const launched = p.calls.filter((c) => (readJson(`${c.out}.status.json`)?.attempts ?? []).length > 0).length;
  const was = p.same_check ? prev?.cost : null;
  const keep = nowS() - 3600;
  const report = finishReport({
    unit: clean(A.unit), check_id: p.check_id, items: reportItems, roles: done, notes, advice,
    in_session: { script: pending.length ? E.GL_L1_SCRIPT! : '', calls: pending },
    cost: { calls: launched + (was?.calls ?? 0), reused: was?.reused ?? p.reused, in_session: p.answered + (was?.in_session ?? 0) },
    evidence: { calls: have.filter((c) => c.at > keep), l1: p.l1.filter((a) => a.at > keep) },
  }, result, p.started, p.same_check ? prev?.duration_s ?? 0 : 0);
  writeJson(F.report, report);
  print(E, report);
  return report.exit;
}

/** What the operator can do. Nothing here is done by the check itself, and only alternatives it has seen work are named. */
async function advise(c: { E: Env; A: Record<string, unknown>; load: ReturnType<typeof compile>; unit: Unit; roles: Discovered[]; done: ReportRole[]; items: ReportItem[]; accepted: Set<string>; real: Stub; evOf: (i: Item) => Evidence; critical: boolean; absent: Set<string> }): Promise<string[]> {
  const out: string[] = [];
  const lanes = (st: State, lane: Lane) => c.items.filter((i) => i.state === st && i.lane === lane);
  const l2 = lanes('signed out', 'l2')[0];
  if (l2) out.push(`The second Claude account (L2) cannot be used${l2.detail ? ` (${l2.detail})` : ''}. Sign in there yourself: CLAUDE_CONFIG_DIR=${c.E.GL_L2_DIR} claude, then /login.`);
  if (lanes('signed out', 'l3').length) out.push('Codex (L3) is signed out. Sign in yourself: codex login');
  for (const [lane, cli] of [['l2', 'claude'], ['l3', 'codex']] as const) {
    if (lanes('not installed', lane).length) out.push(`${lane.toUpperCase()}: the ${cli} CLI is not on PATH.`);
    const q = lanes('no quota', lane)[0];
    if (q) out.push(`${lane.toUpperCase()} has no quota ${q.detail || 'now'}: wait for the reset, or launch without it where that is allowed.`);
  }
  for (const r of c.done.filter((x) => x.outcome === 'stop' && x.required)) {
    const d = c.roles.find((x) => x.role.id === r.id)!;
    const works = d.chain.filter((s) => c.accepted.has(`${r.id} ${keyOf(s.item)}`)).map((s) => s.item);
    if (r.id === 'seat_c') {
      const alt = works.find((i) => i.lane === 'l1' && c.unit.ORCH_MODELS.includes(i.model));
      out.push(alt ? `Seat C: pass seatCModel: '${alt.model}' (checked: the gate accepts it), or wait for a skill version that accepts the new id.` : 'Seat C: no reviewer of its chain would be accepted; do not launch.');
    } else if (r.id === 'seat_x') {
      const why = c.items.find((i) => i.lane === 'l3' && i.used_for.includes('Seat X'));
      if (why?.state === 'turned off' || c.evOf(d.chain[0].item).state === 'turned off') out.push('Seat X is off by codex_reviews: gstack-config set codex_reviews enabled.');
      out.push(c.critical ? 'Seat X: a critical gate needs it; do not launch before L3 works.' : c.absent.has('seat_x') ? "Seat X: get L3 working first, or decide to close this ordinary gate without it (acceptDegraded: '<your decision>')." : 'Seat X: its review would be INVALID, which no argument waives; do not launch.');
    } else if (/^(build|fix) /.test(r.id)) {
      const parts = [`${r.label}: ${r.note || 'its lane does not work'}.`, `Works in its chain: ${works.map(nameOf).join(', ') || 'nothing'}${works.length ? ' (the script does not move on to it after this kind of failure)' : ''}.`];
      const other = await otherImpl(c, r);
      if (other) parts.push(`Checked alternative: impl: '${other}'.`);
      out.push(parts.join(' '));
    } else out.push(`${r.label}: no model of its chain answers (${r.chain.join(', ')}).`);
  }
  if (c.done.some((r) => r.required && r.outcome === 'unproven') && c.items.some((i) => i.state === 'unknown' && !c.evOf(i).pending)) out.push('Some answers did not come or could not be read: run the check again (a longer --timeout helps a slow model). Unknown does not count as working.');
  return out;
}
/** The other vendor for a stopped build task, when the calls of THIS check already prove that it would be accepted. */
async function otherImpl(c: Parameters<typeof advise>[0], r: ReportRole): Promise<string> {
  if (!r.id.startsWith('build ')) return '';
  const id = r.id.slice(6).split(', ')[0];
  const t = c.unit.TASKS.find((x: Unit) => x.id === id);
  const impl = t.impl === 'codex' ? 'claude' : 'codex';
  const role: Role = { id: r.id, label: r.label, required: true, status: 'DONE', run: async (x) => implOutcome(await x.runChain({ id, tag: 'check', tier: x.tierOf(t), named: [], text: '', report: '' }, { kind: 'lane', cwd: x.LANE }, '', x.implChain({ ...t, impl, model: undefined }), 'Build')) };
  const { steps, out } = await rehearse(c.load, c.A, role, c.real);
  return out.accepted && steps.every((s) => !c.evOf(s.item).pending) ? impl : '';
}

/** The entry point of bin/gstack-lane's JS payload. Returns the exit code. */
export async function run(step: 'plan' | 'judge', E: Env, T: Tools): Promise<number> {
  try { return await (step === 'plan' ? plan : judge)(E, T); } catch (e) {
    process.stderr.write(`gstack-lane: probe --unit-args: ${(e as Error).message}\n`);
    return e instanceof UsageError ? EXIT.USAGE : EXIT.ERROR;
  }
}
