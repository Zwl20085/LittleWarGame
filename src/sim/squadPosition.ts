import { shieldBuilding } from './buildings';
import { inCircle, type Circle } from './captureHold';
import { worthOf } from './protection';
import { POSITION, REFLEX } from './squadTable';
import { onCrest } from './squadState';
import { claimSpot, inOpen, spotTaken } from './tacticsCover';
import { coverSpot } from './terrainai';
import { trenchProtection, nearestTrenchSlot } from './trenchSlots';
import type { Unit } from './types';
import { angleDiff, dist, headingTo, type V2 } from './vec';
import { WORKS } from './works';
import type { World } from './world';

/**
 * 5.2 positions, not slots: in contact the slot is the anchor of a search. The squad takes the best place within its
 * leash, by protection against the enemy's direction and field of fire to him; places are claimed (tacticsCover).
 */
export interface Search { readonly anchor: V2; readonly leashM: number; readonly threat: V2; readonly target: Unit | null; readonly reachM: number; /** Not outside this circle (a capture). */ readonly keepIn?: Circle | null; /** 6.0: nor outside this ground (its task's area). */ readonly inside?: (p: V2) => boolean }

/** Share of rifle fire kept off at p against fire from `threat` (1 = all). `u` null: a place, else where `u` stands now. */
export function coverWorth(world: World, u: Unit, p: V2, threat: V2, here: boolean): number {
  const crest = onCrest(world, p, headingTo(p, threat)) ? POSITION.crestWorth : 0;
  if (here && !inOpen(world, u)) {
    if (trenchProtection(u) !== null) return worthOf('trench');
    if (u.worksFacing !== null) return Math.abs(angleDiff(u.worksFacing, headingTo(p, threat))) <= WORKS.frontArc ? worthOf('work') : 0;
    if (u.fortId !== null) return worthOf('field');
  }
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
  const bay = nearestTrenchSlot(world, s.anchor.x, s.anchor.z, u.owner, s.leashM);
  if (bay && Math.abs(angleDiff(bay.facing, headingTo(bay.pos, s.threat))) <= WORKS.frontArc) out.push({ p: bay.pos, worth: worthOf('trench') });
  for (const f of world.forts) {
    if (f.kind !== 'field_cover' || f.progress < 1 || f.hp <= 0 || (f.occupant !== null && f.occupant !== u.id) || world.isHostile(u.owner, f.owner)) continue;
    if (dist(f.pos, s.anchor) <= s.leashM) out.push({ p: f.pos, worth: worthOf('field') });
  }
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

interface Taken { p: V2 | null; at: number; until: number }
const taken = new WeakMap<Unit, Taken>();
const budget = new WeakMap<World, { tick: number; n: number }>();

/** One of the tick's searches, if there is one left. */
function granted(world: World): boolean {
  let b = budget.get(world);
  if (!b) budget.set(world, (b = { tick: -1, n: 0 }));
  if (b.tick !== world.tick) { b.tick = world.tick; b.n = 0; }
  return b.n++ < POSITION.perTick;
}

/** Where `u` should go (null: stay here): the place it is on its way to, or a new search when one is due and the tick has one left. */
export function takePosition(world: World, u: Unit, s: Search): V2 | null {
  let m = taken.get(u);
  if (!m) taken.set(u, (m = { p: null, at: -1e9, until: -1e9 }));
  if (m.p && (world.time > m.until || dist(m.p, u.pos) <= POSITION.hereM)) m.p = null;
  if (m.p && !inCircle(s.keepIn ?? null, m.p)) m.p = null; // chosen before it stood in the circle
  if (m.p) return m.p;
  if (world.time - m.at < POSITION.everyS || !granted(world)) return null;
  m.at = world.time;
  const p = bestPosition(world, u, s);
  if (!p) return null;
  claimSpot(world, u, p);
  m.p = { x: p.x, z: p.z };
  m.until = world.time + 25;
  return m.p;
}

/** Forget a run in progress (pinned, broken, going forward). */
export function dropPosition(u: Unit): void {
  const m = taken.get(u);
  if (m) m.p = null;
}
