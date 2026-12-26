import { describe, expect, it } from 'vitest';
import { pincerShapes, ringOf, type PincerFoe, type PincerRules, type PincerStretch } from '../src/sim/groups/pincer';
import { inPoly } from '../src/sim/envelop';

const rules: PincerRules = { groupWorth: 1000, bodyUnits: 4, depthM: 250, besideM: 200, mps: 4, wayShare: 1.15 };
/** Our line runs north to south at x = 0, a stretch every 300 m; he is to the east. */
const line = (n: number): PincerStretch[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, area: { a: { x: 0, z: i * 300 }, b: { x: 0, z: (i + 1) * 300 }, depthM: 200 }, facing: 0, usable: true }));
const foe = (x: number, z: number, worth = 100): PincerFoe => ({ at: { x, z }, worth, mps: 3, stretch: Math.floor(z / 300) + 1, aheadM: x });
const body = (z: number, n = 12, x = 350): PincerFoe[] => Array.from({ length: n }, (_, i) => foe(x + (i % 3) * 30, z - 110 + (i * 220) / n));
const all = (): boolean => true;

describe('the pincer (pincer.ts)', () => {
  it('a battle group of his line: an entry on each side of it, the arms past its flanks, the junction just behind its last man, all of it inside', () => {
    const foes = body(1050);
    const s = pincerShapes(line(7), foes, all, [], rules).find((x) => x.stretch === 4)!;
    expect(s.pins).toEqual([4]);
    expect(s.object).toBe(1200);
    expect(s.tails[0].z).toBeLessThanOrEqual(900);
    expect(s.tails[1].z).toBeGreaterThanOrEqual(1200);
    expect(s.junction.x).toBeCloseTo(410 + 250, 0);
    expect(foes.every((f) => inPoly(f.at, ringOf(s)))).toBe(true);
    expect(s.wayM).toBeLessThan(1200);
  });
  it('less than a group is no body; so many men in a place of his are', () => {
    expect(pincerShapes(line(7), body(1050, 6), all, [], rules)).toEqual([]);
    expect(pincerShapes(line(7), body(1050, 6), all, [{ pos: { x: 380, z: 1050 }, r: 150 }], rules).length).toBeGreaterThan(0);
  });
  it('who stands behind his line in depth is not the body, and the junction does not go behind him', () => {
    const s = pincerShapes(line(7), [...body(1050), ...body(1050, 12, 1000)], all, [], rules).find((x) => x.stretch === 4)!;
    expect(s.object).toBe(1200);
    expect(s.junction.x).toBeLessThan(700);
  });
  it('who is not held and can be out before the arms have met is not counted: held in front it is offered, else not', () => {
    expect(pincerShapes(line(7), body(1050), () => false, [], rules)).toEqual([]);
    expect(pincerShapes(line(7), body(1050), all, [], rules).length).toBeGreaterThan(0);
  });
  it('no entry on one side, or one that cannot be used: no offer', () => {
    expect(pincerShapes(line(7), body(150), all, [], rules)).toEqual([]);
    const l = line(7).map((x) => (x.id === 3 || x.id === 2 ? { ...x, usable: false } : x));
    expect(pincerShapes(l, body(1050), all, [], rules)).toEqual([]);
  });
  it('the run grows until two groups stand before it, no farther; the same turned by a quarter', () => {
    const foes = [...body(750), ...body(1050), ...body(1350)];
    const got = pincerShapes(line(7), foes, all, [], rules);
    for (const s of got) expect(s.pins.length).toBeLessThanOrEqual(2);
    const turn = (p: { x: number; z: number }) => ({ x: -p.z, z: p.x });
    const l = line(7).map((x) => ({ ...x, area: { ...x.area, a: turn(x.area.a), b: turn(x.area.b) }, facing: Math.PI / 2 }));
    const t = pincerShapes(l, foes.map((f) => ({ ...f, at: turn(f.at) })), all, [], rules);
    expect(t.map((x) => [x.stretch, x.pins, Math.round(x.wayM), x.object])).toEqual(got.map((x) => [x.stretch, x.pins, Math.round(x.wayM), x.object]));
  });
});
