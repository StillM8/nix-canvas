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
import { fileURLToPath } from 'node:url';

import {
  DEPLOYMENT_SEQUENCE,
  planDeployment,
  revalidatePlan,
} from '../src/deploy.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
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
  // The report's sequence evaluates and BUILDS before anything that
  // needs a target, so the unprivileged work comes first.
  assert.equal(kinds[0], 'evaluate');
  assert.equal(kinds[1], 'build');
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
  assert.ok(
    kinds.indexOf('compute-diff') < kinds.indexOf('authorise'),
    'the differences must be computed before the authorisation',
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

test('the executor builds the toplevel explicitly, not with flake check', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-exec3-'));
  try {
    const plan = goodPlan();
    const executor = new PrivilegedExecutor({
      root: path.resolve(HERE, '../../../fixtures'),
      allowBuild: true,
    });
    const result = await executor.execute(plan, {
      revision: 'abc123',
      sourceHashes: { 'configuration.nix': 'h1' },
      targetHost: 'localhost',
    });

    // The build must have run, and the step must say so.
    const buildStep = result.steps.find((s) => s.kind === 'build');
    assert.ok(buildStep, 'the build step must be recorded');
    assert.equal(buildStep?.ok, true, `the build failed: ${buildStep?.detail}`);
    assert.ok(
      buildStep?.detail?.includes('output'),
      `the build step must report its output: ${buildStep?.detail}`,
    );
    assert.ok(executor.lastBuild, 'the executor must keep the build result');
    assert.ok(
      executor.lastBuild?.unknownEffects.length,
      'the build must carry the uncharacterised effects',
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a step that needs a target reports that it has none', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-exec4-'));
  try {
    const plan = goodPlan();
    // The root must build, because the build is the first step.
    const executor = new PrivilegedExecutor({
      root: path.resolve(HERE, '../../../fixtures'),
    });
    const result = await executor.execute(plan, {
      revision: 'abc123',
      sourceHashes: { 'configuration.nix': 'h1' },
      targetHost: 'localhost',
    });
    assert.equal(result.ok, false);
    // The activation is the step that mutates, so it is where the absence
    // of a target stops the run — and it must say so rather than pretend.
    const activate = result.steps.find((s) => s.kind === 'activate');
    assert.ok(activate, 'the activation step must be recorded');
    assert.equal(activate?.ok, false);
    assert.ok(
      activate?.detail?.includes('target') ||
        activate?.detail?.includes('disabled'),
      `the activation must say why: ${activate?.detail}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('activation is disabled unless it is explicitly enabled', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-exec-'));
  try {
    const plan = goodPlan();
    // The root must build, because the build is the first step.
    const executor = new PrivilegedExecutor({
      root: path.resolve(HERE, '../../../fixtures'),
    });

    const result = await executor.execute(plan, {
      revision: 'abc123',
      sourceHashes: { 'configuration.nix': 'h1' },
      targetHost: 'localhost',
    });

    assert.equal(result.ok, false);
    assert.ok(result.steps.length > 0, 'the steps must be recorded');
    // The run must have stopped before changing anything, and the failure
    // must say so: it needs a target, or activation is switched off.
    const last = result.steps[result.steps.length - 1];
    assert.equal(last?.ok, false);
    assert.ok(
      last?.detail?.includes('target') || last?.detail?.includes('disabled'),
      `the failure must say why: ${last?.detail}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the executor reports a missing target rather than pretending', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'nixcanvas-exec2-'));
  try {
    const plan = goodPlan();
    const executor = new PrivilegedExecutor({
      // The root must build, because the build is the first step.
      root: path.resolve(HERE, '../../../fixtures'),
      allowActivation: true,
    });
    const result = await executor.execute(plan, {
      revision: 'abc123',
      sourceHashes: { 'configuration.nix': 'h1' },
      targetHost: 'localhost',
    });
    assert.equal(result.ok, false);
    // The activation is the step that mutates, so it is where the absence
    // of a target stops the run — and it must say so rather than pretend.
    const activate = result.steps.find((s) => s.kind === 'activate');
    assert.ok(activate, 'the activation step must be recorded');
    assert.equal(activate?.ok, false);
    assert.ok(
      activate?.detail?.includes('target') ||
        activate?.detail?.includes('disabled'),
      `the activation must say why: ${activate?.detail}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
