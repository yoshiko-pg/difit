import { describe, expect, it, vi } from 'vitest';

import {
  READY_TIMEOUT_MS,
  paneArgs,
  runRexOpen,
  splitArgs,
  type OpenDeps,
  type RexOpenOptions,
} from './open.js';
import type { RexResult } from './rex-cli.js';

const base: RexOpenOptions = { split: 'right', focus: true, wait: false, comment: [] };
const READY = '{"port":4966,"url":"http://localhost:4966","pid":321,"isEmpty":false}\n';
const SPLIT_OK: RexResult = {
  code: 0,
  stdout: '{"anchor_id":"block:a","block_ids":["block:new"],"split_ids":["split:1"],"revision":3}',
  stderr: '',
};

describe('paneArgs', () => {
  it('passes the review target and flags through', () => {
    expect(
      paneArgs({
        ...base,
        commitish: 'HEAD~3',
        compareWith: 'HEAD',
        port: 4000,
        includeUntracked: true,
        clean: true,
        comment: ['{"a":1}', '{"b":2}'],
        mergeBase: true,
        context: 5,
        fit: 'width',
      }),
    ).toEqual([
      'HEAD~3',
      'HEAD',
      '--port',
      '4000',
      '--include-untracked',
      '--clean',
      '--comment',
      '{"a":1}',
      '--comment',
      '{"b":2}',
      '--merge-base',
      '--context',
      '5',
      '--fit',
      'width',
    ]);
  });

  it('leaves the target to rex pane when none is given', () => {
    expect(paneArgs({ ...base, pr: 'https://github.com/o/r/pull/1' })).toEqual([
      '--pr',
      'https://github.com/o/r/pull/1',
    ]);
  });
});

describe('splitArgs', () => {
  it('starts this difit directly in the repository root beside the block', () => {
    expect(
      splitArgs({
        block: 'block:a',
        split: 'below',
        focus: false,
        cwd: '/repo',
        difit: ['/bin/node', '/pkg/dist/cli/index.js'],
        pane: ['.'],
        readyFile: '/tmp/x/ready.json',
      }),
    ).toEqual([
      'split',
      '-b',
      'block:a',
      '--split=below',
      '--shell',
      'none',
      '--cwd',
      '/repo',
      '--label',
      'difit',
      '--focus=false',
      '--json',
      '--',
      '/bin/node',
      '/pkg/dist/cli/index.js',
      'rex',
      'pane',
      '.',
      '--ready-file',
      '/tmp/x/ready.json',
    ]);
  });
});

function harness(files: Record<string, string>, overrides: Partial<OpenDeps> = {}) {
  let clock = 0;
  const out: string[] = [];
  const err: string[] = [];
  const removed: string[] = [];
  const rex = vi.fn((_args: string[]) => Promise.resolve(SPLIT_OK));
  const deps: OpenDeps = {
    env: { REX_BLOCK: 'block:a' },
    cwd: '/repo/src',
    rex,
    gitRoot: () => '/repo',
    difit: ['/bin/node', '/cli.js'],
    makeTempDir: () => '/tmp/d',
    removeDir: (path) => removed.push(path),
    readFile: (path) => files[path] ?? null,
    isAlive: () => true,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
    out: (text) => out.push(text),
    err: (line) => err.push(line),
    ...overrides,
  };
  return { deps, out, err, removed, rex };
}

describe('runRexOpen', () => {
  it('needs REX_BLOCK', async () => {
    const { deps, err, rex } = harness({}, { env: {} });
    expect(await runRexOpen(base, deps)).toBe(1);
    expect(err[0]).toMatch(/REX_BLOCK/);
    expect(rex).not.toHaveBeenCalled();
  });

  it('needs a git repository', async () => {
    const { deps, err } = harness({}, { gitRoot: () => null });
    expect(await runRexOpen(base, deps)).toBe(1);
    expect(err[0]).toMatch(/not inside a git repository/);
  });

  it('prints one JSON line once the pane is ready, and cleans up', async () => {
    const { deps, out, removed, rex } = harness({ '/tmp/d/ready.json': READY });
    expect(await runRexOpen({ ...base, commitish: '.' }, deps)).toBe(0);
    expect(rex.mock.calls[0]?.[0]).toContain('/repo');
    expect(rex.mock.calls[0]?.[0].slice(-4)).toEqual([
      'pane',
      '.',
      '--ready-file',
      '/tmp/d/ready.json',
    ]);
    expect(out).toEqual([
      '{"port":4966,"url":"http://localhost:4966","pid":321,"isEmpty":false,"block_id":"block:new"}\n',
    ]);
    expect(removed).toEqual(['/tmp/d']);
  });

  it('waits for the ready file as it appears', async () => {
    const files: Record<string, string> = {};
    let reads = 0;
    const { deps, out } = harness(files, {
      readFile: (path) => {
        reads += 1;
        if (reads === 5) files['/tmp/d/ready.json'] = READY;
        return files[path] ?? null;
      },
    });
    expect(await runRexOpen(base, deps)).toBe(0);
    expect(out).toHaveLength(1);
  });

  it(`gives up after ${READY_TIMEOUT_MS / 1000} s`, async () => {
    const { deps, err, out, removed } = harness({});
    expect(await runRexOpen(base, deps)).toBe(1);
    expect(err[0]).toMatch(/block:new did not start a server within 15 s/);
    expect(out).toEqual([]);
    expect(removed).toEqual(['/tmp/d']);
  });

  it('reports a failed split', async () => {
    const { deps, err } = harness(
      {},
      { rex: () => Promise.resolve({ code: 1, stdout: '', stderr: 'no such block' }) },
    );
    expect(await runRexOpen(base, deps)).toBe(1);
    expect(err[0]).toMatch(/rex split failed\.\nno such block/);
  });

  it('with --wait, prints the comments after the JSON line', async () => {
    const files: Record<string, string> = { '/tmp/d/ready.json': READY };
    let polls = 0;
    const { deps, out } = harness(files, {
      isAlive: () => {
        polls += 1;
        if (polls === 3) files['/tmp/d/ready.json.comments'] = 'src/a.ts:L3\nRename this.\n';
        return true;
      },
    });
    expect(await runRexOpen({ ...base, wait: true }, deps)).toBe(0);
    expect(out).toEqual([
      expect.stringContaining('"block_id":"block:new"'),
      'src/a.ts:L3\nRename this.\n',
    ]);
  });

  it('with --wait, fails when the pane dies without comments', async () => {
    const { deps, err } = harness({ '/tmp/d/ready.json': READY }, { isAlive: () => false });
    expect(await runRexOpen({ ...base, wait: true }, deps)).toBe(1);
    expect(err[0]).toMatch(/exited without leaving its comments/);
  });

  it('with --wait, prints empty comments as they are', async () => {
    const { deps, out } = harness({
      '/tmp/d/ready.json': READY,
      '/tmp/d/ready.json.comments': '',
    });
    expect(await runRexOpen({ ...base, wait: true }, deps)).toBe(0);
    expect(out).toHaveLength(2);
    expect(out[1]).toBe('');
  });
});
