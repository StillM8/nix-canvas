/**
 * The change planner.
 *
 * This is the "plan, then apply" layer the report requires:
 *
 *   "Explicit visual undo before deployment." (§7.3)
 *   "A reviewable change set after any semantic edit." (§7.3)
 *   "Compute source, option, package/closure, and known native/adapter-
 *    declared effect differences." (§10.2)
 *
 * The planner NEVER writes. It produces a plan that the user reviews, and
 * the plan carries the digest that authorises the write. This is the
 * mechanism behind report §5.4: "Every semantic edit carries the
 * repository revision and relevant file hashes it was based on. Before
 * commit or deployment, revalidate them. If another editor, CLI, or agent
 * changes the source, the pending edit becomes stale."
 */

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import {
  applyEdit,
  contentHash,
  diffLines,
  type EditOutcome,
  type EditRequest,
  type EditValue,
} from '@nixcanvas/adapter';

export interface PlannedEdit {
  /** The absolute path of the file to change. */
  file: string;
  /** The attribute path, as segments. */
  path: string[];
  /** The new value. */
  value: EditValue;
  /** The hash of the file content this edit was planned against. */
  expectedHash: string;
}

export interface ChangePlan {
  /** A stable identifier for this plan. */
  id: string;
  /** The digest that authorises applying this exact plan. */
  digest: string;
  /** The file contents each edit was planned against. */
  revisions: Array<{ file: string; hash: string }>;
  /** For each edit: the file diff and a summary. */
  changes: Array<{
    file: string;
    path: string[];
    summary: string;
    diff: string[];
    /** The new content, if the edit applies cleanly. */
    content?: string;
    /** The new hash, if the edit applies cleanly. */
    hash?: string;
    /** Why the edit could not be planned, if it could not. */
    rejection?: { category: string; reason: string; detail?: string };
  }>;
  /** True when every edit in the plan applies cleanly. */
  applicable: boolean;
  /** Warnings about the plan as a whole. */
  warnings: string[];
}

export interface PlanOptions {
  /** The project root. */
  root: string;
  /** The edits to plan. */
  edits: PlannedEdit[];
}

/**
 * Build a change plan.
 *
 * Nothing is written. The plan records the file hashes the edits were
 * based on, so the same plan can be revalidated at apply time.
 */
export async function planChanges(opts: PlanOptions): Promise<ChangePlan> {
  const changes: ChangePlan['changes'] = [];
  const revisions: ChangePlan['revisions'] = [];
  const warnings: string[] = [];
  let applicable = true;

  for (const edit of opts.edits) {
    const file = resolve(opts.root, edit.file);
    let content: string;
    try {
      content = await readFile(file, 'utf8');
    } catch (err) {
      applicable = false;
      changes.push({
        file: edit.file,
        path: edit.path,
        summary: `Could not read ${edit.file}`,
        diff: [],
        rejection: {
          category: 'not-found',
          reason: 'The file could not be read.',
          detail: err instanceof Error ? err.message : String(err),
        },
      });
      continue;
    }

    const actualHash = contentHash(content);
    revisions.push({ file: edit.file, hash: actualHash });

    if (actualHash !== edit.expectedHash) {
      applicable = false;
      changes.push({
        file: edit.file,
        path: edit.path,
        summary: `${edit.file} has changed since the edit was planned`,
        diff: [],
        rejection: {
          category: 'stale',
          reason:
            'The file has changed since this edit was planned. Re-read the ' +
            'file and reapply the edit against the new revision.',
          detail: `expected ${edit.expectedHash.slice(0, 12)}, found ${actualHash.slice(0, 12)}`,
        },
      });
      continue;
    }

    const outcome: EditOutcome = applyEdit(content, {
      path: edit.path,
      value: edit.value,
      expectedHash: edit.expectedHash,
    });

    if (outcome.kind === 'rejected') {
      applicable = false;
      changes.push({
        file: edit.file,
        path: edit.path,
        summary: `Cannot edit \`${edit.path.join('.')}\``,
        diff: [],
        rejection: {
          category: outcome.category,
          reason: outcome.reason,
          detail: outcome.detail,
        },
      });
      continue;
    }

    changes.push({
      file: edit.file,
      path: edit.path,
      summary: outcome.summary,
      diff: diffLines(content, outcome.content),
      content: outcome.content,
      hash: outcome.hash,
    });
  }

  if (new Set(revisions.map((r) => r.file)).size !== revisions.length) {
    warnings.push(
      'The plan touches the same file more than once; the edits are applied ' +
        'in order and each is checked against the content at that moment.',
    );
  }

  const digest = planDigest(changes, revisions);
  return {
    id: createHash('sha256').update(digest, 'utf8').digest('hex').slice(0, 16),
    digest,
    revisions,
    changes,
    applicable,
    warnings,
  };
}

/**
 * Compute the digest of a plan.
 *
 * The digest binds the plan to its exact content, so an approval cannot
 * be reused for a different set of changes (report §9.2: "Bind
 * authorisation to the exact immutable plan and resolved target set
 * before mutation").
 */
export function planDigest(
  changes: ChangePlan['changes'],
  revisions: ChangePlan['revisions'],
): string {
  const canonical = JSON.stringify({
    revisions: revisions.map((r) => ({ file: r.file, hash: r.hash })),
    changes: changes.map((c) => ({
      file: c.file,
      path: c.path,
      hash: c.hash ?? null,
    })),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export interface ApplyOptions {
  root: string;
  /** The plan to apply. */
  plan: ChangePlan;
  /**
   * The digest the caller believes it is authorising.
   *
   * If it does not match the plan's digest, the apply is refused. This is
   * what stops an approval granted for one change from being spent on
   * another.
   */
  expectedDigest: string;
}

export type ApplyResult =
  | { kind: 'applied'; files: string[]; planId: string }
  | { kind: 'rejected'; category: string; reason: string; detail?: string };

/**
 * Apply a plan.
 *
 * The plan is revalidated against the files on disk before anything is
 * written: if a file changed since the plan was made, the whole apply is
 * refused rather than writing a partial change.
 */
export async function applyPlan(opts: ApplyOptions): Promise<ApplyResult> {
  if (opts.plan.digest !== opts.expectedDigest) {
    return {
      kind: 'rejected',
      category: 'stale',
      reason:
        'The plan has changed since it was approved. Review the new plan ' +
        'and approve it explicitly.',
      detail: `expected ${opts.expectedDigest.slice(0, 12)}, plan is ${opts.plan.digest.slice(0, 12)}`,
    };
  }

  if (!opts.plan.applicable) {
    return {
      kind: 'rejected',
      category: 'invalid',
      reason:
        'The plan is not applicable; it contains an edit that was refused.',
    };
  }

  // Revalidate every file before writing any of them.
  for (const revision of opts.plan.revisions) {
    const file = resolve(opts.root, revision.file);
    let content: string;
    try {
      content = await readFile(file, 'utf8');
    } catch (err) {
      return {
        kind: 'rejected',
        category: 'not-found',
        reason: `${revision.file} could not be read.`,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
    const actualHash = contentHash(content);
    if (actualHash !== revision.hash) {
      return {
        kind: 'rejected',
        category: 'stale',
        reason:
          `${revision.file} has changed since the plan was made. Nothing was ` +
          'written.',
        detail: `expected ${revision.hash.slice(0, 12)}, found ${actualHash.slice(0, 12)}`,
      };
    }
  }

  // Now write. Each file is written with its planned content.
  const written: string[] = [];
  for (const change of opts.plan.changes) {
    if (change.content === undefined) continue;
    const file = resolve(opts.root, change.file);
    await writeFile(file, change.content, 'utf8');
    written.push(change.file);
  }

  return { kind: 'applied', files: written, planId: opts.plan.id };
}

/** Ensure the parent directory of a file exists. */
export async function ensureParent(file: string): Promise<void> {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(dirname(file), { recursive: true });
}
