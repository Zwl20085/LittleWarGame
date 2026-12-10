// 5.0 Phase 0 golden screenshots: a fixed set of 8 shots (same seed, same sim time, same cameras)
// to compare every visual phase against. Retake after a phase into a new folder and diff by eye.
// Usage (CAM=ortho|perspective selects the camera projection; DIET=off the Phase 1a cuts):
//   node scripts/visual-baseline.mjs [outDir=docs/media/visual-baseline/v4.0.1] [baseUrl=http://localhost:4174] [seed=7] [ffSeconds=900] [lateSeconds=1800]
// Serve a static build first (no HMR reloads mid-run):
//   npx vite build --outDir <tmp>/dist && npx vite preview --outDir <tmp>/dist --port 4174
// What it does: fast-forwards to ffSeconds (deterministic), plays 30 s of game time at 1x so shells
// land, craters stay and smoke is in the air, PAUSES, and takes shots 01-07 of that one frozen
// moment. Then fast-forwards to lateSeconds, plays 10 s, pauses and takes 08 (late-war wide).
// Quality is forced to `high`, HUD hidden, viewport 1600x900 at DPR 1. The camera targets are
// found from the world state (densest contact, densest tank group, biggest town, bridge nearest
// the centre, densest shell landings), so they move with the war if the sim changes; the chosen
// targets, game times and GPU string are written to manifest.json next to the images.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [, , outDir = 'docs/media/visual-baseline/v4.0.1', base = 'http://localhost:4174', seedArg = '7', ffArg = '900', lateArg = '1800'] = process.argv;
const ff = Number(ffArg);
const late = Number(lateArg);
const PLAY_SECONDS = 30;
const LATE_PLAY_SECONDS = 10;
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  // BROWSER_EXE overrides the browser (e.g. Playwright's Chromium while an Edge update is pending).
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// Failed requests (the URL a bare `Failed to load resource` console error does not name).
page.on('requestfailed', (r) => errors.push(`request failed: ${r.url()}`));
page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`); });
// CAM=ortho|perspective picks the camera projection (5.0 spike; the game's default is perspective).
const cam = process.env.CAM ? `&cam=${process.env.CAM}` : '';
// DIET=off disables the 5.0 Phase 1a render cuts (`?diet=off`) for a same-build comparison.
const diet = process.env.DIET ? `&diet=${process.env.DIET}` : '';
// POST=off disables the 5.0 Phase 1 frame pipeline and light (`?post=off`) for a same-build comparison.
const post = process.env.POST ? `&post=${process.env.POST}` : '';
// GROUND=off restores the 4.x ground (`?ground=off`) for the 5.0 ground A/B.
const ground = process.env.GROUND ? `&ground=${process.env.GROUND}` : '';
// GROUNDTEX=proc uses the procedural ground layers (`?groundtex=proc`), for the photographic A/B.
const groundtex = process.env.GROUNDTEX ? `&groundtex=${process.env.GROUNDTEX}` : '';
// UNITS=old keeps the 4.x procedural units (`?units=old`) for the 5.0 Phase 4 unit A/B.
const units = process.env.UNITS ? `&units=${process.env.UNITS}` : '';
// BUILDINGS=old keeps the 4.x buildings (`?buildings=old`) for the 5.0 Phase 5 building A/B.
const buildings = process.env.BUILDINGS ? `&buildings=${process.env.BUILDINGS}` : '';
// QUALITY=medium|low shoots another tier (set before load, so sizes allocated at start match it).
const quality = process.env.QUALITY ?? 'high';
await page.addInitScript((q) => { try { const k = 'lwg.settings'; const v = JSON.parse(localStorage.getItem(k) ?? '{}'); localStorage.setItem(k, JSON.stringify({ ...v, quality: q })); } catch { /* private mode */ } }, quality);
await page.goto(`${base}/?quick&map=gen&seed=${seedArg}&spectate${cam}${diet}${post}${ground}${groundtex}${units}${buildings}`);
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 120000 });
// 5.0 Phase 4: authored unit assets load in the background; measure only once they are in.
await page.waitForFunction(() => { const a = window.__game.renderer.units.art; return !a || a.loaded; }, null, { timeout: 120000 });
// 5.0 Phase 5: same for the authored buildings.
await page.waitForFunction(() => { const a = window.__game.renderer.buildingArt; return !a || a.loaded; }, null, { timeout: 120000 });
await page.evaluate((q) => { const g = window.__game; g.renderer.setQualityMode(q); g.ctx.hudHidden = true; g.ctx.paused = true; }, quality);

/** Fast-forward to game time `t` (deterministic), then play at 1x until `t + play` and pause. */
async function reach(t, play, trackShells) {
  await page.evaluate(([s]) => window.__game.fastForward(s, 900000), [t - (await page.evaluate(() => window.__game.match.world.time))]);
  await page.evaluate((track) => {
    const g = window.__game;
    window.__landings = [];
    if (track) {
      // Record the predicted landing point of every shell in flight (g = 9.81 m/s²), once per shell.
      const seen = new Set();
      const poll = () => {
        const w = g.match.world;
        for (const p of w.projectiles) {
          if (p.kind !== 'shell' || seen.has(p.id)) continue;
          seen.add(p.id);
          const gy = w.terrain.heightAt(p.pos.x, p.pos.z);
          const tt = (p.vel.y + Math.sqrt(Math.max(0, p.vel.y * p.vel.y + 2 * 9.81 * (p.pos.y - gy)))) / 9.81;
          window.__landings.push({ x: p.pos.x + p.vel.x * tt, z: p.pos.z + p.vel.z * tt });
        }
        if (!g.ctx.paused) requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    }
    g.ctx.speed = 1;
    g.ctx.paused = false;
  }, trackShells);
  const stopAt = t + play;
  await page.waitForFunction((s) => window.__game.match.world.time >= s, stopAt, { timeout: (play + 120) * 1000, polling: 'raf' });
  await page.evaluate(() => { window.__game.ctx.paused = true; });
  await page.waitForTimeout(300); // let an in-flight tick batch land before reading the state
  return page.evaluate(() => { const w = window.__game.match.world; return { time: w.time, tick: w.tick, units: w.units.size }; });
}

const early = await reach(ff, PLAY_SECONDS, true);
console.log('paused at', JSON.stringify(early));

const spots = await page.evaluate(() => {
  const g = window.__game; const w = g.match.world; const t = w.terrain;
  const densest = (filter, radius, count) => {
    let best = null; let bn = -1;
    for (const u of w.units.values()) {
      if (!filter(u)) continue;
      let n = 0;
      for (const o of w.spatial.query(u.pos.x, u.pos.z, radius)) if (count(u, o)) n++;
      if (n > bn) { bn = n; best = u; }
    }
    return best ? { x: best.pos.x, z: best.pos.z, n: bn } : null;
  };
  const front = densest(() => true, 150, (u, o) => o.owner !== u.owner);
  const infantry = densest((u) => u.def.kind === 'infantry', 60, (u, o) => o.def.kind === 'infantry' && o.owner !== u.owner);
  const isTank = (u) => u.def.kind === 'vehicle' && /tank|panzer|assault|td|armou?r/i.test(u.def.id);
  const tanks = densest(isTank, 60, (u, o) => o.owner === u.owner && isTank(o));
  const town = [...w.objectives].filter((o) => o.kind !== 'point').sort((a, b) => b.radius - a.radius)[0];
  const bridges = t.bridges.filter((b) => b.kind !== 'pontoon');
  const bridge = bridges.sort((a, b) => Math.hypot(a.x - t.width / 2, a.z - t.depth / 2) - Math.hypot(b.x - t.width / 2, b.z - t.depth / 2))[0];
  // Barrage: the 120 m cell with the most shell landings in the 30 s of play.
  const cells = new Map();
  for (const p of window.__landings) {
    const k = `${Math.floor(p.x / 120)},${Math.floor(p.z / 120)}`;
    const c = cells.get(k) ?? { n: 0, x: 0, z: 0 };
    c.n++; c.x += p.x; c.z += p.z; cells.set(k, c);
  }
  let barrage = null;
  for (const c of cells.values()) if (!barrage || c.n > barrage.n) barrage = { x: c.x / c.n, z: c.z / c.n, n: c.n };
  return {
    centre: { x: t.width / 2, z: t.depth / 2 }, minZoom: g.renderer.rig.minZoom,
    front, infantry, tanks,
    town: town ? { x: town.pos.x, z: town.pos.z, id: town.id } : null,
    bridge: bridge ? { x: bridge.x, z: bridge.z, angle: bridge.angle, length: bridge.length } : null,
    barrage, landings: window.__landings.length,
  };
});
console.log('spots', JSON.stringify(spots));

const shots = [];
async function shot(name, spot, zoom, elev) {
  if (!spot) { console.log(`skip ${name}: no target`); return; }
  // SHOTS=02,07 takes only those shots (the tier checks).
  if (process.env.SHOTS && !process.env.SHOTS.split(',').some((p) => name.startsWith(p))) return;
  await page.evaluate(([s, z, e]) => {
    const rig = window.__game.renderer.rig;
    rig.lookAt(s.x, s.z); rig.setZoom(z); rig.setElevation(e);
  }, [spot, zoom, elev]);
  // Paused: the camera still eases (real time); wait for zoom / elevation to settle, then a beat
  // more for the shadow map (refreshed every 8th frame at the overview) to catch up.
  await page.waitForFunction(() => {
    const rig = window.__game.renderer.rig;
    return Math.abs(rig.zoom / rig.zoomTarget - 1) < 0.002 && Math.abs(rig.elevationDeg - rig.elevationGoal) < 0.1;
  }, null, { timeout: 15000, polling: 'raf' });
  await page.waitForTimeout(800);
  const ppm = await page.evaluate(() => window.__game.renderer.pixelsPerMetre());
  const path = `${outDir}/${name}.jpg`;
  await page.screenshot({ path, type: 'jpeg', quality: 88 });
  shots.push({ name, spot, zoom, elev, ppm: +ppm.toFixed(2) });
  console.log(`shot ${name} ppm ${ppm.toFixed(2)}`);
}

await shot('01-overview', spots.centre, spots.minZoom, 60);
await shot('02-front-mid', spots.front, 0.7, 45);
await shot('03-infantry-close', spots.infantry, 4, 40);
await shot('04-tanks-close', spots.tanks, 4, 40);
await shot('05-town-close', spots.town, 3, 45);
await shot('06-river-bridge', spots.bridge, 2.5, 50);
await shot('07-barrage-craters', spots.barrage, 2.5, 45);

const skipLate = !!process.env.SHOTS && !process.env.SHOTS.split(',').includes('08');
const lateState = skipLate ? null : await reach(late, LATE_PLAY_SECONDS, false);
console.log('paused at', JSON.stringify(lateState));
const lateFront = await page.evaluate(() => {
  const w = window.__game.match.world;
  let best = null; let bn = -1;
  for (const u of w.units.values()) {
    let n = 0;
    for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++;
    if (n > bn) { bn = n; best = u; }
  }
  return best ? { x: best.pos.x, z: best.pos.z, n: bn } : null;
});
await shot('08-latewar-wide', lateFront, 0.45, 50);

const env = await page.evaluate(() => {
  const gl = window.__game.renderer.renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  return { gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), quality: window.__game.renderer.quality.level, projection: window.__game.renderer.rig.projection ?? 'ortho', diet: window.__game.renderer.diet ?? null, post: window.__game.renderer.post ?? null };
});
writeFileSync(`${outDir}/manifest.json`, `${JSON.stringify({ seed: Number(seedArg), ffSeconds: ff, lateSeconds: late, early, late: lateState, viewport: '1600x900', ...env, spots, lateFront, shots, errors: errors.slice(0, 10) }, null, 2)}\n`);
if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
