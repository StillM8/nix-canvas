/**
 * The two remaining package scopes: IMPERATIVE PROFILES and BUILD CLOSURE.
 *
 * The report's §6.1 lists them:
 *
 *   | Imperative profiles | Packages installed through profile commands |
 *     That profile, or an explicit adoption workflow |
 *
 *   | Build closure | Derivations and input objects needed to build the
 *     target | Package recipe or build configuration |
 *
 * Both are distinct scopes, and both are kept distinct from the others.
 * An imperative profile is NOT the system packages: it is what
 * `nix profile install` put there, which no flake declares. And the build
 * closure is NOT the system closure: it is what the build NEEDED, which
 * includes inputs that are not in the output.
 *
 * The report's rule for each is the same shape: the edit belongs to the
 * thing that owns it — "That profile, or an explicit adoption workflow",
 * and "Package recipe or build configuration" — not to the Nix
 * configuration the inspector happens to be reading.
 */

import type { Outcome, PackageRef } from '@nixcanvas/protocol';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveNix, run } from './exec.ts';

export interface ImperativeProfile {
  /** The profile's name, as the profile command knows it. */
  name: string;
  /** The store paths it holds. */
  storePaths: string[];
  /** Where an edit to this profile belongs. */
  editBelongs: string;
}

export interface ProfileScopeOptions {
  /** The project root, for the working directory. */
  cwd: string;
  /** The `nix` binary. */
  nix?: string;
  /** A timeout for each command. */
  timeoutMs?: number;
}

/**
 * Read the ERROR line out of a command's stderr.
 *
 * The stderr may carry WARNINGS before the error — CI's Nix prints a
 * warning about $HOME not being owned, for instance. The error line is
 * the one that starts with "error:", so that is the one which is read.
 * Without this, a warning about $HOME is reported as the reason a
 * command failed, which sends the reader in exactly the wrong place.
 */
export function errorLine(stderr: string): string {
  const errored = stderr.split('\n').find((l) => l.trim().startsWith('error:'));
  if (errored !== undefined) {
    return errored.trim().replace(/^error:\s*/, '');
  }
  return (
    stderr
      .split('\n')
      .find((l) => l.trim() !== '')
      ?.trim() ?? 'unknown error'
  );
}

/**
 * Resolve a legacy Nix tool, such as `nix-store`.
 *
 * These live in the Nix profile beside the `nix` binary. When the `nix`
 * path is known, the sibling is found by substitution. When it is the
 * bare name on PATH — as in CI, where NC_NIX_MODE=local — the sibling is
 * looked for on PATH directly, and the legacy profile directory is
 * tried.
 */
export function resolveLegacyTool(name: string): string {
  const nix = resolveNix();

  // The `nix` path is known: the sibling is beside it.
  if (nix.includes('/')) {
    const sibling = nix.replace(/\/nix$/, `/${name}`);
    if (existsSync(sibling)) return sibling;
  }

  // The Nix profile's own bin directory holds the legacy tools.
  const profile = '/nix/var/nix/profiles/default/bin';
  const inProfile = resolve(profile, name);
  if (existsSync(inProfile)) return inProfile;

  // Otherwise, whatever is on PATH.
  return name;
}

/**
 * Parse the output of `nix profile list`.
 *
 * The output is a series of blocks: a Name line, then a Store paths line
 * (which may repeat for a profile with several paths). ANSI colour codes
 * are stripped.
 */
export function parseImperativeProfiles(output: string): ImperativeProfile[] {
  const profiles: ImperativeProfile[] = [];
  let current: ImperativeProfile | null = null;

  for (const rawLine of output.split('\n')) {
    const line = rawLine.replace(/\[[0-9;]*m/g, '').trim();
    if (line === '') continue;

    if (line.startsWith('Name:')) {
      if (current) profiles.push(current);
      current = {
        name: line.slice('Name:'.length).trim(),
        storePaths: [],
        editBelongs:
          'That profile, or an explicit adoption workflow. A package ' +
          'installed with `nix profile install` is not declared by any ' +
          'flake, so it belongs to the profile until it is adopted into ' +
          'the configuration.',
      };
      continue;
    }

    if (line.startsWith('Store paths:') && current) {
      const rest = line.slice('Store paths:'.length).trim();
      for (const path of rest.split(/\s+/)) {
        if (path.startsWith('/nix/store/')) current.storePaths.push(path);
      }
      continue;
    }
  }

  if (current) profiles.push(current);
  return profiles;
}

/**
 * Read the IMPERATIVE PROFILES scope.
 *
 * These are the packages installed through profile commands. They are
 * kept separate from the system packages on purpose: the report says
 * there is no single universal "installed packages" list.
 */
export async function readProfileScope(opts: ProfileScopeOptions): Promise<
  Outcome<{
    scope: 'profile';
    profiles: ImperativeProfile[];
    packages: PackageRef[];
    emptyReason?: string;
  }>
> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(nix, ['profile', 'list'], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? 60_000,
  });

  if (!result.ok) {
    const first = errorLine(result.stderr);
    return {
      kind: 'unknown',
      reason: /not installed|no such file|ENOENT/i.test(first)
        ? 'Nix profiles are not available on this host.'
        : `The profiles could not be listed: ${first}`,
      evidence: 'observed',
      completeness: 'unsupported',
    };
  }

  const profiles = parseImperativeProfiles(result.stdout);

  if (profiles.length === 0) {
    return {
      kind: 'known',
      value: {
        scope: 'profile',
        profiles: [],
        packages: [],
        emptyReason:
          'There are no imperative profiles on this host. Nothing has ' +
          'been installed with `nix profile install`.',
      },
      evidence: 'observed',
      completeness: 'complete',
    };
  }

  const packages: PackageRef[] = [];
  for (const profile of profiles) {
    for (const path of profile.storePaths) {
      packages.push({
        name: path.split('/').pop() ?? path,
        storePath: path,
        scope: 'profile',
        realised: true,
        reason: `in the imperative profile "${profile.name}"`,
      });
    }
  }

  return {
    kind: 'known',
    value: { scope: 'profile', profiles, packages },
    evidence: 'observed',
    completeness: 'complete',
  };
}

export interface BuildClosureOptions {
  /** The project root. */
  cwd: string;
  /** The store path to compute the closure of. */
  storePath: string;
  /** The `nix` binary. */
  nix?: string;
  /** A timeout. */
  timeoutMs?: number;
}

/**
 * Read the BUILD CLOSURE scope.
 *
 * The build closure is "derivations and input objects needed to build the
 * target". `nix path-info --requisites` reports the transitive closure
 * of a store path, which is what the build consumed — including inputs
 * that are NOT in the output.
 *
 * It is NOT the system closure: the system closure is what the realised
 * system needs at runtime, and the two differ.
 */
export async function readBuildClosure(opts: BuildClosureOptions): Promise<
  Outcome<{
    scope: 'build-closure';
    packages: PackageRef[];
    sizeBytes?: number;
    emptyReason?: string;
  }>
> {
  const nix = opts.nix ?? resolveNix();

  // `nix path-info` has no `--requisites` flag, and `nix store query` is
  // not a subcommand. The requisites are reported by the `nix-store`
  // binary, which prints one path per line.
  //
  // The binary is NOT found by substituting the `nix` path: when the Nix
  // is the bare name on PATH — which is the case in CI, where
  // NC_NIX_MODE=local — there is no path to substitute. So it is
  // resolved on its own, in the same way as `nix` itself.
  const nixStore = resolveLegacyTool('nix-store');
  const result = await run(
    nixStore,
    ['--query', '--requisites', opts.storePath],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 120_000,
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  if (!result.ok) {
    const first = errorLine(result.stderr);
    return {
      kind: 'unknown',
      reason:
        /not in the store|no such file|too short|not a valid store path|path does not exist/i.test(
          first,
        )
          ? 'That path is not in the store, so it has no closure. A closure ' +
            'only exists after it has been built.'
          : `The build closure could not be read: ${first}`,
      evidence: 'observed',
      completeness: 'unsupported',
    };
  }

  const packages: PackageRef[] = [];
  for (const line of result.stdout.split('\n')) {
    const path = line.trim();
    if (!path.startsWith('/nix/store/')) continue;
    packages.push({
      name: path.split('/').pop() ?? path,
      storePath: path,
      scope: 'build-closure',
      realised: true,
      reason: 'needed to build the target',
    });
  }

  // The size of the closure, when Nix reports it.
  let sizeBytes: number | undefined;
  const size = await run(nix, ['path-info', '--closure-size', opts.storePath], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? 120_000,
  });
  if (size.ok) {
    // The output is `path<TAB>bytes`, so the number is the LAST field.
    const lastField = size.stdout.trim().split(/\s+/).at(-1) ?? '';
    const bytes = Number.parseInt(lastField, 10);
    if (Number.isFinite(bytes)) sizeBytes = bytes;
  }

  return {
    kind: 'known',
    value: {
      scope: 'build-closure',
      packages,
      sizeBytes,
      emptyReason:
        packages.length === 0
          ? 'The closure is empty, which means the path has no inputs.'
          : undefined,
    },
    evidence: 'observed',
    completeness: 'complete',
  };
}
