import { AIR, type PlaneKind } from './airTable';
import { aaOver, buyPlane, friendsNear, planesOf, sendPlane, type Plane } from './air';
import { takesHull } from './naval/airSea';
import { knownFoes } from './knownFoes';
import { createDefenceBoard } from './defenceTable';
import { isSalvo } from './indirectTable';
import { spares } from './pactRules';
import { freeM, freeP } from './purse';
import { unitValue } from './strength';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.1 WHERE THE STAFF SENDS ITS AIRCRAFT. Both questions are asked when an aircraft is ready, and answered by worth:
 *
 *   recon    over the place where the most is known to stand that nobody sees now, places its own guns can reach first
 *            (that is what it is for: guns fire only at what is seen)
 *   attack   at the enemy that is SEEN now, where the two bombs take more than the sortie costs; nobody of ours beside him
 *
 * The player's place for the recon aircraft comes before the staff's; so does the place of his next strike.
 */
export function thinkAir(world: World, f: Faction): void {
  const say = f.air;
  if (say.auto) buyFor(world, f);
  for (const p of planesOf(world, f.id)) {
    if (p.state !== 'ready') continue;
    if (p.kind === 'recon') {
      const at = say.recon ?? (say.auto ? hiddenPlace(world, f) : null);
      if (at) sendPlane(p, at, null, say.recon !== null);
    } else if (say.strike) {
      sendPlane(p, say.strike, null, true);
      f.air.strike = null;
    } else if (say.auto) {
      const u = strikeTarget(world, f, p);
      if (u) sendPlane(p, u.pos, u.id, false);
    }
  }
}

/** Buys what is missing, the recon aircraft first, out of what is over: an aircraft never holds the army up. */
function buyFor(world: World, f: Faction): void {
  if (world.time < AIR.unlockS || f.besieged) return;
  for (const kind of ['recon', 'attack'] as PlaneKind[]) {
    const r = AIR.rows[kind];
    if (planesOf(world, f.id, kind).length >= r.most) continue;
    if (r.buyM <= freeM(f) * AIR.plan.buyShare && r.buyP <= freeP(f) * AIR.plan.buyShare) buyPlane(world, f, kind);
    return;
  }
}

/** The place where the most is known to stand unseen (null: nothing worth the flight). */
export function hiddenPlace(world: World, f: Faction): V2 | null {
  const P = AIR.plan;
  const known = knownFoes(world, f, (f.command.defence ??= createDefenceBoard()));
  const vis = world.visibleTo[f.id];
  const cells = new Map<number, { v: number; x: number; z: number }>();
  for (const id of Object.keys(known).map(Number)) {
    if (vis.has(id)) continue;
    const k = known[id];
    const key = Math.floor(k.x / P.cellM) * 4096 + Math.floor(k.z / P.cellM);
    const c = cells.get(key) ?? { v: 0, x: 0, z: 0 };
    c.v += k.v;
    c.x += k.x * k.v;
    c.z += k.z * k.v;
    cells.set(key, c);
  }
  const guns = world.unitsOf(f.id).filter((u) => u.hp > 0 && (u.def.id === 'howitzer' || isSalvo(u)));
  let best: V2 | null = null;
  let bv = P.hiddenMin as number;
  for (const c of cells.values()) {
    if (c.v < P.hiddenMin) continue;
    const at = { x: c.x / c.v, z: c.z / c.v };
    const v = c.v * (guns.some((g) => dist(g.pos, at) <= (isSalvo(g) ? g.primary!.range : P.gunReachM)) ? P.gunsMul : 1) * Math.pow(P.aaMul, aaOver(world, f.id, at));
    if (v > bv) { bv = v; best = at; }
  }
  return best;
}

const SC: Unit[] = [];

/** What a sortie takes at `at`, about, in the worth of what is seen there. */
function takes(world: World, f: number, at: V2): number {
  const P = AIR.plan;
  let v = 0;
  for (const u of world.spatial.query(at.x, at.z, AIR.bombRadiusM + 8, SC)) {
    if (u.hp <= 0 || !world.isHostile(f, u.owner) || !world.visibleTo[f].has(u.id)) continue;
    v += unitValue(u) * P.takes * (u.def.kind === 'vehicle' ? P.worth.vehicle : u.def.kind === 'crew' && u.def.id !== 'mg' ? P.worth.gun : P.worth.foot);
  }
  return v;
}

/** Whom an attacker goes for: the seen enemy round whom the bombs take the most, if that pays (null: nobody). */
export function strikeTarget(world: World, f: Faction, p: Plane): Unit | null {
  const P = AIR.plan;
  let best: Unit | null = null;
  let bv = AIR.rows.attack.refitM * P.paysMul;
  const going = world.planes.filter((o) => o !== p && o.owner === f.id && o.kind === 'attack' && o.state === 'out' && o.aim);
  // where the most stands together, roughly; only there it is worth looking closely
  const cells = new Map<number, { key: number; v: number; units: Unit[] }>();
  for (const id of world.visibleTo[f.id]) {
    const u = world.unitAlive(id);
    if (!u || u.fixed || !world.isHostile(f.id, u.owner) || spares(world, f.id, u.owner)) continue;
    const key = Math.floor(u.pos.x / P.strikeCellM) * 4096 + Math.floor(u.pos.z / P.strikeCellM);
    let c = cells.get(key);
    if (!c) cells.set(key, (c = { key, v: 0, units: [] }));
    c.v += unitValue(u);
    c.units.push(u);
  }
  for (const u of [...cells.values()].sort((a, b) => b.v - a.v || a.key - b.key).slice(0, P.strikeCells).flatMap((c) => c.units)) {
    if (going.some((o) => dist(o.aim!, u.pos) < AIR.aimReachM)) continue;
    let v = takes(world, f.id, u.pos) + (u.ship ? takesHull(world, u) : 0);
    if (v <= bv) continue;
    v *= Math.pow(P.aaMul, aaOver(world, f.id, u.pos));
    if (v > bv && !friendsNear(world, f.id, u.pos)) { bv = v; best = u; }
  }
  return best;
}
