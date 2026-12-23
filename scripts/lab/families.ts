import { combat } from './battle/family';
import type { Family } from './core/family';
import { movement } from './movement/family';

/**
 * The lab's families. A new one (command, supply, ...) is a folder with a `family.ts`, a line here and scenario
 * files in scenarios/<name>/. Files directly in scenarios/ are combat.
 */
export const FAMILIES: Readonly<Record<string, Family<never, never>>> = { combat, movement } as unknown as Record<string, Family<never, never>>;
export const DEFAULT_FAMILY = 'combat';

export function familyOf(name: string): Family {
  const f = FAMILIES[name];
  if (!f) throw new Error(`no lab family "${name}" (families: ${Object.keys(FAMILIES).join(', ')})`);
  return f as unknown as Family;
}
