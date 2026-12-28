import { dumpCap } from './convoy';
import { placeSeen } from './fireMission';
import { spares } from './pactRules';
import { dumpsOf, type Dump } from './supplyDumps';
import type { World } from './world';

/** What a full forward dump is worth to those who fire at it (in unit prices): those who live off it run dry. Enough for a salvo or a sortie; a ballistic missile costs more, and goes there only where troops stand by it or the main attack goes in. */
const FULL_WORTH = 260;
/** This share of it for the place alone, however little lies there: the trucks unload there again and again. */
const BASE = 0.4;

/** The enemy's forward dumps that side `f` sees now, and what each is worth to a salvo or a sortie (salvoPlan.ts, airPlan.ts). */
export function dumpTargets(world: World, f: number): { readonly d: Dump; readonly v: number }[] {
  const out: { d: Dump; v: number }[] = [];
  for (const d of dumpsOf(world)) {
    if (d.stock < 1 || !world.isHostile(f, d.owner) || spares(world, f, d.owner) || !placeSeen(world, f, d.pos)) continue;
    out.push({ d, v: FULL_WORTH * (BASE + (1 - BASE) * Math.min(1, d.stock / Math.max(1, dumpCap(world, d.owner)))) });
  }
  return out;
}
