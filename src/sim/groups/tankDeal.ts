import { hitOn, penAtRange } from '../armourFacing';
import { centerHeight, flightClear, muzzleHeight } from '../combat';
import { ROCKET } from '../rocketTeam';
import { yields } from '../routTactics';
import { hostileMask } from '../spatial';
import { unitValue } from '../strength';
import { hunts } from '../tankHunt';
import { armoured, hasAntiTank } from '../tacticsSense';
import { TACTICS } from '../tacticsTable';
import type { Unit } from '../types';
import { dist, headingTo, type V2 } from '../vec';
import type { World } from '../world';
import type { BattleGroup } from './contracts';
import { GROUP_EXEC } from './groupExec';

/**
 * A known tank whose gun reaches the foot of a battle group is the business of the GROUP, not of each squad by itself. Once a second the
 * group names who deals with it: whoever of its side has it under fire; else the anti-tank guns that are soonest at a place to fire from, of
 * its own and of the groups of the same operation (they go there: proposeFight `fight.tankGun`), and the launcher squads (tankHunt.ts).
 *
 * THE ORDER OF MARCH follows from that: a gun walks at half the pace of a squad, so the foot waits in cover (survive.tank) while the gun
 * comes up, and goes on under its fire. It goes on when somebody has the tank under fire and the odds round the body are ours; an attack
 * that has reached its objective goes on when somebody is named. If nobody can deal with the tank the foot stands, and `by` is empty:
 * that is what the force plan can read.
 *
 * Before, each squad halted by itself (tacticsThreat.avoidTank) and weighed nothing: 7-11 % of the foot of a superior side stood so.
 */
export interface TankDeal {
  id: number;
  /** Who deals with it (unit ids, ascending). */
  by: number[];
  /** One of them has had it under fire and still can reach it. */
  bears: boolean;
  /** The body is at least as strong as what is known round it. */
  odds: boolean;
}
export const DEAL = {
  /** Guns sent to one tank at most: the soonest. */
  guns: 2,
} as const;
export const DEAL_AB = { on: true };

const SC: Unit[] = [];
const fit = (o: Unit | null | undefined): o is Unit => !!o && o.hp > 0 && !o.routing && o.moraleState !== 'pinned' && o.ammo > 0 && hasAntiTank(o) && o.rail?.stage !== 'aboard';

/** Has `o` the tank under its gun, with a fair chance on the plate it is shown? */
export function bearsOn(world: World, o: Unit, t: Unit): boolean {
  const w = o.primary;
  if (!w || o.mounted || (o.setup !== undefined && o.setup !== 'set') || dist(o.pos, t.pos) > w.range) return false;
  if (hitOn(t.def, t.heading, headingTo(t.pos, o.pos), penAtRange(w, dist(o.pos, t.pos))).chance < ROCKET.closeChance) return false;
  return world.terrain.los(o.pos.x, o.y + muzzleHeight(o), o.pos.z, t.pos.x, t.y + centerHeight(t), t.pos.z) && flightClear(world, o, t);
}

/** Known tanks a side has to reckon with. */
const isThreat = (world: World, f: number, e: Unit): boolean => e.hp > 0 && !!e.primary && e.primary.penetration > 0 && armoured(e) && e.def.role === 'combat' && !yields(e) && e.rail?.stage !== 'aboard' && world.knows(f, e);

/** The side's strength round the body against what it knows there (the measure of groupExec.bodyOdds). */
function oddsAt(world: World, f: number, c: V2): boolean {
  const r = GROUP_EXEC.areaMaxM + GROUP_EXEC.enemyClearM;
  let own = 0;
  let foe = 0;
  for (const o of world.spatial.queryOwners(c.x, c.z, r, hostileMask(world, f) | (1 << f), SC)) {
    if (o.hp <= 0 || dist(o.pos, c) > r) continue;
    if (o.owner === f) { if (!o.routing) own += unitValue(o); } else if (world.knows(f, o)) foe += unitValue(o);
  }
  return own >= foe;
}

/** The order tick of a side: after the groups have given their tasks (command6.orderCommand). */
export function dealTanks(world: World, f: number, groups: readonly BattleGroup[]): void {
  if (!DEAL_AB.on) return;
  const tanks = world.aliveUnits.filter((e) => world.hostile[f]?.[e.owner] && isThreat(world, f, e));
  for (const g of groups) {
    if (!tanks.length || !g.task) { delete g.tanks; continue; }
    const foot: Unit[] = [];
    for (const id of g.members) { const u = world.unitAlive(id); if (u && u.def.kind === 'infantry' && !u.routing && !u.fixed) foot.push(u); }
    const near = tanks.filter((t) => foot.some((u) => dist(u.pos, t.pos) <= t.primary!.range * TACTICS.tankDangerK));
    if (!near.length) { delete g.tanks; continue; }
    const c = { x: 0, z: 0 };
    for (const u of foot) { c.x += u.pos.x / foot.length; c.z += u.pos.z / foot.length; }
    const odds = oddsAt(world, f, c);
    const op = g.task.opId;
    const guns: Unit[] = [];
    for (const o of groups) if (o === g || (op !== undefined && o.task?.opId === op)) for (const id of o.members) { const u = world.unitAlive(id); if (fit(u) && u.def.id === 'at_gun' && u.order6?.purpose !== 'withdraw') guns.push(u); }
    g.tanks = near.map((t) => {
      const old = g.tanks?.find((d) => d.id === t.id);
      const on: number[] = [];
      for (const o of world.spatial.queryOwners(t.pos.x, t.pos.z, TACTICS.senseR, 1 << f, SC)) {
        // (who had it under fire keeps it while it is in reach: a tank behind a bush for a moment is no new situation)
        if (fit(o) && ((old?.bears && old.by.includes(o.id) && dist(o.pos, t.pos) <= o.primary!.range * TACTICS.tankDangerK) || bearsOn(world, o, t))) on.push(o.id);
      }
      const by = new Set(on);
      if (!on.length) {
        const time = (o: Unit): number => Math.max(0, dist(o.pos, t.pos) - o.primary!.range) / o.def.speed;
        for (const o of [...guns].sort((a, b) => time(a) - time(b) || a.id - b.id).slice(0, DEAL.guns)) by.add(o.id);
      }
      for (const u of foot) if (hunts(world, u, t)) by.add(u.id);
      return { id: t.id, by: [...by].sort((a, b) => a - b), bears: on.length > 0, odds };
    });
  }
}

/** The group of `u` has this tank in hand: the squad goes on. */
export function inHand(g: BattleGroup | undefined, u: Unit, tankId: number): boolean {
  const d = g?.tanks?.find((x) => x.id === tankId);
  return !!d && d.odds && (d.bears || (u.order6?.purpose === 'take' && d.by.length > 0));
}

/** The tank this gun is named for and has not under fire yet, the nearest first. */
export function namedFor(world: World, g: BattleGroup | undefined, u: Unit): Unit | null {
  let best: Unit | null = null;
  const op = g?.task?.opId;
  const list = g && op !== undefined ? world.factions[u.owner].groups?.list.filter((o) => o === g || o.task?.opId === op) ?? [] : g ? [g] : [];
  for (const o of list) for (const d of o.tanks ?? []) {
    if (d.bears || !d.by.includes(u.id)) continue;
    const t = world.unitAlive(d.id);
    if (t && world.knows(u.owner, t) && (!best || dist(t.pos, u.pos) < dist(best.pos, u.pos))) best = t;
  }
  return best;
}
