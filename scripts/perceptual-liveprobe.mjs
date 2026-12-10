// Perceptual rendering, live measurement page side (installed as window.__live; serialised into the
// page, so no closures over module scope). Per frame: rAF interval, main-thread sections, worker
// message deserialise + apply, GL upload / compile calls, draws per pass, renderer.info, GPU timer.
// Read only: wraps instance methods of the running game, never changes what it draws.
export function installLiveProbe() {
  const g = window.__game; const r = g.renderer; const three = r.renderer; const gl = three.getContext();
  const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const cur = {};
  const cnt = {};
  let on = false;
  const add = (o, k, v) => { o[k] = (o[k] ?? 0) + v; };
  const wrap = (obj, key, label) => {
    if (!obj || typeof obj[key] !== 'function') return;
    const orig = obj[key];
    obj[key] = function (...a) {
      if (!on) return orig.apply(this, a);
      const t = performance.now();
      try { return orig.apply(this, a); } finally { add(cur, label, performance.now() - t); }
    };
  };
  wrap(r, 'frame', 'renderer.frame (total)');
  wrap(r.units, 'sync', 'units.sync');
  for (const k of ['handleAll', 'update', 'syncProjectiles']) wrap(r.effects, k, 'effects');
  wrap(r.labels, 'draw', 'labels/counters text');
  wrap(r.counters, 'draw', 'labels/counters text');
  wrap(r.orderLines, 'drawLabels', 'labels/counters text');
  wrap(r, 'drawOverlays', 'overlays (route lines)');
  wrap(r, 'syncForts', 'forts/structures');
  wrap(r.railField, 'update', 'rail');
  wrap(r.terrainView.vegetation, 'frame', 'vegetation');
  wrap(r.buildingArt, 'frame', 'buildings');
  wrap(r.terrainView.water, 'update', 'water');
  wrap(r.terrainView.scars, 'update', 'ground scars');
  wrap(r, 'paintFront', 'front paint');
  wrap(three, 'render', 'three render calls');
  wrap(three.shadowMap, 'render', 'three render: shadow pass');
  wrap(g.audio, 'update', 'audio');
  wrap(g.cues, 'update', 'cues');
  wrap(g.hud, 'refresh', 'hud refresh');
  wrap(g.host, 'onMessage', 'worker msg apply');
  // The payload is deserialised lazily on the first read of e.data, before onMessage runs.
  let msgs = 0;
  let sizeHook = null;
  g.host.worker.onmessage = (e) => {
    const t = performance.now();
    const d = e.data;
    if (on) { add(cur, 'worker msg deserialise', performance.now() - t); msgs++; }
    if (sizeHook) sizeHook(d);
    g.host.onMessage(d);
  };
  // GL uploads and compiles (counts, bytes, ms) per frame.
  const glWrap = (name, kind, bytesOf) => {
    const orig = gl[name];
    if (typeof orig !== 'function') return;
    gl[name] = function (...a) {
      if (!on) return orig.apply(this, a);
      const t = performance.now();
      const res = orig.apply(this, a);
      add(cnt, `${kind} calls`, 1); add(cnt, `${kind} ms`, performance.now() - t);
      const b = bytesOf ? bytesOf(a) : 0; if (b) add(cnt, `${kind} bytes`, b);
      return res;
    };
  };
  const viewBytes = (a) => { for (const x of a) if (x && x.byteLength !== undefined) return x.byteLength; return 0; };
  for (const n of ['texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D', 'compressedTexImage2D', 'compressedTexSubImage2D']) glWrap(n, 'texture upload', viewBytes);
  glWrap('bufferData', 'buffer upload', (a) => (typeof a[1] === 'number' ? a[1] : viewBytes(a)));
  glWrap('bufferSubData', 'buffer upload', (a) => (a[2] && typeof a[4] === 'number' && a[4] > 0 ? a[4] * (a[2].BYTES_PER_ELEMENT ?? 1) : viewBytes(a)));
  glWrap('compileShader', 'shader compile');
  glWrap('linkProgram', 'program link');
  const shadowCam = () => r.sun.shadow.camera;
  const rbd = three.renderBufferDirect;
  three.renderBufferDirect = function (camera, ...rest) {
    if (on) add(cnt, camera === shadowCam() ? 'draws: shadow' : camera === r.rig.camera ? 'draws: main' : 'draws: post/fx', 1);
    return rbd.call(this, camera, ...rest);
  };
  const longTasks = [];
  try { new PerformanceObserver((l) => { if (on) for (const e of l.getEntries()) longTasks.push(e.duration); }).observe({ type: 'longtask', buffered: false }); } catch { /* unsupported */ }
  const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0; };
  const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  const statsOf = (frames, get) => { const a = frames.map(get); return { mean: mean(a), p99: q(a, 0.99) }; };
  const msgMs = (f) => (f.sec['worker msg apply'] ?? 0) + (f.sec['worker msg deserialise'] ?? 0);

  function summarise(frames, gpu, t0, t1, msgCount) {
    const iv = frames.map((f) => f.interval);
    const sections = {};
    for (const k of new Set(frames.flatMap((f) => Object.keys(f.sec)))) sections[k] = statsOf(frames, (f) => f.sec[k] ?? 0);
    sections['rest of interval (browser, GC, compositor, idle)'] = statsOf(frames, (f) => f.interval - (f.sec['game.frame (total)'] ?? 0) - msgMs(f));
    const counters = {};
    for (const k of new Set(frames.flatMap((f) => Object.keys(f.cnt)))) counters[k] = statsOf(frames, (f) => f.cnt[k] ?? 0);
    for (const k of ['calls', 'triangles', 'programs', 'geometries', 'textures']) counters[`info.${k}`] = statsOf(frames, (f) => f.info[k]);
    const slowShare = (a) => a.filter((f) => f.interval > 16.7).length / Math.max(1, a.length);
    const withMsg = frames.filter((f) => msgMs(f) > 0); const noMsg = frames.filter((f) => msgMs(f) === 0);
    const withGc = frames.filter((f) => f.gcMB > 0.5); const noGc = frames.filter((f) => f.gcMB <= 0.5);
    const slowF = frames.filter((f) => f.interval > 16.7); const fastF = frames.filter((f) => f.interval <= 16.7);
    const gpuOf = (a) => { const v = a.map((f) => f.gpu?.ms).filter((x) => Number.isFinite(x)); return { mean: mean(v), n: v.length }; };
    // Slow vs fast: mean of every section on each, and each section's share of the extra time.
    const secMean = (a, k) => mean(a.map((f) => f.sec[k] ?? 0));
    const secKeys = [...new Set(frames.flatMap((f) => Object.keys(f.sec)))];
    const extra = secMean(slowF, 'game.frame (total)') - secMean(fastF, 'game.frame (total)');
    const slowVsFast = secKeys.map((k) => ({ k, slow: secMean(slowF, k), fast: secMean(fastF, k) }))
      .map((x) => ({ ...x, share: extra > 0 ? (x.slow - x.fast) / extra : 0 })).sort((a, b) => (b.slow - b.fast) - (a.slow - a.fast));
    // Periodicity: gaps (in frames) between consecutive slow frames, and slow share by frames since the last worker message.
    const slowIdx = frames.map((f, i) => (f.interval > 16.7 ? i : -1)).filter((i) => i >= 0);
    const gapHist = {};
    for (let i = 1; i < slowIdx.length; i++) { const d = Math.min(12, slowIdx[i] - slowIdx[i - 1]); gapHist[d] = (gapHist[d] ?? 0) + 1; }
    const sinceMsg = {};
    let since = 99;
    for (const f of frames) {
      since = msgMs(f) > 0 ? 0 : since + 1;
      const b = Math.min(6, since);
      const e = sinceMsg[b] ?? { n: 0, slow: 0 };
      e.n++; if (f.interval > 16.7) e.slow++;
      sinceMsg[b] = e;
    }
    const quant = { slowMedian: q(slowF.map((f) => f.interval), 0.5), fastMedian: q(fastF.map((f) => f.interval), 0.5), gpuSlow: gpuOf(slowF), gpuFast: gpuOf(fastF) };
    const edges = [8, 10, 12, 14, 16.7, 20, 25, 33, 50, 100, Infinity];
    const hist = edges.map((e, i) => [Number.isFinite(e) ? `<${e}` : '>=100', iv.filter((x) => x < e && (i === 0 || x >= edges[i - 1])).length]);
    const slow = frames.filter((f) => f.interval > 16.7).sort((a, b) => b.interval - a.interval).slice(0, 10).map((f) => {
      const rest = f.interval - (f.sec['game.frame (total)'] ?? 0) - msgMs(f);
      const parts = Object.entries({ ...f.sec, 'rest (browser/GC)': rest }).filter(([k]) => !k.includes('(total)') && k !== 'three render calls').sort((a, b) => b[1] - a[1]).slice(0, 4);
      const up = ['texture upload', 'buffer upload', 'shader compile', 'program link'].filter((k) => f.cnt[`${k} calls`]).map((k) => `${k} x${f.cnt[`${k} calls`]} ${((f.cnt[`${k} bytes`] ?? 0) / 1024).toFixed(0)} KB ${(f.cnt[`${k} ms`] ?? 0).toFixed(1)} ms`);
      return { interval: f.interval, msg: msgMs(f) > 0, gcMB: f.gcMB, top: `game.frame ${(f.sec['game.frame (total)'] ?? 0).toFixed(1)}, three render ${(f.sec['three render calls'] ?? 0).toFixed(1)} (shadow ${(f.sec['three render: shadow pass'] ?? 0).toFixed(1)}); ${parts.map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ')}${up.length ? ` | ${up.join('; ')}` : ''}` };
    });
    return {
      n: iv.length, interval: { mean: mean(iv), p50: q(iv, 0.5), p95: q(iv, 0.95), p99: q(iv, 0.99), max: Math.max(...iv) }, over16: iv.filter((x) => x > 16.7).length, hist,
      gpu: { mean: mean(gpu), p95: q(gpu, 0.95) }, lag: mean(frames.map((f) => f.lag)), msgPerSec: (msgCount / (t1 - t0)) * 1000,
      snapSplit: { withMsg: withMsg.length, slowWithMsg: slowShare(withMsg), noMsg: noMsg.length, slowNoMsg: slowShare(noMsg) },
      quant, slowVsFast, gapHist, sinceMsg,
      gcSplit: { withGc: withGc.length, slowWithGc: slowShare(withGc), noGc: noGc.length, slowNoGc: slowShare(noGc), gcMBPerSec: (frames.reduce((x, f) => x + f.gcMB, 0) / Math.max(1, frames.reduce((x, f) => x + f.interval, 0))) * 1000 },
      sections, counters, slow, longTasks: [...longTasks], ppm: r.pixelsPerMetre(), units: g.match.world.units.size, speed: g.ctx.speed,
    };
  }

  // Upload attribution: buffer attributes / textures whose version changed between frames (what three
  // re-uploads), by owner. Scans the scene each frame, so it runs in its own untimed segment.
  const roots = new Map();
  const tv = r.terrainView;
  const root = (o, l) => { if (o) roots.set(o, l); };
  root(tv.group, 'ground/terrain'); root(tv.water?.mesh, 'water'); root(tv.vegetation?.group, 'vegetation'); root(tv.scatter, 'scatter');
  root(tv.settlements?.group, 'settlements (4.x)'); root(tv.cover?.group, 'ground cover'); root(r.buildingArt?.group, 'buildings');
  root(r.units.group, 'units'); root(r.effects.group, 'effects (scene)'); root(r.fieldWorks.group, 'field works'); root(r.structureViews.group, 'structures');
  root(r.extraViews.group, 'econ structures'); root(r.railField.group, 'rail'); root(r.objectiveMarkers.group, 'markers'); root(r.ink, 'ink');
  root(r.effects.sys.pass?.halfScene, 'fx translucent'); root(r.effects.sys.pass?.fullScene, 'fx translucent');
  const ownerOf = (o) => {
    let child = null;
    for (let p = o; p; p = p.parent) { const l = roots.get(p); if (l) return child ? `${l} / ${child.name || child.type}` : l; child = p; }
    return 'other';
  };
  const eachTracked = (fn) => {
    for (const s of [r.scene, r.ink, r.effects.sys.pass?.halfScene, r.effects.sys.pass?.fullScene]) {
      s?.traverse((o) => {
        const geo = o.geometry;
        if (geo?.attributes) for (const [name, a] of Object.entries(geo.attributes)) fn(o, `attr ${name}`, a.isInterleavedBufferAttribute ? a.data : a);
        if (geo?.index) fn(o, 'index', geo.index);
        if (o.isInstancedMesh) { fn(o, 'instanceMatrix', o.instanceMatrix); if (o.instanceColor) fn(o, 'instanceColor', o.instanceColor); }
        const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        for (const m of mats) {
          for (const k of ['map', 'normalMap', 'roughnessMap', 'alphaMap', 'emissiveMap']) if (m[k]?.isTexture) fn(o, `tex ${k}`, m[k]);
          if (m.uniforms) for (const [k, u] of Object.entries(m.uniforms)) if (u?.value?.isTexture && !u.value.isRenderTargetTexture) fn(o, `tex ${k}`, u.value);
        }
      });
    }
  };
  // three clears updateRanges once it has uploaded them, so the ranges are recorded as they are added.
  const pending = new WeakMap();
  const patched = new Set();
  const patchRanges = (a) => {
    const proto = Object.getPrototypeOf(a);
    if (!proto || patched.has(proto) || typeof proto.addUpdateRange !== 'function') return;
    patched.add(proto);
    const orig = proto.addUpdateRange;
    proto.addUpdateRange = function (start, count) { pending.set(this, (pending.get(this) ?? 0) + count * (this.array?.BYTES_PER_ELEMENT ?? 4)); return orig.call(this, start, count); };
  };
  const bytesOf = (a) => {
    if (a.isTexture) { const im = a.image; return im?.data?.byteLength ?? (im?.width && im?.height ? im.width * im.height * 4 : 0); }
    const ranged = pending.get(a) ?? 0;
    pending.delete(a);
    return ranged > 0 ? ranged : a.array?.byteLength ?? 0;
  };
  const frozen = [];
  window.__live = {
    /** Uploads by owner over `n` frames (untimed): MB/frame, full vs sub-range, top list. */
    async uploads(n) {
      const seen = new Map();
      const acc = new Map();
      const snap = () => { const m = new Map(); eachTracked((o, what, a) => { if (!m.has(a)) m.set(a, { v: a.version, o, what }); }); return m; };
      eachTracked((_o, _w, a) => { if (!a.isTexture) patchRanges(a); });
      await new Promise((res) => requestAnimationFrame(res));
      let prev = snap();
      for (let k = 0; k < n; k++) {
        await new Promise((res) => requestAnimationFrame(res));
        const now = snap();
        for (const [a, e] of now) {
          const p = prev.get(a);
          if (p && p.v === e.v) continue;
          const key = `${ownerOf(e.o)} | ${e.what}`;
          const sub = !!p && !a.isTexture && (pending.get(a) ?? 0) > 0;
          const x = acc.get(key) ?? { bytes: 0, uploads: 0, full: 0, sub: 0, created: 0, tex: !!a.isTexture, size: 0 };
          x.bytes += p ? bytesOf(a) : (a.isTexture ? bytesOf(a) : a.array?.byteLength ?? 0); x.uploads++; x[!p ? 'created' : sub ? 'sub' : 'full']++; x.size = a.isTexture ? bytesOf(a) : a.array?.byteLength ?? 0;
          acc.set(key, x); if (!seen.has(key)) seen.set(key, new Set()); seen.get(key).add(a);
        }
        prev = now;
      }
      const rows = [...acc.entries()].map(([key, x]) => ({ key, mbPerFrame: x.bytes / n / 1048576, uploadsPerFrame: x.uploads / n, full: x.full, sub: x.sub, created: x.created, tex: x.tex, sizeKB: x.size / 1024 })).sort((a, b) => b.mbPerFrame - a.mbPerFrame);
      window.__uploadAttr = seen;
      return { rows: rows.slice(0, 15), totalMBPerFrame: rows.reduce((s, x) => s + x.mbPerFrame, 0) };
    },
    /** Refutation test: hold the given owner's attributes at their current version (stale GPU data). */
    freeze(key) {
      const set = window.__uploadAttr?.get(key);
      if (!set) return 0;
      for (const a of set) {
        const v = a.version;
        Object.defineProperty(a, 'version', { configurable: true, get: () => v, set: () => {} });
        frozen.push(a);
      }
      return set.size;
    },
    unfreeze() {
      for (const a of frozen.splice(0)) { const v = a.version; delete a.version; a.version = v + 1; }
    },
    /** Visible objects in the main scene (traversed by three's projection) for this view. */
    visibleObjects() { let n = 0; r.scene.traverseVisible(() => { n++; }); return n; },
    async measure(n) {
      const frames = []; const gpu = []; const pend = [];
      const info = three.info; info.autoReset = false;
      const of = g.frame;
      let last = 0;
      g.frame = (now) => {
        const sec = { ...cur }; const c = { ...cnt };
        for (const k of Object.keys(cur)) delete cur[k];
        for (const k of Object.keys(cnt)) delete cnt[k];
        // JS heap (Chrome): a drop since the previous frame means a garbage collection ran in between.
        const heap = performance.memory?.usedJSHeapSize ?? 0;
        if (last) frames.push({ interval: now - last, sec, cnt: c, info: lastInfo, lag: g.lagTicks ?? 0, gcMB: Math.max(0, (lastHeap - heap) / 1048576), gpu: prevGpu });
        lastHeap = heap;
        last = now;
        info.reset();
        let qy = null;
        if (tq) { qy = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, qy); }
        const t = performance.now();
        performance.mark('lwgF');
        const res = of(now);
        performance.mark('lwgE');
        cur['game.frame (total)'] = performance.now() - t;
        // The frame recorded at the next callback is this one: its GPU timer lands in that record.
        const slot = { ms: NaN };
        prevGpu = slot;
        if (qy) { gl.endQuery(tq.TIME_ELAPSED_EXT); pend.push({ q: qy, slot }); }
        const progs = info.programs ?? [];
        if (progs.length > progCount) {
          for (const pr of progs) if (!knownProgs.has(pr)) { knownProgs.add(pr); created.push({ frame: frames.length, t: performance.now(), name: pr.name ?? '', type: pr.type ?? '', key: String(pr.cacheKey ?? '').slice(0, 80) }); }
        }
        progCount = progs.length;
        lastInfo = { calls: info.render.calls, triangles: info.render.triangles, programs: info.programs?.length ?? 0, geometries: info.memory.geometries, textures: info.memory.textures };
        while (pend.length && gl.getQueryParameter(pend[0].q, gl.QUERY_RESULT_AVAILABLE)) { const p = pend.shift(); if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) { const ms = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6; gpu.push(ms); p.slot.ms = ms; } gl.deleteQuery(p.q); }
        return res;
      };
      let lastHeap = performance.memory?.usedJSHeapSize ?? 0;
      let prevGpu = { ms: NaN };
      const knownProgs = new Set(three.info.programs ?? []);
      let progCount = knownProgs.size;
      const created = [];
      let lastInfo = { calls: 0, triangles: 0, programs: 0, geometries: 0, textures: 0 };
      on = true; longTasks.length = 0; msgs = 0;
      const t0 = performance.now();
      await new Promise((res) => { const tick = () => (frames.length >= n ? res() : setTimeout(tick, 50)); tick(); });
      const t1 = performance.now();
      on = false; g.frame = of; info.autoReset = true;
      const out = summarise(frames, gpu, t0, t1, msgs);
      // A program created during frame k shows in the interval recorded at k + 1.
      out.programsCreated = created.map((c) => ({ ...c, interval: frames[c.frame]?.interval ?? null }));
      return out;
    },
    /** Size of the next `n` worker snapshots: transferred typed-array bytes and the cloned rest (JSON length). */
    async snapshotSizes(n) {
      const out = [];
      await new Promise((res) => {
        sizeHook = (d) => {
          if (!d || d.t !== 'snap') return;
          const s = d.snap; let typed = 0; const rest = {};
          for (const [k, v] of Object.entries(s)) {
            if (v && v.buffer instanceof ArrayBuffer) typed += v.byteLength;
            else if (v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).some((x) => x && x.buffer instanceof ArrayBuffer)) { for (const x of Object.values(v)) if (x && x.buffer instanceof ArrayBuffer) typed += x.byteLength; else rest[k] = x; }
            else rest[k] = v;
          }
          const lens = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, JSON.stringify(v ?? null).length]));
          out.push({ unitsBytes: s.units.byteLength, typedBytes: typed, clonedJsonChars: Object.values(lens).reduce((a, b) => a + b, 0), top: Object.entries(lens).sort((a, b) => b[1] - a[1]).slice(0, 4) });
          if (out.length >= n) { sizeHook = null; res(); }
        };
      });
      return out;
    },
  };
}
