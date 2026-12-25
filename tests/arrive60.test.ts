import { describe, expect, it } from 'vitest';
import { arriveS, marchS, wayM, whoRides } from '../src/sim/groups/arrive';

const ride = { mps: 8, loadS: 15, minTripM: 1000, clearM: 450 };

describe('when a group is there (arrive.ts)', () => {
  it('the way runs from where it stands through every point', () => {
    expect(wayM({ x: 0, z: 0 }, [{ x: 300, z: 0 }, { x: 300, z: 400 }])).toBe(700);
    expect(wayM({ x: 0, z: 0 }, [])).toBe(0);
    expect(arriveS({ at: { x: 0, z: 0 }, mps: 2 }, [{ x: 300, z: 0 }, { x: 300, z: 400 }])).toBe(350);
  });
  it('a ride is taken when the way is a trip and riding is sooner; the last stretch is walked', () => {
    expect(marchS(900, 2.7, ride)).toBeCloseTo(900 / 2.7);
    expect(marchS(2050, 2.7, ride)).toBeCloseTo(15 + 1600 / 8 + 450 / 2.7);
    expect(marchS(2050, 11.4, ride)).toBeCloseTo(2050 / 11.4);
  });
  it('the trucks go to the longest way first, each group whole or not at all', () => {
    const gs = [{ id: 1, squads: 16, m: 1500 }, { id: 2, squads: 16, m: 2500 }, { id: 3, squads: 16, m: 600 }, { id: 4, squads: 0, m: 3000 }, { id: 5, squads: 8, m: 1200 }];
    expect(whoRides(gs, 48, 1000)).toEqual([2, 1, 5]);
    expect(whoRides(gs, 24, 1000)).toEqual([2, 5]);
    expect(whoRides(gs, 0, 1000)).toEqual([]);
  });
});
