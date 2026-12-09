// Terminal setup for the pane: raw mode, the modes the viewer needs, capability probes, and a
// restore that runs on every way out.
import { writeSync } from 'node:fs';

import type { InputEvent } from './input-parser.js';
import { graphicsQuery } from './kitty.js';

/**
 * Rex's program status report (OSC 7501). The Rex plugin passes Cmd shortcuts to a pane only
 * while it shows this record, so it is sent with the viewer's modes and cleared with them: a
 * pane that fell back to the browser must get Rex's own Cmd+C again.
 */
export const PROGRAM_STATUS_REPORT = '\x1b]7501;state=idle:app=difit\x1b\\';
export const PROGRAM_STATUS_CLEAR = '\x1b]7501;state=clear\x1b\\';

export const ENTER_SEQUENCE = [
  '\x1b[?1049h', // alternate screen
  '\x1b[?25l', // hide the cursor
  '\x1b[?1003h', // report every pointer move
  '\x1b[?1006h', // SGR mouse encoding
  '\x1b[?1016h', // SGR mouse in pixels
  '\x1b[?2004h', // bracketed paste
  '\x1b[?1004h', // focus reports
  '\x1b[>1u', // Kitty keyboard: disambiguate escape codes
  '\x1b[?2048h', // in-band resize reports
  PROGRAM_STATUS_REPORT,
].join('');

export const LEAVE_SEQUENCE = [
  PROGRAM_STATUS_CLEAR,
  '\x1b[?2026l', // end a synchronized update a crash may have left open
  '\x1b_Ga=d,d=A,q=2\x1b\\', // delete every image while still on the alternate screen
  '\x1b[?2048l',
  '\x1b[<u',
  '\x1b[?1004l',
  '\x1b[?2004l',
  '\x1b[?1016l',
  '\x1b[?1006l',
  '\x1b[?1003l',
  '\x1b[?25h',
  '\x1b[?1049l',
].join('');

export interface TerminalStreams {
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream & { fd: number };
}

/**
 * Owns raw mode and the viewer's modes. `restore` is idempotent and synchronous, so it can run
 * from an `exit` handler, where nothing asynchronous completes.
 */
export class Terminal {
  private raw = false;
  private entered = false;

  constructor(private readonly streams: TerminalStreams) {}

  setRaw(): void {
    if (this.raw) return;
    this.streams.stdin.setRawMode(true);
    this.streams.stdin.resume();
    this.raw = true;
  }

  enter(): void {
    this.setRaw();
    if (this.entered) return;
    this.entered = true;
    this.writeSync(ENTER_SEQUENCE);
  }

  get isEntered(): boolean {
    return this.entered;
  }

  writeSync(text: string): void {
    try {
      writeSync(this.streams.stdout.fd, text);
    } catch {
      // The pane is gone (EIO, EPIPE): there is nobody left to show anything to.
    }
  }

  restore(): void {
    if (this.entered) {
      this.entered = false;
      this.writeSync(LEAVE_SEQUENCE);
    }
    if (this.raw) {
      this.raw = false;
      try {
        this.streams.stdin.setRawMode(false);
      } catch {
        // stdin may already be closed.
      }
      this.streams.stdin.pause();
    }
  }
}

export type ExitReason = 'SIGINT' | 'SIGTERM' | 'SIGHUP' | 'error';

/**
 * Runs `restore` on every exit path: normal exit, the three signals and uncaught errors.
 * Signals and errors then go to `onExit`, which decides how to shut down; `restore` has
 * already run by then for errors and SIGHUP (the terminal may be gone). Returns a remover.
 */
export function installExitHandlers(
  restore: () => void,
  onExit: (reason: ExitReason, error?: unknown) => void,
): () => void {
  const onProcessExit = (): void => restore();
  const onSigint = (): void => onExit('SIGINT');
  const onSigterm = (): void => onExit('SIGTERM');
  const onSighup = (): void => {
    restore();
    onExit('SIGHUP');
  };
  const onError = (error: unknown): void => {
    restore();
    onExit('error', error);
  };
  process.on('exit', onProcessExit);
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  process.on('SIGHUP', onSighup);
  process.on('uncaughtException', onError);
  process.on('unhandledRejection', onError);
  return () => {
    process.off('exit', onProcessExit);
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
    process.off('SIGHUP', onSighup);
    process.off('uncaughtException', onError);
    process.off('unhandledRejection', onError);
  };
}

/** Subscribes to parsed input events; returns an unsubscribe function. */
export type InputSubscribe = (listener: (event: InputEvent) => void) => () => void;

const GRAPHICS_PROBE_ID = 31;

/**
 * Sends `query`, then DA1, and resolves with the first event `pick` accepts. Terminals answer
 * in order and every terminal answers DA1, so DA1 arriving first means "not supported", without
 * waiting out the timeout.
 */
function probe<T>(
  write: (text: string) => void,
  subscribe: InputSubscribe,
  query: string,
  pick: (event: InputEvent) => T | undefined,
  timeoutMs: number,
): Promise<T | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value: T | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(value);
    };
    const unsubscribe = subscribe((event) => {
      const value = pick(event);
      if (value !== undefined) finish(value);
      else if (event.type === 'device-attributes') finish(null);
    });
    const timer = setTimeout(() => finish(null), timeoutMs);
    write(`${query}\x1b[c`);
  });
}

export function probeGraphics(
  write: (text: string) => void,
  subscribe: InputSubscribe,
  timeoutMs = 1000,
): Promise<boolean> {
  return probe(
    write,
    subscribe,
    graphicsQuery(GRAPHICS_PROBE_ID),
    (event) =>
      event.type === 'graphics' && event.id === GRAPHICS_PROBE_ID
        ? event.message === 'OK'
        : undefined,
    timeoutMs,
  ).then((ok) => ok === true);
}

/** DECRQM: true when the terminal reports the private mode as set or settable. */
export function probeMode(
  write: (text: string) => void,
  subscribe: InputSubscribe,
  mode: number,
  timeoutMs = 500,
): Promise<boolean> {
  return probe(
    write,
    subscribe,
    `\x1b[?${mode}$p`,
    (event) =>
      event.type === 'mode-report' && event.mode === mode
        ? event.value >= 1 && event.value <= 3
        : undefined,
    timeoutMs,
  ).then((ok) => ok === true);
}

export const QUERY_CELL_SIZE = '\x1b[16t';

/** `CSI 16 t`: the cell size in pixels, or null when the terminal doesn't say. */
export function probeCellSize(
  write: (text: string) => void,
  subscribe: InputSubscribe,
  timeoutMs = 500,
): Promise<{ widthPx: number; heightPx: number } | null> {
  return probe(
    write,
    subscribe,
    QUERY_CELL_SIZE,
    (event) =>
      event.type === 'cell-size' ? { widthPx: event.widthPx, heightPx: event.heightPx } : undefined,
    timeoutMs,
  );
}
export const QUERY_TEXT_AREA = '\x1b[14t';
