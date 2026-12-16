/**
 * The imperative-profile and build-closure scope tests.
 *
 * These are the last two of the report's eleven package scopes (§6.1).
 * The properties under test:
 *
 *   | Imperative profiles | Packages installed through profile commands |
 *     That profile, or an explicit adoption workflow |
 *
 *   | Build closure | Derivations and input objects needed to build the
 *     target | Package recipe or build configuration |
 *
 * Both are kept SEPARATE from the other scopes, and each says where an
 * edit to it belongs.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  errorLine,
  parseImperativeProfiles,
  readBuildClosure,
  readProfileScope,
} from '../src/profiles.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CWD = path.resolve(HERE, '../../../fixtures');

test('the profile listing is parsed', () => {
  const profiles = parseImperativeProfiles(
    'Name:               \x1b[1mbash-interactive\x1b[0m\n' +
      'Store paths:        /nix/store/aaa-bash-interactive-5.3p9\n' +
      '\n' +
      'Name:               \x1b[1mcoreutils-full\x1b[0m\n' +
      'Store paths:        /nix/store/bbb-coreutils-full-9.11\n',
  );
  assert.equal(profiles.length, 2);
  assert.equal(profiles[0]?.name, 'bash-interactive');
  assert.equal(profiles[0]?.storePaths.length, 1);
  assert.equal(
    profiles[0]?.storePaths[0],
    '/nix/store/aaa-bash-interactive-5.3p9',
  );
  assert.equal(profiles[1]?.name, 'coreutils-full');
});

test('an empty profile listing yields no profiles', () => {
  assert.equal(parseImperativeProfiles('').length, 0);
  assert.equal(parseImperativeProfiles('\n\n').length, 0);
});

test('the imperative profile scope says where an edit belongs', async () => {
  const outcome = await readProfileScope({ cwd: CWD });
  assert.equal(outcome.kind, 'known');
  if (outcome.kind !== 'known') return;

  if (outcome.value.profiles.length === 0) {
    // No profiles: the scope must say so, and say why.
    assert.ok(
      outcome.value.emptyReason && outcome.value.emptyReason.length > 0,
      'an empty scope must say why it is empty',
    );
    return;
  }

  for (const profile of outcome.value.profiles) {
    assert.ok(
      /profile|adoption/i.test(profile.editBelongs),
      `an edit must belong to the profile: ${profile.editBelongs}`,
    );
  }

  // The packages must be the profile's own, and say which profile.
  for (const pkg of outcome.value.packages) {
    assert.equal(pkg.scope, 'profile');
    assert.ok(
      pkg.reason?.includes('imperative profile'),
      `the package must name its profile: ${pkg.reason}`,
    );
  }
});

test('the build closure is read, and is not the system closure', async () => {
  // A path that is in the store.
  const outcome = await readBuildClosure({
    cwd: CWD,
    storePath:
      '/nix/store/13czpvp88x852739v5xi04s871pn35b5-bash-interactive-5.3p9',
  });
  assert.equal(outcome.kind, 'known');
  if (outcome.kind !== 'known') return;

  assert.ok(outcome.value.packages.length > 0, 'the closure must not be empty');
  for (const pkg of outcome.value.packages) {
    assert.equal(pkg.scope, 'build-closure');
    assert.ok(
      pkg.storePath?.startsWith('/nix/store/'),
      'a closure member must be a store path',
    );
  }
});

test('a path that is not in the store has no closure, and says so', async () => {
  const outcome = await readBuildClosure({
    cwd: CWD,
    storePath: '/nix/store/does-not-exist-at-all',
  });
  assert.notEqual(outcome.kind, 'known');
  if (outcome.kind === 'known') return;
  if (outcome.kind === 'error') return;
  assert.ok(
    outcome.reason.includes('built'),
    `the reason must say a closure only exists after a build: ${outcome.reason}`,
  );
});

test('the error line is read, not the warning line', () => {
  // CI's Nix prints a warning about $HOME before the actual error. Reading
  // the first line would report the warning as the reason for the
  // failure, which sends the reader in exactly the wrong place.
  assert.equal(
    errorLine(
      "warning: $HOME ('/github/home') is not owned by you, falling back\n" +
        "error: 'x' is too short to be a valid store path\n",
    ),
    "'x' is too short to be a valid store path",
  );

  // An error on its own.
  assert.equal(errorLine('error: something broke\n'), 'something broke');

  // A warning on its own is still reported, because it is all there is.
  assert.equal(errorLine('only a warning'), 'only a warning');

  // Nothing at all.
  assert.equal(errorLine(''), 'unknown error');
});
