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

// ---- what a failed log says: real vitest output (paths replaced, @HEX@ = the random schema suffix) ----
const FIX = path.join(import.meta.dir, 'fixtures/check-run');
const log = (name: string, root: string, hex = '47fc906d6cca', edit: (s: string) => string = (s) => s) => edit(fs.readFileSync(path.join(FIX, `${name}.txt`), 'utf8').replaceAll('@ROOT@', root).replaceAll('@HEX@', hex));
function read(text: string, root: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-run-')); dirs.push(dir);
  fs.writeFileSync(path.join(dir, 'x.log'), text);
  const r = spawnSync(helper, ['failures', '--log', path.join(dir, 'x.log'), '--root', root], { encoding: 'utf8', timeout: 30_000 });
  expect([r.status, r.stderr]).toEqual([0, '']);
  return JSON.parse(r.stdout) as { files: { file: string; failures: { name: string; error: string }[] }[]; failing_files_count: number; complete: boolean };
}
const swap = (a: string | RegExp, b: string) => (s: string) => { const t = s.replace(a, () => b); expect(t).not.toBe(s); return t; };

for (const [name, n] of [['seed-defang', 1], ['product-id-band', 6], ['mix', 13]] as const) test(`${name}: two runs in other checkouts with other random suffixes give the same failures`, () => {
  const a = read(log(name, '/srv/lane'), '/srv/lane'), b = read(log(name, '/srv/run/wt/u1-suite-base', 'c89a9ef6ad32'), '/srv/run/wt/u1-suite-base');
  expect(a).toEqual(b); expect(a.complete).toBe(true); expect(a.files.flatMap((f) => f.failures)).toHaveLength(n); expect(a.failing_files_count).toBe(a.files.length);
  for (const f of a.files.flatMap((x) => x.failures)) expect(f.error).toMatch(/^[0-9a-f]{16} \S/);
  expect(JSON.stringify(a)).not.toContain('/srv/');
});

test('a bare class line goes on to the message, the frames and source excerpts do not count', () => {
  const e = read(log('seed-defang', '/srv/lane'), '/srv/lane').files[0].failures[0];
  expect(e.name).toBe('seed defang — create-only NOOP proof suite (catalog-b1 T9)');
  expect(e.error).toContain('PrismaClientKnownRequestError: | Invalid `db.category.count()` invocation in | <root>/test/seed-defang.integration.test.ts:L:C | The table `seed_defang_test_<hex>.categories` does not exist');
  const moved = read(log('seed-defang', '/srv/lane', undefined, (s) => swap(/→ 163 /, '→ 171 ')(swap(':163:19', ':171:19')(s))), '/srv/lane');
  expect(moved.files[0].failures[0]).toEqual(e);
});

// each edit is another failure under the same heading
const OTHER: Record<string, [string, string | RegExp, string]> = {
  'the code': ['seed-defang', "code: 'P2021'", "code: 'P2022'"],
  'the table': ['seed-defang', /\.categories` does/, '.hours` does'],
  'the class': ['seed-defang', /\nPrismaClientKnownRequestError: \n/, '\nPrismaClientValidationError: \n'],
  'a received value': ['mix', /\+ 2\n/, '+ 7\n'],
  'a hex value that is compared': ['mix', 'Received: "tok_ab12cd34ef"', 'Received: "tok_ab12cd36ef"'],
  'the cause': ['mix', 'Caused by: TypeError: inner x', 'Caused by: TypeError: inner y'],
  'a line after an empty one': ['mix', '\nline two at', '\nline 2 at'],
  'a digit-only suffix': ['mix', 'db_ab12cd34ef', 'db_1234567890'],
};
for (const [what, [name, a, b]] of Object.entries(OTHER)) test(`another failure is told apart by ${what}`, () => {
  const x = read(log(name, '/srv/lane'), '/srv/lane'), y = read(log(name, '/srv/lane', undefined, swap(a, b)), '/srv/lane');
  expect(y.complete).toBe(true); expect(y.files).not.toEqual(x.files); expect(y.files.map((f) => f.failures.map((e) => e.name))).toEqual(x.files.map((f) => f.failures.map((e) => e.name)));
});

test('compared values keep their random-looking parts whoever throws the error', () => {
  for (const m of ['Error: expected tok_ab12cd3XX, got none', 'Error: Received tok_ab12cd3XX', 'AssertionError: tok_ab12cd3XX == none']) {
    const [x, y] = ['4e', '5f'].map((v) => read(log('mix', '/srv/lane', undefined, swap('\nError: outer\n', `\n${m.replace('XX', v)}\n`)), '/srv/lane'));
    expect(x.complete).toBe(true); expect(x).not.toEqual(y);
  }
});

test('one name can stand for several failures, and merged headings keep their own', () => {
  const { files } = read(log('mix', '/srv/lane'), '/srv/lane'), of = (f: string) => files.find((x) => x.file === f)!.failures;
  const each = of('test/mix.test.ts').filter((e) => e.name === 's > each').map((e) => e.error);
  expect(each).toHaveLength(3); expect(new Set(each).size).toBe(2);
  expect(of('test/hook.test.ts').map((e) => e.name)).toEqual(['h1', 'h2']);
  expect(of('test/imp.test.ts')).toEqual([{ name: '', error: expect.stringContaining("Cannot find module '../src/missing' imported from <root>/test/imp.test.ts") }]);
});

const OPEN: Record<string, [string, string | RegExp, string]> = {
  'no summary (cut off)': ['seed-defang', /\n Test Files [^]*/, '\n'],
  'two summaries': ['seed-defang', /\n Test Files .*/, '\n Test Files  1 failed (1)\n Test Files  1 failed (1)'],
  'more failed files than headings': ['seed-defang', 'Test Files  1 failed', 'Test Files  2 failed'],
  'more failed tests than listed': ['product-id-band', 'Tests  6 failed', 'Tests  7 failed'],
  'a lost heading': ['product-id-band', /\n FAIL [^\n]*\(3\)[^]*?\[4\/6\]⎯+/, ''],
  'an error outside a test': ['seed-defang', '\n   Start at', '\n     Errors  1 error\n   Start at'],
  'a bare class and nothing else': ['mix', '\nError: connect refused\n', '\nError: \n'],
  'an empty error': ['mix', '\nError: shared boom\n', '\n'],
  'a heading without a file': ['seed-defang', ' FAIL  test/seed-defang.integration.test.ts >', ' FAIL  something >'],
};
for (const [what, [name, a, b]] of Object.entries(OPEN)) test(`complete is false: ${what}`, () => {
  const code = (s: string) => (what.startsWith('a bare') ? swap(/::error[^\n]*\n/, '')(s) : s);
  expect(read(log(name, '/srv/lane', undefined, (s) => code(swap(a, b)(s))), '/srv/lane').complete).toBe(false);
});
test('a bare class with a code is enough; output of another runner is not', () => {
  expect(read(log('mix', '/srv/lane', undefined, swap('\nError: connect refused\n', '\nError: \n')), '/srv/lane').complete).toBe(true);
  for (const text of ['', 'src/a.ts(1,2): error TS2304\n', 'test/a.test.ts:\n(fail) adds [0.1ms]\n\n 0 pass\n 1 fail\n']) expect(read(text, '/srv/lane')).toEqual({ files: [], failing_files_count: 0, complete: false });
});

// two failures of one title; the console shows no code, the annotations do
const pair = (...codes: (string | null)[]) => (s: string) => {
  const line = s.match(/::error [^\n]*\n/)![0], as = (c: string | null) => line.replace('s > coded', 's > caused').replace(/Serialized Error: \{[^}]*\}/, c ? `Serialized Error: { code: '${c}' }` : '');
  return swap(line, line + codes.map(as).join(''))(s);
};
test('annotation codes that differ under one title are never dropped silently', () => {
  const of = (...codes: (string | null)[]) => read(log('mix', '/srv/lane', undefined, pair(...codes)), '/srv/lane');
  const err = (r: ReturnType<typeof read>) => r.files.flatMap((f) => f.failures).find((e) => e.name === 's > caused')!.error;
  expect(of('23505', '23503').complete).toBe(false); expect(of('23505', null).complete).toBe(false);
  const same = of('23505', '23505'); expect(same.complete).toBe(true); expect(err(same)).toContain('code: 23505');
  // a code in the console text needs no annotation
  const own = read(log('mix', '/srv/lane', undefined, (s) => pair('23505', '23503')(swap('Caused by: TypeError: inner x', "Serialized Error: { code: '23505' }\nCaused by: TypeError: inner x")(s))), '/srv/lane');
  expect(own.complete).toBe(true); expect(err(own)).toContain('code: 23505');
});

test('the vitest project is part of the name, the file stays the plain path', () => {
  const at = (label: string, title: string) => read(log('mix', '/srv/lane', undefined, (s) => swap('title=test/mix.test.ts > s > coded', `title=${title}test/mix.test.ts > s > coded`)(swap(' FAIL  test/mix.test.ts > s > coded', ` FAIL  ${label} test/mix.test.ts > s > coded`)(s))), '/srv/lane');
  const none = read(log('mix', '/srv/lane'), '/srv/lane'), node = at('|node|', '[node] '), browser = at('|browser|', '[browser] ');
  const coded = (r: typeof none) => r.files.find((f) => f.file === 'test/mix.test.ts')!.failures.find((e) => e.name.endsWith('s > coded'))!;
  expect(node.files.map((f) => f.file)).toEqual(none.files.map((f) => f.file)); expect([coded(node).name, coded(browser).name]).toEqual(['[node] s > coded', '[browser] s > coded']);
  expect(coded(node).error).toContain('code: ECONNREFUSED'); expect(coded(node).error).not.toBe(coded(browser).error);
  expect(at(' node ', '[node] ')).toEqual(node); // the label of a coloured log, colours removed
  // vitest counts a file once per project it fails in
  const both = read(log('mix', '/srv/lane', undefined, (t) => swap('Test Files  3 failed', 'Test Files  4 failed')(swap(' FAIL  test/mix.test.ts > s > string', ' FAIL  |node| test/mix.test.ts > s > string')(t))), '/srv/lane');
  expect([both.complete, both.failing_files_count]).toEqual([true, 3]);
});

test('the receipt carries what the logs of failed entries say, with the checkout as the root', () => {
  const f = fixture(), cat = (n: string, name: string) => { fs.writeFileSync(`${f.dir}/${n}.txt`, log(name, f.wt)); return `cat '${f.dir}/${n}.txt' && exit 1`; };
  const shards = JSON.stringify({ ok: false, failing_files: ['test/a.test.ts', 'test/b.test.ts'], failing_files_count: 2, failing_files_complete: true, wall_seconds: 3 });
  const r = run(argv(f, [{ id: 'one', command: cat('one', 'product-id-band') }, { id: 'many', command: cat('many', 'mix') }, { id: 'lint', command: 'echo no; false' }, { id: 'suite', command: `echo '${shards}'; false` }, { id: 'ok', command: `cat '${f.dir}/one.txt'` }]));
  const [one, many, lint, suite, ok] = r.rc.entries;
  expect(one).toMatchObject({ exit_code: 1, failing_files: ['test/product-id-band.integration.test.ts'], failing_files_count: 1, failing_files_complete: true, log: `${f.out}/1.log` });
  expect(one.failures).toEqual(read(log('product-id-band', '/srv/x'), '/srv/x').files[0].failures);
  expect(many).toMatchObject({ failing_files_count: 3, failing_files_complete: true }); expect(many.failures).toBeUndefined();
  expect(lint).toMatchObject({ exit_code: 1, failing_files: [], failing_files_complete: false });
  expect(suite).toMatchObject({ failing_files: ['test/a.test.ts', 'test/b.test.ts'], failing_files_count: 2, failing_files_complete: true });
  expect(Object.keys(ok).sort()).toEqual(['command', 'exit_code', 'id', 'log', 'seconds']);
}, 30_000);
