/**
 * Option (D) of the hitch work: an AUTO quality step to a shadowless tier keeps every program as it is
 * (the shadow lookups stay compiled in) and suppresses shadows by state only: no shadow pass, and the
 * sun's shadow intensity 0, which three r169 turns into a fully lit lookup (mix( 1.0, shadow, 0 )).
 * Leaving the state (a manual / fixed setting with shadows) restores the saved intensity and asks for a
 * fresh shadow map at once.
 */
export interface ShadowLight {
  shadow: { intensity: number };
}

export interface ShadowMapState {
  autoUpdate: boolean;
  needsUpdate: boolean;
}

export class ShadowSuppress {
  suppressed = false;
  private savedIntensity = 1;

  /** Enter suppression (idempotent). */
  suppress(light: ShadowLight): void {
    if (this.suppressed) return;
    this.savedIntensity = light.shadow.intensity;
    light.shadow.intensity = 0;
    this.suppressed = true;
  }

  /** Leave suppression (idempotent): saved intensity back, shadow map updating again and refreshed now. */
  restore(light: ShadowLight, map: ShadowMapState): void {
    if (!this.suppressed) return;
    light.shadow.intensity = this.savedIntensity;
    map.autoUpdate = true;
    map.needsUpdate = true;
    this.suppressed = false;
  }

  /** Per frame while suppressed: no shadow pass at all. */
  hold(map: ShadowMapState): void {
    if (!this.suppressed) return;
    map.autoUpdate = false;
    map.needsUpdate = false;
  }
}

/**
 * (C) Whether the warm should also draw the shadows-off state: auto quality, a start tier >= 1 with
 * shadows on now, and a lower (higher-numbered) tier without shadows that the governor can step to.
 */
export function shadowsOffWanted(o: { auto: boolean; level: number; shadowsOn: boolean; tierShadowMaps: readonly number[] }): boolean {
  if (!o.auto || o.level === 0 || !o.shadowsOn) return false;
  return o.tierShadowMaps.some((m, l) => l > o.level && m === 0);
}

/** How an AUTO step that turns shadows off is applied: for real once the warm drew that state, else suppressed. */
export function autoShadowsOff(warmed: boolean): 'toggle' | 'suppress' {
  return warmed ? 'toggle' : 'suppress';
}
