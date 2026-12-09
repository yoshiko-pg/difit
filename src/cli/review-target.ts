import { simpleGit, type SimpleGit } from 'simple-git';

import type { startServer } from '../server/server.js';
import { type CommentImport, type DiffSelection } from '../types/diff.js';
import { DiffMode } from '../types/watch.js';
import { createDiffSelection } from '../utils/diffSelection.js';

import { getPrCommentImports, getPrPatch } from './github.js';
import {
  findUntrackedFiles,
  getGitRoot,
  markFilesIntentToAdd,
  parseCommentOptions,
  promptUser,
  validateDiffArguments,
} from './utils.js';

type SpecialArg = 'working' | 'staged' | '.';

export function isSpecialArg(arg: string): arg is SpecialArg {
  return arg === 'working' || arg === 'staged' || arg === '.';
}

export function resolveDiffSelection(
  commitish: string,
  compareWith?: string,
  mergeBase?: boolean,
): DiffSelection {
  let baseCommitish: string;

  if (compareWith) {
    baseCommitish = compareWith;
  } else if (commitish === 'working') {
    baseCommitish = 'staged';
  } else if (isSpecialArg(commitish)) {
    baseCommitish = 'HEAD';
  } else {
    baseCommitish = commitish + '^';
  }

  return createDiffSelection(baseCommitish, commitish, mergeBase ? 'merge-base' : undefined);
}

export function determineDiffMode(selection: DiffSelection, compareWith?: string): DiffMode {
  const { targetCommitish } = selection;

  // If comparing specific commits/branches (not involving HEAD), no watching needed
  // Exception: allow watching when targetCommitish is '.' even with compareWith
  if (compareWith && targetCommitish !== 'HEAD' && targetCommitish !== '.') {
    return DiffMode.SPECIFIC;
  }

  if (targetCommitish === 'working') {
    return DiffMode.WORKING;
  }

  if (targetCommitish === 'staged') {
    return DiffMode.STAGED;
  }

  if (targetCommitish === '.') {
    return DiffMode.DOT;
  }
  // Default mode: HEAD^ vs HEAD or HEAD vs other commits (watch for HEAD changes)
  return DiffMode.DEFAULT;
}

async function handleUntrackedFiles(git: SimpleGit, addAutomatically?: boolean): Promise<void> {
  const files = await findUntrackedFiles(git);
  if (files.length === 0) {
    return;
  }

  const shouldAdd = addAutomatically || (await promptUserToIncludeUntracked(files));

  if (shouldAdd) {
    await markFilesIntentToAdd(git, files);
    console.log('✅ Files added with --intent-to-add');
    const filesAsArgs = files.join(' ');
    console.log(`   💡 To undo this, run \`git reset -- ${filesAsArgs}\``);
  } else {
    console.log('i Untracked files will not be shown in diff');
  }
}

async function promptUserToIncludeUntracked(files: string[]): Promise<boolean> {
  console.log(`\n📝 Found ${files.length} untracked file(s):`);
  for (const file of files) {
    console.log(`    - ${file}`);
  }

  return await promptUser(
    '\n❓ Would you like to include these untracked files in the diff review? (Y/n): ',
  );
}

export type ServerStartOptions = Parameters<typeof startServer>[0];

export interface ReviewRequest {
  commitish: string;
  compareWith?: string;
  pr?: string;
  mergeBase?: boolean;
  context?: number;
  comment: string[];
  includeUntracked?: boolean;
  /** False skips the untracked-files question, as when no person is watching the terminal. */
  askAboutUntracked: boolean;
}

export interface PreparedReview {
  /** Everything startServer needs except the port, host, browser and lifetime choices. */
  serverOptions: ServerStartOptions;
  repoPath?: string;
}

/** A mistake in the arguments, worded for the person who typed them. */
export class ReviewRequestError extends Error {}

/**
 * Turns git-revision or PR arguments into server options with the same rules and messages as
 * the root command (stdin diffs aside), for commands that start a server of their own.
 */
export async function prepareReview(request: ReviewRequest): Promise<PreparedReview> {
  if (
    request.context !== undefined &&
    (!Number.isInteger(request.context) || request.context < 0)
  ) {
    throw new ReviewRequestError('--context must be a non-negative integer');
  }
  let commentImports: CommentImport[];
  try {
    commentImports = parseCommentOptions(request.comment);
  } catch (error) {
    throw new ReviewRequestError(
      error instanceof Error ? error.message : 'Invalid --comment value',
    );
  }

  if (request.pr) {
    if (request.commitish !== 'HEAD' || request.compareWith) {
      throw new ReviewRequestError('--pr option cannot be used with positional arguments');
    }
    if (request.mergeBase) {
      throw new ReviewRequestError('--merge-base option cannot be used with --pr');
    }
    if (request.context !== undefined) {
      throw new ReviewRequestError('--context option cannot be used with --pr');
    }
    let stdinDiff: string;
    try {
      stdinDiff = getPrPatch(request.pr);
    } catch (error) {
      throw new ReviewRequestError(
        `Error resolving PR: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
    try {
      commentImports = [...(await getPrCommentImports(request.pr)), ...commentImports];
    } catch (error) {
      console.warn(
        `Warning: Failed to load PR review comments: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
    }
    return {
      serverOptions: { stdinDiff, ...(commentImports.length > 0 ? { commentImports } : {}) },
    };
  }

  let repoPath: string | undefined;
  try {
    repoPath = getGitRoot();
  } catch {
    repoPath = undefined;
  }

  const selection = resolveDiffSelection(request.commitish, request.compareWith, request.mergeBase);
  if (request.mergeBase && isSpecialArg(selection.baseCommitish)) {
    throw new ReviewRequestError(
      `--merge-base requires a commit-ish base, but resolved base was "${selection.baseCommitish}"`,
    );
  }

  if (
    (selection.targetCommitish === 'working' || selection.targetCommitish === '.') &&
    (request.askAboutUntracked || request.includeUntracked)
  ) {
    await handleUntrackedFiles(simpleGit(repoPath), request.includeUntracked);
  }

  const validation = validateDiffArguments(selection.targetCommitish, request.compareWith);
  if (!validation.valid) {
    throw new ReviewRequestError(validation.error ?? 'Invalid arguments');
  }

  return {
    serverOptions: {
      selection,
      contextLines: request.context,
      diffMode: determineDiffMode(selection, request.compareWith),
      repoPath,
      ...(commentImports.length > 0 ? { commentImports } : {}),
    },
    ...(repoPath ? { repoPath } : {}),
  };
}
