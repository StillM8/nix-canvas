/**
 * The managed editing subset.
 *
 * The report (§20.1) is exact about this:
 *
 *   "Use a real parser or a structured emitter. Text substitution is
 *    insufficient."
 *
 *   "Unsupported regions stay source-owned and are never flattened to
 *    their evaluated value." (B-45)
 *
 * So the set of things the editor may write is PUBLISHED, not implied.
 * This module is that publication: given an option's declared type, it
 * says whether the editor can write it, and if so how.
 *
 * The rule for deciding is deliberately conservative. An option the
 * editor cannot write correctly is reported as NOT EDITABLE, with the
 * reason — never silently skipped, and never edited by flattening its
 * evaluated value into the source.
 */

export type EditKind =
  'string' | 'int' | 'float' | 'bool' | 'null' | 'list' | 'attrset';

export interface Editability {
  /** Whether the editor may write this option. */
  editable: boolean;
  /** The kind the editor would write, when it may. */
  kind?: EditKind;
  /** Why it may not, when it may not. */
  reason?: string;
}

/**
 * The kinds of Nix type the editor can write.
 *
 * These are the types whose SOURCE form is unambiguous and whose
 * evaluated form round-trips: a string is a quoted string, an integer is
 * an integer, and so on.
 */
const EDITABLE_TYPES: Record<string, EditKind> = {
  string: 'string',
  str: 'string',
  int: 'int',
  integer: 'int',
  // Nix distinguishes the integer types by their SUFFIX, not their value.
  // A source that says `1` is an unsuffixed integer; writing `1` back
  // preserves that, so all the integer types are writable as an integer.
  'signed integer': 'int',
  'unsigned integer': 'int',
  'unsuffixed integer': 'int',
  float: 'float',
  bool: 'bool',
  boolean: 'bool',
  null: 'null',
};

/**
 * Strip the CONSTRAINTS from a Nix type description.
 *
 * Nix describes a constrained type in prose, and the prose is part of the
 * description rather than part of the type:
 *
 *   "string matching the pattern ^$|^[[:alnum:]](...)?$"  ->  "string"
 *   "list of 16 bit unsigned integer; between 0 and 65535" ->  "list of integer"
 *   "null or string without spaces"                      ->  "null or string"
 *
 * The constraint does not change the SOURCE form — a string with a
 * pattern constraint is still a quoted string — so it is removed before
 * the type is recognised.
 *
 * The pattern is only stripped from the END of a description, and only
 * when the text before it names a type. A description that is entirely
 * a pattern is left alone, because there is no type to find.
 */
export function stripConstraints(type: string): string {
  let t = type;

  // "string matching the pattern ..." — everything from " matching the
  // pattern" onwards is a constraint.
  const matching = t.indexOf(' matching the pattern');
  if (matching !== -1) t = t.slice(0, matching);

  // "list of 16 bit unsigned integer; between 0 and 65535" — everything
  // from a semicolon onwards is a constraint.
  const semicolon = t.indexOf(';');
  if (semicolon !== -1) t = t.slice(0, semicolon);

  // "16 bit unsigned integer" and "unsigned integer" are the integer
  // types, spelled out.
  t = t.replace(/\b\d+ bit unsigned integer\b/g, 'integer');
  t = t.replace(/\b\d+ bit signed integer\b/g, 'integer');

  // "string without spaces", "string convertible to it" and similar
  // trailing prose.
  t = t.replace(
    /\s+(without spaces|with spaces|convertible to it|or similar)$/,
    '',
  );

  return t.trim();
}

/**
 * Decide whether the editor may write an option of the given type.
 *
 * The type is Nix's own description, such as:
 *
 *   "string"
 *   "list of integer"
 *   "attribute set" or "{ ... }"
 *   "attribute set of (list of string)"
 *   "boolean"
 *   "null or string"
 *   "list of (submodule ...)"
 *
 * The decision is made on the TYPE, not on the evaluated VALUE. An
 * option whose declared type is a submodule is not editable here: the
 * submodule's own options have their own declarations, and editing the
 * parent's source would flatten them.
 */
export function editabilityOf(type: string): Editability {
  // Nix's own type descriptions carry their CONSTRAINTS in the text:
  //
  //   "string matching the pattern ^$|^[[:alnum:]](...)?$"
  //   "list of 16 bit unsigned integer; between 0 and 65535"
  //   "null or string without spaces"
  //
  // The constraint does not change what the SOURCE form is — a string
  // with a pattern constraint is still a quoted string — so the
  // constraint is stripped before the type is recognised.
  const t = stripConstraints(type.trim().toLowerCase());

  if (t === '') {
    return {
      editable: false,
      reason:
        'The option has no declared type, so the editor cannot know ' +
        'how to write it.',
    };
  }

  // An exact type.
  const exact = EDITABLE_TYPES[t];
  if (exact) return { editable: true, kind: exact };

  // A type in parentheses: `(list of string)`. Nix's own descriptions use
  // these, and the parentheses carry no meaning of their own.
  const parenthesised = /^\((.+)\)$/.exec(t);
  if (parenthesised) return editabilityOf(parenthesised[1] as string);

  // A list of a writable type.
  const listMatch = /^list of (.+)$/.exec(t);
  if (listMatch) {
    const inner = editabilityOf(listMatch[1] as string);
    if (!inner.editable) {
      return {
        editable: false,
        reason:
          `A list of ${listMatch[1]} is not editable here, because ` +
          `${inner.reason ?? 'the element type cannot be written correctly'}`,
      };
    }
    return { editable: true, kind: 'list' };
  }

  // An attribute set of a writable type.
  const attrMatch = /^attribute set of (.+)$/.exec(t);
  if (attrMatch) {
    const inner = editabilityOf(attrMatch[1] as string);
    if (!inner.editable) {
      return {
        editable: false,
        reason:
          `An attribute set of ${attrMatch[1]} is not editable here, ` +
          `because ${inner.reason ?? 'the value type cannot be written correctly'}`,
      };
    }
    return { editable: true, kind: 'attrset' };
  }

  // A plain attribute set.
  if (t === 'attribute set' || t === 'attrs' || t.startsWith('{')) {
    return { editable: true, kind: 'attrset' };
  }

  // A union of writable types.
  const unionMatch = /^(.+?) or (.+)$/.exec(t);
  if (unionMatch) {
    const left = editabilityOf(unionMatch[1] as string);
    const right = editabilityOf(unionMatch[2] as string);

    if (left.editable && right.editable && left.kind === right.kind) {
      // Both sides are the same kind, so the kind does not depend on the
      // value.
      return { editable: true, kind: left.kind };
    }

    // The sides are different kinds, so the KIND depends on the value.
    //
    // A union that includes `null` is the common case — "null or string"
    // means "not set, or a string" — and the interesting side is the one
    // that is NOT null. The null side is offered only when it is the
    // ONLY writable side, because writing null is how an option is
    // UNSET, which is rarely what someone editing a value wants.
    const sides = [left, right].filter((s) => s.editable);
    if (sides.length > 0) {
      const nonNull = sides.filter((s) => s.kind !== 'null');
      const chosen = nonNull.length > 0 ? nonNull : sides;
      const kinds = sides.map((s) => s.kind as string);
      return {
        editable: true,
        kind: chosen[0]?.kind,
        // The union is writable, but only in one of its forms.
        reason:
          `The type is a union (${kinds.join(' or ')}), so the editor ` +
          'writes the form that matches the current value. Writing the ' +
          'other form is not offered.',
      };
    }

    return {
      editable: false,
      reason: 'The type is a union of types that cannot be written here.',
    };
  }

  // A submodule. Its own options have their own declarations, so the
  // parent is left source-owned.
  if (t.includes('submodule')) {
    return {
      editable: false,
      reason:
        'A submodule is not editable here. Each of its options has its ' +
        'own declaration, and editing the parent would flatten them.',
    };
  }

  // A function, a path, an unsuffixed integer, an enum.
  return {
    editable: false,
    reason:
      `A value of type "${type}" is not editable here. The editor writes ` +
      'only literal scalars, literal lists, and attribute sets, because ' +
      'those are the forms it can round-trip exactly.',
  };
}

/**
 * The published subset, in the report's terms.
 *
 * This is what the documentation says the editor may write.
 */
export const MANAGED_SUBSET = {
  /** The value kinds that may be written. */
  kinds: [
    'string',
    'int',
    'float',
    'bool',
    'null',
    'list',
    'attrset',
  ] as EditKind[],
  /** What is deliberately NOT written. */
  notWritten: [
    'functions',
    'paths',
    'submodules',
    'imports',
    'anything with an interpolation',
    'anything the parser does not understand',
  ],
  /** The rule. */
  rule:
    'A region the editor does not understand stays source-owned. It is ' +
    'never replaced by its evaluated value, because that would change ' +
    'what the source says.',
} as const;
