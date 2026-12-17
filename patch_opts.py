import pathlib

p = pathlib.Path('packages/web/src/app.ts')
s = p.read_text()

old = """        const rows = filtered
          .slice(0, 500)
          .map((o) => {
            const p = o.path.join('.');
            const cell = `<span class="cell-name" data-id="opt:${esc(p)}">${esc(p)}</span>`;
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
              '<span class="badge" data-tone="muted">evaluated on open</span>',
              `<button class="cell-edit" data-edit="${esc(p)}" data-kind="${esc(
                o.kind ?? 'string',
              )}">edit</button>`,
            ];
          });
        html += table(['Option', 'Type', 'State', ''], rows);
        if (filtered.length > rows.length) {
          html +=
            `<p class="dim">${filtered.length - rows.length} more ` +
            'options are not shown. Use the filter to find one.</p>';
        }
      }"""

new = """        // The options are GROUPED BY SUBSYSTEM, because a flat list of
        // 12,936 names is not something a person can scan. The group is
        // the first segment of the path — `networking`, `services` — and
        // the option is shown by its NAME, because the group is already
        // the heading above it.
        const groups = new Map<string, typeof filtered>();
        for (const option of filtered) {
          const group = option.path[0] ?? 'other';
          const list = groups.get(group) ?? [];
          list.push(option);
          groups.set(group, list);
        }

        // The groups with the most options come first, so the biggest
        // part of the configuration is at the top.
        const ordered = [...groups.entries()].sort(
          (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
        );

        let shown = 0;
        const limit = 500;
        for (const [group, options] of ordered) {
          if (shown >= limit) break;
          const rows = options.slice(0, limit - shown).map((o) => {
            const p = o.path.join('.');
            const name = o.path.length > 1 ? o.path.slice(1).join('.') : p;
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
          });
          shown += rows.length;

          html +=
            `<div class="group-head"><span class="group-name">${esc(group)}</span>` +
            `<span class="group-count">${options.length}</span></div>`;
          html += table(['Option', 'Type', '', ''], rows, undefined, true);
        }
        if (filtered.length > shown) {
          html +=
            `<p class="dim">${filtered.length - shown} more ` +
            'options are not shown. Use the filter, or the command bar, to ' +
            'find one.</p>';
        }
      }"""
assert old in s
s = s.replace(old, new, 1)

p.write_text(s)
print("patched the options view")
