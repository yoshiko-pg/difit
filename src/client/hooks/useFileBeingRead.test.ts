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

function stubSpan(element: HTMLElement, [top, bottom]: Span) {
  element.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
}

// A diff container spanning viewport 100–700, holding one section per file
// laid out at `spans` in viewport coordinates.
function setup(spans: Span[], collapsedFiles: ReadonlySet<string> = new Set()) {
  const container = document.createElement('main');
  stubSpan(container, [100, 700]);
  const sections = files.map((file) => {
    const section = document.createElement('div');
    section.dataset.filePath = file.path;
    container.appendChild(section);
    return section;
  });
  const layout = (nextSpans: Span[]) =>
    sections.forEach((section, index) => stubSpan(section, nextSpans[index] ?? [0, 0]));
  layout(spans);

  const ref = { current: container };
  const { result, rerender } = renderHook(
    ({ collapsed }) => useFileBeingRead(ref, files, collapsed),
    { initialProps: { collapsed: collapsedFiles } },
  );

  const scrollTo = (nextSpans: Span[]) => {
    layout(nextSpans);
    act(() => {
      container.dispatchEvent(new Event('scroll'));
    });
  };

  return { result, layout, rerender, scrollTo };
}

describe('useFileBeingRead', () => {
  it('reports the topmost file on screen', () => {
    const { result } = setup([
      [-500, 50],
      [74, 400],
      [424, 1000],
    ]);
    expect(result.current).toBe('b.ts');
  });

  it('skips a file that has left less than a pixel on screen', () => {
    const { result } = setup([
      [-500, 100.5],
      [124.5, 600],
      [624.5, 1200],
    ]);
    expect(result.current).toBe('b.ts');
  });

  it('gives the gap between two files to the file below', () => {
    const { result } = setup([
      [-500, 90],
      [114, 600],
      [624, 1200],
    ]);
    expect(result.current).toBe('b.ts');
  });

  it('skips collapsed files, which show no diff to read', () => {
    const { result } = setup(
      [
        [60, 116],
        [140, 196],
        [220, 900],
      ],
      new Set(['a.ts', 'b.ts']),
    );
    expect(result.current).toBe('c.ts');
  });

  it('falls back to the topmost collapsed file when no file on screen shows its diff', () => {
    const { result } = setup(
      [
        [110, 166],
        [190, 246],
        [800, 1400],
      ],
      new Set(['a.ts', 'b.ts']),
    );
    expect(result.current).toBe('a.ts');
  });

  it('moves on when the file being read collapses', () => {
    const { result, layout, rerender } = setup([
      [100, 600],
      [624, 1200],
      [1224, 1800],
    ]);
    expect(result.current).toBe('a.ts');

    layout([
      [100, 156],
      [180, 756],
      [780, 1356],
    ]);
    rerender({ collapsed: new Set(['a.ts']) });
    expect(result.current).toBe('b.ts');
  });

  it('follows the scroll position', () => {
    const { result, scrollTo } = setup([
      [100, 600],
      [624, 1200],
      [1224, 1800],
    ]);
    expect(result.current).toBe('a.ts');

    scrollTo([
      [-1024, -524],
      [-500, 76],
      [100, 676],
    ]);
    expect(result.current).toBe('c.ts');
  });
});
