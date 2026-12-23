import { eligibleCapturer } from './capture';
import { captureRoom, captureStand } from './captureStand';
import { takeable } from './rearSet';
import { FRONT_CAPTURE, TASK_AB } from './rearTable';
import { strengthAt, unitValue } from './strength';
import type { Front, Objective, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 a front sent to a place that is not ours puts squads into its capture circle (docs/AI_DESIGN.md: capture is part
 * of the mission). The layouts stood 35-110 m short of it, so whether anybody took the place was luck. While the line
 * is still fighting its way there it keeps its own shape; the rule holds once the line has come near, or the place is clear.
 */
export interface CapturePlan {
  /** The front holds, gathers, digs in, falls back or keeps an ordered line: no capture. */
  readonly standing: boolean;
  /** It fights along the control-map line. */
  readonly contact: boolean;
}

/** The objective `s` is to take now, or null. `liners` = its line squads. */
export function captureDue(world: World, s: Front, liners: readonly Unit[], plan: CapturePlan): Objective | null {
  if (!TASK_AB.capture || plan.standing || s.targetObjective === null) return null;
  const o = world.objectives.find((x) => x.id === s.targetObjective);
  const owner = liners[0]?.owner;
  if (!o || owner === undefined || !takeable(world, owner, o)) return null;
  if (!plan.contact) return o;
  if (s.mode === 'push' && dist(s.front, o.pos) <= FRONT_CAPTURE.lineNearM + o.radius) return o;
  const mine = liners.reduce((a, u) => a + (u.def.kind === 'infantry' && dist(u.pos, o.pos) <= FRONT_CAPTURE.mineM ? unitValue(u) : 0), 0);
  return mine > 0 && strengthAt(world, owner, o.pos, FRONT_CAPTURE.clearM) < mine * FRONT_CAPTURE.clearShare ? o : null;
}

/** The squads each front keeps on its capture (they stay the same while they can). */
const parties = new WeakMap<Front, { readonly place: string; readonly ids: readonly number[] }>();

/** `slots` with squads of the front inside the circle of `o` (as they are when enough already lie there). */
export function captureSlots(world: World, s: Front, liners: readonly Unit[], slots: Readonly<Record<number, V2>>, o: Objective): Readonly<Record<number, V2>> {
  const able = liners.filter((u) => slots[u.id] && eligibleCapturer(world, u));
  const room = captureRoom(o);
  const inside = able.filter((u) => dist(slots[u.id], o.pos) <= room);
  if (inside.length >= FRONT_CAPTURE.squads) return slots;
  const last = parties.get(s);
  const held = last?.place === o.id ? last.ids : [];
  const rank = (u: Unit): number => (held.includes(u.id) ? 0 : 1);
  const more = able.filter((u) => !inside.includes(u))
    .sort((a, b) => rank(a) - rank(b) || dist(a.pos, o.pos) - dist(b.pos, o.pos) || a.id - b.id);
  const out: Record<number, V2> = { ...slots };
  const party = inside.map((u) => u.id);
  for (const u of more) {
    if (party.length >= FRONT_CAPTURE.squads) break;
    const mates = liners.filter((m) => m.id !== u.id && out[m.id]).map((m) => out[m.id]);
    const p = captureStand(world, u, o, mates);
    if (!p || dist(p, o.pos) > room) continue;
    out[u.id] = p;
    party.push(u.id);
  }
  parties.set(s, { place: o.id, ids: party });
  return out;
}
