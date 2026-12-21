/**
 * Output protection (pure, unit-tested).
 * - `softCeiling` / `ceilingCurve`: the live master's last stage, a WaveShaper after the
 *   compressor-limiter: transparent below the knee, a smooth tanh shoulder above, and never
 *   beyond the ceiling. DynamicsCompressor is not a brick wall; this is.
 * - `limit`: a look-ahead peak limiter for offline renders (stereo-linked, instant attack
 *   over the look-ahead window, exponential release), followed by the same hard ceiling.
 */

export const CEILING = 0.98;
const KNEE = 0.86;

/** Map one sample through the soft ceiling. |result| < CEILING for any finite input. */
export function softCeiling(x: number, ceiling = CEILING, knee = KNEE * ceiling): number {
  const a = Math.abs(x);
  if (a <= knee) return x;
  const room = ceiling - knee;
  return Math.sign(x) * (knee + room * Math.tanh((a - knee) / room));
}

/** WaveShaper curve over [-2, 2] (inputs beyond clamp to the ends, which sit below the ceiling). */
export function ceilingCurve(n = 4096, ceiling = CEILING): Float32Array {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = softCeiling(((i / (n - 1)) * 2 - 1) * 2, ceiling);
  return c;
}

export interface LimitStats {
  /** Deepest gain reduction applied (dB, ≤ 0). */
  readonly minGainDb: number;
  readonly peakIn: number;
  readonly peakOut: number;
}

/**
 * Look-ahead limiter, in place on stereo (or mono) channels. Gain is computed from the
 * stereo-linked peak over the next `lookahead` seconds so it is already down when a
 * transient arrives; release is exponential. A final soft ceiling guarantees |x| < ceiling.
 */
export function limit(chs: readonly Float32Array[], sr: number, threshold = 0.9, lookahead = 0.005, release = 0.12, ceiling = CEILING): LimitStats {
  const n = chs[0].length;
  const la = Math.max(1, Math.round(lookahead * sr));
  const peak = new Float32Array(n);
  let peakIn = 0;
  for (let i = 0; i < n; i++) {
    let p = 0;
    for (const ch of chs) p = Math.max(p, Math.abs(ch[i]));
    peak[i] = p;
    peakIn = Math.max(peakIn, p);
  }
  // Sliding-window maximum of the peaks over [i, i + la] (monotonic deque, O(n)).
  const want = new Float32Array(n);
  const dq = new Int32Array(n);
  let head = 0;
  let tailIdx = 0;
  let j = 0;
  for (let i = 0; i < n; i++) {
    while (j < n && j <= i + la) {
      while (tailIdx > head && peak[dq[tailIdx - 1]] <= peak[j]) tailIdx--;
      dq[tailIdx++] = j++;
    }
    while (dq[head] < i) head++;
    const m = peak[dq[head]];
    want[i] = m > threshold ? threshold / m : 1;
  }
  const rel = Math.exp(-1 / (release * sr));
  let g = 1;
  let minG = 1;
  let peakOut = 0;
  for (let i = 0; i < n; i++) {
    g = want[i] < g ? want[i] : want[i] + (g - want[i]) * rel;
    minG = Math.min(minG, g);
    for (const ch of chs) {
      ch[i] = softCeiling(ch[i] * g, ceiling);
      peakOut = Math.max(peakOut, Math.abs(ch[i]));
    }
  }
  return { minGainDb: 20 * Math.log10(minG), peakIn, peakOut };
}
