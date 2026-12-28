import { shellable } from '../observation';
import { backToStock, freeM, freeP, setAside } from '../purse';
import { placeContested, placeOwner } from '../settlements';
import type { Faction, Place, Unit } from '../types';
import { dist, type V2 } from '../vec';
import { segDist } from '../works';
import type { World } from '../world';
import { hasTroops } from '../groups/landing';
import { launch, placeOf, setTask } from './navalExec';
import { approach } from './seaLink';
import { SHORE, shoreMarks, type Mark } from './shore';
import { nearestWater } from './seaNav';
import { byLand, dangersFor, planLanes, portsOf } from './seaSupply';
import { NAVAL_FIRE, ownNear } from './navalFire';
import { batteryAgainst, forbidden, gunReach, harbourOf, homeWorks, isMerchant, isSupplyShip, isTroopShip, isWarship, knownShips, navyOf, ownWorth, shipWorth, shipsOf, specOf, type KnownShip, type ShipOrder, type ShipType } from './ships';

/**
 * THE FLEET COMMAND of a side (docs/NAVAL_DESIGN.md 2.5): which ships are built, and what each does. A ship keeps its task until the task is
 * over or a more urgent one calls (`RANK`); one the player has ordered about is left alone until he hands it back.
 */
export const FLEET = {
  /** Supply ships at most, destroyers and battleships at most. */
  most: { supply_ship: 4, troop_ship: 2, destroyer: 8, battleship: 4 } as Readonly<Record<ShipType, number>>,
  /** A ship goes home at this share of its strength or load, and stays until it is back at `fit`. */
  tired: 0.42, dryAmmo: 0.12, fit: 0.9,
  /** It gives battle when its side is worth this much of the enemy there, and breaks off below `flee`. */
  dare: 0.85, flee: 0.45,
  huntM: 2600, bigHuntM: 1500, mateM: 700,
  /** Not more than this share of the destroyers goes with supply and merchant ships. */
  escorts: 0.5,
  /** Shelling the land: the least worth of a mark (shore.ts) a ship is sent for, x `frontMul` where own troops are near; salvos at one place; how far a ship goes for troops (m). */
  shellWorth: { destroyer: 14, battleship: 14 } as Readonly<Record<string, number>>, frontMul: 1.7, frontM: 320, salvos: 14, shoreM: 1600,
  /** From this game second on it keeps two troop ships. */
  secondLiftS: 1200,
  blockadeWorth: 2,
  /** A port's working battery in a fight at sea, in destroyers; what a battleship gains by silencing one (as `shellWorth`). */
  batteryShips: 1.2, batteryWorth: 24,
  /** Warships together worth this much go in under the guns of a battery and silence it. */
  bold: 1.7,
  /** A fleet worth less than `below` of the strongest enemy fleet it knows of stays at its home port and goes only for what comes within `roamM` of it; at `above` it puts to sea again. The heavy guns there count as `homeWorth` destroyers in a fight under them. */
  shelter: { below: 0.5, above: 0.75, roamM: 1500 }, homeWorth: 8,
} as const;
const RANK: Readonly<Record<string, number>> = { hold: 0, move: 0, port: 0, blockade: 2, bombard: 3, escort: 4, attack: 5 };

const count = (world: World, f: Faction, type: ShipType): number => world.ships.reduce((n, u) => n + (u.owner === f.id && u.hp > 0 && u.def.id === type ? 1 : 0), 0) + navyOf(f).orders.filter((o) => o.unitId === type).length;

/** The ship the side builds next (null: none), before the question whether it can pay. */
export function nextShip(world: World, f: Faction): ShipType | null {
  const n = navyOf(f);
  const ports = portsOf(world, f.id);
  if (ports.length === 0) return null;
  const may = (t: ShipType, want: number): boolean => count(world, f, t) < Math.min(want, FLEET.most[t]) && world.time >= (world.data.units.get(t)?.unlockSeconds ?? Infinity);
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
    const s = dist(p.pos, hq) + (byLand(world, f.id, p.pos) ? 0 : 5000) + (approach(world, f.id, f.id, p.id) === 2 ? 2500 : 0);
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

/** Where a ship lies to shell `at`: the water nearest it from which its guns reach; out of the shot of batteries, unless there are ships enough to silence them; never under the guns of a home port, unless it is `his` order. */
export function firingWater(world: World, u: Unit, at: V2, his = false): V2 | null {
  const r = (u.primary?.range ?? 0) * 0.88;
  const hot = ownWorth(world, u.owner, u.pos, FLEET.mateM) >= FLEET.bold ? (his ? [] : forbidden(world, u.owner)) : dangersFor(world, u.owner, false);
  return nearestWater(world, u.pos, 6000, 32, (q) => dist(q, at) <= r && dist(q, at) > r * 0.45 && !hot.some((d) => dist(d.pos, q) < d.r));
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
  const escortable = (u: Unit): boolean => u.ship!.task.kind === 'haul' || (u.ship!.task.kind === 'trade' && u.ship!.cameAt === null);
  const taskOf = (u: Unit): string => u.ship!.task.kind;
  const foesNear = (p: V2, r: number): number => known.reduce((a, k) => a + (k.u.primary && dist(k.pos, p) <= r ? shipWorth(k.u) : 0), 0);
  /** What stands against a ship that goes for `k`, and what goes with her: those near her, those already on their way to it, and the guns of the home port over it. */
  /** Is the way from `a` to `b` barred by the guns of a hostile home port? */
  const barred = (a: V2, b: V2): boolean => never.some((h) => segDist(h.pos, a, b) < h.r);
  const against = (u: Unit, k: KnownShip): number => barred(u.pos, k.pos) ? Infinity : foesNear(k.pos, 520) + (hot.some((h) => dist(h.pos, k.pos) < h.r) ? FLEET.batteryShips : 0);
  const withHer = (u: Unit, k: KnownShip): number => ownWorth(world, f.id, u.pos, FLEET.mateM) + ships.reduce((a, o) => a + (o !== u && o.ship!.task.kind === 'attack' && o.ship!.task.target === k.u.id && dist(o.pos, u.pos) > FLEET.mateM ? shipWorth(o) : 0), 0)
    + (port && dist(port, k.pos) < reach ? FLEET.homeWorth : 0);
  const batteries = (world.map.sea?.harbours ?? []).filter((h) => { const p = placeOf(world, h.place)!; return batteryAgainst(world, f.id, p, placeOwner(world, p)); });
  for (const u of ships) {
    const s = u.ship!;
    if (s.player) continue;
    const t = s.task;
    let rank = RANK[t.kind] ?? 0;
    const home = (): void => {
      // (while the town is fought over nobody lies at its quay, but the guns still cover the water before it)
      if (n.shelter && base && haven && placeContested(world, base)) { if (dist(u.pos, haven.exit) > 250 && s.task.kind !== 'move') setTask(world, u, { kind: 'move', at: haven.exit }); return; }
      const p = n.shelter ? base : havenFor(world, f.id, u.pos);
      if (p && (s.task.kind !== 'port' || s.task.place !== p.id)) setTask(world, u, { kind: 'port', place: p.id });
    };
    // Tired, dry, or outmatched: home, until it is fit again.
    if (u.hp < u.def.maxHp * FLEET.tired || u.ammo < FLEET.dryAmmo || (rank < 3 && t.kind !== 'port' && u.ammo < NAVAL_FIRE.keepAmmo)) { home(); continue; }
    if (t.kind === 'port' && (u.hp < u.def.maxHp * FLEET.fit || u.ammo < FLEET.fit) && (placeOf(world, t.place)!.stock > 5 || u.ammo < NAVAL_FIRE.keepAmmo)) continue;
    const near = foesNear(u.pos, 620);
    const mine = ownWorth(world, f.id, u.pos, FLEET.mateM);
    if (near > 0 && mine + (port && dist(port, u.pos) < reach ? FLEET.homeWorth : 0) < near * FLEET.flee) { home(); continue; }
    // Too weak for the open sea: nothing but what comes near the home port.
    if (n.shelter && s.task.kind !== 'port' && s.task.kind !== 'attack') { home(); rank = 0; }
    // Over: the enemy that was fought is gone (navalExec), the ward is in port, the place has had its salvos, nobody stands there now.
    if (t.kind === 'escort') { const w = world.unitAlive(t.ship); if (!w?.ship || !escortable(w)) { setTask(world, u, { kind: 'hold' }); rank = 0; } }
    if (t.kind === 'attack') { const k = known.find((q) => q.u.id === t.target); if (k && ((n.shelter && port && dist(port, k.pos) > FLEET.shelter.roamM * 1.15) || withHer(u, k) < against(u, k) * FLEET.flee)) { setTask(world, u, { kind: 'hold' }); rank = 0; } }
    if (t.kind === 'bombard') {
      const there = batteries.some((h) => dist(h.quay, t.at) < 1) || shoreMarks(world, f.id).some((b) => b.fixed && dist(b.at, t.at) < 1) || world.spatial.queryOwners(t.at.x, t.at.z, SHORE.clumpM * 1.5, 0xff).some((o) => o.hp > 0 && world.isHostile(f.id, o.owner) && shellable(world, f.id, o));
      if (t.shots >= FLEET.salvos || !there || u.ammo < 0.35) { setTask(world, u, { kind: 'hold' }); rank = 0; }
    }
    if (t.kind === 'blockade') { const p = placeOf(world, t.place); if (!p || !world.isHostile(f.id, placeOwner(world, p)) || barred(t.at, t.at)) { setTask(world, u, { kind: 'hold' }); rank = 0; } }
    // 1. an enemy at sea
    if (rank < 5) {
      let best: KnownShip | null = null;
      let bs = 0;
      const big = u.def.id === 'battleship';
      for (const k of known) {
        const d = dist(k.pos, u.pos);
        if (d > (big ? FLEET.bigHuntM : FLEET.huntM)) continue;
        if (n.shelter && port && dist(port, k.pos) > FLEET.shelter.roamM) continue;
        if (withHer(u, k) < against(u, k) * FLEET.dare) continue;
        const v = (k.u.primary ? 1 : big ? 0.4 : 1.4) * (k.seen ? 1 : 0.4) * (2 - d / FLEET.huntM);
        if (v > bs) { bs = v; best = k; }
      }
      if (best && bs > 0.35) { setTask(world, u, { kind: 'attack', target: best.u.id }); continue; }
    }
    if (n.shelter) { if (rank === 0 && taskOf(u) !== 'port') home(); continue; }
    // 2. a supply or merchant ship under way, where there is danger
    if (rank < 4 && u.def.id === 'destroyer') {
      const out = ships.reduce((a, o) => a + (o.ship!.task.kind === 'escort' ? 1 : 0), 0);
      const w = out >= Math.max(1, FLEET.escorts * count(world, f, 'destroyer')) ? undefined : wards.filter((q) => escortable(q) && !barred(u.pos, q.pos) && !ships.some((o) => o !== u && o.ship!.task.kind === 'escort' && (o.ship!.task as { ship: number }).ship === q.id))
        .sort((a, b) => dist(a.pos, u.pos) - dist(b.pos, u.pos))[0];
      if (w && (known.some((k) => k.u.primary) || n.lanes.some((l) => l.link === 1)) && dist(w.pos, u.pos) < 2600) { setTask(world, u, { kind: 'escort', ship: w.id }); continue; }
    }
    // 3. the land
    if (rank < 3 && u.ammo > 0.5) {
      const least = FLEET.shellWorth[u.def.id];
      const w = u.primary!;
      // (batteries are silenced first of all, by a battleship from beyond their range or by ships enough: then the coast lies open)
      const shore = shoreMarks(world, f.id);
      const marks: readonly Mark[] = u.def.id === 'battleship' || mine >= FLEET.bold ? [...batteries.map((h) => ({ at: h.quay, worth: FLEET.batteryWorth, fixed: true })), ...shore].sort((a, b) => b.worth - a.worth) : shore;
      let best: { at: V2; from: V2 } | null = null;
      let bs = 0;
      let tried = 0;
      for (const c of marks) {
        if (tried >= 5) break;
        const front = world.spatial.findOwner(c.at.x, c.at.z, FLEET.frontM, 1 << f.id, (o) => o.hp > 0 && o.primary !== null) !== null;
        const v = (c.worth * (front ? FLEET.frontMul : 1)) / (1 + dist(c.at, u.pos) / 1500);
        // (troops will have gone before a ship from far away is there)
        if (!c.fixed && dist(c.at, u.pos) > FLEET.shoreM) continue;
        if (v < least || v <= bs || ownNear(world, f.id, c.at, w.blastRadius + 40) || (s.noShot && dist(s.noShot, c.at) < 60)) continue;
        // (one ship to a mark; to a battery as many as it takes)
        const there = ships.reduce((a, o) => a + (o !== u && o.ship!.task.kind === 'bombard' && dist(o.ship!.task.at, c.at) < 60 ? shipWorth(o) : 0), 0);
        if (there >= (batteries.some((h) => h.quay === c.at) ? FLEET.bold : 0.01)) continue;
        tried++;
        const from = firingWater(world, u, c.at);
        if (from && !barred(u.pos, from)) { bs = v; best = { at: c.at, from }; }
      }
      if (best) { setTask(world, u, { kind: 'bombard', at: best.at, from: best.from, shots: 0 }); continue; }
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
        const r = homeWorks(p, o) ? Math.max(gunReach(world, p, o), u.primary!.range + dist(h.exit, h.quay)) + 100 : Math.max(150, gunReach(world, p, o) + 50);
        const at = nearestWater(world, homeWorks(p, o) ? u.pos : h.exit, homeWorks(p, o) ? 6000 : 690, 32, (q) => dist(q, h.quay) >= r && !barred(u.pos, q) && dist(q, h.quay) <= r + 400 && !hot.some((d) => d.pos !== h.quay && dist(d.pos, q) < d.r) && !ships.some((o2) => o2 !== u && o2.ship!.task.kind === 'blockade' && dist((o2.ship!.task as { at: V2 }).at, q) < 130));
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
