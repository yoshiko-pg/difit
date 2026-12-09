import { describe, expect, it } from 'vitest';

import { HelperStreamDecoder, encodeOp, parseEvent } from './helper-protocol.js';

function message(kind: string, body: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header.write(kind, 0, 'latin1');
  header.writeUInt32LE(body.length, 1);
  return Buffer.concat([header, body]);
}

function jsonMessage(value: unknown): Buffer {
  return message('J', Buffer.from(JSON.stringify(value)));
}

function frameMessage(seq: number, width: number, height: number, fill: number): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt32LE(seq, 0);
  header.writeUInt32LE(width, 4);
  header.writeUInt32LE(height, 8);
  return message('F', Buffer.concat([header, Buffer.alloc(width * height * 3, fill)]));
}

describe('HelperStreamDecoder', () => {
  it('decodes events and frames from one chunk', () => {
    const decoder = new HelperStreamDecoder();
    const messages = decoder.push(
      Buffer.concat([jsonMessage({ event: 'ready', protocol: 1 }), frameMessage(1, 2, 2, 7)]),
    );
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({ type: 'event', event: { event: 'ready', protocol: 1 } });
    const frame = messages[1];
    expect(frame?.type).toBe('frame');
    if (frame?.type === 'frame') {
      expect(frame.frame).toMatchObject({ seq: 1, width: 2, height: 2 });
      expect(frame.frame.rgb.length).toBe(12);
      expect(frame.frame.rgb[0]).toBe(7);
    }
  });

  it('reassembles messages split at every byte boundary', () => {
    const stream = Buffer.concat([
      frameMessage(3, 3, 2, 9),
      jsonMessage({ event: 'title', title: 'difit' }),
    ]);
    const decoder = new HelperStreamDecoder();
    const types: string[] = [];
    for (const byte of stream) {
      for (const decoded of decoder.push(Buffer.from([byte]))) types.push(decoded.type);
    }
    expect(types).toEqual(['frame', 'event']);
  });

  it('skips unknown kinds and frames whose size does not match', () => {
    const decoder = new HelperStreamDecoder();
    const bad = Buffer.alloc(12 + 5);
    bad.writeUInt32LE(1, 0);
    bad.writeUInt32LE(4, 4);
    bad.writeUInt32LE(4, 8);
    const messages = decoder.push(
      Buffer.concat([
        message('X', Buffer.from('ignored')),
        message('F', bad),
        jsonMessage({ event: 'closed' }),
      ]),
    );
    expect(messages).toEqual([{ type: 'event', event: { event: 'closed' } }]);
  });
});

describe('parseEvent', () => {
  it('parses dialogs with and without a default', () => {
    expect(
      parseEvent('{"event":"dialog","id":2,"kind":"prompt","message":"Name?","default":"x"}'),
    ).toEqual({
      event: 'dialog',
      id: 2,
      kind: 'prompt',
      message: 'Name?',
      default: 'x',
    });
    expect(parseEvent('{"event":"dialog","id":3,"kind":"confirm","message":"Sure?"}')).toEqual({
      event: 'dialog',
      id: 3,
      kind: 'confirm',
      message: 'Sure?',
    });
  });

  it('parses select menus', () => {
    expect(parseEvent('{"event":"select","id":1,"options":["A","B"],"selected":1}')).toEqual({
      event: 'select',
      id: 1,
      options: ['A', 'B'],
      selected: 1,
    });
  });

  it('parses font metrics', () => {
    expect(
      parseEvent(
        '{"event":"metrics","advance":7.38,"lineHeight":17.5,"zoom":1,"source":"diff","fontSize":12.25}',
      ),
    ).toEqual({ event: 'metrics', advance: 7.38, lineHeight: 17.5, zoom: 1, source: 'diff' });
    expect(parseEvent('{"event":"metrics","lineHeight":17.5,"zoom":1}').event).toBe('unknown');
  });

  it("parses the person's zoom", () => {
    expect(parseEvent('{"event":"user_zoom","factor":0.9}')).toEqual({
      event: 'user_zoom',
      factor: 0.9,
    });
    expect(parseEvent('{"event":"user_zoom"}').event).toBe('unknown');
  });

  it('reports malformed and unknown events as unknown', () => {
    expect(parseEvent('not json').event).toBe('unknown');
    expect(parseEvent('{"event":"dialog","id":"x","kind":"confirm"}').event).toBe('unknown');
    expect(parseEvent('{"event":"later"}').event).toBe('unknown');
  });
});

describe('encodeOp', () => {
  it('writes one JSON line per op', () => {
    expect(encodeOp({ op: 'ack', seq: 4 })).toBe('{"op":"ack","seq":4}\n');
    expect(encodeOp({ op: 'close' })).toBe('{"op":"close"}\n');
    expect(encodeOp({ op: 'zoom', factor: 1.25 })).toBe('{"op":"zoom","factor":1.25}\n');
  });
});
