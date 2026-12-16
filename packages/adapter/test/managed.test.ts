/**
 * The managed editing subset.
 *
 * The report (§20.1) requires the supported subset to be published, and
 * requires that "unsupported regions stay source-owned and are never
 * flattened to their evaluated value" (B-45).
 *
 * So the tests here are about TWO things: that the writable kinds are
 * right, and that everything else is REFUSED with a reason rather than
 * quietly dropped or flattened.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MANAGED_SUBSET,
  editabilityOf,
  stripConstraints,
} from '../src/managed.ts';

test('the scalar kinds are writable', () => {
  assert.deepEqual(editabilityOf('string'), { editable: true, kind: 'string' });
  assert.deepEqual(editabilityOf('boolean'), { editable: true, kind: 'bool' });
  assert.deepEqual(editabilityOf('int'), { editable: true, kind: 'int' });
  assert.deepEqual(editabilityOf('float'), { editable: true, kind: 'float' });
});

test('a list of a writable type is writable', () => {
  assert.deepEqual(editabilityOf('list of integer'), {
    editable: true,
    kind: 'list',
  });
  assert.deepEqual(editabilityOf('list of string'), {
    editable: true,
    kind: 'list',
  });
});

test('an attribute set is writable', () => {
  assert.deepEqual(editabilityOf('attribute set'), {
    editable: true,
    kind: 'attrset',
  });
});

test("Nix's constrained type descriptions are understood", () => {
  // The REAL descriptions, as the evaluator reports them.
  assert.equal(
    stripConstraints(
      'string matching the pattern ^$|^[[:alnum:]]([[:alnum:]_-]{0,61}[[:alnum:]])?$',
    ),
    'string',
  );
  assert.equal(
    stripConstraints(
      'list of 16 bit unsigned integer; between 0 and 65535 (both inclusive)',
    ),
    'list of integer',
  );
  assert.equal(
    stripConstraints('null or string without spaces'),
    'null or string',
  );

  // And the types they become are writable.
  assert.equal(
    editabilityOf(
      'string matching the pattern ^$|^[[:alnum:]]([[:alnum:]_-]{0,61}[[:alnum:]])?$',
    ).kind,
    'string',
  );
  assert.equal(
    editabilityOf(
      'list of 16 bit unsigned integer; between 0 and 65535 (both inclusive)',
    ).kind,
    'list',
  );
});

test('a submodule is refused, with the reason', () => {
  const outcome = editabilityOf('submodule');
  assert.equal(outcome.editable, false);
  assert.ok(
    outcome.reason?.includes('submodule'),
    `the reason must name the submodule: ${outcome.reason}`,
  );
});

test('a list of a package is refused, because a package is not a literal', () => {
  // A package's source form is a DERIVATION CALL, not a literal. Writing
  // it as a literal would change what the source says.
  const outcome = editabilityOf('list of package');
  assert.equal(outcome.editable, false);
  assert.ok(outcome.reason?.length);
});

test('a function and a path are refused', () => {
  assert.equal(editabilityOf('function').editable, false);
  assert.equal(editabilityOf('path').editable, false);
});

test('an option with no declared type is refused', () => {
  const outcome = editabilityOf('');
  assert.equal(outcome.editable, false);
  assert.ok(
    outcome.reason?.includes('no declared type'),
    `the reason must say why: ${outcome.reason}`,
  );
});

test('a union writes the form that matches the value', () => {
  // "null or string" is how Nix says "not set, or a string". The useful
  // side is the string.
  const outcome = editabilityOf('null or string');
  assert.equal(outcome.editable, true);
  assert.equal(outcome.kind, 'string');
  assert.ok(
    outcome.reason?.includes('union'),
    `the reason must say it is a union: ${outcome.reason}`,
  );
});

test('the published subset says what is not written', () => {
  assert.ok(MANAGED_SUBSET.kinds.includes('attrset'));
  assert.ok(MANAGED_SUBSET.kinds.includes('list'));
  assert.ok(
    MANAGED_SUBSET.notWritten.includes('submodules'),
    'the subset must publish that submodules are not written',
  );
  assert.ok(
    MANAGED_SUBSET.rule.includes('source-owned'),
    'the rule must say a region stays source-owned',
  );
});
