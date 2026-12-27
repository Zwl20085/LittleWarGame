import { describe, expect, it } from 'vitest';
import { crossing } from '../src/sim/exitBlock';

describe('5.1 exit blocks', () => {
  it('crossing: where a way into the capital last enters the circle', () => {
    expect(crossing([{ x: 1000, z: 0 }, { x: 0, z: 0 }], { x: 0, z: 0 }, 400)).toEqual({ x: 400, z: 0 });
    expect(crossing([{ x: 300, z: 0 }, { x: 0, z: 0 }], { x: 0, z: 0 }, 400)).toBeNull();
  });

});
