/**
 * The command bar.
 *
 * nix-inspect's best idea is a path navigator: type an attribute path
 * and see the value, live, with tab completion.
 *
 * The properties under test:
 *
 *  - The path is a SEGMENT array, never a dotted string, because a
 *    segment may contain a dot (report B-36).
 *  - A quoted segment may contain a dot, and survives the round trip.
 *  - A malformed path is refused with a reason, not guessed at.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatOptionPath, parseOptionPath } from '../src/command.ts';

test('a dotted path is split into segments', () => {
  const parsed = parseOptionPath('networking.hostName');
  assert.deepEqual(parsed.segments, ['networking', 'hostName']);
  assert.equal(parsed.error, undefined);
});

test('a segment with a dot is quoted, and stays one segment', () => {
  // A segment containing a dot is ONE key, never two (report B-36).
  const parsed = parseOptionPath('"demo.local".x');
  assert.deepEqual(parsed.segments, ['demo.local', 'x']);
});

test('an unquoted path with a dot IS two segments', () => {
  // The quote is what makes it one. Without it, the dot separates.
  const parsed = parseOptionPath('demo.local');
  assert.deepEqual(parsed.segments, ['demo', 'local']);
});

test('a path round trips', () => {
  for (const path of [
    'networking.hostName',
    'services.openssh.enable',
    '"demo.local".x',
    'a."b.c".d',
  ]) {
    const parsed = parseOptionPath(path);
    const again = parseOptionPath(formatOptionPath(parsed.segments));
    assert.deepEqual(
      again.segments,
      parsed.segments,
      `${path} did not survive the round trip`,
    );
  }
});

test('a malformed path is refused with a reason', () => {
  // A trailing dot is a path being typed, not a path to look up.
  const trailing = parseOptionPath('networking.');
  assert.equal(trailing.error !== undefined, true);
  assert.deepEqual(trailing.segments, []);

  // And so is a leading one.
  const leading = parseOptionPath('.networking');
  assert.equal(leading.error !== undefined, true);

  // An unclosed quote is refused too.
  const unclosed = parseOptionPath('"networking');
  assert.equal(unclosed.error !== undefined, true);
});

test('an empty path is empty, not an error', () => {
  const parsed = parseOptionPath('   ');
  assert.deepEqual(parsed.segments, []);
  assert.equal(parsed.error, undefined);
});

test('a single segment is one segment', () => {
  assert.deepEqual(parseOptionPath('networking').segments, ['networking']);
});
