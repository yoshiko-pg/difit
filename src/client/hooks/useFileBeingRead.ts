import { useEffect, useState, type RefObject } from 'react';

import { type DiffFile } from '../../types/diff';

/**
 * Finds the file being read in the diff scroll container: the topmost file on
 * screen that shows its diff. A collapsed file shows only its header, with
 * nothing to read, so it counts only when no file on screen shows its diff.
 *
 * Scroll positions snap to device pixels, so a section scrolled past the top
 * can leave a fraction of a pixel on screen; within 1px counts as past.
 */
function findFileBeingRead(
  container: HTMLElement,
  collapsedFiles: ReadonlySet<string>,
): string | null {
  const screen = container.getBoundingClientRect();
  let topmostCollapsed: string | null = null;
  for (const section of container.querySelectorAll<HTMLElement>('[data-file-path]')) {
    const { top, bottom } = section.getBoundingClientRect();
    if (bottom <= screen.top + 1) continue;
    if (top >= screen.bottom) break;
    const path = section.dataset.filePath ?? null;
    if (path && !collapsedFiles.has(path)) return path;
    topmostCollapsed ??= path;
  }
  return topmostCollapsed;
}

/** Tracks the file being read as the diff scrolls; see `findFileBeingRead`. */
export function useFileBeingRead(
  scrollContainerRef: RefObject<HTMLElement | null>,
  files: readonly DiffFile[] | undefined,
  collapsedFiles: ReadonlySet<string>,
): string | null {
  const [fileBeingRead, setFileBeingRead] = useState<string | null>(null);

  // `files` re-runs this effect: the container mounts with the first diff, and
  // every reload replaces the file sections inside it. `collapsedFiles` re-runs
  // it too: collapsing or expanding a file moves the files below it.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!files || !container) return;

    const update = () => setFileBeingRead(findFileBeingRead(container, collapsedFiles));

    update();
    container.addEventListener('scroll', update, { passive: true });
    return () => container.removeEventListener('scroll', update);
  }, [scrollContainerRef, files, collapsedFiles]);

  return fileBeingRead;
}
