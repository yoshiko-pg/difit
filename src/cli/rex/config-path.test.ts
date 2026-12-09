import { describe, expect, it } from 'vitest';

import { pluginPaths, rexConfigPath } from './config-path.js';

describe('rexConfigPath', () => {
  it('prefers REX_CONFIG', () => {
    expect(
      rexConfigPath({ REX_CONFIG: '/x/init.lua', XDG_CONFIG_HOME: '/xdg' }, 'darwin', '/home/a'),
    ).toBe('/x/init.lua');
  });

  it('uses XDG_CONFIG_HOME, then ~/.config', () => {
    expect(rexConfigPath({ XDG_CONFIG_HOME: '/xdg' }, 'darwin', '/home/a')).toBe(
      '/xdg/rex/init.lua',
    );
    expect(rexConfigPath({}, 'linux', '/home/a')).toBe('/home/a/.config/rex/init.lua');
  });

  it('ignores empty variables', () => {
    expect(rexConfigPath({ REX_CONFIG: '', XDG_CONFIG_HOME: '' }, 'darwin', '/home/a')).toBe(
      '/home/a/.config/rex/init.lua',
    );
  });

  it('uses %AppData% on Windows', () => {
    expect(rexConfigPath({ APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, 'win32', 'C:\\h')).toBe(
      'C:\\Users\\a\\AppData\\Roaming\\rex\\init.lua',
    );
  });
});

describe('pluginPaths', () => {
  it('puts the plugin and the options file beside the config', () => {
    expect(pluginPaths('/c/rex/init.lua', 'darwin')).toEqual({
      config: '/c/rex/init.lua',
      plugin: '/c/rex/plugins/difit/init.lua',
      options: '/c/rex/difit.lua',
    });
  });
});
