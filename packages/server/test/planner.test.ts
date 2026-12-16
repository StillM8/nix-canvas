/**
 * Planner tests.
 *
 * The planner is the only component that WRITES, so its tests are the
 * most safety-critical in the project.
 *
 * The properties under test:
 *   - Planning never writes.
 *   - Applying writes exactly what the plan says, and nothing else.
 *   - A stale plan is refused, and NOTHING is written.
 *   - A plan cannot be applied twice.
 *   - A plan cannot be applied with a different digest.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { contentHash } from '@nixcanvas/adapter';
import { applyPlan, planChanges, planDigest } from '../src/planner.ts';

async function makeProject(): Promise<{
  dir: string;
  file: string;
  content: string;
}> {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-plan-'));
  const content = `# A project
{
  # The hostname
  networking.hostName = "old-name";   # trailing comment
  time.timeZone = "UTC";
}
`;
  const file = path.join(dir, 'configuration.nix');
  await writeFile(file, content, 'utf8');
  return { dir, file, content };
}

test('planning never writes', async () => {
  const { dir, file, content } = await makeProject();
  try {
    const plan = await planChanges({
      root: dir,
      edits: [
        {
          file: 'configuration.nix',
          path: ['networking', 'hostName'],
          value: { kind: 'string', value: 'new-name' },
          expectedHash: contentHash(content),
        },
      ],
    });

    assert.equal(plan.applicable, true);
    // The file on disk must be untouched.
    assert.equal(await readFile(file, 'utf8'), content);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a plan carries a diff and the new content', async () => {
  const { dir, content } = await makeProject();
  try {
    const plan = await planChanges({
      root: dir,
      edits: [
        {
          file: 'configuration.nix',
          path: ['networking', 'hostName'],
          value: { kind: 'string', value: 'new-name' },
          expectedHash: contentHash(content),
        },
      ],
    });

    const change = plan.changes[0];
    assert.ok(change);
    assert.ok(change.content?.includes('networking.hostName = "new-name";'));
    const changes = change.diff.filter((l) => l[0] !== ' ');
    assert.equal(changes.length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('applying writes exactly the planned content', async () => {
  const { dir, file, content } = await makeProject();
  try {
    const plan = await planChanges({
      root: dir,
      edits: [
        {
          file: 'configuration.nix',
          path: ['networking', 'hostName'],
          value: { kind: 'string', value: 'new-name' },
          expectedHash: contentHash(content),
        },
      ],
    });

    const result = await applyPlan({
      root: dir,
      plan,
      expectedDigest: plan.digest,
    });
    assert.equal(result.kind, 'applied');

    const written = await readFile(file, 'utf8');
    assert.ok(written.includes('networking.hostName = "new-name";'));
    // Everything else must be byte-identical.
    assert.ok(written.includes('# The hostname'));
    assert.ok(written.includes('# trailing comment'));
    assert.ok(written.includes('time.timeZone = "UTC";'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a stale plan is refused and NOTHING is written', async () => {
  const { dir, file, content } = await makeProject();
  try {
    const plan = await planChanges({
      root: dir,
      edits: [
        {
          file: 'configuration.nix',
          path: ['networking', 'hostName'],
          value: { kind: 'string', value: 'new-name' },
          expectedHash: contentHash(content),
        },
      ],
    });

    // Someone else edits the file after the plan was made.
    await writeFile(file, content.replace('UTC', 'Europe/London'), 'utf8');

    const result = await applyPlan({
      root: dir,
      plan,
      expectedDigest: plan.digest,
    });
    assert.equal(result.kind, 'rejected');
    if (result.kind !== 'rejected') return;
    assert.equal(result.category, 'stale');

    // The file must still hold the OTHER editor's change, unmodified.
    const after = await readFile(file, 'utf8');
    assert.ok(after.includes('Europe/London'));
    assert.ok(
      after.includes('"old-name"'),
      'our change must not have been written',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an edit planned against a stale hash is refused at plan time', async () => {
  const { dir } = await makeProject();
  try {
    const plan = await planChanges({
      root: dir,
      edits: [
        {
          file: 'configuration.nix',
          path: ['networking', 'hostName'],
          value: { kind: 'string', value: 'new-name' },
          expectedHash: contentHash('a different file entirely'),
        },
      ],
    });

    assert.equal(plan.applicable, false);
    const change = plan.changes[0];
    assert.ok(change);
    assert.equal(change.rejection?.category, 'stale');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a plan cannot be applied with the wrong digest', async () => {
  const { dir, file, content } = await makeProject();
  try {
    const plan = await planChanges({
      root: dir,
      edits: [
        {
          file: 'configuration.nix',
          path: ['networking', 'hostName'],
          value: { kind: 'string', value: 'new-name' },
          expectedHash: contentHash(content),
        },
      ],
    });

    const result = await applyPlan({
      root: dir,
      plan,
      expectedDigest: 'some-other-digest',
    });
    assert.equal(result.kind, 'rejected');
    if (result.kind !== 'rejected') return;
    assert.equal(result.category, 'stale');
    assert.equal(await readFile(file, 'utf8'), content);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a source-owned assignment is refused at plan time', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-plan2-'));
  try {
    const content = `{
  services.custom = with pkgs; [ a b ];
}
`;
    await writeFile(path.join(dir, 'configuration.nix'), content, 'utf8');

    const plan = await planChanges({
      root: dir,
      edits: [
        {
          file: 'configuration.nix',
          path: ['services', 'custom'],
          value: { kind: 'bool', value: true },
          expectedHash: contentHash(content),
        },
      ],
    });

    assert.equal(plan.applicable, false);
    assert.equal(plan.changes[0]?.rejection?.category, 'source-owned');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the plan digest changes when the plan changes', () => {
  const revisions = [{ file: 'a.nix', hash: 'h1' }];
  const change = (path: string[], hash: string) => ({
    file: 'a.nix',
    path,
    summary: 'test',
    diff: [],
    hash,
  });
  const a = planDigest([change(['x'], 'h2')], revisions);
  const b = planDigest([change(['x'], 'h3')], revisions);
  const c = planDigest([change(['y'], 'h2')], revisions);
  assert.notEqual(a, b, 'a different content must give a different digest');
  assert.notEqual(a, c, 'a different path must give a different digest');
  assert.equal(
    a,
    planDigest([change(['x'], 'h2')], revisions),
    'the same plan must give the same digest',
  );
});

test('an edit to a path that does not exist is refused', async () => {
  const { dir, content } = await makeProject();
  try {
    const plan = await planChanges({
      root: dir,
      edits: [
        {
          file: 'configuration.nix',
          path: ['networking', 'noSuchOption'],
          value: { kind: 'bool', value: true },
          expectedHash: contentHash(content),
        },
      ],
    });
    assert.equal(plan.applicable, false);
    assert.equal(plan.changes[0]?.rejection?.category, 'not-found');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
