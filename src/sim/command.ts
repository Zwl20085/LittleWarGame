import { supplyAggression } from './supplyState';
import { sectorHolds } from './sectors';
import { setOwnClock } from './unitIntent';
import { claim, takeable } from './unitIntent';
import { spreadPoint } from './formation';
import { TACTICS_AB } from './tacticsTable';
import { thinkTransport } from './transportjobs';
import { unlinkedZoneSites } from './econZones';
import { selectTarget } from './combat';
import { enemyDistance } from './frontai';
import { dig, openWork, startLine } from './works';
import { moveTo, stop } from './movement';
import { hostileMask } from './spatial';
import { noteDirective } from './events';
import { ADAPT, adaptive, EAGER, eagerOn, stormOn } from './strategyai';
import { navPost } from './crewai';
import { garrisonPost } from './garrisonPosts';
import { garrisonCharges } from './crowdLimits';
import { assessFinisher, ENDGAME, ENDGAME_ROLES, FINISH, pileOn, sideRolesCut } from './storm';
import { populationCap } from './production';
import { isCommander, isCombatant } from './formulas';
import { createHomeThreat, fortifyPlace, homeOn, thinkHomeDefence, thinkHomeGuard, type HomeThreat } from './homeguard';
import { reassignStale } from './frontops';
import { boundOrder, lendsGarrisons } from './frontref';
import { applyDirectiveNow, thinkTheatre } from './theatre';
import { complianceDue } from './compliance';
import { chooseDirective } from './directive';
import { occupyWeight } from './doctrines';
import { econWorth } from './econwar';
import type { Faction, Objective, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import { finishScoreMul } from './warFocus';
import { keepsTarget } from './press';
import { inStormWave } from './duelStorm';
import { SWEEP, sweeping, sweepTarget, sweepWeight } from './duelSweep';
import { dealStand, refuseTask, reviewCapture, squadsNeeded } from './captureTask';
import { CAPTURE_STAND, CAPTURE_TASK, TASK_AB } from './rearTable';
import { thinkSecureRear } from './rearTask';
import { strengthAt, unitValue } from './strength';
import { onScreen } from './sectorTable';
import type { SectorBoard } from './sectors';
import type { DefenceBoard } from './defenceTable';
import { thinkAxes } from './sectorAxis';
import { thinkFire } from './firePlan';
import { COMMAND6_AB } from './groups/contracts';
import { thinkGroupFires } from './groups/groupFires';
import type { FireBoard } from './fireTable';
import { onDrawnLine } from './drawnOrders';
import { closeTask, createTaskBoard, joinTask, leaveTask, liveTask, openTask, rearSquad, setTask, taskOf, taskOver, taskRests, taskSquads, type TaskBoard } from './tasks';
import { REAR_TRACE, traceRear, traceRearThink, traceSquad } from './rearTrace';
import type { World } from './world';
import { moveScale } from './moveScale';

/**
 * High command (user request): one theatre-wide commander per faction that looks at every
 * settlement and issues directives — DEFEND threatened holdings, OCCUPY open ground, ATTACK
 * valuable enemy towns. Directives are executed by assigning units roles ('garrison',
 * 'occupy'); attack priorities bias the army groups' target choice. Runs every few seconds
 * with O(settlements × spatial query + directives × candidates) work, so it is cheap.
 */
export const HQ = {
  everySeconds: 5,
  threatRadius: 340,
  /** Max share of the army's value tied down in garrisons. */
  garrisonShare: 0.2,
  /** Garrison wants this many × the known threat's value (and at least `minGarrison`). */
  overmatch: 1.3,
  minGarrison: 2,
  assignRadius: 1600,
  releaseCalmSeconds: 45,
  occupyMaxDetachments: 3,
  occupySize: 3,
  occupyRange: 1400,
  /** Enemy-held ground must be at least this far away for an unescorted occupation. */
  occupySafeDist: 220,
  directivesShown: 6,
} as const;

export type DirectiveKind = 'defend' | 'occupy' | 'attack';

export interface Directive {
  readonly kind: DirectiveKind;
  readonly obj: string;
  readonly pos: V2;
  readonly priority: number;
  /** Units currently assigned (garrison / occupation detachment). */
  assigned: number;
  /** 5.2: squads an occupation needs against the enemy known there. */
  readonly need?: number;
}

export interface HighCommand {
  /** Command priority (orderPriority.ts): levels the player set on engineer jobs (key `job:<kind>:<id>`: a pontoon, a demolition, a repair, works). */
  levels?: Record<string, import('./orderPriority').Level>;
  directives: Directive[];
  /** Attack bias per objective id for army-group targeting (0 … 1). */
  attackBias: Record<string, number>;
  /** Last time each held settlement had enemies near (garrison release). */
  threatAt: Record<string, number>;
  nextAt: number;
  /** Army fullness pop / popCap (0 … 1), refreshed every HQ think. */
  fullness: number;
  /** Economic need for territory (0 … 1): pop-capped or slow to replace losses → value places more. */
  need: number;
  /** Will to attack (0 … 1): full army, not weaker than the neighbour, idle line troops. */
  aggression: number;
  /** Decisive offensive: enemy faction whose capital every group goes for (-1 = none), and since when. */
  finishTarget: number;
  finishSince: number;
  /** Round 5 finisher: we dwarf our strongest remaining enemy and have the money (storm.assessFinisher). */
  finisher: boolean;
  /** Our army value ÷ the known army of the finish target (0 = none). */
  finishArmyRatio: number;
  /** Round 3: forecast risk to the capital, recalled groups and the fortify order (homeguard.ts). */
  homeThreat: HomeThreat;
  /** 5.2: the HQ's task list (tasks.ts) and the places behind the front line at the last look (rearSet.ts). */
  tasks: TaskBoard;
  rear: string[];
  /** 6.0: the sectors of the front and the force budget's last look (sectors.ts; created on first use). */
  sectors?: SectorBoard;
  /** 6.0: the defender's ladder: threat records, operational reserves (defence.ts; created on first use). */
  defence?: DefenceBoard;
  /** 6.0 stage E: the HQ artillery group and its fire missions (fireMission.ts; created on first use). */
  fire?: FireBoard;
}

export function createHighCommand(): HighCommand {
  return { directives: [], attackBias: {}, threatAt: {}, nextAt: 0, fullness: 0, need: 0, aggression: 0, finishTarget: -1, finishSince: 0, finisher: false, finishArmyRatio: 0, homeThreat: createHomeThreat(), tasks: createTaskBoard(), rear: [] };
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/**
 * Round 2: the commander's economic and military mood, O(units) every HQ think.
 * - need: replacement time (army value ÷ income) is long, or the army is near its pop cap
 *   (more places raise the cap) → territory is worth more;
 * - aggression: the army is full (money cannot buy more troops), not weaker than the
 *   strongest known neighbour, and line troops stand idle → attack.
 */
function assessMood(world: World, f: Faction): void {
  const hc = f.command;
  const cap = Math.max(1, populationCap(world, f));
  hc.fullness = (f.popPresent + f.popReserved) / cap;
  let army = 0;
  let line = 0;
  let idle = 0;
  const known = new Map<number, number>();
  for (const u of world.unitsOf(f.id)) {
    if (u.hp <= 0 || u.fixed || !isCombatant(u.def)) continue;
    army += u.def.costP + u.def.costM;
    if (u.opRole === 'line') {
      line++;
      if (world.time - u.lastFiredAt > EAGER.idleS) idle++;
    }
  }
  for (const e of world.factions) {
    if (!e.alive || e.id === f.id || !world.isHostile(f.id, e.id)) continue;
    let kVal = 0;
    for (const u of world.unitsOf(e.id)) {
      if (u.hp <= 0 || u.fixed || !isCombatant(u.def)) continue;
      if (world.knows(f.id, u)) kVal += u.def.costP + u.def.costM;
    }
    if (kVal > 0) known.set(e.id, kVal);
  }
  // Neighbour = the hostile faction with the nearest capital.
  const hq = world.hqPos(f.id);
  let nb = -1;
  let nd = Infinity;
  for (const e of world.factions) {
    if (!e.alive || e.id === f.id || !world.isHostile(f.id, e.id)) continue;
    const d = dist(world.hqPos(e.id), hq);
    if (d < nd) { nd = d; nb = e.id; }
  }
  const rel = army / Math.max(1, nb >= 0 ? (known.get(nb) ?? 0) : 0);
  const income = Math.max(1, f.incomeP + f.incomeM);
  const full = clamp01((hc.fullness - EAGER.fullLo) / (EAGER.fullHi - EAGER.fullLo));
  hc.need = clamp01(Math.max(full, (army / income - EAGER.rebuildLo) / (EAGER.rebuildHi - EAGER.rebuildLo)));
  const relW = clamp01((rel - EAGER.relLo) / (EAGER.relHi - EAGER.relLo));
  const idleShare = line > 0 ? idle / line : 0;
  hc.aggression = clamp01(full * (0.4 + 0.6 * relW) + (hc.fullness > EAGER.fullLo ? 0.3 * idleShare : 0)) * supplyAggression(world, f); // 6.0 stage D: lowered by the army's supply state
  chooseFinishTarget(world, f, army, known);
  assessFinisher(world, f, army, known);
}

/**
 * Decisive offensive (soak test: no war ended in 60 min; the leader sat pop-capped at the stock
 * cap holding 40–70 settlements). A dominant faction — held share ≥ `dominantShare`, or a full army
 * with stock piling up — or any faction facing a broken enemy (few settlements / small army)
 * concentrates every army group, spearhead and the assault posture on one enemy capital: the
 * weakest, nearest one. The choice is kept ≥ `finishKeepS` unless the target falls.
 */
function chooseFinishTarget(world: World, f: Faction, army: number, known: Map<number, number>): void {
  const hc = f.command;
  if (hc.finishTarget >= 0 && !world.factions[hc.finishTarget]?.alive) hc.finishTarget = -1;
  if (hc.finishTarget >= 0 && (world.time - hc.finishSince < EAGER.finishKeepS || keepsTarget(world, f))) return;
  const held = new Map<number, number>();
  for (const o of world.objectives) if (o.owner >= 0) held.set(o.owner, (held.get(o.owner) ?? 0) + 1);
  const total = Math.max(1, world.objectives.length);
  const e = world.data.rules.economy;
  const hoarding = f.p + f.m >= (e.cap_p + e.cap_m) * EAGER.dominantStock;
  // Dominant: a big share of the land, a full army with money piling up, or simply a full and
  // idle army with the will to attack (every faction gets there by mid-game; wars should end).
  const dominant = (held.get(f.id) ?? 0) / total >= EAGER.dominantShare || (hc.fullness >= EAGER.dominantFull && hoarding)
    || (hc.aggression >= EAGER.finishAggression && hc.fullness >= EAGER.finishFullness);
  const hq = world.hqPos(f.id);
  let best = -1;
  let bestScore = Infinity;
  for (const x of world.factions) {
    if (!x.alive || x.id === f.id || !world.isHostile(f.id, x.id)) continue;
    const theirHeld = held.get(x.id) ?? 0;
    const theirArmy = known.get(x.id) ?? 0;
    // Broken relative to us (an absolute count also matched every faction's ~7 starting places).
    const ownHeld = held.get(f.id) ?? 0;
    const broken = (theirHeld <= EAGER.brokenHeld && ownHeld >= EAGER.brokenLead * Math.max(1, theirHeld))
      || (theirArmy < army * EAGER.brokenArmy && ownHeld > theirHeld);
    // Round 4: a side that dwarfs this enemy (≥ dwarfPop × its population) goes for it now.
    const dwarfed = stormOn() && f.popPresent >= EAGER.dwarfPop * Math.max(1, x.popPresent);
    if (!dominant && !dwarfed && !(broken && hc.fullness >= EAGER.fullLo)) continue;
    // Nearest and weakest: distance stretched by the enemy's share of the land and its army.
    // 5.1 endgame: a capital another side is already finishing weighs pileOnScoreMul x (FFA: three sides on one capital fought each other on the way).
    // 5.1 war focus: the weaker side of a mutual pair turns on another enemy when one qualifies (warFocus.ts).
    const pile = (pileOn(world, f, x.id) ? ENDGAME.pileOnScoreMul : 1) * finishScoreMul(world, f, x);
    const score = pile * dist(world.hqPos(x.id), hq) * (0.5 + (2 * theirHeld) / total + theirArmy / Math.max(1, army));
    if (score < bestScore) { bestScore = score; best = x.id; }
  }
  if (best !== hc.finishTarget) {
    hc.finishTarget = best;
    hc.finishSince = world.time;
  }
}

/** 2.2: directives under which bound fronts still garrison towns with economic buildings. */
const ECON_GUARD_DIRECTIVES = new Set(['defend', 'fortify', 'contract']);

// 2.2 (V22_SPEC §7): tanks are not parcelled out to town garrisons; they fight in groups.
const GARRISON_TYPES = new Set(['infantry', 'motor_inf', 'mg', 'at_gun', 'engineer']);
const OCCUPY_TYPES = new Set(['infantry', 'motor_inf', 'engineer', 'recon']);

const valueOf = (u: Unit): number => unitValue(u); // 6.0: the one strength estimate (strength.ts)

/**
 * Economic + strategic worth of a settlement (income per minute, strategic towns weigh more).
 * `need` (0 … 1, HighCommand.need) adds the population-cap room the place brings, so a
 * pop-capped or poor army values towns and cities over villages more strongly.
 */
export function placeValue(world: World, o: Objective, need = 0): number {
  const t = world.data.rules.territory;
  const inc = (t?.income_p_per_min[o.kind] ?? 10) + (t?.income_m_per_min[o.kind] ?? 6);
  const pop = (t?.pop_per_place?.[o.kind] ?? 0) * POP_WORTH * need;
  return (inc + pop) * (o.strategic ? 1.3 : 1);
}

/** Income-per-minute equivalent of one pop-cap unit of a place (scale-free: both are per army_scale 1). */
const POP_WORTH = 10;

function strengthNear(world: World, f: number, at: V2, r: number): { mine: number; theirs: number } {
  let mine = 0;
  let theirs = 0;
  for (const u of world.spatial.query(at.x, at.z, r)) {
    if (u.hp <= 0 || u.fixed) continue;
    if (u.owner === f) mine += valueOf(u);
    else if (world.isHostile(f, u.owner) && world.knows(f, u)) theirs += valueOf(u);
  }
  return { mine, theirs };
}

/** Theatre planning pass (every HQ.everySeconds). */
export function thinkHighCommand(world: World, f: Faction): void {
  setOwnClock(world.time);
  (COMMAND6_AB.on ? thinkGroupFires : thinkFire)(world, f); // 6.0 stage E: the artillery group and its fire missions, once a second (firePlan.ts)
  // 3.0: a front that accepted the directive moves when its delay is over, not at the next HQ think (compliance.ts).
  if (f.alive && world.time < f.command.nextAt && complianceDue(world, f)) applyDirectiveNow(world, f);
  if (!f.alive || world.time < f.command.nextAt) return;
  f.command.nextAt = world.time + HQ.everySeconds + (world.time === 0 ? f.id * 1.1 + 0.15 : 0);
  const hc = f.command;
  if (eagerOn()) assessMood(world, f);
  // 6.0 force budget: the sectors' screens are filled before the HQ funds anything else from the line squads (sectors.ts).
  // (6.0 P1: the sectors and the budget have ONE caller, fronts.thinkFronts, every front think; the HQ reads their last look.)
  traceRearThink(world, f);
  thinkHomeDefence(world, f);
  // 6.0: the HQ's attacks are axis tasks made from what the screens and reserves leave (sectorAxis.ts).
  thinkAxes(world, f);
  // 3.0: road links / rail repair by the engineers; unlinked economic zones are extra road sites.
  thinkTransport(world, f, unlinkedZoneSites(world, f.id));
  const dirs: Directive[] = [];
  const bias: Record<string, number> = {};
  const hq = world.hqPos(f.id);
  // Round 2: a needy commander risks occupations closer to enemy ground.
  const safeDist = eagerOn() ? EAGER.occupySafeDist - EAGER.occupySafeNeedCut * hc.need : HQ.occupySafeDist;
  const sweep = sweeping(world, f);
  // 5.2: the places behind the line are SECURE-REAR's (rearTask.ts), with its own force, before anybody else draws.
  const rear = TASK_AB.tasks ? thinkSecureRear(world, f, (o) => placeValue(world, o, eagerOn() ? hc.need : 0)) : null;
  for (const o of world.objectives) {
    if (rear?.has(o.id)) continue;
    const v = placeValue(world, o, eagerOn() ? hc.need : 0);
    const s = strengthNear(world, f.id, o.pos, HQ.threatRadius);
    if (o.owner === f.id) {
      // Garrisons for towns and cities; the many villages are held by the front line itself.
      if (s.theirs > 0 && (o.kind === 'town' || o.kind === 'city' || o.kind === 'point')) {
        hc.threatAt[o.id] = world.time;
        // 2.2: a town with economic buildings is defended first (raiders are after them, econwar.ts).
        dirs.push({ kind: 'defend', obj: o.id, pos: o.pos, priority: v * (1 + s.theirs / (s.mine + 50)) * (1 + econWorth(world, o.id, f.id)), assigned: 0 });
      }
      continue;
    }
    const dHome = dist(o.pos, hq);
    const reach = 1 / (1 + dHome / 1500);
    // Adaptive: an enemy village / point with no known troops near is occupied, not stormed.
    const undefendedEnemy = adaptive() && ADAPT.occupyEnemyHeld && o.owner >= 0 && world.isHostile(f.id, o.owner) && s.theirs === 0 && (o.kind === 'village' || o.kind === 'point' || (sweep && sweepTarget(world, f, o)));
    if ((o.owner < 0 && s.theirs === 0 && enemyDistance(world, f.id, o.pos) > safeDist) || undefendedEnemy) {
      dirs.push({ kind: 'occupy', obj: o.id, pos: o.pos, priority: v * reach * (sweep ? sweepWeight(world, o) : 1), assigned: 0 });
    } else if (sendsAgainst(world, f, o, safeDist)) {
      dirs.push({ kind: 'occupy', obj: o.id, pos: o.pos, priority: v * reach, assigned: 0, need: squadsNeeded(world, o.kind, strengthAt(world, f.id, o.pos, HQ.threatRadius)) });
    } else if (o.owner < 0 || world.isHostile(f.id, o.owner)) {
      const odds = (s.mine + 1) / (s.theirs + 1);
      const p = v * reach * Math.min(2, odds);
      dirs.push({ kind: 'attack', obj: o.id, pos: o.pos, priority: p, assigned: 0 });
      bias[o.id] = p;
      traceRear(world, f.id, o.id, 'skipThreat');
    }
  }
  // Normalise attack bias to 0..1 for the group planners.
  const maxB = Math.max(1, ...Object.values(bias));
  for (const k of Object.keys(bias)) bias[k] /= maxB;
  hc.attackBias = bias;
  dirs.sort((a, b) => b.priority - a.priority);
  hc.directives = dirs;
  const top = dirs.find((d) => d.kind === 'attack');
  if (top) noteDirective(world, f.id, 'attack', top.obj, attackersOf(world, f, top.obj));
  const defend = dirs.filter((d) => d.kind === 'defend').slice(0, 8);
  assignGarrisons(world, f, defend);
  // Round 3: the two most pressed garrisoned towns / cities dig a trench across the approach.
  if (homeOn()) {
    for (const d of defend.filter((x) => x.assigned > 0).slice(0, 2)) {
      const o = world.objectives.find((x) => x.id === d.obj);
      if (o && (o.kind === 'town' || o.kind === 'city')) fortifyPlace(world, f, o.pos, o.radius);
    }
  }
  assignOccupations(world, f, dirs.filter((d) => d.kind === 'occupy'));
  if (rear) dirs.push(...rearDirectives(f));
  // The UI shows the top few (all three kinds represented when present).
  hc.directives = pickShown(dirs);
  // 2.0 supreme HQ: units of dissolved fronts rejoin; AI factions set fronts and their orders (theatre.ts).
  reassignStale(world, f);
  // 2.2: the AI supreme HQ chooses its directive (the player issues one); fronts answer it in the theatre pass.
  chooseDirective(world, f);
  thinkTheatre(world, f);
}

/**
 * 5.2 graded safety: a neutral place clear of enemy ground with a few known enemies near gets a stronger detachment; in 5.1
 * one sighting within 340 m turned it into an 'attack' that sent nobody. More than a detachment's worth stays the fronts'.
 */
function sendsAgainst(world: World, f: Faction, o: Objective, safeDist: number): boolean {
  if (!TASK_AB.graded || o.owner >= 0 || enemyDistance(world, f.id, o.pos) <= safeDist) return false;
  return squadsNeeded(world, o.kind, strengthAt(world, f.id, o.pos, HQ.threatRadius)) <= CAPTURE_TASK.maxNeed;
}

/** SECURE-REAR's parties as directives (the HQ panel lists them with the other occupations). */
function rearDirectives(f: Faction): Directive[] {
  return f.command.tasks.list.flatMap((t): Directive[] => (t.kind === 'occupy' && t.owner === 'rear' && t.target && t.pos && !taskOver(t)
    ? [{ kind: 'occupy', obj: t.target, pos: t.pos, priority: t.value, assigned: t.assigned }] : []));
}

/** Units of the army groups currently aimed at `obj` (for the battle-event log only). */
function attackersOf(world: World, f: Faction, obj: string): Unit[] {
  if (world.battle.lastAttack.get(f.id) === obj) return [];
  const secs = new Set(f.fronts.filter((s) => s.targetObjective === obj).map((s) => s.id));
  if (secs.size === 0) return [];
  const out: Unit[] = [];
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && !u.fixed && secs.has(u.frontId)) out.push(u);
  return out;
}

function pickShown(dirs: Directive[]): Directive[] {
  const out: Directive[] = [];
  for (const kind of ['defend', 'attack', 'occupy'] as const) out.push(...dirs.filter((d) => d.kind === kind).slice(0, 2));
  return out.slice(0, HQ.directivesShown);
}

function freeLine(u: Unit): boolean {
  if (isCommander(u.def)) return false;
  return u.opRole === 'line' && takeable(u, 'detach') && !u.spearhead && !u.manual && !u.routing && u.behavior === 'advance' && !onDrawnLine(u) && !onScreen(u); // 6.0: a sector's screen is not drawn on (sectors.ts)
}

/** Defend directives: send the nearest line troops until the garrison outweighs the threat. */
export function assignGarrisons(world: World, f: Faction, defend: Directive[]): void {
  const mine: Unit[] = [];
  let army = 0;
  let tied = 0;
  for (const u of world.unitsOf(f.id)) {
    if (u.hp <= 0 || u.fixed || !isCombatant(u.def)) continue;
    mine.push(u);
    army += valueOf(u);
    if (u.opRole === 'garrison') tied += valueOf(u);
  }
  // Release garrisons whose town has been quiet for a while (or was lost). 5.1: a duel strips them like a finisher.
  const cut = sideRolesCut(world, f);
  const kept = new Map<string, number>();
  for (const u of mine) {
    if (u.opRole !== 'garrison' || !u.opObjective || u.opObjective.startsWith('hq:')) continue;
    const o = world.objectives.find((x) => x.id === u.opObjective);
    // Round 5: a finisher strips its garrisons to the minimum, and faster (FINISH.releaseCalmS).
    const quiet = world.time - (f.command.threatAt[u.opObjective] ?? -1e9) > (cut ? FINISH.releaseCalmS : HQ.releaseCalmSeconds);
    const n = kept.get(u.opObjective) ?? 0;
    const surplus = cut && n >= HQ.minGarrison;
    if (!o || o.owner !== f.id || quiet || surplus) {
      u.opRole = 'line';
      u.opObjective = null;
      u.opTarget = null;
      tied -= valueOf(u);
    } else kept.set(u.opObjective, n + 1);
  }
  const budget = army * (cut ? FINISH.garrisonShare : HQ.garrisonShare);
  for (const d of defend) {
    const s = strengthNear(world, f.id, d.pos, HQ.threatRadius);
    let have = 0;
    let count = 0;
    for (const u of mine) if (u.opRole === 'garrison' && u.opObjective === d.obj) { have += valueOf(u); count++; }
    const want = s.theirs * HQ.overmatch;
    const before = count;
    // 6.0: a town on the line that a manned sector holds is that sector's (thickening, the reserve and the fall-back
    // are the defender's ladder's): no garrison is taken off the line for it.
    if (sectorHolds(f, d.pos)) { d.assigned = count; continue; }
    // (a side that strips its garrisons to the minimum (`cut`: a finisher, a duel) does not send more than the minimum
    // either: it sent them up to `want`, stripped the surplus at the next think and sent them again; command lab:
    // 0.07 - 0.17 role changes per unit-minute)
    const enough = (): boolean => (cut ? count >= HQ.minGarrison : have >= want && count >= HQ.minGarrison) || tied >= budget;
    if (enough()) {
      d.assigned = count;
      continue;
    }
    // Groups in the middle of an operation (forming up, digging in, storming) keep their troops;
    // 2.1: so does a front under a binding (player) order — 2.2: except under Contract, which garrisons its towns.
    // 2.2: under the player's Defend / Fortify / Contract every front also protects the towns with economic buildings.
    const econTown = ECON_GUARD_DIRECTIVES.has(f.directive.kind) && econWorth(world, d.obj, f.id) > 0;
    const busy = new Set(f.fronts.filter((s) => (s.op !== 'frontal' && s.opPhase !== '') || (!lendsGarrisons(f, s) && !econTown)).map((s) => s.id));
    const pool = mine.filter((u) => freeLine(u) && !busy.has(u.frontId) && GARRISON_TYPES.has(u.def.id) && dist(u.pos, d.pos) < HQ.assignRadius)
      .sort((a, b) => dist(a.pos, d.pos) - dist(b.pos, d.pos));
    const sent: Unit[] = [];
    for (const u of pool) {
      if (enough()) break;
      if (!claim(u, 'detach')) continue;
      sent.push(u);
      u.opRole = 'garrison';
      u.opObjective = d.obj;
      u.opTarget = null;
      have += valueOf(u);
      tied += valueOf(u);
      count++;
    }
    if (before === 0 && count > 0) {
      world.note(f.id, 'log.hqDefend', { point: d.obj, n: count }, 'info');
      noteDirective(world, f.id, 'defend', d.obj, sent);
    }
    d.assigned = count;
  }
}

/** Occupy directives: small infantry detachments take open settlements behind the lines. */
function assignOccupations(world: World, f: Faction, occupy: Directive[]): void {
  // Round 7 (lead decision, wars must end): a finisher sends no occupation detachments; those out return to the line (and the storm).
  // 5.1: except the duel leader, which sweeps the trailer's empty land (duelSweep.ts).
  const sweep = sweeping(world, f);
  const board = f.command.tasks;
  if (TASK_AB.tasks) reviewDetachments(world, f);
  if (f.command.finisher && !sweep) {
    for (const u of world.unitsOf(f.id)) {
      if (u.hp <= 0 || u.opRole !== 'occupy' || rearSquad(f, u)) continue;
      leaveTask(f, u, 'recalled');
      u.opRole = 'line';
      u.opObjective = null;
      u.opTarget = null;
    }
    for (const d of occupy) { d.assigned = 0; traceRear(world, f.id, d.obj, 'finisher'); }
    return;
  }
  const active = new Map<string, number>();
  const pool: Unit[] = [];
  // 2.1: no detachments from a front under a binding (player) order.
  const bound = new Set(f.fronts.filter(boundOrder).map((s) => s.id));
  for (const u of world.unitsOf(f.id)) {
    if (u.hp <= 0 || u.fixed) continue;
    if (rearSquad(f, u)) continue; // 5.2: outside every cap here
    if (u.opRole === 'occupy' && u.opObjective) active.set(u.opObjective, (active.get(u.opObjective) ?? 0) + 1);
    else if (freeLine(u) && OCCUPY_TYPES.has(u.def.id) && !bound.has(u.frontId) && !(sweep && inStormWave(world, f, u))) pool.push(u);
  }
  let detachments = active.size;
  for (const d of occupy) d.assigned = active.get(d.obj) ?? 0;
  // Adaptive: nearest places first (fixed-time detachments marching far tended to expire).
  const open = sweep ? occupy.filter((d) => world.objectives.some((o) => o.id === d.obj && sweepTarget(world, f, o))) : occupy;
  const order = adaptive() ? byReach(open, pool) : open;
  // Round 2: more detachments for a bigger idle pool and a needier economy (was a flat 3 × 3).
  // 3.0: the doctrine's occupation eagerness (builder takes every free town; maneuver after the battle).
  const maxDetachments = sweep ? SWEEP.maxDetachments : f.command.finisher ? FINISH.occupyDetachments : sideRolesCut(world, f) ? ENDGAME_ROLES.occupyDetachments : Math.round(occupyWeight(world, f) * (eagerOn()
    ? Math.min(EAGER.occupyCap, EAGER.occupyBase + Math.floor((pool.length / EAGER.occupyPerUnits) * (0.5 + f.command.need)))
    : HQ.occupyMaxDetachments));
  for (const d of order) {
    if (detachments >= maxDetachments) {
      if (REAR_TRACE.on) for (const x of order.slice(order.indexOf(d))) traceRear(world, f.id, x.obj, active.has(x.obj) ? 'working' : 'skipCap');
      break;
    }
    if (active.has(d.obj)) {
      traceRear(world, f.id, d.obj, 'working');
      d.assigned = active.get(d.obj) ?? 0;
      if (TASK_AB.tasks) topUp(f, d, pool);
      continue;
    }
    if (TASK_AB.tasks && taskRests(board, d.obj, world.time)) continue;
    const size = Math.max(eagerOn() ? occupySizeFor(world, f.id, d) : HQ.occupySize, d.need ?? 0);
    const near = pool.filter((u) => u.opRole === 'line' && dist(u.pos, d.pos) < HQ.occupyRange).sort((a, b) => dist(a.pos, d.pos) - dist(b.pos, d.pos)).slice(0, size);
    if (near.filter((u) => u.def.kind === 'infantry').length === 0) {
      traceRear(world, f.id, d.obj, pool.some((u) => u.opRole === 'line') ? 'skipRange' : 'skipPool');
      continue;
    }
    traceRear(world, f.id, d.obj, 'issued');
    const task = TASK_AB.tasks ? openTask(board, { kind: 'occupy', target: d.obj, pos: d.pos, value: d.priority, need: size, owner: 'hq' }, world.time) : null;
    if (task) {
      task.assigned = near.length;
      setTask(task, 'enRoute');
    }
    for (const u of near) {
      if (!claim(u, 'detach')) continue;
      if (task) joinTask(task, u);
      u.opRole = 'occupy';
      u.opObjective = d.obj;
      u.opTarget = null;
      u.opUntil = world.time + (adaptive() ? ADAPT.occupyBaseS + (dist(u.pos, d.pos) * ADAPT.occupySecondsPerM) / moveScale(world) : 240) + (eagerOn() ? EAGER.occupyExtraS : 0);
    }
    d.assigned = near.length;
    detachments++;
    world.note(f.id, 'log.hqOccupy', { point: d.obj, n: near.length }, 'info');
    noteDirective(world, f.id, 'occupy', d.obj, near);
  }
}

/** 5.2: the running detachments under the capture contract (captureTask.ts): done, short, stuck or outmatched. */
function reviewDetachments(world: World, f: Faction): void {
  const squads = taskSquads(world.unitsOf(f.id), f.command.tasks);
  for (const t of f.command.tasks.list) if (t.kind === 'occupy' && t.owner === 'hq' && !taskOver(t)) {
    reviewCapture(world, f, t, squads.get(t.id) ?? []);
    // An ordinary detachment that is gone is not raised again on the spot: the place goes back into the ranking.
    if (!taskOver(t) && t.assigned === 0) closeTask(t, [], 'failed', t.reason || 'lost', world.time);
  }
}

/** Losses of a running detachment made good from the free squads near its place. */
function topUp(f: Faction, d: Directive, pool: readonly Unit[]): void {
  const t = liveTask(f.command.tasks, d.obj);
  if (!t || t.assigned >= t.need) return;
  const near = pool.filter((u) => u.opRole === 'line' && dist(u.pos, d.pos) < HQ.occupyRange).sort((a, b) => dist(a.pos, d.pos) - dist(b.pos, d.pos)).slice(0, t.need - t.assigned);
  for (const u of near) joinTask(t, u);
  t.assigned += near.length;
  d.assigned = t.assigned;
}

/** Detachment size by place: a pair for villages / points well behind the line, 3 near it and for towns, 4 for cities. */
function occupySizeFor(world: World, f: number, d: Directive): number {
  const kind = world.objectives.find((o) => o.id === d.obj)?.kind;
  if (kind === 'city') return 4;
  return kind === 'town' || enemyDistance(world, f, d.pos) < 400 ? 3 : 2;
}

/** Occupy directives sorted by value ÷ (1 + distance from the nearest free detachment / 600 m). */
function byReach(occupy: Directive[], pool: Unit[]): Directive[] {
  const scored = occupy.map((d) => {
    let best = Infinity;
    for (const u of pool) best = Math.min(best, dist(u.pos, d.pos));
    return { d, s: d.priority / (1 + best / 600) };
  });
  return scored.sort((a, b) => b.s - a.s).map((x) => x.d);
}

/** Garrison post: a ring around the settlement centre, facing the threat; fight anything close. */
export function thinkGarrison(world: World, u: Unit): boolean {
  if (u.opObjective?.startsWith('hq:')) return thinkHomeGuard(world, u);
  const o = world.objectives.find((x) => x.id === u.opObjective);
  if (!o) {
    u.opRole = 'line';
    return false;
  }
  if (!u.opTarget) {
    const foe = threatBearing(world, u.owner, o.pos);
    // 5.1 crowding round 5 (garrisonPosts.ts): posts dealt at the class gap across the settlement and its
    // edge, crews (MG / AT) on the edge ring first, on their own nav grid (crewai.navPost).
    // 5.1 (TACTICS): spread from the squads already standing or heading there (formation.spreadPoint;
    // half gaps on town ground) so a garrison covers the settlement, not one point. The finished spot is
    // checked against the mates' posts inside garrisonPost (a spread slot is not dealt twice).
    const finish = (p: V2): V2 => {
      const post = stormOn() ? navPost(world, u, p) : world.terrain.freeNear(p, 30);
      return TACTICS_AB.on ? spreadPoint(world, u, post, foe) : post;
    };
    u.opTarget = garrisonPost(world, u, o, foe, finish);
  }
  // Counter-attack enemies inside the town; otherwise man the post.
  let foeUnit: Unit | null = null;
  let bd = o.radius + 120;
  for (const e of world.spatial.queryOwners(o.pos.x, o.pos.z, bd, hostileMask(world, u.owner))) {
    if (e.hp <= 0 || !world.knows(u.owner, e)) continue;
    const d = dist(e.pos, o.pos);
    if (d < bd) {
      bd = d;
      foeUnit = e;
    }
  }
  // Round 4: crews do not charge into the town; they fight from their post (AT guns walked 20 % of garrison time).
  if (foeUnit && bd < o.radius + 40 && !(stormOn() && u.def.kind === 'crew') && garrisonCharges(world, u, foeUnit.pos)) moveTo(world, u, foeUnit.pos);
  else if (homeOn() && u.def.kind === 'infantry' && (!foeUnit || bd > 150) && digPlaceWork(world, u, o.pos, o.radius)) return true;
  else if (dist(u.pos, u.opTarget) > 12) moveTo(world, u, u.opTarget);
  else if (u.def.kind === 'infantry' && fortifyPost(world, u, o.pos)) return true;
  else stop(u);
  selectTarget(world, u, foeUnit ? foeUnit.pos : null);
  u.status = 'status.garrison';
  return true;
}

/** 筑垒防守: a garrison squad at its post stacks a sandbag barricade facing outward. */
/** Round 3: the garrison digs the place's approach trench (homeguard.fortifyPlace) before manning its post. */
function digPlaceWork(world: World, u: Unit, centre: V2, radius: number): boolean {
  if (u.moraleState !== 'normal') return false;
  const work = openWork(world, u.owner, centre, radius + 80);
  if (!work || work.kind !== 'trench') return false;
  selectTarget(world, u, null);
  u.status = 'status.digging';
  return dig(u, work, (p) => moveTo(world, u, p), () => stop(u));
}

export function fortifyPost(world: World, u: Unit, centre: V2): boolean {
  const post = u.opTarget;
  if (!post) return false;
  let work = openWork(world, u.owner, post, 14);
  if (!work) {
    const near = world.forts.some((x) => x.owner === u.owner && x.hp > 0 && (x.kind === 'sandbag' || x.kind === 'trench') && dist(x.pos, post) < 14);
    if (near) return false;
    work = startLine(world, world.factions[u.owner], 'sandbag', post, headingTo(centre, post));
    if (!work) return false;
  }
  selectTarget(world, u, null);
  u.status = 'status.fortifying';
  return dig(u, work, (p) => moveTo(world, u, p), () => stop(u));
}

/** Occupation detachment: march in, take the place, then rejoin the army group. */
export function thinkOccupy(world: World, u: Unit): boolean {
  const o = world.objectives.find((x) => x.id === u.opObjective);
  // 5.2: a task's squad has no clock of its own; the HQ looks at the task (captureTask.ts).
  const task = taskOf(world.factions[u.owner], u);
  const done = !o || o.owner === u.owner || (task ? taskOver(task) : world.time > u.opUntil) || (o.owner >= 0 && !world.isHostile(u.owner, o.owner));
  if (done || !o) {
    if (o && world.time > u.opUntil && o.owner !== u.owner && !task) traceSquad(world, u, dist(u.pos, o.pos) > o.radius && !u.moving ? 'outside' : 'expired');
    u.taskId = undefined;
    u.opRole = 'line';
    u.opObjective = null;
    u.opTarget = null;
    return false;
  }
  if (!u.opTarget) {
    // 5.2: a point of its own inside the capture circle that it can reach (captureStand.ts); 5.1: one unchecked point for all.
    const stand = TASK_AB.capture ? dealStand(world, u, o) : world.terrain.freeNear(o.pos, 30);
    if (!stand) {
      refuseTask(world, u);
      return false;
    }
    u.opTarget = { ...stand };
  }
  if (dist(u.pos, u.opTarget) > CAPTURE_STAND.arriveM) moveTo(world, u, u.opTarget, false, TASK_AB.capture ? { withinM: CAPTURE_STAND.slackM } : undefined);
  else stop(u);
  selectTarget(world, u, null);
  u.status = 'status.occupy';
  return true;
}

/** Bearing from `at` toward the nearest known enemy mass (falls back to away from our HQ). */
function threatBearing(world: World, f: number, at: V2): number {
  let sx = 0;
  let sz = 0;
  let n = 0;
  for (const e of world.spatial.queryOwners(at.x, at.z, 600, hostileMask(world, f))) {
    if (e.hp <= 0 || !world.knows(f, e)) continue;
    sx += e.pos.x;
    sz += e.pos.z;
    n++;
  }
  if (n > 0) return headingTo(at, { x: sx / n, z: sz / n });
  return headingTo(world.hqPos(f), at);
}
