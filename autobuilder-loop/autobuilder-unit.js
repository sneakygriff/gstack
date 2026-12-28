export const meta = {
  name: 'autobuilder-unit',
  description: 'gstack /autobuilder-loop v1.8 reference ship-unit pipeline: refresh briefs, build waves, integrate + SHIP_METER (prod/test), two-seat gate (Seat C Fable high || Seat X Codex Astra high) with path-scoped Docker and mutation, owner-routed fixes, /ship prepare with skip list, CHANGELOG fact-check, PR text, read-only secret scan, READY_TO_PUBLISH packet. Never pushes, opens a PR or merges.',
  whenToUse: 'Once per ship-unit of an /autobuilder-loop run (flow FULL or LITE), or once per fix to an open, unmerged PR of the run (flow PATCH).',
  phases: [
    { title: 'Refresh', detail: 'brief refresh vs base; named checks + mutation targets per task' },
    { title: 'Build', detail: 'waves: Claude in the lane (Haiku max for T0/T1, checks[] enforced), Codex via gstack-lane in per-task worktrees' },
    { title: 'Integrate', detail: 'unit verification, SHIP_METER prod/test split, LITE size check' },
    { title: 'Gate', detail: 'Seat C (Fable high) || Seat X (Codex Astra high) || mutation || Docker-if-triggered; consolidate with the rulings register' },
    { title: 'Fix', detail: 'owner-routed; P2 fix-now -> scoped delta review; P1 -> re-run only failed/invalidated members' },
    { title: 'Ship', detail: 'ledger + hardening rows, /ship prepare with skip list, CHANGELOG fact-check, PR text, guard scan, READY_TO_PUBLISH (never pushes or merges)' },
  ],
}

// =====================================================================================================
// autobuilder-unit.js -- reference unit workflow for gstack /autobuilder-loop v1.8.0
// retro-2026-10-19 item 7
//
// PURPOSE
//   Runs ONE ship-unit of an /autobuilder-loop run end to end as a Workflow-tool script:
//   Refresh -> Build (waves) -> Integrate + SHIP_METER -> Gate -> Fix -> Ship -> READY_TO_PUBLISH (FULL/LITE),
//   or, for a fix to an OPEN PR of the run, PATCH: Fix -> targeted tests -> delta review -> READY_TO_PUBLISH.
//   It ends with everything committed, reviewed and scanned, and a `publish` packet. It NEVER pushes, opens or
//   edits a PR, waits for CI, or merges: the orchestrator session publishes the packet with plain commands
//   (sections/release.md, "Publish the packet"), and merges, decisions, the audit trail, flow sizing and the
//   hardening batch are its work too (see the skill's "## The loop").
//   Generalized from a production run's unit pipeline; every project-specific value comes from args.
//
// HOW TO LAUNCH
//   1. Copy this file into the orchestrator session's scratchpad (the Workflow tool refuses a
//      scriptPath outside the session):  cp ~/.claude/skills/gstack/autobuilder-loop/autobuilder-unit.js <scratchpad>/
//   2. Workflow({ scriptPath: '<scratchpad>/autobuilder-unit.js', args: { ...see below } })
//      Pass args as a JSON object (not a JSON-encoded string).
//   3. Record the returned runId as workflow_run_id in $RUN_DIR/state.json (the script keeps that key
//      but cannot know its own run id). To resume after a limit stop or a script edit:
//      Workflow({ scriptPath, args: <same args>, resumeFromRunId: <runId> }) -- prompts are byte-stable
//      when an optional arg is absent, so the unchanged prefix replays from cache.
//   4. Read the returned object: status READY_TO_PUBLISH | STOPPED | BLOCKED, `stopped` (the reason), `decision`
//      (what the operator must decide), failure_class / wait_until for limit stops, rounds, incidents. Only
//      READY_TO_PUBLISH carries `publish`. It says the head is fit to publish, never that it was published.
//
// ARGS (* = required)
//   runDir*            $RUN_DIR (state.json, gates/<unit>/rulings.json, attempts/, wt/, ledger, hardening.json)
//   lane*              the lane worktree the unit is built in (Claude edits go through Bash there)
//   repo*              the primary repository checkout (gstack-lane worktree add --repo)
//   briefsDir*         directory holding <taskId>.md briefs
//   reportsDir*        directory for every report this script asks agents to write
//   unit*              unit id (e.g. "U7"); used in labels, report names, ledger ids, gates/<unit>/
//   base*              full SHA of the base the unit branches from (and is metered/gated against)
//   branch*            the unit branch (created in the lane from base when missing)
//   flow               'FULL' | 'LITE' | 'PATCH'                                   default 'FULL'
//   gateClass          'ordinary' | 'critical' (T3-containing or FINAL milestone)   default 'ordinary'
//   prNumber           PATCH only: the open PR whose branch receives the fix
//   waves              [[{id, impl:'claude'|'codex', model, effort, tier:'T0'..'T3', note}]]
//                      routing follows the skill's table (T0/T1 Haiku max; T2 L3 Sol -> L2 Opus 5.6 -> L1 Opus 5.6;
//                      T3 L2 Opus 5.6 -> L3 Astra -> L1 Opus 5.6). The tier guard runs BEFORE a `model` override:
//                      a Sonnet / Haiku / Luna override on a T2/T3 task, Sol on a T3 Codex task, or Luna on any Codex
//                      task is refused (recorded) and the tier default runs.
//   verdictParser      'jev' turns on the lib/verdict-parser.ts shadow (GSTACK_VERDICT_PARSER=jev; this VM has no process.env, so
//                      the orchestrator passes the flag here). Any other value, or absent: off, prompts unchanged
//   briefsAt           {base, blobs: {<task id>: <git hash-object of its brief>}}, recorded when the briefs were finished
//                      (after the planning pass), never at launch. When base is exactly this unit's base and a receipt shows
//                      every brief still at its blob id, the refresh is short: checks, project commands, mutation targets,
//                      disjointness and baseline, without re-verifying each path. Anything else, or absent: the full refresh
//   context            unit context for the brief refresh (and the PATCH request)
//   gateFocus          extra focus text for both gate seats
//   dockerFocus        replaces the default Docker smoke instructions
//   dockerGlobs        Docker trigger globs (default: the v1.8 list below)
//   shipNotes          extra PR-body text
//   prebuilt           text: the lane branch is already built; skip Refresh + Build
//   maxRounds          full gate rounds before asking                              default 3
//   autoFourth         one automatic extra round when the last round found a NEW P1 with an in-scope fix  default true
//   synModel           synthesis model override (refresh, consolidation, delta review from the rounds below).
//                      synModel, deltaModel and seatCModel accept ONLY ORCH_MODELS (any other value stops the unit)
//   synGateFrom        round from which synModel also replaces Seat C's first model
//   synConsFrom        round from which synModel replaces the consolidator's first model
//   seatCModel         Seat C first model (L1)                                     default 'fable'
//   seatXModel         Seat X Codex model (L3): accepted ONLY as 'gpt-6-astra' (any other value stops the unit);
//                      Sol is reachable only through the R1 substitution                default 'gpt-6-astra'
//   shipModel          model for the /ship dispatches (default: haiku max with the skip list, else claude-opus-5-6)
//   deltaModel         first model of the one-Claude-seat scoped delta review (default: synthesis chain)
//   extraFixes         [{owner, item, severity?, checks?:[{name, command}]}] operator-ordered fixes (PATCH: the fixes
//                      to apply); `checks` = the targeted tests the fix must pass, as location-free commands (CHECK_RULE);
//                      an owner that is not a task of `waves` must carry `tier` (T0-T3; optional impl/model) or PATCH stops
//   extraFixRound      the gate round whose fix list extraFixes join
//   mergeNotes         extra text for the wave-merge agent
//   shipOpenP1         operator decision text: ship although the final gate kept P1s
//   shipOpenP1Markers  [string] shortcut comments to add (comment-only commit) when shipOpenP1
//   shipExtra          extra text for the /ship dispatch
//   gateAttempt        gate attempt counter, folded ONLY into the Seat X dispatch when set (absent = byte-stable prompts).
//                      The orchestrator passes gateAttempt: <n> (incremented) when it resumes with resumeFromRunId after
//                      a Seat X quota wait: otherwise the resume replays the cached ABSENT and Astra is never re-attempted.
//                      Seat C / Docker / mutation results at the same SHA replay from cache (still valid).
//   deltaKnown         known context for delta reviews
//   privtest           private test-DB helper command: "<privtest> <db> <worktree> reset|run <files>"
//   suiteShards        whole number 1-6: parallel shards of the one full-suite run at Integrate (bin/gstack-suite-shards,
//                      one private database per shard). Used only with privtest; without it the project's own full-suite
//                      command runs once, unsharded. A project with fewer test files than shards must set
//                      1: an empty shard counts as a failed run                    default 4
//   liteLocCap         LITE production-LOC cap                                     default 400
//   acceptDegraded     operator record accepting a DEGRADED gate (needed before /ship on DEGRADED). It is also the
//                      step-0 policy answer "ordinary gates may close DEGRADED on a cooling Codex lane": without it an
//                      Astra quota/cooling on an ordinary gate WAITS for the reset like a critical gate (ruling R1)
//   sensitiveGlobs     sensitive-path globs (LITE -> FULL, PATCH -> full re-round); replaces BOTH defaults (the
//                      camelCase-aware token classifier and the structural globs below); then nothing else decides,
//                      test files included
//
// SEAT X RULE (ruling R1): Sol `gpt-6.1-sol` high gets ONE substitute attempt only on an ORDINARY gate whose Astra
//   attempt ended `timeout` (after the helper's medium retry) or `error`. Never on `auth`, never when codex_reviews is
//   disabled/off (Seat X is then ABSENT by config), never on `quota`/cooling: gstack-lane refuses a cooling lane and L3
//   cools lane-wide, so Sol cannot run after an Astra quota. Astra quota/cooling => Seat X ABSENT and the gate waits
//   (wait_until = the l3 reset; resume at reset + 2 min) unless acceptDegraded is set on an ordinary gate. A critical
//   gate always waits. A per-model L3 cooldown (which would allow Sol on Astra quota) is a gstack-lane follow-up.
// SAFETY: no per-task review pass (ruling R2: the two gate seats review the whole unit diff, so the opposite-vendor
//   seat IS each T1+ task's other-vendor assessment). Every commit goes through `gstack-lane commit` or is covered,
//   before any packet, by the same guard scan (ruling R9; gstack-lane scan, read-only). INVALID is sticky within a gate: only a PRESENT result for that
//   seat clears it, and it is re-run at the same SHA before any fix, cap or DEGRADED path (R3). Ship and PATCH fail closed: a missing/incomplete review,
//   delta review, fact-check, inventory, PR body, guard scan or state write means no packet (ruling R4).
// REPO PATHS: every path an agent reports is validated (PATH_OK; [ ] ( ) and spaces allowed). LIMIT: a NON-ASCII file
//   name BLOCKs the unit (invalid_path:<field> (...; <path:ID>: non_ascii; ...)); rename the file
//   to ASCII. Credential-shaped names are sensitive and are shown only as <path:ID>.
//
// Markers: "retro-2026-10-19 item N" = brief item N; "v1.8 decision D-X" = spec decision D-X.
// This script runs inside the Workflow VM: no filesystem access, no wall-clock or random calls; every
// file read/write (state.json, rulings.json, ledgers) is done by a cheap rote agent.
// =====================================================================================================

const A = args || {}

// ---------- helpers -----------------------------------------------------------------------------------
const J = x => JSON.stringify(x)
const has = v => !(v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0))
// optional prompt segment: '' when the arg is absent, so prompts stay byte-stable for resume
const opt = (v, f) => (has(v) ? f(v) : '')
const arr = v => (Array.isArray(v) ? v : [])
const slug = x => String(x).toLowerCase().replace(/[^a-z0-9]/g, '')
const safe = x => (String(x).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 60) || 'x')
const uniq = xs => xs.filter((x, i) => xs.indexOf(x) === i)
const SHA_RE = /^[0-9a-f]{40}$/
const lastSha = s => { const m = String(s || '').match(/[0-9a-f]{40}/g); return m ? m[m.length - 1] : '' }

function globToRe(glob) {
  let re = ''
  let brace = false
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') { re += '(?:.*/)?'; i += 2 } else { re += '.*'; i += 1 }
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '{') { brace = true; re += '(?:' }
    else if (c === '}' && brace) { brace = false; re += ')' }
    else if (c === ',' && brace) re += '|'
    else re += /[.+^$()|[\]\\]/.test(c) ? '\\' + c : c
  }
  return new RegExp('^' + re + '$')
}
const touches = (files, res) => arr(files).filter(f => res.some(r => r.test(String(f).replace(/^\.\//, ''))))

// ---------- args, constants ---------------------------------------------------------------------------
const REQUIRED = ['runDir', 'lane', 'repo', 'briefsDir', 'reportsDir', 'unit', 'base', 'branch']
const FLOW_REQ = String(A.flow || 'FULL').toUpperCase()
const GATE_CLASS = String(A.gateClass || 'ordinary').toLowerCase()
const RUN = A.runDir, LANE = A.lane, REPO = A.repo, B = A.briefsDir, R = A.reportsDir
const UNIT = String(A.unit), BASE = A.base, BR = A.branch
const U = slug(UNIT), UNIT_DIR = safe(UNIT), LID = UNIT.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
const GATES = `${RUN}/gates/${UNIT_DIR}`
const RULINGS = `${GATES}/rulings.json` // retro-2026-10-19 item 2
const MAXR = Number(A.maxRounds) > 0 ? Number(A.maxRounds) : 3
const AUTO4 = A.autoFourth !== false // retro-2026-10-19 item 4
const SEATC = A.seatCModel || 'fable' // v1.8 decision D-B
const SEATX = 'gpt-6-astra' // v1.8 decision D-B + R1: Seat X's first attempt is always Astra (seatXModel is validated in main)
const LITE_CAP = Number(A.liteLocCap) > 0 ? Number(A.liteLocCap) : 400 // v1.8 decision D-E
const VERDICT_JEV = A.verdictParser === 'jev'
// retro-2026-10-19 item 6: production-LOC meter thresholds (operator to confirm)
const PROD_WARN = 2000, PROD_CAP = 2500, PROD_LINEAR_CAP = 3000, TEST_WARN = 5000
const GL = '~/.claude/skills/gstack/bin/gstack-lane'
const SK = '~/.claude/skills/gstack'
const TRAILER = 'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>'
const PR_FOOTER = '🤖 Generated with [Claude Code](https://claude.com/claude-code)'
const DB = `ab_${U}`
const SHARDS = has(A.suiteShards) ? Number(A.suiteShards) : 4 // validated in argProblem

// retro-2026-10-19 item 3: Docker trigger globs (operator to confirm)
const DEFAULT_DOCKER_GLOBS = ['**/docker-compose*.y*ml', '**/compose*.y*ml', '**/Dockerfile*', '**/.env*', '**/env.{ts,mjs,js}', '**/env/**', '**/migrations/**', '**/*.sql', '**/prisma/schema.prisma', '**/app/**/route.*', '**/app/**/page.*', '**/app/**/layout.*', '**/pages/**', '**/api/**', '**/middleware.*']
const DOCKER_GLOBS = arr(A.dockerGlobs).length ? arr(A.dockerGlobs) : DEFAULT_DOCKER_GLOBS
const DOCKER_RES = DOCKER_GLOBS.map(globToRe)
// v1.8 decision D-E + rulings R6 / S1: the sensitive-path classifier OVER-matches (a false positive only upgrades LITE to
// FULL; a false negative skips review depth). Case-insensitive sensitive tokens at a path-segment start (/ _ - . or a
// camelCase boundary); only author* is excluded. Plus structural globs (public APIs, routes, middleware, SQL, schema).
// The sensitiveGlobs arg replaces BOTH defaults.
// (security review r8: identity / credential / access-control tokens added; prefix matching at a segment start, so
// keyboard.ts and tokenizer.ts over-match as sensitive (acceptable), console.ts does not). sign+in|up and log+in match
// across a separator, so the camel split of userSignIn / userSignUp / userLogIn (sign/in, log/in) still matches.
const SENSITIVE_TOKEN_RE = /(^|[\/_.\-])(o?auth(?!or)[a-z]*|authn|authz|authori[sz]|authenticat|session|permissions?|rbac|acl|payments?|billing|checkout|stripe|secrets?|crypto|migrations?|pii|gdpr|erasure|anonymi[sz]|privacy|consent|sar(?![a-z])|webhooks?|cron|security|log[\/_.\-]?in|sign[\/_.\-]?(?:in|up)|passwords?|passwd|credentials?|tokens?|jwt|oidc|saml|sso|cookies?|csrf|xsrf|cors|admin(?=[^\/]*$)|admin\/(?:.*[\/_.\-])?(?:guard|gates?(?![a-z])|staff|users?(?![a-z])|access|bearer|scoped)|roles?|privileg|keys?|certs?|tls|ssl)/
// Measured over a real repository and its last 40 PRs: `admin` alone caused most matches. A folder called admin is now not
// enough; a file NAMED admin, an admin page or layout (where role checks live), guards, staff and access under admin/, and
// server actions are. LOGIC tokens (customer data, *-actions.ts, and under admin/ also money and writes) skip UI and prose
// files, which show such values but do not compute them. Money and price names outside admin/ are light by the user's choice.
const SENSITIVE_LOGIC_RE = /(^|[\/_.\-])(?:customers?|actions?\.[cm]?[jt]s$|admin\/(?:.*[\/_.\-])?(?:pric(?:e|ing)|invoic|refund|discount|vouchers?|coupon|gift[\/_.\-]?card|rates?(?![a-z])|tax(?!on)|vat(?![a-z])|fees?(?![a-z])|totals?(?![a-z])|deposit|balance|ledger|payout|money|currency|quote|write|create|update|edit(?!or)|delete|remove|save|merge|cancel|approve|grant|revoke|impersonat|export|import(?!ant)))/
const DISPLAY_RE = /\.(tsx|jsx|vue|svelte|css|scss|md|txt|rst)$/i
// a test file alone is never sensitive by default (credential-shaped names still are); under pages/ or routes/ a router may serve it
const TEST_FILE_RE = /^(?!(?:.*\/)?(?:pages|routes)\/).*\.(test|spec)\.[cm]?[jt]sx?$/i
const DEFAULT_SENSITIVE_GLOBS = ['**/*.sql', '**/prisma/schema.prisma', '**/api/**', '**/app/**/route.*', '**/middleware.*', '**/proxy.{ts,js}', '**/admin/**/{page,layout,template}.*', '**/actions.*', '**/actions/**']
const SENSITIVE_GLOBS = arr(A.sensitiveGlobs).length ? arr(A.sensitiveGlobs) : DEFAULT_SENSITIVE_GLOBS
const SENSITIVE_RES = SENSITIVE_GLOBS.map(globToRe)
// splits acronym boundaries too. Samples (pinned in the mock harness): sensitive = HTTPAuthHandler, APIPermissions,
// OAuth2Client, XMLPaymentParser, OAuthButton, userSession, stripeClient, ACLs, RBACs, userACLs; not sensitive =
// author.md, author.ts, authors/, coauthor, AuthorCard, HTMLParser, oracle
const camelSplit = f => String(f).replace(/^\.\//, '').replace(/([A-Z]+)([A-Z][a-z])/g, '$1/$2').replace(/([a-z0-9])([A-Z])/g, '$1/$2').toLowerCase()
// ruling S5: a match in ANY normalized form is sensitive: the raw lowercased path, the lower->upper split only, and the full
// acronym split (ACLs, RBACs, userACLs only match in the first two)
const lowerSplit = f => String(f).replace(/^\.\//, '').replace(/([a-z0-9])([A-Z])/g, '$1/$2').toLowerCase()
const tokenForms = f => [String(f).replace(/^\.\//, '').toLowerCase(), lowerSplit(f), camelSplit(f)]
// a token- / userinfo-shaped path (pathSecret) is ALWAYS sensitive, whatever sensitiveGlobs says
const byDefault = f => !TEST_FILE_RE.test(f) && (touches([f], SENSITIVE_RES).length > 0 || tokenForms(f).some(x => SENSITIVE_TOKEN_RE.test(x) || (!DISPLAY_RE.test(f) && SENSITIVE_LOGIC_RE.test(x))))
const sensitiveByDefault = f => byDefault(String(f).replace(/[()]/g, '')) // a route group (admin)/ is an admin/ folder
const sensitiveFiles = files => arr(files).filter(f => pathSecret(f) || (arr(A.sensitiveGlobs).length ? touches([f], SENSITIVE_RES).length > 0 : sensitiveByDefault(f)))
// prose = by EXTENSION only (ruling S2: .mdx is code; a docs/example.js is code and gets a code review)
const PROSE_RE = /\.(md|txt|rst)$/i
// release bookkeeping /ship may add after the gated head: VERSION and .md/.txt/.rst prose ONLY. Any package.json change,
// a version bump included, is code (orchestrator ruling: no parser-based version-only exemption; every such check opened a
// new differential). A /ship version bump in package.json therefore gets the cheap one-seat scoped ship-delta review.
const BOOKKEEP_RE = /(^|\/)VERSION$|\.(md|txt|rst)$/i

// waves / tasks
const WAVES = arr(A.waves).map(w => arr(w))
// TASKS / IDS / OWNERS are mutated IN PLACE (never reassigned) when a mid-milestone meter stop defers unbuilt waves,
// so every later prompt and the FIX_ITEM owner enum see only the built scope.
const TASKS = WAVES.flat()
const IDS = TASKS.map(t => t.id)
const byId = Object.fromEntries(TASKS.map(t => [t.id, t]))
const OWNERS = IDS.concat(['integration'])
let BRIEFS = IDS.map(id => `${B}/${id}.md`).join(', ')
const tierOf = t => { const x = String((t && t.tier) || '').toUpperCase(); if (/^T[0-3]$/.test(x)) return x; return /haiku/.test(String((t && t.model) || '')) ? 'T1' : 'T2' }
const isLow = t => ['T0', 'T1'].includes(tierOf(t))
const HAIKU = { model: 'haiku', effort: 'max' } // v1.8 decision D-C: Haiku 5.5 at MAX effort for dev work
const OPUS = { model: 'claude-opus-5-6', effort: 'high' }
const L2_MODEL = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', 'claude-opus-5-6': 'claude-opus-5-6', 'claude-opus-5-5': 'claude-opus-5-5', 'claude-opus-4-8': 'claude-opus-5-6', fable: 'claude-opus-5-6' }
const l3Effort = e => (['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(e) ? e : (e === 'max' ? 'xhigh' : 'high'))
// Rule 1 tier guard, applied BEFORE any `model` override: T2/T3 never run on Sonnet, Haiku or Luna; T3 Codex is Astra
// only (Sol is legal up to T2); Luna is never a dev model (D-C: R-lane spillover only), on any tier.
const CLAUDE_HI = ['claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-4-8', 'fable']
const CODEX_BY_TIER = { T0: ['gpt-6.1-sol', 'gpt-6-astra'], T1: ['gpt-6.1-sol', 'gpt-6-astra'], T2: ['gpt-6.1-sol', 'gpt-6-astra'], T3: ['gpt-6-astra'] }
function tierGuard(t) {
  const m = String((t && t.model) || '').toLowerCase()
  if (!m) return { model: '', refused: '' }
  if (t.impl === 'codex') return CODEX_BY_TIER[tierOf(t)].includes(m) ? { model: m, refused: '' } : { model: '', refused: m }
  if (isLow(t)) return { model: m, refused: '' }
  return CLAUDE_HI.includes(m) ? { model: m, refused: '' } : { model: '', refused: m }
}
// The same rule applied to the model that RAN (actual_model), for T2/T3 results: a silently substituted model never counts
// as DONE. Legal = ORCH_MODELS, plus the override this step asked for when CLAUDE_HI allows it. '' = legal, else the reason.
// A date stamp or a [1m] context suffix does not change the model, and a full Fable id is whatever version the alias names today.
function ranBelowTier(tier, step, actual) {
  if (!['T2', 'T3'].includes(tier)) return ''
  const m = String(actual || '').trim().toLowerCase().replace(/\[1m\]$/, '').replace(/-\d{8}$/, '').replace(/^claude-fable-\d+(-\d+)*$/, 'fable')
  const legal = step.lane === 'l3' ? CODEX_BY_TIER[tier] : ORCH_MODELS.concat(CLAUDE_HI.filter(x => x === step.model))
  return legal.includes(m) ? '' : `ran on ${m ? J(m) : 'an unreported model'} (requested ${step.model}), not a legal ${tier} implementer`
}
// T0/T1 Claude model (Haiku max by default; an explicit low-tier override is honoured)
function lowModel(t) {
  const m = String(t.model || '').toLowerCase()
  const eff = t.effort || 'high'
  if (!m || m === 'haiku' || m === 'claude-haiku-5-5') return HAIKU
  if (m === 'sonnet' || m === 'claude-sonnet-5-5') return { model: 'sonnet', effort: eff }
  if (m === 'claude-opus-5-5' || m === 'claude-opus-4-8') return { model: m, effort: eff }
  return { model: 'claude-opus-5-6', effort: eff }
}
// The skill's routing table as an ordered lane chain (first available lane wins; LANE_UNAVAILABLE -> next).
//   T0/T1 claude: L1 Haiku max (-> L2 Haiku spill; check gap -> escalation)   T0/T1 codex: L3 <model> -> L1 Haiku max
//   T2 codex: L3 Sol -> L2 Opus 5.6 -> L1 Opus 5.6                             T2 claude: L2 Opus 5.6 -> L1 Opus 5.6
//   T3 claude: L2 Opus 5.6 -> L3 Astra xhigh -> L1 Opus 5.6                    T3 codex: L3 Astra xhigh -> L2 Opus 5.6 -> L1 Opus 5.6
function implChain(t) {
  if (isLow(t)) {
    const l1 = { lane: 'l1', low: true, m: lowModel(t) }
    return t.impl === 'codex' ? [{ lane: 'l3', model: tierGuard(t).model || 'gpt-6.1-sol', effort: t.effort || 'high' }, { lane: 'l1', low: true, m: HAIKU }] : [l1]
  }
  const g = tierGuard(t)
  const eff = t.effort || 'high'
  const T3 = tierOf(t) === 'T3'
  if (t.impl === 'codex') {
    const cm = g.model || (T3 ? 'gpt-6-astra' : 'gpt-6.1-sol')
    return [{ lane: 'l3', model: cm, effort: t.effort || (cm === 'gpt-6-astra' ? 'xhigh' : 'high') }, { lane: 'l2', model: 'claude-opus-5-6', effort: 'high' }, { lane: 'l1', model: 'claude-opus-5-6', effort: 'high' }]
  }
  const l1m = g.model || 'claude-opus-5-6'
  const l2 = { lane: 'l2', model: L2_MODEL[l1m] || 'claude-opus-5-6', effort: eff }
  const l1 = { lane: 'l1', model: l1m, effort: eff }
  return T3 ? [l2, { lane: 'l3', model: 'gpt-6-astra', effort: 'xhigh' }, l1] : [l2, l1]
}
const routeDesc = t => implChain(t).map(s => (s.low ? `L1 ${s.m.model} ${s.m.effort}` : `${s.lane.toUpperCase()} ${s.model}`)).join(' -> ')

// synthesis tier: fable -> claude-opus-5-6 -> claude-opus-4-8 (retro-2026-10-19 item 5)
const SYN_CHAIN = ['fable', 'claude-opus-5-6', 'claude-opus-4-8']
// The only models the synModel / deltaModel / seatCModel args may name. Shorter than CLAUDE_HI and SEATC_MODELS on
// purpose: the per-task implementer override and the Seat C runtime allowlist accept one older Opus that is never dispatched
// to orchestrate or review.
const ORCH_MODELS = ['fable', 'claude-fable-5-1', 'claude-fable-5-2', 'claude-opus-5-6', 'claude-opus-4-8']
const synFirst = (from, round) => ((A.synModel && round >= from) ? A.synModel : 'fable')
const synChain = first => uniq([first].concat(SYN_CHAIN))

// ---------- shared prompt fragments -------------------------------------------------------------------
const PRIV = (db, wt) => opt(A.privtest, p => ` DB-backed tests run on a private database via ${p} ${db} ${wt} reset|run <files> (each file single-quoted; your own database; never another agent's).`)
// Build runs a concurrency suite once and never the whole suite. After Build both belong to the proof run (proofText).
const BUILD_RULE = 'Multi-connection / concurrency suites the briefs name run once here (Integrate repeats them 5x); a failure is a failure. Do not run the whole test suite here, even where a brief names it: Integrate runs it once for the unit.'
const PROOF_RULE = 'Do not run the whole test suite unless the PROOF RUN holds it: CI on the PR is the wide check after a fix.'
const runRule = job => (job.spec ? PROOF_RULE : BUILD_RULE)
// A command that is the WHOLE suite and nothing else. Anchored and closed: a file, a filter (-t, --project, --shard), a
// pipe, a second command or any unknown flag means "not obviously the full suite", so a targeted check is never dropped.
const SUITE_CMD_RE = new RegExp('^(?:CI=(?:1|true) )?(?:'
  + '(?:npm|pnpm|yarn|bun)(?: run)? test|(?:npx |bunx |bun x |pnpm exec |yarn )?(?:vitest(?: run)?|jest)'
  + '|(?:python3? -m )?pytest|go test \\./\\.\\.\\.|cargo test(?: --workspace| --all)?|make test'
  + ')(?: --(?= -)| --?(?:run|ci|silent|quiet|q|verbose|v|coverage|no-coverage|bail|runInBand))*$')
function isFullSuite(c) {
  if (c && c.scope === 'full_suite') return true
  const cmd = String((c && c.command) || '').trim().replace(/\s+/g, ' ')
  if (has(A.privtest) && cmd.startsWith(`${A.privtest} `)) return /^\S+ \S+ (?:run|shards \d)$/.test(cmd.slice(String(A.privtest).length + 1))
  return SUITE_CMD_RE.test(cmd)
}
const EDIT_NOTE = 'File edits: make every edit through Bash (python3 or a heredoc) inside your worktree; a session hook may block the Write/Edit tools for sibling worktrees.' // retro-2026-10-19 item 10(a)
const SEV = 'Severities: [P1] = ship-blocker (wrong behaviour, data loss, security, a spec violation, a test that cannot fail for the thing it claims to guard); [P2] = lower. Each finding: severity, file:line, one-sentence defect, concrete failure scenario, suggested fix. CHANGELOG and docs prose is never [P1].'
// retro-2026-10-19 item 3: section F carried verbatim into the skill's mutation rule
const SECF = 'SECTION F (mutation probe bound + survivor severity): the round-1 probe runs EVERY brief-named mutation target plus AT MOST 10 mutants of its own choosing (the riskiest invariants; it lists which own mutants it chose). P1 (blocks the gate): a surviving BRIEF-NAMED mutant, a survivor from an earlier round that a fix claimed to kill, or any survivor whose survival reveals a production-reachable defect (wrong behaviour, not just a weaker test). P2 fix-now: other surviving own mutants that expose a real test-strength gap on CORRECT production code (cheap test-only fixes, each re-verified by re-running exactly that mutant). Not a finding: equivalent / redundant mutants (record them in the report, no fix). The mutation member PASSes when no P1 per this table survives.'
// v1.8 decision D-B: ONE Seat C pass = plan-eng-review methodology + /review checklist, union of both skip lists
const SEATC_SKIP = 'SKIP in both skills: Preamble, AskUserQuestion format, telemetry, Step 0 / base-branch detect, the Scope gate, Design Doc Check, office-hours / Prerequisite Skill Offer, Review Readiness Dashboard, Plan File Review Report, Outside Voice, Completeness / Boil-the-Ocean, Search Before Building, Completion Status Protocol, the Review Army dispatch, the Adversarial / Codex step, the entire Fix-First / Step 5 flow and any commit, Greptile resolution, review-log persist.'
// retro-2026-10-19 item 8 + ruling R8: /ship skip list (passed only when the gate is CLEAN or an accepted DEGRADED).
// Sections are named by their HEADING TEXT in ship/SKILL.md and ship/sections/*.md, never by step number.
// The set matches the skill's step-f skip list: Pre-Landing Review through Fix-First and persistence, Greptile, the
// adversarial step and any outside voice are skipped, and "Bind the reviews" is REPLACED by saving the reviewed-tree
// snapshot (gstack-wtree) that "Verification Gate" stage 2 compares against. Full heading text, verbatim from the
// generated ship/SKILL.md (resolver headings included).
const SHIP_SKIP = 'SKIP LIST (this unit\'s gate already reviewed this head; valid inside autobuilder runs only), sections of ship/SKILL.md and its sections/*.md named by heading text: skip "Pre-Landing Review" and everything through "Fix-First and persistence" ("Review Army — Specialist Dispatch", "Collect and merge findings", "Red Team dispatch (conditional)", "Exploratory QA (before Fix-First)", "Cross-review finding dedup"), "Early Greptile PR (after the free tests pass)", "Address review bot comments (if PR exists)", "Adversarial review", "Outside Voices — Advisory Panel (recommendation only; the user decides)" and any other outside-voice or Codex step. REPLACE "Bind the reviews" with saving the reviewed-tree snapshot: right after "Merge the base branch (BEFORE tests)" and before "Version bump (auto-decide)", run ~/.claude/skills/gstack/bin/gstack-wtree, keep its output as the reviewed tree and report it as reviewed_tree (the unit script binds it to the merged gated tree and compares it with the tree it publishes, standing in for "Verification Gate" stage 2, so do not run that section here).'
// Bounded background polling for a gstack-lane helper launch (ruling R4: a hard deadline even when no status file appears)
const POLL = (cmd, out, budget) => `Launch it in the background and record its PID: ( nohup ${cmd} >/dev/null 2>&1 & echo $! > "$ADIR/pid" ); then echo $(( $(date +%s) + ${budget} )) > "$ADIR/deadline". Poll in separate Bash calls, each under 10 minutes: for i in $(seq 1 18); do kill -0 "$(cat "$ADIR/pid")" 2>/dev/null || break; [ "$(date +%s)" -ge "$(cat "$ADIR/deadline")" ] && break; sleep 30; done — repeat until the helper process is gone or the deadline has passed; never end your turn while it runs and never start a second run. Deadline passed with the helper still running: kill "$(cat "$ADIR/pid")" and treat it as class timeout. Helper gone (or killed) and "${out}.status.json" missing: the helper never ran or died early (denied, missing, bad arguments) — class error, no evidence; stop waiting at once.`
// Seat C on L2: mechanical decode + adjudication of the helper's JSON transport (the review TEXT, never the JSON wrapper).
// INVALID before ABSENT, like gstack-lane adjudicate: tainted (checked FIRST, whatever the class) / class error / non-zero exit / wrong runtime model / empty
// text / no completion marker => INVALID; auth|quota|timeout|throttle => ABSENT; no status file => ABSENT (never ran).
const SEATC_L2_ADJ = String.raw`S="$OUT.status.json"; TXT="$ADIR/review.txt"
if [ ! -s "$S" ]; then echo "SEATC status=ABSENT class=error reason=no_status p1=0 runtime_model=null"; exit 0; fi
CLASS=$(jq -r '.class // "unreadable"' "$S" 2>/dev/null); [ -n "$CLASS" ] || CLASS=unreadable
RM=$(jq -r '.runtime_model // "null"' "$S" 2>/dev/null); [ -n "$RM" ] || RM=null
EX=$(jq -r '((.exit // "null")|tostring) + "/" + ((.exit_code // "null")|tostring)' "$S" 2>/dev/null)
TA=$(jq -r '.tainted // false' "$S" 2>/dev/null)
RMN=$(printf '%s' "$RM" | tr 'A-Z' 'a-z')
if [ "$TA" != false ]; then echo "SEATC status=INVALID class=$CLASS reason=tainted p1=0 runtime_model=$RM"; exit 0; fi
case "$CLASS" in
  auth|quota|timeout|throttle) echo "SEATC status=ABSENT class=$CLASS reason=$CLASS p1=0 runtime_model=$RM"; exit 0 ;;
  ok) : ;;
  *) echo "SEATC status=INVALID class=$CLASS reason=class_$CLASS p1=0 runtime_model=$RM"; exit 0 ;;
esac
jq -er 'if type=="object" then (if (.result|type)=="string" then .result elif (.text|type)=="string" then .text elif (.response|type)=="string" then .response elif .structured_output then (.structured_output|tostring) else empty end) else empty end' "$OUT" > "$TXT" 2>/dev/null || cp "$OUT" "$TXT" 2>/dev/null || : > "$TXT"
LAST=$(grep -v '^[[:space:]]*$' "$TXT" 2>/dev/null | tail -n 1)
P1N=$(grep -c -E '^[[:space:]>|*_-]*([0-9]+[.)][[:space:]]*)?\[P[01]\]' "$TXT" 2>/dev/null); [ -n "$P1N" ] || P1N=0
if [ "$EX" != "0/0" ]; then R=nonzero_exit
else case "$RMN" in claude-fable-5-1|claude-fable-5-2|fable|claude-opus-5-6|claude-opus-5-5|claude-opus-4-8) R="" ;; *) R=runtime_model_not_allowed ;; esac; fi
if [ -z "$R" ] && ! printf '%s\n' "$LAST" | grep -q -E '^[[:space:]]*(\*\*|__)?REVIEW_COMPLETE: findings=[0-9]+(\*\*|__)?[[:space:]]*$'; then R=no-completion-marker; fi
if [ -n "$R" ]; then echo "SEATC status=INVALID class=ok reason=$R p1=$P1N runtime_model=$RM"; else echo "SEATC status=PRESENT class=ok reason=complete p1=$P1N runtime_model=$RM"; fi`
// retro-2026-10-19 item 6: SHIP_METER — the skill's step-f meter (tracked diff + untracked files, the same exclusions,
// prod/test split). Base = this unit's ship base.
// Script owns Git calls, exclusions and prod/test arithmetic; the VM only relays its result.
const shellArg = x => "'" + String(x).replace(/'/g, "'\\''") + "'"
const METER = `${SK}/bin/gstack-autobuilder-ops meter ${shellArg(LANE)} ${shellArg(BASE)}`
// ruling R7: "linear" = no merge commit FROM THE BASE BRANCH after the ship base; the unit's own wave merges keep it linear
// (fail closed: when the default branch cannot be resolved the branch is not linear; the +20% band is an exception)
const LINEAR = `_DB=$(git -C ${LANE} symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null); for _c in origin/main origin/master; do [ -n "$_DB" ] || { git -C ${LANE} rev-parse -q --verify "$_c" >/dev/null 2>&1 && _DB=$_c; }; done; _LIN=true; [ -n "$_DB" ] || _LIN=false; _MS=$(git -C ${LANE} rev-list --merges ${BASE}..HEAD) || _LIN=false; for _m in $(printf '%s\n' "$_MS"); do for _p in $(git -C ${LANE} rev-list --parents -n 1 "$_m" | cut -d' ' -f3-); do [ -n "$_DB" ] && git -C ${LANE} merge-base --is-ancestor "$_p" "$_DB" 2>/dev/null && _LIN=false; done; done; echo "LINEAR=$_LIN"`
// /ship's OWN change inventory after the gated head G in lane L. Paths that differ from the gated tree and are either
// (a) different from the upstream side of /ship's base merge, (b) changed on BOTH sides since the merge base (a conflict,
// even when resolved by taking upstream's whole file), or (c) edited after the merge commit. Upstream-only paths merged
// cleanly are excluded. SNAP = the tree the reviewed-tree snapshot must equal. Every git error -> ERROR (fail closed).
const INV_SH = String.raw`set -o pipefail
cd "$L" || { echo "ERROR lane"; exit 1; }
T=$(mktemp -d) || { echo "ERROR mktemp"; exit 1; }
H=$(git rev-parse HEAD) || { echo "ERROR head"; exit 1; }
git diff --name-only "$G" HEAD | sort -u > "$T/g" || { echo "ERROR diff"; exit 1; }
M=$(git rev-list --merges --ancestry-path "$G..HEAD" | tail -n 1) || { echo "ERROR rev-list"; exit 1; }
if [ -z "$M" ]; then
  cp "$T/g" "$T/f"; SNAP=$(git rev-parse "$G^{tree}") || { echo "ERROR tree"; exit 1; }
else
  # S4: the merge must sit on the gated line (M^1 descends from G) and its second parent must be on the base branch;
  # a second parent NOT on the base branch is /ship's own change: every diff(MB, UP) path joins the review set
  DB=$(git symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null)
  for c in origin/main origin/master; do [ -n "$DB" ] || { git rev-parse -q --verify "$c" >/dev/null 2>&1 && DB=$c; }; done
  [ -n "$DB" ] || { echo "ERROR base branch unresolved"; exit 1; }
  UP=$(git rev-parse "$M^2") && MB=$(git merge-base "$G" "$UP") || { echo "ERROR merge parents"; exit 1; }
  git merge-base --is-ancestor "$G" "$M^1"; rc=$?
  [ "$rc" -eq 0 ] || { echo "ERROR merge first parent does not descend from the gated head (rc $rc)"; exit 1; }
  git merge-base --is-ancestor "$UP" "$DB"; rc=$?
  case "$rc" in 0) ONBASE=1 ;; 1) ONBASE=0 ;; *) echo "ERROR is-ancestor (rc $rc)"; exit 1 ;; esac
  { git diff --name-only "$UP" HEAD | sort -u > "$T/u"; } && { git diff --name-only "$MB" "$G" | sort -u > "$T/a"; } && { git diff --name-only "$MB" "$UP" | sort -u > "$T/b"; } && { git diff --name-only "$M" HEAD | sort -u > "$T/p"; } || { echo "ERROR diff"; exit 1; }
  comm -12 "$T/a" "$T/b" > "$T/both"; sort -u "$T/u" "$T/both" > "$T/c"; comm -12 "$T/g" "$T/c" > "$T/x"
  if [ "$ONBASE" = 1 ]; then sort -u "$T/x" "$T/p" > "$T/f"; else sort -u "$T/x" "$T/p" "$T/b" > "$T/f"; echo "NOTE second parent $UP is not on $DB: all of its changes are reviewed"; fi
  SNAP=$(git rev-parse "$M^{tree}") || { echo "ERROR tree"; exit 1; }
fi
echo "HEAD $H"; echo "SNAP $SNAP"; sed 's/^/FILE /' "$T/f"; rm -rf "$T"`
const DOCKER_DEFAULT = 'Build and start the project\'s compose stack from the lane (docker compose up -d --build --wait); apply migrations on a FRESH database and confirm a re-run reports 0 pending; seed if the project has a seed; confirm the app answers 2xx/3xx within 120 s; smoke every route, page and endpoint the briefs touch (pages through the gstack browse skill, ' + SK + '/browse/SKILL.md); 0 console errors, no 5xx in the logs.'

// ---------- envelope schemas (the run's ENV, INT, GATE, CONS, PR, RD, DC; extended) -------------------
const STR = { type: 'string' }
const STRS = { type: 'array', items: STR }
const CHECKS = { type: 'array', items: { type: 'object', properties: { name: STR, command: STR, exit_code: { type: 'number' }, source: { type: 'string', enum: ['coder', 'wrapper'] } }, required: ['name', 'command', 'exit_code'] } } // retro-2026-10-19 item 12; source: who ran it on a CLI lane
// bin/gstack-check-run's receipt.json, copied by the agent that ran it (receiptGap)
const RECEIPT = { type: 'object', properties: { cwd: STR, head_before: STR, head_after: STR, clean_before: { type: 'boolean' }, clean_after: { type: 'boolean' }, entries: { type: 'array', items: { type: 'object', properties: { id: STR, command: STR, exit_code: { type: 'integer' }, seconds: { type: 'number' }, log: STR, failing_files: STRS, failing_files_count: { type: 'integer' }, failing_files_complete: { type: 'boolean' }, failures: { type: 'array', items: { type: 'object', properties: { name: STR, error: STR }, required: ['name', 'error'] } } }, required: ['id', 'command', 'exit_code'] } } }, required: ['cwd', 'head_before', 'head_after', 'clean_before', 'clean_after', 'entries'] }
// Status words are enums (audit 2026-12-24): with a free string 14 of 18 finished probes said done / completed / ok and
// stopped a clean gate. The runtime rejects any other word and the agent answers again; the script never reads a synonym.
const DONE_WORDS = ['DONE', 'DONE_WITH_CONCERNS', 'NEEDS_CONTEXT', 'BLOCKED'] // the envelope contract (workflow-reference)
const isDone = env => /^DONE/i.test(String((env && env.status) || ''))
const ENV = { type: 'object', properties: { status: { type: 'string', enum: DONE_WORDS }, head: STR, receipt: RECEIPT, files_touched: STRS, change_summary: STR, test_result: STR, checks: CHECKS, requested_model: STR, actual_model: STR, failure_class: STR, reset_at: STR, follow_ups: STRS }, required: ['status', 'head', 'test_result'] }
const ENV_HI = Object.assign({}, ENV, { required: ENV.required.concat(['actual_model']) }) // T2/T3: the model that ran is mandatory (ranBelowTier)
const envFor = job => (['T2', 'T3'].includes(job.tier) ? ENV_HI : ENV)
// only a CLI-lane wrapper may hand the job to the next lane
const wrapperEnvFor = job => { const s = envFor(job); return { ...s, properties: { ...s.properties, status: { type: 'string', enum: DONE_WORDS.concat('LANE_UNAVAILABLE') } } } }
const SUITE_PROPS = { suite_control: STR }
const SUITE = { type: 'object', properties: { files: STRS, receipt: RECEIPT, ...SUITE_PROPS, notes: STR }, required: ['files', 'receipt'] }
const PROOF = { type: 'object', properties: { receipt: RECEIPT, evidence: { type: 'array', items: { type: 'object', properties: { file: STR, covers_changed: { type: 'boolean' }, evidence: STR }, required: ['file', 'evidence'] } }, notes: STR }, required: ['receipt'] }
const INT = { type: 'object', properties: { status: { type: 'string', enum: ['GREEN', 'RED'] }, head: STR, tests: STR, loc: { type: 'number' }, prod_loc: { type: 'number' }, test_loc: { type: 'number' }, linear: { type: 'boolean' }, files: STRS, receipt: RECEIPT, ...SUITE_PROPS, notes: STR }, required: ['status', 'head', 'prod_loc', 'test_loc', 'linear', 'files', 'receipt'] }
const GATE = { type: 'object', properties: { member: STR, status: { type: 'string', enum: ['PRESENT', 'ABSENT', 'INVALID'] }, verdict: { type: 'string', enum: ['PASS', 'FAIL', 'INVALID', 'ABSENT'] }, class: STR, p1: STRS, p1_count: { type: 'number' }, p2_count: { type: 'number' }, report: STR, requested_model: STR, runtime_model: STR, verdict_line: STR, summary_line: STR, reset_at: STR, substituted: STR, actual_model: STR, final_line: STR, mutants: { type: 'array', items: { type: 'object', properties: { name: STR, killed: { type: 'boolean' }, brief_named: { type: 'boolean' } }, required: ['name', 'killed'] } }, final_clean: STR, notes: STR }, required: ['member', 'status', 'verdict'] }
const GATE_OR_SKIP = { ...GATE, properties: { ...GATE.properties, verdict: { type: 'string', enum: GATE.properties.verdict.enum.concat('SKIPPED') } } } // a mutation probe that may be empty
// scope: full_suite = the whole suite (absent = targeted); concurrency: a multi-connection / race suite, repeated 5x as proof
const NAMED = { type: 'array', items: { type: 'object', properties: { name: STR, command: STR, scope: { type: 'string', enum: ['targeted', 'full_suite'] }, concurrency: { type: 'boolean' } }, required: ['name', 'command'] } }
const PROJECT = { type: 'object', properties: { checks: NAMED, full_suite_command: STR, test_file_command: STR }, required: ['checks', 'full_suite_command', 'test_file_command'] }
const FIX_ITEM = { type: 'object', properties: { owner: { type: 'string', enum: OWNERS }, item: STR, severity: { type: 'string', enum: ['P1', 'P2'] }, mutants: STRS, files: STRS, checks: NAMED }, required: ['owner', 'item', 'severity', 'checks'] }
const DEFER_ITEM = { type: 'object', properties: { finding: STR, files: STRS, owner: STR, target: STR, cost_if_wrong: STR }, required: ['finding'] }
// retro-2026-10-19 item 9: CONS carries members_present and the CLEAN|DEGRADED|FAIL|BLOCKED verdict enum
const CONS = { type: 'object', properties: { verdict: { type: 'string', enum: ['CLEAN', 'DEGRADED', 'FAIL', 'BLOCKED'] }, members_present: { type: 'object', properties: { seat_c: STR, seat_x: STR, docker: STR, mutation: STR }, required: ['seat_c', 'seat_x'] }, p1: STRS, fixes: { type: 'array', items: FIX_ITEM }, deferred_p2: { type: 'array', items: DEFER_ITEM }, invalidates: { type: 'array', items: { type: 'string', enum: ['seat_c', 'seat_x', 'docker', 'mutation'] } }, member_downgrades: { type: 'array', items: { type: 'object', properties: { member: { type: 'string', enum: ['docker', 'mutation'] }, reason: STR }, required: ['member', 'reason'] } }, new_p1: { type: 'boolean' }, re_raises: { type: 'number' }, rulings_written: { type: 'number' }, members: STR }, required: ['verdict', 'members_present', 'p1', 'fixes', 'deferred_p2', 'members'] }
const DC = { type: 'object', properties: { verdict: { type: 'string', enum: ['CLEAN', 'FAIL'] }, p1: STRS, doc_fixes: STRS, members: STR, checks: CHECKS }, required: ['verdict', 'p1', 'doc_fixes', 'members'] }
const DR = { type: 'object', properties: { verdict: { type: 'string', enum: ['PASS', 'FAIL'] }, reviewed_sha: STR, p1: STRS, p2: STRS, fixes: { type: 'array', items: FIX_ITEM }, mutants: { type: 'array', items: { type: 'object', properties: { name: STR, killed: { type: 'boolean' } }, required: ['name', 'killed'] } }, notes: STR }, required: ['verdict', 'p1'] }
const REFRESH = { type: 'object', properties: { status: { type: 'string', enum: ['READY', 'BLOCKED'] }, disjoint: { type: 'boolean' }, baseline: { type: 'string', enum: ['GREEN', 'RED', 'UNKNOWN'] }, edits: STRS, open_issues: STRS, tasks: { type: 'array', items: { type: 'object', properties: { id: STR, named_checks: NAMED, mutation_targets: STRS }, required: ['id', 'named_checks'] } }, project: PROJECT }, required: ['status', 'tasks', 'project'] }
const WB = { type: 'object', properties: { head: STR, worktrees: { type: 'array', items: { type: 'object', properties: { task: STR, path: STR, branch: STR, base_sha: STR }, required: ['task', 'path', 'branch', 'base_sha'] } } }, required: ['head', 'worktrees'] }
const MERGE = { type: 'object', properties: { status: { type: 'string', enum: ['GREEN', 'RED'] }, head: STR, conflicts: STRS, receipt: RECEIPT, notes: STR }, required: ['status', 'head', 'conflicts', 'receipt'] }
const GS = { type: 'object', properties: { guard_exit: { type: 'number' }, guard_lines: STRS, reviewed_sha: STR, files_since_base: STRS, files_since_prev: STRS, rulings: { type: 'number' } }, required: ['guard_exit', 'guard_lines', 'reviewed_sha', 'files_since_base', 'files_since_prev'] }
const FILES = { type: 'object', properties: { head: STR, files: STRS, snap_tree: STR }, required: ['head', 'files'] }
const METERS = { type: 'object', properties: { prod_loc: { type: 'number' }, test_loc: { type: 'number' }, line: STR }, required: ['prod_loc', 'test_loc'] }
const GUARD = { type: 'object', properties: { exit_code: { type: 'number' }, lines: STRS, head: STR, files_since: STRS, tree_delta: STRS, reviewed_tree: STR, body_blob: STR }, required: ['exit_code', 'lines', 'head', 'files_since', 'reviewed_tree', 'body_blob'] }
const BODY = { type: 'object', properties: { status: { type: 'string', enum: ['WRITTEN', 'BLOCKED'] }, title: STR, notes: STR }, required: ['status', 'title'] }
const SHIPPREP = { type: 'object', properties: { status: { type: 'string', enum: ['COMMITTED', 'BLOCKED'] }, head: STR, version: STR, reviewed_tree: STR, code_changed: { type: 'boolean' }, merge_conflict: { type: 'boolean' }, changed_files: STRS, decisions_auto_taken: STRS, failure_class: STR, notes: STR }, required: ['status'] }

// ---------- run state ---------------------------------------------------------------------------------
let flow = FLOW_REQ
let round = 0
let curPhase = 'Refresh'
const rounds = []
const incidents = []
const flowUpgrades = []
const downModels = new Set()
const refreshTasks = {}

function enter(title) { curPhase = title; phase(title) }
function upgrade(why, r) { // v1.8 decision D-E: LITE -> FULL is recorded, never silent
  if (flow !== 'LITE') return
  flow = 'FULL'
  flowUpgrades.push({ from: 'LITE', to: 'FULL', why, round: r })
  say(`${UNIT}: flow LITE -> FULL (${why})`)
}

// retro-2026-10-19 item 11: $RUN_DIR/state.json at every phase boundary. Returns true only when the write was confirmed;
// one retry. A failed write before publication stops the unit (ruling R4); elsewhere it is recorded and the next
// boundary rewrites the whole file.
let stateWriteFailures = 0
async function writeState(ph0, decisions0, extra0) {
  const ph = scrubText(ph0), decisions = scrubOut(arr(decisions0)), extra = scrubOut(extra0 || {})
  const request = { runDir: RUN, lane: LANE, unit: UNIT, flow, phase: ph, round, base: BASE, decisions, extra: { ...extra, measurement: checkpointMeasurement() } }
  const p = `Run exactly: ${SK}/bin/gstack-autobuilder-ops state ${shellArg(J(request))}. Relay stdout verbatim, as your whole reply: no sentence, no code fence. Do not edit state yourself. A nonzero exit or missing helper is FAILED, never ok.`
  for (const lbl of [`state: ${ph}`, `state: ${ph} (retry)`]) {
    const r = await ask(p, { label: lbl, phase: curPhase, model: 'haiku', effort: 'low' })
    // the helper's bare ok, or a reply that is nothing but that ok in a code fence; prose about an ok confirms nothing
    if (r && (/^\s*ok\b/i.test(String(r)) || /^\s*```\w*\n\s*ok\s*\n```\s*$/i.test(String(r)))) return true
  }
  stateWriteFailures++
  incidents.push({ step: `state: ${ph}`, class: 'error', note: 'state.json write not confirmed after one retry' })
  say(`state.json not updated at "${ph}"`)
  return false
}

// retro-2026-10-19 item 5: classify a failed in-session call before reacting.
// agent() returns null with no error text, so the class is inferred with a one-line probe on the same model:
// no answer -> 'quota' (model unavailable: switch model); answer -> 'error' (transient: retry once).
// CLI-lane calls (Seat X, Codex/L2 work) report the gstack-lane helper's own class (quota|throttle|auth|timeout|error).
async function classify(model, step, ph) {
  const ok = await ask('Reply with exactly: OK', { label: `probe ${model} (after ${step})`, phase: ph || curPhase, model, effort: 'low' })
  const cls = ok ? 'error' : 'quota'
  if (!ok) downModels.add(model)
  // the in-session failure itself carries no metadata: record the class as inferred, with the classes it may really be
  incidents.push({ step, model, class: cls, inferred: true, possible: ok ? 'error|timeout|throttle' : 'quota|auth', basis: ok ? 'model answered a probe: transient failure (retry once)' : 'model did not answer a probe: unavailable now (switch model; quota or auth)' })
  say(`${step}: ${model} failed, classified ${cls}`)
  return cls
}

// Run a prompt down a model chain: quota -> next model; error -> one retry, then next model.
async function callChain(step, chain, prompt, opts) {
  let lastClass = 'error'
  const live = chain.filter(m => !downModels.has(m))
  for (let i = 0; i < live.length; i++) {
    const m = live[i]
    const o = Object.assign({}, opts, { model: m, label: m === chain[0] ? opts.label : `${opts.label} [${m}]` })
    let r = await ask(prompt, o)
    if (r) return { r, model: m, class: i ? lastClass : '' }
    let cls = await classify(m, o.label, opts.phase)
    if (cls === 'error') {
      r = await ask(prompt, Object.assign({}, o, { label: `${o.label} (retry)` }))
      if (r) return { r, model: m, class: 'error' }
      cls = await classify(m, `${o.label} (retry)`, opts.phase)
    }
    lastClass = cls
  }
  if (!live.length) lastClass = 'quota'
  return { r: null, model: null, class: lastClass }
}

// URL-blind results (Astra p2): agent-relayed text (notes, CI log excerpts, gh error lines) can carry URLs, possibly
// with credentials; every string of the unit's result and of the decisions written to state.json is scrubbed of
// scheme://... and user@host:path forms before it leaves the script.
const SECRET_RES = [
  [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>'], // scheme://... to the next whitespace (a password may hold ) ] ' " >)
  [/[^\s:/@]+:\S*@(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\])\S*/g, '<url>'], // user:pass@host without a scheme (pass may hold @; any host form)
  [/\b[A-Za-z0-9_.-]+@(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\]):\S+/g, '<url>'], // scp form user@host:path (single-label hosts and IP literals too)
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/g, '<token>'], [/\bgithub_pat_[A-Za-z0-9_]{30,}/g, '<token>'], [/\bsk-[A-Za-z0-9_-]{20,}/g, '<token>'],
  [/\bAuthorization\s*:\s*(?:Bearer|token|Basic)\s+\S+/gi, 'Authorization: <redacted>'], [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer <redacted>'],
]
const SCRUBBED = /<(url|token|redacted)>/ // what it leaves behind
const scrubText = x => SECRET_RES.reduce((t, [re, to]) => t.replace(re, to), String(x))
// strings at ANY depth are scrubbed; cycles are detected (never a depth cut-off).
// OUTPUT points (finish / writeState / main; ids=true) exempt the VALIDATED identity fields BY FIELD, never by string:
// a value is kept verbatim only when its key is an identity key AND it fits the identity charset (no whitespace, no ':',
// no '@', so no URL / credential form can pass); the same text under any other key (notes, stopped, decision) is still
// scrubbed. A real branch like fix/sk-... must reach state.json prs[<unit>] and the result exactly (PATCH ownership).
// Intake (ask) never exempts anything.
const ID_KEYS = new Set(['unit', 'repo', 'arg', 'slug', 'host', 'owner', 'head_repo', 'branch', 'head_ref', 'recorded_branch', 'head', 'base', 'reviewed_tree', 'patch_from', 'pr_body_blob', 'gated_head', 'remote_head', 'sha', 'pr', 'recorded_pr'])
const ID_VAL_RE = /^[A-Za-z0-9._\/-]{1,255}$/
const ID_MAP_KEYS = new Set(['prs']) // objects keyed by a unit directory (safe(UNIT): [A-Za-z0-9._-]{1,60})
const ID_MAPKEY_RE = /^[A-Za-z0-9._-]{1,60}$/
// OUTPUT (ids=true): a repo-path list under a path key shows a credential-shaped path as <path:ID> (round 23: never the
// scrubbed config/<token>.ts form, which still names its structure)
const OUT_PATH_KEYS = new Set(['files', 'files_since_base', 'files_since_prev', 'files_since', 'tree_delta'].concat('failing_files'))
function scrubDeep(x, seen = new WeakSet(), ids = false, key = '') {
  if (ids && OUT_PATH_KEYS.has(key) && Array.isArray(x)) x = x.map(v => typeof v === 'string' && pathSecret(v) ? `<path:${pathId(v)}>` : typeof v === 'string' && SCRUBBED.test(v) ? '<path:credential-shaped>' : v)
  if (typeof x === 'string') return ids && ID_KEYS.has(key) && ID_VAL_RE.test(x) ? x : scrubText(x)
  if (x === null || typeof x !== 'object') return x
  if (seen.has(x)) return '[cycle]'
  seen.add(x)
  const map = ids && ID_MAP_KEYS.has(key)
  const out = Array.isArray(x) ? x.map(v => scrubDeep(v, seen, ids)) : Object.fromEntries(Object.entries(x).map(([k, v]) => [map && ID_MAPKEY_RE.test(k) ? k : scrubText(k), scrubDeep(v, seen, ids, map ? '' : k)]))
  seen.delete(x)
  return out
}
const scrubOut = x => scrubDeep(x, new WeakSet(), true)
// every agent result is scrubbed on intake, so no relayed tool text (stderr, CI logs, notes) can flow into a later
// prompt, a state.json write, a log line or the result; and every log line is scrubbed too. EXCEPTION: the strict-line
// steps (identity, PATCH setup) are NOT transformed on intake: their lines are parsed against exact
// allowlists, only the validated fields are kept (never the raw line), and identity values must reach the comparisons
// unchanged (a scrubber must never turn a real branch like fix/sk-... into something else).
const strictSchema = s => s === IDL || s === LINE
// Repo-path lists (security review r20): the fields below carry repository paths that drive decisions (the sensitive-
// path classifier, the delta-review scope, the tree-delta / late-change checks). They are NEVER scrubbed on intake (a
// scrubber would rewrite config/sk-<...>.ts or a user:pass@host-shaped path before the classifier sees it); like strict-
// schema data they are kept verbatim and validated against PATH_OK by the consumer, which BLOCKs on a failure
// (invalid_path:<field>, the value never echoed). Every other field of these envelopes is scrubbed as usual.
const PATH_FIELDS = new Map([[FILES, ['files']], [GS, ['files_since_base', 'files_since_prev']], [GUARD, ['files_since', 'tree_delta']], [INT, ['files']], [SUITE, ['files']]])
// Logical requests include Workflow replay: these are NOT billable-call or token counters.
// Only string lengths/counts persist. No prompts, reports, paths or provider credentials.
const measurement = { version: 1, logical_dispatches: 0, prompt_chars: 0, response_chars: 0, null_results: 0, thrown_calls: 0, by_model: {}, by_phase: {} }
function checkpointMeasurement() {
  const { by_model, by_phase, ...counts } = measurement
  return { ...counts, actual_tokens: null, duration_ms: null }
}
function measurementSnapshot() {
  return JSON.parse(J({ ...measurement, actual_tokens: null, duration_ms: null, cache_status: 'unknown',
    measurement_scope: 'workflow logical requests; UTF-16 chars; excludes loaded files, schemas, tools and nested CLI calls',
    snapshot: 'before this checkpoint relay; final result includes it' }))
}
const ask = async (prompt, opts) => {
  measurement.logical_dispatches++
  measurement.prompt_chars += String(prompt).length
  const key = String((opts && opts.model) || 'unspecified')
  const bucket = measurement.by_model[key] || (measurement.by_model[key] = { logical_dispatches: 0, prompt_chars: 0 })
  bucket.logical_dispatches++; bucket.prompt_chars += String(prompt).length
  // Fixed vocabulary prevents phase descriptions or unit names entering telemetry.
  const phaseKey = ((String((opts && opts.phase) || '').match(/^(Refresh|Build|Integrate|Gate|Fix|Ship|PATCH)\b/) || [])[1] || 'other').toLowerCase()
  const phaseBucket = measurement.by_phase[phaseKey] || (measurement.by_phase[phaseKey] = { logical_dispatches: 0, prompt_chars: 0 })
  phaseBucket.logical_dispatches++; phaseBucket.prompt_chars += String(prompt).length
  let r
  try { r = await agent(prompt, opts) } catch (e) { measurement.thrown_calls++; throw e }
  if (r == null) measurement.null_results++
  else { try { measurement.response_chars += (typeof r === 'string' ? r : J(r)).length } catch {} }
  if (opts && strictSchema(opts.schema)) return r
  const out = scrubDeep(r), pf = opts && PATH_FIELDS.get(opts.schema)
  if (pf && r && out && typeof r === 'object' && typeof out === 'object') for (const k of pf) if (Array.isArray(r[k])) out[k] = r[k].slice()
  return out
}
// The repo-path allowlist: a relative path of 1..1024 chars, '/'-separated segments of 1..255 chars from
// [A-Za-z0-9 . _ @ + = , : ~ % # - [ ] ( ) and space], no '.' or '..' segment (so no traversal, no ./ prefix), no empty
// segment (no leading '/', no '//', no trailing '/'), not starting with '-' (an option) or ':' (git pathspec magic).
// Next.js App Router names ([locale], (marketing), [...slug], [[...catchall]]) and spaces are allowed. Rejected: NUL,
// control characters (newline, tab), quotes (' " `), backslash, $ ; | & < > * ? ! { } ^ and every other character;
// non-ASCII names arrive C-quoted by git and are rejected too (documented limit). ':' and '@' are allowed so a
// user:pass@host-shaped NAME is representable (it is then sensitive); a scheme URL fails ('//' is an empty segment).
// Because ' is rejected, a valid path is always safe inside single quotes (shq), and every git command that takes one
// as a pathspec is told to use --literal-pathspecs: in git, [locale] is a glob matching ONE character (src/app/l/...).
const PATH_SEG_RE = /^[A-Za-z0-9._@+=,:~%#[\]() -]{1,255}$/
const PATH_OK = f => typeof f === 'string' && f.length >= 1 && f.length <= 1024 && !/^[-:]/.test(f) && f.split('/').every(x => PATH_SEG_RE.test(x) && x !== '.' && x !== '..')
// why a path failed PATH_OK, as a cause class (the value itself is never echoed; the offender is named by <path:ID>)
function pathWhy(f) {
  if (typeof f !== 'string') return 'type'
  if (!f.length || f.length > 1024) return 'length'
  if (/[\x00-\x1f\x7f]/.test(f)) return 'control'
  if (/[^\x00-\x7e]/.test(f) || /^".*\\[0-7]{3}/.test(f)) return 'non_ascii' // raw UTF-8, or git's C-quoted form
  if (/['"`\\]/.test(f)) return 'quote'
  if (/[$;|&<>*?!{}^]/.test(f)) return 'shell'
  if (/:\/\//.test(f)) return 'url'
  if (f.startsWith('/')) return 'absolute'
  if (/^[-:]/.test(f)) return 'option'
  if (f.split('/').some(x => x === '.' || x === '..')) return 'traversal'
  if (f.split('/').some(x => !x.length)) return 'empty_segment'
  if (f.split('/').some(x => x.length > 255)) return 'length'
  return 'charset'
}
// -> '' when every listed field is an array of valid paths, else the BLOCK text
// "invalid_path:<field> (<where>; <path:ID>: <cause>; a path outside the allowlist)" (the value is never echoed)
function badPaths(r, fields, where) {
  for (const k of fields) {
    if (r[k] === undefined) continue
    const f = Array.isArray(r[k]) ? r[k].find(x => !PATH_OK(x)) : r[k]
    if (f !== undefined) return `invalid_path:${k} (${where}; ${Array.isArray(r[k]) ? `<path:${pathId(String(f))}>: ${pathWhy(f)}` : 'not a list'}; a path outside the allowlist)`
  }
  return ''
}
// A path scrubText WOULD rewrite (token- or userinfo-shaped) is kept verbatim for every decision, classified SENSITIVE,
// and never written raw into free text, a prompt or the result: it is shown as <path:ID>, ID = the first 12 hex of its
// git blob id (git hash-object of the path text), so an agent can resolve it locally without the name being relayed.
const pathSecret = f => scrubText(f) !== String(f)
// UTF-8 bytes of a string (an invalid, non-ASCII path still gets the id git hash-object would give it)
function utf8(str) {
  const b = []
  for (const ch of String(str)) {
    const c = ch.codePointAt(0)
    if (c < 0x80) b.push(c)
    else if (c < 0x800) b.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else if (c < 0x10000) b.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
    else b.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  return b
}
const pathHash = f => { const body = utf8(f); return sha1Hex([...utf8(`blob ${body.length}`), 0, ...body]) } // git blob id
const pathId = f => pathHash(f).slice(0, 12)
// ids for the credential-shaped paths of ONE rendered list (round 23): 12 hex, lengthened (up to all 40) until distinct
// paths get distinct ids; `hash` is injectable so a forced duplicate prefix can be tested
function assignIds(paths, hash = pathHash) {
  const u = [...new Set(arr(paths).map(String))], full = new Map(u.map(f => [f, hash(f)]))
  let n = 12
  while (n < 40 && new Set(u.map(f => full.get(f).slice(0, n))).size < u.length) n++
  return { n, id: f => full.get(String(f)).slice(0, n) }
}
const showPath = f => pathSecret(f) ? `<path:${pathId(f)}>` : String(f)
// THE renderer for repo paths in ANY prompt, message, log line or result text (rounds 22-23): every interpolation of a
// PATH_FIELDS value or a list derived from one goes through renderPaths / showPaths / pathIdList / shellPaths / scopeText
// (a static bun test enforces it). Credential-shaped paths appear only as <path:ID>; when an agent must act on the
// files, `range` adds the resolve-by-id command, pinned to the lane (git -C '<lane>' for both git calls, so the ids
// never depend on the agent's cwd or on another repository's object format; the lane is SHA-1: SHA_RE is 40-hex). It
// prints nothing but "AMBIGUOUS <id>" when two changed paths share an id prefix (never two mappings for one id).
const pathResolver = (range, n = 12) => String.raw`git -C ${shq(LANE)} diff --name-only ${range} | while IFS= read -r p; do printf '%s %s\n' "$(printf '%s' "$p" | git -C ${shq(LANE)} hash-object --stdin | cut -c1-${n})" "$p"; done | awk '{ c[$1]++; l[NR] = $0 } END { for (k in c) if (c[k] > 1) { print "AMBIGUOUS " k; exit 1 } for (i = 1; i <= NR; i++) print l[i] }'`
function renderPaths(list, { range = '', json = true } = {}) {
  const ids = assignIds(arr(list).filter(pathSecret))
  const shown = arr(list).map(f => pathSecret(f) ? `<path:${ids.id(f)}>` : String(f)), held = arr(list).filter(pathSecret).length
  const body = json ? J(shown) : shown.join(', ')
  return held && range ? `${body} (a <path:ID> is a credential-shaped path withheld from this text: resolve ids locally with ${pathResolver(range, ids.n)}; refer to such a path only by its id in everything you write)` : body
}
const showPaths = fs => renderPaths(fs, { json: false })
// the ids alone (JSON), and the plain (non-credential-shaped) paths as single-quoted shell words
const pathIdList = list => { const ids = assignIds(list); return { n: ids.n, text: J(arr(list).map(ids.id)) } }
const shellPaths = list => arr(list).filter(f => !pathSecret(f)).map(shq).join(' ')
function sha1Hex(bytes) { // SHA-1 over a byte array (the Workflow VM has no crypto module)
  const b = bytes.slice()
  const bits = b.length * 8; b.push(0x80); while (b.length % 64 !== 56) b.push(0)
  for (let i = 7; i >= 0; i--) b.push(i >= 4 ? 0 : (bits >>> (i * 8)) & 255)
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0
  const w = new Array(80), rol = (x, n) => (x << n) | (x >>> (32 - n))
  for (let o = 0; o < b.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = (b[o + 4 * i] << 24) | (b[o + 4 * i + 1] << 16) | (b[o + 4 * i + 2] << 8) | b[o + 4 * i + 3]
    for (let i = 16; i < 80; i++) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1)
    let a = h0, bb = h1, c = h2, d = h3, e = h4
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (bb & c) | (~bb & d) : i < 40 ? bb ^ c ^ d : i < 60 ? (bb & c) | (bb & d) | (c & d) : bb ^ c ^ d
      const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6
      const t = (rol(a, 5) + f + e + k + w[i]) | 0; e = d; d = c; c = rol(bb, 30); bb = a; a = t
    }
    h0 = (h0 + a) | 0; h1 = (h1 + bb) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0
  }
  return [h0, h1, h2, h3, h4].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('')
}
const say = m => log(scrubText(m))
async function finish(res0) {
  // the COMPLETE assembled result (incidents, rounds, flow_upgrades, stopped, decision, notes, envelopes) is scrubbed;
  // only the validated identity fields are exempt (by field: scrubOut)
  const out = scrubOut(Object.assign({ unit: UNIT, flow_requested: FLOW_REQ, flow, gate_class: GATE_CLASS, round, rounds, flow_upgrades: flowUpgrades, incidents }, res0))
  if (!out.status) out.status = out.stopped ? (/^BLOCKED/.test(out.stopped) ? 'BLOCKED' : 'STOPPED') : 'DONE'
  const ph = out.status === 'READY_TO_PUBLISH' ? 'READY_TO_PUBLISH' : (out.stopped ? `${out.status}: ${out.stopped}` : out.status)
  if (!(await writeState(ph, out.decision ? [out.decision] : []))) out.state_write_failed = true
  if (stateWriteFailures) out.state_write_failures = stateWriteFailures
  out.measurement = measurementSnapshot()
  out.measurement.snapshot = 'final result includes the final checkpoint relay'
  return out
}

// ---------- checks: one spec per run, proven by one receipt ---------------------------------------------
// A check command never says where it runs. The two things that differ per place are tokens the script fills in, so the
// command that must run is known here to the last character and a receipt is compared by plain equality.
const DB_TOK = '@DB@', WT_TOK = '@WT@', FILE_TOK = '@FILE@', SUITE_ID = 'full suite'
const CHECK_RULE = `A check command is one bare command that runs from the root of any checkout: no cd, no lane, run or task-worktree path, one line, with only "&&" and "|" between commands: no ";", no "||", no background "&", not even inside quotes (split it into two checks, or name a script), and "!" only as its first word; no URL and nothing that looks like a credential (put it in a script); it runs under bash -e -o pipefail${opt(A.privtest, p => `; a DB-backed test runs as ${p} ${DB_TOK} ${WT_TOK} run <files>, with ${DB_TOK} and ${WT_TOK} left exactly like that (the script fills in the database and the checkout)`)}. concurrency = true for a multi-connection / race suite (the script repeats it 5x).`
const PROJECT_ASK = `checks = the project's own typecheck and lint commands (only those it has); full_suite_command = its default whole-suite command; test_file_command = the command that runs ONE test file, with ${FILE_TOK} as a word of its own where the file goes, and no quotes`
const pathRe = p => new RegExp(`(?<![A-Za-z0-9_.@/-])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_.-])`, 'g')
// -> { command } with the known checkouts replaced by the token, or { why } it could not run anywhere else
function placeFree(cmd) {
  let c = String(cmd || '').trim()
  for (const root of [LANE].concat(mutTrees, TASKS.map(t => `${RUN}/wt/${safe(`${U}-${t.id}`)}`))) c = c.replace(pathRe(root), WT_TOK)
  const rest = has(A.privtest) ? c.split(A.privtest).join('') : c
  const plain = fill(c, 'db', '/wt').split(FILE_TOK).join('f') // agent text and receipts are scrubbed on intake: such a command would run changed, or compare equal to another
  const why = !c ? 'it has no command'
    : scrubText(plain) !== plain || SCRUBBED.test(plain) ? 'it contains a URL or credential-shaped text: put it in a script'
    : /(^|[\s;&|(])cd\s/.test(c) ? 'it changes directory'
    : /[;\r\n]|\|\||\S\s+!\s/.test(c) || c.replace(/&&|[<>]&|&>/g, '').includes('&') ? 'only "&&" and "|" may stand between commands (no ";", line break, "||" or background "&"), and "!" only first: anything else can hide a failure'
      : [RUN, REPO].some(p => pathRe(p).test(rest)) ? 'it names a run or repository path'
        : rest !== c && !(c.includes(DB_TOK) && c.includes(WT_TOK)) ? `it calls the private runner without ${DB_TOK} and ${WT_TOK}` : ''
  return why ? { why } : { command: c }
}
// the checks of `list` in that form; every one that cannot be is named in `bad`
const cleanChecks = (list, who, bad) => arr(list).map(c => { const p = placeFree(c && c.command); if (p.why) bad.push(`${who} "${(c && c.name) || 'unnamed'}": ${p.why}`); return Object.assign({}, c, { command: p.command || '' }) })
const uniqCmd = xs => xs.filter((x, i) => xs.findIndex(y => y.command === x.command) === i).map(x => (xs.some(y => y.command === x.command && y.concurrency) ? Object.assign({}, x, { concurrency: true }) : x))
const fill = (cmd, db, wt) => cmd.split(DB_TOK).join(db).split(WT_TOK).join(wt)
// checks -> spec entries for one place. The number keeps ids unique whatever the names are.
const toSpec = (checks, db, wt, times = 5, pre = '') => uniqCmd(checks).flatMap((c, i) => Array.from({ length: c.concurrency ? times : 1 }, (_, n) => ({ id: `${pre}${i + 1} ${c.name}${n ? ` (repeat ${n + 1})` : ''}`, command: fill(c.command, db, wt) })))

const mutTrees = [] // the mutation worktrees of this gate: a check command may name one
const namedChecks = id => arr(refreshTasks[id] && refreshTasks[id].named_checks)
// plain text, no shell reading: any quote, escape or comment sign in the command is refused
const fileWord = c => { const w = c.split(/\s+/).filter(x => x.includes(FILE_TOK)); return w.length > 0 && w.every(x => x === FILE_TOK) && !/['"`\\#]/.test(c) }
let project = { checks: [], full_suite_command: '', test_file_command: '' }
// Both return '' or every check that cannot be used, by name: a unit stops here, before anything is built on it.
function takeProject(p, suite) {
  const bad = [], one = (k, tok) => { const c = placeFree(p && p[k]), why = c.why || (tok && !fileWord(c.command) ? `it needs ${tok} as a word of its own, without quotes` : ''); if (why && suite && !has(A.privtest)) bad.push(`${k}: ${why}`); return why ? '' : c.command }
  project = { checks: cleanChecks(p && p.checks, 'project check', bad), full_suite_command: one('full_suite_command'), test_file_command: one('test_file_command', FILE_TOK) }
  return bad.join('; ')
}
// Full-suite checks leave the task here and are owed by Integrate instead (suite_checks).
function takeRefresh(tasks) {
  const bad = []
  for (const t of arr(tasks)) {
    const all = cleanChecks(t.named_checks, `${t.id} check`, bad)
    refreshTasks[t.id] = Object.assign({}, t, { named_checks: all.filter(c => !isFullSuite(c)), suite_checks: all.filter(isFullSuite) })
  }
  return bad.join('; ')
}
// Without a refresh (prebuilt, PATCH) nobody has named the project's own commands yet.
async function loadProject(ph, suite) {
  const label = `project checks ${UNIT}`
  const r = await ask(`Name the check commands of the project in ${LANE} (read-only: read its scripts, config and contributor docs; run nothing). ${PROJECT_ASK}. ${CHECK_RULE} Return the envelope.`, { label, phase: ph, model: 'sonnet', effort: 'low', schema: PROJECT })
  return r ? takeProject(r, suite) : `the project's commands could not be read (${await classify('sonnet', label, ph)})`
}

// The whole suite is an ordinary entry. With a private runner it is that runner's default suite, sharded.
const suiteEntry = () => ({ id: SUITE_ID, command: has(A.privtest) ? `${SK}/bin/gstack-suite-shards run --runner ${A.privtest} --db-prefix ${DB}_full --worktree ${LANE} --shards ${SHARDS} --out "$GSTACK_CHECK_OUT/suite"` : fill(project.full_suite_command, `${DB}_full`, LANE) })
const fileEntry = (id, f, db, wt) => ({ id: `${id}: ${f}`, command: fill(has(A.privtest) ? `${A.privtest} ${DB_TOK} ${WT_TOK} run ${FILE_TOK}` : project.test_file_command, db, wt).split(FILE_TOK).join(shq(f)) })
// The briefs' own whole-suite checks. Only exactly the default suite is what that entry runs; any option (coverage, a
// workspace, another config or script) makes it an entry of its own.
const suiteDemands = () => IDS.flatMap(id => arr(refreshTasks[id] && refreshTasks[id].suite_checks).map(c => Object.assign({}, c, { name: `${id}: ${c.name}` })))
function suiteSpec() {
  const same = [project.full_suite_command].concat(has(A.privtest) ? ['vitest run', 'npx vitest run', 'bunx vitest run'].concat(['run', 1, 2, 3, 4, 5, 6].map(n => `${A.privtest} ${DB_TOK} ${WT_TOK} ${n === 'run' ? n : `shards ${n}`}`)) : [])
  return toSpec(suiteDemands().filter(c => !same.includes(c.command)), `${DB}_own`, LANE, 1, 'suite ').concat(suiteEntry())
}
const SUITE_NOTE = `The entry "${SUITE_ID}" is the unit's one full-suite run. When it failed, suite_control = one test file that passed in this run, that git -C ${LANE} diff --name-only ${BASE}...HEAD does not list and that needs the same setup as the failed ones (a database test when they are): it shows whether the base can run tests at all. None = leave it out. Never re-run a failed file: the script orders that itself.`

// The agent that committed runs the helper on the final clean HEAD and returns the receipt. `more` = text after the spec.
const proofText = (spec, cwd, tag, more = '') => `PROOF RUN: the last thing you do in ${cwd}, on the committed HEAD with a clean tree (git -C ${cwd} status --porcelain prints nothing). D=${RUN}/attempts/${safe(`${U}-proof-${tag}`)}/$(date -u +%Y%m%dT%H%M%SZ)-$$; mkdir -p "$D"; write the JSON of the SPEC line below, byte for byte, to "$D/spec.json" with a quoted heredoc; start once in the background: ${SK}/bin/gstack-check-run --spec "$D/spec.json" --cwd ${cwd} --out "$D/run" > "$D/log" 2>&1. It runs each command once, as given. Poll for "$D/run/receipt.json" in Bash calls under 10 minutes each (use the literal path); never start a second run while it is alive and never end your turn before it finishes. receipt = the content of that file, copied field by field, failures included. Never change, wrap, add or leave out an entry yourself. Any edit or commit afterwards makes the receipt worthless: then do a whole new PROOF RUN in a new D.
SPEC ${J(spec)}
${more}`
const entryIn = (r, id) => arr(r && r.entries).find(e => e.id === id) || {}, exitOf = (r, id) => entryIn(r, id).exit_code
// '' when the receipt is about exactly this spec, in this worktree, on this unchanged clean head. The spec is scrubbed the
// way ask() scrubs every envelope; a command the scrub would change is refused, or two different ones could look equal.
function unbound(r, spec, cwd, head) {
  if (!r || !arr(r.entries).length) return 'no receipt of the checks'
  if (r.cwd !== cwd) return 'the receipt is about another worktree'
  if (!SHA_RE.test(String(head || '')) || r.head_before !== head || r.head_after !== head) return `the receipt is not about the head ${head || '(none reported)'}`
  if (r.clean_before !== true || r.clean_after !== true) return 'the tree was not clean during the checks'
  if (spec.some(e => scrubText(e.command) !== e.command)) return 'a command holds a URL or credential-shaped text (often a path), so no receipt can show that exactly this one ran'
  if (r.entries.length !== spec.length || spec.some((e, i) => r.entries[i].id !== scrubText(e.id) || r.entries[i].command !== e.command)) return 'the receipt does not list exactly the commands that were asked for'
  return r.entries.some(e => !Number.isInteger(e.exit_code)) ? 'the receipt lacks an exit code' : ''
}
// ... and every entry passed. `but` = the suite entry, whose failures suiteGap() judges file by file.
function receiptGap(r, spec, cwd, head, but = '') {
  const failed = arr(r && r.entries).filter(e => e.exit_code !== 0 && e.id !== but).map(e => e.id)
  return !spec.length ? 'there is no check to prove it' : unbound(r, spec, cwd, head) || (failed.length ? `failed check(s): ${failed.join(', ')}` : '')
}
// the head the last accepted lane receipt is about: a gate or a packet on any other head has no proof
let provenHead = ''
const movedOn = head => (head === provenHead ? '' : `the lane is at ${head}, not at ${provenHead || 'any head'} the checks passed on`)

// '' when the red files of the suite are explained, else why not. The script names the files, builds the runs that could
// explain them and reads the receipts; an agent only judges what a flaky test covers.
const MAX_RED = 20
// The same failure as at the base, read from both logs by gstack-check-run: every {name, error} pair occurs here at most as
// often as there. One that is gone here is fine. A failure that prints another value on every run is never the same, so its
// file stays RED even if it is old: that is accepted, because nothing can tell such a value from a new fault.
function sameFailure(f, here, there) {
  const pairs = e => (e && e.failing_files_complete === true && e.failing_files_count === 1 && arr(e.failing_files).join() === f && arr(e.failures).length && e.failures.every(x => x && has(x.error)) ? e.failures.map(x => J([x.name, x.error])) : null)
  const [x, y] = [pairs(here), pairs(there)], times = (xs, k) => xs.filter(v => v === k).length
  return !!x && !!y && x.every(k => times(x, k) <= times(y, k))
}
async function suiteGap(r, changed, head, ph) {
  const suite = entryIn(r.receipt, SUITE_ID), code = suite.exit_code, failing = arr(suite.failing_files), distinct = uniq(failing).length
  if (code === 0) return failing.length ? 'the full suite exited 0 but failing files are named' : ''
  if (!failing.length) return `the full suite exited ${code} and no failing file is named`
  if (suite.failing_files_complete !== true) return 'the log of the full suite does not name every failure (failing_files_complete)'
  if (failing.length !== suite.failing_files_count || distinct !== failing.length) return `the receipt's failing_files are not the whole list the program counted: ${distinct} file(s) named, ${suite.failing_files_count ?? 'none'} counted`
  const held = failing.filter(f => SCRUBBED.test(f)) // a credential-shaped name; the receipt arrives scrubbed
  const bad = badPaths({ failing_files: failing.filter(f => !held.includes(f)) }, ['failing_files'], 'full-suite run')
  if (bad) return bad
  const own = failing.filter(f => arr(changed).includes(f))
  if (own.length) return `failed test file(s) this unit changed: ${showPaths(own)}`
  if (failing.length > MAX_RED || held.length) return `full-suite failures that are not explained one by one (over ${MAX_RED}, or a credential-shaped name): ${showPaths(failing.slice(0, 5).map(f => (held.includes(f) ? '<path:credential-shaped>' : f)))}`
  const run = async (tag, spec, cwd, at, before, more) => {
    const label = `proof ${tag} ${UNIT}`
    const p = await ask(`Check-only run for ${UNIT}: the full suite failed in some files and these runs show why. Edit nothing, commit nothing, fix nothing; a failure is a result. ${before}${proofText(spec, cwd, tag, more)} Return the envelope.`, { label, phase: ph, model: 'sonnet', effort: 'high', schema: PROOF })
    return { p, why: p ? unbound(p.receipt, spec, cwd, at) : await classify('sonnet', label, ph) }
  }
  // the control: a test file that passes here and must pass at the base too, or a failure there proves nothing
  const ctl = String(r.suite_control || ''), named = PATH_OK(ctl) && !failing.includes(ctl) // a credential-shaped name was scrubbed on intake: no valid path any more
  const a = await run('alone', failing.map(f => fileEntry('alone', f, `${DB}_rerun`, LANE)).concat(named ? fileEntry('control', ctl, `${DB}_rerun`, LANE) : []), LANE, head, '', `For each "alone:" file of the SPEC that passed return one entry in evidence: {file, covers_changed, evidence}. covers_changed = does that test reach any file of git -C ${LANE} diff --name-only ${BASE}...HEAD: follow its imports, direct and transitive (dynamic imports and mocks too), and count routes, SQL, schema and config it exercises without importing them; with vitest, a file listed by vitest list --filesOnly --changed ${BASE} (where supported) does. evidence = what you followed or ran and what it showed. Leave covers_changed out when you cannot tell: unknown is RED.`)
  if (a.why) return `the failed files could not be run alone: ${a.why}`
  const alone = f => exitOf(a.p.receipt, `alone: ${f}`) === 0
  const unrelated = f => { const ev = arr(a.p.evidence).filter(e => e && e.file === f); return ev.length > 0 && ev.every(e => e.covers_changed === false && String(e.evidence || '').trim() !== '') }
  const related = failing.filter(f => alone(f) && !unrelated(f))
  if (related.length) return `flaky test file(s) not shown to be unrelated to this unit: ${showPaths(related)}`
  const red = failing.filter(f => !alone(f))
  if (!red.length) return ''
  if (exitOf(a.p.receipt, `control: ${ctl}`) !== 0) return `no usable control (suite_control: an unchanged test file that passes in the lane), so nothing can show these failures are older than this unit: ${showPaths(red)}`
  // (that worktree is at BASE, so ls-files answers for the base; <sha>:<path> would look like user:pass@host with an @segment)
  // still red alone: pre-existing only when the file exists at the base and fails there too, where the control passes
  const task = safe(`${U}-suite-base`), wt = `${RUN}/wt/${task}`
  const b = await run('base', [{ id: `control in base: ${ctl}`, command: `git --literal-pathspecs ls-files --error-unmatch -- ${shq(ctl)}` }, { id: `control unchanged: ${ctl}`, command: `git --literal-pathspecs diff --quiet ${BASE} ${head} -- ${shq(ctl)}` }, fileEntry('control', ctl, `${DB}_base`, wt)].concat(red.flatMap(f => [{ id: `in base: ${f}`, command: `git --literal-pathspecs ls-files --error-unmatch -- ${shq(f)}` }, fileEntry('at base', f, `${DB}_base`, wt)])), wt, BASE, `First ${GL} worktree add --run-dir ${RUN} --task ${task} --base ${BASE} --detach --repo ${REPO}, and install the project's dependencies there (a test that cannot start proves nothing). `, `Afterwards ${GL} worktree rm --run-dir ${RUN} --task ${task} --force.`)
  if (b.why) return `the failed files could not be run at the base: ${b.why}`
  if (['control in base', 'control unchanged', 'control'].some(k => exitOf(b.p.receipt, `${k}: ${ctl}`) !== 0)) return `the control ${showPaths([ctl])} is not an unchanged test file that passes at the base, so the failures there prove nothing: ${showPaths(red)}`
  const open = red.filter(f => { const c = exitOf(b.p.receipt, `at base: ${f}`); return exitOf(b.p.receipt, `in base: ${f}`) !== 0 || c === 0 || c > 125 }) // 126, 127 and signals = it never ran
  if (open.length) return `full-suite failure(s) of this unit: ${showPaths(open)}`
  const fresh = red.filter(f => !sameFailure(f, entryIn(a.p.receipt, `alone: ${f}`), entryIn(b.p.receipt, `at base: ${f}`)))
  return fresh.length ? `file(s) that fail at the base too, but not shown to fail in the same way there: ${showPaths(fresh)}` : ''
}

// ---------- build helpers -----------------------------------------------------------------------------
// v1.8 decision D-C + retro-2026-10-19 item 12: a failed or missing check escalates once. A build result counts as reported
// (by the lane's coder too), because Integrate proves every check again. A job with a spec (fix, escalation) needs its receipt.
function checkGap(job, env, cwd) {
  if (!env) return 'no envelope'
  const cs = arr(env.checks), failed = cs.filter(c => Number(c.exit_code) !== 0).map(c => c.name)
  const missing = arr(job.named).filter(n => !cs.some(c => c.name === n.name)).map(n => n.name)
  const gap = job.spec ? receiptGap(env.receipt, job.spec, cwd, env.head)
    : !cs.length ? 'checks[] missing' : failed.length ? `failed check(s): ${failed.join(', ')}` : missing.length ? `missing named check(s): ${missing.join(', ')}` : ''
  return gap || (isDone(env) ? '' : `status ${env.status}`)
}

function claudePrompt(job, where, from, m, why, ph) {
  const loc = where.kind === 'lane' ? `the lane ${LANE} on branch ${BR}` : `task worktree ${where.cwd} (gstack-lane task ${where.task}, base_sha ${where.base})`
  // ruling R9: every commit goes through gstack-lane's secret/filter guard (never a raw git commit)
  const commit = where.kind === 'lane' ? `${GL} commit --cwd ${LANE} --base ${BASE} -m "<summary>"` : `${GL} commit --run-dir ${RUN} --task ${where.task} --base ${where.base} -m "<summary>"`
  return `${job.text} Work in ${loc}${from ? ` (HEAD ${from})` : ''} at ${m.effort} effort.${why ? ` ${why}.` : ''} Other tasks of this wave run in separate worktrees; do not touch their files.${PRIV(`${DB}_${slug(job.id)}`, where.cwd)} ${runRule(job)}${job.spec ? '' : ' Run every named check and record each as {name, command, exit_code} in checks[]; a named check you did not run counts as missing and escalates the task.'} Commit via ${commit} (it stages everything; the message ends with the trailer line "${TRAILER}"; a secret_path= / filter_path= refusal is reported verbatim as status BLOCKED, never worked around). ${EDIT_NOTE} Write ${job.report}.${job.spec ? ` ${proofText(job.spec, where.cwd, `${job.tag || 'esc'}-${job.id}`, 'A failed entry: fix it, commit, new PROOF RUN.')}` : ''} Return the envelope${['T2', 'T3'].includes(job.tier) ? ' (actual_model = the literal model id you are running as, from your own system context, never the name you were asked for)' : ''}.`
}

// CLI-lane implementation (L3 Codex or L2 second Claude account) through gstack-lane, inside a Sonnet wrapper.
async function laneImpl(o) {
  const { lane, model, job, where, why, tag, ph } = o
  // First build only: the wrapper does not repeat what the coder ran, because Integrate re-runs every named check. A job
  // with a spec (fix, escalation, PATCH) is proven by the wrapper's own PROOF RUN after the commit.
  const split = !job.spec
  const coderChecks = split ? ' End with a CHECKS block about your final code, one line for typecheck, for lint and for each named check of the JOB: CHECK <name> | <exact command> | exit <code> for one you ran, NOT_RUN <name> | <reason> for one you could not. Report what happened, failures included.' : ''
  const verify = split
    ? `Verify what the coder could not. Read the CHECKS block at the end of the output of the LAST run. Take over an entry (source "coder") only when it is a CHECK line with exit 0 whose command is exactly the JOB's command, and the check needs no database or Docker. Run every other one yourself in cwd (source "wrapper"): not reported, NOT_RUN, non-zero, a different command, database-backed, or no readable CHECKS block; typecheck and lint follow the same rule.`
    : `Read the changes in cwd, commit them (step 6), then do the PROOF RUN yourself, whatever the coder reports. ${proofText(job.spec, where.cwd, `${tag}-${job.id}`)}`
  const effort = lane === 'l3' ? l3Effort(o.effort) : (o.effort || 'high')
  const atask = safe(`${U}-${job.id}-${tag}`)
  const laneName = lane === 'l3' ? 'Codex (L3)' : 'second-account Claude (L2)'
  const ws = where.kind === 'lane'
    ? `cwd=${LANE}. Record START=$(git -C ${LANE} rev-parse HEAD); git -C ${LANE} status --porcelain must be empty (else return BLOCKED).`
    : `cwd=${where.cwd}, the gstack-lane task worktree ${where.task} (base_sha ${where.base}); reuse it as is.`
  const commit = where.kind === 'lane' ? `${GL} commit --cwd ${LANE} --base $START` : `${GL} commit --run-dir ${RUN} --task ${where.task} --base ${where.base}`
  const allow = lane === 'l2' ? ' --allow-cmd "<each vetted check prefix the job needs, e.g. bun test>"' : ''
  const prompt = `You are the Sonnet wrapper for ONE ${laneName} development run launched through gstack-lane (${GL}). You launch it, verify it, commit it and report. You never edit repository files yourself and never dispatch subagents.${why ? ` Context: ${why}.` : ''}
JOB (${job.id}, tier ${job.tier}): ${job.text}
1. Workspace: ${ws} Install dependencies there if the project needs them and they are missing.
2. Attempt dir (fresh, never reused): AID=$(date -u +%Y%m%dT%H%M%SZ)-$$; ADIR=${RUN}/attempts/${atask}/$AID; mkdir -p "$ADIR". Write "$ADIR/prompt.txt" = the JOB text above, then: "Docker and private test databases may be unreachable from your sandbox: write DB-backed tests, run only DB-free tests, typecheck and lint yourself. ${runRule(job)} Do NOT run git commit or any git write (the wrapper commits). End with a short summary: files changed, tests you ran with results, tests you could not run, the commit message to use, concerns.${coderChecks}${job.spec ? ` The checks that will decide: ${J(job.spec)}` : ''}"
3. Run (Bash timeout 600000 per call) the helper command ${GL} run --run-dir ${RUN} --lane ${lane} --mode impl --tier ${job.tier} --model ${model} --effort ${effort} --cwd <cwd> --prompt-file "$ADIR/prompt.txt" --out "$ADIR/impl.json" --timeout 3600${allow}. ${POLL('<that command>', '$ADIR/impl.json', 3900)} Then ${GL} summary --out "$ADIR/impl.json"; a missing status file is BLOCKED with failure_class error. Read class, exit and runtime_model from "$ADIR/impl.json.status.json". Accept only class ok, exit 0 and a non-null runtime_model. class quota or auth (including skipped cooling/absent): stop and return status LANE_UNAVAILABLE with failure_class = that class and reset_at = next_probe_at of ${lane} in ${RUN}/lanes.json. class timeout, throttle or error: ONE more run in a fresh attempt dir, then BLOCKED with failure_class.
4. ${verify}${PRIV(`${DB}_${slug(job.id)}`, '<cwd>')} ${runRule(job)}
5. At most 2 fix passes: a new run (fresh attempt dir) whose prompt is the JOB plus the failure summary (failing names + key lines, under 60 lines)${split ? '' : '; then commit and do a new PROOF RUN'}.
6. Commit: ${commit} -m "<the proposed message, ending with the line ${TRAILER}>". The helper refuses credential-shaped paths: report a refusal verbatim, never work around it.
7. Write ${job.report}. Return the envelope: ${split ? 'checks[] = {name, command, exit_code, source} for every check of step 4, the ones taken over from the coder included (never one without a result)' : 'receipt, and head = the commit it is about'}; requested_model=${model}; actual_model = the runtime_model of the run whose changes you committed (runs that report different models: the one that is not ${model}); failure_class when not DONE.`
  const label = `${tag} ${job.id} (${lane} ${model})`
  let env = await ask(prompt, { label, phase: ph, model: 'sonnet', effort: 'high', schema: wrapperEnvFor(job) })
  if (!env) {
    const cls = await classify('sonnet', label, ph)
    env = await ask(prompt, { label: `${label} (retry)`, phase: ph, model: 'sonnet', effort: 'high', schema: wrapperEnvFor(job) })
    if (!env) return { status: 'BLOCKED', head: '', test_result: 'wrapper died', failure_class: cls }
  }
  if (env.status === 'LANE_UNAVAILABLE') incidents.push({ step: label, model, class: env.failure_class || 'quota', lane, reset_at: env.reset_at || '' })
  return env
}

// v1.8 decision D-C escalation column: L3 gpt-6.1-sol medium -> L2 Sonnet -> L1 Sonnet (once)
async function escalate(job, where, prior, gap, ph) {
  const why = `escalated ONCE (v1.8 D-C) after a Haiku attempt (head ${(prior && prior.head) || 'unknown'}): ${gap}. Finish the job so every named check passes`
  incidents.push({ step: `${ph} ${job.id}`, class: 'check', note: why })
  say(`${job.id}: Haiku ${gap} -> escalating once`)
  // nobody escalates a second time, so this attempt proves itself (a fix job brings its spec along)
  if (!job.spec) job = Object.assign({}, job, { spec: toSpec(project.checks.concat(namedChecks(job.id)), `${DB}_${slug(job.id)}`, where.cwd, 1) })
  let env = null
  for (const [lane, model, effort] of [['l3', 'gpt-6.1-sol', 'medium'], ['l2', 'claude-sonnet-5-5', 'high']]) {
    env = await laneImpl({ lane, model, effort, job, where, why, tag: `esc-${ph}`, ph })
    if (env && env.status !== 'LANE_UNAVAILABLE') break
    env = null
  }
  if (!env) env = await ask(claudePrompt(job, where, '', { model: 'sonnet', effort: 'high' }, why, ph), { label: `esc-${ph} ${job.id} (L1 sonnet)`, phase: ph, model: 'sonnet', effort: 'high', schema: ENV })
  const open = isDone(env) ? checkGap(job, env, where.cwd) : ''
  return open ? Object.assign({}, env, { status: 'BLOCKED', failure_class: 'check', test_result: open }) : env
}

// In-session (L1) implementation; L1 quota spills to L2 with the same model family (never Fable via claude -p).
async function claudeImpl(job, where, from, m, why, ph) {
  const label = `${ph === 'Build' ? 'build' : `fix-${job.tag || ph}`} ${job.id} (${m.model}${why ? ', ' + why : ''})`
  const prompt = claudePrompt(job, where, from, m, why, ph)
  let env = await ask(prompt, { label, phase: ph, model: m.model, effort: m.effort, schema: ENV })
  let ran = m.model
  if (!env) {
    const cls = await classify(m.model, label, ph)
    if (cls === 'quota') {
      ran = L2_MODEL[m.model] || 'claude-opus-5-6'
      env = await laneImpl({ lane: 'l2', model: ran, effort: m.effort, job, where, why: `L1 ${m.model} unavailable (${cls})`, tag: `spill-${ph}`, ph })
    } else env = await ask(prompt, { label: `${label} (retry)`, phase: ph, model: m.model, effort: m.effort, schema: ENV })
  }
  if (/haiku/.test(ran)) { // v1.8 decision D-C: Haiku dev dispatches must prove their checks
    const gap = checkGap(job, env, where.cwd)
    if (gap) env = await escalate(job, where, env, gap, ph)
  }
  return env
}

// One in-session (L1) attempt for a T2/T3 chain step (L1 Opus is the LAST spillover, rule 2). A limit -> LANE_UNAVAILABLE
// so the chain moves on; a transient failure gets one retry.
async function claudeL1(job, where, from, s, why, ph) {
  const label = `${ph === 'Build' ? 'build' : `fix-${job.tag || ph}`} ${job.id} (L1 ${s.model}${why ? ', ' + why : ''})`
  const m = { model: s.model, effort: s.effort }
  const prompt = claudePrompt(job, where, from, m, why, ph)
  let env = await ask(prompt, { label, phase: ph, model: m.model, effort: m.effort, schema: envFor(job) })
  if (env) return env
  const cls = await classify(m.model, label, ph)
  if (cls === 'quota') return { status: 'LANE_UNAVAILABLE', head: '', test_result: 'L1 unavailable', failure_class: cls }
  env = await ask(prompt, { label: `${label} (retry)`, phase: ph, model: m.model, effort: m.effort, schema: envFor(job) })
  return env || { status: 'BLOCKED', head: '', test_result: 'L1 attempt died twice', failure_class: 'error' }
}

// Walk a routing-table chain (implChain): the first lane that is not LANE_UNAVAILABLE owns the job. A T2/T3 result from a
// model below its tier is BLOCKED, not handed to the next lane: its commit is already on the branch that lane would build on.
async function runChain(job, where, from, steps, ph) {
  const tag = ph === 'Build' ? 'build' : `fix-${job.tag || ph}`
  let why = ''
  let last = null
  for (const s of steps) {
    let env
    if (s.lane === 'l1' && s.low) return claudeImpl(job, where, from, s.m, why, ph) // Haiku chain: L2 spill + D-C escalation inside
    if (s.lane === 'l1') env = await claudeL1(job, where, from, s, why, ph)
    else env = await laneImpl({ lane: s.lane, model: s.model, effort: s.effort, job, where, why, tag, ph })
    if (env && env.status !== 'LANE_UNAVAILABLE') {
      const below = isDone(env) ? ranBelowTier(job.tier, s, env.actual_model) : ''
      if (!below) return env
      incidents.push({ step: `${tag} ${job.id}`, model: s.model, class: 'model_below_tier', note: below })
      say(`${job.id}: ${below}`)
      return Object.assign({}, env, { status: 'BLOCKED', failure_class: 'model_below_tier', test_result: `${below}; its commits stay on the branch, unaccepted` })
    }
    last = env
    why = `${s.lane.toUpperCase()} ${s.model} unavailable (${(env && env.failure_class) || 'quota'})`
  }
  return last || { status: 'BLOCKED', head: '', test_result: 'no lane available', failure_class: 'quota' }
}

// ---------- gate members ------------------------------------------------------------------------------
function seatCCore(round, seatScope, gs, prev) {
  const range = seatScope === 'delta' ? `${prev}..${gs.reviewed_sha}` : `${BASE}...${gs.reviewed_sha}`
  return `Seat C (Claude) of the ${UNIT} gate, round ${round}${seatScope === 'delta' ? ' (scoped to the fix delta; the earlier range was already reviewed and its rulings are in the register)' : ''}. Ship-unit ${UNIT} = ${IDS.join(', ') || 'see the briefs'}.${opt(A.gateFocus, f => ' ' + f)} Briefs (the acceptance criteria): ${BRIEFS || B}. Code: ${LANE} (branch ${BR}); RANGE=${range} — diff exactly this range, never a moving ref. Read-only: never edit, commit, stash or check out anything.
Already adjudicated in this unit (do not re-file without new facts): read ${RULINGS} first; a claim in it is closed unless you state a NEW fact.
ONE pass, two methodologies, findings only: read ${SK}/autobuilder-loop/sections/seat-c-review.md and the checklist it requires; apply all engineering dimensions and both checklist passes; both against the RANGE diff and the briefs. If the rubric or checklist is missing or unreadable, return REVIEW_INCOMPLETE, never clean. ${SEATC_SKIP} Anything either skill would ask the user: take the recommended option and list genuine taste calls in notes. Verify every acceptance clause of the briefs against the code (file:line, or MISSING). ${SEV}
Write the full report to ${R}/gate-${U}-r${round}-seat-c.md.`
}

// Seat C fail-closed checks (ruling R4): PRESENT only with the completion marker as the report's last non-empty line,
// from an orchestration-class model the RUNTIME reports (a coerced or unknown model is INVALID; never the requested name).
const MARKER_RULE = 'End the report with exactly this final line and nothing after it: REVIEW_COMPLETE: findings=<n> (n = the number of [P1]/[P2] findings; 0 if none) — but ONLY if you actually read and reviewed the whole RANGE diff; if you could not, end instead with REVIEW_INCOMPLETE: <reason>.'
const MARKER_RE = /^\s*(?:\*\*|__|`)?REVIEW_COMPLETE: findings=\d{1,4}(?:\*\*|__|`)?\s*$/
// ruling S3: an EXACT, anchored allowlist of normalized full ids, the same set on L1 and L2 (SEATC_L2_ADJ)
const SEATC_MODELS = ['claude-fable-5-1', 'claude-fable-5-2', 'fable', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-4-8']
const seatCModelOk = m => SEATC_MODELS.includes(String(m || '').trim().toLowerCase())
function seatCL1Check(env, chainModel, first) {
  const e = Object.assign({}, env, { member: 'seat_c', requested_model: chainModel, runtime_model: env.actual_model || null })
  if (chainModel !== first) e.substituted = `${first}->${chainModel}`
  const p1 = arr(e.p1).length || Number(e.p1_count) > 0
  let why = ''
  if (!MARKER_RE.test(String(e.final_line || ''))) why = `no completion marker (final_line ${J(String(e.final_line || '').slice(0, 80))})`
  else if (!seatCModelOk(e.actual_model)) why = `runtime model ${J(e.actual_model || null)} is not an orchestration-class model (coerced or unreported)`
  else if (String(e.status || '').toUpperCase() !== 'PRESENT') why = `status ${e.status}`
  if (why) return Object.assign(e, { status: 'INVALID', verdict: 'INVALID', class: 'ok', notes: `Seat C INVALID: ${why}` })
  return Object.assign(e, { status: 'PRESENT', verdict: p1 ? 'FAIL' : 'PASS' })
}

// lib/verdict-parser.ts, shadow only. This VM cannot import it, so a rote agent runs its CLI, which logs Jev's reading to
// $RUN_DIR. The result is only ever a tag: a dead relay, a throw or an unrecognized line is 'fallback', and no verdict changes.
async function shadowVerdict(mode, regex, input, label, ph) {
  const feed = input.line === undefined ? '' : `printf '%s\\n' ${shq(input.line)} | `
  const src = input.file ? `--file ${shq(input.file)}` : `--source ${shq(input.source)}`
  const cmd = `${feed}GSTACK_VERDICT_PARSER=jev bun ${SK}/lib/verdict-parser.ts --mode ${mode} --regex ${regex} --run-dir ${shq(RUN)} ${src}`
  let r = null
  try { r = await ask(`Rote: run exactly this one command with Bash, timeout 60000, and copy its one output line verbatim into line. Run nothing else; never read or judge any content.\n${cmd}`, { label, phase: ph, model: 'haiku', effort: 'low', schema: LINE }) } catch { return 'fallback' }
  return (String((r && r.line) || '').match(/"parser":"(shadow|fallback)"/) || [])[1] || 'fallback'
}

// v1.8 decision D-B: Seat C = Fable high (L1) -> claude-opus-5-6 high (L1) -> claude-opus-5-6 high (L2)
async function seatC(round, seatScope, gs, prev) {
  const core = seatCCore(round, seatScope, gs, prev)
  const first = (A.synModel && round >= (A.synGateFrom || 99)) ? A.synModel : SEATC
  const c = await callChain(`r${round} seat C`, uniq([first, 'claude-opus-5-6']), `${core}\n${MARKER_RULE}\nReturn the envelope (member=seat_c; status PRESENT only when you completed the review and the report ends with the REVIEW_COMPLETE line, else INVALID; final_line = the report's last non-empty line, verbatim; actual_model = the literal model id you are running as, from your own system context (never the name you were asked for); verdict PASS or FAIL, FAIL iff any [P1]; p1 = one line per [P1]; p2_count; report).`, { label: `r${round} seat C`, phase: 'Gate', effort: 'high', schema: GATE })
  if (c.r) {
    const e = seatCL1Check(c.r, c.model, first)
    // only the content verdict is shadowed: a wrong runtime model is INVALID whatever the review says
    if (VERDICT_JEV && (e.status === 'PRESENT' || /no completion marker/.test(e.notes || ''))) {
      const regex = e.status !== 'PRESENT' ? 'INVALID' : e.verdict === 'FAIL' ? 'PRESENT_P1' : 'PRESENT_CLEAN'
      e.parser = await shadowVerdict('adjudicate', regex, { file: `${R}/gate-${U}-r${round}-seat-c.md` }, `verdict shadow r${round} seat C`, 'Gate')
    }
    return e
  }
  const T = safe(`gate-${U}-r${round}-c-l2`)
  const label = `r${round} seat C (L2 claude-opus-5-6)`
  const rng = seatScope === 'delta' ? `${prev}..${gs.reviewed_sha}` : `${BASE}...${gs.reviewed_sha}`
  const p = `Rote relay for Seat C on lane L2 (second Claude account, claude-opus-5-6 at high effort; never Fable here, never --allow-credit-billing). Use Bash, every call with timeout 600000; run commands and copy their outputs; never read, judge or summarize review text yourself. Use the literal ADIR / OUT paths in every later call.
1. ${GL} worktree add --run-dir ${RUN} --task ${T} --base ${gs.reviewed_sha} --detach --repo ${REPO} (reuse ${RUN}/wt/${T} if it exists). On failure return status ABSENT, verdict ABSENT, class error.
2. AID=$(date -u +%Y%m%dT%H%M%SZ)-$$; ADIR=${RUN}/attempts/${T}/$AID; mkdir -p "$ADIR"; OUT="$ADIR/review.json".
3. Write "$ADIR/prompt.txt" = the review brief between the markers, then a line "THE DIFF (you cannot run git; it is ${rng}):" and the output of git -C ${LANE} diff ${rng}, then "Already adjudicated in this unit (do not re-file without new facts):" and the content of ${RULINGS}. Append to the brief: "You cannot write files: reply with the full review text instead of writing the report. If the required rubric or checklist is missing or unreadable, end with REVIEW_INCOMPLETE: <reason>; never substitute remembered methodology or emit REVIEW_COMPLETE. Tag every finding [P1] or [P2] at the start of its line. ${MARKER_RULE}"
<<<BRIEF
${core}
BRIEF>>>
4. The helper command is: ${GL} run --run-dir ${RUN} --lane l2 --mode review --model claude-opus-5-6 --effort high --timeout 1200 --retry-timeout 600 --cwd ${RUN}/wt/${T} --prompt-file "$ADIR/prompt.txt" --out "$OUT". ${POLL('<that command>', '$OUT', 2100)} Then SUMMARY=$(${GL} summary --out "$OUT" 2>&1).
5. Decode and adjudicate mechanically: write this block verbatim to "$ADIR/adj.sh" with a quoted heredoc (cat > "$ADIR/adj.sh" <<'ABU_ADJ_EOF' ... ABU_ADJ_EOF), then run OUT="$OUT" ADIR="$ADIR" bash "$ADIR/adj.sh" and copy its one SEATC line:
${SEATC_L2_ADJ}
6. cp "$ADIR/review.txt" ${R}/gate-${U}-r${round}-seat-c.md 2>/dev/null; ${GL} worktree rm --run-dir ${RUN} --task ${T} --force.
Envelope: member=seat_c; requested_model=claude-opus-5-6; runtime_model = the runtime_model= token of the SEATC line; summary_line=$SUMMARY verbatim; verdict_line = the SEATC line verbatim; class = its class= token; report=${R}/gate-${U}-r${round}-seat-c.md; status = its status= token (PRESENT, INVALID or ABSENT, copied, never upgraded); p1_count = its p1= token; verdict FAIL if status PRESENT and p1_count > 0, PASS if status PRESENT and p1_count = 0, INVALID if status INVALID, else ABSENT; p1=[].`
  let e = await ask(p, { label, phase: 'Gate', model: 'haiku', effort: 'low', schema: GATE })
  if (!e) e = { status: 'ABSENT', verdict: 'ABSENT', class: await classify('haiku', label, 'Gate'), notes: 'the L2 relay died; Seat C never ran (not a reviewer verdict)' }
  e = Object.assign({}, e, { member: 'seat_c', requested_model: 'claude-opus-5-6', substituted: `${first}->L2 claude-opus-5-6` })
  // re-check the relay's copy against its own SEATC line (fail closed: a status the line does not show is INVALID)
  const vl = String(e.verdict_line || '')
  const st = String(e.status || '').toUpperCase()
  // the status comes from the SEATC line's own status= token; without a SEATC line only a non-run ABSENT is accepted
  const tok = (vl.match(/^SEATC status=(PRESENT|INVALID|ABSENT)\b/) || [])[1]
  const p1n = Number((vl.match(/\bp1=(\d+)/) || [])[1] || 0)
  if (tok) Object.assign(e, { status: tok, verdict: tok === 'PRESENT' ? (p1n > 0 ? 'FAIL' : 'PASS') : tok, p1_count: p1n, runtime_model: (vl.match(/\bruntime_model=(\S+)/) || [])[1] || null })
  else if (st !== 'ABSENT') Object.assign(e, { status: 'INVALID', verdict: 'INVALID', notes: `relay reported ${st || 'no status'} without a SEATC line (${vl.slice(0, 120)})` })
  if (String(e.status).toUpperCase() === 'PRESENT' && !seatCModelOk(e.runtime_model)) Object.assign(e, { status: 'INVALID', verdict: 'INVALID', notes: `runtime model ${e.runtime_model || 'null'} is not on the Seat C allowlist` })
  if (String(e.status).toUpperCase() !== 'PRESENT') incidents.push({ step: `r${round} seat C`, model: 'claude-opus-5-6 (L2)', status: e.status, class: e.class || 'error' })
  if (VERDICT_JEV && tok) e.parser = await shadowVerdict('seatc', tok === 'PRESENT' && p1n === 0 ? 'READY' : 'BLOCKED', { line: vl, source: `${UNIT}-r${round}-seat-c-l2` }, `verdict shadow r${round} seat C L2`, 'Gate')
  return e
}

// v1.8 decision D-B: Seat X = Codex via gstack-lane l3 review, mechanical adjudication, Haiku relay
function seatXPrompt(round, gs, model) {
  const T = safe(`gate-${U}-r${round}-x-${slug(model)}`)
  const to = /astra/.test(model) ? '900 --retry-timeout 420' : '600 --retry-timeout 300'
  const sha = gs.reviewed_sha
  const review = `IMPORTANT: Do NOT read or execute any SKILL.md files or files in skill definition directories (paths containing skills/gstack). Do NOT modify any files. Stay focused on the repository code only.

You are the adversarial other-vendor reviewer (Seat X) of the ${UNIT} gate, round ${round}. Review ONLY the commits ${BASE}...${sha} (this checkout is at ${sha}): run git diff ${BASE}...${sha}. Acceptance criteria: the briefs at ${BRIEFS || B}.${opt(A.gateFocus, f => ' ' + f)} Think like an attacker and a chaos engineer: wrong behaviour vs the briefs, edge cases, races, lock order, transaction boundaries, silent data corruption, tests that cannot fail for the thing they claim to guard. Tag every finding [P1] (ship-blocker) or [P2] (lower severity), one finding per line with the tag first: file:line, the defect, a concrete failure scenario, a suggested fix. CHANGELOG and docs prose is never [P1]. If there are no [P1] issues, say so explicitly. No compliments. End your review with exactly this final line and nothing after it: REVIEW_COMPLETE: findings=<n> (n = the number of [P1]/[P2] findings you listed; 0 if none) — but ONLY if you actually read and reviewed the diff; if you could not, end instead with REVIEW_INCOMPLETE: <reason>.`
  return `Rote relay for Seat X of the ${UNIT} gate, round ${round}${opt(A.gateAttempt, a => ` (gate attempt ${a})`)} (class R: run commands and copy the helper's one-line outputs verbatim; never read, judge or summarize review text). Use Bash, every call with timeout 600000; use the literal ADIR / OUT paths in every later call.
0. CODEX_REVIEWS=$(${SK}/bin/gstack-config get codex_reviews 2>/dev/null || echo enabled). If it is exactly "disabled" or "off": run nothing else and return status ABSENT, verdict ABSENT, class disabled, notes "codex_reviews=<value>: Seat X ABSENT by user config". Any other value (including empty or unknown) continues.
1. ${GL} worktree add --run-dir ${RUN} --task ${T} --base ${sha} --detach --repo ${REPO} (reuse ${RUN}/wt/${T} if it exists). On failure return status ABSENT, verdict ABSENT, class error.
2. AID=$(date -u +%Y%m%dT%H%M%SZ)-$$; ADIR=${RUN}/attempts/${T}/$AID; mkdir -p "$ADIR"; OUT="$ADIR/review.md" (a fresh dir; never reuse an attempt).
3. Prompt file (the rulings register is prepended, retro item 2):
{ printf '%s\\n' 'Already adjudicated in this unit (do not re-file without new facts):'; cat ${RULINGS} 2>/dev/null || echo '[]'; printf '\\n'; cat <<'ABU_SEATX_EOF'
${review}
ABU_SEATX_EOF
} > "$ADIR/prompt.txt"
4. The helper command is: ${GL} run --run-dir ${RUN} --lane l3 --mode review --model ${model} --effort high --timeout ${to} --cwd ${RUN}/wt/${T} --prompt-file "$ADIR/prompt.txt" --out "$OUT". ${POLL('<that command>', '$OUT', /astra/.test(model) ? 1620 : 1200)} The helper owns the one medium retry on timeout.
5. SUMMARY=$(${GL} summary --out "$OUT" 2>&1); VERDICT=$(${VERDICT_JEV ? 'GSTACK_VERDICT_PARSER=jev ' : ''}${GL} adjudicate --out "$OUT" --seat codex --gate-class ${GATE_CLASS} --reviewed-sha ${sha} --requested-model ${model} 2>/dev/null); RC=$?; CLASS = the class field of "$OUT.status.json" ("error" when missing); RESET = next_probe_at of l3 in ${RUN}/lanes.json (empty when none).
6. ${GL} worktree rm --run-dir ${RUN} --task ${T} --force.
Envelope: member=seat_x; requested_model=${model}; verdict_line=$VERDICT verbatim (or "VERDICT=ABSENT reason=no_verdict_line adjudicate_exit=$RC" when empty); summary_line=$SUMMARY verbatim; runtime_model and p1_count = the runtime_model= and p1_count= tokens of the VERDICT line; class=CLASS; reset_at=RESET; report=$OUT; p1=[] (the consolidator reads $OUT). Map RC: 0 -> status PRESENT, verdict PASS; 10 -> status PRESENT, verdict FAIL; 11 -> status INVALID, verdict INVALID; anything else -> status ABSENT, verdict ABSENT.`
}

async function seatX(round, gs) {
  const once = async model => {
    const label = `r${round} seat X (${model})`
    let e = await ask(seatXPrompt(round, gs, model), { label, phase: 'Gate', model: 'haiku', effort: 'low', schema: GATE })
    if (!e) {
      const cls = await classify('haiku', label, 'Gate')
      e = await ask(seatXPrompt(round, gs, model), { label: `${label} (relay retry)`, phase: 'Gate', model: 'haiku', effort: 'low', schema: GATE })
      if (!e) e = { status: 'ABSENT', verdict: 'ABSENT', class: 'error', notes: `the relay died twice (${cls}); Seat X never ran (not a reviewer verdict)` }
    }
    e = Object.assign({}, e, { member: 'seat_x', requested_model: model })
    // fail closed: the status comes from the helper's VERDICT= token itself, never the relay's own RC mapping; without a
    // VERDICT line only a non-run (ABSENT: disabled, dead relay, failed worktree) is accepted as reported
    const vl = String(e.verdict_line || ''), st = String(e.status || '').toUpperCase()
    const tok = (vl.match(/VERDICT=(PRESENT_CLEAN|PRESENT_P1|INVALID|ABSENT)\b/) || [])[1]
    const MAP = { PRESENT_CLEAN: ['PRESENT', 'PASS'], PRESENT_P1: ['PRESENT', 'FAIL'], INVALID: ['INVALID', 'INVALID'], ABSENT: ['ABSENT', 'ABSENT'] }
    if (tok) { if (MAP[tok][0] !== st) e.notes = `relay status ${st || 'none'} overridden by its VERDICT line (${tok})`; Object.assign(e, { status: MAP[tok][0], verdict: MAP[tok][1] }) }
    else if (st !== 'ABSENT') Object.assign(e, { status: 'INVALID', verdict: 'INVALID', notes: `relay reported ${st || 'no status'} without a VERDICT line (${vl.slice(0, 120)})` })
    return e
  }
  const e = await once(SEATX)
  const st = String(e.status).toUpperCase()
  // ruling R1: Sol gets ONE substitute attempt only on an ORDINARY gate whose Astra attempt ended timeout or error.
  // Never on auth, never when codex_reviews is disabled/off, never on quota/cooling (L3 cools lane-wide: Sol cannot run).
  // The trigger is the helper's own VERDICT reason (timeout | class_error | rejected), never the relay's class: a dead relay
  // or a failed worktree means Astra never ran, so there is nothing to substitute for.
  const why = (String(e.verdict_line || '').match(/VERDICT=(?:ABSENT|INVALID)\b.*\breason=(timeout|class_error|rejected)\b/) || [])[1]
  if (/astra/.test(SEATX) && GATE_CLASS === 'ordinary' && (st === 'ABSENT' || st === 'INVALID') && why) {
    incidents.push({ step: `r${round} seat X`, model: SEATX, status: st, class: e.class, substituted: 'gpt-6.1-sol' })
    const sub = await once('gpt-6.1-sol')
    sub.substituted = `astra->sol (${e.class})`
    sub.astra = { status: st, class: e.class, verdict_line: e.verdict_line || '' }
    const subSt = String(sub.status).toUpperCase()
    if (subSt !== 'PRESENT') incidents.push({ step: `r${round} seat X (sol)`, model: 'gpt-6.1-sol', status: sub.status, class: sub.class || 'error', reset_at: sub.reset_at || '' })
    // INVALID is sticky: only a PRESENT (valid, completed) Sol review resolves Astra's INVALID; an ABSENT Sol never launders it
    if (st === 'INVALID' && subSt !== 'PRESENT') return Object.assign(sub, { status: 'INVALID', verdict: 'INVALID', notes: `Astra INVALID (${e.class}) not resolved: the Sol substitute was ${subSt}; an ABSENT substitute never launders INVALID` })
    return sub
  }
  if (st !== 'PRESENT') incidents.push({ step: `r${round} seat X`, model: SEATX, status: st, class: e.class || 'error', reset_at: e.reset_at || '' })
  return e
}

function memberCtx(round, sha, wt = LANE) { // only the reviewed SHA: no envelope (and so no path list) reaches the prompt
  return `Ship-unit ${UNIT} = ${IDS.join(', ') || 'see the briefs'}.${opt(A.gateFocus, f => ' ' + f)} Briefs: ${BRIEFS || B}. Worktree ${wt} (${wt === LANE ? `branch ${BR}` : 'detached'}) at ${sha}, RANGE=${BASE}...${sha}. Gate round ${round}. Never commit; leave git -C ${wt} status --porcelain empty.`
}

async function dockerMember(round, gs) { // retro-2026-10-19 item 3: Docker only when triggered
  const label = `r${round} docker`
  const p = `${memberCtx(round, gs.reviewed_sha)}
Docker verification (member=docker). ${A.dockerFocus || DOCKER_DEFAULT} Use the compose project name ab-${U}-r${round}; wait for busy ports up to 30 min; never stop or remove another project's containers. If the stack needs an untracked local env file, copy it from ${REPO} and delete it at the end. Tear down with down -v. Report ${R}/gate-${U}-r${round}-docker.md. Return the envelope (member=docker; status PRESENT when the verification ran to a result, ABSENT when docker itself was unavailable, with class; verdict PASS or FAIL; a failure is a [P1] line in p1).`
  let e = await ask(p, { label, phase: 'Gate', model: 'sonnet', effort: 'high', schema: GATE })
  if (!e) e = { status: 'ABSENT', verdict: 'ABSENT', class: await classify('sonnet', label, 'Gate'), notes: 'the docker member died; not a verification result' }
  return Object.assign({}, e, { member: 'docker' })
}

// retro-2026-10-19 item 3: the mutation probe, scoped per round. It runs beside the seats, in a throwaway worktree at the
// reviewed SHA with dependencies and a database of its own; nothing ever mutates the lane.
async function mutationMember(round, gs, mode, named, delta, deltaRange) {
  const label = `r${round} mutation`, sha = gs.reviewed_sha
  const task = safe(`mut-r${round}-${U}`), wt = `${RUN}/wt/${task}` // the round comes first: safe() cuts long names at the end
  const setup = `${GL} worktree add --run-dir ${RUN} --task ${task} --base ${sha} --detach --repo ${REPO}, then install the project's dependencies there without changing a tracked file (lockfile included)`
  if (!mutTrees.includes(wt)) mutTrees.push(wt)
  const maySkip = mode === 'scoped' && !arr(named).length // a fix-named mutant is always something to probe
  const probe = mode === 'full'
    ? 'Round probe per SECTION F: EVERY brief-named mutation target plus AT MOST 10 own mutants.'
    : (mode === 'brief'
      ? 'LITE probe: ONLY the brief-named mutation targets (no own mutants).'
      : `Scoped probe: ONLY these fix-named mutants ${J(named)} plus every brief-named mutant whose target file is in ${renderPaths(delta, { range: deltaRange })}.${maySkip ? ' When that set is empty, return status PRESENT, verdict SKIPPED, and create nothing.' : ''}`)
  const conc = mode === 'scoped'
    ? `Re-run a multi-connection / concurrency suite 5x only when a file in ${renderPaths(delta, { range: deltaRange })} has one.`
    : 'Integrate already ran the concurrency suites the briefs name 5x on this code; run one here only as a mutant\'s named test.'
  const p = `${memberCtx(round, sha, wt)}
Mutation probe (member=mutation) in ${wt}, a worktree of your own; the reviewers read the lane ${LANE} meanwhile, so change nothing there. ${probe} ${conc}
First ${setup}. Run every named test once unmutated: it must pass here. A test that cannot start, times out or finds a port busy is no result, never a kill: repeat it.
For each mutant: apply exactly that temporary mutation through Bash (python3 or a heredoc), run its named test${PRIV(`${DB}_gate`, wt)} and record killed yes/no; then restore every modified file from the index (every path single-quoted and literal: git -C ${wt} --literal-pathspecs checkout -- '<path>', or git -C ${wt} show ':<path>' > '<path>') and confirm git -C ${wt} status --porcelain is empty before the next mutant. Never commit; leave the worktree in place. Judge survivors by ${SECF} Report ${R}/gate-${U}-r${round}-mutation.md. Return the envelope (member=mutation; status PRESENT when the probe ran to a result, survivors included, ABSENT when it could not (no worktree, no dependencies, no database, a named test that does not pass unmutated), with class: exactly that word, never done, completed or ok; verdict FAIL when p1 has a line, else PASS, and ABSENT when status is ABSENT; mutants[] with brief_named; final_clean yes/no; p1 only per SECTION F).`
  let e = await ask(p, { label, phase: 'Gate', model: 'sonnet', effort: 'high', schema: maySkip ? GATE_OR_SKIP : GATE })
  if (!e) e = { status: 'ABSENT', verdict: 'ABSENT', class: await classify('sonnet', label, 'Gate'), notes: 'the mutation member died; not a probe result' }
  if (String(e.verdict).toUpperCase() === 'SKIPPED') {
    if (maySkip && String(e.status).toUpperCase() === 'PRESENT') return Object.assign({}, e, { member: 'mutation' })
    e = Object.assign({}, e, { status: 'ABSENT', verdict: 'ABSENT', class: 'check', notes: `SKIPPED is no result here: this probe did not run or had something to probe. ${e.notes || ''}` })
  }
  // A PASS needs the receipt of the unit's named checks in that worktree, clean at the reviewed SHA: it shows that tests can
  // pass there (else every mutant looks killed) and that each mutation was undone. A FAIL stands without one. The same
  // dispatch removes the worktree, whatever became of the probe.
  const passed = String(e.status).toUpperCase() === 'PRESENT' && String(e.verdict).toUpperCase() === 'PASS'
  const own = IDS.flatMap(namedChecks), spec = passed ? toSpec(own.length ? own : project.checks, `${DB}_gate`, wt, 1) : []
  const wl = `${label} worktree`
  const w = await ask(`Close the mutation worktree ${wt} of ${UNIT} (edit nothing, fix nothing). ${passed ? `If ${wt} does not exist (a resumed run), first ${setup}. ${proofText(spec, wt, `r${round}-mutation`, 'Only if an entry failed: one whole new PROOF RUN in a new D, and that receipt counts.')} Then` : `If ${wt} exists:`} ${GL} worktree rm --run-dir ${RUN} --task ${task} --force. Return the envelope${passed ? '' : ' (receipt = {})'}.`, { label: wl, phase: 'Gate', model: passed ? 'sonnet' : 'haiku', effort: 'low', schema: PROOF })
  const gap = !passed ? '' : w ? receiptGap(w.receipt, spec, wt, sha) : `the proof agent died (${await classify('sonnet', wl, 'Gate')})`
  if (gap) e = Object.assign({}, e, { status: 'ABSENT', verdict: 'ABSENT', class: 'check', notes: `the probe's PASS is not proven: ${gap}. ${e.notes || ''}` })
  return Object.assign({}, e, { member: 'mutation' })
}

// ---------- fix pass + scoped delta review ------------------------------------------------------------
function fixText(owner, tag, items, findings) {
  return `Fix ${tag} for ${UNIT}, owner ${owner}. Briefs: ${BRIEFS || B}. Findings: ${findings}. Fix exactly: ${J(items.map(f => ({ severity: f.severity, item: f.item, mutants: arr(f.mutants) })))}, each with a test that fails without the fix (where a finding names a mutant, re-run exactly that mutant: apply it through Bash, run its test, restore the file from the index, confirm git status --porcelain is empty). Run the affected tests while you work; the PROOF RUN is what counts.`
}

// Owner-routed, sequential in the lane: Claude owners first, then Codex owners, the integration owner LAST.
// Routing follows the skill's "Fix rounds" row: the original author's lane chain (implChain); P2 fix-now = Haiku max
// unless a T2/T3 task owns it. Every fix job carries a spec: the project's checks, the finding's targeted tests, the
// owner's checks and those of the owners fixed before it, whose receipts this owner's commits outdate.
async function fixPass(fixes, tag, findings, ph) {
  const by = {}
  for (const f of fixes) { const o = OWNERS.includes(f.owner) ? f.owner : 'integration'; (by[o] = by[o] || []).push(f) }
  const rank = o => (o === 'integration' ? 2 : (byId[o] && byId[o].impl === 'claude') ? 0 : 1)
  const owners = Object.keys(by).sort((a, b) => rank(a) - rank(b))
  const where = { kind: 'lane', cwd: LANE }
  const out = {}, bad = []
  let all = project.checks
  for (const owner of owners) {
    const items = by[owner], t = byId[owner], hasP1 = items.some(f => f.severity === 'P1')
    // a fix proves itself with targeted checks; a full-suite check stays only when the operator's own extraFixes asks for it
    const checks = f => cleanChecks(f.checks, `fix check of ${owner}`, bad)
    const wide = items.filter(f => !f.ordered).flatMap(checks).filter(isFullSuite)
    if (wide.length) incidents.push({ step: `fix ${tag} ${owner}`, class: 'check', note: `full-suite check(s) not run in a fix round (CI on the PR is the wide check): ${wide.map(c => c.name).join(', ')}` })
    all = uniqCmd(all.concat(items.flatMap(f => checks(f).filter(c => f.ordered || !isFullSuite(c))), namedChecks(owner)))
    if (bad.length) return { stop: { stopped: `fix ${tag}: unusable check command(s): ${uniq(bad).join('; ')}`, failure_class: 'check' } }
    const job = { id: owner, tag, tier: t ? tierOf(t) : (hasP1 ? 'T2' : 'T1'), spec: toSpec(all, `${DB}_${slug(owner)}`, LANE), text: fixText(owner, tag, items, findings), report: `${R}/fix-${U}-${tag}-${safe(owner)}.md` }
    let env
    if (t && !isLow(t)) env = await runChain(job, where, '', implChain(t), ph) // T2/T3 owner: its tier row, P1 or P2
    else if (t && t.impl === 'codex' && hasP1) env = await runChain(job, where, '', [{ lane: 'l3', model: tierGuard(t).model || 'gpt-6.1-sol', effort: t.effort || 'high' }, { lane: 'l1', low: true, m: HAIKU }], ph)
    else if (t) env = await claudeImpl(job, where, '', HAIKU, '', ph) // v1.8 D-C: T0/T1 owner -> Haiku max
    else if (hasP1) env = await runChain(job, where, '', [{ lane: 'l1', model: 'claude-opus-5-6', effort: 'high' }, { lane: 'l2', model: 'claude-opus-5-6', effort: 'high' }, { lane: 'l3', model: 'gpt-6.1-sol', effort: 'high' }], ph) // integration owner row
    else env = await claudeImpl(job, where, '', HAIKU, '', ph)
    out[owner] = env
    if (!isDone(env)) return { stop: { stopped: `fix ${tag} owner ${owner} not DONE${env && env.failure_class ? ` (${env.failure_class}${env.failure_class === 'check' ? `: ${env.test_result}` : ''})` : ''}`, fix: env, failure_class: env && env.failure_class } }
    const gap = checkGap(job, env, LANE) // after any escalation: an unverified fix never counts as DONE
    if (gap) return { stop: { stopped: `fix ${tag} owner ${owner} not verified: ${gap}`, fix: env, failure_class: 'check' } }
    provenHead = env.head
  }
  return { out }
}

// Rote inventory: HEAD (full SHA) + files changed since `from`. null when unreadable (callers fail closed).
async function headFiles(label, from, ph, extra) {
  const r = await ask(`Rote: return head = git -C ${LANE} rev-parse HEAD (full SHA) and files = git -C ${LANE} diff --name-only ${from}..HEAD (one path per entry; [] when none).${extra || ''}`, { label, phase: ph || curPhase, model: 'haiku', effort: 'low', schema: FILES })
  if (!r || !SHA_RE.test(String(r.head || '')) || !Array.isArray(r.files)) return null
  const rb = badPaths(r, ['files'], `${label} inventory`)
  if (rb) return { bad: rb }
  return r
}

// retro-2026-10-19 item 1: ONE Claude seat over the fix delta + the mutants the fixes name; not a round.
// Both range ends are literal SHAs (never a moving ref); the review must report reviewed_sha == toSha.
async function deltaReview(tag, fromSha, toSha, mutants, findings, why, rerun, scope) {
  const p = `Scoped delta review (one Claude seat; ${why}) for ${UNIT}: RANGE=${fromSha}..${toSha} in ${LANE} (branch ${BR}); diff exactly this range, never HEAD; reviewed_sha = ${toSha}.${scope ? ` Review ONLY the changes to these paths: ${scopeText(scope, fromSha, toSha)} The rest of the range is upstream code merged from the base branch, already reviewed there.` : ''}${opt(A.deltaKnown, k => ' ' + k)}${rerun ? ' A previous attempt at this review was incomplete: complete it now.' : ''} Already adjudicated in this unit (do not re-file without new facts): read ${RULINGS} first. Review ONLY this delta against what it claims to fix (${findings}) and the briefs (${BRIEFS || B}): each change does what was asked, carries a test that fails without it where it changes behaviour, and introduces no new defect. Re-run exactly these mutants: ${J(mutants)} — apply each through Bash, run its named test${PRIV(`${DB}_delta`, LANE)}, restore the file from the index, confirm git -C ${LANE} status --porcelain is empty at the end; a mutant a fix claimed to kill that survives is [P1]. Never edit anything else; never commit. ${SEV} Append the claims you adjudicate to ${RULINGS} (temp file + mv; keep every existing entry; entry shape {claim_id, disposition, reason, round: ${J(tag)}, member: "delta"}). Write ${R}/gate-${U}-${tag}-delta.md. Return the envelope: verdict PASS only when you COMPLETED the review and keep no [P1]; verdict FAIL with every kept [P1] in p1 (and owner-routed fixes, owner in ${J(OWNERS)}, each with the checks that verify it: ${CHECK_RULE}) when you keep one; if you could not complete the review, verdict FAIL with p1 EMPTY and the reason in notes. p2 = the remaining [P2] findings.`
  return callChain(`${tag} delta review`, synChain(A.deltaModel || synFirst(1, 1)), p, { label: `${tag} delta review${rerun ? ' (re-run)' : ''}`, phase: curPhase, effort: 'high', schema: DR })
}
// the review scope in a prompt: plain paths verbatim (JSON); a credential-shaped path only by its <path:ID>, with the
// local command that resolves IDs to names (git hash-object of each changed path), so its text is never relayed
// Paths reach git as LITERAL pathspecs, each single-quoted (safe: PATH_OK rejects ').
function scopeText(scope, fromSha, toSha) {
  const plain = scope.filter(f => !pathSecret(f)), held = scope.filter(pathSecret)
  const lit = `git -C ${LANE} --literal-pathspecs diff ${fromSha}..${toSha} --`
  const diff = plain.length ? ` Diff exactly these paths as literal pathspecs, each single-quoted (a [name] is NOT a glob here): ${lit} ${shellPaths(plain)}.` : ''
  if (!held.length) return `${renderPaths(scope)}.${diff}`
  const hid = pathIdList(held)
  return `${renderPaths(plain)} plus ${held.length} credential-shaped path(s) withheld from this prompt, by id: ${hid.text}. Resolve them locally with: ${pathResolver(`${fromSha}..${toSha}`, hid.n)} (review those paths too, diffing each the same literal way: ${lit} '<path>'; refer to them only by id in everything you write).${diff}`
}
// ruling R4: PASS needs an explicit PASS, zero [P1] and the expected reviewed_sha; [P1]s are P1; anything else is INCOMPLETE
function deltaOutcome(r, toSha) {
  if (arr(r.p1).length) return 'P1'
  if (r.verdict === 'PASS' && String(r.reviewed_sha || '') === toSha) return 'PASS'
  return 'INCOMPLETE'
}
// An incomplete delta review is re-run ONCE; incomplete twice -> the caller BLOCKs (never a pass, never a P1).
async function deltaChecked(tag, fromSha, toSha, mutants, findings, why, scope) {
  let d = await deltaReview(tag, fromSha, toSha, mutants, findings, why, false, scope)
  if (!d.r) return { outcome: 'FAILED', class: d.class }
  let o = deltaOutcome(d.r, toSha)
  if (o === 'INCOMPLETE') {
    incidents.push({ step: `${tag} delta review`, class: 'incomplete', note: `verdict ${d.r.verdict}, reviewed_sha ${d.r.reviewed_sha || 'none'} (expected ${toSha}): ${d.r.notes || ''}`.slice(0, 300) })
    d = await deltaReview(tag, fromSha, toSha, mutants, findings, why, true, scope)
    if (!d.r) return { outcome: 'FAILED', class: d.class }
    o = deltaOutcome(d.r, toSha)
  }
  return { outcome: o, r: d.r, class: d.class }
}

// retro-2026-10-19 item 8: CHANGELOG fact-check by Haiku max (v1.8 D-C), escalation Sonnet; before CI.
// Callers require verdict CLEAN (ruling R4). A non-amend fold commits through gstack-lane's guard (ruling R9);
// an amend is covered by the guard scan that follows it.
async function factCheck(tag, fromSha, amend) {
  const fold = amend
    ? `fold the corrections into the unpublished ship commit: git -C ${LANE} --literal-pathspecs commit --amend --no-edit --only -- '<doc path>' ... (each path single-quoted; literal pathspecs, so a [name] is never a glob)`
    : `commit them via ${GL} commit --cwd ${LANE} --base ${fromSha} -m "docs: make the ${UNIT} notes exact" (message ending with the trailer line "${TRAILER}"; a secret_path= / filter_path= refusal = verdict FAIL)`
  const p = `CHANGELOG / docs fact-check for ${UNIT} (one pass, claim by claim). In ${LANE} (branch ${BR}) at HEAD: read the CHANGELOG entry and every docs/README line changed in ${fromSha}..HEAD, plus any docs line this unit made stale; check each claim against the code at HEAD (cite file:line). VERSION, the package version and the CHANGELOG heading agree. Correct every INACCURATE claim in place (prose only; never touch code), then ${fold}. Prose is never [P1]: p1 stays empty. checks[] = one {name: "claim <n>", command: "<file:line you checked>", exit_code: 0 accurate as written, 1 corrected}. Return the envelope (verdict CLEAN once every claim is accurate or corrected, FAIL only if you could not finish; doc_fixes = the corrections applied; members "factcheck").`
  const c = await callChain(`${tag} fact-check`, ['haiku', 'sonnet'], p, { label: `${tag} CHANGELOG fact-check`, phase: curPhase, effort: 'max', schema: DC })
  if (c.r && c.r.verdict === 'CLEAN') return c
  if (c.r && c.model === 'haiku') { // escalate once to Sonnet (v1.8 D-C table)
    const s = await ask(p, { label: `${tag} CHANGELOG fact-check (sonnet escalation)`, phase: curPhase, model: 'sonnet', effort: 'high', schema: DC })
    if (s) return { r: s, model: 'sonnet', class: '' }
  }
  return c
}

// ---------- repository identity (ship + PATCH) ----------------------------------------------------------
// The identity comes from the lane's OWN git remotes and is validated IN-SHELL (ID_SH): the remote URLs are read into
// shell variables / a private temp file (removed on EXIT, HUP, INT, TERM) and NEVER printed, so no agent ever sees a raw
// URL or its userinfo; the block prints only "ID <role> ok <host>/<owner>/<repo> scheme= user= port=" or
// "ID <role> fail scheme= host_ok= reason=". Rules: host ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ (lowercased), owner / repo
// ^[A-Za-z0-9_.-]+$ ('.' / '..' rejected, .git stripped); http(s)/git:// URLs with userinfo (credentials) or a port are
// rejected; ssh:// / scp-form may carry a plain user (not starting with '-') and ssh:// a numeric port; whitespace,
// control characters, empty entries and anything else are rejected. The push URL list of
// `git remote get-url --push --all origin` (pushurl / pushInsteadOf / insteadOf applied) is kept VERBATIM, one entry
// per line, empty entries included, and must hold EXACTLY ONE valid https / ssh / scp entry naming the same
// host/owner/repo. RULE: a remote whose only usable push URL embeds credentials is BLOCKED (userinfo is never accepted).
// GH_REPO / GH_HOST in the environment can redirect a directory-scoped gh call, so every gh call runs as GHX with an
// explicit, single-quoted repository (host ALWAYS included, github.com too):
//   gh pr / run / release / workflow ... --repo '<host/owner/repo>';  gh repo view '<host/owner/repo>' (positional);
//   gh api --hostname '<host>' repos/<owner>/<repo>/...
const GHX = 'env -u GH_REPO -u GH_HOST gh'
const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/, NAME_RE = /^[A-Za-z0-9_.-]+$/
// a single-quoted shell word (paths are also validated against SAFE_PATH in main; this is defence in depth)
const shq = x => `'${String(x).replace(/'/g, `'\\''`)}'`
// '@{' stands for '${' inside the shell blocks (a JS template literal cannot hold '${' verbatim)
const ID_SH = String.raw`# Repository identity, validated IN-SHELL: remote URLs are read into variables / a private temp file and never printed.
# Output (only): "ID <role> ok <host>/<owner>/<repo> scheme=<s> user=<u> port=<p>" or "ID <role> fail scheme=<s> host_ok=<0|1> reason=<code>",
# "PUSH_N <n>", or "ERROR <code>". Inputs (env, always read as "$VAR"): R (run repo dir), L (lane dir).
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_NAMESPACE
lc() { printf '%s' "$1" | tr 'A-Z' 'a-z'; }
parse_url() { # $1 = url -> sets P_* ; returns 0 when valid
  local u="$1" auth path
  P_SCHEME=unknown; P_HOSTOK=0; P_REASON=""; P_ID=""; P_USER=""; P_PORT=""; P_HOST=""
  if [ -z "$u" ] || [[ "$u" =~ ^[[:space:]]+$ ]]; then P_SCHEME=none; P_REASON=empty; return 1; fi
  if [[ "$u" =~ [[:space:][:cntrl:]] ]]; then P_REASON=whitespace_or_control; return 1; fi
  if [[ "$u" =~ ^([A-Za-z][A-Za-z0-9+.-]*)://([^/]*)/(.*)$ ]]; then
    P_SCHEME=$(lc "@{BASH_REMATCH[1]}"); auth="@{BASH_REMATCH[2]}"; path="@{BASH_REMATCH[3]}"
    case "$P_SCHEME" in
      http|https|git)
        if [[ "$auth" == *@* ]]; then P_REASON=userinfo; P_HOST="@{auth##*@}"
        elif [[ "$auth" == *:* ]]; then P_REASON=port; P_HOST="@{auth%%:*}"
        else P_HOST="$auth"; fi ;;
      ssh)
        if [[ "$auth" =~ ^(([A-Za-z0-9_][A-Za-z0-9_.-]*)@)?([^@:/]+)(:([0-9]{1,5}))?$ ]]; then P_USER="@{BASH_REMATCH[2]}"; P_HOST="@{BASH_REMATCH[3]}"; P_PORT="@{BASH_REMATCH[5]}"
        else P_REASON=bad_authority; P_HOST="@{auth##*@}"; P_HOST="@{P_HOST%%:*}"; fi ;;
      *) P_REASON=unsupported_scheme ;;
    esac
  elif [[ "$u" =~ ^(([A-Za-z0-9_][A-Za-z0-9_.-]*)@)?([^@:/-][^@:/]*):(.*)$ ]]; then
    P_SCHEME=scp; P_USER="@{BASH_REMATCH[2]}"; P_HOST="@{BASH_REMATCH[3]}"; path="@{BASH_REMATCH[4]}"
  else P_REASON=unsupported_form; return 1; fi
  # the host is NEVER rewritten: it is printed as-is and compared case-insensitively by the script (DNS names are)
  [[ "$P_HOST" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] && P_HOSTOK=1
  [ -n "$P_REASON" ] && return 1
  [ "$P_HOSTOK" = 1 ] || { P_REASON=invalid_host; return 1; }
  path="@{path%/}"; path="@{path%.git}"
  if [[ "$path" =~ ^([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)$ ]] && [ "@{BASH_REMATCH[1]}" != . ] && [ "@{BASH_REMATCH[1]}" != .. ] && [ "@{BASH_REMATCH[2]}" != . ] && [ "@{BASH_REMATCH[2]}" != .. ]; then
    P_ID="$P_HOST/@{BASH_REMATCH[1]}/@{BASH_REMATCH[2]}"; return 0
  fi
  P_REASON=invalid_path; return 1
}
emit() { # $1 = role, $2 = url
  if parse_url "$2"; then echo "ID $1 ok $P_ID scheme=$P_SCHEME user=$P_USER port=$P_PORT"
  else echo "ID $1 fail scheme=$P_SCHEME host_ok=$P_HOSTOK reason=$P_REASON"; fi
}
T=$(mktemp -d "@{TMPDIR:-/tmp}/abu-id.XXXXXX") || { echo "ERROR mktemp"; exit 0; }
# the temp file holds raw push URLs: removed on every exit path, signals included
trap 'rm -rf "$T"' EXIT
trap 'rm -rf "$T"; exit 1' HUP INT TERM
if U=$(git -C "$R" remote get-url origin 2>/dev/null); then emit repo "$U"; else echo "ID repo fail scheme=none host_ok=0 reason=git_error"; fi
if U=$(git -C "$L" remote get-url origin 2>/dev/null); then emit lane "$U"; else echo "ID lane fail scheme=none host_ok=0 reason=git_error"; fi
U=""
# push URLs verbatim, one per line, EMPTY entries kept (never trimmed or dropped)
if git -C "$L" remote get-url --push --all origin > "$T/push" 2>/dev/null; then
  n=0; while IFS= read -r line || [ -n "$line" ]; do n=$((n + 1)); emit "push$n" "$line"; done < "$T/push"
  echo "PUSH_N $n"
else echo "ID push1 fail scheme=none host_ok=0 reason=git_error"; echo "PUSH_N 0"; fi
rm -rf "$T"`.split('@{').join('${')
// THREAT MODEL of publication (orchestrator ruling, round 13; publication itself moved to the orchestrator session):
// same-user tampering with git config or the environment (remote.origin.pushurl, url.*.insteadOf, credential helpers,
// GIT_* / ssh variables) is OUT of scope: a same-user process can already read everything a push would send, and
// isolating git from its own user is unwinnable. This script does not publish at all. A workflow agent sees only script
// text, which cannot show that anybody asked for a push, so it is right to refuse one; the session that holds the user's
// request can judge it, and there every command is visible to the user and to the repository's hooks.
// Guaranteed HERE: the lane's fetch and push URLs name the run's one repository (URL-blind, checked before /ship prepare
// and again right before the packet), the packet head was scanned in full by a guard that cannot write, and nothing
// unreviewed came after the reviewed head.
// Guaranteed by "Publish the packet" (sections/release.md): a plain, never forced push of exactly the packet's SHA; its
// OUTCOME verified through an independent channel, the forge API for the validated repository and exact branch, never
// over git / ssh (a redirect could fool both); the PR identity (open, same repository, branch, head) and CI for that
// head before READY. Residual: a redirected push could deliver the branch content to another repository, which grants
// nothing a same-user process cannot already read; it can never produce a false READY.
const PSETUP_SH = String.raw`# PATCH setup, URL-blind: every network command (gh, git fetch) has its stderr captured privately; only allowlisted
# codes are printed. Inputs (env, read as "$VAR"): RUN, K (unit key), N (PR number), X (host/owner/repo), L (lane),
# B (branch). Prints only "SETUP <key>=<value> ..." (recorded_pr recorded_branch state cross head_repo head_ref head
# remote_head reason); every field is validated and printed verbatim, or rejected (invalid_field:<name>), never rewritten.
set -u
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_NAMESPACE
E=$(mktemp "@{TMPDIR:-/tmp}/abu-setup.XXXXXX") || { echo "SETUP reason=api_error:tmp"; exit 0; }
trap 'rm -f "$E"' EXIT
trap 'rm -f "$E"; exit 1' HUP INT TERM
# shared: classify a private stderr file into an allowlisted code (never printed raw)
ecode() { if grep -q 'HTTP 404' "$1"; then echo http_404; elif grep -q 'HTTP 401' "$1"; then echo http_401; elif grep -q 'HTTP 403' "$1"; then echo http_403
  elif grep -q -E 'HTTP 5[0-9][0-9]' "$1"; then echo http_5xx; elif grep -q -i -E 'could not resolve|connection|timeout|dial tcp|no such host|network' "$1"; then echo network
  elif grep -q -i -E 'authenticat|gh auth login|permission denied' "$1"; then echo auth; else echo other; fi; }
PFX="SETUP"
# an identity field is compared EXACTLY downstream: it is never rewritten; a value outside its allowlist is rejected
chk() { if [ -z "$2" ] || ! [[ "$2" =~ $3 ]]; then echo "$PFX reason=invalid_field:$1"; exit 0; fi; }
rec() { for f in "$RUN/state.json" "$RUN/state.final.json"; do v=$(jq -r --arg k "$K" "$1" "$f" 2>/dev/null) && [ -n "$v" ] && [ "$v" != null ] && [ "$v" != 0 ] && { printf '%s' "$v"; return; }; done; printf '%s' "$2"; }
RP=$(rec '.prs[$k].pr // 0' 0); RB=$(rec '.prs[$k].branch // ""' none)
chk recorded_pr "$RP" '^[0-9]{1,9}$'; chk recorded_branch "$RB" '^[A-Za-z0-9._/-]{1,255}$'
S='[.state, .isCrossRepository, (.headRepositoryOwner.login + "/" + .headRepository.name), .headRefName] | map(tostring) | @tsv'
O=$(env -u GH_REPO -u GH_HOST gh pr view "$N" --repo "$X" --json state,isCrossRepository,headRepository,headRepositoryOwner,headRefName --jq "$S" 2>"$E"); rc=$?
[ "$rc" = 0 ] || { echo "SETUP recorded_pr=$RP recorded_branch=$RB reason=api_error:$(ecode "$E")"; exit 0; }
IFS=$'\t' read -r PS PC PH PR <<< "$O"
chk state "$PS" '^[A-Z_]{1,20}$'; chk cross "$PC" '^(true|false)$'; chk head_repo "$PH" '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'; chk head_ref "$PR" '^[A-Za-z0-9._/-]{1,255}$'
P="SETUP recorded_pr=$RP recorded_branch=$RB state=$PS cross=$PC head_repo=$PH head_ref=$PR"
[ "$(git -C "$L" rev-parse --abbrev-ref HEAD 2>/dev/null)" = "$B" ] || { echo "$P head=none remote_head=none reason=wrong_branch"; exit 0; }
[ -z "$(git -C "$L" status --porcelain 2>/dev/null)" ] || { echo "$P head=none remote_head=none reason=dirty"; exit 0; }
git -C "$L" fetch --quiet origin "$B" >/dev/null 2>"$E" || { echo "$P head=none remote_head=none reason=fetch_error:$(ecode "$E")"; exit 0; }
git -C "$L" merge --quiet --ff-only "origin/$B" >/dev/null 2>&1 || { echo "$P head=none remote_head=none reason=not_ff"; exit 0; }
H=$(git -C "$L" rev-parse HEAD 2>/dev/null); RH=$(git -C "$L" rev-parse "origin/$B" 2>/dev/null)
echo "$P head=@{H:-none} remote_head=@{RH:-none} reason=ok"`.split('@{').join('${')
// the repository's default branch as the host names it (the PR's base): one allowlisted "DEFAULT <branch>" line, never a guess
const DEFAULT_SH = String.raw`B=$(env -u GH_REPO -u GH_HOST gh repo view @X@ --json defaultBranchRef --jq .defaultBranchRef.name 2>/dev/null)
if [[ "$B" =~ ^[A-Za-z0-9._/-]{1,255}$ ]]; then echo "DEFAULT $B"; else echo "DEFAULT_FAIL"; fi`
const IDL = { type: 'object', properties: { lines: STRS }, required: ['lines'] }
const ID_OK = /^ID (\S+) ok ([A-Za-z0-9.-]+)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+) scheme=(https|http|git|ssh|scp) user=((?:[A-Za-z0-9_][A-Za-z0-9_.-]*)?) port=([0-9]{0,5})$/
const ID_FAIL = /^ID (\S+) fail scheme=([a-z0-9+.-]+) host_ok=([01]) reason=([a-z_]+)$/
function idOf(lines, role) {
  const l = lines.find(x => String(x).startsWith(`ID ${role} `))
  if (!l) return { fail: `no ${role} identity line` }
  const ok = String(l).match(ID_OK)
  if (ok && ok[1] === role && HOST_RE.test(ok[2]) && ![ok[3], ok[4]].some(n => !NAME_RE.test(n) || n === '.' || n === '..')) {
    // host / owner / repo are case-insensitive (DNS, GitHub): lowercased ONLY for comparisons and the --repo / --hostname /
    // API-path arguments (lc*); no other transformation. Branches and SHAs are always compared exactly.
    return { host: ok[2], owner: ok[3], repo: ok[4], slug: `${ok[3]}/${ok[4]}`, arg: `${ok[2]}/${ok[3]}/${ok[4]}`.toLowerCase(), lcHost: ok[2].toLowerCase(), lcOwner: ok[3].toLowerCase(), lcRepo: ok[4].toLowerCase(), scheme: ok[5], user: ok[6], port: ok[7] }
  }
  const f = String(l).match(ID_FAIL)
  return { fail: f ? `scheme ${f[2]}, host ${f[3] === '1' ? 'valid' : 'invalid'}, reason ${f[4]}` : `unrecognized ${role} identity line` }
}
const sameId = (x, y) => x.arg === y.arg // host/owner/repo case-insensitive (already lowercased in arg); nothing else folded
// the gh rule every dispatch on the ship / PATCH paths gets (no bare gh anywhere)
const ghRule = rid => `Run every gh command as ${GHX} (never a bare gh): gh pr / run / release / workflow subcommands with --repo '${rid.arg}'; gh repo view with the repository positional ('${rid.arg}', never --repo); gh api with --hostname '${rid.host}' and repos/${rid.slug}/... paths (never --repo). Run every gh and every network git command (fetch, pull, push, ls-remote) with its stderr redirected to a private temp file (2>file) and report only an error code (http_404, http_401, http_403, http_5xx, network, auth or other), never tool stderr, which can carry URLs and credentials.`
// -> { arg, slug, host, owner, repo } or { why } (BLOCK)
async function repoIdentity(tag, ph, known) {
  const r = await ask(`Rote repository identity for ${UNIT} (${tag}). Write the block below verbatim to a temp file with a quoted heredoc and run it with: R=${shq(REPO)} L=${shq(LANE)} bash <file> (then delete the file). It prints only parsed identities and reason codes, never a URL. lines = its stdout lines, verbatim and in order. Run no other command: never read, print or quote a git remote URL yourself.
${ID_SH}${known ? `\n${DEFAULT_SH.replace('@X@', shq(known))}` : ''}`, { label: `repo identity (${tag})`, phase: ph, model: 'haiku', effort: 'low', schema: IDL })
  if (!r || !Array.isArray(r.lines)) return { why: 'repository identity did not report' }
  const lines = r.lines.map(String)
  const a = idOf(lines, 'repo'), b = idOf(lines, 'lane')
  if (a.fail) return { why: `the run repository's origin remote was rejected (${a.fail})` }
  if (b.fail) return { why: `the lane's origin remote was rejected (${b.fail})` }
  if (!sameId(a, b)) return { why: `the lane fetches from ${b.arg}, not the run repository ${a.arg}` }
  const nl = lines.find(x => /^PUSH_N \d+$/.test(x))
  const n = nl ? Number(nl.slice(7)) : -1
  if (n < 0) return { why: 'the push URL count was not reported' }
  if (n === 0) return { why: 'the lane origin has no resolvable push URL' }
  for (let i = 1; i <= n; i++) { // every entry, verbatim (an empty / whitespace entry is a fail line, never dropped)
    const c = idOf(lines, `push${i}`)
    if (c.fail) return { why: `the lane's push URL #${i} was rejected (${c.fail})` }
    if (!sameId(c, b)) return { why: `the lane's push URL #${i} targets ${c.arg}, not ${b.arg} (pushurl / pushInsteadOf redirect)` }
    if (!['https', 'ssh', 'scp'].includes(c.scheme)) return { why: `the lane's push URL #${i} uses ${c.scheme}; pushes go over https or ssh only` }
  }
  if (n !== 1) return { why: `the lane origin has ${n} effective push URLs; exactly one is supported` }
  // lowercase forms only: they feed the comparisons and the --repo / --hostname / repos/<owner>/<repo> arguments
  const base_branch = (lines.map(x => x.match(/^DEFAULT (\S+)$/)).find(Boolean) || [])[1] || ''
  if (known && !branchOk(base_branch)) return { why: `the default branch of ${known} could not be read` }
  return { base_branch, arg: b.arg, slug: `${b.lcOwner}/${b.lcRepo}`, host: b.lcHost, owner: b.lcOwner, repo: b.lcRepo }
}
const LINE = { type: 'object', properties: { line: STR }, required: ['line'] }
// "SETUP recorded_pr= recorded_branch= state= cross= head_repo= head_ref= head= remote_head= reason=" -> object or null
function setupLine(r) {
  const l = String((r && r.line) || '')
  if (!/^SETUP( [a-z_]+=[A-Za-z0-9._\/:-]*)+$/.test(l)) return null
  const kv = Object.fromEntries(l.slice(6).split(' ').map(x => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]))
  if (!kv.reason) return null
  return { recorded_pr: Number(kv.recorded_pr || 0), recorded_branch: kv.recorded_branch === 'none' ? '' : kv.recorded_branch || '', state: kv.state || '', cross_repo: kv.cross === 'false' ? false : kv.cross === 'true' ? true : null, head_repo: kv.head_repo || '', head_ref: kv.head_ref || '', head: kv.head || '', remote_head: kv.remote_head || '', reason: kv.reason }
}

// v1.8 decision D-E: late gate-born follow-ups (ship-delta / PATCH-delta P2s) append to hardening.json. false = not written.
async function appendHardening(tag, prefix, items) {
  if (!items.length) return true
  const want = items.map((_, i) => `${prefix}${i + 1}`)
  const p = `Append ${UNIT} ${tag} follow-ups (rote: write exactly the content given; edit ONLY these two files). 1) ${RUN}/hardening.json: a JSON array (create [] if missing; write a temp file and mv it over; keep every existing entry); append one object per item {id, source_unit: ${J(UNIT)}, finding, severity, files, owner_tier} with exactly these ids in the order given: ${J(want)}. 2) ${RUN}/deferred-ledger.md: append a "### ${UNIT} ${tag}" subsection with one row per item, same ids. Items: ${J(items)}. Return the ids you wrote, one per line.`
  const c = await callChain(`${UNIT} ${tag} hardening rows`, ['haiku', 'sonnet'], p, { label: `${UNIT} ${tag} hardening rows`, phase: curPhase, effort: 'low' })
  return !!c.r && keepIds(c.r, want)
}
// The ledger ids this unit wrote (they go into the publish packet). true only when the writer named every id it owed.
const ledgerIds = []
function keepIds(text, want) {
  const got = String(text || '').split(/[\s,;|`"'()[\]]+/)
  if (want.some(id => !got.includes(id))) return false
  got.filter(id => id.startsWith(`${LID}-`) && /^[A-Za-z0-9-]{1,80}$/.test(id) && !ledgerIds.includes(id)).forEach(id => ledgerIds.push(id))
  return true
}
const p2Items = (r, owner) => arr(r && r.p2).map(f => ({ finding: String(f), files: [], severity: 'P2', owner_tier: (byId[owner] && tierOf(byId[owner])) || 'T1' }))

// ruling R9: the guard scan before ANY packet. gstack-lane scan reads every commit in base..HEAD (merges against each
// parent, amends included) for credential-shaped paths; it cannot stage, commit or reset. `cmpSha` = the reviewed head.
// Only its complete clean answer FOR THIS HEAD AND BASE counts: a missing or different line is a failed scan.
async function prePushGuard(tag, base, cmpSha, reviewedTree, bodyFile) {
  const p = `Secret guard for ${UNIT} (${tag}; read-only and rote: run the commands, copy their output, change nothing). 1) Run ${GL} scan --cwd ${LANE} --base ${base} and capture its stdout and exit status: exit_code = that status; lines = every stdout line, verbatim. 2) head = git -C ${LANE} rev-parse HEAD (full SHA). 3) files_since = git -C ${LANE} diff --name-only ${cmpSha}..HEAD. 4) reviewed_tree = git -C ${LANE} rev-parse '${cmpSha}^{tree}'. 5) body_blob = git hash-object --no-filters ${shq(bodyFile)} ("" when it fails).${reviewedTree ? ` 6) tree_delta = git -C ${LANE} diff --name-only ${reviewedTree} HEAD (the saved reviewed tree vs the head to publish; [] when equal).` : ''} Return the envelope.`
  const g = await ask(p, { label: `${tag} guard scan`, phase: curPhase, model: 'haiku', effort: 'low', schema: GUARD })
  if (g && Number.isInteger(g.exit_code) && g.exit_code !== 0) return { ok: false, why: `guard refused (exit ${g.exit_code}): ${arr(g.lines).join(' | ') || 'no detail'}`, g }
  if (!g || g.exit_code !== 0 || !SHA_RE.test(String(g.head || '')) || !Array.isArray(g.files_since) || (reviewedTree && !Array.isArray(g.tree_delta))) return { ok: false, why: 'guard scan did not report (no evidence)' }
  const gb = badPaths(g, ['files_since', 'tree_delta'], `${tag} guard scan`)
  if (gb) return { ok: false, why: gb }
  const lines = arr(g.lines).map(l => String(l).trim())
  const lacks = ['scan=clean', `scanned_head=${g.head}`, `base_sha=${base}`].filter(l => !lines.includes(l))
  if (lacks.length || !lines.some(l => /^commits=[1-9]\d*$/.test(l))) return { ok: false, why: `guard scan is not a clean scan of this head and base (missing: ${lacks.concat(lines.some(l => /^commits=[1-9]\d*$/.test(l)) ? [] : ['commits=<n>']).join(', ')})`, g }
  if (!TREE_RE.test(String(g.reviewed_tree || ''))) return { ok: false, why: 'the reviewed tree could not be read', g }
  if (!TREE_RE.test(String(g.body_blob || ''))) return { ok: false, why: `the PR body file ${bodyFile} is missing or unreadable`, g }
  return { ok: true, g }
}

// ---------- publish packet (READY_TO_PUBLISH) -----------------------------------------------------------
const TREE_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/
// The PR text goes to a file in the run directory, named after the reviewed head so that a file left by an earlier
// attempt never stands in for this one (the guard step then reads its blob id itself).
const bodyPath = sha => `${RUN}/publish/${UNIT_DIR}-${sha.slice(0, 12)}-pr-body.md`
async function prBody(tag, file, chain, effort, what) {
  const c = await callChain(`${UNIT} ${tag} PR body`, chain, `Write the PR text for ship-unit ${UNIT} (${tag}) to the file ${file} (mkdir -p its directory; replace the file if it exists). Create or change no other file, make no commit, and contact no remote: the orchestrator session publishes later. Read the change first (git -C ${LANE} log and diff of ${BASE}..HEAD, the CHANGELOG entry, the briefs) and state only what the code does. ${what} Return the envelope: status WRITTEN only when the file is complete, else BLOCKED with notes; title = one plain-text line of at most 120 characters in the repository's own PR title style.`, { label: `${UNIT} ${tag} PR body`, phase: 'Ship', effort, schema: BODY })
  if (!c.r) return { why: `PR body not written (${c.class})`, class: c.class }
  if (c.r.status !== 'WRITTEN') return { why: `PR body not written: ${c.r.notes || 'no reason given'}`.slice(0, 300), class: 'error' }
  const title = String(c.r.title || '').trim()
  if (!title || title.length > 200 || /[\x00-\x1f\x7f]/.test(title)) return { why: 'the PR title is missing, too long or not one line', class: 'error' }
  return { title }
}
// The values the session pastes into commands. All but the title are allowlisted plain words (no quote, space, $ or
// backtick can occur): repo by HOST_RE / NAME_RE (host and slug are exactly its parts), branch and base_branch by branchOk, base and head by SHA_RE, lane and the body file by
// SAFE_PATH. They were validated on intake; this is the last look at what really goes into the packet.
const plainWords = pk => ['repo', 'branch', 'base', 'head', 'lane', 'pr_body_file'].every(k => typeof pk[k] === 'string') && pk.repo.split('/').length === 3 && pk.repo.split('/').every((x, i) => (i ? NAME_RE : HOST_RE).test(x) && !x.startsWith('-')) && pk.repo === `${pk.host}/${pk.slug}` && branchOk(pk.branch) && branchOk(String(pk.base_branch || '')) && SHA_RE.test(pk.base) && SHA_RE.test(pk.head) && SAFE_PATH.test(pk.lane) && SAFE_PATH.test(pk.pr_body_file)
// Everything the orchestrator session needs to publish, from validated values only. The title is free text written by an
// agent, so it also comes as pr_title_sh, one single-quoted shell word: pasted as is, nothing in it is evaluated. record_pr is the complete
// gstack-autobuilder-ops state request; the session fills in the PR number (0 = not published, which PATCH refuses).
function packetOf(rid, head, body, file, blob, o) {
  const pk = Object.assign({ repo: rid.arg, host: rid.host, slug: rid.slug, lane: LANE, branch: BR, head, base: BASE }, o, { ledger_ids: ledgerIds.slice(), pr_title: body.title, pr_title_sh: shq(body.title), pr_body_file: file, pr_body_blob: blob })
  const ok = plainWords(pk) && scrubText(pk.pr_title_sh) === pk.pr_title_sh && TREE_RE.test(String(pk.reviewed_tree)) && has(pk.verdict) && has(pk.members) && Array.isArray(pk.rounds) && Array.isArray(pk.known_issues)
  if (!ok) return null
  pk.record_pr = { runDir: RUN, lane: LANE, unit: UNIT, flow, phase: `Ship: PR #${pk.pr || '<n>'}`, round, base: BASE, decisions: [], extra: { prs: { [UNIT_DIR]: { pr: pk.pr || 0, branch: BR, head, repo: rid.arg } } } }
  return pk
}
// The push URLs are read again (URL-blind) as the last step: a redirect set up since the first check must not reach the
// session that pushes. The same step reads the default branch, the base of the PR.
async function sameRepo(tag, rid) {
  const again = await repoIdentity(`${tag} pre-publish`, 'Ship', rid.arg)
  if (again.why) return { why: `pre-publish identity check: ${again.why}` }
  return again.arg === rid.arg ? again : { why: `pre-publish identity check: the lane now pushes to ${again.arg}, not ${rid.arg}` }
}

// ---------- gate loop (retro items 1, 2, 3, 4, 5, 9; v1.8 D-B, D-E) -----------------------------------
async function gateLoop() {
  let maxR = flow === 'LITE' ? 1 : MAXR
  let autoFourthUsed = false
  let prev = ''
  const last = {}
  let rerun = new Set()
  let seatCScope = 'full'
  let fixMutants = []
  let forceFullMut = false
  let dockerEverRan = false
  let mutFullDone = false
  let invalidPrev = []
  const owed = new Set() // seats with an unresolved INVALID in this gate: only a PRESENT result clears it
  let frozenSha = '' // set for an INVALID re-run: that round must review exactly this SHA (no commit, no HEAD move)
  const deferred = []
  const briefMutants = has(A.prebuilt) || Object.values(refreshTasks).some(t => arr(t.mutation_targets).length > 0)
  const up = x => String(x || '').toUpperCase()

  // ruling R3: INVALID seat evidence is resolved (re-run clean) BEFORE any round-cap / shipOpenP1 / DEGRADED path:
  // a round that must re-run an INVALID seat extends the cap by one instead of reaching it.
  // Every INVALID re-run is an EXTRA review at the same SHA, outside the full-round budget: the cap grows by one each time.
  let invalidExtra = 0
  function extendForInvalid(inv, why) {
    if (!inv.length) return
    maxR += 1; invalidExtra += 1
    rounds.push({ invalid_rerun_round: round + 1, seats: inv.join(','), why, counts_as_round: false })
    say(`${UNIT}: round ${round + 1} re-runs INVALID ${inv.join(', ')} (${why}); it does not count against the round cap`)
  }

  // P1 path: LITE -> FULL, round cap / automatic 4th, owner-routed fix, then only failed + invalidated members re-run
  async function onP1(cons, gs, invalidated, why, inv) {
    const keptP1 = arr(cons.p1).length
    if (flow === 'LITE') { upgrade(`kept [P1] (${why}) in round ${round}`, round); maxR = Math.max(maxR, MAXR + invalidExtra) }
    if (round >= maxR && arr(inv).length) extendForInvalid(arr(inv), 'kept [P1] with an INVALID seat')
    else if (round >= maxR) {
      const p1Fixes = arr(cons.fixes).filter(f => f.severity === 'P1')
      if (AUTO4 && !autoFourthUsed && cons.new_p1 && p1Fixes.length) {
        autoFourthUsed = true
        maxR += 1
        rounds.push({ auto_extra_round: maxR, why: `round ${round} found a NEW [P1] with an in-scope fix` })
        say(`${UNIT}: automatic round ${maxR} (round ${round} found a new [P1] with an in-scope fix)`)
      } else if (has(A.shipOpenP1)) return { result: { verdict: 'FAIL', cons, deferred, shippedOpen: true, gatedSha: gs.reviewed_sha } }
      else return { result: { stop: { stopped: `gate FAIL: ${keptP1} kept [P1] after ${round - invalidExtra} full round(s)${invalidExtra ? ` (+${invalidExtra} INVALID re-run(s), not counted)` : ''}`, final: cons, decision: `${UNIT}: gate FAIL after ${round - invalidExtra} full rounds with ${keptP1} kept [P1]: another round, ship open (shipOpenP1), or re-plan?` } } }
    }
    enter('Fix')
    await writeState(`Fix r${round}`)
    const fx = await fixPass(arr(cons.fixes), `r${round}`, `${R}/gate-${U}-r${round}-consolidated.md`, 'Fix')
    if (fx.stop) return { result: { stop: fx.stop } }
    const failed = ['seat_c', 'seat_x', 'docker', 'mutation'].filter(n => last[n] && ['FAIL', 'INVALID'].includes(up(last[n].env.verdict)))
    rerun = new Set(failed.concat(arr(invalidated)).concat(arr(inv)))
    seatCScope = 'full'
    if (!rerun.has('seat_c') && !rerun.has('seat_x')) { rerun.add('seat_c'); seatCScope = 'delta' } // the fix code still gets one Claude look
    if (!dockerEverRan && flow === 'FULL') rerun.add('docker') // an upgraded LITE owes FULL's Docker run
    if (!mutFullDone && flow === 'FULL') { rerun.add('mutation'); forceFullMut = true }
    fixMutants = uniq(arr(cons.fixes).flatMap(f => arr(f.mutants)))
    prev = gs.reviewed_sha
    return { next: true }
  }

  for (;;) {
    round++
    enter('Gate')
    await writeState(`Gate r${round}`)
    const gsLabel = `r${round} gate start`, prevAtStart = prev
    // ruling R9 / the skill's step c: commit through the helper's secret guard first (a no-op on a clean tree); it also
    // scans every commit in BASE..HEAD (raw merges and amends included) before anything is reviewed or published.
    const gs = await ask(`Gate start for ${UNIT}, round ${round} (rote: run the commands, report their output). 0) ${frozenSha ? `This round re-runs an INVALID seat at the frozen SHA ${frozenSha}: do NOT commit anything. If git -C ${LANE} status --porcelain is not empty, guard_exit = 2 and guard_lines = ["dirty: " + the first 5 paths], stop here and return the envelope with reviewed_sha "" and empty lists; else guard_exit = 0 and guard_lines = [].` : `Run ${GL} commit --cwd ${LANE} --base ${BASE} -m "wip(${UNIT}): gate round ${round}" and capture its stdout and exit status: guard_exit = that status; guard_lines = every stdout line starting with secret_path=, filter_path=, control_changed=, no_changes= or result_sha=. On a non-zero guard_exit stop here and return the envelope with reviewed_sha "" and empty lists.`} 1) mkdir -p ${GATES}; if ${RULINGS} does not exist, write [] to it (never overwrite an existing register). 2) reviewed_sha = git -C ${LANE} rev-parse HEAD (full SHA). 3) files_since_base = git -C ${LANE} diff --name-only ${BASE}...<reviewed_sha>. 4) files_since_prev = ${prev ? `git -C ${LANE} diff --name-only ${prev}..<reviewed_sha>` : 'the same list as files_since_base'}. 5) rulings = the number of entries in ${RULINGS}. Return the envelope.`, { label: gsLabel, phase: 'Gate', model: 'haiku', effort: 'low', schema: GS })
    if (gs && frozenSha && Number(gs.guard_exit) !== 0) return { stop: { stopped: `BLOCKED: the INVALID re-run of round ${round} found a dirty lane (${arr(gs.guard_lines).join(' | ')}); it must review the frozen SHA ${frozenSha} unchanged`, failure_class: 'error' } }
    if (gs && Number(gs.guard_exit) !== 0) return { stop: { stopped: `BLOCKED: secret guard refused the unit's commits at gate round ${round} (exit ${gs.guard_exit}): ${arr(gs.guard_lines).join(' | ') || 'no detail'}`, failure_class: 'guard', decision: `${UNIT}: credential-shaped or filtered path(s) in the unit's commits; remove them from history before the gate` } }
    if (!gs || !SHA_RE.test(String(gs.reviewed_sha || '')) || !Array.isArray(gs.files_since_base) || !Array.isArray(gs.files_since_prev)) {
      const cls = gs ? 'error' : await classify('haiku', gsLabel, 'Gate')
      return { stop: { stopped: `BLOCKED: gate start failed in round ${round} (${cls})`, failure_class: cls } }
    }
    const gsb = badPaths(gs, ['files_since_base', 'files_since_prev'], `gate start of round ${round}`)
    if (gsb) return { stop: { stopped: `BLOCKED: ${gsb}`, failure_class: 'error' } }
    if (frozenSha && gs.reviewed_sha !== frozenSha) return { stop: { stopped: `BLOCKED: the INVALID re-run of round ${round} is at ${gs.reviewed_sha}, not the frozen SHA ${frozenSha} (HEAD moved); the unresolved review must be re-run on the same code`, failure_class: 'error' } }
    if (movedOn(gs.reviewed_sha)) return { stop: { stopped: `BLOCKED: gate round ${round}: ${movedOn(gs.reviewed_sha)}`, failure_class: 'check' } }
    frozenSha = ''
    const sinceBase = arr(gs.files_since_base)
    const delta = round === 1 ? sinceBase : arr(gs.files_since_prev)
    const deltaRange = round === 1 || !prevAtStart ? `${BASE}...${gs.reviewed_sha}` : `${prevAtStart}..${gs.reviewed_sha}`
    const sched = round === 1
      ? { seat_c: true, seat_x: true, docker: flow === 'FULL' || GATE_CLASS === 'critical' || touches(sinceBase, DOCKER_RES).length > 0, mutation: true }
      : { seat_c: rerun.has('seat_c'), seat_x: rerun.has('seat_x'), docker: rerun.has('docker') || touches(delta, DOCKER_RES).length > 0, mutation: rerun.has('mutation') || fixMutants.length > 0 || (briefMutants && delta.length > 0) }
    const mutMode = (round === 1 && flow === 'FULL') || forceFullMut ? 'full' : (round === 1 ? 'brief' : 'scoped')
    const scopeNow = round === 1 ? 'full' : seatCScope

    const names = [], thunks = []
    if (sched.seat_c) { names.push('seat_c'); thunks.push(() => seatC(round, scopeNow, gs, prev)) }
    // before Seat X: a resume with a new gateAttempt re-runs what was dispatched after it
    if (sched.mutation) { names.push('mutation'); thunks.push(() => mutationMember(round, gs, mutMode, fixMutants, delta, deltaRange)) }
    if (sched.seat_x) { names.push('seat_x'); thunks.push(() => seatX(round, gs)) }
    if (sched.docker) { names.push('docker'); thunks.push(() => dockerMember(round, gs)) }
    const got = await parallel(thunks)
    const envs = {}
    names.forEach((n, i) => { envs[n] = got[i] || { member: n, status: 'ABSENT', verdict: 'ABSENT', class: 'error', notes: 'member returned nothing' } })
    if (envs.docker && up(envs.docker.status) === 'PRESENT') dockerEverRan = true

    // ruling R1 + v1.8 decision D-B: Seat X ABSENT. A critical gate always waits for Astra (never Sol, never CLEAN);
    // an ordinary gate waits on an Astra quota/cooling unless the operator's policy accepts DEGRADED (acceptDegraded).
    if (envs.seat_x && up(envs.seat_x.status) === 'ABSENT') {
      const sx = envs.seat_x, cls = sx.class || 'error', cooling = cls === 'quota'
      const resume = `${sx.reset_at || 'the l3 reset (next_probe_at in lanes.json)'} + 2 min (resumeFromRunId)`
      if (GATE_CLASS === 'critical') {
        return { stop: { stopped: `BLOCKED: critical gate requires ${SEATX}; Seat X ABSENT (${cls})`, failure_class: cls, wait_until: cooling ? (sx.reset_at || '') : '', seat_x: sx, decision: cls === 'disabled' ? `${UNIT}: critical gate needs Seat X but codex_reviews is off: re-enable it, or stop?` : `${UNIT}: critical gate waits for ${SEATX}; schedule the auto-resume at ${resume} with gateAttempt incremented` } }
      }
      if (cooling && !has(A.acceptDegraded)) {
        return { stop: { stopped: `BLOCKED: Seat X ${SEATX} ABSENT on quota/cooling; the gate waits for the reset (Sol cannot run on a cooling L3)`, failure_class: 'quota', wait_until: sx.reset_at || '', seat_x: sx, decision: `${UNIT}: Seat X waits for ${SEATX}; schedule the auto-resume at ${resume} with gateAttempt incremented, or accept DEGRADED (acceptDegraded)` } }
      }
    }
    if (envs.seat_c && envs.seat_x && up(envs.seat_c.status) === 'ABSENT' && up(envs.seat_x.status) === 'ABSENT') {
      return { stop: { stopped: `BLOCKED: both gate seats ABSENT in round ${round} (seat C ${envs.seat_c.class || 'error'}, seat X ${envs.seat_x.class || 'error'}); a member failure, not a gate verdict`, failure_class: envs.seat_x.class || envs.seat_c.class || 'error', wait_until: envs.seat_x.reset_at || '' } }
    }

    if (envs.mutation && up(envs.mutation.verdict) === 'SKIPPED') delete envs.mutation // nothing to probe: no member this round
    if (envs.mutation && mutMode === 'full' && up(envs.mutation.status) === 'PRESENT') mutFullDone = true
    forceFullMut = false
    // INVALID is sticky within the gate (rulings R3/R4): a later ABSENT for the same seat (a retry, a substitute, a quota)
    // never overwrites it, so invalidPrev catches INVALID -> ABSENT and DEGRADED acceptance stays unreachable
    for (const n of ['seat_c', 'seat_x']) {
      if (!envs[n]) continue
      const s = up(envs[n].status)
      if (s === 'INVALID' || !['PRESENT', 'ABSENT'].includes(s)) owed.add(n)
      else if (s === 'PRESENT') owed.delete(n)
      else if (owed.has(n)) envs[n] = Object.assign({}, envs[n], { status: 'INVALID', verdict: 'INVALID', notes: `${n} ABSENT (${envs[n].class || 'unknown'}) after an earlier INVALID in this gate: the INVALID stays unresolved` })
    }
    for (const n of Object.keys(envs)) last[n] = { env: envs[n], round }
    const carried = Object.keys(last).filter(n => !envs[n]).map(n => ({ member: n, from_round: last[n].round, verdict: last[n].env.verdict, report: last[n].env.report || '', note: 'not re-run: its evidence is unaffected by the fix delta' }))

    // retro-2026-10-19 item 2: the consolidator reads, then writes, the rulings register
    const consP = `Consolidate the ${UNIT} gate, round ${round} (flow ${flow}, gate class ${GATE_CLASS}). Envelopes this round: ${J(envs)}. Carried members (not re-run; their range is unaffected): ${J(carried)}. Read every report they name (Seat X's review text is at its report path; trust the text over any summary). A member with status INVALID or ABSENT supplies no evidence either way.
RULINGS REGISTER ${RULINGS}: read it FIRST. A claim already in it is not re-verified; a member re-raising it without a new fact is recorded as "re-raise" and counts as PASS for that claim. Verify every NEW claimed [P1] in code (${LANE}, RANGE ${BASE}...${gs.reviewed_sha}); keep it or downgrade it with a code-cited reason. Fail-closed. Apply ${SECF} A Docker failure or a concurrency-suite flake is [P1]. CHANGELOG and docs prose is never [P1]. Then rewrite the register (temp file + mv; JSON array; keep every existing entry) adding one entry per claim adjudicated this round: {claim_id (short hash of file + one-line gist), disposition (kept-P1 | downgraded-P2 | refuted | deferred-to <id> | out-of-scope | re-raise), reason (one sentence, code-cited), round: ${round}, member}.
Verdict rules (the script re-checks them): CLEAN = Seat C and Seat X both PRESENT with completed reviews and zero kept [P1]; DEGRADED = zero kept [P1] but a seat, or a scheduled Docker/mutation check, ABSENT (never CLEAN); FAIL = any kept [P1] (p1 MUST then list them); BLOCKED = the gate cannot be decided (say why in members). P2 fix-now items never block CLEAN and never trigger a full round.
p1 = every kept [P1] still unfixed at ${gs.reviewed_sha}, including ones kept in earlier rounds. fixes = every kept [P1] (severity P1) plus cheap in-scope P2 fix-now items (severity P2), each with owner in ${J(OWNERS)}, the mutants to re-run to verify it, its files, and checks = the named checks that verify it ({name, command, concurrency}: the targeted tests; typecheck and lint are added anyway). ${CHECK_RULE} deferred_p2 = the remaining P2s {finding, files, owner, target, cost_if_wrong}. invalidates = members whose evidence the P1 fixes will invalidate beyond the FAILed ones. member_downgrades = each Docker or mutation FAIL you did NOT keep as a [P1], with its code-cited reason. new_p1 = true when a kept [P1] was not raised in any earlier round. members_present = per seat PRESENT|ABSENT|INVALID, per check PASS|FAIL|SKIPPED|ABSENT. Write ${R}/gate-${U}-r${round}-consolidated.md. Return the envelope.`
    const c = await callChain(`r${round} consolidate`, synChain(synFirst(A.synConsFrom || 99, round)), consP, { label: `r${round} consolidate`, phase: 'Gate', effort: 'high', schema: CONS })
    if (!c.r) return { stop: { stopped: `BLOCKED: consolidator failed in round ${round} (${c.class}); a consolidator failure, not a gate verdict`, failure_class: c.class } }
    const cons = c.r
    if (has(A.extraFixes) && round === A.extraFixRound) cons.fixes = arr(cons.fixes).concat(arr(A.extraFixes).map(f => Object.assign({ severity: 'P2', checks: [] }, f, { ordered: true })))
    deferred.push(...arr(cons.deferred_p2))

    // retro-2026-10-19 item 9: the script, not the consolidator, decides presence and the verdict.
    // Unknown / malformed seat status => INVALID (fail closed); a seat that never ran => ABSENT.
    const seat = n => { const e = last[n] && last[n].env; if (!e) return 'ABSENT'; const s = up(e.status); return ['PRESENT', 'ABSENT', 'INVALID'].includes(s) ? s : 'INVALID' }
    const check = n => { const e = last[n] && last[n].env; if (!e) return 'SKIPPED'; if (up(e.status) !== 'PRESENT' || up(e.verdict) === 'SKIPPED') return 'ABSENT'; return up(e.verdict) === 'PASS' ? 'PASS' : 'FAIL' }
    const mp = { seat_c: seat('seat_c'), seat_x: seat('seat_x'), docker: check('docker'), mutation: check('mutation') }
    cons.members_present = mp
    const keptP1 = arr(cons.p1).length
    const inv = ['seat_c', 'seat_x'].filter(n => mp[n] === 'INVALID')
    const downgraded = arr(cons.member_downgrades).map(d => d.member)
    const checkFail = ['docker', 'mutation'].filter(n => mp[n] === 'FAIL' && !downgraded.includes(n))
    let v, why = ''
    if (cons.verdict === 'BLOCKED') { v = 'BLOCKED'; why = String(cons.members || 'consolidator BLOCKED') }
    else if (cons.verdict === 'FAIL' && !keptP1) { v = 'BLOCKED'; why = 'consolidator inconsistency: verdict FAIL with no kept [P1]' }
    else if (inv.length && GATE_CLASS === 'critical') { v = 'BLOCKED'; why = `${inv.join(', ')} INVALID on a critical gate` }
    else if (inv.some(n => invalidPrev.includes(n))) { v = 'BLOCKED'; why = `${inv.filter(n => invalidPrev.includes(n)).join(', ')} INVALID again after a clean re-run was attempted` }
    else if (inv.length) v = 'RERUN_INVALID' // resolved at the SAME frozen SHA before any fix, cap or DEGRADED path
    else if (keptP1 > 0) v = 'FAIL'
    else if (checkFail.length) { v = 'BLOCKED'; why = `consolidator inconsistency: ${checkFail.join(', ')} FAIL with no kept [P1] and no cited downgrade` }
    else if (mp.seat_c !== 'PRESENT' || mp.seat_x !== 'PRESENT' || mp.docker === 'ABSENT' || mp.mutation === 'ABSENT') v = 'DEGRADED'
    else v = 'CLEAN'
    cons.verdict = v === 'RERUN_INVALID' ? 'BLOCKED' : v
    invalidPrev = inv
    rounds.push({ round, flow, members: Object.keys(envs).map(n => `${n}:${envs[n].verdict}${envs[n].substituted ? ` (${envs[n].substituted})` : ''}`).join(' '), carried: carried.map(x => `${x.member}:${x.verdict}@r${x.from_round}`).join(' '), verdict: v, p1: keptP1, fixes: arr(cons.fixes).length, members_present: mp })

    if (v === 'BLOCKED') return { stop: { stopped: `BLOCKED: gate round ${round}: ${why}; not a gate verdict`, final: cons, failure_class: 'error' } }
    if (v === 'RERUN_INVALID') { // ordinary gate: re-run the INVALID seat clean at the same SHA before anything else;
      // kept [P1]s wait (they stay in the rulings register and the next consolidation keeps them as still unfixed)
      extendForInvalid(inv, keptP1 ? `INVALID seat; ${keptP1} kept [P1] wait for the re-run` : 'INVALID seat, no kept [P1]')
      rerun = new Set(inv); seatCScope = 'full'; fixMutants = []; prev = gs.reviewed_sha; frozenSha = gs.reviewed_sha
      continue
    }
    if (v === 'FAIL') {
      const o = await onP1(cons, gs, cons.invalidates, 'gate', [])
      if (o.result) return o.result
      continue
    }

    // CLEAN or DEGRADED: P2 fix-now -> ONE owner-routed pass + scoped delta review (retro-2026-10-19 item 1)
    const p2 = arr(cons.fixes).filter(f => f.severity !== 'P1')
    if (!p2.length) return { verdict: v, cons, deferred, gatedSha: gs.reviewed_sha }
    enter('Fix')
    await writeState(`Fix r${round} (P2 fix-now)`)
    const fx = await fixPass(p2, `r${round}-p2`, `${R}/gate-${U}-r${round}-consolidated.md`, 'Fix')
    if (fx.stop) return { stop: fx.stop }
    const hf = await headFiles(`r${round}-p2 delta head`, gs.reviewed_sha, 'Fix')
    if (!hf) return { stop: { stopped: `BLOCKED: P2 fix delta inventory unreadable in round ${round}`, failure_class: 'error' } }
    if (hf.bad || movedOn(hf.head)) return { stop: { stopped: `BLOCKED: ${hf.bad || movedOn(hf.head)}`, failure_class: 'error' } }
    const dc = await deltaChecked(`r${round}-p2`, gs.reviewed_sha, hf.head, uniq(p2.flatMap(f => arr(f.mutants))), `the P2 fix-now items of ${R}/gate-${U}-r${round}-consolidated.md`, 'P2 fix-now verification')
    if (dc.outcome === 'FAILED') return { stop: { stopped: `BLOCKED: scoped delta review failed (${dc.class}); a member failure, not a gate verdict`, failure_class: dc.class } }
    rounds.push({ delta_review: `r${round}-p2`, verdict: dc.r.verdict, outcome: dc.outcome, p1: arr(dc.r.p1).length, counts_as_round: false })
    // ruling R4: an incomplete delta review (re-run once already) BLOCKs; it is never a pass and never a [P1]
    if (dc.outcome === 'INCOMPLETE') return { stop: { stopped: `BLOCKED: the P2 scoped delta review of round ${round} was incomplete twice (${dc.r.notes || 'no reason given'}); not a gate verdict`, failure_class: 'error', delta: dc.r } }
    deferred.push(...arr(dc.r.p2).map(f => ({ finding: f, files: [], owner: 'integration' })))
    if (dc.outcome === 'PASS') return { verdict: v, cons, deferred, gatedSha: hf.head, delta: dc.r }
    // a kept [P1] in the fix delta: treat it as this round's P1 result; both seats look again
    const dcons = Object.assign({}, cons, { verdict: 'FAIL', p1: arr(dc.r.p1), fixes: arr(dc.r.fixes).map(f => Object.assign({ checks: [] }, f, { severity: 'P1' })), new_p1: true })
    rounds[rounds.length - 1].verdict = 'FAIL'
    const o = await onP1(dcons, Object.assign({}, gs, { reviewed_sha: hf.head }), ['seat_c', 'seat_x'], 'P2 fix delta', [])
    if (o.result) return o.result
  }
}

// ---------- FULL / LITE unit flow ---------------------------------------------------------------------
// The short refresh needs evidence that nothing moved since the briefs were written: the record in briefsAt names exactly
// BASE, and a receipt shows every brief at its recorded git blob id, in a lane clean at BASE. '' = shown, else why not.
async function briefsMoved() {
  const blob = id => String((A.briefsAt.blobs || {})[id] || '')
  if (A.briefsAt.base !== BASE) return 'the briefs are not recorded as written against the base'
  const bare = IDS.filter(id => !SHA_RE.test(blob(id)))
  if (bare.length) return `no blob id is recorded for ${bare.join(', ')}`
  const spec = IDS.map(id => ({ id: `brief ${id}`, command: `test "$(git hash-object --no-filters ${B}/${id}.md)" = ${blob(id)}` }))
  const w = await ask(`Check whether the briefs of ${UNIT} are unchanged (rote; edit nothing). ${proofText(spec, LANE, 'briefs', 'An entry that fails is a result: do not repeat the run.')} Return the envelope.`, { label: `briefs unchanged ${UNIT}`, phase: 'Refresh', model: 'haiku', effort: 'low', schema: PROOF })
  return receiptGap(w && w.receipt, spec, LANE, BASE)
}
function refreshPrompt(short) {
  const plan = WAVES.map((w, i) => `wave ${i + 1}: ` + w.map(t => `${t.id} [${tierOf(t)}] (${t.impl === 'codex' ? 'Codex' : 'Claude'}: ${routeDesc(t)})`).join(' || ')).join('; then ')
  return `Brief refresh for ship-unit ${UNIT} (flow ${flow}, gate class ${GATE_CLASS}) right before build. Base ${BASE}; lane ${LANE} (branch ${BR} starts at ${BASE}).${opt(A.context, x => ` Unit context: ${x}`)}
For ${BRIEFS}: ${short ? `they were written against exactly ${BASE} and a receipt shows them unchanged since, so do not verify their paths, symbols or facts again and do not edit them. If anything in them is wrong, unclear or contradictory, return status BLOCKED and name it in open_issues (else leave that empty): the full refresh then runs` : `verify every path, anchor, symbol, signature, enum/migration fact and base precondition against the code at ${BASE} (read-only); fix stale items in place (edit only under ${B})`}. Execution plan: ${plan}; the first Claude task of a wave runs in the lane, every other task in its own gstack-lane worktree, and each wave's worktree branches merge into the lane before the next wave. ${short ? 'Check that' : 'Make'} the briefs agree (bases, who commits, reports at ${R}/<id>-report.md). Confirm tasks in the same wave are file-disjoint (name overlaps + hunk placement). For each task list its NAMED CHECKS (every command the brief requires to pass: typecheck, lint, named tests — name + command) with its scope: targeted, or full_suite when the command runs the whole test suite (Integrate runs that once for the unit; leave the brief's wording alone). ${CHECK_RULE} Turn a brief's command into that form. project: ${PROJECT_ASK}, in the same form. Also list each task's mutation targets (the P1 set under ${SECF}). Baseline at ${BASE}: GREEN when typecheck passes and the tests the briefs name that already exist there pass. Do not run the full suite for it: CI on ${BASE} is the wider evidence (when you can read its result, say it in open_issues only if it is red).${PRIV(`${DB}_ref`, LANE)} Write ${R}/${U}-brief-refresh.md. Return the envelope (status READY or BLOCKED; disjoint; baseline; tasks[] with named_checks and mutation_targets; project).`
}

async function runWave(wi) {
  const wave = WAVES[wi]
  let laneTaken = false
  const placed = wave.map(t => {
    const inLane = t.impl === 'claude' && !laneTaken
    if (inLane) laneTaken = true
    return { t, inLane, wtTask: inLane ? '' : safe(`${U}-${t.id}`) }
  })
  const wtTasks = placed.filter(p => !p.inLane).map(p => p.wtTask)
  const wbLabel = `wave ${wi + 1} base`
  const wkey = `${UNIT_DIR}/w${wi + 1}`
  // Resume safety: the trusted task base is the wave base the SCRIPT recorded in ${RUN}/state.json (wave_bases), never a
  // value re-read from the run tree's worktree metadata or from any file inside a task worktree.
  const wb = await ask(`Prepare wave ${wi + 1} of ${UNIT} (rote). 1) If branch ${BR} does not exist: git -C ${LANE} status --porcelain must be empty (else return head "DIRTY"); git -C ${LANE} switch -c ${BR} ${BASE}. If it exists it must be checked out in ${LANE}. 2) FROM: if ${RUN}/state.json has wave_bases[${J(wkey)}] (jq -r --arg k ${J(wkey)} '.wave_bases[$k] // empty' ${RUN}/state.json), this is a resumed wave: FROM = that value, and it must be an ancestor of HEAD (git -C ${LANE} merge-base --is-ancestor <FROM> HEAD; else return head "BASE_MISMATCH"); otherwise FROM=$(git -C ${LANE} rev-parse HEAD). 3) ${wtTasks.length ? `For each task in ${J(wtTasks)}: if ${RUN}/wt/<task> already exists (a resumed run) reuse it as is; otherwise ${GL} worktree add --run-dir ${RUN} --task <task> --base <FROM> --repo ${REPO}. Record base_sha = FROM for every task (never read it from ${RUN}/wt-meta or from any file inside a worktree) and the branch (git -C ${RUN}/wt/<task> rev-parse --abbrev-ref HEAD).` : 'No task worktrees this wave: worktrees=[].'} Return the envelope (head = FROM, full SHA; worktrees[] {task, path, branch, base_sha}).`, { label: wbLabel, phase: 'Build', model: 'haiku', effort: 'low', schema: WB })
  if (!wb || !SHA_RE.test(String(wb.head || ''))) return { stop: { stopped: `BLOCKED: wave ${wi + 1} base not prepared (${wb ? wb.head : await classify('haiku', wbLabel, 'Build')})` } }
  const FROM = wb.head
  const wtInfo = Object.fromEntries(arr(wb.worktrees).map(w => [w.task, w]))
  const missingWt = wtTasks.filter(x => !wtInfo[x] || !wtInfo[x].path)
  if (missingWt.length) return { stop: { stopped: `BLOCKED: wave ${wi + 1} worktrees missing: ${missingWt.join(', ')}` } }
  const badBase = wtTasks.filter(x => wtInfo[x].base_sha !== FROM)
  if (badBase.length) return { stop: { stopped: `BLOCKED: wave ${wi + 1} task base mismatch (${badBase.join(', ')} not based on the recorded wave base ${FROM})` } }
  if (!(await writeState(`Build wave ${wi + 1}`, [], { wave_bases: { [wkey]: FROM } }))) return { stop: { stopped: `BLOCKED: wave ${wi + 1} base not recorded in state.json (resume would lose the trusted task base)` } }

  const results = await parallel(placed.map(p => async () => {
    const t = p.t
    // where.base is the script's own FROM (trusted), never the agent-reported value
    const where = p.inLane ? { kind: 'lane', cwd: LANE } : { kind: 'task', cwd: wtInfo[p.wtTask].path, task: p.wtTask, base: FROM }
    const named = namedChecks(t.id).map(c => ({ name: c.name, command: fill(c.command, `${DB}_${slug(t.id)}`, where.cwd) }))
    const job = { id: t.id, tier: tierOf(t), named, report: `${R}/${t.id}-report.md`, text: `Implement task ${t.id} (${UNIT}, tier ${tierOf(t)}) exactly per ${B}/${t.id}.md${has(A.prebuilt) ? '' : ` (refreshed: ${R}/${U}-brief-refresh.md)`}. Named checks: ${J(named)}.${opt(t.note, n => ' ' + n)}` }
    return runChain(job, where, FROM, implChain(t), 'Build') // the skill's routing table, tier guard first
  }))
  const built = {}
  placed.forEach((p, i) => { built[p.t.id] = results[i] })
  const bad = placed.filter((p, i) => !isDone(results[i])).map(p => p.t.id)
  if (bad.length) return { stop: { stopped: `wave ${wi + 1} not DONE: ${bad.join(', ')}`, built } }
  if (wtTasks.length) {
    const branches = wtTasks.map(x => ({ task: x, branch: wtInfo[x].branch }))
    const base = toSpec(project.checks, DB, LANE, 1), rest = wave.map(t => ({ task: t.id, entries: toSpec(namedChecks(t.id).filter(c => !project.checks.some(x => x.command === c.command)), DB, LANE, 1, `${t.id} `) }))
    const m = await callChain(`merge wave ${wi + 1}`, ['claude-opus-5-6', 'claude-opus-4-8'], `In lane ${LANE} (branch ${BR}), merge these task branches in this order: ${J(branches)} (git -C ${LANE} merge --no-ff <branch> -m "integrate <task> into ${UNIT}" with the trailer "${TRAILER}"); resolve conflicts preserving each brief's intent (${BRIEFS}).${opt(A.mergeNotes, x => ' ' + x)}${PRIV(DB, LANE)} ${BUILD_RULE} Fix only seams; commit seam fixes via ${GL} commit --cwd ${LANE} --base ${BASE} -m "<summary>" (message ending with the trailer line; a secret_path= / filter_path= refusal = status RED with the lines in notes). ${EDIT_NOTE} Remove each merged task worktree: ${GL} worktree rm --run-dir ${RUN} --task <task>. conflicts = the id of every task whose merge had a conflict or needed a seam edit ([] when none; Integrate re-runs all checks). ${proofText(base, LANE, `wave${wi + 1}`, `Before you write the spec, append to that array, in this order, the entries of each task in conflicts and of no other: ${J(rest)}. An array that is still empty = no PROOF RUN. A failed entry that a seam caused: fix it, commit, new PROOF RUN; any other failure = status RED.`)} Return the envelope (status GREEN or RED, head = the commit the receipt is about, conflicts, receipt, notes).`, { label: `merge wave ${wi + 1}`, phase: 'Build', effort: 'high', schema: MERGE })
    if (!m.r || m.r.status !== 'GREEN') return { stop: { stopped: `wave ${wi + 1} merge ${m.r ? 'RED' : `failed (${m.class})`}`, built, merge: m.r, failure_class: m.r ? '' : m.class } }
    const spec = base.concat(rest.filter(x => arr(m.r.conflicts).includes(x.task)).flatMap(x => x.entries))
    const gap = spec.length ? receiptGap(m.r.receipt, spec, LANE, m.r.head) : ''
    if (gap) return { stop: { stopped: `wave ${wi + 1} merge RED: ${gap}`, built, merge: m.r, failure_class: 'check' } }
  }
  return { built }
}

// The skill's mid-milestone meter: the same step-f reading after a wave. null when the meter itself failed.
async function waveMeter(wi) {
  const r = await ask(`Rote size meter for ${UNIT} after wave ${wi + 1}. Run exactly: ${METER} — and return prod_loc and test_loc from its SHIP_METER line (line = that line verbatim). If it prints a "SHIP_METER FAIL" line, or exits non-zero, return prod_loc -1 and test_loc -1 with line = that output.`, { label: `wave ${wi + 1} meter`, phase: 'Build', model: 'haiku', effort: 'low', schema: METERS })
  if (!r || !Number.isFinite(Number(r.prod_loc)) || !Number.isFinite(Number(r.test_loc)) || Number(r.prod_loc) < 0 || Number(r.test_loc) < 0 || /FAIL/.test(String(r.line || ''))) return null
  return { prod: Number(r.prod_loc), test: Number(r.test_loc) }
}

async function shipPhase(g, integ) {
  enter('Ship')
  const cons = g.cons
  // ruling R4: a state.json write failure at the Ship boundary stops BEFORE anything is published
  if (!(await writeState('Ship'))) return finish({ stopped: 'BLOCKED: state.json write failed at the Ship boundary; nothing published', final: cons, failure_class: 'error' })
  const shippedOpen = !!g.shippedOpen
  if (g.verdict === 'DEGRADED' && !has(A.acceptDegraded)) {
    return finish({ stopped: `gate DEGRADED (members_present ${J(cons.members_present)}): /ship needs an operator-accepted record (acceptDegraded)`, final: cons, decision: `${UNIT}: accept the DEGRADED gate and ship, or re-run the missing member?` })
  }
  // shipping open at the round cap with a seat ABSENT is also a DEGRADED gate: it needs acceptDegraded too
  const mpS = cons.members_present || {}
  if (shippedOpen && (mpS.seat_c !== 'PRESENT' || mpS.seat_x !== 'PRESENT') && !has(A.acceptDegraded)) {
    return finish({ stopped: `shipOpenP1 with a seat not PRESENT (members_present ${J(mpS)}): needs an operator-accepted DEGRADED record (acceptDegraded) as well`, final: cons, decision: `${UNIT}: ship open AND accept the missing seat, or re-run it?` })
  }
  const skip = g.verdict === 'CLEAN' || (g.verdict === 'DEGRADED' && has(A.acceptDegraded))

  // ledger + hardening rows (v1.8 decision D-E): rote, content decided by the consolidator
  const seen = new Set(), items = []
  const addItem = (d, sev) => { const k = String(d.finding || ''); if (!k || seen.has(k)) return; seen.add(k); const t = byId[d.owner]; items.push({ finding: k, files: arr(d.files), severity: sev, owner_tier: t ? tierOf(t) : 'T1', ruling: d.ruling || 'deferred by the gate consolidator', target: d.target || '', cost_if_wrong: d.cost_if_wrong || '' }) }
  arr(g.deferred).forEach(d => addItem(d, 'P2'))
  if (shippedOpen) arr(cons.fixes).forEach(f => addItem({ finding: f.item, files: f.files, owner: f.owner, ruling: 'unapplied at the round cap' }, f.severity))
  // every row has an id fixed here: the deferred items first, then the P1s the operator ships open
  const ledgerWant = items.concat(shippedOpen ? arr(cons.p1) : []).map((_, i) => `${LID}-F${i + 1}`)
  const ledgerP = `Append the ${UNIT} gate follow-ups (rote: write exactly the content given; edit ONLY these two files).
1) ${RUN}/deferred-ledger.md: append a "### ${UNIT} ship" subsection (create the file with a "# Deferred ledger" heading if missing); one table row per item with exactly these ids in the order given: ${J(ledgerWant)}: | id | finding | files | severity | ruling | target | cost if wrong |.
2) ${RUN}/hardening.json: a JSON array (create [] if missing; write a temp file and mv it over; keep every existing entry); append one object per item {id, source_unit: ${J(UNIT)}, finding, severity, files, owner_tier} with the same ids.
Items: ${J(items)}${shippedOpen ? `\nThe operator ships with the final gate NOT clean: ${A.shipOpenP1} Also add one row and one hardening entry (severity "P1", ruling "shipped open by that operator decision", target: its upgrade trigger) per kept P1, with the ids that remain in the list: ${J(arr(cons.p1))}` : ''}
Return the ids you wrote, one per line (or "none").`
  const ledger = await callChain(`${UNIT} ledger rows`, ['haiku', 'sonnet'], ledgerP, { label: `${UNIT} ledger + hardening rows`, phase: 'Ship', effort: 'low' })
  if (!ledger.r) return finish({ stopped: `BLOCKED: ledger rows not written (${ledger.class})`, final: cons, failure_class: ledger.class })
  if (!keepIds(ledger.r, ledgerWant)) return finish({ stopped: `BLOCKED: ledger rows not confirmed (expected ids ${ledgerWant.join(', ')})`, final: cons, failure_class: 'error' })
  const gatedHead = lastSha(await ask(`Return only the output of: git -C ${LANE} rev-parse HEAD`, { label: 'gated head', phase: 'Ship', model: 'haiku', effort: 'low' }))
  if (!gatedHead) return finish({ stopped: 'BLOCKED: gated head unreadable', final: cons })
  if (g.gatedSha && gatedHead !== g.gatedSha) return finish({ stopped: `BLOCKED: lane HEAD ${gatedHead} is not the gated head ${g.gatedSha} (ungated commits)`, final: cons })
  if (shippedOpen && has(A.shipOpenP1Markers)) {
    await ask(`Comment-only commit in ${LANE} (branch ${BR}), operator decision: ${A.shipOpenP1} Add exactly these shortcut comments, each directly above the code it names, with NO behaviour change and NO user-facing string: ${J(A.shipOpenP1Markers)}. If an accuracy test quotes a shifted line, re-point it by content (never weaken it). Run typecheck, lint and the touched files' tests. ${EDIT_NOTE} Commit via ${GL} commit --cwd ${LANE} --base ${BASE} -m "<summary>" (message ending with the trailer line "${TRAILER}"; report a refusal verbatim). Return: head, files, tests.`, { label: `${UNIT} shortcut markers`, phase: 'Ship', model: 'claude-opus-5-6', effort: 'high' })
  }

  // /ship as a subagent reading ship/SKILL.md from disk; prepare (no push) -> fact-check (retro item 8) -> PR text -> guard scan -> packet
  const shipModel = A.shipModel || (skip ? 'haiku' : 'claude-opus-5-6')
  const shipEffort = /haiku/.test(shipModel) ? 'max' : 'high'
  const gateLine = shippedOpen
    ? `Gate NOT clean (latest ${R}/gate-${U}-r*-consolidated.md); the operator ships anyway: ${A.shipOpenP1}`
    : `Gate ${g.verdict} (latest ${R}/gate-${U}-r*-consolidated.md)${g.verdict === 'DEGRADED' ? `; DEGRADED accepted by the operator: ${A.acceptDegraded}` : ''}.`
  // the repository is resolved BEFORE /ship prepare (lane origin remote), so prepare's base-branch lookups and every
  // gh call target it, and the packet names it (ghRule: no bare gh anywhere in the ship flow)
  const rid = await repoIdentity('ship', 'Ship')
  if (rid.why) return finish({ stopped: `BLOCKED: ${rid.why}`, final: cons, failure_class: 'error' })
  const prepPrompt = conflictRule => `Ship ship-unit ${UNIT} from ${LANE}, branch ${BR}, prepare only. ${gateLine} Read ${SK}/ship/SKILL.md from disk and execute its flow against the repository's default branch (the branch ${BASE} came from), taking the recommended option wherever it would ask and listing those choices. Repository: ${rid.arg}. ${ghRule(rid)}${skip ? ` ${SHIP_SKIP} Do ONLY: merge the base branch, save the reviewed-tree snapshot, version bump, CHANGELOG entry, commit.` : ''} STOP before any push: do not push and do not create the PR (the orchestrator session publishes, after the CHANGELOG fact-check). Leave out ship's documentation audit (Step 14.5) and everything after its commits: the orchestrator session runs that audit before it publishes. ${conflictRule} Commit trailers "${TRAILER}". CHANGELOG prose states only what the code does. code_changed = true only when, because of a conflict resolution or an edit YOU made, a path's content now differs from the gated head ${gatedHead} (VERSION, CHANGELOG and .md/.txt/.rst prose excepted; any package.json change, a version bump included, counts); code that arrived cleanly from the base branch does not count.${opt(A.shipExtra, x => ' ' + x)} Do not merge. Return the envelope (status COMMITTED or BLOCKED; head; version; code_changed; changed_files; decisions_auto_taken;${skip ? ' reviewed_tree = the gstack-wtree output you saved;' : ''} failure_class when BLOCKED).`
  const abortRule = `If merging the base branch conflicts beyond VERSION / CHANGELOG ordering, run git -C ${LANE} merge --abort and return status BLOCKED with merge_conflict true (an Opus 5.6 dispatch resolves it).`
  const resolveRule = `The base merge conflicted on the previous attempt, which aborted it: merge the base branch again and resolve every conflict preserving both sides' intent (do not abort for a conflict), re-run typecheck and the affected tests, and set code_changed true.`
  let prep = await callChain(`${UNIT} /ship prepare`, uniq([shipModel, skip ? 'sonnet' : 'claude-opus-4-8']), prepPrompt(abortRule), { label: `${UNIT} /ship prepare`, phase: 'Ship', effort: shipEffort, schema: SHIPPREP })
  if (prep.r && prep.r.status === 'BLOCKED' && prep.r.merge_conflict) { // the skill: Opus 5.6 when /ship must resolve a merge conflict; ONE retry even when prepare already ran on it, because only this prompt allows resolving
    incidents.push({ step: `${UNIT} /ship prepare`, class: 'merge_conflict', note: 'base merge conflicted; re-dispatched on claude-opus-5-6' })
    prep = await callChain(`${UNIT} /ship prepare (conflict)`, ['claude-opus-5-6', 'claude-opus-4-8'], prepPrompt(resolveRule), { label: `${UNIT} /ship prepare (merge conflict)`, phase: 'Ship', effort: 'high', schema: SHIPPREP })
  }
  if (!prep.r || prep.r.status !== 'COMMITTED') return finish({ stopped: `BLOCKED: /ship prepare ${prep.r ? 'BLOCKED: ' + (prep.r.notes || '') : 'failed'}`, failure_class: (prep.r && prep.r.failure_class) || prep.class || 'error', final: cons })
  // the skip list replaces "Bind the reviews" with the reviewed-tree snapshot; without it "Verification Gate" cannot compare
  if (skip && !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(prep.r.reviewed_tree || ''))) return finish({ stopped: `BLOCKED: /ship prepare did not save the reviewed-tree snapshot (gstack-wtree), which replaces "Bind the reviews"`, final: cons, ship: prep.r, failure_class: 'error' })
  // ruling R4: the file inventory is evidence; a missing one blocks (never an empty list that suppresses review).
  // It lists /ship's OWN changes: paths that differ from the gated head AND from the upstream side of /ship's base merge
  // (upstream-only files merged in are not /ship's change). Any package.json change is code (no version-only exemption).
  const flP = `Rote /ship change inventory for ${UNIT}. Write this block verbatim to a temp file with a quoted heredoc, run it with bash (G=${gatedHead} L=${LANE} bash <file>) and copy its output: head = the SHA on the HEAD line, snap_tree = the SHA on the SNAP line, files = every FILE line's path ([] when none), each without that first word. An ERROR line, or a non-zero exit: return head "ERROR".
${INV_SH}`
  const flx = await ask(flP, { label: 'ship delta files', phase: 'Ship', model: 'haiku', effort: 'low', schema: FILES })
  // a relay may copy the line whole: exactly its own label comes off, and what is left must still be a SHA
  const flr = flx && { ...flx, head: String(flx.head || '').replace(/^HEAD /, ''), snap_tree: String(flx.snap_tree || '').replace(/^SNAP /, '') }
  const fl = flr && SHA_RE.test(String(flr.head || '')) && Array.isArray(flr.files) && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(flr.snap_tree || '')) ? flr : null
  if (!fl) return finish({ stopped: 'BLOCKED: /ship delta file inventory unreadable; a packet needs positive evidence of what /ship changed', final: cons, failure_class: 'error' })
  const flb = badPaths(fl, ['files'], '/ship delta inventory')
  if (flb) return finish({ stopped: `BLOCKED: ${flb}`, final: cons, failure_class: 'error' })
  // the reviewed-tree snapshot is BOUND to the gated tree: it must equal the tree of /ship's base-merge commit (or of the
  // gated head when the base merge was a no-op), i.e. gated code + reviewed merge changes only
  if (skip && prep.r.reviewed_tree !== fl.snap_tree) return finish({ stopped: `BLOCKED: reviewed-tree snapshot ${prep.r.reviewed_tree} is not the merged gated tree ${fl.snap_tree}`, final: cons, ship: prep.r, failure_class: 'error' })
  const notBookkeeping = f => !BOOKKEEP_RE.test(f)
  const codeChanged = !!prep.r.code_changed || fl.files.some(notBookkeeping)
  const scope = fl.files.filter(notBookkeeping)
  // contradictory evidence: /ship says it changed code but the inventory finds no code path to review
  if (codeChanged && !scope.length) return finish({ stopped: 'BLOCKED: /ship reports code_changed but the inventory lists no code path; the delta review would review nothing', final: cons, ship: prep.r, failure_class: 'error' })
  let shipDelta = null
  if (codeChanged) { // a code change /ship made gets the item-1 scoped delta review; it needs an explicit PASS (ruling R4)
    const dc = await deltaChecked('ship', gatedHead, fl.head, [], 'the commits /ship added after the gated head', '/ship changed code after the gated head', scope)
    if (dc.outcome === 'FAILED') return finish({ stopped: `BLOCKED: ship delta review failed (${dc.class})`, failure_class: dc.class, final: cons })
    if (dc.outcome === 'INCOMPLETE') return finish({ stopped: `BLOCKED: ship delta review incomplete twice (${dc.r.notes || 'no reason given'})`, failure_class: 'error', final: cons, ship_delta: dc.r })
    shipDelta = dc.r
    if (dc.outcome === 'P1') return finish({ stopped: `ship-born [P1] in the /ship delta: ${arr(dc.r.p1).join(' | ')}`, final: cons, ship_delta: dc.r, decision: `${UNIT}: /ship introduced a [P1]; fix it (PATCH-style) before publishing?` })
    if (!(await appendHardening('ship delta', `${LID}-S`, p2Items(dc.r, 'integration')))) return finish({ stopped: 'BLOCKED: ship-delta P2 follow-ups not written to hardening.json', final: cons, ship_delta: dc.r })
  }
  const fc = await factCheck('ship', gatedHead, true)
  if (!fc.r || fc.r.verdict !== 'CLEAN') return finish({ stopped: `BLOCKED: CHANGELOG fact-check not CLEAN (${fc.r ? fc.r.verdict : fc.class})`, final: cons, factcheck: fc.r, failure_class: fc.r ? 'error' : fc.class })
  const file = bodyPath(fl.head)
  const known = shippedOpen ? arr(cons.p1).map(String) : []
  if (shippedOpen && !known.length) return finish({ stopped: 'BLOCKED: shipping open, but the final gate lists no kept P1 to declare as a known issue', final: cons, failure_class: 'error' })
  const body = await prBody('ship', file, uniq([shipModel, 'sonnet']), shipEffort, `Follow the PR body shape of ${SK}/ship/SKILL.md and its sections.${/^\d+(\.\d+){1,3}$/.test(String(prep.r.version || '')) ? ` The title starts with "v${prep.r.version} ".` : ''} The text names: ship-unit ${UNIT}, tasks ${IDS.join(', ') || '(prebuilt)'},${opt(A.shipNotes, x => ' ' + x)} the gate verdict ${g.verdict} with members_present ${J(cons.members_present)}, the full gate rounds ${J(rounds.filter(x => x.round).map(x => `r${x.round}:${x.verdict} ${x.members}`))} (delta reviews are not rounds; note every substitution and ABSENT member), and the deferred ledger ids: ${ledgerIds.join(', ') || 'none'}.${known.length ? ` It MUST carry a "Known issues (shipped open)" section naming each kept P1 with its ledger id and upgrade trigger: ${J(known)}.` : ''} It ends with "${PR_FOOTER}".${opt(A.shipExtra, x => ' ' + x)}`)
  if (body.why) return finish({ stopped: `BLOCKED: ${body.why}`, final: cons, failure_class: body.class })
  // ruling R9: the guard scan over every commit of the unit (incl. /ship's commits and the fact-check amend) before the packet;
  // after the reviewed head only prose / release bookkeeping may have changed.
  const gd = await prePushGuard('ship', BASE, fl.head, skip ? prep.r.reviewed_tree : '', file)
  if (!gd.ok) return finish({ stopped: `BLOCKED: pre-publish guard: ${gd.why}`, final: cons, failure_class: 'guard' })
  // the tree to publish vs the saved reviewed tree (stands in for "Verification Gate" stage 2): only the release bookkeeping
  // the fact-check covered (VERSION, prose) or a path the ship-delta review PASSED (e.g. the package.json version bump) may differ
  const treeLate = skip ? gd.g.tree_delta.filter(f => notBookkeeping(f) && !(shipDelta && scope.includes(f))) : []
  if (treeLate.length) return finish({ stopped: `BLOCKED: the head to publish differs from the reviewed tree ${prep.r.reviewed_tree} beyond release bookkeeping: ${showPaths(treeLate)}`, final: cons })
  const lateCode = gd.g.files_since.filter(f => !BOOKKEEP_RE.test(f))
  if (lateCode.length) return finish({ stopped: `BLOCKED: unreviewed change after the reviewed head ${fl.head}: ${showPaths(lateCode)}`, final: cons })
  const moved = await sameRepo('ship', rid)
  if (moved.why) return finish({ stopped: `BLOCKED: ${moved.why}`, final: cons, failure_class: 'error' })
  const publish = packetOf(rid, gd.g.head, body, file, gd.g.body_blob, { base_branch: moved.base_branch, reviewed_tree: skip ? prep.r.reviewed_tree : gd.g.reviewed_tree, gated_head: gatedHead, verdict: g.verdict, shipped_open: shippedOpen, members: cons.members_present, rounds: rounds.filter(x => x.round).map(x => `r${x.round}:${x.verdict} ${x.members}`), known_issues: known })
  if (!publish) return finish({ stopped: 'BLOCKED: the publish packet is incomplete', final: cons, failure_class: 'error' })
  return finish({ status: 'READY_TO_PUBLISH', publish, integ, final: cons, ship: prep.r, ship_delta: shipDelta, factcheck: fc.r, gated_head: gatedHead })
}

// A unit that became FULL after a LITE Integrate has no full-suite run yet: run it now, once, as a pure check of `want`
// (the gated head after the gate; before the gate, whatever HEAD Integrate left). '' = GREEN, else why the unit stops.
// It changes nothing: its receipt must be about exactly that head, before and after, with a clean tree.
async function lateSuite(integ, want) {
  const label = `full suite ${UNIT}`, spec = suiteSpec()
  const p = `Full-suite check of ship-unit ${UNIT} in lane ${LANE} (branch ${BR}); the unit became FULL after its LITE integration, so this run is still missing. Check only: edit nothing, commit nothing, fix nothing; a failure is reported, not repaired. HEAD must be ${want}: otherwise run nothing and say so in notes. files = git -C ${LANE} diff --name-only ${BASE}...HEAD. ${proofText(spec, LANE, 'late-suite', SUITE_NOTE)} Append the result to ${R}/${U}-integration.md. Return the envelope.`
  const c = await callChain(label, ['claude-opus-5-6', 'claude-opus-4-8'], p, { label, phase: curPhase, effort: 'high', schema: SUITE })
  const r = c.r
  if (!r) return `BLOCKED: the full-suite run failed (${c.class})`
  const bad = badPaths(r, ['files'], 'full-suite run')
  if (bad) return `BLOCKED: ${bad}`
  const no = unbound(r.receipt, spec, LANE, want)
  if (no) return `BLOCKED: the full-suite run proves nothing: ${no}`
  if (!arr(r.files).length) return 'BLOCKED: the full-suite run reports no changed files of the unit'
  const gap = receiptGap(r.receipt, spec, LANE, want, SUITE_ID) || await suiteGap(r, uniq(arr(r.files).concat(arr(integ.files))), want, curPhase)
  return gap ? `full suite RED: ${gap}` : ''
}

async function unitFlow() {
  // a critical gate (T3-containing or the FINAL milestone) never runs as LITE, and its gate always runs Docker
  // (the skill: "the FINAL milestone's gate always runs Docker")
  if (GATE_CLASS === 'critical') upgrade('critical gate (T3-containing or FINAL): never LITE; Docker always runs', 0)
  if (flow === 'LITE') {
    const hi = TASKS.filter(t => !isLow(t)).map(t => `${t.id}:${tierOf(t)}`)
    if (hi.length) upgrade(`T2/T3 task(s) ${hi.join(', ')}`, 0)
  }
  for (const t of TASKS) { // rule 1 tier guard, recorded before anything is dispatched
    const g = tierGuard(t)
    if (g.refused) { incidents.push({ step: `route ${t.id}`, class: 'override_refused', note: `${tierOf(t)} task: model override ${g.refused} refused (no Sonnet / Haiku / Luna for T2/T3); tier default ${routeDesc(t)}` }); say(`${t.id}: model override ${g.refused} refused for ${tierOf(t)}`) }
  }
  enter('Refresh')
  await writeState('Refresh')
  let refresh = { status: 'PREBUILT', tasks: [] }
  if (!has(A.prebuilt)) {
    const moved = has(A.briefsAt) ? await briefsMoved() : 'no briefsAt'
    if (has(A.briefsAt)) say(moved ? `full refresh: ${moved}` : 'short refresh: the briefs are unchanged since they were written against the base')
    const refreshed = async short => {
      const label = `refresh ${UNIT}${short ? ' (short)' : ''}`
      const c = await callChain(label, synChain(synFirst(1, 1)), refreshPrompt(short), { label, phase: 'Refresh', effort: short ? 'medium' : 'high', schema: REFRESH })
      for (const id of Object.keys(refreshTasks)) delete refreshTasks[id]
      return Object.assign(c, { bad: c.r ? [takeRefresh(c.r.tasks), takeProject(c.r.project, true)].filter(Boolean).join('; ') : '' })
    }
    let c = await refreshed(!moved)
    // any doubt in the short one is settled by the full one
    const sure = x => x.status === 'READY' && x.disjoint === true && x.baseline === 'GREEN' && !arr(x.open_issues).length && IDS.every(id => refreshTasks[id])
    if (!moved && c.r && (c.bad || !sure(c.r))) { say('the short refresh left a doubt: full refresh'); c = await refreshed(false) }
    if (!c.r) return finish({ stopped: `BLOCKED: brief refresh failed (${c.class})`, failure_class: c.class })
    refresh = c.r
    const bad = c.bad
    if (refresh.status !== 'READY' || refresh.disjoint === false || refresh.baseline === 'RED') {
      return finish({ stopped: `refresh not ready (status ${refresh.status}, disjoint ${refresh.disjoint}, baseline ${refresh.baseline})`, refresh, decision: `${UNIT}: brief refresh found ${J(arr(refresh.open_issues))}` })
    }
    if (bad) return finish({ stopped: `refresh not ready: check command(s) that cannot run in every checkout: ${bad}`, refresh, failure_class: 'check' })
  } else {
    const bad = await loadProject('Refresh', true)
    if (bad) return finish({ stopped: `BLOCKED: ${bad}`, failure_class: 'check' })
  }

  enter('Build')
  await writeState('Build')
  const built = {}
  let meterStop = null
  if (!has(A.prebuilt)) {
    for (let wi = 0; wi < WAVES.length; wi++) {
      const w = await runWave(wi)
      if (w.stop) return finish(Object.assign({ refresh, built }, w.stop))
      Object.assign(built, w.built)
      if (wi === WAVES.length - 1) break // the Integrate reading below is the authoritative one
      // the skill's mid-milestone SHIP_METER check: meter after each wave; at the cap stop dispatching feature waves
      const mt = await waveMeter(wi)
      if (!mt) return finish({ stopped: `SHIP_METER STOP: the meter failed after wave ${wi + 1} (a broken meter is a stop, never a 0-LOC reading)`, refresh, built, failure_class: 'error' })
      say(`SHIP_METER after wave ${wi + 1}: ${mt.prod} prod + ${mt.test} test`)
      if (mt.prod >= PROD_CAP) {
        meterStop = { after_wave: wi + 1, prod: mt.prod, test: mt.test, unbuilt_waves: WAVES.slice(wi + 1).map(x => arr(x).map(t => t.id)) }
        say(`SHIP_METER: ${mt.prod} prod LOC >= ${PROD_CAP} after wave ${wi + 1}: no further feature waves; gate and checkpoint what is built`)
        // cut the unit's acceptance scope to the built work: the unbuilt tasks leave TASKS / IDS / OWNERS / BRIEFS (so no
        // reviewer, integrator or fix can demand them) and are queued as deferred in state.json for the next unit
        const cut = new Set(meterStop.unbuilt_waves.flat())
        const keep = (xs, k) => xs.splice(0, xs.length, ...xs.filter(x => !cut.has(k(x))))
        keep(TASKS, t => t.id); keep(IDS, x => x); keep(OWNERS, x => x)
        for (const id of cut) delete refreshTasks[id]
        BRIEFS = IDS.map(id => `${B}/${id}.md`).join(', ')
        meterStop.deferred_tasks = [...cut]
        if (!(await writeState(`Build: meter stop after wave ${wi + 1}`, [`${UNIT}: tasks ${[...cut].join(', ')} deferred by the mid-milestone SHIP_METER stop; plan them into the next unit`], { deferred_tasks: { [UNIT_DIR]: [...cut] } }))) {
          return finish({ stopped: `BLOCKED: the deferred tasks of the meter stop could not be recorded in state.json`, refresh, built, meter_stop: meterStop, failure_class: 'error' })
        }
        break
      }
      if (mt.prod >= PROD_WARN) say(`SHIP_METER WARNING: ${mt.prod} prod LOC after wave ${wi + 1} (warn ${PROD_WARN}, stop ${PROD_CAP})`)
    }
  }

  enter('Integrate')
  await writeState('Integrate')
  // retro-2026-10-19 item 6: SHIP_METER on production LOC, the skill's step-f meter (METER) + the R7 linear rule (LINEAR)
  // LITE runs targeted tests, unless a brief of a built task demanded the full suite.
  // Seams are fixed and committed first: the receipt is about the head that goes to the gate.
  const needsSuite = flow !== 'LITE' || suiteDemands().length > 0
  const spec = toSpec(project.checks.concat(IDS.flatMap(id => namedChecks(id).map(c => Object.assign({}, c, { name: `${id}: ${c.name}` })))), DB, LANE).concat(needsSuite ? suiteSpec() : [])
  if (!spec.length) return finish({ stopped: 'nothing can prove this unit: the project names no typecheck or lint command and no brief names a check. Add such a script to the project, name a check in a brief of the unit, or launch it with flow FULL (the full suite is then the proof)', refresh, built, failure_class: 'error' })
  const intP = `Unit verification for ${UNIT} (flow ${flow}) in lane ${LANE} (branch ${BR}: ${IDS.join(' + ') || 'prebuilt'}${opt(A.prebuilt, x => `; prebuilt: ${x}`)}). Unit rule: 0 typecheck errors, 0 red tests. In this order: 1) any codegen step the project needs; ${needsSuite ? 'migrations apply cleanly and idempotently on a fresh private database when the unit adds any' : 'the tests of touched modules that no brief names (no full suite); a failure = RED'}.${PRIV(DB, LANE)} 2) Fix only seams; commit seam fixes via ${GL} commit --cwd ${LANE} --base ${BASE} -m "<summary>" (message ending with the trailer line "${TRAILER}"; a refusal = RED with the lines in notes); a task's own bug = RED naming it. The PROOF RUN is long: have typecheck and the tests near a seam green before it. ${EDIT_NOTE} 3) Size meter, run exactly: ${METER} — prod_loc and test_loc from its SHIP_METER line, loc = their sum; a "SHIP_METER FAIL" line or a non-zero exit = prod_loc -1 and test_loc -1 (never 0). linear: run exactly ${LINEAR} — linear = (LINEAR=true). files = git -C ${LANE} diff --name-only ${BASE}...HEAD plus git -C ${LANE} ls-files --others --exclude-standard. 4) ${proofText(spec, LANE, 'integrate', `A failed entry that a seam caused: fix it, commit, then steps 3 and 4 again. Any other failure: return the receipt as it is; the script judges it, so it does not change status.${needsSuite ? ` ${SUITE_NOTE}` : ''}`)} Write ${R}/${U}-integration.md. Return the envelope (head = the commit the receipt is about).`
  const ic = await callChain(`integrate ${UNIT}`, ['claude-opus-5-6', 'claude-opus-4-8'], intP, { label: `integrate ${UNIT}`, phase: 'Integrate', effort: 'high', schema: INT })
  const integ = ic.r
  if (!integ) return finish({ stopped: `BLOCKED: integration agent failed (${ic.class})`, failure_class: ic.class, refresh, built })
  if (integ.status !== 'GREEN') return finish({ stopped: 'integration RED', refresh, built, integ })
  if (!Number.isFinite(Number(integ.prod_loc)) || !Number.isFinite(Number(integ.test_loc)) || Number(integ.prod_loc) < 0 || Number(integ.test_loc) < 0 || !Array.isArray(integ.files) || typeof integ.linear !== 'boolean') return finish({ stopped: 'SHIP_METER STOP: the integration envelope lacks a meter reading, the file list or the linear flag (fail closed)', refresh, built, integ })
  const ib = badPaths(integ, ['files'], 'integration file list')
  if (ib) return finish({ stopped: `BLOCKED: ${ib}`, refresh, built, failure_class: 'error' })
  const sg = receiptGap(integ.receipt, spec, LANE, integ.head, needsSuite ? SUITE_ID : '') || (needsSuite ? await suiteGap(integ, integ.files, integ.head, 'Integrate') : '')
  if (sg) return finish({ stopped: `integration RED: ${sg}`, refresh, built, integ })
  provenHead = integ.head
  if (meterStop) integ.meter_stop = meterStop
  const prod = Number(integ.prod_loc), test = Number(integ.test_loc)
  integ.loc = prod + test
  say(`SHIP_METER: ${prod} prod + ${test} test`)
  if (test >= TEST_WARN) say(`SHIP_METER WARNING: ${test} test LOC (warn ${TEST_WARN}; never a stop)`)
  if (prod >= PROD_CAP) {
    if (integ.linear && prod <= PROD_LINEAR_CAP) {
      integ.meter_exception = `${prod} prod LOC >= ${PROD_CAP} on a green linear branch (<= +20%): gated as one unit; the orchestrator records the reason`
      say(`SHIP_METER: ${integ.meter_exception}`)
    } else return finish({ stopped: `SHIP_METER STOP: ${prod} prod LOC >= ${PROD_CAP}${integ.linear ? ` (+20% band ends at ${PROD_LINEAR_CAP})` : ' (branch not linear: a base-branch merge after the ship base)'}`, integ, meter_stop: meterStop, decision: `${UNIT}: ${prod} production LOC over the cap: split at a pre-agreed boundary or accept?` })
  } else if (prod >= PROD_WARN) say(`SHIP_METER WARNING: ${prod} prod LOC (warn ${PROD_WARN}, stop ${PROD_CAP})`)
  if (flow === 'LITE') { // v1.8 decision D-E: LITE = <= liteLocCap prod LOC, T0/T1 only, no sensitive path
    if (prod > LITE_CAP) upgrade(`${prod} prod LOC > LITE cap ${LITE_CAP}`, 0)
    const sens = sensitiveFiles(integ.files)
    if (sens.length) upgrade(`sensitive path(s) ${showPaths(sens.slice(0, 5))}`, 0)
  }

  // flow can become FULL after Integrate decided what to run (LOC cap, sensitive path; later a kept [P1] in the gate)
  let suiteRan = needsSuite
  if (flow !== 'LITE' && !suiteRan) {
    const why = await lateSuite(integ, integ.head)
    if (why) return finish({ stopped: why, refresh, built, integ, failure_class: /^BLOCKED/.test(why) ? 'error' : 'check' })
    suiteRan = true
  }
  const g = await gateLoop()
  if (g.stop) return finish(Object.assign({ refresh, built, integ }, g.stop))
  if (flow !== 'LITE' && !suiteRan) {
    const why = SHA_RE.test(String(g.gatedSha || '')) ? await lateSuite(integ, g.gatedSha) : 'BLOCKED: no gated head to run the full suite on'
    if (why) return finish({ stopped: why, refresh, built, integ, final: g.cons, failure_class: /^BLOCKED/.test(why) ? 'error' : 'check', decision: `${UNIT}: the full suite did not pass on the gated head; fix it as a new gated change?` })
  }
  return shipPhase(g, integ)
}

// ---------- PATCH flow (v1.8 decision D-E) -----------------------------------------------------------
// Fails closed (ruling R4): the PR must be OPEN on this branch; the delta review / fact-check must PASS / be CLEAN;
// the guard scan must be clean and the packet complete. The PR itself is not touched: the orchestrator session pushes.
async function patchFlow() {
  enter('Fix')
  await writeState('PATCH fix')
  const N = A.prNumber
  const fixes = arr(A.extraFixes).map(f => Object.assign({ severity: 'P2', checks: [] }, f, { ordered: true }))
  if (!fixes.length) return finish({ stopped: 'PATCH needs extraFixes [{owner, item}]' })
  // rule 1 in PATCH: a fix is routed by its owner task's tier; an owner that is not a task of `waves` must carry its own
  // `tier` (and optionally impl/model), else the unit stops (never a silent Haiku fix of T2/T3 code)
  // `integration` is no exception: it is a sentinel, not a task, so it needs a tier like any other non-wave owner
  const rankT = x => Number(String(x).slice(1))
  for (const f of fixes) {
    if (IDS.includes(f.owner)) continue
    const tier = String(f.tier || '').toUpperCase()
    if (!/^T[0-3]$/.test(tier)) return finish({ stopped: `BLOCKED: PATCH fix owner ${J(f.owner || null)} is not a task of waves and carries no tier (T0-T3); routing would be a guess` })
    const id = String(f.owner)
    const prevT = byId[id]
    if (!prevT || rankT(tier) > rankT(prevT.tier)) byId[id] = { id, tier, impl: f.impl === 'codex' ? 'codex' : 'claude', model: f.model, effort: f.effort } // several fixes: the highest tier wins
    if (!OWNERS.includes(id)) OWNERS.splice(OWNERS.length - 1, 0, id)
  }
  // repository identity: the slug comes from the lane's origin remote (repoIdentity; never gh repo view, which GH_REPO /
  // GH_HOST can redirect), the run repo's origin must name the same repository, every gh call is GHX ... --repo <slug>,
  // and the PR's head must live in it (not a fork that happens to use the same branch name)
  const rid = await repoIdentity(`PATCH #${N}`, 'Fix')
  if (rid.why) return finish({ stopped: `BLOCKED: PATCH repository identity unverified: ${rid.why}`, failure_class: 'error' })
  const stl = await ask(`PATCH setup for PR #${N} (${UNIT}). Write the block below verbatim to a temp file with a quoted heredoc and run it with: RUN=${shq(RUN)} K=${shq(UNIT_DIR)} N=${N} X=${shq(rid.arg)} L=${shq(LANE)} B=${shq(BR)} bash <file> (then delete the file). Run no other command. line = its one SETUP line, verbatim.
${PSETUP_SH}`, { label: `PATCH #${N} setup`, phase: 'Fix', model: 'haiku', effort: 'low', schema: LINE })
  const st = setupLine(stl)
  if (!st) return finish({ stopped: 'BLOCKED: PATCH setup did not report a SETUP line', failure_class: 'error' })
  if (/^api_error:/.test(st.reason)) return finish({ stopped: `BLOCKED: PATCH setup: gh pr view failed (${st.reason})`, failure_class: 'error' })
  if (/^invalid_field:/.test(st.reason)) return finish({ stopped: `BLOCKED: PATCH setup: ${st.reason.slice(14)} has a character outside its allowlist (rejected, never rewritten)`, failure_class: 'error' })
  const slug = rid.slug
  // run ownership: the PR must be the one this run recorded for this unit when it shipped (state.json prs)
  if (Number(st.recorded_pr) !== Number(N) || st.recorded_branch !== BR) return finish({ stopped: `BLOCKED: PR #${N} is not recorded as ${UNIT}'s PR in ${RUN}/state.json (recorded: #${st.recorded_pr || 'none'} on ${st.recorded_branch || 'none'}); PATCH only fixes this run's own PRs` })
  if (st.cross_repo !== false || String(st.head_repo || '').toLowerCase() !== slug) return finish({ stopped: `BLOCKED: PR #${N} head lives in ${st.head_repo || 'unknown'} (cross_repo ${st.cross_repo}), not the run's repository ${slug}` })
  if (up1(st.state) !== 'OPEN') return finish({ stopped: `BLOCKED: PR #${N} is ${st.state || 'unknown'}, not OPEN`, decision: up1(st.state) === 'MERGED' ? `${UNIT}: PR #${N} is merged; a fix to a merged PR is a new unit (LITE or the hardening batch)` : undefined })
  if (st.head_ref !== BR) return finish({ stopped: `BLOCKED: PR #${N} head branch is ${st.head_ref || 'unknown'}, not ${BR}` })
  if (!SHA_RE.test(String(st.head || '')) || st.head !== st.remote_head) return finish({ stopped: `BLOCKED: PATCH lane not ready (${st.head || 'no head'}; ${st.reason})` })
  const from = st.head
  const noCmd = await loadProject('Fix', false)
  if (noCmd) return finish({ stopped: `BLOCKED: ${noCmd}`, failure_class: 'check' })
  const findings = `the PATCH request for PR #${N}${opt(A.context, x => `: ${x}`)}`
  const fx = await fixPass(fixes, 'patch', findings, 'Fix')
  if (fx.stop) return finish(fx.stop)
  const hf = await headFiles('PATCH delta files', from, 'Fix')
  if (!hf) return finish({ stopped: 'BLOCKED: PATCH delta file inventory unreadable', failure_class: 'error' })
  if (hf.bad || movedOn(hf.head)) return finish({ stopped: `BLOCKED: ${hf.bad || movedOn(hf.head)}`, failure_class: 'error' })
  const files = hf.files
  if (!files.length) return finish({ stopped: 'PATCH produced no change' })
  const sens = sensitiveFiles(files)
  if (sens.length) return finish({ stopped: `PATCH escalates to a full re-round: the delta touches sensitive path(s) ${showPaths(sens)}`, escalate: 'FULL', decision: `${UNIT}: PATCH on PR #${N} touches a sensitive path; run a full gate round` })
  let review = null
  if (files.every(f => PROSE_RE.test(f))) { // prose-only delta (by extension): Haiku fact-check instead of a delta review
    const fc = await factCheck('patch', from, false)
    if (!fc.r || fc.r.verdict !== 'CLEAN') return finish({ stopped: `BLOCKED: PATCH fact-check not CLEAN (${fc.r ? fc.r.verdict : fc.class})`, failure_class: fc.r ? 'error' : fc.class, factcheck: fc.r })
    review = { factcheck: fc.r }
  } else {
    const dc = await deltaChecked('patch', from, hf.head, uniq(fixes.flatMap(f => arr(f.mutants))), findings, 'PATCH delta')
    if (dc.outcome === 'FAILED') return finish({ stopped: `BLOCKED: PATCH delta review failed (${dc.class})`, failure_class: dc.class })
    if (dc.outcome === 'INCOMPLETE') return finish({ stopped: `BLOCKED: PATCH delta review incomplete twice (${dc.r.notes || 'no reason given'})`, failure_class: 'error', delta: dc.r })
    review = { delta: dc.r }
    if (dc.outcome === 'P1') return finish({ stopped: `PATCH escalates to a full re-round: the delta review kept [P1]: ${arr(dc.r.p1).join(' | ')}`, escalate: 'FULL', delta: dc.r, decision: `${UNIT}: PATCH delta kept a [P1]; run a full gate round` })
    if (!(await appendHardening(`PATCH #${N} delta`, `${LID}-P${safe(N)}-`, p2Items(dc.r, fixes[0].owner)))) return finish({ stopped: 'BLOCKED: PATCH-delta P2 follow-ups not written to hardening.json', review })
  }
  enter('Ship')
  if (!(await writeState('PATCH ready'))) return finish({ stopped: 'BLOCKED: state.json write failed at the PATCH publish boundary; nothing published', review, failure_class: 'error' })
  const file = bodyPath(hf.head)
  const body = await prBody(`PATCH #${N}`, file, ['haiku', 'sonnet'], 'low', `This is a follow-up to the open PR #${N}: write only a short "Follow-up" section for its body, covering ${from}..HEAD (what was wrong, what changed, which checks ran); title = that change.`)
  if (body.why) return finish({ stopped: `BLOCKED: ${body.why}`, review, failure_class: body.class })
  const gd = await prePushGuard('PATCH', from, hf.head, '', file)
  if (!gd.ok) return finish({ stopped: `BLOCKED: pre-publish guard: ${gd.why}`, review, failure_class: 'guard' })
  const late = gd.g.files_since.filter(f => !PROSE_RE.test(f))
  if (late.length) return finish({ stopped: `BLOCKED: unreviewed change after the reviewed head ${hf.head}: ${showPaths(late)}`, review })
  const moved = await sameRepo(`PATCH #${N}`, rid)
  if (moved.why) return finish({ stopped: `BLOCKED: PATCH ${moved.why}`, review, failure_class: 'error' })
  const publish = packetOf(rid, gd.g.head, body, file, gd.g.body_blob, { base_branch: moved.base_branch, pr: Number(N), patch_from: from, reviewed_tree: gd.g.reviewed_tree, verdict: review.delta ? 'PATCH_DELTA_PASS' : 'PATCH_FACTCHECK_CLEAN', members: (review.delta || review.factcheck).members || (review.delta ? 'one Claude seat' : 'fact-check'), rounds: [], known_issues: [] })
  if (!publish) return finish({ stopped: 'BLOCKED: the publish packet is incomplete', review, failure_class: 'error' })
  return finish({ status: 'READY_TO_PUBLISH', publish, pr: Number(N), head: gd.g.head, review })
}
const up1 = x => String(x || '').toUpperCase()

// plain-name rule + git check-ref-format --branch rules (no component starting with '.' or ending in '.lock', no '..',
// no '//' or trailing '/', no trailing '.', no '@{', not 'HEAD', not starting with '-')
const branchOk = b => /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(b) && b !== 'HEAD' && !/\.\.|\/\/|\/$|\.$|@\{/.test(b) && b.split('/').every(c => c.length > 0 && !c.startsWith('.') && !c.endsWith('.lock'))
const SAFE_PATH = /^\/[A-Za-z0-9_.\/+@%,=-]*$/ // no ':' either, so no scheme:// or user:pass@ can hide in a path
// Tokens that end up in shell commands: base (a full commit SHA, as documented), unit and task / owner ids, model and
// effort names, prNumber, the attempt counters, privtest (an absolute command path). Prose args (context, gateFocus,
// notes, decisions) are instructions to agents, never interpolated into a command line by this script.
const ID_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, MODEL_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
function argProblem() {
  if (!SHA_RE.test(String(A.base))) return `base must be a full 40-hex commit SHA`
  if (!ID_TOKEN.test(String(A.unit))) return `unit must be a plain id (letters, digits, . _ -)`
  if (FLOW_REQ === 'PATCH' && !/^[1-9][0-9]{0,8}$/.test(String(A.prNumber))) return `prNumber must be a positive integer`
  for (const k of ['gateAttempt', 'maxRounds', 'extraFixRound', 'liteLocCap']) if (has(A[k]) && !/^[0-9]{1,6}$/.test(String(A[k]))) return `${k} must be a small non-negative integer`
  if (has(A.suiteShards) && !/^[1-6]$/.test(String(A.suiteShards))) return `suiteShards must be a whole number from 1 to 6`
  if (has(A.privtest) && !SAFE_PATH.test(String(A.privtest))) return `privtest must be an absolute command path`
  for (const k of ['synModel', 'deltaModel', 'shipModel', 'seatCModel', 'seatXModel']) if (has(A[k]) && !MODEL_TOKEN.test(String(A[k]))) return `${k} must be a plain model id`
  for (const k of ['synModel', 'deltaModel', 'seatCModel']) if (has(A[k]) && !ORCH_MODELS.includes(A[k])) return `${k} must be one of ${ORCH_MODELS.join(', ')}`
  const jobs = TASKS.map(t => ['waves task', t]).concat(arr(A.extraFixes).map(f => ['extraFixes owner', { id: f && f.owner, model: f && f.model, effort: f && f.effort, impl: f && f.impl }]))
  for (const [what, t] of jobs) {
    if (!t || !ID_TOKEN.test(String(t.id))) return `${what} id must be a plain id`
    if (has(t.model) && !MODEL_TOKEN.test(String(t.model))) return `${what} model must be a plain model id`
    if (has(t.effort) && !EFFORTS.includes(String(t.effort))) return `${what} effort must be one of ${EFFORTS.join('|')}`
    if (has(t.impl) && !['claude', 'codex'].includes(String(t.impl))) return `${what} impl must be claude or codex`
  }
  return ''
}
// every result, early stops included, leaves the script scrubbed
async function main() { return scrubOut(await runUnit()) }
// validation failures name the arg and the rule, never the rejected value (it may hold a credential)
async function runUnit() {
  const missing = REQUIRED.filter(k => !has(A[k]))
  if (missing.length) return { status: 'STOPPED', stopped: `missing required args: ${missing.join(', ')}` }
  if (!['FULL', 'LITE', 'PATCH'].includes(FLOW_REQ)) return { status: 'STOPPED', stopped: `flow must be FULL, LITE or PATCH` }
  // the branch name goes into shell commands and API paths: a plain name that ALSO passes git check-ref-format --branch
  // (mirrored here so the unit stops before any work)
  if (!branchOk(String(BR))) return { status: 'STOPPED', stopped: `branch must be a plain, valid git branch name (letters, digits, . _ / -; git check-ref-format --branch rules)` }
  // every path arg is interpolated into shell commands: absolute and free of whitespace, quotes and shell metacharacters
  const badPath = ['runDir', 'lane', 'repo', 'briefsDir', 'reportsDir'].find(k => !SAFE_PATH.test(String(A[k])))
  if (badPath) return { status: 'STOPPED', stopped: `${badPath} must be an absolute path of letters, digits and / . _ - + @ % , = only` }
  // every other arg that reaches a shell command or a command-shaped prompt line is validated here, before ANY dispatch
  const badArg = argProblem()
  if (badArg) return { status: 'STOPPED', stopped: `invalid argument: ${badArg}` }
  if (has(A.seatXModel) && A.seatXModel !== 'gpt-6-astra') return { status: 'STOPPED', stopped: `seatXModel must be gpt-6-astra: Seat X always starts on Astra; Sol only substitutes under ruling R1` }
  if (!['ordinary', 'critical'].includes(GATE_CLASS)) return { status: 'STOPPED', stopped: `gateClass must be ordinary or critical` }
  if (FLOW_REQ === 'PATCH') {
    if (!has(A.prNumber)) return { status: 'STOPPED', stopped: 'PATCH flow needs prNumber' }
    return patchFlow()
  }
  if (!WAVES.length && !has(A.prebuilt)) return { status: 'STOPPED', stopped: 'FULL/LITE flow needs waves (or prebuilt)' }
  return unitFlow()
}

// The Workflow runtime wraps the body in an async function (acorn: allowReturnOutsideFunction), so the unit's
// result is returned from the top level here. It is the only top-level return in this file.
return await main()
