import { heavySecond } from './heavyAmmo';
import { salvoLoads } from './groups/salvoPlan';
import { airSecond, airTick, newAirOrders, observePlanes } from './air';
import { isArtillery } from './indirectTable';
import { homeGrowM, startPlacesM } from './capitalSize';
import { tallyDead, tallySecond } from './armyWorth';
import { initPacts, pactSecond } from './pacts';
import { COMMAND_TICKS, commandPart, lookCommand, orderCommand } from './groups/command6';
import { setOwnClock } from './worksHold';
import { supplyBudgetSecond } from './supplyBudget';
import { bridgeSecond } from './bridgeRepair';
import { engineerSecond } from './engineerJobs';
import { bridgeTick } from './bridgeCut';
import { serviceRoutes } from './routeQueue';
import type { GameData } from '../data/types';
import { thinkUnit } from './behavior';
import { majorityBleed, hqCaptured, updateHq, updateObjective } from './capture';
import { personalityWeights, thinkCity } from './cityai';
import { assignDoctrines, doctrineCaps, doctrinesOn } from './doctrines';
import { updateProjectiles, updateWeapons } from './combat';
import { AI } from './config';
import { applyIncome, economyRates, nodeBonus, splitMul, stewardStep } from './economy';
import { FrontlineField } from './frontline';
import { updateMorale } from './morale';
import { updateHeight, updateMovement } from './movement';
import { advanceProduction, forecastNeeds, populationCap, populationOf, scheduleProduction } from './production';
import { supplyTick, type SupplyNode } from './supply';
import { convoySecond, supplyFlowsOf } from './convoy';
import { initNavy, seaDead, seaGuns, seaSight, seaTick } from './naval/navy';
import { drawSecond, initPlaces, logisticsDemand, seedStocks, stockSecond } from './settlements';
import { musterSecond } from './muster';
import { liftSecond } from './liftRide';
import { econIncome, econSecond } from './econ';
import { fundSecond } from './econai';
import { econZonesSecond, zoneIncome } from './econZones';
import { minefieldSecond } from './minefields';
import { beltSecond } from './beltWorks';
import { capitalDefenceSecond, initCapitalDefence } from './capitalDefence';
import { deployOpening, spawnStartingUnits } from './opening';
import { syncTrenchNav } from './navWorks';
import { observeSettlements } from './visionSettlements';
import { createHighCommand } from './command';
import { initialDirective } from './directive';
import { buildFrontInfoFor } from './frontai';
import { updateInfiltration } from './infiltration';
import type { Faction, MatchConfig, Unit } from './types';
import { hostileMask } from './spatial';
import { DEG, dist } from './vec';
import { placeStructure } from './structures';
import { removeUnit } from './damage';
import { FACTION_COLORS, ROMAN, World } from './world';
import { scaledData } from './scale';
import { sampleStats, STATS_SAMPLE_SECONDS } from './stats';
import { battleSecond } from './events';
import { aboard, initTransport, railSecond, railTick } from './rail';
import { tankDesantTick } from './tankDesant';
import { transportSecond } from './transportjobs';
import { canSpot, observerOf } from './terrainrules';
import { newUpgradeState, upgradeSecond } from './upgrades';
import { supplyStateSecond } from './supplyState';
import { EMPTY_SUPPLY_VIEW, supplyViewOf, type SupplyView } from './supplyView';
import { linkedAt, supplyFieldTick } from './supplyField';
import { SUPPLY_AB } from './supplyTable';
import { isSupplyTruck } from './formulas';

export interface Match {
  readonly world: World;
  readonly front: FrontlineField;
  /** Player-observed field for fog mode (null in open mode — use `front`). */
  readonly frontView: FrontlineField | null;
  supplyNodes: SupplyNode[][];
  /** 6.0 stage D: what the supply overlay shows, per faction (supplyView.ts; rebuilt with the nodes). */
  supplyViews: SupplyView[];
  /** 6.0 stage D: the hand-overs of the last second, for the eye (convoy.supplyFlowsOf: x, z, unit id, SP, owner each), and the sim time they are of. */
  supplyFlows?: number[];
  supplyFlowsAt?: number;
}

function makeFaction(world: World, id: number, isPlayer: boolean): Faction {
  const e = world.data.rules.economy;
  const personalities = world.config.personalities;
  // 3.0: every slot gets a doctrine (seeded, all different in a 4-FFA); an AI's production flavour follows it.
  const doctrine = assignDoctrines(world.config.seed, world.hostile.length, world.config.doctrines)[id];
  const flavour = !isPlayer && doctrinesOn(world) ? world.data.rules.doctrines?.profiles[doctrine]?.personality : undefined;
  const personality = personalities?.[id] ?? flavour ?? (['balanced', 'armor', 'infantry', 'mechanized', 'artillery'] as const)[id % 5];
  // The player's chosen doctrine sets the starting production mix too (balanced = spec defaults).
  const weights = isPlayer && !personalities?.[id] ? { ...world.data.rules.proposed_defaults.production_unit_weights } : personalityWeights(world, personality);
  return {
    id, color: FACTION_COLORS[id], roman: ROMAN[id], isPlayer, cityIdx: id, personality, doctrine, contactAt: world.hostile.map(() => -1), difficulty: world.config.difficulty,
    alive: true, eliminatedAt: null, p: e.starting_p, m: e.starting_m,
    alloc: [...e.allocation_default] as [number, number, number], locks: [false, false, false], autoEconomy: true, autoInvest: true, autoResearch: true, autoEngineering: true, autoCommand: true, autoEngReason: '',
    stewardHoldUntil: 0, stewardLastDir: -1, stewardReason: 'steward.default', stewardParams: {},
    resolve: world.data.rules.victory.initial_resolve, popPresent: 0, popReserved: 0, logistics: 0, supplyDemand: 0,
    weights, startWeights: { ...weights }, caps: doctrineCaps(world, { isPlayer, doctrine }, world.data.rules.proposed_defaults.production_unit_caps), paused: {},
    command: createHighCommand(), depot: 0, econP: 0, econM: 0, econFund: { p: 0, m: 0, active: false }, econInvested: 0, orders: [], manualQueue: [], directive: initialDirective(isPlayer), zones: [], zoneSeq: 0,
    incomeP: 0, incomeM: 0, overflowWarnAt: -1e9, hqProgress: {}, lostUnits: 0, producedUnits: 0,
    spentTotalP: 0, spentTotalM: 0, air: newAirOrders(), aiThinkAt: id * 0.7, trucksUnderFire: [], upgrades: newUpgradeState(),
  };
}

/** Create a match: factions, free initial units and fixed strongpoints (§3.3, §5.2). */
export function createMatch(baseData: GameData, config: MatchConfig): Match {
  const isTest = !!(globalThis as { process?: { env?: Record<string, string> } }).process?.env?.VITEST;
  const defaultScale = isTest ? 10 : (baseData.rules.proposed_defaults.army_scale ?? 1);
  const data = scaledData(baseData, config.armyScale ?? defaultScale);
  const world = new World(data, config);
  const n = world.hostile.length;
  for (let i = 0; i < n; i++) world.factions.push(makeFaction(world, i, !config.spectate && i === config.playerSlot));
  for (const f of world.factions) {
    const city = world.cityOf(f.id);
    // Starting units (§3.3), same roster and spawn order as before 5.1; they stand at a staging point
    // until deployOpening (below) puts each front on its own assembly field (5.1 opening.ts).
    spawnStartingUnits(world, f);
    // 2.1: each capital starts with finished pillboxes at its strongpoints (manned by the standing
    // garrison); a strongpoint with no buildable ground nearby keeps the 1.x fixed MG.
    for (const sp of city.strongpoints) {
      if (!placeStructure(world, f.id, 'pillbox', sp.pos, sp.facingDeg * DEG)) world.spawnUnit(f.id, 'mg', sp.pos, { fixed: true, facingDeg: sp.facingDeg });
    }
  }
  initPacts(world);
  // 3.0: absolute defence perimeter + artillery position at every capital (capitalDefence.ts).
  initCapitalDefence(world);
  // 5.1: the starting army as a deployed force (fields per front, truck park; opening.ts).
  deployOpening(world);
  // Starting territory: settlements near each capital (and closer to it than to any other).
  const initR = data.rules.territory?.initial_radius_m ?? 0;
  for (const o of world.objectives) {
    if (!o.kind || o.kind === 'point') continue;
    let best = -1;
    let bd = Infinity;
    for (const f of world.factions) {
      const d = dist(world.hqPos(f.id), o.pos);
      if (d < bd) { bd = d; best = f.id; }
    }
    if (best >= 0 && bd < startPlacesM(world, best, initR)) o.owner = best;
  }
  // Each side begins with its own port, however far along the coast it lies (naval/).
  for (const f of world.factions) {
    const own = (world.map.sea?.harbours ?? []).map((h) => ({ o: world.objectives.find((q) => q.id === h.place)!, d: dist(world.hqPos(f.id), h.quay) })).sort((a, b) => a.d - b.d)[0];
    if (own && own.o.owner < 0) own.o.owner = f.id;
  }
  // 2.2: production / supply places and their starting stocks (settlements.ts).
  initPlaces(world);
  initNavy(world);
  seedStocks(world);
  // 3.0 road graph, rail lines and stations (rail.ts).
  initTransport(world);
  for (const u of world.units.values()) updateHeight(world, u);
  world.spatial.rebuild(world.aliveUnits);
  const front = new FrontlineField(world, null);
  const frontView = config.infoMode === 'fog' && !config.spectate ? new FrontlineField(world, config.playerSlot) : null;
  const match: Match = { world, front, frontView, supplyNodes: world.factions.map(() => []), supplyViews: [] };
  updateVisibility(world);
  return match;
}

/**
 * updateVisibility scratch (per call, overwritten; never read across calls): the spatial query result
 * and the "clear zones" — 16 m cells whose last observer saw every hostile within its query radius.
 * A zone is a slot in the flat arrays (x, z, r) found by cell key; no object per observer.
 */
const visNear: Unit[] = [];
const zoneSlot = new Map<number, number>();
let zoneXZR = new Float64Array(3 * 256);

/** Zone slot `k` (grows the flat array when a pass has more clear cells than ever before). */
function zoneAt(k: number): number {
  if (3 * k + 3 > zoneXZR.length) {
    const grown = new Float64Array(zoneXZR.length * 2);
    grown.set(zoneXZR);
    zoneXZR = grown;
  }
  return 3 * k;
}

/** Line-of-sight visibility per faction (also used in open mode for spotting/artillery). */
export function updateVisibility(world: World): void {
  const mem = world.data.rules.information.enemy_memory_seconds * world.tickHz;
  const near = visNear;
  const pad = 20;
  // 2v2 shares lastSeen entries between allies (below), so only an unshared entry is updated in place.
  const sharedSeen = world.config.teams === '2v2'; // (a pact copies the entries, below)
  for (const f of world.factions) {
    const vis = world.visibleTo[f.id];
    vis.clear();
    if (!f.alive) continue;
    zoneSlot.clear();
    // Only hostile units can be added, so the query skips cells holding friendly units only.
    const foes = hostileMask(world, f.id);
    for (const u of world.unitsOf(f.id)) {
      if (u.hp <= 0) continue;
      // Height bonus, tower/church perches, forest concealment, window sight (terrainrules.ts).
      const o = observerOf(world, u);
      // 16 m cells on both axes (5.0 keyed z by the metre, so zones were almost never reused). Skipping
      // an observer inside a clear zone adds nothing: every hostile within the zone's radius is in vis.
      const cellKey = (((u.pos.x >> 4) & 0xffff) << 16) | ((u.pos.z >> 4) & 0xffff);
      const slot = zoneSlot.get(cellKey);
      if (slot !== undefined && o.r + Math.hypot(u.pos.x - zoneXZR[slot], u.pos.z - zoneXZR[slot + 1]) <= zoneXZR[slot + 2]) continue;
      const qr = o.r + pad;
      const r2 = o.r * o.r;
      let allInVis = true;
      for (const t of world.spatial.queryOwners(u.pos.x, u.pos.z, qr, foes, near)) {
        if (t.hp <= 0 || !world.isHostile(f.id, t.owner)) continue;
        if (vis.has(t.id)) continue;
        const dx = t.pos.x - u.pos.x;
        const dz = t.pos.z - u.pos.z;
        if (dx * dx + dz * dz <= r2 && canSpot(world, u, o, t)) vis.add(t.id);
        else allInVis = false;
      }
      if (allInVis) {
        const z = slot ?? zoneAt(zoneSlot.size);
        if (slot === undefined) zoneSlot.set(cellKey, z);
        zoneXZR[z] = u.pos.x;
        zoneXZR[z + 1] = u.pos.z;
        zoneXZR[z + 2] = qr;
      }
    }
    seaSight(world, f.id, vis);
    // Owned observation points add an observer with 180 m radius.
    // 5.1: the capital watch ring and every held settlement's watch, open and fog mode (visionSettlements.ts).
    observeSettlements(world, f.id, vis);
    observePlanes(world, f.id, vis); // 6.1 (air.ts)
    for (const o of world.objectives) {
      if (o.owner !== f.id || o.type !== 'observation') continue;
      const y = world.terrain.heightAt(o.pos.x, o.pos.z) + 6;
      for (const t of world.spatial.query(o.pos.x, o.pos.z, 180)) {
        if (t.hp > 0 && world.isHostile(f.id, t.owner) && world.terrain.los(o.pos.x, y, o.pos.z, t.pos.x, t.y + 1.2, t.pos.z)) vis.add(t.id);
      }
    }
    const seen = world.lastSeen[f.id];
    for (const id of vis) {
      const t = world.units.get(id);
      if (!t) continue;
      const s = sharedSeen ? undefined : seen.get(id);
      if (s) {
        // Same key, same Map order as a fresh set(); readers copy (snapshot clone) or read at once (combat).
        s.tick = world.tick;
        s.pos.x = t.pos.x;
        s.pos.z = t.pos.z;
      } else seen.set(id, { tick: world.tick, pos: { x: t.pos.x, z: t.pos.z } });
    }
    for (const [id, s] of seen) if (world.tick - s.tick > mem || !world.unitAlive(id)) seen.delete(id);
  }
  // 2v2 Coalition mode: allied factions share live spotted enemies and recent intel.
  if (world.config.teams === '2v2') {
    for (const a of world.factions) {
      if (!a.alive) continue;
      for (const b of world.factions) {
        if (!b.alive || a.id === b.id || world.isHostile(a.id, b.id)) continue;
        for (const id of world.visibleTo[b.id]) world.visibleTo[a.id].add(id);
        for (const [id, s] of world.lastSeen[b.id]) {
          const cur = world.lastSeen[a.id].get(id);
          if (!cur || s.tick > cur.tick) world.lastSeen[a.id].set(id, s);
        }
      }
    }
  } else if (world.pacts?.pact) {
    // 6.0 a pact: the same between its members (the entries are copied: each side writes in its own, and the pact ends one day).
    const m = world.pacts.pact.members;
    for (const a of m) for (const b of m) {
      if (!world.sharesSight(a, b)) continue;
      for (const id of world.visibleTo[b]) world.visibleTo[a].add(id);
      for (const [id, s] of world.lastSeen[b]) {
        const cur = world.lastSeen[a].get(id);
        if (!cur || s.tick > cur.tick) world.lastSeen[a].set(id, { tick: s.tick, pos: { x: s.pos.x, z: s.pos.z } });
      }
    }
  }
}

/** Once per game second: income, steward, production, supply ammo, capture, morale. */
function economySecond(match: Match): void {
  const world = match.world;
  const rules = world.data.rules;
  for (const f of world.factions) {
    if (!f.alive) continue;
    let man = 0;
    let ind = 0;
    for (const o of world.objectives) {
      if (o.owner !== f.id || o.contested || world.time < o.activeAt) continue;
      if (!inSupply(match, f.id, o.pos)) continue;
      if (o.type === 'manpower') man++;
      else if (o.type === 'industry') ind++;
    }
    const terr = rules.territory;
    let bonus = nodeBonus(man, ind, rules);
    let cityShare = 1;
    if (terr && world.map.objectives.some((o) => o.kind)) {
      // Territory economy: every held, uncontested, connected settlement adds income.
      const k = (rules.proposed_defaults.army_scale ?? 1) * (rules.proposed_defaults.army_scale_income_factor ?? 1);
      let p = 0;
      let m = 0;
      for (const o of world.objectives) {
        if (o.owner !== f.id || o.contested || world.time < o.activeAt || !inSupply(match, f.id, o.pos)) continue;
        p += (terr.income_p_per_min[o.kind] ?? 0) * k;
        m += (terr.income_m_per_min[o.kind] ?? 0) * k;
      }
      // The economy sliders steer all territory, not just the capital: mobilisation scales
      // recruits (P), industry scales munitions (M); the default split is neutral (×1).
      const def = rules.economy.allocation_default;
      p *= splitMul(f.alloc[0], def[0]);
      m *= splitMul(f.alloc[1], def[1]);
      bonus = { p, m };
      cityShare = terr.capital_income_share;
      // Late-war encirclement starvation: after 15 min, a pocketed capital holding zero towns/cities
      // outside its perimeter suffers reduced base capital output (0.65×) so sieges can conclude.
      if (world.time >= 900 && !world.objectives.some((o) => o.owner === f.id && !o.contested && (o.kind === 'town' || o.kind === 'city'))) {
        cityShare *= 0.65;
      }
    }
    // 2.2 economic buildings (econ.ts) add to the territory output.
    const econ = econIncome(world, f.id, (fi, p) => inSupply(match, fi, p));
    const zinc = zoneIncome(world, f.id);
    econ.p += zinc.p;
    econ.m += zinc.m;
    f.econP = econ.p;
    f.econM = econ.m;
    const rates = economyRates(f.alloc, rules, bonus.p + econ.p, bonus.m + econ.m, cityShare);
    f.incomeP = rates.pPerMin;
    f.incomeM = rates.mPerMin;
    f.logistics = rates.logistics;
    if (applyIncome(f, rates, 1, rules) && world.time - f.overflowWarnAt > 60) {
      f.overflowWarnAt = world.time;
      world.note(f.id, 'log.overflow', {}, 'info');
    }
    const pop = populationOf(world, f);
    f.popPresent = pop.present;
    f.popReserved = pop.reserved;
    if (world.tick % (5 * world.tickHz) === 0 && f.autoEconomy) {
      const secs = rules.economy.steward_horizon_s;
      const need = forecastNeeds(world, f, secs);
      const out = stewardStep(f, {
        needP: need.p, needM: need.m, incomeP: (rates.pPerMin * secs) / 60, incomeM: (rates.mPerMin * secs) / 60,
        forecastDemand: logisticsDemand(world, f), logistics: rates.logistics, now: world.time,
      }, rules);
      if (out.changed) {
        const names = ['P', 'I', 'L'];
        f.stewardReason = `steward.shift${names[out.to]}`;
        f.stewardParams = { to: Math.round(out.alloc[out.to] * 100), from: names[out.from] };
      }
    }
    fundSecond(world, f);
    upgradeSecond(world, f);
    scheduleProduction(world, f);
    advanceProduction(world, f, 1);
    convoySecond(world, f);
  }
  match.supplyFlows = supplyFlowsOf(world); // for the eye only (render/supplyFlows.ts)
  match.supplyFlowsAt = world.time;
  // 2.2 logistics: settlement stocks fill, units draw from them; economic buildings.
  stockSecond(world, (fi, p) => inSupply(match, fi, p));
  drawSecond(world);
  heavySecond(world, salvoLoads); // 6.1: rockets made and loaded at the capital and the cities (heavyAmmo.ts)
  musterSecond(world); // 5.1: fresh units draw at their capital gate's muster field (muster.ts)
  liftSecond(world); // 5.1: reinforcement lift tickets and trucks (liftRide.ts)
  econSecond(world);
  // 3.0: economic zones, minefields, the capital perimeter crews.
  econZonesSecond(world, (p) => match.front.ownerAt(p));
  minefieldSecond(world);
  capitalDefenceSecond(world);
  beltSecond(world, (fi, p) => inSupply(match, fi, p)); // 5.2: built-in works of levelled trench lines (beltWorks.ts)
  syncTrenchNav(world); // 5.1: finished trench bays cost trucks / tanks on the nav grids (navWorks.ts)
  for (const u of world.aliveUnits) {
    if (u.hp <= 0) continue;
    supplyTick(world, u, 1);
  }
  for (const o of world.objectives) updateObjective(world, o, 1);
  for (const f of world.factions) updateHq(world, f, 1);
  majorityBleed(world, 1);
  // Territorial collapse: a faction holding no settlements at all bleeds resolve (can't turtle forever).
  const collapse = rules.territory?.collapse_bleed_per_second;
  if (collapse && rules.victory.resolve_enabled && world.map.objectives.some((o) => o.kind)) {
    const k = rules.proposed_defaults.army_scale ?? 1;
    for (const f of world.factions) {
      if (f.alive && !world.objectives.some((o) => o.owner === f.id)) f.resolve = Math.max(0, f.resolve - collapse * k);
    }
  }
}

/**
 * A node pays, a stock takes intake, a belt is supplied only when it is connected. Stage D (docs/SUPPLY_DESIGN.md 5.2):
 * connected = the supply trace reaches it: a way from the capital over ground the enemy is not known to deny
 * (supplyField.linkedAt). The capital's cut-off ring (capitalCutOff.ts) asks the same question of its exits, so an
 * encircled capital is a case of the trace. With `SUPPLY_AB.inSupply` off: the 5.x test of the one cell of the
 * ground-control field.
 */
function inSupply(match: Match, f: number, p: { x: number; z: number }): boolean {
  if (dist(p, match.world.hqPos(f)) <= match.world.data.rules.supply.city_local_radius_m + homeGrowM(match.world, f)) return true;
  if (SUPPLY_AB.field && SUPPLY_AB.inSupply) return linkedAt(match.world, f, p);
  return match.front.ownerAt(p) === f;
}

/** Convoy chains for display: each truck links back to its depot or forward to its supply point. */
function convoyNodes(world: World, f: number): SupplyNode[] {
  const depot = world.cityOf(f).exit;
  const out: SupplyNode[] = [{ pos: depot, radius: world.data.rules.supply.city_local_radius_m + homeGrowM(world, f), parent: null, cut: false }];
  for (const t of world.unitsOf(f)) {
    if (!isSupplyTruck(t.def) || t.hp <= 0) continue;
    const parent = t.truckState === 'out' && t.truckDest ? t.truckDest : depot;
    out.push({ pos: { ...t.pos }, radius: t.truckState === 'unload' ? 190 : 0, parent, cut: t.truckState === 'return' && t.cargo > 1 });
  }
  return out;
}

function checkElimination(match: Match): void {
  const world = match.world;
  const out: Faction[] = [];
  // Defeat = the capital falls (resolve only counts in the optional resolve mode). A war ends
  // only when one side has taken every enemy capital (user decision: no time or territory rule).
  const resolveOn = !!world.data.rules.victory.resolve_enabled;
  for (const f of world.factions) if (f.alive && ((resolveOn && f.resolve <= 0) || hqCaptured(world, f))) out.push(f);
  // Collect all first, then apply (order-independent, F02).
  for (const f of out) {
    f.alive = false;
    f.eliminatedAt = world.time;
    f.orders = [];
    f.manualQueue = [];
    for (const u of world.unitsOf(f.id)) {
      if (u.hp <= 0) continue;
      u.behavior = 'evacuate';
      u.evacuateAt = world.time + world.data.rules.victory.eliminated_evacuation_seconds;
      u.manual = null;
    }
    for (const o of world.objectives) if (o.owner === f.id) o.owner = -1;
    for (const other of world.factions) delete other.hqProgress[f.id];
    for (const g of world.factions) world.note(g.id, 'log.eliminated', { f: f.id, reason: resolveOn && f.resolve <= 0 ? 'resolve' : 'hq' }, 'alert');
  }
  const alive = world.factions.filter((f) => f.alive);
  // (6.0: enemies by the set-up; a pact is no common victory)
  const noHostilesLeft = alive.every((a) => alive.every((b) => !world.rivals(a.id, b.id)));
  if (!world.result && noHostilesLeft && out.length > 0) {
    world.result = alive.length >= 1
      ? { winners: alive.map((f) => f.id), reason: 'last_standing', tick: world.tick }
      : { winners: out.map((f) => f.id), reason: 'mutual', tick: world.tick };
  }
}

/**
 * THE OPENING SECOND, played before the player sees the match (the worker's `init`, behind the loading screen): every flow field is cold, every
 * unit looks for its first way and every side makes its first plan, 1.5 to 3 s of work that would stand still before his eyes. These are
 * ordinary ticks: the war is the same as without it.
 */
export function openMatch(match: Match): void {
  for (let i = 0; i < match.world.tickHz; i++) step(match);
}

/** One fixed simulation tick (AGENT_HANDOFF §5 order). */
export function step(match: Match): void {
  const world = match.world;
  if (world.result) return;
  setOwnClock(world.time); // (unitIntent's works clock: one writer per step, so no path of the step reads a stale one)
  const hz = world.tickHz;
  const units = world.aliveUnits;
  world.spatial.rebuild(units);
  if (world.tick % hz === 0) tallySecond(world); // 6.0: what each side can guess of the armies it does not see (armyWorth.ts)
  if (world.pacts && world.tick % hz === 0) pactSecond(match); // 6.0: who is whose enemy (pacts.ts), before anybody thinks
  // City + front AI at their own cadence.
  for (const f of world.factions) {
    if (!f.alive) continue;
    const cityEvery = f.difficulty === 'easy' ? 30 : f.difficulty === 'hard' ? 12 : AI.cityThinkSeconds;
    if (world.time >= f.aiThinkAt) {
      thinkCity(world, f);
      f.aiThinkAt = world.time + cityEvery;
    }
    // The command structure of battle groups (groups/command6.ts).
    const part = commandPart(world.tick, hz, f.id);
    if (part === 'look') lookCommand(world, f);
    else if (part === 'order') orderCommand(world, f);
  }
  // Unit executor, staggered.
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.hp <= 0) continue;
    if (u.behavior === 'evacuate' && world.time >= u.evacuateAt) {
      // Free its work / pillbox slot at once (the 10 s sweep below is only the backstop).
      removeUnit(world, u, 'evacuated', -1); // 6.0 stage D: booked, and through the one door (damage.removeUnit frees its work / pillbox slot)
      continue;
    }
    if (world.time >= u.thinkAt && !aboard(u)) {
      thinkUnit(world, u);
      const slow = isArtillery(u) ? 1 : units.length > 1000 && u.targetId === null ? 0.65 : 0.4;
      u.thinkAt = world.time + slow + ((u.id * 7) % 10) / 50;
    }
  }
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.hp <= 0) continue;
    updateMorale(world, u, world.dt);
    updateMovement(world, u);
    updateHeight(world, u);
  }
  tankDesantTick(world);
  seaTick(world); // the fleets: yards, lanes, tasks, motion (naval/navy.ts)
  railTick(world);
  bridgeTick(world);
  serviceRoutes(world);
  if (world.tick % Math.round(hz / 2) === 0) {
    updateVisibility(world);
    updateInfiltration(world); // 3.0 zone of control, contacts, rear reports (infiltration.ts)
  }
  supplyFieldTick(world); // 6.0 stage D: the denial field and the supply trace, one faction per slot (supplyField.ts)
  if (world.tick % hz === 0) supplyBudgetSecond(world); // what the supply costs: the stewards' reserve (supplyBudget.ts)
  if (world.tick % hz === 0) supplyStateSecond(world); // ... and what it means for units and parties (supplyState.ts)
  if (world.tick % (2 * hz) === 0) {
    match.supplyNodes = world.factions.map((f) => (f.alive ? convoyNodes(world, f.id) : []));
    // (one viewer-enemy pair's part per round: supplyView.ts)
    const nf = world.factions.length;
    const pair = Math.floor(world.tick / (2 * hz)) % Math.max(1, nf * nf);
    // (only for those who look: the player, or every side when spectating; an AI side's entry stays empty)
    const looks = (id: number): boolean => world.config.spectate || id === world.config.playerSlot;
    match.supplyViews = world.factions.map((f) => (looks(f.id) ? supplyViewOf(world, f.id, match.supplyViews[f.id], Math.floor(pair / nf) === f.id ? pair % nf : -1) : EMPTY_SUPPLY_VIEW));
  }
  for (let i = 0; i < units.length; i++) updateWeapons(world, units[i]);
  seaGuns(world);
  for (const apply of world.deferred) apply();
  world.deferred.length = 0;
  updateProjectiles(world);
  airTick(world); // 6.1 aircraft: flight and bombs (air.ts)
  tallyDead(world);
  seaDead(world);
  world.removeDead();
  if (world.tick % hz === 0) {
    economySecond(match);
    airSecond(world); // 6.1: anti-aircraft fire, refitting, where the staff sends them
    railSecond(world, match.front);
    bridgeSecond(world, (p) => match.front.ownerAt(p));
    engineerSecond(world, (p) => match.front.ownerAt(p)); // 6.0 stage C: wire, pontoons, charges, breaches, the job list
    transportSecond(world);
    battleSecond(world);
  }
  // Front field every 2 s, then one faction's front info per tick: the ~10 ms burst of doing
  // it all at once stalled frames at high game speed. Each side's info is built
  // the tick before its command looks (groups/command6.COMMAND_TICKS), so it reads fresh information.
  const frontPeriod = 2 * hz;
  const phase = world.tick % frontPeriod;
  if (phase === frontPeriod - 7) match.frontView?.update(2);
  else if (phase === frontPeriod - 2) match.front.update(2);
  else {
    const f = (phase - COMMAND_TICKS.info) / COMMAND_TICKS.apart;
    // An eliminated faction's units only evacuate: its front info is never read again.
    if (Number.isInteger(f) && world.factions[f]?.alive) world.frontInfo[f] = buildFrontInfoFor(world, match.front, f);
  }
  if (world.tick % (STATS_SAMPLE_SECONDS * hz) === 0) {
    sampleStats(world.stats, world.time, world.units.values(), world.factions, (f) => ({ popCap: populationCap(world, f), held: world.objectives.filter((o) => o.owner === f.id).length }));
  }
  // Destroyed works (hp 0) are dropped every 10 s so per-unit scans stay short in long wars, and
  // works whose occupant died outside the damage path (evacuation, elimination) are freed.
  if (world.tick % (10 * hz) === 0) {
    for (let i = world.forts.length - 1; i >= 0; i--) {
      const f = world.forts[i];
      if (f.hp <= 0 && f.kind !== 'pontoon' && !f.permanent && f.bayId === undefined) world.forts.splice(i, 1);
      else if (f.occupant !== null && !world.unitAlive(f.occupant)) f.occupant = null;
      if (f.occupants && f.occupants.some((id) => !world.unitAlive(id))) f.occupants = f.occupants.filter((id) => world.unitAlive(id));
    }
  }
  checkElimination(match);
  world.tick++;
  setOwnClock(world.time); // (commands applied between two steps — a player's order — read the time of the step to come)
}
