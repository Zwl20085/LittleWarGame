import { applyOverrides, parseOverride, type DataText } from '../overrides';

/**
 * `--set` / `--ab`: change numbers for one run without editing a file.
 *
 *   HALT_FIRE_AB=off            a switch (every yes/no field of it); `=on` puts its shipped values back
 *   REACH_SLOTS_AB.goal=off     one field of a switch
 *   FIRE_HALT.fireS=6           a field of any exported UPPER_CASE table of src/sim or src/data (dots go deeper)
 *   FIRE_HALT.fireS*=1.5        also += ; numbers only
 *   unit.infantry.cost_p=90     units.csv;  weapon.rifle.damage*=1.2  weapons.csv;  anything else: rules.json
 *
 * Several in one string: separated by `;`. An unknown name is an error.
 */
export type Tables = Readonly<Record<string, Record<string, unknown>>>;
interface TableTweak { readonly raw: string; readonly table: string; readonly path: readonly string[]; readonly op: string; readonly value: unknown }
export interface Tweaks { readonly tables: readonly TableTweak[]; readonly data: readonly string[] }

const TWEAK_RE = /^([A-Z][A-Z0-9_]*)((?:\.[\w]+)*)\s*(\*=|\+=|=)\s*(.+)$/;

function valueOf(text: string): unknown {
  if (text === 'on') return true;
  if (text === 'off') return false;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const splitTweaks = (specs: readonly string[]): string[] => specs.flatMap((s) => s.split(';')).map((s) => s.trim()).filter(Boolean);

export function parseTweaks(specs: readonly string[], tables: Tables): Tweaks {
  const out: { tables: TableTweak[]; data: string[] } = { tables: [], data: [] };
  for (const raw of splitTweaks(specs)) {
    const m = TWEAK_RE.exec(raw);
    if (!m) {
      parseOverride(raw); // throws on a malformed one
      out.data.push(raw);
      continue;
    }
    if (!(m[1] in tables)) throw new Error(`--set "${raw}": no exported table ${m[1]} in src/sim or src/data`);
    const t: TableTweak = { raw, table: m[1], path: m[2].split('.').filter(Boolean), op: m[3], value: valueOf(m[4].trim()) };
    checkTweak(t, tables[t.table]);
    out.tables.push(t);
  }
  return out;
}

function holder(t: TableTweak, table: Record<string, unknown>): Record<string, unknown> {
  let node = table;
  for (const k of t.path.slice(0, -1)) {
    const next = node[k];
    if (next === null || typeof next !== 'object') throw new Error(`--set "${t.raw}": ${t.table} has no "${k}"`);
    node = next as Record<string, unknown>;
  }
  return node;
}

function checkTweak(t: TableTweak, table: Record<string, unknown>): void {
  if (t.path.length === 0) {
    if (typeof t.value !== 'boolean' || t.op !== '=') throw new Error(`--set "${t.raw}": a whole switch takes =on or =off; name a field for anything else`);
    if (!Object.values(table).some((v) => typeof v === 'boolean')) throw new Error(`--set "${t.raw}": ${t.table} is a table, not a switch (name a field: ${Object.keys(table).slice(0, 8).join(', ')} ...)`);
    return;
  }
  const last = t.path[t.path.length - 1];
  const node = holder(t, table);
  if (!(last in node)) throw new Error(`--set "${t.raw}": no field "${t.path.join('.')}" in ${t.table} (has ${Object.keys(node).slice(0, 12).join(', ')})`);
  if (typeof node[last] !== typeof t.value) throw new Error(`--set "${t.raw}": ${t.table}.${t.path.join('.')} is a ${typeof node[last]}`);
  if (t.op !== '=' && typeof t.value !== 'number') throw new Error(`--set "${t.raw}": ${t.op} needs a number`);
}

/** Write the table tweaks into the live module tables; returns the call that puts every old value back. */
export function applyTables(tweaks: Tweaks, tables: Tables): () => void {
  const undo: (() => void)[] = [];
  const write = (node: Record<string, unknown>, key: string, v: unknown): void => {
    const old = node[key];
    undo.push(() => { node[key] = old; });
    node[key] = v;
  };
  for (const t of tweaks.tables) {
    const table = tables[t.table];
    if (t.path.length === 0) {
      // `on` = the shipped values: nothing to write (a switch may ship with a field off on purpose).
      if (t.value === false) for (const [k, v] of Object.entries(table)) if (typeof v === 'boolean') write(table, k, false);
      continue;
    }
    const node = holder(t, table);
    const key = t.path[t.path.length - 1];
    const old = node[key] as number;
    write(node, key, t.op === '*=' ? old * (t.value as number) : t.op === '+=' ? old + (t.value as number) : t.value);
  }
  return () => { for (const u of undo.reverse()) u(); };
}

export const tweakData = (text: DataText, tweaks: Tweaks): DataText => applyOverrides(text, tweaks.data.map(parseOverride));
