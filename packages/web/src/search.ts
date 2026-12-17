/**
 * The search operators.
 *
 * MyNixOS searches 32,688 options and 139,508 packages with a modified
 * Fuse.js, and the operators are the thing that makes it feel like a
 * tool rather than a filter:
 *
 *   =exact          an exact match
 *   ~fuzzy          a fuzzy match
 *   !inverse-exact  NOT an exact match
 *   ^prefix         a prefix
 *   !.inv-prefix    NOT a prefix
 *   .suffix$        a suffix
 *   !.inv-suffix    NOT a suffix
 *
 *   space           AND
 *   |               OR
 *   "quoted"        to escape
 *
 * A plain substring filter cannot do "the options whose name ENDS WITH
 * this", and people want that constantly — every `*.enable` option, every
 * `*Port` option.
 *
 * The query is parsed into TERMS, and a term is matched against a field
 * with a MODE. Several terms are ANDed together, unless a term is
 * prefixed with `|`, which makes it an OR.
 *
 * The parsing is done here, in TypeScript, because a query is a piece of
 * text and the rules for reading it are the same for every field. The
 * matching is also here, so the same rules apply to options, packages and
 * modules.
 */

/** How a term is matched. */
export type MatchMode =
  /** A substring, anywhere. */
  | 'contains'
  /** An exact match. */
  | 'exact'
  /** A fuzzy match: the characters in order, with gaps. */
  | 'fuzzy'
  /** NOT an exact match. */
  | 'not-exact'
  /** A prefix. */
  | 'prefix'
  /** NOT a prefix. */
  | 'not-prefix'
  /** A suffix. */
  | 'suffix'
  /** NOT a suffix. */
  | 'not-suffix';

export interface SearchTerm {
  /** The text to match. */
  text: string;
  /** How to match it. */
  mode: MatchMode;
  /** Whether this term is ORed with the one before it. */
  or: boolean;
  /** The term is negated as a whole. */
  negated: boolean;
}

export interface ParsedQuery {
  terms: SearchTerm[];
  /** Whether there was anything to match at all. */
  empty: boolean;
}

/**
 * Parse a search query into terms.
 *
 * The rules, from MyNixOS's documentation:
 *
 *  - `=exact` is an exact match
 *  - `~fuzzy` is a fuzzy match
 *  - `!` before a term negates it
 *  - `^prefix` matches a prefix
 *  - `.suffix$` matches a suffix
 *  - a space between terms is AND
 *  - `|` between terms is OR
 *  - `"quoted"` escapes a term that contains spaces
 */
export function parseQuery(query: string): ParsedQuery {
  const terms: SearchTerm[] = [];
  const text = query.trim();

  if (text === '') return { terms: [], empty: true };

  // The query is split into pieces, keeping the operators attached to
  // their term. A quoted piece is one piece, whatever is inside it.
  const pieces = splitPieces(text);

  for (const piece of pieces) {
    if (piece.text === '' && piece.mode === 'contains') continue;

    terms.push({
      text: piece.text,
      mode: piece.mode,
      or: piece.or,
      negated: piece.negated,
    });
  }

  return { terms, empty: terms.length === 0 };
}

/** One piece of a query, before it becomes a term. */
interface Piece {
  text: string;
  mode: MatchMode;
  or: boolean;
  negated: boolean;
}

/**
 * Split a query into pieces.
 *
 * A `|` before a piece makes it an OR. Everything else about a piece is
 * read when the term is made.
 */
function splitPieces(query: string): Piece[] {
  const pieces: Piece[] = [];
  let current = '';
  let quoted = false;
  let pendingOr = false;

  const flush = (): void => {
    const piece = readPiece(current);
    if (piece) {
      pieces.push({ ...piece, or: pendingOr });
      pendingOr = false;
    }
    current = '';
  };

  for (let i = 0; i < query.length; i += 1) {
    const ch = query[i] as string;

    if (ch === '"') {
      quoted = !quoted;
      current += ch;
      continue;
    }

    if (!quoted && ch === '|') {
      flush();
      pendingOr = true;
      continue;
    }

    if (!quoted && /\s/.test(ch)) {
      flush();
      continue;
    }

    current += ch;
  }
  flush();

  return pieces;
}

/**
 * Read the operators off a piece.
 *
 * The order matters: the suffix operator ends with a `$`, the prefix
 * operator starts with a `^`, and the negation is a leading `!`.
 */
function readPiece(piece: string): Piece | null {
  let text = piece;
  let mode: MatchMode = 'contains';
  let negated = false;

  // The negation comes FIRST, because it negates whatever comes after
  // it: `!=host` is "is not exactly host", and `!^host` is "does not
  // start with host". Reading it last would give `!=host` a plain
  // contains match, which is not what anyone means by it.
  //
  // The mode it negates is not known until the rest has been read, so
  // the mode is negated at the END.
  if (text.startsWith('!')) {
    negated = true;
    text = text.slice(1);
  }

  // The exact and fuzzy operators.
  if (text.startsWith('=')) {
    mode = 'exact';
    text = text.slice(1);
  } else if (text.startsWith('~')) {
    mode = 'fuzzy';
    text = text.slice(1);
  }

  // The prefix and suffix operators.
  if (text.startsWith('^')) {
    mode = 'prefix';
    text = text.slice(1);
  } else if (text.endsWith('$')) {
    mode = 'suffix';
    text = text.slice(0, -1);
  }

  // The quotes are the escape, and they are removed.
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    text = text.slice(1, -1);
  }

  if (text === '') return null;
  // The negation applies to the mode that was finally read.
  if (negated) mode = negate(mode);
  return { text, mode, or: false, negated };
}

/** The opposite of a mode. */
function negate(mode: MatchMode): MatchMode {
  switch (mode) {
    case 'exact':
      return 'not-exact';
    case 'prefix':
      return 'not-prefix';
    case 'suffix':
      return 'not-suffix';
    default:
      return mode;
  }
}

/**
 * Match a value against a term.
 *
 * The value is matched against each field the term names, and the term
 * matches if ANY of them matches. So `^host` matches an option called
 * `hostName` and a module called `host.nix`.
 *
 * The PREFIX and SUFFIX modes apply to the LAST SEGMENT of a dotted
 * path, not to the whole path. An option is `networking.hostName`, and
 * what someone means by `^host` is "the option's NAME starts with host",
 * not "the whole path starts with host" — which would never match
 * anything, because every option path starts with its subsystem.
 */
export function matchesTerm(term: SearchTerm, ...fields: string[]): boolean {
  // The mode ALREADY carries the negation — `!=host` parses to the
  // `not-exact` mode — so the flag is not applied again here. Applying
  // it twice would turn "is not exactly" back into "is exactly".
  return fields.some((field) =>
    matchValue(term.mode, term.text, comparable(term.mode, field)),
  );
}

/**
 * The value a mode is applied to.
 *
 * The prefix and suffix modes look at the LAST SEGMENT of a dotted
 * path, because an option is named by its last segment. Everything else
 * looks at the whole value.
 */
function comparable(mode: MatchMode, value: string): string {
  if (mode !== 'prefix' && mode !== 'not-prefix') return value;
  if (mode === 'prefix' || mode === 'not-prefix') {
    const last = value.split('.').pop();
    return last ?? value;
  }
  return value;
}

/** Match one value against one mode. */
export function matchValue(
  mode: MatchMode,
  needle: string,
  haystack: string,
): boolean {
  switch (mode) {
    case 'exact':
      return haystack === needle;
    case 'not-exact':
      return haystack !== needle;
    case 'prefix':
      return haystack.startsWith(needle);
    case 'not-prefix':
      return !haystack.startsWith(needle);
    case 'suffix':
      return haystack.endsWith(needle);
    case 'not-suffix':
      return !haystack.endsWith(needle);
    case 'fuzzy':
      return fuzzyMatch(needle, haystack);
    case 'contains':
    default:
      return haystack.toLowerCase().includes(needle.toLowerCase());
  }
}

/**
 * A fuzzy match: the needle's characters appear in the haystack, in
 * order, with gaps between them.
 *
 * That is what makes `hnm` match `hostName`: the h comes first, then
 * the n, then the m.
 */
export function fuzzyMatch(needle: string, haystack: string): boolean {
  if (needle === '') return true;
  const n = needle.toLowerCase();
  const h = haystack.toLowerCase();

  let ni = 0;
  for (let hi = 0; hi < h.length && ni < n.length; hi += 1) {
    if (h[hi] === n[ni]) ni += 1;
  }
  return ni === n.length;
}

/**
 * Match a set of values against a whole query.
 *
 * The terms are ANDed together. A term marked `or` is ORed with the one
 * before it instead, so `host | name` means "host OR name".
 */
export function matchesQuery(query: ParsedQuery, ...fields: string[]): boolean {
  if (query.empty) return true;

  // The terms are ANDed. A term matches if ANY field matches it, and
  // the fields are consumed as they match — so `host enable` matches
  // the option `services.openssh.enable` (one field for `host`, another
  // for `enable`), and does NOT match a single field that happens to
  // contain both words.
  //
  // This is what makes the AND meaningful rather than decorative.
  const used = new Set<number>();

  const termMatches = (term: SearchTerm): boolean => {
    for (let i = 0; i < fields.length; i += 1) {
      if (used.has(i)) continue;
      if (
        matchValue(
          term.mode,
          term.text,
          comparable(term.mode, fields[i] as string),
        )
      ) {
        used.add(i);
        return true;
      }
    }
    return false;
  };

  let result = termMatches(query.terms[0] as SearchTerm);

  for (let i = 1; i < query.terms.length; i += 1) {
    const term = query.terms[i] as SearchTerm;
    // An OR term is not consuming: it does not need a field of its own.
    const hit = term.or
      ? fields.some((f) =>
          matchValue(term.mode, term.text, comparable(term.mode, f)),
        )
      : termMatches(term);
    result = term.or ? result || hit : result && hit;
  }

  return result;
}

/**
 * A short description of what a query does, for the UI.
 *
 * The report's rule is that the tool must say what it is doing, so the
 * user is never surprised by a result they do not understand.
 */
export function describeQuery(query: ParsedQuery): string {
  if (query.empty) return '';

  const parts: string[] = [];
  for (const term of query.terms) {
    const how = (() => {
      switch (term.mode) {
        case 'exact':
          return 'is exactly';
        case 'not-exact':
          return 'is not exactly';
        case 'prefix':
          return 'starts with';
        case 'not-prefix':
          return 'does not start with';
        case 'suffix':
          return 'ends with';
        case 'not-suffix':
          return 'does not end with';
        case 'fuzzy':
          return 'fuzzy-matches';
        default:
          return 'contains';
      }
    })();
    parts.push(`${term.or ? 'or ' : ''}"${term.text}" ${how}`);
  }

  return parts.join(' and ');
}
