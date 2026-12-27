/**
 * Which playlist the war calls for (pure): `match` in quiet hours, `battle` once a real battle is on.
 * It follows how long the fighting goes on, not how loud a moment is: a skirmish changes nothing, a
 * battle has to die down for minutes before the mood is quiet again. The player's great moments (a
 * general offensive, the capital under attack) count as a battle at once.
 */
export const WAR_MOOD = {
  /** Time constant (s) of the heat towards the intensity heard (0-1): rising and falling. */
  riseS: 40,
  fallS: 90,
  /** Heat at which a battle is on, and at which it is over. */
  on: 0.42,
  off: 0.22,
  /** Heat after a great moment. */
  moment: 0.8,
} as const;

export class WarMood {
  heat = 0;
  battle = false;

  /** Something great happened: the battle music is due now. */
  moment(): void {
    this.heat = Math.max(this.heat, WAR_MOOD.moment);
    this.battle = true;
  }

  /** `intensity` 0-1: the battle heard now. */
  update(dt: number, intensity: number): void {
    this.heat += (intensity - this.heat) * (1 - Math.exp(-dt / (intensity > this.heat ? WAR_MOOD.riseS : WAR_MOOD.fallS)));
    if (this.heat >= WAR_MOOD.on) this.battle = true;
    else if (this.heat <= WAR_MOOD.off) this.battle = false;
  }
}
