// v4 additions to the reviewed cut list (assets-src/audio/takes.json): new sources for the thin
// families, the real winter-wind beds and the period town bed. Event times come from the reel
// survey (.probe/5.1/audio/review/survey/survey.json, strips beside it): one take per event,
// limited by the next event, speech slates excluded. Idempotent: a source already in an id's
// list is replaced, never duplicated. Run once, then build.ts only=<ids>.
//   node assets-src/audio/tools/seed-v4.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const PATH = 'assets-src/audio/takes.json';
const V = 'v4/';
const GUNS = `${V}SSE_Library_GUNS/`, CR = `${V}Red_Library_Crashes/`, RE = `${V}Red_Library_Explosions/`, G33 = `${V}GOLD_TAPE_33_Explosions_and_War/`;
const G15 = `${V}GOLD_TAPE_15_Tanks_Bulldozers/`, WIND = `${V}GOLD_TAPE_55_56_Weather-Wind/`, AMB = `${V}GOLD_TAPE_16_17_18_Ambience/`;
const one = (file, perspective, takes, extra = {}) => ({ file, perspective, takes, ...extra });
const loop = (file, l, extra = {}) => ({ file, perspective: 'close', loop: { fade: 0.5, ...l }, ...extra });
const bed = (file, l, extra = {}) => ({ file, perspective: 'any', loop: { len: 30, from: 0, to: 1e9, fade: 2, ...l }, ...extra });

/** Sources appended per id (after the existing ones, so shipped take order is kept). */
const ADD = {
  mortarTube: [
    // GUNArtl_Mortar fire (same item) was tried: every launch carries the shell's outgoing whistle (tone flag).
    one(`${GUNS}ARTILLERY/GUNArtl_Mortar Fire; long reverb_CS_USC.flac`, 'close', [[0.5, 8.05]]),
  ],
  cannonL: [
    one(`${GUNS}ARTILLERY/GUNArtl_squad firing 37mm anti tank guns_CS_USC.flac`, 'close', [[3.52, 7.78], [7.819, 13.95]]),
    one(`${GUNS}CANNON/GUNCano_Cannon shot_CS_USC.flac`, 'close', [[0, 4.8]]),
  ],
  collapse: [
    one(`${CR}R16-01-Structure Falling.flac`, 'any', [[0.3, 7.05]]),
    one(`${CR}R29-04-Crashing Collapse of Wood Building.flac`, 'any', [[0, 7.65]]),
  ],
  brewUp: [
    // G33-18 (Explosion with Debris) was tried here and for buildingHit: its hiss floor fails the SNR gate.
    // Same reel as the existing (empty) G33-16 entry; under the brew-up's 10 s cap the metal debris rain is not cut.
    one('archive.org/GOLD_TAPE_33_Explosions_and_War/G33-16-Explosion with Metallic Debris.wav', 'close', [[3.081, 12.757]]),
  ],
  bridgeBlow: [
    one(`${RE}R30-07-Big Explosions Some Debris.flac`, 'any', [[4.228, 12.55], [19.994, 29.15], [40.134, 48.1]]),
    one(`${RE}R28-38-Eleven Large Explosions.flac`, 'any', [[62.928, 75.58]]),
  ],
  engTruck: [
    loop('archive.org/GOLD_TAPE_15_Tanks_Bulldozers/G15-03-Army Truck on Rough Road.wav', { len: 6, from: 0, to: 37.5 }),
  ],
  trainChuff: [
    loop('archive.org/GOLD_TAPE_47_48_49_Trains/G47-08-Steam Train Gets Up To Speed.wav', { len: 6, from: 0, to: 12 }),
    loop('bigsoundbank/3016-steam-locomotive-1.flac', { len: 6, from: 0, to: 25 }, { noHum: true }),
  ],
  trainWheels: [
    loop('archive.org/GOLD_TAPE_47_48_49_Trains/G47-02-Train Wheels Click.wav', { len: 8, from: 75, to: 130 }),
  ],
};

/** Ids whose source list is replaced (take order = vehicle class or bed variety). */
const SET = {
  // Rebuilt list: the short G33-22 pieces (v3: chopped) stay out; they stop while still loud.
  buildingHit: [
    one('archive.org/GOLD_TAPE_33_Explosions_and_War/G33-16-Explosion with Metallic Debris.wav', 'close', [[3.081, 12.757], [12.787, 15.118]]),
    one(`${RE}R30-01-Large Explosions with Debris.flac`, 'close', [[7.7, 14.24]]),
    // Limits run to the next loud event (the small pieces between are this blast's own debris).
    one(`${G33}G33-23-Explosion with Sharp Wood Crack.flac`, 'close', [[13.368, 19.37], [34.669, 45.9]]),
  ],
  engTankIdle: [
    loop('archive.org/GOLD_TAPE_15_Tanks_Bulldozers/G15-21-Light Tank.wav', { len: 4, from: 0, to: 50 }),
    loop('archive.org/GOLD_TAPE_15_Tanks_Bulldozers/G15-22-M-4 Tank.wav', { len: 4, from: 28, to: 56 }),
    // The quiet stretch at 51-62 s drifts in level and colour (unsteady): a steady run of the same engine stands in.
    loop(`${G15}G15-26-Tanks Close Up.flac`, { len: 4, from: 64, to: 210 }),
  ],
  engTankDrive: [
    loop('archive.org/GOLD_TAPE_15_Tanks_Bulldozers/G15-21-Light Tank.wav', { len: 6, from: 15, to: 50 }),
    loop(`${G15}G15-23-M-4 Tank Pass By.flac`, { len: 6, from: 13, to: 30 }),
    loop(`${G15}G15-26-Tanks Close Up.flac`, { len: 6, from: 175, to: 212 }),
  ],
  ambWindWinter: [
    bed(`${V}Red_Library_Nature_Wind/R27-28-Big Cold Winter Wind.flac`, { widen: 0.5 }),
    bed(`${WIND}G56-21-Winter Wind.flac`, { widen: 0.5 }),
    bed(`${WIND}G56-24-Winter Wind 2.flac`, { widen: 0.5 }),
    bed(`${WIND}G56-15-Cold Wind.flac`, { widen: 0.5 }),
  ],
  ambTown: [
    // 150-225 s of this reel carry a steady 940 Hz machine whine (measured): the bed stays before it.
    bed('bigsoundbank-amb/2968-outside-talks-1.flac', { to: 140, babble: [7.3, 15.1], lowpass: 4000 }, { noHum: true }),
    bed(`${AMB}G18-08-Street Noise 1920s-1940s.flac`, { len: 16, from: 30, to: 72, widen: 0.5 }),
    bed(`${AMB}G18-13-Bells and Horses.flac`, { len: 24, to: 63, widen: 0.5 }),
  ],
};

const spec = JSON.parse(readFileSync(PATH, 'utf8'));
for (const [id, srcs] of Object.entries(ADD)) {
  const s = spec.sounds[id];
  if (!s) throw new Error(`no id ${id}`);
  const added = new Set(srcs.map((x) => JSON.stringify(x)));
  s.sources = [...s.sources.filter((x) => !added.has(JSON.stringify(x))), ...srcs];
}
for (const [id, srcs] of Object.entries(SET)) spec.sounds[id].sources = srcs;
// Rubble keeps falling after a wall is hit: like collapse / brew-up, a take that has not decayed by
// the cap fades out slowly instead of stopping.
spec.sounds.buildingHit.nature = { ...spec.sounds.buildingHit.nature, sustained: true };
writeFileSync(PATH, `${JSON.stringify(spec, null, 1)}\n`);
console.log(`updated ${Object.keys(ADD).length + Object.keys(SET).length} ids`);
