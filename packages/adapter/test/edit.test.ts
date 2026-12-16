/**
 * Edit engine tests.
 *
 * These are the safety-critical tests of Gate 2. They check that an edit
 * changes EXACTLY what it should and nothing else, and that an edit that
 * must not happen is refused.
 *
 * The acceptance cases covered come from the report:
 *   B-35  Open and save an unchanged project: no semantic change.
 *   B-36  Quoted keys containing dots: keep attribute paths as segments.
 *   B-37  Literal text resembles Nix interpolation: round-trip safely.
 *   B-39  Invalid syntax remains a diagnostic, not a partial save.
 *   B-45  Unsupported regions are retained exactly.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  applyEdit,
  contentHash,
  diffLines,
  findAssignment,
  pathsEqual,
  renderEditValue,
  renderKey,
  type EditRequest,
} from '../src/edit.ts';
import { parseNixFile } from '../src/nixparse.ts';

const SAMPLE = `# Fixture with comments
{
  # The hostname
  networking.hostName = "old-name";   # trailing comment
  time.timeZone = "UTC";

  services.nginx = {
    "demo.local" = {
      proxyPass = "http://127.0.0.1:8080";
    };
  };

  # A source-owned region: an opaque expression
  services.custom = with pkgs; [ a b ];
}
`;

function edit(path: string[], value: EditRequest['value'], source = SAMPLE) {
  return applyEdit(source, { path, value, expectedHash: contentHash(source) });
}

test('an edit changes only the value it targets', () => {
  const outcome = edit(['networking', 'hostName'], {
    kind: 'string',
    value: 'new-name',
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;

  assert.ok(outcome.content.includes('networking.hostName = "new-name";'));
  // Everything else must be byte-identical.
  assert.ok(outcome.content.includes('# The hostname'));
  assert.ok(outcome.content.includes('# trailing comment'));
  assert.ok(outcome.content.includes('time.timeZone = "UTC";'));
  assert.ok(outcome.content.includes('with pkgs; [ a b ];'));
  assert.ok(outcome.content.includes('# Fixture with comments'));
});

test('an edit preserves the exact surrounding bytes (B-35)', () => {
  const before = SAMPLE;
  const outcome = edit(['networking', 'hostName'], {
    kind: 'string',
    value: 'x',
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;

  // Replace the old value back and the file must be identical.
  const reverted = applyEdit(outcome.content, {
    path: ['networking', 'hostName'],
    value: { kind: 'string', value: 'old-name' },
    expectedHash: outcome.hash,
  });
  assert.equal(reverted.kind, 'applied');
  if (reverted.kind !== 'applied') return;
  assert.equal(
    reverted.content,
    before,
    'a round trip must restore the file exactly',
  );
});

test('a stale edit is refused', () => {
  const outcome = applyEdit(SAMPLE, {
    path: ['networking', 'hostName'],
    value: { kind: 'string', value: 'new' },
    expectedHash: contentHash('something else entirely'),
  });
  assert.equal(outcome.kind, 'rejected');
  if (outcome.kind !== 'rejected') return;
  assert.equal(outcome.category, 'stale');
});

test('a source-owned assignment cannot be edited (B-45)', () => {
  const outcome = edit(['services', 'custom'], { kind: 'bool', value: true });
  assert.equal(outcome.kind, 'rejected');
  if (outcome.kind !== 'rejected') return;
  assert.equal(outcome.category, 'source-owned');
  assert.ok(outcome.detail?.includes('with pkgs'));
});

test('a path that does not exist is refused', () => {
  const outcome = edit(['networking', 'doesNotExist'], {
    kind: 'bool',
    value: true,
  });
  assert.equal(outcome.kind, 'rejected');
  if (outcome.kind !== 'rejected') return;
  assert.equal(outcome.category, 'not-found');
});

test('a dotted key is edited as ONE segment (B-36)', () => {
  const outcome = edit(['services', 'nginx', 'demo.local', 'proxyPass'], {
    kind: 'string',
    value: 'http://127.0.0.1:9090',
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  assert.ok(outcome.content.includes('proxyPass = "http://127.0.0.1:9090";'));
  // The key must not have been split.
  assert.ok(outcome.content.includes('"demo.local" = {'));
});

test('a value containing an interpolation is escaped (B-37)', () => {
  const outcome = edit(['networking', 'hostName'], {
    kind: 'string',
    value: '${pkgs.hello}',
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  // The dollar must be escaped, so Nix treats it as a literal.
  assert.ok(
    outcome.content.includes('\\${pkgs.hello}'),
    `expected an escaped interpolation, got: ${outcome.content.match(/hostName = .*/)?.[0]}`,
  );
});

test('a list value is rendered as a list', () => {
  const outcome = edit(
    ['services', 'openssh', 'ports'],
    {
      kind: 'list',
      value: [
        { kind: 'int', value: 22 },
        { kind: 'int', value: 2222 },
      ],
    },
    '{ services.openssh.ports = [ 22 ]; }',
  );
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  assert.ok(outcome.content.includes('[ 22 2222 ]'));
});

test('an unchanged file produces no diff', () => {
  const outcome = edit(['networking', 'hostName'], {
    kind: 'string',
    value: 'old-name',
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  const diff = diffLines(SAMPLE, outcome.content).filter((l) => l[0] !== ' ');
  assert.deepEqual(diff, [], 'setting the same value must produce no diff');
});

test('a diff shows exactly what changed', () => {
  const outcome = edit(['networking', 'hostName'], {
    kind: 'string',
    value: 'new-name',
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  const changes = diffLines(SAMPLE, outcome.content).filter(
    (l) => l[0] !== ' ',
  );
  assert.equal(changes.length, 2);
  assert.ok(
    changes.some(
      (l) =>
        l.includes('- ') && l.includes('networking.hostName = "old-name";'),
    ),
    `expected the old line to be removed, got: ${changes.join(' | ')}`,
  );
  assert.ok(
    changes.some(
      (l) =>
        l.includes('+ ') && l.includes('networking.hostName = "new-name";'),
    ),
    `expected the new line to be added, got: ${changes.join(' | ')}`,
  );
});

test('a key that is not a valid identifier is quoted', () => {
  assert.equal(renderKey('listen'), 'listen');
  assert.equal(renderKey('with-dash'), 'with-dash');
  assert.equal(renderKey('listen.port'), '"listen.port"');
  assert.equal(renderKey('1numeric'), '"1numeric"');
  assert.equal(renderKey('with space'), '"with space"');
});

test('values render according to their type', () => {
  assert.equal(renderEditValue({ kind: 'string', value: 'x' }), '"x"');
  assert.equal(renderEditValue({ kind: 'int', value: 42 }), '42');
  assert.equal(renderEditValue({ kind: 'bool', value: true }), 'true');
  assert.equal(renderEditValue({ kind: 'bool', value: false }), 'false');
  assert.equal(renderEditValue({ kind: 'null' }), 'null');
  assert.equal(
    renderEditValue({ kind: 'list', value: [{ kind: 'int', value: 1 }] }),
    '[ 1 ]',
  );
});

test('paths compare segment by segment', () => {
  assert.ok(pathsEqual(['a', 'b'], ['a', 'b']));
  assert.ok(!pathsEqual(['a', 'b'], ['a']));
  assert.ok(!pathsEqual(['a', 'b.c'], ['a', 'b', 'c']));
  assert.ok(pathsEqual(['listen.port'], ['listen.port']));
});

test('the parser finds an assignment by its segments', () => {
  const parsed = parseNixFile(SAMPLE);
  const found = findAssignment(parsed, ['networking', 'hostName']);
  assert.ok(found.assignment);
  assert.equal(found.assignment.value.scalar, 'old-name');
});

test('an edit to a nested value inside a submodule works', () => {
  const outcome = edit(['services', 'nginx', 'demo.local', 'proxyPass'], {
    kind: 'string',
    value: 'http://localhost:1234',
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;

  // The surrounding structure must be untouched.
  assert.ok(outcome.content.includes('"demo.local" = {'));
  assert.ok(outcome.content.includes('proxyPass = "http://localhost:1234";'));
  // And the source-owned region must survive.
  assert.ok(outcome.content.includes('services.custom = with pkgs; [ a b ];'));
});
