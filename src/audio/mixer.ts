import { impulse } from './dsp';
import { impactDuckGain, scheduleDuck } from './impactDuck';
import { ceilingCurve } from './limiter';
import { LEVELS } from './levels';
import type { SampleBank } from './samples/sampleBank';
import type { SoundId } from './sounds';
import { MAX_VOICES, PRIO, VoicePool } from './voices';

export { MAX_VOICES, PRIO };

/** A long-lived looping voice; the caller owns it and must call stop(). */
export interface LoopVoice {
  readonly src: AudioBufferSourceNode;
  readonly gain: GainNode;
  readonly pan: StereoPannerNode;
  readonly filter: BiquadFilterNode;
  stop(fade: number): void;
}

export type LoopBus = 'near' | 'far' | 'amb';

/** Fade of a stolen voice (s). */
const CUT_S = 0.08;

export type Bus = 'near' | 'far' | 'ui' | 'alert';

/** Reusable play request — callers fill one shared object instead of allocating. */
export interface PlayReq {
  id: SoundId;
  variant: number;
  gain: number;
  pan: number;
  /** Lowpass cutoff (Hz); >= 16000 skips the filter node. */
  cutoff: number;
  rate: number;
  delay: number;
  bus: Bus;
  prio: number;
  /** Category for per-category concurrency limits (index into the caller's table). */
  cat: number;
  /** Max concurrent voices in this category. */
  catMax: number;
  /** Length (s) of the part that must be heard; the tail after it may be cut (0 = all of it). */
  body: number;
  /** Start this far into the take (s). */
  from: number;
  /** Recorded take to prefer ('' = distant takes on the far bus, close ones elsewhere). */
  take: 'close' | 'distant' | '';
}

/** Deepest music duck under heavy battle fire (gain 0.4 = -8 dB). */
export const MUSIC_DUCK_MAX = 0.6;

/**
 * Music gain under battle effects: none for a few shots, easing down to 1 - MUSIC_DUCK_MAX once the
 * near-field fire load (0–1, scaled by the effects volume) is that of a battle in view. Pure.
 */
export function musicDuckGain(load: number): number {
  const t = Math.max(0, Math.min(1, (load - 0.12) / 0.38));
  return 1 - MUSIC_DUCK_MAX * t * t * (3 - 2 * t);
}

export const newReq = (): PlayReq => ({ id: 'click', variant: -1, gain: 1, pan: 0, cutoff: 20000, rate: 1, delay: 0, bus: 'near', prio: 1, cat: 0, catMax: 99, body: 0, from: 0, take: '' });

/**
 * Owns the AudioContext graph: master chain with glue compressor + brick-wall limiter,
 * music / effects / UI buses and the effects reverb.
 */
export class Mixer {
  readonly ctx: BaseAudioContext;
  /** The realtime context (null when rendering offline). */
  readonly live: AudioContext | null;
  /** Ambience and battle beds (under the effects slider, ducked with the battle by alerts). */
  readonly ambBus: GainNode;
  readonly master: GainNode;
  readonly musicBus: GainNode;
  readonly sfxBus: GainNode;
  readonly uiBus: GainNode;
  /** Ducked briefly while an alert plays (priority). */
  readonly sfxDuck: GainNode;
  readonly musicIn: GainNode;
  /** Side-chain style duck of the score under heavy battle fire (see duckMusic). */
  readonly musicDuck: GainNode;
  /** Short dip of the other effects and the music under a close heavy blast (impactDuck.ts). */
  readonly impactDuck: GainNode;
  readonly musicHit: GainNode;
  /** Near voices that trigger the impact duck play here, past the duck. */
  private readonly nearHot: GainNode;
  private lastDuck = 1;
  private readonly near: GainNode;
  private readonly far: GainNode;
  private readonly meter: AnalyserNode;
  private meterBuf: Float32Array | null = null;

  // Voice pool (fixed arrays, no per-play bookkeeping allocations).
  readonly pool = new VoicePool();
  private readonly vSrc: (AudioBufferSourceNode | null)[] = new Array(MAX_VOICES).fill(null);
  private readonly vGain: (GainNode | null)[] = new Array(MAX_VOICES).fill(null);
  readonly plays: Record<string, number> = {};
  /** Loop voices currently running (debug / budget). */
  loops = 0;
  /** The recorded takes (assets/audio); no sound without them. */
  samples: SampleBank | null = null;

  /** `offline`: render into this context instead of the speakers (src/audio/offline). */
  constructor(offline?: BaseAudioContext) {
    if (offline) {
      this.ctx = offline;
      this.live = null;
    } else {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.live = new AC({ latencyHint: 'interactive' });
      this.ctx = this.live;
    }
    const c = this.ctx;
    const glue = c.createDynamicsCompressor();
    // Gentle glue (slow attack keeps transients), then a fast brick-wall safety limiter.
    glue.threshold.value = -18; glue.knee.value = 12; glue.ratio.value = 2.5; glue.attack.value = 0.02; glue.release.value = 0.25;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -2.5; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.12;
    // Last stage: a soft hard-ceiling (the compressor-limiter alone can overshoot on transients).
    const ceiling = c.createWaveShaper();
    ceiling.curve = ceilingCurve();
    ceiling.oversample = '2x';
    this.master = c.createGain();
    this.master.connect(glue).connect(limiter).connect(ceiling).connect(c.destination);
    this.meter = c.createAnalyser();
    this.meter.fftSize = 2048;
    ceiling.connect(this.meter);
    // Music bus EQ: rumble cut, a little less low-mid mud, a touch of air; then the duck.
    this.musicBus = c.createGain();
    this.musicDuck = c.createGain();
    this.musicHit = c.createGain();
    const eq = (type: BiquadFilterType, f: number, q: number, g: number): BiquadFilterNode => {
      const b = c.createBiquadFilter();
      b.type = type;
      b.frequency.value = f;
      b.Q.value = q;
      b.gain.value = g;
      return b;
    };
    this.musicBus
      .connect(eq('highpass', 32, 0.7, 0))
      .connect(eq('peaking', 320, 0.9, -2))
      .connect(eq('highshelf', 7000, 0.7, 1))
      .connect(this.musicDuck)
      .connect(this.musicHit)
      .connect(this.master);
    this.sfxBus = c.createGain();
    this.sfxBus.connect(this.master);
    this.uiBus = c.createGain();
    this.uiBus.connect(this.master);
    this.sfxDuck = c.createGain();
    this.sfxDuck.connect(this.sfxBus);
    this.impactDuck = c.createGain();
    this.impactDuck.connect(this.sfxDuck);
    this.nearHot = c.createGain();
    this.nearHot.connect(this.sfxDuck);
    this.near = c.createGain();
    this.far = c.createGain();
    this.near.connect(this.impactDuck);
    this.ambBus = c.createGain();
    this.ambBus.connect(this.impactDuck);
    this.far.gain.value = 0.8;
    this.far.connect(this.impactDuck);
    // Effects reverb: short outdoor slap, mostly on distant sounds.
    const verb = c.createConvolver();
    const ir = impulse(c.sampleRate, 1.4, 31, 3000);
    const irBuf = c.createBuffer(2, ir[0].length, c.sampleRate);
    ir.forEach((ch, i) => irBuf.copyToChannel(ch, i));
    verb.buffer = irBuf;
    const sfxSend = c.createGain();
    sfxSend.gain.value = 0.5;
    const nearSend = c.createGain();
    nearSend.gain.value = 0.12;
    this.near.connect(nearSend).connect(verb);
    this.nearHot.connect(nearSend);
    this.far.connect(sfxSend).connect(verb);
    verb.connect(this.sfxDuck);
    this.musicIn = c.createGain();
    this.musicIn.connect(this.musicBus);
  }

  /** Output level of the last ~43 ms (debug): [rms, peak]. */
  level(): [number, number] {
    const b = (this.meterBuf ??= new Float32Array(this.meter.fftSize));
    this.meter.getFloatTimeDomainData(b);
    let sum = 0;
    let peak = 0;
    for (let i = 0; i < b.length; i++) {
      sum += b[i] * b[i];
      peak = Math.max(peak, Math.abs(b[i]));
    }
    return [Math.sqrt(sum / b.length), peak];
  }

  /** Active one-shot voices right now. */
  activeVoices(): number {
    return this.pool.active(this.ctx.currentTime);
  }

  /** Count active voices in a category. */
  catCount(cat: number): number {
    return this.pool.catCount(this.ctx.currentTime, cat);
  }

  get voicePeak(): number {
    return this.pool.peak;
  }

  get dropped(): number {
    return this.pool.dropped;
  }

  get stolen(): number {
    return this.pool.stolen;
  }

  /** Play a one-shot through the voice pool. Returns false when culled/dropped. */
  play(q: PlayReq): boolean {
    const rec = this.samples?.pick(q.id, q.take || (q.bus === 'far' ? 'distant' : 'close'), q.variant);
    if (!rec || q.gain < 0.004) return false;
    const now = this.ctx.currentTime;
    const claim = this.pool.claim(now, q.prio, q.cat, q.catMax, q.gain);
    const slot = claim.slot;
    if (slot < 0) return false;
    if (claim.victim >= 0) this.cut(claim.victim, now);
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = rec.buf;
    src.playbackRate.value = q.rate;
    const g = c.createGain();
    const level = Math.min(1.5, q.gain * rec.gain);
    g.gain.value = level;
    let head: AudioNode = g;
    let last: AudioNode = g;
    if (q.cutoff < 16000) {
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = Math.max(80, q.cutoff);
      f.Q.value = 0.5;
      f.connect(g);
      head = f;
    }
    src.connect(head);
    const duck = impactDuckGain(q.id, q.gain, q.bus);
    const out = q.bus === 'far' ? this.far : q.bus === 'near' ? (duck < 1 ? this.nearHot : this.near) : this.uiBus;
    if (q.pan !== 0 && c.createStereoPanner) {
      const p = c.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, q.pan));
      g.connect(p);
      last = p;
    }
    last.connect(out);
    const at = now + Math.max(0, q.delay);
    if (q.from > 0) {
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(level, at + 0.03);
    }
    src.start(at, q.from);
    if (duck < 1) {
      scheduleDuck(this.impactDuck.gain, at, duck);
      scheduleDuck(this.musicHit.gain, at, duck);
    }
    if (q.body > 0) g.gain.setTargetAtTime(level * LEVELS.tail, at + q.body, LEVELS.tailFadeS);
    this.vSrc[slot] = src;
    this.vGain[slot] = g;
    const end = at + Math.max(0, rec.buf.duration - q.from) / Math.max(0.1, q.rate);
    this.pool.commit(slot, end, q.prio, q.cat, q.body > 0 ? at + q.body : end);
    src.onended = () => {
      if (this.vSrc[slot] === src) {
        this.vSrc[slot] = null;
        this.vGain[slot] = null;
      }
      src.disconnect();
      last.disconnect();
    };
    this.plays[q.id] = (this.plays[q.id] ?? 0) + 1;
    return true;
  }

  /** Fade a stolen voice out quickly (a bare stop would click). */
  private cut(slot: number, now: number): void {
    const p = this.vGain[slot]?.gain;
    p?.cancelScheduledValues(now);
    p?.setTargetAtTime(0, now, CUT_S / 4);
    try { this.vSrc[slot]?.stop(now + CUT_S); } catch { /* already stopped */ }
  }

  /** Duck the score under heavy fire; `load` 0–1 (fast down, slow recovery). */
  duckMusic(load: number): void {
    const g = musicDuckGain(load);
    if (Math.abs(g - this.lastDuck) < 0.01) return;
    const t = this.ctx.currentTime;
    this.musicDuck.gain.setTargetAtTime(g, t, g < this.lastDuck ? 0.25 : 1.2);
    this.lastDuck = g;
  }

  /** Long-lived looping voice; starts silent (gain 0) at a random offset. Caller owns it. */
  loop(id: SoundId, variant: number, bus: LoopBus = 'near'): LoopVoice | null {
    const rec = this.samples?.pick(id, 'close', Math.max(0, variant));
    if (!rec) return null;
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = rec.buf;
    src.loop = true;
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 2000;
    const gain = c.createGain();
    gain.gain.value = 0;
    const pan = c.createStereoPanner();
    const out = bus === 'amb' ? this.ambBus : bus === 'far' ? this.far : this.near;
    // A recorded loop carries its manifest gain on a fixed trim stage (callers drive `gain`).
    const trim = c.createGain();
    trim.gain.value = rec.gain * LEVELS.loops;
    src.connect(filter).connect(trim).connect(gain).connect(pan).connect(out);
    src.start(c.currentTime + 0.01, Math.random() * rec.buf.duration);
    this.loops++;
    let stopped = false;
    const stop = (fade: number): void => {
      if (stopped) return;
      stopped = true;
      this.loops--;
      const t = c.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setTargetAtTime(0, t, Math.max(0.01, fade / 4));
      try { src.stop(t + fade + 0.05); } catch { /* already stopped */ }
      src.onended = () => { src.disconnect(); pan.disconnect(); };
    };
    return { src, gain, pan, filter, stop };
  }

  dispose(): void {
    void this.live?.close().catch(() => undefined);
  }
}
