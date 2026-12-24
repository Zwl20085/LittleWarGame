import { freeForWorks, takeNamed } from './unitIntent';
import { routeUsesSpan } from './bridgeCut';
import { ledger } from './bridgeLedger';
import { BRIDGE_REPAIR, onRepairDuty, repairFortOf, startRepair } from './bridgeRepair';
import type { BridgeSite } from './bridgeSites';
import { addSuppression, applyDamage, lastFortAttacker } from './damage';
import { attackAxes } from './drawnOrders';
import { refund, trySpend } from './economy';
import { clearDuty, dutyOf, setDuty } from './engineerDuty';
import { ENGINEER_AB, PONTOON_ORDER } from './engineerTable';
import { completeBridge, PONTOON } from './engineering';
import { moveTo, stop } from './movement';
import { hasDeck, liftDeck } from './pontoonDeck';
import { deckSiteAt, pointAtS, riverAt, riverLength, wadesFords } from './riverProfile';
import { dropJob, enemyNear, jobOf } from './structures';
import { Ground } from './terrain';
import { crossings } from './terrainai';
import { onTransportJob } from './transportjobs';
import type { Faction, Fort, Unit } from './types';
import { workMul } from './upgradestats';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage C pontoon bridges as an order (docs/V6_DESIGN.md 4.5, 5.1). The pontoon itself is the 5.0 one
 * (engineering.ts: a `pontoon` fort, floated bay by bay, its deck laid on the terrain when finished); new here:
 *  - `openPontoon`: the one order (the player's tool and the HQ's axis planner) for a pontoon at a narrow stretch;
 *  - engineers are sent to it on their own (`pontoonSecond`, `pontoonDuty`);
 *  - a pontoon whose hit points are gone sinks: the deck leaves the terrain and the crossing records, what stood on
 *    it is thrown to a bank, routes over it are planned again;
 *  - what stands on its deck moves at the pontoon row of the one crossing table (`pontoonSpeedMul`);
 *  - `planAxisPontoons`: an attack axis that meets the river where no crossing stands asks for one (or for the
 *    repair of the fallen bridge there).
 *
 * THE RIVER ADAPTER (`RIVER_API`): where a deck may lie comes from riverProfile.ts (`deckSiteAt`: bank points, local
 * width, fordable). Nothing else here knows how a river is described.
 */

export interface DeckSite { readonly a: V2; readonly b: V2; readonly mid: V2; readonly widthM: number; readonly fordable: boolean; readonly river: number; readonly s: number }

export const RIVER_API = {
  /** The deck site across the river at `p` (within `maxM` of its bank), or null. */
  siteAt(world: World, p: V2, maxM: number = PONTOON_ORDER.snapM): DeckSite | null {
    const d = deckSiteAt(world.map, p, PONTOON_ORDER.bankM, maxM);
    return d ? { a: d.a, b: d.b, mid: { x: (d.a.x + d.b.x) / 2, z: (d.a.z + d.b.z) / 2 }, widthM: d.widthM, fordable: d.fordable, river: d.river, s: d.s } : null;
  },
  /** The deck site `offsetM` along the same river from arc length `s`, or null (off the river's end). */
  siteAlong(world: World, river: number, s: number): DeckSite | null {
    const r = world.map.rivers[river];
    if (!r || s < 0 || s > riverLength(r)) return null;
    const p = pointAtS(r, s);
    return RIVER_API.siteAt(world, p, 1);
  },
};

export type PontoonFail = 'BAD_VALUE' | 'OUT_OF_BOUNDS' | 'DISABLED' | 'BAD_SITE' | 'TOO_LONG' | 'BUSY' | 'CONTESTED' | 'INSUFFICIENT_M';

/** Is this stretch one a pontoon may span? */
export const spannable = (site: DeckSite): boolean => site.widthM <= PONTOON_ORDER.maxWidthM && (!PONTOON_ORDER.needFordable || site.fordable);

const livePontoon = (f: Fort): boolean => f.kind === 'pontoon' && f.repairOf === undefined && f.hp > 0;

/** May `f` order a pontoon at `pos`? The site, or the reason it may not. Pure (the tool's preview calls it on the mirror). */
export function checkPontoon(world: World, f: Faction, pos: V2, ownerAt: ((p: V2) => number) | null): { ok: true; site: DeckSite; near: V2; far: V2 } | { ok: false; reason: PontoonFail; site?: DeckSite } {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return { ok: false, reason: 'BAD_VALUE' };
  if (!ENGINEER_AB.pontoon) return { ok: false, reason: 'DISABLED' };
  if (!world.terrain.inBounds(pos.x, pos.z)) return { ok: false, reason: 'OUT_OF_BOUNDS' };
  const site = RIVER_API.siteAt(world, pos);
  if (!site) return { ok: false, reason: 'BAD_SITE' };
  if (!spannable(site)) return { ok: false, reason: 'TOO_LONG', site };
  const t = world.terrain;
  const wet = (p: V2): boolean => { const g = t.groundAt(p.x, p.z); return g === Ground.Water; };
  // Both ends on ground, water (or shallows) between them.
  if (!t.inBounds(site.a.x, site.a.z) || !t.inBounds(site.b.x, site.b.z) || wet(site.a) || wet(site.b) || t.buildingH(site.a.x, site.a.z) > 0 || t.buildingH(site.b.x, site.b.z) > 0) return { ok: false, reason: 'BAD_SITE', site };
  const g = t.groundAt(site.mid.x, site.mid.z);
  if (g !== Ground.Water && g !== Ground.Ford) return { ok: false, reason: 'BAD_SITE', site };
  for (const c of crossings(world)) if (c.kind === 'bridge' && dist(c.pos, site.mid) < PONTOON_ORDER.spacingM) return { ok: false, reason: 'BUSY', site };
  for (const w of world.forts) if (w.kind === 'pontoon' && w.hp > 0 && dist(w.pos, site.mid) < PONTOON_ORDER.spacingM) return { ok: false, reason: 'BUSY', site };
  // The near bank: on own ground, else the one nearer the capital.
  const hq = world.hqPos(f.id);
  const oa = ownerAt ? ownerAt(site.a) : -1;
  const ob = ownerAt ? ownerAt(site.b) : -1;
  const aNear = oa === f.id && ob !== f.id ? true : ob === f.id && oa !== f.id ? false : dist(site.a, hq) <= dist(site.b, hq);
  const near = aNear ? site.a : site.b;
  const far = aNear ? site.b : site.a;
  const o = aNear ? oa : ob;
  if (o >= 0 && o !== f.id && world.isHostile(f.id, o)) return { ok: false, reason: 'CONTESTED', site };
  if (enemyNear(world, f.id, near, PONTOON_ORDER.enemyM)) return { ok: false, reason: 'CONTESTED', site };
  return { ok: true, site, near, far };
}

export const pontoonCostM = (world: World): number => PONTOON.costM * (world.data.rules.proposed_defaults.army_scale ?? 1);

interface Order { readonly manual: boolean; readonly hands: readonly number[]; workers: number[] }
const orders = new WeakMap<World, Map<number, Order>>();

/**
 * Order a pontoon across the river at `pos`: validated, paid, registered as a work site; engineers come on their own
 * (first those in `engineers`). The one way to order one (player command and HQ).
 */
export function openPontoon(
  world: World, f: Faction, pos: V2, opts: { readonly manual: boolean; readonly ownerAt: ((p: V2) => number) | null; readonly engineers?: readonly number[] },
): { ok: true; fort: Fort } | { ok: false; reason: PontoonFail } {
  const chk = checkPontoon(world, f, pos, opts.ownerAt);
  if (!chk.ok) return { ok: false, reason: chk.reason };
  const cost = pontoonCostM(world);
  if (f.m + 1e-9 < cost || !trySpend(f, 0, cost).ok) return { ok: false, reason: 'INSUFFICIENT_M' };
  const span = dist(chk.near, chk.far);
  const fort: Fort = {
    id: world.newId(), owner: f.id, kind: 'pontoon', pos: chk.site.mid, facing: headingTo(chk.near, chk.far),
    hp: PONTOON.hp, maxHp: PONTOON.hp, progress: 0, occupant: null, length: span, start: chk.near, end: chk.far,
  };
  world.forts.push(fort);
  let m = orders.get(world);
  if (!m) orders.set(world, (m = new Map()));
  m.set(fort.id, { manual: opts.manual, hands: (opts.engineers ?? []).slice(), workers: [] });
  world.note(f.id, 'log.bridgeStarted', {}, 'info');
  return { ok: true, fort };
}

/** Withdraw an ordered pontoon that is not finished (no refund once begun). */
export function cancelPontoon(world: World, f: Faction, fortId: number): boolean {
  const fort = world.fortById(fortId);
  if (!fort || fort.owner !== f.id || !livePontoon(fort) || fort.progress >= 1) return false;
  if (fort.progress === 0) refund(f, 0, pontoonCostM(world), world.data.rules);
  fort.hp = 0;
  return true;
}

// ---------------------------------------------------------------- the engineers

const fit = (u: Unit | null, fort: Fort): u is Unit =>
  !!u && u.owner === fort.owner && u.hp > 0 && u.def.id === 'engineer' && !u.manual && !u.routing && !u.rail && !u.mounted && !u.fixed && dist(u.pos, fort.pos) <= PONTOON_ORDER.workerM;

function assignWorkers(world: World, fort: Fort, o: Order): void {
  o.workers = o.workers.filter((id) => { const u = world.unitAlive(id); return fit(u, fort) && dutyOf(u, world.time)?.target === fort.id; });
  for (const id of o.workers) setDuty(world.unitAlive(id)!, 'pontoon', fort.id, world.time);
  while (o.workers.length < PONTOON_ORDER.workers) {
    let best: Unit | null = null;
    let bd = Infinity;
    for (const u of world.unitsOf(fort.owner)) {
      if (!fit(u, fort) || o.workers.includes(u.id) || onTransportJob(world, u) || onRepairDuty(world, u)) continue;
      // One owner (unitIntent.ts): only a FREE engineer (no mission, no role, no spearhead), unless the order named it.
      if (!o.hands.includes(u.id) && !freeForWorks(u)) continue;
      const d = dist(u.pos, fort.pos) + (o.hands.includes(u.id) ? 0 : 1e6) + (jobOf(world, u) !== null ? 1e5 : 0);
      if (d < bd) { bd = d; best = u; }
    }
    if (!best) break;
    takeNamed(best);
    dropJob(best);
    o.workers.push(best.id);
    setDuty(best, 'pontoon', fort.id, world.time);
  }
}

/** Unit hook (behavior.thinkUnit): an engineer sent to an ordered pontoon walks to its bank and floats it. */
export function pontoonDuty(world: World, u: Unit): boolean {
  if (u.def.id !== 'engineer') return false;
  const d = dutyOf(u, world.time);
  if (!d || d.kind !== 'pontoon') return false;
  const fort = world.fortById(d.target);
  if (!fort || !livePontoon(fort) || fort.progress >= 1 || !fort.start || u.manual || u.routing) {
    clearDuty(u);
    return false;
  }
  if (dist(u.pos, fort.start) > BRIDGE_REPAIR.workM) moveTo(world, u, fort.start);
  else {
    stop(u);
    if (u.moraleState === 'normal') {
      fort.progress = Math.min(1, fort.progress + (BRIDGE_REPAIR.thinkS * workMul(u)) / PONTOON.workSeconds);
      if (fort.progress >= 1) completeBridge(world, fort);
    }
  }
  u.status = 'status.bridging';
  return true;
}

/** Engineers on ordered pontoon `fortId` now (the job list). */
export const pontoonWorkers = (world: World, fortId: number): readonly number[] => orders.get(world)?.get(fortId)?.workers ?? [];
export const isOrderedPontoon = (world: World, fortId: number): boolean => orders.get(world)?.has(fortId) ?? false;

// ---------------------------------------------------------------- sinking

/** A pontoon's deck is gone: what stood on it goes to the nearer bank (hurt, as off a falling span); routes over it are planned again. */
function sink(world: World, fort: Fort): void {
  const deck = liftDeck(world, fort.id);
  if (!deck) return;
  const t = world.terrain;
  const half = deck.length / 2;
  const gr = world.data.rules.construction.defensive.garrison;
  const span = { x: deck.x, z: deck.z, angle: deck.angle, length: deck.length } as unknown as BridgeSite;
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.rail?.stage === 'aboard') continue;
    const near = Math.abs(u.pos.x - deck.x) <= half + 8 && Math.abs(u.pos.z - deck.z) <= half + 8;
    // In the river now: deep water, or (a vehicle) shallows it cannot ford.
    if (near && (t.groundAt(u.pos.x, u.pos.z) === Ground.Water || !world.navFor(u).passable(u.pos))) {
      const c = Math.cos(deck.angle);
      const sn = Math.sin(deck.angle);
      const along = (u.pos.x - deck.x) * c + (u.pos.z - deck.z) * sn;
      const k = (along >= 0 ? 1 : -1) * (half + 4);
      const target = { x: deck.x + c * k, z: deck.z + sn * k };
      const nav = world.navFor(u);
      const q = nav.nearestPassable(target, 40) ?? nav.nearestPassable(u.pos, 80) ?? target;
      u.pos.x = q.x; u.pos.z = q.z;
      u.prev.x = q.x; u.prev.z = q.z;
      u.y = t.heightAt(q.x, q.z);
      u.terrainMulAt = -1;
      const dest = u.dest ? { ...u.dest } : null;
      stop(u);
      addSuppression(world, u, gr.collapse_suppression);
      applyDamage(world, u, u.def.maxHp * gr.collapse_damage_ratio, lastFortAttacker(fort), 'collapse'); // 6.0 stage D: credited to whoever sank it (was nobody)
      if (u.hp > 0 && dest) moveTo(world, u, dest, true);
    } else if (u.dest && u.path.length > u.pathIdx && routeUsesSpan(u, span)) moveTo(world, u, u.dest, true);
  }
  world.emit({ t: 'explosion', pos: { x: deck.x, y: deck.deckY, z: deck.z }, radius: 6, kind: 'he' });
  world.note(fort.owner, 'log.pontoonLost', { x: Math.round(deck.x), z: Math.round(deck.z) }, 'warn');
}

/**
 * Once per game second (sim.ts): destroyed pontoons sink and leave the fort list, engineers are kept on the ordered
 * ones, and the HQs' axis planner asks for crossings.
 */
export function pontoonSecond(world: World, ownerAt: (p: V2) => number): void {
  if (!ENGINEER_AB.pontoon) return;
  const m = orders.get(world);
  for (let k = world.forts.length - 1; k >= 0; k--) {
    const f = world.forts[k];
    if (f.kind !== 'pontoon' || f.repairOf !== undefined) continue;
    if (f.hp <= 0) {
      if (hasDeck(world, f.id)) sink(world, f);
      // An unfinished one, or one whose deck is lifted, goes; a finished pontoon from before this file (no deck record) stays as it was.
      if (f.progress < 1 || !hasDeck(world, f.id)) {
        world.forts.splice(k, 1);
        m?.delete(f.id);
      }
      continue;
    }
    const o = m?.get(f.id);
    if (o && f.progress < 1) assignWorkers(world, f, o);
  }
  if (ENGINEER_AB.pontoonAi && Math.round(world.time) % 5 === 0) {
    for (const f of world.factions) if (f.alive && !(f.isPlayer && !f.autoEngineering)) planAxisPontoons(world, f, ownerAt);
  }
}

// ---------------------------------------------------------------- the HQ: crossings for attack axes

const axisTried = new WeakMap<Faction, Map<number, number>>();

/** Where polyline `pts` first enters deep water (m along it), or null. */
export function axisRiverEntry(world: World, pts: readonly V2[]): V2 | null {
  const t = world.terrain;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const n = Math.max(1, Math.ceil(dist(a, b) / 6));
    for (let k = 0; k <= n; k++) {
      const p = { x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n };
      if (t.inBounds(p.x, p.z) && t.groundAt(p.x, p.z) === Ground.Water) return p;
    }
  }
  return null;
}

/** The best pontoon site for an axis that meets the river at `at`: spannable, narrowest, nearest the axis; a fordable stretch first. */
export function bestPontoonSite(world: World, f: Faction, at: V2, ownerAt: ((p: V2) => number) | null): V2 | null {
  const here = riverAt(world.map, at, PONTOON_ORDER.snapM);
  if (!here) return null;
  let best: V2 | null = null;
  let bs = Infinity;
  for (let off = 0; off <= PONTOON_ORDER.axisSearchM; off += PONTOON_ORDER.axisStepM) {
    for (const sign of off === 0 ? [1] : [1, -1]) {
      const site = RIVER_API.siteAlong(world, here.river, here.s + sign * off);
      if (!site || !spannable(site)) continue;
      const score = site.widthM + off * 0.5 + (site.fordable ? 0 : 40);
      if (score >= bs || !checkPontoon(world, f, site.mid, ownerAt).ok) continue;
      bs = score;
      best = site.mid;
    }
  }
  return best;
}

/**
 * Per 5 s and faction: every live attack axis that enters deep water with no standing crossing within `axisDetourM`
 * gets the fallen bridge there repaired (bridgeRepair.startRepair) or, with none, a pontoon at the best narrow site.
 */
export function planAxisPontoons(world: World, f: Faction, ownerAt: (p: V2) => number): void {
  let tried = axisTried.get(f);
  for (const a of attackAxes(f)) {
    if (a.state === 'done' || a.state === 'failed' || a.points.length < 2) continue;
    if (world.time < (tried?.get(a.id) ?? -Infinity)) continue;
    const at = axisRiverEntry(world, a.points);
    if (!at) continue;
    if (!tried) axisTried.set(f, (tried = new Map()));
    tried.set(a.id, world.time + PONTOON_ORDER.axisRetryS);
    let standing = Infinity;
    // Vehicles, towed guns and squads on their trucks need a deck; a force of men on foot alone may wade a ford
    // (docs/V6_DESIGN.md 5.1; the one rule: riverProfile.wadesFords).
    const wheels = a.force.some((id) => { const u = world.unitAlive(id); return !!u && !wadesFords(u); });
    for (const c of crossings(world)) if (c.kind === 'bridge' || (c.kind === 'ford' && !wheels)) standing = Math.min(standing, dist(c.pos, at));
    for (const w of world.forts) if (w.owner === f.id && livePontoon(w)) standing = Math.min(standing, dist(w.pos, at));
    if (standing <= PONTOON_ORDER.axisDetourM) continue;
    // A fallen bridge nearer than any pontoon would be: repair it (the wreck first).
    const l = ledger(world);
    let down = -1;
    let dd: number = PONTOON_ORDER.axisDetourM;
    for (let i = 0; i < l.sites.length; i++) {
      const s = l.sites[i];
      if (s.kind !== 'road' || l.cut[i] !== 1) continue;
      const d = dist(s, at);
      if (d < dd) { dd = d; down = i; }
    }
    if (down >= 0) {
      const s = l.sites[down];
      if (!repairFortOf(world, down)) {
        const c = Math.cos(s.angle);
        const sn = Math.sin(s.angle);
        const p = { x: s.x + (c * s.length) / 2, z: s.z + (sn * s.length) / 2 };
        const q = { x: s.x - (c * s.length) / 2, z: s.z - (sn * s.length) / 2 };
        const from = a.points[0];
        const [near, far] = dist(p, from) <= dist(q, from) ? [p, q] : [q, p];
        startRepair(world, f.id, { a: near, b: far, mid: { x: s.x, z: s.z }, repairOf: down });
      }
      continue;
    }
    const site = bestPontoonSite(world, f, at, ownerAt);
    if (site) openPontoon(world, f, site, { manual: false, ownerAt });
  }
}
