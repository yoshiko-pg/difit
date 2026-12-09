// Pane geometry: what size the helper renders at, and at what page scale.

export interface Geometry {
  columns: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
}

/**
 * How the page is sized to the pane. `text` renders at the device scale and zooms the page so a
 * character of the diff font is one terminal cell wide. `width` shrinks the page scale until the
 * page is at least MIN_CSS_WIDTH wide, keeping difit's wide layout in a half-width split.
 */
export type FitMode = 'text' | 'width';

/**
 * Below about 1000 CSS pixels difit switches to its narrow layout. A half-width split on a
 * Retina screen is about 1444 pixels, only 722 CSS pixels at the device scale of 2.
 */
const MIN_CSS_WIDTH = 1000;
/** Text gets hard to read below this share of the device scale. */
const MIN_SCALE_RATIO = 0.6;

/** A Retina terminal reports cell heights in device pixels, twice a normal font's height. */
function deviceScale(cellHeight: number): number {
  return cellHeight >= 24 ? 2 : 1;
}

export interface HelperLayout {
  /** Frame size in pixels: the pane's text area, narrowed by less than a cell height. */
  width: number;
  height: number;
  /** Frame pixels per CSS pixel. */
  scale: number;
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/**
 * The frame size and page scale for a pane. With `width` the scale starts at the device scale
 * and drops until the page is at least MIN_CSS_WIDTH wide, but not below MIN_SCALE_RATIO of the
 * device scale. With `text` it stays at the device scale; page zoom sizes the text instead.
 *
 * It is then snapped to `cellHeight / m` for a whole number m, so a cell row is exactly m CSS
 * pixels, and the frame is narrowed until its width is also a whole number of CSS pixels. The
 * helper scales its snapshot by frame width / page width, so only then does a scroll by whole
 * rows move the image by whole rows with identical pixels, which lets the rows already in the
 * terminal be reused instead of uploaded again.
 */
export function helperLayout(geometry: Geometry, fit: FitMode): HelperLayout {
  const { columns, rows, cellWidth, cellHeight } = geometry;
  const fullWidth = columns * cellWidth;
  const height = rows * cellHeight;
  const device = deviceScale(cellHeight);
  const floor = device * MIN_SCALE_RATIO;
  const target =
    fit === 'text' ? device : Math.min(device, Math.max(floor, fullWidth / MIN_CSS_WIDTH));
  // Rounding the CSS row height up keeps the page at least as wide as targeted; at the scale
  // floor, rounding down keeps the scale at or above it instead.
  const rowsUp = Math.ceil(cellHeight / target - 1e-9);
  const cssPerRow =
    cellHeight / rowsUp >= floor ? rowsUp : Math.max(1, Math.floor(cellHeight / target));
  const scale = cellHeight / cssPerRow;
  // The page width must be a multiple of `step` for `width * scale` to be whole.
  const step = cssPerRow / gcd(cssPerRow, cellHeight);
  const cssWidth = Math.floor(fullWidth / scale / step) * step;
  if (cssWidth <= 0) {
    return { width: fullWidth, height, scale: target };
  }
  return { width: (cssWidth * cellHeight) / cssPerRow, height, scale };
}

/** The helper clamps page zoom to this range too; WebKit misbehaves far outside it. */
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 3;

/**
 * The page zoom at which one character of the diff font is one cell wide. A CSS pixel covers
 * `scale * zoom` frame pixels, so a character `advance` CSS pixels wide covers
 * `advance * scale * zoom` of them, which should equal `cellWidth`. Null when a measure is
 * missing or nonsensical.
 */
export function textZoom(cellWidth: number, scale: number, advance: number): number | null {
  if (!(cellWidth > 0) || !(scale > 0) || !(advance > 0)) return null;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cellWidth / scale / advance));
}

/** Wheel notches scroll this many cell rows. */
export const WHEEL_ROWS = 2;

export function sameGeometry(a: Geometry | null, b: Geometry | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.columns === b.columns &&
    a.rows === b.rows &&
    a.cellWidth === b.cellWidth &&
    a.cellHeight === b.cellHeight
  );
}

/** Rex's size for a pane it hasn't laid out yet: 80x24 cells of 8x16 px. */
export function isPlaceholder(geometry: Geometry | null): boolean {
  return (
    geometry !== null &&
    geometry.columns === 80 &&
    geometry.rows === 24 &&
    geometry.cellWidth === 8 &&
    geometry.cellHeight === 16
  );
}

/**
 * Collects size reports from SIGWINCH, mode 2048 and `CSI 16 t` replies. Each source knows only
 * part of the picture, so the latest of each is kept and combined.
 */
export class GeometryTracker {
  private columns = 0;
  private rows = 0;
  private cellWidth = 0;
  private cellHeight = 0;

  /** Columns and rows, as from `process.stdout` after SIGWINCH. */
  setCells(columns: number, rows: number): void {
    if (columns > 0) this.columns = columns;
    if (rows > 0) this.rows = rows;
  }

  setCellSize(widthPx: number, heightPx: number): void {
    if (widthPx > 0) this.cellWidth = Math.floor(widthPx);
    if (heightPx > 0) this.cellHeight = Math.floor(heightPx);
  }

  /** A mode 2048 report: cells and the text area in pixels. */
  setReport(columns: number, rows: number, widthPx: number, heightPx: number): void {
    this.setCells(columns, rows);
    if (columns > 0 && rows > 0 && widthPx > 0 && heightPx > 0) {
      this.setCellSize(widthPx / columns, heightPx / rows);
    }
  }

  current(): Geometry | null {
    if (!this.columns || !this.rows || !this.cellWidth || !this.cellHeight) return null;
    return {
      columns: this.columns,
      rows: this.rows,
      cellWidth: this.cellWidth,
      cellHeight: this.cellHeight,
    };
  }
}
