import { describe, expect, it } from 'vitest';
import { plainArena } from '../scripts/lab/core/plain';
import { compareWars, diff } from '../scripts/lab/record/compare';
import { findings } from '../scripts/lab/record/findings';
import { reportHtml } from '../scripts/lab/record/html';
import { OTHER, RECORD_VERSION, STATES, WORKS, type Sums, type WarRecord } from '../scripts/lab/record/record';
import { WarRecorder, worldHash } from '../scripts/lab/record/recorder';
import { tablesOf, type Table } from '../scripts/lab/record/tables';
import { removeUnit } from '../src/sim/damage';
import { step, type Match } from '../src/sim/sim';
import { loadGameData } from '../src/data';

/** The labs' war recorder (scripts/lab/record, src/sim/warTap.ts): it changes nothing, and its tables add up to stats.ts. */
const data = loadGameData();
const MIX = { infantry: 6, mg: 2, mortar: 2, howitzer: 1, at_gun: 1, medium_tank: 2, light_tank: 1 };
const SECONDS = 75;

/** Two mixed forces 110 m apart, long enough for a good number of losses under the whole sim (sim.step). */
function war(seed: number): Match {
  const m = plainArena(data, 6, seed);
  const w = m.world;
  for (const side of [0, 1]) {
    let i = 0;
    for (const [id, n] of Object.entries(MIX)) for (let k = 0; k < n; k++) {
      const back = id === 'mortar' || id === 'howitzer' ? 90 : 0;
      w.spawnUnit(side, id, { x: 1400 + (side ? 1 : -1) * (55 + back), z: 700 + 14 * i++ });
    }
  }
  return m;
}
function run(m: Match, rec: WarRecorder | null, s = SECONDS): void {
  for (let i = 0; i < s * m.world.tickHz; i++) { step(m); rec?.tick(); m.world.fx.length = 0; }
}

const m = war(5);
const hp0 = m.world.aliveUnits.filter((u) => !u.fixed).reduce((n, u) => n + u.hp, 0);
const rec = new WarRecorder(m.world, SECONDS, 10);
/** Health that left the field with squads that gave themselves up: gone, but no damage. */
let surrendered = 0;
{ const tap = m.world.tap!; const removed = tap.removed.bind(tap); tap.removed = (u, cause, by) => { surrendered += u.hp; removed(u, cause, by); }; }
/** Health given back to squads that mend in the rear (supply.ts), counted from outside, look by look. */
let mended = 0;
{
  const was = new Map<number, number>();
  for (let i = 0; i < SECONDS * m.world.tickHz; i++) {
    run(m, rec, 1 / m.world.tickHz);
    for (const u of m.world.units.values()) { if (!u.fixed) mended += Math.max(0, u.hp - (was.get(u.id) ?? u.hp)); was.set(u.id, u.hp); }
  }
}
const r = rec.result(5);
const stats = m.world.stats;
const table = (id: string, side: number | null = null): Table => tablesOf([r], side).find((t) => t.id === id)!;
const cell = (t: Table, row: string, col: string): number => t.rows.find((x) => x.key.join('|') === row)?.cells[t.cols.findIndex((c) => c.key === col)] ?? 0;
const add = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);

describe('war recorder', () => {
  it('changes nothing: the same seed ends in the same state with and without it', () => {
    const bare = war(5);
    run(bare, null);
    expect(worldHash(bare.world)).toBe(worldHash(m.world));
    expect(bare.world.stats).toEqual(stats);
    const other = war(6);
    run(other, null);
    expect(worldHash(other.world)).not.toBe(worldHash(m.world));
  }, 60_000);

  it('is off unless a recorder is set, and off again after the result', () => {
    expect(war(5).world.tap).toBeNull();
    expect(m.world.tap).toBeNull();
  });

  it('casualty matrix: columns are the losses of stats.ts, rows its kills by arm', () => {
    const t = table('casualty');
    const lost: Record<string, number> = {};
    for (const f of stats.report.f) for (const [k, n] of Object.entries(f.lost)) lost[k] = (lost[k] ?? 0) + n;
    expect(add(Object.values(lost))).toBeGreaterThan(3);
    for (const [id, n] of Object.entries(lost)) expect(cell(t, 'total', id)).toBe(n);
    expect(cell(t, 'total', 'total')).toBe(add(stats.report.f.map((f) => f.lostTotal + f.worksLost)));
    for (const side of [0, 1]) {
      expect(cell(table('losses', side), 'total', 'total') - cell(table('losses', side), 'total', WORKS)).toBe(stats.report.f[side].lostTotal);
      for (const [arm, n] of Object.entries(stats.report.f[side].killsByArm)) if (arm !== 'mg' && arm !== 'other') expect(cell(table('casualty', side), arm, 'total') - cell(table('casualty', side), arm, WORKS)).toBe(n);
    }
  });

  it('damage: the matrix is the health removed', () => {
    const all = cell(table('damage'), 'total', 'total');
    expect(all).toBeCloseTo(add(stats.byType.flatMap((f) => Object.values(f).map((x) => x.dmgTaken))), 3);
    expect(all).toBeGreaterThan(1000);
    // What the units lost, dead ones wholly, and what they had back meanwhile is what was dealt (works' crews left out).
    const crews = Object.entries(r.hits).filter(([k]) => k.endsWith(WORKS)).reduce((n, [, v]) => n + v[2], 0);
    const left = [...m.world.units.values()].filter((u) => !u.fixed).reduce((n, u) => n + u.hp, 0);
    const born = Object.entries(r.units).reduce((n, [k, v]) => n + (k.endsWith(WORKS) ? 0 : v[1] * data.units.get(k.split('|')[1])!.maxHp), 0);
    const gone = Object.entries(r.units).reduce((n, [k, v]) => n + (k.endsWith(WORKS) ? 0 : v[2]), 0);
    expect(gone).toBe(0);
    expect(all - crews).toBeCloseTo(hp0 + born + mended - left - surrendered, 1);
  });

  it('units balance: start + came = lost + vanished + alive; rounds are those of stats.ts', () => {
    for (const v of Object.values(r.units)) expect(v[0] + v[1]).toBe(v[2] + v[3] + v[5]);
    expect(add(Object.values(r.shots).map((v) => v[0]))).toBe(add(stats.byType.flatMap((f) => Object.values(f).map((x) => x.shots))));
    for (const v of Object.values(r.shots)) expect(v[0]).toBeGreaterThanOrEqual(0);
    for (const row of table('weapon').rows) { const hit = row.cells[1]; if (Number.isFinite(hit)) expect(hit).toBeLessThanOrEqual(1); }
    for (const v of Object.values(r.alive)) expect(add(v.slice(3 + STATES.length))).toBeCloseTo(v[2], 6);
    for (const v of Object.values(r.alive)) expect(add(v.slice(3, 3 + STATES.length))).toBeCloseTo(v[0], 6);
  });

  it('bins sum to the totals', () => {
    for (const [curve, of] of [['tKills', 'kills'], ['tLost', 'lost'], ['tDamage', 'dmg']] as const) {
      const t = table(curve);
      expect(t.rows).toHaveLength(Math.ceil(SECONDS / 10));
      t.cols.forEach((c, i) => { if (c.key !== 'total') expect(add(t.rows.map((x) => x.cells[i]))).toBeCloseTo(cell(table('class'), c.key, of), 4); });
    }
    const size = table('tSize');
    const i = size.cols.findIndex((c) => c.key === 'infantry');
    const unitS = add(size.rows.map((x) => x.cells[i] * Math.min(10, SECONDS - Number(x.key[0]))));
    expect(unitS / SECONDS).toBeCloseTo(cell(table('class'), 'infantry', 'avgN'), 6);
  });

  it('a surrendered unit is a loss with a cause and no damage', () => {
    const x = war(5);
    const rx = new WarRecorder(x.world, 5);
    const u = x.world.aliveUnits.find((k) => k.def.id === 'infantry' && k.owner === 1)!;
    removeUnit(x.world, u, 'surrendered', 0);
    x.world.removeDead();
    const t = tablesOf([rx.result(5)]);
    expect(cell(t.find((k) => k.id === 'casualty')!, 'surrendered', 'infantry')).toBe(1);
    expect(t.find((k) => k.id === 'removal')!.rows[0].key).toEqual(['infantry', 'surrendered']);
    expect(cell(t.find((k) => k.id === 'class')!, 'infantry', 'lost')).toBe(x.world.stats.report.f[1].lostTotal);
  });
});

/** A war of one kill pattern: `n` rifle squads killed by mortars, each for `dmg` damage, in the first of two bins. */
function made(seed: number, n: number, dmg: number): WarRecord {
  const unit = (): Sums => ({ '0|mortar': [2, 0, 0, 2, 0, 0], '1|infantry': [20, 0, 0, 20 - n, 30 * n, n] });
  return {
    v: RECORD_VERSION, seed, sides: 2, seconds: 60, binS: 30, classes: { infantry: { cost: 80, nominal: 20 }, mortar: { cost: 120, nominal: 30 } }, weapons: { mortar_shell: { zh: '迫击炮弹', nominal: 30, damage: 125 } },
    hits: { '0|0|mortar|mortar_shell|1|infantry': [n, dmg * 2, dmg, 0, n] }, shots: { '0|0|mortar|mortar_shell': [40, 1.2, 20, 0] }, bands: {}, victims: {}, plates: {},
    alive: { '0|0|mortar': [60, 50, 30, ...STATES.map((s) => (s === 'firing' ? 60 : 0))] }, where: {}, removed: {}, built: {}, units: unit(), firsts: { '0|mortar': [0, 1, 9] }, ground: {},
  };
}

describe('comparison of two runs', () => {
  const find = (a: WarRecord[], b: WarRecord[], id: string, row: string, col: string) => {
    const t = compareWars(a, b).find((x) => x.table.id === id)!;
    return t.rows.find((x) => x.key.join('|') === row)!.cells[t.table.cols.findIndex((c) => c.key === col)];
  };
  it('one war against one: a count beyond counting error is marked, a small one is not, a ratio cannot be told', () => {
    expect(find([made(1, 4, 900)], [made(1, 16, 900)], 'casualty', 'mortar', 'infantry')).toMatchObject({ a: 4, b: 16, d: 12, noise: false });
    expect(find([made(1, 4, 900)], [made(1, 6, 900)], 'casualty', 'mortar', 'infantry')).toMatchObject({ d: 2, noise: true });
    expect(find([made(1, 4, 900)], [made(1, 4, 1800)], 'class', 'mortar', 'perShot')).toMatchObject({ a: 22.5, b: 45, noise: null });
    expect(find([made(1, 4, 900)], [made(1, 4, 900)], 'class', 'mortar', 'perShot')).toMatchObject({ d: 0, noise: true });
  });
  it('several seeds: mean, spread, and the spread decides', () => {
    const a = [made(1, 4, 900), made(2, 5, 1000), made(3, 6, 1100)];
    const b = [made(1, 4, 1900), made(2, 5, 2000), made(3, 6, 2100)];
    const d = find(a, b, 'class', 'mortar', 'dmg');
    expect(d).toMatchObject({ a: 1000, b: 2000, d: 1000, noise: false });
    expect(d.sa).toBeCloseTo(100);
    expect(diff([900, 1100, 500], [1000, 1200, 700], false).noise).toBe(true);
    expect(tablesOf(a).find((t) => t.id === 'casualty')!.rows.at(-1)!.cells[0]).toBe(5);
  });
  it('the report is one file that asks for nothing from outside', () => {
    const html = reportHtml('t', [{ name: 'a', rs: [r] }]);
    expect(html).not.toMatch(/https?:|<link|src=|@import|NaN|undefined/);
    expect(html).toContain('迫击炮');
    expect(html).toContain('<svg');
    expect(Object.keys(r.classes)).not.toContain(OTHER);
  });

  it('what stands out: a class that hardly fires, a side that stands still; nothing about helpers', () => {
    const idle = [60, 0, 30, ...STATES.map((x) => (x === 'setup' ? 40 : x === 'firing' ? 1 : 0)), ...STATES.map((x) => (x === 'setup' ? 25 : x === 'firing' ? 1 : 0))];
    const war: WarRecord = {
      ...r, sides: 1, seconds: 600, binS: 60, hits: {}, shots: {}, bands: {}, victims: {}, plates: {}, where: {}, removed: {}, built: {},
      alive: { '0|0|mg': idle, '0|0|engineer': idle }, units: { '0|mg': [20, 0, 0, 5, 900, 15], '0|engineer': [20, 0, 0, 5, 900, 15] }, firsts: { '0|mg': [0, 10, -1] },
      ground: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`${i}|0`, [i < 2 ? i + 1 : 7, 0, 0]])),
    };
    const f = findings([war], (c) => c, (x) => `side ${x}`);
    expect(f.find((x) => x.startsWith('mg有 50 %'))).toContain('架设');
    expect(f).toContain('mg损失 15，只击毁 0。');
    expect(f.some((x) => x.startsWith('side 0') && x.includes('一直是 7 个'))).toBe(true);
    expect(f.some((x) => x.includes('engineer'))).toBe(false);
    expect(reportHtml('x', [{ name: 'a', rs: [war] }])).toContain('值得注意');
  });
});
