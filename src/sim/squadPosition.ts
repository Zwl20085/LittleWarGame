import { shieldBuilding } from './buildings';
import { inCircle, type Circle } from './captureHold';
import { worthOf } from './protection';
import { POSITION, REFLEX } from './squadTable';
import { onCrest } from './squadState';
import { spotTaken } from './tacticsCover';
import { coverSpot } from './terrainai';
import type { Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 positions, not slots: in contact the slot is the anchor of a search. The squad takes the best place within its
 * leash, by protection against the enemy's direction and field of fire to him; places are claimed (tacticsCover).
 */
export interface Search { readonly anchor: V2; readonly leashM: number; readonly threat: V2; readonly target: Unit | null; readonly reachM: number; /** Not outside this circle (a capture). */ readonly keepIn?: Circle | null; /** 6.0: nor outside this ground (its task's area). */ readonly inside?: (p: V2) => boolean }

/** Share of rifle fire kept off at p against fire from `threat` (1 = all). `u` null: a place, else where `u` stands now. */
export function coverWorth(world: World, u: Unit, p: V2, threat: V2, here: boolean): number {
  const crest = onCrest(world, p, headingTo(p, threat)) ? POSITION.crestWorth : 0;
  if (here && u.fortId !== null) return worthOf('work');
  const light = world.terrain.coverAt(p.x, p.z) > 0 || shieldBuilding(world, p, threat) >= 0;
  return (light ? worthOf('light') : 0) + crest;
}

/** Does a man at p see (and reach) `t`? */
function covers(world: World, u: Unit, p: V2, t: Unit): boolean {
  if (dist(p, t.pos) > (u.primary?.range ?? 0) * POSITION.rangeK) return false;
  return world.terrain.los(p.x, world.terrain.heightAt(p.x, p.z) + 1.4, p.z, t.pos.x, t.y + 0.9, t.pos.z);
}

/** Score of standing at p; `worth`: cover there (coverWorth, or a work's). */
export function scoreAt(world: World, u: Unit, p: V2, worth: number, s: Search): number {
  const range = u.primary?.range ?? 100;
  const nearer = Math.max(0, dist(u.pos, s.threat) - dist(p, s.threat));
  return worth * POSITION.wCover
    + (s.target ? (covers(world, u, p, s.target) ? POSITION.wSee : -POSITION.wSee) : 0)
    - (dist(p, u.pos) / REFLEX.coverReachM) * POSITION.wRun
    - (dist(p, s.anchor) / s.leashM) * POSITION.wAnchor
    - (nearer / range) * POSITION.wCloser;
}

export function candidates(world: World, u: Unit, s: Search): { p: V2; worth: number }[] {
  const out: { p: V2; worth: number }[] = [];
  const spots: V2[] = [];
  const c = coverSpot(world, u, s.anchor, s.leashM, s.threat);
  if (c) spots.push({ x: c.x, z: c.z });
  const a0 = headingTo(s.anchor, s.threat);
  for (const r of POSITION.rings) for (let i = 0; i < POSITION.bearings; i++) {
    const a = a0 + (i * 2 * Math.PI) / POSITION.bearings;
    spots.push({ x: s.anchor.x + Math.cos(a) * r * s.leashM, z: s.anchor.z + Math.sin(a) * r * s.leashM });
  }
  for (const p of spots) out.push({ p, worth: coverWorth(world, u, p, s.threat, false) });
  return out;
}

export const usable = (world: World, u: Unit, p: V2): boolean =>
  world.terrain.inBounds(p.x, p.z) && world.terrain.buildingH(p.x, p.z) <= 0 && world.navFor(u).passable(p) && !spotTaken(world, u, p);

/** The best place for `u` (null: where it stands is as good). Not budgeted: see takePosition. */
export function bestPosition(world: World, u: Unit, s: Search): V2 | null {
  const here = scoreAt(world, u, u.pos, coverWorth(world, u, u.pos, s.threat, true), s);
  let best: V2 | null = null;
  let bs = here + POSITION.gain;
  for (const c of candidates(world, u, s)) {
    const d = dist(c.p, u.pos);
    if (d > s.reachM || d < POSITION.hereM || (c.worth <= 0 && s.target === null) || !inCircle(s.keepIn ?? null, c.p) || s.inside?.(c.p) === false) continue;
    const v = scoreAt(world, u, c.p, c.worth, s);
    if (v <= bs || !usable(world, u, c.p)) continue;
    bs = v;
    best = c.p;
  }
  return best;
}


