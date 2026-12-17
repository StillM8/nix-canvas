/**
 * The module graph's simplification.
 *
 * NixoScope's differentiator is not the graph — it is the
 * SIMPLIFICATION:
 *
 *   "collapses a run of `<unknown-module>` nodes sharing the same
 *    triggering option into one node with a count"
 *
 * A module graph for a real NixOS configuration is 2,152 modules, and
 * most of them are the SAME FILE evaluated under different option sets.
 * Showing 2,152 boxes is a wall of noise.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildModuleGraph, type ModuleInfo } from '../src/modulegraph.ts';

function module(
  key: string,
  file: string,
  imports: string[] = [],
  disabled = false,
): ModuleInfo {
  return { key, file, imports, disabled };
}

test('the same file evaluated twice is ONE node', () => {
  const graph = buildModuleGraph([
    module('k1', '/store/console.nix'),
    module('k2', '/store/console.nix'),
    module('k3', '/store/appstream.nix'),
  ]);
  assert.equal(graph.total, 3);
  assert.equal(graph.simplified, 2);
  const console_ = graph.nodes.find((n) => n.label === 'console.nix');
  assert.ok(console_, 'the file must be one node');
  assert.equal(console_?.count, 2);
  assert.ok(
    console_?.sub.includes('2 evaluations'),
    `the node must say it stands for two: ${console_?.sub}`,
  );
});

test('the anonymous modules are ONE node with a count', () => {
  const graph = buildModuleGraph([
    module('k1', '/store/console.nix'),
    module(':anon-1', '<unknown-file>'),
    module(':anon-2', '<unknown-file>'),
    module(':anon-3', '<unknown-file>'),
  ]);
  const anonymous = graph.nodes.find((n) => n.anonymous);
  assert.ok(anonymous, 'the anonymous modules must be one node');
  assert.equal(anonymous?.count, 3);
  assert.ok(
    anonymous?.label.includes('3'),
    `the label must carry the count: ${anonymous?.label}`,
  );
});

test('the simplification says what it collapsed', () => {
  // A count that changes without saying so is a lie by omission.
  const graph = buildModuleGraph([
    module('k1', '/store/console.nix'),
    module('k2', '/store/console.nix'),
    module(':anon-1', '<unknown-file>'),
  ]);
  assert.ok(graph.collapsed.length > 0, 'the collapse must be stated');
  assert.ok(graph.collapsed.includes('anonymous'));
  assert.ok(graph.collapsed.includes('repeat'));
});

test('the imports between files become the edges', () => {
  const graph = buildModuleGraph([
    module('k1', '/store/console.nix', ['k2']),
    module('k2', '/store/appstream.nix'),
  ]);
  assert.equal(graph.edges.length, 1);
  assert.ok(graph.edges[0]?.from.includes('console.nix'));
  assert.ok(graph.edges[0]?.to.includes('appstream.nix'));
});

test('the same edge is only drawn once', () => {
  // Several modules of one file may import the same other file.
  const graph = buildModuleGraph([
    module('k1', '/store/console.nix', ['k3']),
    module('k2', '/store/console.nix', ['k3']),
    module('k3', '/store/appstream.nix'),
  ]);
  assert.equal(graph.edges.length, 1, 'a duplicate edge is noise');
});

test('a module that imports itself does not get an edge', () => {
  const graph = buildModuleGraph([module('k1', '/store/console.nix', ['k1'])]);
  assert.equal(graph.edges.length, 0);
});

test('a disabled module is said to be disabled', () => {
  const graph = buildModuleGraph([
    module('k1', '/store/console.nix', [], true),
  ]);
  assert.equal(graph.nodes[0]?.sub, 'disabled');
});

test('a module that is both disabled and repeated says both', () => {
  const graph = buildModuleGraph([
    module('k1', '/store/console.nix', [], true),
    module('k2', '/store/console.nix'),
  ]);
  assert.ok(
    graph.nodes[0]?.sub.includes('2 evaluations'),
    `the node must say it is repeated: ${graph.nodes[0]?.sub}`,
  );
});

test('an import is matched through its file', () => {
  // The real import keys are QUALIFIED with the file that declares
  // them: `/nix/store/.../console.nix:anon-1`. The `:anon-N` part is an
  // INLINE module, which lives inside the file rather than beside it.
  const graph = buildModuleGraph([
    module('k1', '/store/console.nix', ['/store/console.nix:anon-1']),
    module('k2', '/store/appstream.nix', ['/store/console.nix']),
  ]);

  // The first import is the file's own inline module, so it is not an
  // edge between files.
  const selfEdges = graph.edges.filter(
    (e) => e.from.includes('console.nix') && e.to.includes('console.nix'),
  );
  assert.equal(
    selfEdges.length,
    0,
    'an inline module is not an edge between files',
  );

  // The second import names the other file, and IS an edge.
  const cross = graph.edges.find(
    (e) => e.from.includes('appstream') && e.to.includes('console'),
  );
  assert.ok(cross, 'a cross-file import must be an edge');
});

test('the files that import something are the ones worth showing', () => {
  // Most of a module graph is a file's own inline modules. Showing the
  // first forty files would show forty files with no edges between them.
  const graph = buildModuleGraph([
    module('k1', '/store/plain.nix'),
    module('k2', '/store/importer.nix', ['/store/plain.nix']),
  ]);

  // The files worth showing are the ones with an EDGE — either end of
  // one. A file nothing imports and that imports nothing has no place in
  // a composition picture.
  const importing = graph.nodes.filter((n) =>
    graph.edges.some((e) => e.from === n.id || e.to === n.id),
  );
  assert.equal(importing.length, 2);

  // And a file with no edges at all is not shown.
  const lonely = buildModuleGraph([module('k1', '/store/lonely.nix')]);
  const shown = lonely.nodes.filter((n) =>
    lonely.edges.some((e) => e.from === n.id || e.to === n.id),
  );
  assert.equal(shown.length, 0, 'a file with no edges is not worth showing');
});
