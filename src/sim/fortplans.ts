import { homeWorksM } from './capitalSize';
import { freeP } from './purse';
import { refund, trySpend } from './economy';
import { HOME } from './commandTable';
import { labourBuild, enemyNear, isStructure, startStructure, structureSiteOk, STRUCT, type StructureKind } from './structures';
import { ringedCity } from './capitalTown';
import { Ground } from './terrain';
import { onTransportJob } from './transportjobs';
import { onRepairDuty } from './bridgeRepair';
import { planEngineerWorks } from './engineerJobs';
import { startLine, WORKS } from './works';
import type { Faction, Fort, Unit } from './types';
import { planWorksTiers, tierSitesWaiting } from './worksTiers';
import { labourZoneStep, zoneSitesWaiting } from './econZones';
import { zoneEngineerMul } from './econZoneAi';
import { perimeterSitesWaiting, planPerimeterRepair } from './capitalDefence';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';
import { FIELDWORKS_TABLE, type EngineerJobClass } from './fieldworksTable';
import { addBay, bayCostP, bayExists, bayWorkSeconds, digInBayCostP, isBay, labourDt, labourSite, markDigIn, traceOnWorld } from './fieldworks';
import { labourTier, needsWork } from './worksTiers';
import { repairable } from './beltTable';
import { drawnSitesWaiting, planDrawnLines } from './drawnLines';


/**
 * AI construction plans (2.0, user rules 5/6/8): where the engineers build defensive works.
 *  - Capital line (rule 8, "首都区域必须有驻防、且必须有工兵建设一道防线"): from minute 1 every faction
 *    builds `rules.command.capital_line_works` (trenches + pillboxes) across the capital's exit
 *    approach (HOME.trenchR, the home-defence geometry), rebuilding what is destroyed.
 *  - Fortified zone (筑垒地域, 2.1): every non-cancelled `Faction.zones` entry (one per Fortify
 *    order, fronts.addZone) is a permanent project — trenches along its line, pillboxes at the ends
 *    and a bunker behind the centre, facing away from the capital — built whatever the front's
 *    current order (user: 筑垒地域是永备工事). A cancelled zone stops (escrow released, standing
 *    works kept). Builders: the zone's front's engineers first, then any free engineer in range.
 *  - Pressed towns (homeguard.fortifyPlace): a pillbox behind the approach trench when M allows.
 * Runs once per HQ think (5 s) from homeguard.fortifyHome; builders are assigned here (engineers;
 * riflemen help with trenches only) and do the work in behavior.thinkUnit → structures.structureDuty.
 */
export const PLANS = {
  capital: {
    /** First capital-line site this long after the start (2.1: the two starting engineers start at once). */
    startS: 20,
    /** Trenches at HOME.trenchR, this far apart (rad) around the exit bearing; pillboxes on the flanks. */
    trenchStepRad: 0.34,
    pillboxFlankRad: 0.36,
    pillboxBackM: 6,
    maxOpen: 2,
    /** Builders: engineers within this of the capital; riflemen (trenches) within `rifleR`. */
    poolR: 1500,
    rifleR: 700,
  },
  zone: {
    trenchSpacingM: 55,
    maxTrenches: 4,
    /** Pillboxes at these fractions of the line (lines ≥ `twoPillboxM`; else one at the centre). */
    pillboxT: [0.08, 0.92],
    twoPillboxM: 120,
    pillboxBackM: 6,
    bunkerBackM: 18,
    maxOpen: 2,
    poolR: 1200,
    /** The zone's own front's engineers are called from this far. */
    frontPoolR: 3000,
  },
  /** Builders wanted per open site: engineers for buildings, engineers + riflemen for trenches. */
  buildersPerSite: 2,
  /**
   * Building work waiting raises the number of engineers in the army (requestEngineers): engineers wanted = buildings waiting (planned or open), at most `maxEngineers`.
   * (Soak, first build: the AI's production mix fielded no engineer in the first 5 min, so no pillbox rose.)
   */
  maxEngineers: 0.4,
  /** …and no request while the faction already has this many engineers (standing and on order). */
  maxEngineersAll: 0.8,
  /** The request is announced (log.engineersRequested) at most this often per faction. */
  requestNoteS: 120,
  /**
   * Trenches are paid in instalments: each HQ think takes up to this share of the P in stock
   * until the cost is collected (production competes for every point of P; a 120 P lump sum with
   * a 50 % reserve was never available in the soak, so half the capitals had no trench at 6 min).
   */
  escrowShare: 0.5,
  /** A failed start (budget, pacing, enemy) is retried after this. */
  retryS: 15,
  /** Nudges tried around a planned point until the ground is good (m, radial then lateral). */
  nudges: [[0, 0], [-15, 0], [15, 0], [0, 12], [0, -12], [-28, 0], [-15, 14], [-15, -14]] as readonly (readonly [number, number])[],
} as const;

type ItemKind = 'trench' | StructureKind;

interface PlanItem {
  readonly kind: ItemKind;
  readonly pos: V2;
  readonly facing: number;
  /** 5.1: a trench item is one bay of a traced line, from `start` to `end` (fieldworks.ts). */
  readonly start?: V2;
  readonly end?: V2;
  fortId: number | null;
  failedAt: number;
  /** P already collected for a trench (escrow instalments). */
  paid: number;
}

interface Plan {
  readonly key: string;
  readonly items: PlanItem[];
  /** 5.1: engineer job class of its sites (FIELDWORKS_TABLE.engineerRank). */
  readonly cls: EngineerJobClass;
  /** 5.1: a fortified zone's support line and communication trenches were added. */
  supported?: boolean;
  /** 5.1 soak: a front's own dig-in line (planFrontLines): digIn.costShare, digIn.noBuildEnemyM. */
  readonly digIn?: boolean;
}

const capitalPlans = new WeakMap<Faction, Plan>();
/** Fortified-zone plans per faction, by zone id (2.1: zones outlive the orders that created them). */
const zonePlans = new WeakMap<Faction, Map<number, Plan>>();
const capitalAnnounced = new WeakSet<Faction>();
/** The one plan item per faction collecting trench instalments (escrows do not stack across zones). */
const escrowHolder = new WeakMap<Faction, PlanItem>();
const requestNotedAt = new WeakMap<Faction, number>();

function zonePlansOf(f: Faction): Map<number, Plan> {
  let m = zonePlans.get(f);
  if (!m) zonePlans.set(f, (m = new Map()));
  return m;
}

/**
 * Per-HQ-think entry point (homeguard.fortifyHome). 5.1: labour detachments first (rear sites
 * they build get no engineers), then the planners in engineer priority order: the fronts' zones,
 * obstacles and upgrades, the capital, perimeter repairs, economic zones.
 */
export function planStructures(world: World, f: Faction): void {
  if (!f.alive) return;
  labourStep(world, f);
  planZones(world, f);
  planDrawnLines(world, f); // 6.0: drawn defence lines (drawnLines.ts)
  // 3.0: works upgrades / minefields / perimeter repairs, and economic-zone jobs.
  planWorksTiers(world, f);
  planEngineerWorks(world, f); // 6.0 stage C: the HQ's wire (engineerJobs.ts)
  planCapitalLine(world, f);
  planPerimeterRepair(world, f);
  requestEngineers(world, f);
}

// ---------------------------------------------------------------- 5.1 labour detachments

/** Rear sites within this of the capital are labour's (m). */
const labourRearM = (world: World, f: number): number => homeWorksM(world, f) + FIELDWORKS_TABLE.labour.rearPadM;
/** Sites the faction's labour works this think. */
const labourSets = new WeakMap<Faction, Set<number>>();

/** Does labour build this site (no engineers wanted)? */
export function isLabourSite(world: World, site: { readonly id: number; readonly owner: number }): boolean {
  const f = world.factions[site.owner];
  return !!f && (labourSets.get(f)?.has(site.id) ?? false);
}

/** A site started after this think's labour step joins it while labour has room. */
function admitLabour(world: World, site: Fort): boolean {
  const f = world.factions[site.owner];
  const set = f ? labourSets.get(f) : undefined;
  if (!f || !set || set.size >= FIELDWORKS_TABLE.labour.maxSites || site.kind === 'pontoon' || site.kind === 'wire' || !needsWork(site)) return false;
  if (!labourSite(f.id, site, world.hqPos(f.id), labourRearM(world, f.id), (p, r) => enemyNear(world, f.id, p, r))) return false;
  set.add(site.id);
  return true;
}

/** `seconds` of one engineer's work by labour on a site. */
function labourWork(world: World, site: Fort, seconds: number): void {
  if (site.upgrade || site.kind === 'minefield' || site.permanent || repairable(site)) labourTier(world, site, seconds);
  else if (isStructure(site.kind)) labourBuild(world, site, seconds);
  else if (site.kind === 'trench' || site.kind === 'sandbag') {
    const ws = isBay(site) ? bayWorkSeconds(site) : WORKS[site.kind].workSeconds;
    site.progress = Math.min(1, site.progress + (seconds * 2) / ws);
  }
}

/**
 * The rear's labour: up to `labour.maxSites` own sites needing work near the capital with no known
 * enemy within `labour.safeM` progress at `labour.rate` engineers' worth, nearest the capital first.
 */
function labourStep(world: World, f: Faction): void {
  const set = new Set<number>();
  labourSets.set(f, set);
  const dt = labourDt(world, f);
  const hq = world.hqPos(f.id);
  const near = (p: V2, r: number): boolean => enemyNear(world, f.id, p, r);
  const sites = world.forts
    .filter((w) => w.kind !== 'pontoon' && w.kind !== 'wire' && needsWork(w) && labourSite(f.id, w, hq, labourRearM(world, f.id), near))
    .sort((a, b) => dist(a.pos, hq) - dist(b.pos, hq) || a.id - b.id)
    .slice(0, FIELDWORKS_TABLE.labour.maxSites);
  for (const w of sites) {
    set.add(w.id);
    if (dt > 0) labourWork(world, w, dt * FIELDWORKS_TABLE.labour.rate);
  }
  // Economic-zone sites (econZones.ts) anywhere the enemy is not near.
  const zones = world.econZones
    .filter((z) => z.owner === f.id && !z.ruined && z.progress < 1 && !near(z.pos, FIELDWORKS_TABLE.labour.safeM))
    .sort((a, b) => dist(a.pos, hq) - dist(b.pos, hq) || a.id - b.id)
    .slice(0, FIELDWORKS_TABLE.labour.maxZoneSites);
  for (const z of zones) {
    set.add(z.id);
    if (dt > 0) labourZoneStep(world, z, dt * FIELDWORKS_TABLE.labour.rate);
  }
}

/** Capital sites labour will take (counted out of the engineer request). */
function capitalQuiet(world: World, f: Faction): boolean {
  return !enemyNear(world, f.id, world.hqPos(f.id), FIELDWORKS_TABLE.labour.safeM + labourRearM(world, f.id));
}

/** Plan items (buildings and trenches) not yet finished: the capital line and every live zone. */
function sitesWaiting(world: World, f: Faction): number {
  let n = tierSitesWaiting(world, f) + zoneSitesWaiting(world, f) + perimeterSitesWaiting(world, f) + drawnSitesWaiting(f);
  // 5.1: what labour builds needs no engineers.
  for (const id of labourSets.get(f) ?? []) {
    const w = world.fortById(id);
    if (w ? w.upgrade || w.permanent || w.kind === 'minefield' || w.kind === 'at_emplacement' : world.econZones.some((z) => z.id === id)) n--;
  }
  const quiet = capitalQuiet(world, f);
  const plans = [quiet ? undefined : capitalPlans.get(f), ...zonePlansOf(f).values()];
  for (const p of plans) {
    for (const it of p?.items ?? []) {
      const fort = it.fortId !== null ? world.fortById(it.fortId) : undefined;
      if (!fort || fort.hp <= 0 || fort.progress < 1) n++;
    }
  }
  return Math.max(0, n);
}

/**
 * The supreme HQ's war-effort automation (2.1, every faction including the player's — user
 * finding "单位生产似乎不顾及需求"): when works wait and the free engineers are fewer than the
 * sites (at most `maxEngineers`), the army is to have the missing engineers too (production.targetArmy), up to
 * `maxEngineersAll` in all, and the log says so. They rank with the automatic: behind the player's own orders, within his
 * cap, and not at all while engineers are paused; with his automatic engineering off only for the lines he has drawn.
 */
function requestEngineers(world: World, f: Faction): void {
  f.engineersAsked = 0;
  if (f.paused.engineer) return;
  // Caps scale with the army (army_scale 10 fields ~20 engineers; the seed values are per scale 1).
  const k = world.data.rules.proposed_defaults.army_scale ?? 1;
  // 3.0: an investing faction (econZoneAi.zoneEngineerMul) keeps more engineers for its zones.
  const zk = zoneEngineerMul(world, f);
  const want = Math.min(Math.max(1, Math.round(PLANS.maxEngineers * k * zk)), f.isPlayer && !f.autoEngineering ? drawnSitesWaiting(f) : sitesWaiting(world, f));
  if (want <= 0) return;
  // Engineers on other errands (sieges, occupations, bridges) do not count, up to a hard cap on all engineers.
  const queued = f.orders.filter((o) => o.unitId === 'engineer').length;
  let free = queued;
  let all = queued;
  for (const u of world.unitsOf(f.id)) {
    if (u.hp <= 0 || u.def.id !== 'engineer') continue;
    all++;
    if (freeHand(world, u)) free++;
  }
  const n = Math.min(want - free, Math.max(2, Math.round(PLANS.maxEngineersAll * k * zk)) - all);
  if (n <= 0) return;
  f.engineersAsked = all + n;
  if (world.time - (requestNotedAt.get(f) ?? -1e9) >= PLANS.requestNoteS) {
    requestNotedAt.set(f, world.time);
    world.note(f.id, 'log.engineersRequested', { n }, 'info');
  }
}

// ---------------------------------------------------------------- capital line

function planCapitalLine(world: World, f: Faction): void {
  if (world.time < PLANS.capital.startS) return;
  let plan = capitalPlans.get(f);
  if (!plan) {
    plan = layoutCapital(world, f);
    capitalPlans.set(f, plan);
  }
  const started = advancePlan(world, f, plan, PLANS.capital.maxOpen);
  if (started && !capitalAnnounced.has(f)) {
    capitalAnnounced.add(f);
    world.note(f.id, 'log.capitalLine', {}, 'info');
  }
}

/** Trenches across the exit approach at HOME.trenchR, pillboxes on their flanks (fixed for the match). */
function layoutCapital(world: World, f: Faction): Plan {
  const hq = world.hqPos(f.id);
  const ht = f.command.homeThreat;
  const toward = ht.active ? ht.bearing : headingTo(hq, world.cityOf(f.id).exit);
  const want = world.data.rules.command.capital_line_works;
  const nT = Math.max(0, Math.round(want.trench ?? 0));
  const nP = Math.max(0, Math.round(want.pillbox ?? 0));
  // 5.1: one traced fire trench across the approach just outside the town's edge (the street
  // grid is not dug up), as long as the old arc of pieces.
  const half0 = (nT * PLANS.capital.trenchStepRad) / 2;
  // It is as long as it was before a city without suburbs (m), however far out it lies: the works and crews are the same, and
  // the farmsteads outside the outer ring road stand on its flanks.
  const nearerAt = (r: number): number => Math.min(1, (HOME.worksRadiusM - LINE_INSIDE_M) / r);
  const lineAt = (bearing: number, r: number): PlanItem[] => {
    const c = polar(hq, bearing, r);
    const w = Math.sin(half0) * r * nearerAt(r);
    const along = { x: -Math.sin(bearing), z: Math.cos(bearing) };
    return bayItems(world, { x: c.x - along.x * w, z: c.z - along.z * w }, { x: c.x + along.x * w, z: c.z + along.z * w }, bearing);
  };
  let bearing = toward;
  let lineR = capitalLineR(world, f.id, hq, toward);
  let trenches = nT > 0 ? lineAt(bearing, lineR) : [];
  // 6.0: outside the suburbs stand farms, hedges and lanes, and a line laid blindly there had no room at 1 capital of 72 and less than 60 of its
  // 145 m at 8 more: it is moved out a little, or along the edge, to the nearest ground that takes it.
  const asked = 2 * Math.sin(half0) * lineR * nearerAt(lineR);
  const dug = (t: readonly PlanItem[]): number => t.reduce((n, i) => n + dist(i.start!, i.end!), 0);
  let have = dug(trenches);
  for (const [out, turn] of nT > 0 ? LINE_MOVES : []) {
    if (have >= LINE_ENOUGH * asked) break;
    const r = capitalLineR(world, f.id, hq, toward + turn) + out;
    const t = lineAt(toward + turn, r);
    const n = dug(t);
    if (n > have) { have = n; trenches = t; bearing = toward + turn; lineR = r; }
  }
  const nearer = nearerAt(lineR);
  const pills: PlanItem[] = [];
  const half = ((nT * PLANS.capital.trenchStepRad) / 2 + PLANS.capital.pillboxFlankRad - PLANS.capital.trenchStepRad / 2) * nearer;
  for (let i = 0; i < nP; i++) {
    const a = nP === 1 ? bearing : bearing - half + (2 * half * i) / (nP - 1);
    const p = resolve(world, 'pillbox', polar(hq, a, lineR - PLANS.capital.pillboxBackM), a);
    if (p) pills.push(item('pillbox', p, a));
  }
  return { key: 'capital', items: [...trenches.slice(0, 2), ...interleave(pills, trenches.slice(2))], cls: 'rear' };
}

/**
 * Capital line radius: `edgePadM` beyond the town's edge on the bearing, within [HOME.trenchR, homeWorksM − LINE_INSIDE_M].
 * 6.0: outside the outer ring road where the capital has one: the road is no edge of the town, and is the line's own way along its back.
 */
const LINE_INSIDE_M = 30;
function capitalLineR(world: World, f: number, hq: V2, bearing: number): number {
  const max = homeWorksM(world, f) - LINE_INSIDE_M;
  const ring = ringedCity(world.map, hq)?.ring;
  let r: number = ring ? ring.outerM + ROAD_HALF_M : HOME.trenchR;
  while (r < max && world.terrain.groundAt(hq.x + Math.cos(bearing) * r, hq.z + Math.sin(bearing) * r) === Ground.Town) r += 5;
  return Math.min(max, r === HOME.trenchR ? r : r + EDGE_PAD_M);
}
const EDGE_PAD_M = 15;
/** Share of the asked length that is a line. */
const LINE_ENOUGH = 0.5;
/** Where else the line may lie: metres farther out (within the capital's works), and turned about the HQ (rad), nearest first. */
const LINE_MOVES: readonly (readonly [number, number])[] = [0, 0.1, -0.1, 0.2, -0.2, 0.3, -0.3].flatMap((turn) => [0, 15, 30].map((out) => [out, turn] as const));
/** Half a road's painted width (terrain.ts). */
const ROAD_HALF_M = 8;



// ---------------------------------------------------------------- fortified zones (2.1, Faction.zones)

/** Build every live zone; a cancelled (or vanished) zone's plan is dropped, its standing works stay. */
function planZones(world: World, f: Faction): void {
  const plans = zonePlansOf(f);
  const live = new Set<number>();
  for (const z of f.zones) {
    if (z.cancelled) continue;
    live.add(z.id);
    let plan = plans.get(z.id);
    if (!plan) {
      plan = layoutZone(world, f, `zone:${z.id}`, z.a, z.b);
      plans.set(z.id, plan);
    }
    if (!plan.supported && world.time - z.createdAt >= FIELDWORKS_TABLE.support.afterS) {
      plan.supported = true;
      plan.items.push(...supportItems(world, f, z.a, z.b));
    }
    advancePlan(world, f, plan, PLANS.zone.maxOpen);
  }
  for (const [id, plan] of [...plans]) {
    if (live.has(id)) continue;
    for (const it of plan.items) releaseEscrow(world, f, it);
    plans.delete(id);
  }
}

/** The works of the side's fortified zones begun so far. */
export function zoneSites(f: Faction): Set<number> {
  const out = new Set<number>();
  for (const p of zonePlansOf(f).values()) for (const it of p.items) if (it.fortId !== null) out.add(it.fortId);
  return out;
}

/** Trenches along a–b, pillboxes at the ends (one at the centre on short lines), a bunker behind the centre. */
function layoutZone(world: World, f: Faction, key: string, a: V2, b: V2): Plan {
  const hq = world.hqPos(f.id);
  const len = Math.max(1, dist(a, b));
  const c = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  let nx = -(b.z - a.z) / len;
  let nz = (b.x - a.x) / len;
  if (nx * (c.x - hq.x) + nz * (c.z - hq.z) < 0) {
    nx = -nx;
    nz = -nz;
  }
  const facing = Math.atan2(nz, nx);
  const at = (t: number, back: number): V2 => ({ x: a.x + (b.x - a.x) * t - nx * back, z: a.z + (b.z - a.z) * t - nz * back });
  // 5.1: the zone's fire trench is one traced line along a–b (bays, centre first).
  const trenches = bayItems(world, a, b, facing);
  const pts = len >= PLANS.zone.twoPillboxM ? PLANS.zone.pillboxT : [0.5];
  const pills = pts.map((t) => resolve(world, 'pillbox', at(t, PLANS.zone.pillboxBackM), facing)).filter((p): p is V2 => !!p).map((p) => item('pillbox', p, facing));
  const bp = resolve(world, 'bunker', at(0.5, PLANS.zone.bunkerBackM), facing);
  const items = [...trenches.slice(0, 3), ...pills, ...(bp ? [item('bunker', bp, facing)] : []), ...trenches.slice(3)];
  return { key, items, cls: 'front' };
}

/** Unit normal of a–b pointing away from the capital (the zone's enemy side). */
function awayNormal(world: World, f: Faction, a: V2, b: V2): V2 {
  const hq = world.hqPos(f.id);
  const len = Math.max(1, dist(a, b));
  const c = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const n = { x: -(b.z - a.z) / len, z: (b.x - a.x) / len };
  return n.x * (c.x - hq.x) + n.z * (c.z - hq.z) < 0 ? { x: -n.x, z: -n.z } : n;
}

/** Unit normal of a–b on the side of heading `toward`. */
function lineNormal(a: V2, b: V2, toward: number): V2 {
  const len = Math.max(1, dist(a, b));
  const n = { x: -(b.z - a.z) / len, z: (b.x - a.x) / len };
  return n.x * Math.cos(toward) + n.z * Math.sin(toward) < 0 ? { x: -n.x, z: -n.z } : n;
}

/**
 * 5.1: a zone that stood `support.afterS` gets a support line `support.backM` behind its fire
 * trench and communication trenches between the two every `support.commEveryM`.
 */
function supportItems(world: World, f: Faction, a: V2, b: V2, toward?: number): PlanItem[] {
  const S = FIELDWORKS_TABLE.support;
  const n = toward === undefined ? awayNormal(world, f, a, b) : lineNormal(a, b, toward);
  const facing = Math.atan2(n.z, n.x);
  const back = (p: V2, m: number): V2 => ({ x: p.x - n.x * m, z: p.z - n.z * m });
  const out = bayItems(world, back(a, S.backM), back(b, S.backM), facing);
  const len = dist(a, b);
  const k = Math.max(1, Math.round(len / S.commEveryM));
  for (let i = 0; i < k; i++) {
    const t = (i + 0.5) / k;
    const p = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
    out.push(...bayItems(world, back(p, 4), back(p, S.backM - 4), facing, true));
  }
  return out;
}

/**
 * Bay items of a traced trench line a–b facing `facing` (fieldworks.traceOnWorld), the bays
 * nearest the line's centre first (comm: in order from the front, so the trench grows back).
 */
function bayItems(world: World, a: V2, b: V2, facing: number, comm = false): PlanItem[] {
  const c = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const out: PlanItem[] = [];
  for (const run of traceOnWorld(world, a, b, facing)) {
    for (let i = 1; i < run.length; i++) {
      const s = run[i - 1];
      const e = run[i];
      out.push({ ...item('trench', { x: (s.x + e.x) / 2, z: (s.z + e.z) / 2 }, facing), start: s, end: e });
    }
  }
  return comm ? out : out.sort((x, y) => dist(x.pos, c) - dist(y.pos, c) || x.pos.x - y.pos.x || x.pos.z - y.pos.z);
}


// ---------------------------------------------------------------- pressed towns (homeguard.fortifyPlace)

// ---------------------------------------------------------------- shared

const item = (kind: ItemKind, pos: V2, facing: number): PlanItem => ({ kind, pos, facing, fortId: null, failedAt: -1e9, paid: 0 });
const polar = (o: V2, a: number, r: number): V2 => ({ x: o.x + Math.cos(a) * r, z: o.z + Math.sin(a) * r });

function interleave<T>(a: T[], b: T[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i < a.length) out.push(a[i]);
    if (i < b.length) out.push(b[i]);
  }
  return out;
}

/** First nudge of `p` (radial along `facing`, then lateral) where the work can stand. */
export const siteNear = (world: World, kind: StructureKind, p: V2, facing: number): V2 | null => resolve(world, kind, p, facing);
function resolve(world: World, kind: ItemKind, p: V2, facing: number): V2 | null {
  const cx = Math.cos(facing);
  const cz = Math.sin(facing);
  for (const [r, l] of PLANS.nudges) {
    const q = { x: p.x + cx * r - cz * l, z: p.z + cz * r + cx * l };
    if (kind === 'trench' ? lineSiteOk(world, q) : structureSiteOk(world, q)) return q;
  }
  return null;
}

function lineSiteOk(world: World, p: V2): boolean {
  const t = world.terrain;
  if (!t.inBounds(p.x, p.z) || t.buildingH(p.x, p.z) > 0 || t.slopeAt(p.x, p.z) > STRUCT.maxSiteSlopeDeg) return false;
  return world.nav(false, 35).nearestPassable(p, 6) !== null && t.groundAt(p.x, p.z) !== Ground.Water;
}

/**
 * Track the plan's sites, start at most one missing item per think (budget, pacing, no enemy
 * near; destroyed works are rebuilt) and give every open site its builders. Returns whether a
 * site was started.
 */
function advancePlan(world: World, f: Faction, plan: Plan, maxOpen: number, startsPerThink = 1): boolean {
  const open: Fort[] = [];
  for (const it of plan.items) {
    const fort = it.fortId !== null ? world.forts.find((x) => x.id === it.fortId) : undefined;
    if (fort && fort.hp > 0) {
      if (fort.progress < 1) open.push(fort);
      continue;
    }
    it.fortId = null;
  }
  let started = 0;
  for (const it of plan.items) {
    if (started >= startsPerThink || open.length >= maxOpen) break;
    if (it.fortId !== null || world.time - it.failedAt < PLANS.retryS) continue;
    const fort = startItem(world, f, it, plan.digIn === true);
    if (!fort) {
      // A trench still collecting its instalments retries next think (one item at a time).
      if (it.paid > 0) break;
      it.failedAt = world.time;
      continue;
    }
    it.fortId = fort.id;
    if (fort.progress < 1) {
      open.push(fort);
      started++;
    }
  }
  for (const site of open) askLabour(world, [site]);
  return started > 0;
}

/** Start (or adopt an existing own trench at) one plan item (`digIn`: a front's own dig-in line). */
function startItem(world: World, f: Faction, it: PlanItem, digIn = false): Fort | null {
  if (enemyNear(world, f.id, it.pos, digIn ? FIELDWORKS_TABLE.digIn.noBuildEnemyM : STRUCT.noBuildEnemyM)) {
    // The enemy is on the site: give the instalments back (another site may collect meanwhile).
    releaseEscrow(world, f, it);
    return null;
  }
  if (it.kind !== 'trench') return startStructure(world, f, it.kind, it.pos, it.facing, HOME.reserveCostMul);
  if (it.start && it.end) return startBayItem(world, f, it, it.start, it.end, digIn);
  for (const w of world.forts) {
    if (w.hp > 0 && (w.kind === 'trench' || w.kind === 'sandbag') && dist(w.pos, it.pos) < WORKS.trench.length * 0.7) {
      if (w.owner !== f.id) return null;
      releaseEscrow(world, f, it);
      return w;
    }
  }
  if (!collect(f, it, WORKS.trench.costP * (world.data.rules.proposed_defaults.army_scale ?? 1))) return null;
  const fort = startLine(world, f, 'trench', it.pos, it.facing, true);
  if (fort) {
    it.paid = 0;
    if (escrowHolder.get(f) === it) escrowHolder.delete(f);
  }
  return fort;
}

/** Escrow instalments toward `cost`; true once it is all collected. */
function collect(f: Faction, it: PlanItem, cost: number): boolean {
  if (it.paid >= cost - 1e-6) return true;
  // One trench collects at a time per faction (several zones must not each take half the stock).
  const holder = escrowHolder.get(f);
  if (holder && holder !== it && holder.paid > 0) return false;
  escrowHolder.set(f, it);
  const take = Math.min(cost - it.paid, freeP(f) * PLANS.escrowShare);
  if (take > 0 && trySpend(f, take, 0).ok) it.paid += take;
  return it.paid >= cost - 1e-6;
}

/** 5.1: start (or adopt a standing own trench over) one bay of a traced line. */
function startBayItem(world: World, f: Faction, it: PlanItem, a: V2, b: V2, digIn = false): Fort | null {
  const ex = bayExists(world, a, b);
  if (ex) {
    if (ex.owner !== f.id) return null;
    releaseEscrow(world, f, it);
    return ex;
  }
  // 5.1: paid outright when the stock allows (escrow instalments only when P is short).
  const cost = digIn ? digInBayCostP(world, a, b) : bayCostP(world, a, b);
  if (it.paid === 0 && freeP(f) >= cost * 2 && trySpend(f, cost, 0).ok) it.paid = cost;
  if (!collect(f, it, cost)) return null;
  const fort = addBay(world, f.id, a, b, it.facing);
  if (digIn) markDigIn(world, fort);
  it.paid = 0;
  if (escrowHolder.get(f) === it) escrowHolder.delete(f);
  return fort;
}

/** Give back what an item collected (plan dropped, or an existing trench adopted). */
function releaseEscrow(world: World, f: Faction, it: PlanItem): void {
  if (it.paid > 0) refund(f, it.paid, 0, world.data.rules);
  it.paid = 0;
  if (escrowHolder.get(f) === it) escrowHolder.delete(f);
}

/** The rear's labour is asked for each site (isLabourSite); every other site's engineers come from the one deal (groups/groupWorks.ts). */
export function askLabour(world: World, sites: readonly Fort[]): void {
  for (const site of sites) if (!isLabourSite(world, site)) admitLabour(world, site);
}


/**
 * Not on another errand: alive, not manual / routing, not bridging, not in a
 * building, not on an engineer transport job (review HIGH 1: one owner per engineer — a transport
 * worker belongs to transportjobs until released; transportjobs in turn skips engineers with a job here).
 */
export function freeHand(world: World, u: Unit): boolean {
  if (u.hp <= 0 || u.fixed || u.manual || u.routing || u.fortId !== null || u.mounted) return false;
  if (u.behavior !== 'advance' && u.behavior !== 'rally') return false;
  return !(u.def.id === 'engineer' && (onTransportJob(world, u) || onRepairDuty(world, u)));
}

