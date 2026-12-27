import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { buildGameData } from '../src/data/loader';
import { TEMPLATE_SETS } from '../src/data/templateRules';
import { applySetDirective } from '../src/sim/commands/directive';
import { createMatch, type Match } from '../src/sim/sim';
import { drawTemplates, planStyle, startCaps, steering, templateWeights, type TemplateChoice } from '../src/sim/template';
import { nextWanted } from '../src/sim/upgrades';
import { themeOf } from '../src/ui/musicCues';
import { templateText } from '../src/ui/templateText';

/** The tactical template (sim/template.ts): one set of parameters, numbered configurations, a draw by the seed. */
const data = loadGameData();
const rules = data.rules.templates;
const war = (templates?: TemplateChoice[], spectate = true): Match => createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate, templates });
const sets = (seed: number, n: number, c?: TemplateChoice[]): number[] => drawTemplates(rules, seed, n, c).map((t) => t.set);

describe('who commands by which parameters', () => {
  it('four sides draw four different configurations, the same ones for the same seed', () => {
    for (const seed of [1, 7, 11, 13, 99]) {
      expect([...sets(seed, 4)].sort()).toEqual([1, 2, 3, 4]);
      expect(drawTemplates(rules, seed, 4)).toEqual(drawTemplates(rules, seed, 4));
    }
    expect(new Set([1, 2, 3, 4, 5, 6, 7, 8].map((s) => sets(s, 4).join())).size).toBeGreaterThan(1);
  });

  it('a chosen configuration is taken exactly, a drawn one has its numbers a little off', () => {
    const [a, b, c, d] = drawTemplates(rules, 7, 4, ['random', 2, 'random', 2]);
    for (const x of [b, d]) expect(x).toEqual({ ...rules.base, ...rules.sets[1], set: 2 });
    expect(new Set([a.set, 2, c.set]).size).toBe(3);
    for (const x of [a, c]) {
      const own = { ...rules.base, ...rules.sets[x.set - 1] };
      expect(x.attack_ratio).not.toBe(own.attack_ratio);
      expect(Math.abs(x.attack_ratio / own.attack_ratio - 1)).toBeLessThanOrEqual(rules.vary + 1e-3);
      expect(x.raid_share).toBeLessThanOrEqual(1);
    }
  });

  it('an AI builds by its template; the player\'s army is the plain one unless he chose a configuration', () => {
    const plain = data.rules.proposed_defaults.production_unit_weights;
    const ai = war([2, 3]).world;
    expect(ai.factions[0].weights).toEqual(templateWeights(ai, ai.factions[0].template));
    expect(ai.factions[0].weights.medium_tank).toBeGreaterThan(plain.medium_tank * 1.3);
    expect(ai.factions[1].caps.howitzer).toBeGreaterThan(data.rules.proposed_defaults.production_unit_caps.howitzer);
    const me = war(undefined, false).world;
    expect(me.factions[0].weights).toEqual(plain);
    const chose = war([2, 'random'], false).world;
    expect(chose.factions[0].weights.medium_tank).toBe(ai.factions[0].weights.medium_tank);
    expect(chose.factions[0].caps).toEqual(startCaps(chose, { isPlayer: true, template: rules.base as never }));
  });

  it('steers the player\'s side only while his HQ commands by itself; research goes on by its own switch', () => {
    const m = war([2, 1], false);
    const w = m.world;
    const f = w.factions[0];
    expect(steering(w, f)).toBe(f.template);
    expect(planStyle(w, f).ratio).toBeLessThan(1);
    applySetDirective(m, f, { type: 'setDirective', kind: 'defend' });
    expect(steering(w, f)).toBe(rules.base);
    expect(planStyle(w, f)).toEqual({ ratio: 1, reserve: 1, pincer: 1 });
    expect(nextWanted(f, data.rules.upgrades!)).toBe(rules.sets[1].upgrades![0]);
    expect(steering(w, w.factions[1])).toBe(w.factions[1].template);
  });
});

describe('the parameters', () => {
  it('each configuration has its own theme, and a text that gives numbers', () => {
    expect(rules.sets).toHaveLength(TEMPLATE_SETS);
    for (const seed of [1, 2, 3, 4, 5]) expect(new Set(drawTemplates(rules, seed, 4).map((template) => themeOf({ template }))).size).toBe(4);
    for (let i = 1; i <= TEMPLATE_SETS; i++) expect(templateText(rules, i)).toMatch(/\d/);
  });

  it('are validated', () => {
    const rd = (f: string): string => readFileSync(`docs/data/${f}`, 'utf8');
    const bad = (change: (t: Record<string, any>) => void): (() => unknown) => { const r = JSON.parse(rd('rules.json')); change(r.templates); return () => buildGameData(rd('units.csv'), rd('weapons.csv'), JSON.stringify(r)); };
    expect(bad((t) => { t.sets[1].production.panzer = 2; })).toThrow(/unknown unit/);
    expect(bad((t) => { t.sets[2].style = 'blitz'; })).toThrow(/unknown parameter/);
    expect(bad((t) => { t.sets[0].upgrades[0] = 'laser'; })).toThrow(/unknown upgrade/);
    expect(bad((t) => { t.sets.pop(); })).toThrow(/configurations/);
  });
});
