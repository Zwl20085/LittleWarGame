import type { Faction, Personality } from './types';
import type { World } from './world';
import { thinkInvestment } from './econai';
import { doctrineWeights } from './doctrines';
import { thinkCityFronts } from './cityFronts';
import { COMMAND6_AB } from './groups/contracts';

const PERSONALITY_MUL: Record<Personality, Record<string, number>> = {
  balanced: {},
  armor: { light_tank: 1.5, medium_tank: 1.7, heavy_tank: 1.7, infantry: 0.8, supply_truck: 1.5 },
  infantry: { infantry: 1.25, mg: 1.6, engineer: 1.8, mortar: 1.3, light_tank: 0.7, medium_tank: 0.7 },
  artillery: { mortar: 1.6, howitzer: 1.6, heavy_tank: 0.7 },
  // 5.1 roster cut: motor_inf / recon retired; their share moved to the rifle squads (was motor_inf 3.5, infantry 0.55).
  mechanized: { light_tank: 1.5, medium_tank: 1.2, supply_truck: 1.4, infantry: 1.1, howitzer: 0.6, mortar: 0.8 },
};

export function personalityWeights(world: World, p: Personality): Record<string, number> {
  const base = world.data.rules.proposed_defaults.production_unit_weights;
  const mul = PERSONALITY_MUL[p];
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(base)) out[k] = Math.round(v * (mul[k] ?? 1) * 10) / 10;
  return out;
}

export function knownEnemyMix(world: World, f: number): { armor: number; total: number } {
  let armor = 0;
  let total = 0;
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.fixed || !world.isHostile(f, u.owner) || !world.knows(f, u)) continue;
    total++;
    if (u.def.kind === 'vehicle' && u.def.armorSide > 20) armor++;
  }
  return { armor, total };
}

/**
 * City planner: production mix (AI factions only — the player sets its own), and for every faction
 * (2.2: the player's fronts are run by their commanders too) front postures, the main effort and
 * reinforcement shares.
 */
export function thinkCity(world: World, f: Faction): void {
  if (!f.alive) return;
  if (!f.isPlayer) {
    // 3.0: the doctrine scales the personality mix (doctrines.ts).
    const w = doctrineWeights(world, f, personalityWeights(world, f.personality));
    const mix = knownEnemyMix(world, f.id);
    if (mix.total > 0 && mix.armor / mix.total > 0.2) {
      w.at_gun = (w.at_gun ?? 0) * 1.6;
      w.medium_tank = (w.medium_tank ?? 0) * 1.2;
    }
    f.weights = w;
  }
  if (!COMMAND6_AB.on) thinkCityFronts(world, f); // (6.0: the force plan moves whole groups and weighs their replacements, forcePlan.ts `refill`)
  // 2.2: wave-1 investment policy in economic buildings (econai.ts).
  thinkInvestment(world, f);
}
