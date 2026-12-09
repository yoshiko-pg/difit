import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ConsoleCapture } from './console-capture.js';

describe('ConsoleCapture', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('takes over console methods until stopped', () => {
    const original = console.log;
    const capture = new ConsoleCapture(undefined);
    capture.start();
    expect(console.log).not.toBe(original);
    console.log('server says %s', 'hi');
    console.error(new Error('boom').message);
    capture.stop();
    expect(console.log).toBe(original);
    expect(capture.recent()).toEqual(['log: server says hi', 'error: boom']);
  });

  it('keeps only the latest lines', () => {
    const capture = new ConsoleCapture(undefined, 3);
    capture.start();
    try {
      console.log('1\n2');
      console.warn('3');
      console.info('4');
    } finally {
      capture.stop();
    }
    expect(capture.recent()).toEqual(['log: 2', 'warn: 3', 'info: 4']);
  });

  it('appends captured and own lines to the log file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'difit-rex-capture-'));
    dirs.push(dir);
    const file = join(dir, 'log');
    const capture = new ConsoleCapture(file);
    capture.start();
    try {
      console.log('from the server');
      capture.note('frame 1');
    } finally {
      capture.stop();
    }
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/Z log: from the server$/);
    expect(lines[1]).toMatch(/Z rex: frame 1$/);
  });
});
