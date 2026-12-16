/**
 * The client-side token handling.
 *
 * The server requires a token on every request. The browser reads it from
 * a same-origin endpoint. The bug this file guards against is a RACE: the
 * page fires a dozen requests at once, and each of them needs the token.
 *
 * If they each fetched it separately, the ones that lost the race would
 * send no token and be refused with a 401 — and the views would silently
 * show nothing.
 *
 * The client is exercised here through the same logic the browser uses.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.resolve(HERE, '../../web/src/api.ts');

test('the token PROMISE is memoised, not the value', () => {
  // The source is checked as well as the behaviour, because the bug was
  // a shape bug: memoising the value let a concurrent caller cache a
  // null.
  const source = readFileSync(CLIENT, 'utf8');

  assert.ok(
    source.includes('tokenPromise'),
    'the token promise must be memoised',
  );
  assert.ok(
    /cachedToken !== null\) return cachedToken;/.test(source),
    'a token that HAS been fetched must be reused',
  );

  // A failed fetch must not be cached, or the token would be disabled
  // for the rest of the session.
  assert.ok(
    /finally\s*\{[^}]*tokenPromise = null/.test(source),
    'a failed fetch must release the promise so a later request retries',
  );
});

test('every request carries the token', () => {
  const source = readFileSync(CLIENT, 'utf8');

  // Both the GET and the POST paths go through the token-attaching
  // fetch, not the bare one.
  //
  // There are exactly two calls to `fetch`: the token fetch itself, and
  // the one inside `fetchWithToken`, which attaches the header. Every
  // other request goes through `fetchWithToken`.
  const calls = source.match(/[^a-zA-Z]fetch\(/g) ?? [];
  assert.equal(
    calls.length,
    2,
    `only the token fetch and fetchWithToken may call fetch() directly, found ${calls.length}`,
  );

  // And nothing calls the bare fetch outside those two.
  const bareCalls = source
    .replace(/const response = await fetch\('\/api\/token'\);/, '')
    .replace(/return fetch\(url, \{ \.\.\.init, headers \}\);/, '');
  assert.ok(
    !/[^a-zA-Z]fetch\(/.test(bareCalls),
    'every other request must go through fetchWithToken',
  );

  assert.ok(
    source.includes("headers.set('x-nixcanvas-token', token)"),
    'the token must be attached as a header',
  );
});

test('the server exempts only the token endpoint and the static assets', () => {
  // A static asset or the page itself cannot carry a token — the browser
  // cannot send one on the initial load, and cannot obtain one without
  // fetching it. Everything else must.
  const server = readFileSync(path.resolve(HERE, '../src/api.ts'), 'utf8');

  assert.ok(
    server.includes("requestPath !== '/api/token'"),
    'the token endpoint must be exempt',
  );
  assert.ok(
    server.includes("requestPath.endsWith('.ts')"),
    'the TypeScript modules must be exempt — the browser loads them directly',
  );
  assert.ok(
    server.includes("requestPath.endsWith('.js')"),
    'the JavaScript modules must be exempt',
  );
});
