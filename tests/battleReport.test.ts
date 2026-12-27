import { describe, expect, it } from 'vitest';
import {
  causeOf, createStats, recordBuilt, recordCapture, recordDamage, recordRemoval, REPORT_BUCKET_S, REPORT_CAUSES, REPORT_MAX_BUCKETS, REPORT_MAX_CAPTURES,
  type FactionReport,
} from '../src/sim/stats';
import type { Unit } from '../src/sim/types';
import { classRows, crossTable, short } from '../src/ui/battleReport';
import { chartData, niceMax } from '../src/ui/reportCharts';
import type { World } from '../src/sim/world';
import { REPORT_EN, REPORT_ZH } from '../src/ui/i18n-report';

/** The few unit fields the ledger reads. */
function unit(owner: number, id: string, cost = 100, fixed = false): Unit {
  return { owner, fixed, hp: 0, def: { id, costP: cost, costM: 0 } } as unknown as Unit;
}

const sum = (tbl: Record<string, number | undefined>): number => Object.values(tbl).reduce<number>((n, v) => n + (v ?? 0), 0);

function expectConsistent(f: FactionReport): void {
  expect(sum(f.lost)).toBe(f.lostTotal);
  expect(sum(f.lostByCause)).toBe(f.lostTotal);
  expect(sum(f.lostSeries as unknown as Record<string, number>)).toBe(f.lostTotal);
  expect(sum(f.kills)).toBe(f.killsTotal);
  expect(sum(f.killsByArm)).toBe(f.killsTotal);
  expect(sum(f.killsByCause)).toBe(f.killsTotal);
  expect(sum(f.killSeries as unknown as Record<string, number>)).toBe(f.killsTotal);
  expect(sum(f.produced)).toBe(f.producedTotal);
}

describe('battle report ledger (stats.ts)', () => {
  it('classifies weapon ids into causes', () => {
    expect(causeOf('rifle')).toBe('rifle');
    expect(causeOf('coax_mg')).toBe('mg');
    expect(causeOf('grenade')).toBe('assault');
    expect(causeOf('mortar_shell')).toBe('mortar');
    expect(causeOf('howitzer_shell')).toBe('howitzer');
    expect(causeOf('heavy_cannon')).toBe('tankGun');
    expect(causeOf('at_cannon')).toBe('atGun');
    expect(causeOf('casemate_gun')).toBe('fortGun');
    expect(causeOf('mine')).toBe('mine');
    expect(causeOf('collapse')).toBe('collapse');
    expect(causeOf('some_new_mg')).toBe('mg');
    expect(causeOf('laser')).toBe('other');
    expect(causeOf(undefined)).toBe('other');
    for (const id of ['rifle', 'mg', 'grenade', 'mine', 'laser']) expect(REPORT_CAUSES).toContain(causeOf(id));
  });

  it('a kill by X of Y books the loss and the kill under the right arm, cause and side', () => {
    const s = createStats(2);
    const victim = unit(1, 'infantry', 80);
    recordDamage(s, 0, 'mg', victim, 30, false, 'mg', 10); // a hit that does not kill books nothing
    expect(s.report.f[1].lostTotal).toBe(0);
    recordDamage(s, 0, 'mg', victim, 50, true, 'mg', 12);
    const [a, v] = s.report.f;
    expect(v.lost).toEqual({ infantry: 1 });
    expect(v.lostByCause).toEqual({ mg: 1 });
    expect(v.lostTotal).toBe(1);
    expect(v.lostValue).toBe(80);
    expect(v.killsTotal).toBe(0);
    expect(a.kills).toEqual({ infantry: 1 });
    expect(a.killsByArm).toEqual({ mg: 1 });
    expect(a.killsByCause).toEqual({ mg: 1 });
    expect(a.killsTotal).toBe(1);
    expect(a.killValue).toBe(80);
    expect(a.lostTotal).toBe(0);
    // The pre-6.0 ledger still counts the same kill.
    expect(s.byType[1].infantry.lost).toBe(1);
    expect(s.byType[0].mg.kills).toBe(1);
  });

  it('mines and collapses have no killing arm; own fire is a loss without a kill', () => {
    const s = createStats(2);
    recordDamage(s, 0, '?', unit(1, 'medium_tank', 350), 10, true, 'mine', 5);
    expect(s.report.f[0].killsByArm).toEqual({ other: 1 });
    expect(s.report.f[0].killsByCause).toEqual({ mine: 1 });
    expect(s.report.f[1].lostByCause).toEqual({ mine: 1 });
    recordDamage(s, 1, 'howitzer', unit(1, 'infantry'), 10, true, 'howitzer_shell', 6);
    expect(s.report.f[1].lostTotal).toBe(2);
    expect(s.report.f[1].lostByCause).toEqual({ mine: 1, howitzer: 1 });
    expect(s.report.f[1].killsTotal).toBe(0);
    // An attacker outside the match (-1) books only the loss.
    recordDamage(s, -1, '?', unit(0, 'supply_truck'), 10, true, 'collapse', 7);
    expect(s.report.f[0].lostByCause).toEqual({ collapse: 1 });
    for (const f of s.report.f) expectConsistent(f);
  });

  it('emplacement crews are counted apart from the unit totals', () => {
    const s = createStats(2);
    recordDamage(s, 0, 'heavy_tank', unit(1, 'mg', 100, true), 10, true, 'heavy_cannon', 3);
    expect(s.report.f[1].worksLost).toBe(1);
    expect(s.report.f[0].worksKilled).toBe(1);
    expect(s.report.f[1].lostTotal).toBe(0);
    expect(s.report.f[0].killsTotal).toBe(0);
    expect(s.report.f[1].lostSeries).toEqual([]);
  });

  it('time buckets roll every REPORT_BUCKET_S and stay dense', () => {
    const s = createStats(2);
    const kill = (t: number): void => recordDamage(s, 0, 'infantry', unit(1, 'infantry'), 10, true, 'rifle', t);
    kill(0);
    kill(REPORT_BUCKET_S - 0.01);
    kill(REPORT_BUCKET_S);
    kill(REPORT_BUCKET_S * 4 + 1);
    expect(s.report.f[1].lostSeries).toEqual([2, 1, 0, 0, 1]);
    expect(s.report.f[0].killSeries).toEqual([2, 1, 0, 0, 1]);
    // Past the cap everything lands in the last bucket: the series never grows without bound.
    kill(REPORT_BUCKET_S * (REPORT_MAX_BUCKETS + 50));
    kill(REPORT_BUCKET_S * (REPORT_MAX_BUCKETS + 900));
    expect(s.report.f[1].lostSeries.length).toBe(REPORT_MAX_BUCKETS);
    expect(s.report.f[1].lostSeries[REPORT_MAX_BUCKETS - 1]).toBe(2);
    expectConsistent(s.report.f[1]);
    expectConsistent(s.report.f[0]);
  });

  it('totals equal the sum of the parts over a mixed, seeded sequence', () => {
    const s = createStats(3);
    const arms = ['infantry', 'mg', 'mortar', 'howitzer', 'medium_tank', 'supply_truck', 'engineer'];
    const weapons = ['rifle', 'mg', 'mortar_shell', 'howitzer_shell', 'medium_cannon', 'grenade', 'mine', 'collapse', 'at_cannon', 'unknown'];
    let seed = 12345;
    const rnd = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed % n;
    };
    let kills = 0;
    for (let i = 0; i < 2000; i++) {
      const owner = rnd(3);
      if (rnd(4) === 0) {
        recordBuilt(s, unit(owner, arms[rnd(arms.length)]));
        continue;
      }
      const killed = rnd(3) === 0;
      const by = rnd(3);
      if (killed && by !== owner) kills++;
      recordDamage(s, by, arms[rnd(arms.length)], unit(owner, arms[rnd(arms.length)], 50 + rnd(300)), 1 + rnd(40), killed, weapons[rnd(weapons.length)], i * 3.7);
    }
    for (const f of s.report.f) expectConsistent(f);
    const lost = s.report.f.reduce((n, f) => n + f.lostTotal, 0);
    const killsTotal = s.report.f.reduce((n, f) => n + f.killsTotal, 0);
    expect(killsTotal).toBe(kills);
    expect(lost).toBeGreaterThanOrEqual(killsTotal);
    // Value lost on all sides >= value destroyed by all sides (own-fire losses have no killer).
    expect(s.report.f.reduce((n, f) => n + f.lostValue, 0)).toBeGreaterThanOrEqual(s.report.f.reduce((n, f) => n + f.killValue, 0));
    // The report's losses match the older per-type ledger.
    for (let i = 0; i < 3; i++) expect(Object.values(s.byType[i]).reduce((n, r) => n + r.lost, 0)).toBe(s.report.f[i].lostTotal);
    for (let i = 0; i < 3; i++) expect(Object.values(s.byType[i]).reduce((n, r) => n + r.built, 0)).toBe(s.report.f[i].producedTotal);
  });

  it('captures: per-side counters, the list in time order, capped', () => {
    const s = createStats(2);
    recordCapture(s.report, 40, 'p1', 'village', -1, 0);
    recordCapture(s.report, 95, 'p1', 'village', 0, 1);
    expect(s.report.captures).toEqual([
      { t: 40, obj: 'p1', kind: 'village', from: -1, to: 0 },
      { t: 95, obj: 'p1', kind: 'village', from: 0, to: 1 },
    ]);
    expect(s.report.f[0].captured).toBe(1);
    expect(s.report.f[0].placesLost).toBe(1);
    expect(s.report.f[1].captured).toBe(1);
    expect(s.report.f[1].placesLost).toBe(0);
    for (let i = 0; i < REPORT_MAX_CAPTURES + 20; i++) recordCapture(s.report, 100 + i, 'p2', 'town', i % 2, (i + 1) % 2);
    expect(s.report.captures.length).toBe(REPORT_MAX_CAPTURES);
    expect(s.report.captures[s.report.captures.length - 1].t).toBe(100 + REPORT_MAX_CAPTURES + 19);
    expect(s.report.f[0].captured + s.report.f[1].captured).toBe(REPORT_MAX_CAPTURES + 22);
  });

  it('the report survives a structured clone (it travels to the UI inside a snapshot)', () => {
    const s = createStats(2);
    recordDamage(s, 0, 'mg', unit(1, 'infantry'), 10, true, 'mg', 61);
    recordCapture(s.report, 70, 'p1', 'town', 1, 0);
    expect(structuredClone(s.report)).toEqual(s.report);
  });
});

describe('battle report tables (ui/battleReport.ts)', () => {
  const s = createStats(2);
  recordBuilt(s, unit(0, 'mg', 125));
  recordDamage(s, 0, 'mg', unit(1, 'infantry', 80), 300, false, 'mg', 5);
  recordDamage(s, 0, 'mg', unit(1, 'infantry', 80), 100, true, 'mg', 6);
  recordDamage(s, 1, 'mortar', unit(0, 'mg', 125, true), 50, true, 'mortar_shell', 7);
  recordDamage(s, 1, 'mortar', unit(1, 'infantry', 80), 70, true, 'mortar_shell', 8); // its own shells
  recordDamage(s, 0, '?', unit(1, 'light_tank', 200), 90, true, 'mine', 9);
  s.byType[0].mg.aliveSeconds = 200;

  it('a class: damage to the enemy, per second of a unit on the field, cost destroyed; only the sides shown', () => {
    const [mg, mine] = classRows(s, [0]);
    expect(mg).toMatchObject({ id: 'mg', dmg: 400, perS: 2, value: 80, spent: 125 });
    expect(mine.id).toBe('?');
    expect(mg.share + mine.share).toBeCloseTo(1);
    expect(classRows(s, [1])).toMatchObject([{ id: 'mortar', dmg: 50, value: 125 }]);
  });

  it('matrices: own fire and mines have rows of their own, empty rows and columns are left out', () => {
    const k = crossTable(s.matrix, 'kills');
    expect(k.rows).toEqual(['mg', 'mortar', '?', 'ownFire']);
    expect(k.cols).toEqual(['infantry', 'light_tank', 'fixed']);
    expect([k.at('mg', 'infantry'), k.at('ownFire', 'infantry'), k.at('mortar', 'infantry'), k.at('mortar', 'fixed')]).toEqual([1, 1, 0, 1]);
    const sumKills = k.rows.reduce((n, a) => n + k.cols.reduce((m, v) => m + k.at(a, v), 0), 0);
    expect(sumKills).toBe(s.report.f.reduce((n, f) => n + f.lostTotal + f.worksLost, 0));
    expect(crossTable(s.matrix, 'dmg').at('mg', 'infantry')).toBe(400);
    expect(['999.4', '1234', '12345'].map((x) => short(Number(x)))).toEqual(['999', '1.2k', '12k']);
  });

  it('every text of the report is there in both languages', () => {
    expect(Object.keys(REPORT_ZH).sort()).toEqual(Object.keys(REPORT_EN).sort());
  });

  it('the crew of an emplacement that leaves the map is not a lost machine gun', () => {
    const e = createStats(2);
    recordRemoval(e, unit(0, 'mg', 125, true), 'evacuated', -1, 10);
    recordRemoval(e, unit(0, 'mg', 125), 'evacuated', -1, 10);
    expect(e.byType[0].mg.lost).toBe(1);
    expect(e.byType[0].fixed.lost).toBe(1);
    expect(e.report.f[0]).toMatchObject({ lostTotal: 1, worksLost: 1 });
  });
});

describe('the curves of the report (ui/reportCharts.ts)', () => {
  const s = createStats(3);
  const point = (v: number[]) => v.map((x) => ({ p: 0, m: 0, incP: x, incM: 1, units: x, pop: 0, popCap: 0, held: x, resolve: 0, lost: 0, value: 10 * x }));
  s.timeline.push({ t: 30, f: point([5, 5, 5]) }, { t: 60, f: point([8, 7, 2]) }, { t: 90, f: point([9, 8, 0]) }, { t: 120, f: point([9, 9, 0]) });
  recordDamage(s, 0, 'mg', unit(2, 'infantry', 80), 100, true, 'mg', 6);
  recordDamage(s, 0, 'mg', unit(2, 'infantry', 80), 100, true, 'mg', 40);
  const world = { stats: s, time: 120, factions: [0, 1, 2].map((id) => ({ id, eliminatedAt: id === 2 ? 80 : null })) } as unknown as World;

  it('every side has one, and the curve of a side that is out ends', () => {
    const d = chartData(world, 'held', 'cumulative');
    expect(d.curves.map((c) => c.f)).toEqual([0, 1, 2]);
    expect(d.curves.map((c) => c.end)).toEqual([3, 3, 2]);
    expect(d.max).toBeGreaterThanOrEqual(9);
    expect(chartData(world, 'income', 'cumulative').curves[0].v).toEqual([6, 9, 10, 10]);
  });
  it('losses and kills by stretch or added up, on the same clock', () => {
    expect(chartData(world, 'lost', 'bucket').curves[2].v).toEqual([0, 1, 1, 0, 0]);
    expect(chartData(world, 'lost', 'cumulative').curves[2].v).toEqual([0, 1, 2, 2, 2]);
    expect(chartData(world, 'kills', 'cumulative')).toMatchObject({ t: [0, 30, 60, 90, 120] });
    expect(chartData(world, 'kills', 'cumulative').curves[0].v).toEqual([0, 1, 2, 2, 2]);
  });
  it('the scale ends at a round number whose half is whole', () => {
    for (const v of [0, 1, 3, 7, 11, 49, 51, 730, 36543]) { const m = niceMax(v); expect(m).toBeGreaterThanOrEqual(v); expect(Number.isInteger(m / 2)).toBe(true); expect(m).toBeLessThanOrEqual(Math.max(4, 2.5 * v)); }
  });
});

describe('battle report wiring (damage.ts)', () => {
  it('applyDamage passes the weapon and the game time to the report', async () => {
    const { loadGameData } = await import('../src/data');
    const { createMatch } = await import('../src/sim/sim');
    const { applyDamage } = await import('../src/sim/damage');
    const match = createMatch(loadGameData(), { mapId: 'generated', factions: 2, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true });
    const w = match.world;
    const victim = [...w.units.values()].find((u) => u.owner === 1 && !u.fixed && u.hp > 0)!;
    expect(victim).toBeTruthy();
    w.tick = 95 * w.tickHz;
    applyDamage(w, victim, 1e9, 0, 'howitzer_shell', 'howitzer');
    const r = w.stats.report;
    expect(r.f[1].lost).toEqual({ [victim.def.id]: 1 });
    expect(r.f[1].lostByCause).toEqual({ howitzer: 1 });
    expect(r.f[1].lostSeries).toEqual([0, 0, 0, 1]);
    expect(r.f[0].killsByArm).toEqual({ howitzer: 1 });
    expect(r.f[1].lostTotal).toBe(w.factions[1].lostUnits);
  }, 60_000);
});
