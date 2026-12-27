// The Rust core as a wasm module, seen from TypeScript.
import { readFileSync } from 'node:fs';

type Fn = (...a: number[]) => number;
export class Core {
  private constructor(private readonly x: Record<string, Fn> & { memory: WebAssembly.Memory }) {}
  static async load(file: string): Promise<Core> {
    const { sin, cos, tan, asin, acos, atan, atan2, exp, log, pow } = Math;
    let x!: Core['x'];
    const fail = (p: number, n: number): void => { throw new Error(new TextDecoder().decode(new Uint8Array(x.memory.buffer, p >>> 0, n))); };
    const say = (p: number, n: number): void => console.log(new TextDecoder().decode(new Uint8Array(x.memory.buffer, p >>> 0, n)));
    const w = await WebAssembly.instantiate(readFileSync(file), { m: { sin, cos, tan, asin, acos, atan, atan2, exp, log, pow, now: () => performance.now(), fail, say } });
    x = w.instance.exports as unknown as Core['x'];
    x.init();
    return new Core(x);
  }
  /** What the core reads. */
  static text(v: unknown): string {
    return JSON.stringify(v, (_, x: unknown) => (x instanceof Map || x instanceof Set ? [...x] : ArrayBuffer.isView(x) ? Array.from(x as unknown as ArrayLike<number>) : typeof x !== 'number' || Number.isFinite(x) ? x : Number.isNaN(x) ? 'NaN' : x > 0 ? 'Inf' : '-Inf'));
  }
  private give(v: unknown): [number, number] {
    const b = new TextEncoder().encode(Core.text(v));
    const p = this.x.alloc(b.length) >>> 0;
    new Uint8Array(this.x.memory.buffer, p, b.length).set(b);
    return [p, b.length];
  }
  private taken(n: number): unknown { return JSON.parse(new TextDecoder().decode(new Uint8Array(this.x.memory.buffer, this.x.out_at() >>> 0, n))); }
  map(opt: unknown): void { this.x.map_make(...this.give(opt)); }
  mapJson(): unknown { return this.taken(this.x.map_json()); }
  create(data: unknown, config: unknown): void { this.x.create(...this.give(data), ...this.give(config)); }
  step(): void { this.x.step(); }
  digest(): number { return this.x.digest(); }
  dump(): unknown { return this.taken(this.x.dump()); }
  bytes(): number { return this.x.memory.buffer.byteLength; }
}

/** The first differences between a value of the TypeScript core and the same out of the Rust one (`null`, a missing field and an unset one are the same). */
export function differ(a: unknown, b: unknown, at = '', out: string[] = [], max = 20): string[] {
  if (out.length >= max) return out;
  const nil = (v: unknown): boolean => v === undefined || v === null;
  if (typeof a === 'function' || typeof b === 'function') return out;
  if (typeof a === 'number' && typeof b === 'string') b = b === 'NaN' ? NaN : b === 'Inf' ? Infinity : b === '-Inf' ? -Infinity : b;
  if (nil(a)) { if (!nil(b) && b !== 0 && b !== false && b !== '') out.push(`${at}: ${JSON.stringify(a)} -> ${JSON.stringify(b)?.slice(0, 80)}`); return out; }
  if (a instanceof Map) a = [...a].map(([k, v]) => [k, v]);
  else if (a instanceof Set) a = [...a];
  else if (ArrayBuffer.isView(a)) a = Array.from(a as unknown as ArrayLike<number>);
  if (typeof a !== 'object') { if (a !== b && !(Number.isNaN(a) && Number.isNaN(b))) out.push(`${at}: ${String(a)} -> ${JSON.stringify(b)?.slice(0, 80)}`); return out; }
  if (nil(b) || typeof b !== 'object') { out.push(`${at}: ${JSON.stringify(a)?.slice(0, 80)} -> ${JSON.stringify(b)}`); return out; }
  if (Array.isArray(a)) {
    const q = b as unknown[];
    if (Array.isArray(b) && a.length !== q.length) out.push(`${at}.length: ${a.length} -> ${q.length}`);
    for (let i = 0; i < a.length; i++) differ(a[i], Array.isArray(b) ? q[i] : (b as Record<string, unknown>)[`_${i}`], `${at}[${i}]`, out, max);
    return out;
  }
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) differ(x[k], y[k], `${at}.${k}`, out, max);
  return out;
}
