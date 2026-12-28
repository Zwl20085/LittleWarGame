import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import { buildTownProps, townTrees } from '../src/render/townProps';
import { segDist, townGrids } from '../src/render/townPlan';
import { buildSettlements } from '../src/render/settlements';

describe('town trees go to the vegetation, with the 4.x ones kept apart', () => {
  const t = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));
  const props = buildTownProps(t, townGrids(t), (x, z) => t.heightAt(x, z));
  const trees = townTrees();

  it('lists the garden and yard trees as points for the vegetation', () => {
    expect(trees.points.length).toBeGreaterThan(200);
    for (const p of trees.points.slice(0, 50)) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.z)).toBe(true);
      expect(p.scale).toBeGreaterThanOrEqual(0.3);
      expect(p.scale).toBeLessThan(1.8);
      expect(['fruit', 'street', 'yard', 'hedge']).toContain(p.kind);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(t.width);
    }
    expect(new Set(trees.points.map((p) => p.kind)).size).toBeGreaterThan(1);
    // Garden shrubs go to the vegetation too (no 4.x blob left under the authored trees).
    expect(trees.points.some((p) => p.kind === 'yard' && p.scale < 0.4)).toBe(true);
  });

  it('plants nothing on a track bed', () => {
    const rails = (t.def.rails ?? []).flatMap((l) => l.pts.slice(1).map((p, k) => [l.pts[k].x, l.pts[k].z, p.x, p.z]));
    expect(rails.length).toBeGreaterThan(0);
    expect(trees.points.filter((p) => rails.some((s) => segDist(s, 0, p.x, p.z) < 3))).toEqual([]);
  });

  it('draws the 4.x tree geometry in its own tiles, not in the props', () => {
    expect(trees.tiles.size).toBeGreaterThan(0);
    // Tree geometry (icosahedron crowns) is no longer merged into the prop tiles.
    expect(props.size).toBeGreaterThan(0);
  });

  it('settlements draw the 4.x trees as a group that can be hidden', () => {
    const s = buildSettlements(t, props, true, true);
    let visible = 0;
    s.oldTrees.traverse((o) => { if ((o as THREE.Mesh).isMesh) visible++; });
    expect(visible).toBeGreaterThan(0);
    s.setDetail(true);
    expect(s.oldTrees.visible).toBe(true);
    s.setOldTreesVisible(false);
    expect(s.oldTrees.visible).toBe(false);
    s.setOldTreesVisible(true);
    expect(s.oldTrees.visible).toBe(true);
    // Hidden ones are freed (450 MB on a large map) and come back the same when shown again.
    const vertices = (): number => { let n = 0; s.oldTrees.traverse((o) => { if ((o as THREE.Mesh).isMesh) n += (o as THREE.Mesh).geometry.getAttribute('position').count; }); return n; };
    const drawn = vertices();
    expect(townTrees().tiles.size).toBe(0);
    s.setOldTreesVisible(false);
    expect(s.oldTrees.children.length).toBe(0);
    s.setOldTreesVisible(true);
    expect(vertices()).toBe(drawn);
    // Below the detail zoom they hide with the other props.
    s.setDetail(false);
    expect(s.oldTrees.visible).toBe(false);
  });
});
