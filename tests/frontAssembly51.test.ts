import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { ASSEMBLY, ASSEMBLY_AB, assemblyPlan, assemblyRadius, assemblyLiner, bodyAnchor, bodyCount, bodyFormed, stormBodyReady, waitsAtAssembly } from '../src/sim/frontAssembly';
import { ASSAULT_BOUND_AB, assaultBound } from '../src/sim/frontref';
import { thinkFronts } from '../src/sim/fronts';
import { createMatch } from '../src/sim/sim';
import { ENDGAME_AB, ENDGAME_ROLES_AB, finishedByOther, pileOn, sideRolesCut } from '../src/sim/storm';
import { EAGER } from '../src/sim/strategyai';
import type { Front, Unit } from '../src/sim/types';
import { dist, headingTo } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 endgame: a front fights as a formed body (frontAssembly.ts), assault tactics, duel side roles, broken-finisher gate. */

const data = loadGameData();

function makeWorld(factions: number, seed = 21): World {
  const m = createMatch(data, { mapId: 'generated', factions, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true });
  m.world.spatial.rebuild(m.world.aliveUnits);
  return m.world;
}

/** Faction 0's first front aimed at faction 1's capital (an AI attack order), frontal. */
function capitalFront(w: World): Front {
  const s = w.factions[0].fronts[0];
  const hq = w.hqPos(1);
  s.order = { kind: 'attack', a: { ...hq }, b: null, issuedAt: w.time, manual: false };
  s.targetCity = 1;
  s.targetPos = { ...hq };
  s.targetObjective = null;
  s.op = 'frontal';
  s.opPhase = '';
  s.posture = 'assault';
  s.reason = 'reason.assaultCity';
  return s;
}

/** n rifle squads of faction 0 on front s, `d` m from the enemy capital toward faction 0's HQ. */
function squadsAt(w: World, s: Front, n: number, d: number): Unit[] {
  const hq = w.hqPos(1);
  const h = headingTo(hq, w.hqPos(0));
  return Array.from({ length: n }, (_, i) => {
    const p = w.terrain.freeNear({ x: hq.x + Math.cos(h) * d + (i % 5) * 12, z: hq.z + Math.sin(h) * d + Math.floor(i / 5) * 12 }, 40);
    const u = w.spawnUnit(0, 'infantry', p, s.id);
    u.behavior = 'advance';
    u.opRole = 'line';
    return u;
  });
}

const reset = (): void => {
  ASSEMBLY_AB.on = true;
  ASSEMBLY_AB.stormGate = true;
  ASSEMBLY_AB.towns = true;
  ASSEMBLY_AB.bodyAnchor = true;
  ASSEMBLY_AB.behindLine = false;
  ASSEMBLY_AB.siegeRing = false;
  ASSAULT_BOUND_AB.on = true;
  ENDGAME_ROLES_AB.on = true;
  ENDGAME_AB.brokenExclusive = true;
  ENDGAME_AB.pileOn = false;
};
afterEach(reset);

describe('5.1 endgame: body rule (frontAssembly.bodyFormed)', () => {
  const b = (present: number, presentValue: number, total: number): ReturnType<typeof bodyCount> => ({ present: Array.from({ length: present }) as Unit[], presentValue, total });

  it('releases on the present share, or strength vs defence with the minimum share, or the wait', () => {
    expect(bodyFormed(b(6, 600, 1000), 0, 0)).toBe(true); // 0.6 present
    expect(bodyFormed(b(6, 500, 1000), 1000, 0)).toBe(false); // 0.5 present, weak vs defence, no wait
    expect(bodyFormed(b(6, 500, 1000), 300, 0)).toBe(true); // 500 >= 1.6 x 300
    expect(bodyFormed(b(6, 200, 1000), 100, 0)).toBe(false); // strong vs defence but under minShare
    expect(bodyFormed(b(6, 300, 1000), 1000, ASSEMBLY.maxWaitS)).toBe(true); // waited, minShare present
    expect(bodyFormed(b(6, 100, 1000), 1000, ASSEMBLY.maxWaitS)).toBe(false);
    expect(bodyFormed(b(6, 100, 1000), 1000, ASSEMBLY.hardWaitS)).toBe(true);
  });

  it('never releases fewer than minWaveN units', () => {
    expect(bodyFormed(b(ASSEMBLY.minWaveN - 1, 1000, 1000), 0, ASSEMBLY.hardWaitS)).toBe(false);
  });
});

describe('5.1 endgame: assembly line and waves (frontAssembly.assemblyPlan, fronts.planFront)', () => {
  it('a front attacking a capital gathers at the assembly line; a defending, manual or switched-off one does not', () => {
    const w = makeWorld(2);
    const s = capitalFront(w);
    expect(assemblyRadius(w, w.factions[0], s)).toBe(ASSEMBLY.capitalM);
    s.reason = 'reason.homeDefence';
    expect(assemblyRadius(w, w.factions[0], s)).toBeNull();
    s.reason = 'reason.assaultCity';
    s.order = { ...s.order, manual: true };
    expect(assemblyRadius(w, w.factions[0], s)).toBeNull();
    s.order = { ...s.order, manual: false };
    ASSEMBLY_AB.on = false;
    expect(assemblyRadius(w, w.factions[0], s)).toBeNull();
    ASSEMBLY_AB.on = true;
    s.op = 'siege';
    s.opPhase = 'dig';
    expect(assemblyRadius(w, w.factions[0], s)).toBeNull(); // the siege ring holds the body in form / dig
    ASSEMBLY_AB.siegeRing = true;
    expect(assemblyRadius(w, w.factions[0], s)).toBe(ASSEMBLY.capitalM);
    s.opPhase = 'assault';
    ASSEMBLY_AB.siegeRing = false;
    expect(assemblyRadius(w, w.factions[0], s)).toBe(ASSEMBLY.capitalM);
    s.op = 'flank';
    expect(assemblyRadius(w, w.factions[0], s)).toBeNull();
  });

  it('holds far squads at the assembly line (spread slots, front point there), then releases them together', () => {
    const w = makeWorld(2);
    const f = w.factions[0];
    const s = capitalFront(w);
    for (const u of w.unitsOf(0)) if (u.frontId === s.id && assemblyLiner(u)) u.hp = 0; // only the test squads
    const far = squadsAt(w, s, 10, 1400);
    w.spatial.rebuild(w.aliveUnits);
    s.opLocked = true; // frontal (the siege op would hold the body on its own ring)
    let plan = assemblyPlan(w, f, s, far)!;
    expect(plan.gathering).toBe(true);
    expect(plan.waiting.size).toBe(10);
    // The assembly line: the capital ring radius (behindLine: behind our own front line when that is farther out).
    expect(plan.radius).toBe(ASSEMBLY.capitalM);
    thinkFronts(w, f);
    // Front point on the assembly line, slots spread on rings from it outward, nobody past it.
    expect(Math.abs(dist(s.front, s.targetPos) - plan.radius)).toBeLessThan(130);
    expect(s.mode).toBe('hold');
    const slots = far.map((u) => s.slots[u.id]);
    for (const p of slots) expect(dist(p, s.targetPos)).toBeGreaterThan(plan.radius - 60);
    let nn = Infinity;
    for (let i = 0; i < slots.length; i++) for (let j = i + 1; j < slots.length; j++) nn = Math.min(nn, dist(slots[i], slots[j]));
    expect(nn).toBeGreaterThan(8);
    expect(waitsAtAssembly(s, far[0])).toBe(true);
    // The body arrives: a wave is released and the front no longer waits.
    const present = squadsAt(w, s, 10, plan.radius + 40);
    for (const u of far) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    plan = assemblyPlan(w, f, s, present)!;
    expect(plan.gathering).toBe(false);
    expect(plan.wave.size).toBe(10);
    // A late squad far behind waits at the assembly line for the next wave instead of walking in alone.
    const late = squadsAt(w, s, 1, 1500);
    w.spatial.rebuild(w.aliveUnits);
    plan = assemblyPlan(w, f, s, [...present, ...late])!;
    expect(plan.gathering).toBe(false);
    expect(plan.waiting.has(late[0].id)).toBe(true);
  });

  it('the siege storm waits for the body (stormBodyReady)', () => {
    const w = makeWorld(2);
    const f = w.factions[0];
    const s = capitalFront(w);
    s.op = 'siege';
    s.opPhase = 'form';
    for (const u of w.unitsOf(0)) if (u.frontId === s.id && assemblyLiner(u)) u.hp = 0;
    const far = squadsAt(w, s, 8, 1500);
    expect(stormBodyReady(w, f, s, far, w.time)).toBe(false);
    const near = squadsAt(w, s, 8, 380);
    expect(stormBodyReady(w, f, s, [...far, ...near], w.time)).toBe(false); // half present, no wait yet, defence unmet
    for (const u of far) u.hp = 0;
    expect(stormBodyReady(w, f, s, near, w.time)).toBe(true);
    ASSEMBLY_AB.stormGate = false;
    expect(stormBodyReady(w, f, s, far, w.time)).toBe(true);
  });

  it('a released wave\'s push anchor follows the wave, not territory 1 km ahead (bodyAnchor)', () => {
    const w = makeWorld(2);
    const s = capitalFront(w);
    const wave = squadsAt(w, s, 6, 1200);
    const ahead = { x: s.targetPos.x + 50, z: s.targetPos.z };
    const a = bodyAnchor(s, wave, ahead);
    expect(Math.abs(dist(a, s.targetPos) - (1200 - ASSEMBLY.anchorLeadM))).toBeLessThan(40);
    const behind = { x: s.targetPos.x, z: s.targetPos.z + 1300 };
    expect(bodyAnchor(s, wave, behind)).toEqual(behind);
    ASSEMBLY_AB.bodyAnchor = false;
    expect(bodyAnchor(s, wave, ahead)).toEqual(ahead);
  });
});

describe('5.1 endgame: assault-bound small-unit rules (frontref.assaultBound)', () => {
  it('an AI front attacking a capital presses; holding / home defence / switched off does not', () => {
    const w = makeWorld(2);
    const s = capitalFront(w);
    expect(assaultBound(s)).toBe(true);
    s.posture = 'hold';
    expect(assaultBound(s)).toBe(false);
    s.posture = 'assault';
    s.reason = 'reason.homeDefence';
    expect(assaultBound(s)).toBe(false);
    s.reason = 'reason.assaultCity';
    ASSAULT_BOUND_AB.on = false;
    expect(assaultBound(s)).toBe(false);
    s.order = { ...s.order, manual: true };
    expect(assaultBound(s)).toBe(true); // a binding attack order always pressed
  });
});

describe('5.1 endgame: side roles in a duel, broken finisher exclusivity (storm.ts)', () => {
  it('a duel cuts the side roles; a 4-faction war without a finisher does not; off = finisher only', () => {
    const duel = makeWorld(2);
    expect(sideRolesCut(duel, duel.factions[0])).toBe(true);
    ENDGAME_ROLES_AB.on = false;
    expect(sideRolesCut(duel, duel.factions[0])).toBe(false);
    duel.factions[0].command.finisher = true;
    expect(sideRolesCut(duel, duel.factions[0])).toBe(true);
    ENDGAME_ROLES_AB.on = true;
    const ffa = makeWorld(4);
    expect(sideRolesCut(ffa, ffa.factions[0])).toBe(false);
  });

  it('no broken finisher on a target another side is finishing, unless held finishKeepS', () => {
    const w = makeWorld(4);
    const [f, g] = [w.factions[0], w.factions[1]];
    g.command.finisher = true;
    g.command.finishTarget = 2;
    f.command.finishTarget = 2;
    f.command.finishSince = w.time;
    expect(finishedByOther(w, f, 2)).toBe(true);
    expect(finishedByOther(w, f, 3)).toBe(false);
    f.command.finishSince = w.time - EAGER.finishKeepS;
    expect(finishedByOther(w, f, 2)).toBe(false);
    f.command.finishSince = w.time;
    ENDGAME_AB.brokenExclusive = false;
    expect(finishedByOther(w, f, 2)).toBe(false);
  });

  it('pileOn (switch, off by default): a capital another side is finishing is penalised, unless it is already ours', () => {
    const w = makeWorld(4);
    const [f, g] = [w.factions[0], w.factions[1]];
    g.command.finisher = true;
    g.command.finishTarget = 2;
    f.command.finishTarget = -1;
    expect(pileOn(w, f, 2)).toBe(false);
    ENDGAME_AB.pileOn = true;
    expect(pileOn(w, f, 2)).toBe(true);
    expect(pileOn(w, f, 3)).toBe(false);
    f.command.finishTarget = 2;
    expect(pileOn(w, f, 2)).toBe(false);
  });
});
