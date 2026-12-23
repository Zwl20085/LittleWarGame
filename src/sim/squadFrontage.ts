import { FRONTAGE } from './sectorTable';
import type { Unit } from './types';
import type { V2 } from './vec';

/**
 * 6.0 a squad's defended frontage (owner: "one unit, more men, a wider front"). A rifle squad that holds a sector post
 * is DEPLOYED: its men stand in FRONTAGE.teams fire teams spread over `Unit.frontageM` across its facing, instead
 * of in one knot. The unit stays one unit (one order, one HP pool, one morale); what the sim does with the spread:
 *
 *  - a burst hits the teams that are in it: blast and its suppression fall on the squad by the mean over its teams
 *    (damage.resolveBlast), so a shell on one end of a deployed squad does a third of the harm of one on a knot;
 *  - the sector arithmetic counts the frontage (sectorTable: sector length and cover radius derive from it);
 *  - each team digs its own short bay (sectors.digIn);
 *  - the renderer draws the men at the team places (snapshot field `frontage`; units/squadView.ts).
 *
 * Not modelled per team (said in docs/V6_DESIGN.md): rifle fire still leaves from and is aimed at the squad's middle,
 * and morale is the squad's.
 */

/** Sideways offsets (m, along the line) of the fire teams of a squad deployed over `frontageM`. */
export function teamOffsets(frontageM: number, out: number[] = []): number[] {
  out.length = 0;
  const n = FRONTAGE.teams;
  for (let k = 0; k < n; k++) out.push(((k + 0.5) / n - 0.5) * frontageM);
  return out;
}

const OFF: number[] = [];

/** Where the fire teams of `u` stand: its own place when it is not deployed. */
export function teamPoints(u: Unit, out: V2[] = []): V2[] {
  out.length = 0;
  if (!u.frontageM || u.frontDir === undefined) {
    out.push(u.pos);
    return out;
  }
  const tx = -Math.sin(u.frontDir);
  const tz = Math.cos(u.frontDir);
  for (const o of teamOffsets(u.frontageM, OFF)) out.push({ x: u.pos.x + tx * o, z: u.pos.z + tz * o });
  return out;
}

export const deployed = (u: Unit): boolean => !!u.frontageM;

/** Stand a squad down (it moves off, leaves its sector, breaks). */
export function undeploy(u: Unit): void {
  if (u.frontageM !== undefined) { u.frontageM = undefined; u.frontDir = undefined; }
}
