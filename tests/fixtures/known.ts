import { createDefenceBoard } from '../../src/sim/defenceTable';
import { knownFoes } from '../../src/sim/knownFoes';
import type { Faction } from '../../src/sim/types';
import type { World } from '../../src/sim/world';

/** What `f` knows of its enemies now, as its plan would have noted it at its last look (nothing older is kept). */
export function lookAround(w: World, f: Faction): void {
  const d = (f.command.defence ??= createDefenceBoard());
  d.known = undefined;
  d.knownAt = undefined;
  knownFoes(w, f, d);
}
