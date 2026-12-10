import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import { bridgeSites } from '../src/sim/bridgeSites';
import { planBridges } from '../src/render/water/waterArt';
import { LIGHT_WEAR_K, lookFor, siteIdsFor } from '../src/render/water/bridgeStates';
import { BRIDGE_DAMAGE } from '../src/sim/bridgeDamage';

describe('bridge plans to sim bridge sites', () => {
  const t = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));
  const plans = planBridges(t, t.visualHeights);
  const sites = bridgeSites(t);
  const ids = siteIdsFor(plans, sites);

  it('maps road plan k to site k with the same centre, and rail plans to the nearest rail site', () => {
    let road = 0;
    plans.forEach((p, k) => {
      if (p.type === 'rail') {
        expect(ids[k]).toBeGreaterThanOrEqual(0);
        const s = sites[ids[k]];
        expect(s.kind).toBe('rail');
        expect(Math.hypot(s.x - p.x, s.z - p.z)).toBeLessThan(15);
      } else {
        expect(ids[k]).toBe(road);
        expect(sites[road].kind).toBe('road');
        expect(Math.hypot(sites[road].x - p.x, sites[road].z - p.z)).toBeLessThan(1e-6);
        road++;
      }
    });
    expect(new Set(ids.filter((i) => i >= 0)).size).toBe(ids.filter((i) => i >= 0).length);
  });
});

describe('bridge look from the sim state', () => {
  it('shows light damage on worn but still intact bridges, then the stepped states', () => {
    const f = BRIDGE_DAMAGE.damagedFrac;
    const lightAt = Math.ceil(255 * f * LIGHT_WEAR_K);
    expect(lookFor(0, 0, f)).toMatchObject({ state: 0, light: false });
    expect(lookFor(0, lightAt - 1, f)).toMatchObject({ state: 0, light: false });
    expect(lookFor(0, lightAt, f)).toMatchObject({ state: 0, light: true });
    expect(lookFor(1, 80, f)).toMatchObject({ state: 1, light: false });
    expect(lookFor(2, 255, f)).toMatchObject({ state: 2, repair: 0 });
  });

  it('reads the repair stage and whether a destroyed bridge still lets units across', () => {
    const f = BRIDGE_DAMAGE.damagedFrac;
    expect(lookFor(3, 255, f, 128, true)).toEqual({ state: 2, light: false, repair: Math.floor((128 / 255) * 16) / 16, crossable: false });
    expect(lookFor(2, 255, f, 0, false).crossable).toBe(true);
  });
});
