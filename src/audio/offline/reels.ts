/**
 * Sound-family reels for the owner's listening pass: every variation of a family with ~1 s
 * gaps (one-shots), or a scripted speed run for the movement loops (idle → move → halt).
 */
import type { LoopBus } from '../mixer';
import { RECIPES, type SoundId } from '../recipes';

/** One-shot at `at` seconds. */
export interface ShotCue {
  readonly kind: 'shot';
  readonly at: number;
  readonly id: SoundId;
  readonly variant: number;
  readonly gain: number;
  readonly pan: number;
}

/** A loop with a level / rate envelope: [time, gain, rate] breakpoints (linear between). */
export interface LoopCue {
  readonly kind: 'loop';
  readonly id: SoundId;
  readonly variant: number;
  readonly bus: LoopBus;
  readonly env: readonly (readonly [number, number, number])[];
}

export type Cue = ShotCue | LoopCue;

export interface Reel {
  readonly file: string;
  readonly seconds: number;
  readonly cues: readonly Cue[];
}

const GAP = 1;
/** Bank sound lengths (s) per id/variant, filled by the harness before reels are built. */
export type Lengths = (id: SoundId, v: number) => number;
/** Variations of a sound (recorded takes when present, else synth variants). */
export type Counts = (id: SoundId) => number;
let count: Counts = (id) => RECIPES[id].variants;
let recordedTracks = false;

/** All variants of the given ids back to back with GAP seconds between. */
function oneShots(file: string, ids: readonly (readonly [SoundId, number])[], len: Lengths): Reel {
  const cues: Cue[] = [];
  let t = 0.3;
  for (const [id, gain] of ids) {
    for (let v = 0; v < count(id); v++) {
      cues.push({ kind: 'shot', at: t, id, variant: v, gain, pan: 0 });
      t += Math.min(len(id, v), 3.2) + GAP;
    }
    t += 0.5;
  }
  return { file, seconds: t + 1, cues };
}

/** Real-sequence chains (launch → flight → impact), each `variants` times. */
function chains(chain: readonly (readonly [SoundId, number, number])[], reps: number, len: Lengths): Cue[] {
  const cues: Cue[] = [];
  let t = 0.3;
  for (let k = 0; k < reps; k++) {
    for (const [id, offset, gain] of chain) cues.push({ kind: 'shot', at: t + offset, id, variant: k % count(id), gain, pan: 0 });
    const last = chain[chain.length - 1];
    t += last[1] + Math.min(3, len(last[0], k)) + GAP;
  }
  return cues;
}

/** idle 3 s → accelerate 4 s → drive 3 s → slow 2 s → idle 2 s. */
const SPEED_RUN: readonly (readonly [number, number])[] = [[0, 0], [3, 0], [7, 1], [10, 1], [12, 0], [14, 0]];

/** Engine (idle + load) and tracks for one tank class over the speed run, starting at t0. */
function tankRun(t0: number, cls: number): LoopCue[] {
  const env = (f: (sp: number) => readonly [number, number]): (readonly [number, number, number])[] => [
    [t0 - 0.01, 0, 1], ...SPEED_RUN.map(([t, sp]) => [t0 + t, ...f(sp)] as const), [t0 + 14.6, 0, 1],
  ];
  return [
    { kind: 'loop', id: 'engTankIdle', variant: cls, bus: 'near', env: env((sp) => [0.5 * (1 - 0.7 * sp), 1 + 0.25 * sp]) },
    { kind: 'loop', id: 'engTankDrive', variant: cls, bus: 'near', env: env((sp) => [0.6 * Math.min(1, sp * 1.6), 0.8 + 0.45 * sp]) },
    ...(recordedTracks ? [] : [{ kind: 'loop', id: 'tracks', variant: cls >= 2 ? 1 : 0, bus: 'near', env: env((sp) => [0.5 * Math.min(1, sp * 1.3), 0.45 + 0.85 * sp]) } as LoopCue]),
  ];
}

const hold = (id: SoundId, variant: number, t0: number, dur: number, gain: number, bus: LoopBus = 'near', rate = 1): LoopCue => ({
  kind: 'loop', id, variant, bus, env: [[t0, 0, rate], [t0 + 0.6, gain, rate], [t0 + dur - 0.6, gain, rate], [t0 + dur, 0, rate]],
});

export function reels(len: Lengths, counts?: Counts, recordedDrive = false): Reel[] {
  count = counts ?? ((id) => RECIPES[id].variants);
  recordedTracks = recordedDrive;
  const mortar = chains([['mortarTube', 0, 0.8], ['mortarWhistle', 1.2, 0.55], ['expMortar', 2.8, 0.9]], 3, len);
  const how = chains([['howReport', 0, 0.9], ['shellArrival', 2.2, 0.7], ['expHeavy', 3.7 + 0.15, 1]], 3, len);
  const mortarEnd = (mortar[mortar.length - 1] as ShotCue).at + 3.5;
  const howEnd = (how[how.length - 1] as ShotCue).at + 4.5;
  return [
    oneShots('01-rifles', [['rifleCrack', 0.9], ['rifleVolley', 0.9]], len),
    oneShots('02-machine-guns', [['mgFast', 0.9], ['mgSlow', 0.9]], len),
    { file: '03-mortar', seconds: mortarEnd, cues: mortar },
    oneShots('04-tank-and-at-guns', [['cannonL', 0.9], ['cannonM', 0.9], ['cannonH', 0.95], ['atGun', 0.9]], len),
    { file: '05-howitzer', seconds: howEnd + 9, cues: [...how, { kind: 'shot', at: howEnd, id: 'howFar', variant: 0, gain: 0.9, pan: -0.3 }, { kind: 'shot', at: howEnd + 4.5, id: 'howFar', variant: 1, gain: 0.9, pan: 0.3 }] },
    oneShots('06-explosions', [['expSmall', 0.9], ['expMedium', 0.95], ['expHeavy', 1], ['armourHit', 0.8], ['ricochet', 0.6]], len),
    oneShots('07-destruction', [['buildingHit', 0.9], ['collapse', 0.95], ['bridgeBlow', 1], ['brewUp', 0.95], ['unitLost', 0.6]], len),
    { file: '08-tank-movement', seconds: 46, cues: [...tankRun(0.5, 0), ...tankRun(16, 1), ...tankRun(31.5, 2)] },
    {
      file: '09-truck-and-train', seconds: 30, cues: [
        { kind: 'loop', id: 'engTruck', variant: 0, bus: 'near', env: [[0.3, 0, 1], [0.8, 0.5, 1], [3, 0.5, 1], [6, 0, 1.2], [9, 0, 1.2], [11, 0.5, 1], [12, 0, 1]] },
        { kind: 'loop', id: 'engTruck', variant: 1, bus: 'near', env: [[3, 0, 0.85], [6, 0.55, 1.25], [9, 0.55, 1.25], [11, 0, 0.85]] },
        { kind: 'loop', id: 'trainChuff', variant: 0, bus: 'near', env: [[13, 0, 0.4], [14, 0.55, 0.45], [20, 0.55, 1.2], [26, 0.55, 1.2], [28, 0, 1.2]] },
        { kind: 'loop', id: 'trainWheels', variant: 0, bus: 'near', env: [[13, 0, 0.4], [15, 0.2, 0.45], [20, 0.5, 1.2], [26, 0.5, 1.2], [28, 0, 1.2]] },
        { kind: 'shot', at: 16, id: 'trainWhistle', variant: 0, gain: 0.7, pan: 0 },
        { kind: 'shot', at: 23, id: 'trainWhistle', variant: 1, gain: 0.7, pan: 0 },
      ],
    },
    { file: '10-march-and-dig', seconds: 22, cues: [hold('march', 0, 0.3, 6.5, 0.7), hold('march', 1, 7.3, 6.5, 0.7), hold('dig', 0, 14.3, 7.5, 0.7)] },
    {
      // Summer meadow (wind A + birds A), woodland (forest + wind B), river, town, winter wind A
      // (+ snow hush), winter wind B, then the two distant battle beds (composed from the cleaned takes).
      file: '11-ambience', seconds: 57, cues: [
        hold('ambWind', 0, 0.2, 6, 0.6, 'amb'), hold('ambBirds', 0, 0.2, 6, 0.7, 'amb'),
        hold('ambForest', 0, 6.2, 6, 0.8, 'amb'), hold('ambWind', 1, 6.2, 6, 0.35, 'amb'), hold('ambBirds', 1, 6.2, 6, 0.3, 'amb'),
        hold('ambRiver', 0, 12.2, 6, 0.8, 'amb'), hold('ambTown', 0, 18.2, 6, 0.8, 'amb'),
        hold('ambWindWinter', 0, 24.2, 6, 0.7, 'amb'), hold('ambSnow', 0, 24.2, 6, 0.5, 'amb'),
        hold('ambWindWinter', 1, 30.2, 6, 0.7, 'amb'),
        hold('bedSmallArms', 1, 36.2, 9, 0.9, 'amb'), hold('bedArty', 0, 45.2, 9, 0.9, 'amb'),
      ],
    },
  ];
}
