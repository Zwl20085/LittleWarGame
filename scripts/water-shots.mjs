// 5.0 water, stage 1 review media: old vs new from the same camera at the overview, mid and close
// zoom (the 5.0 water switched at runtime: renderer.terrainView.water.setEnabled); a bridge of each
// type (stone arch, steel truss, timber trestle, rail girder); a river reach at noon and at dusk;
// winter ice, `?post=off` and the medium tier; a 5 s flow clip (MP4). Follows building-shots.mjs
// (static build, Edge with D3D11, HUD hidden, paused war, quality high).
// Usage:
//   node scripts/water-shots.mjs [outDir=docs/media/visual-baseline/water/stage1] [baseUrl=http://localhost:4174] [seed=7]
// ONLY=a,b limits the groups (compare, bridges, bank, light, variants, clip).
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [, , outDir = 'docs/media/visual-baseline/water/stage1', base = 'http://localhost:4174', seedArg = '7'] = process.argv;
const VIEW = { width: Number(process.env.WIDTH ?? 1600), height: Number(process.env.HEIGHT ?? 900) };
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const want = (g) => !ONLY || ONLY.includes(g);
// EXTRA=&bridges=destroyed adds URL flags to the main page; PREFIX names its shots (e.g. destroyed-).
const EXTRA = process.env.EXTRA ?? '';
const PREFIX = process.env.PREFIX ?? '';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const errors = [];
const shots = [];

async function open(extra = '', quality = 'high') {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`); });
  await page.addInitScript((q) => { try { const k = 'lwg.settings'; const v = JSON.parse(localStorage.getItem(k) ?? '{}'); localStorage.setItem(k, JSON.stringify({ ...v, quality: q })); } catch { /* private mode */ } }, quality);
  await page.goto(`${base}/?quick&map=gen&seed=${seedArg}&spectate${extra}`);
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
  await page.waitForFunction(() => { const b = window.__game.renderer.terrainView.water?.bridges; return !b || b.loaded || b.failed; }, null, { timeout: 120000 });
  await page.evaluate((q) => {
    const g = window.__game; g.renderer.setQualityMode(q); g.ctx.hudHidden = true; g.ctx.paused = true;
    for (const el of document.body.querySelectorAll('*')) if (el.tagName !== 'CANVAS' && !el.querySelector('canvas')) el.style.visibility = 'hidden';
  }, quality);
  return page;
}

/** Hold the hour at a day phase (0 dawn, 0.5 noon, 1 dusk). */
async function phase(page, p) {
  await page.evaluate((p) => {
    const d = window.__game.renderer.day;
    d.__orig = d.__orig ?? d.update;
    d.update = function () { return d.__orig.call(this, ((p - 0.12) / 0.88) * 3600); };
  }, p);
}

async function aim(page, x, z, zoom, elev, yaw = null) {
  await page.evaluate(([x, z, zoom, elev, yaw]) => {
    const r = window.__game.renderer.rig;
    r.lookAt(x, z); r.setZoom(zoom); r.setElevation(elev);
    if (yaw !== null) r.faceHeading(yaw, true);
  }, [x, z, zoom, elev, yaw]);
  await page.waitForFunction(() => {
    const rig = window.__game.renderer.rig;
    return Math.abs(rig.zoom / rig.zoomTarget - 1) < 0.002 && Math.abs(rig.elevationDeg - rig.elevationGoal) < 0.1;
  }, null, { timeout: 20000, polling: 'raf' });
  await page.waitForTimeout(900);
}

async function snap(page, name) {
  name = PREFIX + name;
  const path = `${outDir}/${name}.jpg`;
  await page.screenshot({ path, type: 'jpeg', quality: 90 });
  const [ppm, mode] = await page.evaluate(() => [window.__game.renderer.pixelsPerMetre(), window.__game.renderer.terrainView.water.surface?.lastMode ?? -1]);
  shots.push({ name, ppm: Number(ppm.toFixed(2)), screenMode: mode });
  console.log(`shot ${name} ppm ${ppm.toFixed(2)} screen ${mode}`);
  return path;
}

function ffmpeg(args) { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' }); }

const page = await open(EXTRA);
const spots = await page.evaluate(() => {
  const g = window.__game; const t = g.match.world.terrain; const w = g.renderer.terrainView.water;
  const plans = w.plans ?? [];
  const first = (type) => { const p = plans.find((q) => q.type === type); return p ? { x: p.x, z: p.z, angle: p.angle, length: p.length } : null; };
  const b = t.bridges.find((o) => o.kind !== 'pontoon');
  return { size: [t.width, t.depth], bridge: { x: b.x, z: b.z, angle: b.angle }, arch: first('arch'), truss: first('truss'), timber: first('timber'), rail: first('rail') };
});
console.log('spots', JSON.stringify(spots));
// A reach just upstream or downstream of the first bridge (water, banks and the bridge in view).
const reach = { x: spots.bridge.x + Math.cos(spots.bridge.angle + Math.PI / 2) * 45, z: spots.bridge.z + Math.sin(spots.bridge.angle + Math.PI / 2) * 45 };

if (want('compare')) {
  await phase(page, 0.6);
  const pairs = [];
  for (const [name, x, z, zoom, elev] of [['overview', spots.size[0] / 2, spots.size[1] / 2, 0.25, 45], ['mid', spots.bridge.x, spots.bridge.z, 0.7, 45], ['close', reach.x, reach.z, 1.75, 45], ['closer', reach.x, reach.z, 4, 38]]) {
    await aim(page, x, z, zoom, elev);
    const nu = await snap(page, `${name}-new`);
    await page.evaluate(() => window.__game.renderer.terrainView.water.setEnabled(false));
    await page.waitForTimeout(600);
    const old = await snap(page, `${name}-old`);
    await page.evaluate(() => window.__game.renderer.terrainView.water.setEnabled(true));
    await page.waitForTimeout(600);
    pairs.push([name, old, nu]);
  }
  for (const [name, old, nu] of pairs) ffmpeg(['-i', old, '-i', nu, '-filter_complex', '[0]scale=960:-2[a];[1]scale=960:-2[b];[a][b]hstack=inputs=2', '-q:v', '2', `${outDir}/compare-${name}.jpg`]);
}

if (want('bridges')) {
  await phase(page, 0.6);
  await page.evaluate(() => { window.__game.renderer.depthBlur = false; });
  for (const type of ['arch', 'truss', 'timber', 'rail']) {
    const b = spots[type];
    if (!b) { console.log(`no ${type} bridge on this map`); continue; }
    // From upstream / downstream, 35 degrees off the bridge's axis.
    await aim(page, b.x, b.z, Math.min(9, 420 / b.length), 30, b.angle + Math.PI / 2 + 0.6);
    await snap(page, `bridge-${type}`);
    if (type === 'arch' || type === 'truss') {
      // Along the road onto the deck: the approach meets the abutment.
      const ex = b.x - Math.cos(b.angle) * (b.length / 2 + 6);
      const ez = b.z - Math.sin(b.angle) * (b.length / 2 + 6);
      await aim(page, ex, ez, 11, 28, b.angle + Math.PI + 0.35);
      await snap(page, `bridge-${type}-approach`);
    }
  }
  await page.evaluate(() => { window.__game.renderer.depthBlur = true; });
}

if (want('bank')) {
  await phase(page, 0.6);
  await page.evaluate(() => { window.__game.renderer.depthBlur = false; });
  // Banks, reeds and stones close up, upstream and downstream of the first bridge.
  for (const [name, d] of [['bank-close-a', 70], ['bank-close-b', -80]]) {
    const x = spots.bridge.x + Math.cos(spots.bridge.angle + Math.PI / 2) * d;
    const z = spots.bridge.z + Math.sin(spots.bridge.angle + Math.PI / 2) * d;
    await aim(page, x, z, 7, 32, spots.bridge.angle + 0.5);
    await snap(page, name);
  }
  await page.evaluate(() => { window.__game.renderer.depthBlur = true; });
}

if (want('light')) {
  for (const [label, p] of [['noon', 0.5], ['dusk', 1.0]]) {
    await phase(page, p);
    await aim(page, reach.x, reach.z, 3, 32, spots.bridge.angle + 0.4);
    await snap(page, `reach-${label}`);
  }
  await phase(page, 0.6);
}

if (want('clip')) {
  const frames = `${outDir}/_frames`;
  rmSync(frames, { recursive: true, force: true });
  mkdirSync(frames, { recursive: true });
  await aim(page, reach.x, reach.z, 4, 36, spots.bridge.angle + 0.4);
  // 5 s at 30 fps on the paused war: the water's clock is stepped 1/30 s per captured frame.
  const N = 150;
  await page.evaluate(() => { const s = window.__game.renderer.terrainView.water.surface; window.__wt = s.uniforms.uTime.value; s.update = function (dt, c, d, m) { this.uniforms.uMap.value = m ? 1 : 0; }; });
  for (let i = 0; i < N; i++) {
    await page.evaluate((i) => { const s = window.__game.renderer.terrainView.water.surface; s.uniforms.uTime.value = window.__wt + i / 30; }, i);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.screenshot({ path: `${frames}/${String(i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 92 });
  }
  ffmpeg(['-framerate', '30', '-i', `${frames}/%04d.jpg`, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart', `${outDir}/flow.mp4`]);
  rmSync(frames, { recursive: true, force: true });
  console.log('flow.mp4');
}
await page.close();

if (want('variants')) {
  for (const [label, extra, q] of [['winter', '&season=winter', 'high'], ['postoff', '&post=off', 'high'], ['medium', '', 'medium']]) {
    const p = await open(extra, q);
    await phase(p, 0.6);
    await aim(p, reach.x, reach.z, 3, 36, spots.bridge.angle + 0.4);
    await snap(p, `variant-${label}`);
    await p.close();
  }
}

writeFileSync(`${outDir}/manifest${PREFIX ? '-' + PREFIX.replace(/-$/, '') : ''}.json`, `${JSON.stringify({ seed: Number(seedArg), viewport: `${VIEW.width}x${VIEW.height}`, spots, shots, errors: errors.slice(0, 10) }, null, 2)}\n`);
if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
