import { readFileSync } from 'node:fs';
import { Core } from '../src/core/core';

/** The core as it was built last (`PROFILE`: which build). */
export const loadCore = (): Promise<Core> => Core.load(new WebAssembly.Module(readFileSync(`core/rust/target/wasm32-unknown-unknown/${process.env.PROFILE ?? 'release'}/lw_sim.wasm`)));

/** The first differences between a value of the TypeScript core and the same out of the Rust one (`null`, a missing field and an unset one are the same). */
export function differ(a: unknown, b: unknown, exact = false, at = '', out: string[] = [], max = 20): string[] {
  if (out.length >= max) return out;
  const nil = (v: unknown): boolean => v === undefined || v === null;
  if (typeof a === 'function' || typeof b === 'function') return out;
  // (a field that may be left out and may be null says null in the core; nobody tells the two apart: the compiler looks after that in src/sim)
  if (exact && a === null && b === undefined) { out.push(`${at}: ${String(a)} -> ${String(b)}`); return out; }
  if (nil(a)) { if (!nil(b) && b !== 0 && b !== false && b !== '') out.push(`${at}: ${JSON.stringify(a)} -> ${JSON.stringify(b)?.slice(0, 80)}`); return out; }
  // (`exact`: what the page gets must be what it got; the state may say a list where a table is)
  if (exact && a !== null && typeof a === 'object' && b !== null && typeof b === 'object' && (a instanceof Map !== b instanceof Map || a instanceof Set !== b instanceof Set || ArrayBuffer.isView(a) !== ArrayBuffer.isView(b))) { out.push(`${at}: another kind of collection`); return out; }
  const list = (v: unknown): unknown => (v instanceof Map || v instanceof Set ? [...v] : ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v);
  a = list(a); b = list(b);
  if (typeof a !== 'object') { if (a !== b && !(Number.isNaN(a) && Number.isNaN(b))) out.push(`${at}: ${String(a)} -> ${JSON.stringify(b)?.slice(0, 80)}`); return out; }
  if (nil(b) || typeof b !== 'object') { out.push(`${at}: ${JSON.stringify(a)?.slice(0, 80)} -> ${JSON.stringify(b)}`); return out; }
  if (Array.isArray(a)) {
    const q = b as unknown[];
    if (Array.isArray(b) && a.length !== q.length) out.push(`${at}.length: ${a.length} -> ${q.length}`);
    for (let i = 0; i < a.length; i++) differ(a[i], Array.isArray(b) ? q[i] : (b as Record<string, unknown>)[`_${i}`], exact, `${at}[${i}]`, out, max);
    return out;
  }
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) differ(x[k], y[k], exact, `${at}.${k}`, out, max);
  return out;
}
