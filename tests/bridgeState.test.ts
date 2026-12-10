import { describe, expect, it, vi } from 'vitest';

// Some cases import waterArt (three.js, the sim) on first use: slow under a loaded machine.
vi.setConfig({ testTimeout: 30000 });
import { BRIDGE_STATE, bridgeId, bridgeStateFromSearch, planBridge, stubStateOf, type BridgeType } from '../src/render/water/bridgeLayout';

const crossing = { x: 812.4, z: 300.6, angle: 0.4, length: 40, deckY: 3 };
const TYPES: BridgeType[] = ['arch', 'truss', 'timber', 'rail'];

describe('bridge damage states', () => {
  it('gives every crossing a stable id from map data', () => {
    expect(bridgeId(planBridge(crossing, 'arch'))).toBe('arch:812:301');
    expect(bridgeId(planBridge({ ...crossing, x: 812.49 }, 'arch'))).toBe('arch:812:301');
  });

  it('keeps the intact layout when the state is intact', () => {
    for (const t of TYPES) expect(planBridge(crossing, t, BRIDGE_STATE.intact)).toEqual(planBridge(crossing, t));
  });

  it('swaps in damaged spans and ends but keeps every pier and the deck continuous', () => {
    for (const t of TYPES) {
      const a = planBridge(crossing, t);
      const d = planBridge(crossing, t, BRIDGE_STATE.damaged);
      expect(d.piers).toEqual(a.piers);
      expect(d.parts.length).toBe(a.parts.length);
      expect(d.parts.some((p) => p.module.endsWith('_d'))).toBe(true);
      // Same positions and stretches, nothing dropped.
      d.parts.forEach((p, k) => {
        expect(p.x).toBeCloseTo(a.parts[k].x, 9);
        expect(p.sx).toBeCloseTo(a.parts[k].sx, 9);
        expect(p.drop ?? 0).toBe(0);
      });
    }
  });

  it('drops the middle span when destroyed, keeps piers and abutments, adds debris in the water', () => {
    for (const t of TYPES) {
      const a = planBridge(crossing, t);
      const x = planBridge(crossing, t, BRIDGE_STATE.destroyed);
      expect(x.piers).toEqual(a.piers);
      expect(x.parts.filter((p) => p.module.endsWith('.end')).length + x.parts.filter((p) => p.module.endsWith('.end_d')).length).toBe(2);
      const fallen = x.parts.filter((p) => (p.drop ?? 0) > 0 || p.module.endsWith('_x'));
      expect(fallen.length).toBeGreaterThan(0);
      // The broken part sits about the middle of the bridge.
      for (const p of fallen) expect(Math.abs(p.x)).toBeLessThan(x.length / 2);
      expect(x.parts.some((p) => p.module.startsWith('debris.'))).toBe(true);
    }
  });

  it('reads the debug flag and gives mixed states deterministically', () => {
    expect(bridgeStateFromSearch('?bridges=damaged')).toBe('damaged');
    expect(bridgeStateFromSearch('?bridges=mixed')).toBe('mixed');
    expect(bridgeStateFromSearch('?bridges=repair')).toBe('repair');
    expect(stubStateOf('arch:1:2', 'repair')).toBe(2);
    expect(bridgeStateFromSearch('')).toBe(null);
    expect(stubStateOf('arch:1:2', 'destroyed')).toBe(2);
    expect(stubStateOf('arch:1:2', null)).toBe(0);
    const m = ['a:1:1', 'a:2:2', 'a:3:3', 'a:4:4', 'a:5:5', 'a:6:6', 'a:7:7', 'a:8:8'].map((id) => stubStateOf(id, 'mixed'));
    expect(new Set(m).size).toBeGreaterThan(1);
    expect(m).toEqual(['a:1:1', 'a:2:2', 'a:3:3', 'a:4:4', 'a:5:5', 'a:6:6', 'a:7:7', 'a:8:8'].map((id) => stubStateOf(id, 'mixed')));
  });
});

describe('destroyed but still crossable (sim step 1)', () => {
  it('bridges the gap with an improvised timber deck at deck height, or leaves it open', () => {
    for (const t of ['arch', 'truss', 'rail'] as const) {
      const open = planBridge(crossing, t, BRIDGE_STATE.destroyed, false);
      const patched = planBridge(crossing, t, BRIDGE_STATE.destroyed, true);
      expect(open.parts.some((p) => p.module === 'timber.bay')).toBe(false);
      const patch = patched.parts.filter((p) => p.module === 'timber.bay');
      expect(patch.length).toBeGreaterThan(0);
      for (const p of patch) expect(Math.abs(p.drop ?? 0)).toBeLessThan(0.2);
    }
  });
});

describe('engineer road gap trestles', () => {
  it('puts timber bents under the gap with their cap at the plank deck underside', async () => {
    const { gapTrestle } = await import('../src/render/water/waterArt');
    const { DECK_DROP } = await import('../src/render/water/bridgeArt');
    const p = gapTrestle({ x: 0, z: 0 }, { x: 0, z: 24 }, 5);
    expect(p.parts.length).toBeGreaterThan(2);
    expect(p.parts.every((q) => q.module === 'timber.bent')).toBe(true);
    // Module origin at deckY - drop; the bent cap top is 0.62 m below the origin.
    expect(p.deckY - DECK_DROP.timber - 0.62).toBeCloseTo(5 + 1.2, 6);
    expect(p.angle).toBeCloseTo(Math.PI / 2, 6);
  });
});

describe('repair of a destroyed bridge', () => {
  it('grows a timber span across the gap with the repair progress', () => {
    const at = (r: number) => planBridge(crossing, 'arch', BRIDGE_STATE.destroyed, false, false, r).parts.filter((p) => p.module === 'timber.bay').length;
    expect(at(0)).toBe(0);
    expect(at(0.5)).toBeGreaterThanOrEqual(1);
    expect(at(1)).toBeGreaterThan(at(0.5) - 1);
    expect(at(1)).toBe(planBridge(crossing, 'arch', BRIDGE_STATE.destroyed, true).parts.filter((p) => p.module === 'timber.bay').length);
    // Bents stand in the gap ahead of the deck.
    expect(planBridge(crossing, 'arch', BRIDGE_STATE.destroyed, false, false, 0.2).parts.some((p) => p.module === 'timber.bent')).toBe(true);
  });
});

describe('rail bridges from railField crossings', () => {
  it('spans the bridged run plus both abutments and carries the bed width', async () => {
    const { railCrossingInput } = await import('../src/render/water/waterArt');
    const { TRACK_SPEC } = await import('../src/render/railField');
    const { MODULE_LEN, RAIL_BED_WIDTH } = await import('../src/render/water/bridgeLayout');
    const c = railCrossingInput({ line: 0, x0: 0, z0: 0, x1: 30, z1: 40, y: 7 });
    expect(c.length).toBeCloseTo(50 + 2 * MODULE_LEN.rail.end, 6);
    expect(c.x).toBe(15);
    // Deck plate top = DECK_DROP.rail + 0.05 under deckY = the sleepers' underside.
    expect(c.deckY - 0.1).toBeCloseTo(7 + TRACK_SPEC.sleeperBottomY, 9);
    expect(planBridge(c, 'rail').widthScale).toBeCloseTo((2 * TRACK_SPEC.bedHalfTop) / RAIL_BED_WIDTH, 9);
  });
});

describe('rail repair: railField gap range matches the fallen span and the timber', () => {
  it('gives the fallen span as fractions of the crossing from its first end, the timber growing from `from`', async () => {
    const { railGapRange, MODULE_LEN } = await import('../src/render/water/bridgeLayout');
    const plan = planBridge(crossing, 'rail');
    const run = plan.length - 2 * MODULE_LEN.rail.end;
    const g = railGapRange(plan);
    expect(g).not.toBeNull();
    if (!g) return;
    expect(g.from).toBeGreaterThan(0);
    expect(g.to).toBeGreaterThan(g.from);
    expect(g.to).toBeLessThanOrEqual(1);
    const toX = (f: number) => f * run - run / 2;
    // The fallen span sits exactly in the range.
    const fallen = planBridge(crossing, 'rail', BRIDGE_STATE.destroyed).parts.find((p) => p.module === 'rail.span_x');
    expect(fallen).toBeDefined();
    if (!fallen) return;
    const half = (MODULE_LEN.rail.span * fallen.sx) / 2;
    expect(toX(g.from)).toBeCloseTo(fallen.x - half, 6);
    expect(toX(g.to)).toBeCloseTo(fallen.x + half, 6);
    // Timber at repair r covers from `from` to from + r * (to - from) (whole bays).
    const timber = (r: number) => planBridge(crossing, 'rail', BRIDGE_STATE.destroyed, false, false, r).parts.filter((p) => p.module === 'timber.bay');
    const full = timber(1);
    const bay = full.length > 1 ? full[1].x - full[0].x : 2 * half;
    expect(full[0].x - bay / 2).toBeCloseTo(toX(g.from), 6);
    expect(full[full.length - 1].x + bay / 2).toBeCloseTo(toX(g.to), 6);
    const halfT = timber(0.5);
    const front = toX(g.from + 0.5 * (g.to - g.from));
    expect(Math.abs((halfT.length ? halfT[halfT.length - 1].x + bay / 2 : toX(g.from)) - front)).toBeLessThanOrEqual(bay + 1e-6);
  });
});
