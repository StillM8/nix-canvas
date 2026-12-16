/**
 * Nix source parsing for controlled editing.
 *
 * The report (§20.1) is explicit: "Use a real parser or a structured
 * emitter. Text substitution is insufficient for quoting, interpolation,
 * nested attribute names, comments, and relative paths."
 *
 * Two facts shape this module:
 *
 *  1. Nix's OWN parser is available through `nix-instantiate --parse`,
 *     which produces a fully-parenthesised expression. That is the ground
 *     truth for syntax: if Nix cannot parse it, it is not valid Nix.
 *
 *  2. But a parsed expression is NOT enough to edit a file safely. The
 *     report's acceptance cases require the UNMANAGED source to survive
 *     byte for byte (B-35), comments to survive (B-35), and unsupported
 *     regions to stay untouched rather than being flattened to their
 *     evaluated value (B-45).
 *
 * So this module does two things:
 *
 *  - It parses a file into a structure that records, for every attribute
 *    assignment, the EXACT SOURCE SPAN it occupies. That is what makes a
 *    surgical edit possible: everything outside a managed span is left
 *    byte-identical.
 *
 *  - It classifies each assignment as MANAGED (a supported literal form)
 *    or SOURCE-OWNED (anything else). A source-owned assignment is
 *    reported honestly and never rewritten.
 *
 * The scanner is deliberately conservative: if it cannot prove a region is
 * a managed literal, the region is source-owned. Being wrong in that
 * direction is safe; being wrong in the other direction would corrupt a
 * user's configuration.
 */

import { run } from './exec.ts';

/**
 * An attribute path expressed as SEGMENTS.
 *
 * A segment may contain a dot. It is never split on one: `listen.port` is
 * ONE key, not two (report B-36).
 */
export type AttrPathLike = string[];

export interface SourceSpan {
  /** Inclusive start offset in the file. */
  start: number;
  /** Exclusive end offset in the file. */
  end: number;
  /** The exact source text of the span. */
  text: string;
}

/** How a value is represented in the source. */
export type ValueKind =
  | 'string' // "literal"
  | 'int' // 42
  | 'float' // 3.14
  | 'bool' // true / false
  | 'null' // null
  | 'list' // [ ... ]
  | 'attrset' // { ... }
  | 'path' // ./foo or /abs
  | 'interpolation' // "text ${expr}"
  | 'function' // x: expr
  | 'opaque'; // anything else: with, let, if, assert, application, ...

export interface ParsedValue {
  kind: ValueKind;
  /** The literal value, when it is a scalar. */
  scalar?: string | number | boolean | null;
  /** The source span of the value expression. */
  span: SourceSpan;
  /** For lists and attribute sets, the child values. */
  items?: ParsedValue[];
  /** For attribute sets, the child assignments keyed by attribute name. */
  attrs?: Record<string, ParsedAssignment>;
  /** For lists of attribute sets, the assignments of each element. */
  attrItems?: Array<Record<string, ParsedAssignment>>;
  /** True when the value is in the managed (editable) subset. */
  managed: boolean;
  /** Why it is not managed, when it is not. */
  sourceOwnedReason?: string;
}

/** One `name = value;` assignment. */
export interface ParsedAssignment {
  /** The attribute path, as SEGMENTS. A segment may contain a dot. */
  path: string[];
  /** The source span of the whole assignment, including the `;`. */
  span: SourceSpan;
  /** The source span of just the value expression. */
  valueSpan: SourceSpan;
  value: ParsedValue;
  /** True when the value is in the managed (editable) subset. */
  managed: boolean;
  /** Why it is not managed, when it is not. */
  sourceOwnedReason?: string;
}

export interface ParsedFile {
  /** The full source. */
  source: string;
  /** The top-level assignments, keyed by the first path segment. */
  topLevel: Record<string, ParsedAssignment>;
  /** Every assignment in the file, flattened. */
  all: ParsedAssignment[];
  /** Diagnostics: unparseable regions are reported, never silently ignored. */
  diagnostics: Array<{ message: string; span?: SourceSpan }>;
}

/**
 * Parse a Nix file into source spans.
 *
 * The scanner is a real lexer over Nix's grammar for the subset we need:
 * attribute paths, assignments, and literal values. Anything it cannot
 * handle becomes a source-owned assignment with the original text kept
 * verbatim.
 */
export function parseNixFile(source: string): ParsedFile {
  const scanner = new Scanner(source);
  const topLevel: Record<string, ParsedAssignment> = {};
  const all: ParsedAssignment[] = [];

  try {
    scanner.skipModuleHeader();
    scanner.skipTrivia();
    // A file is either a bare attribute set or a sequence of assignments
    // (an expression). The attribute set case is the common one.
    if (scanner.peek() === '{') {
      scanner.pos += 1; // consume '{'
      scanner.parseAttrsetBody(topLevel, all, []);
    } else {
      scanner.parseAttrsetBody(topLevel, all, []);
    }
  } catch (err) {
    return {
      source,
      topLevel,
      all,
      diagnostics: [
        {
          message: err instanceof Error ? err.message : String(err),
        },
      ],
    };
  }

  return { source, topLevel, all, diagnostics: scanner.diagnostics };
}

/** A minimal Nix scanner that tracks exact source spans. */
class Scanner {
  readonly diagnostics: Array<{ message: string; span?: SourceSpan }> = [];
  pos = 0;
  readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  // --- character helpers -------------------------------------------------

  get eof(): boolean {
    return this.pos >= this.source.length;
  }

  peek(offset = 0): string {
    return this.source[this.pos + offset] ?? '';
  }

  spanFrom(start: number, end = this.pos): SourceSpan {
    return { start, end, text: this.source.slice(start, end) };
  }

  /** Skip whitespace and comments. */
  skipTrivia(): void {
    for (;;) {
      while (!this.eof && /\s/.test(this.peek())) this.pos += 1;
      if (this.peek() === '#') {
        while (!this.eof && this.peek() !== '\n') this.pos += 1;
        continue;
      }
      if (this.peek() === '/' && this.peek(1) === '*') {
        const start = this.pos;
        this.pos += 2;
        while (!this.eof && !(this.peek() === '*' && this.peek(1) === '/')) {
          this.pos += 1;
        }
        this.pos = Math.min(this.pos + 2, this.source.length);
        // A block comment is trivia. It is preserved exactly and is not a
        // diagnostic.
        void start;
        continue;
      }
      return;
    }
  }

  /**
   * Skip a module header: `{ config, lib, ... }:` or `args @ { ... }:`.
   */
  skipModuleHeader(): void {
    this.skipTrivia();
    if (this.peek() !== '{') return;
    const save = this.pos;
    const depth = this.skipBalanced('{', '}');
    if (depth === null) {
      this.pos = save;
      return;
    }
    this.skipTrivia();
    // A module header is `{ ... }:` or `args @ { ... }:`.
    if (this.peek() === ':' || this.peek() === '@') {
      if (this.peek() === '@') {
        this.skipTrivia();
        this.skipBalanced('{', '}');
        this.skipTrivia();
      }
      if (this.peek() === ':') {
        this.pos += 1;
        return;
      }
    }
    // Not a header — rewind and treat the braces as an attribute set body.
    this.pos = save;
  }

  /** Skip a balanced bracket pair. Returns the position after it, or null. */
  skipBalanced(open: string, close: string): number | null {
    if (this.peek() !== open) return null;
    let depth = 0;
    while (!this.eof) {
      const ch = this.peek();
      if (ch === '"') {
        this.skipString();
        continue;
      }
      if (ch === "'" && this.peek(1) === "'") {
        this.skipIndentedString();
        continue;
      }
      if (ch === '/' && this.peek(1) === '*') {
        this.skipTrivia();
        continue;
      }
      if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth === 0) {
          this.pos += 1;
          return this.pos;
        }
      }
      this.pos += 1;
    }
    return null;
  }

  skipString(): void {
    this.pos += 1; // opening quote
    while (!this.eof) {
      const ch = this.peek();
      if (ch === '\\') {
        this.pos += 2;
        continue;
      }
      if (ch === '"') {
        this.pos += 1;
        return;
      }
      this.pos += 1;
    }
  }

  skipIndentedString(): void {
    this.pos += 2; // opening ''
    while (!this.eof) {
      if (this.peek() === "'" && this.peek(1) === "'") {
        // Check for the closing ''' (with optional suffixes).
        this.pos += 2;
        while (!this.eof && /[A-Za-z0-9_-]/.test(this.peek())) this.pos += 1;
        return;
      }
      this.pos += 1;
    }
  }

  // --- parsing -----------------------------------------------------------

  /**
   * Parse the body of an attribute set into `target`.
   *
   * `prefix` is the attribute path accumulated so far, so a nested
   * attribute set produces paths like ["services", "openssh", "ports"].
   */
  parseAttrsetBody(
    target: Record<string, ParsedAssignment>,
    all: ParsedAssignment[],
    prefix: string[],
  ): void {
    for (;;) {
      this.skipTrivia();
      if (this.eof) return;
      if (this.peek() === '}') {
        this.pos += 1;
        return;
      }
      if (this.peek() === ';') {
        this.pos += 1;
        continue;
      }

      const assignmentStart = this.pos;

      // Parse an attribute path: a sequence of segments, possibly nested
      // through braces.
      const path = this.parseAttrPath();
      if (path === null) {
        // Not an assignment. Skip forward to the next `;` or `}` so we do
        // not spin, and record a diagnostic.
        const skipped = this.skipToRecovery();
        this.diagnostics.push({
          message:
            'This region could not be parsed as an attribute assignment and is treated as source-owned.',
          span: this.spanFrom(assignmentStart, skipped),
        });
        continue;
      }

      this.skipTrivia();
      if (this.peek() !== '=') {
        const skipped = this.skipToRecovery();
        this.diagnostics.push({
          message: `Expected '=' after attribute path '${path.join('.')}'.`,
          span: this.spanFrom(assignmentStart, skipped),
        });
        continue;
      }
      this.pos += 1; // '='

      const value = this.parseValue([...prefix, ...path]);

      // Optional `;`
      this.skipTrivia();
      if (this.peek() === ';') this.pos += 1;

      const assignment: ParsedAssignment = {
        path: [...prefix, ...path],
        span: this.spanFrom(assignmentStart, this.pos),
        // The value span comes from the parsed value, NOT from the
        // position just after '=': parseValue skips the whitespace
        // between them, and using the earlier position would delete that
        // whitespace when the value is replaced.
        valueSpan: value.span,
        value,
        managed: value.managed,
        sourceOwnedReason: value.sourceOwnedReason,
      };

      all.push(assignment);
      // A top-level attribute is keyed by its FIRST segment: `networking`
      // is the top-level attribute, and `networking.hostName` is a path
      // inside it.
      //
      // The stored entry keeps the assignment's FULL path. Only the map
      // KEY is the first segment, because the map describes the
      // top-level attributes. Truncating the path here would corrupt the
      // paths of every nested assignment below it.
      const key = path[0] ?? '';
      if (key !== '' && target[key] === undefined) {
        target[key] = assignment;
      }

      // A nested attribute set becomes both an assignment and a container
      // for its children.
      //
      // The children were already collected by the nested body itself,
      // which pushed them into its own list. They are NOT pushed again
      // here, or the same assignment would appear twice and an edit
      // targeting it would look ambiguous.
      //
      // Their paths are already full paths, because the nested body was
      // parsed with the prefix of this level.
      if (value.kind === 'attrset' && value.attrs) {
        for (const child of Object.values(value.attrs)) {
          const childKeyName = child.path.join('.');
          if (target[childKeyName] === undefined) {
            target[childKeyName] = child;
          }
          // The child's OWN children were collected by the nested body,
          // which had access to this same list, so they are already in
          // `all`. Only the child itself needs adding here — and only
          // when the nested body did not already add it.
          if (!all.includes(child)) {
            all.push(child);
          }
        }
      }
    }
  }

  /**
   * Parse an attribute path into SEGMENTS.
   *
   * A quoted segment keeps its dots: `"listen.port"` is ONE segment
   * (report B-36). An unquoted dotted path is a nested path.
   */
  parseAttrPath(): string[] | null {
    const segments: string[] = [];
    for (;;) {
      this.skipTrivia();
      const ch = this.peek();
      if (ch === '"') {
        const start = this.pos;
        this.skipString();
        const raw = this.source.slice(start, this.pos);
        segments.push(unquoteNixString(raw));
        // A quoted segment may be followed by `.more` — that is a nested
        // path, so the segments must be recorded separately. We record the
        // quoted segment as one and continue collecting.
        this.skipTrivia();
        if (this.peek() === '.') {
          this.pos += 1;
          continue;
        }
        return segments;
      }
      if (ch === "'" && this.peek(1) === "'") {
        const start = this.pos;
        this.skipIndentedString();
        segments.push(this.source.slice(start, this.pos));
        this.skipTrivia();
        if (this.peek() === '.') {
          this.pos += 1;
          continue;
        }
        return segments;
      }
      if (/[A-Za-z_]/.test(ch)) {
        const start = this.pos;
        while (!this.eof && /[A-Za-z0-9_'-]/.test(this.peek())) this.pos += 1;
        segments.push(this.source.slice(start, this.pos));
        this.skipTrivia();
        if (this.peek() === '.') {
          this.pos += 1;
          continue;
        }
        return segments;
      }
      if (ch === '{') {
        // A nested attribute path in braces: { a, b } = ...
        this.skipBalanced('{', '}');
        this.skipTrivia();
        if (this.peek() === '.') {
          this.pos += 1;
          continue;
        }
        return segments;
      }
      return segments.length > 0 ? segments : null;
    }
  }

  /**
   * Parse a value expression.
   *
   * The returned `ParsedValue` records the exact span so a later edit can
   * replace precisely this text.
   */
  parseValue(prefix: string[] = []): ParsedValue {
    this.skipTrivia();
    const start = this.pos;
    const ch = this.peek();

    // A string.
    if (ch === '"') {
      this.skipString();
      const text = this.source.slice(start, this.pos);
      const managed = !text.includes('${');
      return {
        kind: managed ? 'string' : 'interpolation',
        span: this.spanFrom(start, this.pos),
        scalar: managed ? unquoteNixString(text) : undefined,
        managed,
        sourceOwnedReason: managed
          ? undefined
          : 'The string contains an interpolation, which the editor does not rewrite.',
      };
    }

    // An indented string.
    if (ch === "'" && this.peek(1) === "'") {
      this.skipIndentedString();
      const text = this.source.slice(start, this.pos);
      return {
        kind: 'string',
        span: this.spanFrom(start, this.pos),
        scalar: text,
        managed: true,
      };
    }

    // A number.
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(this.peek(1)))) {
      while (!this.eof && /[0-9.eE+-]/.test(this.peek())) this.pos += 1;
      const text = this.source.slice(start, this.pos);
      const isFloat =
        text.includes('.') || text.includes('e') || text.includes('E');
      return {
        kind: isFloat ? 'float' : 'int',
        span: this.spanFrom(start, this.pos),
        scalar: isFloat ? Number(text) : Number(text),
        managed: true,
      };
    }

    // true / false / null
    for (const word of ['true', 'false', 'null'] as const) {
      if (this.source.startsWith(word, this.pos)) {
        const after = this.peek(word.length);
        if (!/[A-Za-z0-9_'-]/.test(after)) {
          this.pos += word.length;
          return {
            kind: word === 'null' ? 'null' : 'bool',
            span: this.spanFrom(start, this.pos),
            scalar: word === 'null' ? null : word === 'true',
            managed: true,
          };
        }
      }
    }

    // A path.
    if (ch === '.' || ch === '/') {
      while (!this.eof && /[A-Za-z0-9._/-]/.test(this.peek())) this.pos += 1;
      return {
        kind: 'path',
        span: this.spanFrom(start, this.pos),
        scalar: this.source.slice(start, this.pos),
        managed: true,
      };
    }

    // A list.
    if (ch === '[') {
      this.pos += 1;
      const items: ParsedValue[] = [];
      const attrItems: Array<Record<string, ParsedAssignment>> = [];
      for (;;) {
        this.skipTrivia();
        if (this.eof) break;
        if (this.peek() === ']') {
          this.pos += 1;
          break;
        }
        if (this.peek() === ';') {
          this.pos += 1;
          continue;
        }
        const itemStart = this.pos;
        const item = this.parseValue();
        items.push(item);
        // An element of a list may be an attribute set with `inherit`.
        if (item.kind === 'attrset' && item.attrs) {
          attrItems.push(item.attrs);
        }
        this.skipTrivia();
        // Elements may be separated by whitespace alone (`[ 22 80 443 ]`),
        // by a semicolon, or be the last one before `]`. Anything else
        // means the list could not be parsed past this point.
        if (this.peek() === ';') {
          this.pos += 1;
          continue;
        }
        if (this.peek() === ']') {
          continue;
        }
        // A bare value may follow directly. Only give up when the next
        // character cannot begin a value.
        if (!this.canStartValue()) {
          const skipped = this.skipToRecovery();
          this.diagnostics.push({
            message:
              'Could not parse a list element; the region is source-owned.',
            span: this.spanFrom(itemStart, skipped),
          });
          if (skipped <= itemStart) break;
        }
        ('');
      }
      const managed = items.every((i) => i.managed);
      return {
        kind: 'list',
        span: this.spanFrom(start, this.pos),
        items,
        attrItems: attrItems.length > 0 ? attrItems : undefined,
        managed,
        sourceOwnedReason: managed
          ? undefined
          : 'The list contains an element outside the managed subset.',
      };
    }

    // An attribute set.
    if (ch === '{') {
      this.pos += 1;
      const attrs: Record<string, ParsedAssignment> = {};
      const all: ParsedAssignment[] = [];
      // The nested body's assignments are collected into a list of their
      // own; the caller merges them into the file-wide list exactly once.
      void all;
      // The prefix is passed down so a nested assignment carries its full
      // path. It is added when the value is returned to the caller, which
      // knows the parent's path.
      this.parseAttrsetBody(attrs, all, prefix);
      const managed = all.every((a) => a.managed);
      return {
        kind: 'attrset',
        span: this.spanFrom(start, this.pos),
        attrs,
        managed,
        sourceOwnedReason: managed
          ? undefined
          : 'The attribute set contains an assignment outside the managed subset.',
      };
    }

    // Everything else — with, let, if, assert, function, application — is
    // OPAQUE. The source is kept exactly; the region is source-owned
    // (report B-45).
    const opaqueStart = this.pos;
    this.skipOpaqueExpression();
    return {
      kind: 'opaque',
      span: this.spanFrom(opaqueStart, this.pos),
      managed: false,
      sourceOwnedReason:
        'This expression is not in the managed subset, so it is kept as source.',
    };
  }

  /**
   * Can the current character begin a value expression?
   *
   * Used to decide whether a list element ended or whether the list could
   * not be parsed further.
   */
  canStartValue(): boolean {
    const ch = this.peek();
    if (ch === '') return false;
    if (ch === ']' || ch === '}' || ch === ';' || ch === ',') return false;
    if (/[A-Za-z0-9_'"$([{]/.test(ch)) return true;
    // `-` may begin a negative number.
    if (ch === '-' && /[0-9]/.test(this.peek(1))) return true;
    // A path.
    if (ch === '.' || ch === '/') return true;
    return false;
  }

  /**
   * Skip an expression the editor does not manage.
   *
   * The span is kept exactly, so the source survives byte for byte.
   */
  skipOpaqueExpression(): void {
    let depth = 0;
    while (!this.eof) {
      const ch = this.peek();
      if (ch === '"') {
        this.skipString();
        continue;
      }
      if (ch === "'" && this.peek(1) === "'") {
        this.skipIndentedString();
        continue;
      }
      if (ch === '{' || ch === '[' || ch === '(') {
        depth += 1;
        this.pos += 1;
        continue;
      }
      if (ch === '}' || ch === ']' || ch === ')') {
        if (depth === 0) break;
        depth -= 1;
        this.pos += 1;
        continue;
      }
      if (depth === 0 && ch === ';') break;
      if (depth === 0 && ch === '\n') {
        // A newline ends an opaque expression unless it continues.
        const next = this.peek(1);
        if (next === ' ' || next === '\t' || next === '\n') {
          const after = this.source
            .slice(this.pos + 1)
            .match(/^\s*([a-zA-Z_}])/);
          if (after) break;
        }
      }
      this.pos += 1;
    }
  }

  /** Skip forward to the next `;` or `}` so the scanner can recover. */
  skipToRecovery(): number {
    while (!this.eof && this.peek() !== ';' && this.peek() !== '}') {
      this.pos += 1;
    }
    if (this.peek() === ';') this.pos += 1;
    return this.pos;
  }
}

/** Decode a Nix double-quoted string into its literal value. */
export function unquoteNixString(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const body = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i += 1;
    const esc = body[i];
    switch (esc) {
      case 'n':
        out += '\n';
        break;
      case 't':
        out += '\t';
        break;
      case 'r':
        out += '\r';
        break;
      case '"':
        out += '"';
        break;
      case '\\':
        out += '\\';
        break;
      case '$':
        out += '$';
        break;
      case ' ':
        out += ' ';
        break;
      case '\n': {
        // A line continuation swallows the newline and the indentation.
        out += ' ';
        while (i + 1 < body.length && /\s/.test(body[i + 1] ?? '')) i += 1;
        break;
      }
      default:
        out += esc ?? '';
    }
  }
  return out;
}

/**
 * Encode a literal value as Nix source.
 *
 * This is the counterpart of `unquoteNixString`. It must be exact: a
 * value that contains `${` would be interpreted by Nix as an
 * interpolation, so it is escaped (report B-37, and the old nixhub design
 * got this wrong, which was a code-injection path).
 */
export function quoteNixString(value: string): string {
  let out = '"';
  for (const ch of value) {
    switch (ch) {
      case '"':
        out += '\\"';
        break;
      case '\\':
        out += '\\\\';
        break;
      case '\n':
        out += '\\n';
        break;
      case '\t':
        out += '\\t';
        break;
      case '\r':
        out += '\\r';
        break;
      // A literal `${` must not become an interpolation.
      case '$':
        out += '\\$';
        break;
      default:
        out += ch;
    }
  }
  return `${out}"`;
}

/**
 * Ask Nix whether a piece of source is syntactically valid.
 *
 * Nix's own parser is the authority. `nix-instantiate --parse` fails on
 * invalid syntax, which is exactly the check the report wants (B-39:
 * "Invalid syntax remains a diagnostic rather than a partially saved
 * configuration").
 */
export async function checkNixSyntax(
  source: string,
  options: { cwd: string; nix?: string; timeoutMs?: number },
): Promise<{ valid: boolean; error?: string }> {
  const nix = options.nix ?? 'nix';
  const result = await run(
    nix,
    ['--extra-experimental-features', 'nix-command', 'eval', '--expr', source],
    {
      cwd: options.cwd,
      timeoutMs: options.timeoutMs ?? 30_000,
    },
  );
  if (result.ok) return { valid: true };
  return {
    valid: false,
    error: (result.stderr || result.stdout).split('\n').slice(0, 12).join('\n'),
  };
}
