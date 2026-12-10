// Perceptual rendering, Part B media (stills lane, .perf.queue/RULES.txt): the render-scale
// prototype (`?rs`, src/render/perceptual/) against native on one frozen moment of the war.
// Usage (static build of this tree served on its own port; ffmpeg on PATH):
//   node scripts/perceptual-shots.mjs shots <season summer|winter> [baseUrl=http://localhost:4197] [ff=900]
//   node scripts/perceptual-shots.mjs clips <season> [baseUrl] [ff=900]
//   node scripts/perceptual-shots.mjs identity <season> <urlA> <urlB> [ff=120]
// shots: per view, full frames at rs 1 / .85 / .75 / .67 (scratch) and 100 % crops of the hard cases
//   side by side (docs/media/visual-baseline/perceptual/<season>-<view>-<case>.png).
// clips: a slow pan at the mid zoom, native then rs .75 from the same frozen moment, 30 fps, a 1280x720
//   100 % crop of each side by side (MP4).
// identity: the same frozen frame from two builds (e.g. without and with this prototype, flag off)
//   and from urlA twice (determinism check); prints sha256 of each screenshot.
// The page clock and requestAnimationFrame are stepped by the script and Math.random is seeded, so a
// frame is a function of the build and the camera only.
import { freezeClocks } from './perceptual-freeze.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { releaseStills, takeStills, timingLockPresent, waitForRam } from './perceptual-lanes.mjs';

const [, , mode = 'shots', season = 'summer', ...rest] = process.argv;
const OUT = 'docs/media/visual-baseline/perceptual';
const SCRATCH = '.probe/perceptual/frames';
const VIEW = { width: 2560, height: 1440 };
const SCALES = [1, 0.85, 0.75, 0.67];
const FONT = "C\\:/Windows/Fonts/arial.ttf";
mkdirSync(OUT, { recursive: true });
mkdirSync(SCRATCH, { recursive: true });
const log = (s) => process.stdout.write(`${s}\n`);

/** Stepped page clock (as scripts/visual-clips.mjs) and a seeded Math.random. */
const INIT = () => {
  let seed = 0x2545f491;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const realNow = performance.now.bind(performance);
  const realRaf = window.requestAnimationFrame.bind(window);
  // __manualFromStart: the clock is stepped from the first frame (identity-lab), virtual time from 1000 ms.
  let manual = !!window.__manualFromStart; let virtual = 1000; let queue = [];
  performance.now = () => (manual ? virtual : realNow());
  window.requestAnimationFrame = (cb) => { if (!manual) return realRaf(cb); queue.push(cb); return queue.length; };
  window.__clock = {
    manual(on) { if (on && !manual) { virtual = Math.round(realNow()); manual = true; } },
    step(ms) { virtual += ms; const q = queue; queue = []; for (const cb of q) cb(virtual); },
  };
};

await waitForRam();
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const errors = [];

async function openWar(base, ff, extra = '') {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.addInitScript(INIT);
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate${season === 'winter' ? '&season=winter' : ''}${extra}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
  await page.waitForFunction(() => {
    const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
    return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
  }, null, { timeout: 240000 });
  await page.evaluate((s) => window.__game.fastForward(s, 900000), ff);
  await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.paused = true; g.ctx.hudHidden = true; window.__clock.manual(true); });
  await page.evaluate(freezeClocks, 0);
  return page;
}

const step = (page, n, ms) => page.evaluate(([k, d]) => { for (let i = 0; i < k; i++) window.__clock.step(d); }, [n, ms]);

/** Views: [name, setup]; each sets the rig target, zoom and elevation (page functions, no closures). */
const VIEWS = {
  mid: () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    let best = null; let bn = -1;
    for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
    window.__contact = best ? { x: best.pos.x, z: best.pos.z } : { x: w.terrain.width / 2, z: w.terrain.depth / 2 };
    rig.lookAt(window.__contact.x, window.__contact.z); rig.setZoom(0.7); rig.setElevation(45);
  },
  close: () => { const rig = window.__game.renderer.rig; rig.lookAt(window.__contact.x, window.__contact.z); rig.setZoom(1.75); rig.setElevation(45); },
  'rail-close': () => {
    const g = window.__game; const st = g.match.world.transport; const rig = g.renderer.rig;
    const l = st.lines[0]; const p = l.pts[Math.floor(l.pts.length / 2)];
    rig.lookAt(p.x, p.z); rig.setZoom(1.75); rig.setElevation(45);
  },
  'town-close': () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const t = [...w.objectives].filter((o) => o.kind !== 'point').sort((a, b) => b.radius - a.radius)[0];
    rig.lookAt(t.pos.x + t.radius * 0.8, t.pos.z); rig.setZoom(1.75); rig.setElevation(45);
  },
  'forest-mid': () => {
    const t = window.__game.match.world.terrain; let best = { x: t.width / 2, z: t.depth / 2 }; let bn = -1;
    for (let z = 150; z < t.depth - 150; z += 50) for (let x = 150; x < t.width - 150; x += 50) {
      let n = 0; for (let dz = -150; dz <= 150; dz += 30) for (let dx = -150; dx <= 150; dx += 30) if (t.groundAt(x + dx, z + dz) === 2) n++;
      if (n > bn) { bn = n; best = { x, z }; }
    }
    const rig = window.__game.renderer.rig; rig.lookAt(best.x + 150, best.z); rig.setZoom(0.7); rig.setElevation(45);
  },
};

/** Screen points (px) of the hard cases in the current view: nearest infantry, rail, label, forest edge. */
function interestPoints() {
  const g = window.__game; const r = g.renderer; const w = g.match.world; const cam = r.rig.camera; const t = r.rig.target;
  const W = innerWidth; const H = innerHeight;
  const proj = (x, z, dy = 0) => {
    const v = { x, y: w.terrain.heightAt(x, z) + dy, z };
    const p = new cam.position.constructor(v.x, v.y, v.z).project(cam);
    return { x: (p.x * 0.5 + 0.5) * W, y: (0.5 - p.y * 0.5) * H, ok: p.z < 1 && Math.abs(p.x) < 0.8 && Math.abs(p.y) < 0.75 };
  };
  const out = {};
  const near = (list) => { let b = null; let bd = Infinity; for (const q of list) { const d = Math.hypot(q.x - t.x, q.z - t.z); if (d < bd) { bd = d; b = q; } } return b; };
  const inf = near([...w.units.values()].filter((u) => u.def.kind !== 'vehicle').map((u) => u.pos));
  if (inf) out.soldiers = proj(inf.x, inf.z, 1);
  const rail = near(w.transport.lines.flatMap((l) => l.pts));
  if (rail) out.rail = proj(rail.x, rail.z, 1);
  const lab = near(r.labels.all.map((f) => f.pos));
  if (lab) out.label = proj(lab.x, lab.z, 0);
  out.centre = { x: W / 2, y: H / 2, ok: true };
  return out;
}

async function capture(page, file) {
  await page.screenshot({ path: file, type: 'png' });
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

async function setScale(page, rs) {
  await page.evaluate((s) => { window.__game.renderer.pipeline.renderScale = s; }, rs);
  await step(page, 3, 0);
}

function crop(src, dst, x, y, w, h) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', src, '-vf', `crop=${w}:${h}:${x}:${y}`, dst]);
}

/** Side by side with a caption strip per column (ffmpeg drawtext + hstack). */
function sideBySide(files, captions, dst) {
  const inputs = files.flatMap((f) => ['-i', f]);
  const lab = files.map((_, i) => `[${i}:v]pad=iw+4:ih+34:2:34:black,drawtext=fontfile='${FONT}':text='${captions[i]}':x=8:y=8:fontsize=20:fontcolor=white[c${i}]`).join(';');
  const filter = `${lab};${files.map((_, i) => `[c${i}]`).join('')}hstack=inputs=${files.length}`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', filter, dst]);
}

async function shots(base, ff) {
  const page = await openWar(base, ff);
  const CW = 560; const CH = 315;
  for (const [name, setup] of Object.entries(VIEWS)) {
    if (timingLockPresent()) log('timing lock present: finishing this view, then yielding');
    await page.evaluate(setup);
    await step(page, 90, 1000 / 30);
    const pts = await page.evaluate(interestPoints);
    const frames = [];
    for (const rs of SCALES) {
      await setScale(page, rs);
      const f = `${SCRATCH}/${season}-${name}-rs${rs}.png`;
      log(`${season} ${name} rs ${rs}: ${await capture(page, f)}`);
      frames.push(f);
    }
    for (const [kind, p] of Object.entries(pts)) {
      if (!p.ok) continue;
      const x = Math.round(Math.min(VIEW.width - CW, Math.max(0, p.x - CW / 2)));
      const y = Math.round(Math.min(VIEW.height - CH, Math.max(0, p.y - CH / 2)));
      const crops = frames.map((f, i) => { const c = `${SCRATCH}/crop-${season}-${name}-${kind}-${i}.png`; crop(f, c, x, y, CW, CH); return c; });
      const dst = `${OUT}/${season}-${name}-${kind}.png`;
      sideBySide(crops, SCALES.map((s) => (s === 1 ? 'native' : `rs ${s}`)), dst);
      log(`wrote ${dst} (crop ${CW}x${CH} at ${x},${y})`);
    }
    if (timingLockPresent()) return 'yielded';
  }
  await page.close();
  return 'done';
}

async function clips(base, ff) {
  const page = await openWar(base, ff);
  const FPS = 30; const SECONDS = Number(process.env.CLIP_SECONDS ?? 4); const SPEED = 12; // m/s along screen-right
  await page.evaluate(VIEWS.mid);
  await step(page, 90, 1000 / FPS);
  const start = await page.evaluate(() => { const t = window.__game.renderer.rig.target; return { x: t.x, z: t.z }; });
  for (const rs of [1, 0.75]) {
    const dir = `${SCRATCH}/pan-${season}-${rs}`;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await page.evaluate((p) => window.__game.renderer.rig.lookAt(p.x, p.z), start);
    await setScale(page, rs);
    await step(page, 30, 1000 / FPS);
    for (let i = 0; i < FPS * SECONDS; i++) {
      await page.evaluate(([v, ms]) => { window.__game.renderer.rig.pan(v * ms / 1000, 0); window.__clock.step(ms); }, [SPEED, 1000 / FPS]);
      await page.screenshot({ path: `${dir}/${String(i).padStart(4, '0')}.png`, clip: { x: 640, y: 360, width: 1280, height: 720 } });
    }
    log(`${season} pan rs ${rs}: ${FPS * SECONDS} frames`);
  }
  const dst = `${OUT}/${season}-pan-mid-native-vs-rs075.mp4`;
  const enc = ['-c:v', 'libx264', '-crf', '14', '-preset', 'slow', '-pix_fmt', 'yuv420p'];
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', `${SCRATCH}/pan-${season}-1/%04d.png`, '-framerate', String(FPS), '-i', `${SCRATCH}/pan-${season}-0.75/%04d.png`,
    '-filter_complex', `[0:v]drawtext=fontfile='${FONT}':text='native':x=10:y=10:fontsize=24:fontcolor=white:box=1:boxcolor=black@0.6[a];[1:v]drawtext=fontfile='${FONT}':text='rs 0.75':x=10:y=10:fontsize=24:fontcolor=white:box=1:boxcolor=black@0.6[b];[a][b]hstack=inputs=2`, ...enc, dst]);
  log(`wrote ${dst}`);
  await page.close();
}

/**
 * identity-lab: the units lab (`?lab=units`, scripted, no simulation) on a clock stepped from the very
 * first frame, so time-driven state (wind, water, flags) is a function of the frame count only.
 */
async function identityLab(urlA, urlB) {
  const hashes = [];
  for (const [tag, url] of [['A1', urlA], ['A2', urlA], ['B', urlB]]) {
    const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.addInitScript(() => { window.__manualFromStart = true; });
    await page.addInitScript(INIT);
    // EXTRA_A / EXTRA_B: extra query for the first / second URL (e.g. `&warm=off` for the pre-warm identity check).
    const extra = (tag === 'B' ? process.env.EXTRA_B : process.env.EXTRA_A) ?? '';
    await page.goto(`${url}/?lab=units&map=gen&seed=7&spectate${season === 'winter' ? '&season=winter' : ''}${extra}`, { waitUntil: 'domcontentloaded' });
    // The number of clock steps taken while waiting for art depends on load speed (cold vs warm cache),
    // and anything that integrates time (day light, lab state) followed it: frames fell into a few
    // discrete states. LAB_WAIT_DT=0 waits with zero-length steps so the frame is a function of the
    // steps taken AFTER the gate only; the count is logged either way.
    // Default (or LAB_WAIT_DT=none): no frames at all while waiting (no per-frame random draws either);
    // LAB_WAIT_DT=<ms> restores the old stepped wait. Verified 06:01Z: A1 == B, A1 vs A2 one pixel.
    const noFrames = process.env.LAB_WAIT_DT === undefined || process.env.LAB_WAIT_DT === 'none';
    const waitDt = process.env.LAB_WAIT_DT !== undefined && !noFrames ? Number(process.env.LAB_WAIT_DT) : 1000 / 30;
    let waited = 0;
    for (let k = 0; k < 6000; k++) {
      const ready = await page.evaluate(() => { const g = window.__game; return !!(window.__unitLab && g && g.renderer.units.art && g.renderer.units.art.loaded && (!g.renderer.terrainView.vegetation || g.renderer.terrainView.vegetation.loaded) && (!g.renderer.buildingArt || g.renderer.buildingArt.loaded)); }).catch(() => false);
      if (ready) break;
      if (!noFrames) await page.evaluate((dt) => window.__clock && window.__clock.step(dt), waitDt).catch(() => {});
      waited++;
      await page.waitForTimeout(40);
    }
    log(`identity-lab ${tag}: ${waited} ${noFrames ? 'polls without frames' : `clock steps of ${waitDt.toFixed(2)} ms`} before the art gate`);
    await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); const lab = window.__unitLab; lab.speed = 0; lab.focus('squad'); lab.view('hero', 200, 30); lab.seek(2.5); });
    log(`identity-lab ${tag}: pins ${(await page.evaluate(freezeClocks, 0)).join(', ')}`);
    await step(page, 120, 1000 / 30);
    const f = `${SCRATCH}/identity-lab-${season}-${tag}.png`;
    const h = await capture(page, f);
    hashes.push(h);
    log(`identity-lab ${tag} ${url}: sha256 ${h} (${f})`);
    await page.close();
  }
  log(`A1 == A2 (determinism): ${hashes[0] === hashes[1]}; A == B (flag-off identity): ${hashes[0] === hashes[2]}`);
}

async function identity(urlA, urlB, ff) {
  const hashes = [];
  for (const [tag, url] of [['A1', urlA], ['A2', urlA], ['B', urlB]]) {
    const page = await openWar(url, ff);
    await page.evaluate(VIEWS.mid);
    await step(page, 90, 1000 / 30);
    const f = `${SCRATCH}/identity-${season}-${tag}.png`;
    const h = await capture(page, f);
    hashes.push(h);
    log(`identity ${tag} ${url}: sha256 ${h} (${f})`);
    await page.close();
  }
  log(`A1 == A2 (determinism): ${hashes[0] === hashes[1]}; A == B (flag-off identity): ${hashes[0] === hashes[2]}`);
}

const NAME = 'perceptual';
await takeStills(NAME, `perceptual-shots ${mode} ${season}`);
try {
  if (mode === 'shots') log(`shots: ${await shots(rest[0] ?? 'http://localhost:4197', Number(rest[1] ?? 900))}`);
  else if (mode === 'clips') await clips(rest[0] ?? 'http://localhost:4197', Number(rest[1] ?? 900));
  else if (mode === 'identity') await identity(rest[0], rest[1], Number(rest[2] ?? 120));
  else if (mode === 'identity-lab') await identityLab(rest[0], rest[1]);
  else throw new Error(`unknown mode ${mode}`);
} finally {
  releaseStills(NAME);
  if (errors.length) log('page errors:\n' + errors.slice(0, 10).join('\n'));
  await browser.close();
}
