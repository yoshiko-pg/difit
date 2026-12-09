// `difit rex pane`: difit drawn inside a Rex terminal pane. The server runs in this process; a
// Swift helper renders the page off-screen and streams frames, which go to the terminal as
// Kitty graphics, one image per cell row. Terminal input goes back to the helper as ops.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { renameSync, writeFileSync } from 'node:fs';
import { homedir, release } from 'node:os';

import open from 'open';

import { startServer } from '../../server/server.js';
import {
  prepareReview,
  ReviewRequestError,
  type PreparedReview,
  type ServerStartOptions,
} from '../review-target.js';

import { rexLineStream, watchForClose } from './close-watch.js';
import { ConsoleCapture } from './console-capture.js';
import {
  GeometryTracker,
  WHEEL_ROWS,
  helperLayout,
  isPlaceholder,
  sameGeometry,
  textZoom,
  type FitMode,
  type Geometry,
  type HelperLayout,
} from './geometry.js';
import { resolveHelper } from './helper-binary.js';
import {
  HELPER_PROTOCOL,
  HelperStreamDecoder,
  encodeOp,
  type HelperEvent,
  type HelperFrame,
  type HelperOp,
} from './helper-protocol.js';
import { InputMapper, isQuitKey } from './input-map.js';
import { InputParser, type InputEvent } from './input-parser.js';
import { Prompt, type PromptRequest } from './prompt.js';
import { createRexRunner, findRexBinary, isExecutableFile } from './rex-cli.js';
import { RowRenderer } from './rows.js';
import {
  QUERY_CELL_SIZE,
  QUERY_TEXT_AREA,
  Terminal,
  installExitHandlers,
  probeGraphics,
  probeMode,
  type ExitReason,
} from './terminal.js';
import { gitNames, paneTitle, titleSequence } from './title.js';
import { createUserZoomSaver, loadUserZoom } from './user-zoom.js';

export interface RexPaneOptions {
  commitish: string;
  compareWith?: string;
  port?: number;
  includeUntracked?: boolean;
  clean?: boolean;
  comment: string[];
  pr?: string;
  mergeBase?: boolean;
  context?: number;
  hold?: boolean;
  readyFile?: string;
  fit: FitMode;
}

/** Rex sends the pane's real size moments after start and in bursts while resizing. */
const SETTLE_MS = 150;
/**
 * Rex starts the program at 80x24 cells of 8x16 px, a placeholder it also reports in band, and
 * reports the real size about 300 ms later, once it lays the pane out. While the size is still
 * the placeholder, the first `resize` waits until this long after start, so the page isn't laid
 * out twice. A pane Rex doesn't lay out yet (as while the display sleeps) starts at the
 * placeholder and is resized when the real report arrives.
 */
const STARTUP_WAIT_MS = 500;
/** A zoom change smaller than this isn't worth a relayout. */
const ZOOM_EPSILON = 1e-3;
/** After fitting the zoom, the font is measured again to log the result. */
const VERIFY_MS = 400;
/** How long a lone ESC waits for the rest of a sequence before it counts as the Escape key. */
const ESCAPE_MS = 25;
const GRAPHICS_TIMEOUT_MS = 1000;
const CLOSE_TIMEOUT_MS = 1500;
/** Leaves room for the page above a long <select> list. */
const MAX_PROMPT_SHARE = 0.5;

export interface EnvironmentFacts {
  platform: NodeJS.Platform;
  /** `os.release()`: the Darwin kernel version. */
  osRelease: string;
  env: NodeJS.ProcessEnv;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
}

export type Preflight = { ok: true } | { ok: false; reason: string };

/** The checks that need no terminal round trip. */
export function checkEnvironment(facts: EnvironmentFacts): Preflight {
  if (facts.platform !== 'darwin') {
    return { ok: false, reason: `the Rex viewer needs macOS, not ${facts.platform}` };
  }
  // Darwin 22 is macOS 13, the helper's deployment target.
  const darwin = Number.parseInt(facts.osRelease.split('.')[0] ?? '', 10);
  if (Number.isFinite(darwin) && darwin < 22) {
    return { ok: false, reason: 'the Rex viewer needs macOS 13 or later' };
  }
  if (facts.env.TMUX) {
    return { ok: false, reason: 'tmux does not pass Kitty graphics through' };
  }
  if (!facts.stdinIsTTY || !facts.stdoutIsTTY) {
    return { ok: false, reason: 'stdin and stdout must both be a terminal' };
  }
  return { ok: true };
}

export const GRAPHICS_FAILURE: Preflight = {
  ok: false,
  reason: `the terminal did not answer a Kitty graphics query within ${GRAPHICS_TIMEOUT_MS / 1000} s`,
};

/** Write-then-rename, so a reader polling for the file never sees half of it. */
function writeAtomically(path: string, content: string): void {
  const staged = `${path}.${process.pid}.tmp`;
  writeFileSync(staged, content);
  renameSync(staged, path);
}

async function fetchComments(url: string): Promise<string> {
  try {
    const response = await fetch(`${url}/api/comments-output`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok ? await response.text() : '';
  } catch {
    return '';
  }
}

interface ServerInfo {
  port: number;
  url: string;
  isEmpty: boolean;
}

function writeReadyFile(readyFile: string | undefined, server: ServerInfo): void {
  if (!readyFile) return;
  writeAtomically(
    readyFile,
    `${JSON.stringify({ port: server.port, url: server.url, pid: process.pid, isEmpty: server.isEmpty })}\n`,
  );
}

function writeCommentsFile(readyFile: string | undefined, comments: string): void {
  if (!readyFile) return;
  try {
    writeAtomically(`${readyFile}.comments`, comments);
  } catch {
    // The reader may have removed its temp directory already.
  }
}

export async function runRexPane(options: RexPaneOptions): Promise<void> {
  let prepared: PreparedReview;
  try {
    prepared = await prepareReview({
      commitish: options.commitish,
      ...(options.compareWith ? { compareWith: options.compareWith } : {}),
      ...(options.pr ? { pr: options.pr } : {}),
      ...(options.mergeBase ? { mergeBase: true } : {}),
      ...(options.context !== undefined ? { context: options.context } : {}),
      comment: options.comment,
      ...(options.includeUntracked ? { includeUntracked: true } : {}),
      // A ready file means an agent opened the pane, and nobody may be there to answer.
      askAboutUntracked: !options.readyFile,
    });
  } catch (error) {
    if (!(error instanceof ReviewRequestError)) throw error;
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
  const serverOptions: ServerStartOptions = {
    ...prepared.serverOptions,
    preferredPort: options.port,
    clearComments: options.clean,
  };

  const environment = checkEnvironment({
    platform: process.platform,
    osRelease: release(),
    env: process.env,
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
  });
  if (!environment.ok) return runInBrowser(environment.reason, serverOptions, options);

  const helper = await resolveHelper({ notice: (message) => process.stderr.write(`${message}\n`) });
  if (!helper.ok) return runInBrowser(helper.reason, serverOptions, options);

  const pane = new PaneSession(options, serverOptions, helper.path);
  const supported = await pane.probe();
  if (!supported.ok) return runInBrowser(supported.reason, serverOptions, options);
  await pane.start();
}

/** The plain `difit` flow: the review opens in the browser and Ctrl+C prints the comments. */
async function runInBrowser(
  reason: string,
  serverOptions: ServerStartOptions,
  options: RexPaneOptions,
): Promise<void> {
  console.log(`difit: ${reason}; opening the review in the browser instead.`);
  const { port, url, isEmpty } = await startServer({
    ...serverOptions,
    openBrowser: true,
    // The server exits by itself once the tab closes; the opener still wants the comments.
    onShutdown: (comments) => writeCommentsFile(options.readyFile, comments),
  });
  writeReadyFile(options.readyFile, { port, url, isEmpty: isEmpty ?? false });
  console.log(`\n🚀 difit server started on ${url}`);
  if (isEmpty) {
    console.log('\n! \x1b[33mNo differences found. Browser will not open automatically.\x1b[0m');
    console.log(`   Server is running at ${url} if you want to check manually.\n`);
  }
  console.log('\nPress Ctrl+C to stop the server');
  process.on('SIGINT', () => {
    void (async () => {
      const comments = await fetchComments(url);
      if (comments.trim()) console.log(comments);
      writeCommentsFile(options.readyFile, comments);
      process.exit(0);
    })();
  });
}

class PaneSession {
  private readonly stdin = process.stdin;
  private readonly stdout = process.stdout;
  private readonly terminal = new Terminal({ stdin: this.stdin, stdout: this.stdout });
  private readonly parser = new InputParser();
  private readonly mapper = new InputMapper();
  private readonly geometryTracker = new GeometryTracker();
  private readonly capture: ConsoleCapture;
  private readonly listeners = new Set<(event: InputEvent) => void>();
  private readonly logFile: string | undefined;

  private server: ServerInfo | null = null;
  private child: ChildProcessWithoutNullStreams | null = null;
  private readonly decoder = new HelperStreamDecoder();
  private geometry: Geometry | null = null;
  private layout: HelperLayout | null = null;
  private renderer: RowRenderer | null = null;
  private lastFrame: HelperFrame | null = null;
  private pixelMouse = false;
  private prompt: Prompt | null = null;
  private readonly promptQueue: PromptRequest[] = [];
  private promptRows = 0;
  private settleTimer: NodeJS.Timeout | null = null;
  private escapeTimer: NodeJS.Timeout | null = null;
  private state: 'probing' | 'running' | 'quitting' | 'browser' = 'probing';
  private closed: (() => void) | null = null;
  private stopCloseWatch: (() => void) | null = null;
  /** The zoom the person set in an earlier pane, handed to the helper at start. */
  private userZoom: number | null = null;
  private readonly saveUserZoom = createUserZoomSaver();
  private stats = { frames: 0, dropped: 0, uploaded: 0, reused: 0 };
  private startedAt = 0;
  /** The diff font's advance in CSS pixels, from the helper's last `metrics`. */
  private advance: number | null = null;
  private lineHeight = 0;
  private sentZoom: number | null = null;
  private verifyTimer: NodeJS.Timeout | null = null;
  private verifyLeft = 0;
  /** Mode 1016 should report device pixels, as `CSI 16 t` does; logged so a run can show it. */
  private mouseSeen = { first: false, maxX: 0, maxY: 0 };

  private readonly onData = (chunk: Buffer): void => this.receive(chunk);

  constructor(
    private readonly options: RexPaneOptions,
    private readonly serverOptions: ServerStartOptions,
    private readonly helperPath: string,
  ) {
    this.logFile = process.env.DIFIT_REX_LOG || undefined;
    this.capture = new ConsoleCapture(this.logFile);
  }

  private write(text: string, done?: () => void): void {
    if (done) this.stdout.write(text, () => done());
    else this.stdout.write(text);
  }

  private subscribe = (listener: (event: InputEvent) => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Raw mode and the capability checks. Leaves the terminal as it found it on failure. */
  async probe(): Promise<Preflight> {
    this.terminal.setRaw();
    this.stdin.on('data', this.onData);
    const write = (text: string): void => this.write(text);
    const graphics = await probeGraphics(write, this.subscribe, GRAPHICS_TIMEOUT_MS);
    if (!graphics) {
      this.stdin.off('data', this.onData);
      this.terminal.restore();
      return GRAPHICS_FAILURE;
    }
    this.pixelMouse = await probeMode(write, this.subscribe, 1016);
    return { ok: true };
  }

  async start(): Promise<void> {
    this.capture.start();
    this.capture.note(`started, helper ${this.helperPath}, pixel mouse ${this.pixelMouse}`);
    installExitHandlers(
      () => {
        this.child?.kill();
        this.stopCloseWatch?.();
        this.terminal.restore();
      },
      (reason, error) => this.onExit(reason, error),
    );
    this.stdout.on('error', () => this.onExit('SIGHUP'));

    const { port, url, isEmpty } = await startServer({
      ...this.serverOptions,
      openBrowser: false,
      keepAlive: true,
    });
    this.server = { port, url, isEmpty: isEmpty ?? false };
    this.capture.note(`server on ${url}`);
    writeReadyFile(this.options.readyFile, this.server);
    this.watchClose();
    this.userZoom = await loadUserZoom();

    process.title = 'difit';
    const cwd = this.serverOptions.repoPath ?? process.cwd();
    const title = paneTitle(
      {
        commitish: this.options.commitish,
        ...(this.options.compareWith ? { compareWith: this.options.compareWith } : {}),
        ...(this.options.pr ? { pr: this.options.pr } : {}),
      },
      gitNames(cwd),
    );
    this.capture.note(`title ${title}`);
    this.terminal.enter();
    this.write(`${titleSequence(title)}\x1b[2J`);
    this.state = 'running';

    this.startedAt = performance.now();
    this.stdout.on('resize', () => this.onWindowChange());
    this.onWindowChange();
    this.spawnHelper(url);
  }

  // MARK: geometry

  private onWindowChange(): void {
    this.capture.note(`SIGWINCH ${this.stdout.columns}x${this.stdout.rows}`);
    this.geometryTracker.setCells(this.stdout.columns, this.stdout.rows);
    // Re-asked on every change: the cell size changes with the font size, and Rex's first
    // answer may be a placeholder.
    this.write(`${QUERY_CELL_SIZE}${QUERY_TEXT_AREA}`);
    this.scheduleSettle();
  }

  private scheduleSettle(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    const startup =
      !this.geometry && isPlaceholder(this.geometryTracker.current())
        ? STARTUP_WAIT_MS - (performance.now() - this.startedAt)
        : 0;
    this.settleTimer = setTimeout(
      () => {
        this.settleTimer = null;
        this.applyGeometry();
      },
      Math.max(SETTLE_MS, startup),
    );
  }

  private applyGeometry(): void {
    if (this.state !== 'running') return;
    const next = this.geometryTracker.current();
    if (!next || sameGeometry(next, this.geometry)) return;
    this.geometry = next;
    const previous = this.renderer;
    this.renderer = new RowRenderer({ cellHeight: next.cellHeight });
    this.lastFrame = null;
    this.write(`${previous?.reset() ?? ''}\x1b[2J`);
    this.drawPrompt();
    this.layout = helperLayout(next, this.options.fit);
    const { width, height, scale } = this.layout;
    this.capture.note(
      `geometry ${next.columns}x${next.rows} cells of ${next.cellWidth}x${next.cellHeight} px ` +
        `after ${(performance.now() - this.startedAt).toFixed(0)} ms, fit ${this.options.fit}, ` +
        `frame ${width}x${height}, scale ${scale.toFixed(4)}, page ${Math.round(width / scale)}x${Math.round(height / scale)} CSS px at zoom 1`,
    );
    this.send({ op: 'resize', width, height, scale });
    if (this.fitZoom()) this.scheduleVerify();
  }

  /** With fit text: zooms the page so one character of the diff font is one cell wide. */
  private fitZoom(): boolean {
    const geometry = this.geometry;
    const layout = this.layout;
    if (this.options.fit !== 'text' || !geometry || !layout || this.advance === null) return false;
    const zoom = textZoom(geometry.cellWidth, layout.scale, this.advance);
    if (zoom === null) return false;
    if (this.sentZoom !== null && Math.abs(zoom - this.sentZoom) < ZOOM_EPSILON) return false;
    this.sentZoom = zoom;
    const charPx = this.advance * zoom * layout.scale;
    const rowPx = this.lineHeight * zoom * layout.scale;
    this.capture.note(
      `zoom ${zoom.toFixed(4)}: a character is ${charPx.toFixed(2)} px for a ${geometry.cellWidth} px cell, ` +
        `a code line ${rowPx.toFixed(2)} px for a ${geometry.cellHeight} px row, page ` +
        `${Math.round(layout.width / layout.scale / zoom)}x${Math.round(layout.height / layout.scale / zoom)} CSS px`,
    );
    this.send({ op: 'zoom', factor: zoom });
    return true;
  }

  private measure(): void {
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    this.verifyTimer = null;
    this.send({ op: 'measure' });
  }

  /** Measures again once the new zoom has laid out, so the log shows the size it produced. */
  private scheduleVerify(): void {
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    this.verifyTimer = setTimeout(() => this.measure(), VERIFY_MS);
  }

  private onMetrics(event: Extract<HelperEvent, { event: 'metrics' }>): void {
    const layout = this.layout;
    const geometry = this.geometry;
    const actual =
      layout && geometry
        ? `: a character is ${(event.advance * event.zoom * layout.scale).toFixed(2)} px for a ` +
          `${geometry.cellWidth} px cell`
        : '';
    this.capture.note(
      `metrics from ${event.source}: advance ${event.advance.toFixed(4)} CSS px, line height ` +
        `${event.lineHeight} CSS px, at zoom ${event.zoom.toFixed(4)}${actual}`,
    );
    this.advance = event.advance;
    this.lineHeight = event.lineHeight;
    // Only the first fit after a load is checked again: a check that moved the zoom would
    // otherwise ask for another.
    if (this.fitZoom() && this.verifyLeft > 0) {
      this.verifyLeft--;
      this.scheduleVerify();
    }
  }

  // MARK: helper

  private spawnHelper(url: string): void {
    const env: NodeJS.ProcessEnv = { ...process.env, DIFIT_REX_URL: url };
    // The helper truncates its log on start, so it gets a file of its own.
    if (this.logFile) env.DIFIT_REX_LOG = `${this.logFile}.helper`;
    else delete env.DIFIT_REX_LOG;
    if (this.userZoom !== null) env.DIFIT_REX_USER_ZOOM = String(this.userZoom);
    else delete env.DIFIT_REX_USER_ZOOM;
    const child = spawn(this.helperPath, [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    child.stdin.on('error', () => {});
    // WebKit writes diagnostics to stderr; on the pane they would draw over the image.
    child.stderr.on('data', (chunk: Buffer) =>
      this.capture.note(`helper stderr: ${chunk.toString().trimEnd()}`),
    );
    child.stdout.on('data', (chunk: Buffer) => {
      for (const message of this.decoder.push(chunk)) {
        if (message.type === 'frame') this.onFrame(message.frame);
        else this.onHelperEvent(message.event);
      }
    });
    child.on('error', (error) => this.fail(`the viewer helper could not start: ${error.message}`));
    child.on('exit', (code, signal) => {
      this.child = null;
      this.closed?.();
      if (this.state === 'running') {
        this.fail(`the viewer helper exited (${signal ?? `code ${code ?? '?'}`})`);
      }
    });
  }

  private send(op: HelperOp): void {
    if (this.child && !this.child.stdin.destroyed) this.child.stdin.write(encodeOp(op));
  }

  private onHelperEvent(event: HelperEvent): void {
    switch (event.event) {
      case 'ready':
        this.capture.note(`helper ready, protocol ${event.protocol}`);
        if (event.protocol !== HELPER_PROTOCOL) {
          this.fail(`the viewer helper speaks protocol ${event.protocol}, not ${HELPER_PROTOCOL}`);
        }
        return;
      case 'loaded':
        this.capture.note(`page loaded ${event.url}`);
        if (this.options.fit === 'text') {
          // A reload may come with other font settings; measure afresh.
          this.sentZoom = null;
          this.verifyLeft = 1;
          this.measure();
        }
        return;
      case 'metrics':
        this.onMetrics(event);
        return;
      case 'title':
        return;
      case 'dialog':
        this.openPrompt({
          kind: 'dialog',
          id: event.id,
          dialog: event.kind,
          message: event.message,
          ...(event.default === undefined ? {} : { default: event.default }),
        });
        return;
      case 'select':
        this.openPrompt({
          kind: 'select',
          id: event.id,
          options: event.options,
          selected: event.selected,
        });
        return;
      case 'clipboard':
        // OSC 52 puts the copy on the clipboard of the machine Rex runs on, also over ssh.
        this.write(`\x1b]52;c;${Buffer.from(event.text, 'utf8').toString('base64')}\x1b\\`);
        return;
      case 'user_zoom':
        this.capture.note(`user zoom ${event.factor.toFixed(4)}`);
        void this.saveUserZoom(event.factor).then((saved) => {
          if (!saved) this.capture.note('could not save the user zoom');
        });
        return;
      case 'failed':
        this.fail(event.message);
        return;
      case 'closed':
        this.closed?.();
        return;
      case 'unknown':
        this.capture.note(`unknown helper event ${event.raw.slice(0, 200)}`);
        return;
    }
  }

  private onFrame(frame: HelperFrame): void {
    const ack = (): void => this.send({ op: 'ack', seq: frame.seq });
    const renderer = this.renderer;
    const expected = this.layout;
    if (
      this.state !== 'running' ||
      !renderer ||
      !expected ||
      frame.width !== expected.width ||
      frame.height !== expected.height
    ) {
      // Captured before a resize reached the helper.
      this.stats.dropped++;
      ack();
      return;
    }
    const started = performance.now();
    const result = renderer.draw(frame, this.promptRows);
    this.lastFrame = frame;
    this.stats.frames++;
    this.stats.uploaded += result.uploaded;
    this.stats.reused += result.reused;
    const encodeMs = performance.now() - started;
    this.write(result.output, () => {
      ack();
      if (frame.seq <= 5 || frame.seq % 50 === 0 || result.uploaded > 0) {
        this.capture.note(
          `frame ${frame.seq} ${frame.width}x${frame.height}: ${result.rows} rows, uploaded ${result.uploaded}, ` +
            `reused ${result.reused}, unchanged ${result.unchanged}, freed ${result.freed}, ` +
            `${(result.output.length / 1024).toFixed(0)} KiB, encode ${encodeMs.toFixed(1)} ms, ` +
            `total ${(performance.now() - started).toFixed(1)} ms`,
        );
      }
    });
  }

  // MARK: input

  private receive(chunk: Buffer): void {
    if (this.escapeTimer) {
      clearTimeout(this.escapeTimer);
      this.escapeTimer = null;
    }
    this.dispatch(this.parser.push(chunk));
    if (this.parser.pending) {
      this.escapeTimer = setTimeout(() => {
        this.escapeTimer = null;
        this.dispatch(this.parser.flush());
      }, ESCAPE_MS);
    }
  }

  private dispatch(events: InputEvent[]): void {
    const forHelper: InputEvent[] = [];
    for (const event of events) {
      for (const listener of [...this.listeners]) listener(event);
      if (this.state !== 'running') continue;
      switch (event.type) {
        case 'resize':
          this.capture.note(
            `size report ${event.columns}x${event.rows} cells, ${event.widthPx}x${event.heightPx} px`,
          );
          this.geometryTracker.setReport(event.columns, event.rows, event.widthPx, event.heightPx);
          this.scheduleSettle();
          continue;
        case 'cell-size':
          this.capture.note(`cell size ${event.widthPx}x${event.heightPx} px`);
          this.geometryTracker.setCellSize(event.widthPx, event.heightPx);
          this.scheduleSettle();
          continue;
        case 'mouse':
        case 'wheel':
          this.noteMouse(event.x, event.y);
          break;
        case 'text-area':
        case 'mode-report':
        case 'device-attributes':
        case 'keyboard-flags':
        case 'graphics':
          continue;
        default:
          break;
      }
      if (isQuitKey(event)) {
        void this.quit();
        return;
      }
      if (this.prompt) {
        this.forward(forHelper);
        forHelper.length = 0;
        this.onPromptInput(event);
        continue;
      }
      forHelper.push(event);
    }
    this.forward(forHelper);
  }

  private noteMouse(x: number, y: number): void {
    const seen = this.mouseSeen;
    seen.maxX = Math.max(seen.maxX, x);
    seen.maxY = Math.max(seen.maxY, y);
    if (seen.first) return;
    seen.first = true;
    const geometry = this.geometry;
    this.capture.note(
      `first mouse report at ${x},${y} (${this.pixelMouse ? 'pixels' : 'cells'}), pane ` +
        (geometry
          ? `${geometry.columns * geometry.cellWidth}x${geometry.rows * geometry.cellHeight} px`
          : 'size unknown'),
    );
  }

  private forward(events: InputEvent[]): void {
    const geometry = this.geometry;
    const layout = this.layout;
    if (events.length === 0 || !geometry || !layout) return;
    const { width, height } = layout;
    const mapped = this.mapper.map(events, {
      pixelMouse: this.pixelMouse,
      cellWidth: geometry.cellWidth,
      cellHeight: geometry.cellHeight,
      width,
      height,
      wheelStep: WHEEL_ROWS * geometry.cellHeight,
    });
    for (const op of mapped.ops) this.send(op);
    if (mapped.quit) void this.quit();
  }

  // MARK: prompts

  private openPrompt(request: PromptRequest): void {
    if (this.prompt) {
      this.promptQueue.push(request);
      return;
    }
    this.prompt = new Prompt(request);
    this.redrawWithPrompt();
  }

  private onPromptInput(event: InputEvent): void {
    const prompt = this.prompt;
    if (!prompt) return;
    const result = prompt.handle(event);
    if (result.answer) {
      this.send(result.answer);
      this.prompt = null;
      const next = this.promptQueue.shift();
      if (next) this.prompt = new Prompt(next);
      this.redrawWithPrompt();
      return;
    }
    if (result.redraw) this.redrawWithPrompt();
  }

  private promptLines(): string[] {
    const geometry = this.geometry;
    if (!this.prompt || !geometry) return [];
    return this.prompt.lines(
      geometry.columns,
      Math.max(2, Math.floor(geometry.rows * MAX_PROMPT_SHARE)),
    );
  }

  private drawPrompt(): void {
    const geometry = this.geometry;
    if (!geometry) return;
    const lines = this.promptLines();
    this.promptRows = lines.length;
    if (lines.length > 0) this.write(Prompt.draw(lines, geometry.rows));
  }

  /** Gives the prompt's rows back to the page, or takes them, and redraws both. */
  private redrawWithPrompt(): void {
    const geometry = this.geometry;
    if (!geometry) return;
    const before = this.promptRows;
    const lines = this.promptLines();
    this.promptRows = lines.length;
    if (before > lines.length) this.write(Prompt.clear(before, geometry.rows));
    if (this.renderer && this.lastFrame) {
      this.write(this.renderer.draw(this.lastFrame, this.promptRows).output);
    }
    if (lines.length > 0) this.write(Prompt.draw(lines, geometry.rows));
  }

  // MARK: shutdown

  private onExit(reason: ExitReason, error?: unknown): void {
    if (reason === 'error') {
      this.capture.note(
        `error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
      );
      this.capture.stop();
      process.stderr.write(
        `difit: ${error instanceof Error ? error.message : String(error)}\n${this.capture.recent().slice(-10).join('\n')}\n`,
      );
      process.exit(1);
    }
    if (reason === 'SIGHUP') {
      this.leave();
      return;
    }
    if (this.state === 'browser') {
      void this.finish(true);
      return;
    }
    void this.quit();
  }

  /** The pane is gone. Hand the comments to whoever opened it, then leave. */
  private leave(): void {
    this.state = 'quitting';
    this.child?.kill();
    void this.finish(false);
  }

  /**
   * A pane closed from Rex's UI is hung up only after Rex's minute-long undo window, so the
   * server would hold its port that long. Watching Rex's events ends it at once; undoing the
   * close then brings back a pane whose review has ended.
   */
  private watchClose(): void {
    const block = process.env.REX_BLOCK;
    const binary = findRexBinary({
      env: process.env,
      platform: process.platform,
      home: homedir(),
      isExecutable: isExecutableFile,
    });
    if (!block || !binary) return;
    void watchForClose(
      block,
      {
        rex: createRexRunner(binary),
        stream: rexLineStream(binary),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      },
      () => {
        this.capture.note('Rex closed the pane');
        this.leave();
      },
    ).then((stop) => {
      if (this.state === 'quitting') stop?.();
      else this.stopCloseWatch = stop;
      if (!stop) this.capture.note(`no session found for ${block}; not watching for a close`);
    });
  }

  private async quit(): Promise<void> {
    if (this.state === 'quitting' || this.state === 'browser') return;
    this.state = 'quitting';
    const geometry = this.geometry;
    this.capture.note(
      `quitting after ${this.stats.frames} frames (${this.stats.dropped} dropped), ` +
        `${this.stats.uploaded} rows uploaded, ${this.stats.reused} reused; mouse reached ` +
        `${this.mouseSeen.maxX},${this.mouseSeen.maxY} in a pane of ` +
        (geometry
          ? `${geometry.columns * geometry.cellWidth}x${geometry.rows * geometry.cellHeight} px`
          : 'unknown size'),
    );
    if (this.child) {
      const child = this.child;
      const closed = new Promise<void>((resolve) => {
        this.closed = resolve;
      });
      this.send({ op: 'close' });
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, CLOSE_TIMEOUT_MS))]);
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    if (this.stdout.writableLength > 0) {
      await Promise.race([
        once(this.stdout, 'drain'),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]);
    }
    this.stdin.off('data', this.onData);
    this.terminal.restore();
    await this.finish(true);
  }

  /** Prints and hands over the comments, waits for a key with --hold, and exits. */
  private async finish(print: boolean): Promise<void> {
    const comments = this.server ? await fetchComments(this.server.url) : '';
    writeCommentsFile(this.options.readyFile, comments);
    this.capture.note(`exit, ${comments.length} characters of comments`);
    if (print) {
      if (comments.trim()) this.stdout.write(`${comments.trimEnd()}\n`);
      if (this.options.hold && comments.trim()) {
        this.stdout.write('\nPress any key to close');
        this.terminal.setRaw();
        await once(this.stdin, 'data');
        this.terminal.restore();
        this.stdout.write('\n');
      }
    }
    this.capture.stop();
    process.exit(0);
  }

  /** The viewer stopped mid-review: carry on in the browser on the same server. */
  private fail(reason: string): void {
    if (this.state !== 'running') {
      this.capture.note(`after shutdown: ${reason}`);
      return;
    }
    this.state = 'browser';
    this.capture.note(`failed: ${reason}`);
    this.child?.kill();
    this.stdin.off('data', this.onData);
    this.terminal.restore();
    this.capture.stop();
    const url = this.server?.url;
    process.stdout.write(`difit: the Rex viewer stopped (${reason}).\n`);
    if (!url) {
      process.exit(1);
    }
    process.stdout.write(
      `Opening ${url} in the browser. Press Ctrl+C to finish and print comments.\n`,
    );
    open(url).catch(() => process.stdout.write(`Open ${url} in a browser to continue.\n`));
  }
}
