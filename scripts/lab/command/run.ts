import { pocketsOf } from '../../../src/sim/supplyField';
import { SECTOR_COUNT } from '../../../src/sim/sectorTable';
import { FIRE_COUNT, resetFireCount } from '../../../src/sim/fireTable';
import { OWN_COUNT } from '../../../src/sim/unitIntent';
import { FOCUS_AB } from '../../../src/sim/warFocus';
import { isCommander } from '../../../src/sim/formulas';
import { supplyVerdict } from '../../../src/sim/supplyState';
import { placeOwner, stockCap, totalStock } from '../../../src/sim/settlements';
import { taskOver, type Task } from '../../../src/sim/tasks';
import { writeSync } from 'node:fs';
import type { GameData } from '../../../src/data/types';
import { frontById } from '../../../src/sim/frontref';
import { updateHeight } from '../../../src/sim/movement';
import { openPincer, openSingle, splitArms } from '../../../src/sim/sectorAxis';
import { attackForce, frontCoverage, sectorsOf } from '../../../src/sim/sectors';
import { fillRounds } from '../../../src/sim/rounds';
import { step, type Match } from '../../../src/sim/sim';
import type { Faction, Unit } from '../../../src/sim/types';
import type { V2 } from '../../../src/sim/vec';
import type { World } from '../../../src/sim/world';
import { FiresMeter, type Fires } from '../core/fires';
import type { WarRecord } from '../record/record';
import { WarRecorder } from '../record/recorder';
import { CMD_MAP, makeArena } from './arena';
import { ENVELOP_STAT } from '../../../src/sim/envelop';
import { countOf, type Army, type Order, type Scenario } from './scenario';

/** Per side [faction 0, faction 1]. */
type Pair = readonly [number, number];

/** What one run of a command scenario gave. "End" values are means over the last CMD.endS seconds of the run. */
export interface CmdResult {
  readonly units: Pair;
  readonly lost: Pair;
  /** The lab's own measure over the whole CMD_MAP.lineM: share of the contact line (contactLine below) with an own combat unit within CMD.coverM, at the end, and its lowest value after CMD.settleS. */
  readonly coverEnd: Pair;
  readonly coverMin: Pair;
  /** The sim's own measure (sectors.ts frontCoverage: share of the side's front length, as the HQ cuts it, with an own combat unit within SECTORS.coverRadiusM): at the end and its lowest value after CMD.settleS. */
  readonly simCoverEnd: Pair;
  readonly simCoverMin: Pair;
  /** The side's sectors at the end, and those of them without their screen (state unmanned or thin). */
  readonly sectors: Pair;
  readonly sectorsOpen: Pair;
  /** Longest stretch of the contact line without such a unit (m), at the end. */
  readonly gapEnd: Pair;
  /** Share of the line's length (z) with an own combat unit level with it (within CMD.coverM along the line) and not more than CMD.depthM behind the contact line. */
  readonly frontageEnd: Pair;
  /** Share of a side's combat units within CMD.blobM of its densest point, at the end. */
  readonly blobEnd: Pair;
  /** First game second at which the side's cover reached CMD.coverGoal (the run's length when it never did). */
  readonly coverS: Pair;
  /** Changes of front, task, role or directive place per unit per minute; and moves of a unit's formation slot by more than CMD.slotJumpM per unit per minute. */
  readonly reassign: Pair;
  readonly slotJumps: Pair;
  /**
   * Shares of the armed mobile units' time (sampled once a second): attacking (in a party — axis, counter-stroke, shoulder,
   * arrow, crossing — or free in a front that pushes), at the capital (home guard / garrison role), and idle (no mission
   * through the door, no garrison or occupation role, in a front that does not push).
   */
  /** The largest sealed pocket of this side's troops (armed units), when one of 3+ was first sealed (s), and what its HQ did: rings stood, break-outs ordered, relief operations opened (both sides' count), prisoners lost. */
  readonly pocketMax: Pair;
  readonly pocketSealedS: Pair;
  readonly pocketRings: number;
  readonly pocketBreakouts: number;
  readonly reliefs: number;
  readonly prisoners: Pair;
  /** Operations of the HQs' own opened over the run (both sides): main efforts (axes + pincers), holding attacks, probes. */
  readonly mainsOpened: number;
  readonly holdingsOpened: number;
  readonly probesOpened: number;
  /** 6.0 stage E (both sides): fire missions opened and rounds fired by kind, and the mean time a ready main effort waited for its preparation (s). */
  readonly fireOpened: Readonly<Record<string, number>>;
  readonly fireRounds: Readonly<Record<string, number>>;
  readonly fireRefused: Readonly<Record<string, number>>;
  readonly prepHoldS: number;
  readonly attackShare: Pair;
  readonly guardShare: Pair;
  readonly idleShare: Pair;
  /** Units standing at the end: not moved CMD.stuckMoveM in CMD.stuckS s, more than CMD.stuckSlotM from their slot, not in a fight. */
  readonly stuck: Pair;
  /** Places taken from the other side or from nobody, at the end. */
  readonly captured: Pair;
  /** How far the other side's third most forward unit came over the middle line into this side's ground (m): the most, and at the end. */
  readonly penMax: Pair;
  readonly penEnd: Pair;
  /** The same penetration into this side's ground 120 s and 180 s into the run (pace, where the end figure saturates). */
  readonly pen120: Pair;
  readonly pen180: Pair;
  /** When this side first held a place that was not its own (s; NaN: never), and how many it held at 180 s. */
  readonly takenS: Pair;
  readonly taken180: Pair;
  /** The grand envelopment (envelop.ts) of this side: opened, sealed at s (NaN: never), enemy units known inside when sealed (the most), inside at the end, how it ended (the last phase seen), and the planner's cost (ms a plan, mean; pairs looked at). */
  readonly envOpened: Pair;
  readonly envSealedS: Pair;
  readonly envTrapped: Pair;
  readonly envLeft: Pair;
  readonly envPhase: [string, string];
  readonly envPlanMs: number;
  /** Units this side lost beyond the middle line (an attacker's losses in the pocket). */
  readonly lostOver: Pair;
  /** Enemy combat units behind this side's sector lines at the end; sealed: none to speak of (<= CMD.sealUnits) and no sector open. */
  readonly behindEnd: Pair;
  readonly sealed: Pair;
  /** The defender's ladder of this side: first threat confirmed at s, seconds from then until its operational reserve fired, counter-attacks opened / from both sides / that reached their objective, fronts withdrawn, pincers seen, salients withdrawn. */
  readonly threatS: Pair;
  readonly reserveS: Pair;
  readonly counters: Pair;
  readonly counterPincers: Pair;
  readonly countersDone: Pair;
  readonly trades: Pair;
  readonly pincersSeen: Pair;
  readonly withdrawals: Pair;
  /** This side's pincer: closed at s (NaN: never); enemy units inside the triangle tails-junction when it closed (caught), and those that were inside when it started and had left it alive by then (escaped). */
  readonly closedS: Pair;
  readonly caught: Pair;
  readonly escaped: Pair;
  /** Fronts of the side at the end. */
  readonly fronts: Pair;
  /** Units off the map or at a not-a-number place at any time (must be 0). */
  readonly offMap: number;
  /** 6.0 stage D (realSupply scenarios): seconds an axis task of any side was blocked by supply (culminated / noSupply / cutOff), and axis tasks the HQ ended while so blocked. */
  readonly supplyBlockedS: number;
  readonly supplyRecalled: number;
  /** 6.0 stage D (production scenarios), mean of the two sides: M income per minute at the end, M paid for supply per minute over the run, units produced, and the mean ammunition of the armed mobile units over the second half. */
  readonly incomeM: number;
  readonly supplyPerMin: number;
  readonly produced: number;
  readonly meanAmmo: number;
  readonly stockEnd: number;
  readonly treasuryM: number;
  /** Kills by arm and the guns' time (scenario key `fires`). */
  readonly fires: Fires | null;
  /** What the war recorder kept (scenario key `record`, or --record). */
  readonly record: WarRecord | null;
  /** Game seconds run (shorter than the scenario's when a capital fell). */
  readonly ranS: number;
}

/**
 * The run is sim.step itself: HQ, theatre and front planners, unit AI, fire, capture. Frozen so that the result is
 * about command only: nothing is produced (every unit type paused), both treasuries are put back every second, and
 * every unit's ammunition is put back to full every second (no convoys are needed and none are on the map).
 */
export const CMD = { coverM: 125, depthM: 400, blobM: 150, sampleS: 5, endS: 30, settleS: 60, coverGoal: 0.6, slotJumpM: 60, stuckS: 30, stuckMoveM: 5, stuckSlotM: 60, blobGapM: 9, lineMinGapM: 4, sealUnits: 2, behindM: 60 } as const;

const combat = (u: Unit): boolean => u.hp > 0 && !u.fixed && u.primary !== null && u.def.id !== 'supply_truck';

/** The front a new unit joins: the one furthest below its share (as production does). */
function joinFront(f: Faction, counts: Map<number, number>, total: number): number {
  let best = f.mainFront;
  let bd = -Infinity;
  for (const s of f.fronts) {
    const d = s.share - (counts.get(s.id) ?? 0) / Math.max(1, total);
    if (d > bd) { bd = d; best = s.id; }
  }
  counts.set(best, (counts.get(best) ?? 0) + 1);
  return best;
}

const passiveUnits = new Set<Unit>();
/**
 * LAB_ARM_TRACE=1: the main effort of West (its largest live axis that is neither a shoulder nor a holding attack),
 * squad by squad, once a second: what each squad does (status, combat state, moving, fired in the last 3 s, morale,
 * on its slot or not), summed per task state and party mode; every 20 s the body's and the party front's distance to
 * the objective, how many squads fired in the window, and the spread of the body along and across its way.
 */
const armAcc: { shares: Map<string, Map<string, number>>; owners: Map<string, number[]>; fronts: Map<string, number>; fired: Set<number>; lines: string[]; id: number } = { shares: new Map(), owners: new Map(), fronts: new Map(), fired: new Set(), lines: [], id: -1 };
function armTrace(w: World, t: number, last: boolean): void {
  const f = w.factions[0];
  // Every infantry squad of West, by who owns it: the share of its time it moves, and of that the share with no enemy within 400 m (marching, not fighting).
  for (const u of w.unitsOf(0)) {
    if (u.hp <= 0 || u.def.kind !== 'infantry') continue;
    const k = u.routing ? 'routing' : u.intent?.owner ?? 'front';
    const a = armAcc.owners.get(k) ?? armAcc.owners.set(k, [0, 0, 0, 0]).get(k)!;
    a[0]++;
    if (u.moving) { a[1]++; if (!w.spatial.queryOwners(u.pos.x, u.pos.z, 400, 1 << 1).some((e) => e.hp > 0)) a[2]++; }
    if (w.time - u.lastFiredAt <= 3) a[3]++;
    if (k === 'front' && process.env.LAB_ARM_FRONT) {
      const fr = f.fronts.find((x) => x.id === u.frontId);
      const sl = fr?.slots[u.id];
      const key = `${fr ? `${fr.mode}/${fr.reason.replace('reason.', '')}` : 'nofront'} ${u.status.replace('status.', '')} slot ${!sl ? 'none' : Math.hypot(sl.x - u.pos.x, sl.z - u.pos.z) > 150 ? '>150' : Math.hypot(sl.x - u.pos.x, sl.z - u.pos.z) > 45 ? '45-150' : 'on'} ${u.moving ? 'mv' : 'still'} role ${u.opRole}${u.taskId !== undefined ? ' task' : ''}`;
      armAcc.fronts.set(key, (armAcc.fronts.get(key) ?? 0) + 1);
    }
  }
  const tasks = f.command.tasks.list.filter((x) => x.kind === 'axis' && !taskOver(x) && x.shoulderOf === undefined && !x.holding && x.party && x.pocketId === undefined);
  const task = tasks.find((x) => x.id === armAcc.id) ?? tasks.sort((p, q) => q.assigned - p.assigned)[0];
  if (task && task.party && task.axis) {
    armAcc.id = task.id;
    const s = task.party;
    const obj = task.axis[task.axis.length - 1];
    const us = (task.force ?? []).map((id) => w.unitAlive(id)).filter((u): u is Unit => !!u);
    const phase = `${task.state}${task.state === 'forming' ? '' : `/${s.mode}`}${(task.holds ?? []).length > 0 ? `[${task.holds!.join('+')}]` : ''}`;
    const acc = armAcc.shares.get(phase) ?? armAcc.shares.set(phase, new Map()).get(phase)!;
    const add = (k: string): void => { acc.set(k, (acc.get(k) ?? 0) + 1); };
    for (const u of us) {
      const slot = s.slots[u.id];
      const off = slot ? Math.hypot(u.pos.x - slot.x, u.pos.z - slot.z) : -1;
      const fired = w.time - u.lastFiredAt <= 3;
      if (fired) armAcc.fired.add(u.id);
      add('n');
      add(`status:${u.status.replace('status.', '')}`);
      add(`combat:${u.combat ?? '-'}`);
      add(`morale:${u.moraleState}`);
      add(u.moving ? 'moving' : fired ? 'still+firing' : off > 45 ? 'still, off slot, not firing' : 'still, on slot, not firing');
      add(`slot:${off < 0 ? 'none' : off <= 45 ? 'on' : off <= 150 ? '45-150' : '>150'}`);
      add(`target:${u.targetId !== null ? 'yes' : 'no'}`);
      add(`intent:${u.intent?.stance ?? '-'}/${u.intent?.mayHalt ?? '-'}`);
    }
    if (process.env.LAB_ARM_SQUADS && Math.round(t) % 5 === 0 && task.state !== 'forming') {
      const tail = task.axis[0];
      const L = Math.max(1, Math.hypot(obj.x - tail.x, obj.z - tail.z));
      const al = (p: V2): number => Math.round(((p.x - tail.x) * (obj.x - tail.x) + (p.z - tail.z) * (obj.z - tail.z)) / L);
      const ids = (task.force ?? []).slice(0, 40).filter((_, i) => i % 7 === 0);
      armAcc.lines.push(`sq t=${Math.round(t)} front ${al(s.front)} | ` + ids.map((id) => { const u = w.unitAlive(id); if (!u) return `${id}:dead`; const sl = s.slots[u.id]; return `${id}:${u.def.id.slice(0, 3)} at ${al(u.pos)} slot ${sl ? al(sl) : '-'} ${u.status.replace('status.', '')}/${u.combat ?? '-'}${u.moving ? ' mv' : ''}${w.time - u.lastFiredAt <= 3 ? ' F' : ''} hp${Math.round((u.hp / u.def.maxHp) * 100)} m${Math.round(u.morale)}`; }).join(' | '));
    }
    if (Math.round(t) % 20 === 0 && us.length > 0) {
      const c = { x: us.reduce((a, u) => a + u.pos.x, 0) / us.length, z: us.reduce((a, u) => a + u.pos.z, 0) / us.length };
      const len = Math.max(1, Math.hypot(obj.x - c.x, obj.z - c.z));
      const dx = (obj.x - c.x) / len;
      const dz = (obj.z - c.z) / len;
      const along = us.map((u) => (u.pos.x - c.x) * dx + (u.pos.z - c.z) * dz);
      const across = us.map((u) => (u.pos.x - c.x) * dz - (u.pos.z - c.z) * dx);
      const sp = (a: number[]): string => `${Math.round(Math.min(...a))}..${Math.round(Math.max(...a))}`;
      armAcc.lines.push(`arm t=${Math.round(t)} #${task.id} ${phase} ${us.length}u body->obj ${Math.round(len)} front->obj ${Math.round(Math.hypot(obj.x - s.front.x, obj.z - s.front.z))} fired in 20s ${armAcc.fired.size} along ${sp(along)} across ${sp(across)} reason ${s.reason.replace('reason.', '')}`);
      armAcc.fired.clear();
    }
  }
  if (last) {
    for (const l of armAcc.lines) writeSync(2, `${l}\n`);
    for (const [phase, acc] of armAcc.shares) {
      const n = acc.get('n') ?? 1;
      writeSync(2, `arm ${phase} (${n} squad-seconds): ${[...acc].filter(([k]) => k !== 'n').sort((p, q) => p[0].localeCompare(q[0])).map(([k, v]) => `${k} ${Math.round((v / n) * 100)}`).join(', ')}\n`);
    }
    const all = [...armAcc.owners.values()].reduce((n, a) => n + a[0], 0);
    writeSync(2, `infantry by owner (share of squad-time | moving % | of it with no enemy within 400 m % | firing %): ${[...armAcc.owners].sort((p, q) => q[1][0] - p[1][0]).map(([k, a]) => `${k} ${Math.round((a[0] / all) * 100)} | ${Math.round((a[1] / a[0]) * 100)} | ${Math.round((a[2] / Math.max(1, a[1])) * 100)} | ${Math.round((a[3] / a[0]) * 100)}`).join('; ')}\n`);
    if (armAcc.fronts.size > 0) writeSync(2, `front-owned infantry: ${[...armAcc.fronts].sort((p, q) => q[1] - p[1]).slice(0, 14).map(([k, v]) => `${k} = ${v}`).join('; ')}\n`);
    armAcc.fronts.clear();
    armAcc.owners.clear();
    armAcc.shares.clear(); armAcc.lines = []; armAcc.fired.clear(); armAcc.id = -1;
  }
}

function placeArmy(m: Match, a: Army, counts: Map<number, number>): void {
  const w = m.world;
  const c = CMD_MAP.centre;
  const ids = Object.entries(a.units).flatMap(([id, n]) => Array.from({ length: n }, () => id));
  const n = countOf(a);
  const gap = Math.max(CMD.lineMinGapM, a.lengthM / n);
  ids.forEach((id, i) => {
    // blob: a sunflower disc, CMD.blobGapM between neighbours. line: one rank along z.
    const r = CMD.blobGapM * Math.sqrt(i + 0.5);
    const th = i * 2.399963;
    const off = a.shape === 'blob' ? { x: Math.cos(th) * r, z: Math.sin(th) * r } : { x: 0, z: (i - (n - 1) / 2) * gap };
    const jit = (): number => w.rngScatter.range(-1.5, 1.5);
    const p: V2 = { x: c.x + a.at.x + off.x + jit(), z: c.z + a.at.z + off.z + jit() };
    const f = w.factions[a.side];
    const u = w.spawnUnit(a.side, id, p, joinFront(f, counts, [...counts.values()].reduce((x, y) => x + y, 0)));
    updateHeight(w, u);
    // "Hold here": a standing direct order (the player's hold); runCommand lifts it when the body is in a sealed pocket.
    if (a.passive) { u.manual = { type: 'hold', pos: { ...u.pos } }; passiveUnits.add(u); }
  });
}

/** Whose ground a cell is: the control field where it is decided, else the side whose nearest place (capital, settlement) is nearer. */
function contactLine(m: Match): V2[] {
  const w = m.world;
  const { owner, nx, nz, cell } = m.front;
  const held = [...w.factions.map((f) => ({ p: w.hqPos(f.id), o: f.id })), ...w.objectives.filter((o) => o.owner >= 0).map((o) => ({ p: o.pos, o: o.owner }))];
  const z0 = CMD_MAP.centre.z - CMD_MAP.lineM / 2;
  const z1 = CMD_MAP.centre.z + CMD_MAP.lineM / 2;
  const out: V2[] = [];
  const side = new Int8Array(nx);
  for (let j = 0; j < nz; j++) {
    const z = (j + 0.5) * cell;
    if (z < z0 || z > z1) continue;
    for (let i = 0; i < nx; i++) {
      let o = owner[j * nx + i];
      if (o !== 0 && o !== 1) {
        const x = (i + 0.5) * cell;
        let bd = Infinity;
        for (const h of held) { const d = (h.p.x - x) ** 2 + (h.p.z - z) ** 2; if (d < bd) { bd = d; o = h.o; } }
      }
      side[i] = o;
    }
    // Faction 0 lies west: the line is where "0 west of it, 1 east of it" fits the row best.
    let ones = 0;
    for (let i = 0; i < nx; i++) if (side[i] === 1) ones++;
    let score = ones;
    let best = score;
    let k = 0;
    for (let i = 0; i < nx; i++) {
      score += side[i] === 0 ? 1 : side[i] === 1 ? -1 : 0;
      if (score > best) { best = score; k = i + 1; }
    }
    out.push({ x: k * cell, z });
  }
  return out;
}

interface Sample { cover: number; gap: number; frontage: number; blob: number; sim: number }

function sample(m: Match, f: number, line: readonly V2[]): Sample {
  const us = m.world.unitsOf(f).filter(combat);
  const cell = m.front.cell;
  const r2 = CMD.coverM ** 2;
  let covered = 0;
  let level = 0;
  let run = 0;
  let gap = 0;
  const fwd = f === 0 ? 1 : -1;
  for (const p of line) {
    let c = false;
    let l = false;
    for (const u of us) {
      const dx = u.pos.x - p.x;
      const dz = u.pos.z - p.z;
      if (dx * dx + dz * dz <= r2) { c = true; l = true; break; }
      if (Math.abs(dz) <= CMD.coverM && -dx * fwd <= CMD.depthM) l = true;
    }
    if (c) { covered++; run = 0; } else { run++; gap = Math.max(gap, run); }
    if (l) level++;
  }
  let dense = 0;
  const b2 = CMD.blobM ** 2;
  for (const u of us) {
    let n = 0;
    for (const v of us) if ((u.pos.x - v.pos.x) ** 2 + (u.pos.z - v.pos.z) ** 2 <= b2) n++;
    dense = Math.max(dense, n);
  }
  const n = Math.max(1, line.length);
  return { cover: covered / n, gap: gap * cell, frontage: level / n, blob: us.length ? dense / us.length : NaN, sim: frontCoverage(m.world, f) };
}

/** LAB_CMD_DEBUG=1: one line per side at the end of a run: the HQ's directive and mood, and every front's order, posture, mode, reason and units. */
function hqLine(w: World, f: Faction): string {
  const c = f.command;
  const fronts = f.fronts.map((s) => `${s.id}:${s.order.kind}/${s.posture}/${s.mode}/${s.reason.replace('reason.', '')}/${w.unitsOf(f.id).filter((u) => u.hp > 0 && u.frontId === s.id).length}u`).join(' ');
  return `HQ ${f.id}: directive ${f.directive.kind}, aggression ${c.aggression.toFixed(2)}, need ${c.need.toFixed(2)}, home threat ${c.homeThreat.level.toFixed(2)} (active ${c.homeThreat.active}); fronts ${fronts}; directives ${c.directives.map((d) => `${d.kind}:${d.obj}`).join(',')}\n`;
}

/** LAB_CMD_DEBUG=1: every 20 s, one line per side: its operations, axis tasks and their parties, its reserves and threats. */
function opsLine(w: World, f: Faction, t: number): string {
  const c = CMD_MAP.centre;
  const at = (p: V2 | null | undefined): string => (p ? `(${Math.round(p.x - c.x)},${Math.round(p.z - c.z)})` : '-');
  const axes = f.command.tasks.list.filter((x) => x.kind === 'axis').map((x) => {
    const s = x.party;
    const us = (x.force ?? []).map((id) => w.unitAlive(id)).filter((u): u is Unit => !!u);
    const cx = us.reduce((a, u) => a + u.pos.x, 0) / Math.max(1, us.length);
    const cz = us.reduce((a, u) => a + u.pos.z, 0) / Math.max(1, us.length);
    return `#${x.id}${x.mission === 'counter' ? 'C' : ''}:${x.state}${x.reason ? `/${x.reason}` : ''} ${us.length}u at ${at({ x: cx, z: cz })} -> ${at(x.pos)}${s ? ` party ${s.posture}/${s.mode}/${s.reason.replace('reason.', '')} front ${at(s.front)}` : ''}`;
  });
  const d = f.command.defence;
  const res = (d?.reserves ?? []).map((r) => `R${r.frontId}:${r.state}/${r.units.length}u`).join(' ');
  const thr = (d?.threats ?? []).filter((x) => x.confirmedAt > 0).map((x) => `T${x.id}:L${x.level}${x.contact ? 'c' : ''} ${x.units}u s${Math.round(x.strength)}:own${Math.round(x.own)}:all${Math.round(x.ownAll)} sec${x.sectors.length} pocket ${x.pocket.length} depth ${Math.round(x.depthM)}`).join(' ');
  const ops = (f.command.sectors?.ops ?? []).map((o) => `${o.kind}:${o.state}${o.ring ? `:${o.phase}:in${o.trapped}/${o.trapped0}` : ''}`).join(' ');
  // Units on the enemy's half that no mission sent there: who are they and where is their front's line?
  const over = w.unitsOf(f.id).filter((u) => u.hp > 0 && !u.intent && u.primary !== null && (f.id === 0 ? 1 : -1) * (u.pos.x - CMD_MAP.centre.x) > 40);
  const o0 = over[0];
  const of0 = o0 ? f.fronts.find((x) => x.id === o0.frontId) : undefined;
  const overS = o0 ? ` over ${over.length} [${o0.def.id} ${o0.opRole} ${o0.behavior} ${o0.status} sp=${!!o0.spearhead} man=${!!o0.manual} front ${of0 ? `${of0.order.kind}/${of0.posture}/${of0.mode}/${of0.reason} line (${Math.round(of0.front.x - CMD_MAP.centre.x)},${Math.round(of0.front.z - CMD_MAP.centre.z)}) slot ${of0.slots[o0.id] ? Math.round(of0.slots[o0.id].x - CMD_MAP.centre.x) : '-'}` : '?'}]` : '';
  const pk = pocketsOf(w, f.id, true).map((p) => `${p.sealed ? 'sealed' : 'leaky'}:${p.units.length}u@(${Math.round(p.centre.x - CMD_MAP.centre.x)},${Math.round(p.centre.z - CMD_MAP.centre.z)})${p.reliefFrom ? ' relief' : ''}`).join(' ');
  const pt = f.command.tasks.list.filter((x) => x.pocketId !== undefined).map((x) => `#${x.id}:${x.state}:${x.ring ? 'ring' : x.breakout ? 'breakout' : '-'}:${x.assigned}u`).join(' ');
  const ht = f.command.homeThreat;
  const gs = w.unitsOf(f.id).filter((u) => u.hp > 0 && u.opRole === 'garrison');
  const home = `home[${ht.active ? 'A' : '-'}${ht.alert ? 'L' : '-'} enemy ${Math.round(ht.enemy)} aimed ${Math.round(ht.aimed)} garr ${Math.round(ht.garrison)} guards ${gs.length} (${gs.filter((u) => u.def.id === 'mg' || u.def.id === 'at_gun').length} crew) recall ${ht.recall.length}]`;
  return `t=${Math.round(t)} F${f.id} ${home} ops[${ops}] axes[${axes.join(' | ')}] res[${res}] thr[${thr}] free ${attackForce(w, f).length}${overS} pockets[${pk}] pocketTasks[${pt}]\n`;
}

const NOT_ARMS = new Set(['howitzer', 'mortar', 'supply_truck', 'commander']);

/** A scripted operation: the calls the HQ's own planner makes (sectorAxis.ts), with `share` of the side's attack force. */
function giveOrder(w: World, o: Order): { tails: V2[]; junction: V2 } {
  const c = CMD_MAP.centre;
  const at = (p: { x: number; z: number }): V2 => ({ x: c.x + p.x, z: c.z + p.z });
  const f = w.factions[o.side];
  const force = attackForce(w, f).filter((u) => !NOT_ARMS.has(u.def.id) && u.def.kind !== 'crew');
  const n = Math.ceil(force.length * o.share);
  const d = (u: Unit, p: V2): number => Math.hypot(u.pos.x - p.x, u.pos.z - p.z);
  if (o.kind === 'axis') {
    const us = [...force].sort((p, q) => d(p, at(o.from)) - d(q, at(o.from)) || p.id - q.id).slice(0, n);
    openSingle(w, f, at(o.from), at(o.to), us);
    return { tails: [at(o.from)], junction: at(o.to) };
  }
  const tails: [V2, V2] = [at(o.from), at(o.from2)];
  openPincer(w, f, { junction: at(o.to), tails, arms: splitArms(force, tails, Math.floor(n / 2)) }, true);
  return { tails, junction: at(o.to) };
}

function inTriangle(p: V2, a: V2, b: V2, c: V2): boolean {
  const s = (u: V2, v: V2): number => (p.x - v.x) * (u.z - v.z) - (u.x - v.x) * (p.z - v.z);
  const d1 = s(a, b);
  const d2 = s(b, c);
  const d3 = s(c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

interface Watch { last: V2; front: number; task: number | undefined; role: string; place: string | null; slot: V2 | null; ref: V2; refAt: number }

const mean = (v: readonly number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
const pair = (fn: (f: number) => number): Pair => [fn(0), fn(1)];

export function runCommand(sc: Scenario, data: GameData, seed: number): CmdResult {
  const m = makeArena(data, sc, seed);
  const w = m.world;
  const counts = [new Map<number, number>(), new Map<number, number>()];
  passiveUnits.clear();
  const focus0 = { ...FOCUS_AB };
  if (sc.midWar) { FOCUS_AB.duelLeader = false; FOCUS_AB.duelHome = false; }
  const count0 = { ...SECTOR_COUNT };
  const pocketMax = [0, 0];
  const pocketSealedS = [NaN, NaN];
  for (const a of sc.armies) placeArmy(m, a, counts[a.side]);
  w.spatial.rebuild(w.aliveUnits);
  const money = w.factions.map((f) => ({ p: f.p, m: f.m }));
  if (!sc.production) for (const f of w.factions) for (const id of w.data.units.keys()) f.paused[id] = true;
  let ammoSum = 0;
  let ammoN = 0;
  let incomeSum = 0;
  let incomeN = 0;
  const first = w.objectives.map((o) => o.owner);
  const start = w.time;
  // The units the scenario put on the map (the HQ may add a commander of its own later: not counted).
  const mine = w.aliveUnits.filter((u) => u.hp > 0);
  const n0 = pair((f) => mine.filter((u) => u.owner === f).length);
  const watch = new Map<number, Watch>();
  const slotOf = (u: Unit): V2 | null => frontById(w.factions[u.owner], u.frontId)?.slots[u.id] ?? null;
  const frontWriters = new Map<string, number>();
  if (process.env.LAB_CMD_DEBUG) for (const u of w.aliveUnits) {
    let v = u.frontId;
    Object.defineProperty(u, 'frontId', { get: () => v, set: (x: number) => { if (x !== v) { const fr = (new Error().stack ?? '').split('\n').slice(2, 4).map((l) => l.trim().split(' ')[1] + ':' + (l.match(/:(\d+):\d+\)?$/)?.[1] ?? '')).join('<'); frontWriters.set(fr, (frontWriters.get(fr) ?? 0) + 1); } v = x; }, enumerable: true, configurable: true });
  }
  if (process.env.LAB_CMD_DEBUG) for (const u of w.aliveUnits) {
    let v = u.opRole;
    Object.defineProperty(u, 'opRole', { get: () => v, set: (x: typeof v) => { if (x !== v && (x === 'garrison' || v === 'garrison')) { const fr = `${v}>${x} ` + (new Error().stack ?? '').split('\n').slice(2, 5).map((l) => l.trim().split(' ')[1] + ':' + (l.match(/:(\d+):\d+\)?$/)?.[1] ?? '')).join('<'); frontWriters.set(fr, (frontWriters.get(fr) ?? 0) + 1); } v = x; }, enumerable: true, configurable: true });
  }
  for (const u of w.aliveUnits) watch.set(u.id, { last: { ...u.pos }, front: u.frontId, task: u.taskId, role: u.opRole, place: u.opObjective, slot: slotOf(u), ref: { ...u.pos }, refAt: w.time });
  const reassign = [0, 0];
  const whyCount = new Map<string, number>();
  const jumps = [0, 0];
  const unitS = [0, 0];
  const share = [[0, 0, 0, 0], [0, 0, 0, 0]];
  const series: Sample[][] = [[], []];
  const coverS = [sc.durationS, sc.durationS];
  let offMap = 0;
  let supplyBlockedS = 0;
  const blockedNow = new Set<Task>();
  let supplyRecalled = 0;
  if (sc.realSupply) for (const u of w.aliveUnits) u.ammo = sc.startAmmo;
  if (sc.startStock >= 0) for (const p of w.places) if (placeOwner(w, p) >= 0) p.stock = stockCap(w, p) * sc.startStock;
  const penMax = [0, 0];
  const pen120 = [0, 0];
  const pen180 = [0, 0];
  const takenS = [NaN, NaN];
  const envSeen: Set<number>[] = [new Set(), new Set()];
  const envSealedS = [NaN, NaN];
  const envTrapped = [0, 0];
  const envLeft = [0, 0];
  const envPhase: [string, string] = ['', ''];
  ENVELOP_STAT.plans = 0; ENVELOP_STAT.planMs = 0;
  const taken180 = [0, 0];
  const pen = (f: number): number => {
    // The other side's third most forward unit over the middle line.
    const xs = w.unitsOf(1 - f).filter(combat).map((u) => (f === 1 ? u.pos.x - CMD_MAP.centre.x : CMD_MAP.centre.x - u.pos.x)).sort((p, q) => q - p);
    return Math.max(0, xs[Math.min(2, xs.length - 1)] ?? 0);
  };
  const pending = [...sc.orders];
  resetFireCount();
  const pincers: { side: number; tails: V2[]; junction: V2; inside: Set<number> }[] = [];
  const closedS = [NaN, NaN];
  const caught = [NaN, NaN];
  const escaped = [NaN, NaN];
  const meter = sc.fires ? new FiresMeter(w) : null;
  const rec = sc.record ? new WarRecorder(w, sc.durationS) : null;
  const ticks = sc.durationS * w.tickHz;
  for (let i = 0; i < ticks && !w.result; i++) {
    step(m);
    meter?.tick();
    rec?.tick();
    w.fx.length = 0;
    if (w.tick % w.tickHz !== 0) continue;
    const t = w.time - start;
    if (!sc.production) w.factions.forEach((f, k) => { f.p = money[k].p; f.m = money[k].m; });
    else {
      for (const f of w.factions.slice(0, 2)) { incomeSum += f.incomeM; incomeN++; }
      if (w.time - start >= sc.durationS / 2) for (const u of w.aliveUnits) if (u.hp > 0 && !u.fixed && u.primary !== null && u.def.id !== 'supply_truck' && u.owner < 2) { ammoSum += u.ammo; ammoN++; }
    }
    for (const o of pending.filter((x) => t >= x.atS)) {
      pending.splice(pending.indexOf(o), 1);
      const g = giveOrder(w, o);
      if (o.kind === 'pincer') pincers.push({ side: o.side, ...g, inside: new Set(w.unitsOf(1 - o.side).filter((u) => combat(u) && inTriangle(u.pos, g.tails[0], g.tails[1], g.junction)).map((u) => u.id)) });
    }
    for (const f of [0, 1]) {
      penMax[f] = Math.max(penMax[f], pen(f));
      if (t <= 120) pen120[f] = pen(f);
      if (t <= 180) pen180[f] = pen(f);
      const has = w.objectives.filter((o, k) => o.owner === f && first[k] !== f).length;
      if (has > 0 && Number.isNaN(takenS[f])) takenS[f] = t;
      if (t <= 180) taken180[f] = has;
      for (const o of w.factions[f].command.sectors?.ops ?? []) {
        if (!o.ring) continue;
        envSeen[f].add(o.id);
        envPhase[f] = o.kind === 'envelop' ? (o.phase ?? '') : `single:${o.state}`;
        if (o.closedAt > 0 && Number.isNaN(envSealedS[f])) envSealedS[f] = o.closedAt - start;
        envTrapped[f] = Math.max(envTrapped[f], o.trapped0 ?? 0);
        envLeft[f] = o.trapped ?? 0;
      }
      // The side's pincer (ordered here or planned by its HQ): when it closed, who was in the triangle.
      const op = w.factions[f].command.sectors?.ops.find((x) => x.closedAt > 0);
      if (op && Number.isNaN(closedS[f])) {
        closedS[f] = op.closedAt - start;
        const p = pincers.find((x) => x.side === f);
        if (p) {
          const now = new Set(w.unitsOf(1 - f).filter((u) => combat(u) && inTriangle(u.pos, p.tails[0], p.tails[1], p.junction)).map((u) => u.id));
          caught[f] = now.size;
          escaped[f] = [...p.inside].filter((id) => !now.has(id) && (w.units.get(id)?.hp ?? 0) > 0).length;
        }
      }
    }
    if (sc.realSupply) {
      let any = false;
      for (const f of w.factions) for (const t of f.command.tasks.list) {
        if (t.kind !== 'axis') continue;
        const v = supplyVerdict(t);
        if (v && !taskOver(t)) { any = true; blockedNow.add(t); } else if (blockedNow.has(t) && taskOver(t)) { blockedNow.delete(t); supplyRecalled++; } else if (!v) blockedNow.delete(t);
      }
      if (any) supplyBlockedS++;
    }
    for (const u of w.aliveUnits) {
      if (u.hp <= 0) continue;
      if (!sc.realSupply) { u.ammo = 1; fillRounds(u); }
      if (!(u.pos.x >= 0 && u.pos.x <= w.terrain.width && u.pos.z >= 0 && u.pos.z <= w.terrain.depth)) offMap++;
      const k = watch.get(u.id);
      if (!k || u.owner > 1) continue;
      k.last = { x: u.pos.x, z: u.pos.z };
      unitS[u.owner]++;
      if (k.front !== u.frontId || k.task !== u.taskId || k.role !== u.opRole || k.place !== u.opObjective) {
        reassign[u.owner]++;
        if (process.env.LAB_CMD_DEBUG) {
          const kind = (id: number | undefined): string => (id === undefined ? 'none' : w.factions[u.owner].command.tasks.list.find((x) => x.id === id)?.kind ?? 'gone');
          const why = k.front !== u.frontId ? 'front' : k.task !== u.taskId ? `task ${kind(k.task as number | undefined)}>${kind(u.taskId)}` : k.role !== u.opRole ? `role ${String(k.role)}>${u.opRole}` : 'place';
          const key = `${u.owner} ${why}`;
          whyCount.set(key, (whyCount.get(key) ?? 0) + 1);
        }
      }
      const s = slotOf(u);
      if (s && k.slot && k.front === u.frontId && Math.hypot(s.x - k.slot.x, s.z - k.slot.z) > CMD.slotJumpM) jumps[u.owner]++;
      Object.assign(k, { front: u.frontId, task: u.taskId, role: u.opRole, place: u.opObjective, slot: s ? { ...s } : null });
      if (Math.hypot(u.pos.x - k.ref.x, u.pos.z - k.ref.z) > CMD.stuckMoveM) { k.ref = { x: u.pos.x, z: u.pos.z }; k.refAt = w.time; }
    }
    if (process.env.LAB_CMD_DEBUG && Math.abs(t - sc.durationS) < 0.6) writeSync(2, `reassign why: ${[...whyCount].sort((p, q) => q[1] - p[1]).map(([x, n]) => `${x}=${n}`).join(', ')}\n`);
    if (Math.abs(t - Math.round(t)) < 0.03) for (const f of w.factions) {
      if (f.id > 1) continue;
      const acc = share[f.id];
      for (const u of w.unitsOf(f.id)) {
        if (u.hp <= 0 || u.primary === null || u.fixed) continue;
        if (isCommander(u.def) || u.def.id === 'supply_truck') continue;
        acc[0]++;
        // (broken or under the player's standing order: neither attacking nor idle)
        if (u.routing || u.manual) continue;
        const fr = f.fronts.find((x) => x.id === u.frontId);
        const pushing = !!fr && (fr.mode === 'push' || fr.mode === 'breakthrough');
        const own: string | undefined = u.intent?.owner; // (as a string: 'home' and 'works' are owners the operations work adds and removes)
        if (own === 'home') acc[2]++;
        else if (own !== undefined && own !== 'sector' && own !== 'reserve' && own !== 'works') acc[1]++;
        else if (u.intent) continue;
        else if (u.opRole !== 'line') acc[2]++;
        else if (pushing) acc[1]++;
        else acc[3]++;
      }
    }
    if (Math.abs(t - Math.round(t)) < 0.03) for (const f of [0, 1]) {
      const ps = pocketsOf(w, f, true);
      const big = ps.reduce((n, q) => Math.max(n, q.sealed ? q.armed : 0), 0);
      pocketMax[f] = Math.max(pocketMax[f], big);
      if (big >= 3 && Number.isNaN(pocketSealedS[f])) pocketSealedS[f] = t;
      // The "hold here" body: its standing order is lifted once most of it is in a sealed pocket (its HQ then commands the pocket).
      const mine = [...passiveUnits].filter((u) => u.owner === f && u.hp > 0 && u.manual);
      if (mine.length > 0) {
        const inside = new Set(ps.filter((q) => q.sealed).flatMap((q) => q.units));
        if (mine.filter((u) => inside.has(u.id)).length * 2 >= mine.length) for (const u of mine) { u.manual = null; u.thinkAt = 0; }
      }
    }
    if (process.env.LAB_CMD_DEBUG && Math.abs(t - Math.round(t)) < 0.03) for (const f of w.factions) {
      // Share of the armed units that are attacking: in a party (axis, counter-stroke, arrow) or free in a front that pushes.
      const acc = ((globalThis as { atk?: number[][] }).atk ??= [[0, 0, 0, 0], [0, 0, 0, 0]])[f.id];
      for (const u of w.unitsOf(f.id)) {
        if (u.hp <= 0 || u.primary === null || u.fixed) continue;
        acc[0]++;
        const fr = f.fronts.find((x) => x.id === u.frontId);
        if (u.intent && u.intent.owner !== 'sector' && u.intent.owner !== 'reserve') acc[1]++;
        else if (u.intent) acc[u.intent.owner === 'sector' ? 2 : 3]++;
        else if (fr && (fr.mode === 'push' || fr.mode === 'breakthrough')) acc[1]++;
      }
      if (Math.round(t) === 150 && f.id === 0) {
        const h = new Map<string, number>();
        for (const u of w.unitsOf(0)) { if (u.hp <= 0 || u.primary === null || u.fixed || u.intent) continue; const fr = f.fronts.find((x) => x.id === u.frontId); if (fr && (fr.mode === 'push' || fr.mode === 'breakthrough')) continue; const k = `${u.def.id}/${u.opRole}/${u.behavior}/${u.status}/${fr?.mode}/${fr?.reason}`; h.set(k, (h.get(k) ?? 0) + 1); }
        writeSync(2, `other at 150: ${[...h].sort((p, q) => q[1] - p[1]).slice(0, 12).map(([k, n]) => `${k}=${n}`).join(', ')}\n`);
      }
      if (Math.abs(t - sc.durationS) < 0.6) { writeSync(2, `attack share F${f.id}: party or pushing ${(acc[1] / acc[0]).toFixed(2)}, sector ${(acc[2] / acc[0]).toFixed(2)}, reserve ${(acc[3] / acc[0]).toFixed(2)}, other ${(1 - (acc[1] + acc[2] + acc[3]) / acc[0]).toFixed(2)}\n`); acc.fill(0); }
    }
    if (process.env.LAB_ARM_TRACE && Math.abs(t - Math.round(t)) < 0.03) armTrace(w, t, Math.abs(t - sc.durationS) < 0.6);
    if (process.env.LAB_CMD_DEBUG && Math.round(t) % 20 === 0) for (const f of w.factions) writeSync(2, opsLine(w, f, t));
    if (Math.round(t) % CMD.sampleS !== 0) continue;
    const line = contactLine(m);
    for (const f of [0, 1]) {
      const s = sample(m, f, line);
      series[f].push(s);
      if (s.cover >= CMD.coverGoal && coverS[f] === sc.durationS) coverS[f] = t;
    }
  }
  if (process.env.LAB_CMD_DEBUG) for (const f of w.factions) writeSync(2, hqLine(w, f));
  const ranS = w.time - start;
  const last = Math.max(1, Math.round(CMD.endS / CMD.sampleS));
  const end = (f: number, key: keyof Sample): number => mean(series[f].slice(-last).map((s) => s[key]));
  const settled = (f: number): Sample[] => series[f].slice(Math.min(series[f].length - 1, Math.round(CMD.settleS / CMD.sampleS)));
  const stuck = (f: number): number => w.unitsOf(f).filter((u) => {
    const k = watch.get(u.id);
    const s = slotOf(u);
    return combat(u) && !!k && !!s && w.time - k.refAt >= CMD.stuckS && Math.hypot(u.pos.x - s.x, u.pos.z - s.z) > CMD.stuckSlotM && w.time - u.lastFiredAt > CMD.stuckS && w.time - u.lastDamagedAt > CMD.stuckS;
  }).length;
  const dead = mine.filter((u) => !(u.hp > 0 && w.units.get(u.id) === u));
  if (process.env.LAB_CMD_DEBUG) {
    const how = new Map<string, number>();
    for (const u of dead) {
      const k = watch.get(u.id);
      if (!k || u.owner > 1 || !((u.owner === 0 ? 1 : -1) * (k.last.x - CMD_MAP.centre.x) > 0)) continue;
      const fr = w.factions[u.owner].fronts.find((x) => x.id === u.frontId);
      const key = `${u.owner} ${u.def.id} role=${k.role} task=${k.task !== undefined ? w.factions[u.owner].command.tasks.list.find((t) => t.id === k.task)?.kind ?? 'gone' : 'none'} intent=${u.intent?.owner ?? '-'} front=${fr ? `${fr.order.kind}/${fr.posture}/${fr.mode}/${fr.op}` : '?'}`;
      how.set(key, (how.get(key) ?? 0) + 1);
    }
    writeSync(2, `front writers: ${[...frontWriters].sort((p, q) => q[1] - p[1]).map(([x, n]) => `${x}=${n}`).join(', ')}\n`);
    writeSync(2, `owners: ${Object.entries(OWN_COUNT).map(([k, n]) => `${k}=${n}`).join(', ')}\n`);
    writeSync(2, `counts: ${Object.entries(SECTOR_COUNT).filter(([k]) => /axis|op:|envelop|pincer|pin|ring|exploit|pocket|counter|shoulder|deck|relief|holding|probe|support|dealt|commit|byp|main|carry|redirect|local|reopen/i.test(k)).map(([k, n]) => `${k}=${n}`).join(', ')}\n`);
    writeSync(2, `lost over: ${[...how].sort((p, q) => q[1] - p[1]).map(([x, n]) => `${x} =${n}`).join('; ')}\n`);
  }
  const lostOver = pair((f) => dead.filter((u) => u.owner === f && (f === 0 ? 1 : -1) * ((watch.get(u.id)?.last.x ?? 0) - CMD_MAP.centre.x) > 0).length);
  const behind = (f: number): number => {
    const ss = sectorsOf(w.factions[f]);
    return w.unitsOf(1 - f).filter((u) => combat(u) && ss.some((s) => {
      const dx = u.pos.x - s.mid.x;
      const dz = u.pos.z - s.mid.z;
      return Math.abs(-dx * Math.sin(s.facing) + dz * Math.cos(s.facing)) <= s.lengthM / 2 && dx * Math.cos(s.facing) + dz * Math.sin(s.facing) < s.shiftM - CMD.behindM;
    })).length;
  };
  const dOf = (f: number) => w.factions[f].command.defence;
  const reserveS = (f: number): number => {
    const d = dOf(f);
    const e = Math.min(...(d?.reserves ?? []).filter((r) => r.engagedAt > 0).map((r) => r.engagedAt), Infinity);
    return d && d.firstThreatAt > 0 && Number.isFinite(e) ? Math.max(0, e - d.firstThreatAt) : NaN;
  };
  const alive = pair((f) => mine.filter((u) => u.owner === f && u.hp > 0 && w.units.get(u.id) === u).length);
  const cnt = (k: string): number => (SECTOR_COUNT[k] ?? 0) - (count0[k] ?? 0);
  Object.assign(FOCUS_AB, focus0);
  return {
    units: n0, lost: pair((f) => n0[f] - alive[f]), coverEnd: pair((f) => end(f, 'cover')), coverMin: pair((f) => Math.min(...settled(f).map((s) => s.cover))),
    simCoverEnd: pair((f) => end(f, 'sim')), simCoverMin: pair((f) => Math.min(...settled(f).map((s) => s.sim))),
    sectors: pair((f) => sectorsOf(w.factions[f]).length), sectorsOpen: pair((f) => sectorsOf(w.factions[f]).filter((s) => s.state === 'unmanned' || s.state === 'thin').length), gapEnd: pair((f) => end(f, 'gap')),
    frontageEnd: pair((f) => end(f, 'frontage')), blobEnd: pair((f) => end(f, 'blob')), coverS: [coverS[0], coverS[1]],
    pocketMax: [pocketMax[0], pocketMax[1]], pocketSealedS: [pocketSealedS[0], pocketSealedS[1]],
    pocketRings: cnt('pocketRing'), pocketBreakouts: cnt('pocketBreakout'), reliefs: cnt('reliefOpened'),
    prisoners: pair((f) => w.stats.report.f[f]?.prisonersLost ?? 0),
    mainsOpened: cnt('axisOpened') + cnt('axisOpened:cautious') + cnt('pincerOpened'), holdingsOpened: cnt('holdingOpened'), probesOpened: cnt('probeOpened'),
    fireOpened: { ...FIRE_COUNT.opened }, fireRounds: { ...FIRE_COUNT.rounds }, fireRefused: { ...FIRE_COUNT.refused }, prepHoldS: FIRE_COUNT.holds > 0 ? FIRE_COUNT.holdS / FIRE_COUNT.holds : 0,
    attackShare: pair((f) => share[f][1] / Math.max(1, share[f][0])), guardShare: pair((f) => share[f][2] / Math.max(1, share[f][0])), idleShare: pair((f) => share[f][3] / Math.max(1, share[f][0])),
    reassign: pair((f) => (reassign[f] * 60) / Math.max(1, unitS[f])), slotJumps: pair((f) => (jumps[f] * 60) / Math.max(1, unitS[f])), stuck: pair(stuck),
    supplyBlockedS, supplyRecalled, fires: meter ? meter.result() : null, record: rec ? rec.result(seed) : null,
    incomeM: incomeN > 0 ? incomeSum / incomeN : 0,
    supplyPerMin: (w.factions.slice(0, 2).reduce((a, f) => a + (f.supplyPaid ?? 0), 0) / 2) / Math.max(1, ranS / 60),
    produced: w.factions.slice(0, 2).reduce((a, f) => a + (w.stats.report.f[f.id]?.producedTotal ?? 0), 0) / 2,
    meanAmmo: ammoN > 0 ? ammoSum / ammoN : NaN,
    stockEnd: w.factions.slice(0, 2).reduce((a, f) => a + totalStock(w, f.id), 0) / 2,
    treasuryM: w.factions.slice(0, 2).reduce((a, f) => a + f.m, 0) / 2,
    captured: pair((f) => w.objectives.filter((o, i) => o.owner === f && first[i] !== f).length), fronts: pair((f) => w.factions[f].fronts.length), offMap, ranS,
    penMax: [penMax[0], penMax[1]], penEnd: pair(pen), pen120: [pen120[0], pen120[1]], pen180: [pen180[0], pen180[1]], takenS: [takenS[0], takenS[1]], taken180: [taken180[0], taken180[1]],
    envOpened: [envSeen[0].size, envSeen[1].size], envSealedS: [envSealedS[0], envSealedS[1]], envTrapped: [envTrapped[0], envTrapped[1]], envLeft: [envLeft[0], envLeft[1]], envPhase, envPlanMs: ENVELOP_STAT.plans > 0 ? ENVELOP_STAT.planMs / ENVELOP_STAT.plans : 0, lostOver, behindEnd: pair(behind),
    sealed: pair((f) => (behind(f) <= CMD.sealUnits && sectorsOf(w.factions[f]).every((s) => s.state !== 'unmanned' && s.state !== 'thin') ? 1 : 0)),
    threatS: pair((f) => ((dOf(f)?.firstThreatAt ?? 0) > 0 ? dOf(f)!.firstThreatAt - start : NaN)), reserveS: pair(reserveS),
    counters: pair((f) => dOf(f)?.counters ?? 0), counterPincers: pair((f) => dOf(f)?.counterPincers ?? 0), countersDone: pair((f) => dOf(f)?.countersDone ?? 0),
    trades: pair((f) => dOf(f)?.trades ?? 0), pincersSeen: pair((f) => dOf(f)?.pincersSeen ?? 0), withdrawals: pair((f) => dOf(f)?.withdrawals ?? 0),
    closedS: [closedS[0], closedS[1]], caught: [caught[0], caught[1]], escaped: [escaped[0], escaped[1]],
  };
}
