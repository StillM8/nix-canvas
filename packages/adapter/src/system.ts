/**
 * Network and storage views.
 *
 * Both are read from the EVALUATED configuration, with the report's
 * distinction kept throughout:
 *
 *   Network: "Declared configuration plus observations" (§7.1)
 *   Storage: "Storage configuration and device identity" (§7.1)
 *
 * The report is also careful that declared and observed are different
 * things:
 *
 *   "Declared route and observed reachability differ." (§11)
 *   "Declarative intent does not make arbitrary repartitioning
 *    reversible." (§11)
 *
 * So these views report what the configuration DECLARES. They do not
 * pretend to know what is actually reachable or mounted.
 */

import type { Outcome } from '@nixcanvas/protocol';
import { resolveNix, run } from './exec.ts';

export interface NetworkInterface {
  name: string;
  /** The addresses declared for the interface. */
  addresses: string[];
  /** The MTU, when declared. */
  mtu?: number;
  /** Whether the interface is declared up. */
  up?: boolean;
}

export interface NetworkListener {
  /** The service that declares the listener. */
  service: string;
  /** The port, when it is a port. */
  port?: number;
  /** The protocol. */
  protocol: string;
  /** The address it binds to. */
  address?: string;
}

export interface NetworkPolicy {
  /** The firewall option that declares the policy. */
  option: string;
  /** The ports allowed. */
  allowedTcpPorts: number[];
  allowedUdpPorts: number[];
  /** Whether the firewall is enabled. */
  enabled: boolean;
}

export interface NetworkView {
  interfaces: NetworkInterface[];
  listeners: NetworkListener[];
  policies: NetworkPolicy[];
  /** What this view does NOT know. */
  limits: string[];
}

export interface StorageVolume {
  /** The mount point. */
  mountPoint: string;
  /** The device, when declared. */
  device?: string;
  /** The filesystem type. */
  fsType?: string;
  /** Whether the volume should be mounted at boot. */
  enable?: boolean;
  /** The read-only flag. */
  readOnly?: boolean;
}

export interface StorageDevice {
  /** The device path. */
  path: string;
  /** The declared type. */
  type?: string;
  /** The declared size, when declared. */
  size?: string;
  /** The filesystem the device holds. */
  fsType?: string;
}

export interface StorageView {
  volumes: StorageVolume[];
  devices: StorageDevice[];
  /** The declared data directories. */
  dataDirs: string[];
  limits: string[];
}

export interface SystemOptions {
  cwd: string;
  attribute: string;
  timeoutMs?: number;
  nix?: string;
}

/**
 * Read the declared network configuration.
 *
 * The listener list is assembled from the services that declare a
 * listening port. It is a DECLARATION list: a port that is open in the
 * configuration is not necessarily reachable, and a port that is
 * reachable is not necessarily declared.
 */
export async function readNetworkView(
  opts: SystemOptions,
): Promise<Outcome<NetworkView>> {
  const applyFn = [
    'cfg: let',
    '  hasNet = builtins.hasAttr "networking" cfg.config;',
    '  safe = if hasNet then builtins.tryEval cfg.config.networking else { success = false; value = {}; };',
    '  net = if safe.success then safe.value else {};',
    '  ifs = net.interfaces or {};',
    '  interfaces = builtins.mapAttrs (name: i: {',
    '    addresses = map (a: a.address or "") (i.addresses or []);',
    '    mtu = i.mtu or null;',
    '    up = i.up or null;',
    '  }) ifs;',
    '  hasFw = builtins.hasAttr "firewall" net;',
    '  fw = if hasFw then builtins.tryEval net.firewall else { success = false; value = {}; };',
    '  firewall = if fw.success then fw.value else {};',
    '  policies = [ {',
    '    option = "networking.firewall";',
    '    allowedTcpPorts = firewall.allowedTCPPorts or [];',
    '    allowedUdpPorts = firewall.allowedUDPPorts or [];',
    '    enabled = firewall.enable or false;',
    '  } ];',
    'in { interfaces = interfaces; policies = policies; }',
  ].join(' ');

  const outcome = await evalConfig(opts, applyFn);
  if (outcome.kind !== 'known') return outcome;

  const raw = outcome.value as {
    interfaces?: Record<
      string,
      { addresses?: string[]; mtu?: number; up?: boolean }
    >;
    policies?: Array<{
      option: string;
      allowedTcpPorts: number[];
      allowedUdpPorts: number[];
      enabled: boolean;
    }>;
  };

  const interfaces: NetworkInterface[] = Object.entries(
    raw.interfaces ?? {},
  ).map(([name, i]) => ({
    name,
    addresses: i.addresses ?? [],
    mtu: i.mtu,
    up: i.up,
  }));

  const policies: NetworkPolicy[] = (raw.policies ?? []).map((p) => ({
    option: p.option,
    allowedTcpPorts: p.allowedTcpPorts ?? [],
    allowedUdpPorts: p.allowedUdpPorts ?? [],
    enabled: Boolean(p.enabled),
  }));

  // The listeners are read separately, because they live in many
  // different service options.
  const listeners = await readListeners(opts);

  return {
    kind: 'known',
    value: {
      interfaces,
      listeners,
      policies,
      limits: [
        'These are the DECLARED interfaces and policies. What is ' +
          'actually reachable is a separate question, and is not answered ' +
          'here.',
        'A declared listener is not necessarily running, and a running ' +
          'listener is not necessarily declared.',
        ...(DEPRECATED_PORT_OPTIONS.length > 0
          ? [
              `${DEPRECATED_PORT_OPTIONS.length} service(s) were not read ` +
                'because their port option has been renamed: ' +
                DEPRECATED_PORT_OPTIONS.map(
                  (d) => `${d.service} (${d.was})`,
                ).join(', ') +
                '.',
            ]
          : []),
      ],
    },
    evidence: 'evaluated',
    completeness: 'partial',
    unknownReason:
      'Only the services whose listening ports are declared as options ' +
      'are listed. A service that opens a port in another way is not ' +
      'visible here.',
  };
}

/**
 * Read the declared listeners.
 *
 * The services that declare a port are found by looking for the
 * well-known port options. This is a fixed list because Nix has no way
 * to ask "every option that is a port".
 */
/**
 * The services whose listening ports are read.
 *
 * Each entry names the option group, the service key inside it, and the
 * option that holds the port. The option is a plain key, not a path: a
 * path would cross another attrsOf boundary, whose keys are dynamic and
 * therefore cannot be walked with hasAttr.
 */
interface PortSpec {
  service: string;
  /** The top-level option group, e.g. "services". */
  group: string;
  /** The key inside the group. The group is an attrsOf, so this key is
   *  dynamic and cannot be walked. */
  key: string;
  /** The option inside the service's submodule. */
  field: string;
  /** The protocol the port serves. */
  protocol: string;
}

const PORT_SERVICES: PortSpec[] = [
  {
    service: 'openssh',
    group: 'services',
    key: 'openssh',
    field: 'ports',
    protocol: 'tcp',
  },
  {
    service: 'nginx',
    group: 'services',
    key: 'nginx',
    field: 'listen',
    protocol: 'tcp',
  },
  {
    service: 'prometheus',
    group: 'services',
    key: 'prometheus',
    field: 'port',
    protocol: 'tcp',
  },
  {
    service: 'grafana',
    group: 'services',
    key: 'grafana',
    field: 'port',
    protocol: 'tcp',
  },
  {
    service: 'minio',
    group: 'services',
    key: 'minio',
    field: 'port',
    protocol: 'tcp',
  },
  {
    service: 'syncthing',
    group: 'services',
    key: 'syncthing',
    field: 'port',
    protocol: 'tcp',
  },
];

/**
 * Services whose port option has been RENAMED in current nixpkgs.
 *
 * They are listed here rather than read, because selecting an obsolete
 * option THROWS, and `tryEval` does not catch a throw that happens while
 * an obsolete option is being selected. One deprecated service would
 * otherwise take the whole evaluation down.
 *
 * The list is explicit and dated, so it can be revisited when nixpkgs
 * changes again.
 */
const DEPRECATED_PORT_OPTIONS: Array<{
  service: string;
  was: string;
  now: string;
}> = [
  {
    service: 'redis',
    was: 'services.redis.port',
    now: 'services.redis.servers."".port',
  },
  {
    service: 'postgresql',
    was: 'services.postgresql.port',
    now: 'services.postgresql.settings.port',
  },
];

/**
 * Read the declared listeners.
 *
 * Every service is read in ONE evaluation. Reading them one at a time
 * means one Nix process per service, which is slow enough to be
 * noticeable in the UI.
 */
async function readListeners(opts: SystemOptions): Promise<NetworkListener[]> {
  const specs = PORT_SERVICES.map(
    (s) =>
      `{ service = "${s.service}"; protocol = "${s.protocol}"; ` +
      `group = "${s.group}"; key = "${s.key}"; field = "${s.field}"; }`,
  ).join(' ');

  const applyFn =
    [
      'cfg: let',
      '  read = spec:',
      '    let',
      '      hasGroup = builtins.hasAttr spec.group cfg.config;',
      '      grp = if hasGroup then builtins.getAttr spec.group cfg.config else {};',
      '      hasKey = builtins.hasAttr spec.key grp;',
      '      sub = if hasKey then builtins.getAttr spec.key grp else null;',
      '      hasField = sub != null && builtins.hasAttr spec.field sub;',
      '      t = if hasField',
      '             then builtins.tryEval (builtins.getAttr spec.field sub)',
      '             else { success = false; value = null; };',
      '    in if t.success',
      '         then { service = spec.service; protocol = spec.protocol; value = t.value; }',
      '         else null;',
      'in builtins.map (s: (builtins.tryEval (read s)).value) [ ',
    ].join(' ') +
    specs +
    ' ]';

  const outcome = await evalConfig(opts, applyFn);
  if (outcome.kind !== 'known') {
    console.error(
      'FAIL:',
      outcome.kind === 'error' ? outcome.message : outcome.reason,
    );
    return [];
  }

  const raw = outcome.value as Array<{
    service: string;
    protocol: string;
    value: unknown;
  }> | null;

  if (!Array.isArray(raw)) return [];

  const listeners: NetworkListener[] = [];
  for (const entry of raw) {
    if (entry === null || entry === undefined) continue;
    const value = entry.value;

    // A port may be a number, a list of numbers, or a richer structure
    // (nginx uses a list of attribute sets).
    if (typeof value === 'number') {
      listeners.push({
        service: entry.service,
        protocol: entry.protocol,
        port: value,
      });
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'number') {
          listeners.push({
            service: entry.service,
            protocol: entry.protocol,
            port: item,
          });
        } else if (item && typeof item === 'object') {
          const e = item as Record<string, unknown>;
          if (typeof e.port === 'number') {
            listeners.push({
              service: entry.service,
              protocol: entry.protocol,
              port: e.port,
              address: typeof e.addr === 'string' ? e.addr : undefined,
            });
          }
        }
      }
      continue;
    }
    if (value && typeof value === 'object') {
      const e = value as Record<string, unknown>;
      if (typeof e.port === 'number') {
        listeners.push({
          service: entry.service,
          protocol: entry.protocol,
          port: e.port,
          address: typeof e.addr === 'string' ? e.addr : undefined,
        });
      }
    }
  }

  return listeners;
}

/**
 * Read the declared storage configuration.
 *
 * The volumes and devices come from the configuration. What is ACTUALLY
 * mounted is a separate question: the configuration says what should be
 * mounted, not what is.
 */
export async function readStorageView(
  opts: SystemOptions,
): Promise<Outcome<StorageView>> {
  const applyFn = [
    'cfg: let',
    // `tryEval` does NOT catch a missing-attribute SELECTION, so an
    // option that may not exist is checked with hasAttr first.
    '  hasFs = builtins.hasAttr "fileSystems" cfg.config;',
    '  fsSafe = if hasFs then builtins.tryEval cfg.config.fileSystems else { success = false; value = {}; };',
    '  fs = if fsSafe.success then fsSafe.value else {};',
    '  hasDisks = builtins.hasAttr "disks" cfg.config;',
    '  disksSafe = if hasDisks then builtins.tryEval cfg.config.disks else { success = false; value = {}; };',
    '  disks = if disksSafe.success then disksSafe.value else {};',
    '  volumes = builtins.mapAttrs (mount: v: {',
    '    device = v.device or null;',
    '    fsType = v.fsType or null;',
    '    enable = v.enable or null;',
    '    readOnly = v.readOnly or null;',
    '  }) fs;',
    '  devices = builtins.mapAttrs (path: d: {',
    '    type = d.type or null;',
    '    size = d.size or null;',
    '    fsType = d.fsType or null;',
    '  }) disks;',
    '  hasData = builtins.hasAttr "dataDir" cfg.config.environment;',
    '  dataSafe = if hasData then builtins.tryEval cfg.config.environment.dataDir else { success = false; value = []; };',
    '  dataDirs = if dataSafe.success then dataSafe.value else [];',
    'in { volumes = volumes; devices = devices; dataDirs = dataDirs; }',
  ].join(' ');

  const outcome = await evalConfig(opts, applyFn);
  if (outcome.kind !== 'known') return outcome;

  const raw = outcome.value as {
    volumes?: Record<
      string,
      {
        device?: string;
        fsType?: string;
        enable?: boolean;
        readOnly?: boolean;
      }
    >;
    devices?: Record<string, { type?: string; size?: string; fsType?: string }>;
    dataDirs?: string[];
  };

  const volumes: StorageVolume[] = Object.entries(raw.volumes ?? {}).map(
    ([mountPoint, v]) => ({
      mountPoint,
      device: v.device ?? undefined,
      fsType: v.fsType ?? undefined,
      enable: v.enable ?? undefined,
      readOnly: v.readOnly ?? undefined,
    }),
  );

  const devices: StorageDevice[] = Object.entries(raw.devices ?? {}).map(
    ([path, d]) => ({
      path,
      type: d.type ?? undefined,
      size: d.size ?? undefined,
      fsType: d.fsType ?? undefined,
    }),
  );

  return {
    kind: 'known',
    value: {
      volumes,
      devices,
      dataDirs: raw.dataDirs ?? [],
      limits: [
        'These are the DECLARED volumes and devices. What is actually ' +
          'mounted, and on which physical device, is a separate question ' +
          'that is not answered here.',
        'A declared volume does not mean the data is safe, and a volume ' +
          'with no backup policy has no recovery path.',
      ],
    },
    evidence: 'evaluated',
    completeness: 'partial',
    unknownReason:
      'Only the volumes and devices the configuration declares are shown. ' +
      'The physical device a volume lives on is not known from the ' +
      'configuration alone.',
  };
}

/** Evaluate an expression against the configuration inside Nix. */
async function evalConfig(
  opts: SystemOptions,
  applyFn: string,
): Promise<Outcome<unknown>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(
    nix,
    [
      'eval',
      '--json',
      '--show-trace',
      // The `path:` prefix anchors the flake reference to the current
      // directory; a bare `.#attr` resolves against the git repository.
      `path:.#${opts.attribute}`,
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
    const combined = `${result.stderr}\n${result.stdout}`;
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message:
        combined
          .split('\n')
          .find((l) => l.trim().startsWith('error:'))
          ?.replace(/^error:\s*/, '') ?? 'Evaluation failed',
      detail: combined.split('\n').slice(0, 12).join('\n'),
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
      message: 'Could not parse the evaluation output.',
      detail: err instanceof Error ? err.message : String(err),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }
}
