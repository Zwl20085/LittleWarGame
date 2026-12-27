/**
 * ITU-R BS.1770-4 / EBU R128 integrated loudness (pure, for the offline sample renders):
 * K-weighting (high shelf + high pass), 400 ms blocks with 75 % overlap, absolute gate at
 * -70 LUFS and relative gate at -10 LU. Channel weights 1 (L, R).
 */
import { Biquad } from '../biquad';

const BLOCK_S = 0.4;
const HOP_S = 0.1;
const ABS_GATE = -70;
const REL_GATE = -10;

/** K-weighted copy of one channel. */
export function kWeight(x: Float32Array, sr: number): Float32Array {
  const y = x.slice();
  new Biquad('hs', sr, 1681.974450955533, 0.7071752369554196, 3.999843853973347).run(y);
  new Biquad('hp', sr, 38.13547087602444, 0.5003270373238773).run(y);
  return y;
}

const toLufs = (ms: number): number => -0.691 + 10 * Math.log10(Math.max(1e-20, ms));

/** Integrated loudness (LUFS) of one or more channels; -Infinity for silence. */
export function integratedLufs(chs: readonly Float32Array[], sr: number): number {
  const k = chs.map((c) => kWeight(c, sr));
  const n = chs[0].length;
  const block = Math.round(BLOCK_S * sr);
  const hop = Math.round(HOP_S * sr);
  if (n < block) return -Infinity;
  // Prefix sums of the squared K-weighted signal (summed over channels).
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const c of k) s += c[i] * c[i];
    pre[i + 1] = pre[i] + s;
  }
  const z: number[] = [];
  for (let s0 = 0; s0 + block <= n; s0 += hop) z.push((pre[s0 + block] - pre[s0]) / block);
  const abs = z.filter((m) => toLufs(m) > ABS_GATE);
  if (!abs.length) return -Infinity;
  const rel = toLufs(abs.reduce((a, b) => a + b, 0) / abs.length) + REL_GATE;
  const gated = abs.filter((m) => toLufs(m) > rel);
  return toLufs(gated.reduce((a, b) => a + b, 0) / gated.length);
}

/** Sample peak in dBFS over all channels. */
export function peakDb(chs: readonly Float32Array[]): number {
  let p = 0;
  for (const c of chs) for (let i = 0; i < c.length; i++) p = Math.max(p, Math.abs(c[i]));
  return 20 * Math.log10(Math.max(1e-12, p));
}
