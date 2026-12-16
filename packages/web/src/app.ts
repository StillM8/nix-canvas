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

function matchesFilter(...fields: unknown[]): boolean {
  const needle = state.filter.trim().toLowerCase();
  if (needle === '') return true;
  return fields.some((f) =>
    String(f ?? '')
      .toLowerCase()
      .includes(needle),
  );
}

// ---------------------------------------------------------------- machine

interface MachineNode {
  id: string;
  label: string;
  sub: string;
  kind: 'host' | 'group' | 'item';
  children?: MachineNode[];
}

function buildMachineTree(): MachineNode {
  const pkgCount = state.packages.length;
  const modCount = state.modules.length;
  const owned = state.modules.filter(
    (m) => m.file.includes('-source/') && !m.file.includes('nixpkgs'),
  );

  return {
    id: 'host',
    label: 'Host',
    sub: 'nixosConfigurations.host',
    kind: 'host',
    children: [
      {
        id: 'group:packages',
        label: 'Explicit system packages',
        sub: `${pkgCount} in scope`,
        kind: 'group',
        children: state.packages.slice(0, 14).map((p) => ({
          id: `pkg:${p.name}`,
          label: p.name,
          sub: p.version ?? p.scope,
          kind: 'item' as const,
        })),
      },
      {
        id: 'group:modules',
        label: 'Module composition',
        sub: `${modCount} modules`,
        kind: 'group',
        children: owned.slice(0, 14).map((m) => ({
          id: `mod:${m.key}`,
          label: m.file.split('/').pop() ?? m.file,
          sub: m.disabled ? 'disabled' : 'included',
          kind: 'item' as const,
        })),
      },
      {
        id: 'group:packages-more',
        label: `… ${Math.max(0, pkgCount - 14)} more packages`,
        sub: 'see the table below',
        kind: 'group',
      },
      {
        id: 'group:options',
        label: 'Options',
        sub: 'evaluated on demand',
        kind: 'group',
        children: [
          {
            id: 'opt:networking.hostName',
            label: 'networking.hostName',
            sub: 'string',
            kind: 'item',
          },
          {
            id: 'opt:environment.systemPackages',
            label: 'environment.systemPackages',
            sub: 'list of package',
            kind: 'item',
          },
          {
            id: 'opt:services.openssh.ports',
            label: 'services.openssh.ports',
            sub: 'list of int',
            kind: 'item',
          },
          {
            id: 'opt:services.nginx.virtualHosts',
            label: 'services.nginx.virtualHosts',
            sub: 'submodule',
            kind: 'item',
          },
        ],
      },
    ],
  };
}

/**
 * Lay out a tree into columns.
 *
 * The layout is deliberately simple and computed away from the DOM: the
 * report asks for layouts to be computed off the UI thread and for visible
 * counts so virtualisation never appears as missing resources.
 */
function layoutTree(root: MachineNode): {
  nodes: Array<MachineNode & { x: number; y: number }>;
  edges: Array<{ from: string; to: string }>;
  width: number;
  height: number;
} {
  const nodes: Array<MachineNode & { x: number; y: number }> = [];
  const edges: Array<{ from: string; to: string }> = [];
  const NODE_W = 210;
  const NODE_H = 46;
  const GAP_X = 90;
  const GAP_Y = 14;
  const PAD = 20;

  let maxDepth = 0;
  const walkDepth = (node: MachineNode, depth: number): void => {
    maxDepth = Math.max(maxDepth, depth);
    node.children?.forEach((c) => walkDepth(c, depth + 1));
  };
  walkDepth(root, 0);

  const columns: MachineNode[][] = Array.from(
    { length: maxDepth + 1 },
    () => [],
  );
  const collect = (node: MachineNode, depth: number): void => {
    columns[depth]?.push(node);
    node.children?.forEach((c) => collect(c, depth + 1));
  };
  collect(root, 0);

  // Each column is laid out top-aligned, and a node is centred against the
  // vertical span of its children. This keeps the root on the left and the
  // leaves on the right without any column drifting off-canvas.
  const colY: number[][] = columns.map((col) =>
    col.map((_, i) => PAD + i * (NODE_H + GAP_Y)),
  );

  // Resolve positions bottom-up so a parent can be centred on its children.
  for (let d = columns.length - 1; d >= 0; d -= 1) {
    const col = columns[d] ?? [];
    const ys = colY[d] ?? [];
    col.forEach((node, i) => {
      const kids = node.children ?? [];
      if (kids.length > 0) {
        const childYs = kids
          .map((c) => {
            const cd = columns.findIndex((cc) => cc.includes(c));
            const ci = (columns[cd] ?? []).indexOf(c);
            return cd >= 0 && ci >= 0 ? (colY[cd]?.[ci] ?? 0) : 0;
          })
          .filter((y) => y > 0);
        if (childYs.length > 0) {
          const min = Math.min(...childYs);
          const max = Math.max(...childYs);
          ys[i] = (min + max) / 2;
        }
      }
    });
  }

  for (let d = 0; d < columns.length; d += 1) {
    const col = columns[d] ?? [];
    const ys = colY[d] ?? [];
    col.forEach((node, i) => {
      const x = PAD + d * (NODE_W + GAP_X);
      const y = ys[i] ?? PAD + i * (NODE_H + GAP_Y);
      nodes.push({ ...node, x, y });
      node.children?.forEach((child) => {
        edges.push({ from: node.id, to: child.id });
      });
    });
  }

  let maxY = 0;
  for (const ys of colY) for (const y of ys) maxY = Math.max(maxY, y);

  const width = PAD * 2 + (maxDepth + 1) * NODE_W + maxDepth * GAP_X;
  const height = PAD * 2 + maxY + NODE_H;
  return { nodes, edges, width, height };
}

function renderCanvas(tree: MachineNode): string {
  const { nodes, edges, width, height } = layoutTree(tree);
  const byId = new Map(nodes.map((n) => [n.id, n]));

  const edgeSvg = edges
    .map((e) => {
      const from = byId.get(e.from);
      const to = byId.get(e.to);
      if (!from || !to) return '';
      const x1 = from.x + 210;
      const y1 = from.y + 23;
      const x2 = to.x;
      const y2 = to.y + 23;
      const mid = (x1 + x2) / 2;
      const path = `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`;
      const kind = to.kind === 'item' ? 'import' : 'unknown';
      return `<path class="edge" data-kind="${kind}" d="${path}" marker-end="url(#arrow)" />`;
    })
    .join('');

  const nodeSvg = nodes
    .map((n) => {
      const selected = state.selected === n.id ? ' data-kind="selected"' : '';
      const sub = esc(truncate(n.sub, 34));
      return (
        `<g class="node"${selected} data-id="${esc(n.id)}" tabindex="0" role="button" ` +
        `aria-label="${esc(n.label)}, ${esc(n.sub)}">` +
        `<rect x="${n.x}" y="${n.y}" width="210" height="46" />` +
        `<text x="${n.x + 10}" y="${n.y + 19}">${esc(truncate(n.label, 30))}</text>` +
        `<text class="sub" x="${n.x + 10}" y="${n.y + 34}">${sub}</text>` +
        `</g>`
      );
    })
    .join('');

  return (
    `<div class="canvas-wrap"><svg class="canvas" width="${width}" height="${height}" ` +
    `viewBox="0 0 ${width} ${height}" role="img" aria-label="System composition graph">` +
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" ` +
    `markerHeight="6" orient="auto-start-reverse">` +
    `<path d="M 0 0 L 10 5 L 0 10 z" fill="#484f58"/></marker></defs>` +
    edgeSvg +
    nodeSvg +
    `</svg></div>`
  );
}

// ------------------------------------------------------------------ tables

function table(
  columns: string[],
  rows: Array<Array<string>>,
  onRow?: (i: number) => string,
): string {
  const head = columns.map((c) => `<th>${esc(c)}</th>`).join('');
  const body = rows
    .map((cells, i) => {
      const attrs = onRow ? onRow(i) : '';
      return `<tr ${attrs}>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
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

function render(): void {
  let html = '';

  switch (state.view) {
    case 'machine': {
      const tree = buildMachineTree();
      if (state.showGraph) html += renderCanvas(tree);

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
          html += renderCanvas(tree);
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
        countEl.textContent = `${fleet.machines.length} machines, ${fleet.roles.length} roles`;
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
        html += renderCanvas(tree);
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
      if (state.showGraph) {
        const owned = filtered.filter((m) => !m.file.includes('nixpkgs'));
        const tree: MachineNode = {
          id: 'mod-root',
          label: 'Module composition',
          sub: `${filtered.length} modules`,
          kind: 'host',
          children: owned.slice(0, 30).map((m) => ({
            id: `mod:${m.key}`,
            label: m.file.split('/').pop() ?? m.file,
            sub: m.disabled ? 'disabled' : 'included',
            kind: 'item' as const,
          })),
        };
        html += renderCanvas(tree);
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
        const rows = filtered.slice(0, 500).map((o) => {
          const p = o.path.join('.');
          const cell = `<span class="cell-name" data-id="opt:${esc(p)}">${esc(p)}</span>`;
          const type = `<span class="mono dim">${esc(o.type)}</span>`;
          if (!o.editable) {
            return [
              cell,
              type,
              `<span class="dim">${esc(o.reason ?? 'not editable')}</span>`,
              '<span></span>',
            ];
          }
          return [
            cell,
            type,
            '<span class="badge" data-tone="muted">evaluated on open</span>',
            `<button class="cell-edit" data-edit="${esc(p)}" data-kind="${esc(
              o.kind ?? 'string',
            )}">edit</button>`,
          ];
        });
        html += table(['Option', 'Type', 'State', ''], rows);
        if (filtered.length > rows.length) {
          html +=
            `<p class="dim">${filtered.length - rows.length} more ` +
            'options are not shown. Use the filter to find one.</p>';
        }
      }
      const editableCount = all.filter((o) => o.editable).length;
      countEl.textContent = `${editableCount} editable of ${all.length} options`;
      break;
    }

    case 'store': {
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
        html += renderCanvas(tree);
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
          ]);
        html += table(['Store path', 'State'], rows);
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
          html += renderCanvas(tree);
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
          html += renderCanvas(tree);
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
          html += renderCanvas(tree);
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
          html += renderCanvas(tree);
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
          html += renderCanvas(tree);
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

  showValueEditor(project.editableFile, optionPath, kind, current);
}

/**
 * Show the inline value editor.
 *
 * The editor is a form, not a prompt: a prompt cannot show the current
 * value, cannot validate, and cannot express a list.
 */
function showValueEditor(
  file: string,
  optionPath: string,
  kind: EditKind,
  current: unknown,
): void {
  const currentText = renderEditValue(current as never);

  const field =
    kind === 'bool'
      ? `<select id="edit-value">
           <option value="true"${currentText === 'true' ? ' selected' : ''}>true</option>
           <option value="false"${currentText === 'false' ? ' selected' : ''}>false</option>
         </select>`
      : kind === 'list-of-int' || kind === 'list-of-string'
        ? `<input id="edit-value" type="text" value="${esc(
            listToText(
              current as never,
              kind === 'list-of-int' ? 'int' : 'string',
            ),
          )}" />`
        : `<input id="edit-value" type="text" value="${esc(currentText)}" />`;

  const hint =
    kind === 'list-of-int'
      ? 'A comma-separated list of whole numbers.'
      : kind === 'list-of-string'
        ? 'A comma-separated list of strings.'
        : kind === 'int'
          ? 'A whole number.'
          : kind === 'bool'
            ? 'true or false.'
            : 'A string.';

  reviewTitle.textContent = `Edit ${optionPath}`;
  reviewBody.innerHTML = `
    <div class="insp-section">
      <h3>Current value</h3>
      <pre class="code">${esc(currentText)}</pre>
    </div>
    <div class="insp-section">
      <h3>New value</h3>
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
    void requestEdit(file, optionPath.split('.'), value);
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
    const editable = await api.editableOptions();
    state.editableOptions = editable.options as never;
    render();
  } catch {
    /* the view reports its own absence */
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

$('filter').addEventListener('input', (ev) => {
  state.filter = (ev.target as HTMLInputElement).value;
  render();
});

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
