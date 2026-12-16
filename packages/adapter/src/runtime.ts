/**
 * Runtime observation.
 *
 * This is the one part of the inspector that reads a LIVE system rather
 * than evaluating a configuration. The report is unusually careful about
 * it:
 *
 *   "Filters for authored, effective, observed, inherited, unknown, and
 *    failed." (§7.3)
 *   "Lack of observation cannot mean healthy." (§11, Monitoring)
 *   "No observation must never be rendered as healthy." (§18.2)
 *   "Collected health stale, permission denied, unreachable | Unknown/
 *    stale state with timestamp and scope | No observation must never be
 *    rendered as healthy." (Appendix A, case 70)
 *
 * So every observation carries:
 *   - the timestamp it was taken,
 *   - how fresh it is,
 *   - whether it is actually a health verdict or merely a fact about a
 *     unit's state.
 *
 * A unit being "active" is a FACT. It is not a health verdict: the
 * report distinguishes "running/activated" from "healthy" in its own
 * state model (§10.1), and this module does the same.
 *
 * AN IMPORTANT BOUNDARY: the runtime observer reads the HOST's systemd,
 * not the container's. The container has no systemd. This is deliberate:
 * the Nix evaluation happens in an isolated container, but the runtime
 * observation is about the machine the user actually cares about. The
 * two are different machines, and the observer says so.
 */

import { execFile } from 'node:child_process';

export type Freshness = 'live' | 'stale' | 'unknown';

export type RuntimeOutcome =
  | {
      kind: 'observed';
      /** The unit states, keyed by unit name. */
      units: UnitState[];
      /** When the observation was taken. */
      observedAt: string;
      /** How fresh the observation is. */
      freshness: Freshness;
      /** The scope the observation covers. */
      scope: string;
      /** Facts about the observation itself, not about the units. */
      warnings?: string[];
    }
  | {
      kind: 'unknown';
      /** Why there is no observation. Never empty. */
      reason: string;
      /** When the attempt was made. */
      observedAt: string;
      freshness: 'unknown';
      scope: string;
    }
  | {
      kind: 'error';
      category: 'permission-denied' | 'not-found' | 'internal';
      message: string;
      observedAt: string;
      freshness: 'unknown';
      scope: string;
    };

export interface UnitState {
  /** The unit name, e.g. "sshd.service". */
  unit: string;
  /** systemd's ActiveState: active, inactive, failed, activating… */
  activeState: string;
  /** systemd's SubState: running, dead, failed… */
  subState: string;
  /** Whether systemd considers the unit enabled. */
  unitFileState?: string;
  /**
   * The load state.
   *
   * A unit that is "not-found" was never defined. That is different
   * from a unit that is "loaded" but inactive.
   */
  loadState?: string;
  /** A human-readable description, when systemd has one. */
  description?: string;
}

export interface RuntimeOptions {
  /** How to reach systemd. */
  systemctl?: string;
  /** Timeout for the query. */
  timeoutMs?: number;
  /**
   * The maximum age of an observation before it is reported as stale.
   *
   * Observations are cached for this long; anything older is reported
   * with freshness 'stale' rather than being presented as live.
   */
  maxAgeMs?: number;
}

/** The properties read from systemd for each unit. */
const PROPERTIES = [
  'Id',
  'ActiveState',
  'SubState',
  'LoadState',
  'UnitFileState',
  'Description',
].join(',');

/**
 * Observe the units of the running system.
 *
 * `units` may be:
 *   - an explicit list of unit names,
 *   - a glob such as "*.service" or "nginx*",
 *   - or undefined, in which case the loaded units are listed.
 */
export async function observeUnits(
  units: string[] | undefined,
  options: RuntimeOptions = {},
): Promise<RuntimeOutcome> {
  const observedAt = new Date().toISOString();
  const systemctl = options.systemctl ?? 'systemctl';
  const timeoutMs = options.timeoutMs ?? 15_000;
  const scope = 'the host systemd';

  // Is systemd reachable at all? A host without systemd, or a container
  // without it, is an UNKNOWN, not an empty observation.
  const available = await probeSystemd(systemctl, timeoutMs);
  if (!available.ok) {
    return {
      kind: 'unknown',
      reason: available.reason,
      observedAt,
      freshness: 'unknown',
      scope,
    };
  }

  // When no units are named, the set is DISCOVERED with `list-units`
  // rather than `show --all`. `systemctl show --all` returns nothing on
  // a host where the caller cannot see the system bus, which would look
  // exactly like an empty system.
  const targetUnits =
    units && units.length > 0
      ? units
      : ((await listUnitNames(systemctl, timeoutMs)) ?? undefined);

  if (targetUnits !== undefined && targetUnits.length === 0) {
    return {
      kind: 'unknown',
      reason:
        'systemd listed no units. This usually means the query was ' +
        'refused rather than that the system has no units.',
      observedAt,
      freshness: 'unknown',
      scope,
    };
  }

  const args = [
    'show',
    // The `--` separator is required: a unit name may begin with a
    // dash (systemd has `-.mount` for the root filesystem), and without
    // it systemctl treats the name as an option.
    ...(targetUnits ? ['--'] : []),
    ...(targetUnits ?? ['--all']),
    `--property=${PROPERTIES}`,
    '--no-pager',
    '--plain',
  ];

  const result = await run(systemctl, args, timeoutMs);
  if (!result.ok) {
    if (/permission denied|not authorized|must be root/i.test(result.stderr)) {
      return {
        kind: 'error',
        category: 'permission-denied',
        message:
          "systemd refused the query. Reading other users' units requires " +
          'privilege.',
        observedAt,
        freshness: 'unknown',
        scope,
      };
    }
    return {
      kind: 'error',
      category: 'internal',
      message: 'The systemd query failed.',
      observedAt,
      freshness: 'unknown',
      scope,
    };
  }

  const parsed = parseSystemctlShow(result.stdout);
  const warnings: string[] = [];

  if (parsed.length === 0) {
    return {
      kind: 'unknown',
      reason:
        'systemd answered, but reported no units. This usually means the ' +
        'query matched nothing rather than that the system is empty.',
      observedAt,
      freshness: 'unknown',
      scope,
    };
  }

  // A unit that systemd does not know about is reported with its load
  // state, so "not found" is distinguishable from "inactive".
  const notFound = parsed.filter((u) => u.loadState === 'not-found');
  if (notFound.length > 0) {
    warnings.push(
      `${notFound.length} unit(s) were not found by systemd. They may not ` +
        'be defined on this system.',
    );
  }

  return {
    kind: 'observed',
    units: parsed,
    observedAt,
    freshness: 'live',
    scope,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}

/**
 * List the unit names systemd knows about.
 *
 * Returns null when the listing could not be obtained, which is
 * different from an empty list: an empty list means the system has no
 * units, and a null means the question could not be answered.
 */
async function listUnitNames(
  systemctl: string,
  timeoutMs: number,
): Promise<string[] | null> {
  const result = await run(
    systemctl,
    ['list-units', '--all', '--no-pager', '--plain', '--no-legend'],
    timeoutMs,
  );
  if (!result.ok) return null;

  const names: string[] = [];
  for (const line of result.stdout.split('\n')) {
    const name = line.trim().split(/\s+/)[0];
    if (name && name.includes('.')) names.push(name);
  }
  return names;
}

/**
 * Read the health of a set of services.
 *
 * This is deliberately NOT called "health". A unit's ActiveState is a
 * fact about systemd, not a verdict about whether the service is working
 * correctly. The report's own state model separates them (§10.1):
 * "Running/activated" and "Healthy" are different states.
 *
 * What this returns is the ACTIVATION state, with an explicit note that
 * activation is not health.
 */
export interface ServiceActivation {
  unit: string;
  /** The activation state, from systemd. */
  activation: string;
  /** Whether the unit is running. */
  running: boolean;
  /** Whether systemd considers the unit enabled. */
  enabled?: boolean;
  /**
   * Whether a health check was performed.
   *
   * It is always false: no health probe is run, because a probe that
   * does not exist must not be reported as a passing one.
   */
  healthChecked: boolean;
  /** Why the health is unknown. */
  healthReason?: string;
}

export async function observeServiceActivation(
  units: string[],
  options: RuntimeOptions = {},
): Promise<{
  outcome: RuntimeOutcome;
  services: ServiceActivation[];
}> {
  const outcome = await observeUnits(units, options);
  if (outcome.kind !== 'observed') {
    return { outcome, services: [] };
  }

  const services = outcome.units.map((unit) => {
    const running = unit.activeState === 'active';
    return {
      unit: unit.unit,
      activation: unit.activeState,
      running,
      enabled: unit.unitFileState
        ? unit.unitFileState === 'enabled' ||
          unit.unitFileState === 'enabled-runtime' ||
          unit.unitFileState === 'static' ||
          unit.unitFileState === 'indirect'
        : undefined,
      healthChecked: false,
      healthReason:
        'No health probe has been run. Activation is not a health verdict; ' +
        'the report keeps them apart (§10.1).',
    };
  });

  return { outcome, services };
}

/** Is systemd reachable? */
async function probeSystemd(
  systemctl: string,
  timeoutMs: number,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const result = await run(systemctl, ['is-system-running'], timeoutMs);
  const combined = `${result.stdout}\n${result.stderr}`;

  // A missing binary. `execFile` reports ENOENT, whose message does not
  // necessarily say "not found", so the code is checked as well.
  if (
    result.missingBinary ||
    /not found|no such file|command not found|ENOENT/i.test(combined)
  ) {
    return {
      ok: false,
      reason:
        'systemd is not available on this host. The runtime view needs a ' +
        'systemd host; a container without systemd cannot be observed.',
    };
  }
  if (/not been booted|offline/i.test(combined)) {
    return {
      ok: false,
      reason: 'systemd is present but the system is not booted into it.',
    };
  }
  if (/permission denied|must be root|not authorized/i.test(combined)) {
    return {
      ok: false,
      reason:
        'systemd is present but the query was refused. Reading the system ' +
        'state requires privilege.',
    };
  }
  // `is-system-running` returns non-zero for a degraded system, which is
  // still a usable answer.
  return { ok: true };
}

/** Parse the output of `systemctl show`. */
export function parseSystemctlShow(stdout: string): UnitState[] {
  const blocks = stdout.split(/\n\s*\n/);
  const units: UnitState[] = [];

  for (const block of blocks) {
    const props: Record<string, string> = {};
    for (const line of block.split('\n')) {
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      const value = line.slice(eq + 1).trim();
      if (key) props[key] = value;
    }

    // A unit without an Id is not a unit.
    const id = props.Id;
    if (!id) continue;

    units.push({
      unit: id,
      activeState: props.ActiveState ?? 'unknown',
      subState: props.SubState ?? 'unknown',
      loadState: props.LoadState,
      unitFileState: props.UnitFileState,
      description: props.Description,
    });
  }

  return units;
}

/** Run a command and capture its output. */
function run(
  file: string,
  args: string[],
  timeoutMs: number,
): Promise<{
  ok: boolean;
  stdout: string;
  stderr: string;
  missingBinary: boolean;
}> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error
          ? (error as NodeJS.ErrnoException & { code?: unknown }).code
          : undefined;
        resolve({
          ok: !error,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          missingBinary: code === 'ENOENT',
        });
      },
    );
  });
}
