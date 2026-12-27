import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step, type Match } from '../src/sim/sim';
import { makeSnapshot, newCursor, applySnapshot } from '../src/sim/snapshot';
import { resolveBlast } from '../src/sim/damage';
import { bridgeSites, computeBridgeSites, RAIL_SITE, type BridgeSite } from '../src/sim/bridgeSites';
import {
  BRIDGE_DAMAGE, BRIDGE_STATE, BRIDGES_BLOCK_MOVEMENT, BRIDGE_SAVE_VERSION, bridgeCounts, bridgeMaxHp, bridgePassable,
  bridgeView, loadBridges, noteBridgeHit, saveBridges, setBridgesBlockMovement,
} from '../src/sim/bridgeDamage';
import { railCrossings } from '../src/render/water/bridgeLayout';
import { freshMaps } from './mapCache/store';

/**
 * Two generated maps (seed 7) built once and shared by every case (a build is ~3-5 s): the
 * determinism case runs both first; afterwards A is the worker world and B the main-thread
 * mirror / second build. Cases reset the bridge ledgers with loadBridges(w, undefined).
 */
const cfg = { mapId: 'generated' as const, factions: 4, infoMode: 'open' as const, seed: 7, difficulty: 'normal' as const, playerSlot: 0, spectate: true };
let A: Match;
let B: Match;
beforeAll(() => {
  A = createMatch(loadGameData(), cfg);
  B = freshMaps(() => createMatch(loadGameData(), cfg)); // (an independent build of the same map)
}, 60000);

/** A point on the deck of `s`: `along` and `across` in metres from the centre. */
const onDeck = (s: BridgeSite, along = 0, across = 0) => ({
  x: s.x + Math.cos(s.angle) * along - Math.sin(s.angle) * across,
  y: s.deckY,
  z: s.z + Math.sin(s.angle) * along + Math.cos(s.angle) * across,
});

const reset = (...ms: Match[]): void => { for (const m of ms) { loadBridges(m.world, undefined); m.world.fx.length = 0; } };

/** Runs `m` with a howitzer burst on a bridge every second; FNV-1a over units, economy, RNG and the ledger. */
function runHash(m: Match, seconds: number): string {
  const w = m.world;
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);
  let h = 2166136261 >>> 0;
  const mix = (v: number): void => {
    f64[0] = v;
    h = Math.imul(h ^ u32[0], 16777619) >>> 0;
    h = Math.imul(h ^ u32[1], 16777619) >>> 0;
  };
  const sites = bridgeSites(w.terrain);
  for (let i = 1; i <= seconds * w.tickHz; i++) {
    step(m);
    if (i % w.tickHz === 0) resolveBlast(w, onDeck(sites[(i / w.tickHz) % 2]), 16, 900, 0, -1, 'howitzer_shell', 'shell', null);
    w.fx.length = 0;
    if (i % (2 * w.tickHz) !== 0) continue;
    for (const u of w.units.values()) { mix(u.id); mix(u.pos.x); mix(u.pos.z); mix(u.hp); mix(u.morale); }
    for (const f of w.factions) { mix(f.p); mix(f.m); mix(f.resolve); }
    mix(w.rngAi.seed); mix(w.rngCombat.seed);
    for (const d of saveBridges(w).damage) mix(d);
  }
  return h.toString(16);
}

describe('bridge determinism', () => {
  it('same seed and inputs give identical hashes with bridges being shelled to destruction', () => {
    const a = runHash(A, 8);
    const b = runHash(B, 8);
    expect(bridgeCounts(A.world).destroyed).toBeGreaterThan(0);
    expect(b).toBe(a);
    reset(A, B);
  }, 60000);
});

describe('bridge sites (ids)', () => {
  it('road ids are the fixed terrain bridges in order, rail ids follow, ids are dense', () => {
    const sites = bridgeSites(A.world.terrain);
    const fixed = A.world.terrain.bridges.filter((b) => b.kind !== 'pontoon');
    const roads = sites.filter((s) => s.kind === 'road');
    expect(roads.length).toBe(fixed.length);
    roads.forEach((s, i) => { expect(s.id).toBe(i); expect(s.x).toBe(fixed[i].x); expect(s.z).toBe(fixed[i].z); });
    sites.forEach((s, i) => expect(s.id).toBe(i));
    expect(sites.filter((s) => s.kind === 'rail').length).toBeGreaterThan(0);
    expect(sites.findIndex((s) => s.kind === 'rail')).toBe(roads.length);
  });

  it('are identical across independent builds of the same map and unaffected by a pontoon', () => {
    expect(bridgeSites(B.world.terrain)).toEqual(bridgeSites(A.world.terrain));
    const t = B.world.terrain;
    const r = t.def.rivers[0].points;
    t.addBridge(r[1], { x: r[1].x + 30, z: r[1].z + 5 }, 6);
    expect(t.bridges[t.bridges.length - 1].kind).toBe('pontoon');
    expect(computeBridgeSites(t)).toEqual(bridgeSites(A.world.terrain));
  });

  it('rail sites match the renderer rail bridges one to one, centres within RAIL_SITE.matchM', () => {
    const t = A.world.terrain;
    const h = t.visualHeights;
    const cellAt = (x: number, z: number): number => Math.min(t.nz - 1, Math.max(0, Math.round(z / t.cell))) * t.nx + Math.min(t.nx - 1, Math.max(0, Math.round(x / t.cell)));
    const probe = {
      depthAt: (x: number, z: number) => { const k = cellAt(x, z); const s = t.waterSurface[k]; return Number.isNaN(s) ? -1 : s - h[k]; },
      surfaceAt: (x: number, z: number) => t.waterSurface[cellAt(x, z)],
    };
    const rails = bridgeSites(t).filter((s) => s.kind === 'rail');
    let plans = 0;
    for (const l of t.def.rails ?? []) for (const c of railCrossings(l.pts, probe)) {
      plans++;
      const d = Math.min(...rails.map((s) => Math.hypot(s.x - c.x, s.z - c.z)));
      expect(d).toBeLessThan(RAIL_SITE.matchM);
    }
    expect(plans).toBe(rails.length);
  });
});

describe('bridge hit points', () => {
  it('scale with kind and length', () => {
    expect(bridgeMaxHp('rail', 40)).toBeGreaterThan(bridgeMaxHp('road', 40));
    expect(bridgeMaxHp('road', 50)).toBeGreaterThan(bridgeMaxHp('road', 30));
    expect(bridgeMaxHp('road', 40)).toBe(BRIDGE_DAMAGE.hpBase.road + BRIDGE_DAMAGE.hpPerM.road * 40);
  });
});

describe('bridge damage', () => {
  it('accumulates, turns damaged at the threshold, destroyed at max hp with one explosion', () => {
    reset(A);
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    const view = bridgeView(w);
    expect(view.state[0]).toBe(BRIDGE_STATE.intact);
    const toDamaged = s.maxHp * BRIDGE_DAMAGE.damagedFrac;
    noteBridgeHit(w, onDeck(s, 3, 1), toDamaged - 1);
    expect(view.state[0]).toBe(BRIDGE_STATE.intact);
    expect(view.wear[0]).toBeGreaterThan(0);
    noteBridgeHit(w, onDeck(s), 1);
    expect(view.state[0]).toBe(BRIDGE_STATE.damaged);
    noteBridgeHit(w, onDeck(s, -s.length / 2 + 1), s.maxHp - toDamaged - 1);
    expect(view.state[0]).toBe(BRIDGE_STATE.damaged);
    expect(view.wear[0]).toBeLessThan(255);
    expect(w.fx.filter((e) => e.t === 'explosion').length).toBe(0);
    noteBridgeHit(w, onDeck(s), 1);
    expect(view.state[0]).toBe(BRIDGE_STATE.destroyed);
    expect(view.wear[0]).toBe(255);
    const ex = w.fx.filter((e) => e.t === 'explosion');
    expect(ex.length).toBe(1);
    expect(ex[0]).toMatchObject({ t: 'explosion', kind: 'he', pos: { x: s.x, z: s.z } });
    const v = view.version;
    noteBridgeHit(w, onDeck(s), 500);
    expect(view.version).toBe(v);
    expect(w.fx.filter((e) => e.t === 'explosion').length).toBe(1);
    expect(bridgeCounts(w)).toEqual({ damaged: 0, destroyed: 1 });
  });

  it('ignores bursts off the deck, beyond its ends and non-positive damage', () => {
    reset(A);
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    const view = bridgeView(w);
    const v = view.version;
    noteBridgeHit(w, onDeck(s, 0, s.halfWidth + BRIDGE_DAMAGE.deckPadM + 0.5), 1e6);
    noteBridgeHit(w, onDeck(s, s.length / 2 + 0.5, 0), 1e6);
    noteBridgeHit(w, onDeck(s), 0);
    expect(view.version).toBe(v);
    expect(view.state[0]).toBe(BRIDGE_STATE.intact);
    expect(view.wear[0]).toBe(0);
  });

  it('HE blasts reach bridges through resolveBlast; AP is capped like buildings', () => {
    reset(A);
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    resolveBlast(w, onDeck(s), 16, 180, 0, -1, 'howitzer_shell', 'shell', null);
    expect(saveBridges(w).damage[0]).toBe(180);
    resolveBlast(w, onDeck(s), 7, 1000, 0, -1, 'heavy_cannon', 'ap', null);
    expect(saveBridges(w).damage[0]).toBe(180 + 75);
  });

  it('a destroyed bridge blocks (one switch, on by default; off per world for A/B runs)', () => {
    reset(A);
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    noteBridgeHit(w, onDeck(s), s.maxHp);
    expect(bridgeView(w).state[0]).toBe(BRIDGE_STATE.destroyed);
    expect(BRIDGES_BLOCK_MOVEMENT).toBe(true);
    expect(bridgePassable(w, 0)).toBe(false);
    setBridgesBlockMovement(w, false);
    expect(bridgePassable(w, 0)).toBe(true);
    setBridgesBlockMovement(w, true);
    reset(A);
    expect(bridgePassable(w, 0)).toBe(true);
  });
});

describe('bridge snapshot', () => {
  it('round-trips state and wear, sends only when changed', () => {
    reset(A, B);
    const cur = newCursor();
    const sites = bridgeSites(A.world.terrain);
    const first = makeSnapshot(A, cur, 0);
    expect(first.bridges).not.toBeNull();
    expect(first.bridges!.state.length).toBe(sites.length);
    applySnapshot(B, first, 0);
    expect(makeSnapshot(A, cur, 0).bridges).toBeNull();
    noteBridgeHit(A.world, onDeck(sites[0]), sites[0].maxHp);
    noteBridgeHit(A.world, onDeck(sites[sites.length - 1]), sites[sites.length - 1].maxHp * 0.5);
    // Several hits between snapshots (a fast-forward): the next snapshot carries the latest state.
    for (let k = 0; k < 5; k++) noteBridgeHit(A.world, onDeck(sites[1]), 10);
    const snap = makeSnapshot(A, cur, 0);
    expect(snap.bridges).not.toBeNull();
    applySnapshot(B, snap, 0);
    const a = bridgeView(A.world);
    const b = bridgeView(B.world);
    expect(Array.from(b.state)).toEqual(Array.from(a.state));
    expect(Array.from(b.wear)).toEqual(Array.from(a.wear));
    expect(b.version).toBe(a.version);
    expect(b.state[0]).toBe(BRIDGE_STATE.destroyed);
    expect(b.state[sites.length - 1]).toBe(BRIDGE_STATE.damaged);
    expect(makeSnapshot(A, cur, 0).bridges).toBeNull();
  });
});

describe('bridge save / load', () => {
  it('round-trips through JSON', () => {
    reset(A, B);
    const sites = bridgeSites(A.world.terrain);
    noteBridgeHit(A.world, onDeck(sites[0]), sites[0].maxHp);
    noteBridgeHit(A.world, onDeck(sites[2]), 123.25);
    const save = JSON.parse(JSON.stringify(saveBridges(A.world)));
    expect(save.v).toBe(BRIDGE_SAVE_VERSION);
    loadBridges(B.world, save);
    expect(saveBridges(B.world)).toEqual(saveBridges(A.world));
    expect(Array.from(bridgeView(B.world).state)).toEqual(Array.from(bridgeView(A.world).state));
    expect(Array.from(bridgeView(B.world).wear)).toEqual(Array.from(bridgeView(A.world).wear));
  });

  it('old saves (no bridge record, or version 0) load with every bridge intact', () => {
    const s = bridgeSites(A.world.terrain)[0];
    for (const old of [undefined, null, {}, { v: 0 }]) {
      noteBridgeHit(A.world, onDeck(s), s.maxHp);
      loadBridges(A.world, old);
      expect(bridgeCounts(A.world)).toEqual({ damaged: 0, destroyed: 0 });
      expect(saveBridges(A.world).damage.every((d) => d === 0)).toBe(true);
    }
  });

  it('rejects a malformed current-version record', () => {
    expect(() => loadBridges(A.world, { v: BRIDGE_SAVE_VERSION, damage: [1, 2] })).toThrow();
    expect(() => loadBridges(A.world, { v: BRIDGE_SAVE_VERSION, damage: 'x' })).toThrow();
    expect(() => loadBridges(A.world, { v: 99, damage: [] })).toThrow();
  });
});
