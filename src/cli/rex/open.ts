// `difit rex open`: for an agent working in a Rex pane. Opens `difit rex pane` in a split beside
// that pane, prints where the server listens once it is up, and with --wait prints the
// review comments when the pane closes.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RexRunner } from './rex-cli.js';

export const SPLIT_DIRECTIONS = ['right', 'left', 'above', 'below'] as const;
export type SplitDirection = (typeof SPLIT_DIRECTIONS)[number];

export interface RexOpenOptions {
  commitish?: string;
  compareWith?: string;
  split: SplitDirection;
  focus: boolean;
  wait: boolean;
  fit?: string;
  port?: number;
  includeUntracked?: boolean;
  clean?: boolean;
  comment: string[];
  pr?: string;
  mergeBase?: boolean;
  context?: number;
}

/** The arguments after `rex pane`, other than the ready file. */
export function paneArgs(options: RexOpenOptions): string[] {
  const args: string[] = [];
  if (options.commitish !== undefined) args.push(options.commitish);
  if (options.compareWith !== undefined) args.push(options.compareWith);
  if (options.port !== undefined) args.push('--port', String(options.port));
  if (options.includeUntracked) args.push('--include-untracked');
  if (options.clean) args.push('--clean');
  for (const comment of options.comment) args.push('--comment', comment);
  if (options.pr !== undefined) args.push('--pr', options.pr);
  if (options.mergeBase) args.push('--merge-base');
  if (options.context !== undefined) args.push('--context', String(options.context));
  if (options.fit !== undefined) args.push('--fit', options.fit);
  return args;
}

export interface SplitRequest {
  block: string;
  split: SplitDirection;
  focus: boolean;
  cwd: string;
  /** The argv that starts difit: node and the CLI script. */
  difit: string[];
  pane: string[];
  readyFile: string;
}

export function splitArgs(request: SplitRequest): string[] {
  return [
    'split',
    '-b',
    request.block,
    `--split=${request.split}`,
    '--shell',
    'none',
    '--cwd',
    request.cwd,
    '--label',
    'difit',
    ...(request.focus ? [] : ['--focus=false']),
    '--json',
    '--',
    ...request.difit,
    'rex',
    'pane',
    ...request.pane,
    '--ready-file',
    request.readyFile,
  ];
}

interface ReadyInfo {
  port: number;
  url: string;
  pid: number;
  isEmpty: boolean;
}

function parseReady(text: string | null): ReadyInfo | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<ReadyInfo>;
    if (typeof value.port !== 'number' || typeof value.url !== 'string') return null;
    if (typeof value.pid !== 'number') return null;
    return { port: value.port, url: value.url, pid: value.pid, isEmpty: value.isEmpty === true };
  } catch {
    return null;
  }
}

export interface OpenDeps {
  env: { REX_BLOCK?: string | undefined };
  cwd: string;
  /** Null when no rex CLI was found. */
  rex: RexRunner | null;
  gitRoot: (cwd: string) => string | null;
  /** node and the CLI script, so the pane runs this same difit. */
  difit: string[];
  makeTempDir: () => string;
  removeDir: (path: string) => void;
  /** Null when the file doesn't exist yet. */
  readFile: (path: string) => string | null;
  isAlive: (pid: number) => boolean;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  out: (text: string) => void;
  err: (line: string) => void;
}

export const READY_TIMEOUT_MS = 15_000;
const READY_POLL_MS = 100;
const COMMENTS_POLL_MS = 250;

async function waitForReady(path: string, deps: OpenDeps): Promise<ReadyInfo | null> {
  const deadline = deps.now() + READY_TIMEOUT_MS;
  for (;;) {
    const ready = parseReady(deps.readFile(path));
    if (ready) return ready;
    if (deps.now() >= deadline) return null;
    await deps.sleep(READY_POLL_MS);
  }
}

/** The comments the pane leaves on exit, or null if it died without leaving them. */
async function waitForComments(path: string, pid: number, deps: OpenDeps): Promise<string | null> {
  for (;;) {
    const comments = deps.readFile(path);
    if (comments !== null) return comments;
    if (!deps.isAlive(pid)) {
      // The pane writes the file just before it exits; look once more.
      return deps.readFile(path);
    }
    await deps.sleep(COMMENTS_POLL_MS);
  }
}

/** Returns the exit status. */
export async function runRexOpen(options: RexOpenOptions, deps: OpenDeps): Promise<number> {
  const block = deps.env.REX_BLOCK;
  if (!block) {
    deps.err(
      'difit: `difit rex open` runs in a Rex pane, where REX_BLOCK is set. Elsewhere, run difit to review in the browser.',
    );
    return 1;
  }
  const root = deps.gitRoot(deps.cwd);
  if (!root) {
    deps.err(`difit: ${deps.cwd} is not inside a git repository.`);
    return 1;
  }
  if (!deps.rex) {
    deps.err('difit: the rex command was not found. Is Rex installed?');
    return 1;
  }

  const dir = deps.makeTempDir();
  try {
    const readyFile = join(dir, 'ready.json');
    const result = await deps.rex(
      splitArgs({
        block,
        split: options.split,
        focus: options.focus,
        cwd: root,
        difit: deps.difit,
        pane: paneArgs(options),
        readyFile,
      }),
    );
    if (result.code !== 0) {
      deps.err(`difit: rex split failed.\n${result.stderr || result.stdout}`.trimEnd());
      return 1;
    }
    let blockId: string | null = null;
    try {
      const created = JSON.parse(result.stdout) as { block_ids?: unknown };
      const first = Array.isArray(created.block_ids) ? (created.block_ids[0] as unknown) : null;
      blockId = typeof first === 'string' ? first : null;
    } catch {
      // Reported below.
    }
    if (!blockId) {
      deps.err(`difit: rex split gave no block ID.\n${result.stdout}`.trimEnd());
      return 1;
    }

    const ready = await waitForReady(readyFile, deps);
    if (!ready) {
      deps.err(
        `difit: the pane ${blockId} did not start a server within ${READY_TIMEOUT_MS / 1000} s; it shows what went wrong.`,
      );
      return 1;
    }
    deps.out(`${JSON.stringify({ ...ready, block_id: blockId })}\n`);
    if (!options.wait) return 0;

    const comments = await waitForComments(`${readyFile}.comments`, ready.pid, deps);
    if (comments === null) {
      deps.err('difit: the pane exited without leaving its comments.');
      return 1;
    }
    deps.out(comments);
    return 0;
  } finally {
    deps.removeDir(dir);
  }
}

export function gitRoot(cwd: string): string | null {
  try {
    return (
      execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || null
    );
  } catch {
    return null;
  }
}

export const openFileDeps = {
  makeTempDir: () => mkdtempSync(join(tmpdir(), 'difit-rex-open-')),
  removeDir: (path: string) => rmSync(path, { recursive: true, force: true }),
  readFile: (path: string): string | null => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  },
  isAlive: (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // EPERM: it exists but belongs to someone else.
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
};
