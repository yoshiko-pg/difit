// Turns the bytes a terminal sends into typed events. Handles the Kitty keyboard protocol's
// CSI u keys (flag 1, disambiguate), legacy keys, SGR mouse reports (cell or pixel coordinates,
// mode 1016), bracketed paste, focus reports, in-band resize reports (mode 2048), window
// reports, DECRQM and DA1 replies, and Kitty graphics replies. Sequences may arrive split
// across reads; a lone ESC stays pending until `flush` (the caller's short timeout).
import type { Modifier } from './helper-protocol.js';

export type NamedKey =
  | 'enter'
  | 'tab'
  | 'backspace'
  | 'esc'
  | 'space'
  | 'left'
  | 'right'
  | 'up'
  | 'down'
  | 'home'
  | 'end'
  | 'pageup'
  | 'pagedown'
  | 'delete'
  | 'insert'
  | 'f1'
  | 'f2'
  | 'f3'
  | 'f4'
  | 'f5'
  | 'f6'
  | 'f7'
  | 'f8'
  | 'f9'
  | 'f10'
  | 'f11'
  | 'f12';

const NAMED_KEYS: ReadonlySet<string> = new Set<NamedKey>([
  'enter',
  'tab',
  'backspace',
  'esc',
  'space',
  'left',
  'right',
  'up',
  'down',
  'home',
  'end',
  'pageup',
  'pagedown',
  'delete',
  'insert',
  'f1',
  'f2',
  'f3',
  'f4',
  'f5',
  'f6',
  'f7',
  'f8',
  'f9',
  'f10',
  'f11',
  'f12',
]);

export function isNamedKey(key: string): key is NamedKey {
  return NAMED_KEYS.has(key);
}

type MouseReportButton = 'left' | 'middle' | 'right' | 'none';

export type InputEvent =
  /** `key` is a NamedKey or a single character as typed (shifted letters arrive uppercase). */
  | { type: 'key'; key: string; mods: Modifier[] }
  | {
      type: 'mouse';
      action: 'down' | 'up' | 'move';
      button: MouseReportButton;
      x: number;
      y: number;
      mods: Modifier[];
    }
  | {
      type: 'wheel';
      direction: 'up' | 'down' | 'left' | 'right';
      x: number;
      y: number;
      mods: Modifier[];
    }
  | { type: 'paste'; text: string }
  | { type: 'focus'; focused: boolean }
  /** Mode 2048: rows and columns, and the text area in pixels. */
  | { type: 'resize'; rows: number; columns: number; heightPx: number; widthPx: number }
  /** `CSI 6 ; h ; w t` */
  | { type: 'cell-size'; heightPx: number; widthPx: number }
  /** `CSI 4 ; h ; w t` */
  | { type: 'text-area'; heightPx: number; widthPx: number }
  /** DECRQM: 0 not recognized, 1 set, 2 reset, 3 permanently set, 4 permanently reset. */
  | { type: 'mode-report'; mode: number; value: number }
  | { type: 'device-attributes' }
  | { type: 'keyboard-flags'; flags: number }
  | { type: 'graphics'; id: number | null; message: string };

const ESC = 0x1b;
const PASTE_END = Buffer.from('\x1b[201~');

const TILDE_KEYS: Record<number, NamedKey> = {
  1: 'home',
  2: 'insert',
  3: 'delete',
  4: 'end',
  5: 'pageup',
  6: 'pagedown',
  7: 'home',
  8: 'end',
  11: 'f1',
  12: 'f2',
  13: 'f3',
  14: 'f4',
  15: 'f5',
  17: 'f6',
  18: 'f7',
  19: 'f8',
  20: 'f9',
  21: 'f10',
  23: 'f11',
  24: 'f12',
};

const LETTER_KEYS: Record<string, NamedKey> = {
  A: 'up',
  B: 'down',
  C: 'right',
  D: 'left',
  H: 'home',
  F: 'end',
  P: 'f1',
  Q: 'f2',
  R: 'f3',
  S: 'f4',
};

/** Kitty's codes for keys that are not text, in CSI u form. */
const CSI_U_KEYS: Record<number, NamedKey> = {
  9: 'tab',
  13: 'enter',
  27: 'esc',
  32: 'space',
  127: 'backspace',
  57399: 'insert', // keypad keys, reported only with flags this parser doesn't request
  57414: 'enter',
};

/** Kitty and xterm encode modifiers as 1 + a bit set: shift 1, alt 2, ctrl 4, super 8. */
export function decodeModifiers(value: number): Modifier[] {
  const bits = Math.max(0, value - 1);
  const mods: Modifier[] = [];
  if (bits & 1) mods.push('shift');
  if (bits & 2) mods.push('alt');
  if (bits & 4) mods.push('ctrl');
  if (bits & 8) mods.push('cmd');
  return mods;
}

type Parsed = { events: InputEvent[]; length: number } | 'incomplete' | null;

export class InputParser {
  private buffer: Buffer = Buffer.alloc(0);
  private paste: Buffer[] | null = null;

  /** True when the bytes held back could still become a longer sequence. */
  get pending(): boolean {
    return this.buffer.length > 0 && this.paste === null;
  }

  push(chunk: Buffer | string): InputEvent[] {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    this.buffer = this.buffer.length === 0 ? bytes : Buffer.concat([this.buffer, bytes]);
    return this.parse(false);
  }

  /** Called after a short quiet period: a lone ESC is the Escape key, and a partial sequence
   * that never completed is dropped. */
  flush(): InputEvent[] {
    return this.parse(true);
  }

  private parse(final: boolean): InputEvent[] {
    const events: InputEvent[] = [];
    let offset = 0;
    const buf = this.buffer;
    while (offset < buf.length) {
      if (this.paste !== null) {
        const end = buf.indexOf(PASTE_END, offset);
        if (end < 0) {
          // Keep a tail that could be the start of the end marker.
          const keep = Math.min(PASTE_END.length - 1, buf.length - offset);
          this.paste.push(buf.subarray(offset, buf.length - keep));
          offset = buf.length - keep;
          break;
        }
        this.paste.push(buf.subarray(offset, end));
        events.push({ type: 'paste', text: Buffer.concat(this.paste).toString('utf8') });
        this.paste = null;
        offset = end + PASTE_END.length;
        continue;
      }
      const byte = buf[offset] ?? 0;
      if (byte === ESC) {
        const parsed = this.parseEscape(buf, offset, final);
        if (parsed === 'incomplete') break;
        if (parsed === null) {
          // Unrecognized: skip the ESC so the rest is read as text.
          offset += 1;
          continue;
        }
        events.push(...parsed.events);
        offset += parsed.length;
        continue;
      }
      if (byte < 0x20 || byte === 0x7f) {
        events.push(controlKey(byte));
        offset += 1;
        continue;
      }
      const length = utf8Length(byte);
      if (offset + length > buf.length) {
        if (!final) break;
        offset = buf.length;
        break;
      }
      const text = buf.toString('utf8', offset, offset + length);
      events.push({ type: 'key', key: text, mods: [] });
      offset += length;
    }
    this.buffer = offset >= buf.length ? Buffer.alloc(0) : Buffer.from(buf.subarray(offset));
    if (final && this.paste === null) this.buffer = Buffer.alloc(0);
    return events;
  }

  private parseEscape(buf: Buffer, offset: number, final: boolean): Parsed {
    const next = buf[offset + 1];
    if (next === undefined) {
      return final ? { events: [{ type: 'key', key: 'esc', mods: [] }], length: 1 } : 'incomplete';
    }
    if (next === 0x5b /* [ */) return this.parseCsi(buf, offset, final);
    if (next === 0x4f /* O */) {
      const final3 = buf[offset + 2];
      if (final3 === undefined) {
        return final
          ? { events: [{ type: 'key', key: 'O', mods: ['shift', 'alt'] }], length: 2 }
          : 'incomplete';
      }
      const key = LETTER_KEYS[String.fromCharCode(final3)];
      return key
        ? { events: [{ type: 'key', key, mods: [] }], length: 3 }
        : { events: [], length: 3 };
    }
    if (next === 0x5f /* _ */ || next === 0x5d /* ] */ || next === 0x50 /* P */) {
      return parseStringSequence(buf, offset, final);
    }
    if (next === ESC) {
      // ESC ESC: alt+esc in legacy encoding.
      return { events: [{ type: 'key', key: 'esc', mods: ['alt'] }], length: 2 };
    }
    // ESC + key: the legacy encoding of alt+key.
    if (next < 0x20 || next === 0x7f) {
      const event = controlKey(next);
      if (event.type === 'key') event.mods = [...new Set<Modifier>([...event.mods, 'alt'])];
      return { events: [event], length: 2 };
    }
    const length = utf8Length(next);
    if (offset + 1 + length > buf.length) return final ? null : 'incomplete';
    const text = buf.toString('utf8', offset + 1, offset + 1 + length);
    const mods: Modifier[] = isUpperLetter(text) ? ['shift', 'alt'] : ['alt'];
    return { events: [{ type: 'key', key: text, mods }], length: 1 + length };
  }

  private parseCsi(buf: Buffer, offset: number, final: boolean): Parsed {
    // Parameter and intermediate bytes run 0x20-0x3f; the final byte is 0x40-0x7e.
    let end = offset + 2;
    while (end < buf.length) {
      const b = buf[end] ?? 0;
      if (b >= 0x40 && b <= 0x7e) break;
      if (b < 0x20 || b > 0x3f) return { events: [], length: end - offset };
      end++;
    }
    // A sequence cut off for good is dropped rather than read as typed text.
    if (end >= buf.length)
      return final ? { events: [], length: buf.length - offset } : 'incomplete';
    const length = end - offset + 1;
    const finalChar = String.fromCharCode(buf[end] ?? 0);
    const body = buf.toString('latin1', offset + 2, end);

    if (finalChar === '~' && body === '200') {
      this.paste = [];
      return { events: [], length };
    }
    if (body.startsWith('<') && (finalChar === 'M' || finalChar === 'm')) {
      return { events: parseSgrMouse(body.slice(1), finalChar === 'M'), length };
    }
    if (body.startsWith('?')) {
      return { events: parsePrivateReply(body.slice(1), finalChar), length };
    }
    if (body === '' && (finalChar === 'I' || finalChar === 'O')) {
      return { events: [{ type: 'focus', focused: finalChar === 'I' }], length };
    }
    const params = body.split(';');
    const numbers = params.map((part) => Number.parseInt(part.split(':')[0] ?? '', 10));
    if (finalChar === 't') return { events: parseWindowReport(numbers), length };
    if (finalChar === 'u') return { events: parseCsiU(params), length };
    const mods = decodeModifiers(numbers[1] ?? 1);
    if (finalChar === '~') {
      const key = TILDE_KEYS[numbers[0] ?? -1];
      return { events: key ? [{ type: 'key', key, mods }] : [], length };
    }
    const key = LETTER_KEYS[finalChar];
    if (key) return { events: [{ type: 'key', key, mods }], length };
    if (finalChar === 'Z')
      return { events: [{ type: 'key', key: 'tab', mods: ['shift'] }], length };
    return { events: [], length };
  }
}

function utf8Length(lead: number): number {
  if (lead >= 0xf0) return 4;
  if (lead >= 0xe0) return 3;
  if (lead >= 0xc0) return 2;
  return 1;
}

function isUpperLetter(text: string): boolean {
  return text.length === 1 && text >= 'A' && text <= 'Z';
}

function controlKey(byte: number): InputEvent {
  switch (byte) {
    case 0x0d:
    case 0x0a:
      return { type: 'key', key: 'enter', mods: [] };
    case 0x09:
      return { type: 'key', key: 'tab', mods: [] };
    case 0x7f:
    case 0x08:
      return { type: 'key', key: 'backspace', mods: [] };
    case 0x1b:
      return { type: 'key', key: 'esc', mods: [] };
    case 0x00:
      return { type: 'key', key: 'space', mods: ['ctrl'] };
    default:
      if (byte >= 0x01 && byte <= 0x1a) {
        return { type: 'key', key: String.fromCharCode(0x60 + byte), mods: ['ctrl'] };
      }
      // 0x1c-0x1f: ctrl+\ ] ^ _
      return { type: 'key', key: String.fromCharCode(0x40 + byte), mods: ['ctrl'] };
  }
}

/** `CSI code[:alternates] ; mods[:event] [; text] u` */
function parseCsiU(params: string[]): InputEvent[] {
  const code = Number.parseInt(params[0]?.split(':')[0] ?? '', 10);
  const [modValue, eventType] = (params[1] ?? '1').split(':').map((n) => Number.parseInt(n, 10));
  // Release events (3) only come with flags this parser doesn't request; ignore them anyway.
  if (!Number.isFinite(code) || eventType === 3) return [];
  const mods = decodeModifiers(modValue ?? 1);
  const named = CSI_U_KEYS[code];
  if (named) return [{ type: 'key', key: named, mods }];
  if (code >= 57344 && code <= 63743) return []; // private-use: modifier and keypad keys
  let key = String.fromCodePoint(code);
  if (mods.includes('shift') && key.length === 1 && key >= 'a' && key <= 'z') {
    key = key.toUpperCase();
  }
  return [{ type: 'key', key, mods }];
}

/** SGR mouse: `button ; x ; y` with M for press or motion and m for release. */
function parseSgrMouse(body: string, pressed: boolean): InputEvent[] {
  const [code, x, y] = body.split(';').map((n) => Number.parseInt(n, 10));
  if (code === undefined || x === undefined || y === undefined) return [];
  if (!Number.isFinite(code) || !Number.isFinite(x) || !Number.isFinite(y)) return [];
  const mods: Modifier[] = [];
  if (code & 4) mods.push('shift');
  if (code & 8) mods.push('alt');
  if (code & 16) mods.push('ctrl');
  const low = code & 3;
  if (code & 64) {
    const direction = (['up', 'down', 'left', 'right'] as const)[low] ?? 'up';
    return pressed ? [{ type: 'wheel', direction, x, y, mods }] : [];
  }
  if (code & 128) return []; // buttons 8-11
  const button: MouseReportButton = (['left', 'middle', 'right', 'none'] as const)[low] ?? 'none';
  const action = code & 32 ? 'move' : pressed ? 'down' : 'up';
  return [{ type: 'mouse', action, button, x, y, mods }];
}

function parsePrivateReply(body: string, finalChar: string): InputEvent[] {
  if (finalChar === 'c') return [{ type: 'device-attributes' }];
  if (finalChar === 'u') {
    const flags = Number.parseInt(body, 10);
    return Number.isFinite(flags) ? [{ type: 'keyboard-flags', flags }] : [];
  }
  if (finalChar === 'y' && body.endsWith('$')) {
    const [mode, value] = body
      .slice(0, -1)
      .split(';')
      .map((n) => Number.parseInt(n, 10));
    if (mode === undefined || value === undefined) return [];
    return [{ type: 'mode-report', mode, value }];
  }
  return [];
}

function parseWindowReport(numbers: number[]): InputEvent[] {
  const [kind, a, b, c, d] = numbers;
  if (kind === 48 && a && b && c !== undefined && d !== undefined) {
    return [{ type: 'resize', rows: a, columns: b, heightPx: c, widthPx: d }];
  }
  if (kind === 6 && a && b) return [{ type: 'cell-size', heightPx: a, widthPx: b }];
  if (kind === 4 && a && b) return [{ type: 'text-area', heightPx: a, widthPx: b }];
  return [];
}

/** APC, OSC and DCS strings, ended by ST (ESC \) or, for OSC, BEL. Only Kitty graphics replies
 * (`ESC _ G keys ; message ESC \`) produce an event. */
function parseStringSequence(buf: Buffer, offset: number, final: boolean): Parsed {
  for (let i = offset + 2; i < buf.length; i++) {
    const b = buf[i];
    const isSt = b === ESC && buf[i + 1] === 0x5c;
    if (b === ESC && buf[i + 1] === undefined) break;
    if (!isSt && b !== 0x07) continue;
    const length = i - offset + (isSt ? 2 : 1);
    const body = buf.toString('utf8', offset + 2, i);
    if (buf[offset + 1] === 0x5f && body.startsWith('G')) {
      const semicolon = body.indexOf(';');
      const keys = semicolon < 0 ? body.slice(1) : body.slice(1, semicolon);
      const message = semicolon < 0 ? '' : body.slice(semicolon + 1);
      const idMatch = /(?:^|,)i=(\d+)/.exec(keys);
      return {
        events: [{ type: 'graphics', id: idMatch ? Number(idMatch[1]) : null, message }],
        length,
      };
    }
    return { events: [], length };
  }
  return final ? { events: [], length: buf.length - offset } : 'incomplete';
}
