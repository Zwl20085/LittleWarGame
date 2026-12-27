import type { Faction, Unit } from '../types';
import type { V2 } from '../vec';
import type { World } from '../world';
import { groupOf, groupsOf, GROUPS, groupFor } from './battleGroups';
import type { BattleGroup, GroupKind } from './contracts';

/**
 * 6.0 NEW UNITS AND THEIR BATTLE GROUP (docs/ARCHITECTURE_6.md 3.1). The register (battleGroups.thinkGroups) puts a new
 * unit into a group when it appears; this file answers what production and the muster field ask before and after that:
 *   groupInNeed   which group a unit of this type would be put into at `at`: the gate it leaves by lies toward it
 *   mates         who musters for the same group: they leave the field together and march as a body
 * It decides nothing itself and reads no Front.
 */
const slotOfType = (id: string): string => GROUPS.countsAs[id] ?? id;
const kindOfSlot = (slot: string): GroupKind => (slot === 'tank' ? 'armour' : slot === 'howitzer' ? 'artillery' : 'infantry');

/** The register's rule for a new unit, asked beforehand. Null: no group has room (the unit founds a new one), or it is in no group (a truck). */
export function groupInNeed(world: World, f: Faction, unitId: string, at: V2): BattleGroup | null {
  if (world.data.units.get(unitId)?.role !== 'combat') return null;
  const slot = slotOfType(unitId);
  const kind = kindOfSlot(slot);
  return groupFor(groupsOf(world, f.id), unitId, kind, slot, at);
}

/** The ids of `others` that are in the group of `u` (empty while the structure is off or `u` has no group yet). */
export function mates(world: World, u: Unit, others: Iterable<number>): number[] {
  const g = groupOf(world, u);
  if (!g) return [];
  const out: number[] = [];
  for (const id of others) if (id !== u.id && groupOf(world, id) === g) out.push(id);
  return out;
}
