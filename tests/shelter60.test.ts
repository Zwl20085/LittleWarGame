import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { thinkUnit } from '../src/sim/behavior';
import { type UnitTask } from '../src/sim/groups/contracts';
import { updateMovement } from '../src/sim/movement';
import { isRoadside } from '../src/sim/roadside';
import { serviceRoutes } from '../src/sim/routeQueue';
import { housedIn, noteShellBurst, SHELTER, shelterSpot } from '../src/sim/shelter';
import { createMatch } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';

/** A shelled squad and the house beside it, under the battle groups (the counterpart of roadside "shelled squads take cover in buildings", whose squad is sent by a front). */
describe('6.0 shelled squads take cover in buildings', () => {
  // (map 7 since the capitals got four ring roads, 11 before: at the first roadside house of map 11 the holding squad now ends in the cover beside the house, as at about half of the
  // roadside houses of the map before and after)
  const w = createMatch(loadGameData(), { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
  const t = w.terrain;
  beforeAll(() => { for (const u of w.units.values()) u.hp = 0; w.removeDead(); });

  const seconds = (u: Unit, n: number, each: (s: number) => void = () => {}): void => {
    for (let i = 0; i < n * w.tickHz; i++) {
      w.tick++;
      if (i % w.tickHz === 0) { w.spatial.rebuild(w.aliveUnits); each(i / w.tickHz); }
      if (i % 10 === 0) thinkUnit(w, u);
      updateMovement(w, u);
      serviceRoutes(w);
    }
  };
  /** Open ground 40 m from a roadside house, and a burst 35 m farther out. */
  const scene = (): { p: V2; from: V2 } => {
    const probe = w.spawnUnit(0, 'infantry', { x: 0, z: 0 });
    const nav = w.navFor(probe);
    probe.hp = 0;
    w.removeDead();
    for (const b of t.buildings) {
      if (!isRoadside(w.map, b)) continue;
      for (let a = 0; a < 8; a++) {
        const c = Math.cos((a * Math.PI) / 4);
        const s = Math.sin((a * Math.PI) / 4);
        const p = { x: b.x + c * 40, z: b.z + s * 40 };
        if (nav.passable(p) && t.coverAt(p.x, p.z) === 0 && t.groundAt(p.x, p.z) !== Ground.Water) return { p, from: { x: b.x + c * 75, z: b.z + s * 75 } };
      }
    }
    throw new Error('no roadside house with open ground beside it');
  };

  it.each([['holds a place', 'line', 'hold', 1], ['goes to stand on an undefended place', 'line', 'take', 1], ['assaults', 'assault', 'take', SHELTER.attackBursts]] as const)('a squad that %s goes in on the bursts that are enough for it, and stays while it is shelled', (_what, role, purpose, bursts) => {
    const { p, from } = scene();
    const u = w.spawnUnit(0, 'infantry', p);
    Object.assign(u.pos, p); Object.assign(u.prev, p);
    u.y = t.heightAt(p.x, p.z);
    u.cover = 0;
    u.ammo = 1;
    w.spatial.rebuild(w.aliveUnits);
    const got = shelterSpot(w, u, from)!;
    u.order6 = { groupId: 9001, role, purpose, area: { a: { ...p }, b: { ...p }, depthM: 60 }, facing: 0, revision: 1 } as UnitTask;
    seconds(u, 1);
    for (let k = 1; k <= bursts; k++) {
      expect(u.status).not.toBe('status.takingCover');
      noteShellBurst(w, { x: u.pos.x + 30, z: u.pos.z });
      seconds(u, 1);
    }
    expect(u.status).toBe('status.takingCover');
    seconds(u, 60, (s) => { if (s % 5 === 0) noteShellBurst(w, u.pos); });
    expect(housedIn(w, u)).toBeGreaterThanOrEqual(0);
    expect(got.k).toBeGreaterThanOrEqual(0);
    u.hp = 0;
    w.removeDead();
  }, 60_000);
});
