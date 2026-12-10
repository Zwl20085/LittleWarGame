// 5.0 ground soak: plays a war at 8x for `minutes` of game time with the renderer running (ruts
// and trampling are recorded from rendered snapshots) and prints the scar map's mark counts every
// game minute: marks stamped, marks in the log, craters stamped and logged (every crater must stay
// logged), log memory. Usage (static build served as for perf-browser.mjs):
//   PERF_URL=http://localhost:4174 BROWSER_EXE=<chrome> node scripts/ground-soak.mjs [seed=7] [minutes=40]
import { chromium } from 'playwright-core';

const [, , seedArg = '7', minutesArg = '40'] = process.argv;
const minutes = Number(minutesArg);
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const base = process.env.PERF_URL ?? 'http://localhost:5173';
await page.goto(`${base}/?quick&map=gen&seed=${seedArg}&spectate`);
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
await page.evaluate(() => {
  const g = window.__game;
  g.renderer.setQualityMode('high');
  const sc = g.renderer.terrainView.scars;
  // Count craters as they are stamped (wraps the ScarSink call; no change to what is drawn).
  window.__craters = 0;
  const stamp = sc.stamp.bind(sc);
  sc.stamp = (...a) => { window.__craters++; stamp(...a); };
  // Mid zoom over the map centre: the fine level stays off, the coarse map takes everything.
  const t = g.match.world.terrain;
  g.renderer.rig.lookAt(t.width / 2, t.depth / 2);
  g.renderer.rig.setZoom(0.7);
  g.ctx.speed = 8;
  g.ctx.paused = false;
});
const t0 = Date.now();
for (let m = 1; m <= minutes; m++) {
  const target = await page.evaluate(() => window.__game.match.world.time);
  await page.waitForFunction((s) => window.__game.match.world.time >= s, target + 60, { timeout: 600000, polling: 1000 });
  const s = await page.evaluate(() => {
    const sc = window.__game.renderer.terrainView.scars;
    const log = sc.log;
    let craters = 0;
    const buf = new Float32Array(8);
    for (let i = 0; i < log.size; i++) { log.read(i, buf); if (buf[0] === 0) craters++; }
    return { time: window.__game.match.world.time, stamped: sc.stats.stamped, logged: log.size, cratersStamped: window.__craters, cratersLogged: craters, logMB: (log.size * 32) / 1048576, units: window.__game.match.world.units.size };
  });
  console.log(`[${m} min] game ${s.time.toFixed(0)} s | units ${s.units} | marks stamped ${s.stamped} logged ${s.logged} (${s.logMB.toFixed(1)} MB) | craters stamped ${s.cratersStamped} logged ${s.cratersLogged} | wall ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
