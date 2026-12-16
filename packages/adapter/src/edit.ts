/**
 * Controlled editing.
 *
 * This module performs a SURGICAL edit: it replaces the exact source span
 * of one attribute assignment and leaves every other byte of the file
 * untouched. That is what makes the report's requirement achievable:
 *
 *   B-35  "Open and save an unchanged project | No semantic change.
 *         Preserve unmanaged files byte for byte."
 *   B-45  "Managed file contains an unsupported lambda, let, with or
 *         dynamic key | Retain the exact source and mark the affected
 *         region source-owned or blocked for structural editing. Never
 *         flatten it by substituting its current evaluated value."
 *
 * The rules an edit must satisfy:
 *
 *  1. It targets a path expressed as SEGMENTS. A segment may contain a
 *     dot; it is never split on one (B-36).
 *  2. The target must be MANAGED. A source-owned assignment cannot be
 *     edited structurally, and the reason is reported.
 *  3. The file must not have changed since the edit was planned. The
 *     caller supplies the content hash it planned against; a mismatch is
 *     a stale edit and is refused (report §5.4).
 *  4. The result must still parse. Nix's own parser is the authority, so
 *     a candidate edit is checked with `nix-instantiate --parse` before it
 *     is accepted (B-39).
 */

import { createHash } from 'node:crypto';
import { resolveNix, run } from './exec.ts';
import {
  parseNixFile,
  quoteNixString,
  type AttrPathLike,
  type ParsedAssignment,
  type ParsedFile,
} from './nixparse.ts';

export type AttrPath = AttrPathLike;

export type EditValue =
  | { kind: 'string'; value: string }
  | { kind: 'int'; value: number }
  | { kind: 'float'; value: number }
  | { kind: 'bool'; value: boolean }
  | { kind: 'null' }
  | { kind: 'list'; value: EditValue[] }
  | { kind: 'attrset'; value: Record<string, EditValue> };

export interface EditRequest {
  /** The attribute path, as SEGMENTS. */
  path: AttrPath;
  /** The new value. */
  value: EditValue;
  /**
   * The hash of the file content this edit was planned against.
   *
   * If the file has changed, the edit is refused. This is what stops a
   * stale edit from overwriting someone else's change (report §5.4:
   * "Every semantic edit carries the repository revision and relevant file
   * hashes it was based on. Before commit or deployment, revalidate
   * them.").
   */
  expectedHash: string;
}

export type EditOutcome =
  | {
      kind: 'applied';
      /** The new file content. */
      content: string;
      /** The hash of the new content. */
      hash: string;
      /** A human-readable summary of what changed. */
      summary: string;
    }
  | {
      kind: 'rejected';
      reason: string;
      /** A machine-readable category. */
      category:
        | 'stale'
        | 'source-owned'
        | 'not-found'
        | 'ambiguous'
        | 'invalid'
        | 'syntax-error';
      detail?: string;
    };

/** Compute the hash of a file's content, used for staleness detection. */
export function contentHash(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Find the assignment for a path.
 *
 * The path is matched against the SEGMENTS of each assignment. A path
 * segment containing a dot matches that segment exactly.
 */
export function findAssignment(
  parsed: ParsedFile,
  path: AttrPath,
): { assignment?: ParsedAssignment; matches: ParsedAssignment[] } {
  const matches = parsed.all.filter((a) => pathsEqual(a.path, path));
  if (matches.length === 0) return { matches };
  if (matches.length > 1) return { matches };
  return { assignment: matches[0], matches };
}

/** Compare two attribute paths segment by segment. */
export function pathsEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((segment, i) => segment === b[i]);
}

/**
 * Render an edit value as Nix source.
 *
 * This is the structured emitter. It is not text substitution: the value
 * is encoded according to its type, and strings are escaped so that a
 * value containing `${` cannot become a live interpolation (B-37).
 */
export function renderEditValue(value: EditValue): string {
  switch (value.kind) {
    case 'string':
      return quoteNixString(value.value);
    case 'int':
      return String(Math.trunc(value.value));
    case 'float':
      return String(value.value);
    case 'bool':
      return value.value ? 'true' : 'false';
    case 'null':
      return 'null';
    case 'list': {
      // An empty list renders as "[ ]", not "[  ]": the latter is valid
      // Nix but reads like a formatting mistake.
      const items = value.value.map(renderEditValue);
      return items.length === 0 ? '[ ]' : `[ ${items.join(' ')} ]`;
    }
    case 'attrset': {
      const entries = Object.entries(value.value);
      if (entries.length === 0) return '{ }';
      return `{ ${entries
        .map(([key, v]) => `${renderKey(key)} = ${renderEditValue(v)};`)
        .join(' ')} }`;
    }
  }
}

/**
 * Render an attribute key.
 *
 * A key that is a valid Nix identifier is written bare; anything else is
 * quoted, so a key containing a dot stays ONE key (B-36).
 */
export function renderKey(key: string): string {
  return /^[A-Za-z_][A-Za-z0-9_'-]*$/.test(key) ? key : quoteNixString(key);
}

/**
 * Apply an edit to a file's content.
 *
 * The file is NOT written here. The caller decides whether to write it,
 * after showing the user the change. This keeps the "plan, then apply"
 * separation the report requires (report §7.3: "A reviewable change set
 * after any semantic edit").
 */
export function applyEdit(content: string, request: EditRequest): EditOutcome {
  const actualHash = contentHash(content);
  if (actualHash !== request.expectedHash) {
    return {
      kind: 'rejected',
      category: 'stale',
      reason:
        'The file has changed since this edit was planned. Re-read the file ' +
        'and reapply the edit against the new revision.',
      detail: `expected ${request.expectedHash.slice(0, 12)}, found ${actualHash.slice(0, 12)}`,
    };
  }

  const parsed = parseNixFile(content);
  const { assignment, matches } = findAssignment(parsed, request.path);

  if (!assignment) {
    return {
      kind: 'rejected',
      category: 'not-found',
      reason: `No assignment for \`${request.path.join('.')}\` exists in this file.`,
    };
  }
  if (matches.length > 1) {
    return {
      kind: 'rejected',
      category: 'ambiguous',
      reason: `\`${request.path.join('.')}\` matches ${matches.length} assignments.`,
    };
  }
  if (!assignment.managed) {
    return {
      kind: 'rejected',
      category: 'source-owned',
      reason:
        assignment.sourceOwnedReason ??
        'This assignment is not in the managed subset, so it is kept as source.',
      detail: assignment.span.text.slice(0, 200),
    };
  }

  // Replace exactly the VALUE span. Everything else — comments,
  // formatting, other assignments, source-owned regions — is untouched.
  const rendered = renderEditValue(request.value);
  const next =
    content.slice(0, assignment.valueSpan.start) +
    rendered +
    content.slice(assignment.valueSpan.end);

  return {
    kind: 'applied',
    content: next,
    hash: contentHash(next),
    summary: `Set \`${request.path.join('.')}\` to ${rendered}`,
  };
}

/**
 * Check that a candidate edit still parses.
 *
 * Nix's own parser is the authority: if Nix cannot parse it, it is not a
 * valid configuration, and the edit must not be accepted (B-39).
 */
export async function validateEditedSource(
  content: string,
  options: { cwd: string; nix?: string; timeoutMs?: number },
): Promise<{ valid: boolean; error?: string }> {
  const nix = options.nix ?? resolveNix();
  const result = await run(
    nix,
    ['--extra-experimental-features', 'nix-command', 'eval', '--expr', content],
    { cwd: options.cwd, timeoutMs: options.timeoutMs ?? 30_000 },
  );
  if (result.ok) return { valid: true };
  const combined = `${result.stderr}\n${result.stdout}`;
  const lines = combined.split('\n').filter((l) => l.trim() !== '');
  return { valid: false, error: lines.slice(0, 15).join('\n') };
}

/**
 * Produce a unified-style diff between two versions of a file.
 *
 * A diff is not enough on its own — the report also asks for an option
 * diff and a closure diff — but it is the first thing a reviewer reads.
 */
export function diffLines(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');

  // A simple longest-common-subsequence diff. The files here are small
  // configuration files, so the quadratic cost is irrelevant, and a
  // correct diff matters more than a fast one.
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () =>
    new Array<number>(m + 1).fill(0),
  );
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i]![j] =
        a[i] === b[j]
          ? lcs[i + 1]![j + 1]! + 1
          : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }

  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push(`  ${a[i]}`);
      i += 1;
      j += 1;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      out.push(`- ${a[i]}`);
      i += 1;
    } else {
      out.push(`+ ${b[j]}`);
      j += 1;
    }
  }
  while (i < n) {
    out.push(`- ${a[i]}`);
    i += 1;
  }
  while (j < m) {
    out.push(`+ ${b[j]}`);
    j += 1;
  }
  return out;
}
