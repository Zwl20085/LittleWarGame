import { inTheAir } from '../sim/air';
import type { PlaneKind } from '../sim/airTable';
import type { Unit } from '../sim/types';
import type { World } from '../sim/world';
import { cutoffAt, DISTANCE, hear, newHeard, type Ear, type Heard } from './distance';
import { newReq, PRIO, type LoopVoice, type Mixer } from './mixer';
import type { SoundId } from './sounds';

/**
 * Movement sound in view: the nearest tanks (engine idle / under load + track clatter that
 * follow speed), trucks, trains (chuff + rail joints + an occasional whistle), marching
 * columns, digging, aircraft and ships. The scan over the mirror's units runs ten times a second; each kind
 * has a fixed number of loop slots (the loop budget), reassigned to the loudest sources with
 * stickiness so a slot does not hop between neighbours.
 */
export const LOOP_BUDGET = { tanks: 4, trucks: 2, trains: 1, planes: 3, ships: 2 } as const;

const SCAN_S = 0.1;
const TANK_CLASS: Record<string, number> = { light_tank: 0, medium_tank: 1, heavy_tank: 2 };
const TRUCKS = new Set(['supply_truck', 'motor_inf']);
/** Gains of each part at full level. */
const LEVEL = { idle: 0.32, drive: 0.42, truck: 0.3, plane: 0.42, ship: 0.34, wash: 0.3, chuff: 0.4, wheels: 0.32, march: 0.4, dig: 0.38 } as const;
/** The pitch of an aircraft's engine: the light ones scream, the bombers drone. */
const PLANE_RATE: Record<PlaneKind, number> = { recon: 1, fighter: 1.25, attack: 1.08, bomber: 0.76 };
/** Marine diesels: the truck engine turning over slowly, lower for the bigger hull. */
const SHIP_RATE: Record<string, number> = { supply_ship: 0.55, troop_ship: 0.5, merchant_ship: 0.52, destroyer: 0.62, submarine: 0.7, battleship: 0.42, carrier: 0.4 };
/** Train speed (m/s) at which the chuff loop plays at its recorded rate. */
const TRAIN_REF_MPS = 12;
const CAT_WHISTLE = 30;
/** Train take selector range: pick() wraps it onto however many chuff / wheels takes ship. */
const TRAIN_TAKES = 12;

interface Slot {
  id: number;
  variant: number;
  voices: LoopVoice[];
  keep: boolean;
}

interface Candidate {
  id: number;
  variant: number;
  gain: number;
  pan: number;
  cutoff: number;
  speed: number;
  /** Playback rate of the engine at rest (ships). */
  rate?: number;
}

export class VehicleSounds {
  private t = 0;
  private readonly heard: Heard = newHeard();
  private readonly tanks: (Slot | null)[] = new Array(LOOP_BUDGET.tanks).fill(null);
  private readonly trucks: (Slot | null)[] = new Array(LOOP_BUDGET.trucks).fill(null);
  private readonly trains: (Slot | null)[] = new Array(LOOP_BUDGET.trains).fill(null);
  private readonly planes: (Slot | null)[] = new Array(LOOP_BUDGET.planes).fill(null);
  private readonly ships: (Slot | null)[] = new Array(LOOP_BUDGET.ships).fill(null);
  private march: LoopVoice | null = null;
  private marchVariant = -1;
  private digging: LoopVoice | null = null;
  private readonly fortProgress = new Map<number, number>();
  private readonly trainS = new Map<number, number>();
  private lastTime = -1;
  private whistleIn = 6;
  private readonly req = newReq();
  /** Debug: sources heard in the last scan. */
  heardTanks = 0;
  marchers = 0;
  diggers = 0;

  constructor(private readonly mix: Mixer) {}

  update(dt: number, w: World, ear: Ear, paused: boolean): void {
    this.t -= dt;
    if (this.t > 0) return;
    this.t = SCAN_S;
    const elapsed = this.lastTime < 0 ? SCAN_S : Math.max(1e-3, w.time - this.lastTime);
    this.lastTime = w.time;
    if (paused) {
      this.silenceAll(0.3);
      return;
    }
    const tanks: Candidate[] = [];
    const trucks: Candidate[] = [];
    const truckDrives = Math.max(1, (this.mix.samples?.count('engTruck') ?? 0) - 1);
    let marchW = 0;
    let marchPan = 0;
    for (const u of w.aliveUnits) {
      if (u.hp <= 0) continue;
      const cls = TANK_CLASS[u.def.id];
      if (cls !== undefined) this.candidate(tanks, u, ear, cls, 0.05);
      else if (TRUCKS.has(u.def.arm)) {
        if (u.moving || u.def.arm === 'supply_truck') this.candidate(trucks, u, ear, u.id % truckDrives, 0.06);
      } else if (u.def.kind === 'infantry' && u.moving && u.rail?.stage !== 'aboard' && u.rail?.stage !== 'craft') {
        const h = hear(ear, u.pos.x, u.pos.z, this.heard);
        marchW += h.gain;
        marchPan += h.pan * h.gain;
      }
    }
    this.heardTanks = tanks.length;
    this.assign(this.tanks, tanks, (c) => [['engTankIdle', c.variant], ['engTankDrive', c.variant]], (s, c) => this.driveTank(s, c));
    // Recorded trucks: take 0 is the idle, every later take a drive; each truck keeps one drive take.
    this.assign(this.trucks, trucks, (c) => [['engTruck', 0], ['engTruck', 1 + c.variant]], (s, c) => this.driveTruck(s, c));
    // Recorded trains: each train keeps one chuff and one wheels take (index wraps per id).
    this.assign(this.trains, this.trainCandidates(w, ear, elapsed), (c) => [['trainChuff', c.variant], ['trainWheels', c.variant]], (s, c) => this.driveTrain(s, c));
    // 6.1: the aircraft in the air, each kind with its own engine.
    this.assign(this.planes, this.planeCandidates(w, ear), (c) => [['engPlane', c.variant]], (s, c) => this.drivePlane(s, c));
    // Ships: engine and the water along the hull.
    this.assign(this.ships, this.shipCandidates(w, ear), () => [['engTruck', 0], ['ambRiver', 0]], (s, c) => this.driveShip(s, c));
    this.updateMarch(w, ear, marchW, marchPan);
    this.updateDig(w, ear);
    this.updateWhistle(w, ear);
  }

  private candidate(list: Candidate[], u: Unit, ear: Ear, variant: number, min: number): void {
    const h = hear(ear, u.pos.x, u.pos.z, this.heard);
    if (h.gain < min) return;
    const speed = u.moving ? Math.min(1, u.speedNow / Math.max(0.1, u.def.speed)) : 0;
    list.push({ id: u.id, variant, gain: h.gain, pan: h.pan, cutoff: h.cutoff, speed });
  }

  private planeCandidates(w: World, ear: Ear): Candidate[] {
    const out: Candidate[] = [];
    for (const p of w.planes) {
      if (!inTheAir(p) && p.state !== 'falling') continue;
      const h = hear(ear, p.x, p.z, this.heard);
      if (h.gain >= 0.04) out.push({ id: p.id, variant: p.kind === 'recon' ? 0 : 1, gain: h.gain, pan: h.pan, cutoff: h.cutoff, speed: 1, rate: PLANE_RATE[p.kind] * (p.state === 'falling' ? 1.35 : 1) });
    }
    return out;
  }

  private shipCandidates(w: World, ear: Ear): Candidate[] {
    const out: Candidate[] = [];
    for (const u of w.ships) {
      if (u.hp <= 0) continue;
      this.candidate(out, u, ear, 0, 0.05);
      const c = out[out.length - 1];
      if (c?.id === u.id) c.rate = SHIP_RATE[u.def.id] ?? 0.55;
    }
    return out;
  }

  private trainCandidates(w: World, ear: Ear, elapsed: number): Candidate[] {
    const out: Candidate[] = [];
    const trains = w.transport?.trains;
    if (!trains) return out;
    for (const tr of trains) {
      const prev = this.trainS.get(tr.id) ?? tr.s;
      this.trainS.set(tr.id, tr.s);
      const v = Math.abs(tr.s - prev) / elapsed;
      const h = hear(ear, tr.pos.x, tr.pos.z, this.heard);
      if (h.gain < 0.05) continue;
      out.push({ id: tr.id, variant: tr.id % TRAIN_TAKES, gain: h.gain, pan: h.pan, cutoff: h.cutoff, speed: v / TRAIN_REF_MPS });
    }
    return out;
  }

  /**
   * Give the loudest candidates a slot: a source keeps its slot while it stays in the top
   * set; free slots go to the rest; unused slots fade to silence (loops are kept for reuse).
   */
  private assign(slots: (Slot | null)[], cands: Candidate[], parts: (c: Candidate) => [SoundId, number][], drive: (s: Slot, c: Candidate) => void): void {
    cands.sort((a, b) => b.gain - a.gain);
    const top = cands.slice(0, slots.length);
    for (const s of slots) if (s) s.keep = false;
    const unplaced: Candidate[] = [];
    for (const c of top) {
      const s = slots.find((x) => x && x.id === c.id && x.variant === c.variant);
      if (s) {
        s.keep = true;
        drive(s, c);
      } else unplaced.push(c);
    }
    for (const c of unplaced) {
      let i = slots.findIndex((x) => x && !x.keep && x.variant === c.variant);
      if (i < 0) i = slots.findIndex((x) => !x || !x.keep);
      if (i < 0) continue;
      let s = slots[i];
      if (!s || s.variant !== c.variant) {
        // Recordings still decoding: try again next frame.
        if (!parts(c).every(([id]) => !!this.mix.samples?.has(id))) continue;
        s?.voices.forEach((v) => v.stop(0.3));
        const voices = parts(c).map(([id, v]) => this.mix.loop(id, v)).filter((v): v is LoopVoice => !!v);
        s = { id: c.id, variant: c.variant, voices, keep: true };
        slots[i] = s;
      }
      s.id = c.id;
      s.keep = true;
      drive(s, c);
    }
    for (const s of slots) if (s && !s.keep) this.level(s.voices, 0, 0, 0.6);
  }

  private level(voices: readonly LoopVoice[], gain: number, pan: number, tc: number, cutoff = 20000): void {
    const t = this.mix.ctx.currentTime;
    for (const v of voices) {
      v.gain.gain.setTargetAtTime(gain, t, tc);
      v.pan.pan.setTargetAtTime(pan, t, 0.15);
      v.filter.frequency.setTargetAtTime(Math.min(18000, cutoff), t, 0.2);
    }
  }

  private driveTank(s: Slot, c: Candidate): void {
    const [idle, drive] = s.voices;
    const t = this.mix.ctx.currentTime;
    const sp = c.speed;
    const set = (v: LoopVoice | undefined, g: number, rate: number): void => {
      if (!v) return;
      v.gain.gain.setTargetAtTime(g * c.gain, t, 0.25);
      v.src.playbackRate.setTargetAtTime(rate, t, 0.4);
      v.pan.pan.setTargetAtTime(c.pan, t, 0.15);
      v.filter.frequency.setTargetAtTime(Math.min(18000, c.cutoff), t, 0.2);
    };
    set(idle, LEVEL.idle * (1 - 0.7 * sp), 1 + 0.25 * sp);
    set(drive, LEVEL.drive * Math.min(1, sp * 1.6), 0.8 + 0.45 * sp);
  }

  private driveTruck(s: Slot, c: Candidate): void {
    const [idle, drive] = s.voices;
    const t = this.mix.ctx.currentTime;
    for (const [v, g, rate] of [[idle, LEVEL.truck * (1 - c.speed), 1 + 0.2 * c.speed], [drive, LEVEL.truck * Math.min(1, c.speed * 1.5), 0.85 + 0.4 * c.speed]] as const) {
      if (!v) continue;
      v.gain.gain.setTargetAtTime(g * c.gain, t, 0.25);
      v.src.playbackRate.setTargetAtTime(rate, t, 0.4);
      v.pan.pan.setTargetAtTime(c.pan, t, 0.15);
      v.filter.frequency.setTargetAtTime(Math.min(18000, c.cutoff), t, 0.2);
    }
  }

  private drivePlane(s: Slot, c: Candidate): void {
    for (const v of s.voices) v.src.playbackRate.setTargetAtTime(c.rate ?? 1, this.mix.ctx.currentTime, 0.4);
    this.level(s.voices, LEVEL.plane * c.gain, c.pan, 0.3, c.cutoff);
  }

  private driveShip(s: Slot, c: Candidate): void {
    const t = this.mix.ctx.currentTime;
    const [engine, wash] = s.voices;
    engine?.src.playbackRate.setTargetAtTime((c.rate ?? 0.55) * (1 + 0.25 * c.speed), t, 0.8);
    if (engine) this.level([engine], LEVEL.ship * (0.5 + 0.5 * c.speed) * c.gain, c.pan, 0.5, Math.min(1400, c.cutoff));
    if (wash) this.level([wash], LEVEL.wash * c.speed * c.gain, c.pan, 0.8, c.cutoff);
  }

  private driveTrain(s: Slot, c: Candidate): void {
    const [chuff, wheels] = s.voices;
    const t = this.mix.ctx.currentTime;
    const moving = c.speed > 0.05;
    const rate = Math.max(0.35, Math.min(1.6, c.speed));
    for (const [v, g] of [[chuff, LEVEL.chuff], [wheels, LEVEL.wheels * Math.min(1, c.speed)]] as const) {
      if (!v) continue;
      v.gain.gain.setTargetAtTime(moving ? g * c.gain : 0, t, 0.4);
      v.src.playbackRate.setTargetAtTime(rate, t, 0.6);
      v.pan.pan.setTargetAtTime(c.pan, t, 0.2);
      v.filter.frequency.setTargetAtTime(Math.min(18000, c.cutoff), t, 0.2);
    }
  }

  private updateMarch(w: World, ear: Ear, sum: number, panSum: number): void {
    this.marchers = Math.round(sum * 10) / 10;
    const g = sum > 0.02 ? Math.min(1, Math.sqrt(sum / 6)) * LEVEL.march : 0;
    const groundRoad = w.terrain.groundAt(ear.x, ear.z);
    const variant = groundRoad === 1 || groundRoad === 3 ? 1 : 0;
    if (g > 0 && variant !== this.marchVariant) {
      this.march?.stop(0.5);
      this.march = this.mix.loop('march', variant);
      this.marchVariant = variant;
    }
    if (this.march) this.level([this.march], g, sum > 0 ? panSum / sum : 0, 0.5, Math.min(9000, nearCut(ear)));
  }

  /** Works whose progress moved since the last scan are being dug: the loop follows them. */
  private updateDig(w: World, ear: Ear): void {
    let sum = 0;
    let pan = 0;
    for (const f of w.forts) {
      const prev = this.fortProgress.get(f.id);
      this.fortProgress.set(f.id, f.progress);
      if (prev === undefined || f.progress <= prev || f.progress >= 1) continue;
      const h = hear(ear, f.pos.x, f.pos.z, this.heard);
      sum += h.gain;
      pan += h.pan * h.gain;
    }
    this.diggers = Math.round(sum * 10) / 10;
    const g = sum > 0.03 ? Math.min(1, Math.sqrt(sum / 2)) * LEVEL.dig : 0;
    if (g > 0 && !this.digging) this.digging = this.mix.loop('dig', 0);
    if (this.digging) this.level([this.digging], g, sum > 0 ? pan / sum : 0, 0.8, Math.min(9000, nearCut(ear)));
  }

  /** A moving train in view whistles now and then. */
  private updateWhistle(w: World, ear: Ear): void {
    this.whistleIn -= SCAN_S;
    if (this.whistleIn > 0) return;
    const tr = w.transport?.trains.find((x) => this.trains[0]?.id === x.id);
    if (!tr || !this.trains[0]?.keep) return;
    this.whistleIn = 25 + Math.random() * 20;
    const h = hear(ear, tr.pos.x, tr.pos.z, this.heard);
    const q = this.req;
    q.id = 'trainWhistle';
    q.variant = -1;
    q.gain = 0.45 * h.gain;
    q.pan = h.pan;
    q.cutoff = h.cutoff;
    q.rate = 1;
    q.delay = h.delay;
    q.bus = h.wet > 0.45 ? 'far' : 'near';
    q.prio = PRIO.near;
    q.cat = CAT_WHISTLE;
    q.catMax = 1;
    this.mix.play(q);
  }

  private silenceAll(tc: number): void {
    for (const s of [...this.tanks, ...this.trucks, ...this.trains, ...this.planes, ...this.ships]) if (s) this.level(s.voices, 0, 0, tc);
    if (this.march) this.level([this.march], 0, 0, tc);
    if (this.digging) this.level([this.digging], 0, 0, tc);
  }

  /** Loop voices held (debug / budget). */
  voices(): number {
    let n = 0;
    for (const s of [...this.tanks, ...this.trucks, ...this.trains, ...this.planes, ...this.ships]) n += s?.voices.length ?? 0;
    return n + (this.march ? 1 : 0) + (this.digging ? 1 : 0);
  }

  dispose(): void {
    for (const s of [...this.tanks, ...this.trucks, ...this.trains, ...this.planes, ...this.ships]) s?.voices.forEach((v) => v.stop(0.5));
    this.march?.stop(0.5);
    this.digging?.stop(0.5);
  }
}

/** Air absorption at the nearest any ground source can be (straight below the ear). */
function nearCut(ear: Ear): number {
  return cutoffAt(ear.halfH * DISTANCE.earHeight);
}
