import { COMMAND6_AB } from './groups/contracts';
import { DEFENCE, threatsOf } from './defenceTable';
import { cancelAxisTask, extendAxis, openAxisTask } from './drawnAxis';
import { ENVELOP, type EnvelopPhase } from './envelopTable';
import { insideShare } from './groups/envelopPair';
import { BOLD } from './hqOps';
import { hostileMask } from './spatial';
import { shifted } from './sectorContact';
import { countSector } from './sectorTable';
import { AXES, axisFed, axisMobile, boldTotal, keepContract, routeContract, valueOfForce, type RouteContract } from './sectorAxis';
import { sectorsOf, type AxisOp, type Sector } from './sectors';
import { supplyGivesUp } from './supplyState';
import { tows } from './tow';
import { liftOffer } from './liftRide';
import { heldFor, openTask, setHold, setTask, taskOver, type Task } from './tasks';
import type { Faction, Unit } from './types';
import { transfer } from './unitIntent';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 THE GRAND ENVELOPMENT (table and the idea: envelopTable.ts; docs/V6_DESIGN.md 3.5).
 *
 *   plan      `planEnvelop`: only from ENVELOP.atTotal superiority. Of the pairs of entry sectors far apart on one
 *             run of the line, the pair with the most known enemy BETWEEN them for the least opposite the entries;
 *             the junction lies behind the middle of the stretch, deeper the wider the stretch (an enemy-held place
 *             there when there is one, never a capital's ring). Each arm is contracted LEG BY LEG (tail ->
 *             breakthrough -> junction: sectorAxis.routeContract, each leg within AXES.arriveMaxS), must be fed at
 *             its tail and be `superiority` x what is known opposite its entry.
 *   phases    forming (both arms assemble and wait for each other) -> breakthrough (through the entry to the point
 *             `breakM` beyond the line) -> run (fast, to the junction) -> junction (both heads near it) -> sealed
 *             (the heads have met: what is inside is counted) -> reduction -> stand-down.
 *   the ring  on sealing each arm leaves a standing party at the middle of its run facing the pocket, the second
 *             arm one more at the junction facing outward (against relief); the rest of both arms turn inward on
 *             the middle of what is trapped. The corridors' walls are the shoulders' (sectorAxis.shoulders), as
 *             for every arm. No time limit: over when the pocket is (nearly) empty, given up when it stops shrinking.
 *   one arm   lost or stuck before the junction: the other goes on as a single axis to the junction; both: recalled.
 *
 * It lives inside sectorAxis.thinkAxes (planOps opens it, stepOps steps it) and under the threat ladder, as the
 * pincer does. The arms are ordinary axis tasks of the HQ (`manual: false`): everything that reads those (the
 * player's view of an arrow, shoulders, bypasses, supply halts, the defender's recognition of two converging heads)
 * reads these too. The player's own arrows and manual units are never taken (sectors.attackForce).
 */
export interface EnvelopPlan {
  junction: V2;
  tails: [V2, V2];
  breaks: [V2, V2];
  arms: [Unit[], Unit[]];
  cons: [RouteContract, RouteContract];
  /** Known enemy value between the entries, and the share of all that is known opposite the line. */
  inside: number;
  /** Asked by the force plan: the worth of those inside who cannot be past the junction before the arms close; which part of each arm closes it ('armour' | 'all'). */
  caught?: number;
  closers?: [string, string];
  share: number;
  score: number;
}

/** What the lab and the HUD read of the last plan: how long it took (ms), how many pairs were looked at and contracted. */
export const ENVELOP_STAT = { plans: 0, planMs: 0, pairs: 0, contracted: 0, /** The last comparison of who is first (for the trace). */ note: '' };

// (6.0 command structure: no front holds a sector, the force plan's groups do)
const usable = (s: Sector): boolean => s.threat < 2 && s.lineId === null && (COMMAND6_AB.on || (s.state !== 'unmanned' && s.frontId !== null));

export function inPoly(p: V2, poly: readonly V2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** The enemy combat units `f` knows of inside the ring. */
export function trappedIn(world: World, f: Faction, ring: readonly V2[]): Unit[] {
  if (ring.length < 3) return [];
  const cx = ring.reduce((a, p) => a + p.x, 0) / ring.length;
  const cz = ring.reduce((a, p) => a + p.z, 0) / ring.length;
  const r = Math.max(...ring.map((p) => Math.hypot(p.x - cx, p.z - cz))) + 10;
  const out: Unit[] = [];
  for (const e of world.spatial.queryOwners(cx, cz, r, hostileMask(world, f.id))) if (e.hp > 0 && e.primary !== null && !e.fixed && world.knows(f.id, e) && inPoly(e.pos, ring)) out.push(e);
  return out;
}

/** `local`: asked by the force plan (groups/forcePlanInput.ts), which decides by each arm's own superiority at its entry: the side's ratio on the whole is no gate then. */
/** What the asker says of a pair: its rating, and (straight ways) the time from the first break-through until a man at a place is shut in: until all of the ring behind him stands. */
export interface PairRate { rate: number; /** What the arms face (worth), by the asker's own measure: what the real ways catch must be worth more. */ faced: number; shutS: (at: V2) => number }

/** Who makes an arm's time: its armour and its infantry. Guns and mortars follow with the second echelon. */
const leads = (u: Unit): boolean => !tows(u) && u.primary?.fireMode !== 'ballistic';

/**
 * `local` (the force plan asks): no `marchMaxS`, no `insideShare`. What they stood for is asked directly.
 * THE OBJECT: the body known between the entries is worth more than the entries face (else `noObject`).
 * WHO IS FIRST: the arms close (the slower arm's own armour and infantry over both legs, both arms going at one
 * time) BEFORE the body between them can be out past the junction: his way from where he is known to stand to the
 * junction at his own pace (straight: in his favour), counted from the moment he can know it, which is the first
 * break-through and not our march (else `bodyOutFirst`).
 */
export function planEnvelop(world: World, f: Faction, force0: readonly Unit[], local = false, rate?: (tails: readonly V2[], breaks: readonly V2[], junction: V2) => number | string | PairRate): EnvelopPlan | null {
  const force = local ? force0.filter(leads) : force0;
  if (!local && (!ENVELOP.on || !BOLD.on)) return null; // (the boldest form of all: with the boldness scale off the HQ plans as before it)
  if (!local && boldTotal(world, f) < ENVELOP.atTotal) { countSector('envelopRefused:ratio'); return null; }
  const t0 = Date.now();
  const list = sectorsOf(f) as readonly Sector[];
  const armN = Math.floor(force.length * ENVELOP.armShare);
  const armFloor = Math.max(ENVELOP.armMin, Math.ceil(force.length * ENVELOP.armMinShare));
  if ((local ? force.length === 0 : armN < armFloor) || list.length < ENVELOP.minBetween + 2) { countSector('envelopRefused:noForce'); return null; }
  const known = list.reduce((v, s) => v + s.enemy, 0);
  if (known <= 0) { countSector('envelopRefused:nothingKnown'); return null; }
  const capitals = world.factions.filter((e) => e.alive && e.id !== f.id).map((e) => world.hqPos(e.id));
  // The candidate pairs: far apart on one run, the most known enemy between for the least opposite the entries.
  const pace = Math.max(0.5, Math.min(...force.map((u) => u.def.speed)));
  // (the straight-line estimate of an arm's way: through its entry, then to the junction `depthShare` of the stretch deep)
  const estS = (apart: number): number => { const depth = Math.max(ENVELOP.depthMinM, Math.min(ENVELOP.depthMaxM, apart * ENVELOP.depthShare)); return (AXES.tailBackM + ENVELOP.breakM + Math.hypot(apart / 2, Math.max(0, depth - ENVELOP.breakM))) / pace; };
  const cands: { L: Sector; R: Sector; inside: number; apart: number; score: number }[] = [];
  let why = 'noEntries';
  for (let i = 0; i < list.length; i++) {
    const L = list[i];
    if (!usable(L)) continue;
    let inside = 0;
    for (let j = i + 1; j < list.length; j++) {
      const R = list[j];
      if (Math.floor(R.ord / 1e6) !== Math.floor(L.ord / 1e6)) break;
      if (j - i - 1 >= ENVELOP.minBetween && usable(R)) {
        const apart = dist(L.standMid, R.standMid);
        if (apart >= ENVELOP.minApartM && apart <= ENVELOP.maxApartM) {
          if (!local && estS(apart) > ENVELOP.marchMaxS) why = 'tooWide';
          else if (!local && inside < known * ENVELOP.insideShare) why = 'littleInside';
          // (asked by the force plan: the form has an object — the body between is worth more than the entries face; refused before any way is looked for)
          else if (local && !rate && inside <= L.enemy + R.enemy) why = 'noObject';
          else cands.push({ L, R, inside, apart, score: inside - (L.enemy + R.enemy) * 2 });
        }
      }
      inside += R.enemy;
    }
  }
  cands.sort((p, q) => q.score - p.score || p.L.id - q.L.id || p.R.id - q.R.id);
  ENVELOP_STAT.pairs = cands.length;
  ENVELOP_STAT.contracted = 0;
  const nav = world.nav(false, 35);
  const terrain = world.terrain;
  let best: EnvelopPlan | null = null;
  /** The pair's geometry: tails, break-in points, junction (no way finding). */
  const geoOf = (c: (typeof cands)[number]): { tails: [V2, V2]; breaks: [V2, V2]; junction: V2 } | null => {
    const { L, R } = c;
    const mid = { x: (L.standMid.x + R.standMid.x) / 2, z: (L.standMid.z + R.standMid.z) / 2 };
    // (the way the stretch faces: the mean of the two entries' facings)
    const fx = Math.cos(L.facing) + Math.cos(R.facing);
    const fz = Math.sin(L.facing) + Math.sin(R.facing);
    const fl = Math.hypot(fx, fz);
    if (fl < 0.2) { why = 'noJunction'; return null; }
    const depth = Math.max(ENVELOP.depthMinM, Math.min(ENVELOP.depthMaxM, c.apart * ENVELOP.depthShare));
    const raw = { x: Math.max(40, Math.min(terrain.width - 40, mid.x + (fx / fl) * depth)), z: Math.max(40, Math.min(terrain.depth - 40, mid.z + (fz / fl) * depth)) };
    if (capitals.some((p) => dist(p, raw) <= AXES.capitalClearM)) { why = 'capital'; return null; }
    let junction: V2 | null = null;
    let jd = ENVELOP.snapM;
    for (const o of world.objectives) {
      if (o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner) || capitals.some((p) => dist(p, o.pos) <= AXES.capitalClearM)) continue;
      const d = dist(o.pos, raw);
      // (behind the body, not a place of the line it stands on)
      const deep = (o.pos.x - mid.x) * (fx / fl) + (o.pos.z - mid.z) * (fz / fl);
      if (d < jd && deep >= depth * ENVELOP.snapDeep) { jd = d; junction = o.pos; }
    }
    junction = junction ? { ...junction } : nav.nearestPassable(raw, 120);
    if (!junction) { why = 'noJunction'; return null; }
    const tails: [V2, V2] = [shifted(L, L.standMid, -AXES.tailBackM), shifted(R, R.standMid, -AXES.tailBackM)];
    const b0 = nav.nearestPassable(shifted(L, L.standMid, ENVELOP.breakM), 80);
    const b1 = nav.nearestPassable(shifted(R, R.standMid, ENVELOP.breakM), 80);
    if (!b0 || !b1) { why = 'noBreak'; return null; }
    const breaks: [V2, V2] = [b0, b1];
    return { tails, breaks, junction };
  };
  // ASKED BY THE FORCE PLAN: the asker rates each pair on its ring (a number: the higher the better — cut-off worth
  // per force needed; a word: refused, and why) before any way is looked for; the ways are then looked for in the
  // order of that rating, and the first pair that stands is the answer.
  let order = cands;
  const shutOf = new Map<(typeof cands)[number], PairRate['shutS']>();
  const facedOf = new Map<(typeof cands)[number], number>();
  const only = local ? ENVELOP.only : null;
  if (only) {
    const off = (c: (typeof cands)[number]): number => Math.min(dist(c.L.standMid, only[0]) + dist(c.R.standMid, only[1]), dist(c.L.standMid, only[1]) + dist(c.R.standMid, only[0]));
    order = [...cands].sort((p, q) => off(p) - off(q) || p.L.id - q.L.id || p.R.id - q.R.id).slice(0, 1);
  } else if (rate) {
    const rated: { c: (typeof cands)[number]; r: number; shutS: PairRate['shutS'] | null; faced: number }[] = [];
    for (const c of cands) {
      const g = geoOf(c);
      if (!g) continue;
      const r = rate(g.tails, g.breaks, g.junction);
      if (typeof r === 'string') why = r; else rated.push(typeof r === 'number' ? { c, r, shutS: null, faced: 0 } : { c, r: r.rate, shutS: r.shutS, faced: r.faced });
    }
    rated.sort((p, q) => q.r - p.r || p.c.L.id - q.c.L.id || p.c.R.id - q.c.R.id);
    order = rated.map((x) => x.c);
    for (const x of rated) if (x.shutS) { shutOf.set(x.c, x.shutS); facedOf.set(x.c, x.faced); }
    ENVELOP_STAT.pairs = order.length;
  }
  for (const c of order.slice(0, rate ? ENVELOP.contractTopRated : ENVELOP.contractTop)) {
    ENVELOP_STAT.contracted++;
    const { L, R } = c;
    const g0 = geoOf(c);
    if (!g0) continue;
    const { tails, breaks, junction } = g0;
    if (!axisFed(world, f, tails[0]) || !axisFed(world, f, tails[1])) { why = 'noFeed'; continue; }
    // The force: armour first, each unit to the nearer tail.
    const order = [...force].sort((p, q) => axisMobile(p) - axisMobile(q) || p.id - q.id);
    order.sort((p, q) => (dist(p.pos, tails[0]) - dist(p.pos, tails[1])) - (dist(q.pos, tails[0]) - dist(q.pos, tails[1])) || p.id - q.id);
    let split: [Unit[], Unit[]] = [order.slice(0, armN), order.slice(order.length - armN)];
    if (local) {
      // THE PLAN DEALS THE ARMS (no arm share, no "nearer tail"): the armour to BOTH, each spearhead up to what
      // outweighs the known enemy opposite its entry, the arm with the longer way first — so that, when the armour
      // carries one spearhead only, the arm on foot is the one with the short way. What is over is dealt in turn.
      // The foot counts for both arms (the groups are dealt by the force plan; here only the ways are measured).
      const wayM = [0, 1].map((k) => dist(tails[k], breaks[k]) + dist(breaks[k], junction));
      const ks = wayM[0] >= wayM[1] ? [0, 1] : [1, 0];
      const need = [L.enemy, R.enemy];
      const tanks: [Unit[], Unit[]] = [[], []];
      const all = force.filter((u) => u.def.kind === 'vehicle').sort((p, q) => p.id - q.id);
      let turn = 0;
      for (const u of all) {
        const k = ks.find((x) => valueOfForce(tanks[x]) < need[x]) ?? ks[turn++ % 2];
        tanks[k].push(u);
      }
      const foot = force.filter((u) => u.def.kind !== 'vehicle');
      split = [[...tanks[0], ...foot], [...tanks[1], ...foot]];
    }
    // LEG BY LEG: to the breakthrough point, then the run to the junction; who is left out of a leg is left out of the arm.
    const cons: RouteContract[] = [];
    let ok = true;
    const armS: number[] = [];
    const closers = ['all', 'all'];
    const breakS: number[] = [];
    for (const k of [0, 1] as const) {
      const leg1 = routeContract(world, tails[k], breaks[k], split[k], f);
      // (asked by the force plan: a long way is no refusal in itself — who is first decides)
      const fine = (c: RouteContract): boolean => c.ok || (local && c.reason === 'tooFar' && c.units.length > 0);
      const leg2 = fine(leg1) ? routeContract(world, breaks[k], junction, leg1.units, f) : leg1;
      if (!fine(leg1) || !fine(leg2)) { why = leg2.reason; ok = false; break; }
      if (!local && leg1.marchS + leg2.marchS > ENVELOP.marchMaxS) { why = 'tooFar'; ok = false; break; }
      // WHO CLOSES: the arm's armour, when it alone outweighs what is known opposite its entry (it breaks in and can
      // stand on the way out; the foot fills the ring behind it); else the arm as a whole, at the pace of its foot.
      const tanks = leg2.units.filter((u) => u.def.kind === 'vehicle');
      let t1 = leg1.marchS;
      let t2 = leg2.marchS;
      if (local && tanks.length > 0 && tanks.length < leg2.units.length && valueOfForce(tanks) >= (k === 0 ? L : R).enemy) {
        const a1 = routeContract(world, tails[k], breaks[k], tanks, f);
        const a2 = routeContract(world, breaks[k], junction, tanks, f);
        if (fine(a1) && fine(a2)) { t1 = a1.marchS; t2 = a2.marchS; closers[k] = 'armour'; }
      }
      // (… or its foot RIDES, when the trucks are there for a party that outweighs the entry: by truck to the last
      // `clearM` before the enemy, the rest on foot; liftRide.liftOffer. The trucks serve one arm.)
      if (local && closers[k] === 'all' && !closers.includes('riders')) {
        const lift = liftOffer(world, f.id);
        const foot = leg2.units.filter((u) => u.def.kind !== 'vehicle').sort((p, q) => p.id - q.id).slice(0, lift.trucks);
        const way = leg1.routeM + leg2.routeM;
        if (foot.length > 0 && way >= lift.minTripM && valueOfForce(foot) >= (k === 0 ? L : R).enemy) {
          const pace = Math.max(0.5, Math.min(...foot.map((u) => u.def.speed)));
          const ride = lift.loadS + Math.max(0, way - lift.clearM) / lift.mps + Math.min(way, lift.clearM) / pace;
          if (ride < t1 + t2) { const share = t1 / Math.max(1, t1 + t2); t1 = ride * share; t2 = ride - t1; closers[k] = 'riders'; }
        }
      }
      armS.push(t1 + t2);
      breakS.push(t1);
      cons.push({ ...leg2, route: [...leg1.route, ...leg2.route.slice(1)], routeM: leg1.routeM + leg2.routeM, marchS: leg1.marchS + leg2.marchS, crossS: leg1.crossS + leg2.crossS, later: leg1.later, deckAt: leg1.deckAt, deckS: leg1.deckS });
    }
    if (!ok) continue;
    let caught = c.inside;
    if (local) {
      // WHAT LEAVES THE POCKET. The body does not turn and march as one at the break-through: who stands in contact
      // with our line (one of ours within his own range) has to disengage, and goes back as our own groups do, by
      // turns, half covering while half moves (handOver.ts): half his pace. Who is free goes at his pace, straight
      // (in his favour). Each counts from the moment he can know: the first break-through. CAUGHT is who cannot be
      // past the junction before the arms close; the envelopment stands when the caught are worth more than the
      // arms' entries face.
      const body = trappedIn(world, f, [tails[0], breaks[0], junction, breaks[1], tails[1]]).filter(leads);
      if (body.length === 0) { why = 'noObject'; continue; }
      const knowS = Math.min(...breakS);
      // (SHUT IN is a man when the RING BEHIND HIM STANDS, not when the spearheads meet: the asker's time for it, longer by as much as the real ways are longer than the straight ones)
      const detour = Math.max(1, ...cons.map((x, k) => x.routeM / Math.max(1, dist(tails[k], breaks[k]) + dist(breaks[k], junction))));
      const meetS = Math.max(...armS);
      const shut = shutOf.get(c);
      const closeS = (e: Unit): number => (shut ? Math.max(meetS, knowS + shut(e.pos) * detour) : meetS);
      const own = 1 << f.id;
      const held = body.filter((e) => !!world.spatial.findOwner(e.pos.x, e.pos.z, (e.primary?.range ?? 0) + ENVELOP.pinReachM, own, (u) => u.hp > 0 && u.primary !== null && !u.routing));
      const outOf = (e: Unit): number => knowS + dist(e.pos, junction) / (Math.max(0.5, e.def.speed) * (held.includes(e) ? 0.5 : 1));
      const stay = body.filter((e) => outOf(e) > closeS(e));
      // (the asker's rule: each for the share of the closing time he is between the arms; else who cannot be out at all)
      caught = only ? c.inside : shut ? body.reduce((n, e) => n + valueOfForce([e]) * insideShare(outOf(e) - knowS, closeS(e) - knowS), 0) : valueOfForce(stay);
      const free = body.filter((e) => !held.includes(e));
      ENVELOP_STAT.note = `the last of them shut in at ${Math.round(Math.max(...body.map(closeS)))} s; arms close in ${armS.map((x) => Math.round(x)).join(' / ')} s (closing: ${closers.join(' / ')}); he can know at ${Math.round(knowS)} s; inside ${body.length} worth ${Math.round(valueOfForce(body))}: held by our line ${held.length}, free ${free.length} (the last free one out at ${free.length ? Math.round(Math.max(...free.map(outOf))) : '-'} s, the last held one at ${held.length ? Math.round(Math.max(...held.map(outOf))) : '-'} s); caught for certain ${stay.length}, by their time inside worth ${Math.round(caught)} against ${Math.round(facedOf.get(c) ?? L.enemy + R.enemy)} at the entries`;
      if (!only && caught <= (facedOf.get(c) ?? L.enemy + R.enemy)) { why = 'bodyOutFirst'; continue; }
      // (the rating was made on all that is known inside; it must still stand on what is caught)
      if (rate && !only && typeof rate(tails, breaks, junction) === 'string') { why = 'cannotPay'; continue; }
    }
    const arms: [Unit[], Unit[]] = [cons[0].units, cons[1].units];
    // (asked by the force plan: it pays each arm by its own ratio; the old arm floor and superiority are not asked)
    if (!local && (arms[0].length < armFloor || arms[1].length < armFloor)) { why = 'noForce'; continue; }
    if (!local && (valueOfForce(arms[0]) < L.enemy * ENVELOP.superiority || valueOfForce(arms[1]) < R.enemy * ENVELOP.superiority)) { why = 'noSuperiority'; continue; }
    const plan: EnvelopPlan = { junction, tails, breaks, arms, cons: [cons[0], cons[1]], inside: c.inside, share: c.inside / known, score: c.score, caught, closers: [closers[0], closers[1]] };
    // (the candidates are in order of score: the first that stands is the best, and no further way is looked for)
    best = plan;
    break;
  }
  ENVELOP_STAT.plans++;
  ENVELOP_STAT.planMs += Date.now() - t0;
  if (!best) countSector(`envelopRefused:${why}`);
  return best;
}

const ringOf = (p: Pick<EnvelopPlan, 'tails' | 'breaks' | 'junction'>): V2[] => [p.tails[0], p.breaks[0], p.junction, p.breaks[1], p.tails[1]].map((q) => ({ ...q }));

export function openEnvelop(world: World, f: Faction, plan: EnvelopPlan, ordered = false): AxisOp | null {
  const b = f.command.sectors;
  if (!b) return null;
  const arms: Task[] = [];
  for (const k of [0, 1] as const) {
    const r = openAxisTask(world, f, { points: [plan.tails[k], plan.breaks[k], plan.junction], unitIds: plan.arms[k].map((u) => u.id), manual: false, press: true });
    if (!r.ok) { countSector(`envelopRefused:${r.reason}`); for (const t of arms) cancelAxisTask(world, f, t.id); return null; }
    r.task.hold = true;
    r.task.stay = true;
    r.task.bold = Math.max(r.task.bold ?? 0, b.bold ?? 0);
    keepContract(world, f, r.task, plan.cons[k]);
    arms.push(r.task);
  }
  const board = f.command.tasks;
  const t = openTask(board, { kind: 'operation', target: `op:${board.seq}`, pos: plan.junction, value: 0, need: arms[0].need + arms[1].need, owner: 'hq' }, world.time);
  t.assigned = t.need;
  setTask(t, 'forming');
  const op: AxisOp = {
    id: t.id, taskId: t.id, kind: 'envelop', arms: arms.map((x) => x.id), junction: { ...plan.junction }, state: 'forming', since: world.time, stateAt: world.time, startedAt: 0, closedAt: 0, ordered,
    phase: 'forming', ring: ringOf(plan), trapped: 0, trapped0: 0, trappedAt: world.time, posts: [],
  };
  b.ops.push(op);
  countSector('envelopOpened');
  world.note(f.id, 'log.envelopOrdered', { n: t.need }, 'info');
  return op;
}

/** The middle of the fifth of the arm nearest `to`. */
function headOf(world: World, t: Task, to: V2): V2 | null {
  const us = (t.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && !u.routing).sort((p, q) => dist(p.pos, to) - dist(q.pos, to) || p.id - q.id);
  if (us.length === 0) return null;
  const k = us.slice(0, Math.max(1, Math.ceil(us.length * 0.2)));
  return { x: k.reduce((a, u) => a + u.pos.x, 0) / k.length, z: k.reduce((a, u) => a + u.pos.z, 0) / k.length };
}

/** A standing party of `n` foot units of arm `t` at `at` (the arm's own units, told through the one door). */
function post(world: World, f: Faction, op: AxisOp, t: Task, at: V2, from: V2, n: number, why: string): number {
  const us = (t.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && !u.routing && u.def.kind !== 'vehicle');
  if (n < ENVELOP.postMin || us.length - n < ENVELOP.postMin) return 0;
  const stay = us.sort((p, q) => dist(p.pos, at) - dist(q.pos, at) || p.id - q.id).slice(0, n);
  for (const u of stay) transfer(u, null, why);
  t.force = (t.force ?? []).filter((id) => !stay.some((u) => u.id === id));
  const r = openAxisTask(world, f, { points: [from, at], unitIds: stay.map((u) => u.id), manual: false, shoulderOf: t.id });
  if (!r.ok) { countSector(`${why}Refused:${r.reason}`); return 0; }
  r.task.screen = true;
  t.need = Math.max(1, t.need - r.task.assigned);
  op.posts!.push(r.task.id);
  countSector(`${why}Opened`);
  return r.task.assigned;
}

function seal(world: World, f: Faction, op: AxisOp, live: readonly Task[]): void {
  const ring = op.ring ?? [];
  const inside = trappedIn(world, f, ring);
  op.trapped = op.trapped0 = inside.length;
  op.trappedAt = world.time;
  op.closedAt = world.time;
  countSector('envelopSealed');
  world.note(f.id, 'log.envelopSealed', { n: inside.length }, 'info');
  // THE RING: a post at the middle of each run, one at the junction facing outward; the rest turn inward.
  live.forEach((t, k) => {
    const foot = (t.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && u.def.kind !== 'vehicle').length;
    const br = ring[k === 0 ? 1 : 3] ?? op.junction;
    const mid = { x: (br.x + op.junction.x) / 2, z: (br.z + op.junction.z) / 2 };
    post(world, f, op, t, mid, br, Math.round(foot * ENVELOP.postShare), 'ringPost');
    if (k === live.length - 1) {
      const out = ring.length >= 5 ? { x: op.junction.x * 2 - (ring[0].x + ring[4].x) / 2, z: op.junction.z * 2 - (ring[0].z + ring[4].z) / 2 } : op.junction;
      const d = Math.max(1, dist(op.junction, out));
      const guard = { x: op.junction.x + ((out.x - op.junction.x) / d) * 80, z: op.junction.z + ((out.z - op.junction.z) / d) * 80 };
      post(world, f, op, t, world.nav(false, 35).nearestPassable(guard, 80) ?? op.junction, op.junction, Math.round(foot * ENVELOP.outerShare), 'ringOuter');
    }
  });
  reduce(world, f, op, live, inside, true);
}

/** The inner arms go for the middle of what is trapped. */
function reduce(world: World, f: Faction, op: AxisOp, live: readonly Task[], inside: readonly Unit[], first = false): void {
  if (inside.length === 0) return;
  const c = { x: inside.reduce((a, e) => a + e.pos.x, 0) / inside.length, z: inside.reduce((a, e) => a + e.pos.z, 0) / inside.length };
  if (!first && op.aim && dist(op.aim, c) < ENVELOP.reaimM) return;
  op.aim = c;
  for (const t of live) {
    t.stay = false;
    t.reached = false;
    setHold(t, 'partner', false);
    if (extendAxis(world, f, t.id, c, { press: true })) countSector('envelopInner');
  }
}

/** Every HQ think, from sectorAxis.stepOps, for an operation of kind `envelop`. `set` writes the operation's state. */
export function stepEnvelop(world: World, f: Faction, op: AxisOp, arms: readonly (Task | undefined)[], set: (s: AxisOp['state']) => void): void {
  const now = world.time;
  const b = f.command.sectors!;
  const live = arms.filter((t): t is Task => !!t && !taskOver(t));
  const phase = (p: EnvelopPhase): void => { if (op.phase !== p) { op.phase = p; countSector(`envelop:${p}`); } };
  const bad = (t: Task | undefined): boolean => !t || t.state === 'failed' || (t.state === 'blocked' && now - t.progressAt >= ENVELOP.armStallS + 120) || supplyGivesUp(world, t);
  const endAll = (): void => {
    for (const id of op.posts ?? []) cancelAxisTask(world, f, id);
    for (const t of live) cancelAxisTask(world, f, t.id);
  };
  if (op.state === 'forming') {
    const ready = live.length === 2 && live.every((t) => t.ready);
    if (op.startedAt === 0 && (ready || now - op.since >= ENVELOP.formMaxS)) { op.startedAt = now; for (const t of live) t.hold = false; }
    if (live.length === 2 && live.every((t) => t.state !== 'forming')) { set('breaking'); phase('breakthrough'); world.note(f.id, 'log.envelopBreak', {}, 'info'); }
    else if (now - op.since > ENVELOP.formMaxS + 90) {
      // (an arm that never assembled: the plan is given up)
      endAll();
      set('failed');
      b.axisNextAt = now + ENVELOP.restS;
      countSector('envelopRecalled:forming');
    }
    return;
  }
  if (op.state === 'breaking' || op.state === 'closing') {
    const nb = arms.filter(bad).length;
    if (nb >= 2 || live.length === 0) {
      endAll();
      set('failed');
      b.axisNextAt = now + ENVELOP.restS;
      countSector('envelopRecalled');
      return;
    }
    if (nb === 1 || live.length === 1) {
      // One arm is spent or stuck: the other goes on alone, as a single axis.
      for (const t of live) if (bad(t)) cancelAxisTask(world, f, t.id);
      op.kind = 'single';
      for (const t of live) { t.hold = false; t.stay = false; setHold(t, 'partner', false); }
      countSector('envelopToSingle');
      return;
    }
    // (an arm halted by supply: the other does not go on alone to the junction)
    for (const t of live) {
      const other = live.find((x) => x !== t);
      setHold(t, 'partner', !!other && heldFor(other, 'supply') && !heldFor(t, 'supply'));
    }
    // (past the breakthrough point the arm runs)
    for (const t of live) if ((t.leg ?? 1) >= 2) t.tempo = 'fast';
    if (op.phase === 'breakthrough' && live.every((t) => (t.leg ?? 1) >= 2)) phase('run');
    const heads = live.map((t) => headOf(world, t, op.junction));
    const near = (p: V2 | null, m: number): boolean => !!p && dist(p, op.junction) <= m;
    if (op.state === 'breaking' && heads.every((p) => near(p, ENVELOP.closingM))) { set('closing'); phase('junction'); }
    const there = live.filter((t) => t.reached).length;
    const linked = there === 2 || (!!heads[0] && !!heads[1] && dist(heads[0], heads[1]) <= ENVELOP.linkM && heads.some((p) => near(p, ENVELOP.closingM))) || (there === 1 && heads.every((p) => near(p, ENVELOP.linkM)));
    if (linked) {
      set('closed');
      phase('sealed');
      seal(world, f, op, live);
    }
    return;
  }
  if (op.state === 'closed') { set('reducing'); phase('reduction'); return; }
  if (op.state === 'reducing') {
    const inside = trappedIn(world, f, op.ring ?? []);
    if (inside.length < (op.trapped ?? 0)) op.trappedAt = now;
    // (more may be found inside than were known when it was sealed)
    if (inside.length > (op.trapped0 ?? 0)) op.trapped0 = inside.length;
    op.trapped = inside.length;
    const left = Math.max(ENVELOP.doneUnits, Math.floor((op.trapped0 ?? 0) * ENVELOP.doneShare));
    if (inside.length <= left || live.length === 0) {
      endAll();
      phase('standDown');
      set('done');
      countSector('envelopDone');
      world.note(f.id, 'log.envelopDone', { n: Math.max(0, (op.trapped0 ?? 0) - inside.length) }, 'info');
      return;
    }
    if (now - (op.trappedAt ?? now) >= ENVELOP.stallS) {
      endAll();
      phase('standDown');
      set('done');
      countSector('envelopStoodDown');
      return;
    }
    reduce(world, f, op, live, inside);
  }
}

/** Is an envelopment of `f` still on its way to the junction (the ordinary fronts wait: sectorAxis.frontMayAttack)? */
export function envelopHolds(f: Faction): boolean {
  return ENVELOP.frontsWait && !!f.command.sectors?.ops.some((o) => o.kind === 'envelop' && (o.state === 'forming' || o.state === 'breaking' || o.state === 'closing'));
}

/**
 * Does the threat ladder recall this envelopment (sectorAxis.thinkAxes, at DEFENCE.axisReduceLevel)? Only for a
 * threat of weight (`recallMinShare` of what the side can bring there) that stands OUTSIDE the ring (grown by
 * `recallClearM`): the body being
 * cut off reads as a "penetration" of our line once our sectors have gone forward round it (lab envelop-3to1: 22
 * enemy units inside the ring, a pocket 3 sectors wide and 311 m deep, recalled the operation that was closing on them).
 */
export function envelopRecalled(f: Faction, op: AxisOp): boolean {
  const ring = op.ring ?? [];
  if (ring.length < 3) return true;
  // (the ring grown by recallClearM: what stands at the junction or just beyond a breakthrough point is what the arms are going for)
  const cx = ring.reduce((a, p) => a + p.x, 0) / ring.length;
  const cz = ring.reduce((a, p) => a + p.z, 0) / ring.length;
  const grown = ring.map((p) => { const d = Math.max(1, Math.hypot(p.x - cx, p.z - cz)); return { x: p.x + ((p.x - cx) / d) * ENVELOP.recallClearM, z: p.z + ((p.z - cz) / d) * ENVELOP.recallClearM }; });
  return threatsOf(f).some((t) => t.level >= DEFENCE.axisReduceLevel && t.strength >= Math.max(1, t.ownAll) * ENVELOP.recallMinShare && !inPoly(t.pos, grown) && !(t.leadPos && inPoly(t.leadPos, grown)));
}
