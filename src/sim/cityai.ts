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
 * THE MIX ANSWERS THE ENEMY'S. Shares are those of armour among what is known of him: about 0.12 is an ordinary army, 0.05 one of
 * foot and guns, 0.18 one of tanks. Found in whole wars, each mix against each of the three (pop left after 25 minutes, both seats):
 * mortars win against foot and guns and lose against tanks; more AT guns than an ordinary army has lose against everybody, tanks
 * included, and more tanks of one's own do as well.
 */
export const ENEMY_MIX = {
  /** What is known of him is weighed against so many units of an ordinary army, of this share of armour: the first tank met does not turn the production round. */
  plain: 0.12,
  plainUnits: 25,
  /** AT guns stand in proportion to his armour: x 1 at this share, held within `atGun`. */
  atPar: 0.16,
  atGun: [0.6, 2] as readonly [number, number],
  /** Mortars: x the first up to the first share, x the second from the second share on, between them in a line. */
  mortarAt: [0.06, 0.18] as readonly [number, number],
  mortar: [1.8, 0.9] as readonly [number, number],
};

/** The weights `w`, turned toward what the enemy is made of. */
export function answerMix(w: Readonly<Record<string, number>>, mix: { readonly armor: number; readonly total: number }): Record<string, number> {
  const E = ENEMY_MIX;
  const share = (mix.armor + E.plain * E.plainUnits) / (mix.total + E.plainUnits);
  const k = Math.max(0, Math.min(1, (share - E.mortarAt[0]) / (E.mortarAt[1] - E.mortarAt[0])));
  return {
    ...w,
    at_gun: (w.at_gun ?? 0) * Math.max(E.atGun[0], Math.min(E.atGun[1], share / E.atPar)),
    mortar: (w.mortar ?? 0) * (E.mortar[0] + (E.mortar[1] - E.mortar[0]) * k),
  };
}

/**
 * City planner: the production mix of an AI side (the player sets his own) and its economy.
 */
export function thinkCity(world: World, f: Faction): void {
  if (!f.alive) return;
  if (!f.isPlayer) {
    f.weights = withinBounds(world, answerMix(templateWeights(world, f.template), knownEnemyMix(world, f.id)));
  }
  // 2.2: wave-1 investment policy in economic buildings (econai.ts).
  thinkInvestment(world, f);
}
