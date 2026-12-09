#!/usr/bin/env node

import { Command } from 'commander';

import pkg from '../../package.json' with { type: 'json' };
import { startServer } from '../server/server.js';
import { type CommentImport } from '../types/diff.js';

import { shouldReadStdin, parseCommentOptions, readStdin } from './utils.js';
import { createCommentCommand } from './comment.js';
import { createRexCommand } from './rex/index.js';
import { prepareReview, ReviewRequestError, type PreparedReview } from './review-target.js';
import { getPrPatch, getPrCommentImports } from './github.js';
import {
  BACKGROUND_CHILD_ENV,
  emitBackgroundHandshake,
  ignoreStdioErrorsForBackgroundDaemon,
  startBackgroundProcess,
} from './background.js';

interface CliOptions {
  port?: number;
  host?: string;
  open: boolean;
  comment: string[];
  pr?: string;
  clean?: boolean;
  includeUntracked?: boolean;
  keepAlive?: boolean;
  background?: boolean;
  context?: number;
  mergeBase?: boolean;
}

const program = new Command();

program
  .name('difit')
  .description('A lightweight Git diff viewer with GitHub-like interface')
  .version(pkg.version, '-v, --version', 'output the version number')
  .enablePositionalOptions()
  .addCommand(createCommentCommand())
  .addCommand(createRexCommand())
  .argument(
    '[commit-ish]',
    'Git commit, tag, branch, HEAD~n reference, or "working"/"staged"/"."',
    'HEAD',
  )
  .argument(
    '[compare-with]',
    'Optional: Compare with this commit/branch (shows diff between commit-ish and compare-with)',
  )
  .option('--port <port>', 'preferred port (auto-assigned if occupied)', parseInt)
  .option('--host <host>', 'host address to bind', '')
  .option('--no-open', 'do not automatically open browser')
  .option(
    '--comment <json>',
    'inject initial review comments (repeatable, accepts a JSON object or array)',
    (value: string, previous: string[]) => [...previous, value],
    [],
  )
  .option('--pr <url>', 'GitHub PR URL to review (e.g., https://github.com/owner/repo/pull/123)')
  .option('--clean', 'start with a clean slate by clearing all existing comments')
  .option('--include-untracked', 'automatically include untracked files in diff')
  .option('--keep-alive', 'keep server running even after browser disconnects')
  .option('--background', 'keep the server running in the background and output JSON info')
  .option('--context <lines>', 'number of context lines shown around each change', parseInt)
  .option(
    '--merge-base',
    'resolve the base revision with git merge-base before diffing (Git revision mode only)',
  )
  .action(async (commitish: string, compareWith: string | undefined, options: CliOptions) => {
    try {
      const isBackgroundChild = process.env[BACKGROUND_CHILD_ENV] === '1';
      const backgroundMode = options.background || isBackgroundChild;
      let stdinDiff: string | undefined;
      let stdinReviewLabel = 'diff from stdin';
      let manualCommentImports: CommentImport[] = [];
      let commentImports: CommentImport[] = [];

      if (
        options.context !== undefined &&
        (!Number.isInteger(options.context) || options.context < 0)
      ) {
        console.error('Error: --context must be a non-negative integer');
        process.exit(1);
      }

      if (options.background && !isBackgroundChild) {
        await startBackgroundProcess();
        return;
      }

      try {
        manualCommentImports = parseCommentOptions(options.comment);
        commentImports = manualCommentImports;
      } catch (error) {
        console.error(
          `Error: ${error instanceof Error ? error.message : 'Invalid --comment value'}`,
        );
        process.exit(1);
      }

      if (backgroundMode) {
        options.keepAlive = true;
        options.open = false;
      }

      if (options.pr) {
        if (commitish !== 'HEAD' || compareWith) {
          console.error('Error: --pr option cannot be used with positional arguments');
          process.exit(1);
        }

        if (options.mergeBase) {
          console.error('Error: --merge-base option cannot be used with --pr');
          process.exit(1);
        }

        if (options.context !== undefined) {
          console.error('Error: --context option cannot be used with --pr');
          process.exit(1);
        }

        try {
          stdinDiff = getPrPatch(options.pr);
          stdinReviewLabel = options.pr;
        } catch (error) {
          console.error(
            `Error resolving PR: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
          process.exit(1);
        }

        try {
          const prCommentImports = await getPrCommentImports(options.pr);
          commentImports = [...prCommentImports, ...manualCommentImports];
        } catch (error) {
          console.warn(
            `Warning: Failed to load PR review comments: ${error instanceof Error ? error.message : 'Unknown error'}`,
          );
        }
      } else {
        // Check if we should read from stdin
        const readFromStdin = shouldReadStdin({
          commitish,
          hasPositionalArgs: program.args.length > 0,
          hasPrOption: false,
        });

        if (readFromStdin) {
          if (options.context !== undefined) {
            console.error('Error: --context option cannot be used with stdin diff');
            process.exit(1);
          }
          if (options.mergeBase) {
            console.error('Error: --merge-base option cannot be used with stdin diff');
            process.exit(1);
          }
          // Read unified diff from stdin
          stdinDiff = await readStdin();
          if (!stdinDiff.trim()) {
            console.error('Error: No diff content received from stdin');
            process.exit(1);
          }
        }
      }

      if (stdinDiff) {
        // Start server with stdin diff (including --pr patch)
        const { url, port } = await startServer({
          stdinDiff,
          preferredPort: options.port,
          host: options.host,
          openBrowser: options.open,
          clearComments: options.clean,
          keepAlive: options.keepAlive,
          ...(commentImports.length > 0 ? { commentImports } : {}),
        });

        if (backgroundMode) {
          emitBackgroundHandshake({ port, url, pid: process.pid });
          if (isBackgroundChild) {
            ignoreStdioErrorsForBackgroundDaemon();
          }
          return;
        }

        console.log(`\n🚀 difit server started on ${url}`);
        console.log(`📋 Reviewing: ${stdinReviewLabel}`);
        if (options.keepAlive) {
          console.log('🔒 Keep-alive mode: server will stay running after browser disconnects');
        }
        console.log('\nPress Ctrl+C to stop the server');
        return;
      }

      let prepared: PreparedReview;
      try {
        prepared = await prepareReview({
          commitish,
          ...(compareWith ? { compareWith } : {}),
          ...(options.mergeBase ? { mergeBase: true } : {}),
          ...(options.context !== undefined ? { context: options.context } : {}),
          comment: options.comment,
          ...(options.includeUntracked ? { includeUntracked: true } : {}),
          // A detached background child has nobody to answer the untracked-files question.
          askAboutUntracked: !isBackgroundChild,
        });
      } catch (error) {
        if (!(error instanceof ReviewRequestError)) throw error;
        console.error(`Error: ${error.message}`);
        process.exit(1);
      }
      const { selection } = prepared.serverOptions;

      const { url, port, isEmpty } = await startServer({
        ...prepared.serverOptions,
        preferredPort: options.port,
        host: options.host,
        openBrowser: options.open,
        clearComments: options.clean,
        keepAlive: options.keepAlive,
      });

      if (backgroundMode) {
        emitBackgroundHandshake({ port, url, pid: process.pid });
        if (isBackgroundChild) {
          ignoreStdioErrorsForBackgroundDaemon();
        }
        return;
      }

      console.log(`\n🚀 difit server started on ${url}`);
      console.log(`📋 Reviewing: ${selection?.targetCommitish ?? commitish}`);

      if (options.keepAlive) {
        console.log('🔒 Keep-alive mode: server will stay running after browser disconnects');
      }

      if (options.clean) {
        console.log('🧹 Starting with a clean slate - all existing comments will be cleared');
      }

      if (isEmpty) {
        console.log(
          '\n! \x1b[33mNo differences found. Browser will not open automatically.\x1b[0m',
        );
        console.log(`   Server is running at ${url} if you want to check manually.\n`);
      } else if (options.open) {
        console.log('🌐 Opening browser...\n');
      } else {
        console.log('💡 Use --open to automatically open browser\n');
      }

      process.on('SIGINT', async () => {
        console.log('\n👋 Shutting down difit server...');

        // Try to fetch comments before shutting down
        try {
          const response = await fetch(`http://localhost:${port}/api/comments-output`);
          if (response.ok) {
            const data = await response.text();
            if (data.trim()) {
              console.log(data);
            }
          }
        } catch {
          // Silently ignore fetch errors during shutdown
        }

        process.exit(0);
      });
    } catch (error) {
      console.error('Error:', error instanceof Error ? error.message : 'Unknown error');
      process.exit(1);
    }
  });

void program.parseAsync();
