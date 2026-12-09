// `difit rex doctor`: a checklist of what `difit rex pane` needs, with a fix for each failure.
import { execFile } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { delimiter, join } from 'node:path';

import { rexConfigPath } from './config-path.js';
import { resolveHelper, type HelperResolution } from './helper-binary.js';
import { InputParser, type InputEvent } from './input-parser.js';
import { BLOCK_BEGIN } from './install.js';
import { Terminal, probeCellSize, probeGraphics, type InputSubscribe } from './terminal.js';

type CheckStatus = 'ok' | 'fail' | 'warn' | 'skip';

export interface Check {
  label: string;
  status: CheckStatus;
  detail: string;
  /** A command or step that fixes a failure. */
  hint?: string;
}

export function hasPluginBlock(config: string): boolean {
  return config.split('\n').some((line) => line.trim() === BLOCK_BEGIN);
}

/** Summarises `codesign -dv` output, which goes to stderr. */
export function describeSignature(codesignOutput: string): string {
  const authority = /^Authority=(.+)$/m.exec(codesignOutput)?.[1];
  if (authority) return `signed by ${authority}`;
  if (/^Signature=adhoc$/m.test(codesignOutput)) return 'ad-hoc signed';
  return 'signed';
}

/** Darwin 22 is macOS 13, the helper's deployment target. */
export function darwinSupported(osRelease: string): boolean {
  const major = Number.parseInt(osRelease.split('.')[0] ?? '', 10);
  return Number.isFinite(major) && major >= 22;
}

/** The pane can run when nothing required failed. */
export function canRun(checks: Check[]): boolean {
  return checks.every((check) => check.status !== 'fail');
}

const MARKS: Record<CheckStatus, string> = { ok: 'ok  ', fail: 'FAIL', warn: 'warn', skip: '--  ' };

export function formatReport(checks: Check[]): string {
  const lines = ['difit rex doctor'];
  for (const check of checks) {
    lines.push(`  ${MARKS[check.status]}  ${check.label}: ${check.detail}`);
    if (check.hint && check.status !== 'ok') lines.push(`        ${check.hint}`);
  }
  const failed = checks.find((check) => check.status === 'fail');
  lines.push(
    failed
      ? `The pane can't run here (${failed.label}); \`difit rex pane\` opens the browser instead.`
      : 'The pane can run here.',
  );
  return `${lines.join('\n')}\n`;
}

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: 10_000 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

function findOnPath(name: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Not in this directory.
    }
  }
  return null;
}

async function platformCheck(): Promise<Check> {
  if (process.platform !== 'darwin') {
    return { label: 'platform', status: 'fail', detail: `${process.platform}, not macOS` };
  }
  const version = (await run('sw_vers', ['-productVersion'])).stdout.trim() || 'unknown version';
  const kernel = release();
  return darwinSupported(kernel)
    ? { label: 'platform', status: 'ok', detail: `macOS ${version} (Darwin ${kernel})` }
    : {
        label: 'platform',
        status: 'fail',
        detail: `macOS ${version} (Darwin ${kernel})`,
        hint: 'The viewer helper needs macOS 13 or later.',
      };
}

/** Puts the terminal in raw mode only for the probes, and always restores it. */
async function terminalChecks(): Promise<Check[]> {
  const terminal = new Terminal({ stdin: process.stdin, stdout: process.stdout });
  const parser = new InputParser();
  const listeners = new Set<(event: InputEvent) => void>();
  const onData = (chunk: Buffer): void => {
    for (const event of parser.push(chunk)) for (const listener of [...listeners]) listener(event);
  };
  const subscribe: InputSubscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const write = (text: string): void => {
    process.stdout.write(text);
  };
  terminal.setRaw();
  process.stdin.on('data', onData);
  try {
    const graphics = await probeGraphics(write, subscribe, 1000);
    const cell = await probeCellSize(write, subscribe, 500);
    return [
      graphics
        ? { label: 'Kitty graphics', status: 'ok', detail: 'the terminal answered the query' }
        : {
            label: 'Kitty graphics',
            status: 'fail',
            detail: 'no answer within 1 s',
            hint: 'Run this in Rex, or another terminal with the Kitty graphics protocol.',
          },
      cell
        ? {
            label: 'cell size',
            status: 'ok',
            detail: `${cell.widthPx}x${cell.heightPx} px${cell.heightPx >= 24 ? ' (Retina)' : ''}`,
          }
        : {
            label: 'cell size',
            status: 'warn',
            detail: 'no answer to CSI 16 t; the pane waits for in-band size reports',
          },
    ];
  } finally {
    process.stdin.off('data', onData);
    terminal.restore();
  }
}

const HELPER_SOURCES: Record<string, string> = {
  env: 'from DIFIT_REX_HELPER',
  dist: 'prebuilt next to the CLI',
  cache: 'compiled earlier',
  compiled: 'compiled now',
};

async function helperChecks(helper: HelperResolution): Promise<Check[]> {
  if (!helper.ok) {
    if (helper.unbuilt?.canCompile) {
      return [{ label: 'helper', status: 'ok', detail: helper.reason }];
    }
    return [
      {
        label: 'helper',
        status: 'fail',
        detail: helper.unbuilt ? `${helper.reason}, but Swift is not installed` : helper.reason,
        hint: 'Install the Command Line Tools: xcode-select --install',
      },
    ];
  }
  const checks: Check[] = [
    {
      label: 'helper',
      status: 'ok',
      detail: `${HELPER_SOURCES[helper.source] ?? helper.source}: ${helper.path}`,
    },
  ];
  const verify = await run('codesign', ['--verify', helper.path]);
  const details = await run('codesign', ['-dv', helper.path]);
  checks.push(
    verify.code === 0
      ? { label: 'helper signature', status: 'ok', detail: describeSignature(details.stderr) }
      : {
          label: 'helper signature',
          status: 'fail',
          detail: verify.stderr.trim() || 'codesign --verify failed',
          hint: `codesign --force --sign - '${helper.path}'`,
        },
  );
  const quarantine = await run('xattr', ['-p', 'com.apple.quarantine', helper.path]);
  checks.push(
    quarantine.code === 0
      ? {
          label: 'helper quarantine',
          status: 'fail',
          detail: `quarantined (${quarantine.stdout.trim()}); macOS may refuse to run it`,
          hint: `xattr -d com.apple.quarantine '${helper.path}'`,
        }
      : { label: 'helper quarantine', status: 'ok', detail: 'not quarantined' },
  );
  return checks;
}

function pluginCheck(env: NodeJS.ProcessEnv): Check {
  const path = rexConfigPath(env, process.platform, homedir());
  let config: string;
  try {
    config = readFileSync(path, 'utf8');
  } catch {
    return {
      label: 'Rex plugin',
      status: 'warn',
      detail: `no config at ${path}`,
      hint: 'Optional, for the palette actions: difit rex install',
    };
  }
  return hasPluginBlock(config)
    ? { label: 'Rex plugin', status: 'ok', detail: `installed in ${path}` }
    : {
        label: 'Rex plugin',
        status: 'warn',
        detail: `not in ${path}`,
        hint: 'Optional, for the palette actions: difit rex install',
      };
}

async function collectChecks(env: NodeJS.ProcessEnv = process.env): Promise<Check[]> {
  const checks: Check[] = [await platformCheck()];
  checks.push(
    env.REX_BLOCK
      ? { label: 'inside Rex', status: 'ok', detail: `REX_BLOCK ${env.REX_BLOCK}` }
      : {
          label: 'inside Rex',
          status: 'warn',
          detail: 'REX_BLOCK is not set; other Kitty graphics terminals may work too',
        },
  );
  checks.push(
    env.TMUX
      ? {
          label: 'tmux',
          status: 'fail',
          detail: 'running inside tmux, which does not pass Kitty graphics through',
          hint: 'Run difit outside tmux.',
        }
      : { label: 'tmux', status: 'ok', detail: 'not inside tmux' },
  );
  const tty = process.stdin.isTTY === true && process.stdout.isTTY === true;
  checks.push(
    tty
      ? { label: 'terminal', status: 'ok', detail: 'stdin and stdout are a TTY' }
      : {
          label: 'terminal',
          status: 'fail',
          detail: 'stdin and stdout must both be a TTY',
          hint: 'Run this directly in a terminal pane, not through a pipe.',
        },
  );
  if (tty && !env.TMUX) {
    checks.push(...(await terminalChecks()));
  } else {
    checks.push({ label: 'Kitty graphics', status: 'skip', detail: 'not probed without a TTY' });
  }
  if (process.platform === 'darwin') {
    checks.push(...(await helperChecks(await resolveHelper({ env, build: false }))));
  }
  const rex = findOnPath('rex', env);
  checks.push(
    rex
      ? { label: 'rex CLI', status: 'ok', detail: rex }
      : { label: 'rex CLI', status: 'warn', detail: 'not on PATH; `difit rex open` needs it' },
  );
  checks.push(pluginCheck(env));
  return checks;
}

/** Prints the checklist and returns the exit code: 0 when the pane can run. */
export async function runDoctor(): Promise<number> {
  const checks = await collectChecks();
  process.stdout.write(formatReport(checks));
  return canRun(checks) ? 0 : 1;
}
