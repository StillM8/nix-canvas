# What the competition does that we do not

This is the gap list, gathered from the actual documentation of the projects the
research report names, plus the ones it does not (§19). Every entry was read from
a project's own docs or README — not guessed at.

Each entry says where the idea comes from, what it is, and whether we already
have it. The ones marked **TODO** are the work.

---

## 1. A command bar for option paths — *nix-inspect*

nix-inspect's best idea is a path navigator: you type an attribute path and the
value updates as you type, with tab completion.

> "A path navigator (`.`): type/paste an attribute path that live-updates as you
> type, with tab completion."

**We have:** a filter box that filters the option table.
**TODO:** a real command bar. Type `networking.hostName` and see the value, the
type and the declaring files, without hunting through 12,936 options.

---

## 2. Why is this package in my closure? — *nix-tree*

nix-tree's killer feature is the `w` modal: **referrer chains** — which paths in
the closure reference the selected path. nix-tree-rs adds the diff framing:

> "722 paths → 728 paths, 9.6 GiB → 8.5 GiB (-1.0 GiB)" and
> "0.37.1 → 0.39.1", "∅ → 0.1.0"

nix-tree also distinguishes three sizes: **NAR size** (the path), **closure size**
(the path plus its deps) and **added size** (the unique cost of adding it on top
of everything else).

**We have:** ✅ a why-depends view. The Store view has a **why** button on every
path, and the answer is a chain drawn root first — the NixOS system at
the top, the dependency at the bottom. **Still TODO:** (b) the NAR /
closure / added size trio on every package; (c) a generation diff with
per-path version deltas.

---

## 3. What can I delete to free space? — *nix-du*

nix-du answers two questions: what gc-roots should I remove to free space, and
what packages should I remove from a profile. Its edges mean "you cannot remove
B as long as A is alive". Colour is size, blue to red. Yellow marks profile
roots. Store paths referenced by the *same set of gc-roots* are merged into one
node.

It also has an honest caveat, which is a UI behaviour worth copying:

> "`--root` ignores external referrers, so displayed savings can be wrong."

**We have:** a store view listing objects, and a `local-store` scope.
**TODO:** a **garbage collection view**: the gc-root graph, with the "removing
this frees X" reasoning, the size heat-map, and the same honesty about
external referrers.

---

## 4. The module graph, properly — *NixoScope*

NixoScope's differentiator is not the graph — it is the **simplification**:

> "collapses a run of `<unknown-module>` nodes sharing the same triggering option
> into one node with a count ("2 unknown modules (optA)")"

Its node label shows the file *and* the flake-parts option that declared it, so
same-named files from different flake inputs stay distinguishable.

Its data source is the nixpkgs `.graph` attribute, which costs nothing if
unused because Nix is lazy.

**We have:** ✅ the simplification. 2,152 modules become 2,149 nodes, the
anonymous ones collapsed into one node with a count, and the notice says
what was collapsed. The files shown are the ones that actually import
something — 1,815 of the imports are a file's own inline modules, so the
first forty files would have shown forty files with no edges between
them. **Still TODO:** (b) label a module with the option that declared it;
(c) filter the graph by an option prefix.

---

## 5. Type-directed forms — *MyNixOS*

MyNixOS generates a form per NixOS option *type*, covering over 90% of the option
types in nixpkgs. Unsupported types fall back to a raw Nix expression field. The
**type description is shown next to each input**, and the docs warn that a
"String" field needs no quotes while a "Nix expression" field does.

**We have:** ✅ type-directed forms. The editor's form follows the option's
DECLARED type: a boolean gets a switch, a port list gets one port per row,
a string gets a text field, and the type is shown next to the field. A value
the form cannot read is refused where it was typed, with the reason.

---

## 6. Operator search — *MyNixOS*

MyNixOS searches 32,688 options and 139,508 packages client-side with a modified
Fuse.js. The operators are:

| Operator | Meaning |
|---|---|
| `=exact` | exact match |
| `~fuzzy` | fuzzy match |
| `!inverse-exact` | NOT exact |
| `^prefix` | prefix |
| `!.inv-prefix` | NOT prefix |
| `.suffix$` | suffix |
| `!.inv-suffix` | NOT suffix |
| space | AND |
| `\|` | OR |
| `"quoted"` | escape |

**We have:** ✅ the operator syntax. `^networking` for prefix, `=hostName` for exact,
`~host` for fuzzy. It is a small change to a big difference in feel.

---

## 7. One-click source refactors — *nixd*

nixd's code actions are the safe-edit story: **add-to-formals**, **attr-name**
(unquote/rename), **convert-to-inherit**, **inherit-to-binding**, **extract-to-file**,
**flatten-attrs** (preserving comments), **json-to-nix**, **pack-attrs**,
**with-to-let**, **rewrite-string**.

It also has **inlay hints** — the package version floating right after the name —
and **semantic tokens** that distinguish an attribute that *creates* a nested
set from an entry into an existing one.

And `nixf-tidy` does variable-lookup analysis, including **detecting dead code
and unused variables**, with JSON output for CI.

**We have:** a source-preserving edit engine that can replace one value.
**TODO:** the refactors as one-click actions in the editor, and a lint view for
unused variables.

---

## 8. A fleet inventory model — *Clan*

Clan's inventory has exactly two attributes: `inventory.machines` (what exists)
and `inventory.instances` (what runs on it). A service defines named **roles**;
roles accept `.tags` and `.machines."name"` selectors and combine. Settings
layer: role-wide `settings.*` are a baseline, per-machine overrides merge on top.

Clan's vars are a **tree**, marking each var secret (`●`) or public (`○`), with
its deploy scope and whether it has been generated. Shared vars are prompted
**once** for all affected machines.

**We have:** a Fleet view that reads the machines from the flake's own outputs,
with roles and tags. It does not read Clan's inventory, and there are no vars.
**TODO:** (a) read Clan's inventory format when it is present;
(b) a vars tree, with secret/public and generated/not-generated.

---

## 9. Deploy safety — *Thymis*

Thymis pins a **commit SHA** to every deployment record. A device exchanges its
SSH host key on first contact, which the controller verifies and stores.

> "If the device cannot reconnect to the controller within 60 seconds after an
> update, the agent switches back to the previous configuration."

Deploys are atomic, only changed paths transfer, and secrets are stored
encrypted at rest with `(r)age`. Image secrets are encrypted with a symmetric key
at image creation and then **re-encrypted with the device's public key** after
deploy.

Its Deploy modal selects tags and shows a **preview list of the target devices**
before anything destructive happens.

**We have:** a plan bound to a digest, a lease, a revalidation before every
mutating step, and a dry run that is opt-in. No target, no rollback.
**TODO:** (a) a health-check window with an automatic rollback — the digest
already identifies the previous state; (b) a target preview list; (c) per-device
public-key re-encryption of secrets.

---

## 10. Destructive actions need a typed confirmation — *Disko*

Disko's destroy mode prints the exact device paths and requires typing the
literal string `yes`. Anything else aborts. It has `--dry-run`, and each disk has
its own `destroy` boolean.

**We have:** nothing destructive, so nothing to confirm. The plan/apply cycle
has the digest, which is the equivalent for editing.
**TODO:** when the deployment adapter lands and it can destroy something, this
pattern is the one to use.

---

## 11. Phases, and a test before the real thing — *nixos-anywhere*

nixos-anywhere's steps are explicit and selectable: `--phases kexec,disko,install,reboot`.
It has `--vm-test`, which builds the system and tests the disk config in a VM
without touching the target.

**We have:** a deployment sequence in the report's order, with preconditions.
**TODO:** the phases exposed as a visible pipeline, and a VM-test step.

---

## 12. The release model — *MyNixOS*

Releasing generates the Nix code, **locks all unlocked flake inputs**, produces
a tarball of the flake code and lockfile, and publishes a public version that can
be used as a flake input elsewhere. Draft versions can be restored.

**We have:** the project reads a flake and its lockfile. It never writes one.
**TODO:** a release view — which inputs are unlocked, what the lockfile says,
and what a tarball release would contain.

---

## 13. Canvas mechanics — *React Flow*

React Flow's built-ins we do not have: **sub-flows** (grouping), **edge labels**,
**node toolbars**, **node resizing**, **panels**, and **undo/redo**.

**We have:** ✅ pan, zoom, drag, a minimap, fit, reset, keyboard operation, and
**edge labels** — each edge says what it means. **Still TODO:** undo/redo of
the layout, sub-flows and node resizing.

---

## The order

Ordered by how much it changes the day-to-day use of the tool. **Done** means
it is built, tested and verified in a browser.

1. ✅ **The command bar** — it makes 12,936 options usable.
2. ✅ **Operator search** — it makes the filter feel like a tool.
3. ✅ **The module graph simplification** — it makes the Modules view readable.
4. ✅ **The why-depends view** — it answers the question the Store view cannot.
5. ✅ **Type-directed forms** — it makes the editor feel like the tool it pretends to be.
6. ✅ **Edge labels** — it makes every graph in the app explain itself.
7. ⬜ **The gc-root view** — it answers "what can I delete".
8. ⬜ **The sizes trio** — NAR, closure, added.
9. ⬜ **nixd's refactors** — the safe-edit story, completed.
10. ⬜ **The vars tree** — the secrets story.
11. ⬜ **The fleet inventory** — the Clan story.
12. ⬜ **Release, phases, rollback, target preview** — the deployment story.
13. ⬜ **Undo/redo, sub-flows, node resizing** — the canvas polish.

The six that are done are the ones that change how the tool feels every day.
The rest need either a target machine or a decision about scope.
