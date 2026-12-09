// Commander wiring for `difit rex install`, `uninstall` and `open`.
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { Option, type Command } from 'commander';

import { pluginPaths, rexConfigPath } from './config-path.js';
import {
  diskFiles,
  isNpxPath,
  realpathOrNull,
  runInstall,
  runUninstall,
  stableNodePath,
  type PluginDeps,
} from './install.js';
import {
  SPLIT_DIRECTIONS,
  gitRoot,
  openFileDeps,
  runRexOpen,
  type SplitDirection,
} from './open.js';
import { createRexRunner, findRexBinary, isExecutableFile } from './rex-cli.js';

/** dist/cli/rex/ in a build, src/cli/rex/ in tests: the package root is three levels up either way. */
const LUA_PLUGIN = fileURLToPath(new URL('../../../lua/difit/init.lua', import.meta.url));
const CLI_SCRIPT = fileURLToPath(new URL('../index.js', import.meta.url));

function rexRunner() {
  const binary = findRexBinary({
    env: process.env,
    platform: process.platform,
    home: homedir(),
    isExecutable: isExecutableFile,
  });
  return binary ? createRexRunner(binary) : null;
}

function pluginDeps(): PluginDeps {
  return {
    paths: pluginPaths(rexConfigPath(process.env, process.platform, homedir()), process.platform),
    files: diskFiles,
    rex: rexRunner(),
    log: (line) => console.log(line),
    error: (line) => console.error(line),
  };
}

interface InstallCommandOptions {
  bin?: string[];
  reload: boolean;
}

interface OpenCommandOptions {
  split: SplitDirection;
  focus: boolean;
  wait?: boolean;
  fit?: string;
  port?: number;
  includeUntracked?: boolean;
  clean?: boolean;
  comment: string[];
  pr?: string;
  mergeBase?: boolean;
  context?: number;
}

export function addPluginCommands(rex: Command): void {
  rex
    .command('install')
    .description("Add difit's actions to Rex's command palette (writes Rex's init.lua)")
    .option('--bin <argv...>', 'the command Rex runs to start difit (default: this difit)')
    .option('--no-reload', "don't run `rex config reload` afterwards")
    .action(async (options: InstallCommandOptions) => {
      const source = diskFiles.read(LUA_PLUGIN);
      if (source === null) {
        console.error(`difit: the Rex plugin is missing from this install (${LUA_PLUGIN}).`);
        process.exitCode = 1;
        return;
      }
      const viaNpx = !options.bin && isNpxPath(process.argv[1] ?? '');
      const bin =
        options.bin ??
        (viaNpx
          ? ['npx', '-y', 'difit']
          : [stableNodePath(process.execPath, process.env.PATH ?? '', realpathOrNull), CLI_SCRIPT]);
      process.exitCode = await runInstall(
        { source, bin, viaNpx, reload: options.reload },
        pluginDeps(),
      );
    });

  rex
    .command('uninstall')
    .description("Remove difit's actions from Rex's config")
    .option('--no-reload', "don't run `rex config reload` afterwards")
    .action(async (options: { reload: boolean }) => {
      process.exitCode = await runUninstall(options, pluginDeps());
    });

  rex
    .command('open')
    .description(
      'From an agent in a Rex pane: open the review in a pane beside it and print {port,url,pid,block_id,isEmpty}',
    )
    .argument(
      '[commit-ish]',
      'Git commit, tag, branch, HEAD~n reference, or "working"/"staged"/"."',
    )
    .argument('[compare-with]', 'Optional: compare with this commit/branch')
    .addOption(
      new Option('--split <direction>', 'where the pane goes')
        .choices(SPLIT_DIRECTIONS)
        .default('right'),
    )
    .option('--no-focus', 'keep focus in this pane')
    .option('--wait', 'after the JSON line, wait for the pane to close and print its comments')
    .addOption(
      new Option('--fit <mode>', 'how the page fits the pane, as `difit rex pane --fit`').choices([
        'text',
        'width',
      ]),
    )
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
    .action(
      async (
        commitish: string | undefined,
        compareWith: string | undefined,
        options: OpenCommandOptions,
      ) => {
        process.exitCode = await runRexOpen(
          {
            ...options,
            ...(commitish !== undefined ? { commitish } : {}),
            ...(compareWith !== undefined ? { compareWith } : {}),
            wait: options.wait ?? false,
          },
          {
            ...openFileDeps,
            env: process.env,
            cwd: process.cwd(),
            rex: rexRunner(),
            gitRoot,
            difit: [process.execPath, CLI_SCRIPT],
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            now: () => Date.now(),
            out: (text) => process.stdout.write(text),
            err: (line) => console.error(line),
          },
        );
      },
    );
}
