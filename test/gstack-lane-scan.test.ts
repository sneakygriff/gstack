/**
 * bin/gstack-lane scan — the read-only pre-push guard (same history scan as `commit`). Sandboxed repos only.
 * Clean evidence is an explicit four-line answer; everything else is a refusal, and nothing is ever written.
 */
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import * as fs from 'fs';
import * as path from 'path';
import { makeLaneHarness } from './helpers/gstack-lane-harness';

const H = makeLaneHarness('gstack-lane-scan');
const { mkSandbox, lane, sh, mkRepo } = H;
beforeAll(() => H.setup());
afterAll(() => H.teardown());

const g = (repo: string, ...a: string[]) => sh('git', a, repo);
const put = (repo: string, f: string, body: string) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), body); };
const commit = (repo: string, f: string, body = 'x\n') => { put(repo, f, body); g(repo, 'add', '-A', '-f'); g(repo, 'commit', '-qm', f); return g(repo, 'rev-parse', 'HEAD'); };
/** Everything a scan could have changed: refs, HEAD, reflog, the index file (bytes AND mtime), objects, worktree status. */
function state(repo: string) {
  const idx = path.join(repo, '.git', 'index');
  return JSON.stringify([g(repo, 'for-each-ref'), g(repo, 'rev-parse', 'HEAD'), g(repo, 'reflog'), g(repo, 'count-objects', '-v'),
    fs.readFileSync(idx).toString('base64'), fs.statSync(idx).mtimeMs, fs.existsSync(`${idx}.lock`)]);
}
function setup() {
  const sb = mkSandbox();
  const repo = mkRepo(`scan-${path.basename(sb.dir)}`);
  const base = g(repo, 'rev-parse', 'HEAD');
  return { sb, repo, base, scan: (b = base, cwd = repo, extra: string[] = []) => lane(sb, ['scan', '--cwd', cwd, '--base', b, ...extra]) };
}

describe('bin/gstack-lane scan', () => {
  test('a clean branch prints the exact scanned head and changes nothing (not even a stale index)', () => {
    const { repo, base, scan } = setup();
    commit(repo, 'a.ts');
    const head = commit(repo, 'b.ts');
    // same content, new mtime: a plain `git status` would refresh and rewrite the index here
    fs.utimesSync(path.join(repo, 'a.ts'), new Date(1e9), new Date(1e9));
    const before = state(repo);
    const r = scan();
    expect(r.out.trim().split('\n')).toEqual(['scan=clean', `scanned_head=${head}`, `base_sha=${base}`, 'commits=2']);
    expect(r.code).toBe(0);
    expect(state(repo)).toBe(before);
  }, 30_000);

  test('a credential path in ANY commit is refused, even when a later commit removed it; the history stays as it was', () => {
    const { repo, scan } = setup();
    const bad = commit(repo, 'deploy/.env.production', 'K=V\n');
    g(repo, 'rm', '-q', 'deploy/.env.production');
    g(repo, 'commit', '-qm', 'gone');
    const before = state(repo);
    const r = scan();
    expect(r.code).toBe(1);
    expect(r.out).toContain(`secret_path=deploy/.env.production commit=${bad}`);
    expect(r.out).not.toContain('scan=clean');
    expect(state(repo)).toBe(before);
  }, 30_000);

  test('a credential path that only a merge brought in is refused', () => {
    const { repo, scan } = setup();
    const main = g(repo, 'symbolic-ref', '--short', 'HEAD');
    g(repo, 'checkout', '-qb', 'side');
    commit(repo, 'server.pem');
    g(repo, 'checkout', '-q', main);
    commit(repo, 'c.ts');
    g(repo, 'merge', '-q', '--no-ff', '-m', 'merge side', 'side');
    const r = scan();
    expect(r.code).toBe(1);
    expect(r.out).toContain('secret_path=server.pem commit=net');
  }, 30_000);

  test('a dirty tree is refused, never staged or committed: modified, staged and untracked', () => {
    for (const dirty of ['modified', 'staged', 'untracked'] as const) {
      const { repo, scan } = setup();
      commit(repo, 'a.ts');
      put(repo, dirty === 'untracked' ? 'new/file.ts' : 'a.ts', 'changed\n');
      if (dirty === 'staged') g(repo, 'add', '-A');
      const before = state(repo), st = g(repo, '--no-optional-locks', 'status', '--porcelain');
      const r = scan();
      expect([dirty, r.code, r.out.trim()]).toEqual([dirty, 1, 'dirty=true']);
      expect(state(repo)).toBe(before);
      expect(g(repo, '--no-optional-locks', 'status', '--porcelain')).toBe(st);
    }
  }, 60_000);

  test('no usable evidence is a refusal: unrelated base, detached HEAD, subdirectory, unreadable history', () => {
    const { repo, base, scan } = setup();
    const mid = commit(repo, 'sub/a.ts');
    commit(repo, 'b.ts');
    const sibling = g(repo, 'commit-tree', '-p', base, '-m', 'sibling', `${base}^{tree}`); // in this repository, but not an ancestor
    const none = (r: { code: number | null; out: string }) => { expect(r.code).toBe(1); expect(r.out).not.toContain('scan=clean'); };
    none(scan(sibling));
    none(scan('f'.repeat(40)));
    none(scan(base, path.join(repo, 'sub')));
    const tree = g(repo, 'rev-parse', `${mid}^{tree}`);
    const obj = path.join(repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2));
    fs.renameSync(obj, `${obj}.away`); // the middle commit can no longer be enumerated
    none(scan());
    fs.renameSync(`${obj}.away`, obj);
    expect(scan().code).toBe(0);
    g(repo, 'checkout', '-q', '--detach');
    none(scan());
  }, 60_000);

  test('usage: --cwd and --base are required and a message is not an option', () => {
    const { sb, repo, base, scan } = setup();
    expect(lane(sb, ['scan', '--cwd', repo]).code).toBe(2);
    expect(lane(sb, ['scan', '--base', base]).code).toBe(2);
    expect(scan(base, repo, ['-m', 'x']).code).toBe(2);
    expect(scan('--all').code).toBe(2);
  }, 30_000);
});
