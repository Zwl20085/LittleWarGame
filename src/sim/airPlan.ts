import { AIR, AIRFIELD, type PlaneKind } from './airTable';
import { buildCost, canBuild, startBuilding } from './econ';
import { enemyDistance } from './frontai';
import { linkedAt } from './supplyField';
import { dived } from './naval/ships';
import { airfield, canGo, fieldFor, fieldsOf, fieldTargets, fieldWorth, inReach, isField, TOWN_FIELD } from './airfields';
import { aaOver, callHome, fillWing, friendsNear, inTheAir, isFree, nearestReady, planesIn, planesOf, raiseWing, sendPlane, sendRaid, shortWing, turnRaid, wingsFor, wingsOf, type Plane, type Wing } from './air';
import { takesHull } from './naval/airSea';
import { knownFoes } from './knownFoes';
import { createDefenceBoard } from './defenceTable';
import { isMissile, isSalvo } from './indirectTable';
import { spares } from './pactRules';
import { backToStock, freeM, freeP, setAside } from './purse';
import { unitValue } from './strength';
import { allCircles, openCircles } from './groups/prepPlan';
import { beforeMain, lookSent, missileLook } from './groups/salvoPlan';
import { placeSeen } from './fireMission';
import { dumpTargets } from './dumpTargets';
import { placeOwner } from './settlements';
import type { Faction, Place, Unit } from './types';
import { angleDiff, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.1 WHERE THE STAFF SENDS ITS AIRCRAFT. Both questions are asked when an aircraft is ready, and answered by worth:
 *
 *   recon    over the ground our attack is to go into (groups/prepPlan.ts), then where a loaded missile looks for a crowd (salvoPlan.missileLook), else over the place where
 *            the most is known to stand that nobody sees now, places its own guns can reach first (that is what it is for: guns fire only at what is seen)
 *   attack   at the enemy that is SEEN now, where its bombs take more than the sortie costs; nobody of ours beside him
 *
 *   raid     over two or three of his towns on one way, all bombers together: where the most is known to stand, those before our main attack first
 *
 * A squadron that the player has an order for does that and nothing else (`obey`).
 */
export function thinkAir(world: World, f: Faction): void {
  payFor(world, f);
  for (const g of wingsFor(world, f.id)) if (g.order) obey(world, f, g);
  if (!f.air.auto) return;
  for (let at = coverPlace(world, f); at; at = coverPlace(world, f)) {
    const p = nearestReady(world, scouts(world, f), at);
    if (!p) break;
    sendPlane(world, p, at, null, false);
  }
  lookFor(world, f);
  for (const p of scouts(world, f)) {
    if (!canGo(world, p)) continue;
    const at = hiddenPlace(world, f);
    if (at) sendPlane(world, p, at, null, false);
  }
  for (const g of wingsOf(world, f.id)) {
    if (g.order) continue;
    const all = planesIn(world, g);
    const ready = all.filter((p) => canGo(world, p));
    if (g.kind === 'attack') strikeTogether(world, f, ready, all.length);
    else if (g.kind === 'bomber' && ready.length >= AIR.raid.least && ready.length >= all.length) {
      const stops = raidTarget(world, f, ready.length, airfield(world, ready[0]));
      if (stops) sendRaid(world, ready, stops, false);
    }
  }
}

/** The recon aircraft of the headquarters that are the staff's to send. */
const scouts = (world: World, f: Faction): Plane[] => planesOf(world, f.id, 'recon').filter((p) => isFree(world, p));

/**
 * What the player has ordered. A recon aircraft goes there again after every refit, until he hands it back. An attack or a raid is one sortie: those on their way with their bombs
 * turn to it if they are the half of it, else the whole squadron goes as soon as all of it is ready; then the order is done.
 */
function obey(world: World, f: Faction, g: Wing): void {
  const o = g.order!;
  const all = planesIn(world, g);
  if (o.kind === 'ground') {
    for (const p of all) callHome(world, p);
    return;
  }
  if (o.kind === 'home') {
    for (const p of all) callHome(world, p);
    if (!all.some((p) => inTheAir(p) || p.state === 'takeoff')) g.order = null;
    return;
  }
  let target: Unit | null = null;
  if (o.kind === 'unit') {
    target = world.unitAlive(o.id);
    // (one that is dead, or spared by now, is no target; one that is out of sight is looked for where he was seen)
    if (!target || !world.isHostile(f.id, target.owner) || spares(world, f.id, target.owner)) { g.order = null; return; }
    if (world.knows(f.id, target)) o.at = { x: target.pos.x, z: target.pos.z };
  }
  const at = o.at;
  if (g.kind === 'recon') {
    for (const p of all) {
      if (canGo(world, p)) sendPlane(world, p, at, null, true);
      else if (p.state === 'takeoff') { p.aim = { x: at.x, z: at.z }; p.ordered = true; }
      else if ((p.state === 'out' || p.state === 'over') && (!p.ordered || !p.aim || dist(p.aim, at) > AIR.followM)) { p.aim = { x: at.x, z: at.z }; p.state = 'out'; p.ordered = true; }
    }
    return;
  }
  const ready = all.filter((p) => canGo(world, p));
  if (g.kind === 'bomber') {
    const out = all.filter((p) => (p.state === 'out' || p.state === 'takeoff') && p.raid && p.raid.leg === 0 && p.raid.let === 0);
    if (out.length * 2 >= all.length && out.length > 0) {
      // (too near to come onto a line over it: they do what they are at, and go there next)
      if (dist(out[0], at) < AIR.raid.ownM) return;
      turnRaid(world, out, raidRoute(world, f, at, out[0]));
    } else if (ready.length >= Math.min(g.size, AIR.raid.least) && ready.length >= all.length) sendRaid(world, ready, raidRoute(world, f, at, airfield(world, ready[0])), true);
    else return;
    g.order = null;
    return;
  }
  const out = all.filter((p) => (p.state === 'out' || p.state === 'takeoff') && p.bombs > 0);
  if (all.length === 0 || (out.length * 2 < all.length && ready.length < all.length)) return;
  const go = [...out, ...ready];
  go.forEach((p, i) => {
    // (all on the one he named; at a place each beside the last)
    const side = target ? 0 : (i - (go.length - 1) / 2) * AIR.besideM;
    const h = headingTo(p, at) + Math.PI / 2;
    sendPlane(world, p, { x: at.x + Math.cos(h) * side, z: at.z + Math.sin(h) * side }, target?.id ?? null, true);
  });
  g.order = null;
}

/**
 * The one recon aircraft that looks for a loaded missile's target (salvoPlan.missileLook); the others scout as ever. The one that is at it goes on from a place where nothing was to the
 * next that is known of; else the first that is ready takes off for it, else one that circles for the staff goes over.
 */
function lookFor(world: World, f: Faction): void {
  // (one over the ground our attack goes into stays there)
  const covers = (p: Plane): boolean => !!p.aim && allCircles(f).some((c) => dist(p.aim!, c.at) < AIR.sightM);
  const mine = scouts(world, f).filter((p) => canGo(world, p) || (!p.ordered && !covers(p)));
  const at = mine.find((p) => p.id === f.salvo?.look?.plane && (p.state === 'takeoff' || p.state === 'out' || p.state === 'over'));
  if (at && at.state !== 'over') return;
  const p = at ?? mine.find((x) => canGo(world, x)) ?? mine.find((x) => x.state === 'over');
  if (!p) return;
  const look = missileLook(world, f, at ? p.id : -1);
  if (!look || (p.state === 'over' && !look.sure)) return;
  if (canGo(world, p)) sendPlane(world, p, look.at, null, false);
  else { p.aim = { x: look.at.x, z: look.at.z }; p.state = 'out'; }
  lookSent(f, p.id, look.at, !at);
}

/** What is no unit: a forward dump, or an airfield (`pos`: where the aircraft on it stand). */
interface Goal { readonly what: 'dump' | 'field'; readonly id: number; readonly pos: V2 }

/** The attackers that stand ready go in together, each at a target of its own near the first one's, the last ones at his. */
export function strikeTogether(world: World, f: Faction, pack: readonly Plane[], has: number): void {
  if (pack.length === 0 || pack.length < Math.min(AIR.plan.packN, has)) return;
  // (the covering fire of our attack first: where it is laid the ground falls to us)
  let first: Unit | Goal | null = null;
  for (const c of openCircles(f)) if (!first) first = strikeTarget(world, f, pack[0], c.at);
  first ??= strikeTarget(world, f, pack[0]);
  if (!first) return;
  sendAt(world, pack[0], first);
  for (const p of pack.slice(1)) {
    // (one is enough for a dump; on an airfield there is room for all)
    const u = strikeTarget(world, f, p, first.pos) ?? ('what' in first && first.what === 'dump' ? null : first);
    if (u) sendAt(world, p, u);
  }
}
function sendAt(world: World, p: Plane, t: Unit | Goal): void {
  const thing = 'what' in t;
  sendPlane(world, p, t.pos, thing ? null : t.id, false);
  if (thing) p.goal = { what: t.what, id: t.id };
}

/** What a raid can go over: his towns, and his airfields. */
interface Ground { readonly pos: V2; /** What it is worth of itself. */ readonly v: number }
function hisGround(world: World, f: Faction): Ground[] {
  const his = (o: number): boolean => o >= 0 && world.isHostile(f.id, o) && !spares(world, f.id, o);
  return [
    ...world.places.filter((p) => his(placeOwner(world, p))).map((p) => ({ pos: p.pos, v: AIR.raid.townWorth })),
    ...world.econ.filter((b) => isField(b) && !b.ruined && his(b.owner)).map((b) => { const w = fieldWorth(world, f.id, b); return { pos: b.pos, v: w.v * AIR.raid.fieldMul }; }),
  ];
}

/** What is known to stand in and round each of his towns, less for the guns over it; more before our main attack. */
function townWorths(world: World, f: Faction, towns: readonly Ground[]): Map<Ground, number> {
  const R = AIR.raid;
  const known = Object.values(knownFoes(world, f, (f.command.defence ??= createDefenceBoard())));
  return new Map(towns.map((t) => {
    const v = t.v + known.reduce((n, k) => n + (dist(k, t.pos) <= R.townM ? k.v : 0), 0);
    const main = beforeMain(f, t.pos, R.townM * 1.5) ? R.mainMul : 1;
    return [t, v * main * Math.pow(Math.sqrt(AIR.plan.aaMul), aaOver(world, f.id, t.pos))];
  }));
}

/** From `from` on: the towns that come next on the way, each the best of those not too far and not too much to one side. */
function goOn(from: V2, start: V2, worth: ReadonlyMap<Ground, number>): V2[] {
  const R = AIR.raid;
  const stops = [start];
  let h = headingTo(from, start);
  while (stops.length < R.legs) {
    const at = stops[stops.length - 1];
    let best: Ground | null = null;
    let bv = 0;
    for (const [t, v] of worth) {
      const d = dist(at, t.pos);
      const turn = Math.abs(angleDiff(h, headingTo(at, t.pos)));
      if (d < R.runM || d > R.nextM || turn > R.turnRad || stops.some((s) => dist(s, t.pos) < R.runM)) continue;
      const s = v * (1 - 0.5 * (turn / R.turnRad)) * (1 - 0.4 * (d / R.nextM));
      if (s > bv) { bv = s; best = t; }
    }
    if (!best) break;
    h = headingTo(at, best.pos);
    stops.push({ x: best.pos.x, z: best.pos.z });
  }
  return stops;
}

/** The player's raid from `from`: over the place he named first, and on from there. */
export const raidRoute = (world: World, f: Faction, at: V2, from: V2): V2[] => goOn(from, at, townWorths(world, f, hisGround(world, f)));

/** The staff's: the way that is worth most; null: none that pays. */
export function raidTarget(world: World, f: Faction, n: number, from: V2 = world.cityOf(f.id).exit): V2[] | null {
  const worth = townWorths(world, f, hisGround(world, f));
  const by = (s: V2): number => { for (const [t, v] of worth) if (dist(t.pos, s) < 1) return v; return 0; };
  let best: V2[] | null = null;
  let bv = AIR.rows.bomber.refitM * n * AIR.raid.paysMul;
  for (const t of worth.keys()) {
    const stops = goOn(from, { x: t.pos.x, z: t.pos.z }, worth);
    // (a way of one town only when he has no other)
    if (stops.length < Math.min(2, worth.size)) continue;
    const v = stops.reduce((a, s) => a + by(s), 0);
    if (v > bv) { bv = v; best = stops; }
  }
  return best;
}

/** What the staff's next money is for: a squadron that has lost some, else what its list (AIR.staff) has next that can be had (null: it has it all). */
type Want = { readonly kind: PlaneKind; readonly wing: Wing | null } | { readonly at: Place };
function wanted(world: World, f: Faction): Want | null {
  const short = shortWing(world, f.id);
  if (short) return { kind: short.kind, wing: short };
  const has = new Map<PlaneKind | 'field', number>();
  for (const g of wingsOf(world, f.id)) has.set(g.kind, (has.get(g.kind) ?? 0) + 1);
  has.set('field', world.econ.filter((b) => isField(b) && b.owner === f.id && !b.ruined).length - 1);
  for (const k of AIR.staff) {
    const n = has.get(k) ?? 0;
    if (n > 0) { has.set(k, n - 1); continue; }
    if (k === 'field') {
      const at = fieldSite(world, f);
      if (at) return { at };
    } else if (!f.air.without.includes(k) && world.time >= AIR.rows[k].unlockS - AIR.plan.saveS && fieldFor(world, f.id, k)) return { kind: k, wing: null };
  }
  return null;
}

/** The town where the staff builds its next airfield: as near to the enemy as is safe, and not beside one it has (null: none). */
export function fieldSite(world: World, f: Faction): Place | null {
  const plenty = { p: Infinity, m: Infinity };
  const own = fieldsOf(world, f.id);
  let best: Place | null = null;
  let bd = Infinity;
  for (const p of world.places) {
    if (!p.strip || canBuild(world, f, p, 'airfield', plenty) !== null || own.some((b) => dist(b.pos, p.strip!) < AIRFIELD.apartM)) continue;
    const d = enemyDistance(world, f.id, p.strip);
    if (d >= AIRFIELD.safeM && d < bd && linkedAt(world, f.id, p.pos)) { bd = d; best = p; }
  }
  return best;
}

/**
 * Sets aside for the refit of those that are back and for the next one, as the fleet does for its ships: an aircraft comes when its time has come, and never holds the army up.
 * While the player keeps the staff out of it, his squadrons are made good out of the stock.
 */
function payFor(world: World, f: Faction): void {
  const fund = f.airFund;
  if (!f.air.auto) {
    const g = shortWing(world, f.id);
    if (g) fillWing(world, f, g);
  }
  const back = f.air.auto ? planesOf(world, f.id).filter((p) => p.state === 'refit' && !p.paid).reduce((m, p) => m + AIR.rows[p.kind].refitM, 0) : 0;
  const next = f.air.auto && !f.besieged ? wanted(world, f) : null;
  const price = !next ? { p: 0, m: 0 } : 'at' in next ? buildCost(world, next.at, 'airfield', TOWN_FIELD) : { p: AIR.rows[next.kind].buyP, m: AIR.rows[next.kind].buyM };
  const need = { p: price.p, m: back + price.m };
  fund.want = fund.p < need.p || fund.m < need.m;
  if (!need.m && (fund.p > 0 || fund.m > 0)) Object.assign(fund, backToStock(f, fund.p, fund.m, world.data.rules));
  if (fund.want) {
    const a = setAside(world, f, 'air');
    const p = Math.min(a.p, freeP(f), Math.max(0, need.p - fund.p));
    // (what lies in the stock beyond what the army needs at hand is not waited for)
    const m = Math.min(Math.max(a.m, freeM(f) - AIR.plan.stockM), freeM(f), Math.max(0, need.m - fund.m));
    f.p -= p; f.m -= m;
    fund.p += p; fund.m += m;
  }
  if (!next || back) return;
  if ('at' in next) startBuilding(world, f, next.at.id, 'airfield', fund);
  else if (next.wing) fillWing(world, f, next.wing, fund);
  else raiseWing(world, f, next.kind, fund);
}

/**
 * Where our attack is to go in: the dearest circle of its covering fire (groups/prepPlan.ts) that nobody of ours looks at now, before anything else (null: all
 * are seen, one is on its way there, or his guns would have it down).
 */
export function coverPlace(world: World, f: Faction): V2 | null {
  const gone = planesOf(world, f.id, 'recon').filter((p) => p.aim && (p.state === 'takeoff' || p.state === 'out' || p.state === 'over'));
  const c = allCircles(f).find((x) => !placeSeen(world, f.id, x.at) && !gone.some((p) => dist(p.aim!, x.at) < AIR.sightM) && aaOver(world, f.id, x.at) < AIR.plan.coverAa);
  return c?.at ?? null;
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

/** Whom an attacker goes for: the seen enemy round whom the bombs take the most, or a forward dump or an airfield of his that is in sight, if that pays (null: nobody); `near`: not far from there. */
export function strikeTarget(world: World, f: Faction, p: Plane, near?: V2): Unit | Goal | null {
  const P = AIR.plan;
  let best: Unit | Goal | null = null;
  const reach = { kind: p.kind, base: p.base };
  let bv = AIR.rows.attack.refitM * P.paysMul;
  const going = world.planes.filter((o) => o !== p && o.owner === f.id && o.kind === 'attack' && (o.state === 'out' || o.state === 'takeoff') && o.aim);
  // where the most stands together, roughly; only there it is worth looking closely
  const cells = new Map<number, { key: number; v: number; units: Unit[] }>();
  for (const id of world.visibleTo[f.id]) {
    const u = world.unitAlive(id);
    if (!u || u.fixed || (u.ship && dived(world, u)) || (near && dist(near, u.pos) > P.packM) || !inReach(world, reach, u.pos) || !world.isHostile(f.id, u.owner) || spares(world, f.id, u.owner)) continue;
    const key = Math.floor(u.pos.x / P.strikeCellM) * 4096 + Math.floor(u.pos.z / P.strikeCellM);
    let c = cells.get(key);
    if (!c) cells.set(key, (c = { key, v: 0, units: [] }));
    c.v += unitValue(u) * (isMissile(u) ? P.worth.launcher : 1); // (or the place where it stands alone is not looked at)
    c.units.push(u);
  }
  for (const u of [...cells.values()].sort((a, b) => b.v - a.v || a.key - b.key).slice(0, P.strikeCells).flatMap((c) => c.units)) {
    if (going.some((o) => dist(o.aim!, u.pos) < AIR.aimReachM)) continue;
    let v = takes(world, f.id, u.pos) + (u.ship ? takesHull(world, u) : isMissile(u) ? unitValue(u) * P.takes * (P.worth.launcher - P.worth.gun) : 0); // (what is more in a missile truck counts for the bombs laid on it, not beside it)
    if (v <= bv) continue;
    v *= Math.pow(P.aaMul, aaOver(world, f.id, u.pos));
    if (v > bv && !friendsNear(world, f.id, u.pos)) { bv = v; best = u; }
  }
  const things: (Goal & { v: number })[] = [
    ...dumpTargets(world, f.id).map(({ d, v }) => ({ what: 'dump' as const, id: d.id, pos: d.pos, v })),
    ...fieldTargets(world, f.id).map((w) => ({ what: 'field' as const, id: w.b.id, pos: w.pos, v: w.v })),
  ];
  for (const d of things) {
    if ((near && dist(near, d.pos) > P.packM) || !inReach(world, reach, d.pos) || going.some((o) => dist(o.aim!, d.pos) < AIR.aimReachM)) continue;
    const s = (d.v + takes(world, f.id, d.pos)) * Math.pow(P.aaMul, aaOver(world, f.id, d.pos));
    if (s > bv && !friendsNear(world, f.id, d.pos)) { bv = s; best = d; }
  }
  return best;
}
