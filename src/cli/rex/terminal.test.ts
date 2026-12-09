import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { InputEvent } from './input-parser.js';
import {
  ENTER_SEQUENCE,
  LEAVE_SEQUENCE,
  PROGRAM_STATUS_CLEAR,
  PROGRAM_STATUS_REPORT,
  Terminal,
  installExitHandlers,
  probeGraphics,
  probeMode,
  type InputSubscribe,
} from './terminal.js';

describe('sequences', () => {
  it('enters the alternate screen with every mode the viewer needs', () => {
    for (const mode of ['1049h', '25l', '1003h', '1006h', '1016h', '2004h', '1004h', '2048h']) {
      expect(ENTER_SEQUENCE).toContain(`\x1b[?${mode}`);
    }
    expect(ENTER_SEQUENCE).toContain('\x1b[>1u');
    expect(ENTER_SEQUENCE.startsWith('\x1b[?1049h')).toBe(true);
  });

  it('leaves every mode, pops the keyboard flags and deletes images before the main screen', () => {
    for (const mode of ['1003l', '1006l', '1016l', '2004l', '1004l', '2048l', '25h', '1049l']) {
      expect(LEAVE_SEQUENCE).toContain(`\x1b[?${mode}`);
    }
    expect(LEAVE_SEQUENCE).toContain('\x1b[<u');
    expect(LEAVE_SEQUENCE.indexOf('\x1b_Ga=d,d=A,q=2\x1b\\')).toBeLessThan(
      LEAVE_SEQUENCE.indexOf('\x1b[?1049l'),
    );
    expect(LEAVE_SEQUENCE.endsWith('\x1b[?1049l')).toBe(true);
  });

  it('reports app=difit to Rex only between entering and leaving', () => {
    expect(PROGRAM_STATUS_REPORT).toBe('\x1b]7501;state=idle:app=difit\x1b\\');
    expect(PROGRAM_STATUS_CLEAR).toBe('\x1b]7501;state=clear\x1b\\');
    expect(ENTER_SEQUENCE).toContain(PROGRAM_STATUS_REPORT);
    expect(LEAVE_SEQUENCE).toContain(PROGRAM_STATUS_CLEAR);
    expect(LEAVE_SEQUENCE).not.toContain('app=difit');
  });
});

describe('Terminal', () => {
  let dir: string;
  let fd: number;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'difit-rex-terminal-'));
    file = join(dir, 'out');
    fd = openSync(file, 'w');
  });

  afterEach(() => {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  });

  function streams() {
    const stdin = { setRawMode: vi.fn(), resume: vi.fn(), pause: vi.fn() };
    const stdout = { fd };
    return {
      stdin,
      terminal: new Terminal({
        stdin: stdin as unknown as NodeJS.ReadStream,
        stdout: stdout as unknown as NodeJS.WriteStream & { fd: number },
      }),
    };
  }

  it('restores once, however often it is called', () => {
    const { stdin, terminal } = streams();
    terminal.enter();
    terminal.restore();
    terminal.restore();
    expect(readFileSync(file, 'utf8')).toBe(ENTER_SEQUENCE + LEAVE_SEQUENCE);
    expect(stdin.setRawMode.mock.calls).toEqual([[true], [false]]);
    expect(stdin.pause).toHaveBeenCalledTimes(1);
  });

  it('only leaves raw mode when the screen was never entered', () => {
    const { stdin, terminal } = streams();
    terminal.setRaw();
    terminal.restore();
    expect(readFileSync(file, 'utf8')).toBe('');
    expect(stdin.setRawMode.mock.calls).toEqual([[true], [false]]);
  });
});

describe('installExitHandlers', () => {
  it('restores before handing SIGHUP on, and removes its handlers', () => {
    const before = process.listenerCount('SIGHUP');
    const calls: string[] = [];
    const remove = installExitHandlers(
      () => calls.push('restore'),
      (reason) => calls.push(reason),
    );
    expect(process.listenerCount('SIGHUP')).toBe(before + 1);
    process.emit('SIGHUP', 'SIGHUP');
    expect(calls).toEqual(['restore', 'SIGHUP']);
    remove();
    expect(process.listenerCount('SIGHUP')).toBe(before);
    expect(process.listenerCount('uncaughtException')).toBeGreaterThanOrEqual(0);
  });

  it('leaves SIGINT and SIGTERM to the exit handler without restoring first', () => {
    const calls: string[] = [];
    const remove = installExitHandlers(
      () => calls.push('restore'),
      (reason) => calls.push(reason),
    );
    process.emit('SIGTERM', 'SIGTERM');
    process.emit('SIGINT', 'SIGINT');
    remove();
    expect(calls).toEqual(['SIGTERM', 'SIGINT']);
  });
});

/** A fake terminal: `answer` maps a query to the events the terminal replies with. */
function fakeTerminal(answer: (query: string) => InputEvent[]) {
  const listeners = new Set<(event: InputEvent) => void>();
  const subscribe: InputSubscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const write = (query: string): void => {
    queueMicrotask(() => {
      for (const event of answer(query)) for (const listener of [...listeners]) listener(event);
    });
  };
  return { subscribe, write, listeners };
}

describe('probes', () => {
  it('reports graphics support when the terminal answers OK', async () => {
    const fake = fakeTerminal(() => [
      { type: 'graphics', id: 31, message: 'OK' },
      { type: 'device-attributes' },
    ]);
    await expect(probeGraphics(fake.write, fake.subscribe)).resolves.toBe(true);
    expect(fake.listeners.size).toBe(0);
  });

  it('reports no support as soon as DA1 arrives first', async () => {
    const fake = fakeTerminal(() => [{ type: 'device-attributes' }]);
    const started = Date.now();
    await expect(probeGraphics(fake.write, fake.subscribe, 5000)).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('reports no support when the terminal answers with an error', async () => {
    const fake = fakeTerminal(() => [{ type: 'graphics', id: 31, message: 'EINVAL:bad' }]);
    await expect(probeGraphics(fake.write, fake.subscribe)).resolves.toBe(false);
  });

  it('gives up after the timeout when nothing answers', async () => {
    const fake = fakeTerminal(() => []);
    await expect(probeGraphics(fake.write, fake.subscribe, 20)).resolves.toBe(false);
  });

  it('reads DECRQM answers for one mode', async () => {
    const fake = fakeTerminal((query) =>
      query.includes('1016')
        ? [
            { type: 'mode-report', mode: 2004, value: 1 },
            { type: 'mode-report', mode: 1016, value: 2 },
          ]
        : [{ type: 'mode-report', mode: 2048, value: 0 }, { type: 'device-attributes' }],
    );
    await expect(probeMode(fake.write, fake.subscribe, 1016)).resolves.toBe(true);
    await expect(probeMode(fake.write, fake.subscribe, 2048)).resolves.toBe(false);
  });
});
