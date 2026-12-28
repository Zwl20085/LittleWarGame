import { armyRatio } from '../armyWorth';
import { HQ } from '../commandTable';
import { autoCommandActive, DIRECTIVE_KEEP_S, initialDirective } from '../directive';
import { steering } from '../template';
import type { DirectiveKind, Faction } from '../types';
import { duelTrailer } from '../warFocus';
import type { World } from '../world';

/**
 * THE STANCE OF A SIDE'S HQ (Faction.stance): does it attack at all? Read by the force plan while no directive of the player stands
 * (directiveName.leading). Defend, fortify and contract: no operation is begun (and who defends or contracts invests nothing, econai.ts). It names no target: whom the
 * side goes for is the plan's war goal (campaignGoal.ts).
 */
function stanceNow(world: World, f: Faction, cur: DirectiveKind): DirectiveKind {
  // (the weaker side of a duel contracts onto its capital: warFocus.ts)
  if (duelTrailer(world, f)) return 'contract';
  const p = steering(world, f);
  const r = armyRatio(world, f);
  if (r < p.contract_below) return 'contract';
  return r < p.defend_below || (cur !== 'advance' && r < p.defend_exit) ? p.defend_kind : 'advance';
}

/** Before the plan, at the HQ's rhythm (command6.ts). The directive itself is the plan's name (directiveName.ts). */
export function thinkStance(world: World, f: Faction): void {
  if (Math.floor(world.time) % HQ.everySeconds !== 0) return;
  // the player's directive goes back to his HQ when its time is up (an `advance`, the hand-back order: at once; with a point named, after the time any directive stands)
  const d = f.directive;
  if (d.manual && autoCommandActive(world, f) && (d.kind !== 'advance' || !d.axis || world.time - d.issuedAt >= DIRECTIVE_KEEP_S)) f.directive = { ...d, manual: false, forced: false };
  if (f.isPlayer && !autoCommandActive(world, f)) {
    // (he switched his HQ off with no directive of his own in force: what stands from now on is the last STANCE. The directive
    // shown was only the name of what the plan did at that moment, directiveName.ts: a "defend" of one bad minute would have led it for good)
    if (!f.directive.manual && f.stance) f.directive = { ...f.stance, issuedAt: world.time };
    delete f.stance;
    return;
  }
  let cur = (f.stance ??= initialDirective(false));
  // (against the strongest it knows of; when it knows of nobody there is nobody to press)
  const r = armyRatio(world, f);
  const press = r !== Infinity && r >= steering(world, f).press_above;
  if (press !== !!cur.press) f.stance = cur = { ...cur, press };
  const kind = stanceNow(world, f, cur.kind);
  // (it stands a while, however the odds go up and down; to draw in as the weaker of a duel is at once)
  if (kind === cur.kind || (cur.issuedAt > 0 && world.time - cur.issuedAt < DIRECTIVE_KEEP_S && !(kind === 'contract' && duelTrailer(world, f)))) return;
  f.stance = { kind, axis: null, line: null, issuedAt: world.time, manual: false, ...(cur.press ? { press: true } : {}) };
}
