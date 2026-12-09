// Finding and running the `rex` command-line tool.
import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';

/** Where Rex for Mac keeps its CLI when it isn't on the PATH, relative to the home directory. */
export const MAC_REX_BIN =
  'Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex';

export interface RexLookup {
  env: { REX_BIN_DIR?: string | undefined; PATH?: string | undefined };
  platform: NodeJS.Platform;
  home: string;
  isExecutable: (path: string) => boolean;
}

/** `$REX_BIN_DIR/rex` (Rex sets it in its panes), then the PATH, then Rex for Mac's bundle. */
export function findRexBinary({ env, platform, home, isExecutable }: RexLookup): string | null {
  const name = platform === 'win32' ? 'rex.exe' : 'rex';
  const candidates = [
    ...(env.REX_BIN_DIR ? [join(env.REX_BIN_DIR, name)] : []),
    ...(env.PATH ?? '')
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => join(dir, name)),
    ...(platform === 'darwin' ? [join(home, MAC_REX_BIN)] : []),
  ];
  return candidates.find((path) => isExecutable(path)) ?? null;
}

export function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface RexResult {
  /** The exit status; -1 when rex couldn't start or was killed. */
  code: number;
  stdout: string;
  stderr: string;
}

export type RexRunner = (args: string[]) => Promise<RexResult>;

/** `rex config check` loads every file the config pulls in; give it room on a slow disk. */
const REX_TIMEOUT_MS = 30_000;

/** Runs rex and resolves with what it printed. A failure is a result, never a rejection. */
export function createRexRunner(binary: string): RexRunner {
  return (args) =>
    new Promise((resolve) => {
      execFile(
        binary,
        args,
        { timeout: REX_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({ code: 0, stdout, stderr });
            return;
          }
          const code = typeof error.code === 'number' ? error.code : -1;
          resolve({ code, stdout, stderr: stderr || error.message });
        },
      );
    });
}
