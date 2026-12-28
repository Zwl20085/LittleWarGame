import { AIR, type PlaneKind } from './airTable';
import { dived } from './naval/ships';
import { aaOver, buyPlane, friendsNear, mostPlanes, nearestReady, planesFor, planesOf, sendPlane, sendRaid, wingOf, type Plane } from './air';
import { takesHull } from './naval/airSea';
import { knownFoes } from './knownFoes';
import { createDefenceBoard } from './defenceTable';
import { isMissile, isSalvo } from './indirectTable';
import { spares } from './pactRules';
import { backToStock, freeM, freeP, setAside } from './purse';
import { unitValue } from './strength';
import { openCircles } from './groups/prepPlan';
import { beforeMain, lookSent, missileLook } from './groups/salvoPlan';
import { placeSeen } from './fireMission';
import { dumpTargets } from './dumpTargets';
import { placeOwner } from './settlements';
import type { Dump } from './supplyDumps';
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
 * The player's place for the recon aircraft comes before the staff's; so does the place of his next strike.
 */
export function thinkAir(world: World, f: Faction): void {
  const say = f.air;
  payFor(world, f);
  // (his place is for one of them: whichever is ready while none is there)
  let his = say.recon !== null && !planesFor(world, f.id, 'recon').some((p) => p.ordered && (p.state === 'out' || p.state === 'over'));
  if (say.recon && his) {
    const p = nearestReady(world, planesFor(world, f.id, 'recon'), say.recon);
    if (p) { sendPlane(p, say.recon, null, true); his = false; }
  }
  if (say.auto && !his) {
    for (let at = coverPlace(world, f); at; at = coverPlace(world, f)) {
      const p = nearestReady(world, planesOf(world, f.id, 'recon'), at);
      if (!p) break;
      sendPlane(p, at, null, false);
    }
    lookFor(world, f);
  }
  if (say.strike) {
    const p = nearestReady(world, planesFor(world, f.id, 'attack'), say.strike);
    if (p) { sendPlane(p, say.strike, null, true); f.air.strike = null; }
  }
  const pack: Plane[] = [];
  for (const p of planesOf(world, f.id)) {
    if (p.state !== 'ready' || p.kind === 'bomber') continue;
    if (p.kind === 'recon') {
      const at = say.auto ? hiddenPlace(world, f) : null;
      if (at) sendPlane(p, at, null, false);
    } else if (say.auto) pack.push(p);
  }
  strikeTogether(world, f, pack);
  raid(world, f);
}

/**
 * The one recon aircraft that looks for a loaded missile's target (salvoPlan.missileLook); the others scout as ever. The one that is at it goes on from a place where nothing was to the
 * next that is known of; else the first that is ready takes off for it, else one that circles for the staff goes over.
 */
function lookFor(world: World, f: Faction): void {
  // (one over the ground our attack goes into stays there)
  const covers = (p: Plane): boolean => !!p.aim && (f.prep?.circles ?? []).some((c) => dist(p.aim!, c.at) < AIR.sightM);
  const mine = planesOf(world, f.id, 'recon').filter((p) => p.state === 'ready' || (!p.ordered && !covers(p)));
  const at = mine.find((p) => p.id === f.salvo?.look?.plane && (p.state === 'out' || p.state === 'over'));
  if (at?.state === 'out') return;
  const p = at ?? mine.find((x) => x.state === 'ready') ?? mine.find((x) => x.state === 'over');
  if (!p) return;
  const look = missileLook(world, f, at ? p.id : -1);
  if (!look || (p.state === 'over' && !look.sure)) return;
  if (p.state === 'ready') sendPlane(p, look.at, null, false);
  else { p.aim = { x: look.at.x, z: look.at.z }; p.state = 'out'; }
  lookSent(f, p.id, look.at, !at);
}

/** The attackers that stand ready go in together, each at a target of its own near the first one's, the last ones at his. */
export function strikeTogether(world: World, f: Faction, pack: readonly Plane[], has = planesOf(world, f.id, 'attack').length): void {
  if (pack.length === 0 || pack.length < Math.min(AIR.plan.packN, has)) return;
  // (the covering fire of our attack first: where it is laid the ground falls to us)
  let first: Unit | Dump | null = null;
  for (const c of openCircles(f)) if (!first) first = strikeTarget(world, f, pack[0], c.at);
  first ??= strikeTarget(world, f, pack[0]);
  if (!first) return;
  sendAt(pack[0], first);
  for (const p of pack.slice(1)) {
    // (one is enough for a dump)
    const u = strikeTarget(world, f, p, first.pos) ?? ('stock' in first ? null : first);
    if (u) sendAt(p, u);
  }
}
function sendAt(p: Plane, t: Unit | Dump): void {
  const dump = 'stock' in t;
  sendPlane(p, t.pos, dump ? null : t.id, false);
  if (dump) p.dump = t.id;
}

/** The bombers go when all that are left of them are ready, or enough. */
function raid(world: World, f: Faction): void {
  const say = f.air;
  const all = planesOf(world, f.id, 'bomber');
  const ready = all.filter((p) => p.state === 'ready');
  if (ready.length === 0 || (!say.raid && !say.auto) || ready.length < Math.min(all.length, AIR.rows.bomber.wing)) return;
  if (say.raid) {
    sendRaid(world, ready, raidRoute(world, f, say.raid), true);
    f.air.raid = null;
  } else if (ready.length >= AIR.raid.least) {
    const stops = raidTarget(world, f, ready.length);
    if (stops) sendRaid(world, ready, stops, false);
  }
}

/** His towns: those of all he fights. */
const hisTowns = (world: World, f: Faction): Place[] => world.places.filter((p) => { const o = placeOwner(world, p); return o >= 0 && world.isHostile(f.id, o) && !spares(world, f.id, o); });

/** What is known to stand in and round each of his towns, less for the guns over it; more before our main attack. */
function townWorths(world: World, f: Faction, towns: readonly Place[]): Map<Place, number> {
  const R = AIR.raid;
  const known = Object.values(knownFoes(world, f, (f.command.defence ??= createDefenceBoard())));
  return new Map(towns.map((t) => {
    const v = R.townWorth + known.reduce((n, k) => n + (dist(k, t.pos) <= R.townM ? k.v : 0), 0);
    const main = beforeMain(f, t.pos, R.townM * 1.5) ? R.mainMul : 1;
    return [t, v * main * Math.pow(Math.sqrt(AIR.plan.aaMul), aaOver(world, f.id, t.pos))];
  }));
}

/** From `from` on: the towns that come next on the way, each the best of those not too far and not too much to one side. */
function goOn(from: V2, start: V2, worth: ReadonlyMap<Place, number>): V2[] {
  const R = AIR.raid;
  const stops = [start];
  let h = headingTo(from, start);
  while (stops.length < R.legs) {
    const at = stops[stops.length - 1];
    let best: Place | null = null;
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

/** The player's raid: over the place he named first, and on from there. */
export const raidRoute = (world: World, f: Faction, at: V2): V2[] => goOn(world.cityOf(f.id).exit, at, townWorths(world, f, hisTowns(world, f)));

/** The staff's: the way that is worth most; null: none that pays. */
export function raidTarget(world: World, f: Faction, n: number): V2[] | null {
  const worth = townWorths(world, f, hisTowns(world, f));
  const by = (s: V2): number => { for (const [t, v] of worth) if (dist(t.pos, s) < 1) return v; return 0; };
  let best: V2[] | null = null;
  let bv = AIR.rows.bomber.refitM * n * AIR.raid.paysMul;
  for (const t of worth.keys()) {
    const stops = goOn(world.cityOf(f.id).exit, { x: t.pos.x, z: t.pos.z }, worth);
    // (a way of one town only when he has no other)
    if (stops.length < Math.min(2, worth.size)) continue;
    const v = stops.reduce((a, s) => a + by(s), 0);
    if (v > bv) { bv = v; best = stops; }
  }
  return best;
}

/** The aircraft the staff wants next: one to look with first, then an attacker, the bombers, a second one to look with, and more attackers (null: it has them all). */
function wanted(world: World, f: Faction): PlaneKind | null {
  const n = (k: PlaneKind): number => planesOf(world, f.id, k).length;
  const can = (k: PlaneKind, most: number): boolean => n(k) < Math.min(most, mostPlanes(world, f.id, k)) && world.time >= AIR.rows[k].unlockS - AIR.plan.saveS;
  if (can('recon', 1)) return 'recon';
  if (can('attack', 1)) return 'attack';
  if (can('bomber', AIR.rows.bomber.staff)) return 'bomber';
  if (can('recon', AIR.rows.recon.staff)) return 'recon';
  return can('attack', AIR.rows.attack.staff) ? 'attack' : null;
}

/** Sets aside for the refit of those that are back and for the next one, as the fleet does for its ships: an aircraft comes when its time has come, and never holds the army up. */
function payFor(world: World, f: Faction): void {
  const fund = f.airFund;
  const back = f.air.auto ? planesOf(world, f.id).filter((p) => p.state === 'refit' && !p.paid).reduce((m, p) => m + AIR.rows[p.kind].refitM, 0) : 0;
  const next = f.air.auto && !f.besieged ? wanted(world, f) : null;
  const n = next ? wingOf(world, f.id, next) : 0;
  const need = { p: next ? AIR.rows[next].buyP * n : 0, m: back + (next ? AIR.rows[next].buyM * n : 0) };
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
  if (next && !back) buyPlane(world, f, next, fund);
}

/**
 * Where our attack is to go in: the dearest circle of its covering fire (groups/prepPlan.ts) that nobody of ours looks at now, before anything else (null: all
 * are seen, one is on its way there, or his guns would have it down).
 */
export function coverPlace(world: World, f: Faction): V2 | null {
  const gone = planesOf(world, f.id, 'recon').filter((p) => p.aim && (p.state === 'out' || p.state === 'over'));
  const c = (f.prep?.circles ?? []).find((x) => !placeSeen(world, f.id, x.at) && !gone.some((p) => dist(p.aim!, x.at) < AIR.sightM) && aaOver(world, f.id, x.at) < AIR.plan.coverAa);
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

/** Whom an attacker goes for: the seen enemy round whom the bombs take the most, or a forward dump of his that is in sight, if that pays (null: nobody); `near`: not far from there. */
export function strikeTarget(world: World, f: Faction, p: Plane, near?: V2): Unit | Dump | null {
  const P = AIR.plan;
  let best: Unit | Dump | null = null;
  let bv = AIR.rows.attack.refitM * P.paysMul;
  const going = world.planes.filter((o) => o !== p && o.owner === f.id && o.kind === 'attack' && o.state === 'out' && o.aim);
  // where the most stands together, roughly; only there it is worth looking closely
  const cells = new Map<number, { key: number; v: number; units: Unit[] }>();
  for (const id of world.visibleTo[f.id]) {
    const u = world.unitAlive(id);
    if (!u || u.fixed || (u.ship && dived(world, u)) || (near && dist(near, u.pos) > P.packM) || !world.isHostile(f.id, u.owner) || spares(world, f.id, u.owner)) continue;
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
  for (const { d, v } of dumpTargets(world, f.id)) {
    if ((near && dist(near, d.pos) > P.packM) || going.some((o) => dist(o.aim!, d.pos) < AIR.aimReachM)) continue;
    const s = (v + takes(world, f.id, d.pos)) * Math.pow(P.aaMul, aaOver(world, f.id, d.pos));
    if (s > bv && !friendsNear(world, f.id, d.pos)) { bv = s; best = d; }
  }
  return best;
}
