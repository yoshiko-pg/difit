// Dev check for the Rex helper (not shipped). Drives dist/native/difit-rex-webview over its
// stdin/stdout protocol and asserts on what comes back.
//
//   node scripts/rex-helper-smoke.mjs <url>     frames, scrolling, hover, font metrics and close
//                                               against a page (a difit server for the metrics)
//   node scripts/rex-helper-smoke.mjs --fixture dialogs, <select>, text and keys, paste ordering,
//                                               measure and zoom on a local page
//
// Set DIFIT_REX_HELPER to test another binary. The helper's log goes to a temp file, printed.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helperPath =
  process.env.DIFIT_REX_HELPER ?? path.join(root, 'dist', 'native', 'difit-rex-webview');
const argv = process.argv.slice(2);
const fixtureMode = argv.includes('--fixture');
const target = argv.find((a) => !a.startsWith('--'));
if (!fixtureMode && !target) {
  console.error('usage: node scripts/rex-helper-smoke.mjs <url> | --fixture');
  process.exit(2);
}

const WIDTH = 1200;
const HEIGHT = 800;
const SCALE = 2;
const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startHelper(url, env = {}) {
  const logPath = path.join(os.tmpdir(), `difit-rex-smoke-${process.pid}.log`);
  const child = spawn(helperPath, [], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, DIFIT_REX_URL: url, DIFIT_REX_LOG: logPath, ...env },
  });
  const events = [];
  const frames = [];
  const waiters = new Set();
  let buffer = Buffer.alloc(0);
  const notify = () => {
    for (const waiter of waiters) waiter();
  };
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 5 && buffer.length >= 5 + buffer.readUInt32LE(1)) {
      const kind = String.fromCharCode(buffer[0]);
      const body = buffer.subarray(5, 5 + buffer.readUInt32LE(1));
      buffer = buffer.subarray(5 + body.length);
      if (kind === 'J') {
        events.push(JSON.parse(body.toString('utf8')));
      } else if (kind === 'F') {
        const seq = body.readUInt32LE(0);
        frames.push({
          seq,
          width: body.readUInt32LE(4),
          height: body.readUInt32LE(8),
          bytes: body.length - 12,
          hash: createHash('sha1').update(body.subarray(12)).digest('hex'),
        });
        // Acknowledged at once: this harness has no terminal to flush.
        helper.send({ op: 'ack', seq });
      } else {
        events.push({ event: `unknown kind ${kind}` });
      }
      notify();
    }
  });
  const exited = new Promise((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal })),
  );
  const helper = {
    child,
    events,
    frames,
    logPath,
    exited,
    send: (op) => child.stdin.write(`${JSON.stringify(op)}\n`),
    /** Resolves with the first value `pick` returns, or null after `ms`. */
    until(pick, ms = 5000) {
      return new Promise((resolve) => {
        const test = () => {
          const value = pick();
          if (value === undefined || value === null || value === false) return;
          waiters.delete(test);
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => {
          waiters.delete(test);
          resolve(null);
        }, ms);
        waiters.add(test);
        test();
      });
    },
    event(name, since = 0, ms = 5000) {
      return helper.until(() => events.slice(since).find((e) => e.event === name), ms);
    },
  };
  return helper;
}

async function close(helper) {
  helper.send({ op: 'close' });
  const closed = await helper.event('closed', 0, 3000);
  const exit = await Promise.race([helper.exited, sleep(3000).then(() => null)]);
  check('closed event', closed);
  check('exit code 0 after close', exit && exit.code === 0, JSON.stringify(exit));
}

async function frameSession(url) {
  const helper = startHelper(url);
  helper.send({ op: 'resize', width: WIDTH, height: HEIGHT, scale: SCALE });
  const ready = await helper.event('ready');
  check('ready with protocol 1', ready && ready.protocol === 1, JSON.stringify(ready));
  check('loaded', await helper.event('loaded', 0, 15000));
  await helper.until(() => helper.frames.length >= 1, 5000);
  await sleep(800);
  let scrolled = 0;
  for (let i = 0; i < 3; i++) {
    const before = helper.frames.length;
    helper.send({ op: 'scroll', x: WIDTH / 2, y: HEIGHT / 2, dx: 0, dy: 300, mods: [] });
    if (await helper.until(() => helper.frames.length > before, 2000)) scrolled++;
    await sleep(200);
  }
  check('each scroll yields a new frame', scrolled === 3, `${scrolled}/3`);
  let mark = helper.events.length;
  helper.send({ op: 'measure' });
  const metrics = await helper.event('metrics', mark, 8000);
  check(
    'measure finds the diff table and a monospace advance',
    metrics && metrics.source === 'diff' && metrics.advance > 4 && metrics.advance < 14,
    JSON.stringify(metrics),
  );
  helper.send({
    op: 'mouse',
    action: 'move',
    button: 'left',
    x: WIDTH / 2,
    y: HEIGHT / 3,
    mods: [],
  });
  await sleep(300);
  const frames = helper.frames;
  const sized = frames.every(
    (f) => f.width === WIDTH && f.height === HEIGHT && f.bytes === WIDTH * HEIGHT * 3,
  );
  const distinct = new Set(frames.map((f) => f.hash)).size;
  check('at least 3 frames', frames.length >= 3, `${frames.length} frames`);
  check('frame sizes match the resize', sized, `${WIDTH}x${HEIGHT}`);
  check(
    'content changes between frames',
    distinct >= 3 && frames.every((f, i) => i === 0 || f.hash !== frames[i - 1].hash),
    `${distinct} distinct`,
  );
  check(
    'sequence numbers increase',
    frames.every((f, i) => f.seq === i + 1),
  );
  await close(helper);
  return helper;
}

const FIXTURE = `<!doctype html>
<html><head><title>Rex fixture</title><style>
  body { margin: 0; font: 16px sans-serif; }
  #confirm, #prompt, #alert { position: absolute; top: 20px; width: 200px; height: 40px; }
  #confirm { left: 20px; } #prompt { left: 240px; } #alert { left: 460px; }
  #sel { position: absolute; left: 20px; top: 100px; width: 200px; height: 30px; }
  #ta { position: absolute; left: 20px; top: 160px; width: 300px; height: 100px; }
  .nav { position: absolute; top: 300px; width: 100px; height: 40px; display: block; }
  #custom { left: 20px; } #file { left: 130px; } #otherport { left: 240px; } #popup { left: 350px; }
  #blank { left: 460px; }
  #alive { position: absolute; left: 360px; top: 160px; width: 200px; height: 40px; }
  table.font-mono { position: absolute; left: 20px; top: 360px; font: 20px Menlo; line-height: 25px; }
</style></head><body>
<button id="confirm">confirm</button><button id="prompt">prompt</button><button id="alert">alert</button>
<select id="sel"><option value="a">Alpha</option><option value="b">Beta</option><option value="c">Gamma</option></select>
<textarea id="ta"></textarea>
<a class="nav" id="custom" href="foo://x">custom scheme</a>
<a class="nav" id="file" href="file:///etc/hosts">file link</a>
<button class="nav" id="otherport">other port</button>
<button class="nav" id="popup">window.open</button>
<a class="nav" id="blank" href="foo://blank" target="_blank">new window</a>
<button id="alive">alive</button>
<table class="font-mono"><tbody><tr><td>const x = 1;</td></tr></tbody></table>
<script>
  // Numbered: concurrent fetches can reach the server out of order.
  let sent = 0;
  const report = (o) => fetch('/report', { method: 'POST', body: JSON.stringify({ ...o, n: ++sent }) });
  document.getElementById('confirm').onclick = () => report({ confirm: confirm('Delete all?') });
  document.getElementById('prompt').onclick = () => report({ prompt: prompt('Name?', 'def') });
  document.getElementById('alert').onclick = () => { alert('Hi'); report({ alert: 'returned' }); };
  const sel = document.getElementById('sel');
  sel.addEventListener('input', () => report({ selectInput: sel.value }));
  sel.addEventListener('change', () => report({ select: sel.value }));
  const ta = document.getElementById('ta');
  ta.addEventListener('input', () => report({ text: ta.value }));
  ta.addEventListener('focus', () => report({ taFocused: document.activeElement === ta }));
  document.getElementById('otherport').onclick = () => { location.href = 'http://127.0.0.1:1/'; };
  document.getElementById('popup').onclick = () => window.open('https://example.com/');
  document.getElementById('alive').onclick = () => report({ alive: location.href });
</script></body></html>`;

async function fixtureSession() {
  const reports = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/report') {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        reports.push(JSON.parse(body));
        reports.sort((a, b) => a.n - b.n);
        notifyReports();
        res.end('ok');
      });
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end(FIXTURE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const helper = startHelper(`http://127.0.0.1:${port}/`);
  let notifyReports = () => {};
  const report = (key, ms = 3000) =>
    new Promise((resolve) => {
      const find = () => reports.findLast((r) => key in r);
      const timer = setTimeout(() => resolve(find() ?? null), ms);
      notifyReports = () => {
        const hit = find();
        if (hit) {
          clearTimeout(timer);
          resolve(hit);
        }
      };
      notifyReports();
    });
  // CSS pixels to frame pixels. The viewport is WIDTH/SCALE x HEIGHT/SCALE (600x400) CSS pixels.
  const click = (x, y) => {
    helper.send({
      op: 'mouse',
      action: 'down',
      button: 'left',
      x: x * SCALE,
      y: y * SCALE,
      mods: [],
    });
    helper.send({
      op: 'mouse',
      action: 'up',
      button: 'left',
      x: x * SCALE,
      y: y * SCALE,
      mods: [],
    });
  };

  helper.send({ op: 'resize', width: WIDTH, height: HEIGHT, scale: SCALE });
  check('fixture loaded', await helper.event('loaded', 0, 15000));
  const title = await helper.event('title');
  check('title event', title && title.title === 'Rex fixture', JSON.stringify(title));
  await sleep(300);

  let mark = helper.events.length;
  click(120, 40);
  const confirmEvent = await helper.event('dialog', mark);
  check(
    'confirm() -> dialog event',
    confirmEvent && confirmEvent.kind === 'confirm' && confirmEvent.message === 'Delete all?',
    JSON.stringify(confirmEvent),
  );
  if (confirmEvent) helper.send({ op: 'dialog', id: confirmEvent.id, ok: true });
  const confirmed = await report('confirm');
  check(
    'dialog op answers confirm()',
    confirmed && confirmed.confirm === true,
    JSON.stringify(confirmed),
  );

  mark = helper.events.length;
  click(340, 40);
  const promptEvent = await helper.event('dialog', mark);
  check(
    'prompt() -> dialog event with default',
    promptEvent && promptEvent.kind === 'prompt' && promptEvent.default === 'def',
    JSON.stringify(promptEvent),
  );
  if (promptEvent) helper.send({ op: 'dialog', id: promptEvent.id, ok: true, text: 'Sam' });
  const prompted = await report('prompt');
  check(
    'dialog op answers prompt()',
    prompted && prompted.prompt === 'Sam',
    JSON.stringify(prompted),
  );

  mark = helper.events.length;
  click(560, 40);
  const alertEvent = await helper.event('dialog', mark);
  check(
    'alert() -> dialog event',
    alertEvent && alertEvent.kind === 'alert',
    JSON.stringify(alertEvent),
  );
  if (alertEvent) helper.send({ op: 'dialog', id: alertEvent.id, ok: true });
  check('dialog op releases alert()', await report('alert'));

  mark = helper.events.length;
  click(120, 115);
  const selectEvent = await helper.event('select', mark);
  check(
    '<select> press -> select event',
    selectEvent &&
      JSON.stringify(selectEvent.options) === '["Alpha","Beta","Gamma"]' &&
      selectEvent.selected === 0,
    JSON.stringify(selectEvent),
  );
  if (selectEvent) helper.send({ op: 'select', id: selectEvent.id, index: 2 });
  const selected = await report('select');
  const selectInput = reports.find((r) => 'selectInput' in r);
  check(
    'select op sets value, fires input and change',
    selected && selected.select === 'c' && selectInput && selectInput.selectInput === 'c',
    JSON.stringify({ selected, selectInput }),
  );

  click(170, 210);
  const focused = await report('taFocused');
  check(
    'click focuses the textarea',
    focused && focused.taFocused === true,
    JSON.stringify(focused),
  );
  helper.send({ op: 'text', text: 'hello\nworld' });
  const typed = await report('text');
  check(
    'text op inserts into the textarea',
    typed && typed.text === 'hello\nworld',
    JSON.stringify(typed),
  );
  helper.send({ op: 'key', key: '', text: 'X', mods: ['shift'] });
  helper.send({ op: 'key', key: 'backspace', text: '', mods: [] });
  helper.send({ op: 'key', key: '', text: '!', mods: ['shift'] });
  await sleep(300);
  const keyed = reports.findLast((r) => 'text' in r);
  check('key ops type and delete', keyed && keyed.text === 'hello\nworld!', JSON.stringify(keyed));
  // cmd+a goes through the hidden Edit menu; typing then replaces the whole selection.
  helper.send({ op: 'key', key: '', text: 'a', mods: ['cmd'] });
  helper.send({ op: 'key', key: '', text: 'z', mods: [] });
  await sleep(300);
  const replaced = reports.findLast((r) => 'text' in r);
  check(
    'cmd+a selects all through the menu',
    replaced && replaced.text === 'z',
    JSON.stringify(replaced),
  );

  // A key sent right behind a paste must land after it, though the paste runs as async script.
  helper.send({ op: 'text', text: '12' });
  helper.send({ op: 'key', key: '', text: '3', mods: [] });
  await sleep(400);
  const ordered = reports.findLast((r) => 'text' in r);
  check(
    'a key after a paste lands after it',
    ordered && ordered.text === 'z123',
    JSON.stringify(ordered),
  );

  mark = helper.events.length;
  helper.send({ op: 'measure' });
  const metrics = await helper.event('metrics', mark);
  check(
    'measure reads the diff table font at zoom 1',
    metrics &&
      metrics.source === 'diff' &&
      metrics.zoom === 1 &&
      metrics.lineHeight === 25 &&
      Math.abs(metrics.advance - 12.04) < 0.2,
    JSON.stringify(metrics),
  );
  helper.send({ op: 'zoom', factor: 1.5 });
  mark = helper.events.length;
  helper.send({ op: 'measure' });
  const zoomed = await helper.event('metrics', mark);
  check(
    'zoom sets the page zoom and leaves CSS metrics alone',
    zoomed &&
      metrics &&
      zoomed.zoom === 1.5 &&
      Math.abs(zoomed.advance - metrics.advance) / metrics.advance < 0.02,
    JSON.stringify(zoomed),
  );
  // Cmd+= multiplies the fitted zoom; Cmd+0 returns to it, not to 1.
  mark = helper.events.length;
  helper.send({ op: 'key', key: '', text: '=', mods: ['cmd'] });
  helper.send({ op: 'measure' });
  const userZoomed = await helper.event('metrics', mark);
  const reported = helper.events.slice(mark).find((e) => e.event === 'user_zoom');
  check(
    'a zoom chord reports the zoom to keep',
    reported && Math.abs(reported.factor - 1.1) < 1e-6,
    JSON.stringify(reported),
  );
  helper.send({ op: 'key', key: '', text: '0', mods: ['cmd'] });
  mark = helper.events.length;
  helper.send({ op: 'measure' });
  const reset = await helper.event('metrics', mark);
  check(
    'zoom chords multiply the fitted zoom and reset to it',
    userZoomed && reset && Math.abs(userZoomed.zoom - 1.65) < 1e-6 && reset.zoom === 1.5,
    JSON.stringify({ user: userZoomed?.zoom, reset: reset?.zoom }),
  );
  helper.send({ op: 'zoom', factor: 1 });

  // A zoom kept from an earlier pane applies before any `zoom` op, as with --fit width.
  // Its own log: a helper truncates its log on start, and checks below read the first one's.
  const kept = startHelper(`http://127.0.0.1:${port}/`, {
    DIFIT_REX_USER_ZOOM: '0.8',
    DIFIT_REX_LOG: `${helper.logPath}.kept`,
  });
  kept.send({ op: 'resize', width: WIDTH, height: HEIGHT, scale: SCALE });
  await kept.event('loaded', 0, 15000);
  kept.send({ op: 'measure' });
  const keptMetrics = await kept.event('metrics');
  check(
    'a kept zoom applies at start',
    keptMetrics && Math.abs(keptMetrics.zoom - 0.8) < 1e-6,
    JSON.stringify(keptMetrics),
  );
  kept.send({ op: 'close' });
  await Promise.race([kept.exited, sleep(3000)]);

  // Links and scripts that leave difit's origin: none may open anything or move the page.
  // WebKit refuses the file: link itself, so it never reaches the helper and logs nothing.
  const loadsBefore = helper.events.filter((e) => e.event === 'loaded').length;
  for (const x of [70, 180, 290, 400, 510]) {
    click(x, 320);
    await sleep(400);
  }
  click(460, 180);
  const alive = await report('alive');
  const log = fs.readFileSync(helper.logPath, 'utf8');
  const dropped = log.split('\n').filter((l) => l.includes('dropped navigation'));
  check(
    'off-origin links and scripts open nothing',
    !log.includes('in the default browser') &&
      ['foo://x', 'http://127.0.0.1:1/', 'https://example.com/', 'foo://blank'].every((url) =>
        dropped.some((l) => l.includes(`to ${url} `)),
      ),
    dropped.map((l) => l.trim().replace(/^[\d.]+ /, '')).join('; '),
  );
  check(
    'page stays put',
    alive &&
      alive.alive === `http://127.0.0.1:${port}/` &&
      helper.events.filter((e) => e.event === 'loaded').length === loadsBefore,
    JSON.stringify(alive),
  );

  mark = helper.events.length;
  click(120, 40);
  const pending = await helper.event('dialog', mark);
  check('second confirm() opens', pending);
  // Closing with the dialog open must answer it (cancel) and still exit cleanly.
  await close(helper);
  server.close();
  return helper;
}

const helper = fixtureMode ? await fixtureSession() : await frameSession(target);
const failed = checks.filter((c) => !c.ok);
console.log(
  `${failed.length === 0 ? 'PASS' : 'FAIL'}: ${checks.length - failed.length}/${checks.length} checks, ` +
    `${helper.frames.length} frames; helper log ${helper.logPath}`,
);
if (helper.child.exitCode === null) helper.child.kill();
process.exit(failed.length === 0 ? 0 : 1);
