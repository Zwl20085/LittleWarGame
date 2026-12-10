import * as THREE from 'three';

/** Late-afternoon light: warm low sun, cool sky fill, warm earth bounce (VISUAL_UX §2.2). */
export const LIGHT = {
  sunColor: '#ffe0b5',
  sunIntensity: 2.35,
  skyColor: '#e2e4e0',
  groundColor: '#6b5a40',
  hemiIntensity: 1.0,
  /** Toward the sun: west-north-west, ~42° above the horizon (cartographic top-left light). */
  sunDir: new THREE.Vector3(-300, 335, -190).normalize(),
  /**
   * Shadowless fill from the default camera side (south-south-east, low): the key light sits
   * behind the camera, so without it every wall, hull side and uniform the player looks at is
   * in core shadow and model detail reads as a dark silhouette (2.1 visual pass).
   */
  fillColor: '#dfe6ee',
  fillIntensity: 0.55,
  fillDir: new THREE.Vector3(140, 160, 420).normalize(),
} as const;

const HAZE_COLOR = new THREE.Color('#d3c9b4');

/**
 * Dim war-room backdrop around the table: a warm vignette rather than a flat colour, so the
 * diorama reads as an object lit on a desk. 3.0: repaintable — the time-of-day drift tints it
 * and washes the hour's sky over its top (timeOfDay.paintBackdrop).
 */
export function backdropTexture(): { canvas: HTMLCanvasElement; texture: THREE.CanvasTexture } {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { canvas, texture };
}

/**
 * Subtle aerial perspective at overview zoom: linear fog along the view depth so the far side of
 * the table softens a little. Fades out completely by normal command zoom.
 */
/**
 * Fog range with no effect anywhere in the scene (fog factor 0 for every depth below `near`): used
 * where 4.x set `scene.fog = null`. Keeping the Fog object attached keeps three's `fog` program define
 * constant, so zooming across the threshold no longer relinks every lit material (~30 programs).
 */
export const HAZE_OFF = { near: 1e7, far: 2e7 } as const;
/** Haze strength below which the range is HAZE_OFF, and the strength over which `near` fades in. */
const HAZE_MIN = 0.01;
const HAZE_FADE = 0.1;

/**
 * Fog near / far for a zoom. Full haze matches 4.x; between HAZE_MIN and HAZE_FADE the near edge
 * slides out to the far edge (continuous, no pop), and at or below HAZE_MIN it is HAZE_OFF.
 */
export function hazeRange(ppm: number, camDist: number, span: number): { near: number; far: number } {
  const t = Math.max(0, Math.min(1, (1.3 - ppm) / 0.9));
  if (t <= HAZE_MIN) return { ...HAZE_OFF };
  const near = camDist - span * 0.5;
  const far = camDist + span * (3.4 + 18 * (1 - t));
  const u = Math.max(1e-3, Math.min(1, (t - HAZE_MIN) / (HAZE_FADE - HAZE_MIN)));
  return { near: far - (far - near) * u, far };
}

export class Haze {
  private readonly fog = new THREE.Fog(HAZE_COLOR, HAZE_OFF.near, HAZE_OFF.far);

  constructor(private readonly scene: THREE.Scene, private readonly span: number, private readonly camDist: number) {}

  /** Haze tint follows the hour (3.0 time-of-day drift). */
  setColor(c: THREE.Color): void {
    this.fog.color.copy(c);
  }

  /**
   * `ppm` = screen pixels per metre; `camDist` = camera-to-target distance (fog runs along the
   * view depth, so the band is placed around the target's depth: fixed for the orthographic
   * camera, zoom-dependent for the perspective one).
   */
  update(ppm: number, camDist = this.camDist): void {
    const r = hazeRange(ppm, camDist, this.span);
    this.scene.fog = this.fog;
    this.fog.near = r.near;
    this.fog.far = r.far;
  }
}
