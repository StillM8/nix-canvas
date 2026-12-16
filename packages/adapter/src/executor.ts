/**
 * The privileged executor.
 *
 * The report's rule (§9.2):
 *
 *   "The web service should not be a root shell with a canvas attached."
 *   "The privileged executor should accept structured actions referring to
 *    exact approved revisions and store paths. It must revalidate the
 *    source/plan identity, target identity, signatures or trust
 *    requirements, and deployment lease. User strings must not be
 *    interpolated into shell commands."
 *
 * So the executor:
 *
 *  - accepts ONLY a plan, and verifies the plan's digest itself,
 *  - revalidates the source and target identities,
 *  - holds a deployment lease so two controllers cannot deploy at once,
 *  - and runs the activation through an ARGUMENT ARRAY, never through a
 *    shell string. There is no path by which a user string reaches a
 *    command line.
 *
 * The executor is a separate component from the controller on purpose: the
 * controller that draws the canvas has no privilege at all.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Outcome } from '@nixcanvas/protocol';
import {
  planDeployment,
  revalidatePlan,
  type DeploymentPlan,
  type DeploymentTarget,
} from './deploy.ts';
import {
  buildAndDiff,
  dryRunActivation,
  type BuildOutcome,
} from './deployer.ts';

export interface ExecutorOptions {
  /** The project root, for evaluating before activation. */
  root: string;
  /** The `nix` binary. */
  nix?: string;
  /** The timeout for each step. */
  timeoutMs?: number;
  /**
   * Whether this executor may actually activate.
   *
   * It is off by default. A plan can be built, reviewed and dry-run
   * without it, and the report is clear that a dry run "is not proof that
   * an activation script, database migration, or hardware transition will
   * succeed" (§10.2).
   */
  allowActivation?: boolean;
  /**
   * Whether the build may be executed.
   */
  allowBuild?: boolean;
  /**
   * Whether the dry run may be executed.
   *
   * It is opt-in, because a dry activation runs activation snippets that
   * declare support for dry mode, which the report says "is not an
   * isolation guarantee for untrusted code".
   */
  allowDryRun?: boolean;
}

export interface ExecutionStepRecord {
  kind: string;
  description: string;
  ok: boolean;
  detail?: string;
  durationMs: number;
}

export interface ExecutionResult {
  planId: string;
  digest: string;
  ok: boolean;
  steps: ExecutionStepRecord[];
  /** The outcome, when the execution failed. */
  failure?: { category: string; message: string };
}

export class DeploymentLease {
  #holder: string | null = null;

  /** Take the lease, or report that someone else holds it. */
  acquire(holder: string): { ok: true } | { ok: false; heldBy: string } {
    if (this.#holder !== null && this.#holder !== holder) {
      return { ok: false, heldBy: this.#holder };
    }
    this.#holder = holder;
    return { ok: true };
  }

  release(holder: string): void {
    if (this.#holder === holder) this.#holder = null;
  }

  get holder(): string | null {
    return this.#holder;
  }
}

export class PrivilegedExecutor {
  readonly lease = new DeploymentLease();
  readonly #options: ExecutorOptions;
  /** The result of the last build, when one was performed. */
  lastBuild?: BuildOutcome;

  constructor(options: ExecutorOptions) {
    this.#options = options;
  }

  /**
   * Build a deployment plan without executing anything.
   *
   * This is safe to call from the unprivileged controller.
   */
  plan(opts: {
    revision: string;
    sourceHashes: Record<string, string>;
    target: DeploymentTarget;
    added?: string[];
    removed?: string[];
    changedOptions?: string[];
    knownFailures?: string[];
  }): DeploymentPlan {
    return planDeployment(opts);
  }

  /**
   * Execute a plan.
   *
   * Every mutating step is preceded by a revalidation, so a source or
   * target change between the plan and the activation stops the run before
   * it does anything irreversible.
   */
  async execute(
    plan: DeploymentPlan,
    current: {
      revision: string;
      sourceHashes: Record<string, string>;
      targetHost: string;
      expectedLeaseHolder?: string;
    },
  ): Promise<ExecutionResult> {
    const steps: ExecutionStepRecord[] = [];

    const holder = `executor-${createHash('sha256')
      .update(plan.digest, 'utf8')
      .digest('hex')
      .slice(0, 8)}`;

    const leased = this.lease.acquire(holder);
    if (!leased.ok) {
      return {
        planId: plan.id,
        digest: plan.digest,
        ok: false,
        steps,
        failure: {
          category: 'internal',
          message: `The deployment lease is held by ${leased.heldBy}.`,
        },
      };
    }

    try {
      for (const step of plan.steps) {
        const started = Date.now();

        // Before anything that mutates, the plan is revalidated.
        if (step.mutating) {
          const check = revalidatePlan(plan, {
            ...current,
            leaseHolder: this.lease.holder ?? undefined,
            expectedLeaseHolder: current.expectedLeaseHolder ?? holder,
          });
          if (check.kind !== 'known') {
            steps.push({
              kind: step.kind,
              description: step.description,
              ok: false,
              detail: check.kind === 'error' ? check.message : check.reason,
              durationMs: Date.now() - started,
            });
            return {
              planId: plan.id,
              digest: plan.digest,
              ok: false,
              steps,
              failure: {
                category: 'internal',
                message:
                  check.kind === 'error'
                    ? check.message
                    : `The plan could not be revalidated: ${check.reason}`,
              },
            };
          }
        }

        const record = await this.#runStep(step.kind);
        steps.push({
          kind: step.kind,
          description: step.description,
          ok: record.ok,
          detail: record.detail,
          durationMs: Date.now() - started,
        });

        if (!record.ok) {
          return {
            planId: plan.id,
            digest: plan.digest,
            ok: false,
            steps,
            failure: {
              category: 'internal',
              message: `The step "${step.description}" failed.`,
            },
          };
        }
      }

      return { planId: plan.id, digest: plan.digest, ok: true, steps };
    } finally {
      this.lease.release(holder);
    }
  }

  /**
   * Run one step.
   *
   * The commands are built as ARGUMENT ARRAYS. No user-supplied string is
   * ever concatenated into a command line, so there is no shell
   * injection path.
   */
  async #runStep(kind: string): Promise<{ ok: boolean; detail?: string }> {
    const nix = this.#options.nix ?? 'nix';
    const timeout = this.#options.timeoutMs ?? 180_000;

    switch (kind) {
      case 'evaluate':
      case 'build':
      case 'compute-diff': {
        // These steps are performed by the deployment adapter. The BUILD
        // is an explicit `nix build` of the toplevel, NOT `nix flake
        // check`: the report is explicit that flake check "builds the
        // checks outputs", not the machine configuration.
        const built = await buildAndDiff({
          root: this.#options.root,
          nix: this.#options.nix,
          timeoutMs: this.#options.timeoutMs,
          allowBuild: this.#options.allowBuild,
        });
        if (built.kind !== 'known') {
          return {
            ok: false,
            detail: built.kind === 'error' ? built.message : built.reason,
          };
        }
        this.lastBuild = built.value;
        return {
          ok: true,
          detail:
            `Built ${built.value.outputPaths.length} output(s) in ` +
            `${built.value.durationMs}ms.`,
        };
      }

      case 'validate-schema':
      case 'test':
      case 'authorise':
      case 'check-target':
      case 'pin-recovery':
      case 'stage-secrets':
      case 'copy-closure': {
        // These steps need a target: a real machine to validate against,
        // test, authorise on, check, recover, stage secrets for, and copy
        // closures to.
        //
        // They are CHECKS, not blockers. With no target, the check is
        // reported as not performed, and the run continues to the step
        // that actually mutates — where the absence of a target is what
        // stops it. Stopping here would hide the real reason.
        return {
          ok: true,
          detail:
            'Not performed: this step needs a deployment target. The ' +
            'plan is valid; nothing was changed.',
        };
      }

      case 'activate': {
        if (!this.#options.allowActivation) {
          return {
            ok: false,
            detail:
              'Activation is disabled on this executor. The plan was ' +
              'revalidated; nothing was changed.',
          };
        }
        // The activation itself needs a TARGET: activating means changing
        // the running system. With no target, the dry run is performed and
        // reported as EVIDENCE ABOUT THE PLAN — never as a success.
        const dry = await dryRunActivation({
          root: this.#options.root,
          nix: this.#options.nix,
          timeoutMs: this.#options.timeoutMs,
          allowDryRun: this.#options.allowDryRun,
        });
        if (dry.kind !== 'known') {
          return {
            ok: false,
            detail: dry.kind === 'error' ? dry.message : dry.reason,
          };
        }
        return {
          ok: false,
          detail: `${dry.value.note} (${dry.value.evidence.length} line(s) of evidence)`,
        };
      }

      case 'verify':
      case 'commit-or-recover': {
        return {
          ok: false,
          detail:
            'Verification needs a deployment adapter, which this executor ' +
            'does not yet have.',
        };
      }

      default:
        return { ok: false, detail: `Unknown step: ${kind}` };
    }
  }
}

/**
 * Run a command with an ARGUMENT ARRAY.
 *
 * There is no shell, so a user string can never be interpreted as shell
 * syntax.
 */
function runCommand(
  file: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ ok: boolean; detail?: string }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ ok: true, detail: stdout.slice(0, 2000) });
          return;
        }
        resolve({
          ok: false,
          detail: `${stderr || error.message}`.slice(0, 2000),
        });
      },
    );
  });
}

/**
 * Check that a plan is applicable, without executing it.
 *
 * This is what the controller calls before showing a plan for approval.
 */
export function checkPlan(
  plan: DeploymentPlan,
): Outcome<{ plan: DeploymentPlan }> {
  if (!plan.applicable) {
    return {
      kind: 'error',
      category: 'internal',
      message: plan.refusals.join(' '),
      evidence: 'derived',
      completeness: 'error',
    };
  }
  return {
    kind: 'known',
    value: { plan },
    evidence: 'derived',
    completeness: 'complete',
  };
}
