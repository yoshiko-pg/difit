// Turns terminal input events into helper ops, and picks out the quit keys.
import type { HelperOp, Modifier, MouseButton } from './helper-protocol.js';
import { isNamedKey, type InputEvent } from './input-parser.js';

export interface MapContext {
  /** Mouse reports carry pixel coordinates (mode 1016) rather than cells. */
  pixelMouse: boolean;
  cellWidth: number;
  cellHeight: number;
  /** Frame size in pixels; pointer positions are clamped into it. */
  width: number;
  height: number;
  /** Pixels one wheel notch scrolls. */
  wheelStep: number;
}

export interface MappedInput {
  ops: HelperOp[];
  quit: boolean;
}

/**
 * Keys the helper handles as Cmd chords (edit, undo and zoom). Rex keeps physical Cmd chords
 * for itself, so Option (sent as Alt) stands in for Cmd, and Cmd works too wherever the terminal
 * passes it through as a Kitty keyboard sequence.
 */
const CHORD_KEYS = new Set(['c', 'x', 'v', 'a', 'z', '=', '+', '-', '0']);

export function isQuitKey(event: InputEvent): boolean {
  if (event.type !== 'key') return false;
  const plainCtrl =
    event.mods.includes('ctrl') && !event.mods.includes('alt') && !event.mods.includes('cmd');
  const key = event.key.toLowerCase();
  return plainCtrl && (key === 'q' || key === 'c');
}

function keyOp(event: Extract<InputEvent, { type: 'key' }>): HelperOp {
  const { key, mods } = event;
  if (isNamedKey(key)) return { op: 'key', key, text: '', mods };
  const lower = key.toLowerCase();
  const chord = (mods.includes('cmd') || mods.includes('alt')) && !mods.includes('ctrl');
  if (chord && CHORD_KEYS.has(lower)) {
    const shifted = mods.includes('shift') || key !== lower;
    // "+" carries its shift in the character; the helper matches it either way.
    return {
      op: 'key',
      key: '',
      text: lower,
      mods: shifted && lower === 'z' ? ['cmd', 'shift'] : ['cmd'],
    };
  }
  const withShift: Modifier[] =
    key !== lower && !mods.includes('shift') ? ['shift', ...mods] : mods;
  return { op: 'key', key: '', text: key, mods: withShift };
}

/** Maps events in order. Consecutive pointer moves collapse into the last one and consecutive
 * wheel notches into one scroll, so a burst of reports costs the page one event. */
export class InputMapper {
  private held: MouseButton | null = null;

  map(events: InputEvent[], context: MapContext): MappedInput {
    const ops: HelperOp[] = [];
    for (const event of events) {
      if (isQuitKey(event)) return { ops, quit: true };
      const op = this.mapOne(event, context);
      if (!op) continue;
      const last = ops.at(-1);
      if (
        op.op === 'mouse' &&
        (op.action === 'move' || op.action === 'drag') &&
        last?.op === 'mouse' &&
        last.action === op.action
      ) {
        ops[ops.length - 1] = op;
        continue;
      }
      if (op.op === 'scroll' && last?.op === 'scroll' && sameMods(last.mods, op.mods)) {
        ops[ops.length - 1] = { ...op, dx: last.dx + op.dx, dy: last.dy + op.dy };
        continue;
      }
      ops.push(op);
    }
    return { ops, quit: false };
  }

  private mapOne(event: InputEvent, context: MapContext): HelperOp | null {
    switch (event.type) {
      case 'key':
        return keyOp(event);
      case 'paste':
        return event.text ? { op: 'text', text: event.text } : null;
      case 'focus':
        return { op: 'focus', focused: event.focused };
      case 'wheel': {
        const { x, y } = position(event.x, event.y, context);
        const step = context.wheelStep;
        const dx = event.direction === 'left' ? -step : event.direction === 'right' ? step : 0;
        const dy = event.direction === 'up' ? -step : event.direction === 'down' ? step : 0;
        return { op: 'scroll', x, y, dx, dy, mods: event.mods };
      }
      case 'mouse': {
        const { x, y } = position(event.x, event.y, context);
        if (event.action === 'down' && event.button !== 'none') {
          this.held = event.button;
          return { op: 'mouse', action: 'down', button: event.button, x, y, mods: event.mods };
        }
        if (event.action === 'up') {
          const button = event.button === 'none' ? (this.held ?? 'left') : event.button;
          this.held = null;
          return { op: 'mouse', action: 'up', button, x, y, mods: event.mods };
        }
        if (event.button !== 'none') {
          return { op: 'mouse', action: 'drag', button: event.button, x, y, mods: event.mods };
        }
        return { op: 'mouse', action: 'move', button: 'left', x, y, mods: event.mods };
      }
      default:
        return null;
    }
  }
}

function sameMods(a: Modifier[], b: Modifier[]): boolean {
  return a.length === b.length && a.every((mod) => b.includes(mod));
}

/** Terminal coordinates are 1-based. Cell reports aim at the middle of the cell. */
function position(x: number, y: number, context: MapContext): { x: number; y: number } {
  const px = context.pixelMouse ? x - 1 : (x - 0.5) * context.cellWidth;
  const py = context.pixelMouse ? y - 1 : (y - 0.5) * context.cellHeight;
  return {
    x: Math.max(0, Math.min(context.width - 1, Math.round(px))),
    y: Math.max(0, Math.min(context.height - 1, Math.round(py))),
  };
}
