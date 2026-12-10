import { onBridgeDestroyed, syncCuts } from './bridgeCut';
import { BRIDGE_DAMAGE, BRIDGE_STATE, isDown, ledger, setDamage } from './bridgeLedger';
import type { BridgeSite } from './bridgeSites';
import type { V2 } from './vec';
import type { World } from './world';

export { bridgeMaxHp } from './bridgeSites';
export {
  BRIDGE_DAMAGE, BRIDGE_STATE, BRIDGES_BLOCK_MOVEMENT, bridgeCounts, bridgePassable, bridgeView, bridgesBlockMovement,
  railLineBroken, setBridgesBlockMovement, type BridgeState, type BridgeView,
} from './bridgeLedger';

/**
 * Bridge damage (5.0): HE bursting on a bridge deck wears it down like a building
 * (buildings.ts noteBuildingHit): intact -> damaged at `damagedFrac` of its hit points ->
 * destroyed at its hit points, announced with an explosion. A destroyed bridge blocks its
 * crossing until engineers repair it (bridgeCut.ts, bridgeRepair.ts). No random numbers.
 */

/** Save format of the ledger; 1 = first version (absent / 0 = before bridges had state). */
export const BRIDGE_SAVE_VERSION = 1;

function collapse(world: World, s: BridgeSite): void {
  const r = BRIDGE_DAMAGE.collapseRadius;
  world.emit({ t: 'explosion', pos: { x: s.x, y: s.deckY, z: s.z }, radius: Math.min(r.max, r.base + s.length * r.perM), kind: 'he' });
}

/**
 * HE burst at `at` with structural `damage` (the value buildings take) fired by `attacker`:
 * wears the deck it lands on; at its hit points the span falls.
 */
export function noteBridgeHit(world: World, at: V2, damage: number, attacker = -1): void {
  if (!(damage > 0)) return;
  const l = ledger(world);
  const sites = l.sites;
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i];
    const dx = at.x - s.x;
    const dz = at.z - s.z;
    const r = l.reach[i];
    if (dx * dx + dz * dz > r * r) continue;
    const c = Math.cos(s.angle);
    const sn = Math.sin(s.angle);
    if (Math.abs(dx * c + dz * sn) > s.length / 2) continue;
    if (Math.abs(-dx * sn + dz * c) > s.halfWidth + BRIDGE_DAMAGE.deckPadM) continue;
    if (isDown(l.state[i])) return;
    setDamage(l, i, l.damage[i] + damage);
    l.version++;
    if (l.state[i] === BRIDGE_STATE.destroyed) {
      collapse(world, s);
      onBridgeDestroyed(world, i, attacker);
    }
    return; // one deck per burst (sites never overlap)
  }
}

// --- snapshot (worker -> main thread) ------------------------------------------------------

/** Sent only when the ledger changed since the consumer's last snapshot (a few dozen bytes). */
export interface BridgeSnap {
  readonly version: number;
  readonly state: Uint8Array;
  readonly wear: Uint8Array;
  readonly repair: Uint8Array;
}

export function packBridges(world: World, cur: { bridgeVersion?: number }): BridgeSnap | null {
  const l = ledger(world);
  if (cur.bridgeVersion === l.version) return null;
  cur.bridgeVersion = l.version;
  return { version: l.version, state: l.state.slice(), wear: l.wear.slice(), repair: l.repair.slice() };
}

/** Main thread: take the worker's bridge state and replay the crossings' terrain to match it. */
export function applyBridges(world: World, snap: BridgeSnap): void {
  const l = ledger(world);
  const n = Math.min(l.state.length, snap.state.length);
  for (let i = 0; i < n; i++) {
    l.state[i] = snap.state[i];
    l.wear[i] = snap.wear[i];
    l.repair[i] = snap.repair?.[i] ?? 0;
  }
  l.version = snap.version;
  syncCuts(world);
}

// --- save / load -------------------------------------------------------------------------

export interface BridgeSave {
  readonly v: typeof BRIDGE_SAVE_VERSION;
  /** Exact damage per site, index = BridgeSite.id. */
  readonly damage: number[];
}

export function saveBridges(world: World): BridgeSave {
  return { v: BRIDGE_SAVE_VERSION, damage: Array.from(ledger(world).damage) };
}

/**
 * Restore the ledger from a save. A save from before bridges had state (no record, or v 0)
 * loads with every bridge intact; a malformed or newer record throws. Crossings are cut or
 * restored to match; repairs in progress are not part of the record (they start again).
 */
export function loadBridges(world: World, save: unknown): void {
  const l = ledger(world);
  const rec = (save ?? {}) as { v?: unknown; damage?: unknown };
  const v = rec.v ?? 0;
  let d: readonly number[];
  if (v === 0) d = new Array<number>(l.sites.length).fill(0);
  else {
    if (v !== BRIDGE_SAVE_VERSION) throw new Error(`bridge save: unsupported version ${String(v)}`);
    const raw = rec.damage;
    if (!Array.isArray(raw) || raw.length !== l.sites.length || !raw.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0)) {
      throw new Error(`bridge save: expected ${l.sites.length} non-negative damage values`);
    }
    d = raw as number[];
  }
  for (let i = 0; i < l.sites.length; i++) {
    setDamage(l, i, d[i]);
    if (isDown(l.state[i])) l.destroyedAt[i] = world.time;
  }
  l.version++;
  syncCuts(world);
}
