import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { pluginPaths, type PluginPaths } from './config-path.js';
import {
  BLOCK_BEGIN,
  BLOCK_END,
  diskFiles,
  isNpxPath,
  luaString,
  managedBlock,
  pluginHash,
  runInstall,
  runUninstall,
  stableNodePath,
  withBlock,
  withoutBlock,
  type PluginDeps,
} from './install.js';
import type { RexResult, RexRunner } from './rex-cli.js';

const SOURCE = 'return { setup = function() end }\n';
const lines = managedBlock({
  plugin: '/c/plugins/difit/init.lua',
  options: '/c/difit.lua',
  bin: ['/usr/bin/node', '/pkg/dist/cli/index.js'],
  hash: pluginHash(SOURCE),
});

describe('luaString', () => {
  it('escapes quotes, backslashes and control characters', () => {
    expect(luaString('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(luaString('line\nnext\r\t')).toBe('"line\\nnext\\r\\t"');
    // Three digits, so "\0" before "1" can't read as "\01".
    expect(luaString('\u00001')).toBe('"\\0001"');
    expect(luaString('\u007f')).toBe('"\\127"');
  });

  it('leaves other characters alone', () => {
    expect(luaString("/Users/ä b/it's")).toBe('"/Users/ä b/it\'s"');
  });
});

describe('managedBlock', () => {
  it('names the plugin version and loads it with the bin and options file', () => {
    expect(lines[0]).toBe(BLOCK_BEGIN);
    expect(lines.at(-1)).toBe(BLOCK_END);
    expect(lines).toContain(`-- plugin: ${pluginHash(SOURCE)}`);
    expect(lines).toContain(
      'dofile("/c/plugins/difit/init.lua").setup({ bin = { "/usr/bin/node", "/pkg/dist/cli/index.js" }, options_file = "/c/difit.lua" })',
    );
  });

  it('writes non-ASCII paths as UTF-8 bytes', () => {
    const [, , , , , load] = managedBlock({ plugin: '/ä', options: '/o', bin: ['x'], hash: 'h' });
    expect(Buffer.from(load ?? '', 'latin1').toString('utf8')).toContain('dofile("/ä")');
  });

  it('keeps a line break in a path out of the comment', () => {
    const block = managedBlock({ plugin: '/p', options: '/a\nos.exit()', bin: ['x'], hash: 'h' });
    expect(block.filter((line) => line.includes('os.exit()'))).toEqual([
      expect.stringMatching(/^-- Put options .*\/a\?os\.exit\(\)/),
      expect.stringContaining('options_file = "/a\\nos.exit()"'),
    ]);
  });
});

describe('withBlock and withoutBlock', () => {
  const block = lines.join('\n');

  it.each([
    ['ends with a line break', 'rex.bind("cmd+e", "pane.zoom")\n'],
    ['has no final line break', 'rex.bind("cmd+e", "pane.zoom")'],
    ['is empty', ''],
    ['uses CRLF', 'local a = 1\r\nlocal b = 2\r\n'],
    ['uses CRLF without a final break', 'local a = 1\r\nlocal b = 2'],
  ])('appends to a file that %s and removes it again exactly', (_name, original) => {
    const installed = withBlock(original, lines);
    expect(installed.startsWith(original)).toBe(true);
    expect(installed.endsWith('\n')).toBe(original === '' ? false : original.endsWith('\n'));
    expect(withoutBlock(installed)).toEqual({ content: original, deleteFile: false });
  });

  it('writes CRLF lines into a CRLF file', () => {
    const installed = withBlock('a\r\n', lines);
    expect(installed).toBe(`a\r\n${lines.join('\r\n')}\r\n`);
  });

  it('creates a missing file and marks it for deletion on removal', () => {
    const installed = withBlock(null, lines);
    expect(installed).toBe(`${block}\n`);
    expect(withoutBlock(installed)).toEqual({ content: '', deleteFile: true });
  });

  it('replaces the block in place', () => {
    const old = [BLOCK_BEGIN, '-- plugin: 0000', 'dofile("/old").setup({})', BLOCK_END].join('\n');
    const original = `-- mine\n${old}\nrex.bind("cmd+e", "pane.zoom")\n`;
    expect(withBlock(original, lines)).toBe(`-- mine\n${block}\nrex.bind("cmd+e", "pane.zoom")\n`);
  });

  it('is unchanged when the block is already current', () => {
    const installed = withBlock('x\n', lines);
    expect(withBlock(installed, lines)).toBe(installed);
  });

  it('ignores the marker text in the middle of a line', () => {
    const original = `print("${BLOCK_BEGIN}")\n`;
    expect(withoutBlock(original)).toEqual({ content: original, deleteFile: false });
  });

  it('refuses a block with no end marker', () => {
    expect(() => withBlock(`${BLOCK_BEGIN}\nx\n`, lines)).toThrow(/no "-- <<< difit <<<"/);
  });
});

describe('stableNodePath', () => {
  const links: Record<string, string> = {
    '/opt/homebrew/Cellar/node/26.1/bin/node': '/opt/homebrew/Cellar/node/26.1/bin/node',
    '/opt/homebrew/bin/node': '/opt/homebrew/Cellar/node/26.1/bin/node',
    '/usr/local/bin/node': '/usr/local/Cellar/node/20/bin/node',
  };
  const realpath = (path: string) => links[path] ?? null;

  it('prefers a node on the PATH that leads to the running one', () => {
    expect(
      stableNodePath(
        '/opt/homebrew/Cellar/node/26.1/bin/node',
        '/usr/local/bin:relative:/opt/homebrew/bin',
        realpath,
      ),
    ).toBe('/opt/homebrew/bin/node');
  });

  it('keeps the running node when nothing on the PATH leads to it', () => {
    expect(
      stableNodePath('/opt/homebrew/Cellar/node/26.1/bin/node', '/usr/local/bin', realpath),
    ).toBe('/opt/homebrew/Cellar/node/26.1/bin/node');
  });
});

describe('isNpxPath', () => {
  it('spots the npx cache', () => {
    expect(isNpxPath('/Users/a/.npm/_npx/1a2b/node_modules/difit/dist/cli/index.js')).toBe(true);
    expect(isNpxPath('/opt/homebrew/lib/node_modules/difit/dist/cli/index.js')).toBe(false);
  });
});

describe('runInstall and runUninstall', () => {
  let dir: string;
  let paths: PluginPaths;
  let output: string[];
  let checks: RexResult[];
  let rex: RexRunner & ReturnType<typeof vi.fn>;

  const deps = (overrides: Partial<PluginDeps> = {}): PluginDeps => ({
    paths,
    files: diskFiles,
    rex,
    log: (line) => output.push(line),
    error: (line) => output.push(line),
    ...overrides,
  });
  const install = (overrides: Partial<PluginDeps> = {}, viaNpx = false) =>
    runInstall(
      {
        source: SOURCE,
        bin: viaNpx ? ['npx', '-y', 'difit'] : ['/usr/bin/node', '/pkg/dist/cli/index.js'],
        viaNpx,
        reload: true,
      },
      deps(overrides),
    );
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'latin1') : null);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'difit-install-'));
    paths = pluginPaths(join(dir, 'rex', 'init.lua'), process.platform);
    output = [];
    checks = [];
    rex = vi.fn((args: string[]) =>
      Promise.resolve(
        args[1] === 'check' && checks.length > 0
          ? (checks.shift() as RexResult)
          : { code: 0, stdout: '', stderr: '' },
      ),
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('installs into a config with other content, checks, reloads, and uninstalls byte for byte', async () => {
    const original = '-- my config\r\nrex.bind("cmd+e", "pane.zoom")\r\n-- ä\r\n';
    mkdirSync(join(dir, 'rex'));
    writeFileSync(paths.config, original, 'latin1');

    expect(await install()).toBe(0);
    expect(read(paths.plugin)).toBe(SOURCE);
    const installed = read(paths.config) ?? '';
    expect(installed.startsWith(original)).toBe(true);
    expect(installed).toContain(`-- plugin: ${pluginHash(SOURCE)}\r\n`);
    expect(rex.mock.calls).toEqual([[['config', 'check', paths.config]], [['config', 'reload']]]);

    rex.mockClear();
    expect(await install()).toBe(0);
    expect(output.at(-1)).toMatch(/already installed in .*; nothing changed/);
    expect(rex).not.toHaveBeenCalled();
    expect(read(paths.config)).toBe(installed);

    expect(await runUninstall({ reload: true }, deps())).toBe(0);
    expect(read(paths.config)).toBe(original);
    expect(existsSync(paths.plugin)).toBe(false);
    expect(existsSync(join(dir, 'rex', 'plugins'))).toBe(false);
    expect(rex).toHaveBeenCalledWith(['config', 'reload']);
  });

  it('creates a missing config and removes it again on uninstall', async () => {
    expect(await install()).toBe(0);
    expect(read(paths.config)?.startsWith(BLOCK_BEGIN)).toBe(true);
    expect(await runUninstall({ reload: false }, deps())).toBe(0);
    expect(existsSync(paths.config)).toBe(false);
  });

  it('keeps an empty config that existed before', async () => {
    mkdirSync(join(dir, 'rex'));
    writeFileSync(paths.config, '');
    await install();
    await runUninstall({ reload: false }, deps());
    expect(read(paths.config)).toBe('');
  });

  it('rewrites the block when the plugin changes', async () => {
    await install();
    const changed = `${SOURCE}-- new\n`;
    expect(
      await runInstall({ source: changed, bin: ['/usr/bin/node', '/x.js'], reload: false }, deps()),
    ).toBe(0);
    expect(read(paths.plugin)).toBe(changed);
    expect(read(paths.config)).toContain(`-- plugin: ${pluginHash(changed)}`);
    expect(read(paths.config)?.split(BLOCK_BEGIN)).toHaveLength(2);
  });

  it('puts everything back when rex config check fails', async () => {
    const original = 'rex.bind("cmd+e", "pane.zoom")\n';
    mkdirSync(join(dir, 'rex', 'plugins', 'difit'), { recursive: true });
    writeFileSync(paths.config, original);
    writeFileSync(paths.plugin, '-- an older plugin\n');
    checks.push({ code: 1, stdout: 'error init.lua:3: boom\n', stderr: '' });

    expect(await install()).toBe(1);
    expect(read(paths.config)).toBe(original);
    expect(read(paths.plugin)).toBe('-- an older plugin\n');
    expect(output.join('\n')).toContain('error init.lua:3: boom');
    expect(rex).not.toHaveBeenCalledWith(['config', 'reload']);
  });

  it('removes a new config and plugin when the check fails', async () => {
    checks.push({ code: 1, stdout: '', stderr: 'bad' });
    expect(await install()).toBe(1);
    expect(existsSync(paths.config)).toBe(false);
    expect(existsSync(paths.plugin)).toBe(false);
  });

  it('writes the files and says to reload when rex is not found', async () => {
    expect(await install({ rex: null })).toBe(0);
    expect(read(paths.plugin)).toBe(SOURCE);
    expect(output.at(-1)).toMatch(/rex command was not found/);
  });

  it('goes through npx and says a global install is faster', async () => {
    await install({}, true);
    expect(read(paths.config)).toContain('bin = { "npx", "-y", "difit" }');
    expect(output.join('\n')).toMatch(/global install/);
  });

  it('reports when there is nothing to uninstall', async () => {
    expect(await runUninstall({ reload: true }, deps())).toBe(0);
    expect(output).toEqual([expect.stringMatching(/not installed/)]);
    expect(rex).not.toHaveBeenCalled();
  });
});
