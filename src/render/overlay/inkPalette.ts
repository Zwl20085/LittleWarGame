/**
 * Map ink colours: a faction or order colour turned into a period staff-map ink (same hue, less
 * saturated, lightness held in a band that reads on snow and on grass) and a darker rim of the
 * same hue for the soft outline. Pure sRGB hex in, sRGB hex out.
 */

export type Hsl = readonly [h: number, s: number, l: number];

const HEX = /^#([0-9a-f]{6})$/i;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** `#rrggbb` to HSL (h in [0,1), s and l in [0,1]). Throws on anything else. */
export function hexToHsl(hex: string): Hsl {
  const m = HEX.exec(hex);
  if (!m) throw new Error(`inkPalette: not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-9) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h /= 6;
  return [h < 0 ? h + 1 : h, clamp(s, 0, 1), l];
}

/** HSL to `#rrggbb`. */
export function hslToHex([h, s, l]: Hsl): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 1) + 1) % 1) * 6;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r1, g1, b1] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  const to = (v: number): string => Math.round(clamp(v + m, 0, 1) * 255).toString(16).padStart(2, '0');
  return `#${to(r1)}${to(g1)}${to(b1)}`;
}

/**
 * Ink of a colour: same hue, saturation cut to `satK` (default ~70 %, at most `satMax`), lightness
 * held in [0.30, 0.82].
 */
export function inkHex(hex: string, satK = 0.72, satMax = 0.62): string {
  const [h, s, l] = hexToHsl(hex);
  return hslToHex([h, Math.min(s * satK, satMax), clamp(l * 0.92, 0.3, 0.82)]);
}

/** Rim (soft outline) of a colour: same hue, dark (lightness 0.12..0.30). */
export function rimHex(hex: string): string {
  const [h, s, l] = hexToHsl(hex);
  return hslToHex([h, Math.min(s * 0.8, 0.55), clamp(l * 0.42, 0.12, 0.3)]);
}

/** Faction edge under an order line: same hue, mid-dark (lightness 0.20..0.42), still recognisable. */
export function edgeHex(hex: string): string {
  const [h, s, l] = hexToHsl(hex);
  return hslToHex([h, Math.min(s * 0.85, 0.6), clamp(l * 0.62, 0.2, 0.42)]);
}

/** Mix of two `#rrggbb` colours in sRGB (`t` = share of `b`, 0..1). */
export function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (s: number): number => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t);
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, '0')).join('')}`;
}
