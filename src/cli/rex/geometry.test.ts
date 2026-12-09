import { describe, expect, it } from 'vitest';

import {
  GeometryTracker,
  MAX_ZOOM,
  MIN_ZOOM,
  helperLayout,
  isPlaceholder,
  sameGeometry,
  textZoom,
} from './geometry.js';

describe('helperLayout with fit width', () => {
  it('keeps a half-width Retina split at least 1000 CSS pixels wide with whole-pixel rows', () => {
    // Measured in Rex: 76 columns of 19x37 pixel cells.
    const layout = helperLayout({ columns: 76, rows: 48, cellWidth: 19, cellHeight: 37 }, 'width');
    expect(layout.scale).toBeCloseTo(37 / 26, 10);
    expect(layout.width).toBe(1443);
    expect(layout.height).toBe(1776);
    expect(layout.width / layout.scale).toBeCloseTo(1014, 6);
    expect(layout.width / layout.scale).toBeGreaterThanOrEqual(1000);
  });

  it('stays near the device scale when the pane is wide', () => {
    const layout = helperLayout({ columns: 155, rows: 48, cellWidth: 19, cellHeight: 37 }, 'width');
    expect(layout.scale).toBeCloseTo(37 / 19, 10);
    expect(layout.width / layout.scale).toBeCloseTo(1501, 6);
    expect(155 * 19 - layout.width).toBeLessThan(37);
  });

  it('does not go below 60% of the device scale in a narrow pane', () => {
    const layout = helperLayout({ columns: 30, rows: 20, cellWidth: 19, cellHeight: 37 }, 'width');
    expect(layout.scale).toBeGreaterThanOrEqual(1.2);
    expect(layout.width / layout.scale).toBeLessThan(1000);
  });

  it('uses scale 1 terminals as they are', () => {
    const layout = helperLayout({ columns: 200, rows: 50, cellWidth: 8, cellHeight: 16 }, 'width');
    expect(layout.scale).toBe(1);
    expect(layout.width).toBe(1600);
  });
});

describe('helperLayout in either fit', () => {
  it('makes every whole cell row a whole number of CSS pixels', () => {
    for (const fit of ['text', 'width'] as const) {
      for (const cellHeight of [16, 24, 30, 37, 41]) {
        for (const columns of [40, 76, 120, 200]) {
          const { scale, width } = helperLayout(
            { columns, rows: 30, cellWidth: 19, cellHeight },
            fit,
          );
          const cssPerRow = cellHeight / scale;
          expect(Math.abs(cssPerRow - Math.round(cssPerRow))).toBeLessThan(1e-9);
          expect(width).toBeLessThanOrEqual(columns * 19);
          expect(Math.abs(width / scale - Math.round(width / scale))).toBeLessThan(1e-6);
        }
      }
    }
  });
});

describe('helperLayout with fit text', () => {
  it('renders a half-width Retina split at the device scale, snapped to whole-pixel rows', () => {
    const layout = helperLayout({ columns: 76, rows: 48, cellWidth: 19, cellHeight: 37 }, 'text');
    expect(layout.scale).toBeCloseTo(37 / 19, 10);
    expect(layout.height).toBe(1776);
    expect(
      Math.abs(layout.width / layout.scale - Math.round(layout.width / layout.scale)),
    ).toBeLessThan(1e-6);
    expect(76 * 19 - layout.width).toBeLessThan(37);
  });

  it('keeps scale 1 on a scale 1 terminal', () => {
    const layout = helperLayout({ columns: 80, rows: 24, cellWidth: 8, cellHeight: 16 }, 'text');
    expect(layout.scale).toBe(1);
    expect(layout.width).toBe(640);
  });
});

describe('textZoom', () => {
  it('makes one character of the diff font exactly one cell wide', () => {
    const scale = 37 / 19;
    // SF Mono at 12.25 px, measured in difit's diff table.
    const advance = 7.3828125;
    const zoom = textZoom(19, scale, advance);
    expect(zoom).not.toBeNull();
    expect(advance * (zoom ?? 0) * scale).toBeCloseTo(19, 9);
  });

  it('is 1 when the font already matches the cell at this scale', () => {
    expect(textZoom(16, 2, 8)).toBe(1);
  });

  it('clamps to the zoom range the helper accepts', () => {
    expect(textZoom(100, 1, 7)).toBe(MAX_ZOOM);
    expect(textZoom(2, 2, 7)).toBe(MIN_ZOOM);
  });

  it('refuses missing or nonsensical measures', () => {
    expect(textZoom(19, 2, 0)).toBeNull();
    expect(textZoom(19, 0, 7)).toBeNull();
    expect(textZoom(0, 2, 7)).toBeNull();
    expect(textZoom(19, 2, Number.NaN)).toBeNull();
  });
});

describe('GeometryTracker', () => {
  it('needs both a cell count and a cell size', () => {
    const tracker = new GeometryTracker();
    tracker.setCells(80, 24);
    expect(tracker.current()).toBeNull();
    tracker.setCellSize(8, 16);
    expect(tracker.current()).toEqual({ columns: 80, rows: 24, cellWidth: 8, cellHeight: 16 });
  });

  it('derives the cell size from in-band resize reports', () => {
    const tracker = new GeometryTracker();
    tracker.setReport(76, 48, 1444, 1776);
    expect(tracker.current()).toEqual({ columns: 76, rows: 48, cellWidth: 19, cellHeight: 37 });
  });

  it("recognises Rex's placeholder size", () => {
    expect(isPlaceholder({ columns: 80, rows: 24, cellWidth: 8, cellHeight: 16 })).toBe(true);
    expect(isPlaceholder({ columns: 80, rows: 24, cellWidth: 19, cellHeight: 37 })).toBe(false);
    expect(isPlaceholder(null)).toBe(false);
  });

  it('compares geometries', () => {
    const a = { columns: 1, rows: 2, cellWidth: 3, cellHeight: 4 };
    expect(sameGeometry(a, { ...a })).toBe(true);
    expect(sameGeometry(a, { ...a, rows: 3 })).toBe(false);
    expect(sameGeometry(null, a)).toBe(false);
  });
});
