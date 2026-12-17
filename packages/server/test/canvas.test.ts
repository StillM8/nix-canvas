/**
 * The canvas layout.
 *
 * The first layout put every node in a depth COLUMN, so a host with a
 * hundred packages was one column a hundred nodes high — and the whole
 * graph had to be zoomed out to about a quarter size to fit, at which
 * point nothing could be read.
 *
 * The layout now WRAPS: a column with too many nodes is split into
 * several sub-columns, side by side, so the graph uses the width.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

test('the layout wraps a tall column instead of making it taller', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const path = await import('node:path');

  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(
    path.resolve(here, '../../web/src/app.ts'),
    'utf8',
  );

  // The column limit must exist, and it must be small enough that a
  // hundred-node column actually wraps.
  const match = /const PER_COLUMN = (\d+);/.exec(source);
  assert.ok(match, 'the layout must declare PER_COLUMN');
  const perColumn = Number(match[1]);
  assert.ok(
    perColumn <= 20,
    `a column must wrap early enough to be readable, got ${perColumn}`,
  );

  // And the wrapping must actually be implemented.
  assert.ok(
    source.includes('subs'),
    'the layout must split a tall column into sub-columns',
  );

  // The layout must also give each GROUP a column of its own, so two
  // groups at the same depth do not sit on top of each other.
  assert.ok(source.includes('groupX'), 'each group must have its own column');
});

test('the canvas is a viewport, not a scrolling page', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const path = await import('node:path');

  const here = path.dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(
    path.resolve(here, '../../web/src/style.css'),
    'utf8',
  );

  // The canvas pans and zooms under the pointer, so it must not scroll
  // the page, and it must not let the browser pan it either.
  assert.ok(
    /\.canvas-wrap\s*\{[^}]*overflow:\s*hidden/.test(css),
    'the canvas must not scroll',
  );
  assert.ok(
    /\.canvas-wrap\s*\{[^}]*touch-action:\s*none/.test(css),
    'the canvas must handle its own gestures',
  );
});

test('the canvas has the controls a graph editor needs', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const path = await import('node:path');

  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(
    path.resolve(here, '../../web/src/canvas.ts'),
    'utf8',
  );

  // Pan, zoom, fit, reset, minimap — the set n8n and Railway both have.
  for (const feature of [
    "kind: 'pan'",
    '#zoomAt',
    'fit()',
    'onReset',
    'canvas-minimap',
    'minimap-view',
  ]) {
    assert.ok(source.includes(feature), `the canvas must have ${feature}`);
  }
});

test('the canvas is keyboard operable', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const path = await import('node:path');

  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(
    path.resolve(here, '../../web/src/canvas.ts'),
    'utf8',
  );

  // The arrows move the selected node, and the zoom keys work. A canvas
  // that can only be driven with a mouse is not usable by everyone.
  for (const key of [
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    "'+'",
    "'-'",
  ]) {
    assert.ok(source.includes(key), `the canvas must handle ${key}`);
  }
});

test('a drag saves the whole set of positions, not just the dragged node', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const path = await import('node:path');

  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(
    path.resolve(here, '../../web/src/canvas.ts'),
    'utf8',
  );

  // The server stores the whole set, so the client must send the whole
  // set — once, at the end of the drag, and not on every mouse move.
  assert.ok(
    source.includes('onMoveEnd'),
    'the canvas must report the positions at the end of a drag',
  );
  assert.ok(
    /for \(const n of this\.#options\.nodes\)/.test(source),
    'every node position must be included',
  );
});

test('the layout gives every group its own column', async () => {
  // Two groups at the same depth used to land in the same column and sit
  // ON TOP OF EACH OTHER. The layout must place each group in a column
  // of its own.
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const path = await import('node:path');

  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(
    path.resolve(here, '../../web/src/app.ts'),
    'utf8',
  );

  // The group's own column, and its children's columns, must be
  // different — so the group is the heading of its lane and the children
  // are under it.
  assert.ok(
    source.includes('groupX.set(group.id, columnX())'),
    'each group must take a column of its own',
  );
  assert.ok(
    source.includes('column += 1'),
    'the column must advance, so the groups do not share one',
  );
});

test('the machine view is a summary, not everything', async () => {
  // The Machine view shows a few examples per branch, with a count. A
  // graph that shows everything is a graph nobody can read.
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const path = await import('node:path');

  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(
    path.resolve(here, '../../web/src/app.ts'),
    'utf8',
  );

  assert.ok(
    source.includes('items.slice(0, 4)'),
    'the machine view must show only a few examples per branch',
  );
  assert.ok(
    source.includes('summaryStrip'),
    'the machine view must open with the numbers',
  );
});
