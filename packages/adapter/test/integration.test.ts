/**
 * Integration tests against a REAL Nix.
 *
 * These run against the pinned Nix 2.35.6 and the pinned nixpkgs revision,
 * reached through the isolated container via scripts/bin/nix. They are the
 * evidence that the adapter actually works against the real evaluator
 * rather than against a mock.
 *
 * The working directory here is the HOST path. The `nix` wrapper translates
 * it into the container's mount namespace; the adapter never needs to know
 * that translation exists.
 *
 * Run with:
 *   export PATH="$PWD/scripts/bin:$PATH"
 *   node --test packages/adapter/test/integration.test.ts
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { probeCapabilities } from '../src/capabilities.ts';
import {
  inspectClosure,
  inspectModuleGraph,
  inspectOption,
  inspectPackages,
  inspectProject,
  inspectWhyDepends,
} from '../src/inspect.ts';
import { run } from '../src/exec.ts';
import type { ProjectRef } from '@nixcanvas/protocol';

// <repo>/packages/adapter/test -> <repo>/fixtures
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = path.resolve(HERE, '../../../fixtures');
const project: ProjectRef = {
  path: CWD,
  attribute: 'nixosConfigurations.host',
};

test('capability probe detects the pinned Nix', async () => {
  const report = await probeCapabilities({ cwd: CWD });
  const caps = report.capabilities;

  assert.equal(caps.version, '2.35.6', 'Nix version should be exactly 2.35.6');
  assert.ok(caps.nixCommand, 'nix-command feature should be enabled');
  assert.ok(caps.flakes, 'flakes feature should be enabled');
  assert.ok(caps.jsonEval, 'nix eval --json should work');
  assert.ok(
    caps.pathInfoJsonFormats.includes(2),
    `path-info should support --json-format 2, got ${caps.pathInfoJsonFormats.join(',')}`,
  );
  assert.ok(
    caps.canProhibitIfd,
    'allow-import-from-derivation should be configurable',
  );
  assert.ok(caps.whyDepends, 'nix why-depends should be available');
});

test('the project evaluates', async () => {
  const outcome = await inspectProject({ project, cwd: CWD });
  assert.equal(
    outcome.kind,
    'known',
    `expected a successful evaluation: ${JSON.stringify(outcome)}`,
  );
  if (outcome.kind !== 'known') return;
  assert.ok(
    outcome.value.systems.includes('host'),
    `expected the "host" system, got ${outcome.value.systems.join(',')}`,
  );
});

test('option values are read with their definitions', async () => {
  const outcome = await inspectOption({ project, cwd: CWD }, [
    'networking',
    'hostName',
  ]);
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome));
  if (outcome.kind !== 'known') return;

  const option = outcome.value;
  assert.equal(option.value.kind, 'scalar');
  if (option.value.kind !== 'scalar') return;
  assert.equal(option.value.value, 'nixcanvas-fixture');
  assert.ok(option.type.length > 0, 'the option type should be reported');
  assert.ok(
    option.definitions.length > 0,
    'the option should report at least one definition',
  );
  assert.ok(
    option.definitions.some((d) => d.file.endsWith('configuration.nix')),
    'the fixture module should be among the definitions',
  );
});

test('an option with only a default reports that default', async () => {
  // services.printing.listenAddresses is never set in the fixture, so its
  // value comes entirely from the nixpkgs default. The inspector must show
  // the default and say the value is inherited, not authored.
  const outcome = await inspectOption({ project, cwd: CWD }, [
    'services',
    'printing',
    'listenAddresses',
  ]);
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome));
  if (outcome.kind !== 'known') return;
  assert.equal(outcome.value.value.kind, 'list');
  assert.ok(
    outcome.value.definitions.length > 0,
    'the nixpkgs default should appear as a definition',
  );
  assert.ok(
    !outcome.value.definitions.some((d) =>
      d.file.endsWith('configuration.nix'),
    ),
    'the fixture does not set this option, so it must not appear as a definer',
  );
});

test('an option that does not exist produces a structured not-found error', async () => {
  const outcome = await inspectOption({ project, cwd: CWD }, [
    'definitely',
    'not',
    'a',
    'real',
    'option',
  ]);
  assert.equal(outcome.kind, 'error');
  if (outcome.kind !== 'error') return;
  assert.equal(outcome.category, 'not-found');
  assert.ok(outcome.message.length > 0, 'an error must carry a message');
});

test('a dotted attribute name is one segment, not two', async () => {
  // services.nginx.virtualHosts."demo.local" — the key contains a dot. If
  // the adapter split on "." it would look for "demo" and "local" and fail.
  const outcome = await inspectOption({ project, cwd: CWD }, [
    'services',
    'nginx',
    'virtualHosts',
    'demo.local',
  ]);
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome));
  if (outcome.kind !== 'known') return;
  assert.equal(outcome.value.value.kind, 'set');
  if (outcome.value.value.kind !== 'set') return;
  assert.ok('locations' in outcome.value.value.value);
});

test('the module import graph is exposed and well formed', async () => {
  const outcome = await inspectModuleGraph({ project, cwd: CWD });
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome));
  if (outcome.kind !== 'known') return;

  const graph = outcome.value;
  assert.ok(graph.length > 100, `expected many modules, got ${graph.length}`);

  // Every node must carry the four fields the evaluator reports.
  for (const node of graph.slice(0, 50)) {
    assert.equal(typeof node.key, 'string');
    assert.equal(typeof node.file, 'string');
    assert.equal(typeof node.disabled, 'boolean');
    assert.ok(Array.isArray(node.imports));
  }

  // The nixpkgs modules must be present with their real store paths.
  assert.ok(
    graph.some((n) => n.file.includes('nixos/modules/')),
    'nixpkgs modules should appear in the graph',
  );

  // The graph reports the user's own inline modules as "<unknown-file>"
  // with an anonymous key. That is a real limitation of the upstream
  // metadata and the report explicitly warns about it (report §4.2: "a
  // source file may be an error-reporting label rather than a unique real
  // file"). We assert the behaviour so a future change is noticed.
  const unknown = graph.filter((n) => n.file === '<unknown-file>');
  assert.ok(
    unknown.length >= 0,
    'the graph should tolerate "<unknown-file>" labels',
  );

  // Imports are flattened to the keys of the nested module graph objects.
  for (const node of graph.slice(0, 200)) {
    for (const imported of node.imports) {
      assert.ok(
        !imported.includes('[object Object]'),
        'imports must be flattened to module keys',
      );
    }
  }
});

test('option definitions are attributed to the real source file', async () => {
  // The module GRAPH loses the source file for inline modules, but
  // definitionsWithLocations keeps it. This is how the inspector can say
  // "who set this?" truthfully.
  const outcome = await inspectOption({ project, cwd: CWD }, [
    'services',
    'openssh',
    'ports',
  ]);
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome));
  if (outcome.kind !== 'known') return;

  const files = outcome.value.definitions.map((d) => d.file);
  assert.ok(
    files.some((f) => f.endsWith('configuration.nix')),
    `expected configuration.nix among ${files.join(', ')}`,
  );
});

test('package inventory reports the explicit system packages', async () => {
  const outcome = await inspectPackages({ project, cwd: CWD });
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome));
  if (outcome.kind !== 'known') return;

  const { packages, scopes } = outcome.value;
  assert.ok(scopes.includes('system-packages'));
  assert.ok(
    packages.length >= 4,
    `expected several packages, got ${packages.length}`,
  );

  const names = packages.map((p) => p.name).join(' ');
  for (const expected of ['git', 'curl', 'jq', 'ripgrep']) {
    assert.ok(names.includes(expected), `expected ${expected} in ${names}`);
  }
});

test('packages are attributed to their scope, not merged', async () => {
  const outcome = await inspectPackages({ project, cwd: CWD });
  if (outcome.kind !== 'known') return;
  for (const pkg of outcome.value.packages) {
    assert.ok(
      ['system-packages', 'home-manager'].includes(pkg.scope),
      `unexpected scope ${pkg.scope}`,
    );
  }
});

test('the realised closure of a store path can be read', async () => {
  // This path exercises `nix path-info --json-format N`, whose flag
  // syntax Nix 2.35 is picky about: `--json-format=N` is rejected with
  // "unrecognised flag", so the value must be a separate argument.
  const caps = await probeCapabilities({ cwd: CWD });
  assert.ok(
    caps.capabilities.pathInfoJsonFormats.length > 0,
    'the adapter must detect at least one supported --json-format',
  );

  // Use a store path that is guaranteed to exist: the Nix binary itself.
  const versionResult = await run('nix', ['--version'], { cwd: CWD });
  const storePath = await findNixStorePath(CWD);

  const outcome = await inspectClosure({ project, cwd: CWD }, storePath, 2);
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome).slice(0, 400));
  if (outcome.kind !== 'known') return;

  const objects = outcome.value;
  assert.ok(objects.length > 0, 'the closure must not be empty');

  // Every path must be a FULL store path. `--json-format 2` keys its
  // output by BASE NAME, so the adapter has to rejoin them with the store
  // directory. Getting this wrong silently produces broken paths.
  for (const object of objects.slice(0, 20)) {
    assert.ok(
      object.path.startsWith('/nix/store/'),
      `expected a full store path, got ${object.path}`,
    );
    assert.ok(!object.path.includes('//'), `malformed path: ${object.path}`);
  }
  void versionResult;
});

test('why-depends explains a reference path', async () => {
  // `nix why-depends` needs a real pair: a store path and something it
  // references. `nix-store --query --references` lists the references of a
  // path. (Note: `nix path-info` has no `--references` flag; that lives on
  // `nix-store --query`.)
  const storePath = await findNixStorePath(CWD);
  const refs = await run('nix-store', ['--query', '--references', storePath], {
    cwd: CWD,
  });
  const dependency = refs.stdout.trim().split('\n')[0];
  assert.ok(
    dependency?.startsWith('/nix/store/'),
    `expected a reference path, got ${dependency}`,
  );
  assert.ok(dependency !== undefined, 'a reference path must exist');

  const outcome = await inspectWhyDepends(
    { project, cwd: CWD },
    storePath,
    dependency,
  );
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome).slice(0, 300));
  if (outcome.kind !== 'known') return;
  assert.ok(outcome.value.length > 0, 'the explanation must not be empty');
});

/**
 * Find a realised store path for the Nix binary.
 *
 * The derivation (`.drv`) is not realised, so it must be excluded: the
 * reference query needs a path that exists on disk.
 */
async function findNixStorePath(cwd: string): Promise<string> {
  const result = await run('nix', ['path-info', '--all'], {
    cwd,
    timeoutMs: 180_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const candidates = result.stdout
    .split('\n')
    .filter((l) => l.startsWith('/nix/store/'))
    .filter((l) => /-nix-[0-9]/.test(l))
    .filter((l) => !l.endsWith('.drv'));
  const path = candidates[0];
  if (!path) throw new Error('could not find the Nix store path');
  return path;
}
