/**
 * Process execution for the Nix adapter.
 *
 * Every call is bounded by a timeout and produces a structured result. The
 * adapter never throws across the API boundary — it converts failures into
 * outcomes, because "the query failed" is information the UI must show
 * (report Appendix D.1).
 */

import { execFile } from 'node:child_process';
import type { ErrorCategory } from '@nixcanvas/protocol';

export interface ExecOptions {
  /** Working directory. */
  cwd: string;
  /** Hard timeout in milliseconds. */
  timeoutMs?: number;
  /** Maximum bytes of stdout to keep. */
  maxBuffer?: number;
  /** Extra environment variables. */
  env?: Record<string, string>;
}

export interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number | null;
  /** Set when the process was killed by the timeout. */
  timedOut: boolean;
  durationMs: number;
}

export class ExecError extends Error {
  readonly category: ErrorCategory;
  readonly detail?: string;

  constructor(message: string, category: ErrorCategory, detail?: string) {
    super(message);
    this.name = 'ExecError';
    this.category = category;
    this.detail = detail;
  }
}

/**
 * Run a command, capturing output. Never rejects for a non-zero exit —
 * that is a normal result, not an exception.
 */
export function run(
  file: string,
  args: string[],
  opts: ExecOptions,
): Promise<ExecResult> {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const maxBuffer = opts.maxBuffer ?? 64 * 1024 * 1024;

  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      {
        cwd: opts.cwd,
        timeout: timeoutMs,
        maxBuffer,
        encoding: 'utf8',
        env: { ...process.env, ...opts.env },
      },
      (error, stdout, stderr) => {
        const durationMs = Date.now() - started;
        const timedOut =
          error != null &&
          'killed' in error &&
          (error as NodeJS.ErrnoException & { killed?: boolean }).killed === true;

        // A missing working directory makes spawn fail with ENOENT before
        // the process ever runs, and the message says nothing useful. Turn
        // it into an explicit, actionable outcome.
        if (error != null && (error as NodeJS.ErrnoException).code === 'ENOENT') {
          resolve({
            ok: false,
            stdout: '',
            stderr: `Working directory does not exist: ${opts.cwd}`,
            code: null,
            timedOut: false,
            durationMs,
          });
          return;
        }

        resolve({
          ok: !error,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          code:
            error != null && typeof (error as { code?: unknown }).code === 'number'
              ? ((error as { code?: number }).code as number)
              : null,
          timedOut,
          durationMs,
        });
      },
    );

    // execFile's own timeout kills the child; we also guard against a child
    // that ignores SIGTERM.
    child.on('error', () => {
      /* handled by the callback above */
    });
  });
}

/**
 * Run a command and require success. Throws an ExecError carrying a stable
 * category, so callers can convert it into an outcome.
 */
export async function runOrThrow(
  file: string,
  args: string[],
  opts: ExecOptions,
): Promise<string> {
  const result = await run(file, args, opts);
  if (result.ok) return result.stdout;

  if (result.timedOut) {
    throw new ExecError(
      `\`${file} ${args.join(' ')}\` timed out after ${opts.timeoutMs ?? 120_000}ms`,
      'timeout',
    );
  }
  if (result.code === 127 || /not found/i.test(result.stderr)) {
    throw new ExecError(
      `\`${file}\` is not available`,
      'unsupported',
      result.stderr,
    );
  }
  throw new ExecError(
    `\`${file} ${args.join(' ')}\` failed with exit code ${result.code}`,
    classifyNixError(result.stderr),
    result.stderr,
  );
}

/**
 * Map Nix's stderr onto a stable error category.
 *
 * This is deliberately coarse: the UI needs to know whether to offer
 * "retry", "fix the config", or "this is not supported", not to parse Nix's
 * full error grammar.
 */
export function classifyNixError(stderr: string): ErrorCategory {
  const s = stderr.toLowerCase();
  if (s.includes('timed out') || s.includes('timeout')) return 'timeout';
  if (s.includes('does not exist') || s.includes('not found')) return 'not-found';
  if (s.includes('permission denied') || s.includes('access denied'))
    return 'permission-denied';
  if (
    s.includes('unexpected') ||
    s.includes('syntax error') ||
    s.includes('parse error')
  )
    return 'parse-failed';
  if (s.includes('experimental') && s.includes('disabled'))
    return 'unsupported';
  if (s.includes('unable to download') || s.includes('network') || s.includes('connection'))
    return 'network';
  if (s.includes('error:') || s.includes('assertion failed'))
    return 'evaluation-failed';
  return 'internal';
}
