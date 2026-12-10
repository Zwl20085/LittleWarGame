import { describe, expect, it } from 'vitest';
import { MARK_NAMES, markEnd, marks, MARKS_ON, markStart, resetMarks } from '../src/render/units/syncMarks';

describe('units.sync sub-marks (stage 12)', () => {
  it('are off without ?perf: no timing, nothing accumulated', () => {
    expect(MARKS_ON).toBe(false);
    const t = markStart();
    expect(t).toBe(0);
    expect(markEnd('interp', t)).toBe(0);
    expect(marks.ms.interp).toBe(0);
    resetMarks();
    expect(MARK_NAMES.every((n) => marks.ms[n] === 0)).toBe(true);
  });
});
