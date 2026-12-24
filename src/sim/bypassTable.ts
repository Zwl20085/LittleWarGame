import type { Front } from './types';

/**
 * 6.0 BYPASS (docs/V6_DESIGN.md 3.5, "a party goes round what it need not fight").
 *
 * 1. A party's contact line is the contact ON ITS WAY: the contact cells within `corridorM` of the straight line from
 *    its body to the point it is bound for, at least `aheadM` ahead of the body (frontai.partyAnchor). A body of the
 *    enemy off to a side is not the party's fight: it marches past (its units still shoot what shoots at them), and
 *    the shoulders of its operation or a screen face that body. Before this the party fought whatever contact was
 *    nearest its objective, so both arms of a pincer turned on the body they were to cut off and the pocket never
 *    closed (lab pocket-held).
 * 2. A party whose planner has held at the contact line for `afterS` with a body of the enemy IN its way looks for a
 *    way round (sectorAxis.bypasses): a waypoint abeam of the body, `aroundM` clear of its edge, on the side with the
 *    shorter way, where the known enemy is worth at most `wayRatio` x the party and the plan-time contract
 *    (sectorAxis.routeContract) finds a way for the force. It leaves a SCREEN on the body (`screenShare` of the party,
 *    screenMin..screenMax, a standing party as a shoulder is) and marches to the waypoint without taking up the
 *    contact it leaves (`marching`), then on to its objective. Not when the body sits on the objective itself
 *    (within `clearM` of its edge: that is the fight the party was sent for), not for the player's arrow (it goes
 *    where it was drawn), at most `max` times per party.
 */
export const BYPASS = {
  on: true,
  corridorM: 150,
  aheadM: 30,
  afterS: 20,
  everyS: 15,
  max: 2,
  /** The body in the way: the known enemy within `bodyR` of the party's contact line; its edge is at most `bodyMaxR` from its centre. */
  bodyR: 320,
  bodyMaxR: 200,
  /** ... and it is a body when it is worth at least this x the party (less is brushed aside or fought). */
  bodyRatio: 0.5,
  aroundM: 170,
  wayRatio: 0.4,
  /** The way by the waypoint is at most this x the straight way from the body to the objective. */
  maxDetour: 1.5,
  /**
   * On its way to the waypoint the party's units march: they return fire and do not stop to fight (drawnAxis.planParties).
   * OFF: measured on pocket-held (3 seeds, West / East lost): off 10 / 21, on 14 / 19, on with aroundM 300 11 / 14 and
   * no ground gained at all. The way round a body lies within its fire (`aroundM` 170 from its edge): marching through
   * it costs more than the fire fight it saves, and going round out of range is refused as too far (maxDetour).
   */
  marchThrough: false,
  clearM: 60,
  screenShare: 0.25,
  screenMin: 3,
  screenMax: 8,
  /** The party keeps at least this many units after the screen is left. */
  minLeft: 5,
} as const;

/** Parties on the leg to a bypass waypoint: they take up no contact on the way (not data: a look that forgets it only delays the march). */
export const marching = new WeakSet<Front>();
