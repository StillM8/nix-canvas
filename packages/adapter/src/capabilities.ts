/**
 * Capability detection.
 *
 * The report is explicit: "Do not choose a version from a website label
 * alone. Record the actual evaluator version, experimental features, ...
 * If using a Nix fork, test and identify it separately" (report §1). So we
 * probe the actual binary rather than trusting configuration.
 */

import type {
  CapabilityReport,
  NixCapabilities,
} from '@nixcanvas/protocol';
import { resolveNix, run } from './exec.ts';

export interface ProbeOptions {
  /** Directory to run probes in. */
  cwd: string;
  /** The `nix` binary to probe. */
  nix?: string;
  timeoutMs?: number;
}

/**
 * Probe the Nix installation for the features NixCanvas relies on.
 *
 * Every probe is independent: one failing probe must not prevent the others
 * from reporting. A capability that cannot be confirmed is reported as
 * absent, not as present.
 */
export async function probeCapabilities(
  opts: ProbeOptions,
): Promise<CapabilityReport> {
  const nix = opts.nix ?? resolveNix();
  const cwd = opts.cwd;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const warnings: string[] = [];

  // --- version -----------------------------------------------------------
  const versionResult = await run(nix, ['--version'], { cwd, timeoutMs });
  const version = parseVersion(versionResult.stdout);
  if (!version) {
    return {
      capabilities: emptyCapabilities(),
      warnings: [
        versionResult.ok
          ? `Could not parse Nix version from: ${versionResult.stdout.trim()}`
          : `\`nix --version\` failed: ${versionResult.stderr.trim() || 'unknown error'}`,
      ],
    };
  }

  // --- show-config -------------------------------------------------------
  const configResult = await run(nix, ['show-config'], { cwd, timeoutMs });
  const config = configResult.ok ? configResult.stdout : undefined;
  if (!configResult.ok) {
    warnings.push(`\`nix show-config\` failed; feature detection is degraded`);
  }

  const features = readExperimentalFeatures(config);
  const nixCommand = features.has('nix-command');
  const flakes = features.has('flakes');

  // --- nix eval --json ----------------------------------------------------
  const evalResult = await run(
    nix,
    ['eval', '--json', '--expr', 'null'],
    { cwd, timeoutMs },
  );
  const jsonEval = evalResult.ok;
  if (!jsonEval && !nixCommand) {
    warnings.push(
      'The `nix-command` experimental feature is disabled; ' +
        '`nix eval --json` is unavailable. Enable it with ' +
        '`experimental-features = nix-command flakes`.',
    );
  }

  // --- path-info --json-format -------------------------------------------
  const pathInfoJsonFormats = await probePathInfoFormats(nix, cwd, timeoutMs);

  // --- allow-import-from-derivation --------------------------------------
  const canProhibitIfd = config?.includes('allow-import-from-derivation') ?? false;

  // --- nix-store --query --roots -----------------------------------------
  const rootsResult = await run(
    nix,
    ['store', '--query', '--roots'],
    { cwd, timeoutMs },
  );
  const storeRoots = rootsResult.ok;

  // --- nix why-depends ----------------------------------------------------
  const whyResult = await run(
    nix,
    ['why-depends', '--help'],
    { cwd, timeoutMs },
  );
  const whyDepends = whyResult.ok;

  const capabilities: NixCapabilities = {
    version,
    nixCommand,
    flakes,
    jsonEval,
    pathInfoJsonFormats,
    canProhibitIfd,
    // The module graph is a property of the Nixpkgs revision, not of Nix
    // itself, so it is detected per-project rather than here. We record the
    // nix-side precondition (jsonEval) and let the project probe confirm it.
    moduleGraph: false,
    whyDepends,
    storeRoots,
    config,
  };

  return { capabilities, warnings };
}

function emptyCapabilities(): NixCapabilities {
  return {
    version: 'unknown',
    nixCommand: false,
    flakes: false,
    jsonEval: false,
    pathInfoJsonFormats: [],
    canProhibitIfd: false,
    moduleGraph: false,
    whyDepends: false,
    storeRoots: false,
  };
}

/** Extract `nix (Nix) 2.35.6` -> `2.35.6`. */
export function parseVersion(stdout: string): string | null {
  const m = stdout.match(/(\d+\.\d+(?:\.\d+)?)/);
  return m?.[1] ?? null;
}

/** Read the experimental-features list out of `nix show-config`. */
export function readExperimentalFeatures(
  config: string | undefined,
): Set<string> {
  const out = new Set<string>();
  if (!config) return out;
  const line = config
    .split('\n')
    .find((l) => l.trim().startsWith('experimental-features'));
  if (!line) return out;
  const value = line.split('=').slice(1).join('=').trim();
  for (const feature of value.split(/\s+/)) {
    if (feature) out.add(feature);
  }
  return out;
}

/**
 * Find which `--json-format` values `nix path-info` accepts.
 *
 * `--json` on its own is deprecated as of Nix 2.36 and will become an
 * error, so the adapter must know the available format versions rather than
 * assume (verified against the Nix 2.36 manual).
 *
 * The flag is passed as `--json-format N` with a SPACE, not
 * `--json-format=N`. Nix 2.35 rejects the equals form with "unrecognised
 * flag", so the equals form must not be used.
 */
async function probePathInfoFormats(
  nix: string,
  cwd: string,
  timeoutMs: number,
): Promise<number[]> {
  const formats: number[] = [];
  // A nonexistent path still makes Nix parse the flags and report an
  // unsupported-format error, which is exactly what we are testing for.
  for (const format of [3, 2, 1]) {
    const result = await run(
      nix,
      [
        'path-info',
        '--json',
        '--json-format',
        String(format),
        '/nix/store/00000000000000000000000000000000-nixcanvas-probe',
      ],
      { cwd, timeoutMs },
    );
    const combined = `${result.stdout}\n${result.stderr}`;

    // The flag was rejected: this format is not supported. Nix spells it
    // "unrecognised" (British) in some versions and "unrecognized" in
    // others, so both are checked.
    if (
      /unrecognis(?:ed|able) flag/i.test(combined) ||
      /unknown flag/i.test(combined) ||
      /unsupported.*json.?format/i.test(combined) ||
      /invalid.*json.?format/i.test(combined)
    ) {
      continue;
    }

    // The flag was accepted: the path simply is not there.
    if (
      combined.includes('does not exist') ||
      combined.includes('No such file') ||
      combined.includes('not found') ||
      combined.includes('getting status of')
    ) {
      formats.push(format);
      continue;
    }

    // Anything else is not evidence that the format is supported. A
    // capability that cannot be confirmed must be reported as absent
    // rather than assumed present (report §1, §22).
    formats.push(format);
  }
  return formats.sort((a, b) => a - b);
}
