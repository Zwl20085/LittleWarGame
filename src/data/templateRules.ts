/**
 * rules.json `templates`: ONE tactical template (sim/template.ts). `base` is the whole set of parameters; a numbered
 * configuration in `sets` changes some of them. There is no other kind of commander: how a side fights follows from its numbers.
 */
export interface TemplateParams {
  /** Multipliers of the default production weights (groups/groupProduction.withinBounds holds on top). A unit not named: 1. */
  readonly production: Readonly<Record<string, number>>;
  /** Multipliers of the unit caps. A unit not named: 1. */
  readonly caps: Readonly<Record<string, number>>;
  /** Appetite for investment (econai.ts). */
  readonly invest: number;
  /** How superior an effort must be, against `base.attack_ratio` (groups/forcePlan.ts). */
  readonly attack_ratio: number;
  /** Once an attack has gone in it is broken off only below this ratio, ours to what stands in its way (groups/forcePlan.ts, groups/groupExec.ts). At most 1. */
  readonly stay_ratio: number;
  /** What the main effort gets more of; it is not kept in reserve. */
  readonly main_share: number;
  /** From this army ratio on (ours / the strongest known) the whole line goes forward, not the main effort alone (groups/stance.ts, groups/forcePlan.ts). At least 1. */
  readonly press_above: number;
  /** How much the body an envelopment would shut in counts for it (groups/forcePlanInput.ts): above 1 it is preferred to the straight blow. */
  readonly pincer: number;
  /** The HQ draws in below this army ratio (ours / the strongest known), and goes on again above `defend_exit`. */
  readonly defend_below: number;
  readonly defend_exit: number;
  /** ... and how: hold, or dig in. */
  readonly defend_kind: 'defend' | 'fortify';
  /** It gives ground below this army ratio (0: never). */
  readonly contract_below: number;
  /** Hit-point share at which a damaged unit leaves the line. */
  readonly retreat_hp: number;
  /** The share of the fast groups the plan has over that goes raiding (groups/raidInput.howMany). */
  readonly raid_share: number;
  /** What a raid goes for: the weight of each kind of target (0: never). */
  readonly raid_targets: Readonly<Record<RaidKind, number>>;
  /** The order automatic research buys in (upgrade ids). */
  readonly upgrades: readonly string[];
}

export type RaidKind = 'econ' | 'convoy' | 'rail';

/** How many configurations there are to choose from. */
export const TEMPLATE_SETS = 4;

export interface TemplateRules {
  readonly base: TemplateParams;
  /** Configuration 1 ... TEMPLATE_SETS: what each changes of `base`. */
  readonly sets: readonly Partial<TemplateParams>[];
  /** A side that did not choose gets its configuration with the numbers up to this share off, by the seed. */
  readonly vary: number;
}

/** Validate the block (loader.ts). */
export function validateTemplateRules(t: TemplateRules | undefined, units: ReadonlySet<string>, upgrades: ReadonlySet<string>): void {
  if (!t) throw new Error('rules.json: templates is required');
  if (t.sets?.length !== TEMPLATE_SETS) throw new Error(`rules.json: templates.sets must have ${TEMPLATE_SETS} configurations`);
  if (!(t.vary >= 0 && t.vary < 0.5)) throw new Error('rules.json: templates.vary must be in [0, 0.5)');
  [t.base, ...t.sets].forEach((x, i) => {
    const at = i === 0 ? 'rules.json: templates.base' : `rules.json: templates.sets[${i - 1}]`;
    for (const k of Object.keys(x)) if (!(k in t.base)) throw new Error(`${at}: unknown parameter "${k}"`);
    const p: TemplateParams = { ...t.base, ...x };
    for (const [k, v] of [...Object.entries(p.production), ...Object.entries(p.caps)]) {
      if (!units.has(k)) throw new Error(`${at}: unknown unit "${k}"`);
      if (!(v >= 0)) throw new Error(`${at}: multiplier for "${k}" must be >= 0`);
    }
    for (const k of ['invest', 'attack_ratio', 'main_share', 'pincer'] as const) if (!(p[k] > 0)) throw new Error(`${at}.${k} must be > 0`);
    if (!(p.stay_ratio > 0 && p.stay_ratio <= 1)) throw new Error(`${at}.stay_ratio must be in (0, 1]`);
    if (!(p.press_above >= 1)) throw new Error(`${at}.press_above must be >= 1`);
    if (!(p.defend_below >= 0 && p.defend_exit >= p.defend_below)) throw new Error(`${at}: defend_exit must be >= defend_below >= 0`);
    if (p.defend_kind !== 'defend' && p.defend_kind !== 'fortify') throw new Error(`${at}.defend_kind must be defend | fortify`);
    if (!(p.contract_below >= 0 && p.contract_below <= p.defend_below)) throw new Error(`${at}.contract_below must be in [0, defend_below]`);
    if (!(p.retreat_hp > 0 && p.retreat_hp < 1)) throw new Error(`${at}.retreat_hp out of range`);
    if (!(p.raid_share >= 0 && p.raid_share <= 1)) throw new Error(`${at}.raid_share out of range`);
    for (const k of ['econ', 'convoy', 'rail'] as const) if (!(p.raid_targets[k] >= 0)) throw new Error(`${at}.raid_targets.${k} must be >= 0`);
    for (const u of p.upgrades) if (!upgrades.has(u)) throw new Error(`${at}: unknown upgrade "${u}"`);
  });
}
