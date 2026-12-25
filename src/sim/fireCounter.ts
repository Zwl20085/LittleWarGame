import { FIRE, type Fix, type FireBoard } from './fireTable';
import { OPS } from './operations';
import type { Faction } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E: WHERE HIS GUNS ARE (docs/STAGE_E_SPEC.md 5.11, table FIRE.counter). Every shot of an enemy gun gives a
 * rough sound-ranging fix (operations.revealBattery: up to 60 m off each way). The side keeps them: fixes near each other
 * are one battery, and their mean is the better the more there are. A battery that shifts after firing starts a new one:
 * that is the answer to it.
 */
const C = FIRE.counter;

/** Take in the fixes of the last second; forget old ones. */
export function stepFixes(world: World, f: Faction, b: FireBoard): void {
  const from = b.fixAt;
  for (const r of world.batteryReveals) {
    const at = r.until - OPS.batteryRevealSeconds;
    if (at <= from || !world.isHostile(f.id, r.by)) continue;
    b.fixAt = Math.max(b.fixAt, at);
    let best: Fix | null = null;
    for (const x of b.fixes) if (dist(x.p, r.pos) <= C.mergeM && (!best || dist(x.p, r.pos) < dist(best.p, r.pos))) best = x;
    if (!best) { b.fixes.push({ p: { ...r.pos }, n: 1, at, shelledAt: -1e9 }); continue; }
    // (a running mean of the last meanN: a battery that creeps is followed)
    best.n = Math.min(C.meanN, best.n + 1);
    best.p = { x: best.p.x + (r.pos.x - best.p.x) / best.n, z: best.p.z + (r.pos.z - best.p.z) / best.n };
    best.at = at;
  }
  b.fixes = b.fixes.filter((x) => world.time - x.at < C.keepS);
}

/** Half the side of the ground to be shelled round a fix of `n` shots. */
export const fixHalfM = (n: number): number => Math.max(C.minHalfM, OPS.batteryRevealError / Math.sqrt(n));
