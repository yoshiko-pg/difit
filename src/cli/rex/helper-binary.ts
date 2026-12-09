// Finds the Swift helper that renders the page, compiling it from the shipped sources when no
// prebuilt binary fits. The compiler arguments duplicate scripts/build-rex-helper.mjs rather
// than importing it: that script lives outside `src`, so importing it would pull it into the
// CLI's TypeScript project, and having the script import from `dist` would make it depend on a
// prior CLI build. helper-binary.test.ts checks the two lists stay the same.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Fixed: WebKit keys the helper's persistent data store (difit's settings) by it. */
export const HELPER_NAME = 'difit-rex-webview';
const DEPLOYMENT_TARGET = '13.0';
const COMPILE_TIMEOUT_MS = 300_000;

export interface HelperPaths {
  /** Built by `pnpm build` next to the CLI. */
  distBinary: string;
  /** native/rex-webview in the package. */
  sourceDir: string;
  /** One subdirectory per source hash. */
  cacheRoot: string;
}

function defaultHelperPaths(): HelperPaths {
  // This file is dist/cli/rex/helper-binary.js once built.
  return {
    distBinary: fileURLToPath(new URL(`../../native/${HELPER_NAME}`, import.meta.url)),
    sourceDir: fileURLToPath(new URL('../../../native/rex-webview', import.meta.url)),
    cacheRoot: join(homedir(), 'Library', 'Caches', 'difit', 'rex-webview'),
  };
}

type HelperSource = 'env' | 'dist' | 'cache' | 'compiled';

export type HelperResolution =
  | { ok: true; path: string; source: HelperSource }
  | {
      ok: false;
      reason: string;
      /** Set when `build: false` stopped where a compile would have started. */
      unbuilt?: { dir: string; canCompile: boolean };
    };

export interface HelperDeps {
  isExecutable(path: string): boolean;
  listSources(sourceDir: string): string[] | null;
  readSource(path: string): Buffer;
  canCompile(): Promise<boolean>;
  /** Compiles, signs and moves the helper to `out`; rejects with the tool's error. */
  compile(sourceDir: string, out: string): Promise<void>;
}

export interface ResolveOptions {
  env?: NodeJS.ProcessEnv;
  paths?: HelperPaths;
  deps?: HelperDeps;
  /** Told once before a compile starts, which takes a while. */
  notice?: (message: string) => void;
  /** False only looks: a helper that would need compiling is reported, not built. */
  build?: boolean;
}

function hostArch(): 'arm64' | 'x86_64' {
  return process.arch === 'arm64' ? 'arm64' : 'x86_64';
}

/** The Swift sources, sorted so the argument list and the hash are stable. */
function helperSources(files: string[]): string[] {
  return files.filter((name) => name.endsWith('.swift')).sort();
}

/** Arguments after `xcrun` that compile one architecture of the helper. */
export function swiftcArgs({
  arch,
  sourceDir,
  out,
  files,
}: {
  arch: string;
  sourceDir: string;
  out: string;
  files: string[];
}): string[] {
  return [
    'swiftc',
    '-O',
    '-swift-version',
    '5',
    '-target',
    `${arch}-apple-macos${DEPLOYMENT_TARGET}`,
    '-Xlinker',
    '-sectcreate',
    '-Xlinker',
    '__TEXT',
    '-Xlinker',
    '__info_plist',
    '-Xlinker',
    join(sourceDir, 'Info.plist'),
    '-o',
    out,
    ...helperSources(files).map((name) => join(sourceDir, name)),
  ];
}

/** Names the cache directory: any change to a source or Info.plist gives a new one. */
export function sourceHash(
  sourceDir: string,
  files: string[],
  read: (path: string) => Buffer,
): string {
  const hash = createHash('sha256');
  for (const name of [...helperSources(files), 'Info.plist']) {
    hash
      .update(name)
      .update('\0')
      .update(read(join(sourceDir, name)))
      .update('\0');
  }
  return hash.digest('hex');
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: COMPILE_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (error)
        reject(
          new Error(
            `${command} failed: ${stderr.trim().split('\n').slice(-3).join(' ') || error.message}`,
          ),
        );
      else resolve();
    });
  });
}

const defaultDeps: HelperDeps = {
  isExecutable(path) {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  listSources(sourceDir) {
    try {
      return readdirSync(sourceDir);
    } catch {
      return null;
    }
  },
  readSource: (path) => readFileSync(path),
  canCompile: () =>
    process.platform === 'darwin'
      ? run('xcrun', ['--find', 'swiftc']).then(
          () => true,
          () => false,
        )
      : Promise.resolve(false),
  async compile(sourceDir, out) {
    mkdirSync(dirname(out), { recursive: true });
    const staged = `${out}.${process.pid}.tmp`;
    const files = readdirSync(sourceDir);
    try {
      await run('xcrun', swiftcArgs({ arch: hostArch(), sourceDir, out: staged, files }));
      await run('codesign', ['--force', '--sign', '-', staged]);
      // One rename, so a second pane compiling at the same time never runs a partial file.
      renameSync(staged, out);
    } finally {
      rmSync(staged, { force: true });
    }
  },
};

export async function resolveHelper({
  env = process.env,
  paths = defaultHelperPaths(),
  deps = defaultDeps,
  notice = () => {},
  build = true,
}: ResolveOptions = {}): Promise<HelperResolution> {
  const override = env.DIFIT_REX_HELPER;
  if (override) {
    return deps.isExecutable(override)
      ? { ok: true, path: override, source: 'env' }
      : { ok: false, reason: `DIFIT_REX_HELPER (${override}) is not an executable file` };
  }
  if (deps.isExecutable(paths.distBinary)) {
    return { ok: true, path: paths.distBinary, source: 'dist' };
  }
  const files = deps.listSources(paths.sourceDir);
  if (!files || helperSources(files).length === 0 || !files.includes('Info.plist')) {
    return { ok: false, reason: `no prebuilt helper and no helper sources at ${paths.sourceDir}` };
  }
  const dir = join(
    paths.cacheRoot,
    sourceHash(paths.sourceDir, files, (path) => deps.readSource(path)),
  );
  const cached = join(dir, HELPER_NAME);
  if (deps.isExecutable(cached)) return { ok: true, path: cached, source: 'cache' };
  if (!build) {
    return {
      ok: false,
      reason: `not built yet; the first pane compiles it into ${dir}`,
      unbuilt: { dir, canCompile: await deps.canCompile() },
    };
  }
  if (!(await deps.canCompile())) {
    return {
      ok: false,
      reason:
        'no prebuilt helper, and Swift is not installed to build one (xcode-select --install)',
    };
  }
  notice(`difit: building the Rex viewer helper (first run only) into ${dir}`);
  try {
    await deps.compile(paths.sourceDir, cached);
  } catch (error) {
    return {
      ok: false,
      reason: `building the helper failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  return deps.isExecutable(cached)
    ? { ok: true, path: cached, source: 'compiled' }
    : { ok: false, reason: `building the helper produced no file at ${cached}` };
}
