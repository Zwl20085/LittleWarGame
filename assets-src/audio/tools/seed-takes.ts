/**
 * First draft of assets-src/audio/takes.json from the survey: per sound id, the events of its
 * source recordings that are clear of announcer slates and long enough, each limited by the
 * next event (so no take can run into the next sound). Each raw event is used by one id only.
 * The draft is then curated by hand after reading the contact sheets.
 *
 *   npx vite-node assets-src/audio/tools/seed-takes.ts   (needs the decode cache: run survey.ts first)
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { eventSpans, noiseFloorDb } from '../../../src/audio/samples/analysis/events';
import { cleanFilter, monoOf } from '../../../src/audio/samples/analysis/edit';
import { RAW, readWav } from './lib';

type P = 'close' | 'distant' | 'any';
interface Src { f: string; p: P; max: number; min: number; merge?: number; mode?: 'odd' | 'even' | 'whistle'; skip?: number[]; share?: boolean; accept?: Record<string, string>; ignoreSpeech?: boolean }
interface Id { family: string; gain: number; cap: number; nature?: Record<string, boolean>; srcs: Src[] }

const A = 'archive.org/', G33 = `${A}GOLD_TAPE_33_Explosions_and_War/`, G35 = `${A}GOLD_TAPE_35_Gun_Shots/`, RA = `${A}Red_Library_Guns_Artillery/`, RM = `${A}Red_Library_Guns_Machine/`, RE = `${A}Red_Library_Explosions/`, SX = `${A}SSE_Library_EXPLOSIONS/REAL/`, SD = `${A}SSE_Library_DESTRUCTION/COLLAPSE/`;
const s = (f: string, p: P, max: number, min: number, extra: Partial<Src> = {}): Src => ({ f, p, max, min, ...extra });
const TRUNC = 'tail truncated by the next event in the reel (still falling, faded over 0.2 s); single onset, checked on the sheet';
const IDS: Record<string, Id> = {
  rifleCrack: { family: 'rifles', gain: 1, cap: 3.5, srcs: [s(`${G35}G35-08a-Single Rifle Shot.wav`, 'close', 2, 0.3), s(`${G35}G35-17-Rifle Cracks.wav`, 'close', 8, 0.3), s(`${G35}G35-06-Low Rifle Shots.wav`, 'close', 5, 0.3), s(`${G35}G35-08-Rifle Shots in Distance.wav`, 'distant', 8, 0.5), s(`${G35}G35-01-Distant Rifle Shots.wav`, 'distant', 8, 0.5)] },
  rifleVolley: { family: 'rifles', gain: 1, cap: 4, nature: { burst: true }, srcs: [s(`${G35}G35-01-Distant Rifle Shots.wav`, 'any', 5, 1.5, { merge: 1.2 }), s(`${G33}G33-04-Rifle Cracks with Ricochet.wav`, 'close', 4, 1.5, { merge: 1.2 })] },
  mgFast: { family: 'machine-guns', gain: 1, cap: 3.5, nature: { burst: true }, srcs: [s(`${RM}R30-43-Rapid-Fire Machine Gun.wav`, 'close', 6, 0.8, { merge: 0.4 }), s(`${RM}R12-04-Browning Machine Gun.wav`, 'close', 5, 0.8, { merge: 0.4 }), s(`${RM}R12-18-Machine Gun Bursts.wav`, 'close', 6, 0.8, { merge: 0.4 })] },
  mgSlow: { family: 'machine-guns', gain: 1, cap: 4, nature: { burst: true }, srcs: [s(`${RM}R30-20-Classic Slow Machine Gun.wav`, 'close', 5, 1, { merge: 0.5 }), s(`${RM}R12-16-Military Machine Gun.wav`, 'close', 5, 0.8, { merge: 0.5 })] },
  mortarTube: { family: 'mortar', gain: 1, cap: 2.2, srcs: [s(`${G33}G33-01-Mortar Firing.wav`, 'close', 6, 0.4, { accept: { 4: TRUNC, 5: TRUNC } }), s(`${G33}G33-29-Mortar Gun.wav`, 'close', 6, 0.4)] },
  mortarWhistle: { family: 'mortar', gain: 0.8, cap: 2, nature: { tonal: true }, srcs: [s(`${G33}G33-08-Whistle and Small Impact.wav`, 'any', 8, 1.2, { mode: 'whistle' }), s(`${G33}G33-07-Bomb Whistle and Hit Debris.wav`, 'any', 4, 1.2, { mode: 'whistle' })] },
  expMortar: { family: 'explosions', gain: 1, cap: 3, srcs: [s(`${G33}G33-08-Whistle and Small Impact.wav`, 'close', 6, 0.3, { mode: 'odd', accept: { 1: TRUNC, 4: TRUNC } }), s(`${SX}EXPLReal_Grenade explodes_CHS_USC.wav`, 'close', 1, 0.5), s(`${SX}EXPLReal_Hand grenade; 3 explosions_CHS_USC.wav`, 'close', 3, 0.4, { accept: { 2: TRUNC } }), s(`${SX}EXPLReal_2 small muffled explosions_CS_USC.wav`, 'close', 2, 0.4), s(`${SX}EXPLReal_Land explosion_CS_USC.wav`, 'close', 2, 0.5)] },
  shellArrival: { family: 'artillery', gain: 0.9, cap: 2.2, nature: { tonal: true }, srcs: [s(`${RE}R30-12-Large Gun Shells Fly By and Explode.wav`, 'any', 4, 1, { mode: 'whistle' }), s(`${RA}R18-04-Artillery Shells Fly Overhead.wav`, 'any', 2, 1, { mode: 'whistle' }), s(`${G33}G33-11-Shell Overhead with Explosion.wav`, 'any', 4, 1, { mode: 'whistle' })] },
  cannonL: { family: 'tank-guns', gain: 1, cap: 4, srcs: [s(`${G33}G33-02_37mm Anti-Tank Gun.wav`, 'close', 4, 0.4, { accept: { 1: 'long reverberant decay reaches -24 dB at the 3.6 s cut, single onset, checked on the sheet' } })] },
  cannonM: { family: 'tank-guns', gain: 1, cap: 4.5, srcs: [s(`${RA}R12-37-75mm Gun Firing.wav`, 'close', 6, 1, { accept: { 2: 'outlier only: the clean long decay among short noisy siblings, checked on the sheet' } }), s(`${RA}R12-15-75mm Gun Sequence.wav`, 'close', 6, 1), s(`${RA}R30-03-Artillery Gun Sequence.wav`, 'close', 6, 1)] },
  atGun: { family: 'tank-guns', gain: 1, cap: 4, srcs: [s(`${RA}R12-37-75mm Gun Firing.wav`, 'close', 4, 1, { share: true, accept: { 2: 'outlier only (see cannonM), shared with cannonM' } }), s(`${G33}G33-02_37mm Anti-Tank Gun.wav`, 'close', 5, 0.4), s(`${RA}R12-28-Cannon Shot and Whistling.wav`, 'close', 2, 0.5)] },
  cannonH: { family: 'tank-guns', gain: 1, cap: 5, srcs: [s(`${G33}G33-05-Large Gun Firing.wav`, 'close', 6, 1.5), s(`${RA}R12-38-Large Artillery Gun.wav`, 'close', 3, 1.5)] },
  howReport: { family: 'artillery', gain: 1, cap: 6, srcs: [s(`${RA}R12-36-155mm Howitzer Fires.wav`, 'close', 8, 1.5), s(`${RA}R12-07-Artillery Single Shots.wav`, 'close', 6, 1), s(`${RA}R12-35-105mm Howitzer in Battle.wav`, 'close', 6, 1), s(`${RA}R12-31-Artillery Guns Firing.wav`, 'close', 8, 1), s(`${RA}R12-39-Large Gun Fires with Explosion.wav`, 'close', 4, 1)] },
  howFar: { family: 'artillery', gain: 1, cap: 7, srcs: [s(`${G33}G33-32-Distant Bomb Explosion.wav`, 'distant', 8, 2)] },
  expSmall: { family: 'explosions', gain: 0.9, cap: 3, srcs: [s(`${G33}G33-21-Medium Explosion with Debris.wav`, 'close', 8, 0.5), s(`${SX}EXPLReal_Explosion with falling debris_CS_USC.wav`, 'close', 1, 1), s(`${G33}G33-03-Grenades Exploding.wav`, 'close', 8, 0.5), s(`${SX}EXPLReal_Dull explosion_CS_USC.wav`, 'close', 1, 0.5), s(`${SX}EXPLReal_Explosion; good_CS_USC.wav`, 'close', 2, 0.5), s(`${SX}EXPLReal_Dynamite explosion_CS_USC.wav`, 'close', 2, 0.5)] },
  expMedium: { family: 'explosions', gain: 1, cap: 4.5, srcs: [s(`${RE}R09-50-Explosion with Debris.wav`, 'close', 4, 1.5), s(`${RE}R09-49-Short Explosion with Debris.wav`, 'close', 6, 1.5), s(`${G33}G33-17-Loud Burst with Echo.wav`, 'any', 6, 1.5), s(`${SX}EXPLReal_Heavy sharp explosion with reverb_CS_USC.wav`, 'close', 1, 1), s(`${RE}R30-12-Large Gun Shells Fly By and Explode.wav`, 'close', 4, 1, { mode: 'odd' }), s(`${RE}R29-59-Three Large Explosions or Shells.wav`, 'close', 3, 1), s(`${RE}R30-06-Big Crisp Explosions.wav`, 'close', 6, 1), s(`${RE}R11-53-Explosive Blast.wav`, 'close', 3, 1), s(`${SX}EXPLReal_Single explosion; medium; with reverb_CS_USC.wav`, 'close', 1, 1), s(`${SX}EXPLReal_Heavy explosion with reverberation_CS_USC.wav`, 'close', 1, 1)] },
  expHeavy: { family: 'explosions', gain: 1, cap: 8, srcs: [s(`${RE}R09-48-Huge Explosion with Wood and Sand Debris.wav`, 'close', 3, 2), s(`${RE}R09-53-Huge Explosion.wav`, 'close', 1, 2), s(`${RE}R11-55-Large Blasts.wav`, 'close', 2, 2), s(`${SX}EXPLReal_Single heavy explosions 1_CS_USC.wav`, 'close', 1, 2), s(`${SX}EXPLReal_Single heavy explosions 2_CS_USC.wav`, 'close', 1, 2), s(`${RE}R09-47-Booming Blast.wav`, 'close', 3, 2), s(`${SX}EXPLReal_Heavy explosions; 2 takes_CS_USC.wav`, 'close', 2, 2)] },
  trainWhistle: { family: 'truck-train', gain: 0.8, cap: 6, nature: { tonal: true }, srcs: [s(`${A}GOLD_TAPE_47_48_49_Trains/G48-03-Steam Train Whistle.wav`, 'close', 6, 0.8), s(`${A}GOLD_TAPE_47_48_49_Trains/G48-07-Distant Steam Train Whistle.wav`, 'distant', 3, 0.8, { merge: 1.5, ignoreSpeech: true })] },
  bridgeBlow: { family: 'destruction', gain: 1, cap: 20, nature: { burst: true, sustained: true }, srcs: [s(`${RE}R09-52-Huge Explosion with Long Decay.wav`, 'any', 1, 3), s(`${SX}EXPLReal_Large explosion with debris_CS_USC.wav`, 'any', 1, 3), s(`${SX}EXPLReal_Several large buildings exploding_CS_USC.wav`, 'any', 3, 3, { merge: 1.5 })] },
  collapse: { family: 'destruction', gain: 1, cap: 10, nature: { burst: true, sustained: true }, srcs: [s(`${SD}DESTRClpse_Wall falls down from fire damage_CS_USC.wav`, 'any', 3, 2, { merge: 1.5 }), s(`${SD}DESTRClpse_Wooden building collapses quickly_CS_USC.wav`, 'any', 1, 2, { merge: 1.5 }), s(`${SD}DESTRClpse_Mine tunnel collapsing; wooden beams_CS_USC.wav`, 'any', 3, 2, { merge: 1.5 }), s(`${A}SSE_Library_DESTRUCTION/CRASH & DEBRIS/DESTRCrsh_Crash inside building_CS_USC.wav`, 'any', 1, 1, { merge: 1.5 })] },
  buildingHit: { family: 'destruction', gain: 1, cap: 7, nature: { burst: true }, srcs: [s(`${G33}G33-16-Explosion with Metallic Debris.wav`, 'close', 2, 1), s(`${G33}G33-22-Falling Debris and Explosion.wav`, 'close', 4, 1)] },
  brewUp: { family: 'destruction', gain: 1, cap: 10, nature: { burst: true, sustained: true }, srcs: [s(`${G33}G33-16-Explosion with Metallic Debris.wav`, 'close', 3, 2, { merge: 1.5 }), s(`${RE}R29-33-Large Explosion with Metal and Glass Debris.wav`, 'close', 2, 2, { merge: 1.5 }), s(`${SX}EXPLReal_Violent explosion and debris; 2 takes_CHS_USC.wav`, 'close', 2, 2, { merge: 1.5 })] },
};

const survey = JSON.parse(readFileSync('.probe/5.1/audio/review/survey/survey.json', 'utf8')) as Record<string, { speech: [number, number][] }>;
const cacheOf = (path: string): string => `${RAW}/_cache/${createHash('sha1').update(path).digest('hex').slice(0, 16)}.wav`;
const used = new Set<string>();

function spansOf(src: Src): { start: number; end: number }[] {
  const path = `${RAW}/${src.f}`;
  const p = readWav(cacheOf(path));
  const x = cleanFilter(monoOf(p.chs), p.sr, 28, [60, 120, 180]);
  return eventSpans(x, p.sr, src.merge ?? 0.5, 30, noiseFloorDb(x, p.sr));
}

function takesOf(id: string, src: Src): unknown[] {
  const path = `${RAW}/${src.f}`;
  const speech = survey[path]?.speech ?? [];
  const sp = spansOf(src);
  const out: unknown[] = [];
  sp.forEach((e, i) => {
    const next = i + 1 < sp.length ? sp[i + 1].start : e.end + 30;
    if (src.mode === 'odd' && i % 2 === 0) return;
    if (src.mode === 'whistle' && i % 2 === 1) return;
    const clash = !src.ignoreSpeech && speech.some(([a, b]) => e.start < b + 0.3 && next > a - 0.1);
    const key = `${src.f}@${e.start.toFixed(2)}`;
    if (clash || (used.has(key) && !src.share) || out.length >= src.max) return;
    if (src.mode === 'whistle') {
      if (i + 1 >= sp.length || next - e.start < src.min) return;
      out.push({ at: +Math.max(0, e.start - 0.12).toFixed(3), end: +(next - 0.004).toFixed(3), exact: true, fadeIn: 0.12, fadeOut: 0.02, note: 'whistle cut ends at the impact onset (the burst is voiced by the explosion)' });
    } else {
      if (e.end - e.start < src.min) return;
      out.push([+e.start.toFixed(3), +(next - 0.03).toFixed(3)]);
    }
    used.add(key);
  });
  console.log(`${id.padEnd(13)} ${String(out.length).padStart(2)} of ${String(sp.length).padStart(2)} events  ${src.f.split('/').pop()}`);
  return out;
}

const prev = JSON.parse(readFileSync('assets-src/audio/takes.json', 'utf8')) as { defaults: unknown; sounds: Record<string, unknown> };
const sounds: Record<string, unknown> = {};
for (const [id, d] of Object.entries(IDS)) {
  sounds[id] = { family: d.family, gain: d.gain, cap: d.cap, ...(d.nature ? { nature: d.nature } : {}), sources: d.srcs.map((src) => ({ file: src.f, perspective: src.p, takes: takesOf(id, src), ...(src.accept ? { accept: src.accept } : {}) })) };
}
for (const [id, v] of Object.entries(prev.sounds)) if (!(id in sounds)) sounds[id] = v;
writeFileSync('assets-src/audio/takes.json', `${JSON.stringify({ ...prev, sounds }, null, 1)}\n`);
