// 5.0 Phase 1a: attributes triangles and draw calls per frame to their scene source (terrain
// tiles, vegetation, scatter, settlements, structures, rail, units, effects, ...), split into the
// shadow-map pass and the main pass, at the BASELINE bands and the player's start view.
// It wraps WebGLRenderer.renderBufferDirect (every draw of every pass goes through it) and reads
// renderer.info around each call. The war is paused while sampling so every band sees one
// frozen moment. Usage (static build served as for perf-browser.mjs):
//   PERF_URL=http://localhost:4174 BROWSER_EXE=<chrome> node scripts/perf-attrib.mjs [seed=7] [ff=900] [frames=64]
// DIET=off adds `?diet=off` (Phase 1a cuts disabled); CAM=ortho|perspective as elsewhere.
import { chromium } from 'playwright-core';

const [, , seedArg = '7', ffArg = '900', framesArg = '64'] = process.argv;
const frames = Number(framesArg);
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
// VIEWPORT=WxH (default 1600x900), e.g. 2560x1440 for the reference resolution.
const [vpW, vpH] = (process.env.VIEWPORT ?? '1600x900').split('x').map(Number);
const page = await browser.newPage({ viewport: { width: vpW, height: vpH }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const base = process.env.PERF_URL ?? 'http://localhost:5173';
const cam = process.env.CAM ? `&cam=${process.env.CAM}` : '';
const diet = process.env.DIET ? `&diet=${process.env.DIET}` : '';
// BUILDINGS=old keeps the 4.x buildings (`?buildings=old`); the authored ones are counted as "buildings".
const buildings = process.env.BUILDINGS ? `&buildings=${process.env.BUILDINGS}` : '';
// VEG=old keeps the 4.x vegetation (`?veg=old`); the 5.0 one is counted as "vegetation (5.0)".
const veg = process.env.VEG ? `&veg=${process.env.VEG}` : '';
// TRAINS=old / FORTS=old keep the 4.x trains and track / fortifications (5.0 trains and fortifications).
const trainsQ = (process.env.TRAINS ? `&trains=${process.env.TRAINS}` : '') + (process.env.FORTS ? `&forts=${process.env.FORTS}` : '');
await page.goto(`${base}/?quick&map=gen&seed=${seedArg}&spectate${cam}${diet}${buildings}${veg}${trainsQ}`);
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 120000 });
await page.waitForFunction(() => { const a = window.__game.renderer.buildingArt; return !a || a.loaded; }, null, { timeout: 120000 });
await page.waitForFunction(() => { const v = window.__game.renderer.terrainView.vegetation; return !v || v.loaded; }, null, { timeout: 120000 });
await page.waitForFunction(() => { const r = window.__game.renderer; const a = r.railField.art; const f = r.structureViews.art; return (!a || a.loaded || a.failed) && (!f || f.loaded); }, null, { timeout: 120000 });
await page.evaluate(([s]) => window.__game.fastForward(s, 900000), [Number(ffArg)]);
await page.waitForTimeout(500);
await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.paused = true; });

const VIEWS = {
  overview: () => { const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45); },
  mid: () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    let best = null; let bn = -1;
    for (const u of w.units.values()) {
      let n = 0;
      for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++;
      if (n > bn) { bn = n; best = u; }
    }
    if (best) rig.lookAt(best.pos.x, best.pos.z);
    rig.setZoom(0.7); rig.setElevation(45);
  },
  close: () => { window.__game.renderer.rig.setZoom(1.75); },
  // The player's opening camera (game.ts): slot 0's city, zoom 1, facing the city's forward heading.
  start: () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const c = w.cityOf(0);
    rig.lookAt(c.hq.x * 0.45 + c.vanguard[1].x * 0.55, c.hq.z * 0.45 + c.vanguard[1].z * 0.55);
    rig.faceHeading((c.forwardDeg * Math.PI) / 180, true);
    rig.setZoom(1); rig.setElevation(45);
  },
};

// TOWN=1 (5.0 Phase 5): also the biggest town at the mid and close zoom (the building worst case).
if (process.env.TOWN === '1') {
  // Page functions are serialised: no closures, so the zoom is written out in each.
  VIEWS['town-mid'] = () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const t = [...w.objectives].filter((o) => o.kind !== 'point').sort((a, b) => b.radius - a.radius)[0];
    rig.lookAt(t.pos.x, t.pos.z); rig.setZoom(0.7); rig.setElevation(45);
  };
  VIEWS['town-close'] = () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const t = [...w.objectives].filter((o) => o.kind !== 'point').sort((a, b) => b.radius - a.radius)[0];
    rig.lookAt(t.pos.x, t.pos.z); rig.setZoom(1.75); rig.setElevation(45);
  };
}
// FOREST=1 (5.0 vegetation): the densest forest at the mid and close zoom.
if (process.env.FOREST === '1') {
  const forestAt = () => {
    const t = window.__game.match.world.terrain; let best = { x: t.width / 2, z: t.depth / 2 }; let bn = -1;
    for (let z = 150; z < t.depth - 150; z += 50) for (let x = 150; x < t.width - 150; x += 50) {
      let n = 0; for (let dz = -150; dz <= 150; dz += 30) for (let dx = -150; dx <= 150; dx += 30) if (t.groundAt(x + dx, z + dz) === 2) n++;
      if (n > bn) { bn = n; best = { x, z }; }
    }
    return best;
  };
  VIEWS['forest-mid'] = new Function(`const p = (${forestAt.toString()})(); const rig = window.__game.renderer.rig; rig.lookAt(p.x, p.z); rig.setZoom(0.7); rig.setElevation(45);`);
  VIEWS['forest-close'] = new Function(`const p = (${forestAt.toString()})(); const rig = window.__game.renderer.rig; rig.lookAt(p.x, p.z); rig.setZoom(1.75); rig.setElevation(45);`);
}
// RAIL=1 / FORT=1 (5.0 trains and fortifications): a running train and the densest structure cluster, close.
if (process.env.RAIL === '1') {
  VIEWS['rail-close'] = () => {
    const g = window.__game; const st = g.match.world.transport; const rig = g.renderer.rig;
    const t = st.trains.find((o) => o.state === 'running') ?? st.trains[0];
    const l = st.lines[0]; const p = t ? t.pos : l.pts[Math.floor(l.pts.length / 2)];
    rig.lookAt(p.x, p.z); rig.setZoom(1.75); rig.setElevation(45);
  };
}
if (process.env.FORT === '1') {
  VIEWS['fort-close'] = () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    const all = [...w.forts.filter((f) => f.kind === 'pillbox' || f.kind === 'bunker'), ...(w.econ ?? [])];
    let best = all[0]; let bn = -1;
    for (const a of all) { let n = 0; for (const b of all) if (Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z) < 150) n++; if (n > bn) { bn = n; best = a; } }
    rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(1.75); rig.setElevation(45);
  };
}
const only = process.env.VIEWS ? process.env.VIEWS.split(',') : null;
for (const [name, setup] of Object.entries(VIEWS)) {
  if (only && !only.includes(name)) continue;
  await page.evaluate(setup);
  await page.waitForTimeout(1500);
  const out = await page.evaluate(async (n) => {
    const g = window.__game; const r = g.renderer; const gl = r.renderer; const info = gl.info;
    // Name the unit batches by model key (debug labels only; nothing reads Object3D.name). A
    // growing batch replaces its mesh, so this runs per view.
    for (const map of [r.units.batches, r.units.wreckBatches]) for (const [k, b] of map) b.mesh.name = map === r.units.batches ? k : `wreck:${k}`;
    const roots = new Map();
    const tv = r.terrainView;
    const add = (o, label) => { if (o) roots.set(o, label); };
    add(tv.group.children[0], 'terrain tiles');
    add(tv.water?.mesh, 'water'); add(tv.forests.group ?? tv.forests, 'vegetation'); add(tv.scatter, 'scatter'); add(tv.settlements.group, 'settlements');
    add(tv.vegetation?.group, 'vegetation (5.0)'); add(tv.cover?.group, 'ground cover');
    for (const c of tv.group.children) if (!roots.has(c)) roots.set(c, c.children.length > 1 && c.children.every((k) => k.type === 'Mesh' && !k.geometry?.index) ? 'table base' : 'bridges/base');
    add(r.buildingArt?.group, 'buildings');
    add(r.units.group, 'units'); add(r.effects.group, 'effects'); add(r.fieldWorks.group, 'field works');
    add(r.structureViews.group, 'structures'); add(r.extraViews.group, 'econ structures'); add(r.railField.group, 'rail');
    add(r.objectiveMarkers.group, 'objective markers'); add(r.opArrows.mesh, 'op arrows'); add(r.orderLines.group, 'order lines');
    add(r.frontLines.mesh, 'front lines'); add(r.overlayGroup, 'overlays');
    const labelOf = (o) => {
      let child = null;
      for (let p = o; p; p = p.parent) {
        const l = roots.get(p);
        if (l !== undefined) {
          let sub = '';
          if (child) {
            const idx = p.children.indexOf(child);
            sub = child.name || `${child.isInstancedMesh ? 'inst' : child.type}#${idx}`;
          }
          return { root: l, sub };
        }
        child = p;
      }
      return { root: o.parent === r.scene ? 'scene (cities/forts/pontoons/markers)' : 'other', sub: '' };
    };
    const acc = new Map();
    const orig = gl.renderBufferDirect;
    const shadowCam = r.sun.shadow.camera;
    let shadowFrames = 0; let sawShadow = false;
    gl.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
      const t0 = info.render.triangles; const c0 = info.render.calls;
      const res = orig.call(this, camera, scene, geometry, material, object, group);
      const pass = camera === shadowCam ? 'shadow' : camera === r.rig.camera ? 'main' : 'post';
      if (pass === 'shadow') sawShadow = true;
      const { root, sub } = pass === 'post' ? { root: 'post (tilt-shift)', sub: '' } : labelOf(object);
      const key = `${pass}|${root}`;
      let e = acc.get(key);
      if (!e) acc.set(key, (e = { tris: 0, calls: 0, subs: new Map() }));
      e.tris += info.render.triangles - t0; e.calls += info.render.calls - c0;
      if (sub) {
        const s = e.subs.get(sub) ?? { tris: 0, calls: 0, inst: object.count ?? 1 };
        s.tris += info.render.triangles - t0; s.calls += info.render.calls - c0;
        e.subs.set(sub, s);
      }
      return res;
    };
    const origFrame = r.frame;
    r.frame = function (...a) { sawShadow = false; const res = origFrame.apply(this, a); if (sawShadow) shadowFrames++; return res; };
    for (let k = 0; k < n; k++) await new Promise((res) => requestAnimationFrame(res));
    gl.renderBufferDirect = orig; r.frame = origFrame;
    const rows = [...acc.entries()].map(([k, v]) => ({ key: k, tris: v.tris / n, calls: v.calls / n, subs: [...v.subs.entries()].map(([s, x]) => ({ s, tris: x.tris / n, calls: x.calls / n })).sort((a, b) => b.tris - a.tris).slice(0, 6) }));
    rows.sort((a, b) => b.tris - a.tris);
    const rig = r.rig;
    return { rows, shadowFrames, ppm: r.pixelsPerMetre(), zoom: rig.zoom, yaw: rig.yaw, elev: rig.elevationDeg, sc: { l: r.sun.shadow.camera.left, t: r.sun.shadow.camera.top } };
  }, frames);
  const totalTris = out.rows.reduce((a, r) => a + r.tris, 0);
  const totalCalls = out.rows.reduce((a, r) => a + r.calls, 0);
  console.log(`\n[${name}] ppm ${out.ppm.toFixed(2)} zoom ${out.zoom.toFixed(2)} yaw ${out.yaw.toFixed(2)} elev ${out.elev.toFixed(0)} | shadow box half ${out.sc.l.toFixed(0)}x${out.sc.t.toFixed(0)} | ${frames} frames, ${out.shadowFrames} with a shadow pass | per frame avg: tris ${(totalTris / 1e3).toFixed(0)}k calls ${totalCalls.toFixed(0)}`);
  for (const row of out.rows) {
    console.log(`  ${row.key.padEnd(48)} tris ${(row.tris / 1e3).toFixed(1).padStart(8)}k  calls ${row.calls.toFixed(1).padStart(6)}  | ${row.subs.map((s) => `${s.s} ${(s.tris / 1e3).toFixed(0)}k/${s.calls.toFixed(1)}`).join(', ')}`);
  }
}
if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
