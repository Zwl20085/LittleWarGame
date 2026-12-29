import { trySpend } from './economy';
import { armOf, isSalvo, type SalvoArm } from './indirectTable';
import { freeM, freeP } from './purse';
import { drawRadius, inContact, placeById, placeContested, placeOwner, placeUsable } from './settlements';
import { supplyBinds } from './supplyBudget';
import { SUPPLY_ECON } from './supplyTable';
import { linkedAt } from './supplyField';
import type { Faction, Place, Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * HEAVY AMMUNITION (docs/SALVO_DESIGN.md 4; V6_DESIGN.md section 6): what is made load by load and kept at the capital and the
 * cities, not drawn from the common stock. THE ONLY WRITER of `Place.heavy` and `Faction.heavyOrders`. A kind is one row here;
 * who comes to be loaded (a launcher, an aircraft, a ship) takes it with `takeHeavy`.
 */
export type HeavyKind = SalvoArm;
export interface HeavyRow {
  /** One load: supply out of the stock of the place that makes it, P and M, and the time (s). One at a time of a kind at a place. */
  readonly sp: number;
  readonly p: number;
  readonly m: number;
  readonly makeS: number;
  /** Loading one launcher takes this long (s). */
  readonly loadS: number;
  /** Loads a place can hold. */
  readonly cap: Readonly<Partial<Record<Place['kind'], number>>>;
}
export const HEAVY: Readonly<Record<HeavyKind, HeavyRow>> = {
  // (rockets and tactical missiles are bought with P alone, as their launchers are: late in a war every side is out of M while its factories have P to spare, and an arm that is to be many must not wait for M)
  /** One launcher, thirty-six rockets. */
  salvo: { sp: 12, p: 100, m: 0, makeS: 15, loadS: 12, cap: { capital: 12, city: 9 } },
  /** One truck, two tactical missiles. */
  tactical: { sp: 10, p: 110, m: 0, makeS: 10, loadS: 12, cap: { capital: 16, city: 8 } },
  /** One ballistic missile. */
  missile: { sp: 40, p: 0, m: 300, makeS: 90, loadS: 30, cap: { capital: 2, city: 1 } },
};
export const HEAVY_KINDS = Object.keys(HEAVY) as readonly HeavyKind[];

export interface HeavyOrder { readonly kind: HeavyKind; readonly placeId: string; remaining: number }

/** What a load costs in P and M, its supply at the price it is bought for. */
export const loadPrice = (k: HeavyKind): number => HEAVY[k].p + HEAVY[k].m + HEAVY[k].sp * SUPPLY_ECON.mPerSp;
export const heavyAt = (p: Place, k: HeavyKind): number => p.heavy?.[k] ?? 0;
/** Has `f` what the next second of making one costs? */
export const paysHeavy = (f: Faction, k: HeavyKind): boolean => freeP(f) >= HEAVY[k].p / HEAVY[k].makeS && freeM(f) >= HEAVY[k].m / HEAVY[k].makeS;
/** May `p` make and keep this for side `f` now? */
export const keepsHeavy = (world: World, f: number, p: Place, k: HeavyKind): boolean => (HEAVY[k].cap[p.kind] ?? 0) > 0 && placeUsable(world, p, f) && (p.capitalOf >= 0 || linkedAt(world, f, p.pos));

/** Take up to `n` loads (fractions: a launcher that still has some rockets takes the rest). Returns what there was. */
export function takeHeavy(p: Place, k: HeavyKind, n: number): number {
  const got = Math.min(n, heavyAt(p, k));
  if (got > 0) p.heavy = { ...p.heavy, [k]: heavyAt(p, k) - got };
  return got;
}

/** What lies there is lost with the town, as its stock (settlements.stockSecond). */
export const loseHeavy = (p: Place): void => { p.heavy = undefined; };

/** What lies at `p` and is being made there. */
export const heavyDue = (f: Faction, p: Place, k: HeavyKind): number => heavyAt(p, k) + (f.heavyOrders ?? []).reduce((n, o) => n + (o.kind === k && o.placeId === p.id ? 1 : 0), 0);

/** All there is of it, and what is being made. */
export function heavyTotal(world: World, f: Faction, k: HeavyKind): number {
  let n = (f.heavyOrders ?? []).reduce((a, o) => a + (o.kind === k ? 1 : 0), 0);
  for (const p of world.places) if (placeOwner(world, p) === f.id) n += heavyAt(p, k);
  return n;
}

/**
 * Once a second, after the stocks (sim.economySecond): the loads being made, the next one, and who stands where they lie is loaded.
 * `want`: how many loads are to lie where, the most urgent place first (groups/salvoPlan.salvoLoads).
 */
export interface HeavyWant { readonly kind: HeavyKind; readonly at: Place; readonly n: number }
export function heavySecond(world: World, want: (world: World, f: Faction) => readonly HeavyWant[]): void {
  for (const f of world.factions) {
    if (!f.alive) continue;
    const orders = f.heavyOrders ?? [];
    if (orders.length > 0) {
      const left: HeavyOrder[] = [];
      for (const o of orders) {
        const p = placeById(world, o.placeId);
        if (!p || placeOwner(world, p) !== f.id) continue; // (taken with the town, as its stock)
        // (paid for as it is made: a missile costs more than a side at war ever has over at one time)
        const row = HEAVY[o.kind];
        if (!placeContested(world, p) && paysHeavy(f, o.kind) && trySpend(f, row.p / row.makeS, row.m / row.makeS).ok) o.remaining -= 1;
        if (o.remaining > 0) left.push(o);
        else p.heavy = { ...p.heavy, [o.kind]: Math.min(HEAVY[o.kind].cap[p.kind] ?? 0, heavyAt(p, o.kind) + 1) };
      }
      f.heavyOrders = left;
    }
    for (const { kind, at: p, n } of want(world, f)) {
      const row = HEAVY[kind];
      if (heavyDue(f, p, kind) + 1e-6 >= n || heavyAt(p, kind) + 1 > (row.cap[p.kind] ?? 0)) continue;
      if ((f.heavyOrders ?? []).some((o) => o.placeId === p.id && o.kind === kind) || supplyBinds(f) || p.stock < row.sp || !paysHeavy(f, kind)) continue;
      p.stock -= row.sp;
      f.heavyOrders = [...(f.heavyOrders ?? []), { kind, placeId: p.id, remaining: row.makeS }];
    }
  }
  loadSecond(world);
}

const SC: Unit[] = [];
/** Launchers that halt where loads lie are loaded; the magazine comes from here alone (settlements.drawsAmmo). */
function loadSecond(world: World): void {
  for (const p of world.places) {
    const owner = placeOwner(world, p);
    if (owner < 0) continue;
    const r = drawRadius(world, p);
    if (!HEAVY_KINDS.some((k) => heavyAt(p, k) > 0) || placeContested(world, p)) continue;
    for (const u of world.spatial.query(p.pos.x, p.pos.z, r, SC)) {
      if (!isSalvo(u) || u.hp <= 0 || u.owner !== owner || u.moving || u.ammo >= 1 || u.fireOrder || inContact(world, u) || dist(u.pos, p.pos) > r) continue;
      const k = armOf(u);
      u.ammo += takeHeavy(p, k, Math.min(1 / HEAVY[k].loadS, 1 - u.ammo));
      if (u.ammo > 1 - 1e-6) u.ammo = 1;
    }
  }
}
