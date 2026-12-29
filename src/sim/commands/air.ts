import { AIR } from '../airTable';
import { airfield, freeStands, fieldsOf, inReach, stormed } from '../airfields';
import { callHome, disband, inTheAir, knowsPlane, planesIn, raiseWing, wingById, wingsFor, type Wing } from '../air';
import type { Command, CommandOutcome } from '../commands';
import type { Match } from '../sim';
import { allyGround } from '../pactGround';
import { spares } from '../pactRules';
import type { EconBuilding, Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { OK, fail } from './shared';

type C<T extends Command['type']> = Extract<Command, { type: T }>;

/** 6.1 aircraft: the staff's or the player's own; raising a squadron, and ordering squadrons about (what becomes of an order: airPlan.obey). */
export function applyAir(match: Match, f: Faction, c: C<'setAutoAir' | 'raiseWing' | 'wingOrder'>): CommandOutcome {
  const w = match.world;
  if (c.type === 'setAutoAir') {
    if (typeof c.on !== 'boolean') return fail('BAD_VALUE');
    f.air = { auto: c.on, without: [] };
    return OK;
  }
  if (c.type === 'raiseWing') {
    if (!(c.kind in AIR.rows)) return fail('BAD_VALUE');
    const at = fieldAt(w, f, c.placeId) ?? undefined;
    if (c.placeId !== undefined && !at) return fail('NO_FIELD');
    const no = raiseWing(w, f, c.kind, undefined, at);
    if (!no) f.air.without = f.air.without.filter((k) => k !== c.kind);
    return no ? fail(no) : OK;
  }
  if (!Array.isArray(c.wingIds)) return fail('BAD_VALUE');
  const mine = wingsFor(w, f.id).filter((g) => c.wingIds.includes(g.id));
  if (mine.length === 0) return fail('NO_PLANE');
  if (c.order === 'plane') return atPlane(w, f, mine, c.planeId);
  if (c.order === 'base') return rebase(w, f, mine, c.placeId);
  let target: Unit | null = null;
  let at: V2 | null = null;
  if (c.order === 'target') {
    target = c.targetId === undefined ? null : w.unitAlive(c.targetId);
    // (fighters go over men of ours too)
    const cover = !!target && target.owner === f.id && mine.every((g) => g.kind === 'fighter');
    if (!target || (!cover && (!w.isHostile(f.id, target.owner) || !w.knows(f.id, target)))) return fail('STALE_TARGET');
    if (!cover && spares(w, f.id, target.owner)) return fail('ALLY');
    at = { x: target.pos.x, z: target.pos.z };
  } else if (c.order === 'go') {
    if (!c.pos || !Number.isFinite(c.pos.x) || !Number.isFinite(c.pos.z) || !w.terrain.inBounds(c.pos.x, c.pos.z)) return fail('OUT_OF_BOUNDS');
    at = { x: c.pos.x, z: c.pos.z };
  } else if (!['home', 'ground', 'resume', 'disband'].includes(c.order)) return fail('BAD_VALUE');
  let no: CommandOutcome | null = null;
  let done = 0;
  for (const g of mine) {
    const r = tell(w, f, g, c.order, target, at);
    if (r.ok) done++;
    else no = r;
  }
  return done > 0 || !no ? OK : no;
}

const fieldAt = (w: World, f: Faction, placeId: string | undefined): EconBuilding | null => fieldsOf(w, f.id).find((b) => b.placeId === placeId) ?? null;

/** Fighters are told of aircraft: one of his is met with all that fly with it, one of ours is guarded. */
function atPlane(w: World, f: Faction, mine: readonly Wing[], planeId: number | undefined): CommandOutcome {
  const p = planeId === undefined ? undefined : w.planes.find((x) => x.id === planeId);
  const fighters = mine.filter((g) => g.kind === 'fighter' && g.id !== p?.wing);
  if (fighters.length === 0) return fail('NOT_FIGHTERS');
  if (!p || p.hp <= 0 || (p.owner !== f.id && (!w.isHostile(f.id, p.owner) || !inTheAir(p) || !knowsPlane(w, f.id, p)))) return fail('STALE_TARGET');
  if (p.owner !== f.id && spares(w, f.id, p.owner)) return fail('ALLY');
  // (two that guard each other would both wait on the ground: the later word counts)
  const his = wingById(w, p.wing);
  if (his?.order?.kind === 'wing' && fighters.some((g) => his.order?.kind === 'wing' && his.order.id === g.id)) his.order = null;
  for (const g of fighters) g.order = { kind: 'wing', id: p.wing, at: { x: p.x, z: p.z } };
  return OK;
}

/** They belong to another field from now on: those on the ground fly over, the others come down there. */
function rebase(w: World, f: Faction, mine: readonly Wing[], placeId: string | undefined): CommandOutcome {
  const b = fieldAt(w, f, placeId);
  if (!b) return fail('NO_FIELD');
  if (stormed(w, b)) return fail('FIELD_STORMED');
  let done = 0;
  for (const g of mine) {
    if (g.ship !== null || g.base === b.id || freeStands(w, b) < g.size) continue;
    g.base = b.id;
    done++;
  }
  return done > 0 ? OK : fail('NO_STANDS');
}

function tell(w: World, f: Faction, g: Wing, order: C<'wingOrder'>['order'], target: Unit | null, at: V2 | null): CommandOutcome {
  const ps = planesIn(w, g);
  const home = (): void => { for (const p of ps) { if (inTheAir(p)) p.ordered = true; callHome(w, p); } };
  switch (order) {
    case 'resume':
      g.order = null;
      for (const p of ps) p.ordered = false;
      return OK;
    case 'home': g.order = { kind: 'home' }; home(); return OK;
    case 'ground': g.order = { kind: 'ground' }; home(); return OK;
    case 'disband':
      if (g.ship !== null) return fail('BAD_VALUE'); // (a carrier's belong to her)
      disband(w, g);
      if (!f.air.without.includes(g.kind)) f.air.without.push(g.kind);
      return OK;
    default:
  }
  if (!at) return fail('BAD_VALUE');
  if (g.kind !== 'recon' && g.kind !== 'fighter' && allyGround(w, f.id, at)) return fail('ALLY');
  if (!inReach(w, g, at)) return fail('OUT_OF_REACH');
  // (the formation needs the way to form up)
  if (g.kind === 'bomber' && ps.length > 0 && dist(airfield(w, ps[0]), at) < AIR.raid.ownM) return fail('TOO_CLOSE');
  g.order = target ? { kind: 'unit', id: target.id, at } : { kind: 'place', at };
  return OK;
}
