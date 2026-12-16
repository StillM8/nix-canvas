/**
 * Capture a screenshot of each view by driving the UI over the Chrome
 * DevTools Protocol.
 *
 * Chromium's --screenshot flag cannot click, so this script opens a real
 * headless Chromium with a debugging port, attaches to it, clicks each view
 * button, and writes a PNG per view.
 */

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const url = process.argv[2] ?? 'http://127.0.0.1:8482/';
const outDir = process.argv[3] ?? '/tmp/nixcanvas-views';
const port = 9222 + Math.floor(Math.random() * 500);

mkdirSync(outDir, { recursive: true });

const chromium = spawn(
  'chromium',
  [
    '--headless',
    '--no-sandbox',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1600,1000',
    `--remote-debugging-port=${port}`,
    '--user-data-dir=/tmp/nixcanvas-chrome-profile',
    url,
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);

process.on('exit', () => chromium.kill('SIGKILL'));

async function findTarget() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  throw new Error('Chromium debugging endpoint never became available');
}

const wsUrl = await findTarget();
const { WebSocket } = await import('node:ws').catch(() => ({ WebSocket: globalThis.WebSocket }));
const ws = new WebSocket(wsUrl);

let nextId = 1;
const pending = new Map();

ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});

await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return res.result?.result?.value;
}

await send('Page.enable');
await send('Runtime.enable');
await sleep(2500);

const views = ['machine', 'packages', 'modules', 'options', 'generations'];

for (const view of views) {
  await evaluate(
    `document.querySelector('.view-btn[data-view="${view}"]').click(); true;`,
  );
  await sleep(1400);

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const data = shot.result?.data;
  if (data) {
    const file = `${outDir}/${view}.png`;
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(`captured ${view} -> ${file}`);
  }

  // Capture any console error the view produced.
  const errors = await evaluate(
    `JSON.stringify((window.__ncErrors || []))`,
  );
  if (errors && errors !== '[]') {
    console.log(`  !! ${view} console errors: ${errors}`);
  }
}

// Check that the table alternative exists for every view.
const tableCheck = await evaluate(
  `JSON.stringify({
     tableCount: document.querySelectorAll('.table-wrap table').length,
     canvasCount: document.querySelectorAll('svg.canvas').length,
     rows: document.querySelectorAll('tbody tr').length,
   })`,
);
console.log('structure:', tableCheck);

ws.close();
chromium.kill('SIGTERM');
await sleep(400);
chromium.kill('SIGKILL');
process.exit(0);
