/** Reading scenario JSON: every wrong or unknown field is an error that names its place. */
export type Obj = Record<string, unknown>;

export function obj(v: unknown, at: string): Obj {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${at}: expected an object`);
  return v as Obj;
}

export function known(o: Obj, keys: ReadonlySet<string>, at: string): void {
  for (const k of Object.keys(o)) if (!keys.has(k)) throw new Error(`${at}: unknown key "${k}" (known: ${[...keys].join(', ')})`);
}

export function numberOf(o: Obj, key: string, def: number, lo: number, hi: number, at: string): number {
  const v = o[key] ?? def;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`${at}.${key}: expected a number from ${lo} to ${hi}`);
  return v;
}

export function choice<T extends string>(o: Obj, key: string, def: T, allowed: readonly T[], at: string): T {
  const v = o[key] ?? def;
  if (!allowed.includes(v as T)) throw new Error(`${at}.${key}: "${String(v)}" is not one of ${allowed.join(', ')}`);
  return v as T;
}
