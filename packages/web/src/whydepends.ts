/**
 * The why-depends panel.
 *
 * nix-tree's `w` modal: the REFERrer CHAINS — which paths in the closure
 * reference the selected path.
 *
 * It answers the question a package list cannot:
 *
 *   "Why is this package in my closure?"
 *
 * The chain is drawn root-first, because that is the direction the
 * question is asked in: from the system, down to the thing.
 */

import { api } from './api.ts';

export interface ChainStep {
  path: string;
  name: string;
}

export interface Chain {
  steps: ChainStep[];
  length: number;
}

export interface WhyOutcome {
  /** The chains, shortest first. */
  chains: Chain[];
  /** The number of edges in the reference graph. */
  edges: number;
  /** Whether there were more chains than are shown. */
  truncated: boolean;
}

/** The name of a store path, without the hash. */
export function nameOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  const dash = base.indexOf('-');
  if (dash === -1) return base;
  return base.slice(dash + 1);
}

/**
 * Ask why a path is in the closure.
 *
 * The root of the graph is the CURRENT SYSTEM CLOSURE, which is what the
 * question is about: "why is this in MY system".
 */
export async function whyDepends(
  root: string,
  dependency: string,
  maxChains = 10,
): Promise<WhyOutcome | { error: string }> {
  try {
    const response = await api.referrers({
      root,
      dependency,
      maxChains,
    });
    const outcome = response.outcome;
    if (outcome.kind !== 'known') {
      return {
        error: outcome.kind === 'error' ? outcome.message : outcome.reason,
      };
    }
    return {
      chains: outcome.value.chains.map((c) => ({
        length: c.length,
        steps: c.steps.map((p) => ({ path: p, name: nameOf(p) })),
      })),
      edges: outcome.value.edges,
      truncated: outcome.value.truncated,
    };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Render the chains as HTML.
 *
 * Each chain is a row of steps joined by arrows, because a chain IS a
 * path, and a list of disconnected boxes would lose that.
 */
export function renderChains(outcome: WhyOutcome): string {
  if (outcome.chains.length === 0) {
    return (
      '<div class="notice" data-kind="unknown">No chain was found from the ' +
      'root to this path. It may be in the store without being referenced ' +
      'by anything in the closure.</div>'
    );
  }

  const parts: string[] = [];

  parts.push(
    `<div class="notice" data-kind="known">${outcome.chains.length} chain` +
      `${outcome.chains.length === 1 ? '' : 's'} from the root, out of ` +
      `${outcome.edges} references in the graph.` +
      (outcome.truncated ? ' More chains exist than are shown.' : '') +
      '</div>',
  );

  for (const chain of outcome.chains) {
    const steps = chain.steps
      .map(
        (s, i) =>
          `<span class="chain-step"><span class="chain-name">${escapeHtml(
            s.name,
          )}</span>` +
          (i < chain.steps.length - 1
            ? '<span class="chain-arrow" aria-hidden="true">→</span>'
            : '') +
          '</span>',
      )
      .join('');
    parts.push(
      `<div class="chain" role="list"><span class="chain-depth">${chain.length}</span>` +
        `<div class="chain-steps">${steps}</div></div>`,
    );
  }

  return parts.join('');
}

/** Escape text for the HTML. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
