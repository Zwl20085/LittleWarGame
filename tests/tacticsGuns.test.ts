import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import type { FrontInfo } from '../src/sim/frontai';
import type { Front, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import { TACTICS } from '../src/sim/tacticsTable';
import { heightAdvantageAt } from '../src/sim/tacticsHeight';

/**
 * 5.1 tactics: howitzers and mortars on heights (tacticsHeight wide posts and local heights,
 * tacticsCrew walks, behaviorCrew.thinkArtillery). Split out of tactics.test.ts (file size); the
 * same fixture: generated map seed 7, starting armies removed, a minute between cases.
 */
const data = loadGameData();
const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
const w = m.world;
const t = w.terrain;
w.tick = 20 * 200; // t = 200 s: timers start well clear of zero
/** Ground a gun crew can walk to from the capital (6.0 map: the best hill of the search was a top cut off by its own slopes). */
const crewNav = w.nav(false, data.units.get('howitzer')!.maxSlopeDeg);
const crewHome = crewNav.regionFrom(w.cityOf(0).exit);
const crewGround = (x: number, z: number): boolean => crewNav.regionAt({ x, z }) === crewHome;
/** 6.0: a post is ground the gun can reach from where it stands (tacticsHeight.standable asks standPoint): the order goes to the post itself. */
const walkGoal = (_u: Unit, post: V2): V2 => post;

const mine: Unit[] = [];
function place(u: Unit, p: V2): Unit {
  u.pos.x = p.x; u.pos.z = p.z; u.prev.x = p.x; u.prev.z = p.z;
  u.y = t.heightAt(p.x, p.z);
  u.cover = u.def.kind === 'vehicle' ? 0 : t.coverAt(p.x, p.z);
  u.moving = false;
  mine.push(u);
  w.spatial.rebuild(mine);
  return u;
}
const spawn = (owner: number, id: string, p: V2): Unit => place(w.spawnUnit(owner, id, p, 0), p);
const shoot = (u: Unit, supp = 0): void => { u.lastSuppressedAt = w.time - 0.5; u.suppression = supp; };
const front = (over: Partial<Front> = {}): Front => ({ ...w.factions[0].fronts[0], slots: {}, posture: 'hold', ...over } as Front);
/** Fake enemy-distance grid: every point `d` metres from enemy ground. */
const fakeFrontInfo = (f: number, d: number): void => {
  w.frontInfo[f] = { cells: [], enemyDist: new Float32Array([d]), nx: 1, nz: 1, cell: 1e6 } as FrontInfo;
};

beforeEach(() => {
  for (const u of mine) { u.hp = 0; w.units.delete(u.id); }
  mine.length = 0;
  for (const u of w.aliveUnits) u.hp = 0; // no starting armies in the way
  w.spatial.rebuild(mine);
  w.frontInfo = [];
  w.tick += 20 * 60; // a minute between cases: old bursts, ledgers and memos lapse
});

describe('5.1 tactics: gun crews post on heights (wide search)', () => {
  it('a battery 250 m in front of a hill ends on it, observing (opticsR > 0) and still in range; no churn on a 50 m line shift', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const { artilleryOpticsR } = await import('../src/sim/vision');
    const { visionRules } = await import('../src/sim/visionRules');
    const v = visionRules(w.data.rules);
    const optics = v.artillery.optics_m.howitzer;
    // A hill top that clears the optics rule over the howitzer's optics ring.
    let H: V2 | null = null;
    let ha = -Infinity;
    for (let x = 500; x < t.width - 500; x += 50) for (let z = 500; z < t.depth - 500; z += 50) {
      if (t.groundAt(x, z) !== Ground.Open || t.buildingH(x, z) > 0 || !crewGround(x, z)) continue;
      const a = heightAdvantageAt(w, x, z, optics);
      if (a > ha) { ha = a; H = { x, z }; }
    }
    expect(ha).toBeGreaterThanOrEqual(v.artillery.min_advantage_m);
    const how = spawn(0, 'howitzer', H!);
    const range = how.primary!.range;
    // The enemy 500 m from the hill; the usual post 250 m in front of the hill toward it.
    let ok = false;
    for (let i = 0; i < 16 && !ok; i++) {
      const a = (i * Math.PI) / 8;
      const base = { x: H!.x + Math.cos(a) * 250, z: H!.z + Math.sin(a) * 250 };
      const enemy = { x: H!.x + Math.cos(a) * 500, z: H!.z + Math.sin(a) * 500 };
      if (!t.inBounds(enemy.x, enemy.z) || !t.inBounds(base.x, base.z)) continue;
      place(how, base);
      const p = gunHeightPost(w, how, base, enemy, base);
      if (!p) continue;
      ok = true;
      expect(artilleryOpticsR(v, 'howitzer', heightAdvantageAt(w, p.x, p.z, optics))).toBeGreaterThan(0);
      expect(dist(p, enemy)).toBeLessThanOrEqual(range * TACTICS.gunInRangeK + 1e-6);
      expect(dist(p, base)).toBeLessThanOrEqual(TACTICS.gunWideR + 1e-6);
      // The front's fight point moves 50 m: the same post (no re-post churn).
      const shifted = { x: base.x + 50, z: base.z };
      expect(gunHeightPost(w, how, base, enemy, shifted)).toBe(p);
    }
    expect(ok).toBe(true);
  });
  it('no height within reach: the usual post (null)', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const { visionRules } = await import('../src/sim/visionRules');
    const v = visionRules(w.data.rules);
    // This map has hills everywhere within 350 m; make every height fall short of the optics rule.
    const art = v.artillery as { min_advantage_m: number };
    const keep = art.min_advantage_m;
    art.min_advantage_m = 1e6;
    try {
      const base = { x: t.width / 2, z: t.depth / 2 };
      const mortar = spawn(0, 'mortar', base);
      expect(gunHeightPost(w, mortar, base, { x: base.x + 200, z: base.z }, base)).toBeNull();
    } finally {
      art.min_advantage_m = keep;
    }
  });
});

describe('5.1 tactics: guns use their height posts', () => {
  const opticsHill = async (id: 'howitzer' | 'mortar'): Promise<V2> => {
    const { visionRules } = await import('../src/sim/visionRules');
    const optics = visionRules(w.data.rules).artillery.optics_m[id];
    let H: V2 = { x: 0, z: 0 };
    let ha = -Infinity;
    for (let x = 600; x < t.width - 600; x += 50) for (let z = 600; z < t.depth - 600; z += 50) {
      if (t.groundAt(x, z) !== Ground.Open || t.buildingH(x, z) > 0 || !crewGround(x, z)) continue;
      const a = heightAdvantageAt(w, x, z, optics);
      if (a > ha) { ha = a; H = { x, z }; }
    }
    return H;
  };
  /** A bearing from H with both points in bounds. */
  const bearing = (H: V2, far: number): number => {
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8;
      if (t.inBounds(H.x + Math.cos(a) * far, H.z + Math.sin(a) * far) && t.inBounds(H.x - Math.cos(a) * far, H.z - Math.sin(a) * far)) return a;
    }
    return 0;
  };

  it('a gun walks to its height post before setting up; not under fire, not when the target would leave range, not too far', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const { walkToHeight } = await import('../src/sim/tacticsCrew');
    const H = await opticsHill('howitzer');
    const a = bearing(H, 520);
    const base = { x: H.x + Math.cos(a) * 250, z: H.z + Math.sin(a) * 250 };
    const enemy = { x: H.x + Math.cos(a) * 500, z: H.z + Math.sin(a) * 500 };
    const how = spawn(0, 'howitzer', base);
    const p = gunHeightPost(w, how, base, enemy, base);
    expect(p).not.toBeNull();
    expect(walkToHeight(w, how, null)).toBe(true);
    expect(how.status).toBe('status.toHeight');
    expect(dist(how.dest!, walkGoal(how, p!))).toBeLessThan(5);
    // Under fire: stays and fights where it is.
    shoot(how, 5);
    expect(walkToHeight(w, how, null)).toBe(false);
    how.lastSuppressedAt = -1e9;
    // Its target would be out of range from the post: fires from here.
    const far = how.primary!.range + 80;
    const foe = spawn(1, 'infantry', { x: p!.x + Math.cos(a) * far, z: p!.z + Math.sin(a) * far });
    expect(dist(p!, foe.pos)).toBeGreaterThan(how.primary!.range * TACTICS.gunInRangeK);
    expect(walkToHeight(w, how, foe)).toBe(false);
    // On the post: nothing to do.
    place(how, p!);
    expect(walkToHeight(w, how, null)).toBe(false);
  });

  it('with no fight to deploy on, the battery still asks for a height post near its line-based post', async () => {
    const { thinkArtillery } = await import('../src/sim/behaviorCrew');
    const { gunPostOf } = await import('../src/sim/tacticsHeight');
    const H = await opticsHill('howitzer');
    const how = spawn(0, 'howitzer', H);
    const s = front({ front: { x: H.x + 200, z: H.z }, targetPos: { x: H.x + 600, z: H.z }, op: '' as Front['op'] });
    expect(gunPostOf(how)).toBeUndefined();
    thinkArtillery(w, how, s);
    expect(gunPostOf(how)).not.toBeUndefined();
  });

  it('a mortar searches from a point nearer the enemy: it finds a height in range from a usual post out of range', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const H = await opticsHill('mortar');
    const a = bearing(H, 500);
    const base = { x: H.x - Math.cos(a) * (TACTICS.gunWideR + 40), z: H.z - Math.sin(a) * (TACTICS.gunWideR + 40) };
    const enemy = { x: H.x + Math.cos(a) * 240, z: H.z + Math.sin(a) * 240 };
    const mortar = spawn(0, 'mortar', base);
    const p = gunHeightPost(w, mortar, base, enemy, base);
    // The usual post is out of range of the enemy (630 m vs 330 m): searched from the usual post the
    // in-range band would be a sliver at the edge; from the forward centre the mortar finds a height in range.
    expect(dist(base, enemy)).toBeGreaterThan(mortar.primary!.range);
    expect(p).not.toBeNull();
    expect(dist(p!, enemy)).toBeLessThanOrEqual(mortar.primary!.range * TACTICS.gunInRangeK + 1e-6);
  });

  // ---- tactics round 2 (probe: posts lived a median 13-45 s; holding guns never found a height) ----
  const hillCase = async (): Promise<{ H: V2; a: number; base: V2; enemy: V2; how: Unit; p: V2 }> => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const H = await opticsHill('howitzer');
    const a = bearing(H, 520);
    const base = { x: H.x + Math.cos(a) * 250, z: H.z + Math.sin(a) * 250 };
    const enemy = { x: H.x + Math.cos(a) * 500, z: H.z + Math.sin(a) * 500 };
    const how = spawn(0, 'howitzer', base);
    const p = gunHeightPost(w, how, base, enemy, base)!;
    expect(p).not.toBeNull();
    return { H, a, base, enemy, how, p };
  };

  it('reach: range x gunInRangeK, or the usual post\'s own distance when farther; holding adds gunHoldBackM', async () => {
    const { gunReach } = await import('../src/sim/tacticsHeight');
    const o = { x: 0, z: 0 };
    expect(gunReach(560, { x: 300, z: 0 }, o, false)).toBeCloseTo(560 * TACTICS.gunInRangeK, 6);
    expect(gunReach(560, { x: 700, z: 0 }, o, false)).toBeCloseTo(700, 6);
    // Holding: the "enemy" is the front point 1000 m ahead; a post may stand gunHoldBackM farther back than the usual post.
    expect(gunReach(330, { x: 1000, z: 0 }, o, true)).toBeCloseTo(1000 + TACTICS.gunHoldBackM, 6);
  });

  it('a post survives the fight point jumping between hot spots, and the enemy mass drifting out of reach for gunPostMinHoldS', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const { base, enemy, how, p, a } = await hillCase();
    // The fight point jumps 300 m (another hot spot is now the nearest): same post object.
    const jumped = { x: base.x - Math.sin(a) * 300, z: base.z + Math.cos(a) * 300 };
    expect(gunHeightPost(w, how, base, enemy, jumped)).toBe(p);
    // The enemy mass drifts 400 m away (and the usual post with it, 0.7 x range short of it): still
    // kept inside the minimum hold, out of reach though it is...
    const gone = { x: enemy.x + Math.cos(a) * 400, z: enemy.z + Math.sin(a) * 400 };
    const r = how.primary!.range;
    const base2 = { x: gone.x - Math.cos(a) * r * 0.7, z: gone.z - Math.sin(a) * r * 0.7 };
    expect(dist(p, gone)).toBeGreaterThan(r * TACTICS.gunInRangeK * TACTICS.gunKeepRangeK);
    w.tick += 20 * (TACTICS.gunPostMinHoldS - 10);
    expect(gunHeightPost(w, how, base2, gone, jumped)).toBe(p);
    // ...and re-searched after it.
    w.tick += 20 * 20;
    expect(gunHeightPost(w, how, base2, gone, jumped)).not.toBe(p);
  });

  it('a post is dropped once enemy ground came gunRepostM / 2 nearer to it', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    fakeFrontInfo(0, 400);
    const { base, enemy, how, p } = await hillCase();
    fakeFrontInfo(0, 400 - TACTICS.gunRepostM / 2 + 10);
    expect(gunHeightPost(w, how, base, enemy, base)).toBe(p);
    fakeFrontInfo(0, 400 - TACTICS.gunRepostM / 2 - 10);
    expect(gunHeightPost(w, how, base, enemy, base)).not.toBe(p);
  });

  it('"no height" is re-searched after gunRetryS (it used to stick until the fight point moved 200 m)', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const { visionRules } = await import('../src/sim/visionRules');
    const art = visionRules(w.data.rules).artillery as { min_advantage_m: number };
    const H = await opticsHill('howitzer');
    const a = bearing(H, 520);
    const base = { x: H.x + Math.cos(a) * 250, z: H.z + Math.sin(a) * 250 };
    const enemy = { x: H.x + Math.cos(a) * 500, z: H.z + Math.sin(a) * 500 };
    const how = spawn(0, 'howitzer', base);
    const keep = art.min_advantage_m;
    art.min_advantage_m = 1e6;
    try {
      expect(gunHeightPost(w, how, base, enemy, base)).toBeNull();
    } finally {
      art.min_advantage_m = keep;
    }
    w.tick += 20 * (TACTICS.gunRetryS - 5);
    expect(gunHeightPost(w, how, base, enemy, base)).toBeNull();
    w.tick += 20 * 10;
    expect(gunHeightPost(w, how, base, enemy, base)).not.toBeNull();
  });

  it('holding front: a battery far behind its front point still finds a height (reach from the usual post, not range of the front point)', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const H = await opticsHill('howitzer');
    const a = bearing(H, 900);
    const base = { x: H.x - Math.cos(a) * 100, z: H.z - Math.sin(a) * 100 };
    const frontPt = { x: H.x + Math.cos(a) * 800, z: H.z + Math.sin(a) * 800 };
    const how = spawn(0, 'howitzer', base);
    expect(dist(base, frontPt)).toBeGreaterThan(how.primary!.range);
    const p = gunHeightPost(w, how, base, frontPt, frontPt, true);
    expect(p).not.toBeNull();
    expect(dist(p!, frontPt)).toBeLessThanOrEqual(dist(base, frontPt) + TACTICS.gunHoldBackM + 1e-6);
  });

  it('gunHeightNear: a spot 35-80 m off the hilltop that still has optics; none when nothing qualifies', async () => {
    const { gunHeightNear } = await import('../src/sim/tacticsHeight');
    const { unitSight } = await import('../src/sim/vision');
    const { visionRules } = await import('../src/sim/visionRules');
    const H = await opticsHill('howitzer');
    const how = spawn(0, 'howitzer', H);
    const q = gunHeightNear(w, how, H, TACTICS.gunScootMinM, TACTICS.gunScootMaxM);
    expect(q).not.toBeNull();
    expect(dist(q!, H)).toBeGreaterThanOrEqual(TACTICS.gunScootMinM - 1e-6);
    expect(dist(q!, H)).toBeLessThanOrEqual(TACTICS.gunScootMaxM + 1e-6);
    place(how, q!);
    expect(unitSight(w, how).opticsR).toBeGreaterThan(0);
    const art = visionRules(w.data.rules).artillery as { min_advantage_m: number };
    const keep = art.min_advantage_m;
    art.min_advantage_m = 1e6;
    try {
      expect(gunHeightNear(w, how, H, 0, TACTICS.gunScootMinM)).toBeNull();
    } finally {
      art.min_advantage_m = keep;
    }
  });

  it('shoot-and-scoot from a height post stays on the height and the post moves with the gun', async () => {
    const { thinkArtillery } = await import('../src/sim/behaviorCrew');
    const { gunPostOf } = await import('../src/sim/tacticsHeight');
    const { unitSight } = await import('../src/sim/vision');
    const { base, enemy, how, p } = await hillCase();
    place(how, p);
    how.setup = 'set';
    how.salvos = 6;
    const s = front({ front: base, targetPos: enemy, op: '' as Front['op'] });
    thinkArtillery(w, how, s);
    expect(how.status).toBe('status.relocating');
    const q = gunPostOf(how)!;
    expect(dist(q, p)).toBeGreaterThanOrEqual(TACTICS.gunScootMinM - 1e-6);
    expect(dist(how.dest!, q)).toBeLessThan(25);
    place(how, q);
    expect(unitSight(w, how).opticsR).toBeGreaterThan(0);
  });

  it('6.0: a mortar with a target sets up where it stands; without the rule it walks on to its height post', async () => {
    const { thinkArtillery } = await import('../src/sim/behaviorCrew');
    const { ARTY_AIM_AB } = await import('../src/sim/artilleryAim');
    const { adoptGunPost } = await import('../src/sim/tacticsHeight');
    const { base, enemy, how } = await hillCase();
    const run = (stay: boolean): string => {
      ARTY_AIM_AB.stay = stay;
      try {
        const at = w.navFor(how).reachableNear(base, crewHome, 60)!;
        const m = spawn(0, 'mortar', at);
        const foe = spawn(1, 'infantry', { x: at.x + 200, z: at.z });
        w.spatial.rebuild([...w.units.values()]);
        w.visibleTo[0].add(foe.id);
        adoptGunPost(w, m, { x: at.x + 60, z: at.z });
        m.setup = 'packed';
        thinkArtillery(w, m, front({ front: base, targetPos: enemy, op: '' as Front['op'] }));
        expect(m.targetId).toBe(foe.id);
        m.hp = 0;
        foe.hp = 0;
        return m.status;
      } finally {
        ARTY_AIM_AB.stay = false;
      }
    };
    expect(run(true)).not.toBe('status.toHeight');
    expect(run(false)).toBe('status.toHeight');
  });

  it('a gun set up off its height post with nothing to shoot packs and walks to the post', async () => {
    const { thinkArtillery } = await import('../src/sim/behaviorCrew');
    const { base, enemy, how, p } = await hillCase();
    // 6.0: posts are ground the gun can reach (standable asks standPoint; the nearest height here was a cut-off top),
    // so the post lies farther from `base`: the gun is set up within gunSetWalkMaxM of it, on the way there.
    const k = Math.min(1, (TACTICS.gunSetWalkMaxM - 20) / dist(base, p));
    place(how, w.navFor(how).reachableNear({ x: p.x + (base.x - p.x) * k, z: p.z + (base.z - p.z) * k }, crewHome, 40)!);
    how.setup = 'set';
    const s = front({ front: base, targetPos: enemy, op: '' as Front['op'] });
    thinkArtillery(w, how, s);
    expect(how.status).toBe('status.toHeight');
  });

  it('...but not from farther than gunSetWalkMaxM (it would lose its fire between targets for a long walk)', async () => {
    const { thinkArtillery } = await import('../src/sim/behaviorCrew');
    const { base, enemy, how, p, a } = await hillCase();
    const far = TACTICS.gunSetWalkMaxM + 60;
    place(how, { x: p.x - Math.cos(a) * far, z: p.z - Math.sin(a) * far });
    how.setup = 'set';
    const s = front({ front: base, targetPos: enemy, op: '' as Front['op'] });
    thinkArtillery(w, how, s);
    expect(how.status).not.toBe('status.toHeight');
  });

  it('after the hold a post stays while enemy-held ground is within range x gunKeepRangeK, though the enemy mass drifted off', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const { base, enemy, how, p, a } = await hillCase();
    const r = how.primary!.range;
    const gone = { x: enemy.x + Math.cos(a) * 400, z: enemy.z + Math.sin(a) * 400 };
    const base2 = { x: gone.x - Math.cos(a) * r * 0.7, z: gone.z - Math.sin(a) * r * 0.7 };
    w.tick += 20 * (TACTICS.gunPostMinHoldS + 10);
    fakeFrontInfo(0, r * TACTICS.gunKeepRangeK - 20);
    expect(gunHeightPost(w, how, base2, gone, base2)).toBe(p);
    fakeFrontInfo(0, r * TACTICS.gunKeepRangeK + 20);
    expect(gunHeightPost(w, how, base2, gone, base2)).not.toBe(p);
    void base;
  });

  /**
   * A gun spot near the highest hill with no optics, a target 350 m beyond the hilltop, and the local
   * height a probe gun found from there (the hilltop itself is too steep for towed guns on this map).
   */
  const belowHill = async (): Promise<{ low: V2; aim: V2; q: V2 }> => {
    const { visionRules } = await import('../src/sim/visionRules');
    const { artilleryOpticsR } = await import('../src/sim/vision');
    const { gunLocalHeight } = await import('../src/sim/tacticsHeight');
    const v = visionRules(w.data.rules);
    const H = await opticsHill('howitzer');
    for (let k = 0; k < 16; k++) {
      const ux = Math.cos((k * Math.PI) / 8);
      const uz = Math.sin((k * Math.PI) / 8);
      for (let d = 60; d <= 400; d += 10) {
        const low = { x: H.x + ux * d, z: H.z + uz * d };
        const aim = { x: H.x - ux * 350, z: H.z - uz * 350 };
        if (!t.inBounds(low.x, low.z) || !t.inBounds(aim.x, aim.z) || artilleryOpticsR(v, 'howitzer', heightAdvantageAt(w, low.x, low.z, 230)) > 0) continue;
        const g = spawn(0, 'howitzer', low);
        if (!w.navFor(g).passable(low) || !crewGround(low.x, low.z)) continue;
        const q = gunLocalHeight(w, g, aim);
        g.hp = 0;
        if (q && Math.abs(q.x - low.x) > 20) return { low, aim, q };
        break;
      }
    }
    throw new Error('no low spot with a local height near the test hill');
  };

  it('local height: an engaged gun without optics walks a short way to a height that keeps its target in range (once per gunRetryS)', async () => {
    const { toLocalHeight } = await import('../src/sim/tacticsCrew');
    const { gunPostOf } = await import('../src/sim/tacticsHeight');
    const { unitSight } = await import('../src/sim/vision');
    const { low, aim } = await belowHill();
    const how = spawn(0, 'howitzer', low);
    const foe = spawn(1, 'infantry', aim);
    expect(unitSight(w, how).opticsR).toBe(0);
    expect(toLocalHeight(w, how, foe)).toBe(true);
    expect(how.status).toBe('status.toHeight');
    const q = gunPostOf(how)!;
    expect(dist(q, low)).toBeLessThanOrEqual(TACTICS.gunLocalR + 1e-6);
    expect(dist(q, foe.pos)).toBeLessThanOrEqual(how.primary!.range * TACTICS.gunInRangeK + 1e-6);
    place(how, q);
    expect(unitSight(w, how).opticsR).toBeGreaterThan(0);
    // Throttled: the same gun does not search again inside gunRetryS.
    place(how, low);
    expect(toLocalHeight(w, how, foe)).toBe(false);
  });

  it('local height: at most gunCloserM nearer enemy ground than where the gun stands (nearer heights off; on: down to gunNearGroundM); not under fire', async () => {
    const { gunLocalHeight, GUN_NEAR_AB } = await import('../src/sim/tacticsHeight');
    const { toLocalHeight } = await import('../src/sim/tacticsCrew');
    const { low, aim, q } = await belowHill();
    const foe = spawn(1, 'infantry', aim);
    // Two enemy-distance cells split half way (in x) between the gun spot and the local height.
    const c = (low.x + q.x) / 2;
    const gunCell = Math.floor(low.x / c);
    const split = (gunSide: number, otherSide: number): void => {
      w.frontInfo[0] = { cells: [], enemyDist: new Float32Array(gunCell === 0 ? [gunSide, otherSide] : [otherSide, gunSide]), nx: 2, nz: 1, cell: c } as FrontInfo;
    };
    expect(Math.floor(q.x / c)).toBe(1 - gunCell);
    GUN_NEAR_AB.on = false;
    try {
      const g1 = spawn(0, 'howitzer', low);
      split(400, 300); // the far side is 100 m nearer enemy ground: only spots on the gun's side
      const r1 = gunLocalHeight(w, g1, foe.pos);
      expect(r1 === null || Math.floor(r1.x / c) === gunCell).toBe(true);
    } finally {
      GUN_NEAR_AB.on = false;
    }
    // Nearer heights on (lead decision: off by default, switched on here): 300 m from enemy ground is
    // clear of gunNearGroundM, so the far side is allowed...
    GUN_NEAR_AB.on = true;
    const n1 = spawn(0, 'howitzer', low);
    split(400, 300);
    const r1n = gunLocalHeight(w, n1, foe.pos);
    expect(r1n).not.toBeNull();
    expect(Math.floor(r1n!.x / c)).toBe(1 - gunCell);
    // ...but not below gunNearGroundM.
    const n2 = spawn(0, 'howitzer', low);
    split(400, TACTICS.gunNearGroundM - 20);
    const r2 = gunLocalHeight(w, n2, foe.pos);
    GUN_NEAR_AB.on = false;
    expect(r2 === null || Math.floor(r2.x / c) === gunCell).toBe(true);
    const g2 = spawn(0, 'howitzer', low);
    split(300, 400);
    expect(gunLocalHeight(w, g2, foe.pos)).not.toBeNull();
    const g3 = spawn(0, 'howitzer', low);
    shoot(g3, 5);
    expect(toLocalHeight(w, g3, foe)).toBe(false);
  });
});

describe('5.1 tactics round 3: howitzers may take a height nearer the enemy (owner decision)', () => {
  // Lead decision: GUN_NEAR_AB is off by default (post life fell below 150 s); these cases switch it on.
  beforeEach(async () => { (await import('../src/sim/tacticsHeight')).GUN_NEAR_AB.on = true; });
  afterEach(async () => { (await import('../src/sim/tacticsHeight')).GUN_NEAR_AB.on = false; });
  /** Enemy-distance grid of 32 m cells: every cell's distance to `enemy` (enemy ground starts there). */
  const gradFrontInfo = (f: number, enemy: V2): void => {
    const cell = 32;
    const nx = Math.ceil(t.width / cell);
    const nz = Math.ceil(t.depth / cell);
    const d = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) d[j * nx + i] = Math.hypot((i + 0.5) * cell - enemy.x, (j + 0.5) * cell - enemy.z);
    w.frontInfo[f] = { cells: [], enemyDist: d, nx, nz, cell } as FrontInfo;
  };
  /** The best optics hill, a bearing with room, the usual post 300 m behind it and the enemy 420 m ahead. */
  const nearCase = async (): Promise<{ H: V2; base: V2; enemy: V2; how: Unit }> => {
    const { visionRules } = await import('../src/sim/visionRules');
    const optics = visionRules(w.data.rules).artillery.optics_m.howitzer;
    let H: V2 = { x: 0, z: 0 };
    let ha = -Infinity;
    for (let x = 600; x < t.width - 600; x += 50) for (let z = 600; z < t.depth - 600; z += 50) {
      if (t.groundAt(x, z) !== Ground.Open || t.buildingH(x, z) > 0 || !crewGround(x, z)) continue;
      const a = heightAdvantageAt(w, x, z, optics);
      if (a > ha) { ha = a; H = { x, z }; }
    }
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8;
      const base = { x: H.x - Math.cos(a) * 300, z: H.z - Math.sin(a) * 300 };
      const enemy = { x: H.x + Math.cos(a) * 420, z: H.z + Math.sin(a) * 420 };
      if (!t.inBounds(base.x, base.z) || !t.inBounds(enemy.x, enemy.z) || !crewGround(base.x, base.z)) continue;
      gradFrontInfo(0, enemy);
      return { H, base, enemy, how: spawn(0, 'howitzer', base) };
    }
    throw new Error('no bearing with room around the test hill');
  };

  it('nearer rule: with the switch on a howitzer takes a height nearer enemy ground than usual post - gunCloserM; off, it does not', async () => {
    const { gunHeightPost, GUN_NEAR_AB } = await import('../src/sim/tacticsHeight');
    const { enemyDistance } = await import('../src/sim/frontai');
    const { base, enemy, how } = await nearCase();
    const floor = enemyDistance(w, 0, base) - TACTICS.gunCloserM;
    expect(GUN_NEAR_AB.on).toBe(true);
    const p = gunHeightPost(w, how, base, enemy, base);
    expect(p).not.toBeNull();
    expect(enemyDistance(w, 0, p!)).toBeLessThan(floor);
    expect(enemyDistance(w, 0, p!)).toBeGreaterThanOrEqual(TACTICS.gunNearGroundM);
    // Off: the old floor holds.
    GUN_NEAR_AB.on = false;
    const how2 = spawn(0, 'howitzer', base);
    const q = gunHeightPost(w, how2, base, enemy, base);
    expect(q === null || enemyDistance(w, 0, q) >= floor).toBe(true);
  });

  it('nearer rule: a post nearer than the round 2 floor is never inside direct-fire reach (range + gunNearMarginM) of a known enemy', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const { enemyDistance } = await import('../src/sim/frontai');
    const { base, enemy, how } = await nearCase();
    const floor = enemyDistance(w, 0, base) - TACTICS.gunCloserM;
    const p0 = gunHeightPost(w, how, base, enemy, base)!;
    expect(p0).not.toBeNull();
    expect(enemyDistance(w, 0, p0)).toBeLessThan(floor);
    // A known MG team 100 m from the free choice: the new choice is either clear of it or no nearer than the old floor.
    const mg = spawn(1, 'mg', { x: p0.x + 100, z: p0.z });
    const how2 = spawn(0, 'howitzer', base);
    const p = gunHeightPost(w, how2, base, enemy, base);
    expect(p).not.toEqual(p0);
    if (p && enemyDistance(w, 0, p) < floor) expect(dist(p, mg.pos)).toBeGreaterThan(mg.primary!.range + TACTICS.gunNearMarginM);
  });

  it('no post is taken inside a known enemy\'s range + gunLeaveMarginM (it would be left on the next think), nearer or not', async () => {
    const { gunHeightPost } = await import('../src/sim/tacticsHeight');
    const { base, enemy } = await nearCase();
    fakeFrontInfo(0, 400); // flat enemy distance: every spot clears the round 2 floor
    const how = spawn(0, 'howitzer', base);
    const p0 = gunHeightPost(w, how, base, enemy, base)!;
    expect(p0).not.toBeNull();
    const foe = spawn(1, 'infantry', { x: p0.x + 100, z: p0.z });
    const how2 = spawn(0, 'howitzer', base);
    const p = gunHeightPost(w, how2, base, enemy, base);
    if (p) expect(dist(p, foe.pos)).toBeGreaterThan(foe.primary!.range + TACTICS.gunLeaveMarginM);
  });

  it('leave on danger: a known enemy closing inside range + gunLeaveMarginM of the post drops it, even inside the minimum hold', async () => {
    const { gunHeightPost, gunPostOf } = await import('../src/sim/tacticsHeight');
    const { base, enemy, how } = await nearCase();
    const p = gunHeightPost(w, how, base, enemy, base)!;
    expect(p).not.toBeNull();
    // A rifle squad 450 m off: no danger, post kept.
    const far = spawn(1, 'infantry', { x: p.x, z: p.z + 450 });
    expect(gunHeightPost(w, how, base, enemy, base)).toBe(p);
    // It closes inside its range + gunLeaveMarginM: the post is dropped at once.
    place(far, { x: p.x, z: p.z + far.primary!.range + TACTICS.gunLeaveMarginM - 10 });
    w.tick += 20 * 5;
    expect(gunHeightPost(w, how, base, enemy, base)).not.toBe(p);
    expect(gunPostOf(how)).not.toBe(p);
    // The replacement is itself outside every known enemy's range + gunLeaveMarginM (else it is dropped
    // again on the next think: soak r3c had posts living a median 2-4 s), and it is kept.
    const q = gunPostOf(how);
    if (q) {
      expect(dist(q, far.pos)).toBeGreaterThan(far.primary!.range + TACTICS.gunLeaveMarginM);
      w.tick += 20;
      expect(gunHeightPost(w, how, base, enemy, base)).toBe(q);
    }
  });
});

describe('5.1 tactics round 3b: a howitzer walks to a >= 6 m height before its first setup (lead option b)', () => {
  /** A gun spot below the best hill (no 6 m there), a target beyond the hill in range of the hilltop. */
  const setupCase = async (farFromKnee = false): Promise<{ low: V2; aim: V2 }> => {
    const { visionRules } = await import('../src/sim/visionRules');
    const v = visionRules(w.data.rules);
    const optics = v.artillery.optics_m.howitzer;
    const knee = v.artillery.optics_curve[1][0];
    let H: V2 = { x: 0, z: 0 };
    let ha = -Infinity;
    for (let x = 600; x < t.width - 600; x += 50) for (let z = 600; z < t.depth - 600; z += 50) {
      if (t.groundAt(x, z) !== Ground.Open || t.buildingH(x, z) > 0 || !crewGround(x, z)) continue;
      const a = heightAdvantageAt(w, x, z, optics);
      if (a > ha) { ha = a; H = { x, z }; }
    }
    for (let k = 0; k < 16; k++) {
      const ux = Math.cos((k * Math.PI) / 8);
      const uz = Math.sin((k * Math.PI) / 8);
      const aim = { x: H.x - ux * 420, z: H.z - uz * 420 };
      for (let d = 80; d <= (farFromKnee ? 400 : TACTICS.gunSetupR - 30); d += 10) {
        const low = { x: H.x + ux * d, z: H.z + uz * d };
        // Far case: the target 500 m from the gun across the hill (in range from the gun and the hill side).
        if (farFromKnee) { aim.x = low.x - ux * 500; aim.z = low.z - uz * 500; }
        if (!t.inBounds(low.x, low.z) || !t.inBounds(aim.x, aim.z) || heightAdvantageAt(w, low.x, low.z, optics) >= knee) continue;
        if (farFromKnee && (kneeWithin(low, TACTICS.gunLocalR + 5, optics, knee) || !kneeWithin(low, TACTICS.gunSetupR - 20, optics, knee))) continue;
        const g = spawn(0, 'howitzer', low);
        // 6.0: ...and, in the far case, a >= 6 m spot the gun can reach and stand on (not only the height in the air: on the
        // 6.0 map the knee within gunSetupR of the first bearing was a top cut off by its own slopes).
        // The shell also clears the hill from the gun spot (else the gun has no target there and only shifts 80 m).
        const { gunSetupHeight } = await import('../src/sim/tacticsHeight');
        const { hasIndirectSolution } = await import('../src/sim/combat');
        const ok = w.navFor(g).passable(low) && crewGround(low.x, low.z) && (!farFromKnee || (hasIndirectSolution(w, g, g.primary!, aim) && gunSetupHeight(w, g, aim) !== null));
        g.hp = 0;
        if (ok) return { low, aim };
      }
    }
    throw new Error('no low spot below the test hill');
  };

  it('a packed howitzer with a target walks to a >= 6 m spot within gunSetupR that keeps the target in range; once per gunRetryS', async () => {
    const { toSetupHeight } = await import('../src/sim/tacticsCrew');
    const { gunPostOf, GUN_SETUP_AB } = await import('../src/sim/tacticsHeight');
    const { visionRules } = await import('../src/sim/visionRules');
    const v = visionRules(w.data.rules);
    expect(GUN_SETUP_AB.on).toBe(true);
    const { low, aim } = await setupCase();
    const how = spawn(0, 'howitzer', low);
    const foe = spawn(1, 'infantry', aim);
    expect(toSetupHeight(w, how, foe)).toBe(true);
    expect(how.status).toBe('status.toHeight');
    const q = gunPostOf(how)!;
    expect(heightAdvantageAt(w, q.x, q.z, v.artillery.optics_m.howitzer)).toBeGreaterThanOrEqual(v.artillery.optics_curve[1][0]);
    expect(dist(q, low)).toBeLessThanOrEqual(TACTICS.gunSetupR + 1e-6);
    expect(dist(q, foe.pos)).toBeLessThanOrEqual(how.primary!.range * TACTICS.gunInRangeK + 1e-6);
    expect(dist(how.dest!, q)).toBeLessThan(5);
    // At most once per gunRetryS: back below the hill, the same gun does not detour again.
    place(how, low);
    how.dest = null;
    expect(toSetupHeight(w, how, foe)).toBe(false);
    // On the height already: nothing to do (after the throttle).
    w.tick += 20 * (TACTICS.gunRetryS + 1);
    place(how, q);
    expect(toSetupHeight(w, how, foe)).toBe(false);
  });

  /** Any spot at or above the knee within r of p (5 m grid). */
  const kneeWithin = (p: V2, r: number, optics: number, knee: number): boolean => {
    for (let dx = -r; dx <= r; dx += 5) for (let dz = -r; dz <= r; dz += 5) {
      if (Math.hypot(dx, dz) <= r && heightAdvantageAt(w, p.x + dx, p.z + dz, optics) >= knee) return true;
    }
    return false;
  };

  it('shoot-and-scoot off a post: a set howitzer below the knee (none within gunLocalR) relocates to a >= 6 m spot that keeps its target', async () => {
    const { thinkArtillery } = await import('../src/sim/behaviorCrew');
    const { gunPostOf } = await import('../src/sim/tacticsHeight');
    const { visionRules } = await import('../src/sim/visionRules');
    const v = visionRules(w.data.rules);
    const { low, aim } = await setupCase(true);
    // A cluster (guns hold fire on a lone squad: combat.shellWorth), all seen by the faction.
    const foes = [0, 1, 2, 3].map((i) => spawn(1, 'infantry', { x: aim.x + 12 * i, z: aim.z }));
    const foe = foes[0];
    const how = spawn(0, 'howitzer', low);
    how.setup = 'set';
    how.salvos = 6;
    how.targetId = foe.id;
    for (const f of foes) w.visibleTo[0].add(f.id); // no sim step here: the faction's sighting set is filled by hand
    thinkArtillery(w, how, front({ front: low, targetPos: aim, op: '' as Front['op'] }));
    expect(how.status).toBe('status.relocating');
    const q = gunPostOf(how)!;
    expect(q).toBeTruthy();
    expect(dist(how.dest!, walkGoal(how, q))).toBeLessThan(5);
    expect(heightAdvantageAt(w, q.x, q.z, v.artillery.optics_m.howitzer)).toBeGreaterThanOrEqual(v.artillery.optics_curve[1][0]);
  });

  it('not under fire, not with the switch off, and never onto a spot inside a known enemy\'s direct-fire reach + gunNearMarginM', async () => {
    const { toSetupHeight } = await import('../src/sim/tacticsCrew');
    const { gunPostOf, GUN_SETUP_AB } = await import('../src/sim/tacticsHeight');
    const { low, aim } = await setupCase();
    const foe = spawn(1, 'infantry', aim);
    const g1 = spawn(0, 'howitzer', low);
    shoot(g1, 5);
    expect(toSetupHeight(w, g1, foe)).toBe(false);
    GUN_SETUP_AB.on = false;
    try {
      expect(toSetupHeight(w, spawn(0, 'howitzer', low), foe)).toBe(false);
    } finally {
      GUN_SETUP_AB.on = true;
    }
    const g2 = spawn(0, 'howitzer', low);
    expect(toSetupHeight(w, g2, foe)).toBe(true);
    const q = gunPostOf(g2)!;
    // An MG team 80 m from that spot: a fresh gun goes elsewhere (clear of it) or not at all.
    const mg = spawn(1, 'mg', { x: q.x + 80, z: q.z });
    const g3 = spawn(0, 'howitzer', low);
    if (toSetupHeight(w, g3, foe)) expect(dist(gunPostOf(g3)!, mg.pos)).toBeGreaterThan(mg.primary!.range + TACTICS.gunNearMarginM);
  });
});
