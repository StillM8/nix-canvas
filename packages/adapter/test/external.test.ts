/**
 * External installations scope tests.
 *
 * The report's §6.1 lists this scope, and its second column is the rule
 * that matters:
 *
 *   | External installations | OCI images, Flatpaks, language-managed
 *     packages, downloaded plugins | Their own manager or an explicit
 *     migration |
 *
 * So the scope READS these, and says where an edit would belong. It
 * never offers to edit them, because they are not owned by the Nix
 * configuration.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EXTERNAL_MANAGERS,
  parseManagerOutput,
  readExternalScope,
} from '../src/external.ts';

test('every manager says where an edit to it belongs', () => {
  // The rule from the report's second column.
  for (const manager of EXTERNAL_MANAGERS) {
    assert.ok(
      manager.editBelongs.length > 0,
      `${manager.command} must say where an edit belongs`,
    );
    assert.ok(
      /not to the Nix configuration|migration|manifest|Gemfile|Cargo\.toml|requirements|package\.json/i.test(
        manager.editBelongs,
      ),
      `${manager.command} must point away from the Nix configuration: ${manager.editBelongs}`,
    );
  }
});

test('the OCI listing is parsed', () => {
  const packages = parseManagerOutput(
    'oci',
    'docker.io/library/debian:12\ndocker.io/nixos/nix:2.35.6\n',
  );
  assert.equal(packages.length, 2);
  assert.equal(packages[0]?.name, 'docker.io/library/debian');
  assert.equal(packages[0]?.version, '12');
  assert.equal(packages[0]?.scope, 'external');
});

test('the pip listing is parsed', () => {
  const packages = parseManagerOutput(
    'pip',
    'requests==2.31.0\nflask==\n# a comment\n',
  );
  assert.equal(packages.length, 2);
  assert.equal(packages[0]?.name, 'requests');
  assert.equal(packages[0]?.version, '2.31.0');
  assert.equal(packages[1]?.name, 'flask');
});

test('the npm listing is parsed from its JSON', () => {
  const packages = parseManagerOutput(
    'npm',
    JSON.stringify({ dependencies: { typescript: { version: '5.7.2' } } }),
  );
  assert.equal(packages.length, 1);
  assert.equal(packages[0]?.name, 'typescript');
  assert.equal(packages[0]?.version, '5.7.2');
});

test('the cargo listing is parsed', () => {
  const packages = parseManagerOutput(
    'cargo',
    'ripgrep v14.1.0:\n    ripgrep\n',
  );
  assert.equal(packages.length, 1);
  assert.equal(packages[0]?.name, 'ripgrep');
  assert.equal(packages[0]?.version, '14.1.0');
});

test('the gem listing is parsed', () => {
  const packages = parseManagerOutput(
    'gem',
    'rails (7.1.3, 2024-01-01)\nrake (13.1.0)\n',
  );
  assert.equal(packages.length, 2);
  assert.equal(packages[0]?.name, 'rails');
  assert.equal(packages[0]?.version, '7.1.3');
});

test('a manager that is not installed says so', async () => {
  const outcome = await readExternalScope({ timeoutMs: 5_000 });
  assert.equal(outcome.kind, 'known');
  if (outcome.kind !== 'known') return;

  // Every manager is reported, whether it is there or not.
  assert.ok(outcome.value.managers.length >= EXTERNAL_MANAGERS.length);

  for (const manager of outcome.value.managers) {
    if (manager.available) continue;
    assert.ok(
      manager.reason && manager.reason.length > 0,
      `${manager.command} is unavailable but does not say why`,
    );
    assert.equal(
      manager.packages.length,
      0,
      `${manager.command} is unavailable but reports packages`,
    );
  }
});

test('the scope says that these are not Nix packages', async () => {
  const outcome = await readExternalScope({ timeoutMs: 5_000 });
  if (outcome.kind !== 'known') return;
  for (const manager of outcome.value.managers) {
    assert.ok(
      /not to the Nix configuration|migration|manifest|Gemfile|Cargo\.toml|requirements|package\.json/i.test(
        manager.editBelongs,
      ),
      `${manager.command} must say an edit belongs to its own manager, not to the Nix configuration: ${manager.editBelongs}`,
    );
  }
});
