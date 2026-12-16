/**
 * Package scope tests.
 *
 * The report (§6.1) is emphatic that there is no single universal
 * "installed packages" list. The properties under test:
 *
 *  - Each scope is read from its own source of truth.
 *  - A scope that does not apply is reported as UNSUPPORTED, not as an
 *    empty scope.
 *  - A scope that could not be read carries the reason.
 *  - Scopes are never merged into one number.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  readConfigScopes,
  readCurrentGeneration,
  readHistoricalGenerations,
  readLocalStore,
} from '../src/scopes.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = path.resolve(HERE, '../../../fixtures');
const OPTIONS = { cwd: CWD, attribute: 'nixosConfigurations.host' };

test('the explicit system packages scope is read', async () => {
  const scopes = await readConfigScopes(OPTIONS);
  const system = scopes.find((s) => s.scope === 'system-packages');
  assert.ok(system, 'the system-packages scope must be present');
  assert.ok(system.packages.length > 0, 'it must not be empty');

  const names = system.packages.map((p) => p.name);
  for (const expected of ['git', 'curl', 'jq', 'ripgrep']) {
    assert.ok(
      names.includes(expected),
      `expected ${expected} in ${names.slice(0, 8).join(', ')}`,
    );
  }
});

test('a package name is a name, not a store path', async () => {
  const scopes = await readConfigScopes(OPTIONS);
  const system = scopes.find((s) => s.scope === 'system-packages');
  assert.ok(system);
  for (const pkg of system.packages.slice(0, 20)) {
    assert.ok(
      !pkg.name.startsWith('/nix/store/'),
      `expected a package name, got a store path: ${pkg.name}`,
    );
  }
});

test('the scopes are separate, not merged', async () => {
  const scopes = await readConfigScopes(OPTIONS);
  const system = scopes.find((s) => s.scope === 'system-packages');
  const services = scopes.find((s) => s.scope === 'service-package');
  assert.ok(system && services);

  // The service scope finds packages the explicit list does not, and
  // vice versa. Merging them would lose the distinction.
  const systemNames = new Set(system.packages.map((p) => p.name));
  const serviceOnly = services.packages.filter((p) => !systemNames.has(p.name));
  assert.ok(
    serviceOnly.length > 0,
    'the service scope must contain packages the explicit list does not',
  );
});

test('a service package records the service that chose it', async () => {
  const scopes = await readConfigScopes(OPTIONS);
  const services = scopes.find((s) => s.scope === 'service-package');
  assert.ok(services);
  const withReason = services.packages.filter((p) =>
    p.reason?.startsWith('service '),
  );
  assert.ok(
    withReason.length > 0,
    'a service package must say which service selected it',
  );
});

test('a scope that does not apply says so, and is not empty-looking', async () => {
  const scopes = await readConfigScopes(OPTIONS);
  const home = scopes.find((s) => s.scope === 'home-manager');
  assert.ok(home);
  // This fixture has no Home Manager, so the scope must say that rather
  // than silently reporting zero packages.
  assert.ok(
    home.warning?.includes('does not include Home Manager'),
    `expected an explicit reason, got: ${home.warning}`,
  );
  assert.ok(home.emptyReason);
});

test('the local store can be listed', async () => {
  const outcome = await readLocalStore(OPTIONS);
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome).slice(0, 300));
  if (outcome.kind !== 'known') return;
  assert.ok(outcome.value.length > 0, 'the store must not be empty');
  for (const object of outcome.value.slice(0, 20)) {
    assert.ok(object.path.startsWith('/nix/store/'));
  }
});

test('a host with no current system reports it as unknown, not as empty', async () => {
  const outcome = await readCurrentGeneration(OPTIONS);
  // The container is not a NixOS machine, so there is no generation.
  // The result must be an explicit unknown, not an empty success.
  if (outcome.kind === 'known') {
    assert.ok(outcome.value.startsWith('/nix/store/'));
    return;
  }
  assert.equal(outcome.kind, 'unknown');
  assert.ok(outcome.reason.length > 0);
});

test('the development environment scope is read', async () => {
  const scopes = await readConfigScopes(OPTIONS);
  const dev = scopes.find((s) => s.scope === 'dev-environment');
  assert.ok(dev, 'the dev-environment scope must be present');

  // The fixture declares two devShells that provide curl, jq, ripgrep and
  // cowsay.
  assert.ok(dev.packages.length > 0, 'the devShells must provide packages');
  const names = dev.packages.map((p) => p.name);
  for (const expected of ['curl', 'jq', 'ripgrep']) {
    assert.ok(
      names.includes(expected),
      `expected ${expected} in ${names.join(', ')}`,
    );
  }
  // A devShell package must say which shell it belongs to.
  assert.ok(
    dev.packages.every((p) => p.reason?.startsWith('devShell ')),
    'a devShell package must name its shell',
  );
});

test('the historical generations scope reports honestly when empty', async () => {
  const outcome = await readHistoricalGenerations(OPTIONS);
  assert.ok(
    outcome.scope === 'historical-generation',
    'the scope must be the historical generations',
  );
  if (outcome.packages.length === 0) {
    // An empty scope must say WHY it is empty.
    assert.ok(
      outcome.emptyReason && outcome.emptyReason.length > 0,
      'an empty scope must say why it is empty',
    );
  }
  // The warning must say that the history is not the whole closure.
  assert.ok(
    outcome.warning?.includes('TOP-LEVEL'),
    'the warning must say the history is not the complete closure',
  );
});

test('every scope says what it cannot tell, or why it is empty', async () => {
  const scopes = await readConfigScopes(OPTIONS);
  for (const scope of scopes) {
    if (scope.packages.length > 0) continue;
    assert.ok(
      scope.emptyReason && scope.emptyReason.length > 0,
      `the ${scope.scope} scope is empty but does not say why`,
    );
  }
});
