import { BRIDGE_HP, bridgeSites, type BridgeSite } from './bridgeSites';
import type { World } from './world';

/**
 * Bridge ledger (5.0): per-site damage and state beside a World (worker: authoritative; main
 * thread: the mirror filled from snapshots). Pure data and lookups; what a state change does to
 * the terrain, units and trains is in bridgeCut.ts, repairs in bridgeRepair.ts.
 */

/**
 * The one switch: when true (default), a destroyed bridge stops units and trains (its crossing
 * turns back into river until engineers repair it). Per world it can be turned off with
 * setBridgesBlockMovement (labs, A/B runs): bridges then still take damage and show it.
 */
export const BRIDGES_BLOCK_MOVEMENT = true;

export const BRIDGE_STATE = { intact: 0, damaged: 1, destroyed: 2, repairing: 3 } as const;
export type BridgeState = (typeof BRIDGE_STATE)[keyof typeof BRIDGE_STATE];

export const BRIDGE_DAMAGE = {
  ...BRIDGE_HP,
  /** Share of the hit points at which a bridge shows as damaged. */
  damagedFrac: 0.2,
  /** Bursts this far beside the deck still count (m; buildings use 2.5). */
  deckPadM: 2.5,
  /** Burst radius of the collapse explosion: base + share of the span, capped (m). */
  collapseRadius: { base: 8, perM: 0.25, max: 20, blownMax: 9 },
  /** Wear and repair progress are sent as 0..255. */
  wearScale: 255,
} as const;

/** What the main thread (renderer) reads: one entry per site, index = BridgeSite.id. */
export interface BridgeView {
  /** BridgeState per site (0 intact, 1 damaged, 2 destroyed, 3 destroyed with a repair under way). */
  readonly state: Uint8Array;
  /** Damage taken, 0..255 of the site's hit points (255 = destroyed or repairing). */
  readonly wear: Uint8Array;
  /** Repair progress 0..255 while state is 3 (else 0). */
  readonly repair: Uint8Array;
  /**
   * 6.0 demolition (demolition.ts): charges on the span, 0 = none, 1..254 = being laid, 255 = ready; whose they are
   * (-1 = nobody's); the wreck left in the river, 0..255 (cleared before the rebuild); 1 = the span fell to charges.
   */
  readonly charge: Uint8Array;
  readonly chargeOwner: Int8Array;
  readonly wreck: Uint8Array;
  readonly blown: Uint8Array;
  /** Bumped on every change (poll and redraw when it differs). */
  version: number;
  /** Bumped whenever a crossing's terrain is cut or restored on this world (terrain / nav changed). */
  cutVersion: number;
}

export interface Ledger extends BridgeView {
  readonly sites: readonly BridgeSite[];
  /** Exact damage per site (worker; on the mirror only after a save is loaded). */
  readonly damage: Float64Array;
  /** Sim time of the last destruction per site (-Infinity = never). */
  readonly destroyedAt: Float64Array;
  /** 1 while this world's terrain has the crossing cut (bridgeCut.ts). */
  readonly cut: Uint8Array;
  /** 6.0: engineer seconds of wreck clearing left per site (demolition.ts; `wreck` is its 0..255 view). */
  readonly wreckS: Float64Array;
  /** Bounding radius per site, for the quick reject. */
  readonly reach: Float64Array;
  /** Rail sites per rail line id. */
  readonly railByLine: Map<number, number[]>;
  /** Units thrown off a falling span / killed by it (metrics). */
  pushed: number;
  killed: number;
  destroyedCount: number;
  repairedCount: number;
}

const ledgers = new WeakMap<World, Ledger>();
const blockOff = new WeakSet<World>();

export function ledger(world: World): Ledger {
  let l = ledgers.get(world);
  if (!l) {
    const sites = bridgeSites(world.terrain);
    const n = sites.length;
    const reach = new Float64Array(n);
    const railByLine = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const s = sites[i];
      reach[i] = Math.hypot(s.length / 2, s.halfWidth + BRIDGE_DAMAGE.deckPadM);
      if (s.kind === 'rail') {
        const arr = railByLine.get(s.line) ?? [];
        arr.push(i);
        railByLine.set(s.line, arr);
      }
    }
    l = {
      sites, state: new Uint8Array(n), wear: new Uint8Array(n), repair: new Uint8Array(n), damage: new Float64Array(n),
      charge: new Uint8Array(n), chargeOwner: new Int8Array(n).fill(-1), wreck: new Uint8Array(n), blown: new Uint8Array(n),
      destroyedAt: new Float64Array(n).fill(-Infinity), cut: new Uint8Array(n), wreckS: new Float64Array(n), reach, railByLine,
      version: 0, cutVersion: 0, pushed: 0, killed: 0, destroyedCount: 0, repairedCount: 0,
    };
    ledgers.set(world, l);
  }
  return l;
}

export function bridgeView(world: World): BridgeView {
  return ledger(world);
}

/** The switch for this world (BRIDGES_BLOCK_MOVEMENT unless overridden). */
export function bridgesBlockMovement(world: World): boolean {
  return BRIDGES_BLOCK_MOVEMENT && !blockOff.has(world);
}

/** Labs / A-B runs: turn blocking off (or back on) for one world. Call before the match runs. */
export function setBridgesBlockMovement(world: World, on: boolean): void {
  if (on) blockOff.delete(world);
  else blockOff.add(world);
}

export const isDown = (state: number): boolean => state === BRIDGE_STATE.destroyed || state === BRIDGE_STATE.repairing;

export function bridgeCounts(world: World): { damaged: number; destroyed: number } {
  const st = ledger(world).state;
  let damaged = 0;
  let destroyed = 0;
  for (let i = 0; i < st.length; i++) {
    if (st[i] === BRIDGE_STATE.damaged) damaged++;
    else if (isDown(st[i])) destroyed++;
  }
  return { damaged, destroyed };
}

/** Whether units and trains may cross site `id`. */
export function bridgePassable(world: World, id: number): boolean {
  if (!bridgesBlockMovement(world)) return true;
  return !isDown(ledger(world).state[id]);
}

/** A rail line with a destroyed bridge on it (trains may not use it). */
export function railLineBroken(world: World, lineId: number): boolean {
  if (!bridgesBlockMovement(world)) return false;
  const l = ledgers.get(world);
  const ids = l?.railByLine.get(lineId);
  if (!l || !ids) return false;
  for (const i of ids) if (isDown(l.state[i])) return true;
  return false;
}

/** Fixed road bridge `k` of `Terrain.bridges` (= road site id k) has its crossing cut. */
export function roadBridgeCut(world: World, k: number): boolean {
  const l = ledgers.get(world);
  return !!l && k < l.cut.length && l.cut[k] === 1 && l.sites[k].kind === 'road';
}

/** Cut-state version of a world (0 when no crossing was ever cut): cache key for crossing lists. */
export function bridgeCutVersion(world: World): number {
  return ledgers.get(world)?.cutVersion ?? 0;
}

function stateFor(damage: number, maxHp: number): BridgeState {
  if (damage >= maxHp) return BRIDGE_STATE.destroyed;
  return damage >= maxHp * BRIDGE_DAMAGE.damagedFrac ? BRIDGE_STATE.damaged : BRIDGE_STATE.intact;
}

/** 255 only when destroyed; any damage at all shows as at least 1. */
function wearFor(damage: number, maxHp: number): number {
  if (damage >= maxHp) return BRIDGE_DAMAGE.wearScale;
  return Math.min(BRIDGE_DAMAGE.wearScale - 1, Math.ceil((damage / maxHp) * BRIDGE_DAMAGE.wearScale));
}

/** Set a site's damage; state and wear follow (repair progress cleared). */
export function setDamage(l: Ledger, i: number, damage: number): void {
  const s = l.sites[i];
  l.damage[i] = damage;
  l.state[i] = stateFor(damage, s.maxHp);
  l.wear[i] = wearFor(damage, s.maxHp);
  l.repair[i] = 0;
}
