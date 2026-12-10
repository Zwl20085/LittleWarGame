import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { InstanceLayer } from '../src/render/units/instanceLayer';

const ATTRS = [{ name: 'aA', size: 4 }];
const mk = (g: THREE.BufferGeometry, parent = new THREE.Group()): InstanceLayer => new InstanceLayer(parent, g, new THREE.MeshBasicMaterial(), null, ATTRS, 4);

describe('InstanceLayer owns its geometry (its per-instance attributes live on it)', () => {
  it('throws when a second live layer is built on the same geometry', () => {
    const g = new THREE.BoxGeometry();
    g.name = 'house-a';
    mk(g);
    expect(() => mk(g)).toThrow(/house-a.*already belongs to another live InstanceLayer/);
    // A clone is a different geometry: fine.
    expect(() => mk(g.clone())).not.toThrow();
  });

  it('dispose releases the geometry for a new layer', () => {
    const g = new THREE.BoxGeometry();
    const a = mk(g);
    a.dispose();
    expect(() => mk(g)).not.toThrow();
  });

  it('growing keeps ownership (same geometry, no self-conflict) and the warm-up stand-in is not a layer', () => {
    const g = new THREE.BoxGeometry();
    const a = mk(g);
    for (let i = 0; i < 40; i++) a.add();
    a.end();
    const stand = a.warmMesh();
    expect(stand.geometry).toBe(g);
    // The stand-in only reads the layer's attributes: the layer's arrays are unchanged by it.
    expect(a.data.get('aA')).toBe(g.getAttribute('aA').array);
    expect(() => mk(g)).toThrow();
  });
});
