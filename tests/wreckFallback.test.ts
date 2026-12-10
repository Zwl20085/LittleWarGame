import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { UnitArt } from '../src/render/units/unitArt';

/**
 * Units stage 12: a vehicle or gun that dies before its view was ever drawn with the art (off screen,
 * or during a fast-forward) still leaves an art wreck of its type, not the 4.x dark-material wreck
 * (the black AT-gun silhouette in the deathA fire crops; the 4.x wreck shows only on the loads whose
 * frames happened to see that death).
 */
describe('art wrecks for never-drawn vehicles (units stage 12)', () => {
  it('wreckTank falls back to the type\'s art when the view was never drawn', () => {
    const a = new UnitArt(new THREE.Group(), '');
    const added: number[] = [];
    const fake = { addWreck: (_t: number, x: number) => added.push(x) };
    (a as unknown as { tanks: Map<string, unknown> }).tanks.set('at_gun', fake);
    // Never drawn: no view-to-art entry. Without a type there is nothing to draw it with.
    expect(a.wreckTank(7, 1, 0, 2, 0, 0, 0, 1)).toBe(false);
    // With its type: the type's art takes the wreck.
    expect(a.wreckTank(7, 3, 0, 2, 0, 0, 0, 1, 'at_gun')).toBe(true);
    expect(added).toEqual([3]);
    // A type without art (not loaded): the caller falls back to 4.x.
    expect(a.wreckTank(8, 4, 0, 2, 0, 0, 0, 1, 'howitzer')).toBe(false);
  });
});
