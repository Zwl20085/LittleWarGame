import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { BaseSequencer, type WorkspaceSpec } from 'vitest/node';

/** The long test files: name -> seconds alone on one core, with the maps already generated (tests/mapCache). */
export const slowFiles = JSON.parse(readFileSync(new URL('./slowFiles.json', import.meta.url), 'utf8')) as Record<string, number>;

/**
 * The long files begin first, or the last of them runs alone at the end. (vitest means to order files by the time they took last,
 * but 2.1 never reads its own record back: ResultsCache.readFromCache wants a minor version of 30 or more.)
 */
export class LongestFirst extends BaseSequencer {
  override async sort(files: WorkspaceSpec[]): Promise<WorkspaceSpec[]> {
    const seconds = (f: WorkspaceSpec): number => slowFiles[basename(f.moduleId)] ?? 0;
    return (await super.sort(files)).sort((a, b) => seconds(b) - seconds(a));
  }
}
