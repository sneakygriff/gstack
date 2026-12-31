import { test, expect } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { runScenario } from './fixtures/autobuilder-unit/harness.mjs';
import { usesLazySections } from '../scripts/resolvers/sections';
const root = path.resolve(import.meta.dir, '..');
const script = path.join(root, 'autobuilder-loop/autobuilder-unit.js');

test('measurement matches observed logical calls and prompt sizes, including final checkpoint; no fabricated billing', async () => {
  const r = await runScenario('cleanFull', script);
  expect(r.ok).toBe(true);
  expect(r.res.measurement.logical_dispatches).toBe(r.calls.length);
  expect(r.res.measurement.prompt_chars).toBe(r.calls.reduce((n: number, c: any) => n + c.prompt.length, 0));
  expect(r.res.measurement.actual_tokens).toBeNull(); expect(r.res.measurement.duration_ms).toBeNull();
  const sum = Object.values(r.res.measurement.by_model).reduce((n: number, b: any) => n + b.logical_dispatches, 0);
  expect(sum).toBe(r.calls.length);
  expect(Object.values(r.res.measurement.by_phase).reduce((n: number, b: any) => n + b.logical_dispatches, 0)).toBe(r.calls.length);
  expect(Object.keys(r.res.measurement.by_phase).every(k => ['refresh', 'build', 'integrate', 'gate', 'fix', 'ship', 'patch', 'other'].includes(k))).toBe(true);
  const stateCalls = r.calls.filter((c: any) => c.label.startsWith('state:'));
  expect(stateCalls.length).toBeGreaterThan(0);
  expect(stateCalls.every((c: any) => c.prompt.includes('gstack-autobuilder-ops state'))).toBe(true);
  const seats = r.calls.filter((c: any) => /seat C/.test(c.label));
  expect(seats.length).toBeGreaterThan(0);
  expect(seats.every((c: any) => c.prompt.includes('/sections/seat-c-review.md'))).toBe(true);
  expect(seats.every((c: any) => !c.prompt.includes('/plan-eng-review/SKILL.md'))).toBe(true);
}, 30_000);

test('Seat C keeps the full frozen method and the files it requires, all owned by this skill', () => {
  const rubric = fs.readFileSync(path.join(root, 'autobuilder-loop/sections/seat-c-review.md'), 'utf8');
  for (const text of [
    '## Review Sections (after scope is agreed)', '### 1. Architecture review', '### 2. Code quality review', '### 3. Test review', '### 4. Performance review',
    'If any failure mode has no test AND no error handling AND would be silent',
    'Apply both checklist passes in order and classify symmetrically across Pass 1 and Pass 2. Respect suppressions.',
    '## Confidence Calibration', '### Shared-code opportunities (core pass)\n\nRun this check on every diff',
    'return REVIEW_INCOMPLETE, never clean',
  ]) expect(rubric).toContain(text);
  expect(rubric).not.toMatch(/\{\{[A-Z_]+/);
  const required = [...rubric.matchAll(/~\/\.claude\/skills\/gstack\/(autobuilder-loop\/references\/[a-z-]+\.md)/g)].map(m => m[1]);
  expect(new Set(required)).toEqual(new Set(['autobuilder-loop/references/review-checklist.md', 'autobuilder-loop/references/blocker-gate.md']));
  for (const file of required) expect(fs.statSync(path.join(root, file)).size).toBeGreaterThan(5_000);
  const checklist = fs.readFileSync(path.join(root, 'autobuilder-loop/references/review-checklist.md'), 'utf8');
  for (const heading of ['### Pass 1 — CRITICAL', '### Pass 2 — INFORMATIONAL', '#### Gate Integrity']) expect(checklist).toContain(heading);
});

test('manual recipes are conditional on every host; entrypoint retains gate policy', () => {
  for (const h of ['claude', 'codex', 'gemini', 'openclaw']) expect(usesLazySections(h as any, 'autobuilder-loop')).toBe(true);
  const entry = fs.readFileSync(path.join(root, 'autobuilder-loop/SKILL.md'), 'utf8');
  expect(entry).toContain('Before executing a gate manually without Workflow, or diagnosing gate evidence');
  expect(entry).toContain('INVALID never counts as ABSENT');
  expect(entry).toContain('a kept `[P1]` from EITHER model FAILs the gate');
  expect(entry).toContain('there is no Seat X waiver');
  expect(entry).not.toContain('_CODEX_STATUS=ABSENT; _V=');
});
