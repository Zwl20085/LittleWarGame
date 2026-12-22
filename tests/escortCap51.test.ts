import { describe, expect, it } from 'vitest';
import { ESCORT_CAP, ESCORT_CAP_AB, takesEscort } from '../src/sim/escortCap';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** 5.1 at most ESCORT_CAP.max units go to the help of one convoy under fire (escortCap.ts). */
const unit = (id: number, x: number, owner = 0): Unit => ({ id, owner, hp: 100, pos: { x, z: 0 } }) as unknown as Unit;

function scene(): { world: World & { time: number }; squads: Unit[]; truck: Unit; mate: Unit; far: Unit } {
  const squads = Array.from({ length: 20 }, (_, i) => unit(i + 1, i * 5));
  const truck = unit(100, 0);
  const mate = unit(101, ESCORT_CAP.convoyM - 20);
  const far = unit(102, ESCORT_CAP.convoyM + 200);
  const all = new Map([...squads, truck, mate, far].map((u) => [u.id, u]));
  const world = { time: 0, unitAlive: (id: number) => { const u = all.get(id); return u && u.hp > 0 ? u : null; } } as unknown as World & { time: number };
  return { world, squads, truck, mate, far };
}

describe('escort cap', () => {
  it('sends the first `max` that answer, the same ones at every think', () => {
    const { world, squads, truck } = scene();
    const first = squads.filter((u) => takesEscort(world, u, truck)).map((u) => u.id);
    expect(first).toEqual(squads.slice(0, ESCORT_CAP.max).map((u) => u.id));
    world.time = 1;
    expect(squads.filter((u) => takesEscort(world, u, truck)).map((u) => u.id)).toEqual(first);
  });

  it('counts the trucks of one convoy together, another convoy by itself', () => {
    const { world, squads, truck, mate, far } = scene();
    squads.slice(0, ESCORT_CAP.max).forEach((u) => takesEscort(world, u, truck));
    expect(takesEscort(world, squads[10], mate)).toBe(false);
    expect(takesEscort(world, squads[10], far)).toBe(true);
  });

  it('gives the place of a dead escort, or of one that stopped asking, to another', () => {
    const { world, squads, truck } = scene();
    squads.slice(0, ESCORT_CAP.max).forEach((u) => takesEscort(world, u, truck));
    (squads[0] as { hp: number }).hp = 0;
    expect(takesEscort(world, squads[10], truck)).toBe(true);
    expect(takesEscort(world, squads[11], truck)).toBe(false);
    world.time = ESCORT_CAP.staleS + 1;
    expect(takesEscort(world, squads[11], truck)).toBe(true);
  });

  it('lets everybody go with the switch off', () => {
    const { world, squads, truck } = scene();
    ESCORT_CAP_AB.on = false;
    try {
      expect(squads.every((u) => takesEscort(world, u, truck))).toBe(true);
    } finally {
      ESCORT_CAP_AB.on = true;
    }
  });
});
