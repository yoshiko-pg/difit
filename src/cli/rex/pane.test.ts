import { describe, expect, it, vi } from 'vitest';

vi.mock('../../server/server.js', () => ({ startServer: vi.fn() }));

const { GRAPHICS_FAILURE, checkEnvironment } = await import('./pane.js');

const ready = {
  platform: 'darwin' as NodeJS.Platform,
  osRelease: '25.2.0',
  env: {},
  stdinIsTTY: true,
  stdoutIsTTY: true,
};

describe('checkEnvironment', () => {
  it('accepts macOS 13 or later in a plain terminal', () => {
    expect(checkEnvironment(ready)).toEqual({ ok: true });
    expect(checkEnvironment({ ...ready, osRelease: '22.1.0' })).toEqual({ ok: true });
  });

  it.each([
    [{ platform: 'linux' as NodeJS.Platform }, 'macOS, not linux'],
    [{ osRelease: '21.6.0' }, 'macOS 13 or later'],
    [{ env: { TMUX: '/tmp/tmux-501/default,1,0' } }, 'tmux'],
    [{ stdinIsTTY: false }, 'must both be a terminal'],
    [{ stdoutIsTTY: false }, 'must both be a terminal'],
  ])('falls back to the browser for %o', (change, reason) => {
    const result = checkEnvironment({ ...ready, ...change });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toContain(reason);
  });

  it('checks the platform before anything else', () => {
    const result = checkEnvironment({
      ...ready,
      platform: 'win32',
      env: { TMUX: '1' },
      stdinIsTTY: false,
    });
    expect(result.ok ? '' : result.reason).toContain('win32');
  });

  it('explains a missing graphics reply', () => {
    expect(GRAPHICS_FAILURE).toEqual({
      ok: false,
      reason: 'the terminal did not answer a Kitty graphics query within 1 s',
    });
  });
});
