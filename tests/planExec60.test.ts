import { beforeAll, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { groupsOf } from '../src/sim/groups/battleGroups';
import { type Area, type BattleGroup, type GroupTask } from '../src/sim/groups/contracts';
import { forcePlanOf } from '../src/sim/groups/forcePlanInput';
import { groupPhase, inArea } from '../src/sim/groups/groupExec';
import { CAPTURE_TASK } from '../src/sim/rearTable';
import { step } from '../src/sim/sim';
import type { World } from '../src/sim/world';

/**
 * 6.0: THE PLAN AND THE EXECUTOR TOGETHER, through the real path (sim.step -> command6: thinkGroups, thinkForce with
 * setTask, stepGroups). One meaning per word of the contract (docs/ARCHITECTURE_6.md 6.10): each test below is one
 * word, read off the same recorded scene. The plan's side is written here; the executor's cases are added by its owner.
 *
 * Scene: level map, capitals at x 200 (side 0) and x 3200 (side 1). Side 0 stands at x 1700 with 80 squads and MGs,
 * side 1 at x 2300 with 30 squads before its town at x 2600; a town nobody holds lies behind side 0's line.
 */
const data = loadGameData();
const P = (id: string, x: number, z: number, owner: number): LabPlace => ({ id, pos: { x, z }, kind: 'town', owner });
const mid = (a: Area): { x: number; z: number } => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const len = (a: Area): number => Math.hypot(a.a.x - a.b.x, a.a.z - a.b.z);

interface Seen { t: number; id: number; state: BattleGroup['state']; task: GroupTask; planLevel: number | undefined }
const seen: Seen[] = [];
const takeOwner: { t: number; owner: number; takers: number }[] = [];
const ops: { t: number; through: boolean; blocks: number }[] = [];
let w: World;
/** The executor's side of the same scene (groupExec): what stood behind each state it reported. */
interface Stood { t: number; id: number; kind: GroupTask['kind']; echelon: number; state: BattleGroup['state']; reason: string; phase: string | null; inAssembly: number; members: number; fought: boolean; seats: number; seats0: number; lead: number; area: Area; fallback?: Area; back: boolean }
const stood: Stood[] = [];

beforeAll(() => {
  const places = [P('w', 900, 750, 0), P('n', 1300, 250, -1), P('e', 2600, 750, 1)];
  const map = labMap({ id: 'lab_planexec60', width: 3400, depth: 1500, capitals: [{ x: 200, z: 750 }, { x: 3200, z: 750 }], places, roads: [[{ x: 200, z: 750 }, { x: 3200, z: 750 }]], rivers: [] });
  const m = emptyMatch(data, map, places, 1, 600, 1);
  w = m.world;
  const body = (o: number, id: string, x: number, z: number, n: number): void => { for (let i = 0; i < n; i++) { const u = w.spawnUnit(o, id, { x: x + (i % 5) * 16, z: z + Math.floor(i / 5) * 16 }, {}); u.ammo = 1; } };
  for (const z of [250, 500, 750, 1000, 1250]) { body(0, 'infantry', 1700, z, 14); body(0, 'mg', 1680, z + 60, 2); }
  for (const z of [300, 750, 1200]) body(1, 'infantry', 2300, z, 10);
  for (const f of w.factions) f.autoCommand = true;
  const t0 = w.time;
  let next = t0;
  while (w.time - t0 < 150) {
    step(m);
    if (w.time < next) continue;
    next += 1;
    const plan = forcePlanOf(w.factions[0]);
    for (const g of groupsOf(w, 0)) if (g.task) seen.push({ t: w.time - t0, id: g.id, state: g.state, task: { ...g.task, area: { ...g.task.area } }, planLevel: plan?.tasks.get(g.id)?.level });
    for (const g of groupsOf(w, 0)) {
      if (!g.task || !g.exec) continue;
      const us = g.members.map((id) => w.units.get(id)).filter((u): u is NonNullable<typeof u> => !!u && u.hp > 0);
      const asm = g.exec.assembly;
      const o = mid(g.task.area);
      stood.push({
        t: w.time - t0, id: g.id, kind: g.task.kind, echelon: g.task.echelon ?? 0, state: g.state, reason: g.reason, phase: groupPhase(g), members: us.length,
        inAssembly: asm ? us.filter((u) => inArea(u.pos, asm)).length : -1,
        fought: us.some((u) => w.time - Math.max(u.lastFiredAt, u.lastDamagedAt) < CAPTURE_TASK.contactS + 1.01),
        seats: Object.keys(g.exec.seats).length, seats0: g.exec.seats0 ?? 0,
        // (how far the foremost member is beyond the middle of the area, along the task's facing)
        lead: Math.max(...us.map((u) => (u.pos.x - o.x) * Math.cos(g.task!.facing) + (u.pos.z - o.z) * Math.sin(g.task!.facing))),
        area: { ...g.task.area }, fallback: g.task.fallback, back: !!g.exec.back,
      });
    }
    const n = w.objectives.find((o) => Math.hypot(o.pos.x - 1300, o.pos.z - 250) < 5);
    takeOwner.push({ t: w.time - t0, owner: n?.owner ?? -9, takers: groupsOf(w, 0).filter((g) => g.task?.kind === 'take' && Math.hypot(mid(g.task.area).x - 1300, mid(g.task.area).z - 250) < 5).length });
    const op = w.factions[0].forcePlan?.op;
    if (op) ops.push({ t: w.time - t0, through: !!op.through, blocks: groupsOf(w, 0).filter((g) => g.task?.kind === 'block').length });
  }
  if (process.env.SHOW) {
    console.log(seen.filter((x) => x.t < 9 && (x.task.kind === 'attack' || x.task.kind === 'take')).map((x) => `t${Math.round(x.t)} g${x.id} ${x.task.kind}#${x.task.id}r${x.task.revision} e${x.task.echelon} ${x.state} go=${x.task.go}`).join(' | '), JSON.stringify(w.factions[0].forcePlan?.ended), JSON.stringify(w.factions[0].forcePlan?.op).slice(0, 300));
    const k = new Map<string, number>();
    for (const s of seen) k.set(`${s.task.kind}${s.task.echelon ?? ''}:${s.state}${s.task.go === undefined ? '' : s.task.go ? ':go' : ':wait'}`, (k.get(`${s.task.kind}${s.task.echelon ?? ''}:${s.state}${s.task.go === undefined ? '' : s.task.go ? ':go' : ':wait'}`) ?? 0) + 1);
    console.log(JSON.stringify([...k].sort()), 'ops', JSON.stringify(ops.filter((_, i) => i % 30 === 0)), 'take', JSON.stringify(takeOwner.filter((_, i) => i % 25 === 0)), 'ended', JSON.stringify(w.factions[0].forcePlan?.ended), 'attack areas', JSON.stringify([...new Set(seen.filter((s) => s.task.kind === 'attack').map((s) => `${s.task.id}@${Math.round(mid(s.task.area).x)},${Math.round(mid(s.task.area).z)}w${Math.round(len(s.task.area))}`))]));
  }
}, 120_000);

describe('plan and executor together: one meaning per word', () => {
  it('the scene is commanded: every group has a task at every look, and an operation is begun', () => {
    expect(seen.length).toBeGreaterThan(300);
    expect(seen.some((s) => s.task.kind === 'attack')).toBe(true);
  });

  it('`area`: attack and pin name the ENEMY\'s ground, beyond the line the holds stand on', () => {
    // (side 0 stands at x 1680 … 1764: that, and any ground it holds, is its line)
    // (the line as it stood up to that look: once ground is taken the line goes forward, and a later hold is no measure for an earlier attack)
    const lineAt = (t: number): number => Math.max(1764, ...seen.filter((s) => s.t <= t && (s.task.kind === 'hold' || s.task.kind === 'screen')).map((s) => mid(s.task.area).x));
    const going = seen.filter((s) => (s.task.kind === 'attack' && s.task.echelon === 0) || s.task.kind === 'pin');
    expect(going.length).toBeGreaterThan(0);
    for (const s of going) expect(mid(s.task.area).x, `${s.task.kind} t=${s.t}`).toBeGreaterThan(lineAt(s.t) + 50);
    // (… and where the way starts is ours: the assembly stays behind the line)
    // (a pin's way starts on the stretch it holds, by construction: that stretch is not among the holds seen while it pins, so only the attacks are measured against the line)
    // (ground an earlier attack has taken is ours too, though at that look nobody has a hold on it yet: a limited attack takes the ground before the entry, and the whole one goes on from there)
    const oursAt = (t: number): number => Math.max(lineAt(t), ...seen.filter((x) => x.t < t && x.task.kind === 'attack' && x.state === 'done').map((x) => mid(x.task.area).x));
    for (const s of going) if (s.task.axis && s.task.kind === 'attack') expect(s.task.axis[0].x, `${s.task.kind} op ${s.task.opId} t=${s.t} axis ${s.task.axis.map((p) => `${Math.round(p.x)},${Math.round(p.z)}`).join(' ')} area ${Math.round(mid(s.task.area).x)},${Math.round(mid(s.task.area).z)}`).toBeLessThanOrEqual(oursAt(s.t) + 50);
  });

  it('`go`: given only when a group whose task this already was stood ready for it; never at the look the task is given', () => {
    const firsts = seen.filter((s) => s.task.kind === 'attack' && s.task.echelon === 0);
    const byTask = new Map<number, Seen[]>();
    for (const s of firsts) byTask.set(s.task.id, [...(byTask.get(s.task.id) ?? []), s]);
    for (const [id, rows] of byTask) {
      const t0 = Math.min(...rows.map((r) => r.t));
      const went = rows.filter((r) => r.task.go === true).map((r) => r.t);
      if (went.length === 0) continue;
      const at = Math.min(...went);
      expect(at, `task ${id} went at the look it was given`).toBeGreaterThan(t0);
      // (the shared flag: some group of the same operation stood ready, engaged or done on its own task before)
      const op = rows[0].task.opId;
      const before = firsts.filter((r) => r.task.opId === op && r.t < at && r.t >= at - 2 && (r.state === 'ready' || r.state === 'engaged' || r.state === 'done' || r.state === 'blocked'));
      expect(before.length, `task ${id}: nobody stood ready before go at t=${at}`).toBeGreaterThan(0);
    }
  });

  it('`go`: the second echelon waits for it too', () => {
    for (const s of seen.filter((x) => x.task.kind === 'exploit' && x.task.go === true)) {
      const lead = seen.filter((x) => x.t === s.t && x.task.kind === 'attack' && x.task.opId === s.task.opId && x.task.echelon === 0);
      expect(lead.some((x) => x.task.go === true), `exploit went alone at t=${s.t}`).toBe(true);
    }
  });

  it('`done` for a take: the place is ours; until then its group is not freed and the place stays wanted', () => {
    const first = takeOwner.find((r) => r.takers > 0);
    expect(first, 'the empty town was never wanted').toBeDefined();
    const ours = takeOwner.find((r) => r.owner === 0);
    const until = ours ? ours.t : Infinity;
    // (from the first look at which it was wanted until it is ours somebody has the task, unless the main effort took the group)
    const gaps = takeOwner.filter((r) => r.t >= first!.t && r.t < until && r.takers === 0);
    expect(gaps.length, `the take was dropped at t=${gaps[0]?.t} with the place not ours`).toBeLessThanOrEqual(2);
    if (ours) expect(takeOwner.filter((r) => r.t > ours.t + 1 && r.takers > 0).length).toBe(0);
  });

  it('ring `block` tasks only once the entry is taken', () => {
    for (const r of ops) if (!r.through) expect(r.blocks, `blocks before the entry at t=${r.t}`).toBe(0);
  });

  it('level, facing and fallback reach the group: the task it holds says what the plan says', () => {
    const off = seen.filter((s) => s.planLevel !== undefined && s.task.level !== s.planLevel && !s.task.byPlayer);
    expect(off.length, `level differs first at t=${off[0]?.t} (${off[0]?.task.kind})`).toBe(0);
    // (each hold has its second line, and only the group at the command post has none: behind the capital there is no ground to fall back to)
    const hq = w.hqPos(0);
    const odd = seen.filter((s) => s.task.kind === 'hold' && !!s.task.fallback === (Math.hypot(mid(s.task.area).x - hq.x, mid(s.task.area).z - hq.z) < 5));
    expect(odd.length, `fallback wrong first at t=${odd[0]?.t} (g${odd[0]?.id}, ${JSON.stringify(odd[0]?.task.area)})`).toBe(0);
  });

  it('`ready` (executor): gathered on THIS task\'s assembly, or standing in place; never said on the march', () => {
    const waits = stood.filter((s) => s.state === 'ready' && (s.reason === 'reason.group.waitsGo' || s.reason === 'reason.group.waitsEchelon'));
    expect(waits.length).toBeGreaterThan(0);
    for (const s of waits) { expect(s.phase).toBe('gather'); expect(s.inAssembly, `t ${s.t} group ${s.id}`).toBeGreaterThanOrEqual(Math.ceil(s.members * 0.5)); }
    for (const s of stood) if (s.state === 'ready') expect(['gather', 'stand', 'over']).toContain(s.phase);
  });

  it('`engaged` (executor): fire was exchanged; an assault, a hunt or a pin that only walks or stands is not engaged', () => {
    const eng = stood.filter((s) => s.state === 'engaged');
    for (const s of eng) expect(s.fought, `t ${s.t} group ${s.id} ${s.kind} ${s.reason}`).toBe(true);
    // (an assault that has not met anybody says moving)
    for (const s of stood) if (s.phase === 'assault' && !s.fought && s.seats * 2 >= s.seats0) expect(s.state === 'moving' || s.state === 'cut', `t ${s.t} group ${s.id} ${s.state}`).toBe(true);
  });

  it('`blocked` and `spent` (executor): no headway or a line that cannot hold; under half of the most it ever had', () => {
    for (const s of stood) {
      if (s.state === 'blocked') expect(['reason.group.pinned', 'reason.group.outmatched', 'reason.group.outweighed', 'reason.group.placeHeld']).toContain(s.reason);
      if (s.state === 'spent') expect(s.seats * 2 < s.seats0 || s.reason === 'reason.group.broken' || s.reason === 'reason.group.losses', `t ${s.t} group ${s.id} ${s.reason} ${s.seats}/${s.seats0}`).toBe(true);
      // (the measure never shrinks with a new task)
    }
    const by = new Map<number, number>();
    for (const s of stood) { expect(s.seats0).toBeGreaterThanOrEqual(by.get(s.id) ?? 0); by.set(s.id, Math.max(by.get(s.id) ?? 0, s.seats0)); }
  });

  it('`done` (executor): a first-echelon attack is done when its lead is through the depth of the area; a take when the place is ours', () => {
    for (const s of stood) if (s.state === 'done' && (s.kind === 'attack' || s.kind === 'exploit') && s.echelon === 0) expect(s.lead, `t ${s.t} group ${s.id}`).toBeGreaterThanOrEqual(0);
    for (const s of stood) if (s.kind === 'take' && s.state === 'done') { const o = w.objectives.find((p) => inArea(p.pos, s.area)); const own = takeOwner.find((x) => x.t === s.t); if (o && own && Math.hypot(o.pos.x - 1300, o.pos.z - 250) < 5) expect(own.owner).toBe(0); }
  });

  it('`fallback` (executor): one withdrawal; when the plan recuts the line the new area is where the group stands', () => {
    const same = (p: Area, q: Area): boolean => p.a.x === q.a.x && p.a.z === q.a.z && p.b.x === q.b.x && p.b.z === q.b.z;
    for (const id of new Set(stood.map((s) => s.id))) {
      const mine = stood.filter((s) => s.id === id && s.kind === 'hold');
      for (let i = 1; i < mine.length; i++) {
        // the look after the area became what the fallback was: no longer "back", and not sent further back in that look
        if (mine[i - 1].back && mine[i - 1].fallback && same(mine[i].area, mine[i - 1].fallback!)) { expect(mine[i].back, `t ${mine[i].t} group ${id}`).toBe(false); expect(['stand', 'march']).toContain(mine[i].phase); }
      }
    }
  });

  it('several groups on one need: each has its own part of the ground', () => {
    const byLook = new Map<number, Seen[]>();
    for (const s of seen) byLook.set(s.t, [...(byLook.get(s.t) ?? []), s]);
    for (const [t, rows] of byLook) {
      const wide = rows.filter((s) => (s.task.kind === 'hold' || s.task.kind === 'screen' || (s.task.kind === 'attack' && s.task.echelon === 0)) && len(s.task.area) > 1);
      const ids = wide.map((s) => s.task.id);
      expect(new Set(ids).size, `two groups share one wide task at t=${t}`).toBe(ids.length);
    }
  });
});
