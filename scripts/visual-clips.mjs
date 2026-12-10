// 5.0 Phase 1 clips: short animations of units at close zoom with the new look, for judging the
// light and post chain in motion (the golden shots are stills).
// Usage (static build served as for visual-baseline.mjs; ffmpeg on PATH):
//   node scripts/visual-clips.mjs [outDir=docs/media/visual-baseline/phase1/clips] [baseUrl=http://localhost:4174] [seed=7] [ffSeconds=900]
// What it does, per browser session: fast-forwards to ffSeconds (deterministic), then 30 s more
// in 0.5 s fast-forward chunks while recording where shells land (deterministic, no real-time
// play), so every session reaches the same tick with the same targets. The page's clock and
// requestAnimationFrame are then driven by the script: each frame advances exactly 1/30 s of
// real (and, at 1x, game) time and waits for the simulation worker, so frames are evenly spaced
// and identical between sessions apart from effect randomness. HUD hidden as in the golden shots
// (plus the hint and status badges). Clips: 1 infantry, 2 tanks, 3 barrage (Phase 1 on, one
// session, back to back from the same tick), then clip 1 again with `?post=off` in a second
// session and a side-by-side of the two. Each clip: MP4 (H.264, yuv420p, 30 fps) + GIF.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [, , outDir = 'docs/media/visual-baseline/phase1/clips', base = 'http://localhost:4174', seedArg = '7', ffArg = '900'] = process.argv;
const FPS = 30;
const CLIP_SECONDS = Number(process.env.CLIP_SECONDS ?? 10);
const TRACK_SECONDS = 30;
const TRACK_CHUNK = 0.5;
/** GIF: first `seconds` at `fps`, the widest of `widths` that stays under `maxMB`. */
const GIF = { fps: 15, widths: [960, 800, 640], seconds: 8, maxMB: 15 };
const VIEW = { width: 1600, height: 900 };
const ff = Number(ffArg);
mkdirSync(outDir, { recursive: true });
const framesRoot = `${outDir}/_frames`;

/**
 * Page clock under script control: in manual mode performance.now() only moves when the script
 * steps a frame, and requestAnimationFrame callbacks run only then.
 */
const CLOCK = () => {
  const realNow = performance.now.bind(performance);
  const realRaf = window.requestAnimationFrame.bind(window);
  let manual = false;
  let virtual = 0;
  let queue = [];
  performance.now = () => (manual ? virtual : realNow());
  window.requestAnimationFrame = (cb) => {
    if (!manual) return realRaf(cb);
    queue.push(cb);
    return queue.length;
  };
  window.__clock = {
    manual(on) {
      if (on && !manual) { virtual = realNow(); manual = true; }
      else if (!on && manual) {
        manual = false;
        const q = queue; queue = [];
        for (const cb of q) realRaf(cb);
      }
    },
    /** Advance one frame of `ms` and run the queued callbacks. */
    step(ms) {
      virtual += ms;
      const q = queue; queue = [];
      for (const cb of q) cb(virtual);
    },
  };
};

// 5.0 effects rewrite: `FX_LAB=1` records the effects-lab clips (`?lab=fx`, render/fx/fxLab.ts)
// and the artillery contact sheet instead of the battle clips: MP4 only, 1600x900, 30 fps.
// `FX_GAME=1` records the battle clips for the effects review (MP4 only, plus a mid-zoom and an
// overview shot of the busiest front). Both write into outDir (docs/media/visual-baseline/fx/...).
const FX_LAB = process.env.FX_LAB === '1';
const FX_GAME = process.env.FX_GAME === '1';
// GROUND_CLIPS=1: 5.0 ground review, MP4 only: a barrage leaving craters and tanks leaving ruts.
const GROUND_CLIPS = process.env.GROUND_CLIPS === '1';
// UNITS_LAB=1: 5.0 Phase 4 units review, MP4 only: the units lab (`?lab=units`, render/units/unitLab.ts)
// at close, mid and overview zoom, a slow-motion casualty clip and a contact sheet of the squad's clips.
const UNITS_LAB = process.env.UNITS_LAB === '1';
// UNITS_CLIPS=stage4 (with UNITS_LAB=1): the stage-4 roster clips instead (render/units/labScenes.ts).
const STAGE4 = process.env.UNITS_CLIPS === 'stage4';
const STAGE4_CLIPS = [
  ['units4-01-tank-platoon', 'platoon', 'close', 0, 30, 1, 200, 30],
  ['units4-02-gun-line-into-action', 'gunline', 'close', 0, 26, 1, 230, 30],
  ['units4-03-motorised-column', 'convoy', 'close', 0, 20, 1, 160, 34],
];

const browser = await chromium.launch({
  // BROWSER_EXE overrides the browser (Playwright's Chromium on the reference machine).
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});

/** Units-lab clips: each restarted (or seeked) on the stepped clock; returns the clips and sheet frames. */
async function unitLabClips() {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.addInitScript(CLOCK);
  await page.goto(`${base}/?lab=units&map=gen&seed=${seedArg}&spectate`);
  await page.waitForFunction(() => window.__unitLab && window.__game && window.__game.renderer.units.art.loaded, null, { timeout: 120000 });
  await page.evaluate(() => {
    const g = window.__game; g.renderer.setQualityMode('high');
    Object.defineProperty(g.renderer.effects, 'shake', { get: () => 0, set: () => undefined });
    for (const el of document.body.querySelectorAll('*')) { if (el.tagName === 'CANVAS' || el.querySelector('canvas')) continue; el.style.visibility = 'hidden'; }
  });
  await page.waitForTimeout(4000);
  await page.evaluate(() => window.__clock.manual(true));
  // [name, focus, view, from (lab s), seconds, speed, heading, elevation]
  const clips = STAGE4 ? STAGE4_CLIPS : [
    ['units-01-tank-hero', 'tank', 'hero', 0, 20, 1, 30, 36],
    ['units-02-squad-hero', 'squad', 'hero', 0, 33, 1, 20, 36],
    ['units-03-casualties-half-speed', 'squad', 'hero', 28.5, 6, 0.5, 20, 36],
    ['units-04-all-mid', 'all', 'mid', 0, 20, 1, 30, 45],
    ['units-05-all-overview', 'all', 'overview', 0, 10, 1, 30, 50],
  ];
  // Squad states: idle, walk, run, stop, kneel fire, prone fire, stand fire, falls.
  const sheetAt = [2, 6.5, 11, 13.6, 17.5, 22.5, 27, 32];
  // Hero stills: [name, focus, lab time, heading, elevation].
  const stills = STAGE4 ? [] : [
    ['units-hero-tank', 'tank', 7, 210, 30], ['units-hero-tank-front', 'tank', 1.5, 20, 32],
    ['units-hero-wreck', 'wreck', 24, 150, 34], ['units-hero-squad-kits', 'squad', 2.5, 200, 30],
    ['units-hero-squad-prone', 'squad', 22.5, 160, 34], ['units-hero-casualties', 'squad', 33, 160, 36],
  ];
  const out = [];
  const sheet = [];
  for (const [name, focus, view, from, seconds, speed, heading, elev] of clips) {
    const dir = `${framesRoot}/${name}`;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await page.evaluate(([f, v, h, e]) => { const lab = window.__unitLab; lab.speed = 0; lab.focus(f); lab.view(v, h, e); }, [focus, view, heading, elev]);
    await page.evaluate(() => { for (let i = 0; i < 90; i++) window.__clock.step(1000 / 30); });
    await page.evaluate(([t, sp]) => { const lab = window.__unitLab; lab.seek(t); lab.speed = sp; }, [from, speed]);
    const n = Math.round(seconds * FPS);
    for (let i = 0; i < n; i++) {
      await page.evaluate((ms) => { window.__unitLab.follow(); window.__clock.step(ms); }, 1000 / FPS);
      const path = `${dir}/${String(i).padStart(4, '0')}.jpg`;
      await page.screenshot({ path, type: 'jpeg', quality: 93 });
      if (name === 'units-02-squad-hero') sheet.push({ t: await page.evaluate(() => window.__unitLab.time), path });
    }
    out.push({ name, focus, view, from, seconds, speed, stats: await page.evaluate(() => window.__unitLab.stats()) });
    console.log(`recorded ${name}`);
  }
  for (const [name, focus, t, heading, elev] of stills) {
    // Play the last 3 s up to the moment (so falls and fires have happened), then hold it and let
    // the camera settle.
    await page.evaluate(([f, h, e, tt]) => { const lab = window.__unitLab; lab.seek(Math.max(0, tt - 3)); lab.speed = 1; lab.focus(f); lab.view('hero', h, e); }, [focus, heading, elev, t]);
    for (let i = 0; i < 90; i++) await page.evaluate((ms) => { window.__unitLab.follow(); window.__clock.step(ms); }, 1000 / FPS);
    await page.evaluate(() => { window.__unitLab.speed = 0; });
    for (let i = 0; i < 30; i++) await page.evaluate((ms) => { window.__unitLab.follow(); window.__clock.step(ms); }, 1000 / FPS);
    await page.screenshot({ path: `${outDir}/${name}.jpg`, type: 'jpeg', quality: 92 });
    console.log(`still ${name}`);
  }
  await page.close();
  const picks = sheet.length ? sheetAt.map((want) => sheet.reduce((a, b) => (Math.abs(b.t - want) < Math.abs(a.t - want) ? b : a))) : [];
  return { clips: out, errors, picks };
}

/** Effects-lab clips: each shot restarted from lab time 0 and recorded on the stepped clock. */
async function labClips() {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(CLOCK);
  await page.goto(`${base}/?lab=fx&map=gen&seed=${seedArg}&spectate`);
  await page.waitForFunction(() => window.__fxLab && window.__game, null, { timeout: 120000 });
  await page.evaluate(() => {
    const g = window.__game; g.renderer.setQualityMode('high');
    Object.defineProperty(g.renderer.effects, 'shake', { get: () => 0, set: () => undefined });
    for (const el of document.body.querySelectorAll('*')) { if (el.tagName === 'CANVAS' || el.querySelector('canvas')) continue; el.style.visibility = 'hidden'; }
  });
  // Atlases and shaders load in real time before the clock is taken over.
  await page.waitForTimeout(4000);
  await page.evaluate(() => window.__clock.manual(true));
  // [name, shot, speed, seconds, zoom, elevation, heading]
  const clips = [
    ['fx-01-artillery', 'artillery', 1, 14, 5, 40, 30],
    ['fx-02-artillery-quarter', 'artillery', 0.25, 10, 5, 40, 30],
    ['fx-03-tank-fire', 'tank', 1, 6, 4.2, 40, 30],
    ['fx-04-vehicle-kill', 'kill', 1, 15, 4.5, 40, 30],
    ['fx-05-building-hit', 'building', 1, 7, 5, 40, 30],
    ['fx-06-mortar-salvo', 'salvo', 1, 10, 3.6, 42, 30],
    ['fx-07-small-arms', 'smallarms', 1, 5, 6, 40, 30],
    ['fx-08-collapse', 'collapse', 1, 14, 4, 42, 30],
    ['fx-09-water', 'water', 1, 6, 5, 40, 30],
    ['fx-10-town-fires', 'town', 1, 20, 4, 42, 30],
    ['fx-11-barrage-haze', 'barrage', 1, 40, 2.2, 45, 30],
  ];
  const out = [];
  for (const [name, shot, speed, seconds, zoom, elev, heading] of clips) {
    const dir = `${framesRoot}/${name}`;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await page.evaluate(([s, sp, z, e, h]) => {
      const lab = window.__fxLab; lab.loop = false; lab.play(s); lab.speed = sp; lab.camera(z, e, h);
    }, [shot, speed, zoom, elev, heading]);
    // Let the camera ease in on the stepped clock (lab paused at time 0 meanwhile).
    await page.evaluate(() => { window.__fxLab.speed = 0; for (let i = 0; i < 90; i++) window.__clock.step(1000 / 30); });
    await page.evaluate(([sp]) => { window.__fxLab.restart(); window.__fxLab.speed = sp; }, [speed]);
    const n = Math.round(seconds * FPS);
    const sheet = [];
    for (let i = 0; i < n; i++) {
      await page.evaluate((ms) => window.__clock.step(ms), 1000 / FPS);
      const path = `${dir}/${String(i).padStart(4, '0')}.jpg`;
      await page.screenshot({ path, type: 'jpeg', quality: 93 });
      if (name === 'fx-02-artillery-quarter') sheet.push({ t: await page.evaluate(() => window.__fxLab.time), path });
    }
    out.push({ name, shot, speed, seconds, zoom, elev, heading, stats: await page.evaluate(() => window.__fxLab.stats()) });
    console.log(`recorded ${name}`);
    if (sheet.length) out[out.length - 1].sheet = sheet;
  }
  await page.close();
  return { clips: out, errors };
}

async function session(query) {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(CLOCK);
  await page.goto(`${base}/?quick&map=gen&seed=${seedArg}&spectate${query}`);
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 120000 });
  await page.evaluate(() => {
    const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.hudHidden = true; g.ctx.paused = true;
    // Camera shake off (as with the "screen shake" setting off): a shaking camera moves every
    // pixel every frame, which hides the lighting and bloats the GIFs.
    Object.defineProperty(g.renderer.effects, 'shake', { get: () => 0, set: () => undefined });
  });
  await page.evaluate((s) => window.__game.fastForward(s, 900000), ff);
  // 30 s more in small deterministic chunks, recording predicted shell landing points.
  await page.evaluate(async ([total, chunk]) => {
    const g = window.__game;
    const seen = new Set();
    window.__landings = [];
    for (let t = 0; t < total - 1e-6; t += chunk) {
      await g.fastForward(chunk, 900000);
      const w = g.match.world;
      for (const p of w.projectiles) {
        if (p.kind !== 'shell' || seen.has(p.id)) continue;
        seen.add(p.id);
        const gy = w.terrain.heightAt(p.pos.x, p.pos.z);
        const tt = (p.vel.y + Math.sqrt(Math.max(0, p.vel.y * p.vel.y + 2 * 9.81 * (p.pos.y - gy)))) / 9.81;
        window.__landings.push({ x: p.pos.x + p.vel.x * tt, z: p.pos.z + p.vel.z * tt });
      }
    }
  }, [TRACK_SECONDS, TRACK_CHUNK]);
  // Hide everything that is not the game view (HUD is already hidden; the hint and badges too).
  await page.evaluate(() => {
    for (const el of document.body.querySelectorAll('*')) {
      if (el.tagName === 'CANVAS' || el.querySelector('canvas')) continue;
      el.style.visibility = 'hidden';
    }
  });
  return { page, errors };
}

/** Targets from the frozen state: densest infantry contact, tanks in contact, densest barrage cell. */
async function targets(page) {
  return page.evaluate(() => {
    const g = window.__game; const w = g.match.world;
    const densest = (filter, radius, count) => {
      let best = null; let bn = -1;
      for (const u of w.units.values()) {
        if (!filter(u)) continue;
        let n = 0;
        for (const o of w.spatial.query(u.pos.x, u.pos.z, radius)) if (count(u, o)) n++;
        if (n > bn) { bn = n; best = u; }
      }
      return best ? { x: best.pos.x, z: best.pos.z, n: bn, heading: best.heading ?? 0 } : null;
    };
    const isTank = (u) => u.def.kind === 'vehicle' && /tank|panzer|assault|td|armou?r/i.test(u.def.id);
    // Open ground: tall town blocks in front of the soldiers hide them and fill the frame with
    // out-of-focus walls at this zoom.
    const towns = w.objectives.filter((o) => o.kind !== 'point');
    const inTown = (u) => towns.some((o) => Math.hypot(o.pos.x - u.pos.x, o.pos.z - u.pos.z) < Math.max(60, o.radius) + 40);
    const near = (u, r, f) => { for (const o of w.spatial.query(u.pos.x, u.pos.z, r)) if (f(o)) return true; return false; };
    const infantry = densest((u) => u.def.kind === 'infantry' && !inTown(u), 60, (u, o) => o.def.kind === 'infantry' && o.owner !== u.owner);
    // Tanks in a group (golden shot 04's rule) that have an enemy within gun range, so they fire.
    const tanks = densest((u) => isTank(u) && near(u, 250, (o) => o.owner !== u.owner), 60, (u, o) => o.owner === u.owner && isTank(o))
      ?? densest(isTank, 60, (u, o) => o.owner === u.owner && isTank(o));
    const cells = new Map();
    for (const p of window.__landings) {
      const k = `${Math.floor(p.x / 120)},${Math.floor(p.z / 120)}`;
      const c = cells.get(k) ?? { n: 0, x: 0, z: 0 };
      c.n++; c.x += p.x; c.z += p.z; cells.set(k, c);
    }
    let barrage = null;
    for (const c of cells.values()) if (!barrage || c.n > barrage.n) barrage = { x: c.x / c.n, z: c.z / c.n, n: c.n };
    // The settlement with the most shell landings in or near it (a town under fire).
    let town = null;
    for (const o of towns) {
      const r = Math.max(60, o.radius) + 40;
      const n = window.__landings.filter((p) => Math.hypot(p.x - o.pos.x, p.z - o.pos.z) < r).length;
      if (!town || n > town.n) town = { x: o.pos.x, z: o.pos.z, n };
    }
    return { time: w.time, tick: w.tick, infantry, tanks, barrage, town, landings: window.__landings.length };
  });
}

/** Record `seconds` at 1x from the current tick with the camera fixed on `spot`. */
async function record(page, name, spot, zoom, elev) {
  const dir = `${framesRoot}/${name}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await page.evaluate(([s, z, e]) => {
    const rig = window.__game.renderer.rig;
    rig.lookAt(s.x, s.z); rig.setZoom(z); rig.setElevation(e);
  }, [spot, zoom, elev]);
  await page.waitForFunction(() => {
    const rig = window.__game.renderer.rig;
    return Math.abs(rig.zoom / rig.zoomTarget - 1) < 0.001 && Math.abs(rig.elevationDeg - rig.elevationGoal) < 0.05;
  }, null, { timeout: 15000, polling: 'raf' });
  await page.waitForTimeout(500);
  const t0 = await page.evaluate(() => {
    const g = window.__game;
    // Drop time owed from the fast-forward chunks so every clip starts on its tick.
    g.host.unranTicks = 0;
    g.acc = 0;
    window.__clock.manual(true); g.ctx.speed = 1; g.ctx.paused = false;
    return g.match.world.time;
  });
  const n = Math.round(CLIP_SECONDS * FPS);
  for (let i = 0; i < n; i++) {
    // Wait for the worker so the simulation keeps pace with the 30 fps clock (no dropped ticks).
    await page.waitForFunction(() => !window.__game.host.busy, null, { timeout: 10000, polling: 5 });
    await page.evaluate((ms) => window.__clock.step(ms), 1000 / FPS);
    await page.waitForFunction(() => !window.__game.host.busy, null, { timeout: 10000, polling: 5 });
    await page.screenshot({ path: `${dir}/${String(i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 93 });
  }
  const t1 = await page.evaluate(() => { const g = window.__game; g.ctx.paused = true; window.__clock.manual(false); return g.match.world.time; });
  console.log(`recorded ${name}: ${n} frames, game time ${t0.toFixed(2)} → ${t1.toFixed(2)}`);
  return { name, spot, zoom, elev, frames: n, t0, t1 };
}

/** JPEG frames decode as full-range yuvj420p: convert to limited-range yuv420p for players. */
const TO_YUV420P = 'scale=in_range=full:out_range=tv,format=yuv420p';

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });
}

function makeGif(mp4, gif, widths = GIF.widths) {
  for (const w of widths) {
    ffmpeg(['-t', String(GIF.seconds), '-i', mp4, '-vf', `fps=${GIF.fps},scale=${w}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`, gif]);
    if (statSync(gif).size / 1048576 <= GIF.maxMB) return w;
  }
  return widths[widths.length - 1];
}

function encode(name, input = `${framesRoot}/${name}/%04d.jpg`) {
  const mp4 = `${outDir}/${name}.mp4`;
  const gif = `${outDir}/${name}.gif`;
  ffmpeg(['-framerate', String(FPS), '-i', input, '-vf', TO_YUV420P, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'slow', '-movflags', '+faststart', mp4]);
  makeGif(mp4, gif);
  const mb = (p) => (statSync(p).size / 1048576).toFixed(1);
  console.log(`${mp4} ${mb(mp4)} MB, ${gif} ${mb(gif)} MB`);
  return { mp4, gif, mp4MB: Number(mb(mp4)), gifMB: Number(mb(gif)) };
}

const manifest = { seed: Number(seedArg), ffSeconds: ff, trackSeconds: TRACK_SECONDS, fps: FPS, clipSeconds: CLIP_SECONDS, viewport: `${VIEW.width}x${VIEW.height}`, clips: [] };

/** MP4 only (the effects review wants no GIFs). */
function encodeMp4(name, input = `${framesRoot}/${name}/%04d.jpg`) {
  const mp4 = `${outDir}/${name}.mp4`;
  ffmpeg(['-framerate', String(FPS), '-i', input, '-vf', TO_YUV420P, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'slow', '-movflags', '+faststart', mp4]);
  console.log(`${mp4} ${(statSync(mp4).size / 1048576).toFixed(1)} MB`);
  return { mp4, mp4MB: Number((statSync(mp4).size / 1048576).toFixed(1)) };
}

/** Impact lands at this lab time in the artillery shot (fxLab.ts: fired at 0.3 s, 1.4 s flight). */
const ARTY_LAND = 1.7;
/** Contact sheet like the reference burst: 6 frames 0.1 s apart from the impact, 2 columns x 3 rows. */
const SHEET = { first: ARTY_LAND + 0.02, step: 0.1, frames: 6, crop: 'crop=900:620:350:90', cols: 2 };

if (UNITS_LAB) {
  const lab = await unitLabClips();
  manifest.lab = lab.clips;
  manifest.errors = lab.errors.slice(0, 10);
  await browser.close();
  for (const c of lab.clips) manifest.clips.push({ ...c, ...encodeMp4(c.name) });
  if (!lab.picks.length) {
    writeFileSync(`${outDir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}
`);
    if (!process.env.KEEP_FRAMES) rmSync(framesRoot, { recursive: true, force: true });
    process.exit(0);
  }
  // Contact sheet: the squad clip's states (idle, walk, run, kneel fire, prone fire, stand fire, falls, lying), 4 x 2, cropped to the squad.
  const inputs = lab.picks.flatMap((p) => ['-i', p.path]);
  const crop = 'crop=960:540:320:180';
  const filter = lab.picks.map((_, i) => `[${i}:v]${crop}[c${i}]`).join(';') + `;${lab.picks.map((_, i) => `[c${i}]`).join('')}xstack=inputs=${lab.picks.length}:layout=0_0|w0_0|w0+w1_0|w0+w1+w2_0|0_h0|w0_h0|w0+w1_h0|w0+w1+w2_h0[out]`;
  const sheetPath = `${outDir}/units-squad-contact-sheet.jpg`;
  ffmpeg([...inputs, '-filter_complex', filter, '-map', '[out]', '-frames:v', '1', '-q:v', '2', sheetPath]);
  manifest.contactSheet = { path: sheetPath, times: lab.picks.map((p) => Number(p.t.toFixed(2))) };
  console.log(sheetPath);
  writeFileSync(`${outDir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
  if (!process.env.KEEP_FRAMES) rmSync(framesRoot, { recursive: true, force: true });
  process.exit(0);
}

if (FX_LAB) {
  const lab = await labClips();
  manifest.lab = lab.clips.map(({ sheet, ...c }) => c);
  manifest.errors = lab.errors.slice(0, 10);
  await browser.close();
  for (const c of lab.clips) manifest.clips.push({ ...c, sheet: undefined, ...encodeMp4(c.name) });
  const quarter = lab.clips.find((c) => c.sheet);
  if (quarter) {
    const picks = [];
    for (let k = 0; k < SHEET.frames; k++) {
      const want = SHEET.first + k * SHEET.step;
      picks.push(quarter.sheet.reduce((a, b) => (Math.abs(b.t - want) < Math.abs(a.t - want) ? b : a)));
    }
    const inputs = picks.flatMap((p) => ['-i', p.path]);
    const filter = picks.map((_, i) => `[${i}:v]${SHEET.crop}[c${i}]`).join(';') + `;${picks.map((_, i) => `[c${i}]`).join('')}xstack=inputs=${picks.length}:layout=0_0|w0_0|0_h0|w0_h0|0_h0+h0|w0_h0+h0[out]`;
    const sheetPath = `${outDir}/fx-artillery-contact-sheet.jpg`;
    ffmpeg([...inputs, '-filter_complex', filter, '-map', '[out]', '-frames:v', '1', '-q:v', '2', sheetPath]);
    manifest.contactSheet = { path: sheetPath, times: picks.map((p) => Number(p.t.toFixed(3))) };
    console.log(sheetPath);
  }
  writeFileSync(`${outDir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}
`);
  if (!process.env.KEEP_FRAMES) rmSync(framesRoot, { recursive: true, force: true });
  process.exit(0);
}

if (FX_GAME) {
  // Effects review in battle: the Phase 1 clip set again (infantry, tanks, barrage) plus mid-zoom
  // views, a town under fire and an overview of the front, back to back from the same tick.
  const g = await session('');
  const tg = await targets(g.page);
  console.log('targets', JSON.stringify(tg));
  manifest.targets = tg;
  const fxShots = [
    ['fx-game-01-infantry-close', tg.infantry, 5, 38],
    ['fx-game-02-tanks-close', tg.tanks, 3.5, 40],
    ['fx-game-03-barrage-close', tg.barrage, 2.5, 42],
    ['fx-game-04-barrage-mid', tg.barrage, 1.1, 45],
    ['fx-game-05-tanks-mid', tg.tanks, 1.3, 45],
    ['fx-game-06-town-close', tg.town, 2.4, 42],
    ['fx-game-07-town-mid', tg.town, 1.1, 45],
    ['fx-game-08-front-overview', tg.barrage, 0.42, 50],
  ];
  const recs = [];
  for (const [name, spot, zoom, elev] of fxShots) {
    if (!spot) { console.log(`skip ${name}: no target`); continue; }
    recs.push(await record(g.page, name, spot, zoom, elev));
  }
  manifest.errors = g.errors.slice(0, 10);
  await g.page.close();
  await browser.close();
  for (const r of recs) manifest.clips.push({ ...r, ...encodeMp4(r.name) });
  writeFileSync(`${outDir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}
`);
  if (!process.env.KEEP_FRAMES) rmSync(framesRoot, { recursive: true, force: true });
  process.exit(0);
}

if (GROUND_CLIPS) {
  const g = await session('');
  const tg = await targets(g.page);
  console.log('targets', JSON.stringify(tg));
  manifest.targets = tg;
  const recs = [];
  // Ruts: the moving tank with the most moving tanks near it, away from towns (open ground).
  const mover = await g.page.evaluate(() => {
    const w = window.__game.match.world;
    const towns = w.objectives.filter((o) => o.kind !== 'point');
    const t = w.terrain;
    const open = (u) => {
      if (towns.some((o) => Math.hypot(o.pos.x - u.pos.x, o.pos.z - u.pos.z) < Math.max(60, o.radius) + 60)) return false;
      // No town, forest or water cells within 60 m (Ground: 2 forest, 3 town, 5 water).
      for (let a = 0; a < 16; a++) for (const r of [20, 40, 60]) {
        const g = t.groundAt(u.pos.x + Math.cos(a * 0.3927) * r, u.pos.z + Math.sin(a * 0.3927) * r);
        if (g === 2 || g === 3 || g === 5) return false;
      }
      return true;
    };
    const isTank = (u) => u.def.kind === 'vehicle' && /tank/i.test(u.def.id) && u.moving;
    let best = null; let bn = -1;
    for (const u of w.units.values()) {
      if (!isTank(u) || !open(u)) continue;
      let n = 0;
      for (const o of w.spatial.query(u.pos.x, u.pos.z, 80)) if (isTank(o)) n++;
      if (n > bn) { bn = n; best = u; }
    }
    return best ? { x: best.pos.x, z: best.pos.z, n: bn } : null;
  });
  manifest.mover = mover;
  for (const [name, spot, zoom, elev] of [['ground-01-barrage-craters', tg.barrage, 3, 42], ['ground-02-tank-ruts', mover ?? tg.tanks, 3, 42]]) {
    if (!spot) { console.log(`skip ${name}: no target`); continue; }
    recs.push(await record(g.page, name, spot, zoom, elev));
  }
  manifest.errors = g.errors.slice(0, 10);
  await g.page.close();
  await browser.close();
  for (const r of recs) manifest.clips.push({ ...r, ...encodeMp4(r.name) });
  writeFileSync(`${outDir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}
`);
  if (!process.env.KEEP_FRAMES) rmSync(framesRoot, { recursive: true, force: true });
  process.exit(0);
}

// Session A: Phase 1 on, clips 1-3 back to back.
const a = await session('');
const tA = await targets(a.page);
console.log('targets', JSON.stringify(tA));
manifest.targets = tA;
const shots = [
  ['01-infantry', tA.infantry, 5, 38],
  ['02-tanks', tA.tanks, 3.5, 40],
  ['03-barrage', tA.barrage, 2.5, 42],
];
const recA = [];
for (const [name, spot, zoom, elev] of shots) {
  if (!spot) { console.log(`skip ${name}: no target`); continue; }
  recA.push(await record(a.page, name, spot, zoom, elev));
}
manifest.errorsOn = a.errors.slice(0, 10);
await a.page.close();

// Session B: Phase 1 off, clip 1 again from the same tick and camera.
const b = await session('&post=off');
const tB = await targets(b.page);
const first = shots[0];
const recB = await record(b.page, `${first[0]}-post-off`, tA.infantry, first[2], first[3]);
manifest.targetsOff = tB;
manifest.errorsOff = b.errors.slice(0, 10);
await b.page.close();
await browser.close();

for (const r of recA) manifest.clips.push({ ...r, ...encode(r.name) });
manifest.clips.push({ ...recB, ...encode(recB.name) });
// Side by side: post off (left) and Phase 1 (right), labelled, 1920x540.
const label = (text) => `drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':text='${text}':x=18:y=16:fontsize=30:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=8`;
const cmp = `04-compare-off-vs-on`;
const sbs = { mp4: `${outDir}/${cmp}.mp4`, gif: `${outDir}/${cmp}.gif` };
ffmpeg(['-framerate', String(FPS), '-i', `${framesRoot}/${recB.name}/%04d.jpg`, '-framerate', String(FPS), '-i', `${framesRoot}/${first[0]}/%04d.jpg`,
  '-filter_complex', `[0:v]scale=960:540,${label('post off (Phase 1a)')}[l];[1:v]scale=960:540,${label('Phase 1 on')}[r];[l][r]hstack=inputs=2,${TO_YUV420P}`,
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'slow', '-movflags', '+faststart', sbs.mp4]);
makeGif(sbs.mp4, sbs.gif, [1280, 1120, 960, 800]);
const mb = (p) => Number((statSync(p).size / 1048576).toFixed(1));
manifest.clips.push({ name: cmp, of: [recB.name, first[0]], mp4: sbs.mp4, gif: sbs.gif, mp4MB: mb(sbs.mp4), gifMB: mb(sbs.gif) });
console.log(`${sbs.mp4} ${mb(sbs.mp4)} MB, ${sbs.gif} ${mb(sbs.gif)} MB`);
writeFileSync(`${outDir}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
if (!process.env.KEEP_FRAMES) rmSync(framesRoot, { recursive: true, force: true });
