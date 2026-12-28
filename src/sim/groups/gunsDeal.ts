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
 * THE MAIN EFFORT GETS ITS MASS FIRST: `massShare` of the batteries (at least one) fire for the attack of the plan's operation, before any line that is
 * not broken into gets one, and as soon as the attack stands. (One each to every row that asked, no attack ever had more than one battery before it,
 * and nothing was shot open: the front only grew thicker.)
 *
 * A battery stays with its row while an enemy is in reach there; from ranks 2 and 3 it leaves for a row of a better rank that has
 * no battery, or for the main effort that lacks its mass. Every other is dealt anew: rows without a battery first, in the order of the ranks; then where most of the enemy is in reach for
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
  /** The attack of the plan's operation: it gets its mass (FireFacts.mass). */
  main?: boolean;
  /** An attack the player ordered: before the HQ's own of the same rank. */
  his?: boolean;
  /** Where the guns stand for it (`on`: it has that row already); null: nowhere on ground that is ours to stand on (groupFires.firingGround). */
  area: (g: BattleGroup, on: boolean) => Area | null;
}
export interface FireFacts {
  /** The row it was given at the last look. */
  had: (g: BattleGroup) => string | undefined;
  /** The attack it was called to while that was of rank 1. */
  called: (g: BattleGroup) => string | undefined;
  /** Worth of the enemies known in reach of its guns from there. */
  inReach: (area: Area, g: BattleGroup) => number;
  arrive: (g: BattleGroup, area: Area) => number;
  /** So many batteries fire for the main effort before the quiet lines get one (default 1: as every other row). */
  mass?: number;
  /** Is the way there clear of the enemy (groupFires.gunsWay)? Asked of the row it would be given. `on`: it has that row already. */
  clear?: (g: BattleGroup, area: Area, on: boolean) => boolean;
}

export function dealGuns(guns: readonly BattleGroup[], rows: readonly FireRow[], facts: FireFacts): Map<number, { key: string; called: boolean; area: Area }> {
  const out = new Map<number, { key: string; called: boolean; area: Area }>();
  const n = new Map<string, number>();
  const give = (g: BattleGroup, r: Seen['at'][number]): void => { out.set(g.id, { key: r.key, called: r.rank === 1, area: r.area! }); n.set(r.key, (n.get(r.key) ?? 0) + 1); };
  const seen = guns.map((g) => ({ g, had: facts.had(g), at: rows.map((r) => {
    const area = r.area(g, facts.had(g) === r.key);
    if (!area) return { key: r.key, foe: 0, way: 0, his: false, main: false, rank: -1, area };
    const way = facts.arrive(g, area);
    const foe = facts.inReach(area, g);
    return { key: r.key, foe, way, his: !!r.his, main: !!r.main, rank: r.line ? (foe <= 0 ? -1 : r.now ? 0 : r.soon ? 2 : 3) : r.now || facts.called(g) === r.key || r.formsIn <= way ? 1 : 4, area };
  }).filter((x) => x.rank >= 0) }));
  type Seen = (typeof seen)[number];
  // (a row it cannot get to without driving past the enemy is none for it; asked only of the rows it comes to)
  const clear = new Map<object, boolean>();
  const open = (g: BattleGroup, r: Seen['at'][number], on: boolean): boolean => { let v = clear.get(r); if (v === undefined) clear.set(r, (v = facts.clear?.(g, r.area!, on) ?? true)); return v; };
  const held = (x: Seen): Seen['at'][number] | undefined => x.at.find((r) => r.key === x.had && r.foe > 0 && open(x.g, r, true));
  /** The row of rank 2 or 3 it is at. */
  const lineHeld = (x: Seen): Seen['at'][number] | undefined => { const h = held(x); return h && (h.rank === 2 || h.rank === 3) ? h : undefined; };
  const mains = new Set(rows.filter((r) => r.main).map((r) => r.key));
  const massed = (): number => [...n].reduce((k, [key, v]) => k + (mains.has(key) ? v : 0), 0);
  /** The main effort, as long as it lacks its mass. */
  const wants = (r: Seen['at'][number]): boolean => r.rank === 1 && r.main && massed() < (facts.mass ?? 1);
  const best = (from: Seen['at'], g: BattleGroup): Seen['at'][number] | undefined => {
    const m = (r: Seen['at'][number]): number => n.get(r.key) ?? 0;
    // (as long as the main effort lacks its mass, another battery there counts like the first)
    const lacking = (r: Seen['at'][number]): number => (wants(r) ? 0 : m(r));
    // (an attack on its way is no better served by a second battery than by none: it comes last in any case)
    return [...from].sort((p, q) => Number(p.rank === 4) - Number(q.rank === 4) || lacking(p) - lacking(q) || p.rank - q.rank || Number(q.his) - Number(p.his) || Number(wants(q)) - Number(wants(p)) || q.foe / (1 + m(q)) - p.foe / (1 + m(p)) || p.way - q.way || (p.key < q.key ? -1 : 1)).find((r) => open(g, r, facts.had(g) === r.key));
  };
  // (a battery at another strike of his own, a sally or a counter-attack, leaves it for a main effort that lacks its mass)
  const other = (h: Seen['at'][number]): boolean => h.rank === 1 && !h.main && !h.his;
  for (const x of seen) { const h = held(x); if (h && h.rank <= 1 && !other(h)) give(x.g, h); }
  for (const x of seen) { const h = held(x); if (h && other(h)) give(x.g, best(x.at.filter((r) => wants(r) && r.foe > 0), x.g) ?? h); }
  for (const x of seen) if (!out.has(x.g.id) && !lineHeld(x)) { const b = best(x.at, x.g); if (b) give(x.g, b); }
  for (const x of seen) { const h = lineHeld(x); if (h && !out.has(x.g.id)) give(x.g, best(x.at.filter((r) => r.rank < h.rank && (!n.get(r.key) || wants(r))), x.g) ?? h); }
  return out;
}
