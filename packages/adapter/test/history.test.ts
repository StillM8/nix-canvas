/**
 * Change/history tests.
 *
 * The properties under test:
 *  - A project that is not a git repository reports an explicit UNKNOWN,
 *    not "no history" (which would read like an empty history).
 *  - A closure diff against a path that is not in the store reports an
 *    explicit unknown, not an empty diff.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import {
  diffClosures,
  readGitHistory,
  readWorkingTree,
} from '../src/history.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = path.resolve(HERE, '../../../fixtures');
const OPTIONS = { cwd: CWD, timeoutMs: 30_000 };

test('a directory that is not a repository reports an explicit unknown', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-nogit-'));
  try {
    const history = await readGitHistory({ ...OPTIONS, repo: dir });
    assert.equal(history.kind, 'unknown');
    if (history.kind !== 'unknown') return;
    assert.ok(history.reason.length > 0);
    assert.ok(
      history.reason.includes('not a git repository'),
      `the reason must say why: ${history.reason}`,
    );
    // The reason must point at what DOES hold the history.
    assert.ok(
      history.reason.includes('generations'),
      'the reason should point at the profile generations',
    );

    const tree = await readWorkingTree({ ...OPTIONS, repo: dir });
    assert.equal(tree.kind, 'unknown');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the repository history is read', async () => {
  // The fixture is inside this repository.
  const repo = path.resolve(CWD, '../..');
  const history = await readGitHistory({ ...OPTIONS, repo });
  if (history.kind === 'unknown') {
    // The checkout may not have a .git directory in some environments.
    assert.ok(history.reason.length > 0);
    return;
  }
  assert.equal(history.kind, 'known');
  if (history.kind !== 'known') return;
  for (const commit of history.value) {
    assert.ok(commit.hash.length > 0);
    assert.ok(commit.shortHash.length > 0);
    assert.ok(commit.subject.length > 0);
  }
});

test('the working tree status is read', async () => {
  const repo = path.resolve(CWD, '../..');
  const status = await readWorkingTree({ ...OPTIONS, repo });
  if (status.kind === 'unknown') return;
  assert.equal(status.kind, 'known');
  if (status.kind !== 'known') return;
  const tree = status.value;
  assert.equal(typeof tree.dirty, 'boolean');
  // A change list and a dirty flag must agree.
  assert.equal(tree.dirty, tree.changes.length > 0);
});

test('a closure diff against a path that is not in the store is explicit', async () => {
  const outcome = await diffClosures(
    OPTIONS,
    '/nix/store/00000000000000000000000000000000-nope-a',
    '/nix/store/00000000000000000000000000000000-nope-b',
  );
  assert.notEqual(outcome.kind, 'known');
  if (outcome.kind === 'known') return;
  assert.ok(
    outcome.kind === 'unknown',
    'a missing closure is an unknown, not an error',
  );
  if (outcome.kind !== 'unknown') return;
  assert.ok(
    outcome.reason.length > 0,
    'the reason must say why the comparison could not be made',
  );
  assert.ok(
    outcome.reason.includes('built'),
    'the reason must say a closure only exists after it is built',
  );
});
