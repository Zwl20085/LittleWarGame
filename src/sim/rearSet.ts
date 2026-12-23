import { enemyDistance } from './frontai';
import { defendingHome } from './homeOrders';
import { REAR_SET } from './rearTable';
import type { Faction, Objective } from './types';
import { angleDiff, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2: which places lie behind a side's own front line. The line is read from the front anchors (Front.front):
 * each manned front covers a sector round its bearing from the capital, and a place in that sector is behind it
 * when its distance along the bearing falls short of the anchor. Where no front stands (the back and the flanks)
 * everything out to `openReachM` is rear. Enter and leave values differ, so a place does not flicker.
 */
export interface FrontLineAt {
  readonly bearing: number;
  readonly depth: number;
}

/** Is `p` behind the lines seen from the capital `hq`? `was` = it was at the last look (hysteresis). Pure. */
export function behindLines(hq: V2, lines: readonly FrontLineAt[], p: V2, was: boolean): boolean {
  const d = dist(hq, p);
  const b = headingTo(hq, p);
  let best: FrontLineAt | null = null;
  let bestOff: number = REAR_SET.coverRad;
  for (const l of lines) {
    const off = Math.abs(angleDiff(b, l.bearing));
    if (off <= bestOff) {
      bestOff = off;
      best = l;
    }
  }
  const open = Math.max(REAR_SET.openReachM, best?.depth ?? 0) + (was ? REAR_SET.openSlackM : 0);
  if (d > open) return false;
  if (!best) return true;
  return d * Math.cos(bestOff) <= best.depth + (was ? REAR_SET.leaveBeyondM : -REAR_SET.enterShortM);
}

/** The lines of `f`'s manned fronts (a front called back to the capital is no line). */
export function frontLines(world: World, f: Faction): FrontLineAt[] {
  const manned = new Set<number>();
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && !u.fixed) manned.add(u.frontId);
  const hq = world.hqPos(f.id);
  return f.fronts.filter((s) => manned.has(s.id) && !defendingHome(s))
    .map((s) => ({ bearing: headingTo(hq, s.front), depth: dist(hq, s.front) }));
}

/** Clear of the enemy's side of the map: nearer to us than to any hostile capital, and (a place nobody hostile holds) off its ground. */
function ourSide(world: World, f: Faction, o: Objective, was: boolean): boolean {
  const d = dist(world.hqPos(f.id), o.pos);
  const share = was ? REAR_SET.leaveShare : REAR_SET.enterShare;
  for (const e of world.factions) {
    if (e.alive && e.id !== f.id && world.isHostile(f.id, e.id) && d > share * dist(world.hqPos(e.id), o.pos)) return false;
  }
  if (o.owner >= 0 && world.isHostile(f.id, o.owner)) return true;
  return enemyDistance(world, f.id, o.pos) >= (was ? REAR_SET.leaveEnemyM : REAR_SET.enterEnemyM);
}

/** Ids of the places behind `f`'s front line, own ones included (`prev` = the last answer). */
export function rearPlaces(world: World, f: Faction, prev: ReadonlySet<string>): Set<string> {
  const lines = frontLines(world, f);
  const hq = world.hqPos(f.id);
  const out = new Set<string>();
  for (const o of world.objectives) {
    const was = prev.has(o.id);
    if (behindLines(hq, lines, o.pos, was) && ourSide(world, f, o, was)) out.add(o.id);
  }
  return out;
}

/** A place `f` may take: nobody's, or a hostile side's. */
export const takeable = (world: World, f: number, o: Objective): boolean => o.owner !== f && (o.owner < 0 || world.isHostile(f, o.owner));
