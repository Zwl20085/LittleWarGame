import type { Area, BattleGroup } from './contracts';

/**
 * WHICH ROW OF THE PLAN A BATTERY SUPPORTS (forcePlan.ts asks at every look): fire goes where it is needed, by what is known.
 *
 *   0  a held line that is broken into, with a known enemy in reach of the guns' place for it
 *   1  an attack that has gone in, or that is at its start line before the battery could be there; the player's from his order on
 *   2  a held line that is threatened, with a known enemy in reach
 *   3  any other held line with a known enemy in reach
 *   4  an attack still on its way to its start line
 *
 * (Some stretch is threatened nearly always: put before the attack, it left the attack without a gun for whole wars. So the
 * guns fire for the line while the attack walks, and are with the attack when it stands.)
 *
 * A battery stays with its row while an enemy is in reach there; from ranks 2 and 3 it leaves for a row of a better rank that has
 * no battery. Every other is dealt anew: rows without a battery first, in the order of the ranks; then where most of the enemy is in reach for
 * each battery there; then the shorter way. A battery called to an attack stays called ("before it could be there" would no longer hold
 * once it is on its way, and it would turn round). There is no timer and no margin: it moves when one of these facts changes.
 */
export interface FireRow {
  key: string;
  /** Held ground, or an attack. */
  line: boolean;
  /** Line: broken into. Attack: gone in. */
  now: boolean;
  /** Line: threatened. */
  soon?: boolean;
  /** Attack: how long until its last group is at the start line (s). */
  formsIn: number;
  /** An attack the player ordered: before the HQ's own of the same rank. */
  his?: boolean;
  /** Where the guns stand for it. */
  area: (g: BattleGroup) => Area;
}
export interface FireFacts {
  /** The row it was given at the last look. */
  had: (g: BattleGroup) => string | undefined;
  /** The attack it was called to while that was of rank 1. */
  called: (g: BattleGroup) => string | undefined;
  /** Worth of the enemies known in reach of its guns from there. */
  inReach: (area: Area, g: BattleGroup) => number;
  arrive: (g: BattleGroup, area: Area) => number;
}

export function dealGuns(guns: readonly BattleGroup[], rows: readonly FireRow[], facts: FireFacts): Map<number, { key: string; called: boolean }> {
  const out = new Map<number, { key: string; called: boolean }>();
  const n = new Map<string, number>();
  const give = (g: BattleGroup, r: { key: string; rank: number }): void => { out.set(g.id, { key: r.key, called: r.rank === 1 }); n.set(r.key, (n.get(r.key) ?? 0) + 1); };
  const seen = guns.map((g) => ({ g, had: facts.had(g), at: rows.map((r) => {
    const area = r.area(g);
    const way = facts.arrive(g, area);
    const foe = facts.inReach(area, g);
    return { key: r.key, foe, way, his: !!r.his, rank: r.line ? (foe <= 0 ? -1 : r.now ? 0 : r.soon ? 2 : 3) : r.now || facts.called(g) === r.key || r.formsIn <= way ? 1 : 4 };
  }).filter((x) => x.rank >= 0) }));
  type Seen = (typeof seen)[number];
  const held = (x: Seen): Seen['at'][number] | undefined => x.at.find((r) => r.key === x.had && r.foe > 0);
  /** The row of rank 2 or 3 it is at. */
  const lineHeld = (x: Seen): Seen['at'][number] | undefined => { const h = held(x); return h && (h.rank === 2 || h.rank === 3) ? h : undefined; };
  const best = (from: Seen['at']): Seen['at'][number] | undefined => {
    const m = (r: Seen['at'][number]): number => n.get(r.key) ?? 0;
    // (an attack on its way is no better served by a second battery than by none: it comes last in any case)
    return [...from].sort((p, q) => Number(p.rank === 4) - Number(q.rank === 4) || m(p) - m(q) || p.rank - q.rank || Number(q.his) - Number(p.his) || q.foe / (1 + m(q)) - p.foe / (1 + m(p)) || p.way - q.way || (p.key < q.key ? -1 : 1))[0];
  };
  for (const x of seen) { const h = held(x); if (h && h.rank <= 1) give(x.g, h); }
  for (const x of seen) if (!out.has(x.g.id) && !lineHeld(x)) { const b = best(x.at); if (b) give(x.g, b); }
  for (const x of seen) { const h = lineHeld(x); if (h && !out.has(x.g.id)) give(x.g, best(x.at.filter((r) => r.rank < h.rank && !n.get(r.key))) ?? h); }
  return out;
}
