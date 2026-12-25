import type { Unit } from './types';

/** What is kept about one squad or crew between thinks (closeAssault.ts: a squad throws only while a contact is fresh). */
export interface Mind {
  lastContact: number;
}
const minds = new WeakMap<Unit, Mind>();

export function mindOf(u: Unit): Mind {
  let m = minds.get(u);
  if (!m) minds.set(u, (m = { lastContact: -1e9 }));
  return m;
}
