import { randomBytes } from 'node:crypto';
import { inflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import {
  CHUNK_SIZE,
  deleteAllImages,
  deleteImage,
  deletePlacement,
  graphicsQuery,
  placeImage,
  uploadImage,
} from './kitty.js';

/** Splits a string of APC escape codes into [keys, payload] pairs. */
function commands(output: string): [string, string][] {
  return [...output.matchAll(/\x1b_G([^;\x1b]*)(?:;([^\x1b]*))?\x1b\\/g)].map((match) => [
    match[1] ?? '',
    match[2] ?? '',
  ]);
}

describe('uploadImage', () => {
  it('sends a small image in one compressed chunk', () => {
    const rgb = Buffer.alloc(4 * 2 * 3, 0x80);
    const parts = commands(uploadImage({ id: 7, width: 4, height: 2, rgb }));
    expect(parts).toHaveLength(1);
    const [keys, payload] = parts[0] ?? ['', ''];
    expect(keys).toBe('a=t,f=24,o=z,i=7,s=4,v=2,q=2,m=0');
    expect(inflateSync(Buffer.from(payload, 'base64')).equals(rgb)).toBe(true);
  });

  it('splits large payloads into 4096-byte chunks that only carry m and q after the first', () => {
    // Random bytes don't compress, so the payload spans several chunks.
    const rgb = randomBytes(100 * 40 * 3);
    const parts = commands(uploadImage({ id: 9, width: 100, height: 40, rgb }));
    expect(parts.length).toBeGreaterThan(2);
    parts.forEach(([keys, payload], index) => {
      const last = index === parts.length - 1;
      if (index === 0) expect(keys).toMatch(/^a=t,f=24,o=z,i=9,s=100,v=40,q=2,m=1$/);
      else expect(keys).toBe(`m=${last ? 0 : 1},q=2`);
      if (!last) expect(payload.length).toBe(CHUNK_SIZE);
      else expect(payload.length).toBeLessThanOrEqual(CHUNK_SIZE);
    });
    const joined = parts.map(([, payload]) => payload).join('');
    expect(inflateSync(Buffer.from(joined, 'base64')).equals(rgb)).toBe(true);
  });
});

describe('placement and deletion', () => {
  it('places at a 1-based cursor position without moving the cursor', () => {
    expect(placeImage({ id: 3, placementId: 5, row: 4, column: 0 })).toBe(
      '\x1b[5;1H\x1b_Ga=p,i=3,p=5,C=1,q=2\x1b\\',
    );
  });

  it('deletes placements, images and everything', () => {
    expect(deletePlacement(3, 5)).toBe('\x1b_Ga=d,d=i,i=3,p=5,q=2\x1b\\');
    expect(deleteImage(3)).toBe('\x1b_Ga=d,d=I,i=3,q=2\x1b\\');
    expect(deleteAllImages()).toBe('\x1b_Ga=d,d=A,q=2\x1b\\');
  });

  it('queries support with a 1x1 image', () => {
    expect(graphicsQuery(31)).toBe('\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\');
  });
});
