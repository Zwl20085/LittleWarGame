import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { COMMAND6_AB, type UnitTask } from '../src/sim/groups/contracts';
import { ASSAULT } from '../src/sim/squadTable';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import { at, clear, openField, run, squad, work } from './fixtures/firefight';

/**
 * Halt to fire under the battle groups (the counterpart of fireHalt51 "5.1 halt to fire", whose squads are sent by a front):
 * the same bare field and fights, the squads sent by Unit.order6.
 */
const f = openField(loadGameData());
const w = f.world;
let rev = 1;
const send = (u: Unit, to: V2, purpose: UnitTask['purpose'], r = 30): void => {
  u.order6 = { groupId: 9001, role: purpose === 'take' ? 'assault' : 'line', purpose, area: { a: { ...to }, b: { ...to }, depthM: r }, facing: 0, revision: ++rev } as UnitTask;
};
const dummy = (x: number, z = 0): Unit => { const t = squad(f, 1, 'infantry', at(f, x, z)); t.thinkAt = Infinity; return t; };
/** Shots of `u` on the move at a target farther than the last rush. */
const walking = (u: Unit): number => f.shots.filter((s) => s.u === u && s.moving && s.target && dist(s.target.pos, u.pos) > ASSAULT.startM + 5).length;

beforeEach(() => { COMMAND6_AB.on = true; clear(f); });
afterEach(() => { COMMAND6_AB.on = false; });

describe('6.0 halt to fire', () => {
  it('out of range it closes first, without firing; then it stands and fires, and keeps its task', () => {
    const a = squad(f, 0, 'infantry', at(f, -115));
    const b = dummy(60);
    send(a, at(f, 60), 'take');
    const d0 = dist(a.pos, b.pos);
    run(f, 4);
    expect(dist(a.pos, b.pos)).toBeLessThan(d0 - 15);
    expect(f.shots.filter((s) => s.u === a)).toHaveLength(0);
    run(f, 26);
    const shots = f.shots.filter((s) => s.u === a);
    expect(shots.length).toBeGreaterThan(3);
    expect(walking(a)).toBe(0);
    expect(a.order6!.purpose).toBe('take');
  });

  it('an assault goes in by bounds: some move under the fire of the others, and it arrives', () => {
    const as = [0, 1, 2].map((i) => squad(f, 0, 'infantry', at(f, -110, (i - 1) * 22)));
    const b = dummy(60);
    // (held down, but he does not break: a steady enemy is not gone in on, a broken one needs no bounds)
    const down = (): void => { Object.assign(b, { hp: b.def.maxHp, suppression: 0.9, morale: 60, moraleState: 'pinned', routing: false }); };
    as.forEach((u, i) => send(u, at(f, 60, (i - 1) * 22), 'take', 40));
    let both = 0;
    let near = false;
    run(f, 150, () => near, () => {
      down();
      if (as.some((u) => u.moving) && as.some((u) => !u.moving && w.time - u.lastFiredAt < 2)) both++;
      near = as.some((u) => dist(u.pos, b.pos) < 30);
    });
    process.stdout.write(`HALT60 bounds under fire ${(both / 20).toFixed(1)} s\n`);
    expect(both).toBeGreaterThan(20 * 3);
    expect(near).toBe(true);
    for (const u of as) expect(walking(u)).toBe(0);
  });

  it('no freeze: three squads take on one squad in a trench, and within two minutes it is broken or they are on it', () => {
    work(f, 0, 'field_cover', at(f, -30, -2), 0);
    work(f, 1, 'trench', at(f, 50), Math.PI);
    const as = [0, 1, 2].map((i) => squad(f, 0, 'infantry', at(f, -30, (i - 1) * 22)));
    const b = squad(f, 1, 'infantry', at(f, 50));
    as.forEach((u) => send(u, at(f, 50), 'take', 40));
    send(b, at(f, 50), 'hold', 20);
    const t = run(f, 120, () => b.hp <= 0 || b.routing || b.behavior === 'retreat' || as.some((u) => u.hp > 0 && dist(u.pos, at(f, 50)) < 15));
    expect(t).toBeLessThan(120);
  });

  it('a squad that goes back does not stop to shoot', () => {
    const a = squad(f, 0, 'infantry', at(f, 0));
    dummy(60);
    send(a, at(f, -100), 'withdraw', 20);
    run(f, 8);
    expect(f.shots.filter((s) => s.u === a)).toHaveLength(0);
    expect(dist(a.pos, at(f, 0))).toBeGreaterThan(8);
  });
});
