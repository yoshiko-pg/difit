// Draws helper frames as one Kitty image per terminal cell row, so a frame that changes a few
// rows (a hover, a caret) uploads only those rows, and a scroll by whole rows reuses the rows
// already in the terminal.
import { createHash } from 'node:crypto';

import {
  BEGIN_SYNC,
  END_SYNC,
  deleteAllImages,
  deleteImage,
  deletePlacement,
  placeImage,
  uploadImage,
} from './kitty.js';

export interface RgbFrame {
  width: number;
  height: number;
  rgb: Buffer;
}

export interface DrawResult {
  /** Everything to write to the terminal, wrapped in a synchronized update. */
  output: string;
  rows: number;
  uploaded: number;
  reused: number;
  unchanged: number;
  freed: number;
}

export interface RowRendererOptions {
  cellHeight: number;
  /** First image id; ids count up from it. */
  firstId?: number;
  level?: number;
}

/** Image ids are 32-bit; 0 means "unset" to the terminal. */
const MAX_ID = 0xffffffff;

export class RowRenderer {
  private readonly cellHeight: number;
  private readonly level: number;
  private nextId: number;
  private width = 0;
  private height = 0;
  private previous: Buffer | null = null;
  /** Image id placed on each row, or undefined. */
  private placed: (number | undefined)[] = [];
  private rowHashes: (string | undefined)[] = [];
  /** Uploaded images by content hash. */
  private images = new Map<string, number>();

  constructor({ cellHeight, firstId = 1, level = 1 }: RowRendererOptions) {
    if (!Number.isInteger(cellHeight) || cellHeight < 1) {
      throw new RangeError(`cellHeight must be a positive integer, got ${cellHeight}`);
    }
    this.cellHeight = cellHeight;
    this.level = level;
    this.nextId = firstId;
  }

  /**
   * Draws `frame`, leaving the bottom `reservedRows` rows free of images so text can be shown
   * there. A frame of another size than the last starts over.
   */
  draw(frame: RgbFrame, reservedRows = 0): DrawResult {
    const parts: string[] = [BEGIN_SYNC];
    if (frame.width !== this.width || frame.height !== this.height) {
      parts.push(this.forget());
      this.width = frame.width;
      this.height = frame.height;
    }
    const rowCount = Math.ceil(frame.height / this.cellHeight);
    const rowBytes = frame.width * 3;
    const result = { uploaded: 0, reused: 0, unchanged: 0, freed: 0 };

    for (let row = 0; row < rowCount; row++) {
      const placementId = row + 1;
      const current = this.placed[row];
      if (row >= rowCount - reservedRows) {
        if (current !== undefined) parts.push(deletePlacement(current, placementId));
        this.placed[row] = undefined;
        this.rowHashes[row] = undefined;
        continue;
      }
      const top = row * this.cellHeight;
      const bottom = Math.min(frame.height, top + this.cellHeight);
      const slice = frame.rgb.subarray(top * rowBytes, bottom * rowBytes);
      if (
        current !== undefined &&
        this.previous?.subarray(top * rowBytes, bottom * rowBytes).equals(slice)
      ) {
        result.unchanged++;
        continue;
      }
      const hash = `${frame.width}x${bottom - top}:${createHash('sha1').update(slice).digest('hex')}`;
      if (current !== undefined && this.rowHashes[row] === hash) {
        result.unchanged++;
        continue;
      }
      let id = this.images.get(hash);
      if (id === undefined) {
        id = this.allocateId();
        parts.push(
          uploadImage({
            id,
            width: frame.width,
            height: bottom - top,
            rgb: slice,
            level: this.level,
          }),
        );
        this.images.set(hash, id);
        result.uploaded++;
      } else {
        result.reused++;
      }
      // Placed before the old one goes, so the row is never empty mid-update.
      parts.push(placeImage({ id, placementId, row, column: 0 }));
      if (current !== undefined && current !== id)
        parts.push(deletePlacement(current, placementId));
      this.placed[row] = id;
      this.rowHashes[row] = hash;
    }
    this.placed.length = rowCount;
    this.rowHashes.length = rowCount;

    const inUse = new Set(this.placed);
    for (const [hash, id] of this.images) {
      if (inUse.has(id)) continue;
      parts.push(deleteImage(id));
      this.images.delete(hash);
      result.freed++;
    }
    this.previous = frame.rgb;
    parts.push(END_SYNC);
    return { output: parts.join(''), rows: rowCount, ...result };
  }

  /** Drops every image and all state; returns what to write to the terminal. */
  reset(): string {
    return this.forget();
  }

  private forget(): string {
    this.previous = null;
    this.placed = [];
    this.rowHashes = [];
    this.images.clear();
    this.width = 0;
    this.height = 0;
    return deleteAllImages();
  }

  private allocateId(): number {
    const id = this.nextId;
    this.nextId = this.nextId >= MAX_ID ? 1 : this.nextId + 1;
    return id;
  }
}
