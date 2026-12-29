import { SKY_M } from '../render/fx/ordnance';
import type { CameraRig } from '../render/camera';
import type { Unit } from '../sim/types';
import type { World } from '../sim/world';
import { C, CATS, heCategory, shellCategory, weaponCategory } from './battleCats';
import { farness, hear, newEar, newHeard, zoomBand, type Ear, type ZoomBand } from './distance';
import { newReq, PRIO, type LoopVoice, type Mixer, type PlayReq } from './mixer';
import type { SoundId } from './sounds';
import { newPlaced, placeShot, ShotQueue } from './shots';

const N = C.Count;
/** Gain under which a shot is not worth a voice. */
const AUDIBLE = 0.02;
/** Wait before a category at its cap asks for a voice again (s). */
const RETRY_S = 0.04;
/** Share of a category's voices that shots outside the view may take. */
const OFF_SHARE = 0.5;
/** Ceilings of the looped distant layer; it only follows fighting outside the view. */
const BEDS = { small: 0.16, heavy: 0.18, rumble: 0.18, underFire: 0.7 } as const;
/** At most this many AP impacts per frame are checked for a vehicle under them. */
const AP_CHECKS = 8;

/** What the listener needs to know about bridges (mirror ledger; injectable for offline renders). */
export interface BridgeFeed {
  readonly version: number;
  readonly state: Uint8Array;
  readonly sites: readonly { readonly x: number; readonly z: number }[];
}
export type BridgeReader = (w: World) => BridgeFeed | null;

/**
 * Listens to the battle: reads `world.fx` (without consuming it) and the projectiles,
 * places every shot relative to the view (shots.ts) and gives each its own voice, shots in
 * view first. Fighting outside the view also feeds a quiet distant layer (two looped beds).
 */
export class BattleListener {
  private readonly queue = new ShotQueue(N);
  private readonly placed = newPlaced();
  /** Totals per category: events and voices, all and in view (debug / QA). */
  private readonly total = { ev: new Float64Array(N), play: new Float64Array(N), view: new Float64Array(N), viewPlay: new Float64Array(N) };
  private readonly cd = new Float64Array(N);
  private readonly evAcc = new Float64Array(N);
  private readonly playAcc = new Float64Array(N);
  readonly evRate = new Float64Array(N);
  readonly playRate = new Float64Array(N);
  private statT = 0;
  culled = 0;
  /** Last heavy event position (debug: lets QA scripts point the camera at the fighting). */
  hotX = 0;
  hotZ = 0;
  private hotE = 0;
  private readonly req: PlayReq = newReq();
  private readonly heard = newHeard();
  readonly ear: Ear = newEar();
  band: ZoomBand = 'mid';
  private far = 0;
  private readonly whistled = new Float64Array(64);
  private whistleHead = 0;
  private rumble: LoopVoice | null = null;
  private bedSmall: LoopVoice | null = null;
  private bedArty: LoopVoice | null = null;
  private loopT = 0;
  private smallE = 0;
  private heavyE = 0;
  private bedSmallLevel = 0;
  private bedHeavyLevel = 0;
  private bridgeVersion = -1;
  private bridgeSeen: Uint8Array | null = null;
  /** Kept for the debug hook (1 = close-in level). */
  zoomGain = 1;
  // Intensity inputs.
  private localEnergy = 0;
  private distantEnergy = 0;
  private fireRate = 0;
  private fireAcc = 0;
  /** 0–1 raw battle intensity (local energy + global combat). */
  intensity = 0;
  combat = 0;

  constructor(private readonly mix: Mixer, private readonly bridges: BridgeReader | null = null) {}

  /** Take in one positioned event: a candidate voice, plus battle intensity and the beds. */
  private add(c: number, x: number, z: number, scale: number): void {
    this.evAcc[c]++;
    this.total.ev[c]++;
    const def = CATS[c];
    const w = Math.min(1, hear(this.ear, x, z, this.heard).gain * def.power) * scale;
    if (def.energy * w >= this.hotE) {
      this.hotE = def.energy * w;
      this.hotX = x;
      this.hotZ = z;
    }
    if (w >= AUDIBLE) this.localEnergy += def.energy * w;
    else if (def.energy >= 0.04) this.distantEnergy += def.energy * scale;
    const p = placeShot(this.ear, x, z, def.power, this.placed);
    p.gain *= scale;
    if (p.inView) this.total.view[c]++;
    else if (def.bed === 'small') this.smallE += w;
    else if (def.bed === 'heavy') this.heavyE += w * def.energy * 10;
    if (!this.soundOf(c) || p.gain * def.base < AUDIBLE || !this.queue.push(c, p)) this.culled++;
  }

  /** The bank sound of a category at the current zoom (null = silent there). */
  private soundOf(c: number): SoundId | null {
    const def = CATS[c];
    return this.band === 'close' ? def.close : this.band === 'mid' ? def.mid : def.far;
  }

  private setListener(rig: CameraRig): void {
    const e = this.ear;
    e.x = rig.target.x;
    e.z = rig.target.z;
    e.rightX = Math.sin(rig.yaw);
    e.rightZ = -Math.cos(rig.yaw);
    e.halfH = rig.halfHeight;
    e.aspect = Math.max(0.5, rig.aspect);
    e.depth = 1 / Math.sin(((rig.elevationDeg || 45) * Math.PI) / 180);
    this.band = zoomBand(e.halfH);
    this.far = farness(e.halfH);
    this.zoomGain = 1 - 0.75 * this.far;
  }

  update(dt: number, w: World, rig: CameraRig, paused: boolean, feed: boolean, speed = 1): void {
    this.setListener(rig);
    this.hotE *= Math.exp(-dt / 3);
    if (feed) {
      this.readFx(w);
      if (!paused) {
        this.scanWhistles(w, speed);
        this.scanBombs(w, speed);
        this.scanBridges(w);
      }
    }
    this.fire(dt);
    this.updateIntensity(dt, paused);
    this.loopT -= dt;
    if (this.loopT <= 0) {
      this.loopT = 0.1;
      this.updateBeds(paused || !feed);
    }
    this.stats(dt);
  }

  private readFx(w: World): void {
    const fx = w.fx;
    let apChecks = 0;
    for (let i = 0; i < fx.length; i++) {
      const e = fx[i];
      switch (e.t) {
        case 'muzzle':
          this.fireAcc++;
          this.add(weaponCategory(e.weapon, e.big), e.pos.x, e.pos.z, 1);
          break;
        case 'explosion':
          if (e.kind === 'ap') {
            const onArmour = apChecks++ < AP_CHECKS && vehicleNear(w.aliveUnits, e.pos.x, e.pos.z, 4);
            this.add(onArmour ? C.Armour : C.ExpS, e.pos.x, e.pos.z, onArmour ? 1 : 0.6);
          } else if (e.kind === 'shell') {
            const inTown = w.terrain.buildingH(e.pos.x, e.pos.z) > 0;
            this.add(inTown && e.radius < 15 ? C.BldHit : shellCategory(e.radius), e.pos.x, e.pos.z, 1);
          } else this.add(heCategory(e.radius, e.weapon), e.pos.x, e.pos.z, e.radius >= 4 ? 1 : 0.5);
          break;
        case 'death':
          if (e.vehicle) this.add(C.BrewUp, e.pos.x, e.pos.z, 1);
          break;
        case 'tracer':
          // Misses strike the ground beside the target (those at an aircraft go on into the sky).
          if (!e.hit && e.to.y < w.terrain.heightAt(e.to.x, e.to.z) + SKY_M) this.add(C.BulletHit, e.to.x, e.to.z, 1);
          break;
        case 'flak':
          this.add(C.ExpS, e.pos.x, e.pos.z, 0.5);
          break;
        case 'ricochet':
          this.add(C.Rico, e.pos.x, e.pos.z, 1);
          break;
      }
    }
  }

  /** Start the best waiting shot of every category whose spacing has elapsed. */
  private fire(dt: number): void {
    const p = this.placed;
    for (let c = 0; c < N; c++) {
      this.cd[c] -= dt;
      if (this.cd[c] > 0) continue;
      const i = this.queue.best(c);
      const sound = i < 0 ? null : this.soundOf(c);
      if (!sound) continue;
      this.queue.read(i, p);
      // Refused (every voice of the category is fresh): the shot waits its turn in the queue.
      if (!this.start(c, sound)) {
        this.cd[c] = RETRY_S;
        continue;
      }
      this.queue.drop(i);
      const [lo, hi] = CATS[c].cd;
      this.cd[c] = lo + Math.random() * (hi - lo);
    }
    this.queue.tick(dt);
  }

  /** Voice the placed shot. */
  private start(c: number, sound: SoundId): boolean {
    const def = CATS[c];
    const p = this.placed;
    const q = this.req;
    q.id = sound;
    q.variant = -1;
    q.gain = def.base * p.gain * (0.88 + Math.random() * 0.24);
    q.pan = p.pan;
    q.cutoff = p.cutoff;
    q.rate = (CATS[c].pitch ?? 1) * (0.94 + Math.random() * 0.12);
    q.delay = p.delay + Math.random() * 0.02;
    q.bus = p.inView && this.band !== 'far' ? 'near' : 'far';
    // At the default zoom both recording distances fit: twice the takes, less repetition.
    q.take = this.band === 'mid' && Math.random() < 0.5 ? 'distant' : '';
    q.prio = p.inView ? def.prio : PRIO.distant;
    q.cat = c;
    // Fire outside the view may fill at most half of a category: a sparse distant layer.
    q.catMax = p.inView ? def.max : Math.ceil(def.max * OFF_SHARE);
    q.body = def.body;
    if (!this.mix.play(q)) return false;
    this.playAcc[c]++;
    this.total.play[c]++;
    if (p.inView) this.total.viewPlay[c]++;
    return true;
  }

  /** Incoming shells near the view whistle or rush in just before they land (`speed`: game seconds per second). */
  private scanWhistles(w: World, speed: number): void {
    if (this.band === 'far') return;
    const g = w.data.rules.simulation.gravity_mps2;
    for (const p of w.projectiles) {
      if (p.kind !== 'shell' || p.vel.y >= 0 || p.done) continue;
      const heavy = (p.weapon?.blastRadius ?? 0) >= 13 || p.weapon?.id === 'salvo_rocket';
      const h = p.pos.y - w.terrain.heightAt(p.pos.x, p.pos.z);
      const v = -p.vel.y;
      const tti = (-v + Math.sqrt(v * v + 2 * g * Math.max(0, h))) / g;
      this.incoming(p.id, heavy ? C.Arrival : C.Whistle, p.pos.x, p.pos.z, tti, speed);
    }
  }

  /** Aircraft bombs whistle all the way down. */
  private scanBombs(w: World, speed: number): void {
    if (this.band === 'far') return;
    for (const b of w.bombs) this.incoming(-1 - Math.round(b.at * 1000 + b.x), C.Whistle, b.x, b.z, b.at - w.time, speed);
  }

  /**
   * Voice something that lands at (x, z) in `fallS` game seconds, once, so that its sound ends with the impact.
   * In fast play the fall is shorter than the take: the take then starts part-way in.
   */
  private incoming(id: number, c: number, x: number, z: number, fallS: number, speed: number): void {
    const tti = fallS / speed;
    const dur = c === C.Arrival ? 1.6 : 1.5;
    if (tti > dur * 1.05 || tti < (speed > 1 ? 0.3 : dur * 0.6) || this.whistled.includes(id)) return;
    const def = CATS[c];
    if (this.cd[c] > 0 || this.mix.catCount(c) >= def.max) return;
    const heard = placeShot(this.ear, x, z, def.power, this.placed);
    if (!heard.inView && heard.gain < 0.2) return;
    this.whistled[this.whistleHead] = id;
    this.whistleHead = (this.whistleHead + 1) % this.whistled.length;
    this.cd[c] = def.cd[0] + Math.random() * (def.cd[1] - def.cd[0]);
    this.evAcc[c]++;
    const q = this.req;
    q.id = (this.band === 'close' ? def.close : def.mid) ?? 'mortarWhistle';
    q.variant = -1;
    q.gain = def.base * heard.gain;
    q.pan = heard.pan;
    q.cutoff = heard.cutoff;
    // Stretch so the cut-off lands on the impact (the burst is voiced by the explosion).
    q.rate = Math.max(0.85, Math.min(1.5, dur / tti));
    q.from = Math.max(0, dur - tti * q.rate);
    q.delay = 0;
    q.bus = 'near';
    q.prio = PRIO.own;
    q.cat = c;
    q.catMax = def.max;
    q.body = def.body;
    q.take = '';
    if (this.mix.play(q)) this.playAcc[c]++;
    q.from = 0;
  }

  /** A bridge that went down since the last look is demolished, audibly. */
  private scanBridges(w: World): void {
    const b = this.bridges?.(w);
    if (!b || b.version === this.bridgeVersion) return;
    const first = this.bridgeVersion < 0;
    this.bridgeVersion = b.version;
    const seen = this.bridgeSeen && this.bridgeSeen.length === b.state.length ? this.bridgeSeen : new Uint8Array(b.state.length);
    for (let i = 0; i < b.state.length; i++) {
      const down = b.state[i] === 2 || b.state[i] === 3;
      if (down && !seen[i] && !first && b.sites[i]) this.add(C.Bridge, b.sites[i].x, b.sites[i].z, 1);
      seen[i] = down ? 1 : 0;
    }
    this.bridgeSeen = seen;
  }

  /** Distant layer: looped small arms and artillery beds for the fighting outside the view only. */
  private updateBeds(silent: boolean): void {
    const t = this.mix.ctx.currentTime;
    this.rumble ??= this.mix.loop('rumble', 0, 'amb');
    this.bedSmall ??= this.mix.loop('bedSmallArms', 1, 'amb');
    this.bedArty ??= this.mix.loop('bedArty', 0, 'amb');
    const k = Math.exp(-0.1 / 1.5);
    const smallRate = this.smallE / 0.1;
    const heavyRate = this.heavyE / 0.1;
    this.smallE = 0;
    this.heavyE = 0;
    this.bedSmallLevel = this.bedSmallLevel * k + (1 - k) * smallRate;
    this.bedHeavyLevel = this.bedHeavyLevel * k + (1 - k) * heavyRate;
    // Fighting in view pushes the loops further down: what is on screen is heard shot by shot.
    const room = silent ? 0 : 1 - BEDS.underFire * (1 - Math.exp(-this.localEnergy / 1.2));
    const smallT = bedLevel(this.bedSmallLevel, 0.6, BEDS.small) * room;
    const heavyT = bedLevel(this.bedHeavyLevel, 0.25, BEDS.heavy) * room;
    const rumbleT = Math.min(BEDS.rumble, this.distantEnergy * 0.2 + this.combat * 0.05) * room;
    const tc = silent ? 0.6 : 1.2;
    this.bedSmall?.gain.gain.setTargetAtTime(smallT, t, tc);
    this.bedArty?.gain.gain.setTargetAtTime(heavyT, t, tc);
    this.rumble?.gain.gain.setTargetAtTime(rumbleT, t, tc);
    const cut = 900 + 6000 * (1 - this.far);
    this.bedSmall?.filter.frequency.setTargetAtTime(cut, t, 0.5);
    this.bedArty?.filter.frequency.setTargetAtTime(cut * 0.6, t, 0.5);
    if (this.rumble) this.rumble.filter.frequency.value = 220;
  }


  private updateIntensity(dt: number, paused: boolean): void {
    if (paused) return;
    this.localEnergy *= Math.exp(-dt / 6);
    this.distantEnergy *= Math.exp(-dt / 4);
    this.fireRate += (this.fireAcc / Math.max(1e-3, dt) - this.fireRate) * Math.min(1, dt / 2);
    this.fireAcc = 0;
    this.combat = 1 - Math.exp(-this.fireRate / 80);
    const local = 1 - Math.exp(-this.localEnergy / 1.2);
    this.intensity = Math.min(1, 0.6 * local + 0.4 * this.combat);
  }

  private stats(dt: number): void {
    this.statT += dt;
    if (this.statT < 1) return;
    for (let c = 0; c < N; c++) {
      this.evRate[c] = this.evAcc[c] / this.statT;
      this.playRate[c] = this.playAcc[c] / this.statT;
    }
    this.evAcc.fill(0);
    this.playAcc.fill(0);
    this.statT = 0;
  }

  /** Per-category events/sec and voices/sec (for the debug hook). */
  rates(): Record<string, { ev: number; play: number }> {
    const out: Record<string, { ev: number; play: number }> = {};
    for (let c = 0; c < N; c++) out[CATS[c].name] = { ev: Math.round(this.evRate[c] * 10) / 10, play: Math.round(this.playRate[c] * 10) / 10 };
    return out;
  }

  /** Totals since the match began per category: events, voices, and both for shots in view. */
  totals(): Record<string, { ev: number; play: number; view: number; viewPlay: number }> {
    const out: Record<string, { ev: number; play: number; view: number; viewPlay: number }> = {};
    const t = this.total;
    for (let c = 0; c < N; c++) out[CATS[c].name] = { ev: t.ev[c], play: t.play[c], view: t.view[c], viewPlay: t.viewPlay[c] };
    return out;
  }

  /** Bed levels (debug). */
  beds(): { small: number; heavy: number } {
    return { small: Math.round(this.bedSmallLevel * 100) / 100, heavy: Math.round(this.bedHeavyLevel * 100) / 100 };
  }

  dispose(): void {
    for (const l of [this.rumble, this.bedSmall, this.bedArty]) l?.stop(1);
  }
}

/** Bed gain from a smoothed event rate: rises like a square root, saturates at 1. */
export function bedLevel(rate: number, scale: number, zoom: number): number {
  return Math.min(1, Math.sqrt(Math.max(0, rate) * scale) * 0.25) * zoom;
}

function vehicleNear(units: readonly Unit[], x: number, z: number, r: number): boolean {
  const r2 = r * r;
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.def.kind !== 'vehicle') continue;
    const dx = u.pos.x - x;
    const dz = u.pos.z - z;
    if (dx * dx + dz * dz < r2) return true;
  }
  return false;
}
