/** Command line of the lab tools: `--name value` options (known names only), the rest are free words. */
export interface Args { readonly words: readonly string[]; readonly opts: ReadonlyMap<string, readonly string[]> }

export function parseArgs(argv: readonly string[], valued: readonly string[], flags: readonly string[] = []): Args {
  const words: string[] = [];
  const opts = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { words.push(a); continue; }
    const name = a.slice(2);
    if (flags.includes(name)) { opts.set(name, ['1']); continue; }
    if (!valued.includes(name)) throw new Error(`unknown option --${name} (known: ${[...valued, ...flags].map((x) => `--${x}`).join(' ')})`);
    const v = argv[++i];
    if (v === undefined) throw new Error(`--${name} needs a value`);
    opts.set(name, [...(opts.get(name) ?? []), v]);
  }
  return { words, opts };
}

export function countOpt(a: Args, name: string, def: number): number {
  const v = a.opts.get(name)?.at(-1);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} needs a whole number above 0, not "${v}"`);
  return n;
}
