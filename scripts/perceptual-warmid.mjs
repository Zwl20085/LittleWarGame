// Perceptual rendering: same-page identity of the shader pre-warm (lead 04:50Z, option b). Two loads
// of the same page no longer give the same frame, so the proof stays inside ONE page: ?warm=off, frozen
// (paused) battle, camera fixed; capture A, capture B (control: is the frozen frame static?), run the
// real ShaderWarm.run page-side with every argument the game passes, capture C. B == C proves the warm
// leaves nothing behind (visibility, culling, render target, shadow state). Stills lane, one page.
// Usage: BROWSER_EXE=<chromium> node scripts/perceptual-warmid.mjs [url=http://localhost:4197] [ff=900]
import { freezeClocks } from './perceptual-freeze.mjs';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { releaseStills, takeStills, waitForRam } from './perceptual-lanes.mjs';

const [, , base = 'http://localhost:4197', ffArg = '900'] = process.argv;
const log = (s) => process.stdout.write(`${s}\n`);
const dir = '.probe/perceptual/frames';
mkdirSync(dir, { recursive: true });

await waitForRam(6);
await takeStills('perceptual', 'perceptual-warmid same-page identity');
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate&warm=off`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 240000 });
  await page.waitForFunction(() => {
    const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
    return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
  }, null, { timeout: 300000 });
  const tick = await page.evaluate(async (s) => { const g = window.__game; g.ctx.paused = true; return g.fastForwardTo(s); }, Number(ffArg));
  await page.evaluate(() => {
    const g = window.__game; g.ctx.hudHidden = true; const w = g.match.world; const rig = g.renderer.rig; let best = null; let bn = -1;
    for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
    if (best) rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(0.7); rig.setElevation(45);
  });
  // Pin AFTER the camera is placed (vegetation rebuilds from the exact view on the pin), then render on.
  // Rig ease settles (and fx shake decays) before the pin: 1.5 s of frames (shadow bisect 06:20Z).
  await page.waitForTimeout(1500);
  log(`pins: ${(await page.evaluate(freezeClocks, 0)).join(', ')}`);
  const settle = () => page.evaluate(() => new Promise((res) => { let k = 0; const f = () => (++k >= 90 ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }));
  const shot = async (name) => {
    await settle();
    const buf = await page.screenshot({ type: 'png' });
    const file = `${dir}/warmid-${name}.png`;
    writeFileSync(file, buf);
    const h = createHash('sha256').update(buf).digest('hex');
    log(`${name}: sha256 ${h} (${file})`);
    return h;
  };
  log(`fastForwardTo(${ffArg}) reached tick ${tick}; paused; mid view`);
  await settle(); await settle();
  const a = await shot('A');
  const b = await shot('B-control');
  const report = await page.evaluate(async () => {
    const r = window.__game.renderer; const w = r.shaderWarm; const fx = r.effects.sys.pass;
    w.enabled = true; w.done = false;
    const res = await w.run(r.renderer, r.rig.camera, fx ? [r.scene, fx.halfScene, fx.fullScene] : [r.scene], [r.ink], r.scene, r.fireLights?.count ? [r.fireLights.group] : []);
    return res;
  });
  log(`warm ran page-side: ${JSON.stringify(report)}`);
  const c = await shot('C-after-warm');
  log(`A == B (frozen frame static, control): ${a === b}; B == C (warm leaves no trace): ${b === c}`);
} finally {
  await browser.close().catch(() => {});
  releaseStills('perceptual');
}
