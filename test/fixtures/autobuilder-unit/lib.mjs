// Shared helpers for the autobuilder-unit.js mock harness and samples (test/autobuilder-unit-harness.test.ts).
// Hermetic: no network, no gh / codex / claude; scratch git repositories only, under os.tmpdir(), always removed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// every synchronous subprocess is bounded (test/spawnsync-timeout-tripwire.test.ts)
export const SUB_TIMEOUT_MS = 30_000
export const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_SCRIPT = path.resolve(HERE, '..', '..', '..', 'autobuilder-loop', 'autobuilder-unit.js')
// Synthetic credential-shaped test data, assembled at runtime from pieces: no source line holds a literal token or a
// URL with userinfo (a pre-push secret scanner reads source text). Each helper returns the exact string it stands for.
export const fake = {
  ghp: s => 'gh' + 'p_' + s,
  gho: s => 'gh' + 'o_' + s,
  pat: s => 'github' + '_pat_' + s,
  sk: s => 's' + 'k-' + s,
  auth: (scheme, user, pass, rest) => scheme + '://' + user + ':' + pass + '@' + rest,
}

// The Workflow runtime compiles the body after `export const meta = {...}` as an async function body.
export function loadScript(scriptPath = DEFAULT_SCRIPT) {
  const src = fs.readFileSync(scriptPath, 'utf8')
  const body = src.slice(src.indexOf('\n}\n', src.indexOf('export const meta')) + 3)
  return { src, body }
}

// A shell block embedded as `const NAME = String.raw\`...\`.split('@{').join('${')`
export function shellBlock(src, name) {
  const k = `const ${name} = String.raw\``
  const a = src.indexOf(k)
  if (a < 0) throw new Error(`shell block ${name} not found`)
  return src.slice(a + k.length, src.indexOf('`.split(', a)).split('@{').join('${')
}

// Hermetic git for scratch repositories: every GIT_* variable of the caller is dropped (GIT_DIR, GIT_WORK_TREE,
// GIT_COMMON_DIR, GIT_CONFIG_*, GIT_TEMPLATE_DIR, ...), system and global config are off, HOME is a scratch directory
// and the init template directory is empty, so nothing outside the scratch tree is read, written or executed.
export function gitEnv(dir, extra = {}) {
  const env = {}
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v
  const home = path.join(dir, '.home'), tpl = path.join(dir, '.git-template')
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(tpl, { recursive: true })
  return Object.assign(env, { HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TEMPLATE_DIR: tpl, GIT_TERMINAL_PROMPT: '0' }, extra)
}
const git = (dir, cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: gitEnv(dir), timeout: SUB_TIMEOUT_MS })

export function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abu-harness-'))
  try { return fn(dir) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

// Run the script's real ID_SH against scratch repositories configured from `spec`:
// { repo_url, lane_url (null/'' = no origin), push_urls: [pushurl entries], push_instead_of: [base, value] }
const ID_CACHE = new Map()
export function realIdentity(idsh, spec) {
  const key = idsh + '\0' + JSON.stringify(spec)
  if (!ID_CACHE.has(key)) ID_CACHE.set(key, runIdentity(idsh, spec))
  return ID_CACHE.get(key).slice()
}
function runIdentity(idsh, spec) {
  return withTmp(dir => {
    const R = path.join(dir, 'repo'), L = path.join(dir, 'lane')
    for (const d of [R, L]) { fs.mkdirSync(d); git(dir, d, 'init', '-q') }
    if (spec.repo_url) git(dir, R, 'remote', 'add', 'origin', '--', spec.repo_url)
    if (spec.lane_url) {
      git(dir, L, 'remote', 'add', 'origin', '--', spec.lane_url)
      for (const p of spec.push_urls || []) git(dir, L, 'config', '--add', 'remote.origin.pushurl', p)
      if (spec.push_instead_of) git(dir, L, 'config', `url.${spec.push_instead_of[1]}.pushInsteadOf`, spec.push_instead_of[0])
    }
    const file = path.join(dir, 'id.sh')
    fs.writeFileSync(file, idsh + '\n')
    const r = spawnSync('bash', [file], { encoding: 'utf8', env: gitEnv(dir, { R, L }), timeout: SUB_TIMEOUT_MS })
    // what the identity agent would see is stdout AND stderr: neither may carry any configured URL
    const urls = [spec.repo_url, spec.lane_url, ...(spec.push_urls || []), ...(spec.push_instead_of || [])].filter(u => u && u.trim().length >= 6)
    const seen = String(r.stdout || '') + String(r.stderr || '')
    const leak = urls.find(u => seen.includes(u))
    if (leak) throw new Error(`ID_SH output leaked a remote URL: ${JSON.stringify(leak)}`)
    return String(r.stdout || '').split('\n').filter(l => l !== '')
  })
}

export const SHA = n => String(n).repeat(40).slice(0, 40)

// Signal the REAL ID_SH while it holds its URL temp file (a git shim stalls `get-url --push`), and report whether the
// temp file survived. TMPDIR is the scratch directory, so any leftover is visible.
export async function realIdTrap(idsh, signal) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abu-harness-'))
  try {
    const realGit = path.join(execFileSync('git', ['--exec-path'], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS }).trim(), 'git')
    const bin = path.join(dir, 'bin'), tmp = path.join(dir, 'tmp'), R = path.join(dir, 'repo')
    fs.mkdirSync(bin); fs.mkdirSync(tmp); fs.mkdirSync(R)
    git(dir, R, 'init', '-q'); git(dir, R, 'remote', 'add', 'origin', '--', 'https://github.com/acme/app.git')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/bash\ncase " $* " in *" --push "*) sleep 20 ;; esac\nexec '${realGit}' "$@"\n`, { mode: 0o755 })
    const file = path.join(dir, 'id.sh'); fs.writeFileSync(file, idsh + '\n')
    const env = gitEnv(dir, { PATH: `${bin}${path.delimiter}${process.env.PATH}`, TMPDIR: tmp, R, L: R })
    const child = spawn('bash', [file], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    const exited = new Promise(res => child.on('exit', (code, sig) => res({ code, sig })))
    const deadline = Date.now() + 10_000
    while (fs.readdirSync(tmp).length === 0 && Date.now() < deadline) await new Promise(r => setTimeout(r, 25))
    const held = fs.readdirSync(tmp).length
    await new Promise(r => setTimeout(r, 100)) // let the shim reach its sleep with the temp file in place
    process.kill(-child.pid, signal) // the whole process group, as a terminal or a timeout would
    const killer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }, 10_000)
    const ex = await exited
    clearTimeout(killer)
    return { held, left: fs.readdirSync(tmp).length, code: ex.code, sig: ex.sig }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

// Run one of the script's URL-blind gh blocks (PSETUP_SH) with a fake `gh` first on PATH: it answers
// `--jq EXPR` by running the REAL jq over `json`, or, when `fail` is set, exits 1 with a token-bearing URL on stderr.
// Returns stdout, stderr and leftover temp files. Optional `setup(dir)` prepares scratch repos and returns extra env.
const FAKE_GH_JQ = `#!/bin/bash
if [ -n "$FAKE_SEQ" ]; then n=$(( $(cat "$FAKE_SEQ/n" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$FAKE_SEQ/n"; [ -f "$FAKE_SEQ/$n.json" ] && FAKE_JSON=$(cat "$FAKE_SEQ/$n.json"); fi
[ -n "$FAKE_SLEEP" ] && sleep "$FAKE_SLEEP"
# TERM-resistant: TERM is ignored (inherited by the child sleep, whose argument is a unique marker for pgrep)
[ -n "$FAKE_STUBBORN" ] && { trap '' TERM; sleep "$FAKE_STUBBORN" & wait; }
# gh honours TERM but leaves a TERM-ignoring grandchild behind in its process group
[ -n "$FAKE_ORPHAN" ] && { (trap '' TERM; exec sleep "$FAKE_ORPHAN") & wait; }
if [ -n "$FAKE_FAIL" ]; then echo "error: Get \\"${fake.auth('https', 'x-token', fake.ghp('fakesecret123'), 'api.github.com/graphql')}\\": $FAKE_FAIL" >&2; exit 1; fi
J=""; prev=""; for a in "$@"; do [ "$prev" = --jq ] && J="$a"; prev="$a"; done
printf '%s' "$FAKE_JSON" | jq -r "$J"
`
export const hasJq = () => spawnSync('jq', ['--version'], { timeout: SUB_TIMEOUT_MS }).status === 0
// noTimeout: PATH holds only the fake gh and links to the tools gstack-ci-state needs, never timeout / gtimeout (the perl path)
const CI_TOOLS = ['bash', 'zsh', 'env', 'perl', 'jq', 'mktemp', 'rm', 'grep', 'date', 'sleep', 'cat', 'nohup', 'kill', 'ps', 'tr', 'awk', 'seq']
const which = t => String(spawnSync('bash', ['-c', `type -P ${t}`], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS }).stdout || '').trim()
export const hasTimeout = () => !!(which('timeout') || which('gtimeout'))
export const hasZsh = () => !!which('zsh')
function ghPath(dir, bin, noTimeout) {
  if (!noTimeout) return `${bin}${path.delimiter}${process.env.PATH}`
  const shim = path.join(dir, 'shim'); fs.mkdirSync(shim)
  for (const t of CI_TOOLS) {
    const w = which(t)
    if (w) fs.symlinkSync(w, path.join(shim, t))
  }
  return `${bin}${path.delimiter}${shim}`
}
// processes whose command line holds the marker (a TERM-resistant fake gh's sleep); always reaped afterwards
export const survivors = marker => String(spawnSync('pgrep', ['-f', `sleep ${marker}`], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS }).stdout || '').trim()
export const reap = marker => spawnSync('pkill', ['-KILL', '-f', `sleep ${marker}`], { timeout: SUB_TIMEOUT_MS })
export function realGhBlock(block, { json = '', fail = '', env = {}, setup, noTimeout = false } = {}) {
  return withTmp(dir => {
    const bin = path.join(dir, 'bin'), tmp = path.join(dir, 'tmp'); fs.mkdirSync(bin); fs.mkdirSync(tmp)
    fs.writeFileSync(path.join(bin, 'gh'), FAKE_GH_JQ, { mode: 0o755 })
    const extra = setup ? setup(dir, (cwd, ...a) => git(dir, cwd, ...a)) : {}
    const file = path.join(dir, 'block.sh'); fs.writeFileSync(file, block + '\n')
    const t0 = Date.now()
    const r = spawnSync('bash', [file], { encoding: 'utf8', timeout: SUB_TIMEOUT_MS, env: gitEnv(dir, Object.assign({ PATH: ghPath(dir, bin, noTimeout), TMPDIR: tmp, FAKE_JSON: json, FAKE_FAIL: fail }, env, extra)) })
    return { stdout: String(r.stdout || '').trim(), stderr: String(r.stderr || ''), left: fs.readdirSync(tmp), ms: Date.now() - t0 }
  })
}
// Run bin/gstack-ci-state (a real process, no network) with the same fake gh. `seq` = one JSON answer per gh call (the
// last one repeats). With `term` (a marker) gh is TERM-resistant and the script gets `sig` once that call is running;
// it is its own process group, so nothing else can be hit. Leftover sleeps are reaped by their unique marker.
export async function realCiState(script, args, { json = '', seq = [], fail = '', env = {}, noTimeout = false, term = '', sig = 'SIGTERM' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abu-harness-'))
  try {
    const bin = path.join(dir, 'bin'), tmp = path.join(dir, 'tmp'), sq = path.join(dir, 'seq'); for (const d of [bin, tmp, sq]) fs.mkdirSync(d)
    fs.writeFileSync(path.join(bin, 'gh'), FAKE_GH_JQ, { mode: 0o755 })
    seq.forEach((j, i) => fs.writeFileSync(path.join(sq, `${i + 1}.json`), j))
    const e = gitEnv(dir, Object.assign({ PATH: ghPath(dir, bin, noTimeout), TMPDIR: tmp, FAKE_JSON: seq.length ? seq[seq.length - 1] : json, FAKE_FAIL: fail, FAKE_SEQ: sq }, term ? { FAKE_STUBBORN: term } : {}, env))
    const t0 = Date.now()
    const c = spawn('bash', [script, ...args], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: e })
    let stdout = '', stderr = ''
    c.stdout.on('data', d => { stdout += d }); c.stderr.on('data', d => { stderr += d })
    const exited = new Promise(r => c.on('close', (code, signal) => r({ code, signal })))
    const killer = setTimeout(() => { try { process.kill(-c.pid, 'SIGKILL') } catch {} }, SUB_TIMEOUT_MS)
    let started = false, t1 = t0
    if (term) {
      while (!survivors(term) && Date.now() - t0 < 20_000) await new Promise(r => setTimeout(r, 50))
      started = !!survivors(term); t1 = Date.now(); c.kill(sig)
    }
    const ex = await exited; clearTimeout(killer)
    const calls = fs.existsSync(path.join(sq, 'n')) ? Number(fs.readFileSync(path.join(sq, 'n'), 'utf8')) : 0
    return { stdout: stdout.trim(), stderr, code: ex.code, ms: Date.now() - t1, left: fs.readdirSync(tmp), calls, started }
  } finally { if (term) reap(term); fs.rmSync(dir, { recursive: true, force: true }) }
}
