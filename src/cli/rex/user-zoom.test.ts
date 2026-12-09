import { describe, expect, it, vi } from 'vitest';

import {
  MAX_USER_ZOOM,
  MIN_USER_ZOOM,
  USER_ZOOM_KEY,
  createUserZoomSaver,
  loadUserZoom,
  parseUserZoom,
} from './user-zoom.js';

describe('parseUserZoom', () => {
  it('accepts a zoom in range', () => {
    expect(parseUserZoom(0.826)).toBe(0.826);
    expect(parseUserZoom(MIN_USER_ZOOM)).toBe(MIN_USER_ZOOM);
    expect(parseUserZoom(MAX_USER_ZOOM)).toBe(MAX_USER_ZOOM);
  });

  it('rejects anything else', () => {
    expect(parseUserZoom(undefined)).toBeNull();
    expect(parseUserZoom('0.9')).toBeNull();
    expect(parseUserZoom(0)).toBeNull();
    expect(parseUserZoom(MAX_USER_ZOOM + 1)).toBeNull();
    expect(parseUserZoom(Number.NaN)).toBeNull();
  });
});

describe('loadUserZoom', () => {
  it('reads the zoom from the user settings', async () => {
    const read = () => Promise.resolve({ version: 1 as const, client: { [USER_ZOOM_KEY]: 0.9 } });
    expect(await loadUserZoom(read)).toBe(0.9);
  });

  it('gives null when none is stored', async () => {
    expect(
      await loadUserZoom(() => Promise.resolve({ version: 1 as const, client: {} })),
    ).toBeNull();
  });
});

describe('createUserZoomSaver', () => {
  it('stores the zoom under its key', async () => {
    const update = vi.fn(() => Promise.resolve());
    expect(await createUserZoomSaver(update)(0.9)).toBe(true);
    expect(update).toHaveBeenCalledWith({ [USER_ZOOM_KEY]: 0.9 });
  });

  it('saves a burst in order, so the last zoom wins', async () => {
    const written: number[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const update = vi.fn(async (patch: Record<string, unknown>) => {
      if (written.length === 0) await gate;
      written.push(patch[USER_ZOOM_KEY] as number);
    });
    const save = createUserZoomSaver(update);
    const first = save(1.1);
    const second = save(1.21);
    release();
    await Promise.all([first, second]);
    expect(written).toEqual([1.1, 1.21]);
  });

  it('reports a failed write without throwing', async () => {
    const save = createUserZoomSaver(() => Promise.reject(new Error('read-only')));
    expect(await save(0.9)).toBe(false);
    expect(await save(1)).toBe(false);
  });

  it('skips a zoom out of range', async () => {
    const update = vi.fn(() => Promise.resolve());
    expect(await createUserZoomSaver(update)(100)).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });
});
