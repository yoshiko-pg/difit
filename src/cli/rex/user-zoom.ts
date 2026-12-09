// The zoom a person sets in a pane with the zoom chords, kept in difit's user settings so every
// later pane opens at it. It multiplies the zoom that fits the text to the terminal, so it still
// fits a terminal whose font size changes.
import {
  readUserConfig,
  updateUserClientSettings,
  type UserConfig,
} from '../../server/user-config.js';

/** The key under `client` in ~/.difit/config.json. */
export const USER_ZOOM_KEY = 'rexZoom';

/** Page zoom and the fitted zoom both stay within 0.5-3, so the helper accepts only 1/6-6. */
export const MIN_USER_ZOOM = 1 / 6;
export const MAX_USER_ZOOM = 6;

/** The stored zoom, or null when it is missing or out of range. */
export function parseUserZoom(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value >= MIN_USER_ZOOM && value <= MAX_USER_ZOOM ? value : null;
}

export async function loadUserZoom(
  read: () => Promise<UserConfig> = () => readUserConfig(),
): Promise<number | null> {
  return parseUserZoom((await read()).client[USER_ZOOM_KEY]);
}

/**
 * Saves `factor` for later panes; resolves to false when the file can't be written. Saves are
 * chained, so a burst of zoom chords can't finish out of order and leave an older zoom behind.
 */
export function createUserZoomSaver(
  update: (patch: Record<string, unknown>) => Promise<unknown> = (patch) =>
    updateUserClientSettings(patch),
): (factor: number) => Promise<boolean> {
  let last: Promise<unknown> = Promise.resolve();
  return (factor) => {
    const next = last.then(async () => {
      if (parseUserZoom(factor) === null) return false;
      try {
        await update({ [USER_ZOOM_KEY]: factor });
        return true;
      } catch {
        return false;
      }
    });
    last = next;
    return next;
  };
}
