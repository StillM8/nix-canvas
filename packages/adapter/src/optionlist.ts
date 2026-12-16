/**
 * Listing the OPTIONS that the editor may write.
 *
 * The editor's list of options used to be hard-coded in the client, which
 * meant it was a list of examples rather than a list of what the project
 * actually declares. This enumerates the real options, with their
 * DECLARED TYPES, and says which of them the editor may write.
 *
 * The report (§20.1) requires the supported subset to be published, and
 * requires that "unsupported regions stay source-owned and are never
 * flattened to their evaluated value" (B-45). So an option the editor
 * cannot write is LISTED as not writable, with the reason — it is not
 * hidden, and it is not offered for editing.
 *
 * The enumeration walks the option tree to a bounded depth. An unbounded
 * walk of a NixOS option tree would touch every option in the system,
 * which is thousands, and the editor does not need all of them.
 */

import type { AttrPath, Outcome } from '@nixcanvas/protocol';
import { quoteSegment } from './inspect.ts';
import { editabilityOf, type EditKind } from './managed.ts';

export interface EditableOption {
  /** The option's path, as segments. */
  path: AttrPath;
  /** The option's declared type. */
  type: string;
  /** The option's description. */
  description: string;
  /** Whether the editor may write it. */
  editable: boolean;
  /** The kind the editor would write, when it may. */
  kind?: EditKind;
  /** Why it may not, when it may not. */
  reason?: string;
  /** Where the option is declared. */
  declaredIn: string[];
  /** Whether the option is read-only. */
  readOnly: boolean;
}

export interface OptionListOptions {
  /** The project root. */
  cwd: string;
  /** The flake attribute. */
  attribute: string;
  /** The `nix` binary. */
  nix?: string;
  /** A timeout. */
  timeoutMs?: number;
  /** How deep into the option tree to walk. */
  maxDepth?: number;
  /** The roots to walk from. */
  roots?: string[];
}

/**
 * The option roots the editor walks.
 *
 * These are the parts of a NixOS configuration a person actually edits.
 * The whole option tree is thousands of options, most of them internal.
 */
export const DEFAULT_OPTION_ROOTS = [
  'networking',
  'time',
  'services',
  'environment',
  'users',
  'fonts',
  'security',
  'i18n',
  'locale',
  'nix',
];

/**
 * Enumerate the options the editor may write.
 *
 * The walk is done by Nix, not by walking the JSON afterwards: a Nix
 * expression collects the paths, the types and the descriptions in one
 * pass, which is far cheaper than asking about each option separately.
 */
export async function listEditableOptions(
  opts: OptionListOptions,
): Promise<Outcome<{ options: EditableOption[]; skipped: number }>> {
  const { run, resolveNix } = await import('./exec.ts');
  const nix = opts.nix ?? resolveNix();
  const maxDepth = opts.maxDepth ?? 2;
  const roots = opts.roots ?? DEFAULT_OPTION_ROOTS;

  // The walk. Each level collects the entries whose value is an ATTRIBUTE
  // SET, because those are the ones with options of their own.
  //
  // `tryEval` is used per level, because reading a subtree forces every
  // option inside it, and one unset option throws.
  const applyFn = [
    'cfg: let',
    `  roots = [ ${roots.map((r) => JSON.stringify(r)).join(' ')} ];`,
    `  maxDepth = ${maxDepth};`,
    // A LEAF option is one that has a `type`. A SET is a group of options
    // and has none, so it is distinguished by the absence of the
    // attribute rather than by a tryEval that might throw.
    '  isLeaf = value: builtins.isAttrs value && builtins.hasAttr "type" value;',
    // The description of an option, read safely.
    '  descOf = value:',
    '    let',
    '      has = builtins.isAttrs value && builtins.hasAttr "description" value;',
    '      tried = if has then builtins.tryEval value.description else { success = false; value = ""; };',
    '    in if tried.success then tried.value else "";',
    // The declared type of an option, read safely.
    '  typeOf = value:',
    '    let',
    '      has = builtins.isAttrs value && builtins.hasAttr "type" value;',
    '      tried = if has then builtins.tryEval value.type.description else { success = false; value = ""; };',
    '    in if tried.success then tried.value else "";',
    // Collect the options under one node.
    '  collect = prefix: node: depth:',
    '    if !(builtins.isAttrs node) then []',
    '    else',
    '      builtins.concatLists (builtins.map (name:',
    '        let',
    '          value = builtins.getAttr name node;',
    '          path = prefix ++ [ name ];',
    '          leaf = isLeaf value;',
    '          entry = if leaf',
    '            then { path = path; type = typeOf value; description = descOf value; }',
    '            else { path = path; type = "attribute set"; description = descOf value; };',
    '        in',
    '          (if !leaf && depth < maxDepth then collect path value (depth + 1) else [])',
    '          ++ [ entry ]',
    '      ) (builtins.attrNames node));',
    // The roots themselves are options too.
    '  rootEntries = builtins.map (name:',
    '    let',
    '      hasRoot = builtins.hasAttr name cfg.options;',
    '      value = if hasRoot then builtins.getAttr name cfg.options else {};',
    '    in',
    '      if hasRoot then',
    '        (if isLeaf value then [] else collect [ name ] value 1)',
    '        ++ [ { path = [ name ]; type = if isLeaf value then typeOf value else "attribute set"; description = descOf value; } ]',
    '      else []',
    '  ) roots;',
    'in builtins.concatLists rootEntries',
  ].join('\n');

  const result = await run(
    nix,
    [
      'eval',
      '--json',
      '--show-trace',
      `path:.#${opts.attribute}`,
      '--apply',
      applyFn,
    ],
    {
      cwd: opts.cwd,
      timeoutMs: opts.timeoutMs ?? 180_000,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        NIX_CONFIG:
          'experimental-features = nix-command flakes\n' +
          'allow-import-from-derivation = false\n' +
          'sandbox = true',
      },
    },
  );

  if (!result.ok) {
    const errored = result.stderr
      .split('\n')
      .find((l) => l.trim().startsWith('error:'))
      ?.replace(/^\s*error:\s*/, '');
    return {
      kind: 'error',
      category: 'evaluation-failed',
      message: errored ?? 'The options could not be listed.',
      detail: result.stderr.split('\n').slice(0, 12).join('\n'),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (err) {
    return {
      kind: 'error',
      category: 'parse-failed',
      message: 'The option listing could not be parsed.',
      detail: err instanceof Error ? err.message : String(err),
      evidence: 'evaluated',
      completeness: 'error',
    };
  }

  const raw = (parsed ?? []) as Array<{
    path?: string[];
    type?: string;
    description?: string;
  }>;

  const options: EditableOption[] = [];
  let skipped = 0;

  for (const entry of raw) {
    if (!Array.isArray(entry.path)) {
      skipped += 1;
      continue;
    }
    const path = entry.path as AttrPath;
    const type = entry.type ?? '';
    const editability = editabilityOf(type);
    options.push({
      path,
      type,
      description: entry.description ?? '',
      editable: editability.editable,
      kind: editability.kind,
      reason: editability.reason,
      declaredIn: [],
      readOnly: false,
    });
  }

  return {
    kind: 'known',
    value: { options, skipped },
    evidence: 'evaluated',
    completeness: 'complete',
  };
}

/**
 * The path of an option, as Nix would write it.
 *
 * A segment containing a dot is ONE key, so it is quoted (report B-36).
 */
export function optionPathExpr(path: AttrPath): string {
  return path.map(quoteSegment).join('.');
}
