/**
 * The fleet view.
 *
 * The report's Fleet view shows "Machines, sites, roles, connections" with
 * "Native inventory and host observations" as the evidence (§7.1).
 *
 * Two constraints shape this:
 *
 *  1. "Clan is an optional fleet adapter. Single-machine operation must
 *     work without it." (executive decision) So the fleet view reads
 *     whatever the native Nix configuration declares, and does not require
 *     Clan — or any particular fleet tool — to be present.
 *
 *  2. The report warns that Clan's inventory JSON is INTERNAL: "Clan's
 *     documented inventory JSON is internal" and "A proposed future REST
 *     frontend is not proof of a stable public REST API today" (§15.2).
 *     So this module reads a fleet inventory only when one is declared in a
 *     way that is stable, and otherwise reports the fleet as unknown.
 *
 * The native source is the flake's own outputs: a project that declares
 * several `nixosConfigurations` entries is a fleet, and the roles come
 * from the configuration's own metadata.
 */

import type { Outcome } from '@nixcanvas/protocol';
import { resolveNix, run } from './exec.ts';

export interface FleetMachine {
  /** The flake attribute name, e.g. "nixosConfigurations.web". */
  attribute: string;
  /** The machine's name, when it declares one. */
  name?: string;
  /** The system platform, when it is known. */
  system?: string;
  /** The roles the machine declares. */
  roles: string[];
  /** The tags the machine declares. */
  tags: string[];
}

export interface FleetView {
  machines: FleetMachine[];
  /** The distinct roles across the fleet. */
  roles: string[];
  /** The distinct tags across the fleet. */
  tags: string[];
  /** What this view does NOT know. */
  limits: string[];
}

export interface FleetOptions {
  cwd: string;
  timeoutMs?: number;
  nix?: string;
}

/**
 * Read the fleet from the flake's own outputs.
 *
 * The flake's `nixosConfigurations` is the native inventory: it names the
 * machines and the attributes they are reached by. The roles and tags
 * come from the machine's own metadata, when it declares any — a project
 * that does not declare roles simply has none, which is not an error.
 */
export async function readFleetView(
  opts: FleetOptions,
): Promise<Outcome<FleetView>> {
  const nix = opts.nix ?? resolveNix();

  // `nix flake show --json` lists the flake's outputs without evaluating
  // the configurations, so it is cheap and cannot trigger a build.
  const shown = await run(nix, ['flake', 'show', '--json', '--all-systems'], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? 180_000,
    maxBuffer: 32 * 1024 * 1024,
  });

  if (!shown.ok) {
    const combined = `${shown.stderr}\n${shown.stdout}`;
    if (
      /does not contain a 'flake.nix'|not part of a flake|not a git repository/i.test(
        combined,
      )
    ) {
      return {
        kind: 'unknown',
        reason:
          'This directory is not a flake, so it declares no fleet. A ' +
          'fleet is a set of configurations in one flake.',
        evidence: 'evaluated',
        completeness: 'unsupported',
      };
    }
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message: 'The fleet inventory could not be read.',
      detail: combined.split('\n').slice(0, 10).join('\n'),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(shown.stdout);
  } catch (err) {
    return {
      kind: 'error',
      category: 'parse-failed',
      message: 'The flake output listing could not be parsed.',
      detail: err instanceof Error ? err.message : String(err),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  const outputs = (parsed ?? {}) as Record<string, unknown>;
  const configurations = (outputs.nixosConfigurations ?? {}) as Record<
    string,
    unknown
  >;

  const attributes = Object.keys(configurations);
  if (attributes.length === 0) {
    return {
      kind: 'unknown',
      reason:
        'The flake declares no nixosConfigurations, so it is not a fleet. ' +
        'A fleet needs at least one machine.',
      evidence: 'evaluated',
      completeness: 'unsupported',
    };
  }

  // Each machine's own metadata is read with tryEval, because a machine
  // may declare no roles or tags at all.
  const machines: FleetMachine[] = [];
  const allRoles = new Set<string>();
  const allTags = new Set<string>();

  for (const attribute of attributes) {
    const meta = await readMachineMeta(opts, attribute);
    if (meta.kind !== 'known') {
      machines.push({ attribute, roles: [], tags: [] });
      continue;
    }
    const value = meta.value as { meta?: string; others?: string[] };
    const parsed = parseFleetMetadata(value.meta ?? '');

    // A machine may declare SEVERAL metadata entries — one for itself
    // and one for each of the others in the fleet. The entries are
    // parsed together, so the roles and tags of all of them are seen.
    const others = (value.others ?? []).map((text) => parseFleetMetadata(text));

    const roles = [
      ...new Set([...parsed.roles, ...others.flatMap((o) => o.roles)]),
    ];
    const tags = [
      ...new Set([...parsed.tags, ...others.flatMap((o) => o.tags)]),
    ];

    roles.forEach((r) => allRoles.add(r));
    tags.forEach((t) => allTags.add(t));
    machines.push({
      attribute,
      name: parsed.name,
      system: parsed.system,
      roles,
      tags,
    });
  }

  return {
    kind: 'known',
    value: {
      machines,
      roles: [...allRoles].sort(),
      tags: [...allTags].sort(),
      limits: [
        'This is the fleet the FLAKE declares. It is not a live ' +
          'inventory: a machine that is declared but not running is still ' +
          'listed here.',
        "Roles and tags are read from each machine's own metadata. A " +
          'machine that declares none simply has none.',
        'No fleet tool is required. Clan is an optional adapter, and its ' +
          'inventory format is internal, so it is not read here.',
      ],
    },
    evidence: 'evaluated',
    completeness: 'partial',
    unknownReason:
      'The connections between the machines are not declared by the ' +
      'flake; they are a property of the network and of the fleet tool ' +
      'in use.',
  };
}

/**
 * Remove the quotes around a metadata value.
 *
 * The metadata is written as Nix text, so a name is written with its
 * quotes: `name = "web-01"`. The quotes are part of the text, not part of
 * the value, so they are removed here rather than being carried into the
 * UI.
 */
function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/**
 * Parse the fleet metadata text.
 *
 * The format is one `key = value` per line, with space-separated words
 * for the list-valued keys. An unrecognised line is ignored rather than
 * guessed at.
 */
export function parseFleetMetadata(text: string): {
  name?: string;
  system?: string;
  roles: string[];
  tags: string[];
} {
  const out: {
    name?: string;
    system?: string;
    roles: string[];
    tags: string[];
  } = { roles: [], tags: [] };

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = unquote(trimmed.slice(eq + 1).trim());
    if (value === '') continue;

    switch (key) {
      case 'name':
        out.name = value;
        break;
      case 'system':
        out.system = value;
        break;
      case 'roles':
        out.roles = value.split(/\s+/).filter(Boolean);
        break;
      case 'tags':
        out.tags = value.split(/\s+/).filter(Boolean);
        break;
      default:
        // An unrecognised key is ignored, not guessed at.
        break;
    }
  }

  return out;
}

/**
 * Read one machine's metadata.
 *
 * The metadata is read from the configuration's own attributes, so a
 * project declares its own roles rather than depending on a tool.
 */
async function readMachineMeta(
  opts: FleetOptions,
  attribute: string,
): Promise<Outcome<unknown>> {
  const nix = opts.nix ?? resolveNix();
  // The metadata is read as TEXT and parsed here, rather than being
  // parsed inside Nix. A freeform string option is the only way to carry
  // custom data through a NixOS configuration without declaring a new
  // option, and parsing `key = value` lines is trivial and far more
  // robust than doing it in the Nix language.
  const applyFn = [
    'cfg: let',
    '  hasEtc = builtins.hasAttr "environment" cfg.config;',
    '  env = if hasEtc then cfg.config.environment else {};',
    '  hasEtcDir = builtins.hasAttr "etc" env;',
    '  etc = if hasEtcDir then env.etc else {};',
    '  hasKey = builtins.hasAttr "nixcanvas-fleet" etc;',
    // Every key that starts with `nixcanvas-fleet` carries metadata, so
    // a project can declare several machines. The FIRST one is the
    // machine itself; the others are the rest of the fleet.
    // Nix has no `builtins.hasPrefix`, so the prefix is compared by
    // taking the first N characters.
    '  fleetKeys = builtins.filter (n: builtins.substring 0 14 n == "nixcanvas-fleet") (builtins.attrNames etc);',
    '  meta = if hasKey then (etc."nixcanvas-fleet".text or "") else "";',
    '  others = builtins.filter (n: n != "nixcanvas-fleet") fleetKeys;',
    '  otherMeta = builtins.map (n: (builtins.getAttr n etc).text or "") others;',
    'in { meta = meta; others = otherMeta; }',
  ].join(' ');

  const result = await run(
    nix,
    [
      'eval',
      '--json',
      '--show-trace',
      `path:.#nixosConfigurations.${attribute}`,
      '--apply',
      applyFn,
    ],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 180_000,
      env: {
        NIX_CONFIG:
          'experimental-features = nix-command flakes\n' +
          'allow-import-from-derivation = false\n' +
          'sandbox = true',
      },
    },
  );

  if (!result.ok) {
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message: `The metadata of ${attribute} could not be evaluated.`,
      detail: result.stderr.split('\n').slice(0, 8).join('\n'),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  try {
    return {
      kind: 'known',
      value: JSON.parse(result.stdout),
      evidence: 'evaluated',
      completeness: 'complete',
    };
  } catch (err) {
    return {
      kind: 'error',
      category: 'parse-failed',
      message: 'The machine metadata could not be parsed.',
      detail: err instanceof Error ? err.message : String(err),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }
}
