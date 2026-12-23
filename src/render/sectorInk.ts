import * as THREE from 'three';
import type { Sector, SectorState } from '../sim/sectors';
import type { World } from '../sim/world';
import type { CounterMask } from './overlay/counterMask';
import { polyline, tick } from './overlay/inkShapes';
import { InkBuffer, inkMesh, inkUniforms, swapGeometry, type InkView, type StrokeStyle } from './overlay/inkStroke';
import { inkHex } from './overlay/inkPalette';

/**
 * 6.0 the sectors of the continuous front on the map (sim/sectors.ts; the data travels with the faction's command in
 * the snapshot). Along each sector's stand line: a thin stroke in the colour of its state, with a tick across each end
 * on the enemy side, so that the player sees where the line is held and where it gapes:
 *   manned = green, solid · thin (short of its screen) = amber, solid · stretched (one squad pickets several) =
 *   grey-violet, dashed · unmanned = red, dotted.
 * Shown with the fronts layer (the same toggle as the front lines and the drawn orders). One merged mesh, rebuilt only
 * when a sector's line or state changed.
 */
const LIFT = 3.4;
const BIAS = 0.0085;
const DARK = '#1c1f1b';

export const SECTOR_COLOR: Record<SectorState, string> = { manned: '#6fa565', thin: '#d9a640', stretched: '#8d7fa8', unmanned: '#c8553d' };
const DASH: Record<SectorState, StrokeStyle['dash']> = { manned: 'solid', thin: 'solid', stretched: 'dash', unmanned: 'dot' };

function mix(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 16777619) >>> 0;
}

export class SectorInk {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.Mesh;
  private readonly uniforms = inkUniforms(0.9, BIAS);
  private readonly view: InkView = { ppm: 1, rimK: 1 };
  private readonly buf: InkBuffer;
  private sig = NaN;

  constructor(heightAt: (x: number, z: number) => number) {
    this.mesh = inkMesh(this.uniforms, this.view, 5);
    this.buf = new InkBuffer(heightAt, LIFT);
    this.group.add(this.mesh);
  }

  setCounterMask(mask: CounterMask | null): void {
    this.view.mask = mask;
  }

  /** Per frame: zoom, and a rebuild when a sector changed. The player sees their own side's; a spectator every side's. */
  sync(w: World, playerId: number, spectator: boolean, visible: boolean, ppm: number): void {
    this.view.ppm = ppm;
    this.mesh.visible = visible;
    if (!visible) return;
    let h = mix(2166136261, spectator ? 7 : playerId + 11);
    const lists: (readonly Sector[])[] = [];
    for (const f of w.factions) {
      if ((!spectator && f.id !== playerId) || !f.alive) continue;
      const list = f.command.sectors?.list ?? [];
      lists.push(list);
      for (const s of list) {
        const p = s.stand?.[0] ?? s.a;
        h = mix(mix(mix(h, s.id * 8 + s.state.length), Math.round(p.x) * 31 + Math.round(p.z)), Math.round(s.shiftM ?? 0));
      }
    }
    if (h === this.sig) return;
    this.sig = h;
    const b = this.buf;
    b.reset();
    for (const list of lists) for (const s of list) {
      const pts = s.stand ?? s.pts;
      if (pts.length < 2) continue;
      const hex = SECTOR_COLOR[s.state];
      const st: StrokeStyle = { ink: inkHex(hex, 0.9, 0.85), rim: DARK, rimK: 0.8, alpha: 0.9, dash: DASH[s.state] };
      polyline(b, pts, { half: s.state === 'unmanned' ? 1.6 : 1.2 }, st);
      const n = { x: Math.cos(s.facing), z: Math.sin(s.facing) };
      const solid: StrokeStyle = { ...st, dash: 'solid' };
      for (const p of [pts[0], pts[pts.length - 1]]) tick(b, p, n, -3, 9, 1.4, solid);
    }
    swapGeometry(this.mesh, b);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
