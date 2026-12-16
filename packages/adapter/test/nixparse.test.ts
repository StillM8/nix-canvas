/**
 * Parser tests.
 *
 * These are pure — no Nix needed — except for the syntax-check test.
 *
 * The acceptance cases being covered come from the report:
 *   B-35  Open and save an unchanged project: no semantic change.
 *   B-36  Quoted keys containing dots: keep attribute paths as segments.
 *   B-37  Literal text resembling Nix interpolation: round-trip safely.
 *   B-39  Quotes, backslashes, multiline text and Unicode.
 *   B-45  Unsupported lambda/let/with: retain the exact source.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  parseNixFile,
  quoteNixString,
  unquoteNixString,
} from '../src/nixparse.ts';

test('parses a simple attribute set', () => {
  const source = `{
    networking.hostName = "host";
    time.timeZone = "UTC";
  }`;
  const parsed = parseNixFile(source);
  assert.equal(parsed.diagnostics.length, 0);

  // The map is keyed by the TOP-LEVEL attribute, and the entry keeps the
  // full path of the assignment it describes.
  assert.ok(parsed.topLevel['networking']);
  assert.deepEqual(parsed.topLevel['networking']?.path, [
    'networking',
    'hostName',
  ]);
  assert.equal(parsed.topLevel['networking']?.value.kind, 'string');
  assert.equal(parsed.topLevel['networking']?.value.scalar, 'host');

  assert.ok(parsed.topLevel['time']);
  assert.equal(parsed.topLevel['time']?.value.scalar, 'UTC');
});

test('a dotted key is ONE segment, not two (B-36)', () => {
  const source = `{
    services.demo = {
      "listen.port" = 8080;
      "listen.host" = "127.0.0.1";
    };
  }`;
  const parsed = parseNixFile(source);
  const demo = parsed.topLevel['services'];
  assert.ok(demo);
  assert.equal(demo.value.kind, 'attrset');

  const attrs = demo.value.attrs ?? {};
  const keys = Object.keys(attrs);
  assert.ok(
    keys.some((k) => k.includes('listen.port')),
    `expected a "listen.port" key, got ${keys.join(', ')}`,
  );

  // The path must be segments, and the quoted one must stay a single
  // segment containing a dot.
  const dotted = Object.values(attrs).find((a) =>
    a.path.includes('listen.port'),
  );
  assert.ok(dotted, 'the dotted assignment must be found');
  assert.deepEqual(dotted.path, ['services', 'demo', 'listen.port']);
});

test('an unquoted dotted path is a nested path', () => {
  const source = `{
    networking.hostName = "host";
  }`;
  const parsed = parseNixFile(source);
  const assignment = parsed.all.find((a) => a.path.length === 2);
  assert.ok(assignment);
  assert.deepEqual(assignment.path, ['networking', 'hostName']);
});

test('comments and formatting survive outside a managed span (B-35)', () => {
  const source = `# A leading comment
{
  # An inner comment
  networking.hostName = "host";   # trailing comment
  /* block */
  time.timeZone = "UTC";
}
`;
  const parsed = parseNixFile(source);
  assert.equal(parsed.diagnostics.length, 0);

  // The span of an assignment covers only that assignment, so the
  // surrounding comments are untouched.
  const host = parsed.all.find(
    (a) => a.path.join('.') === 'networking.hostName',
  );
  assert.ok(host);
  assert.ok(
    !host.span.text.includes('#'),
    'the span must not swallow comments',
  );
  assert.ok(host.span.text.includes('"host"'));
});

test('an unsupported expression is source-owned and kept verbatim (B-45)', () => {
  const source = `{
    services.thing = with pkgs; [ a b ];
    networking.hostName = "host";
  }`;
  const parsed = parseNixFile(source);
  const thing = parsed.all.find((a) => a.path.join('.') === 'services.thing');
  assert.ok(thing, 'the assignment must still be recorded');
  assert.equal(thing.managed, false);
  assert.ok(thing.sourceOwnedReason);
  assert.ok(
    thing.span.text.includes('with pkgs'),
    'the original source must be preserved exactly',
  );
});

test('a function value is source-owned', () => {
  const source = `{
    build = x: x + 1;
  }`;
  const parsed = parseNixFile(source);
  const build = parsed.all.find((a) => a.path.join('.') === 'build');
  assert.ok(build);
  assert.equal(build.managed, false);
  assert.ok(build.span.text.includes('x: x + 1'));
});

test('a string with an interpolation is source-owned', () => {
  const source = `{
    greeting = "hello \${name}";
  }`;
  const parsed = parseNixFile(source);
  const greeting = parsed.all.find((a) => a.path.join('.') === 'greeting');
  assert.ok(greeting);
  assert.equal(greeting.value.kind, 'interpolation');
  assert.equal(greeting.managed, false);
  assert.ok(greeting.span.text.includes('${name}'));
});

test('string encoding round-trips exactly (B-37, B-39)', () => {
  const cases = [
    'plain',
    'with "quotes"',
    'with \\ backslash',
    'with ${interpolation}',
    'with $dollar',
    'with\nnewline',
    'with\ttab',
    'unicode: héllo 🎉',
    'trailing space ',
  ];
  for (const value of cases) {
    const encoded = quoteNixString(value);
    const decoded = unquoteNixString(encoded);
    assert.equal(
      decoded,
      value,
      `round trip failed for ${JSON.stringify(value)}`,
    );
  }
});

test('an encoded string cannot smuggle an interpolation (B-37)', () => {
  const encoded = quoteNixString('${pkgs.hello}');
  // The dollar must be escaped, so the encoded form contains `\${` and
  // NOT a bare `${`. Verified against the evaluator: `"a\${b}c"`
  // evaluates to the literal `a${b}c`, while `"a${b}c"` tries to
  // interpolate `b`.
  assert.ok(encoded.includes('\\$'), `the dollar must be escaped: ${encoded}`);
  assert.ok(
    !/[^\\]\$\{/.test(encoded),
    `the encoded form must not contain a live interpolation: ${encoded}`,
  );
  assert.equal(unquoteNixString(encoded), '${pkgs.hello}');
});

test('integers and floats are parsed as numbers', () => {
  const source = `{
    count = 42;
    ratio = 3.14;
    negative = -7;
  }`;
  const parsed = parseNixFile(source);
  const count = parsed.all.find((a) => a.path.join('.') === 'count');
  assert.equal(count?.value.kind, 'int');
  assert.equal(count?.value.scalar, 42);

  const ratio = parsed.all.find((a) => a.path.join('.') === 'ratio');
  assert.equal(ratio?.value.kind, 'float');
  assert.equal(ratio?.value.scalar, 3.14);

  const negative = parsed.all.find((a) => a.path.join('.') === 'negative');
  assert.equal(negative?.value.scalar, -7);
});

test('booleans and null are parsed', () => {
  const source = `{
    enabled = true;
    disabled = false;
    nothing = null;
  }`;
  const parsed = parseNixFile(source);
  assert.equal(
    parsed.all.find((a) => a.path.join('.') === 'enabled')?.value.scalar,
    true,
  );
  assert.equal(
    parsed.all.find((a) => a.path.join('.') === 'disabled')?.value.scalar,
    false,
  );
  assert.equal(
    parsed.all.find((a) => a.path.join('.') === 'nothing')?.value.scalar,
    null,
  );
});

test('a list of literals is managed', () => {
  const source = `{
    networking.firewall.allowedTCPPorts = [ 22 80 443 ];
  }`;
  const parsed = parseNixFile(source);
  const ports = parsed.all.find(
    (a) => a.path.join('.') === 'networking.firewall.allowedTCPPorts',
  );
  assert.ok(ports);
  assert.equal(ports.value.kind, 'list');
  assert.equal(ports.value.items?.length, 3);
  assert.equal(ports.managed, true);
});

test('a module header is skipped, not treated as an assignment', () => {
  const source = `{
  config,
  lib,
  pkgs,
  ...
}:
{
  networking.hostName = "host";
}
`;
  const parsed = parseNixFile(source);
  const host = parsed.all.find(
    (a) => a.path.join('.') === 'networking.hostName',
  );
  assert.ok(host, 'the assignment must be found');
  assert.equal(host.value.scalar, 'host');
});

test('spans cover exactly the assignment text', () => {
  const source = `{
  networking.hostName = "host";
  time.timeZone = "UTC";
}`;
  const parsed = parseNixFile(source);
  const host = parsed.all.find(
    (a) => a.path.join('.') === 'networking.hostName',
  );
  assert.ok(host);
  assert.equal(source.slice(host.span.start, host.span.end), host.span.text);
  assert.equal(host.span.text, 'networking.hostName = "host";');

  const zone = parsed.all.find((a) => a.path.join('.') === 'time.timeZone');
  assert.ok(zone);
  assert.equal(source.slice(zone.span.start, zone.span.end), zone.span.text);
});

test('a file that cannot be parsed yields diagnostics, not a crash', () => {
  const parsed = parseNixFile('{ this is not nix ]]]');
  assert.ok(parsed.diagnostics.length > 0);
});
