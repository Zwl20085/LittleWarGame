import * as THREE from 'three';
import type { Game } from '../../game';
import { HERO_ZOOM } from '../camera';
import type { FxEvent } from '../../sim/types';
import { SOLDIER_SCALE, VEHICLE_SCALE } from '../unitModels';
import type { PoseInput } from './animClips';
import { Lineup } from './labLineup';
import { LabCorpses } from './labCorpses';
import { DESANT_HEADING, LabDesant } from './labDesant';
import { LabScenes, SCENES, type SceneName } from './labScenes';
import { findLabSite, restOn } from './labSite';
import { UnitArt } from './unitArt';

/**
 * Units lab (`?lab=units`, 5.0 Phase 4): the authored tank and rifle squad on the real ground,
 * light and post, driven by a scripted timeline while the match is held paused. A tank drives,
 * turns, stops, fires and is knocked out (its wreck and the existing kill effects follow); a
 * second tank traverses and fires; a squad idles, walks, runs, stops, kneels, goes prone, fires
 * and takes casualties (two falls and a shell blast) in a hedge-free field, well away from the
 * wreck's smoke; a second squad marches in column.
 *
 * URL: `&view=hero|close|mid|overview` `&focus=tank|wreck|squad|all|lineup|corpses|desant|platoon|gunline|convoy` `&speed=0.5` `&heading=30`,
 * `&tank=<tank type>` for the two scripted tanks, `&faction=k` `&pick=<unit type>` for the line-up.
 * Keys: 0-3 hero / close / mid / overview, F cycles the focus, R restarts, S toggles 0.25x.
 * Scripts use `window.__unitLab` (`seek(t)` jumps the timeline).
 */

const PERIOD = 34;
/** Rig zoom per view (hero ~35 px/m at 1600x900: the player's closest zoom). */
const VIEWS = { hero: HERO_ZOOM, close: 6, roster: 3.6, mid: 1.6, overview: 0.32 } as const;
export type LabView = keyof typeof VIEWS;
type Focus = 'tank' | 'wreck' | 'squad' | 'all' | 'lineup' | 'corpses' | 'desant' | SceneName;
const FOCI: readonly Focus[] = ['tank', 'wreck', 'squad', 'all', 'lineup', 'corpses', 'desant', ...SCENES];
const LAYOUT = { loop: { x: 0, z: 0, r: 22 }, parked: { x: 34, z: -18 }, lineup: { x: -95, z: -75 }, target: { x: 110, z: 50 }, column: { x: 25, z: 42, r: 16 } } as const;
const SQUAD_N = 8;
const COLUMN_N = 6;
/** Squad A's area: its 35 m advance plus the formation (m). */
const SQUAD_BOX = { w: 45, d: 30 } as const;
const IDS = { tankA: 9_100_001, tankB: 9_100_002, squadA: 9_100_003, squadB: 9_100_004 } as const;

export interface UnitLabApi {
  readonly spot: { x: number; z: number };
  readonly time: number;
  speed: number;
  restart(): void;
  seek(t: number): void;
  view(v: LabView, heading?: number, elev?: number): void;
  focus(f: Focus): void;
  /** Re-aim the camera at the current focus (it moves: tank, squad). */
  follow(): void;
  stats(): Record<string, number>;
}

/** Tank A on the loop: stopped 0-2 s, accelerates, laps, brakes to a stop at 13 s, killed at 16 s. */
function tankPath(t: number): { a: number; speed: number } {
  const r = LAYOUT.loop.r;
  const vmax = 6.5;
  if (t < 2) return { a: 0, speed: 0 };
  if (t < 5) return { a: (0.5 * (vmax / 3) * (t - 2) ** 2) / r, speed: (vmax / 3) * (t - 2) };
  const a5 = (0.5 * vmax * 3) / r;
  if (t < 11) return { a: a5 + (vmax * (t - 5)) / r, speed: vmax };
  const a11 = a5 + (vmax * 6) / r;
  const u = Math.min(2, t - 11);
  return { a: a11 + (vmax * u - 0.5 * (vmax / 2) * u * u) / r, speed: Math.max(0, vmax - (vmax / 2) * u) };
}

/** Squad A's script: [start s, posture, speed, firing]. Walk 4-9, run 9-13, stop, kneel, prone, stand. */
const SQUAD_SCRIPT: readonly [number, PoseInput['posture'], number, boolean][] = [
  [0, 'stand', 0, false], [4, 'stand', 2.2, false], [9, 'stand', 5, false], [13, 'stand', 0, false], [15, 'kneel', 0, true],
  [20, 'prone', 0, true], [25, 'stand', 0, true], [28.5, 'stand', 0, false],
];
/** Distance the squad has advanced by time t (m). */
function squadAdvance(t: number): number {
  return Math.max(0, Math.min(t, 9) - 4) * 2.2 + Math.max(0, Math.min(t, 13) - 9) * 5;
}
/** Casualties: [member, time]; the shell lands behind 6 and 7 at SHELL_T. */
const DEATHS: readonly [number, number][] = [[2, 29], [5, 29.6], [6, 30.4], [7, 30.4]];
const SHELL_T = 30.4;

export function attachUnitLab(game: Game, search: string): UnitLabApi | null {
  const r = game.renderer;
  const art = r.units.art;
  if (!art) return null;
  const q = new URLSearchParams(search);
  const w = game.match.world;
  game.ctx.paused = true;
  game.ctx.hudHidden = true;
  const site = findLabSite(game, SQUAD_BOX);
  const spot = { x: site.x, z: site.z };
  const ground = (x: number, z: number): number => r.terrainView.surfaceAt(x, z);
  const colors = [0, 1].map((i) => new THREE.Color(w.factions[i]?.color ?? '#888888'));
  const tankType = q.get('tank') ?? 'medium_tank';
  const pick = q.get('pick');
  const lineup = new Lineup(ground, { x: spot.x + LAYOUT.lineup.x, z: spot.z + LAYOUT.lineup.z }, new THREE.Color(w.factions[Number(q.get('faction') ?? 0)]?.color ?? '#888888'), Number(q.get('upg') ?? 0));
  let speed = Number(q.get('speed') ?? 1) || 1;
  let time = 0;
  let cycle = 0;
  let fired = new Set<string>();
  let focus: Focus = FOCI.find((f) => f === q.get('focus')) ?? 'all';
  let view: LabView = (Object.keys(VIEWS) as LabView[]).find((v) => v === q.get('view')) ?? 'close';
  const recoil = { a: 0, b: 0 };
  const alive = new Array<boolean>(SQUAD_N).fill(true);
  let tankDead = false;
  let wreckAt = { x: spot.x + LAYOUT.loop.r, z: spot.z };
  let tankAt = { x: spot.x + LAYOUT.loop.r, z: spot.z };

  const P = (dx: number, dz: number): { x: number; y: number; z: number } => ({ x: spot.x + dx, y: ground(spot.x + dx, spot.z + dz), z: spot.z + dz });
  const emit = (e: FxEvent): void => { w.fx.push(e); };
  const scenes = new LabScenes(ground, spot, colors[0], emit);
  const crowds = new LabCorpses(ground, spot, colors[0], emit);
  const desant = new LabDesant(ground, spot, colors[0]);
  const once = (key: string, at: number, t: number, act: () => void): void => {
    if (t >= at && !fired.has(key)) {
      fired.add(key);
      act();
    }
  };
  const shoot = (x: number, y: number, z: number, heading: number, turretRel: number): void => {
    const dir = heading - turretRel;
    emit({ t: 'muzzle', pos: { x: x + Math.cos(dir) * 3, y: y + 2.4, z: z + Math.sin(dir) * 3 }, dir, big: true, weapon: 'medium_cannon' });
  };

  const drawTanks = (a: UnitArt, dt: number, t: number): void => {
    const tank = a.tankFor(tankType);
    if (!tank) return;
    const L = LAYOUT.loop;
    const tgt = P(LAYOUT.target.x, LAYOUT.target.z);
    if (!tankDead) {
      const path = tankPath(t);
      const x = spot.x + L.x + Math.cos(path.a) * L.r;
      const z = spot.z + L.z + Math.sin(path.a) * L.r;
      const h = path.a + Math.PI / 2;
      const [y, pitch, roll] = restOn(ground, x, z, h, 2.9 * VEHICLE_SCALE, 1.3 * VEHICLE_SCALE);
      const turretRel = -(Math.atan2(tgt.z - z, tgt.x - x) - h);
      tankAt = { x, z };
      for (const at of [1, 13.5]) once(`a${at}`, at, t, () => { recoil.a = 1; shoot(x, y, z, h, turretRel); });
      a.drawTank(tank, IDS.tankA, x, y, z, h, pitch, roll, VEHICLE_SCALE, turretRel, recoil.a, colors[0], dt);
      if (t >= 16) {
        tankDead = true;
        wreckAt = { x, z };
        emit({ t: 'death', pos: { x, y, z }, vehicle: true, unitType: tankType });
        a.wreckTank(IDS.tankA, x, y - 0.2, z, h, pitch, roll, VEHICLE_SCALE);
        a.forget(IDS.tankA);
      }
    }
    const B = P(LAYOUT.parked.x, LAYOUT.parked.z);
    const hb = -2.2;
    const [yb, pb, rb] = restOn(ground, B.x, B.z, hb, 2.9 * VEHICLE_SCALE, 1.3 * VEHICLE_SCALE);
    const relB = Math.sin(t * 0.35) * 1.4;
    for (const at of [4, 9, 20, 26]) once(`b${at}`, at, t, () => { recoil.b = 1; shoot(B.x, yb, B.z, hb, relB); });
    a.drawTank(tank, IDS.tankB, B.x, yb, B.z, hb, pb, rb, VEHICLE_SCALE, relB, recoil.b, colors[1], dt);
    recoil.a = Math.max(0, recoil.a - dt * 2.2);
    recoil.b = Math.max(0, recoil.b - dt * 2.2);
  };

  /** Squad member k's place at time t: two ranks of four, advancing along +x. */
  const memberAt = (k: number, t: number): { x: number; y: number; z: number } => {
    const row = Math.floor(k / 4);
    const x = spot.x + site.squad.x + squadAdvance(t) + (k % 4) * 0.6 - row * 6;
    const z = spot.z + site.squad.z + (k % 4) * 5.5 - 8 + row * 2.5;
    return { x, y: ground(x, z), z };
  };

  const drawSquadA = (a: UnitArt, t: number): void => {
    const sol = a.soldierFor('infantry');
    if (!sol) return;
    let step = SQUAD_SCRIPT[0];
    for (const s of SQUAD_SCRIPT) if (t >= s[0]) step = s;
    const c = memberAt(1, t);
    a.squadLod(sol, IDS.squadA, SQUAD_N, c.x, c.y, c.z);
    for (let k = 0; k < SQUAD_N; k++) {
      if (!alive[k]) continue;
      const m = memberAt(k, t);
      const variant = UnitArt.variant(sol, k, true);
      const f = 0.12 * ((k % 3) - 1);
      const death = DEATHS.find(([who]) => who === k);
      if (death && t >= death[1]) {
        alive[k] = false;
        emit({ t: 'death', pos: m, vehicle: false, unitType: 'infantry' });
        a.killSoldier(sol, IDS.squadA, k, m.x, m.y, m.z, f, SOLDIER_SCALE, colors[0], variant, k);
        continue;
      }
      const posture = k === 1 && step[1] === 'kneel' ? 'prone' : step[1];
      a.drawSoldier(sol, IDS.squadA, SQUAD_N, k, m.x, m.y, m.z, Math.cos(f), Math.sin(f), posture, step[2], step[3], variant, colors[0], SOLDIER_SCALE, 17);
      if (step[3] && Math.random() < (1 / 60) * 0.7) emit({ t: 'muzzle', pos: { x: m.x + 2, y: m.y + 3.4, z: m.z }, dir: f, big: false, weapon: k === 1 ? 'mg' : 'rifle' });
    }
    // The shell lands behind the rear rank (away from the camera), so the throw stays in view.
    once('shell', SHELL_T - 0.02, t, () => {
      const p = memberAt(6, t);
      emit({ t: 'explosion', pos: { x: p.x - 9, y: ground(p.x - 9, p.z + 3), z: p.z + 3 }, radius: 11, kind: 'shell' });
    });
  };

  const drawColumn = (a: UnitArt, t: number): void => {
    const sol = a.soldierFor('infantry');
    if (!sol) return;
    const C = LAYOUT.column;
    const cen = P(C.x, C.z);
    a.squadLod(sol, IDS.squadB, COLUMN_N, cen.x, cen.y, cen.z);
    const marching = t % 16 < 12;
    const ang = (Math.min(t % 16, 12) + Math.floor(t / 16) * 12) * (2.4 / C.r);
    for (let k = 0; k < COLUMN_N; k++) {
      const ak = ang - k * (3.2 / C.r);
      const sx = cen.x + Math.cos(ak) * C.r;
      const sz = cen.z + Math.sin(ak) * C.r;
      const face = ak + Math.PI / 2;
      a.drawSoldier(sol, IDS.squadB, COLUMN_N, k, sx, ground(sx, sz), sz, Math.cos(face), Math.sin(face), 'stand', marching ? 2.4 : 0, false, UnitArt.variant(sol, k, true), colors[1], SOLDIER_SCALE, 41);
    }
  };

  const newCycle = (): void => {
    fired = new Set();
    scenes.reset();
    crowds.reset();
    tankDead = false;
    alive.fill(true);
    art.forget(IDS.tankA);
    art.forget(IDS.squadA);
  };
  const restart = (): void => {
    time = 0;
    cycle = 0;
    newCycle();
    art.clearDead();
    lineup.reset();
    scenes.reset();
    r.effects.clear();
  };

  art.labHook = (a, dt) => {
    const t = time - cycle * PERIOD;
    drawTanks(a, dt, t);
    drawSquadA(a, t);
    drawColumn(a, time);
    lineup.draw(a, dt);
    scenes.draw(a, t, dt);
    crowds.draw(a, t);
    desant.draw(a, r.units, dt);
  };

  const camera = (): void => {
    const t = time - cycle * PERIOD;
    const c = focus === 'tank' ? (tankDead ? { x: wreckAt.x, z: wreckAt.z } : tankAt)
      : focus === 'wreck' ? { x: wreckAt.x, z: wreckAt.z }
        : focus === 'squad' ? memberAt(1, t) : focus === 'lineup' ? lineup.centre(pick) : focus === 'corpses' ? crowds.centre() : focus === 'desant' ? desant.centre()
          : (SCENES as readonly string[]).includes(focus) ? scenes.centre(focus as SceneName, t) : P(0, 0);
    r.rig.lookAt(c.x, c.z);
    r.rig.setZoom(VIEWS[view]);
  };

  game.onFrame = (dtReal: number) => {
    const dt = Math.min(0.1, dtReal) * speed;
    time += dt;
    if (time - cycle * PERIOD >= PERIOD) {
      cycle++;
      newCycle();
    }
    art.dtOverride = dt;
    r.fxDtOverride = dt;
    w.tick++;
  };

  const api: UnitLabApi = {
    spot,
    get time() { return time - cycle * PERIOD; },
    get speed() { return speed; },
    set speed(v: number) { speed = v; },
    restart,
    seek(t: number) { restart(); time = t; },
    view(v: LabView, heading?: number, elev?: number) {
      view = v;
      camera();
      if (elev !== undefined) r.rig.setElevation(elev);
      if (heading !== undefined) r.rig.faceHeading((heading * Math.PI) / 180, true);
    },
    focus(f: Focus) { focus = f; camera(); },
    follow() { camera(); },
    stats: () => ({ ...art.stats(), time, loaded: art.loaded ? 1 : 0, errors: art.errors.length }),
  };
  window.addEventListener('keydown', (e) => {
    const views: LabView[] = ['hero', 'close', 'mid', 'overview'];
    const n = Number(e.key);
    if (e.key.length === 1 && n >= 0 && n <= 3) api.view(views[n]);
    else if (e.key === 'f' || e.key === 'F') api.focus(FOCI[(FOCI.indexOf(focus) + 1) % FOCI.length]);
    else if (e.key === 'r' || e.key === 'R') restart();
    else if (e.key === 's' || e.key === 'S') speed = speed === 1 ? 0.25 : 1;
  });
  api.view(view, Number(q.get('heading') ?? (focus === 'desant' ? DESANT_HEADING : 30)), Number(q.get('elev') ?? 40));
  (window as unknown as { __unitLab: UnitLabApi }).__unitLab = api;
  return api;
}
