import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  HELPER_NAME,
  resolveHelper,
  sourceHash,
  swiftcArgs,
  type HelperDeps,
  type HelperPaths,
} from './helper-binary.js';

const paths: HelperPaths = {
  distBinary: '/pkg/dist/native/difit-rex-webview',
  sourceDir: '/pkg/native/rex-webview',
  cacheRoot: '/cache',
};

function deps(executables: string[], overrides: Partial<HelperDeps> = {}): HelperDeps {
  const present = new Set(executables);
  return {
    isExecutable: (path) => present.has(path),
    listSources: () => ['main.swift', 'Surface.swift', 'Info.plist'],
    readSource: (path) => Buffer.from(path),
    canCompile: () => Promise.resolve(true),
    compile: vi.fn((_sourceDir: string, out: string) => {
      present.add(out);
      return Promise.resolve();
    }),
    ...overrides,
  };
}

const hash = sourceHash(paths.sourceDir, ['main.swift', 'Surface.swift', 'Info.plist'], (path) =>
  Buffer.from(path),
);
const cached = join('/cache', hash, HELPER_NAME);

describe('resolveHelper', () => {
  it('prefers DIFIT_REX_HELPER, and fails when it points at nothing', async () => {
    await expect(
      resolveHelper({
        env: { DIFIT_REX_HELPER: '/x/helper' },
        paths,
        deps: deps(['/x/helper', paths.distBinary]),
      }),
    ).resolves.toEqual({ ok: true, path: '/x/helper', source: 'env' });
    const missing = await resolveHelper({
      env: { DIFIT_REX_HELPER: '/nope' },
      paths,
      deps: deps([paths.distBinary]),
    });
    expect(missing.ok).toBe(false);
  });

  it('uses the binary built next to the CLI', async () => {
    await expect(
      resolveHelper({ env: {}, paths, deps: deps([paths.distBinary, cached]) }),
    ).resolves.toEqual({
      ok: true,
      path: paths.distBinary,
      source: 'dist',
    });
  });

  it('uses a cached build of the same sources', async () => {
    await expect(resolveHelper({ env: {}, paths, deps: deps([cached]) })).resolves.toEqual({
      ok: true,
      path: cached,
      source: 'cache',
    });
  });

  it('compiles into the cache once, with a notice', async () => {
    const notice = vi.fn();
    const helperDeps = deps([]);
    await expect(
      resolveHelper({ env: {}, paths, deps: helperDeps, notice }),
    ).resolves.toMatchObject({
      ok: true,
      source: 'compiled',
    });
    expect(helperDeps.compile).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledTimes(1);
  });

  it('only reports a needed compile when told not to build', async () => {
    const helperDeps = deps([]);
    const result = await resolveHelper({ env: {}, paths, deps: helperDeps, build: false });
    expect(result).toMatchObject({
      ok: false,
      unbuilt: { dir: join('/cache', hash), canCompile: true },
    });
    expect(helperDeps.compile).not.toHaveBeenCalled();
  });

  it('fails with a reason when nothing can be found or built', async () => {
    const noSwift = await resolveHelper({
      env: {},
      paths,
      deps: deps([], { canCompile: () => Promise.resolve(false) }),
    });
    expect(noSwift).toMatchObject({ ok: false });
    const noSources = await resolveHelper({
      env: {},
      paths,
      deps: deps([], { listSources: () => null }),
    });
    expect(noSources).toMatchObject({ ok: false });
    const broken = await resolveHelper({
      env: {},
      paths,
      deps: deps([], { compile: () => Promise.reject(new Error('swiftc failed: boom')) }),
    });
    expect(broken.ok ? '' : broken.reason).toContain('boom');
  });
});

describe('sourceHash', () => {
  it('changes when a source changes', () => {
    const files = ['a.swift', 'Info.plist'];
    const one = sourceHash('/s', files, () => Buffer.from('1'));
    const two = sourceHash('/s', files, (path) =>
      Buffer.from(path.endsWith('a.swift') ? '2' : '1'),
    );
    expect(one).not.toBe(two);
  });
});

interface BuildScript {
  swiftcArgs(options: { arch: string; sourceDir: string; out: string }): string[];
  DEFAULT_SOURCE_DIR: string;
  HELPER_NAME: string;
}

describe('swiftcArgs', () => {
  it('matches scripts/build-rex-helper.mjs', async () => {
    // A computed specifier: the CLI's TypeScript project has no allowJs to type the script.
    const specifier: string = '../../../scripts/build-rex-helper.mjs';
    const script = (await import(/* @vite-ignore */ specifier)) as BuildScript;
    const sourceDir = script.DEFAULT_SOURCE_DIR;
    const ours = swiftcArgs({ arch: 'arm64', sourceDir, out: '/o', files: readdirSync(sourceDir) });
    expect(ours).toEqual(script.swiftcArgs({ arch: 'arm64', sourceDir, out: '/o' }));
    expect(script.HELPER_NAME).toBe(HELPER_NAME);
  });
});
