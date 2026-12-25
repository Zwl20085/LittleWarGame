import { refund, trySpend } from './economy';
import { COMMAND6_AB } from './groups/contracts';
import { HOME } from './commandTable';
import { assignJob, labourBuild, canAfford, enemyNear, isStructure, jobOf, jobRank, startStructure, structureSiteOk, STRUCT, type StructureKind } from './structures';
import { Ground } from './terrain';
import { onTransportJob } from './transportjobs';
import { onRepairDuty } from './bridgeRepair';
import { planEngineerWorks } from './engineerJobs';
import { startLine, WORKS } from './works';
import type { Faction, Fort, Front, Unit, Zone } from './types';
import { planWorksTiers, tierSitesWaiting } from './worksTiers';
import { labourZoneStep, planZoneJobs, zoneSitesWaiting } from './econZones';
import { zoneEngineerMul } from './econZoneAi';
import { perimeterSitesWaiting, planPerimeterRepair } from './capitalDefence';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';
import { FIELDWORKS_TABLE, type EngineerJobClass } from './fieldworksTable';
import { addBay, bayCostP, bayExists, bayWorkSeconds, digInBayCostP, digsFromSlot, isBay, isDigInBay, labourDt, labourSite, markDigIn, traceOnWorld } from './fieldworks';
import { labourTier, needsWork } from './worksTiers';
import { repairable } from './beltTable';
import { heldSlotLine } from './frontslots';
import { frontHolding, frontHoldingSticky } from './frontLineHold';
import { drawnSitesWaiting, planDrawnLines } from './drawnLines';

export { frontHolding };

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
  place: {
    /** A pressed town gets a pillbox only with this × its M cost to spare. */
    spareMul: 3,
    /** …this far inside the approach trench. */
    insetM: 18,
    poolR: 700,
  },
  /** Builders wanted per open site: engineers for buildings, engineers + riflemen for trenches. */
  buildersPerSite: 2,
  diggersPerTrench: 2,
  /**
   * AI factions with building work waiting and too few engineers queue one (manual-queue priority,
   * one per HQ think): engineers wanted = buildings waiting (planned or open), at most `maxEngineers`.
   * (Soak, first build: the AI's production mix fielded no engineer in the first 5 min, so no pillbox rose.)
   */
  maxEngineers: 0.4,
  /** …and no request while the faction already has this many engineers (alive + queued). */
  maxEngineersAll: 0.8,
  /** The request is announced (log.engineersRequested) at most this often per faction. */
  requestNoteS: 120,
  /** Engineers this close to their front's planned bridge are left to build it. */
  bridgeKeepM: 500,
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
  if (!COMMAND6_AB.on) planFrontLines(world, f); // (6.0 command structure: the squads that hold dig, groups/proposeWork.ts)
  // 3.0: works upgrades / minefields / perimeter repairs, and economic-zone jobs.
  planWorksTiers(world, f);
  planEngineerWorks(world, f); // 6.0 stage C: the HQ's wire (engineerJobs.ts)
  planCapitalLine(world, f);
  planPerimeterRepair(world, f);
  if (!COMMAND6_AB.on) planZoneJobs(world, f); // (groups/groupWorks.ts deals the engineers)
  requestEngineers(world, f);
}

// ---------------------------------------------------------------- 5.1 labour detachments

/** Rear sites within this of the capital are labour's (m). A function: HOME is in an import cycle (no top-level read). */
const labourRearM = (): number => HOME.worksRadiusM + FIELDWORKS_TABLE.labour.rearPadM;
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
  if (!labourSite(f.id, site, world.hqPos(f.id), labourRearM(), (p, r) => enemyNear(world, f.id, p, r))) return false;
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
    .filter((w) => w.kind !== 'pontoon' && w.kind !== 'wire' && needsWork(w) && labourSite(f.id, w, hq, labourRearM(), near))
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
  return !enemyNear(world, f.id, world.hqPos(f.id), FIELDWORKS_TABLE.labour.safeM + labourRearM());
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
  const plans = [quiet ? undefined : capitalPlans.get(f), ...zonePlansOf(f).values(), ...[...(frontDigs.get(f)?.values() ?? [])].map((d) => d.plan)];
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
 * sites (at most `maxEngineers`), queue the missing engineers at manual-queue priority, up to
 * `maxEngineersAll` engineers in all, and say so in the log. A paused engineer line is respected.
 */
function requestEngineers(world: World, f: Faction): void {
  if (f.paused.engineer) return;
  // Caps scale with the army (army_scale 10 fields ~20 engineers; the seed values are per scale 1).
  const k = world.data.rules.proposed_defaults.army_scale ?? 1;
  // 3.0: an investing faction (econZoneAi.zoneEngineerMul) keeps more engineers for its zones.
  const zk = zoneEngineerMul(world, f);
  const want = Math.min(Math.max(1, Math.round(PLANS.maxEngineers * k * zk)), sitesWaiting(world, f));
  if (want <= 0) return;
  // Engineers on other errands (sieges, occupations, bridges) do not count, up to a hard cap on all engineers.
  const queued = f.orders.filter((o) => o.unitId === 'engineer').length + f.manualQueue.filter((q) => q.unitId === 'engineer').length;
  let free = queued;
  let all = queued;
  for (const u of world.unitsOf(f.id)) {
    if (u.hp <= 0 || u.def.id !== 'engineer') continue;
    all++;
    if (freeHand(f, u, world)) free++;
  }
  const n = Math.min(want - free, Math.max(2, Math.round(PLANS.maxEngineersAll * k * zk)) - all);
  if (n <= 0) return;
  f.manualQueue = [...f.manualQueue, ...Array.from({ length: n }, () => ({ unitId: 'engineer', frontId: -1 }))];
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
  const hq = world.hqPos(f.id);
  const started = advancePlan(world, f, plan, PLANS.capital.maxOpen, (site) => capitalPool(world, f, hq, site));
  if (started && !capitalAnnounced.has(f)) {
    capitalAnnounced.add(f);
    world.note(f.id, 'log.capitalLine', {}, 'info');
  }
}

/** Trenches across the exit approach at HOME.trenchR, pillboxes on their flanks (fixed for the match). */
function layoutCapital(world: World, f: Faction): Plan {
  const hq = world.hqPos(f.id);
  const ht = f.command.homeThreat;
  const bearing = ht.active ? ht.bearing : headingTo(hq, world.cityOf(f.id).exit);
  const want = world.data.rules.command.capital_line_works;
  const nT = Math.max(0, Math.round(want.trench ?? 0));
  const nP = Math.max(0, Math.round(want.pillbox ?? 0));
  // 5.1: one traced fire trench across the approach just outside the town's edge (the street
  // grid is not dug up), as long as the old arc of pieces.
  const lineR = capitalLineR(world, hq, bearing);
  const half0 = (nT * PLANS.capital.trenchStepRad) / 2;
  const c = polar(hq, bearing, lineR);
  const w = Math.sin(half0) * lineR;
  const along = { x: -Math.sin(bearing), z: Math.cos(bearing) };
  const trenches = nT > 0 ? bayItems(world, { x: c.x - along.x * w, z: c.z - along.z * w }, { x: c.x + along.x * w, z: c.z + along.z * w }, bearing) : [];
  const pills: PlanItem[] = [];
  const half = (nT * PLANS.capital.trenchStepRad) / 2 + PLANS.capital.pillboxFlankRad - PLANS.capital.trenchStepRad / 2;
  for (let i = 0; i < nP; i++) {
    const a = nP === 1 ? bearing : bearing - half + (2 * half * i) / (nP - 1);
    const p = resolve(world, 'pillbox', polar(hq, a, lineR - PLANS.capital.pillboxBackM), a);
    if (p) pills.push(item('pillbox', p, a));
  }
  return { key: 'capital', items: [...trenches.slice(0, 2), ...interleave(pills, trenches.slice(2))], cls: 'rear' };
}

/** Capital line radius: `edgePadM` beyond the town's edge on the bearing, within [HOME.trenchR, worksRadiusM − 30]. */
function capitalLineR(world: World, hq: V2, bearing: number): number {
  const max = HOME.worksRadiusM - 30;
  let r = HOME.trenchR;
  while (r < max && world.terrain.groundAt(hq.x + Math.cos(bearing) * r, hq.z + Math.sin(bearing) * r) === Ground.Town) r += 5;
  return Math.min(max, r === HOME.trenchR ? r : r + EDGE_PAD_M);
}
const EDGE_PAD_M = 15;

/** Engineers near the capital; riflemen (trenches only) a little closer in. */
function capitalPool(world: World, f: Faction, hq: V2, site: Fort): Unit[] {
  const out: Unit[] = [];
  for (const u of world.unitsOf(f.id)) {
    if (!freeHand(f, u, world)) continue;
    const d = dist(u.pos, hq);
    // Home guards man the buildings (structures.seekGarrison); riflemen of quiet fronts dig.
    if (u.def.id === 'engineer' ? d < PLANS.capital.poolR : canDig(u, site) && d < PLANS.capital.rifleR && u.opRole === 'line' && quietFront(f, u)) out.push(u);
  }
  return byDistance(out, site.pos);
}

const byDistance = (us: Unit[], p: V2): Unit[] => us.sort((x, y) => dist(x.pos, p) - dist(y.pos, p) || x.id - y.id);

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
    advancePlan(world, f, plan, PLANS.zone.maxOpen, (site) => zonePool(world, f, z, site));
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

// ---------------------------------------------------------------- 5.1 fronts dig in

interface FrontDig {
  readonly plan: Plan;
  readonly a: V2;
  readonly b: V2;
  readonly at: number;
}
/** Per faction: front id -> its dig-in plan; per front: where its defended line stood and since when. */
const frontDigs = new WeakMap<Faction, Map<number, FrontDig>>();
const frontStill = new WeakMap<Front, { a: V2; b: V2; since: number }>();

/**
 * The line a front digs: its defend / fortify order's line; or, for any other front that is
 * holding (frontHolding: `auto` or `attack` orders alike), the line through its own front row of
 * rifle slots (frontslots.slotLine, digIn.slotMinLenM..autoLenM), so its squads dig and man bays
 * where they stand (dig-where-you-stand reach). A front holding inside its own town digs nothing
 * there (no open ground: traceTrenchLine finds no run; its houses are the cover). A falling-back
 * front digs nothing (it is on the march). Plan churn: planFrontLines traces only once the line has
 * stood `digIn.afterS` within `digIn.stillM`, and a re-traced line adopts the bays already dug.
 */
export function digLineOf(world: World, s: Front): { a: V2; b: V2 } | null {
  if ((s.order.kind === 'defend' || s.order.kind === 'fortify') && s.line) return s.line;
  if (s.order.kind === 'fallBack' || !frontHoldingSticky(world, s)) return null; // 5.1 grace (frontLineHold.HOLD_GRACE)
  const D = FIELDWORKS_TABLE.digIn;
  // Squads arriving, dying or shuffling move the row: the line is held (frontslots.heldSlotLine).
  return heldSlotLine(world, s, { rowM: D.slotRowM, minSquads: D.slotMinSquads, minLenM: D.slotMinLenM, maxLenM: D.autoLenM }, D.stillM);
}

/** Seconds the front's dig line has stood within `digIn.stillM` (0 when it has none). */
function stillFor(world: World, s: Front): number {
  const line = digLineOf(world, s);
  if (!line) {
    frontStill.delete(s);
    return 0;
  }
  const st = frontStill.get(s);
  if (!st || dist(st.a, line.a) > FIELDWORKS_TABLE.digIn.stillM || dist(st.b, line.b) > FIELDWORKS_TABLE.digIn.stillM) {
    frontStill.set(s, { a: { ...line.a }, b: { ...line.b }, since: world.time });
    return 0;
  }
  return world.time - st.since;
}

/** The middle `maxLenM` of a–b. */
function clipLine(a: V2, b: V2): [V2, V2] {
  const len = dist(a, b);
  const k = Math.min(1, FIELDWORKS_TABLE.digIn.maxLenM / Math.max(1, len));
  const c = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  return [{ x: c.x + (a.x - c.x) * k, z: c.z + (a.z - c.z) * k }, { x: c.x + (b.x - c.x) * k, z: c.z + (b.z - c.z) * k }];
}

/**
 * A front with a dig line (digLineOf: an ordered defend / fortify line, or a holding front's battle
 * line) that stood still `digIn.afterS` digs a traced fire trench along it (its own engineers and riflemen, rank `front`), and a support line with communication
 * trenches `support.afterS` later. A moved line or another order drops the plan (works stay).
 */
function planFrontLines(world: World, f: Faction): void {
  let m = frontDigs.get(f);
  if (!m) frontDigs.set(f, (m = new Map()));
  const live = new Set<number>();
  for (const s of f.fronts) {
    const line = digLineOf(world, s);
    if (stillFor(world, s) < FIELDWORKS_TABLE.digIn.afterS || !line) continue;
    live.add(s.id);
    let d = m.get(s.id);
    if (!d || dist(d.a, line.a) > FIELDWORKS_TABLE.digIn.stillM || dist(d.b, line.b) > FIELDWORKS_TABLE.digIn.stillM) {
      if (d) dropDigPlan(world, f, d.plan);
      const [a, b] = clipLine(line.a, line.b);
      const n = lineNormal(a, b, s.facing);
      d = { plan: { key: `front:${s.id}`, items: bayItems(world, a, b, Math.atan2(n.z, n.x)), cls: 'front', digIn: true }, a: { ...line.a }, b: { ...line.b }, at: world.time };
      m.set(s.id, d);
    }
    if (!d.plan.supported && world.time - d.at >= FIELDWORKS_TABLE.support.afterS) {
      d.plan.supported = true;
      const [a, b] = clipLine(d.a, d.b);
      d.plan.items.push(...supportItems(world, f, a, b, s.facing));
    }
    const fid = s.id;
    advancePlan(world, f, d.plan, FIELDWORKS_TABLE.digIn.maxOpen, (site) => frontDigPool(world, f, fid, site), FIELDWORKS_TABLE.digIn.startsPerThink);
  }
  for (const [id, d] of [...m]) {
    if (live.has(id)) continue;
    dropDigPlan(world, f, d.plan);
    m.delete(id);
  }
}

/**
 * A front's dig plan is dropped (its line moved, or it stopped holding): give back escrow, and
 * withdraw its bays nobody has begun (progress 0, no digger on the job), refunding their price.
 * 5.1 soak (seed 7): such bays were orphaned — no plan ever assigned diggers to them again, so they
 * stood at progress 0.00 for minutes with the front's engineers idle in its pool, and their places
 * stayed taken for later lines. Begun bays stay (works stay).
 */
function dropDigPlan(world: World, f: Faction, plan: Plan): void {
  for (const it of plan.items) {
    releaseEscrow(world, f, it);
    if (it.fortId === null) continue;
    const fort = world.forts.find((x) => x.id === it.fortId);
    it.fortId = null;
    if (!fort || fort.hp <= 0 || fort.progress > 0 || !fort.start || !fort.end || !isDigInBay(world, fort)) continue;
    if ([...world.unitsOf(f.id)].some((u) => jobOf(world, u) === fort.id)) continue;
    fort.hp = 0; // sim.ts removes forts at hp 0
    refund(f, digInBayCostP(world, fort.start, fort.end), 0, world.data.rules);
  }
}

/**
 * The front's own engineers (from `zone.frontPoolR`, roaming the line), then its line riflemen that
 * stand at their slot within digIn reach of the site (they dig where they stand: fieldworks.digsFromSlot).
 */
export function frontDigPool(world: World, f: Faction, frontId: number, site: Fort): Unit[] {
  const out: { u: Unit; rank: number; d: number }[] = [];
  const slots = f.fronts.find((x) => x.id === frontId)?.slots ?? {};
  for (const u of world.unitsOf(f.id)) {
    if (u.frontId !== frontId || !freeHand(f, u, world)) continue;
    const d = dist(u.pos, site.pos);
    if (u.def.id === 'engineer' && d <= PLANS.zone.frontPoolR) out.push({ u, rank: 0, d });
    else if (u.opRole === 'line' && canDig(u, site) && digsFromSlot(u, slots[u.id], site, jobOf(world, u) !== site.id)) out.push({ u, rank: 1, d });
  }
  return out.sort((x, y) => x.rank - y.rank || x.d - y.d || x.u.id - y.u.id).map((x) => x.u);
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

/**
 * Builders of a zone site: the zone's front's engineers (from `frontPoolR`) first, then any free
 * engineer within `poolR`; riflemen of the zone's front near the site dig its trenches. A zone whose
 * front dissolved (frontId null or gone) is built by whoever is in range.
 */
function zonePool(world: World, f: Faction, z: Zone, site: Fort): Unit[] {
  const out: { u: Unit; rank: number; d: number }[] = [];
  const fid = z.frontId !== null && f.fronts.some((x) => x.id === z.frontId) ? z.frontId : null;
  for (const u of world.unitsOf(f.id)) {
    if (!freeHand(f, u, world)) continue;
    const d = dist(u.pos, site.pos);
    const own = fid !== null && u.frontId === fid;
    if (u.def.id === 'engineer') {
      if (own ? d <= PLANS.zone.frontPoolR : d <= PLANS.zone.poolR) out.push({ u, rank: own ? 0 : 1, d });
    } else if (own && u.opRole === 'line' && d <= PLANS.zone.poolR && canDig(u, site)) out.push({ u, rank: 2, d });
  }
  return out.sort((x, y) => x.rank - y.rank || x.d - y.d || x.u.id - y.u.id).map((x) => x.u);
}

// ---------------------------------------------------------------- pressed towns (homeguard.fortifyPlace)

/**
 * A pressed town / city whose approach trench stands: add a pillbox just inside it when M allows,
 * and keep engineers on an unfinished one.
 */
export function planPlaceStructure(world: World, f: Faction, centre: V2, radius: number, bearing: number): void {
  let site: Fort | null = null;
  for (const w of world.forts) {
    if (w.owner === f.id && w.hp > 0 && isStructure(w.kind) && dist(w.pos, centre) < radius + 60) {
      if (w.progress >= 1) return;
      site = w;
    }
  }
  if (!site) {
    if (!canAfford(world, f, 'pillbox', PLANS.place.spareMul - 1)) return;
    const p = resolve(world, 'pillbox', polar(centre, bearing, radius - PLANS.place.insetM), bearing);
    if (!p || enemyNear(world, f.id, p, STRUCT.noBuildEnemyM)) return;
    site = startStructure(world, f, 'pillbox', p, bearing, PLANS.place.spareMul - 1);
    if (!site) return;
  }
  const s = site;
  assignBuilders(world, [s], () => byDistance(world.unitsOf(f.id).filter((u) => u.def.id === 'engineer' && freeHand(f, u, world) && dist(u.pos, s.pos) < PLANS.place.poolR), s.pos), 'front');
}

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
function advancePlan(world: World, f: Faction, plan: Plan, maxOpen: number, pool: (site: Fort) => Unit[], startsPerThink = 1): boolean {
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
  for (const site of open) assignBuilders(world, [site], () => pool(site), plan.cls);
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
  const take = Math.min(cost - it.paid, Math.max(0, f.p) * PLANS.escrowShare);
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
  if (it.paid === 0 && f.p >= cost * 2 && trySpend(f, cost, 0).ok) it.paid = cost;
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

/** Keep `buildersPerSite` (trenches: `diggersPerTrench`) assigned to each site, nearest first. */
export function assignBuilders(world: World, sites: Fort[], pool: () => Unit[], cls: EngineerJobClass = 'rear'): void {
  const rank = FIELDWORKS_TABLE.engineerRank[cls];
  for (const site of sites) {
    // 5.1: labour builds it (rear, quiet): no engineers.
    if (isLabourSite(world, site) || admitLabour(world, site)) continue;
    // 6.0 command structure: the planners only start sites, one deal over all of them says who builds (groups/groupWorks.ts).
    if (COMMAND6_AB.on) continue;
    // 3.0: upgrades, minefields and perimeter repairs are engineer work too (worksTiers.ts).
    const engineersOnly = isStructure(site.kind) || !!site.upgrade || repairable(site) || site.kind === 'minefield' || site.kind === 'wire' || !!site.permanent;
    const want = engineersOnly ? PLANS.buildersPerSite : PLANS.diggersPerTrench;
    // The pool's order is the preference (nearest first, or ranked by the pool).
    const cands = pool().filter((u) => engineersOnly ? u.def.id === 'engineer' : canDig(u, site));
    let have = 0;
    for (const u of cands) {
      if (jobOf(world, u) === site.id) {
        assignJob(world, u, site, cls);
        have++;
      }
    }
    for (const u of cands) {
      if (have >= want) break;
      // 5.1: a free hand, or one on a job of a worse priority class.
      if (jobOf(world, u) !== null && jobRank(world, u) <= rank) continue;
      assignJob(world, u, site, cls);
      have++;
    }
  }
}

/** Engineers dig twice as fast; riflemen and engineers may dig trenches, only engineers build. */
function canDig(u: Unit, site: Fort): boolean {
  return (site.kind === 'trench' || site.kind === 'sandbag') && (u.def.id === 'engineer' || u.def.id === 'infantry');
}

/**
 * Not on another errand: alive, not manual / routing / spearhead / op role, not bridging, not in a
 * building, not on an engineer transport job (review HIGH 1: one owner per engineer — a transport
 * worker belongs to transportjobs until released; transportjobs in turn skips engineers with a job here).
 */
export function freeHand(f: Faction, u: Unit, world: World): boolean {
  if (u.hp <= 0 || u.fixed || u.manual || u.routing || u.spearhead || u.fortId !== null || u.mounted) return false;
  if (u.behavior !== 'advance' && u.behavior !== 'rally') return false;
  if (COMMAND6_AB.on) return !(u.def.id === 'engineer' && (onTransportJob(world, u) || onRepairDuty(world, u))); // (its group's task says the rest: engineerJobs.worksAt)
  if (u.opRole !== 'line' && !(u.opRole === 'garrison' && u.opObjective === `hq:${f.id}`)) return false;
  if (u.def.id === 'engineer' && (onTransportJob(world, u) || onRepairDuty(world, u))) return false;
  // Engineers at (or near) their front's river crossing stay on the bridge.
  const s = f.fronts.find((x) => x.id === u.frontId);
  return !(u.def.id === 'engineer' && s?.bridgeSite && dist(u.pos, s.bridgeSite.mid) < PLANS.bridgeKeepM);
}

/** A rifleman's front (6.0: his group) is not attacking or in an operation (it can spare a digger). */
function quietFront(f: Faction, u: Unit): boolean {
  if (COMMAND6_AB.on) return !u.order6 || u.order6.purpose === 'hold';
  const s = f.fronts.find((x) => x.id === u.frontId);
  return !!s && s.posture !== 'assault' && s.opPhase === '';
}
