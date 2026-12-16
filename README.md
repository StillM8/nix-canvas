# NixCanvas

**A visual control plane for Nix and NixOS.** Inspection first, controlled authoring second.

[![CI](https://github.com/StillM8/nix-canvas/actions/workflows/ci.yml/badge.svg)](https://github.com/StillM8/nix-canvas/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**Repository:** <https://github.com/StillM8/nix-canvas>

Built from the architecture in *A Visual Control Plane for Nix and NixOS* (the research
report in [`docs/research-report.md`](docs/research-report.md), also included as a PDF in
[`docs/research-report.pdf`](docs/research-report.pdf)). This repository implements the
report's **Gate 1** — a truthful, read-only inspector — with the groundwork for Gate 2
(controlled editing) already in place.

---

## The one rule that shapes the code

> **Unknown must never become an implicit success.** *(report, executive decision)*

Every operation returns a structured `Outcome<T>` — `known`, `unknown`, or `error` — that
records **how** the answer was obtained and **how complete** it is. There is no bare
boolean anywhere in the API. The UI cannot render "no observation" as "healthy" because
there is no shape in which that is expressible.

Three more rules from the report, enforced in code and covered by tests:

| Rule | Where it lives | Test |
|---|---|---|
| Inspection must never trigger a build | `inspectionEnv()` sets `allow-import-from-derivation = false` | `safety.test.ts` — "inspection does not build anything" |
| Capabilities are detected, never assumed | `probeCapabilities()` probes the real binary | `safety.test.ts` — "an unsupported capability is reported as absent" |
| An attribute path is a list of segments, never a dotted string | `quoteSegment()`, `walk` in the evaluator | `unit.test.ts`, `integration.test.ts` — dotted keys survive the round trip |

---

## Isolation: your host is untouched

**This machine has no Nix and never will.** You are on Omarchy (Arch). NixOS-specific
commands like `nixos-rebuild` do not exist here, and this project does not pretend
otherwise.

All evaluation happens inside a **podman container** with a pinned Nix:

```
docker.io/nixos/nix:2.35.6     # the Nix package manager only — NOT a full NixOS
```

Its store lives in a named volume (`nixcanvas-nixstore`), and the host reaches it only
through a `nix` wrapper script that forwards a single command. Nothing is installed on
the host, and no dotfile or system file is touched.

```bash
./scripts/nix-container.sh up       # create + start + verify the pinned version
./scripts/nix-container.sh status   # container, image, volume, store size
./scripts/nix-container.sh down     # stop (keep the store)
./scripts/nix-container.sh destroy  # stop AND delete the store volume
```

---

## Running it

```bash
export PATH="$PWD/scripts/bin:$PATH"   # put the container-backed `nix` on PATH

npm install
npm run typecheck
npm test                               # 39 tests, against a real Nix

node packages/server/src/main.ts --root "$PWD/fixtures" --port 8477
# → http://127.0.0.1:8477
```

There is **no build step**. Node 26 runs TypeScript natively, and the server transpiles
the browser client on the fly with `module.stripTypeScriptTypes`. There is no bundler, no
`node_modules` for the UI, and nothing to compile.

---

## What works today

Verified against Nix 2.35.6 and nixpkgs `nixos-26.11` (rev `58ac2f0e…`).

| Capability | Result | Evidence |
|---|---|---|
| Capability detection | Nix version, `nix-command`, `flakes`, `--json-format` support, IFD control, `why-depends` | `probeCapabilities()` |
| Option inspection | Value, type, default, **every contributing definition with its real source file** | `inspectOption()` |
| Module import graph | 2153 modules with `key` / `file` / `imports` / `disabled` | `inspectModuleGraph()` |
| Package inventory | 133 packages in the `system-packages` scope, each with name and version | `inspectPackages()` |
| Generations | Profile generations and their store paths | `inspectGenerations()` |
| Store closure | `nix path-info --json-format 2`, with base-name keys rejoined to full paths | `inspectClosure()` |
| "Why is this here?" | `nix why-depends --precise` with the referencing file and byte excerpt | `inspectWhyDepends()` |
| Durable job journal | SQLite-backed, survives restart, interrupted jobs become `unknown` (not "failed") | `JobJournal` |
| Web UI | 5 views, canvas **and** table for every view, keyboard-navigable nodes, text relationships list | verified in headless Chromium |

### The UI

```
http://127.0.0.1:8477/
```

Five views — **Machine**, **Packages**, **Modules**, **Options**, **Generations** — each
with a canvas *and* a table, because the report requires "a table/tree alternative to
every graph" (§7.3). Selecting a node opens an inspector with the effective value, the
type, the default, the definitions attributed to real files, and a plain-text
relationships list — the accessible equivalent of the canvas (§7.2).

---

## What does **not** work yet

This is Gate 1. The following are deliberately absent, and the report's own sequence says
they come later:

- **No editing.** Nothing is written. Gate 2 (controlled editing) requires the revision /
  hash revalidation machinery first, so that a stale edit cannot overwrite a newer
  source.
- **No deployment.** No `nixos-rebuild`, no activation, no rollback. The container has
  Nix but not NixOS, so there is nothing to activate.
- **No fleet.** One machine, one flake attribute.
- **No secrets.** No secret backend is integrated; no plaintext secret handling exists
  because there is no editing at all.
- **No store/closure view in the UI.** `inspectClosure()` and `inspectWhyDepends()` work
  at the adapter level and are exposed by the API, but the UI has no view for them yet.
- **Package scopes are partial.** Only `system-packages` and `home-manager` are read.
  The report (§6.1) demands eleven separate scopes — profile, dev-environment, build
  closure, external installations, and so on. The others are **not implemented**, and
  the UI says so rather than implying the list is complete.
- **Module graph loses the source file for inline modules.** Nix reports them as
  `<unknown-file>` with an anonymous key (`:anon-2148`). The report predicts this
  (§4.2). Option *definitions* still carry the real file, which is where attribution
  actually matters.
- **`readOnly` is always false.** It does not exist on an evaluated option — it only
  appears in the generated option-documentation JSON. The report (§8.1) warns that
  documentation JSON is not a runtime schema; we do not guess.

---

## Is it production ready?

**No.** It is a working **Gate 1 prototype** — a truthful read-only inspector that runs
against a real Nix and is tested against one. It is not a product, and it is not ready
to be relied on to manage a real machine.

### What "production ready" would require, and where it stands

| Requirement | Status |
|---|---|
| Reads a real Nix correctly | ✅ Verified against Nix 2.35.6, nixpkgs `nixos-26.11` |
| Never renders absence as presence | ✅ Enforced by the `Outcome<T>` type; no bare booleans in the API |
| Inspection never builds | ✅ Asserted by a test that diffs the store's built outputs |
| Survives concurrent use | ✅ Requests are coalesced and cached (20 parallel identical requests: 1.85s, not 72s) |
| Survives a controller restart | ✅ SQLite journal; interrupted jobs become `unknown`, not "failed" |
| **Edits configuration** | ❌ **Not implemented.** Gate 2 |
| **Deploys / activates** | ❌ **Not implemented.** No `nixos-rebuild` anywhere in the code |
| **Authentication** | ❌ **None.** Binds `127.0.0.1` only, with no auth at all |
| **Fleet / multi-host** | ❌ One machine, one flake attribute |
| **Secrets** | ❌ No backend; no plaintext handling exists because nothing is written |
| **Full package scopes** | ⚠️ **2 of the report's 11.** The UI states the gap rather than implying completeness |
| **CI, linting, formatting** | ❌ None configured |
| **Version control** | ❌ **Not a git repository.** No history, no branches, no remote |
| **Licence** | ❌ None |
| **Performance at scale** | ❌ Unmeasured. The report's §18.3 benchmark fixtures were never built |

### The honest summary

This is roughly the report's **Gate 1**: *"Build an excellent inspector. One machine; all
selected package/profile/closure scopes; module/option inspection; source links;
generations; truthful runtime freshness."*

It does the module/option inspection, the generations, the truthful-outcome discipline,
and the source attribution. It does **not** do all the package scopes, and it does not
do runtime freshness at all (there is no runtime observer — only what Nix itself
reports).

The safe way to use it today is as a **read-only lens on a throwaway NixOS VM or a
NixOS machine you are willing to look at without changing**. It cannot change
anything, which is both its main limitation and the reason it is safe.

---

## What it would take to reach "production ready"

Roughly in order of risk:

1. **Put it in git.** Everything else is easier to change safely once there is history.
2. **Gate 2: controlled editing**, with the report's revision/hash revalidation so a
   stale edit cannot overwrite newer source. Nothing is written today, so there is no
   blast radius — adding writes without that machinery would create one.
3. **A deployment adapter** behind the report's privilege separation, with the
   plan-digest binding and the target-side watchdog. This is the highest-risk work
   in the project and should not be rushed.
4. **Authentication**, before the server is ever bound to anything but loopback.
5. **The remaining package scopes**, and a **runtime observer** with honest freshness
   timestamps — the report is explicit that "no observation must never be rendered as
   healthy".
6. **CI, linting, a licence**, and the report's §18.3 performance fixtures.

---


```
nixcanvas/
├── packages/
│   ├── protocol/     # Outcome<T>, capability and domain types
│   ├── adapter/      # talks to Nix: capability probe + inspection operations
│   ├── server/       # HTTP API, durable job journal, static serving
│   └── web/          # the client (TypeScript, transpiled on the fly)
├── fixtures/         # a working NixOS flake pinned to nixos-26.11
├── scripts/
│   ├── nix-container.sh   # container lifecycle
│   ├── bin/nix            # the host-side `nix` wrapper
│   ├── screenshot.sh      # headless Chromium capture
│   └── capture-views.mjs  # DevTools-protocol capture of every view
└── docs/
```

---

## Notes discovered while building this

Things the report does not say, learned by hitting them against the real evaluator:

1. **`nix eval --expr` treats its argument as a path, not a flake reference.** The
   installable must be the positional target and any further selection must go through
   `--apply`.
2. **`tryEval` is shallow.** It catches an error while forcing a *value*, but a
   missing-attribute *selection* throws outside the guard. Attribute paths therefore
   have to be walked with `hasAttr`/`getAttr`, not `tryEval`.
3. **`null` cannot mean "missing".** A sentinel attribute set is used instead, because
   `null` is a legal Nix value and `hasAttr` on `null` throws.
4. **Reading a subtree forces every option inside it.** An option with no value defined
   (e.g. `sslCertificate`) throws when forced. The evaluator projects values through a
   recursive safe conversion so one unset field cannot destroy the whole answer.
5. **`{ listen.port = 1; }` creates a nested set**, not a dotted key. A literal dotted
   key must be quoted — which is exactly why attribute paths are segment arrays.
6. **Nix identifiers allow dashes and apostrophes** (`with-dash`, `with'quote`), but not
   a leading digit.
7. **Evaluating a configuration instantiates derivations** — `.drv` files appear in the
   store. That is evaluation, not building, and it is unavoidable. The safety test
   asserts on *built outputs* (binaries and libraries), which stay absent.
8. **`readOnly` does not exist on an evaluated option**, only in the documentation JSON.
9. **The module graph reports inline modules as `<unknown-file>`.** Definitions, however,
   keep the real path.

---

## Test suite

```bash
npm test                  # everything (39 tests)
npm run test:unit         # pure helpers, no Nix needed
npm run test:integration  # against a real Nix in the container
npm run test:server       # HTTP API + job journal
```

The integration and safety tests exercise the **real evaluator** — they are the evidence
that the adapter works against Nix, not against a mock.
