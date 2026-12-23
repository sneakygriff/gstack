import { test, expect, afterEach } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const helper = path.resolve(import.meta.dir, '../bin/gstack-check-run');
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-run-'))); dirs.push(dir);
  const wt = path.join(dir, 'wt with space');
  const git = (...a: string[]) => spawnSync('git', ['-C', wt, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' }).stdout.trim();
  fs.mkdirSync(path.join(wt, 'sub'), { recursive: true }); git('init', '-q');
  fs.writeFileSync(path.join(wt, 'sub/a.txt'), 'a\n'); git('add', '.'); git('commit', '-qm', 'one');
  return { dir, wt, git, out: path.join(dir, 'runs/r1'), spec: path.join(dir, 'spec.json'), head: git('rev-parse', 'HEAD') };
}
type F = ReturnType<typeof fixture>;
const argv = (f: F, spec: unknown, o: Partial<F> = {}) => {
  fs.writeFileSync(f.spec, typeof spec === 'string' ? spec : JSON.stringify(spec));
  return ['--spec', f.spec, '--cwd', o.wt ?? f.wt, '--out', o.out ?? f.out];
};
function run(args: string[], env = {}) {
  const r = spawnSync(helper, args, { encoding: 'utf8', timeout: 30_000, env: { ...process.env, ...env } });
  return { code: r.status, err: r.stderr, rc: r.stdout.startsWith('{') ? JSON.parse(r.stdout) : null };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(f: () => boolean, ms = 10_000) { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await Bun.sleep(25); } }

test('the receipt holds the exact commands, their own exit codes and logs, and the unchanged clean head', () => {
  const f = fixture(), odd = `printf '%s\\n' "a  b" 'it'\\''s' && pwd && echo "$GSTACK_CHECK_OUT"`;
  const r = run(argv(f, [{ id: 'one', command: odd }, { id: 'two', command: 'cat; test -f sub/a.txt' }]));
  expect(r.code).toBe(0);
  expect(r.rc).toMatchObject({ cwd: f.wt, head_before: f.head, head_after: f.head, clean_before: true, clean_after: true });
  expect(r.rc.entries.map((e: any) => [e.id, e.command, e.exit_code, e.log])).toEqual([['one', odd, 0, `${f.out}/1.log`], ['two', 'cat; test -f sub/a.txt', 0, `${f.out}/2.log`]]);
  expect(r.rc.entries.every((e: any) => Number.isInteger(e.seconds))).toBe(true);
  expect(fs.readFileSync(`${f.out}/1.log`, 'utf8')).toBe(`a  b\nit's\n${f.wt}\n${f.out}\n`);
  expect(JSON.parse(fs.readFileSync(`${f.out}/receipt.json`, 'utf8'))).toEqual(r.rc);
}, 30_000);

test('a failure is recorded, never stops the rest, and a pipe does not hide it', () => {
  const f = fixture(), r = run(argv(f, [{ id: 'a', command: 'exit 7' }, { id: 'b', command: 'false | cat' }, { id: 'c', command: 'true' }]));
  expect(r.code).toBe(1); expect(r.rc.entries.map((e: any) => e.exit_code)).toEqual([7, 1, 0]);
}, 30_000);

test('a failing first command stops the entry, across ";" and across lines', () => {
  const f = fixture(), r = run(argv(f, [{ id: 'a', command: 'false; true' }, { id: 'b', command: 'false\ntrue' }, { id: 'c', command: `false; touch '${f.dir}/ran'` }, { id: 'd', command: 'true; true' }]));
  expect(r.code).toBe(1); expect(r.rc.entries.map((e: any) => e.exit_code)).toEqual([1, 1, 1, 0]); expect(fs.existsSync(`${f.dir}/ran`)).toBe(false);
  // what the shell cannot stop is refused before a spec is written (autobuilder placeFree)
}, 30_000);

test('a moved head or a dirty tree shows in the receipt and is never exit 0', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.wt, 'new.txt'), 'x');
  const dirty = run(argv(f, [{ id: 'a', command: 'rm new.txt' }]));
  expect(dirty.code).toBe(1); expect(dirty.rc).toMatchObject({ clean_before: false, clean_after: true });
  const left = run(argv(f, [{ id: 'a', command: 'echo x > left.txt' }], { out: `${f.dir}/runs/r2` }));
  expect(left.code).toBe(1); expect(left.rc).toMatchObject({ clean_before: true, clean_after: false });
  fs.rmSync(path.join(f.wt, 'left.txt'));
  const moved = run(argv(f, [{ id: 'a', command: 'git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m two' }], { out: `${f.dir}/runs/r3` }));
  expect(moved.code).toBe(1); expect(moved.rc.head_before).toBe(f.head); expect(moved.rc.head_after).toBe(f.git('rev-parse', 'HEAD')); expect(moved.rc.head_after).not.toBe(f.head);
}, 30_000);

test('refuses a used --out, a bad spec and anything that is not the root of a worktree, and runs nothing', () => {
  const f = fixture(), touch = [{ id: 'a', command: `touch '${f.dir}/ran'` }];
  fs.mkdirSync(f.out, { recursive: true });
  expect(run(argv(f, touch)).code).toBe(2);
  const fresh = { out: `${f.dir}/runs/r9` };
  for (const bad of ['[]', '{}', 'nope', '[{"id":"a"}]', '[{"id":"a","command":" "}]', '[{"id":"","command":"true"}]', JSON.stringify([touch[0], touch[0]])]) expect(run(argv(f, bad, fresh)).code).toBe(2);
  expect(run(argv(f, touch, { ...fresh, wt: path.join(f.wt, 'sub') })).code).toBe(2);
  expect(run(argv(f, touch, { ...fresh, wt: f.dir })).code).toBe(2);
  expect(run(argv(f, touch, { out: 'relative' })).code).toBe(2);
  expect(fs.existsSync(`${f.dir}/ran`)).toBe(false); expect(fs.existsSync(fresh.out)).toBe(false);
}, 60_000);

test('an inherited GIT_DIR never decides which repository the receipt is about', () => {
  const f = fixture(), g = fixture();
  g.git('commit', '-q', '--allow-empty', '-m', 'other'); // two equal commits in one second would have one SHA
  expect(g.git('rev-parse', 'HEAD')).not.toBe(f.head);
  expect(run(argv(f, [{ id: 'a', command: 'true' }]), { GIT_DIR: path.join(g.wt, '.git') }).rc.head_before).toBe(f.head);
}, 30_000);

for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]] as const) test(`${sig} reaches the running command and its children, and leaves no receipt`, async () => {
  const f = fixture();
  // the child ignores nothing; its grandchild must go too, and the next entry must never start
  const args = argv(f, [{ id: 'a', command: `trap 'exit 3' TERM INT HUP; sleep 300 & echo $! > '${f.dir}/kid'; echo $$ > '${f.dir}/pid'; wait` }, { id: 'b', command: `touch '${f.dir}/second'` }]);
  const p = spawn(helper, args, { stdio: 'ignore' });
  const done = new Promise<number | null>((ok) => p.on('exit', (c) => ok(c)));
  await until(() => fs.existsSync(`${f.dir}/pid`) && fs.readFileSync(`${f.dir}/pid`, 'utf8').trim() !== '');
  const t0 = Date.now(); p.kill(sig);
  expect(await done).toBe(code);
  // the signal itself stopped them, not the KILL after 20 s; a shell's `&` children ignore INT by design, so there it is the KILL
  if (sig !== 'SIGINT') expect(Date.now() - t0).toBeLessThan(15_000);
  for (const n of ['kid', 'pid']) { const pid = Number(fs.readFileSync(`${f.dir}/${n}`, 'utf8')); await until(() => !alive(pid)); }
  expect(fs.existsSync(`${f.dir}/second`)).toBe(false); expect(fs.existsSync(`${f.out}/receipt.json`)).toBe(false);
}, 60_000);
