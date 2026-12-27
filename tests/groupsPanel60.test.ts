import { describe, expect, it } from 'vitest';
import type { BattleGroup, GroupTaskKind } from '../src/sim/groups/contracts';
import { SECTIONS, sectionOf } from '../src/ui/groupsPanel';

describe('6.0 the groups list: every group is in a section', () => {
  it('the sections add up to the groups: every kind of task, the player own, none, and a kind nobody has heard of', () => {
    const kinds: GroupTaskKind[] = ['hold', 'attack', 'exploit', 'block', 'screen', 'garrison', 'reserve', 'support', 'withdraw', 'breakout', 'raid', 'take', 'pin'];
    const gs = [
      ...kinds.map((kind) => ({ task: { kind } as BattleGroup['task'] })),
      { task: { kind: 'attack', byPlayer: true } as BattleGroup['task'] },
      { task: null },
      { task: { kind: 'newKind' as GroupTaskKind } as BattleGroup['task'] },
    ] as Pick<BattleGroup, 'task'>[];
    const count = new Map<string, number>();
    for (const g of gs) count.set(sectionOf(g), (count.get(sectionOf(g)) ?? 0) + 1);
    // every key the groups fall under is a section that is drawn, and the sections hold them all
    for (const k of count.keys()) expect(SECTIONS as string[]).toContain(k);
    expect((SECTIONS as string[]).reduce((n, k) => n + (count.get(k) ?? 0), 0)).toBe(gs.length);
    expect(count.get('take')).toBe(1);
    expect(count.get('own')).toBe(1);
    expect(count.get('none')).toBe(2);
  });
});
