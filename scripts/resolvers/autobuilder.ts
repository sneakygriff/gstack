/** Seat C consumes canonical review methods without the interactive skill lifecycle. */
import fs from 'node:fs';
import path from 'node:path';
import type { TemplateContext } from './types';
import { generatePreamble } from './preamble';
import { generatePreambleBash } from './preamble/generate-preamble-bash';
import { generateHotPathPreambleStub } from './preamble/generate-hot-path-stub';
import { isLeanPreamble } from './preamble-hoist';
import { generateAskUserFormat } from './preamble/generate-ask-user-format';
import { generateConfidenceCalibration } from './confidence';

export const SEAT_C_SOURCES = [
  ['plan-eng-review/SKILL.md.tmpl', '## My engineering preferences', '{{SECTION_INDEX:plan-eng-review}}'],
  ['plan-eng-review/sections/review-sections.md.tmpl', '## Review Sections (after scope is agreed)', '{{CODEX_PLAN_REVIEW}}'],
  ['plan-eng-review/sections/review-sections.md.tmpl', '### Failure modes', '### Worktree parallelization strategy'],
  ['review/SKILL.md.tmpl', '## Step 2: Read the checklist', '## Step 2.5:'],
  // /review's core pass moved into its full-workflow section; the shared-code
  // core pass it points at lives in its own section, so extract both.
  ['review/sections/full-workflow.md.tmpl', 'Apply both checklist passes in order', '---\n\n---\n\n{{QA_REVIEW}}'],
  ['review/sections/shared-code-reuse.md.tmpl', '### Shared-code opportunities (core pass)', '---\n\n{{SHARED_CODE_REUSE}}'],
] as const;
export function extractCanonicalBlock(source: string, start: string, end: string, file: string): string {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  if (a < 0 || b < 0 || source.indexOf(start, a + start.length) >= 0 || source.indexOf(end, b + end.length) >= 0)
    throw new Error(`Seat C source boundary missing or ambiguous: ${file}`);
  return source.slice(a, b).trim();
}
export function generateAutobuilderSeatC(ctx: TemplateContext): string {
  const root = path.resolve(import.meta.dir, '../..');
  return SEAT_C_SOURCES.map(([file, start, end]) => {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    // Use /review's calibration, not autobuilder's generic confidence variant.
    const body = extractCanonicalBlock(source, start, end, file).replace('{{CONFIDENCE_CALIBRATION}}', generateConfidenceCalibration({ ...ctx, skillName: 'review' }));
    return `<!-- Canonical source: ${file} | ${start} -->\n${body}`;
  }).join('\n\n');
}

/** Keep the canonical question contract always loaded, without duplicating it
 * when the mandatory startup reference is read. Other skills use PREAMBLE unchanged.
 * Mirrors {{PREAMBLE}} (preamble-hoist): the lean hot-path stub by default, the full
 * preamble only on an explicit full/lite loadout. It renders inline (unhoisted)
 * because autobuilder-loop's SKILL.md has no {{PREAMBLE}}, so gen emits no shared
 * sections/preamble.md for a pointer to name. */
export function generateAutobuilderStartup(ctx: TemplateContext): string {
  const lean = isLeanPreamble(ctx), format = generateAskUserFormat(ctx);
  const preamble = lean
    ? [generatePreambleBash(ctx), generateHotPathPreambleStub(ctx)].filter(s => s.trim()).join('\n\n')
    : generatePreamble(ctx);
  // The lean stub carries only a pointer line, never the contract; the full render carries it once.
  const copies = preamble.split(format).length - 1;
  if (copies > 1 || (!lean && copies !== 1)) throw new Error('Autobuilder question contract missing or ambiguous');
  return preamble.replace(format, '').trim();
}
