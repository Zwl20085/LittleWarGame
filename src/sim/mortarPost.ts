import { safeRear } from './frontai';
import { hostileMask } from './spatial';
import { placeFor } from './behaviorUtil';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0: WHERE A MORTAR STANDS (behaviorCrew.thinkArtillery). Guns fire only at what an own unit sees now
 * (observation.ts), and a mortar reaches 330 m at a walking pace of 1 m/s: it is of use only close behind squads that
 * see somebody. It used to walk to a post behind the middle of its whole front group, up to 900 m along the line, past
 * the fights on its way, whatever post its sector gave it. Now, the first of:
 *   1. backM behind the nearest own foot squad within reachM that has a seen enemy within contactM of it;
 *   2. the post of its sector (unitIntent, owner `sector`);
 *   3. backM behind the nearest squad of its own front that is on its way ahead of it: it moves with them.
 * None: the rule for every gun (crewai.gunPost). With an enemy it can hurt seen in its range it stays and is set up,
 * also while no target is worth a shell yet (workInReach). A capital siege has its own posts (siegeM).
 */
export const MORTAR_POST = {
  reachM: 600,
  contactM: 280,
  backM: 110,
  /** It keeps its post while the wanted one is within this of it (m); looks again every lookS (s). */
  keepM: 70,
  lookS: 3,
  /** The posts of a capital siege (crewai.gunPost) within this of the capital (m): a front plans its siege from 2 km away. */
  siegeM: 700,
  /** An enemy counts as work within this share of the range. */
  workRangeK: 0.95,
} as const;

/** A/B switch: off = the post of every gun. */
export const MORTAR_POST_AB = { on: true };

interface Post { at: number; pos: V2 | null }
const posts = new WeakMap<Unit, Post>();
const SC: Unit[] = [];
const SE: Unit[] = [];

const supports = (u: Unit, o: Unit): boolean => o.owner === u.owner && o.hp > 0 && !o.routing && !o.fixed && o.behavior !== 'retreat' && o.behavior !== 'recover' && (o.def.kind === 'infantry' || o.def.id === 'mg') && o.id !== u.id;

/** The nearest enemy of `o`'s side that is seen now within `r` of `o`. */
function seenNear(world: World, o: Unit, r: number): Unit | null {
  let best: Unit | null = null;
  let bd = r;
  for (const e of world.spatial.queryOwners(o.pos.x, o.pos.z, r, hostileMask(world, o.owner), SE)) {
    const d = dist(e.pos, o.pos);
    if (e.hp > 0 && d < bd && e.primary !== null && world.visibleTo[o.owner].has(e.id)) {
      bd = d;
      best = e;
    }
  }
  return best;
}

const from = (p: V2, away: V2, m: number): V2 => {
  const l = Math.max(1, dist(p, away));
  return { x: p.x + ((p.x - away.x) / l) * m, z: p.z + ((p.z - away.z) / l) * m };
};

function wanted(world: World, u: Unit, home: V2): V2 | null {
  const near = world.spatial.query(u.pos.x, u.pos.z, MORTAR_POST.reachM, SC).filter((o) => supports(u, o)).sort((a, b) => dist(a.pos, u.pos) - dist(b.pos, u.pos) || a.id - b.id);
  for (const o of near) {
    const e = seenNear(world, o, MORTAR_POST.contactM);
    if (e) return from(o.pos, e.pos, MORTAR_POST.backM);
  }
  if (u.intent?.owner === 'sector') return u.intent.goal;
  const ahead = near.find((o) => o.frontId === u.frontId && dist(o.pos, home) > dist(u.pos, home));
  return ahead ? from(ahead.pos, { x: 2 * ahead.pos.x - home.x, z: 2 * ahead.pos.z - home.z }, MORTAR_POST.backM) : null;
}

/** The mortar's own post, at least `safe` m from enemy ground; null: nobody to support near it. */
export function mortarPost(world: World, u: Unit, home: V2, safe: number): V2 | null {
  if (!MORTAR_POST_AB.on || u.def.id !== 'mortar') return null;
  const p = posts.get(u);
  if (p && world.time - p.at < MORTAR_POST.lookS) return p.pos;
  const w = wanted(world, u, home);
  let pos: V2 | null = null;
  if (w) {
    const q = safeRear(world, u.owner, w, home, safe);
    pos = p?.pos && dist(p.pos, q) < MORTAR_POST.keepM ? p.pos : placeFor(world, u, q, 40);
  }
  posts.set(u, { at: world.time, pos });
  return pos;
}

/** A mortar has somebody in range now that its side sees, that it can hurt and that is not running away. */
export function workInReach(world: World, u: Unit): boolean {
  const w = u.primary;
  if (!MORTAR_POST_AB.on || u.def.id !== 'mortar' || !w || u.ammo < w.ammoCost) return false;
  const r = w.range * MORTAR_POST.workRangeK;
  return world.spatial.findOwner(u.pos.x, u.pos.z, r, hostileMask(world, u.owner), (e) => e.hp > 0 && !e.routing && e.behavior !== 'retreat' && world.visibleTo[u.owner].has(e.id)
    && dist(e.pos, u.pos) >= w.minRange && e.def.kind !== 'vehicle') !== null;
}
