import type { CombatState } from './squadTable';
import type { Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/** 5.2 what the ladder keeps about one squad or crew between thinks (squadLadder.ts), and what it decided in this one. */
export interface Mind {
  tick: number;
  /** Decided this think: stand and fire (the route is kept), may fire on the move, the combat state asked for. */
  stand: boolean;
  fireMove: boolean;
  want: CombatState | null;
  lastContact: number;
  /** Shot at with nothing to shoot back at, since. */
  noReply: number | null;
  back: { readonly dest: V2; readonly until: number } | null;
  /** Went back unsupported: waits until then before it goes forward again. */
  coolUntil: number;
}
const minds = new WeakMap<Unit, Mind>();

export function mindOf(u: Unit): Mind {
  let m = minds.get(u);
  if (!m) minds.set(u, (m = { tick: -1, stand: false, fireMove: false, want: null, lastContact: -1e9, noReply: null, back: null, coolUntil: -1e9 }));
  return m;
}

/** The ladder's decision of this very think, or null (it did not run: manual order, a duty before it). */
export function freshMind(world: World, u: Unit): Mind | null {
  const m = minds.get(u);
  return m && m.tick === world.tick ? m : null;
}
