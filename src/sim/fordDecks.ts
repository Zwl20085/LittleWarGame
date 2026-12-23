import type { RiverDef } from './mapdef';
import { fordableStretches, pointAtS, RIVER, widthAtS } from './riverProfile';
import { Ground, type Bridge } from './terrain';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 fords as crossings of the storm gate (stormGate.ts, crossingGate.ts; .probe/5.1/crowd). The gate knew bridges
 * only: a wave let over the bridge at its flow met again at the next ford on its way (seed 11, 2040-2220 s,
 * ford (2920, 2750): 116 squads of a storm within 40 m, 55 of them in the water). A ford is a "deck" across its river.
 */
export const FORD_DECKS = {
  /** Deck ids of fords start here (bridges keep their index; pontoons are added to those during a match). */
  idBase: 10000,
  /** The deck reaches this far past the channel on each bank (m). */
  bankM: 5,
  /**
   * A route leg over the river within this of a ford deck's centre fords there (m): half of RIVER.fordLaneM, the spacing
   * of the decks of a fordable stretch (stretchDecks); a bridge nearer by is asked first.
   */
  legHitM: 40,
} as const;

/** A/B switch (scripts and tests): off = bridges only. */
export const FORD_DECKS_AB = { on: true };

export type Deck = Pick<Bridge, 'x' | 'z' | 'angle' | 'length'>;

/** The ford at `f` as a deck: centred on the river's line, its axis across it. Pure. */
export function fordDeck(river: Pick<RiverDef, 'points' | 'width'>, f: V2): Deck {
  let best = { d: Infinity, x: f.x, z: f.z, angle: 0 };
  for (let i = 0; i + 1 < river.points.length; i++) {
    const a = river.points[i];
    const b = river.points[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((f.x - a.x) * dx + (f.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const x = a.x + dx * t;
    const z = a.z + dz * t;
    const d = Math.hypot(f.x - x, f.z - z);
    if (d < best.d) best = { d, x, z, angle: Math.atan2(dz, dx) + Math.PI / 2 };
  }
  return { x: best.x, z: best.z, angle: best.angle, length: river.width + 2 * FORD_DECKS.bankM };
}

/**
 * 6.0 the decks of the map's fordable stretches (riverProfile.ts). A ford is a stretch of river now, not a point: it
 * is cut into parallel decks at most RIVER.fordLaneM apart (= 2 x legHitM, so every way across the stretch is some
 * deck's), each with its own approach, lanes, gate and queue. A 300 m ford therefore passes four times what a 6 m
 * bridge deck does, and the bridge choice (corridor.ts) weighs each of its decks by its own load. A ford point of a
 * river without a profile is one deck, as in 5.1.
 */
export function stretchDecks(def: Pick<World['terrain']['def'], 'rivers'>): Deck[] {
  const out: Deck[] = [];
  for (const st of fordableStretches(def)) {
    const river = def.rivers[st.river];
    const n = Math.max(1, Math.ceil(st.lengthM / RIVER.fordLaneM));
    for (let k = 0; k < n; k++) {
      const s = st.s0 + ((k + 0.5) * st.lengthM) / n;
      const p = pointAtS(river, s);
      out.push({ x: p.x, z: p.z, angle: p.angle + Math.PI / 2, length: widthAtS(river, s) + 2 * FORD_DECKS.bankM });
    }
  }
  return out;
}

const cache = new WeakMap<World, readonly Deck[]>();

/** The map's fords as decks (none with the switch off). */
export function fordDecks(world: World): readonly Deck[] {
  if (!FORD_DECKS_AB.on) return [];
  let ds = cache.get(world);
  if (!ds) {
    ds = stretchDecks(world.terrain.def).filter((d) => world.terrain.groundAt(d.x, d.z) === Ground.Ford);
    cache.set(world, ds);
  }
  return ds;
}

export const isFord = (id: number): boolean => id >= FORD_DECKS.idBase;

/** The crossing with this id: a bridge by its index, a ford from idBase on. */
export const deckAt = (world: World, id: number): Deck | undefined => (isFord(id) ? fordDecks(world)[id - FORD_DECKS.idBase] : world.terrain.bridges[id]);
