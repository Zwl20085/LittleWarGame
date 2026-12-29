import type { SalvoArm } from '../indirectTable';
import type { Faction } from '../types';
import type { World } from '../world';
import { RAID } from './raidInput';
import { raidersOf } from './raiders';
import { ARM_KINDS, ARMS, salvosOf } from './salvoPlan';

/** The kinds of group whose number the commander sets and the player may set instead (`Faction.groupsSaid`; command setGroupCount). */
export type CountedGroup = 'raid' | SalvoArm;
export const COUNTED: readonly CountedGroup[] = ['raid', ...ARM_KINDS];

/** At most so many when the player says how many. */
export const mostOf = (kind: CountedGroup): number => (kind === 'raid' ? RAID.groupsMax : ARMS[kind].playerMost);
/** How many there are. */
export const countOf = (world: World, f: Faction, kind: CountedGroup): number => (kind === 'raid' ? raidersOf(world, f.id).length : salvosOf(world, f.id, kind).length);
