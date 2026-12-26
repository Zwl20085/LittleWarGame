import type { MatchConfig, Personality, Unit } from '../../../src/sim/types';
import { personalityWeights, thinkCity } from '../../../src/sim/cityai';
import { trucksAsked } from '../../../src/sim/convoy';
import { fundSecond } from '../../../src/sim/econai';
import { groupOf, groupsHash } from '../../../src/sim/groups/battleGroups';
import { targetArmy } from '../../../src/sim/groups/groupProduction';
import { advanceProduction, canStart, pickPlace, populationCap, scheduleProduction } from '../../../src/sim/production';
import { capitalGates } from '../../../src/sim/capitalGates';
import { freeM } from '../../../src/sim/purse';
import { stockCap, stockSecond } from '../../../src/sim/settlements';
import { createMatch, step, type Match } from '../../../src/sim/sim';
import { supplyBudgetSecond } from '../../../src/sim/supplyBudget';
import { SUPPLY_ECON } from '../../../src/sim/supplyTable';
import { upgradeSecond } from '../../../src/sim/upgrades';
import { cmd, count, data, def, field, fill, fillPlan, give, lose, map, popOf, put, second, sideOf, targetTanks, units, TANKS, type Report, type Side } from './field';

/**
 * Unit production in small cells, written from the rules (docs/BALANCE_SPEC.md 2.3, 2.4) and not from the code: each
 * guards one thing a player would notice. How to run them, and the limits: docs/LABS.md, "Production cells".
 */
type Three<T> = [T, T, T];
const r0 = Math.round;
/** A game on the cells' own map, as the set-up screen starts it. */
const setUp = (o: Partial<MatchConfig>): Match => createMatch(data, { mapId: map.id as string as MatchConfig['mapId'], factions: 2, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, armyScale: 36, doctrines: ['builder', 'builder'], ...o });

/** A war between two HQs on the generated map. */
const generated = (armyScale: number, o: Partial<MatchConfig>): Match => createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale, ...o });

export const CELLS: Readonly<Record<string, (r: Report) => void>> = {
  /** 1. More munitions never give a smaller army or fewer tanks; manpower lies idle only for a cause outside the scheduler. */
  '1-income'(r) {
    const rows: { mps: number; pop: number; tanks: number }[] = [];
    let least = 1; let where = 'no idle manpower';
    for (const mps of [5, 8, 11, 14, 20, 30]) {
      const s = field(610);
      const why: Record<string, number> = {}; let idle = 0;
      for (let i = 0; i < 600; i++) {
        second(s, mps);
        if (s.f.p < 2500) continue;
        idle++;
        const c = popOf(s) + 2 > populationCap(s.w, s.f) - 3 ? 'cap full' : !pickPlace(s.w, s.f, 'barracks') ? 'no slot' : canStart(s.w, s.f, def('infantry'), true) ? 'no M' : 'M in hand kept for a dear unit';
        why[c] = (why[c] ?? 0) + 1;
      }
      rows.push({ mps, pop: popOf(s), tanks: count(s, TANKS) });
      if (idle <= 60 || why['cap full'] > idle / 2) continue;
      // (manpower idles for want of M: then the dear units may not have it all. A third at least goes to what manpower can use.)
      let cheap = 0;
      let all = 0;
      for (const [k, n] of Object.entries(s.made)) { const d = def(k.replace('*', '')); all += n * d.costM; if (d.costM < 100) cheap += n * d.costM; }
      if (cheap / Math.max(1, all) < least) {
        least = cheap / Math.max(1, all);
        where = `at ${mps}/s: P idle ${idle} s (${Object.entries(why).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(', ')}), P left ${r0(s.f.p)}`;
      }
    }
    let dPop = 0; let dTank = 0; let topP = 0; let topT = 0;
    for (const x of rows) {
      dPop = Math.max(dPop, 1 - x.pop / Math.max(1, topP));
      dTank = Math.max(dTank, topT - x.tanks);
      topP = Math.max(topP, x.pop);
      topT = Math.max(topT, x.tanks);
    }
    r.info(`M/s:pop/tanks ${rows.map((x) => `${x.mps}:${x.pop}/${x.tanks}`).join(' ')}`);
    // (what a poor side fields: manpower that lies idle beside an army half its size is a fault, however even the rise)
    const least3 = [[5, 330], [8, 420], [11, 500]].map(([mps, n]) => ({ mps, n, pop: rows.find((x) => x.mps === mps)!.pop }));
    r.check(`poor sides stand ${least3.map((x) => `${x.pop} (>=${x.n})`).join(', ')}`, least3.every((x) => x.pop >= x.n));
    r.check(`largest fall of pop ${r0(dPop * 100)}% (<=5%)`, dPop <= 0.05);
    r.check(`of tanks ${dTank} (<=1)`, dTank <= 1);
    r.check(`${where}; units under 100 M got ${r0(least * 100)}% of the M (>=33 while P idles)`, least >= 0.33);
  },
  /** 2. An army at its cap: losses are made good and the tanks come; a quiet war fills the cap with the army that was planned. */
  '2-cap-losses'(r) {
    for (const [rate, need] of [[20, 0.35], [50, 0.6]] as const) {
      const s = field(700); fill(s, 1, true); s.f.p = 5000; s.f.m = 2000;
      let owed = 0; let used = 0; let k = 0;
      for (let i = 0; i < 600; i++) {
        owed += rate / 60;
        while (owed > 0) { const us = units(s); const u = us[(k++ * 7919) % us.length]; owed -= u.def.population; lose(s, [u]); }
        second(s, 15); used += popOf(s) / populationCap(s.w, s.f) / 600;
      }
      r.check(`loss ${rate} pop/min: cap used ${r0(used * 100)}% (>=90)`, used >= 0.9);
      const share = count(s, TANKS) / targetTanks(s);
      r.check(`tanks 0 -> ${r0(share * 100)}% of plan (>=${need * 100})`, share >= need);
    }
    const s = field(60); s.f.p = 8000; s.f.m = 5000;
    for (let i = 0; i < 1000; i++) second(s, 15);
    const used = popOf(s) / populationCap(s.w, s.f); const share = count(s, TANKS) / targetTanks(s);
    r.check(`quiet, 1000 s: cap ${r0(used * 100)}% (>=95)`, used >= 0.95);
    r.check(`tanks ${r0(share * 100)}% of plan (>=60)`, share >= 0.6);
  },
  /** 3. The steward goes to the share that is short, from every corner, and keeps the locks. Through the game's own second. */
  '3-steward'(r) {
    const run = (alloc: Three<number>, p: number, m: number, locks: Three<boolean> = [false, false, false], secs = 240): number[] => {
      const s = field(700); s.f.alloc = [...alloc]; s.f.locks = [...locks]; fill(s, 0.1);
      s.w.factions[1].autoEconomy = false; s.w.factions[1].paused = Object.fromEntries(data.unitOrder.map((id: string) => [id, true]));
      for (let i = 0; i < secs * s.w.tickHz; i++) {
        if (i % s.w.tickHz === 0) { s.f.p = p; s.f.m = m; for (const x of s.w.places) x.stock = 1e5; }
        step(s.match);
        s.w.fx.length = 0;
        if (i % s.w.tickHz === 1) s.f.orders = []; /* (the need stays: nothing it buys arrives) */
      }
      return s.f.alloc;
    };
    const t = (a: number[]): string => a.map((x) => r0(x * 100)).join('/');
    const a = run([0.7, 0.15, 0.15], 9000, 50);
    r.check(`much P little M: 70/15/15 -> ${t(a)} (M>=50)`, a[1] >= 0.5);
    const b = run([0.15, 0.7, 0.15], 50, 9000);
    r.check(`little P much M: 15/70/15 -> ${t(b)} (P>=50)`, b[0] >= 0.5);
    const cs = ([[0.7, 0.15, 0.15], [0.15, 0.7, 0.15], [0.15, 0.15, 0.7]] as Three<number>[]).map((x) => run(x, 400, 200));
    const spread = Math.max(...[0, 1, 2].map((i) => Math.max(...cs.map((c) => c[i])) - Math.min(...cs.map((c) => c[i]))));
    r.check(`both short, from the corners: ${cs.map(t).join(' ')} apart ${r0(spread * 100)} (<=15)`, spread <= 0.15);
    const l = run([0.7, 0.15, 0.15], 9000, 50, [true, false, false], 60);
    r.check(`P locked: ${t(l)} (P=70)`, Math.abs(l[0] - 0.7) < 1e-6);
  },
  /**
   * 3. The opening: a big stock is spent in two minutes, and the towns just taken have no shells. Labour that the M cannot
   * pay supply for moves nothing (settlements.stockSecond), and manpower is raised before it is gone, not after.
   */
  '3b-opening'(r) {
    const run = (hold?: Three<number>): { idle: number; pAt90: number; pop: number; tanks: number; paid: number } => {
      const s = field(0);
      const { w, f } = s;
      const e = w.data.rules.economy;
      f.p = e.starting_p;
      f.m = e.starting_m;
      if (hold) { f.alloc = [...hold]; f.locks = [true, true, true]; }
      w.factions[1].paused = Object.fromEntries(data.unitOrder.map((id) => [id, true]));
      for (const p of w.places) p.stock = p.capitalOf >= 0 ? stockCap(w, p) * 0.6 : 0;
      for (let i = 0; i < 130; i++) w.spawnUnit(0, i % 8 === 0 ? 'mg' : i % 8 === 1 ? 'at_gun' : 'infantry', { x: 850 + (i % 20) * 10, z: 640 + Math.floor(i / 20) * 16 }).ammo = 0.9;
      let idle = 0;
      let pAt90 = 0;
      for (let i = 1; i <= 300 * w.tickHz; i++) {
        step(s.match);
        w.fx.length = 0;
        if (i % w.tickHz) continue;
        const payable = (SUPPLY_ECON.paidShareOfIncome * f.incomeM) / SUPPLY_ECON.mPerSp / e.logistics_per_allocation;
        idle += Math.max(0, f.alloc[2] - Math.max(e.auto_min_allocation, payable)) / 300;
        if (i === 90 * w.tickHz) pAt90 = f.alloc[0];
      }
      return { idle, pAt90, pop: popOf(s), tanks: count(s, TANKS), paid: f.supplyPaid ?? 0 };
    };
    const a = run();
    const b = run([0.5, 0.35, 0.15]);
    r.check(`labour in logistics the M cannot pay supply for: ${(a.idle * 100).toFixed(1)} points, mean of 300 s (<=3)`, a.idle <= 0.03);
    r.check(`mobilised at 90 s, 20 s before the P is gone: ${r0(a.pAt90 * 100)}% (>=35, the default)`, a.pAt90 >= 0.35 - 1e-6);
    r.check(`army at 300 s ${a.pop}/${a.tanks} tanks, held at 50/35/15 ${b.pop}/${b.tanks}: ${r0((a.pop / b.pop) * 100)}% (>=95)`, a.pop >= b.pop * 0.95);
    r.info(`M paid for supply ${r0(a.paid)}, held ${r0(b.paid)}`);
  },
  /** 3c. The opening: slots do not wait for types that are locked, and the tanks have their room when they unlock. */
  '3c-opening-slots'(r) {
    const s = field(0);
    const e = s.w.data.rules.economy;
    s.f.p = e.starting_p;
    s.f.m = e.starting_m;
    put(s, 'infantry', 144); put(s, 'engineer', 14);
    s.f.truckNeed = 6;
    for (let i = 0; i < 20; i++) second(s, 25);
    const mg = count(s, ['mg']);
    const want = targetArmy(s.w, s.f).get('mg')!;
    r.check(`MGs at 20 s ${mg} of ${want.toFixed(0)} (>=90%)`, mg >= want * 0.9 - 1);
    for (let i = 20; i < 600; i++) second(s, 25);
    const t = count(s, TANKS);
    r.check(`tanks at 600 s ${t} of ${targetTanks(s).toFixed(0)} (>=60%)`, t >= targetTanks(s) * 0.6);
  },
  /** 4. The player's own order comes first, for money and for room; it can be taken back; the staff does not go before it. */
  '4-manual'(r) {
    const wait = (s: Side, secs: number, each: () => void, mps: number): number => {
      for (let i = 1; i <= secs; i++) { each(); second(s, mps); if (s.made['heavy_tank*']) return i; }
      return Infinity;
    };
    for (const mps of [5, 10]) {
      const s = field(700, 0, true); fill(s, 0.5); s.f.m = 50; cmd(s, { type: 'queueUnit', unitId: 'heavy_tank' });
      const t = wait(s, 400, () => {}, mps); const lim = r0(((360 - 50) / mps) * 1.5);
      r.check(`${mps} M/s: starts after ${t} s (<=${lim})`, t <= lim);
    }
    {
      const s = field(700, 0, true); fill(s, 1); for (let i = 0; i < 40; i++) { s.f.m = s.f.p = 2e4; second(s, 0); }
      cmd(s, { type: 'queueUnit', unitId: 'heavy_tank' });
      let k = 0; const t = wait(s, 200, () => { s.f.m = s.f.p = 2e4; if (k++ % 2 === 0) lose(s, units(s, 'infantry').slice(0, 1)); }, 0);
      r.check(`full cap, 1 pop/s falling free: ${t} s (<=20)`, t <= 20);
    }
    {
      const s = field(700, 0, true); s.f.m = s.f.p = 5000; for (const id of data.unitOrder) s.f.paused[id] = true;
      cmd(s, { type: 'queueUnit', unitId: 'medium_tank' }); second(s, 0, 0);
      const o = s.f.orders.find((x) => x.manual); const [p, m] = [s.f.p, s.f.m]; const done = !!o && cmd(s, { type: 'cancelOrder', orderId: o.id });
      const q = data.rules.economy.cancel_started_refund_ratio;
      r.check(`cancel started: back ${s.f.p - p} P ${s.f.m - m} M (${def('medium_tank').costP * q}/${def('medium_tank').costM * q})`, done && Math.abs(s.f.p - p - def('medium_tank').costP * q) < 1e-6 && Math.abs(s.f.m - m - def('medium_tank').costM * q) < 1e-6);
      s.f.m = 0; cmd(s, { type: 'queueUnit', unitId: 'heavy_tank' }); second(s, 0, 0);
      const p1 = s.f.p;
      const gone = cmd(s, { type: 'cancelQueued', queueId: s.f.manualQueue[0]?.id ?? -1 }) && s.f.manualQueue.length === 0 && s.f.p === p1;
      r.check(`cancel waiting: ${gone ? 'gone, nothing paid' : 'refused'}`, gone);
    }
    {
      // sites that wait for engineers: the staff asks for hands while his order waits for money
      const s = field(700, 0, true); fill(s, 0.5); lose(s, units(s, 'engineer')); s.f.m = 30;
      s.f.engineersAsked = 14;
      cmd(s, { type: 'queueUnit', unitId: 'heavy_tank' });
      const staff = (): number => (s.made.engineer ?? 0) + (s.made['engineer*'] ?? 0);
      const t = wait(s, 200, () => {}, 10);
      r.check(`staff asks 14 engineers: ${staff()} started before his tank (0), tank after ${t} s`, staff() === 0 && t < Infinity);
    }
  },
  /** 4. One cancelled order of the automatic is one unit fewer (BALANCE_SPEC 2.4), of that type and no other; losses are still replaced; touching the type forgets it. */
  '4b-cancel'(r) {
    const s = field(700, 0, true);
    fillPlan(s);
    const { w, f } = s;
    const id = 'at_gun';
    lose(s, units(s, id).slice(0, 12));
    const plan = (): Map<string, number> => targetArmy(w, f);
    const order = (): number | undefined => f.orders.find((o) => o.unitId === id && !o.manual)?.id;
    for (let i = 0; i < 5; i++) { f.p = f.m = 9000; second(s, 15); }
    const was = plan();
    const drop: number[] = [];
    let refused = 0;
    for (let k = 1; k <= 3; k++) {
      const o = order();
      if (o === undefined || !cmd(s, { type: 'cancelOrder', orderId: o })) refused++;
      drop.push(was.get(id)! - (plan().get(id) ?? 0));
      f.p = f.m = 9000;
      second(s, 15);
    }
    r.check(`plan ${was.get(id)!.toFixed(1)} ${id}, after 1, 2, 3 cancels fewer by ${drop.map((x) => x.toFixed(1)).join(', ')} (1, 2, 3, each within 0.6)${refused > 0 ? `, ${refused} not cancelled` : ''}`, refused === 0 && drop.every((x, k) => Math.abs(x - k - 1) <= 0.6));
    const less = [...was].filter(([k, n]) => k !== id && (plan().get(k) ?? 0) < n - 0.6).map(([k]) => k);
    r.check(`other types planned lower: ${less.join(', ') || 'none'} (none)`, less.length === 0);
    const all = (): number => units(s, id).length + f.orders.filter((o) => o.unitId === id).length;
    for (let i = 0; i < 300; i++) { f.p = f.m = 9000; second(s, 15); }
    const [stand, want] = [all(), (plan().get(id) ?? 0)];
    // (1.5, not 1: units are whole and the cap is full to one man; the filled plan has one tank more than its number)
    r.check(`300 s later ${stand} of ${want.toFixed(1)} stand or are on order (within 1.5)`, Math.abs(stand - want) <= 1.5);
    lose(s, units(s, id).slice(0, 5));
    for (let i = 0; i < 120; i++) { f.p = f.m = 9000; second(s, 15); }
    r.check(`5 lost, 120 s later ${all()} (>=${stand - 1})`, all() >= stand - 1);
    cmd(s, { type: 'setWeight', unitId: id, weight: f.weights[id] });
    const back = plan().get(id) ?? 0;
    r.check(`the type touched: plan ${back.toFixed(1)} again`, back > want + 1);
  },
  /** 5. Settings mean what they say. */
  '5-settings'(r) {
    const mk = (): Side => { const s = field(900, 0, true); put(s, 'medium_tank', 24); s.f.truckNeed = 18; return s; };
    const share = (a: Map<string, number>): Map<string, number> => {
      const all = [...a].reduce((n, [id, k]) => n + k * def(id).population, 0);
      return new Map([...a].map(([id, k]) => [id, (k * def(id).population) / all]));
    };
    const apart = (a: Map<string, number>, b: Map<string, number>): number => {
      const [x, y] = [share(a), share(b)];
      let d = 0;
      for (const id of data.unitOrder) d += Math.abs((x.get(id) ?? 0) - (y.get(id) ?? 0));
      return d / 2;
    };
    const legal = (s: Side, a: Map<string, number>): boolean => [...a].every(([id, n]) => n >= 0 && Number.isFinite(n) && n <= (s.f.caps[id] ?? Infinity) + 1e-6) && [...a].reduce((n, [id, k]) => n + k * def(id).population, 0) <= populationCap(s.w, s.f) + 1e-6;
    const types = data.unitOrder.filter((id) => def(id).producible);
    const base = mk(); const was = targetArmy(base.w, base.f);
    const down: string[] = []; const moved: string[] = []; const dead: string[] = [];
    let least = Infinity; let leastBy = 'untouched';
    const trucks = (s: Side, by: string): void => {
      const n = targetArmy(s.w, s.f).get('supply_truck') ?? 0;
      if (n < least) { least = n; leastBy = by; }
    };
    trucks(base, 'untouched');
    for (const id of types) {
      const s = mk(); const w0 = s.f.weights[id]; cmd(s, { type: 'setWeight', unitId: id, weight: w0 });
      const same = targetArmy(s.w, s.f);
      if (apart(was, same) > 0.005) moved.push(`${id} ${r0(apart(was, same) * 100)}%`); trucks(s, `same weight on ${id}`);
      const u = mk();
      cmd(u, { type: 'setWeight', unitId: id, weight: w0 * 1.5 }); const up = targetArmy(u.w, u.f).get(id) ?? 0; const b = was.get(id) ?? 0;
      if (up < b - 0.5) down.push(`${id} ${b.toFixed(0)}->${up.toFixed(0)}`); else if (up < b * 1.02 && id !== 'supply_truck') dead.push(id);
      trucks(u, `more ${id}`);
    }
    r.check(`weight x1.5 lowers: ${down.join(', ') || 'none'} (none)`, down.length === 0);
    r.check(`raises nothing: ${dead.join(', ') || 'none'} (none)`, dead.length === 0);
    r.check(`same value moves the army: ${moved.join(', ') || 'none'} (none)`, moved.length === 0);
    const five: Personality[] = ['balanced', 'armor', 'infantry', 'mechanized', 'artillery'];
    const nearest = (as: [string, Map<string, number>][]): [number, string] => {
      let d = Infinity;
      let n = '';
      for (let i = 0; i < as.length; i++) for (let k = 0; k < i; k++) {
        const x = apart(as[i][1], as[k][1]);
        if (x < d) { d = x; n = `${as[k][0]}=${as[i][0]}`; }
      }
      return [d, n];
    };
    const report = (what: string, as: [string, Map<string, number>][], bad: string[]): void => {
      const [d, n] = nearest(as);
      r.check(`${what}: closest two ${n} ${(d * 100).toFixed(1)}% apart (>=4)`, d >= 0.04);
      r.check(`${what} illegal: ${bad.join(',') || 'none'}`, bad.length === 0);
    };
    {
      const as: [string, Map<string, number>][] = []; const bad: string[] = []; mk();
      for (const p of five) {
        const m = setUp({ playerSlot: 0, spectate: false, personalities: [p, 'balanced'] });
        const s = sideOf(m);
        give(s, 'west', 0); lose(s, units(s)); put(s, 'medium_tank', 24); s.w.tick = 900 * s.w.tickHz; s.f.truckNeed = 18; thinkCity(s.w, s.f);
        const a = targetArmy(s.w, s.f); as.push([p, a]); if (!legal(s, a)) bad.push(p); trucks(s, `set-up ${p}`);
      }
      report('5 set-up choices', as, bad);
    }
    {
      const as: [string, Map<string, number>][] = []; const bad: string[] = [];
      for (const d of ['builder', 'blitz', 'attrition', 'maneuver'] as const) {
        const m = setUp({ playerSlot: 0, spectate: true, doctrines: [d, 'builder'] });
        const s = sideOf(m);
        lose(s, units(s)); put(s, 'medium_tank', 24); s.w.tick = 900 * s.w.tickHz; s.f.truckNeed = 18; thinkCity(s.w, s.f);
        const a = targetArmy(s.w, s.f); as.push([d, a]); if (!legal(s, a)) bad.push(d); trucks(s, `doctrine ${d}`);
      }
      report('4 doctrines', as, bad);
    }
    // (as the production bar does it: ui/production.ts applyPreset)
    const press = (s: Side, p: Personality): void => {
      if (p === 'balanced') cmd(s, { type: 'resetProduction' });
      else for (const [id, v] of Object.entries(personalityWeights(s.w, p))) if (id !== 'supply_truck') cmd(s, { type: 'setWeight', unitId: id, weight: v });
    };
    {
      const as: [string, Map<string, number>][] = []; const bad: string[] = [];
      for (const p of five) {
        const s = mk();
        press(s, p);
        const a = targetArmy(s.w, s.f);
        as.push([p, a]);
        if (!legal(s, a)) bad.push(p);
        trucks(s, `preset ${p}`);
      }
      report('5 presets', as, bad);
      r.check(`preset balanced moves a balanced army ${(apart(was, as[0][1]) * 100).toFixed(1)}% (<=1)`, apart(was, as[0][1]) <= 0.01);
    }
    r.check(`trucks planned at least ${least.toFixed(1)} with ${leastBy} (>=18 asked)`, least >= 18 - 1e-6);
    const s = mk();
    press(s, 'armor');
    cmd(s, { type: 'setWeight', unitId: 'mortar', weight: 30 });
    cmd(s, { type: 'resetProduction' });
    const d = apart(was, targetArmy(s.w, s.f));
    r.check(`resetProduction restores the army to ${(d * 100).toFixed(1)}% (<=0.5)`, d <= 0.005);
  },
  /** 4c. One order of the automatic that he cancels costs one unit; the type goes on, and the hole does not go to one other type. */
  '4c-cancel-later'(r) {
    const run = (cancel: string | null): Side => {
      const s = field(100, 0, true);
      put(s, 'infantry', 60);
      s.f.truckNeed = 10; s.f.p = 5000; s.f.m = 2000;
      let todo = cancel;
      for (let i = 0; i < 1100; i++) {
        second(s, 15);
        const o = todo ? s.f.orders.find((x) => x.unitId === todo) : undefined;
        if (o && cmd(s, { type: 'cancelOrder', orderId: o.id })) todo = null;
      }
      if (todo) r.check(`no order for ${todo} to cancel`, false);
      return s;
    };
    const was = run(null);
    for (const id of ['infantry', 'mg', 'at_gun']) {
      const s = run(id);
      let most = 0;
      let by = '';
      for (const x of data.unitOrder) {
        const d = Math.abs(count(s, [x]) - count(was, [x]));
        if ((d - 2) / Math.max(1, count(was, [x])) > most) { most = (d - 2) / count(was, [x]); by = ` (${x} ${count(was, [x])} -> ${count(s, [x])})`; }
      }
      r.check(`one ${id} cancelled: ${count(was, [id])} -> ${count(s, [id])}, largest change of a type beyond two units ${r0(most * 100)}%${by} (<=10%)`, most <= 0.1);
    }
  },
  /** 5. A side whose HQ wants fewer infantry does not leave its barracks idle with the manpower in hand. A war on a generated map at the shipped scale. */
  '5b-idle'(r) {
    const m = generated(36, { personalities: ['mechanized', 'balanced'], doctrines: ['maneuver', 'blitz'] });
    const w = m.world;
    const idle = [0, 0];
    const early = [0, 0];
    const why: Record<string, number>[] = [{}, {}];
    for (let i = 1; i <= 150 * w.tickHz; i++) {
      step(m);
      w.fx.length = 0;
      if (i % w.tickHz) continue;
      for (const f of w.factions) {
        const cap = populationCap(w, f);
        if (f.p < 2500 || f.popPresent + f.popReserved > 0.9 * cap || !pickPlace(w, f, 'barracks') || f.why?.infantry?.k === 'start') continue;
        // (until then room is held for guns and tanks that are not unlocked yet)
        if (w.time <= 60) { early[f.id]++; continue; }
        idle[f.id]++;
        const y = f.why?.infantry;
        const k = y ? `${y.k}${y.for ? ` ${y.for}` : ''}` : '-';
        why[f.id][k] = (why[f.id][k] ?? 0) + 1;
      }
    }
    const told = (k: number): string => Object.entries(why[k]).sort((a, b) => b[1] - a[1]).map(([x, n]) => `${x} ${n}`).join(', ');
    r.check(`2500 P in hand, a tenth of the room and a barracks slot free, of 60 - 150 s: mechanized ${idle[0]} s (${told(0)}), balanced ${idle[1]} s (${told(1)}) (each <=30)`, Math.max(...idle) <= 30);
    r.info(`in the first 60 s ${early.join('/')} s; population ${w.factions.map((f) => f.popPresent + f.popReserved).join('/')}`);
  },
  /** 5. What the same side builds beyond its plan is paid with what the plan leaves: the labour goes to the munitions of its tanks. */
  '5c-plan-first'(r) {
    const m = generated(36, { personalities: ['mechanized', 'balanced'], doctrines: ['maneuver', 'blitz'] });
    const w = m.world;
    for (let i = 1; i <= 300 * w.tickHz; i++) { step(m); w.fx.length = 0; }
    const s = sideOf(m, 0);
    const [p, i] = s.f.alloc.map((x) => Math.round(x * 100));
    r.check(`mechanized at 300 s: ${count(s, TANKS)} tanks (>=24)`, count(s, TANKS) >= 24);
    r.check(`labour in manpower ${p} %, in munitions ${i} % (no more in manpower)`, p <= i);
    r.info(`infantry ${count(s, ['infantry'])} of ${Math.round(s.f.army!.infantry)}`);
  },
  /** 6. What is lost at one blow is replaced. */
  '6a-replace'(r) {
    const run = (ids: string[], n: number, lim: number): void => {
      const s = field(700); fillPlan(s); s.f.p = 1500; s.f.m = 500; for (let i = 0; i < 60; i++) second(s, 15);
      const was = units(s).filter((u) => ids.includes(u.def.id)).length;
      const gone = units(s).filter((u) => ids.includes(u.def.id)).slice(0, n); lose(s, gone);
      let t = Infinity;
      for (let i = 1; i <= 400; i++) {
        second(s, 15);
        if (units(s).filter((u) => ids.includes(u.def.id)).length >= was - Math.max(1, Math.floor(gone.length * 0.1)) /* (one: rounding of the plan) */) {
          t = i;
          break;
        }
      }
      r.check(`${gone.length} of ${was} ${ids.length > 1 ? 'tanks' : ids[0]} back after ${t} s (<=${lim})`, gone.length > 0 && t <= lim);
    };
    run(['engineer'], 99, 120); run(TANKS, 6, 240);
  },
  /** 6. Trucks: the real convoys of a standing army ask for them; the fleet is lost. */
  '6b-trucks'(r) {
    const s = field(300); const { w, f } = s;
    for (let i = 0; i < 160; i++) {
      const u = w.spawnUnit(0, i % 6 === 0 ? 'mg' : 'infantry', { x: 1150 + (i % 8) * 12, z: 640 + Math.floor(i / 8) * 16 });
      u.ammo = 0.3;
    }
    put(s, 'supply_truck', 12);
    const run = (secs: number, until?: () => boolean): number => {
      for (let i = 1; i <= secs * w.tickHz; i++) {
        f.p = Math.max(f.p, 3000);
        f.m = Math.max(f.m, 1500);
        step(s.match);
        w.fx.length = 0;
        if (until && i % w.tickHz === 0 && until()) return i / w.tickHz;
      }
      return Infinity;
    };
    run(60); const asked = Math.max(trucksAsked(w, f), Math.round(f.truckNeed ?? 0)); const had = units(s, 'supply_truck').length;
    lose(s, units(s, 'supply_truck'));
    const need = (): number => Math.min(had, Math.round(f.truckNeed ?? 0));
    const line = f.orders.filter((o) => o.remaining <= 0).length; const t = run(180, () => units(s, 'supply_truck').length >= Math.max(1, need()));
    r.check(`convoys ask ${asked}, ${had} trucks lost: ${units(s, 'supply_truck').length} (need ${need()}) after ${t} s (<=150)`, asked > 0 && t <= 150);
    r.info(`${line} finished units stood in line at the gates when it happened`);
  },
  /** 7. Production, research and investment go on after a blow. */
  '7-after'(r) {
    {
      const s = field(700); fill(s, 1); for (let i = 0; i < 30; i++) { s.f.p = s.f.m = 9000; second(s, 15); }
      const n0 = units(s).length; give(s, 'west', -1);
      const made0 = s.seen.size; for (let i = 0; i < 60; i++) { s.f.p = s.f.m = 9000; second(s, 15); }
      const over = popOf(s) > populationCap(s.w, s.f);
      r.check(`cap below the army: ${s.seen.size - made0} started, ${n0 - units(s).length > 0 ? n0 - units(s).length : 0} disbanded (0, 0)`, over && s.seen.size === made0 && units(s).length >= n0);
      give(s, 'west', 0);
      lose(s, units(s).slice(0, 20));
      let t = Infinity; for (let i = 1; i <= 60; i++) { s.f.p = s.f.m = 9000; second(s, 15); if (s.seen.size > made0) { t = i; break; } }
      r.check(`city back: orders after ${t} s (<=5)`, t <= 5);
    }
    {
      const s = field(700); s.f.p = s.f.m = 20000; for (let i = 0; i < 15; i++) second(s, 0, 0);
      const there = s.f.orders.filter((o) => o.placeId === 'west'); const rest = s.f.orders.length - there.length; const [p, m] = [s.f.p, s.f.m];
      const q = data.rules.economy.cancel_started_refund_ratio; const due = there.reduce((n: number, o) => n + (o.costP + o.costM) * q, 0);
      give(s, 'west', 1); advanceProduction(s.w, s.f, 1);
      r.check(`city lost: ${there.length} orders in training, back ${r0(s.f.p + s.f.m - p - m)} (${r0(due)}), others kept ${s.f.orders.length}/${rest}`, there.length > 0 && Math.abs(s.f.p + s.f.m - p - m - due) < 1e-6 && s.f.orders.length >= rest - 25 && !s.f.orders.some((o) => o.placeId === 'west'));
    }
    {
      const s = field(700); fill(s, 0.5); s.f.p = s.f.m = 9000; for (let i = 0; i < 40; i++) second(s, 15);
      const hq = s.w.hqPos(0);
      const foes = Array.from({ length: 6 }, (_, i) => s.w.spawnUnit(1, 'infantry', { x: hq.x + 100 + i * 6, z: hq.z + 60 }));
      s.w.spatial.rebuild(s.w.aliveUnits);
      second(s, 15); const n0 = units(s).length; for (let i = 0; i < 60; i++) second(s, 15); const out = units(s).length - n0;
      for (const u of foes) u.hp = 0;
      s.w.removeDead();
      const n1 = units(s).length; let t = Infinity; for (let i = 1; i <= 60; i++) { second(s, 15); if (units(s).length > n1) { t = i; break; } }
      r.check(`besieged 60 s: ${out} roll out (0), after it ${t} s (<=10)`, out === 0 && t <= 10);
    }
    {
      const s = field(700); fill(s, 0.7); s.f.m = 3000; s.f.p = 5000; const { w, f } = s;
      const act = { made: 0, res: 0, inv: 0 };
      const run = (secs: number, alarm: boolean): typeof act => {
        const a = { made: s.seen.size, inv: f.econInvested, res: 0 }; let last = f.upgrades.research?.id;
        for (let i = 0; i < secs; i++) {
          f.command.homeThreat.alert = alarm;
          if (i % 10 === 0) lose(s, units(s).slice(0, 2));
          /* (a war: there is always something to replace) */ second(s, 25);
          if (i % 15 === 0) thinkCity(w, f);
          fundSecond(w, f);
          upgradeSecond(w, f);
          const id = f.upgrades.research?.id;
          if (id && id !== last) a.res++;
          last = id;
        }
        return { made: s.seen.size - a.made, res: a.res, inv: f.econInvested - a.inv };
      };
      run(60, false); const on = run(240, true); const funds = f.econFund.m + f.upgrades.fundM; const off = run(420, false);
      r.check(`home alarm 240 s: ${on.made} units ordered (>0), money kept from the army ${r0(funds)} (0)`, on.made > 0 && funds < 1);
      r.check(`after it, 420 s: ${off.made} units, ${off.res} research, ${off.inv} invested (all >0)`, off.made > 0 && off.res > 0 && off.inv > 0);
    }
  },
  /** 8. Supply, repair and works are not stopped by saving for a tank. */
  '8-supply'(r) {
    const run = (mps: number, unitsOn: boolean): { paid: number; wait: number; tanks: number } => {
      const s = field(610);
      const { w, f } = s; fill(s, 0.5, true); f.logistics = 432; f.supplyPaid = 0; if (!unitsOn) for (const id of data.unitOrder) f.paused[id] = true;
      let dry = 0; let wait = 0;
      for (let i = 0; i < 600; i++) {
        second(s, mps);
        if (freeM(f) >= 50) dry = 0; else wait = Math.max(wait, ++dry);
        for (const p of w.places) p.stock = 0;
        stockSecond(w, () => true);
        supplyBudgetSecond(w);
      }
      return { paid: f.supplyPaid, wait, tanks: count(s, TANKS) };
    };
    for (const mps of [8, 14, 20]) {
      const a = run(mps, true); const b = run(mps, false); const k = a.paid / Math.max(1, b.paid);
      r.check(`${mps} M/s: supply bought ${r0(k * 100)}% of what it needs (>=70)`, k >= 0.7);
      r.check(`a work of 50 M waits ${a.wait} s at most (<=90)`, a.wait <= 90);
      r.check(`tanks ${a.tanks} (>0)`, a.tanks > 0);
    }
  },
  /** 8. What is finished comes out: the capital's gates keep up with the slots while the opening stock is spent. A war on a generated map at the shipped scale. */
  '8b-gates'(r) {
    const m = generated(36, {});
    const w = m.world;
    const line = [0, 0];
    const longest = [0, 0];
    const since = new Map<number, number>();
    for (let i = 1; i <= 180 * w.tickHz; i++) {
      step(m);
      w.fx.length = 0;
      if (i % w.tickHz) continue;
      for (const f of w.factions) {
        for (const o of f.orders) {
          if (o.remaining > 0) continue;
          line[f.id]++;
          if (!since.has(o.id)) since.set(o.id, w.time);
          longest[f.id] = Math.max(longest[f.id], w.time - since.get(o.id)!);
        }
      }
    }
    const wait = w.factions.map((f) => line[f.id] / Math.max(1, f.producedUnits));
    r.check(`a finished unit waits ${wait.map((x) => x.toFixed(0)).join('/')} s at the gate, mean of 180 s (<=12)`, Math.max(...wait) <= 12);
    r.check(`the longest ${longest.map(r0).join('/')} s (<=45)`, Math.max(...longest) <= 45);
    r.info(`${w.factions.map((f) => f.producedUnits).join('/')} out, ${w.factions.map((f) => f.musterGates?.nextAt.length ?? 0).join('/')} gates`);
  },
  /** 8. An enemy squad in the capital among its defenders does not hold back what is finished: the gates he does not stand at let it out. */
  '8c-gates-enemy'(r) {
    const run = (foes: number): { out: number; wait: number; at: number; gates: number } => {
      const m = generated(36, {});
      const s = sideOf(m, 0);
      const { w, f } = s;
      const hq = w.hqPos(0);
      const gates = capitalGates(w, 0, w.data.rules.muster!);
      const near = (n: number, owner: number, p: { x: number; z: number }): Unit[] => Array.from({ length: n }, (_, i) => w.spawnUnit(owner, 'infantry', { x: p.x + (i % 4) * 5, z: p.z + Math.floor(i / 4) * 5 }));
      near(12, 0, hq);
      near(foes, 1, gates[0].pos);
      f.p = f.m = 1e5;
      const old = new Set(w.units.keys());
      const o = { out: 0, wait: 0, at: 0, gates: gates.length };
      for (let i = 0; i < 180; i++) {
        w.tick += w.tickHz;
        w.spatial.rebuild(w.aliveUnits);
        scheduleProduction(w, f);
        advanceProduction(w, f, 1);
        o.wait += f.orders.filter((x) => x.remaining <= 0).length;
        for (const u of w.units.values()) if (u.owner === 0 && !old.has(u.id) && u.hp > 0) { o.out++; if (foes && Math.hypot(u.pos.x - gates[0].pos.x, u.pos.z - gates[0].pos.z) < 100) o.at++; u.hp = 0; u.pos = { x: 5, z: 5 }; }
      }
      return o;
    };
    const [was, one, army] = [run(0), run(1), run(200)];
    r.check(`an enemy squad at one of ${one.gates} gates: ${one.out} out in 180 s, ${was.out} without him (>=90%)`, one.out >= was.out * 0.9);
    r.check(`${one.at} of them at his gate (0)`, one.at === 0);
    r.check(`a superior army there: ${army.out} out (0)`, army.out === 0);
  },
  /** 9. Everything built is in a battle group within a minute of rolling out. */
  '9-groups'(r) {
    const s = field(620);
    const { w, f } = s; f.m = 6000; f.p = 9000; w.factions[1].paused = Object.fromEntries(data.unitOrder.map((id: string) => [id, true]));
    const born = new Map<number, number>(); const alone: Record<string, Set<number>> = {}; let built = 0;
    for (let i = 1; i <= 300 * w.tickHz; i++) {
      step(s.match); w.fx.length = 0; if (i % w.tickHz) continue; f.m = Math.max(f.m, 2000); f.p = Math.max(f.p, 3000);
      for (const u of units(s)) {
        if (u.def.role !== 'combat') continue;
        if (!born.has(u.id)) {
          born.set(u.id, w.time);
          built++;
        } else if (w.time - born.get(u.id)! >= 60 && !groupOf(w, u)) (alone[u.def.id] ??= new Set()).add(u.id);
      }
    }
    const gs = (f.groups?.list ?? []).filter((g) => g.members.length && g.kind !== 'guard');
    const over = Object.entries({ infantry: 9, armour: 6, artillery: 4 }).map(([k, n]) => {
      const g = gs.filter((x) => x.kind === k);
      const core = g.map((x) => (x.have[k === 'armour' ? 'tank' : k === 'artillery' ? 'howitzer' : 'infantry'] ?? 0));
      return `${k} ${g.length} of ${core.length ? (core.reduce((a: number, b: number) => a + b, 0) / core.length).toFixed(1) : 0}/${n}`;
    });
    const n = Object.values(alone).reduce((a, b) => a + b.size, 0);
    r.check(`${built} built, without a group after 60 s: ${Object.entries(alone).map(([k, v]) => `${k} ${v.size}`).join(' ') || 'none'} (none)`, built > 30 && n === 0);
    r.info(`groups: ${over.join(', ')}`);
    // attached weapons go with infantry groups: none may be a group without a squad
    const headless = gs.filter((g) => g.kind === 'infantry' && !(g.have.infantry > 0)).length;
    r.check(`infantry groups with no squad ${headless} (0)`, headless === 0);
  },
  '10a-1v1'(r) { modes(r, 2); }, '10b-2v2'(r) { modes(r, 4, '2v2'); }, '10c-4sides'(r) { modes(r, 4); },
  /** 11. Cost of the production second at 300 units a side. */
  '11-speed'(r) {
    const s = field(900);
    const other = { ...s, f: s.w.factions[1], parked: 0 } as Side;
    for (const x of [s, other]) {
      fill(x, 0.4);
      while (units(x).length < 300) put(x, 'infantry', 1);
      x.f.p = x.f.m = 9000;
      x.f.caps = { ...x.f.caps };
    }
    s.w.spatial.rebuild(s.w.aliveUnits); const ms: number[] = [];
    // (a full cap plans but buys nothing; a side with room and money buys: both are measured, the dearer counts)
    for (const roomy of [false, true]) {
      const xs: number[] = [];
      for (let i = 0; i < 120; i++) {
        s.w.tick += s.w.tickHz;
        const t = performance.now();
        for (const x of [s, other]) {
          if (roomy) x.f.orders = x.f.orders.slice(0, 5);
          x.f.p = x.f.m = 9000;
          scheduleProduction(s.w, x.f);
          advanceProduction(s.w, x.f, 0);
        }
        xs.push(performance.now() - t);
      }
      xs.sort((a, b) => a - b);
      ms.push(xs[60]);
    }
    // (for information: the step that carries the seconds' work less the steps beside it; most of it is not production)
    const eco: number[] = [];
    const plain: number[] = [];
    for (let i = 0; i < 200; i++) {
      const at = s.w.tick % s.w.tickHz === 0;
      const t = performance.now();
      step(s.match);
      s.w.fx.length = 0;
      (at ? eco : plain).push(performance.now() - t);
    }
    const med = (x: number[]): number => x.sort((a, b) => a - b)[x.length >> 1];
    r.check(`scheduler, 2 sides: full cap ${ms[0].toFixed(2)}, buying ${ms[1].toFixed(2)} ms/game s (<=6)`, Math.max(...ms) <= 6);
    r.info(`the once-a-second tick of everything (command, supply, economy) +${(med(eco) - med(plain)).toFixed(0)} ms`);
  },
};

/** 10. Every side builds, and the same seed gives the same war. */
function modes(r: Report, n: number, teams?: string): void {
  const run = (): { hash: string; made: number[]; least: number; gate: number } => {
    const m = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: n, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: n === 4 ? 5 : 10, ...(teams ? { teams } : {}) } as never);
    const w = m.world;
    let orders = 0;
    let out = 0;
    let h = 2166136261 >>> 0;
    const b = new Float64Array(1);
    const v = new Uint32Array(b.buffer);
    const mix = (x: number): void => { b[0] = x; h = Math.imul(h ^ v[0], 16777619) >>> 0; h = Math.imul(h ^ v[1], 16777619) >>> 0; };
    for (let i = 1; i <= 180 * w.tickHz; i++) {
      step(m);
      w.fx.length = 0;
      if (i % w.tickHz === 1) for (const f of w.factions) { orders += f.orders.length; out += f.orders.filter((o) => o.remaining <= 0).length; }
      if (i % (10 * w.tickHz)) continue;
      for (const u of w.units.values()) { mix(u.id); mix(u.pos.x); mix(u.pos.z); mix(u.hp); mix(u.ammo); }
      for (const f of w.factions) { mix(f.p); mix(f.m); mix(f.orders.length); f.alloc.forEach(mix); }
      groupsHash(w, mix);
      mix(w.rngAi.seed);
      mix(w.rngCombat.seed);
    }
    const made = w.factions.map((f) => f.producedUnits + f.orders.length);
    return { hash: h.toString(16), made, least: Math.min(...made), gate: out / Math.max(1, orders) };
  };
  const a = run(); const b = run();
  r.check(`180 s, built by side ${a.made.join('/')} (each >=10)`, a.least >= 10);
  r.check(`state twice ${a.hash} ${b.hash} (same)`, a.hash === b.hash); r.info(`finished and waiting at a gate ${r0(a.gate * 100)}% of the orders`);
}
