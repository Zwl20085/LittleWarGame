// Main-thread performance harness: runs the real game in headless Edge (GPU on), fast-forwards
// into a big battle, sets 8x speed and measures frame time, renderer phases, snapshot apply cost
// and the achieved simulation rate. Usage:
//   node scripts/perf-browser.mjs [seed=7] [ffSeconds=420] [sampleSeconds=20] [speed=8]
// Requires the dev server (`npm run dev`) on http://localhost:5173.
// BASELINE=1 (5.0 Phase 0): instead of the default view set, measures three fixed zoom bands —
// overview (ppm < 0.9, map centre), mid (ppm ~2, densest contact), close (ppm ~4.9, densest
// contact) — at 1x and then 8x (the speed argument is ignored), and prints the GPU / viewport
// header. FF_BUDGET_MS raises the worker's fast-forward wall-clock cap (default 240000).
import { chromium } from 'playwright-core';

const [, , seedArg = '7', ffArg = '420', sampleArg = '20', speedArg = '8'] = process.argv;
const seed = Number(seedArg);
const ff = Number(ffArg);
const sampleSeconds = Number(sampleArg);
const speed = Number(speedArg);

const browser = await chromium.launch({
  // BROWSER_EXE overrides the browser (e.g. Playwright's Chromium while an Edge update is pending).
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
// VIEWPORT=WxH (default 1600x900), e.g. VIEWPORT=2560x1440 for the reference resolution.
const [vpW, vpH] = (process.env.VIEWPORT ?? '1600x900').split('x').map(Number);
const page = await browser.newPage({ viewport: { width: vpW, height: vpH } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
// PERF_URL lets you point at a static `vite preview` build (no HMR reloads while measuring).
const base = process.env.PERF_URL ?? 'http://localhost:5173';
// SIZE=large plays the large generated map.
const size = process.env.SIZE === 'large' ? '&size=large' : '';
// CAM=ortho|perspective picks the camera projection (5.0 spike; the game's default is perspective).
const cam = process.env.CAM ? `&cam=${process.env.CAM}` : '';
// DIET=off disables the 5.0 Phase 1a render cuts (`?diet=off`), the "before" of an A/B run.
const diet = process.env.DIET ? `&diet=${process.env.DIET}` : '';
// POST=off disables the 5.0 Phase 1 frame pipeline and light (`?post=off`), the "before" of an A/B run.
const post = process.env.POST ? `&post=${process.env.POST}` : '';
// GROUND=off restores the 4.x ground (`?ground=off`) for the 5.0 ground A/B.
const ground = process.env.GROUND ? `&ground=${process.env.GROUND}` : '';
// UNITS=old keeps the 4.x procedural units (`?units=old`) for the 5.0 Phase 4 unit A/B.
const units = process.env.UNITS ? `&units=${process.env.UNITS}` : '';
await page.goto(`${base}/?quick&map=gen&seed=${seed}&spectate${size}${cam}${diet}${post}${ground}${units}`);
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 120000 });
// 5.0 Phase 4: authored unit assets load in the background; measure only once they are in.
await page.waitForFunction(() => { const a = window.__game.renderer.units.art; return !a || a.loaded; }, null, { timeout: 120000 });
console.log(`match ready; fast-forwarding ${ff} s of game time…`);
const ffT0 = Date.now();
await page.evaluate(([s, b]) => window.__game.fastForward(s, b), [ff, Number(process.env.FF_BUDGET_MS ?? 240000)]);
await page.waitForTimeout(500);
{
  const s = await page.evaluate(() => { const w = window.__game.match.world; return { time: w.time, units: w.units.size }; });
  console.log(`fast-forward done in ${((Date.now() - ffT0) / 1000).toFixed(1)} s wall: game time ${s.time.toFixed(1)} s, live units ${s.units}`);
}

// QUALITY=high|medium|low|auto forces a render quality tier for the measurement.
if (process.env.QUALITY) await page.evaluate((q) => window.__game.renderer.setQualityMode(q), process.env.QUALITY);

/** Measure one camera setup for `seconds` real seconds at speed `spd`. */
async function measure(label, setup, spd = speed) {
  await page.evaluate(setup);
  await page.evaluate((v) => { window.__game.ctx.speed = v; }, spd);
  await page.waitForTimeout(1500); // settle
  const out = await page.evaluate(async (seconds) => {
    const g = window.__game;
    const w = g.match.world;
    const r = g.renderer;
    const stats = { frame: [], render: [], units: [], fx: [], apply: [], calls: [], tris: [], lag: 0, frames: 0, parts: {} };
    const wrap = (obj, key, bucket) => {
      if (!obj || typeof obj[key] !== 'function') return () => {};
      const orig = obj[key].bind(obj);
      obj[key] = (...a) => { const t = performance.now(); const res = orig(...a); bucket.push(performance.now() - t); return res; };
      return () => { obj[key] = orig; };
    };
    const part = (name, obj, key) => { stats.parts[name] = []; return wrap(obj, key, stats.parts[name]); };
    const undo = [
      wrap(r, 'frame', stats.render), wrap(r.units, 'sync', stats.units), wrap(r.effects, 'update', stats.fx),
      part('gl.render', r.renderer, 'render'), part('water', r.terrainView?.water, 'update'), part('paintFront', r, 'paintFront'),
      part('counters', r.counters, 'draw'), part('labels', r.labels, 'draw'), part('opArrows', r.opArrows, 'sync'),
      part('projectiles', r.effects, 'syncProjectiles'), part('forts', r, 'syncForts'), part('objectives', r, 'syncObjectives'),
      part('overlays', r, 'drawOverlays'), part('fxHandle', r.effects, 'handle'), part('rig', r.rig, 'update'),
      // 3.0 parts: rails / trains, time of day, order ribbons, front lines, haze.
      part('rails', r.railField, 'update'), part('day', r.day, 'update'), part('orderLines', r.orderLines, 'sync'),
      part('orderLabels', r.orderLines, 'drawLabels'), part('frontLines', r.frontLines, 'update'), part('haze', r.haze, 'update'),
    ];
    // Per-frame draw calls / triangles: three.js resets `info` at every render() call, so with the
    // tilt-shift post chain (4 render() calls) the auto-reset counters show only the last quad.
    // Reset once per renderer.frame instead and sum every pass (shadow map included).
    const info = r.renderer.info;
    info.autoReset = false;
    // GPU time of the whole frame (all passes) from EXT_disjoint_timer_query_webgl2, when exposed:
    // the frame rate is capped by the browser, so this is the only view of GPU headroom.
    const gl = r.renderer.getContext();
    const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    stats.gpu = []; stats.gpuDisjoint = 0;
    const pending = [];
    const pollGpu = () => {
      while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = pending.shift();
        if (gl.getParameter(tq.GPU_DISJOINT_EXT)) stats.gpuDisjoint++;
        else stats.gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
      }
    };
    const origFrame = r.frame;
    const timedFrame = r.frame;
    r.frame = (...a) => {
      info.reset();
      let q = null;
      if (tq) { pollGpu(); q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); }
      const res = timedFrame.apply(r, a);
      if (q) { gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(q); }
      stats.calls.push(info.render.calls); stats.tris.push(info.render.triangles);
      return res;
    };
    undo.unshift(() => { r.frame = origFrame; info.autoReset = true; });
    const host = g.host;
    const origMsg = host.worker.onmessage;
    host.worker.onmessage = (e) => { const t = performance.now(); origMsg(e); if (e.data.t === 'snap') stats.apply.push(performance.now() - t); };
    const tick0 = w.tick;
    const t0 = performance.now();
    let last = t0;
    await new Promise((res) => {
      const loop = (now) => {
        stats.frame.push(now - last);
        last = now;
        stats.frames++;
        if (g.lagTicks > 0) stats.lag++;
        if (now - t0 < seconds * 1000) requestAnimationFrame(loop);
        else res();
      };
      requestAnimationFrame(loop);
    });
    const elapsed = (performance.now() - t0) / 1000;
    for (const u of undo) u();
    host.worker.onmessage = origMsg;
    if (tq) {
      for (let k = 0; k < 10 && pending.length; k++) { await new Promise((res) => requestAnimationFrame(res)); pollGpu(); }
      for (const q of pending) gl.deleteQuery(q);
    }
    const q = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };
    const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
    const sum = (arr) => arr.reduce((a, b) => a + b, 0);
    return {
      units: w.units.size,
      projectiles: w.projectiles.length,
      fps: stats.frames / elapsed,
      frameP50: q(stats.frame, 0.5), frameP95: q(stats.frame, 0.95), frameMax: Math.max(...stats.frame),
      renderAvg: avg(stats.render), renderP95: q(stats.render, 0.95),
      unitsSyncAvg: avg(stats.units), fxAvg: avg(stats.fx),
      applyAvg: avg(stats.apply), applyCount: stats.apply.length, applyTotalPerSec: sum(stats.apply) / elapsed,
      lagFrames: stats.lag / stats.frames,
      achievedSpeed: ((w.tick - tick0) / w.tickHz) / elapsed,
      ppm: r.pixelsPerMetre(),
      parts: Object.fromEntries(Object.entries(stats.parts).map(([k, v]) => [k, (sum(v) / stats.frames)])),
      quality: r.quality?.level ?? -1,
      drawCalls: avg(stats.calls), drawCallsMax: stats.calls.length ? Math.max(...stats.calls) : 0,
      triangles: avg(stats.tris), trianglesMax: stats.tris.length ? Math.max(...stats.tris) : 0,
      programs: info.programs?.length ?? 0,
      gpuAvg: avg(stats.gpu), gpuP95: q(stats.gpu, 0.95), gpuN: stats.gpu.length, gpuDisjoint: stats.gpuDisjoint,
      elevation: r.rig.elevationDeg, zoom: r.rig.zoom,
    };
  }, sampleSeconds);
  console.log(`   per-frame ms: ${Object.entries(out.parts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')} | draw calls/frame avg ${out.drawCalls.toFixed(0)} max ${out.drawCallsMax} tris/frame avg ${(out.triangles / 1000).toFixed(0)}k max ${(out.trianglesMax / 1000).toFixed(0)}k programs ${out.programs}`);
  const f = (x) => x.toFixed(2);
  console.log(`[${label}] units ${out.units} proj ${out.projectiles} zoom ${f(out.zoom)} elev ${out.elevation.toFixed(0)} ppm ${f(out.ppm)} | fps ${f(out.fps)} frame p50 ${f(out.frameP50)} p95 ${f(out.frameP95)} max ${f(out.frameMax)} ms | render avg ${f(out.renderAvg)} p95 ${f(out.renderP95)} (units.sync ${f(out.unitsSyncAvg)}, fx ${f(out.fxAvg)}) | GPU frame avg ${f(out.gpuAvg)} p95 ${f(out.gpuP95)} ms (n ${out.gpuN}, disjoint ${out.gpuDisjoint}) | snapshot apply avg ${f(out.applyAvg)} ms ×${out.applyCount} = ${f(out.applyTotalPerSec)} ms/s | quality tier ${out.quality} | lag frames ${(out.lagFrames * 100).toFixed(0)}% | achieved speed ${f(out.achievedSpeed)}x of ${spd}x`);
  return out;
}

// BASELINE=1: the 5.0 Phase 0 band × speed matrix (see the header comment).
if (process.env.BASELINE) {
  const env = await page.evaluate(() => {
    const g = window.__game; const r = g.renderer; const gl = r.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      timerQuery: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'),
      viewport: `${innerWidth}x${innerHeight}`, dpr: devicePixelRatio,
      drawingBuffer: `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`,
      pixelRatio: r.renderer.getPixelRatio(), quality: r.quality?.level ?? -1, shadowMap: r.sun?.shadow?.mapSize?.x ?? -1,
      units: g.match.world.units.size, time: g.match.world.time, projection: r.rig.projection ?? 'ortho', diet: r.diet ?? null, post: r.post ?? null,
    };
  });
  console.log(`env ${JSON.stringify(env)}`);
  const BANDS = {
    overview: () => {
      const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
      rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45);
    },
    mid: () => {
      const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
      let best = null; let bn = -1;
      for (const u of w.units.values()) {
        let n = 0;
        for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++;
        if (n > bn) { bn = n; best = u; }
      }
      if (best) rig.lookAt(best.pos.x, best.pos.z);
      rig.setZoom(0.7); rig.setElevation(45);
    },
    close: () => { window.__game.renderer.rig.setZoom(1.75); },
  };
  for (const spd of [1, 8]) {
    for (const [band, setup] of Object.entries(BANDS)) await measure(`${band} ${spd}x`, setup, spd);
  }
  if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
  await browser.close();
  process.exit(0);
}

// GOVERNOR=<rate>: auto quality under a CPU throttle (CDP) — checks that the governor steps the
// tier down when frames are slow, and how far the frame rate recovers. Skips the view set.
if (process.env.GOVERNOR) {
  const rate = Number(process.env.GOVERNOR) || 6;
  await page.evaluate(() => window.__game.renderer.setQualityMode('auto'));
  await page.evaluate(() => { const g = window.__game; const w = g.match.world; g.renderer.rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); g.renderer.rig.setZoom(0.5); });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  await page.evaluate((spd) => { window.__game.ctx.speed = spd; }, speed);
  for (let k = 0; k < 8; k++) {
    const s = await page.evaluate(async () => {
      const g = window.__game;
      const t0 = performance.now();
      let n = 0;
      await new Promise((res) => { const loop = () => { n++; if (performance.now() - t0 < 4000) requestAnimationFrame(loop); else res(); }; requestAnimationFrame(loop); });
      return { level: g.renderer.quality.level, fps: n / ((performance.now() - t0) / 1000), units: g.match.world.units.size };
    });
    console.log(`[governor x${rate}] ${(k + 1) * 4}s tier ${s.level} fps ${s.fps.toFixed(1)} units ${s.units}`);
  }
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
  await browser.close();
  process.exit(0);
}

await measure('overview', () => {
  const g = window.__game; const w = g.match.world;
  g.renderer.rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); g.renderer.rig.setZoom(0.5);
});
await measure('front', () => {
  const g = window.__game; const w = g.match.world;
  // Look at the densest cluster of hostile contact: the unit with the most enemies within 150 m.
  let best = null; let bn = -1;
  for (const u of w.units.values()) {
    let n = 0;
    for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++;
    if (n > bn) { bn = n; best = u; }
  }
  if (best) g.renderer.rig.lookAt(best.pos.x, best.pos.z);
  g.renderer.rig.setZoom(3);
});
await measure('close', () => { window.__game.renderer.rig.setZoom(8); });
// 3.0: low close-in angle — the high-tier tilt-shift pass is on here (battle cam / follow views).
await measure('close-low', () => { window.__game.renderer.rig.setZoom(3); window.__game.renderer.rig.setElevation(36); });
if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
