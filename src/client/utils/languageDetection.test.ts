import { describe, it, expect } from 'vitest';

import { isWholeFileHighlightExtension } from './languageDetection';

describe('languageDetection', () => {
  describe('isWholeFileHighlightExtension', () => {
    it('returns true for component-style extensions', () => {
      expect(isWholeFileHighlightExtension('src/App.vue')).toBe(true);
      expect(isWholeFileHighlightExtension('src/App.svelte')).toBe(true);
      expect(isWholeFileHighlightExtension('pages/index.astro')).toBe(true);
    });

    it('returns true for recognized source code languages', () => {
      expect(isWholeFileHighlightExtension('src/Main.java')).toBe(true);
      expect(isWholeFileHighlightExtension('src/app.ts')).toBe(true);
      expect(isWholeFileHighlightExtension('src/app.tsx')).toBe(true);
      expect(isWholeFileHighlightExtension('main.js')).toBe(true);
      expect(isWholeFileHighlightExtension('index.html')).toBe(true);
      expect(isWholeFileHighlightExtension('styles.css')).toBe(true);
      expect(isWholeFileHighlightExtension('README.md')).toBe(true);
      expect(isWholeFileHighlightExtension('Dockerfile')).toBe(true);
    });

    it('is case-insensitive', () => {
      expect(isWholeFileHighlightExtension('Component.VUE')).toBe(true);
      expect(isWholeFileHighlightExtension('Component.SVELTE')).toBe(true);
      expect(isWholeFileHighlightExtension('Service.JAVA')).toBe(true);
    });

    it('returns false for plain text or unknown extensions', () => {
      expect(isWholeFileHighlightExtension('notes.txt')).toBe(false);
      expect(isWholeFileHighlightExtension('archive.unknownext')).toBe(false);
      expect(isWholeFileHighlightExtension('LICENSE')).toBe(false);
      expect(isWholeFileHighlightExtension('')).toBe(false);
    });
  });
});
