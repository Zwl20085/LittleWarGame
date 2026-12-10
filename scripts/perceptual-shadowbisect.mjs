// Perceptual rendering: why do shadow outlines move in a PAUSED battle frame (lead 06:10Z)? One page,
// stills lane. Paused at fastForwardTo(900), mid view, HUD hidden, >= 0.5 s settle (fx: shake decays
// on wall time). Conditions: none (all pins released), each pin alone, all pins. Per condition, captures
// at +2, +30, +90, +300 frames, each with the sun, shadow camera, rig shake and camera state logged;
// pixel diffs between consecutive captures are computed afterwards (frames written as PNG).
// Usage: BROWSER_EXE=<chromium> node scripts/perceptual-shadowbisect.mjs [url=http://localhost:4197]
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { releaseStills, takeStills, waitForRam } from './perceptual-lanes.mjs';

const [, , base = 'http://localhost:4197'] = process.argv;
const log = (s) => process.stdout.write(`${s}\n`);
const dir = '.probe/perceptual/frames/shadowbisect';
mkdirSync(dir, { recursive: true });

/** Page side: apply exactly the named pins (others released with null). */
function setPins(names) {
  const r = window.__game.renderer;
  const all = { veg: [r.terrainView?.vegetation, 'setWindTime'], water: [r.terrainView?.water, 'setWaterTime'], fire: [r.buildingArt, 'setFireTime'] };
  for (const [k, [o, fn]] of Object.entries(all)) if (o && typeof o[fn] === 'function') o[fn](names.includes(k) ? 0 : null);
}

/** Page side: render n frames, then report the state that feeds the shadow fit. */
async function stateAfter(n) {
  await new Promise((res) => { let k = 0; const f = () => (++k >= n ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); });
  const r = window.__game.renderer; const rig = r.rig; const sun = r.sun; const sc = sun?.shadow?.camera;
  const v = (p) => (p ? [p.x, p.y, p.z].map((x) => +x.toFixed(4)) : null);
  return {
    sunPos: v(sun?.position), sunTarget: v(sun?.target?.position),
    shadowCam: sc ? [...sc.matrixWorld.elements].map((x) => +x.toFixed(4)) : null,
    shadowProj: sc ? [sc.left, sc.right, sc.top, sc.bottom, sc.near, sc.far].map((x) => +x.toFixed(4)) : null,
    shake: rig.shake ?? null, camPos: v(rig.camera.position), camQuat: rig.camera.quaternion.toArray().map((x) => +x.toFixed(5)),
    needsUpdate: r.renderer.shadowMap.needsUpdate, autoUpdate: r.renderer.shadowMap.autoUpdate,
    time: window.__game.match?.world?.time ?? null,
  };
}

await waitForRam(6);
await takeStills('perceptual', 'perceptual-shadowbisect paused-frame shadow motion');
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const out = { conditions: {} };
try {
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 240000 });
  await page.waitForFunction(() => {
    const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
    return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
  }, null, { timeout: 300000 });
  out.tick = await page.evaluate(() => { const g = window.__game; g.ctx.paused = true; return g.fastForwardTo(900); });
  await page.evaluate(() => {
    const g = window.__game; g.ctx.hudHidden = true; const w = g.match.world; const rig = g.renderer.rig; let best = null; let bn = -1;
    for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
    if (best) rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(0.7); rig.setElevation(45);
  });
  await page.waitForTimeout(1500);
  log(`tick ${out.tick}; paused, mid view, HUD hidden, 1.5 s settle`);
  for (const [name, pins] of [['none', []], ['veg', ['veg']], ['water', ['water']], ['fire', ['fire']], ['all', ['veg', 'water', 'fire']]]) {
    await page.evaluate(setPins, pins);
    const caps = [];
    let done = 0;
    for (const at of [2, 30, 90, 300]) {
      const st = await page.evaluate(stateAfter, at - done);
      done = at;
      const file = `${dir}/${name}-${String(at).padStart(3, '0')}.png`;
      writeFileSync(file, await page.screenshot({ type: 'png' }));
      caps.push({ at, file, ...st });
      log(`[${name}] +${at}: shake ${JSON.stringify(st.shake)} sunPos ${st.sunPos} sunTarget ${st.sunTarget} shadowCam t ${st.shadowCam?.slice(12, 15)} proj ${st.shadowProj} cam ${st.camPos} time ${st.time} needsUpdate ${st.needsUpdate} auto ${st.autoUpdate}`);
    }
    out.conditions[name] = caps;
  }
} finally {
  await browser.close().catch(() => {});
  releaseStills('perceptual');
}
writeFileSync(`${dir}/state.json`, JSON.stringify(out, null, 1));
log(`wrote ${dir}/state.json`);
