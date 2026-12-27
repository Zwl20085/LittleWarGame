import { describe, expect, it } from 'vitest';
import { BattleListener } from '../src/audio/battle';
import { CATS, heCategory, weaponCategory } from '../src/audio/battleCats';
import { newEar } from '../src/audio/distance';
import type { Mixer, PlayReq } from '../src/audio/mixer';
import { newPlaced, placeShot, ShotQueue, SHOTS, zoomLevel } from '../src/audio/shots';
import { PRIO, VoicePool } from '../src/audio/voices';
import { AIR } from '../src/sim/airTable';
import type { CameraRig } from '../src/render/camera';
import type { FxEvent } from '../src/sim/types';
import type { World } from '../src/sim/world';

const DEFAULT_H = 160;

describe('shot placement', () => {
  const ear = newEar();
  ear.halfH = DEFAULT_H;

  it('keeps every shot in view loud and in time with its flash at the default zoom', () => {
    for (const [x, z] of [[0, 0], [280, 0], [0, 200], [-280, -200]]) {
      const p = placeShot(ear, x, z, 1, newPlaced());
      expect(p.inView).toBe(true);
      expect(p.gain).toBeGreaterThan(0.5);
      expect(p.delay).toBeLessThanOrEqual(SHOTS.maxViewDelayS);
    }
  });

  it('drops off outside the view, less for powerful sources, and arrives late', () => {
    const rifle = placeShot(ear, 1000, 0, 1, newPlaced());
    const how = placeShot(ear, 1000, 0, 4, newPlaced());
    expect(rifle.inView).toBe(false);
    expect(rifle.gain).toBeLessThan(0.05);
    expect(how.gain).toBeGreaterThan(rifle.gain * 3);
    expect(how.delay).toBeGreaterThan(1);
  });

  it('is continuous at the view edge and quieter further out', () => {
    const edge = ear.halfH * ear.aspect;
    const a = placeShot(ear, edge - 0.1, 0, 1, newPlaced());
    const b = placeShot(ear, edge + 0.1, 0, 1, newPlaced());
    expect(Math.abs(a.gain - b.gain)).toBeLessThan(0.01);
    expect(Math.abs(a.delay - b.delay)).toBeLessThan(SHOTS.maxViewDelayS + 0.01);
    expect(zoomLevel(14)).toBe(1);
    expect(zoomLevel(5000)).toBe(0.35);
    expect(zoomLevel(250)).toBeLessThan(zoomLevel(160));
  });
});

describe('shot queue', () => {
  it('hands out shots in view before louder ones outside it, and forgets stale ones', () => {
    const q = new ShotQueue(2, 2);
    const p = newPlaced();
    const put = (gain: number, inView: boolean): boolean => q.push(1, Object.assign(p, { gain, inView }));
    expect(put(0.9, false)).toBe(true);
    expect(put(0.3, true)).toBe(true);
    expect(put(0.1, false)).toBe(false);
    expect(put(0.5, true)).toBe(true);
    expect(q.best(0)).toBe(-1);
    const out = newPlaced();
    expect(q.read(q.best(1), out).gain).toBe(0.5);
    q.drop(q.best(1));
    expect(q.read(q.best(1), out).gain).toBe(0.3);
    q.tick(SHOTS.staleS + 0.01);
    expect(q.best(1)).toBe(-1);
  });
});

describe('voice pool: a tail makes room', () => {
  it('a full category gives up a voice past its body, or one outside the view, never a fresh equal one', () => {
    const p = new VoicePool(8, 8);
    p.commit(p.claim(0, PRIO.near, 3, 1, 1).slot, 4, PRIO.near, 3, 0.5);
    expect(p.claim(0.2, PRIO.near, 3, 1, 1).slot).toBe(-1);
    const tail = p.claim(0.6, PRIO.near, 3, 1, 1);
    expect(tail.slot).toBe(tail.victim);
    expect(tail.victim).toBeGreaterThanOrEqual(0);
    p.commit(tail.slot, 5, PRIO.distant, 3, 5);
    expect(p.claim(1, PRIO.near, 3, 1, 1).victim).toBeGreaterThanOrEqual(0);
    expect(p.claim(1, PRIO.distant, 3, 1, 1).slot).toBe(-1);
  });
});

/** Mixer stand-in: the real voice budget, a clock, and a log of what started. */
function fakeMix(): { mix: Mixer; ctx: { currentTime: number }; played: PlayReq[] } {
  const pool = new VoicePool();
  const ctx = { currentTime: 0 };
  const played: PlayReq[] = [];
  const mix = {
    ctx,
    loop: () => null,
    catCount: (c: number) => pool.catCount(ctx.currentTime, c),
    play: (q: PlayReq) => {
      const c = pool.claim(ctx.currentTime, q.prio, q.cat, q.catMax, q.gain);
      if (c.slot < 0) return false;
      pool.commit(c.slot, ctx.currentTime + 4, q.prio, q.cat, ctx.currentTime + q.body);
      played.push({ ...q });
      return true;
    },
  };
  return { mix: mix as unknown as Mixer, ctx, played };
}

function fight(halfH: number, seconds: number, events: (t: number, frame: number) => FxEvent[]): { played: PlayReq[]; l: BattleListener } {
  const { mix, ctx, played } = fakeMix();
  const l = new BattleListener(mix);
  const w = { fx: [] as FxEvent[], aliveUnits: [], projectiles: [], bombs: [], terrain: { buildingH: () => 0, heightAt: () => 0 }, data: { rules: { simulation: { gravity_mps2: 9.81 } } } };
  const rig = { target: { x: 0, y: 0, z: 0 }, yaw: Math.PI / 2, elevationDeg: 45, halfHeight: halfH, aspect: 16 / 9 } as unknown as CameraRig;
  for (let f = 0; f < seconds * 60; f++) {
    ctx.currentTime = f / 60;
    w.fx = events(f / 60, f);
    l.update(1 / 60, w as unknown as World, rig, false, true);
  }
  return { played, l };
}

const muzzle = (weapon: string, x: number, z = 0): FxEvent => ({ t: 'muzzle', pos: { x, y: 0, z }, dir: 0, big: false, weapon });
const count = (p: readonly PlayReq[], weapon: string): number => p.filter((q) => q.cat === weaponCategory(weapon, false)).length;

describe('battle listener', () => {
  const WEAPONS = ['rifle', 'mg', 'coax_mg', 'light_cannon', 'medium_cannon', 'heavy_cannon', 'at_cannon', 'mortar_shell', 'howitzer_shell'];

  it('voices every weapon fired in view, at every zoom', () => {
    for (const halfH of [14, DEFAULT_H, 457, 900]) {
      for (const weapon of WEAPONS) {
        const { played } = fight(halfH, 10, (_t, f) => (f % 120 === 0 ? [muzzle(weapon, 10)] : []));
        expect(count(played, weapon), `${weapon} at ${halfH}`).toBe(5);
      }
    }
  });

  it('several simultaneous shots become several voices', () => {
    const { played } = fight(DEFAULT_H, 2, (_t, f) => (f === 30 ? [0, 20, 40, 60].map((x) => muzzle('rifle', x)) : []));
    expect(played.length).toBe(4);
  });

  it('fire all over the map does not starve the fight in view', () => {
    const { played } = fight(DEFAULT_H, 20, (_t, f) => [
      ...(f % 3 === 0 ? [muzzle('medium_cannon', 900 + (f % 7) * 40)] : []),
      ...(f % 60 === 30 ? [muzzle('medium_cannon', 50)] : []),
    ]);
    const near = played.filter((q) => q.pan > 0 && q.pan < 0.3);
    expect(near.length).toBeGreaterThanOrEqual(18);
  });

  it('shell bursts are voiced and louder than rifle fire', () => {
    const { played } = fight(DEFAULT_H, 6, (_t, f) => (f % 120 === 0 ? [
      { t: 'explosion', pos: { x: 20, y: 0, z: 0 }, radius: 18, kind: 'shell' },
      { t: 'explosion', pos: { x: -20, y: 0, z: 0 }, radius: 12, kind: 'shell' },
      muzzle('rifle', 0),
    ] : []));
    const of = (id: string): PlayReq[] => played.filter((q) => q.id === id);
    expect(of('expHeavy').length).toBe(3);
    expect(of('expMortar').length).toBe(3);
    expect(of('expHeavy')[0].gain).toBeGreaterThan(of('rifleCrack')[0].gain * 1.3);
  });

  it('rounds that miss are heard striking the ground, hits are not', () => {
    const shot = (hit: boolean): FxEvent => ({ t: 'tracer', from: { x: 0, y: 0, z: 0 }, to: { x: 30, y: 0, z: 0 }, hit, weapon: 'rifle' });
    expect(fight(DEFAULT_H, 4, (_t, f) => (f % 60 === 0 ? [shot(false)] : [])).played.map((q) => q.id)).toEqual(Array(4).fill('bulletHit'));
    expect(fight(DEFAULT_H, 4, (_t, f) => (f % 60 === 0 ? [shot(true)] : [])).played.length).toBe(0);
  });

  it('plays single reports, never canned volley clips, and counts what is heard in view', () => {
    for (const c of CATS) for (const id of [c.close, c.mid, c.far]) expect(id).not.toBe('rifleVolley');
    const { l } = fight(DEFAULT_H, 3, (_t, f) => (f % 30 === 0 ? [muzzle('rifle', 0), muzzle('rifle', 2000)] : []));
    expect(l.totals().rifle.view).toBe(6);
    expect(l.totals().rifle.viewPlay).toBe(6);
  });
});

describe('incoming shells and bombs', () => {
  it('whistle for as long as they still fly, at every game speed', () => {
    for (const [speed, fall] of [[1, 12], [3, 12], ...[AIR.bombFallS, AIR.bombFallS + 0.2].flatMap((s) => [[1, s], [2, s], [3, s]])]) {
      const { mix, ctx, played } = fakeMix();
      const l = new BattleListener(mix);
      const w = { time: 0, fx: [], aliveUnits: [], projectiles: [], bombs: [{ x: 10, z: 0, at: fall }], terrain: { buildingH: () => 0, heightAt: () => 0 }, data: { rules: { simulation: { gravity_mps2: 9.81 } } } };
      const rig = { target: { x: 0, y: 0, z: 0 }, yaw: Math.PI / 2, elevationDeg: 45, halfHeight: DEFAULT_H, aspect: 16 / 9 } as unknown as CameraRig;
      let began = -1;
      for (let f = 0; w.time < fall; f++) {
        ctx.currentTime = f / 60;
        w.time = (f * speed) / 60;
        l.update(1 / 60, w as unknown as World, rig, false, true, speed);
        if (began < 0 && played.length) began = ctx.currentTime;
      }
      expect(played.map((q) => q.id), `speed ${speed}`).toEqual(['mortarWhistle']);
      const flight = fall / speed - began;
      expect((1.5 - played[0].from) / played[0].rate, `speed ${speed}, fall ${fall}`).toBeCloseTo(flight, 1);
    }
  });
});

describe('grenade bursts (6.0 stage E)', () => {
  it('share one category that starts at most 4 sounds in 200 ms and holds at most 4 voices', () => {
    const c = CATS.find((x) => x.name === 'expSmall')!;
    expect(heCategory(2)).toBe(CATS.indexOf(c)); // closeAssault.ts: radius 2, kind 'he'
    expect(Math.ceil(0.2 / c.cd[0])).toBeLessThanOrEqual(4);
    expect(c.max).toBeLessThanOrEqual(4);
  });
});
