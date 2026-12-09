// A text prompt in the bottom rows of the pane for the page's alert/confirm/prompt dialogs and
// <select> menus, which the helper can't show (its window is off-screen).
import type { DialogKind, HelperOp } from './helper-protocol.js';
import type { InputEvent } from './input-parser.js';

export type PromptRequest =
  | { kind: 'dialog'; id: number; dialog: DialogKind; message: string; default?: string }
  | { kind: 'select'; id: number; options: string[]; selected: number };

export interface PromptResult {
  /** The op that answers the page, once the prompt is done. */
  answer?: HelperOp;
  redraw: boolean;
}

const RESET = '\x1b[0m';
const BAR = '\x1b[0;7m';
const BOLD = '\x1b[1m';

export class Prompt {
  private input: string;
  private highlighted: number;
  private typed = '';

  constructor(readonly request: PromptRequest) {
    this.input = request.kind === 'dialog' ? (request.default ?? '') : '';
    this.highlighted = request.kind === 'select' ? Math.max(0, request.selected) : 0;
  }

  handle(event: InputEvent): PromptResult {
    return this.request.kind === 'dialog' ? this.handleDialog(event) : this.handleSelect(event);
  }

  private handleDialog(event: InputEvent): PromptResult {
    const request = this.request;
    if (request.kind !== 'dialog') return { redraw: false };
    const answer = (ok: boolean): PromptResult => ({
      answer:
        request.dialog === 'prompt' && ok
          ? { op: 'dialog', id: request.id, ok, text: this.input }
          : { op: 'dialog', id: request.id, ok },
      redraw: true,
    });
    if (event.type === 'paste' && request.dialog === 'prompt') {
      this.input += event.text.replace(/[\r\n]+/g, ' ');
      return { redraw: true };
    }
    if (event.type !== 'key') return { redraw: false };
    const { key, mods } = event;
    if (key === 'esc') return answer(false);
    if (key === 'enter') return answer(true);
    if (request.dialog === 'confirm') {
      if (key.toLowerCase() === 'y') return answer(true);
      if (key.toLowerCase() === 'n') return answer(false);
      return { redraw: false };
    }
    if (request.dialog === 'prompt') {
      if (key === 'backspace') {
        this.input = graphemes(this.input).slice(0, -1).join('');
        return { redraw: true };
      }
      if (graphemes(key).length === 1 && !mods.includes('ctrl') && !mods.includes('cmd')) {
        this.input += key;
        return { redraw: true };
      }
    }
    return { redraw: false };
  }

  private handleSelect(event: InputEvent): PromptResult {
    const request = this.request;
    if (request.kind !== 'select' || event.type !== 'key') return { redraw: false };
    const count = request.options.length;
    const choose = (index: number): PromptResult => ({
      answer: { op: 'select', id: request.id, index },
      redraw: true,
    });
    switch (event.key) {
      case 'esc':
        return choose(-1);
      case 'enter': {
        const typed = Number.parseInt(this.typed, 10);
        if (this.typed && typed >= 1 && typed <= count) return choose(typed - 1);
        return choose(this.highlighted);
      }
      case 'up':
        this.typed = '';
        this.highlighted = (this.highlighted - 1 + count) % Math.max(count, 1);
        return { redraw: true };
      case 'down':
        this.typed = '';
        this.highlighted = (this.highlighted + 1) % Math.max(count, 1);
        return { redraw: true };
      case 'backspace':
        this.typed = this.typed.slice(0, -1);
        return { redraw: true };
      default:
        if (/^\d$/.test(event.key)) {
          this.typed += event.key;
          const typed = Number.parseInt(this.typed, 10);
          if (typed >= 1 && typed <= count) this.highlighted = typed - 1;
          return { redraw: true };
        }
        return { redraw: false };
    }
  }

  /** The prompt's lines, each at most `columns` wide, at most `maxRows` of them. */
  lines(columns: number, maxRows: number): string[] {
    const fit = (text: string): string => graphemes(text).slice(0, Math.max(1, columns)).join('');
    const rows: string[] = [];
    const request = this.request;
    if (request.kind === 'dialog') {
      const message = wrap(request.message || ' ', columns).slice(0, Math.max(1, maxRows - 2));
      rows.push(...message.map((line) => `${BOLD}${line}${RESET}`));
      if (request.dialog === 'prompt') rows.push(fit(`> ${this.input}▏`));
      const help =
        request.dialog === 'alert'
          ? 'Enter: OK'
          : request.dialog === 'confirm'
            ? 'y or Enter: OK    n or Esc: Cancel'
            : 'Enter: OK    Esc: Cancel';
      rows.push(`${BAR}${fit(help)}${RESET}`);
      return rows.slice(-maxRows);
    }
    const visible = Math.max(1, Math.min(request.options.length, maxRows - 1));
    const first = Math.min(
      Math.max(0, this.highlighted - Math.floor(visible / 2)),
      Math.max(0, request.options.length - visible),
    );
    for (let index = first; index < first + visible; index++) {
      const label = fit(
        `${index === this.highlighted ? '>' : ' '} ${index + 1}. ${request.options[index] ?? ''}`,
      );
      rows.push(index === this.highlighted ? `${BAR}${label}${RESET}` : label);
    }
    const typed = this.typed ? `  [${this.typed}]` : '';
    rows.push(`${BOLD}${fit(`Up/Down or a number, Enter: choose    Esc: cancel${typed}`)}${RESET}`);
    return rows;
  }

  /** Draws `lines` at the bottom of a pane `rows` tall. */
  static draw(lines: string[], rows: number): string {
    const top = rows - lines.length;
    return lines.map((line, index) => `\x1b[${top + index + 1};1H\x1b[2K${line}`).join('') + RESET;
  }

  /** Blanks the bottom `count` rows of a pane `rows` tall. */
  static clear(count: number, rows: number): string {
    let out = '';
    for (let row = rows - count; row < rows; row++) out += `\x1b[${row + 1};1H\x1b[2K`;
    return out;
  }
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

function wrap(text: string, columns: number): string[] {
  const width = Math.max(1, columns);
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    const chars = graphemes(paragraph);
    if (chars.length === 0) out.push('');
    for (let i = 0; i < chars.length; i += width) out.push(chars.slice(i, i + width).join(''));
  }
  return out;
}
