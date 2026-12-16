/**
 * NixCanvas protocol types.
 *
 * These types encode a rule from the research report that is easy to violate
 * and expensive to fix later: a result is never a bare boolean. Every
 * operation reports *how it was obtained* and *how complete it is*, so the
 * UI can never render "no observation" as "healthy" (report §18.2, §22).
 */

/** Where a piece of knowledge came from. */
export type EvidenceKind =
  | 'authored' // written by the user in source
  | 'evaluated' // produced by the Nix evaluator
  | 'realised' // a store object that actually exists
  | 'observed' // read from a running host
  | 'derived'; // computed by NixCanvas from other evidence

/**
 * Completeness of a result. A result that is not `complete` must never be
 * presented as if it were.
 */
export type Completeness =
  | 'complete' // we saw everything this query covers
  | 'partial' // we saw some; the rest is unknown
  | 'unsupported' // this Nix version / project cannot answer it
  | 'error'; // the query failed

/** Freshness of an observed result. */
export type Freshness =
  | 'live' // read just now
  | 'stale' // cached from an older revision
  | 'unknown'; // we do not know when this was true

/**
 * The outcome of any adapter operation.
 *
 * `kind` distinguishes a real answer from the absence of one. `unknown` is a
 * first-class result, never an error and never a success.
 */
export type Outcome<T> =
  | {
      kind: 'known';
      value: T;
      evidence: EvidenceKind;
      completeness: 'complete' | 'partial';
      /** Source revision this answer is based on. */
      revision?: string;
      /** ISO timestamp of when this was determined. */
      observedAt?: string;
      /** Set when completeness is 'partial'. */
      unknownReason?: string;
    }
  | {
      kind: 'unknown';
      /** Why we do not know. Never empty. */
      reason: string;
      /** Optional narrower scope we do know about. */
      partial?: unknown;
      evidence: EvidenceKind;
      completeness: 'partial' | 'unsupported';
      revision?: string;
      observedAt?: string;
    }
  | {
      kind: 'error';
      /** Stable machine-readable category. */
      category: ErrorCategory;
      message: string;
      /** Backend-native detail, with secrets removed. */
      detail?: string;
      evidence: EvidenceKind;
      completeness: 'error';
      revision?: string;
      observedAt?: string;
    };

/** Stable error categories. The UI maps these to remedies. */
export type ErrorCategory =
  | 'evaluation-failed'
  | 'timeout'
  | 'cancelled'
  | 'not-found'
  | 'unsupported'
  | 'permission-denied'
  | 'network'
  | 'parse-failed'
  /** The Nix could not be reached at all: not installed, not running. */
  | 'unreachable'
  | 'internal';

/** An option value as evaluated by Nix. */
export type OptionValue =
  | { kind: 'scalar'; value: string | number | boolean | null }
  | { kind: 'list'; value: OptionValue[] }
  | { kind: 'set'; value: Record<string, OptionValue> }
  | { kind: 'opaque'; reason: string }
  | { kind: 'unset' }
  | { kind: 'unset-inherit' };

/**
 * An attribute path is ALWAYS a list of segments.
 * A segment may contain a dot: `["listen.port"]` is one key, not two.
 * (Report B-36.)
 */
export type AttrPath = string[];

/** One contribution to an option's value. */
export interface Definition {
  /** The module file that made this definition. */
  file: string;
  /** Human-readable description of the value. */
  description: string;
  /** Nix priority of this definition. */
  priority: number;
  /** The value as written, if representable. */
  value?: OptionValue;
  /** The defining option's path, when known. */
  path?: AttrPath;
}

/** One node in the module import graph. */
export interface ModuleNode {
  /** Stable dedup key, as reported by the Nix evaluator. */
  key: string;
  /** File label. May be an error-reporting label rather than a real path. */
  file: string;
  /** True when the module was disabled. */
  disabled: boolean;
  /** Keys of directly imported modules. */
  imports: string[];
}

/** A package as the inspector understands it (report §6.2). */
export interface PackageRef {
  /** Attribute path from the package set, when known. */
  attributePath?: AttrPath;
  /** Human name, e.g. "ripgrep-14.1.0". */
  name: string;
  /** Version string, when the derivation declares one. */
  version?: string;
  /** Store path, when the package is realised. */
  storePath?: string;
  /** Derivation path, when known. */
  drvPath?: string;
  /** Scope this package was found in. */
  scope: PackageScope;
  /** True when the store object exists on this machine. */
  realised: boolean;
  /** Why this package is present. */
  reason?: string;
}

/**
 * Package scopes.
 *
 * These are kept separate because there is NO single universal "installed
 * packages" list (report §6.1). A scope that could not be read is
 * reported as unsupported, never merged into another scope and never
 * presented as empty.
 */
export type PackageScope =
  | 'system-packages' // environment.systemPackages
  | 'service-package' // package chosen by an enabled service
  | 'user-packages' // per-user NixOS packages (users.users.<name>.packages)
  | 'home-manager' // Home Manager environment
  | 'profile' // an imperative profile
  | 'dev-environment' // a devShell
  | 'system-closure' // reachable from the selected generation
  | 'build-closure' // needed to build the target
  | 'historical-generation' // objects retained by older profiles
  | 'local-store' // every store object present, rooted or not
  | 'external'; // installed by another package manager

/** A realised store object. */
export interface StoreObject {
  path: string;
  /** Whether the path exists right now. */
  exists: boolean;
  /** Size in bytes, when known. */
  sizeBytes?: number;
  /** Nar size, when known. */
  narSizeBytes?: number;
}

/** A dependency edge between two store paths. */
export interface ReferenceEdge {
  from: string;
  to: string;
  /** The referencing file path, when Nix could determine it. */
  referencedBy?: string;
}

/** A generation / profile entry. */
export interface Generation {
  /** Generation number or index. */
  id: number;
  /** Profile path. */
  profile: string;
  /** Store paths selected by this generation. */
  storePaths: string[];
  /** ISO timestamp when known. */
  createdAt?: string;
}

/** Capability of the Nix in use. Detected, never assumed. */
export interface NixCapabilities {
  version: string;
  /** True when the `nix-command` experimental feature is enabled. */
  nixCommand: boolean;
  /** True when flakes are enabled. */
  flakes: boolean;
  /** True when `nix eval --json` is available. */
  jsonEval: boolean;
  /** The `--json-format` values this Nix accepts. */
  pathInfoJsonFormats: number[];
  /** True when import-from-derivation can be prohibited. */
  canProhibitIfd: boolean;
  /** True when the module import graph is exposed. */
  moduleGraph: boolean;
  /** True when `nix why-depends` is usable. */
  whyDepends: boolean;
  /** True when `nix-store --query --roots` is usable. */
  storeRoots: boolean;
  /** Raw `nix show-config` output, for diagnosis. */
  config?: string;
}

/** The result of probing the Nix in use. */
export interface CapabilityReport {
  capabilities: NixCapabilities;
  /** Warnings that did not prevent probing. */
  warnings: string[];
}

/** A job phase in the durable execution model (report §9.3). */
export type JobPhase =
  'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';

export interface Job {
  id: string;
  kind: string;
  phase: JobPhase;
  /** Plan digest this job is bound to. */
  planDigest?: string;
  /** Revision the job is based on. */
  revision?: string;
  startedAt: string;
  finishedAt?: string;
  /** Result payload when the job succeeded. */
  result?: unknown;
  error?: { category: ErrorCategory; message: string; detail?: string };
}

/** A request to inspect a project. */
export interface ProjectRef {
  /** Absolute path to the flake or configuration directory. */
  path: string;
  /** Flake attribute, e.g. "nixosConfigurations.host". */
  attribute?: string;
}

/** The API surface exposed by the server. */
export interface NixCanvasApi {
  'GET /api/health': { ok: boolean; nix: NixCapabilities | null };
  'GET /api/capabilities': CapabilityReport;
  'GET /api/project': { path: string; attribute?: string; systems: string[] };
  'GET /api/options': {
    path: AttrPath;
  };
  'GET /api/options/:path': {
    option: {
      path: AttrPath;
      description: string;
      type: string;
      readOnly: boolean;
      default?: OptionValue;
      value: OptionValue;
      definitions: Definition[];
      declarations: string[];
    };
    outcome: Outcome<unknown>;
  };
  'GET /api/modules': { graph: ModuleNode[] };
  'GET /api/packages': { packages: PackageRef[]; scopes: PackageScope[] };
  'GET /api/store': { objects: StoreObject[] };
  'GET /api/why-depends': { edges: ReferenceEdge[] };
  'GET /api/generations': { generations: Generation[] };
  'GET /api/jobs/:id': Job;
}
