/**
 * NixCanvas — the client application.
 *
 * Built as plain ES modules with no bundler, so it runs directly from the
 * server with nothing to build. The canvas is hand-drawn SVG rather than a
 * graph library: at this stage the graph families are small and explicit,
 * and a dependency-free implementation keeps the whole thing inspectable.
 *
 * Two rules from the report shape this file:
 *  - "A table/tree alternative to every graph" (§7.3). Both are always
 *    rendered; neither is a fallback for the other.
 *  - "A screen reader and keyboard user must have an equivalent
 *    relationships list" (§7.2). Selecting a node also lists its
 *    relationships in text.
 */

import { api, type ChangePlan, type EditKind, type EditValue } from './api.ts';
import { CanvasView, type CanvasEdge, type CanvasNode } from './canvas.ts';
import { CommandBar } from './command.ts';
import { describeQuery, matchesQuery, parseQuery } from './search.ts';
import { buildModuleGraph } from './modulegraph.ts';
import { renderChains, whyDepends } from './whydepends.ts';
import { formatFormValue, formFor, parseFormValue } from './forms.ts';

/** A machine in the fleet view. */
interface FleetMachine {
  attribute: string;
  name?: string;
  system?: string;
  roles: string[];
  tags: string[];
}
import type { ModuleNode, OptionValue, PackageRef } from '@nixcanvas/protocol';

type ViewName =
  | 'machine'
  | 'fleet'
  | 'packages'
  | 'modules'
  | 'options'
  | 'store'
  | 'network'
  | 'storage'
  | 'security'
  | 'build'
  | 'runtime'
  | 'generations'
  | 'history';

interface View {
  id: ViewName;
  label: string;
}

const VIEWS: View[] = [
  { id: 'machine', label: 'Machine' },
  { id: 'fleet', label: 'Fleet' },
  { id: 'packages', label: 'Packages' },
  { id: 'modules', label: 'Modules' },
  { id: 'options', label: 'Options' },
  { id: 'store', label: 'Store' },
  { id: 'network', label: 'Network' },
  { id: 'storage', label: 'Storage' },
  { id: 'security', label: 'Security' },
  { id: 'build', label: 'Build' },
  { id: 'runtime', label: 'Runtime' },
  { id: 'generations', label: 'Generations' },
  { id: 'history', label: 'Change' },
];

interface State {
  view: ViewName;
  filter: string;
  showGraph: boolean;
  showTable: boolean;
  selected: string | null;
  modules: ModuleNode[];
  packages: PackageRef[];
  capabilities: Awaited<ReturnType<typeof api.capabilities>> | null;
  lastOutcomeKind: string;
  moduleOutcome: unknown;
  packageOutcome: unknown;
  /** The plan awaiting review, if any. */
  pendingPlan: ChangePlan | null;
  /** What the server reports about the project. */
  projectInfo: { editableFile?: string | null } | null;
  /** The store view's data. */
  storeInfo: {
    generation?: {
      kind: string;
      value?: string;
      reason?: string;
      message?: string;
    };
    objects: Array<{ path: string; exists: boolean }>;
  } | null;
  /** The profile generations. */
  generations: Array<{
    id: number;
    profile: string;
    storePaths: string[];
    createdAt?: string;
  }>;
  generationsOutcome?: {
    kind: string;
    reason?: string;
    message?: string;
  } | null;
  /** The runtime observation. */
  /** The layout positions, keyed by node id. */
  layoutPositions: Record<string, { x: number; y: number }> | null;
  /** The rendered why-depends answer, when one has been asked for. */
  whyResult: string | null;
  /**
   * The values of the options that have been read.
   *
   * Reading all 12,936 would be far too slow, so the values are read on
   * demand and cached. The table shows what it has.
   */
  optionValues: Record<string, string>;
  /**
   * The declared type of an option, when it is known.
   *
   * The editor's FORM follows the type, so it has to be able to look one
   * up.
   */
  editableTypeOf(segments: string[]): string | undefined;
  editableOptions: Array<{
    path: string[];
    type: string;
    description: string;
    editable: boolean;
    kind?: string;
    reason?: string;
  }> | null;
  externalInfo: {
    managers: Array<{
      kind: string;
      command: string;
      available: boolean;
      packages: PackageRef[];
      editBelongs: string;
      reason?: string;
    }>;
  } | null;
  fleetInfo: {
    limits: string[];
    machines: Array<{
      attribute: string;
      name?: string;
      system?: string;
      roles: string[];
      tags: string[];
    }>;
    roles: string[];
    tags: string[];
  } | null;
  historyInfo: {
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
  } | null;
  securityInfo: {
    limits: string[];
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
  } | null;
  networkInfo: {
    limits: string[];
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
  } | null;
  storageInfo: {
    limits: string[];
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
  } | null;
  buildInfo: {
    outcome: { kind: string; reason?: string; message?: string };
    nodes: Array<{
      drvPath: string;
      outputs: string[];
      outputPaths: string[];
      inputDrvs: string[];
      name?: string;
      version?: string;
    }>;
    formatVersion?: number;
  } | null;
  runtimeInfo: {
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
  } | null;
  /** The file the current edit applies to, and its current hash. */
  editTarget: { file: string; hash: string } | null;
}

const state: State = {
  editableTypeOf(segments: string[]): string | undefined {
    // The segments are compared one by one, so a segment containing a
    // dot stays ONE key (report B-36).
    for (const option of this.editableOptions ?? []) {
      if (option.path.length !== segments.length) continue;
      let same = true;
      for (let i = 0; i < segments.length; i += 1) {
        if (option.path[i] !== segments[i]) {
          same = false;
          break;
        }
      }
      if (same) return option.type;
    }
    return undefined;
  },
  view: 'machine',
  filter: '',
  showGraph: true,
  showTable: true,
  selected: null,
  modules: [],
  packages: [],
  capabilities: null,
  lastOutcomeKind: 'unknown',
  moduleOutcome: null,
  packageOutcome: null,
  pendingPlan: null,
  editTarget: null,
  projectInfo: null,
  storeInfo: null,
  generations: [],
  generationsOutcome: null,
  runtimeInfo: null,
  buildInfo: null,
  networkInfo: null,
  storageInfo: null,
  securityInfo: null,
  historyInfo: null,
  fleetInfo: null,
  externalInfo: null,
  editableOptions: null,
  optionValues: {},
  layoutPositions: null,
  whyResult: null,
};

const $ = <T extends HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const main = $<HTMLElement>('main');
const statusDot = document.querySelector('.status-dot') as HTMLElement;
const statusText = $<HTMLElement>('status-text');
const countEl = $<HTMLElement>('count');
const evidenceNote = $<HTMLElement>('evidence-note');
const inspector = $<HTMLElement>('inspector');
// The `hidden` attribute is overridden by the inspector's `display:flex`,
// so the closed state is enforced in CSS AND by removing the node from the
// accessibility tree.
inspector.setAttribute('aria-hidden', 'true');
const inspectorTitle = $<HTMLElement>('inspector-title');
const inspectorBody = $<HTMLElement>('inspector-body');

/** Escape text for safe insertion into HTML. */
function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Render an OptionValue as readable text. */
function renderValue(value: OptionValue | undefined): string {
  if (!value) return '(none)';
  switch (value.kind) {
    case 'scalar':
      return value.value === null ? 'null' : String(value.value);
    case 'list':
      return `[ ${value.value.map(renderValue).join(', ')} ]`;
    case 'set': {
      const entries = Object.entries(value.value);
      if (entries.length === 0) return '{ }';
      return `{ ${entries.map(([k, v]) => `${k} = ${renderValue(v)}`).join(', ')} }`;
    }
    case 'opaque':
      return `⟨opaque: ${value.reason}⟩`;
    case 'unset':
      return '⟨unset⟩';
    case 'unset-inherit':
      return '⟨unset, inherited⟩';
  }
}

/** Truncate a long string for a table cell. */
function truncate(text: string, max = 90): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function setStatus(
  stateName: 'ok' | 'warn' | 'error' | 'unknown',
  text: string,
): void {
  statusDot.dataset.state = stateName;
  statusText.textContent = text;
}

/**
 * Match a row against the filter.
 *
 * The filter speaks MyNixOS's operator syntax: `^` for a prefix, `$`
 * for a suffix, `=` for exact, `~` for fuzzy, `!` to negate, a space to
 * AND, and `|` to OR. A plain word still matches a substring, so the
 * simple case does not change.
 */
function matchesFilter(...fields: unknown[]): boolean {
  const query = parseQuery(state.filter);
  if (query.empty) return true;
  return matchesQuery(query, ...fields.map((f) => String(f ?? '')));
}

/**
 * A description of what the filter is doing.
 *
 * It is shown under the filter, because a result the user does not
 * understand is worse than no result at all.
 */
function filterDescription(): string {
  const query = parseQuery(state.filter);
  const what = describeQuery(query);
  return what === '' ? '' : `matching ${what}`;
}

// ---------------------------------------------------------------- machine

interface MachineNode {
  id: string;
  label: string;
  sub: string;
  kind: 'host' | 'group' | 'item';
  children?: MachineNode[];
}

/**
 * Read the values of the options that are visible.
 *
 * The reads are concurrent and the results are cached, so the second
 * render shows the values without reading them again. A read that fails
 * leaves the value blank — which says "not read", not "not set".
 */
async function loadVisibleValues(
  options: Array<{ path: string[] }>,
): Promise<void> {
  const wanted = options
    .map((o) => o.path.join('.'))
    .filter((p) => state.optionValues[p] === undefined);
  if (wanted.length === 0) return;

  // A few at a time, so a hundred concurrent evaluations do not fight
  // over the store.
  const BATCH = 6;
  for (let i = 0; i < wanted.length; i += BATCH) {
    const batch = wanted.slice(i, i + BATCH);
    await Promise.all(
      batch.map(async (path) => {
        try {
          const { option, outcome } = await api.option(path.split('.'));
          if (outcome.kind === 'known' && option) {
            state.optionValues[path] = renderValue(option.value);
          }
        } catch {
          // A value that could not be read stays blank. It is not shown
          // as an empty value, because that would be a lie.
        }
      }),
    );
    render();
  }
}

/**
 * A strip of numbers saying what the configuration contains.
 *
 * Each number is a LINK to the view that has the detail, so the summary
 * is a way in rather than a decoration.
 */
function summaryStrip(): string {
  const packages = state.packages.length;
  const modules = state.modules.length;
  const owned = state.modules.filter(
    (m) => m.file.includes('-source/') && !m.file.includes('nixpkgs'),
  ).length;
  const options = state.editableOptions?.length ?? 0;
  const writable = (state.editableOptions ?? []).filter(
    (o) => o.editable,
  ).length;

  // The options take several seconds to enumerate, so the strip shows
  // them as they arrive — a number that is not known yet says so,
  // rather than showing a zero, which would be a lie.
  const pending = state.editableOptions === null;
  const stats: Array<[string, string, string]> = [
    ['packages', String(packages), 'packages'],
    ['modules', String(modules), 'modules'],
    ['yours', String(owned), 'modules'],
    ['options', pending ? '…' : String(options), 'options'],
    ['writable', pending ? '…' : String(writable), 'options'],
  ];

  return (
    '<div class="summary">' +
    stats
      .map(
        ([label, value, view]) =>
          `<button class="stat" data-goto="${esc(view)}">` +
          `<span class="stat-value">${esc(value)}</span>` +
          `<span class="stat-label">${esc(label)}</span>` +
          `</button>`,
      )
      .join('') +
    '</div>'
  );
}

/**
 * The machine tree.
 *
 * The first version was a fixed list: fourteen packages, fourteen modules
 * and three hard-coded options. It was not derived from anything, so it
 * showed the same thing whatever the project was.
 *
 * This is derived from the project, and it is a SUMMARY rather than
 * everything: the Machine view answers "what is this configuration?",
 * and the other views answer the details. So the tree has a few branches
 * with a COUNT on each, and the table below has the detail.
 *
 * A graph that shows everything is a graph nobody can read — the modules
 * view shows all 2,152, and that is what it is for.
 */
function buildMachineTree(): MachineNode {
  const packages = state.packages;
  const modules = state.modules;

  // The modules that belong to the project rather than to nixpkgs: those
  // are the ones the person wrote.
  const owned = modules.filter(
    (m) => m.file.includes('-source/') && !m.file.includes('nixpkgs'),
  );
  const fromNixpkgs = modules.length - owned.length;

  const options = state.editableOptions ?? [];
  const writable = options.filter((o) => o.editable).length;

  // The children of a branch: a few examples, so the branch has a shape,
  // and the count says how many there really are.
  const examples = (
    items: Array<{ id: string; label: string; sub: string }>,
  ): MachineNode[] =>
    items.slice(0, 4).map((item) => ({
      id: item.id,
      label: item.label,
      sub: item.sub,
      kind: 'item' as const,
    }));

  const children: MachineNode[] = [
    {
      id: 'group:packages',
      label: 'System packages',
      sub: `${packages.length} declared`,
      kind: 'group',
      children: examples(
        packages.map((p) => ({
          id: `pkg:${p.name}`,
          label: p.name,
          sub: p.version ?? p.scope,
        })),
      ),
    },
    {
      id: 'group:options',
      label: 'Options',
      sub:
        writable > 0
          ? `${writable} writable of ${options.length}`
          : `${options.length} declared`,
      kind: 'group',
      children: examples(
        options.map((o) => ({
          id: `opt:${o.path.join('.')}`,
          label:
            o.path.length > 1 ? o.path.slice(1).join('.') : (o.path[0] ?? ''),
          sub: o.type,
        })),
      ),
    },
    {
      id: 'group:modules',
      label: 'Modules',
      sub: `${owned.length} yours · ${fromNixpkgs} from nixpkgs`,
      kind: 'group',
      children: examples(
        owned.map((m) => ({
          id: `mod:${m.key}`,
          label: m.file.split('/').pop() ?? m.file,
          sub: m.disabled ? 'disabled' : 'included',
        })),
      ),
    },
  ];

  return {
    id: 'host',
    label: 'Host',
    sub: 'nixosConfigurations.host',
    kind: 'host',
    children,
  };
}

/**
 * Lay the tree out.
 *
 * The shape is: the ROOT in the first column, then each GROUP in a
 * column of its own, and each group's children in the column after it.
 *
 * The first version put every node in a column per DEPTH, so two groups
 * at the same depth landed in the same column and sat on top of each
 * other. And a column with a hundred children was a hundred nodes high,
 * so the graph had to be zoomed out to 26% to fit and nothing could be
 * read.
 *
 * So a column WRAPS: a group with too many children is split into
 * several sub-columns, side by side. The order still reads left to
 * right, and the edges make the grouping clear.
 */
function layoutTree(
  root: MachineNode,
  extraEdges: Array<{ from: string; to: string; label?: string }> = [],
): {
  nodes: Array<MachineNode & { x: number; y: number }>;
  edges: Array<{ from: string; to: string; label?: string }>;
  width: number;
  height: number;
} {
  const nodes: Array<MachineNode & { x: number; y: number }> = [];
  const edges: Array<{ from: string; to: string; label?: string }> = [];
  const NODE_W = 210;
  const NODE_H = 46;
  const GAP_X = 56;
  const GAP_Y = 12;
  const PAD = 24;
  /** How many nodes fit in one column before it wraps. */
  const PER_COLUMN = 10;

  // The root is in the first column. Its children are the GROUPS, and
  // each group gets a column of its own — so the groups read as columns
  // and never overlap.
  //
  // But a tree is not always two levels deep: the module graph is a root
  // with one flat list of children. When the root's children have no
  // children of their own, they ARE the groups.
  const rawChildren = root.children ?? [];
  const flat = rawChildren.every((c) => (c.children ?? []).length === 0);
  const groups = flat
    ? [
        {
          id: root.id,
          label: root.label,
          sub: root.sub,
          kind: 'group' as const,
          children: rawChildren,
        },
      ]
    : rawChildren;

  // Each group's children are split into sub-columns if there are too
  // many of them.
  const childrenOf = new Map<string, MachineNode[][]>();
  for (const group of groups) {
    const kids = group.children ?? [];
    const subs: MachineNode[][] = [];
    for (let i = 0; i < kids.length; i += PER_COLUMN) {
      subs.push(kids.slice(i, i + PER_COLUMN));
    }
    childrenOf.set(group.id, subs.length > 0 ? subs : [[]]);
  }

  // The x of each column.
  //
  // The root is at PAD. Then each group is a column. Then each group's
  // sub-columns follow, in the group's own lane.
  const groupX = new Map<string, number>();
  const subX = new Map<string, number>();

  let column = 0;
  const columnX = (): number => PAD + column * (NODE_W + GAP_X);

  // The root.
  const rootX = columnX();
  column += 1;

  // The groups, each in a column of its own, with their sub-columns
  // after them.
  //
  // The group's OWN x and its first child's x must differ: the group is
  // the heading of its lane, and the children are under it. So each
  // group takes a column for itself, and then its children take the
  // columns after.
  groups.forEach((group) => {
    groupX.set(group.id, columnX());
    column += 1;
    const subs = childrenOf.get(group.id) ?? [[]];
    subs.forEach((_, si) => {
      subX.set(`${group.id}:${si}`, columnX());
      column += 1;
    });
  });

  // The y of each node.
  const yOf = new Map<string, number>();

  // The root is centred against the tallest group.
  const tallestGroup = Math.max(
    1,
    ...groups.map((g) => (childrenOf.get(g.id) ?? [[]])[0]?.length ?? 1),
  );
  yOf.set(root.id, PAD + ((tallestGroup - 1) * (NODE_H + GAP_Y)) / 2);

  // Each group is centred against its own children.
  groups.forEach((group) => {
    const subs = childrenOf.get(group.id) ?? [[]];
    const tallest = Math.max(1, ...subs.map((s) => s.length));
    const centre = PAD + ((tallest - 1) * (NODE_H + GAP_Y)) / 2;
    yOf.set(group.id, centre);

    subs.forEach((sub, si) => {
      sub.forEach((child, ci) => {
        yOf.set(child.id, PAD + ci * (NODE_H + GAP_Y));
        edges.push({ from: group.id, to: child.id });
      });
    });
  });

  // The positions.
  const pos = new Map<string, { x: number; y: number }>();
  // In the flat case the root IS the group, so it is placed by the group
  // loop below — placing it here too would put two nodes on top of each
  // other.
  if (!flat) {
    pos.set(root.id, { x: rootX, y: yOf.get(root.id) ?? PAD });
  }
  groups.forEach((group) => {
    pos.set(group.id, {
      x: groupX.get(group.id) ?? PAD,
      y: yOf.get(group.id) ?? PAD,
    });
    const subs = childrenOf.get(group.id) ?? [[]];
    subs.forEach((sub, si) => {
      const x = subX.get(`${group.id}:${si}`) ?? PAD;
      sub.forEach((child) => {
        pos.set(child.id, { x, y: yOf.get(child.id) ?? PAD });
      });
    });
  });

  for (const node of collectNodes(root)) {
    const p = pos.get(node.id);
    if (!p) continue;
    nodes.push({ ...node, x: p.x, y: p.y });
  }

  // The extra edges are the view's OWN relationships — the imports
  // between files, for the module graph. An edge whose endpoints are
  // not on the canvas is dropped, rather than drawn to nowhere.
  const present = new Set(nodes.map((n) => n.id));
  for (const edge of extraEdges) {
    if (!present.has(edge.from) || !present.has(edge.to)) continue;
    edges.push(edge);
  }

  let maxX = 0;
  let maxY = 0;
  for (const n of nodes) {
    maxX = Math.max(maxX, n.x + NODE_W);
    maxY = Math.max(maxY, n.y + NODE_H);
  }

  return {
    nodes,
    edges,
    width: PAD * 2 + maxX,
    height: PAD * 2 + maxY,
  };
}

/** Every node of the tree, in tree order. */
function collectNodes(root: MachineNode): MachineNode[] {
  const out: MachineNode[] = [];
  const walk = (node: MachineNode): void => {
    out.push(node);
    node.children?.forEach(walk);
  };
  walk(root);
  return out;
}

/**
 * Mount the interactive canvas.
 *
 * The graph is drawn into a container, and the CanvasView owns the
 * interaction: pan, zoom, drag, a minimap and fit-to-view.
 *
 * The positions come from the LAYOUT state, which lives outside the
 * evaluated project — so moving a node is a purely visual action and
 * cannot change what the system builds (report §5.1, B-33).
 */
/**
 * Mount every canvas the last render asked for.
 *
 * The tree is rebuilt from the current state, so the graph is always the
 * one the view is showing.
 */
function mountPendingCanvases(): void {
  if (pendingCanvasMounts.length === 0) return;
  const pending = pendingCanvasMounts.splice(0, pendingCanvasMounts.length);

  for (const { id, tree, extraEdges } of pending) {
    const container = document.getElementById(id);
    if (!container) continue;
    mountCanvas(tree, id, extraEdges);
  }
}

function mountCanvas(
  tree: MachineNode,
  containerId: string,
  extraEdges: Array<{ from: string; to: string }> = [],
): void {
  const container = document.getElementById(containerId);
  if (!container) return;

  // The nodes, in world coordinates.
  const laid = layoutTree(tree, extraEdges);
  const positions = state.layoutPositions ?? {};

  const nodes: CanvasNode[] = laid.nodes.map((n) => {
    const saved = positions[n.id];
    return {
      id: n.id,
      label: n.label,
      sub: n.sub,
      kind: n.kind,
      x: saved?.x ?? n.x,
      y: saved?.y ?? n.y,
      width: 210,
      height: 46,
    };
  });

  // Each edge says what it means — but only where the meaning is not
  // obvious from the shape. The tree's own lines are structure, and
  // labelling every one of them is noise: a graph with a hundred
  // "contains" labels says nothing.
  const edges: CanvasEdge[] = laid.edges.map((e) => {
    const to = nodes.find((n) => n.id === e.to);
    return {
      from: e.from,
      to: e.to,
      kind: to?.kind === 'item' ? 'import' : 'unknown',
      // The label comes from the view's own edges, where it says what the
      // relationship MEANS. The tree's own lines have none, because a
      // graph with a hundred "contains" labels says nothing.
      label: e.label,
    };
  });

  container.textContent = '';

  // The canvas is as tall as its content needs, up to a limit. A graph of
  // three nodes does not need six hundred pixels of empty space.
  const NODE_H = 46;
  const contentHeight = Math.min(
    760,
    Math.max(260, ...laid.nodes.map((n) => n.y + NODE_H)) + 80,
  );
  container.style.setProperty('--canvas-height', `${contentHeight}px`);

  const view = new CanvasView({
    container,
    nodes,
    edges,
    selected: state.selected,
    onSelect: (id) => select(id),
    onReset: () => {
      // The automatic layout again, and the saved positions cleared.
      state.layoutPositions = null;
      void api.clearPositions().catch(() => {
        /* the layout is a convenience, not a requirement */
      });
      render();
    },
    onMoveEnd: (moved) => {
      // The layout is saved OUTSIDE the project, so this cannot affect
      // the build. The save is best-effort: a failure must not break
      // the interaction.
      state.layoutPositions = moved;
      void api.setNodePositions(moved).catch(() => {
        /* the layout is a convenience, not a requirement */
      });
    },
  });

  canvasViews.set(containerId, view);
}

/** The mounted canvases, so they can be updated after a redraw. */
const canvasViews = new Map<string, CanvasView>();

/**
 * A placeholder for the interactive canvas.
 *
 * The canvas is mounted AFTER the HTML is in the document, because it
 * measures its container to size itself. The tree is passed in, so each
 * view mounts the graph it just built.
 */
function canvasSlot(
  tree: MachineNode,
  extraEdges: Array<{ from: string; to: string; label?: string }> = [],
): string {
  const id = `canvas-${canvasSlotCounter++}`;
  pendingCanvasMounts.push({ id, tree, extraEdges });
  return `<div class="canvas-wrap" id="${id}"></div>`;
}

let canvasSlotCounter = 0;

/** The canvases to mount on the next render. */
const pendingCanvasMounts: Array<{
  id: string;
  tree: MachineNode;
  extraEdges: Array<{ from: string; to: string }>;
}> = [];

// ------------------------------------------------------------------ tables

function table(
  columns: string[],
  rows: Array<Array<string>>,
  onRow?: (i: number) => string,
  /** The table is one group of a larger list, so it has no header. */
  bare = false,
): string {
  const head = columns.map((c) => `<th>${esc(c)}</th>`).join('');
  const body = rows
    .map((cells, i) => {
      const attrs = onRow ? onRow(i) : '';
      return `<tr ${attrs}>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
    })
    .join('');
  // A grouped table has no header of its own: the group heading above it
  // says what the rows are, and repeating the column names under every
  // group is noise.
  const thead = bare ? '' : `<thead><tr>${head}</tr></thead>`;
  return `<div class="table-wrap${bare ? ' is-grouped' : ''}"><table>${thead}<tbody>${body}</tbody></table></div>`;
}

// --------------------------------------------------------------- inspector

function showInspector(title: string, html: string): void {
  inspectorTitle.textContent = title;
  inspectorBody.innerHTML = html;
  inspector.hidden = false;
  inspector.setAttribute('aria-hidden', 'false');
  inspector.querySelector<HTMLButtonElement>('#inspector-close')?.focus();
}

function hideInspector(): void {
  inspector.hidden = true;
  inspector.setAttribute('aria-hidden', 'true');
}

/**
 * Describe the relationships of a selected node in text.
 *
 * This is the accessible equivalent of the canvas (report §7.2).
 */
function relationshipsFor(id: string): Array<{ type: string; text: string }> {
  const rels: Array<{ type: string; text: string }> = [];

  if (id === 'host') {
    rels.push({ type: 'contains', text: 'Explicit system packages' });
    rels.push({ type: 'contains', text: 'Module composition' });
    rels.push({ type: 'contains', text: 'Options' });
    return rels;
  }
  if (id.startsWith('group:')) {
    const group = id.slice('group:'.length);
    if (group === 'packages') {
      for (const p of state.packages.slice(0, 12)) {
        rels.push({ type: 'in-scope', text: `${p.name} (${p.scope})` });
      }
    } else if (group === 'modules') {
      for (const m of state.modules
        .filter((m) => !m.file.includes('nixpkgs'))
        .slice(0, 12)) {
        rels.push({ type: 'module', text: m.file });
      }
    }
    return rels;
  }
  if (id.startsWith('pkg:')) {
    const name = id.slice('pkg:'.length);
    const pkg = state.packages.find((p) => p.name === name);
    rels.push({ type: 'scope', text: pkg?.scope ?? 'unknown' });
    rels.push({
      type: 'realised',
      text: pkg?.realised ? 'store path present' : 'not realised',
    });
    if (pkg?.version) rels.push({ type: 'version', text: pkg.version });
  }
  if (id.startsWith('mod:')) {
    const key = id.slice('mod:'.length);
    const node = state.modules.find((m) => m.key === key);
    if (node) {
      rels.push({ type: 'file', text: node.file });
      rels.push({
        type: 'status',
        text: node.disabled ? 'disabled' : 'included',
      });
      rels.push({
        type: 'imports',
        text: `${node.imports.length} direct imports`,
      });
    }
  }
  if (id.startsWith('opt:')) {
    rels.push({ type: 'option', text: id.slice('opt:'.length) });
  }
  return rels;
}

async function inspectSelected(id: string): Promise<void> {
  const rels = relationshipsFor(id);

  let html =
    '<div class="insp-section"><h3>Relationships</h3><ul class="rels-list">';
  html += rels
    .map(
      (r) =>
        `<li><span class="rel-type">${esc(r.type)}</span>${esc(r.text)}</li>`,
    )
    .join('');
  html += '</ul></div>';

  if (id.startsWith('opt:')) {
    const path = id.slice('opt:'.length).split('.');
    html += '<div class="insp-section"><h3>Evaluating…</h3></div>';
    showInspector(id, html);

    try {
      const { option, outcome } = await api.option(path);
      if (outcome.kind === 'known' && option) {
        // The value is cached, so the table can show it without reading
        // it again. The path is the DOTTED form, because that is what the
        // table keys on.
        const valueKey = path.join('.');
        if (state.optionValues[valueKey] === undefined) {
          state.optionValues[valueKey] = renderValue(option.value);
        }
        const defs = option.definitions
          .map(
            (d) =>
              `<div class="def-row"><div class="file">${esc(d.file)}</div>` +
              `<div class="prio">priority ${esc(d.priority)}</div>` +
              `<div>${esc(truncate(renderValue(d.value), 300))}</div></div>`,
          )
          .join('');

        html =
          '<div class="insp-section"><h3>Effective value</h3>' +
          `<pre class="code">${esc(renderValue(option.value))}</pre></div>` +
          '<div class="insp-section"><h3>Type</h3><dl class="kv">' +
          `<dt>type</dt><dd>${esc(option.type)}</dd>` +
          `<dt>default</dt><dd>${esc(option.default ? renderValue(option.default) : '(none)')}</dd>` +
          `<dt>readOnly</dt><dd>${esc(option.readOnly)}</dd>` +
          '</dl></div>' +
          '<div class="insp-section"><h3>Definitions</h3>' +
          (defs || '<p class="dim">No definitions reported.</p>') +
          '</div>' +
          '<div class="insp-section"><h3>Relationships</h3><ul class="rels-list">' +
          rels
            .map(
              (r) =>
                `<li><span class="rel-type">${esc(r.type)}</span>${esc(r.text)}</li>`,
            )
            .join('') +
          '</ul></div>' +
          '<div class="insp-section"><h3>Description</h3>' +
          `<p class="dim">${esc(option.description || '(none)')}</p></div>`;
        showInspector(id, html);
      } else {
        // An outcome that is not 'known' is either an error (with a
        // message) or an explicit unknown (with a reason). Both must be
        // shown as-is: an unknown is never rendered as a value.
        const explanation =
          outcome.kind === 'error'
            ? outcome.message
            : outcome.kind === 'unknown'
              ? outcome.reason
              : 'The value could not be determined.';
        html =
          '<div class="insp-section"><h3>Outcome</h3>' +
          `<div class="notice" data-kind="${esc(outcome.kind)}">` +
          `<strong>${esc(outcome.kind)}</strong> — ${esc(explanation)}</div></div>` +
          '<div class="insp-section"><h3>Relationships</h3><ul class="rels-list">' +
          rels
            .map(
              (r) =>
                `<li><span class="rel-type">${esc(r.type)}</span>${esc(r.text)}</li>`,
            )
            .join('') +
          '</ul></div>';
        showInspector(id, html);
      }
    } catch (err) {
      html =
        '<div class="insp-section"><h3>Outcome</h3>' +
        `<div class="notice" data-kind="error"><strong>error</strong> — ${esc(
          err instanceof Error ? err.message : String(err),
        )}</div></div>`;
      showInspector(id, html);
    }
  } else {
    showInspector(id, html);
  }
}

// ------------------------------------------------------------------ render

/**
 * The views that have a canvas.
 *
 * The options view does NOT: it is a table of twelve thousand options,
 * and a graph of them is a picture nobody can read.
 */
const VIEWS_WITH_CANVAS = new Set([
  'machine',
  'packages',
  'modules',
  'store',
  'generations',
  'build',
  'fleet',
]);

function render(): void {
  let html = '';

  // The count belongs to the view being shown. It is cleared here, so a
  // view that has nothing to count does not show the PREVIOUS view's
  // count — which is how the Change view came to claim "467 units
  // observed", which was the Runtime view's number.
  countEl.textContent = '';

  // The canvas toggle is HIDDEN on a view that has no canvas. A control
  // that does nothing is worse than no control at all.
  const graphToggle = document.getElementById('show-graph');
  if (graphToggle instanceof HTMLElement) {
    graphToggle
      .closest('label')
      ?.toggleAttribute('hidden', !VIEWS_WITH_CANVAS.has(state.view));
  }

  switch (state.view) {
    case 'machine': {
      const tree = buildMachineTree();

      // The SUMMARY: what this configuration actually contains, in one
      // line of numbers. A person wants to know WHAT IS IN IT before
      // they want to explore how it is put together — so it goes ABOVE
      // the canvas, not below it.
      html += summaryStrip();

      if (state.showGraph) html += canvasSlot(tree);

      const rows: Array<Array<string>> = [];
      const walk = (node: MachineNode, depth: number): void => {
        if (!matchesFilter(node.label, node.sub)) return;
        rows.push([
          `<span class="dim">${'· '.repeat(depth)}</span><span class="cell-name" data-id="${esc(node.id)}">${esc(node.label)}</span>`,
          `<span class="mono">${esc(node.sub)}</span>`,
          `<span class="badge" data-tone="muted">${esc(node.kind)}</span>`,
        ]);
        node.children?.forEach((c) => walk(c, depth + 1));
      };
      walk(tree, 0);

      if (state.showTable) {
        html += table(['Name', 'Detail', 'Kind'], rows, () =>
          state.selected ? `aria-selected="false"` : '',
        );
      }
      countEl.textContent = `${rows.length} nodes`;
      break;
    }

    case 'fleet': {
      const fleet = state.fleetInfo;
      if (!fleet) {
        html += '<p class="dim">Reading the fleet…</p>';
      } else {
        countEl.textContent = `${fleet.machines.length} machines, ${fleet.roles.length} roles`;
        html += (fleet.limits ?? [])
          .map((l) => `<div class="notice" data-kind="unknown">${esc(l)}</div>`)
          .join('');

        if (state.showGraph) {
          // The machines, grouped by role. A machine with several roles
          // appears under each of them, which is what a fleet means by a
          // role.
          const byRole = new Map<string, FleetMachine[]>();
          for (const machine of fleet.machines) {
            const roles =
              machine.roles.length > 0 ? machine.roles : ['(no role)'];
            for (const role of roles) {
              const list = byRole.get(role) ?? [];
              list.push(machine);
              byRole.set(role, list);
            }
          }
          const tree: MachineNode = {
            id: 'fleet-root',
            label: 'Fleet',
            sub: `${fleet.machines.length} machines, ${byRole.size} roles`,
            kind: 'host',
            children: [...byRole.entries()].map(([role, list]) => ({
              id: `role:${role}`,
              label: role,
              sub: `${list.length} machine(s)`,
              kind: 'group' as const,
              children: list.map((m) => ({
                id: `machine:${m.attribute}`,
                label: m.name ?? m.attribute,
                sub: m.tags.join(', ') || m.attribute,
                kind: 'item' as const,
              })),
            })),
          };
          html += canvasSlot(tree);
        }

        if (state.showTable) {
          const rows = fleet.machines.map((m) => [
            `<span class="cell-name" data-id="machine:${esc(m.attribute)}">${esc(
              m.name ?? m.attribute,
            )}</span>`,
            `<span class="mono dim">${esc(m.attribute)}</span>`,
            `<span class="mono">${esc(m.roles.join(', ') || '—')}</span>`,
            `<span class="mono dim">${esc(m.tags.join(', ') || '—')}</span>`,
          ]);
          html += table(['Machine', 'Attribute', 'Roles', 'Tags'], rows);
        }
      }
      break;
    }

    case 'packages': {
      const filtered = state.packages.filter((p) =>
        matchesFilter(p.name, p.version, p.scope),
      );
      if (
        state.packageOutcome &&
        (state.packageOutcome as { kind: string }).kind !== 'known'
      ) {
        const o = state.packageOutcome as {
          kind: string;
          message?: string;
          reason?: string;
        };
        html +=
          `<div class="notice" data-kind="${esc(o.kind)}"><strong>${esc(o.kind)}</strong> — ` +
          `${esc(o.message ?? o.reason ?? 'package inventory unavailable')}</div>`;
      }
      if (state.showGraph) {
        // The EXTERNAL INSTALLATIONS scope: packages installed by other
        // managers. They are a separate scope (report §6.1), and an edit
        // to one belongs to its own manager — so the scope says where,
        // rather than offering to edit.
        const external = state.externalInfo;
        if (external) {
          const withPackages = external.managers.filter(
            (m) => m.packages.length > 0,
          );
          if (external.managers.length > 0) {
            html +=
              '<div class="notice" data-kind="known"><strong>external installations</strong> — ' +
              'installed by other managers, not by the Nix configuration. ' +
              'An edit to one of these belongs to its own manager, or to an ' +
              'explicit migration into Nix.</div>';

            for (const manager of external.managers) {
              if (manager.available) continue;
              html +=
                `<div class="notice" data-kind="unknown"><strong>${esc(manager.command)}</strong> — ` +
                `${esc(manager.reason ?? 'not available on this host')}</div>`;
            }

            if (withPackages.length > 0) {
              const rows = withPackages.flatMap((manager) =>
                manager.packages.map((p) => [
                  `<span class="cell-name">${esc(p.name)}</span>`,
                  `<span class="mono dim">${esc(p.version ?? '')}</span>`,
                  `<span class="mono">${esc(manager.command)}</span>`,
                  `<span class="dim">${esc(manager.editBelongs)}</span>`,
                ]),
              );
              html += table(
                ['Package', 'Version', 'Manager', 'An edit belongs to'],
                rows,
              );
            }
          }
        }

        // Packages as a graph: scope -> package.
        const byScope = new Map<string, PackageRef[]>();
        for (const p of filtered) {
          const list = byScope.get(p.scope) ?? [];
          list.push(p);
          byScope.set(p.scope, list);
        }
        const tree: MachineNode = {
          id: 'scope-root',
          label: 'Package scopes',
          sub: `${byScope.size} scope(s)`,
          kind: 'host',
          children: [...byScope.entries()].map(([scope, list]) => ({
            id: `scope:${scope}`,
            label: scope,
            sub: `${list.length} packages`,
            kind: 'group' as const,
            children: list.slice(0, 25).map((p) => ({
              id: `pkg:${p.name}`,
              label: p.name,
              sub: p.version ?? '',
              kind: 'item' as const,
            })),
          })),
        };
        html += canvasSlot(tree);
      }
      if (state.showTable) {
        const rows = filtered.map((p) => [
          `<span class="cell-name" data-id="pkg:${esc(p.name)}">${esc(p.name)}</span>`,
          `<span class="mono">${esc(p.version ?? '—')}</span>`,
          `<span class="badge">${esc(p.scope)}</span>`,
          `<span class="badge" data-tone="${p.realised ? 'ok' : 'muted'}">${p.realised ? 'realised' : 'not realised'}</span>`,
        ]);
        html += table(['Package', 'Version', 'Scope', 'State'], rows);
      }
      countEl.textContent = `${filtered.length} of ${state.packages.length} packages`;
      break;
    }

    case 'modules': {
      const filtered = state.modules.filter((m) =>
        matchesFilter(m.key, m.file, m.disabled),
      );
      if (
        state.moduleOutcome &&
        (state.moduleOutcome as { kind: string }).kind !== 'known'
      ) {
        const o = state.moduleOutcome as {
          kind: string;
          message?: string;
          reason?: string;
        };
        html +=
          `<div class="notice" data-kind="${esc(o.kind)}"><strong>${esc(o.kind)}</strong> — ` +
          `${esc(o.message ?? o.reason ?? 'module graph unavailable')}</div>`;
      }
      // The graph is SIMPLIFIED, the way NixoScope simplifies it: the
      // same file evaluated under several option sets is one node, and
      // the anonymous modules are one node with a count. 2,152 modules as
      // 2,152 boxes is a wall of noise.
      const graph = buildModuleGraph(filtered as never);

      // The files shown are the ones that ACTUALLY IMPORT something.
      //
      // Most of a module graph is a file's own inline modules, which
      // belong to that file and are not edges between files. Showing the
      // first forty files would show forty files with no edges between
      // them. Showing the files that import something shows the
      // composition.
      const importing = graph.nodes.filter((n) =>
        graph.edges.some((e) => e.from === n.id || e.to === n.id),
      );
      const shownNodes = (importing.length > 0 ? importing : graph.nodes).slice(
        0,
        40,
      );

      if (graph.collapsed) {
        html += `<div class="notice" data-kind="known">${esc(graph.collapsed)}</div>`;
      }

      if (state.showGraph) {
        const tree: MachineNode = {
          id: 'mod-root',
          label: 'Module composition',
          sub: `${graph.simplified} files`,
          kind: 'host',
          children: shownNodes.map((n) => ({
            id: `mod:${n.id}`,
            label: n.label,
            sub: n.sub,
            kind: (n.anonymous ? 'group' : 'item') as 'group' | 'item',
          })),
        };
        // The IMPORTS between the files, which are the real edges.
        //
        // The nodes shown are the FIRST FORTY, and most of the imports
        // are between files far apart in that list — so an edge whose
        // other end is not on the canvas is not drawn, and the edges that
        // ARE drawn are the ones between files that are both visible.
        const shownIds = new Set(shownNodes.map((n) => `mod:${n.id}`));
        const importEdges = graph.edges
          .filter(
            (e) => shownIds.has(`mod:${e.from}`) && shownIds.has(`mod:${e.to}`),
          )
          .map((e) => ({
            from: `mod:${e.from}`,
            to: `mod:${e.to}`,
            // The edge says what it means. An edge without a label is a
            // line the reader has to interpret.
            label: 'imports',
          }));
        html += canvasSlot(tree, importEdges);
      }
      if (state.showTable) {
        const rows = filtered
          .slice(0, 2000)
          .map((m) => [
            `<span class="cell-name" data-id="mod:${esc(m.key)}">${esc(m.file.split('/').pop() ?? m.file)}</span>`,
            `<span class="mono dim">${esc(truncate(m.file, 80))}</span>`,
            `<span class="badge" data-tone="${m.disabled ? 'warn' : 'ok'}">${m.disabled ? 'disabled' : 'included'}</span>`,
            `<span class="mono">${m.imports.length}</span>`,
          ]);
        html += table(['Module', 'Path', 'Status', 'Imports'], rows);
      }
      countEl.textContent = `${filtered.length} of ${state.modules.length} modules`;
      break;
    }

    case 'options': {
      // The options are DERIVED from the project, not hard-coded. Each
      // one carries its declared type, and the editor may write only the
      // kinds it can round-trip exactly — the rest are listed with the
      // reason they are not editable, rather than hidden (report §20.1,
      // B-45).
      const all = state.editableOptions ?? [];
      const filtered = all
        .filter((o) => matchesFilter(o.path.join('.'), o.type))
        // The editable ones first, then the rest.
        .sort((a, b) => {
          if (a.editable !== b.editable) return a.editable ? -1 : 1;
          return a.path.join('.').localeCompare(b.path.join('.'));
        });

      if (all.length === 0) {
        html +=
          '<div class="notice" data-kind="unknown">The options have not ' +
          'been read yet, or the project declares none.</div>';
      }

      if (state.showTable) {
        // The options are GROUPED BY SUBSYSTEM, because a flat list of
        // 12,936 names is not something a person can scan. The group is
        // the first segment of the path — `networking`, `services` — and
        // the option is shown by its NAME, because the group is already
        // the heading above it.
        const groups = new Map<string, typeof filtered>();
        for (const option of filtered) {
          const group = option.path[0] ?? 'other';
          const list = groups.get(group) ?? [];
          list.push(option);
          groups.set(group, list);
        }

        // The groups with the most options come first, so the biggest
        // part of the configuration is at the top.
        const ordered = [...groups.entries()].sort(
          (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
        );

        let shown = 0;
        const limit = 500;

        // The values of the options that are ON SCREEN are read in the
        // background.
        //
        // It must be the options the table SHOWS — which are the ones
        // in the first groups, in group order — and not the first sixty
        // alphabetically, or the values would be for options nobody can
        // see.
        //
        // Reading all 12,936 would take far too long, but reading the
        // first few hundred is what makes the table worth looking at:
        // without a value, a list of option names says nothing.
        const onScreen = ordered
          .slice(0, 4)
          .flatMap(([, options]) => options.slice(0, 40));
        void loadVisibleValues(onScreen);

        for (const [group, options] of ordered) {
          if (shown >= limit) break;
          // The group's own option is not a row: it is the heading. A
          // group named `services` must not also appear as a row called
          // `services`.
          const rows = options
            .filter((o) => o.path.length > 1)
            .slice(0, limit - shown)
            .map((o) => {
              const p = o.path.join('.');
              const name = o.path.slice(1).join('.');
              const cell = `<span class="cell-name" data-id="opt:${esc(p)}">${esc(name)}</span>`;
              const type = `<span class="mono dim">${esc(o.type)}</span>`;
              // The value, when it has been read. Reading all 12,936
              // would be far too slow, so the values are read on demand
              // and cached — and a value that has not been read says so
              // rather than showing a blank.
              const value = state.optionValues[p];
              const valueCell =
                value === undefined
                  ? '<span class="dim">—</span>'
                  : `<span class="mono">${esc(truncate(value, 60))}</span>`;
              if (!o.editable) {
                return [
                  cell,
                  type,
                  `<span class="dim">${esc(o.reason ?? 'not editable')}</span>`,
                  valueCell,
                  '<span></span>',
                ];
              }
              return [
                cell,
                type,
                '<span class="badge" data-tone="ok">editable</span>',
                valueCell,
                `<button class="cell-edit" data-edit="${esc(p)}" data-kind="${esc(
                  o.kind ?? 'string',
                )}">edit</button>`,
              ];
            });
          shown += rows.length;

          html +=
            `<div class="group-head"><span class="group-name">${esc(group)}</span>` +
            `<span class="group-count">${options.length}</span></div>`;
          if (rows.length > 0) {
            html += table(
              ['Option', 'Type', '', 'Value', ''],
              rows,
              undefined,
              true,
            );
          }
        }
        if (filtered.length > shown) {
          html +=
            `<p class="dim">${filtered.length - shown} more ` +
            'options are not shown. Use the filter, or the command bar, to ' +
            'find one.</p>';
        }
      }
      // The count must say what is SHOWN, not what exists. A count that
      // does not change when the filter changes is not a count.
      const editableCount = all.filter((o) => o.editable).length;
      const shownEditable = filtered.filter((o) => o.editable).length;
      if (state.filter.trim() === '') {
        countEl.textContent = `${editableCount} editable of ${all.length} options`;
      } else {
        countEl.textContent = `${shownEditable} of ${all.length} options shown`;
      }
      break;
    }

    case 'store': {
      // The WHY panel comes FIRST: it is the answer to the question that
      // was asked, and it must not be pushed below the canvas.
      if (state.whyResult) {
        html += state.whyResult;
      }

      // The store view shows the CURRENT SYSTEM CLOSURE and the WHOLE
      // LOCAL STORE, which are different scopes (report §6.1). The
      // current generation is reported as unknown when the host is not a
      // NixOS machine, and that is shown rather than hidden.
      const generation = state.storeInfo?.generation;
      const objects = state.storeInfo?.objects ?? [];

      if (generation && generation.kind !== 'known') {
        html +=
          `<div class="notice" data-kind="${esc(generation.kind)}">` +
          `<strong>${esc(generation.kind)}</strong> — ` +
          `${esc(generation.kind === 'error' ? generation.message : generation.reason)}</div>`;
      } else if (generation?.kind === 'known') {
        html +=
          `<div class="notice" data-kind="known"><strong>current generation</strong> — ` +
          `<span class="mono">${esc(generation.value)}</span></div>`;
      }

      if (state.showGraph) {
        const tree: MachineNode = {
          id: 'store-root',
          label: 'Local store',
          sub: `${objects.length} objects`,
          kind: 'host',
          children: [
            {
              id: 'store:generation',
              label: 'Current system closure',
              sub:
                generation?.kind === 'known'
                  ? 'the realised configuration'
                  : 'not available on this host',
              kind: 'group',
            },
            {
              id: 'store:all',
              label: 'Whole local store',
              sub: `${objects.length} objects, rooted or not`,
              kind: 'group',
            },
          ],
        };
        html += canvasSlot(tree);
      }

      const filteredObjects = objects.filter((o) => matchesFilter(o.path));

      if (state.showTable) {
        const rows = filteredObjects
          .slice(0, 2000)
          .map((o) => [
            `<span class="mono">${esc(o.path)}</span>`,
            `<span class="badge" data-tone="${o.exists ? 'ok' : 'muted'}">${
              o.exists ? 'present' : 'absent'
            }</span>`,
            `<button class="cell-edit" data-why="${esc(o.path)}">why</button>`,
          ]);
        html += table(['Store path', 'State', ''], rows);
      }
      countEl.textContent = `${filteredObjects.length} of ${objects.length} store objects`;
      break;
    }

    case 'network': {
      const net = state.networkInfo;
      if (!net) {
        html += '<p class="dim">Reading the declared network…</p>';
      } else {
        const limits = net.limits ?? [];
        html += limits
          .map((l) => `<div class="notice" data-kind="unknown">${esc(l)}</div>`)
          .join('');

        if (state.showGraph) {
          const tree: MachineNode = {
            id: 'net-root',
            label: 'Network',
            sub: `${net.interfaces.length} interfaces, ${net.listeners.length} listeners`,
            kind: 'host',
            children: [
              {
                id: 'net:listeners',
                label: 'Declared listeners',
                sub: `${net.listeners.length}`,
                kind: 'group',
                children: net.listeners.slice(0, 14).map((l) => ({
                  id: `listener:${l.service}:${l.port ?? ''}`,
                  label: `${l.service}:${l.port ?? '?'}`,
                  sub: l.protocol,
                  kind: 'item' as const,
                })),
              },
              {
                id: 'net:interfaces',
                label: 'Declared interfaces',
                sub: `${net.interfaces.length}`,
                kind: 'group',
                children: net.interfaces.slice(0, 10).map((i) => ({
                  id: `iface:${i.name}`,
                  label: i.name,
                  sub: i.addresses.join(', ') || 'no address',
                  kind: 'item' as const,
                })),
              },
              {
                id: 'net:policies',
                label: 'Firewall policies',
                sub: `${net.policies.length}`,
                kind: 'group',
              },
            ],
          };
          html += canvasSlot(tree);
        }

        if (state.showTable) {
          const rows = net.listeners.map((l) => [
            `<span class="cell-name" data-id="listener:${esc(l.service)}:${esc(l.port ?? '')}">${esc(l.service)}</span>`,
            `<span class="mono">${esc(l.port ?? '—')}</span>`,
            `<span class="badge">${esc(l.protocol)}</span>`,
            `<span class="mono dim">${esc(l.address ?? 'any')}</span>`,
          ]);
          html += table(['Service', 'Port', 'Protocol', 'Address'], rows);

          const ifaceRows = net.interfaces.map((i) => [
            `<span class="cell-name" data-id="iface:${esc(i.name)}">${esc(i.name)}</span>`,
            `<span class="mono dim">${esc(i.addresses.join(', ') || '—')}</span>`,
            `<span class="mono dim">${i.mtu ?? '—'}</span>`,
          ]);
          html += table(['Interface', 'Addresses', 'MTU'], ifaceRows);
        }
        countEl.textContent = `${net.listeners.length} listeners, ${net.interfaces.length} interfaces`;
      }
      break;
    }

    case 'storage': {
      const sto = state.storageInfo;
      if (!sto) {
        html += '<p class="dim">Reading the declared storage…</p>';
      } else {
        html += (sto.limits ?? [])
          .map((l) => `<div class="notice" data-kind="unknown">${esc(l)}</div>`)
          .join('');

        if (state.showGraph) {
          const tree: MachineNode = {
            id: 'storage-root',
            label: 'Storage',
            sub: `${sto.volumes.length} volumes, ${sto.devices.length} devices`,
            kind: 'host',
            children: sto.volumes.map((v) => ({
              id: `vol:${v.mountPoint}`,
              label: v.mountPoint,
              sub: `${v.fsType ?? '?'} on ${v.device ?? 'unknown device'}`,
              kind: 'item' as const,
            })),
          };
          html += canvasSlot(tree);
        }

        if (state.showTable) {
          const rows = sto.volumes.map((v) => [
            `<span class="cell-name" data-id="vol:${esc(v.mountPoint)}">${esc(v.mountPoint)}</span>`,
            `<span class="mono dim">${esc(v.device ?? '—')}</span>`,
            `<span class="mono">${esc(v.fsType ?? '—')}</span>`,
            `<span class="badge" data-tone="${v.enable ? 'ok' : 'muted'}">${
              v.enable ? 'mounted at boot' : 'not mounted at boot'
            }</span>`,
          ]);
          html += table(['Mount point', 'Device', 'Type', 'State'], rows);
        }
        countEl.textContent = `${sto.volumes.length} volumes, ${sto.devices.length} devices`;
      }
      break;
    }

    case 'security': {
      const sec = state.securityInfo;
      if (!sec) {
        html += '<p class="dim">Reading the declared security policy…</p>';
      } else {
        html += (sec.limits ?? [])
          .map((l) => `<div class="notice" data-kind="unknown">${esc(l)}</div>`)
          .join('');

        const admins = sec.identities.filter((i) => i.isAdmin);

        if (state.showGraph) {
          const tree: MachineNode = {
            id: 'sec-root',
            label: 'Security',
            sub: `${sec.identities.length} identities, ${sec.grants.length} grants`,
            kind: 'host',
            children: [
              {
                id: 'sec:grants',
                label: 'Privilege grants',
                sub: `${sec.grants.length}`,
                kind: 'group',
                children: sec.grants.map((g, i) => ({
                  id: `grant:${i}`,
                  label: g.option,
                  sub: g.value,
                  kind: 'item' as const,
                })),
              },
              {
                id: 'sec:admins',
                label: 'Administrative accounts',
                sub: `${admins.length}`,
                kind: 'group',
                children: admins.slice(0, 12).map((i) => ({
                  id: `identity:${i.name}`,
                  label: i.name,
                  sub: i.groups.join(', '),
                  kind: 'item' as const,
                })),
              },
              {
                id: 'sec:secrets',
                label: 'Secret references',
                sub: `${sec.secrets.length} (values never read)`,
                kind: 'group',
              },
            ],
          };
          html += canvasSlot(tree);
        }

        if (state.showTable) {
          const rows = sec.identities.map((i) => [
            `<span class="cell-name" data-id="identity:${esc(i.name)}">${esc(i.name)}</span>`,
            `<span class="mono dim">${esc(i.groups.join(', ') || '—')}</span>`,
            `<span class="badge" data-tone="${i.isAdmin ? 'warn' : 'muted'}">${
              i.isAdmin ? 'administrative' : 'normal'
            }</span>`,
            `<span class="badge" data-tone="${i.hasPassword ? 'ok' : 'muted'}">${
              i.hasPassword ? 'password set' : 'no password'
            }</span>`,
          ]);
          html += table(
            ['User', 'Groups', 'Privilege', 'Authentication'],
            rows,
          );

          const grantRows = sec.grants.map((g) => [
            `<span class="mono">${esc(g.option)}</span>`,
            `<span class="mono">${esc(g.value)}</span>`,
            `<span class="dim">${esc(g.allows)}</span>`,
          ]);
          html += table(['Grant', 'Value', 'Allows'], grantRows);

          if (sec.secrets.length > 0) {
            const secretRows = sec.secrets.map((s) => [
              `<span class="mono">${esc(s.path)}</span>`,
              `<span class="mono dim">${esc(s.option)}</span>`,
              `<span class="badge" data-tone="muted">value not read</span>`,
            ]);
            html += table(['Reference', 'Declared by', 'State'], secretRows);
          }
        }
        countEl.textContent = `${sec.identities.length} identities, ${admins.length} administrative`;
      }
      break;
    }

    case 'build': {
      // The build graph: what a rebuild would actually build. The graph is
      // shown as a hierarchy of the derivations with the most inputs,
      // because the full 3700-node graph cannot be drawn.
      const nodes = state.buildInfo?.nodes ?? [];
      const outcome = state.buildInfo?.outcome;

      if (!state.buildInfo) {
        html += '<p class="dim">Reading the build graph…</p>';
      } else if (outcome && outcome.kind !== 'known') {
        html +=
          `<div class="notice" data-kind="${esc(outcome.kind)}">` +
          `<strong>${esc(outcome.kind)}</strong> — ` +
          `${esc(outcome.message ?? outcome.reason ?? 'the build graph is unavailable')}</div>`;
      } else {
        const withInputs = nodes.filter((n) => n.inputDrvs.length > 0);
        html +=
          `<div class="notice" data-kind="known"><strong>${nodes.length}</strong> ` +
          `derivations in the toplevel graph` +
          (state.buildInfo?.formatVersion
            ? ` <span class="badge" data-tone="muted">JSON format ${state.buildInfo.formatVersion}</span>`
            : '') +
          `</div>`;

        if (state.showGraph) {
          // The densest derivations, by input count: these are the ones a
          // change is most likely to affect.
          const densest = [...withInputs]
            .sort((a, b) => b.inputDrvs.length - a.inputDrvs.length)
            .slice(0, 12);
          const tree: MachineNode = {
            id: 'build-root',
            label: 'Toplevel derivation',
            sub: `${nodes.length} derivations`,
            kind: 'host',
            children: densest.map((n) => ({
              id: `drv:${n.drvPath}`,
              label: n.name ?? n.drvPath.split('/').pop() ?? '?',
              sub: `${n.inputDrvs.length} inputs`,
              kind: 'item' as const,
            })),
          };
          html += canvasSlot(tree);
        }

        if (state.showTable) {
          const filtered = nodes.filter((n) =>
            matchesFilter(n.name ?? '', n.drvPath, n.version ?? ''),
          );
          const rows = filtered
            .slice(0, 2000)
            .map((n) => [
              `<span class="cell-name" data-id="drv:${esc(n.drvPath)}">${esc(
                n.name ?? n.drvPath.split('/').pop() ?? '?',
              )}</span>`,
              `<span class="mono dim">${esc(n.version ?? '—')}</span>`,
              `<span class="mono dim">${esc(n.outputs.join(', ') || '—')}</span>`,
              `<span class="mono">${n.inputDrvs.length}</span>`,
            ]);
          html += table(['Derivation', 'Version', 'Outputs', 'Inputs'], rows);
        }
        countEl.textContent = `${nodes.length} derivations`;
      }
      break;
    }

    case 'runtime': {
      // The runtime view shows ACTIVATION, not health. The report keeps
      // them apart (§10.1), so the table says "activation" and never
      // implies that a running unit is a healthy one.
      const obs = state.runtimeInfo?.observation;
      const services = state.runtimeInfo?.services ?? [];

      if (!obs) {
        html += '<p class="dim">Loading the runtime state…</p>';
      } else if (obs.kind !== 'observed') {
        html +=
          `<div class="notice" data-kind="${esc(obs.kind)}">` +
          `<strong>${esc(obs.kind)}</strong> — ` +
          `${esc(obs.message ?? obs.reason ?? 'the runtime state is unavailable')}</div>`;
      } else {
        html +=
          `<div class="notice" data-kind="known"><strong>observed</strong> — ` +
          `${esc(obs.scope)} at ${esc(obs.observedAt)} ` +
          `<span class="badge" data-tone="ok">${esc(obs.freshness)}</span></div>`;
        if (obs.warnings?.length) {
          html +=
            `<div class="notice" data-kind="unknown">` +
            obs.warnings.map((w) => esc(w)).join('<br>') +
            `</div>`;
        }

        if (state.showGraph) {
          const tree: MachineNode = {
            id: 'runtime-root',
            label: 'Runtime',
            sub: obs.scope,
            kind: 'host',
            children: services.slice(0, 20).map((s) => ({
              id: `unit:${s.unit}`,
              label: s.unit,
              sub: s.running ? 'active' : s.activation,
              kind: 'item' as const,
            })),
          };
          html += canvasSlot(tree);
        }

        if (state.showTable) {
          const rows = services.map((s) => [
            `<span class="cell-name" data-id="unit:${esc(s.unit)}">${esc(s.unit)}</span>`,
            `<span class="badge" data-tone="${s.running ? 'ok' : 'muted'}">${esc(s.activation)}</span>`,
            `<span class="badge" data-tone="muted">${
              s.enabled === undefined
                ? 'unknown'
                : s.enabled
                  ? 'enabled'
                  : 'disabled'
            }</span>`,
            // Health is explicitly unknown, never "passing".
            `<span class="badge" data-tone="warn">health not checked</span>`,
          ]);
          html += table(['Unit', 'Activation', 'Enabled', 'Health'], rows);
        }
        countEl.textContent = `${services.length} units observed`;
      }
      break;
    }

    case 'history': {
      const hist = state.historyInfo;
      if (!hist) {
        html += '<p class="dim">Reading the project history…</p>';
      } else {
        // The source history. When the project is not a git repository,
        // that is an explicit unknown, not an empty history.
        if (hist.history.kind !== 'known') {
          html += `<div class="notice" data-kind="unknown"><strong>${esc(
            hist.history.kind,
          )}</strong> — ${esc(hist.history.reason ?? 'the history is unavailable')}</div>`;
        }

        // The working tree: whether the source NixCanvas would edit is
        // the source the user is looking at.
        if (hist.tree.kind === 'known') {
          const tree = hist.tree.value;
          if (tree) {
            html +=
              `<div class="notice" data-kind="${tree.dirty ? 'unknown' : 'known'}">` +
              `<strong>${tree.dirty ? 'uncommitted changes' : 'clean tree'}</strong>` +
              (tree.revision
                ? ` at <span class="mono">${esc(tree.revision.slice(0, 12))}</span>`
                : '') +
              (tree.changes.length > 0
                ? ` — ${tree.changes.length} file(s) differ`
                : '') +
              `</div>`;
          }
        }

        if (state.showTable) {
          if (hist.history.kind === 'known') {
            const rows = (hist.history.value ?? []).map((c) => [
              `<span class="mono">${esc(c.shortHash)}</span>`,
              `<span class="mono dim">${esc(c.date.slice(0, 10))}</span>`,
              `<span class="dim">${esc(c.author)}</span>`,
              `<span class="cell-name">${esc(truncate(c.subject, 60))}</span>`,
            ]);
            html += table(['Commit', 'Date', 'Author', 'Subject'], rows);
          }

          const tree = hist.tree.kind === 'known' ? hist.tree.value : undefined;
          if (tree && tree.changes.length > 0) {
            const changeRows = tree.changes.map((c) => [
              `<span class="mono">${esc(c.status)}</span>`,
              `<span class="mono dim">${esc(c.path)}</span>`,
            ]);
            html += table(['Change', 'Path'], changeRows);
          }

          if (hist.jobs.length > 0) {
            const jobRows = hist.jobs.map((j) => [
              `<span class="mono">${esc(j.kind)}</span>`,
              `<span class="badge" data-tone="${
                j.phase === 'succeeded'
                  ? 'ok'
                  : j.phase === 'failed'
                    ? 'danger'
                    : j.phase === 'unknown'
                      ? 'warn'
                      : 'muted'
              }">${esc(j.phase)}</span>`,
              `<span class="mono dim">${esc(j.startedAt.slice(0, 19).replace('T', ' '))}</span>`,
            ]);
            html += table(['Job', 'Phase', 'Started'], jobRows);
          }
        }

        const commits =
          hist.history.kind === 'known' ? (hist.history.value?.length ?? 0) : 0;
        countEl.textContent = `${commits} commits, ${hist.jobs.length} jobs`;
      }
      break;
    }

    case 'generations': {
      const gens = state.generations ?? [];
      if (
        state.generationsOutcome &&
        state.generationsOutcome.kind !== 'known'
      ) {
        const o = state.generationsOutcome;
        html +=
          `<div class="notice" data-kind="${esc(o.kind)}"><strong>${esc(o.kind)}</strong> — ` +
          `${esc(o.kind === 'error' ? o.message : o.reason)}</div>`;
      }
      if (state.showTable) {
        const rows = gens.map((g) => [
          `<span class="mono">${esc(g.profile)}</span>`,
          `<span class="mono dim">${g.storePaths.length} store paths</span>`,
          `<span class="mono dim">${esc(g.createdAt ?? '—')}</span>`,
        ]);
        html += table(['Profile', 'Contents', 'Created'], rows);
      }
      countEl.textContent = `${gens.length} generations`;
      break;
    }
  }

  main.innerHTML = html;
  updateFilterNote();

  // The interactive canvases are mounted AFTER the HTML is in the
  // document, because they measure their container to size themselves.
  mountPendingCanvases();

  // Wire up the interactive bits.
  main.querySelectorAll<SVGElement>('.node').forEach((el) => {
    const id = el.dataset.id;
    if (!id) return;
    el.addEventListener('click', () => select(id));
    el.addEventListener('keydown', (ev) => {
      const e = ev as KeyboardEvent;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        select(id);
      }
    });
  });
  main.querySelectorAll<HTMLButtonElement>('.cell-edit').forEach((el) => {
    const optionPath = el.dataset.edit;
    const kind = el.dataset.kind;
    if (!optionPath || !kind) return;
    el.addEventListener('click', () => {
      void promptForEdit(optionPath, kind as 'string' | 'int' | 'bool');
    });
  });
  main.querySelectorAll<HTMLElement>('.cell-name').forEach((el) => {
    const id = el.dataset.id;
    if (!id) return;
    el.addEventListener('click', () => select(id));
    el.tabIndex = 0;
    el.addEventListener('keydown', (ev) => {
      const e = ev as KeyboardEvent;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        select(id);
      }
    });
  });
}

function select(id: string): void {
  state.selected = id;
  render();
  void inspectSelected(id);
}

// ------------------------------------------------------------------ editing

/**
 * Ask for a new value for an option, then plan the change.
 *
 * The edit goes through the PLAN path, so the user always sees the diff
 * before anything is written.
 */
async function promptForEdit(
  optionPath: string,
  kind: EditKind,
): Promise<void> {
  const project = state.projectInfo;
  if (!project?.editableFile) {
    reviewTitle.textContent = 'Change review';
    reviewBody.innerHTML =
      `<div class="notice" data-kind="unknown"><strong>not editable</strong> — ` +
      `The server did not report a file it can edit for this project. ` +
      `Editing is only available for a project the server was pointed at.</div>`;
    reviewApply.disabled = true;
    review.hidden = false;
    review.setAttribute('aria-hidden', 'false');
    return;
  }

  // The current value is read first, so the edit starts from something
  // real. If it cannot be read, the edit is refused rather than replacing
  // a value with a guess.
  let current: unknown;
  try {
    const { outcome } = await api.option(optionPath.split('.'));
    if (outcome.kind !== 'known') {
      throw new Error(
        outcome.kind === 'error' ? outcome.message : outcome.reason,
      );
    }
    current = outcome.value.value;
  } catch (err) {
    reviewTitle.textContent = 'Change review';
    reviewBody.innerHTML =
      `<div class="notice" data-kind="error"><strong>cannot read</strong> — ` +
      `${esc(err instanceof Error ? err.message : String(err))}</div>`;
    reviewApply.disabled = true;
    review.hidden = false;
    review.setAttribute('aria-hidden', 'false');
    return;
  }

  // The path is SEGMENTS, not a dotted string: a segment may contain a
  // dot (report B-36), and splitting it on dots would turn one key into
  // two.
  const segments = optionPath.split('.');
  showValueEditor(
    project.editableFile,
    optionPath,
    kind,
    current,
    state.editableTypeOf(segments),
    segments,
  );
}

/**
 * Show the inline value editor.
 *
 * The editor is a form, not a prompt: a prompt cannot show the current
 * value, cannot validate, and cannot express a list.
 */
/**
 * The declared type for an editor kind.
 *
 * Used when the option's own type is not known — the form still has to
 * be right, and the kind says enough to choose one.
 */
function kindToType(kind: EditKind): string {
  switch (kind) {
    case 'bool':
      return 'boolean';
    case 'int':
      return 'integer';
    case 'list-of-int':
      return 'list of integer';
    case 'list-of-string':
      return 'list of string';
    default:
      return 'string';
  }
}

function showValueEditor(
  file: string,
  optionPath: string,
  kind: EditKind,
  current: unknown,
  /** The option's declared type, when it is known. */
  declaredType?: string,
  /** The option's path, as SEGMENTS. */
  segments?: string[],
): void {
  const currentText = renderEditValue(current as never);

  // The FORM follows the option's declared type, the way MyNixOS's forms
  // do. The type is what the user needs to see, so it is shown next to
  // the field.
  const spec = declaredType ? formFor(declaredType) : formFor(kindToType(kind));

  const field =
    spec.kind === 'boolean'
      ? `<select id="edit-value">
           <option value="true"${currentText === 'true' ? ' selected' : ''}>true</option>
           <option value="false"${currentText === 'false' ? ' selected' : ''}>false</option>
         </select>`
      : spec.kind === 'list' || spec.kind === 'set'
        ? `<textarea id="edit-value" rows="${Math.min(
            12,
            Math.max(3, formatFormValue(spec, current).split('\n').length + 1),
          )}" spellcheck="false">${esc(
            formatFormValue(spec, current),
          )}</textarea>`
        : spec.kind === 'number' || spec.kind === 'port'
          ? `<input id="edit-value" type="number" value="${esc(
              formatFormValue(spec, current),
            )}"${spec.kind === 'port' ? ' min="0" max="65535"' : ''} />`
          : `<input id="edit-value" type="text" value="${esc(
              formatFormValue(spec, current),
            )}" />`;

  const hint = spec.hint;

  reviewTitle.textContent = `Edit ${optionPath}`;
  reviewBody.innerHTML = `
    <div class="insp-section">
      <h3>Current value</h3>
      <pre class="code">${esc(currentText)}</pre>
    </div>
    <div class="insp-section">
      <h3>New value</h3>
      ${
        declaredType
          ? `<p class="dim"><span class="cmd-type">${esc(
              declaredType,
            )}</span></p>`
          : ''
      }
      <div class="edit-row">${field}</div>
      <p class="dim">${esc(hint)}</p>
    </div>
  `;
  reviewApply.disabled = true;
  review.hidden = false;
  review.setAttribute('aria-hidden', 'false');

  // The Apply button is replaced by a "Preview change" button, because
  // nothing may be written without the user seeing the diff.
  const body = document.getElementById('review-body');
  const actions = document.querySelector('.review-actions');
  if (!body || !actions) return;

  const preview = document.createElement('button');
  preview.className = 'primary';
  preview.id = 'review-preview';
  preview.textContent = 'Preview change';
  actions.prepend(preview);

  preview.addEventListener('click', () => {
    const input = document.getElementById('edit-value') as
      HTMLInputElement | HTMLSelectElement | null;
    if (!input) return;
    const value = parseEditInput(input.value, kind);
    if (value === null) {
      body.insertAdjacentHTML(
        'afterbegin',
        `<div class="notice" data-kind="error"><strong>invalid</strong> — ` +
          `That is not a valid ${esc(kind.replace('list-of-', 'list of '))}.</div>`,
      );
      return;
    }
    void requestEdit(file, segments ?? optionPath.split('.'), value);
  });
}

/** Render a value as the text the editor edits. */
function renderEditValue(
  value: { kind: string } & Record<string, unknown>,
): string {
  switch (value.kind) {
    case 'scalar':
      return String(value.value ?? '');
    case 'list':
      return (value.value as Array<{ kind: string; value?: unknown }>)
        .map((v) => (v.kind === 'scalar' ? String(v.value ?? '') : ''))
        .join(', ');
    case 'set':
      return Object.keys(value.value as Record<string, unknown>).join(', ');
    case 'opaque':
      return '';
    default:
      return '';
  }
}

/** Render a list value as comma-separated text. */
function listToText(
  value: { kind: string } & Record<string, unknown>,
  elementKind: 'int' | 'string',
): string {
  if (value.kind !== 'list') return '';
  return (value.value as Array<{ kind: string; value?: unknown }>)
    .map((v) => (v.kind === 'scalar' ? String(v.value ?? '') : ''))
    .join(', ');
}

/** Parse the editor's text into a value, or null when it is invalid. */
/**
 * Parse the editor's input into the value the plan carries.
 *
 * The form spec decides how the text is read, so a port list is read as
 * ports and an attribute set as key-value pairs.
 */
function parseFormInput(
  spec: ReturnType<typeof formFor>,
  text: string,
): EditValue | null {
  const parsed = parseFormValue(spec, text);
  if (!parsed.ok) return null;
  return toEditValue(parsed.value);
}

/** Turn a parsed value into the shape the plan carries. */
function toEditValue(value: unknown): EditValue {
  if (value === null) return { kind: 'null' };
  if (typeof value === 'boolean') return { kind: 'bool', value };
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? { kind: 'int', value }
      : { kind: 'float', value };
  }
  if (typeof value === 'string') return { kind: 'string', value };
  if (Array.isArray(value)) {
    return { kind: 'list', value: value.map(toEditValue) };
  }
  if (typeof value === 'object') {
    const entries: Record<string, EditValue> = {};
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>,
    )) {
      entries[key] = toEditValue(item);
    }
    return { kind: 'attrset', value: entries };
  }
  return { kind: 'string', value: String(value) };
}

function parseEditInput(text: string, kind: EditKind): EditValue | null {
  if (kind === 'bool') {
    const t = text.trim().toLowerCase();
    if (t !== 'true' && t !== 'false') return null;
    return { kind: 'bool', value: t === 'true' };
  }
  if (kind === 'int') {
    const t = text.trim();
    if (!/^-?\d+$/.test(t)) return null;
    return { kind: 'int', value: Number(t) };
  }
  if (kind === 'list-of-int' || kind === 'list-of-string') {
    const parts = text
      .split(',')
      .map((p) => p.trim())
      .filter((p) => p !== '');
    if (kind === 'list-of-int') {
      const items: EditValue[] = [];
      for (const part of parts) {
        if (!/^-?\d+$/.test(part)) return null;
        items.push({ kind: 'int', value: Number(part) });
      }
      return { kind: 'list', value: items };
    }
    return {
      kind: 'list',
      value: parts.map((p) => ({ kind: 'string', value: p })),
    };
  }
  return { kind: 'string', value: text };
}

const review = $<HTMLElement>('review');
const reviewTitle = $<HTMLElement>('review-title');
const reviewBody = $<HTMLElement>('review-body');
const reviewApply = $<HTMLButtonElement>('review-apply');
const reviewDiscard = $<HTMLButtonElement>('review-discard');

/** Show the change review panel. */
function showReview(plan: ChangePlan): void {
  state.pendingPlan = plan;
  reviewTitle.textContent = `Change review — ${plan.changes.length} change(s)`;

  const body: string[] = [];

  if (plan.warnings.length > 0) {
    body.push(
      `<div class="notice" data-kind="unknown">${plan.warnings
        .map((w) => esc(w))
        .join('<br>')}</div>`,
    );
  }

  for (const change of plan.changes) {
    body.push(`<div class="insp-section">`);
    body.push(`<h3>${esc(change.file)} — ${esc(change.path.join('.'))}</h3>`);

    if (change.rejection) {
      body.push(
        `<div class="notice" data-kind="error"><strong>${esc(
          change.rejection.category,
        )}</strong> — ${esc(change.rejection.reason)}` +
          (change.rejection.detail
            ? `<br><span class="dim">${esc(change.rejection.detail.slice(0, 300))}</span>`
            : '') +
          `</div>`,
      );
    } else {
      body.push(`<p class="dim">${esc(change.summary)}</p>`);
      body.push(renderDiff(change.diff));
    }
    body.push(`</div>`);
  }

  body.push(
    `<div class="insp-section"><h3>Plan digest</h3>` +
      `<pre class="code">${esc(plan.digest)}</pre>` +
      `<p class="dim">Applying is authorised by this digest. If the file changes ` +
      `before it is applied, the apply is refused.</p></div>`,
  );

  reviewBody.innerHTML = body.join('');
  reviewApply.disabled = !plan.applicable;
  review.hidden = false;
  review.setAttribute('aria-hidden', 'false');
}

/** Render a diff. */
function renderDiff(diff: string[]): string {
  const rows = diff.map((line) => {
    const kind = line.startsWith('+')
      ? 'add'
      : line.startsWith('-')
        ? 'del'
        : 'ctx';
    return `<div class="${kind}">${esc(line)}</div>`;
  });
  return `<div class="diff">${rows.join('')}</div>`;
}

function hideReview(): void {
  review.hidden = true;
  review.setAttribute('aria-hidden', 'true');
  state.pendingPlan = null;
  // Remove any editor-only buttons.
  document.getElementById('review-preview')?.remove();
}

/**
 * Request a plan for an edit, and show it for review.
 *
 * The client never computes the expected hash itself: it asks the server
 * for the file's current hash, so the hash the edit is based on is
 * always the one the server will validate against.
 */
async function requestEdit(
  file: string,
  path: string[],
  value: EditValue,
): Promise<void> {
  try {
    const { hash } = await api.fileHash(file);
    const plan = await api.plan([{ file, path, value, expectedHash: hash }]);
    showReview(plan);
  } catch (err) {
    reviewBody.innerHTML = `<div class="notice" data-kind="error"><strong>error</strong> — ${esc(
      err instanceof Error ? err.message : String(err),
    )}</div>`;
    reviewTitle.textContent = 'Change review';
    reviewApply.disabled = true;
    review.hidden = false;
    review.setAttribute('aria-hidden', 'false');
  }
}

/** Apply the pending plan. */
async function applyPendingPlan(): Promise<void> {
  const plan = state.pendingPlan;
  if (!plan) return;
  reviewApply.disabled = true;
  try {
    const result = await api.apply(plan.digest);
    reviewBody.innerHTML =
      `<div class="notice" data-kind="known"><strong>applied</strong> — ` +
      `wrote ${esc(result.files.join(', '))}. ` +
      `The change set is now part of the project source.</div>`;
    // The cached inspection is now stale.
    state.modules = [];
    state.packages = [];
    hideReview();
    void boot();
  } catch (err) {
    reviewBody.innerHTML = `<div class="notice" data-kind="error"><strong>refused</strong> — ${esc(
      err instanceof Error ? err.message : String(err),
    )}</div>`;
  }
}

$('review-close').addEventListener('click', hideReview);
reviewDiscard.addEventListener('click', hideReview);
reviewApply.addEventListener('click', () => void applyPendingPlan());

// -------------------------------------------------------------------- boot

async function boot(): Promise<void> {
  setStatus('unknown', 'probing…');

  // The OPTIONS are loaded alongside everything else, but NOT awaited
  // with it: enumerating 12,936 options takes several seconds, and
  // nothing else should wait for it. The views that need them say so
  // until they arrive.
  const editablePromise = api.editableOptions();

  try {
    const caps = await api.capabilities();
    state.capabilities = caps;
    const c = caps.capabilities;
    setStatus(
      c.jsonEval ? 'ok' : 'error',
      `nix ${c.version}${c.jsonEval ? '' : ' — nix eval --json unavailable'}`,
    );
    evidenceNote.textContent =
      `evaluated · ${c.nixCommand ? 'nix-command' : 'no nix-command'} · ` +
      `flakes ${c.flakes ? 'on' : 'off'} · IFD ${c.canProhibitIfd ? 'prohibited' : 'not prohibited'}`;
  } catch (err) {
    setStatus('error', err instanceof Error ? err.message : String(err));
    evidenceNote.textContent = 'capability probe failed';
  }

  try {
    const project = await api.project();
    state.projectInfo = project;
  } catch {
    // Editing will report that it is unavailable.
  }

  try {
    // The OPTIONS are loaded here, with the modules and the packages,
    // because the Machine view needs all three: it counts them, and it
    // lists the ones that can be written. Loading them at the END of the
    // boot left the Machine view showing "0 options" for as long as it
    // took to get there.
    //
    // But they are NOT awaited with the others: enumerating 12,936
    // options takes several seconds, and everything else should not wait
    // for it. So they are loaded alongside, and the views that need them
    // say so until they arrive.
    const [mods, pkgs] = await Promise.all([api.modules(), api.packages()]);
    state.modules = mods.graph;
    state.packages = pkgs.packages;
    state.lastOutcomeKind = mods.outcome.kind;
    state.moduleOutcome = mods.outcome;
    state.packageOutcome = pkgs.outcome;
  } catch (err) {
    setStatus('error', err instanceof Error ? err.message : String(err));
  }

  render();

  // Load the store, the generations and the runtime state lazily.
  try {
    const [store, gens] = await Promise.all([api.store(), api.generations()]);
    state.storeInfo = {
      generation: store.generation as never,
      objects: store.objects,
    };
    state.generations = gens.generations;
    state.generationsOutcome = gens.outcome as never;
    if (gens.outcome.kind === 'known') {
      evidenceNote.textContent += ` · ${gens.generations.length} generations`;
    }
    evidenceNote.textContent += ` · ${store.objects.length} store objects`;
    // The store and generations arrived after the first render, so the
    // view is re-rendered to show them.
    render();
  } catch {
    /* the store view reports its own absence */
  }

  try {
    const runtime = await api.runtime();
    state.runtimeInfo = runtime as never;
    render();
  } catch {
    /* the runtime view reports its own absence */
  }

  try {
    const [network, storage, security] = await Promise.all([
      api.network(),
      api.storage(),
      api.security(),
    ]);
    state.networkInfo = network as never;
    state.storageInfo = storage as never;
    state.securityInfo = security as never;
    render();
  } catch {
    /* the views report their own absence */
  }

  try {
    const external = await api.external();
    state.externalInfo = external as never;
    render();
  } catch {
    /* the view reports its own absence */
  }

  try {
    const fleet = await api.fleet();
    state.fleetInfo = fleet as never;
    render();
  } catch {
    /* the view reports its own absence */
  }

  // The options arrive whenever they arrive. They are slow, and nothing
  // else should wait for them.
  void editablePromise
    .then((editable) => {
      state.editableOptions = editable.options as never;
      render();
    })
    .catch(() => {
      /* the view reports its own absence */
    });

  try {
    const history = await api.history();
    state.historyInfo = history as never;
    render();
  } catch {
    /* the view reports its own absence */
  }

  try {
    const build = await api.build();
    state.buildInfo = build as never;
    render();
  } catch {
    /* the build view reports its own absence */
  }
}

// -------------------------------------------------------------- listeners

document.querySelectorAll<HTMLButtonElement>('.view-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.view = btn.dataset.view as ViewName;
    document.querySelectorAll('.view-btn').forEach((b) => {
      b.classList.toggle('is-active', b === btn);
      if (b === btn) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    render();
  });
});

// The command bar. It is a path navigator: type an option path and see
// its value, its type, and the files that declare it.
const commandInput = document.getElementById('command-input');
const commandResult = document.getElementById('command-result');
const commandCompletions = document.getElementById('command-completions');
if (
  commandInput instanceof HTMLInputElement &&
  commandResult &&
  commandCompletions
) {
  new CommandBar(commandInput, commandResult, commandCompletions);
}

// The "why" button on a store path: nix-tree's `w`.
document.addEventListener('click', (ev) => {
  const target = ev.target as HTMLElement;
  const button = target.closest('[data-why]');
  if (!(button instanceof HTMLElement)) return;
  const path = button.getAttribute('data-why');
  if (!path) return;

  state.whyResult =
    '<div class="notice" data-kind="unknown">Working out why ' +
    `${esc(path.split('/').pop() ?? path)} is in the closure…</div>`;
  render();

  void (async () => {
    // The root of the graph is the CURRENT SYSTEM CLOSURE, because the
    // question is "why is this in MY system".
    const generation = state.storeInfo?.generation;
    const root =
      generation?.kind === 'known'
        ? generation.value
        : (state.storeInfo?.objects[0]?.path ?? '');

    if (!root) {
      state.whyResult =
        '<div class="notice" data-kind="unknown">The current system ' +
        'closure is not known on this host, so there is nothing to walk ' +
        'from. The chains would start at an arbitrary root.</div>';
      render();
      return;
    }

    const outcome = await whyDepends(root, path, 10);
    state.whyResult =
      'error' in outcome
        ? `<div class="notice" data-kind="unknown">${esc(outcome.error)}</div>`
        : renderChains(outcome);
    render();
  })();
});

// The summary numbers are a way in: clicking one goes to the view that
// has the detail.
document.addEventListener('click', (ev) => {
  const target = ev.target as HTMLElement;
  const button = target.closest('[data-goto]');
  if (!(button instanceof HTMLElement)) return;
  const view = button.getAttribute('data-goto');
  if (!view) return;
  const tab = document.querySelector(
    `.view-btn[data-view="${CSS.escape(view)}"]`,
  );
  if (tab instanceof HTMLElement) tab.click();
});

$('filter').addEventListener('input', (ev) => {
  state.filter = (ev.target as HTMLInputElement).value;
  render();
});

/** The note under the filter, saying what the filter is doing. */
function updateFilterNote(): void {
  const note = document.getElementById('filter-note');
  if (note) note.textContent = filterDescription();
}

$('show-graph').addEventListener('change', (ev) => {
  state.showGraph = (ev.target as HTMLInputElement).checked;
  render();
});

$('show-table').addEventListener('change', (ev) => {
  state.showTable = (ev.target as HTMLInputElement).checked;
  render();
});

$('inspector-close').addEventListener('click', hideInspector);

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') hideInspector();
});

void boot();

export { VIEWS };
