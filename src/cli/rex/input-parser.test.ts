import { describe, expect, it } from 'vitest';

import { InputParser, decodeModifiers, type InputEvent } from './input-parser.js';

function parse(...chunks: string[]): InputEvent[] {
  const parser = new InputParser();
  return chunks.flatMap((chunk) => parser.push(chunk));
}

describe('InputParser keys', () => {
  it('reads typed text, including multi-byte characters', () => {
    expect(parse('aé😀')).toEqual([
      { type: 'key', key: 'a', mods: [] },
      { type: 'key', key: 'é', mods: [] },
      { type: 'key', key: '😀', mods: [] },
    ]);
  });

  it('keeps a character split across reads together', () => {
    const bytes = Buffer.from('é');
    const parser = new InputParser();
    expect(parser.push(bytes.subarray(0, 1))).toEqual([]);
    expect(parser.push(bytes.subarray(1))).toEqual([{ type: 'key', key: 'é', mods: [] }]);
  });

  it('reads legacy control keys', () => {
    expect(parse('\r\t\x7f\x11\x03')).toEqual([
      { type: 'key', key: 'enter', mods: [] },
      { type: 'key', key: 'tab', mods: [] },
      { type: 'key', key: 'backspace', mods: [] },
      { type: 'key', key: 'q', mods: ['ctrl'] },
      { type: 'key', key: 'c', mods: ['ctrl'] },
    ]);
  });

  it('reads Kitty CSI u keys with modifiers', () => {
    expect(parse('\x1b[120;3u\x1b[99;9u\x1b[27u\x1b[13;5u\x1b[122;4u')).toEqual([
      { type: 'key', key: 'x', mods: ['alt'] },
      { type: 'key', key: 'c', mods: ['cmd'] },
      { type: 'key', key: 'esc', mods: [] },
      { type: 'key', key: 'enter', mods: ['ctrl'] },
      { type: 'key', key: 'Z', mods: ['shift', 'alt'] },
    ]);
  });

  it('ignores key release events and modifier keys', () => {
    expect(parse('\x1b[97;1:3u\x1b[57441;2u')).toEqual([]);
  });

  it('reads cursor, editing and function keys in legacy and modified forms', () => {
    expect(parse('\x1b[A\x1b[1;5D\x1bOP\x1b[3~\x1b[5;2~\x1b[24~\x1b[Z\x1b[H')).toEqual([
      { type: 'key', key: 'up', mods: [] },
      { type: 'key', key: 'left', mods: ['ctrl'] },
      { type: 'key', key: 'f1', mods: [] },
      { type: 'key', key: 'delete', mods: [] },
      { type: 'key', key: 'pageup', mods: ['shift'] },
      { type: 'key', key: 'f12', mods: [] },
      { type: 'key', key: 'tab', mods: ['shift'] },
      { type: 'key', key: 'home', mods: [] },
    ]);
  });

  it('reads ESC + key as alt', () => {
    expect(parse('\x1bc\x1bZ\x1b\x7f')).toEqual([
      { type: 'key', key: 'c', mods: ['alt'] },
      { type: 'key', key: 'Z', mods: ['shift', 'alt'] },
      { type: 'key', key: 'backspace', mods: ['alt'] },
    ]);
  });

  it('holds a lone ESC until flush', () => {
    const parser = new InputParser();
    expect(parser.push('\x1b')).toEqual([]);
    expect(parser.pending).toBe(true);
    expect(parser.flush()).toEqual([{ type: 'key', key: 'esc', mods: [] }]);
    expect(parser.pending).toBe(false);
  });

  it('completes a sequence split after the ESC', () => {
    const parser = new InputParser();
    expect(parser.push('\x1b')).toEqual([]);
    expect(parser.push('[1;5')).toEqual([]);
    expect(parser.push('A')).toEqual([{ type: 'key', key: 'up', mods: ['ctrl'] }]);
  });

  it('drops a sequence that never completes instead of typing it', () => {
    const parser = new InputParser();
    parser.push('\x1b[1;');
    expect(parser.flush()).toEqual([]);
    expect(parser.push('x')).toEqual([{ type: 'key', key: 'x', mods: [] }]);
  });
});

describe('InputParser mouse', () => {
  it('reads SGR presses, releases, motion and drags', () => {
    expect(parse('\x1b[<0;10;20M\x1b[<32;11;21M\x1b[<0;11;21m\x1b[<35;5;6M\x1b[<6;1;2M')).toEqual([
      { type: 'mouse', action: 'down', button: 'left', x: 10, y: 20, mods: [] },
      { type: 'mouse', action: 'move', button: 'left', x: 11, y: 21, mods: [] },
      { type: 'mouse', action: 'up', button: 'left', x: 11, y: 21, mods: [] },
      { type: 'mouse', action: 'move', button: 'none', x: 5, y: 6, mods: [] },
      { type: 'mouse', action: 'down', button: 'right', x: 1, y: 2, mods: ['shift'] },
    ]);
  });

  it('reads wheel notches and their modifiers', () => {
    expect(parse('\x1b[<64;700;900M\x1b[<65;700;900M\x1b[<81;1;1M\x1b[<66;3;4M')).toEqual([
      { type: 'wheel', direction: 'up', x: 700, y: 900, mods: [] },
      { type: 'wheel', direction: 'down', x: 700, y: 900, mods: [] },
      { type: 'wheel', direction: 'down', x: 1, y: 1, mods: ['ctrl'] },
      { type: 'wheel', direction: 'left', x: 3, y: 4, mods: [] },
    ]);
  });
});

describe('InputParser paste and reports', () => {
  it('collects bracketed paste across reads, escape codes included', () => {
    const parser = new InputParser();
    expect(parser.push('\x1b[200~line 1\n\x1b[A')).toEqual([]);
    expect(parser.push('line 2\x1b[20')).toEqual([]);
    expect(parser.push('1~x')).toEqual([
      { type: 'paste', text: 'line 1\n\x1b[Aline 2' },
      { type: 'key', key: 'x', mods: [] },
    ]);
  });

  it('does not count paste in progress as a pending sequence', () => {
    const parser = new InputParser();
    parser.push('\x1b[200~abc');
    expect(parser.pending).toBe(false);
    expect(parser.flush()).toEqual([]);
    expect(parser.push('\x1b[201~')).toEqual([{ type: 'paste', text: 'abc' }]);
  });

  it('reads focus, resize and window reports', () => {
    expect(parse('\x1b[I\x1b[O\x1b[48;48;76;1776;1444t\x1b[6;37;19t\x1b[4;1776;1444t')).toEqual([
      { type: 'focus', focused: true },
      { type: 'focus', focused: false },
      { type: 'resize', rows: 48, columns: 76, heightPx: 1776, widthPx: 1444 },
      { type: 'cell-size', heightPx: 37, widthPx: 19 },
      { type: 'text-area', heightPx: 1776, widthPx: 1444 },
    ]);
  });

  it('reads DECRQM, DA1, keyboard flags and graphics replies', () => {
    expect(
      parse('\x1b[?1016;2$y\x1b[?62;22c\x1b[?1u\x1b_Gi=31;OK\x1b\\\x1b_Gi=5;ENOENT:x\x1b\\'),
    ).toEqual([
      { type: 'mode-report', mode: 1016, value: 2 },
      { type: 'device-attributes' },
      { type: 'keyboard-flags', flags: 1 },
      { type: 'graphics', id: 31, message: 'OK' },
      { type: 'graphics', id: 5, message: 'ENOENT:x' },
    ]);
  });

  it('waits for the end of a graphics reply split across reads', () => {
    const parser = new InputParser();
    expect(parser.push('\x1b_Gi=31;O')).toEqual([]);
    expect(parser.push('K\x1b')).toEqual([]);
    expect(parser.push('\\')).toEqual([{ type: 'graphics', id: 31, message: 'OK' }]);
  });

  it('skips OSC replies', () => {
    expect(parse('\x1b]11;rgb:0000/0000/0000\x07a')).toEqual([{ type: 'key', key: 'a', mods: [] }]);
  });
});

describe('decodeModifiers', () => {
  it('decodes the xterm modifier parameter', () => {
    expect(decodeModifiers(1)).toEqual([]);
    expect(decodeModifiers(2)).toEqual(['shift']);
    expect(decodeModifiers(16)).toEqual(['shift', 'alt', 'ctrl', 'cmd']);
  });
});
