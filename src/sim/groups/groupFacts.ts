import type { World } from '../world';
import type { BattleGroup } from './contracts';
import { FRONTAGE } from '../sectorTable';
import { inArea } from './groupExec';

/**
 * 6.0 WHAT THE GROUP LIST SAYS OF A GROUP BESIDES ITS STATE (ui/groupsPanel.ts). Counted where the members' orders are, in
 * the worker (command6.ts, once a second): `Unit.order6` is not in the snapshot, the group is. Shown only: nothing in the
 * simulation reads it, and it is not in the state hash.
 */
export interface GroupFacts {
  /** Members with an order of the group, and how many of them stand in its area. */
  n: number;
  at: number;
  /** A group on a stretch: its length and what the line's squads can hold of it, in m: each its lane, FRONTAGE.frontageM at most. */
  strip?: number;
  fill?: number;
}
const STRETCH = new Set(['hold', 'block', 'screen']);

export function noteFacts(world: World, groups: readonly BattleGroup[]): void {
  for (const g of groups) {
    const out: GroupFacts = { n: 0, at: 0 };
    let fill = 0;
    let line = 0;
    for (const id of g.members) {
      const u = world.unitAlive(id);
      const o = u?.order6;
      if (!u || !o || o.groupId !== g.id) continue;
      out.n++;
      if (u.fixed || inArea(u.pos, o.area)) out.at++; // (a fixed weapon's place is where it stands)
      if (o.role === 'line' && o.frontageM) { fill += Math.min(o.frontageM, FRONTAGE.frontageM); line++; }
    }
    const a = g.task && STRETCH.has(g.task.kind) ? g.task.area : null;
    // (a squad's frontage is in whole metres: a remainder of less than one per squad is no gap)
    if (a && fill > 0) { out.strip = Math.hypot(a.b.x - a.a.x, a.b.z - a.a.z); out.fill = out.strip - fill < line ? out.strip : fill; }
    g.facts = out;
  }
}
