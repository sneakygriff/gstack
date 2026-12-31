/**
 * bin/gstack-fork-check: the fork's guard against an upstream update that silently drops
 * the fork's own files, changes or installed skills, and the reset guard in /gstack-upgrade.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(import.meta.dir, '..');
const BIN = path.join(ROOT, 'bin/gstack-fork-check');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fork-check-')));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const env = (state: string) => ({
  ...process.env, HOME: tmp, GSTACK_HOME: state, GSTACK_STATE_ROOT: state,
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
});
function sh(cwd: string, cmd: string, args: string[], state = path.join(tmp, 'state')) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: env(state) });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
function git(cwd: string, ...args: string[]) {
  const r = sh(cwd, 'git', args);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`);
  return r.out.trim();
}
const write = (root: string, file: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const commit = (root: string, message: string) => { git(root, 'add', '-A'); git(root, 'commit', '-qm', message); };

let n = 0;
/** An upstream with one commit, and a fork commit that adds a skill and edits README.md. */
function fork() {
  const root = path.join(tmp, `repo-${++n}`);
  fs.mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  write(root, 'README.md', '# Toolkit\n\nUpstream introduction text.\n\nUpstream closing text.\n');
  write(root, 'other.md', 'Nothing of interest in here.\n');
  write(root, 'qa/SKILL.md.tmpl', 'name: qa\n');
  write(root, 'qa/SKILL.md', 'name: qa\n');
  commit(root, 'upstream');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  write(root, 'README.md', '# Toolkit\n\nUpstream introduction text.\nThe fork explains its own skill here.\n\nUpstream closing text.\n');
  write(root, 'mine/SKILL.md.tmpl', 'name: mine\n');
  write(root, 'mine/SKILL.md', 'name: mine\n');
  commit(root, 'fork work');
  const check = (...args: string[]) => sh(root, BIN, [...args, '--root', root], path.join(root, '.state'));
  expect(check('refresh').code).toBe(0);
  commit(root, 'list');
  return { root, check };
}

describe('gstack-fork-check tree', () => {
  // Value: protects=the real loss of 2026-12, when a merge took upstream's README whole;
  //   fails_when=a dropped change or file passes; why_new=nothing flagged that loss; seam=none; no_claim=that kept text still works
  test('names a change that upstream overwrote and a file that is gone', () => {
    const { root, check } = fork();
    expect(check('tree').code).toBe(0);
    write(root, 'README.md', '# Toolkit\n\nRewritten by upstream.\n');
    fs.rmSync(path.join(root, 'mine'), { recursive: true });
    const r = check('tree');
    expect(r.code).toBe(1);
    expect(r.out).toContain('The fork explains its own skill here.');
    expect(r.out).toContain('file gone: mine/SKILL.md.tmpl');
  });

  // Value: protects=upstream splitting a file does not read as a loss; fails_when=moved text is reported lost;
  //   why_new=autoplan's skip list moved into a section; seam=none; no_claim=the new place is the right one
  test('text found in another file is moved, not lost', () => {
    const { root, check } = fork();
    write(root, 'README.md', '# Toolkit\n');
    write(root, 'other.md', 'The fork explains its own skill here.\n');
    const r = check('tree');
    expect(r.code).toBe(0);
    expect(r.out).toContain('moved: README.md -> other.md');
  });

  // Value: protects=a loss cannot be written off by regenerating the list; fails_when=refresh succeeds on a lossy tree;
  //   why_new=refresh is the obvious way to silence the check; seam=none; no_claim=human judgement on accepted losses
  test('refresh refuses a lossy tree until the loss is accepted', () => {
    const { root, check } = fork();
    write(root, 'README.md', '# Toolkit\n\nRewritten by upstream.\n');
    commit(root, 'lossy merge');
    expect(check('refresh').code).toBe(1);
    expect(check('tree').code).toBe(1);
    expect(check('refresh', '--accept-losses').code).toBe(0);
    expect(check('tree').code).toBe(0);
  });

  // Value: protects=the list refreshed before the merge commit names only fork work; fails_when=upstream's new files land on it;
  //   why_new=the v1.116.1 merge first listed 17,000 upstream lines; seam=none; no_claim=which side a conflict took
  test('refresh during an uncommitted upstream merge leaves upstream\'s own work off the list', () => {
    const { root, check } = fork();
    git(root, 'switch', '-qc', 'upstream', 'origin/main');
    write(root, 'theirs/SKILL.md.tmpl', 'name: theirs\n');
    write(root, 'other.md', 'Upstream rewrote this sentence itself.\n');
    commit(root, 'upstream moves on');
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(root, 'switch', '-q', 'main');
    git(root, 'merge', '-q', '--no-commit', '--no-ff', 'origin/main');
    expect(check('refresh').code).toBe(0);
    const list = JSON.parse(fs.readFileSync(path.join(root, 'docs/fork/must-survive.json'), 'utf8'));
    expect(list.upstream_base).toBe(git(root, 'rev-parse', 'origin/main'));
    expect(list.skills).toEqual(['mine']);
    expect(Object.keys(list.changes)).toEqual(['README.md']);
  });

  // Value: protects=a broken or missing list is an error, never a pass; fails_when=exit 0 without having checked anything;
  //   why_new=a guard that cannot run must say so; seam=none; no_claim=repair
  test('an unreadable list is exit 2', () => {
    const { root, check } = fork();
    write(root, 'docs/fork/must-survive.json', '{');
    expect(check('tree').code).toBe(2);
    fs.rmSync(path.join(root, 'docs/fork/must-survive.json'));
    expect(check('tree').code).toBe(2);
  });

  // Value: protects=this repository's own fork work; fails_when=a merge drops something on the list;
  //   why_new=runs the guard in the free suite; seam=none; no_claim=behavior of the listed files
  test('this checkout still has everything on its list', () => {
    const r = sh(ROOT, BIN, ['tree']);
    expect(r.out).toContain('are present');
    expect(r.code).toBe(0);
  });
});

describe('gstack-fork-check after-setup', () => {
  function installed() {
    const f = fork();
    const skills = path.join(tmp, `skills-${n}`);
    fs.mkdirSync(skills);
    fs.symlinkSync(f.root, path.join(skills, 'gstack'));
    const link = (name: string, target = path.join(f.root, name)) => fs.symlinkSync(target, path.join(skills, name));
    link('qa'); link('mine');
    return { ...f, skills, link, after: (...a: string[]) => f.check('after-setup', '--skills-dir', skills, ...a) };
  }

  // Value: protects=setup's Core default unlinking the rest; fails_when=a skill vanishes quietly, or the warning stops before it is fixed;
  //   why_new=setup did this on the 1.110.3 go-live; seam=none; no_claim=which pack the user wants
  test('warns until a skill that was installed is back, or its absence is accepted', () => {
    const { skills, link, after, check } = installed();
    expect(after().code).toBe(0);
    fs.unlinkSync(path.join(skills, 'qa'));
    for (let i = 0; i < 2; i++) {
      const r = after('--quiet');
      expect(r.code).toBe(1);
      expect(r.out).toContain('not installed: qa');
      expect(r.out).toContain('--pack full');
    }
    link('qa');
    expect(after().code).toBe(0);
    fs.unlinkSync(path.join(skills, 'qa'));
    expect(check('accept-skills', '--skills-dir', skills).code).toBe(0);
    expect(after().code).toBe(0);
  });

  // Value: protects=the fork's own skills on a first install; fails_when=they are missing and nothing says so;
  //   why_new=no earlier record exists to compare with; seam=none; no_claim=other skills on a first install
  test('names a fork skill that a first install leaves out', () => {
    const { skills, after } = installed();
    fs.unlinkSync(path.join(skills, 'mine'));
    expect(after().out).toContain('not installed: mine');
  });

  // Value: protects=no false alarm for a retired skill, a user's own skill, or another checkout's folder;
  //   fails_when=any of them is reported as a missing gstack skill; why_new=all three exist on a real machine; seam=none; no_claim=none
  test('a retired skill is said once; foreign skills and other checkouts are left alone', () => {
    const { root, skills, after } = installed();
    fs.mkdirSync(path.join(tmp, 'own'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'own/SKILL.md'), 'name: own\n');
    fs.symlinkSync(path.join(tmp, 'own'), path.join(skills, 'own'));
    expect(after().out).toContain('2 skills installed');
    fs.unlinkSync(path.join(skills, 'own'));
    expect(after().code).toBe(0);
    fs.unlinkSync(path.join(skills, 'qa'));
    fs.rmSync(path.join(root, 'qa'), { recursive: true });
    const first = after();
    expect(first.code).toBe(0);
    expect(first.out).toContain('no longer part of gstack, so uninstalled: qa');
    expect(after().out).not.toContain('no longer part');
    fs.unlinkSync(path.join(skills, 'gstack'));
    fs.symlinkSync(tmp, path.join(skills, 'gstack'));
    fs.unlinkSync(path.join(skills, 'mine'));
    expect(after()).toEqual({ code: 0, out: '' });
  });
});

describe('/gstack-upgrade reset fallback', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'gstack-upgrade/SKILL.md'), 'utf8');
  const fence = [...doc.matchAll(/```bash\n([\s\S]*?)```/g)].map(m => m[1]!).find(b => b.includes('RESET_REFUSED'));

  function run(own: boolean) {
    const root = path.join(tmp, `install-${++n}`);
    fs.mkdirSync(root);
    git(root, 'init', '-q', '-b', 'main');
    write(root, 'VERSION', '1\n');
    write(root, 'bin/gstack-config', '');
    write(root, 'setup', '#!/bin/sh\necho SETUP_RAN\n');
    fs.chmodSync(path.join(root, 'setup'), 0o755);
    commit(root, 'one');
    const old = git(root, 'rev-parse', 'HEAD');
    write(root, 'VERSION', '2\n');
    commit(root, 'two');
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(root, 'checkout', '-q', '-B', 'main', old);
    if (own) { write(root, 'mine.md', 'mine\n'); commit(root, 'own work'); }
    write(root, 'VERSION', 'edited\n');
    const head = git(root, 'rev-parse', 'HEAD');
    const r = sh(tmp, 'bash', ['-c', `INSTALL_DIR='${root}'; UPSTREAM_REF=origin/main\n${fence}`]);
    return { ...r, moved: git(root, 'rev-parse', 'HEAD') !== head, version: fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim(), stash: git(root, 'stash', 'list') };
  }

  // Value: protects=the fork's commits when an agent runs the block whatever the user or the prose said;
  //   fails_when=the block stashes, resets or runs setup on a checkout with its own commit; why_new=upstream offers that reset; seam=setup stub;
  //   no_claim=a reset typed by hand
  test('refuses, touching nothing, when the checkout has a commit of its own', () => {
    expect(fence).toBeDefined();
    const r = run(true);
    expect(r).toMatchObject({ code: 1, moved: false, version: 'edited', stash: '' });
    expect(r.out).toContain('RESET_REFUSED: 1 commit(s)');
    expect(r.out).not.toContain('SETUP_RAN');
  });

  // Value: protects=the fallback still works for a plain upstream checkout (control); fails_when=the guard refuses everyone;
  //   why_new=proves the refusal above comes from the commit; seam=setup stub; no_claim=setup itself
  test('still resets a checkout that has none, keeping edits in the stash', () => {
    const r = run(false);
    expect(r).toMatchObject({ code: 0, moved: true, version: '2' });
    expect(r.stash).toContain('stash@{0}');
    expect(r.out).toContain('SETUP_RAN');
  });
});
