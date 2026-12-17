/**
 * The command bar.
 *
 * nix-inspect has the best idea in any of these tools: a path navigator
 * that live-updates as you type, with tab completion. You type
 * `networking.hostName` and see its value, its type and the files that
 * declare it, without hunting through twelve thousand options.
 *
 * This is that, for the web.
 *
 * The path is a SEGMENT ARRAY, never a dotted string, because a segment
 * may contain a dot (report B-36). So `networking.hostName` is two
 * segments, and a segment like `demo.local` stays one key. The parser
 * here follows the same rule the rest of the project does: a dot
 * separates segments unless it is inside quotes.
 *
 * The value shown is the EVALUATED value, with the definition's own
 * source, so the bar answers the question the option table cannot: not
 * "what options exist" but "what is this one, right now, and who set it".
 */

import type { Outcome } from '@nixcanvas/protocol';

/** A parsed path, as segments. */
export interface ParsedPath {
  /** The segments. */
  segments: string[];
  /** Why the path could not be parsed, when it could not. */
  error?: string;
}

/**
 * Parse an option path into SEGMENTS.
 *
 * A dot separates segments, unless it is inside a quoted segment. A
 * quoted segment may contain anything, including dots — which is how a
 * key like `demo.local` is written.
 *
 * A trailing dot is an error, not an empty segment: `networking.` is a
 * path being typed, and it is not a path to look up.
 */
export function parseOptionPath(input: string): ParsedPath {
  const text = input.trim();
  if (text === '') return { segments: [] };

  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;

    if (quote) {
      if (ch === quote) {
        quote = null;
        continue;
      }
      current += ch;
      started = true;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }

    if (ch === '.') {
      if (!started) {
        return {
          segments: [],
          error:
            'A path cannot start with a dot, and cannot have an empty ' +
            'segment.',
        };
      }
      segments.push(current);
      current = '';
      started = false;
      continue;
    }

    current += ch;
    started = true;
  }

  if (quote) {
    return {
      segments: [],
      error: 'The path has an unclosed quote.',
    };
  }

  if (!started && current === '') {
    return {
      segments: [],
      error: 'The path ends with a dot, which is not a segment.',
    };
  }

  segments.push(current);
  return { segments };
}

/**
 * Render a path back to the form the bar accepts.
 *
 * A segment that is not a plain identifier is quoted, so a key with a
 * dot in it survives the round trip.
 */
export function formatOptionPath(segments: string[]): string {
  return segments
    .map((s) =>
      /^[A-Za-z_][A-Za-z0-9_'-]*$/.test(s) ? s : JSON.stringify(s),
    )
    .join('.');
}

/** The shape the command bar needs from an option. */
export interface CommandResult {
  /** The path that was asked about. */
  path: string[];
  /** The option's description, when it has one. */
  description: string;
  /** The option's declared type. */
  type: string;
  /** The evaluated value, rendered for display. */
  value: string;
  /** The default, rendered for display. */
  defaultValue?: string;
  /** The files that declare it. */
  declarations: string[];
  /** Whether the option is defined by an import or by the project. */
  definedBy: string[];
}

export interface CommandOptions {
  /** The project's root. */
  cwd: string;
  /** The flake attribute. */
  attribute: string;
  /** The `nix` binary. */
  nix?: string;
  /** A timeout. */
  timeoutMs?: number;
}

/**
 * Read one option by path, for the command bar.
 *
 * The result is deliberately flat and pre-rendered: the bar shows it
 * directly, and the client does not have to know how an option's value is
 * shaped.
 */
export async function readCommandResult(
  opts: CommandOptions,
  segments: string[],
): Promise<Outcome<CommandResult>> {
  const { inspectOption } = await import('./inspect.ts');
  const outcome = await inspectOption(
    {
      project: { path: opts.cwd, attribute: opts.attribute },
      cwd: opts.cwd,
      nix: opts.nix,
      timeoutMs: opts.timeoutMs,
    },
    segments,
  );

  if (outcome.kind !== 'known') {
    if (outcome.kind === 'error') {
      return {
        kind: 'error',
        category: outcome.category,
        message: outcome.message,
        detail: outcome.detail,
        evidence: outcome.evidence,
        completeness: outcome.completeness,
      };
    }
    return {
      kind: 'unknown',
      reason: outcome.reason,
      evidence: outcome.evidence,
      completeness: outcome.completeness,
    };
  }

  return {
    kind: 'known',
    value: {
      path: outcome.value.path,
      description: outcome.value.description,
      type: outcome.value.type,
      value: renderOptionValue(outcome.value.value),
      defaultValue:
        outcome.value.default !== undefined
          ? renderOptionValue(outcome.value.default)
          : undefined,
      declarations: outcome.value.declarations,
      definedBy: outcome.value.definitions.map((d) =>
        typeof d.path === 'string' ? d.path : d.file,
      ),
    },
    evidence: outcome.evidence,
    completeness: outcome.completeness,
  };
}

/**
 * Complete a path: what could the next segment be?
 *
 * The completion walks the OPTION tree, not the value tree, because the
 * question is "what option could I set here". The prefix is matched
 * case-insensitively, and the results are sorted, so the same typing
 * always gives the same list.
 */
export async function completePath(
  opts: CommandOptions,
  segments: string[],
): Promise<Outcome<{ completions: string[]; from: number }>> {
  // The completion is read from the OPTION LIST, which is already
  // enumerated and cached by the server.
  //
  // The obvious alternative is a Nix expression that walks the option
  // tree and matches a prefix — but Nix has neither `builtins.hasPrefix`
  // nor `builtins.toLower`, and pulling in `lib.strings` for a prefix
  // match costs more than it saves. The list is the same information,
  // already collected.
  const { listEditableOptions } = await import('./optionlist.ts');
  const listed = await listEditableOptions({
    cwd: opts.cwd,
    attribute: opts.attribute,
    nix: opts.nix,
    timeoutMs: opts.timeoutMs,
  });

  if (listed.kind !== 'known') {
    return {
      kind: 'unknown',
      reason:
        listed.kind === 'error'
          ? listed.message
          : 'The options could not be listed, so there are no completions.',
      evidence: listed.evidence,
      completeness: 'unsupported',
    };
  }

  const parent = segments.slice(0, -1);
  const prefix = (segments[segments.length - 1] ?? '').toLowerCase();

  // The completions are the children of the parent that match the
  // prefix. The parent must match EXACTLY, or the whole list is
  // offered.
  const matches = listed.value.options
    .filter((option) => {
      const path = option.path;
      if (path.length !== parent.length + 1) return false;
      for (let i = 0; i < parent.length; i += 1) {
        if (path[i] !== parent[i]) return false;
      }
      return path[path.length - 1]!
        .toLowerCase()
        .startsWith(prefix);
    })
    .map((option) => option.path[option.path.length - 1]!);

  // The same segment can appear under several parents, so the list is
  // de-duplicated and sorted.
  const completions = [...new Set(matches)].sort();

  return {
    kind: 'known',
    value: { completions, from: parent.length },
    evidence: listed.evidence,
    completeness: listed.completeness,
  };
}

/**
 * Render an option's value as text.
 *
 * The value is the OptionValue shape — a tagged union — so the tag is
 * unwrapped first.
 */
export function renderOptionValue(value: unknown): string {
  if (value && typeof value === 'object' && 'kind' in value) {
    const tagged = value as { kind: string; value?: unknown };
    switch (tagged.kind) {
      case 'scalar':
        return renderValue(tagged.value);
      case 'list':
        return `[ ${(Array.isArray(tagged.value) ? tagged.value : []).map(renderOptionValue).join(' ')} ]`;
      case 'set': {
        const entries = Object.entries(
          (tagged.value ?? {}) as Record<string, unknown>,
        );
        if (entries.length === 0) return '{ }';
        return `{ ${entries
          .map(([k, v]) => `${k} = ${renderOptionValue(v)};`)
          .join(' ')} }`;
      }
      default:
        return JSON.stringify(tagged.value);
    }
  }
  return renderValue(value);
}

/**
 * Render an option's value as text.
 *
 * The rendering is deliberately plain: it is what a person reads in a
 * one-line box, not a re-serialisation of the value.
 */
export function renderValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return '(unset)';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return `[ ${value.map(renderValue).join(' ')} ]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return '{ }';
    return `{ ${entries
      .map(([k, v]) => `${k} = ${renderValue(v)};`)
      .join(' ')} }`;
  }
  return String(value);
}
