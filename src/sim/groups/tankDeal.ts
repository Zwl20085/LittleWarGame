import { hitOn, penAtRange } from '../armourFacing';
import { centerHeight, flightClear, muzzleHeight } from '../combat';
import { ROCKET } from '../rocketTeam';
import { yields } from '../routTactics';
import { hostileMask } from '../spatial';
import { unitValue } from '../strength';
import { gunStep, hunts } from '../tankHunt';
import { armoured, hasAntiTank } from '../tacticsSense';
import { TACTICS } from '../tacticsTable';
import type { Unit } from '../types';
import { dist, headingTo, type V2 } from '../vec';
import type { World } from '../world';
import type { BattleGroup } from './contracts';
import { GROUP_EXEC } from './groupExec';

/**
 * A known tank whose gun reaches the foot of a battle group is the business of the GROUP, not of each squad by itself. Once a second the
 * group names who deals with it: whoever of its side has it under fire; else the anti-tank guns that are soonest there, of its own and of the
 * groups of the same operation, and free guns and tanks of its neighbours (`sendGuns`; they go there: proposeFight `fight.tankGun`), and the
 * launcher squads (tankHunt.ts).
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
  /** Guns sent to one tank at most: the soonest. (Every tank gets its first before one gets a second: tankDeal.sendGuns. One gun against one tank is an even fight.) */
  guns: 3,
} as const;
export const DEAL_AB = { on: true };

const SC: Unit[] = [];
const fit = (o: Unit | null | undefined): o is Unit => !!o && o.hp > 0 && !o.routing && o.moraleState !== 'pinned' && o.ammo > 0 && hasAntiTank(o) && o.rail?.stage !== 'aboard';

/** Has `o` the tank under its gun, with a fair chance on the plate it is shown? */
export function bearsOn(world: World, o: Unit, t: Unit): boolean {
  const w = o.primary;
  if (!w || o.mounted || (o.def.setupSeconds > 0 && o.setup !== 'set') || dist(o.pos, t.pos) > w.range) return false;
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

const isGun = (o: Unit): boolean => o.def.id === 'at_gun';
/** Free to go for another group (the raiders never are): at its post (not on a march, an assault or a retreat), nothing to fire at (`had`: it is on its way already), and not under the player's order. */
const spare = (g: BattleGroup, o: Unit, had: boolean): boolean => g.kind !== 'raiders' && !g.task?.byPlayer && (had || o.targetId === null) && !!o.order6 && (o.order6.purpose === 'standBy' || o.order6.purpose === 'hold' || o.order6.purpose === 'denyArmour');

/** The order tick of a side: after the groups have given their tasks (command6.orderCommand). */
export function dealTanks(world: World, f: number, groups: readonly BattleGroup[]): void {
  if (!DEAL_AB.on) return;
  const tanks = world.aliveUnits.filter((e) => world.hostile[f]?.[e.owner] && isThreat(world, f, e));
  /** Each tank once for the side: the groups it is near, and who deals with it. */
  const rows = new Map<number, { t: Unit; of: BattleGroup[]; was: number[]; on: number[]; by: number[] }>();
  const feet = new Map<BattleGroup, { foot: Unit[]; near: Unit[]; odds: boolean }>();
  for (const g of groups) {
    const old = g.tanks;
    delete g.tanks;
    if (!tanks.length || !g.task) continue;
    const foot: Unit[] = [];
    for (const id of g.members) { const u = world.unitAlive(id); if (u && u.def.kind === 'infantry' && !u.routing && !u.fixed) foot.push(u); }
    const near = tanks.filter((t) => foot.some((u) => dist(u.pos, t.pos) <= t.primary!.range * TACTICS.tankDangerK));
    if (!near.length) continue;
    const c = { x: 0, z: 0 };
    for (const u of foot) { c.x += u.pos.x / foot.length; c.z += u.pos.z / foot.length; }
    feet.set(g, { foot, near, odds: oddsAt(world, f, c) });
    for (const t of near) {
      let r = rows.get(t.id);
      if (!r) rows.set(t.id, (r = { t, of: [], was: [], on: [], by: [] }));
      r.of.push(g);
      const d = old?.find((x) => x.id === t.id);
      if (d) for (const id of d.by) if (!r.was.includes(id)) r.was.push(id);
      if (d?.bears) r.on.push(...d.by.filter((id) => !r.on.includes(id)));
    }
  }
  if (!rows.size) return;
  const busy = new Set<number>();
  for (const r of rows.values()) {
    const had = r.on;
    r.on = [];
    for (const o of world.spatial.queryOwners(r.t.pos.x, r.t.pos.z, TACTICS.senseR, 1 << f, SC)) {
      // (who had it under fire keeps it while it is in reach: a tank behind a bush for a moment is no new situation)
      if (fit(o) && ((had.includes(o.id) && dist(o.pos, r.t.pos) <= o.primary!.range * TACTICS.tankDangerK) || bearsOn(world, o, r.t))) { r.on.push(o.id); busy.add(o.id); }
    }
  }
  sendGuns(world, groups, [...rows.values()].filter((r) => !r.on.length), busy);
  for (const [g, x] of feet) g.tanks = x.near.map((t) => {
    const r = rows.get(t.id)!;
    const by = new Set([...r.on, ...r.by]);
    for (const u of x.foot) if (hunts(world, u, t)) by.add(u.id);
    return { id: t.id, by: [...by].sort((a, b) => a - b), bears: r.on.length > 0, odds: x.odds };
  });
}

/**
 * Who goes to the tanks nobody has under fire. A gun goes to ONE tank and stays with it while there is a place to fire at it from; every tank
 * gets its first gun before one gets a second. Asked are the guns of the groups it is near and of their operations, and whoever of the
 * neighbours is free (`spare`; tanks too) and has no farther to go than one looks for a tank (TACTICS.senseR).
 * (Each group named guns by itself before: one gun was named for five tanks and went to and fro between them, and guns 1200 m away were named.)
 */
function sendGuns(world: World, groups: readonly BattleGroup[], open: readonly { t: Unit; of: BattleGroup[]; was: number[]; by: number[] }[], busy: Set<number>): void {
  if (!open.length) return;
  const pairs: { o: Unit; r: (typeof open)[number]; s: number; had: boolean }[] = [];
  for (const g of groups) for (const id of g.members) {
    const o = world.unitAlive(id);
    if (!fit(o) || o.manual || busy.has(id) || o.order6?.purpose === 'withdraw' || (!isGun(o) && !(armoured(o) && o.def.role === 'combat'))) continue;
    for (const r of open) {
      const way = Math.max(0, dist(o.pos, r.t.pos) - o.primary!.range);
      const own = isGun(o) && r.of.includes(g);
      const op = isGun(o) && g.task?.opId !== undefined && r.of.some((x) => x.task?.opId === g.task!.opId);
      const had = r.was.includes(id);
      if (own || (way <= TACTICS.senseR && (op || spare(g, o, had)))) pairs.push({ o, r, s: way / o.def.speed, had });
    }
  }
  pairs.sort((a, b) => Number(b.had) - Number(a.had) || a.s - b.s || a.o.id - b.o.id || a.r.t.id - b.r.t.id);
  for (let n = 1; n <= DEAL.guns; n++) for (const p of pairs) {
    if (busy.has(p.o.id) || p.r.by.length >= n || !gunStep(world, p.o, p.r.t)) continue;
    p.r.by.push(p.o.id);
    busy.add(p.o.id);
  }
}

/** The group of `u` has this tank in hand: the squad goes on. */
export function inHand(g: BattleGroup | undefined, u: Unit, tankId: number): boolean {
  const d = g?.tanks?.find((x) => x.id === tankId);
  return !!d && d.odds && (d.bears || (u.order6?.purpose === 'take' && d.by.length > 0));
}

/** The tank this gun is named for and has not under fire yet. */
export function namedFor(world: World, u: Unit): Unit | null {
  for (const g of world.factions[u.owner].groups?.list ?? []) for (const d of g.tanks ?? []) {
    if (d.bears || !d.by.includes(u.id) || (!isGun(u) && !armoured(u))) continue;
    const t = world.unitAlive(d.id);
    if (t && world.knows(u.owner, t)) return t;
  }
  return null;
}
