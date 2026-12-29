import { beforeEach, describe, expect, it } from 'vitest';
import { labMap } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { applyPact } from '../src/sim/commands/pact';
import { canEngage } from '../src/sim/combat';
import { updateHq, updateObjective } from '../src/sim/capture';
import { applyDamage } from '../src/sim/damage';
import type { CityDef, MapDef } from '../src/sim/mapdef';
import { MAPS } from '../src/sim/maps';
import { createDefenceBoard } from '../src/sim/defenceTable';
import { unitValue } from '../src/sim/strength';
import { commonEnemy, enter } from '../src/sim/pactRules';
import { groupOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { forceInput } from '../src/sim/groups/forcePlanInput';
import { frontRuns } from '../src/sim/sectorLine';
import { soleEnemy } from '../src/sim/warFocus';
import { lookSectors, sectorsOf } from '../src/sim/sectors';
import { groundOf, startsAbroad } from '../src/sim/pactGround';
import { applyTable, pactSecond, worthsOf } from '../src/sim/pacts';
import { tallyDead, tallySecond } from '../src/sim/armyWorth';
import { createMatch, step, updateVisibility, type Match } from '../src/sim/sim';
import { applySnapshot, makeSnapshot, newCursor } from '../src/sim/snapshot';
import type { MatchConfig, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 pacts in the war itself (src/sim/pacts.ts): the table, the sight, the end without a shot in the back, victory, the player. */
const data = loadGameData();
const R = data.rules.diplomacy!;
const NAME = { zh: '试验场', en: 'Lab' };
const city = (p: V2): CityDef => ({ name: NAME, hq: p, exit: p, truck: p, vanguard: [p, p, p], recon: p, strongpoints: [], forwardDeg: 0 });
const HQ: V2[] = [{ x: 200, z: 200 }, { x: 200, z: 2800 }, { x: 3800, z: 200 }, { x: 3800, z: 2800 }];
const mapOf = (n: number): MapDef => ({
  ...labMap({ id: `lab_pacts60_${n}`, width: 4000, depth: 3000, capitals: [HQ[0], HQ[2]], places: [{ id: 'mid', pos: { x: 2000, z: 1500 }, kind: 'town', owner: -1 }], roads: [], rivers: [] }),
  cities: HQ.slice(0, n).map(city),
});

let match: Match;
let w: World;
const war = (n: number, more: Partial<MatchConfig> = {}): void => {
  const def = mapOf(n);
  (MAPS as unknown as Record<string, () => MapDef>)[def.id] = () => def;
  match = createMatch(data, { mapId: def.id as 'four_cities', factions: n, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, pacts: true, ...more });
  w = match.world;
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
  w.forts.length = 0;
  w.tick = 400 * w.tickHz;
};
const army = (f: number, n: number, at: V2 = HQ[f]): Unit[] => {
  const out = Array.from({ length: n }, (_, i) => w.spawnUnit(f, 'infantry', { x: at.x + (i % 10) * 12, z: at.z + Math.floor(i / 10) * 12 }, {}));
  w.spatial.rebuild(w.aliveUnits);
  return out;
};
/** Seconds of the pact layer alone (nobody moves). */
const seconds = (n: number): void => { for (let i = 0; i < n; i++) { w.tick += w.tickHz; tallySecond(w); pactSecond(match); } };
/** Every side knows where every enemy stands. */
const know = (): void => {
  for (const f of w.factions) {
    const foes = [...w.units.values()].filter((u) => w.isHostile(f.id, u.owner));
    (f.command.defence ??= createDefenceBoard()).known = Object.fromEntries(foes.map((u) => [u.id, { x: u.pos.x, z: u.pos.z, vx: 0, vz: 0, v: unitValue(u), flees: false }]));
  }
};
const pact3 = (): void => { war(3, { spectate: true }); army(0, 20); army(1, 20); army(2, 40); know(); seconds(6); expect(w.pacts!.pact?.members).toEqual([0, 1]); };

describe('where there are pacts at all', () => {
  it('three and four sides when the set-up says so; never with two, in 2v2, or without its word', () => {
    war(3); expect(w.pacts).not.toBeNull();
    war(4); expect(w.pacts).not.toBeNull();
    war(4, { teams: '2v2' }); expect(w.pacts).toBeNull();
    war(4, { pacts: undefined }); expect(w.pacts).toBeNull();
    war(2); expect(w.pacts).toBeNull();
  });
});

describe('a pact in force', () => {
  beforeEach(pact3);
  it('the members are no enemies, the strong one stays everybody\'s', () => {
    expect(w.isHostile(0, 1)).toBe(false);
    expect(w.isHostile(1, 0)).toBe(false);
    expect(w.isHostile(0, 2) && w.isHostile(1, 2) && w.isHostile(2, 0)).toBe(true);
    expect(w.log.some((l) => l.key === 'log.pactMade')).toBe(true);
  });
  it('they see for each other, and each keeps its own memory', () => {
    (w.config as { infoMode: string }).infoMode = 'fog';
    const spy = army(1, 1, { x: 2000, z: 1500 })[0];
    const foe = army(2, 1, { x: 2060, z: 1500 })[0];
    updateVisibility(w);
    expect(w.visibleTo[1].has(foe.id)).toBe(true);
    expect(w.visibleTo[0].has(foe.id)).toBe(true);
    expect(w.visibleTo[0].has(spy.id)).toBe(false); // (an ally is no sighted enemy)
    expect(w.lastSeen[0].get(foe.id)).not.toBe(w.lastSeen[1].get(foe.id));
  });
  it('the table and the state reach the screen', () => {
    const cur = newCursor();
    const other = createMatch(data, w.config);
    for (let i = 0; i < 4; i++) applySnapshot(other, structuredClone(makeSnapshot(match, cur, 0)), 0);
    expect(other.world.isHostile(0, 1)).toBe(false);
    expect(other.world.pacts!.pact!.members).toEqual([0, 1]);
  });
  it('a member aiming at the other lays it down', () => {
    war(3, { spectate: true });
    const a = army(0, 20)[0]; const b = army(1, 20)[0]; army(2, 40);
    a.targetId = b.id; a.manual = { type: 'focus', targetId: b.id, startedAt: 0 };
    w.lastSeen[0].set(b.id, { tick: w.tick, pos: { ...b.pos } });
    know(); seconds(6);
    expect(a.targetId).toBeNull();
    expect(a.manual).toBeNull();
    expect(w.lastSeen[0].has(b.id)).toBe(false);
  });
  it('the members judge the strong one alike: who sees less of him does not end it for all', () => {
    w.factions[1].command.defence!.known = {};
    const v = worthsOf(w);
    expect(v[0][2]).toBe(v[1][2]);
    seconds(R.pact_min_s + 60);
    expect(w.pacts!.pact?.notice).toBeNull();
  });
  it('in fog the fallen are counted by who saw them fall', () => {
    war(3, { spectate: true, infoMode: 'fog' });
    army(0, 5); army(1, 5); const his = army(2, 5);
    seconds(1);
    for (const f of w.factions) w.visibleTo[f.id].clear();
    w.visibleTo[0].add(his[0].id);
    his[0].hp = 0; his[1].hp = 0;
    tallyDead(w);
    const cost = his[0].def.costP + his[0].def.costM;
    expect(w.tally!.dead[2][0b101]).toBe(cost);
    expect(w.tally!.dead[2][0b100]).toBe(cost);
  });
  it('is no common victory: with the strong one out it ends, and the war goes on', () => {
    w.factions[2].hqProgress = { 0: 1e6 };
    for (let i = 0; i < 2 * w.tickHz; i++) step(match);
    expect(w.factions[2].alive).toBe(false);
    expect(w.result).toBeNull();
    expect(w.pacts!.pact === null || w.pacts!.pact.notice?.reason === 'out').toBe(true);
    seconds(data.rules.diplomacy!.notice_s + 5);
    expect(w.isHostile(0, 1)).toBe(true);
    expect(w.pacts!.sides[0].used).toBe(1);
  });
});

describe('the line and the plans', () => {
  const front = (f: number): boolean => frontRuns(w, f).some((r) => r.pts.some((p) => Math.abs(p.z - 1500) < 300 && Math.abs(p.x - 200) < 400));
  beforeEach(() => {
    war(3, { spectate: true });
    const o = w.objectives[0];
    w.objectives.push({ ...o, id: 'mid', pos: { x: 200, z: 1100 }, owner: 0, progress: {} }, { ...o, id: 'mid', pos: { x: 200, z: 1900 }, owner: 1, progress: {} });
    army(0, 20); army(1, 20); army(2, 80); know();
  });
  it('the common front vanishes with the pact and stands again at the notice, before the war does', () => {
    expect(front(0)).toBe(true);
    seconds(6);
    expect(w.pacts!.pact?.members).toEqual([0, 1]);
    expect(front(0)).toBe(false);
    army(2, 1); // (he is no longer in danger of anybody when the strong one has gone)
    for (const u of w.unitsOf(2)) u.hp = 0;
    know();
    seconds(R.pact_min_s + 1);
    if (!w.pacts!.pact?.notice) seconds(6);
    expect(w.isHostile(0, 1)).toBe(false);
    expect(front(0)).toBe(true);
  });
  it('the strong one is first in their plans, and with an ally in the war nobody fights a duel', () => {
    seconds(6);
    expect(commonEnemy(w, 0)).toBe(2);
    expect(commonEnemy(w, 2)).toBe(-1);
    expect(soleEnemy(w, w.factions[0])).toBeNull(); // (else the weaker of two draws back to its capital)
  });
});

describe('a side outside the pact that is not the strong one', () => {
  it('is let be by the plans of the members, except for what it took from one', () => {
    war(4, { spectate: true });
    const o = w.objectives[0];
    w.objectives.length = 0;
    w.objectives.push({ ...o, id: 'ours', pos: { x: 700, z: 300 }, owner: 0, progress: {} }, { ...o, id: 'his', pos: { x: 1500, z: 300 }, owner: 2, progress: {} });
    army(0, 20, { x: 600, z: 250 }); army(1, 5); army(2, 2, { x: 1500, z: 300 }); army(2, 5); army(3, 40); know();
    const f = w.factions[0];
    const aims = (): boolean => { if (f.command.sectors) f.command.sectors.cutAt = 0; lookSectors(w, f); w.tick += w.tickHz; lookSectors(w, f); thinkGroups(w, f); const i = forceInput(w, f); return i.options.some((x) => x.id === 2) || (i.takes ?? []).some((x) => x.id === 2); };
    expect(aims()).toBe(true);
    enter(w.pacts!, R, [0, 1], 3, 1, w.time);
    applyTable(w);
    expect(aims()).toBe(false);
    w.pacts!.pact!.places = [undefined, 0]; // (it was ours when the pact was made)
    expect(aims()).toBe(true);
  });
});

describe('a member with allies all round', () => {
  it('has no line of its own, and works from its ally\'s against the common enemy', () => {
    war(3, { spectate: true });
    const o = w.objectives[0];
    w.objectives.length = 0;
    // 1 (the member behind) - 0 - 2 along the south
    w.objectives.push({ ...o, id: 'a', pos: { x: 1400, z: 1500 }, owner: 0, progress: {} }, { ...o, id: 'b', pos: { x: 2300, z: 1500 }, owner: 2, progress: {} });
    army(0, 20, { x: 1500, z: 1500 }); army(1, 40, { x: 300, z: 2600 }); army(2, 10, { x: 2300, z: 1500 }); know();
    enter(w.pacts!, R, [0, 1], 2, 1, w.time);
    applyTable(w);
    for (const f of w.factions) { lookSectors(w, f); w.tick += w.tickHz; lookSectors(w, f); }
    const f = w.factions[1];
    expect(sectorsOf(f)).toHaveLength(0);
    thinkGroups(w, f);
    const i = forceInput(w, f);
    expect(i.options.map((x) => x.id)).toContain(2);
    expect(i.options.find((x) => x.id === 2)!.enemy).toBeGreaterThan(0);
    w.pacts!.pact = null;
    expect(forceInput(w, f).options).toEqual([]);
  });
});

describe('a member whose own line meets only a side outside the pact', () => {
  it('works from its ally\'s line too, against the common enemy', () => {
    war(4, { spectate: true });
    const o = w.objectives[0];
    w.objectives.length = 0;
    // in the north 0 against 2; far in the south 1 against 3, whom the pact lets be
    w.objectives.push({ ...o, id: 'a', pos: { x: 1400, z: 300 }, owner: 0, progress: {} }, { ...o, id: 'b', pos: { x: 2300, z: 300 }, owner: 2, progress: {} },
      { ...o, id: 'c', pos: { x: 1400, z: 2800 }, owner: 1, progress: {} }, { ...o, id: 'd', pos: { x: 2300, z: 2800 }, owner: 3, progress: {} });
    army(0, 20, { x: 1500, z: 300 }); army(1, 40, { x: 1300, z: 2700 }); army(2, 10, { x: 2300, z: 300 }); army(3, 10, { x: 2300, z: 2800 }); know();
    for (const f of w.factions) { lookSectors(w, f); w.tick += w.tickHz; lookSectors(w, f); }
    const f = w.factions[1];
    thinkGroups(w, f);
    const ids = (): number[] => forceInput(w, f).options.map((x) => x.id);
    expect(sectorsOf(f).length).toBeGreaterThan(0);
    expect(ids()).toContain(4);
    expect(ids()).not.toContain(2);
    enter(w.pacts!, R, [0, 1], 2, 1, w.time);
    applyTable(w);
    for (const x of w.factions) lookSectors(w, x);
    expect(ids()).toContain(2);
    expect(ids()).not.toContain(4);
    // (a way in, not ground of ours: nothing of it is held or counted as lost)
    const i = forceInput(w, f);
    expect(i.options.find((x) => x.id === 2)!.abroad).toBe(true);
    expect(i.stretches.filter((x) => x.id >= 0).every((x) => Math.min(x.area.a.z, x.area.b.z) > 1500)).toBe(true);
  });
});

describe('three against one', () => {
  const fall = (s: number, by: number): void => { w.factions[s].hqProgress = { [by]: 1e6 }; for (let i = 0; i < 2 * w.tickHz; i++) step(match); };
  for (const spent of [0, R.changes_max - 2]) it(`the pact that has won goes on to one winner (${spent} changes spent before)`, () => {
    war(4, { spectate: true });
    for (let s = 0; s < 3; s++) { army(s, 10); w.pacts!.sides[s].used = spent; }
    army(3, 80);
    know();
    seconds(6);
    expect(w.pacts!.pact?.members).toEqual([0, 1, 2]);
    fall(3, 0);
    expect(w.result).toBeNull();
    // nobody has to do anything for it: the notice, the way home, war of each against each
    expect(w.pacts!.pact === null || w.pacts!.pact.notice?.reason === 'out').toBe(true);
    seconds(R.notice_s + 5);
    for (const [a, b] of [[0, 1], [1, 2], [0, 2]]) expect(w.isHostile(a, b)).toBe(true);
    expect(w.pacts!.sides[0].used).toBe(spent + 1);
    fall(1, 0);
    expect(w.result).toBeNull();
    // (two are left: no pact between them, however weak the one is)
    know(); seconds(2 * R.rejoin_s);
    expect(w.pacts!.pact).toBeNull();
    fall(2, 0);
    expect(w.result?.winners).toEqual([0]);
  });
});

describe('its end without a shot in the back', () => {
  it('notice, the way home, safe conduct for who is still there, then war', () => {
    pact3();
    const guest = army(0, 1, { x: 260, z: 2700 })[0];
    const host = army(1, 1, { x: 260, z: 2760 })[0];
    army(0, 60);
    know();
    seconds(data.rules.diplomacy!.pact_min_s + 6);
    const p = w.pacts!.pact!;
    expect(p.notice).not.toBeNull();
    expect(w.isHostile(0, 1)).toBe(false); // (the fire is still held ...)
    expect(w.opposes(0, 1)).toBe(true); // (... and the line already counts him)
    expect(w.sharesSight(0, 1)).toBe(false);
    expect(guest.manual?.type).toBe('move');
    // he does not get away in time
    seconds(data.rules.diplomacy!.notice_s + 1);
    expect(w.isHostile(0, 1)).toBe(true);
    expect(canEngage(w, host, host.primary!, guest)).not.toBeNull();
    expect(canEngage(w, guest, guest.primary!, host)).not.toBeNull();
    const hp = guest.hp;
    applyDamage(w, guest, 50, 1, 'mine');
    expect(guest.hp).toBe(hp);
    applyDamage(w, guest, 50, 2, 'mine');
    expect(guest.hp).toBeLessThan(hp);
    // off his ground, and at the latest when the time is out, he is an enemy like any other
    guest.pos.x = 220; guest.pos.z = 400;
    seconds(1);
    expect(guest.passOf).toBeUndefined();
    applyDamage(w, guest, 5, 1, 'mine');
    expect(guest.hp).toBeLessThan(hp - 5);
  });
  it('the war comes when all are home, never at once: its hour is told ahead', () => {
    pact3();
    army(0, 60);
    know();
    seconds(R.pact_min_s + 6);
    const n = w.pacts!.pact!.notice!;
    const at = n.at;
    expect(n.warAt).toBeUndefined();
    seconds(Math.ceil(at + R.notice_min_s - R.war_in_s - w.time)); // (nobody is on the other's ground)
    expect(n.warAt).toBe(w.time + R.war_in_s);
    expect(w.log.some((l) => l.key === 'log.pactSoon')).toBe(true);
    seconds(R.war_in_s - 1);
    expect(w.isHostile(0, 1)).toBe(false);
    seconds(1);
    expect(w.isHostile(0, 1)).toBe(true);
    expect(w.time - at).toBeGreaterThanOrEqual(R.notice_min_s);
  });
  it('the way home leads to ground that hangs together with the capital, not to a town of his own in the middle of the other\'s', () => {
    pact3();
    const o = w.objectives[0];
    const put = (id: string, x: number, z: number, owner: number): void => { w.objectives.push({ ...o, id, pos: { x, z }, owner, progress: {} }); };
    put('mid', 200, 1100, 0);
    put('mid', 200, 1900, 1);
    put('mid', 1000, 2800, 0); // (his, behind the other's line)
    put('mid', 1000, 1900, 1);
    put('mid', 1800, 2800, 1);
    put('mid', 1000, 2300, 1);
    const [lost] = army(0, 1, { x: 440, z: 2760 });
    const [held] = army(0, 1, { x: 1010, z: 2790 });
    army(0, 60);
    know();
    seconds(R.pact_min_s + 6);
    expect(w.pacts!.pact!.notice).not.toBeNull();
    expect(groundOf(w, lost.pos)).toBe(1);
    expect(lost.manual).toMatchObject({ type: 'move', dest: { x: 200, z: 1100 }, home: true });
    expect(held.manual).toBeNull(); // (who holds a town of his own stands on his own ground)
    // off it he is his group's again, if that has something for him on his own side (else it would lead him straight back)
    thinkGroups(w, w.factions[0]);
    const g = groupOf(w, lost)!;
    const task = (z: number, byPlayer = false): void => { g.task = { ...g.task, id: 1, kind: 'hold', area: { a: { x: 100, z }, b: { x: 300, z }, depthM: 60 }, facing: 0, level: 1, byPlayer, revision: 1 } as unknown as typeof g.task; };
    const at = { ...lost.pos };
    lost.pos.x = 200; lost.pos.z = 1300;
    task(1900); seconds(1);
    expect(lost.manual).not.toBeNull();
    task(1200); seconds(1);
    expect(lost.manual).toBeNull();
    // the player's word to the group goes before the way home
    lost.pos.x = at.x; lost.pos.z = at.z;
    seconds(1);
    expect(lost.manual).toMatchObject({ home: true });
    task(1900, true); seconds(1);
    expect(lost.manual).toBeNull();
  });
  it('the player\'s men go home too, also when he commands himself; only whom he has sent stays his', () => {
    pact3();
    (w.factions[0] as { isPlayer: boolean }).isPlayer = true;
    w.factions[0].autoCommand = false;
    const [idle, sent] = army(0, 2, { x: 260, z: 2700 });
    army(0, 60);
    know();
    sent.manual = { type: 'hold', pos: { ...sent.pos } };
    seconds(R.pact_min_s + 6);
    expect(w.pacts!.pact!.notice).not.toBeNull();
    expect(idle.manual).toMatchObject({ type: 'move', home: true });
    expect(sent.manual).toEqual({ type: 'hold', pos: { ...sent.pos } });
    // safe conduct is for who leaves, not for who stands there
    seconds(R.notice_s);
    expect(w.isHostile(0, 1)).toBe(true);
    expect(idle.passOf).toBe(1);
    expect(sent.passOf).toBeUndefined();
    idle.manual = { type: 'move', dest: { ...HQ[0] }, arrivedAt: null, hold: true }; // (he leads him out himself)
    seconds(1);
    expect(idle.passOf).toBe(1);
    idle.manual = { type: 'hold', pos: { ...idle.pos } };
    seconds(1);
    expect(idle.passOf).toBeUndefined();
  });
  it('a free town on the partner\'s side is no goal of the plan until the war', () => {
    pact3();
    const o = w.objectives[0];
    w.objectives.push({ ...o, id: 'mid', pos: { x: 200, z: 1900 }, owner: 1, progress: {} }, { ...o, id: 'mid', pos: { x: 200, z: 1100 }, owner: 0, progress: {} }, { ...o, id: 'mid', pos: { x: 500, z: 2000 }, owner: -1, progress: {} });
    const goes = (): boolean => forceInput(w, w.factions[0]).takes!.some((t) => t.id === w.objectives.length);
    thinkGroups(w, w.factions[0]);
    expect(goes()).toBe(true);
    w.pacts!.pact!.notice = { at: w.time, reason: 'left', by: 1 };
    expect(goes()).toBe(false);
  });
  it('an attack that starts from the partner\'s side is called off', () => {
    pact3();
    const from = { entry: { x: 260, z: 2500 }, axis: [{ x: 260, z: 2700 }, { x: 2000, z: 2500 }] };
    const own = { entry: { x: 260, z: 500 }, axis: [{ x: 260, z: 300 }, { x: 2000, z: 500 }] };
    expect(startsAbroad(w, 0, from)).toBe(false); // (allies lend their ground)
    w.pacts!.pact!.notice = { at: w.time, reason: 'left', by: 1 };
    expect(startsAbroad(w, 0, from)).toBe(true);
    expect(startsAbroad(w, 1, from)).toBe(false);
    expect(startsAbroad(w, 0, own)).toBe(false);
  });
  it('when a member is out of the war in the notice, who was on his way home is his group\'s again', () => {
    pact3();
    const guest = army(0, 1, { x: 260, z: 2700 })[0];
    army(0, 60); know();
    seconds(R.pact_min_s + 6);
    expect(guest.manual).toMatchObject({ home: true });
    w.factions[1].alive = false;
    seconds(1);
    expect(w.pacts!.pact).toBeNull();
    expect(guest.manual).toBeNull();
  });
  it('nobody stays under it for ever', () => {
    pact3();
    const guest = army(0, 1, { x: 260, z: 2700 })[0];
    army(0, 60);
    know();
    seconds(data.rules.diplomacy!.pact_min_s + R.notice_s + R.pass_s + 20);
    expect(guest.passOf).toBeUndefined();
    expect(w.isHostile(0, 1)).toBe(true);
  });
});

describe('the player', () => {
  const say = (act: 'ask' | 'accept' | 'refuse' | 'end', to?: number) => applyPact(match, w.factions[0], { type: 'pact', act, to });
  const weak = (auto: boolean): void => { war(3); w.factions[0].autoCommand = auto; army(0, 20); army(1, 20); army(2, 40); know(); };
  it('with his HQ in command is told first: his silence is a yes', () => {
    weak(true); seconds(6);
    expect(w.pacts!.pact).toBeNull();
    expect(w.pacts!.offer?.to).toBe(0);
    seconds(R.answer_s + 1);
    expect(w.pacts!.pact?.members).toEqual([0, 1]);
  });
  it('and can say no to it: he is not asked again for the same', () => {
    weak(true); seconds(6);
    expect(say('refuse')).toEqual({ ok: true });
    seconds(R.answer_s + 60);
    expect(w.pacts!.pact).toBeNull();
    expect(w.pacts!.offer).toBeNull();
  });
  it('his silence makes no pact whose reason has gone while he was asked', () => {
    weak(true); seconds(6);
    for (const u of w.unitsOf(2).slice(0, 30)) u.hp = 0;
    know();
    seconds(R.answer_s + 1);
    expect(w.pacts!.pact).toBeNull();
    expect(w.pacts!.offer).toBeNull();
  });
  it('in command himself he is asked; no answer is no, and he is not asked again for the same', () => {
    weak(false); seconds(6);
    expect(w.pacts!.pact).toBeNull();
    expect(w.pacts!.offer?.to).toBe(0);
    seconds(data.rules.diplomacy!.answer_s + 60);
    expect(w.pacts!.pact).toBeNull();
    expect(w.pacts!.offer).toBeNull();
  });
  it('a yes makes it; its end is held by the same limit as everybody\'s', () => {
    weak(false); seconds(6);
    expect(say('accept')).toEqual({ ok: true });
    expect(w.isHostile(0, 1)).toBe(false);
    expect(say('end')).toEqual({ ok: false, reason: 'PACT_LIMIT' });
    seconds(data.rules.diplomacy!.pact_min_s);
    expect(say('end')).toEqual({ ok: true });
  });
  it('may ask by himself: who sees no reason says so', () => {
    weak(false);
    expect(say('ask', 1)).toEqual({ ok: true });
    war(3); w.factions[0].autoCommand = false; army(0, 40); army(1, 20); army(2, 20); know();
    expect(say('ask', 1)).toEqual({ ok: false, reason: 'PACT_NO_REASON' });
    expect(say('accept')).toEqual({ ok: false, reason: 'PACT_NONE' });
  });
  it('is warned when he is the strong one', () => {
    war(3); army(0, 28); army(1, 20); army(2, 20); w.objectives[0].owner = 0; know();
    w.tick = 100 * w.tickHz; // (nobody has the right to a change yet)
    seconds(6);
    expect(w.pacts!.pact).toBeNull();
    expect(w.log.some((l) => l.key === 'log.pactWarn' && l.faction === 0)).toBe(true);
  });
});

/** A fault of 2v2 before there were pacts: an ally on the same place counted as an opponent. */
describe('allies on one place (2v2 too)', () => {
  beforeEach(() => { war(4, { teams: '2v2' }); });
  const mid = { x: 1990, z: 1490 };
  it('do not stop each other: the one who has got further takes it', () => {
    const o = w.objectives[0];
    o.owner = -1; o.progress = { 2: 3 };
    army(0, 2, mid); army(2, 2, mid);
    for (let i = 0; i < 60 && o.owner < 0; i++) updateObjective(w, o, 1);
    expect(o.owner).toBe(2);
  });
  it('an enemy still does', () => {
    const o = w.objectives[0];
    o.owner = -1; o.progress = {};
    army(0, 2, mid); army(1, 2, mid); army(2, 2, mid);
    for (let i = 0; i < 60; i++) updateObjective(w, o, 1);
    expect(o.owner).toBe(-1);
    expect(o.contested).toBe(true);
  });
  it('and two of them take a capital together', () => {
    army(0, 2, HQ[1]); army(2, 2, HQ[1]);
    for (let i = 0; i < 10; i++) updateHq(w, w.factions[1], 1);
    expect(w.factions[1].hqProgress[0]).toBe(10);
  });
});
