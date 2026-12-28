import { AIR } from '../airTable';
import { airfield, buyPlane, nearestReady, planesFor, planesOf, sendPlane } from '../air';
import type { Command, CommandOutcome } from '../commands';
import type { Match } from '../sim';
import { allyGround } from '../pactGround';
import type { Faction } from '../types';
import { dist } from '../vec';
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
    f.air = c.type === 'flyRecon' ? { ...f.air, recon: null } : c.type === 'flyRaid' ? { ...f.air, raid: null } : { ...f.air, strike: null };
    return OK;
  }
  if (!c.at || !Number.isFinite(c.at.x) || !Number.isFinite(c.at.z) || !w.terrain.inBounds(c.at.x, c.at.z)) return fail('OUT_OF_BOUNDS');
  const at = { x: c.at.x, z: c.at.z };
  if (c.type === 'flyRecon') {
    const all = planesFor(w, f.id, 'recon');
    if (!all.length) return fail('NO_PLANE');
    // (the one that is at his place, or any in the air; else the next that is ready goes: airPlan.thinkAir)
    const up = all.filter((x) => x.state === 'out' || x.state === 'over');
    const p = up.find((x) => x.ordered) ?? up[0];
    // (it stays his place: every flight goes there until he hands it back)
    f.air = { ...f.air, recon: at };
    if (p) { p.aim = at; p.state = 'out'; p.ordered = true; }
    return OK;
  }
  if (allyGround(w, f.id, at)) return fail('ALLY');
  if (c.type === 'flyRaid') {
    const all = planesOf(w, f.id, 'bomber');
    if (!all.length) return fail('NO_PLANE');
    if (dist(airfield(w, all[0]), at) < AIR.raid.ownM) return fail('TOO_CLOSE');
    f.air = { ...f.air, raid: at }; // (they go together, as soon as they are ready: airPlan.raid)
    return OK;
  }
  const mine = planesFor(w, f.id, 'attack');
  if (!mine.length) return fail('NO_PLANE');
  // one that stands ready, or one on its way for the staff; else the next to be ready goes there
  const p = nearestReady(w, mine, at);
  const on = p ? null : mine.find((x) => x.state === 'out' && !x.ordered);
  if (p) sendPlane(p, at, null, true);
  else if (on) { on.aim = at; on.targetId = null; on.dump = null; on.ordered = true; }
  else f.air = { ...f.air, strike: at };
  return OK;
}
