import { describe, expect, it } from 'vitest';

import { MAC_REX_BIN, findRexBinary } from './rex-cli.js';

const lookup = (present: string[], env: { REX_BIN_DIR?: string; PATH?: string } = {}) =>
  findRexBinary({
    env,
    platform: 'darwin',
    home: '/Users/a',
    isExecutable: (path) => present.includes(path),
  });

describe('findRexBinary', () => {
  it('prefers REX_BIN_DIR', () => {
    expect(
      lookup(['/rex/bin/rex', '/usr/local/bin/rex'], {
        REX_BIN_DIR: '/rex/bin',
        PATH: '/usr/local/bin',
      }),
    ).toBe('/rex/bin/rex');
  });

  it('searches the PATH in order', () => {
    expect(lookup(['/b/rex', '/c/rex'], { PATH: '/a:/b:/c' })).toBe('/b/rex');
  });

  it("falls back to Rex for Mac's bundle", () => {
    const bundled = `/Users/a/${MAC_REX_BIN}`;
    expect(lookup([bundled], { PATH: '/usr/bin' })).toBe(bundled);
  });

  it('returns null when rex is nowhere', () => {
    expect(lookup([], { PATH: '/usr/bin' })).toBeNull();
  });
});
