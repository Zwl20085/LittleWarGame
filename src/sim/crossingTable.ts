/**
 * 6.0 the one table of what a crossing (a bridge's or a ford's deck) passes and holds (docs/COMBAT_MOVEMENT.md axiom 4:
 * one crossing model, no second copy with its own constants). Read by the one arbiter (crossingArbiter.ts ARBITER:
 * the storm's cap and clock, `capacityOf`), stormGate.ts STORM_GATE, the bridge choice (corridor.ts BRIDGE_CHOICE), the
 * supply traffic (crossingTraffic.ts TRAFFIC) and the planners' link throughput (supplyLines.ts, supplyNet.ts,
 * sectorAxis.ts). No imports: every crossing module may read it.
 *
 * `squad.releaseS` (5) and `squad.flowS` (6) are two measurements of the same thing, a deck's foot flow: the storm's door was
 * tuned at 5 s per release, the bridge choice's time estimate at ~6 s per squad per deck. Both are kept as they were
 * (unifying them changes shipped behaviour: the storm gate's timing tests, the choice between decks); one of them
 * should go after a lab comparison.
 */
export const CROSSING = {
  squad: {
    /** A storm's door lets one squad on per this many seconds at scale 1 (ARBITER.cap.stormReleaseS); the planners' squad flow of a deck. */
    releaseS: 5,
    /** The bridge choice counts this many seconds per unit loading a deck (BRIDGE_CHOICE.deckFlowS). */
    flowS: 6,
    /**
     * Squads of a storm on a capital on their way over one deck at once (STORM_GATE.approachCap, ARBITER.cap.storm). The
     * row `approachCap: 9` of the 5.1 gate of every front went with that gate in stage E (off since 5.1: 42 % slower on a
     * 74 m deck); every other unit's count is what the deck holds (crossingArbiter.pipelineCap).
     */
    stormApproachCap: 18,
  },
  truck: {
    /** Trucks holding a pass (issued, not yet past the deck's far end) at one crossing bank at once (at 6 the cap, not passS, set the flow: 7 s a truck). */
    passCap: 8,
    /** At most one pass per this many seconds at scale 1 (measured: 60 trucks over one bridge with no control, 292 s = 4.9 s a truck; at 7 the same took 420 s). */
    passS: 5,
    /** Trucks bound for one crossing bank at once (waiting, passing, driving up): passCap + what passes in this many seconds. */
    dispatchWindowS: 90,
    /** Trucks working beyond one crossing (over it, out or unloading, not yet on the way back) at once. */
    servedCap: 36,
  },
  /**
   * 6.0 stage C: an engineer pontoon against a permanent bridge (shares of the rows above, and of a unit's speed on
   * its deck). Read by pontoon.ts (speed), crossingTraffic.ts callers through `deckShare` and the bridge choice.
   */
  pontoon: {
    /** Speed on the deck: foot, vehicles. */
    footSpeedMul: 0.8,
    vehicleSpeedMul: 0.55,
    /** Share of a bridge's flow and of its caps (squads and trucks). */
    flowShare: 0.5,
  },
} as const;

/** Trucks one crossing bank passes per minute at scale 1 (the supply planner's link throughput). */
export const truckFlowPerMin = (): number => 60 / CROSSING.truck.passS;

/** Share of the table's flow and caps a deck of this kind has (a pontoon: CROSSING.pontoon.flowShare). */
export const deckShare = (kind: string | undefined): number => (kind === 'pontoon' ? CROSSING.pontoon.flowShare : 1);
