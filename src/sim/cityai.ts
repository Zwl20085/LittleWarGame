import type { Faction, Personality } from './types';
import type { World } from './world';
import { thinkInvestment } from './econai';
import { doctrineWeights } from './doctrines';
import { withinBounds } from './groups/groupProduction';

const PERSONALITY_MUL: Record<Personality, Record<string, number>> = {
  balanced: {},
  // (each a face of its own; the bounds of groupProduction.ts hold on top)
  armor: { medium_tank: 1.7, heavy_tank: 1.7, infantry: 0.8, at_gun: 0.8 },
  infantry: { infantry: 1.25, mg: 1.5, engineer: 1.5, mortar: 1.3, light_tank: 0.6, medium_tank: 0.6, heavy_tank: 0.6 },
  artillery: { mortar: 1.5, howitzer: 1.5, at_gun: 1.3, infantry: 0.85, light_tank: 0.7, heavy_tank: 0.7 },
  // (tracks and few on foot: light and medium, no heavies to wait for, no guns to tow)
  mechanized: { light_tank: 1.7, medium_tank: 1.4, heavy_tank: 0.6, infantry: 0.75, mg: 1.2, at_gun: 0.8, howitzer: 0.6, mortar: 0.6 },
};

/** The weights of a personality (an HQ's, the player's choice at the start, his presets), within the bounds that keep a group a group. */
export function personalityWeights(world: World, p: Personality): Record<string, number> {
  const base = world.data.rules.proposed_defaults.production_unit_weights;
  const mul = PERSONALITY_MUL[p];
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(base)) out[k] = Math.round(v * (mul[k] ?? 1) * 10) / 10;
  return withinBounds(world, out);
}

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
    // 3.0: the doctrine scales the personality mix (doctrines.ts).
    const w = doctrineWeights(world, f, personalityWeights(world, f.personality));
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
