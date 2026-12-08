import { useEffect, useState, type RefObject } from 'react';

import { type DiffFile } from '../../types/diff';

/**
 * Finds the file being read in the diff scroll container: the topmost file
 * with part of its diff on screen. A file's diff is what lies below its header,
 * so a collapsed file, which is only a header, doesn't count, and neither does
 * a file whose diff has scrolled away while the next file pushes its pinned
 * header off the top. When no file on screen shows its diff, the topmost
 * file on screen counts.
 *
 * Scroll positions snap to device pixels, so less than a pixel on screen
 * counts as off screen.
 */
function findFileBeingRead(container: HTMLElement): string | null {
  const screen = container.getBoundingClientRect();
  let topmostOnScreen: string | null = null;
  for (const section of container.querySelectorAll<HTMLElement>('[data-file-path]')) {
    const { top, bottom } = section.getBoundingClientRect();
    if (bottom <= screen.top + 1) continue;
    if (top >= screen.bottom) break;
    const path = section.dataset.filePath ?? null;
    // A section that hasn't rendered yet has no header: all of it stands for its diff
    const diffTop =
      section.querySelector('[data-file-header]')?.getBoundingClientRect().bottom ?? top;
    if (Math.min(bottom, screen.bottom) > Math.max(diffTop, screen.top) + 1) return path;
    topmostOnScreen ??= path;
  }
  return topmostOnScreen;
}

/** Tracks the file being read as the diff scrolls; see `findFileBeingRead`. */
export function useFileBeingRead(
  scrollContainerRef: RefObject<HTMLElement | null>,
  files: readonly DiffFile[] | undefined,
  collapsedFiles: ReadonlySet<string>,
): string | null {
  const [fileBeingRead, setFileBeingRead] = useState<string | null>(null);

  // Besides scrolling, the file being read changes when the file sections move
  // without a scroll, which re-runs this effect: `files` changes on every
  // reload, which replaces the sections (the first one mounts the container),
  // and `collapsedFiles` whenever a file collapses or expands, which moves the
  // files below it.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!files || !container) return;

    const update = () => setFileBeingRead(findFileBeingRead(container));

    update();
    container.addEventListener('scroll', update, { passive: true });
    return () => container.removeEventListener('scroll', update);
  }, [scrollContainerRef, files, collapsedFiles]);

  return fileBeingRead;
}
