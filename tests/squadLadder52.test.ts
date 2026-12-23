import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { casemateBias } from '../src/sim/beltTactics';
import { canAssault } from '../src/sim/closeAssault';
import { blockedGroups, groupMates, groupOrder, reportContact } from '../src/sim/fireGroups';
import { moraleHpLoss, moraleSuppressionLoss } from '../src/sim/squadMorale';
import { mindOf } from '../src/sim/squadMind';
import { climb, roleOf, RUNGS } from '../src/sim/squadLadder';
import { ASSAULT, BREAK_AB, GROUP, LADDER_AB, PROTECT_AB, ROLES, STATE } from '../src/sim/squadTable';
import { noteShellBurst } from '../src/sim/shelter';
import type { Front, Objective, Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import { at, clear, openField, run, setFront, squad, tick, work } from './fixtures/firefight';

/** 5.2 infantry combat in motion: the ladder per role, fire groups, breaking and the close assault, on short scripted fights. */
const f = openField(loadGameData());
const w = f.world;
let mine: Front;

beforeEach(() => {
  clear(f);
  LADDER_AB.on = PROTECT_AB.on = BREAK_AB.on = true;
  mine = setFront(f, 0, { posture: 'assault', mode: 'push', targetPos: at(f, 90), slots: {}, advancing: true });
  setFront(f, 1, { posture: 'hold', mode: 'hold', targetPos: at(f, 0), slots: {} });
});
const put = (id: string, x: number, z = 0, owner = 0, slot = at(f, x, z)): Unit => {
  const u = squad(f, owner, id, at(f, x, z), slot);
  w.spatial.rebuild(w.aliveUnits);
  return u;
};
/** Shot at a moment ago, hard enough to matter. */
const hit = (u: Unit, by: Unit, suppression = 30): void => {
  u.suppression = suppression;
  u.lastDamagedAt = u.lastSuppressedAt = w.time;
  u.targetId = by.id;
};
const ERRANDS = ['line', 'maneuver', 'infiltrate', 'raid', 'siege'] as const;

describe('one ladder for every role', () => {
  it('has the order of the design: cover is tried before lying down in the open', () => {
    expect(RUNGS.indexOf('breakContact')).toBe(0);
    expect(RUNGS.indexOf('cover')).toBeLessThan(RUNGS.indexOf('position'));
    expect(RUNGS.indexOf('tank')).toBeLessThan(RUNGS.indexOf('position'));
  });
  for (const role of ERRANDS) {
    it(`${role}: shot at in the open with cover in reach, it runs for the cover`, () => {
      const u = put('infantry', 0);
      const foe = put('infantry', 85, 0, 1);
      u.opRole = role;
      u.opTarget = at(f, 90);
      const pit = at(f, -4, 22);
      work(f, 0, 'field_cover', pit, 0);
      tick(f);
      hit(u, foe);
      expect(climb(w, u, mine)).toBe('cover');
      expect(dist(u.dest!, pit)).toBeLessThan(6);
      expect(mindOf(u).want).toBe('bound');
    });
    it(`${role}: in contact on bare ground it stands and fires`, () => {
      const u = put('infantry', 0);
      const foe = put('infantry', 85, 0, 1);
      u.opRole = role;
      u.opTarget = at(f, 90);
      tick(f);
      hit(u, foe);
      expect(climb(w, u, mine)).toBe('position');
      expect(mindOf(u).stand).toBe(true);
    });
  }
  it('a role gives aggression only', () => {
    const u = put('infantry', 0);
    expect(roleOf(u, mine)).toBe(ROLES.line);
    mine.mode = 'hold';
    mine.posture = 'hold';
    expect(roleOf(u, mine)).toBe(ROLES.hold);
    u.opRole = 'raid';
    expect(roleOf(u, mine)).toBe(ROLES.raid);
  });
});

describe('fire groups', () => {
  it('squads in contact with one enemy form a group of at most four with its MG; the MG is the base', () => {
    const foe = put('infantry', 90, 0, 1);
    const us = [put('mg', 0, 10), ...[-50, -25, 0, 25, 50].map((z) => put('infantry', 10, z))];
    for (let i = 0; i < 3; i++) {
      for (const u of us) reportContact(w, u, foe, u.def.id !== 'mg');
      us.forEach((u) => groupOrder(w, u));
      w.tick += 21;
    }
    for (const u of us) reportContact(w, u, foe, u.def.id !== 'mg');
    const g = groupMates(w, us[0]);
    expect(g.length).toBeGreaterThan(1);
    expect(g.length).toBeLessThanOrEqual(GROUP.size);
    expect(groupOrder(w, us[0]).role).toBe('base');
    expect(us.filter((u) => groupOrder(w, u).role === 'assault').length).toBeGreaterThan(0);
  });
  it('nobody goes against an unsuppressed enemy, however long it takes; the group reports it is held up, then gives up', () => {
    const foe = put('infantry', 88, 0, 1);
    const us = [put('infantry', 0, -14), put('infantry', 0, 14)];
    let went = false;
    let reported = false;
    for (let s = 0; s < GROUP.giveUpS + 5; s++) {
      for (const u of us) reportContact(w, u, foe, true);
      foe.suppression = 0;
      went ||= us.some((u) => groupOrder(w, u).go);
      reported ||= blockedGroups(w, 0).length > 0;
      w.tick += 20;
    }
    expect(went).toBe(false);
    expect(reported).toBe(true);
    expect(us.some((u) => groupOrder(w, u).cooling)).toBe(true);
  });
});

describe('breaking and the assault', () => {
  it('a squad under heavy fire breaks at about half strength, runs, and rallies once out of it', () => {
    const u = put('infantry', 0);
    const foes = [put('infantry', 70, -12, 1), put('infantry', 70, 12, 1)];
    // Half its strength gone, with the morale such losses cost (squadMorale), and shot at now.
    u.hp = u.def.maxHp * 0.5;
    u.morale = 100 - 0.5 * moraleHpLoss(u) - 90 * moraleSuppressionLoss(u) - 8;
    hit(u, foes[0]);
    tick(f);
    expect(u.routing).toBe(true);
    tick(f);
    for (const e of foes) e.hp = 0;
    const d0 = dist(u.pos, at(f, 70));
    run(f, 6);
    expect(dist(u.pos, at(f, 70))).toBeGreaterThan(d0 + 5);
    run(f, 120, () => !u.routing);
    expect(u.routing).toBe(false);
  }, 30000);
  it('a squad that fell back a bound does not walk straight back into the same fire', () => {
    const u = put('infantry', 0, 0, 0, at(f, 90));
    for (const z of [-12, 12]) put('infantry', 70, z, 1);
    u.hp = u.def.maxHp * 0.45;
    run(f, 20, () => mindOf(u).want === 'withdraw');
    expect(mindOf(u).want).toBe('withdraw');
    run(f, 40, () => mindOf(u).want !== 'withdraw');
    const x0 = u.pos.x;
    run(f, 8);
    expect(u.pos.x).toBeLessThan(x0 + 5);
  }, 30000);
  it('goes in on a pinned defender, not on a steady one', () => {
    const u = put('infantry', 0);
    const foe = put('infantry', 25, 0, 1);
    expect(canAssault(w, u, foe)).toBe(false);
    foe.suppression = 90;
    foe.moraleState = 'pinned';
    expect(canAssault(w, u, foe)).toBe(true);
    foe.pos.x += ASSAULT.startM;
    expect(canAssault(w, u, foe)).toBe(false);
  });
  it('a pinned defender in field cover is destroyed or driven out within the time of an assault', () => {
    work(f, 1, 'field_cover', at(f, 24), Math.PI);
    const foe = put('infantry', 24, 0, 1);
    const us = [put('infantry', 0, -8, 0, at(f, 24)), put('infantry', 0, 8, 0, at(f, 24)), put('infantry', -30, 0, 0, at(f, 24))];
    const s = run(f, 40, () => foe.hp <= 0 || foe.routing, () => { if (foe.hp > 0 && w.time % 1 < 0.05) foe.suppression = Math.max(foe.suppression, 85); });
    expect(foe.hp <= 0 || foe.routing).toBe(true);
    expect(s).toBeLessThan(40);
    expect(us.filter((u) => u.hp > 0).length).toBe(3);
  }, 30000);
});

describe('a short fight is fire and manoeuvre', () => {
  it('state is kept in every squad, changes with hysteresis, and nobody stands upright in the open under fire for long', () => {
    for (const z of [-28, 0, 28]) put('infantry', -20, z, 0, at(f, 90, z));
    put('mg', -30, 14, 0, at(f, 0, 14));
    const e = [put('infantry', 90, -14, 1), put('infantry', 90, 14, 1)];
    let under = 0;
    let upright = 0;
    const last = new Map<number, { s: string; at: number }>();
    let quick = 0;
    const broke: number[] = [];
    const seen = new Set<number>();
    run(f, 45, () => e.every((x) => x.hp <= 0), () => {
      for (const u of w.aliveUnits) {
        if (u.routing && !seen.has(u.id)) { seen.add(u.id); broke.push(u.hp / u.def.maxHp); }
        if (u.def.id !== 'infantry') continue;
        const c = last.get(u.id);
        if (u.combat && c?.s !== u.combat) {
          if (c && w.time - c.at < STATE.minS[c.s as keyof typeof STATE.minS] - 0.7 && !['pinned', 'broken', 'assault', 'withdraw'].includes(u.combat)) quick++;
          last.set(u.id, { s: u.combat, at: w.time });
        }
        if (w.time - u.lastDamagedAt > 1 || u.suppression < 15) continue;
        under++;
        if (!u.moving && w.time >= (u.groundUntil ?? 0) && u.moraleState === 'normal') upright++;
      }
    });
    expect(under).toBeGreaterThan(20);
    expect(last.size).toBe(5);
    expect(broke.length).toBeGreaterThan(0);
    for (const h of broke) expect(h).toBeGreaterThan(0.25);
    expect(quick).toBe(0);
    expect(upright / Math.max(1, under)).toBeLessThan(0.15);
  }, 30000);
});

describe('works built into the line', () => {
  it('no bias for ordinary targets', () => {
    expect(casemateBias(w, put('medium_tank', 0), put('infantry', 80, 0, 1))).toBe(0);
  });
});

describe('a squad taking a place stays in its capture circle', () => {
  const place = (r: number): Objective => {
    const o = { ...w.objectives[0], id: 'test-place', owner: -1, pos: at(f, 0), radius: r } as Objective;
    (w.objectives as Objective[]).push(o);
    return o;
  };
  const drop = (): void => { (w.objectives as Objective[]).splice(w.objectives.findIndex((o) => o.id === 'test-place'), 1); };
  const kinds: ReadonlyArray<['occupy' | 'line', string]> = [['occupy', 'an occupying squad'], ['line', 'a front squad with a capture slot']];
  for (const [role, name] of kinds) {
    it(`${name}: cover outside is not taken, fire and shells do not drive it out; losing badly does`, () => {
      const o = place(40);
      try {
        const u = put('infantry', 0);
        const foe = put('infantry', 85, 0, 1);
        u.opRole = role;
        if (role === 'occupy') { u.opObjective = o.id; u.opTarget = { ...o.pos }; } else mine.targetObjective = o.id;
        work(f, 0, 'field_cover', at(f, -5, 48), 0); // 48 m off: outside the circle, within the reach of the cover search
        run(f, 25, () => false, () => {
          u.hp = Math.max(u.hp, u.def.maxHp * 0.9);
          u.morale = 100;
          if (w.tick % 60 === 0) { noteShellBurst(w, { x: u.pos.x + 15, z: u.pos.z }); hit(u, foe); }
          expect(dist(u.pos, o.pos)).toBeLessThanOrEqual(o.radius);
        });
        u.hp = u.def.maxHp * 0.45;
        for (const z of [-20, 20]) put('infantry', 80, z, 1);
        hit(u, foe);
        run(f, 30, () => dist(u.pos, o.pos) > o.radius || u.hp <= 0);
        expect(dist(u.pos, o.pos)).toBeGreaterThan(o.radius);
      } finally { drop(); }
    }, 30000);
  }
});
