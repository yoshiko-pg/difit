import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { DiffFile } from '../../types/diff';

import { useFileBeingRead } from './useFileBeingRead';

const files: DiffFile[] = ['a.ts', 'b.ts', 'c.ts'].map((path) => ({
  path,
  status: 'modified',
  additions: 1,
  deletions: 1,
  chunks: [],
}));

type Span = [top: number, bottom: number];
type Layout = { section: Span; header: Span | null };

// The diff container spans viewport 100–700; file headers are 50px tall.
const SCREEN: Span = [100, 700];
const HEADER = 50;

// An expanded file's header sticks to the top of the screen while the rest of
// its section scrolls under it, until the section's end pushes it off.
function expanded(top: number, bottom: number): Layout {
  const headerTop = Math.min(Math.max(top, SCREEN[0]), bottom - HEADER);
  return { section: [top, bottom], header: [headerTop, headerTop + HEADER] };
}

// A collapsed file is only its header
function collapsed(top: number): Layout {
  return { section: [top, top + HEADER], header: [top, top + HEADER] };
}

// A file section waiting to render has no header yet
function placeholder(top: number, bottom: number): Layout {
  return { section: [top, bottom], header: null };
}

function stubSpan(element: Element, [top, bottom]: Span) {
  element.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
}

function setup(layouts: Layout[], collapsedFiles: ReadonlySet<string> = new Set()) {
  const container = document.createElement('main');
  stubSpan(container, SCREEN);
  const sections = files.map((file, index) => {
    const section = document.createElement('div');
    section.dataset.filePath = file.path;
    if (layouts[index]?.header) {
      const header = document.createElement('div');
      header.setAttribute('data-file-header', '');
      section.appendChild(header);
    }
    container.appendChild(section);
    return section;
  });
  const layout = (nextLayouts: Layout[]) =>
    sections.forEach((section, index) => {
      const { section: sectionSpan, header } = nextLayouts[index] ?? placeholder(0, 0);
      stubSpan(section, sectionSpan);
      const headerElement = section.querySelector('[data-file-header]');
      if (headerElement && header) stubSpan(headerElement, header);
    });
  layout(layouts);

  const ref = { current: container };
  const { result, rerender } = renderHook(
    ({ collapsed }) => useFileBeingRead(ref, files, collapsed),
    { initialProps: { collapsed: collapsedFiles } },
  );

  const scrollTo = (nextLayouts: Layout[]) => {
    layout(nextLayouts);
    act(() => {
      container.dispatchEvent(new Event('scroll'));
    });
  };

  return { result, layout, rerender, scrollTo };
}

describe('useFileBeingRead', () => {
  it('reports the topmost file with part of its diff on screen', () => {
    const { result } = setup([expanded(-500, 76), expanded(-100, 400), expanded(424, 1000)]);
    expect(result.current).toBe('b.ts');
  });

  it('skips a file whose header is being pushed off the top by the next one', () => {
    const { result } = setup([expanded(-400, 130), expanded(154, 800), expanded(824, 1400)]);
    expect(result.current).toBe('b.ts');
  });

  it('skips a file with less than a pixel of its diff on screen', () => {
    const { result } = setup([expanded(-500, 150.5), expanded(174.5, 800), expanded(824, 1400)]);
    expect(result.current).toBe('b.ts');
  });

  it('gives the gap between two files to the file below', () => {
    const { result } = setup([expanded(-500, 90), expanded(114, 700), expanded(724, 1300)]);
    expect(result.current).toBe('b.ts');
  });

  it('skips collapsed files, which are only a header', () => {
    const { result } = setup([collapsed(60), collapsed(134), expanded(208, 900)]);
    expect(result.current).toBe('c.ts');
  });

  it('falls back to the topmost file on screen when none shows its diff', () => {
    const { result } = setup([collapsed(110), collapsed(184), expanded(800, 1400)]);
    expect(result.current).toBe('a.ts');
  });

  it('counts a file that has not rendered yet as all diff', () => {
    const { result } = setup([collapsed(60), placeholder(134, 900), expanded(924, 1500)]);
    expect(result.current).toBe('b.ts');
  });

  it('moves on when the file being read collapses', () => {
    const { result, layout, rerender } = setup([
      expanded(100, 600),
      expanded(624, 1200),
      expanded(1224, 1800),
    ]);
    expect(result.current).toBe('a.ts');

    layout([collapsed(100), expanded(174, 750), expanded(774, 1350)]);
    rerender({ collapsed: new Set(['a.ts']) });
    expect(result.current).toBe('b.ts');
  });

  it('follows the scroll position', () => {
    const { result, scrollTo } = setup([
      expanded(100, 600),
      expanded(624, 1200),
      expanded(1224, 1800),
    ]);
    expect(result.current).toBe('a.ts');

    scrollTo([expanded(-1024, -524), expanded(-500, 76), expanded(100, 676)]);
    expect(result.current).toBe('c.ts');
  });
});
