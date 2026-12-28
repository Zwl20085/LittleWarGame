import * as THREE from 'three';
import type { World } from '../sim/world';
import { clothFlag } from './flags';
import { headquartersGeometry, headquartersMaterial, HQ_FLAG_Y } from './headquarters';

/**
 * Each faction's headquarters (headquarters.ts) with its flag and the coloured ring around it. Built
 * once into `scene`; never moves. Returns the rings (the start-screen diorama hides them).
 */
export function buildCityMarkers(scene: THREE.Scene, w: World): THREE.Mesh[] {
  const rings: THREE.Mesh[] = [];
  const material = headquartersMaterial();
  for (const f of w.factions) {
    const c = w.cityOf(f.id);
    const y = w.terrain.heightAt(c.hq.x, c.hq.z);
    const g = new THREE.Group();
    const palace = new THREE.Mesh(headquartersGeometry(new THREE.Color(f.color)), material);
    palace.name = 'headquarters';
    palace.castShadow = true;
    palace.receiveShadow = true;
    const flag = clothFlag(f.color);
    flag.scale.setScalar(1.35);
    flag.position.set(0, HQ_FLAG_Y, -1);
    g.add(palace, flag);
    g.position.set(c.hq.x, y, c.hq.z);
    // The front (+z) looks the way the capital faces.
    g.rotation.y = Math.PI / 2 - (c.forwardDeg * Math.PI) / 180;
    flag.rotation.y -= g.rotation.y; // stream with the world wind, not the building axis
    const ring = new THREE.Mesh(new THREE.RingGeometry(33.5, 35, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: f.color, transparent: true, opacity: 0.7, depthWrite: false }));
    ring.position.set(c.hq.x, y + 1.2, c.hq.z);
    scene.add(g, ring);
    rings.push(ring);
  }
  return rings;
}
