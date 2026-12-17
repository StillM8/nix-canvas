/**
 * Typed client for the NixCanvas API.
 *
 * The client mirrors the server's discipline: it never invents data. If the
 * server says "unknown", the UI shows an explicit unknown state — it does
 * not fall back to an empty list that reads like "nothing is configured".
 */

import type {
  AttrPath,
  CapabilityReport,
  Definition,
  Generation,
  Job,
  ModuleNode,
  OptionValue,
  Outcome,
  PackageRef,
  PackageScope,
  ProjectRef,
} from '@nixcanvas/protocol';

/**
 * The kind of value an option holds, as the EDITOR understands it.
 *
 * The editor's kinds are its own, not Nix's: the editor may only write
 * what it can write correctly.
 */
export type EditKind =
  'string' | 'int' | 'bool' | 'list-of-int' | 'list-of-string';

export interface OptionDetail {
  path: AttrPath;
  description: string;
  type: string;
  readOnly: boolean;
  default?: OptionValue;
  value: OptionValue;
  definitions: Definition[];
  declarations: string[];
}

export interface ProjectInfo extends ProjectRef {
  systems: string[];
  /** The file the editor may change, when there is one. */
  editableFile?: string | null;
}

/**
 * The controller token.
 *
 * The server requires one on every request. The browser reads it from the
 * same-origin token endpoint, so the user never has to paste it.
 */
let cachedToken: string | null = null;
let tokenPromise: Promise<string | null> | null = null;

/**
 * Read the controller token.
 *
 * The PROMISE is memoised, not the value. The page fires a dozen
 * requests at once, and each of them needs the token; if they each
 * fetched it separately, the ones that lost the race would send no token
 * and be refused with a 401.
 *
 * A failed fetch is NOT cached, so a later request can try again.
 */
async function controllerToken(): Promise<string | null> {
  if (cachedToken !== null) return cachedToken;
  if (tokenPromise !== null) return tokenPromise;

  tokenPromise = (async () => {
    try {
      const response = await fetch('/api/token');
      if (!response.ok) return null;
      const body = (await response.json()) as { token?: string };
      cachedToken = body.token ?? null;
      return cachedToken;
    } catch {
      return null;
    } finally {
      // The promise is released either way, so a transient failure does
      // not disable the token for the rest of the session.
      tokenPromise = null;
    }
  })();

  return tokenPromise;
}

/** Fetch with the controller token attached. */
async function fetchWithToken(
  url: string,
  init?: RequestInit,
): Promise<Response> {
  const token = await controllerToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set('x-nixcanvas-token', token);
  return fetch(url, { ...init, headers });
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetchWithToken(url);
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  return (await response.json()) as T;
}

export const api = {
  health: () => getJson<{ ok: boolean; nix: unknown }>('/api/health'),

  capabilities: () => getJson<CapabilityReport>('/api/capabilities'),

  project: () =>
    getJson<ProjectInfo & { outcome: Outcome<{ systems: string[] }> }>(
      '/api/project',
    ),

  modules: () =>
    getJson<{ graph: ModuleNode[]; outcome: Outcome<ModuleNode[]> }>(
      '/api/modules',
    ),

  packages: () =>
    getJson<{
      packages: PackageRef[];
      scopes: PackageScope[];
      outcome: Outcome<{ packages: PackageRef[]; scopes: PackageScope[] }>;
    }>('/api/packages'),

  generations: () =>
    getJson<{ generations: Generation[]; outcome: Outcome<Generation[]> }>(
      '/api/generations',
    ),

  /** Fetch one option. The path is a JSON array of segments so a segment
   *  containing a dot survives the round trip intact. */
  option: (path: AttrPath) =>
    getJson<{ option: OptionDetail | null; outcome: Outcome<OptionDetail> }>(
      `/api/options/${encodeURIComponent(JSON.stringify(path))}`,
    ),

  job: (id: string) => getJson<Job>(`/api/jobs/${encodeURIComponent(id)}`),

  /** The network view: the declared interfaces, listeners and policies. */
  network: () =>
    getJson<{
      outcome: { kind: string; reason?: string; message?: string };
      interfaces: Array<{
        name: string;
        addresses: string[];
        mtu?: number;
        up?: boolean;
      }>;
      listeners: Array<{
        service: string;
        protocol: string;
        port?: number;
        address?: string;
      }>;
      policies: Array<{
        option: string;
        allowedTcpPorts: number[];
        allowedUdpPorts: number[];
        enabled: boolean;
      }>;
      limits: string[];
    }>('/api/network'),

  /** The security view: the declared identities, grants and references. */
  security: () =>
    getJson<{
      outcome: { kind: string; reason?: string; message?: string };
      identities: Array<{
        name: string;
        groups: string[];
        isNormalUser: boolean;
        hasPassword: boolean;
        shell?: string;
        isAdmin: boolean;
      }>;
      grants: Array<{ option: string; value: string; allows: string }>;
      secrets: Array<{
        path: string;
        option: string;
        owner?: string;
        mode?: string;
        valueRead: false;
      }>;
      limits: string[];
    }>('/api/security'),

  /** The storage view: the declared volumes and devices. */
  storage: () =>
    getJson<{
      outcome: { kind: string; reason?: string; message?: string };
      volumes: Array<{
        mountPoint: string;
        device?: string;
        fsType?: string;
        enable?: boolean;
        readOnly?: boolean;
      }>;
      devices: Array<{
        path: string;
        type?: string;
        size?: string;
        fsType?: string;
      }>;
      dataDirs: string[];
      limits: string[];
    }>('/api/storage'),

  /**
   * The external installations scope.
   *
   * These are installed by OTHER managers, so the scope says where an
   * edit to each would belong rather than offering to edit them.
   */
  external: () =>
    getJson<{
      outcome: Outcome<unknown>;
      managers: Array<{
        kind: 'oci' | 'flatpak' | 'npm' | 'pip' | 'cargo' | 'gem';
        command: string;
        available: boolean;
        packages: PackageRef[];
        editBelongs: string;
        reason?: string;
      }>;
    }>('/api/external'),

  /**
   * The options the editor MAY write, derived from the project.
   *
   * An option the editor cannot write is listed with the reason, so the
   * boundary of the managed subset is visible rather than implied.
   */
  editableOptions: () =>
    getJson<{
      outcome: Outcome<unknown>;
      options: Array<{
        path: string[];
        type: string;
        description: string;
        editable: boolean;
        kind?: string;
        reason?: string;
        declaredIn: string[];
        readOnly: boolean;
      }>;
    }>('/api/options-editable'),

  /**
   * One option, by path.
   *
   * The path is an array of SEGMENTS, because a segment may contain a
   * dot (report B-36).
   */
  command: (segments: string[]) =>
    getJson<{
      outcome: Outcome<{
        path: string[];
        description: string;
        type: string;
        value: string;
        defaultValue?: string;
        declarations: string[];
        definedBy: string[];
      }>;
    }>(`/api/command/${encodeURIComponent(JSON.stringify(segments))}`),

  /** What could the next segment be? */
  complete: (segments: string[]) =>
    getJson<{
      outcome: Outcome<{ completions: string[]; from: number }>;
    }>(`/api/complete/${encodeURIComponent(JSON.stringify(segments))}`),

  /**
   * The referrer chains to a path.
   *
   * nix-tree's `w`: which paths in the closure reference this one, and
   * the chain from the root down to it.
   */
  referrers: (opts: { root: string; dependency: string; maxChains?: number }) =>
    postJson<{
      outcome: Outcome<{
        chains: Array<{ steps: string[]; length: number }>;
        edges: number;
        truncated: boolean;
      }>;
    }>('/api/referrers', opts),

  /** The layout: where nodes are drawn. Purely visual. */
  layout: () =>
    getJson<{
      layout: {
        project: string;
        identity: string;
        positions: Record<string, { x: number; y: number }>;
        collapsed: string[];
        views: Array<{ id: string; name: string; filter?: string }>;
        version: number;
      };
      storable: boolean;
      reason?: string;
    }>('/api/layout'),

  /**
   * Save the layout positions.
   *
   * This is a PURELY VISUAL action: it records where the nodes are
   * drawn. The layout lives outside the evaluated project, so moving a
   * node cannot change the built system (report §5.1, B-33).
   */
  setNodePositions: (positions: Record<string, { x: number; y: number }>) =>
    postJson<{ layout: unknown }>('/api/layout/positions', { positions }),

  /** Clear the saved positions, so the automatic layout is used again. */
  clearPositions: () =>
    postJson<{ layout: unknown }>('/api/layout/positions', { positions: {} }),

  /** The fleet view: the machines the flake declares. */
  fleet: () =>
    getJson<{
      outcome: { kind: string; reason?: string; message?: string };
      machines: Array<{
        attribute: string;
        name?: string;
        system?: string;
        roles: string[];
        tags: string[];
      }>;
      roles: string[];
      tags: string[];
      limits: string[];
    }>('/api/fleet'),

  /** The change and history view: source history, working tree, rollout. */
  history: () =>
    getJson<{
      history: {
        kind: string;
        value?: Array<{
          hash: string;
          shortHash: string;
          author: string;
          date: string;
          subject: string;
        }>;
        reason?: string;
      };
      tree: {
        kind: string;
        value?: {
          dirty: boolean;
          changes: Array<{ path: string; status: string }>;
          revision?: string;
        };
        reason?: string;
      };
      jobs: Array<{
        id: string;
        kind: string;
        phase: string;
        startedAt: string;
        finishedAt?: string;
      }>;
    }>('/api/history'),

  /** The build view: the derivation graph of the system's toplevel. */
  build: () =>
    getJson<{
      outcome: {
        kind: string;
        reason?: string;
        message?: string;
      };
      nodes: Array<{
        drvPath: string;
        outputs: string[];
        outputPaths: string[];
        inputDrvs: string[];
        name?: string;
        version?: string;
      }>;
      formatVersion?: number;
    }>('/api/build'),

  /** The runtime view: the host's systemd state. */
  runtime: (units?: string[]) =>
    getJson<{
      observation: {
        kind: string;
        freshness: string;
        scope: string;
        observedAt: string;
        reason?: string;
        message?: string;
        warnings?: string[];
        units?: Array<{
          unit: string;
          activeState: string;
          subState: string;
          loadState?: string;
          unitFileState?: string;
          description?: string;
        }>;
      };
      services: Array<{
        unit: string;
        activation: string;
        running: boolean;
        enabled?: boolean;
        healthChecked: boolean;
        healthReason?: string;
      }>;
    }>(
      `/api/runtime${units && units.length > 0 ? `?units=${encodeURIComponent(units.join(','))}` : ''}`,
    ),

  /** The store view: the current generation and the whole local store. */
  store: () =>
    getJson<{
      generation: Outcome<unknown>;
      objects: Array<{ path: string; exists: boolean }>;
      outcome: Outcome<unknown>;
    }>('/api/store'),

  /** The current hash of a file, used to plan an edit against it. */
  fileHash: (file: string) =>
    getJson<{ file: string; hash: string }>(
      `/api/file-hash?file=${encodeURIComponent(file)}`,
    ),

  /**
   * Plan a set of changes. Planning never writes.
   */
  plan: (edits: PlannedEdit[]) => postJson<ChangePlan>('/api/plan', { edits }),

  /**
   * Apply a plan by its digest.
   *
   * The digest, not the content, is what is authorised — so an approval
   * granted for one change cannot be spent on another.
   */
  apply: (digest: string) =>
    postJson<{ kind: string; files: string[]; planId: string }>('/api/apply', {
      digest,
    }),
};

/** One requested change. */
export interface PlannedEdit {
  file: string;
  path: string[];
  value: EditValue;
  expectedHash: string;
}

/** A value that can be written into a Nix file. */
export type EditValue =
  | { kind: 'string'; value: string }
  | { kind: 'int'; value: number }
  | { kind: 'float'; value: number }
  | { kind: 'bool'; value: boolean }
  | { kind: 'null' }
  | { kind: 'list'; value: EditValue[] }
  | { kind: 'attrset'; value: Record<string, EditValue> };

export interface ChangePlan {
  id: string;
  digest: string;
  revisions: Array<{ file: string; hash: string }>;
  changes: Array<{
    file: string;
    path: string[];
    summary: string;
    diff: string[];
    content?: string;
    hash?: string;
    rejection?: { category: string; reason: string; detail?: string };
  }>;
  applicable: boolean;
  warnings: string[];
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetchWithToken(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json()) as T & {
    kind?: string;
    message?: string;
  };
  if (!response.ok) {
    throw new Error(
      parsed.message ?? `${response.status} ${response.statusText}`,
    );
  }
  return parsed;
}
