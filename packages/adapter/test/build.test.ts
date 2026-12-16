/**
 * Build graph tests.
 *
 * The property under test is the report's: the JSON shape of
 * `nix derivation show` has changed across Nix versions, so the adapter
 * must RECOGNISE the shape rather than assume one (report §18.2).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  interpretDerivationJson,
  readToplevelGraph,
} from '../src/build.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = path.resolve(HERE, '../../../fixtures');

test('the modern derivation JSON shape is recognised', () => {
  // The format-4 shape: inputs are grouped under "drvs" (a map keyed by
  // the derivation path) and "srcs" (a list of plain store paths).
  const parsed = {
    version: 4,
    derivations: {
      '/nix/store/aaa-hello-2.12.drv': {
        name: 'hello-2.12',
        version: '2.12',
        outputs: { out: { outputs: ['/nix/store/bbb-hello-2.12'] } },
        inputs: {
          drvs: {
            '/nix/store/ccc-stdenv.drv': { outputs: ['out'] },
          },
          srcs: ['/nix/store/ddd-source'],
        },
      },
    },
  };

  const graph = interpretDerivationJson(parsed);
  assert.equal(graph.formatVersion, 4);
  assert.equal(graph.nodes.length, 1);

  const node = graph.nodes[0];
  assert.equal(node?.drvPath, '/nix/store/aaa-hello-2.12.drv');
  assert.deepEqual(node?.outputs, ['out']);
  assert.deepEqual(node?.outputPaths, ['/nix/store/bbb-hello-2.12']);
  assert.deepEqual(node?.inputDrvs, ['/nix/store/ccc-stdenv.drv']);
  assert.equal(node?.name, 'hello-2.12');
  assert.equal(node?.version, '2.12');
  assert.ok(
    graph.warnings?.some((w) => w.includes('plain store paths')),
    'a plain store path input must be reported',
  );
});

test('the legacy flat shape is recognised and flagged', () => {
  const parsed = {
    '/nix/store/aaa-hello-2.12.drv': {
      outputs: { out: '/nix/store/bbb-hello-2.12' },
      inputDrvs: ['/nix/store/ccc-stdenv.drv'],
      env: { name: 'hello-2.12' },
    },
  };

  const graph = interpretDerivationJson(parsed);
  assert.equal(graph.nodes.length, 1);
  assert.equal(graph.formatVersion, undefined);
  assert.ok(
    graph.warnings?.some((w) => w.includes('legacy flat shape')),
    'the legacy shape must be reported',
  );
});

test('an unrecognised shape is reported as unsupported, not as an empty graph', () => {
  const graph = interpretDerivationJson({ something: 'else' });
  assert.equal(graph.nodes.length, 0);
  assert.ok(
    graph.warnings?.some((w) => w.includes('not in a recognised shape')),
    'an unknown shape must be reported, not treated as empty',
  );
});

test('an input with no derivation is reported', () => {
  const parsed = {
    version: 4,
    derivations: {
      '/nix/store/aaa.drv': {
        outputs: { out: { outputs: ['/nix/store/bbb'] } },
        inputs: {
          srcs: ['/nix/store/ccc-plain'],
        },
      },
    },
  };
  const graph = interpretDerivationJson(parsed);
  assert.ok(
    graph.warnings?.some((w) => w.includes('no derivation')),
    'a plain store path input must be reported',
  );
});

test('the toplevel derivation graph can be read', async () => {
  const outcome = await readToplevelGraph({
    cwd: CWD,
    attribute: 'nixosConfigurations.host',
  });

  assert.equal(outcome.kind, 'known', JSON.stringify(outcome).slice(0, 400));
  if (outcome.kind !== 'known') return;

  assert.ok(outcome.value.drvPath.startsWith('/nix/store/'));
  assert.ok(
    outcome.value.graph.nodes.length > 0,
    'the toplevel graph must not be empty',
  );

  // Every node must have a derivation path.
  for (const node of outcome.value.graph.nodes.slice(0, 50)) {
    assert.ok(node.drvPath.startsWith('/nix/store/'));
  }

  // At least one node must have inputs, or the graph is not a graph.
  const withInputs = outcome.value.graph.nodes.filter(
    (n) => n.inputDrvs.length > 0,
  );
  assert.ok(
    withInputs.length > 0,
    'at least one derivation must declare its inputs',
  );
});
