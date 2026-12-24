import { combat } from './battle/family';
import { breakthrough } from './breakthrough/family';
import { command } from './command/family';
import type { Family } from './core/family';
import { movement } from './movement/family';
import { supply } from './supply/family';

/**
 * The lab's families (docs/LABS.md). A new one is a folder with a `family.ts`, a line here and scenario
 * files in scenarios/<name>/. Files directly in scenarios/ are combat.
 */
export const FAMILIES: Readonly<Record<string, Family<never, never>>> = { combat, movement, command, supply, breakthrough } as unknown as Record<string, Family<never, never>>;
export const DEFAULT_FAMILY = 'combat';

export function familyOf(name: string): Family {
  const f = FAMILIES[name];
  if (!f) throw new Error(`no lab family "${name}" (families: ${Object.keys(FAMILIES).join(', ')})`);
  return f as unknown as Family;
}
