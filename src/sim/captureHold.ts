import { CAPTURE_STAND } from './rearTable';
import type { Objective } from './types';
import { dist, type V2 } from './vec';

/** 5.2 a squad sent to take a place fights inside its capture circle: positions, houses and dispersal stay in it; only survival takes it out. */
export interface Circle { readonly pos: V2; readonly r: number }

/** Is p inside (no circle: anywhere)? */
export const inCircle = (c: Circle | null, p: V2): boolean => c === null || dist(c.pos, p) <= c.r;

/** Radius of the circle in which a standing squad surely counts for the capture (m). */
export const captureRoom = (o: Pick<Objective, 'radius'>): number => Math.max(CAPTURE_STAND.minRadiusM, o.radius - CAPTURE_STAND.insetM);
