import { test, expect, afterEach, afterAll } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dir, '..');
const helper = path.join(root, 'bin/gstack-suite-shards');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-shards-home-')); // the prefix locks live here
process.env.GSTACK_HOME = home; afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

const PASS = `printf '\\033[2m Test Files \\033[22m \\033[1m\\033[32m3 passed\\033[39m\\033[22m\\033[90m (3)\\033[39m\\n      Tests  40 passed | 2 skipped (42)\\n'`;
/** A fake private-database runner: records its arguments, then runs the body with I=<shard>. */
function fixture(body: string) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'suite-shards-'))); dirs.push(dir);
  const wt = path.join(dir, 'wt with space'), out = path.join(dir, 'out'), runner = path.join(dir, 'runner.sh');
  fs.mkdirSync(wt);
  fs.writeFileSync(runner, `#!/usr/bin/env bash\nD="${dir}"\nI="\${4#--shard=}"; I="\${I%/*}"\nprintf '%s\\n' "$*" > "$D/args-$I"\n${body}\n`, { mode: 0o755 });
  return { dir, wt, out, runner };
}
const argv = (f: ReturnType<typeof fixture>, n = '4', prefix = 'ab_u1') =>
  ['run', '--runner', f.runner, '--db-prefix', prefix, '--worktree', f.wt, '--shards', n, '--out', f.out];
function run(args: string[], bin = '') {
  const r = spawnSync(helper, args, { encoding: 'utf8', timeout: 30_000, env: bin ? { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } : process.env });
  return { code: r.status, err: r.stderr, res: r.stdout.startsWith('{') ? JSON.parse(r.stdout) : null, out: r.stdout };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(f: () => boolean, ms = 10_000) { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await Bun.sleep(25); } }

test('all shards green: exit 0, one database and one log per shard, totals summed, extra args passed on', () => {
  const f = fixture(PASS), r = run([...argv(f), '--', '--maxWorkers=2']);
  expect(r.code).toBe(0); expect(r.res.ok).toBe(true); expect(r.res.shards).toHaveLength(4);
  expect(r.res.total).toEqual({ files: { passed: 12, failed: 0, skipped: 0 }, tests: { passed: 160, failed: 0, skipped: 8 } });
  expect(r.res.failing_files).toEqual([]); expect(r.res.failing_files_count).toBe(0); expect(Number.isInteger(r.res.wall_seconds)).toBe(true);
  for (let i = 1; i <= 4; i++) {
    expect(fs.readFileSync(path.join(f.dir, `args-${i}`), 'utf8').trim()).toBe(`ab_u1_s${i}of4 ${f.wt} run --shard=${i}/4 --maxWorkers=2`);
    expect(r.res.shards[i - 1]).toMatchObject({ shard: i, ok: true, exit: 0, db: `ab_u1_s${i}of4`, log: path.join(f.out, `shard-${i}.log`) });
  }
  expect(JSON.parse(fs.readFileSync(path.join(f.out, 'result.json'), 'utf8'))).toEqual(r.res);
  expect(fs.existsSync(path.join(f.out, '.lock'))).toBe(false);
}, 30_000);

test('the shards really run at the same time', () => {
  // Every shard waits for all four to have started; one after another they would never finish.
  const f = fixture(`touch "$D/up-$I"; for _ in $(seq 100); do [ "$(ls "$D" | grep -c '^up-')" = 4 ] && { ${PASS}; exit 0; }; sleep 0.1; done; exit 9`);
  expect(run(argv(f)).code).toBe(0);
}, 30_000);

test('one failing shard fails the run and names each failing file once', () => {
  const f = fixture(`if [ "$I" = 2 ]; then printf ' FAIL  test/a.test.ts > one > two\\n FAIL  test/a.test.ts > one > three\\n FAIL  |unit| src/b "q".test.tsx [ src/b "q".test.tsx ]\\n Test Files  2 failed | 1 passed (3)\\n      Tests  2 failed | 5 passed (7)\\n'; exit 1; fi\n${PASS}`);
  const r = run(argv(f));
  expect(r.code).toBe(1); expect(r.res.ok).toBe(false);
  expect(r.res.shards.map((s: any) => s.ok)).toEqual([true, false, true, true]);
  expect(r.res.shards[1]).toMatchObject({ exit: 1, reason: 'exit 1', files: { passed: 1, failed: 2 }, tests: { failed: 2 } });
  expect(r.res.failing_files).toEqual(['test/a.test.ts', 'src/b "q".test.tsx']); expect(r.res.failing_files_count).toBe(2); expect(r.res.failing_files_complete).toBe(true);
}, 30_000);

const RED: Record<string, [string, string]> = {
  'a shard that ran no test file': [`printf ' Test Files  2 skipped (2)\\n      Tests  9 skipped (9)\\n'`, 'ran no test file'],
  'a shard with no summary at all': [`echo 'all good, trust me'`, 'no readable test summary'],
  'a garbled summary': [`printf ' Test Files  lots passed (3)\\n      Tests  40 passed (40)\\n'`, 'no readable test summary'],
  'a summary cut off before the test counts': [`printf ' Test Files  3 passed (3)\\n'`, 'no readable test summary'],
  'exit 0 over a summary with failures': [`printf ' FAIL  test/z.test.ts > x\\n Test Files  1 failed | 2 passed (3)\\n      Tests  1 failed (1)\\n'`, 'summary reports failures'],
};
for (const [name, [body, reason]] of Object.entries(RED)) test(`fails although every shard exits 0: ${name}`, () => {
  const f = fixture(`if [ "$I" = 3 ]; then ${body}; exit 0; fi\n${PASS}`), r = run(argv(f));
  expect(r.code).toBe(1); expect(r.res.ok).toBe(false);
  expect(r.res.shards[2]).toMatchObject({ ok: false, exit: 0, reason });
  expect(r.res.failing_files_complete).toBe(reason === 'summary reports failures'); // only that one names its file
}, 30_000);

// A red shard whose summary does not account for the failure must never look fully explained.
const LOOSE: Record<string, string> = {
  'a crash after a green summary': `${PASS}; exit 1`,
  'an unhandled error next to a named failure': `printf ' FAIL  test/a.test.ts > x\\n Test Files  1 failed | 2 passed (3)\\n      Tests  1 failed | 9 passed (10)\\n     Errors  1 error\\n'; exit 1`,
  'two summaries, the names from the first': `printf ' FAIL  test/a.test.ts > x\\n Test Files  1 failed (1)\\n      Tests  1 failed (1)\\n Test Files  1 failed | 2 passed (3)\\n      Tests  1 failed | 9 passed (10)\\n'; exit 1`,
  'a FAIL line that names no file': `printf ' FAIL  test/a.test.ts > x\\n FAIL  global setup\\n Test Files  1 failed | 2 passed (3)\\n      Tests  1 failed | 9 passed (10)\\n'; exit 1`,
  'a FAIL line after the summary': `printf ' FAIL  test/a.test.ts > x\\n Test Files  1 failed | 2 passed (3)\\n      Tests  1 failed | 9 passed (10)\\n FAIL  test/b.test.ts > y\\n'; exit 1`,
  'more names than failed files': `printf ' FAIL  test/a.test.ts > x\\n FAIL  test/b.test.ts > x\\n Test Files  1 failed | 2 passed (3)\\n      Tests  1 failed | 9 passed (10)\\n'; exit 1`,
  'fewer names than failed files': `printf ' FAIL  test/a.test.ts > x\\n Test Files  2 failed | 2 passed (4)\\n      Tests  2 failed | 9 passed (11)\\n'; exit 1`,
};
for (const [name, body] of Object.entries(LOOSE)) test(`the failing list is incomplete: ${name}`, () => {
  const f = fixture(`if [ "$I" = 2 ]; then ${body}; fi\n${PASS}`), r = run(argv(f));
  expect(r.code).toBe(1); expect(r.res.shards[1]).toMatchObject({ ok: false, exit: 1 });
  expect(r.res.failing_files_complete).toBe(false);
}, 30_000);

test('an unhandled error fails the shard on its own, even with exit 0 and passing totals', () => {
  const f = fixture(`if [ "$I" = 2 ]; then ${PASS}; printf '     Errors  2 errors\\n   Duration  3s\\n'; exit 0; fi\n${PASS}`), r = run(argv(f));
  expect(r.code).toBe(1); expect(r.res.ok).toBe(false);
  expect(r.res.shards.map((s: any) => s.ok)).toEqual([true, false, true, true]);
  expect(r.res.shards[1]).toMatchObject({ exit: 0, reason: 'errors outside a test' });
  expect(r.res.failing_files_complete).toBe(false);
}, 30_000);

test('an "Errors" line before the last summary belongs to something else', () => {
  expect(run(argv(fixture(`printf '     Errors  1 error\\n'; ${PASS}`))).code).toBe(0);
}, 30_000);

// The log parser of one shard dies or stutters: that shard has no evidence, so the run is not a pass.
const PARSER: Record<string, string> = {
  'dies before its record': 'exit 1',
  'dies silently with exit 0': 'exit 0',
  'dies after its record': '"$REAL" "$@"; exit 1',
  'prints its record twice': 'out="$("$REAL" "$@")"; printf "%s\\n%s\\n" "$out" "$out"; exit 0',
  'prints half a record': '"$REAL" "$@" | cut -f1-6; exit 0',
};
for (const [name, body] of Object.entries(PARSER)) test(`one parser ${name}: that shard fails`, () => {
  const f = fixture(PASS), bin = path.join(f.dir, 'bin'); fs.mkdirSync(bin);
  const real = spawnSync('sh', ['-c', 'command -v awk'], { encoding: 'utf8', timeout: 5000 }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'awk'), `#!/bin/bash\nREAL='${real}'\ncase "$*" in *'id=3 '*) ${body} ;; esac\nexec "$REAL" "$@"\n`, { mode: 0o755 });
  const r = run(argv(f), bin);
  expect(r.code).toBe(1); expect(r.res.ok).toBe(false); expect(r.res.shards.map((s: any) => [s.shard, s.ok])).toEqual([[1, true], [2, true], [3, false], [4, true]]);
  expect(r.res.shards[2].reason).toMatch(/log parser failed|no readable test summary/); expect(r.res.failing_files_complete).toBe(false);
}, 30_000);

test('failures it cannot name are reported as an incomplete list', () => {
  const f = fixture(`if [ "$I" = 1 ]; then echo 'database could not be created'; exit 3; fi\n${PASS}`), r = run(argv(f));
  expect(r.code).toBe(1); expect(r.res.failing_files).toEqual([]); expect(r.res.failing_files_complete).toBe(false);
}, 30_000);

test('database names stay within 50 bytes, distinct per shard and per long prefix; bad arguments start nothing', () => {
  const f = fixture(PASS), long = 'ab_' + 'x'.repeat(70);
  const names = [`${long}1`, `${long}2`].flatMap(p => run(argv(f, '2', p)).res.shards.map((s: any) => s.db));
  expect(new Set(names).size).toBe(4);
  for (const n of names) { expect(n).toMatch(/^[a-z0-9_]+$/); expect(n.length).toBeLessThanOrEqual(50); }
  const g = fixture(PASS);
  for (const bad of [argv(g, '0'), argv(g, '7'), argv(g, '2.5'), argv(g, '4', 'Ab-u1'), argv(g).slice(0, -2), [...argv(g), '--nope'], ['walk'], argv({ ...g, out: 'rel/out' })]) expect(run(bad).code).toBe(2);
  expect(fs.readdirSync(g.dir).filter(n => n.startsWith('args-'))).toEqual([]);
}, 30_000);

test('line and column behind a file name are dropped; a name printed under an earlier summary is not this run', () => {
  const at = run(argv(fixture(`printf ' FAIL  test/a.test.ts:12:3 > x\\n FAIL  test/b.test.ts:9:1\\n Test Files  2 failed | 1 passed (3)\\n      Tests  2 failed (2)\\n'; exit 1`), '1'));
  expect(at.res.failing_files).toEqual(['test/a.test.ts', 'test/b.test.ts']); expect(at.res.failing_files_complete).toBe(true);
  const two = run(argv(fixture(`printf ' FAIL  test/old.test.ts > x\\n Test Files  1 failed (1)\\n      Tests  1 failed (1)\\n FAIL  test/new.test.ts > x\\n Test Files  1 failed (1)\\n      Tests  1 failed (1)\\n'; exit 1`), '1'));
  expect(two.res.failing_files).toEqual(['test/new.test.ts']); expect(two.res.failing_files_complete).toBe(false);
}, 30_000);

test('a lock is never taken over, not even a dead one: the refusal says what to check', () => {
  const f = fixture(PASS); fs.mkdirSync(path.join(f.out, '.lock'), { recursive: true });
  for (const pid of [process.pid, spawnSync('true', [], { timeout: 5000 }).pid!]) {
    fs.writeFileSync(path.join(f.out, '.lock/pid'), String(pid));
    const r = run(argv(f)); expect(r.code).toBe(2);
    expect(r.err).toContain(`another run holds ${f.out}/.lock (pid ${pid})`); expect(r.err).toContain('check that no shard survived it');
    expect(fs.existsSync(path.join(f.dir, 'args-1'))).toBe(false); expect(fs.existsSync(path.join(f.out, '.lock/pid'))).toBe(true);
  }
}, 30_000);

test('an orphan keeps its databases: a new --out on the same prefix is refused, another prefix runs, a finished run frees it', async () => {
  const f = fixture(`if [ "$1" = ab_orphan_s1of1 ] && [ ! -e "$D/go" ]; then echo $$ > "$D/pid"; while [ ! -e "$D/go" ]; do sleep 0.1; done; fi\n${PASS}`);
  const p = spawn(helper, argv(f, '1', 'ab_orphan'), { stdio: 'ignore' }), gone = new Promise(r => p.on('close', r));
  await until(() => fs.existsSync(path.join(f.dir, 'pid')) && fs.readFileSync(path.join(f.dir, 'pid'), 'utf8').trim() !== '');
  const shard = Number(fs.readFileSync(path.join(f.dir, 'pid'), 'utf8')), next = { ...f, out: path.join(f.dir, 'out2') };
  try {
    p.kill('SIGKILL'); await gone; expect(alive(shard)).toBe(true);
    const r = run(argv(next, '1', 'ab_orphan')); expect(r.code).toBe(2); expect(r.err).toContain('suite-shards-ab_orphan-');
    expect(run(argv(next, '1', 'ab_other')).code).toBe(0); expect(run(argv(next, '1', 'ab_other')).code).toBe(0);
  } finally { fs.writeFileSync(path.join(f.dir, 'go'), ''); await until(() => !alive(shard)); }
}, 40_000);

for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]] as const) test(`${signal} stops the shards' whole process groups and nothing else`, async () => {
  // The runner's own child is what a signal to the runner alone would leave behind.
  // Each process reports the signal it received: a KILL at the end of the grace would not leave a mark.
  const name = signal.slice(3);
  const f = fixture(`mark() { echo ${name} > "$D/$1-$I"; exit 1; }
    ( trap 'mark got-child' ${name}; echo ready > "$D/up-$I"; while :; do sleep 0.1; done ) & echo $! > "$D/child-$I"
    trap 'mark got-runner' ${name}; echo $$ > "$D/pid-$I"; wait`);
  const other = spawn('sleep', ['300'], { stdio: 'ignore' }), p = spawn(helper, argv(f, '2'), { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = ''; p.stdout.on('data', d => { out += d; }); const exited = new Promise<number | null>(r => p.on('close', c => r(c)));
  try {
    const files = ['child-1', 'child-2', 'pid-1', 'pid-2'].map(n => path.join(f.dir, n)), ups = ['up-1', 'up-2'].map(n => path.join(f.dir, n));
    await until(() => [...files, ...ups].every(n => fs.existsSync(n) && fs.readFileSync(n, 'utf8').trim() !== ''));
    const pids = files.map(n => Number(fs.readFileSync(n, 'utf8')));
    process.kill(p.pid!, signal);
    expect(await exited).toBe(code);
    await until(() => pids.every(x => !alive(x)), 5000);
    // A background child of a non-interactive shell starts with INT ignored; the closing KILL is what ends it.
    for (const who of ['got-runner-1', 'got-runner-2', ...(name !== 'INT' ? ['got-child-1', 'got-child-2'] : [])]) expect([who, fs.existsSync(path.join(f.dir, who))]).toEqual([who, true]);
    expect(JSON.parse(out)).toMatchObject({ ok: false, interrupted: name });
    expect(alive(other.pid!)).toBe(true); expect(fs.existsSync(path.join(f.out, '.lock'))).toBe(false);
  } finally { other.kill('SIGKILL'); if (p.exitCode === null) p.kill('SIGKILL'); }
}, 40_000);
