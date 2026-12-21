import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step } from '../src/sim/sim';
import { thinkHighCommand } from '../src/sim/command';
import { HOME, thinkHomeDefence } from '../src/sim/homeguard';
import { staysHome } from '../src/sim/homeGarrison';
import { musterSlotOf } from '../src/sim/muster';
import type { Unit } from '../src/sim/types';
import { angleDiff, dist, headingTo } from '../src/sim/vec';

/** Round 3 home defence: forecast → graded recall → fortification → stand-down (docs/STRATEGY_LAB.md). */
function setup(): ReturnType<typeof createMatch> {
  const match = createMatch(loadGameData(), {
    mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true,
  });
  for (let i = 0; i < 60 * match.world.tickHz; i++) {
    step(match);
    match.world.fx.length = 0;
  }
  return match;
}

describe('home defence (homeguard.ts)', () => {
  it('forecasts a raid on the capital, recalls in proportion, digs in, and stands down', () => {
    const { world } = setup();
    const f = world.factions[0];
    const hq = world.hqPos(0);
    const toward = headingTo(hq, world.cityOf(0).exit);
    const at = world.terrain.freeNear({ x: hq.x + Math.cos(toward) * 380, z: hq.z + Math.sin(toward) * 380 }, 60);
    // 5.1 (muster.ts "all units come out from the capital", opening.ts deployment): at 60 s far more of the
    // army stands inside HOME.garrisonM of the HQ than in 5.0 (seed 11: forecast garrison 1290 -> 1830+), so the
    // fixed 8-unit raid (value 1180, level 0.44 in 5.0, just over activeLevel 0.4) fell to level 0.33-0.39 and
    // rightly raised no alarm. The raid is now sized to the garrison the HQ actually sees: forecast value
    // >= (garrison + levelPad), i.e. level >= 0.5 (the 5.0 case had 0.44), and never fewer than the old 8 units.
    // Same 3:1 infantry : medium-tank mix; every assertion below is unchanged.
    const valueOf = (id: string): number => world.data.units.get(id)!.costP + world.data.units.get(id)!.costM;
    const want = f.command.homeThreat.garrison + HOME.levelPad;
    const quad = 3 * valueOf('infantry') + valueOf('medium_tank');
    const n = Math.max(8, 4 * Math.ceil(want / quad));
    const raid = Array.from({ length: n }, (_, i) => world.spawnUnit(1, i % 4 < 3 ? 'infantry' : 'medium_tank', { x: at.x + (i % 4) * 6, z: at.z + Math.floor(i / 4) * 6 }, 0));
    f.p = 5000;
    // Several HQ thinks (5 s cadence), without running the sim so the raiders stay put.
    for (let k = 0; k < 4; k++) {
      f.command.nextAt = 0;
      world.tick += Math.round((HOME.calmS / 6) * world.tickHz);
      thinkHighCommand(world, f);
    }
    const ht = f.command.homeThreat;
    expect(ht.enemy).toBeGreaterThan(0);
    expect(ht.level).toBeGreaterThan(0);
    expect(ht.eta).toBeGreaterThanOrEqual(0);
    expect(Math.abs(angleDiff(ht.bearing, headingTo(hq, at)))).toBeLessThan(0.6);
    expect(ht.active).toBe(true);
    // Proportional: guards or groups committed until home strength covers the forecast × overmatch,
    // and a raid of 8 units does not pull every army group home.
    const guards = [...world.units.values()].filter((u) => u.owner === 0 && u.opRole === 'garrison' && u.opObjective === 'hq:0');
    expect(guards.length + ht.recall.length).toBeGreaterThan(0);
    expect(ht.recall.length).toBeLessThan(f.fronts.length);
    // Works on the threatened approach, within the capital's works radius.
    expect(ht.fortify).toBe(true);
    const works = world.forts.filter((w) => w.owner === 0 && (w.kind === 'trench' || w.kind === 'sandbag') && dist(w.pos, hq) < HOME.worksRadiusM);
    expect(works.length).toBeGreaterThan(0);
    for (const w of works) expect(Math.abs(angleDiff(headingTo(hq, w.pos), ht.bearing))).toBeLessThan(1.2);
    // Threat gone: after the calm period the alarm ends and recalled groups are released.
    for (const u of raid) u.hp = 0;
    for (let k = 0; k < 20; k++) {
      f.command.nextAt = 0;
      world.tick += Math.round((HOME.calmS / 3) * world.tickHz);
      thinkHighCommand(world, f);
    }
    expect(ht.active).toBe(false);
    expect(ht.recall.length).toBe(0);
  });

  it('5.1: the plain 8-unit raid at 60 s raises the alarm again (garrison = units that stay home, as in 5.0)', () => {
    const { world } = setup();
    const f = world.factions[0];
    const hq = world.hqPos(0);
    const toward = headingTo(hq, world.cityOf(0).exit);
    const at = world.terrain.freeNear({ x: hq.x + Math.cos(toward) * 380, z: hq.z + Math.sin(toward) * 380 }, 60);
    for (let i = 0; i < 8; i++) world.spawnUnit(1, i < 6 ? 'infantry' : 'medium_tank', { x: at.x + (i % 4) * 6, z: at.z + Math.floor(i / 4) * 6 }, 0);
    f.command.nextAt = 0;
    world.tick += Math.round((HOME.calmS / 6) * world.tickHz);
    thinkHighCommand(world, f);
    const ht = f.command.homeThreat;
    // 5.0 on this seed: level 0.437 (garrison 1290). Units mustering or walking out no longer count.
    expect(ht.level).toBeGreaterThanOrEqual(0.4);
    expect(ht.active).toBe(true);
  });

  it('5.1: garrison counts only units that would defend: not mustering, not walking out of the radius', () => {
    const { world } = setup();
    const hq = world.hqPos(0);
    const r = HOME.garrisonM;
    const own = [...world.units.values()].filter((u) => u.owner === 0 && u.hp > 0);
    // Every unit in muster is out, wherever it stands.
    const mustering = own.filter((u) => musterSlotOf(world, u) !== null);
    expect(mustering.length).toBeGreaterThan(0);
    for (const u of mustering) expect(staysHome(world, u, hq, r)).toBe(false);
    // A free unit inside the radius: in with no destination, or one inside; out with a destination or route end outside.
    const u = world.spawnUnit(0, 'infantry', world.terrain.freeNear({ x: hq.x + 60, z: hq.z }, 30), 0);
    const set = (dest: Unit['dest'], path: Unit['path']): boolean => { u.dest = dest; u.path = path; return staysHome(world, u, hq, r); };
    expect(set(null, [])).toBe(true);
    expect(set({ x: hq.x + r - 20, z: hq.z }, [])).toBe(true);
    expect(set({ x: hq.x + r + 20, z: hq.z }, [])).toBe(false);
    expect(set(null, [{ x: hq.x + 100, z: hq.z }, { x: hq.x + r + 200, z: hq.z }])).toBe(false);
    expect(set(null, [{ x: hq.x + 100, z: hq.z }])).toBe(true);
  });

  it('WP-Y: on a breach a unit recovering at home above the rules retreat threshold rejoins as a guard', () => {
    const { world } = setup();
    const f = world.factions[0];
    const hq = world.hqPos(0);
    const dflt = world.data.rules.morale.auto_retreat_hp_ratio;
    const near = world.terrain.freeNear({ x: hq.x + 60, z: hq.z }, 30);
    const healed = world.spawnUnit(0, 'infantry', near, 0);
    const weak = world.spawnUnit(0, 'infantry', { x: near.x + 6, z: near.z }, 0);
    healed.hp = healed.def.maxHp * (dflt + 0.1);
    weak.hp = weak.def.maxHp * dflt * 0.5;
    for (const u of [healed, weak]) u.behavior = 'recover';
    // A breach: an attacker has capture progress on the HQ point.
    f.hqProgress = { 1: 1 };
    thinkHomeDefence(world, f);
    expect(f.command.homeThreat.breach).toBe(true);
    expect(healed.opRole).toBe('garrison');
    expect(healed.opObjective).toBe('hq:0');
    expect(healed.behavior).toBe('advance');
    expect(weak.behavior).toBe('recover');
  });
});
