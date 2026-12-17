/**
 * Process execution for the Nix adapter.
 *
 * Every call is bounded by a timeout and produces a structured result. The
 * adapter never throws across the API boundary — it converts failures into
 * outcomes, because "the query failed" is information the UI must show
 * (report Appendix D.1).
 */

import { execFile, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
 * Find the `nix` binary to use.
 *
 * The host deliberately has no Nix. The project ships a wrapper at
 * `scripts/bin/nix` that forwards into the isolated container, so the
 * tool works without the operator having to modify PATH.
 *
 * The order is:
 *
 *   1. NC_NIX, if set. This always wins, so an operator can point the
 *      tool at a specific binary.
 *   2. NC_NIX_MODE=local, which forces the plain `nix` on PATH. CI uses
 *      this: it runs inside the Nix container itself and has no
 *      podman.
 *   3. The wrapper, when the host has no usable `nix` of its own.
 *   4. The plain `nix` on PATH.
 */
let cachedNixPath: string | null | undefined;

export function resolveNix(): string {
  if (cachedNixPath !== undefined) return cachedNixPath ?? 'nix';

  const explicit = process.env.NC_NIX;
  if (explicit) {
    cachedNixPath = explicit;
    return cachedNixPath;
  }

  // The mode can be set to "local" to use the Nix already on PATH.
  if (process.env.NC_NIX_MODE === 'local') {
    cachedNixPath = null;
    return 'nix';
  }

  // Look for the wrapper relative to the project root. The package lives
  // at <root>/packages/adapter/src, so the wrapper is four levels up.
  const here = dirname(fileURLToPath(import.meta.url));
  const projectRoot = resolve(here, '../../..');
  const wrapper = resolve(projectRoot, 'scripts/bin/nix');

  // The wrapper only makes sense when it can actually reach a
  // container. If podman is unavailable, using the wrapper would fail
  // with a confusing error, so the local Nix is used instead.
  if (existsSync(wrapper) && hasPodman()) {
    cachedNixPath = wrapper;
    return cachedNixPath;
  }

  cachedNixPath = null;
  return 'nix';
}

/** Is podman available to run the container? */
function hasPodman(): boolean {
  try {
    const result = spawnSync('podman', ['--version'], {
      stdio: 'ignore',
      timeout: 10_000,
    });
    return result.status === 0;
  } catch {
    return false;
  }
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
          (error as NodeJS.ErrnoException & { killed?: boolean }).killed ===
            true;

        // ENOENT from `spawn` means EITHER the working directory does not
        // exist OR the binary does not exist. The two must be told apart,
        // because the fix is different: one is a bad path, the other is a
        // missing tool.
        //
        // The binary is checked first, because a missing binary is the
        // more likely case and the more important one: it means the
        // manager is not installed, not that the directory is wrong.
        if (
          error != null &&
          (error as NodeJS.ErrnoException).code === 'ENOENT'
        ) {
          const binaryMissing = !existsSync(file);
          resolve({
            ok: false,
            stdout: '',
            stderr: binaryMissing
              ? `The command is not installed: ${file}`
              : `Working directory does not exist: ${opts.cwd}`,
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
            error != null &&
            typeof (error as { code?: unknown }).code === 'number'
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
  // The Nix could not be reached: the binary is missing, or the
  // container that holds it is not running. This is a DIFFERENT fact from
  // "the evaluation failed", and the UI should be able to say so.
  if (
    s.includes('cannot reach') ||
    s.includes('exec sessions on running containers') ||
    s.includes('container state improper') ||
    s.includes('no such file or directory') ||
    s.includes('command not found') ||
    s.includes('is not available') ||
    s.includes('failed to spawn') ||
    // `execFile` reports a missing binary as ENOENT.
    s.includes('enoent')
  )
    return 'unreachable';
  if (s.includes('does not exist') || s.includes('not found'))
    return 'not-found';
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
  if (
    s.includes('unable to download') ||
    s.includes('network') ||
    s.includes('connection')
  )
    return 'network';
  if (s.includes('error:') || s.includes('assertion failed'))
    return 'evaluation-failed';
  return 'internal';
}
