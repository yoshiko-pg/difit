// `difit rex install` and `uninstall`: copy the Lua plugin beside Rex's config and keep one
// marked block in init.lua that loads it. Everything outside the block is left byte for byte,
// which is why files are handled as latin1 strings: each byte maps to one character and back.
// The block layout and its plugin-version line follow leaf's installer
// (github.com/DeepanshuMishraa/leaf, MIT); see THIRD_PARTY_NOTICES.md.
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, sep } from 'node:path';

import type { PluginPaths } from './config-path.js';
import type { RexRunner } from './rex-cli.js';

export const BLOCK_BEGIN = '-- >>> difit >>>';
export const BLOCK_END = '-- <<< difit <<<';

/** A Lua string literal. `\ddd` is always three digits so a following digit can't join it. */
export function luaString(value: string): string {
  let out = '"';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '\\') out += '\\\\';
    else if (char === '"') out += '\\"';
    else if (char === '\n') out += '\\n';
    else if (char === '\r') out += '\\r';
    else if (char === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) out += `\\${String(code).padStart(3, '0')}`;
    else out += char;
  }
  return `${out}"`;
}

/**
 * Names the plugin's version in the block. The Rex app refetches custom actions only when
 * init.lua itself changes, so a new plugin behind an unchanged loader line would keep the
 * old palette entries.
 */
export function pluginHash(source: string): string {
  return createHash('sha256').update(source, 'latin1').digest('hex').slice(0, 16);
}

export interface BlockContent {
  plugin: string;
  options: string;
  bin: string[];
  hash: string;
}

/** A path in a comment: a line break would end the comment and run the rest as Lua. */
const commentSafe = (value: string): string => value.replace(/[\x00-\x1f\x7f]/g, '?');

/** The block's lines, as latin1 byte strings ready to write. */
export function managedBlock({ plugin, options, bin, hash }: BlockContent): string[] {
  const lines = [
    BLOCK_BEGIN,
    '-- Managed by `difit rex install`; `difit rex uninstall` removes it.',
    `-- Put options (keys, fit, split, passthrough) in ${commentSafe(options)},`,
    '-- as a file that returns a table; reinstalling never touches it.',
    `-- plugin: ${hash}`,
    `dofile(${luaString(plugin)}).setup({ bin = { ${bin.map(luaString).join(', ')} }, options_file = ${luaString(options)} })`,
    BLOCK_END,
  ];
  return lines.map((line) => Buffer.from(line, 'utf8').toString('latin1'));
}

interface BlockSpan {
  /** Offset of the begin marker, at the start of a line. */
  start: number;
  /** Offset just past the end marker, before its line break. */
  end: number;
}

function findBlock(content: string): BlockSpan | null {
  let start = -1;
  for (
    let at = content.indexOf(BLOCK_BEGIN);
    at !== -1;
    at = content.indexOf(BLOCK_BEGIN, at + 1)
  ) {
    if (at === 0 || content[at - 1] === '\n') {
      start = at;
      break;
    }
  }
  if (start === -1) return null;
  const endAt = content.indexOf(BLOCK_END, start);
  if (endAt === -1) {
    throw new Error(
      `the difit block in Rex's config has "${BLOCK_BEGIN}" but no "${BLOCK_END}"; fix it by hand`,
    );
  }
  return { start, end: endAt + BLOCK_END.length };
}

const eolOf = (content: string): string => (content.includes('\r\n') ? '\r\n' : '\n');

function lineBreakAt(content: string, at: number): number {
  if (content.startsWith('\r\n', at)) return 2;
  return content[at] === '\n' ? 1 : 0;
}

/**
 * The config with the block added or replaced in place. `null` content means the file is
 * missing. A file that didn't end in a line break still doesn't, so `withoutBlock` can tell
 * exactly what to take away.
 */
export function withBlock(content: string | null, lines: string[]): string {
  if (content === null) return `${lines.join('\n')}\n`;
  const eol = eolOf(content);
  const block = lines.join(eol);
  const span = findBlock(content);
  if (span) return content.slice(0, span.start) + block + content.slice(span.end);
  if (content === '') return block;
  if (content.endsWith('\n')) return content + block + eol;
  return content + eol + block;
}

export interface Removal {
  content: string;
  /** The installer created the file, and nothing else is in it. */
  deleteFile: boolean;
}

/** Undoes `withBlock`. */
export function withoutBlock(content: string): Removal {
  const span = findBlock(content);
  if (!span) return { content, deleteFile: false };
  const trailing = lineBreakAt(content, span.end);
  let start = span.start;
  if (trailing === 0 && span.end === content.length) {
    // Appended to a file without a final line break: take back the break added before it.
    start -= content.slice(0, start).endsWith('\r\n')
      ? 2
      : content.slice(0, start).endsWith('\n')
        ? 1
        : 0;
  }
  const next = content.slice(0, start) + content.slice(span.end + trailing);
  return { content: next, deleteFile: next === '' && trailing > 0 };
}

/**
 * `process.execPath` is the resolved file, such as Homebrew's versioned Cellar path, which
 * the next upgrade deletes. A `node` on the PATH that leads to the same file outlives it.
 */
export function stableNodePath(
  execPath: string,
  pathEnv: string,
  realpath: (path: string) => string | null,
): string {
  const target = realpath(execPath);
  if (target === null) return execPath;
  const name = basename(execPath);
  for (const dir of pathEnv.split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    if (realpath(candidate) === target) return candidate;
  }
  return execPath;
}

/** npx runs difit from a throwaway cache, so the plugin must go through npx too. */
export function isNpxPath(scriptPath: string): boolean {
  return scriptPath.includes(`${sep}_npx${sep}`) || scriptPath.includes('/_npx/');
}

export interface FileStore {
  /** The file's bytes as a latin1 string, or null when it doesn't exist. */
  read(path: string): string | null;
  /** Creates parent directories as needed. */
  write(path: string, content: string): void;
  remove(path: string): void;
  removeDirIfEmpty(path: string): void;
}

export function realpathOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export const diskFiles: FileStore = {
  read(path) {
    try {
      return readFileSync(path, 'latin1');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  },
  write(path, content) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, 'latin1');
  },
  remove(path) {
    try {
      unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  },
  removeDirIfEmpty(path) {
    try {
      if (readdirSync(path).length === 0) rmdirSync(path);
    } catch {
      // Missing or not ours to remove.
    }
  },
};

export interface PluginDeps {
  paths: PluginPaths;
  files: FileStore;
  /** Null when no rex CLI was found. */
  rex: RexRunner | null;
  log: (line: string) => void;
  error: (line: string) => void;
}

export interface InstallOptions {
  /** The Lua plugin, as a latin1 string. */
  source: string;
  bin: string[];
  /** Set when `bin` goes through npx because difit itself runs from an npx cache. */
  viaNpx?: boolean;
  reload: boolean;
}

interface Snapshot {
  config: string | null;
  plugin: string | null;
}

/** Removes the plugin, then `plugins/difit/` and `plugins/` if nothing else is in them. */
function removePlugin(files: FileStore, plugin: string): void {
  files.remove(plugin);
  files.removeDirIfEmpty(dirname(plugin));
  files.removeDirIfEmpty(dirname(dirname(plugin)));
}

function restore(deps: PluginDeps, before: Snapshot): void {
  const { files, paths } = deps;
  if (before.config === null) files.remove(paths.config);
  else files.write(paths.config, before.config);
  if (before.plugin === null) {
    removePlugin(files, paths.plugin);
  } else {
    files.write(paths.plugin, before.plugin);
  }
}

/** Runs `rex config check`; on failure restores `before` and reports. True when it passed. */
async function checkOrRestore(deps: PluginDeps, before: Snapshot): Promise<boolean> {
  if (!deps.rex) return true;
  const result = await deps.rex(['config', 'check', deps.paths.config]);
  if (result.code === 0) return true;
  restore(deps, before);
  deps.error(`${result.stdout}${result.stderr}`.trimEnd());
  deps.error(`difit: rex config check failed, so ${deps.paths.config} was put back as it was.`);
  return false;
}

async function reload(deps: PluginDeps, wanted: boolean): Promise<void> {
  if (!wanted) {
    deps.log('Run `rex config reload` to apply the change.');
    return;
  }
  if (!deps.rex) {
    deps.log('The rex command was not found. Run `rex config reload` to apply the change.');
    return;
  }
  const result = await deps.rex(['config', 'reload']);
  if (result.code === 0) deps.log('Reloaded Rex.');
  else
    deps.error(
      `difit: rex config reload failed; run it yourself.\n${result.stderr || result.stdout}`.trimEnd(),
    );
}

/** Returns the exit status. */
export async function runInstall(options: InstallOptions, deps: PluginDeps): Promise<number> {
  const { files, paths } = deps;
  const before: Snapshot = { config: files.read(paths.config), plugin: files.read(paths.plugin) };
  let next: string;
  try {
    next = withBlock(
      before.config,
      managedBlock({
        plugin: paths.plugin,
        options: paths.options,
        bin: options.bin,
        hash: pluginHash(options.source),
      }),
    );
  } catch (error) {
    deps.error(`difit: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  if (options.viaNpx) {
    deps.log(
      'difit is running from an npx cache, so Rex will start it with `npx -y difit`. ' +
        'A global install (npm install -g difit) starts faster.',
    );
  }
  if (next === before.config && options.source === before.plugin) {
    deps.log(`difit is already installed in ${paths.config}; nothing changed.`);
    return 0;
  }

  if (options.source !== before.plugin) files.write(paths.plugin, options.source);
  if (next !== before.config) files.write(paths.config, next);
  if (!(await checkOrRestore(deps, before))) return 1;

  deps.log(`Installed the difit plugin in ${paths.config}.`);
  deps.log(
    'Open the command palette and type difit, or run `rex do difit_review`. ' +
      `Options go in ${paths.options}.`,
  );
  await reload(deps, options.reload);
  return 0;
}

/** Returns the exit status. */
export async function runUninstall(
  options: { reload: boolean },
  deps: PluginDeps,
): Promise<number> {
  const { files, paths } = deps;
  const before: Snapshot = { config: files.read(paths.config), plugin: files.read(paths.plugin) };
  let removal: Removal | null = null;
  try {
    removal = before.config === null ? null : withoutBlock(before.config);
  } catch (error) {
    deps.error(`difit: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const configChanged =
    removal !== null && (removal.deleteFile || removal.content !== before.config);
  if (!configChanged && before.plugin === null) {
    deps.log(`difit is not installed in ${paths.config}; nothing changed.`);
    return 0;
  }

  if (removal && configChanged) {
    if (removal.deleteFile) files.remove(paths.config);
    else files.write(paths.config, removal.content);
  }
  removePlugin(files, paths.plugin);
  if (removal && !removal.deleteFile && !(await checkOrRestore(deps, before))) return 1;

  deps.log(`Removed the difit plugin from ${paths.config}.`);
  if (files.read(paths.options) !== null) deps.log(`Your options in ${paths.options} were kept.`);
  if (configChanged) await reload(deps, options.reload);
  return 0;
}
