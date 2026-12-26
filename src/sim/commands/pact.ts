import type { Command, CommandOutcome } from '../commands';
import { answerPact, askPact, endPact } from '../pacts';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { OK, fail } from './shared';

/** The player's word on pacts: the same limits as for every HQ (pactRules.ts). */
export function applyPact(match: Match, f: Faction, c: Extract<Command, { type: 'pact' }>): CommandOutcome {
  const w = match.world;
  const no = c.act === 'ask' ? askPact(w, f.id, c.to ?? -1)
    : c.act === 'accept' || c.act === 'refuse' ? answerPact(w, f.id, c.act === 'accept')
    : c.act === 'end' ? endPact(w, f.id)
    : 'BAD_VALUE';
  return no ? fail(no) : OK;
}
