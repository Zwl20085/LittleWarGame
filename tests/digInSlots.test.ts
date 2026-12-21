import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { assignBuilders, frontDigPool } from '../src/sim/fortplans';
import { jobOf } from '../src/sim/structures';
import { digBay, digSlotReachM, digsFromSlot, markDigIn, newBay } from '../src/sim/fieldworks';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import type { Fort, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

/**
 * 5.1 (lead, soak round): a front's riflemen dig where they stand. 6 rifle squads at their slots and
 * 1 engineer on a 200 m defend line: the dig pool (fortplans.frontDigPool) and the builder assignment
 * never send a rifle squad to a bay farther than digIn reach (~22 m) from its slot, the engineer
 * takes the bays nobody stands at, and the line is finished. Movement is replaced by placing the
 * digger at the bay (the walk itself is movement's), so the test reads the dig rules only.
 */
describe('5.1 dig-in: riflemen dig at their slots', () => {
  it('6 liners + 1 engineer on a 200 m line: rifles stay within reach of their slots; the line finishes', () => {
    const m = createMatch(loadGameData(), { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true });
    const w = m.world;
    const f = w.factions[0];
    const s = f.fronts[0];
    const hq = w.hqPos(0);
    const toward = Math.atan2(w.terrain.depth / 2 - hq.z, w.terrain.width / 2 - hq.x);
    // 900 m out: beyond the capital's labour radius, so the sites need diggers.
    const c = { x: hq.x + Math.cos(toward) * 900, z: hq.z + Math.sin(toward) * 900 };
    const along = (d: number, back = 0): V2 => ({
      x: c.x - Math.sin(toward) * d - Math.cos(toward) * back,
      z: c.z + Math.cos(toward) * d - Math.sin(toward) * back,
    });
    for (const u of w.unitsOf(0)) if (!u.fixed) u.hp = 0;
    w.removeDead();
    // Slots every 30 m (formation interval), bays every 15 m along the line 4 m ahead of them.
    const rifles: Unit[] = [];
    for (let k = 0; k < 6; k++) {
      const slot = along(-75 + k * 30, 4);
      const u = w.spawnUnit(0, 'infantry', slot, s.id);
      u.pos.x = slot.x; u.pos.z = slot.z; u.opRole = 'line';
      s.slots[u.id] = slot;
      rifles.push(u);
    }
    const eng = w.spawnUnit(0, 'engineer', along(0, 20), s.id);
    eng.opRole = 'line';
    const bays: Fort[] = [];
    for (let k = 0; k < 13; k++) {
      const fort = newBay(w, 0, along(-97.5 + k * 15), along(-82.5 + k * 15), toward);
      w.forts.push(fort);
      markDigIn(w, fort);
      bays.push(fort);
    }
    w.spatial.rebuild(w.aliveUnits);
    const reach = digSlotReachM();
    expect(reach).toBeCloseTo(1.5 * FIELDWORKS_TABLE.bayM, 9);
    // A squad away from its slot takes no new bay; one at its slot only bays within reach.
    const away = rifles[0];
    const home = { ...away.pos };
    away.pos.x += 30;
    expect(frontDigPool(w, f, s.id, bays[1])).not.toContain(away);
    away.pos.x = home.x; away.pos.z = home.z;
    let worst = 0;
    let rounds = 0;
    for (; rounds < 400 && bays.some((b) => b.progress < 1); rounds++) {
      w.tick += 2 * w.tickHz;
      for (const b of bays) {
        if (b.progress >= 1) continue;
        const pool = frontDigPool(w, f, s.id, b);
        for (const u of pool) if (u.def.id !== 'engineer') expect(dist(b.pos, s.slots[u.id])).toBeLessThanOrEqual(reach);
        assignBuilders(w, [b], () => pool, 'front');
      }
      for (const u of [...rifles, eng]) {
        const b = bays.find((x) => x.id === jobOf(w, u));
        if (!b) continue;
        if (u.def.id !== 'engineer') expect(digsFromSlot(u, s.slots[u.id], b, false)).toBe(true);
        for (let i = 0; i < 5; i++) digBay(u, b, (p) => { u.pos.x = p.x; u.pos.z = p.z; }, () => undefined);
        if (u.def.id !== 'engineer') worst = Math.max(worst, dist(u.pos, s.slots[u.id]));
      }
    }
    process.stdout.write(`bays ${bays.length}, finished ${bays.filter((b) => b.progress >= 1).length} after ${rounds} rounds; worst rifle distance from slot ${worst.toFixed(1)} m (reach ${reach.toFixed(1)})\n`);
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThanOrEqual(24);
    expect(bays.every((b) => b.progress >= 1)).toBe(true);
  });
});
