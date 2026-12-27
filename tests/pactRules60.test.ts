import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import {
  createPacts, endReason, enter, enterBlock, groupKey, leave, leaveBlock, mayAsk, pairKey, proposals, refuse, sidesOut, spares, toWar,
  type DiplomacyRules, type PactState,
} from '../src/sim/pactRules';
import { armyGuess, type ArmyTally } from '../src/sim/armyWorth';
import { Rng } from '../src/sim/rng';

/** 6.0 pacts: the balance of power that makes and ends them, and the hard limit on how often (docs/V6_DESIGN.md §10). */
const R: DiplomacyRules = loadGameData().rules.diplomacy!;
const all = (n: number): boolean[] => Array.from({ length: n }, () => true);
/** Everybody knows the same. */
const known = (w: number[]): number[][] => w.map(() => w);

describe('why a pact is made', () => {
  const ask = (w: number[], st = createPacts(w.length), judges = all(w.length)) => proposals(st, R, () => w, all(w.length), judges);
  it('the two weak ones against the one who could beat each of them', () => {
    expect(ask([100, 100, 180])[0]).toMatchObject({ members: [0, 1], against: 2 });
    expect(ask([100, 100, 140])).toEqual([]);
    expect(ask([100, 150, 180])).toEqual([]); // (the second can stand by himself)
  });
  it('the strong one is never in it, and the weak never unite against a weak one', () => {
    for (const p of ask([100, 90, 80, 300])) { expect(p.members).not.toContain(3); expect(p.against).toBe(3); }
  });
  it('of four: no more than are needed to match him, the weakest first; all of them when even that is not enough', () => {
    expect(ask([100, 90, 80, 165])[0].members).toEqual([1, 2]);
    expect(ask([100, 90, 80, 175])[0].members).toEqual([0, 2]);
    expect(ask([100, 90, 80, 200])[0].members).toEqual([0, 1, 2]);
    expect(ask([100, 100, 100, 400])[0].members).toEqual([0, 1, 2]);
    expect(ask([100, 100, 180, 200])[0].members).toEqual([0, 1]); // (the third can stand by himself)
  });
  it('whom the limits keep out is left out, the others unite all the same', () => {
    const st = createPacts(4);
    st.sides[1].used = R.changes_max;
    const can = ask([100, 90, 80, 200], st).filter((p) => !enterBlock(st, R, p.members, 400));
    expect(can.map((p) => p.members)).toEqual([[0, 2]]);
  });
  it('also against one whom even all together cannot stop: there it is needed most', () => {
    expect(ask([100, 100, 900])[0]).toMatchObject({ members: [0, 1], against: 2 });
  });
  it('who would join tell each other what they know: a guess at the partner that is too high forbids nothing', () => {
    // (each alone takes the other for as strong as the strong one)
    const see = (eyes: readonly number[]): number[] => [eyes.includes(0) ? 100 : 170, eyes.includes(1) ? 100 : 170, 180];
    expect(proposals(createPacts(3), R, see, all(3), all(3))).toHaveLength(1);
    expect(proposals(createPacts(3), R, see, all(3), [true, false, true])).toEqual([]); // (the second is a player: his strength is only guessed)
  });
  it('the third is taken in when he is in danger too and the members are no match for the strong one', () => {
    const st = createPacts(4);
    enter(st, R, [0, 1], 3, 1, 400);
    expect(ask([100, 100, 100, 210], st)[0].members).toEqual([0, 1, 2]);
    expect(ask([120, 80, 100, 210], st)[0].members).toEqual([0, 1, 2]);
    expect(ask([100, 100, 150, 210], st)).toEqual([]); // (he can stand by himself)
    expect(ask([100, 100, 100, 190], st)).toEqual([]); // (the two are a match for the strong one)
  });
  it('who is outside and not the strong one is let be, but for what he took from a member', () => {
    const w = { pacts: createPacts(4) };
    expect(spares(w, 0, 2)).toBe(false);
    enter(w.pacts, R, [0, 1], 3, 1, 400);
    w.pacts.pact!.places = [undefined, 1];
    expect([spares(w, 0, 2), spares(w, 0, 3), spares(w, 0, 1), spares(w, 2, 0)]).toEqual([true, false, false, false]);
    expect([spares(w, 0, 2, 0), spares(w, 0, 2, 1)]).toEqual([true, false]);
    leave(w.pacts, R, 'balance', 0, 1000);
    expect(spares(w, 0, 2)).toBe(false);
  });
  it('two sides alone never', () => {
    expect(proposals(createPacts(3), R, () => [100, 100, 300], [true, true, false], all(3))).toEqual([]);
  });
});

describe('what army another side can have', () => {
  const t: ArmyTally = { start: [100, 100, 100], means: [1000, 1000, 2000], dead: [[0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0]] };
  it('what his means allow at our own share of ours, less the dead we know of, never less than what we see', () => {
    // we made 400 of 1000: he can have made 800 of 2000
    expect(armyGuess(t, { sides: [0], standing: 500, worth: 500 }, 2, 0, 0)).toBeCloseTo(900);
    t.dead[2][0b101] = 300; // (side 0 saw them fall)
    t.dead[2][0b110] = 50; // (side 1 saw these)
    expect(armyGuess(t, { sides: [0], standing: 500, worth: 500 }, 2, 0, 0)).toBeCloseTo(600);
    expect(armyGuess(t, { sides: [0, 1], standing: 1000, worth: 1000 }, 2, 0, 0)).toBeCloseTo(550); // (allies tell each other)
    expect(armyGuess(t, { sides: [0], standing: 500, worth: 500 }, 2, 700, 700)).toBe(700);
    expect(armyGuess(t, { sides: [0], standing: 500, worth: 250 }, 2, 0, 0)).toBeCloseTo(300);
    expect(armyGuess(t, { sides: [0], standing: 500, worth: 500 }, 2, 50, 200)).toBeCloseTo(450); // (the battered ones at the front say nothing of the rest)
    t.dead[0][0b001] = 200; // (ours fell too: we had raised more)
    expect(armyGuess(t, { sides: [0], standing: 500, worth: 500 }, 2, 0, 0)).toBeCloseTo(1000);
  });
});

describe('when its reason is gone', () => {
  const st = createPacts(3);
  enter(st, R, [0, 1], 2, 1, 400);
  const end = (w: number[]) => endReason(st, R, known(w), all(3))?.reason ?? null;
  it('not as soon as the condition for making it no longer holds, but with a margin', () => {
    expect(end([100, 100, 125])).toBeNull();
    expect(end([100, 100, 121])).toBeNull();
    expect(end([100, 100, 118])).toBe('balance');
    expect(end([100, 60, 118])).toBeNull(); // (one of them is still in danger)
  });
  it('or when a member has himself become the strongest', () => {
    expect(end([190, 60, 180])).toBeNull();
    expect(end([230, 60, 180])).toBe('grown');
  });
});

describe('a pact against one who beats all the others together', () => {
  for (const n of [2, 3]) it(`stands with ${n} members look after look, and ends when he no longer beats them one by one`, () => {
    const members = Array.from({ length: n }, (_, i) => i);
    const st = createPacts(n + 1);
    const worth = (s: number): number[][] => known([...members.map(() => 100), s]);
    const p = proposals(st, R, () => worth(900)[0], all(n + 1), all(n + 1))[0];
    expect(p).toMatchObject({ members, against: n });
    expect(enter(st, R, p.members, p.against, p.ratio, 400)).toBe(true);
    for (const s of [900, 2000, 900, 400, 200, 130]) for (let k = 0; k < 50; k++) {
      expect(endReason(st, R, worth(s), all(n + 1))).toBeNull();
      expect(proposals(st, R, () => worth(s)[0], all(n + 1), all(n + 1))).toEqual([]);
    }
    expect(endReason(st, R, worth(103), all(n + 1))?.reason).toBe('balance');
  });
  it('does not turn against another: he ends it by growing weak, whoever is strong by then, and is never taken in', () => {
    const st = createPacts(4);
    enter(st, R, [0, 1], 2, 1, 400);
    expect(endReason(st, R, known([100, 100, 90, 200]), all(4))?.reason).toBe('balance');
    expect(proposals(st, R, () => [100, 100, 90, 200], all(4), all(4))).toEqual([]);
  });
  it('with three members it stands while one of them is still in danger', () => {
    const st = createPacts(4);
    enter(st, R, [0, 1, 2], 3, 1, 400);
    expect(endReason(st, R, known([200, 200, 100, 200]), all(4))).toBeNull();
    expect(endReason(st, R, known([200, 200, 195, 200]), all(4))?.reason).toBe('balance');
  });
  it('and when he is out, the notice begins by itself and costs nothing', () => {
    const st = createPacts(4);
    enter(st, R, [0, 1, 2], 3, 3, 400);
    sidesOut(st, [true, true, true, false], 405);
    expect(st.pact!.notice).toMatchObject({ at: 405, reason: 'out' });
    expect(st.sides.map((s) => s.used)).toEqual([1, 1, 1, 0]);
  });
});

describe('the hard limit', () => {
  it('no change before the right to it is earned, none earlier than pact_min_s, no rejoining before rejoin_s', () => {
    const st = createPacts(3);
    expect(enter(st, R, [0, 1], 2, 1, R.change_every_s - 1)).toBe(false);
    expect(st.pact).toBeNull();
    expect(enter(st, R, [0, 1], 2, 1, 1000)).toBe(true);
    expect(leaveBlock(st, R, 1000 + R.pact_min_s - 1)).toBe('min_time');
    expect(leave(st, R, 'left', 0, 1000 + R.pact_min_s)).toBe(true);
    toWar(st, 1400);
    expect(enterBlock(st, R, [0, 1], 1400 + R.rejoin_s - 1)).toBe('rejoin');
    expect(enterBlock(st, R, [0, 1], 1400 + R.rejoin_s)).toBeNull();
  });
  it('leaving one pact and entering another at once costs both rights', () => {
    const st = createPacts(4);
    enter(st, R, [0, 1], 3, 1, 1000);
    leave(st, R, 'left', 0, 1600);
    toWar(st, 1600);
    expect(enter(st, R, [0, 2], 3, 1, 1600)).toBe(true);
    toWar(Object.assign(st, { pact: { ...st.pact!, notice: { at: 1600, reason: 'left', by: 0 } } }), 1600);
    expect(enterBlock(st, R, [0, 3], 1600)).not.toBeNull();
  });
  it('a side out of the war ends it for nothing', () => {
    const st = createPacts(3);
    enter(st, R, [0, 1], 2, 1, 1000);
    sidesOut(st, [true, true, false], 1010);
    expect(st.pact!.notice!.reason).toBe('out');
    expect(st.sides.map((s) => s.used)).toEqual([1, 1, 0]);
    sidesOut(st, [true, false, false], 1020);
    expect(st.pact).toBeNull();
  });
  it('a refused offer comes again only when the danger has grown, or is another', () => {
    const st = createPacts(3);
    const p = { members: [0, 1], against: 2, ratio: 1 };
    const w = (his: number): number[][] => known([100, 100, his, his]);
    refuse(st, 2, 0, w(200));
    expect(mayAsk(st, R, p, w(200))).toBe(false);
    expect(mayAsk(st, R, p, w(230))).toBe(false);
    expect(mayAsk(st, R, p, w(240))).toBe(true);
    expect(mayAsk(st, R, { ...p, against: 3 }, w(200))).toBe(true);
    // (nor in another company, however weak or strong; the others may without him)
    for (const ratio of [0.5, 2]) expect(mayAsk(st, R, { members: [0, 1, 3], against: 2, ratio }, w(200))).toBe(false);
    expect(mayAsk(st, R, { members: [1, 3], against: 2, ratio: 1 }, w(200))).toBe(true);
  });

  it('no war can exceed it: whatever the balance does and whoever asks, over 10 000 looks', () => {
    const rng = new Rng(7);
    let changes = 0;
    let looks = 0;
    for (let war = 0; looks < 10000; war++) {
      const n = 3 + (war % 2);
      const st: PactState = createPacts(n);
      const alive = all(n);
      const worth = known(Array.from({ length: n }, () => 100));
      const log: { t: number; kind: string; sides: number[] }[] = [];
      const wars: { pair: string; t: number }[] = [];
      let made = 0;
      for (let t = 0; t < 7200; t += 5, looks++) {
        for (let s = 0; s < n; s++) worth[0][s] = 20 + rng.next() * 400; // (mad: a new world at every look)
        if (rng.next() < 0.0003) { const s = Math.floor(rng.next() * n); if (alive.filter(Boolean).length > 1) alive[s] = false; }
        const key = st.pact ? groupKey(st.pact.members) : '';
        sidesOut(st, alive, t);
        if (st.pact && groupKey(st.pact.members) !== key) made = made || t;
        if (st.pact?.notice) {
          if (rng.next() < 0.3) { for (const a of st.pact.members) for (const b of st.pact.members) if (a < b) wars.push({ pair: pairKey(a, b), t }); toWar(st, t); }
        } else {
          const e = endReason(st, R, worth, all(n));
          const had = st.pact ? [...st.pact.members] : [];
          if ((e || rng.next() < 0.3) && leave(st, R, e?.reason ?? 'left', 0, t)) {
            expect(t - made).toBeGreaterThanOrEqual(R.pact_min_s);
            log.push({ t, kind: 'leave', sides: had });
          } else for (const p of rng.next() < 0.5 ? proposals(st, R, () => worth[0], alive, all(n)) : [{ members: [0, 1 + Math.floor(rng.next() * (n - 1))], against: -1, ratio: 1 }]) {
            if (!enter(st, R, p.members, p.against, p.ratio, t)) continue;
            for (const a of p.members) for (const b of p.members) {
              const last = wars.filter((x) => x.pair === pairKey(a, b)).pop();
              if (a < b && last && !(had.includes(a) && had.includes(b))) expect(t - last.t).toBeGreaterThanOrEqual(R.rejoin_s);
            }
            log.push({ t, kind: 'enter', sides: [...p.members] });
            made = t;
            break;
          }
        }
        if (st.pact) expect(st.pact.members.length).toBeGreaterThan(1);
      }
      for (let s = 0; s < n; s++) {
        const mine = log.filter((x) => x.sides.includes(s));
        changes += mine.length;
        expect(mine.length).toBe(st.sides[s].used);
        expect(mine.length).toBeLessThanOrEqual(R.changes_max);
        // the right is earned: k changes within a stretch of time need k - changes_kept times change_every_s
        for (let i = 0; i < mine.length; i++) for (let j = i; j < mine.length; j++) {
          expect(j - i + 1).toBeLessThanOrEqual(R.changes_kept + (mine[j].t - mine[i].t) / R.change_every_s + 1e-6);
          expect(j + 1).toBeLessThanOrEqual(mine[j].t / R.change_every_s + 1e-6);
        }
        // nobody is caught: who is in a pact can still leave it
        if (st.pact && !st.pact.notice && st.pact.members.includes(s)) expect(st.sides[s].used).toBeLessThan(R.changes_max);
      }
    }
    expect(changes).toBeGreaterThan(20);
  });
});
