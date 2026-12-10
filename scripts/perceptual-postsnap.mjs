// Perceptual rendering: attribution of the post-snapshot frame (stills lane; attribution, not timing).
// One page with `?perf` (units sync sub-marks), seed 7, ff 900, settled 20 s live at 8x, then mid and
// overview at 8x: per-frame metrics from perceptual-snapprobe.mjs, post-snapshot frames vs the rest.
// Usage: BROWSER_EXE=<chromium> node scripts/perceptual-postsnap.mjs <season> [baseUrl=http://localhost:4197] [frames=600]
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { installSnapProbe } from './perceptual-snapprobe.mjs';
import { releaseStills, takeStills, waitForRam } from './perceptual-lanes.mjs';

const [, , season = 'summer', base = 'http://localhost:4197', framesArg = '600'] = process.argv;
const FRAMES = Number(framesArg);
const log = (s) => process.stdout.write(`${s}\n`);

await waitForRam(Number(process.env.RAM_MIN ?? 4.5));
await takeStills('perceptual', `perceptual-postsnap ${season}`);
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
const out = { season, frames: FRAMES, views: {} };
try {
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate&perf${season === 'winter' ? '&season=winter' : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 240000 });
  await page.waitForFunction(() => {
    const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
    return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
  }, null, { timeout: 300000 });
  out.ffTick = await page.evaluate(() => { const g = window.__game; g.ctx.paused = true; return g.fastForwardTo(900); });
  log(`[${season}] fastForwardTo(900) reached tick ${out.ffTick}`);
  out.unitMarks = await page.evaluate(() => !!window.__unitMarks);
  await page.evaluate(installSnapProbe);
  await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.speed = 8; g.ctx.paused = false; });
  await page.waitForTimeout(20000);
  const views = {
    mid: () => {
      const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; let best = null; let bn = -1;
      for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
      if (best) rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(0.7); rig.setElevation(45);
    },
    overview: () => { const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45); },
  };
  for (const [name, setup] of Object.entries(views)) {
    await page.evaluate(setup);
    await page.waitForTimeout(1500);
    const o = await page.evaluate((n) => window.__snap.measure(n), FRAMES);
    out.views[name] = o;
    log(`\n[${season} ${name} 8x] ${o.n} frames: post-snapshot ${o.counts['post-snapshot frame']}, other ${o.counts['other frames']} (unit sub-marks ${out.unitMarks ? 'on' : 'OFF'})`);
    const cols = ['post-snapshot frame', 'other frames', 'since 1', 'since 2', 'since 3', 'since 4+'];
    log(`  ${'metric (mean per frame)'.padEnd(34)} ${['post-snap', 'other', '+1', '+2', '+3', '+4..'].map((c) => c.padStart(11)).join('')}`);
    const rows = Object.entries(o.table).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [k, v] of rows) log(`  ${k.padEnd(34)} ${cols.map((c) => (v[c] ?? 0).toFixed(2).padStart(11)).join('')}`);
    log(`  frames per bucket: ${cols.map((c) => `${c} ${o.counts[c]}`).join(', ')}`);
    log(`  top upload owners, post-snapshot frames (KB/frame, attribute versions, clamped to buffer size): ${o.topOwnersPost.map(([k, v]) => `${k} ${v.toFixed(0)}`).join('; ')}`);
    log(`  top upload owners, other frames: ${o.topOwnersOther.map(([k, v]) => `${k} ${v.toFixed(0)}`).join('; ')}`);
  }
} finally {
  await browser.close().catch(() => {});
  releaseStills('perceptual');
}
mkdirSync('.probe/perceptual/results', { recursive: true });
const file = `.probe/perceptual/results/postsnap-${season}-${new Date().toISOString().replace(/[:.]/g, '')}.json`;
writeFileSync(file, JSON.stringify(out, null, 1));
log(`wrote ${file}`);
