/**
 * The type-directed forms.
 *
 * MyNixOS generates a form per NixOS option type, and its docs warn about
 * the thing that makes this hard:
 *
 *   "a 'String' field needs no quotes while a 'Nix expression' field
 *    does"
 *
 * So the form follows the option's DECLARED TYPE, and the type is shown
 * next to the field.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  formatFormValue,
  formFor,
  parseFormValue,
  stripConstraints,
} from '../src/forms.ts';

test('a boolean gets a switch', () => {
  const spec = formFor('boolean');
  assert.equal(spec.kind, 'boolean');
  assert.equal(spec.quoted, false);
});

test('an integer gets a number field', () => {
  assert.equal(formFor('int').kind, 'number');
  assert.equal(formFor('integer').kind, 'number');
  assert.equal(formFor('signed integer').kind, 'number');
});

test('a string gets a text field, and says it is quoted', () => {
  const spec = formFor('string');
  assert.equal(spec.kind, 'text');
  assert.equal(
    spec.quoted,
    true,
    'a string is written with quotes, so the user does not type them',
  );
});

test('a list gets a list form, one item per row', () => {
  const spec = formFor('list of integer');
  assert.equal(spec.kind, 'list');
  assert.equal(spec.element, 'number');
  assert.equal(formFor('list of string').element, 'string');
});

test('an attribute set gets a set form', () => {
  const spec = formFor('attribute set of (list of string)');
  assert.equal(spec.kind, 'set');
  assert.equal(spec.value, 'string');
});

test('a port gets a port form', () => {
  const spec = formFor('port');
  assert.equal(spec.kind, 'port');
});

test('the constraints are stripped before the type is recognised', () => {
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

  // And the forms they produce.
  assert.equal(
    formFor(
      'list of 16 bit unsigned integer; between 0 and 65535 (both inclusive)',
    ).kind,
    'list',
  );
  assert.equal(
    formFor(
      'string matching the pattern ^$|^[[:alnum:]]([[:alnum:]_-]{0,61}[[:alnum:]])?$',
    ).kind,
    'text',
  );
});

test('"null or string" is edited as a string', () => {
  // The useful side of the union is the string.
  const spec = formFor('null or string');
  assert.equal(spec.kind, 'text');
});

test('a list value round trips', () => {
  const spec = formFor('list of integer');
  const parsed = parseFormValue(spec, '22\n80\n443');
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.ok ? parsed.value : null, [22, 80, 443]);
});

test('a set value round trips', () => {
  const spec = formFor('attribute set of string');
  const parsed = parseFormValue(spec, 'host = a.example\nport = 8080');
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.ok ? parsed.value : null, {
    host: 'a.example',
    port: '8080',
  });
});

test('a malformed value is REFUSED, with a reason', () => {
  // The value never reaches the planner, so a mistake is reported where
  // it was made.
  const ports = parseFormValue(formFor('list of integer'), '22\nnot-a-number');
  assert.equal(ports.ok, false);
  assert.ok(
    ports.ok ? false : ports.reason.includes('not-a-number'),
    `the reason must name the bad item: ${ports.ok ? '' : ports.reason}`,
  );

  const set = parseFormValue(
    formFor('attribute set of string'),
    'no equals sign',
  );
  assert.equal(set.ok, false);

  const bool = parseFormValue(formFor('boolean'), 'maybe');
  assert.equal(bool.ok, false);
});

test('a port out of range is refused', () => {
  const parsed = parseFormValue(formFor('port'), '70000');
  assert.equal(parsed.ok, false);
  assert.ok(
    parsed.ok ? false : parsed.reason.includes('65535'),
    `the reason must give the range: ${parsed.ok ? '' : parsed.reason}`,
  );
});

test('a form round trips its value', () => {
  for (const [type, value] of [
    ['string', 'hello'],
    ['boolean', true],
    ['integer', 42],
    ['list of integer', [1, 2, 3]],
    ['attribute set of string', { a: 'x', b: 'y' }],
  ] as Array<[string, unknown]>) {
    const spec = formFor(type);
    const text = formatFormValue(spec, value);
    const parsed = parseFormValue(spec, text);
    assert.ok(parsed.ok, `${type} must round trip`);
    assert.deepEqual(
      parsed.ok ? parsed.value : null,
      value,
      `${type} did not round trip`,
    );
  }
});
