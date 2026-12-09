import { describe, expect, it } from 'vitest';

import { paneTitle, titleSequence, type GitNames } from './title.js';

const HASHES: Record<string, string> = {
  HEAD: '82a765c',
  'HEAD~3': 'faea407',
  main: '82a765c',
  'v1.0': '1111111',
};

function git(branch: string | null = 'main'): GitNames {
  return {
    currentBranch: () => branch,
    shortHash: (revision) => HASHES[revision] ?? null,
    isBranchOrTag: (name) => ['main', 'v1.0', 'origin/main'].includes(name),
  };
}

describe('paneTitle', () => {
  it.each(['.', 'working', 'staged'])(
    'names uncommitted changes (%s) after the branch',
    (commitish) => {
      expect(paneTitle({ commitish }, git())).toBe('difit/main');
    },
  );

  it('uses the short hash for uncommitted changes on a detached HEAD', () => {
    expect(paneTitle({ commitish: '.' }, git(null))).toBe('difit/82a765c');
  });

  it('names one commit by its short hash, or by the branch or tag the user passed', () => {
    expect(paneTitle({ commitish: 'HEAD' }, git())).toBe('difit/82a765c');
    expect(paneTitle({ commitish: 'v1.0' }, git())).toBe('difit/v1.0');
    expect(paneTitle({ commitish: 'main' }, git())).toBe('difit/main');
  });

  it('names two refs in the order given, hashing what is not a branch or tag', () => {
    expect(paneTitle({ commitish: 'HEAD~3', compareWith: 'HEAD' }, git())).toBe(
      'difit/faea407...82a765c',
    );
    expect(paneTitle({ commitish: '.', compareWith: 'origin/main' }, git())).toBe(
      'difit/main...origin/main',
    );
  });

  it('falls back to the text given when git cannot resolve it', () => {
    expect(paneTitle({ commitish: 'missing' }, git())).toBe('difit/missing');
  });

  it('names a PR by its number', () => {
    expect(
      paneTitle({ commitish: 'HEAD', pr: 'https://github.com/yoshiko-pg/difit/pull/463' }, git()),
    ).toBe('difit/pr-463');
  });
});

describe('sequences', () => {
  it('sets the window and icon titles without control characters', () => {
    expect(titleSequence('difit/a\x07b')).toBe('\x1b]2;difit/ab\x1b\\\x1b]1;difit/ab\x1b\\');
  });
});
