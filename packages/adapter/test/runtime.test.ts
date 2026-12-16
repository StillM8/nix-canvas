/**
 * Runtime observer tests.
 *
 * The rule under test is the one the report repeats most often about
 * runtime state:
 *
 *   "Collected health stale, permission denied, unreachable | Unknown/
 *    stale state with timestamp and scope | No observation must never be
 *    rendered as healthy." (Appendix A, case 70)
 *
 * And the distinction the report's own state model draws (§10.1):
 * "Running/activated" and "Healthy" are different states.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  observeServiceActivation,
  observeUnits,
  parseSystemctlShow,
} from '../src/runtime.ts';

test('systemctl show output is parsed into unit states', () => {
  const stdout = `Id=nginx.service
ActiveState=active
SubState=running
LoadState=loaded
UnitFileState=enabled
Description=A high performance web server

Id=cron.service
ActiveState=inactive
SubState=dead
LoadState=not-found
UnitFileState=
Description=Regular background program processing daemon
`;
  const units = parseSystemctlShow(stdout);
  assert.equal(units.length, 2);

  const nginx = units[0];
  assert.equal(nginx?.unit, 'nginx.service');
  assert.equal(nginx?.activeState, 'active');
  assert.equal(nginx?.subState, 'running');
  assert.equal(nginx?.loadState, 'loaded');
  assert.equal(nginx?.unitFileState, 'enabled');

  const cron = units[1];
  assert.equal(cron?.loadState, 'not-found');
  assert.equal(cron?.unitFileState, '');
});

test('a unit that does not exist is distinguishable from an inactive one', () => {
  const stdout = `Id=exists.service
ActiveState=inactive
SubState=dead
LoadState=loaded
UnitFileState=disabled

Id=missing.service
ActiveState=inactive
SubState=dead
LoadState=not-found
UnitFileState=
`;
  const units = parseSystemctlShow(stdout);
  assert.equal(units[0]?.loadState, 'loaded');
  assert.equal(units[1]?.loadState, 'not-found');
});

test('a host without systemd reports an explicit unknown', async () => {
  const outcome = await observeUnits(['anything.service'], {
    systemctl: 'definitely-not-systemctl',
    timeoutMs: 5_000,
  });
  assert.equal(outcome.kind, 'unknown');
  if (outcome.kind !== 'unknown') return;
  assert.ok(outcome.reason.length > 0, 'the reason must not be empty');
  assert.equal(outcome.freshness, 'unknown');
  assert.ok(outcome.observedAt, 'even an unknown carries a timestamp');
  assert.ok(outcome.scope.length > 0, 'even an unknown carries a scope');
});

test('an observation carries a timestamp and a scope', async () => {
  // This host runs systemd, so the observation should succeed.
  const outcome = await observeUnits(['systemd-journald.service']);
  if (outcome.kind === 'unknown') {
    // A host without systemd is a legitimate outcome; the reason must say so.
    assert.ok(outcome.reason.length > 0);
    return;
  }
  assert.equal(outcome.kind, 'observed');
  if (outcome.kind !== 'observed') return;
  assert.ok(outcome.observedAt, 'an observation must carry a timestamp');
  assert.equal(outcome.freshness, 'live');
  assert.ok(outcome.scope.length > 0, 'an observation must carry a scope');
});

test('activation is never reported as health', async () => {
  const { services } = await observeServiceActivation([
    'systemd-journald.service',
  ]);
  if (services.length === 0) {
    // systemd is unavailable; the empty result is correct.
    return;
  }
  for (const service of services) {
    assert.equal(
      service.healthChecked,
      false,
      'no health probe was run, so health must not be claimed',
    );
    assert.ok(service.healthReason, 'the reason must be stated');
    assert.ok(
      service.healthReason.includes('not a health verdict'),
      `the reason must say that activation is not health: ${service.healthReason}`,
    );
  }
});

test('a service that is running is still not reported as healthy', async () => {
  const { services } = await observeServiceActivation([
    'systemd-journald.service',
  ]);
  const journald = services.find((s) => s.unit === 'systemd-journald.service');
  if (!journald) return;
  if (journald.running) {
    // It IS running, and yet health must still be unknown.
    assert.equal(journald.healthChecked, false);
  }
});
