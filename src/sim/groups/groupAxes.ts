import { attackAxes } from '../drawnOrders';
import type { Faction } from '../types';
import type { V2 } from '../vec';
import { COMMAND6_AB } from './contracts';

/** A live attack axis of a side, as the engineers read it (pontoon.ts: crossings on it; breach.ts: obstacles in front of it). */
export interface LiveAxis { readonly id: number; readonly points: readonly V2[]; readonly force: readonly number[] }

/** The attack axes under way: with COMMAND6_AB.on those of the battle groups' tasks (the player's arrows are among them), else the task board's. */
export function liveAxes(f: Faction): LiveAxis[] {
  if (!COMMAND6_AB.on) return attackAxes(f).filter((a) => a.state !== 'done' && a.state !== 'failed' && a.points.length >= 2);
  const out: LiveAxis[] = [];
  for (const g of f.groups?.list ?? []) {
    const t = g.task;
    if (!t || (t.kind !== 'attack' && t.kind !== 'exploit') || !t.axis || t.axis.length < 2 || g.state === 'done' || g.state === 'spent') continue;
    out.push({ id: t.id, points: t.axis, force: g.members });
  }
  return out;
}
