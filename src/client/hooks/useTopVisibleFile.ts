import { useEffect, useState, type RefObject } from 'react';

import { type DiffFile } from '../../types/diff';

/**
 * Tracks the file at the top of the diff scroll container: the last file
 * section whose top edge has reached the container's top edge, i.e. the file
 * whose sticky header is pinned there. The gap between two sections belongs
 * to the file above it.
 *
 * Scroll positions snap to device pixels, so a section scrolled to the top
 * can rest a fraction of a pixel below it; within 1px counts as reached.
 */
export function useTopVisibleFile(
  scrollContainerRef: RefObject<HTMLElement | null>,
  files: readonly DiffFile[] | undefined,
): string | null {
  const [topVisibleFilePath, setTopVisibleFilePath] = useState<string | null>(null);

  // `files` re-runs this effect: the container mounts with the first diff,
  // and every reload replaces the file sections inside it.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!files || !container) return;

    const update = () => {
      const containerTop = container.getBoundingClientRect().top;
      let path: string | null = null;
      for (const section of container.querySelectorAll<HTMLElement>('[data-file-path]')) {
        if (section.getBoundingClientRect().top > containerTop + 1) break;
        path = section.dataset.filePath ?? null;
      }
      setTopVisibleFilePath(path);
    };

    update();
    container.addEventListener('scroll', update, { passive: true });
    return () => container.removeEventListener('scroll', update);
  }, [scrollContainerRef, files]);

  return topVisibleFilePath;
}
