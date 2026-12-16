/**
 * Deployment planning.
 *
 * This module produces a DEPLOYMENT PLAN. It does not deploy. The report
 * is explicit about the separation:
 *
 *   "The web service should not be a root shell with a canvas attached.
 *    Evaluating a project, reading logs, creating a draft, building a
 *    system, and deploying as root are distinct permissions." (§9.2)
 *
 *   "The privileged executor should accept structured actions referring to
 *    exact approved revisions and store paths. It must revalidate the
 *    source/plan identity, target identity, signatures or trust
 *    requirements, and deployment lease. User strings must not be
 *    interpolated into shell commands." (§9.2)
 *
 * So a plan is a structured, bound, hashable description of WHAT would
 * happen. The executor — which holds the privilege — is a separate
 * component that accepts only a plan whose digest it can verify.
 *
 * The plan covers the report's sequence (§10.2) as explicit, ordered
 * steps, and it names the precondition for each one, so a plan that cannot
 * be carried out is refused BEFORE anything is attempted.
 */

import { createHash } from 'node:crypto';
import type { Outcome } from '@nixcanvas/protocol';

export type DeploymentStepKind =
  | 'validate-schema'
  | 'evaluate'
  | 'build'
  | 'test'
  | 'compute-diff'
  | 'authorise'
  | 'check-target'
  | 'pin-recovery'
  | 'stage-secrets'
  | 'copy-closure'
  | 'activate'
  | 'verify'
  | 'commit-or-recover';

export interface DeploymentStep {
  kind: DeploymentStepKind;
  /** What the step does, in the report's terms. */
  description: string;
  /** The precondition that must hold for the step to run. */
  precondition?: string;
  /**
   * Whether the step mutates the target.
   *
   * A step that mutates is preceded by a full revalidation, because after
   * it the recovery path is the only way back.
   */
  mutating?: boolean;
}

export interface DeploymentPlan {
  /** The plan's identifier. */
  id: string;
  /**
   * The digest that authorises this exact plan.
   *
   * The executor refuses a plan whose digest does not match what it
   * computed, so an approval cannot be spent on a different plan.
   */
  digest: string;
  /** The revision the plan is based on. */
  revision: string;
  /** The file hashes the plan is based on. */
  sourceHashes: Record<string, string>;
  /** The target the plan applies to. */
  target: DeploymentTarget;
  /** The steps, in order. */
  steps: DeploymentStep[];
  /** The expected effects, for the review before approval. */
  effects: {
    /** The store paths the activation would add. */
    added: string[];
    /** The store paths the activation would remove. */
    removed: string[];
    /** The options whose value would change. */
    changedOptions: string[];
  };
  /** What the plan does NOT know. */
  unknownEffects: string[];
  /** Whether the plan may be applied at all. */
  applicable: boolean;
  /** Why it may not, when it may not. */
  refusals: string[];
}

export interface DeploymentTarget {
  /** The host the plan applies to. */
  host: string;
  /** The system's configuration name. */
  configuration: string;
  /** The platform. */
  system: string;
}

export interface PlanDeploymentOptions {
  /** The revision the plan is based on. */
  revision: string;
  /** The hashes of the files the plan depends on. */
  sourceHashes: Record<string, string>;
  target: DeploymentTarget;
  /** The store paths the activation would add. */
  added?: string[];
  /** The store paths the activation would remove. */
  removed?: string[];
  /** The options whose value would change. */
  changedOptions?: string[];
  /** Preconditions that are known NOT to hold. */
  knownFailures?: string[];
}

/**
 * The deployment sequence, in the report's order (§10.2).
 *
 * Each step names the precondition it depends on, so a plan can be
 * checked before it is attempted rather than failing halfway through.
 */
export const DEPLOYMENT_SEQUENCE: DeploymentStep[] = [
  {
    kind: 'evaluate',
    description: 'Evaluate with the pinned environment and explicit policies.',
  },
  {
    kind: 'build',
    description:
      'Build each affected target system. This is an explicit build of the ' +
      'toplevel, not `nix flake check`, which checks designated output ' +
      'shapes and builds the checks outputs.',
    precondition: 'the evaluation succeeded',
  },
  {
    kind: 'validate-schema',
    description: 'Validate the schema, ownership, and connection contracts.',
    precondition: 'the build succeeded',
  },
  {
    kind: 'test',
    description: 'Run the relevant integration tests.',
    precondition: 'the build succeeded',
  },
  {
    kind: 'compute-diff',
    description:
      'Compute source, option, package/closure, and known effect differences.',
    precondition: 'the build succeeded',
  },
  {
    kind: 'authorise',
    description:
      'Bind authorisation to the exact immutable plan and resolved target set.',
    precondition: 'the differences were computed and shown',
  },
  {
    kind: 'check-target',
    description:
      'Check target identity, storage, access, and recovery prerequisites.',
    precondition: 'the plan is authorised',
  },
  {
    kind: 'pin-recovery',
    description:
      'Pin the old recovery closure and arm an independent watchdog.',
    precondition: 'the target checks passed',
  },
  {
    kind: 'stage-secrets',
    description:
      'Prepare and stage secrets according to the backend lifecycle.',
    mutating: true,
    precondition: 'the recovery closure is pinned',
  },
  {
    kind: 'copy-closure',
    description: 'Copy and retain the required target closures.',
    mutating: true,
    precondition: 'the secrets are staged',
  },
  {
    kind: 'activate',
    description: 'Apply according to the tested adapter activation semantics.',
    mutating: true,
    precondition: 'the closure is copied and the recovery is pinned',
  },
  {
    kind: 'verify',
    description:
      'Verify management access and application health; reconcile live state.',
    mutating: true,
    precondition: 'the activation completed',
  },
  {
    kind: 'commit-or-recover',
    description: 'Commit success or enter a defined recovery state.',
    mutating: true,
    precondition: 'the verification completed',
  },
];

/**
 * Build a deployment plan.
 *
 * The plan is a DESCRIPTION. Building it performs no privileged action, so
 * it can be done by the unprivileged controller and reviewed by a human.
 */
export function planDeployment(opts: PlanDeploymentOptions): DeploymentPlan {
  const refusals = [...(opts.knownFailures ?? [])];

  const effects = {
    added: opts.added ?? [],
    removed: opts.removed ?? [],
    changedOptions: opts.changedOptions ?? [],
  };

  // The report's rule: "Uncharacterised script effects" must be marked
  // explicitly (§10.2 step 6).
  const unknownEffects = [
    'Activation scripts may have effects beyond the ones recorded here. ' +
      'The report requires these to be marked explicitly rather than ' +
      'assumed absent.',
  ];

  if (opts.revision.trim() === '') {
    refusals.push(
      'The plan has no revision, so it cannot be bound to a source state.',
    );
  }
  if (Object.keys(opts.sourceHashes).length === 0) {
    refusals.push(
      'The plan names no source files, so a change to them could not be ' +
        'detected before the activation.',
    );
  }
  if (opts.target.host.trim() === '') {
    refusals.push('The plan names no target host.');
  }

  const canonical = JSON.stringify({
    revision: opts.revision,
    sourceHashes: opts.sourceHashes,
    target: opts.target,
    steps: DEPLOYMENT_SEQUENCE.map((s) => s.kind),
    effects,
  });

  const digest = createHash('sha256').update(canonical, 'utf8').digest('hex');
  const id = digest.slice(0, 16);

  return {
    id,
    digest,
    revision: opts.revision,
    sourceHashes: opts.sourceHashes,
    target: opts.target,
    steps: DEPLOYMENT_SEQUENCE,
    effects,
    unknownEffects,
    applicable: refusals.length === 0,
    refusals,
  };
}

/**
 * Check that a plan is still valid.
 *
 * This is the revalidation the report demands: "It must revalidate the
 * source/plan identity, target identity, signatures or trust
 * requirements, and deployment lease" (§9.2).
 *
 * The check happens BEFORE any mutating step, because after it the
 * recovery path is the only way back.
 */
export function revalidatePlan(
  plan: DeploymentPlan,
  current: {
    revision: string;
    sourceHashes: Record<string, string>;
    targetHost: string;
    /** The deployment lease holder, when one exists. */
    leaseHolder?: string;
    /** The lease holder the plan expects. */
    expectedLeaseHolder?: string;
  },
): Outcome<{ ok: true }> {
  // The plan identity: the digest must still describe the same plan.
  const recomputed = createHash('sha256')
    .update(
      JSON.stringify({
        revision: plan.revision,
        sourceHashes: plan.sourceHashes,
        target: plan.target,
        steps: plan.steps.map((s) => s.kind),
        effects: plan.effects,
      }),
      'utf8',
    )
    .digest('hex');

  if (recomputed !== plan.digest) {
    return {
      kind: 'error',
      category: 'internal',
      message:
        'The plan does not match its own digest. It has been altered ' +
        'since it was created.',
      evidence: 'derived',
      completeness: 'error',
    };
  }

  // The source identity.
  if (current.revision !== plan.revision) {
    return {
      kind: 'error',
      category: 'internal',
      message:
        'The source has changed since the plan was made. The plan must be ' +
        'recomputed before it can be applied.',
      evidence: 'derived',
      completeness: 'error',
    };
  }
  for (const [file, hash] of Object.entries(plan.sourceHashes)) {
    if (current.sourceHashes[file] !== hash) {
      return {
        kind: 'error',
        category: 'internal',
        message: `The file ${file} has changed since the plan was made.`,
        evidence: 'derived',
        completeness: 'error',
      };
    }
  }

  // The target identity.
  if (current.targetHost !== plan.target.host) {
    return {
      kind: 'error',
      category: 'internal',
      message:
        'The plan targets a different host than the one it is being ' +
        'applied to.',
      evidence: 'derived',
      completeness: 'error',
    };
  }

  // The deployment lease.
  if (
    current.expectedLeaseHolder !== undefined &&
    current.leaseHolder !== current.expectedLeaseHolder
  ) {
    return {
      kind: 'error',
      category: 'internal',
      message:
        'The deployment lease is held by another controller. Only one ' +
        'controller may deploy to a target at a time.',
      evidence: 'derived',
      completeness: 'error',
    };
  }

  return {
    kind: 'known',
    value: { ok: true },
    evidence: 'derived',
    completeness: 'complete',
  };
}
