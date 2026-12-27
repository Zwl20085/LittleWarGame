import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { countOpt, parseArgs } from '../scripts/lab/args';
import { fight, linePlace, type FightResult, type SideResult } from '../scripts/lab/battle/fight';
import { costOf, parseScenario, parseScenarios, roster } from '../scripts/lab/battle/scenario';
import { pairedZ, quantile, stdErr, summarize } from '../scripts/lab/battle/summary';
import { layout, losses, resultTable, sweepTables } from '../scripts/lab/battle/table';
import { applyTables, parseTweaks, splitTweaks, tweakData } from '../scripts/lab/battle/tweaks';
import { densestDisc, homelands, type WarResult } from '../scripts/quickwar/probe';
import { digest } from '../scripts/quickwar/profile';
import { homeTable, pool, typeTable, warTable } from '../scripts/quickwar/report';
import { buildGameData } from '../src/data/loader';

/** 5.2 battle lab and quick war: the scenario parser, the overrides and the table maths. */
const rd = (n: string): string => readFileSync(`docs/data/${n}`, 'utf8');
const TEXT = { units: rd('units.csv'), weapons: rd('weapons.csv'), rules: rd('rules.json') };
const data = buildGameData(TEXT.units, TEXT.weapons, TEXT.rules);
const DIR = 'scripts/lab/scenarios';

const side = (cost: number, lost: number, over: Partial<SideResult> = {}): SideResult => ({ types: { infantry: [2, 1, 0] }, cost, lost, ammo: 1, shots: 10, ...over });
const result = (win: FightResult['win'], t: number, lostA: number, lostB: number): FightResult => ({ win, t, sides: [side(100, lostA), side(200, lostB)], foot: [10, 1], veh: [0, 0] });

describe('scenario parser', () => {
  const base = { id: 'x', a: { units: { infantry: 2 } }, b: { units: { mg: 1 }, cover: 'trench', level: 1 } };

  it('fills in the defaults: a attacks, b holds', () => {
    const s = parseScenario(base, data);
    expect([s.mode, s.terrain, s.a.posture, s.b.posture, s.a.cover, s.b.cover, s.b.level, s.a.ammo]).toEqual(['battle', 'flat', 'attack', 'hold', 'open', 'trench', 1, 1]);
  });

  it.each([
    ['unknown unit', { ...base, a: { units: { dragoon: 1 } } }, /unknown unit "dragoon"/],
    ['unknown key', { ...base, cover: 'open' }, /unknown key "cover"/],
    ['unknown side key', { ...base, a: { units: { infantry: 1 }, dug: true } }, /unknown key "dug"/],
    ['unknown cover', { ...base, a: { units: { infantry: 1 }, cover: 'wood' } }, /not one of/],
    ['half a squad', { ...base, a: { units: { infantry: 1.5 } } }, /whole number/],
    ['no units', { ...base, a: {} }, /no units/],
    ['budget without a mix', { ...base, a: { budget: 500 } }, /go together/],
    ['unknown building', { ...base, b: { units: { mg: 1 }, buildings: [{ kind: 'castle' }] } }, /not one of/],
    ['range with two targets', { ...base, mode: 'range', b: { units: { infantry: 2 } } }, /exactly one unit/],
    ['no id', { a: base.a, b: base.b }, /"id"/],
  ])('refuses %s', (_name, raw, msg) => {
    expect(() => parseScenario(raw, data)).toThrow(msg);
  });

  it('refuses the same id twice in one file', () => {
    expect(() => parseScenarios(JSON.stringify([base, base]), data, 'g')).toThrow(/twice/);
  });

  it('shares a budget out by money', () => {
    const s = parseScenario({ ...base, a: { budget: 1000, mix: { infantry: 1, medium_tank: 1 } } }, data);
    const ids = roster(s.a, data);
    const n = (id: string): number => ids.filter((x) => x === id).length;
    expect(n('infantry')).toBe(Math.round(500 / costOf(data.units.get('infantry')!)));
    expect(n('medium_tank')).toBe(Math.max(1, Math.round(500 / costOf(data.units.get('medium_tank')!))));
  });

  it('reads every shipped scenario, with ids unique over all files', () => {
    const all = readdirSync(DIR).filter((f) => f.endsWith('.json')).flatMap((f) => parseScenarios(readFileSync(`${DIR}/${f}`, 'utf8'), data, f));
    expect(all.length).toBeGreaterThan(25);
    expect(new Set(all.map((s) => s.id)).size).toBe(all.length);
    for (const s of all) for (const x of [s.a, s.b]) expect(roster(x, data).length + x.buildings.length).toBeGreaterThan(0);
  });
});

describe('overrides', () => {
  const tables = (): Record<string, Record<string, unknown>> => ({ SOME_AB: { on: true, goal: true, extra: false, n: 3 }, TABLE: { fireS: 8, deep: { x: 2 } } });

  it('switches a whole switch off, and puts the shipped values back', () => {
    const t = tables();
    const undo = applyTables(parseTweaks(['SOME_AB=off'], t), t);
    expect(t.SOME_AB).toEqual({ on: false, goal: false, extra: false, n: 3 });
    undo();
    expect(t).toEqual(tables());
  });

  it('sets, scales and adds to table fields in order, and undoes repeated writes', () => {
    const t = tables();
    const undo = applyTables(parseTweaks(['TABLE.fireS=6; TABLE.fireS*=2', 'TABLE.deep.x+=1', 'SOME_AB.goal=off'], t), t);
    expect(t.TABLE).toEqual({ fireS: 12, deep: { x: 3 } });
    expect(t.SOME_AB.goal).toBe(false);
    undo();
    expect(t).toEqual(tables());
  });

  it.each([['NOPE_AB=off', /no exported table/], ['TABLE.fire=1', /no field "fire"/], ['TABLE=off', /not a switch/], ['TABLE.fireS=fast', /is a number/], ['SOME_AB=3', /=on or =off/], ['garbage', /expected path=value/]])('refuses %s', (spec, msg) => {
    expect(() => parseTweaks([spec], tables())).toThrow(msg);
  });

  it('sends everything else to the data tables', () => {
    const w = tweakData(TEXT, parseTweaks(['unit.infantry.cost_p=99', 'weapon.rifle.damage*=2', 'arty_damage_scale=1'], {}));
    const d = buildGameData(w.units, w.weapons, w.rules);
    expect(d.units.get('infantry')!.costP).toBe(99);
    expect(d.weapons.get('rifle')!.damage).toBeCloseTo(2 * data.weapons.get('rifle')!.damage);
    expect(d.weapons.get('howitzer_shell')!.damage).toBeLessThan(data.weapons.get('howitzer_shell')!.damage);
    expect(splitTweaks(['a=1; b=2', 'c=3'])).toEqual(['a=1', 'b=2', 'c=3']);
  });
});

describe('command line', () => {
  it('keeps free words and repeated options, and refuses unknown ones', () => {
    const a = parseArgs(['tri', '--set', 'a=1', '--set', 'b=2', '--n', '5', '--list'], ['set', 'n'], ['list']);
    expect([a.words, a.opts.get('set'), countOpt(a, 'n', 24), a.opts.has('list')]).toEqual([['tri'], ['a=1', 'b=2'], 5, true]);
    expect(() => parseArgs(['--m', '5'], ['n'])).toThrow(/unknown option --m/);
    expect(() => parseArgs(['--n'], ['n'])).toThrow(/needs a value/);
    expect(() => countOpt(parseArgs(['--n', '0'], ['n']), 'n', 1)).toThrow(/above 0/);
  });
});

describe('table maths', () => {
  it('quantiles and standard error', () => {
    expect([quantile([4, 1, 3, 2], 0.5), quantile([1, 2, 3], 0.25), quantile([7], 0.75)]).toEqual([2.5, 1.5, 7]);
    expect(quantile([], 0.5)).toBeNaN();
    expect(stdErr([1, 2, 3, 4])).toBeCloseTo(Math.sqrt(5 / 3 / 4));
    expect(stdErr([5])).toBe(0);
  });

  it('sums fights up: shares, times over decided fights only, exchange, margin', () => {
    const s = summarize([result('a', 10, 20, 100), result('b', 30, 100, 50), result('none', 240, 0, 0), result('a', 20, 0, 200)]);
    expect([s.winA, s.winB, s.none, s.t50, s.tMean]).toEqual([0.5, 0.25, 0.25, 20, 20]);
    expect(s.exchange).toBeCloseTo(350 / 120);
    expect(s.margin).toBeCloseTo((0.3 - 0.75 + 0 + 1) / 4);
    expect(s.a.types.infantry).toEqual({ n: 2, killed: 1, broken: 0 });
    expect(s.footMoving).toBeCloseTo(0.1);
    expect(s.vehMoving).toBeNaN();
  });

  it('compares two runs seed by seed', () => {
    const base = [result('a', 1, 10, 20), result('a', 1, 20, 40)];
    expect(pairedZ(base, base)).toEqual({ diff: 0, z: 0 });
    expect(pairedZ(base, [result('a', 1, 10, 60), result('a', 1, 20, 100)]).diff).toBeCloseTo(0.25);
    expect(() => pairedZ(base, base.slice(1))).toThrow(/different numbers/);
  });

  it('prints aligned tables', () => {
    expect(layout(['a', 'bb'], [['xxx', '1']], [true, false])).toBe('a   | bb\n----|---\nxxx |  1');
    const s = summarize([result('a', 10, 20, 100)]);
    expect(losses(s.a)).toBe('rifle 1.0/2');
    expect(resultTable([{ name: 'one', variant: '', s }])).not.toContain('variant');
    expect(resultTable([{ name: 'one', variant: 'as is', s }, { name: '', variant: 'X=off', s, diff: 0.2, z: 3 }])).toContain('+0.20 (3.0) *');
    expect(sweepTables(['one'], ['1', '2'], () => s).split('\n\n')).toHaveLength(4);
  });
});

describe('field layout', () => {
  it('centres each row and starts a new one behind a full one', () => {
    expect([linePlace(3, 0).z, linePlace(3, 1).z, linePlace(3, 2).z]).toEqual([-22, 0, 22]);
    expect(linePlace(30, 29).back).toBeGreaterThan(0);
  });
});

describe('a tiny fight', () => {
  it('is the same twice, and different for another seed', () => {
    const sc = parseScenario({ id: 't', mode: 'range', range: 80, durationS: 30, a: { units: { mg: 1 } }, b: { units: { infantry: 1 } } }, data);
    const one = fight(sc, data, 1);
    expect(fight(sc, data, 1)).toEqual(one);
    expect(one.sides[1].lost).toBeGreaterThan(0);
    expect([2, 3, 4].some((s) => fight(sc, data, s).t !== one.t)).toBe(true);
  });
});

describe('quick war tables', () => {
  const war = (seed: number, over: Partial<WarResult> = {}): WarResult => ({
    seed, endS: 600, wallS: 5, winner: null, eliminatedAt: [null, 400], captures300: 10, captures: 20, kills: { infantry: [30, 60], medium_tank: [60, 10], howitzer: [10, 0] },
    disc: { n: 20, t: 100, at: null }, foot: [100, 5], homeOf: [{ home: 4, rear: 2 }, { home: 3, rear: 1 }],
    samples: [{ t: 300, held: [{ home: 3, rear: 1, all: 6, units: 9, incP: 1, incM: 1 }, { home: 2, rear: 0, all: 2, units: 9, incP: 1, incM: 1 }] }, { t: 600, held: [{ home: 4, rear: 2, all: 8, units: 9, incP: 1, incM: 1 }, { home: 0, rear: 0, all: 0, units: 0, incP: 0, incM: 0 }] }], ...over,
  });

  it('pools the seeds', () => {
    const p = pool([war(1), war(2, { captures300: 20, disc: { n: 33, t: 1, at: null } })]);
    expect([p.captures300, p.disc, p.out, p.firstOut, p.killsPerMin]).toEqual([15, 33, 1, 400, 10]);
    expect([p.rifle, p.tank, p.arty, p.footMoving]).toEqual([0.3, 0.6, 0.1, 0.05]);
  });

  it('prints wars, types and home places (a side out of the war shows a dash)', () => {
    const v = [{ name: 'as is', rs: [war(7)] }];
    expect(warTable(v)).toContain('as is s7');
    expect(typeTable(v)).toContain('60/10');
    const home = homeTable('as is', [war(7)]);
    expect(home).toContain('1/2 3/4 6');
    expect(home.split('\n').at(-1)!.trim().endsWith('-')).toBe(true);
  });

  it('knows whose home a place is, and which lie behind the capital', () => {
    const o = (id: string, x: number): { id: string; pos: { x: number; z: number } } => ({ id, pos: { x, z: 0 } });
    const [a, b] = homelands([o('behind', 0), o('ahead', 40), o('theirs', 95)], [{ x: 10, z: 0 }, { x: 90, z: 0 }], { x: 50, z: 0 });
    expect([[...a.home], [...a.rear], [...b.home], [...b.rear]]).toEqual([['behind', 'ahead'], ['behind'], ['theirs'], ['theirs']]);
  });

  it('finds the densest disc across grid cells', () => {
    expect(densestDisc([{ x: 39, z: 0 }, { x: 41, z: 0 }, { x: 60, z: 0 }, { x: 300, z: 300 }], 40).n).toBe(3);
    expect(densestDisc([], 40).n).toBe(0);
  });

  it('adds a CPU profile up under the tick', () => {
    const n = (id: number, functionName: string, hitCount: number, children: number[] = []): Parameters<typeof digest>[0]['nodes'][number] => ({ id, hitCount, children, callFrame: { functionName } });
    const r = digest({ startTime: 0, endTime: 2e6, nodes: [n(1, 'step', 10, [2, 3]), n(2, 'thinkUnit', 20, [4]), n(3, 'economySecond', 0, [5]), n(4, 'moveTo', 30), n(5, 'supplyTick', 40)] });
    expect(r.seconds).toBe(2);
    expect(r.inTick.slice(0, 2)).toEqual([{ name: 'thinkUnit', share: 0.5 }, { name: 'supplyTick', share: 0.4 }]);
  });
});

describe('test split', () => {
  it('lists only test files that exist', () => {
    for (const f of Object.keys(JSON.parse(readFileSync('tests/slowFiles.json', 'utf8')) as object)) expect(existsSync(`tests/${f}`), f).toBe(true);
  });
});
