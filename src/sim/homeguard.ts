/** What the force plan says of the threat to the capital (groups/forcePlanInput.ts writes it; works, research and the economy read it). */
export interface HomeThreat {
  /** Bearing from the capital toward the threat (rad); of use while `active`. */
  bearing: number;
  active: boolean;
  /** The known enemy value on it. */
  enemy: number;
  /** An attack is coming: no research, no new buildings, no raids. */
  alert: boolean;
}

export const createHomeThreat = (): HomeThreat => ({ bearing: 0, active: false, enemy: 0, alert: false });
