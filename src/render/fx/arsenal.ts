import type { TrailLook } from './ribbons';
import type { BlastId } from './recipes/blast';
import type { MuzzleId } from './recipes/guns';

/**
 * The effects of every weapon, one row each: its muzzle, its way through the air and its burst. A row only picks looks of the
 * templates (recipes/guns.ts, recipes/blast.ts, the trails below) and says how large they are. To give a weapon effects, add a
 * row under its id in weapons.csv (tests/fxArsenal.test.ts asks for one); for a look that no other weapon has, add a row of
 * numbers to the template it belongs to.
 */
export interface ArmLook {
  readonly muzzle?: { readonly look: MuzzleId; /** Elevation of the barrel (rad), 0.02 if none. */ readonly up?: number; readonly scale?: number };
  readonly flight?: FlightLook;
  readonly burst?: {
    readonly look: BlastId;
    /** 1 = a field-gun shell (a blast radius of 20 m). */
    readonly scale: number;
    /** It goes off up there, not on the ground under it. */
    readonly aloft?: boolean;
    /** Into water (default: `splash` at the same scale). */
    readonly water?: BlastId;
    /** So many smaller bursts all over its circle, which go off with it. */
    readonly around?: number;
    /** Chance that the ground goes on burning, and that the crater smoulders (default: by scale). */
    readonly burns?: number;
    readonly smoulders?: number;
  };
}

export interface FlightLook {
  /** Head: width (m) and length (s of its way); `fire`: a burning motor (else the glow of a shell, or of hot shot). */
  readonly head: { readonly width: number; readonly stretch: number; readonly fire?: boolean; readonly shot?: boolean };
  readonly trail: TrailLook;
  /** A motor: it burns so long (s), then only `after` is left. */
  readonly burnS?: number;
  readonly after?: { readonly width: number; readonly stretch: number; readonly trail: TrailLook };
}

const smoke = (width: number, grow: number, life: number, alpha: number, spacing: number, more: Partial<TrailLook> = {}): TrailLook => ({ width, grow, life, alpha, spacing, maxGap: 0.05, rise: 0.25, wind: 0.6, ...more });
/** (a battery of rockets has up to 108 in the air at once: long segments) */
export const TRAILS = {
  mortar: smoke(0.5, 1.1, 2.2, 0.18, 5),
  shell: smoke(0.7, 1.4, 3, 0.2, 7),
  big: smoke(1.1, 1.8, 4, 0.24, 11),
  shot: smoke(0.25, 0.9, 0.9, 0.22, 8, { maxGap: 0.04, rise: 0.1, wind: 0.4 }),
  /** An infantry rocket: a short, thick white trail that hangs over the ground it crossed. */
  bazooka: smoke(1.7, 2, 3.2, 0.9, 3.5, { rise: 0.3 }),
  rocket: smoke(1.4, 2.4, 5.5, 0.75, 8, { maxGap: 0.08, rise: 0.3, glow: 0.12 }),
  coast: smoke(0.6, 1.2, 2.4, 0.28, 17, { maxGap: 0.15 }),
  missile: smoke(4.2, 3.2, 16, 0.95, 9, { maxGap: 0.08, rise: 0.2, wind: 0.5, glow: 0.3 }),
  tactical: smoke(2.4, 2.4, 9, 0.95, 12, { maxGap: 0.08, rise: 0.2, wind: 0.5, glow: 0.22 }),
  /** Behind an aircraft that is hit, and one that comes down burning. */
  hurt: smoke(1.4, 1.8, 3.4, 0.55, 9, { maxGap: 0.15, wind: 0.5, dark: 0.6 }),
  burning: smoke(4, 4, 8, 0.98, 8, { maxGap: 0.1, rise: 0.8, wind: 0.5, glow: 0.4, dark: 1 }),
  /** Bubbles just under the water. */
  torpedo: smoke(1.1, 0.5, 7, 0.85, 5, { maxGap: 0.3, rise: 0, wind: 0 }),
} as const satisfies Record<string, TrailLook>;

const SHELL: FlightLook = { head: { width: 0.45, stretch: 0.016 }, trail: TRAILS.shell };
const BIG: FlightLook = { head: { width: 1, stretch: 0.02 }, trail: TRAILS.big };
const SHOT: FlightLook = { head: { width: 0.2, stretch: 0.03, shot: true }, trail: TRAILS.shot };
/** Small arms draw their own lines (tracerLook). */
const RIFLE: ArmLook = { muzzle: { look: 'rifle' } };
const MG: ArmLook = { muzzle: { look: 'mg' } };

/** It went off high up: nothing on the ground takes it. */
export const burstsAloft = (weapon: string | undefined): boolean => ARSENAL[weapon ?? '']?.burst?.aloft === true;

export const ARSENAL: Readonly<Record<string, ArmLook>> = {
  rifle: RIFLE, recon_rifle: RIFLE, engineer_rifle: RIFLE, commander_pistols: RIFLE, mg: MG, pillbox_mg: MG, coax_mg: MG, aa_cannon: MG,
  at_cannon: { muzzle: { look: 'gun' }, flight: SHOT, burst: { look: 'shot', scale: 0.36 } },
  light_cannon: { muzzle: { look: 'tank', scale: 0.8 }, flight: SHOT, burst: { look: 'shot', scale: 0.38 } },
  medium_cannon: { muzzle: { look: 'tank' }, flight: SHOT, burst: { look: 'shot', scale: 0.48 } },
  heavy_cannon: { muzzle: { look: 'tank', scale: 1.15 }, flight: SHOT, burst: { look: 'shot', scale: 0.56 } },
  rocket_launcher: { muzzle: { look: 'gun' }, flight: { head: SHOT.head, trail: TRAILS.bazooka }, burst: { look: 'charge', scale: 0.36 } },
  mortar_shell: { muzzle: { look: 'mortar', up: 1.1 }, flight: { head: { width: 0.3, stretch: 0.012 }, trail: TRAILS.mortar }, burst: { look: 'mortar', scale: 0.7 } },
  howitzer_shell: { muzzle: { look: 'howitzer', up: 0.45 }, flight: SHELL, burst: { look: 'shell', scale: 1 } },
  salvo_rocket: {
    muzzle: { look: 'rocket', up: 0.5 }, burst: { look: 'rocket', scale: 0.8, burns: 0.12 },
    flight: { head: { width: 0.7, stretch: 0.03, fire: true }, trail: TRAILS.rocket, burnS: 2.2, after: { width: 0.3, stretch: 0.012, trail: TRAILS.coast } },
  },
  air_bomb: { burst: { look: 'bomb', scale: 1, burns: 0.08 } },
  destroyer_gun: { muzzle: { look: 'howitzer', up: 0.3 }, flight: SHELL, burst: { look: 'shell', scale: 0.9 } },
  coastal_gun: { muzzle: { look: 'howitzer', up: 0.3, scale: 1.2 }, flight: SHELL, burst: { look: 'shell', scale: 1.05 } },
  home_gun: { muzzle: { look: 'howitzer', up: 0.35, scale: 1.4 }, flight: BIG, burst: { look: 'heavy', scale: 1 } },
  battleship_gun: { muzzle: { look: 'howitzer', up: 0.35, scale: 2 }, flight: BIG, burst: { look: 'heavy', scale: 1.5 } },
  rail_light: { muzzle: { look: 'howitzer', up: 0.7, scale: 1.7 }, flight: BIG, burst: { look: 'heavy', scale: 1.2 } },
  rail_heavy: { muzzle: { look: 'howitzer', up: 0.7, scale: 2.4 }, flight: BIG, burst: { look: 'heavy', scale: 2, burns: 0.5, around: 4 } },
  rail_super: { muzzle: { look: 'howitzer', up: 0.7, scale: 4 }, flight: { head: { width: 1.8, stretch: 0.026 }, trail: TRAILS.missile }, burst: { look: 'missile', scale: 3.6, burns: 1, around: 9 } },
  tactical_missile: { muzzle: { look: 'missile', up: Math.PI / 2, scale: 0.65 }, flight: { head: { width: 1.6, stretch: 0.05, fire: true }, trail: TRAILS.tactical, burnS: 8 }, burst: { look: 'missile', scale: 1.45, burns: 1, around: 5 } },
  missile: { muzzle: { look: 'missile', up: Math.PI / 2 }, flight: { head: { width: 2.6, stretch: 0.05, fire: true }, trail: TRAILS.missile, burnS: 13 }, burst: { look: 'missile', scale: 2.4, burns: 1, around: 7 } },
  torpedo: { flight: { head: { width: 0, stretch: 0 }, trail: TRAILS.torpedo }, burst: { look: 'charge', scale: 1.2, water: 'torpedo' } },
  // Not weapons of a unit: what else goes off.
  depth_charge: { burst: { look: 'charge', scale: 0.9, water: 'depth' } },
  plane_hit: { burst: { look: 'aircraft', scale: 0.8, aloft: true } },
  plane_crash: { burst: { look: 'vehicle', scale: 1.15, burns: 1, smoulders: 1 } },
  supply_dump: { burst: { look: 'ammo', scale: 1.1, burns: 1, smoulders: 1 } },
};
