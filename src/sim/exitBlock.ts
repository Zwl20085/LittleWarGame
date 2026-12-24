import { claim, takeable } from './unitIntent';
import { selectTarget } from './combat';
import { fortifyPost } from './command';
import { duelPerimeter } from './duelStorm';
import { isCommander, isSupplyTruck } from './formulas';
import { inWave } from './frontAssembly';
import { boundOrder, frontById } from './frontref';
import { moveTo, stop } from './movement';
import { pressTarget } from './press';
import { unitValue } from './roam';
import { hostileMask } from './spatial';
import type { Faction, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 exit blocks (user: "block them can help end the game"). The pressed side's detachments leave its
 * perimeter by the few ways its ground offers and take land behind the besiegers. `exitPosts` follows the
 * routes from every settlement outside to its capital (the shared capital flow field, so bridges, roads and
 * gaps come by themselves) and marks where they cross a circle outside the perimeter; the busiest crossings
 * get a blocking group (`foot` squads + `tanks` tanks) that holds a line across the way, facing the capital,
 * and stacks barricades there (command.fortifyPost). A post our own line already covers needs none; a group
 * facing `overmatch` x its strength goes back to the line and the post stays empty for `retryS`.
 *
 * ASSEMBLY_AB.siegeRing was looked at as the base and not used: it is the assembly line of the storming fronts,
 * one arc on our side of the capital, while the exits used lie on the flanks and the far side as well.
 */
export const BLOCK = {
  thinkS: 10,
  /** Crossing circle: the perimeter + this (m), within these bounds. */
  outsideM: 400,
  minR: 950,
  maxR: 1500,
  /** Exits are read again this often (s). */
  refreshS: 120,
  maxPosts: 6,
  /** Crossings closer than this are one exit (m). */
  mergeM: 260,
  foot: 4,
  tanks: 1,
  gapM: 28,
  /** At most this share of our combat units blocks. */
  maxShare: 0.08,
  /** Groups come from within this of the post (m). */
  pickM: 2200,
  /** Our line units (this many within this many m) already cover the exit. */
  coveredN: 8,
  coveredM: 250,
  overmatch: 2,
  localM: 350,
  retryS: 60,
  rideMinTripM: 600,
} as const;

/** A/B switch (scripts and tests). */
export const BLOCK_AB = { on: true };

export interface ExitPost { readonly id: number; readonly pos: V2; readonly weight: number }
interface Post extends ExitPost { emptyUntil: number }
interface Book { enemy: number; readAt: number; posts: Post[]; seq: number }

const books = new WeakMap<Faction, Book>();
const blocks = new WeakMap<Unit, number>();

/** Exits `f` blocks (probes, tests). */
export const blockPosts = (f: Faction): readonly ExitPost[] => books.get(f)?.posts ?? [];

/** `u` holds an exit block (infiltration.ts does not count it as its own screen). */
export const exitBlocker = (u: Unit): boolean => u.opRole === 'screen' && blocks.has(u);

function release(u: Unit): void {
  blocks.delete(u);
  if (u.opRole !== 'screen') return;
  u.opRole = 'line';
  u.opTarget = null;
  u.opObjective = null;
}

const placeWeight = (kind: string | undefined): number => (kind === 'city' ? 5 : kind === 'town' ? 3 : kind === 'point' ? 0.5 : 1);

/** Where the way `pts` (outside -> capital) last crosses the circle of radius r round hq, or null. */
export function crossing(pts: readonly V2[], hq: V2, r: number): V2 | null {
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i - 1];
    const b = pts[i];
    const da = dist(a, hq);
    const db = dist(b, hq);
    if (da < r || db > r) continue;
    const k = da - db > 1e-6 ? (da - r) / (da - db) : 0;
    return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k };
  }
  return null;
}

/** The busiest exits of `enemy`'s capital at radius r: crossings of the ways to every settlement outside, merged. */
export function exitPosts(world: World, enemy: number, r: number): { pos: V2; weight: number }[] {
  const hq = world.hqPos(enemy);
  const nav = world.nav(false, 35);
  const out: { pos: V2; weight: number }[] = [];
  for (const o of world.objectives) {
    if (dist(o.pos, hq) <= r) continue;
    const way = nav.pathByField(o.pos, hq);
    const p = way.ok ? crossing([o.pos, ...way.points], hq, r) : null;
    if (!p) continue;
    const w = placeWeight(o.kind);
    const near = out.find((x) => dist(x.pos, p) < BLOCK.mergeM);
    if (near) near.weight += w;
    else out.push({ pos: p, weight: w });
  }
  return out.sort((a, b) => b.weight - a.weight || a.pos.x - b.pos.x || a.pos.z - b.pos.z).slice(0, BLOCK.maxPosts);
}

function readPosts(world: World, f: Faction, enemy: number, b: Book): void {
  if (b.enemy === enemy && world.time - b.readAt < BLOCK.refreshS) return;
  const r = Math.max(BLOCK.minR, Math.min(BLOCK.maxR, duelPerimeter(world, f, enemy) + BLOCK.outsideM));
  const old = b.enemy === enemy ? b.posts : [];
  b.posts = exitPosts(world, enemy, r).map((p) => {
    const same = old.find((x) => dist(x.pos, p.pos) < BLOCK.mergeM);
    return same ? { ...same, weight: p.weight } : { id: b.seq++, pos: p.pos, weight: p.weight, emptyUntil: -Infinity };
  });
  b.enemy = enemy;
  b.readAt = world.time;
}

function free(world: World, f: Faction, u: Unit): boolean {
  if (u.hp <= u.def.maxHp * 0.6 || u.fixed || u.opRole !== 'line' || !takeable(u, 'detach') || u.behavior !== 'advance' || u.manual || u.spearhead || u.routing || u.rearming || u.rail) return false;
  if ((u.def.id !== 'infantry' && u.def.kind !== 'vehicle') || isSupplyTruck(u.def) || u.def.id === 'recon' || isCommander(u.def) || !u.primary || world.time - u.lastFiredAt <= 10) return false;
  const s = frontById(f, u.frontId);
  return !!s && !boundOrder(s) && !inWave(s, u);
}

const localValue = (world: World, p: V2, mask: number, f: number): number =>
  world.spatial.queryOwners(p.x, p.z, BLOCK.localM, mask).reduce((a, u) => a + (u.hp > 0 && !u.fixed && u.primary && world.knows(f, u) ? unitValue(u) : 0), 0);

function covered(world: World, f: Faction, p: V2): boolean {
  let n = 0;
  for (const u of world.spatial.queryOwners(p.x, p.z, BLOCK.coveredM, 1 << f.id)) if (u.hp > 0 && !u.fixed && u.opRole === 'line' && u.primary) n++;
  return n >= BLOCK.coveredN;
}

/** Place `i` of `n` on the line across the exit, facing the capital. */
export function blockSlot(p: V2, hq: V2, i: number, n: number): V2 {
  const across = headingTo(p, hq) + Math.PI / 2;
  const off = (i - (n - 1) / 2) * BLOCK.gapM;
  return { x: p.x + Math.cos(across) * off, z: p.z + Math.sin(across) * off };
}

/** Fill post `p` from `pool`; returns the number of units sent (nobody without a rifle squad). */
function man(world: World, enemy: number, p: Post, have: readonly Unit[], pool: Unit[], left: number): number {
  const want = [
    { n: BLOCK.foot - have.filter((u) => u.def.kind === 'infantry').length, kind: 'infantry' },
    { n: BLOCK.tanks - have.filter((u) => u.def.kind === 'vehicle').length, kind: 'vehicle' },
  ];
  const near = pool.filter((u) => dist(u.pos, p.pos) <= BLOCK.pickM).sort((a, b) => dist(a.pos, p.pos) - dist(b.pos, p.pos) || a.id - b.id);
  const pick = want.flatMap((w) => near.filter((u) => u.def.kind === w.kind).slice(0, Math.max(0, w.n))).slice(0, Math.max(0, left));
  const all = [...have, ...pick];
  if (pick.length === 0 || !all.some((u) => u.def.kind === 'infantry')) return 0;
  const hq = world.hqPos(enemy);
  all.forEach((u, i) => {
    const slot = blockSlot(p.pos, hq, i, all.length);
    if (!claim(u, 'detach')) return;
    u.opRole = 'screen';
    u.opObjective = null;
    u.opTarget = world.navFor(u).nearestPassable(slot, 60) ?? slot;
    blocks.set(u, p.id);
  });
  for (const u of pick) pool.splice(pool.indexOf(u), 1);
  return pick.length;
}

/** Blockers per post; those whose post is gone, or that rout, retreat or were taken over, go back to the line. */
function blockersByPost(b: Book, mine: readonly Unit[]): Map<number, Unit[]> {
  const groups = new Map<number, Unit[]>(b.posts.map((p) => [p.id, []]));
  for (const u of mine) {
    if (!blocks.has(u)) continue;
    const g = groups.get(blocks.get(u)!);
    if (!g || u.opRole !== 'screen' || u.behavior !== 'advance' || u.routing || u.manual) release(u);
    else g.push(u);
  }
  return groups;
}

/** Every thinkS (sim.step, each faction on its own tick): read the exits and man the blocks. */
export function thinkExitBlock(world: World, f: Faction): void {
  if ((world.tick + f.id * world.tickHz) % (BLOCK.thinkS * world.tickHz) !== 0) return;
  const mine = world.unitsOf(f.id).filter((u) => u.hp > 0 && !u.fixed && u.primary !== null);
  const enemy = BLOCK_AB.on ? pressTarget(world, f) : -1;
  if (enemy < 0) {
    for (const u of mine) if (blocks.has(u)) release(u);
    books.delete(f);
    return;
  }
  const b = books.get(f) ?? { enemy: -1, readAt: -Infinity, posts: [], seq: 1 };
  books.set(f, b);
  readPosts(world, f, enemy, b);
  const groups = blockersByPost(b, mine);
  const pool = mine.filter((u) => free(world, f, u));
  let left = Math.floor(mine.length * BLOCK.maxShare) - [...groups.values()].reduce((a, g) => a + g.length, 0);
  for (const p of b.posts) {
    const g = groups.get(p.id)!;
    const theirs = localValue(world, p.pos, hostileMask(world, f.id), f.id);
    if (theirs > 0 && theirs >= BLOCK.overmatch * localValue(world, p.pos, 1 << f.id, f.id)) {
      for (const u of g) release(u);
      p.emptyUntil = world.time + BLOCK.retryS;
      continue;
    }
    if (world.time >= p.emptyUntil && (g.length > 0 || !covered(world, f, p.pos))) left -= man(world, enemy, p, g, pool, left);
  }
}

/** Unit duty of a blocker (behavior.decide): hold the slot, fire at what comes, dig in when quiet. */
export function exitBlockDuty(world: World, u: Unit): boolean {
  if (!exitBlocker(u)) return false;
  const post = u.opTarget;
  const enemy = books.get(world.factions[u.owner])?.enemy ?? -1;
  if (!post || enemy < 0) {
    release(u);
    return false;
  }
  u.status = 'status.screening';
  const hq = world.hqPos(enemy);
  selectTarget(world, u, hq);
  if (dist(u.pos, post) > 12) {
    moveTo(world, u, post);
    return true;
  }
  const away = headingTo(hq, post);
  const behind = { x: post.x + Math.cos(away) * 50, z: post.z + Math.sin(away) * 50 };
  if (!world.unitAlive(u.targetId) && u.def.kind === 'infantry' && u.moraleState === 'normal' && fortifyPost(world, u, behind)) return true;
  stop(u);
  return true;
}

/** Blocker `u` has a trip worth a lift truck (liftRide.offerMoveLift). */
export const blockRide = (u: Unit): boolean => exitBlocker(u) && u.opTarget !== null && dist(u.pos, u.opTarget) >= BLOCK.rideMinTripM;
