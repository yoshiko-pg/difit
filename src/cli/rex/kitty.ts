// Kitty graphics protocol encoders: https://sw.kovidgoyal.net/kitty/graphics-protocol/
import { deflateSync } from 'node:zlib';

const APC = '\x1b_G';
const ST = '\x1b\\';
/** The protocol's limit for the payload of one escape code. */
export const CHUNK_SIZE = 4096;

export interface UploadOptions {
  id: number;
  width: number;
  height: number;
  /** RGB888, `width * height * 3` bytes. */
  rgb: Buffer;
  /** zlib level; 1 is the fastest and still shrinks page screenshots several times. */
  level?: number;
}

/** Transmits an image without placing it (`a=t`), compressed (`o=z`), replies suppressed. */
export function uploadImage({ id, width, height, rgb, level = 1 }: UploadOptions): string {
  const payload = deflateSync(rgb, { level }).toString('base64');
  const parts: string[] = [];
  for (let offset = 0; offset < payload.length || offset === 0; offset += CHUNK_SIZE) {
    const chunk = payload.slice(offset, offset + CHUNK_SIZE);
    const more = offset + CHUNK_SIZE < payload.length ? 1 : 0;
    // Only the first chunk carries the image keys; later ones may carry just m and q.
    const keys =
      offset === 0 ? `a=t,f=24,o=z,i=${id},s=${width},v=${height},q=2,m=${more}` : `m=${more},q=2`;
    parts.push(`${APC}${keys};${chunk}${ST}`);
  }
  return parts.join('');
}

export interface PlaceOptions {
  id: number;
  placementId: number;
  /** 0-based cell row and column of the top left corner. */
  row: number;
  column: number;
}

/**
 * Moves the cursor and places the image there at its own pixel size, without moving the cursor
 * afterwards (`C=1`). No cell count is given: the terminal would then scale the image to fill
 * the cells, and a frame a pixel narrower than the pane would blur.
 */
export function placeImage({ id, placementId, row, column }: PlaceOptions): string {
  return `\x1b[${row + 1};${column + 1}H${APC}a=p,i=${id},p=${placementId},C=1,q=2${ST}`;
}

/** Removes one placement and keeps the image data for reuse. */
export function deletePlacement(id: number, placementId: number): string {
  return `${APC}a=d,d=i,i=${id},p=${placementId},q=2${ST}`;
}

/** Removes the image's placements and frees its data. */
export function deleteImage(id: number): string {
  return `${APC}a=d,d=I,i=${id},q=2${ST}`;
}

/** Removes every image placement in the pane and frees the data of all of them. */
export function deleteAllImages(): string {
  return `${APC}a=d,d=A,q=2${ST}`;
}

/** A 1x1 query that a terminal with graphics support answers with `OK` for this id. */
export function graphicsQuery(id: number): string {
  return `${APC}i=${id},s=1,v=1,a=q,t=d,f=24;AAAA${ST}`;
}

export const BEGIN_SYNC = '\x1b[?2026h';
export const END_SYNC = '\x1b[?2026l';
