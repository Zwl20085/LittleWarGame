import type { CameraRig } from '../render/camera';
import type { Unit } from '../sim/types';
import type { World } from '../sim/world';
import { C, CATS, heCategory, shellCategory, weaponCategory } from './battleCats';
import { farness, hear, newEar, newHeard, zoomBand, type Ear, type ZoomBand } from './distance';
import { newReq, PRIO, type LoopVoice, type Mixer, type PlayReq } from './mixer';

const N = C.Count;
/** Gain under which an event is not worth aggregating at all. */
const AUDIBLE = 0.012;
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
 * hears every event through the camera-ear distance model (distance.ts), aggregates per
 * category and fires at most one voice per category cooldown. Small arms too far to voice
 * shot by shot, and the sheer amount of fighting in view, drive two battle beds instead.
 */
export class BattleListener {
  // Per-frame aggregation (loudest event wins; sum feeds the crowd boost).
  private readonly fBest = new Float64Array(N);
  private readonly fSum = new Float64Array(N);
  private readonly fPan = new Float64Array(N);
  private readonly fCut = new Float64Array(N);
  private readonly fDelay = new Float64Array(N);
  private readonly fWet = new Float64Array(N);
  // Pending (carried across frames until a voice fires).
  private readonly pBest = new Float64Array(N);
  private readonly pSum = new Float64Array(N);
  private readonly pPan = new Float64Array(N);
  private readonly pCut = new Float64Array(N);
  private readonly pDelay = new Float64Array(N);
  private readonly pWet = new Float64Array(N);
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
  private readonly whistled = new Int32Array(64).fill(-1);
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

  /** Accumulate one positioned event into a category. */
  private add(c: number, x: number, z: number, scale: number): void {
    this.evAcc[c]++;
    const def = CATS[c];
    const h = hear(this.ear, x, z, this.heard);
    const w = Math.min(1, h.gain * def.power) * scale;
    if (def.energy * w >= this.hotE) {
      this.hotE = def.energy * w;
      this.hotX = x;
      this.hotZ = z;
    }
    if (def.bed === 'small') this.smallE += w;
    else if (def.bed === 'heavy') this.heavyE += w * def.energy * 10;
    const sound = this.band === 'close' ? def.close : this.band === 'mid' ? def.mid : def.far;
    if (!sound || w < AUDIBLE) {
      this.culled++;
      if (def.energy >= 0.04) this.distantEnergy += def.energy * scale;
      return;
    }
    this.localEnergy += def.energy * w;
    this.fSum[c] += w;
    if (w > this.fBest[c]) {
      this.fBest[c] = w;
      this.fPan[c] = h.pan;
      this.fCut[c] = h.cutoff;
      this.fDelay[c] = h.delay;
      this.fWet[c] = h.wet;
    }
  }

  private setListener(rig: CameraRig): void {
    const e = this.ear;
    e.x = rig.target.x;
    e.z = rig.target.z;
    e.rightX = Math.sin(rig.yaw);
    e.rightZ = -Math.cos(rig.yaw);
    e.halfH = rig.halfHeight;
    e.aspect = Math.max(0.5, rig.aspect);
    this.band = zoomBand(e.halfH);
    this.far = farness(e.halfH);
    this.zoomGain = 1 - 0.75 * this.far;
  }

  update(dt: number, w: World, rig: CameraRig, paused: boolean, feed: boolean): void {
    this.setListener(rig);
    this.hotE *= Math.exp(-dt / 3);
    this.fBest.fill(0);
    this.fSum.fill(0);
    if (feed) {
      this.readFx(w);
      if (!paused) {
        this.scanWhistles(w);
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
          } else this.add(heCategory(e.radius), e.pos.x, e.pos.z, e.radius >= 4 ? 1 : 0.5);
          break;
        case 'death':
          if (e.vehicle) this.add(C.BrewUp, e.pos.x, e.pos.z, 1);
          break;
        case 'ricochet':
          this.add(C.Rico, e.pos.x, e.pos.z, 1);
          break;
      }
    }
  }

  /** Fire at most one voice per category whose cooldown has elapsed. */
  private fire(dt: number): void {
    const decay = Math.exp(-dt / 0.25);
    const q = this.req;
    for (let c = 0; c < N; c++) {
      const fb = this.fBest[c];
      this.pBest[c] *= decay;
      this.pSum[c] = this.pSum[c] * decay + this.fSum[c];
      if (fb > 0 && fb >= this.pBest[c]) {
        this.pBest[c] = fb;
        this.pPan[c] = this.fPan[c];
        this.pCut[c] = this.fCut[c];
        this.pDelay[c] = this.fDelay[c];
        this.pWet[c] = this.fWet[c];
      }
      this.cd[c] -= dt;
      if (this.cd[c] > 0 || this.pBest[c] < AUDIBLE || c === C.Whistle || c === C.Arrival) continue;
      const def = CATS[c];
      const sound = this.band === 'close' ? def.close : this.band === 'mid' ? def.mid : def.far;
      if (!sound) continue;
      // Busy battlefields thin out small-arms triggers instead of stacking them.
      const busy = def.bed === 'small' ? 1 + this.combat : 1;
      this.cd[c] = (def.cd[0] + Math.random() * (def.cd[1] - def.cd[0])) * busy;
      const crowd = Math.min(1.8, 1 + 0.3 * Math.log2(Math.max(1, this.pSum[c] / this.pBest[c])));
      q.id = sound;
      q.variant = -1;
      q.gain = def.base * this.pBest[c] * crowd;
      q.pan = this.pPan[c];
      q.cutoff = this.pCut[c];
      q.rate = 0.95 + Math.random() * 0.1;
      q.delay = this.pDelay[c] + Math.random() * 0.03;
      q.bus = this.pWet[c] > 0.45 ? 'far' : 'near';
      q.prio = def.prio;
      q.cat = c;
      q.catMax = def.max;
      if (this.mix.play(q)) this.playAcc[c]++;
      this.pBest[c] = 0;
      this.pSum[c] = 0;
    }
  }

  /** Incoming bombs and shells near the view whistle or rush in just before they land. */
  private scanWhistles(w: World): void {
    if (this.band === 'far') return;
    const g = w.data.rules.simulation.gravity_mps2;
    for (const p of w.projectiles) {
      if (p.kind !== 'shell' || p.vel.y >= 0 || p.done) continue;
      const heavy = (p.weapon?.id ?? '').startsWith('howitzer');
      const c = heavy ? C.Arrival : C.Whistle;
      const dur = heavy ? 1.6 : 1.5;
      const h = p.pos.y - w.terrain.heightAt(p.pos.x, p.pos.z);
      const v = -p.vel.y;
      const tti = (-v + Math.sqrt(v * v + 2 * g * Math.max(0, h))) / g;
      if (tti > dur * 1.05 || tti < dur * 0.6) continue;
      if (this.whistled.includes(p.id)) continue;
      const def = CATS[c];
      if (this.cd[c] > 0 || this.mix.catCount(c) >= def.max) continue;
      const heard = hear(this.ear, p.pos.x, p.pos.z, this.heard);
      if (heard.gain < 0.08) continue;
      this.whistled[this.whistleHead] = p.id;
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
      q.rate = Math.max(0.85, Math.min(1.5, dur / Math.max(0.3, tti)));
      q.delay = 0;
      q.bus = 'near';
      q.prio = PRIO.own;
      q.cat = c;
      q.catMax = def.max;
      if (this.mix.play(q)) this.playAcc[c]++;
    }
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

  /** Battle beds: distant small arms and artillery that follow the amount of fighting in view. */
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
    const smallT = silent ? 0 : bedLevel(this.bedSmallLevel, 0.6, 0.2 + 0.8 * this.far) * 0.5;
    const heavyT = silent ? 0 : bedLevel(this.bedHeavyLevel, 0.25, 0.35 + 0.65 * this.far) * 0.55;
    const rumbleT = silent ? 0 : Math.min(0.5, this.distantEnergy * 0.4 + this.combat * 0.1 + heavyT * 0.4);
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
