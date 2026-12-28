import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { newWakeTrack, ShipWakes, trackWake, type WakeShip } from '../src/render/ships/wakes';

const L = 80;
const ship = (): WakeShip => ({ track: newWakeTrack(), lengthM: L, beamM: 12, x: 0, z: 0, heading: 0 });
/** Sails `s` for `sec` seconds: `turn` (rad/s), `speed` (m/s). Returns the time. */
function sail(s: WakeShip, from: number, sec: number, speed: number, turn = 0): number {
  for (let t = 0; t < sec; t += 0.05) {
    s.heading += turn * 0.05;
    s.x += Math.cos(s.heading) * speed * 0.05;
    s.z += Math.sin(s.heading) * speed * 0.05;
    trackWake(s.track, s.x - Math.cos(s.heading) * L / 2, s.z - Math.sin(s.heading) * L / 2, s.heading, from + t, 1, L);
  }
  return from + sec;
}
const wakes = (): ShipWakes => new ShipWakes(0, []);
const at = (w: ShipWakes, name: string): THREE.InterleavedBufferAttribute => (w.mesh.geometry.getAttribute(name) as THREE.InterleavedBufferAttribute);
const drawn = (w: ShipWakes): number[] => {
  const i = w.mesh.geometry.index!;
  return w.mesh.visible ? [...new Set(Array.from({ length: w.mesh.geometry.drawRange.count }, (_, k) => i.getX(k)))] : [];
};

describe('the wakes of the ships', () => {
  it('are one mesh, whatever the number of ships, and it grows without a gap', () => {
    const w = wakes();
    for (const n of [1, 24, 25, 130]) {
      w.begin();
      for (let k = 0; k < n; k++) { const s = ship(); const now = sail(s, 0, 20, 7); s.x += k * 500; w.add(s, 1, now); }
      w.end();
      const v = drawn(w);
      expect(v.length % n).toBe(0);
      for (const name of ['position', 'aAt', 'aFoam']) { const a = at(w, name); for (const i of v) expect(Number.isFinite(a.getX(i) + a.getY(i) + a.getZ(i))).toBe(true); }
      expect(at(w, 'aFoam').getX(v[0])).toBe(1);
    }
  });

  it('follow the way she has come round a turn', () => {
    const s = ship();
    const now = sail(s, 0, 60, 7, 7 / 120); // a circle of 120 m about (0, 120)
    const w = wakes();
    w.begin(); w.add(s, 1, now); w.end();
    const p = at(w, 'position');
    const f = at(w, 'aFoam');
    const d = at(w, 'aAt');
    let seen = 0;
    for (const i of drawn(w)) if (d.getX(i) > L * 1.3 && f.getX(i) > 0.5 && Math.abs(d.getY(i)) < 20) { seen++; expect(Math.abs(Math.hypot(p.getX(i), p.getZ(i) - 120) - 126.5)).toBeLessThan(25); }
    expect(seen).toBeGreaterThan(4);
  });

  it('fade when she stops, and then cost nothing; a jump leaves no streak', () => {
    const s = ship();
    const now = sail(s, 0, 30, 7);
    const w = wakes();
    const lies = (t: number, way: number): boolean => { w.begin(); w.add(s, way, t); w.end(); return w.mesh.visible; };
    expect(lies(now + 5, 0)).toBe(true);
    expect(lies(now + 40, 0)).toBe(false);
    trackWake(s.track, 5000, 5000, 0, now + 41, 1, L);
    expect(s.track.n).toBe(1);
  });

  it('keep what lies there when the drawn time steps back by a tick, and go with a ship that sinks', () => {
    const s = ship();
    const now = sail(s, 0, 30, 7);
    const n = s.track.n;
    trackWake(s.track, s.x, s.z, 0, now - 0.1, 1, L);
    expect(s.track.n).toBeGreaterThanOrEqual(n);
    const w = wakes();
    const most = (left: number): number => { w.begin(); w.add(s, 0, now, left); w.end(); return Math.max(...drawn(w).map((i) => at(w, 'aFoam').getX(i))); };
    expect(most(0.25)).toBeCloseTo(most(1) * 0.25);
  });

  it('do not fold over themselves in the tightest turn, and are drawn once hidden for the warm-up', () => {
    const w = wakes();
    w.begin(); w.end();
    expect(w.mesh.visible).toBe(false);
    expect(w.mesh.geometry.drawRange.count).toBeGreaterThan(0);
    for (const turn of [0.21, -0.21, 0.12]) {
      const s = ship();
      const now = sail(s, 0, 60, 7, turn); // (12 degrees a second, as a destroyer: a circle of 33 m)
      w.begin(); w.add(s, 1, now); w.end();
      const p = at(w, 'position');
      const d = at(w, 'aAt');
      const f = at(w, 'aFoam');
      const i = w.mesh.geometry.index!;
      let over = 0;
      for (let k = 0; k < w.mesh.geometry.drawRange.count; k += 3) {
        const [a, b, c] = [i.getX(k), i.getX(k + 1), i.getX(k + 2)];
        if ([a, b, c].some((q) => f.getZ(q) > 0 || d.getX(q) < L * 1.3 || f.getX(q) === 0)) continue;
        if ((p.getX(b) - p.getX(a)) * (p.getZ(c) - p.getZ(a)) - (p.getZ(b) - p.getZ(a)) * (p.getX(c) - p.getX(a)) < -1e-3) over++;
      }
      expect(over).toBe(0);
    }
  });

  it('cost little for large fleets', () => {
    const w = wakes();
    const fleet = Array.from({ length: 60 }, ship);
    let now = 0;
    for (const s of fleet) now = sail(s, 0, 60, 7);
    for (let k = 0; k < 200; k++) { w.begin(); for (const s of fleet) w.add(s, 1, now); w.end(); }
    const t = performance.now();
    for (let k = 0; k < 500; k++) { w.begin(); for (const s of fleet) w.add(s, 1, now); w.end(); }
    expect((performance.now() - t) / 500).toBeLessThan(5); // (0.3 ms on a slow machine)
    expect(w.mesh.geometry.drawRange.count / 3).toBeLessThan(60 * 200);
  });
});
