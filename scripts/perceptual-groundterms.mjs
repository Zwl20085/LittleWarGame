// Perceptual rendering: what the 4.1-4.4 ms ground pass is made of, using only switches that already
// exist at runtime (no change to ground's files), plus the split of the 0.5-0.76 ms "clear/setup" lap.
// One timing hold, one page, launch flags as perceptual-ruler.mjs (uncapped), seed 7, fastForwardTo(900).
// Ground terms: PAUSED frame with freezeClocks (static picture, low noise); per view (mid, overview),
// per toggle: A B A B A B A B A whole-frame GPU segments (A = as shipped), B - mean(neighbouring A),
// verdict per AMENDMENT 8b. Toggles:
//   shadow   ground.receiveShadow = false (no shadow-map taps in the ground program)
//   fog      ground material.fog = false (no haze term)
//   last     ground.renderOrder = 1 (drawn after every other opaque: early-z skips occluded ground)
//   aniso    ground albedo/normal arrays anisotropy 4 -> 1
//   geom     ground hidden altogether (upper bound: everything the ground pass costs)
// Facts: ground index count, draw calls of the ground, share of screen pixels whose depth is ground.
// Clear/setup: LIVE 8x laps with extra boundaries at three.clear (by target) and at every GL upload.
// Usage: BROWSER_EXE=<chromium> PERF_URL=http://localhost:4197 node scripts/perceptual-groundterms.mjs <ticket> (SMOKE=1: stills, short)
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { freezeClocks } from './perceptual-freeze.mjs';
import { installProbe } from './perceptual-probe.mjs';
import {
  browserPids, freeRamGb, gpuBusy, pagedPoolGb, queueTicket, releaseStills, releaseTiming, startCounterSampler,
  startForeignWatch, startGpuSampler, takeStills, takeTiming, waitForRam,
} from './perceptual-lanes.mjs';

const [, , ticketArg] = process.argv;
const SMOKE = process.env.SMOKE === '1';
const FRAMES = SMOKE ? 40 : 120;
const PAIRS = SMOKE ? 1 : 4;
const base = process.env.PERF_URL ?? 'http://localhost:4197';
const log = (s) => process.stdout.write(`${s}\n`);

let ticket = ticketArg;
let gpuStart = null;
if (SMOKE) { await waitForRam(6); await takeStills('perceptual', 'perceptual-groundterms smoke'); }
else for (;;) {
  gpuStart = await takeTiming(ticket, 'perceptual (perceptual engineer) ground terms + clear/setup split: load + ff 900 + ABAB toggles, <= 15 min');
  if (gpuStart !== null) { if (freeRamGb() >= 6) break; releaseTiming(ticket, false); await waitForRam(6); continue; }
  releaseTiming(ticket, true);
  ticket = queueTicket('perceptual', 'ground terms (requeued: GPU busy above limit)');
}
const holdStart = Date.now();
log(`hold start: free RAM ${freeRamGb().toFixed(2)} GB, kernel paged pool ${pagedPoolGb().toFixed(2)} GB, GPU busy ${gpuStart} %`);
const gpu = startGpuSampler();
const paging = startCounterSampler('|Memory|Pages/sec');
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-precise-memory-info'],
});
let mine = new Set(); let mineAt = 0;
const isMine = (pid) => {
  if (Date.now() - mineAt > 15000) { try { mine = browserPids('--enable-precise-memory-info'); } catch { /* keep */ } mineAt = Date.now(); }
  return mine.has(pid);
};
const watch = startForeignWatch(isMine);
const results = { gpuStart, views: {} };

/** Page side: switch one toggle on (true) or back to shipped (false). */
function toggle([name, on]) {
  const r = window.__game.renderer; const tv = r.terrainView; const ground = tv.group.children[0];
  // The ground root may be a group of chunk meshes: every mesh under it, and their distinct materials.
  const meshes = []; ground.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const mats = [...new Set(meshes.flatMap((o) => (Array.isArray(o.material) ? o.material : [o.material])))];
  const st = window.__gt ?? (window.__gt = { receive: meshes.map((o) => o.receiveShadow), fog: mats.map((m) => m.fog), order: meshes.map((o) => o.renderOrder), aniso: tv.groundTextures?.uGAlb?.value?.anisotropy ?? null });
  if (name === 'shadow') { meshes.forEach((o, i) => { o.receiveShadow = on ? false : st.receive[i]; }); for (const m of mats) m.needsUpdate = true; }
  if (name === 'fog') { mats.forEach((m, i) => { m.fog = on ? false : st.fog[i]; m.needsUpdate = true; }); }
  if (name === 'last') meshes.forEach((o, i) => { o.renderOrder = on ? 1 : st.order[i]; });
  if (name === 'aniso') for (const t of [tv.groundTextures?.uGAlb?.value, tv.groundTextures?.uGNor?.value]) if (t) { t.anisotropy = on ? 1 : st.aniso; t.needsUpdate = true; }
  if (name === 'geom') ground.visible = !on;
  // Ground's debug switches (07:10Z): dbg:FLAG[+FLAG] compiles the ground without those terms; far:MPP moves the far-path threshold.
  if (name.startsWith('dbg:')) tv.setGroundDebug(on ? name.slice(4).split('+') : []);
  if (name.startsWith('far:')) tv.setGroundFarMpp(on ? Number(name.slice(4)) : null);
}

/** Page side: ground facts. Screen share of ground depth via a one-off ID render is avoided: use draw stats. */
function facts() {
  const r = window.__game.renderer; const ground = r.terrainView.group.children[0];
  let tris = 0; let verts = 0; let meshes = 0; let visible = 0; const mats = new Set();
  ground.traverse((o) => { if (!o.isMesh) return; meshes++; if (o.visible) visible++; const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3; verts += g.attributes.position.count; for (const m of Array.isArray(o.material) ? o.material : [o.material]) mats.add(m.type); });
  return { meshes, visible, triangles: tris, vertices: verts, materials: [...mats], ppm: r.pixelsPerMetre() };
}

/** Page side: extra lap boundaries for the clear/setup split (installed once, active while __pp.laps runs). */
function installSplit() {
  const r = window.__game.renderer; const three = r.renderer; const gl = three.getContext();
  const lapHost = window.__ppLap;
  if (!lapHost) return 'no lap hook';
  const nameOf = (t) => (t === null ? 'canvas' : t === r.sun.shadow.map ? 'shadow map' : t.isWebGLRenderTarget ? `target ${t.width}x${t.height}` : 'other');
  const oc = three.clear.bind(three);
  three.clear = function (...a) { lapHost(`clear: ${nameOf(three.getRenderTarget())}`); return oc(...a); };
  for (const [fn, label] of [['bufferSubData', 'upload: buffers'], ['bufferData', 'upload: buffers'], ['texSubImage2D', 'upload: textures'], ['texImage2D', 'upload: textures'], ['texSubImage3D', 'upload: textures'], ['texImage3D', 'upload: textures'], ['generateMipmap', 'upload: mipmaps']]) {
    const o = gl[fn].bind(gl);
    gl[fn] = (...a) => { lapHost(label); return o(...a); };
  }
  return 'ok';
}

try {
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 240000 });
  await page.waitForFunction(() => {
    const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
    return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
  }, null, { timeout: 300000 });
  results.ffTick = await page.evaluate((ff) => { const g = window.__game; g.ctx.paused = true; g.ctx.hudHidden = true; return g.fastForwardTo(ff); }, SMOKE ? 120 : 900);
  await page.evaluate(() => window.__game.renderer.setQualityMode('high'));
  await page.evaluate(installProbe);
  const views = {
    mid: () => {
      const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; let best = null; let bn = -1;
      for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
      if (best) rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(0.7); rig.setElevation(45);
    },
    overview: () => { const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45); },
  };
  const frames = (n) => page.evaluate((k) => new Promise((res) => { let i = 0; const f = () => (++i >= k ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
  for (const [name, setup] of Object.entries(views)) {
    await page.evaluate(() => { window.__game.ctx.paused = true; });
    await page.evaluate(setup);
    await page.waitForTimeout(1500);
    await page.evaluate(freezeClocks, 0);
    await frames(30);
    const v = { facts: await page.evaluate(facts), toggles: {} };
    log(`[${name}] ground: ${JSON.stringify(v.facts)}`);
    // Debug (smoke 07:13 returned no timed frames while paused): renderer.frame calls and GL errors over 30 rAF.
    log(`[${name}] paused-frame check: ${JSON.stringify(await page.evaluate(async () => {
      const r = window.__game.renderer; const gl = r.renderer.getContext(); const of = r.frame; let calls = 0; let err = 0; let threw = '';
      r.frame = function (...a) { calls++; try { return of.apply(this, a); } catch (e) { threw = String(e).slice(0, 200); throw e; } };
      for (let k = 0; k < 30; k++) { await new Promise((res) => requestAnimationFrame(res)); const e = gl.getError(); if (e) err = e; }
      r.frame = of;
      const one = await window.__pp.total(20);
      return { calls, glError: err, threw, total20: { n: one.n, disjoint: one.disjoint, gpu: one.gpu } };
    }))}`);
    // Ground triangles actually drawn and their mean screen area: renderer.info with the ground shown vs hidden.
    v.tri = await page.evaluate(async () => {
      // Ground triangles submitted per frame, main camera vs shadow camera, from the draw calls themselves.
      const r = window.__game.renderer; const three = r.renderer; const root = r.terrainView.group.children[0];
      const under = new Set(); root.traverse((o) => under.add(o));
      const sc = r.sun.shadow.camera; const orig = three.renderBufferDirect; let main = 0; let shadow = 0; let draws = 0;
      three.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
        if (under.has(object)) { const n = (group ? group.count : geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3; if (camera === sc) shadow += n; else main += n; draws++; }
        return orig.call(this, camera, scene, geometry, material, object, group);
      };
      for (let k = 0; k < 10; k++) await new Promise((res) => requestAnimationFrame(res));
      three.renderBufferDirect = orig;
      return { mainTriangles: main / 10, shadowTriangles: shadow / 10, drawsPerFrame: draws / 10, screenPxPerMainTriangle: (2560 * 1440) / Math.max(1, main / 10) };
    });
    log(`[${name}] ground triangles per frame: main ${v.tri.mainTriangles.toFixed(0)}, shadow ${v.tri.shadowTriangles.toFixed(0)}, draws ${v.tri.drawsPerFrame.toFixed(0)}; screen px per main triangle ${v.tri.screenPxPerMainTriangle.toFixed(2)}`);
    const hasDbg = await page.evaluate(() => typeof window.__game.renderer.terrainView.setGroundDebug === 'function');
    const DBG = ['UNLIT', 'NO_SHADOW', 'NO_OVERLAY', 'NO_SCAR', 'NO_PLAN', 'NO_NORMAL', 'NO_DETAIL', 'ONE_LAYER', 'UNLIT+NO_OVERLAY+NO_SCAR+NO_PLAN+NO_NORMAL+NO_DETAIL+ONE_LAYER'];
    const list = [...(SMOKE ? ['noop', 'geom'] : []), 'shadow', 'fog', 'last', 'aniso', 'geom', ...(hasDbg ? [...DBG.map((f) => `dbg:${f}`), ...(name === 'mid' ? ['far:0.3'] : ['far:2'])] : [])];
    if (!hasDbg) log(`[${name}] ground debug switches absent in this build`);
    for (const t of list) {
      await page.evaluate(toggle, [t, true]); await frames(20); await page.evaluate(toggle, [t, false]); await frames(20); // link both programs first
      const segs = [];
      for (let k = 0; k < 2 * PAIRS + 1; k++) {
        const on = k % 2 === 1;
        await page.evaluate(toggle, [t, on]); await frames(10);
        const t0 = Date.now();
        const o = await page.evaluate((n) => window.__pp.total(n), FRAMES);
        segs.push({ on, gpu: o.gpu, med: o.med, n: o.n, blocked: o.blocked, disjoint: o.disjoint, tel: gpu.between(t0, Date.now()), foreign: watch.since(t0).length });
      }
      await page.evaluate(toggle, [t, false]);
      const d = []; for (let i = 1; i < segs.length - 1; i += 2) d.push(segs[i].med - (segs[i - 1].med + segs[i + 1].med) / 2);
      const m = d.reduce((a, b) => a + b, 0) / d.length; const sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, d.length - 1));
      const real = d.length >= 4 && d.every((x) => Math.sign(x) === Math.sign(m)) && Math.abs(m) > sd;
      v.toggles[t] = { segs, pairs: d, mean: m, sd, real };
      const a = segs.filter((s) => !s.on); const clock = segs.reduce((x, s) => x + s.tel.clock, 0) / segs.length; const temp = segs.reduce((x, s) => x + s.tel.temp, 0) / segs.length;
      log(`[${name}] ${t.padEnd(6)} GPU median, toggled minus shipped: pairs ${d.map((x) => x.toFixed(2)).join(', ')} | mean ${m.toFixed(2)} SD ${sd.toFixed(2)} -> ${real ? 'REAL' : 'not measurable'} | shipped median ${(a.reduce((x, s) => x + s.med, 0) / a.length).toFixed(2)} ms | ${clock.toFixed(0)} MHz ${temp.toFixed(0)} C | timed n ${segs.map((x) => x.n).join('/')} blocked ${segs.map((x) => x.blocked).join('/')} | disjoint ${segs.reduce((x, s) => x + s.disjoint, 0)} | foreign segs ${segs.filter((s) => s.foreign).length}`);
    }
    // Clear/setup split, live 8x (uploads happen only while the game runs).
    await page.evaluate(() => { const g = window.__game; g.ctx.paused = false; g.ctx.speed = 8; });
    await frames(120);
    const split = await page.evaluate(installSplit);
    const laps = await page.evaluate((n) => window.__pp.laps(n), SMOKE ? 40 : 120);
    await page.evaluate(() => { window.__game.ctx.paused = true; });
    v.laps = laps;
    const rows = Object.entries(laps.rows).filter(([k]) => /^(clear|upload|cpu-side|between|resolve)/.test(k)).sort((x, y) => y[1] - x[1]);
    log(`[${name}] clear/setup split (${split}; raw lap ms per frame, sum ${laps.sum.toFixed(2)}): ${rows.map(([k, x]) => `${k} ${x.toFixed(3)}`).join(' | ')}`);
    results.views[name] = v;
  }
} finally {
  await browser.close().catch(() => {});
  gpu.stop(); paging.stop(); watch.stop();
  await new Promise((r) => setTimeout(r, 3000));
  results.gpuEnd = gpuBusy();
  results.hold = { start: new Date(holdStart).toISOString(), end: new Date().toISOString() };
  log(`GPU busy at end ${results.gpuEnd} %; free RAM ${freeRamGb().toFixed(2)} GB; hold ${results.hold.start} - ${results.hold.end}`);
  if (SMOKE) releaseStills('perceptual'); else releaseTiming(ticket, true);
}
mkdirSync('.probe/perceptual/results', { recursive: true });
const out = `.probe/perceptual/results/groundterms-${results.hold.start.replace(/[:.]/g, '')}${SMOKE ? '-smoke' : ''}.json`;
writeFileSync(out, JSON.stringify(results, null, 1));
log(`wrote ${out}`);
