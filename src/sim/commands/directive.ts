import { DIRECTIVE_KINDS, setDirective } from '../directive';
import { insisted } from '../compliance';
import type { Command, CommandOutcome } from '../commands';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { OK, fail, finiteV2 } from './shared';

export function applySetDirective(match: Match, f: Faction, c: Extract<Command, { type: 'setDirective' }>): CommandOutcome {
  const w = match.world;
  if (!DIRECTIVE_KINDS.includes(c.kind)) return fail('BAD_VALUE');
  if (c.force !== undefined && typeof c.force !== 'boolean') return fail('BAD_VALUE');
  if (c.axis !== undefined && !finiteV2(c.axis)) return fail('BAD_VALUE');
  if (c.axis && !w.terrain.inBounds(c.axis.x, c.axis.z)) return fail('OUT_OF_BOUNDS');
  // Infantry must be able to stand there (a point in a lake or on a cliff is no objective).
  const axis = c.axis ? w.nav(false, 35).nearestPassable(c.axis, 80) : null;
  if (c.axis && !axis) return fail('UNREACHABLE');
  // (the same directive again, with nothing pointed out: the direction already named stands)
  const cur = f.directive;
  const same = !c.axis && cur.manual && cur.kind === c.kind;
  const at = same ? cur.axis : axis;
  const forced = insisted(w, f, { kind: c.kind, axis: at }, c.force);
  setDirective(w, f, c.kind, at ? { ...at } : null, true, forced);
  return OK;
}
