import { writeSync } from 'node:fs';
import type { GameData } from '../../../src/data/types';
import { frontById } from '../../../src/sim/frontref';
import { updateHeight } from '../../../src/sim/movement';
import { openPincer, openSingle, splitArms } from '../../../src/sim/sectorAxis';
import { attackForce, frontCoverage, sectorsOf } from '../../../src/sim/sectors';
import { step, type Match } from '../../../src/sim/sim';
import type { Faction, Unit } from '../../../src/sim/types';
import type { V2 } from '../../../src/sim/vec';
import type { World } from '../../../src/sim/world';
import { CMD_MAP, makeArena } from './arena';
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
  /** Units standing at the end: not moved CMD.stuckMoveM in CMD.stuckS s, more than CMD.stuckSlotM from their slot, not in a fight. */
  readonly stuck: Pair;
  /** Places taken from the other side or from nobody, at the end. */
  readonly captured: Pair;
  /** How far the other side's third most forward unit came over the middle line into this side's ground (m): the most, and at the end. */
  readonly penMax: Pair;
  readonly penEnd: Pair;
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
  const thr = (d?.threats ?? []).filter((x) => x.confirmedAt > 0).map((x) => `T${x.id}:L${x.level}${x.contact ? 'c' : ''} ${x.units}u pocket ${x.pocket.length} depth ${Math.round(x.depthM)}`).join(' ');
  const ops = (f.command.sectors?.ops ?? []).map((o) => `${o.kind}:${o.state}`).join(' ');
  return `t=${Math.round(t)} F${f.id} ops[${ops}] axes[${axes.join(' | ')}] res[${res}] thr[${thr}] free ${attackForce(w, f).length}\n`;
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
  for (const a of sc.armies) placeArmy(m, a, counts[a.side]);
  w.spatial.rebuild(w.aliveUnits);
  const money = w.factions.map((f) => ({ p: f.p, m: f.m }));
  for (const f of w.factions) for (const id of w.data.units.keys()) f.paused[id] = true;
  const first = w.objectives.map((o) => o.owner);
  const start = w.time;
  // The units the scenario put on the map (the HQ may add a commander of its own later: not counted).
  const mine = w.aliveUnits.filter((u) => u.hp > 0);
  const n0 = pair((f) => mine.filter((u) => u.owner === f).length);
  const watch = new Map<number, Watch>();
  const slotOf = (u: Unit): V2 | null => frontById(w.factions[u.owner], u.frontId)?.slots[u.id] ?? null;
  for (const u of w.aliveUnits) watch.set(u.id, { last: { ...u.pos }, front: u.frontId, task: u.taskId, role: u.opRole, place: u.opObjective, slot: slotOf(u), ref: { ...u.pos }, refAt: w.time });
  const reassign = [0, 0];
  const whyCount = new Map<string, number>();
  const jumps = [0, 0];
  const unitS = [0, 0];
  const series: Sample[][] = [[], []];
  const coverS = [sc.durationS, sc.durationS];
  let offMap = 0;
  const penMax = [0, 0];
  const pen = (f: number): number => {
    // The other side's third most forward unit over the middle line.
    const xs = w.unitsOf(1 - f).filter(combat).map((u) => (f === 1 ? u.pos.x - CMD_MAP.centre.x : CMD_MAP.centre.x - u.pos.x)).sort((p, q) => q - p);
    return Math.max(0, xs[Math.min(2, xs.length - 1)] ?? 0);
  };
  const pending = [...sc.orders];
  const pincers: { side: number; tails: V2[]; junction: V2; inside: Set<number> }[] = [];
  const closedS = [NaN, NaN];
  const caught = [NaN, NaN];
  const escaped = [NaN, NaN];
  const ticks = sc.durationS * w.tickHz;
  for (let i = 0; i < ticks && !w.result; i++) {
    step(m);
    w.fx.length = 0;
    if (w.tick % w.tickHz !== 0) continue;
    const t = w.time - start;
    w.factions.forEach((f, k) => { f.p = money[k].p; f.m = money[k].m; });
    for (const o of pending.filter((x) => t >= x.atS)) {
      pending.splice(pending.indexOf(o), 1);
      const g = giveOrder(w, o);
      if (o.kind === 'pincer') pincers.push({ side: o.side, ...g, inside: new Set(w.unitsOf(1 - o.side).filter((u) => combat(u) && inTriangle(u.pos, g.tails[0], g.tails[1], g.junction)).map((u) => u.id)) });
    }
    for (const f of [0, 1]) {
      penMax[f] = Math.max(penMax[f], pen(f));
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
    for (const u of w.aliveUnits) {
      if (u.hp <= 0) continue;
      u.ammo = 1;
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
  return {
    units: n0, lost: pair((f) => n0[f] - alive[f]), coverEnd: pair((f) => end(f, 'cover')), coverMin: pair((f) => Math.min(...settled(f).map((s) => s.cover))),
    simCoverEnd: pair((f) => end(f, 'sim')), simCoverMin: pair((f) => Math.min(...settled(f).map((s) => s.sim))),
    sectors: pair((f) => sectorsOf(w.factions[f]).length), sectorsOpen: pair((f) => sectorsOf(w.factions[f]).filter((s) => s.state === 'unmanned' || s.state === 'thin').length), gapEnd: pair((f) => end(f, 'gap')),
    frontageEnd: pair((f) => end(f, 'frontage')), blobEnd: pair((f) => end(f, 'blob')), coverS: [coverS[0], coverS[1]],
    reassign: pair((f) => (reassign[f] * 60) / Math.max(1, unitS[f])), slotJumps: pair((f) => (jumps[f] * 60) / Math.max(1, unitS[f])), stuck: pair(stuck),
    captured: pair((f) => w.objectives.filter((o, i) => o.owner === f && first[i] !== f).length), fronts: pair((f) => w.factions[f].fronts.length), offMap, ranS,
    penMax: [penMax[0], penMax[1]], penEnd: pair(pen), lostOver, behindEnd: pair(behind),
    sealed: pair((f) => (behind(f) <= CMD.sealUnits && sectorsOf(w.factions[f]).every((s) => s.state !== 'unmanned' && s.state !== 'thin') ? 1 : 0)),
    threatS: pair((f) => ((dOf(f)?.firstThreatAt ?? 0) > 0 ? dOf(f)!.firstThreatAt - start : NaN)), reserveS: pair(reserveS),
    counters: pair((f) => dOf(f)?.counters ?? 0), counterPincers: pair((f) => dOf(f)?.counterPincers ?? 0), countersDone: pair((f) => dOf(f)?.countersDone ?? 0),
    trades: pair((f) => dOf(f)?.trades ?? 0), pincersSeen: pair((f) => dOf(f)?.pincersSeen ?? 0), withdrawals: pair((f) => dOf(f)?.withdrawals ?? 0),
    closedS: [closedS[0], closedS[1]], caught: [caught[0], caught[1]], escaped: [escaped[0], escaped[1]],
  };
}
