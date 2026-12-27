import { capitalGrowM } from './capitalSize';
import { CAPITAL_CITY_R, CAPITAL_HOUSES, capitalEdgeM, planCapitalRoads, type CapitalRing, type RingGate } from './capitalRoads';
import type { CityDef, MapDef, MapFeature, ObjectiveDef, RiverDef, SettlementKind, TownDef } from './mapdef';
import { ValueNoise } from './noise';
import { fordPoints, handProfile } from './riverProfile';
import { Rng } from './rng';
import type { V2 } from './vec';

/**
 * 6.0 「双翼平原 / Two Wings Plain」: the hand-made map for two sides that is made for operations in depth (owner,
 * 2026-12-24: four_cities is not suited to deep envelopment and pincer break-throughs).
 *
 * It is cut in seven bands along the way of the attack (x), and everything is written for the WEST side and turned by
 * half a circle round the middle for the EAST (point symmetry: fair, and no side sees the same picture):
 *
 *   z    0 ..  630   the north wing: open, no place, for a wide hook
 *   z  630 .. 1050   the north belt: villages, copses, low hills; West's BULGE town stands 550 m ahead of it on one road
 *   z 1050 .. 1640   the north corridor: open country for armour, the west junction town at its end
 *   z 1640 .. 1960   the middle: a city a side, woods, a low ridge, the observation post: the pocket's ground
 *   z 1960 .. 2550   the south corridor        (the rest mirrored: East's bulge, the south belt, the south wing)
 *
 * In depth, from the first line (x about 2100-2800) back to West's capital (x 420): first belt, second belt, the two
 * junction towns (x 1250) that every road of the front passes, depots behind them. Two arms fit 800 m apart (the two
 * corridors), 1850 m (a wing and the far corridor) and 2900 m (both wings).
 * The one stream a side rises in the middle of its own rear and runs to its own map edge, along the corridors: it
 * covers a depot from the side and closes no way forward and no flank.
 */
export const WINGS = { width: 5200, depth: 3600, seed: 2612 } as const;
const W = WINGS.width;
const D = WINGS.depth;
const CELL = 4;

const p = (x: number, z: number): V2 => ({ x, z });
/** Half a turn round the middle: West's thing at the place of East's. */
const turned = (v: V2): V2 => ({ x: W - v.x, z: D - v.z });

type Kind = 'village' | 'town' | 'city';
interface Spot { readonly id: string; readonly x: number; readonly z: number; readonly kind: Kind; /** Names: West's, East's (zh, en). */ readonly names: readonly [string, string, string, string]; readonly strategic?: boolean }

const CAPITAL = p(420, 1100);
const SPOTS: readonly Spot[] = [
  // the first belt
  { id: 'bulge', x: 2800, z: 900, kind: 'town', names: ['雁嘴镇', 'Goosebill', '鹤颈镇', 'Craneneck'], strategic: true },
  { id: 'neck', x: 2250, z: 900, kind: 'village', names: ['雁颈村', 'Goose Lane', '鹤尾村', 'Crane Lane'] },
  { id: 'wing', x: 2200, z: 680, kind: 'village', names: ['霜篱村', 'Frosthedge', '露篱村', 'Dewhedge'] },
  { id: 'gate', x: 2200, z: 1770, kind: 'town', names: ['石磨镇', 'Quernstead', '木轮镇', 'Millwheel'], strategic: true },
  { id: 'post', x: 2420, z: 1700, kind: 'village', names: ['哨柳村', 'Watchwillow', '哨榆村', 'Watchelm'] },
  { id: 'south', x: 1980, z: 2620, kind: 'town', names: ['麦仓镇', 'Barleyhold', '豆仓镇', 'Beanhold'] },
  { id: 'low', x: 2000, z: 2900, kind: 'village', names: ['芦塘村', 'Reedpool', '菱塘村', 'Caltroppool'] },
  // the second belt
  { id: 'copse', x: 1700, z: 720, kind: 'village', names: ['獾林村', 'Badgercopse', '狐林村', 'Foxcopse'] },
  { id: 'cross', x: 1720, z: 980, kind: 'village', names: ['三岔村', 'Threeways', '四岔村', 'Fourways'] },
  { id: 'heart', x: 1650, z: 1800, kind: 'city', names: ['铜钟市', 'Copperbell', '银铃市', 'Silverchime'] },
  { id: 'kiln', x: 1550, z: 2650, kind: 'village', names: ['红窑村', 'Redkiln', '青窑村', 'Bluekiln'] },
  { id: 'meadow', x: 1500, z: 2880, kind: 'village', names: ['长草村', 'Longmeadow', '短草村', 'Shortmeadow'] },
  // the junctions and what lies between them
  { id: 'junctionN', x: 1250, z: 1275, kind: 'town', names: ['北辐镇', 'Northspoke', '南辐镇', 'Southspoke'] },
  { id: 'junctionS', x: 1250, z: 2330, kind: 'town', names: ['双辕镇', 'Twinshaft', '单辕镇', 'Oneshaft'] },
  { id: 'saddle', x: 1200, z: 1790, kind: 'village', names: ['马鞍村', 'Saddlecroft', '马镫村', 'Stirrupcroft'] },
  { id: 'orchard', x: 1200, z: 700, kind: 'village', names: ['梨园村', 'Pearorchard', '杏园村', 'Plumorchard'] },
  { id: 'chalk', x: 1150, z: 2750, kind: 'village', names: ['白垩村', 'Chalkend', '黄土村', 'Clayend'] },
  // the depots and the capital's own villages, outside its four ring roads
  { id: 'depot', x: 800, z: 1750, kind: 'town', names: ['车站镇', 'Wagonyard', '货栈镇', 'Bargeyard'] },
  { id: 'store', x: 700, z: 2330, kind: 'village', names: ['盐库村', 'Saltstore', '糖库村', 'Sugarstore'] },
  { id: 'heath', x: 800, z: 2720, kind: 'village', names: ['荒石村', 'Stonyheath', '荒沙村', 'Sandyheath'] },
  { id: 'beacon', x: 850, z: 650, kind: 'village', names: ['旧灯村', 'Oldbeacon', '新灯村', 'Newbeacon'] },
  { id: 'smithy', x: 960, z: 1080, kind: 'village', names: ['铁砧村', 'Anvilcote', '铁锤村', 'Hammercote'] },
  { id: 'garden', x: 150, z: 652, kind: 'village', names: ['菜圃村', 'Kalegarth', '花圃村', 'Rosegarth'] },
  { id: 'weir', x: 660, z: 1600, kind: 'village', names: ['苇堰村', 'Sedgeweir', '石堰村', 'Cobbleweir'] },
];
const RADIUS: Readonly<Record<Kind, number>> = { village: 48, town: 95, city: 145 };
const HOUSES: Readonly<Record<Kind, number>> = { village: 26, town: 90, city: 220 };

const at = (id: string): V2 => { const s = SPOTS.find((q) => q.id === id)!; return p(s.x, s.z); };

/** West's roads; the two that run on into no man's land end where East's turned ones begin. */
function westRoads(): V2[][] {
  return [
    // the north road, and the bulge at its end: its only one
    [CAPITAL, at('smithy'), p(1050, 1180), at('junctionN'), p(1480, 1110), at('cross'), p(1980, 920), at('neck')],
    [at('neck'), p(2420, 925), p(2620, 885), at('bulge')],
    // the road of the north corridor, through to East's southern junction (turned: of the south corridor)
    [at('junctionN'), p(1560, 1350), p(1900, 1390), p(2250, 1370), p(2600, 1400), p(2950, 1380), p(3300, 1360), p(3640, 1300), turned(at('junctionS'))],
    // the middle road, half way to the observation post
    [at('weir'), at('depot'), at('saddle'), at('heart'), p(1930, 1800), at('gate'), at('post'), p(2520, 1760), p(2600, 1800)],
    // the wing road: north villages, over to East's (turned: the south ones)
    [at('garden'), at('beacon'), at('orchard'), p(1450, 690), at('copse'), p(1950, 660), at('wing'), p(2450, 540), p(2750, 500), p(3000, 600), turned(at('low'))],
    // across the front: rear, junctions, second belt, first belt
    [CAPITAL, at('garden')],
    [CAPITAL, p(520, 1330), at('weir')],
    [at('depot'), p(745, 2000), at('store'), at('heath'), at('chalk'), at('meadow'), at('low')],
    [at('orchard'), p(1240, 980), at('junctionN'), p(1190, 1540), at('saddle'), p(1215, 2060), at('junctionS'), p(1170, 2540), at('chalk')],
    [at('store'), p(960, 2310), at('junctionS')],
    [at('copse'), at('cross'), p(1760, 1370), p(1690, 1600), at('heart'), p(1720, 2060), p(1700, 2230), p(1600, 2450), at('kiln'), at('meadow')],
    [at('wing'), at('neck'), p(2250, 1370), p(2210, 1580), at('gate'), p(2140, 2000), p(2100, 2235), p(2030, 2420), at('south'), at('low')],
    [at('kiln'), p(1760, 2610), at('south')],
  ];
}

/** Low hills (x, z, r, h) and the ridge of the middle, West's half; slopes stay under 13 degrees, no obstacle to a tank. */
const HILLS: readonly (readonly [number, number, number, number])[] = [
  [2000, 800, 150, 20], [1460, 850, 170, 24], [1010, 860, 150, 20], [2520, 720, 150, 17], [2420, 1860, 150, 20], [2000, 1690, 120, 12],
  [1420, 1900, 130, 16], [1780, 2780, 160, 20], [1330, 2880, 150, 20], [980, 2560, 150, 16], [330, 2560, 260, 34], [250, 3150, 280, 40], [230, 380, 240, 30], [980, 1560, 130, 12],
];

function heights(): Float32Array {
  const nx = W / CELL + 1;
  const nz = D / CELL + 1;
  const out = new Float32Array(nx * nz);
  const noise = new ValueNoise(WINGS.seed);
  const n = out.length;
  for (let j = 0; j <= (nz - 1) / 2; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    const m = n - 1 - k;
    if (k > m) break;
    const x = i * CELL;
    const z = j * CELL;
    // The swell of the plain: the mean of the noise here and at the turned place, so that both halves are one ground.
    const swell = (a: number, b: number): number => 9 * (noise.fbm(a / 620, b / 620, 3) - 0.5) * 2 + 2.6 * (noise.fbm(a / 170 + 9, b / 170 + 3, 2) - 0.5) * 2;
    let h = 24 + (swell(x, z) + swell(W - x, D - z)) / 1.4;
    for (const [hx, hz, r, top] of HILLS) for (const [cx, cz] of [[hx, hz], [W - hx, D - hz]]) {
      const d2 = ((x - cx) ** 2 + (z - cz) ** 2) / (r * r);
      if (d2 < 4) h += top * Math.exp(-d2 * 2.2);
    }
    // the ridge of the middle, highest at the observation post
    const e = Math.max(0, Math.abs(x - W / 2) - 170);
    h += 24 * Math.exp(-((z - D / 2) ** 2 + e * e) / (105 * 105));
    out[k] = out[m] = Math.max(4, h);
  }
  return out;
}

/** The stream of a side: from its spring behind the middle to its own map edge. */
const STREAM: readonly V2[] = [p(1470, 2075), p(1380, 2085), p(1280, 2068), p(1170, 2058), p(1050, 2090), p(920, 2110), p(790, 2085), p(660, 2060), p(520, 2090), p(380, 2140), p(230, 2120), p(100, 2080), p(-10, 2090)];
const STREAM_WIDTH = { narrowM: 24, wideM: 34, fordLenM: 120, bridgeM: 40 } as const;
const STREAM_FORDS: readonly V2[] = [p(1380, 2085), p(1000, 2100), p(560, 2080), p(240, 2120)];

function stream(points: V2[], fords: readonly V2[], roads: readonly (readonly V2[])[]): RiverDef {
  return handProfile(points, fords, roads, STREAM_WIDTH);
}

const segDist = (q: V2, a: V2, b: V2): number => {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((q.x - a.x) * vx + (q.z - a.z) * vz) / (vx * vx + vz * vz || 1)));
  return Math.hypot(q.x - a.x - vx * t, q.z - a.z - vz * t);
};
const lineDist = (q: V2, line: readonly V2[]): number => { let d = Infinity; for (let i = 0; i + 1 < line.length; i++) d = Math.min(d, segDist(q, line[i], line[i + 1])); return d; };

/** Where woods may stand, West's half [x0, x1, z0, z1, how dense 0..1]: the belts and the middle; never a corridor or a wing in front of the second belt. */
const WOODS: readonly (readonly [number, number, number, number, number])[] = [
  [1330, 2720, 670, 1050, 0.62], [880, 1350, 640, 1050, 0.55], [1330, 2600, 1640, 1960, 0.66], [860, 1150, 1480, 1980, 0.55],
  [1260, 2100, 2550, 2990, 0.62], [820, 1130, 2400, 3000, 0.55], [50, 640, 2280, 3550, 0.55], [50, 360, 50, 720, 0.5], [50, 440, 1480, 2000, 0.5], [700, 2600, 30, 150, 0.5], [700, 2600, 3450, 3570, 0.5],
];

function woods(roads: readonly (readonly V2[])[]): { x: number; z: number; r: number }[] {
  const out: { x: number; z: number; r: number }[] = [];
  const rng = new Rng(WINGS.seed + 5);
  const noise = new ValueNoise(WINGS.seed + 404);
  const spots = [...SPOTS.map((s) => ({ x: s.x, z: s.z, r: RADIUS[s.kind] })), { ...CAPITAL, r: 450 }];
  const keep = [...spots, ...spots.map((s) => ({ ...turned(s), r: s.r }))];
  for (let z = 60; z < D - 40; z += 34) for (let x = 60; x <= W / 2; x += 34) {
    const q = p(x + rng.range(-10, 10), z + rng.range(-10, 10));
    // (thinner toward the rim of its area, so that no wood ends in a straight line)
    const density = WOODS.reduce((m, [x0, x1, z0, z1, d]) => Math.max(m, d * Math.min(1, 0.55 + Math.min(q.x - x0, x1 - q.x, q.z - z0, z1 - q.z) / 170) * (q.x >= x0 && q.x <= x1 && q.z >= z0 && q.z <= z1 ? 1 : 0)), 0);
    if (density === 0 || q.x > W / 2 - 30 || noise.fbm(q.x / 210, q.z / 210, 3) < 1 - density) continue;
    if (keep.some((s) => Math.hypot(s.x - q.x, s.z - q.z) < s.r + 40)) continue;
    if (roads.some((l) => lineDist(q, l) < 38) || lineDist(q, STREAM) < 50) continue;
    out.push({ x: q.x, z: q.z, r: 24 });
  }
  return [...out, ...out.map((f) => ({ ...turned(f), r: f.r }))];
}

/** West's capital faces the middle of the map. */
const facingDeg = (): number => (Math.atan2(D / 2 - CAPITAL.z, W / 2 - CAPITAL.x) * 180) / Math.PI;

function capital(west: boolean, ring: CapitalRing | null): CityDef {
  // (toward the middle of the map; a point `side` m to the right of that)
  const facing = (facingDeg() * Math.PI) / 180;
  const f = p(Math.cos(facing), Math.sin(facing));
  const q = (d: number, side = 0): V2 => { const v = p(CAPITAL.x + f.x * d - f.z * side, CAPITAL.z + f.z * d + f.x * side); return west ? v : turned(v); };
  const deg = (facing * 180) / Math.PI + (west ? 0 : 180);
  const own = (g: RingGate): RingGate => (west ? g : { ...g, at: turned(g.at), out: { x: -g.out.x, z: -g.out.z } });
  const grow = capitalGrowM({ ring: ring ?? undefined }); // (outside the suburbs)
  return {
    name: west ? { zh: '灰鹭堡', en: 'Heronsgard' } : { zh: '赤隼堡', en: 'Kestrelgard' },
    hq: q(0), exit: q(70), truck: q(190), vanguard: [q(330 + grow, -70), q(330 + grow), q(330 + grow, 70)], recon: q(300 + grow, -120),
    strongpoints: [{ pos: q(110, -60), facingDeg: deg }, { pos: q(110, 60), facingDeg: deg }],
    forwardDeg: deg,
    ring: ring ? { ...ring, gates: ring.gates.map(own) } : undefined,
  };
}

export function mapWings(): MapDef {
  // The capital's ring roads are planned for West and turned with the rest (its stream is 1,000 m away, its ground is flat).
  const plan = planCapitalRoads(westRoads(), CAPITAL, facingDeg(), CAPITAL_CITY_R, { width: W, depth: D, wet: () => false, slopeDeg: () => 0, grown: { seed: WINGS.seed, turn: 1 } });
  const west = plan.roads;
  const roads = [...west, ...west.map((l) => l.map(turned))];
  const towns: TownDef[] = [];
  const objectives: ObjectiveDef[] = [];
  const features: MapFeature[] = [];
  const cities = [capital(true, plan.ring), capital(false, plan.ring)];
  for (const c of cities) {
    towns.push({ x: c.hq.x, z: c.hq.z, r: capitalEdgeM(c, CAPITAL_CITY_R), buildings: CAPITAL_HOUSES.city + CAPITAL_HOUSES.suburb, kind: 'capital' });
    features.push({ kind: 'city', name: c.name, pos: c.hq, radius: 150 });
  }
  SPOTS.forEach((s, k) => {
    for (const side of [0, 1] as const) {
      const pos = side === 0 ? p(s.x, s.z) : turned(s);
      const name = side === 0 ? { zh: s.names[0], en: s.names[1] } : { zh: s.names[2], en: s.names[3] };
      const r = RADIUS[s.kind];
      towns.push({ ...pos, r, buildings: HOUSES[s.kind], kind: s.kind as SettlementKind });
      objectives.push({ id: `${side === 0 ? 'w' : 'e'}_${s.id}`, type: k % 2 === 0 ? 'industry' : 'manpower', pos, name, kind: s.kind, strategic: s.strategic === true, radius: Math.max(30, Math.min(70, r * 0.55)) });
      features.push({ kind: s.kind === 'city' ? 'city' : 'town', name, pos, radius: r });
    }
  });
  const ridge = { zh: '隼背高地', en: 'Falconback' };
  objectives.push({ id: 'watch', type: 'observation', pos: p(W / 2, D / 2), name: ridge, kind: 'point', strategic: true, radius: 30 });
  features.push({ kind: 'hill', name: ridge, pos: p(W / 2, D / 2), radius: 160 });

  const rivers = [stream([...STREAM], STREAM_FORDS, west), stream(STREAM.map(turned), STREAM_FORDS.map(turned), west.map((l) => l.map(turned)))];
  rivers.forEach((r, i) => {
    features.push({ kind: 'river', name: i === 0 ? { zh: '苇带溪', en: 'Sedge Brook' } : { zh: '石带溪', en: 'Cobble Brook' }, pos: r.points[6], radius: 60 });
    for (const q of fordPoints(r, r.profile!)) features.push({ kind: 'ford', name: { zh: '浅滩', en: 'Ford' }, pos: q, radius: STREAM_WIDTH.fordLenM / 2 });
  });
  return {
    id: 'two_wings',
    name: { zh: '双翼平原', en: 'Two Wings Plain' },
    width: W, depth: D, seed: WINGS.seed, baseHeight: 0, noiseAmp: 0, hills: [], ridges: [],
    roads, forests: woods(roads), towns, mud: [], rivers, cities, objectives, features, heightfield: heights(),
  };
}
