// 5.0 Phase 1a: renderer cost on one frozen moment of the war, so the camera / LOD change is
// measured without the running simulation's spread (snapshot apply, unit churn). Fast-forwards,
// pauses, then for each view times N frames of renderer.frame and its main parts.
// Also the GPU time of each frame (EXT_disjoint_timer_query_webgl2, all passes), when exposed.
// Usage (static build served as for perf-browser.mjs; DIET=off / POST=off for the "before"):
//   PERF_URL=http://localhost:4174 BROWSER_EXE=<chrome> node scripts/perf-paused.mjs [seed=7] [ff=900] [frames=600]
import { chromium } from 'playwright-core';

const [, , seedArg = '7', ffArg = '900', framesArg = '600'] = process.argv;
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
// VIEWPORT=WxH (default 1600x900), e.g. VIEWPORT=2560x1440 for the reference resolution.
const [vpW, vpH] = (process.env.VIEWPORT ?? '1600x900').split('x').map(Number);
const page = await browser.newPage({ viewport: { width: vpW, height: vpH }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// Which ground layer set actually loaded (photo or procedural), for the GROUNDTEX A/B.
const groundAlbedo = [];
page.on('response', (r) => { if (r.ok() && r.url().includes('ground_albedo')) groundAlbedo.push(new URL(r.url()).pathname); });
const base = process.env.PERF_URL ?? 'http://localhost:5173';
const diet = process.env.DIET ? `&diet=${process.env.DIET}` : '';
// POST=off disables the 5.0 Phase 1 frame pipeline and light (`?post=off`).
const post = process.env.POST ? `&post=${process.env.POST}` : '';
// GROUND=off restores the 4.x ground (`?ground=off`) for the 5.0 ground A/B.
const ground = process.env.GROUND ? `&ground=${process.env.GROUND}` : '';
// GROUNDTEX=proc uses the procedural ground layers (`?groundtex=proc`), for the photographic A/B.
const groundtex = process.env.GROUNDTEX ? `&groundtex=${process.env.GROUNDTEX}` : '';
// UNITS=old keeps the 4.x procedural units (`?units=old`) for the 5.0 Phase 4 unit A/B.
const units = (process.env.UNITS ? `&units=${process.env.UNITS}` : '') + (process.env.UNITLIFE ? `&unitlife=${process.env.UNITLIFE}` : '');
// UNITLIFE=short: corpses and wrecks keep their 4.x lives (25 s / 75 s) to separate the cost of the longer ones.
// UNITS_AB=N (5.0 Phase 4): per view, N alternating old / new unit measurements in the same session
// (the units are switched at runtime on the frozen frame; frames/2 each), then the mean difference.
// BUILDINGS=old keeps the 4.x buildings (`?buildings=old`); BUILDINGS_AB=N (5.0 Phase 5) is the
// same-session A/B for the authored buildings (switched at runtime like the units).
const buildings = process.env.BUILDINGS ? `&buildings=${process.env.BUILDINGS}` : '';
// RUINS=0.3 (5.0 Phase 5, stage 3): that share of buildings starts ruined (`?bruins=`), a ruin-heavy town.
const ruinsQ = process.env.RUINS ? `&bruins=${process.env.RUINS}` : '';
// WATER=old keeps the 4.x rivers and bridges (`?water=old`); WATER_AB=N (5.0 water) is the
// same-session A/B of the river sheet, shore term and authored bridges (`terrainView.water.setEnabled`).
const water = process.env.WATER ? `&water=${process.env.WATER}` : '';
// TRAINS=old / FORTS=old keep the 4.x trains and track (`?trains=old`) / fortifications and economy
// structures (`?forts=old`); TRAINS_AB=N / FORTS_AB=N (5.0 trains and fortifications) are their
// same-session A/B (`railField.setArtEnabled`, `structureViews` / `extraViews.setArtEnabled`).
const trainsQ = (process.env.TRAINS ? `&trains=${process.env.TRAINS}` : '') + (process.env.FORTS ? `&forts=${process.env.FORTS}` : '');
// VEG=old keeps the 4.x trees, edge shrubs and hedges (`?veg=old`); VEG_AB=N (5.0 vegetation) is the
// same-session A/B (`terrainView.vegetation.setEnabled`); FOREST=1 adds the densest forest at the mid
// and close zoom (`forest-mid`, `forest-close`, the vegetation worst case).
const vegQ = (process.env.VEG ? `&veg=${process.env.VEG}` : '') + (process.env.SEASON ? `&season=${process.env.SEASON}` : '');
// CHIMNEYS=off drops the 5.0 house chimney smoke (`?chimneys=off`); CHIMNEYS_AB=N is its same-session A/B
// (`effects.chimneys.enabled` switched at runtime; the smoke is pre-warmed, so it shows on the paused frame).
const chimneysQ = process.env.CHIMNEYS ? `&chimneys=${process.env.CHIMNEYS}` : '';
const AB_WHAT = process.env.PROPS_AB ? 'props' : process.env.CHIMNEYS_AB ? 'chimneys' : process.env.VEG_AB ? 'veg' : process.env.WATER_AB ? 'water' : process.env.BUILDINGS_AB ? 'buildings' : process.env.TRAINS_AB ? 'trains' : process.env.FORTS_AB ? 'forts' : 'units';
const AB_REPS = Number(process.env.PROPS_AB ?? process.env.CHIMNEYS_AB ?? process.env.VEG_AB ?? process.env.WATER_AB ?? process.env.BUILDINGS_AB ?? process.env.TRAINS_AB ?? process.env.FORTS_AB ?? process.env.UNITS_AB ?? 0);
// External fonts can stall the load event: blocked; wait for the DOM only.
await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
await page.goto(`${base}/?quick&map=gen&seed=${seedArg}&spectate${diet}${post}${ground}${groundtex}${units}${buildings}${water}${trainsQ}${vegQ}${ruinsQ}${chimneysQ}`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 120000 });
// 5.0 Phase 4: authored unit assets load in the background; measure only once they are in.
await page.waitForFunction(() => { const a = window.__game.renderer.units.art; return !a || a.loaded; }, null, { timeout: 120000 });
// 5.0 Phase 5: same for the authored buildings.
await page.waitForFunction(() => { const a = window.__game.renderer.buildingArt; return !a || a.loaded; }, null, { timeout: 120000 });
// 5.0 water: the authored bridges load in the background too.
await page.waitForFunction(() => { const b = window.__game.renderer.terrainView.water?.bridges; return !b || b.loaded || b.failed; }, null, { timeout: 120000 });
// 5.0 trains and fortifications: the consist and the structure assets load in the background.
await page.waitForFunction(() => { const r = window.__game.renderer; const a = r.railField.art; const f = r.structureViews.art; return (!a || a.loaded || a.failed) && (!f || f.loaded); }, null, { timeout: 120000 });
// 5.0 vegetation: assets, impostor bake and placement finish in the background.
await page.waitForFunction(() => { const v = window.__game.renderer.terrainView.vegetation; return !v || v.loaded; }, null, { timeout: 120000 });
// VEG_SNOWAT=1: seat the 5.0 vegetation in the ground's winter snow (vegetationArt.setSnowAt) before
// the renderer wires it itself.
if (process.env.VEG_SNOWAT === '1') await page.evaluate(() => { const tv = window.__game.renderer.terrainView; if (tv.snow?.winter) tv.vegetation?.setSnowAt((x, z) => tv.snowAt(x, z)); });
await page.evaluate(([s]) => window.__game.fastForward(s, 900000), [Number(ffArg)]);
await page.waitForTimeout(500);
await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.paused = true; });
// CHIMNEYS_TARGET=pass|main|auto: where the chimney smoke layer is drawn (fxSystem.ts SmokeLayer.target).
if (process.env.CHIMNEYS_TARGET) await page.evaluate((t) => { window.__game.renderer.effects.chimneys.layer.target = t; }, process.env.CHIMNEYS_TARGET);
// CALM=1: no battle effects on the paused frame (projectiles and effect particles cleared), so the
// half-res effects pass is on only if the measured feature switches it on (chimney smoke A/B).
if (process.env.CALM === '1') await page.evaluate(() => { const g = window.__game; const s = g.renderer.effects.sys; g.match.world.projectiles.length = 0; for (const p of [s.smoke, s.fire, s.streak]) p.clear(); s.trails.clear(); g.renderer.effects.streams.clear(); });
// Browser and GPU of this run (RULES amendment 6: log them with every result).
console.log('browser ' + browser.version() + ' | ' + await page.evaluate(() => { const gl = document.createElement('canvas').getContext('webgl2'); const e = gl && gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'renderer unknown'; }));
console.log(`ground textures: ${groundAlbedo.join(', ') || 'none'} (GROUNDTEX ${process.env.GROUNDTEX ?? 'default'})`);

const VIEWS = {
  overview: () => { const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45); },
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
  start: () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const c = w.cityOf(0);
    rig.lookAt(c.hq.x * 0.45 + c.vanguard[1].x * 0.55, c.hq.z * 0.45 + c.vanguard[1].z * 0.55);
    rig.faceHeading((c.forwardDeg * Math.PI) / 180, true);
    rig.setZoom(1); rig.setElevation(45);
  },
};

// TOWN=1 (5.0 Phase 5): also the biggest town at the mid and close zoom (the building worst case);
// VIEWS=a,b keeps only those views.
if (process.env.TOWN === '1') {
  // Page functions are serialised: no closures, so the zoom is written out in each.
  VIEWS['town-mid'] = () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const t = [...w.objectives].filter((o) => o.kind !== 'point').sort((a, b) => b.radius - a.radius)[0];
    rig.lookAt(t.pos.x, t.pos.z); rig.setZoom(0.7); rig.setElevation(45);
  };
  VIEWS['town-close'] = () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const t = [...w.objectives].filter((o) => o.kind !== 'point').sort((a, b) => b.radius - a.radius)[0];
    rig.lookAt(t.pos.x, t.pos.z); rig.setZoom(1.75); rig.setElevation(45);
  };
}
if (process.env.FOREST === '1') {
  // The point with the most forest within 150 m (sampled every 50 m).
  const forestAt = () => {
    const t = window.__game.match.world.terrain; let best = { x: t.width / 2, z: t.depth / 2 }; let bn = -1;
    for (let z = 150; z < t.depth - 150; z += 50) for (let x = 150; x < t.width - 150; x += 50) {
      let n = 0; for (let dz = -150; dz <= 150; dz += 30) for (let dx = -150; dx <= 150; dx += 30) if (t.groundAt(x + dx, z + dz) === 2) n++;
      if (n > bn) { bn = n; best = { x, z }; }
    }
    window.__forestSpot = best; return best;
  };
  VIEWS['forest-mid'] = new Function(`const p = (${forestAt.toString()})(); const rig = window.__game.renderer.rig; rig.lookAt(p.x, p.z); rig.setZoom(0.7); rig.setElevation(45);`);
  VIEWS['forest-close'] = new Function(`const p = (${forestAt.toString()})(); const rig = window.__game.renderer.rig; rig.lookAt(p.x, p.z); rig.setZoom(1.75); rig.setElevation(45);`);
}
// WATER_AB (or RIVER=1): a river crossing (the first road bridge) at the mid and close zoom.
if (process.env.WATER_AB || process.env.RIVER === '1') {
  VIEWS['river-mid'] = () => {
    const g = window.__game; const t = g.match.world.terrain; const rig = g.renderer.rig;
    const b = t.bridges.find((o) => o.kind !== 'pontoon') ?? t.bridges[0];
    rig.lookAt(b.x, b.z); rig.setZoom(0.7); rig.setElevation(45);
  };
  VIEWS['river-close'] = () => {
    const g = window.__game; const t = g.match.world.terrain; const rig = g.renderer.rig;
    const b = t.bridges.find((o) => o.kind !== 'pontoon') ?? t.bridges[0];
    rig.lookAt(b.x, b.z); rig.setZoom(1.75); rig.setElevation(45);
  };
}
// TRAINS_AB / FORTS_AB (or RAIL=1 / FORT=1): a running train (else the middle of the first line) and
// the densest cluster of fortifications and economy structures, at the close zoom.
if (process.env.TRAINS_AB || process.env.RAIL === '1') {
  VIEWS['rail-close'] = () => {
    const g = window.__game; const st = g.match.world.transport; const rig = g.renderer.rig;
    const t = st.trains.find((o) => o.state === 'running') ?? st.trains[0];
    const l = st.lines[0]; const p = t ? t.pos : l.pts[Math.floor(l.pts.length / 2)];
    rig.lookAt(p.x, p.z); rig.setZoom(1.75); rig.setElevation(45);
  };
}
if (process.env.FORTS_AB || process.env.FORT === '1') {
  VIEWS['fort-close'] = () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const all = [...w.forts.filter((f) => f.kind === 'pillbox' || f.kind === 'bunker'), ...(w.econ ?? [])];
    let best = all[0]; let bn = -1;
    for (const a of all) { let n = 0; for (const b of all) if (Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z) < 150) n++; if (n > bn) { bn = n; best = a; } }
    rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(1.75); rig.setElevation(45);
  };
  // fort-damaged: the densest cluster of every fortification kind, each complete one there set to
  // damaged or heavily damaged in turn (hp 50 % / 20 %), so the damage parts are in view.
  VIEWS['fort-damaged'] = () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const all = w.forts.filter((f) => f.progress >= 1 && !f.ruined);
    if (!all.length) return;
    let best = all[0]; let bn = -1;
    for (const a of all) { let n = 0; for (const b of all) if (Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z) < 150) n++; if (n > bn) { bn = n; best = a; } }
    all.filter((f) => Math.hypot(f.pos.x - best.pos.x, f.pos.z - best.pos.z) < 150).forEach((f, i) => { f.hp = f.maxHp * (i % 2 ? 0.2 : 0.5); });
    rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(1.75); rig.setElevation(45);
  };
}
const onlyViews = process.env.VIEWS ? process.env.VIEWS.split(',') : null;
for (const [name, setup] of Object.entries(VIEWS)) {
  if (onlyViews && !onlyViews.includes(name)) continue;
  await page.evaluate(setup);
  await page.waitForTimeout(1500);
  const units = AB_WHAT === 'buildings' ? `${process.env.UNITS ?? 'new'} buildings ${process.env.BUILDINGS ?? 'new'}` : AB_WHAT === 'water' ? `${process.env.UNITS ?? 'new'} water ab` : `${process.env.UNITS ?? 'new'} water ${process.env.WATER ?? 'new'}`;
  const toggle = AB_WHAT === 'props' ? setProps : AB_WHAT === 'chimneys' ? setChimneys : AB_WHAT === 'veg' ? setVeg : AB_WHAT === 'buildings' ? setBuildings : AB_WHAT === 'water' ? setWater : AB_WHAT === 'trains' ? setTrains : AB_WHAT === 'forts' ? setForts : setUnits;
  if (AB_REPS > 0) {
    // Same-session A/B on the frozen frame: old and new units (or buildings) alternate ABBA, N frames each.
    const acc = { old: [], new: [] };
    // Warm-up: both paths drawn once (programs compiled, batches grown) before anything is kept.
    for (const mode of ['old', 'new']) { await page.evaluate(toggle, mode); await measure(60); }
    for (let rep = 0; rep < AB_REPS; rep++) {
      for (const mode of rep % 2 === 0 ? ['old', 'new'] : ['new', 'old']) {
        await page.evaluate(toggle, mode);
        await page.waitForTimeout(400);
        const o = await measure(Math.round(Number(framesArg) / 2));
        acc[mode].push(o);
        report(name, o, mode);
      }
    }
    const mean = (list, k) => list.reduce((x, o) => x + o[k], 0) / list.length;
    const f = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
    // Appended fields (the mean fields above are unchanged): quantiles of every GPU frame of a mode, pooled over its segments.
    const pooled = (list, q) => { const a = list.flatMap((o) => o.gpuSamples).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : 0; };
    console.log(`[${name}] ${AB_WHAT} A/B x${AB_REPS} new - old | GPU ${f(mean(acc.new, 'gpu') - mean(acc.old, 'gpu'))} ms | renderer.frame ${f(mean(acc.new, 'frame') - mean(acc.old, 'frame'))} ms | units.sync ${f(mean(acc.new, 'units') - mean(acc.old, 'units'))} | gl.render ${f(mean(acc.new, 'gl') - mean(acc.old, 'gl'))} | calls ${f(mean(acc.new, 'calls') - mean(acc.old, 'calls'))} | GPU median ${f(pooled(acc.new, 0.5) - pooled(acc.old, 0.5))} ms | GPU p95 ${f(pooled(acc.new, 0.95) - pooled(acc.old, 0.95))} ms`);
    continue;
  }
  report(name, await measure(Number(framesArg)), units);
}

/** Switch the authored units off (old procedural path) or back on, at runtime. */
function setUnits(mode) {
  const u = window.__game.renderer.units;
  window.__unitArt = window.__unitArt ?? u.art;
  const art = window.__unitArt;
  if (!art) return;
  u.art = mode === 'old' ? null : art;
  art.group.visible = mode !== 'old';
}

/** Switch the authored town props off (4.x props shown again) or back on, at runtime. */
function setProps(mode) {
  const a = window.__game.renderer.buildingArt;
  if (a) a.setPropsEnabled(mode !== 'old');
}

/** Switch the authored buildings off (4.x settlements shown again) or back on, at runtime. */
/** Switch the 5.0 trains and track off (4.x ones shown) or back on, at runtime. */
function setTrains(mode) {
  window.__game.renderer.railField.setArtEnabled(mode !== 'old');
}

/** Switch the 5.0 fortifications and economy structures off or back on, at runtime. */
function setForts(mode) {
  const r = window.__game.renderer;
  r.structureViews.setArtEnabled(mode !== 'old');
  r.extraViews.setArtEnabled(mode !== 'old');
}

/** Switch the 5.0 house chimney smoke off or back on, at runtime (A/B `old` = off). */
function setChimneys(mode) {
  window.__game.renderer.effects.chimneys.enabled = mode !== 'old';
}

/** Switch the 5.0 vegetation off (4.x trees, shrubs, hedges shown again) or back on, at runtime. */
function setVeg(mode) {
  const v = window.__game.renderer.terrainView.vegetation;
  if (v) v.setEnabled(mode !== 'old');
}

function setBuildings(mode) {
  const a = window.__game.renderer.buildingArt;
  if (a) a.setEnabled(mode !== 'old');
}

/** Switch the 5.0 water (river sheet, shore term, authored bridges) off (4.x) or on, at runtime. */
function setWater(mode) {
  const w = window.__game.renderer.terrainView.water;
  if (w && w.setEnabled) w.setEnabled(mode !== 'old');
}

function report(name, out, units) {
  const f = (x) => x.toFixed(2);
  console.log(`[${name}] ${vpW}x${vpH} diet ${process.env.DIET ?? 'on'} post ${process.env.POST ?? 'on'} ground ${process.env.GROUND ?? 'on'} units ${units} | GPU avg ${f(out.gpu)} p95 ${f(out.gpuP95)} (n ${out.gpuN}) | frames ${out.n} | renderer.frame avg ${f(out.frame)} p95 ${f(out.p95)} | gl.render ${f(out.gl)} | units.sync ${f(out.units)} | buildings ${f(out.bart)} | veg ${f(out.veg)} | counters ${f(out.counters)} labels ${f(out.labels)} (sum ${f(out.counters + out.labels)}) | calls ${out.calls.toFixed(0)}`);
}

async function measure(frames) {
  return page.evaluate(async (n) => {
    const r = window.__game.renderer;
    const b = { frame: [], gl: [], counters: [], labels: [], units: [], bart: [], veg: [] };
    const wrap = (obj, key, arr) => { const o = obj[key]; obj[key] = function (...a) { const t = performance.now(); const res = o.apply(this, a); arr.push(performance.now() - t); return res; }; return () => { obj[key] = o; }; };
    const glArr = [];
    const undo = [wrap(r, 'frame', b.frame), wrap(r.renderer, 'render', glArr), wrap(r.counters, 'draw', b.counters), wrap(r.labels, 'draw', b.labels), wrap(r.units, 'sync', b.units)];
    // 5.0 Phase 5: the authored buildings' per-frame work (damage, levels, instance rebuilds).
    if (r.buildingArt) undo.push(wrap(r.buildingArt, 'frame', b.bart));
    // 5.0 vegetation: its per-frame work (explosions, level rebuild on a camera move).
    if (r.terrainView.vegetation) undo.push(wrap(r.terrainView.vegetation, 'frame', b.veg));
    const info = r.renderer.info; info.autoReset = false; const calls = [];
    const gl = r.renderer.getContext();
    const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const gpu = []; const pending = [];
    const poll = () => {
      while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = pending.shift();
        if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
      }
    };
    const of = r.frame; r.frame = function (...a) {
      info.reset(); const k = glArr.length;
      let q = null;
      if (tq) { poll(); q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); }
      const res = of.apply(this, a);
      if (q) { gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(q); }
      b.gl.push(glArr.slice(k).reduce((x, y) => x + y, 0)); calls.push(info.render.calls); return res;
    };
    for (let k = 0; k < n; k++) await new Promise((res) => requestAnimationFrame(res));
    for (let k = 0; k < 10 && pending.length; k++) { await new Promise((res) => requestAnimationFrame(res)); if (tq) poll(); }
    r.frame = of; info.autoReset = true;
    for (const u of undo.reverse()) u();
    const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
    const p95 = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(0.95 * s.length))] ?? 0; };
    return { frame: avg(b.frame), p95: p95(b.frame), gl: avg(b.gl), units: avg(b.units), bart: avg(b.bart), veg: avg(b.veg), counters: avg(b.counters), labels: avg(b.labels), calls: avg(calls), n: b.frame.length, gpu: avg(gpu), gpuP95: p95(gpu), gpuN: gpu.length, gpuSamples: gpu };
  }, frames);
}
if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
