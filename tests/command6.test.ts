import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { GROUP_PARTY } from '../src/sim/crossingArbiter';
import { groupsOf, setTask } from '../src/sim/groups/battleGroups';
import { groupCut } from '../src/sim/groups/command6';
import { COMMAND6_AB } from '../src/sim/groups/contracts';
import { groupPhase, unitTaskOf } from '../src/sim/groups/groupExec';
import { createMatch, step } from '../src/sim/sim';

/** 6.0: the one entry of the command structure for a side (groups/command6.ts), on a real match. */
const data = loadGameData();
const match = () => createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true } as never);

afterEach(() => { COMMAND6_AB.on = false; GROUP_PARTY.of = null; });

describe('6.0 command6: the entry of a side', () => {
  it('switch on: the register, the plan, the fires and the groups run every second; a task reaches every member as an area at Unit.order6', () => {
    COMMAND6_AB.on = true;
    const m = match();
    const w = m.world;
    for (let i = 0; i < 3 * w.tickHz; i++) step(m);
    const groups = groupsOf(w, 0);
    expect(groups.length).toBeGreaterThan(0);
    const g = groups.find((x) => x.kind === 'infantry' && x.members.length >= 4) ?? groups[0];
    // a task by hand (as the player's panel gives it): hold a line 300 m in front of where the group stands
    const c = { ...g.centre };
    setTask(w, g, { kind: 'hold', area: { a: { x: c.x + 300, z: c.z - 200 }, b: { x: c.x + 300, z: c.z + 200 }, depthM: 80 }, facing: 0, level: 3, byPlayer: true });
    for (let i = 0; i < 2 * w.tickHz; i++) step(m);
    expect(g.task?.byPlayer).toBe(true); // the force plan left the player's task alone
    expect(groupPhase(g)).toBe('stand');
    // detachments to places (whole step): every squad out for a place has that place as its area, the place is not ours and no two go to the same one
    const out = Object.entries(g.exec?.detach ?? {});
    for (const [id, p] of out) {
      const o = w.objectives.find((q) => Math.hypot(q.pos.x - p.pos.x, q.pos.z - p.pos.z) < 1);
      expect(o, `place of ${id}`).toBeDefined();
      expect(o!.owner).not.toBe(0);
      expect(unitTaskOf(w, Number(id))!.purpose).toBe('take');
      expect(Math.hypot(unitTaskOf(w, Number(id))!.area.a.x - p.pos.x, unitTaskOf(w, Number(id))!.area.a.z - p.pos.z)).toBeLessThan(1);
    }
    expect(new Set(out.map(([, p]) => `${p.pos.x}|${p.pos.z}`)).size).toBe(out.length);
    expect(out.length).toBeLessThan(g.members.length);
    const live = g.members.filter((id) => (w.units.get(id)?.hp ?? 0) > 0);
    expect(live.length).toBeGreaterThan(0);
    for (const id of live) {
      const t = unitTaskOf(w, id);
      expect(t, `unit ${id}`).not.toBeNull();
      expect(t!.groupId).toBe(g.id);
      expect(t!.area.depthM).toBeGreaterThanOrEqual(60);
      expect(w.units.get(id)!.order6).toBe(t);
    }
    expect(['moving', 'ready', 'engaged', 'blocked']).toContain(g.state);
    expect(g.reason.startsWith('reason.group.')).toBe(true);
    // the plan on the group is plain data: it survives JSON as it is
    const exec = (g as unknown as { exec: unknown }).exec;
    expect(JSON.parse(JSON.stringify(exec))).toEqual(exec);
    // a far task: the group marches as a body, every member with the same leg and purpose move; at a crossing it is one party
    setTask(w, g, { kind: 'hold', area: { a: { x: c.x + 1500, z: c.z - 200 }, b: { x: c.x + 1500, z: c.z + 200 }, depthM: 80 }, facing: 0, level: 3, byPlayer: true });
    for (let i = 0; i < 2 * w.tickHz; i++) step(m);
    if (groupPhase(g) === 'march') {
      const legs = new Set(live.filter((id) => (w.units.get(id)?.hp ?? 0) > 0 && !g.exec?.detach?.[id]).map((id) => JSON.stringify(unitTaskOf(w, id)!.area)));
      expect(legs.size).toBe(1);
      // (who is out for a place finishes it and is not part of the column)
      const first = live.find((id) => (w.units.get(id)?.hp ?? 0) > 0 && !g.exec?.detach?.[id])!;
      expect(unitTaskOf(w, first)!.purpose).toBe('move');
      // (toward the task, or to the staging point of a crossing on the way: not the ground it stands on)
      expect(Math.hypot(unitTaskOf(w, first)!.area.a.x - c.x, unitTaskOf(w, first)!.area.a.z - c.z)).toBeGreaterThan(30);
    }
    expect(GROUP_PARTY.of?.(w.units.get(live[0])!)).toBe(g.id);
    expect(groupCut(w, g)).toBe(false);
    // 20 more seconds of the whole step with the switch on: nothing throws
    for (let i = 0; i < 20 * w.tickHz; i++) step(m);
    expect(w.time).toBeGreaterThan(26);
  }, 120000);

  it('switch off: no group, no order, no party', () => {
    const m = match();
    for (let i = 0; i < 3 * m.world.tickHz; i++) step(m);
    expect(groupsOf(m.world, 0).length).toBe(0);
    expect([...m.world.units.values()].some((u) => u.order6 !== undefined)).toBe(false);
    expect(GROUP_PARTY.of).toBeNull();
  }, 60000);
});
