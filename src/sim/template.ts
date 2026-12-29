import type { TemplateParams, TemplateRules } from '../data/templateRules';
import { autoCommandActive } from './directive';
import { withinBounds } from './groups/groupProduction';
import { Rng } from './rng';
import type { Faction } from './types';
import type { World } from './world';

/**
 * THE TACTICAL TEMPLATE: one set of parameters for every commander (rules.json `templates`, data/templateRules.ts). A side is given
 * a numbered configuration at the start of the war, and `Faction.template` holds its resolved numbers. There are no styles beside
 * it: what a side builds, how superior it wants to be, how much it keeps back, raids or invests are these numbers, read where the
 * decision is made. The template never names a target: that is the war goal's alone (groups/campaignGoal.ts).
 *
 *   production, caps       cityai.ts, commands/production.ts (the player's own only if he chose a configuration)
 *   air                    purse.ts: the share of the income
 *   invest, upgrades       econai.ts, upgrades.ts: the automatics that have switches of their own
 *   the others             `steering`: whoever commands, the AI or the player's HQ while it commands by itself
 */
export interface TacticalTemplate extends TemplateParams {
  /** Number of the configuration it was made from, 1 ... */
  readonly set: number;
}

export type TemplateChoice = number | 'random';

const varied = (p: TemplateParams, share: number, rng: Rng): TemplateParams => {
  const v = (x: number): number => Math.round(x * (1 + share * (2 * rng.next() - 1)) * 1000) / 1000;
  return {
    ...p, production: Object.fromEntries(Object.entries(p.production).map(([k, x]) => [k, v(x)])),
    invest: v(p.invest), air: v(p.air), attack_ratio: v(p.attack_ratio), main_share: v(p.main_share), pincer: v(p.pincer), stay_ratio: Math.min(1, v(p.stay_ratio)), raid_share: Math.min(1, v(p.raid_share)), press_above: Math.max(1, v(p.press_above)),
  };
};

/**
 * The template of each slot. A chosen configuration is taken exactly; the others draw from a seed-shuffled deck of those nobody
 * chose (all different while they last), each with its numbers a little off. Deterministic per seed.
 */
export function drawTemplates(rules: TemplateRules, seed: number, n: number, choices?: readonly (TemplateChoice | undefined)[]): TacticalTemplate[] {
  const rng = new Rng((seed ^ 0x0d0c7e1a) | 0);
  const deck = rules.sets.map((_, i) => i + 1);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng.next() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const fixed = Array.from({ length: n }, (_, i) => { const c = choices?.[i]; return typeof c === 'number' && rules.sets[c - 1] ? c : null; });
  const free = deck.filter((d) => !fixed.includes(d));
  const pool = free.length > 0 ? free : deck;
  let k = 0;
  return fixed.map((c) => {
    const set = c ?? pool[k++ % pool.length];
    const p: TemplateParams = { ...rules.base, ...rules.sets[set - 1] };
    return { ...(c === null ? varied(p, rules.vary, rng) : p), set };
  });
}

/** The parameters whoever commands `f` now goes by: its template, or the neutral ones while the player commands himself. */
export const steering = (world: World, f: Faction): TemplateParams => (f.isPlayer && !autoCommandActive(world, f) ? world.data.rules.templates.base : f.template);

/** How the force plan is weighed: x FORCE.ratio and minRatio, x FORCE.reserveShare, x what an envelopment shuts in; `stay` instead of FORCE.loseRatio once an effort has gone in; `press`: the whole line goes forward (`press_above`, asked by stance.ts). */
export function planStyle(world: World, f: Faction): { ratio: number; reserve: number; pincer: number; stay: number; press: boolean } {
  const p = steering(world, f);
  return { ratio: p.attack_ratio / world.data.rules.templates.base.attack_ratio, reserve: 1 / p.main_share, pincer: p.pincer, stay: p.stay_ratio, press: !!f.stance?.press };
}

/** The production weights of a template, within the bounds that keep a group a group. */
export function templateWeights(world: World, p: Pick<TemplateParams, 'production'>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(world.data.rules.proposed_defaults.production_unit_weights)) out[k] = v * (p.production[k] ?? 1);
  return withinBounds(world, out);
}

/** The unit caps a side starts with, and goes back to: an AI's by its template, the player's the plain ones. */
export function startCaps(world: World, f: Pick<Faction, 'isPlayer' | 'template'>): Record<string, number> {
  const base = world.data.rules.proposed_defaults.production_unit_caps;
  if (f.isPlayer) return { ...base };
  return Object.fromEntries(Object.entries(base).map(([k, v]) => [k, Math.max(0, Math.round(v * (f.template.caps[k] ?? 1)))]));
}
