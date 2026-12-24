import { playerTakes } from './unitIntent';
import { beltRules, levelOf } from './beltTable';
import {
  DRAWN, DRAWN_AB, DEFENCE_TEMPLATES, TEMPLATE_RULES, drawnOf, holdForLine, polyLength, sideNormal,
  type DefenceTemplate, type DrawnLine, type TemplateWork,
} from './drawnOrders';
import { refund, trySpend } from './economy';
import { addBay, bayCostP, bayExists, traceOnWorld } from './fieldworks';
import { assignBuilders, freeHand, isLabourSite } from './fortplans';
import { startMinefield, tierRules } from './minefields';
import { ENGINEER_AB } from './engineerTable';
import { startWire, wireAt, wireCost, wireSections } from './wire';
import { assignJob, enemyNear, jobOf, startStructure, STRUCT, structureDef, structureSiteOk } from './structures';
import { leaveTask, releaseSquad } from './tasks';
import { Ground } from './terrain';
import type { Faction, Fort, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 drawn defence lines (docs/V6_DESIGN.md 3.2, 4.5): the works order behind a line drawn on the map.
 * `layoutDefenceLine` turns polyline + template into the list of work sites (pure: the UI preview and the order use the
 * same call), `openDefenceLine` validates, charges the whole price into the line's escrow and registers it,
 * `planDrawnLines` (per HQ think, fortplans.planStructures) starts the sites out of the escrow and keeps engineers on
 * them, `cancelDefenceLine` gives back what was not begun. The player's command (commands/drawn.ts) and an AI planner
 * call the same three functions.
 *
 * Money (as the existing works do it): the first build of every site (digging, buildings, mines) is paid when the line
 * is ordered. Trench levels 2-4 are raised afterwards by the trench-level planner (beltPlan.ts, `Fort.goal`) and paid
 * section by section as they start, exactly as the `upgradeLine` order; `laterP` / `laterM` is their estimate.
 * Cancel: the escrow of sites not started comes back, sites started but not begun (progress 0, nobody on the job) are
 * withdrawn and refunded (fortplans.dropDigPlan's rule); begun works stay and are not refunded.
 */

export type LineFail = 'OUT_OF_BOUNDS' | 'BAD_TERRAIN' | 'BAD_SITE' | 'ENEMY_GROUND';

export interface LineSite {
  readonly kind: 'trench' | 'minefield' | 'wire' | TemplateWork;
  readonly pos: V2;
  readonly facing: number;
  /** Trench bays: their ends. */
  readonly start?: V2;
  readonly end?: V2;
  /** Trench bays: the level the template wants (1 = as dug). */
  readonly level?: number;
  readonly costP: number;
  readonly costM: number;
  readonly ok: boolean;
  readonly reason?: LineFail;
}

export interface LineSegment { readonly a: V2; readonly b: V2; readonly ok: boolean; readonly reason?: LineFail }

export interface LineLayout {
  readonly sites: LineSite[];
  readonly segments: LineSegment[];
  readonly lengthM: number;
  readonly side: 1 | -1;
  /** Price of the buildable sites, charged at the order. */
  readonly costP: number;
  readonly costM: number;
  /** Estimate of the trench levels above 1, paid as their sections start. */
  readonly laterP: number;
  readonly laterM: number;
  /** Buildable sites, and those the ground refuses. */
  readonly okSites: number;
  readonly badSites: number;
}

export interface LayoutOpts {
  /** Reverse the enemy side (default: the side away from the own capital). */
  readonly flip?: boolean;
  /** Ground control at a point (match.front.ownerAt): ground held by a hostile faction is refused. */
  readonly ownerAt?: (p: V2) => number;
}

/** Nudges tried round a building's planned point (m: toward the enemy, along the line). */
const NUDGES: readonly (readonly [number, number])[] = [[0, 0], [-8, 0], [8, 0], [0, 8], [0, -8], [-14, 0], [-10, 10], [-10, -10]];

/** The enemy side of a polyline: away from the capital, seen from its middle; `flip` reverses. */
export function lineSide(world: World, owner: number, pts: readonly V2[], flip = false): 1 | -1 {
  const a = pts[0];
  const b = pts[pts.length - 1];
  const hq = world.hqPos(owner);
  const mid = pointAlong(pts, polyLength(pts) / 2).p;
  const n = sideNormal(a, b, 1);
  const away = n.x * (mid.x - hq.x) + n.z * (mid.z - hq.z) >= 0 ? 1 : -1;
  return (flip ? -away : away) as 1 | -1;
}

/** Point at arc length `s` of a polyline and the index of its segment. */
function pointAlong(pts: readonly V2[], s: number): { p: V2; seg: number } {
  let left = Math.max(0, s);
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    if (left <= l || i === pts.length - 1) {
      const t = l > 0 ? Math.min(1, left / l) : 0;
      return { p: { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t }, seg: i - 1 };
    }
    left -= l;
  }
  return { p: { ...pts[0] }, seg: 0 };
}

const dry = (world: World, p: V2): boolean => {
  const t = world.terrain;
  if (!t.inBounds(p.x, p.z) || t.buildingH(p.x, p.z) > 0) return false;
  const g = t.groundAt(p.x, p.z);
  return g !== Ground.Water && g !== Ground.Ford;
};

/** Is most of a-b ground one can build on (sampled every 15 m)? */
function segmentGround(world: World, a: V2, b: V2): boolean {
  const n = Math.max(1, Math.ceil(dist(a, b) / 15));
  let good = 0;
  for (let k = 0; k <= n; k++) if (dry(world, { x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n })) good++;
  return good * 2 > n + 1;
}

/** Estimated price of raising `lengthM` of trench from level 1 to `level` (belts.levels: per-metre share plus the works each level installs). */
export function levelsEstimate(world: World, lengthM: number, level: number): { p: number; m: number } {
  const r = beltRules(world);
  let p = 0;
  let m = 0;
  if (!r) return { p, m };
  for (let l = 2; l <= Math.min(level, r.levels.length); l++) {
    const rule = r.levels[l - 1];
    p += (rule.cost_p * lengthM) / r.per_m;
    m += (rule.cost_m * lengthM) / r.per_m;
    for (const w of rule.works) {
      const d = structureDef(world, w.kind);
      const old = w.replaces ? structureDef(world, w.replaces) : null;
      const n = Math.floor(lengthM / w.every_m);
      p += n * Math.max(0, d.cost_p - (old?.cost_p ?? 0));
      m += n * Math.max(0, d.cost_m - (old?.cost_m ?? 0));
    }
  }
  return { p, m };
}

/** Highest trench level the rules allow (1 when trench levels are off). */
export const maxTrenchLevel = (world: World): number => beltRules(world)?.levels.length ?? 1;

/** Can this template be ordered under the match's rules? */
export function templateAvailable(world: World, template: DefenceTemplate): boolean {
  const rule = TEMPLATE_RULES[template];
  if (rule.minesAheadM !== null && !tierRules(world)) return false;
  if (rule.wireAheadM != null && !ENGINEER_AB.wire) return false;
  return rule.trench <= maxTrenchLevel(world);
}

/**
 * The work sites of `template` along the polyline `pts` for `owner`. Pure (reads the ground and the standing works);
 * deterministic. Sites come in building order: buildings, then trench bays from the middle outward, then mines.
 */
export function layoutDefenceLine(world: World, owner: number, pts: readonly V2[], template: DefenceTemplate, opts: LayoutOpts = {}): LineLayout {
  const rule = TEMPLATE_RULES[template];
  const side = lineSide(world, owner, pts, opts.flip);
  const lengthM = polyLength(pts);
  const hostile = (p: V2): boolean => {
    const o = opts.ownerAt ? opts.ownerAt(p) : -1;
    return o >= 0 && o !== owner && world.isHostile(owner, o);
  };
  const facingOf = (seg: number): number => { const n = sideNormal(pts[seg], pts[seg + 1], side); return Math.atan2(n.z, n.x); };
  const buildings: LineSite[] = [];
  const bays: LineSite[] = [];
  const mines: LineSite[] = [];
  const wires: LineSite[] = [];
  const segments: LineSegment[] = [];
  const mid = pointAlong(pts, lengthM / 2).p;

  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const facing = facingOf(i);
    const c = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
    let reason: LineFail | undefined;
    if (!world.terrain.inBounds(a.x, a.z) || !world.terrain.inBounds(b.x, b.z)) reason = 'OUT_OF_BOUNDS';
    else if (hostile(c)) reason = 'ENEMY_GROUND';
    else if (!segmentGround(world, a, b)) reason = 'BAD_TERRAIN';
    if (!reason && rule.trench > 0) {
      let n = 0;
      for (const run of traceOnWorld(world, a, b, facing)) {
        for (let k = 1; k < run.length; k++) {
          const s = run[k - 1];
          const e = run[k];
          const ex = bayExists(world, s, e);
          if (ex && ex.owner !== owner) continue;
          // A standing own trench is taken over as it is: nothing to pay.
          bays.push({ kind: 'trench', pos: { x: (s.x + e.x) / 2, z: (s.z + e.z) / 2 }, facing, start: s, end: e, level: rule.trench, costP: ex ? 0 : bayCostP(world, s, e), costM: 0, ok: true });
          n++;
        }
      }
      if (n === 0) reason = 'BAD_TERRAIN';
    }
    if (!reason && rule.minesAheadM !== null) {
      const m = tierRules(world)?.minefield;
      const len = dist(a, b);
      const n = m ? Math.max(1, Math.floor(len / m.length_m)) : 0;
      for (let k = 0; k < n && m; k++) {
        const t = (k + 0.5) / n;
        const p = { x: a.x + (b.x - a.x) * t + Math.cos(facing) * rule.minesAheadM, z: a.z + (b.z - a.z) * t + Math.sin(facing) * rule.minesAheadM };
        const clash = world.forts.some((w) => w.kind === 'minefield' && w.hp > 0 && dist(w.pos, p) < m.length_m * 0.6)
          || mines.some((x) => x.ok && dist(x.pos, p) < m.length_m * 0.6);
        const ok = dry(world, p) && !clash;
        mines.push({ kind: 'minefield', pos: p, facing, costP: m.cost_p, costM: m.cost_m, ok, ...(ok ? {} : { reason: 'BAD_SITE' as const }) });
      }
    }
    if (!reason && rule.wireAheadM != null) {
      const ox = Math.cos(facing) * rule.wireAheadM;
      const oz = Math.sin(facing) * rule.wireAheadM;
      for (const [s, e] of wireSections({ x: a.x + ox, z: a.z + oz }, { x: b.x + ox, z: b.z + oz })) {
        const p = { x: (s.x + e.x) / 2, z: (s.z + e.z) / 2 };
        const ex = wireAt(world, p);
        if (ex && ex.owner !== owner) continue;
        const c = wireCost(world, dist(s, e));
        const ok = dry(world, p);
        // A standing own section is taken over as it is: nothing to pay.
        wires.push({ kind: 'wire', pos: p, facing, start: s, end: e, costP: ex ? 0 : c.p, costM: ex ? 0 : c.m, ok, ...(ok ? {} : { reason: 'BAD_SITE' as const }) });
      }
    }
    segments.push({ a, b, ok: !reason, ...(reason ? { reason } : {}) });
  }

  const building = (kind: TemplateWork, want: V2, seg: number): void => {
    const facing = facingOf(seg);
    const d = structureDef(world, kind);
    const fx = Math.cos(facing);
    const fz = Math.sin(facing);
    let at: V2 | null = null;
    if (segments[seg].ok) {
      for (const [r, l] of NUDGES) {
        const q = { x: want.x + fx * r - fz * l, z: want.z + fz * r + fx * l };
        if (structureSiteOk(world, q) && !buildings.some((x) => x.ok && dist(x.pos, q) < STRUCT.siteClearM * 2)) { at = q; break; }
      }
    }
    buildings.push({ kind, pos: at ?? want, facing, costP: d.cost_p, costM: d.cost_m, ok: !!at, ...(at ? {} : { reason: segments[seg].reason ?? ('BAD_SITE' as const) }) });
  };
  const back = (p: V2, seg: number, backM: number): V2 => { const f = facingOf(seg); return { x: p.x - Math.cos(f) * backM, z: p.z - Math.sin(f) * backM }; };
  for (const w of rule.every) {
    // At least one on a short line (at its middle); else every `everyM` from `phase`.
    const at: number[] = [];
    for (let s = w.phase * w.everyM; s <= lengthM + 1e-6; s += w.everyM) at.push(s);
    if (at.length === 0) at.push(lengthM / 2);
    for (const s of at) {
      const { p, seg } = pointAlong(pts, s);
      building(w.kind, back(p, seg, w.backM), seg);
    }
  }
  for (const w of rule.ends) {
    for (const end of [0, 1] as const) {
      const seg = end === 0 ? 0 : pts.length - 2;
      const e = end === 0 ? pts[0] : pts[pts.length - 1];
      const o = end === 0 ? pts[1] : pts[pts.length - 2];
      const l = dist(e, o) || 1;
      // `alongM` runs along the line: inward for positive values, beyond the end for negative ones.
      const p = { x: e.x + ((o.x - e.x) / l) * w.alongM, z: e.z + ((o.z - e.z) / l) * w.alongM };
      building(w.kind, back(p, seg, w.backM), seg);
    }
  }

  bays.sort((x, y) => dist(x.pos, mid) - dist(y.pos, mid) || x.pos.x - y.pos.x || x.pos.z - y.pos.z);
  const sites = [...buildings, ...bays, ...mines, ...wires];
  const okList = sites.filter((s) => s.ok);
  const trenchM = bays.reduce((s, x) => s + dist(x.start!, x.end!), 0);
  const later = rule.trench > 1 ? levelsEstimate(world, trenchM, rule.trench) : { p: 0, m: 0 };
  return {
    sites, segments, lengthM, side,
    costP: okList.reduce((s, x) => s + x.costP, 0), costM: okList.reduce((s, x) => s + x.costM, 0),
    laterP: later.p, laterM: later.m, okSites: okList.length, badSites: sites.length - okList.length,
  };
}

// ---------------------------------------------------------------- the order

export type LineOrderFail = 'BAD_VALUE' | 'OUT_OF_BOUNDS' | 'LINE_SHORT' | 'LINE_LONG' | 'BAD_SITE' | 'DRAW_OFF' | 'INSUFFICIENT_P' | 'INSUFFICIENT_M';

export interface LineSpec {
  readonly points: readonly V2[];
  readonly template: DefenceTemplate;
  readonly flip?: boolean;
  /** Drawn by the player (an AI planner passes false). */
  readonly manual: boolean;
  /** Engineers put on it at once (unit ids). */
  readonly engineers?: readonly number[];
  readonly ownerAt?: (p: V2) => number;
}

const finite = (p: V2 | undefined): boolean => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);

/** Validation of a line order before the ground is asked (shape, map, length, rules). */
export function checkLine(world: World, points: readonly V2[], template: DefenceTemplate): LineOrderFail | null {
  if (!Array.isArray(points) || points.length < 2 || points.length > DRAWN.maxPoints || !points.every(finite)) return 'BAD_VALUE';
  if (!DEFENCE_TEMPLATES.includes(template)) return 'BAD_VALUE';
  if (!DRAWN_AB.lines || !templateAvailable(world, template)) return 'DRAW_OFF';
  if (points.some((p) => !world.terrain.inBounds(p.x, p.z))) return 'OUT_OF_BOUNDS';
  const len = polyLength(points);
  if (len < DRAWN.minLineM) return 'LINE_SHORT';
  if (len > DRAWN.maxLineM) return 'LINE_LONG';
  return null;
}

interface PlanSite {
  readonly site: LineSite;
  fortId: number | null;
  /** Started (paid out of the escrow, or an own work taken over). */
  started: boolean;
  /** Its work was destroyed after it was started: not built again on this order. */
  lost: boolean;
  failedAt: number;
}

/** Sim-side plans by line id (the line itself, on the faction, is the plain data). */
const plans = new WeakMap<Faction, Map<number, PlanSite[]>>();

function planOf(world: World, f: Faction, line: DrawnLine, ownerAt?: (p: V2) => number): PlanSite[] {
  let m = plans.get(f);
  if (!m) plans.set(f, (m = new Map()));
  let p = m.get(line.id);
  if (!p) {
    const lay = layoutDefenceLine(world, f.id, line.points, line.template, { flip: lineSide(world, f.id, line.points) !== line.side, ownerAt });
    p = lay.sites.filter((s) => s.ok).map((site) => ({ site, fortId: null, started: false, lost: false, failedAt: -1e9 }));
    m.set(line.id, p);
  }
  return p;
}

/**
 * Order a defence line: validate, lay it out, charge its price and register it. The one way to make one (player
 * command and AI alike). Fails with the reason; a line of which only part can be built is accepted for that part.
 */
export function openDefenceLine(world: World, f: Faction, spec: LineSpec): { ok: true; line: DrawnLine; layout: LineLayout } | { ok: false; reason: LineOrderFail } {
  const bad = checkLine(world, spec.points, spec.template);
  if (bad) return { ok: false, reason: bad };
  const points = spec.points.map((p) => ({ x: p.x, z: p.z }));
  const layout = layoutDefenceLine(world, f.id, points, spec.template, { flip: spec.flip, ownerAt: spec.ownerAt });
  if (layout.okSites === 0) return { ok: false, reason: 'BAD_SITE' };
  if (f.p + 1e-9 < layout.costP) return { ok: false, reason: 'INSUFFICIENT_P' };
  if (f.m + 1e-9 < layout.costM) return { ok: false, reason: 'INSUFFICIENT_M' };
  const paid = trySpend(f, layout.costP, layout.costM);
  if (!paid.ok) return { ok: false, reason: paid.reason };
  const d = drawnOf(f);
  const line: DrawnLine = {
    id: d.seq++, points, template: spec.template, side: layout.side, manual: spec.manual, createdAt: world.time,
    state: 'planned', reason: '', sites: layout.okSites, built: 0,
    costP: layout.costP, costM: layout.costM, escrowP: layout.costP, escrowM: layout.costM, engineers: [],
    // (a belt of wire alone is an obstacle in front of a line, not a line to stand on: its sector would stand ON the wire)
    man: spec.template !== 'wire',
  };
  d.lines = [...d.lines, line];
  let m = plans.get(f);
  if (!m) plans.set(f, (m = new Map()));
  m.set(line.id, layout.sites.filter((s) => s.ok).map((site) => ({ site, fortId: null, started: false, lost: false, failedAt: -1e9 })));
  if (spec.engineers?.length) assignLineEngineers(world, f, line.id, spec.engineers);
  world.note(f.id, 'log.linePlanned', { n: line.id, sites: line.sites }, 'info');
  return { ok: true, line, layout };
}

/** The player's engineers among `ids` go to the line (their manual orders end: the works order is their order now). Returns how many. */
export function assignLineEngineers(world: World, f: Faction, lineId: number, ids: readonly number[]): number {
  const line = f.drawn?.lines.find((l) => l.id === lineId);
  if (!line) return -1;
  const out: number[] = [];
  for (const id of new Set(ids)) {
    const u = world.unitAlive(id);
    if (!u || u.owner !== f.id || u.def.id !== 'engineer' || u.fixed) continue;
    // (the player's order: whatever mission or works job held it is told at once, unitIntent.ts)
    playerTakes(u);
    u.manual = null;
    u.queue = [];
    if (u.behavior !== 'advance' && u.behavior !== 'rally') u.behavior = 'advance';
    // The works order owns it now: a task that had it is told (axiom 1), the HQ's pools leave it (onDrawnLine).
    if (u.opRole === 'occupy') {
      leaveTask(f, u, 'recalled');
      releaseSquad(u);
    }
    holdForLine(u, true);
    out.push(u.id);
  }
  if (out.length > 0) line.engineers = [...new Set([...line.engineers, ...out])];
  return out.length;
}

/** The line's engineers are free again (the order is done or cancelled). */
function releaseHands(world: World, line: DrawnLine): void {
  for (const id of line.engineers) {
    const u = world.unitAlive(id);
    if (u) holdForLine(u, false);
  }
  line.engineers = [];
}

/** Cancel a line: refund what was not begun (see the file comment), drop its plan and its registration. Returns the refund or null. */
export function cancelDefenceLine(world: World, f: Faction, lineId: number): { p: number; m: number } | null {
  const d = f.drawn;
  const line = d?.lines.find((l) => l.id === lineId);
  if (!d || !line) return null;
  let p = line.escrowP;
  let m = line.escrowM;
  const working = new Set<number>();
  for (const u of world.unitsOf(f.id)) { const j = jobOf(world, u); if (j !== null) working.add(j); }
  for (const s of plans.get(f)?.get(line.id) ?? []) {
    if (!s.started || s.fortId === null || s.lost) continue;
    const fort = world.forts.find((x) => x.id === s.fortId);
    if (!fort || fort.hp <= 0 || fort.progress > 0 || working.has(fort.id) || (s.site.costP === 0 && s.site.costM === 0)) continue;
    fort.hp = 0; // sim.ts removes forts at hp 0
    p += s.site.costP;
    m += s.site.costM;
  }
  refund(f, p, m, world.data.rules);
  releaseHands(world, line);
  line.escrowP = line.escrowM = 0;
  d.lines = d.lines.filter((l) => l !== line);
  plans.get(f)?.delete(line.id);
  world.note(f.id, 'log.lineCancelled', { n: line.id, p: Math.round(p), m: Math.round(m) }, 'info');
  return { p, m };
}

// ---------------------------------------------------------------- the planner (per HQ think)

/** Take a site's price out of the line's escrow. */
function spend(line: DrawnLine, s: LineSite): void {
  line.escrowP = Math.max(0, line.escrowP - s.costP);
  line.escrowM = Math.max(0, line.escrowM - s.costM);
}

function startSite(world: World, f: Faction, line: DrawnLine, s: PlanSite): Fort | null {
  const site = s.site;
  if (site.kind === 'trench' && site.start && site.end) {
    const ex = bayExists(world, site.start, site.end);
    if (ex && ex.owner !== f.id) return null;
    const fort = ex ?? addBay(world, f.id, site.start, site.end, site.facing);
    // A trench somebody else dug meanwhile: its price comes back.
    if (ex && site.costP > 0) refund(f, site.costP, 0, world.data.rules);
    spend(line, site);
    if ((site.level ?? 1) > 1) fort.goal = Math.max(fort.goal ?? 0, (site.level ?? 1) - 1);
    return fort;
  }
  if (site.kind === 'minefield') {
    const fort = startMinefield(world, f, site.pos, site.facing, true);
    if (fort) spend(line, site);
    return fort;
  }
  if (site.kind === 'wire') {
    if (!site.start || !site.end) return null;
    const ex = wireAt(world, site.pos);
    if (ex && ex.owner !== f.id) return null;
    const fort = ex ?? startWire(world, f, site.start, site.end, site.facing, true);
    if (fort) spend(line, site);
    return fort;
  }
  if (site.kind === 'trench') return null;
  const fort = startStructure(world, f, site.kind, site.pos, site.facing, 0, true);
  if (fort) spend(line, site);
  return fort;
}

/** Is the site's work finished (a trench: dug and at the template's level)? */
function siteDone(s: PlanSite, fort: Fort | undefined): boolean {
  if (s.lost) return true;
  if (!fort || fort.hp <= 0 || fort.progress < 1) return false;
  return s.site.kind !== 'trench' || levelOf(fort) >= (s.site.level ?? 1);
}

/** Builders of a line's site: the engineers put on the line first, then the nearest free ones. */
function pool(world: World, f: Faction, line: DrawnLine, site: Fort): Unit[] {
  const own = new Set(line.engineers);
  const out: { u: Unit; rank: number; d: number }[] = [];
  for (const u of world.unitsOf(f.id)) {
    if (u.def.id !== 'engineer' || u.hp <= 0) continue;
    const d = dist(u.pos, site.pos);
    if (own.has(u.id)) {
      if (!u.routing && !u.manual && !u.mounted) out.push({ u, rank: 0, d });
    } else if (freeHand(f, u, world) && d <= DRAWN.poolM) out.push({ u, rank: 1, d });
  }
  return out.sort((x, y) => x.rank - y.rank || x.d - y.d || x.u.id - y.u.id).map((x) => x.u);
}

/** Per HQ think (fortplans.planStructures): start sites out of the escrow, keep engineers on the open ones, report the state. */
export function planDrawnLines(world: World, f: Faction): void {
  if (!DRAWN_AB.lines || !f.drawn || !f.alive) return;
  for (const line of f.drawn.lines) {
    const plan = planOf(world, f, line);
    line.engineers = line.engineers.filter((id) => world.unitAlive(id)?.owner === f.id);
    const open: Fort[] = [];
    let built = 0;
    let waiting = 0;
    for (const s of plan) {
      const fort = s.fortId !== null ? world.forts.find((x) => x.id === s.fortId) : undefined;
      if (s.started && (!fort || fort.hp <= 0)) s.lost = true;
      if (siteDone(s, fort)) built++;
      else if (s.started && fort && fort.progress < 1) open.push(fort);
      else if (!s.started) waiting++;
    }
    let started = 0;
    let reason: DrawnLine['reason'] = '';
    for (const s of plan) {
      if (started >= DRAWN.startsPerThink || open.length >= DRAWN.maxOpen) break;
      if (s.started || world.time - s.failedAt < DRAWN.retryS) continue;
      if (enemyNear(world, f.id, s.site.pos, STRUCT.noBuildEnemyM)) {
        s.failedAt = world.time;
        reason = 'enemy';
        continue;
      }
      const fort = startSite(world, f, line, s);
      if (!fort) {
        s.failedAt = world.time;
        reason ||= 'site';
        continue;
      }
      s.started = true;
      s.fortId = fort.id;
      waiting--;
      if (fort.progress < 1) {
        open.push(fort);
        started++;
      } else if (siteDone(s, fort)) built++;
    }
    let hands = 0;
    for (const site of open) {
      assignBuilders(world, [site], () => pool(world, f, line, site), site.kind === 'minefield' || site.kind === 'wire' ? 'obstacle' : 'front');
      // The line's own engineers stay on its open sites even when the site already has its two builders.
      if (isLabourSite(world, site)) hands++; // the rear's labour builds it (fortplans.labourStep)
      for (const u of world.unitsOf(f.id)) if (jobOf(world, u) === site.id) hands++;
    }
    for (const id of line.engineers) {
      const u = world.unitAlive(id);
      if (!u || u.manual || u.routing || open.length === 0 || jobOf(world, u) !== null) continue;
      const site = open.reduce((b, x) => (dist(x.pos, u.pos) < dist(b.pos, u.pos) ? x : b));
      assignJob(world, u, site, 'front', true);
      hands++;
    }
    line.sites = plan.length;
    line.built = built;
    if (built >= plan.length) {
      if (line.state !== 'done') world.note(f.id, 'log.lineDone', { n: line.id }, 'info');
      releaseHands(world, line);
      line.state = 'done';
      line.reason = '';
    } else if (open.length > 0 && hands > 0) {
      line.state = 'building';
      line.reason = '';
    } else if (open.length > 0) {
      line.state = 'blocked';
      line.reason = 'noEngineer';
    } else if (waiting > 0 && reason) {
      line.state = 'blocked';
      line.reason = reason;
    } else {
      // Dug and waiting for its trench levels (beltPlan.ts raises them), or between two starts.
      line.state = waiting > 0 ? 'planned' : 'building';
      line.reason = '';
    }
  }
}

/** Sites of drawn lines still to be built (fortplans.requestEngineers: engineers are queued for them). */
export function drawnSitesWaiting(f: Faction): number {
  let n = 0;
  for (const line of f.drawn?.lines ?? []) if (line.state !== 'done') n += Math.max(0, line.sites - line.built);
  return n;
}

/** 6.0 stage C (engineerJobs.ts): the works of `f`'s drawn lines that are started and not finished (fort ids). */
export function drawnOpenSites(world: World, f: Faction): Set<number> {
  const out = new Set<number>();
  for (const plan of plans.get(f)?.values() ?? []) {
    for (const s of plan) {
      if (!s.started || s.lost || s.fortId === null) continue;
      const fort = world.fortById(s.fortId);
      if (fort && fort.hp > 0 && !siteDone(s, fort)) out.add(fort.id);
    }
  }
  return out;
}

/** 6.0 (groups/groupWorks.ts): the same open sites with the level of the line each belongs to. */
export function drawnSiteLevels(world: World, f: Faction): Map<number, DrawnLine['level']> {
  const out = new Map<number, DrawnLine['level']>();
  const open = drawnOpenSites(world, f);
  if (open.size > 0) for (const line of f.drawn?.lines ?? []) for (const s of plans.get(f)?.get(line.id) ?? []) if (s.fortId !== null && open.has(s.fortId)) out.set(s.fortId, line.level);
  return out;
}
