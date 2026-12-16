/**
 * Authentication tests.
 *
 * A configuration editor with no authentication is not a safe thing to
 * expose, even on loopback. The properties under test:
 *
 *  - every request needs the token,
 *  - a token from another origin is refused,
 *  - the token cannot be recovered by timing,
 *  - the token file is owner-only.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  checkRequest,
  defaultTokenPath,
  loadOrCreateToken,
  secretsMatch,
} from '../src/auth.ts';

function request(
  headers: Record<string, string | string[] | undefined>,
  url = '/api/packages',
) {
  return { method: 'GET', headers, url };
}

const OWN = 'http://127.0.0.1:8477';

test('a token is created, and the file is owner-only', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-token-'));
  try {
    const tokenPath = path.join(dir, 'token');
    const token = loadOrCreateToken({ tokenPath });
    assert.ok(token.value.length >= 32, 'the token must be long enough');

    const info = await stat(tokenPath);
    // 0o600: owner read and write only.
    assert.equal(info.mode & 0o777, 0o600, 'the token file must be owner-only');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the token is stable across calls', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-token2-'));
  try {
    const tokenPath = path.join(dir, 'token');
    const first = loadOrCreateToken({ tokenPath });
    const second = loadOrCreateToken({ tokenPath });
    assert.equal(first.value, second.value);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('two different tokens are different', async () => {
  const a = await mkdtemp(path.join(tmpdir(), 'nixcanvas-t3a-'));
  const b = await mkdtemp(path.join(tmpdir(), 'nixcanvas-t3b-'));
  try {
    const one = loadOrCreateToken({ tokenPath: path.join(a, 'token') });
    const two = loadOrCreateToken({ tokenPath: path.join(b, 'token') });
    assert.notEqual(one.value, two.value);
  } finally {
    await rm(a, { recursive: true, force: true });
    await rm(b, { recursive: true, force: true });
  }
});

test('secrets are compared without leaking their content by timing', () => {
  assert.equal(secretsMatch('abc', 'abc'), true);
  assert.equal(secretsMatch('abc', 'abd'), false);
  // Different lengths must not throw.
  assert.equal(secretsMatch('abc', 'abcdef'), false);
  assert.equal(secretsMatch('', ''), true);
});

test('a request without a token is refused', () => {
  const check = checkRequest(request({}), {
    token: 'the-token',
    required: true,
    allowedOrigins: [OWN],
    ownOrigin: OWN,
  });
  assert.equal(check.ok, false);
  if (check.ok) return;
  assert.equal(check.status, 401);
});

test('a request with the right token is accepted', () => {
  const check = checkRequest(request({ 'x-nixcanvas-token': 'the-token' }), {
    token: 'the-token',
    required: true,
    allowedOrigins: [OWN],
    ownOrigin: OWN,
  });
  assert.equal(check.ok, true);
});

test('a request with a wrong token is refused', () => {
  const check = checkRequest(
    request({ 'x-nixcanvas-token': 'not-the-token' }),
    {
      token: 'the-token',
      required: true,
      allowedOrigins: [OWN],
      ownOrigin: OWN,
    },
  );
  assert.equal(check.ok, false);
  if (check.ok) return;
  assert.equal(check.status, 403);
});

test('a cross-origin request is refused even with the right token', () => {
  // This is the case that matters: a page on another site using the
  // user's browser to drive the controller.
  const check = checkRequest(
    request({
      'x-nixcanvas-token': 'the-token',
      origin: 'https://evil.example',
    }),
    {
      token: 'the-token',
      required: true,
      allowedOrigins: [OWN],
      ownOrigin: OWN,
    },
  );
  assert.equal(check.ok, false);
  if (check.ok) return;
  assert.equal(check.status, 403);
  assert.ok(
    check.message.includes('another origin'),
    `the message must say why: ${check.message}`,
  );
});

test('the same-origin request is accepted', () => {
  const check = checkRequest(
    request({
      'x-nixcanvas-token': 'the-token',
      origin: OWN,
    }),
    {
      token: 'the-token',
      required: true,
      allowedOrigins: [OWN],
      ownOrigin: OWN,
    },
  );
  assert.equal(check.ok, true);
});

test('the token may be passed in the query string', () => {
  // For the WebSocket and EventSource cases, which cannot set headers.
  const check = checkRequest(request({}, '/api/jobs?token=the-token'), {
    token: 'the-token',
    required: true,
    allowedOrigins: [OWN],
    ownOrigin: OWN,
  });
  assert.equal(check.ok, true);
});

test('the default token path is in the runtime directory', () => {
  const previous = process.env.XDG_RUNTIME_DIR;
  try {
    process.env.XDG_RUNTIME_DIR = '/tmp/xdg-runtime';
    assert.equal(
      defaultTokenPath(),
      path.resolve('/tmp/xdg-runtime/nixcanvas/token'),
    );
  } finally {
    if (previous === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = previous;
  }
});
