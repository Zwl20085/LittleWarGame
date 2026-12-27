import { beltStrength } from './beltLines';
import { isBuiltIn } from './beltTable';
import { STRENGTH } from './rearTable';
import { hostileMask } from './spatial';
import { fullValue, isCommander } from './formulas';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** What a unit is worth as it stands: its price by its remaining strength; a commander is no fighting strength. At full strength: formulas.fullValue. */
export const unitValue = (u: Unit): number => (isCommander(u.def) ? 0 : fullValue(u.def) * (u.hp / (u.fixed ? STRENGTH.fixedHp : u.def.maxHp)));

/**
 * 5.2 strength `f` knows of against it within `r` of `at`: units (more when dug in), manned buildings, and the built-in
 * works of fortified lines (beltLines.beltStrength). A belt's crews are units too, so they count through the belt only.
 * Nothing sighted there = 0: works alone are not reported through the fog.
 */
export function strengthAt(world: World, f: number, at: V2, r: number): number {
  let crews: ReadonlySet<number | null> | null = null; // (asked for only where somebody is known: most places asked about are empty)
  let units = 0;
  let seen = false;
  for (const u of world.spatial.queryOwners(at.x, at.z, r, hostileMask(world, f))) {
    if (u.hp <= 0 || !world.knows(f, u)) continue;
    seen = true;
    crews ??= new Set(world.forts.filter(isBuiltIn).map((w) => w.occupant));
    if (!crews.has(u.id)) units += unitValue(u);
  }
  if (!seen) return 0;
  let dug = false;
  let works = 0;
  const lines = new Set<number>();
  for (const w of world.forts) {
    if (w.hp <= 0 || w.progress < 1 || w.owner < 0 || !world.isHostile(f, w.owner) || dist(w.pos, at) > r) continue;
    if (isBuiltIn(w)) lines.add(w.owner);
    else if (w.kind === 'trench') dug = true;
    else if (w.occupant !== null && w.kind === 'pillbox') works += STRENGTH.pillbox;
    else if (w.occupant !== null && (w.kind === 'bunker' || w.kind === 'fortress')) works += STRENGTH.bunker;
  }
  // The "stretch" is the place itself, with the search radius as its reach.
  for (const owner of lines) works += beltStrength(world, owner, at, at, r).value;
  return units * (dug ? STRENGTH.trenchMul : 1) + works;
}
