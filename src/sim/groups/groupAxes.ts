import type { Faction } from '../types';
import type { V2 } from '../vec';

/** A live attack axis of a side, as the engineers read it (pontoon.ts: crossings on it; breach.ts: obstacles in front of it). */
export interface LiveAxis { readonly id: number; readonly points: readonly V2[]; readonly force: readonly number[] }

/** The attack axes under way: those of the battle groups' tasks (the player's arrows are among them). */
export function liveAxes(f: Faction): LiveAxis[] {
  const out: LiveAxis[] = [];
  for (const g of f.groups?.list ?? []) {
    const t = g.task;
    if (!t || (t.kind !== 'attack' && t.kind !== 'exploit') || !t.axis || t.axis.length < 2 || g.state === 'done' || g.state === 'spent') continue;
    out.push({ id: t.id, points: t.axis, force: g.members });
  }
  return out;
}
