
import type { BattleGroup, GroupKind, GroupState, GroupTask } from '@plan/contracts';
import { applyPlan, FORCE, newPlanMemory, planForce, type OpOption, type PlanInput, type PlanMemory, type Stretch } from '@plan/forcePlan';
import { matchStretches, newStretchBook } from '@plan/stretches';

/**
 * 6.0 the HQ's force plan (docs/ARCHITECTURE_6.md 3.2): hand-made groups, no World.
 * The line runs north - south at x = 0, the enemy is in the east (facing 0). Stretches of 400 m.
 */
const W = 100; // a group's worth
const grp = (id: number, x: number, z: number, o: Partial<BattleGroup> = {}): BattleGroup => ({ id, owner: 0, kind: 'infantry' as GroupKind, name: `g${id}`, members: [id], task: null, state: 'ready' as GroupState, reason: '', stateAt: 0, centre: { x, z }, strength: 1, have: {}, refill: 1, merged: [], ...o });
const stretch = (id: number, o: Partial<Stretch> = {}): Stretch => ({ id, area: { a: { x: 0, z: id * 400 }, b: { x: 0, z: id * 400 + 400 }, depthM: 200 }, facing: 0, floor: 0.3 * W, hold: W, enemy: W, threat: 0, ...o });
const single = (id: number, s: number, enemy: number, worth = 1): OpOption => ({ id, kind: 'single', entry: { x: 0, z: s * 400 + 200 }, axis: [{ x: -100, z: s * 400 + 200 }, { x: 900, z: s * 400 + 200 }], ground: { x: 300, z: s * 400 + 200 }, enemy, worth });
const line = (n: number, perStretch = 1, extra = 0): BattleGroup[] => {
  const out: BattleGroup[] = [];
  let id = 1;
  for (let s = 0; s < n; s++) for (let k = 0; k < perStretch; k++) out.push(grp(id++, -50 - k * 60, s * 400 + 200));
  for (let k = 0; k < extra; k++) out.push(grp(id++, -600, (n * 400) / 2 + k * 30));
  return out;
};
const input = (groups: BattleGroup[], stretches: Stretch[], options: OpOption[] = [], o: Partial<PlanInput> = {}): PlanInput => ({ owner: 0, now: 0, groups, stretches, options, bold: 0, worth: () => W, ...o });
const kinds = (p: { tasks: Map<number, GroupTask> }): Record<string, number> => { const r: Record<string, number> = {}; for (const t of p.tasks.values()) r[t.kind] = (r[t.kind] ?? 0) + 1; return r; };
const table = (p: { tasks: Map<number, GroupTask> }): string => [...p.tasks].sort((a, b) => a[0] - b[0]).map(([g, t]) => `${g}:${t.kind}#${t.id}r${t.revision}`).join(' ');
const mid2 = (a: { a: { x: number; z: number }; b: { x: number; z: number } }) => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const step = (inp: PlanInput, m: PlanMemory) => { const p = planForce(inp, m); applyPlan(inp.groups, p); return p; };


const show = (n: string, p: any, m: any) => console.log(n, '| idle', p.idle, '| main', p.main?.option.id, JSON.stringify(p.main?.first), 'sec', JSON.stringify(p.main?.second), 'res', JSON.stringify(p.reserve), '|', [...p.tasks].map(([g, t]: any) => `${g}:${m.given[g]}/${t.kind}[${Math.round(t.area.a.x)},${Math.round(t.area.a.z)}-${Math.round(t.area.b.z)}]`).join(' '), '| ref', p.refused?.join(';'), '| end', JSON.stringify((m.ended ?? []).slice(-1)));
const S6 = (o: any = () => ({})) => [0, 1, 2, 3, 4, 5].map((i) => stretch(i, o(i)));
{ const m = newPlanMemory(); show('A', planForce(input(line(6, 1, 6), S6(), [single(1, 2, 2 * W)]), m), m); }
{ const m = newPlanMemory(); const g = line(6, 1, 6); const p = step(input(g, S6(), [single(1, 2, 2 * W)]), m); g.find((x) => x.id === p.main!.first[0][0])!.state = 'blocked'; show('B', step(input(g, S6(), [single(1, 2, 5 * W)], { now: 100 }), m), m); }
{ const m = newPlanMemory(); show('C', planForce(input(line(6, 1, 2), S6((i: number) => i === 3 ? { shoulder: true } : {})), m), m); }
{ const takes = [{ id: 1, pos: { x: 600, z: 300 } }, { id: 2, pos: { x: 600, z: 700 } }, { id: 3, pos: { x: 2500, z: 2000 }, far: true }]; const opt = [single(1, 2, 2 * W)]; const st = (o: any = () => ({})) => S6((i: number) => ({ hold: 0.3 * W, ...o(i) }));
  const m = newPlanMemory(); const g = line(6, 1, 3); show('D1', step(input(g, st(), opt, { takes } as any), m), m); show('D2', step(input(g, st((i: number) => i < 3 ? { threatened: true, threat: 1 } : {}), opt, { takes, now: 1 } as any), m), m); }
{ const m = newPlanMemory(); const g = line(6, 1, 3); show('E1', step(input(g, S6()), m), m); console.log(JSON.stringify(m.resAt)); show('E2', step(input(g, S6(), [], { now: 5, counter: { pos: { x: -200, z: 1000 }, enemy: 5 * W } }), m), m); console.log(JSON.stringify(m.resAt)); }
{ const m = newPlanMemory(); const q = (i: number, o: any = {}) => stretch(i, { hold: 0.3 * W, ...o }); const g = line(6, 1, 2); const K = [0, 1, 2, 3, 4, 5]; show('F1', step(input(g, K.map((i) => q(i))), m), m); show('F2', step(input(g, K.map((i) => q(i)), [], { now: 1 }), m), m); show('F3', step(input(g, K.map((i) => q(i, i === 3 ? { attacked: true, threat: 3, hold: 2 * W, enemy: 2 * W } : {})), [], { now: 2 }), m), m); }
{ const g = line(4, 1, 2); const mine: any = { id: 999, kind: 'attack', area: { a: { x: 500, z: 0 }, b: { x: 500, z: 0 }, depthM: 100 }, facing: 0, level: 3, byPlayer: true, revision: 4 }; g[1].task = mine; g[5].task = { ...mine, id: 998, kind: 'hold' }; const m = newPlanMemory(); const st = [0, 1, 2, 3].map((i) => stretch(i)); for (let k = 0; k < 3; k++) show('G' + k, step(input(g, st, [single(1, 2, W)], { now: k * 10 }), m), m); show('G4', step(input(g, st, [], { now: 40 }), m), m); }
{ const m = newPlanMemory(); const st = S6().map((x) => ({ ...x, hold: 0.3 * W })); const g = [...line(6, 1), grp(30, -2500, 1000), grp(31, -2500, 1400)]; const p = step(input(g, st), m); show('H1', p, m); g.find((x) => x.id === 30)!.state = 'moving'; g.find((x) => x.id === 31)!.state = 'moving'; show('H2', step(input(g, st, [single(1, 2, W)], { now: 1 }), m), m); }
{ const groups = line(6, 1, 6); const st = S6(); const m = newPlanMemory(); const p = step(input(groups, st, [single(1, 2, W)]), m); show('J1', p, m); for (const id of p.main!.first[0]) groups.find((g) => g.id === id)!.state = 'blocked'; for (const t of [50, 60, 61, 62, 70]) { show('J' + t, step(input(groups, st, [single(1, 2, W)], { now: t }), m), m); console.log(JSON.stringify([m.failed, m.failedForce])); if (t === 62) for (const g of groups) g.state = 'ready'; } }
