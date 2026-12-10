// 5.0 winter ground: stills of seven views (overview, fields and forest edge, forest, town edge, road,
// river bank, the densest barrage of 30 s of play) per season from one run (static build, HUD hidden,
// paused war after a fast-forward, quality high, day phase 0.6, 2560x1440). Run it in the stills lane
// (.perf.queue/RULES.txt). Usage: node scripts/ground-shots.mjs <outDir> [baseUrl=http://localhost:4180] [seasons=summer,winter] [ff=900]
// VIEWS=a,b limits the views; ZOOMSHEET=1 takes six frames across the far/lite program threshold instead; EXTRA=&ground=off adds URL flags; stops itself after STOP_MIN minutes (default 14).
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [, , outDir, base = 'http://localhost:4180', seasonsArg = 'summer,winter', ffArg = '900'] = process.argv;
const VIEW = { width: Number(process.env.WIDTH ?? 2560), height: Number(process.env.HEIGHT ?? 1440) };
const ONLY = process.env.VIEWS ? process.env.VIEWS.split(',') : null;
const STOP_MIN = Number(process.env.STOP_MIN ?? 14);
const EXTRA = process.env.EXTRA ?? '';
setTimeout(() => { console.log(`STOP: ${STOP_MIN} min reached`); process.exit(3); }, STOP_MIN * 60000).unref();
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const log = { errors: [], warnings: [], shots: [] };
const KEPT = /4\.x.*kept|kept.*4\.x/i;

async function open(season) {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => log.errors.push(`${season}: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400) log.warnings.push(`${season} HTTP ${r.status()}: ${r.url()}`); });
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') log.warnings.push(`${season} ${m.type()}: ${m.text().slice(0, 400)}`);
  });
  await page.addInitScript(() => { try { const k = 'lwg.settings'; const v = JSON.parse(localStorage.getItem(k) ?? '{}'); localStorage.setItem(k, JSON.stringify({ ...v, quality: 'high' })); } catch { /* private */ } });
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate&season=${season}${EXTRA}`);
  const ready = 'window.__game && window.__game.host && window.__game.host.ready';
  await page.waitForFunction(ready, null, { timeout: 180000 });
  await page.waitForFunction(() => { const r = window.__game.renderer; const v = r.terrainView.vegetation; const b = r.terrainView.water?.bridges; const u = r.units.art; const ba = r.buildingArt; return (!v || v.loaded) && (!b || b.loaded || b.failed) && (!u || u.loaded) && (!ba || ba.loaded); }, null, { timeout: 180000 });
  await page.evaluate((s) => window.__game.fastForward(s, 900000), Number(ffArg));
  // 30 s of play at 1x so shells land (craters, smoke), recording each shell's predicted landing point.
  await page.evaluate(() => {
    const g = window.__game; window.__landings = []; const seen = new Set();
    const poll = () => { const w = g.match.world; for (const p of w.projectiles) { if (p.kind !== 'shell' || seen.has(p.id)) continue; seen.add(p.id); const gy = w.terrain.heightAt(p.pos.x, p.pos.z); const tt = (p.vel.y + Math.sqrt(Math.max(0, p.vel.y * p.vel.y + 2 * 9.81 * (p.pos.y - gy)))) / 9.81; window.__landings.push({ x: p.pos.x + p.vel.x * tt, z: p.pos.z + p.vel.z * tt }); } };
    window.__poll = setInterval(poll, 100); g.ctx.paused = false;
  });
  await page.waitForTimeout(30000);
  await page.evaluate(() => { clearInterval(window.__poll); window.__game.ctx.paused = true; });
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.hudHidden = true; g.ctx.paused = true;
    for (const el of document.body.querySelectorAll('*')) if (el.tagName !== 'CANVAS' && !el.querySelector('canvas')) el.style.visibility = 'hidden';
    const d = g.renderer.day; d.__orig = d.__orig ?? d.update; d.update = function () { return d.__orig.call(this, ((0.6 - 0.12) / 0.88) * 3600); };
  });
  const kept = log.warnings.filter((w) => KEPT.test(w));
  if (kept.length) { console.log(`SMOKE FAILED (${season}): ${kept.join(' | ')}`); await browser.close(); process.exit(4); }
  return page;
}

/** Spots, computed once from the summer page (the map is the same in every season). */
function findSpots() {
  const g = window.__game; const w = g.match.world; const t = w.terrain; const tv = g.renderer.terrainView;
  const farmAt = (x, z) => { const i = Math.min(t.nx - 1, Math.round(x / t.cell)); const j = Math.min(t.nz - 1, Math.round(z / t.cell)); return tv.farm ? tv.farm[j * t.nx + i] : 0; };
  let edge = { x: t.width / 2, z: t.depth / 2 }; let es = -1;
  let forest = edge; let fs = -1;
  for (let z = 200; z < t.depth - 200; z += 50) for (let x = 200; x < t.width - 200; x += 50) {
    let nf = 0; let nfarm = 0;
    for (let dz = -150; dz <= 150; dz += 30) for (let dx = -150; dx <= 150; dx += 30) { if (t.groundAt(x + dx, z + dz) === 2) nf++; else if (farmAt(x + dx, z + dz) > 0.5) nfarm++; }
    if (Math.min(nf, nfarm) > es) { es = Math.min(nf, nfarm); edge = { x, z }; }
    if (nf > fs) { fs = nf; forest = { x, z }; }
  }
  const town = [...w.objectives].filter((o) => o.kind !== 'point').sort((a, b) => b.radius - a.radius)[0];
  const townEdge = { x: town.pos.x + town.radius * 0.95, z: town.pos.z + town.radius * 0.3 };
  const far = (x, z) => [...w.objectives].every((o) => Math.hypot(o.pos.x - x, o.pos.z - z) > (o.radius ?? 60) + 150);
  let road = null;
  for (const r of t.def.roads) { for (let k = 1; k < r.length - 1 && !road; k++) { const p = r[k]; if (far(p.x, p.z) && t.groundAt(p.x, p.z) !== 3 && t.groundAt(p.x + 30, p.z) !== 3 && Number.isNaN(t.waterSurface[Math.round(p.z / t.cell) * t.nx + Math.round(p.x / t.cell)])) road = { x: p.x, z: p.z }; } if (road) break; }
  const b = t.bridges.find((o) => o.kind !== 'pontoon') ?? t.bridges[0];
  const bank = { x: b.x + Math.cos(b.angle + Math.PI / 2) * 70, z: b.z + Math.sin(b.angle + Math.PI / 2) * 70, yaw: b.angle + 0.5 };
  let best = null; let bn = -1;
  for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
  let war = best ? { x: best.pos.x, z: best.pos.z } : { x: t.width / 2, z: t.depth / 2 };
  // Barrage: the 120 m cell with the most shell landings in the 30 s of play (visual-baseline.mjs rule).
  const lc = new Map(); let lb = null;
  for (const p of window.__landings ?? []) { const k = Math.floor(p.x / 120) * 100000 + Math.floor(p.z / 120); const c = lc.get(k) ?? { x: 0, z: 0, n: 0 }; c.x += p.x; c.z += p.z; c.n++; lc.set(k, c); }
  for (const c of lc.values()) if (!lb || c.n > lb.n) lb = { x: c.x / c.n, z: c.z / c.n, n: c.n };
  // The densest 60 m cell of crater clods (cover ring buffer) away from towns: shell holes and trails.
  const cm = tv.cover?.clods?.mesh; const cells = new Map(); let top = 0;
  if (cm) for (let i = 0; i < cm.count; i++) { const e = cm.instanceMatrix.array; const x = e[i * 16 + 12]; const z = e[i * 16 + 14]; if (t.groundAt(x, z) === 3) continue; const k = Math.floor(x / 60) * 100000 + Math.floor(z / 60); const n = (cells.get(k) ?? 0) + 1; cells.set(k, n); if (n > top) { top = n; war = { x: Math.floor(x / 60) * 60 + 30, z: Math.floor(z / 60) * 60 + 30 }; } }
  return { size: [t.width, t.depth], edge, forest, townEdge, road: road ?? war, bank, war: lb && lb.n >= 5 ? lb : war, barrageN: lb?.n ?? 0 };
}

async function aim(page, x, z, zoom, elev, yaw = null) {
  await page.evaluate(([x, z, zoom, elev, yaw]) => { const r = window.__game.renderer.rig; r.lookAt(x, z); r.setZoom(zoom); r.setElevation(elev); if (yaw !== null) r.faceHeading(yaw, true); }, [x, z, zoom, elev, yaw]);
  await page.waitForFunction(() => { const rig = window.__game.renderer.rig; return Math.abs(rig.zoom / rig.zoomTarget - 1) < 0.002 && Math.abs(rig.elevationDeg - rig.elevationGoal) < 0.1; }, null, { timeout: 20000, polling: 'raf' });
  await page.waitForTimeout(1200);
}

let spots = null;
for (const season of seasonsArg.split(',')) {
  const page = await open(season);
  spots = spots ?? await page.evaluate(findSpots);
  if (!log.spots) { log.spots = spots; console.log('spots', JSON.stringify(spots)); }
  if (process.env.ZOOMSHEET) {
    // Six frames across the winter far/lite program threshold (ppm ~1.5-2.4 at 2560x1440), same spot.
    for (const z of [0.34, 0.38, 0.42, 0.46, 0.5, 0.54]) {
      await aim(page, spots.edge.x, spots.edge.z, z, 45, null);
      const path = `${outDir}/${season}-zoom-${z.toFixed(2)}.jpg`;
      await page.screenshot({ path, type: 'jpeg', quality: 90 });
      const [ppm, v] = await page.evaluate(() => [window.__game.renderer.pixelsPerMetre(), window.__game.renderer.terrainView.snowVariant]);
      log.shots.push({ season, name: `zoom-${z}`, ppm: Number(ppm.toFixed(2)), variant: v });
      console.log(`shot ${season}-zoom-${z.toFixed(2)} ppm ${ppm.toFixed(2)} program ${v}`);
    }
    await page.close();
    continue;
  }
  const views = [
    ['overview', spots.size[0] / 2, spots.size[1] / 2, 0.25, 45, null],
    ['mid-fields-forest', spots.edge.x, spots.edge.z, 0.7, 45, null],
    ['forest-close', spots.forest.x, spots.forest.z, 1.75, 45, null],
    ['town-edge', spots.townEdge.x, spots.townEdge.z, 1.75, 42, null],
    ['road-close', spots.road.x, spots.road.z, 4, 38, null],
    ['river-bank', spots.bank.x, spots.bank.z, 4, 34, spots.bank.yaw],
    ['shelled', spots.war.x, spots.war.z, 2.5, 42, null],
  ];
  for (const [name, x, z, zoom, elev, yaw] of views) {
    if (ONLY && !ONLY.includes(name)) continue;
    await aim(page, x, z, zoom, elev, yaw);
    const path = `${outDir}/${season}-${name}.jpg`;
    await page.screenshot({ path, type: 'jpeg', quality: 90 });
    const [ppm, snow, col] = await page.evaluate(([x, z]) => { const r = window.__game.renderer; const tv = r.terrainView; const c = tv.groundColorAt ? tv.groundColorAt(x, z) : null; return [r.pixelsPerMetre(), tv.snowAt ? tv.snowAt(x, z) : -1, c ? [c.r, c.g, c.b].map((v) => Number(v.toFixed(3))) : null]; }, [x, z]);
    log.shots.push({ season, name, ppm: Number(ppm.toFixed(2)), snowAtCentre: Number(snow.toFixed(3)), groundColorAtCentre: col });
    console.log(`shot ${season}-${name} ppm ${ppm.toFixed(2)} snowAt(centre) ${snow.toFixed(3)} groundColorAt(centre) ${JSON.stringify(col)}`);
  }
  await page.close();
}
writeFileSync(`${outDir}/manifest.json`, `${JSON.stringify({ seed: 7, ff: Number(ffArg), viewport: `${VIEW.width}x${VIEW.height}`, ...log, warnings: log.warnings.slice(0, 40) }, null, 2)}\n`);
console.log(`errors ${log.errors.length}, warnings ${log.warnings.length}`);
for (const w of log.warnings.slice(0, 15)) console.log('  ' + w);
await browser.close();
