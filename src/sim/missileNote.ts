import { placeOwner } from './settlements';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** Whoever stands, or holds a town, this near the aim of a missile is told where it falls (m). */
const WARN_M = 170;
/** Does a missile on `p` concern side `f`? The one rule for the warning (tellLaunch) and for the ring on the ground (renderer.ringsUnder). */
export const underMissile = (world: World, f: number, p: V2): boolean =>
  world.unitsOf(f).some((u) => u.hp > 0 && dist(u.pos, p) <= WARN_M) || world.places.some((x) => dist(x.pos, p) <= WARN_M && placeOwner(world, x) === f);

/** A missile has gone up: that is seen from everywhere, so every enemy is told, and those it will fall on are told so. */
export function tellLaunch(world: World, owner: number, p: V2): void {
  const at = { x: Math.round(p.x), z: Math.round(p.z) };
  world.note(owner, 'log.missileAway', at, 'info');
  for (const e of world.factions) {
    if (!e.alive || !world.isHostile(owner, e.id)) continue;
    const his = underMissile(world, e.id, p);
    world.note(e.id, his ? 'log.missileInbound' : 'log.missileSeen', his ? at : {}, his ? 'warn' : 'info');
  }
}
