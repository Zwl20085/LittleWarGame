/** 3.0 rules.json `infiltration` block (V30_SPEC §11, WP-E): zone of control and rear reports. */
export interface InfiltrationRules {
  /** Master switch (the lab A/B flag `INFILTRATION_AB.on` also has to be on). */
  readonly enabled: boolean;
  /** Zone of control: an enemy within zoc_m of a front's line unit moves at zoc_speed_mul for zoc_hold_s and is revealed / engaged. */
  readonly zoc_m: number;
  readonly zoc_speed_mul: number;
  readonly zoc_hold_s: number;
  /** Crossing the segment between two own line units closer than contact_gap_m is a line crossing (contact). */
  readonly contact_gap_m: number;
  /** Rear reports: a known enemy report_depth_m inside the line, away from its own line units (report_isolated_m). */
  readonly report_depth_m: number;
  readonly report_isolated_m: number;
  readonly report_min_value: number;
  readonly report_cluster_m: number;
  readonly report_match_m: number;
  readonly report_forget_s: number;
}

/** Validate the block (loader.ts): fail fast with a clear message. */
export function validateInfiltrationRules(r: InfiltrationRules | undefined): void {
  if (!r) throw new Error('rules.json: infiltration block is required');
  const pos = ['zoc_m', 'zoc_hold_s', 'contact_gap_m',
    'report_cluster_m', 'report_match_m', 'report_forget_s'] as const;
  for (const k of pos) if (!(r[k] > 0)) throw new Error(`rules.json: infiltration.${k} must be > 0`);
  if (!(r.zoc_speed_mul > 0 && r.zoc_speed_mul <= 1)) throw new Error('rules.json: infiltration.zoc_speed_mul must be in (0, 1]');
}
