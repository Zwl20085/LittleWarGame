// 5.0 vegetation, stage 1: review media. Old / new compares at the overview, mid and close zoom
// (the vegetation switched at runtime on one frozen frame), a hero still of every species (a
// line-up placed by `vegetation.showcase`), a hedge-lined road, a forest edge, the forest floor,
// shell damage (explosion events injected into the frame: the effects, craters and the trees'
// reaction are the game's own), autumn and winter, and a 5 s wind clip (MP4, manual 30 fps clock).
// Usage (static build or dev server; ffmpeg on PATH):
//   node scripts/veg-media.mjs [outDir=docs/media/visual-baseline/vegetation/stage1] [base=http://localhost:4174] [seed=7]
// VIEWPORT=WxH (default 1920x1080), BROWSER_EXE as for the other scripts, ONLY=cmp,forest,squad,zoom,scenes,rocks,species,damage,wind,seasons,stage6
// to subset, SPECIES=<id prefix> limits the species stills, FF=seconds of war before the shots (default 600).
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [, , outDir = 'docs/media/visual-baseline/vegetation/stage3', base = 'http://localhost:4174', seedArg = '7'] = process.argv;
const [vw, vh] = (process.env.VIEWPORT ?? '1920x1080').split('x').map(Number);
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const want = (k) => !only || only.includes(k);
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});

/** Manual page clock (as scripts/visual-clips.mjs): frames advance only when the script steps. */
const CLOCK = () => {
  const realNow = performance.now.bind(performance);
  const realRaf = window.requestAnimationFrame.bind(window);
  let manual = false; let virtual = 0; let queue = [];
  performance.now = () => (manual ? virtual : realNow());
  window.requestAnimationFrame = (cb) => { if (!manual) return realRaf(cb); queue.push(cb); return queue.length; };
  window.__clock = {
    manual(on) {
      if (on && !manual) { virtual = realNow(); manual = true; } else if (!on && manual) { manual = false; const q = queue; queue = []; for (const cb of q) realRaf(cb); }
    },
    step(ms) { virtual += ms; const q = queue; queue = []; for (const cb of q) cb(virtual); },
  };
};

async function open(extra = '') {
  const page = await browser.newPage({ viewport: { width: vw, height: vh }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.log('pageerror', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('console.error', m.text().slice(0, 600)); });
  await page.addInitScript(CLOCK);
  await page.addInitScript(() => { try { localStorage.setItem('lwg.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('lwg.settings') ?? '{}'), quality: 'high' })); } catch { /* private mode */ } });
  await page.goto(`${base}/?quick&map=gen&seed=${seedArg}&spectate${extra}`);
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
  await page.waitForFunction(() => { const v = window.__game.renderer.terrainView.vegetation; return !v || v.loaded; }, null, { timeout: 120000 });
  await page.waitForFunction(() => { const a = window.__game.renderer.buildingArt; return !a || a.loaded; }, null, { timeout: 120000 }).catch(() => undefined);
  // FF=seconds (default 600): the war advanced so squads hold the woods and shells have fallen.
  const ff = Number(process.env.FF ?? 600);
  if (ff > 0) await page.evaluate((sec) => window.__game.fastForward(sec, 900000), ff);
  await page.evaluate(() => {
    const g = window.__game; g.ctx.hudHidden = true; g.ctx.paused = true; g.renderer.setQualityMode('high');
    Object.defineProperty(g.renderer.effects, 'shake', { get: () => 0, set: () => undefined });
    for (const el of document.body.querySelectorAll('*')) { if (el.tagName === 'CANVAS' || el.querySelector('canvas')) continue; el.style.visibility = 'hidden'; }
  });
  return page;
}

/** Places on the map: a forest edge, the densest forest, an open strip for the line-up, a hedge road. */
async function spots(page) {
  return page.evaluate(() => {
    const t = window.__game.match.world.terrain;
    let edge = null; let be = -1;
    for (let z = 200; z < t.depth - 200; z += 24) for (let x = 200; x < t.width - 200; x += 24) {
      if (t.groundAt(x, z) !== 2 || t.groundAt(x, z + 40) !== 0 || t.groundAt(x, z - 60) !== 2) continue;
      let n = 0; for (let k = -3; k <= 3; k++) if (t.groundAt(x + k * 20, z - 30) === 2) n++;
      if (n > be) { be = n; edge = { x, z }; }
    }
    // Line-up: open ground at least 400 m from every map edge, searched outward from the centre.
    let lineup = null;
    const cx = t.width / 2, cz = t.depth / 2;
    for (let r = 0; r < Math.min(cx, cz) && !lineup; r += 25) for (let a = 0; a < 6.28 && !lineup; a += 0.25) {
      const x = cx + Math.cos(a) * r; const z = cz + Math.sin(a) * r; let ok = x > 400 && z > 400 && x + 13 * 16 < t.width - 400 && z < t.depth - 400;
      for (let k = -1; k < 13 && ok; k++) for (const dz of [-24, 0, 24]) if (t.groundAt(x + k * 16, z + dz) !== 0) ok = false;
      if (ok) lineup = { x, z };
    }
    // Densest forest (the perf scripts' forest views) and a squad standing in a forest.
    let dense = null; let bn = -1;
    for (let z = 150; z < t.depth - 150; z += 50) for (let x = 150; x < t.width - 150; x += 50) {
      let n = 0; for (let dz = -150; dz <= 150; dz += 30) for (let dx = -150; dx <= 150; dx += 30) if (t.groundAt(x + dx, z + dz) === 2) n++;
      if (n > bn) { bn = n; dense = { x, z }; }
    }
    let squad = null; let sn = -1;
    for (const u of window.__game.match.world.units.values()) {
      if (u.def.kind !== 'infantry' || t.groundAt(u.pos.x, u.pos.z) !== 2) continue;
      let n = 0; for (let dz = -40; dz <= 40; dz += 10) for (let dx = -40; dx <= 40; dx += 10) if (t.groundAt(u.pos.x + dx, u.pos.z + dz) === 2) n++;
      if (n > sn) { sn = n; squad = { x: u.pos.x, z: u.pos.z }; }
    }
    let road = null;
    const v = window.__game.renderer.terrainView.vegetation;
    for (let r = 100; r < 2000 && !road; r += 150) {
      const h = v.hedgeSpot(edge.x, edge.z, r);
      if (!h) continue;
      for (let d = 0; d < 40 && !road; d += 4) for (const [dx, dz] of [[d, 0], [-d, 0], [0, d], [0, -d]]) if (!road && t.groundAt(h.x + dx, h.z + dz) === 1) road = { x: h.x + dx / 2, z: h.z + dz / 2 };
    }
    return { edge, lineup, road: road ?? edge, dense, squad: squad ?? dense };
  });
}

async function look(page, p, zoom, elev, headingDeg = null, settleFrames = 120) {
  await page.evaluate(([x, z, zm, el, hd]) => {
    const rig = window.__game.renderer.rig; rig.lookAt(x, z); rig.setZoom(zm); rig.setElevation(el);
    if (hd !== null) rig.faceHeading((hd * Math.PI) / 180, true);
  }, [p.x, p.z, zoom, elev, headingDeg]);
  await page.evaluate((n) => { window.__clock.manual(true); for (let i = 0; i < n; i++) window.__clock.step(1000 / 30); }, settleFrames);
}

async function shot(page, name) {
  await page.evaluate(() => { for (let i = 0; i < 3; i++) window.__clock.step(1000 / 30); });
  await page.screenshot({ path: `${outDir}/${name}.jpg`, type: 'jpeg', quality: 80 });
  console.log('wrote', `${outDir}/${name}.jpg`);
}

const setVeg = (page, on) => page.evaluate((v) => window.__game.renderer.terrainView.vegetation?.setEnabled(v), on);

const page = await open();
const S = await spots(page);
console.log('spots', JSON.stringify(S));

if (want('cmp')) {
  for (const [view, zoom, elev] of [['overview', 0.25, 45], ['mid', 0.7, 45], ['close', 1.75, 45]]) {
    await look(page, S.edge, zoom, elev);
    for (const mode of ['old', 'new']) {
      await setVeg(page, mode === 'new');
      await shot(page, `cmp-${view}-${mode}`);
    }
  }
}
if (want('forest')) {
  for (const [view, zoom] of [['forest-mid', 0.7], ['forest-close', 1.75]]) {
    await look(page, S.dense, zoom, 45);
    for (const mode of ['old', 'new']) {
      await setVeg(page, mode === 'new');
      await shot(page, `cmp-${view}-${mode}`);
    }
  }
}
if (want('squad')) {
  // Gameplay check: infantry inside a forest at the mid and close zoom (the war is fast-forwarded first).
  for (const [view, zoom] of [['mid', 0.7], ['close', 1.75], ['near', 3.5]]) {
    await look(page, S.squad, zoom, 45);
    for (const mode of ['old', 'new']) {
      await setVeg(page, mode === 'new');
      await shot(page, `squad-in-forest-${view}-${mode}`);
    }
  }
}
if (want('zoom')) {
  // Slow zoom from the mid band to hero zoom over a forest edge: level changes must not pop.
  const dir = `${outDir}/.zoom-frames`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await look(page, S.edge, 0.6, 40, 0);
  for (let i = 0; i < 240; i++) {
    const z = 0.6 * Math.pow(12 / 0.6, i / 239);
    await page.evaluate((zm) => { const rig = window.__game.renderer.rig; rig.setZoom(zm); rig.zoom = zm; window.__clock.step(1000 / 30); }, z);
    await page.screenshot({ path: `${dir}/${String(i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 90 });
  }
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '30', '-i', `${dir}/%04d.jpg`, '-vf', 'scale=1280:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '28', '-preset', 'slow', '-movflags', '+faststart', `${outDir}/zoom.mp4`], { stdio: 'inherit' });
  rmSync(dir, { recursive: true, force: true });
  console.log('wrote', `${outDir}/zoom.mp4`);
}
if (want('scenes')) {
  await look(page, S.edge, 6, 32, 0);
  await shot(page, 'forest-edge');
  await look(page, { x: S.edge.x, z: S.edge.z - 60 }, 13, 38, 0);
  await shot(page, 'forest-floor');
  await look(page, S.road, 5, 36, 30);
  await shot(page, 'hedge-road');
  await look(page, S.road, 1.75, 45, 30);
  await shot(page, 'hedge-road-close-band');
}
if (want('rocks')) {
  // Boulders: the densest rock cluster on a river bank (water within 14 m of a rock) and on a hillside.
  const R = await page.evaluate(() => {
    const t = window.__game.match.world.terrain;
    const f = window.__game.renderer.terrainView.vegetation.field;
    const xs = []; const zs = [];
    for (const d of f.data) if (d.spec.id.startsWith('rock')) for (let i = 0; i < d.x.length; i++) { xs.push(d.x[i]); zs.push(d.z[i]); }
    const wet = (x, z) => { const g = t.groundAt(x, z); return g === 5 || g === 6; };
    const nearWater = (x, z) => { for (let a = 0; a < 6.28; a += 0.785) for (const r of [8, 11, 14]) if (wet(x + Math.cos(a) * r, z + Math.sin(a) * r)) return { x: x + Math.cos(a) * r, z: z + Math.sin(a) * r }; return null; };
    const around = (x, z, r) => { let n = 0; for (let j = 0; j < xs.length; j++) if (Math.abs(xs[j] - x) < r && Math.abs(zs[j] - z) < r) n++; return n; };
    let bank = null; let bb = -1; let hill = null; let bh = -1;
    for (let i = 0; i < xs.length; i += xs.length > 6000 ? 3 : 1) {
      const w = nearWater(xs[i], zs[i]);
      const n = around(xs[i], zs[i], 25);
      if (w && n > bb) { bb = n; bank = { x: (xs[i] + w.x) / 2, z: (zs[i] + w.z) / 2, n, h: Math.atan2(w.x - xs[i], -(w.z - zs[i])) * 180 / Math.PI }; }
      if (!w && n > bh) { bh = n; hill = { x: xs[i], z: zs[i], n }; }
    }
    return { count: xs.length, bank, hill };
  });
  console.log('rocks', JSON.stringify(R));
  for (const [name, p] of [['rocks-river-bank', R.bank], ['rocks-hillside', R.hill]]) {
    if (!p) { console.log('no spot for', name); continue; }
    for (const [band, zoom, elev] of [['', 6, 32], ['-close-band', 1.75, 45]]) {
      await look(page, p, zoom, elev, p.h ?? 0);
      for (const mode of ['old', 'new']) {
        await setVeg(page, mode === 'new');
        await shot(page, `${name}${band}-${mode}`);
      }
    }
  }
}
if (want('species')) {
  const ids = await page.evaluate(([p]) => { const v = window.__game.renderer.terrainView.vegetation; v.showcase(p.x, p.z, 0, 16); return Object.keys(v.census()); }, [S.lineup]);
  for (let k = 0; k < ids.length; k++) {
    if (process.env.SPECIES && !ids[k].startsWith(process.env.SPECIES)) continue;
    const small = ['hedge_a', 'hedge_b', 'fern'].includes(ids[k]);
    await look(page, { x: S.lineup.x + k * 16, z: S.lineup.z }, small ? 13 : 9, small ? 30 : 22, 0);
    await shot(page, `species-${ids[k]}`);
  }
  if (!process.env.SPECIES) {
    await look(page, { x: S.lineup.x + 72, z: S.lineup.z }, 3.2, 30, 0);
    await shot(page, 'species-lineup');
  }
}
if (want('damage')) {
  const target = { x: S.edge.x + 30, z: S.edge.z - 45 };
  await look(page, target, 4, 40, 0);
  await page.evaluate(([p]) => {
    const g = window.__game; const w = g.match.world;
    for (let k = 0; k < 14; k++) {
      const a = k * 2.4; const r = 6 + (k % 5) * 7;
      const x = p.x + Math.cos(a) * r; const z = p.z + Math.sin(a) * r;
      w.fx.push({ t: 'explosion', pos: { x, y: w.terrain.heightAt(x, z), z }, radius: k % 3 === 0 ? 12 : 8, kind: 'he' });
    }
  }, [target]);
  await page.evaluate(() => { for (let i = 0; i < 30 * 14; i++) window.__clock.step(1000 / 30); });
  await shot(page, 'damage-close');
  await look(page, target, 9, 34, 200);
  await shot(page, 'damage-hero');
}
if (want('wind')) {
  const dir = `${outDir}/.wind-frames`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await page.evaluate(() => { const u = window.__game.renderer.terrainView.vegetation.uniforms.uWind.value; u.z = 1.1; });
  await look(page, S.edge, 9, 30, 0);
  for (let i = 0; i < 150; i++) {
    await page.evaluate(() => window.__clock.step(1000 / 30));
    await page.screenshot({ path: `${dir}/${String(i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 93 });
  }
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '30', '-i', `${dir}/%04d.jpg`, '-vf', 'scale=1280:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '28', '-preset', 'slow', '-movflags', '+faststart', `${outDir}/wind.mp4`], { stdio: 'inherit' });
  rmSync(dir, { recursive: true, force: true });
  console.log('wrote', `${outDir}/wind.mp4`);
}
await page.close();

if (want('stage6')) {
  // Stage 6: summer and winter at the overview, mid, forest-close, a town edge and hero close-ups
  // (S6SEASONS=winter limits the seasons).
  for (const season of (process.env.S6SEASONS ?? 'summer,winter').split(',')) {
    const p2 = await open(`&season=${season}`);
    const s2 = await spots(p2);
    const town = await p2.evaluate(() => {
      const t = window.__game.match.world.terrain; const towns = t.def.towns;
      let best = towns[0]; let bn = -1;
      for (const tw of towns) { let n = 0; for (let a = 0; a < 6.28; a += 0.4) if (t.groundAt(tw.x + Math.cos(a) * (tw.r + 60), tw.z + Math.sin(a) * (tw.r + 60)) === 2) n++; if (n > bn) { bn = n; best = tw; } }
      let ba = 0; let bf = -1;
      for (let a = 0; a < 6.28; a += 0.2) { let n = 0; for (let d = 20; d < 120; d += 10) if (t.groundAt(best.x + Math.cos(a) * (best.r + d), best.z + Math.sin(a) * (best.r + d)) === 2) n++; if (n > bf) { bf = n; ba = a; } }
      return { x: best.x + Math.cos(ba) * best.r, z: best.z + Math.sin(ba) * best.r };
    });
    for (const [name, p, zoom, elev, hd] of [
      ['overview', s2.edge, 0.25, 45, null], ['mid', s2.edge, 0.7, 45, null], ['forest-close', s2.dense, 1.75, 45, null],
      ['town-edge', town, 1.75, 45, null], ['town-edge-near', town, 4, 38, null], ['edge-hero', s2.edge, 6, 32, 0],
    ]) {
      await look(p2, p, zoom, elev, hd);
      await shot(p2, `${season}-${name}`);
    }
    if (season === 'winter') {
      await look(p2, { x: s2.edge.x, z: s2.edge.z - 60 }, 13, 38, 0);
      await shot(p2, 'winter-floor-hero');
    }
    await p2.close();
  }
}
if (want('seasons')) {
  for (const season of ['autumn', 'winter']) {
    const p2 = await open(`&season=${season}`);
    const s2 = await spots(p2);
    await look(p2, s2.edge, 1.75, 45);
    await shot(p2, `season-${season}-close`);
    await look(p2, s2.edge, 6, 32, 0);
    await shot(p2, `season-${season}-edge`);
    await p2.close();
  }
}
await browser.close();
