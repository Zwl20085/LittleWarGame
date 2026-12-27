import { TAU } from './dsp';

/** RBJ-cookbook biquad (transposed direct form II), processed in place. */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  constructor(type: 'lp' | 'hp' | 'bp' | 'peak' | 'hs' | 'ls', sr: number, f: number, q = 0.707, gainDb = 0) {
    this.set(type, sr, f, q, gainDb);
  }

  set(type: 'lp' | 'hp' | 'bp' | 'peak' | 'hs' | 'ls', sr: number, f: number, q = 0.707, gainDb = 0): void {
    const w = (TAU * Math.min(f, sr * 0.45)) / sr;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const alpha = sw / (2 * Math.max(0.05, q));
    const A = Math.pow(10, gainDb / 40);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    if (type === 'lp') [b0, b1, b2, a0, a1, a2] = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2, 1 + alpha, -2 * cw, 1 - alpha];
    else if (type === 'hp') [b0, b1, b2, a0, a1, a2] = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2, 1 + alpha, -2 * cw, 1 - alpha];
    else if (type === 'bp') [b0, b1, b2, a0, a1, a2] = [alpha, 0, -alpha, 1 + alpha, -2 * cw, 1 - alpha];
    else if (type === 'peak') [b0, b1, b2, a0, a1, a2] = [1 + alpha * A, -2 * cw, 1 - alpha * A, 1 + alpha / A, -2 * cw, 1 - alpha / A];
    else {
      const s = 2 * Math.sqrt(A) * alpha;
      const sh = type === 'hs' ? 1 : -1;
      b0 = A * ((A + 1) + sh * (A - 1) * cw + s);
      b1 = -2 * sh * A * ((A - 1) + sh * (A + 1) * cw);
      b2 = A * ((A + 1) + sh * (A - 1) * cw - s);
      a0 = (A + 1) - sh * (A - 1) * cw + s;
      a1 = 2 * sh * ((A - 1) - sh * (A + 1) * cw);
      a2 = (A + 1) - sh * (A - 1) * cw - s;
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  tick(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  run(buf: Float32Array, from = 0, to = buf.length): Float32Array {
    for (let i = from; i < to; i++) buf[i] = this.tick(buf[i]);
    return buf;
  }
}
