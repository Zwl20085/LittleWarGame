import { waitsForSide } from '../armourFacing';
import { ARTY_AIM } from '../artilleryAim';
import { wayPoint } from '../assaultWay';
import { roundCasemate } from '../beltTactics';
import { workFrom } from '../combat';
import { groupOf } from './battleGroups';
import { canAssault, stepAssault } from '../closeAssault';
import { holdsGun, mayWait, noteTarget, sightedTarget } from '../crewHold';
import { hidden } from '../rocketTeam';
import { housedIn, leaveHouse } from '../shelter';
import { bestPosition } from '../squadPosition';
import { REFLEX } from '../squadTable';
import { claimSpot, inOpen } from '../tacticsCover';
import { armoured } from '../tacticsSense';
import { atHoldsFire, movesUp, standoff } from '../tacticsThreat';
import type { Unit } from '../types';
import { dist } from '../vec';
import { asked } from './ask';
import { proposeGun } from './groupFires';
import { inArea } from './groupExec';
import { choosePlace } from './proposePlace';
import { isSalvo } from '../indirectTable';
import { yields } from '../routTactics';
import { loading, seatOf } from './salvoPlan';
import { gunStep, keepsGunPlace } from '../tankHunt';
import { namedFor } from './tankDeal';
import { hunt } from './tankHunters';
import { aims, isCrew, isGun, isTank, middle, type Ctx, type Proposer, type Want } from './unitContext';

/** The fight, by arm. A body on the march fights only when it is shot at. */

/** The last rush of an assault: it may fire as it runs. */
const RUSH = 'status.bounding';
const STAND = ['targetGone', 'taskChanged', 'broken', 'jobDone', 'turnOver'] as const;
const mayFight = (c: Ctx): boolean => !c.crossing && !c.u.mounted && c.u.primary !== null && (!c.passing || c.hit);
const isSquad = (c: Ctx): boolean => c.u.def.kind === 'infantry';

/** Its turn, the enemy held down: forward, and in with grenades. It follows the enemy. */
const assault: Proposer = {
  by: 'fight.assault', kind: 'fight', live: true,
  propose: (c) => {
    const { world, u, order } = c;
    const t = order.target;
    if (!c.goes || !t || c.passing || c.crossing || (c.inside && !inArea(t.pos, c.area))) return null;
    if (housedIn(world, u) >= 0) leaveHouse(world, u);
    if (!canAssault(world, u, t)) return { to: wayPoint(world, u, t, order.rank), status: 'status.bounding', worth: 3, endsOn: ['broken', 'taskChanged'] };
    let step = 'run';
    const a = asked(u, () => (step = stepAssault(world, u, t)) !== 'off');
    return a && { to: a.to, status: step === 'run' ? RUSH : 'status.engaging', worth: 3, endsOn: ['broken', 'taskChanged'] };
  },
};

/** In contact: a defender once to the best place near by in its area; then it stands and fires until the target is gone or its turn comes. */
const stand: Proposer = {
  by: 'fight.stand', kind: 'fight',
  propose: (c) => {
    const { world, u, target: t } = c;
    if (!isSquad(c) || !mayFight(c)) return null;
    const near = t !== null && !yields(t) && (!u.moving || dist(u.pos, t.pos) <= u.primary!.range * REFLEX.haltK);
    if (!near && !c.hit) return null;
    const open = inOpen(world, u);
    // (who attacks fires from where he stands, and looks for cover when he is hit: walking to it first at every new enemy cost half his fire)
    if (t && open && c.task?.purpose !== 'take' && !c.hit && c.act?.p.by !== 'fight.stand' && u.moraleState !== 'pinned' && !c.housed) {
      const p = bestPosition(world, u, { anchor: u.pos, leashM: c.role.leashM, threat: c.threat, target: t, reachM: REFLEX.coverReachM, inside: c.inside ? (q) => inArea(q, c.area) : undefined });
      if (p) {
        claimSpot(world, u, p);
        return { to: p, status: 'status.toCover', worth: 1, endsOn: ['arrived', 'blocked', ...STAND] };
      }
    }
    return { to: null, status: u.moraleState !== 'normal' ? 'status.suppressed' : open ? 'status.engaging' : 'status.engagingFromCover', worth: 1, endsOn: t ? STAND : ['targetSeen', 'taskChanged', 'broken', 'jobDone', 'turnOver'] };
  },
  over: (c) => c.target === null && !c.hit,
};

/** An anti-tank gun on its way to another place has a tank in its sights: that is what it is for, and pushed past it by hand it is lost. */
const meetsTank = (c: Ctx, t: Unit | null): boolean =>
  c.u.def.id === 'at_gun' && c.task?.purpose === 'move' && !c.crossing && !c.u.mounted && (t ? armoured(t) : c.sn.tank !== null && holdsGun(c.world, c.u));

/** Machine gun, anti-tank gun: it sets up for what it sees and stays on the gun. Whether it holds its fire is asked anew each time. */
const crew: Proposer = {
  by: 'fight.crew', kind: 'fight', live: true,
  propose: (c) => {
    const { world, u, sn } = c;
    if (!isCrew(u)) return null;
    const t = sightedTarget(world, u, c.target);
    if (!mayFight(c) && !meetsTank(c, t)) return null;
    if (!t) return holdsGun(world, u) ? { to: null, status: u.setup === 'set' ? 'status.covering' : 'status.settingUp', worth: 0.5, endsOn: ['taskChanged', 'broken'], holdsFire: true } : null;
    // (broken men stop no crew that is on its way or attacks)
    if (yields(t) && u.setup !== 'set' && (c.passing || c.task?.purpose === 'take')) return null;
    noteTarget(world, u);
    const waits = (atHoldsFire(u, t, sn.tank !== null) && mayWait(hidden(world, u), sn.underFire)) || (u.setup === 'set' && hidden(world, u) && waitsForSide(world, u, t, sn.underFire));
    if (!waits && u.setup !== 'set' && dist(u.pos, t.pos) >= u.primary!.range * 0.95) return null;
    return { to: null, status: waits ? 'status.holdFire' : u.setup === 'set' ? 'status.firing' : 'status.settingUp', worth: 1, endsOn: ['taskChanged', 'broken'], targetId: t.id, holdsFire: waits };
  },
};

/** An anti-tank gun, or a tank that has nothing else to do, named for a tank (tankDeal.ts) goes to a place it has it under fire from; there `crew` has it. */
const tankGun: Proposer = {
  by: 'fight.tankGun', kind: 'fight', live: true,
  propose: (c) => {
    const { world, u } = c;
    if ((u.def.id !== 'at_gun' && !isTank(u)) || c.crossing || c.housed || u.fixed || c.task?.purpose === 'withdraw') return null;
    // (THE ORDER FIRST: a tank on its way does not stop for a duel of its own, and nothing with an order of the player is held back from its ground)
    if ((c.passing && isTank(u)) || (!c.inside && groupOf(world, u)?.task?.byPlayer)) { if (c.act) c.act.gunFor = undefined; return null; }
    const had = c.act?.gunFor === undefined ? null : world.unitAlive(c.act.gunFor);
    // (nobody named it, but a tank has it under his gun on its march: it takes a place against him instead of driving on past him)
    const t = had && keepsGunPlace(world, u, had) ? had : namedFor(world, u) ?? (u.def.id === 'at_gun' && c.passing ? c.sn.tank : null);
    const to = t && gunStep(world, u, t);
    if (c.act) c.act.gunFor = to ? t!.id : undefined;
    if (!t || !to) return null;
    if (to === 'here') return { to: null, status: u.setup === 'set' ? 'status.covering' : 'status.settingUp', worth: 0.7, endsOn: ['taskChanged', 'broken'], holdsFire: true };
    return { to, status: 'status.huntsTank', worth: 0.7, endsOn: ['taskChanged', 'broken'], holdsFire: true };
  },
};

/** Mortar, and a howitzer without a mission: from where it stands; after its salvos to another place in its area. */
const gun: Proposer = {
  by: 'fight.gun', kind: 'fight', live: true,
  propose: (c) => {
    const { world, u, target: t } = c;
    if (!isGun(u) || c.crossing || (c.task?.purpose === 'withdraw' && !c.inside)) return null;
    const g = proposeGun(world, u);
    // (on its truck it fights nobody, but a trip to another post goes on: without this it hitched up, stopped, and got down again without end)
    if (u.mounted && !(g?.kind === 'fight' && g.to)) return null;
    if (g) return g.kind === 'fight' ? { to: g.to, status: g.status, worth: g.worth, endsOn: ['taskChanged', 'broken'], ...aims(g.targetId) } : null;
    if (!c.inside && c.task && groupOf(world, u)?.task?.byPlayer) return null; // (the player's order first, as for the howitzers)
    // (a mortar on its way stops for what it can fire at, and stays while there is somebody in range: as groupFires.proposeGun)
    if (!t) return !c.inside && u.setup !== 'packing' && u.setup !== 'packed' && workFrom(world, u) ? { to: null, status: u.setup === 'set' ? 'status.covering' : 'status.settingUp', worth: 0.5, endsOn: ['taskChanged', 'broken'], holdsFire: true } : null;
    return { to: null, status: u.setup === 'set' ? 'status.firing' : 'status.settingUp', worth: 1, endsOn: ['taskChanged', 'broken'] };
  },
};
const scoot: Proposer = {
  by: 'fight.scoot', kind: 'fight',
  propose: (c) => {
    const { u } = c;
    if (!isGun(u) || u.setup !== 'set' || !c.inside || c.passing || u.salvos < ARTY_AIM.placeSalvos || proposeGun(c.world, u)) return null;
    u.salvos = 0;
    const p = choosePlace(c, u.pos);
    return p && { to: p, status: 'status.relocating', worth: 5, endsOn: ['arrived', 'blocked', 'taskChanged', 'broken'], holdsFire: true };
  },
};

/** A rocket launcher: where its battery stands (salvoPlan.ts), and nothing else. It never picks a target. */
const salvo: Proposer = {
  by: 'fight.salvo', kind: 'fight', live: true,
  propose: (c) => {
    const { world, u } = c;
    if (!isSalvo(u)) return null;
    const to = seatOf(world, u);
    const status = u.fireOrder ? 'status.barrage' : to ? 'status.positioning' : loading(world, u) ? 'status.loading' : u.setup === 'set' ? 'status.covering' : 'status.settingUp';
    return { to, status, worth: 1, endsOn: ['taskChanged', 'broken'], holdsFire: true };
  },
};

/** A tank halts to fire when it outranges its man or holds ground; attacking it fires as it goes. */
const tank: Proposer = {
  by: 'fight.tank', kind: 'fight', live: true,
  propose: (c): Want | null => {
    const { world, u, target: t } = c;
    if (!isTank(u) || !mayFight(c)) return null;
    const round = asked(u, () => roundCasemate(world, u));
    if (round) return { to: round.to, status: round.status, worth: 4, endsOn: ['broken', 'taskChanged'] };
    if (standoff(u, t)) return { to: null, status: 'status.standoff', worth: 3, endsOn: ['broken', 'taskChanged'] };
    const up = asked(u, () => movesUp(world, u, t, c.sn, middle(c.area)));
    if (up?.to && (c.task?.purpose === 'take' || inArea(up.to, c.area))) return { to: up.to, status: up.status, worth: 2, endsOn: ['broken', 'taskChanged'] };
    if (t && c.task?.purpose !== 'take' && dist(u.pos, t.pos) < u.primary!.range * 0.9) return { to: null, status: 'status.engaging', worth: 1, endsOn: ['broken', 'taskChanged'] };
    return null;
  },
};

export const FIGHT6: readonly Proposer[] = [assault, stand, crew, scoot, gun, salvo, tank, hunt, tankGun];
