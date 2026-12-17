import pathlib

p = pathlib.Path('packages/web/src/app.ts')
s = p.read_text()

# The state gains a cache of the values that have been read.
old = """  /** The rendered why-depends answer, when one has been asked for. */
  whyResult: string | null;"""
new = """  /** The rendered why-depends answer, when one has been asked for. */
  whyResult: string | null;
  /**
   * The values of the options that have been read.
   *
   * Reading all 12,936 would be far too slow, so the values are read on
   * demand and cached. The table shows what it has, and says what it
   * does not have.
   */
  optionValues: Record<string, string>;"""
assert old in s
s = s.replace(old, new, 1)

s = s.replace("""  externalInfo: null,
  editableOptions: null,""", """  externalInfo: null,
  editableOptions: null,
  optionValues: {},""")

# The table shows the value, when it has been read.
old2 = """          const rows = options
            .filter((o) => o.path.length > 1)
            .slice(0, limit - shown)
            .map((o) => {
            const p = o.path.join('.');
            const name = o.path.slice(1).join('.');
            const cell = `<span class="cell-name" data-id="opt:${esc(p)}">${esc(name)}</span>`;
            const type = `<span class="mono dim">${esc(o.type)}</span>`;
            if (!o.editable) {
              return [
                cell,
                type,
                `<span class="dim">${esc(o.reason ?? 'not editable')}</span>`,
                '<span></span>',
              ];
            }
            return [
              cell,
              type,
              '<span class="badge" data-tone="ok">editable</span>',
              `<button class="cell-edit" data-edit="${esc(p)}" data-kind="${esc(
                o.kind ?? 'string',
              )}">edit</button>`,
            ];
          });"""

new2 = """          const rows = options
            .filter((o) => o.path.length > 1)
            .slice(0, limit - shown)
            .map((o) => {
              const p = o.path.join('.');
              const name = o.path.slice(1).join('.');
              const cell = `<span class="cell-name" data-id="opt:${esc(p)}">${esc(name)}</span>`;
              const type = `<span class="mono dim">${esc(o.type)}</span>`;
              const value = state.optionValues[p];
              const valueCell =
                value === undefined
                  ? '<span class="dim">—</span>'
                  : `<span class="mono">${esc(truncate(value, 60))}</span>`;
              if (!o.editable) {
                return [
                  cell,
                  type,
                  `<span class="dim">${esc(o.reason ?? 'not editable')}</span>`,
                  valueCell,
                  '<span></span>',
                ];
              }
              return [
                cell,
                type,
                '<span class="badge" data-tone="ok">editable</span>',
                valueCell,
                `<button class="cell-edit" data-edit="${esc(p)}" data-kind="${esc(
                  o.kind ?? 'string',
                )}">edit</button>`,
              ];
            });"""
assert old2 in s
s = s.replace(old2, new2, 1)

s = s.replace("""          if (rows.length > 0) {
            html += table(['Option', 'Type', '', ''], rows, undefined, true);
          }""",
"""          if (rows.length > 0) {
            html += table(
              ['Option', 'Type', '', 'Value', ''],
              rows,
              undefined,
              true,
            );
          }""")

p.write_text(s)
print("patched the value column")
