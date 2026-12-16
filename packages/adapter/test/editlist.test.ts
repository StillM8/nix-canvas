/**
 * Editing of lists and attribute sets.
 *
 * The report's managed-syntax contract (§20.1) lists "Literal scalar
 * values" and "Literal ordered lists" as part of the supported subset, so
 * both must be editable — and both must keep the surrounding source
 * intact.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyEdit, contentHash, renderEditValue } from '../src/edit.ts';

const SOURCE = `{
  networking.firewall.allowedTCPPorts = [ 22 80 ];
  networking.firewall.allowedUDPPorts = [ 53 ];
  services.demo = {
    enable = true;
    label = "demo";
  };
}
`;

function edit(path: string[], value: Parameters<typeof applyEdit>[1]['value']) {
  return applyEdit(SOURCE, {
    path,
    value,
    expectedHash: contentHash(SOURCE),
  });
}

test('a list can be replaced', () => {
  const outcome = edit(['networking', 'firewall', 'allowedTCPPorts'], {
    kind: 'list',
    value: [
      { kind: 'int', value: 22 },
      { kind: 'int', value: 443 },
    ],
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  assert.ok(outcome.content.includes('allowedTCPPorts = [ 22 443 ];'));
  // The other list must be untouched.
  assert.ok(outcome.content.includes('allowedUDPPorts = [ 53 ];'));
});

test('a list can be emptied', () => {
  const outcome = edit(['networking', 'firewall', 'allowedUDPPorts'], {
    kind: 'list',
    value: [],
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  assert.ok(outcome.content.includes('allowedUDPPorts = [ ];'));
  assert.ok(outcome.content.includes('allowedTCPPorts = [ 22 80 ];'));
});

test('an attribute set can be replaced', () => {
  const outcome = edit(['services', 'demo'], {
    kind: 'attrset',
    value: {
      enable: { kind: 'bool', value: false },
      label: { kind: 'string', value: 'renamed' },
    },
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  assert.ok(outcome.content.includes('enable = false;'));
  assert.ok(outcome.content.includes('label = "renamed";'));
});

test('a value inside an attribute set can be edited', () => {
  const outcome = edit(['services', 'demo', 'label'], {
    kind: 'string',
    value: 'changed',
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  assert.ok(outcome.content.includes('label = "changed";'));
  // The sibling must survive.
  assert.ok(outcome.content.includes('enable = true;'));
});

test('a list of strings renders correctly', () => {
  assert.equal(
    renderEditValue({
      kind: 'list',
      value: [
        { kind: 'string', value: 'a' },
        { kind: 'string', value: 'b' },
      ],
    }),
    '[ "a" "b" ]',
  );
});

test('a list containing a value that looks like an interpolation is escaped', () => {
  const outcome = edit(['networking', 'firewall', 'allowedUDPPorts'], {
    kind: 'list',
    value: [{ kind: 'string', value: '${evil}' }],
  });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  assert.ok(
    outcome.content.includes('\\${evil}'),
    `the interpolation must be escaped: ${outcome.content}`,
  );
});

test('a null value can be written', () => {
  const outcome = edit(['services', 'demo', 'label'], { kind: 'null' });
  assert.equal(outcome.kind, 'applied');
  if (outcome.kind !== 'applied') return;
  assert.ok(outcome.content.includes('label = null;'));
});
