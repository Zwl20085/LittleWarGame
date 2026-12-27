/**
 * BOLDNESS SCALES WITH SUPERIORITY. One figure, the side's population present against that of the strongest enemy it is at
 * war with (`total`): 0 up to `parity`, 1 from `full`, linear between (2 : 1 is 0.44). Read by whatever holds an assault back. Off: always 0.
 */
export const BOLD = {
  on: true,
  parity: 1.2,
  full: 3,
};
/** Boldness 0..1 for the figure own / enemy. */
export function boldnessOf(total: number): number {
  if (!BOLD.on) return 0;
  return Math.max(0, Math.min(1, (total - BOLD.parity) / (BOLD.full - BOLD.parity)));
}

