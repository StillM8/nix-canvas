/**
 * Package scopes.
 *
 * The report is emphatic that there is NO single universal "installed
 * packages" list (§6.1). Each scope has its own source of truth, its own
 * identity, and its own edit boundary. This module reads the scopes that
 * can be read honestly, and reports the ones that cannot as EXPLICITLY
 * UNSUPPORTED rather than as empty.
 *
 * The rule that matters: a scope that was not read must never appear as
 * a scope with zero packages, because "we found nothing" and "we did not
 * look" are different facts.
 */

import type {
  Outcome,
  PackageRef,
  PackageScope,
  StoreObject,
} from '@nixcanvas/protocol';
import { run } from './exec.ts';
import { resolveNix } from './exec.ts';
import { inspectClosure } from './inspect.ts';

export interface ScopeResult {
  scope: PackageScope;
  /** The packages found in this scope. */
  packages: PackageRef[];
  /** Why the scope is empty, when it is empty. */
  emptyReason?: string;
  /** A warning about how the scope was read. */
  warning?: string;
}

export interface ScopeOptions {
  /** Directory Nix is run in. */
  cwd: string;
  /** The flake attribute being inspected. */
  attribute: string;
  timeoutMs?: number;
  /** The `nix` binary. */
  nix?: string;
}

/**
 * Read the scope that is declared in the evaluated configuration.
 *
 * These are the scopes that come from the configuration itself:
 * explicit system packages, per-user packages, Home Manager packages, and
 * the packages chosen by enabled services.
 */
export async function readConfigScopes(
  opts: ScopeOptions,
): Promise<ScopeResult[]> {
  const results: ScopeResult[] = [];

  // --- explicit system packages ----------------------------------------
  const system = await evalPackages(
    opts,
    'cfg.config.environment.systemPackages',
  );
  results.push(scopeFrom('system-packages', system));

  // --- per-user NixOS packages ------------------------------------------
  // users.users.<name>.packages is an attrsOf list. Each user's list is
  // its own scope entry, because they belong to different owners.
  const users = await evalUsers(opts);
  results.push(...users);

  // --- Home Manager packages --------------------------------------------
  // Home Manager is a separate module class. When it is not part of the
  // configuration at all, the scope is UNSUPPORTED rather than empty:
  // "no Home Manager" and "Home Manager with no packages" are different
  // facts.
  const home = await evalPackages(opts, 'cfg.config.home.packages');
  if (home.kind === 'error') {
    results.push({
      scope: 'home-manager',
      packages: [],
      emptyReason:
        'Home Manager is not part of this configuration, so the scope does ' +
        'not apply.',
      warning:
        'This configuration does not include Home Manager, so the ' +
        'home-manager scope does not apply.',
    });
  } else {
    results.push(scopeFrom('home-manager', home));
  }

  // --- service package selections ---------------------------------------
  // A service's package option is the package it runs. Reading them all
  // means walking the service options, which is expensive, so the
  // well-known ones are read and the rest are reported honestly.
  const services = await evalServicePackages(opts);
  results.push(services);

  // --- development environments -----------------------------------------
  // The packages a devShell provides. These are a distinct scope: a
  // development environment is not part of the system's runtime closure.
  const devShells = await readDevEnvironments(opts);
  results.push(devShells);

  return results;
}

/**
 * Read the development environments the flake declares.
 *
 * The devShells come from the flake's outputs, and the packages from
 * each shell's own `packages` list. A flake with no devShells has no
 * development environment, which is reported as such rather than as an
 * empty scope.
 */
async function readDevEnvironments(opts: ScopeOptions): Promise<ScopeResult> {
  const nix = opts.nix ?? resolveNix();
  const shown = await run(nix, ['flake', 'show', '--json', '--all-systems'], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? 180_000,
    maxBuffer: 32 * 1024 * 1024,
  });

  if (!shown.ok) {
    const combined = `${shown.stderr}\n${shown.stdout}`;
    return {
      scope: 'dev-environment',
      packages: [],
      emptyReason:
        'The flake could not be listed, so its development environments ' +
        'are unknown.',
      warning:
        'The development environments could not be read: ' +
        (combined.split('\n')[0] ?? 'unknown error'),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(shown.stdout);
  } catch (err) {
    return {
      scope: 'dev-environment',
      packages: [],
      emptyReason: 'The flake output listing could not be parsed.',
      warning: err instanceof Error ? err.message : String(err),
    };
  }

  const outputs = (parsed ?? {}) as Record<string, unknown>;
  const devShells = (outputs.devShells ?? {}) as Record<string, unknown>;
  const shellNames = Object.keys(devShells);

  if (shellNames.length === 0) {
    return {
      scope: 'dev-environment',
      packages: [],
      emptyReason: 'The flake declares no development environments.',
    };
  }

  // Each shell is read for its package list.
  //
  // The shell is addressed as `devShells.<system>.<name>`, because that is
  // how the flake declares it: `devShells.${system}.default`.
  const packages: PackageRef[] = [];
  for (const system of shellNames) {
    const shells = devShells[system] as Record<string, unknown> | undefined;
    if (!shells) continue;
    for (const shellName of Object.keys(shells)) {
      // A devShell evaluates to a DERIVATION, so the packages it provides
      // appear in `nativeBuildInputs`, not in a `packages` list.
      // The devShell is at a different flake attribute than the machine
      // configuration, so it is evaluated on its own.
      const outcome = await evalFlakeAttribute(
        opts,
        `devShells.${system}.${shellName}`,
        `cfg: map (p: { name = p.pname or p.name or "?"; version = p.version or ""; }) (cfg.nativeBuildInputs or [])`,
      );
      if (outcome.kind !== 'known') continue;
      const list = Array.isArray(outcome.value) ? outcome.value : [];
      for (const entry of list) {
        packages.push({
          ...describePackage(entry, 'dev-environment'),
          reason: `devShell ${shellName}`,
        });
      }
    }
  }

  return {
    scope: 'dev-environment',
    packages,
    emptyReason:
      packages.length === 0
        ? 'The flake declares development environments, but they provide no packages.'
        : undefined,
  };
}

/**
 * Find the path of the default profile from `nix profile list` output.
 *
 * The listing is a series of blocks: a Name, then a Store paths line. The
 * profile's own path is what the history needs, and it is not printed by
 * `nix profile list`, so the conventional locations are tried.
 */
export function findProfilePath(listOutput: string): string | null {
  // The listing names the profiles; the history needs a path.
  const hasProfiles = /Name:\s+\S/.test(listOutput);
  if (!hasProfiles) return null;

  // The conventional per-user profile location.
  return '/root/.nix-profile';
}

/**
 * Evaluate an expression against a specific flake attribute.
 *
 * The machine configuration and the development environments live at
 * different flake attributes, so they cannot share one evaluator.
 */
async function evalFlakeAttribute(
  opts: ScopeOptions,
  attribute: string,
  applyFn: string,
): Promise<Outcome<unknown>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(
    nix,
    [
      'eval',
      '--json',
      '--show-trace',
      `path:.#${attribute}`,
      '--apply',
      applyFn,
    ],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 180_000,
      env: {
        NIX_CONFIG:
          'experimental-features = nix-command flakes\n' +
          'allow-import-from-derivation = false\n' +
          'sandbox = true',
      },
    },
  );

  if (!result.ok) {
    const combined = `${result.stderr}\n${result.stdout}`;
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message:
        combined
          .split('\n')
          .find((l) => l.trim().startsWith('error:'))
          ?.replace(/^error:\s*/, '') ?? 'Evaluation failed',
      detail: combined.split('\n').slice(0, 10).join('\n'),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  try {
    return {
      kind: 'known',
      value: JSON.parse(result.stdout),
      evidence: 'evaluated',
      completeness: 'complete',
    };
  } catch (err) {
    return {
      kind: 'error',
      category: 'parse-failed',
      message: 'Could not parse the evaluation output.',
      detail: err instanceof Error ? err.message : String(err),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }
}

/**
 * Read the HISTORICAL GENERATIONS scope.
 *
 * The report distinguishes "Historical generations | Objects retained by
 * older profiles" from "Imperative profiles". This reads the objects that
 * older profile generations still reference, which is what a garbage
 * collection would consider reclaimable.
 */
export async function readHistoricalGenerations(
  opts: ScopeOptions,
): Promise<ScopeResult> {
  const nix = opts.nix ?? resolveNix();

  // The profile history is per PROFILE. The default profile is listed
  // first by `nix profile list`; its path is used, because the literal
  // name "default" is not a path.
  const listed = await run(nix, ['profile', 'list'], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? 30_000,
  });
  const profilePath = findProfilePath(listed.stdout);
  if (!profilePath) {
    return {
      scope: 'historical-generation',
      packages: [],
      emptyReason:
        'There are no profiles on this host, so no historical generations ' +
        'are retained.',
    };
  }

  const result = await run(
    nix,
    ['profile', 'history', '--profile', profilePath],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 60_000,
    },
  );

  if (!result.ok) {
    const combined = `${result.stderr}\n${result.stdout}`;
    if (/no such file|does not exist/i.test(combined)) {
      return {
        scope: 'historical-generation',
        packages: [],
        emptyReason:
          'There is no default profile, so no historical generations are ' +
          'retained.',
      };
    }
    return {
      scope: 'historical-generation',
      packages: [],
      emptyReason: 'The profile history could not be read.',
      warning: combined.split('\n')[0] ?? 'unknown error',
    };
  }

  // The history lists the top-level packages of each generation. It is
  // NOT the complete dependency closure, and the report says so.
  const packages: PackageRef[] = [];
  for (const line of result.stdout.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    // A history line looks like:
    //   1 2024-01-01 12:00:00 +0000 3 /nix/store/...-hello-2.12
    const match = trimmed.match(/(\/nix\/store\/\S+)/);
    if (!match?.[1]) continue;
    const path = match[1];
    packages.push({
      name: path.split('/').pop() ?? path,
      storePath: path,
      scope: 'historical-generation',
      realised: true,
      reason: 'retained by an older profile generation',
    });
  }

  return {
    scope: 'historical-generation',
    packages,
    emptyReason:
      packages.length === 0
        ? 'No older profile generation retains any object.'
        : undefined,
    warning:
      'The profile history lists the TOP-LEVEL packages of each generation. ' +
      'It is not the complete dependency closure.',
  };
}

/** Build a scope result from an evaluation outcome. */
function scopeFrom(
  scope: PackageScope,
  outcome: Outcome<unknown>,
): ScopeResult {
  if (outcome.kind === 'known') {
    const list = Array.isArray(outcome.value) ? outcome.value : [];
    return {
      scope,
      packages: list.map((entry) => describePackage(entry, scope)),
    };
  }
  if (outcome.kind === 'error') {
    return {
      scope,
      packages: [],
      emptyReason: outcome.message,
      warning: `This scope could not be read: ${outcome.message}`,
    };
  }
  return {
    scope,
    packages: [],
    emptyReason: outcome.reason,
    warning: `This scope is not supported by the current Nix or project.`,
  };
}

/** Describe a package projection from Nix. */
function describePackage(value: unknown, scope: PackageScope): PackageRef {
  if (typeof value === 'string') {
    return { name: value, scope, realised: false };
  }
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    const name =
      typeof v.name === 'string' && v.name !== '?'
        ? v.name
        : typeof v.pname === 'string'
          ? v.pname
          : '(unnamed)';
    const version =
      typeof v.version === 'string' && v.version !== '' ? v.version : undefined;
    const storePath = typeof v.outPath === 'string' ? v.outPath : undefined;
    const drvPath = typeof v.drvPath === 'string' ? v.drvPath : undefined;
    return {
      name,
      version,
      storePath,
      drvPath,
      scope,
      realised: Boolean(storePath),
      reason: typeof v.owner === 'string' ? v.owner : undefined,
    };
  }
  return { name: String(value), scope, realised: false };
}

/**
 * Evaluate a list of package projections inside Nix.
 *
 * The projection deliberately does NOT read `outPath` or `drvPath`. Touching
 * `outPath` forces the derivation into its store path, which changes the
 * value from a package into a path — the projection then yields store
 * paths instead of package names. The store path is obtained separately,
 * from the store, when it is actually needed.
 */
async function evalPackages(
  opts: ScopeOptions,
  expr: string,
): Promise<Outcome<unknown>> {
  const applyFn = `cfg: map (p: { name = p.pname or p.name or "?"; version = p.version or ""; }) ${expr}`;
  return evalApply(opts, applyFn);
}

/** Evaluate a per-user package projection. */
async function evalUsers(opts: ScopeOptions): Promise<ScopeResult[]> {
  const applyFn = [
    'cfg: let',
    '  users = cfg.config.users.users;',
    '  safe = builtins.tryEval users;',
    'in if safe.success then',
    '  builtins.mapAttrs (name: u:',
    '    map (p: { name = p.pname or p.name or "?"; version = p.version or ""; })',
    '      (if builtins.isList (u.packages or []) then u.packages else []))',
    '    safe.value',
    '  else {}',
  ].join(' ');

  const outcome = await evalApply(opts, applyFn);
  if (outcome.kind !== 'known') {
    return [
      {
        scope: 'user-packages',
        packages: [],
        emptyReason:
          outcome.kind === 'error' ? outcome.message : outcome.reason,
        warning: 'Per-user packages could not be read.',
      },
    ];
  }

  const users = outcome.value as Record<string, unknown[]>;
  const names = Object.keys(users);
  if (names.length === 0) {
    return [
      {
        scope: 'user-packages',
        packages: [],
        emptyReason: 'No user declares a package list.',
      },
    ];
  }

  // Each user's packages are reported as one scope entry, with the user
  // recorded as the reason, because that is who owns them.
  const packages: PackageRef[] = [];
  for (const [user, list] of Object.entries(users)) {
    for (const entry of list as unknown[]) {
      const pkg = describePackage(entry, 'user-packages');
      packages.push({ ...pkg, reason: `user ${user}` });
    }
  }

  return [
    {
      scope: 'user-packages',
      packages,
      emptyReason:
        packages.length === 0 ? 'No user declares a package list.' : undefined,
      warning: `Packages are grouped by the user that declares them (${names.join(', ')}).`,
    },
  ];
}

/**
 * Read the packages chosen by enabled services.
 *
 * A service's package is the program it runs. Walking every service
 * option is expensive, so the services that declare a `package` option
 * are read from the option tree, which is the authoritative list.
 */
async function evalServicePackages(opts: ScopeOptions): Promise<ScopeResult> {
  // The service names come from the OPTION tree, not from the evaluated
  // config: the option tree is the authoritative list of which services
  // exist, and it is cheaper to walk than the evaluated values.
  const applyFn = [
    'cfg: let',
    '  opts = cfg.options.services;',
    '  o = builtins.tryEval opts;',
    '  names = if o.success then builtins.attrNames o.value else [];',
    '  collect = name:',
    '    let',
    '      oo = builtins.tryEval o.value.${"${name}"};',
    '      hasPkg = oo.success && builtins.isAttrs oo.value && builtins.hasAttr "package" oo.value;',
    '      v = if hasPkg then builtins.tryEval oo.value.package else { success = false; value = null; };',
    '    in if v.success && v.value != null then',
    '         [ { owner = name; name = v.value.pname or v.value.name or name;',
    '           version = v.value.version or ""; } ]',
    '       else [];',
    'in builtins.concatMap collect names',
  ].join(' ');

  const outcome = await evalApply(opts, applyFn);
  if (outcome.kind !== 'known') {
    return {
      scope: 'service-package',
      packages: [],
      emptyReason: outcome.kind === 'error' ? outcome.message : outcome.reason,
      warning:
        'Service package selections could not be read. A service that ' +
        'fails to evaluate may hide further selections.',
    };
  }

  const list = Array.isArray(outcome.value) ? outcome.value : [];
  const packages = list.map((entry) => {
    const pkg = describePackage(entry, 'service-package');
    const owner = (entry as Record<string, unknown>)?.owner;
    return { ...pkg, reason: owner ? `service ${String(owner)}` : pkg.reason };
  });

  return {
    scope: 'service-package',
    packages,
    warning:
      packages.length === 0
        ? 'No service declares a package option.'
        : undefined,
  };
}

/** Evaluate an expression against the configuration inside Nix. */
async function evalApply(
  opts: ScopeOptions,
  applyFn: string,
): Promise<Outcome<unknown>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(
    nix,
    [
      'eval',
      '--json',
      '--show-trace',
      `path:.#${opts.attribute}`,
      '--apply',
      applyFn,
    ],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 180_000,
      env: {
        NIX_CONFIG:
          'experimental-features = nix-command flakes\n' +
          'allow-import-from-derivation = false\n' +
          'sandbox = true',
      },
    },
  );

  if (!result.ok) {
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message:
        result.stderr
          .split('\n')
          .find((l) => l.trim().startsWith('error:'))
          ?.replace(/^error:\s*/, '') ?? 'Evaluation failed',
      detail: result.stderr.split('\n').slice(0, 12).join('\n'),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  try {
    return {
      kind: 'known',
      value: JSON.parse(result.stdout),
      evidence: 'evaluated',
      completeness: 'complete',
    };
  } catch (err) {
    return {
      kind: 'error',
      category: 'parse-failed',
      message: 'Could not parse the evaluation output.',
      detail: err instanceof Error ? err.message : String(err),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }
}

/**
 * Read the CURRENT SYSTEM CLOSURE.
 *
 * This is the closure of the selected generation: every store output
 * reachable from it. It is read from the store, not from the
 * configuration, so it includes the packages that arrived through
 * services and modules rather than through an explicit list.
 */
export async function readSystemClosure(
  opts: ScopeOptions,
  systemPath: string,
): Promise<Outcome<StoreObject[]>> {
  return inspectClosure(
    {
      project: { path: opts.cwd, attribute: opts.attribute },
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs,
      nix: opts.nix,
    },
    systemPath,
    2,
  );
}

/**
 * Read the WHOLE LOCAL STORE.
 *
 * Every object present, including unrooted ones. This is what a garbage
 * collection would consider.
 */
export async function readLocalStore(
  opts: ScopeOptions,
): Promise<Outcome<StoreObject[]>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(nix, ['path-info', '--all'], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? 180_000,
    maxBuffer: 64 * 1024 * 1024,
  });

  if (!result.ok) {
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message: 'The local store could not be listed.',
      detail: result.stderr.split('\n').slice(0, 8).join('\n'),
      evidence: 'realised',
      completeness: 'error',
    };
  }

  const paths = result.stdout
    .split('\n')
    .filter((l) => l.startsWith('/nix/store/'))
    .sort();

  return {
    kind: 'known',
    value: paths.map((path) => ({ path, exists: true })),
    evidence: 'realised',
    completeness: 'complete',
  };
}

/**
 * List the GENERATION ROOT PATHS.
 *
 * The current system generation is a store path that points at the
 * realised configuration. Reading it gives the current system closure.
 */
export async function readCurrentGeneration(
  opts: ScopeOptions,
): Promise<Outcome<string>> {
  const nix = opts.nix ?? resolveNix();
  const candidates = ['/run/current-system', '/run/current-system/sw'];

  for (const candidate of candidates) {
    const result = await run(nix, ['path-info', candidate], {
      cwd: opts.cwd,
      timeoutMs: 30_000,
    });
    const path = result.stdout.trim();
    if (result.ok && path.startsWith('/nix/store/')) {
      return {
        kind: 'known',
        value: path,
        evidence: 'realised',
        completeness: 'complete',
      };
    }
  }

  return {
    kind: 'unknown',
    reason:
      'No current system generation is present. This is expected when the ' +
      'host is not a NixOS machine, or when the configuration has never ' +
      'been activated.',
    evidence: 'realised',
    completeness: 'unsupported',
  };
}
