import type { Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { placeOwner } from '../settlements';
import { placeSeen } from '../fireMission';
import { dumpsOf } from '../supplyDumps';
import { gunReach, harbourOf, homeWorks, isSupplyShip, knownShips, ownWorth, shipWorth } from './ships';

/**
 * IS A PORT SUPPLIED BY SEA? (docs/NAVAL_DESIGN.md 3.4) 0 open, 1 threatened, 2 shut, the words of the supply trace. The state of a lane is
 * worked out by seaSupply.ts and kept in `Lane.link`; `seaLink` is the only answer, for the side itself and for one who looks at it from
 * outside. supplyField.ts asks it for ground that has no way home by land, and nobody else decides for himself.
 */
export const SEA_LINK = {
  /** Hostile warships this near the mouth of a port (m) stronger than those that guard it shut it; a working battery counts as `batteryWorth`. */
  blockadeM: 700, batteryWorth: 0.8,
  /** A lane with a hostile warship this near is threatened (m). */
  laneM: 480,
  /** From outside: a port is fed by sea when a supply ship of its side was seen this near (m). */
  seenM: 900,
} as const;

/** Can ships of `subject` use the port at `place`, as far as `viewer` knows? Whoever comes under the heavy guns of its home port only threatens it: that port can be shut from outside their reach alone. */
export function approach(world: World, subject: number, viewer: number, place: string): 0 | 1 | 2 {
  const h = harbourOf(world, place);
  if (!h) return 2;
  const p = world.places.find((q) => q.id === place);
  const heavy = p && placeOwner(world, p) === subject && homeWorks(p, subject) ? gunReach(world, p, subject) : 0;
  let foes = 0;
  let under = 0;
  const count = (u: Unit, at: V2): void => {
    if (dist(at, h.exit) > SEA_LINK.blockadeM) return;
    if (dist(at, h.quay) < heavy) under++;
    else foes += shipWorth(u);
  };
  if (viewer === subject) {
    for (const k of knownShips(world, subject)) if (k.u.primary) count(k.u, k.pos);
  } else {
    for (const u of world.ships) if (u.hp > 0 && u.primary && world.isHostile(subject, u.owner) && world.shown(viewer, u)) count(u, u.pos);
  }
  if (foes <= 0) return under > 0 ? 1 : 0;
  let own = 0;
  if (viewer === subject) own = ownWorth(world, subject, h.exit, SEA_LINK.blockadeM);
  else for (const u of world.ships) if (u.owner === subject && u.hp > 0 && u.primary && world.knows(viewer, u) && dist(u.pos, h.exit) <= SEA_LINK.blockadeM) own += shipWorth(u);
  if (p?.battery && p.battery.hp > 0) own += SEA_LINK.batteryWorth;
  return own >= foes ? 1 : 2;
}

/** Hostile warships side `f` knows of near the way `path`. */
export function laneFoes(world: World, f: number, path: readonly V2[]): Unit[] {
  const out: Unit[] = [];
  if (path.length === 0) return out;
  for (const k of knownShips(world, f)) {
    if (!k.u.primary) continue;
    for (let i = 0; i < path.length; i++) {
      const a = path[Math.max(0, i - 1)];
      const b = path[i];
      const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((k.pos.x - a.x) * (b.x - a.x) + (k.pos.z - a.z) * (b.z - a.z)) / l2)) : 0;
      if (dist(k.pos, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }) > SEA_LINK.laneM) continue;
      out.push(k.u);
      break;
    }
  }
  return out;
}

/** THE answer: how side `subject` supplies its port at `place` by sea, as `viewer` knows it. */
export function seaLink(world: World, subject: number, viewer: number, place: string): 0 | 1 | 2 {
  if (viewer === subject) return world.factions[subject].navy?.lanes.find((l) => l.dest === place)?.link ?? 2;
  const h = harbourOf(world, place);
  if (!h || approach(world, subject, viewer, place) === 2) return 2;
  for (const u of world.ships) {
    if (u.owner !== subject || u.hp <= 0 || !isSupplyShip(u)) continue;
    const at = world.knows(viewer, u) ? u.pos : world.lastSeen[viewer]?.get(u.id)?.pos;
    if (at && dist(at, h.exit) <= SEA_LINK.seenM) return 1;
  }
  return 2;
}

/** The pieces of ground without a way home by land (`compAt`: the component at a point, -1 none) that a port with an open lane feeds, or the stores a landing brought ashore (seaLift.ts) while they last. */
export function fedBySea(world: World, subject: number, viewer: number, home: number, compAt: (p: V2) => number): ReadonlySet<number> {
  const out = new Set<number>();
  for (const h of world.map.sea?.harbours ?? []) {
    const p = world.places.find((q) => q.id === h.place);
    const o = p && p.objIdx >= 0 ? world.objectives[p.objIdx] : null;
    if (!p || !o || o.owner !== subject || o.contested) continue;
    const c = compAt(p.pos);
    if (c >= 0 && c !== home && !out.has(c) && seaLink(world, subject, viewer, h.place) < 2) out.add(c);
  }
  for (const d of dumpsOf(world)) {
    if (d.owner !== subject || d.stock < 1 || !d.key.startsWith('sea:') || (viewer !== subject && !placeSeen(world, viewer, d.pos))) continue;
    const c = compAt(d.pos);
    if (c >= 0 && c !== home) out.add(c);
  }
  return out;
}
