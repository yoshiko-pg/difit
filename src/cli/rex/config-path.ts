// Where Rex reads its config, by the rule `rex config --help` states.
import { posix, win32 } from 'node:path';

export interface ConfigPathEnv {
  REX_CONFIG?: string | undefined;
  XDG_CONFIG_HOME?: string | undefined;
  APPDATA?: string | undefined;
}

/** `REX_CONFIG`, else `rex/init.lua` in `%AppData%` on Windows or `$XDG_CONFIG_HOME` or `~/.config` elsewhere. */
export function rexConfigPath(env: ConfigPathEnv, platform: NodeJS.Platform, home: string): string {
  if (env.REX_CONFIG) return env.REX_CONFIG;
  if (platform === 'win32' && env.APPDATA) return win32.join(env.APPDATA, 'rex', 'init.lua');
  const path = platform === 'win32' ? win32 : posix;
  if (env.XDG_CONFIG_HOME) return path.join(env.XDG_CONFIG_HOME, 'rex', 'init.lua');
  return path.join(home, '.config', 'rex', 'init.lua');
}

export interface PluginPaths {
  config: string;
  /** The copy of `lua/difit/init.lua` that the config's managed block loads. */
  plugin: string;
  /** The user's own options, which the installer never writes. */
  options: string;
}

export function pluginPaths(config: string, platform: NodeJS.Platform): PluginPaths {
  const path = platform === 'win32' ? win32 : posix;
  const dir = path.dirname(config);
  return {
    config,
    plugin: path.join(dir, 'plugins', 'difit', 'init.lua'),
    options: path.join(dir, 'difit.lua'),
  };
}
