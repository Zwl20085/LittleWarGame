import { expect, it } from 'vitest';
import { wayM } from '../src/sim/groups/arrive';

it('the way runs from where it stands through every point (arrive.ts)', () => {
  expect(wayM({ x: 0, z: 0 }, [{ x: 300, z: 0 }, { x: 300, z: 400 }])).toBe(700);
  expect(wayM({ x: 0, z: 0 }, [])).toBe(0);
});
