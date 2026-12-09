import { describe, expect, it } from 'vitest';

import { RowRenderer, type RgbFrame } from './rows.js';

const WIDTH = 4;
const CELL = 2;

/** A frame whose cell rows are filled with the given byte values, top to bottom. */
function frame(rows: number[]): RgbFrame {
  const rowBytes = WIDTH * CELL * 3;
  const rgb = Buffer.alloc(rows.length * rowBytes);
  rows.forEach((value, index) => rgb.fill(value, index * rowBytes, (index + 1) * rowBytes));
  return { width: WIDTH, height: rows.length * CELL, rgb };
}

function count(output: string, pattern: RegExp): number {
  return output.match(new RegExp(pattern, 'g'))?.length ?? 0;
}

describe('RowRenderer', () => {
  it('uploads every row of the first frame inside a synchronized update', () => {
    const renderer = new RowRenderer({ cellHeight: CELL });
    const result = renderer.draw(frame([1, 2, 3]));
    expect(result).toMatchObject({ rows: 3, uploaded: 3, reused: 0, unchanged: 0 });
    expect(result.output.startsWith('\x1b[?2026h')).toBe(true);
    expect(result.output.endsWith('\x1b[?2026l')).toBe(true);
    expect(count(result.output, /a=t,/)).toBe(3);
    expect(count(result.output, /a=p,/)).toBe(3);
  });

  it('uploads identical rows once and places the image on each', () => {
    const result = new RowRenderer({ cellHeight: CELL }).draw(frame([5, 5, 5]));
    expect(result).toMatchObject({ uploaded: 1, reused: 2 });
    expect(count(result.output, /a=p,i=1,/)).toBe(3);
  });

  it('touches only the rows that changed', () => {
    const renderer = new RowRenderer({ cellHeight: CELL });
    renderer.draw(frame([1, 2, 3]));
    const result = renderer.draw(frame([1, 9, 3]));
    expect(result).toMatchObject({ uploaded: 1, reused: 0, unchanged: 2, freed: 1 });
    expect(result.output).toContain('a=p,i=4,p=2,');
    expect(result.output).toContain('a=d,d=i,i=2,p=2,');
    expect(result.output).toContain('a=d,d=I,i=2,');
  });

  it('reuses uploaded rows when the content scrolls by whole rows', () => {
    const renderer = new RowRenderer({ cellHeight: CELL });
    renderer.draw(frame([1, 2, 3, 4]));
    const result = renderer.draw(frame([3, 4, 5, 6]));
    expect(result).toMatchObject({ uploaded: 2, reused: 2, unchanged: 0, freed: 2 });
    expect(count(result.output, /a=t,/)).toBe(2);
  });

  it('starts over when the frame size changes', () => {
    const renderer = new RowRenderer({ cellHeight: CELL });
    renderer.draw(frame([1, 2]));
    const result = renderer.draw(frame([1, 2, 3]));
    expect(result.output).toContain('a=d,d=A,');
    expect(result).toMatchObject({ uploaded: 3, unchanged: 0 });
  });

  it('keeps reserved bottom rows free of images and restores them afterwards', () => {
    const renderer = new RowRenderer({ cellHeight: CELL });
    renderer.draw(frame([1, 2, 3]));
    const reserved = renderer.draw(frame([1, 2, 3]), 1);
    expect(reserved.output).toContain('a=d,d=i,i=3,p=3,');
    expect(reserved).toMatchObject({ unchanged: 2, freed: 1 });
    const restored = renderer.draw(frame([1, 2, 3]));
    expect(restored).toMatchObject({ uploaded: 1, unchanged: 2 });
    expect(restored.output).toContain('p=3,');
  });

  it('handles a last row shorter than a cell', () => {
    const rgb = Buffer.alloc(WIDTH * 3 * 3, 1);
    const result = new RowRenderer({ cellHeight: CELL }).draw({ width: WIDTH, height: 3, rgb });
    expect(result.rows).toBe(2);
    expect(result.output).toContain(`s=${WIDTH},v=1,`);
  });

  it('rejects a cell height that is not a positive integer', () => {
    expect(() => new RowRenderer({ cellHeight: 0 })).toThrow(RangeError);
  });
});
