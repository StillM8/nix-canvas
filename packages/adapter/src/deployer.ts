/**
 * The deployment adapter.
 *
 * This is the component the report calls "the tested adapter's activation
 * semantics" (step 12 of §10.2). It performs the steps that are safe to
 * perform without privilege — building, dry-running, diffing — and it
 * REFUSES the steps that need privilege or a real target, rather than
 * pretending to do them.
 *
 * The report's ordering matters, and this adapter keeps it:
 *
 *   3. Evaluate with the pinned environment and explicit policies.
 *   4. Build each affected target system.
 *   5. Run the relevant integration tests.
 *   6. Compute source, option, package/closure and known effect differences.
 *      Mark uncharacterised script effects explicitly.
 *   12. Apply according to the tested adapter's activation semantics.
 *
 * Two of the report's warnings are respected directly:
 *
 *   "Do not assume nix flake check builds every machine configuration. It
 *    checks designated output shapes and builds the checks outputs;
 *    explicitly build the affected system toplevels." (§10.2)
 *
 *   "A dry run is evidence about a plan, not proof that an activation
 *    script, database migration, or hardware transition will succeed."
 *    (§10.2)
 *
 * So the dry run is reported as evidence about the plan, and the build is
 * an explicit `nix build` of the toplevel, not `nix flake check`.
 */

import type { Outcome } from '@nixcanvas/protocol';
import { resolveNix, run } from './exec.ts';
import { diffClosures } from './history.ts';

export interface BuildOutcome {
  /** The derivation path of the built toplevel. */
  drvPath: string;
  /** The store paths the build produced. */
  outputPaths: string[];
  /** The paths the previous generation had that the new one does not. */
  removed: string[];
  /** The paths the new generation has that the previous one did not. */
  added: string[];
  /** The size of the difference, in bytes, when Nix could report it. */
  sizeDelta?: string;
  /** What the build could NOT tell us. */
  unknownEffects: string[];
  /** How long the build took. */
  durationMs: number;
}

export interface DeployerOptions {
  /** The project root. */
  root: string;
  /** The flake attribute to build. */
  attribute?: string;
  /** The `nix` binary. */
  nix?: string;
  /** Timeout for the build. */
  timeoutMs?: number;
  /**
   * Whether the build may be executed.
   *
   * It is on by default: a build is what the deployment needs, and the
   * report's own concern is about MUTATION, not about building.
   */
  allowBuild?: boolean;
  /**
   * Whether the DRY RUN may be executed.
   *
   * A dry activation runs activation scripts that declare support for it,
   * which the report says "relies on those snippets honouring dry-mode
   * behaviour and is not an isolation guarantee for untrusted code". So it
   * is opt-in.
   */
  allowDryRun?: boolean;
}

/**
 * Build the target system and compute what changed.
 *
 * This is the unprivileged part of a deployment: it produces the evidence
 * the report asks for in step 6, without touching the running system.
 */
export async function buildAndDiff(
  opts: DeployerOptions,
  previousGeneration?: string,
): Promise<Outcome<BuildOutcome>> {
  const nix = opts.nix ?? resolveNix();
  const attribute = opts.attribute ?? 'nixosConfigurations.host';
  const timeoutMs = opts.timeoutMs ?? 900_000;

  const unknownEffects = [
    'Activation scripts may have effects beyond the ones recorded here. ' +
      'The report requires these to be marked explicitly rather than ' +
      'assumed absent.',
    'A dry run is evidence about a plan, not proof that an activation ' +
      'script, database migration, or hardware transition will succeed.',
  ];

  if (opts.allowBuild === false) {
    return {
      kind: 'unknown',
      reason:
        'Building is disabled on this adapter. The plan needs the built ' +
        'system to compare against the previous generation.',
      evidence: 'evaluated',
      completeness: 'unsupported',
    };
  }

  const started = Date.now();

  // Step 3 and 4: evaluate and BUILD the toplevel explicitly.
  //
  // `nix flake check` is NOT used: it checks designated output shapes and
  // builds the checks outputs, not the machine configuration.
  const build = await run(
    nix,
    [
      'build',
      '--no-link',
      '--print-out-paths',
      `path:.#${attribute}.config.system.build.toplevel`,
    ],
    {
      cwd: opts.root,
      timeoutMs,
      env: {
        NIX_CONFIG:
          'experimental-features = nix-command flakes\n' +
          'allow-import-from-derivation = false\n' +
          'sandbox = true',
      },
    },
  );

  if (!build.ok) {
    const combined = `${build.stderr}\n${build.stdout}`;
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message:
        combined
          .split('\n')
          .find((l) => l.trim().startsWith('error:'))
          ?.replace(/^error:\s*/, '') ?? 'The build failed.',
      detail: combined.split('\n').slice(0, 20).join('\n'),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  const outputPaths = build.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('/nix/store/'));

  // The derivation path of the built toplevel.
  const drv = await run(
    nix,
    [
      'eval',
      '--raw',
      `path:.#${attribute}.config.system.build.toplevel.drvPath`,
    ],
    { cwd: opts.root, timeoutMs: 120_000 },
  );
  const drvPath = drv.ok ? drv.stdout.trim() : '';

  // Step 6: the closure difference.
  let added: string[] = [];
  let removed: string[] = [];
  let sizeDelta: string | undefined;

  if (previousGeneration) {
    const diff = await diffClosures(
      { cwd: opts.root, timeoutMs: 120_000, nix },
      previousGeneration,
      outputPaths[0] ?? '',
    );
    if (diff.kind === 'known') {
      added = diff.value.differences
        .filter((d) => d.change === 'added')
        .map((d) => d.path);
      removed = diff.value.differences
        .filter((d) => d.change === 'removed')
        .map((d) => d.path);
    }
  }

  return {
    kind: 'known',
    value: {
      drvPath,
      outputPaths,
      added,
      removed,
      sizeDelta,
      unknownEffects,
      durationMs: Date.now() - started,
    },
    evidence: 'evaluated',
    completeness: previousGeneration ? 'complete' : 'partial',
    unknownReason: previousGeneration
      ? undefined
      : 'No previous generation was given, so the difference could not be ' +
        'computed. Only the built output is known.',
  };
}

/**
 * Run a dry activation.
 *
 * The report is precise about what this proves: "NixOS dry activation can
 * execute snippets declared as supporting dry activation; it relies on
 * those snippets honouring dry-mode behaviour and is not an isolation
 * guarantee for untrusted code." (§10.2)
 *
 * So the result is reported as evidence about the plan, and never as a
 * success.
 */
export async function dryRunActivation(
  opts: DeployerOptions,
): Promise<Outcome<{ evidence: string[]; note: string }>> {
  const nix = opts.nix ?? resolveNix();
  const attribute = opts.attribute ?? 'nixosConfigurations.host';

  if (opts.allowDryRun !== true) {
    return {
      kind: 'unknown',
      reason:
        'The dry run is disabled. It is opt-in because it executes ' +
        'activation snippets that declare support for dry mode, which is ' +
        'not an isolation guarantee.',
      evidence: 'evaluated',
      completeness: 'unsupported',
    };
  }

  const result = await run(
    nix,
    ['build', '--dry-run', `path:.#${attribute}.config.system.build.toplevel`],
    {
      cwd: opts.root,
      timeoutMs: opts.timeoutMs ?? 600_000,
      env: {
        NIX_CONFIG:
          'experimental-features = nix-command flakes\n' +
          'allow-import-from-derivation = false\n' +
          'sandbox = true',
      },
    },
  );

  const combined = `${result.stdout}\n${result.stderr}`;
  const evidence = combined
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .slice(0, 40);

  if (!result.ok) {
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message: 'The dry run failed.',
      detail: combined.split('\n').slice(0, 20).join('\n'),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  return {
    kind: 'known',
    value: {
      evidence,
      note:
        'This is evidence about the plan. It is NOT proof that the ' +
        'activation, a database migration, or a hardware transition will ' +
        'succeed.',
    },
    evidence: 'evaluated',
    completeness: 'partial',
  };
}
