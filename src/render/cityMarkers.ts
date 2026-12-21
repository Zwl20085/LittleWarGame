import * as THREE from 'three';
import type { World } from '../sim/world';
import { clothFlag } from './flags';

/**
 * Each faction's headquarters building with its flag and the coloured ring around it (moved from
 * renderer.ts). Built once into `scene`; never moves. Returns the rings (the start-screen diorama
 * hides them).
 */
export function buildCityMarkers(scene: THREE.Scene, w: World): THREE.Mesh[] {
  const rings: THREE.Mesh[] = [];
  for (const f of w.factions) {
    const c = w.cityOf(f.id);
    const y = w.terrain.heightAt(c.hq.x, c.hq.z);
    const g = new THREE.Group();
    const stone = new THREE.MeshStandardMaterial({ color: '#cfc6b0', roughness: 0.95 });
    const roof = new THREE.MeshStandardMaterial({ color: '#5f5a52', roughness: 0.9 });
    const main = new THREE.Mesh(new THREE.BoxGeometry(22, 12, 16), stone);
    main.position.y = 6;
    const top = new THREE.Mesh(new THREE.BoxGeometry(24, 2, 18), roof);
    top.position.y = 13;
    const tower = new THREE.Mesh(new THREE.BoxGeometry(6, 22, 6), stone);
    tower.position.set(6, 11, 0);
    const flag = clothFlag(f.color);
    flag.scale.setScalar(1.35);
    flag.position.set(6, 28.5, 0);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 10, 6), roof);
    pole.position.set(6, 26, 0);
    for (const m of [main, top, tower, flag, pole]) {
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    }
    g.position.set(c.hq.x, y, c.hq.z);
    g.rotation.y = -(c.forwardDeg * Math.PI) / 180;
    flag.rotation.y -= g.rotation.y; // stream with the world wind, not the building axis
    const ring = new THREE.Mesh(new THREE.RingGeometry(33.5, 35, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: f.color, transparent: true, opacity: 0.7, depthWrite: false }));
    ring.position.set(c.hq.x, y + 1.2, c.hq.z);
    scene.add(g, ring);
    rings.push(ring);
  }
  return rings;
}
