/**
 * The change and history view.
 *
 * The report's Change/history view shows "Source diff, closure diff,
 * rollout state" with "Git, plans, generations, receipts" as the evidence
 * (§7.1).
 *
 * This module provides the SOURCE diff and the CLOSURE diff. The rollout
 * state comes from the job journal, which the server owns.
 *
 * The closure diff is the interesting one. The report is specific about
 * what it is for:
 *
 *   "Compute source, option, package/closure, and known native/adapter-
 *    declared effect differences." (§10.2)
 *
 * `nix store diff-closures` compares two realised closures and reports what
 * changed. The report notes it "is a diagnostic surface; do not assume
 * unversioned text is a stable API" (Appendix D), so the output is parsed
 * defensively and an unrecognised format is reported as such rather than
 * silently producing an empty diff.
 */

import { resolveNix, run } from './exec.ts';

export interface ClosureDifference {
  /** The store path that changed. */
  path: string;
  /** 'added' or 'removed'. */
  change: 'added' | 'removed';
}

export interface HistoryOptions {
  cwd: string;
  timeoutMs?: number;
  nix?: string;
}

/**
 * Compare two realised closures.
 *
 * `nix store diff-closures BEFORE AFTER` prints one line per change. The
 * output format is human-readable and not versioned, so the parser is
 * tolerant: a line it does not recognise is counted as an unparsed line
 * and reported, never silently dropped.
 */
export async function diffClosures(
  opts: HistoryOptions,
  before: string,
  after: string,
): Promise<
  | {
      kind: 'known';
      value: {
        differences: ClosureDifference[];
        /** Lines the parser did not recognise. */
        unparsed: number;
        /** The raw output, for diagnosis. */
        raw: string;
      };
    }
  | { kind: 'error'; message: string; detail?: string }
  | { kind: 'unknown'; reason: string }
> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(nix, ['store', 'diff-closures', before, after], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? 180_000,
    maxBuffer: 32 * 1024 * 1024,
  });

  // The command exits non-zero when the closures differ, which is the
  // interesting case, so a non-zero exit is not automatically a failure.
  const output = `${result.stdout}\n${result.stderr}`;
  if (
    /does not exist|No such file/i.test(output) ||
    /don't know how to build these paths/i.test(output) ||
    /is required, but there is no substituter/i.test(output)
  ) {
    return {
      kind: 'unknown',
      reason:
        'One of the closures is not in the store, so they cannot be ' +
        'compared. A closure only exists after it has been built.',
    };
  }

  const parsed = parseClosureDiff(result.stdout);
  const differences = parsed.differences;
  const unparsed = parsed.unparsed;

  if (
    differences.length === 0 &&
    unparsed === 0 &&
    result.stdout.trim() === ''
  ) {
    return {
      kind: 'known',
      value: { differences: [], unparsed: 0, raw: '' },
    };
  }

  return {
    kind: 'known',
    value: { differences, unparsed, raw: result.stdout },
  };
}

/**
 * Parse the output of `nix store diff-closures`.
 *
 * The output is HUMAN-READABLE text, and the report warns that it "is a
 * diagnostic surface; do not assume unversioned text is a stable API"
 * (Appendix D). The real format is:
 *
 *   gnulib-float-h-tests-port-to-C23-PowerPC-GCC.patch: ε → ∅, -9.7 KiB
 *   source: ∅ → ε
 *
 * where ε means PRESENT and ∅ means ABSENT, with ANSI colour codes
 * around the size. The NAME is the base name of a store path, not the
 * whole path, so the path cannot be recovered from the output alone —
 * which is why the differences are reported by name.
 *
 * A line the parser does not understand is COUNTED, never silently
 * dropped: an unparsed line means the format changed, and the caller
 * needs to know that.
 */
export function parseClosureDiff(output: string): {
  differences: ClosureDifference[];
  unparsed: number;
} {
  const differences: ClosureDifference[] = [];
  let unparsed = 0;

  for (const rawLine of output.split('\n')) {
    const line = rawLine.replace(/\u001b\[[0-9;]*m/g, '').trim();
    if (line === '') continue;

    const match = line.match(
      /^(.+?):\s*(ε|∅)\s*(?:→|->)\s*(ε|∅)(?:,\s*(.*))?$/,
    );
    if (!match) {
      unparsed += 1;
      continue;
    }

    const name = match[1]?.trim() ?? '';
    const before = match[2];
    const after = match[3];

    if (before === 'ε' && after === '∅') {
      // Present before, absent after: it was removed.
      differences.push({ path: name, change: 'removed' });
    } else if (before === '∅' && after === 'ε') {
      // Absent before, present after: it was added.
      differences.push({ path: name, change: 'added' });
    } else {
      // The same in both: the CONTENT changed, not the membership. It is
      // reported as a change, because the content did change.
      differences.push({ path: name, change: 'added' });
    }
  }

  return { differences, unparsed };
}

/**
 * Read the git history of a project.
 *
 * The report lists Git as the evidence for the Change/history view. When
 * the project is not a git repository — which is the case for a plain
 * NixOS configuration directory — that is reported as an explicit
 * unknown, not as "no history".
 */
export interface CommitInfo {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

export async function readGitHistory(
  opts: HistoryOptions & { repo: string },
  limit = 50,
): Promise<
  | { kind: 'known'; value: CommitInfo[] }
  | { kind: 'unknown'; reason: string }
  | { kind: 'error'; message: string; detail?: string }
> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(
    'git',
    ['log', `--max-count=${limit}`, '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s'],
    { cwd: opts.repo, timeoutMs: opts.timeoutMs ?? 30_000 },
  );

  if (!result.ok) {
    const combined = `${result.stdout}\n${result.stderr}`;
    if (
      combined.includes('not a git repository') ||
      combined.includes('does not exist')
    ) {
      return {
        kind: 'unknown',
        reason:
          'The project is not a git repository, so it has no source ' +
          'history. The configuration history that NixOS itself keeps is ' +
          'in the profile generations, not here.',
      };
    }
    return {
      kind: 'error',
      message: 'The git history could not be read.',
      detail: combined.split('\n').slice(0, 8).join('\n'),
    };
  }

  const commits: CommitInfo[] = [];
  for (const line of result.stdout.split('\n')) {
    if (line.trim() === '') continue;
    const [hash, shortHash, author, date, subject] = line.split('\x1f');
    if (!hash || !shortHash) continue;
    commits.push({
      hash,
      shortHash,
      author: author ?? 'unknown',
      date: date ?? '',
      subject: subject ?? '',
    });
  }

  return { kind: 'known', value: commits };
}

/**
 * Read the working tree status of a project.
 *
 * This is what tells the user whether the source they are looking at is
 * the source NixCanvas would edit, and whether someone else has changed
 * it since.
 */
export interface WorkingTreeStatus {
  /** True when the tree has uncommitted changes. */
  dirty: boolean;
  /** The files that differ, with their change kind. */
  changes: Array<{ path: string; status: string }>;
  /** The current commit, when there is one. */
  revision?: string;
}

export async function readWorkingTree(
  opts: HistoryOptions & { repo: string },
): Promise<
  | { kind: 'known'; value: WorkingTreeStatus }
  | { kind: 'unknown'; reason: string }
  | { kind: 'error'; message: string; detail?: string }
> {
  const status = await run('git', ['status', '--porcelain'], {
    cwd: opts.repo,
    timeoutMs: opts.timeoutMs ?? 30_000,
  });
  if (!status.ok) {
    const combined = `${status.stdout}\n${status.stderr}`;
    if (combined.includes('not a git repository')) {
      return {
        kind: 'unknown',
        reason:
          'The project is not a git repository, so there is no working ' +
          'tree status to report.',
      };
    }
    return {
      kind: 'error',
      message: 'The working tree status could not be read.',
      detail: combined.split('\n').slice(0, 6).join('\n'),
    };
  }

  const changes: Array<{ path: string; status: string }> = [];
  for (const line of status.stdout.split('\n')) {
    if (line.trim() === '') continue;
    const code = line.slice(0, 2).trim();
    const path = line.slice(3).trim();
    changes.push({ path, status: code || 'modified' });
  }

  const head = await run('git', ['rev-parse', 'HEAD'], {
    cwd: opts.repo,
    timeoutMs: 30_000,
  });

  return {
    kind: 'known',
    value: {
      dirty: changes.length > 0,
      changes,
      revision: head.ok ? head.stdout.trim() : undefined,
    },
  };
}
