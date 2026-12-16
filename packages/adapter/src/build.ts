/**
 * The build graph.
 *
 * The report's Build view shows "Derivations, inputs, outputs, caches"
 * (§7.1), with "Nix derivation and build data" as the evidence.
 *
 * The source of truth is `nix derivation show`, whose JSON shape has
 * changed across Nix versions — it is wrapped as
 * `{"version": 4, "derivations": {...}}` since Nix 2.33, and earlier
 * versions produced a flat map. The adapter therefore RECOGNISES the
 * shape it received rather than assuming one, because the report is
 * explicit that "JSON formats and experimental command interfaces can
 * change, so capability detection belongs in the Nix adapter" (§18.2).
 *
 * Nothing here builds anything. Reading a derivation is evaluation.
 */

import type { Outcome } from '@nixcanvas/protocol';
import { resolveNix, run } from './exec.ts';

export interface DerivationNode {
  /** The derivation path, e.g. /nix/store/...-hello.drv. */
  drvPath: string;
  /** The output names this derivation produces. */
  outputs: string[];
  /** The store paths of the outputs, when they are realised. */
  outputPaths: string[];
  /** The derivation paths this one needs. */
  inputDrvs: string[];
  /** The names of the packages this derivation provides. */
  name?: string;
  /** The version, when the derivation declares one. */
  version?: string;
}

export interface BuildGraph {
  /** The derivations, keyed by their derivation path. */
  nodes: DerivationNode[];
  /** The JSON format version that was read, when the output declared one. */
  formatVersion?: number;
  /** Warnings about what could not be read. */
  warnings?: string[];
}

export interface BuildOptions {
  cwd: string;
  /** The derivation to start from. */
  drvPath: string;
  timeoutMs?: number;
  nix?: string;
}

/**
 * Read the derivation graph rooted at a derivation.
 *
 * The graph is read recursively, which is what `nix derivation show
 * --recursive` does. It is bounded by the depth of the derivation, not
 * by the store, so it stays small.
 */
export async function readBuildGraph(
  opts: BuildOptions,
): Promise<Outcome<BuildGraph>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(
    nix,
    ['derivation', 'show', '--recursive', opts.drvPath],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 180_000,
      maxBuffer: 64 * 1024 * 1024,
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
    if (/does not exist|not found|no such file/i.test(combined)) {
      return {
        kind: 'error',
        category: 'not-found',
        message: `The derivation ${opts.drvPath} is not in the store.`,
        detail: combined.split('\n').slice(0, 8).join('\n'),
        evidence: 'evaluated',
        completeness: 'error',
      };
    }
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message: 'The derivation graph could not be read.',
      detail: combined.split('\n').slice(0, 12).join('\n'),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (err) {
    return {
      kind: 'error',
      category: 'parse-failed',
      message: 'The derivation JSON could not be parsed.',
      detail: err instanceof Error ? err.message : String(err),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  return {
    kind: 'known',
    value: interpretDerivationJson(parsed),
    evidence: 'evaluated',
    completeness: 'complete',
  };
}

/**
 * Rejoin a store path that was reported by BASE NAME.
 *
 * The derivation JSON keys its maps by base name, so `hello-2.12.drv`
 * must become `/nix/store/<hash>-hello-2.12.drv`. The same trap as
 * `nix path-info --json-format 2`: a path that is not rejoined is
 * silently wrong, and every consumer of it inherits the mistake.
 */
export function joinStorePath(name: string): string {
  if (name.startsWith('/nix/store/')) return name;
  return `/nix/store/${name}`;
}

/**
 * Interpret the JSON of `nix derivation show`.
 *
 * Two shapes are recognised:
 *
 *   modern: { "version": 4, "derivations": { "<drv>": { ... } } }
 *   legacy: { "<drv>": { ... } }
 *
 * The shape is detected, not assumed.
 */
export function interpretDerivationJson(parsed: unknown): BuildGraph {
  const warnings: string[] = [];

  // Modern shape.
  if (
    parsed &&
    typeof parsed === 'object' &&
    'derivations' in parsed &&
    typeof (parsed as { derivations: unknown }).derivations === 'object'
  ) {
    const container = parsed as {
      version?: number;
      derivations: Record<string, Record<string, unknown>>;
    };
    const nodes = Object.entries(container.derivations).map(([key, drv]) =>
      describeDerivation(joinStorePath(key), drv, warnings),
    );
    return {
      nodes,
      formatVersion: container.version,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  // Legacy shape: a flat map of derivation path to derivation.
  if (parsed && typeof parsed === 'object') {
    const entries = Object.entries(parsed as Record<string, unknown>);
    if (
      entries.length > 0 &&
      entries.every(([, v]) => v && typeof v === 'object')
    ) {
      warnings.push(
        'The derivation JSON used the legacy flat shape, with no version ' +
          'field. The format may change in a later Nix.',
      );
      const nodes = entries.map(([key, drv]) =>
        describeDerivation(
          joinStorePath(key),
          drv as Record<string, unknown>,
          warnings,
        ),
      );
      return { nodes, warnings };
    }
  }

  return {
    nodes: [],
    warnings: [
      'The derivation JSON was not in a recognised shape, so the build ' +
        'graph is empty. This is an unsupported format, not an empty ' +
        'graph.',
    ],
  };
}

/**
 * Describe one derivation.
 *
 * The INPUT shape differs between the JSON formats:
 *
 *   format 4:  inputs = { "drvs": { "<drv path>": {...} },
 *                         "srcs": [ "<store path>", ... ] }
 *   format 1:  inputs = { "<name>": { "drvs": [...], "path": "..." } }
 *
 * Both are handled, because the format has changed across Nix versions
 * and the adapter must not assume one.
 */
function describeDerivation(
  drvPath: string,
  drv: Record<string, unknown>,
  warnings: string[],
): DerivationNode {
  const outputs: string[] = [];
  const outputPaths: string[] = [];
  const inputDrvs: string[] = [];
  const plainInputs: string[] = [];

  const outputsValue = drv.outputs;
  if (outputsValue && typeof outputsValue === 'object') {
    for (const [name, value] of Object.entries(
      outputsValue as Record<string, unknown>,
    )) {
      outputs.push(name);
      const paths = (value as { path?: unknown })?.path;
      if (typeof paths === 'string') {
        outputPaths.push(joinStorePath(paths));
      } else if (Array.isArray(paths)) {
        for (const p of paths) {
          if (typeof p === 'string') outputPaths.push(joinStorePath(p));
        }
      } else if (Array.isArray((value as { outputs?: unknown })?.outputs)) {
        // Format 4 reports the output NAMES, by base name.
        for (const p of (value as { outputs: unknown[] }).outputs) {
          if (typeof p === 'string') outputPaths.push(joinStorePath(p));
        }
      }
    }
  }

  const inputValue = drv.inputs;

  // The modern shape: a map keyed by "drvs" and "srcs".
  if (inputValue && typeof inputValue === 'object') {
    const inputs = inputValue as Record<string, unknown>;

    const drvsMap = inputs.drvs;
    if (drvsMap && typeof drvsMap === 'object') {
      // The keys are the derivation paths, by BASE NAME in format 4.
      for (const key of Object.keys(drvsMap as Record<string, unknown>)) {
        if (key.endsWith('.drv')) inputDrvs.push(joinStorePath(key));
      }
    }

    const srcs = inputs.srcs;
    if (Array.isArray(srcs)) {
      for (const s of srcs) {
        if (typeof s === 'string' && s !== '') {
          plainInputs.push(joinStorePath(s));
        }
      }
    }

    // The legacy shape: keyed by input name.
    for (const [name, value] of Object.entries(inputs)) {
      if (name === 'drvs' || name === 'srcs') continue;
      const entry = value as { drvs?: unknown; path?: unknown };
      if (Array.isArray(entry.drvs)) {
        for (const p of entry.drvs)
          if (typeof p === 'string') inputDrvs.push(p);
      } else if (typeof entry.path === 'string') {
        plainInputs.push(joinStorePath(entry.path));
      }
    }
  }

  // The legacy shape has a separate inputDrvs list.
  const inputDrvsValue = drv.inputDrvs;
  if (Array.isArray(inputDrvsValue)) {
    for (const p of inputDrvsValue) {
      if (typeof p === 'string') inputDrvs.push(joinStorePath(p));
    }
  }

  if (plainInputs.length > 0) {
    warnings.push(
      `${plainInputs.length} input(s) of ${drvPath} are plain store paths ` +
        'with no derivation. They are recorded as sources, not as build ' +
        'steps.',
    );
  }

  const env = (drv.env as Record<string, unknown> | undefined) ?? {};

  return {
    drvPath,
    outputs,
    outputPaths,
    inputDrvs: [...new Set(inputDrvs)],
    name: typeof drv.name === 'string' ? drv.name : undefined,
    version:
      typeof drv.version === 'string'
        ? drv.version
        : typeof env.version === 'string'
          ? env.version
          : undefined,
  };
}

/**
 * Read the derivation graph of the system's toplevel.
 *
 * The toplevel is what a rebuild would actually build, so its graph is
 * the one that matters for a change plan.
 */
export async function readToplevelGraph(opts: {
  cwd: string;
  attribute?: string;
  timeoutMs?: number;
  nix?: string;
}): Promise<Outcome<{ drvPath: string; graph: BuildGraph }>> {
  const nix = opts.nix ?? resolveNix();
  const attribute = opts.attribute ?? 'nixosConfigurations.host';

  // The toplevel derivation path is obtained by evaluating the option
  // that holds it. This is evaluation, not a build.
  const result = await run(
    nix,
    [
      'eval',
      '--raw',
      // The `path:` prefix anchors the flake reference to the current
      // directory. A bare `.#attr` is resolved against the enclosing GIT
      // repository, which finds the wrong flake.
      'path:.#' + attribute + '.config.system.build.toplevel.drvPath',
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
      message: 'The toplevel derivation could not be evaluated.',
      detail: combined.split('\n').slice(0, 10).join('\n'),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  const drvPath = result.stdout.trim();
  if (!drvPath.startsWith('/nix/store/')) {
    return {
      kind: 'unknown',
      reason:
        'The toplevel derivation path was not a store path. This can ' +
        'happen when the configuration is not fully evaluated.',
      evidence: 'evaluated',
      completeness: 'unsupported',
    };
  }

  const graph = await readBuildGraph({
    cwd: opts.cwd,
    drvPath,
    timeoutMs: opts.timeoutMs,
    nix: opts.nix,
  });
  if (graph.kind !== 'known') return graph;

  return {
    kind: 'known',
    value: { drvPath, graph: graph.value },
    evidence: 'evaluated',
    completeness: 'complete',
  };
}
