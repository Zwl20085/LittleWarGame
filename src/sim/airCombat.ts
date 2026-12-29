import { AIR, type PlaneKind } from './airTable';
import { inTheAir, knowsPlane, planesIn, wingById, type Plane, type Wing } from './air';
import { spares } from './pactRules';
import { placeOwner } from './settlements';
import type { Unit } from './types';
import { DEG, angleDiff, clamp, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * AIR COMBAT. It is flown, not rolled for: a fighter has to get its nose onto the other one, close by, and holds it there with its turning circle and its throttle; what it is told to do
 * (airPlan.ts, or the player) says only whom it looks at first:
 *
 *   patrol      over a place (`Plane.aim`): whoever comes near it
 *   intercept   a squadron of his (`Plane.with`): those first, wherever they are; an escort on its tail before them. A scout the staff sent them at is let go once it is off our ground
 *   escort      a squadron of ours (`Plane.with`): whoever goes for it first, then whoever comes near it
 *
 * The others have a gun at the back at most (`PlaneRow.rear`); those of a formation all bear on the same few. The pilots break off by themselves: badly hit, or against too many.
 */

/** What a fighter does now: where it flies to, how fast, and how high (null: as high as its kind flies). */
export interface Steer { readonly to: V2; readonly v: number; readonly y: number | null }

/** May aircraft of side `f` fire at this one? (One of a side that is let be only while he is after one of ours.) */
export const foeOf = (world: World, f: number, p: Plane): boolean => inTheAir(p) && p.hp > 0 && world.isHostile(f, p.owner) && (!spares(world, f, p.owner) || (p.foe !== null && world.planes.some((o) => o.id === p.foe && o.owner === f)));

/** The fighters of his in the air that side `f` knows of: who rules a piece of sky is asked of these (airPlan.ts). */
export const fightersKnown = (world: World, f: number): Plane[] => world.planes.filter((p) => p.kind === 'fighter' && (p.state === 'out' || p.state === 'over') && foeOf(world, f, p) && knowsPlane(world, f, p));

/** No two pilots turn quite alike: one in a circling fight gets behind the other in the end. */
export const pilot = (p: Plane): number => 1 + (((p.id * 37) % 13) - 6) / 50;

const speedNow = (world: World, p: Plane): number => Math.hypot(p.x - p.px, p.z - p.pz) / world.dt;
const middle = (ps: readonly Plane[]): V2 => ({ x: ps.reduce((n, p) => n + p.x, 0) / ps.length, z: ps.reduce((n, p) => n + p.z, 0) / ps.length });

const SC: Unit[] = [];
/** No fighter of these so near to it that a lone aircraft would be met there. */
export const clearSky = (his: readonly Plane[], at: V2): boolean => !his.some((p) => dist(p, at) < AIR.plan.skyM);

/** Is it over men, ships or a town of ours (`more`: or so much farther off)? */
export function overUs(world: World, f: number, at: V2, more = 0): boolean {
  const P = AIR.plan;
  return world.places.some((p) => placeOwner(world, p) === f && dist(p.pos, at) < P.townM + more) || world.spatial.query(at.x, at.z, P.overM + more, SC).some((u) => u.owner === f && u.hp > 0) || world.ships.some((u) => u.owner === f && u.hp > 0 && dist(u.pos, at) < P.overM + more);
}

/** The aircraft of a squadron that others can meet in the air. */
export const aloft = (world: World, g: Wing): Plane[] => planesIn(world, g).filter((p) => inTheAir(p) && p.hp > 0);

/** A fighter in the air, on its way out or at its place: every tick. It goes home (`state`) when there is nothing left for it to do. */
export function hunt(world: World, p: Plane): Steer {
  const F = AIR.fight;
  const r = AIR.rows.fighter;
  const thinks = (world.tick + p.id) % F.thinkTicks === 0;
  const on = { x: p.x + Math.cos(p.heading) * 100, z: p.z + Math.sin(p.heading) * 100 };
  const g = p.with === null ? null : wingById(world, p.with);
  const them = g ? aloft(world, g) : [];
  const ours = g !== null && g.owner === p.owner;
  if (thinks) {
    // (whom it was to meet is down, spared by now, or out of everybody's sight; whom it was to guard is home)
    const seen = ours ? them : them.filter((o) => foeOf(world, p.owner, o) && knowsPlane(world, p.owner, o));
    if (p.with !== null && !ours && seen.length > 0) { const n = nearest(seen, p); p.aim = { x: n.x, z: n.z }; }
    const lost = p.with !== null && (ours ? them.length === 0 && !planesIn(world, g!).some((o) => o.state === 'takeoff') : seen.length === 0 && (them.length === 0 || !p.aim || dist(p, p.aim) < F.lostM));
    // (one that only looks has been turned back when it is well off our ground, not just on the far side of its circle: that is what they were sent for)
    const turned = !ours && !p.ordered && seen.length > 0 && seen.every((o) => o.kind === 'recon' && !overUs(world, p.owner, o, AIR.plan.offM));
    if (lost || turned || beaten(world, p)) { p.state = 'home'; p.foe = null; return { to: on, v: r.speed, y: null }; }
    p.foe = pick(world, p, ours, them);
  }
  const foe = p.foe === null ? undefined : world.planes.find((o) => o.id === p.foe);
  if (foe && foeOf(world, p.owner, foe)) return chase(world, p, foe);
  p.foe = null;
  if (ours && them.length > 0) {
    // beside and above them, as fast as they go
    const c = middle(them);
    p.aim = c;
    const h = them[0].heading;
    const side = ((p.id % 4) - 1.5) * F.besideM;
    const to = { x: c.x + Math.cos(h) * F.aheadM - Math.sin(h) * side, z: c.z + Math.sin(h) * F.aheadM + Math.cos(h) * side };
    return { to: { x: to.x + Math.cos(h) * 60, z: to.z + Math.sin(h) * 60 }, v: clamp(speedNow(world, them[0]) + (dist(p, to) - 40) * 0.3, r.speed * F.slowest, r.speed), y: them[0].y + F.aboveM };
  }
  const aim = p.aim ?? on;
  if (p.with === null && p.state === 'out' && dist(p, aim) <= AIR.orbitM * 1.3) p.state = 'over';
  if (p.state !== 'over') return { to: aim, v: r.speed, y: null };
  const a = Math.atan2(p.z - aim.z, p.x - aim.x) + 0.6;
  return { to: { x: aim.x + Math.cos(a) * AIR.orbitM * 1.4, z: aim.z + Math.sin(a) * AIR.orbitM * 1.4 }, v: r.speed * 0.85, y: null };
}

const nearest = (ps: readonly Plane[], at: V2): Plane => ps.reduce((b, o) => (dist(o, at) < dist(b, at) ? o : b));

/** Hit too badly, or alone against too many: it breaks off. */
function beaten(world: World, p: Plane): boolean {
  const F = AIR.fight;
  if (p.hp < AIR.rows.fighter.hp * F.breakHp) return true;
  let his = 0;
  let mine = 0;
  for (const o of world.planes) {
    if (o.kind !== 'fighter' || !inTheAir(o) || dist(o, p) > F.countM) continue;
    if (o.owner === p.owner) mine++;
    else if (o.state !== 'home' && o.state !== 'landing' && foeOf(world, p.owner, o)) his++;
  }
  return his > mine * F.breakOdds;
}

/** Whom it goes for: near, in front, not one that others are at already, and the more what its task names first. */
function pick(world: World, p: Plane, guards: boolean, them: readonly Plane[]): number | null {
  const F = AIR.fight;
  let best: number | null = null;
  let bs = Infinity;
  const at = new Map<number, number>(); // (how many others of ours are at him)
  for (const m of world.planes) if (m !== p && m.foe !== null && m.owner === p.owner) at.set(m.foe, (at.get(m.foe) ?? 0) + 1);
  for (const o of world.planes) {
    if (!foeOf(world, p.owner, o)) continue;
    const d = dist(o, p);
    const named = p.with !== null && o.wing === p.with;
    const after = o.kind === 'fighter' && o.foe !== null && (o.foe === p.id || (guards && them.some((t) => t.id === o.foe)));
    if (d > (named ? F.farM : F.seeM) || (d > F.seeM && !knowsPlane(world, p.owner, o))) continue;
    // (it does not let itself be drawn away from its place)
    if (!named && !after && p.aim && dist(o, p.aim) > (guards ? F.guardM : F.patrolM) && d > F.nearM) continue;
    let s = d + 40 * Math.abs(angleDiff(p.heading, headingTo(p, o))) - F.first[o.kind];
    if (named) s -= F.namedM;
    if (after) s -= F.afterM;
    if (o.id === p.foe) s -= F.keepM;
    else s += (at.get(o.id) ?? 0) * F.sharedM;
    if (s < bs) { bs = s; best = o.id; }
  }
  return best;
}

/** After him: it aims a little ahead of him, throttles back behind him, and fires while he is before its nose. */
function chase(world: World, p: Plane, foe: Plane): Steer {
  const F = AIR.fight;
  const r = AIR.rows.fighter;
  const d = dist(p, foe);
  const his = speedNow(world, foe);
  const lead = Math.min(1.2, (d / r.speed) * 0.6) * his;
  const to = { x: foe.x + Math.cos(foe.heading) * lead, z: foe.z + Math.sin(foe.heading) * lead };
  const off = Math.abs(angleDiff(p.heading, headingTo(p, to)));
  if (d <= F.rangeM && off <= F.cone && Math.abs(p.y - foe.y) <= F.levelM && (world.tick + p.id) % F.everyTicks === 0) {
    shoot(world, p, foe, F.dps * F.everyTicks * world.dt * (1 - 0.4 * (d / F.rangeM)), [-1.6, 1.6]);
  }
  // (too near to turn onto him: past him, and round)
  if (d < 40 && off > 0.7) return { to: { x: p.x + Math.cos(p.heading) * 100, z: p.z + Math.sin(p.heading) * 100 }, v: r.speed, y: foe.y };
  const behind = off < 0.7 && Math.abs(angleDiff(p.heading, foe.heading)) < 0.8 && d < 200;
  return { to, v: behind ? clamp(his + (d - F.tailM) * 0.5, r.speed * F.slowest, r.speed) : r.speed, y: foe.y };
}

/** The guns at the back, all that bear: each at the nearest fighter. */
export function rearGuns(world: World): void {
  const T = AIR.fight.rearTicks;
  if (world.tick % T !== 0) return;
  const fighters = world.planes.filter((p) => p.kind === 'fighter' && inTheAir(p));
  if (fighters.length === 0) return;
  for (const p of world.planes) {
    const g = AIR.rows[p.kind].rear;
    if (!g || !inTheAir(p) || p.hp <= 0) continue;
    let at: Plane | null = null;
    let bd: number = g.rangeM;
    for (const o of fighters) { const d = dist(o, p); if (d < bd && foeOf(world, p.owner, o)) { bd = d; at = o; } }
    if (at) shoot(world, p, at, g.dps * T * world.dt, [0]);
  }
}

function shoot(world: World, p: Plane, foe: Plane, damage: number, guns: readonly number[]): void {
  const [c, s] = [Math.cos(p.heading), Math.sin(p.heading)];
  const j = world.rngCombat.normal() * 1.5;
  // (one report for two bursts: the ear does not count them)
  if (((world.tick + p.id) >> 2) % 2 === 0) world.emit({ t: 'muzzle', pos: { x: p.x + c * 4, y: p.y, z: p.z + s * 4 }, dir: headingTo(p, foe), big: false, weapon: 'coax_mg' });
  for (const b of guns) world.emit({ t: 'tracer', from: { x: p.x - s * b, y: p.y, z: p.z + c * b }, to: { x: foe.x + j, y: foe.y + j * 0.5, z: foe.z - j }, hit: true, weapon: 'mg' });
  strike(world, foe, damage, p.owner);
}

/** Damage to one in the air by side `by`: at the end of it, it falls. */
export function strike(world: World, p: Plane, damage: number, by: number): void {
  if (p.hp <= 0) return;
  p.hp -= damage;
  if (p.hp > 0) return;
  p.state = 'falling';
  p.left = 0;
  p.foe = null; p.raid = null; p.aim = null; p.targetId = null; p.goal = null;
  world.factions[p.owner].airTally.lost++;
  world.factions[by].airTally.downed++;
  world.emit({ t: 'explosion', pos: { x: p.x, y: p.y, z: p.z }, radius: 6, kind: 'he', weapon: 'plane_hit' });
  world.note(p.owner, 'log.planeLost', { plane: p.kind, x: Math.round(p.x), z: Math.round(p.z) }, 'warn');
  world.note(by, 'log.planeDowned', { plane: p.kind, x: Math.round(p.x), z: Math.round(p.z) }, 'info');
}

/** Shot down: it goes on the way it flew, faster and faster toward the ground. True: it has hit it. */
export function falling(world: World, p: Plane): boolean {
  p.left += world.dt;
  const v = AIR.rows[p.kind].speed * 0.8;
  p.heading += (p.id % 2 ? 1 : -1) * 28 * DEG * world.dt;
  p.x += Math.cos(p.heading) * v * world.dt;
  p.z += Math.sin(p.heading) * v * world.dt;
  p.y -= (4 + p.left * 11) * world.dt;
  const t = world.terrain;
  const ground = t.heightAt(clamp(p.x, 0, t.width), clamp(p.z, 0, t.depth));
  if (p.y > ground) return false;
  world.emit({ t: 'explosion', pos: { x: p.x, y: ground + 1, z: p.z }, radius: 9, kind: 'he', weapon: 'plane_crash' });
  return true;
}

/** Is a fighter of his so near that one that cannot fight had better go home? (Not while fighters of ours are with it.) */
export function chased(world: World, p: Plane, m: number): boolean {
  return !world.planes.some((o) => o.with === p.wing && o.owner === p.owner && inTheAir(o) && dist(o, p) < AIR.fight.seeM) && world.planes.some((o) => o.kind === 'fighter' && (o.state === 'out' || o.state === 'over') && dist(o, p) < m && foeOf(world, p.owner, o));
}

/** What an enemy squadron in the air is to the staff: those that bomb before those that look. */
export const THREAT: Readonly<Record<PlaneKind, number>> = { bomber: 3, attack: 2, fighter: 1, recon: 0 };
