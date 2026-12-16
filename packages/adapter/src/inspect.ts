/**
 * Inspection operations against a Nix project.
 *
 * Design rules taken directly from the report:
 *  - Every operation is bounded (timeout) and cancellable.
 *  - Import-from-derivation is prohibited during inspection, so inspecting a
 *    project never triggers a build (report §3.4, Appendix D.2).
 *  - Failures are returned as structured outcomes, never as exceptions
 *    escaping to the UI (Appendix D.1).
 *  - Values that Nix cannot represent in JSON are reported as opaque
 *    rather than coerced (report §3.3).
 */

import type {
  AttrPath,
  Definition,
  Generation,
  ModuleNode,
  OptionValue,
  Outcome,
  PackageRef,
  PackageScope,
  ProjectRef,
  StoreObject,
} from '@nixcanvas/protocol';
import { ExecError, resolveNix, run } from './exec.ts';

export interface InspectOptions {
  project: ProjectRef;
  /** Directory used as cwd for Nix invocations. */
  cwd: string;
  /** The `nix` binary. */
  nix?: string;
  timeoutMs?: number;
  /** Abort signal for cancellation. */
  signal?: AbortSignal;
  /**
   * Extra flags for the evaluator. Defaults to prohibiting IFD so that
   * inspection never causes a build.
   */
  evalFlags?: string[];
}

const DEFAULT_TIMEOUT = 180_000;

/**
 * The evaluation environment.
 *
 * `allow-import-from-derivation = false` is the single most important
 * setting here: without it, evaluating an option could trigger a build,
 * turning a read-only inspection into a side effect (report §3.4, and the
 * acceptance case "Confirm normal inspector never triggers unrestricted
 * builds").
 */
function inspectionEnv(extra?: string[]): Record<string, string> {
  const existing = process.env.NIX_CONFIG ?? '';
  const lines = existing
    .split('\n')
    .filter(
      (l) =>
        l.trim() !== '' && !l.trim().startsWith('allow-import-from-derivation'),
    );
  lines.push('allow-import-from-derivation = false');
  if (extra) lines.push(...extra);
  return { NIX_CONFIG: lines.join('\n') };
}

function installable(project: ProjectRef): string {
  const attr = project.attribute ?? 'nixosConfigurations.host';
  // The `path:` prefix is REQUIRED. A bare `.#attr` is resolved against the
  // enclosing GIT REPOSITORY, not against the current directory: inside a
  // repository, Nix looks for the flake at the repository root and then
  // walks up, which finds the wrong flake or fails with "not tracked by
  // Git". `path:` anchors the reference to the current directory.
  return `path:.#${attr}`;
}

/**
 * Run `nix eval --json <installable> --apply <fn>` and parse the result.
 *
 * Two things about Nix force this design:
 *
 *  1. `nix eval --expr` treats its argument as a PATH, not as a flake
 *     reference. A flake installable like `.#nixosConfigurations.host` must
 *     be the positional target, and any further selection must go through
 *     `--apply`.
 *
 *  2. Nix is LAZY. Selecting an option's `default` or an unset option's
 *     `value` can throw when forced (report §3.3). Every read of a
 *     potentially-throwing attribute is therefore wrapped in `tryEval`, and
 *     a failed read becomes an explicit "unknown" rather than an error that
 *     takes down the whole query.
 */
async function evalJson(
  opts: InspectOptions,
  applyFn: string,
): Promise<Outcome<unknown>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(
    nix,
    [
      'eval',
      '--json',
      '--show-trace',
      installable(opts.project),
      '--apply',
      applyFn,
    ],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT,
      env: inspectionEnv(opts.evalFlags),
    },
  );

  if (!result.ok) {
    const combined = `${result.stderr}\n${result.stdout}`;
    if (result.timedOut) {
      return {
        kind: 'error',
        category: 'timeout',
        message: `Evaluation timed out after ${opts.timeoutMs ?? DEFAULT_TIMEOUT}ms`,
        evidence: 'evaluated',
        completeness: 'error',
      };
    }
    return {
      kind: 'error',
      category: classifyEvalError(combined),
      message: firstErrorLine(combined) ?? 'Evaluation failed',
      detail: trimDetail(combined),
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
    // Nix's JSON conversion fails when the value contains something that
    // is not representable in JSON — a function, a path with context, or a
    // lazily-throwing field. That is an UNSUPPORTED REPRESENTATION, not a
    // failed query. The report is explicit: "Custom coercion and opaque
    // values | Preserve source; do not force into JSON" (§3.2), and an
    // unsupported representation is one of the defined result kinds (§3.3).
    return {
      kind: 'unknown',
      reason:
        'The value cannot be represented as JSON (it contains a function, a ' +
        'path with context, or a lazily-failing field). This is an ' +
        'unsupported representation, not a failed query.',
      evidence: 'evaluated',
      completeness: 'unsupported',
    };
  }
}

function classifyEvalError(
  stderr: string,
): 'evaluation-failed' | 'not-found' | 'unsupported' | 'internal' {
  const s = stderr.toLowerCase();
  // Nix reports a missing flake attribute as "does not provide attribute",
  // and a missing option as "does not exist" / "has no attribute".
  if (
    s.includes('does not provide attribute') ||
    s.includes('does not exist') ||
    s.includes('has no attribute') ||
    s.includes('attribute missing')
  )
    return 'not-found';
  if (s.includes('experimental') && s.includes('disabled'))
    return 'unsupported';
  if (s.includes('error:') || s.includes('assertion failed'))
    return 'evaluation-failed';
  return 'internal';
}

function firstErrorLine(text: string): string | null {
  const m = text.match(/^error:.*$/m);
  return m ? m[0].replace(/^error:\s*/, '') : null;
}

function trimDetail(text: string): string {
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  return lines.slice(0, 40).join('\n');
}

/** Convert a JSON value into the inspector's OptionValue shape. */
export function toOptionValue(value: unknown): OptionValue {
  if (value === null) return { kind: 'scalar', value: null };
  if (typeof value === 'boolean') return { kind: 'scalar', value };
  if (typeof value === 'number') return { kind: 'scalar', value };
  if (typeof value === 'string') return { kind: 'scalar', value };
  if (Array.isArray(value)) {
    return { kind: 'list', value: value.map(toOptionValue) };
  }
  if (typeof value === 'object') {
    const out: Record<string, OptionValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = toOptionValue(v);
    }
    return { kind: 'set', value: out };
  }
  return { kind: 'opaque', reason: `Unsupported JSON type: ${typeof value}` };
}

/**
 * Inspect a single option.
 *
 * Returns the effective value, the declared default, and every definition
 * that contributed — so the UI can show *why* a value is what it is, not
 * just what it is (report §4.1).
 */
export async function inspectOption(
  opts: InspectOptions,
  path: AttrPath,
): Promise<
  Outcome<{
    path: AttrPath;
    description: string;
    type: string;
    readOnly: boolean;
    default?: OptionValue;
    value: OptionValue;
    definitions: Definition[];
    declarations: string[];
  }>
> {
  // Attribute paths are segment arrays. A segment containing a dot is ONE
  // key, never two (report B-36).
  const pathExpr = path.map(quoteSegment).join('.');

  // Everything is read through tryEval, because Nix is lazy: forcing an
  // unset option's value, or an option's `default`, can throw (report §3.3).
  //
  // The `tryEval` must wrap the *selection* itself, not just the later
  // attribute access: `cfg.options.a.b` throws during selection when the
  // path does not exist, and a lazy `let` binding would propagate that
  // throw past the guard. So each path is resolved by a function whose
  // whole body is inside `tryEval`.
  // Nix's `tryEval` is SHALLOW: it catches errors raised while forcing a
  // VALUE, but a missing-attribute SELECTION throws outside the guard
  // (verified against the pinned evaluator). So attribute paths are walked
  // with an explicit hasAttr/getAttr ladder, and tryEval is used only for
  // the final value forcing. This is the report's §3.3 warning taken
  // literally.
  const segments = path.map(quoteSegment);
  // The walk returns a SENTINEL, not null: `null` is a legal value in Nix,
  // so it cannot mean "missing". An attribute set carrying `__missing` is
  // used instead, because `builtins.hasAttr` on null throws, while on an
  // attrset it is simply false.
  const walk = `  walk = root: segs: builtins.foldl' (acc: s: if builtins.isAttrs acc && builtins.hasAttr s acc then builtins.getAttr s acc else { __missing = true; }) root segs;`;

  const applyFn = [
    `cfg: let`,
    // Walk the option tree and the config tree safely.
    `  optRoot = cfg.options;`,
    `  cfgRoot = cfg.config;`,
    walk,
    // Segment names must be JSON strings, not Nix identifiers: a segment
    // like `demo.local` is a string, and a segment like `1numeric` is not
    // a valid Nix variable name.
    `  optSel = walk optRoot [ ${path.map((s) => JSON.stringify(s)).join(' ')} ];`,
    `  cfgSel = walk cfgRoot [ ${path.map((s) => JSON.stringify(s)).join(' ')} ];`,
    // Forcing the selected values may still throw; tryEval catches those.
    // `hasAttr` requires an attribute set. A selected value can be a
    // string, a list, or null, so the check must be guarded by isAttrs.
    `  optMissing = builtins.isAttrs optSel && builtins.hasAttr "__missing" optSel;`,
    `  cfgMissing = builtins.isAttrs cfgSel && builtins.hasAttr "__missing" cfgSel;`,
    `  optTry = if optMissing then { success = false; value = {}; } else builtins.tryEval optSel;`,
    `  cfgTry = if cfgMissing then { success = false; value = null; } else builtins.tryEval cfgSel;`,
    `  optOk = optTry.success;`,
    `  valOk = cfgTry.success;`,
    `  opt = if optOk then optTry.value else {};`,
    `  val = if valOk then cfgTry.value else null;`,
    // Optional attributes of an option need hasAttr guards too.
    `  hasDecls = builtins.hasAttr "declarations" opt;`,
    `  hasDesc = builtins.hasAttr "description" opt;`,
    `  hasType = builtins.hasAttr "type" opt;`,
    `  hasDefs = builtins.hasAttr "definitionsWithLocations" opt;`,
    `  hasDef = builtins.hasAttr "default" opt;`,
    `  decls = if hasDecls then builtins.tryEval opt.declarations else { success = false; value = []; };`,
    `  declList = if decls.success then decls.value else [];`,
    `  descTry = if hasDesc then builtins.tryEval opt.description else { success = false; value = ""; };`,
    `  typeTry = if hasType then builtins.tryEval opt.type.description else { success = false; value = ""; };`,
    `  defTry = if hasDefs then builtins.tryEval opt.definitionsWithLocations else { success = false; value = []; };`,
    `  defTry2 = if hasDef then builtins.tryEval opt.default else { success = false; value = null; };`,
    // JSON CONVERSION can throw even when the value itself evaluates fine
    // (a function, a path with context, a lazily-failing field inside a
    // subtree). Converting to JSON INSIDE Nix, under tryEval, keeps that
    // failure local: the rest of the answer survives and the value is
    // reported as an unsupported representation.
    // A RECURSIVE safe projection. Reading a whole subtree forces every
    // option inside it, and an option with no value defined throws when
    // forced (for example
    // services.nginx.virtualHosts."x".sslCertificate). At every level we
    // tryEval the traversal and the JSON conversion, so one unset field
    // cannot destroy the whole answer. A field that cannot be represented
    // becomes the sentinel "__opaque__" rather than an error.
    `  safe = v: let`,
    `      tv = builtins.tryEval v;`,
    `      tvt = builtins.tryEval (builtins.typeOf v);`,
    `    in if !tv.success then "__opaque__" else`,
    `      let t = if tvt.success then tvt.value else "";`,
    `          j = builtins.tryEval (builtins.fromJSON (builtins.toJSON tv.value));`,
    `      in if t == "set" then`,
    `           builtins.mapAttrs (n: x: safe x) tv.value`,
    `         else if t == "list" then`,
    `           map safe tv.value`,
    `         else if j.success then j.value else "__opaque__";`,
    `  valJson = if valOk then builtins.tryEval (safe val) else { success = false; value = null; };`,
    `in {`,
    `  found = optOk || valOk;`,
    `  fromOption = optOk;`,
    `  description = if descTry.success then descTry.value else "";`,
    `  type = if typeTry.success then typeTry.value else (if valOk then "value at a config path (not a declared option)" else "");`,
    `  readOnly = false;`,
    `  declarations = if decls.success then declList else [];`,
    `  definitions = if defTry.success then defTry.value else [];`,
    `  hasDefault = defTry2.success;`,
    `  default = if defTry2.success then defTry2.value else null;`,
    `  hasValue = valOk;`,
    `  valueJson = if valJson.success then valJson.value else null;`,
    `  valueSupported = valJson.success;`,
    `}`,
  ].join(' ');

  const outcome = await evalJson(opts, applyFn);
  if (outcome.kind !== 'known') return outcome as never;

  const raw = outcome.value as Record<string, unknown>;

  if (raw.found !== true) {
    return {
      kind: 'error',
      category: 'not-found',
      message: `The option \`${path.join('.')}\` does not exist in this configuration.`,
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  // `valueJson` is the value already converted to JSON inside Nix, so it
  // is safe to read here. `valueSupported` is false when Nix could not
  // represent the value, which is an explicit "unsupported representation",
  // not an error and not a value we may invent.
  const value: OptionValue =
    raw.valueSupported !== true
      ? raw.hasValue === true
        ? {
            kind: 'opaque',
            reason: 'This value cannot be represented as JSON.',
          }
        : { kind: 'unset' }
      : raw.valueJson !== undefined
        ? toOptionValue(raw.valueJson)
        : { kind: 'unset' };

  const definitions: Definition[] = Array.isArray(raw.definitions)
    ? (raw.definitions as Array<Record<string, unknown>>).map((d) => ({
        file: String(d.file ?? 'unknown'),
        description: String(d.description ?? ''),
        priority: Number(d.priority ?? 0),
        value: d.value === undefined ? undefined : toOptionValue(d.value),
        path: Array.isArray(d.path) ? (d.path as string[]) : undefined,
      }))
    : [];

  return {
    kind: 'known',
    value: {
      path,
      description: String(raw.description ?? ''),
      type: String(raw.type ?? ''),
      readOnly: Boolean(raw.readOnly),
      default:
        raw.hasDefault === true && raw.default !== undefined
          ? toOptionValue(raw.default)
          : undefined,
      value,
      definitions,
      declarations: Array.isArray(raw.declarations)
        ? (raw.declarations as string[]).map(String)
        : [],
    },
    evidence: 'evaluated',
    completeness: definitions.length > 0 ? 'complete' : 'partial',
    unknownReason:
      definitions.length === 0
        ? 'No definitions were reported for this option; it may be unset or inherited from a default.'
        : undefined,
  };
}

/**
 * Quote one attribute-path segment.
 *
 * Nix identifier rules, verified against the pinned evaluator:
 *   - `[A-Za-z_][A-Za-z0-9_'-]*` is a valid unquoted attribute name
 *     (apostrophes and dashes ARE allowed).
 *   - Anything else must be quoted.
 *   - A name containing a dot MUST be quoted, otherwise `{ listen.port = 1; }`
 *     creates a NESTED set `listen.port`, not a literal dotted key. This is
 *     the B-36 rule: attribute paths are segment arrays and a segment may
 *     contain a dot.
 */
export function quoteSegment(segment: string): string {
  return /^[A-Za-z_][A-Za-z0-9_'-]*$/.test(segment)
    ? segment
    : JSON.stringify(segment);
}

/**
 * Read the module import graph.
 *
 * The graph lives on the `lib.evalModules` result and is preserved through
 * `extendModules` and `eval-config.nix`'s `withExtraAttrs`, so
 * `.#nixosConfigurations.<host>.graph` is the accessor. This was verified
 * against the pinned nixpkgs revision; the adapter still handles absence
 * gracefully because the attribute is not part of a stable interface.
 */
export async function inspectModuleGraph(
  opts: InspectOptions,
): Promise<Outcome<ModuleNode[]>> {
  const outcome = await evalJson(opts, 'cfg: cfg.graph');
  if (outcome.kind !== 'known') {
    if (outcome.kind === 'error' && outcome.category === 'not-found') {
      return {
        kind: 'unknown',
        reason:
          'This Nixpkgs revision does not expose the module import graph via ' +
          '`.graph`. The source view remains available.',
        evidence: 'evaluated',
        completeness: 'unsupported',
      };
    }
    return outcome as never;
  }

  const raw = outcome.value;
  if (!Array.isArray(raw)) {
    return {
      kind: 'unknown',
      reason: 'The module graph was not an array as expected.',
      evidence: 'evaluated',
      completeness: 'partial',
    };
  }

  const nodes: ModuleNode[] = raw.map((entry) => {
    const e = entry as Record<string, unknown>;
    // `imports` is a list of nested ModuleGraph objects, NOT a list of keys.
    // We flatten them to their `key` so an edge can be drawn from one module
    // to another.
    const imports = Array.isArray(e.imports)
      ? (e.imports as Array<Record<string, unknown>>)
          .map((imp) => String(imp?.key ?? ''))
          .filter((k) => k !== '')
      : [];
    return {
      key: String(e.key ?? ''),
      file: String(e.file ?? ''),
      disabled: Boolean(e.disabled),
      imports,
    };
  });

  return {
    kind: 'known',
    value: nodes,
    evidence: 'evaluated',
    completeness: 'complete',
  };
}

/**
 * Inventory packages across the scopes that can be observed.
 *
 * The report insists scopes stay separate: there is no single universal
 * "installed packages" list (report §6.1). We therefore report each scope
 * separately and never merge them into one number.
 */
export async function inspectPackages(
  opts: InspectOptions,
): Promise<Outcome<{ packages: PackageRef[]; scopes: PackageScope[] }>> {
  const scopes: PackageScope[] = [];
  const packages: PackageRef[] = [];

  // --- explicit system packages -----------------------------------------
  // The package list is projected INSIDE Nix. Evaluating the raw list
  // would force every derivation and then fail JSON conversion, because a
  // derivation is not a JSON value. Projecting to the fields we actually
  // need keeps the read cheap and the output serialisable.
  const systemPackages = await evalJson(
    opts,
    'cfg: map (p: { name = p.pname or p.name or "?"; version = p.version or ""; }) cfg.config.environment.systemPackages',
  );
  if (systemPackages.kind === 'known') {
    scopes.push('system-packages');
    const list = Array.isArray(systemPackages.value)
      ? systemPackages.value
      : [];
    for (const entry of list) {
      packages.push(describePackage(entry, 'system-packages'));
    }
  } else if (systemPackages.kind === 'error') {
    return systemPackages as never;
  }

  // --- home manager packages (only when the option exists) --------------
  const hm = await evalJson(
    opts,
    'cfg: map (p: { name = p.pname or p.name or "?"; version = p.version or ""; }) cfg.config.home.packages',
  );
  if (hm.kind === 'known' && Array.isArray(hm.value)) {
    scopes.push('home-manager');
    for (const entry of hm.value) {
      packages.push(describePackage(entry, 'home-manager'));
    }
  }

  return {
    kind: 'known',
    value: { packages, scopes },
    evidence: 'evaluated',
    completeness: 'partial',
    unknownReason:
      'Only scopes directly observable from the evaluated configuration are ' +
      'reported. Profile, development-environment, and external-installation ' +
      'scopes are not covered by this operation.',
  };
}

/** Derive a PackageRef from an evaluated package projection. */
function describePackage(value: unknown, scope: PackageScope): PackageRef {
  if (typeof value === 'string') {
    return { name: value, scope, realised: false };
  }
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    const name =
      typeof v.name === 'string' && v.name !== '?'
        ? v.name
        : typeof v.pname === 'string'
          ? v.pname
          : '(unnamed)';
    const outPath = typeof v.outPath === 'string' ? v.outPath : undefined;
    const drvPath = typeof v.drvPath === 'string' ? v.drvPath : undefined;
    const version =
      typeof v.version === 'string' && v.version !== '' ? v.version : undefined;
    return {
      name,
      version,
      storePath: outPath,
      drvPath,
      scope,
      realised: Boolean(outPath),
    };
  }
  return { name: String(value), scope, realised: false };
}

/**
 * List the realised closure of a store path.
 *
 * `nix path-info` does not build missing paths, so anything absent is
 * reported as absent rather than silently omitted (report §18.2).
 */
export async function inspectClosure(
  opts: InspectOptions,
  storePath: string,
  jsonFormat = 2,
): Promise<Outcome<StoreObject[]>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(
    nix,
    [
      'path-info',
      '--recursive',
      '--json',
      // Nix 2.35 rejects `--json-format=N`; the value must be a separate
      // argument. Using the equals form fails with "unrecognised flag".
      '--json-format',
      String(jsonFormat),
      storePath,
    ],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT,
      env: inspectionEnv(opts.evalFlags),
    },
  );

  if (!result.ok) {
    return {
      kind: 'error',
      category: result.timedOut ? 'timeout' : 'not-found',
      message: `Could not read the closure of ${storePath}`,
      detail: trimDetail(result.stderr),
      evidence: 'realised',
      completeness: 'error',
    };
  }

  try {
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    // `--json-format 2` nests under { version, storeDir, info } and uses
    // BASE NAMES as keys, not full paths. We must rejoin them or every path
    // in the UI will be wrong.
    const storeDir =
      typeof parsed.storeDir === 'string' ? parsed.storeDir : '/nix/store';
    const info = (parsed.info ?? parsed) as Record<string, unknown>;
    const objects: StoreObject[] = Object.entries(info).map(([key, value]) => {
      const meta = (value ?? {}) as Record<string, unknown>;
      const path = key.startsWith('/') ? key : `${storeDir}/${key}`;
      return {
        path,
        exists: true,
        sizeBytes: typeof meta.size === 'number' ? meta.size : undefined,
        narSizeBytes:
          typeof meta.narSize === 'number' ? meta.narSize : undefined,
      };
    });
    return {
      kind: 'known',
      value: objects,
      evidence: 'realised',
      completeness: 'complete',
    };
  } catch (err) {
    return {
      kind: 'error',
      category: 'parse-failed',
      message: 'Could not parse `nix path-info` output',
      detail: `${err instanceof Error ? err.message : String(err)}`,
      evidence: 'realised',
      completeness: 'error',
    };
  }
}

/**
 * Explain why `dependency` is in the closure of `root`.
 *
 * `nix why-depends` shows a shortest path through the references graph and,
 * for each hop, the referencing file plus a highlighted byte-range excerpt.
 */
export async function inspectWhyDepends(
  opts: InspectOptions,
  root: string,
  dependency: string,
): Promise<Outcome<string[]>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(
    nix,
    ['why-depends', '--precise', root, dependency],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT,
      env: inspectionEnv(opts.evalFlags),
    },
  );

  if (!result.ok) {
    return {
      kind: 'error',
      category: 'not-found',
      message: `No reference path found from ${root} to ${dependency}`,
      detail: trimDetail(result.stderr),
      evidence: 'realised',
      completeness: 'error',
    };
  }
  return {
    kind: 'known',
    value: result.stdout.split('\n'),
    evidence: 'realised',
    completeness: 'complete',
  };
}

/** List profile generations. */
export async function inspectGenerations(
  opts: InspectOptions,
): Promise<Outcome<Generation[]>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(nix, ['profile', 'list'], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT,
    env: inspectionEnv(opts.evalFlags),
  });

  if (!result.ok) {
    return {
      kind: 'unknown',
      reason: 'No profiles are available on this host.',
      evidence: 'observed',
      completeness: 'unsupported',
    };
  }

  const generations = parseProfileList(result.stdout);
  return {
    kind: 'known',
    value: generations,
    evidence: 'observed',
    completeness: 'complete',
  };
}

/**
 * Parse `nix profile list` output.
 *
 * The `Index` column is deprecated in favour of `Name`, so we key on the
 * store paths and the flake attribute, and use Name when present.
 */
export function parseProfileList(stdout: string): Generation[] {
  const generations: Generation[] = [];
  let current: Generation | null = null;

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
    if (line.trim() === '') continue;

    const nameMatch = line.match(/^Name:\s+(.+)$/);
    const pathsMatch = line.match(/^Store paths:\s+(.+)$/);
    const name = nameMatch?.[1]?.trim();
    const rawPaths = pathsMatch?.[1]?.trim();

    if (name !== undefined) {
      if (current) generations.push(current);
      current = {
        id: generations.length,
        profile: name,
        storePaths: [],
      };
    } else if (rawPaths !== undefined && current) {
      current.storePaths = rawPaths
        ? rawPaths.split(/\s+/).filter((p) => p.startsWith('/nix/store/'))
        : [];
    }
  }
  if (current) generations.push(current);
  return generations;
}

/** List the flake's own outputs, to confirm the project evaluates. */
export async function inspectProject(
  opts: InspectOptions,
): Promise<Outcome<{ systems: string[] }>> {
  const nix = opts.nix ?? resolveNix();
  const result = await run(nix, ['flake', 'show', '--json', '--all-systems'], {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT,
    env: inspectionEnv(opts.evalFlags),
  });

  if (!result.ok) {
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message: 'The project flake did not evaluate',
      detail: trimDetail(result.stderr),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  try {
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    const nixosConfigurations = (parsed.nixosConfigurations ?? {}) as Record<
      string,
      unknown
    >;
    const systems = Object.keys(nixosConfigurations);
    return {
      kind: 'known',
      value: { systems },
      evidence: 'evaluated',
      completeness: 'complete',
    };
  } catch (err) {
    return {
      kind: 'error',
      category: 'parse-failed',
      message: 'Could not parse `nix flake show` output',
      detail: `${err instanceof Error ? err.message : String(err)}`,
      evidence: 'evaluated',
      completeness: 'error',
    };
  }
}

export { ExecError };
