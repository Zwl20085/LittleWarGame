import { steadyWorth } from './artilleryAim';
import { fieldTargets } from './airfields';
import { dumpCap } from './convoy';
import { fullValue, isCommander } from './formulas';
import { placeSeen } from './fireMission';
import { fairGame } from './pactRules';
import { unitValue } from './strength';
import { dumpsOf } from './supplyDumps';
import type { Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * WHAT OF THE ENEMY'S IS WORTH FIRING AT, in unit prices: the one measure for the rocket and missile batteries (groups/salvoPlan.ts), the railway guns, the
 * guns of the ships (naval/shore.ts) and the aircraft (airPlan.ts). They differ by their row of `Takes`, by how far their fire reaches round the aim and
 * by the price they ask for it. (A howitzer lays on men that stand close together, whatever they cost: it counts heads, fireMission.worthNear.)
 */
export interface Takes {
  /** The share of its price that a unit loses which is hit well: foot and crews, a vehicle, a gun or a launcher (left out: as foot). */
  readonly lossShare: number;
  readonly armourShare: number;
  readonly gunShare?: number;
  /** It follows its target: one on the move or in flight counts in full (else artilleryAim.steadyWorth). */
  readonly follows?: boolean;
}

/** What it takes of unit `u` as it is `seen` to be; of one that is only known to stand there: as if it were whole and standing (how it fares nobody knows). */
export function worthTo(u: Unit, t: Takes, seen = true): number {
  const share = u.def.kind === 'vehicle' ? t.armourShare : u.def.kind === 'crew' && u.def.arm !== 'mg' ? t.gunShare ?? t.lossShare : t.lossShare;
  if (!seen) return isCommander(u.def) ? 0 : fullValue(u.def) * share;
  return unitValue(u) * share * (t.follows ? 1 : steadyWorth(u));
}

/** What a full forward dump is worth: those who live off it run dry. Enough for a salvo or a sortie; a ballistic missile costs more, and goes there only where troops stand by it or the main attack goes in. */
const DUMP_WORTH = 260;
/** This share of it for the place alone, however little lies there: the trucks unload there again and again. */
const DUMP_BASE = 0.4;

/** A forward dump or an airfield. `planes`: how many aircraft are seen to stand there. */
export interface Thing { readonly what: 'dump' | 'field'; readonly id: number; readonly pos: V2; readonly v: number; readonly planes: number }
/** The enemy's forward dumps and airfields that side `f` sees now, and what each is worth. `sees`: whose eyes count (ships have their own). */
export function thingsSeen(world: World, f: number, sees: (p: V2) => boolean = (p) => placeSeen(world, f, p)): Thing[] {
  const out: Thing[] = [];
  for (const d of dumpsOf(world)) {
    if (d.stock < 1 || !fairGame(world, f, d.owner) || !sees(d.pos)) continue;
    out.push({ what: 'dump', id: d.id, pos: d.pos, v: DUMP_WORTH * (DUMP_BASE + (1 - DUMP_BASE) * Math.min(1, d.stock / Math.max(1, dumpCap(world, d.owner)))), planes: 0 });
  }
  for (const w of fieldTargets(world, f, sees)) out.push({ what: 'field', id: w.b.id, pos: w.pos, v: w.v, planes: w.planes });
  return out;
}

/** So much is at `pos`. */
export interface Spot { readonly pos: V2; readonly v: number }
/** The same summed up by squares of `cellM`, each at the middle of what is in it, the most first. */
export function bySquares(ms: readonly Spot[], cellM: number): Spot[] {
  const by = new Map<number, { x: number; z: number; v: number }>();
  for (const { pos, v } of ms) {
    const k = Math.floor(pos.x / cellM) * 4096 + Math.floor(pos.z / cellM);
    const b = by.get(k);
    if (b) { b.x += pos.x * v; b.z += pos.z * v; b.v += v; } else by.set(k, { x: pos.x * v, z: pos.z * v, v });
  }
  return [...by.values()].map((b) => ({ pos: { x: b.x / b.v, z: b.z / b.v }, v: b.v })).sort((a, b) => b.v - a.v || a.pos.x - b.pos.x || a.pos.z - b.pos.z);
}
