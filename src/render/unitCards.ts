/**
 * HOW EACH UNIT IS SHOWN: one entry a type, in the order of the battle report. Its names, its NATO-flavoured sign (the counters over the map and the panels draw the same one)
 * and which type stands for a mixed heap of counters. What it does is in docs/data/units.csv; its model is in unitModels.ts, its side view in ui/icons.ts.
 */
export interface UnitCard {
  /** Historical flavour (fictional sides; naming approved by the owner): [Chinese, English]. */
  readonly name: readonly [string, string];
  readonly short: readonly [string, string];
  /** SVG paths in a box of 36 x 24: strokes, and what is filled. The ships have a glyph instead (ships/shipGlyph.ts). */
  readonly sign?: { readonly line?: string; readonly solid?: string };
  /** The highest in a heap is the one its counter shows. */
  readonly rank: number;
}

const oval = (x: number, y: number, rx: number, ry: number): string => `M${x - rx} ${y}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`;
const disc = (x: number, y: number, r: number): string => oval(x, y, r, r);

export const UNIT_CARDS: Readonly<Record<string, UnitCard>> = {
  infantry: {
    name: ['步枪班', 'Rifle Squad'], short: ['步兵', 'Rifles'], rank: 2,
    sign: { line: 'M3 3L33 21M3 21L33 3' },
  },
  // (the infantry cross over two wheels)
  motor_inf: {
    name: ['摩托化步兵班（卡车载运）', 'Motorized Rifles (truck-borne)'], short: ['摩步', 'Motor rifles'], rank: 3,
    sign: { line: 'M3 3L33 15M3 15L33 3', solid: `${disc(12, 19, 2.5)}${disc(24, 19, 2.5)}` },
  },
  recon: {
    name: ['侦察班', 'Recon Section'], short: ['侦察', 'Recon'], rank: 1,
    sign: { line: 'M3 21L33 3' },
  },
  engineer: {
    name: ['突击工兵班', 'Assault Engineers'], short: ['工兵', 'Engineers'], rank: 2,
    sign: { line: 'M8 18V8H28V18M18 8V18' },
  },
  mg: {
    name: ['重机枪组（维克斯式）', 'HMG Team (Vickers-type)'], short: ['机枪', 'HMG'], rank: 3,
    sign: { line: 'M3 3L33 21M3 21L33 3', solid: disc(18, 5, 2) },
  },
  mortar: {
    name: ['81毫米迫击炮', '81 mm Mortar'], short: ['迫击炮', 'Mortar'], rank: 4,
    sign: { line: `${disc(18, 16, 3)}M18 13V4M14 8L18 4L22 8` },
  },
  at_gun: {
    name: ['反坦克炮（6磅式）', 'AT Gun (6-pdr type)'], short: ['反坦克', 'AT gun'], rank: 5,
    sign: { line: 'M8 20L18 5L28 20M18 5V20' },
  },
  aa_gun: {
    name: ['高射炮（40毫米博福斯式）', 'AA Gun (40 mm Bofors-type)'], short: ['高射炮', 'AA gun'], rank: 5,
    sign: { line: 'M10 20A8 8 0 0 1 26 20M18 12V4M14 8L18 4L22 8' },
  },
  howitzer: {
    name: ['105毫米榴弹炮', '105 mm Howitzer'], short: ['榴弹炮', 'Howitzer'], rank: 6,
    sign: { solid: disc(18, 12, 4) },
  },
  // (the gun's dot under two chevrons)
  salvo_launcher: {
    name: ['多管火箭炮（卡车拖曳）', 'Rocket Launcher (truck-towed)'], short: ['火箭炮', 'Rockets'], rank: 6,
    sign: { line: 'M11 12L18 6L25 12M11 8L18 2L25 8', solid: disc(18, 18, 3) },
  },
  // (two small missiles on their truck; the ballistic one is a single tall one)
  tactical_launcher: {
    name: ['战术导弹车', 'Tactical Missile Truck'], short: ['战术弹', 'Tactical'], rank: 6,
    sign: { line: 'M4 19H32', solid: 'M11 19V10L13.5 5L16 10V19ZM20 19V10L22.5 5L25 10V19Z' },
  },
  missile_launcher: {
    name: ['弹道导弹发射车', 'Ballistic Missile Truck'], short: ['弹道弹', 'Ballistic'], rank: 7,
    sign: { line: 'M4 19H32M15 14L11 18M21 14L25 18', solid: 'M15 19V8L18 2L21 8V19Z' },
  },
  // (the gun's dot on a track; one, two or three strokes for its size)
  rail_gun_light: {
    name: ['轻型列车炮（203毫米）', 'Light Railway Gun (203 mm)'], short: ['轻列车炮', 'Light rail gun'], rank: 10,
    sign: { line: 'M3 19H33M8 17V21M18 17V21M28 17V21M18 8V3', solid: disc(18, 12, 3.5) },
  },
  rail_gun_heavy: {
    name: ['重型列车炮（280毫米）', 'Heavy Railway Gun (280 mm)'], short: ['重列车炮', 'Heavy rail gun'], rank: 11,
    sign: { line: 'M3 19H33M8 17V21M18 17V21M28 17V21M15.5 8V3M20.5 8V3', solid: disc(18, 12, 3.5) },
  },
  rail_gun_super: {
    name: ['超重型列车炮（800毫米）', 'Super-heavy Railway Gun (800 mm)'], short: ['巨型列车炮', 'Super rail gun'], rank: 12,
    sign: { line: 'M3 19H33M8 17V21M18 17V21M28 17V21M13 8V3M18 7V2M23 8V3', solid: disc(18, 12, 4) },
  },
  light_tank: {
    name: ['轻型坦克（斯图亚特式）', 'Light Tank (Stuart-type)'], short: ['轻坦', 'Light tk'], rank: 7,
    sign: { line: oval(18, 12, 11, 5) },
  },
  medium_tank: {
    name: ['中型坦克（谢尔曼式）', 'Medium Tank (Sherman-type)'], short: ['中坦', 'Medium tk'], rank: 8,
    sign: { line: `${oval(18, 12, 11, 5)}${oval(18, 12, 6, 2)}` },
  },
  heavy_tank: {
    name: ['重型坦克（虎式）', 'Heavy Tank (Tiger-type)'], short: ['重坦', 'Heavy tk'], rank: 9,
    sign: { line: `${oval(18, 12, 11, 5)}${oval(18, 12, 6, 2)}`, solid: oval(18, 12, 2, 1) },
  },
  supply_truck: {
    name: ['补给卡车（GMC式）', 'Supply Truck (GMC-type)'], short: ['补给车', 'Truck'], rank: 0,
    sign: { line: `M3 12H33${disc(11, 18, 2.5)}${disc(25, 18, 2.5)}` },
  },
  // (a headquarters pennant on its staff)
  commander: {
    name: ['前线指挥官', 'Front Commander'], short: ['指挥官', 'Commander'], rank: 2,
    sign: { line: 'M11 20V4M7 20H15', solid: 'M11 4.5H27L23 8.5L27 12.5H11Z' },
  },
  train: {
    name: ['军列', 'Train'], short: ['军列', 'Train'], rank: 2,
  },
  supply_ship: {
    name: ['补给船', 'Supply Ship'], short: ['补给船', 'Supply ship'], rank: 2,
  },
  troop_ship: {
    name: ['运兵船', 'Troop Ship'], short: ['运兵船', 'Troop ship'], rank: 2,
  },
  merchant_ship: {
    name: ['商船', 'Merchant Ship'], short: ['商船', 'Merchant'], rank: 2,
  },
  destroyer: {
    name: ['驱逐舰', 'Destroyer'], short: ['驱逐舰', 'Destroyer'], rank: 2,
  },
  submarine: {
    name: ['潜艇', 'Submarine'], short: ['潜艇', 'Submarine'], rank: 2,
  },
  battleship: {
    name: ['战列舰', 'Battleship'], short: ['战列舰', 'Battleship'], rank: 2,
  },
  carrier: {
    name: ['航空母舰', 'Aircraft Carrier'], short: ['航母', 'Carrier'], rank: 2,
  },
};

/** The report's order; a type it does not know comes after all it knows. */
export const CARD_ORDER: readonly string[] = Object.keys(UNIT_CARDS);
