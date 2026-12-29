import type { TemplateParams, TemplateRules } from '../data/templateRules';
import { FORCE } from '../sim/groups/forcePlan';
import { t, unitShortName } from './i18n';

const pct = (x: number): number => Math.round(x * 100);

/** What configuration `set` (1 ...) of the tactical template changes, in numbers, for a tooltip. */
export function templateText(rules: TemplateRules, set: number): string {
  const p: TemplateParams = { ...rules.base, ...rules.sets[set - 1] };
  const mix = Object.entries(p.production).filter(([, v]) => v !== 1).map(([id, v]) => `${unitShortName(id)} ${pct(v)}%`);
  return [
    ...(mix.length > 0 ? [t('tpl.mix', { list: mix.join(t('tpl.comma')) })] : []),
    t('tpl.attack', { n: (FORCE.ratio * (p.attack_ratio / rules.base.attack_ratio)).toFixed(2) }),
    t('tpl.stay', { n: p.stay_ratio.toFixed(2) }),
    t('tpl.reserve', { n: pct(FORCE.reserveShare / p.main_share) }),
    t('tpl.press', { n: p.press_above.toFixed(2) }), t('tpl.pincer', { n: pct(p.pincer) }), t('tpl.raid', { n: pct(p.raid_share) }), t('tpl.invest', { n: pct(p.invest) }), t('tpl.air', { n: pct(p.air) }),
    t('tpl.defend', { n: pct(p.defend_below) }), t('tpl.retreat', { n: pct(p.retreat_hp) }),
  ].join(t('tpl.sep'));
}
