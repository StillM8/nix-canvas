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
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}`);
  }
  return (await response.json()) as T;
}

export const api = {
  health: () =>
    getJson<{ ok: boolean; nix: unknown }>('/api/health'),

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
};
