// The stdin/stdout protocol of the Swift helper in native/rex-webview (protocol 1).
// stdout: a kind byte, a u32 LE body length, then the body. `J` is one JSON event, `F` one frame
// (u32 LE seq, width, height, then RGB888 rows top-down). stdin: one JSON op per line.
//
// Added within protocol 1, so either side may predate them (an older helper logs the ops as
// unknown and never answers, and the pane then keeps zoom 1):
// - op `measure` -> event `metrics`: the diff code font's advance (width of one character) and
//   line height in CSS pixels, and the page zoom in effect when measured.
// - op `zoom {factor}`: the page zoom that fits the text to the pane, clamped to 0.5-3. The
//   helper multiplies it by the zoom the person set with the zoom chords; Cmd+0 resets theirs.
// - event `user_zoom {factor}`: the person changed their zoom with the zoom chords. The pane
//   stores it and passes it to the next helper as `DIFIT_REX_USER_ZOOM`.

export const HELPER_PROTOCOL = 1;

export type Modifier = 'shift' | 'ctrl' | 'alt' | 'cmd';
export type MouseButton = 'left' | 'right' | 'middle';
type MouseAction = 'down' | 'up' | 'move' | 'drag';

export type HelperOp =
  | { op: 'resize'; width: number; height: number; scale: number }
  | {
      op: 'mouse';
      action: MouseAction;
      button: MouseButton;
      x: number;
      y: number;
      mods: Modifier[];
    }
  | { op: 'scroll'; x: number; y: number; dx: number; dy: number; mods: Modifier[] }
  | { op: 'key'; key: string; text: string; mods: Modifier[] }
  | { op: 'text'; text: string }
  | { op: 'focus'; focused: boolean }
  | { op: 'ack'; seq: number }
  | { op: 'dialog'; id: number; ok: boolean; text?: string }
  | { op: 'select'; id: number; index: number }
  | { op: 'measure' }
  | { op: 'zoom'; factor: number }
  | { op: 'close' };

export type DialogKind = 'alert' | 'confirm' | 'prompt';

export type HelperEvent =
  | { event: 'ready'; protocol: number }
  | { event: 'loaded'; url: string }
  | { event: 'title'; title: string }
  | { event: 'dialog'; id: number; kind: DialogKind; message: string; default?: string }
  | { event: 'select'; id: number; options: string[]; selected: number }
  | { event: 'clipboard'; text: string }
  | {
      event: 'metrics';
      advance: number;
      lineHeight: number;
      zoom: number;
      /** `diff` when measured on difit's diff table, `probe` on a stand-in with its classes. */
      source: string;
    }
  | { event: 'user_zoom'; factor: number }
  | { event: 'failed'; message: string }
  | { event: 'closed' }
  | { event: 'unknown'; raw: string };

export interface HelperFrame {
  seq: number;
  width: number;
  height: number;
  /** RGB888, `width * height * 3` bytes, rows top-down. */
  rgb: Buffer;
}

export type HelperMessage =
  | { type: 'event'; event: HelperEvent }
  | { type: 'frame'; frame: HelperFrame };

export function encodeOp(op: HelperOp): string {
  return `${JSON.stringify(op)}\n`;
}

const HEADER_BYTES = 5;
const FRAME_HEADER_BYTES = 12;

/**
 * Splits the helper's stdout into messages. Bodies are copied once into a buffer of their final
 * size, because frames are megabytes and arrive in 64 KiB reads: concatenating on every read
 * would be quadratic.
 */
export class HelperStreamDecoder {
  private header = Buffer.alloc(HEADER_BYTES);
  private headerFilled = 0;
  private body: Buffer | null = null;
  private bodyFilled = 0;
  private kind = 0;

  push(chunk: Buffer): HelperMessage[] {
    const messages: HelperMessage[] = [];
    let offset = 0;
    while (offset < chunk.length) {
      if (this.body === null) {
        const take = Math.min(HEADER_BYTES - this.headerFilled, chunk.length - offset);
        chunk.copy(this.header, this.headerFilled, offset, offset + take);
        this.headerFilled += take;
        offset += take;
        if (this.headerFilled < HEADER_BYTES) break;
        this.kind = this.header[0] ?? 0;
        this.body = Buffer.allocUnsafe(this.header.readUInt32LE(1));
        this.bodyFilled = 0;
      }
      const take = Math.min(this.body.length - this.bodyFilled, chunk.length - offset);
      chunk.copy(this.body, this.bodyFilled, offset, offset + take);
      this.bodyFilled += take;
      offset += take;
      if (this.bodyFilled === this.body.length) {
        const message = decodeMessage(this.kind, this.body);
        if (message) messages.push(message);
        this.body = null;
        this.headerFilled = 0;
      }
    }
    return messages;
  }
}

/** Unknown kinds and malformed bodies decode to null and are skipped. */
function decodeMessage(kind: number, body: Buffer): HelperMessage | null {
  if (kind === 0x4a /* J */) {
    return { type: 'event', event: parseEvent(body.toString('utf8')) };
  }
  if (kind === 0x46 /* F */) {
    if (body.length < FRAME_HEADER_BYTES) return null;
    const width = body.readUInt32LE(4);
    const height = body.readUInt32LE(8);
    const rgb = body.subarray(FRAME_HEADER_BYTES);
    if (rgb.length !== width * height * 3) return null;
    return { type: 'frame', frame: { seq: body.readUInt32LE(0), width, height, rgb } };
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseEvent(raw: string): HelperEvent {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { event: 'unknown', raw };
  }
  if (!isRecord(value)) return { event: 'unknown', raw };
  const { event } = value;
  const num = (key: string): number | null =>
    typeof value[key] === 'number' ? (value[key] as number) : null;
  const str = (key: string): string | null =>
    typeof value[key] === 'string' ? (value[key] as string) : null;

  switch (event) {
    case 'ready': {
      const protocol = num('protocol');
      return protocol === null ? { event: 'unknown', raw } : { event, protocol };
    }
    case 'loaded':
      return { event, url: str('url') ?? '' };
    case 'title':
      return { event, title: str('title') ?? '' };
    case 'dialog': {
      const id = num('id');
      const kind = str('kind');
      if (id === null || (kind !== 'alert' && kind !== 'confirm' && kind !== 'prompt')) {
        return { event: 'unknown', raw };
      }
      const fallback = str('default');
      return {
        event,
        id,
        kind,
        message: str('message') ?? '',
        ...(fallback === null ? {} : { default: fallback }),
      };
    }
    case 'select': {
      const id = num('id');
      const { options } = value;
      if (id === null || !Array.isArray(options)) return { event: 'unknown', raw };
      return {
        event,
        id,
        options: options.map((option) => (typeof option === 'string' ? option : String(option))),
        selected: num('selected') ?? -1,
      };
    }
    case 'clipboard':
      return { event, text: str('text') ?? '' };
    case 'metrics': {
      const advance = num('advance');
      const zoom = num('zoom');
      if (advance === null || zoom === null) return { event: 'unknown', raw };
      return {
        event,
        advance,
        lineHeight: num('lineHeight') ?? 0,
        zoom,
        source: str('source') ?? '',
      };
    }
    case 'user_zoom': {
      const factor = num('factor');
      return factor === null ? { event: 'unknown', raw } : { event, factor };
    }
    case 'failed':
      return { event, message: str('message') ?? 'unknown failure' };
    case 'closed':
      return { event };
    default:
      return { event: 'unknown', raw };
  }
}
