import { describe, expect, it } from 'vitest';
import type { Area, BattleGroup } from '../src/sim/groups/contracts';
import { dealGuns, type FireRow } from '../src/sim/groups/gunsDeal';

/** 6.0: which row of the plan a battery supports (groups/gunsDeal.ts). A row's place is known by its x: `foe` and `way` are read off it. */
const guns = (...ids: number[]): BattleGroup[] => ids.map((id) => ({ id }) as BattleGroup);
interface Row { key: string; main?: boolean; his?: boolean; line?: boolean; now?: boolean; soon?: boolean; formsIn?: number; foe?: number; way?: number }
function deal(gs: BattleGroup[], rows: Row[], had: Record<number, string> = {}, called: Record<number, string> = {}, mass?: number): Record<number, string> {
  const at = (i: number): Area => ({ a: { x: i, z: 0 }, b: { x: i, z: 0 }, depthM: 1 });
  const rs: FireRow[] = rows.map((r, i) => ({ key: r.key, main: r.main, his: r.his, line: !!r.line, now: !!r.now, soon: r.soon, formsIn: r.formsIn ?? 0, area: () => at(i) }));
  return Object.fromEntries([...dealGuns(gs, rs, { mass, had: (g) => had[g.id], called: (g) => called[g.id], inReach: (a) => rows[a.a.x].foe ?? 0, arrive: (_, a) => rows[a.a.x].way ?? 100 })].map(([id, r]) => [id, r.key]));
}
const walking: Row = { key: 'attack', formsIn: 900 };
const goneIn: Row = { key: 'attack', now: true, foe: 5 };
const attacked: Row = { key: 'hold:1', line: true, now: true, foe: 5 };
const threatened: Row = { key: 'hold:4', line: true, soon: true, foe: 5 };
const quiet: Row = { key: 'hold:2', line: true, foe: 5 };

describe('which row a battery supports', () => {
  it('a row with no ground of ours to stand on, or no way there clear of the enemy, is none for it: the next one; and none at all if there is no other', () => {
    const at = (i: number): Area => ({ a: { x: i, z: 0 }, b: { x: i, z: 0 }, depthM: 1 });
    const row = (key: string, i: number, area: Area | null = at(i)): FireRow => ({ key, line: true, now: key === 'hot', formsIn: 0, area: () => area });
    const go = (rs: FireRow[], shut: number[] = [], had?: string): string | undefined => dealGuns(guns(1), rs, { had: () => had, called: () => undefined, inReach: () => 5, arrive: () => 100, clear: (_, a) => !shut.includes(a.a.x) }).get(1)?.key;
    expect(go([row('hot', 0), row('quiet', 1)])).toBe('hot');
    expect(go([row('hot', 0, null), row('quiet', 1)])).toBe('quiet');
    expect(go([row('hot', 0), row('quiet', 1)], [0])).toBe('quiet');
    expect(go([row('hot', 0), row('quiet', 1)], [0], 'hot')).toBe('quiet'); // (also when it is on its way there already)
    expect(go([row('hot', 0), row('quiet', 1)], [0, 1])).toBeUndefined();
  });
  it('a line under attack comes before an attack that is still walking, and before a quiet line', () => {
    expect(deal(guns(1), [walking, quiet, attacked])).toEqual({ 1: 'hold:1' });
    expect(deal(guns(1), [walking, quiet])).toEqual({ 1: 'hold:2' });
    expect(deal(guns(1), [walking])).toEqual({ 1: 'attack' });
  });
  it('an attack that has gone in, or is at its start line first, comes before a quiet line', () => {
    expect(deal(guns(1), [quiet, goneIn])).toEqual({ 1: 'attack' });
    expect(deal(guns(1), [quiet, { ...walking, formsIn: 50 }])).toEqual({ 1: 'attack' });
  });
  it('a line that is only threatened gets it while the attack walks, and gives it up when the attack stands or goes in', () => {
    expect(deal(guns(1), [walking, quiet, threatened])).toEqual({ 1: 'hold:4' });
    expect(deal(guns(1), [threatened, { ...walking, formsIn: 50 }], { 1: 'hold:4' })).toEqual({ 1: 'attack' });
    expect(deal(guns(1), [threatened, goneIn], { 1: 'hold:4' })).toEqual({ 1: 'attack' });
    expect(deal(guns(1), [threatened, goneIn], { 1: 'attack' })).toEqual({ 1: 'attack' });
  });
  it('called to an attack about to stand, it does not turn round as it comes nearer', () => {
    const near: Row = { ...walking, formsIn: 50, way: 20 };
    expect(deal(guns(1), [threatened, near], { 1: 'attack' })).toEqual({ 1: 'hold:4' });
    expect(deal(guns(1), [threatened, near], { 1: 'attack' }, { 1: 'attack' })).toEqual({ 1: 'attack' });
  });
  it('it is not taken from an attack that has gone in while an enemy is in reach there; with nobody in reach it is free', () => {
    expect(deal(guns(1), [attacked, goneIn], { 1: 'attack' })).toEqual({ 1: 'attack' });
    expect(deal(guns(1), [attacked, { ...goneIn, foe: 0 }], { 1: 'attack' })).toEqual({ 1: 'hold:1' });
  });
  it('on a quiet line it stays, whoever has more before him, and leaves for a line under attack', () => {
    const more: Row = { key: 'hold:3', line: true, foe: 50 };
    expect(deal(guns(1), [quiet, more], { 1: 'hold:2' })).toEqual({ 1: 'hold:2' });
    expect(deal(guns(1), [quiet, attacked], { 1: 'hold:2' })).toEqual({ 1: 'hold:1' });
    expect(deal(guns(1, 2), [quiet, attacked], { 1: 'hold:2' })).toEqual({ 1: 'hold:2', 2: 'hold:1' }); // (the free one goes)
  });
  it('an attack the player ordered comes before those of the HQ, from his order on, and after a line under attack', () => {
    const player: Row = { key: 'player:9', now: true, his: true };
    expect(deal(guns(1), [goneIn, player, quiet])).toEqual({ 1: 'player:9' });
    expect(deal(guns(1), [player, attacked])).toEqual({ 1: 'hold:1' });
  });
  it('two batteries go to two rows; a line with nobody in reach gets none', () => {
    expect(deal(guns(1, 2), [goneIn, attacked])).toEqual({ 1: 'hold:1', 2: 'attack' });
    expect(deal(guns(1), [{ ...attacked, foe: 0 }, { ...quiet, foe: 0 }])).toEqual({});
  });
  it('the main effort gets its mass before a quiet line gets one, from those lines too, and only when it stands; a line broken into still comes first', () => {
    const main: Row = { ...goneIn, main: true };
    const near: Row = { ...threatened, foe: 50 };
    expect(Object.values(deal(guns(1, 2, 3, 4), [main, near, quiet], {}, {}, 3)).sort()).toEqual(['attack', 'attack', 'attack', 'hold:4']);
    expect(Object.values(deal(guns(1, 2, 3), [main, attacked, quiet], {}, {}, 2)).sort()).toEqual(['attack', 'attack', 'hold:1']);
    expect(deal(guns(1, 2, 3), [main, near, quiet], { 1: 'attack', 2: 'hold:4', 3: 'hold:2' }, {}, 2)).toEqual({ 1: 'attack', 2: 'attack', 3: 'hold:4' });
    expect(deal(guns(1, 2), [{ ...walking, main: true }, near, quiet], {}, {}, 2)).toEqual({ 1: 'hold:4', 2: 'hold:2' });
  });
  it('... and before his smaller strikes, from those as well', () => {
    const main: Row = { ...goneIn, main: true };
    const sally: Row = { ...goneIn, key: 'sally:3', foe: 200 };
    expect(Object.values(deal(guns(1, 2, 3, 4), [sally, main], {}, {}, 3)).sort()).toEqual(['attack', 'attack', 'attack', 'sally:3']);
    expect(deal(guns(1, 2), [sally, main], { 1: 'sally:3', 2: 'attack' }, {}, 2)).toEqual({ 1: 'attack', 2: 'attack' });
    expect(deal(guns(1, 2), [sally, main], { 1: 'sally:3', 2: 'attack' }, {}, 1)).toEqual({ 1: 'sally:3', 2: 'attack' });
  });
});
