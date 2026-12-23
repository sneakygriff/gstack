/**
 * bin/gstack-ci-state — one PR's CI at one exact head. The real script with a fake `gh` that runs the real jq over a
 * fixture; no network. READY needs positive evidence: every doubt (lone or newest CANCELLED, no rows, unreadable answer,
 * another head, a result seen only once while waiting) must come out as not READY.
 */
import { describe, test, expect, setDefaultTimeout } from 'bun:test';
import * as path from 'path';

const ROOT = path.join(import.meta.dir, '..');
const BIN = path.join(ROOT, 'bin', 'gstack-ci-state');
const { realCiState, survivors, hasTimeout, hasJq, fake } = await import(path.join(import.meta.dir, 'fixtures', 'autobuilder-unit', 'lib.mjs'));
setDefaultTimeout(120_000);

const H = 'f'.repeat(40);
const ARGS = ['--pr', '12', '--repo', 'github.com/acme/app', '--head', H];
const pr = (checks: unknown, o: Record<string, unknown> = {}) => JSON.stringify({ headRefOid: H, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', statusCheckRollup: checks, ...o });
type Row = { wf?: string; name?: string; c?: string | null; status?: string; run?: number; job?: number; at?: string | null };
/** One Actions check run as gh reports it. */
const row = ({ wf = 'CI', name = 'test', c = 'SUCCESS', status = 'COMPLETED', run = 100, job = 1000, at = '2026-12-01T10:00:00Z' }: Row = {}) =>
  ({ __typename: 'CheckRun', workflowName: wf, name, status, conclusion: c, startedAt: at, detailsUrl: run ? `https://github.com/acme/app/actions/runs/${run}/job/${job}` : 'https://ci.example/x' });
const CANCELLED = { c: 'CANCELLED' };
const NEWER = { run: 101, job: 1010, at: '2026-12-01T10:01:00Z' };
const LATEST = { run: 102, job: 1020, at: '2026-12-01T10:02:00Z' };
const one = (checks: unknown, o = {}) => realCiState(BIN, ARGS, { json: pr(checks, o) });
const clean = (r: { stdout: string; stderr: string; left: string[] }) => { expect(r.stderr).toBe(''); expect(r.left).toEqual([]); expect(r.stdout).not.toMatch(/:\/\/|@|x-token/); };

describe.skipIf(process.platform === 'win32' || !hasJq())('bin/gstack-ci-state', () => {
  test('CANCELLED is left out only when a newer run of the same workflow and check exists for the head', async () => {
    const cases: [string, unknown[], string][] = [
      ['superseded', [row(CANCELLED), row(NEWER)], 'READY 0 ci:pass 1/0/0/1'],
      ['superseded, listed the other way round', [row(NEWER), row(CANCELLED)], 'READY 0 ci:pass 1/0/0/1'],
      ['superseded, start time of the cancelled row unknown', [row({ ...CANCELLED, at: null }), row(NEWER)], 'READY 0 ci:pass 1/0/0/1'],
      ['superseded by a run that is still going', [row(CANCELLED), row({ ...NEWER, c: null, status: 'IN_PROGRESS' })], 'PENDING 3 ci:pending 0/0/1/1'],
      ['superseded by a run that failed', [row(CANCELLED), row({ ...NEWER, c: 'FAILURE' })], 'BLOCKED 1 ci:fail 0/1/0/1'],
      ['lone', [row(CANCELLED)], 'BLOCKED 1 ci:fail 0/1/0/0'],
      ['lone next to another passing check', [row(CANCELLED), row({ ...NEWER, name: 'lint' })], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ['same check name in another workflow', [row(CANCELLED), row({ ...NEWER, wf: 'Nightly' })], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ['the newest run is the cancelled one', [row(), row({ ...NEWER, ...CANCELLED })], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ['both cancelled', [row(CANCELLED), row({ ...NEWER, ...CANCELLED })], 'BLOCKED 1 ci:fail 0/2/0/0'],
      ['superseded by a run that timed out', [row(CANCELLED), row({ ...NEWER, c: 'TIMED_OUT' })], 'BLOCKED 1 ci:fail 0/1/0/1'],
      ['superseded by a queued run', [row(CANCELLED), row({ ...NEWER, c: '', status: 'QUEUED' })], 'PENDING 3 ci:pending 0/0/1/1'],
      // a newer row for a check that never ran is no evidence: the cancelled one still counts
      ['a newer SKIPPED never ran', [row(CANCELLED), row({ ...NEWER, c: 'SKIPPED' })], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ['a newer NEUTRAL never ran', [row(CANCELLED), row({ ...NEWER, c: 'NEUTRAL' })], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ...['STALE', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'SOMETHING_NEW', '', null].map((c): [string, unknown[], string] => [`a newer ${c} result never ran`, [row(CANCELLED), row({ ...NEWER, c })], 'BLOCKED 1 ci:fail 0/2/0/0']),
      ['a newer row of unknown status', [row(CANCELLED), row({ ...NEWER, c: null, status: 'ODD' })], 'BLOCKED 1 ci:fail 0/1/1/0'],
      ['CANCELLED, then SUCCESS, then SKIPPED', [row(CANCELLED), row(NEWER), row({ ...LATEST, c: 'SKIPPED' })], 'READY 0 ci:pass 2/0/0/1'],
      ['SUCCESS, then CANCELLED, then SKIPPED', [row(), row({ ...NEWER, ...CANCELLED }), row({ ...LATEST, c: 'SKIPPED' })], 'BLOCKED 1 ci:fail 2/1/0/0'],
      ['two same-named jobs of one run', [row(CANCELLED), row({ job: 1001 })], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ['start times contradict the run order (an old run re-run later)', [row({ ...CANCELLED, at: '2026-12-01T12:00:00Z' }), row(NEWER)], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ['job ids contradict the run order', [row({ ...CANCELLED, job: 2000 }), row(NEWER)], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ['no run id: order unknown', [row({ ...CANCELLED, run: 0 }), row(NEWER)], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ['no workflow name: identity unknown', [row({ ...CANCELLED, wf: '' }), row({ ...NEWER, wf: '' })], 'BLOCKED 1 ci:fail 1/1/0/0'],
      ['an older FAILURE is never superseded', [row({ c: 'FAILURE' }), row(NEWER)], 'BLOCKED 1 ci:fail 1/1/0/0'],
    ];
    for (const [name, checks, want] of cases) {
      const r = await one(checks); clean(r);
      const m = r.stdout.match(/^CI status=(\w+) head=f{40} reason=(\S+) pass=(\d+) fail=(\d+) pending=(\d+) superseded=(\d+)$/);
      expect([name, m && `${m[1]} ${r.code} ${m[2]} ${m[3]}/${m[4]}/${m[5]}/${m[6]}`]).toEqual([name, want]);
    }
  });

  test('missing or odd evidence is never READY', async () => {
    const cases: [string, string, string][] = [
      ['no checks', pr([]), 'reason=ci:none'],
      ['no rollup field', pr(null), 'reason=api_error:other'],
      ['another head', pr([row()], { headRefOid: '1'.repeat(40) }), 'reason=head_moved'],
      ['no head', pr([row()], { headRefOid: null }), 'reason=head_moved'],
      ['conflicts', pr([row()], { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }), 'reason=not_mergeable'],
      ['mergeability unknown', pr([row()], { mergeable: 'UNKNOWN' }), 'reason=not_mergeable'],
      ['completed with no conclusion', pr([row({ c: null })]), 'reason=ci:fail'],
      ['a conclusion nobody listed', pr([row(), row({ name: 'x', c: 'STALE' })]), 'reason=ci:fail'],
      ['a status context error', pr([row(), { __typename: 'StatusContext', context: 'deploy', state: 'ERROR' }]), 'reason=ci:fail'],
      ['empty answer', '', 'reason=head_moved'],
    ];
    for (const [name, json, want] of cases) {
      const r = await realCiState(BIN, ARGS, { json });
      expect([name, r.stdout.includes(want), r.stdout.startsWith('CI status=BLOCKED'), r.code]).toEqual([name, true, true, 1]);
    }
    const f = await realCiState(BIN, ARGS, { fail: 'HTTP 502' }); clean(f);
    expect([f.stdout, f.code]).toEqual(['CI status=BLOCKED head=none reason=api_error:http_5xx pass=0 fail=0 pending=0 superseded=0', 1]);
  });

  test('check names and URLs are never printed', async () => {
    const r = await one([row({ name: fake.auth('https', 'alice', 'privatePassword', 'ci.example/job'), c: 'FAILURE' })]); clean(r);
    expect(r.stdout).not.toMatch(/alice|privatePassword|ci\.example/);
  });

  test('--wait: a pass must read the same twice; late checks are not missed; pending and no checks end as a timeout / ci:none', async () => {
    const wait = [...ARGS, '--wait', '40', '--poll', '1'];
    const early = pr([{ __typename: 'StatusContext', context: 'preview', state: 'SUCCESS' }]);
    const late = pr([{ __typename: 'StatusContext', context: 'preview', state: 'SUCCESS' }, row({ c: 'FAILURE' })]);
    const l = await realCiState(BIN, wait, { seq: [early, late] });
    expect([l.stdout.includes('reason=ci:fail pass=1 fail=1'), l.code, l.calls]).toEqual([true, 1, 2]);
    const ok = await realCiState(BIN, wait, { seq: [pr([row({ c: null, status: 'QUEUED' })]), pr([row()])] });
    expect([ok.stdout, ok.code, ok.calls]).toEqual([`CI status=READY head=${H} reason=ci:pass pass=1 fail=0 pending=0 superseded=0`, 0, 3]);
    const none = await realCiState(BIN, [...wait, '--appear', '0'], { json: pr([]) });
    expect([none.stdout.includes('BLOCKED') && none.stdout.includes('ci:none'), none.code]).toEqual([true, 1]);
    const slow = await realCiState(BIN, [...ARGS, '--wait', '2', '--poll', '1'], { json: pr([row({ c: null, status: 'IN_PROGRESS' })]) });
    expect([slow.stdout.includes('BLOCKED') && slow.stdout.includes('ci:timeout'), slow.code]).toEqual([true, 1]);
  });

  test('usage errors exit 2 before any gh call', async () => {
    for (const bad of [[], ARGS.slice(0, 4), ['--pr', '1;id', ...ARGS.slice(2)], ['--pr', '12', '--repo', 'acme/app', '--head', H], [...ARGS.slice(0, 5), 'abc'], [...ARGS, '--wait'], [...ARGS, '--wait', '-1'], [...ARGS, '--poll', '0'], [...ARGS, '--rerun']]) {
      const r = await realCiState(BIN, bad, { json: pr([row()]) });
      expect([bad.join(' '), r.code, r.calls, r.stdout]).toEqual([bad.join(' '), 2, 0, '']);
    }
  });

  const mark = (base: number) => String(base + Math.floor(Math.random() * 90_000));
  for (const noTimeout of [false, true]) {
    const t = noTimeout ? test : test.skipIf(!hasTimeout()); // the timeout -k variant must really run timeout / gtimeout
    const where = noTimeout ? 'perl watchdog' : 'timeout -k';
    t(`a TERM-resistant gh ends at deadline + grace and leaves nothing behind (${where})`, async () => {
      const m = mark(noTimeout ? 4_300_000 : 4_400_000);
      const r = await realCiState(BIN, [...ARGS, '--wait', '2'], { env: { FAKE_STUBBORN: m }, noTimeout }); clean(r);
      expect([r.stdout.includes('BLOCKED') && r.stdout.includes('ci:timeout'), r.code, survivors(m)]).toEqual([true, 1, '']);
      expect(r.ms).toBeGreaterThan(5_500); expect(r.ms).toBeLessThan(14_000);
      const o = mark(noTimeout ? 5_100_000 : 5_200_000); // gh honours TERM, its grandchild does not
      await realCiState(BIN, [...ARGS, '--wait', '2'], { env: { FAKE_ORPHAN: o }, noTimeout });
      expect(survivors(o)).toBe('');
    });
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) t(`${sig} to the script stops the running gh and its children (${where})`, async () => {
      const m = mark(noTimeout ? 4_500_000 : 4_600_000);
      const r = await realCiState(BIN, [...ARGS, '--wait', '600'], { term: m, sig, noTimeout });
      expect([r.started, r.code, r.stdout, r.left, survivors(m)]).toEqual([true, 1, '', [], '']);
      expect(r.ms).toBeLessThan(12_000);
    });
  }
});
