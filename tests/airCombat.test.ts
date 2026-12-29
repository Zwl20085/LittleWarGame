import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { airSecond, airTick, callHome, inTheAir, knowsPlane, newPlane, newWing, planeFor, planesIn, raidsShown, sendFighters, sendPlane, sendRaid, wingsOf, type Plane, type Wing } from '../src/sim/air';
import { airfield, isHome } from '../src/sim/airfields';
import { AIR, type PlaneKind } from '../src/sim/airTable';
import { hiddenPlace, lookFrom, thinkAir } from '../src/sim/airPlan';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { SHIP_AIR } from '../src/sim/naval/shipAir';
import { createMatch, type Match } from '../src/sim/sim';
import { dist, type V2 } from '../src/sim/vec';

const data = loadGameData();
let m: Match;

/** Nobody on the ground, every kind unlocked, and only the player's word. */
function fresh(infoMode: 'open' | 'fog' = 'open'): Match {
  m = createMatch(data, { mapId: 'generated', factions: 2, infoMode, seed: 5, difficulty: 'normal', playerSlot: 0, spectate: false });
  for (const u of m.world.aliveUnits) u.hp = 0;
  m.world.removeDead();
  m.world.tick = 1300 * m.world.tickHz;
  for (const f of m.world.factions) { f.p = f.m = 5000; f.airMet = true; f.air = { auto: false, without: ['recon', 'fighter', 'attack', 'bomber'] }; }
  return m;
}
/** A complete squadron that stands ready at the capital's field. */
function wing(owner: number, kind: PlaneKind, n: number = AIR.rows[kind].wing): Wing {
  const w = m.world;
  const g = newWing(w, owner, kind, null, n, w.econ.find((b) => isHome(b) && b.owner === owner)!.id);
  for (let i = 0; i < n; i++) { const p = newPlane(w, g); p.state = 'ready'; if (kind === 'bomber') p.bombs = 15; if (kind === 'attack') p.bombs = AIR.bombs; }
  return g;
}
const of = (g: Wing): Plane[] => planesIn(m.world, g);
function run(seconds: number, until?: () => boolean): void {
  const w = m.world;
  for (let i = 0; i < seconds * w.tickHz; i++) {
    w.tick++;
    airTick(w);
    if (w.tick % w.tickHz === 0) airSecond(w);
    if (until?.()) return;
  }
}
function cmd(c: Command): CommandOutcome {
  const bus = new CommandBus();
  let out: CommandOutcome | null = null;
  bus.onResult = (_e, o) => { out = o; };
  bus.issue(m, 0, c);
  bus.flush(m);
  return out!;
}
const mid = (): V2 => { const [a, b] = [m.world.hqPos(0), m.world.hqPos(1)]; return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }; };
/** Puts them in the air round `at`, all with one heading. */
function up(g: Wing, at: V2, heading: number): void {
  of(g).forEach((p, i) => { sendPlane(m.world, p, at, null, false); Object.assign(p, { state: 'out', x: at.x - Math.cos(heading) * 40 * i, z: at.z - Math.sin(heading) * 40 * i, y: m.world.terrain.heightAt(at.x, at.z) + 95, heading, left: 200 }); p.px = p.x; p.pz = p.z; p.py = p.y; });
}

describe('air combat', () => {
  beforeAll(() => { fresh(); }, 60_000);

  it('fighters get behind an aircraft that cannot fight and bring it down; it falls, and is gone when it hits the ground', () => {
    const w = fresh().world;
    const at = mid();
    const foe = wing(1, 'recon');
    const f = wing(0, 'fighter');
    up(foe, { x: at.x + 300, z: at.z }, 0);
    of(foe)[0].ordered = true;
    up(f, at, 0);
    sendFighters(w, of(f), at, foe, true); // (the staff would let it go: nobody of ours is under it)
    const p = of(foe)[0];
    w.fx.length = 0;
    run(60, () => p.state === 'falling');
    expect(p.state).toBe('falling');
    expect(w.log.some((l) => l.key === 'log.planeDowned' && l.faction === 0)).toBe(true);
    expect([w.factions[0].airTally.downed, w.factions[1].airTally.lost]).toEqual([1, 1]);
    expect(w.fx.some((e) => e.t === 'explosion' && e.weapon === 'plane_hit')).toBe(true);
    expect(w.fx.some((e) => e.t === 'muzzle' && e.weapon === 'coax_mg')).toBe(true); // (the guns are heard)
    const y = p.y;
    run(1);
    expect(p.y).toBeLessThan(y);
    run(30, () => !w.planes.includes(p));
    expect(w.planes.includes(p)).toBe(false);
    expect(w.fx.some((e) => e.t === 'explosion' && e.weapon === 'plane_crash')).toBe(true);
    // (their work is done: they go home)
    run(3);
    expect(of(f).every((q) => q.state === 'home')).toBe(true);
  });

  it('a squadron brings down some of six bombers; with an escort nearly all of them come home', () => {
    const lost = (guarded: boolean): number => {
      let n = 0;
      for (const k of [0, 1, 2]) {
        const w = fresh().world;
        const at = mid();
        const b = wing(0, 'bomber');
        const e = guarded ? wing(0, 'fighter') : null;
        const d = wing(1, 'fighter');
        const to = w.hqPos(1);
        const h = Math.atan2(to.z - at.z, to.x - at.x);
        sendRaid(w, of(b), [{ x: at.x + Math.cos(h) * 900, z: at.z + Math.sin(h) * 900 + k * 60 }], true);
        const raids = of(b).map((p) => p.raid!);
        up(b, at, h);
        of(b).forEach((p, i) => { p.raid = { ...raids[i], heads: [h], formed: true }; p.aim = raids[i].stops[0]; p.x = at.x - Math.cos(h) * raids[i].back - Math.sin(h) * raids[i].side; p.z = at.z - Math.sin(h) * raids[i].back + Math.cos(h) * raids[i].side; });
        if (e) { up(e, { x: at.x, z: at.z + 60 }, h); sendFighters(w, of(e), at, b, false); }
        up(d, { x: at.x + Math.cos(h) * 1000 + 50 * k, z: at.z + Math.sin(h) * 1000 }, h + Math.PI);
        sendFighters(w, of(d), at, b, false);
        run(150, () => of(b).every((p) => !inTheAir(p)));
        n += w.log.filter((l) => l.key === 'log.planeLost' && l.faction === 0 && l.params?.plane === 'bomber').length; // (they are made good at once)
      }
      return n / 3;
    };
    const [alone, guarded] = [lost(false), lost(true)];
    expect(alone).toBeGreaterThanOrEqual(1.3);
    expect(alone).toBeLessThanOrEqual(4.5);
    expect(guarded).toBeLessThan(1);
  }, 60_000);

  it('one breaks off when it is badly hit, and a pair does before five', () => {
    const w = fresh().world;
    const at = mid();
    const f = wing(0, 'fighter', 2);
    up(f, at, 0);
    of(f)[0].hp = AIR.rows.fighter.hp * 0.3;
    run(1);
    expect(of(f).map((p) => p.state)).toEqual(['home', 'over']);
    const foe = wing(1, 'fighter', 5);
    up(foe, { x: at.x + 450, z: at.z }, 0);
    run(1);
    expect(of(f)[1].state).toBe('home');
    expect(w.planes.length).toBe(7);
  });

  it('the player sends fighters at one of his squadrons, over his own men, and with a squadron of his; the others are not told so', () => {
    const w = fresh().world;
    const f = wing(0, 'fighter');
    const a = wing(0, 'attack');
    const foe = wing(1, 'attack');
    const order = (g: Wing, p: Plane): CommandOutcome => cmd({ type: 'wingOrder', wingIds: [g.id], order: 'plane', planeId: p.id });
    expect(order(a, of(foe)[0])).toMatchObject({ ok: false, reason: 'NOT_FIGHTERS' });
    expect(order(f, of(foe)[0])).toMatchObject({ ok: false, reason: 'STALE_TARGET' }); // (it stands on its field)
    up(foe, mid(), 0);
    expect(order(f, of(foe)[0]).ok).toBe(true);
    run(1);
    expect(of(f).every((p) => p.state === 'takeoff' && p.with === foe.id && p.ordered)).toBe(true);
    for (const p of of(foe)) w.planes.splice(w.planes.indexOf(p), 1);
    run(40);
    expect([f.order, of(f).every((p) => p.state !== 'out')]).toEqual([null, true]);
    // with the attackers: they wait on the ground until those take off
    run(200, () => of(f).every((p) => p.state === 'ready'));
    expect(order(f, of(a)[0]).ok).toBe(true);
    run(3);
    expect(of(f).every((p) => p.state === 'ready')).toBe(true);
    cmd({ type: 'wingOrder', wingIds: [a.id], order: 'go', pos: mid() });
    run(60, () => of(f).every((p) => p.state === 'out'));
    expect(of(f).map((p) => [p.state, p.with])).toEqual(Array(4).fill(['out', a.id]));
    expect(f.order?.kind).toBe('wing');
    let beside = Infinity;
    run(15, () => { beside = Math.min(beside, ...of(f).flatMap((p) => of(a).map((q) => dist(p, q)))); return false; });
    expect(beside).toBeLessThan(100);
    // over men of ours; an attacker is not sent at them
    const [c, h] = [mid(), airfield(w, of(f)[0])];
    const u = w.spawnUnit(0, 'infantry', { x: (c.x + h.x) / 2, z: (c.z + h.z) / 2 });
    expect(cmd({ type: 'wingOrder', wingIds: [f.id], order: 'target', targetId: u.id }).ok).toBe(true);
    expect(cmd({ type: 'wingOrder', wingIds: [a.id], order: 'target', targetId: u.id }).ok).toBe(false);
    run(1);
    expect(of(f).map((p) => [p.with, Math.round(dist(p.aim!, u.pos))])).toEqual(Array(4).fill([null, 0]));
  });

  it('the staff meets bombers before anything else, and its own bombers wait for the escort', () => {
    const w = fresh().world;
    const me = w.factions[0];
    me.air.auto = true;
    const f = wing(0, 'fighter');
    const b = wing(0, 'bomber');
    for (const p of w.places) if (p.objIdx >= 0) w.objectives[p.objIdx].owner = 1;
    for (const p of of(f)) { p.state = 'refit'; p.left = 5; p.paid = true; }
    thinkAir(w, me);
    expect(of(b).every((p) => p.state === 'ready')).toBe(true);
    for (const p of of(f)) p.state = 'ready';
    thinkAir(w, me);
    expect([of(b).every((p) => p.state === 'takeoff'), of(f).every((p) => p.with === b.id)]).toEqual([true, true]);
    // his come: those that stand ready go for the bombers
    const x = fresh().world;
    x.factions[0].air.auto = true;
    const g = wing(0, 'fighter');
    const rec = wing(1, 'recon');
    const his = wing(1, 'bomber');
    const from = airfield(x, of(g)[0]);
    const c = mid();
    up(rec, { x: from.x + 100, z: from.z }, 0);
    up(his, { x: from.x + (c.x - from.x) * 0.9, z: from.z + (c.z - from.z) * 0.9 }, 0);
    thinkAir(x, x.factions[0]);
    expect(of(g).every((p) => p.with === his.id && p.state === 'takeoff')).toBe(true);
  });

  it('the staff: no waiting for an escort that no munitions reach, one squadron stays down, and attackers fly on with their escort', () => {
    const w = fresh().world;
    const me = w.factions[0];
    me.air.auto = true;
    for (const p of w.places) if (p.objIdx >= 0) w.objectives[p.objIdx].owner = 1;
    const f = wing(0, 'fighter');
    const b = wing(0, 'bomber');
    f.base = null; // (its field is gone: nothing will come of it)
    for (const p of of(f)) { p.state = 'refit'; p.paid = false; p.base = null; }
    w.planes.splice(0, w.planes.length, ...of(b));
    thinkAir(w, me);
    expect(of(b).every((p) => p.state === 'takeoff')).toBe(true);
    // attackers near a fighter of his: alone they turn back, with fighters beside them they do not
    for (const guarded of [false, true]) {
      const x = fresh().world;
      const a = wing(0, 'attack');
      const foe = wing(1, 'fighter', 1);
      const at = mid();
      up(a, at, 0);
      const u = x.spawnUnit(1, 'infantry', { x: at.x + 700, z: at.z }); // (somebody to go for, in sight)
      x.visibleTo[0].add(u.id);
      for (const p of of(a)) { p.aim = { ...u.pos }; p.targetId = u.id; }
      up(foe, { x: at.x, z: at.z + 250 }, 0);
      if (guarded) { const e = wing(0, 'fighter'); up(e, at, 0); sendFighters(x, of(e), at, a, false); }
      run(0.6);
      expect(of(a).every((p) => p.state === (guarded ? 'out' : 'home')), String(guarded)).toBe(true);
    }
  });

  it('the screen of the other side shows a raid it has been warned of, and nothing of what the aircraft are after', () => {
    const w = fresh('fog').world;
    const g = wing(1, 'bomber');
    const home = w.hqPos(0);
    const town = w.places.filter((p) => p.objIdx >= 0).sort((a, b) => dist(a.pos, home) - dist(b.pos, home))[0];
    w.objectives[town.objIdx].owner = 0;
    sendRaid(w, of(g), [{ ...town.pos }], false);
    for (const p of of(g)) { p.state = 'out'; p.x = home.x + 300; p.z = home.z; p.y = 200; }
    run(1.1);
    expect(g.warned).toEqual([0]);
    const sent = of(g).map((p) => planeFor(w, 0, p));
    expect(sent.every((p) => p.aim === null && p.foe === null && p.with === null)).toBe(true);
    // (the page has only its own squadrons)
    const page = { ...w, planes: sent, wings: w.wings.filter((x) => x.owner === 0), places: w.places, unitsOf: (f: number) => w.unitsOf(f) } as unknown as typeof w;
    expect(raidsShown(page, 0).map((r) => r.stops.length)).toEqual([1]);
    g.warned = [];
    expect(planeFor(w, 0, of(g)[0]).raid!.stops).toEqual([]);
  });

  it('two squadrons told to guard each other: the later word counts', () => {
    fresh();
    const [a, b] = [wing(0, 'fighter'), wing(0, 'fighter')];
    for (const [g, o] of [[a, b], [b, a]]) expect(cmd({ type: 'wingOrder', wingIds: [g.id], order: 'plane', planeId: of(o)[0].id }).ok).toBe(true);
    expect([a.order, b.order?.kind]).toEqual([null, 'wing']);
  });

  it('in fog an aircraft is known of from aircraft and airfields, no farther', () => {
    const w = fresh('fog').world;
    const foe = wing(1, 'recon');
    const f = wing(0, 'fighter', 1);
    const at = mid();
    up(foe, at, 0);
    const p = of(foe)[0];
    const near = w.econ.some((b) => b.owner === 0 && dist(b.pos, p) <= AIR.fieldHearsM);
    expect(knowsPlane(w, 0, p)).toBe(near);
    up(f, { x: at.x + AIR.fight.seeM - 10, z: at.z }, 0);
    expect(knowsPlane(w, 0, p)).toBe(true);
    of(f)[0].x += 30;
    expect(knowsPlane(w, 0, p)).toBe(near);
    const home = w.econ.find((b) => isHome(b) && b.owner === 0)!;
    p.x = home.pos.x + AIR.fieldHearsM - 5; p.z = home.pos.z;
    expect(knowsPlane(w, 0, p)).toBe(true);
  });

  it('looks from the side where his guns do not reach', () => {
    const w = fresh().world;
    const at = mid();
    expect(lookFrom(w, w.factions[0], at)).toEqual(at);
    w.spawnUnit(1, 'aa_gun', { x: at.x + 200, z: at.z });
    w.spatial.rebuild(w.aliveUnits);
    const p = lookFrom(w, w.factions[0], at);
    expect(dist(p, at)).toBeLessThan(AIR.sightM);
    expect(p.x).toBeLessThan(at.x);
  });

  it('a scout turns home before the fighters are on it; the staff lets it go off its ground, he who gave the order does not', () => {
    for (const ordered of [false, true]) {
      const w = fresh().world;
      const at = mid();
      for (const o of w.objectives) if (o) o.owner = 1; // (nothing of side 0 under them)
      const foe = wing(1, 'recon');
      const f = wing(0, 'fighter');
      up(foe, { x: at.x + 500, z: at.z }, Math.PI);
      up(f, at, 0);
      sendFighters(w, of(f), at, foe, ordered);
      run(1);
      if (ordered) expect(of(foe)[0].state).toBe('home');
      expect(of(f).every((p) => p.state === 'home')).toBe(!ordered);
    }
  });

  it('a scout that circles at the edge of our ground is driven off, not met again and again', () => {
    const w = fresh().world;
    const [h, c] = [airfield(w, of(wing(0, 'fighter'))[0]), mid()];
    const k = 800 / dist(h, c);
    const at = { x: h.x + (c.x - h.x) * k, z: h.z + (c.z - h.z) * k };
    for (const o of w.objectives) if (o) o.owner = 1;
    for (const x of [0, 20, 40]) w.spawnUnit(0, 'infantry', { x: at.x + x, z: at.z });
    w.spatial.rebuild(w.aliveUnits);
    const foe = wing(1, 'recon');
    const p = of(foe)[0];
    sendPlane(w, p, { x: at.x + 380, z: at.z }, null, false);
    Object.assign(p, { state: 'over', x: at.x + 380, z: at.z + 115, y: w.terrain.heightAt(at.x, at.z) + 95, left: 280 });
    wing(0, 'fighter');
    w.factions[0].air = { auto: true, without: ['recon', 'attack', 'bomber', 'fighter'] };
    run(120, () => p.state === 'home' || p.state === 'falling');
    expect(['home', 'falling']).toContain(p.state);
    run(60);
    expect(w.factions[0].airTally.sorties).toBeLessThanOrEqual(4);
  });

  it('the scouts stay down while his fighters are over their field', () => {
    const w = fresh().world;
    const at = mid();
    for (let i = 0; i < 4; i++) w.spawnUnit(1, 'howitzer', { x: at.x + i * 15, z: at.z });
    const p = of(wing(0, 'recon'))[0];
    w.factions[0].air = { auto: true, without: ['recon', 'attack', 'bomber', 'fighter'] };
    const his = wing(1, 'fighter');
    up(his, { x: p.x + 300, z: p.z }, 0);
    thinkAir(w, w.factions[0]);
    expect(p.state).toBe('ready');
    w.planes.splice(0, w.planes.length, p);
    thinkAir(w, w.factions[0]);
    expect(p.state).toBe('takeoff');
  });

  it('a scout is not sent where his fighters are known to be, and has seen enough when it is hurt', () => {
    const w = fresh().world;
    const at = mid();
    for (let i = 0; i < 4; i++) w.spawnUnit(1, 'howitzer', { x: at.x + i * 15, z: at.z });
    run(5);
    expect(dist(hiddenPlace(w, w.factions[0])!, at)).toBeLessThan(80);
    const his = wing(1, 'fighter');
    up(his, { x: at.x + 400, z: at.z }, 0);
    expect(hiddenPlace(w, w.factions[0])).toBeNull();
    w.planes.length = w.wings.length = 0;
    const p = of(wing(0, 'recon'))[0];
    sendPlane(w, p, at, null, true);
    Object.assign(p, { state: 'over', x: at.x + 100, z: at.z, y: w.terrain.heightAt(at.x, at.z) + 95, left: 200 });
    run(1);
    expect(p.state).toBe('over');
    p.hp = AIR.rows.recon.hp * 0.5;
    run(1);
    expect(p.state).toBe('home');
  });

  it('counts a flight when it leaves the ground, and an aircraft lost on the ground too', () => {
    const w = fresh().world;
    const f = wing(0, 'fighter');
    const n = w.factions[0].airTally;
    for (const p of of(f)) p.state = 'ready';
    sendFighters(w, of(f), mid(), null, false);
    for (const p of of(f)) callHome(w, p);
    run(1);
    expect(n.sorties).toBe(0); // (called back before they rolled)
    sendFighters(w, of(f), mid(), null, false);
    run(60, () => of(f).every((p) => p.state === 'out' || p.state === 'over'));
    expect(n.sorties).toBe(4);
    const p = newPlane(w, f);
    p.state = 'ready';
    sendFighters(w, [p], mid(), null, false);
    p.hp = 0; // (hit where it rolls: it does not get away)
    run(12);
    expect(w.planes.includes(p)).toBe(false);
    expect([n.sorties, n.lost]).toEqual([4, 1]);
    Object.assign(of(f)[0], { ship: 999_999 }); // (hers has gone down)
    airSecond(w);
    expect(n.lost).toBe(2);
  });

  it('a carrier has a scout, two fighters and two attackers', () => {
    expect(SHIP_AIR.carries.carrier!.map((c) => [c.kind, c.n])).toEqual([['recon', 1], ['fighter', 2], ['attack', 2]]);
    expect(wingsOf(fresh().world, 0)).toEqual([]);
  });
});
