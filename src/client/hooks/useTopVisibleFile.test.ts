import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { DiffFile } from '../../types/diff';

import { useTopVisibleFile } from './useTopVisibleFile';

const files: DiffFile[] = ['a.ts', 'b.ts', 'c.ts'].map((path) => ({
  path,
  status: 'modified',
  additions: 1,
  deletions: 1,
  chunks: [],
}));

function stubTop(element: HTMLElement, top: number) {
  element.getBoundingClientRect = () => ({ top }) as DOMRect;
}

// A diff container at viewport top 100 holding one section per file, whose
// tops sit at `sectionTops` in viewport coordinates.
function setup(sectionTops: number[]) {
  const container = document.createElement('main');
  stubTop(container, 100);
  const sections = files.map((file, index) => {
    const section = document.createElement('div');
    section.dataset.filePath = file.path;
    stubTop(section, sectionTops[index] ?? 0);
    container.appendChild(section);
    return section;
  });

  const { result } = renderHook(() => useTopVisibleFile({ current: container }, files));

  const scrollTo = (nextSectionTops: number[]) => {
    sections.forEach((section, index) => stubTop(section, nextSectionTops[index] ?? 0));
    act(() => {
      container.dispatchEvent(new Event('scroll'));
    });
  };

  return { result, scrollTo };
}

describe('useTopVisibleFile', () => {
  it('reports the last file whose section has reached the container top', () => {
    const { result } = setup([-500, 100, 400]);
    expect(result.current).toBe('b.ts');
  });

  it('counts a section resting a fraction of a pixel below the top as reached', () => {
    const { result } = setup([-500, 100.25, 400]);
    expect(result.current).toBe('b.ts');
  });

  it('keeps the file above while the gap before the next section is at the top', () => {
    const { result } = setup([-500, 120, 400]);
    expect(result.current).toBe('a.ts');
  });

  it('follows the scroll position', () => {
    const { result, scrollTo } = setup([100, 400, 900]);
    expect(result.current).toBe('a.ts');

    scrollTo([-700, -400, 100]);
    expect(result.current).toBe('c.ts');
  });
});
