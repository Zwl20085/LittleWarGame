import type { Plane } from '../air';
import { isFree, newPlane, newWing, planesIn, sendPlane } from '../air';
import type { PlaneKind } from '../airTable';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { hiddenPlace, strikeTogether } from '../airPlan';
import { clearSky, fightersKnown } from '../airCombat';
import { knownShips, specOf } from './ships';

/**
 * AIRCRAFT THAT FLY FROM SHIPS. They are aircraft like any other (air.ts flies them, anti-aircraft fire brings them down), only their field is a deck
 * (`Plane.ship`) and the ship feeds them from her magazines. A battleship has a float plane: it circles over what she shells, and so she sees it. A carrier has a scout, two fighters (airPlan.ts: at what comes, and with her attackers) and two attackers.
 */
export const SHIP_AIR = {
  carries: { battleship: [{ kind: 'recon', n: 1 }], carrier: [{ kind: 'recon', n: 1 }, { kind: 'fighter', n: 2 }, { kind: 'attack', n: 2 }] } as Readonly<Record<string, readonly { readonly kind: PlaneKind; readonly n: number }[] | undefined>>,
  /** What a sortie takes of the ship's magazines. */
  feed: { recon: 0.01, fighter: 0.015, attack: 0.035, bomber: 0.035 } as Readonly<Record<PlaneKind, number>>,
  /** She sends her spotter from this near to the station she makes for (m); it goes on to a place farther than this from the last (m). */
  sendM: 900, moveM: 180,
} as const;
/** Height of the deck an aircraft stands on (m over the water). */
export const DECK_M = 6.5;

/** The place of aircraft `id` on the ship: on the catapult aft; on a carrier in two rows on the after deck. */
export function deckOf(u: Unit, id: number): V2 {
  const L = specOf(u).lengthM;
  const on = u.def.arm === 'carrier';
  const a = on ? -L * 0.38 + (id % 5) * 11 : -L * 0.42;
  const b = on ? (id % 2 ? 4.5 : -4.5) : 0;
  return { x: u.pos.x + Math.cos(u.heading) * a - Math.sin(u.heading) * b, z: u.pos.z + Math.sin(u.heading) * a + Math.cos(u.heading) * b };
}

/** Puts aboard what ship `u` lacks of her aircraft, `most` of them; true: something was lacking. */
export function equip(world: World, u: Unit, most = 99): boolean {
  let n = 0;
  for (const c of SHIP_AIR.carries[u.def.id] ?? []) {
    const g = world.wings.find((x) => x.ship === u.id && x.kind === c.kind) ?? newWing(world, u.owner, c.kind, u.id, c.n, null);
    for (let has = planesIn(world, g).length; has < g.size && n < most; has++) { newPlane(world, g); n++; }
  }
  return n > 0;
}

/** An aircraft that is back on deck is made ready again out of the ship's magazines. */
export function deckFeeds(world: World, p: Plane): boolean {
  const u = world.unitAlive(p.ship);
  const need = SHIP_AIR.feed[p.kind];
  if (!u || u.ammo < need) return false;
  u.ammo -= need;
  return true;
}

export const spotterOf = (world: World, u: Unit): Plane | null => world.planes.find((p) => p.ship === u.id && p.kind === 'recon') ?? null;

/** Once a second for side `f`: where the aircraft of its ships go. */
export function shipAirSecond(world: World, f: Faction): void {
  const packs = new Map<number, { ready: Plane[]; has: number }>();
  for (const p of world.planes) {
    if (p.owner !== f.id || p.ship === null) continue;
    const u = world.unitAlive(p.ship);
    if (!u || !isFree(world, p)) continue;
    if (p.kind === 'recon') { if (u.def.arm === 'carrier') search(world, f, p); else spot(world, p, u); continue; }
    if (p.kind === 'fighter') continue; // (airPlan.ts, with those on land)
    let k = packs.get(u.id);
    if (!k) packs.set(u.id, (k = { ready: [], has: 0 }));
    k.has++;
    if (p.state === 'ready') k.ready.push(p);
  }
  // (her attackers go in together: at ships as at what stands on land)
  if (f.air.auto) for (const k of packs.values()) strikeTogether(world, f, k.ready, k.has);
}

/** A carrier's scout: where a hostile ship was last seen that is out of sight now, else where the most is hidden on land. */
function search(world: World, f: Faction, p: Plane): void {
  if (p.state !== 'ready' || !f.air.auto) return;
  let best: V2 | null = null;
  let bs = Infinity;
  const sky = fightersKnown(world, f.id);
  for (const k of knownShips(world, f.id)) if (!k.seen && k.u.primary && clearSky(sky, k.pos) && dist(k.pos, p) < bs) { bs = dist(k.pos, p); best = k.pos; }
  best ??= hiddenPlace(world, f);
  if (best) sendPlane(world, p, best, null, false);
}

function spot(world: World, p: Plane, u: Unit): void {
  const t = u.ship!.task;
  const at = (t.kind === 'support' || t.kind === 'bombard') && dist(u.pos, t.from) < SHIP_AIR.sendM ? t.at : null;
  if (p.state === 'ready' && at) { sendPlane(world, p, at, null, true); return; }
  if (p.state !== 'out' && p.state !== 'over') return;
  if (!at) p.state = 'home';
  else if (!p.aim || dist(p.aim, at) > SHIP_AIR.moveM) { p.aim = { x: at.x, z: at.z }; p.state = 'out'; }
}
