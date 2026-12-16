/**
 * Unit tests for the pure helpers.
 *
 * These need no Nix. The integration tests in integration.test.ts exercise
 * the same code against a real pinned Nix.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseVersion, readExperimentalFeatures } from '../src/capabilities.ts';
import {
  parseProfileList,
  quoteSegment,
  toOptionValue,
} from '../src/inspect.ts';
import { classifyNixError } from '../src/exec.ts';

test('parseVersion reads the Nix version', () => {
  assert.equal(parseVersion('nix (Nix) 2.35.6'), '2.35.6');
  assert.equal(parseVersion('nix (Nix) 2.36.1'), '2.36.1');
  assert.equal(parseVersion('nix (Nix) 2.35'), '2.35');
  assert.equal(parseVersion('garbage'), null);
});

test('readExperimentalFeatures parses the feature list', () => {
  const config = [
    'experimental-features = nix-command flakes',
    'sandbox = true',
  ].join('\n');
  const features = readExperimentalFeatures(config);
  assert.ok(features.has('nix-command'));
  assert.ok(features.has('flakes'));
  assert.equal(features.size, 2);
});

test('readExperimentalFeatures handles an empty config', () => {
  assert.equal(readExperimentalFeatures(undefined).size, 0);
  assert.equal(readExperimentalFeatures('').size, 0);
  assert.equal(readExperimentalFeatures('experimental-features =').size, 0);
});

test('quoteSegment keeps a dotted name as ONE segment', () => {
  // This is the B-36 rule: "listen.port" must never become two segments.
  assert.equal(quoteSegment('listen.port'), '"listen.port"');
  assert.equal(quoteSegment('listen'), 'listen');
  // Verified against the evaluator: dashes and apostrophes are legal in Nix
  // identifiers and need no quoting.
  assert.equal(quoteSegment('with-dash'), 'with-dash');
  assert.equal(quoteSegment("with'quote"), "with'quote");
  assert.equal(quoteSegment('_underscore'), '_underscore');
  // A leading digit is not a valid identifier start, so it must be quoted.
  assert.equal(quoteSegment('1numeric'), '"1numeric"');
  // Anything with a space must be quoted.
  assert.equal(quoteSegment('with space'), '"with space"');
});

test('toOptionValue preserves JSON shapes', () => {
  assert.deepEqual(toOptionValue(null), { kind: 'scalar', value: null });
  assert.deepEqual(toOptionValue(true), { kind: 'scalar', value: true });
  assert.deepEqual(toOptionValue(42), { kind: 'scalar', value: 42 });
  assert.deepEqual(toOptionValue('x'), { kind: 'scalar', value: 'x' });
  assert.deepEqual(toOptionValue([1, 2]), {
    kind: 'list',
    value: [
      { kind: 'scalar', value: 1 },
      { kind: 'scalar', value: 2 },
    ],
  });
  assert.deepEqual(toOptionValue({ a: 1 }), {
    kind: 'set',
    value: { a: { kind: 'scalar', value: 1 } },
  });
});

test('toOptionValue keeps a dotted key intact inside a set', () => {
  const result = toOptionValue({ 'listen.port': 8080 });
  assert.equal(result.kind, 'set');
  if (result.kind !== 'set') return;
  assert.ok('listen.port' in result.value);
  assert.equal(Object.keys(result.value).length, 1);
});

test('an unreachable Nix is its own category', () => {
  // The Nix could not be reached at all. That is a DIFFERENT fact from
  // "the evaluation failed", and the UI must be able to say so.
  assert.equal(
    classifyNixError(
      'exec sessions on running containers: container state improper',
    ),
    'unreachable',
  );
  assert.equal(classifyNixError('spawn nix ENOENT'), 'unreachable');
  assert.equal(classifyNixError('sh: nix: command not found'), 'unreachable');
});

test('classifyNixError maps stderr onto stable categories', () => {
  assert.equal(classifyNixError('error: timeout'), 'timeout');
  assert.equal(classifyNixError("option `x' does not exist"), 'not-found');
  assert.equal(classifyNixError('permission denied'), 'permission-denied');
  assert.equal(
    classifyNixError('error: syntax error, unexpected'),
    'parse-failed',
  );
  assert.equal(
    classifyNixError("experimental Nix feature 'nix-command' is disabled"),
    'unsupported',
  );
  assert.equal(
    classifyNixError('error: assertion failed'),
    'evaluation-failed',
  );
});

test('parseProfileList reads names and store paths', () => {
  const stdout = [
    'Name:               which',
    'Store paths:        /nix/store/bmzdm54j40pz9x0bz0cgwplxnhkks3k2-which-2.23',
    '',
    'Name:               hello',
    'Store paths:        /nix/store/aaa-hello-2.12 /nix/store/bbb-glibc-2.39',
  ].join('\n');

  const generations = parseProfileList(stdout);
  assert.equal(generations.length, 2);
  assert.equal(generations[0]?.profile, 'which');
  assert.equal(generations[0]?.storePaths.length, 1);
  assert.equal(generations[1]?.profile, 'hello');
  assert.equal(generations[1]?.storePaths.length, 2);
});

test('parseProfileList strips ANSI colour codes', () => {
  const stdout = [
    '\x1b[1mName:\x1b[0m               which',
    'Store paths:        /nix/store/aaa-which-2.23',
  ].join('\n');
  const generations = parseProfileList(stdout);
  assert.equal(generations.length, 1);
  assert.equal(generations[0]?.profile, 'which');
});
