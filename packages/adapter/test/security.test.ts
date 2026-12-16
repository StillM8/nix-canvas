/**
 * Security view tests.
 *
 * The property under test is the report's rule about secrets:
 *
 *   "Plaintext secrets must not enter generated Nix source, ordinary
 *    store objects, shared template exports, build logs, or general
 *    observation caches." (report §14.1)
 *
 * So a secret reference is reported, and its value is never read.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readSecurityView } from '../src/security.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = path.resolve(HERE, '../../../fixtures');
const OPTIONS = { cwd: CWD, attribute: 'nixosConfigurations.host' };

test('the declared identities are read', async () => {
  const outcome = await readSecurityView(OPTIONS);
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome).slice(0, 300));
  if (outcome.kind !== 'known') return;

  assert.ok(outcome.value.identities.length > 0, 'there must be identities');
  for (const identity of outcome.value.identities) {
    assert.equal(typeof identity.name, 'string');
    assert.ok(Array.isArray(identity.groups));
    assert.equal(typeof identity.isAdmin, 'boolean');
  }
});

test('the privilege grants say what they allow', async () => {
  const outcome = await readSecurityView(OPTIONS);
  if (outcome.kind !== 'known') return;

  const grants = outcome.value.grants;
  assert.ok(grants.length > 0, 'the grants must be read');
  for (const grant of grants) {
    assert.ok(grant.option.length > 0);
    assert.ok(
      grant.allows.length > 0,
      'a grant must say what it allows, not just its value',
    );
  }
});

test('a secret value is never read', async () => {
  const outcome = await readSecurityView(OPTIONS);
  if (outcome.kind !== 'known') return;

  for (const secret of outcome.value.secrets) {
    assert.equal(
      secret.valueRead,
      false,
      'the value of a secret must never be read',
    );
    // A reference, not a value: a path, never the secret itself.
    assert.ok(
      !secret.path.includes('BEGIN') && !secret.path.includes('='),
      'the secret must be a reference, not a value',
    );
  }
});

test('the view states what it does not know', async () => {
  const outcome = await readSecurityView(OPTIONS);
  if (outcome.kind !== 'known') return;
  const text = outcome.value.limits.join(' ').toLowerCase();
  assert.ok(
    text.includes('declared'),
    'the limits must say these are declarations',
  );
  assert.ok(
    text.includes('never read'),
    'the limits must say secret values are never read',
  );
  assert.ok(
    text.includes('administrative authority'),
    'the limits must say that module deployment is administrative authority',
  );
});
