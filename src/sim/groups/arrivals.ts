import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { groupOf, groupsOf, GROUPS } from './battleGroups';
import { COMMAND6_AB, type BattleGroup, type GroupKind } from './contracts';

/**
 * 6.0 NEW UNITS AND THEIR BATTLE GROUP (docs/ARCHITECTURE_6.md 3.1). The register (battleGroups.thinkGroups) puts a new
 * unit into a group when it appears; this file answers what production and the muster field ask before and after that:
 *   groupInNeed   which group a unit of this type would be put into at `at`: the gate it leaves by lies toward it
 *   mates         who musters for the same group: they leave the field together and march as a body
 * It decides nothing itself and reads no Front.
 */
const slotOfType = (id: string): string => GROUPS.countsAs[id] ?? id;
const kindOfSlot = (slot: string): GroupKind => (slot === 'tank' ? 'armour' : slot === 'howitzer' ? 'artillery' : 'infantry');

/** The register's rule for a new unit, asked beforehand. Null: no group in reach has room (the unit founds a new one), or it is in no group (a truck). */
export function groupInNeed(world: World, f: Faction, unitId: string, at: V2): BattleGroup | null {
  if (!COMMAND6_AB.on || world.data.units.get(unitId)?.role !== 'combat') return null;
  const slot = slotOfType(unitId);
  const kind = kindOfSlot(slot);
  const est = GROUPS.establishment[kind][slot] ?? 0;
  let best: BattleGroup | null = null;
  let top = -Infinity;
  for (const g of groupsOf(world, f.id)) {
    if (g.kind !== kind) continue;
    const d = dist(g.centre, at);
    if (d > GROUPS.reachM) continue;
    const gap = (est - (g.have[slot] ?? 0)) / Math.max(1, est);
    if (gap <= 0 && GROUPS.core[kind].includes(slot)) continue;
    const score = gap * g.refill - d / GROUPS.gapM - (g.refill <= 0 ? 1e6 : 0);
    if (score > top || (score === top && best !== null && g.id < best.id)) { top = score; best = g; }
  }
  return best;
}

/** The ids of `others` that are in the group of `u` (empty while the structure is off or `u` has no group yet). */
export function mates(world: World, u: Unit, others: Iterable<number>): number[] {
  const g = COMMAND6_AB.on ? groupOf(world, u) : undefined;
  if (!g) return [];
  const out: number[] = [];
  for (const id of others) if (id !== u.id && groupOf(world, id) === g) out.push(id);
  return out;
}
