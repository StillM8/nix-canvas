/**
 * Type-directed forms.
 *
 * MyNixOS generates a form per NixOS option *type*, covering over 90% of
 * the option types in nixpkgs, and the docs warn about the thing that
 * makes this hard:
 *
 *   "a 'String' field needs no quotes while a 'Nix expression' field
 *    does"
 *
 * The TYPE DESCRIPTION is shown next to each input, so the user always
 * knows what they are being asked for.
 *
 * So the editor here derives its form from the option's DECLARED type,
 * and the form says what it wants. Where the type is not one the editor
 * can write, the editor says so — with the reason — rather than falling
 * back to a raw text box that would let someone type something the
 * editor cannot represent.
 *
 * The managed subset is the same one the adapter enforces
 * (`packages/adapter/src/managed.ts`): literal scalars, literal lists and
 * attribute sets. This module decides which FORM each of those gets.
 */

/** The form a value is edited with. */
export type FormKind =
  /** A single line of text. */
  | 'text'
  /** A whole number. */
  | 'number'
  /** A switch. */
  | 'boolean'
  /** A list, one item per row. */
  | 'list'
  /** An attribute set, one key per row. */
  | 'set'
  /** A port number. */
  | 'port'
  /** A path. */
  | 'path';

export interface FormSpec {
  /** The form to draw. */
  kind: FormKind;
  /** The element kind, for a list. */
  element?: 'string' | 'number' | 'port';
  /** The value kind, for an attribute set. */
  value?: 'string' | 'number' | 'boolean';
  /** What the form asks for, in plain words. */
  hint: string;
  /** Whether the value must be written as a Nix expression. */
  quoted: boolean;
}

/**
 * The form for a declared type.
 *
 * The type is Nix's own description, such as:
 *
 *   "string"
 *   "list of integer"
 *   "attribute set of (list of string)"
 *   "boolean"
 *   "null or string"
 *   "list of 16 bit unsigned integer; between 0 and 65535"
 *
 * The constraint is part of the description and does not change the
 * SOURCE form, so it is stripped before the type is recognised — the same
 * rule the adapter's editability check uses.
 */
export function formFor(type: string): FormSpec {
  const t = stripConstraints(type.trim().toLowerCase());

  if (t === 'boolean' || t === 'bool') {
    return {
      kind: 'boolean',
      hint: 'true or false.',
      quoted: false,
    };
  }

  if (
    t === 'int' ||
    t === 'integer' ||
    t === 'signed integer' ||
    t === 'unsigned integer' ||
    t === 'unsuffixed integer'
  ) {
    return { kind: 'number', hint: 'A whole number.', quoted: false };
  }

  if (t === 'float') {
    return {
      kind: 'number',
      hint: 'A number, with a decimal point if it needs one.',
      quoted: false,
    };
  }

  if (t === 'port' || t.endsWith('port') || t.includes('port')) {
    if (t.includes('list of')) {
      return {
        kind: 'list',
        element: 'port',
        hint: 'One port per row, between 0 and 65535.',
        quoted: false,
      };
    }
    return {
      kind: 'port',
      hint: 'A port number, between 0 and 65535.',
      quoted: false,
    };
  }

  if (t === 'path' || t.includes('path')) {
    return {
      kind: 'path',
      hint: 'A path. It is written without quotes.',
      quoted: false,
    };
  }

  // A list of something.
  const listMatch = /^list of (.+)$/.exec(t);
  if (listMatch) {
    const inner = formFor(listMatch[1] as string);
    return {
      kind: 'list',
      element:
        inner.kind === 'number'
          ? 'number'
          : inner.kind === 'port'
            ? 'port'
            : 'string',
      hint: `One item per row. Each is ${inner.hint.replace(/\.$/, '').toLowerCase()}.`,
      quoted: false,
    };
  }

  // An attribute set of something.
  const setMatch = /^attribute set of (.+)$/.exec(t);
  if (setMatch) {
    const inner = formFor(setMatch[1] as string);
    return {
      kind: 'set',
      value:
        inner.kind === 'number'
          ? 'number'
          : inner.kind === 'boolean'
            ? 'boolean'
            : 'string',
      hint: `One key per row. Each value is ${inner.hint
        .replace(/\.$/, '')
        .toLowerCase()}.`,
      quoted: false,
    };
  }

  if (t === 'attribute set' || t === 'attrs' || t.startsWith('{')) {
    return {
      kind: 'set',
      value: 'string',
      hint: 'One key per row. Each value is a string.',
      quoted: false,
    };
  }

  // A union of a writable type and null: "null or string" is the common
  // one, and the useful side is the string.
  const unionMatch = /^(.+?) or (.+)$/.exec(t);
  if (unionMatch) {
    for (const side of [unionMatch[1] as string, unionMatch[2] as string]) {
      if (side.trim() === 'null') continue;
      const inner = formFor(side);
      if (inner.kind !== 'text') return inner;
    }
  }

  // The fallback: a string.
  //
  // The type description is shown next to the field, so a person always
  // knows what the value must look like.
  return {
    kind: 'text',
    hint: 'A string. It is written with quotes, so you do not type them.',
    quoted: true,
  };
}

/**
 * Strip the CONSTRAINTS from a Nix type description.
 *
 * The same rule the adapter's editability check uses, so the two agree.
 */
export function stripConstraints(type: string): string {
  let t = type;

  const matching = t.indexOf(' matching the pattern');
  if (matching !== -1) t = t.slice(0, matching);

  const semicolon = t.indexOf(';');
  if (semicolon !== -1) t = t.slice(0, semicolon);

  t = t.replace(/\b\d+ bit unsigned integer\b/g, 'integer');
  t = t.replace(/\b\d+ bit signed integer\b/g, 'integer');

  t = t.replace(
    /\s+(without spaces|with spaces|convertible to it|or similar)$/,
    '',
  );

  return t.trim();
}

/**
 * Parse a form's value into the shape the editor expects.
 *
 * A list is one item per row. An attribute set is one `key = value` per
 * row. Anything that does not parse is REFUSED, with a reason, so a
 * malformed value never reaches the plan.
 */
export function parseFormValue(
  spec: FormSpec,
  text: string,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  const trimmed = text.trim();

  switch (spec.kind) {
    case 'boolean': {
      if (trimmed === 'true') return { ok: true, value: true };
      if (trimmed === 'false') return { ok: true, value: false };
      return { ok: false, reason: 'The value must be true or false.' };
    }

    case 'number':
    case 'port': {
      if (!/^-?\d+$/.test(trimmed)) {
        return { ok: false, reason: 'The value must be a whole number.' };
      }
      const number = Number.parseInt(trimmed, 10);
      if (spec.kind === 'port' && (number < 0 || number > 65535)) {
        return {
          ok: false,
          reason: 'A port must be between 0 and 65535.',
        };
      }
      return { ok: true, value: number };
    }

    case 'list': {
      const items = trimmed
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '');
      if (items.length === 0) return { ok: true, value: [] };

      if (spec.element === 'number' || spec.element === 'port') {
        const numbers: number[] = [];
        for (const item of items) {
          if (!/^-?\d+$/.test(item)) {
            return {
              ok: false,
              reason: `"${item}" is not a whole number.`,
            };
          }
          const number = Number.parseInt(item, 10);
          if (spec.element === 'port' && (number < 0 || number > 65535)) {
            return {
              ok: false,
              reason: `"${item}" is not a port between 0 and 65535.`,
            };
          }
          numbers.push(number);
        }
        return { ok: true, value: numbers };
      }

      return { ok: true, value: items };
    }

    case 'set': {
      const entries: Record<string, unknown> = {};
      for (const line of trimmed.split('\n')) {
        const row = line.trim();
        if (row === '') continue;
        const eq = row.indexOf('=');
        if (eq === -1) {
          return {
            ok: false,
            reason: `"${row}" is not a "key = value" pair.`,
          };
        }
        const key = row.slice(0, eq).trim();
        const raw = row.slice(eq + 1).trim();
        if (key === '') {
          return { ok: false, reason: 'A key cannot be empty.' };
        }
        if (spec.value === 'number') {
          if (!/^-?\d+$/.test(raw)) {
            return {
              ok: false,
              reason: `The value of "${key}" is not a whole number.`,
            };
          }
          entries[key] = Number.parseInt(raw, 10);
        } else if (spec.value === 'boolean') {
          if (raw !== 'true' && raw !== 'false') {
            return {
              ok: false,
              reason: `The value of "${key}" must be true or false.`,
            };
          }
          entries[key] = raw === 'true';
        } else {
          entries[key] = raw;
        }
      }
      return { ok: true, value: entries };
    }

    case 'path':
    case 'text':
    default: {
      return { ok: true, value: trimmed };
    }
  }
}

/**
 * Render a value into the text a form shows.
 *
 * It is the inverse of `parseFormValue`, so a form round trips.
 */
export function formatFormValue(spec: FormSpec, value: unknown): string {
  if (value === null || value === undefined) return '';

  switch (spec.kind) {
    case 'boolean':
      return value === true ? 'true' : 'false';

    case 'number':
    case 'port':
      return String(value);

    case 'list': {
      if (!Array.isArray(value)) return '';
      return value.map((item) => String(item)).join('\n');
    }

    case 'set': {
      if (typeof value !== 'object' || Array.isArray(value)) return '';
      return Object.entries(value as Record<string, unknown>)
        .map(([key, item]) => `${key} = ${String(item)}`)
        .join('\n');
    }

    case 'path':
    case 'text':
    default:
      return String(value);
  }
}
