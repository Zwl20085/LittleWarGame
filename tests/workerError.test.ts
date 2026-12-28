import { describe, expect, it } from 'vitest';
import { workerError } from '../src/core/workerError';

describe('what a worker error says', () => {
  it('names the script that did not load, and otherwise the message and its place', () => {
    expect(workerError(new Event('error'), 'staff.worker')).toBe('staff.worker: its script could not be loaded');
    const e = Object.assign(new Event('error'), { message: 'x is not defined', filename: 'http://tauri.localhost/assets/staff.worker-1.js', lineno: 7 });
    expect(workerError(e, 'staff.worker')).toBe('staff.worker: x is not defined (staff.worker-1.js:7)');
  });
});
