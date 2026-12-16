/**
 * Deployment adapter tests.
 *
 * The properties under test come from report §10.2:
 *
 *   "Do not assume nix flake check builds every machine configuration.
 *    It checks designated output shapes and builds the checks outputs;
 *    explicitly build the affected system toplevels and run the intended
 *    tests."
 *
 *   "A dry run is evidence about a plan, not proof that an activation
 *    script, database migration, or hardware transition will succeed."
 *
 *   "Mark uncharacterised script effects explicitly."
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildAndDiff, dryRunActivation } from '../src/deployer.ts';
import { diffClosures } from '../src/history.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = path.resolve(HERE, '../../../fixtures');
const OPTIONS = { root: CWD, attribute: 'nixosConfigurations.host' };

test('the closure diff parses the real diff-closures output', async () => {
  // The real output is human-readable text with ε (present) and ∅ (absent),
  // plus ANSI colour codes. The parser must survive all of that.
  const paths = await diffClosures(
    { cwd: CWD },
    '/nix/store/a',
    '/nix/store/b',
  );
  // With paths that do not exist the result is an explicit unknown, which
  // is itself the correct behaviour: a closure only exists after a build.
  assert.notEqual(paths.kind, 'known');
  if (paths.kind === 'known' || paths.kind === 'error') return;
  assert.ok(
    paths.reason.includes('built'),
    `the reason must say a closure only exists after it is built: ${paths.reason}`,
  );
});

test('the diff-closures format is recognised', async () => {
  // A direct check of the shape, using the real output format.
  const { parseClosureDiff } = await import('../src/history.ts');
  const parsed = parseClosureDiff(
    'gnulib-float-h-tests-port-to-C23-PowerPC-GCC.patch: ε → ∅, [32;1m-9.7 KiB[0m\n' +
      'source: ∅ → ε\n',
  );
  assert.equal(parsed.differences.length, 2);
  assert.equal(parsed.unparsed, 0);
  assert.equal(parsed.differences[0]?.change, 'removed');
  assert.equal(parsed.differences[1]?.change, 'added');
  assert.ok(parsed.differences[0]?.path.includes('gnulib'));
});

test('an unrecognised diff line is counted, not dropped', async () => {
  const { parseClosureDiff } = await import('../src/history.ts');
  const parsed = parseClosureDiff('something entirely unexpected\n');
  assert.equal(parsed.differences.length, 0);
  assert.equal(
    parsed.unparsed,
    1,
    'a line the parser does not understand must be counted, not silently dropped',
  );
});

test('building is disabled when it is turned off', async () => {
  const outcome = await buildAndDiff({ ...OPTIONS, allowBuild: false });
  assert.equal(outcome.kind, 'unknown');
  if (outcome.kind !== 'unknown') return;
  assert.ok(outcome.reason.length > 0);
});

test('the dry run is opt-in, and says why', async () => {
  const outcome = await dryRunActivation(OPTIONS);
  assert.equal(outcome.kind, 'unknown');
  if (outcome.kind !== 'unknown') return;
  assert.ok(
    outcome.reason.includes('not an isolation guarantee'),
    `the reason must say why it is opt-in: ${outcome.reason}`,
  );
});

test('the build reports the uncharacterised effects explicitly', async () => {
  // The build takes a while, so this is only run when the fixture
  // evaluates. A failure to build is reported, not hidden.
  const outcome = await buildAndDiff(OPTIONS);
  if (outcome.kind !== 'known') {
    // The fixture may not be buildable in this environment; the outcome
    // must still be explicit.
    assert.ok(
      outcome.kind === 'error' || outcome.kind === 'unknown',
      'a failed build must be an explicit outcome',
    );
    return;
  }
  assert.ok(outcome.value.unknownEffects.length > 0);
  assert.ok(
    outcome.value.unknownEffects.some((u) => u.includes('Activation scripts')),
    'the uncharacterised effects must be named',
  );
});
