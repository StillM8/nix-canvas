/**
 * The referrer graph.
 *
 * nix-tree's killer feature is the `w` modal: the REFERrer CHAINS —
 * which paths in the closure reference the selected path. It answers the
 * question a package list cannot:
 *
 *   "Why is this package in my closure?"
 *
 * `nix-store --query --graph` reports the whole reference graph in DOT
 * format, one line per edge:
 *
 *   "l622p70...-source-stdenv.sh" -> "0ng7bg8...-nixos-system-..." [color = "blue"];
 *
 * The edges point from a thing to the thing that REFERENCES it, so a
 * chain from the system down to a leaf is found by walking BACKWARDS
 * along the edges.
 *
 * This module builds that graph and finds the chains.
 */

import type { Outcome } from '@nixcanvas/protocol';
import { resolveLegacyTool, resolveNix, run } from './exec.ts';

/** One edge of the reference graph. */
export interface ReferenceEdge {
  /** The path that references. */
  from: string;
  /** The path that is referenced. */
  to: string;
}

/**
 * Parse the DOT output of `nix-store --query --graph`.
 *
 * The lines look like:
 *
 *   "abc-name" -> "def-other" [color = "blue"];
 *
 * The paths in the DOT output are BASE NAMES, not full store paths,
 * because the store directory is a constant prefix. The full path is
 * restored here, so the graph carries the paths a person can use.
 */
export function parseReferenceGraph(dot: string): ReferenceEdge[] {
  const edges: ReferenceEdge[] = [];

  for (const rawLine of dot.split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('//')) continue;

    // "from" -> "to" [attr = value];
    const match = line.match(/^"([^"]+)"\s*->\s*"([^"]+)"/);
    if (!match) continue;

    const from = match[1] as string;
    const to = match[2] as string;
    edges.push({ from: fullPath(from), to: fullPath(to) });
  }

  return edges;
}

/**
 * Restore the full store path from a base name.
 *
 * The DOT output has the base names, because the store directory is the
 * same for all of them.
 */
export function fullPath(baseName: string): string {
  if (baseName.startsWith('/nix/store/')) return baseName;
  return `/nix/store/${baseName}`;
}

/**
 * The name of a store path, without the hash.
 *
 * A store path is `/nix/store/<hash>-<name>-<version>`, and the name is
 * what a person recognises.
 */
export function nameOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  const dash = base.indexOf('-');
  if (dash === -1) return base;
  return base.slice(dash + 1);
}

/** A chain from a root down to a dependency. */
export interface ReferrerChain {
  /** The steps, root first. */
  steps: string[];
  /** The dependency the chain leads to. */
  dependency: string;
  /** The length of the chain. */
  length: number;
}

/**
 * Find the chains that lead to a dependency.
 *
 * The edges point from a referrer to the thing it references, so a chain
 * is found by walking BACKWARDS: who references the dependency, and who
 * references them.
 *
 * The search is bounded, because the reference graph of a real system is
 * large and a cycle would otherwise never end.
 */
export function findChains(
  edges: ReferenceEdge[],
  dependency: string,
  options: { maxChains?: number; maxDepth?: number } = {},
): ReferrerChain[] {
  const maxChains = options.maxChains ?? 20;
  const maxDepth = options.maxDepth ?? 12;

  // The DOT edge points from the REFERENCED to the REFERENCER.
  //
  // Verified against the real store: the edge
  //
  //   "stdenv-linux.drv" -> "jq-1.8.2.drv"
  //
  // means jq REFERENCES stdenv — which is what `nix-store --query
  // --references jq-1.8.2.drv` reports. So the edge goes from a thing to
  // the things that need it.
  //
  // A chain from the root DOWN to the dependency therefore follows the
  // edges BACKWARDS: the root is the thing that needs the dependency.
  const dependents = new Map<string, Set<string>>();
  for (const edge of edges) {
    const set = dependents.get(edge.from) ?? new Set<string>();
    set.add(edge.to);
    dependents.set(edge.from, set);
  }

  // And the other way, for walking UP from the dependency to the roots:
  // who needs this thing?
  const needs = new Map<string, Set<string>>();
  for (const edge of edges) {
    const set = needs.get(edge.to) ?? new Set<string>();
    set.add(edge.from);
    needs.set(edge.to, set);
  }

  const chains: ReferrerChain[] = [];
  const seen = new Set<string>();

  // The walk goes UP from the dependency — who references it, and who
  // references them — and the chain is reversed at the end, so it reads
  // root first.
  const walk = (current: string, path: string[]): void => {
    if (chains.length >= maxChains) return;
    if (path.length > maxDepth) return;

    // The things that NEED this one.
    const parents = dependents.get(current);
    if (!parents || parents.size === 0) {
      // Nothing needs it: the chain ends here.
      //
      // The path was built from the dependency OUTWARDS, so it is
      // reversed to read root first: the root is the thing that needs
      // the dependency, and that is the direction the question is asked
      // in.
      const steps = [...path, current].reverse();
      const key = steps.join('|');
      if (seen.has(key)) return;
      seen.add(key);
      chains.push({ steps, dependency, length: steps.length });
      return;
    }

    for (const parent of parents) {
      // A cycle would otherwise walk forever.
      if (path.includes(parent)) continue;
      // The path is built from the DEPENDENCY outwards, so the parent is
      // APPENDED, not prepended.
      walk(parent, [...path, current]);
    }
  };

  walk(dependency, []);

  // A path that NOTHING references has no chain to it — it is in the
  // store, but nothing in the closure depends on it. The walk finds the
  // path itself, which is not a chain and would be misleading.
  if (chains.length === 1 && chains[0]?.steps.length === 1) {
    chains.length = 0;
  }

  // The shortest chains first: they are the most useful.
  chains.sort((a, b) => a.length - b.length);
  return chains;
}

export interface ReferrerOptions {
  /** The project root, for the working directory. */
  cwd: string;
  /** The root of the graph — usually the system closure. */
  root: string;
  /** The `nix` binary. */
  nix?: string;
  /** A timeout. */
  timeoutMs?: number;
  /** The maximum number of chains to report. */
  maxChains?: number;
}

/**
 * Read the referrer graph and find the chains to a dependency.
 *
 * This is nix-tree's `w`, for the web.
 */
export async function readReferrerChains(
  opts: ReferrerOptions,
  dependency: string,
): Promise<
  Outcome<{
    chains: ReferrerChain[];
    /** The total number of edges in the graph. */
    edges: number;
    /** Whether the graph was truncated, because it was very large. */
    truncated: boolean;
  }>
> {
  const nix = opts.nix ?? resolveNix();

  // The graph is written to stdout, and the graph of a real system is
  // large, so the buffer is generous.
  //
  // The command is the `nix-store` BINARY, not `nix store query`:
  // `nix store` has no `query` subcommand, and the reference graph is
  // only reported by the legacy tool.
  const nixStore = resolveLegacyTool('nix-store');
  const result = await run(nixStore, ['--query', '--graph', opts.root], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? 180_000,
    maxBuffer: 256 * 1024 * 1024,
  });

  if (!result.ok) {
    const first =
      result.stderr.split('\n').find((l) => l.trim() !== '') ?? 'unknown error';
    return {
      kind: 'unknown',
      reason: /does not exist|not in the store|no such file/i.test(first)
        ? `The root ${opts.root} is not in the store, so it has no ` +
          'reference graph.'
        : `The reference graph could not be read: ${first}`,
      evidence: 'realised',
      completeness: 'unsupported',
    };
  }

  const edges = parseReferenceGraph(result.stdout);
  const chains = findChains(edges, dependency, {
    maxChains: opts.maxChains ?? 20,
  });

  return {
    kind: 'known',
    value: {
      chains,
      edges: edges.length,
      truncated: chains.length >= (opts.maxChains ?? 20),
    },
    evidence: 'realised',
    completeness: 'complete',
  };
}
