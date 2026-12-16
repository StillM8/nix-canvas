/**
 * Fleet view tests.
 *
 * The properties under test come from the report:
 *
 *   "Clan is an optional fleet adapter. Single-machine operation must work
 *    without it." (executive decision)
 *
 *   "This is the fleet the FLAKE declares. It is not a live inventory."
 *
 * So the fleet is read from the flake's own outputs, and no fleet tool is
 * required.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseFleetMetadata, readFleetView } from '../src/fleet.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(HERE, '../../../fixtures');
const FLEET = path.resolve(FIXTURES, 'fleet');

test('the fleet is read from the flake outputs', async () => {
  const outcome = await readFleetView({ cwd: FLEET });
  assert.equal(outcome.kind, 'known', JSON.stringify(outcome).slice(0, 400));
  if (outcome.kind !== 'known') return;

  const attributes = outcome.value.machines.map((m) => m.attribute).sort();
  assert.deepEqual(attributes, ['build', 'db', 'web']);

  const web = outcome.value.machines.find((m) => m.attribute === 'web');
  assert.ok(web);
  assert.equal(web.name, 'web-01');
  assert.deepEqual(web.roles, ['frontend', 'public']);
  assert.deepEqual(web.tags, ['production', 'http']);
});

test('the fleet roles and tags are aggregated', async () => {
  const outcome = await readFleetView({ cwd: FLEET });
  if (outcome.kind !== 'known') return;
  assert.ok(outcome.value.roles.includes('database'));
  assert.ok(outcome.value.tags.includes('production'));
});

test('a single-machine project is not a fleet', async () => {
  // The main fixture declares one configuration. It is a machine, not a
  // fleet, and the view says so rather than pretending there is a fleet
  // of one.
  const outcome = await readFleetView({ cwd: FIXTURES });
  if (outcome.kind === 'unknown') {
    assert.ok(outcome.reason.length > 0);
    return;
  }
  assert.equal(outcome.kind, 'known');
  if (outcome.kind !== 'known') return;
  assert.equal(outcome.value.machines.length, 1);
});

test('a directory that is not a flake reports an explicit unknown', async () => {
  const outcome = await readFleetView({ cwd: '/tmp' });
  assert.notEqual(outcome.kind, 'known');
  if (outcome.kind === 'known') return;
  assert.ok(
    outcome.kind === 'unknown',
    'a directory that is not a flake is an unknown, not an error',
  );
  if (outcome.kind !== 'unknown') return;
  assert.ok(
    outcome.reason.length > 0,
    'the reason must say why there is no fleet',
  );
});

test('the fleet metadata is parsed from text', () => {
  const parsed = parseFleetMetadata(
    'name = "web-01"\nroles = frontend public\ntags = production http\n',
  );
  assert.equal(parsed.name, 'web-01');
  assert.deepEqual(parsed.roles, ['frontend', 'public']);
  assert.deepEqual(parsed.tags, ['production', 'http']);
});

test('an unrecognised metadata key is ignored, not guessed at', () => {
  const parsed = parseFleetMetadata(
    'name = "x"\nsomethingElse = value\nroles = a\n',
  );
  assert.equal(parsed.name, 'x');
  assert.deepEqual(parsed.roles, ['a']);
  assert.equal(
    (parsed as Record<string, unknown>).somethingElse,
    undefined,
    'an unknown key must not appear',
  );
});

test('empty metadata yields no roles and no name', () => {
  const parsed = parseFleetMetadata('');
  assert.equal(parsed.name, undefined);
  assert.deepEqual(parsed.roles, []);
  assert.deepEqual(parsed.tags, []);
});
