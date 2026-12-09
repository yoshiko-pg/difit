import { Command, Option } from 'commander';

import { runDoctor } from './doctor.js';
import type { FitMode } from './geometry.js';
import { runRexPane } from './pane.js';
import { addPluginCommands } from './plugin-command.js';

interface PaneCommandOptions {
  port?: number;
  includeUntracked?: boolean;
  clean?: boolean;
  comment: string[];
  pr?: string;
  mergeBase?: boolean;
  context?: number;
  hold?: boolean;
  readyFile?: string;
  fit: FitMode;
}

export function createRexCommand(): Command {
  const rex = new Command('rex').description('Review inside a Rex terminal pane (macOS)');

  rex
    .command('pane')
    .description(
      'Show the review in this terminal pane; falls back to the browser where the pane cannot show it',
    )
    .argument(
      '[commit-ish]',
      'Git commit, tag, branch, HEAD~n reference, or "working"/"staged"/"."',
      'HEAD',
    )
    .argument('[compare-with]', 'Optional: compare with this commit/branch')
    .option('--port <port>', 'preferred port (auto-assigned if occupied)', parseInt)
    .option('--include-untracked', 'automatically include untracked files in diff')
    .option('--clean', 'start with a clean slate by clearing all existing comments')
    .option(
      '--comment <json>',
      'inject initial review comments (repeatable, accepts a JSON object or array)',
      (value: string, previous: string[]) => [...previous, value],
      [],
    )
    .option('--pr <url>', 'GitHub PR URL to review')
    .option('--merge-base', 'resolve the base revision with git merge-base before diffing')
    .option('--context <lines>', 'number of context lines shown around each change', parseInt)
    .option('--hold', 'after quitting, keep the comments on screen until a key is pressed')
    .addOption(
      new Option(
        '--fit <mode>',
        'text: diff text as large as the terminal text; width: keep the page at least 1000 CSS px wide',
      )
        .choices(['text', 'width'])
        .default('text'),
    )
    .option(
      '--ready-file <path>',
      'write {port,url,pid,isEmpty} JSON here once the server is up, and the comments to <path>.comments on exit',
    )
    .action(
      async (commitish: string, compareWith: string | undefined, options: PaneCommandOptions) => {
        await runRexPane({
          commitish,
          ...(compareWith ? { compareWith } : {}),
          ...options,
        });
      },
    );

  rex
    .command('doctor')
    .description('Check whether `difit rex pane` can draw in this terminal')
    .action(async () => {
      process.exitCode = await runDoctor();
    });

  addPluginCommands(rex);

  return rex;
}
