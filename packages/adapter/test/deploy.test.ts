/**
 * Deployment planning and execution tests.
 *
 * The properties under test come from report §9.2 and §10.2:
 *
 *   "The privileged executor should accept structured actions referring
 *    to exact approved revisions and store paths. It must revalidate the
 *    source/plan identity, target identity, signatures or trust
 *    requirements, and deployment lease. User strings must not be
 *    interpolated into shell commands."
 *
 *   "An unresolved capability is visible and disabled for automation. It
 *    is not a silently deferred assumption inside an enabled button." (§22)
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DEPLOYMENT_SEQUENCE,
  planDeployment,
  revalidatePlan,
} from '../src/deploy.ts';
import { PrivilegedExecutor } from '../src/executor.ts';

const TARGET = {
  host: 'localhost',
  configuration: 'host',
  system: 'x86_64-linux',
};

function goodPlan() {
  return planDeployment({
    revision: 'abc123',
    sourceHashes: { 'configuration.nix': 'h1' },
    target: TARGET,
    added: ['/nix/store/aaa-new'],
    removed: ['/nix/store/bbb-old'],
    changedOptions: ['networking.hostName'],
  });
}

test('the deployment sequence follows the report order', () => {
  const kinds = DEPLOYMENT_SEQUENCE.map((s) => s.kind);
  assert.equal(kinds[0], 'validate-schema');
  assert.equal(kinds.at(-1), 'commit-or-recover');
  assert.ok(
    kinds.indexOf('activate') < kinds.indexOf('verify'),
    'the activation must be verified',
  );
  assert.ok(
    kinds.indexOf('authorise') < kinds.indexOf('activate'),
    'the authorisation must come before the activation',
  );
  assert.ok(
    kinds.indexOf('pin-recovery') < kinds.indexOf('activate'),
    'the recovery closure must be pinned before the activation',
  );
});

test('a plan is bound to its revision and source hashes', () => {
  const plan = goodPlan();
  assert.equal(plan.applicable, true);
  assert.equal(plan.revision, 'abc123');
  assert.deepEqual(plan.sourceHashes, { 'configuration.nix': 'h1' });
  assert.ok(plan.digest.length === 64, 'the digest is a sha256');
});

test('a plan with no revision or no source is refused', () => {
  const noRevision = planDeployment({
    revision: '',
    sourceHashes: { 'configuration.nix': 'h1' },
    target: TARGET,
  });
  assert.equal(noRevision.applicable, false);
  assert.ok(noRevision.refusals.length > 0);

  const noSource = planDeployment({
    revision: 'abc123',
    sourceHashes: {},
    target: TARGET,
  });
  assert.equal(noSource.applicable, false);
  assert.ok(
    noSource.refusals.some((r) => r.includes('source files')),
    'the refusal must say what is missing',
  );
});

test('the plan records the effects and what it does not know', () => {
  const plan = goodPlan();
  assert.deepEqual(plan.effects.added, ['/nix/store/aaa-new']);
  assert.deepEqual(plan.effects.removed, ['/nix/store/bbb-old']);
  assert.deepEqual(plan.effects.changedOptions, ['networking.hostName']);
  assert.ok(
    plan.unknownEffects.length > 0,
    'the plan must say what it cannot know',
  );
  assert.ok(
    plan.unknownEffects.some((u) => u.includes('Activation scripts')),
    'the uncharacterised effects must be named',
  );
});

test('revalidation refuses a changed source, revision, or target', () => {
  const plan = goodPlan();

  const same = revalidatePlan(plan, {
    revision: 'abc123',
    sourceHashes: { 'configuration.nix': 'h1' },
    targetHost: 'localhost',
  });
  assert.equal(same.kind, 'known');

  const changedSource = revalidatePlan(plan, {
    revision: 'abc123',
    sourceHashes: { 'configuration.nix': 'CHANGED' },
    targetHost: 'localhost',
  });
  assert.equal(changedSource.kind, 'error');
  if (changedSource.kind !== 'error') return;
  assert.ok(
    changedSource.message.includes('configuration.nix'),
    'the refusal must name the file',
  );

  const changedRevision = revalidatePlan(plan, {
    revision: 'DIFFERENT',
    sourceHashes: { 'configuration.nix': 'h1' },
    targetHost: 'localhost',
  });
  assert.equal(changedRevision.kind, 'error');

  const wrongTarget = revalidatePlan(plan, {
    revision: 'abc123',
    sourceHashes: { 'configuration.nix': 'h1' },
    targetHost: 'somewhere-else',
  });
  assert.equal(wrongTarget.kind, 'error');
  if (wrongTarget.kind !== 'error') return;
  assert.ok(
    wrongTarget.message.includes('different host'),
    'the refusal must say the target does not match',
  );
});

test('a plan that was altered no longer matches its digest', () => {
  const plan = goodPlan();
  // Someone edits the plan to add a store path.
  const tampered = {
    ...plan,
    effects: { ...plan.effects, added: ['/nix/store/evil'] },
  };
  const check = revalidatePlan(tampered, {
    revision: 'abc123',
    sourceHashes: { 'configuration.nix': 'h1' },
    targetHost: 'localhost',
  });
  assert.equal(check.kind, 'error');
  if (check.kind !== 'error') return;
  assert.ok(
    check.message.includes('digest'),
    'the refusal must say the plan was altered',
  );
});

test('a lease held by another controller refuses the deployment', () => {
  const plan = goodPlan();
  const check = revalidatePlan(plan, {
    revision: 'abc123',
    sourceHashes: { 'configuration.nix': 'h1' },
    targetHost: 'localhost',
    leaseHolder: 'another-controller',
    expectedLeaseHolder: 'this-controller',
  });
  assert.equal(check.kind, 'error');
  if (check.kind !== 'error') return;
  assert.ok(check.message.includes('lease'), 'the refusal must name the lease');
});

test('only one controller holds the deployment lease', () => {
  const executor = new PrivilegedExecutor({ root: '/tmp' });
  const first = executor.lease.acquire('controller-1');
  assert.equal(first.ok, true);

  const second = executor.lease.acquire('controller-2');
  assert.equal(second.ok, false);
  if (second.ok) return;
  assert.equal(second.heldBy, 'controller-1');

  // The same controller may re-take its own lease.
  assert.equal(executor.lease.acquire('controller-1').ok, true);

  executor.lease.release('controller-1');
  assert.equal(executor.lease.acquire('controller-2').ok, true);
});

test('activation is disabled unless it is explicitly enabled', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-exec-'));
  try {
    const plan = goodPlan();
    const executor = new PrivilegedExecutor({ root: dir });

    const result = await executor.execute(plan, {
      revision: 'abc123',
      sourceHashes: { 'configuration.nix': 'h1' },
      targetHost: 'localhost',
    });

    assert.equal(result.ok, false);
    assert.ok(result.steps.length > 0, 'the steps must be recorded');
    // The run must have stopped before changing anything, and the failure
    // must say so.
    const last = result.steps[result.steps.length - 1];
    assert.equal(last?.ok, false);
    assert.ok(
      last?.detail?.includes('adapter') || last?.detail?.includes('disabled'),
      `the failure must say why: ${last?.detail}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the executor reports a missing deployment adapter rather than pretending', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-exec2-'));
  try {
    const plan = goodPlan();
    const executor = new PrivilegedExecutor({
      root: dir,
      allowActivation: true,
    });
    const result = await executor.execute(plan, {
      revision: 'abc123',
      sourceHashes: { 'configuration.nix': 'h1' },
      targetHost: 'localhost',
    });
    assert.equal(result.ok, false);
    const first = result.steps[0];
    assert.equal(first?.ok, false);
    assert.ok(
      first?.detail?.includes('adapter'),
      `the step must say it needs an adapter: ${first?.detail}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
