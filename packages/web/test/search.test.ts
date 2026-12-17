/**
 * The search operators.
 *
 * MyNixOS searches 32,688 options and 139,508 packages with these
 * operators, and they are what make it feel like a tool rather than a
 * filter:
 *
 *   =exact   ~fuzzy   !inverse   ^prefix   .suffix$
 *
 *   space = AND, `|` = OR, `"quoted"` escapes.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  describeQuery,
  fuzzyMatch,
  matchValue,
  matchesQuery,
  matchesTerm,
  parseQuery,
} from '../src/search.ts';

test('a plain word is a substring match', () => {
  const query = parseQuery('host');
  assert.equal(query.terms.length, 1);
  assert.equal(query.terms[0]?.mode, 'contains');
  assert.ok(matchesQuery(query, 'networking.hostName'));
  assert.ok(!matchesQuery(query, 'services.openssh.enable'));
});

test('the prefix operator', () => {
  const query = parseQuery('^host');
  assert.equal(query.terms[0]?.mode, 'prefix');
  assert.ok(matchesQuery(query, 'hostName'));
  assert.ok(!matchesQuery(query, 'myhostName'));
});

test('the prefix applies to the LAST segment of a path', () => {
  // An option is `networking.hostName`, and what someone means by
  // `^host` is "the option's NAME starts with host" — not "the whole
  // path starts with host", which would never match anything, because
  // every option path starts with its subsystem.
  const query = parseQuery('^host');
  assert.ok(matchesQuery(query, 'networking.hostName'));
  assert.ok(matchesQuery(query, 'networking.hostId'));
  assert.ok(!matchesQuery(query, 'networking.myHostName'));
});

test('the suffix operator', () => {
  const query = parseQuery('.enable$');
  assert.equal(query.terms[0]?.mode, 'suffix');
  assert.ok(matchesQuery(query, 'services.openssh.enable'));
  assert.ok(!matchesQuery(query, 'networking.hostName'));
});

test('the suffix applies to the last segment too', () => {
  const query = parseQuery('.enable$');
  assert.ok(matchesQuery(query, 'services.openssh.enable'));
  assert.ok(!matchesQuery(query, 'services.openssh.enableExtra'));
});

test('the exact operator', () => {
  const query = parseQuery('=hostName');
  assert.equal(query.terms[0]?.mode, 'exact');
  assert.ok(matchesQuery(query, 'hostName'));
  assert.ok(!matchesQuery(query, 'hostNameExtra'));
});

test('the fuzzy operator', () => {
  const query = parseQuery('~hnm');
  assert.equal(query.terms[0]?.mode, 'fuzzy');
  assert.ok(matchesQuery(query, 'networking.hostName'));
  assert.ok(!matchesQuery(query, 'services.openssh.enable'));
});

test('the negation operator', () => {
  const query = parseQuery('!=hostName');
  assert.equal(query.terms[0]?.mode, 'not-exact');
  assert.ok(!matchesQuery(query, 'hostName'));
  assert.ok(matchesQuery(query, 'hostNameExtra'));

  const prefix = parseQuery('!^host');
  assert.equal(prefix.terms[0]?.mode, 'not-prefix');
  assert.ok(!matchesQuery(prefix, 'hostName'));
  assert.ok(matchesQuery(prefix, 'myhostName'));
});

test('several terms are ANDed', () => {
  const query = parseQuery('host enable');
  assert.equal(query.terms.length, 2);

  // The terms need DIFFERENT fields to match in. `services.openssh.enable`
  // carries `enable`, and `networking.hostName` carries `host`, so a row
  // with both matches.
  assert.ok(
    matchesQuery(query, 'networking.hostName', 'services.openssh.enable'),
  );

  // A row with only ONE of the words does not.
  assert.ok(!matchesQuery(query, 'services.openssh.enable', 'boolean'));
  assert.ok(!matchesQuery(query, 'networking.hostName', 'string'));
});

test('a pipe makes a term an OR', () => {
  const query = parseQuery('host | enable');
  assert.equal(query.terms.length, 2);
  assert.equal(query.terms[1]?.or, true);
  assert.ok(matchesQuery(query, 'services.openssh.enable'));
  assert.ok(matchesQuery(query, 'networking.hostName'));
});

test('a quoted term may contain spaces', () => {
  const query = parseQuery('"host name"');
  assert.equal(query.terms.length, 1);
  assert.equal(query.terms[0]?.text, 'host name');
  assert.ok(matchesQuery(query, 'a host name here'));
});

test('an empty query matches everything', () => {
  const query = parseQuery('   ');
  assert.equal(query.empty, true);
  assert.ok(matchesQuery(query, 'anything'));
});

test('a term matches if ANY field matches', () => {
  const term = parseQuery('^host').terms[0];
  assert.ok(term !== undefined);
  assert.ok(matchesTerm(term, 'something-else', 'hostName'));
  assert.ok(!matchesTerm(term, 'something-else', 'otherName'));
});

test('the fuzzy match allows gaps', () => {
  assert.ok(fuzzyMatch('hnm', 'hostName'));
  assert.ok(fuzzyMatch('host', 'hostName'));
  assert.ok(!fuzzyMatch('xyz', 'hostName'));
});

test('the modes match what they say', () => {
  assert.equal(matchValue('prefix', 'host', 'hostName'), true);
  assert.equal(matchValue('prefix', 'host', 'myhost'), false);
  assert.equal(matchValue('suffix', 'Name', 'hostName'), true);
  assert.equal(matchValue('suffix', 'host', 'hostName'), false);
  assert.equal(matchValue('exact', 'host', 'host'), true);
  assert.equal(matchValue('exact', 'host', 'hostName'), false);
});

test('the query is described, so the user knows what is being done', () => {
  const what = describeQuery(parseQuery('^host | .enable$'));
  assert.ok(what.includes('starts with'), `the description must say: ${what}`);
  assert.ok(what.includes('ends with'), `the description must say: ${what}`);
  assert.ok(what.includes('or '), `the description must say: ${what}`);
});

test('an empty query has no description', () => {
  assert.equal(describeQuery(parseQuery('')), '');
});
