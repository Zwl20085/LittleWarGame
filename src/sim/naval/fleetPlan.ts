import { backToStock, freeM, freeP, setAside } from '../purse';
import { placeContested, placeOwner } from '../settlements';
import type { Faction, Place, Unit } from '../types';
import { dist, type V2 } from '../vec';
import { segDist } from '../vec';
import type { World } from '../world';
import { hasTroops, landingsOf } from '../groups/landing';
import { launch, placeOf, setTask } from './navalExec';
import { SEA_LIFT } from './seaLift';
import { approach } from './seaLink';
import { SQUAD, bestStation, formSquads, landMarks, reachable, squadOf, squadWorth } from './squads';
import { nearestWater, sameSea, seaMiles, type Danger } from './seaNav';
import { byLand, dangersFor, planLanes, portsOf } from './seaSupply';
import { NAVAL_FIRE } from './navalFire';
import { forbidden, gunReach, harbourOf, homeWorks, isMerchant, isSubmarine, isSupplyShip, isTroopShip, isWarship, knownShips, loadsOf, navyOf, ownWorth, seaRange, shipWorth, shipsOf, specOf, type KnownShip, type ShipOrder, type ShipType, type Squad } from './ships';

/**
 * THE FLEET COMMAND of a side (docs/NAVAL_DESIGN.md 2.5): which ships are built, and what each does. A ship keeps its task until the task is
 * over or a more urgent one calls (`RANK`); one the player has ordered about is left alone until he hands it back.
 */
export const FLEET = {
  /** Supply ships at most, destroyers and battleships at most. */
  most: { supply_ship: 4, troop_ship: 2, destroyer: 12, submarine: 4, battleship: 6, carrier: 2 } as Readonly<Record<ShipType, number>>,
  /** A ship goes home at this share of its strength or load, and stays until it is back at `fit`. */
  tired: 0.42, dryAmmo: 0.12, fit: 0.9,
  /** It gives battle when its side is worth this much of the enemy there, and breaks off below `flee`. */
  dare: 1.1, flee: 0.65,
  /** Who is within this of an enemy fights with him (m); a submarine that has been found counts for so much of her worth (she has no guns). */
  fightM: 520, found: 0.4,
  huntM: 2600, bigHuntM: 1300, mateM: 700,
  /** Not more than this share of the destroyers goes with supply and merchant ships. */
  escorts: 0.5,
  /** Shelling the land (squads.bestStation): the least worth of all that lies in reach a ship goes there for, a mark x `frontMul` where own troops are near; how far a ship alone and a squadron go for troops (m); off the coast without a shot for this long: another place (s). */
  shellWorth: 7, frontMul: 1.7, frontM: 320, shoreM: 1600, squadShoreM: 9000, blindS: 90,
  /** From this game second on it keeps two troop ships. */
  secondLiftS: 1200,
  /** Destroyers that go with a troop ship; a squadron on the coast this near by sea to the beach of a landing goes there to shell it (m); one of the destroyers goes for no enemy farther from the troop ship than `wardM`. */
  landingEscorts: 3, joinM: 2500, wardM: 700,
  /** So far outside the guns of a home port a chase ends (m). */
  clearM: 250,
  /** Hostile warships this near the way of a troop ship count against those that go with her (m). */
  wayM: 900,
  blockadeWorth: 2,
  /** A port's working battery in a fight at sea, in destroyers; what silencing one gains (as `shellWorth`). */
  batteryShips: 1.2, batteryWorth: 24,
  /** The destroyers of a squadron go in against an enemy within this distance (m). */
  chargeM: 1300,
  /** A fleet worth less than `below` of the strongest enemy fleet it knows of stays at its home port and goes only for what comes within `roamM` of it, outside its guns, whatever the ship, only while `band` destroyers of its own command are fit for sea, and `sally` times as strong as what is there, submarines counted in full; at `above` it puts to sea again. It builds `guard` destroyers before anything dearer. The heavy guns there count as `homeWorth` destroyers in a fight under them. */
  shelter: { below: 0.5, above: 0.75, roamM: 1500, sally: 3, band: 3, guard: 4 }, homeWorth: 8,
} as const;
/** What stands within this of the place a ship is shelling belongs to it (m). */
const SPOT_M = 260;
/** A station this near the one she has is the same one (m). */
const SAME_M = 120;
const RANK: Readonly<Record<string, number>> = { hold: 0, move: 0, port: 0, blockade: 2, support: 3, form: 3, escort: 4, attack: 5 };

const count = (world: World, f: Faction, type: ShipType): number => world.ships.reduce((n, u) => n + (u.owner === f.id && u.hp > 0 && u.def.arm === type ? 1 : 0), 0) + navyOf(f).orders.filter((o) => o.unitId === type).length;

/** The ship the side builds next (null: none), before the question whether it can pay. */
export function nextShip(world: World, f: Faction): ShipType | null {
  const n = navyOf(f);
  const ports = portsOf(world, f.id);
  if (ports.length === 0) return null;
  const may = (t: ShipType, want: number): boolean => count(world, f, t) < Math.min(want, FLEET.most[t]) && world.time >= (world.data.units.get(t)?.unlockSeconds ?? Infinity);
  // (outmatched: first the destroyers that make a fleet of it again)
  if (n.shelter && may('destroyer', FLEET.shelter.guard)) return 'destroyer';
  const cut = ports.filter((p) => !byLand(world, f.id, p.pos)).length;
  if (may('supply_ship', (ports.length > 1 ? 1 : 0) + (cut > 0 ? 1 : 0) + (n.lanes.length > 1 && world.time > 900 ? 1 : 0))) return 'supply_ship';
  const foes = knownShips(world, f.id).reduce((a, k) => a + specOf(k.u).worth, 0);
  const own = shipsOf(world, f.id).reduce((a, u) => a + specOf(u).worth, 0);
  // One troop ship when there are escorts and an army to land, a second one later (groups/landing.ts).
  const troops = count(world, f, 'destroyer') < 2 || !hasTroops(world, f.id) ? 0 : world.time < FLEET.secondLiftS ? 1 : 2;
  if (may('troop_ship', troops)) return 'troop_ship';
  // Two destroyers for the trade, then the battle fleet: a battleship to every two or three of them.
  const big = count(world, f, 'battleship');
  if (may('destroyer', Math.min(2 + 2 * big + (foes > own ? 1 : 0), FLEET.most.destroyer))) return 'destroyer';
  // (a pair of submarines when the destroyers are out, a carrier when there are battleships for her to sail with)
  if (may('submarine', Math.min(FLEET.most.submarine, count(world, f, 'destroyer') >= 4 ? 2 + big : 0))) return 'submarine';
  if (may('carrier', Math.min(FLEET.most.carrier, Math.floor(big / 2)))) return 'carrier';
  if (may('battleship', FLEET.most.battleship)) return 'battleship';
  if (may('destroyer', world.time < (world.data.units.get('battleship')?.unlockSeconds ?? 0) ? 4 : FLEET.most.destroyer)) return 'destroyer';
  return null;
}

/** A port to build in: joined to the capital, open, the nearest to it, no other ship on its slip. */
export function yardFor(world: World, f: Faction): Place | null {
  const n = navyOf(f);
  const hq = world.hqPos(f.id);
  let best: Place | null = null;
  let bs = Infinity;
  for (const p of portsOf(world, f.id)) {
    if (n.orders.some((o) => o.place === p.id)) continue;
    const s = dist(p.pos, hq) + (byLand(world, f.id, p.pos) ? (n.shelter && homeWorks(p, f.id) ? -3000 : 0) : 5000) + (approach(world, f.id, f.id, p.id) === 2 ? 2500 : 0);
    if (s < bs) { bs = s; best = p; }
  }
  return best && bs < 5000 ? best : null;
}

export function layDown(world: World, f: Faction, type: ShipType, place: string, byPlayer: boolean): ShipOrder {
  const n = navyOf(f);
  const o: ShipOrder = { id: n.seq++, unitId: type, place, done: 0, seconds: world.data.units.get(type)!.buildSeconds, byPlayer, paid: !byPlayer };
  n.orders.push(o);
  return o;
}

/** The share of its price that is there for order `o` (0..1). */
export function shipFunded(world: World, f: Faction, o: ShipOrder): number {
  const def = world.data.units.get(o.unitId)!;
  if (o.paid) return 1;
  const n = navyOf(f);
  return n.orders.find((q) => !q.paid) === o ? Math.min(1, n.fund.p / def.costP, n.fund.m / def.costM) : 0;
}

/** His ship is laid down as soon as its price is together. */
function payHis(world: World, f: Faction, o: ShipOrder): void {
  const n = navyOf(f);
  const def = world.data.units.get(o.unitId)!;
  if (n.fund.p + 1e-6 < def.costP || n.fund.m + 1e-6 < def.costM) return;
  n.fund.p -= def.costP; n.fund.m -= def.costM;
  f.spentTotalP += def.costP; f.spentTotalM += def.costM;
  o.paid = true;
}

/** The player orders a ship: he pays what is there at once, and the rest is set aside as it comes in. */
export function orderShip(world: World, f: Faction, type: ShipType, place: string): void {
  const n = navyOf(f);
  const o = layDown(world, f, type, place, true);
  if (n.orders.find((q) => !q.paid) !== o) return;
  const def = world.data.units.get(type)!;
  const p = Math.min(freeP(f), Math.max(0, def.costP - n.fund.p));
  const m = Math.min(freeM(f), Math.max(0, def.costM - n.fund.m));
  f.p -= p; f.m -= m;
  n.fund.p += p; n.fund.m += m;
  payHis(world, f, o);
}

function yards(world: World, f: Faction): void {
  const n = navyOf(f);
  for (const o of [...n.orders]) {
    const p = placeOf(world, o.place);
    if (!p || placeOwner(world, p) !== f.id) { n.orders = n.orders.filter((q) => q !== o); continue; } // (the slip fell with the town)
    if (placeContested(world, p)) continue;
    if (!o.paid) continue;
    o.done += 1;
    if (o.done < o.seconds) continue;
    n.orders = n.orders.filter((q) => q !== o);
    launch(world, f, o.unitId, o.place);
  }
  n.want = n.auto ? nextShip(world, f) : null;
  const his = n.orders.find((o) => !o.paid);
  const next = his?.unitId ?? n.want;
  const def = next ? world.data.units.get(next)! : null;
  if (!def) {
    if (n.fund.p > 0 || n.fund.m > 0) n.fund = backToStock(f, n.fund.p, n.fund.m, world.data.rules);
    return;
  }
  const a = setAside(world, f, 'navy');
  const p = Math.min(a.p, freeP(f), Math.max(0, def.costP - n.fund.p));
  const m = Math.min(a.m, freeM(f), Math.max(0, def.costM - n.fund.m));
  f.p -= p; f.m -= m;
  n.fund.p += p; n.fund.m += m;
  if (his) { payHis(world, f, his); return; }
  if (n.fund.p + 1e-6 < def.costP || n.fund.m + 1e-6 < def.costM) return;
  const y = yardFor(world, f);
  if (!y) return;
  n.fund.p -= def.costP; n.fund.m -= def.costM;
  f.spentTotalP += def.costP; f.spentTotalM += def.costM;
  layDown(world, f, n.want!, y.id, false);
}

/** The home port of side `f` while it holds it (its heavy guns stand there), fought over or not. */
const homePort = (world: World, f: number): Place | null => world.places.find((p) => homeWorks(p, f) && placeOwner(world, p) === f) ?? null;

/** Is one enemy's fleet, by all that has been seen of it and is not known to be sunk, so much stronger than ships worth `own` that they stay at home? */
function outmatched(world: World, f: Faction, own: number, known: readonly KnownShip[]): boolean {
  const n = navyOf(f);
  for (const k of known) if (k.u.primary && !n.foes.includes(k.u.id)) n.foes.push(k.u.id);
  n.foes = n.foes.filter((id) => { const u = world.unitAlive(id); return !!u && world.isHostile(f.id, u.owner); });
  const by = world.factions.map(() => 0);
  for (const id of n.foes) { const u = world.unitAlive(id)!; by[u.owner] += specOf(u).worth; }
  const most = Math.max(...by);
  return most > 0 && own < most * (n.shelter ? FLEET.shelter.above : FLEET.shelter.below);
}

/** The own port nearest `p` a ship can lie in. */
export function havenFor(world: World, f: number, p: V2): Place | null {
  let best: Place | null = null;
  let bs = Infinity;
  for (const q of portsOf(world, f)) {
    const h = harbourOf(world, q.id)!;
    const s = dist(h.exit, p) + (approach(world, f, f, q.id) === 2 ? 4000 : 0) + (byLand(world, f, q.pos) ? 0 : 900);
    if (s < bs) { bs = s; best = q; }
  }
  return best;
}

function supplyShips(world: World, f: Faction, ships: readonly Unit[]): void {
  const n = navyOf(f);
  const on = (dest: string): number => ships.filter((u) => { const t = u.ship!.task; return (t.kind === 'load' && t.dest === dest) || (t.kind === 'haul' && t.dest === dest) || (t.kind === 'unload' && t.place === dest); }).length;
  for (const u of ships) {
    const s = u.ship!;
    if (s.player || (s.task.kind !== 'hold' && s.task.kind !== 'port')) continue;
    const hurt = u.hp < u.def.maxHp * FLEET.tired || (s.task.kind === 'port' && u.hp < u.def.maxHp * FLEET.fit && world.time - u.lastDamagedAt < 120);
    const laden = s.sp > 1 || s.aboard.length > 0;
    // (what it has aboard goes to the lane that needs it; an empty ship loads for it first)
    const lane = hurt ? undefined : n.lanes.find((l) => l.link < 2 && on(l.dest) < 1) ?? n.lanes.find((l) => l.link < 2 && on(l.dest) < 2 && !byLand(world, f.id, placeOf(world, l.dest)!.pos));
    if (lane) {
      setTask(world, u, laden ? { kind: 'haul', dest: lane.dest } : { kind: 'load', place: lane.source, dest: lane.dest });
      continue;
    }
    const p = havenFor(world, f.id, u.pos);
    if (!p) continue;
    if (laden && byLand(world, f.id, p.pos)) setTask(world, u, { kind: 'unload', place: p.id });
    else if (s.task.kind !== 'port' || s.task.place !== p.id) setTask(world, u, { kind: 'port', place: p.id });
  }
}

/** Troop ships without a landing: what is still aboard is put ashore at home, then they lie in port. */
function troopShips(world: World, f: Faction, ships: readonly Unit[]): void {
  for (const u of ships) {
    const s = u.ship!;
    if (s.player || (s.task.kind !== 'hold' && s.task.kind !== 'port')) continue;
    const p = havenFor(world, f.id, u.pos);
    if (!p) continue;
    if (s.aboard.length > 0) setTask(world, u, { kind: 'unload', place: p.id });
    else if (s.task.kind !== 'port' || s.task.place !== p.id) setTask(world, u, { kind: 'port', place: p.id });
  }
}

/** Where a ship lies to shell `at` on the player's order: the water nearest it from which its guns reach; out of the shot of batteries, unless there are ships enough to silence them. */
export function firingWater(world: World, u: Unit, at: V2): V2 | null {
  const r = (u.primary?.range ?? 0) * 0.88;
  const hot = ownWorth(world, u.owner, u.pos, FLEET.mateM) >= SQUAD.bold ? [] : dangersFor(world, u.owner, false);
  return nearestWater(world, u.pos, 6000, 32, (q) => dist(q, at) <= r && dist(q, at) > r * 0.45 && sameSea(world, u.pos, q) && !hot.some((d) => dist(d.pos, q) < d.r));
}

/** The weight of the known hostile warships within `r` of `p`. */
const foesAt = (known: readonly KnownShip[], p: V2, r: number, found: number = FLEET.found): number => known.reduce((a, k) => a + (k.u.primary && dist(k.pos, p) <= r ? shipWorth(k.u) * (isSubmarine(k.u) ? found : 1) : 0), 0);

/** Would who goes from `a` for one at `b` come under the guns of a home port (`never`)? Too near them is near enough: a ship runs on. */
const underGuns = (never: readonly Danger[], a: V2, b: V2): boolean => never.some((h) => segDist(h.pos, a, b) < h.r || dist(h.pos, b) < h.r + FLEET.clearM);

/** What the ships of a squadron do behind their leader: in line and screen; in a fight the destroyers go in with their torpedoes. */
function followers(world: World, q: Squad, known: readonly KnownShip[], never: readonly Danger[]): void {
  const l = world.unitAlive(q.ships[0])!;
  const lt = l.ship!.task;
  const strong = squadWorth(world, world.factions[l.owner], l);
  // (they go in where she does, else only against what the squadron can beat; they do not cover her way home alone)
  const near = lt.kind === 'port' ? undefined : known.find((e) => e.u.primary && dist(e.pos, l.pos) < FLEET.chargeM && strong >= foesAt(known, e.pos, FLEET.fightM) * FLEET.dare);
  let line = l.id;
  let k = 0;
  for (const id of q.ships.slice(1)) {
    const u = world.unitAlive(id)!;
    const t = u.ship!.task;
    const small = u.def.arm === 'destroyer';
    const after = small ? l.id : line;
    const screen = small ? k++ : -1;
    if (!small) line = id;
    if (small) {
      const foe = lt.kind === 'attack' ? known.find((e) => e.u.id === lt.target) : near;
      if (foe && dist(foe.pos, u.pos) < FLEET.chargeM && !underGuns(never, u.pos, foe.pos)) { if (t.kind !== 'attack' || !known.some((e) => e.u.id === t.target)) setTask(world, u, { kind: 'attack', target: foe.u.id }); continue; }
    }
    if (lt.kind === 'port' || lt.kind === 'hold') { if (t.kind !== lt.kind || (t.kind === 'port' && lt.kind === 'port' && t.place !== lt.place)) setTask(world, u, lt.kind === 'port' ? { kind: 'port', place: lt.place } : { kind: 'hold' }); continue; }
    if (t.kind !== 'form' || t.after !== after || t.screen !== screen) setTask(world, u, { kind: 'form', after, screen });
  }
}

/** A submarine: merchant and supply ships, then the big warships, whatever covers them; hunted, or with no torpedoes left, she goes home; without a target she lies in wait on a hostile port. Of an outmatched fleet she goes only for what she `dares`, and lies in the home port else (`rest`). */
function prowl(world: World, f: Faction, u: Unit, ships: readonly Unit[], known: readonly KnownShip[], never: readonly Danger[], rest: (() => void) | null, dares: (k: KnownShip) => boolean): void {
  const s = u.ship!;
  const t = s.task;
  const p = havenFor(world, f.id, u.pos);
  if (t.kind === 'port' && (s.fish < loadsOf(u) || u.hp < u.def.maxHp * FLEET.fit)) return;
  if (s.fish === 0 || u.hp < u.def.maxHp * FLEET.tired) { if (rest) rest(); else if (p && (t.kind !== 'port' || t.place !== p.id)) setTask(world, u, { kind: 'port', place: p.id }); return; }
  const open = (a: V2): boolean => !never.some((h) => dist(h.pos, a) < h.r || segDist(h.pos, u.pos, a) < h.r);
  let best: KnownShip | null = null;
  let bs = 0;
  for (const k of known) {
    if (isSubmarine(k.u) || !open(k.pos) || !dares(k)) continue;
    const d = dist(k.pos, u.pos);
    if (d > FLEET.huntM) continue;
    const v = (k.u.primary === null ? 1.3 : k.u.def.arm === 'destroyer' ? 0.35 : 1.5) * (k.seen ? 1 : 0.6) * (2 - d / FLEET.huntM) * (t.kind === 'attack' && t.target === k.u.id ? 1.3 : 1);
    if (v > bs) { bs = v; best = k; }
  }
  if (best) { if (t.kind !== 'attack' || t.target !== best.u.id) setTask(world, u, { kind: 'attack', target: best.u.id }); return; }
  if (rest) { rest(); return; }
  if (t.kind === 'blockade') { const q = placeOf(world, t.place); if (q && world.isHostile(f.id, placeOwner(world, q)) && open(t.at)) return; }
  let at: { place: string; at: V2 } | null = null;
  let bd = Infinity;
  for (const h of world.map.sea?.harbours ?? []) {
    const q = placeOf(world, h.place)!;
    const o = placeOwner(world, q);
    if (o < 0 || !world.isHostile(f.id, o)) continue;
    const v = dist(h.exit, u.pos) + (ships.some((k) => k !== u && isSubmarine(k) && k.ship!.task.kind === 'blockade' && k.ship!.task.place === h.place) ? 2000 : 0);
    if (v >= bd) continue;
    const r = Math.max(260, gunReach(world, q, o) + 60);
    const w = nearestWater(world, h.exit, r + 500, 40, (a) => dist(a, h.quay) > r && sameSea(world, u.pos, a) && open(a));
    if (w) { bd = v; at = { place: h.place, at: w }; }
  }
  if (at) setTask(world, u, { kind: 'blockade', place: at.place, at: at.at });
  else if (p && t.kind !== 'port') setTask(world, u, { kind: 'port', place: p.id });
}

/** The player takes the fleet himself: the squadrons break up, and who was sailing in one or on the coast lies to for his word. */
export function disband(world: World, f: Faction): void {
  navyOf(f).squads = [];
  for (const u of shipsOf(world, f.id)) if (!u.ship!.player && (u.ship!.task.kind === 'form' || u.ship!.task.kind === 'support')) setTask(world, u, { kind: 'hold' });
}

function warships(world: World, f: Faction, ships: readonly Unit[]): void {
  const known = knownShips(world, f.id);
  const hot = dangersFor(world, f.id, false);
  const never = forbidden(world, f.id);
  const n = navyOf(f);
  const base = homePort(world, f.id);
  n.shelter = outmatched(world, f, ships.reduce((a, u) => a + specOf(u).worth, 0), known) && base !== null;
  const haven = base ? harbourOf(world, base.id)! : null;
  const port = haven?.quay ?? null;
  const reach = base ? gunReach(world, base, f.id) : 0;
  const wards = shipsOf(world, f.id).filter((u) => isSupplyShip(u) || isMerchant(u));
  /** Has she a landing to bring over? */
  const lifts = (u: Unit): boolean => u.ship!.task.kind === 'lift' && landings.some((g) => g.sea!.ship === u.id && g.sea!.stage !== 'ashore');
  const landings = landingsOf(world, f.id).filter((g) => g.sea!.stage !== 'port');
  const escortable = (u: Unit): boolean => u.ship!.task.kind === 'haul' || lifts(u) || (u.ship!.task.kind === 'trade' && u.ship!.cameAt === null);
  const taskOf = (u: Unit): string => u.ship!.task.kind;
  const foesNear = (p: V2, r: number): number => foesAt(known, p, r);
  /** What stands against a ship that goes for `k`, and what goes with her: those near her, those already on their way to it, and the guns of the home port over it. */
  /** Is the way from `a` to `b` barred by the guns of a hostile home port? */
  const barred = (a: V2, b: V2): boolean => never.some((h) => segDist(h.pos, a, b) < h.r);
  /** Has a fleet that shelters to come out from under its guns for it? */
  const sallies = (k: KnownShip): boolean => n.shelter && port !== null && dist(port, k.pos) >= reach;
  // (nor is a ship chased to the edge of those guns: who has way on her does not stop there)
  const against = (u: Unit, k: KnownShip): number => underGuns(never, u.pos, k.pos) ? Infinity : foesAt(known, k.pos, FLEET.fightM, sallies(k) ? 1 : FLEET.found) * (sallies(k) ? FLEET.shelter.sally : 1) + (hot.some((h) => dist(h.pos, k.pos) < h.r) ? FLEET.batteryShips : 0);
  const withHer = (u: Unit, k: KnownShip): number => ownWorth(world, f.id, u.pos, FLEET.mateM) + ships.reduce((a, o) => a + (o !== u && o.ship!.task.kind === 'attack' && o.ship!.task.target === k.u.id && dist(o.pos, u.pos) > FLEET.mateM ? shipWorth(o) : 0), 0)
    + (port && dist(port, k.pos) < reach ? FLEET.homeWorth : 0);
  /** Is it near enough to home for a fleet that shelters? */
  const nearHome = (k: KnownShip): boolean => !(n.shelter && port && dist(port, k.pos) > FLEET.shelter.roamM);
  const marks = landMarks(world, f.id, FLEET.batteryWorth);
  const tired = (u: Unit): boolean => u.hp < u.def.maxHp * FLEET.tired || u.ammo < FLEET.dryAmmo || (u.ship!.task.kind === 'port' && (u.hp < u.def.maxHp * FLEET.fit || u.ammo < FLEET.fit));
  const band = ships.reduce((a, u) => a + (u.def.arm === 'destroyer' && !u.ship!.player && !tired(u) ? 1 : 0), 0);
  /** Does she set out for it: with those by her strong enough for what stands there, and if the fleet shelters, near home and with a band to go out with? (Once out she breaks off by the strength alone.) */
  const dares = (u: Unit, k: KnownShip): boolean => nearHome(k) && !(sallies(k) && band < FLEET.shelter.band) && withHer(u, k) >= against(u, k) * FLEET.dare;
  /** Does a submarine of a fleet that shelters go on with it? (Her friends stay behind, so what she set out against is not held against her again.) */
  const goesOn = (u: Unit, k: KnownShip): boolean => nearHome(k) && !underGuns(never, u.pos, k.pos) && withHer(u, k) >= foesAt(known, k.pos, FLEET.fightM, 1) * FLEET.flee;
  // A landing sails with destroyers of its own (`ward`), from the squadrons if need be, till her craft are ashore: the battleships go on shelling.
  const crosses = landings.flatMap((g) => { const v = world.unitAlive(g.sea!.ship); return v?.ship && lifts(v) ? [{ ship: v, off: g.sea!.off, goes: g.sea!.stage === 'sail' || (g.sea!.stage === 'gather' && v.ship.aboard.length >= g.members.length * SEA_LIFT.sailShare) }] : []; });
  for (const u of ships) if (u.ship!.ward !== null && (n.shelter || u.ship!.player || tired(u) || !crosses.some((c) => c.ship.id === u.ship!.ward))) u.ship!.ward = null;
  if (!n.shelter) for (const { ship } of crosses) {
    const small = ships.filter((u) => u.def.arm === 'destroyer' && !u.ship!.player);
    const have = small.filter((u) => u.ship!.ward === ship.id).length;
    const free = small.filter((u) => u.ship!.ward === null && (RANK[u.ship!.task.kind] ?? 0) < 4 && !tired(u) && !barred(u.pos, ship.pos)).sort((a, b) => seaMiles(world, a.pos, ship.pos) - seaMiles(world, b.pos, ship.pos) || a.id - b.id);
    for (const u of free.slice(0, Math.max(0, FLEET.landingEscorts - have))) { u.ship!.ward = ship.id; setTask(world, u, { kind: 'escort', ship: ship.id }); }
  }
  if (n.shelter) n.squads = []; else formSquads(world, f, ships.filter((u) => u.ship!.ward === null), (u) => !tired(u));
  // (against more than those can beat on her way, a squadron that can goes with them: from when her men are aboard till she is off the beach, which it then shells)
  if (!n.shelter) for (const { ship, off, goes } of crosses) {
    if (!goes) { for (const q of n.squads) { const l = world.unitAlive(q.ships[0])!; if (l.ship!.task.kind === 'escort' && l.ship!.task.ship === ship.id) setTask(world, l, { kind: 'hold' }); } continue; }
    const foe = known.reduce((a, k) => a + (k.u.primary && segDist(k.pos, ship.pos, off) < FLEET.wayM ? shipWorth(k.u) : 0), 0);
    const guard = ships.reduce((a, u) => a + (u.ship!.ward === ship.id ? shipWorth(u) : 0), 0);
    if (foe <= guard || ships.some((u) => u.ship!.ward === null && u.ship!.task.kind === 'escort' && u.ship!.task.ship === ship.id)) continue;
    const l = n.squads.map((q) => world.unitAlive(q.ships[0])!).filter((q) => (RANK[q.ship!.task.kind] ?? 0) < 4 && !barred(q.pos, ship.pos) && squadWorth(world, f, q) + guard >= foe)
      .sort((a, b) => seaMiles(world, a.pos, ship.pos) - seaMiles(world, b.pos, ship.pos) || a.id - b.id)[0];
    if (l) setTask(world, l, { kind: 'escort', ship: ship.id });
  }
  const beaches = landings.filter((g) => g.sea!.stage !== 'gather').map((g) => (g.sea!.stage === 'ashore' ? g.sea!.to : g.sea!.beach));
  /** A beach near by with something on it to shell, and nobody there to do it. */
  const calls = (u: Unit): V2 | null => (u.def.arm !== 'battleship' ? null : beaches.find((b) => marks.some((k) => dist(k.at, b) < SQUAD.beachM) && seaMiles(world, u.pos, b) < FLEET.joinM && !ships.some((o) => o.def.arm === 'battleship' && o.ship!.task.kind === 'support' && dist(o.ship!.task.from, b) < o.primary!.range)) ?? null);
  for (const q of n.squads) followers(world, q, known, never);
  for (const u of ships) {
    const s = u.ship!;
    if (s.player) continue;
    const home = (): void => {
      // (while the town is fought over nobody lies at its quay, but the guns still cover the water before it)
      if (n.shelter && base && haven && placeContested(world, base)) { if (s.task.kind !== 'move' && dist(u.pos, haven.exit) > 250) setTask(world, u, { kind: 'move', at: haven.exit }); else if (s.task.kind !== 'move' && s.task.kind !== 'hold') setTask(world, u, { kind: 'hold' }); return; }
      const p = n.shelter ? base : havenFor(world, f.id, u.pos);
      if (p && (s.task.kind !== 'port' || s.task.place !== p.id)) setTask(world, u, { kind: 'port', place: p.id });
    };
    if (isSubmarine(u)) { prowl(world, f, u, ships, known, never, n.shelter ? home : null, (k) => !n.shelter || (s.task.kind === 'attack' && s.task.target === k.u.id ? goesOn(u, k) : dares(u, k))); continue; }
    const squad = squadOf(f, u.id);
    if (squad && squad.ships[0] !== u.id) continue; // (followers)
    if (u.def.arm === 'carrier') { const p = havenFor(world, f.id, u.pos); if (p && (s.task.kind !== 'port' || s.task.place !== p.id)) setTask(world, u, { kind: 'port', place: p.id }); continue; } // (she waits for battleships to go with)
    if (s.task.kind === 'form') setTask(world, u, { kind: 'hold' });
    const t = s.task;
    let rank = RANK[t.kind] ?? 0;
    let beach: V2 | null = null;
    // Tired, dry, or outmatched: home, until it is fit again.
    if (u.hp < u.def.maxHp * FLEET.tired || u.ammo < FLEET.dryAmmo || (rank < 3 && t.kind !== 'port' && u.ammo < NAVAL_FIRE.keepAmmo + 0.02)) { home(); continue; }
    if (t.kind === 'port' && (u.hp < u.def.maxHp * FLEET.fit || u.ammo < FLEET.fit) && (placeOf(world, t.place)!.stock > 5 || u.ammo < NAVAL_FIRE.keepAmmo)) continue;
    const near = foesNear(u.pos, 620);
    const mine = ownWorth(world, f.id, u.pos, FLEET.mateM);
    if (near > 0 && mine + (port && dist(port, u.pos) < reach ? FLEET.homeWorth : 0) < near * FLEET.flee) { home(); continue; }
    // Too weak for the open sea: nothing but what comes near the home port.
    if (n.shelter && s.task.kind !== 'port' && s.task.kind !== 'attack') { home(); rank = 0; }
    // Over: the enemy that was fought is gone (navalExec), the ward is in port, the place has had its salvos, nobody stands there now.
    if (t.kind === 'escort') { const w = world.unitAlive(t.ship); if (!w?.ship || !escortable(w)) { setTask(world, u, { kind: 'hold' }); rank = 0; } }
    // (of a landing's own destroyers the one nearest to her goes for nothing that is not near her: the others hunt)
    const ward = s.ward !== null ? world.unitAlive(s.ward) : null;
    const byHer = ward ? dist(u.pos, ward.pos) : 0;
    const stays = ward !== null && !ships.some((o) => { if (o === u || o.ship!.ward !== ward.id) return false; const d = dist(o.pos, ward.pos); return d < byHer || (d === byHer && o.id < u.id); });
    const strays = (p: V2, m: number): boolean => stays && dist(p, ward!.pos) > m;
    if (t.kind === 'attack') { const k = known.find((q) => q.u.id === t.target); if (k && ((n.shelter && port && dist(port, k.pos) > FLEET.shelter.roamM * 1.15) || strays(k.pos, FLEET.wardM * 1.2) || withHer(u, k) < against(u, k) * FLEET.flee)) { setTask(world, u, { kind: 'hold' }); rank = 0; } }
    if (t.kind === 'support') {
      // (no shot from here for a while: another station, or something else to do)
      if (u.ammo <= NAVAL_FIRE.keepAmmo) { home(); continue; }
      const blind = world.time - Math.max(u.lastFiredAt, s.since) > FLEET.blindS && dist(u.pos, t.from) < SQUAD.beatM * 1.5;
      if (blind) s.noShot = { ...t.from };
      const near = reachable(world, u, t.from, marks);
      if (blind) { setTask(world, u, { kind: 'hold' }); rank = 0; }
      // (nothing there just now: she stays for what comes, unless there is a better place)
      else if (near.length === 0) rank = 2;
      else {
        // (those it came for have gone or are done with: the next in reach, and the spotter goes there)
        if (!near.some((k) => dist(k.at, t.at) < SPOT_M)) t.at = { ...near.reduce((a, k) => (k.worth > a.worth ? k : a)).at };
        // (she leaves them only for that beach)
        beach = calls(u);
        if (beach) rank = 2;
      }
    }
    if (t.kind === 'blockade') { const p = placeOf(world, t.place); if (!p || !world.isHostile(f.id, placeOwner(world, p)) || barred(t.at, t.at)) { setTask(world, u, { kind: 'hold' }); rank = 0; } }
    // 1. an enemy at sea
    if (rank < 5) {
      let best: KnownShip | null = null;
      let bs = 0;
      const big = u.def.arm === 'battleship';
      for (const k of known) {
        const d = dist(k.pos, u.pos);
        if (d > (big ? FLEET.bigHuntM : FLEET.huntM) || (big && isSubmarine(k.u))) continue;
        if (strays(k.pos, FLEET.wardM) || !dares(u, k)) continue;
        const v = (k.u.primary ? 1 : big ? 0.4 : 1.4) * (k.seen ? 1 : 0.4) * (2 - d / FLEET.huntM);
        if (v > bs) { bs = v; best = k; }
      }
      if (best && bs > 0.35) { setTask(world, u, { kind: 'attack', target: best.u.id }); continue; }
    }
    if (n.shelter) { if (rank === 0 && taskOf(u) !== 'port') home(); continue; }
    // 2. the landing she belongs to; a supply or merchant ship under way, where there is danger
    if (s.ward !== null) { if (rank < 4) setTask(world, u, { kind: 'escort', ship: s.ward }); continue; }
    if (rank < 4 && u.def.arm === 'destroyer' && !squad) {
      const out = ships.reduce((a, o) => a + (o.ship!.task.kind === 'escort' && wards.some((q) => o.ship!.task.kind === 'escort' && q.id === o.ship!.task.ship) ? 1 : 0), 0);
      const w = out >= Math.max(1, FLEET.escorts * count(world, f, 'destroyer')) ? undefined : wards.filter((q) => escortable(q) && !barred(u.pos, q.pos) && !ships.some((o) => o !== u && o.ship!.task.kind === 'escort' && (o.ship!.task as { ship: number }).ship === q.id))
        .sort((a, b) => dist(a.pos, u.pos) - dist(b.pos, u.pos))[0];
      if (w && (known.some((k) => k.u.primary) || n.lanes.some((l) => l.link === 1)) && dist(w.pos, u.pos) < 2600) { setTask(world, u, { kind: 'escort', ship: w.id }); continue; }
    }
    // 3. the land: off the coast where the most of the enemy lies in reach (batteries too: from beyond their range, or with ships enough to silence them)
    if (rank < 3 && u.ammo > 0.5) {
      const strong = squadWorth(world, f, u) >= SQUAD.bold;
      const st = bestStation(world, u, beach ? marks.filter((k) => dist(k.at, beach!) < SQUAD.beachM) : marks, strong ? never : hot, {
        least: FLEET.shellWorth, beaches, frontMul: FLEET.frontMul, frontM: FLEET.frontM, far: squad ? FLEET.squadShoreM : FLEET.shoreM, barred,
        taken: ships.filter((o) => o !== u).flatMap((o) => (o.ship!.task.kind === 'support' ? [o.ship!.task.from] : [])),
      });
      if (st && t.kind === 'support' && s.task === t && dist(st.from, t.from) < SAME_M) { t.at = { ...st.at }; continue; }
      if (st) { s.noShot = null; setTask(world, u, { kind: 'support', at: st.at, from: st.from, shots: 0 }); continue; }
    }
    // 4. a hostile port: nothing goes in or out
    if (rank < 2 && ships.reduce((a, o) => a + shipWorth(o), 0) >= FLEET.blockadeWorth) {
      let best: { place: string; at: V2 } | null = null;
      let bs = Infinity;
      for (const h of world.map.sea?.harbours ?? []) {
        const p = placeOf(world, h.place)!;
        const o = placeOwner(world, p);
        if (o < 0 || !world.isHostile(f.id, o)) continue;
        if (foesNear(h.exit, 900) > mine) continue;
        const busy = known.some((k) => !k.u.primary && dist(k.pos, h.exit) < 900);
        const joined = ships.some((q) => q !== u && q.ship!.task.kind === 'blockade' && (q.ship!.task as { place: string }).place === h.place);
        const v = dist(h.exit, u.pos) - (busy ? 1200 : 0) - (joined ? 1500 : 0) + (homeWorks(p, o) ? 800 : 0);
        if (v >= bs) continue;
        // (before a home port they lie in wait outside its guns and too far off to shell the ships in it, for what comes and goes)
        const r = homeWorks(p, o) ? Math.max(gunReach(world, p, o), seaRange(u) + dist(h.exit, h.quay)) + 250 : Math.max(150, gunReach(world, p, o) + 50);
        const at = nearestWater(world, homeWorks(p, o) ? u.pos : h.exit, homeWorks(p, o) ? 6000 : 690, 32, (q) => dist(q, h.quay) >= r && sameSea(world, u.pos, q) && !barred(u.pos, q) && dist(q, h.quay) <= r + 500 && !hot.some((d) => d.pos !== h.quay && dist(d.pos, q) < d.r) && !ships.some((o2) => o2 !== u && o2.ship!.task.kind === 'blockade' && dist((o2.ship!.task as { at: V2 }).at, q) < 130));
        if (at) { bs = v; best = { place: h.place, at }; }
      }
      if (best) { setTask(world, u, { kind: 'blockade', place: best.place, at: best.at }); continue; }
    }
    if (rank === 0 && taskOf(u) !== 'port') home();
  }
}

/** Once a second for side `f`: its yards; every other second its lanes and its ships' tasks. */
export function fleetSecond(world: World, f: Faction): void {
  yards(world, f);
  if ((Math.floor(world.tick / world.tickHz) + f.id) % 2 !== 0) return;
  planLanes(world, f);
  const own = shipsOf(world, f.id);
  supplyShips(world, f, own.filter(isSupplyShip));
  troopShips(world, f, own.filter(isTroopShip));
  if (navyOf(f).auto) warships(world, f, own.filter(isWarship));
}
