/**
 * The telegrams of one moment as a pack of cards: every line is dealt once before any comes again. What has been dealt is
 * kept over the matches (the caller stores `used`), so the next war begins with the lines not read yet.
 */
export class Decks {
  /** Lines dealt since the last shuffle, by moment: their indices. */
  readonly used: Record<string, number[]>;

  constructor(private readonly texts: Readonly<Record<string, readonly string[]>>, private readonly random: () => number, used: Record<string, number[]> = {}) {
    this.used = used;
  }

  /** The share of a pack that has not been dealt since its last shuffle. */
  unread(key: string): number {
    const n = this.texts[key]?.length ?? 0;
    return n === 0 ? 0 : Math.max(0, 1 - (this.used[key]?.length ?? 0) / n);
  }

  /** The next line of `key` whose slots `slots` can all fill, filled; null: there is none. */
  deal(key: string, slots: Readonly<Record<string, string | number | undefined>>): string | null {
    const lines = this.texts[key] ?? [];
    const fits = lines.map((_, i) => i).filter((i) => slotsOf(lines[i]).every((s) => slots[s] !== undefined));
    if (fits.length === 0) return null;
    const used = this.used[key] ?? [];
    let left = fits.filter((i) => !used.includes(i));
    if (left.length === 0) {
      // (read through: shuffled anew, but not beginning with the line that came last)
      const last = used[used.length - 1];
      this.used[key] = used.filter((i) => !fits.includes(i));
      left = fits.length > 1 ? fits.filter((i) => i !== last) : fits;
    }
    const i = left[Math.min(left.length - 1, Math.floor(this.random() * left.length))];
    (this.used[key] ??= []).push(i);
    return bare(lines[i]).replace(/\{(\w)\}/g, (_, s: string) => String(slots[s]));
  }
}

/** `F:` before a line: only men on foot may send it (T a tank, G a gun crew, S a ship, L anybody on land; B, R: the aircraft is an attacker, a recon aircraft). */
const TAG = /^([FTGSLBR]):/;
export const bare = (line: string): string => line.replace(TAG, '');
/** What a line needs: its slots, and the arm it is kept for. */
export const slotsOf = (line: string): string[] => [...(TAG.exec(line)?.slice(1) ?? []), ...[...line.matchAll(/\{(\w)\}/g)].map((m) => m[1])];

/** A block of text, one telegram a line. */
export const linesOf = (blocks: Readonly<Record<string, string>>): Record<string, string[]> =>
  Object.fromEntries(Object.entries(blocks).map(([k, v]) => [k, v.trim().split('\n')]));
