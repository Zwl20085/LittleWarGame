import type { BridgeSite } from '../../sim/bridgeSites';
import { nearestBridgeSite } from '../../sim/bridgeSites';
import { STUB_REPAIR, bridgeId, stubStateOf, type BridgePlan, type BridgeState, type StubStates } from './bridgeLayout';

/**
 * From the sim's per-crossing bridge record (src/sim/bridgeDamage.ts BridgeView) to what each
 * planned bridge draws (water stage 2). Road plans are built from Terrain.bridges in the same
 * order as the sim's road sites, so road plan k is site k; rail plans match the nearest rail site
 * within 15 m (the renderer finds the crossings on its smoothed heights); unmatched plans draw
 * intact.
 */

/** Light damage (a few chips, one span scarred) from this share of the damaged threshold. */
export const LIGHT_WEAR_K = 0.35;

/** Repair progress steps the art follows. */
export const REPAIR_STEPS = 16;

export interface BridgeLook {
  readonly state: BridgeState;
  /** Worn but still intact: one span shows the damaged module. */
  readonly light: boolean;
  /** Destroyed: engineers' repair progress 0..1 (a timber span grows across the gap). */
  readonly repair: number;
  /** Destroyed but still crossable (the sim does not block movement): the gap is patched. */
  readonly crossable: boolean;
}

export const INTACT_LOOK: BridgeLook = { state: 0, light: false, repair: 0, crossable: true };

export function sameLook(a: BridgeLook, b: BridgeLook): boolean {
  return a.state === b.state && a.light === b.light && a.repair === b.repair && a.crossable === b.crossable;
}

export function siteIdsFor(plans: readonly BridgePlan[], sites: readonly BridgeSite[]): number[] {
  let road = 0;
  return plans.map((p) => {
    if (p.type === 'rail') return nearestBridgeSite(sites, 'rail', p.x, p.z);
    const k = road++;
    return k < sites.length && sites[k].kind === 'road' ? k : -1;
  });
}

/**
 * `state`: the sim's BRIDGE_STATE (0 intact, 1 damaged, 2 destroyed, 3 destroyed and under
 * repair); `wear` and `repair`: 0..255; `damagedFrac`: the sim's damaged threshold
 * (BRIDGE_DAMAGE); `blocks`: destroyed bridges stop movement (bridgesBlockMovement).
 */
export function lookFor(state: number, wear: number, damagedFrac: number, repair = 0, blocks = true): BridgeLook {
  const down = state === 2 || state === 3;
  const s = (down ? 2 : state === 1 ? 1 : 0) as BridgeState;
  return {
    state: s,
    light: s === 0 && wear >= Math.ceil(255 * damagedFrac * LIGHT_WEAR_K),
    // Quantised (1/16): the sim sends progress every second; the span grows by bays and bents.
    repair: state === 3 ? Math.floor(Math.min(1, repair / 255) * REPAIR_STEPS) / REPAIR_STEPS : 0,
    crossable: !blocks,
  };
}

/**
 * Looks for the `?bridges=` media override (no sim record): destroyed bridges as the open gap
 * (the sim blocks them), `repair` at STUB_REPAIR. Also used for rail plans added from railField.
 */
export function stubLooksFor(plans: readonly BridgePlan[], flag: StubStates): BridgeLook[] {
  return plans.map((p) => ({ ...INTACT_LOOK, state: stubStateOf(bridgeId(p), flag), crossable: false, repair: flag === 'repair' ? STUB_REPAIR : 0 }));
}
