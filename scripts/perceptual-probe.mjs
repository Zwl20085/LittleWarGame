// Perceptual rendering scripts, page side: whole-frame GPU totals and per-label GPU laps
// (sequential EXT_disjoint_timer_query_webgl2 queries), installed as window.__pp. Shared by
// perceptual-frame.mjs and perceptual-ruler.mjs; serialised into the page (no closures).
export /** Page side: whole-frame GPU totals and per-label laps (sequential timer queries). */
function installProbe() {
  const g = window.__game; const r = g.renderer; const gl = r.renderer.getContext(); const three = r.renderer;
  const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!tq) throw new Error('EXT_disjoint_timer_query_webgl2 not exposed');
  // The 5.0 stats overlay (ui/statsOverlay.ts) wraps renderer.frame in its own TIME_ELAPSED query; one
  // query of a target may be active at a time, so ours would fail to begin. Measurement pages turn its timer off.
  if (g.stats) g.stats.timer = null;
  const raf = () => new Promise((res) => requestAnimationFrame(res));
  const stats = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0; return { avg: a.reduce((x, y) => x + y, 0) / Math.max(1, a.length), med: q(0.5), p95: q(0.95) }; };
  const drain = async (pending, sink, frames = 12) => {
    for (let k = 0; k < frames && pending.length; k++) {
      await raf();
      while (pending.length && gl.getQueryParameter(pending[0].q, gl.QUERY_RESULT_AVAILABLE)) {
        const p = pending.shift();
        if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) sink(p, gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6); else sink(p, NaN);
        gl.deleteQuery(p.q);
      }
    }
  };
  const tv = r.terrainView; const pipe = r.pipeline; const fxp = r.effects.sys.pass;
  const roots = new Map();
  const add = (o, label) => { if (o) roots.set(o, label); };
  add(tv.group.children[0], 'ground'); add(tv.water?.mesh, 'water'); add(tv.forests.group ?? tv.forests, 'vegetation (4.x)'); add(tv.scatter, 'scatter');
  add(tv.settlements.group, 'settlements (4.x)'); add(tv.vegetation?.group, 'vegetation'); add(tv.cover?.group, 'ground cover');
  for (const c of tv.group.children) if (!roots.has(c)) roots.set(c, 'ground (table/bridges)');
  add(r.buildingArt?.group, 'buildings'); add(r.units.group, 'units'); add(r.effects.group, 'effects (scene)'); add(r.fieldWorks.group, 'field works');
  add(r.structureViews.group, 'structures'); add(r.extraViews.group, 'structures'); add(r.railField.group, 'rail'); add(r.objectiveMarkers.group, 'markers');
  add(fxp?.halfScene, 'fx translucent half-res'); add(fxp?.fullScene, 'fx translucent full-res'); add(r.ink, 'ink (native)');
  const postMat = new Map();
  if (pipe) {
    for (const [k, l] of [['aoMat', 'AO'], ['aoBlurMat', 'AO'], ['prefilterMat', 'bloom'], ['downMat', 'bloom'], ['upMat', 'bloom'], ['dofPreMat', 'DOF'], ['dofGatherMat', 'DOF'], ['compMat', 'composite']]) postMat.set(pipe[k], `post: ${l}`);
    postMat.set(pipe.upscaler.material, 'post: upscale');
  }
  const labelOf = (o) => {
    for (let p = o; p; p = p.parent) { const l = roots.get(p); if (l !== undefined) return l; }
    return o.parent === r.scene ? 'scene misc (cities/forts/rings)' : 'other';
  };
  let cur = null; let pending = [];
  const lap = (label) => {
    if (cur && cur.label === label) return;
    if (cur) { gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(cur); }
    const q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); cur = { label, q, frame: frameNo };
  };
  let frameNo = 0;
  // Extra lap boundaries from other scripts (e.g. clears, uploads), active only while laps() runs.
  let lapping = false;
  window.__ppLap = (label) => { if (lapping) lap(label); };
  const shadowCam = () => r.sun.shadow.camera;
  const sceneName = (s) => (s === r.scene ? 'scene pass' : s === r.ink ? 'ink' : s && s.isMesh ? 'post' : s === fxp?.halfScene || s === fxp?.fullScene || s === fxp?.quadScene ? 'fx' : 'offscreen (scars/bakes)');
  window.__pp = {
    async total(n) {
      const gpu = []; const cpu = []; const pend = []; let disjoint = 0;
      const of = r.frame;
      let blocked = 0;
      r.frame = function (...a) { gl.getError(); const q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); const ok = gl.getError() === gl.NO_ERROR; const t = performance.now(); const res = of.apply(this, a); cpu.push(performance.now() - t); if (ok) { gl.endQuery(tq.TIME_ELAPSED_EXT); pend.push({ q }); } else { gl.deleteQuery(q); blocked++; } return res; };
      const t0 = performance.now();
      for (let k = 0; k < n; k++) { await raf(); while (pend.length && gl.getQueryParameter(pend[0].q, gl.QUERY_RESULT_AVAILABLE)) { const p = pend.shift(); if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) gpu.push(gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6); else disjoint++; gl.deleteQuery(p.q); } }
      const interval = (performance.now() - t0) / n;
      await drain(pend, (_p, ms) => { if (ms === ms) gpu.push(ms); else disjoint++; });
      r.frame = of;
      const s = stats(gpu);
      // disjoint: frames whose timer was discarded (GPU clock changed mid-query, e.g. thermal throttling).
      return { gpu: s.avg, med: s.med, p95: s.p95, n: gpu.length, disjoint, blocked, cpu: stats(cpu).avg, interval };
    },
    async laps(n) {
      const acc = new Map(); let disjoint = 0; let lapsN = 0; const f0 = frameNo; let fEnd = 0;
      lapping = true;
      const sink = (p, ms) => { if (ms !== ms) { disjoint++; return; } acc.set(p.label, (acc.get(p.label) ?? 0) + ms); lapsN++; };
      const origRBD = three.renderBufferDirect; const origRender = three.render; const of = r.frame;
      const water = tv.water?.mesh?.children ?? []; const origWB = water[0]?.onBeforeRender;
      three.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
        const pm = postMat.get(material);
        lap(pm ?? (object === fxp?.quad ? 'fx upsample' : `${camera === shadowCam() ? 'shadow' : 'main'}: ${labelOf(object)}`));
        return origRBD.call(this, camera, scene, geometry, material, object, group);
      };
      three.render = function (scene, camera) { const nm = sceneName(scene); lap(`clear/setup: ${nm}`); const res = origRender.call(this, scene, camera); lap(`resolve/other: ${nm}`); return res; };
      for (const w of water) w.onBeforeRender = function (...a) { lap('main: water (screen copy)'); return origWB.apply(this, a); };
      r.frame = function (...a) { frameNo++; lap('cpu-side frame start'); const res = of.apply(this, a); lap('between frames'); return res; };
      for (let k = 0; k < n; k++) { await raf(); while (pending.length && gl.getQueryParameter(pending[0].q, gl.QUERY_RESULT_AVAILABLE)) { const p = pending.shift(); sink(p, gl.getParameter(tq.GPU_DISJOINT_EXT) ? NaN : gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(p.q); } }
      fEnd = frameNo; lapping = false;
      r.frame = of; three.renderBufferDirect = origRBD; three.render = origRender; for (const w of water) w.onBeforeRender = origWB;
      if (cur) { gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(cur); cur = null; }
      await drain(pending, sink);
      // Per RENDERED frame (renderer.frame calls), not per rAF: the two differ while the game runs live.
      const frames = Math.max(1, fEnd - f0);
      const rows = {}; let sum = 0;
      for (const [k, v] of acc) { rows[k] = v / frames; if (k !== 'between frames') sum += v / frames; }
      return { rows, sum, n, frames, disjoint, lapsPerFrame: lapsN / frames, ppm: r.pixelsPerMetre() };
    },
  };
}
