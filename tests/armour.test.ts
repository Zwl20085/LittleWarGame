import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { pairTankDesant, tankDesantTick } from '../src/sim/tankDesant';
import { ARTY, shellWorth } from '../src/sim/combat';
import { dist } from '../src/sim/vec';

const data = loadGameData();

function world() {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: false });
  return m.world;
}

describe('2.2 artillery conserves shells (wave 2)', () => {
  it('a lone squad inside a building or a lone vehicle is not worth a shell; an exposed group is', () => {
    expect(shellWorth(0.8, true, 0)).toBeLessThan(ARTY.minWorth);
    expect(shellWorth(0.25, false, 0)).toBeLessThan(ARTY.minWorth);
    expect(shellWorth(0.8, false, 0)).toBeGreaterThan(ARTY.minWorth + ARTY.lowAmmoExtra);
    expect(shellWorth(0.8, true, 1)).toBeGreaterThan(ARTY.minWorth);
    expect(shellWorth(1, false, 1)).toBeGreaterThan(shellWorth(0.8, false, 0));
  });
});

describe('4.0 tank desant (坦克搭载步兵)', () => {
  it('tanks carry friendly infantry at tank speed and dismount when enemies are close', () => {
    const w = world();
    const tank = w.spawnUnit(0, 'medium_tank', { x: 600, z: 600 });
    const rifle = w.spawnUnit(0, 'infantry', { x: 612, z: 600 });
    tank.behavior = 'advance';
    rifle.behavior = 'advance';
    tank.dest = { x: 1000, z: 600 };
    rifle.dest = { x: 1000, z: 600 };
    pairTankDesant(w, tank, rifle);
    expect(tank.riderId).toBe(rifle.id);
    expect(rifle.ridingTankId).toBe(tank.id);
    tank.pos.x = 680;
    tank.moving = true;
    tank.speedNow = 3.8;
    tankDesantTick(w);
    expect(rifle.pos.x).toBe(680);
    expect(rifle.speedNow).toBe(3.8);
    // Enemy enters dismount radius -> automatic dismount around the tank
    const foe = w.spawnUnit(1, 'infantry', { x: 740, z: 600 });
    w.spatial.rebuild(w.aliveUnits);
    w.tick = 8 - (tank.id % 8);
    tankDesantTick(w);
    expect(rifle.ridingTankId).toBeNull();
    expect(tank.riderId).toBeNull();
    expect(dist(rifle.pos, tank.pos)).toBeLessThan(16);
    expect(foe.hp).toBeGreaterThan(0);
  });
});
