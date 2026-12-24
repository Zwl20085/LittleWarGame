import { COMMAND6_AB, type GroupTaskKind } from './groups/contracts';
import { freeForWorks, takeNamed } from './unitIntent';
import { threatAsksDemolition } from './defenceTable';
import { destroyBridge } from './bridgeDamage';
import { routeUsesSpan } from './bridgeCut';
import { bridgesBlockMovement, isDown, ledger } from './bridgeLedger';
import { onRepairDuty } from './bridgeRepair';
import type { BridgeSite } from './bridgeSites';
import { polyDist } from './drawnOrders';
import { distToRoute, feedRoute, SUPPLY_LINES } from './supplyLines';
import { trySpend } from './economy';
import { clearDuty, dutyOf, setDuty } from './engineerDuty';
import { DEMOLITION, ENGINEER_AB } from './engineerTable';
import { moveTo, stop } from './movement';
import { hostileMask } from './spatial';
import { unitValue } from './strength';
import { dropJob, enemyNear, jobOf } from './structures';
import { crossings } from './terrainai';
import { onTransportJob } from './transportjobs';
import type { Faction, Unit } from './types';
import { workMul } from './upgradestats';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 6.0 stage C bridge demolition (docs/V6_DESIGN.md 4.5): engineers lay charges on a bridge ("prepare"), the charges
 * are fired ("blow") and the span falls by the path a shelled span takes (bridgeDamage.destroyBridge: crossing cut,
 * units thrown off, routes planned again, trains halted). The fallen span leaves a wreck that the repair clears first
 * (bridgeRepair.creditRepair).
 *
 * One set of orders for the player's commands (commands/engineer.ts) and the HQ (`planDemolition`, per second):
 * `prepareDemolition`, `blowBridge`, `cancelDemolition`. The charges of a site are plain state here (worker side);
 * the renderer and the panel read their progress and owner from the bridge ledger (BridgeView.charge / chargeOwner).
 */

export type DemolitionFail = 'BAD_VALUE' | 'STALE_TARGET' | 'DISABLED' | 'BUSY' | 'NOT_HELD' | 'CONTESTED' | 'INSUFFICIENT_M' | 'NO_ENGINEER' | 'NO_ORDER' | 'NOT_OWNER';

interface Charge {
  readonly owner: number;
  /** Ordered by the player (the HQ's rule never stands it down). */
  readonly manual: boolean;
  progress: number;
  worker: number | null;
  /** Fire as soon as the charges are ready. */
  blowWhenReady: boolean;
  /** Since when only hostile foot stands at the span (s; -1 = not). */
  takenSince: number;
  /** Engineers the order named (taken first). */
  readonly hands: readonly number[];
}

interface State {
  readonly charges: Map<number, Charge>;
  /** HQ: site -> sim time before which it leaves the site alone. */
  readonly restUntil: Map<string, number>;
}

const states = new WeakMap<World, State>();

function stateOf(world: World): State {
  let s = states.get(world);
  if (!s) states.set(world, (s = { charges: new Map(), restUntil: new Map() }));
  return s;
}

/** The charges on site `i`, as plain data (tests, the job list). */
export function chargeOf(world: World, i: number): { owner: number; progress: number; ready: boolean; worker: number | null; manual: boolean; blowWhenReady: boolean } | null {
  const c = states.get(world)?.charges.get(i);
  return c ? { owner: c.owner, progress: c.progress, ready: c.progress >= 1, worker: c.worker, manual: c.manual, blowWhenReady: c.blowWhenReady } : null;
}

/** Every site with charges (the job list). */
export function chargedSites(world: World): number[] {
  return [...(states.get(world)?.charges.keys() ?? [])];
}

/** The two span ends of a site. */
export function spanEnds(s: BridgeSite): [V2, V2] {
  const c = Math.cos(s.angle);
  const sn = Math.sin(s.angle);
  return [{ x: s.x + (c * s.length) / 2, z: s.z + (sn * s.length) / 2 }, { x: s.x - (c * s.length) / 2, z: s.z - (sn * s.length) / 2 }];
}

/** The end of `s` on `f`'s bank: the end on its own ground (both: the one nearer its capital); null = neither. */
export function ownEnd(world: World, f: number, s: BridgeSite, ownerAt: (p: V2) => number): { near: V2; far: V2 } | null {
  const [p, q] = spanEnds(s);
  const op = ownerAt(p) === f;
  const oq = ownerAt(q) === f;
  if (!op && !oq) return null;
  const hq = world.hqPos(f);
  const pNear = op && oq ? dist(p, hq) <= dist(q, hq) : op;
  return pNear ? { near: p, far: q } : { near: q, far: p };
}

const SC: Unit[] = [];

/** Has `f` a fighting unit of its own within `r` of p? */
function holds(world: World, f: number, p: V2, r: number): boolean {
  for (const u of world.spatial.queryOwners(p.x, p.z, r, 1 << f, SC)) if (u.hp > 0 && !u.routing) return true;
  return false;
}

function publish(world: World, i: number, c: Charge | null): void {
  const l = ledger(world);
  const v = c ? (c.progress >= 1 ? DEMOLITION.scale : Math.max(1, Math.min(DEMOLITION.scale - 1, Math.floor(c.progress * DEMOLITION.scale)))) : 0;
  const o = c ? c.owner : -1;
  if (l.charge[i] === v && l.chargeOwner[i] === o) return;
  l.charge[i] = v;
  l.chargeOwner[i] = o;
  l.version++;
}

/** May `f` order charges on site `i` now? Null = yes. */
export function checkDemolition(world: World, f: Faction, i: number, ownerAt: (p: V2) => number): DemolitionFail | null {
  if (!Number.isInteger(i)) return 'BAD_VALUE';
  if (!ENGINEER_AB.demolition || !bridgesBlockMovement(world)) return 'DISABLED';
  const l = ledger(world);
  const s = l.sites[i];
  if (!s || isDown(l.state[i])) return 'STALE_TARGET';
  const cur = states.get(world)?.charges.get(i);
  if (cur) return cur.owner === f.id ? 'BUSY' : 'CONTESTED';
  // A bridge is one's own to blow with troops at it, or with one bank on own ground.
  if (!ownEnd(world, f.id, s, ownerAt) && !holds(world, f.id, s, DEMOLITION.holdM)) return 'NOT_HELD';
  return null;
}

/**
 * Order charges on site `i`: validated, paid (DEMOLITION.costM x army scale), registered; the nearest free engineer
 * (first those in `engineers`) lays them. The one way to make the order (player and HQ).
 */
export function prepareDemolition(
  world: World, f: Faction, i: number, opts: { readonly manual: boolean; readonly ownerAt: (p: V2) => number; readonly engineers?: readonly number[]; readonly blowWhenReady?: boolean },
): { ok: true } | { ok: false; reason: DemolitionFail } {
  const bad = checkDemolition(world, f, i, opts.ownerAt);
  if (bad) return { ok: false, reason: bad };
  const cost = DEMOLITION.costM * (world.data.rules.proposed_defaults.army_scale ?? 1);
  if (f.m + 1e-9 < cost || !trySpend(f, 0, cost).ok) return { ok: false, reason: 'INSUFFICIENT_M' };
  const hands = (opts.engineers ?? []).filter((id) => { const u = world.unitAlive(id); return !!u && u.owner === f.id && u.def.id === 'engineer'; });
  const c: Charge = { owner: f.id, manual: opts.manual, progress: 0, worker: null, blowWhenReady: !!opts.blowWhenReady, takenSince: -1, hands };
  stateOf(world).charges.set(i, c);
  publish(world, i, c);
  const s = ledger(world).sites[i];
  world.note(f.id, 'log.demolitionOrdered', { x: Math.round(s.x), z: Math.round(s.z) }, 'info');
  return { ok: true };
}

/** Fire the charges of site `i`: at once when ready, else as soon as they are. */
export function blowBridge(world: World, f: Faction, i: number): { ok: true; blown: boolean } | { ok: false; reason: DemolitionFail } {
  if (!Number.isInteger(i)) return { ok: false, reason: 'BAD_VALUE' };
  const c = states.get(world)?.charges.get(i);
  if (!c) return { ok: false, reason: 'NO_ORDER' };
  if (c.owner !== f.id) return { ok: false, reason: 'NOT_OWNER' };
  if (c.progress < 1) {
    c.blowWhenReady = true;
    return { ok: true, blown: false };
  }
  fire(world, i, c);
  return { ok: true, blown: true };
}

/** Take the charges of site `i` off again (the price is not returned: the explosives are spent). */
export function cancelDemolition(world: World, f: Faction, i: number): { ok: true } | { ok: false; reason: DemolitionFail } {
  if (!Number.isInteger(i)) return { ok: false, reason: 'BAD_VALUE' };
  const st = states.get(world);
  const c = st?.charges.get(i);
  if (!st || !c) return { ok: false, reason: 'NO_ORDER' };
  if (c.owner !== f.id) return { ok: false, reason: 'NOT_OWNER' };
  drop(world, st, i, c);
  return { ok: true };
}

function drop(world: World, st: State, i: number, c: Charge): void {
  const u = world.unitAlive(c.worker);
  if (u) clearDuty(u);
  st.charges.delete(i);
  publish(world, i, null);
}

function fire(world: World, i: number, c: Charge): void {
  const st = stateOf(world);
  const s = ledger(world).sites[i];
  // The charges go off along the span (one at each pier line; the renderer shows them and the spans breaking there).
  const n = chargePoints(s);
  for (const p of n) world.emit({ t: 'explosion', pos: { x: p.x, y: s.deckY - 1, z: p.z }, radius: 3, kind: 'he' });
  drop(world, st, i, c);
  destroyBridge(world, i, c.owner, true);
  for (const f of world.factions) if (f.alive) st.restUntil.set(`${f.id}:${i}`, world.time + DEMOLITION.ai.cooldownS);
  world.note(c.owner, 'log.bridgeBlown', { x: Math.round(s.x), z: Math.round(s.z) }, 'warn');
}

/** Where the charges of a span sit (m): one per ~13 m of span, at least two, inside the banks. Pure (renderer too). */
export function chargePoints(s: Pick<BridgeSite, 'x' | 'z' | 'angle' | 'length'>): V2[] {
  const n = Math.max(2, Math.round(s.length / 13));
  const c = Math.cos(s.angle);
  const sn = Math.sin(s.angle);
  const out: V2[] = [];
  for (let k = 1; k <= n; k++) {
    const a = -s.length / 2 + (s.length * k) / (n + 1);
    out.push({ x: s.x + c * a, z: s.z + sn * a });
  }
  return out;
}

// ---------------------------------------------------------------- the engineer

const fit = (u: Unit | null, owner: number, at: V2): u is Unit =>
  !!u && u.owner === owner && u.hp > 0 && u.def.id === 'engineer' && !u.manual && !u.routing && !u.rail && !u.mounted && !u.fixed && dist(u.pos, at) <= DEMOLITION.workerM;

/** The site's engineer: kept while fit; else one the order named, else the nearest free one (a works job gives way). */
function assignWorker(world: World, i: number, c: Charge, at: V2): void {
  const cur = world.unitAlive(c.worker);
  if (fit(cur, c.owner, at) && dutyOf(cur, world.time)?.target === i) {
    setDuty(cur, 'demolition', i, world.time);
    return;
  }
  c.worker = null;
  let best: Unit | null = null;
  let bd = Infinity;
  for (const u of world.unitsOf(c.owner)) {
    if (!fit(u, c.owner, at) || onTransportJob(world, u) || onRepairDuty(world, u)) continue;
    // One owner (unitIntent.ts): only a FREE engineer (no mission, no role, no spearhead), unless the order named it.
    if (!c.hands.includes(u.id) && !freeForWorks(u)) continue;
    // Named engineers first, then free ones, then those on a works job.
    const d = dist(u.pos, at) + (c.hands.includes(u.id) ? 0 : 1e6) + (jobOf(world, u) !== null ? 1e5 : 0);
    if (d < bd) { bd = d; best = u; }
  }
  if (!best) return;
  takeNamed(best);
  dropJob(best);
  c.worker = best.id;
  setDuty(best, 'demolition', i, world.time);
}

/** Unit hook (behavior.thinkUnit, next to the repair duty): the site's engineer walks to the span and lays the charges. */
export function demolitionDuty(world: World, u: Unit, ownerAt: ((p: V2) => number) | null = null): boolean {
  if (u.def.id !== 'engineer') return false;
  const d = dutyOf(u, world.time);
  if (!d || d.kind !== 'demolition') return false;
  const c = states.get(world)?.charges.get(d.target);
  if (!c || c.worker !== u.id || c.progress >= 1 || u.manual || u.routing) {
    clearDuty(u);
    return false;
  }
  const s = ledger(world).sites[d.target];
  const [p, q] = spanEnds(s);
  const own = ownerAt ? ownEnd(world, u.owner, s, ownerAt)?.near : undefined;
  const stand = own ?? (dist(u.pos, p) <= dist(u.pos, q) ? p : q);
  if (dist(u.pos, stand) > DEMOLITION.workM) moveTo(world, u, stand);
  else {
    stop(u);
    if (u.moraleState === 'normal') c.progress = Math.min(1, c.progress + (DEMOLITION.thinkS * workMul(u)) / DEMOLITION.prepSeconds);
  }
  u.status = 'status.layingCharges';
  return true;
}

// ---------------------------------------------------------------- per second

const fightingFoot = (u: Unit): boolean => u.hp > 0 && !u.fixed && !u.routing && !u.mounted && u.def.kind === 'infantry';

/**
 * Once per game second (sim.ts): engineers kept on the charges, ready charges fired when so ordered, charges lost to
 * the enemy (hostile foot alone at the span for `disarmS`) or with the bridge, and the HQs' rule.
 */
export function demolitionSecond(world: World, ownerAt: (p: V2) => number): void {
  if (!ENGINEER_AB.demolition || !bridgesBlockMovement(world)) return;
  const st = stateOf(world);
  const l = ledger(world);
  for (const [i, c] of [...st.charges]) {
    const s = l.sites[i];
    if (isDown(l.state[i]) || !world.factions[c.owner]?.alive) {
      drop(world, st, i, c);
      continue;
    }
    let hostile = false;
    for (const u of world.spatial.queryOwners(s.x, s.z, s.length / 2 + 6, hostileMask(world, c.owner), SC)) if (fightingFoot(u) && world.isHostile(c.owner, u.owner)) { hostile = true; break; }
    c.takenSince = hostile && !holds(world, c.owner, s, DEMOLITION.guardM) ? (c.takenSince < 0 ? world.time : c.takenSince) : -1;
    if (c.takenSince >= 0 && world.time - c.takenSince >= DEMOLITION.disarmS) {
      world.note(c.owner, 'log.chargesLost', { x: Math.round(s.x), z: Math.round(s.z) }, 'warn');
      drop(world, st, i, c);
      continue;
    }
    if (c.progress >= 1) {
      const u = world.unitAlive(c.worker);
      if (u) clearDuty(u);
      c.worker = null;
      if (c.blowWhenReady) { fire(world, i, c); continue; }
    } else assignWorker(world, i, c, s);
    publish(world, i, c);
  }
  if (ENGINEER_AB.demolitionAi && Math.round(world.time) % DEMOLITION.ai.thinkS === 0) {
    for (const f of world.factions) if (f.alive && !(f.isPlayer && !f.autoEngineering)) planDemolition(world, f, ownerAt);
  }
}

// ---------------------------------------------------------------- the HQ's rule

export interface BridgeThreat {
  /** Known hostile units within `threatM` of the far end or on the span: how many, and their value. */
  readonly enemyN: number;
  readonly enemy: number;
  /** Own value within `threatM` of the near end. */
  readonly own: number;
  readonly ratio: number;
  /** A known armed enemy within `blowM` of the span. */
  readonly atSpan: boolean;
}

/** The balance at a bridge as `f` knows it. */
export function bridgeThreat(world: World, f: number, s: BridgeSite, near: V2, far: V2): BridgeThreat {
  const A = DEMOLITION.ai;
  let enemy = 0;
  let enemyN = 0;
  const seen = new Set<number>();
  for (const at of [far, s]) {
    for (const u of world.spatial.queryOwners(at.x, at.z, A.threatM, hostileMask(world, f), SC)) {
      if (u.hp <= 0 || u.fixed || u.primary === null || seen.has(u.id) || !world.isHostile(f, u.owner) || !world.knows(f, u)) continue;
      // Only what is beyond the near end counts (the far bank and the span).
      if (dist(u.pos, far) > dist(u.pos, near) + s.length / 2) continue;
      seen.add(u.id);
      enemy += unitValue(u);
      enemyN++;
    }
  }
  let own = 0;
  for (const u of world.spatial.queryOwners(near.x, near.z, A.threatM, 1 << f, SC)) if (u.hp > 0 && !u.routing && u.primary !== null && !isSupplyTruck(u.def)) own += unitValue(u);
  return { enemy, enemyN, own, ratio: enemy / Math.max(1, own), atSpan: enemyNear(world, f, s, s.length / 2 + A.blowM) };
}

/** 6.0 battle groups: does the plan's operation go over this span (its axis, a second arm's too), or a group on its way to take or strike something? */
function planOver(f: Faction, s: BridgeSite, near: V2, far: V2): boolean {
  const A = DEMOLITION.ai;
  const o = f.forcePlan?.op?.option;
  // (an axis is a handful of points: over the span, or past it at the distance of a front's attack and on to the far side)
  for (const way of o ? [o.axis, o.axis2 ?? []] : []) {
    if (way.length < 2 || polyDist(s, way) > A.attackM) continue;
    const goal = way[way.length - 1];
    if (dist(goal, far) < dist(goal, near)) return true;
  }
  for (const g of f.groups?.list ?? []) {
    const x = g.exec;
    if (!g.task || !FORWARD.has(g.task.kind) || !x || x.legs.length === 0) continue;
    if (polyDist(s, [g.centre, ...x.legs.slice(x.leg)]) <= s.length / 2 + A.routeM) return true;
  }
  return false;
}
const FORWARD: ReadonlySet<GroupTaskKind> = new Set<GroupTaskKind>(['attack', 'exploit', 'take', 'raid', 'breakout']);

/** Does an own attack run over (or at) this bridge: an attacking front aimed beyond it, or a live axis task near it? */
export function attackOver(f: Faction, s: BridgeSite, near: V2, far: V2): boolean {
  const A = DEMOLITION.ai;
  if (COMMAND6_AB.on) { if (planOver(f, s, near, far)) return true; }
  else for (const fr of f.fronts) {
    if (fr.posture !== 'assault' && fr.posture !== 'cautious') continue;
    if (dist(fr.front, s) > A.attackM) continue;
    if (dist(fr.targetPos, far) < dist(fr.targetPos, near)) return true;
  }
  // A live axis: the way its plan was contracted for goes over this span (sectorAxis.routeContract keeps it on the
  // task; the deck its vehicles wait for counts too); an axis with no contracted route (the player's arrow): its drawn line near it.
  for (const t of f.command.tasks.list) {
    if (t.kind !== 'axis' || t.state === 'done' || t.state === 'failed' || !t.axis || t.axis.length < 2) continue;
    if (t.route && t.route.length >= 2) { if (polyDist(s, t.route) <= s.length / 2 + A.routeM) return true; }
    else if (polyDist(s, t.axis) <= A.attackM) return true;
  }
  return false;
}

/** Table of the supply-route test (kept beside its only reader). */
export const SUPPLY_ROUTE = {
  /** Own places beyond the bridge within this of it are fed over it (m). */
  farHoldM: 1200,
  /** Another standing crossing within this of the bridge can take its traffic (m). */
  altRouteM: 900,
} as const;

/**
 * Is this bridge `f`'s only supply route: its trucks are routed over it, or it holds places beyond it, and no other
 * standing crossing (bridge, ford, pontoon) is within `altRouteM`?
 */
export function onlySupplyRoute(world: World, f: Faction, s: BridgeSite, near: V2, far: V2): boolean {
  let used = false;
  for (const u of world.unitsOf(f.id)) {
    if (isSupplyTruck(u.def) && u.hp > 0 && u.dest && u.path.length > u.pathIdx && routeUsesSpan(u, s)) { used = true; break; }
  }
  if (!used) {
    // The one supply-line interface (supplyLines.feedRoute): an own place, or the head of a live operation, whose
    // feed route from the capital passes this span. (Places within farHoldM beyond it on a map without roads, as before.)
    const roads = world.map.roads.length > 0;
    const beyond = (p: V2): boolean => dist(p, s) <= SUPPLY_ROUTE.farHoldM && dist(p, far) < dist(p, near);
    // (a place no road route reaches is judged by where it lies, as on a map without roads)
    const fedOver = (p: V2): boolean => { const r = feedRoute(world, f.id, p); return r.ok ? distToRoute(r, s) <= s.length / 2 + SUPPLY_LINES.onRouteM : beyond(p); };
    for (const o of world.objectives) {
      if (o.owner !== f.id) continue;
      if (roads ? fedOver(o.pos) : beyond(o.pos)) { used = true; break; }
    }
    if (!used && roads) for (const t of f.command.tasks.list) {
      if (t.kind === 'axis' && t.state !== 'done' && t.state !== 'failed' && t.pos && fedOver(t.pos)) { used = true; break; }
    }
  }
  if (!used) return false;
  for (const c of crossings(world)) {
    if (c.kind === 'pass') continue;
    const d = dist(c.pos, s);
    if (d > 8 && d <= SUPPLY_ROUTE.altRouteM) return false;
  }
  return true;
}

export type DemolitionVerdict = 'none' | 'prepare' | 'blow' | 'relax';

/**
 * The HQ's verdict on one bridge (pure: no state changed). `charged`: its own charges are on it (ready or not).
 *  - nothing while an own attack runs over it, or (unless the capital is threatened) it is the only supply route;
 *  - prepare at `prepareRatio` (enemy on the far bank against the own strength on the near one, at least `minEnemy`);
 *  - blow at `blowRatio`, or with the enemy at the span;
 *  - with charges on it and the ratio under `relaxRatio`: stand down.
 */
export function demolitionVerdict(world: World, f: Faction, i: number, ownerAt: (p: V2) => number, charged: boolean): DemolitionVerdict {
  const A = DEMOLITION.ai;
  const l = ledger(world);
  const s = l.sites[i];
  if (!s || isDown(l.state[i])) return 'none';
  const ends = ownEnd(world, f.id, s, ownerAt);
  if (!ends) return charged ? 'relax' : 'none';
  // Its bank to defend: troops of its own at the bridge.
  if (!charged && !holds(world, f.id, s, A.bankM)) return 'none';
  if (attackOver(f, s, ends.near, ends.far)) return charged ? 'relax' : 'none';
  const capital = enemyNear(world, f.id, world.hqPos(f.id), A.capitalM);
  if (!capital && onlySupplyRoute(world, f, s, ends.near, ends.far)) return charged ? 'relax' : 'none';
  const th = bridgeThreat(world, f.id, s, ends.near, ends.far);
  if (th.enemyN >= A.minEnemy && (th.ratio >= A.blowRatio || (th.atSpan && th.ratio >= A.prepareRatio))) return 'blow';
  if (th.enemyN >= A.minEnemy && th.ratio >= A.prepareRatio) return 'prepare';
  // 6.0: the defender's ladder asks for it when a serious threat stands in this bridge's lane (defenceTable.ts; the guards above hold).
  // (Never while troops of our own stand beyond it: it is their way back and their feed.)
  if (!charged && th.enemyN >= A.minEnemy && threatAsksDemolition(f, s) && !world.unitsOf(f.id).some((u) => u.hp > 0 && !u.fixed && Math.hypot(u.pos.x - ends.far.x, u.pos.z - ends.far.z) < Math.min(600, Math.hypot(u.pos.x - ends.near.x, u.pos.z - ends.near.z)))) return 'prepare';
  return charged && th.ratio < A.relaxRatio ? 'relax' : 'none';
}

/** Per `ai.thinkS` and faction: order, fire or stand down charges by `demolitionVerdict`. */
export function planDemolition(world: World, f: Faction, ownerAt: (p: V2) => number): void {
  const st = stateOf(world);
  const l = ledger(world);
  for (let i = 0; i < l.sites.length; i++) {
    if (isDown(l.state[i])) continue;
    const c = st.charges.get(i);
    if (c && c.owner !== f.id) continue;
    if (!c && world.time < (st.restUntil.get(`${f.id}:${i}`) ?? -Infinity)) continue;
    const v = demolitionVerdict(world, f, i, ownerAt, !!c);
    if (!c) {
      if (v === 'prepare' || v === 'blow') prepareDemolition(world, f, i, { manual: false, ownerAt, blowWhenReady: v === 'blow' });
      continue;
    }
    if (v === 'blow') {
      if (c.progress >= 1) fire(world, i, c);
      else c.blowWhenReady = true;
    } else if (v === 'relax' && !c.manual) {
      drop(world, st, i, c);
      st.restUntil.set(`${f.id}:${i}`, world.time + DEMOLITION.ai.thinkS * 4);
    } else if (!c.manual) c.blowWhenReady = false;
  }
}
