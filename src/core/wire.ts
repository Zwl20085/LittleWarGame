/**
 * What crosses the border of the Rust core (core/rust/src/lib.rs): one buffer with a length (u32) and four empty bytes, a JSON text, and from the
 * next multiple of 8 on the numbers of the typed arrays, as they are. In the text such an array is `"\u0001f64:<where>:<how many>"`, a number that
 * JSON has no word for `"\u0001NaN"`, `"\u0001Inf"`, `"\u0001-Inf"`, `"\u0001-0"`, and a Map or a Set `{"\u0001m":[[k, v], ...]}`, `{"\u0001s":[...]}`.
 */
const KINDS = {
  i8: Int8Array, u8: Uint8Array, i16: Int16Array, u16: Uint16Array, i32: Int32Array, u32: Uint32Array, f32: Float32Array, f64: Float64Array,
} as const;
type Numbers = InstanceType<(typeof KINDS)[keyof typeof KINDS]>;
const kindOf = (a: Numbers): string => Object.keys(KINDS).find((k) => a instanceof KINDS[k as keyof typeof KINDS])!;
const ODD: Readonly<Record<string, number>> = { '\u0001NaN': NaN, '\u0001Inf': Infinity, '\u0001-Inf': -Infinity, '\u0001-0': -0 };

export function pack(value: unknown): Uint8Array {
  const beside: Numbers[] = [];
  let at = 0;
  const text = new TextEncoder().encode(JSON.stringify(value, (_, x: unknown) => {
    if (typeof x === 'number') return Object.is(x, -0) ? '\u0001-0' : Number.isFinite(x) ? x : Number.isNaN(x) ? '\u0001NaN' : x > 0 ? '\u0001Inf' : '\u0001-Inf';
    if (x instanceof Map) return { '\u0001m': [...x] };
    if (x instanceof Set) return { '\u0001s': [...x] };
    if (!ArrayBuffer.isView(x)) return x;
    const a = x as Numbers;
    const told = `\u0001${kindOf(a)}:${at}:${a.length}`;
    beside.push(a);
    at = Math.ceil((at + a.byteLength) / 8) * 8;
    return told;
  }));
  const from = Math.ceil((8 + text.length) / 8) * 8;
  const out = new Uint8Array(from + at);
  new DataView(out.buffer).setUint32(0, text.length, true);
  out.set(text, 8);
  let to = from;
  for (const a of beside) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), to);
    to = Math.ceil((to + a.byteLength) / 8) * 8;
  }
  return out;
}

/** The value of a buffer that begins at a multiple of 8. Its typed arrays are views of that buffer. */
export function unpack(b: Uint8Array): unknown {
  const len = new DataView(b.buffer, b.byteOffset).getUint32(0, true);
  const from = b.byteOffset + Math.ceil((8 + len) / 8) * 8;
  const real = (x: unknown): unknown => {
    if (typeof x === 'string') {
      if (x.charCodeAt(0) !== 1) return x;
      if (x in ODD) return ODD[x];
      const [kind, at, n] = x.slice(1).split(':');
      return new KINDS[kind as keyof typeof KINDS](b.buffer as ArrayBuffer, from + Number(at), Number(n));
    }
    if (typeof x !== 'object' || x === null) return x;
    if (Array.isArray(x)) {
      for (let i = 0; i < x.length; i++) { const v: unknown = x[i]; if (typeof v === 'string' || typeof v === 'object') x[i] = real(v); }
      return x;
    }
    const o = x as Record<string, unknown>;
    for (const k in o) {
      const v = o[k];
      if (k.charCodeAt(0) === 1) return k === '\u0001m' ? new Map(real(v) as [unknown, unknown][]) : new Set(real(v) as unknown[]);
      if (typeof v === 'string' || typeof v === 'object') o[k] = real(v);
    }
    return o;
  };
  return real(JSON.parse(new TextDecoder().decode(b.subarray(8, 8 + len))));
}
