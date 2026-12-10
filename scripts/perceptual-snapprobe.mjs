// Perceptual rendering, page side (window.__snap): what the frame after a worker snapshot does
// differently. Per frame: frames since the last worker message, game.frame and three render ms,
// draws by pass, renderer.info calls/triangles, GL upload calls/bytes (bufferSubData counts its
// length argument), GL buffers/textures created, programs, scene add/remove calls, updateMatrix /
// updateMatrixWorld calls, whether the shadow map rendered, the units engineer's sync sub-marks
// (window.__unitMarks, needs ?perf), and per-owner attribute upload bytes (versions that changed,
// clamped to the buffer size). Scans the scene every frame: attribution only, not timing.
export function installSnapProbe() {
  const g = window.__game; const r = g.renderer; const three = r.renderer; const gl = three.getContext();
  let on = false;
  let cur = null;
  const add = (k, v = 1) => { if (on && cur) cur[k] = (cur[k] ?? 0) + v; };
  const timed = (obj, key, label) => {
    const orig = obj?.[key];
    if (typeof orig !== 'function') return;
    obj[key] = function (...a) { const t = performance.now(); try { return orig.apply(this, a); } finally { add(label, performance.now() - t); } };
  };
  timed(three, 'render', 'three render ms');
  timed(three.shadowMap, 'render', 'shadow pass ms');
  timed(r.units, 'sync', 'units.sync ms');
  for (const k of ['handleAll', 'update', 'syncProjectiles']) timed(r.effects, k, 'effects ms');
  timed(r.railField, 'update', 'rail ms');
  timed(r.terrainView.vegetation, 'frame', 'vegetation ms');
  timed(r.buildingArt, 'frame', 'buildings ms');
  timed(r, 'syncForts', 'forts ms');
  timed(r, 'paintFront', 'front paint ms');
  timed(r, 'drawOverlays', 'overlays ms');
  timed(r.labels, 'draw', 'map labels ms');
  timed(r.counters, 'draw', 'unit counters ms');
  timed(r.orderLines, 'drawLabels', 'order labels ms');
  timed(r.overlay, 'begin', 'overlay clear ms');
  timed(r.terrainView.scars, 'update', 'scars ms');
  timed(r.terrainView.water, 'update', 'water ms');
  const counted = (obj, key, label, bytes) => {
    const orig = obj?.[key];
    if (typeof orig !== 'function') return;
    obj[key] = function (...a) {
      add(label); if (bytes) add(`${label} bytes`, bytes(a));
      if (inShadow && bytes) add(`${label} bytes inside shadow pass`, bytes(a));
      return orig.apply(this, a);
    };
  };
  const viewBytes = (a) => { for (const x of a) if (x && x.byteLength !== undefined) return x.byteLength; return 0; };
  counted(gl, 'bufferData', 'GL bufferData', (a) => (typeof a[1] === 'number' ? a[1] : viewBytes(a)));
  counted(gl, 'bufferSubData', 'GL bufferSubData', (a) => (a[2] && typeof a[4] === 'number' && a[4] > 0 ? a[4] * (a[2].BYTES_PER_ELEMENT ?? 1) : viewBytes(a)));
  for (const n of ['texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D']) counted(gl, n, 'GL texture upload', viewBytes);
  counted(gl, 'createBuffer', 'GL createBuffer');
  counted(gl, 'createTexture', 'GL createTexture');
  counted(gl, 'linkProgram', 'GL linkProgram');
  const proto = Object.getPrototypeOf(Object.getPrototypeOf(r.scene)); // Object3D.prototype
  counted(proto, 'add', 'scene add calls');
  counted(proto, 'remove', 'scene remove calls');
  counted(proto, 'updateMatrix', 'updateMatrix calls');
  counted(proto, 'updateMatrixWorld', 'updateMatrixWorld calls');
  const shadowCam = () => r.sun.shadow.camera;
  const rbd = three.renderBufferDirect;
  // Shadow-pass draws timed per owner root: the first draw of an object in a frame (the shadow pass runs
  // before the main pass) is where three uploads its changed attributes.
  let inShadow = false;
  const drawn = new Set();
  three.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const shadow = camera === shadowCam();
    if (on) drawn.add(object);
    add(shadow ? 'draws shadow' : camera === r.rig.camera ? 'draws main' : 'draws post/fx');
    if (!shadow || !on) return rbd.call(this, camera, scene, geometry, material, object, group);
    const t = performance.now();
    inShadow = true;
    try { return rbd.call(this, camera, scene, geometry, material, object, group); } finally {
      inShadow = false;
      add(`shadow draw ms: ${pathOf(object).split('/')[0]}`, performance.now() - t);
    }
  };
  let msgs = 0;
  const worker = g.host.worker;
  worker.onmessage = (e) => { const d = e.data; msgs++; g.host.onMessage(d); };
  // Attribute owners: version changes per frame.
  const roots = new Map();
  const tv = r.terrainView;
  const root = (o, l) => { if (o) roots.set(o, l); };
  root(tv.group, 'ground'); root(tv.water?.mesh, 'water'); root(tv.vegetation?.group, 'vegetation'); root(tv.scatter, 'scatter'); root(tv.cover?.group, 'ground cover');
  root(tv.settlements?.group, 'settlements'); root(r.buildingArt?.group, 'buildings'); root(r.units.group, 'units'); root(r.effects.group, 'effects');
  root(r.fieldWorks.group, 'field works'); root(r.structureViews.group, 'structures'); root(r.extraViews.group, 'econ structures'); root(r.railField.group, 'rail');
  root(r.objectiveMarkers.group, 'markers');
  const pathOf = (o) => {
    let child = null;
    for (let p = o; p; p = p.parent) { const l = roots.get(p); if (l) return `${l}/${child?.name || child?.type || ''}/${o.name || o.type}`; child = p; }
    return `scene/${o.name || o.type}`;
  };
  const texVersions = new Map();
  const scanTextures = (out) => {
    const seen = new Set();
    r.scene.traverse((o) => {
      if (primed && !drawn.has(o)) return; // a texture is uploaded only when a drawn object binds it
      for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
        if (seen.has(m)) continue; seen.add(m);
        const texs = [];
        for (const k of ['map', 'normalMap', 'roughnessMap', 'alphaMap', 'emissiveMap']) if (m[k]?.isTexture) texs.push([k, m[k]]);
        if (m.uniforms) for (const [k, u] of Object.entries(m.uniforms)) if (u?.value?.isTexture && !u.value.isRenderTargetTexture) texs.push([k, u.value]);
        for (const [k, t] of texs) {
          const prev = texVersions.get(t); texVersions.set(t, t.version);
          if (prev === undefined || prev === t.version) continue;
          const im = t.image; const bytes = im?.data?.byteLength ?? ((im?.width ?? 0) * (im?.height ?? 0) * 4);
          const key = `TEXTURE ${pathOf(o)} | ${k} ${im?.width ?? '?'}x${im?.height ?? '?'}`;
          out.set(key, Math.max(out.get(key) ?? 0, bytes));
        }
      }
    });
  };
  const versions = new Map();
  let primed = false;
  // Real uploads only (ground's correction): three uploads an attribute when an object using it is
  // DRAWN, so a version change is charged only on a frame that drew the object, with the bytes of the
  // update ranges added since the last charge (each range is its own bufferSubData), else the whole buffer.
  const pending = new WeakMap();
  const patchedProtos = new Set();
  const patchRanges = (a) => {
    const proto = Object.getPrototypeOf(a);
    if (!proto || patchedProtos.has(proto) || typeof proto.addUpdateRange !== 'function') return;
    patchedProtos.add(proto);
    const orig = proto.addUpdateRange;
    proto.addUpdateRange = function (start, count) { pending.set(this, (pending.get(this) ?? 0) + count * (this.array?.BYTES_PER_ELEMENT ?? 4)); return orig.call(this, start, count); };
  };
  const scanUploads = () => {
    const out = new Map();
    r.scene.traverse((o) => {
      const geo = o.geometry; if (!geo?.attributes) return;
      const list = Object.entries(geo.attributes).map(([n, a]) => [n, a.isInterleavedBufferAttribute ? a.data : a]);
      if (o.isInstancedMesh) { list.push(['instanceMatrix', o.instanceMatrix]); if (o.instanceColor) list.push(['instanceColor', o.instanceColor]); }
      for (const [name, a] of list) {
        patchRanges(a);
        const prev = versions.get(a);
        if (!a.array || prev === a.version) continue;
        if (prev !== undefined && !drawn.has(o)) continue; // not drawn: three uploads nothing yet
        versions.set(a, a.version);
        if (prev === undefined && !primed) continue;
        const bytes = pending.get(a) ?? 0;
        pending.delete(a);
        const key = `${prev === undefined ? 'NEW ' : ''}${pathOf(o)} | ${name}`;
        out.set(key, (out.get(key) ?? 0) + (bytes > 0 && prev !== undefined ? bytes : a.array.byteLength));
      }
    });
    scanTextures(out);
    return out;
  };
  const markDiff = (prev) => {
    const m = window.__unitMarks; if (!m) return {};
    const d = {}; for (const [k, v] of Object.entries(m.ms)) d[`units ${k} ms`] = v - (prev?.[k] ?? 0);
    return d;
  };
  window.__snap = {
    async measure(n) {
      const frames = [];
      const of = g.frame;
      let last = 0; let since = 99; let lastMsgs = msgs;
      let prevMarks = window.__unitMarks ? { ...window.__unitMarks.ms } : null;
      primed = false;
      scanUploads();
      primed = true;
      // Buffers created per frame, by owner: attributes seen for the first time (a new or regrown geometry).
      g.frame = (now) => {
        if (cur && last) {
          cur.interval = now - last;
          frames.push(cur);
        }
        since = msgs > lastMsgs ? 0 : since + 1;
        lastMsgs = msgs;
        cur = { since };
        last = now;
        const t = performance.now();
        const res = of(now);
        cur['game.frame ms'] = performance.now() - t;
        const info = three.info.render;
        cur['info calls'] = info.calls; cur['info triangles'] = info.triangles;
        cur.programs = three.info.programs?.length ?? 0;
        cur.shadowRendered = (cur['shadow pass ms'] ?? 0) > 0 ? 1 : 0;
        Object.assign(cur, markDiff(prevMarks));
        prevMarks = window.__unitMarks ? { ...window.__unitMarks.ms } : null;
        cur.owners = scanUploads();
        drawn.clear();
        return res;
      };
      three.info.autoReset = false;
      const wrapReset = g.frame;
      g.frame = (now) => { three.info.reset(); return wrapReset(now); };
      on = true;
      await new Promise((res) => { const tick = () => (frames.length >= n ? res() : setTimeout(tick, 50)); tick(); });
      on = false; g.frame = of; three.info.autoReset = true; cur = null;
      return summarise(frames);
    },
  };

  function summarise(frames) {
    // since 0 here = the first frame rendered after a message arrived (the live probe's "since 1" record);
    // buckets 1..3 follow it, 4+ is everything later.
    const groups = {
      'post-snapshot frame': frames.filter((f) => f.since === 0),
      'other frames': frames.filter((f) => f.since !== 0),
      'since 1': frames.filter((f) => f.since === 1), 'since 2': frames.filter((f) => f.since === 2),
      'since 3': frames.filter((f) => f.since === 3), 'since 4+': frames.filter((f) => f.since >= 4),
    };
    const keys = [...new Set(frames.flatMap((f) => Object.keys(f)))].filter((k) => !['since', 'owners'].includes(k));
    const table = {};
    for (const k of keys) table[k] = Object.fromEntries(Object.entries(groups).map(([gname, a]) => [gname, a.reduce((s, f) => s + (f[k] ?? 0), 0) / Math.max(1, a.length)]));
    const owners = (a) => {
      const m = new Map();
      for (const f of a) for (const [k, v] of f.owners) m.set(k, (m.get(k) ?? 0) + v);
      return [...m.entries()].map(([k, v]) => [k, v / Math.max(1, a.length) / 1024]).sort((x, y) => y[1] - x[1]).slice(0, 5);
    };
    return { n: frames.length, counts: Object.fromEntries(Object.entries(groups).map(([k, a]) => [k, a.length])), table, topOwnersPost: owners(groups['post-snapshot frame']), topOwnersOther: owners(groups['other frames']) };
  }
}
