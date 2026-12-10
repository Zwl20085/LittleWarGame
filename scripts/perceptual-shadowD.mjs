// Perceptual rendering: cost of option (D), the auto step to the shadowless quality tier that keeps the
// shadow-map lookups in every program but stops the shadow pass and sets the sun's shadow intensity to 0
// (no relink), against shadows truly off (programs without the lookups). One timing hold, one page,
// uncapped, seed 7, fastForwardTo(900), paused frame with freezeClocks, quality forced to tier 2.
// Per view (mid, overview): A B A B A B A B A whole-frame GPU segments, A = truly off, B = (D);
// B - mean(neighbouring A) per pair, verdict per AMENDMENT 8b, plus (D)'s cost as % of the tier-2 frame.
// Usage: BROWSER_EXE=<chromium> PERF_URL=<preview> node scripts/perceptual-shadowD.mjs <ticket> (SMOKE=1: stills, short)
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
if (SMOKE) { await waitForRam(6); await takeStills('perceptual', 'perceptual-shadowD smoke'); }
else for (;;) {
  gpuStart = await takeTiming(ticket, 'perceptual (hitch owner) option D vs shadows off at tier 2: load + ff 900 + ABAB mid/overview, <= 12 min');
  if (gpuStart !== null) { if (freeRamGb() >= 6) break; releaseTiming(ticket, false); await waitForRam(6); continue; }
  releaseTiming(ticket, true);
  ticket = queueTicket('perceptual', 'option D cost (requeued: GPU busy above limit)');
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

/** Page side: [_, true] = (D) suppressed shadows; [_, false] = shadows truly off. Both at tier 2. */
function toggle([, on]) {
  const R = window.__game.renderer; const three = R.renderer; const sun = R.sun;
  const was = three.shadowMap.enabled;
  if (on) { three.shadowMap.enabled = true; sun.castShadow = true; R.shadowSuppress.suppress(sun); }
  else { R.shadowSuppress.restore(sun, three.shadowMap); three.shadowMap.enabled = false; sun.castShadow = false; }
  if (was !== three.shadowMap.enabled) R.scene.traverse((o) => { for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) m.needsUpdate = true; });
}

/** Page side: ground facts. Screen share of ground depth via a one-off ID render is avoided: use draw stats. */
function facts() {
  const r = window.__game.renderer; const ground = r.terrainView.group.children[0];
  let tris = 0; let verts = 0; let meshes = 0; let visible = 0; const mats = new Set();
  ground.traverse((o) => { if (!o.isMesh) return; meshes++; if (o.visible) visible++; const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3; verts += g.attributes.position.count; for (const m of Array.isArray(o.material) ? o.material : [o.material]) mats.add(m.type); });
  return { meshes, visible, triangles: tris, vertices: verts, materials: [...mats], ppm: r.pixelsPerMetre() };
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
  // Tier 2 as the auto governor reaches it (everything but the shadow state, which the toggle sets).
  await page.evaluate(() => { const R = window.__game.renderer; R.quality.level = 2; R.applyQuality(false); });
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
    const v = { toggles: {} };
    const list = ['D'];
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
      log(`[${name}] ${t.padEnd(6)} GPU median, (D) minus truly off: pairs ${d.map((x) => x.toFixed(2)).join(', ')} | mean ${m.toFixed(2)} SD ${sd.toFixed(2)} -> ${real ? 'REAL' : 'not measurable'} | truly-off median ${(a.reduce((x, s) => x + s.med, 0) / a.length).toFixed(2)} ms -> (D) costs ${(100 * m / (a.reduce((x, s) => x + s.med, 0) / a.length)).toFixed(1)} % of the tier-2 frame | ${clock.toFixed(0)} MHz ${temp.toFixed(0)} C | timed n ${segs.map((x) => x.n).join('/')} blocked ${segs.map((x) => x.blocked).join('/')} | disjoint ${segs.reduce((x, s) => x + s.disjoint, 0)} | foreign segs ${segs.filter((s) => s.foreign).length}`);
    }
    // Picture check: (D) must look exactly like shadows truly off (shadowIntensity 0 -> mix( 1.0, shadow, 0 ) = 1).
    // Also at dusk (long shadows): the day cycle is driven at a fixed late match time for these shots.
    for (const dusk of [false, true]) {
      await page.evaluate((d) => { const R = window.__game.renderer; R.day.__orig ??= R.day.update.bind(R.day); R.day.update = d ? () => R.day.__orig(2990) : R.day.__orig; }, dusk);
      for (const [label, on] of [['off', false], ['D', true]]) {
        await page.evaluate(toggle, ['D', on]); await frames(30);
        await page.screenshot({ path: `.probe/perceptual/frames/shadowD-${name}${dusk ? '-dusk' : ''}-${label}.png` });
      }
    }
    await page.evaluate(() => { const R = window.__game.renderer; if (R.day.__orig) R.day.update = R.day.__orig; });
    await page.evaluate(toggle, ['D', false]);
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
const out = `.probe/perceptual/results/shadowD-${results.hold.start.replace(/[:.]/g, '')}${SMOKE ? '-smoke' : ''}.json`;
writeFileSync(out, JSON.stringify(results, null, 1));
log(`wrote ${out}`);
