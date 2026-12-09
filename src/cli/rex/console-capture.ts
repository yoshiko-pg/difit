// While the viewer is up the pane is in raw mode on the alternate screen, and a stray
// console.log from the server would draw over the image. This takes over console.log, warn,
// error, info and debug, keeps the latest lines, and appends them to a log file when one is set.
import { appendFileSync } from 'node:fs';
import { format } from 'node:util';

type Method = 'log' | 'warn' | 'error' | 'info' | 'debug';
const METHODS: Method[] = ['log', 'warn', 'error', 'info', 'debug'];

export class ConsoleCapture {
  private readonly lines: string[] = [];
  private saved: Partial<Record<Method, (...args: unknown[]) => void>> | null = null;

  constructor(
    private readonly logFile: string | undefined,
    private readonly limit = 200,
  ) {}

  start(): void {
    if (this.saved) return;
    const saved: Partial<Record<Method, (...args: unknown[]) => void>> = {};
    for (const method of METHODS) {
      saved[method] = console[method];
      console[method] = (...args: unknown[]) => this.record(method, format(...args));
    }
    this.saved = saved;
  }

  stop(): void {
    if (!this.saved) return;
    for (const method of METHODS) {
      const original = this.saved[method];
      if (original) console[method] = original;
    }
    this.saved = null;
  }

  /** Lines of the viewer's own, for the log file only. */
  note(text: string): void {
    this.append(`rex: ${text}`);
  }

  record(method: Method, text: string): void {
    for (const line of text.split('\n')) {
      this.lines.push(`${method}: ${line}`);
    }
    if (this.lines.length > this.limit) this.lines.splice(0, this.lines.length - this.limit);
    this.append(`${method}: ${text}`);
  }

  recent(): string[] {
    return [...this.lines];
  }

  private append(text: string): void {
    if (!this.logFile) return;
    try {
      appendFileSync(this.logFile, `${new Date().toISOString()} ${text}\n`);
    } catch {
      // Logging must never take the viewer down.
    }
  }
}
