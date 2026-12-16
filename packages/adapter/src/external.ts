/**
 * The EXTERNAL INSTALLATIONS scope.
 *
 * The report's §6.1 lists this scope:
 *
 *   | External installations | OCI images, Flatpaks, language-managed
 *     packages, downloaded plugins | Their own manager or an explicit
 *     migration |
 *
 * The critical rule is the second column: an edit belongs to "their own
 * manager or an explicit migration". So this scope READS them and says
 * where an edit would belong — it never offers to edit them, because
 * these packages are not owned by the Nix configuration.
 *
 * Every source here is a DIFFERENT manager, and each one is detected
 * rather than assumed. A manager that is not installed is reported as
 * absent, not as an empty list.
 *
 * These are read from the HOST, not from the evaluated project: an OCI
 * image or a pip package is installed on the machine, not declared in a
 * flake.
 */

import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Outcome, PackageRef } from '@nixcanvas/protocol';

export interface ExternalScopeOptions {
  /** The host to inspect. Defaults to the local host. */
  host?: string;
  /** Where the managers are run from. */
  cwd?: string;
  /** The home directory, for the language managers. */
  home?: string;
  /** A timeout for each probe. */
  timeoutMs?: number;
}

export interface ExternalManager {
  /** The manager's name, as the report's scope names them. */
  kind: 'oci' | 'flatpak' | 'npm' | 'pip' | 'cargo' | 'gem';
  /** The command that lists the installations. */
  command: string;
  /** Whether the manager is present on this host. */
  available: boolean;
  /** The installations it reports. */
  packages: PackageRef[];
  /** Where an edit to one of these belongs. */
  editBelongs: string;
  /** Why the manager could not be read, when it could not. */
  reason?: string;
}

/**
 * The external managers, and where an edit to each belongs.
 *
 * The report is explicit that these are NOT Nix packages: they are owned
 * by their own manager.
 */
export const EXTERNAL_MANAGERS: Array<{
  kind: ExternalManager['kind'];
  command: string;
  /** The arguments that list the installations. */
  args: string[];
  editBelongs: string;
}> = [
  {
    kind: 'oci',
    command: 'podman',
    args: ['images', '--format', '{{.Repository}}:{{.Tag}}'],
    editBelongs:
      'The container manager. An edit belongs to the image definition or ' +
      'the compose file, not to the Nix configuration.',
  },
  {
    kind: 'oci',
    command: 'docker',
    args: ['images', '--format', '{{.Repository}}:{{.Tag}}'],
    editBelongs:
      'The container manager. An edit belongs to the image definition or ' +
      'the compose file, not to the Nix configuration.',
  },
  {
    kind: 'flatpak',
    command: 'flatpak',
    args: ['list', '--app', '--columns=application'],
    editBelongs:
      'Flatpak. An edit belongs to the Flatpak remote or a Flatpak ' +
      'manifest, not to the Nix configuration.',
  },
  {
    kind: 'npm',
    command: 'npm',
    args: ['ls', '-g', '--depth=0', '--json'],
    editBelongs:
      'The npm registry. An edit belongs to package.json and the lockfile, ' +
      'or to a migration into Nix.',
  },
  {
    kind: 'pip',
    command: 'pip',
    args: ['list', '--format=freeze'],
    editBelongs:
      'pip. An edit belongs to requirements.txt or pyproject.toml, or to a ' +
      'migration into Nix.',
  },
  {
    kind: 'cargo',
    command: 'cargo',
    args: ['install', '--list'],
    editBelongs:
      'cargo. An edit belongs to Cargo.toml, or to a migration into Nix.',
  },
  {
    kind: 'gem',
    command: 'gem',
    args: ['list', '--local'],
    editBelongs:
      'RubyGems. An edit belongs to the Gemfile, or to a migration into ' +
      'Nix.',
  },
];

/**
 * Read the external installations.
 *
 * Every manager is probed separately, so one that is missing does not
 * hide the others. The result says what it found AND where an edit to
 * each finding would belong.
 */
export async function readExternalScope(
  opts: ExternalScopeOptions = {},
): Promise<Outcome<{ managers: ExternalManager[] }>> {
  const { run } = await import('./exec.ts');
  const timeoutMs = opts.timeoutMs ?? 20_000;

  const managers: ExternalManager[] = [];

  for (const spec of EXTERNAL_MANAGERS) {
    const manager: ExternalManager = {
      kind: spec.kind,
      command: spec.command,
      available: false,
      packages: [],
      editBelongs: spec.editBelongs,
    };

    const result = await run(spec.command, spec.args, {
      cwd: opts.cwd ?? process.cwd(),
      timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });

    if (!result.ok) {
      // The command is not there, or it failed. Either way this manager
      // contributes nothing, and says so.
      const firstLine =
        result.stderr.split('\n').find((l) => l.trim() !== '') ??
        'unknown error';
      if (/not found|no such file|ENOENT/i.test(firstLine)) {
        manager.reason = 'The manager is not installed on this host.';
      } else if (/permission denied|cannot connect|socket/i.test(firstLine)) {
        manager.reason = `The manager is installed but could not be reached: ${firstLine}`;
      } else {
        manager.reason = `The manager could not be listed: ${firstLine}`;
      }
      managers.push(manager);
      continue;
    }

    manager.available = true;
    manager.packages = parseManagerOutput(spec.kind, result.stdout);
    managers.push(manager);
  }

  return {
    kind: 'known',
    value: { managers },
    evidence: 'observed',
    completeness: 'complete',
  };
}

/**
 * Parse a manager's listing.
 *
 * Each manager has its own format, so each is read on its own terms.
 * A line that cannot be understood is skipped rather than guessed at.
 */
export function parseManagerOutput(
  kind: ExternalManager['kind'],
  output: string,
): PackageRef[] {
  const packages: PackageRef[] = [];

  switch (kind) {
    case 'oci': {
      // `repository:tag`, one per line.
      for (const line of output.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        // A container image is named `repository:tag`, or
        // `repository@sha256:digest`. The repository is a name; the tag or
        // digest is the VERSION, and must not be part of the name.
        //
        // The digest form is checked first, because a digest may itself
        // contain a colon.
        const at = trimmed.lastIndexOf('@');
        if (at !== -1) {
          packages.push({
            name: trimmed.slice(0, at),
            version: trimmed.slice(at + 1),
            scope: 'external',
            realised: true,
            reason: 'installed by podman or docker',
          });
          continue;
        }
        // A colon only ends the repository when it is after the LAST
        // slash: `localhost:5000/image` is a registry, not a tag.
        const lastSlash = trimmed.lastIndexOf('/');
        const colon = trimmed.lastIndexOf(':');
        const hasTag = colon !== -1 && colon > lastSlash;
        const name = hasTag ? trimmed.slice(0, colon) : trimmed;
        const version = hasTag ? trimmed.slice(colon + 1) : '';
        packages.push({
          name,
          version: version || undefined,
          scope: 'external',
          realised: true,
          reason: `installed by ${'podman or docker'}`,
        });
      }
      return packages;
    }

    case 'flatpak': {
      for (const line of output.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        packages.push({
          name: trimmed,
          scope: 'external',
          realised: true,
          reason: 'installed by Flatpak',
        });
      }
      return packages;
    }

    case 'npm': {
      // `npm ls -g --json` gives an object keyed by package name.
      try {
        const parsed = JSON.parse(output) as {
          dependencies?: Record<string, { version?: string }>;
        };
        for (const [name, meta] of Object.entries(parsed.dependencies ?? {})) {
          packages.push({
            name,
            version: meta.version,
            scope: 'external',
            realised: true,
            reason: 'installed by npm',
          });
        }
      } catch {
        // Not JSON: fall back to reading the names.
        for (const line of output.split('\n')) {
          const trimmed = line.trim();
          if (trimmed === '' || !trimmed.includes('@')) continue;
          packages.push({
            name: trimmed,
            scope: 'external',
            realised: true,
            reason: 'installed by npm',
          });
        }
      }
      return packages;
    }

    case 'pip': {
      // `pip list --format=freeze` gives `name==version`, one per line.
      for (const line of output.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '' || trimmed.startsWith('#')) continue;
        const [name, version] = trimmed.split('==');
        if (!name) continue;
        packages.push({
          name: name.trim(),
          version: version?.trim(),
          scope: 'external',
          realised: true,
          reason: 'installed by pip',
        });
      }
      return packages;
    }

    case 'cargo': {
      // `cargo install --list` gives `name v1.2.3:` lines.
      for (const line of output.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '' || !trimmed.includes(' v')) continue;
        const match = trimmed.match(/^(\S+)\s+v(\S+?):$/);
        if (!match) continue;
        packages.push({
          name: match[1] ?? '',
          version: match[2],
          scope: 'external',
          realised: true,
          reason: 'installed by cargo',
        });
      }
      return packages;
    }

    case 'gem': {
      // `gem list --local` gives `name (1.2.3, 2020-01-01)` lines.
      for (const line of output.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        const match = trimmed.match(/^(\S+)\s+\(([^,)]+)/);
        if (!match) continue;
        packages.push({
          name: match[1] ?? '',
          version: match[2]?.trim(),
          scope: 'external',
          realised: true,
          reason: 'installed by RubyGems',
        });
      }
      return packages;
    }

    default:
      return packages;
  }
}

/**
 * The environment's own installations, read from the directories the
 * managers use.
 *
 * This is a fallback for a host where the manager's command is not
 * available but its state directory is: the directory still says what was
 * installed.
 */
export function readEnvironmentInstallations(
  home: string = homedir(),
): PackageRef[] {
  const packages: PackageRef[] = [];

  // The Python user site, which is where `pip install --user` puts things.
  const pyUser = join(home, '.local/lib');
  if (existsSync(pyUser)) {
    for (const entry of safeReaddir(pyUser)) {
      packages.push({
        name: entry,
        scope: 'external',
        realised: true,
        reason: 'in the Python user site',
      });
    }
  }

  // The npm global prefix.
  const npmGlobal = join(home, '.node_modules');
  if (existsSync(npmGlobal)) {
    for (const entry of safeReaddir(npmGlobal)) {
      if (entry.startsWith('.')) continue;
      packages.push({
        name: entry,
        scope: 'external',
        realised: true,
        reason: 'in the global npm directory',
      });
    }
  }

  return packages;
}

/** Read a directory, returning nothing rather than throwing. */
function safeReaddir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}
