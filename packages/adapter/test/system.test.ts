/**
 * Network and storage view tests.
 *
 * The property under test is the report's distinction between what is
 * DECLARED and what is OBSERVED:
 *
 *   "Declared route and observed reachability differ." (§11)
 *
 * So these views must never claim to know what is reachable or mounted.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readNetworkView, readStorageView } from '../src/system.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = path.resolve(HERE, '../../../fixtures');
const OPTIONS = { cwd: CWD, attribute: 'nixosConfigurations.host' };

test('the declared listeners are read with their owning service', async () => {
  const outcome = await readNetworkView(OPTIONS);
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome).slice(0, 300));
  if (outcome.kind !== 'known') return;

  const listeners = outcome.value.listeners;
  assert.ok(listeners.length > 0, 'the fixture declares ports');

  const ssh = listeners.filter((l) => l.service === 'openssh');
  assert.ok(ssh.length > 0, 'openssh must be among the listeners');
  assert.deepEqual(
    ssh.map((l) => l.port).sort((a, b) => (a ?? 0) - (b ?? 0)),
    [22, 2222],
  );
});

test('the network view states what it does not know', async () => {
  const outcome = await readNetworkView(OPTIONS);
  if (outcome.kind !== 'known') return;
  assert.ok(
    outcome.value.limits.length > 0,
    'the view must say what it cannot tell',
  );
  const text = outcome.value.limits.join(' ').toLowerCase();
  assert.ok(
    text.includes('declared'),
    'the limits must say these are declarations',
  );
});

test('the firewall policy is read', async () => {
  const outcome = await readNetworkView(OPTIONS);
  if (outcome.kind !== 'known') return;
  const policy = outcome.value.policies[0];
  assert.ok(policy, 'the firewall policy must be read');
  assert.equal(policy.enabled, true);
  assert.ok(
    policy.allowedTcpPorts.includes(22),
    `expected port 22 in ${policy.allowedTcpPorts.join(',')}`,
  );
});

test('the declared volumes are read', async () => {
  const outcome = await readStorageView(OPTIONS);
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome).slice(0, 300));
  if (outcome.kind !== 'known') return;

  const root = outcome.value.volumes.find((v) => v.mountPoint === '/');
  assert.ok(root, 'the root volume must be read');
  assert.equal(root.fsType, 'ext4');
  assert.equal(root.enable, true);
});

test('the storage view states what it does not know', async () => {
  const outcome = await readStorageView(OPTIONS);
  if (outcome.kind !== 'known') return;
  const text = outcome.value.limits.join(' ').toLowerCase();
  assert.ok(
    text.includes('declared'),
    'the limits must say these are declarations',
  );
  assert.ok(
    text.includes('mounted'),
    'the limits must distinguish declared from actually mounted',
  );
});
