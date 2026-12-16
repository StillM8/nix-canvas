/**
 * Layout and editor state.
 *
 * The report is specific about where this belongs:
 *
 *   "External UI state directory / layout.json | Positions, collapsed
 *    groups, colours, and saved views; outside the evaluated project"
 *    (§5.1)
 *
 *   "By default, keep presentation and editor metadata under the user's
 *    XDG state directory, keyed by project identity, or in separate shared
 *    storage that is not an input to the Nix project." (§5.1)
 *
 *   "Merely ignoring a layout file in the composition library is
 *    insufficient: a package using `src = self` or revision-dependent
 *    configuration can incorporate unrelated repository changes." (§5.1)
 *
 * That last sentence is the reason this matters. The layout file must not
 * live inside the project at all, because a project that copies its own
 * source (`src = self`) would fold the layout into the build.
 *
 * The project identity is derived from the project's real path, so two
 * projects never share a layout, and a project moved elsewhere gets its
 * own.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';

export interface LayoutState {
  /** The project this layout belongs to. */
  project: string;
  /** The identity used to key the layout file. */
  identity: string;
  /** Node positions, keyed by node id. */
  positions: Record<string, { x: number; y: number }>;
  /** Groups the user has collapsed. */
  collapsed: string[];
  /** Saved views. */
  views: Array<{ id: string; name: string; filter?: string }>;
  /** The schema version of this layout file. */
  version: number;
}

export interface LayoutOptions {
  /** The project root. */
  root: string;
  /**
   * Where to keep the state.
   *
   * The default is the XDG state directory, which is the report's
   * requirement.
   */
  stateDir?: string;
}

/**
 * The XDG state directory for NixCanvas.
 *
 * `XDG_STATE_HOME` if it is set, otherwise `~/.local/state`.
 */
export function defaultStateDir(): string {
  const xdg = process.env.XDG_STATE_HOME;
  if (xdg && xdg.trim() !== '') return resolve(xdg, 'nixcanvas');
  return resolve(homedir(), '.local/state/nixcanvas');
}

/**
 * Derive the identity of a project.
 *
 * The identity is derived from the project's real path, so:
 *   - two different projects never share a layout, and
 *   - a project moved to a new path gets a new layout, rather than
 *     inheriting one that was written for a different set of files.
 */
export function projectIdentity(root: string): string {
  const real = resolve(root);
  return createHash('sha256').update(real, 'utf8').digest('hex').slice(0, 16);
}

/**
 * The path of the layout file for a project.
 *
 * It is ALWAYS outside the project. That is the point: a layout file
 * inside the project could be picked up by a `src = self` package and
 * change the built system, which the report forbids.
 */
export function layoutPath(opts: LayoutOptions): string {
  const stateDir = opts.stateDir ?? defaultStateDir();
  const identity = projectIdentity(opts.root);
  return resolve(stateDir, 'projects', identity, 'layout.json');
}

/**
 * Check that the layout file is NOT inside the project.
 *
 * This is asserted rather than assumed. If someone configures a state
 * directory that is inside the project, the layout would leak into the
 * build, and the report says that must not happen silently.
 */
export function layoutIsOutsideProject(
  opts: LayoutOptions,
): { ok: true; path: string } | { ok: false; reason: string; path: string } {
  const path = layoutPath(opts);
  const project = resolve(opts.root);
  if (path === project || path.startsWith(project + '/')) {
    return {
      ok: false,
      path,
      reason:
        'The layout file would live inside the evaluated project. A ' +
        'project that copies its own source could then fold the layout ' +
        'into the build, which changes the system for a purely visual ' +
        'reason.',
    };
  }
  return { ok: true, path };
}

/** Read the layout for a project, or the default when there is none. */
export function readLayout(opts: LayoutOptions): LayoutState {
  const identity = projectIdentity(opts.root);
  const path = layoutPath(opts);

  const fallback: LayoutState = {
    project: resolve(opts.root),
    identity,
    positions: {},
    collapsed: [],
    views: [],
    version: 1,
  };

  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as LayoutState;
    if (!parsed || typeof parsed !== 'object') return fallback;
    return {
      project: parsed.project ?? fallback.project,
      identity: parsed.identity ?? identity,
      positions: parsed.positions ?? {},
      collapsed: parsed.collapsed ?? [],
      views: parsed.views ?? [],
      version: parsed.version ?? 1,
    };
  } catch {
    // No layout yet, or it is unreadable. The default is used, and the
    // project is untouched.
    return fallback;
  }
}

/**
 * Write the layout for a project.
 *
 * The write is refused if the file would land inside the project.
 */
export function writeLayout(
  opts: LayoutOptions,
  layout: LayoutState,
): { ok: true; path: string } | { ok: false; reason: string; path: string } {
  const check = layoutIsOutsideProject(opts);
  if (!check.ok) return check;

  mkdirSync(dirname(check.path), { recursive: true });
  writeFileSync(
    check.path,
    `${JSON.stringify({ ...layout, project: resolve(opts.root) }, null, 2)}\n`,
    'utf8',
  );
  return { ok: true, path: check.path };
}

/**
 * Move a node in the layout.
 *
 * This is a PURELY VISUAL action: it changes where a node is drawn, and
 * nothing else. The report is explicit: "Changing a node's position
 * within the same view is only a layout action." (§12.2)
 */
export function setNodePosition(
  opts: LayoutOptions,
  nodeId: string,
  x: number,
  y: number,
): LayoutState {
  const layout = readLayout(opts);
  layout.positions[nodeId] = { x, y };
  writeLayout(opts, layout);
  return layout;
}
