import { AIR } from '../airTable';
import { buyPlane, planesOf, sendPlane } from '../air';
import type { Command, CommandOutcome } from '../commands';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { OK, fail } from './shared';

type C<T extends Command['type']> = Extract<Command, { type: T }>;

/** 6.1 aircraft: the staff's or the player's own; buying one, the recon aircraft's place, a strike on a place. */
export function applyAir(match: Match, f: Faction, c: C<'setAutoAir' | 'buyPlane' | 'flyRecon' | 'flyStrike' | 'flyRaid'>): CommandOutcome {
  const w = match.world;
  if (c.type === 'setAutoAir') {
    if (typeof c.on !== 'boolean') return fail('BAD_VALUE');
    f.air = { ...f.air, auto: c.on };
    return OK;
  }
  if (c.type === 'buyPlane') {
    if (!(c.kind in AIR.rows)) return fail('BAD_VALUE');
    const no = buyPlane(w, f, c.kind);
    return no ? fail(no) : OK;
  }
  if (c.at === null) {
    f.air = { ...f.air, [c.type === 'flyRecon' ? 'recon' : c.type === 'flyRaid' ? 'raid' : 'strike']: null };
    return OK;
  }
  if (!c.at || !Number.isFinite(c.at.x) || !Number.isFinite(c.at.z) || !w.terrain.inBounds(c.at.x, c.at.z)) return fail('OUT_OF_BOUNDS');
  const at = { x: c.at.x, z: c.at.z };
  if (c.type === 'flyRecon') {
    const p = planesOf(w, f.id, 'recon')[0];
    if (!p) return fail('NO_PLANE');
    // (it stays his place: every flight goes there until he hands it back)
    f.air = { ...f.air, recon: at };
    if (p.state === 'out' || p.state === 'over') { p.aim = at; p.state = 'out'; p.ordered = true; }
    return OK;
  }
  if (c.type === 'flyRaid') {
    if (!planesOf(w, f.id, 'bomber').length) return fail('NO_PLANE');
    f.air = { ...f.air, raid: at }; // (they go together, as soon as they are ready: airPlan.raid)
    return OK;
  }
  const mine = planesOf(w, f.id, 'attack');
  if (!mine.length) return fail('NO_PLANE');
  // one that stands ready, or one on its way for the staff; else the next to be ready goes there
  const p = mine.find((x) => x.state === 'ready');
  const on = p ? null : mine.find((x) => x.state === 'out' && !x.ordered);
  if (p) sendPlane(p, at, null, true);
  else if (on) { on.aim = at; on.targetId = null; on.ordered = true; }
  else f.air = { ...f.air, strike: at };
  return OK;
}
