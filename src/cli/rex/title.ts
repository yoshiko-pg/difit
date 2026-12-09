// The pane title: `difit/` and what is being reviewed.
import { execFileSync } from 'node:child_process';

import { isSpecialArg } from '../review-target.js';

export interface TitleTarget {
  commitish: string;
  compareWith?: string;
  pr?: string;
}

/** What the title needs from git. Each lookup returns null when git can't answer. */
export interface GitNames {
  /** The checked-out branch, or null when HEAD is detached. */
  currentBranch(): string | null;
  /** A 7-character abbreviated hash. */
  shortHash(revision: string): string | null;
  /** True when `name` is a branch (local or remote) or a tag, as opposed to a hash or `HEAD~2`. */
  isBranchOrTag(name: string): boolean;
}

export function paneTitle(target: TitleTarget, git: GitNames): string {
  if (target.pr) {
    const number = /\/pull\/(\d+)/.exec(target.pr)?.[1];
    return `difit/pr-${number ?? target.pr}`;
  }
  const headName = (): string => git.currentBranch() ?? git.shortHash('HEAD') ?? 'HEAD';
  const name = (revision: string): string => {
    if (revision === '.') return headName();
    if (isSpecialArg(revision) || git.isBranchOrTag(revision)) return revision;
    return git.shortHash(revision) ?? revision;
  };
  if (!target.compareWith) {
    return `difit/${isSpecialArg(target.commitish) ? headName() : name(target.commitish)}`;
  }
  return `difit/${name(target.commitish)}...${name(target.compareWith)}`;
}

function gitOutput(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function gitNames(cwd: string): GitNames {
  return {
    currentBranch: () => gitOutput(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']) || null,
    shortHash: (revision) =>
      gitOutput(cwd, ['rev-parse', '--short=7', '--verify', '--quiet', `${revision}^{commit}`]) ||
      null,
    isBranchOrTag: (name) =>
      ['refs/heads/', 'refs/tags/', 'refs/remotes/'].some(
        (prefix) =>
          gitOutput(cwd, ['show-ref', '--verify', '--quiet', `${prefix}${name}`]) !== null,
      ),
  };
}

/** OSC 2 sets the window title and OSC 1 the icon title; Rex labels the pane from them. */
export function titleSequence(title: string): string {
  const clean = title.replace(/[\x00-\x1f\x7f]/g, '');
  return `\x1b]2;${clean}\x1b\\\x1b]1;${clean}\x1b\\`;
}
