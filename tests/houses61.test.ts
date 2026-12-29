import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { BUILDING } from '../src/sim/config';
import { buildingIndexAt, isCollapsed, nearWall } from '../src/sim/buildings';
import { selectTarget } from '../src/sim/combat';
import { coverAgainst } from '../src/sim/damage';
import { levelOf } from '../src/sim/protection';
import { atWindows, faceWindow, hitBuilding, housedIn, markShot, occupyHouse } from '../src/sim/shelter';
import { createMatch } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';

/** 6.1: a house has a front and a back, and a house that comes down is rubble one can cross. */
const data = loadGameData();

describe('houses in the fight (6.1)', () => {
  const w = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 3, difficulty: 'normal', playerSlot: 0, armyScale: 1 }).world;
  const t = w.terrain;
  // A lone farm house: nothing else within 60 m.
  const k = t.buildings.findIndex((b, i) => b.kind === 'house' && t.buildings.every((o, j) => i === j || Math.hypot(o.x - b.x, o.z - b.z) > 30)
    && [-50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50].every((d) => t.groundAt(b.x + d, b.z) === Ground.Open && Math.abs(t.heightAt(b.x + d, b.z) - t.heightAt(b.x, b.z)) < 0.8));
  if (k < 0) throw new Error('no lone house on level ground');
  const b = t.buildings[k];
  const put = (owner: number, id: string, p: V2): Unit => {
    const u = w.spawnUnit(owner, id, p);
    u.pos.x = p.x; u.pos.z = p.z; u.prev.x = p.x; u.prev.z = p.z;
    u.y = t.heightAt(p.x, p.z);
    u.cover = t.coverAt(p.x, p.z);
    return u;
  };
  const foeAt = { x: b.x + 45, z: b.z };
  const house = (): Unit => {
    w.tick += 600 * w.tickHz; // (the last squad's claim on its place has run out)
    w.spatial.rebuild([...w.units.values()]);
    const u = put(0, 'infantry', { x: b.x - 9, z: b.z });
    expect(markShot(w, u, foeAt, 40)).toBe(true);
    // (it walks in: here it stands at its place)
    const spots: V2[] = [];
    for (let a = 0; a < 6.28; a += 0.05) for (let r = 4; r < 10; r += 0.25) spots.push({ x: b.x + Math.cos(a) * r, z: b.z + Math.sin(a) * r });
    for (const p of spots) {
      if (t.buildingH(p.x, p.z) > 0) continue;
      u.pos.x = p.x; u.pos.z = p.z;
      if (housedIn(w, u) >= 0) break;
    }
    expect(housedIn(w, u)).toBe(k);
    u.y = t.heightAt(u.pos.x, u.pos.z);
    u.cover = t.coverAt(u.pos.x, u.pos.z);
    return u;
  };

  it('protects at its windows only, and the squad turns when it fires the other way', () => {
    const u = house();
    const back = { x: b.x - 60, z: b.z };
    expect(atWindows(w, u, foeAt)).toBe(true);
    expect(atWindows(w, u, back)).toBe(false);
    expect(levelOf(w, u, foeAt, coverAgainst(w, u, foeAt))).toBe('house');
    expect(levelOf(w, u, back, coverAgainst(w, u, back))).toBe('light');
    faceWindow(w, u, back);
    expect(levelOf(w, u, back, coverAgainst(w, u, back))).toBe('house');
    expect(levelOf(w, u, foeAt, coverAgainst(w, u, foeAt))).toBe('light');
    w.units.delete(u.id);
  });

  it('a squad told to hold a house the other way looks the other way', () => {
    w.tick += 600 * w.tickHz;
    const u = put(0, 'infantry', { x: b.x - 9, z: b.z });
    w.spatial.rebuild([...w.units.values()]);
    const p = occupyHouse(w, u, 0, 60, () => true)!;
    u.pos.x = p.x; u.pos.z = p.z;
    expect(atWindows(w, u, { x: p.x + 80, z: p.z })).toBe(true);
    expect(occupyHouse(w, u, Math.PI, 60, () => true)).toEqual(p);
    expect(atWindows(w, u, { x: p.x + 80, z: p.z })).toBe(false);
    expect(atWindows(w, u, { x: p.x - 80, z: p.z })).toBe(true);
    w.units.delete(u.id);
  });

  it('rubble does not shield the house next to it', () => {
    const near = (i: number): number => t.buildings.findIndex((o, j) => j > i && o.kind === 'house' && Math.hypot(o.x - t.buildings[i].x, o.z - t.buildings[i].z) < 10);
    const i = t.buildings.findIndex((o, j) => o.kind === 'house' && near(j) >= 0);
    const [h, n] = [t.buildings[i], t.buildings[near(i)]];
    hitBuilding(w, { x: h.x, y: 0, z: h.z }, 9999, 1);
    expect(isCollapsed(w, i)).toBe(true);
    const d = Math.hypot(h.x - n.x, h.z - n.z);
    hitBuilding(w, { x: n.x + ((h.x - n.x) / d) * 2.5, y: 0, z: n.z + ((h.z - n.z) / d) * 2.5 }, 9999, 1);
    expect(isCollapsed(w, near(i))).toBe(true);
  });

  it('fires at who is in front before who is behind; with nobody in front it takes the one behind', () => {
    const u = house();
    const behind = put(1, 'infantry', { x: b.x - 35, z: b.z });
    const front = put(1, 'infantry', foeAt);
    for (const e of [behind, front]) w.visibleTo[0].add(e.id);
    w.spatial.rebuild([...w.units.values()]);
    selectTarget(w, u, null);
    expect(u.targetId).toBe(front.id);
    w.units.delete(front.id);
    w.spatial.rebuild([...w.units.values()]);
    u.targetId = null;
    selectTarget(w, u, null);
    expect(u.targetId).toBe(behind.id);
    w.units.delete(behind.id);
    w.units.delete(u.id);
  });

  it('comes down on its squad and leaves rubble that men, tanks and sight can cross', () => {
    const u = house();
    const tank = put(1, 'medium_tank', foeAt);
    const nav = w.navFor(tank);
    expect(nav.passable({ x: b.x, z: b.z })).toBe(false);
    expect(nearWall(t, b.x + b.w / 2 + 1, b.z)).toBe(true);
    const hp = u.hp;
    hitBuilding(w, { x: b.x, y: t.heightAt(b.x, b.z) + 2, z: b.z }, BUILDING.collapseHp.house + 1, 1);
    expect(isCollapsed(w, k)).toBe(true);
    expect(u.hp).toBeLessThan(hp);
    expect(housedIn(w, u)).toBe(-1);
    expect(buildingIndexAt(t, b.x, b.z)).toBe(k);
    expect(t.buildingH(b.x, b.z)).toBe(0);
    expect(t.coverAt(b.x, b.z)).toBe(2); // (town ground: light cover once the cap is applied)
    expect(nav.passable({ x: b.x, z: b.z })).toBe(true);
    expect(nearWall(t, b.x + b.w / 2 + 1, b.z)).toBe(false);
    expect(t.los(b.x - 15, t.heightAt(b.x - 15, b.z) + 1.6, b.z, b.x + 15, t.heightAt(b.x + 15, b.z) + 1.6, b.z)).toBe(true);
  });
});
