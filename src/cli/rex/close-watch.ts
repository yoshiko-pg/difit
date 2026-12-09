// Rex keeps a pane closed from its UI running, out of every window, for about a minute so the
// close can be undone, and only then hangs up its terminal. The pane's server would hold its port
// all that time, so the pane watches Rex's events and leaves as soon as its block is gone.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

import type { RexRunner } from './rex-cli.js';

/** A check can land mid-change, as while a block moves between windows; a second look decides. */
export const CONFIRM_MS = 300;

/** The session holding `block`, from `rex block inspect --json`; null when that can't be read. */
export function sessionOf(output: string): string | null {
  try {
    const value = JSON.parse(output) as { session_id?: unknown };
    return typeof value.session_id === 'string' ? value.session_id : null;
  } catch {
    return null;
  }
}

/**
 * Whether `session.list_blocks` output lists `block`; null when it can't be read. A block held
 * for undo isn't listed at all, while a detached one is, so detaching a pane doesn't count as
 * closing it.
 */
export function isListed(output: string, block: string): boolean | null {
  try {
    const value = JSON.parse(output) as { blocks?: unknown };
    if (value.blocks === null) return false;
    if (!Array.isArray(value.blocks)) return null;
    return value.blocks.some(
      (entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        (entry as { block_id?: unknown }).block_id === block,
    );
  } catch {
    return null;
  }
}

/** `closed` when the line reports `block` closed; `check` when the layout may have dropped it. */
export function classifyEvent(line: string, block: string): 'closed' | 'check' | null {
  try {
    const value = JSON.parse(line) as {
      payload?: { event?: { type?: unknown; payload?: { block_id?: unknown } } };
    };
    const event = value.payload?.event;
    if (event?.type === 'block_closed' && event.payload?.block_id === block) return 'closed';
    if (event?.type === 'session_view_changed') return 'check';
    return null;
  } catch {
    return null;
  }
}

interface EventStream {
  stop: () => void;
}

export interface CloseWatchDeps {
  rex: RexRunner;
  /** Runs `rex <args>` and passes each line it prints to `onLine` until stopped. */
  stream: (args: string[], onLine: (line: string) => void) => EventStream;
  sleep: (ms: number) => Promise<void>;
}

/**
 * Calls `onClosed` once `block` leaves its session, whether Rex closed it outright or holds it for
 * undo. Resolves with a function that stops watching, or null when the block's session can't be
 * found; the pane then still ends when Rex hangs up its terminal.
 */
export async function watchForClose(
  block: string,
  deps: CloseWatchDeps,
  onClosed: () => void,
): Promise<(() => void) | null> {
  // A held block can't be looked up by its ID any more, so the session is resolved now.
  const inspected = await deps.rex(['block', 'inspect', block, '--json']);
  const session = inspected.code === 0 ? sessionOf(inspected.stdout) : null;
  if (!session) return null;

  let done = false;
  let checking = false;
  let recheck = false;
  let stream: EventStream | null = null;

  const finish = (): void => {
    if (done) return;
    done = true;
    stream?.stop();
    onClosed();
  };

  // A failed call proves nothing, so only a list without the block counts.
  const listed = async (): Promise<boolean | null> => {
    const result = await deps.rex([
      'api',
      'call',
      'session.list_blocks',
      JSON.stringify({ session_id: session }),
    ]);
    return result.code === 0 ? isListed(result.stdout, block) : null;
  };

  const check = async (): Promise<void> => {
    if (checking) {
      recheck = true;
      return;
    }
    checking = true;
    try {
      do {
        recheck = false;
        if ((await listed()) === false) {
          await deps.sleep(CONFIRM_MS);
          if (!done && (await listed()) === false) finish();
        }
      } while (recheck && !done);
    } finally {
      checking = false;
    }
  };

  stream = deps.stream(['events', '-s', session, '--json'], (line) => {
    if (done) return;
    const kind = classifyEvent(line, block);
    if (kind === 'closed') finish();
    else if (kind === 'check') void check();
  });

  return () => {
    done = true;
    stream?.stop();
  };
}

/** Streams a long-running rex command's output by line. */
export function rexLineStream(binary: string): CloseWatchDeps['stream'] {
  return (args, onLine) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    child.on('error', () => {});
    const lines = createInterface({ input: child.stdout });
    lines.on('line', onLine);
    return {
      stop: () => {
        lines.close();
        if (child.exitCode === null && child.signalCode === null) child.kill();
      },
    };
  };
}
