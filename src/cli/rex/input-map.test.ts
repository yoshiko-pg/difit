import { describe, expect, it } from 'vitest';

import type { Modifier } from './helper-protocol.js';
import { InputMapper, isQuitKey, type MapContext } from './input-map.js';
import type { InputEvent } from './input-parser.js';

const context: MapContext = {
  pixelMouse: true,
  cellWidth: 19,
  cellHeight: 37,
  width: 1443,
  height: 1776,
  wheelStep: 74,
};

const key = (name: string, ...mods: Modifier[]): InputEvent => ({ type: 'key', key: name, mods });

function map(events: InputEvent[], overrides: Partial<MapContext> = {}) {
  return new InputMapper().map(events, { ...context, ...overrides });
}

describe('quit keys', () => {
  it('quits on Ctrl+Q and Ctrl+C only', () => {
    expect(isQuitKey(key('q', 'ctrl'))).toBe(true);
    expect(isQuitKey(key('c', 'ctrl'))).toBe(true);
    expect(isQuitKey(key('c', 'cmd'))).toBe(false);
    expect(isQuitKey(key('q'))).toBe(false);
    expect(isQuitKey(key('q', 'ctrl', 'alt'))).toBe(false);
  });

  it('stops mapping at the quit key', () => {
    expect(map([key('a'), key('q', 'ctrl'), key('b')])).toEqual({
      ops: [{ op: 'key', key: '', text: 'a', mods: [] }],
      quit: true,
    });
  });
});

describe('keys', () => {
  it('sends named keys by name and text by text', () => {
    expect(map([key('enter', 'ctrl'), key('a'), key('A'), key('é')]).ops).toEqual([
      { op: 'key', key: 'enter', text: '', mods: ['ctrl'] },
      { op: 'key', key: '', text: 'a', mods: [] },
      { op: 'key', key: '', text: 'A', mods: ['shift'] },
      { op: 'key', key: '', text: 'é', mods: [] },
    ]);
  });

  it.each([['c'], ['x'], ['v'], ['a'], ['z'], ['='], ['+'], ['-'], ['0']])(
    'turns alt+%s and cmd+%s into the helper Cmd chord',
    (name) => {
      const expected = { op: 'key', key: '', text: name, mods: ['cmd'] };
      expect(map([key(name, 'alt')]).ops).toEqual([expected]);
      expect(map([key(name, 'cmd')]).ops).toEqual([expected]);
    },
  );

  it('keeps shift on the redo chord', () => {
    const redo = { op: 'key', key: '', text: 'z', mods: ['cmd', 'shift'] };
    expect(map([key('Z', 'shift', 'alt')]).ops).toEqual([redo]);
    expect(map([key('z', 'shift', 'cmd')]).ops).toEqual([redo]);
  });

  it('passes other alt keys through with alt', () => {
    expect(map([key('left', 'alt'), key('b', 'alt')]).ops).toEqual([
      { op: 'key', key: 'left', text: '', mods: ['alt'] },
      { op: 'key', key: '', text: 'b', mods: ['alt'] },
    ]);
  });
});

describe('pointer', () => {
  it('maps pixel reports to 0-based frame pixels, clamped to the frame', () => {
    expect(
      map([{ type: 'mouse', action: 'down', button: 'left', x: 1, y: 1, mods: [] }]).ops,
    ).toEqual([{ op: 'mouse', action: 'down', button: 'left', x: 0, y: 0, mods: [] }]);
    expect(
      map([{ type: 'mouse', action: 'up', button: 'none', x: 5000, y: 5000, mods: [] }]).ops,
    ).toEqual([{ op: 'mouse', action: 'up', button: 'left', x: 1442, y: 1775, mods: [] }]);
  });

  it('aims cell reports at the middle of the cell', () => {
    expect(
      map([{ type: 'mouse', action: 'down', button: 'right', x: 2, y: 3, mods: [] }], {
        pixelMouse: false,
      }).ops,
    ).toEqual([{ op: 'mouse', action: 'down', button: 'right', x: 29, y: 93, mods: [] }]);
  });

  it('tells drags from moves and remembers the released button', () => {
    const mapper = new InputMapper();
    const ops = mapper.map(
      [
        { type: 'mouse', action: 'down', button: 'right', x: 10, y: 10, mods: [] },
        { type: 'mouse', action: 'move', button: 'right', x: 11, y: 10, mods: [] },
        { type: 'mouse', action: 'up', button: 'none', x: 11, y: 10, mods: [] },
        { type: 'mouse', action: 'move', button: 'none', x: 12, y: 10, mods: [] },
      ],
      context,
    ).ops;
    expect(ops.map((op) => (op.op === 'mouse' ? `${op.action}:${op.button}` : op.op))).toEqual([
      'down:right',
      'drag:right',
      'up:right',
      'move:left',
    ]);
  });

  it('collapses consecutive moves and wheel notches', () => {
    const move = (x: number): InputEvent => ({
      type: 'mouse',
      action: 'move',
      button: 'none',
      x,
      y: 5,
      mods: [],
    });
    const wheel = (direction: 'up' | 'down'): InputEvent => ({
      type: 'wheel',
      direction,
      x: 100,
      y: 200,
      mods: [],
    });
    expect(
      map([move(1), move(2), move(3), wheel('down'), wheel('down'), wheel('down')]).ops,
    ).toEqual([
      { op: 'mouse', action: 'move', button: 'left', x: 2, y: 4, mods: [] },
      { op: 'scroll', x: 99, y: 199, dx: 0, dy: 222, mods: [] },
    ]);
  });

  it('scrolls up and sideways', () => {
    expect(
      map([
        { type: 'wheel', direction: 'up', x: 1, y: 1, mods: [] },
        { type: 'wheel', direction: 'right', x: 1, y: 1, mods: ['shift'] },
      ]).ops,
    ).toEqual([
      { op: 'scroll', x: 0, y: 0, dx: 0, dy: -74, mods: [] },
      { op: 'scroll', x: 0, y: 0, dx: 74, dy: 0, mods: ['shift'] },
    ]);
  });
});

describe('other events', () => {
  it('forwards paste and focus, and drops terminal replies', () => {
    expect(
      map([
        { type: 'paste', text: 'hi' },
        { type: 'paste', text: '' },
        { type: 'focus', focused: false },
        { type: 'device-attributes' },
      ]).ops,
    ).toEqual([
      { op: 'text', text: 'hi' },
      { op: 'focus', focused: false },
    ]);
  });
});
