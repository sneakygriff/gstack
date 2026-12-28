/**
 * `gstack-lane probe --unit-args`: the check of every lane, model and effort one ship-unit is going to use.
 *
 * Vendor CLIs are the stubs of test/helpers/gstack-lane-harness.ts; the unit script is the REAL
 * autobuilder-loop/autobuilder-unit.js, whose own functions decide what counts as accepted. The stubs answer by
 * argv (never by call number), because the check runs its calls in parallel.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { flagValue, makeLaneHarness, ROOT, sq, type Sandbox } from './helpers/gstack-lane-harness';

const H = makeLaneHarness('gstack-lane-preflight');
const { mkSandbox, step, lane, calls, lanesOf, writeLanes } = H;
beforeAll(H.setup);
afterAll(H.teardown);

const UNIT = path.join(ROOT, 'autobuilder-loop', 'autobuilder-unit.js');
const L1_SCRIPT = path.join(ROOT, 'autobuilder-loop', 'autobuilder-preflight.js');
const REVIEW = 'No [P1] issues.\nREVIEW_COMPLETE: findings=0';

type Json = Record<string, any>;
const base = (sb: Sandbox): Json => ({
  runDir: sb.run, lane: '/w/lane', repo: '/w/repo', briefsDir: '/w/briefs', reportsDir: '/w/reports',
  unit: 'U1', base: 'a'.repeat(40), branch: 'feat/u1',
});
const haikuTask = { id: 'T1', impl: 'claude', tier: 'T1' };
const opusTask = { id: 'T2', impl: 'claude', tier: 'T2' };
const solTask = { id: 'T3', impl: 'codex', tier: 'T2' };

/** claude stub: answers as the model it was asked for; `on[model]` replaces the answer (shell). */
function claude(sb: Sandbox, on: Record<string, string> = {}) {
  const arms = Object.entries(on).map(([m, body]) => `  ${m})\n${body}\n  ;;`).join('\n');
  step(sb, 'claude', `m=""; p=""; for a in "$@"; do [ "$p" = --model ] && m="$a"; p="$a"; done
case "$m" in
${arms}
  *) : ;;
esac
printf '%s' ${sq(JSON.stringify({ type: 'result', is_error: false, result: REVIEW, modelUsage: { '@M@': { outputTokens: 12, costUSD: 0.01 } } }))} | sed "s/@M@/$m/"
exit 0
`);
}
/** codex stub: the same, with the model and effort it was asked for in the rollout. */
function codex(sb: Sandbox, on: Record<string, string> = {}, o: { ranAs?: string; text?: string } = {}) {
  const arms = Object.entries(on).map(([m, body]) => `  ${m})\n${body}\n  ;;`).join('\n');
  const done = JSON.stringify({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: o.text ?? REVIEW } });
  step(sb, 'codex', `m=""; e=""; for a in "$@"; do case "$a" in model=*) m="\${a#model=\\"}"; m="\${m%\\"}" ;; model_reasoning_effort=*) e="\${a#*=\\"}"; e="\${e%\\"}" ;; esac; done
t="01a1c0de-0000-7000-8000-$(printf '%012d' $$)"
case "$m" in
${arms}
  *) : ;;
esac
mkdir -p "$CODEX_HOME/sessions/2026/10/11"
printf '{"timestamp":"2026-10-11T00:00:00.000Z","type":"turn_context","payload":{"model":"%s","effort":"%s"}}\\n' "${o.ranAs ?? '$m'}" "$e" > "$CODEX_HOME/sessions/2026/10/11/rollout-2026-10-11T00-00-00-$t.jsonl"
printf '{"type":"thread.started","thread_id":"%s"}\\n{"type":"turn.started"}\\n' "$t"
printf '%s\\n' ${sq(done)} '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
exit 0
`);
}
const codexFails = (message: string) => `printf '%s\\n' '{"type":"thread.started","thread_id":"01a1c0de-0000-7000-8000-000000000001"}' ${sq(JSON.stringify({ type: 'turn.failed', error: { message } }))}\nexit 1`;
// The real texts, captured 2026-12-23 from both CLIs with a model that does not exist.
const CODEX_NO_MODEL = codexFails(`{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}`);
const CLAUDE_NO_MODEL = `printf '%s' ${sq(JSON.stringify({ type: 'result', is_error: true, result: "There's an issue with the selected model (x). It may not exist or you may not have access to it. Run --model to pick a different model." }))}; exit 1`;

function sandbox(): Sandbox { const sb = mkSandbox(); claude(sb); codex(sb); return sb; }

/** The answers a healthy session gives: an alias answers with the id behind it. */
const ALIAS: Record<string, string> = { fable: 'claude-fable-5-2', haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5' };
const healthy = (model: string): string | null => ALIAS[model] ?? model;

function probe(sb: Sandbox, args: Json, extra: string[] = [], env: Record<string, string> = {}) {
  const f = path.join(sb.dir, 'unit-args.json');
  fs.writeFileSync(f, JSON.stringify(args));
  const r = lane(sb, ['probe', '--run-dir', sb.run, '--unit-args', f, '--claude-dir', sb.claudeDir, ...extra], env);
  const report: Json | null = fs.existsSync(path.join(sb.run, 'preflight.json')) ? JSON.parse(fs.readFileSync(path.join(sb.run, 'preflight.json'), 'utf8')) : null;
  return { ...r, report };
}
function answers(sb: Sandbox, report: Json, answer: (model: string, effort: string) => string | null): string {
  const f = path.join(sb.dir, 'l1-answers.json');
  fs.writeFileSync(f, JSON.stringify({
    check_id: report.check_id,
    answers: report.in_session.calls.map((c: Json) => { const id = answer(c.model, c.effort); return { ...c, answer: id === null ? null : { actual_model: id, final_line: 'REVIEW_COMPLETE: findings=0' } }; }),
  }));
  return f;
}
/** Both halves: the CLI calls, then the in-session answers. */
function check(sb: Sandbox, args: Json, answer: (model: string, effort: string) => string | null = healthy, env: Record<string, string> = {}) {
  const first = probe(sb, args, [], env);
  if (first.code !== 11 || !first.report?.in_session?.calls.length) return first;
  return probe(sb, args, ['--l1-answers', answers(sb, first.report, answer)], env);
}
const item = (r: Json | null, l: string, model: string, effort?: string) => (r?.items ?? []).find((i: Json) => i.lane === l && i.model === model && (!effort || i.effort === effort));
const role = (r: Json | null, id: string) => (r?.roles ?? []).find((x: Json) => x.id === id);
const modelOf = (argv: string[]) => (argv.find((a) => a.startsWith('model=')) ?? '').slice(7, -1);
const effortOf = (argv: string[]) => (argv.find((a) => a.startsWith('model_reasoning_effort=')) ?? '').split('"')[1];

describe('a healthy unit', () => {
  test('every lane, model and effort of the unit is called once with exactly that model and effort, and the launch is GO', () => {
    const sb = sandbox();
    const r = check(sb, { ...base(sb), waves: [[haikuTask, opusTask, solTask]] });
    expect(r.out).toContain('PREFLIGHT=GO');
    expect(r.code).toBe(0);
    const l3 = calls(sb, 'codex').map((c) => `${modelOf(c.argv)} ${effortOf(c.argv)}`).sort();
    expect(l3).toEqual(['gpt-6-astra high', 'gpt-6.1-sol high', 'gpt-6.1-sol medium']);
    const l2 = calls(sb, 'claude').map((c) => `${flagValue(c.argv, '--model')} ${flagValue(c.argv, '--effort')}`).sort();
    expect(l2).toEqual(['claude-haiku-5-5 max', 'claude-opus-5-6 high', 'claude-sonnet-5-5 high']);
    expect(r.report!.items.map((i: Json) => i.state)).toEqual(r.report!.items.map(() => 'works'));
    for (const m of ['fable', 'claude-opus-5-6', 'haiku', 'sonnet']) expect(item(r.report, 'l1', m)).toBeTruthy();
    expect(role(r.report, 'seat_c')).toMatchObject({ outcome: 'ok', via: 'L1 fable high' });
    expect(role(r.report, 'seat_x')).toMatchObject({ outcome: 'ok', via: 'L3 gpt-6-astra high' });
    expect(role(r.report, 'build T1')).toMatchObject({ outcome: 'ok', via: 'L1 haiku max' });
    expect(role(r.report, 'build T2')).toMatchObject({ outcome: 'ok', via: 'L2 claude-opus-5-6 high' });
    expect(role(r.report, 'build T3')).toMatchObject({ outcome: 'ok', via: 'L3 gpt-6.1-sol high' });
  }, 60_000);

  test('one plain line per item, and what the check cost', () => {
    const sb = sandbox();
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.out).toMatch(/^ {2}works +L3 gpt-6-astra high .*Seat X/m);
    expect(r.out).toMatch(/^ {2}works +L1 fable high .*Seat C.*answered as claude-fable-5-2/m);
    expect(r.out).toMatch(/^PREFLIGHT=GO calls=\d+ reused=\d+ in_session=\d+ duration=\d+s$/m);
  }, 60_000);

  test('the prompt is a connection check: no brief, path or unit name leaves the machine, and codex/claude stay read-only', () => {
    const sb = sandbox();
    probe(sb, { ...base(sb), waves: [[opusTask]], context: 'PRIVATE-CONTEXT' });
    const all = [...calls(sb, 'codex'), ...calls(sb, 'claude')];
    expect(all.length).toBeGreaterThan(2);
    for (const c of all) {
      expect(c.stdin).toContain('REVIEW_COMPLETE: findings=0');
      expect(c.stdin).not.toMatch(/U1|PRIVATE|\/w\//);
    }
    for (const c of calls(sb, 'codex')) expect(flagValue(c.argv, '-s')).toBe('read-only');
    for (const c of calls(sb, 'claude')) expect(flagValue(c.argv, '--permission-mode')).toBe('plan');
  }, 60_000);
});

describe('the calls', () => {
  test('all calls run at the same time: each stub answers only once it has seen another one running', () => {
    const sb = sandbox();
    const barrier = path.join(sb.dir, 'barrier');
    fs.mkdirSync(barrier);
    const wait = `: > ${sq(barrier)}/$$; i=0; while [ "$(ls ${sq(barrier)} | wc -l)" -lt 3 ]; do i=$((i+1)); [ $i -gt 100 ] && exit 9; sleep 0.1; done`;
    claude(sb, { 'claude-opus-5-6': wait });
    codex(sb, { 'gpt-6-astra': wait, 'gpt-6.1-sol': wait });
    const r = probe(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.report!.items.filter((i: Json) => i.lane !== 'l1').map((i: Json) => i.state)).toEqual(['works', 'works', 'works']);
  }, 60_000);

  test('a lane that runs out of quota during the check is not reported as working by the call that answered first', () => {
    const sb = sandbox();
    codex(sb, { 'gpt-6.1-sol': `sleep 2\n${codexFails("You've hit your usage limit. Try again in 2 hours.")}` });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('no quota');
    expect(r.code).toBe(10);
  }, 60_000);
});

describe('the in-session half', () => {
  test('until this session has answered, nothing in it is called working and the launch is not GO', () => {
    const sb = sandbox();
    const r = probe(sb, { ...base(sb), waves: [[haikuTask]] });
    expect(r.code).toBe(11);
    expect(r.out).toContain('PREFLIGHT=UNPROVEN');
    expect(item(r.report, 'l1', 'fable').state).toBe('unknown');
    expect(role(r.report, 'seat_c').outcome).toBe('unproven');
    expect(r.report!.in_session.calls).toContainEqual({ model: 'fable', effort: 'high' });
    expect(r.report!.in_session.calls).toContainEqual({ model: 'haiku', effort: 'max' });
    expect(r.out).toContain('autobuilder-preflight.js');
    expect(r.out).not.toContain('not proven'); // every role waits for the same answers: no line per role
  }, 60_000);

  test('the second half calls no CLI again', () => {
    const sb = sandbox();
    check(sb, { ...base(sb), waves: [[opusTask]] });
    const n = calls(sb, 'codex').length + calls(sb, 'claude').length;
    expect(n).toBeGreaterThan(2);
    expect(n).toBe(new Set([...calls(sb, 'codex'), ...calls(sb, 'claude')].map((c) => c.argv.join(' ').replace(/preflight\S*/g, ''))).size);
  }, 60_000);

  test('answers of an earlier check are not taken for this one', () => {
    const sb = sandbox();
    const args = { ...base(sb), waves: [[opusTask]] };
    const first = probe(sb, args);
    const old = answers(sb, { ...first.report!, check_id: 'c-older' }, healthy);
    const r = probe(sb, args, ['--l1-answers', old]);
    expect(r.code).toBe(11);
    expect(r.out).toContain('another check');
    expect(item(r.report, 'l1', 'fable').state).toBe('unknown');
  }, 60_000);

  test('a model that does not answer in this session is routed around when the script has a fallback', () => {
    const sb = sandbox();
    const r = check(sb, { ...base(sb), waves: [[opusTask]] }, (m) => (m === 'fable' ? null : healthy(m)));
    expect(r.code).toBe(0);
    expect(item(r.report, 'l1', 'fable').state).toBe('model not available');
    expect(role(r.report, 'seat_c')).toMatchObject({ outcome: 'rerouted', via: 'L1 claude-opus-5-6 high' });
  }, 60_000);

  test('a dead relay model takes its seat with it', () => {
    const sb = sandbox();
    const r = check(sb, { ...base(sb), waves: [[opusTask]] }, (m, e) => (m === 'haiku' && e === 'low' ? null : healthy(m)));
    expect(r.code).toBe(10);
    expect(role(r.report, 'seat_x').outcome).toBe('stop');
  }, 60_000);
});

describe('review evidence', () => {
  test('a reviewer that answers with an id the gate does not accept stops the launch, and the proven alternative is named', () => {
    const sb = sandbox();
    const args = { ...base(sb), waves: [[opusTask]] };
    const newId = (m: string) => (m === 'fable' ? 'claude-fable-5-9' : healthy(m));
    const r = check(sb, args, newId);
    expect(r.code).toBe(10);
    expect(item(r.report, 'l1', 'fable').state).toBe('evidence would be rejected');
    expect(r.out).toMatch(/evidence would be rejected +L1 fable high/);
    expect(r.out).toContain('claude-fable-5-9');
    expect(r.report!.advice.join('\n')).toContain("seatCModel: 'claude-opus-5-6'");
    const sb2 = sandbox();
    expect(check(sb2, { ...args, runDir: sb2.run, seatCModel: 'claude-opus-5-6' }, newId).code).toBe(0);
  }, 90_000);

  test('the ids the gate accepts today are not reported as broken', () => {
    for (const id of ['claude-fable-5-1', 'claude-fable-5-2', 'fable']) {
      const sb = sandbox();
      const r = check(sb, { ...base(sb), waves: [[opusTask]] }, (m) => (m === 'fable' ? id : healthy(m)));
      expect([id, r.code, item(r.report, 'l1', 'fable').state]).toEqual([id, 0, 'works']);
    }
  }, 90_000);

  test('Seat X served by another model is rejected, not working', () => {
    const sb = sandbox();
    codex(sb, {}, { ranAs: 'gpt-6-luna' });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.code).toBe(10);
    expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('evidence would be rejected');
    expect(r.out).toContain('runtime_model_not_allowed');
  }, 60_000);

  test('an answer without the completion line is rejected', () => {
    const sb = sandbox();
    codex(sb, {}, { text: 'OK' });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.code).toBe(10);
    expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('evidence would be rejected');
  }, 60_000);

  test('an implementer below the tier is rejected by the tier rule of the script', () => {
    const sb = sandbox();
    claude(sb, { 'claude-opus-5-6': `m=claude-sonnet-5-5` });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.code).toBe(10);
    expect(item(r.report, 'l2', 'claude-opus-5-6').state).toBe('evidence would be rejected');
    expect(role(r.report, 'build T2')).toMatchObject({ outcome: 'stop' });
    expect(role(r.report, 'build T2').note).toContain('not a legal T2 implementer');
  }, 60_000);

  test('a second model in the usage spoils a review but not an implementation, as in a real run', () => {
    const sb = sandbox();
    claude(sb, { 'claude-opus-5-6': `printf '%s' ${sq(JSON.stringify({ type: 'result', is_error: false, result: REVIEW, modelUsage: { 'claude-opus-5-6': { outputTokens: 12, costUSD: 1 }, 'claude-haiku-5-5': { outputTokens: 3, costUSD: 0 } } }))}; exit 0` });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.code).toBe(0); // Seat C never gets to its L2 fallback here
    expect(role(r.report, 'build T2')).toMatchObject({ outcome: 'ok', via: 'L2 claude-opus-5-6 high' });
    expect(item(r.report, 'l2', 'claude-opus-5-6').state).toBe('evidence would be rejected');
    expect(item(r.report, 'l2', 'claude-opus-5-6').rejected_for).toEqual(['Seat C']);
  }, 60_000);
});

describe('broken lanes', () => {
  test('a signed-out second account is routed around and the sign-in command is printed', () => {
    const sb = sandbox();
    const empty = path.join(sb.dir, 'signed-out');
    fs.mkdirSync(empty);
    const args = { ...base(sb), waves: [[opusTask]] };
    const first = probe(sb, args, ['--claude-dir', empty]);
    const r = probe(sb, args, ['--claude-dir', empty, '--l1-answers', answers(sb, first.report!, healthy)]);
    expect(r.code).toBe(0);
    expect(item(r.report, 'l2', 'claude-opus-5-6').state).toBe('signed out');
    expect(role(r.report, 'build T2')).toMatchObject({ outcome: 'rerouted', via: 'L1 claude-opus-5-6 high' });
    expect(r.out).toContain(`CLAUDE_CONFIG_DIR=${fs.realpathSync(empty)} claude`);
    expect(calls(sb, 'claude')).toEqual([]);
  }, 60_000);

  test('an account the CLI reports as signed out is not called working', () => {
    const sb = sandbox();
    codex(sb, { '*': codexFails('401 Unauthorized: please run codex login') });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.code).toBe(10);
    expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('signed out');
    expect(r.report!.advice.join('\n')).toContain('codex login');
  }, 60_000);

  test('a missing reviewer: ordinary gate only with acceptDegraded, critical gate never', () => {
    for (const [more, code] of [[{}, 10], [{ acceptDegraded: 'yes, by the operator' }, 0], [{ acceptDegraded: 'yes', gateClass: 'critical' }, 10]] as [Json, number][]) {
      const sb = sandbox();
      fs.unlinkSync(path.join(sb.home, '.codex', 'auth.json'));
      const r = check(sb, { ...base(sb), waves: [[opusTask]], ...more });
      expect([more, r.code]).toEqual([more, code]);
      expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('signed out');
    }
  }, 90_000);

  test('both reviewers missing is no gate, also with acceptDegraded', () => {
    const sb = sandbox();
    fs.unlinkSync(path.join(sb.home, '.codex', 'auth.json'));
    claude(sb, { '*': `printf '%s' ${sq(JSON.stringify({ type: 'result', is_error: true, result: 'Invalid API key. Please run /login' }))}; exit 1` });
    const r = check(sb, { ...base(sb), waves: [[haikuTask]], acceptDegraded: 'yes', synModel: 'claude-opus-4-8', synGateFrom: 9 }, (m) => (['fable', 'claude-opus-5-6'].includes(m) ? null : healthy(m)));
    expect([role(r.report, 'seat_c').outcome, role(r.report, 'seat_x').outcome]).toEqual(['stop', 'stop']);
    expect(r.code).toBe(10);
  }, 60_000);

  test('a CLI that is not installed is named as such', () => {
    const sb = sandbox();
    fs.unlinkSync(path.join(sb.bin, 'claude'));
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(item(r.report, 'l2', 'claude-opus-5-6').state).toBe('not installed');
    expect(role(r.report, 'build T2').outcome).toBe('rerouted');
  }, 60_000);

  test('a missing Astra model: Sol substitutes on an ordinary gate, a critical gate stops', () => {
    const sb = sandbox();
    codex(sb, { 'gpt-6-astra': CODEX_NO_MODEL });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.code).toBe(0);
    expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('model not available');
    expect(role(r.report, 'seat_x')).toMatchObject({ outcome: 'rerouted', via: 'L3 gpt-6.1-sol high' });
    const crit = sandbox();
    codex(crit, { 'gpt-6-astra': CODEX_NO_MODEL });
    const c = check(crit, { ...base(crit), waves: [[opusTask]], gateClass: 'critical' });
    expect(c.code).toBe(10);
    expect(role(c.report, 'seat_x').outcome).toBe('stop');
  }, 90_000);

  test('a missing implementation model stops the launch (the script does not route around it) and names the lanes that work', () => {
    const sb = sandbox();
    claude(sb, { 'claude-opus-5-6': CLAUDE_NO_MODEL });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.code).toBe(10);
    expect(item(r.report, 'l2', 'claude-opus-5-6').state).toBe('model not available');
    expect(role(r.report, 'build T2').outcome).toBe('stop');
    expect(r.report!.advice.join('\n')).toMatch(/T2.*L1 claude-opus-5-6 high.*Checked alternative: impl: 'codex'/);
    expect(lanesOf(sb).l2.status).toBe('ok'); // one missing model does not take the lane away from the others
  }, 60_000);

  test('no quota: reported with the reset, never as working', () => {
    const sb = sandbox();
    codex(sb, { '*': codexFails("You've hit your usage limit. Try again in 2 hours.") });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.code).toBe(10);
    expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('no quota');
    expect(r.out).toMatch(/no quota +L3 gpt-6-astra high .*until \d{4}-\d\d-\d\dT/);
  }, 60_000);

  test('a cooling lane is not called', () => {
    const sb = sandbox();
    const until = new Date(Date.now() + 3600e3).toISOString().replace(/\.\d{3}Z$/, 'Z');
    writeLanes(sb, { l3: { status: 'cooling', reason: 'quota', next_probe_at: until, runtime_model: null, updated_at: until, status_since: until, consecutive_quota: 1, throttle_count: 0 } });
    const r = check(sb, { ...base(sb), waves: [[solTask]], acceptDegraded: 'yes' });
    expect(calls(sb, 'codex')).toEqual([]);
    expect(item(r.report, 'l3', 'gpt-6.1-sol').state).toBe('no quota');
    expect(role(r.report, 'build T3')).toMatchObject({ outcome: 'rerouted', via: 'L2 claude-opus-5-6 high' });
    expect(role(r.report, 'seat_x').outcome).toBe('without');
    expect(r.code).toBe(0);
  }, 60_000);

  test('a lane marked absent earlier is called again and counts when it works now', () => {
    const sb = sandbox();
    writeLanes(sb, { l3: { status: 'absent', reason: 'auth', next_probe_at: null, runtime_model: null, updated_at: '2026-01-01T00:00:00Z', status_since: '2026-01-01T00:00:00Z', consecutive_quota: 0, throttle_count: 0 } });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(r.code).toBe(0);
    expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('works');
    expect(lanesOf(sb).l3.status).toBe('ok');
  }, 60_000);

  test('no answer in time is unknown: one call, no slower retry, no cooldown, and not GO when the script would depend on it', () => {
    const sb = sandbox();
    codex(sb, { 'gpt-6.1-sol': '[ "$e" = high ] && exec sleep 30' });
    const args = { ...base(sb), waves: [[solTask]] };
    const first = probe(sb, args, ['--timeout', '3']);
    const r = probe(sb, args, ['--timeout', '3', '--l1-answers', answers(sb, first.report!, healthy)]);
    expect(r.code).toBe(11);
    expect(item(r.report, 'l3', 'gpt-6.1-sol', 'high').state).toBe('unknown');
    expect(role(r.report, 'build T3').outcome).toBe('unproven');
    expect(calls(sb, 'codex').filter((c) => modelOf(c.argv) === 'gpt-6.1-sol' && effortOf(c.argv) === 'high')).toHaveLength(1);
    expect(lanesOf(sb).l3.status).toBe('ok');
  }, 60_000);

  test('codex_reviews off: Seat X is not called, and an ordinary gate still needs acceptDegraded', () => {
    const sb = sandbox();
    fs.appendFileSync(path.join(sb.dir, 'state', 'config.yaml'), 'codex_reviews: disabled\n');
    const args = { ...base(sb), waves: [[haikuTask]] };
    const r = check(sb, args);
    expect(r.code).toBe(10);
    expect(calls(sb, 'codex').map((c) => modelOf(c.argv))).not.toContain('gpt-6-astra');
    expect(r.out).toContain('codex_reviews');
    expect(check(sb, { ...args, acceptDegraded: 'yes' }).code).toBe(0);
  }, 90_000);

  test('account details in a CLI error do not reach the report', () => {
    const sb = sandbox();
    codex(sb, { '*': codexFails('boom for someone@example.com at https://example.com/x?token=abc') });
    const r = check(sb, { ...base(sb), waves: [[opusTask]] });
    expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('unknown');
    expect(r.out + JSON.stringify(r.report)).not.toMatch(/someone@|token=abc/);
  }, 60_000);
});

describe('overrides', () => {
  test('a value the script would refuse stops before any call, with the reason of the script', () => {
    for (const [more, why] of [[{ synModel: 'claude-opus-5-5' }, 'synModel must be one of'], [{ seatCModel: 'claude-sonnet-5-5' }, 'seatCModel must be one of'],
      [{ seatXModel: 'gpt-6.1-sol' }, 'seatXModel must be gpt-6-astra'], [{ base: 'main' }, 'base must be a full 40-hex']] as [Json, string][]) {
      const sb = sandbox();
      const r = probe(sb, { ...base(sb), waves: [[opusTask]], ...more });
      expect([more, r.code]).toEqual([more, 10]);
      expect(r.out).toContain(why);
      expect(calls(sb, 'codex').length + calls(sb, 'claude').length).toBe(0);
    }
  }, 60_000);

  test('chosen models are the ones that get checked', () => {
    const sb = sandbox();
    const r = probe(sb, { ...base(sb), waves: [[{ ...solTask, tier: 'T3' }]], seatCModel: 'claude-opus-5-6', synModel: 'claude-fable-5-1', deltaModel: 'claude-opus-4-8', gateClass: 'critical' });
    const asked = r.report!.in_session.calls.map((c: Json) => c.model);
    expect(asked).toContain('claude-fable-5-1');
    expect(asked).toContain('claude-opus-4-8');
    expect(role(r.report, 'seat_c').chain[0]).toBe('L1 claude-opus-5-6 high');
    expect(calls(sb, 'codex').map((c) => `${modelOf(c.argv)} ${effortOf(c.argv)}`)).toContain('gpt-6-astra xhigh');
    expect(role(r.report, 'seat_x').chain).toEqual(['L3 gpt-6-astra high']); // critical: no Sol substitute
  }, 60_000);

  test('a Seat C model for later rounds is checked too; when only that one fails it is a warning', () => {
    const sb = sandbox();
    const r = check(sb, { ...base(sb), waves: [[haikuTask]], synModel: 'claude-opus-4-8', synGateFrom: 2 }, (m) => (m === 'claude-opus-4-8' ? 'claude-sonnet-5-5' : healthy(m)));
    expect(role(r.report, 'seat_c').outcome).toBe('ok');
    expect(role(r.report, 'seat_c_later')).toMatchObject({ outcome: 'stop', required: false });
    expect(r.out).toMatch(/only if needed\) Seat C from round 2: would stop the unit/);
    expect(r.code).toBe(0);
  }, 60_000);

  test('a task override the tier guard refuses is reported; the tier default is what gets checked', () => {
    const sb = sandbox();
    const r = check(sb, { ...base(sb), waves: [[{ ...opusTask, model: 'haiku' }]] });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/T2.*haiku.*refused/);
    expect(role(r.report, 'build T2').chain).toEqual(['L2 claude-opus-5-6 high', 'L1 claude-opus-5-6 high']);
  }, 60_000);

  test('PATCH: the lane chain of the fix owner and the delta review, no gate seats', () => {
    const sb = sandbox();
    const args = { ...base(sb), flow: 'PATCH', prNumber: 7, waves: [[haikuTask]], extraFixes: [{ owner: 'X9', tier: 'T3', item: 'fix it' }] };
    const r = check(sb, args);
    expect(r.code).toBe(0);
    expect(role(r.report, 'fix X9').chain).toEqual(['L2 claude-opus-5-6 high', 'L3 gpt-6-astra xhigh', 'L1 claude-opus-5-6 high']);
    expect(role(r.report, 'delta_review').required).toBe(true);
    expect(role(r.report, 'seat_x')).toBeUndefined();
    const bad = probe(sb, { ...args, extraFixes: [{ owner: 'X9', item: 'fix it' }] });
    expect(bad.code).toBe(10);
    expect(bad.out).toContain('carries no tier');
  }, 90_000);
});

describe('reuse', () => {
  test('a result from a few minutes ago is reused, only new pairs are called, and --reuse-s 0 calls again', () => {
    const sb = sandbox();
    const args = { ...base(sb), waves: [[opusTask]] };
    expect(check(sb, args).code).toBe(0);
    const n = () => calls(sb, 'codex').length + calls(sb, 'claude').length;
    const before = n();
    const again = probe(sb, { ...args, unit: 'U2' });
    expect(again.code).toBe(0);
    expect(n()).toBe(before);
    expect(again.out).toMatch(/PREFLIGHT=GO calls=0 reused=[1-9]\d* in_session=0/);
    probe(sb, { ...args, waves: [[{ ...solTask, tier: 'T3' }]] });
    expect(n()).toBe(before + 1); // gpt-6-astra xhigh
    probe(sb, args, ['--reuse-s', '0']);
    expect(n()).toBeGreaterThan(before + 1);
  }, 90_000);

  test('an answer older than --reuse-s, or of another account directory, is not reused', () => {
    const sb = sandbox();
    const args = { ...base(sb), waves: [[opusTask]] };
    check(sb, args);
    const f = path.join(sb.run, 'preflight.json');
    const n = () => calls(sb, 'codex').length;
    const before = n();
    const other = path.join(sb.dir, 'other-account');
    fs.mkdirSync(other);
    const r = probe(sb, args, ['--claude-dir', other]);
    expect(n()).toBe(before);
    expect(item(r.report, 'l2', 'claude-opus-5-6').state).toBe('signed out');
    const old = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const x of [...old.evidence.calls, ...old.evidence.l1]) x.at -= 700;
    fs.writeFileSync(f, JSON.stringify(old));
    const late = probe(sb, args);
    expect(n()).toBe(before + 2);
    expect(late.code).toBe(11); // the in-session answers are old as well
  }, 90_000);

  test('a new in-session model that only a later step needs still has to answer before GO', () => {
    const sb = sandbox();
    const args = { ...base(sb), waves: [[opusTask]] };
    expect(check(sb, args).code).toBe(0);
    const r = probe(sb, { ...args, deltaModel: 'claude-fable-5-1' });
    expect(r.report!.in_session.calls).toEqual([{ model: 'claude-fable-5-1', effort: 'high' }]);
    expect(r.code).toBe(11);
  }, 60_000);

  test('a reused success is called again when the lane was marked absent since', () => {
    const sb = sandbox();
    const args = { ...base(sb), waves: [[opusTask]] };
    expect(check(sb, args).code).toBe(0);
    const before = calls(sb, 'codex').length;
    const at = new Date(Date.now() - 1000).toISOString();
    writeLanes(sb, { l3: { status: 'absent', reason: 'auth', next_probe_at: null, runtime_model: null, updated_at: at, status_since: at, consecutive_quota: 0, throttle_count: 0 } });
    expect(probe(sb, args).code).toBe(0);
    expect(calls(sb, 'codex').length).toBe(before + 2);
  }, 60_000);

  test('a failure is never reused, and a reused success does not outlive its lane', () => {
    const sb = sandbox();
    codex(sb, { 'gpt-6-astra': CODEX_NO_MODEL });
    const args = { ...base(sb), waves: [[opusTask]] };
    check(sb, args);
    codex(sb);
    const r = probe(sb, args);
    expect(item(r.report, 'l3', 'gpt-6-astra').state).toBe('works');
    const until = new Date(Date.now() + 3600e3).toISOString().replace(/\.\d{3}Z$/, 'Z');
    writeLanes(sb, { l3: { status: 'cooling', reason: 'quota', next_probe_at: until, runtime_model: null, updated_at: until, status_since: until, consecutive_quota: 1, throttle_count: 0 } });
    expect(item(probe(sb, args).report, 'l3', 'gpt-6-astra').state).toBe('no quota');
  }, 90_000);

  test('a reused answer is judged by the rules of the script that is about to run', () => {
    const sb = sandbox();
    const args = { ...base(sb), waves: [[opusTask]] };
    expect(check(sb, args).code).toBe(0);
    const strict = path.join(sb.dir, 'strict-unit.js');
    const src = fs.readFileSync(UNIT, 'utf8');
    const cut = src.replace("const SEATC_MODELS = ['claude-fable-5-1', 'claude-fable-5-2', 'fable', ", "const SEATC_MODELS = ['claude-fable-5-1', ");
    expect(cut).not.toBe(src);
    fs.writeFileSync(strict, cut);
    const r = probe(sb, args, ['--unit-script', strict]);
    expect(r.code).toBe(10);
    expect(item(r.report, 'l1', 'fable').state).toBe('evidence would be rejected');
  }, 60_000);
});

describe('fail closed', () => {
  test('a unit script whose rules cannot be read is an error, never GO', () => {
    const sb = sandbox();
    const args = { ...base(sb), waves: [[opusTask]] };
    const src = fs.readFileSync(UNIT, 'utf8');
    for (const [name, body] of [['renamed', src.replaceAll('seatX(', 'seatNew(')], ['reworded', src.replaceAll('--lane l3 --mode review', '--on l3 --as review')], ['reworded-l2', src.replaceAll('--lane l2 --mode review', '--on l2 --as review')], ['empty', '']] as const) {
      if (name !== 'empty') expect(body).not.toBe(src);
      const f = path.join(sb.dir, `${name}.js`);
      fs.writeFileSync(f, body);
      const r = probe(sb, args, ['--unit-script', f]);
      expect([name, r.code]).toEqual([name, 1]);
      expect(r.err).toContain('cannot read');
      expect(r.out).not.toContain('PREFLIGHT=GO');
    }
    expect(calls(sb, 'codex')).toEqual([]);
  }, 60_000);

  test('usage errors', () => {
    const sb = sandbox();
    const f = path.join(sb.dir, 'x.json');
    const fails = (args: string[], why: string) => { const r = lane(sb, ['probe', '--run-dir', sb.run, ...args]); expect(r.err).toContain(why); expect(r.code).toBe(2); };
    fails(['--unit-args', f], 'not a readable file');
    fs.writeFileSync(f, 'not json');
    fails(['--unit-args', f], 'not a JSON object');
    fs.writeFileSync(f, '{}');
    fails(['--unit-args', f, '--lanes', 'l3'], '--lanes cannot be combined');
    fails(['--l1-answers', f], 'need --unit-args');
    fails(['--unit-args', f, '--reuse-s', 'x'], '--reuse-s must be');
    fs.writeFileSync(f, JSON.stringify({ ...base(sb), runDir: sb.dir }));
    fails(['--unit-args', f], 'is not the runDir');
  }, 60_000);

  test('--json prints the same result as the file', () => {
    const sb = sandbox();
    const r = probe(sb, { ...base(sb), waves: [[haikuTask]] }, ['--json']);
    expect(JSON.parse(r.out)).toEqual(r.report);
    expect(r.report).toMatchObject({ version: 1, result: 'UNPROVEN', exit: 11 });
  }, 60_000);
});

describe('autobuilder-preflight.js (the in-session calls)', () => {
  async function runL1(args: unknown, agent: (p: string, o: Json) => Promise<unknown>) {
    const src = fs.readFileSync(L1_SCRIPT, 'utf8');
    const body = src.slice(src.indexOf('\n}\n', src.indexOf('export const meta')) + 3);
    const AsyncFunction = (async () => {}).constructor as new (...a: string[]) => (...a: unknown[]) => Promise<Json>;
    return new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', body)(args, agent, (ts: (() => Promise<unknown>)[]) => Promise.all(ts.map((t) => t().catch(() => null))), () => {}, () => {});
  }
  test('one call per model and effort, with those exact values, and the check id comes back', async () => {
    const seen: Json[] = [];
    const r = await runL1({ check_id: 'c-1', calls: [{ model: 'fable', effort: 'high' }, { model: 'haiku', effort: 'max' }] }, async (_p, o) => { seen.push(o); return { actual_model: `id-${o.model}`, final_line: 'x' }; });
    expect(seen.map((o) => [o.model, o.effort])).toEqual([['fable', 'high'], ['haiku', 'max']]);
    expect(r).toEqual({ check_id: 'c-1', answers: [
      { model: 'fable', effort: 'high', answer: { actual_model: 'id-fable', final_line: 'x' } },
      { model: 'haiku', effort: 'max', answer: { actual_model: 'id-haiku', final_line: 'x' } }] });
  });
  test('no answer is asked once more, then reported as no answer; a throw is no answer either', async () => {
    const n: Record<string, number> = {};
    const r = await runL1({ check_id: 'c', calls: [{ model: 'a', effort: 'high' }, { model: 'b', effort: 'high' }, { model: 'c', effort: 'high' }] }, async (_p, o) => {
      n[o.model] = (n[o.model] ?? 0) + 1;
      if (o.model === 'c') throw new Error('x');
      return o.model === 'b' && n.b === 2 ? { actual_model: 'b1', final_line: 'x' } : null;
    });
    expect(n).toEqual({ a: 2, b: 2, c: 2 });
    expect(r.answers.map((a: Json) => a.answer)).toEqual([null, { actual_model: 'b1', final_line: 'x' }, null]);
  });
});
