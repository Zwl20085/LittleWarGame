import { describe, expect, it } from 'vitest';
import { LEVELS } from '../src/audio/levels';
import { musicDuckGain } from '../src/audio/mixer';
import { migrateMusicVolume, SETTINGS_DEFAULTS } from '../src/ui/settings';

describe('music level', () => {
  it('is well below the 5.1.0 default (slider 0.55, trim 0.9), most of all in a battle', () => {
    const now = SETTINGS_DEFAULTS.volMusic ** 2 * LEVELS.music;
    const db = 20 * Math.log10(now / (0.55 ** 2 * 0.9));
    expect(db).toBeLessThan(-6);
    expect(db).toBeGreaterThan(-9);
    expect(db + 20 * Math.log10(musicDuckGain(1))).toBeLessThan(-14);
  });

  it('settings saved with the untouched old default move to the new one, a chosen volume stays', () => {
    expect(migrateMusicVolume(0.55)).toBe(SETTINGS_DEFAULTS.volMusic);
    expect(migrateMusicVolume(0.4)).toBe(SETTINGS_DEFAULTS.volMusic);
    expect(migrateMusicVolume(0.35)).toBe(0.35);
    expect(migrateMusicVolume(0.8)).toBe(0.8);
    expect(migrateMusicVolume(0)).toBe(0);
    expect(migrateMusicVolume(undefined)).toBe(SETTINGS_DEFAULTS.volMusic);
  });
});
