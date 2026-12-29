import * as THREE from 'three';
import type { EconBuilding } from '../sim/types';
import type { Terrain } from '../sim/terrain';
import { fieldHalfW, isField, isHome, runwayB, runwayWhole, standAt, standSide, standsOf } from '../sim/airfields';
import { atStrip, STRIP } from '../sim/airstrip';
import { GeoBuilder, trs } from './instancing';

/**
 * Airfields as they lie on the ground (sim/airfields.ts): worn grass, the runway, the stands and the way between them are one sheet laid over the land as it is
 * (a town's field is not levelled); huts, tents, drums and the walls round the stands are one mesh more. While it is being laid out the sheet comes up; one that is
 * cratered is drawn with its craters and without the white of the runway; a ruin has its craters and no huts. Two draw calls a field.
 */
const CELL_M = 5;
const EDGE_M = 9;
/** Above the ground (m): over the grass, under the wheels. */
const LIFT_M = 0.12;
const PX = 6;

const C = {
  canvas: new THREE.Color('#6d6f50'), canvasDark: new THREE.Color('#55573e'), timber: new THREE.Color('#6b583f'), roof: new THREE.Color('#4f5148'), plaster: new THREE.Color('#b9ae90'),
  glass: new THREE.Color('#39434a'), sand: new THREE.Color('#a8976d'), drum: new THREE.Color('#4a5538'), red: new THREE.Color('#8a3a2c'), white: new THREE.Color('#ddd6c2'),
};
const BOX = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
const CYL = new THREE.CylinderGeometry(1, 1, 1, 9).toNonIndexed();
const TENT = new THREE.CylinderGeometry(1, 1, 1, 3, 1).rotateZ(Math.PI / 2).rotateX(-Math.PI / 6).toNonIndexed();

type Look = 'whole' | 'hit';
interface Laid { readonly key: string; readonly sheet: THREE.Mesh; readonly mat: THREE.MeshLambertMaterial; readonly huts: THREE.Mesh | null }

/** A repeatable stream for the marks on a sheet. */
function dice(seed: number): () => number {
  let s = seed;
  return () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x7fffffff; };
}

/** The picture of a field, one for each size and look. */
function sheetTexture(home: boolean, look: Look): THREE.CanvasTexture {
  const halfW = home ? STRIP.capitalW : STRIP.townW;
  const [w, h] = [2 * (STRIP.halfL + EDGE_M), 2 * (halfW + EDGE_M)];
  const c = document.createElement('canvas');
  c.width = Math.round(w * PX);
  c.height = Math.round(h * PX);
  const g = c.getContext('2d')!;
  g.scale(PX, PX);
  g.translate(w / 2, h / 2);
  const rnd = dice(home ? 7 : 11);
  const way = home ? 0 : STRIP.runwayIn - halfW;
  const blob = (x: number, y: number, r: number, style: string): void => {
    const q = g.createRadialGradient(x, y, 0, x, y, r);
    q.addColorStop(0, style);
    q.addColorStop(1, style.replace(/[\d.]+\)$/, '0)'));
    g.fillStyle = q;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  };
  // the meadow it was laid out on (the hedges and furrows are gone), its edge worn into the land around
  for (let k = 0; k <= 8; k++) {
    const o = (EDGE_M - 1.5) * (1 - k / 8);
    g.fillStyle = `rgba(122,128,74,${k === 8 ? 0.6 : 0.13})`;
    g.beginPath(); g.roundRect(-STRIP.halfL - o, -halfW - o, 2 * (STRIP.halfL + o), 2 * (halfW + o), 6 + o); g.fill();
  }
  for (let i = 0; i < 420; i++) blob((rnd() - 0.5) * 2 * STRIP.halfL, (rnd() - 0.5) * 2 * halfW, 3 + rnd() * 7, rnd() < 0.5 ? 'rgba(98,110,58,0.22)' : 'rgba(150,146,92,0.2)');
  // ... trodden and driven down
  for (let i = 0; i < 260; i++) blob((rnd() - 0.5) * 2 * STRIP.halfL, (rnd() - 0.5) * 2 * halfW, 6 + rnd() * 9, `rgba(${118 + rnd() * 22},${110 + rnd() * 16},${70 + rnd() * 14},0.2)`);
  // the runway: rolled earth and cinders, with the marks of wheels
  const soft = 2.5;
  const rw = STRIP.runwayHalfW;
  for (let k = 0; k <= 5; k++) {
    g.fillStyle = `rgba(124,112,88,${k === 5 ? 0.75 : 0.22})`;
    const o = soft * (1 - k / 5);
    g.fillRect(-STRIP.halfL - o, way - rw - o, 2 * (STRIP.halfL + o), 2 * (rw + o));
  }
  for (let i = 0; i < 90; i++) blob((rnd() - 0.5) * 2 * STRIP.halfL, way + (rnd() - 0.5) * 2 * rw, 3 + rnd() * 6, rnd() < 0.5 ? 'rgba(92,84,68,0.3)' : 'rgba(158,146,116,0.28)');
  g.lineCap = 'round';
  for (let i = 0; i < 26; i++) {
    const y = way + (rnd() - 0.5) * rw * 1.1;
    const x = (rnd() - 0.5) * 2 * STRIP.halfL * 0.8;
    const l = 14 + rnd() * 46;
    g.strokeStyle = 'rgba(62,56,46,0.28)';
    g.lineWidth = 0.35;
    for (const s of [-1.1, 1.1]) { g.beginPath(); g.moveTo(Math.max(-STRIP.halfL, x - l / 2), y + s); g.lineTo(Math.min(STRIP.halfL, x + l / 2), y + s + (rnd() - 0.5)); g.stroke(); }
  }
  // the way along the stands, and out to each of them
  for (const side of home ? [1, -1] : [1]) {
    const y = way + side * STRIP.rowM;
    const [end, r] = [STRIP.halfL - 14, STRIP.taxiM / 2];
    for (const [width, style] of [[8, 'rgba(126,114,88,0.35)'], [5, 'rgba(120,108,84,0.6)']] as const) {
      g.strokeStyle = style;
      g.lineWidth = width;
      g.beginPath();
      g.moveTo(-end, way);
      g.arc(-end, way + side * r, r, -side * Math.PI / 2, side * Math.PI / 2, side > 0);
      g.lineTo(end, way + side * STRIP.taxiM);
      g.arc(end, way + side * r, r, side * Math.PI / 2, -side * Math.PI / 2, side > 0);
      g.stroke();
    }
    for (let i = 0; i < STRIP.perRow; i++) {
      const x = (i - (STRIP.perRow - 1) / 2) * STRIP.standM;
      g.strokeStyle = 'rgba(126,114,88,0.55)';
      g.lineWidth = 3.4;
      g.beginPath(); g.moveTo(x, y); g.lineTo(x, way + side * STRIP.taxiM); g.stroke();
      blob(x, y, 8.5, 'rgba(122,110,86,0.95)');
      g.fillStyle = 'rgba(118,107,84,0.7)';
      g.beginPath(); g.arc(x, y, 6.6, 0, Math.PI * 2); g.fill();
      blob(x + 1, y + 1, 2.4, 'rgba(48,42,34,0.5)');
    }
  }
  if (look === 'whole') {
    // whitewash: the corners, the middle line, the thresholds
    g.fillStyle = 'rgba(226,220,200,0.85)';
    for (let x = -STRIP.halfL + 16; x < STRIP.halfL - 12; x += 12) g.fillRect(x, way - 0.35, 6, 0.7);
    for (const s of [-1, 1]) {
      for (let i = -2; i <= 2; i++) g.fillRect(s * (STRIP.halfL - 6) - 3, way + i * 2.7 - 0.5, 6, 1);
      for (let x = -STRIP.halfL; x <= STRIP.halfL; x += 17) g.fillRect(x - 1.2, way + s * (rw + 0.6) - 0.3, 2.4, 0.6);
    }
  } else {
    for (let i = 0; i < (home ? 24 : 17); i++) {
      const on = i % 3 !== 2;
      const x = (rnd() - 0.5) * 2 * (STRIP.halfL - 6);
      const y = on ? way + (rnd() - 0.5) * 2 * (rw - 2) : (rnd() - 0.5) * 2 * (halfW - 5);
      const r = 2 + rnd() * 2.4;
      blob(x, y, r * 2.6, 'rgba(70,58,42,0.75)');
      g.fillStyle = 'rgba(134,116,84,0.9)';
      g.beginPath(); g.arc(x, y, r * 1.25, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(38,31,24,0.95)';
      g.beginPath(); g.arc(x + r * 0.12, y + r * 0.12, r * 0.92, 0, Math.PI * 2); g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export class AirfieldView {
  readonly group = new THREE.Group();
  private readonly laid = new Map<number, Laid>();
  private readonly textures = new Map<string, THREE.CanvasTexture>();
  private readonly hutMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.02 });

  constructor(private readonly terrain: Pick<Terrain, 'heightAt'>, private readonly colorOf: (owner: number) => string) {
    this.group.name = 'airfields';
  }

  /** Every frame; a field is laid anew only when something about it that can be seen has changed. */
  update(econ: readonly EconBuilding[]): void {
    let n = 0;
    for (const b of econ) {
      if (!isField(b)) continue;
      n++;
      const done = b.progress >= 1;
      const look: Look = b.ruined || (done && !runwayWhole(b)) ? 'hit' : 'whole';
      const key = `${look}${b.ruined ? 'r' : done ? 'd' : 'b'}${b.owner}`;
      let l = this.laid.get(b.id);
      if (l?.key !== key) {
        if (l) this.drop(b.id, l);
        l = this.lay(b, look, key);
        this.laid.set(b.id, l);
      }
      l.mat.opacity = done || b.ruined ? 1 : 0.25 + 0.6 * b.progress;
    }
    if (n < this.laid.size) for (const [id, l] of [...this.laid]) if (!econ.some((b) => b.id === id)) { this.drop(id, l); this.laid.delete(id); }
  }

  private lay(b: EconBuilding, look: Look, key: string): Laid {
    const home = isHome(b);
    const name = `${home ? 'home' : 'town'}:${look}`;
    let map = this.textures.get(name);
    if (!map) this.textures.set(name, (map = sheetTexture(home, look)));
    const strip = { x: b.pos.x, z: b.pos.z, heading: b.facing };
    const [w, h] = [2 * (STRIP.halfL + EDGE_M), 2 * (fieldHalfW(b) + EDGE_M)];
    const geo = new THREE.PlaneGeometry(w, h, Math.round(w / CELL_M), Math.round(h / CELL_M)).rotateX(-Math.PI / 2);
    const p = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const q = atStrip(strip, p.getX(i), p.getZ(i));
      p.setXYZ(i, q.x, this.terrain.heightAt(q.x, q.z) + LIFT_M, q.z);
    }
    geo.computeVertexNormals();
    const mat = new THREE.MeshLambertMaterial({ map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const sheet = new THREE.Mesh(geo, mat);
    sheet.receiveShadow = true;
    this.group.add(sheet);
    const huts = b.ruined || b.progress < 1 ? null : new THREE.Mesh(this.huts(b), this.hutMat);
    if (huts) {
      huts.castShadow = huts.receiveShadow = true;
      this.group.add(huts);
    }
    return { key, sheet, mat, huts };
  }

  /** What stands along the outer side, behind the stands: the hut of the flight controllers, tents, drums, the wind sock; and low walls of sandbags behind the stands. */
  private huts(b: EconBuilding): THREE.BufferGeometry {
    const g = new GeoBuilder();
    const strip = { x: b.pos.x, z: b.pos.z, heading: b.facing };
    const out = runwayB(b) + STRIP.rowM + 9.5;
    const put = (geo: THREE.BufferGeometry, a: number, y: number, c: number, sx: number, sy: number, sz: number, col: THREE.Color, turn = 0): void => {
      const q = atStrip(strip, a, c);
      g.add(geo, trs(q.x, this.terrain.heightAt(q.x, q.z) + y, q.z, 0, -b.facing + turn, 0, sx, sy, sz), col);
    };
    const team = new THREE.Color(this.colorOf(b.owner));
    // the hut, with its look-out
    put(BOX, 0, 1.5, out + 2, 9, 3.2, 4.4, C.plaster);
    put(BOX, 0, 3.25, out + 2, 9.8, 0.35, 5.2, C.roof);
    put(BOX, 1.8, 4.7, out + 2, 3.6, 2.6, 3.6, C.timber);
    put(BOX, 1.8, 5.1, out + 2, 3.8, 1.1, 3.8, C.glass);
    put(BOX, 1.8, 6.15, out + 2, 4.4, 0.3, 4.4, C.roof);
    put(CYL, -3.4, 5, out + 2, 0.08, 4, 0.08, C.timber);
    put(BOX, -2.3, 6.4, out + 2, 2.1, 1.1, 0.08, team);
    for (const s of [-1, 1]) {
      for (let i = 0; i < 3; i++) put(TENT, s * (20 + i * 9), 0.9, out + 2.6, 5.6, 1.9, 2.1, i % 2 ? C.canvas : C.canvasDark);
      for (let i = 0; i < 8; i++) put(CYL, s * (50 + (i % 4) * 0.9), 0.55, out + 1.6 + Math.floor(i / 4) * 0.9, 0.36, 1.05, 0.36, i === 5 ? C.red : C.drum);
      put(BOX, s * 60, 0.7, out + 2.2, 4, 1.4, 2.6, C.canvasDark);
    }
    // the wind sock at the end of the runway
    put(CYL, STRIP.halfL + 2, 3, -out + 2, 0.09, 6, 0.09, C.white);
    put(BOX, STRIP.halfL + 3.6, 5.6, -out + 2, 3, 0.75, 0.75, C.red);
    for (let i = 0; i < standsOf(b); i++) {
      const s = standAt(b, i);
      const side = standSide(i);
      const back = (d: number): { x: number; z: number } => ({ x: s.x - Math.sin(b.facing) * d * side, z: s.z + Math.cos(b.facing) * d * side });
      for (const k of [-1, 0, 1]) {
        const q = back(k ? 6.4 : 8.6);
        const x = q.x + Math.cos(b.facing) * k * 7.6;
        const z = q.z + Math.sin(b.facing) * k * 7.6;
        g.add(BOX, trs(x, this.terrain.heightAt(x, z) + 0.5, z, 0, -b.facing, 0, k ? 1.1 : 14, 1.3, k ? 5.2 : 1.1), C.sand);
      }
    }
    return g.build();
  }

  private drop(_id: number, l: Laid): void {
    this.group.remove(l.sheet);
    l.sheet.geometry.dispose();
    l.mat.dispose();
    if (l.huts) { this.group.remove(l.huts); l.huts.geometry.dispose(); }
  }

  dispose(): void {
    for (const [id, l] of this.laid) this.drop(id, l);
    this.laid.clear();
    for (const t of this.textures.values()) t.dispose();
    this.hutMat.dispose();
  }
}
