import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DiffMode } from '../types/watch.js';

vi.mock('simple-git', () => ({ simpleGit: vi.fn(() => ({})) }));
vi.mock('./github.js', () => ({ getPrPatch: vi.fn(), getPrCommentImports: vi.fn() }));
vi.mock('./utils.js', async () => {
  const actual = await vi.importActual('./utils.js');
  return {
    ...actual,
    getGitRoot: vi.fn(() => '/repo'),
    findUntrackedFiles: vi.fn(() => Promise.resolve([])),
    markFilesIntentToAdd: vi.fn(),
    promptUser: vi.fn(),
  };
});

const { getPrPatch, getPrCommentImports } = await import('./github.js');
const { findUntrackedFiles } = await import('./utils.js');
const { ReviewRequestError, determineDiffMode, prepareReview, resolveDiffSelection } =
  await import('./review-target.js');

describe('resolveDiffSelection and determineDiffMode', () => {
  it.each([
    ['HEAD', undefined, 'HEAD^', DiffMode.DEFAULT],
    ['working', undefined, 'staged', DiffMode.WORKING],
    ['staged', undefined, 'HEAD', DiffMode.STAGED],
    ['.', undefined, 'HEAD', DiffMode.DOT],
    ['main', 'develop', 'develop', DiffMode.SPECIFIC],
  ])('%s vs %s', (commitish, compareWith, base, mode) => {
    const selection = resolveDiffSelection(commitish, compareWith);
    expect(selection).toEqual({ targetCommitish: commitish, baseCommitish: base });
    expect(determineDiffMode(selection, compareWith)).toBe(mode);
  });
});

describe('prepareReview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds git server options without asking about untracked files when told not to', async () => {
    const prepared = await prepareReview({ commitish: '.', comment: [], askAboutUntracked: false });
    expect(prepared.serverOptions).toMatchObject({
      selection: { targetCommitish: '.', baseCommitish: 'HEAD' },
      diffMode: DiffMode.DOT,
      repoPath: '/repo',
    });
    expect(findUntrackedFiles).not.toHaveBeenCalled();
  });

  it('looks for untracked files when it may ask', async () => {
    await prepareReview({ commitish: 'working', comment: [], askAboutUntracked: true });
    expect(findUntrackedFiles).toHaveBeenCalledTimes(1);
  });

  it('rejects argument mistakes with the root command messages', async () => {
    await expect(
      prepareReview({ commitish: 'HEAD', comment: [], context: -1, askAboutUntracked: false }),
    ).rejects.toThrow('--context must be a non-negative integer');
    await expect(
      prepareReview({ commitish: 'main', pr: 'x', comment: [], askAboutUntracked: false }),
    ).rejects.toBeInstanceOf(ReviewRequestError);
    await expect(
      prepareReview({
        commitish: 'working',
        mergeBase: true,
        comment: [],
        askAboutUntracked: false,
      }),
    ).rejects.toThrow('--merge-base requires a commit-ish base');
  });

  it('turns a PR into a patch with its review comments first', async () => {
    vi.mocked(getPrPatch).mockReturnValue('diff --git a/x b/x\n');
    vi.mocked(getPrCommentImports).mockResolvedValue([
      { type: 'thread', filePath: 'x', position: { side: 'new', line: 1 }, body: 'from PR' },
    ]);
    const prepared = await prepareReview({
      commitish: 'HEAD',
      pr: 'https://github.com/o/r/pull/1',
      comment: [
        '{"type":"thread","filePath":"x","position":{"side":"new","line":2},"body":"mine"}',
      ],
      askAboutUntracked: false,
    });
    expect(prepared.serverOptions.stdinDiff).toBe('diff --git a/x b/x\n');
    expect(prepared.serverOptions.commentImports?.map((c) => c.body)).toEqual(['from PR', 'mine']);
  });
});
