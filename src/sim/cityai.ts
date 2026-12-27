import type { Faction } from './types';
import type { World } from './world';
import { thinkInvestment } from './econai';
import { templateWeights } from './template';
import { withinBounds } from './groups/groupProduction';

/** What the armies `f` has met are made of: everybody it knows of (knownFoes.ts), not only who is in sight. */
export function knownEnemyMix(world: World, f: number): { armor: number; total: number } {
  let armor = 0;
  let total = 0;
  for (const id in world.factions[f].command.defence?.known ?? {}) {
    const u = world.unitAlive(Number(id));
    if (!u || u.fixed || !world.isHostile(f, u.owner)) continue;
    total++;
    if (u.def.kind === 'vehicle' && u.def.armorSide > 20) armor++;
  }
  return { armor, total };
}

/**
 * City planner: the production mix of an AI side (the player sets his own) and its economy.
 */
export function thinkCity(world: World, f: Faction): void {
  if (!f.alive) return;
  if (!f.isPlayer) {
    const w = templateWeights(world, f.template);
    const mix = knownEnemyMix(world, f.id);
    // (the more of what he knows of the enemy is armour, the more AT guns: all of it from 30 % on)
    const seen = mix.total > 0 ? Math.min(1, mix.armor / mix.total / 0.3) : 0;
    w.at_gun = (w.at_gun ?? 0) * (1 + 0.6 * seen);
    w.medium_tank = (w.medium_tank ?? 0) * (1 + 0.2 * seen);
    f.weights = withinBounds(world, w);
  }
  // 2.2: wave-1 investment policy in economic buildings (econai.ts).
  thinkInvestment(world, f);
}
