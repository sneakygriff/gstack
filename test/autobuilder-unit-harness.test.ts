// autobuilder-loop/autobuilder-unit.js — the reference unit workflow of /autobuilder-loop.
// Runs the mock harness (one test per scenario), the sensitive-path classifier samples, the remote-URL samples
// against the script's real in-shell validator, the byte-stability check, the PATCH setup block, the
// runtime-equivalent parse and the forbidden-name check. Hermetic: no network and no real gh / codex / claude; the
// only subprocesses are bash and git on scratch repositories under os.tmpdir(), removed after each use.
// Fixtures: test/fixtures/autobuilder-unit/{lib,harness,classifier-samples,remote-samples,stable}.mjs
import { describe, test, expect, setDefaultTimeout } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
// The Workflow runtime compiles this file's body rather than importing it as a JS module.
// Import its actual bytes for the source checks, and bind the harness loader to those same bytes below.
import workflowSource from '../autobuilder-loop/autobuilder-unit.js' with { type: 'text' }

const ROOT = path.join(import.meta.dir, '..')
const SCRIPT = path.join(ROOT, 'autobuilder-loop', 'autobuilder-unit.js')
const FIX = path.join(import.meta.dir, 'fixtures', 'autobuilder-unit')
const POSIX = process.platform !== 'win32' // bash + git scratch repositories
// every test here spawns bash / git / jq / perl subprocesses: under load the bun default (5 s) is a flake, not a signal;
// every sync spawn is bounded by SUB_TIMEOUT_MS
setDefaultTimeout(120_000)

const { scenarios, runScenario } = await import(path.join(FIX, 'harness.mjs'))
const { runClassifierSamples } = await import(path.join(FIX, 'classifier-samples.mjs'))
const { runRemoteSamples } = await import(path.join(FIX, 'remote-samples.mjs'))
const { runStable } = await import(path.join(FIX, 'stable.mjs'))
const { loadScript, shellBlock, realIdTrap, realGhBlock, hasZsh, hasJq, gitEnv, withTmp, SUB_TIMEOUT_MS, fake } = await import(path.join(FIX, 'lib.mjs'))

describe('autobuilder-unit.js static checks', () => {
  test('harness executes the same production source imported by the static checks', () => {
    expect(loadScript(SCRIPT).src).toBe(workflowSource)
  })
  test('runtime-equivalent parse: the body after meta compiles as an async function body', () => {
    const { body } = loadScript(SCRIPT)
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
    expect(() => new AsyncFunction('args', 'agent', 'parallel', 'phase', 'log', body)).not.toThrow()
  })
  test('no project-specific names and no Grok', () => {
    expect(workflowSource.match(/beneficii|bookingsystem|SU-[0-9]|grok/gi)).toBeNull()
  })
  test('the script never pushes, opens or edits a PR, waits for CI, merges or bills credit', () => {
    const src = workflowSource.split('\n').filter(l => !l.trim().startsWith('//')).join('\n') // code + prompts, not comments
    expect(src).not.toContain('git push origin')
    expect(src).not.toMatch(/push --force|push -f\b/)
    expect(src).not.toContain('gh pr merge')
    expect(src).not.toMatch(/\bgit (?:-C \S+ )?push\b|\bpush --quiet\b|gh pr (?:create|edit|checks)|statusCheckRollup|gstack-lane commit[^`]*publish/)
    expect(src).not.toMatch(/status: 'READY'/) // READY (PR open, CI green) is the orchestrator session's to say
    expect(src.replace(/never --allow-credit-billing/g, '')).not.toContain('--allow-credit-billing')
  })
  test('Seat C model allowlist is the same set in the L1 check and the L2 shell adjudication', () => {
    const js = workflowSource.match(/const SEATC_MODELS = \[([^\]]+)\]/)![1].split(',').map(s => s.trim().replace(/'/g, ''))
    const sh = workflowSource.match(/case "\$RMN" in ([^)]+)\) R="" ;;/)![1].split('|')
    expect(js).toContain('claude-opus-5-6')
    expect(js).toContain('claude-fable-5-2')
    expect([...sh].sort()).toEqual([...js].sort())
  })
  test('Opus 5.5 survives only as an explicit override and in the Seat C runtime allowlists', () => {
    const lines = workflowSource.split('\n').filter(l => /opus[- ]5[-.]5/i.test(l)).map(l => l.trim())
    const allowed = [/^const L2_MODEL = /, /^const CLAUDE_HI = /, /^if \(m === 'claude-opus-5-5' \|\| m === 'claude-opus-4-8'\)/, /^else case "\$RMN" in /, /^const SEATC_MODELS = /]
    expect(lines.filter(l => !allowed.some(a => a.test(l)))).toEqual([])
    expect(lines).toHaveLength(allowed.length)
    const l2 = workflowSource.match(/const L2_MODEL = (\{[^}]+\})/)![1]
    expect(new Function(`return ${l2}`)()).toEqual({
      haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', fable: 'claude-opus-5-6',
      'claude-opus-5-6': 'claude-opus-5-6', 'claude-opus-5-5': 'claude-opus-5-5', 'claude-opus-4-8': 'claude-opus-5-6',
    })
  })
  test('sensitive-path classifier samples', () => {
    const r = runClassifierSamples(SCRIPT)
    expect(r.lines.filter((l: string) => l.startsWith('FAIL'))).toEqual([])
    expect(r.total).toBeGreaterThanOrEqual(50)
  })
  test('prompts are byte-stable when optional args are absent', async () => {
    const r = await runStable(SCRIPT)
    expect(r.absentStatus).toBe('READY_TO_PUBLISH')
    expect(r.identical).toBe(true)
    expect(r.changesWhenSet).toBe(true)
  })
})

describe.skipIf(!POSIX)('autobuilder-unit.js shell blocks (bash + scratch git repos)', () => {
  test('remote samples through the real in-shell validator (no URL ever printed)', () => {
    const r = runRemoteSamples(SCRIPT)
    expect(r.lines.filter((l: string) => l.startsWith('FAIL'))).toEqual([])
   }, 60_000)
  test('branch validation mirrors git check-ref-format --branch (and is never looser)', () => {
    const { src } = loadScript(SCRIPT)
    const branchOk = eval(src.match(/const branchOk = (b => .*)\n/)![1])
    const names = ['feat/u1', 'feat_1.2', 'head', 'x/HEAD', 'a-b/c.d', '.hidden', 'feat/.hidden', 'feat.lock/child', 'HEAD', '-x', 'a..b', 'a/', 'a//b', 'a.', 'feat/x.lock', 'a@{b', 'a b', 'a.lock', "x';id;'", 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b']
    withTmp((dir: string) => {
      for (const n of names) {
        const gitOk = spawnSync('git', ['check-ref-format', '--branch', n], { env: gitEnv(dir), timeout: SUB_TIMEOUT_MS }).status === 0
        if (branchOk(n)) expect([n, gitOk]).toEqual([n, true]) // accepted only if git accepts it
        if (!gitOk) expect([n, branchOk(n)]).toEqual([n, false])
      }
    })
    for (const n of ['feat/u1', 'feat_1.2', 'a-b/c.d']) expect(branchOk(n)).toBe(true)
  })
  test('identity block removes its URL temp file when signalled (TERM, HUP, INT)', async () => {
    const idsh = shellBlock(loadScript(SCRIPT).src, 'ID_SH')
    for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) {
      const r = await realIdTrap(idsh, sig)
      expect([sig, r.held, r.left, r.code]).toEqual([sig, 1, 0, 1]) // the file existed, is gone, and the trap exited 1
    }
  }, 60_000)
})

const noLeak = (r: { stdout: string, stderr: string, left: string[] }) => {
  expect(r.stderr).toBe('')
  expect(r.left).toEqual([])
  expect(r.stdout).not.toMatch(/:\/\/|ghp_|x-token|@/)
}
describe.skipIf(!POSIX || !hasJq())('autobuilder-unit.js URL-blind gh blocks (fake gh + real jq)', () => {
  const src = loadScript(SCRIPT).src
  test('default-branch block: the name the forge gives, or nothing; never a guess', () => {
    const block = src.split('const DEFAULT_SH = String.raw`')[1].split('`')[0].replace('@X@', "'github.com/acme/app'")
    const of = (json: string, fail = '') => { const r = realGhBlock(block, { json, fail }); noLeak(r); return r.stdout }
    expect(of(JSON.stringify({ defaultBranchRef: { name: 'trunk' } }))).toBe('DEFAULT trunk')
    expect(of(JSON.stringify({ defaultBranchRef: { name: 'release/2.x' } }))).toBe('DEFAULT release/2.x')
    expect(of(JSON.stringify({ defaultBranchRef: { name: 'a b' } }))).toBe('DEFAULT_FAIL')
    expect(of('', 'HTTP 404')).toBe('DEFAULT_FAIL')
  })
  test('PATCH setup block: recorded PR from state.json or the archive; fetch errors become a code (no URL)', () => {
    const ps = shellBlock(src, 'PSETUP_SH')
    const json = JSON.stringify({ state: 'OPEN', isCrossRepository: false, headRepository: { name: 'app' }, headRepositoryOwner: { login: 'acme' }, headRefName: 'feat/u1' })
    const setup = (archive: boolean, badRemote: boolean) => (dir: string, g: (cwd: string, ...a: string[]) => string) => {
      const run = path.join(dir, 'run'), origin = path.join(dir, 'origin.git'), lane = path.join(dir, 'lane')
      fs.mkdirSync(run); fs.mkdirSync(lane)
      fs.writeFileSync(path.join(run, archive ? 'state.final.json' : 'state.json'), JSON.stringify({ prs: { U1: { pr: 12, branch: 'feat/u1' } } }))
      g(dir, 'init', '-q', '--bare', origin)
      g(lane, 'init', '-q'); g(lane, 'config', 'user.email', 't@t'); g(lane, 'config', 'user.name', 't')
      fs.writeFileSync(path.join(lane, 'a'), 'a\n'); g(lane, 'add', 'a'); g(lane, 'commit', '-qm', 'a'); g(lane, 'branch', '-M', 'feat/u1')
      g(lane, 'remote', 'add', 'origin', '--', origin); g(lane, 'push', '-q', 'origin', 'feat/u1')
      if (badRemote) g(lane, 'remote', 'set-url', 'origin', '--', fake.auth('https', 'x-token', fake.ghp('fakesecret123'), 'nonexistent.invalid/acme/app.git'))
      return { RUN: run, K: 'U1', N: '12', X: 'github.com/acme/app', L: lane, B: 'feat/u1' }
    }
    for (const archive of [false, true]) {
      const r = realGhBlock(ps, { json, setup: setup(archive, false) }); noLeak(r)
      expect(r.stdout).toMatch(new RegExp(`^SETUP recorded_pr=12 recorded_branch=feat/u1 state=OPEN cross=false head_repo=acme/app head_ref=feat/u1 head=([0-9a-f]{40}) remote_head=\\1 reason=ok$`))
    }
    const bad = realGhBlock(ps, { json, setup: setup(false, true) }); noLeak(bad)
    expect(bad.stdout).toMatch(/ head=none remote_head=none reason=fetch_error:(network|other|auth)$/)
    const plus = realGhBlock(ps, { json, setup: (dir: string, g: (cwd: string, ...a: string[]) => string) => { const e = setup(false, false)(dir, g); fs.writeFileSync(path.join(e.RUN, 'state.json'), JSON.stringify({ prs: { U1: { pr: 12, branch: 'feat/u+1' } } })); return e } }); noLeak(plus)
    expect(plus.stdout).toBe('SETUP reason=invalid_field:recorded_branch') // rejected, never rewritten to feat/u_1
    const ghFail = realGhBlock(ps, { fail: 'HTTP 404', setup: setup(false, false) }); noLeak(ghFail)
    expect(ghFail.stdout).toBe('SETUP recorded_pr=12 recorded_branch=feat/u1 reason=api_error:http_404')
  }, 60_000)
})

describe.skipIf(!POSIX)('autobuilder-unit.js literal pathspecs (real git)', () => {
  // round 21: [locale] is a ONE-character glob in a git pathspec. The delta-review command the script writes must be
  // literal: run verbatim (with --name-only) against a scratch repo it names exactly src/app/[locale]/page.tsx and never
  // the sibling src/app/l/page.tsx; the same command without --literal-pathspecs DOES sweep the sibling in (control).
  test('the delta-review diff command scopes [locale] literally, never its one-character-glob sibling', async () => {
    const sc = await runScenario('nextLocaleScopeLiteral', SCRIPT)
    expect(sc.ok).toBe(true)
    const dp = (sc.calls.find((x: { label: string }) => /^ship delta review/.test(x.label)) || { prompt: '' }).prompt
    const m = dp.match(/(git -C \/lane --literal-pathspecs diff [0-9a-f]{40}\.\.[0-9a-f]{40} -- '[^']+')\./)
    expect(m).not.toBeNull()
    withTmp((dir: string) => {
      const R = path.join(dir, 'repo'); fs.mkdirSync(R)
      const env = gitEnv(dir, {})
      const g = (...a: string[]) => { const r = spawnSync('git', ['-C', R, ...a], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim() }
      g('init', '-q'); g('config', 'user.email', 't@example.invalid'); g('config', 'user.name', 't')
      for (const f of ['src/app/[locale]/page.tsx', 'src/app/l/page.tsx']) { fs.mkdirSync(path.join(R, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(R, f), 'a\n') }
      g('add', '-A'); g('commit', '-q', '-m', 'a'); const A = g('rev-parse', 'HEAD')
      for (const f of ['src/app/[locale]/page.tsx', 'src/app/l/page.tsx']) fs.writeFileSync(path.join(R, f), 'b\n')
      g('commit', '-q', '-am', 'b'); const B = g('rev-parse', 'HEAD')
      const cmd = m![1].replace('git -C /lane ', `git -C '${R}' `).replace(/[0-9a-f]{40}\.\.[0-9a-f]{40}/, `${A}..${B}`).replace(' diff ', ' diff --name-only ')
      for (const sh of hasZsh() ? ['bash', 'zsh'] : ['bash']) { // the agent's shell may be zsh: same result
        const run = (c: string) => spawnSync(sh, ['-c', c], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env }).stdout.trim()
        expect([sh, run(cmd)]).toEqual([sh, 'src/app/[locale]/page.tsx'])
        expect(run(cmd.replace(' --literal-pathspecs', '')).split('\n')).toContain('src/app/l/page.tsx') // the hazard is real
      }
    })
  }, 60_000)
  // the short refresh rests on this spec: run by the real gstack-check-run it passes for untouched briefs only
  test('the brief-unchanged spec passes on untouched briefs and fails on an edited or missing one', async () => {
    const sc = await runScenario('refreshShort', SCRIPT)
    const p = (sc.calls.find((x: { label: string }) => /^briefs unchanged/.test(x.label)) || { prompt: '' }).prompt
    withTmp((tmp: string) => {
      const dir = fs.realpathSync(tmp), R = path.join(dir, 'repo'), env = gitEnv(dir, {})
      const g = (...a: string[]) => { const r = spawnSync('git', ['-C', R, ...a], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim() }
      fs.mkdirSync(R); g('init', '-q'); g('config', 'user.email', 't@example.invalid'); g('config', 'user.name', 't'); g('commit', '-q', '--allow-empty', '-m', 'a')
      const brief = (id: string) => path.join(dir, `${id}.md`)
      for (const id of ['T-A', 'T-B']) fs.writeFileSync(brief(id), `# ${id}\n`)
      let text = p.match(/\nSPEC (\[.*\])\n/)![1].split('/b/').join(`${dir}/`)
      for (const [id, d] of [['T-A', '7'], ['T-B', '8']]) text = text.split(d.repeat(40)).join(g('hash-object', '--no-filters', brief(id)))
      fs.writeFileSync(path.join(dir, 'spec.json'), text)
      const codes = (n: string) => JSON.parse(spawnSync(path.resolve(import.meta.dir, '../bin/gstack-check-run'), ['--spec', path.join(dir, 'spec.json'), '--cwd', R, '--out', path.join(dir, n)], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env }).stdout).entries.map((e: { exit_code: number }) => e.exit_code)
      expect(codes('same')).toEqual([0, 0])
      fs.appendFileSync(brief('T-B'), ' ')
      expect(codes('edited')).toEqual([0, 1])
      fs.renameSync(brief('T-A'), brief('gone'))
      expect(codes('missing')).toEqual([1, 1])
    })
  }, 60_000)
  // round 22: a withheld credential-shaped path is resolvable by the agent: the resolver command the r2 mutation prompt
  // carries, run verbatim (bash and zsh) in a scratch repo where that path changed, prints "<id> <path>" with the id the
  // prompt names (the pure-JS SHA-1 over a > 60-char path agrees with git hash-object)
  test('the resolve-by-id command in a prompt maps <path:ID> back to the exact token-shaped path (pinned to the lane)', async () => {
    const sc = await runScenario('r2TokenPathMutationScoped', SCRIPT)
    expect(sc.ok).toBe(true)
    const mp = (sc.calls.find((x: { label: string }) => x.label === 'r2 mutation') || { prompt: '' }).prompt
    const id = (mp.match(/<path:([0-9a-f]{12})>/) || [])[1]
    const m = mp.match(/resolve ids locally with (git -C '\/lane' diff --name-only [0-9a-f]{40}\.\.[0-9a-f]{40} \| while .*? \| awk '.*?'); refer/)
    expect(id).toBeTruthy()
    expect(m).not.toBeNull()
    expect(m![1]).not.toContain('\n') // one line: printf's \n is the two characters, not a line break
    expect(m![1].match(/git -C '\/lane' /g)!.length).toBe(2) // both git calls pinned to the lane
    const P = `config/secrets/${fake.sk('longPathToken' + 'Q'.repeat(40))}/settings.ts`
    withTmp((dir: string) => {
      const R = path.join(dir, 'repo'), OUT = path.join(dir, 'elsewhere'), S256 = path.join(dir, 'sha256repo')
      fs.mkdirSync(R); fs.mkdirSync(OUT); fs.mkdirSync(S256)
      const env = gitEnv(dir, {})
      const g = (cwd: string, ...a: string[]) => { const r = spawnSync('git', ['-C', cwd, ...a], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim() }
      g(R, 'init', '-q'); g(R, 'config', 'user.email', 't@example.invalid'); g(R, 'config', 'user.name', 't')
      fs.writeFileSync(path.join(R, 'a.ts'), 'a\n'); g(R, 'add', '-A'); g(R, 'commit', '-q', '-m', 'a'); const A = g(R, 'rev-parse', 'HEAD')
      fs.mkdirSync(path.join(R, path.dirname(P)), { recursive: true }); fs.writeFileSync(path.join(R, P), 'x\n'); g(R, 'add', '-A'); g(R, 'commit', '-q', '-m', 'b'); const B = g(R, 'rev-parse', 'HEAD')
      const s256 = spawnSync('git', ['init', '-q', '--object-format=sha256', S256], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env }).status === 0
      const cmd = m![1].split("git -C '/lane' ").join(`git -C '${R}' `).replace(/[0-9a-f]{40}\.\.[0-9a-f]{40}/, `${A}..${B}`)
      // run from a NON-repo cwd and from inside a sha256 repository: the ids are the lane's, never the cwd's
      for (const cwd of s256 ? [OUT, S256] : [OUT]) for (const sh of hasZsh() ? ['bash', 'zsh'] : ['bash']) {
        const out = spawnSync(sh, ['-c', cmd], { cwd, encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env }).stdout.trim()
        expect([cwd === OUT ? 'non-repo' : 'sha256', sh, out]).toEqual([cwd === OUT ? 'non-repo' : 'sha256', sh, `${id} ${P}`])
      }
      // forced duplicate prefix: cut the ids to 1 hex char over 17 changed paths (pigeonhole: two must share it); the
      // resolver prints ONLY "AMBIGUOUS <id>" and fails, never two mappings for one id
      for (let i = 0; i < 17; i++) fs.writeFileSync(path.join(R, `f${i}.ts`), `${i}\n`)
      g(R, 'add', '-A'); g(R, 'commit', '-q', '-m', 'c'); const C = g(R, 'rev-parse', 'HEAD')
      const dup = cmd.replace(`${A}..${B}`, `${B}..${C}`).replace('cut -c1-12', 'cut -c1-1')
      for (const sh of hasZsh() ? ['bash', 'zsh'] : ['bash']) {
        const r = spawnSync(sh, ['-c', dup], { cwd: OUT, encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env })
        expect([sh, r.status !== 0, /^AMBIGUOUS [0-9a-f]$/.test(r.stdout.trim())]).toEqual([sh, true, true])
      }
    })
  }, 60_000)
  // round 23: ids are lengthened per rendered list until distinct paths differ (forced duplicate 12-hex prefix)
  test('assignIds lengthens colliding ids (forced duplicate prefix) and keeps 12 hex otherwise', () => {
    const src = loadScript(SCRIPT).src
    const a = src.indexOf('function assignIds('), b = src.indexOf('\n}\n', a) + 2
    const assignIds = new Function('arr', `${src.slice(a, b)}; return assignIds`)((x: unknown) => Array.isArray(x) ? x : [])
    const pre = 'abcdef012345'
    const forced = (f: string) => f === 'x' ? pre + '0' + 'a'.repeat(27) : f === 'y' ? pre + '1' + 'b'.repeat(27) : pre + '1' + 'c'.repeat(27)
    const two = assignIds(['x', 'y', 'x'], forced)
    expect([two.n, two.id('x'), two.id('y')]).toEqual([13, pre + '0', pre + '1'])
    const three = assignIds(['x', 'y', 'z'], forced) // y and z share 13 hex: 14
    expect([three.n, new Set(['x', 'y', 'z'].map(three.id)).size]).toEqual([14, 3])
    const none = assignIds(['x'], forced)
    expect(none.n).toBe(12)
  })
  // round 23 negative controls: mutated copies of the script that leak a credential component the generic assertion
  // must catch WITHOUT any per-scenario secret (genericOnly): the userinfo password alone, the scrubbed
  // config/<token>.ts form, a lowercased token path, a truncated token; the unmutated script passes the same runs
  test('generic leak assertion: negative controls (password alone, config/<token>.ts, case-folded, truncated)', async () => {
    const src = fs.readFileSync(SCRIPT, 'utf8')
    const site = 'upgrade(`sensitive path(s) ${showPaths(sens.slice(0, 5))}`, 0)'
    expect(src.includes(site)).toBe(true)
    const mutants: [string, string, string][] = [
      ['password alone', 'userinfoPathSensitiveFull', 'upgrade(`sensitive path(s) ${sens.map(f => String(f).replace(/^.*:([^@]*)@.*$/, "$1")).join(", ")}`, 0)'],
      ['scrubbed form', 'tokenPathSensitiveFull', 'upgrade(`sensitive path(s) ${sens.map(scrubText).join(", ")}`, 0)'],
      ['case-folded', 'tokenPathSensitiveFull', 'upgrade(`sensitive path(s) ${sens.map(f => String(f).toLowerCase()).join(", ")}`, 0)'],
      ['truncated token', 'tokenPathSensitiveFull', 'upgrade(`sensitive path(s) ${sens.map(f => String(f).slice(0, 29)).join(", ")}`, 0)'],
    ]
    for (const name of ['userinfoPathSensitiveFull', 'tokenPathSensitiveFull']) expect([name, (await runScenario(name, SCRIPT, { genericOnly: true })).ok]).toEqual([name, true])
    await (async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abu-mut-'))
      try {
        for (const [what, scen, repl] of mutants) {
          const f = path.join(dir, 'm.js'); fs.writeFileSync(f, src.replace(site, repl))
          const r = await runScenario(scen, f, { genericOnly: true })
          expect([what, r.ok, r.leaks.length > 0]).toEqual([what, false, true])
        }
      } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    })()
  }, 60_000)
  // rounds 22-23 (structural): no raw repo-path list reaches a prompt, message or JSON. Every J(...) argument and every
  // template ${...} is reduced to its CODE (string literals and template text removed, renderer calls removed:
  // renderPaths / showPaths / showPath / pathIdList / shellPaths / scopeText); what remains must not name a path list or
  // path field, wrapped or not (J(delta.map(...)), J(r.files), J(touches(delta, X)), ${integ}...). Allowed: X.length and
  // a bare truthiness test (X ? ...). It CANNOT see: an alias (const x = delta; J(x)), a list passed into a helper that
  // interpolates it under another name, or concatenation outside J()/templates; the runtime generic assertion covers
  // those for every scenario that feeds a credential-shaped path.
  test('isFullSuite takes whole-suite commands only; anything naming a file, filter or second command stays targeted', () => {
    const src = loadScript(SCRIPT).src
    const from = src.indexOf('const SUITE_CMD_RE'), fn = src.slice(from, src.indexOf('\n}\n', src.indexOf('function isFullSuite', from)) + 3)
    const is = new Function('has', 'A', `${fn}; return isFullSuite`)((x: unknown) => !!x, { privtest: '/t/privtest.sh' })
    const c = (command: string, scope?: string) => is({ name: 'x', command, scope })
    for (const cmd of ['bun test', 'bun run test', 'npm test', 'npm run test', 'pnpm test', 'yarn test', 'vitest', 'vitest run', 'npx vitest run', 'bunx jest', 'jest --ci', 'npm test -- --run', 'CI=true npm test',
      'bun run test --coverage', 'pytest', 'pytest -q', 'python -m pytest', 'go test ./...', 'go test ./... -v', 'cargo test --workspace', 'make test', ' bun  run test ', '/t/privtest.sh @DB@ @WT@ run', '/t/privtest.sh @DB@ @WT@ shards 4']) expect([cmd, c(cmd)]).toEqual([cmd, true])
    for (const cmd of ['', 'bun run typecheck', 'bun run lint', 'bun run build', 'bun test a', 'bun test test/a.test.ts', 'bun run test src/a.test.ts', 'bun run test:unit', 'vitest run src/a.test.ts', 'npx vitest run -t "adds"',
      'vitest run --project unit', 'vitest run --shard=1/4', 'vitest run --changed', 'jest --findRelatedTests a.ts', 'jest -t name', 'pytest tests/test_a.py', 'pytest -k name', 'go test ./pkg/...', 'cargo test parser', 'make test-unit',
      'npm test -- a.test.ts', 'bun run test && bun run lint', 'bun run test | tail', 'bun test; true', 'cd packages/a && bun test', 'echo bun test', 'bun run test --reporter dot src/a.test.ts',
      '/t/privtest.sh @DB@ @WT@ run test/a.test.ts', '/t/privtest.sh @DB@ @WT@ reset', "/t/privtest.sh @DB@ @WT@ run 'src/app/[locale]/a.test.ts'"]) expect([cmd, c(cmd)]).toEqual([cmd, false])
    expect(c('bin/everything', 'full_suite')).toBe(true) // the declared scope wins ...
    expect(c('bun test', 'targeted')).toBe(true) // ... but cannot hide an obvious whole-suite command
    expect(c('bun test a', 'bogus')).toBe(false)
  })
  test('static: path lists are interpolated only through the renderers (wrapped forms too)', () => {
    const src = loadScript(SCRIPT).src
    const NAMES = /\b(delta|sinceBase|scope|files|sens|late|lateCode|treeLate|plain|held|files_since_base|files_since_prev|files_since|tree_delta|failing|related|red|own|open|suite_failing)\b|\b(integ|gs|fl|hf|gd)\b(?!\.)/
    const RENDER = /\b(renderPaths|showPaths|showPath|pathIdList|shellPaths|scopeText)\(/
    const bal = (t: string, i: number, o: string, c: string) => { let d = 0; for (let j = i; j < t.length; j++) { if (t[j] === o) d++; else if (t[j] === c && --d === 0) return j } return -1 }
    const code = (t: string): string => { // drop quoted text, keep ${...} code of templates (recursively)
      let out = ''
      for (let i = 0; i < t.length; i++) {
        const ch = t[i]
        if (ch === "'" || ch === '"') { const q = ch; i++; while (i < t.length && t[i] !== q) { if (t[i] === '\\') i++; i++ } continue }
        if (ch === '`') { i++; while (i < t.length && t[i] !== '`') { if (t[i] === '\\') { i += 2; continue } if (t[i] === '$' && t[i + 1] === '{') { const e = bal(t, i + 1, '{', '}'); out += ' (' + code(t.slice(i + 2, e)) + ') '; i = e + 1; continue } i++ } continue }
        out += ch
      }
      return out
    }
    const strip = (t: string) => { let m; while ((m = RENDER.exec(t))) { const e = bal(t, m.index + m[0].length - 1, '(', ')'); t = t.slice(0, m.index) + 'R' + t.slice(e + 1) } return t }
    const bad: string[] = []
    for (const [re, o, c] of [[/\bJ\(/g, '(', ')'], [/\$\{/g, '{', '}']] as [RegExp, string, string][]) {
      let m: RegExpExecArray | null
      while ((m = re.exec(src))) {
        const s0 = m.index + m[0].length - 1, e = bal(src, s0, o, c)
        if (e < 0) continue
        const rest = strip(code(src.slice(s0 + 1, e))).replace(/\b\w+\.length\b/g, 'N').replace(/\b(\w+)\s*\?/g, 'C ?')
        if (NAMES.test(rest)) bad.push(`${src.slice(0, m.index).split('\n').length}: ${m[0]}${src.slice(s0 + 1, Math.min(e, s0 + 100))}`)
      }
    }
    expect(bad).toEqual([])
    // the checker itself sees the wrapped regressions it exists for
    for (const probe of ['J(delta.map(f => f))', 'J(r.files)', 'J(touches(delta, X))', '${J(delta.slice(0, 5))}', '${integ}', '${gd.g.tree_delta.join(", ")}']) {
      const isJ = probe.startsWith('J(')
      const inner = isJ ? probe.slice(2, -1) : probe.slice(2, -1)
      expect([probe, NAMES.test(strip(code(inner)).replace(/\b\w+\.length\b/g, 'N').replace(/\b(\w+)\s*\?/g, 'C ?'))]).toEqual([probe, true])
    }
  })
})

describe.skipIf(!POSIX)('autobuilder-unit.js mock harness scenarios', () => {
  for (const name of Object.keys(scenarios)) {
    test(name, async () => {
      const r = await runScenario(name, SCRIPT)
      if (!r.ok) throw new Error(r.detail)
      expect(r.ok).toBe(true)
    })
  }
})

// Scripted reviewer responses exercise the real L2 decoder and the workflow's gate transitions.
// This is a free policy/transport regression, not evidence of live model instruction compliance.
describe.skipIf(!POSIX || !hasJq())('Seat C L2 required-reference failures', () => {
  for (const input of [
    { name: 'missing rubric blocks after retry', broken: 'rubric', unreadable: false, recover: false, critical: false },
    { name: 'unreadable checklist blocks after retry', broken: 'checklist', unreadable: true, recover: false, critical: false },
    { name: 'restored rubric permits a completed retry', broken: 'rubric', unreadable: false, recover: true, critical: false },
    { name: 'missing checklist blocks a critical gate immediately', broken: 'checklist', unreadable: false, recover: false, critical: true },
  ]) {
    test(input.name, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abu-l2-ref-'))
      const scenarioName = `l2-reference-${input.name}`
      let attempts = 0
      try {
        for (const ref of ['rubric', 'checklist']) {
          const file = path.join(dir, ref)
          if (ref !== input.broken) fs.writeFileSync(file, 'Required review criteria.\n')
          // A directory fails readFileSync deterministically even when tests run as root.
          else if (input.unreadable) fs.mkdirSync(file)
        }
        scenarios[scenarioName] = {
          args: { maxRounds: 1, autoFourth: false, acceptDegraded: 'operator accepts absent seats', shipOpenP1: 'operator accepts open findings', gateClass: input.critical ? 'critical' : 'ordinary' },
          override(label: string, opts: { model: string }, prompt: string) {
            if (/seat C \(L2/.test(label)) {
              attempts++
              expect(prompt).toContain('If the rubric or checklist is missing or unreadable, return REVIEW_INCOMPLETE, never clean.')
              expect(prompt).toContain('If the required rubric or checklist is missing or unreadable, end with REVIEW_INCOMPLETE: <reason>')
              expect(prompt).toContain('never substitute remembered methodology or emit REVIEW_COMPLETE')
              expect(prompt).not.toContain('apply the methodology named here from your own knowledge')
              if (input.recover && attempts === 2) fs.writeFileSync(path.join(dir, input.broken), 'Restored review criteria.\n')
              let review = 'No findings.\nREVIEW_COMPLETE: findings=0\n'
              for (const ref of ['rubric', 'checklist']) {
                try { fs.readFileSync(path.join(dir, ref), 'utf8') }
                catch { review = `REVIEW_INCOMPLETE: ${ref} missing or unreadable\n`; break }
              }
              const out = path.join(dir, 'review.json')
              fs.writeFileSync(out, JSON.stringify({ result: review }))
              fs.writeFileSync(`${out}.status.json`, JSON.stringify({ class: 'ok', exit: 0, exit_code: 0, runtime_model: 'claude-opus-5-6', tainted: false }))
              // Execute the adjudication block actually supplied to the L2 relay, not a copied validator.
              const block = prompt.match(/\n(S="\$OUT\.status\.json"; TXT="\$ADIR\/review\.txt"[\s\S]*?)\n6\. cp/)
              expect(block).not.toBeNull()
              const adjudicated = spawnSync('bash', ['-c', block![1]], { encoding: 'utf8', env: { ...process.env, OUT: out, ADIR: dir }, timeout: SUB_TIMEOUT_MS })
              expect(adjudicated.status).toBe(0)
              expect(adjudicated.stderr).toBe('')
              const verdictLine = adjudicated.stdout.trim()
              expect(verdictLine).toContain(review.startsWith('REVIEW_INCOMPLETE') ? 'status=INVALID class=ok reason=no-completion-marker' : 'status=PRESENT class=ok reason=complete')
              // Even an optimistic relay cannot turn the real INVALID line into a PASS.
              return { member: 'seat_c', status: 'PRESENT', verdict: 'PASS', class: 'ok', verdict_line: verdictLine }
            }
            if (/seat C/.test(label) && opts.model !== 'haiku') return null // both L1 accounts unavailable
          },
          expect: () => true,
        }
        const run = await runScenario(scenarioName, SCRIPT)
        if (!run.ok) throw new Error(run.detail)
        const rounds = run.res.rounds.filter((round: { round?: number }) => round.round)
        expect(rounds[0].members_present.seat_c).toBe('INVALID')
        expect(attempts).toBe(input.critical ? 1 : 2)
        expect(rounds[0].verdict).toBe(input.critical ? 'BLOCKED' : 'RERUN_INVALID')
        if (input.recover) {
          expect(run.res.status).toBe('READY_TO_PUBLISH')
          expect(rounds[1].members_present.seat_c).toBe('PRESENT')
          expect(rounds[1].verdict).toBe('CLEAN')
        } else {
          expect(run.res.status).toBe('BLOCKED')
          expect(run.res.stopped).toContain(input.critical ? 'INVALID on a critical gate' : 'INVALID again')
          expect(run.calls.some((call: { label: string }) => /\/ship| push$/.test(call.label))).toBe(false)
        }
      } finally {
        delete scenarios[scenarioName]
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})

// The model that RAN decides Seat C on both lanes. L2 runs the shell block the relay is given, then the workflow's re-check.
describe.skipIf(!POSIX || !hasJq())('Seat C runtime model on L1 and L2', () => {
  for (const lane of ['L1', 'L2']) {
    for (const [model, status] of [
      ['claude-fable-5-1', 'PRESENT'], ['claude-fable-5-2', 'PRESENT'],
      ['claude-fable-5-9', 'INVALID'], ['claude-opus-5', 'INVALID'],
    ]) {
      test(`${lane}: a review that ran on ${model} is ${status}`, async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abu-seatc-model-'))
        const name = `seatc-model-${lane}-${model}`
        const final_line = 'REVIEW_COMPLETE: findings=0'
        let reviews = 0
        scenarios[name] = {
          args: { maxRounds: 1, autoFourth: false },
          override(label: string, opts: { model: string }, prompt: string) {
            if (!/seat C/.test(label) || /shadow/.test(label)) return
            if (/seat C \(L2/.test(label)) {
              reviews++
              const out = path.join(dir, 'review.json')
              fs.writeFileSync(out, JSON.stringify({ result: `No findings.\n${final_line}\n` }))
              fs.writeFileSync(`${out}.status.json`, JSON.stringify({ class: 'ok', exit: 0, exit_code: 0, runtime_model: model, tainted: false }))
              const block = prompt.match(/\n(S="\$OUT\.status\.json"; TXT="\$ADIR\/review\.txt"[\s\S]*?)\n6\. cp/)![1]
              const run = spawnSync('bash', ['-c', block], { encoding: 'utf8', env: { ...process.env, OUT: out, ADIR: dir }, timeout: SUB_TIMEOUT_MS })
              const verdict_line = run.stdout.trim()
              expect(verdict_line).toContain(`SEATC status=${status} class=ok`)
              return { member: 'seat_c', status: 'PRESENT', verdict: 'PASS', class: 'ok', verdict_line }
            }
            if (opts.model === 'haiku') return
            if (lane === 'L2') return null // both L1 models unavailable
            reviews++
            return { member: 'seat_c', status: 'PRESENT', verdict: 'PASS', p1: [], final_line, actual_model: model }
          },
          expect: () => true,
        }
        try {
          const run = await runScenario(name, SCRIPT)
          if (!run.ok) throw new Error(run.detail)
          expect(reviews).toBeGreaterThan(0)
          expect(run.res.rounds.find((r: { round?: number }) => r.round).members_present.seat_c).toBe(status)
          expect(run.res.status).toBe(status === 'PRESENT' ? 'READY_TO_PUBLISH' : 'BLOCKED')
        } finally {
          delete scenarios[name]
          fs.rmSync(dir, { recursive: true, force: true })
        }
      })
    }
  }
})

describe.skipIf(!POSIX)('publish procedure: packet values in the documented commands (fake git / gh)', () => {
  // The command templates are read from release.md itself, so a doc change that quotes a value badly fails here.
  const steps = fs.readFileSync(path.join(ROOT, 'autobuilder-loop', 'sections', 'release.md'), 'utf8').split('**Publish the packet')[1].split('**After publication')[0]
  const spans = [...steps.matchAll(/`([^`]+)`/g)].map(m => m[1].replace(/\s+/g, ' '))
  const span = (re: RegExp) => { const hit = [...new Set(spans.filter(s => re.test(s)))]; expect([String(re), hit.length]).toEqual([String(re), 1]); return hit[0] }
  const pub = (p: any) => span(/^<pr_body_file>\.publish$/).replace('<pr_body_file>', () => p.pr_body_file)
  const TITLES = ['fix: `touch PWNED` in the parser', 'fix: $(touch PWNED) and $HOME', 'feat: say "hi" "$(touch PWNED)"', "fix: don't; touch PWNED; '", "'\\''", 'back\\slash \\` !! * ~ {a,b}', '--fill']
  const packetFor = async (title: string) => {
    scenarios.titleProbe = { override: (L: string) => (/ PR body$/.test(L) ? { status: 'WRITTEN', title } : undefined), expect: () => true }
    try { return (await runScenario('titleProbe', SCRIPT)).res.publish } finally { delete scenarios.titleProbe }
  }
  // run one command line in a real shell; the fakes on PATH record their argv, NUL-separated
  const argv = (line: string, sh: string) => withTmp((dir: string) => {
    const bin = path.join(dir, 'bin'); fs.mkdirSync(bin)
    for (const t of ['gh', 'git', 'gstack-lane', 'gstack-ci-state', 'gstack-autobuilder-ops']) fs.writeFileSync(path.join(bin, t), `#!/bin/bash\nprintf '%s\\0' ${t} "$@" >> '${dir}/argv'\n`, { mode: 0o755 })
    const r = spawnSync(sh, ['-c', line], { cwd: dir, encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env: gitEnv(dir, { PATH: `${bin}${path.delimiter}${process.env.PATH}` }) })
    expect([line, r.status, r.stderr, fs.existsSync(path.join(dir, 'PWNED'))]).toEqual([line, 0, '', false])
    return fs.readFileSync(path.join(dir, 'argv'), 'utf8').split('\0').slice(0, -1)
  })
  const shells = hasZsh() ? ['bash', 'zsh'] : ['bash']
  test('gh pr create receives the exact title, whatever it contains', async () => {
    const tpl = span(/^env .*gh pr create /), edit = span(/^env .*gh pr edit /)
    for (const title of TITLES) {
      const p = await packetFor(title)
      expect(p.pr_title).toBe(title)
      const line = tpl.replace('<repo>', () => p.repo).replace('<base_branch>', () => p.base_branch).replace('<branch>', () => p.branch).replace('<pr_title_sh>', () => p.pr_title_sh).replace('<publish_file>', () => pub(p))
      expect(line).not.toMatch(/<[a-z_ ]+>/)
      for (const sh of shells) expect(argv(line, sh)).toEqual(['gh', 'pr', 'create', '--repo', p.repo, '--base', 'trunk', '--head', p.branch, '--title', title, '--body-file', pub(p)])
      const upd = edit.replace('<n>', '12').replace('<repo>', () => p.repo).replace('<pr_title_sh>', () => p.pr_title_sh).replace('<publish_file>', () => pub(p))
      for (const sh of shells) expect(argv(upd, sh)).toEqual(['gh', 'pr', 'edit', '12', '--repo', p.repo, '--title', title, '--body-file', pub(p)])
      const piped = span(/^printf '%s' <pr_title_sh> \| /).split(' | ')[0].replace('<pr_title_sh>', () => p.pr_title_sh)
      for (const sh of shells) expect(argv(`gh "$(${piped})"`, sh)).toEqual(['gh', title]) // what the scanner reads is the title
      const docs = span(/^gstack-lane commit /).replace('<lane>', () => p.lane).replace('<base>', () => p.base).replace("'<docs message>'", () => p.pr_title_sh)
      for (const sh of shells) expect(argv(docs, sh)).toEqual(['gstack-lane', 'commit', '--cwd', p.lane, '--base', p.base, '-m', title])
    }
  })
  test('the two redaction commands run as written and their exit codes mean what step 4 says', () => {
    const file = span(/gstack-redact --from-file /), title = span(/^printf '%s' <pr_title_sh> \| /)
    const run = (cmd: string, body: string | null, t = "'a title'") => withTmp((dir: string) => {
      const f = path.join(dir, 'body.md'); if (body !== null) fs.writeFileSync(f, body)
      const line = cmd.replace('~/.claude/skills/gstack/bin/', `${ROOT}/bin/`).replace('<publish_file>', f).replace('<pr_title_sh>', () => t)
      return spawnSync('bash', ['-c', line], { cwd: dir, encoding: 'utf8', timeout: SUB_TIMEOUT_MS }).status
    })
    const token = fake.ghp('A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8')
    expect([run(file, 'Adds a parser.\n'), run(file, `see ${token}\n`), run(title, null), run(title, null, `'see ${token}'`)]).toEqual([0, 3, 0, 3])
    expect([0, 2, 3]).not.toContain(run(file, null)) // no body file: the scan did not run
  })
  test('every other pasted value is a plain word, and the commands around it keep their argv', async () => {
    const p = await packetFor('t')
    for (const v of [p.repo, p.branch, p.base_branch, p.head, p.base, p.lane, p.pr_body_file]) expect(v).toMatch(/^[A-Za-z0-9\/._][A-Za-z0-9_.\/+@%,=-]*$/)
    const json = JSON.stringify(p.record_pr)
    expect(json).not.toContain("'")
    const fill = (s: string) => s.replace(/<(repo|lane|head|branch|host|slug|base|pr_body_file|n|record_pr)>/g, (_, k) => (({ n: '12', record_pr: json }) as Record<string, string>)[k] ?? p[k])
    const cases: [RegExp, string[]][] = [
      [/^git -C <lane> push /, ['git', '-C', p.lane, 'push', 'origin', `${p.head}:refs/heads/${p.branch}`]],
      [/^env .*gh pr list /, ['gh', 'pr', 'list', '--repo', p.repo, '--head', p.branch, '--state', 'open', '--json', 'number,isCrossRepository,headRefOid']],
      [/^git hash-object --no-filters <pr_body_file>$/, ['git', 'hash-object', '--no-filters', p.pr_body_file]],
      [/^gstack-lane scan /, ['gstack-lane', 'scan', '--cwd', p.lane, '--base', p.base]],
      [/^env .*gh api /, ['gh', 'api', '--hostname', 'github.com', 'repos/acme/app/git/ref/heads/feat/u1']],
      [/^gstack-ci-state /, ['gstack-ci-state', '--pr', '12', '--repo', p.repo, '--head', p.head, '--wait', '7200']],
      [/^gstack-autobuilder-ops state /, ['gstack-autobuilder-ops', 'state', json]],
    ]
    for (const [re, want] of cases) for (const sh of shells) expect(argv(fill(span(re)), sh)).toEqual(want)
  })
  test('the packet check refuses any value that is not a plain word', () => {
    const src = loadScript(SCRIPT).src
    const line = (re: RegExp) => src.match(re)![0]
    const plainWords = new Function([/^const SHA_RE = .*$/m, /^const HOST_RE = .*$/m, /^const branchOk = .*$/m, /^const SAFE_PATH = .*$/m, /^const plainWords = .*$/m].map(line).join('\n') + '\nreturn plainWords')()
    const good = { repo: 'github.com/acme/app', host: 'github.com', slug: 'acme/app', branch: 'feat/u1', base_branch: 'main', base: '0'.repeat(40), head: 'f'.repeat(40), lane: '/lane', pr_body_file: '/run/publish/b.md' }
    expect(plainWords(good)).toBe(true)
    for (const k of Object.keys(good) as (keyof typeof good)[]) for (const bad of ['`id`', '$(id)', `${good[k]}$(id)`, `${good[k]}'`, `${good[k]} x`, `${good[k]}"`, `${good[k]};id`, '-x', '', undefined]) expect([k, bad, plainWords({ ...good, [k]: bad })]).toEqual([k, bad, false])
    for (const repo of ['github.com/acme', 'github.com/acme/app/x', 'github.com/-x/app']) expect(plainWords({ ...good, repo })).toBe(false)
    for (const o of [{ slug: 'github.com/acme' }, { slug: 'acme/other' }, { host: 'example.com' }]) expect(plainWords({ ...good, ...o })).toBe(false)
  })

  // Steps 2-8 played by a session that takes every command from the text: real git with a bare remote, and a gh that
  // behaves like the forge (404 for any other API path, "already exists" for a second PR).
  const GH = `#!/usr/bin/env node
const fs = require('fs'), { spawnSync } = require('child_process'), a = process.argv.slice(2), F = process.env.FORGE
const st = JSON.parse(fs.readFileSync(F + '/state.json', 'utf8')), opt = k => a[a.indexOf(k) + 1]
const ref = () => spawnSync('git', ['-C', F + '/remote.git', 'rev-parse', '-q', '--verify', 'refs/heads/feat/u1'], { encoding: 'utf8' }).stdout.trim()
const die = m => { process.stderr.write(m); process.exit(1) }
const save = () => fs.writeFileSync(F + '/state.json', JSON.stringify(st))
if (a[0] === 'api') {
  if (opt('--hostname') !== 'github.com' || a[3] !== 'repos/acme/app/git/ref/heads/feat/u1' || !ref()) die('gh: Not Found (HTTP 404)')
  console.log(JSON.stringify({ ref: 'refs/heads/feat/u1', object: { sha: ref() } })); process.exit(0)
}
if (opt('--repo') !== 'github.com/acme/app') die('wrong repo')
if (a[1] === 'list') console.log(JSON.stringify(st.prs.map(p => ({ number: p.number, isCrossRepository: false, headRefOid: ref() }))))
else if (a[1] === 'view') console.log(JSON.stringify({ body: st.prs.find(p => p.number === Number(a[2])).body }))
else if (a[1] === 'edit') { const p = st.prs.find(p => p.number === Number(a[2])); p.body = fs.readFileSync(opt('--body-file'), 'utf8'); if (a.includes('--title')) p.title = opt('--title'); if (ref() === process.env.LOCAL_HEAD) st.late++; save() }
else if (a[1] === 'create') { if (st.prs.length) die('a pull request for branch "feat/u1" already exists'); st.prs.push({ number: 31, body: fs.readFileSync(opt('--body-file'), 'utf8') }); st.creates++; save() }
else die('unexpected gh call')
`
  const LANE_BIN = `#!/bin/bash
if [ "$1" = commit ]; then git -C "$3" add -A && git -C "$3" -c user.name=t -c user.email=t@example.com commit -qm "$7"; else echo scan=clean; echo "scanned_head=$(git -C "$3" rev-parse HEAD)"; fi
`
  type Kind = 'new' | 'stacked' | 'patch'
  const world = (dir: string, packet: any, kind: Kind) => {
    const bin = path.join(dir, 'bin'), lane = path.join(dir, 'lane'); fs.mkdirSync(bin); fs.mkdirSync(lane)
    fs.writeFileSync(path.join(bin, 'gh'), GH, { mode: 0o755 }); fs.writeFileSync(path.join(bin, 'gstack-lane'), LANE_BIN, { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'gstack-autobuilder-ops'), `#!/bin/bash\nprintf '%s\\n' "$2" >> '${dir}/records'\n`, { mode: 0o755 })
    const env = gitEnv(dir, { PATH: `${bin}${path.delimiter}${process.env.PATH}`, FORGE: dir })
    const sh = (line: string, e = {}) => { const r = spawnSync('bash', ['-c', line], { cwd: dir, encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env: { ...env, ...e } }); return { code: r.status, out: r.stdout.trim(), err: r.stderr } }
    const git = (args: string) => { const r = sh(`git -C ${lane} -c user.name=t -c user.email=t@example.com ${args}`); expect([args, r.code]).toEqual([args, 0]); return r.out }
    sh(`git init -q --bare ${dir}/remote.git`); git('init -q'); git(`remote add origin ${dir}/remote.git`)
    git('commit -q --allow-empty -m base'); const base = git('rev-parse HEAD')
    if (kind !== 'new') git('push -q origin HEAD:refs/heads/feat/u1')
    fs.writeFileSync(path.join(lane, 'guide.md'), 'old\n'); git('add -A'); git('commit -qm unit')
    const file = path.join(dir, 'body.md'); fs.writeFileSync(file, kind === 'patch' ? '## Follow-up\nfixed it\n' : 'unit text\n')
    const prs = kind === 'new' ? [] : [{ number: 12, body: kind === 'patch' ? 'first text\n' : 'old text\n## Known issues (shipped open)\n- one\n' }]
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ prs, creates: 0, late: 0 }))
    const p = { ...packet, lane, base, head: git('rev-parse HEAD'), pr_body_file: file, pr_body_blob: sh(`git hash-object --no-filters ${file}`).out, ...(kind === 'patch' ? { pr: 12 } : {}) }
    return { dir, p, kind, sh, git, pushes: 0, forge: () => JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) }
  }
  // one session: from the top, following the resume rules; `stop` ends it after that step, `docs` = the audit edits a page
  const session = (w: ReturnType<typeof world>, docs: boolean, stop = 0): string => {
    const p = w.p, ship = w.kind !== 'patch', file = pub(p); let head = '', n = '', remote = ''
    const cmd = (re: RegExp, drop = '') => w.sh(span(re).replace(drop, '').replace(/<(packet head|remote sha|[a-z_]+)>/g, (_, k) => String(({ head, n, 'packet head': p.head, 'remote sha': remote, publish_file: file, record_pr: JSON.stringify(p.record_pr).replaceAll('<n>', n) } as Record<string, string>)[k] ?? p[k])).replace("'<docs message>'", "'docs: guide'"), { LOCAL_HEAD: head })
    const ok = (re: RegExp, drop = '') => { const r = cmd(re, drop); expect([String(re), r.code, r.err]).toEqual([String(re), 0, r.err]); return r.out }
    const names = () => expect(ok(/^git -C <lane> diff /)).toBe('M\tguide.md')
    const list = () => JSON.parse(ok(/^env .*gh pr list /)) as { number: number; isCrossRepository: boolean; headRefOid: string }[]
    const text = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')
    const section = () => (text().match(/## Documentation\n.*\n/) || [''])[0]
    // 2 and, for a resume, the remote ref
    expect(ok(/^git -C <lane> status /)).toBe(''); expect(ok(/^git hash-object --no-filters <pr_body_file>$/)).toBe(p.pr_body_blob)
    const ids = ok(/^git -C <lane> rev-list /).split(' ')
    if (ids[0] !== p.head) { if (!ship || ids.length !== 2 || ids[1] !== p.head) return 'BLOCKED'; names(); expect(ok(/^gstack-lane scan /)).toContain('scan=clean') }
    head = ids[0]
    const ref = cmd(/^env .*gh api /)
    if (ref.code === 0) remote = JSON.parse(ref.out).object.sha; else expect(ref.err).toContain('HTTP 404')
    const pushed = remote === head
    if (!pushed && remote && cmd(/^git -C <lane> merge-base /).code !== 0) return 'BLOCKED'
    // 3
    if (ship && head === p.head && !section()) {
      fs.writeFileSync(file, fs.readFileSync(p.pr_body_file, 'utf8') + '## Documentation\naudited\n')
      if (docs) { fs.writeFileSync(path.join(p.lane, 'guide.md'), 'new\n'); ok(/^gstack-lane commit /); names(); head = ok(/^gstack-lane scan /).match(/scanned_head=(\S+)/)![1] }
    }
    if (stop === 3) return 'stopped'
    // 4
    let prs = list(); if (prs.length) n = String(prs[0].number)
    const live = n ? (JSON.parse(ok(/^env .*gh pr view /)).body as string) : '', own = fs.readFileSync(p.pr_body_file, 'utf8')
    fs.writeFileSync(file, ship ? own + section() + (live.match(/## Known issues[^]*/) || [''])[0] : live.includes(own) ? live : live + own)
    const blob = ok(/^git hash-object --no-filters <publish_file>$/)
    if (n && !pushed) ok(/^env .*gh pr edit /, ship ? '' : ' --title <pr_title_sh>')
    if (stop === 4) return 'stopped'
    // 5, 6
    if (!pushed) { ok(/^git -C <lane> push /); w.pushes++ }
    expect(JSON.parse(ok(/^env .*gh api /)).object.sha).toBe(head)
    if (stop === 5) return 'stopped'
    // 7
    prs = list()
    if (!prs.length) { expect(ship).toBe(true); expect(ok(/^git hash-object --no-filters <publish_file>$/)).toBe(blob); ok(/^env .*gh pr create /); prs = list() }
    expect(prs.map(x => [x.isCrossRepository, x.headRefOid])).toEqual([[false, head]]); n = String(prs[0].number)
    if (stop === 7) return 'stopped'
    p.record_pr.extra.prs.U1.head = head; ok(/^gstack-autobuilder-ops state /)
    return stop === 8 ? 'stopped' : 'done'
  }
  for (const kind of ['new', 'stacked', 'patch'] as Kind[]) for (const docs of kind === 'patch' ? [false] : [false, true]) for (const stop of [0, 3, 4, 5, 7, 8]) test(`publish ${kind}${docs ? ' with a docs commit' : ''}: ${stop ? `stopped after step ${stop}, then resumed` : 'in one go'}`, async () => {
    const packet = await packetFor('feat: unit one')
    withTmp((dir: string) => {
      const w = world(dir, packet, kind)
      if (stop) expect(session(w, docs, stop)).toBe('stopped')
      expect(session(w, docs)).toBe('done')
      const f = w.forge(), body = f.prs[0].body as string, count = (t: string) => body.split(t).length - 1
      expect([f.prs.length, f.creates, f.late, w.pushes]).toEqual([1, kind === 'new' ? 1 : 0, 0, 1])
      expect(f.prs[0].number).toBe(kind === 'new' ? 31 : 12)
      expect(f.prs[0].title).toBe(kind === 'stacked' ? 'feat: unit one' : undefined) // a PATCH leaves the PR its title
      if (kind === 'patch') expect(body).toBe('first text\n## Follow-up\nfixed it\n')
      else expect([count('unit text'), count('## Documentation'), count('- one')]).toEqual([1, 1, kind === 'stacked' ? 1 : 0])
      const rec = JSON.parse(fs.readFileSync(path.join(dir, 'records'), 'utf8').trim().split('\n').pop()!)
      expect([rec.extra.prs.U1.head, rec.phase]).toEqual([w.git('rev-parse HEAD'), `Ship: PR #${kind === 'new' ? 31 : 12}`])
      expect(w.git('rev-list --count HEAD')).toBe(docs ? '3' : '2')
    })
  }, 60_000)
  test('a second commit on top, or a remote branch that went elsewhere, is BLOCKED', async () => {
    const packet = await packetFor('t')
    withTmp((dir: string) => {
      const w = world(dir, packet, 'new'); w.git('commit -q --allow-empty -m one'); w.git('commit -q --allow-empty -m two')
      expect(session(w, false)).toBe('BLOCKED')
    })
    withTmp((dir: string) => {
      const w = world(dir, packet, 'new'), side = w.git(`commit-tree -p ${w.p.base} -m side ${w.git('rev-parse HEAD^{tree}')}`)
      w.git(`push -q origin ${side}:refs/heads/feat/u1`)
      expect(session(w, false)).toBe('BLOCKED'); expect(w.forge().creates).toBe(0)
    })
  }, 60_000)
  test('ordinary repository paths never make a generated command look like a credential', async () => {
    for (const [file, ctl] of [['src/app/@modal/(.)photo/[id]/page.test.ts', 'src/app/@side/ok.test.ts'], ['test/a@2x.test.ts', 'packages/@scope/x/ok.test.ts'], ['test/with space, and+more=1.test.ts', 'test/%5Bok%5D~1.test.ts']]) for (const args of [{}, { privtest: '/tools/privtest.sh' }]) {
      scenarios.__paths = { args, suite: { suite_failing: [file], suite_control: ctl }, exit: (id: string) => (/^(full suite|alone|at base)/.test(id) ? 1 : 0), expect: (r: any) => r.status === 'READY_TO_PUBLISH' }
      const r = await runScenario('__paths', SCRIPT); delete scenarios.__paths
      expect(r.detail).toContain('READY_TO_PUBLISH'); expect(r.ok).toBe(true)
    }
  })
  test('the late documentation path takes exactly the file types the script calls prose', () => {
    const exts = [...steps.match(/every edited file ends in ([^]*?) and is not generated/)![1].matchAll(/`\.([a-z]+)`/g)].map(m => m[1])
    const src = loadScript(SCRIPT).src, re = (name: string) => new Function(`return ${src.match(new RegExp(`^const ${name} = (.*)$`, 'm'))![1]}`)() as RegExp
    expect(exts.length).toBeGreaterThan(0)
    for (const e of ['md', 'txt', 'rst', 'adoc', 'mdx', 'tmpl', 'ts', 'json']) expect([e, exts.includes(e)]).toEqual([e, re('PROSE_RE').test(`docs/x.${e}`)])
    for (const e of exts) expect(re('BOOKKEEP_RE').test(`docs/x.${e}`)).toBe(true)
  })
})
