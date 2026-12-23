/**
 * Offline render harness (browser page, OfflineAudioContext): renders the owner's listening
 * samples through the game's real audio graph (Mixer buses, reverbs, limiter, BattleListener,
 * VehicleSounds, Ambience, Music) at 44.1 kHz stereo, then masters each file to about
 * -16 LUFS (wav.ts) and hands back a 16-bit WAV. Driven by .probe/5.1/audio/tools/render.mjs.
 */
import type { CameraRig } from '../../render/camera';
import type { World } from '../../sim/world';
import { Ambience } from '../ambience';
import { BattleListener } from '../battle';
import { SETTINGS_DEFAULTS } from '../../ui/settings';
import { LEVELS } from '../levels';
import { menuIntensity } from '../menu';
import { Mixer, newReq } from '../mixer';
import { Music, type MusicMode } from '../music';
import type { MusicEventKind } from '../director';
import type { MusicSample } from '../orchestra';
import { VehicleSounds } from '../vehicles';
import { PRIO } from '../voices';
import { RECIPES, SOUND_IDS } from '../recipes';
import { SampleBank } from '../samples/sampleBank';
import { moodFor, MusicDeck } from '../samples/musicDeck';
import type { Mood } from '../samples/manifest';
import { reels, type Cue, type LoopCue, type Reel } from './reels';
import { BattleScene, FRAMINGS, rigFor, SCENE_SECONDS } from './scene';
import { encodeWav16, masterTo, type MasterReport } from './wav';

const SR = 44100;
const STEP = 1 / 60;
/** Default slider positions (settings.ts DEFAULTS) as the engine squares them. */
const D = SETTINGS_DEFAULTS;
const VOL = { master: D.volMaster ** 2, music: D.volMusic ** 2 * LEVELS.music, sfx: D.volSfx ** 2 * LEVELS.sfx };

const bank = new Map<string, Float32Array>();
const orchestra = new Map<string, MusicSample>();

export interface RenderResult {
  readonly file: string;
  readonly seconds: number;
  readonly report: MasterReport;
  readonly renderMs: number;
  readonly wavB64: string;
  readonly stats: Record<string, number | string>;
}

/** Recorded takes on (default) or off (`?synth` on the page: the v1 synth renders). */
const useSamples = !location.search.includes('synth');

async function makeMixer(seconds: number): Promise<{ ctx: OfflineAudioContext; mix: Mixer }> {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  const mix = new Mixer({ ctx, worker: false, bank });
  mix.buildAll();
  if (useSamples) {
    const samples = new SampleBank(ctx, '/public/assets/audio/');
    await samples.load(SOUND_IDS);
    mix.samples = samples;
  }
  mix.master.gain.value = VOL.master;
  mix.musicBus.gain.value = VOL.music;
  mix.sfxBus.gain.value = VOL.sfx;
  mix.uiBus.gain.value = VOL.sfx;
  return { ctx, mix };
}

/** Step `tick` every STEP seconds of render time via suspend / resume. */
async function run(ctx: OfflineAudioContext, seconds: number, tick: (t: number) => void): Promise<AudioBuffer> {
  tick(0);
  const schedule = (t: number): void => {
    void ctx.suspend(t).then(() => {
      tick(t);
      if (t + STEP < seconds - 0.05) schedule(t + STEP);
      void ctx.resume();
    });
  };
  schedule(STEP);
  return ctx.startRendering();
}

function b64(bytes: Uint8Array): string {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
}

/** Master gain of battle-mid, reused for close / far so the three zooms keep their in-game balance. */
let sceneGainDb: number | null = null;

function finish(file: string, buf: AudioBuffer, t0: number, stats: Record<string, number | string>, fixedGainDb: number | null = null): RenderResult {
  const renderMs = performance.now() - t0;
  const chs = [buf.getChannelData(0).slice(), buf.getChannelData(1).slice()];
  const report = masterTo(chs, SR, -16, fixedGainDb);
  return { file, seconds: buf.duration, report, renderMs, wavB64: b64(encodeWav16(chs, SR)), stats };
}

/** Linear interpolation of a loop cue's [t, gain, rate] envelope. */
function envAt(env: LoopCue['env'], t: number): [number, number] {
  if (t <= env[0][0]) return [env[0][1], env[0][2]];
  for (let i = 1; i < env.length; i++) {
    const [t1, g1, r1] = env[i];
    if (t <= t1) {
      const [t0, g0, r0] = env[i - 1];
      const k = (t - t0) / Math.max(1e-6, t1 - t0);
      return [g0 + (g1 - g0) * k, r0 + (r1 - r0) * k];
    }
  }
  const last = env[env.length - 1];
  return [last[1], last[2]];
}

async function renderReel(reel: Reel): Promise<RenderResult> {
  const t0 = performance.now();
  const { ctx, mix } = await makeMixer(reel.seconds);
  const q = newReq();
  const loops = new Map<LoopCue, ReturnType<Mixer['loop']>>();
  const started = new Set<Cue>();
  const buf = await run(ctx, reel.seconds, (t) => {
    for (const c of reel.cues) {
      if (c.kind === 'shot') {
        if (started.has(c) || t + STEP < c.at) continue;
        started.add(c);
        Object.assign(q, { id: c.id, variant: c.variant, gain: c.gain, pan: c.pan, cutoff: 20000, rate: 1, delay: Math.max(0, c.at - t), bus: 'near', prio: PRIO.own, cat: 40, catMax: 99 });
        mix.play(q);
        continue;
      }
      const end = c.env[c.env.length - 1][0];
      if (t < c.env[0][0] - STEP || t > end + 0.5) continue;
      if (!loops.has(c)) {
        const l = mix.loop(c.id, c.variant, c.bus);
        if (l) l.filter.frequency.value = 18000;
        loops.set(c, l);
      }
      const l = loops.get(c);
      if (!l) continue;
      const [g, r] = envAt(c.env, t + STEP);
      l.gain.gain.setTargetAtTime(g, ctx.currentTime, 0.03);
      l.src.playbackRate.setTargetAtTime(r, ctx.currentTime, 0.05);
    }
  });
  return finish(reel.file, buf, t0, { voicePeak: mix.voicePeak });
}

async function renderScene(name: string): Promise<RenderResult> {
  const framing = FRAMINGS.find((f) => f.name === name);
  if (!framing) throw new Error(`unknown scene ${name}`);
  const t0 = performance.now();
  const seconds = SCENE_SECONDS + 2;
  const { ctx, mix } = await makeMixer(seconds);
  const scene = new BattleScene(11);
  const rig = rigFor(framing);
  const battle = new BattleListener(mix, null);
  const vehicles = new VehicleSounds(mix);
  const amb = new Ambience(mix, 'summer');
  let cpu = 0;
  const buf = await run(ctx, seconds, (t) => {
    const c0 = performance.now();
    scene.step(Math.min(t, SCENE_SECONDS), STEP);
    const w = scene.world;
    battle.update(STEP, w, rig, false, t < SCENE_SECONDS);
    vehicles.update(STEP, w, battle.ear, t >= SCENE_SECONDS);
    amb.update(STEP, w, battle.ear, battle.intensity, false);
    cpu += performance.now() - c0;
  });
  const frames = seconds / STEP;
  if (name !== 'battle-mid' && sceneGainDb === null) await renderScene('battle-mid');
  const res = finish(name, buf, t0, { voicePeak: mix.voicePeak, dropped: mix.dropped, stolen: mix.stolen, loops: mix.loops, updateMsPerFrame: Math.round((cpu / frames) * 1000) / 1000 }, name === 'battle-mid' ? null : sceneGainDb);
  if (name === 'battle-mid') sceneGainDb = res.report.gainDb;
  return res;
}

/** Music render: a state curve (mode, intensity, outcome) and situation events at times. */
interface MusicJob {
  readonly seconds: number;
  at(t: number): { mode: MusicMode; x: number; outcome: 'victory' | null };
  readonly events: readonly (readonly [number, MusicEventKind])[];
}

const MUSIC_JOBS: Record<string, MusicJob> = {
  'music-menu': { seconds: 75, at: (t) => ({ mode: 'title', x: menuIntensity(t * 1.33), outcome: null }), events: [] },
  'music-calm-to-battle': {
    seconds: 88,
    at: (t) => ({
      mode: 'battle',
      x: t < 20 ? 0.05 : t < 34 ? 0.05 + ((t - 20) / 14) * 0.4 : t < 60 ? 0.92 : t < 70 ? 0.3 : 0.1,
      outcome: t >= 70 ? 'victory' : null,
    }),
    events: [[36, 'offensiveLaunched']],
  },
};

async function renderMusic(name: string): Promise<RenderResult> {
  const job = MUSIC_JOBS[name];
  const t0 = performance.now();
  const { ctx, mix } = await makeMixer(job.seconds + 3);
  const music = new Music(mix, { worker: false, seed: 7 });
  music.buildAll(orchestra);
  const deck = mix.samples ? new MusicDeck(ctx, mix.musicIn, mix.samples, false) : null;
  await deck?.preload(['menu', 'calm', 'tension', 'battle', 'victory', 'defeat']);
  let mood: Mood | null = null;
  let since = 0;
  const titles = new Set<string>();
  const fired = new Set<number>();
  let smooth = 0;
  let genLevel = 1;
  const buf = await run(ctx, job.seconds + 3, (t) => {
    const s = job.at(Math.min(t, job.seconds));
    smooth += (s.x - smooth) * Math.min(1, STEP / (s.x > smooth ? 1.5 : 6));
    job.events.forEach(([at, kind], i) => {
      if (t >= at && !fired.has(i)) {
        fired.add(i);
        music.event(kind);
      }
    });
    music.setMode(s.mode);
    music.setMood({ retreat: false, outcome: s.outcome, stinger: null });
    if (deck && t <= job.seconds) {
      const want = moodFor({ mode: s.mode, intensity: smooth, outcome: s.outcome }, mood, t - since);
      if (want !== mood) {
        mood = want;
        since = t;
        deck.setMood(deck.has(want) ? want : null);
      }
      deck.update();
      if (deck.title) titles.add(`${t.toFixed(0)}s ${mood}: ${deck.title}`);
    }
    if (deck && t > job.seconds) deck.setMood(null);
    const gen = t > job.seconds || deck?.playing ? 0 : 1;
    if (gen !== genLevel) {
      genLevel = gen;
      music.fade(gen, 2.5);
    }
    music.update(smooth);
  });
  return finish(name, buf, t0, { notesPerSec: Math.round(music.notesPerSec * 10) / 10, tracks: [...new Set([...titles].map((x) => x.replace(/^\d+s /, '')))].join(' | ') });
}

/** One frame of a fight recorded from the running game (events, falling shells, camera). */
export interface ReplayFrame {
  readonly dt: number;
  /** x, z, yaw, visible half-height, aspect, elevation (deg). */
  readonly cam: readonly [number, number, number, number, number, number];
  readonly fx: readonly { readonly t: string; readonly pos: { x: number; y: number; z: number }; readonly armour?: boolean; readonly bld?: number }[];
  readonly pr: readonly object[];
}

/** A recorded fight through the live mix at its real level (no loudness mastering), with or without music. */
async function renderReplay(frames: readonly ReplayFrame[], withMusic: boolean): Promise<RenderResult> {
  const t0 = performance.now();
  const seconds = frames.reduce((s, f) => s + f.dt, 0);
  const { ctx, mix } = await makeMixer(seconds);
  const battle = new BattleListener(mix, null);
  const deck = withMusic && mix.samples ? new MusicDeck(ctx, mix.musicIn, mix.samples, false) : null;
  await deck?.preload(['battle']);
  deck?.setMood('battle');
  let i = 0;
  let next = 0;
  const buf = await run(ctx, seconds, (t) => {
    for (; i < frames.length && next <= t; next += frames[i++].dt) {
      const f = frames[i];
      const [x, z, yaw, halfHeight, aspect, elevationDeg] = f.cam;
      const at = (px: number, pz: number): number => f.fx.find((e) => e.pos.x === px && e.pos.z === pz)?.bld ?? 0;
      const w = {
        fx: f.fx, projectiles: f.pr, aliveUnits: f.fx.filter((e) => e.armour).map((e) => ({ def: { kind: 'vehicle' }, pos: e.pos })),
        terrain: { buildingH: at, heightAt: () => 0 }, data: { rules: { simulation: { gravity_mps2: 9.81 } } },
      } as unknown as World;
      battle.update(f.dt, w, { target: { x, y: 0, z }, yaw, halfHeight, aspect, elevationDeg } as unknown as CameraRig, false, true);
      mix.duckMusic(battle.intensity * 0.8);
    }
  });
  return finish('replay', buf, t0, { voicePeak: mix.voicePeak, stolen: mix.stolen }, 0);
}

async function render(name: string): Promise<RenderResult> {
  if (name.startsWith('battle-')) return renderScene(name);
  if (name.startsWith('music-')) return renderMusic(name);
  const { mix: probe } = await makeMixer(0.01);
  const s = probe.samples;
  const n = (id: Parameters<typeof probe.buffer>[0]): number => s?.has(id) ? (s.manifest.sounds[id]?.takes.length ?? 1) : 0;
  const reel = reels((id, v) => (n(id) ? s?.pick(id, 'close', v)?.buf.duration : probe.buffer(id, v)?.duration) ?? 1, (id) => n(id) || RECIPES[id].variants, !!s?.has('engTankDrive')).find((r) => r.file === name);
  if (!reel) throw new Error(`unknown reel ${name}`);
  return renderReel(reel);
}

function jobs(): string[] {
  const probe = (): number => 1;
  return [...reels(probe).map((r) => r.file), ...FRAMINGS.map((f) => f.name), ...Object.keys(MUSIC_JOBS)];
}

(window as unknown as { audioRender: unknown }).audioRender = { render, renderReplay, jobs };
document.title = 'audio-render-ready';
