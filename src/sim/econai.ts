import { backToStock, freeM, freeP, setAside } from './purse';
import { leading } from './groups/directiveName';
import { supplyBinds, supplyReserveM } from './supplyBudget';
import type { EconKind } from '../data/types';
import { buildCost, buildingsAt, econCounts, econRules, freeEconSlot, startBuilding } from './econ';
import { enemyDistance } from './frontai';
import { populationCap, populationOf } from './production';
import { placeEfficiency, placeOwner, placeContested } from './settlements';
import type { Faction, Place } from './types';
import { investWeight, profileOf } from './doctrines';
import { setInvestStyle, thinkZones } from './econZoneAi';
import { dist } from './vec';
import type { World } from './world';
import { armyRatio } from './armyWorth';

/**
 * Wave-1 AI investment policy (V22_SPEC §5; the full investment / raid logic is wave 2): the AI
 * supreme HQ puts surplus P/M into economic buildings in safe towns so the halved settlement
 * income does not cripple it. Army first: it invests only with a reserve left after the cost, and
 * more readily when its army is near the population cap.
 */
export const ECON_AI = {
  /** Stock kept back after paying for a building. */
  reserveP: 120,
  reserveM: 220,
  /** Army fullness (present + reserved ÷ cap) above which the HQ invests even on a thin reserve. */
  fullArmy: 0.85,
  /** A place this close to hostile ground is not safe to invest in (m). */
  safeDistance: 450,
  /** Share of income set aside for investment while a safe slot is free. */
  share: 0.2,
  /** Sites under construction at once. */
  maxSites: 2,
  /** Target mix (factories : recruitment offices : depots). */
  mix: { factory: 3, recruit: 2, depot: 1 } as Record<EconKind, number>,
} as const;

/**
 * 2.2 wave 2 (V22_SPEC §5): investment vs army. Appetite 0 … ~1.5 = territory wealth (held places
 * vs the mean of the living factions) × safety (our army vs the strongest known hostile army);
 * 0 while an attack on the capital is coming (homeThreat.alert) or the directive is Defend / Contract. It scales the share of
 * income set aside, the sites built at once and the cash reserve kept for the army.
 */
export const APPETITE = {
  richLo: 0.5,
  richHi: 1.6,
  /** Army ratio (ours ÷ strongest known hostile): no safety at safeLo, full at safeHi. */
  safeLo: 0.5,
  safeHi: 1.0,
  /** Safety floor of the appetite (a weak but unthreatened side still invests a little). */
  safeFloor: 0.5,
  /** Scale so a faction of average wealth and safety invests about the wave-1 share. */
  scale: 1.25,
  /** Extra safe distance from hostile ground when unsafe (m). */
  unsafeDistance: 300,
} as const;

const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

export function investAppetite(world: World, f: Faction): { appetite: number; safe: number } {
  if (f.command.homeThreat.alert || leading(f).kind === 'defend' || leading(f).kind === 'contract') return { appetite: 0, safe: 0 };
  const held = new Map<number, number>();
  for (const o of world.objectives) if (o.owner >= 0 && o.kind !== 'point') held.set(o.owner, (held.get(o.owner) ?? 0) + (o.kind === 'city' ? 3 : o.kind === 'town' ? 2 : 1));
  const alive = world.factions.filter((x) => x.alive);
  const mean = alive.reduce((a, x) => a + (held.get(x.id) ?? 0), 0) / Math.max(1, alive.length);
  const rich = clamp((held.get(f.id) ?? 0) / Math.max(1, mean), APPETITE.richLo, APPETITE.richHi);
  const ratio = Math.min(2, armyRatio(world, f));
  const safe = clamp((ratio - APPETITE.safeLo) / (APPETITE.safeHi - APPETITE.safeLo), 0, 1);
  return { appetite: APPETITE.scale * rich * (APPETITE.safeFloor + (1 - APPETITE.safeFloor) * safe), safe };
}

const appetites = new WeakMap<Faction, number>();
export const lastAppetite = (f: Faction): number => appetites.get(f) ?? 1;

/** Safe owned place with a free slot (ruins first), nearest the capital. */
function investPlace(world: World, f: Faction, safeDistance: number = ECON_AI.safeDistance): Place | null {
  let best: Place | null = null;
  let bs = Infinity;
  const hq = world.hqPos(f.id);
  for (const p of world.places) {
    if (p.capitalOf >= 0 || p.slotPos.length === 0 || placeOwner(world, p) !== f.id || placeContested(world, p)) continue;
    if (freeEconSlot(world, p) < 0 || enemyDistance(world, f.id, p.pos) < safeDistance) continue;
    const ruin = buildingsAt(world, p.id).some((b) => b.ruined);
    const score = dist(p.pos, hq) - (ruin ? 600 : 0) - (p.kind === 'city' ? 200 : 0);
    if (score < bs) {
      bs = score;
      best = p;
    }
  }
  return best;
}

/** Kind most behind the target mix; depots only where the stock is far from the capital. */
function investKind(world: World, f: Faction, p: Place): EconKind {
  const c = econCounts(world, f.id);
  const ruin = buildingsAt(world, p.id).find((b) => b.ruined);
  if (ruin) return ruin.kind;
  // 6.0 stage D: supply is what the army lacks: build what raises intake (a depot here, else M income: paid intake is a share of it)
  if (supplyBinds(f)) return buildingsAt(world, p.id).some((b) => b.kind === 'depot') ? 'factory' : 'depot';
  const kinds: EconKind[] = ['factory', 'recruit'];
  const hasDepot = buildingsAt(world, p.id).some((b) => b.kind === 'depot');
  if (!hasDepot && placeEfficiency(world, p, f.id) < 0.75) kinds.push('depot');
  // The scarcer stock decides: munitions piling up while manpower runs dry → recruitment offices.
  const tilt = f.m > f.p * 1.5 + 100 ? { factory: 0.6, recruit: -0.6 } : f.p > f.m * 1.5 + 100 ? { factory: -0.6, recruit: 0.6 } : { factory: 0, recruit: 0 };
  const want = (k: EconKind): number => (c[k] + 1) / ECON_AI.mix[k] + (k === 'depot' ? 0 : tilt[k]);
  return kinds.reduce((a, b) => (want(b) < want(a) ? b : a));
}

/**
 * Called from the AI city planner (cityai.thinkCity): at most one building per think. Paid from
 * the investment fund (fundSecond) or, with a full army or a fat reserve, straight from stock.
 */
/** Return the money set aside for the next building to the stock (threat, or the steward switched off). */
export function releaseFund(world: World, f: Faction): void {
  const fund = f.econFund;
  Object.assign(fund, backToStock(f, fund.p, fund.m, world.data.rules));
  fund.active = false;
}

export function thinkInvestment(world: World, f: Faction): void {
  if (!econRules(world) || !f.alive) return;
  if (!f.autoInvest) return releaseFund(world, f); // (what had no room in the stock when he switched it off)
  const fund = f.econFund;
  const { appetite: base, safe } = investAppetite(world, f);
  const weight = investWeight(world, f); // 3.0: the doctrine's invest share (doctrines.ts)
  const appetite = base * weight;
  if (profileOf(world, f)) setInvestStyle(f, weight); // zones: the doctrine is the investment style
  appetites.set(f, appetite);
  // 3.0: economic zones (econZoneAi.ts) — rebuild, raise or found one per think.
  thinkZones(world, f, base, safe);
  // Threatened: the money set aside goes back to the army.
  if (appetite <= 0) releaseFund(world, f);
  const maxSites = appetite >= 1.1 ? ECON_AI.maxSites + 1 : appetite >= 0.5 ? ECON_AI.maxSites : appetite > 0 ? 1 : 0;
  const p = econCounts(world, f.id).sites >= maxSites ? null : investPlace(world, f, ECON_AI.safeDistance + APPETITE.unsafeDistance * (1 - safe));
  fund.active = p !== null;
  if (!p) return;
  const kind = investKind(world, f, p);
  const cost = buildCost(world, p, kind, freeEconSlot(world, p));
  const pop = populationOf(world, f);
  const full = (pop.present + pop.reserved) / Math.max(1, populationCap(world, f)) >= ECON_AI.fullArmy;
  const fromFund = fund.p + 1e-9 >= cost.p && fund.m + 1e-9 >= cost.m;
  const keep = 1 / Math.max(0.5, appetite);
  const reserveP = full ? 0 : ECON_AI.reserveP * keep;
  const reserveM = (full ? 0 : ECON_AI.reserveM * keep) + supplyReserveM(f); // 6.0 stage D: and the shells of the next minute
  if (!fromFund && (freeP(f) < cost.p + reserveP || freeM(f) < cost.m + reserveM)) return;
  if (fromFund) {
    // The price goes into the stock for the atomic spend; what is left over stays set aside. (All of it went there, and what was over the cap was lost)
    f.p += cost.p;
    f.m += cost.m;
  }
  const built = typeof startBuilding(world, f, p.id, kind) !== 'string';
  if (built) f.econInvested += cost.p + cost.m;
  if (fromFund && built) {
    fund.p = Math.max(0, fund.p - cost.p);
    fund.m = Math.max(0, fund.m - cost.m);
  } else if (fromFund) {
    f.p -= cost.p;
    f.m -= cost.m;
  }
}

/**
 * Once per second (AI): while a safe slot is waiting, set `share` of what is left of the income aside for it (purse.setAside), up to
 * the dearest building's cost (economy vs army as a measured trade-off: econInvested).
 */
export function fundSecond(world: World, f: Faction): void {
  const r = econRules(world);
  const fund = f.econFund;
  if (!r || !f.autoInvest || !f.alive || !fund.active) return;
  let capP = 0;
  let capM = 0;
  for (const b of Object.values(r.buildings)) {
    capP = Math.max(capP, b.cost_p);
    capM = Math.max(capM, b.cost_m);
  }
  const share = ECON_AI.share * Math.min(1.5, lastAppetite(f));
  const put = setAside(world, f, 'building', share);
  const dp = Math.min(Math.max(0, capP - fund.p), put.p, freeP(f));
  const dm = Math.min(Math.max(0, capM - fund.m), put.m, freeM(f));
  f.p -= dp;
  f.m -= dm;
  fund.p += dp;
  fund.m += dm;
}
