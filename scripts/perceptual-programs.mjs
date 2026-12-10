// Perceptual rendering: shader program inventory for the pre-warm task (stills lane; not timed).
// Loads the war (seed 7, ff 900), records the programs that exist when play starts, then runs a
// scripted 5-minute live tour at 8x (overview, mid, close, pans, zoom sweep) and logs every program
// created during it: time since play start, three's program name/type, a short cacheKey hash, and
// the owners (scene objects whose material currently uses that program, or "internal" for shadow
// depth / background programs three makes itself).
// Usage: BROWSER_EXE=<chromium> node scripts/perceptual-programs.mjs <season> [baseUrl=http://localhost:4197] [tourSeconds=300]
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { releaseStills, takeStills, waitForRam } from './perceptual-lanes.mjs';

const [, , season = 'summer', base = 'http://localhost:4197', tourArg = '300'] = process.argv;
const TOUR_S = Number(tourArg);
const log = (s) => process.stdout.write(`${s}\n`);

await waitForRam(Number(process.env.RAM_MIN ?? 4.5));
await takeStills('perceptual', `perceptual-programs ${season}`);
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const out = { season, tourSeconds: TOUR_S, atStart: [], created: [] };
try {
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  const t0 = Date.now();
  // EXTRA: extra query, e.g. `&warm=off` for the inventory without the in-game pre-warm.
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate${season === 'winter' ? '&season=winter' : ''}${process.env.EXTRA ?? ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 240000 });
  out.readyMs = Date.now() - t0;
  await page.waitForFunction(() => {
    const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
    return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
  }, null, { timeout: 300000 });
  out.assetsMs = Date.now() - t0;
  out.ffTick = await page.evaluate(() => { const g = window.__game; g.ctx.paused = true; return g.fastForwardTo(900); });
  log(`[${season}] fastForwardTo(900) reached tick ${out.ffTick}`);
  // WARM=1: the pre-warm of src/render/perceptual/shaderWarm.ts, reproduced page-side (the module is not
  // wired into renderer.ts yet), plus one shadow pass into a 1x1 target for the depth variants.
  if (process.env.WARM === '1') { out.warm = await page.evaluate(warmPageSide); log(`[${season}] warm: ${JSON.stringify(out.warm)}`); }
  await page.evaluate(installProgramLog);
  // The in-game warm runs once the art has settled (or 20 s): give it time before counting.
  await page.waitForTimeout(3000);
  out.extra = process.env.EXTRA ?? '';
  out.atStart = await page.evaluate(() => window.__progs.list());
  log(`[${season}] ready ${out.readyMs} ms, assets ${out.assetsMs} ms; ${out.atStart.length} programs before play`);
  await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.speed = 8; g.ctx.paused = false; window.__progs.start(); });
  await tour(page);
  out.created = await page.evaluate(() => window.__progs.created());
  out.released = await page.evaluate(() => window.__progs.released());
  out.disposed = await page.evaluate(() => window.__progs.disposed());
  log(`[${season}] ${out.created.length} programs created during the ${TOUR_S} s tour:`);
  log(`[${season}] ${out.released.length} programs released during the tour: ${out.released.map((x) => `+${x.t.toFixed(1)} s ${x.type} ${x.key}`).join('; ')}`);
  log(`[${season}] ${out.disposed.length} material disposals: ${out.disposed.slice(0, 40).map((x) => `+${x.t.toFixed(1)} s ${x.type}${x.name ? ` ${x.name}` : ''} @ ${x.owner}`).join('; ')}`);
  for (const c of out.created) log(`  +${c.t.toFixed(1)} s  ${c.type}/${c.name}  key ${c.key}  owners: ${c.owners.join('; ') || 'internal (no scene material uses it)'}  [view ${c.view}]`);
} finally {
  await browser.close().catch(() => {});
  releaseStills('perceptual');
}
mkdirSync('.probe/perceptual/results', { recursive: true });
const file = `.probe/perceptual/results/programs-${season}-${new Date().toISOString().replace(/[:.]/g, '')}.json`;
writeFileSync(file, JSON.stringify(out, null, 1));
log(`wrote ${file}`);

/** Scripted tour: fifths of the tour at overview, mid, close, slow pans, then a zoom sweep. */
async function tour(page) {
  const fifth = (TOUR_S * 1000) / 5;
  const steps = [
    ['overview', () => { const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45); }],
    ['mid', () => {
      const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; let best = null; let bn = -1;
      for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
      if (best) rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(0.7); rig.setElevation(45);
    }],
    ['close', () => { window.__game.renderer.rig.setZoom(1.75); }],
  ];
  for (const [name, fn] of steps) { await page.evaluate((v) => { window.__progs.view = v; }, name); await page.evaluate(fn); await page.waitForTimeout(fifth); }
  await page.evaluate(() => { window.__progs.view = 'pan'; window.__game.renderer.rig.setZoom(1); });
  for (let k = 0; k < fifth / 250; k++) { await page.evaluate(() => window.__game.renderer.rig.pan(40, 10)); await page.waitForTimeout(250); }
  await page.evaluate(() => { window.__progs.view = 'zoom sweep'; });
  const zooms = [0.25, 0.4, 0.7, 1, 1.4, 1.75, 2.5, 3.5, 1.75, 0.7, 0.25];
  for (const z of zooms) { await page.evaluate((v) => window.__game.renderer.rig.setZoom(v), z); await page.waitForTimeout(fifth / zooms.length); }
}

/** Page side: programs by identity; creation times relative to start(); owners via renderer.properties. */
function installProgramLog() {
  const r = window.__game.renderer; const three = r.renderer;
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(16); };
  // Owner roots (as the live probes): the first known ancestor names the owner, then the local path.
  const roots = new Map();
  const tv = r.terrainView;
  const root = (o, l) => { if (o) roots.set(o, l); };
  root(tv.group, 'ground'); root(tv.water?.mesh, 'water'); root(tv.vegetation?.group, 'vegetation'); root(tv.scatter, 'scatter'); root(tv.cover?.group, 'ground cover');
  root(tv.settlements?.group, 'settlements'); root(r.buildingArt?.group, 'buildings'); root(r.units.group, 'units'); root(r.effects.group, 'effects');
  root(r.fieldWorks.group, 'field works'); root(r.structureViews.group, 'structures'); root(r.extraViews.group, 'econ structures'); root(r.railField.group, 'rail');
  root(r.objectiveMarkers.group, 'markers'); root(r.ink, 'ink');
  const pathOf = (o) => {
    const parts = [];
    for (let p = o; p; p = p.parent) { const l = roots.get(p); if (l) { parts.unshift(`[${l}]`); break; } parts.unshift(p.name || p.type); }
    return parts.slice(0, 1).concat(parts.slice(1).slice(-3)).join('/');
  };
  const ownersOf = (prog) => {
    const owners = new Set();
    for (const s of [r.scene, r.ink, r.effects.sys.pass?.halfScene, r.effects.sys.pass?.fullScene]) {
      s?.traverse((o) => {
        for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
          if (three.properties.get(m)?.currentProgram === prog) owners.add(`${pathOf(o)} (${m.type}${m.name ? ` ${m.name}` : ''})`);
        }
      });
    }
    return [...owners].slice(0, 4);
  };
  // fullKey: three's program cache key (parameters joined by ','), kept for the key diff of a burst.
  const describe = (p) => ({ name: p.name ?? '', type: p.type ?? '', key: hash(String(p.cacheKey ?? '')), fullKey: String(p.cacheKey ?? '').slice(0, 20000) });
  const known = new Set(three.info.programs ?? []);
  const created = [];
  const released = [];
  const disposed = [];
  // Material disposals with the owner path last seen for the material (names the release/relink cycles).
  const lastOwner = new WeakMap();
  const noteOwners = () => r.scene.traverse((o) => { for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) lastOwner.set(m, pathOf(o)); });
  const anyMat = (() => { let m = null; r.scene.traverse((o) => { if (!m && o.material && !Array.isArray(o.material)) m = o.material; }); return m; })();
  if (anyMat) {
    let proto = Object.getPrototypeOf(anyMat);
    while (proto && !Object.prototype.hasOwnProperty.call(proto, 'dispose')) proto = Object.getPrototypeOf(proto);
    if (proto) {
      const orig = proto.dispose;
      proto.dispose = function (...a) {
        if (watching) disposed.push({ t: (performance.now() - t0) / 1000, type: this.type, name: this.name ?? '', owner: lastOwner.get(this) ?? '(never seen in the scene)', view: window.__progs.view });
        return orig.apply(this, a);
      };
    }
  }
  let ownerTick = 0;
  let t0 = performance.now();
  let watching = false;
  const tick = () => {
    if (watching) {
      const now = new Set(three.info.programs ?? []);
      for (const p of now) {
        if (known.has(p)) continue;
        known.add(p);
        created.push({ t: (performance.now() - t0) / 1000, ...describe(p), owners: ownersOf(p), view: window.__progs.view });
      }
      for (const p of [...known]) if (!now.has(p)) { known.delete(p); released.push({ t: (performance.now() - t0) / 1000, ...describe(p), view: window.__progs.view }); }
      if (++ownerTick % 30 === 0) noteOwners();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__progs = {
    view: 'start',
    list: () => [...known].map((p) => ({ ...describe(p), owners: ownersOf(p) })),
    start: () => { t0 = performance.now(); watching = true; },
    created: () => created,
    released: () => released,
    disposed: () => disposed,
  };
}

/** Page side, mirrors ShaderWarm.run: compileAsync of the scene set off-screen and of the ink on the canvas. */
async function warmPageSide() {
  const r = window.__game.renderer; const three = r.renderer; const T = Object.getPrototypeOf(three.getRenderTarget() ?? {}).constructor;
  const t0 = performance.now(); const before = three.info.programs.length;
  const prev = three.getRenderTarget();
  const target = new (r.pipeline.scene?.constructor ?? T)(1, 1, { type: 1016 }); // HalfFloatType
  three.setRenderTarget(target);
  const jobs = [r.scene, r.effects.sys.pass?.halfScene, r.effects.sys.pass?.fullScene].filter(Boolean).map((s) => three.compileAsync(s, r.rig.camera));
  three.setRenderTarget(null);
  jobs.push(three.compileAsync(r.ink, r.rig.camera));
  three.setRenderTarget(prev);
  await Promise.all(jobs);
  const tCompile = performance.now() - t0;
  // Shadow-depth variants: one shadow pass of the visible scene into a 1x1 target; the real map re-renders next frame.
  three.setRenderTarget(target);
  three.shadowMap.needsUpdate = true;
  three.render(r.scene, r.rig.camera);
  three.shadowMap.needsUpdate = true;
  three.setRenderTarget(prev);
  target.dispose();
  return { programsBefore: before, programsAfter: three.info.programs.length, compileMs: tCompile, totalMs: performance.now() - t0 };
}
