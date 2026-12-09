import { describe, expect, it, vi } from 'vitest';

import {
  CONFIRM_MS,
  classifyEvent,
  isListed,
  sessionOf,
  watchForClose,
  type CloseWatchDeps,
} from './close-watch.js';
import type { RexResult } from './rex-cli.js';

const BLOCK = 'block:pane';
const SESSION = 'session:s';
const INSPECT: RexResult = {
  code: 0,
  stdout: JSON.stringify({ session_id: SESSION, block: { block_id: BLOCK } }),
  stderr: '',
};

function list(...ids: string[]): RexResult {
  return {
    code: 0,
    stdout: JSON.stringify({ blocks: ids.map((id) => ({ block_id: id, placement: 'placed' })) }),
    stderr: '',
  };
}

const VIEW_CHANGED = JSON.stringify({
  type: 'session_event',
  payload: {
    session_id: SESSION,
    event: { type: 'session_view_changed', payload: { revision: 3 } },
  },
});

function closedEvent(block: string): string {
  return JSON.stringify({
    type: 'session_event',
    payload: { session_id: SESSION, event: { type: 'block_closed', payload: { block_id: block } } },
  });
}

/** A watcher whose `rex api call` answers come from `lists`, one per call, then the last again. */
function setup(lists: RexResult[], inspect: RexResult = INSPECT) {
  let emit: (line: string) => void = () => {};
  const stop = vi.fn();
  const calls: string[][] = [];
  const sleeps: number[] = [];
  let next = 0;
  const deps: CloseWatchDeps = {
    rex: (args) => {
      calls.push(args);
      if (args[0] === 'block') return Promise.resolve(inspect);
      const answer = lists[Math.min(next, lists.length - 1)] ?? list();
      next += 1;
      return Promise.resolve(answer);
    },
    stream: (args, onLine) => {
      calls.push(args);
      emit = onLine;
      return { stop };
    },
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
  };
  const onClosed = vi.fn();
  return { deps, onClosed, stop, calls, sleeps, emit: (line: string) => emit(line) };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('sessionOf', () => {
  it('reads the session from block inspect', () => {
    expect(sessionOf(INSPECT.stdout)).toBe(SESSION);
  });

  it('gives null for output it cannot read', () => {
    expect(sessionOf('not json')).toBeNull();
    expect(sessionOf('{}')).toBeNull();
  });
});

describe('isListed', () => {
  it('finds a placed or detached block', () => {
    expect(isListed(list('block:other', BLOCK).stdout, BLOCK)).toBe(true);
    expect(
      isListed(JSON.stringify({ blocks: [{ block_id: BLOCK, placement: 'detached' }] }), BLOCK),
    ).toBe(true);
  });

  it('reports a block that is no longer listed', () => {
    expect(isListed(list('block:other').stdout, BLOCK)).toBe(false);
    expect(isListed('{"blocks":null}', BLOCK)).toBe(false);
  });

  it('gives null for output it cannot read', () => {
    expect(isListed('not json', BLOCK)).toBeNull();
    expect(isListed('{}', BLOCK)).toBeNull();
  });
});

describe('classifyEvent', () => {
  it('reports its own block closing', () => {
    expect(classifyEvent(closedEvent(BLOCK), BLOCK)).toBe('closed');
  });

  it('checks the layout when the view changes', () => {
    expect(classifyEvent(VIEW_CHANGED, BLOCK)).toBe('check');
  });

  it('ignores other blocks and other events', () => {
    expect(classifyEvent(closedEvent('block:other'), BLOCK)).toBeNull();
    expect(
      classifyEvent(JSON.stringify({ payload: { event: { type: 'client_connected' } } }), BLOCK),
    ).toBeNull();
    expect(classifyEvent('not json', BLOCK)).toBeNull();
  });
});

describe('watchForClose', () => {
  it("follows the block's session by ID", async () => {
    const { deps, onClosed, calls } = setup([]);
    await watchForClose(BLOCK, deps, onClosed);
    expect(calls).toEqual([
      ['block', 'inspect', BLOCK, '--json'],
      ['events', '-s', SESSION, '--json'],
    ]);
  });

  it("doesn't watch when the session can't be found", async () => {
    const { deps, onClosed, calls } = setup([], { code: 1, stdout: '', stderr: 'not found' });
    expect(await watchForClose(BLOCK, deps, onClosed)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('ends at once when its block closes', async () => {
    const { deps, onClosed, stop, emit } = setup([]);
    await watchForClose(BLOCK, deps, onClosed);
    emit(closedEvent(BLOCK));
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalled();
  });

  it('ends when a view change leaves the block unlisted twice', async () => {
    const { deps, onClosed, calls, sleeps, emit } = setup([list('block:other')]);
    await watchForClose(BLOCK, deps, onClosed);
    emit(VIEW_CHANGED);
    await settle();
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([CONFIRM_MS]);
    expect(calls.at(-1)).toEqual([
      'api',
      'call',
      'session.list_blocks',
      JSON.stringify({ session_id: SESSION }),
    ]);
  });

  it('stays while the block is listed', async () => {
    const { deps, onClosed, emit } = setup([list(BLOCK)]);
    await watchForClose(BLOCK, deps, onClosed);
    emit(VIEW_CHANGED);
    await settle();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('stays when the block is back on the second look', async () => {
    const { deps, onClosed, emit } = setup([list(), list(BLOCK)]);
    await watchForClose(BLOCK, deps, onClosed);
    emit(VIEW_CHANGED);
    await settle();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('stays when rex fails to list the blocks', async () => {
    const { deps, onClosed, emit } = setup([{ code: 1, stdout: '', stderr: 'down' }]);
    await watchForClose(BLOCK, deps, onClosed);
    emit(VIEW_CHANGED);
    await settle();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('calls onClosed once however many events follow', async () => {
    const { deps, onClosed, emit } = setup([list()]);
    await watchForClose(BLOCK, deps, onClosed);
    emit(VIEW_CHANGED);
    emit(VIEW_CHANGED);
    emit(closedEvent(BLOCK));
    await settle();
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('ignores events after it is stopped', async () => {
    const { deps, onClosed, stop, emit } = setup([]);
    const stopWatching = await watchForClose(BLOCK, deps, onClosed);
    stopWatching?.();
    expect(stop).toHaveBeenCalled();
    emit(closedEvent(BLOCK));
    expect(onClosed).not.toHaveBeenCalled();
  });
});
