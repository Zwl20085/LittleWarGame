import { hostileMask } from './spatial';
import type { Faction, Front, FrontOrder, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * A front is holding by its STATE, whatever its order (coordinator 5.1: the theatre gives nearly
 * every AI front an `attack` order, also while it sits in `hold` posture for minutes): posture
 * hold / fortify or mode hold, and not pushing, breaking through or withdrawing.
 */
export function frontHolding(s: Front): boolean {
  if (s.mode === 'push' || s.mode === 'breakthrough' || s.posture === 'withdraw') return false;
  return s.posture === 'hold' || s.posture === 'fortify' || s.mode === 'hold';
}

/**
 * 5.1 grace (seed 7: some hold episodes end in a posture flip — hold -> cautious / assault out of
 * contact — while the front point does not move at all): a front that stopped holding without a hard
 * exit (push, breakthrough, withdraw) still counts as holding for `graceS`, as long as its front
 * point stays within `driftM` of where it last held. Hard exits end holding at once (an attack goes).
 */
export const HOLD_GRACE = { graceS: 45, driftM: 60 } as const;
const lastHolding = new WeakMap<Front, { readonly t: number; readonly at: V2 }>();

/** frontHolding with HOLD_GRACE (fortplans.digLineOf: the dig line and its bays outlast a posture flip). */
export function frontHoldingSticky(world: World, s: Front): boolean {
  if (frontHolding(s)) {
    lastHolding.set(s, { t: world.time, at: { ...s.front } });
    return true;
  }
  const h = lastHolding.get(s);
  if (!h || s.mode === 'push' || s.mode === 'breakthrough' || s.posture === 'withdraw') {
    lastHolding.delete(s);
    return false;
  }
  return world.time - h.t < HOLD_GRACE.graceS && dist(h.at, s.front) <= HOLD_GRACE.driftM;
}

/**
 * 5.1 hold-line stability (soak 2026-12: only 3 of 23 hold lines got half their infantry to its slots
 * before the line was re-planned; median line life 59-204 s). A front's hold line (defend / fortify
 * with a line) is not moved by another hold order:
 * - for `minLifeS` after it was placed, unless it is breached or outflanked (a known hostile combat
 *   unit `breachDepthM`..`breachReachM` on the home side, within the line's half length + `flankM`
 *   of its centre along it) or its objective changed owner;
 * - ever, for a shift of the line centre under `minShiftM` (a defend -> fortify upgrade then keeps the
 *   old line).
 * Orders of another kind (attack, fall back, auto) always pass: they are posture decisions, not line moves.
 */
export const HOLD_LINE = {
  enabled: true,
  minLifeS: 240,
  minShiftM: 80,
  breachDepthM: 25,
  breachReachM: 250,
  flankM: 120,
} as const;

interface Held { readonly since: number; readonly centre: V2; readonly objective: string | null; readonly owner: number }

/**
 * Orders the AI planners gave (theatre.order, frontresponse.give without a binding player directive).
 * Only these can be held back: a player's order or a zone garrison's standing order always applies.
 */
const aiOrders = new WeakSet<FrontOrder>();
export function aiOrder(o: FrontOrder): FrontOrder {
  aiOrders.add(o);
  return o;
}
/** Was `o` given by an AI planner (aiOrder)? A player's order or a garrison's standing order: false. */
export const isAiOrder = (o: FrontOrder): boolean => aiOrders.has(o);

/** Per front: when and where its current hold line was placed (WeakMap: no snapshot field). */
const held = new WeakMap<Front, Held>();
const SC: Unit[] = [];

const isHold = (kind: FrontOrder['kind']): boolean => kind === 'defend' || kind === 'fortify';
const centreOf = (o: FrontOrder): V2 => (o.b ? { x: (o.a.x + o.b.x) / 2, z: (o.a.z + o.b.z) / 2 } : o.a);

function ownerOf(world: World, id: string | null): number {
  if (id === null) return -2;
  const o = world.objectives.find((x) => x.id === id);
  return o ? (o.contested ? -3 : o.owner) : -2;
}

/**
 * Known hostile combat units behind (home side of) the line or around its ends, counted up to `max`
 * (a sentry or a passing scout is one; a breach is several: HOLD_ANCHOR.breachMinUnits).
 */
export function holdLineIntruders(world: World, f: Faction, line: { a: V2; b: V2 }, max = Infinity): number {
  const c = { x: (line.a.x + line.b.x) / 2, z: (line.a.z + line.b.z) / 2 };
  const half = dist(line.a, line.b) / 2;
  const ux = (line.b.x - line.a.x) / Math.max(1e-6, 2 * half);
  const uz = (line.b.z - line.a.z) / Math.max(1e-6, 2 * half);
  // Normal toward home.
  const hq = world.hqPos(f.id);
  let nx = -uz;
  let nz = ux;
  if ((hq.x - c.x) * nx + (hq.z - c.z) * nz < 0) { nx = -nx; nz = -nz; }
  const r = Math.hypot(half + HOLD_LINE.flankM, HOLD_LINE.breachReachM);
  let n = 0;
  for (const u of world.spatial.queryOwners(c.x, c.z, r, hostileMask(world, f.id), SC)) {
    if (u.hp <= 0 || u.primary === null || isSupplyTruck(u.def) || !world.isHostile(f.id, u.owner) || !world.knows(f.id, u)) continue;
    const dx = u.pos.x - c.x;
    const dz = u.pos.z - c.z;
    const v = dx * nx + dz * nz;
    if (v < HOLD_LINE.breachDepthM || v > HOLD_LINE.breachReachM) continue;
    if (Math.abs(dx * ux + dz * uz) <= half + HOLD_LINE.flankM && ++n >= max) return n;
  }
  return n;
}

/** A known hostile combat unit behind (home side of) the line or around its ends. */
export function holdLineBreached(world: World, f: Faction, line: { a: V2; b: V2 }): boolean {
  return holdLineIntruders(world, f, line, 1) >= 1;
}

/**
 * 5.1 (seed 7 trace: 42 of 97 anchor moves of holding fronts were "breaches", nearly every contact
 * front has some enemy inside the 25..250 m home-side box at some think): a breach that releases a
 * held line or anchor is at least `breachMinUnits` known enemies behind it, seen on every check for
 * `releaseHoldS`. `since` keeps, per front, when the current release reason was first seen.
 */
function persists(world: World, since: WeakMap<Front, number>, s: Front, cause: boolean): boolean {
  if (!cause) {
    since.delete(s);
    return false;
  }
  const t0 = since.get(s);
  if (t0 === undefined) {
    since.set(s, world.time);
    return HOLD_ANCHOR.releaseHoldS <= 0;
  }
  return world.time - t0 >= HOLD_ANCHOR.releaseHoldS;
}
const lineBreachSince = new WeakMap<Front, number>();
const anchorReleaseSince = new WeakMap<Front, number>();

/** The objective a hold order is placed on (the same test issueFrontOrder names the front by). */
function objectiveAt(world: World, p: V2): string | null {
  return world.objectives.find((o) => dist(o.pos, p) < Math.max(40, o.radius))?.id ?? null;
}

/**
 * True = issueFrontOrder drops `next` and the current hold line stands. Called before the order is
 * applied (`s.order` / `s.line` are still the current ones). Only AI orders (aiOrder) are ever dropped. A defend -> fortify upgrade of the same
 * line (theatre passes the current line's ends) is a kind change and passes.
 */
export function holdLineLocked(world: World, f: Faction, s: Front, next: FrontOrder): boolean {
  if (!HOLD_LINE.enabled || !isHold(next.kind)) return false;
  if (!aiOrders.has(next)) return place(world, s, next);
  const cur = s.order;
  const h = held.get(s);
  if (!isHold(cur.kind) || !s.line || !h) return place(world, s, next);
  if (dist(h.centre, centreOf(next)) < HOLD_LINE.minShiftM) return next.kind === cur.kind;
  const young = world.time - h.since < HOLD_LINE.minLifeS;
  const breached = young && persists(world, lineBreachSince, s, holdLineIntruders(world, f, s.line, HOLD_ANCHOR.breachMinUnits) >= HOLD_ANCHOR.breachMinUnits);
  if (young && ownerOf(world, h.objective) === h.owner && !breached) return true;
  lineBreachSince.delete(s);
  return place(world, s, next);
}

/** A new hold line: remember when, where and on whose objective it was placed (returns false: not locked). */
function place(world: World, s: Front, next: FrontOrder): boolean {
  const centre = centreOf(next);
  const objective = objectiveAt(world, centre);
  held.set(s, { since: world.time, centre, objective, owner: ownerOf(world, objective) });
  return false;
}

/**
 * 5.1 anchor hysteresis for holding fronts on AI orders (coordinator; soak seed 7: a holding
 * attack-ordered front's slot line lived a median 10 s, 123 of 149 moves were its battle-front anchor
 * s.front drifting > 40 m between thinks). Such a front keeps its anchor for `minLifeS` after it was
 * placed, unless the new anchor is `farM` or more away (a different place), or the line across it
 * (`lineHalfM` each way along the facing) is breached or outflanked by `breachMinUnits` known enemies
 * (holdLineIntruders), either seen on every think for `releaseHoldS` (a front point that jumps for one
 * think, or a patrol slipping past, does not move the line). Never for a player's order (aiOrder marks
 * only the AI planners' orders) or a front that is not holding.
 */
export const HOLD_ANCHOR = {
  enabled: true,
  minLifeS: 240,
  farM: 300,
  lineHalfM: 160,
  /** Known enemies behind the line that make a breach (holdLineLocked and holdAnchorLocked). */
  breachMinUnits: 2,
  /** A release reason (far anchor, breach) must hold this long on every check (s). */
  releaseHoldS: 10,
} as const;

const anchors = new WeakMap<Front, { since: number; at: V2 }>();

/** True = planFront keeps s.front / s.facing although its new anchor `next` drifted past the 40 m rule. */
export function holdAnchorLocked(world: World, f: Faction, s: Front, next: V2, holding: boolean): boolean {
  if (!HOLD_ANCHOR.enabled || !holding || !aiOrders.has(s.order)) {
    anchors.delete(s);
    anchorReleaseSince.delete(s);
    return false;
  }
  let h = anchors.get(s);
  if (!h || dist(h.at, s.front) > 1) {
    anchors.set(s, (h = { since: world.time, at: { ...s.front } }));
    anchorReleaseSince.delete(s);
  }
  if (world.time - h.since >= HOLD_ANCHOR.minLifeS) return false;
  const far = dist(next, s.front) >= HOLD_ANCHOR.farM;
  const ux = -Math.sin(s.facing) * HOLD_ANCHOR.lineHalfM;
  const uz = Math.cos(s.facing) * HOLD_ANCHOR.lineHalfM;
  const line = { a: { x: s.front.x - ux, z: s.front.z - uz }, b: { x: s.front.x + ux, z: s.front.z + uz } };
  const cause = far || holdLineIntruders(world, f, line, HOLD_ANCHOR.breachMinUnits) >= HOLD_ANCHOR.breachMinUnits;
  return !persists(world, anchorReleaseSince, s, cause);
}
