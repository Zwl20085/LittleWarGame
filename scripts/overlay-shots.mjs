// 5.0 overlay lines: identification and before/after stills of the map's line overlays (operation
// arrows, standing-order lines, front contact lines, rally/supply lines) on the standard scene
// (seed 7, spectate, ff 900, paused, quality high, day phase 0.6, HUD hidden). Stills lane
// (.perf.queue/RULES.txt): takes and releases its own slot, stops after STOP_MIN minutes.
// Usage: BROWSER_EXE=<chromium 1243> node scripts/overlay-shots.mjs <mode> <outDir> <baseUrl> <label> [seasons=summer,winter]
//   mode identify: data dump + overview/mid shots with each overlay hidden in turn (one season).
//   mode pairs:    overview, mid, close, town, river per season (+ PAN=1: 6 s pan clip at mid).
// SPOTS=<json file> reuses the camera spots of an earlier run (so old and new frame the same ground).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { freeRamGb, timingLockPresent } from './perceptual-lanes.mjs';

const [, , mode = 'pairs', outDir = '.probe/overlay/shots', base = 'http://localhost:4191', label = 'new', seasonsArg = 'summer,winter'] = process.argv;
const VIEW = { width: Number(process.env.WIDTH ?? 2560), height: Number(process.env.HEIGHT ?? 1440) };
const STOP_MIN = Number(process.env.STOP_MIN ?? 14.5);
const FF = Number(process.env.FF ?? 900);
const NAME = `overlay-${label}`;
const STILLS_FILE = `.stills.d/${NAME}.txt`;
const KEPT = /4\.x.*kept|kept.*4\.x/i;
mkdirSync(outDir, { recursive: true });

/**
 * Stills lane (RULES, 2026-12-09 notes): at most 2 holders, no timing lock, >= 6 GB free RAM. Never waits: exits 6 when the lane is not free (the caller retries).
 */
function takeStillsLane(what) {
  const stills = () => (existsSync('.stills.d') ? readdirSync('.stills.d').filter((f) => f.endsWith('.txt')) : []);
  // RULES 03:20Z / 03:55Z / 04:05Z: stills only when no ticket is due (no tickets, or a STILLS_TURN is
  // open); the two oldest .stills.wait owners go first (a waiter that has not taken a free slot
  // within 2 min may be skipped); one slot per owner; the caller polls at least every 20 s.
  mkdirSync('.stills.wait', { recursive: true });
  const mineWait = `.stills.wait/overlay.txt`;
  if (!existsSync(mineWait)) writeFileSync(mineWait, `overlay: ${what}, waiting since ${new Date().toISOString()}
`);
  const now = Date.now();
  const waits = readdirSync('.stills.wait').filter((f) => f.endsWith('.txt')).map((f) => ({ f, t: statSync(`.stills.wait/${f}`).mtimeMs })).sort((a, b) => a.t - b.t);
  const tickets = readdirSync('.perf.queue').filter((f) => /^2\d{7}T\d{6}-.+\.txt$/.test(f));
  const turn = existsSync('.perf.queue/STILLS_TURN');
  const free = 2 - stills().length;
  const myRank = waits.findIndex((w) => w.f === 'overlay.txt');
  const ram = freeRamGb();
  const lock = existsSync('.perf.lock.d');
  const mine = stills().some((f) => f.startsWith('overlay'));
  console.log(`${new Date().toISOString()} free RAM ${ram.toFixed(2)} GB, lock ${lock}, turn ${turn}, stills [${stills().join(' ')}], tickets [${tickets.join(' ')}], wait rank ${myRank} of [${waits.map((w) => w.f).join(' ')}]`);
  // NOTE 05:22Z: a STILLS_TURN admits only the first two owners: enter it only in its first 3 minutes.
  const turnAge = turn ? now - statSync('.perf.queue/STILLS_TURN').mtimeMs : Infinity;
  const lanesOpen = !lock && (tickets.length === 0 || turnAge < 3 * 60000);
  if (!lanesOpen || mine || free <= 0 || myRank < 0 || myRank >= free || ram < 6) process.exit(6);
  mkdirSync('.stills.d', { recursive: true });
  writeFileSync(STILLS_FILE, `${NAME}: ${what}, pid ${process.pid}, started ${new Date().toISOString()}
`);
  if (stills().length > 2 || existsSync('.perf.lock.d')) { unlinkSync(STILLS_FILE); process.exit(6); }
  unlinkSync(mineWait);
}

/** Release our stills slot; the last holder of a STILLS_TURN closes it (RULE 03:55Z). */
function releaseLane() {
  if (existsSync(STILLS_FILE)) unlinkSync(STILLS_FILE);
  const left = existsSync('.stills.d') ? readdirSync('.stills.d').filter((f) => f.endsWith('.txt')) : [];
  const turnOld = existsSync('.perf.queue/STILLS_TURN') && Date.now() - statSync('.perf.queue/STILLS_TURN').mtimeMs > 16 * 60000;
  if ((left.length === 0 || turnOld) && existsSync('.perf.queue/STILLS_TURN')) { unlinkSync('.perf.queue/STILLS_TURN'); console.log('STILLS_TURN removed (last holder out, or older than 16 min)'); }
  console.log(`${new Date().toISOString()} stills lane released`);
}
takeStillsLane(`overlay ${mode} ${label}`);
const stopTimer = setTimeout(() => { console.log(`STOP: ${STOP_MIN} min reached`); releaseLane(); process.exit(3); }, STOP_MIN * 60000);
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const log = { label, mode, errors: [], warnings: [], shots: [] };

async function open(season) {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => log.errors.push(`${season}: ${e.message}
${(e.stack ?? '').slice(0, 1500)}`));
  page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') log.warnings.push(`${season} ${m.type()}: ${m.text().slice(0, 300)}`); });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.addInitScript(() => { try { const k = 'lwg.settings'; const v = JSON.parse(localStorage.getItem(k) ?? '{}'); localStorage.setItem(k, JSON.stringify({ ...v, quality: 'high' })); } catch { /* private */ } });
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate&season=${season}${mode.includes('demo') ? '&inkdemo' : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
  // Pause at once: live play while the assets load would make the t900 state depend on load time.
  await page.evaluate(() => { window.__game.ctx.paused = true; });
  await page.waitForFunction(() => { const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed; return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation); }, null, { timeout: 240000 });
  // Fast-forward to the absolute time (same tick on every load).
  await page.evaluate((s) => window.__game.fastForwardTo(s), FF);
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.hudHidden = true; g.ctx.paused = true;
    for (const el of document.body.querySelectorAll('*')) if (el.tagName !== 'CANVAS' && !el.querySelector('canvas')) el.style.visibility = 'hidden';
    const d = g.renderer.day; d.__orig = d.__orig ?? d.update; d.update = function () { return d.__orig.call(this, ((0.6 - 0.12) / 0.88) * 3600); };
  });
  const kept = log.warnings.filter((w) => KEPT.test(w));
  if (kept.length) throw new Error(`SMOKE FAILED (${season}): ${kept.join(' | ')}`);
  return page;
}

/** What each overlay is drawing on the frozen frame (fronts, operations, orders, geometry sizes). */
function dump() {
  const g = window.__game; const r = g.renderer; const w = g.match.world;
  const verts = (m) => m?.geometry?.attributes?.position?.count ?? 0;
  const factions = w.factions.map((f) => ({
    id: f.id, color: f.color, alive: f.alive, mainFront: f.mainFront, zones: (f.zones ?? []).length,
    fronts: f.fronts.map((s) => ({ id: s.id, op: s.op, phase: s.opPhase, wing: s.wing, route: s.opRoute?.length ?? 0, span: s.opRoute?.length > 1 ? Math.round(Math.hypot(s.opRoute.at(-1).x - s.opRoute[0].x, s.opRoute.at(-1).z - s.opRoute[0].z)) : 0, order: s.order.kind, line: !!s.line })),
  }));
  return {
    playerId: r.playerId, spectator: r.spectator, layers: r.layers, ppm: r.pixelsPerMetre(),
    verts: { opArrows: verts(r.opArrows.mesh), orderStanding: verts(r.orderLines.group.children[0]), frontLines: verts(r.frontLines.mesh), overlayGroup: r.overlayGroup.children.length },
    factions,
  };
}

/** Camera spots: densest contact (mid/close), a town and a river crossing under overlay ink. */
function findSpots() {
  const g = window.__game; const r = g.renderer; const w = g.match.world; const t = w.terrain;
  const pts = [];
  for (const m of [r.opArrows.mesh, r.orderLines.group.children[0]]) {
    const p = m.geometry.attributes.position; if (!p) continue;
    for (let i = 0; i < p.count; i += 4) pts.push({ x: p.getX(i), z: p.getZ(i) });
  }
  let best = null; let bn = -1;
  for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
  const mid = best ? { x: best.pos.x, z: best.pos.z } : { x: t.width / 2, z: t.depth / 2 };
  const towns = w.objectives.filter((o) => o.kind !== 'point');
  let town = towns[0]?.pos ?? mid; let tn = -1;
  for (const o of towns) { const n = pts.filter((p) => Math.hypot(p.x - o.pos.x, p.z - o.pos.z) < Math.max(80, o.radius)).length; if (n > tn) { tn = n; town = { x: o.pos.x, z: o.pos.z }; } }
  let river = mid; let rn = -1;
  for (const p of pts) {
    const k = Math.round(p.z / t.cell) * t.nx + Math.round(p.x / t.cell);
    if (Number.isNaN(t.waterSurface[k])) continue;
    const n = pts.filter((q) => Math.hypot(q.x - p.x, q.z - p.z) < 200).length;
    if (n > rn) { rn = n; river = p; }
  }
  return { size: [t.width, t.depth], mid, town, river, townHits: tn, riverHits: rn };
}

async function aim(page, x, z, zoom, elev) {
  await page.evaluate(([x, z, zoom, elev]) => { const r = window.__game.renderer.rig; r.lookAt(x, z); r.setZoom(zoom); r.setElevation(elev); }, [x, z, zoom, elev]);
  await page.waitForFunction(() => { const rig = window.__game.renderer.rig; return Math.abs(rig.zoom / rig.zoomTarget - 1) < 0.002 && Math.abs(rig.elevationDeg - rig.elevationGoal) < 0.1; }, null, { timeout: 20000, polling: 'raf' });
  await page.waitForTimeout(1000);
}

async function shot(page, season, name) {
  const path = `${outDir}/${label}-${season}-${name}.jpg`;
  await page.screenshot({ path, type: 'jpeg', quality: 90 });
  const ppm = await page.evaluate(() => window.__game.renderer.pixelsPerMetre());
  log.shots.push({ season, name, ppm: Number(ppm.toFixed(2)) });
  console.log(`shot ${path} ppm ${ppm.toFixed(2)}`);
}

/** Hide one overlay at a time: patched so the per-frame sync cannot turn it back on. */
const HIDE = ['all', 'noOpArrows', 'noOrderLines', 'noFrontLines', 'noOverlayGroup', 'noRail'];
function applyHide(name) {
  const r = window.__game.renderer;
  r.__orig = r.__orig ?? { op: r.opArrows.sync, ol: r.orderLines.sync };
  r.opArrows.sync = r.__orig.op; r.orderLines.sync = r.__orig.ol;
  for (const o of [r.frontLines.mesh, r.overlayGroup, r.railField.group]) o.visible = true;
  if (name === 'noOpArrows') r.opArrows.sync = function () { this.mesh.visible = false; };
  if (name === 'noOrderLines') r.orderLines.sync = function () { this.group.children[0].visible = false; };
  if (name === 'noFrontLines') r.frontLines.mesh.visible = false;
  if (name === 'noOverlayGroup') r.overlayGroup.visible = false;
  if (name === 'noRail') r.railField.group.visible = false;
}

async function identify(page, season, spots) {
  writeFileSync(`${outDir}/${label}-${season}-dump.json`, JSON.stringify(await page.evaluate(dump), null, 1));
  for (const [view, zoom] of [['overview', 0.25], ['mid', 0.7]]) {
    const c = view === 'overview' ? { x: spots.size[0] / 2, z: spots.size[1] / 2 } : spots.mid;
    await aim(page, c.x, c.z, zoom, 45);
    for (const name of HIDE) {
      await page.evaluate(applyHide, name);
      await page.waitForTimeout(500);
      await shot(page, season, `${view}-${name}`);
    }
    await page.evaluate(applyHide, 'all');
  }
}

/** Ink state of the standing-order mesh and an overview with / without the counter mask. */
async function debugInk(page, season, spots) {
  await aim(page, spots.size[0] / 2, spots.size[1] / 2, 0.25, 45);
  const info = await page.evaluate(() => {
    const r = window.__game.renderer; const ol = r.orderLines; const m = ol.group.children[0]; const u = m.material.uniforms;
    return { visible: m.visible, groupVisible: ol.group.visible, layers: m.layers.mask, drawRange: m.geometry.drawRange.count, verts: m.geometry.attributes.position?.count, rebuilds: ol.rebuilds, uAlpha: u.uAlpha?.value, uPx: u.uPx?.value, uRimPx: u.uRimPx?.value, uMaskK: u.uMaskK?.value, uRes: u.uRes ? [u.uRes.value.x, u.uRes.value.y] : null, maskTex: u.uMask?.value ? [u.uMask.value.image.width, u.uMask.value.image.height] : null, parent: m.parent?.parent?.type, opDraw: r.opArrows.mesh.geometry.drawRange.count };
  });
  console.log(`debug ${season}: ${JSON.stringify(info)}`);
  log.debug = info;
  await shot(page, season, 'debug-overview');
  await page.evaluate(() => { const r = window.__game.renderer; r.orderLines.setCounterMask?.(null); r.opArrows.setCounterMask?.(null); });
  await page.waitForTimeout(500);
  await shot(page, season, 'debug-overview-nomask');
  writeFileSync(`${outDir}/${label}-${season}-dump.json`, JSON.stringify(await page.evaluate(dump), null, 1));
  for (const name of ['noOpArrows', 'noOrderLines']) {
    await page.evaluate(applyHide, name);
    await page.waitForTimeout(500);
    await shot(page, season, `debug-overview-${name}`);
  }
  await page.evaluate(applyHide, 'all');
}

/**
 * Specimen sheet (`?inkdemo`): every ink type at fixed synthetic positions around the town spot
 * (town, river, forest and fields in view), at overview / mid / close, then mid without the
 * counter mask (to show the fade under the unit counters).
 */
async function demo(page, season, spots) {
  const c = spots.town;
  // Layout compressed to about ±400 m so the mid view holds every specimen (DEMO_K overrides).
  await page.evaluate(([x, z, k]) => window.__inkDemo(x, z, k), [c.x, c.z, Number(process.env.DEMO_K ?? 0.45)]);
  for (const [name, zoom] of [['overview', 0.33], ['mid', 0.7], ['close', 1.75]]) {
    await aim(page, c.x, c.z, zoom, 45);
    await shot(page, season, `demo-${name}`);
  }
  await aim(page, c.x, c.z, 0.7, 45);
  await page.evaluate(() => { const r = window.__game.renderer; r.orderLines.setCounterMask(null); r.opArrows.setCounterMask(null); });
  await page.waitForTimeout(500);
  await shot(page, season, 'demo-mid-nomask');
}

/**
 * Territory overlay upload check (5.0): 60 s of live 8x play with a census of every texture upload
 * (bytes per call, grouped by size), the field-diff statistics and the overlay's own uploads; then,
 * paused, the GPU overlay texture is read back, re-uploaded in full from the canvas and read again:
 * the two must be byte-identical (sub-rect path == full-upload path).
 */
async function uploadCheck(page, season) {
  await page.evaluate(() => {
    const r = window.__game.renderer; const gl = r.renderer.getContext();
    const census = (window.__census = { calls: 0, bytes: 0, bySize: {}, frames: 0 });
    const bpp = (fmt, type) => (fmt === gl.RED || fmt === gl.RED_INTEGER ? 1 : fmt === gl.RG ? 2 : fmt === gl.RGB ? 3 : 4) * (type === gl.FLOAT ? 4 : type === gl.HALF_FLOAT ? 2 : 1);
    const note = (w, h, fmt, type, src) => {
      const W = w ?? src?.width ?? 0; const H = h ?? src?.height ?? 0; const b = W * H * bpp(fmt, type);
      census.calls++; census.bytes += b; const k = `${W}x${H}`; census.bySize[k] = (census.bySize[k] ?? 0) + b;
    };
    const ti = gl.texImage2D.bind(gl); const ts = gl.texSubImage2D.bind(gl);
    gl.texImage2D = (...a) => { if (a.length >= 9) note(a[3], a[4], a[6], a[7]); else note(undefined, undefined, a[3], a[4], a[5]); return ti(...a); };
    gl.texSubImage2D = (...a) => { if (a.length >= 9) note(a[4], a[5], a[6], a[7]); else note(undefined, undefined, a[4], a[5], a[6]); return ts(...a); };
    const f = () => { census.frames++; requestAnimationFrame(f); }; requestAnimationFrame(f);
  });
  const before = await page.evaluate(() => { const r = window.__game.renderer; return { diff: { ...r.frontDiff.stats }, up: { ...r.overlayUploads }, tick: window.__game.match.world.tick }; });
  await page.evaluate(() => { const g = window.__game; g.ctx.speed = 8; g.ctx.paused = false; });
  await page.waitForTimeout(60000);
  await page.evaluate(() => { window.__game.ctx.paused = true; });
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => { const r = window.__game.renderer; return { diff: { ...r.frontDiff.stats }, up: { ...r.overlayUploads }, tick: window.__game.match.world.tick, census: window.__census }; });
  const identity = await page.evaluate(async () => {
    const r = window.__game.renderer; const three = r.renderer; const gl = three.getContext(); const tex = r.terrainView.overlayTex;
    const read = () => {
      const t = three.properties.get(tex).__webglTexture; const w = tex.image.width; const h = tex.image.height;
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      const buf = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); three.resetState(); return buf;
    };
    const raf = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    await raf();
    const a = read();
    tex.needsUpdate = true; await raf();
    const b = read();
    let diff = 0; let maxd = 0;
    for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d) { diff++; if (d > maxd) maxd = d; } }
    let nonzero = 0; for (let i = 3; i < a.length; i += 4) if (a[i]) nonzero++;
    return { bytes: a.length, differing: diff, maxAbs: maxd, tintedTexels: nonzero };
  });
  const looks = after.diff.looks - before.diff.looks; const empty = after.diff.empty - before.diff.empty;
  const rects = after.up.rects - before.up.rects; const bytes = after.up.bytes - before.up.bytes; const full = after.up.full - before.up.full;
  const res = { season, ticks: after.tick - before.tick, frames: after.census.frames, fieldLooks: looks, emptyLooks: empty, emptyShare: looks ? empty / looks : null, dirtyCells: after.diff.dirtyCells - before.diff.dirtyCells, overlayRectUploads: rects, overlayBytes: bytes, overlayFullFallbacks: full, overlayBytesPerUpload: rects ? bytes / rects : 0, textureUploadCensus: after.census, identity };
  log.upload = res;
  console.log(`upload check ${season}: ${JSON.stringify(res)}`);
}

/**
 * Attribution of UnitCounters.draw (5.0 counters item): per frame, total draw time vs the time in
 * the canvas blits (icon, iconWithBadge, bars, badges, pennants, ghosts); the rest is the per-unit
 * projection / aggregation loop. 20 s of live 8x at the overview and at mid.
 */
async function countersSplit(page, season, spots) {
  // Only draw() is timed (one pair of clock reads per frame); the far-band loop time comes from the
  // counter cache's own stats (recompute frames vs cached frames); blits = draw - loop.
  await page.evaluate(() => {
    const c = window.__game.renderer.counters; const acc = (window.__cs = { total: 0, frames: 0, units: 0 });
    const d = c.draw;
    c.draw = function (...a) { const t = performance.now(); try { return d.apply(this, a); } finally { acc.total += performance.now() - t; acc.frames++; acc.units = window.__game.match.world.aliveUnits.length; } };
  });
  const out = {};
  for (const [view, x, z, zoom] of [['overview', spots.size[0] / 2, spots.size[1] / 2, 0.25], ['mid', spots.mid.x, spots.mid.z, 0.7]]) {
    await aim(page, x, z, zoom, 45);
    await page.evaluate(() => { const a = window.__cs; a.total = 0; a.frames = 0; window.__cs0 = { ...(window.__game.renderer.counters.cacheStats ?? {}) }; const g = window.__game; g.ctx.speed = 8; g.ctx.paused = false; });
    await page.waitForTimeout(20000);
    out[view] = await page.evaluate(() => {
      window.__game.ctx.paused = true; const a = window.__cs; const s1 = window.__game.renderer.counters.cacheStats ?? {}; const s0 = window.__cs0;
      const rec = (s1.recomputes ?? 0) - (s0.recomputes ?? 0); const fr = (s1.frames ?? 0) - (s0.frames ?? 0);
      const loopTotal = ((s1.recomputeMs ?? 0) - (s0.recomputeMs ?? 0)) + ((s1.cachedMs ?? 0) - (s0.cachedMs ?? 0));
      const boxes = new Float32Array(4 * 8192); const n = window.__game.renderer.counters.screenBoxes(boxes);
      return { frames: a.frames, drawMs: a.total / a.frames, farFrames: fr, recomputeShare: fr ? rec / fr : null, recomputeLoopMs: rec ? ((s1.recomputeMs ?? 0) - (s0.recomputeMs ?? 0)) / rec : null, cachedLoopMs: fr - rec ? ((s1.cachedMs ?? 0) - (s0.cachedMs ?? 0)) / (fr - rec) : null, blitMsApprox: fr ? (a.total - loopTotal) / a.frames : null, aliveUnits: a.units, countersDrawn: n, ppm: window.__game.renderer.pixelsPerMetre() };
    });
  }
  log.counters = out;
  console.log(`counters split ${season}: ${JSON.stringify(out)}`);
}

async function pairs(page, season, spots) {
  const views = [
    ['overview', spots.size[0] / 2, spots.size[1] / 2, 0.25, 45],
    ['mid', spots.mid.x, spots.mid.z, 0.7, 45],
    ['close', spots.mid.x, spots.mid.z, 1.75, 42],
    ['town', spots.town.x, spots.town.z, 1.1, 45],
    ['river', spots.river.x, spots.river.z, 1.1, 45],
  ];
  for (const [name, x, z, zoom, elev] of views) {
    if (timingLockPresent()) { console.log('timing lock appeared: yielding'); return false; }
    await aim(page, x, z, zoom, elev);
    await shot(page, season, name);
  }
  if (process.env.PAN === '1' && season === 'summer') await pan(page, season, spots);
  if (process.env.PAN === '1' && season === 'summer') await rebuildRate(page);
  return true;
}

/** Ink geometry rebuilds per second over 20 s of live 1x play at the mid view (after the shots). */
async function rebuildRate(page) {
  const read = () => page.evaluate(() => { const r = window.__game.renderer; return { opArrows: r.opArrows.rebuilds, orderLines: r.orderLines.rebuilds, frontLines: r.frontLines.rebuilds, routeInk: r.routeInk?.rebuilds }; });
  const a = await read();
  await page.evaluate(() => { window.__game.ctx.paused = false; });
  const t0 = Date.now();
  await page.waitForTimeout(20000);
  const b = await read();
  const secs = (Date.now() - t0) / 1000;
  await page.evaluate(() => { window.__game.ctx.paused = true; });
  log.rebuildsPerSec = Object.fromEntries(Object.keys(a).map((k) => [k, a[k] === undefined ? null : Number(((b[k] - a[k]) / secs).toFixed(2))]));
  console.log(`ink rebuilds per second (20 s live 1x, mid view): ${JSON.stringify(log.rebuildsPerSec)}`);
}

/** 6 s pan at mid zoom (30 fps, 1600x900 frames from the 2560x1440 page), camera moved per frame. */
async function pan(page, season, spots) {
  const dir = `${outDir}/_pan-${label}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await aim(page, spots.mid.x - 330, spots.mid.z, 0.7, 45);
  for (let i = 0; i < 180; i++) {
    await page.evaluate(([x, z]) => { window.__game.renderer.rig.lookAt(x, z); return new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res))); }, [spots.mid.x - 330 + i * 3.67, spots.mid.z]);
    await page.screenshot({ path: `${dir}/${String(i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 88 });
  }
  const out = `${outDir}/${label}-${season}-pan-mid.mp4`;
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '30', '-i', `${dir}/%04d.jpg`, '-vf', 'scale=1600:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '21', '-preset', 'slow', '-movflags', '+faststart', out], { stdio: 'inherit' });
  rmSync(dir, { recursive: true, force: true });
  console.log(`clip ${out}`);
}

try {
  let spots = process.env.SPOTS && existsSync(process.env.SPOTS) ? JSON.parse(readFileSync(process.env.SPOTS, 'utf8')) : null;
  const seasons = mode.includes('pairs') || mode.includes('demo') || mode.includes('upload') || mode.includes('counters') || mode.includes('pan') ? seasonsArg.split(',') : [seasonsArg.split(',')[0]];
  for (const season of seasons) {
    const page = await open(season);
    if (!spots) { spots = await page.evaluate(findSpots); writeFileSync(`${outDir}/spots.json`, JSON.stringify(spots)); }
    console.log('spots', JSON.stringify(spots));
    if (mode.includes('identify') && season === seasons[0]) await identify(page, season, spots);
    if (mode.includes('debug')) await debugInk(page, season, spots);
    if (mode.includes('demo')) await demo(page, season, spots);
    if (mode.includes('upload')) await uploadCheck(page, season);
    if (mode.includes('counters')) await countersSplit(page, season, spots);
    if (mode.includes('pan') && !mode.includes('pairs')) await pan(page, season, spots);
    const ok = mode.includes('pairs') ? await pairs(page, season, spots) : true;
    await page.close();
    if (!ok) break;
  }
} catch (e) {
  log.errors.push(String(e?.stack ?? e));
  console.log(String(e?.message ?? e));
} finally {
  await browser.close().catch(() => {});
  releaseLane();
  clearTimeout(stopTimer);
  writeFileSync(`${outDir}/${label}-manifest.json`, `${JSON.stringify({ ...log, warnings: log.warnings.slice(0, 40) }, null, 1)}\n`);
  console.log(`errors ${log.errors.length}, warnings ${log.warnings.length}`);
  for (const w of [...log.errors, ...log.warnings].slice(0, 12)) console.log('  ' + w);
}
