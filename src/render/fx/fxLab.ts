import * as THREE from 'three';
import type { Game } from '../../game';
import type { FxEvent, Projectile } from '../../sim/types';
import { soldierGeometry, type SoldierKey } from '../soldierModels';
import { SOLDIER_SCALE, unitGeometry, VEHICLE_SCALE } from '../unitModels';
import { tankDeckY, TANKS } from '../vehicleModels';
import { ARSENAL } from './arsenal';
import { hashFinal, hashMix } from './rng';

/**
 * Effects lab (`?lab=fx`): a deterministic test scene for iterating on effects and recording the
 * review clips. The match is built and held paused at its first tick (its armies stay home); the
 * lab finds a quiet, open, gently rolling spot, puts down a tank, a squad and a house for scale,
 * and fires each effect on a timeline driven by its own clock (real time or slow motion), so
 * the effects run while the simulation does not.
 *
 * URL: `&shot=artillery|mortar|tank|kill|building|salvo|smallarms|...|arsenal` (arsenal: the burst of every weapon in turn) `&speed=0.25` `&loop=0`.
 * Keys: 1-7 pick a shot, R restarts it, S toggles 0.25x. Scripts use `window.__fxLab`.
 */

export type LabShot = 'artillery' | 'mortar' | 'tank' | 'kill' | 'building' | 'salvo' | 'smallarms' | 'collapse' | 'water' | 'town' | 'barrage' | 'arsenal';
export const LAB_SHOTS: readonly LabShot[] = ['artillery', 'mortar', 'tank', 'kill', 'building', 'salvo', 'smallarms', 'collapse', 'water', 'town', 'barrage', 'arsenal'];

/** Seconds between repeats of a looping shot. */
const PERIOD: Record<LabShot, number> = {
  artillery: 7, mortar: 7, tank: 6, kill: 40, building: 7, salvo: 12, smallarms: 5, collapse: 20, water: 7, town: 40, barrage: 60, arsenal: 100,
};
/** Barrage shot: shells over `seconds` across a box of `spread` m (the battlefield haze builds from them). */
const BARRAGE = { shells: 36, seconds: 18, spread: 110 } as const;
/** Layout around the lab spot (m): tank, squad, house, impact points. */
const LAYOUT = {
  tank: { x: -16, z: 10, heading: 0 },
  squad: { x: 12, z: 16 },
  house: { x: -8, z: -24, w: 12, d: 9, wall: 6, roof: 4 },
  impact: { x: 2, z: 0 },
  tankTarget: { x: 70, z: 34 },
} as const;
const G = 9.81;
const LAB_PROJECTILE_ID = 9_000_000;

interface LabShell {
  readonly p: Projectile;
  readonly land: { x: number; y: number; z: number };
  readonly v0: { x: number; y: number; z: number };
  readonly t0: number;
  readonly T: number;
  readonly kind: 'shell' | 'ap';
  readonly radius: number;
}

export interface FxLabApi {
  readonly spot: { x: number; z: number; y: number };
  readonly time: number;
  shot: LabShot;
  speed: number;
  loop: boolean;
  /** Restart the current shot from time 0 (clears every effect). */
  restart(): void;
  play(shot: LabShot): void;
  /** Camera on the spot: zoom, elevation (deg), heading (deg). */
  camera(zoom: number, elev: number, heading?: number): void;
  /** Muzzle, flight and burst of a weapon (arsenal.ts), landing `dx`, `dz` m from the impact point. */
  arm(weapon: string, dx?: number, dz?: number): void;
  stats(): Record<string, number>;
}

/** Quiet, open, gently rolling ground near the map centre, far from the armies and towns. */
function findSpot(game: Game): { x: number; z: number; y: number } {
  const w = game.match.world;
  const t = w.terrain;
  let best = { x: t.width / 2, z: t.depth / 2, score: Infinity };
  const step = 40;
  const units = [...w.units.values()];
  for (let z = t.depth * 0.25; z <= t.depth * 0.75; z += step) {
    for (let x = t.width * 0.25; x <= t.width * 0.75; x += step) {
      let score = 0;
      for (let dz = -60; dz <= 60; dz += 20) {
        for (let dx = -60; dx <= 60; dx += 20) {
          const px = x + dx;
          const pz = z + dz;
          score += t.slopeAt(px, pz) * 0.2 + t.coverAt(px, pz) * 3;
          if (t.buildingH(px, pz) > 0) score += 50;
          const i = Math.min(t.nx - 1, Math.max(0, Math.round(px / t.cell)));
          const j = Math.min(t.nz - 1, Math.max(0, Math.round(pz / t.cell)));
          if (!Number.isNaN(t.waterSurface[j * t.nx + i])) score += 50;
        }
      }
      for (const o of w.objectives) if (Math.hypot(o.pos.x - x, o.pos.z - z) < o.radius + 120) score += 200;
      for (const u of units) if (Math.hypot(u.pos.x - x, u.pos.z - z) < 260) { score += 400; break; }
      if (score < best.score) best = { x, z, score };
    }
  }
  return { x: best.x, z: best.z, y: t.heightAt(best.x, best.z) };
}

function propMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.05 });
}

function buildProps(spot: { x: number; z: number }, ground: (x: number, z: number) => number): { group: THREE.Group; tank: THREE.Group; tankMats: THREE.Material[]; house: THREE.Group } {
  const group = new THREE.Group();
  const mat = propMaterial();
  const tank = new THREE.Group();
  const s = TANKS.medium_tank;
  const hull = new THREE.Mesh(unitGeometry('hull:medium_tank'), mat);
  const turret = new THREE.Mesh(unitGeometry('turret:medium_tank'), mat);
  turret.position.set(s.turretX, tankDeckY(s), 0);
  tank.add(hull, turret);
  tank.scale.setScalar(VEHICLE_SCALE);
  const tx = spot.x + LAYOUT.tank.x;
  const tz = spot.z + LAYOUT.tank.z;
  tank.position.set(tx, ground(tx, tz), tz);
  tank.rotation.y = -LAYOUT.tank.heading;
  group.add(tank);
  const keys: SoldierKey[] = ['soldierOfficer', 'soldier', 'soldierMG', 'soldier', 'soldierKneel', 'soldier', 'soldierKneel', 'soldier'];
  keys.forEach((k, i) => {
    const m = new THREE.Mesh(soldierGeometry(k), mat);
    const x = spot.x + LAYOUT.squad.x + (i % 4) * 2.6;
    const z = spot.z + LAYOUT.squad.z + Math.floor(i / 4) * 3;
    m.position.set(x, ground(x, z), z);
    m.rotation.y = -0.2;
    m.scale.setScalar(SOLDIER_SCALE);
    group.add(m);
  });
  const H = LAYOUT.house;
  const hx = spot.x + H.x;
  const hz = spot.z + H.z;
  const hy = ground(hx, hz);
  const walls = new THREE.Mesh(new THREE.BoxGeometry(H.w, H.wall, H.d), new THREE.MeshStandardMaterial({ color: '#cfc6b0', roughness: 0.95 }));
  walls.position.set(hx, hy + H.wall / 2, hz);
  const roofGeo = new THREE.CylinderGeometry(0.01, H.d * 0.72, H.roof, 4, 1);
  roofGeo.rotateY(Math.PI / 4);
  roofGeo.scale(H.w / H.d, 1, 1);
  const roof = new THREE.Mesh(roofGeo, new THREE.MeshStandardMaterial({ color: '#8a4a32', roughness: 0.9 }));
  roof.position.set(hx, hy + H.wall + H.roof / 2, hz);
  const house = new THREE.Group();
  house.add(walls, roof);
  group.add(house);
  group.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
  return { group, tank, tankMats: [mat], house };
}

/** Attach the lab to a freshly built game (paused, HUD hidden). */
export function attachFxLab(game: Game, search: string): FxLabApi {
  const q = new URLSearchParams(search);
  const r = game.renderer;
  const w = game.match.world;
  game.ctx.paused = true;
  game.ctx.hudHidden = true;
  const spot = findSpot(game);
  const ground = (x: number, z: number): number => w.terrain.heightAt(x, z);
  const props = buildProps(spot, ground);
  r.scene.add(props.group);
  const wreckMat = new THREE.MeshStandardMaterial({ color: '#2b2925', roughness: 1 });
  let shot: LabShot = LAB_SHOTS.includes(q.get('shot') as LabShot) ? (q.get('shot') as LabShot) : 'artillery';
  let speed = Number(q.get('speed') ?? 1) || 1;
  let loop = q.get('loop') !== '0';
  let time = 0;
  let cycle = 0;
  let frame = 0;
  let fired = new Set<string>();
  const shells: LabShell[] = [];
  let nextId = LAB_PROJECTILE_ID;
  const splash = w.data.artySplash ?? 1;

  const P = (dx: number, dz: number, lift = 0): { x: number; y: number; z: number } => {
    const x = spot.x + dx;
    const z = spot.z + dz;
    return { x, y: ground(x, z) + lift, z };
  };
  const emit = (e: FxEvent): void => { w.fx.push(e); };

  /** A shell that lands at `land` after T s, coming in with horizontal velocity (vx, vz). */
  const incoming = (land: { x: number; y: number; z: number }, vx: number, vy0: number, vz: number, T: number, kind: 'shell' | 'ap', radius: number, weapon: string): void => {
    const p: Projectile = {
      id: nextId++, owner: 0, weapon: { id: weapon } as Projectile['weapon'], kind, pos: { ...land }, prev: { ...land }, vel: { x: vx, y: vy0, z: vz },
      targetId: null, intendedHit: false, sourceId: 0, srcType: 'lab', damage: 0, blastRadius: radius, suppression: 0, penetration: 0, age: 0, done: false,
    };
    shells.push({ p, land, v0: { x: vx, y: vy0, z: vz }, t0: time, T, kind, radius });
  };

  /** A round of `weapon` on its last seconds to a place by the impact point (what has no flight of its own just bursts). */
  const arm = (weapon: string, dx = 0, dz = 0): void => {
    const def = w.data.weapons.get(weapon);
    const land = P(LAYOUT.impact.x + dx, LAYOUT.impact.z + dz);
    const radius = (def?.blastRadius ?? 20 * splash) / splash;
    if (!ARSENAL[weapon]?.flight || weapon === 'torpedo') { emit({ t: 'explosion', pos: land, radius, kind: 'shell', weapon, burst: radius * splash }); return; }
    if (def?.fireMode === 'ballistic') incoming(land, 60, -80, -20, 2.6, 'shell', radius, weapon);
    else incoming(land, 260, -6, -70, 0.35, 'ap', radius, weapon);
  };

  const tankMuzzle = (): void => {
    const t = LAYOUT.tank;
    const dir = Math.atan2(LAYOUT.tankTarget.z - t.z, LAYOUT.tankTarget.x - t.x);
    const base = P(t.x, t.z);
    emit({ t: 'muzzle', pos: { x: base.x + Math.cos(dir) * 3, y: base.y + 2.4, z: base.z + Math.sin(dir) * 3 }, dir, big: true, weapon: 'medium_cannon' });
    const land = P(LAYOUT.tankTarget.x, LAYOUT.tankTarget.z);
    const dist = Math.hypot(land.x - base.x, land.z - base.z);
    const T = dist / 600;
    incoming(land, (land.x - base.x) / T, (land.y - base.y - 2.4) / T + 0.5 * G * T, (land.z - base.z) / T, T, 'ap', 6, 'medium_cannon');
  };

  /** The timeline of each shot: [time (s), key, action]. */
  const script = (): [number, string, () => void][] => {
    const I = LAYOUT.impact;
    switch (shot) {
      case 'artillery':
        return [[0.3, 'shell', () => incoming(P(I.x, I.z), 55, -40, 22, 1.4, 'shell', 16, 'howitzer_shell')]];
      case 'mortar':
        return [[0.3, 'm1', () => incoming(P(I.x, I.z), 10, -70, 6, 1.2, 'shell', 11, 'mortar_shell')]];
      case 'tank':
        return [[0.4, 'fire', tankMuzzle]];
      case 'kill':
        return [[0.4, 'kill', () => {
          const t = LAYOUT.tank;
          const p = P(t.x, t.z);
          emit({ t: 'death', pos: { x: p.x, y: p.y, z: p.z }, vehicle: true, unitType: 'medium_tank' });
          props.tank.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = wreckMat; });
        }]];
      case 'building':
        return [[0.3, 'hit', () => {
          const H = LAYOUT.house;
          // A roof hit: the dust rolls down the facades in view.
          const p = P(H.x, H.z, H.wall + H.roof + 0.5);
          r.effects.fire('blast.building', p.x, p.y, p.z, 0.8, hashFinal(hashMix(cycle, 11)));
          r.effects.sys.decals.stamp(p.x, p.z + 2, 2.5, 0.5, 0.8, cycle);
        }]];
      case 'salvo': {
        const pts: [number, number][] = [[-30, -6], [6, 8], [30, -14], [-8, 30], [22, 32], [-40, 22]];
        return pts.map(([dx, dz], i) => [0.3 + i * 0.45, `s${i}`, () => incoming(P(dx, dz), 12 + i * 3, -65, 5, 1.2, 'shell', i % 2 ? 11 : 16, i % 2 ? 'mortar_shell' : 'howitzer_shell')]);
      }
      case 'collapse':
        return [[0.3, 'down', () => {
          const H = LAYOUT.house;
          const p = P(H.x, H.z, H.wall * 0.5);
          r.effects.fire('collapse', p.x, p.y, p.z, 1, hashFinal(hashMix(cycle, 13)));
          r.effects.sys.decals.stamp(p.x, p.z, H.w * 0.6, 0.5, 0.7, cycle);
          props.house.visible = false;
        }]];
      case 'water':
        return [0, 1, 2].map((k) => [0.3 + k * 1.2, `w${k}`, () => {
          const p = P(LAYOUT.impact.x + k * 14 - 14, LAYOUT.impact.z + 6, 0);
          r.effects.fire('blast.splash', p.x, p.y, p.z, k === 1 ? 1 : 0.68, hashFinal(hashMix(cycle * 7 + k, 17)));
        }]);
      case 'town': {
        const H = LAYOUT.house;
        const c = P(H.x, H.z);
        return [[0.2, 'sites', () => {
          r.effects.setTowns([{ x: c.x, z: c.z, r: 45, y: c.y }]);
          for (let k = 0; k < 8; k++) r.effects.heatTowns(c.x, c.z, 16);
        }]];
      }
      case 'barrage': {
        const out: [number, string, () => void][] = [];
        for (let k = 0; k < BARRAGE.shells; k++) {
          const u = ((k * 37) % 101) / 101 - 0.5;
          const v = ((k * 61) % 97) / 97 - 0.5;
          out.push([0.3 + (k * BARRAGE.seconds) / BARRAGE.shells, `b${k}`, () => incoming(P(u * BARRAGE.spread, v * BARRAGE.spread), 14, -65, 6, 1.2, 'shell', k % 3 ? 11 : 16, k % 3 ? 'mortar_shell' : 'howitzer_shell')]);
        }
        return out;
      }
      case 'arsenal':
        return Object.entries(ARSENAL).filter(([, a]) => a.burst).map(([id], i) => [0.3 + i * 5, id, () => arm(id)]);
      case 'smallarms': {
        const out: [number, string, () => void][] = [];
        for (let k = 0; k < 24; k++) {
          const i = k % 8;
          out.push([0.2 + k * 0.12, `r${k}`, () => {
            const s = P(LAYOUT.squad.x + (i % 4) * 2.6, LAYOUT.squad.z + Math.floor(i / 4) * 3, 2.2);
            // Fire across the camera's view (toward the house side) so the tracers read.
            const to = P(LAYOUT.squad.x - 70 + ((k * 7) % 9) - 4, LAYOUT.squad.z - 55 + ((k * 5) % 11) - 5, 0.3);
            const dir = Math.atan2(to.z - s.z, to.x - s.x);
            const weapon = i % 3 === 2 ? 'mg' : 'rifle';
            emit({ t: 'muzzle', pos: s, dir, big: false, weapon });
            emit({ t: 'tracer', from: s, to, hit: false, weapon });
          }]);
        }
        return out;
      }
    }
    return [];
  };

  const restart = (): void => {
    r.effects.clear();
    shells.length = 0;
    w.projectiles.length = 0;
    time = 0;
    cycle = 0;
    fired = new Set();
    props.tank.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = props.tankMats[0]; });
    props.house.visible = true;
    r.effects.setTowns([]);
  };

  const camera = (zoom: number, elev: number, heading = 30): void => {
    const c = shot === 'kill' || shot === 'tank' ? LAYOUT.tank : shot === 'building' || shot === 'collapse' || shot === 'town' ? LAYOUT.house
      : shot === 'smallarms' ? LAYOUT.squad : LAYOUT.impact;
    const target = P(c.x + (shot === 'tank' ? 35 : shot === 'smallarms' ? -30 : 0), c.z + (shot === 'tank' ? 12 : shot === 'smallarms' ? -25 : 0));
    r.rig.lookAt(target.x, target.z);
    r.rig.setZoom(zoom);
    r.rig.setElevation(elev);
    r.rig.faceHeading((heading * Math.PI) / 180, true);
  };

  const tick = (dtReal: number): void => {
    const dt = dtReal * speed;
    time += dt;
    frame++;
    r.fxDtOverride = dt;
    const local = time - cycle * PERIOD[shot];
    if (loop && local >= PERIOD[shot]) {
      cycle++;
      fired = new Set();
      if (shot === 'kill') restart();
    }
    const t = time - cycle * PERIOD[shot];
    for (const [at, key, act] of script()) {
      if (t >= at && !fired.has(key)) {
        fired.add(key);
        act();
      }
    }
    // Lab shells: ballistic positions on the lab clock; landing emits the explosion.
    w.projectiles.length = 0;
    for (let i = shells.length - 1; i >= 0; i--) {
      const s = shells[i];
      const a = time - s.t0;
      if (a >= s.T) {
        emit({ t: 'explosion', pos: { ...s.land }, radius: s.radius, kind: s.kind, weapon: s.p.weapon!.id, ...(s.kind === 'shell' ? { burst: s.radius * splash } : {}) });
        shells.splice(i, 1);
        continue;
      }
      const u = a - s.T;
      const p = s.p;
      p.age = a;
      p.prev = { ...p.pos };
      p.pos = { x: s.land.x + s.v0.x * u, y: s.land.y + s.v0.y * u - 0.5 * G * u * u, z: s.land.z + s.v0.z * u };
      p.vel = { x: s.v0.x, y: s.v0.y - G * u, z: s.v0.z };
      w.projectiles.push(p);
    }
    // Seeds follow the lab frame, not the paused sim tick.
    w.tick = frame;
  };

  game.onFrame = tick;
  const api: FxLabApi = {
    spot,
    get time() { return time; },
    get shot() { return shot; },
    set shot(v: LabShot) { shot = v; restart(); },
    get speed() { return speed; },
    set speed(v: number) { speed = v; },
    get loop() { return loop; },
    set loop(v: boolean) { loop = v; },
    restart,
    play(s: LabShot) { shot = s; restart(); },
    camera,
    arm,
    stats: () => ({ ...r.effects.sys.liveCounts(), streams: r.effects.streamCount, time }),
  };
  window.addEventListener('keydown', (e) => {
    const n = Number(e.key);
    if (n >= 1 && n <= LAB_SHOTS.length) api.play(LAB_SHOTS[n - 1]);
    else if (e.key === 'r' || e.key === 'R') restart();
    else if (e.key === 's' || e.key === 'S') speed = speed === 1 ? 0.25 : 1;
  });
  camera(Number(q.get('zoom') ?? 5), Number(q.get('elev') ?? 40), Number(q.get('heading') ?? 30));
  (window as unknown as { __fxLab: FxLabApi }).__fxLab = api;
  return api;
}
