// 5.1 compressed textures: video memory and texture-upload hitch probe, plus paired stills.
// Usage (serve a static build first, e.g. `npx vite preview --outDir <dist> --port 4181`):
//   BROWSER_EXE=<playwright chromium> node scripts/texture-vram.mjs <label> [baseUrl] [query] [outDir]
// `query` is appended to the game URL (e.g. `tex=img` forces the original images, `tex=ktx2` the
// compressed files). Same seed, same game time and the same camera tour every run:
//   overview -> town at 3.4 px/m -> town close -> front at 3.4 px/m -> units close -> bridge 3.4 px/m
//   -> tanks close -> tanks at 3.4 px/m -> maximum zoom on the tanks.
// Measures (written to <outDir>/<label>.json):
//   - texBytes: live bytes of every WebGL texture and renderbuffer allocation (wrapped GL calls;
//     sized formats, mip chains and compressed block sizes counted exactly; RGB8 counted as 4 B/px).
//   - gpuProcessMB: dedicated video memory of the browser's GPU process (Windows "GPU Process
//     Memory" counter), read at the end of the tour.
//   - worst frame (rAF delta) and worst per-frame time spent inside texture upload calls, per step.
// Stills: <outDir>/shots/<label>-<step>.jpg at 2560x1440, DPR 1, HUD hidden, sim paused.
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const [, , label = 'run', base = 'http://localhost:4181', query = '', outDir = '.probe/5.1/ktx'] = process.argv;
const SEED = 7;
const FF_SECONDS = 300;
const MEDIUM_PPM = 3.4;
const CLOSE_ZOOM = 4;
const VIEW = { width: 2560, height: 1440 };
const MARKER = `p${process.pid}x${Date.now()}`;
mkdirSync(`${outDir}/shots`, { recursive: true });

/** Installed before the game runs: wraps WebGL2 allocation and upload calls. */
function glProbe() {
  const P = WebGL2RenderingContext.prototype;
  const BPP = { 0x8058: 4, 0x8c43: 4, 0x8051: 4, 0x8c41: 4, 0x822b: 2, 0x8229: 1, 0x881a: 8, 0x881b: 8, 0x8814: 16, 0x8815: 16, 0x822d: 2, 0x822f: 4, 0x822e: 4, 0x8230: 8, 0x8c3a: 4, 0x8059: 4, 0x8d76: 8, 0x8d70: 16, 0x8236: 4, 0x823a: 4, 0x8234: 2, 0x8232: 1, 0x8d7c: 4, 0x81a5: 2, 0x81a6: 4, 0x8cac: 4, 0x88f0: 4, 0x8cad: 8, 0x8056: 2, 0x8d62: 2, 0x8057: 2, 0x1908: 4, 0x1907: 4, 0x1903: 1, 0x1909: 1, 0x190a: 2 };
  // Compressed formats: bytes per 4x4 block.
  const BLOCK = { 0x8e8c: 16, 0x8e8d: 16, 0x83f0: 8, 0x83f1: 8, 0x83f2: 16, 0x83f3: 16, 0x8c4c: 8, 0x8c4d: 8, 0x8c4e: 16, 0x8c4f: 16, 0x93b0: 16, 0x93d0: 16, 0x9274: 8, 0x9275: 8, 0x9278: 16, 0x9279: 16, 0x8dbb: 8, 0x8dbd: 16 };
  const levelBytes = (f, w, h, d) => (BLOCK[f] ? Math.ceil(w / 4) * Math.ceil(h / 4) * BLOCK[f] * d : w * h * d * (BPP[f] ?? (unknown.add(f), 4)));
  const unknown = new Set();
  const tex = new Map(); // WebGLTexture -> { bytes: Map(key -> bytes), mipped }
  const rbs = new Map();
  const bound = new Map();
  let unit = 0;
  let boundRb = null;
  const s = { uploadMs: 0, uploadMax: 0, uploadMaxCall: '', frameUpload: 0, calls: 0, compressed: 0, formats: {} };
  const rec = (t) => { if (!tex.has(t)) tex.set(t, { bytes: new Map(), mipped: false }); return tex.get(t); };
  const cubeFace = (target) => (target >= 0x8515 && target <= 0x851a ? 0x8513 : target);
  const cur = (target) => bound.get(`${unit}:${cubeFace(target)}`);
  const wrap = (name, fn) => {
    const orig = P[name];
    if (!orig) return;
    P[name] = function (...a) {
      const t0 = performance.now();
      const r = orig.apply(this, a);
      const dt = performance.now() - t0;
      if (fn) fn.call(this, a, r, dt);
      return r;
    };
  };
  const timed = (name) => (a, r, dt) => {
    s.uploadMs += dt; s.frameUpload += dt; s.calls++;
    if (dt > s.uploadMax) { s.uploadMax = dt; s.uploadMaxCall = name; }
  };
  wrap('activeTexture', (a) => { unit = a[0] - 0x84c0; });
  wrap('bindTexture', (a) => { bound.set(`${unit}:${a[0]}`, a[1]); });
  wrap('deleteTexture', (a) => { tex.delete(a[0]); });
  wrap('texStorage2D', (a, r, dt) => {
    const [target, levels, f, w, h] = a; const t = cur(target); if (!t) return;
    let b = 0; for (let l = 0; l < levels; l++) b += levelBytes(f, Math.max(1, w >> l), Math.max(1, h >> l), 1);
    rec(t).bytes.set('s', b * (target === 0x8513 ? 6 : 1)); s.formats[f] = (s.formats[f] ?? 0) + b; timed('texStorage2D')(a, r, dt);
  });
  wrap('texStorage3D', (a, r, dt) => {
    const [target, levels, f, w, h, d] = a; const t = cur(target); if (!t) return;
    let b = 0; for (let l = 0; l < levels; l++) b += levelBytes(f, Math.max(1, w >> l), Math.max(1, h >> l), target === 0x8c1a ? d : Math.max(1, d >> l));
    rec(t).bytes.set('s', b); s.formats[f] = (s.formats[f] ?? 0) + b; timed('texStorage3D')(a, r, dt);
  });
  wrap('texImage2D', (a, r, dt) => {
    const [target, level, f] = a; const t = cur(target); if (!t) return;
    let w = a[3]; let h = a[4];
    if (a.length === 6) { const src = a[5]; w = src.width ?? src.videoWidth; h = src.height ?? src.videoHeight; }
    rec(t).bytes.set(`${target}:${level}`, levelBytes(f, w, h, 1)); timed('texImage2D')(a, r, dt);
  });
  wrap('texImage3D', (a, r, dt) => {
    const [target, level, f, w, h, d] = a; const t = cur(target); if (!t) return;
    rec(t).bytes.set(`${target}:${level}`, levelBytes(f, w, h, d)); timed('texImage3D')(a, r, dt);
  });
  wrap('compressedTexImage2D', (a, r, dt) => {
    const [target, level, f, w, h] = a; const t = cur(target); if (!t) return;
    rec(t).bytes.set(`${target}:${level}`, levelBytes(f, w, h, 1)); s.compressed++; timed('compressedTexImage2D')(a, r, dt);
  });
  wrap('compressedTexImage3D', (a, r, dt) => {
    const [target, level, f, w, h, d] = a; const t = cur(target); if (!t) return;
    rec(t).bytes.set(`${target}:${level}`, levelBytes(f, w, h, d)); s.compressed++; timed('compressedTexImage3D')(a, r, dt);
  });
  for (const n of ['texSubImage2D', 'texSubImage3D', 'compressedTexSubImage2D', 'compressedTexSubImage3D']) wrap(n, timed(n));
  wrap('generateMipmap', (a, r, dt) => { const t = cur(a[0]); if (t) rec(t).mipped = true; timed('generateMipmap')(a, r, dt); });
  wrap('bindRenderbuffer', (a) => { boundRb = a[1]; });
  wrap('deleteRenderbuffer', (a) => { rbs.delete(a[0]); });
  wrap('renderbufferStorage', (a) => { if (boundRb) rbs.set(boundRb, levelBytes(a[1], a[2], a[3], 1)); });
  wrap('renderbufferStorageMultisample', (a) => { if (boundRb) rbs.set(boundRb, levelBytes(a[2], a[3], a[4], 1) * Math.max(1, a[1])); });
  const frames = [];
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    frames.push([now, now - last, s.frameUpload]);
    s.frameUpload = 0;
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.__texProbe = {
    s, frames, unknown,
    totals() {
      let texBytes = 0; let n = 0;
      for (const r of tex.values()) {
        let b = 0; for (const v of r.bytes.values()) b += v;
        if (r.mipped && !r.bytes.has('s')) b *= 4 / 3;
        texBytes += b; n++;
      }
      let rbBytes = 0; for (const v of rbs.values()) rbBytes += v;
      return { texMB: texBytes / 2 ** 20, textures: n, rbMB: rbBytes / 2 ** 20, uploadMs: s.uploadMs, uploadMax: s.uploadMax, uploadMaxCall: s.uploadMaxCall, compressedUploads: s.compressed, unknownFormats: [...unknown] };
    },
    /** Worst frame and worst per-frame upload time since `t0` (ms). */
    window(t0) {
      let worst = 0; let worstUp = 0; let n = 0;
      for (const [t, dt, up] of frames) if (t >= t0) { n++; worst = Math.max(worst, dt); worstUp = Math.max(worstUp, up); }
      return { frames: n, worstFrameMs: worst, worstUploadMs: worstUp };
    },
  };
}

/** The browser process is found by a marker switch on its command line (other Chromium runs may be open). */
function gpuProcessMB(marker) {
  const ps = `$ProgressPreference = 'SilentlyContinue'; $b = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '${marker}' -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1; $g = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '--type=gpu-process' -and $_.ParentProcessId -eq $b.ProcessId } | Select-Object -First 1; if ($g) { $c = (Get-Counter "\\GPU Process Memory(pid_$($g.ProcessId)_*)\\Dedicated Usage").CounterSamples | Measure-Object CookedValue -Sum; [math]::Round($c.Sum / 1MB, 1) } else { -1 }`;
  // Encoded so the marker does not appear literally on this PowerShell's own command line.
  const enc = Buffer.from(ps, 'utf16le').toString('base64');
  try {
    return Number(execSync(`powershell -NoProfile -EncodedCommand ${enc}`).toString().trim());
  } catch (err) {
    process.stderr.write(`gpu process memory not read: ${String(err)}\n`);
    return -1;
  }
}

const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', `--lwg-texprobe=${MARKER}`],
});
const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`.slice(0, 300)); });
page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`); });
// QUALITY=medium|low runs another tier (set before load: the ground texture size is chosen at start).
const QUALITY = process.env.QUALITY ?? 'high';
await page.addInitScript((q) => { try { const k = 'lwg.settings'; const v = JSON.parse(localStorage.getItem(k) ?? '{}'); localStorage.setItem(k, JSON.stringify({ ...v, quality: q })); } catch { /* private mode */ } }, QUALITY);
await page.addInitScript(glProbe);
const t0 = Date.now();
await page.goto(`${base}/?quick&map=gen&seed=${SEED}&spectate${query ? `&${query}` : ''}`);
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 120000 });
await page.waitForFunction(() => { const r = window.__game.renderer; return (!r.units.art || r.units.art.loaded) && (!r.buildingArt || r.buildingArt.loaded); }, null, { timeout: 120000 });
const loadMs = Date.now() - t0;
await page.evaluate((q) => { const g = window.__game; g.renderer.setQualityMode(q); g.ctx.hudHidden = true; g.ctx.paused = true; }, QUALITY);
await page.waitForTimeout(3000);
const startup = await page.evaluate(() => window.__texProbe.window(0));
await page.evaluate((s) => window.__game.fastForward(s, 900000), FF_SECONDS);
await page.evaluate(() => { window.__game.ctx.paused = true; });
await page.waitForTimeout(500);

const spots = await page.evaluate(() => {
  const g = window.__game; const w = g.match.world; const t = w.terrain;
  let front = null; let bn = -1;
  for (const u of w.units.values()) {
    let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++;
    if (n > bn) { bn = n; front = { x: u.pos.x, z: u.pos.z }; }
  }
  const town = [...w.objectives].filter((o) => o.kind !== 'point').sort((a, b) => b.radius - a.radius)[0];
  const bridge = t.bridges.filter((b) => b.kind !== 'pontoon').sort((a, b) => Math.hypot(a.x - t.width / 2, a.z - t.depth / 2) - Math.hypot(b.x - t.width / 2, b.z - t.depth / 2))[0];
  const isTank = (u) => u.def.kind === 'vehicle' && /tank|panzer|assault|td|armou?r/i.test(u.def.id);
  let tanks = null; let tn = -1;
  for (const u of w.units.values()) {
    if (!isTank(u)) continue;
    let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 60)) if (o.owner === u.owner && isTank(o)) n++;
    if (n > tn) { tn = n; tanks = { x: u.pos.x, z: u.pos.z }; }
  }
  return { centre: { x: t.width / 2, z: t.depth / 2 }, minZoom: g.renderer.rig.minZoom, front, tanks, town: town ? { x: town.pos.x, z: town.pos.z } : null, bridge: bridge ? { x: bridge.x, z: bridge.z } : null };
});
// Zoom that gives MEDIUM_PPM (pixels per metre is linear in zoom).
const mediumZoom = await page.evaluate((ppm) => { const r = window.__game.renderer; return r.rig.zoomTarget * ppm / r.pixelsPerMetre(); }, MEDIUM_PPM);

const steps = [];
async function step(name, spot, zoom, elev) {
  if (!spot) { steps.push({ name, skipped: true }); return; }
  const tStart = await page.evaluate(() => performance.now());
  await page.evaluate(([s, z, e]) => { const rig = window.__game.renderer.rig; rig.lookAt(s.x, s.z); rig.setZoom(z); rig.setElevation(e); }, [spot, zoom, elev]);
  await page.waitForFunction(() => { const rig = window.__game.renderer.rig; return Math.abs(rig.zoom / rig.zoomTarget - 1) < 0.002 && Math.abs(rig.elevationDeg - rig.elevationGoal) < 0.1; }, null, { timeout: 20000, polling: 'raf' });
  await page.waitForTimeout(1500);
  const win = await page.evaluate((t) => window.__texProbe.window(t), tStart);
  const ppm = await page.evaluate(() => window.__game.renderer.pixelsPerMetre());
  await page.screenshot({ path: `${outDir}/shots/${label}-${name}.jpg`, type: 'jpeg', quality: 92 });
  steps.push({ name, ppm: +ppm.toFixed(2), ...win });
}
await step('01-overview', spots.centre, spots.minZoom, 60);
await step('02-town-medium', spots.town, mediumZoom, 45);
await step('03-town-close', spots.town, CLOSE_ZOOM, 40);
await step('04-front-medium', spots.front, mediumZoom, 45);
await step('05-units-close', spots.front, CLOSE_ZOOM, 40);
await step('06-bridge-medium', spots.bridge, mediumZoom, 50);
await step('07-tanks-close', spots.tanks, CLOSE_ZOOM, 40);
await step('08-tanks-medium', spots.tanks, mediumZoom, 45);
await step('09-max-zoom', spots.tanks, 1e6, 40);
await page.waitForTimeout(2000);
const totals = await page.evaluate(() => window.__texProbe.totals());
const info = await page.evaluate(() => {
  const r = window.__game.renderer; const gt = r.terrainView.groundTextures;
  const desc = (t) => (t ? { w: t.image.width, layers: t.image.depth, compressed: !!t.isCompressedArrayTexture, mips: t.mipmaps?.length ?? null } : null);
  return { textures: r.renderer.info.memory.textures, geometries: r.renderer.info.memory.geometries, quality: r.quality.level, groundAlbedo: desc(gt?.uGAlb.value), groundNormal: desc(gt?.uGNor.value) };
});
const gpuMB = gpuProcessMB(MARKER);
const result = { label, query, loadMs, startup, steps, totals, threeInfo: info, gpuProcessMB: gpuMB, spots, errors: errors.slice(0, 20) };
writeFileSync(`${outDir}/${label}.json`, `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ label, quality: info.quality, ground: [info.groundAlbedo, info.groundNormal], loadMs, gpuProcessMB: gpuMB, texMB: +totals.texMB.toFixed(1), rbMB: +totals.rbMB.toFixed(1), uploadMax: +totals.uploadMax.toFixed(1), uploadMaxCall: totals.uploadMaxCall, startupWorst: startup, steps: steps.map((s) => [s.name, s.ppm, +(s.worstFrameMs ?? 0).toFixed(1), +(s.worstUploadMs ?? 0).toFixed(1)]), errors: errors.length })}\n`);
await browser.close();
