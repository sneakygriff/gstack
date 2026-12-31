/** /autobuilder-loop startup. Seat C's review method is fork-owned text in autobuilder-loop/sections/seat-c-review.md.tmpl. */
import type { TemplateContext } from './types';
import { generatePreamble } from './preamble';
import { generatePreambleBash } from './preamble/generate-preamble-bash';
import { generateHotPathPreambleStub } from './preamble/generate-hot-path-stub';
import { isLeanPreamble } from './preamble-hoist';
import { generateAskUserFormat } from './preamble/generate-ask-user-format';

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
