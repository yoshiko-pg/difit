import { describe, expect, it } from 'vitest';

import type { Modifier } from './helper-protocol.js';
import type { InputEvent } from './input-parser.js';
import { Prompt } from './prompt.js';

const key = (name: string, ...mods: Modifier[]): InputEvent => ({ type: 'key', key: name, mods });
const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, '');

describe('dialog prompts', () => {
  it('answers confirm with y, Enter, n or Esc', () => {
    const answers = ['y', 'enter', 'n', 'esc'].map(
      (name) =>
        new Prompt({
          kind: 'dialog',
          id: 4,
          dialog: 'confirm',
          message: 'Delete all comments?',
        }).handle(key(name)).answer,
    );
    expect(answers).toEqual([
      { op: 'dialog', id: 4, ok: true },
      { op: 'dialog', id: 4, ok: true },
      { op: 'dialog', id: 4, ok: false },
      { op: 'dialog', id: 4, ok: false },
    ]);
  });

  it('ignores other keys while a confirm is open', () => {
    const prompt = new Prompt({ kind: 'dialog', id: 1, dialog: 'confirm', message: 'Sure?' });
    expect(prompt.handle(key('x'))).toEqual({ redraw: false });
  });

  it('edits prompt text from the default and returns it', () => {
    const prompt = new Prompt({
      kind: 'dialog',
      id: 2,
      dialog: 'prompt',
      message: 'Name?',
      default: 'ab',
    });
    prompt.handle(key('backspace'));
    prompt.handle(key('é'));
    prompt.handle({ type: 'paste', text: 'x\ny' });
    expect(plain(prompt.lines(40, 10).join('\n'))).toContain('> aéx y');
    expect(prompt.handle(key('enter')).answer).toEqual({
      op: 'dialog',
      id: 2,
      ok: true,
      text: 'aéx y',
    });
  });

  it('cancels a prompt without text', () => {
    const prompt = new Prompt({ kind: 'dialog', id: 2, dialog: 'prompt', message: 'Name?' });
    expect(prompt.handle(key('esc')).answer).toEqual({ op: 'dialog', id: 2, ok: false });
  });

  it('wraps long messages to the pane width and keeps the help line', () => {
    const prompt = new Prompt({ kind: 'dialog', id: 3, dialog: 'alert', message: 'x'.repeat(25) });
    const lines = prompt.lines(10, 10).map(plain);
    expect(lines).toEqual(['xxxxxxxxxx', 'xxxxxxxxxx', 'xxxxx', 'Enter: OK']);
  });
});

describe('select prompts', () => {
  const request = {
    kind: 'select' as const,
    id: 9,
    options: ['Alpha', 'Beta', 'Gamma'],
    selected: 1,
  };

  it('starts on the selected option and moves with the arrows', () => {
    const prompt = new Prompt(request);
    expect(plain(prompt.lines(40, 10)[1] ?? '')).toBe('> 2. Beta');
    prompt.handle(key('down'));
    prompt.handle(key('down'));
    expect(prompt.handle(key('enter')).answer).toEqual({ op: 'select', id: 9, index: 0 });
  });

  it('chooses by number', () => {
    const prompt = new Prompt(request);
    prompt.handle(key('3'));
    expect(prompt.handle(key('enter')).answer).toEqual({ op: 'select', id: 9, index: 2 });
  });

  it('cancels with Esc', () => {
    expect(new Prompt(request).handle(key('esc')).answer).toEqual({
      op: 'select',
      id: 9,
      index: -1,
    });
  });

  it('shows a window of a long list around the highlighted option', () => {
    const options = Array.from({ length: 30 }, (_, index) => `Option ${index + 1}`);
    const lines = new Prompt({ kind: 'select', id: 1, options, selected: 20 })
      .lines(40, 6)
      .map(plain);
    expect(lines).toHaveLength(6);
    expect(lines.some((line) => line.startsWith('> 21.'))).toBe(true);
  });
});

describe('drawing', () => {
  it('draws lines at the bottom of the pane and clears them again', () => {
    expect(Prompt.draw(['a', 'b'], 10)).toBe('\x1b[9;1H\x1b[2Ka\x1b[10;1H\x1b[2Kb\x1b[0m');
    expect(Prompt.clear(2, 10)).toBe('\x1b[9;1H\x1b[2K\x1b[10;1H\x1b[2K');
  });
});
