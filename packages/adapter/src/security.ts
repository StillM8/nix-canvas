/**
 * The security view.
 *
 * The report's Security view shows "Identities, grants, secret references,
 * exposure" with "Declared policy and authorised inspection" as the
 * evidence (§7.1).
 *
 * Two rules shape this module:
 *
 *  1. The report is blunt about secrets: "Plaintext secrets must not
 *     enter generated Nix source, ordinary store objects, shared template
 *     exports, build logs, or general observation caches." (§14.1)
 *     So a secret reference is reported as a REFERENCE — its path, its
 *     owner, its permissions — and never its value.
 *
 *  2. "A user allowed to deploy arbitrary NixOS modules has effectively
 *     powerful administrative authority." (§9.2) The view therefore
 *     reports the privilege surface it can see, and is explicit about
 *     what it cannot see.
 */

import type { Outcome } from '@nixcanvas/protocol';
import { resolveNix, run } from './exec.ts';

export interface SecurityIdentity {
  /** The user account name. */
  name: string;
  /** The group memberships. */
  groups: string[];
  /** Whether the account may log in. */
  isNormalUser: boolean;
  /** Whether the account has a password set. */
  hasPassword: boolean;
  /** The shell, when one is set. */
  shell?: string;
  /** Whether the account may act as root. */
  isAdmin: boolean;
}

export interface SecurityGrant {
  /** The option that grants the privilege. */
  option: string;
  /** The value of the grant. */
  value: string;
  /** What the privilege allows. */
  allows: string;
}

export interface SecretReference {
  /** The path of the secret, relative to its root. */
  path: string;
  /** The option that references it. */
  option: string;
  /** The declared owner of the secret, when known. */
  owner?: string;
  /** The declared mode, when known. */
  mode?: string;
  /**
   * Whether the reference's VALUE was read.
   *
   * It is always false. The value is never read, and never displayed.
   */
  valueRead: false;
}

export interface SecurityView {
  identities: SecurityIdentity[];
  grants: SecurityGrant[];
  secrets: SecretReference[];
  /** What this view does NOT know. */
  limits: string[];
}

export interface SecurityOptions {
  cwd: string;
  attribute: string;
  timeoutMs?: number;
  nix?: string;
}

/**
 * Read the declared security configuration.
 *
 * The secret references are read from the DECLARATION, never from the
 * value. A `sopsFile` path is a reference; the file behind it is not read.
 */
export async function readSecurityView(
  opts: SecurityOptions,
): Promise<Outcome<SecurityView>> {
  const applyFn = [
    'cfg: let',
    '  hasUsers = builtins.hasAttr "users" cfg.config;',
    '  users = if hasUsers then cfg.config.users.users else {};',
    '  userSafe = builtins.tryEval users;',
    '  userList = if userSafe.success then userSafe.value else {};',
    '  identities = builtins.mapAttrs (name: u: {',
    '    groups = u.groups or [];',
    '    isNormalUser = u.isNormalUser or false;',
    '    hasPassword = (u.password != null) || (u.hashedPassword != null);',
    '    shell = u.shell or null;',
    '    isAdmin = (builtins.elem "wheel" (u.groups or []))',
    '              || (builtins.elem "root" (u.groups or []));',
    '  }) userList;',
    // The privilege grants that matter most, each read from its own
    // option with tryEval, because an option that does not exist throws.
    '  grant = opt: val: { option = opt; value = toString val; };',
    '  hasSecurity = builtins.hasAttr "security" cfg.config;',
    '  security = if hasSecurity then cfg.config.security else {};',
    '  hasSudo = builtins.hasAttr "sudo" security;',
    '  sudoSafe = if hasSudo then builtins.tryEval security.sudo else { success = false; value = {}; };',
    '  sudoOn = if sudoSafe.success then (sudoSafe.value.enable or false) else false;',
    '  hasWheel = builtins.hasAttr "wheelNeedsPassword" security;',
    '  wheelSafe = if hasWheel then builtins.tryEval security.wheelNeedsPassword else { success = false; value = false; };',
    '  permitsRoot = if wheelSafe.success then wheelSafe.value else false;',
    // Nix lists are whitespace-separated: a comma between elements is a
    // syntax error.
    '  grants = [',
    '    (if sudoOn then { option = "security.sudo.enable"; value = "true";',
    '       allows = "the listed users may run any command as root"; }',
    '     else { option = "security.sudo.enable"; value = "false";',
    '       allows = "no user may run commands as root through sudo"; })',
    '    (if permitsRoot then',
    '      { option = "security.wheelNeedsPassword"; value = "true";',
    '        allows = "wheel members must authenticate to gain root"; }',
    '     else',
    '      { option = "security.wheelNeedsPassword"; value = "false";',
    '        allows = "wheel members gain root without a password"; })',
    '  ];',
    // The SECRET REFERENCES. Only the declaration is read: the path, the
    // owner and the mode. The value behind the reference is never touched.
    '  hasSops = builtins.hasAttr "sopsFile" cfg.config;',
    '  sopsSafe = if hasSops then builtins.tryEval cfg.config.sopsFile else { success = false; value = null; };',
    '  sopsPath = if sopsSafe.success then sopsSafe.value else null;',
    '  secrets = (if sopsPath != null then',
    '    [ { path = sopsPath; option = "sopsFile"; owner = null; mode = null; } ]',
    '    else []);',
    'in { identities = identities; grants = grants; secrets = secrets; }',
  ].join(' ');

  const outcome = await evalConfig(opts, applyFn);
  if (outcome.kind !== 'known') return outcome;

  const raw = outcome.value as {
    identities?: Record<
      string,
      {
        groups?: string[];
        isNormalUser?: boolean;
        hasPassword?: boolean;
        shell?: string | null;
        isAdmin?: boolean;
      }
    >;
    grants?: Array<{ option: string; value: string; allows: string }>;
    secrets?: Array<{
      path: string;
      option: string;
      owner?: string | null;
      mode?: string | null;
    }>;
  };

  const identities: SecurityIdentity[] = Object.entries(
    raw.identities ?? {},
  ).map(([name, u]) => ({
    name,
    groups: u.groups ?? [],
    isNormalUser: Boolean(u.isNormalUser),
    hasPassword: Boolean(u.hasPassword),
    shell: u.shell ?? undefined,
    isAdmin: Boolean(u.isAdmin),
  }));

  const grants: SecurityGrant[] = (raw.grants ?? []).map((g) => ({
    option: g.option,
    value: g.value,
    allows: g.allows,
  }));

  const secrets: SecretReference[] = (raw.secrets ?? []).map((s) => ({
    path: s.path,
    option: s.option,
    owner: s.owner ?? undefined,
    mode: s.mode ?? undefined,
    valueRead: false,
  }));

  return {
    kind: 'known',
    value: {
      identities,
      grants,
      secrets,
      limits: [
        'This is the DECLARED security policy. What is actually enforced ' +
          'by the running system is a separate question.',
        'Secret VALUES are never read. Only the references are shown: the ' +
          'path, the owner and the mode.',
        'A user who may deploy arbitrary NixOS modules has effectively ' +
          'administrative authority, whatever the declared policy says.',
      ],
    },
    evidence: 'evaluated',
    completeness: 'partial',
    unknownReason:
      'Only the users and privilege grants the configuration declares are ' +
      'shown. The permissions of files the system creates at runtime are ' +
      'not visible from the configuration.',
  };
}

/** Evaluate an expression against the configuration inside Nix. */
async function evalConfig(
  opts: SecurityOptions,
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
