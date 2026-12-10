// 5.0 Phase 5 (buildings) review media: hero stills of each slice building (town house,
// apartment block, factory) intact, damaged and ruined; a town street at close and mid zoom; old vs
// new side by side from the same camera (the authored buildings switched at runtime); a short clip
// panning across a town. Follows visual-baseline.mjs (static build, Edge with D3D11, HUD hidden,
// paused war, quality high) and visual-clips.mjs (frames to MP4 with ffmpeg on PATH).
// Usage:
//   node scripts/building-shots.mjs [outDir=docs/media/visual-baseline/buildings/stage1] [baseUrl=http://localhost:4174] [seed=7] [ffSeconds=0]
// Damage states in the heroes are forced on the render side (renderer.buildingArt.setState); in a
// war they come from the sim's explosions (render/buildings/damage.ts).
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [, , outDir = 'docs/media/visual-baseline/buildings/stage1', base = 'http://localhost:4174', seedArg = '7', ffArg = '0'] = process.argv;
const VIEW = { width: Number(process.env.WIDTH ?? 1600), height: Number(process.env.HEIGHT ?? 900) };
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`); });
await page.addInitScript(() => { try { const k = 'lwg.settings'; const v = JSON.parse(localStorage.getItem(k) ?? '{}'); localStorage.setItem(k, JSON.stringify({ ...v, quality: 'high' })); } catch { /* private mode */ } });
// Smoke check: an asset set that failed to load logs '... 4.x ... kept': stop, the shots would lie.
page.on('console', (m) => {
  const t = m.text();
  if (/4\.x .*kept/.test(t)) { console.log(`SMOKE FAIL: ${t}`); process.exit(2); }
});
// External fonts can stall the load event: blocked; wait for the DOM only.
await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
await page.goto(`${base}/?quick&map=gen&seed=${seedArg}&spectate`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
await page.waitForFunction(() => { const a = window.__game.renderer.buildingArt; return a && a.loaded; }, null, { timeout: 120000 });
await page.waitForFunction(() => { const a = window.__game.renderer.units.art; return !a || a.loaded; }, null, { timeout: 120000 });
if (Number(ffArg) > 0) await page.evaluate(([s]) => window.__game.fastForward(s, 900000), [Number(ffArg)]);
await page.evaluate(() => {
  const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.hudHidden = true; g.ctx.paused = true;
  for (const el of document.body.querySelectorAll('*')) if (el.tagName !== 'CANVAS' && !el.querySelector('canvas')) el.style.visibility = 'hidden';
});

/** Representative buildings: a terraced house with neighbours, a block, a factory; the biggest town. */
const spots = await page.evaluate(() => {
  const w = window.__game.match.world; const t = w.terrain;
  const near = (b, r) => t.buildings.filter((o) => Math.hypot(o.x - b.x, o.z - b.z) < r).length;
  const pick = (kind, score) => t.buildings.map((b, k) => ({ b, k })).filter((e) => e.b.kind === kind).sort((a, c) => score(c.b) - score(a.b))[0];
  const town = [...w.objectives].filter((o) => o.kind !== 'point').sort((a, c) => c.radius - a.radius)[0];
  // A two-storey terraced house in the biggest town (street grid), not a village cottage.
  const house = pick('house', (b) => -Math.abs(Math.hypot(b.x - town.pos.x, b.z - town.pos.z) - town.radius * 0.6) - Math.abs(b.h - 7) * 20);
  const block = pick('block', (b) => near(b, 40));
  const factory = pick('factory', (b) => -near(b, 25));
  const tower = pick('tower', (b) => -near(b, 30));
  const church = pick('church', (b) => b.w * 10 - near(b, 30));
  const barn = pick('barn', (b) => b.w - near(b, 30) * 2);
  const s = (e) => ({ k: e.k, x: e.b.x, z: e.b.z, rot: e.b.rot, w: e.b.w, d: e.b.d, h: e.b.h });
  return { house: s(house), block: s(block), factory: s(factory), tower: s(tower), church: s(church), barn: s(barn), town: { x: town.pos.x, z: town.pos.z, r: town.radius } };
});
console.log('spots', JSON.stringify(spots));

/** Aim: target, zoom, elevation, and (optional) the direction the camera looks from (world angle). */
async function aim(x, z, zoom, elev, from = null) {
  await page.evaluate(([x, z, zoom, elev, from]) => {
    const r = window.__game.renderer.rig;
    r.lookAt(x, z); r.setZoom(zoom); r.setElevation(elev);
    if (from !== null) {
      // Turn the rig until the camera sits on the `from` side of the target (yaw sign found by trial).
      const ground = (a, b) => window.__game.match.world.terrain.heightAt(a, b);
      const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
      const err = () => { const c = r.camera.position; const t = r.target; return wrap(from - Math.atan2(c.x - t.x, c.z - t.z)); };
      r.update(0.016, ground);
      const y0 = r.yaw; const e0 = err();
      r.faceHeading(y0 - Math.PI + e0, true); r.update(0.016, ground);
      if (Math.abs(err()) > 0.05) { r.faceHeading(y0 - Math.PI - e0, true); r.update(0.016, ground); }
    }
  }, [x, z, zoom, elev, from]);
  await page.waitForFunction(() => {
    const rig = window.__game.renderer.rig;
    return Math.abs(rig.zoom / rig.zoomTarget - 1) < 0.002 && Math.abs(rig.elevationDeg - rig.elevationGoal) < 0.1;
  }, null, { timeout: 20000, polling: 'raf' });
  await page.waitForTimeout(900);
}

const shots = [];
async function snap(name) {
  const path = `${outDir}/${name}.jpg`;
  await page.screenshot({ path, type: 'jpeg', quality: 90 });
  const st = await page.evaluate(() => ({ ppm: window.__game.renderer.pixelsPerMetre(), l0: window.__game.renderer.buildingArt.level0 }));
  shots.push({ name, ...st });
  console.log(`shot ${name} ppm ${st.ppm.toFixed(2)} level0 ${st.l0}`);
  return path;
}

/** Force a state on every building within r of (x, z) (0 restores intact). */
async function state(x, z, r, s) {
  await page.evaluate(([x, z, r, s]) => {
    const g = window.__game; const a = g.renderer.buildingArt;
    g.match.world.terrain.buildings.forEach((b, k) => { if (Math.hypot(b.x - x, b.z - z) < r) a.setState(k, s); });
  }, [x, z, r, s]);
}

// Hero stills: from the building's front (+z local turned by rot), 35 degrees off axis, without
// the depth of field (the art is judged sharp; the street shots keep the game's look).
const HERO = { house: [11, 32], block: [9, 32], factory: [6.5, 34], tower: [4.2, 30], church: [4.5, 30], barn: [9, 34] };
await page.evaluate(() => { window.__game.renderer.depthBlur = false; });
for (const kind of (process.env.KINDS ?? 'house,block,tower,church,barn,factory').split(',')) {
  const b = spots[kind];
  const front = Math.atan2(Math.sin(b.rot), Math.cos(b.rot)) + 0.6;
  for (const [s, label] of [[0, 'intact'], [1, 'damaged'], [2, 'ruined']]) {
    // Only the hero changes state: its neighbours stay intact so the frame reads cleanly.
    await state(b.x, b.z, 45, 0);
    await state(b.x, b.z, 1, s);
    await aim(b.x, b.z, HERO[kind][0], HERO[kind][1], front);
    await snap(`hero-${kind}-${label}`);
  }
  await state(b.x, b.z, 45, 0);
}

// Town streets, and old vs new from the same camera.
await page.evaluate(() => { window.__game.renderer.depthBlur = true; });
const t = spots.town;
const pairs = [];
for (const [name, zoom, elev] of [['street-close', 4.5, 38], ['street-mid', 1.6, 45], ['town-mid', 0.8, 45]]) {
  await aim(t.x + 20, t.z + 15, zoom, elev);
  const nu = await snap(`${name}-new`);
  await page.evaluate(() => window.__game.renderer.buildingArt.setEnabled(false));
  await page.waitForTimeout(600);
  const old = await snap(`${name}-old`);
  await page.evaluate(() => window.__game.renderer.buildingArt.setEnabled(true));
  await page.waitForTimeout(600);
  pairs.push([name, old, nu]);
}
await state(t.x, t.z, t.r, 0);

function ffmpeg(args) { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' }); }
for (const [name, old, nu] of pairs) {
  ffmpeg(['-i', old, '-i', nu, '-filter_complex', '[0]scale=960:-2[a];[1]scale=960:-2[b];[a][b]hstack=inputs=2', '-q:v', '2', `${outDir}/compare-${name}.jpg`]);
  console.log(`compare-${name}.jpg`);
}

// Clip: a slow zoom into the town through the level changes (shell, detailed shell, modules),
// damage scattered as after shelling.
await page.evaluate(([x, z, r]) => {
  const g = window.__game; const a = g.renderer.buildingArt;
  g.match.world.terrain.buildings.forEach((b, k) => { if (Math.hypot(b.x - x, b.z - z) < r) a.setState(k, k % 9 === 0 ? 2 : k % 5 === 0 ? 1 : 0); });
}, [t.x, t.z, t.r]);
const frames = `${outDir}/_frames`;
rmSync(frames, { recursive: true, force: true });
mkdirSync(frames, { recursive: true });
await aim(t.x + 10, t.z + 10, 0.55, 42);
const N = Number(process.env.CLIP_FRAMES ?? 240);
for (let i = 0; i < N; i++) {
  await page.evaluate((zm) => { window.__game.renderer.rig.setZoom(zm); }, 0.55 * Math.pow(9 / 0.55, i / (N - 1)));
  await page.waitForTimeout(30);
  await page.screenshot({ path: `${frames}/${String(i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 92 });
}
ffmpeg(['-framerate', '30', '-i', `${frames}/%04d.jpg`, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart', `${outDir}/zoom-levels.mp4`]);
rmSync(frames, { recursive: true, force: true });
console.log('zoom-levels.mp4');
await state(t.x, t.z, t.r, 0);

// Battle damage: play the war at 4x for BATTLE_SECONDS real seconds (the renderer reads every
// explosion), then frame the town that took the most damage.
if (Number(process.env.BATTLE_SECONDS ?? 60) > 0) {
  await page.evaluate(() => { const g = window.__game; g.ctx.speed = 4; g.ctx.paused = false; });
  // BATTLE_GAME_SECONDS: run until that much game time has passed (same moment whatever the
  // frame rate), at most 3x BATTLE_SECONDS of real time; else BATTLE_SECONDS real seconds.
  const gameTarget = Number(process.env.BATTLE_GAME_SECONDS ?? 0);
  if (gameTarget > 0) {
    await page.waitForFunction((t) => window.__game.match.world.time >= t, gameTarget, { timeout: Number(process.env.BATTLE_SECONDS ?? 200) * 3000, polling: 500 });
  } else await page.waitForTimeout(Number(process.env.BATTLE_SECONDS ?? 60) * 1000);
  await page.evaluate(() => { window.__game.ctx.paused = true; });
  const hit = await page.evaluate(() => {
    const g = window.__game; const w = g.match.world; const a = g.renderer.buildingArt; const bs = w.terrain.buildings;
    let best = null;
    for (const o of w.objectives) {
      if (o.kind === 'point') continue;
      let n = 0;
      // Stage 3: the progressive marks count too (state steps weigh 10 marks).
      bs.forEach((b, k) => { if (Math.hypot(b.x - o.pos.x, b.z - o.pos.z) < o.radius + 20) n += a.ledger.stateOf(k) * 10 + a.ledger.hits.count(k); });
      if (!best || n > best.n) best = { x: o.pos.x, z: o.pos.z, r: o.radius, n };
    }
    const counts = [0, 0, 0];
    bs.forEach((_, k) => counts[a.ledger.stateOf(k)]++);
    // Marks: buildings holding any, blast and chip slots, map-wide and in the framed town.
    const d = a.ledger.hits.data; const marks = { buildings: 0, blasts: 0, chips: 0, townBuildings: 0, townMarks: 0 };
    bs.forEach((b, k) => {
      const c = a.ledger.hits.count(k);
      if (!c) return;
      marks.buildings++;
      for (let j = 0; j < c; j++) { if (d[(k * 8 + 1 + j) * 4 + 3] > 0) marks.blasts++; else marks.chips++; }
      if (Math.hypot(b.x - best.x, b.z - best.z) < best.r + 20) { marks.townBuildings++; marks.townMarks += c; }
    });
    return { ...best, time: w.time, counts, marks };
  });
  console.log('battle', JSON.stringify(hit));
  for (const [name, zoom] of [['battle-town-mid', 1.4], ['battle-town-close', 4.0]]) {
    await aim(hit.x, hit.z, zoom, 42);
    await snap(name);
  }
  shots.push({ name: 'battle', ...hit });
}

const env = await page.evaluate(() => {
  const gl = window.__game.renderer.renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return { gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
});
writeFileSync(`${outDir}/manifest.json`, `${JSON.stringify({ seed: Number(seedArg), ffSeconds: Number(ffArg), viewport: `${VIEW.width}x${VIEW.height}`, ...env, spots, shots, errors: errors.slice(0, 10) }, null, 2)}\n`);
if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
