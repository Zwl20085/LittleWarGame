const fs = S.require('fs'); const D = 'kern/'; const w = m.world; const N = w.aliveUnits.length; const T = w.terrain; const COL = S.formation.COLUMN; const tempo = w.data.rules.proposed_defaults.tempo_move_multiplier ?? 1;
const wasm = new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(D + 'k.wasm')), { m: { sin: Math.sin, cos: Math.cos, atan2: Math.atan2, atan: Math.atan } }).exports;
const names = [...fs.readFileSync(D + 'cols.h', 'utf8').matchAll(/static (\w+) (\w+)\[(\d+)\]; EX\("(\w+)"\)/g)];
// grids into wasm memory
const put = (a) => { const p = wasm.alloc(a.byteLength); new Uint8Array(wasm.memory.buffer, p, a.byteLength).set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)); return p; };
const navs = []; const navIx = (u) => { const n = w.navFor(u); let i = navs.indexOf(n); if (i < 0) { i = navs.length; navs.push(n); } return i; }; const NVs = w.aliveUnits.map(navIx);

const gp = [put(T.heights), put(T.ground), put(T.bldH)]; wasm.grids(...gp); navs.forEach((n, i) => wasm.walks(i, put(n.walk)));
const CT = { double: Float64Array, float: Float32Array, int: Int32Array }; const WC = {}, JC = {};
for (const [, t, n, l, p] of names) { WC[n] = new CT[t](wasm.memory.buffer, wasm[p](), +l); JC[n] = new CT[t](+l); }
const br = T.bridges.filter((b) => !b.gone); const maxGap = Math.max(...Object.values(S.formation.FORMATION).map((r) => r.columnGapM));
const K = [navs[0].cell, navs[0].nx, navs[0].nz, T.bcell, T.bnx, T.bnz, T.cell, T.nx, T.nz, 40, Math.max(1, Math.ceil(T.width / 40) + 1), Math.max(1, Math.ceil(T.depth / 40) + 1), 6, br.length, COL.crossingM, COL.mergeM, COL.exitM, Math.cos(S.column.QUEUE_CLOSEUP.alignRad),
  COL.crossingGapShare, S.column.QUEUE_CLOSEUP.footGapShare, COL.crossingFootGapShare, COL.crossingStopShare, COL.approachFootStopShare, COL.stopShare, COL.fullShare, COL.crossingLaneShare, COL.laneShare, COL.footLaneSameM, COL.footLaneReachM, COL.headingRad, COL.footStaggerStopM, COL.approachStaggerM, COL.approachStaggerEaseM, COL.footStaggerFullM,
  Math.tan(COL.coneRad), COL.deckHeadingRad, COL.deckTurnFullM, COL.deckTurnHeldMul, COL.deckTurnStopM, COL.checkTicks, maxGap * COL.fullShare, COL.leaderStaleS, 2, 70 * Math.PI / 180, 45 * Math.PI / 180, 0.15, T.width, T.depth];

const tr = S.transport.transportRules(w.data.rules); const classes = []; const speed = S.movement.speedOf;
const cache = new Map(); const U = w.aliveUnits.slice();
// ---- fill the columns from the real units
const fill = (C) => {
  K.forEach((v, i) => (C.K[i] = v)); br.forEach((b, i) => { C.BX[i] = b.x; C.BZ[i] = b.z; C.BL[i] = b.length; C.BA[i] = b.angle; }); let p = 0;
  U.forEach((u, i) => {
    C.X[i] = u.pos.x; C.Z[i] = u.pos.z; C.PX[i] = u.prev.x; C.PZ[i] = u.prev.z; C.H[i] = u.heading; C.TU[i] = u.turret; C.SP[i] = u.speedNow; C.MUL[i] = u.columnMul ?? 1; C.MX[i] = u.movedX; C.MZ[i] = u.movedZ; C.MA[i] = u.movedAt; C.PA[i] = u.progressAt; C.PD[i] = u.progressD;
    const veh = u.def.kind === 'vehicle'; const mc = u.mounted ? 'wheeled' : S.transport.moveClassOf(tr, u.def); let c = classes.indexOf(mc); if (c < 0) { c = classes.length; classes.push(mc); for (let g = 0; g < 7; g++) { WC.GM[c * 16 + g] = JC.GM[c * 16 + g] = S.transport.groundMul(tr, g, mc); } }
    C.BASE[i] = u.def.speed * tempo; C.TM[i] = u.terrainMul; const t0 = u.terrainMulAt; const tm = u.terrainMul; const s = ST0[i]; C.ST[i] = u.mounted ? s / (C.BASE[i] * C.TM[i] || 1) : s / (u.def.speed * u.terrainMul * tempo || 1); C.TA[i] = u.terrainMulAt; C.CL[i] = c; if (u.mounted) { C.TM[i] = WC.GM[c * 16 + T.groundAt(u.pos.x, u.pos.z)]; C.ST[i] = s / (C.BASE[i] * C.TM[i]); } C.MS[i] = u.def.maxSlopeDeg;
    C.TR[i] = (veh ? u.def.hullTurnDegps : 360) * Math.PI / 180 * (w.data.moveScale ?? 1); C.TT[i] = u.def.turretTurnDegps * Math.PI / 180; C.GAP[i] = S.formation.formationOf(u).columnGapM; C.ID[i] = u.id; C.OW[i] = u.owner; C.GR[i] = u.order6?.groupId ?? -1; C.NV[i] = NVs[i];
    C.PID[i] = p + u.pathIdx; C.PG[i] = p + u.progressIdx; for (const q of u.path) { C.WX[p] = q.x; C.WZ[p] = q.z; p++; } C.PE[i] = p; if (u.path.length === 0) C.PID[i] = p;
    C.FL[i] = (u.fixed || u.hp <= 0 ? 1 : 0) | (veh ? 2 : 0) | (veh || u.mounted ? 256 : 0) | (u.rail?.stage === 'aboard' || u.ridingTankId != null ? 4 : 0) | (halts(u) ? 8 : 0) | (u.fireHalt ? 512 : 0) | (u.moving ? 16 : 0) | (u.mounted ? 32 : 0) | (!veh && u.def.kind === 'infantry' ? 64 : 0) | (u.targetId === null ? 128 : 0);
  }); return p; };
const T0 = w.time; const halts = (u) => !!u.fireHalt || (u.def.setupSeconds > 0 && u.setup !== 'packed') || T0 < u.mountUntil;
WC.PID = WC.PI_; JC.PID = JC.PI_;
const save = U.map((u) => ({ pos: { ...u.pos }, prev: { ...u.prev }, heading: u.heading, turret: u.turret, speedNow: u.speedNow, moving: u.moving, columnMul: u.columnMul, movedX: u.movedX, movedZ: u.movedZ, movedAt: u.movedAt, progressAt: u.progressAt, progressD: u.progressD, progressIdx: u.progressIdx, pathIdx: u.pathIdx, terrainMul: u.terrainMul, terrainMulAt: u.terrainMulAt })); const tick0 = w.tick;
const restore = () => { w.tick = tick0; U.forEach((u, i) => { const s = save[i]; Object.assign(u.pos, s.pos); Object.assign(u.prev, s.prev); for (const k in s) if (k !== 'pos' && k !== 'prev') u[k] = s[k]; }); };
U.forEach((u) => { u.zocUntil = u.zocUntil > w.time ? 1e9 : 0; }); // (a timed slow-down stays as it is for the length of the test)
const ST0 = U.map((u) => { const s = speed(w, u, u.heading); return s; }); // (samples the ground when due: the copy below holds the refreshed value)
U.forEach((u, i) => { save[i].terrainMul = u.terrainMul; save[i].terrainMulAt = u.terrainMulAt; });
const pathPts = fill(WC); fill(JC);
// ---- the same step on the real objects, with the game's own helpers
const { formationOf } = S.formation; const { bridgesNear } = S.column; const sameGroup = S.contracts.sameGroup; const PIv = Math.PI; const scratch = []; const QC = S.column.QUEUE_CLOSEUP;
const cl = (v, a, b) => (v < a ? a : v > b ? b : v); const ad = (a, b) => { let d = b - a; while (d > PIv) d -= 2 * PIv; while (d < -PIv) d += 2 * PIv; return d; }; const turnTo = (c, t, s) => { const d = ad(c, t); return Math.abs(d) <= s ? t : c + Math.sign(d) * s; }; const dst = (a, b) => { const x = a.x - b.x; const z = a.z - b.z; return Math.sqrt(x * x + z * z); };
const cveh = (u) => u.def.kind === 'vehicle' || u.mounted; const onRoute = (o) => o.path.length > 0 && o.pathIdx < o.path.length; const NOX = { state: 0, deck: null }; const FORDX = { state: 2, deck: null };
const crossing = (u) => { if (T.groundAt(u.pos.x, u.pos.z) === 6) return FORDX; const near = bridgesNear(w, u.pos.x, u.pos.z); if (near.length === 0) return NOX; const hx = Math.cos(u.heading); const hz = Math.sin(u.heading); let res = NOX; for (const b of near) { const dx = u.pos.x - b.x; const dz = u.pos.z - b.z; const d2 = dx * dx + dz * dz; const half = b.length / 2; const past = dx * hx + dz * hz > half; if (!past && d2 <= (COL.mergeM + half) ** 2) return { state: 2, deck: b }; if (d2 <= ((past ? COL.exitM : COL.crossingM) + half) ** 2) res = { state: 1, deck: b }; } return res; };
const octx = (u) => { const veh = cveh(u); const cx = crossing(u); const st = cx.state; const q = !veh && (!cx.deck || Math.abs(Math.cos(u.heading - cx.deck.angle)) >= Math.cos(QC.alignRad)); const l = !veh && (st === 2 || (q && st === 1)); const cu = veh ? st > 0 : l; return { veh, gapU: formationOf(u).columnGapM, gapShare: cu ? (veh ? COL.crossingGapShare : q ? QC.footGapShare : COL.crossingFootGapShare) : 1, stopShare: cu ? COL.crossingStopShare : st > 0 ? COL.approachFootStopShare : COL.stopShare, fullShare: st > 0 ? 1 : COL.fullShare, laneShare: st === 2 ? COL.crossingLaneShare : COL.laneShare, lanes: l, approach: l && st === 1, onDeck: l && st === 2, mergeOff: !veh && st === 0, open: !veh && st === 0, fx: Math.cos(u.heading), fz: Math.sin(u.heading) }; };
const opair = (u, c, o) => { const dx = o.pos.x - u.pos.x; const dz = o.pos.z - u.pos.z; const along = dx * c.fx + dz * c.fz; if (along <= 0) return 1; const gap = Math.max(c.gapU, formationOf(o).columnGapM) * c.gapShare; const full = gap * c.fullShare; if (along >= full) return 1; const lateral = Math.abs(dx * c.fz - dz * c.fx);
  if (c.lanes && lateral > COL.footLaneSameM) { if (lateral > COL.footLaneReachM || Math.abs(ad(o.heading, u.heading)) > COL.headingRad) return 1; const stop = c.approach ? Math.sqrt(Math.max(COL.footStaggerStopM ** 2, COL.approachStaggerM ** 2 - lateral * lateral)) : COL.footStaggerStopM; const f2 = stop + (c.approach ? COL.approachStaggerEaseM : COL.footStaggerFullM - COL.footStaggerStopM); return along >= f2 ? 1 : cl((along - stop) / (f2 - stop), 0, 1); }
  if (lateral > gap * c.laneShare || (lateral > along * K[34] && ((o.id > u.id && (u.pos.x - o.pos.x) * Math.cos(o.heading) + (u.pos.z - o.pos.z) * Math.sin(o.heading) > 0) || c.mergeOff))) return 1;
  const tn = Math.abs(ad(o.heading, u.heading)); if (tn > COL.headingRad) { if (!c.onDeck || tn > COL.deckHeadingRad || along >= COL.deckTurnFullM || (o.moving && (o.columnMul ?? 1) >= COL.deckTurnHeldMul)) return 1; return cl((along - COL.deckTurnStopM) / (COL.deckTurnFullM - COL.deckTurnStopM), 0, 1); }
  const stop = gap * c.stopShare; return cl((along - stop) / (full - stop), 0, 1); };
const ocol = (u) => { if ((w.tick + u.id) % COL.checkTicks !== 0) return u.columnMul ?? 1; const c = octx(u); const near = w.spatial.queryOwners(u.pos.x, u.pos.z, K[40], 1 << u.owner, scratch); let mul = 1; for (let i = 0; i < near.length; i++) { const o = near[i]; if (o.id === u.id || o.hp <= 0 || o.owner !== u.owner || o.fixed || cveh(o) !== c.veh || !onRoute(o) || o.fireHalt || (c.open && !sameGroup(o, u))) continue; if (!o.moving && w.time - o.movedAt > COL.leaderStaleS) continue; const m2 = opair(u, c, o); if (m2 >= mul) continue; if (u.id < o.id && opair(o, octx(o), u) < 1) continue; mul = m2; } u.columnMul = mul; return mul; };
const ostep = (u) => { const dt = w.dt; u.prev.x = u.pos.x; u.prev.z = u.pos.z; u.moving = false; u.speedNow = 0; if (u.fixed || u.hp <= 0 || u.rail?.stage === 'aboard' || u.ridingTankId != null) return 0; const wants = u.path.length > 0 && u.pathIdx < u.path.length; if (!wants || halts(u)) { u.movedAt = w.time; if (wants) u.progressAt = w.time; return 0; }
  const wp = u.path[u.pathIdx]; const d = dst(u.pos, wp); if (d < (u.pathIdx === u.path.length - 1 ? 2.5 : 5)) { u.pathIdx++; return 0; }
  if (Math.abs(u.pos.x - u.movedX) > 4 || Math.abs(u.pos.z - u.movedZ) > 4) { u.movedX = u.pos.x; u.movedZ = u.pos.z; u.movedAt = w.time; u.progressAt = w.time; } if (u.pathIdx !== u.progressIdx || d < u.progressD - 2) { u.progressIdx = u.pathIdx; u.progressD = d; u.progressAt = w.time; }
  const nav = w.navFor(u); if (!nav.walkableXZ(u.pos.x, u.pos.z) && T.buildingH(u.pos.x, u.pos.z) === 0) return 1;
  const want = Math.atan2(wp.z - u.pos.z, wp.x - u.pos.x); const veh = u.def.kind === 'vehicle'; u.heading = turnTo(u.heading, want, (veh ? u.def.hullTurnDegps : 360) * (PIv / 180) * dt * (w.data.moveScale ?? 1)); const mis = Math.abs(ad(u.heading, want)); const ft = mis > K[44] ? cl(1 - (mis - K[44]) / (PIv - K[44]), K[45], 1) : 1;
  const col = ocol(u); if (col < 1) { u.movedAt = w.time; u.progressAt = w.time; } const s = speed(w, u, u.heading) * (veh ? cl(1 - mis / K[43], 0, 1) : ft) * col; const st = Math.min(s * dt, d); const nx = u.pos.x + Math.cos(u.heading) * st; const nz = u.pos.z + Math.sin(u.heading) * st; let slow = 0;
  if (nav.walkableXZ(nx, nz) && T.buildingH(nx, nz) === 0) { u.pos.x = cl(nx, 1, T.width - 1); u.pos.z = cl(nz, 1, T.depth - 1); u.moving = st > 0.001; } else slow = 1; u.speedNow = st / dt; if (!veh && u.def.kind === 'infantry') u.turret = u.heading; if (veh && u.targetId === null) u.turret = turnTo(u.turret, u.heading, u.def.turretTurnDegps * (PIv / 180) * dt); return slow; };
K[42] = 4; WC.K[42] = 4; JC.K[42] = 4;
// ---- typed arrays in JS: constants written in as numbers
let src = fs.readFileSync(D + 'ta.js', 'utf8').replace(/K\[(\d+)\]/g, (_, i) => '(' + K[+i] + ')');
const ta = new Function('C', 'HEI', 'GRD', 'BLD', 'WLK', `const {${Object.keys(JC).join(',')}}=C; const C1={veh:false,gapU:0,gs:0,ss:0,fs:0,ls:0,lanes:false,app:false,deck:false,moff:false,open:false,fx:0,fz:0}; const C2={...C1};\n${src}\nreturn {step,rebuild};`)(JC, T.heights, T.ground, T.bldH, navs.map((n) => n.walk));
// ---- runs
const junk = new Float64Array(4 << 20); const wipe = () => { let s = 0; for (let i = 0; i < junk.length; i += 8) { junk[i] += 1; s += junk[i]; } return s; };
const now = () => Number(process.hrtime.bigint()) / 1e6; const med = (a) => [...a].sort((p, q) => p - q)[a.length >> 1];
const TICKS = 40; const REPS = 6; const V = {
  obj: { init: restore, grid: () => w.spatial.rebuild(w.aliveUnits), step: () => { let s = 0; for (let i = 0; i < U.length; i++) s += ostep(U[i]); return s; } },
  ta: { init: () => { w.tick = tick0; fill(JC); }, grid: () => ta.rebuild(N), step: () => ta.step(N, w.tick, w.dt) },
  wasm: { init: () => { w.tick = tick0; fill(WC); }, grid: () => wasm.rebuild(N), step: () => wasm.step(N, w.tick, w.dt) } };

const decks = (w.transport?.bridges ?? w.map.bridges ?? []).map((d) => ({ x: ((d.a?.x ?? d.x) + (d.b?.x ?? d.x)) / 2, z: ((d.a?.z ?? d.z) + (d.b?.z ?? d.z)) / 2, l: d.a && d.b ? Math.hypot(d.a.x - d.b.x, d.a.z - d.b.z) / 2 : 40 })).filter((d) => Number.isFinite(d.x));
restore(); const kind = (u) => (u.fixed ? 'fixed' : !(u.path.length > u.pathIdx) ? 'standing' : halts(u) || u.rail || u.ridingTankId != null ? 'held' : decks.some((d) => Math.hypot(d.x - u.pos.x, d.z - u.pos.z) < d.l + 80) ? 'walks near a deck' : 'plain walker');
const G = new Map(); for (const u of U) { const k = kind(u); if (!G.has(k)) G.set(k, []); G.get(k).push(u); }
out('decks', decks.length, [...G].map(([k, l]) => `${k} ${l.length}`).join(', '));
for (const [what, f] of [['game', (u) => S.movement.updateMovement(w, u)], ['plain step on objects', ostep]]) { const t = {}; for (let r = 0; r < 8; r++) { restore(); w.tick = tick0; for (let k = 0; k < TICKS; k++) { w.tick++; w.spatial.rebuild(U); wipe(); for (const [g, l] of G) { const a = now(); for (let i = 0; i < l.length; i++) f(l[i]); (t[g] ??= []).push(now() - a); } } } out(what, Object.entries(t).map(([g, v]) => `${g}: median ${med(v).toFixed(2)} mean ${(v.reduce((p, q) => p + q, 0) / v.length).toFixed(2)} ms/tick`).join('; ')); }
restore();
