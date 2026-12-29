import { armyScale, placeOwner } from '../settlements';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { launchAt, placeOf, setTask } from './navalExec';
import { approach } from './seaLink';
import { nearestWater, seaRoom, seaGrid } from './seaNav';
import { dangersFor, portsOf } from './seaSupply';
import { harbourOf, isMerchant, knownShips, navyOf } from './ships';

/**
 * TRADE BY SEA (docs/NAVAL_DESIGN.md 2.5). Merchant ships come in over the edge of the map, unload in the ports of a side and leave again. What
 * they land is sold over the next minutes: it is part of the income of the side (sim.economySecond), as what its factories make. One is on its
 * way to each port at a time; the next comes when that one has landed its goods or gone down. So a port earns while its town is held AND the
 * water before it is open: the army takes it, the navy only shuts it. Whoever sinks a laden one has a part of her cargo.
 */
export const SEA_TRADE = {
  /** What one cargo is worth, P and M for each 1 of army scale x its income factor (as the incomes in rules.json). */
  p: 22, m: 28,
  /** Goods are sold with this time constant (s); the part of her cargo a prize brings. */
  sellS: 150, prize: 0.4,
  /** Seconds to unload; between a ship that has unloaded and the next at the edge; after one that was sunk; from the start of the war. */
  handleS: 25, nextS: 15, lossS: 70, firstS: 20,
  /** She comes in this far from the mouth of the port at least (m): there is a way to be watched. */
  farM: 900,
  /** This near the point at the edge she is gone (m). */
  goneM: 40,
} as const;

/** Cargo worth of one merchant ship. */
export function cargoWorth(world: World): { p: number; m: number } {
  const k = armyScale(world) * (world.data.rules.proposed_defaults.army_scale_income_factor ?? 1);
  return { p: SEA_TRADE.p * k, m: SEA_TRADE.m * k };
}

/** What the goods in store bring now, P and M a minute. */
export function tradeIncome(f: Faction): { p: number; m: number } {
  const g = f.navy?.goods;
  return g ? { p: (g.p * 60) / SEA_TRADE.sellS, m: (g.m * 60) / SEA_TRADE.sellS } : { p: 0, m: 0 };
}

/** One second's sale: what `tradeIncome` has just paid out leaves the store. */
export function sellGoods(f: Faction): void {
  const g = f.navy?.goods;
  if (!g) return;
  g.p -= g.p / SEA_TRADE.sellS;
  g.m -= g.m / SEA_TRADE.sellS;
}

/** `share` of a cargo comes into the store of side `f`. */
export function landGoods(world: World, f: number, share: number): void {
  const n = navyOf(world.factions[f]);
  const c = cargoWorth(world);
  n.goods.p += c.p * share;
  n.goods.m += c.m * share;
  n.tally.trade += (c.p + c.m) * share;
}

/** Side `by` has sunk merchant ship `u`: what was left of her cargo is a prize in part (navalFire.shipSunk). */
export function takePrize(world: World, u: Unit, by: number): void {
  const t = u.ship!.task;
  if (t.kind !== 'trade' || by < 0 || by === u.owner) return;
  landGoods(world, by, SEA_TRADE.prize * t.left);
  world.note(by, 'log.prize', { x: Math.round(u.pos.x), z: Math.round(u.pos.z) }, 'info');
}

/** A merchant ship that is no more (navy.seaDead), whatever ended her; one that has sailed off over the edge is not lost. */
export function merchantGone(world: World, u: Unit): void {
  const t = u.ship!.task;
  if (!world.factions[u.owner].alive || (t.kind === 'leave' && t.gone)) return;
  const n = navyOf(world.factions[u.owner]);
  n.tally.tradeLost++;
  if (t.kind === 'trade') n.nextTrade[t.place] = world.time + SEA_TRADE.lossS;
}

const edges = new WeakMap<object, V2[]>();
/** Where ships come in: open water along the edge of the map, every 160 m or so. */
function entries(world: World): V2[] {
  const g = seaGrid(world);
  if (!g) return [];
  const had = edges.get(g);
  if (had) return had;
  const W = world.terrain.width;
  const D = world.terrain.depth;
  const out: V2[] = [];
  const m = 44;
  const n = Math.floor((2 * (W + D)) / 160);
  for (let k = 0; k < n; k++) {
    let s = (k / n) * 2 * (W + D);
    const p = s < W ? { x: s, z: m } : (s -= W) < D ? { x: W - m, z: s } : (s -= D) < W ? { x: W - s, z: D - m } : { x: m, z: D - (s - W) };
    if (seaRoom(g, p) > 0) out.push(p);
  }
  edges.set(g, out);
  return out;
}

/** The entry for port `place`: the nearest that is far enough from it, away from what side `f` knows to be dangerous. */
export function entryFor(world: World, f: number, place: string): V2 | null {
  const h = harbourOf(world, place)!;
  const hot = [...dangersFor(world, f, false), ...knownShips(world, f).filter((k) => k.u.primary).map((k) => ({ pos: k.pos, r: 900 }))];
  let best: V2 | null = null;
  let bs = Infinity;
  for (const p of entries(world)) {
    const d = dist(p, h.exit);
    if (d < SEA_TRADE.farM) continue;
    const s = d + (hot.some((q) => dist(q.pos, p) < q.r) ? 3000 : 0);
    if (s < bs) { bs = s; best = p; }
  }
  return best;
}

const inbound = (u: Unit, place: string): boolean => u.ship!.task.kind === 'trade' && u.ship!.task.place === place;

/** Every other second for side `f`: ships for its ports, and another port (or the open sea) for one whose port is lost or shut. */
export function tradeSecond(world: World, f: Faction): void {
  const n = navyOf(f);
  const own = world.ships.filter((u) => u.owner === f.id && u.hp > 0 && isMerchant(u));
  const ports = portsOf(world, f.id);
  const open = ports.filter((p) => approach(world, f.id, f.id, p.id) < 2);
  for (const u of own) {
    const t = u.ship!.task;
    if (t.kind === 'leave') continue;
    if (t.kind === 'trade') {
      const p = placeOf(world, t.place)!;
      if (placeOwner(world, p) === f.id && (open.includes(p) || !ports.includes(p))) continue; // (its town is fought over: she waits in the roads)
    }
    const left = t.kind === 'trade' ? t.left : 1;
    const to = open.filter((p) => !own.some((o) => inbound(o, p.id))).sort((a, b) => dist(harbourOf(world, a.id)!.exit, u.pos) - dist(harbourOf(world, b.id)!.exit, u.pos))[0];
    if (to) setTask(world, u, { kind: 'trade', place: to.id, left });
    else sendOff(world, u);
  }
  for (const p of open) {
    const at = (n.nextTrade[p.id] ??= world.time + (world.time < 60 ? SEA_TRADE.firstS : SEA_TRADE.nextS));
    if (world.time < at || own.some((u) => inbound(u, p.id))) continue;
    const from = entryFor(world, f.id, p.id);
    if (!from) continue;
    const u = launchAt(world, f, 'merchant_ship', from, harbourOf(world, p.id)!.exit);
    setTask(world, u, { kind: 'trade', place: p.id, left: 1 });
    own.push(u);
  }
}

/** Out to the open sea by the nearest safe way. */
function sendOff(world: World, u: Unit): void {
  const hot = dangersFor(world, u.owner);
  let best: V2 | null = null;
  let bs = Infinity;
  for (const p of entries(world)) {
    const s = dist(p, u.pos) + (hot.some((q) => dist(q.pos, p) < q.r) ? 3000 : 0);
    if (s < bs) { bs = s; best = p; }
  }
  setTask(world, u, { kind: 'leave', at: best ?? nearestWater(world, u.pos, 400) ?? { ...u.pos }, gone: false });
}

/** She lies at the quay: one second of unloading; empty she puts to sea again. */
export function unloadTrade(world: World, u: Unit): void {
  const t = u.ship!.task;
  if (t.kind !== 'trade') return;
  const share = Math.min(t.left, 1 / SEA_TRADE.handleS);
  t.left -= share;
  landGoods(world, u.owner, share);
  if (t.left > 1e-6) return;
  navyOf(world.factions[u.owner]).nextTrade[t.place] = world.time + SEA_TRADE.nextS;
  sendOff(world, u);
}

/** Over the edge of the map: she is gone, and no loss (no removeUnit: the war report counts what that takes). */
export function leaveMap(u: Unit): void {
  const t = u.ship!.task;
  if (t.kind !== 'leave') return;
  t.gone = true;
  u.hp = 0;
}
