import { longRouteSlopeDeg } from './march';
import { setOwnClock } from './unitIntent';
import { AI, FRONTLINE } from './config';
import { hostileMask } from './spatial';
import { crossings, defensivePosition, firstCrossing, lineSlot, nearestFeature, threatCentre, unitDepthRank } from './terrainai';
import { frontAnchor, partyAnchor } from './frontai';
import { ADAPT, adaptive, EAGER, eagerOn } from './strategyai';
import { massesOn } from './press'; // 5.1: no spearheads out of a massed storm
import { deadCapital, maneuvering, planPincer, resetOperation, runOperation, siegeSlots as siegeRingSlots } from './doctrine';
import { HOME_RING_AB, homeRing, manCapitalTrenches } from './homeSlots';
import { bridgeSiteFor, repairSiteFor } from './engineering';
import { frontSegments, OPS, planOperations } from './operations';
import { defendingHome, homeOn, isRecalled, releaseRecall, restoreOrders, ROUND7_AB, saveOrders } from './homeguard';
import { capitalSiege, stormRing } from './storm';
import type { Faction, Objective, Front, Unit, Zone } from './types';
import { dist, headingTo, angleDiff, DEG, type V2 } from './vec';
import { captureDue, captureSlots } from './frontCapture';
import { traceSquad } from './rearTrace';
import { rearSquad } from './tasks';
import type { World } from './world';
import { isCombatant } from './formulas';
import { activeSegment, inMass, LINE_ORDER, lineThrough, massSlot, PARTY_FORM, partyBlock, partyLine, partyPush, stableAlong, terrainLine } from './frontslots';
import { boundLine, boundOrder, frontById, isParty, partyOf } from './frontref';
import { armourSlots } from './armour';
import { econWorth, planEconRaids } from './econwar';
import { planRailRaids } from './railraid';
import { updateFrontTier } from './frontTiers';
import { frontHolding, holdAnchorLocked, holdLineLocked } from './frontLineHold';
import { picketSlots } from './pickets';
import { reachSlots } from './reachSlots';
import { disperseFront, eager, eagerPush, launchSpearhead, manFrontLine, mobileFresh } from './frontSpear';

import { appointCommander, leaderless, lerpV, upkeepCommander } from './frontCommander';
import { onSector, SECTOR_AB } from './sectorTable';
import { frontDepthPoint, sectorSlots, thinkSectors } from './sectors';
import { frontMayAttack } from './sectorAxis';
import { planParties } from './drawnAxis';
import { unitValue } from './strength';
import { assemblyLiner, assemblyPlan, assemblySlots, bodyAnchor } from './frontAssembly';

export { frontById };
export { appointCommander, COMMANDER, commanderPost, leaderless, lerpV, upkeepCommander } from './frontCommander';

/**
 * 2.0 command hierarchy (docs/COMMAND_V2.md). A faction's army is split into *fronts*, each led
 * by a front commander unit. The supreme HQ (the player, or the AI planner) gives a front one
 * order; the commander (this module + doctrine.ts) does the tactics: objective, posture, battle
 * plan, battle line and formation slots. Front ids are stable for the match but are NOT indices
 * into `f.fronts`: the AI supreme HQ (theatre.ts) creates, merges and dissolves fronts, and a far
 * player order opens a new one (`frontForOrder`). Always look fronts up with `frontById`.
 */

/** New front with no units and an `auto` order, aimed at `target`. */
export function newFront(world: World, f: Faction, target: Pick<Objective, 'id' | 'pos'>, wing: Front['wing'], share: number, partyId?: number): Front {
  const city = world.cityOf(f.id);
  // (a party of an operation is not on the faction's roll: its id is negative and no roll number is used up; frontref.ts)
  const id = partyId ?? f.frontSeq++;
  return {
    id, name: target.id, wing, commanderId: null, commanderLostAt: -1,
    order: { kind: 'auto', a: { ...target.pos }, b: null, issuedAt: world.time, manual: false }, line: null,
    share, posture: 'cautious', targetPos: { ...target.pos }, targetObjective: target.id,
    targetCity: null, rally: lerpV(city.exit, target.pos, 0.35), reason: 'reason.capturePoint', reasonParams: { point: target.id }, lastRetarget: -999, postureSince: 0,
    manualTarget: false, gatheredSince: -1, advancing: false,
    front: { ...target.pos }, facing: headingTo(city.hq, target.pos), slots: {}, crossing: null, stagedSince: -1, lastSpearhead: -999, mode: 'advance', shelledAt: -999, segment: [], bridgeSite: null, bridgeCheckAt: 0,
    op: 'frontal', opLocked: false, opRoute: [], opPhase: '', response: '', responseParams: {},
    tier: 0, stretched: false, barrage: null, compliance: -1, obey: '', obeyAt: 0,
  };
}

/** Initial fronts: the nearest forward settlements by bearing from the capital (left … right). */
export function initFronts(world: World, f: Faction): void {
  const city = world.cityOf(f.id);
  const fwd = city.forwardDeg * DEG;
  const n = Math.max(1, world.data.rules.command.fronts_initial);
  const scored = world.objectives
    .map((o) => ({ o, ang: angleDiff(fwd, headingTo(city.hq, o.pos)), d: dist(city.hq, o.pos) }))
    .filter((x) => Math.abs(x.ang) < 75 * DEG)
    .sort((a, b) => a.d - b.d);
  const near = scored.slice(0, n).sort((a, b) => a.ang - b.ang);
  const shares = world.data.rules.proposed_defaults.sector_reinforcement_shares;
  // Fallback: maps without forward objectives still get fronts on the nearest points.
  const order = near.length > 0 ? near : world.objectives.map((o) => ({ o, ang: 0, d: dist(city.hq, o.pos) })).sort((a, b) => a.d - b.d).slice(0, n);
  if (order.length === 0) throw new Error(`map ${world.map.id}: no objectives for fronts`);
  const centreIdx = Math.floor((order.length - 1) / 2);
  // Biggest share to the centre, then the wings (negative bearing = left as seen from the city).
  const shareFor = (i: number): number => (i === centreIdx ? shares[0] : i < centreIdx ? shares[1] : shares[2]) ?? 1 / order.length;
  f.frontSeq = 0;
  f.fronts = order.map((x, i) => newFront(world, f, x.o, i === centreIdx ? 0 : i < centreIdx ? -1 : 1, shareFor(i)));
  f.mainFront = f.fronts[centreIdx].id;
  for (const s of f.fronts) appointCommander(world, f, s);
}

/** The front whose battle line is nearest to `p` (for orders given on the map without a front). */
export function nearestFront(f: Faction, p: V2): Front | undefined {
  let best: Front | undefined;
  let bd = Infinity;
  for (const s of f.fronts) {
    const d = s.line ? segmentDistance(p, s.line.a, s.line.b) : Math.min(dist(p, s.front), dist(p, s.targetPos));
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}

function segmentDistance(p: V2, a: V2, b: V2): number {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2)) : 0;
  return Math.hypot(p.x - (a.x + vx * t), p.z - (a.z + vz * t));
}
/** Default line length for a point order (a line through the point, square to the capital bearing). */
const ORDER_LINE_M = 240;

/**
 * Apply a supreme-HQ order to a front: stores it, derives the line and the objective, and sets
 * the posture the order implies. The commander keeps refining tactics every think
 * (`thinkFronts`); `auto` hands the objective choice back to it.
 *
 * `order.manual` (the player) pins the objective (`manualTarget`: no AI recall, pincer or
 * retarget) and resets any operation under way. AI orders (theatre.ts, `manual: false`) are
 * re-issued by the AI supreme HQ every think, so an attack order keeps the commander's operation
 * (runOperation re-plans on a new objective) and its posture (cityai), exactly like the 1.x
 * retarget did.
 */
export function issueFrontOrder(world: World, f: Faction, s: Front, order: Front['order'], units?: readonly Unit[]): void {
  if (holdLineLocked(world, f, s, order)) return; // 5.1 (frontLineHold.ts). 3.0: the front's units are looked up once, when needed.
  let mine = units;
  const all = (): Unit[] => [...(mine ??= frontUnits(world, f.id, s.id))];
  // Round 7: the same manual order given again (a player re-confirming it) keeps the posture and the operation under way.
  const prev = s.order;
  const repeat = ROUND7_AB.assault && order.manual && prev.manual && prev.kind === order.kind && dist(prev.a, order.a) < 30
    && (prev.b === null) === (order.b === null) && (!prev.b || !order.b || dist(prev.b, order.b) < 30);
  s.order = order;
  const hq = world.hqPos(f.id);
  // 2.1: the player's order is binding — it ends a recall of this front (the capital's own guards stay).
  if (order.manual) releaseRecall(f, s);
  if (order.kind === 'auto') {
    s.line = null;
    s.manualTarget = false;
    s.lastRetarget = -999;
    s.opLocked = false;
    if (s.posture === 'hold' || s.posture === 'fortify') setPosture(world, s, 'cautious');
    return;
  }
  const a = order.a;
  const b = order.b ?? (() => {
    const along = headingTo(hq, a) + Math.PI / 2;
    return { x: a.x + Math.cos(along) * ORDER_LINE_M, z: a.z + Math.sin(along) * ORDER_LINE_M };
  })();
  const a0 = order.b ? a : { x: 2 * a.x - b.x, z: 2 * a.z - b.z };
  const centre = order.b ? { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 } : a;
  s.line = order.kind === 'attack' && !order.b ? null : { a: a0, b };
  s.manualTarget = order.manual;
  s.targetPos = { ...centre };
  const obj = world.objectives.find((o) => dist(o.pos, centre) < Math.max(40, o.radius));
  s.targetObjective = obj?.id ?? null;
  s.name = obj?.id ?? s.name;
  // An enemy capital inside the order is a city assault (the finisher / siege logic keys on targetCity).
  s.targetCity = null;
  for (const e of world.factions) if (e.alive && world.isHostile(f.id, e.id) && dist(world.hqPos(e.id), centre) < 60) s.targetCity = e.id;
  s.lastRetarget = world.time;
  const exit = world.cityOf(f.id).exit;
  const attack = order.kind === 'attack';
  if (order.manual) {
    s.rally = rallyPoint(world, lerpV(exit, centre, attack ? 0.4 : 0.9));
    s.reason = `reason.order.${order.kind}`;
    s.reasonParams = { point: s.targetObjective ?? '' };
    if (!repeat) {
      setPosture(world, s, attack ? 'cautious' : order.kind === 'fortify' ? 'fortify' : 'hold');
      if (s.opPhase !== '') resetOperation(s, all(), world);
    }
  } else {
    // 1.x retarget rally points (lab-tuned): halfway to a capital, a third of the way to a place.
    s.rally = rallyPoint(world, lerpV(exit, centre, attack ? (s.targetCity !== null ? 0.5 : 0.35) : 0.9));
    setGoalReason(s);
    if (!attack) {
      setPosture(world, s, order.kind === 'fortify' ? 'fortify' : 'hold');
      if (s.opPhase !== '') resetOperation(s, all(), world);
    } else if (s.posture === 'hold' || s.posture === 'fortify') setPosture(world, s, 'cautious');
  }
  if (order.kind === 'fortify' && s.line) addZone(world, f, s);
  if (order.kind === 'fallBack') {
    // Everyone drops what they are doing and marches back to the new line before fighting again
    // (behavior.fallingBack keeps them marching until they reach it). 2.1: on the player's order
    // town garrisons come back too (only the capital's guards stay) — 2.2: not under Contract, which keeps its towns garrisoned.
    const keepGarrisons = f.directive.kind === 'contract';
    for (const u of all()) {
      if (u.manual || !isCombatant(u.def) || rearSquad(f, u)) continue; // 5.2: SECURE-REAR keeps its squads (tasks.ts)
      u.spearhead = null;
      if (u.opRole !== 'garrison' || (order.manual && !capitalGuard(u) && !keepGarrisons)) { traceSquad(world, u, 'interrupted'); u.opRole = 'line'; u.opTarget = null; u.opObjective = null; }
      u.behavior = 'advance';
    }
  }
  if (boundOrder(s)) recallDetachments(s, all(), keptGarrison(world, f), world);
}

/** A home guard of the capital (standing garrison, HQ point): exempt from binding orders (user rule 8). */
const capitalGuard = (u: Unit): boolean => u.opRole === 'garrison' && !!u.opObjective?.startsWith('hq:');

/**
 * 2.1 binding orders (COMMAND_V2 §3): the front's detachments come back — town garrisons,
 * occupations, raids and rear guards; on a line order also manoeuvre / siege parties and
 * spearheads, and nobody waits at the rally point. The capital's guards stay (user rule 8).
 */
/**
 * 2.2: which town garrisons a bound front keeps — every one under Contract; under Defend / Fortify
 * those of towns with economic buildings (the fronts protect the economy, econwar.econWorth).
 */
function keptGarrison(world: World, f: Faction): (u: Unit) => boolean {
  const k = f.directive.kind;
  if (k === 'contract') return () => true;
  if (k !== 'defend' && k !== 'fortify') return () => false;
  return (u) => !!u.opObjective && econWorth(world, u.opObjective, f.id) > 0;
}

export function recallDetachments(s: Front, units: readonly Unit[], keepGarrison: boolean | ((u: Unit) => boolean) = false, world?: World): void {
  const line = boundLine(s);
  const keep = typeof keepGarrison === 'function' ? keepGarrison : (): boolean => keepGarrison;
  for (const u of units) {
    if (u.manual || !isCombatant(u.def) || capitalGuard(u) || (world && rearSquad(world.factions[u.owner], u))) continue;
    const r = u.opRole;
    if ((r === 'garrison' && !keep(u)) || r === 'occupy' || r === 'raid' || r === 'rearguard' || (line && (r === 'maneuver' || r === 'infiltrate' || r === 'siege'))) {
      if (world) traceSquad(world, u, 'interrupted');
      u.opRole = 'line';
      u.opTarget = null;
      u.opObjective = null;
    }
    if (line) {
      u.spearhead = null;
      if (u.behavior === 'rally') u.behavior = 'advance';
    }
  }
}

/** Match radius for "the same line again" (a re-issued Fortify order binds the existing zone). */
const ZONE_SAME_M = 40;
/** Shortest line that counts as a zone (works are laid every ~55 m). */
const ZONE_MIN_M = 60;

/**
 * Register the front's ordered line as a permanent fortified-zone project (2.1). A line already
 * registered is re-bound to this front instead of duplicated; other zones of the faction are
 * untouched, so a new Fortify order never cancels an earlier one.
 */
export function addZone(world: World, f: Faction, s: Front): Zone | null {
  if (!s.line) return null;
  return addZoneLine(world, f, s.line.a, s.line.b, s.id, s.name);
}

/**
 * Register a line a–b as a permanent fortified zone (2.2: also straight from a drawn Fortify
 * directive, held by `frontId`, else unheld until a front takes the line). Same line again: re-bound.
 */
export function addZoneLine(world: World, f: Faction, a: V2, b: V2, frontId: number | null = null, name = ''): Zone | null {
  // A zone needs a real line to lay works along (a point order resolved on the capital gave a == b).
  if (dist(a, b) < ZONE_MIN_M) return null;
  const same = f.zones.find((z) => !z.cancelled && ((dist(z.a, a) < ZONE_SAME_M && dist(z.b, b) < ZONE_SAME_M) || (dist(z.a, b) < ZONE_SAME_M && dist(z.b, a) < ZONE_SAME_M)));
  if (same) {
    if (frontId !== null) same.frontId = frontId;
    return same;
  }
  const z: Zone = { id: f.zoneSeq++, a: { ...a }, b: { ...b }, frontId, createdAt: world.time, cancelled: false };
  f.zones = [...f.zones, z];
  world.note(f.id, 'log.zonePlanned', { point: name || nearestPlaceId(world, { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }) }, 'info');
  return z;
}

function nearestPlaceId(world: World, p: V2): string {
  let best = '';
  let bd = Infinity;
  for (const o of world.objectives) {
    const d = dist(o.pos, p);
    if (d < bd) { bd = d; best = o.id; }
  }
  return best;
}

function setPosture(world: World, s: Front, p: Front['posture']): void {
  if (s.posture === p) return;
  s.posture = p;
  s.postureSince = world.time;
}

/**
 * Round 7 (challenge lab): `cityai.thinkCity` sets postures for AI factions only, so a player front
 * on an `attack` order stayed 'cautious' for good and a front-order rush never stormed. Its
 * commander now applies the same rule: assault when the army is eager (aggression ≥ assaultAll),
 * when it is the main effort and eager or strong (> assaultAt), or when it outweighs the known
 * defence at the objective by `localRatio`; else cautious. A posture stands ≥ `holdS`.
 */
export const ORDER_ASSAULT = { localRatio: 1.5, targetR: 220, assaultAt: 900, holdS: 45 } as const;

/** 5.1 endgame A/B (scripts and tests): spearheads drawn only from the front's troops within 450 m of its anchor (off = any of its units). */
export const SPEAR_AB = { fromFront: true };

function orderedAssault(world: World, f: Faction, s: Front, units: Unit[]): void {
  if (s.order.kind !== 'attack' || defendingHome(s) || world.time - s.postureSince < ORDER_ASSAULT.holdS) return;
  const own = world.objectives.find((o) => o.id === s.targetObjective);
  const attacking = s.targetCity !== null || !own || own.owner !== f.id;
  const mine = strengthOf(units);
  const theirs = knownEnemyStrength(world, f.id, s.targetPos, ORDER_ASSAULT.targetR);
  const aggr = eagerOn() ? f.command.aggression : 0;
  const strong = mine > ORDER_ASSAULT.assaultAt * (world.data.rules.proposed_defaults.army_scale ?? 1);
  const main = s.id === f.mainFront && (aggr >= EAGER.assaultMain || strong);
  const assault = attacking && (aggr >= EAGER.assaultAll || main || mine >= ORDER_ASSAULT.localRatio * (theirs + 1));
  setPosture(world, s, assault ? 'assault' : 'cautious');
}

/** Does the standing order fix this front's objective (the commander may not retarget on its own)? */
export const orderedTarget = (s: Front): boolean => s.order.kind !== 'auto';

/** 3.0 (soak: a tank sat 3 min on a rally point on a 23° forest slope): rally points stand on ground vehicles can reach. */
export const rallyPoint = (world: World, p: V2): V2 => world.nav(true, longRouteSlopeDeg(world)).nearestPassable(p, 150) ?? p;


function knownEnemyStrength(world: World, f: number, at: V2, r: number): number {
  let s = 0;
  for (const u of world.spatial.queryOwners(at.x, at.z, r, hostileMask(world, f))) {
    if (u.hp > 0 && world.isHostile(f, u.owner) && world.knows(f, u)) s += unitValue(u);
  }
  return s;
}

/** Like knownEnemyStrength, but routed / pinned enemies weigh less (adaptive layer: exploit routs). */
function fightingEnemyStrength(world: World, f: number, at: V2, r: number): number {
  let s = 0;
  for (const u of world.spatial.queryOwners(at.x, at.z, r, hostileMask(world, f))) {
    if (u.hp <= 0 || !world.isHostile(f, u.owner) || !world.knows(f, u)) continue;
    const broken = u.routing || u.moraleState === 'pinned';
    s += unitValue(u) * (broken ? ADAPT.brokenEnemyWeight : 1);
  }
  return s;
}

/** Share of the known enemy's value within `r` of `at` that is suppressed, pinned or broken (0 with no enemy). */
function suppressedShare(world: World, f: number, at: V2, r: number): number {
  let all = 0;
  let down = 0;
  for (const u of world.spatial.queryOwners(at.x, at.z, r, hostileMask(world, f))) {
    if (u.hp <= 0 || !world.isHostile(f, u.owner) || !world.knows(f, u) || u.primary === null) continue;
    const v = unitValue(u);
    all += v;
    if (u.routing || u.moraleState !== 'normal') down += v;
  }
  return all > 0 ? down / all : 0;
}

/** Reason text describing the front's current goal (not a temporary gate). */
function setGoalReason(s: Front): void {
  // The player's orders are shown as such; the AI supreme HQ's attack orders read like 1.x goals.
  if (orderedTarget(s) && (s.order.manual || s.order.kind !== 'attack')) {
    s.reason = `reason.order.${s.order.kind}`;
    s.reasonParams = { point: s.targetObjective ?? '' };
  } else if (s.targetCity !== null) {
    s.reason = 'reason.assaultCity';
    s.reasonParams = { city: s.targetCity };
  } else {
    s.reason = 'reason.capturePoint';
    s.reasonParams = { point: s.targetObjective ?? '' };
  }
}

export function frontUnits(world: World, f: number, frontId: number): Unit[] {
  const out: Unit[] = [];
  for (const u of world.unitsOf(f)) if (u.frontId === frontId && u.hp > 0 && !u.fixed) out.push(u);
  return out;
}

function strengthOf(units: readonly Unit[]): number {
  return units.reduce((s, u) => s + unitValue(u), 0);
}

/** Next objective for a front once its own is secured: closest not-owned point, else weakest enemy city. */
export function nextTarget(world: World, f: Faction, s: Front, units?: readonly Unit[]): { pos: V2; obj: Objective | null; city: number | null } {
  const from = s.targetPos;
  // Round 2 decisive offensive: every group goes for the chosen enemy capital (command.ts chooseFinishTarget).
  const fin = eagerOn() ? f.command.finishTarget : -1;
  if (fin >= 0) return { pos: world.hqPos(fin), obj: null, city: fin };
  const own = world.objectives.find((o) => o.id === s.targetObjective);
  if (own && own.owner !== f.id) return { pos: own.pos, obj: own, city: null };
  // Score open objectives: near our current front, weakly held, not already another group's target,
  // and penalise ones behind a river (crossings are costly).
  const mine = strengthOf(units ?? frontUnits(world, f.id, s.id)) + 1;
  const taken = new Set(f.fronts.filter((x) => x.id !== s.id).map((x) => x.targetObjective ?? (x.targetCity !== null ? `hq:${x.targetCity}` : null)));
  let best: Objective | null = null;
  let bestScore = -Infinity;
  for (const o of world.objectives) {
    if (o.owner === f.id) continue;
    const d = dist(o.pos, from);
    const enemy = knownEnemyStrength(world, f.id, o.pos, 260);
    const water = crossings(world).some((c) => c.kind !== 'pass' && dist(c.pos, from) + dist(c.pos, o.pos) < d * 1.25);
    // Round 2: mountain passes too (ops through a pass: 13–36 % success vs 64–80 % in the open).
    const pass = eagerOn() && crossings(world).some((c) => c.kind === 'pass' && dist(c.pos, from) + dist(c.pos, o.pos) < d * 1.2 + 40);
    // High command: valuable, winnable settlements pull the army groups (0 … 0.6, more when territory is needed).
    const hcBias = (f.command.attackBias[o.id] ?? 0) * (eagerOn() ? 0.6 + 0.4 * f.command.need : 0.6);
    const score = 1 + hcBias + (o.owner >= 0 ? 0.3 : 0) - d / 1400 - (enemy / mine) * 0.8 - (water ? 0.25 : 0) - (pass ? EAGER.passPenalty : 0) - (taken.has(o.id) ? 0.6 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = o;
    }
  }
  // Capitals are the only way to win (no resolve): a reachable, weakly held enemy capital
  // competes with towns, and wins when the group clearly outweighs its defenders.
  let bestCity: number | null = null;
  for (const e of world.factions) {
    if (!e.alive || !world.isHostile(f.id, e.id)) continue;
    const hq = world.hqPos(e.id);
    const d = dist(hq, from);
    const enemy = knownEnemyStrength(world, f.id, hq, 320);
    const score = 1.0 - d / 1400 - (enemy / mine) * 0.8 - (taken.has(`hq:${e.id}`) ? 0.6 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestCity = e.id;
    }
  }
  if (bestCity !== null && bestScore > -0.6) return { pos: world.hqPos(bestCity), obj: null, city: bestCity };
  if (best && bestScore > -0.6) return { pos: best.pos, obj: best, city: null };
  const enemies = world.factions.filter((e) => e.alive && world.isHostile(f.id, e.id));
  if (enemies.length === 0) return { pos: from, obj: own ?? null, city: null };
  enemies.sort((a, b) => dist(world.hqPos(a.id), from) * (0.5 + a.resolve / 900) - dist(world.hqPos(b.id), from) * (0.5 + b.resolve / 900));
  return { pos: world.hqPos(enemies[0].id), obj: null, city: enemies[0].id };
}

/** Round 2 decisive offensive: a front not yet on the finish target retargets now (unless mid-assault). */
export const finishNow = (f: Faction, s: Front): boolean =>
  eagerOn() && f.command.finishTarget >= 0 && s.targetCity !== f.command.finishTarget && s.opPhase !== 'assault';

/** Living, mobile units of every front, by front id (one pass over the units). */
export function frontGroups(world: World, f: Faction): Map<number, Unit[]> {
  const out = new Map<number, Unit[]>(f.fronts.map((s) => [s.id, []]));
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && !u.fixed) out.get(u.frontId)?.push(u);
  return out;
}

/**
 * Front planner (2 s): target choice, gather/advance gate, city-defence override. 3.0: staggered —
 * `chunk` k plans fronts [k·n, (k+1)·n) (n = fronts.fronts_per_think_tick) on its own tick, the
 * faction-wide passes run with chunk 0; no chunk = every front now (tests, tools).
 */
export function thinkFronts(world: World, f: Faction, chunk?: number): void {
  setOwnClock(world.time);
  const per = world.data.rules.fronts.fronts_per_think_tick;
  if (chunk !== undefined && chunk > 0 && chunk * per >= f.fronts.length) return;
  const hq = world.hqPos(f.id);
  // Round 3: graded recall decided by the high command (homeguard.ts); else the old all-or-nothing rule.
  const graded = homeOn();
  const threat = graded ? 0 : knownEnemyStrength(world, f.id, hq, 280);
  const ht = f.command.homeThreat;
  // Each group owns a stretch of the front so the whole line is held, not one point.
  const groups = frontGroups(world, f);
  if (!chunk) {
    thinkSectors(world, f); // 6.0: the sectors of the front and the force budget, before anybody plans with the line squads (sectors.ts)
    const segs = frontSegments(world, f, world.frontInfo[f.id]?.cells ?? []);
    f.fronts.forEach((s, i) => (s.segment = segs[i] ?? []));
    planOperations(world, f);
    // 2.2: economic raid parties against enemy buildings (econwar.ts).
    planEconRaids(world, f);
    // 3.0: rail raid parties (doctrine raid_targets.rail; railraid.ts).
    planRailRaids(world, f);
    // 6.0 P1: one chooser of pincers: the HQ's operations (sectorAxis.planPincer) where they are on; the doctrine's own only without them.
    if (!(SECTOR_AB.on && SECTOR_AB.pincer)) planPincer(world, f, groups);
    // 6.0 P1: the parties of the HQ's operations are planned by the same planner as the fronts (drawnAxis.ts).
    planParties(world, f, planParty);
  }
  const slice = chunk === undefined ? f.fronts : f.fronts.slice(chunk * per, (chunk + 1) * per);
  for (const s of slice) {
    const units = groups.get(s.id) ?? [];
    upkeepCommander(world, f, s);
    updateFrontTier(world, f, s, units);
    const recalled = graded ? isRecalled(f, s) : threat > 300 && !s.manualTarget;
    if (graded && !recalled && defendingHome(s)) {
      // Threat passed: the group gets its previous orders back.
      if (restoreOrders(s)) setGoalReason(s);
      else s.lastRetarget = -999;
    }
    if (recalled) {
      if (graded) saveOrders(s);
      s.targetPos = { ...hq };
      s.targetObjective = null;
      s.targetCity = null;
      s.reason = graded ? 'reason.homeDefence' : 'reason.defendCity';
      s.reasonParams = graded ? { enemy: Math.round(ht.enemy), mine: Math.round(ht.garrison + ht.committed), eta: Math.max(0, Math.round(ht.eta)) } : {};
      s.advancing = true;
      s.rally = lerpV(hq, world.cityOf(f.id).exit, 1.5);
      for (const u of units) if (u.behavior === 'rally') u.behavior = 'advance';
      if (s.opPhase !== '' || units.some((u) => u.opRole === 'maneuver' || u.opRole === 'siege' || u.opRole === 'infiltrate')) resetOperation(s, units, world);
      planFront(world, f, s, units, true);
      continue;
    }
    // Strategy changes slowly: a front keeps its objective at least 60 s (user: AI was too fast).
    // (an assault already under way on a nearby place is finished first). 2.0: only a front on an
    // `auto` order picks its own objective; the AI supreme HQ re-issues attack orders (theatre.ts).
    // 6.0 P1 one chooser: while the HQ runs an operation, a front neither picks an objective of its own nor pushes for one
    // (sectorAxis.frontMayAttack; a front bound for the finish capital goes on).
    const opsHold = !frontMayAttack(world, f, s);
    if (!opsHold && !orderedTarget(s) && (deadCapital(world, s) || (!maneuvering(s) && (world.time - s.lastRetarget > 60 || finishNow(f, s))))) {
      const t = nextTarget(world, f, s, units);
      if (dist(t.pos, s.targetPos) > 1 || defendingHome(s)) {
        s.targetPos = { ...t.pos };
        s.targetObjective = t.obj?.id ?? null;
        s.targetCity = t.city;
        s.lastRetarget = world.time;
        setGoalReason(s);
        s.rally = rallyPoint(world, lerpV(world.cityOf(f.id).exit, s.targetPos, t.city !== null ? 0.5 : 0.35));
      }
    }
    // Round 7: binding attack orders get the AI's cautious ⇄ assault rule (2.2: cityai sets the other fronts' postures, the player's included).
    if (boundOrder(s) && ROUND7_AB.assault) orderedAssault(world, f, s, units);
    // 2.1 binding orders: detachments come back; a line order is held frontally (no manoeuvre ops).
    const bound = boundOrder(s);
    if (bound) recallDetachments(s, units, keptGarrison(world, f), world);
    // Battle doctrine for this group's attack (flank, pincer, infiltration, siege …).
    if ((bound && boundLine(s)) || opsHold) holdOperation(world, s, units);
    else runOperation(world, f, s, units);
    // Losing badly near target → pause the push (avoid suicidal trickle). Count the whole front,
    // including units waiting at the rally point, so the gate cannot deadlock.
    // (units on an operation's arm or a counter-stroke are their party's strength, not this front's)
    const mine = strengthOf(units.filter((u) => !partyOf(u)));
    const theirs = knownEnemyStrength(world, f.id, s.targetPos, 220);
    // A front that has just lost its commander holds its ground until the replacement arrives.
    // 2.1: a binding attack order goes regardless (only the massing wait and river staging remain).
    const outmatched = !bound && ((theirs > mine * 1.6 && s.posture !== 'assault') || leaderless(world, s));
    const gatherAtRally = units.filter((u) => u.behavior === 'rally' && dist(u.pos, s.rally) < 60);
    const inf = gatherAtRally.filter((u) => u.def.kind === 'infantry').length;
    if (gatherAtRally.length > 0 && s.gatheredSince < 0) s.gatheredSince = world.time;
    const waited = s.gatheredSince >= 0 && world.time - s.gatheredSince > AI.rallyMaxWait;
    const scale = world.data.rules.proposed_defaults.army_scale ?? 1;
    const needInf = Math.max(AI.rallyMinInfantry, Math.min(8, Math.round(AI.rallyMinInfantry * Math.min(10, scale) * 0.6)));
    const activeInf = units.filter((u) => u.behavior === 'advance' && u.def.kind === 'infantry').length;
    const release = ((inf >= needInf || activeInf >= needInf || waited) && !outmatched && s.posture !== 'withdraw') || boundLine(s);
    if (release) {
      for (const u of units) if (u.behavior === 'rally') u.behavior = 'advance';
      s.gatheredSince = -1;
    } else if (gatherAtRally.length > 0) {
      s.reason = outmatched ? 'reason.outmatched' : 'reason.waitGroup';
      s.reasonParams = { n: inf, need: needInf };
    }
    if ((release || gatherAtRally.length === 0) && (s.reason === 'reason.waitGroup' || s.reason === 'reason.outmatched')) setGoalReason(s);
    s.advancing = release;
    planFront(world, f, s, units, outmatched || opsHold, opsHold);
    if (bound) orderReason(s);
  }
}

/**
 * 6.0 P1: plan a PARTY (the force of an operation's arm: drawnAxis.ts) with the front planner itself: its objective
 * and posture are the operation's, the HOW is the front's (push by local ratio and massing, bounded steps, the armour
 * block, crossing staging, capture slots, the batteries' shared target). No commander, no doctrine operation, no
 * spearheads of its own (exploitation is the operation's).
 */
export function planParty(world: World, f: Faction, s: Front, units: Unit[], defensive = false): void {
  updateFrontTier(world, f, s, units);
  s.advancing = true;
  planFront(world, f, s, units, defensive);
}

/** 2.1: a line order is held frontally — no flank / pincer / infiltration / siege on a defend / fortify / fall-back order. */
function holdOperation(world: World, s: Front, units: Unit[]): void {
  if (s.opPhase !== '' || s.op !== 'frontal') resetOperation(s, units, world);
  if (!s.opLocked) s.op = 'frontal';
  s.opPhase = '';
  s.opRoute = [];
}

/** Commander tactics reasons that read as obeying the order (a push on an attack order, a hold on a line order). */
const ORDER_REASONS = new Set(['reason.pushFront', 'reason.holdFront', 'reason.holdRiver', 'reason.holdHigh', 'reason.holdLine', 'reason.capturePoint', 'reason.assaultCity', 'reason.outmatched']);

/** 2.1: a front on a binding order shows the order (the player sees obedience), except a river staging / massing wait. */
function orderReason(s: Front): void {
  if (defendingHome(s) || !ORDER_REASONS.has(s.reason)) return;
  s.reason = `reason.order.${s.order.kind}`;
  s.reasonParams = { point: s.targetObjective ?? '' };
}

/**
 * Terrain-aware battle line for one group: defend on high ground / behind a river when
 * holding or outmatched; when attacking across a river, stage before the crossing until the
 * group has massed, then push through. Units get formation slots on the line.
 */
function planFront(world: World, f: Faction, s: Front, all: Unit[], defensive: boolean, opsHold = false): void {
  // 6.0 force budget: the squads that hold the front's sectors stand on their posts; the front plans with the rest.
  // (a party plans with its own force: every one of its units is a mission's)
  const units = isParty(s) ? all : all.some(onSector) ? all.filter((u) => !onSector(u)) : all;
  const centroid = units.length > 0
    ? { x: units.reduce((a, u) => a + u.pos.x, 0) / units.length, z: units.reduce((a, u) => a + u.pos.z, 0) / units.length }
    : world.cityOf(f.id).exit;
  const threat = threatCentre(world, f.id, s.targetPos, 600) ?? s.targetPos;
  const holding = defensive || s.posture === 'hold' || s.posture === 'fortify' || defendingHome(s);
  // 5.1 endgame: an attack on a capital / defended town gathers at an assembly line and goes in waves (frontAssembly.ts).
  const byDepth = (a: Unit, b: Unit): number => unitDepthRank(a) - unitDepthRank(b) || a.id - b.id;
  const asm = defensive ? null : assemblyPlan(world, f, s, units.filter(assemblyLiner).sort(byDepth));
  let front = s.targetPos;
  let facing = headingTo(centroid, s.targetPos);
  // After first contact the group fights along the real battle front (from the control map).
  // (a party fights the contact on its way, not whatever contact is nearest its objective: bypassTable.ts)
  const rawAnchor = defendingHome(s) ? null : isParty(s) ? partyAnchor(world, f.id, s, centroid, s.targetPos) : frontAnchor(world, f.id, s.targetPos);
  const anchor = rawAnchor && asm && !asm.gathering ? bodyAnchor(s, units.filter((u) => asm.wave.has(u.id)), rawAnchor) : rawAnchor;
  const contact = !!anchor && s.posture !== 'withdraw';
  if (asm?.gathering) {
    front = asm.point;
    facing = asm.facing;
    s.mode = 'hold';
    s.reason = 'reason.waitGroup';
    s.reasonParams = { n: 0, need: asm.waiting.size };
    s.crossing = null;
  } else if (anchor && s.posture !== 'withdraw') {
    const home = world.hqPos(f.id);
    const near = units.filter((u) => dist(u.pos, anchor) < 450 && !u.spearhead && !asm?.waiting.has(u.id));
    const mine = strengthOf(near) + 1;
    const theirs = adaptive() ? fightingEnemyStrength(world, f.id, anchor, 380) : knownEnemyStrength(world, f.id, anchor, 380);
    const ratio = mine / (theirs + 1);
    const toTarget = headingTo(anchor, s.targetPos);
    const wantsPush = !defensive && s.posture !== 'hold' && s.posture !== 'fortify';
    const aggr = eagerOn() ? f.command.aggression : 0;
    const scale40 = Math.max(1, (world.data.rules.proposed_defaults.army_scale ?? 10) / 10);
    const pushCut = scale40 > 1 ? 0.25 : 0;
    let pushing = wantsPush && ratio > (s.posture === 'assault' ? 1.0 - pushCut * 0.4 : adaptive() ? ADAPT.pushRatio - EAGER.pushAggressionCut * aggr - pushCut : 1.4 - pushCut);
    if (eagerOn()) pushing = eagerPush(world, f, s, units, anchor, ratio, (strengthOf(units) + 1) / (theirs + 1), wantsPush, pushing);
    // 6.0: a party of the HQ goes in at local superiority or with fire superiority, and stays in (frontslots.partyPush).
    const byParty = isParty(s) ? partyPush(s, ratio, suppressedShare(world, f.id, anchor, 380), wantsPush) : null;
    if (byParty !== null) pushing = byParty;
    // Round 4: a capital storm pushes whatever the local ratio at the anchor (the defenders mass
    // there; the storm was launched on the mass at the capital vs its forecast defence, storm.ts).
    if (capitalSiege(s) && s.op === 'siege' && s.opPhase === 'assault' && !defensive) pushing = true;
    // 2.1: a binding attack order pushes (eagerPush keeps only a short massing wait).
    if (boundOrder(s) && s.order.kind === 'attack' && !defensive && !eagerOn()) pushing = true;
    if (pushing) {
      // Push the line forward toward the objective in bounded steps.
      const d = Math.min(110, dist(anchor, s.targetPos));
      front = { x: anchor.x + Math.cos(toTarget) * d, z: anchor.z + Math.sin(toTarget) * d };
      facing = toTarget;
      s.mode = 'push';
      s.reason = 'reason.pushFront';
      s.reasonParams = { point: s.targetObjective ?? '' };
    } else {
      // Hold just behind the line on the best local ground, facing the enemy.
      const hd = headingTo(anchor, home);
      const back = { x: anchor.x + Math.cos(hd) * 35, z: anchor.z + Math.sin(hd) * 35 };
      const foe = threatCentre(world, f.id, anchor, 450) ?? { x: anchor.x + Math.cos(toTarget) * 150, z: anchor.z + Math.sin(toTarget) * 150 };
      const dp = defensivePosition(world, back, foe, 110);
      front = dp.pos;
      facing = headingTo(front, foe);
      s.mode = 'hold';
      const feat = nearestFeature(world, front, 500);
      s.reason = dp.river ? 'reason.holdRiver' : dp.height > 6 ? 'reason.holdHigh' : 'reason.holdFront';
      s.reasonParams = { feature: feat ? (world.map.features ?? []).indexOf(feat) : -1, point: s.targetObjective ?? '' };
      const m = eager.get(s);
      if (m && m.massSince >= 0) {
        s.reason = 'reason.waitGroup';
        s.reasonParams = { n: m.massed, need: m.massNeed };
      }
    }
    // Round 2 decisive offensive: spearheads toward the enemy capital go at a lower local edge and more often.
    const finishing = eagerOn() && f.command.finishTarget >= 0 && s.targetCity === f.command.finishTarget;
    // Round 4: no trickle of spearheads while a capital siege masses / digs (storm.ts).
    const massing = capitalSiege(s) && s.op === 'siege' && (s.opPhase === 'form' || s.opPhase === 'dig');
    const armoured = mobileFresh(units) >= EAGER.armorSpearMobile;
    const spearRatio = finishing ? Math.min(EAGER.finishSpearRatio, armoured ? EAGER.armorSpearRatio : Infinity) : armoured ? EAGER.armorSpearRatio : EAGER.spearRatio;
    const spearEvery = finishing ? 60 : armoured ? EAGER.armorSpearEveryS : EAGER.spearEveryS;
    // 5.1 endgame: the thrust is drawn from the troops at the anchor (`near`, whose ratio decided it), not from
    // squads still marching up 1-2 km behind (seed 3: 140 of 223 such spearheads walked in alone; 22 of 25 dead within 800 m).
    const spearPool = SPEAR_AB.fromFront ? near : units;
    if (!defensive && !isParty(s) && !massing && !massesOn(world, f, s.targetCity) && !boundLine(s) && ratio > spearRatio && world.time - s.lastSpearhead > spearEvery) launchSpearhead(world, f, s, spearPool, anchor);
    s.crossing = null;
  } else if (holding) {
    // Anchor near the objective (or the city) on the best defensive ground facing the threat.
    // (6.0 P1: while an operation runs, the front's free force waits in depth behind its own sectors)
    const depth = opsHold && !defendingHome(s) ? frontDepthPoint(f, s) : null;
    const anchor = depth ?? (defendingHome(s) ? world.hqPos(f.id) : s.targetObjective && world.objectives.find((o) => o.id === s.targetObjective)?.owner === f.id ? s.targetPos : lerpV(centroid, s.targetPos, 0.5));
    const dp = depth ? { pos: depth, river: false, height: 0 } : defensivePosition(world, anchor, threat, 220);
    front = dp.pos;
    facing = headingTo(front, threat);
    if (!defendingHome(s) && s.reason !== 'reason.waitGroup' && s.reason !== 'reason.outmatched') {
      const feat = nearestFeature(world, front, 500);
      const fi = feat ? (world.map.features ?? []).indexOf(feat) : -1;
      s.reason = dp.river ? 'reason.holdRiver' : dp.height > 6 ? 'reason.holdHigh' : 'reason.holdLine';
      s.reasonParams = { feature: fi, point: s.targetObjective ?? '' };
    }
    s.crossing = null;
  } else if (s.posture !== 'withdraw') {
    const exit = world.cityOf(f.id).exit;
    const key = `${Math.round(s.targetPos.x)},${Math.round(s.targetPos.z)}`;
    if (!s.crossing || s.crossing.key !== key) {
      const fc = dist(centroid, s.targetPos) > 250 ? firstCrossing(world, dist(centroid, exit) < 400 ? exit : centroid, s.targetPos) : null;
      s.crossing = fc ? { pos: fc.crossing.pos, kind: fc.crossing.kind, staging: fc.staging, key } : null;
      s.stagedSince = -1;
    }
    const c = s.crossing;
    if (c) {
      const beforeCrossing = dist(centroid, s.targetPos) > dist(c.pos, s.targetPos) + 40;
      const massed = units.filter((u) => dist(u.pos, c.staging) < 160).length >= Math.max(3, units.length * 0.6);
      if (beforeCrossing && !massed && (s.stagedSince < 0 || world.time - s.stagedSince < 90)) {
        if (s.stagedSince < 0) s.stagedSince = world.time;
        front = c.staging;
        facing = headingTo(c.staging, c.pos);
        const feat = nearestFeature(world, c.pos, 300);
        s.reason = 'reason.crossAt';
        s.reasonParams = { feature: feat ? (world.map.features ?? []).indexOf(feat) : -1, kind: c.kind };
      } else {
        if (s.reason === 'reason.crossAt') setGoalReason(s);
        if (!beforeCrossing) s.crossing = null;
      }
    }
  }
  // 6.0: a party that attacks stands across its own line of attack, its front point on that line (frontslots.partyLine).
  if (PARTY_FORM.block && isParty(s) && !defensive && !holding && !asm?.gathering && s.posture !== 'withdraw' && !(s.crossing && s.reason === 'reason.crossAt')) {
    const line = partyLine(s, centroid, s.targetPos);
    front = line.on(front);
    facing = line.facing;
  }
  // Engineering: does the route need a bridge (checked every 20 s)? 5.0: holding groups still take own bridge repairs.
  if (world.time >= s.bridgeCheckAt) {
    s.bridgeCheckAt = world.time + 20;
    s.bridgeSite = s.posture === 'withdraw' ? null : holding ? repairSiteFor(world, f.id, centroid, null, Infinity) : bridgeSiteFor(world, s, centroid, f.id);
  }
  // Hysteresis: small drifts of the line keep the old anchor so units don't constantly re-path.
  // 5.1: a holding front on an AI order keeps its anchor longer (frontLineHold.holdAnchorLocked).
  const moved = (dist(front, s.front) > 40 || Math.abs(angleDiff(facing, s.facing)) > 20 * DEG) && !holdAnchorLocked(world, f, s, front, frontHolding(s) && !defendingHome(s));
  if (moved) {
    s.front = front;
    s.facing = facing;
  }
  front = s.front;
  facing = s.facing;
  // Formation slots by rank (front-line troops, AT/MG line behind, support further back).
  // (after the spearhead launch above: its units no longer count as liners)
  const allLiners = units.filter(assemblyLiner).sort(byDepth);
  const liners = asm ? allLiners.filter((u) => !asm.waiting.has(u.id)) : allLiners;
  const byRank = new Map<number, Unit[]>();
  for (const u of liners) {
    const r = unitDepthRank(u);
    const arr = byRank.get(r) ?? [];
    arr.push(u);
    byRank.set(r, arr);
  }
  const slots: Record<number, V2> = {};
  // Round 2: in contact, only the stretches of the segment with known enemies near get the screen.
  // 2.0: a line order (defend / fortify / fall back) is held along the ordered line itself.
  const ordered = s.line && s.order.kind !== 'attack' && !defendingHome(s);
  if (ordered && s.line) {
    s.front = { x: (s.line.a.x + s.line.b.x) / 2, z: (s.line.a.z + s.line.b.z) / 2 };
    s.facing = headingTo(world.hqPos(f.id), s.front);
    front = s.front;
    facing = s.facing;
  }
  // An attack along a line keeps the line's shape and pushes it with the battle front (s.front).
  const attackLine = !!s.line && s.order.kind === 'attack' && !defendingHome(s);
  const seg = ordered && s.line ? terrainLine(world, s, s.line, facing)
    : attackLine && s.line ? lineThrough(s.line, s.front)
      : eagerOn() && contact ? activeSegment(world, f.id, s.segment) : s.segment;
  const home = world.hqPos(f.id);
  const scale40 = Math.max(1, (world.data.rules.proposed_defaults.army_scale ?? 10) / 10);
  // Spacing doctrine: spread wider once enemy shells land among the group; tighter in 4.0 so large armies form dense multi-rank lines.
  const baseSpacing = world.time - s.shelledAt < OPS.shelledMemorySeconds ? OPS.shelledSpacing : OPS.minSpacing;
  const spacing = scale40 > 1 ? Math.max(14, Math.round(baseSpacing * 0.62)) : baseSpacing;
  const segLen = seg.length * FRONTLINE.cell;
  const sieging = s.op === 'siege' && (s.opPhase === 'form' || s.opPhase === 'dig') && !defendingHome(s);
  // Round 4: in the storm of a capital the whole line closes on the HQ (it crept with the front, 0.75–0.9 km out).
  const storming = capitalSiege(s) && s.op === 'siege' && s.opPhase === 'assault' && !defendingHome(s);
  // 5.1 crowding round 4: one ring slot per liner on the front's own sub-arc (ringSlots.ts), dealt across the ranks in order.
  const siegeSlots = sieging ? siegeRingSlots(world, f.id, s, liners.length) : storming ? stormRing(world, f.id, s, liners.length) : null;
  const homeSlots = defendingHome(s) && HOME_RING_AB.on ? homeRing(world, f, s, liners.length) : null;
  let ringAt = 0;
  // Round 2 Schwerpunkt: in contact, a share of the line masses on the axis toward the target
  // (the rest screens the segment) instead of the whole group thinning out along the front.
  const rawMassShare = (eagerOn() && contact || attackLine) && !ordered && !siegeSlots && seg.length > 0 && !defendingHome(s)
    ? EAGER.massShare + EAGER.massShareAggr * f.command.aggression : 0;
  const massShare = scale40 > 1 ? rawMassShare * 0.45 : rawMassShare;
  // 6.0: a party that attacks is one block on its axis, not a line along the contact segment (frontslots.partyBlock).
  const block = PARTY_FORM.block && isParty(s) && !defensive && !holding && !ordered && !siegeSlots && !homeSlots && !asm?.gathering && s.posture !== 'withdraw';
  if (block) Object.assign(slots, partyBlock(s, liners, front, facing));
  for (const [rank, all] of block ? [] as [number, Unit[]][] : byRank) {
    let arr = all;
    if (massShare > 0) {
      const mass = all.filter((u) => inMass(u, massShare));
      mass.forEach((u, j) => {
        const p = massSlot(front, facing, j, mass.length, rank, spacing);
        slots[u.id] = world.navFor(u).nearestPassable(p, 40) ?? p;
      });
      arr = all.filter((u) => !inMass(u, massShare));
    }
    // Round 2: screen slots in the units' own order along the segment (they were assigned by id, so
    // a unit's slot could be across the front: 0.3 % of line units stood at their slot, 30 % > 500 m off).
    if (eagerOn() && !siegeSlots && seg.length > 0 && !defendingHome(s)) arr = stableAlong(s, rank, arr, seg); // 5.1: held order (no churn)
    // Along the whole front segment when in contact; otherwise a compact line at the objective.
    const perRow = seg.length > 0 ? Math.max(1, Math.floor(segLen / spacing)) : arr.length;
    arr.forEach((u, i) => {
      let p: V2;
      if (siegeSlots) {
        // Siege: dig in along the ring outside the defenders' direct-fire range.
        p = siegeSlots[Math.min(siegeSlots.length - 1, ringAt + i)];
      } else if (homeSlots) {
        p = homeSlots[Math.min(homeSlots.length - 1, ringAt + i)];
      } else if (seg.length > 0 && !defendingHome(s)) {
        const row = Math.floor(i / perRow);
        const inRow = Math.min(perRow, arr.length - row * perRow);
        const k = i % perRow;
        const base = (inRow <= 1 ? seg[Math.floor(seg.length / 2)] : seg[Math.min(seg.length - 1, Math.round((k * (seg.length - 1)) / (inRow - 1)))]) ?? seg[0];
        // Pull back from the contact line (holding) or lean forward (pushing); extra rows further back.
        // An ordered line was snapped to terrain (terrainLine): stand on it, just behind the crest.
        const lean = ordered ? -LINE_ORDER.leanM : s.mode === 'push' ? 25 : eagerOn() ? -35 + EAGER.holdLeanAggr * f.command.aggression : -35;
        const back = lean - (row + rank) * 30;
        const hd = headingTo(home, base);
        p = { x: base.x + Math.cos(hd) * back, z: base.z + Math.sin(hd) * back };
      } else p = lineSlot(front, facing, i, arr.length, rank);
      slots[u.id] = world.navFor(u).nearestPassable(p, 40) ?? p;
    });
    ringAt += arr.length;
  }
  if (homeSlots) manCapitalTrenches(world, f, s, liners, slots);
  // 2.1: on an ordered line, squads man the finished works along it first (structures.structureSlots).
  manFrontLine(world, f, s, liners, slots, !!ordered); // 5.1: buildings, then trench bays at the interval (trenchManning.ts)
  // 2.2 (V22_SPEC §7): the front's tanks fight as one block — a reserve behind the line, or
  // assembled and then leading the infantry attack (armour.ts).
  const approach = !contact && !holding && s.posture !== 'withdraw' && !defendingHome(s);
  const attacking = !ordered && !siegeSlots && !defendingHome(s) && (s.mode === 'push' || attackLine || approach);
  // (A siege ring / capital storm and the home defence keep their own slots: tanks storm with the rest.)
  if (!siegeSlots && !defendingHome(s)) armourSlots(world, s, liners, slots, { front, facing, pushing: attacking && !defensive });
  const waiting = asm ? allLiners.filter((u) => asm.waiting.has(u.id)) : [];
  if (asm) assemblySlots(world, f, s, asm, waiting, slots);
  const laid = siegeSlots || asm?.gathering || block ? slots : picketSlots(world, f, s, liners, slots, seg, units.length);
  const spaced = disperseFront(world, f, allLiners, reachSlots(world, allLiners, laid), facing); // 5.1 vehicles on their own ground (reachSlots.ts); 3.0 pickets + reaction group; 5.1 spacing table (formation.ts)
  // 5.2: squads of a front whose objective is not ours stand inside its capture circle (frontCapture.ts).
  const take = captureDue(world, s, liners, { contact, standing: holding || !!asm?.gathering || sieging || !!ordered || s.posture === 'withdraw' });
  s.slots = sectorSlots(f, s, take ? captureSlots(world, s, liners, spaced, take) : spaced);
}
