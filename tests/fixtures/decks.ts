import { fordDecks } from '../../src/sim/fordDecks';
import { Ground, type Bridge } from '../../src/sim/terrain';
import { dist } from '../../src/sim/vec';
import type { World } from '../../src/sim/world';

/**
 * Crossings for a scene, looked for on the map instead of named by their place: the maps change, what a scene needs does not.
 * `apartM`: no other crossing (bridge or ford) nearer than this; `capM`: no capital nearer; `standM`: foot can stand on the axis so far before and beyond (no sea).
 */
export interface DeckWish { readonly apartM: number; readonly capM: number; readonly bridgesOnly?: boolean; readonly standM?: number }

const at = (d: Deck, f: number, l = 0): { x: number; z: number } => ({ x: d.x + Math.cos(d.angle) * f - Math.sin(d.angle) * l, z: d.z + Math.sin(d.angle) * f + Math.cos(d.angle) * l });
interface Deck { readonly x: number; readonly z: number; readonly angle: number; readonly length: number }

/** Share of the ground within 340 m before and behind the crossing, 60 m to either side of its axis, that infantry can walk on. */
export function openness(w: World, d: Deck): number {
  const nav = w.nav(false, 35);
  let ok = 0;
  let n = 0;
  for (let f = d.length / 2 + 4; f <= 340; f += 10) for (const s of [f, -f]) for (const l of [-60, -20, 0, 20, 60]) {
    n++;
    if (nav.passable(at(d, s, l))) ok++;
  }
  return ok / n;
}

/** Metres of road that run straight on from the deck, the shorter bank. */
export function straightRoad(w: World, d: Deck): number {
  const run = (s: 1 | -1): number => {
    let f = d.length / 2;
    while (f < 160 && [-3, 0, 3].some((l) => { const p = at(d, s * f, l); return w.terrain.groundAt(p.x, p.z) === Ground.Road; })) f += 2;
    return f - d.length / 2;
  };
  return Math.min(run(1), run(-1));
}

function wanted<D extends Deck>(w: World, of: readonly D[], o: DeckWish): D[] {
  const all: Deck[] = o.bridgesOnly ? [...w.terrain.bridges] : [...w.terrain.bridges, ...fordDecks(w)];
  return of.filter((d) => all.every((q) => (q.x === d.x && q.z === d.z) || dist(q, d) >= o.apartM) && w.factions.every((f) => dist(w.hqPos(f.id), d) >= o.capM));
}

const best = <D>(of: D[], v: (d: D) => number): D => {
  if (of.length === 0) throw new Error('no such crossing on this map');
  return of.reduce((a, b) => (v(b) > v(a) ? b : a));
};

/** The bridge with the most open ground round both its ends. */
export const openBridge = (w: World, o: DeckWish): Bridge => best(wanted(w, w.terrain.bridges, o), (d) => openness(w, d));
/** The bridge whose road runs straight on the farthest over both banks, passable for tanks 160 m out (a single tree on the spot does not count). */
export const straightBridge = (w: World, o: DeckWish): Bridge =>
  best(wanted(w, w.terrain.bridges, o).filter((d) => [-160, 160].every((s) => w.nav(true, 18).nearestPassable(at(d, s), 12) !== null) && [-1, 1].every((s) => !o.standM || w.nav(false, 35).nearestPassable(at(d, s * o.standM), 30))), (d) => straightRoad(w, d));
/** The ford with the most open ground round both its ends, no bridge within `bridgeM`. */
export const openFord = (w: World, bridgeM: number, capM: number): Deck =>
  best(wanted(w, fordDecks(w), { apartM: 0, capM }).filter((d) => w.terrain.bridges.every((b) => dist(b, d) >= bridgeM)), (d) => openness(w, d));
