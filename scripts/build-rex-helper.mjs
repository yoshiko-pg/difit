// Builds the macOS helper that renders difit inside a Rex terminal pane.
// Usage: node scripts/build-rex-helper.mjs [--host-only] [--out <path>]
// Skips with exit 0 where Swift can't be compiled, unless DIFIT_REQUIRE_REX_HELPER=1.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const HELPER_NAME = 'difit-rex-webview';
export const DEPLOYMENT_TARGET = '13.0';
export const ARCHS = ['arm64', 'x86_64'];

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SOURCE_DIR = path.join(repoRoot, 'native', 'rex-webview');
export const DEFAULT_OUT = path.join(repoRoot, 'dist', 'native', HELPER_NAME);

export function hostArch() {
  return process.arch === 'arm64' ? 'arm64' : 'x86_64';
}

/** True on macOS with Xcode or the Command Line Tools installed. */
export function canBuildRexHelper() {
  if (process.platform !== 'darwin') return false;
  return spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0;
}

/** The Swift sources, sorted so the argument list (and any hash of it) is stable. */
export function helperSources(sourceDir = DEFAULT_SOURCE_DIR) {
  return fs
    .readdirSync(sourceDir)
    .filter((name) => name.endsWith('.swift'))
    .sort()
    .map((name) => path.join(sourceDir, name));
}

/** Arguments after `xcrun` that compile one architecture of the helper. */
export function swiftcArgs({ arch, sourceDir = DEFAULT_SOURCE_DIR, out }) {
  return [
    'swiftc',
    '-O',
    '-swift-version',
    '5',
    '-target',
    `${arch}-apple-macos${DEPLOYMENT_TARGET}`,
    // The embedded Info.plist gives the helper a bundle id, which WebKit uses to name its
    // persistent data store.
    '-Xlinker',
    '-sectcreate',
    '-Xlinker',
    '__TEXT',
    '-Xlinker',
    '__info_plist',
    '-Xlinker',
    path.join(sourceDir, 'Info.plist'),
    '-o',
    out,
    ...helperSources(sourceDir),
  ];
}

/**
 * Compiles, merges and ad-hoc signs the helper, then moves it into place in one rename so a
 * concurrent reader never sees a partial file. Returns the output path; throws when a tool fails.
 */
export function buildRexHelper({
  sourceDir = DEFAULT_SOURCE_DIR,
  out = DEFAULT_OUT,
  hostOnly = false,
  log = () => {},
} = {}) {
  const archs = hostOnly ? [hostArch()] : ARCHS;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'difit-rex-helper-'));
  const run = (cmd, args) => {
    log(`${cmd} ${args.join(' ')}`);
    execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  };
  try {
    const slices = archs.map((arch) => {
      const slice = path.join(work, `${HELPER_NAME}-${arch}`);
      run('xcrun', swiftcArgs({ arch, sourceDir, out: slice }));
      return slice;
    });
    let merged = slices[0];
    if (slices.length > 1) {
      merged = path.join(work, HELPER_NAME);
      run('xcrun', ['lipo', '-create', ...slices, '-output', merged]);
    }
    run('codesign', ['--force', '--sign', '-', merged]);
    fs.chmodSync(merged, 0o755);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const staged = `${out}.${process.pid}.tmp`;
    fs.copyFileSync(merged, staged);
    fs.chmodSync(staged, 0o755);
    fs.renameSync(staged, out);
    return out;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function main(argv) {
  const hostOnly = argv.includes('--host-only');
  const outIndex = argv.indexOf('--out');
  if (outIndex >= 0 && !argv[outIndex + 1]) {
    console.error('build-rex-helper: --out needs a path');
    return 2;
  }
  const out = outIndex >= 0 ? path.resolve(argv[outIndex + 1]) : DEFAULT_OUT;
  if (!canBuildRexHelper()) {
    const required = process.env.DIFIT_REQUIRE_REX_HELPER === '1';
    const reason =
      process.platform === 'darwin' ? 'xcrun swiftc not found' : `not macOS (${process.platform})`;
    console.log(
      `build-rex-helper: skipped, ${reason}${required ? ' but DIFIT_REQUIRE_REX_HELPER=1' : ''}`,
    );
    return required ? 1 : 0;
  }
  try {
    const built = buildRexHelper({
      out,
      hostOnly,
      log: (line) => console.log(`build-rex-helper: ${line}`),
    });
    console.log(`build-rex-helper: wrote ${built}`);
    return 0;
  } catch (error) {
    console.error(
      `build-rex-helper: failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
